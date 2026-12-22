#!/usr/bin/env bash
# macOS 系统监控小组件 —— 应用安装脚本
#
# 用法:
#   ./install-app.sh              安装为普通应用程序（含右侧定位辅助扩展）
#   ./install-app.sh --uninstall  卸载
#   ./install-app.sh --no-helper  不安装右侧定位辅助扩展
#
# 安装后:
#   - 应用菜单里搜索「系统监视器」即可启动
#   - 命令行可直接运行 macos-stats
#   - 注销重新登录后自动启动并贴在屏幕右侧

set -euo pipefail

APP_NAME="macos-stats"
APP_DIR="${HOME}/.local/share/${APP_NAME}"
BIN_DIR="${HOME}/.local/bin"
DESKTOP_DIR="${HOME}/.local/share/applications"
ICON_DIR="${HOME}/.local/share/icons/hicolor/scalable/apps"
AUTOSTART_DIR="${HOME}/.config/autostart"
EXT_DIR="${HOME}/.local/share/gnome-shell/extensions"
EXT_UUID="macos-stats-pos@huts"

# 桌面入口必须和 GTK 的 application_id 一致，GNOME 才能把窗口和菜单项对应起来
APP_ID="io.github.huts.MacosStats"
DESKTOP_FILE="${DESKTOP_DIR}/${APP_ID}.desktop"

WITH_HELPER=1
for arg in "$@"; do
    case "$arg" in
        --uninstall|--no-helper) ;;
        *) echo "未知参数: $arg" >&2; exit 1 ;;
    esac
    [[ "$arg" == "--no-helper" ]] && WITH_HELPER=0
done

SOURCE_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"

uninstall() {
    echo "卸载 macOS 系统监控小组件..."

    # 停止运行中的实例（应用由桌面会话启动，没有 systemd 服务）
    pkill -f "gjs -m main.js" 2>/dev/null || true

    rm -rf "${APP_DIR}"
    rm -f "${BIN_DIR}/${APP_NAME}"
    rm -f "${DESKTOP_DIR}/${APP_NAME}.desktop"
    rm -f "${DESKTOP_FILE}"
    rm -f "${ICON_DIR}/${APP_NAME}.svg"
    rm -f "${AUTOSTART_DIR}/${APP_NAME}.desktop"
    rm -rf "${EXT_DIR}/${EXT_UUID}"
    if [[ -x "${SOURCE_DIR}/scripts/unpatch-ding.sh" ]]; then
        "${SOURCE_DIR}/scripts/unpatch-ding.sh" || true
    fi

    # 刷新桌面数据库
    command -v update-desktop-database >/dev/null 2>&1 && \
        update-desktop-database "${DESKTOP_DIR}" 2>/dev/null || true
    command -v gtk-update-icon-cache >/dev/null 2>&1 && \
        gtk-update-icon-cache "${HOME}/.local/share/icons/hicolor" 2>/dev/null || true

    echo "已卸载。"
}

install() {
    echo "安装 macOS 系统监控小组件..."

    # 1. 复制应用文件
    mkdir -p "${APP_DIR}"
    cp -r "${SOURCE_DIR}/main.js" \
          "${SOURCE_DIR}/run.sh" \
          "${SOURCE_DIR}/style.css" \
          "${SOURCE_DIR}/icon.svg" \
          "${SOURCE_DIR}/lib" \
          "${SOURCE_DIR}/ui" \
          "${SOURCE_DIR}/tests" \
          "${SOURCE_DIR}/data" \
          "${APP_DIR}/"
    chmod +x "${APP_DIR}/run.sh"

    # 2. 命令行入口
    mkdir -p "${BIN_DIR}"
    cat > "${BIN_DIR}/${APP_NAME}" <<EOF
#!/usr/bin/env bash
exec "${APP_DIR}/run.sh" "\$@"
EOF
    chmod +x "${BIN_DIR}/${APP_NAME}"

    # 3. 应用菜单图标
    mkdir -p "${ICON_DIR}"
    cp "${APP_DIR}/icon.svg" "${ICON_DIR}/${APP_NAME}.svg"

    # 4. 桌面入口（应用菜单）
    mkdir -p "${DESKTOP_DIR}"
    # 旧版本用的是 macos-stats.desktop，顺手清掉避免出现两个菜单项
    rm -f "${DESKTOP_DIR}/${APP_NAME}.desktop"
    cat > "${DESKTOP_FILE}" <<EOF
[Desktop Entry]
Type=Application
Name=系统监视器
GenericName=系统监视器
Comment=macOS 风格桌面小组件：系统监控、日历、临近日程与倒数日
Exec=${BIN_DIR}/${APP_NAME}
Icon=${APP_NAME}
Terminal=false
Categories=System;Monitor;
Keywords=macos;stats;cpu;memory;network;gpu;disk;calendar;widget;监控;系统;监视器;日历;小组件;
StartupNotify=false
StartupWMClass=${APP_ID}
EOF
    chmod 644 "${DESKTOP_FILE}"

    # 5. 开机自启动（登录后只驻留托盘，不弹出窗口）
    mkdir -p "${AUTOSTART_DIR}"
    cat > "${AUTOSTART_DIR}/${APP_NAME}.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=系统监视器
Comment=macOS 风格桌面系统监控
Exec=${BIN_DIR}/${APP_NAME} --hidden
Icon=${APP_NAME}
Terminal=false
StartupNotify=false
X-GNOME-Autostart-enabled=true
X-GNOME-Autostart-Delay=5
EOF
    chmod 644 "${AUTOSTART_DIR}/${APP_NAME}.desktop"

    # 6. 右侧定位辅助扩展（Wayland 下应用无法自行定位，需要它代劳）
    if [[ "${WITH_HELPER}" -eq 1 ]]; then
        mkdir -p "${EXT_DIR}/${EXT_UUID}"
        cp "${SOURCE_DIR}/gnome-extension/metadata.json" \
           "${SOURCE_DIR}/gnome-extension/extension.js" \
           "${EXT_DIR}/${EXT_UUID}/"

        # 写入启用列表，下次登录自动生效
        enabled=$(gsettings get org.gnome.shell enabled-extensions 2>/dev/null || echo "@as []")
        if ! grep -qF "'${EXT_UUID}'" <<<"${enabled}"; then
            if [[ "${enabled}" == "@as []" || "${enabled}" == "[]" ]]; then
                gsettings set org.gnome.shell enabled-extensions "['${EXT_UUID}']"
            else
                gsettings set org.gnome.shell enabled-extensions "${enabled%]}, '${EXT_UUID}']"
            fi
        fi
    fi

    # 6.1 Ding 桌面右键菜单补丁（用户目录副本，不修改系统文件）
    if [[ "${WITH_HELPER}" -eq 1 && -x "${SOURCE_DIR}/scripts/patch-ding.sh" ]]; then
        if ! "${SOURCE_DIR}/scripts/patch-ding.sh"; then
            echo "警告：Ding 右键补丁未应用，桌面空白处暂时不会显示“添加桌面小组件”。" >&2
        fi
    fi

    # 7. 刷新桌面数据库和图标缓存
    command -v update-desktop-database >/dev/null 2>&1 && \
        update-desktop-database "${DESKTOP_DIR}" 2>/dev/null || true
    command -v gtk-update-icon-cache >/dev/null 2>&1 && \
        gtk-update-icon-cache "${HOME}/.local/share/icons/hicolor" 2>/dev/null || true

    echo ""
    echo "安装完成！"
    echo ""
    echo "  应用目录：${APP_DIR}"
    echo "  命令入口：${BIN_DIR}/${APP_NAME}"
    echo "  应用菜单：搜索「系统监视器」"
    echo "  自启动：  ${AUTOSTART_DIR}/${APP_NAME}.desktop"
    if [[ "${WITH_HELPER}" -eq 1 ]]; then
        echo "  窗口辅助：${EXT_DIR}/${EXT_UUID}"
        echo "            （贴右 · 所有工作区 · 不进 dock · 桌面组件管理）"
        echo "桌面右键：添加桌面小组件 / 桌面小组件设置"
        echo ""
        echo "注意：GNOME 在 Wayland 下不能热重载扩展。"
        echo "      请注销并重新登录一次，扩展和 Ding 右键菜单才会生效。"
    fi
    echo ""
    echo "立即启动：macos-stats"
    echo "停止运行：右键托盘图标 → 退出"
}

if [[ "${1:-}" == "--uninstall" ]]; then
    uninstall
else
    install
fi
