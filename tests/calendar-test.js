// SPDX-License-Identifier: GPL-3.0-or-later

import GLib from 'gi://GLib';

import {
    buildMonthGrid,
    dateKey,
    formatLunar,
    holidayForDate,
    holidayInfoForDate,
    isSameDay,
    lunarFestival,
    solarTerm,
} from '../lib/widgets/calendar.js';

let passed = 0;
let failed = 0;

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function equal(actual, expected, message) {
    assert(actual === expected, `${message}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}

function test(name, callback) {
    try {
        callback();
        passed++;
        print(`✓ ${name}`);
    } catch (error) {
        failed++;
        printerr(`✗ ${name}：${error.message}`);
    }
}

function parseDate(key) {
    const [year, month, day] = key.split('-').map(Number);
    return new Date(year, month - 1, day);
}

function readHolidayData() {
    const [modulePath] = GLib.filename_from_uri(import.meta.url);
    const path = GLib.build_filenamev([
        GLib.path_get_dirname(modulePath),
        '../data/holidays-2025-2027.json',
    ]);
    const [ok, contents] = GLib.file_get_contents(path);
    assert(ok, '节假日 JSON 应可读取');
    return JSON.parse(new TextDecoder('utf-8').decode(contents));
}

test('今天：默认当月网格唯一标记今天，并支持注入比较日期', () => {
    const now = new Date();
    const grid = buildMonthGrid(now.getFullYear(), now.getMonth() + 1);
    const todayCells = grid.filter(cell => cell?.isToday);
    equal(todayCells.length, 1, '默认网格中今天应出现一次');
    equal(dateKey(todayCells[0].date), dateKey(now), '今天应为本地自然日');
    assert(isSameDay(now, new Date(now.getTime())), '同一自然日应相等');
    assert(!isSameDay(now, new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)), '不同日期不应相等');

    const reference = new Date(2026, 1, 14);
    const injected = buildMonthGrid(2026, 2, {today: reference});
    equal(injected.filter(cell => cell?.isToday).length, 1, '注入日期应只匹配一次');
    equal(injected.find(cell => cell?.isToday).dateKey, '2026-02-14', '今天应取注入日期');
});

test('月份网格：周一开头、七列、补齐相邻月份', () => {
    const grid = buildMonthGrid(2026, 2, {today: new Date(2026, 1, 17)});
    equal(grid.length % 7, 0, '网格长度应为 7 的倍数');
    assert(grid.length >= 28 && grid.length <= 42, '月历应包含 4—6 周');
    equal(grid[0].dateKey, '2026-01-26', '2026 年 2 月应从 1 月 26 日开始');
    equal(grid[0].date.getDay(), 1, '首列应为周一');
    equal(grid[6].date.getDay(), 0, '末列应为周日');
    equal(grid[7].date.getDay(), 1, '第二行首列应为周一');

    const current = grid.filter(cell => cell.isCurrentMonth);
    equal(current.length, 28, '2026 年 2 月有 28 天');
    equal(current[0].dateKey, '2026-02-01', '当月首日');
    equal(current.at(-1).dateKey, '2026-02-28', '当月末日');
    assert(grid.some(cell => cell.isAdjacent), '默认应包含相邻月份日期');
    for (let index = 0; index < grid.length; index += 7) {
        for (let column = 1; column < 7; column++)
            equal(grid[index + column].date.getTime() - grid[index + column - 1].date.getTime(), 86400000,
                '网格日期应逐日连续');
    }
});

test('月份网格：可配置周日开头、排除相邻日期、处理闰年', () => {
    const sundayFirst = buildMonthGrid(2026, 2, {weekStartsOn: 0, includeAdjacent: false});
    equal(buildMonthGrid(2026, 3, {includeAdjacent: false})[0], null,
        '不包含相邻月份时应以 null 补齐');
    equal(sundayFirst[0].dateKey, '2026-02-01', '2026 年 2 月 1 日为周日');
    equal(sundayFirst[0].date.getDay(), 0, '首列应为周日');
    equal(sundayFirst.length % 7, 0, '排除相邻日期后仍应保持七列');
    equal(sundayFirst.filter(Boolean).length, 28, '排除相邻日期后仅保留当月日期');

    const leapFebruary = buildMonthGrid(2028, 2, {includeAdjacent: false}).filter(Boolean);
    equal(leapFebruary.length, 29, '2028 年闰二月应有 29 天');
    equal(leapFebruary.at(-1).dateKey, '2028-02-29', '闰日应正确构造');

    const earlyYear = buildMonthGrid(99, 1, {includeAdjacent: false}).filter(Boolean);
    equal(earlyYear[0].year, 99, '两位数年份不应被映射到 1999 年');

    let threw = false;
    try {
        buildMonthGrid(2026, 13);
    } catch (error) {
        threw = error instanceof RangeError;
    }
    assert(threw, '非法月份应抛出 RangeError');

    threw = false;
    try {
        buildMonthGrid(2026, 2, {weekStartsOn: 7});
    } catch (error) {
        threw = error instanceof RangeError;
    }
    assert(threw, '非法每周起始日应抛出 RangeError');
});

test('农历：Intl 中国历转换初一、普通日期和闰月', () => {
    equal(formatLunar(new Date(2026, 1, 17)), '正月初一', '2026 年春节');
    equal(formatLunar(new Date(2025, 0, 29)), '正月初一', '2025 年正月初一');
    equal(formatLunar(new Date(2025, 0, 30)), '正月初二', '2025 年正月初二');
    equal(formatLunar(new Date(2025, 9, 6)), '八月十五', '2025 年中秋节');
    equal(formatLunar(new Date(2025, 6, 25)), '闰六月初一', '2025 年闰六月初一');
    equal(formatLunar(new Date(2026, 11, 22)), '十一月十四', '2026 年冬至对应农历日期');
    equal(formatLunar(new Date('invalid')), '', '无效日期应返回空字符串');
});

test('农历节日：春节、元宵、端午、中秋、重阳', () => {
    equal(lunarFestival(new Date(2026, 1, 17)), '春节', '正月初一');
    equal(lunarFestival(new Date(2026, 2, 3)), '元宵节', '正月十五');
    equal(lunarFestival(new Date(2026, 5, 19)), '端午节', '五月初五');
    equal(lunarFestival(new Date(2025, 9, 6)), '中秋节', '八月十五');
    equal(lunarFestival(new Date(2025, 9, 29)), '重阳节', '九月初九');
    equal(lunarFestival(new Date(2026, 1, 18)), '', '普通农历日期');
    equal(lunarFestival(new Date('invalid')), '', '无效日期');
});

test('节假日：2025—2027 官方放假与调休上班', () => {
    equal(holidayForDate(parseDate('2025-01-29')), '春节', '2025 年春节休假日');
    equal(holidayForDate(parseDate('2025-10-06')), '国庆节、中秋节', '2025 年国庆中秋连休');
    equal(holidayForDate(parseDate('2025-10-11')), '班', '2025 年国庆调休上班');
    equal(holidayForDate(parseDate('2026-01-04')), '班', '2026 年元旦调休上班');
    equal(holidayForDate(parseDate('2026-02-15')), '春节', '2026 年春节休假日');
    equal(holidayForDate(parseDate('2026-10-10')), '班', '2026 年国庆调休上班');
    equal(holidayForDate(parseDate('2027-02-06')), '春节', '2027 年春节休假日');
    equal(holidayForDate(parseDate('2027-06-09')), '端午节', '2027 年端午单日放假');
    equal(holidayForDate(parseDate('2027-09-15')), '中秋节', '2027 年中秋单日放假');
    equal(holidayForDate(parseDate('2027-09-26')), '班', '2027 年国庆调休上班');
    equal(holidayForDate(parseDate('2026-02-08')), '', '普通周末不应被标成节假日');
    equal(holidayForDate(parseDate('2024-10-01')), '', '数据范围外不应猜测');
    equal(holidayForDate(new Date('invalid')), '', '无效日期');
});

test('节假日 JSON：区间天数、调休列表和覆盖范围一致', () => {
    const data = readHolidayData();
    equal(data.holidays.length, 20, '三年共 20 个放假安排');
    const holidayDates = new Set();
    const listedWorkdays = new Set();

    for (const holiday of data.holidays) {
        const start = parseDate(holiday.start);
        const end = parseDate(holiday.end);
        assert(start <= end, `${holiday.name} 的起止日期应有效`);
        const actualDays = Math.round((end - start) / 86400000) + 1;
        equal(actualDays, holiday.days, `${holiday.name} 放假天数`);
        for (const key of holiday.makeupWorkdays)
            listedWorkdays.add(key);

        for (let date = new Date(start); date <= end; date.setDate(date.getDate() + 1)) {
            const key = dateKey(date);
            assert(!holidayDates.has(key), `放假日期不应重复：${key}`);
            holidayDates.add(key);
            equal(holidayInfoForDate(date)?.name, holiday.name, `${key} 的节日名`);
            assert(holidayInfoForDate(date).isHoliday, `${key} 应标记为休假日`);
        }
    }

    equal(listedWorkdays.size, data.workdays.length, '各假期内的调休上班日不应重复');
    for (const workday of data.workdays) {
        equal(listedWorkdays.has(workday.date), true, `${workday.date} 应在假期安排中声明`);
        const date = parseDate(workday.date);
        assert(date.getDay() === 0 || date.getDay() === 6, `${workday.date} 应为周末调休`);
        equal(holidayInfoForDate(date)?.isWorkday, true, `${workday.date} 应标记为上班日`);
    }

    const grid = buildMonthGrid(2025, 1, {today: parseDate('2025-01-01')});
    const festivalCell = grid.find(cell => cell?.dateKey === '2025-01-29');
    equal(festivalCell.lunar, '正月初一', '网格应包含农历文本');
    equal(festivalCell.lunarFestival, '春节', '正月初一应标记春节');
    equal(festivalCell.holiday, '春节', '网格应包含节假日文本');
});

test('节气：未接入可靠天文算法时明确返回空字符串', () => {
    equal(solarTerm(parseDate('2026-06-21')), '', '夏至也不应伪造节气结果');
    equal(solarTerm(new Date('invalid')), '', '无效日期');
});

print(`\n日历测试：${passed} 项通过，${failed} 项失败`);
if (failed > 0)
    throw new Error(`日历测试失败：${failed} 项`);
