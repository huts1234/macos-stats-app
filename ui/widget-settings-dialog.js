// SPDX-License-Identifier: GPL-3.0-or-later

import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';

import {normalizeImageSettings} from '../lib/widgets/images.js';
import {pad2} from './widgets/common.js';

function makeLabel(text = '', cssClass = '', options = {}) {
    const label = new Gtk.Label({label: text, xalign: options.xalign ?? 0});
    if (cssClass)
        label.add_css_class(cssClass);
    if (options.hexpand)
        label.set_hexpand(true);
    if (options.wrap)
        label.set_wrap(true);
    return label;
}

function makeRow(spacing = 8) {
    return new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing});
}

function makeColumn(spacing = 6) {
    return new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing});
}

function addFormRow(grid, row, label, control) {
    const text = makeLabel(label, 'ms-settings-label');
    grid.attach(text, 0, row, 1, 1);
    control.set_hexpand(true);
    grid.attach(control, 1, row, 1, 1);
}

function chooseFile(parent, {folder = false, ics = false} = {}) {
    return new Promise(resolve => {
        const native = new Gtk.FileChooserNative({
            title: ics ? '选择 ICS 日历文件' : folder ? '选择图片文件夹' : '选择图片',
            transient_for: parent,
            action: folder
                ? Gtk.FileChooserAction.SELECT_FOLDER
                : Gtk.FileChooserAction.OPEN,
            accept_label: folder ? '选择' : '打开',
        });

        if (ics) {
            const filter = new Gtk.FileFilter();
            filter.set_name('iCalendar 文件');
            filter.add_pattern('*.ics');
            filter.add_pattern('*.ICS');
            native.add_filter(filter);
        }

        native.connect('response', dialog => {
            const file = dialog.get_file();
            resolve(file ? file.get_path() : null);
            dialog.destroy();
        });
        native.show();
    });
}

const EventEditorDialog = GObject.registerClass(
    {GTypeName: 'MacosStatsEventEditorDialog'},
    class EventEditorDialog extends Gtk.Dialog {
    constructor(parent, service, event = null) {
        super({
            title: event ? '编辑日程' : '添加日程',
            transient_for: parent,
            modal: true,
            destroy_with_parent: true,
        });
        this._service = service;
        this._event = event;
        this.add_button('取消', Gtk.ResponseType.CANCEL);
        this.add_button('保存', Gtk.ResponseType.OK);

        const grid = new Gtk.Grid({
            column_spacing: 12,
            row_spacing: 8,
            margin_top: 12,
            margin_bottom: 12,
            margin_start: 12,
            margin_end: 12,
        });
        this.get_content_area().append(grid);

        this._title = new Gtk.Entry({hexpand: true, placeholder_text: '例如：项目周会'});
        this._title.set_text(event?.summary ?? '');
        addFormRow(grid, 0, '标题', this._title);

        this._allDay = new Gtk.CheckButton({label: '全天'});
        this._allDay.set_active(Boolean(event?.allDay));
        grid.attach(this._allDay, 1, 1, 1, 1);

        const start = event?.start instanceof Date ? event.start : new Date();
        const end = event?.end instanceof Date ? event.end : new Date(start.getTime() + 3600000);
        this._date = new Gtk.Entry({placeholder_text: 'YYYY-MM-DD'});
        this._date.set_text(`${start.getFullYear()}-${pad2(start.getMonth() + 1)}-${pad2(start.getDate())}`);
        addFormRow(grid, 2, '日期', this._date);

        this._time = new Gtk.Entry({placeholder_text: 'HH:MM'});
        this._time.set_text(`${pad2(start.getHours())}:${pad2(start.getMinutes())}`);
        addFormRow(grid, 3, '开始时间', this._time);

        this._endTime = new Gtk.Entry({placeholder_text: 'HH:MM'});
        this._endTime.set_text(`${pad2(end.getHours())}:${pad2(end.getMinutes())}`);
        addFormRow(grid, 4, '结束时间', this._endTime);

        this._description = new Gtk.TextView({
            wrap_mode: Gtk.WrapMode.WORD_CHAR,
            vexpand: true,
            height_request: 80,
        });
        this._description.get_buffer().set_text(event?.description ?? '', -1);
        addFormRow(grid, 5, '备注', this._description);

        this._allDay.connect('toggled', button => {
            this._time.set_sensitive(!button.get_active());
            this._endTime.set_sensitive(!button.get_active());
        });
        this._allDay.emit('toggled');

        this.connect('response', (dialog, response) => {
            if (response !== Gtk.ResponseType.OK) {
                dialog.destroy();
                return;
            }

            const title = this._title.get_text().trim();
            const date = this._date.get_text().trim();
            const time = this._time.get_text().trim() || '00:00';
            const endTime = this._endTime.get_text().trim() || time;
            if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
                !/^\d{2}:\d{2}$/.test(time) || !/^\d{2}:\d{2}$/.test(endTime)) {
                const error = new Gtk.MessageDialog({
                    transient_for: dialog,
                    modal: true,
                    message_type: Gtk.MessageType.ERROR,
                    buttons: Gtk.ButtonsType.CLOSE,
                    text: '请填写标题、有效日期和时间',
                });
                error.connect('response', item => item.destroy());
                error.present();
                return;
            }

            const allDay = this._allDay.get_active();
            const startDate = allDay ? new Date(`${date}T00:00:00`) : new Date(`${date}T${time}:00`);
            let endDate = allDay
                ? new Date(`${date}T00:00:00`)
                : new Date(`${date}T${endTime}:00`);
            if (allDay)
                endDate.setDate(endDate.getDate() + 1);
            else if (endDate <= startDate)
                endDate = new Date(startDate.getTime() + 3600000);

            const buffer = this._description.get_buffer();
            const [ok, contents] = buffer.get_text();
            const saved = this._service.saveManualEvent({
                summary: title,
                description: ok ? contents : '',
                start: startDate,
                end: endDate,
                allDay,
            }, this._event?.id ?? null);

            if (saved)
                dialog.destroy();
        });
    }
    });

export const WidgetSettingsDialog = GObject.registerClass(
    {GTypeName: 'MacosStatsWidgetSettingsDialog'},
    class WidgetSettingsDialog extends Gtk.Dialog {
    constructor({transientFor = null, service, record = null}) {
        super({
            title: record ? '组件设置' : '桌面小组件设置',
            transient_for: transientFor,
            modal: true,
            destroy_with_parent: Boolean(transientFor),
            default_width: record ? 430 : 620,
            default_height: record ? -1 : 560,
        });
        this._service = service;
        this._record = record;
        this.add_button('取消', Gtk.ResponseType.CANCEL);
        this.add_button('保存', Gtk.ResponseType.OK);

        if (record)
            this._buildWidgetPage();
        else
            this._buildGlobalPages();

        this.connect('response', (dialog, response) => {
            if (response === Gtk.ResponseType.OK)
                this._save();
            dialog.destroy();
        });
    }

    _buildGlobalPages() {
        const notebook = new Gtk.Notebook();
        notebook.set_margin_top(10);
        notebook.set_margin_bottom(10);
        notebook.set_margin_start(10);
        notebook.set_margin_end(10);
        this.get_content_area().append(notebook);

        notebook.append_page(this._buildImagePage(), makeLabel('图片'));
        notebook.append_page(this._buildSchedulePage(), makeLabel('日程'));
        notebook.append_page(this._buildDesktopPage(), makeLabel('桌面'));
    }

    _buildImagePage() {
        const page = makeColumn(10);
        page.set_margin_top(12);
        page.set_margin_bottom(12);
        page.set_margin_start(12);
        page.set_margin_end(12);

        const image = normalizeImageSettings(this._service.state.image);
        this._imageSettings = {...image};

        const grid = new Gtk.Grid({column_spacing: 12, row_spacing: 8});
        page.append(grid);

        this._imageMode = new Gtk.ComboBoxText();
        this._imageMode.append('single', '单张本地图片（默认）');
        this._imageMode.append('folder', '本地文件夹轮换');
        this._imageMode.append('unsplash', 'Unsplash 随机图片');
        this._imageMode.set_active_id(image.mode);
        addFormRow(grid, 0, '图片来源', this._imageMode);

        const pathRow = makeRow(6);
        this._imagePathLabel = makeLabel('', 'ms-settings-path', {hexpand: true, ellipsize: true});
        this._imagePathLabel.set_single_line_mode(true);
        this._imagePathLabel.set_ellipsize(3);
        this._imageBrowse = new Gtk.Button({label: '选择…'});
        this._imageBrowse.connect('clicked', () => this._chooseImagePath());
        pathRow.append(this._imagePathLabel);
        pathRow.append(this._imageBrowse);
        addFormRow(grid, 1, '本地图片', pathRow);

        this._imageOrder = new Gtk.ComboBoxText();
        this._imageOrder.append('random', '随机');
        this._imageOrder.append('sequential', '顺序');
        this._imageOrder.set_active_id(image.order);
        addFormRow(grid, 2, '文件夹轮换', this._imageOrder);

        this._imageInterval = new Gtk.ComboBoxText();
        this._imageInterval.append('daily', '每天');
        this._imageInterval.append('hourly', '每小时');
        this._imageInterval.set_active_id(image.interval);
        addFormRow(grid, 3, '更新频率', this._imageInterval);

        this._unsplashKey = new Gtk.Entry({
            text: image.unsplashAccessKey,
            visibility: false,
            placeholder_text: '可选；无 Key 时回退本地图片',
        });
        addFormRow(grid, 4, 'Unsplash Key', this._unsplashKey);

        this._unsplashQuery = new Gtk.Entry({
            text: image.unsplashQuery,
            placeholder_text: '例如：nature,landscape',
        });
        addFormRow(grid, 5, '搜索关键词', this._unsplashQuery);

        const note = makeLabel(
            '在线模式未配置 Key、断网或下载失败时，会自动使用上面选择的本地图片或文件夹。',
            'ms-settings-note', {wrap: true});
        page.append(note);

        this._imageMode.connect('changed', () => this._updateImageSensitivity());
        this._updateImageSensitivity();
        return page;
    }

    _chooseImagePath() {
        const folder = this._imageMode.get_active_id() === 'folder';
        const chooser = folder
            ? this._service.imageService.chooseFolder(this, '选择图片文件夹')
            : this._service.imageService.chooseImage(this, '选择本地回退图片');
        Promise.resolve(chooser).then(path => {
            if (!path)
                return;
            if (folder)
                this._imageSettings.folderPath = path;
            else
                this._imageSettings.localPath = path;
            this._updateImagePathLabel();
        });
    }

    _updateImagePathLabel() {
        const mode = this._imageMode.get_active_id();
        const path = mode === 'folder'
            ? this._imageSettings.folderPath
            : this._imageSettings.localPath;
        this._imagePathLabel.set_text(path || '尚未选择');
    }

    _updateImageSensitivity() {
        const mode = this._imageMode.get_active_id();
        const folder = mode === 'folder';
        const unsplash = mode === 'unsplash';
        this._imageBrowse.set_label(folder ? '选择文件夹…' : '选择图片…');
        this._imageOrder.set_sensitive(folder);
        this._imageInterval.set_sensitive(folder || unsplash);
        this._unsplashKey.set_sensitive(unsplash);
        this._unsplashQuery.set_sensitive(unsplash);
        this._updateImagePathLabel();
    }

    _buildSchedulePage() {
        const page = makeColumn(10);
        page.set_margin_top(12);
        page.set_margin_bottom(12);
        page.set_margin_start(12);
        page.set_margin_end(12);

        const sourceHeader = makeRow(8);
        sourceHeader.append(makeLabel('ICS 日历文件', 'ms-settings-section', {hexpand: true}));
        const addSource = new Gtk.Button({label: '导入 ICS…'});
        addSource.connect('clicked', () => {
            chooseFile(this, {ics: true}).then(path => {
                if (path)
                    this._service.addIcsSource(path);
                this._refreshSources();
            });
        });
        sourceHeader.append(addSource);
        page.append(sourceHeader);

        this._sourceList = new Gtk.ListBox({selection_mode: Gtk.SelectionMode.NONE});
        page.append(this._sourceList);

        const eventHeader = makeRow(8);
        eventHeader.append(makeLabel('手动日程', 'ms-settings-section', {hexpand: true}));
        const addEvent = new Gtk.Button({label: '添加日程…'});
        addEvent.connect('clicked', () => {
            const dialog = new EventEditorDialog(this, this._service);
            dialog.connect('destroy', () => this._refreshManualEvents());
            dialog.present();
        });
        eventHeader.append(addEvent);
        page.append(eventHeader);

        this._manualList = new Gtk.ListBox({selection_mode: Gtk.SelectionMode.NONE});
        page.append(this._manualList);

        this._refreshSources();
        this._refreshManualEvents();
        return page;
    }

    _refreshSources() {
        if (!this._sourceList)
            return;
        for (let child = this._sourceList.get_first_child(); child;) {
            const next = child.get_next_sibling();
            this._sourceList.remove(child);
            child = next;
        }

        const sources = this._service.getIcsSources();
        if (sources.length === 0) {
            this._sourceList.append(makeLabel('尚未导入 ICS 文件', 'ms-settings-note'));
            return;
        }

        for (const path of sources) {
            const row = makeRow(8);
            row.set_margin_top(4);
            row.set_margin_bottom(4);
            row.append(makeLabel(path, 'ms-settings-path', {hexpand: true, wrap: true}));
            const remove = new Gtk.Button({label: '移除'});
            remove.connect('clicked', () => {
                this._service.removeIcsSource(path);
                this._refreshSources();
            });
            row.append(remove);
            this._sourceList.append(row);
        }
    }

    _refreshManualEvents() {
        if (!this._manualList)
            return;
        for (let child = this._manualList.get_first_child(); child;) {
            const next = child.get_next_sibling();
            this._manualList.remove(child);
            child = next;
        }

        const events = this._service.eventStore.getManualEvents().sort((a, b) => a.start - b.start);
        if (events.length === 0) {
            this._manualList.append(makeLabel('尚无手动日程', 'ms-settings-note'));
            return;
        }

        for (const event of events) {
            const row = makeRow(8);
            row.set_margin_top(4);
            row.set_margin_bottom(4);
            const text = makeColumn(1);
            text.set_hexpand(true);
            text.append(makeLabel(event.summary, 'ms-settings-event-title'));
            const date = event.start;
            text.append(makeLabel(
                `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`,
                'ms-settings-note'));
            row.append(text);

            const edit = new Gtk.Button({label: '编辑'});
            edit.connect('clicked', () => {
                const dialog = new EventEditorDialog(this, this._service, event);
                dialog.connect('destroy', () => this._refreshManualEvents());
                dialog.present();
            });
            row.append(edit);

            const remove = new Gtk.Button({label: '删除'});
            remove.add_css_class('destructive-action');
            remove.connect('clicked', () => {
                this._service.deleteManualEvent(event.id);
                this._refreshManualEvents();
            });
            row.append(remove);
            this._manualList.append(row);
        }
    }

    _buildDesktopPage() {
        const page = makeColumn(10);
        page.set_margin_top(12);
        page.set_margin_bottom(12);
        page.set_margin_start(12);
        page.set_margin_end(12);
        const grid = new Gtk.Grid({column_spacing: 12, row_spacing: 8});
        page.append(grid);

        this._gridSize = new Gtk.SpinButton({
            adjustment: new Gtk.Adjustment({
                lower: 8,
                upper: 100,
                step_increment: 2,
                page_increment: 10,
                value: this._service.gridSize,
            }),
            digits: 0,
        });
        addFormRow(grid, 0, '网格吸附大小', this._gridSize);

        this._globalTheme = new Gtk.ComboBoxText();
        this._globalTheme.append('dark', '深色');
        this._globalTheme.append('light', '浅色');
        this._globalTheme.set_active_id(this._service.theme);
        addFormRow(grid, 1, '默认主题', this._globalTheme);

        page.append(makeLabel(
            '小组件位置和大小会保存在 widgets.json 中；拖动后自动吸附到网格。',
            'ms-settings-note', {wrap: true}));
        return page;
    }

    _buildWidgetPage() {
        const page = makeColumn(10);
        page.set_margin_top(12);
        page.set_margin_bottom(12);
        page.set_margin_start(12);
        page.set_margin_end(12);
        const grid = new Gtk.Grid({column_spacing: 12, row_spacing: 8});
        page.append(grid);
        const settings = {...this._record.settings};
        this._widgetPatch = {settings};

        const type = this._record.type;
        if (type === 'featured') {
            const imageRow = makeRow(6);
            const choose = new Gtk.Button({label: '选择图片…'});
            choose.connect('clicked', () => {
                this._service.imageService.chooseImage(this, '选择组件图片').then(path => {
                    if (path)
                        this._widgetPatch.settings.imageOverride = {mode: 'single', localPath: path};
                });
            });
            const reset = new Gtk.Button({label: '恢复全局图片'});
            reset.connect('clicked', () => {
                this._widgetPatch.settings.imageOverride = null;
            });
            imageRow.append(choose);
            imageRow.append(reset);
            addFormRow(grid, 0, '组件图片', imageRow);
        }

        let row = type === 'featured' ? 1 : 0;
        if (['date', 'month', 'combo', 'featured'].includes(type)) {
            this._showLunar = new Gtk.CheckButton({label: '显示农历'});
            this._showLunar.set_active(settings.showLunar !== false);
            grid.attach(this._showLunar, 1, row++, 1, 1);
        }
        if (['date', 'month', 'combo', 'featured'].includes(type)) {
            this._showHoliday = new Gtk.CheckButton({label: '显示节假日'});
            this._showHoliday.set_active(settings.showHoliday !== false);
            grid.attach(this._showHoliday, 1, row++, 1, 1);
        }
        if (type === 'month') {
            this._weekStart = new Gtk.ComboBoxText();
            this._weekStart.append('1', '周一');
            this._weekStart.append('0', '周日');
            this._weekStart.set_active_id(String(settings.weekStart ?? 1));
            addFormRow(grid, row++, '每周起始', this._weekStart);
        }
        if (type === 'combo') {
            this._showSeconds = new Gtk.CheckButton({label: '显示秒针'});
            this._showSeconds.set_active(settings.showSeconds !== false);
            grid.attach(this._showSeconds, 1, row++, 1, 1);
            this._hour24 = new Gtk.CheckButton({label: '24 小时制'});
            this._hour24.set_active(settings.hour24 !== false);
            grid.attach(this._hour24, 1, row++, 1, 1);
        }
        if (type === 'agenda') {
            this._agendaDays = new Gtk.SpinButton({
                adjustment: new Gtk.Adjustment({lower: 1, upper: 90, step_increment: 1, value: settings.days ?? 14}),
                digits: 0,
            });
            addFormRow(grid, row++, '显示天数', this._agendaDays);
            this._maxEvents = new Gtk.SpinButton({
                adjustment: new Gtk.Adjustment({lower: 1, upper: 20, step_increment: 1, value: settings.maxEvents ?? 5}),
                digits: 0,
            });
            addFormRow(grid, row++, '最多事件', this._maxEvents);
            this._agendaLunar = new Gtk.CheckButton({label: '包含农历节日'});
            this._agendaLunar.set_active(settings.showLunar !== false);
            grid.attach(this._agendaLunar, 1, row++, 1, 1);
        }
        if (type === 'countdown') {
            this._countdownTitle = new Gtk.Entry({text: settings.title ?? '', hexpand: true});
            addFormRow(grid, row++, '目标名称', this._countdownTitle);
            this._targetDate = new Gtk.Entry({text: settings.targetDate ?? '', placeholder_text: 'YYYY-MM-DD'});
            addFormRow(grid, row++, '目标日期', this._targetDate);
            this._targetTime = new Gtk.Entry({text: settings.targetTime ?? '00:00', placeholder_text: 'HH:MM'});
            addFormRow(grid, row++, '目标时间', this._targetTime);
            this._showTime = new Gtk.CheckButton({label: '显示时:分:秒'});
            this._showTime.set_active(Boolean(settings.showTime));
            grid.attach(this._showTime, 1, row++, 1, 1);
        }

        this._widgetWidth = new Gtk.SpinButton({
            adjustment: new Gtk.Adjustment({
                lower: 160,
                upper: 1600,
                step_increment: 10,
                value: this._record.width,
            }),
            digits: 0,
        });
        addFormRow(grid, row++, '宽度', this._widgetWidth);

        const minHeight = {
            featured: 240,
            date: 200,
            month: 370,
            combo: 380,
            agenda: 400,
            countdown: 200,
        }[type] ?? 100;
        this._widgetHeight = new Gtk.SpinButton({
            adjustment: new Gtk.Adjustment({
                lower: minHeight,
                upper: 1600,
                step_increment: 10,
                value: Math.max(minHeight, this._record.height),
            }),
            digits: 0,
        });
        addFormRow(grid, row++, '高度', this._widgetHeight);

        this._widgetTheme = new Gtk.ComboBoxText();
        this._widgetTheme.append('auto', '跟随全局');
        this._widgetTheme.append('dark', '深色');
        this._widgetTheme.append('light', '浅色');
        this._widgetTheme.set_active_id(this._record.theme);
        addFormRow(grid, row++, '主题', this._widgetTheme);
    }

    _save() {
        if (!this._record) {
            const image = normalizeImageSettings({
                ...this._imageSettings,
                mode: this._imageMode.get_active_id(),
                order: this._imageOrder.get_active_id(),
                interval: this._imageInterval.get_active_id(),
                unsplashAccessKey: this._unsplashKey.get_text().trim(),
                unsplashQuery: this._unsplashQuery.get_text().trim(),
            });
            this._service.saveGlobalSettings({
                image,
                gridSize: this._gridSize.get_value_as_int(),
                theme: this._globalTheme.get_active_id(),
            });
            return;
        }

        const settings = {...this._widgetPatch.settings};
        if (this._showLunar)
            settings.showLunar = this._showLunar.get_active();
        if (this._showHoliday)
            settings.showHoliday = this._showHoliday.get_active();
        if (this._weekStart)
            settings.weekStart = Number(this._weekStart.get_active_id());
        if (this._showSeconds)
            settings.showSeconds = this._showSeconds.get_active();
        if (this._hour24)
            settings.hour24 = this._hour24.get_active();
        if (this._agendaDays) {
            settings.days = this._agendaDays.get_value_as_int();
            settings.maxEvents = this._maxEvents.get_value_as_int();
            settings.showLunar = this._agendaLunar.get_active();
        }
        if (this._countdownTitle) {
            settings.title = this._countdownTitle.get_text().trim();
            settings.targetDate = this._targetDate.get_text().trim();
            settings.targetTime = this._targetTime.get_text().trim() || '00:00';
            settings.showTime = this._showTime.get_active();
        }

        this._service.updateWidgetRecord(this._record.id, {
            settings,
            width: this._widgetWidth.get_value_as_int(),
            height: this._widgetHeight.get_value_as_int(),
            theme: this._widgetTheme.get_active_id(),
        });
    }
    });
