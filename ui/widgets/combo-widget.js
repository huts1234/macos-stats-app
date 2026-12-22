// SPDX-License-Identifier: GPL-3.0-or-later

import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';

import {formatLunar} from '../../lib/widgets/calendar.js';
import {makeColumn, makeLabel, makeRow, makeWidgetHeader, pad2, setLabel} from './common.js';
import {MonthWidgetContent} from './month-widget.js';

const AnalogClock = GObject.registerClass(
    {GTypeName: 'MacosStatsWidgetAnalogClock'},
    class AnalogClock extends Gtk.DrawingArea {
        _init() {
            super._init({hexpand: true, vexpand: true});
            this._date = new Date();
            this._light = false;
            this.set_draw_func((_area, cr, width, height) => this._draw(cr, width, height));
        }

        update(date) {
            this._date = date;
            this.queue_draw();
        }

        _draw(cr, width, height) {
            const size = Math.max(40, Math.min(width, height) - 8);
            const cx = width / 2;
            const cy = height / 2;
            const radius = size / 2;
            const ink = this._light ? [0.12, 0.12, 0.14] : [0.95, 0.95, 0.97];
            const setInk = alpha => cr.setSourceRGBA(ink[0], ink[1], ink[2], alpha);

            cr.save();
            cr.setLineCap(1);
            cr.setLineWidth(1);
            if (this._light)
                cr.setSourceRGBA(0, 0, 0, 0.06);
            else
                cr.setSourceRGBA(1, 1, 1, 0.12);
            cr.arc(cx, cy, radius, 0, Math.PI * 2);
            cr.fill();

            setInk(0.75);
            cr.setLineWidth(1.2);
            cr.arc(cx, cy, radius - 1, 0, Math.PI * 2);
            cr.stroke();

            for (let i = 0; i < 60; i++) {
                const angle = (i / 60) * Math.PI * 2 - Math.PI / 2;
                const major = i % 5 === 0;
                const outer = radius - 5;
                const inner = outer - (major ? 7 : 3);
                cr.setLineWidth(major ? 1.8 : 0.8);
                setInk(major ? 0.9 : 0.35);
                cr.moveTo(cx + Math.cos(angle) * inner, cy + Math.sin(angle) * inner);
                cr.lineTo(cx + Math.cos(angle) * outer, cy + Math.sin(angle) * outer);
                cr.stroke();
            }

            cr.selectFontFace('Sans', 0, 0);
            cr.setFontSize(Math.max(9, radius * 0.16));
            setInk(0.9);
            for (let number = 1; number <= 12; number++) {
                const angle = (number / 12) * Math.PI * 2 - Math.PI / 2;
                const textRadius = radius - Math.max(14, radius * 0.25);
                const text = String(number);
                const extents = cr.textExtents(text);
                const x = cx + Math.cos(angle) * textRadius - extents.width / 2 - extents.xBearing;
                const y = cy + Math.sin(angle) * textRadius - extents.height / 2 - extents.yBearing;
                cr.moveTo(x, y);
                cr.showText(text);
            }

            const hours = this._date.getHours() % 12;
            const minutes = this._date.getMinutes();
            const seconds = this._date.getSeconds();

            const drawHand = (angle, length, lineWidth, color) => {
                cr.setLineWidth(lineWidth);
                if (color)
                    cr.setSourceRGB(...color);
                else
                    setInk(0.95);
                cr.moveTo(cx, cy);
                cr.lineTo(cx + Math.cos(angle) * length, cy + Math.sin(angle) * length);
                cr.stroke();
            };

            drawHand(
                (hours / 12 + minutes / 720) * Math.PI * 2 - Math.PI / 2,
                radius * 0.48, 3.2, null);
            drawHand(
                (minutes / 60 + seconds / 3600) * Math.PI * 2 - Math.PI / 2,
                radius * 0.70, 2.1, null);

            if (this._showSeconds !== false) {
                drawHand(
                    (seconds / 60) * Math.PI * 2 - Math.PI / 2,
                    radius * 0.78, 0.9, [1.0, 0.36, 0.30]);
            }

            cr.setSourceRGB(1.0, 0.36, 0.30);
            cr.arc(cx, cy, 2.4, 0, Math.PI * 2);
            cr.fill();
            cr.restore();
        }
    });

export class ComboWidgetContent {
    constructor(window) {
        this._window = window;
        this._lastSecond = -1;
        this.root = makeColumn(8);
        this.root.add_css_class('ms-widget-card');
        this.root.add_css_class('ms-widget-combo');
        this.root.set_hexpand(true);
        this.root.set_vexpand(true);

        const header = makeWidgetHeader('组合日历');
        this.root.append(header);

        const body = makeRow(10);
        body.add_css_class('ms-widget-combo-body');
        body.set_hexpand(true);
        body.set_vexpand(true);

        this._month = new MonthWidgetContent({showHeader: false});
        this._month.root.add_css_class('ms-widget-combo-month');
        body.append(this._month.root);

        const clockColumn = makeColumn(4);
        clockColumn.add_css_class('ms-widget-combo-clock-panel');
        clockColumn.set_hexpand(true);
        clockColumn.set_vexpand(true);
        this._clock = new AnalogClock();
        clockColumn.append(this._clock);

        this._time = makeLabel('', 'ms-widget-combo-time', {xalign: 0.5});
        this._date = makeLabel('', 'ms-widget-combo-date', {xalign: 0.5});
        clockColumn.append(this._time);
        clockColumn.append(this._date);
        body.append(clockColumn);
        this.root.append(body);
    }

    applySettings(settings) {
        this._settings = settings;
        this._month.applySettings(settings);
        this._clock._showSeconds = settings?.showSeconds !== false;
        const theme = this._window?.record?.theme === 'auto'
            ? this._window?.service?.theme ?? 'dark'
            : this._window?.record?.theme ?? 'dark';
        this._clock._light = theme === 'light';
        this._lastSecond = -1;
    }

    update(now) {
        this._month.update(now);
        const second = now.getSeconds();
        const minuteKey = now.getMinutes() + now.getHours() * 60;
        if (second === this._lastSecond)
            return;
        this._lastSecond = second;

        this._clock.update(now);
        const hours = now.getHours();
        const time = this._settings?.hour24
            ? `${pad2(hours)}:${pad2(now.getMinutes())}`
            : `${hours % 12 || 12}:${pad2(now.getMinutes())} ${hours >= 12 ? 'PM' : 'AM'}`;
        setLabel(this._time, time);
        setLabel(this._date, `${now.getMonth() + 1}月${now.getDate()}日 · ${formatLunar(now)}`);
    }
}
