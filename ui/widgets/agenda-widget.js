// SPDX-License-Identifier: GPL-3.0-or-later

import Gtk from 'gi://Gtk?version=4.0';

import {formatLunar, holidayForDate} from '../../lib/widgets/calendar.js';
import {clearBox, makeColumn, makeLabel, makeRow, makeWidgetHeader, pad2, setLabel, WEEKDAYS} from './common.js';

function eventStart(event) {
    if (event?.start instanceof Date)
        return event.start;
    if (event?.start)
        return new Date(event.start);
    return null;
}

function eventTitle(event) {
    return event?.summary ?? event?.title ?? event?.name ?? '未命名日程';
}

function eventEnd(event) {
    if (event?.end instanceof Date)
        return event.end;
    if (event?.end)
        return new Date(event.end);
    return null;
}

function daysBetween(from, to) {
    const a = new Date(from.getFullYear(), from.getMonth(), from.getDate());
    const b = new Date(to.getFullYear(), to.getMonth(), to.getDate());
    return Math.round((b - a) / 86400000);
}

export class AgendaWidgetContent {
    constructor(window) {
        this._window = window;
        this._signature = '';
        this.root = makeColumn(8);
        this.root.add_css_class('ms-widget-card');
        this.root.add_css_class('ms-widget-agenda');
        this.root.set_hexpand(true);
        this.root.set_vexpand(true);

        const header = makeRow(8);
        const dateColumn = makeColumn(0);
        this._day = makeLabel('--', 'ms-widget-agenda-day');
        this._weekday = makeLabel('', 'ms-widget-agenda-weekday');
        dateColumn.append(this._day);
        dateColumn.append(this._weekday);

        const titleColumn = makeColumn(2);
        titleColumn.set_hexpand(true);
        const titleHeader = makeWidgetHeader('临近日程');
        this._lunar = makeLabel('', 'ms-widget-agenda-lunar');
        titleHeader.append(this._lunar);
        titleColumn.append(titleHeader);

        header.append(dateColumn);
        header.append(titleColumn);
        this.root.append(header);

        this._list = makeColumn(5);
        this._list.set_vexpand(true);
        this.root.append(this._list);

        this._footer = makeLabel('', 'ms-widget-agenda-footer');
        this.root.append(this._footer);
    }

    applySettings(settings) {
        this._settings = settings;
        this._signature = '';
    }

    _collectEvents(now) {
        const days = this._settings?.days ?? 14;
        const store = this._window?.service?.eventStore;
        let events = [];

        if (store?.agendaForDate) {
            events = store.agendaForDate(now, days);
        } else if (store?.eventsBetween) {
            const end = new Date(now);
            end.setDate(end.getDate() + days);
            events = store.eventsBetween(now, end);
        }

        if (!Array.isArray(events))
            events = [];

        const normalized = events.map(event => ({
            title: String(eventTitle(event)),
            start: eventStart(event),
            end: eventEnd(event),
            allDay: Boolean(event.allDay ?? event.all_day),
            source: event.source ?? event.sourceName ?? '',
        })).filter(event => event.start && !Number.isNaN(event.start.getTime()));

        if (this._settings?.showLunar !== false) {
            for (let offset = 0; offset < Math.min(days, 45); offset++) {
                const date = new Date(now);
                date.setDate(date.getDate() + offset);
                const holiday = holidayForDate(date);
                const name = typeof holiday === 'string' ? holiday : holiday?.name;
                if (!name)
                    continue;
                if (normalized.some(event => event.title === name && daysBetween(event.start, date) === 0))
                    continue;
                normalized.push({
                    title: name,
                    start: date,
                    end: null,
                    allDay: true,
                    source: '节假日',
                });
            }
        }

        normalized.sort((a, b) => a.start - b.start);
        return normalized;
    }

    update(now) {
        const daySignature = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
        const events = this._collectEvents(now);
        const eventSignature = events.slice(0, 30).map(event =>
            `${event.start.getTime()}-${event.title}`).join('|');
        const signature = `${daySignature}-${this._settings?.days}-${this._settings?.maxEvents}-${eventSignature}`;
        if (signature === this._signature)
            return;
        this._signature = signature;

        setLabel(this._day, String(now.getDate()));
        setLabel(this._weekday, `星期${WEEKDAYS[now.getDay()]}`);
        this._lunar.set_visible(this._settings?.showLunar !== false);
        setLabel(this._lunar, formatLunar(now));

        clearBox(this._list);
        const maxEvents = this._settings?.maxEvents ?? 5;
        const visible = events.slice(0, maxEvents);

        if (visible.length === 0) {
            const empty = makeColumn(3);
            empty.set_vexpand(true);
            empty.set_valign(Gtk.Align.CENTER);
            empty.append(makeLabel('近期没有日程', 'ms-widget-empty-title', {xalign: 0.5}));
            empty.append(makeLabel('可在组件设置中导入 ICS 或添加事件', 'ms-widget-empty-sub', {xalign: 0.5}));
            this._list.append(empty);
        } else {
            for (const event of visible)
                this._list.append(this._buildEventRow(event, now));
        }

        const todayCount = events.filter(event => daysBetween(event.start, now) === 0).length;
        setLabel(this._footer, `今日 ${todayCount} 条 · 共 ${events.length} 条近期日程`);
    }

    _buildEventRow(event, now) {
        const row = makeRow(8);
        row.add_css_class('ms-widget-agenda-event');
        row.set_hexpand(true);

        const dateBox = makeColumn(0);
        dateBox.set_valign(Gtk.Align.CENTER);
        const month = makeLabel(`${event.start.getMonth() + 1}月`, 'ms-widget-event-month', {xalign: 0.5});
        const day = makeLabel(String(event.start.getDate()), 'ms-widget-event-day', {xalign: 0.5});
        dateBox.append(month);
        dateBox.append(day);
        row.append(dateBox);

        const text = makeColumn(1);
        text.set_hexpand(true);
        text.set_valign(Gtk.Align.CENTER);
        const title = makeLabel(event.title, 'ms-widget-event-title', {hexpand: true, ellipsize: true});
        text.append(title);

        let timeText = '全天';
        if (!event.allDay) {
            timeText = `${pad2(event.start.getHours())}:${pad2(event.start.getMinutes())}`;
            if (event.end && daysBetween(event.start, event.end) === 0)
                timeText += `–${pad2(event.end.getHours())}:${pad2(event.end.getMinutes())}`;
        }
        const meta = makeLabel(timeText, 'ms-widget-event-meta', {ellipsize: true});
        text.append(meta);
        row.append(text);

        const distance = daysBetween(now, event.start);
        let distanceText = '今天';
        if (distance === 1)
            distanceText = '明天';
        else if (distance > 1)
            distanceText = `${distance}天`;
        else if (distance < 0)
            distanceText = '已过';
        const badge = makeLabel(distanceText, 'ms-widget-event-badge', {xalign: 1});
        row.append(badge);

        return row;
    }
}
