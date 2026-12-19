// SPDX-License-Identifier: GPL-3.0-or-later

import GLib from 'gi://GLib';

const CONFIG_DIR = GLib.build_filenamev([GLib.get_user_config_dir(), 'macos-stats']);
const CONFIG_FILE = GLib.build_filenamev([CONFIG_DIR, 'config.json']);

export const DEFAULTS = {
    theme: 'dark',
    opacity: 88,
    width: 0,          // 0 = 按屏幕自动适配
    displayMode: 'bar', // 'bar' = 条形/折线，'ring' = 圆环
    pinRight: true,    // 启动时贴到屏幕右侧（需要定位辅助扩展）
    edgeMargin: 12,    // 距屏幕右侧/顶部的像素
    stickToAllWorkspaces: true, // 在每个工作区都显示（需要定位辅助扩展）
    hideFromDock: true,         // 不在 dock / 任务栏里显示（需要定位辅助扩展）
    closeToTray: true,          // 点关闭时隐藏到系统托盘而不是退出
    startHidden: true,          // 启动后只驻留托盘（命令行 --show 可强制显示）
};

export function loadConfig() {
    try {
        const [ok, contents] = GLib.file_get_contents(CONFIG_FILE);
        if (!ok)
            return {...DEFAULTS};

        const parsed = JSON.parse(new TextDecoder('utf-8').decode(contents));
        return {...DEFAULTS, ...parsed};
    } catch (e) {
        return {...DEFAULTS};
    }
}

export function saveConfig(patch) {
    try {
        GLib.mkdir_with_parents(CONFIG_DIR, 0o755);
        const merged = {...loadConfig(), ...patch};
        GLib.file_set_contents(CONFIG_FILE, JSON.stringify(merged, null, 2));
        return true;
    } catch (e) {
        console.error(`[macos-stats] 保存配置失败: ${e.message}`);
        return false;
    }
}
