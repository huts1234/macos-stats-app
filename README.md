# 系统监视器

macOS 风格的 Linux 桌面系统监控与日历小组件。**独立 GTK4 应用程序**，不依赖 GNOME Shell 扩展也能运行。

实时显示：CPU 总占用与每核心负载、内存与交换空间、网络速率与流量、GPU 利用率与显存、磁盘分区占用，并自动识别外接硬盘。额外提供精选台历、日期、月历、组合日历、临近日程和倒数日六类桌面小组件。

![系统监视器截图](docs/screenshot.png)

## 安装

依赖：`gjs`、GTK4、GLib/GIO；Ding 右键补丁额外需要 `python3`。

```bash
cd macos-stats-app
./install-app.sh
```

安装内容：

| 位置 | 内容 |
|------|------|
| `~/.local/share/macos-stats/` | 应用本体 |
| `~/.local/bin/macos-stats` | 命令行入口 |
| `~/.local/share/applications/io.github.huts.MacosStats.desktop` | 应用菜单入口 |
| `~/.local/share/icons/hicolor/scalable/apps/macos-stats.svg` | 应用图标 |
| `~/.config/autostart/macos-stats.desktop` | 开机自启动 |
| `~/.local/share/gnome-shell/extensions/macos-stats-pos@huts/` | 窗口辅助扩展（贴右 / 所有工作区 / 不进 dock / 桌面组件管理） |
| `~/.local/share/gnome-shell/extensions/macos-stats-ding@huts/` | Ding 兼容扩展（继承系统 Ding，增加桌面右键小组件菜单） |
| `~/.local/share/macos-stats/ding/` | 带小组件菜单的 Ding 应用副本 |

只装应用、不装备定位扩展：

```bash
./install-app.sh --no-helper
```

> 安装桌面组件功能后，请注销并重新登录一次。GNOME Shell 不能热重载扩展，Ding 的右键补丁也需要重新登录后才会加载。

卸载：

```bash
./install-app.sh --uninstall
```

## 启动与托盘

```bash
macos-stats                    # 只驻留系统托盘，不弹窗口（默认）
macos-stats --show             # 启动后直接打开窗口
macos-stats --hidden           # 强制只驻留系统托盘
macos-stats --light            # 浅色主题
macos-stats --ring             # 圆环显示方式
macos-stats --bar              # 条形显示方式
macos-stats --opacity=70       # 卡片不透明度 30-100
macos-stats --width=440        # 窗口宽度
macos-stats --widget-settings  # 打开桌面小组件设置
macos-stats --add-widget=date --widget-x=100 --widget-y=100
```

应用菜单里按 `Super` 搜索「系统监视器」也可以启动。

**开机自启动**由 `~/.config/autostart/macos-stats.desktop` 完成，登录后**只驻留托盘、不弹出窗口**，托盘图标常驻，也不占用 dock。

如果希望登录后直接显示窗口：把自启动项 `Exec` 末尾的 `--hidden` 去掉。平时想立即打开窗口可以运行 `macos-stats --show`。

托盘图标的行为：

- 左键单击：显示 / 隐藏监视器窗口
- 右键菜单：显示/隐藏、切换条形/圆环、切换深浅主题、退出
- 点窗口的关闭按钮（或 Alt+F4）：窗口隐藏到托盘，应用继续在后台运行
- 只有托盘菜单里的「退出」才真正结束进程

托盘使用 freedesktop 的 StatusNotifierItem 协议，由桌面环境的 AppIndicator 宿主显示。GNOME 需要 `appindicatorsupport@rgcjonas.gmail.com` 扩展（Fedora / Ubuntu 通常预装并启用）。

## 窗口位置：默认紧贴屏幕右侧

Wayland 协议**禁止应用自行设置窗口位置**（GTK4 也因此没有 `move()` API）。所以贴右由配套的极简扩展 `macos-stats-pos@huts` 代劳：窗口一被创建就移到当前显示器工作区的右侧。

这个扩展同时负责另外两件只有窗口管理器才能做的事：

- **在每个工作区都显示**：窗口被设为 sticky（`win.stick()`）
- **不出现在 dock / 任务栏**：窗口被加入「隐藏于窗口列表」（`win.hide_from_window_list()`）

- 扩展没有任何界面，只做这三件事
- 不装扩展应用照样运行，只是位置回到默认、dock 里能看到、只在当前工作区
- 你可以随时拖动窗口，扩展不会再次干预
- 距右边/顶部的像素数可在配置文件里调

> **注意**：GNOME 在 Wayland 下不能热重载扩展。安装后请**注销并重新登录**一次，扩展才会生效。

## 两种显示方式

标题栏的「环形 / 条形」按钮实时切换：

- **条形**：CPU/内存/网络的折线图 + 进度条 + 核心负载网格
- **圆环**：CPU、内存、交换、GPU 利用率、显存、存储各自一个圆形进度环，百分比在环中心
- **网络**：两种模式都始终使用双线动态折线图展示实时下载/上传速率（自动缩放纵轴、最近 60 秒滚动）

切换只改可见性，数据每 1 秒照常刷新，所以圆环是实时跳动的。两种方式都不删信息——核心负载网格、分区明细、GPU 温度功耗、IP、SSID、信号强度、累计流量全部照常显示。

## 桌面小组件

安装辅助扩展和 Ding 兼容扩展后，在**桌面空白处右键**。Ubuntu 会阻止用户副本直接覆盖系统 Ding，因此本项目使用独立 UUID 的兼容扩展继承系统 Ding，并启动带右键菜单的应用副本，不修改 `/usr/share`：

```text
添加桌面小组件
├─ 精选台历
├─ 日期
├─ 月历
├─ 组合日历
├─ 临近日程
└─ 倒数日
```

- 组件会出现在右键位置，并自动放在桌面层、固定到所有工作区、隐藏 dock／任务栏图标。
- 按住组件拖动，松开后按网格吸附；位置、大小和设置会持久保存。
- 组件之间禁止最终重叠：添加时自动寻找空位，拖动过程中可自由移动，松开时若重叠会显示红色提示并回到最近合法位置，调整大小时也会检查。
- 拖动时显示抓取光标、蓝色高亮边框和“拖动中 · 松开吸附”提示，吸附后短暂显示“已吸附到网格”。
- 六类组件统一采用系统监视器的半透明卡片、彩色状态点、圆角、字体和阴影样式。
- 右键组件可打开“组件设置”、更换图片、复制或删除。
- 托盘右键菜单中的“桌面小组件设置…”可管理全局图片、ICS 日历和手动日程。
- 未安装辅助扩展时组件仍可显示，但 Wayland 下无法自行拖动。

### 图片更新

图片类组件支持三种来源：

1. **单张本地图片**：默认模式，使用你选择的图片。
2. **本地文件夹轮换**：按每天或每小时随机／顺序更换。
3. **Unsplash 随机图片**：可填写 Access Key 和搜索关键词；无 Key、断网或下载失败时自动回退到本地图片／文件夹。

所有图片类组件默认跟随全局图片设置，也可以在单个组件中覆盖。

### 农历、节假日与日程

- 农历使用系统 ICU 的中国历法，无需联网。
- 内置 2025—2027 年中国法定节假日和调休数据。
- 临近日程支持导入一个或多个 `.ics` 文件，并监听文件变化自动刷新。
- 支持手动添加、编辑和删除日程；ICS 重复规则支持 `DAILY`、`WEEKLY`、`MONTHLY`、`YEARLY`。
- 倒数日可自定义目标名称、日期和时间。

## 配置文件

`~/.config/macos-stats/config.json`，切换主题和显示方式时自动写入：

```json
{
  "theme": "dark",              // dark / light
  "opacity": 88,                // 30-100
  "width": 0,                   // 0 = 按屏幕自动适配
  "displayMode": "bar",         // bar / ring
  "pinRight": true,             // 启动时贴右（需要定位扩展）
  "edgeMargin": 12,             // 距屏幕右侧/顶部的像素
  "stickToAllWorkspaces": true, // 在每个工作区都显示（需要定位扩展）
  "hideFromDock": true,         // 不出现在 dock / 任务栏（需要定位扩展）
  "closeToTray": true,          // 点关闭时隐藏到托盘而不是退出
  "startHidden": true           // true = 每次启动都只驻留托盘（--show 可强制显示）
}
```

桌面组件单独保存在 `~/.config/macos-stats/widgets.json`：

```json
{
  "version": 1,
  "gridSize": 20,
  "theme": "dark",
  "icsSources": [],
  "image": {
    "mode": "single",
    "localPath": "",
    "folderPath": "",
    "order": "random",
    "interval": "daily",
    "unsplashAccessKey": "",
    "unsplashQuery": "nature,landscape"
  },
  "widgets": []
}
```

每个组件记录 `id`、`type`、位置、大小、主题和类型专属设置。手动日程保存在 `~/.config/macos-stats/events.json`，Unsplash 图片缓存位于 `~/.cache/macos-stats/widget-images/`。

## 数据来源

| 指标 | 来源 | 刷新 |
|------|------|------|
| CPU 总占用 / 每核心 | `/proc/stat` 差分 | 1 秒 |
| 内存 / 交换 | `/proc/meminfo` | 1 秒 |
| 下载/上传速率、总量 | `/proc/net/dev` 差分 | 1 秒 |
| IP 地址、接口状态 | `ip -brief addr` | 10 秒 |
| WiFi SSID、信号强度 | `iw dev <接口> link` | 5 秒 |
| NVIDIA GPU | `nvidia-smi`（异步） | 2 秒 |
| AMD GPU | `/sys/class/drm/card*/device` | 1 秒 |
| 磁盘容量 | GIO `query_filesystem_info`（异步） | 3 秒 |
| 挂载 / 外接磁盘 | `/proc/mounts` + sysfs | 3 秒 |
| 农历 / 月历 | ICU `zh-CN-u-ca-chinese` | 跨天 / 跨月 |
| 法定节假日 | 内置 2025—2027 数据 | 跨天 |
| 临近日程 | 本地 ICS + `events.json` | 1 分钟 / 文件变化 |
| 组件图片 | 本地图片、文件夹、Unsplash | 每天 / 每小时 / 手动 |

外接磁盘通过 sysfs 判断：设备路径含 `/usb`、`/thunderbolt`，或父块设备 `removable=1`。

自动过滤虚拟网卡（`lo`、`docker*`、`br-*`、`veth*`、`tun*` 等），优先选 UP 的 WiFi，其次 UP 的以太网。

## 窗口操作

- 拖动边缘调整大小（最小 300×200）
- 高度超出屏幕可用区域时自动限制窗口高度，内容在窗口内滚动
- 按住内容拖动移动窗口
- 标题栏按钮：环形/条形切换、深浅主题切换、关闭
- 关闭按钮 / Alt+F4 = 隐藏到托盘，不退出
- 真正退出：托盘右键菜单「退出」
- GNOME 会记住你调整后的位置和大小

## 故障排查

查看日志：

```bash
journalctl --user -b -o cat | grep -iE "macos|gjs"
```

常见情况：

- **托盘没有图标**：确认 AppIndicator 扩展已启用（`gnome-extensions info appindicatorsupport@rgcjonas.gmail.com` 应为 `ACTIVE`）。没有托盘宿主时，应用会在 3 秒后自动把窗口显示出来，避免变成看不见的进程
- **窗口没有贴右 / dock 里还能看到 / 只在一个工作区**：确认 `gnome-extensions info macos-stats-pos@huts` 为 `ACTIVE`，然后注销重登
- **AMD 核显显存偏小/偏大**：APU 无独立显存，显示的是共享显存（GTT），这是正常的
- **NVIDIA 卡片不显示**：确认 `nvidia-smi` 可用且有权限
- **外接硬盘没出现**：确认已挂载（在「文件」中打开一次），再等几秒
- **桌面右键没有“添加桌面小组件”**：确认已注销并重新登录；检查 `~/.local/share/gnome-shell/extensions/macos-stats-ding@huts/` 和 `~/.local/share/macos-stats/ding/.macos-stats-patched` 是否存在，并确认 `gnome-extensions info macos-stats-ding@huts` 为 `ACTIVE`
- **小组件无法拖动**：确认 `macos-stats-pos@huts` 扩展为 `ACTIVE`；Wayland 下必须由扩展代劳
- **在线图片没有更新**：未配置 Unsplash Key 时会自动回退本地图片，这是预期行为

## 开发测试

采集模块可脱离界面运行：

```bash
gjs -m tests/monitor-test.js
gjs -m tests/calendar-test.js
gjs -m tests/events-test.js
gjs -m tests/images-test.js
```

## 许可

GPL-3.0-or-later
