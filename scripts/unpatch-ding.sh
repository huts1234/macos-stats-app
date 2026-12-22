#!/usr/bin/env bash
# 移除 Ding 兼容扩展，恢复系统 Ding。

set -euo pipefail

APP_TARGET="${HOME}/.local/share/macos-stats/ding"
MARKER="${APP_TARGET}/.macos-stats-patched"
WRAPPER_UUID="macos-stats-ding@huts"
WRAPPER_DIR="${HOME}/.local/share/gnome-shell/extensions/${WRAPPER_UUID}"

if [[ ! -f "${MARKER}" && ! -d "${WRAPPER_DIR}" ]]; then
    echo "没有由本项目创建的 Ding 兼容扩展，无需恢复。"
    exit 0
fi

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
enabled = [item for item in enabled if item != 'macos-stats-ding@huts']
if 'ding@rastersoft.com' not in enabled:
    enabled.append('ding@rastersoft.com')
disabled = [item for item in disabled if item != 'ding@rastersoft.com']
write('enabled-extensions', enabled)
write('disabled-extensions', disabled)
PY

rm -rf "${WRAPPER_DIR}"
rm -rf "${APP_TARGET}"
echo "已移除 Ding 兼容扩展，重新登录后恢复系统 Ding。"
