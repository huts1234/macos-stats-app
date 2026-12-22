// SPDX-License-Identifier: GPL-3.0-or-later

import Gdk from 'gi://Gdk?version=4.0';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';

import {WidgetManagerClient} from '../lib/widgets/widget-manager.js';
import {WIDGET_TYPES} from '../lib/widgets/types.js';
import {createWidgetContent} from './widgets/index.js';

function roundedRectangle(cr, x, y, width, height, radius) {
    const r = Math.max(0, Math.min(radius, width / 2, height / 2));
    cr.newSubPath();
    cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
    cr.arc(x + width - r, y + r, r, 1.5 * Math.PI, 2 * Math.PI);
    cr.arc(x + width - r, y + height - r, r, 0, 0.5 * Math.PI);
    cr.arc(x + r, y + height - r, r, 0.5 * Math.PI, Math.PI);
    cr.closePath();
}

const WidgetBackground = GObject.registerClass(
    {GTypeName: 'MacosStatsWidgetBackground'},
    class WidgetBackground extends Gtk.DrawingArea {
        _init() {
            super._init({hexpand: true, vexpand: true, visible: true});
            this._pixbuf = null;
            this.set_draw_func((_area, cr, width, height) => this._draw(cr, width, height));
        }

        setPath(path) {
            this._pixbuf = null;
            if (path) {
                try {
                    this._pixbuf = GdkPixbuf.Pixbuf.new_from_file(path);
                } catch (e) {
                    console.warn(`[macos-stats-widgets] 无法读取图片 ${path}: ${e.message}`);
                }
            }
            this.queue_draw();
        }

        _draw(cr, width, height) {
            if (!this._pixbuf || width <= 0 || height <= 0)
                return;

            const pixbufWidth = this._pixbuf.get_width();
            const pixbufHeight = this._pixbuf.get_height();
            const scale = Math.max(width / pixbufWidth, height / pixbufHeight);
            const drawWidth = pixbufWidth * scale;
            const drawHeight = pixbufHeight * scale;
            const x = (width - drawWidth) / 2;
            const y = (height - drawHeight) / 2;

            cr.save();
            roundedRectangle(cr, 0, 0, width, height, 22);
            cr.clip();
            cr.translate(x, y);
            cr.scale(scale, scale);
            Gdk.cairo_set_source_pixbuf(cr, this._pixbuf, 0, 0);
            cr.paint();
            cr.restore();
        }
    });

export const WidgetWindow = GObject.registerClass(
    {GTypeName: 'MacosStatsWidgetWindow'},
    class WidgetWindow extends Gtk.ApplicationWindow {
        _init(params) {
            super._init({
                application: params.application,
                title: `桌面小组件 · ${params.record.id}`,
                decorated: false,
                deletable: false,
                resizable: false,
                default_width: params.record.width,
                default_height: params.record.height,
                hide_on_close: false,
            });

            this._service = params.service;
            this._record = params.record;
            this._manager = params.manager ?? new WidgetManagerClient();
            this._destroyed = false;
            this._dragging = false;
            this._dragStart = null;
            this._lastValidPosition = null;
            this._lastDragUpdate = 0;
            this._overlap = false;
            this._menu = null;
            this._badgeTimer = 0;

            this.add_css_class('ms-widget-window');
            this.set_size_request(params.record.width, params.record.height);
            this.set_focusable(false);

            this._overlay = new Gtk.Overlay();
            this._overlay.add_css_class('ms-widget-surface');
            this._overlay.set_hexpand(true);
            this._overlay.set_vexpand(true);
            this.set_child(this._overlay);

            this._background = new WidgetBackground();
            this._background.set_visible(false);
            this._overlay.set_child(this._background);

            this._content = createWidgetContent(this._record.type, this);
            this._overlay.add_overlay(this._content.root);

            this._dragBadge = new Gtk.Label({
                label: '拖动中 · 松开吸附',
                visible: false,
                halign: Gtk.Align.CENTER,
                valign: Gtk.Align.START,
                margin_top: 8,
            });
            this._dragBadge.add_css_class('ms-widget-drag-badge');
            this._overlay.add_overlay(this._dragBadge);

            this._grabCursor = Gdk.Cursor.new_from_name('grab', null);
            this._grabbingCursor = Gdk.Cursor.new_from_name('grabbing', null);
            this._overlay.set_cursor(this._grabCursor);

            this._applyTheme();
            this._content.applySettings?.(this._record.settings);
            this._installGestures();
            this.update(new Date());

            this.connect('destroy', () => {
                this._destroyed = true;
                if (this._badgeTimer) {
                    GLib.source_remove(this._badgeTimer);
                    this._badgeTimer = 0;
                }
                this._service?.onWidgetDestroyed?.(this._record.id);
            });
        }

        get record() {
            return this._record;
        }

        get content() {
            return this._content;
        }

        _setDragging(active) {
            if (active)
                this._overlay.add_css_class('ms-widget-dragging');
            else
                this._overlay.remove_css_class('ms-widget-dragging');
            this._overlay.set_cursor(active ? this._grabbingCursor : this._grabCursor);
            if (active)
                this._showDragBadge('拖动中 · 松开吸附', 0);
            else
                this._dragBadge.set_visible(false);
        }

        _setOverlap(active) {
            this._overlap = active;
            if (active)
                this._overlay.add_css_class('ms-widget-overlap');
            else
                this._overlay.remove_css_class('ms-widget-overlap');
            if (active)
                this._showDragBadge('不能与其他组件重叠', 0);
        }

        _showDragBadge(text, duration = 800) {
            if (this._badgeTimer) {
                GLib.source_remove(this._badgeTimer);
                this._badgeTimer = 0;
            }
            this._dragBadge.set_label(text);
            this._dragBadge.set_visible(true);
            if (duration > 0) {
                this._badgeTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, duration, () => {
                    this._dragBadge.set_visible(false);
                    this._badgeTimer = 0;
                    return GLib.SOURCE_REMOVE;
                });
            }
        }

        _installGestures() {
            this._dragGesture = new Gtk.GestureDrag();
            this._dragGesture.connect('drag-begin', () => {
                this._dragging = true;
                this._dragStart = this._manager.getPosition(this._record.id);
                this._lastValidPosition = this._dragStart;
                this._setOverlap(false);
                this._setDragging(true);
            });
            this._dragGesture.connect('drag-update', (_gesture, offsetX, offsetY) => {
                if (!this._dragging || !this._dragStart)
                    return;
                const now = GLib.get_monotonic_time();
                if (now - this._lastDragUpdate < 40_000)
                    return;
                this._lastDragUpdate = now;
                const target = {
                    x: this._dragStart.x + offsetX,
                    y: this._dragStart.y + offsetY,
                };
                const moved = this._manager.move(this._record.id, target.x, target.y);
                if (!moved) {
                    this._setOverlap(true);
                    return;
                }
                const allowed = this._manager.canPlace(
                    this._record.id,
                    target.x,
                    target.y,
                    this._record.width,
                    this._record.height);
                if (allowed) {
                    this._lastValidPosition = target;
                    if (this._overlap) {
                        this._setOverlap(false);
                        this._showDragBadge('拖动中 · 松开吸附', 0);
                    }
                } else {
                    this._setOverlap(true);
                }
            });
            this._dragGesture.connect('drag-end', () => {
                let snapped = false;
                if (this._dragging) {
                    if (this._overlap && this._lastValidPosition) {
                        this._manager.move(
                            this._record.id,
                            this._lastValidPosition.x,
                            this._lastValidPosition.y);
                    }
                    const gridSize = this._service?.gridSize ?? 20;
                    const position = this._manager.snap(this._record.id, gridSize);
                    if (position && this._service?.updateWidgetPosition(this._record.id, position)) {
                        snapped = true;
                    }
                }
                this._dragging = false;
                this._dragStart = null;
                this._lastValidPosition = null;
                this._setOverlap(false);
                this._setDragging(false);
                if (snapped)
                    this._showDragBadge('已吸附到网格', 800);
            });
            this._overlay.add_controller(this._dragGesture);

            this._clickGesture = new Gtk.GestureClick({button: 3});
            this._clickGesture.connect('pressed', (_gesture, _nPress, x, y) => {
                this._showMenu(x, y);
            });
            this._overlay.add_controller(this._clickGesture);
        }

        _showMenu(x, y) {
            this._menu?.popdown();
            this._menu?.unparent();

            const menu = new Gtk.Popover();
            menu.add_css_class('ms-widget-menu');
            menu.set_parent(this._overlay);
            const rect = new Gdk.Rectangle();
            rect.x = Math.round(x);
            rect.y = Math.round(y);
            rect.width = 1;
            rect.height = 1;
            menu.set_pointing_to(rect);

            const box = new Gtk.Box({
                orientation: Gtk.Orientation.VERTICAL,
                spacing: 2,
                margin_top: 6,
                margin_bottom: 6,
                margin_start: 6,
                margin_end: 6,
            });
            menu.set_child(box);

            const addItem = (label, callback, destructive = false) => {
                const button = new Gtk.Button({label});
                button.add_css_class('ms-widget-menu-button');
                if (destructive)
                    button.add_css_class('destructive-action');
                button.connect('clicked', () => {
                    menu.popdown();
                    callback();
                });
                box.append(button);
            };

            addItem('组件设置…', () => this._service?.configureWidget(this._record.id));
            if (WIDGET_TYPES[this._record.type]?.image)
                addItem('更换图片…', () => this._service?.chooseImageForWidget(this._record.id));

            const separator = new Gtk.Separator({orientation: Gtk.Orientation.HORIZONTAL});
            separator.set_margin_top(3);
            separator.set_margin_bottom(3);
            box.append(separator);

            addItem('复制组件', () => this._service?.duplicateWidget(this._record.id));
            addItem('删除组件', () => this._service?.removeWidget(this._record.id), true);

            this._menu = menu;
            menu.popup();
        }

        _applyTheme() {
            const theme = this._record.theme === 'auto'
                ? this._service?.theme ?? 'dark'
                : this._record.theme;
            if (theme === 'light')
                this._overlay.add_css_class('ms-light');
            else
                this._overlay.remove_css_class('ms-light');
        }

        applyRecord(record) {
            this._record = record;
            this.set_default_size(record.width, record.height);
            this.set_size_request(record.width, record.height);
            this._applyTheme();
            this._content.applySettings?.(record.settings);
            this.update(new Date());
        }

        setImagePath(path) {
            if (path) {
                this._background.setPath(path);
                this._background.set_visible(true);
            } else {
                this._background.setPath(null);
                this._background.set_visible(false);
            }
        }

        update(now) {
            if (this._destroyed)
                return;
            this._content.update?.(now);
        }

        showWidget() {
            this.set_visible(true);
        }

        refreshFromService() {
            const latest = this._service?.getWidgetRecord(this._record.id);
            if (latest)
                this.applyRecord(latest);
        }
    });
