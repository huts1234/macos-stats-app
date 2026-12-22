#!/usr/bin/env bash
# 删除由 patch-ding.sh 创建的用户级 Ding 副本，恢复系统 Ding。

set -euo pipefail

UUID="ding@rastersoft.com"
TARGET="${HOME}/.local/share/gnome-shell/extensions/${UUID}"
MARKER="${TARGET}/.macos-stats-patched"

if [[ ! -f "${MARKER}" ]]; then
    echo "没有由本项目创建的 Ding 补丁副本，无需恢复。"
    exit 0
fi

rm -rf "${TARGET}"
echo "已删除 Ding 补丁副本，重新登录后恢复系统 Ding：${TARGET}"
