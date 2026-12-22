// SPDX-License-Identifier: GPL-3.0-or-later

export const WIDGET_TYPES = {
    featured: {
        title: '精选台历',
        description: '图片背景与当日日历',
        width: 360,
        height: 240,
        image: true,
    },
    date: {
        title: '日期',
        description: '日期、星期与农历',
        width: 207,
        height: 200,
        image: false,
    },
    month: {
        title: '月历',
        description: '本月日期网格',
        width: 350,
        height: 370,
        image: false,
    },
    combo: {
        title: '组合日历',
        description: '月历与模拟时钟',
        width: 430,
        height: 380,
        image: false,
    },
    agenda: {
        title: '临近日程',
        description: '近期日程与传统节日',
        width: 350,
        height: 400,
        image: false,
    },
    countdown: {
        title: '倒数日',
        description: '自定义目标日期倒数',
        width: 300,
        height: 200,
        image: false,
    },
};

export const WIDGET_TYPE_ORDER = Object.keys(WIDGET_TYPES);

export function isWidgetType(type) {
    return Object.prototype.hasOwnProperty.call(WIDGET_TYPES, type);
}

export function widgetTitle(type) {
    return WIDGET_TYPES[type]?.title ?? '桌面小组件';
}

export function defaultWidgetSettings(type) {
    switch (type) {
    case 'featured':
        return {
            showLunar: true,
            showHoliday: true,
            imageOverride: null,
        };
    case 'date':
        return {
            showLunar: true,
            showHoliday: true,
        };
    case 'month':
        return {
            showLunar: true,
            showHoliday: true,
            weekStart: 1,
        };
    case 'combo':
        return {
            showLunar: true,
            showHoliday: true,
            showSeconds: true,
            hour24: true,
        };
    case 'agenda':
        return {
            days: 14,
            maxEvents: 5,
            showLunar: true,
        };
    case 'countdown':
        return {
            title: '我的目标',
            targetDate: '',
            targetTime: '00:00',
            showTime: false,
        };
    default:
        return {};
    }
}

export function normalizeWidgetSettings(type, value = {}) {
    const defaults = defaultWidgetSettings(type);
    const merged = {...defaults, ...(value && typeof value === 'object' ? value : {})};

    for (const key of ['showLunar', 'showHoliday', 'showSeconds', 'hour24', 'showTime']) {
        if (typeof merged[key] === 'boolean')
            continue;
        merged[key] = defaults[key];
    }

    if (type === 'month')
        merged.weekStart = merged.weekStart === 0 ? 0 : 1;

    if (type === 'agenda') {
        merged.days = Math.max(1, Math.min(90, Number.parseInt(merged.days, 10) || 14));
        merged.maxEvents = Math.max(1, Math.min(20, Number.parseInt(merged.maxEvents, 10) || 5));
    }

    if (type === 'countdown') {
        merged.title = String(merged.title || defaults.title).slice(0, 80);
        merged.targetDate = /^\d{4}-\d{2}-\d{2}$/.test(merged.targetDate ?? '')
            ? merged.targetDate
            : '';
        merged.targetTime = /^\d{2}:\d{2}$/.test(merged.targetTime ?? '')
            ? merged.targetTime
            : defaults.targetTime;
    }

    if (type === 'featured') {
        merged.imageOverride = merged.imageOverride && typeof merged.imageOverride === 'object'
            ? {...merged.imageOverride}
            : null;
    }

    return merged;
}
