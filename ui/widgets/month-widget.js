// SPDX-License-Identifier: GPL-3.0-or-later

import Gtk from 'gi://Gtk?version=4.0';

import {buildMonthGrid} from '../../lib/widgets/calendar.js';
import {makeColumn, makeLabel, makeRow, pad2, setCssClass, setLabel, WEEKDAYS_MONDAY_FIRST} from './common.js';

export class MonthWidgetContent {
    constructor() {
        this._signature = '';
        this._cells = [];
        this.root = makeColumn(7);
        this.root.add_css_class('ms-widget-card');
        this.root.add_css_class('ms-widget-month');
        this.root.set_hexpand(true);
        this.root.set_vexpand(true);

        const header = makeRow(6);
        this._title = makeLabel('', 'ms-widget-month-title', {hexpand: true});
        this._lunar = makeLabel('', 'ms-widget-month-lunar', {xalign: 1});
        header.append(this._title);
        header.append(this._lunar);
        this.root.append(header);

        const weekdays = makeRow(0);
        for (const name of WEEKDAYS_MONDAY_FIRST) {
            const label = makeLabel(name, 'ms-widget-weekday-cell', {xalign: 0.5, hexpand: true});
            weekdays.append(label);
        }
        this.root.append(weekdays);

        this._grid = new Gtk.Grid({
            column_homogeneous: true,
            row_homogeneous: true,
            column_spacing: 0,
            row_spacing: 0,
            hexpand: true,
            vexpand: true,
        });
        this._grid.add_css_class('ms-widget-calendar-grid');

        for (let index = 0; index < 42; index++) {
            const cell = makeColumn(0);
            cell.set_hexpand(true);
            cell.set_vexpand(true);
            cell.set_halign(Gtk.Align.FILL);
            cell.set_valign(Gtk.Align.FILL);
            cell.add_css_class('ms-widget-calendar-cell');

            const day = makeLabel('', 'ms-widget-calendar-day', {xalign: 0.5, hexpand: true});
            const sub = makeLabel('', 'ms-widget-calendar-sub', {xalign: 0.5, hexpand: true, ellipsize: true});
            cell.append(day);
            cell.append(sub);
            this._grid.attach(cell, index % 7, Math.floor(index / 7), 1, 1);
            this._cells.push({root: cell, day, sub});
        }

        this.root.append(this._grid);
    }

    applySettings(settings) {
        this._settings = settings;
        this._signature = '';
    }

    update(now) {
        const signature = `${now.getFullYear()}-${now.getMonth()}-${this._settings?.showLunar}-${this._settings?.showHoliday}-${this._settings?.weekStart}`;
        if (signature === this._signature)
            return;
        this._signature = signature;

        setLabel(this._title, `${now.getFullYear()}年 ${pad2(now.getMonth() + 1)}月`);
        this._lunar.set_visible(this._settings?.showLunar !== false);
        setLabel(this._lunar, this._settings?.showLunar ? '农历' : '');

        const cells = buildMonthGrid(now.getFullYear(), now.getMonth() + 1, {
            weekStartsOn: this._settings?.weekStart ?? 1,
            today: now,
            includeAdjacent: true,
        });

        for (let index = 0; index < this._cells.length; index++) {
            const view = this._cells[index];
            const cell = cells[index] ?? {};
            const isCurrent = cell.isCurrentMonth !== false;
            const isToday = Boolean(cell.isToday);

            setCssClass(view.root, 'ms-widget-calendar-muted', !isCurrent);
            setCssClass(view.root, 'ms-widget-calendar-today', isToday);
            setCssClass(view.root, 'ms-widget-calendar-holiday', Boolean(cell.holiday));
            setLabel(view.day, cell.day == null ? '' : String(cell.day));

            let sub = '';
            if (this._settings?.showHoliday && cell.holiday)
                sub = typeof cell.holiday === 'string' ? cell.holiday : cell.holiday.name;
            else if (this._settings?.showLunar &&
                (cell.isToday || cell.day === 1 || cell.lunarFestival))
                sub = cell.lunarFestival || cell.lunar || '';
            setLabel(view.sub, sub ?? '');
            view.sub.set_visible(Boolean(sub));
        }
    }
}
