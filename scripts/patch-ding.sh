#!/usr/bin/env bash
# 在用户目录创建 Ding 的补丁副本，只增加“添加桌面小组件”右键菜单。
# 不修改 /usr/share 中的系统文件；卸载本项目时由 unpatch-ding.sh 删除副本。

set -euo pipefail

UUID="ding@rastersoft.com"
SOURCE=""
TARGET="${HOME}/.local/share/gnome-shell/extensions/${UUID}"
MARKER="${TARGET}/.macos-stats-patched"
BIN_PATH="${HOME}/.local/bin/macos-stats"

for candidate in \
    "/usr/share/gnome-shell/extensions/${UUID}" \
    "/usr/local/share/gnome-shell/extensions/${UUID}"; do
    if [[ -f "${candidate}/app/desktopManager.js" ]]; then
        SOURCE="${candidate}"
        break
    fi
done

if [[ -z "${SOURCE}" ]]; then
    echo "未找到 Ding 桌面图标扩展，跳过桌面右键补丁。"
    exit 0
fi

if [[ -e "${TARGET}" && ! -f "${MARKER}" ]]; then
    echo "用户目录已存在未标记的 Ding 副本：${TARGET}" >&2
    echo "为避免覆盖你的修改，已跳过桌面右键补丁。" >&2
    exit 2
fi

rm -rf "${TARGET}"
mkdir -p "${TARGET}"
cp -a "${SOURCE}/." "${TARGET}/"

python3 - "${TARGET}/app/desktopManager.js" "${BIN_PATH}" <<'PY'
import pathlib
import sys

path = pathlib.Path(sys.argv[1])
bin_path = sys.argv[2]
text = path.read_text(encoding='utf-8')

if '添加桌面小组件' in text:
    raise SystemExit('Ding 副本已经包含小组件菜单，未重复 patch。')

needle = '        this._menu.show_all();'
if text.count(needle) != 1:
    raise SystemExit('无法定位 Ding 桌面菜单插入点，未修改文件。')

insert = r'''        const widgetMenuItem = new Gtk.MenuItem({label: '添加桌面小组件'});
        const widgetSubMenu = new Gtk.Menu();
        widgetMenuItem.set_submenu(widgetSubMenu);
        const widgetTypes = [
            ['featured', '精选台历'],
            ['date', '日期'],
            ['month', '月历'],
            ['combo', '组合日历'],
            ['agenda', '临近日程'],
            ['countdown', '倒数日'],
        ];
        for (const [widgetType, widgetLabel] of widgetTypes) {
            const widgetItem = new Gtk.MenuItem({label: widgetLabel});
            widgetItem.connect('activate', () => {
                const x = Math.floor(this._clickX ?? 80);
                const y = Math.floor(this._clickY ?? 80);
                try {
                    Gio.DBus.session.call_sync(
                        'io.github.huts.MacosStats',
                        '/io/github/huts/MacosStats/Widgets',
                        'io.github.huts.MacosStats.Widgets',
                        'AddWidget',
                        new GLib.Variant('(sii)', [widgetType, x, y]),
                        null,
                        Gio.DBusCallFlags.NONE,
                        1200,
                        null);
                } catch (error) {
                    Gio.Subprocess.new(
                        ['@BIN_PATH@', `--add-widget=${widgetType}`,
                            `--widget-x=${x}`, `--widget-y=${y}`],
                        Gio.SubprocessFlags.NONE);
                }
            });
            widgetSubMenu.append(widgetItem);
        }
        this._menu.append(widgetMenuItem);

        const widgetSettingsItem = new Gtk.MenuItem({label: '桌面小组件设置…'});
        widgetSettingsItem.connect('activate', () => {
            try {
                Gio.DBus.session.call_sync(
                    'io.github.huts.MacosStats',
                    '/io/github/huts/MacosStats/Widgets',
                    'io.github.huts.MacosStats.Widgets',
                    'ShowSettings',
                    null,
                    null,
                    Gio.DBusCallFlags.NONE,
                    1200,
                    null);
            } catch (error) {
                Gio.Subprocess.new(
                    ['@BIN_PATH@', '--widget-settings'],
                    Gio.SubprocessFlags.NONE);
            }
        });
        this._menu.append(widgetSettingsItem);

        this._menu.show_all();'''

insert = insert.replace('@BIN_PATH@', bin_path.replace("'", "\\'"))
text = text.replace(needle, insert, 1)
path.write_text(text, encoding='utf-8')
PY

touch "${MARKER}"
echo "已创建 Ding 右键补丁副本：${TARGET}"
echo "请注销并重新登录，使桌面右键菜单生效。"
