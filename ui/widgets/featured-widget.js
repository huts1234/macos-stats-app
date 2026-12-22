// SPDX-License-Identifier: GPL-3.0-or-later

import Gtk from 'gi://Gtk?version=4.0';

import {formatLunar, holidayForDate, lunarFestival, solarTerm} from '../../lib/widgets/calendar.js';
import {makeColumn, makeLabel, makeRow, makeWidgetHeader, pad2, setLabel, WEEKDAYS} from './common.js';

function featuredExtra(date, settings) {
    const values = [];
    if (settings?.showHoliday) {
        const holiday = holidayForDate(date);
        values.push(typeof holiday === 'string' ? holiday : holiday?.name ?? '');
    }
    if (settings?.showLunar) {
        values.push(lunarFestival(date), solarTerm(date));
    }
    return values.filter(Boolean).join(' · ');
}

export class FeaturedWidgetContent {
    constructor() {
        this._signature = '';
        this.root = makeColumn(0);
        this.root.add_css_class('ms-widget-featured');
        this.root.set_hexpand(true);
        this.root.set_vexpand(true);

        const header = makeWidgetHeader('精选台历');
        header.add_css_class('ms-widget-featured-header');
        this.root.append(header);

        const spacer = makeColumn(0);
        spacer.set_vexpand(true);
        this.root.append(spacer);

        const bottom = makeColumn(3);
        bottom.add_css_class('ms-widget-featured-bottom');

        const top = makeRow(6);
        this._weekday = makeLabel('', 'ms-widget-featured-weekday', {hexpand: true});
        this._extra = makeLabel('', 'ms-widget-featured-extra', {xalign: 1, ellipsize: true});
        top.append(this._weekday);
        top.append(this._extra);
        bottom.append(top);

        const dateRow = makeRow(8);
        this._day = makeLabel('--', 'ms-widget-featured-day', {xalign: 0});
        const textColumn = makeColumn(1);
        textColumn.set_valign(Gtk.Align.END);
        this._month = makeLabel('', 'ms-widget-featured-month');
        this._lunar = makeLabel('', 'ms-widget-featured-lunar');
        textColumn.append(this._month);
        textColumn.append(this._lunar);
        dateRow.append(this._day);
        dateRow.append(textColumn);
        bottom.append(dateRow);

        this.root.append(bottom);
    }

    applySettings(settings) {
        this._settings = settings;
        this._signature = '';
    }

    update(now) {
        const signature = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${this._settings?.showLunar}-${this._settings?.showHoliday}`;
        if (signature === this._signature)
            return;
        this._signature = signature;

        setLabel(this._weekday, `星期${WEEKDAYS[now.getDay()]}`);
        setLabel(this._day, String(now.getDate()));
        setLabel(this._month, `${now.getFullYear()}年 ${pad2(now.getMonth() + 1)}月`);
        this._lunar.set_visible(this._settings?.showLunar !== false);
        setLabel(this._lunar, formatLunar(now));
        const extra = featuredExtra(now, this._settings);
        this._extra.set_visible(Boolean(extra));
        setLabel(this._extra, extra);
    }
}
