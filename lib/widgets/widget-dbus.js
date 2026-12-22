// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';

export const WIDGET_APP_PATH = '/io/github/huts/MacosStats/Widgets';
export const WIDGET_APP_IFACE = 'io.github.huts.MacosStats.Widgets';

const WIDGET_XML = `
<node>
  <interface name="io.github.huts.MacosStats.Widgets">
    <method name="AddWidget">
      <arg name="type" type="s" direction="in"/>
      <arg name="x" type="i" direction="in"/>
      <arg name="y" type="i" direction="in"/>
    </method>
    <method name="RemoveWidget">
      <arg name="id" type="s" direction="in"/>
    </method>
    <method name="ConfigureWidget">
      <arg name="id" type="s" direction="in"/>
    </method>
    <method name="DuplicateWidget">
      <arg name="id" type="s" direction="in"/>
    </method>
    <method name="ShowSettings"/>
  </interface>
</node>`;

export class WidgetAppDbus {
    constructor(service) {
        this._service = service;
        this._object = null;
        this._connection = null;
    }

    start() {
        try {
            this._connection = Gio.bus_get_sync(Gio.BusType.SESSION, null);
            this._object = Gio.DBusExportedObject.wrapJSObject(WIDGET_XML, this);
            this._object.export(this._connection, WIDGET_APP_PATH);
            return true;
        } catch (e) {
            console.error(`[macos-stats-widgets] 无法导出桌面右键接口: ${e.message}`);
            this._object = null;
            return false;
        }
    }

    stop() {
        if (this._object) {
            try {
                this._object.unexport();
            } catch (e) {
                // ignore
            }
        }
        this._object = null;
        this._connection = null;
    }

    AddWidget(type, x, y) {
        this._service?.addWidget(type, x, y);
    }

    RemoveWidget(id) {
        this._service?.removeWidget(id);
    }

    ConfigureWidget(id) {
        this._service?.configureWidget(id);
    }

    DuplicateWidget(id) {
        this._service?.duplicateWidget(id);
    }

    ShowSettings() {
        this._service?.showSettings();
    }
}
