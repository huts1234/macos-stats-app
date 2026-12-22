#!/usr/bin/env bash
# 安装 Ding 兼容扩展：继承系统 Ding，但启动带小组件右键菜单的应用副本。
# 不修改 /usr/share；卸载时由 unpatch-ding.sh 恢复系统 Ding。

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
SOURCE=""
APP_TARGET="${HOME}/.local/share/macos-stats/ding"
MARKER="${APP_TARGET}/.macos-stats-patched"
WRAPPER_UUID="macos-stats-ding@huts"
WRAPPER_DIR="${HOME}/.local/share/gnome-shell/extensions/${WRAPPER_UUID}"
BIN_PATH="${HOME}/.local/bin/macos-stats"

for candidate in \
    "/usr/share/gnome-shell/extensions/ding@rastersoft.com" \
    "/usr/local/share/gnome-shell/extensions/ding@rastersoft.com"; do
    if [[ -f "${candidate}/app/desktopManager.js" ]]; then
        SOURCE="${candidate}"
        break
    fi
done

if [[ -z "${SOURCE}" ]]; then
    echo "未找到 Ding 桌面图标扩展，跳过桌面右键兼容扩展。"
    exit 0
fi

rm -rf "${APP_TARGET}"
mkdir -p "${APP_TARGET}"
cp -a "${SOURCE}/app" "${APP_TARGET}/app"

python3 - "${APP_TARGET}/app/desktopManager.js" "${BIN_PATH}" <<'PY'
import pathlib
import sys

path = pathlib.Path(sys.argv[1])
bin_path = sys.argv[2]
text = path.read_text(encoding='utf-8')

if '添加桌面小组件' in text:
    raise SystemExit('Ding 应用副本已经包含小组件菜单，未重复 patch。')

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

# 删除旧方案创建的同 UUID 用户副本；Ubuntu 会忽略它，留着只会干扰排查。
OLD_USER_DING="${HOME}/.local/share/gnome-shell/extensions/ding@rastersoft.com"
if [[ -f "${OLD_USER_DING}/.macos-stats-patched" ]]; then
    rm -rf "${OLD_USER_DING}"
fi

mkdir -p "${WRAPPER_DIR}"
cp "${SCRIPT_DIR}/ding-wrapper-metadata.json" "${WRAPPER_DIR}/metadata.json"
DING_URI="$(python3 - "${SOURCE}/extension.js" <<'PY'
import pathlib
import sys
print(pathlib.Path(sys.argv[1]).as_uri())
PY
)"
python3 - "${SCRIPT_DIR}/ding-wrapper.js" "${WRAPPER_DIR}/extension.js" "${DING_URI}" <<'PY'
import pathlib
import sys
source = pathlib.Path(sys.argv[1]).read_text(encoding='utf-8')
pathlib.Path(sys.argv[2]).write_text(
    source.replace('@DING_EXTENSION_URI@', sys.argv[3]), encoding='utf-8')
PY

# 禁用系统 Ding，启用兼容扩展。disabled-extensions 对 Ubuntu 会话模式扩展同样有效。
python3 - <<'PY'
import ast
import subprocess


def read(key):
    value = subprocess.check_output(
        ['gsettings', 'get', 'org.gnome.shell', key], text=True).strip()
    if value.startswith('@as '):
        value = value[4:]
    return ast.literal_eval(value) if value else []


def write(key, values):
    unique = list(dict.fromkeys(values))
    text = '[' + ', '.join("'" + item.replace("'", "\\'") + "'" for item in unique) + ']'
    subprocess.run(['gsettings', 'set', 'org.gnome.shell', key, text], check=True)


enabled = read('enabled-extensions')
disabled = read('disabled-extensions')
enabled = [item for item in enabled if item != 'ding@rastersoft.com']
if 'macos-stats-ding@huts' not in enabled:
    enabled.append('macos-stats-ding@huts')
if 'ding@rastersoft.com' not in disabled:
    disabled.append('ding@rastersoft.com')
disabled = [item for item in disabled if item != 'macos-stats-ding@huts']
write('enabled-extensions', enabled)
write('disabled-extensions', disabled)
PY

echo "已安装 Ding 兼容扩展：${WRAPPER_DIR}"
echo "已创建带小组件菜单的 Ding 应用副本：${APP_TARGET}"
echo "请注销并重新登录，使兼容扩展生效。"
