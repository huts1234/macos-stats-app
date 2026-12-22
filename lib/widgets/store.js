// SPDX-License-Identifier: GPL-3.0-or-later

import GLib from 'gi://GLib';

import {isWidgetType, normalizeWidgetSettings, WIDGET_TYPES} from './types.js';

const CONFIG_DIR = GLib.build_filenamev([GLib.get_user_config_dir(), 'macos-stats']);
const WIDGETS_FILE = GLib.build_filenamev([CONFIG_DIR, 'widgets.json']);

export const DEFAULT_WIDGET_STATE = {
    version: 1,
    gridSize: 20,
    theme: 'dark',
    icsSources: [],
    image: {
        mode: 'single',
        localPath: '',
        folderPath: '',
        order: 'random',
        interval: 'daily',
        unsplashAccessKey: '',
        unsplashQuery: 'nature,landscape',
    },
    widgets: [],
};

function finiteNumber(value, fallback, min, max) {
    const number = Number(value);
    if (!Number.isFinite(number))
        return fallback;
    return Math.max(min, Math.min(max, Math.round(number)));
}

const MIN_WIDGET_HEIGHT = {
    featured: 240,
    date: 200,
    month: 370,
    combo: 380,
    agenda: 400,
    countdown: 200,
};

export function normalizeWidgetState(value = {}) {
    const source = value && typeof value === 'object' ? value : {};
    const widgets = Array.isArray(source.widgets) ? source.widgets : [];

    return {
        version: 1,
        gridSize: finiteNumber(source.gridSize, DEFAULT_WIDGET_STATE.gridSize, 8, 100),
        theme: source.theme === 'light' ? 'light' : 'dark',
        icsSources: Array.isArray(source.icsSources)
            ? source.icsSources.filter(path => typeof path === 'string' && path)
            : [],
        image: {
            ...DEFAULT_WIDGET_STATE.image,
            ...(source.image && typeof source.image === 'object' ? source.image : {}),
        },
        widgets: widgets
            .filter(item => item && isWidgetType(item.type))
            .map(item => {
                const meta = WIDGET_TYPES[item.type];
                const legacyDateSize = item.type === 'date' &&
                    Number(item.width) === 230 && Number(item.height) === 180;
                return {
                    id: String(item.id || GLib.uuid_string_random()),
                    type: item.type,
                    x: finiteNumber(item.x, 80, -100000, 100000),
                    y: finiteNumber(item.y, 80, -100000, 100000),
                    width: finiteNumber(
                        legacyDateSize ? 207 : item.width, meta.width, 160, 1600),
                    height: finiteNumber(
                        legacyDateSize ? 200 : item.height,
                        meta.height, MIN_WIDGET_HEIGHT[item.type] ?? 100, 1600),
                    scale: Math.max(0.5, Math.min(2, Number(item.scale) || 1)),
                    theme: item.theme === 'light' || item.theme === 'dark' ? item.theme : 'auto',
                    settings: normalizeWidgetSettings(item.type, item.settings),
                };
            }),
    };
}

export function loadWidgetState() {
    try {
        const [ok, contents] = GLib.file_get_contents(WIDGETS_FILE);
        if (!ok)
            return normalizeWidgetState();
        return normalizeWidgetState(JSON.parse(new TextDecoder('utf-8').decode(contents)));
    } catch (e) {
        return normalizeWidgetState();
    }
}

export function saveWidgetState(state) {
    try {
        GLib.mkdir_with_parents(CONFIG_DIR, 0o755);
        const normalized = normalizeWidgetState(state);
        const temporary = `${WIDGETS_FILE}.tmp`;
        GLib.file_set_contents(temporary, JSON.stringify(normalized, null, 2));
        GLib.rename(temporary, WIDGETS_FILE);
        return normalized;
    } catch (e) {
        console.error(`[macos-stats-widgets] 保存配置失败: ${e.message}`);
        return null;
    }
}

export function createWidgetRecord(type, x = 80, y = 80) {
    if (!isWidgetType(type))
        throw new Error(`未知小组件类型: ${type}`);

    const meta = WIDGET_TYPES[type];
    return {
        id: GLib.uuid_string_random(),
        type,
        x: finiteNumber(x, 80, -100000, 100000),
        y: finiteNumber(y, 80, -100000, 100000),
        width: meta.width,
        height: meta.height,
        scale: 1,
        theme: 'auto',
        settings: normalizeWidgetSettings(type),
    };
}

export function findWidget(state, id) {
    return state.widgets.find(widget => widget.id === id) ?? null;
}

export function upsertWidget(state, widget) {
    const normalized = normalizeWidgetState({...state, widgets: [widget]}).widgets[0];
    const next = {
        ...state,
        widgets: [...state.widgets.filter(item => item.id !== normalized.id), normalized],
    };
    return saveWidgetState(next) ?? state;
}

export function removeWidget(state, id) {
    const next = {
        ...state,
        widgets: state.widgets.filter(widget => widget.id !== id),
    };
    return saveWidgetState(next) ?? state;
}

export function duplicateWidget(state, id, offset = 24) {
    const source = findWidget(state, id);
    if (!source)
        return {state, widget: null};

    const copy = createWidgetRecord(source.type, source.x + offset, source.y + offset);
    copy.width = source.width;
    copy.height = source.height;
    copy.scale = source.scale;
    copy.theme = source.theme;
    copy.settings = normalizeWidgetSettings(source.type, source.settings);

    return {
        state: upsertWidget(state, copy),
        widget: copy,
    };
}
