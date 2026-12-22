// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const CONFIG_DIR = GLib.build_filenamev([GLib.get_user_config_dir(), 'macos-stats']);
const MANUAL_EVENTS_FILE = GLib.build_filenamev([CONFIG_DIR, 'events.json']);
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RECURRENCES = 100000;

// 没有 IANA 时区的旧日历常用 Windows 时区名，先转换成等价名称。
const TZID_ALIASES = {
    'China Standard Time': 'Asia/Shanghai',
    'Tokyo Standard Time': 'Asia/Tokyo',
    'Korea Standard Time': 'Asia/Seoul',
    'India Standard Time': 'Asia/Kolkata',
    'W. Europe Standard Time': 'Europe/Berlin',
    'Central Europe Standard Time': 'Europe/Prague',
    'GMT Standard Time': 'Europe/London',
    'Eastern Standard Time': 'America/New_York',
    'Central Standard Time': 'America/Chicago',
    'Mountain Standard Time': 'America/Denver',
    'Pacific Standard Time': 'America/Los_Angeles',
};

const dateTimeFormatters = new Map();

function asDate(value) {
    if (value instanceof Date)
        return new Date(value.getTime());

    if (typeof value === 'number')
        return new Date(value);

    if (typeof value === 'string' && value.trim()) {
        const text = value.trim();
        // 手动日程允许 ISO 8601；不带时间的日期按本地日历日解释。
        const dateOnly = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (dateOnly)
            return dateFromParts(+dateOnly[1], +dateOnly[2], +dateOnly[3]);

        const parsed = new Date(text);
        if (Number.isFinite(parsed.getTime()))
            return parsed;
    }

    return null;
}

function dateFromParts(year, month, day, hour = 0, minute = 0, second = 0) {
    const date = new Date(0);
    date.setFullYear(year, month - 1, day);
    date.setHours(hour, minute, second, 0);
    return date;
}

function dateKey(date) {
    return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function sameDate(a, b) {
    return a.getFullYear() === b.getFullYear() &&
        a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function addDays(date, days) {
    return dateFromParts(
        date.getFullYear(), date.getMonth() + 1, date.getDate() + days,
        date.getHours(), date.getMinutes(), date.getSeconds());
}

function addMonths(date, months, day = date.getDate()) {
    return dateFromParts(
        date.getFullYear(), date.getMonth() + 1 + months, day,
        date.getHours(), date.getMinutes(), date.getSeconds());
}

/** 展开 RFC 5545 行折叠：CRLF/LF 后的空格或制表符属于上一行。 */
function unfoldLines(text) {
    return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
        .replace(/\n[ \t]/g, '');
}

/** 在引号外查找分隔符，避免 TZID="...;..." 之类的参数被错误切分。 */
function splitOutsideQuotes(text, separator) {
    const parts = [];
    let quoted = false;
    let start = 0;

    for (let index = 0; index < text.length; index++) {
        const char = text[index];
        if (char === '"')
            quoted = !quoted;
        else if (char === separator && !quoted) {
            parts.push(text.slice(start, index));
            start = index + 1;
        }
    }

    parts.push(text.slice(start));
    return parts;
}

function parseContentLine(line) {
    const pieces = splitOutsideQuotes(line, ':');
    if (pieces.length < 2)
        return null;

    const head = pieces.shift();
    const value = pieces.join(':');
    const segments = splitOutsideQuotes(head, ';');
    const name = segments.shift().toUpperCase();
    const params = {};

    for (const segment of segments) {
        const equals = segment.indexOf('=');
        if (equals < 0)
            continue;

        const key = segment.slice(0, equals).toUpperCase();
        let paramValue = segment.slice(equals + 1);
        if (paramValue.startsWith('"') && paramValue.endsWith('"'))
            paramValue = paramValue.slice(1, -1);
        params[key] = paramValue;
    }

    return {name, params, value};
}

function unescapeText(value) {
    return value.replace(/\\([nN,;\\])/g, (_match, char) => {
        if (char.toLowerCase() === 'n')
            return '\n';
        return char;
    });
}

function timeZoneOffset(date, timeZone) {
    let formatter = dateTimeFormatters.get(timeZone);
    if (!formatter) {
        formatter = new Intl.DateTimeFormat('en-US', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hourCycle: 'h23',
        });
        dateTimeFormatters.set(timeZone, formatter);
    }

    const parts = {};
    for (const part of formatter.formatToParts(date))
        parts[part.type] = part.value;

    const wallTime = Date.UTC(
        +parts.year, +parts.month - 1, +parts.day,
        +parts.hour, +parts.minute, +parts.second);
    return wallTime - Math.floor(date.getTime() / 1000) * 1000;
}

/** 将 TZID 的墙上时间转换为时间戳；无法识别时按本地时间降级。 */
function zonedTimeToDate(parts, timeZone) {
    const {year, month, day, hour, minute, second} = parts;
    const wallTime = Date.UTC(year, month - 1, day, hour, minute, second);

    if (!timeZone)
        return dateFromParts(year, month, day, hour, minute, second);

    const zone = TZID_ALIASES[timeZone] ?? timeZone.replace(/^\//, '');
    try {
        // 第二次计算用于覆盖夏令时边界；夏令时空档会自然落到相邻有效时刻。
        let offset = timeZoneOffset(new Date(wallTime), zone);
        offset = timeZoneOffset(new Date(wallTime - offset), zone);
        return new Date(wallTime - offset);
    } catch (e) {
        return dateFromParts(year, month, day, hour, minute, second);
    }
}

function parseDateValue(value, params = {}) {
    const text = value.trim();
    const dateMatch = text.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (dateMatch || params.VALUE?.toUpperCase() === 'DATE') {
        if (!dateMatch)
            return null;
        const year = +dateMatch[1];
        const month = +dateMatch[2];
        const day = +dateMatch[3];
        const date = dateFromParts(year, month, day);
        if (date.getFullYear() !== year || date.getMonth() + 1 !== month ||
            date.getDate() !== day)
            return null;
        return {date, allDay: true};
    }

    const match = text.match(
        /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/i);
    if (!match)
        return null;

    const parts = {
        year: +match[1],
        month: +match[2],
        day: +match[3],
        hour: +match[4],
        minute: +match[5],
        second: +(match[6] ?? 0),
    };
    const calendarDate = dateFromParts(
        parts.year, parts.month, parts.day, parts.hour, parts.minute, parts.second);
    if (calendarDate.getFullYear() !== parts.year ||
        calendarDate.getMonth() + 1 !== parts.month ||
        calendarDate.getDate() !== parts.day ||
        calendarDate.getHours() !== parts.hour ||
        calendarDate.getMinutes() !== parts.minute ||
        calendarDate.getSeconds() !== parts.second)
        return null;

    const date = match[7]
        ? new Date(Date.UTC(
            parts.year, parts.month - 1, parts.day,
            parts.hour, parts.minute, parts.second))
        : zonedTimeToDate(parts, params.TZID);

    if (!Number.isFinite(date.getTime()))
        return null;
    return {date, allDay: false};
}

function parseDuration(value, allDay) {
    const match = value.match(
        /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i);
    if (!match)
        return null;

    const sign = match[1] === '-' ? -1 : 1;
    const weeks = +(match[2] ?? 0);
    const days = +(match[3] ?? 0);
    const hours = +(match[4] ?? 0);
    const minutes = +(match[5] ?? 0);
    const seconds = +(match[6] ?? 0);
    const milliseconds = sign * (
        weeks * 7 * DAY_MS + days * DAY_MS +
        hours * 60 * 60 * 1000 + minutes * 60 * 1000 + seconds * 1000);
    if (!milliseconds)
        return null;
    return allDay ? days + weeks * 7 : milliseconds / DAY_MS;
}

function parseRule(value) {
    const rule = {freq: '', interval: 1, count: null, until: null, byDay: [], wkst: 'MO'};
    for (const item of value.split(';')) {
        const equals = item.indexOf('=');
        if (equals < 0)
            continue;
        const key = item.slice(0, equals).toUpperCase();
        const raw = item.slice(equals + 1).toUpperCase();
        if (key === 'FREQ')
            rule.freq = raw;
        else if (key === 'INTERVAL')
            rule.interval = Math.max(1, Number.parseInt(raw, 10) || 1);
        else if (key === 'COUNT')
            rule.count = Math.max(1, Number.parseInt(raw, 10) || 1);
        else if (key === 'UNTIL')
            rule.until = parseDateValue(raw, {VALUE: raw.includes('T') ? 'DATE-TIME' : 'DATE'});
        else if (key === 'BYDAY')
            rule.byDay = raw.split(',').filter(day => /^[+-]?\d{0,2}(MO|TU|WE|TH|FR|SA|SU)$/.test(day));
        else if (key === 'WKST' && /^(MO|TU|WE|TH|FR|SA|SU)$/.test(raw))
            rule.wkst = raw;
    }
    return rule;
}

function cloneEvent(event) {
    return {
        ...event,
        start: new Date(event.start.getTime()),
        end: new Date(event.end.getTime()),
        exdates: (event.exdates ?? []).map(date => new Date(date.getTime())),
    };
}

function baseEvent(fields, sourceName) {
    const startValue = parseDateValue(fields.DTSTART?.value ?? '', fields.DTSTART?.params);
    if (!startValue)
        return null;

    const {allDay} = startValue;
    let end = null;
    if (fields.DTEND) {
        const parsedEnd = parseDateValue(fields.DTEND.value, fields.DTEND.params);
        // DATE 与 DATE-TIME 混用时，至少保证结束时间不早于开始时间。
        if (parsedEnd && parsedEnd.date > startValue.date)
            end = parsedEnd.date;
    } else if (fields.DURATION) {
        const days = parseDuration(fields.DURATION.value, allDay);
        if (days !== null)
            end = allDay ? addDays(startValue.date, days) : new Date(startValue.date.getTime() + days * DAY_MS);
    }

    if (!end)
        end = allDay ? addDays(startValue.date, 1) : new Date(startValue.date.getTime() + 60 * 60 * 1000);

    const exdates = [];
    for (const property of fields.EXDATE ?? []) {
        for (const value of property.value.split(',')) {
            const parsed = parseDateValue(value, property.params);
            if (parsed)
                exdates.push(parsed.date);
        }
    }

    const uid = fields.UID?.value.trim() ?? '';
    const summary = unescapeText(fields.SUMMARY?.value ?? '').trim() || '（无标题）';
    const suffix = uid || `${startValue.date.getTime()}-${summary}`;

    return {
        id: `${sourceName}:${suffix}`,
        uid,
        summary,
        description: unescapeText(fields.DESCRIPTION?.value ?? ''),
        location: unescapeText(fields.LOCATION?.value ?? ''),
        start: startValue.date,
        end,
        allDay,
        source: null,
        sourceName,
        rrule: fields.RRULE?.value ?? null,
        rule: fields.RRULE ? parseRule(fields.RRULE.value) : null,
        exdates,
    };
}

/**
 * 解析轻量 VCALENDAR，只保留 VEVENT（忽略 VALARM 等子组件）。
 * 返回未展开的事件模板，重复规则由 eventsBetween() 按查询区间展开。
 */
export function parseIcs(text, sourceName = '') {
    if (typeof text !== 'string' || !text.trim())
        return [];

    const events = [];
    const stack = [];
    let fields = null;

    for (const line of unfoldLines(text).split('\n')) {
        if (!line)
            continue;

        const property = parseContentLine(line);
        if (!property)
            continue;

        if (property.name === 'BEGIN') {
            const component = property.value.toUpperCase();
            stack.push(component);
            if (component === 'VEVENT' && stack.at(-2) === 'VCALENDAR')
                fields = {};
            continue;
        }

        if (property.name === 'END') {
            const component = property.value.toUpperCase();
            if (component === 'VEVENT' && fields && stack.at(-1) === 'VEVENT') {
                const event = baseEvent(fields, sourceName);
                if (event)
                    events.push(event);
                fields = null;
            }
            stack.pop();
            continue;
        }

        if (!fields || stack.at(-1) !== 'VEVENT')
            continue;

        if (['SUMMARY', 'DESCRIPTION', 'DTSTART', 'DTEND', 'DURATION', 'UID',
            'LOCATION', 'RRULE'].includes(property.name)) {
            fields[property.name] = property;
        } else if (property.name === 'EXDATE') {
            (fields.EXDATE ??= []).push(property);
        }
    }

    return events;
}

function weekdayIndex(day) {
    return ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'].indexOf(day.slice(-2));
}

function weekStart(date, wkst = 'MO') {
    const startIndex = weekdayIndex(wkst);
    const diff = (date.getDay() - startIndex + 7) % 7;
    return addDays(dateFromParts(
        date.getFullYear(), date.getMonth() + 1, date.getDate()), -diff);
}

function recurrenceCandidates(event, rule, rangeEnd) {
    const candidates = [new Date(event.start.getTime())];
    const start = event.start;

    if (rule.freq === 'WEEKLY' && rule.byDay.length > 0) {
        const firstWeek = weekStart(start, rule.wkst ?? 'MO');
        for (let index = 0; index < MAX_RECURRENCES / 7; index++) {
            const currentWeek = addDays(firstWeek, index * 7 * rule.interval);
            if (currentWeek >= rangeEnd)
                break;
            for (const day of rule.byDay) {
                const candidate = addDays(currentWeek, (weekdayIndex(day) - currentWeek.getDay() + 7) % 7);
                candidate.setHours(start.getHours(), start.getMinutes(), start.getSeconds(), 0);
                if (candidate >= start && candidate < rangeEnd)
                    candidates.push(candidate);
            }
        }
        // BYDAY 的输入顺序不保证时间顺序，COUNT 必须按真实发生次数计算。
        candidates.sort((a, b) => a - b);
        return candidates.filter((date, index) => index === 0 || date.getTime() !== candidates[index - 1].getTime());
    }

    for (let index = 1; index < MAX_RECURRENCES; index++) {
        let candidate;
        if (rule.freq === 'DAILY') {
            candidate = addDays(start, index * rule.interval);
        } else if (rule.freq === 'WEEKLY') {
            candidate = addDays(start, index * 7 * rule.interval);
        } else if (rule.freq === 'MONTHLY') {
            candidate = addMonths(start, index * rule.interval);
            if (candidate.getDate() !== start.getDate())
                continue;
        } else if (rule.freq === 'YEARLY') {
            candidate = addMonths(start, index * 12 * rule.interval);
            if (candidate.getMonth() !== start.getMonth() || candidate.getDate() !== start.getDate())
                continue;
        } else {
            return candidates;
        }
        if (candidate >= rangeEnd)
            break;
        candidates.push(candidate);
    }

    return candidates;
}

function untilAllows(rule, candidate, allDay) {
    if (!rule.until)
        return true;

    if (allDay && rule.until.allDay)
        return sameDate(candidate, rule.until.date) || candidate <= rule.until.date;

    // 有些日历给 DATE-TIME 事件也写 DATE 形式的 UNTIL，按当天结束处理。
    if (rule.until.allDay) {
        const endOfDay = addDays(rule.until.date, 1);
        return candidate < endOfDay;
    }
    return candidate <= rule.until.date;
}

function expandEvent(event, rangeStart, rangeEnd) {
    const excluded = new Set(event.exdates.map(date => date.getTime()));
    if (!event.rule || !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(event.rule.freq)) {
        if (excluded.has(event.start.getTime()))
            return [];
        return event.end > rangeStart && event.start < rangeEnd ? [event] : [];
    }

    const occurrences = [];
    const seen = new Set();
    const candidates = recurrenceCandidates(event, event.rule, rangeEnd);

    for (let index = 0; index < candidates.length; index++) {
        const candidate = candidates[index];
        if (candidate >= rangeEnd)
            break;
        if (event.rule.count !== null && index >= event.rule.count)
            break;
        if (!untilAllows(event.rule, candidate, event.allDay))
            break;
        if (candidate < event.start || seen.has(candidate.getTime()))
            continue;
        seen.add(candidate.getTime());
        if (excluded.has(candidate.getTime()))
            continue;

        const duration = event.end.getTime() - event.start.getTime();
        const occurrence = {
            ...event,
            start: candidate,
            // 全天事件按日历天推进，避免夏令时导致结束时间跳到次日 01:00。
            end: event.allDay
                ? addDays(candidate, Math.round(duration / DAY_MS))
                : new Date(candidate.getTime() + duration),
            id: index === 0 ? event.id : `${event.id}:${candidate.getTime()}`,
            recurrenceIndex: index,
        };
        if (occurrence.end > rangeStart && occurrence.start < rangeEnd)
            occurrences.push(occurrence);
    }

    return occurrences;
}

function eventComparator(a, b) {
    return a.start.getTime() - b.start.getTime() ||
        a.end.getTime() - b.end.getTime() || a.summary.localeCompare(b.summary);
}

function normalizeRange(start, end) {
    const from = asDate(start);
    const to = asDate(end);
    if (!from || !to || to <= from)
        throw new RangeError('日程查询需要有效的开始和结束时间，且结束时间必须晚于开始时间');
    return {from, to};
}

function readText(path) {
    try {
        const [ok, contents] = GLib.file_get_contents(path);
        return ok ? new TextDecoder('utf-8').decode(contents) : null;
    } catch (e) {
        return null;
    }
}

function normalizeManualEvent(input, existing = null) {
    if (!input || typeof input !== 'object')
        throw new TypeError('手动事件必须是对象');

    const start = asDate(input.start ?? existing?.start);
    if (!start)
        throw new TypeError('手动事件需要有效的开始时间');

    const explicitAllDay = input.allDay ?? existing?.allDay ??
        (typeof input.start === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.start.trim()));
    let end = asDate(input.end ?? existing?.end);
    if (!end) {
        end = explicitAllDay
            ? addDays(start, 1)
            : new Date(start.getTime() + 60 * 60 * 1000);
    }
    if (end <= start)
        throw new RangeError('手动事件结束时间必须晚于开始时间');

    const rule = input.rrule ?? existing?.rrule ?? null;
    const parsedRule = typeof rule === 'string' ? parseRule(rule) : null;
    if (rule && !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(parsedRule?.freq))
        throw new TypeError('手动事件仅支持 DAILY/WEEKLY/MONTHLY/YEARLY 重复规则');

    const rawExdates = input.exdates ?? existing?.exdates ?? [];
    const exdates = rawExdates.map(asDate).filter(Boolean);

    return {
        id: existing?.id ?? input.id ?? `manual-${GLib.uuid_string_random()}`,
        uid: existing?.uid ?? input.uid ?? null,
        summary: String(input.summary ?? existing?.summary ?? '').trim() || '（无标题）',
        description: String(input.description ?? existing?.description ?? ''),
        location: String(input.location ?? existing?.location ?? ''),
        start,
        end,
        allDay: Boolean(explicitAllDay),
        source: 'manual',
        sourceName: '手动日程',
        rrule: typeof rule === 'string' ? rule : null,
        rule: parsedRule,
        exdates,
    };
}

function serializeManualEvent(event) {
    return {
        ...event,
        start: event.start.toISOString(),
        end: event.end.toISOString(),
        rule: undefined,
        exdates: event.exdates.map(date => date.toISOString()),
    };
}

function writeManualEvents(path, events) {
    let temporary = null;
    try {
        const directory = GLib.path_get_dirname(path);
        GLib.mkdir_with_parents(directory, 0o755);
        temporary = `${path}.tmp-${GLib.uuid_string_random()}`;
        GLib.file_set_contents(temporary, JSON.stringify(events, null, 2));
        GLib.rename(temporary, path);
        temporary = null;
        return true;
    } catch (e) {
        console.error(`[macos-stats] 保存手动日程失败: ${e.message}`);
        return false;
    } finally {
        if (temporary) {
            try {
                GLib.unlink(temporary);
            } catch (e) {
                // 临时文件可能已经不存在
            }
        }
    }
}

function parseManualData(data) {
    const events = Array.isArray(data) ? data : data?.events;
    if (!Array.isArray(events))
        return [];

    const parsed = [];
    for (const item of events) {
        try {
            const event = normalizeManualEvent(item);
            if (event.rrule)
                event.rule = parseRule(event.rrule);
            parsed.push(event);
        } catch (e) {
            // 单条损坏的数据不应导致其它日程也无法显示。
            console.error(`[macos-stats] 忽略无效手动日程: ${e.message}`);
        }
    }
    return parsed;
}

/** 读取 ~/.config/macos-stats/events.json；文件不存在时返回空数组。 */
export function loadManualEvents() {
    const text = readText(MANUAL_EVENTS_FILE);
    if (!text)
        return [];
    try {
        return parseManualData(JSON.parse(text));
    } catch (e) {
        console.error(`[macos-stats] 读取手动日程失败: ${e.message}`);
        return [];
    }
}

/** 保存完整手动事件列表，采用同目录临时文件加原子重命名。 */
export function saveManualEvents(events = loadManualEvents()) {
    if (!Array.isArray(events))
        throw new TypeError('手动事件列表必须是数组');
    const normalized = events.map(event => normalizeManualEvent(event));
    return writeManualEvents(MANUAL_EVENTS_FILE, normalized.map(serializeManualEvent));
}

export function addManualEvent(event) {
    const events = loadManualEvents();
    const added = normalizeManualEvent(event);
    events.push(added);
    return saveManualEvents(events) ? added : null;
}

export function updateManualEvent(id, patch) {
    const events = loadManualEvents();
    const index = events.findIndex(event => event.id === id);
    if (index < 0)
        return null;

    events[index] = normalizeManualEvent({...events[index], ...patch, id});
    return saveManualEvents(events) ? events[index] : null;
}

export function removeManualEvent(id) {
    const events = loadManualEvents();
    const filtered = events.filter(event => event.id !== id);
    if (filtered.length === events.length)
        return false;
    return saveManualEvents(filtered);
}

/** 事件仓库：合并手动事件和多个 ICS 文件，并监听文件变化自动 reload。 */
export class EventStore {
    constructor({manualPath = MANUAL_EVENTS_FILE, watchManual = false} = {}) {
        this._manualPath = manualPath;
        this._sources = new Map();
        this._manualEvents = [];
        this._manualMonitor = null;
        this._destroyed = false;
        this.reloadManual();
        if (watchManual)
            this._manualMonitor = this._watchFile(manualPath, () => this.reloadManual());
    }

    _watchFile(path, callback) {
        const directory = GLib.path_get_dirname(path);
        if (!GLib.file_test(directory, GLib.FileTest.IS_DIR))
            return null;

        try {
            // 监听目录而不是文件本身，兼容编辑器保存时的原子重命名。
            const monitor = Gio.File.new_for_path(directory).monitor_directory(
                Gio.FileMonitorFlags.NONE, null);
            const basename = GLib.path_get_basename(path);
            monitor.connect('changed', (_monitor, file, _otherFile, eventType) => {
                if (file?.get_basename() !== basename)
                    return;
                if ([Gio.FileMonitorEvent.CREATED, Gio.FileMonitorEvent.CHANGED,
                    Gio.FileMonitorEvent.DELETED, Gio.FileMonitorEvent.MOVED_IN,
                    Gio.FileMonitorEvent.MOVED_OUT].includes(eventType))
                    callback();
            });
            return monitor;
        } catch (e) {
            return null;
        }
    }

    reloadManual() {
        if (this._destroyed)
            return [];
        const text = readText(this._manualPath);
        try {
            this._manualEvents = text ? parseManualData(JSON.parse(text)) : [];
        } catch (e) {
            this._manualEvents = [];
        }
        return this.getManualEvents();
    }

    getManualEvents() {
        return this._manualEvents.map(cloneEvent);
    }

    /** 添加并立即加载一个 ICS；再次添加同一路径会替换旧内容。 */
    addSource(path, sourceName = '') {
        if (typeof path !== 'string' || !path)
            throw new TypeError('ICS 路径不能为空');

        const old = this._sources.get(path);
        if (old) {
            old.monitor?.cancel();
            this._sources.delete(path);
        }

        const name = sourceName || GLib.path_get_basename(path);
        const text = readText(path);
        const events = text === null ? [] : parseIcs(text, name).map(event => ({
            ...event,
            source: path,
            id: `${path}:${event.id}`,
        }));
        const monitor = this._watchFile(path, () => this.reloadSource(path));
        this._sources.set(path, {events, sourceName: name, monitor});
        return events.length;
    }

    reloadSource(path) {
        const source = this._sources.get(path);
        if (!source || this._destroyed)
            return 0;
        const text = readText(path);
        source.events = text === null ? [] : parseIcs(text, source.sourceName).map(event => ({
            ...event,
            source: path,
            id: `${path}:${event.id}`,
        }));
        return source.events.length;
    }

    removeSource(path) {
        const source = this._sources.get(path);
        if (!source)
            return false;
        source.monitor?.cancel();
        this._sources.delete(path);
        return true;
    }

    getSources() {
        return [...this._sources.keys()];
    }

    eventsBetween(start, end) {
        const {from, to} = normalizeRange(start, end);
        const events = [...this._manualEvents];
        for (const source of this._sources.values())
            events.push(...source.events);

        const occurrences = [];
        for (const event of events)
            occurrences.push(...expandEvent(event, from, to));

        // 同一 UID 可能同时出现在手动列表与导入文件中，按起点和标题去重。
        const unique = new Map();
        for (const event of occurrences) {
            const key = event.uid
                ? `${event.uid}:${event.start.getTime()}`
                : `${event.id}:${event.start.getTime()}`;
            if (!unique.has(key))
                unique.set(key, cloneEvent(event));
        }
        return [...unique.values()].sort(eventComparator);
    }

    destroy() {
        this._destroyed = true;
        this._manualMonitor?.cancel();
        this._manualMonitor = null;
        for (const source of this._sources.values())
            source.monitor?.cancel();
        this._sources.clear();
        this._manualEvents = [];
    }
}

let defaultStore = null;

function getDefaultStore() {
    if (!defaultStore)
        defaultStore = new EventStore();
    return defaultStore;
}

/** 查询 [start, end) 区间内的事件，跨天事件在覆盖区间的每一天都会出现。 */
export function eventsBetween(start, end) {
    const store = getDefaultStore();
    store.reloadManual();
    return store.eventsBetween(start, end);
}

/** 返回从 date 当地零点开始、连续 days 天的日程。 */
export function agendaForDate(date, days = 1) {
    const first = asDate(date);
    if (!first)
        throw new TypeError('日程日期无效');
    const count = Math.max(1, Math.floor(days));
    if (!Number.isFinite(count))
        throw new RangeError('日程天数无效');

    const start = dateFromParts(first.getFullYear(), first.getMonth() + 1, first.getDate());
    const end = dateFromParts(first.getFullYear(), first.getMonth() + 1, first.getDate() + count);
    return eventsBetween(start, end);
}
