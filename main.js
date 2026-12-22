// SPDX-License-Identifier: GPL-3.0-or-later

import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

import {StatsWindow} from './ui/stats-window.js';
import {loadConfig, saveConfig} from './lib/config.js';
import {TrayIcon} from './lib/tray.js';
import {WidgetService} from './lib/widgets/service.js';
import {WidgetAppDbus} from './lib/widgets/widget-dbus.js';

const APP_ID = 'io.github.huts.MacosStats';
const TRAY_FALLBACK_MS = 3000;

const config = loadConfig();

function appDirectory() {
    try {
        const [path] = GLib.filename_from_uri(import.meta.url);
        return GLib.path_get_dirname(path);
    } catch (e) {
        return GLib.get_current_dir();
    }
}

function parseOptions(argv) {
    const options = {
        theme: config.theme === 'light' ? 'light' : 'dark',
        opacity: Number.isFinite(config.opacity) ? config.opacity : 88,
        width: Number.isFinite(config.width) && config.width > 0 ? config.width : 380,
        displayMode: config.displayMode === 'ring' ? 'ring' : 'bar',
        // 默认只驻留托盘；--show 强制显示窗口，--hidden 强制隐藏。
        startHidden: argv.includes('--hidden') ||
            (!argv.includes('--show') && config.startHidden !== false),
        closeToTray: config.closeToTray !== false,
        addWidget: null,
        widgetX: 80,
        widgetY: 80,
        showWidgetSettings: false,
    };

    for (const arg of argv) {
        if (arg === '--light')
            options.theme = 'light';
        else if (arg === '--dark')
            options.theme = 'dark';
        else if (arg.startsWith('--theme='))
            options.theme = arg.slice('--theme='.length) === 'light' ? 'light' : 'dark';
        else if (arg.startsWith('--opacity='))
            options.opacity = Number.parseInt(arg.slice('--opacity='.length), 10) || 88;
        else if (arg.startsWith('--width='))
            options.width = Number.parseInt(arg.slice('--width='.length), 10) || 380;
        else if (arg === '--ring')
            options.displayMode = 'ring';
        else if (arg === '--bar')
            options.displayMode = 'bar';
        else if (arg.startsWith('--add-widget='))
            options.addWidget = arg.slice('--add-widget='.length);
        else if (arg.startsWith('--widget-x='))
            options.widgetX = Number.parseInt(arg.slice('--widget-x='.length), 10) || 80;
        else if (arg.startsWith('--widget-y='))
            options.widgetY = Number.parseInt(arg.slice('--widget-y='.length), 10) || 80;
        else if (arg === '--widget-settings')
            options.showWidgetSettings = true;
    }

    return options;
}

function autoWidth(display, preferredWidth) {
    if (!display || !Number.isFinite(preferredWidth))
        return 380;

    const monitors = display.get_monitors();
    if (!monitors || monitors.get_n_items() === 0)
        return preferredWidth;

    const monitor = monitors.get_item(0);
    const geometry = monitor.get_geometry();
    const maxWidth = geometry.width - 24;
    let width = preferredWidth;

    if (geometry.width <= 1366)
        width = 320;
    else if (geometry.width <= 1920)
        width = 360;
    else if (geometry.width <= 2560)
        width = 400;
    else
        width = 460;

    return Math.max(300, Math.min(width, maxWidth));
}

function loadStylesheet() {
    const path = GLib.build_filenamev([appDirectory(), 'style.css']);
    const provider = new Gtk.CssProvider();
    try {
        provider.load_from_path(path);
    } catch (e) {
        console.error(`[macos-stats] 无法加载样式 ${path}: ${e.message}`);
        return;
    }

    // 用高于桌面主题的优先级，避免自定义主题（如 WhiteSur）的
    // button 规则把卡片里的按钮重新刷成白色。
    Gtk.StyleContext.add_provider_for_display(
        Gdk.Display.get_default(), provider,
        Gtk.STYLE_PROVIDER_PRIORITY_USER + 1);
}

const argv = typeof ARGV !== 'undefined' ? ARGV : [];
const options = parseOptions(argv);

if (argv.includes('--help') || argv.includes('-h')) {
    print('用法: 系统监视器 [--light|--dark] [--ring|--bar] [--opacity=30-100] [--width=320-560] [--show|--hidden]');
    print('  --light        浅色主题');
    print('  --dark         深色主题（默认）');
    print('  --ring         圆环显示方式');
    print('  --bar          条形显示方式（默认）');
    print('  --opacity=88   卡片不透明度 30-100');
    print('  --width=380    窗口宽度');
    print('  --show         启动后直接显示窗口');
    print('  --hidden       只驻留系统托盘，不弹出窗口（默认）');
    print('  --add-widget=T  添加桌面小组件: featured/date/month/combo/agenda/countdown');
    print('  --widget-x=N    新组件横坐标（配合 --add-widget）');
    print('  --widget-y=N    新组件纵坐标（配合 --add-widget）');
    print('  --widget-settings  打开桌面小组件设置');
    System.exit(0);
} else {
    const app = new Gtk.Application({
        application_id: APP_ID,
        flags: Gio.ApplicationFlags.DEFAULT_FLAGS,
    });

    let window = null;
    let tray = null;
    let widgetService = null;
    let widgetDbus = null;
    let started = false;
    let startupHold = false;

    // 隐藏启动时还没有窗口，GtkApplication 会因为 use_count 归零而直接退出，
    // 所以先 hold 住；等第一次真正创建窗口时再 release。
    if (options.startHidden) {
        app.hold();
        startupHold = true;
    }

    function ensureWindow() {
        if (window)
            return window;

        window = new StatsWindow({
            application: app,
            options,
            onCloseRequest: () => {
                // 托盘在跑就把窗口藏起来，让应用继续在后台驻留
                if (options.closeToTray && tray?.registered) {
                    window.hide();
                    return true;
                }
                return false;
            },
        });

        if (startupHold) {
            startupHold = false;
            app.release();
        }

        const display = Gdk.Display.get_default();
        const [savedWidth] = window.get_default_size();
        if (savedWidth < 0) {
            // 首次启动（GTK 没有记住上次大小）时，按屏幕宽度给一个合理默认值。
            const width = autoWidth(display, options.width ?? 380);
            window.set_default_size(width, -1);
        }

        return window;
    }

    function ensureWidgetService() {
        if (widgetService)
            return widgetService;

        widgetService = new WidgetService({
            application: app,
            theme: options.theme,
        });
        widgetService.start();
        widgetDbus = new WidgetAppDbus(widgetService);
        widgetDbus.start();
        return widgetService;
    }

    function showWindow() {
        const win = ensureWindow();
        win.present();
    }

    function hideWindow() {
        window?.hide();
    }

    function toggleWindow() {
        if (window?.get_visible())
            hideWindow();
        else
            showWindow();
    }

    function quitApp() {
        tray?.destroy();
        tray = null;
        widgetDbus?.stop();
        widgetDbus = null;
        widgetService?.shutdown();
        widgetService = null;

        if (window) {
            const win = window;
            window = null;
            win.destroy();
        }

        app.quit();
    }

    function toggleDisplayMode() {
        const current = window ? window.displayMode : options.displayMode;
        const next = current === 'ring' ? 'bar' : 'ring';
        options.displayMode = next;
        saveConfig({displayMode: next});
        window?.setDisplayMode(next);
    }

    function toggleTheme() {
        const current = window ? window.theme : options.theme;
        const next = current === 'dark' ? 'light' : 'dark';
        options.theme = next;
        saveConfig({theme: next});
        window?.setTheme(next);
    }

    function ensureTray() {
        if (tray)
            return;

        tray = new TrayIcon({
            id: 'macos-stats',
            title: '系统监视器',
            iconName: 'macos-stats',
            iconPath: GLib.build_filenamev([appDirectory(), 'icon.svg']),
            menuItems: [
                {id: 1, label: '显示 / 隐藏监视器', action: toggleWindow},
                {id: 2, label: '切换条形 / 圆环', action: toggleDisplayMode},
                {id: 3, label: '切换深色 / 浅色', action: toggleTheme},
                {id: 4, type: 'separator'},
                {id: 5, label: '桌面小组件设置…', action: () => ensureWidgetService().showSettings()},
                {id: 6, label: '退出', action: quitApp},
            ],
            onActivate: toggleWindow,
        });
        tray.start();
    }

    app.connect('activate', () => {
        if (!started) {
            started = true;
            loadStylesheet();
            ensureWidgetService();
            ensureTray();

            if (options.addWidget) {
                const type = options.addWidget;
                const x = options.widgetX;
                const y = options.widgetY;
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    widgetService?.addWidget(type, x, y);
                    return GLib.SOURCE_REMOVE;
                });
            }
            if (options.showWidgetSettings) {
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    widgetService?.showSettings();
                    return GLib.SOURCE_REMOVE;
                });
            }

            if (options.startHidden) {
                // 托盘宿主没出现（例如没装 AppIndicator 扩展）时，
                // 别让应用变成看不见的幽灵，直接显示窗口。
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, TRAY_FALLBACK_MS, () => {
                    if (!tray?.registered && !window) {
                        console.warn('[macos-stats] 托盘不可用，改为直接显示窗口');
                        showWindow();
                    }
                    return GLib.SOURCE_REMOVE;
                });
            } else {
                showWindow();
            }
            return;
        }

        // 第二次启动（应用菜单 / 命令行再次唤起）：把已有窗口叫出来
        showWindow();
    });

    app.connect('shutdown', () => {
        tray?.destroy();
        tray = null;
        widgetDbus?.stop();
        widgetDbus = null;
        widgetService?.shutdown();
        widgetService = null;
        window = null;
    });

    app.run(['macos-stats']);
}
