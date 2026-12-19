// SPDX-License-Identifier: GPL-3.0-or-later
//
// 「系统监视器」窗口辅助。
//
// Wayland 协议不允许应用自行设置窗口位置，也没有「所有工作区」「跳过
// 任务栏」的客户端 API，所以由这个极简扩展代劳：
//   - 窗口创建后移到当前显示器工作区的右侧
//   - 固定到所有工作区（sticky）
//   - 隐藏于 dock / 任务栏的窗口列表
//
// 本扩展不提供任何界面；用户之后仍可自由拖动窗口，扩展不会再次干预。

import GLib from 'gi://GLib';

// GNOME 49 起 Extension 不再是全局变量，必须显式导入。
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const APP_TITLE = '系统监视器';
const DEFAULT_MARGIN = 12;
const RETRY_DELAY_MS = 80;
const RECHECK_DELAY_MS = 250;
const MAX_ATTEMPTS = 50;

function configPath() {
    return GLib.build_filenamev([
        GLib.get_user_config_dir(), 'macos-stats', 'config.json',
    ]);
}

/** 读取应用的配置文件，允许用户在里面调 margin / 关掉贴右。 */
function readConfig() {
    try {
        const [ok, contents] = GLib.file_get_contents(configPath());
        if (!ok)
            return {};
        return JSON.parse(new TextDecoder('utf-8').decode(contents));
    } catch (e) {
        return {};
    }
}

/** 判断一个 MetaWindow 是不是我们的应用窗口。 */
function matchesApp(win) {
    let wmClass = '';
    let appId = '';
    let title = '';

    try {
        wmClass = (win.get_wm_class?.() ?? '').toString();
    } catch (e) {
        // 某些窗口类型没有 wm_class
    }

    try {
        appId = (win.get_gtk_application_id?.() ?? '').toString();
    } catch (e) {
        // 旧版 GNOME 没有这个方法
    }

    try {
        title = (win.get_title?.() ?? '').toString();
    } catch (e) {
        // ignore
    }

    const haystack = `${wmClass} ${appId} ${title}`;
    const normalized = haystack.toLowerCase().replace(/[.\-_]/g, '');

    return normalized.includes('macosstats') || haystack.includes(APP_TITLE);
}

/** 取窗口所在显示器的工作区（排除面板和 dock）。 */
function workAreaFor(win) {
    const index = win.get_monitor();

    try {
        const area = win.get_work_area_for_monitor(index);
        if (area && area.width > 0 && area.height > 0)
            return area;
    } catch (e) {
        // 换下一种方式
    }

    try {
        const workspace = global.workspace_manager.get_active_workspace();
        const area = workspace.get_work_area_for_monitor(index);
        if (area && area.width > 0 && area.height > 0)
            return area;
    } catch (e) {
        // 换下一种方式
    }

    return global.display.get_monitor_geometry(index);
}

/** 移动窗口；不同 GNOME 版本的 API 名字略有差异，逐个尝试。 */
function moveWindow(win, x, y) {
    try {
        win.move_frame(true, x, y);
        return true;
    } catch (e) {
        console.error(`[macos-stats-pos] move_frame 不可用: ${e.message}`);
    }

    try {
        const rect = win.get_frame_rect();
        win.move_resize_frame(true, x, y, rect.width, rect.height);
        return true;
    } catch (e) {
        console.error(`[macos-stats-pos] move_resize_frame 不可用: ${e.message}`);
        return false;
    }
}

/**
 * 设置「跳过任务栏 / dock」。
 * GNOME 49 移除了 Meta.Window.set_skip_taskbar()，改用
 * hide_from_window_list() / show_in_window_list()。
 */
function setSkipTaskbar(win, skip) {
    if (typeof win.set_skip_taskbar === 'function') {
        try {
            win.set_skip_taskbar(skip);
            return true;
        } catch (e) {
            // 换新 API
        }
    }

    try {
        if (skip)
            win.hide_from_window_list();
        else
            win.show_in_window_list();
        return true;
    } catch (e) {
        console.error(`[macos-stats-pos] 无法设置 skip_taskbar: ${e.message}`);
        return false;
    }
}

/** 列出所有工作区里的窗口（GNOME 49 起 Meta.Display 不再提供 list_windows）。 */
function listAllWindows() {
    const windows = [];
    const seen = new Set();
    const manager = global.workspace_manager;
    if (!manager)
        return windows;

    let count = 0;
    try {
        count = manager.get_n_workspaces();
    } catch (e) {
        return windows;
    }

    for (let i = 0; i < count; i++) {
        let workspace = null;
        try {
            workspace = manager.get_workspace_by_index(i);
        } catch (e) {
            continue;
        }
        if (!workspace)
            continue;

        try {
            for (const win of workspace.list_windows()) {
                // sticky 窗口会出现在每个工作区，去重避免重复处理
                if (seen.has(win))
                    continue;
                seen.add(win);
                windows.push(win);
            }
        } catch (e) {
            // 这个工作区列不出来就跳过
        }
    }

    return windows;
}

export default class MacosStatsPositioner extends Extension {
    enable() {
        const config = readConfig();

        this._margin = Number.isFinite(config.edgeMargin)
            ? Math.max(0, Math.round(config.edgeMargin))
            : DEFAULT_MARGIN;
        this._pinRight = config.pinRight !== false;
        this._stickToAllWorkspaces = config.stickToAllWorkspaces !== false;
        this._hideFromDock = config.hideFromDock !== false;

        this._pending = new Set();
        this._windowCreatedId = global.display.connect(
            'window-created', (_display, win) => this._onWindowCreated(win));

        // 扩展启用时窗口可能已经存在（例如应用比扩展先启动）
        for (const win of listAllWindows()) {
            if (matchesApp(win))
                this._onWindowCreated(win);
        }
    }

    disable() {
        if (this._windowCreatedId) {
            global.display.disconnect(this._windowCreatedId);
            this._windowCreatedId = 0;
        }

        for (const id of this._pending ?? []) {
            try {
                GLib.source_remove(id);
            } catch (e) {
                // 已经执行过了
            }
        }
        this._pending?.clear();
        this._pending = null;

        // 撤掉我们加在窗口上的标记，让窗口恢复普通行为
        for (const win of listAllWindows()) {
            if (!matchesApp(win))
                continue;
            try {
                win.unstick();
            } catch (e) {
                // ignore
            }
            setSkipTaskbar(win, false);
        }
    }

    /**
     * 让窗口出现在所有工作区，并且不出现在 dock / 任务栏里。
     * 这两件事同样只有窗口管理器能做，所以一并由本扩展代劳。
     */
    _applyWindowFlags(win) {
        if (this._stickToAllWorkspaces) {
            try {
                win.stick();
            } catch (e) {
                console.error(`[macos-stats-pos] 无法固定到所有工作区: ${e.message}`);
            }
        }

        if (this._hideFromDock) {
            if (!setSkipTaskbar(win, true))
                console.error('[macos-stats-pos] 隐藏任务栏图标失败');
        }
    }

    _onWindowCreated(win) {
        if (!win)
            return;

        if (!this._pinRight && !this._stickToAllWorkspaces && !this._hideFromDock)
            return;

        if (matchesApp(win)) {
            this._handleWindow(win);
            return;
        }

        // window-created 触发时窗口刚诞生，title / wm_class / app_id 往往还是空的，
        // 直接匹配会漏掉目标窗口。等它映射完成后再确认一次。
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RECHECK_DELAY_MS, () => {
            this._pending?.delete(id);
            try {
                if (matchesApp(win))
                    this._handleWindow(win);
            } catch (e) {
                // 窗口可能已经销毁
            }
            return GLib.SOURCE_REMOVE;
        });
        this._pending?.add(id);
    }

    /** 对已确认的目标窗口施加所有窗口管理器层面的设置。 */
    _handleWindow(win) {
        this._applyWindowFlags(win);

        if (this._pinRight)
            this._scheduleMove(win, 0);
    }

    /**
     * 窗口刚创建时还没映射完成，get_frame_rect() 拿不到真实尺寸，
     * 所以隔一小段时间重试，直到尺寸可用。
     */
    _scheduleMove(win, attempt) {
        if (attempt >= MAX_ATTEMPTS)
            return;

        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RETRY_DELAY_MS, () => {
            this._pending?.delete(id);

            let rect = null;
            try {
                rect = win.get_frame_rect();
            } catch (e) {
                return GLib.SOURCE_REMOVE;
            }

            if (!rect || rect.width <= 1 || rect.height <= 1) {
                this._scheduleMove(win, attempt + 1);
                return GLib.SOURCE_REMOVE;
            }

            const area = workAreaFor(win);
            const x = Math.round(area.x + area.width - rect.width - this._margin);

            // 默认贴工作区右上角；窗口比工作区还高时就对齐顶部，避免跑出屏幕
            let y = Math.round(area.y + this._margin);
            if (rect.height > area.height - this._margin * 2)
                y = Math.round(area.y);

            moveWindow(win, x, y);
            return GLib.SOURCE_REMOVE;
        });

        this._pending?.add(id);
    }
}
