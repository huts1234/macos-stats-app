// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import system from 'system';

const configRoot = GLib.dir_make_tmp('macos-stats-events-XXXXXX');
if (!GLib.setenv('XDG_CONFIG_HOME', configRoot, true))
    throw new Error('无法隔离测试配置目录');

const moduleUri = GLib.filename_to_uri(
    GLib.build_filenamev([GLib.get_current_dir(), 'lib', 'widgets', 'events.js']), null);
const {
    parseIcs,
    eventsBetween,
    loadManualEvents,
    saveManualEvents,
    addManualEvent,
    updateManualEvent,
    removeManualEvent,
    agendaForDate,
    EventStore,
} = await import(moduleUri);

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function assertEqual(actual, expected, message) {
    assert(actual === expected, `${message}: 期望 ${expected}，实际 ${actual}`);
}

function localDate(year, month, day, hour = 0, minute = 0) {
    return new Date(year, month - 1, day, hour, minute, 0, 0);
}

function iso(date) {
    return date.toISOString();
}

function storeEventsBetween(store, start, end) {
    return store.eventsBetween(start, end);
}

function calendar(eventLines) {
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//macos-stats//test//ZH',
        'BEGIN:VEVENT', ...eventLines, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
}

function testSingleEvent() {
    const ics = calendar([
        'UID:single-1',
        'SUMMARY:项目\\, 会议\\; 第一场',
        'DESCRIPTION:第一行',
        ' 折叠的第二行\\n第三行',
        'DTSTART:20260110T013000Z',
        'DTEND:20260110T023000Z',
    ]);
    const events = parseIcs(ics, '测试日历');
    assertEqual(events.length, 1, '单次事件应被解析');
    assertEqual(events[0].summary, '项目, 会议; 第一场', 'SUMMARY 转义与折叠');
    assertEqual(events[0].description, '第一行折叠的第二行\n第三行', 'DESCRIPTION 折叠与转义');
    assertEqual(iso(events[0].start), '2026-01-10T01:30:00.000Z', 'UTC 开始时间');
    assertEqual(iso(events[0].end), '2026-01-10T02:30:00.000Z', 'UTC 结束时间');

    const store = new EventStore({manualPath: `${configRoot}/empty.json`});
    const file = `${configRoot}/single.ics`;
    GLib.file_set_contents(file, ics);
    store.addSource(file);
    const found = storeEventsBetween(store,
        new Date('2026-01-10T00:00:00Z'), new Date('2026-01-11T00:00:00Z'));
    assertEqual(found.length, 1, 'EventStore 应返回单次事件');
    assertEqual(found[0].sourceName, 'single.ics', '默认来源名称应为文件名');
    assertEqual(found[0].source, file, '事件应记录来源路径');
    assertEqual(found[0].allDay, false, 'DATE-TIME 不是全天事件');
    store.destroy();
}

function testTimezoneAndAllDay() {
    const ics = calendar([
        'UID:tz-1',
        'SUMMARY:上海会议',
        'DTSTART;TZID=Asia/Shanghai:20260110T090000',
        'DTEND;TZID=Asia/Shanghai:20260110T100000',
    ]);
    const event = parseIcs(ics)[0];
    assertEqual(iso(event.start), '2026-01-10T01:00:00.000Z', 'Asia/Shanghai 应转换到 UTC');

    const floating = parseIcs(calendar([
        'UID:floating',
        'SUMMARY:本地时间',
        'DTSTART;TZID=Unknown/Nowhere:20260110T090000',
        'DTEND;TZID=Unknown/Nowhere:20260110T100000',
    ]))[0];
    assertEqual(iso(floating.start), iso(localDate(2026, 1, 10, 9)), '未知 TZID 应降级为本地时间');

    const allDay = parseIcs(calendar([
        'UID:all-day',
        'SUMMARY:全天',
        'DTSTART;VALUE=DATE:20260110',
        'DTEND;VALUE=DATE:20260112',
    ]))[0];
    assertEqual(allDay.allDay, true, 'DATE 应标记为全天事件');
    assertEqual(iso(allDay.end), iso(localDate(2026, 1, 12)), '全天事件的 DTEND 是排他日期');
}

function testCrossDay() {
    const ics = calendar([
        'UID:cross-day',
        'SUMMARY:跨天值班',
        'DTSTART:20260110T230000',
        'DTEND:20260111T010000',
    ]);
    const store = new EventStore({manualPath: `${configRoot}/empty.json`});
    const file = `${configRoot}/cross-day.ics`;
    GLib.file_set_contents(file, ics);
    store.addSource(file);

    const firstDay = storeEventsBetween(store,
        localDate(2026, 1, 10), localDate(2026, 1, 11));
    const secondDay = storeEventsBetween(store,
        localDate(2026, 1, 11), localDate(2026, 1, 12));
    assertEqual(firstDay.length, 1, '跨天事件开始日应出现');
    assertEqual(secondDay.length, 1, '跨天事件结束日应出现');
    assertEqual(firstDay[0].id, secondDay[0].id, '跨天事件应保持同一 ID');

    const agenda = new EventStore({manualPath: `${configRoot}/empty.json`});
    agenda.addSource(file);
    const twoDays = agenda.eventsBetween(localDate(2026, 1, 10), localDate(2026, 1, 12));
    assertEqual(twoDays.length, 1, '同一多日查询中跨天事件只返回一次');
    agenda.destroy();
    store.destroy();
}

function testRecurringEvents() {
    const store = new EventStore({manualPath: `${configRoot}/empty.json`});
    const file = `${configRoot}/recurring.ics`;
    const ics = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:daily',
        'SUMMARY:每日站会',
        'DTSTART:20260101T090000',
        'DTEND:20260101T091500',
        'RRULE:FREQ=DAILY;COUNT=3',
        'EXDATE:20260102T090000',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:weekly',
        'SUMMARY:一三五',
        'DTSTART:20260105T140000',
        'DTEND:20260105T150000',
        'RRULE:FREQ=WEEKLY;BYDAY=FR,MO,WE;COUNT=4',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:monthly',
        'SUMMARY:月末',
        'DTSTART:20260131T100000',
        'DTEND:20260131T110000',
        'RRULE:FREQ=MONTHLY;COUNT=3',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:yearly',
        'SUMMARY:闰日',
        'DTSTART:20240229T120000',
        'DTEND:20240229T130000',
        'RRULE:FREQ=YEARLY;COUNT=2',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:until',
        'SUMMARY:截止',
        'DTSTART;VALUE=DATE:20260101',
        'DTEND;VALUE=DATE:20260102',
        'RRULE:FREQ=DAILY;INTERVAL=2;UNTIL=20260105',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:until-utc',
        'SUMMARY:UTC 截止',
        'DTSTART:20260101T000000Z',
        'DTEND:20260101T010000Z',
        'RRULE:FREQ=DAILY;UNTIL=20260102T000000Z',
        'END:VEVENT',
        'END:VCALENDAR',
    ].join('\r\n');
    GLib.file_set_contents(file, ics);
    store.addSource(file);

    const daily = store.eventsBetween(localDate(2026, 1, 1), localDate(2026, 1, 6))
        .filter(event => event.uid === 'daily');
    assertEqual(daily.length, 2, 'COUNT 与 EXDATE 应共同限制每日重复');
    assertEqual(daily[0].start.getDate(), 1, 'EXDATE 不应排除第一天');
    assertEqual(daily[1].start.getDate(), 3, '被 EXDATE 排除的第二天不应出现');

    const weekly = store.eventsBetween(localDate(2026, 1, 5), localDate(2026, 1, 16))
        .filter(event => event.uid === 'weekly');
    assertEqual(weekly.length, 4, 'WEEKLY BYDAY 应生成四次');
    assertEqual(weekly.map(event => event.start.getDate()).join(','), '5,7,9,12',
        'BYDAY 应按时间排序并跨周展开');

    const monthly = store.eventsBetween(localDate(2026, 1, 1), localDate(2026, 6, 1))
        .filter(event => event.uid === 'monthly');
    assertEqual(monthly.map(event => `${event.start.getMonth() + 1}-${event.start.getDate()}`).join(','),
        '1-31,3-31,5-31', 'MONTHLY 应跳过不存在的日期');

    const yearly = store.eventsBetween(localDate(2024, 1, 1), localDate(2029, 1, 1))
        .filter(event => event.uid === 'yearly');
    assertEqual(yearly.map(event => event.start.getFullYear()).join(','), '2024,2028',
        'YEARLY 应保留下一个有效闰日');

    const until = store.eventsBetween(localDate(2026, 1, 1), localDate(2026, 1, 10))
        .filter(event => event.uid === 'until');
    assertEqual(until.map(event => event.start.getDate()).join(','), '1,3,5',
        'INTERVAL 与 DATE 形式 UNTIL 应生效');

    const untilUtc = store.eventsBetween(
        new Date('2026-01-01T00:00:00Z'), new Date('2026-01-04T00:00:00Z'))
        .filter(event => event.uid === 'until-utc');
    assertEqual(untilUtc.length, 2, 'UTC 形式 UNTIL 应包含截止时刻');
    store.destroy();
}

function testManualPersistence() {
    assertEqual(loadManualEvents().length, 0, '隔离目录中初始手动事件应为空');
    assertEqual(saveManualEvents([]), true, '保存空列表应成功');

    const added = addManualEvent({
        summary: '手动会议',
        description: '持久化测试',
        start: '2026-02-01T10:00:00',
        end: '2026-02-01T11:00:00',
    });
    assert(added !== null, '添加手动事件应成功');
    assert(added.id.startsWith('manual-'), '手动事件应生成稳定 ID');

    const loaded = loadManualEvents();
    assertEqual(loaded.length, 1, '手动事件应写入 JSON');
    assertEqual(loaded[0].summary, '手动会议', '手动事件标题应持久化');
    assertEqual(iso(loaded[0].start), iso(localDate(2026, 2, 1, 10)), '手动事件时间应可往返');
    assertEqual(loaded[0].source, 'manual', '手动事件应带来源标记');

    const updated = updateManualEvent(added.id, {summary: '已更新', allDay: false});
    assertEqual(updated.summary, '已更新', '更新手动事件应成功');
    assertEqual(loadManualEvents()[0].summary, '已更新', '更新结果应持久化');

    const manualFile = GLib.build_filenamev([configRoot, 'macos-stats', 'events.json']);
    assert(GLib.file_test(manualFile, GLib.FileTest.EXISTS), 'events.json 应位于隔离配置目录');

    const agenda = agendaForDate(localDate(2026, 2, 1), 1);
    assertEqual(agenda.length, 1, 'agendaForDate 应返回当天手动事件');
    assertEqual(agenda[0].summary, '已更新', 'agendaForDate 应返回最新手动事件');
    assertEqual(agendaForDate(localDate(2026, 2, 2), 1).length, 0, '非事件日期不应返回日程');

    const recurring = addManualEvent({
        summary: '手动重复',
        start: '2026-03-01',
        end: '2026-03-02',
        rrule: 'FREQ=DAILY;COUNT=2',
    });
    assertEqual(recurring.allDay, true, '日期字符串应识别为全天事件');
    assertEqual(eventsBetween(localDate(2026, 2, 1), localDate(2026, 3, 4)).length, 3,
        '默认事件查询应同时包含手动单次和重复事件');

    assertEqual(removeManualEvent(added.id), true, '删除手动事件应成功');
    assertEqual(removeManualEvent('does-not-exist'), false, '删除不存在的事件应返回 false');
    assertEqual(loadManualEvents().length, 1, '删除后只剩另一个手动事件');
    assertEqual(saveManualEvents([]), true, '清理手动事件应成功');
    assertEqual(loadManualEvents().length, 0, '清理后文件应为空列表');
}

function testSourceReload() {
    const manualPath = `${configRoot}/store-manual.json`;
    const store = new EventStore({manualPath});
    const file = `${configRoot}/reload.ics`;
    const makeIcs = summary => calendar([
        `UID:${summary}`,
        `SUMMARY:${summary}`,
        'DTSTART:20260401T090000Z',
        'DTEND:20260401T100000Z',
    ]);

    GLib.file_set_contents(file, makeIcs('旧事件'));
    assertEqual(store.addSource(file), 1, '添加 ICS 应返回事件数量');
    assertEqual(store.addSource(file), 1, '重复添加同一路径不应叠加旧监听器');
    assertEqual(store.getSources().length, 1, '来源路径应去重');

    GLib.file_set_contents(file, makeIcs('新事件'));
    assertEqual(store.reloadSource(file), 1, '手动 reload 应成功');
    const updated = store.eventsBetween(localDate(2026, 4, 1), localDate(2026, 4, 2));
    assertEqual(updated[0].summary, '新事件', 'reload 后应读取最新 ICS 内容');

    assertEqual(store.removeSource(file), true, '移除来源应成功');
    assertEqual(store.getSources().length, 0, '移除后不应保留来源');
    assertEqual(store.eventsBetween(localDate(2026, 4, 1), localDate(2026, 4, 2)).length, 0,
        '移除来源后不应返回旧事件');
    store.destroy();
}

async function testSourceMonitor() {
    const store = new EventStore({manualPath: `${configRoot}/monitor-manual.json`});
    const file = `${configRoot}/monitored.ics`;
    const makeIcs = summary => calendar([
        `UID:${summary}`,
        `SUMMARY:${summary}`,
        'DTSTART:20260501T090000Z',
        'DTEND:20260501T100000Z',
    ]);

    GLib.file_set_contents(file, makeIcs('监听前'));
    store.addSource(file);
    GLib.file_set_contents(file, makeIcs('监听后'));

    const loop = GLib.MainLoop.new(null, false);
    let attempts = 0;
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
        const events = store.eventsBetween(
            new Date('2026-05-01T00:00:00Z'), new Date('2026-05-02T00:00:00Z'));
        if (events[0]?.summary === '监听后' || ++attempts >= 60) {
            loop.quit();
            return GLib.SOURCE_REMOVE;
        }
        return GLib.SOURCE_CONTINUE;
    });
    loop.run();

    const events = store.eventsBetween(
        new Date('2026-05-01T00:00:00Z'), new Date('2026-05-02T00:00:00Z'));
    assertEqual(events[0]?.summary, '监听后', 'Gio.FileMonitor 应自动 reload ICS');
    store.destroy();
}

function removeTree(path) {
    const file = Gio.File.new_for_path(path);
    try {
        const info = file.query_info('standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        if (info.get_file_type() === Gio.FileType.DIRECTORY) {
            const enumerator = file.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let child;
            while ((child = enumerator.next_file(null)) !== null)
                removeTree(GLib.build_filenamev([path, child.get_name()]));
            enumerator.close(null);
        }
        file.delete(null);
    } catch (e) {
        // 测试清理失败不影响断言结果。
    }
}

try {
    testSingleEvent();
    print('✓ 单次事件、行折叠、转义与时区');
    testTimezoneAndAllDay();
    print('✓ TZID、本地降级与全天事件');
    testCrossDay();
    print('✓ 跨天事件');
    testRecurringEvents();
    print('✓ DAILY/WEEKLY/MONTHLY/YEARLY、INTERVAL、COUNT、UNTIL、EXDATE');
    testManualPersistence();
    print('✓ 手动事件持久化与 agendaForDate');
    testSourceReload();
    print('✓ EventStore 来源加载与 reload');
    await testSourceMonitor();
    print('✓ Gio.FileMonitor 自动 reload');
    print('events-test: 全部通过');
} catch (e) {
    printerr(`events-test: ${e.message}\n${e.stack}`);
    system.exit(1);
} finally {
    removeTree(configRoot);
}
