// SPDX-License-Identifier: GPL-3.0-or-later
//
// 系统托盘图标。
//
// GTK4 本身没有托盘 API，这里直接实现 freedesktop 的
// StatusNotifierItem（SNI）协议，由桌面环境里的 AppIndicator 宿主
// （GNOME 下是 appindicatorsupport@rgcjonas.gmail.com 扩展）显示图标。
// 同时实现 com.canonical.dbusmenu 提供右键菜单。
//
// 没有宿主时静默失败，不影响应用其他功能。

import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const SNI_IFACE = 'org.kde.StatusNotifierItem';
const SNI_PATH = '/StatusNotifierItem';
const MENU_IFACE = 'com.canonical.dbusmenu';
const MENU_PATH = '/StatusNotifierMenu';

const WATCHER_NAME = 'org.kde.StatusNotifierWatcher';
const WATCHER_PATH = '/StatusNotifierWatcher';
const WATCHER_IFACE = 'org.kde.StatusNotifierWatcher';

const MENU_REVISION = 1;

const SNI_XML = `
<node>
  <interface name="org.kde.StatusNotifierItem">
    <property name="Category" type="s" access="read"/>
    <property name="Id" type="s" access="read"/>
    <property name="Title" type="s" access="read"/>
    <property name="Status" type="s" access="read"/>
    <property name="WindowId" type="i" access="read"/>
    <property name="IconThemePath" type="s" access="read"/>
    <property name="IconName" type="s" access="read"/>
    <property name="IconPixmap" type="a(iiay)" access="read"/>
    <property name="OverlayIconName" type="s" access="read"/>
    <property name="OverlayIconPixmap" type="a(iiay)" access="read"/>
    <property name="AttentionIconName" type="s" access="read"/>
    <property name="AttentionIconPixmap" type="a(iiay)" access="read"/>
    <property name="AttentionMovieName" type="s" access="read"/>
    <property name="Menu" type="o" access="read"/>
    <property name="ItemIsMenu" type="b" access="read"/>
    <method name="ContextMenu">
      <arg name="x" type="i" direction="in"/>
      <arg name="y" type="i" direction="in"/>
    </method>
    <method name="Activate">
      <arg name="x" type="i" direction="in"/>
      <arg name="y" type="i" direction="in"/>
    </method>
    <method name="SecondaryActivate">
      <arg name="x" type="i" direction="in"/>
      <arg name="y" type="i" direction="in"/>
    </method>
    <method name="Scroll">
      <arg name="delta" type="i" direction="in"/>
      <arg name="orientation" type="s" direction="in"/>
    </method>
    <signal name="NewTitle"/>
    <signal name="NewIcon"/>
    <signal name="NewAttentionIcon"/>
    <signal name="NewOverlayIcon"/>
    <signal name="NewToolTip"/>
    <signal name="NewStatus">
      <arg name="status" type="s"/>
    </signal>
  </interface>
</node>`;

const MENU_XML = `
<node>
  <interface name="com.canonical.dbusmenu">
    <method name="GetLayout">
      <arg name="parentId" type="i" direction="in"/>
      <arg name="recursionDepth" type="i" direction="in"/>
      <arg name="propertyNames" type="as" direction="in"/>
      <arg name="revision" type="u" direction="out"/>
      <arg name="layout" type="(ia{sv}av)" direction="out"/>
    </method>
    <method name="GetGroupProperties">
      <arg name="ids" type="ai" direction="in"/>
      <arg name="propertyNames" type="as" direction="in"/>
      <arg name="properties" type="a(ia{sv})" direction="out"/>
    </method>
    <method name="GetProperty">
      <arg name="id" type="i" direction="in"/>
      <arg name="name" type="s" direction="in"/>
      <arg name="value" type="v" direction="out"/>
    </method>
    <method name="Event">
      <arg name="id" type="i" direction="in"/>
      <arg name="eventId" type="s" direction="in"/>
      <arg name="data" type="v" direction="in"/>
      <arg name="timestamp" type="u" direction="in"/>
    </method>
    <method name="EventGroup">
      <arg name="events" type="a(isvu)" direction="in"/>
      <arg name="idErrors" type="ai" direction="out"/>
    </method>
    <method name="AboutToShow">
      <arg name="id" type="i" direction="in"/>
      <arg name="needUpdate" type="b" direction="out"/>
    </method>
    <method name="AboutToShowGroup">
      <arg name="ids" type="ai" direction="in"/>
      <arg name="updatesNeeded" type="ai" direction="out"/>
      <arg name="idErrors" type="ai" direction="out"/>
    </method>
    <property name="Version" type="u" access="read"/>
    <property name="TextDirection" type="s" access="read"/>
    <property name="Status" type="s" access="read"/>
    <property name="IconThemePath" type="as" access="read"/>
  </interface>
</node>`;

function v(type, value) {
    return new GLib.Variant(type, value);
}

/** 把 GdkPixbuf 转成 SNI 需要的 ARGB32（大端：A R G B）字节流。 */
function pixbufToArgb32(pixbuf) {
    const width = pixbuf.get_width();
    const height = pixbuf.get_height();
    const rowstride = pixbuf.get_rowstride();
    const channels = pixbuf.get_n_channels();
    const pixels = pixbuf.get_pixels();

    const out = new Uint8Array(width * height * 4);
    let o = 0;
    for (let y = 0; y < height; y++) {
        const row = y * rowstride;
        for (let x = 0; x < width; x++) {
            const i = row + x * channels;
            const red = pixels[i];
            const green = pixels[i + 1];
            const blue = pixels[i + 2];
            const alpha = channels === 4 ? pixels[i + 3] : 255;
            out[o++] = alpha;
            out[o++] = red;
            out[o++] = green;
            out[o++] = blue;
        }
    }
    return out;
}

/** 从 SVG/PNG 生成若干尺寸的图标位图；失败就返回空数组（回退到 IconName）。 */
function loadPixmaps(iconPath) {
    if (!iconPath)
        return [];

    const pixmaps = [];
    for (const size of [22, 32, 48]) {
        try {
            const pixbuf = GdkPixbuf.Pixbuf.new_from_file_at_scale(
                iconPath, size, size, true);
            pixmaps.push([pixbuf.get_width(), pixbuf.get_height(),
                pixbufToArgb32(pixbuf)]);
        } catch (e) {
            // 这个尺寸加载不了就跳过
        }
    }
    return pixmaps;
}

/**
 * 托盘图标 + 右键菜单。
 *
 * menuItems: [{id: number, label: string, action: () => void}, ...]
 */
export class TrayIcon {
    constructor({id, title, iconName, iconPath, menuItems = [], onActivate = null}) {
        this._id = id;
        this._title = title;
        this._iconName = iconName;
        this._pixmaps = loadPixmaps(iconPath);
        this._menuItems = menuItems;
        this._onActivate = onActivate;

        this._connection = null;
        this._sni = null;
        this._menuObject = null;
        this._watcherId = 0;
        this._registered = false;
        this._disposed = false;
    }

    get registered() {
        return this._registered;
    }

    /** 导出 D-Bus 对象并等待 StatusNotifierWatcher 出现。 */
    start() {
        try {
            this._connection = Gio.bus_get_sync(Gio.BusType.SESSION, null);
        } catch (e) {
            console.error(`[macos-stats] 无法连接会话总线，托盘不可用: ${e.message}`);
            return false;
        }

        this._sni = Gio.DBusExportedObject.wrapJSObject(SNI_XML, this);
        this._sni.export(this._connection, SNI_PATH);

        this._menuObject = Gio.DBusExportedObject.wrapJSObject(
            MENU_XML, this._makeMenuObject());
        this._menuObject.export(this._connection, MENU_PATH);

        // 宿主（AppIndicator 扩展）可能比应用晚启动，所以一直盯着这个名字。
        this._watcherId = Gio.bus_watch_name_on_connection(
            this._connection, WATCHER_NAME, Gio.BusNameWatcherFlags.NONE,
            () => this._register(),
            () => {
                this._registered = false;
            });

        return true;
    }

    destroy() {
        if (this._disposed)
            return;
        this._disposed = true;

        if (this._watcherId) {
            Gio.bus_unwatch_name(this._watcherId);
            this._watcherId = 0;
        }

        if (this._registered) {
            try {
                this._connection?.call(
                    WATCHER_NAME, WATCHER_PATH, WATCHER_IFACE,
                    'UnregisterStatusNotifierItem',
                    v('(s)', [this._connection.get_unique_name()]),
                    null, Gio.DBusCallFlags.NONE, -1, null, null);
            } catch (e) {
                // 宿主可能已经退出
            }
            this._registered = false;
        }

        try {
            this._sni?.unexport();
        } catch (e) {
            // ignore
        }
        try {
            this._menuObject?.unexport();
        } catch (e) {
            // ignore
        }

        this._sni = null;
        this._menuObject = null;
    }

    _register() {
        if (this._disposed || !this._connection)
            return;

        const busName = this._connection.get_unique_name();
        this._connection.call(
            WATCHER_NAME, WATCHER_PATH, WATCHER_IFACE,
            'RegisterStatusNotifierItem',
            v('(s)', [busName]),
            null, Gio.DBusCallFlags.NONE, -1, null,
            (connection, result) => {
                try {
                    connection.call_finish(result);
                    this._registered = true;
                } catch (e) {
                    this._registered = false;
                    console.error(`[macos-stats] 托盘注册失败: ${e.message}`);
                }
            });
    }

    // ---- org.kde.StatusNotifierItem 属性 ----

    get Category() {
        return 'ApplicationStatus';
    }

    get Id() {
        return this._id;
    }

    get Title() {
        return this._title;
    }

    get Status() {
        return 'Active';
    }

    get WindowId() {
        return 0;
    }

    get IconThemePath() {
        return '';
    }

    get IconName() {
        return this._iconName;
    }

    get IconPixmap() {
        return this._pixmaps;
    }

    get OverlayIconName() {
        return '';
    }

    get OverlayIconPixmap() {
        return [];
    }

    get AttentionIconName() {
        return '';
    }

    get AttentionIconPixmap() {
        return [];
    }

    get AttentionMovieName() {
        return '';
    }

    get Menu() {
        return MENU_PATH;
    }

    get ItemIsMenu() {
        return false;
    }

    // ---- org.kde.StatusNotifierItem 方法 ----

    Activate(_x, _y) {
        this._onActivate?.();
    }

    SecondaryActivate(_x, _y) {
        this._onActivate?.();
    }

    ContextMenu(_x, _y) {
        // 菜单由宿主直接读取 com.canonical.dbusmenu，无需额外处理
    }

    Scroll(_delta, _orientation) {
        // 不需要滚轮行为
    }

    // ---- com.canonical.dbusmenu ----

    _makeMenuObject() {
        return {
            GetLayout: (_parentId, _depth, _names) => [
                MENU_REVISION,
                this._layoutVariant(),
            ],
            GetGroupProperties: (ids, _names) => {
                const wanted = new Set(ids ?? []);
                return this._menuItems
                    .filter(item => wanted.size === 0 || wanted.has(item.id))
                    .map(item => [item.id, this._itemProps(item)]);
            },
            GetProperty: (id, name) => {
                const item = this._menuItems.find(entry => entry.id === id);
                const props = item ? this._itemProps(item) : {};
                // 单返回值且类型是 v 时，GJS 要求直接返回整个 (v) 元组
                return v('(v)', [props[name] ?? v('s', '')]);
            },
            Event: (id, eventId, _data, _timestamp) => {
                if (eventId !== 'clicked')
                    return;
                const item = this._menuItems.find(entry => entry.id === id);
                item?.action?.();
            },
            EventGroup: (_events) => [],
            AboutToShow: (_id) => false,
            AboutToShowGroup: (_ids) => [[], []],
            Version: 3,
            TextDirection: 'ltr',
            Status: 'normal',
            IconThemePath: [],
        };
    }

    _itemProps(item) {
        if (item.type === 'separator')
            return {type: v('s', 'separator')};

        return {
            label: v('s', item.label ?? ''),
            enabled: v('b', true),
            visible: v('b', true),
        };
    }

    /**
     * 返回 (ia{sv}av) 的普通 JS 表示。
     * 注意：外层必须是普通数组（GJS 按签名编组），只有 a{sv} 的值和
     * av 的元素需要用 GLib.Variant 包装。
     */
    _layoutVariant() {
        const children = this._menuItems.map(item =>
            v('(ia{sv}av)', [item.id, this._itemProps(item), []]));

        return [
            0,
            {'children-display': v('s', 'submenu')},
            children,
        ];
    }
}
