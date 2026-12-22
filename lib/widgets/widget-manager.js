// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const WIDGET_MANAGER_BUS = 'io.github.huts.MacosStats.WidgetManagerV5';
export const WIDGET_MANAGER_PATH = '/io/github/huts/MacosStats/WidgetManagerV5';
export const WIDGET_MANAGER_IFACE = 'org.gtk.Actions';

export class WidgetManagerClient {
    constructor() {
        this._warned = false;
    }

    _activate(name, parameters) {
        try {
            Gio.DBus.session.call_sync(
                WIDGET_MANAGER_BUS,
                WIDGET_MANAGER_PATH,
                WIDGET_MANAGER_IFACE,
                'Activate',
                new GLib.Variant('(sava{sv})', [name, [parameters], {}]),
                null,
                Gio.DBusCallFlags.NONE,
                1500,
                null);
            return true;
        } catch (e) {
            if (!this._warned) {
                console.warn(`[macos-stats-widgets] GNOME 辅助扩展不可用: ${e.message}`);
                this._warned = true;
            }
            return false;
        }
    }

    nudge(id, dx, dy) {
        return this._activate(
            'NudgeWidget',
            new GLib.Variant('(sii)', [id, Math.round(dx), Math.round(dy)]));
    }

    snap(id, gridSize) {
        return this._activate(
            'SnapWidget',
            new GLib.Variant('(si)', [id, Math.max(8, Math.round(gridSize))]));
    }

    resize(id, width, height) {
        return this._activate(
            'ResizeWidget',
            new GLib.Variant('(sii)', [id, Math.round(width), Math.round(height)]));
    }
}
