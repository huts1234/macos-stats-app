// SPDX-License-Identifier: GPL-3.0-or-later

import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

export const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
export const WEEKDAYS_MONDAY_FIRST = ['一', '二', '三', '四', '五', '六', '日'];

export function makeLabel(text = '', cssClass = '', options = {}) {
    const label = new Gtk.Label({
        label: text,
        xalign: options.xalign ?? 0,
        yalign: options.yalign ?? 0.5,
    });
    if (cssClass)
        label.add_css_class(cssClass);
    if (options.hexpand)
        label.set_hexpand(true);
    if (options.vexpand)
        label.set_vexpand(true);
    if (options.ellipsize) {
        label.set_ellipsize(Pango.EllipsizeMode.END);
        label.set_single_line_mode(true);
    }
    if (options.wrap)
        label.set_wrap(true);
    if (options.selectable)
        label.set_selectable(true);
    return label;
}

export function makeRow(spacing = 6) {
    return new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing});
}

export function makeColumn(spacing = 0) {
    return new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing});
}

export function makeWidgetHeader(title) {
    const row = makeRow(6);
    row.add_css_class('ms-widget-header');
    const dot = new Gtk.Box();
    dot.add_css_class('ms-widget-accent-dot');
    dot.set_size_request(7, 7);
    dot.set_valign(Gtk.Align.CENTER);
    row.append(dot);
    row.append(makeLabel(title, 'ms-widget-header-title', {hexpand: true}));
    return row;
}

export function setLabel(label, text) {
    if (label && label.get_label() !== text)
        label.set_label(text);
}

export function pad2(value) {
    return String(value).padStart(2, '0');
}

export function formatMonthDay(date) {
    return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())}`;
}

export function formatTime(date, hour24 = true) {
    const hours = date.getHours();
    const minutes = pad2(date.getMinutes());
    if (hour24)
        return `${pad2(hours)}:${minutes}`;
    const suffix = hours >= 12 ? '下午' : '上午';
    return `${suffix} ${hours % 12 || 12}:${minutes}`;
}

export function clearBox(box) {
    let child = box.get_first_child();
    while (child) {
        const next = child.get_next_sibling();
        box.remove(child);
        child = next;
    }
}

export function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() &&
        a.getMonth() === b.getMonth() &&
        a.getDate() === b.getDate();
}

export function setCssClass(widget, name, enabled) {
    if (!widget)
        return;
    if (enabled)
        widget.add_css_class(name);
    else
        widget.remove_css_class(name);
}
