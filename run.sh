#!/usr/bin/env bash
# 启动 macOS 风格系统监控小组件（独立 GTK4 应用）
set -euo pipefail

cd "$(dirname "$(readlink -f "$0")")"
exec gjs -m main.js "$@"
