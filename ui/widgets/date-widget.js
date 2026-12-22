// SPDX-License-Identifier: GPL-3.0-or-later

import {formatLunar, holidayForDate, lunarFestival, solarTerm} from '../../lib/widgets/calendar.js';
import {makeColumn, makeLabel, makeWidgetHeader, pad2, setLabel, WEEKDAYS} from './common.js';

function holidayText(date) {
    const holiday = holidayForDate(date);
    if (typeof holiday === 'string')
        return holiday;
    return holiday?.name ?? '';
}

export class DateWidgetContent {
    constructor() {
        this._signature = '';
        this.root = makeColumn(4);
        this.root.add_css_class('ms-widget-card');
        this.root.add_css_class('ms-widget-date');
        this.root.set_hexpand(true);
        this.root.set_vexpand(true);

        const header = makeWidgetHeader('日期');
        this._weekday = makeLabel('', 'ms-widget-weekday', {xalign: 1});
        this._holiday = makeLabel('', 'ms-widget-holiday', {xalign: 1});
        header.append(this._weekday);
        header.append(this._holiday);
        this.root.append(header);

        this._day = makeLabel('--', 'ms-widget-day-number', {xalign: 0.5, hexpand: true});
        this.root.append(this._day);

        this._month = makeLabel('', 'ms-widget-month', {xalign: 0.5});
        this.root.append(this._month);

        this._lunar = makeLabel('', 'ms-widget-lunar', {xalign: 0.5});
        this.root.append(this._lunar);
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

        const holiday = this._settings?.showHoliday ? holidayText(now) : '';
        const festival = this._settings?.showLunar ? lunarFestival(now) : '';
        const term = this._settings?.showLunar ? solarTerm(now) : '';
        const extra = [holiday, festival, term].filter(Boolean).join(' · ');
        this._holiday.set_visible(Boolean(extra));
        setLabel(this._holiday, extra);

        this._lunar.set_visible(this._settings?.showLunar !== false);
        setLabel(this._lunar, formatLunar(now));
    }
}
