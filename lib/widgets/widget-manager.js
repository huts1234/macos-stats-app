// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const WIDGET_MANAGER_BUS = 'io.github.huts.MacosStats.WidgetManagerV4';
export const WIDGET_MANAGER_PATH = '/io/github/huts/MacosStats/WidgetManagerV4';
export const WIDGET_MANAGER_IFACE = 'io.github.huts.MacosStats.WidgetManager';

export class WidgetManagerClient {
    constructor() {
        this._warned = false;
    }

    _call(method, parameters, replyType = null, timeout = 1500) {
        try {
            const reply = Gio.DBus.session.call_sync(
                WIDGET_MANAGER_BUS,
                WIDGET_MANAGER_PATH,
                WIDGET_MANAGER_IFACE,
                method,
                parameters,
                replyType,
                Gio.DBusCallFlags.NONE,
                timeout,
                null);
            return reply;
        } catch (e) {
            if (!this._warned) {
                console.warn(`[macos-stats-widgets] GNOME 辅助扩展不可用: ${e.message}`);
                this._warned = true;
            }
            return null;
        }
    }

    getPosition(id) {
        const reply = this._call(
            'GetWidgetPosition',
            new GLib.Variant('(s)', [id]),
            new GLib.VariantType('((ii))'));
        if (!reply)
            return null;
        const [position] = reply.deep_unpack();
        if (position[0] < 0 || position[1] < 0)
            return null;
        return {x: position[0], y: position[1]};
    }

    move(id, x, y) {
        const reply = this._call(
            'MoveWidget',
            new GLib.Variant('(sii)', [id, Math.round(x), Math.round(y)]),
            new GLib.VariantType('(b)'));
        return reply ? reply.deep_unpack()[0] : false;
    }

    canPlace(id, x, y, width, height) {
        const reply = this._call(
            'CanPlaceWidget',
            new GLib.Variant('(siiii)', [id, Math.round(x), Math.round(y), Math.round(width), Math.round(height)]),
            new GLib.VariantType('(b)'));
        return reply ? reply.deep_unpack()[0] : true;
    }

    snap(id, gridSize) {
        const reply = this._call(
            'SnapWidget',
            new GLib.Variant('(si)', [id, Math.max(8, Math.round(gridSize))]),
            new GLib.VariantType('((ii))'));
        if (!reply)
            return null;
        const [position] = reply.deep_unpack();
        if (position[0] < 0 || position[1] < 0)
            return null;
        return {x: position[0], y: position[1]};
    }

    resize(id, width, height) {
        const reply = this._call(
            'ResizeWidget',
            new GLib.Variant('(sii)', [id, Math.round(width), Math.round(height)]),
            new GLib.VariantType('(b)'));
        return reply ? reply.deep_unpack()[0] : false;
    }
}
