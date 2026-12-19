// SPDX-License-Identifier: GPL-3.0-or-later

import Gdk from 'gi://Gdk?version=4.0';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {SystemMonitor} from '../lib/monitor.js';
import {loadConfig, saveConfig} from '../lib/config.js';
import {clamp, formatBytes, formatSpeed, formatUptime} from '../lib/format.js';
import {Bar, CoreGrid, Dot, DualSparkline, Ring, Sparkline} from './draw.js';

const COLORS = {
    cpu: '#0A84FF',
    memory: '#BF5AF2',
    swap: '#5E5CE6',
    gpu: '#30D158',
    igpu: '#64D2FF',
    storage: '#FF9F0A',
    external: '#64D2FF',
    network: '#5E5CE6',
    download: '#30D158',
    upload: '#0A84FF',
};

function makeLabel(text, cssClass, options = {}) {
    const label = new Gtk.Label({label: text, xalign: options.xalign ?? 0});
    if (cssClass)
        label.add_css_class(cssClass);
    if (options.hexpand)
        label.set_hexpand(true);
    if (options.ellipsize) {
        label.set_ellipsize(Pango.EllipsizeMode.END);
        label.set_single_line_mode(true);
    }
    if (options.wrap)
        label.set_wrap(true);
    return label;
}

function makeRow(spacing = 6) {
    return new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing});
}

function makeColumn(spacing = 0) {
    return new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing});
}

function usageColor(percent) {
    if (percent >= 85)
        return 'ms-danger';
    if (percent >= 70)
        return 'ms-warn';
    return null;
}

function mountLabel(partition) {
    switch (partition.mount) {
    case '/':
        return '系统盘 /';
    case '/home':
        return '用户数据 /home';
    case '/boot':
        return '启动分区 /boot';
    case '/boot/efi':
        return 'EFI /boot/efi';
    default:
        return partition.mount;
    }
}

function baseName(path) {
    const parts = (path || '').split('/').filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1] : '';
}

function clearChildren(box) {
    let child = box.get_first_child();
    while (child) {
        const next = child.get_next_sibling();
        box.remove(child);
        child = next;
    }
}

/**
 * 窗口最大高度：给顶部面板和上下边距留出空间。
 * 内容比它高时由 ScrolledWindow 在内部滚动，而不是把窗口撑出屏幕。
 */
function maxWindowHeight() {
    const display = Gdk.Display.get_default();
    const monitors = display?.get_monitors();
    if (!monitors || monitors.get_n_items() === 0)
        return 900;

    const height = monitors.get_item(0).get_geometry().height;
    if (!Number.isFinite(height) || height <= 200)
        return 900;

    return Math.max(420, height - 120);
}

/**
 * 创建一个圆形环仪表：圆环 + 中间数值 + 下方说明文字。
 * 返回 {box, ring, value}，box 可以直接放进卡片。
 */
function makeRingGauge(size, thickness, color, caption) {
    const ring = new Ring();
    ring.setSize(size);
    ring.setThickness(thickness);
    ring.setColor(color);

    const value = makeLabel('—', 'ms-ring-value', {xalign: 0.5});

    const overlay = new Gtk.Overlay();
    overlay.set_child(ring);
    overlay.add_overlay(value);
    value.set_halign(Gtk.Align.CENTER);
    value.set_valign(Gtk.Align.CENTER);

    const box = makeColumn(3);
    box.set_valign(Gtk.Align.START);
    box.append(overlay);
    if (caption)
        box.append(makeLabel(caption, 'ms-ring-caption', {xalign: 0.5}));

    return {box, ring, value};
}

/**
 * 独立运行的 macOS 风格系统监控窗口。
 */
export const StatsWindow = GObject.registerClass(
    {GTypeName: 'MacosStatsWindow'},
    class StatsWindow extends Gtk.ApplicationWindow {
        _init(params) {
            const options = params.options ?? {};
            super._init({
                application: params.application,
                title: '系统监视器',
                decorated: false,
                default_width: options.width ?? 380,
            });

            // 允许用户自由调整宽度，GTK4 默认会记住上次大小。
            this.set_size_request(300, 200);

            this._options = options;
            this._onCloseRequest = params.onCloseRequest ?? null;
            this._theme = options.theme === 'light' ? 'light' : 'dark';
            this._opacity = clamp(options.opacity ?? 88, 30, 100);
            this._destroyed = false;
            this._timers = [];
            this._layoutTimer = 0;
            this._hostname = '本机';
            this._uptime = 0;
            this._cards = [];

            this._monitor = new SystemMonitor();
            this._monitor.prime();
            this._hostname = this._monitor.getHostname();

            this._gpuRows = new Map();
            this._gpuKeys = '';

            this._lastNetwork = null;
            this._addresses = {};

            this._displayMode = this._options.displayMode === 'ring' ? 'ring' : 'bar';

            this.add_css_class('ms-window');
            this._build();
            this._applyTheme();
            this._applyDisplayMode();
            this._start();

            this.connect('destroy', () => this._shutdown());

            // 关闭按钮 / Alt+F4：托盘可用时只是隐藏窗口，应用继续驻留。
            this.connect('close-request', () => {
                if (this._onCloseRequest?.() === true)
                    return true;
                return false;
            });
        }

        _build() {
            this._handle = new Gtk.WindowHandle();

            // 内容高度超过屏幕可用高度时，窗口保持合适高度，内容在内部滚动。
            this._scroll = new Gtk.ScrolledWindow();
            this._scroll.set_policy(
                Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC);
            this._scroll.set_overlay_scrolling(true);
            this._scroll.set_propagate_natural_height(true);
            this._scroll.set_max_content_height(maxWindowHeight());
            this._scroll.add_css_class('ms-scroll');

            this._shell = makeColumn(9);
            this._shell.add_css_class('ms-shell');
            this._scroll.set_child(this._shell);
            this._handle.set_child(this._scroll);
            this.set_child(this._handle);

            this._buildHeader();
            this._buildCpu();
            this._buildMemory();
            this._buildNetwork();
            this._buildGpu();
            this._buildStorage();
            this._buildExternal();
        }

        _appendCard(card) {
            this._cards.push(card);
            this._shell.append(card);
        }

        _buildHeader() {
            const card = makeColumn(2);
            card.add_css_class('ms-card');

            const top = makeRow(8);

            const left = makeColumn(1);
            left.set_hexpand(true);
            left.append(makeLabel('系统状态', 'ms-title'));
            this._subtitle = makeLabel('正在读取…', 'ms-sub', {
                hexpand: true,
                ellipsize: true,
            });
            left.append(this._subtitle);

            const clockBox = makeColumn(0);
            this._clock = makeLabel('--:--', 'ms-clock', {xalign: 1});
            this._date = makeLabel('', 'ms-date', {xalign: 1});
            clockBox.append(this._clock);
            clockBox.append(this._date);

            const buttons = makeRow(4);
            this._themeButton = new Gtk.Button({label: '☾'});
            this._themeButton.add_css_class('ms-pin');
            this._themeButton.set_tooltip_text('切换深浅主题');
            this._themeButton.connect('clicked', () => {
                this._theme = this._theme === 'dark' ? 'light' : 'dark';
                saveConfig({theme: this._theme});
                this._applyTheme();
            });

            this._modeButton = new Gtk.Button({label: '环形'});
            this._modeButton.add_css_class('ms-mode');
            this._modeButton.set_tooltip_text('切换显示方式：条形 / 圆环');
            this._modeButton.connect('clicked', () => {
                this._displayMode = this._displayMode === 'bar' ? 'ring' : 'bar';
                saveConfig({displayMode: this._displayMode});
                this._applyDisplayMode();
            });

            const close = new Gtk.Button({label: '×'});
            close.add_css_class('ms-close');
            close.set_tooltip_text('关闭（驻留系统托盘）');
            close.connect('clicked', () => this.close());

            buttons.append(this._modeButton);
            buttons.append(this._themeButton);
            buttons.append(close);

            top.append(left);
            top.append(clockBox);
            top.append(buttons);
            card.append(top);

            this._appendCard(card);
        }

        _buildCpu() {
            const {card, value} = this._buildCard('CPU', COLORS.cpu);
            this._cpuValue = value;

            this._cpuSub = makeLabel('正在读取…', 'ms-sub', {
                hexpand: true,
                ellipsize: true,
            });
            card.append(this._cpuSub);

            this._cpuRingRow = makeRow(10);
            this._cpuRingRow.set_halign(Gtk.Align.CENTER);
            const cpuRing = makeRingGauge(78, 9, COLORS.cpu, 'CPU 占用');
            this._cpuRing = cpuRing.ring;
            this._cpuRingValue = cpuRing.value;
            this._cpuRingRow.append(cpuRing.box);
            card.append(this._cpuRingRow);

            this._cpuSpark = new Sparkline();
            this._cpuSpark.setColor(COLORS.cpu);
            this._cpuSpark.setContentHeight(38);
            card.append(this._cpuSpark);

            this._coreGrid = new CoreGrid();
            card.append(this._coreGrid);
        }

        _buildMemory() {
            const {card, value} = this._buildCard('内存', COLORS.memory);
            this._memValue = value;

            this._memSub = makeLabel('正在读取…', 'ms-sub');
            card.append(this._memSub);

            this._memSpark = new Sparkline();
            this._memSpark.setColor(COLORS.memory);
            this._memSpark.setContentHeight(30);
            card.append(this._memSpark);

            this._memRingRow = makeRow(14);
            this._memRingRow.set_halign(Gtk.Align.CENTER);
            const memRing = makeRingGauge(70, 8, COLORS.memory, '内存');
            this._memRing = memRing.ring;
            this._memRingValue = memRing.value;
            this._memRingRow.append(memRing.box);

            const swapRing = makeRingGauge(52, 6, COLORS.swap, '交换');
            this._swapRing = swapRing.ring;
            this._swapRingValue = swapRing.value;
            this._memRingRow.append(swapRing.box);
            card.append(this._memRingRow);

            this._memBar = new Bar();
            this._memBar.setColor(COLORS.memory);
            this._memBar.setContentHeight(6);
            card.append(this._memBar);

            this._swapRow = makeRow(6);
            this._swapRow.append(makeLabel('交换空间', 'ms-row-label'));
            this._swapValue = makeLabel('—', 'ms-row-value', {
                hexpand: true,
                xalign: 1,
            });
            this._swapRow.append(this._swapValue);
            card.append(this._swapRow);

            this._swapBar = new Bar();
            this._swapBar.setColor(COLORS.swap);
            this._swapBar.setContentHeight(3);
            card.append(this._swapBar);
        }

        _buildNetwork() {
            const {card, value} = this._buildCard('网络', COLORS.network);
            this._netCard = card;
            this._netValue = value;

            this._netSub = makeLabel('正在读取…', 'ms-sub', {
                hexpand: true,
                ellipsize: true,
            });
            card.append(this._netSub);

            // 网络始终用双线动态折线图展示实时上下行速率，
            // 不随“条形 / 圆环”模式切换。
            this._netSpark = new DualSparkline();
            this._netSpark.setColors(COLORS.download, COLORS.upload);
            this._netSpark.setContentHeight(44);
            card.append(this._netSpark);

            const downRow = makeRow(6);
            const downDot = new Dot();
            downDot.setColor(COLORS.download);
            downRow.append(downDot);
            downRow.append(makeLabel('下载', 'ms-row-label'));
            this._netDown = makeLabel('0 B/s', 'ms-row-value', {
                hexpand: true,
                xalign: 1,
            });
            downRow.append(this._netDown);
            card.append(downRow);

            const upRow = makeRow(6);
            const upDot = new Dot();
            upDot.setColor(COLORS.upload);
            upRow.append(upDot);
            upRow.append(makeLabel('上传', 'ms-row-label'));
            this._netUp = makeLabel('0 B/s', 'ms-row-value', {
                hexpand: true,
                xalign: 1,
            });
            upRow.append(this._netUp);
            card.append(upRow);

            this._netTotalRow = makeRow(6);
            this._netTotalRow.append(makeLabel('累计', 'ms-row-label'));
            this._netTotal = makeLabel('—', 'ms-row-value', {
                hexpand: true,
                xalign: 1,
            });
            this._netTotalRow.append(this._netTotal);
            card.append(this._netTotalRow);
        }

        _buildGpu() {
            const {card, value} = this._buildCard('GPU', COLORS.gpu);
            this._gpuCard = card;
            this._gpuValue = value;

            this._gpuBody = makeColumn(8);
            card.append(this._gpuBody);

            card.set_visible(false);
        }

        _buildStorage() {
            const {card, value} = this._buildCard('存储', COLORS.storage);
            this._storageValue = value;

            this._storageSub = makeLabel('正在读取…', 'ms-sub');
            card.append(this._storageSub);

            this._storageBar = new Bar();
            this._storageBar.setColor(COLORS.storage);
            this._storageBar.setContentHeight(6);
            card.append(this._storageBar);

            this._storageRingRow = makeRow(10);
            this._storageRingRow.set_halign(Gtk.Align.CENTER);
            const storageRing = makeRingGauge(78, 9, COLORS.storage, '存储占用');
            this._storageRing = storageRing.ring;
            this._storageRingValue = storageRing.value;
            this._storageRingRow.append(storageRing.box);
            card.append(this._storageRingRow);

            this._partBody = makeColumn(8);
            card.append(this._partBody);
        }

        _buildExternal() {
            const {card, head, value} = this._buildCard('外置磁盘', COLORS.external);
            this._extCard = card;
            this._extValue = value;

            const badge = makeLabel('外置', 'ms-badge');
            head.append(badge);

            this._extBody = makeColumn(8);
            card.append(this._extBody);

            card.set_visible(false);
        }

        _buildCard(title, accent) {
            const card = makeColumn(6);
            card.add_css_class('ms-card');

            const head = makeRow(6);
            const dot = new Dot();
            dot.setColor(accent);
            head.append(dot);
            head.append(makeLabel(title, 'ms-card-title'));
            const value = makeLabel('—', 'ms-card-value', {
                hexpand: true,
                xalign: 1,
            });
            head.append(value);
            card.append(head);

            this._appendCard(card);
            return {card, head, value};
        }

        _applyTheme() {
            if (!this._shell)
                return;

            if (this._theme === 'light')
                this._shell.add_css_class('ms-light');
            else
                this._shell.remove_css_class('ms-light');

            if (this._theme === 'light')
                this._scroll?.add_css_class('ms-scroll-light');
            else
                this._scroll?.remove_css_class('ms-scroll-light');

            this._themeButton.set_label(this._theme === 'dark' ? '☾' : '☀');

            // 用动态 CSS 控制卡片背景的不透明度，文字保持清晰。
            const [red, green, blue] = this._theme === 'light'
                ? [250, 250, 252]
                : [24, 24, 27];
            const alpha = this._opacity / 100;

            if (this._dynamicProvider) {
                Gtk.StyleContext.remove_provider_for_display(
                    Gdk.Display.get_default(), this._dynamicProvider);
            }
            this._dynamicProvider = new Gtk.CssProvider();
            this._dynamicProvider.load_from_string(
                `.ms-shell { background-color: rgba(${red}, ${green}, ${blue}, ${alpha}); }`);
            Gtk.StyleContext.add_provider_for_display(
                Gdk.Display.get_default(), this._dynamicProvider,
                Gtk.STYLE_PROVIDER_PRIORITY_USER + 2);
        }

        /**
         * 切换显示方式：'bar' = 折线 + 进度条，'ring' = 圆形环。
         * 切换只改可见性，数据照常更新，所以是实时的。
         */
        _applyDisplayMode() {
            const ring = this._displayMode === 'ring';

            this._modeButton.set_label(ring ? '条形' : '环形');
            this._modeButton.set_tooltip_text(
                ring ? '切换到条形显示' : '切换到环形显示');

            // CPU
            this._cpuRingRow.set_visible(ring);
            this._cpuSpark.set_visible(!ring);

            // 内存
            this._memRingRow.set_visible(ring);
            this._memSpark.set_visible(!ring);
            this._memBar.set_visible(!ring);

            // 网络：始终显示动态折线图
            this._netSpark.set_visible(true);

            // 存储
            this._storageRingRow.set_visible(ring);
            this._storageBar.set_visible(!ring);

            // GPU
            for (const row of this._gpuRows.values()) {
                row.ringRow?.set_visible(ring);
                row.vramBar?.set_visible(!ring);
            }

            // 立即用当前数据刷新一次圆环，避免切换瞬间显示空值
            this._refreshRingValues();
        }

        get displayMode() {
            return this._displayMode;
        }

        setDisplayMode(mode) {
            this._displayMode = mode === 'ring' ? 'ring' : 'bar';
            this._applyDisplayMode();
        }

        get theme() {
            return this._theme;
        }

        setTheme(theme) {
            this._theme = theme === 'light' ? 'light' : 'dark';
            this._applyTheme();
        }

        _start() {
            this._refreshLive();
            this._refreshNvidia();
            this._refreshStorage();
            this._refreshAddresses();
            this._updateClock();

            this._timers.push(GLib.timeout_add_seconds(
                GLib.PRIORITY_DEFAULT, 1, () => {
                    this._refreshLive();
                    this._updateClock();
                    return GLib.SOURCE_CONTINUE;
                }));

            this._timers.push(GLib.timeout_add_seconds(
                GLib.PRIORITY_DEFAULT, 2, () => {
                    this._refreshNvidia();
                    return GLib.SOURCE_CONTINUE;
                }));

            this._timers.push(GLib.timeout_add_seconds(
                GLib.PRIORITY_DEFAULT, 3, () => {
                    this._refreshStorage();
                    return GLib.SOURCE_CONTINUE;
                }));

            this._timers.push(GLib.timeout_add_seconds(
                GLib.PRIORITY_DEFAULT, 10, () => {
                    this._refreshAddresses();
                    return GLib.SOURCE_CONTINUE;
                }));

            this._timers.push(GLib.timeout_add_seconds(
                GLib.PRIORITY_DEFAULT, 5, () => {
                    this._refreshWifi();
                    return GLib.SOURCE_CONTINUE;
                }));
        }

        _refreshLive() {
            if (this._destroyed || !this._monitor)
                return;

            const data = {
                cpu: this._monitor.sampleCpu(),
                mem: this._monitor.sampleMemory(),
                uptime: this._monitor.sampleUptime(),
                gpus: this._monitor.getGpus(),
                network: this._monitor.sampleNetwork(),
            };

            this._updateLive(data);
        }

        _updateLive({cpu, mem, uptime, gpus, network}) {
            this._uptime = uptime;
            this._subtitle.set_label(
                `${this._hostname} · 已运行 ${formatUptime(uptime)}`);

            const cpuPercent = clamp(cpu.usage || 0, 0, 100);
            this._cpuValue.set_label(`${Math.round(cpuPercent)}%`);
            this._setUsageColor(this._cpuValue, cpuPercent);
            this._cpuSub.set_label(`${cpu.model} · ${cpu.count} 线程`);
            this._cpuSpark.push(cpuPercent);
            this._coreGrid.setLoads(cpu.cores);
            this._cpuRing.setFraction(cpuPercent / 100);
            this._cpuRingValue.set_label(`${Math.round(cpuPercent)}%`);
            this._setUsageColor(this._cpuRingValue, cpuPercent);

            const memoryPercent = mem.total > 0 ? mem.used / mem.total * 100 : 0;
            this._memValue.set_label(`${Math.round(memoryPercent)}%`);
            this._setUsageColor(this._memValue, memoryPercent);
            this._memSub.set_label(
                `${formatBytes(mem.used)} / ${formatBytes(mem.total)}`);
            this._memBar.setFraction(mem.total > 0 ? mem.used / mem.total : 0);
            this._memSpark.push(memoryPercent);
            this._memRing.setFraction(mem.total > 0 ? mem.used / mem.total : 0);
            this._memRingValue.set_label(`${Math.round(memoryPercent)}%`);
            this._setUsageColor(this._memRingValue, memoryPercent);

            const swapFraction = mem.swapTotal > 0 ? mem.swapUsed / mem.swapTotal : 0;
            this._swapRing.setFraction(swapFraction);
            this._swapRingValue.set_label(`${Math.round(swapFraction * 100)}%`);

            if (mem.swapTotal > 0) {
                this._swapRow.set_visible(true);
                this._swapBar.set_visible(true);
                this._swapValue.set_label(
                    `${formatBytes(mem.swapUsed)} / ${formatBytes(mem.swapTotal)}`);
                this._swapBar.setFraction(mem.swapUsed / mem.swapTotal);
            } else {
                this._swapRow.set_visible(false);
                this._swapBar.set_visible(false);
            }

            this._updateGpus(gpus);
            this._updateNetwork(network);
        }

        _refreshNvidia() {
            if (this._destroyed || !this._monitor)
                return;

            this._monitor.refreshNvidia(() => {
                if (this._destroyed || !this._monitor)
                    return;
                this._updateGpus(this._monitor.getGpus());
            });
        }

        _refreshStorage() {
            if (this._destroyed || !this._monitor)
                return;

            this._monitor.refreshStorage(storage => {
                if (this._destroyed)
                    return;
                this._updateStorage(storage);
            });
        }

        _refreshAddresses() {
            if (this._destroyed || !this._monitor)
                return;

            this._monitor.refreshAddresses(addresses => {
                if (this._destroyed || !addresses)
                    return;

                this._addresses = addresses;
                this._updateNetworkSubtitle();
            });
        }

        _refreshWifi() {
            if (this._destroyed || !this._monitor || !this._lastNetwork)
                return;

            if (this._lastNetwork.type !== 'WiFi')
                return;

            this._monitor.refreshWifiInfo(this._lastNetwork.interface, info => {
                if (this._destroyed)
                    return;

                if (info && this._lastNetwork) {
                    this._lastNetwork.wifi = info;
                    this._updateNetworkSubtitle();
                }
            });
        }

        _updateNetwork(network) {
            this._lastNetwork = network;

            if (!network) {
                this._netCard.set_visible(false);
                return;
            }

            this._netCard.set_visible(true);

            this._netDown.set_label(formatSpeed(network.rxSpeed));
            this._netUp.set_label(formatSpeed(network.txSpeed));
            this._netSpark.push(network.rxSpeed, network.txSpeed);
            this._netTotal.set_label(
                `↓ ${formatBytes(network.rxTotal)}  ↑ ${formatBytes(network.txTotal)}`);

            // 卡片标题右侧显示当前速率较大的那个
            const active = network.rxSpeed >= network.txSpeed
                ? network.rxSpeed
                : network.txSpeed;
            this._netValue.set_label(formatSpeed(active));

            this._updateNetworkSubtitle();
        }

        _updateNetworkSubtitle() {
            if (!this._netSub)
                return;

            const network = this._lastNetwork;
            if (!network)
                return;

            const parts = [`${network.interface} · ${network.type}`];

            if (network.wifi?.ssid)
                parts.push(network.wifi.ssid);

            const address = this._addresses?.[network.interface];
            if (address?.address)
                parts.push(address.address.split('/')[0]);

            if (network.wifi)
                parts.push(`${Math.round(network.wifi.quality)}% 信号`);

            this._netSub.set_label(parts.join(' · '));
        }

        _updateClock() {
            const now = GLib.DateTime.new_now_local();
            this._clock.set_label(now.format('%H:%M'));
            this._date.set_label(now.format('%m月%d日 %a'));
        }

        /**
         * 切换到圆环模式时立刻按当前数据刷新一次，避免出现空环。
         * 采样本身开销极低，直接重新读一遍即可。
         */
        _refreshRingValues() {
            if (this._displayMode !== 'ring' || this._destroyed || !this._monitor)
                return;

            const cpu = this._monitor.sampleCpu();
            const mem = this._monitor.sampleMemory();

            const cpuPercent = clamp(cpu.usage || 0, 0, 100);
            this._cpuRing.setFraction(cpuPercent / 100);
            this._cpuRingValue.set_label(`${Math.round(cpuPercent)}%`);

            this._memRing.setFraction(mem.total > 0 ? mem.used / mem.total : 0);
            this._memRingValue.set_label(mem.total > 0
                ? `${Math.round(mem.used / mem.total * 100)}%`
                : '—');
            this._swapRing.setFraction(
                mem.swapTotal > 0 ? mem.swapUsed / mem.swapTotal : 0);
            this._swapRingValue.set_label(mem.swapTotal > 0
                ? `${Math.round(mem.swapUsed / mem.swapTotal * 100)}%`
                : '—');

            const storage = this._monitor.getStorage();
            this._storageRing.setFraction(storage.total > 0
                ? storage.used / storage.total
                : 0);
            this._storageRingValue.set_label(storage.total > 0
                ? `${Math.round(storage.used / storage.total * 100)}%`
                : '—');

            for (const gpu of this._monitor.getGpus()) {
                const row = this._gpuRows.get(gpu.id);
                if (!row)
                    continue;

                row.utilRing.setFraction(clamp(gpu.util ?? 0, 0, 100) / 100);
                row.utilRingValue.set_label(`${Math.round(clamp(gpu.util ?? 0, 0, 100))}%`);

                const vramFraction = gpu.vramTotal > 0
                    ? clamp((gpu.vramUsed ?? 0) / gpu.vramTotal, 0, 1)
                    : 0;
                row.vramRing.setFraction(vramFraction);
                row.vramRingValue.set_label(`${Math.round(vramFraction * 100)}%`);
            }
        }

        _setUsageColor(label, percent) {
            label.remove_css_class('ms-warn');
            label.remove_css_class('ms-danger');
            const colorClass = usageColor(percent);
            if (colorClass)
                label.add_css_class(colorClass);
        }

        _updateGpus(gpus) {
            const keys = gpus.map(gpu => gpu.id).join('|');

            if (keys !== this._gpuKeys) {
                this._gpuKeys = keys;
                this._gpuRows.clear();
                clearChildren(this._gpuBody);

                gpus.forEach(gpu => {
                    const row = this._createGpuRow(gpu);
                    this._gpuRows.set(gpu.id, row);
                    this._gpuBody.append(row.box);
                });
            }

            for (const gpu of gpus) {
                const row = this._gpuRows.get(gpu.id);
                if (!row)
                    continue;

                const util = clamp(gpu.util ?? 0, 0, 100);
                row.util.set_label(`${Math.round(util)}%`);
                this._setUsageColor(row.util, util);
                row.utilRing.setFraction(util / 100);
                row.utilRingValue.set_label(`${Math.round(util)}%`);
                this._setUsageColor(row.utilRingValue, util);

                if (gpu.vramTotal !== null && gpu.vramTotal !== undefined &&
                    gpu.vramUsed !== null && gpu.vramUsed !== undefined) {
                    row.vramRow.set_visible(true);
                    row.vramBar.set_visible(true);
                    row.vramLabel.set_label(gpu.vramLabel || '显存');
                    row.vramValue.set_label(
                        `${formatBytes(gpu.vramUsed)} / ${formatBytes(gpu.vramTotal)}`);
                    row.vramBar.setFraction(gpu.vramTotal > 0
                        ? gpu.vramUsed / gpu.vramTotal
                        : 0);

                    const vramFraction = gpu.vramTotal > 0
                        ? gpu.vramUsed / gpu.vramTotal
                        : 0;
                    row.vramRing.setFraction(vramFraction);
                    row.vramRingValue.set_label(`${Math.round(vramFraction * 100)}%`);
                } else {
                    row.vramRow.set_visible(false);
                    row.vramBar.set_visible(false);
                }

                const meta = [];
                if (gpu.temp !== null && gpu.temp !== undefined)
                    meta.push(`${Math.round(gpu.temp)}°C`);
                if (gpu.power !== null && gpu.power !== undefined) {
                    meta.push(gpu.apu
                        ? `封装 ${gpu.power.toFixed(0)} W`
                        : `${gpu.power.toFixed(0)} W`);
                }
                if (gpu.fan !== null && gpu.fan !== undefined)
                    meta.push(`风扇 ${Math.round(gpu.fan)}%`);

                row.meta.set_label(meta.join('  ·  '));
                row.meta.set_visible(meta.length > 0);
            }

            const primary = gpus.length > 0 ? gpus[0] : null;
            this._gpuCard.set_visible(primary !== null);
            this._gpuValue.set_label(primary
                ? `${Math.round(clamp(primary.util ?? 0, 0, 100))}%`
                : '—');

            if (primary)
                this._setUsageColor(this._gpuValue, primary.util ?? 0);
        }

        _createGpuRow(gpu) {
            const box = makeColumn(5);
            const head = makeRow(6);

            const dot = new Dot();
            dot.setColor(gpu.vendor === 'nvidia' ? COLORS.gpu : COLORS.igpu);

            const name = makeLabel(gpu.name, 'ms-gpu-name', {
                hexpand: true,
                ellipsize: true,
            });
            const util = makeLabel('—', 'ms-gpu-util', {xalign: 1});

            head.append(dot);
            head.append(name);
            head.append(util);
            box.append(head);

            // 圆环模式：利用率 + 显存两个环
            const ringRow = makeRow(12);
            ringRow.set_halign(Gtk.Align.CENTER);
            const accent = gpu.vendor === 'nvidia' ? COLORS.gpu : COLORS.igpu;

            const utilRing = makeRingGauge(56, 7, accent, '利用率');
            ringRow.append(utilRing.box);

            const vramRing = makeRingGauge(56, 7, accent, gpu.vramLabel || '显存');
            ringRow.append(vramRing.box);

            box.append(ringRow);

            const vramRow = makeRow(6);
            const vramLabel = makeLabel('显存', 'ms-row-label');
            const vramValue = makeLabel('—', 'ms-row-value', {
                hexpand: true,
                xalign: 1,
            });
            vramRow.append(vramLabel);
            vramRow.append(vramValue);
            box.append(vramRow);

            const vramBar = new Bar();
            vramBar.setColor(accent);
            vramBar.setContentHeight(4);
            box.append(vramBar);

            const meta = makeLabel('', 'ms-meta', {ellipsize: true});
            box.append(meta);

            return {
                box,
                util,
                vramRow,
                vramLabel,
                vramValue,
                vramBar,
                meta,
                ringRow,
                utilRing: utilRing.ring,
                utilRingValue: utilRing.value,
                vramRing: vramRing.ring,
                vramRingValue: vramRing.value,
            };
        }

        _updateStorage(storage) {
            const {partitions, external, total, used} = storage;
            const percent = total > 0 ? used / total * 100 : 0;

            this._storageValue.set_label(total > 0 ? `${Math.round(percent)}%` : '—');
            this._setUsageColor(this._storageValue, percent);
            this._storageSub.set_label(total > 0
                ? `${formatBytes(used)} / ${formatBytes(total)}`
                : '没有可用的磁盘分区');
            this._storageBar.setFraction(total > 0 ? used / total : 0);
            this._storageRing.setFraction(total > 0 ? used / total : 0);
            this._storageRingValue.set_label(total > 0 ? `${Math.round(percent)}%` : '—');
            this._setUsageColor(this._storageRingValue, percent);

            clearChildren(this._partBody);
            const visible = partitions.slice(0, 8);

            for (const partition of visible) {
                const row = makeColumn(4);
                const top = makeRow(6);
                top.append(makeLabel(mountLabel(partition), 'ms-row-label', {
                    hexpand: true,
                    ellipsize: true,
                }));
                top.append(makeLabel(
                    `${formatBytes(partition.used)} / ${formatBytes(partition.size)}`,
                    'ms-row-value'));
                row.append(top);

                const bar = new Bar();
                bar.setContentHeight(4);
                const fraction = partition.size > 0
                    ? partition.used / partition.size
                    : 0;
                bar.setColor(fraction >= 0.92 ? '#FF453A'
                    : fraction >= 0.78 ? '#FF9F0A'
                        : COLORS.storage);
                bar.setFraction(fraction);
                row.append(bar);

                this._partBody.append(row);
            }

            if (partitions.length > visible.length) {
                this._partBody.append(makeLabel(
                    `还有 ${partitions.length - visible.length} 个分区`, 'ms-meta'));
            }

            this._extCard.set_visible(external.length > 0);
            if (external.length === 0)
                return;

            this._extValue.set_label(`${external.length} 个`);
            clearChildren(this._extBody);

            for (const drive of external) {
                const row = makeColumn(4);
                const top = makeRow(6);
                top.append(makeLabel(
                    drive.model || baseName(drive.mount) || '外置磁盘',
                    'ms-ext-name', {hexpand: true, ellipsize: true}));
                top.append(makeLabel(
                    `${formatBytes(drive.used)} / ${formatBytes(drive.size)}`,
                    'ms-row-value'));
                row.append(top);

                row.append(makeLabel(
                    `${drive.fstype} · ${drive.mount}`, 'ms-ext-sub',
                    {ellipsize: true}));

                const bar = new Bar();
                bar.setColor(COLORS.external);
                bar.setContentHeight(4);
                bar.setFraction(drive.size > 0 ? drive.used / drive.size : 0);
                row.append(bar);

                this._extBody.append(row);
            }
        }

        _shutdown() {
            if (this._destroyed)
                return;

            this._destroyed = true;

            for (const id of this._timers) {
                try {
                    GLib.source_remove(id);
                } catch (e) {
                    // 已经移除
                }
            }
            this._timers = [];

            this._monitor?.destroy();
            this._monitor = null;
        }
    });
