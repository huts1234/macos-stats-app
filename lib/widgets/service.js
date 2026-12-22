// SPDX-License-Identifier: GPL-3.0-or-later

import Gdk from 'gi://Gdk?version=4.0';
import GLib from 'gi://GLib';

import {
    addManualEvent,
    EventStore,
    removeManualEvent,
    updateManualEvent,
} from './events.js';
import {ImageService} from './images.js';
import {
    canPlace,
    findFreePosition,
    normalizeRect,
    resolveOverlaps,
} from './layout.js';
import {
    createWidgetRecord,
    duplicateWidget,
    findWidget,
    loadWidgetState,
    removeWidget,
    saveWidgetState,
    upsertWidget,
} from './store.js';
import {isWidgetType, normalizeWidgetSettings, WIDGET_TYPES} from './types.js';
import {WidgetManagerClient} from './widget-manager.js';
import {WidgetWindow} from '../../ui/widget-window.js';
import {WidgetSettingsDialog} from '../../ui/widget-settings-dialog.js';

export class WidgetService {
    constructor({application, theme = 'dark'}) {
        this._application = application;
        this._fallbackTheme = theme;
        this._state = loadWidgetState();
        this._windows = new Map();
        this._manager = new WidgetManagerClient();
        this._timer = 0;
        this._imageTimer = 0;
        this._destroyed = false;
        this._settingsDialog = null;

        this.eventStore = new EventStore();
        this.imageService = new ImageService({
            settings: this._state.image,
            onChanged: (widgetId, result) => this._onImageChanged(widgetId, result),
        });
    }

    get state() {
        return this._state;
    }

    get theme() {
        return this._state.theme === 'light' ? 'light' : 'dark';
    }

    get gridSize() {
        return this._state.gridSize;
    }

    _workArea() {
        const display = Gdk.Display.get_default();
        const monitors = display?.get_monitors();
        if (!monitors || monitors.get_n_items() === 0)
            return {x: 0, y: 0, width: 1920, height: 1080};
        const geometry = monitors.get_item(0).get_geometry();
        return {
            x: geometry.x,
            y: geometry.y,
            width: geometry.width,
            height: geometry.height,
        };
    }

    _otherRects(id) {
        return this._state.widgets
            .filter(widget => widget.id !== id)
            .map(widget => normalizeRect(widget));
    }

    start() {
        const bounds = this._workArea();
        this._state = saveWidgetState({
            ...this._state,
            widgets: resolveOverlaps(this._state.widgets, bounds, this._state.gridSize),
        }) ?? this._state;
        for (const path of this._state.icsSources) {
            try {
                this.eventStore.addSource(path);
            } catch (e) {
                console.warn(`[macos-stats-widgets] 无法加载 ICS ${path}: ${e.message}`);
            }
        }
        this.imageService.start?.();

        for (const record of this._state.widgets)
            this._createWindow(record);

        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;
            const now = new Date();
            for (const window of this._windows.values())
                window.update(now);
            return GLib.SOURCE_CONTINUE;
        });

        this._imageTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5 * 60 * 1000, () => {
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;
            this.refreshImages();
            return GLib.SOURCE_CONTINUE;
        });

        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;
            this.refreshImages();
            return GLib.SOURCE_REMOVE;
        });
    }

    _createWindow(record) {
        if (this._windows.has(record.id))
            return this._windows.get(record.id);

        const window = new WidgetWindow({
            application: this._application,
            service: this,
            manager: this._manager,
            record,
        });
        this._windows.set(record.id, window);
        window.showWidget();
        return window;
    }

    addWidget(type, x = 80, y = 80) {
        if (!isWidgetType(type)) {
            console.warn(`[macos-stats-widgets] 未知组件类型: ${type}`);
            return null;
        }

        const record = createWidgetRecord(type, x, y);
        const others = this._state.widgets.map(widget => normalizeRect(widget));
        const free = canPlace(record, others, this._workArea())
            ? record
            : findFreePosition(record, others, this._workArea(), this._state.gridSize);
        if (!free) {
            console.warn('[macos-stats-widgets] 桌面没有足够空位添加组件');
            return null;
        }
        record.x = free.x;
        record.y = free.y;
        this._state = upsertWidget(this._state, record);
        const window = this._createWindow(record);
        this._refreshWidgetImage(record);

        if (WIDGET_TYPES[type]?.image && !this._hasGlobalImage()) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                this.chooseImageForWidget(record.id);
                return GLib.SOURCE_REMOVE;
            });
        }

        return record;
    }

    removeWidget(id) {
        const window = this._windows.get(id);
        if (window) {
            this._windows.delete(id);
            window.destroy();
        }
        this._state = removeWidget(this._state, id);
    }

    duplicateWidget(id) {
        const result = duplicateWidget(this._state, id);
        if (!result.widget)
            return null;
        this._state = result.state;
        const others = this._otherRects(result.widget.id);
        const free = canPlace(result.widget, others, this._workArea())
            ? result.widget
            : findFreePosition(result.widget, others, this._workArea(), this._state.gridSize);
        if (!free)
            return null;
        result.widget.x = free.x;
        result.widget.y = free.y;
        this._state = upsertWidget(this._state, result.widget);
        this._createWindow(result.widget);
        this._refreshWidgetImage(result.widget);
        return result.widget;
    }

    configureWidget(id) {
        const record = findWidget(this._state, id);
        const window = this._windows.get(id);
        if (!record || !window)
            return;
        const dialog = new WidgetSettingsDialog({
            transientFor: window,
            service: this,
            record,
        });
        dialog.present();
    }

    showSettings() {
        if (this._settingsDialog) {
            this._settingsDialog.present();
            return;
        }
        this._settingsDialog = new WidgetSettingsDialog({
            transientFor: null,
            service: this,
            record: null,
        });
        this._settingsDialog.connect('destroy', () => {
            this._settingsDialog = null;
        });
        this._settingsDialog.present();
    }

    chooseImageForWidget(id) {
        const record = findWidget(this._state, id);
        const window = this._windows.get(id);
        if (!record || !window)
            return;

        const useFolder = this._state.image.mode === 'folder';
        const chooser = useFolder
            ? this.imageService.chooseFolder(window, '选择图片文件夹')
            : this.imageService.chooseImage(window, '选择小组件图片');

        Promise.resolve(chooser).then(path => {
            if (!path)
                return;
            if (!this._hasGlobalImage()) {
                this.saveGlobalSettings(useFolder
                    ? {mode: 'folder', folderPath: path}
                    : {mode: 'single', localPath: path});
            } else {
                const override = useFolder
                    ? {mode: 'folder', folderPath: path}
                    : {mode: 'single', localPath: path};
                this.updateWidgetSettings(id, {imageOverride: override});
            }
            this._refreshWidgetImage(findWidget(this._state, id));
        }).catch(error => {
            console.warn(`[macos-stats-widgets] 选择图片失败: ${error.message}`);
        });
    }

    _hasGlobalImage() {
        const image = this._state.image;
        return Boolean(image.localPath || image.imagePath || image.folderPath);
    }

    _onImageChanged(widgetId, result) {
        const window = this._windows.get(widgetId);
        if (!window)
            return;
        const path = typeof result === 'string' ? result : result?.path;
        window.setImagePath(path ?? null);
    }

    _refreshWidgetImage(record) {
        if (!record || !WIDGET_TYPES[record.type]?.image)
            return;
        const override = record.settings?.imageOverride ?? null;
        this.imageService.refresh(record.id, override);
    }

    refreshImages() {
        for (const record of this._state.widgets) {
            if (WIDGET_TYPES[record.type]?.image)
                this._refreshWidgetImage(record);
        }
    }

    getWidgetRecord(id) {
        return findWidget(this._state, id);
    }

    reloadFromDisk() {
        const state = loadWidgetState();
        this._state = state;
        for (const window of this._windows.values()) {
            const record = findWidget(state, window.record.id);
            if (record)
                window.applyRecord(record);
        }
    }

    getIcsSources() {
        return [...this._state.icsSources];
    }

    addIcsSource(path) {
        if (!path || this._state.icsSources.includes(path))
            return false;
        try {
            this.eventStore.addSource(path);
        } catch (e) {
            console.warn(`[macos-stats-widgets] 导入 ICS 失败: ${e.message}`);
            return false;
        }
        this.saveGlobalSettings({icsSources: [...this._state.icsSources, path]});
        return true;
    }

    removeIcsSource(path) {
        this.eventStore.removeSource(path);
        this.saveGlobalSettings({
            icsSources: this._state.icsSources.filter(item => item !== path),
        });
    }

    saveManualEvent(event, id = null) {
        const saved = id
            ? updateManualEvent(id, event)
            : addManualEvent(event);
        if (saved) {
            this.eventStore.reloadManual();
            this.refreshWidgets();
        }
        return saved;
    }

    deleteManualEvent(id) {
        const removed = removeManualEvent(id);
        if (removed) {
            this.eventStore.reloadManual();
            this.refreshWidgets();
        }
        return removed;
    }

    refreshWidgets() {
        const now = new Date();
        for (const window of this._windows.values())
            window.update(now);
    }

    updateWidgetPosition(id, position) {
        const record = findWidget(this._state, id);
        if (!record)
            return false;
        const candidate = normalizeRect({
            ...record,
            x: position.x,
            y: position.y,
        });
        if (!canPlace(candidate, this._otherRects(id), this._workArea()))
            return false;
        this._state = upsertWidget(this._state, {
            ...record,
            x: candidate.x,
            y: candidate.y,
        });
        return true;
    }

    updateWidgetSettings(id, patch) {
        const record = findWidget(this._state, id);
        if (!record)
            return;
        const next = {
            ...record,
            settings: normalizeWidgetSettings(record.type, {
                ...record.settings,
                ...patch,
            }),
        };
        this._state = upsertWidget(this._state, next);
        this._windows.get(id)?.applyRecord(next);
        this._refreshWidgetImage(next);
    }

    updateWidgetRecord(id, patch) {
        const record = findWidget(this._state, id);
        if (!record)
            return false;
        const next = {
            ...record,
            ...patch,
            settings: normalizeWidgetSettings(record.type, patch.settings ?? record.settings),
        };
        const candidate = normalizeRect(next);
        const others = this._otherRects(id);
        if (!canPlace(candidate, others, this._workArea())) {
            const free = findFreePosition(candidate, others, this._workArea(), this._state.gridSize);
            if (!free)
                return false;
            next.x = free.x;
            next.y = free.y;
        }
        this._state = upsertWidget(this._state, next);
        this._windows.get(id)?.applyRecord(next);
        if (next.width !== record.width || next.height !== record.height)
            this._manager.resize(id, next.width, next.height);
        this._refreshWidgetImage(next);
        return true;
    }

    saveGlobalSettings(patch) {
        const next = {
            ...this._state,
            ...patch,
            widgets: this._state.widgets,
        };
        this._state = saveWidgetState(next) ?? this._state;
        this.imageService.saveSettings?.(patch.image ?? {});
        for (const window of this._windows.values())
            window.applyRecord(findWidget(this._state, window.record.id) ?? window.record);
        this.refreshImages();
    }

    onWidgetDestroyed(id) {
        if (this._windows.get(id)?.record.id === id)
            this._windows.delete(id);
    }

    shutdown() {
        if (this._destroyed)
            return;
        this._destroyed = true;

        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
        }
        if (this._imageTimer) {
            GLib.source_remove(this._imageTimer);
            this._imageTimer = 0;
        }

        this.eventStore.destroy?.();
        this.imageService.stop?.();

        for (const window of [...this._windows.values()])
            window.destroy();
        this._windows.clear();
    }
}
