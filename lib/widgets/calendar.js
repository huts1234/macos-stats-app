// SPDX-License-Identifier: GPL-3.0-or-later

import GLib from 'gi://GLib';

// GJS 的 ES 模块暂不支持 JSON import attributes，因此用 GLib 同步读取数据。
const [MODULE_PATH] = GLib.filename_from_uri(import.meta.url);
const HOLIDAYS_FILE = GLib.build_filenamev([
    GLib.path_get_dirname(MODULE_PATH),
    '../../data/holidays-2025-2027.json',
]);
const LUNAR_FORMATTER = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', {
    month: 'long',
    day: 'numeric',
});
const LUNAR_DAYS = [
    '', '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
    '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
    '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十',
];
const LUNAR_FESTIVALS = new Map([
    ['1-1', '春节'],
    ['1-15', '元宵节'],
    ['2-2', '龙抬头'],
    ['5-5', '端午节'],
    ['7-7', '七夕节'],
    ['8-15', '中秋节'],
    ['9-9', '重阳节'],
    ['12-8', '腊八节'],
    ['12-23', '小年'],
]);

function loadHolidayData() {
    try {
        const [ok, contents] = GLib.file_get_contents(HOLIDAYS_FILE);
        if (!ok)
            throw new Error(GLib.get_file_error());

        const parsed = JSON.parse(new TextDecoder('utf-8').decode(contents));
        if (!Array.isArray(parsed.holidays) || !Array.isArray(parsed.workdays))
            throw new Error('节假日数据结构不完整');

        return parsed;
    } catch (error) {
        console.error(`[macos-stats] 读取节假日数据失败: ${error.message}`);
        return {holidays: [], workdays: []};
    }
}

const HOLIDAY_DATA = loadHolidayData();
const HOLIDAYS_BY_DATE = new Map();
const WORKDAYS_BY_DATE = new Map();

// new Date(y, m, d) 会把 0—99 年映射到 1900—1999 年，这里显式设置完整年份。
function localDate(year, month, day) {
    const date = new Date(0);
    date.setFullYear(year, month, day);
    date.setHours(0, 0, 0, 0);
    return date;
}

function eachDate(startKey, endKey, callback) {
    const [year, month, day] = startKey.split('-').map(Number);
    const current = localDate(year, month - 1, day);

    while (dateKey(current) <= endKey) {
        callback(current);
        current.setDate(current.getDate() + 1);
    }
}

for (const holiday of HOLIDAY_DATA.holidays) {
    eachDate(holiday.start, holiday.end, date => {
        HOLIDAYS_BY_DATE.set(dateKey(date), {
            name: holiday.name,
            date: dateKey(date),
            type: 'holiday',
            isHoliday: true,
            isWorkday: false,
        });
    });
}

for (const workday of HOLIDAY_DATA.workdays) {
    WORKDAYS_BY_DATE.set(workday.date, {
        name: workday.name,
        date: workday.date,
        type: 'workday',
        isHoliday: false,
        isWorkday: true,
    });
}

/** 本地区域日期键（YYYY-MM-DD），避免 toISOString() 的 UTC 时区偏移。 */
export function dateKey(date) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime()))
        return '';

    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-` +
        `${String(date.getDate()).padStart(2, '0')}`;
}

/** 判断两个 Date 是否为本地区域的同一自然日。 */
export function isSameDay(left, right) {
    const leftKey = dateKey(left);
    return leftKey !== '' && leftKey === dateKey(right);
}

/**
 * 使用 ICU 的中国农历日历输出「正月初一」这样的文本。
 * 部分 GJS/ICU 版本的 day part 为阿拉伯数字，这里仅将其渲染为中文。
 * 无效日期或运行环境缺少中国农历日历时返回空字符串。
 */
export function formatLunar(date) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime()))
        return '';

    try {
        const parts = LUNAR_FORMATTER.formatToParts(date);
        const month = parts.find(part => part.type === 'month')?.value ?? '';
        const day = parts.find(part => part.type === 'day')?.value ?? '';
        if (!month || !day)
            return '';

        let lunarDay = day;
        if (/^\d+$/.test(day))
            lunarDay = LUNAR_DAYS[Number(day)] ?? day;

        const lunarMonth = month.endsWith('月') ? month : `${month}月`;
        return `${lunarMonth}${lunarDay}`;
    } catch (error) {
        return '';
    }
}

/** 农历传统节日；非农历节日日期返回空字符串。 */
export function lunarFestival(date) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime()))
        return '';

    const parts = LUNAR_FORMATTER.formatToParts(date);
    const month = parts.find(part => part.type === 'month')?.value ?? '';
    const day = parts.find(part => part.type === 'day')?.value ?? '';
    if (!month || !day)
        return '';

    // 正月等月份名需转换成数字；闰月不属于常规节日。
    if (month.startsWith('闰'))
        return '';

    const monthNumber = ['正', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二']
        .indexOf(month.replace(/月$/, '')) + 1;
    const dayNumber = /^\d+$/.test(day) ? Number(day) : LUNAR_DAYS.indexOf(day);
    return LUNAR_FESTIVALS.get(`${monthNumber}-${dayNumber}`) ?? '';
}

/**
 * 节气名称。精确节气需要天文算法和运行地点数据，当前不猜测公历日期。
 * 保留稳定接口，明确返回空字符串，待接入可靠算法后再实现。
 */
export function solarTerm(date) {
    return '';
}

/**
 * 节假日文本：休假日返回节日名，调休上班日返回「班」，其他日期返回空字符串。
 * 仅 2025—2027 年有官方数据，范围外不会按星期推测。
 */
export function holidayForDate(date) {
    const info = holidayInfoForDate(date);
    if (!info)
        return '';

    return info.isWorkday ? '班' : info.name;
}

/** 结构化节假日信息；无安排时返回 null。 */
export function holidayInfoForDate(date) {
    const key = dateKey(date);
    if (!key)
        return null;

    return WORKDAYS_BY_DATE.get(key) ?? HOLIDAYS_BY_DATE.get(key) ?? null;
}

/**
 * 构造月历网格，每行 7 列、按周排列的扁平数组。
 *
 * @param {number} year 公历年
 * @param {number} month 公历月，1—12
 * @param {object} options
 * @param {number} options.weekStartsOn 每周起始日，0=周日、1=周一（默认）
 * @param {Date} options.today 用于 isToday 比较的日期，默认当前日期
 * @param {boolean} options.includeAdjacent 是否包含相邻月份日期，默认 true
 * @returns {Array<object|null>} includeAdjacent=false 时用 null 补齐网格
 */
export function buildMonthGrid(year, month, options = {}) {
    if (!Number.isInteger(year) || year < 1 || year > 9999 ||
        !Number.isInteger(month) || month < 1 || month > 12)
        throw new RangeError('年份和月份必须是有效的公历年、月（月从 1 开始）');

    const weekStartsOn = options.weekStartsOn ?? 1;
    if (!Number.isInteger(weekStartsOn) || weekStartsOn < 0 || weekStartsOn > 6)
        throw new RangeError('weekStartsOn 必须是 0—6 的整数');

    const today = options.today ?? new Date();
    if (!(today instanceof Date) || Number.isNaN(today.getTime()))
        throw new TypeError('today 必须是有效的 Date');

    const first = localDate(year, month - 1, 1);
    const daysInMonth = localDate(year, month, 0).getDate();
    const leadingDays = (first.getDay() - weekStartsOn + 7) % 7;
    const rows = Math.ceil((leadingDays + daysInMonth) / 7);
    const gridStart = localDate(year, month - 1, 1 - leadingDays);
    const includeAdjacent = options.includeAdjacent ?? true;
    const cells = [];

    for (let index = 0; index < rows * 7; index++) {
        const date = localDate(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + index);
        const isCurrentMonth = date.getMonth() === month - 1;
        if (!isCurrentMonth && !includeAdjacent) {
            cells.push(null);
            continue;
        }

        const holidayInfo = holidayInfoForDate(date);
        const weekend = date.getDay() === 0 || date.getDay() === 6;
        cells.push({
            date,
            dateKey: dateKey(date),
            year: date.getFullYear(),
            month: date.getMonth() + 1,
            day: date.getDate(),
            isCurrentMonth,
            isAdjacent: !isCurrentMonth,
            isToday: isSameDay(date, today),
            isWeekend: weekend,
            isHoliday: holidayInfo?.isHoliday ?? false,
            isWorkday: holidayInfo?.isWorkday ?? false,
            lunar: formatLunar(date),
            lunarFestival: lunarFestival(date),
            solarTerm: solarTerm(date),
            holiday: holidayForDate(date),
        });
    }

    return cells;
}
