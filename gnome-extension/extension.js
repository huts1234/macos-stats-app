// SPDX-License-Identifier: GPL-3.0-or-later
//
// 「系统监视器 / 桌面小组件」窗口辅助。
//
// Wayland 协议不允许应用自行设置窗口位置，也没有「所有工作区」「跳过
// 任务栏」的客户端 API，所以由这个扩展代劳：
//   - 监视器窗口创建后移到当前显示器工作区右侧
//   - 桌面小组件窗口放到桌面层、固定到所有工作区、隐藏于 dock
//   - 通过 D-Bus 接受小组件拖动、网格吸附和调整大小请求

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const APP_TITLE = '系统监视器';
const WIDGET_TITLE_PREFIX = '桌面小组件 · ';
const DEFAULT_MARGIN = 12;
const RETRY_DELAY_MS = 80;
const RECHECK_DELAY_MS = 250;
const MAX_ATTEMPTS = 50;

const WIDGET_BUS_NAME = 'io.github.huts.MacosStats.WidgetManagerV5';
const WIDGET_PATH = '/io/github/huts/MacosStats/WidgetManagerV5';
const WIDGET_IFACE = 'io.github.huts.MacosStats.WidgetManager';

const WIDGET_XML = `
<node>
  <interface name="io.github.huts.MacosStats.WidgetManager">
    <method name="GetWidgetPosition">
      <arg name="id" type="s" direction="in"/>
      <arg name="position" type="(ii)" direction="out"/>
    </method>
    <method name="MoveWidget">
      <arg name="id" type="s" direction="in"/>
      <arg name="x" type="i" direction="in"/>
      <arg name="y" type="i" direction="in"/>
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="CanPlaceWidget">
      <arg name="id" type="s" direction="in"/>
      <arg name="x" type="i" direction="in"/>
      <arg name="y" type="i" direction="in"/>
      <arg name="width" type="i" direction="in"/>
      <arg name="height" type="i" direction="in"/>
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="SnapWidget">
      <arg name="id" type="s" direction="in"/>
      <arg name="gridSize" type="i" direction="in"/>
      <arg name="position" type="(ii)" direction="out"/>
    </method>
    <method name="ResizeWidget">
      <arg name="id" type="s" direction="in"/>
      <arg name="width" type="i" direction="in"/>
      <arg name="height" type="i" direction="in"/>
      <arg name="ok" type="b" direction="out"/>
    </method>
  </interface>
</node>`;

function readJson(path, fallback = {}) {
    try {
        const [ok, contents] = GLib.file_get_contents(path);
        if (!ok)
            return fallback;
        return JSON.parse(new TextDecoder('utf-8').decode(contents));
    } catch (e) {
        return fallback;
    }
}

function configPath() {
    return GLib.build_filenamev([
        GLib.get_user_config_dir(), 'macos-stats', 'config.json',
    ]);
}

function widgetsPath() {
    return GLib.build_filenamev([
        GLib.get_user_config_dir(), 'macos-stats', 'widgets.json',
    ]);
}

function readWidgetRecord(id) {
    const state = readJson(widgetsPath(), {widgets: []});
    if (!Array.isArray(state.widgets))
        return null;
    return state.widgets.find(widget => widget.id === id) ?? null;
}

function saveWidgetRect(id, rect) {
    const path = widgetsPath();
    const state = readJson(path, {widgets: []});
    if (!Array.isArray(state.widgets))
        return;
    const widget = state.widgets.find(item => item.id === id);
    if (!widget)
        return;
    widget.x = Math.round(rect.x);
    widget.y = Math.round(rect.y);
    widget.width = Math.round(rect.width);
    widget.height = Math.round(rect.height);
    try {
        GLib.file_set_contents(path, JSON.stringify(state, null, 2));
    } catch (e) {
        console.error(`[macos-stats-widgets] 保存组件位置失败: ${e.message}`);
    }
}

function windowInfo(win) {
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

    return {wmClass, appId, title};
}

function widgetIdFromWindow(win) {
    const {title} = windowInfo(win);
    if (!title.startsWith(WIDGET_TITLE_PREFIX))
        return null;
    const id = title.slice(WIDGET_TITLE_PREFIX.length).trim();
    return /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

function matchesStatsWindow(win) {
    const {wmClass, appId, title} = windowInfo(win);
    if (title.startsWith(WIDGET_TITLE_PREFIX))
        return false;

    const haystack = `${wmClass} ${appId} ${title}`;
    const normalized = haystack.toLowerCase().replace(/[.\-_]/g, '');
    return normalized.includes('macosstats') || title.includes(APP_TITLE);
}

function isOurWindow(win) {
    return matchesStatsWindow(win) || widgetIdFromWindow(win) !== null;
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
        win.move_frame(true, Math.round(x), Math.round(y));
        return true;
    } catch (e) {
        console.error(`[macos-stats-pos] move_frame 不可用: ${e.message}`);
    }

    try {
        const rect = win.get_frame_rect();
        win.move_resize_frame(true, Math.round(x), Math.round(y), rect.width, rect.height);
        return true;
    } catch (e) {
        console.error(`[macos-stats-pos] move_resize_frame 不可用: ${e.message}`);
        return false;
    }
}

function resizeWindow(win, x, y, width, height) {
    try {
        win.move_resize_frame(
            true, Math.round(x), Math.round(y), Math.round(width), Math.round(height));
        return true;
    } catch (e) {
        console.error(`[macos-stats-pos] 调整小组件大小失败: ${e.message}`);
        return false;
    }
}

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

function rectanglesOverlap(a, b, gap = 8) {
    return !(a.x + a.width + gap <= b.x ||
        b.x + b.width + gap <= a.x ||
        a.y + a.height + gap <= b.y ||
        b.y + b.height + gap <= a.y);
}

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

function restoreWindowType(win) {
    try {
        win.set_type(Meta.WindowType.NORMAL);
    } catch (e) {
        // ignore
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
        this._enabled = true;
        const config = readJson(configPath(), {});

        this._margin = Number.isFinite(config.edgeMargin)
            ? Math.max(0, Math.round(config.edgeMargin))
            : DEFAULT_MARGIN;
        this._pinRight = config.pinRight !== false;
        this._stickToAllWorkspaces = config.stickToAllWorkspaces !== false;
        this._hideFromDock = config.hideFromDock !== false;

        this._pending = new Set();
        this._widgetWindows = new Map();
        this._widgetSignals = new Map();
        this._dbusConnection = null;
        this._dbusObject = null;
        this._dbusRegistrationIds = [];
        this._actionGroup = null;
        this._actionGroupId = 0;
        this._widgetLastValid = new Map();

        this._windowCreatedId = global.display.connect(
            'window-created', (_display, win) => this._onWindowCreated(win));

        try {
            this._monitorsChangedId = global.display.connect(
                'monitors-changed', () => this._repositionWidgets());
        } catch (e) {
            this._monitorsChangedId = 0;
        }

        // 在 bus_own_name 的回调中导出对象，确保对象与总线名在同一个连接上。
        this._dbusNameId = Gio.bus_own_name(
            Gio.BusType.SESSION,
            WIDGET_BUS_NAME,
            Gio.BusNameOwnerFlags.NONE,
            (connection, _name) => this._onBusAcquired(connection),
            (_connection, _name) => this._onBusLost(),
            null);

        // 扩展启用时窗口可能已经存在（例如应用比扩展先启动）
        for (const win of listAllWindows()) {
            if (isOurWindow(win))
                this._onWindowCreated(win);
        }
    }

    disable() {
        this._enabled = false;

        if (this._windowCreatedId) {
            global.display.disconnect(this._windowCreatedId);
            this._windowCreatedId = 0;
        }
        if (this._monitorsChangedId) {
            try {
                global.display.disconnect(this._monitorsChangedId);
            } catch (e) {
                // ignore
            }
            this._monitorsChangedId = 0;
        }
        if (this._dbusNameId) {
            Gio.bus_unown_name(this._dbusNameId);
            this._dbusNameId = 0;
        }
        this._onBusLost();

        for (const id of this._pending ?? []) {
            try {
                GLib.source_remove(id);
            } catch (e) {
                // 已经执行过了
            }
        }
        this._pending?.clear();
        this._pending = null;

        for (const [id, signalId] of this._widgetSignals ?? []) {
            const win = this._widgetWindows.get(id);
            if (win && signalId) {
                try {
                    win.disconnect(signalId);
                } catch (e) {
                    // ignore
                }
            }
        }
        this._widgetSignals?.clear();

        // 撤掉我们加在窗口上的标记，让窗口恢复普通行为
        const windows = new Set(listAllWindows());
        for (const win of this._widgetWindows?.values() ?? [])
            windows.add(win);

        for (const win of windows) {
            if (!isOurWindow(win))
                continue;
            try {
                win.unstick();
            } catch (e) {
                // ignore
            }
            setSkipTaskbar(win, false);
            if (widgetIdFromWindow(win))
                restoreWindowType(win);
        }

        this._widgetWindows?.clear();
        this._widgetWindows = null;
    }

    _onBusAcquired(connection) {
        if (!this._enabled)
            return;
        this._dbusConnection = connection;
        this._exportWidgetActions(connection);
    }

    _exportWidgetActions(connection) {
        if (this._actionGroupId)
            return;
        this._actionGroup = new Gio.SimpleActionGroup();

        const nudge = new Gio.SimpleAction({
            name: 'NudgeWidget',
            parameter_type: new GLib.VariantType('(sii)'),
        });
        nudge.connect('activate', (_action, parameters) => {
            const [id, dx, dy] = parameters.deep_unpack();
            this._nudgeWidget(id, dx, dy);
        });
        this._actionGroup.add_action(nudge);

        const snap = new Gio.SimpleAction({
            name: 'SnapWidget',
            parameter_type: new GLib.VariantType('(si)'),
        });
        snap.connect('activate', (_action, parameters) => {
            const [id, gridSize] = parameters.deep_unpack();
            this._snapWidget(id, gridSize);
        });
        this._actionGroup.add_action(snap);

        const resize = new Gio.SimpleAction({
            name: 'ResizeWidget',
            parameter_type: new GLib.VariantType('(sii)'),
        });
        resize.connect('activate', (_action, parameters) => {
            const [id, width, height] = parameters.deep_unpack();
            this._resizeWidget(id, width, height);
        });
        this._actionGroup.add_action(resize);

        this._actionGroupId = connection.export_action_group(WIDGET_PATH, this._actionGroup);
    }

    _onBusLost() {
        if (this._dbusConnection && this._actionGroupId) {
            try {
                this._dbusConnection.unexport_action_group(this._actionGroupId);
            } catch (e) {
                // ignore
            }
        }
        this._actionGroupId = 0;
        this._actionGroup = null;
        this._dbusConnection = null;
    }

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
        if (!win || !this._enabled)
            return;

        const widgetId = widgetIdFromWindow(win);
        if (widgetId) {
            this._handleWidgetWindow(win, widgetId);
            return;
        }

        if (matchesStatsWindow(win)) {
            this._handleWindow(win);
            return;
        }

        // window-created 触发时窗口刚诞生，title / wm_class / app_id 往往还是空的，
        // 直接匹配会漏掉目标窗口。等它映射完成后再确认一次。
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RECHECK_DELAY_MS, () => {
            this._pending?.delete(id);
            if (!this._enabled)
                return GLib.SOURCE_REMOVE;
            try {
                const candidateId = widgetIdFromWindow(win);
                if (candidateId)
                    this._handleWidgetWindow(win, candidateId);
                else if (matchesStatsWindow(win))
                    this._handleWindow(win);
            } catch (e) {
                // 窗口可能已经销毁
            }
            return GLib.SOURCE_REMOVE;
        });
        this._pending?.add(id);
    }

    /** 对已确认的监视器窗口施加所有窗口管理器层面的设置。 */
    _handleWindow(win) {
        this._applyWindowFlags(win);
        if (this._pinRight)
            this._scheduleMove(win, 0);
    }

    _handleWidgetWindow(win, id) {
        if (this._widgetWindows.get(id) === win)
            return;

        // 使用普通窗口 + lower()，保持桌面层级的同时确保能接收鼠标事件。
        // DESKTOP 类型窗口在部分 GNOME 版本上不允许拖动或输入。
        restoreWindowType(win);
        this._applyWindowFlags(win);
        this._widgetWindows.set(id, win);

        try {
            const signalId = win.connect('unmanaged', () => {
                if (this._widgetWindows.get(id) === win)
                    this._widgetWindows.delete(id);
                this._widgetLastValid.delete(id);
                this._widgetSignals.delete(id);
            });
            this._widgetSignals.set(id, signalId);
        } catch (e) {
            // 某些版本没有 unmanaged 信号
        }

        this._scheduleWidgetMove(win, id, 0);
    }

    _scheduleWidgetMove(win, id, attempt) {
        if (attempt >= MAX_ATTEMPTS || !this._enabled)
            return;

        const timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RETRY_DELAY_MS, () => {
            this._pending?.delete(timerId);
            if (!this._enabled)
                return GLib.SOURCE_REMOVE;

            let rect = null;
            try {
                rect = win.get_frame_rect();
            } catch (e) {
                return GLib.SOURCE_REMOVE;
            }

            if (!rect || rect.width <= 1 || rect.height <= 1) {
                this._scheduleWidgetMove(win, id, attempt + 1);
                return GLib.SOURCE_REMOVE;
            }

            const record = readWidgetRecord(id);
            const x = Number.isFinite(record?.x) ? record.x : 80;
            const y = Number.isFinite(record?.y) ? record.y : 80;
            const area = workAreaFor(win);
            const clampedX = clamp(x, area.x, area.x + area.width - rect.width);
            const clampedY = clamp(y, area.y, area.y + area.height - rect.height);
            moveWindow(win, clampedX, clampedY);
            this._widgetLastValid.set(id, {x: clampedX, y: clampedY});
            try {
                win.lower();
            } catch (e) {
                // ignore
            }
            return GLib.SOURCE_REMOVE;
        });
        this._pending?.add(timerId);
    }

    _repositionWidgets() {
        for (const [id, win] of this._widgetWindows ?? []) {
            try {
                const record = readWidgetRecord(id);
                if (!record)
                    continue;
                const rect = win.get_frame_rect();
                const area = workAreaFor(win);
                moveWindow(
                    win,
                    clamp(record.x, area.x, area.x + area.width - rect.width),
                    clamp(record.y, area.y, area.y + area.height - rect.height));
            } catch (e) {
                // 窗口可能已经销毁
            }
        }
    }

    _findWidgetWindow(id) {
        const known = this._widgetWindows.get(id);
        if (known)
            return known;

        for (const win of listAllWindows()) {
            if (widgetIdFromWindow(win) === id) {
                this._widgetWindows.set(id, win);
                return win;
            }
        }
        return null;
    }

    _positionOf(win) {
        const rect = win.get_frame_rect();
        return [Math.round(rect.x), Math.round(rect.y)];
    }

    _nudgeWidget(id, dx, dy) {
        const win = this._findWidgetWindow(id);
        if (!win)
            return;
        const rect = win.get_frame_rect();
        const area = workAreaFor(win);
        const x = clamp(rect.x + dx, area.x, area.x + area.width - rect.width);
        const y = clamp(rect.y + dy, area.y, area.y + area.height - rect.height);
        moveWindow(win, x, y);
        if (this._canPlace(id, x, y, rect.width, rect.height))
            this._widgetLastValid.set(id, {x, y});
    }

    _snapWidget(id, gridSize) {
        const win = this._findWidgetWindow(id);
        if (!win)
            return;
        const rect = win.get_frame_rect();
        const step = Math.max(8, Math.round(gridSize));
        const x = Math.round(rect.x / step) * step;
        const y = Math.round(rect.y / step) * step;
        let finalRect = rect;
        if (this._canPlace(id, x, y, rect.width, rect.height)) {
            moveWindow(win, x, y);
            finalRect = {...rect, x, y};
            this._widgetLastValid.set(id, {x, y});
        } else {
            const last = this._widgetLastValid.get(id) ?? {x: rect.x, y: rect.y};
            moveWindow(win, last.x, last.y);
            finalRect = {...rect, x: last.x, y: last.y};
        }
        saveWidgetRect(id, finalRect);
    }

    _resizeWidget(id, width, height) {
        const win = this._findWidgetWindow(id);
        if (!win)
            return;
        const rect = win.get_frame_rect();
        const area = workAreaFor(win);
        const nextWidth = clamp(width, 160, area.width);
        const nextHeight = clamp(height, 100, area.height);
        if (!this._canPlace(id, rect.x, rect.y, nextWidth, nextHeight))
            return;
        resizeWindow(win, rect.x, rect.y, nextWidth, nextHeight);
        saveWidgetRect(id, {...rect, width: nextWidth, height: nextHeight});
    }

    _canPlace(id, x, y, width, height, gap = 8) {
        const candidate = {x, y, width, height};
        for (const [otherId, win] of this._widgetWindows ?? []) {
            if (otherId === id)
                continue;
            try {
                if (rectanglesOverlap(candidate, win.get_frame_rect(), gap))
                    return false;
            } catch (e) {
                // 窗口可能已经销毁
            }
        }
        return true;
    }

    GetWidgetPosition(id) {
        const win = this._findWidgetWindow(id);
        const position = win ? this._positionOf(win) : [-1, -1];
        return new GLib.Variant('((ii))', [position]);
    }

    MoveWidget(id, x, y) {
        const win = this._findWidgetWindow(id);
        if (!win)
            return new GLib.Variant('(b)', [false]);
        const rect = win.get_frame_rect();
        const area = workAreaFor(win);
        const nextX = clamp(x, area.x, area.x + area.width - rect.width);
        const nextY = clamp(y, area.y, area.y + area.height - rect.height);
        const moved = moveWindow(win, nextX, nextY);
        return new GLib.Variant('(b)', [moved]);
    }

    CanPlaceWidget(id, x, y, width, height) {
        const win = this._findWidgetWindow(id);
        if (!win)
            return new GLib.Variant('(b)', [false]);
        const rect = win.get_frame_rect();
        const area = workAreaFor(win);
        const nextX = clamp(x, area.x, area.x + area.width - rect.width);
        const nextY = clamp(y, area.y, area.y + area.height - rect.height);
        return new GLib.Variant('(b)', [
            this._canPlace(id, nextX, nextY, width, height),
        ]);
    }

    SnapWidget(id, gridSize) {
        const win = this._findWidgetWindow(id);
        if (!win)
            return new GLib.Variant('((ii))', [[-1, -1]]);

        const step = Math.max(8, Math.round(gridSize));
        const rect = win.get_frame_rect();
        const [x, y] = this._positionOf(win);
        const snappedX = Math.round(x / step) * step;
        const snappedY = Math.round(y / step) * step;
        if (this._canPlace(id, snappedX, snappedY, rect.width, rect.height))
            this.MoveWidget(id, snappedX, snappedY);
        return new GLib.Variant('((ii))', [this._positionOf(win)]);
    }

    ResizeWidget(id, width, height) {
        const win = this._findWidgetWindow(id);
        if (!win)
            return new GLib.Variant('(b)', [false]);
        const rect = win.get_frame_rect();
        const area = workAreaFor(win);
        const nextWidth = clamp(width, 160, area.width);
        const nextHeight = clamp(height, 100, area.height);
        if (!this._canPlace(id, rect.x, rect.y, nextWidth, nextHeight))
            return new GLib.Variant('(b)', [false]);
        const resized = resizeWindow(win, rect.x, rect.y, nextWidth, nextHeight);
        return new GLib.Variant('(b)', [resized]);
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
            let y = Math.round(area.y + this._margin);
            if (rect.height > area.height - this._margin * 2)
                y = Math.round(area.y);

            moveWindow(win, x, y);
            return GLib.SOURCE_REMOVE;
        });

        this._pending?.add(id);
    }
}
