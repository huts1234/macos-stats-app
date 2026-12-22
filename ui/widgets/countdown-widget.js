// SPDX-License-Identifier: GPL-3.0-or-later

import Gtk from 'gi://Gtk?version=4.0';

import {makeColumn, makeLabel, makeRow, pad2, setLabel, WEEKDAYS} from './common.js';

export class CountdownWidgetContent {
    constructor() {
        this.root = makeColumn(3);
        this.root.add_css_class('ms-widget-card');
        this.root.add_css_class('ms-widget-countdown');
        this.root.set_hexpand(true);
        this.root.set_vexpand(true);

        const top = makeRow(6);
        const dot = new Gtk.Box();
        dot.add_css_class('ms-widget-accent-dot');
        dot.set_size_request(7, 7);
        dot.set_valign(Gtk.Align.CENTER);
        this._title = makeLabel('我的目标', 'ms-widget-countdown-title', {hexpand: true, ellipsize: true});
        this._badge = makeLabel('倒数日', 'ms-widget-countdown-badge', {xalign: 1});
        top.append(dot);
        top.append(this._title);
        top.append(this._badge);
        this.root.append(top);

        const value = makeRow(4);
        value.set_halign(Gtk.Align.CENTER);
        value.set_vexpand(true);
        this._value = makeLabel('--', 'ms-widget-countdown-value', {xalign: 0.5});
        this._unit = makeLabel('天', 'ms-widget-countdown-unit');
        value.append(this._value);
        value.append(this._unit);
        this.root.append(value);

        this._time = makeLabel('', 'ms-widget-countdown-time', {xalign: 0.5});
        this.root.append(this._time);

        this._target = makeLabel('', 'ms-widget-countdown-target', {xalign: 0.5});
        this.root.append(this._target);
    }

    applySettings(settings) {
        this._settings = settings;
    }

    _targetDate() {
        const date = this._settings?.targetDate;
        if (!date)
            return null;
        const time = this._settings?.targetTime || '00:00';
        const target = new Date(`${date}T${time}:00`);
        return Number.isNaN(target.getTime()) ? null : target;
    }

    update(now) {
        const target = this._targetDate();
        setLabel(this._title, this._settings?.title || '我的目标');

        if (!target) {
            setLabel(this._value, '—');
            setLabel(this._unit, '');
            setLabel(this._time, '点击右键设置目标日期');
            setLabel(this._target, '');
            this._badge.set_label('未设置');
            return;
        }

        this._badge.set_label('倒数日');
        const targetText = `${target.getFullYear()}/${pad2(target.getMonth() + 1)}/${pad2(target.getDate())}` +
            ` 星期${WEEKDAYS[target.getDay()]}`;
        setLabel(this._target, targetText);

        const delta = target.getTime() - now.getTime();
        if (delta <= 0) {
            const pastDays = Math.floor(-delta / 86400000);
            setLabel(this._value, '已');
            setLabel(this._unit, pastDays > 0 ? `过去 ${pastDays} 天` : '到期');
            setLabel(this._time, '目标日期已到');
            return;
        }

        const totalSeconds = Math.floor(delta / 1000);
        const days = Math.floor(totalSeconds / 86400);
        const hours = Math.floor((totalSeconds % 86400) / 3600);
        const minutes = Math.floor((totalSeconds % 3600) / 60);
        const seconds = totalSeconds % 60;

        setLabel(this._value, String(days));
        setLabel(this._unit, '天');

        if (this._settings?.showTime) {
            setLabel(this._time, `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`);
        } else {
            setLabel(this._time, days === 0 ? '就是今天' : `距离目标还有 ${days} 天`);
        }
    }
}
