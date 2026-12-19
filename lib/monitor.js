// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {clamp} from './format.js';

const MOUNT_EXCLUDE_FS = new Set([
    'squashfs', 'tmpfs', 'devtmpfs', 'devpts', 'proc', 'sysfs', 'cgroup',
    'cgroup2', 'securityfs', 'pstore', 'bpf', 'configfs', 'debugfs', 'tracefs',
    'autofs', 'mqueue', 'hugetlbfs', 'fusectl', 'binfmt_misc', 'efivarfs',
    'ramfs', 'overlay', 'nsfs', 'selinuxfs', 'rpc_pipefs',
]);

const MIB = 1024 * 1024;

function readText(path) {
    try {
        const [ok, contents] = GLib.file_get_contents(path);
        if (!ok)
            return null;
        return new TextDecoder('utf-8').decode(contents);
    } catch (e) {
        return null;
    }
}

function readInt(path) {
    const text = readText(path);
    if (text === null)
        return null;
    const value = Number.parseInt(text.trim(), 10);
    return Number.isFinite(value) ? value : null;
}

function unescapeMount(value) {
    return value.replace(/\\([0-7]{3})/g, (_match, octal) =>
        String.fromCharCode(Number.parseInt(octal, 8)));
}

function parseCpuCounters(line) {
    const fields = line.trim().split(/\s+/).slice(1, 9);
    const values = fields.map(field => Number.parseInt(field, 10) || 0);
    while (values.length < 8)
        values.push(0);

    const [user, nice, system, idle, iowait, irq, softirq, steal] = values;
    return {
        total: user + nice + system + idle + iowait + irq + softirq + steal,
        idle: idle + iowait,
    };
}

function cpuUsage(current, previous) {
    if (!current || !previous)
        return 0;

    const total = current.total - previous.total;
    const idle = current.idle - previous.idle;
    if (total <= 0)
        return 0;

    return clamp((1 - idle / total) * 100, 0, 100);
}

/**
 * 解析 /sys/class/block/<dev> 的符号链接，得到完整 sysfs 路径。
 * 用于判断设备是否挂在 USB / Thunderbolt 总线上。
 */
function resolveSymlinks(path) {
    let current = path;

    for (let i = 0; i < 12; i++) {
        let info;
        try {
            info = Gio.File.new_for_path(current).query_info(
                'standard::is-symlink,standard::symlink-target',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        } catch (e) {
            break;
        }

        if (!info.get_is_symlink())
            break;

        let target = info.get_symlink_target();
        if (!target)
            break;

        if (!GLib.path_is_absolute(target))
            target = GLib.build_filenamev([GLib.path_get_dirname(current), target]);

        current = GLib.canonicalize_filename(target, '/');
    }

    return current;
}

function parentDiskName(name) {
    if (/^nvme\d+n\d+p\d+$/.test(name))
        return name.replace(/p\d+$/, '');
    if (/^mmcblk\d+p\d+$/.test(name))
        return name.replace(/p\d+$/, '');
    if (/^md\d+p\d+$/.test(name))
        return name.replace(/p\d+$/, '');

    const match = name.match(/^([a-z]+)\d+$/);
    return match ? match[1] : name;
}

/**
 * 判断一个 /dev/xxx 是否是外接（USB / Thunderbolt / 可移动）设备。
 */
export function isExternalDevice(device) {
    if (!device.startsWith('/dev/'))
        return false;

    const name = device.slice('/dev/'.length);
    if (!name || name.includes('/'))
        return false;

    const classPath = `/sys/class/block/${name}`;
    if (!GLib.file_test(classPath, GLib.FileTest.EXISTS))
        return false;

    const realPath = resolveSymlinks(classPath);
    if (realPath.includes('/usb') || realPath.includes('/thunderbolt'))
        return true;

    const removable = readText(`/sys/class/block/${parentDiskName(name)}/removable`);
    return (removable || '').trim() === '1';
}

function readBlockModel(device) {
    const name = device.slice('/dev/'.length);
    if (!name || name.includes('/'))
        return null;

    const parent = parentDiskName(name);
    const model = readText(`/sys/class/block/${parent}/device/model`);
    if (model && model.trim())
        return model.trim().replace(/\s+/g, ' ');

    const vendor = readText(`/sys/class/block/${parent}/device/vendor`);
    return vendor && vendor.trim() ? vendor.trim() : null;
}

function compareMounts(a, b) {
    const order = new Map([
        ['/', 0],
        ['/home', 1],
        ['/boot', 2],
        ['/boot/efi', 3],
    ]);
    const diff = (order.get(a.mount) ?? 50) - (order.get(b.mount) ?? 50);
    return diff !== 0 ? diff : a.mount.localeCompare(b.mount);
}

function readMounts() {
    const text = readText('/proc/mounts');
    if (!text)
        return [];

    const seen = new Set();
    const mounts = [];

    for (const line of text.split('\n')) {
        const parts = line.split(' ');
        if (parts.length < 4)
            continue;

        const device = unescapeMount(parts[0]);
        const mount = unescapeMount(parts[1]);
        const fstype = parts[2];

        if (!device.startsWith('/dev/'))
            continue;
        if (device.startsWith('/dev/loop'))
            continue;
        if (MOUNT_EXCLUDE_FS.has(fstype))
            continue;
        if (seen.has(mount))
            continue;

        seen.add(mount);
        const external = isExternalDevice(device);
        mounts.push({
            device,
            mount,
            fstype,
            external,
            model: external ? readBlockModel(device) : null,
        });
    }

    return mounts;
}

function uniqueByDevice(entries) {
    // 同一个块设备可能被挂载多次（bind mount、btrfs 子卷），
    // 汇总容量时只算一次，避免总量虚高。
    const seen = new Set();
    const unique = [];

    for (const entry of entries) {
        if (seen.has(entry.device))
            continue;
        seen.add(entry.device);
        unique.push(entry);
    }

    return unique;
}

function buildStorage(entries) {
    const internal = entries.filter(entry => !entry.external).sort(compareMounts);
    const external = entries
        .filter(entry => entry.external)
        .sort((a, b) => a.mount.localeCompare(b.mount));

    const totals = uniqueByDevice(internal);
    const total = totals.reduce((sum, entry) => sum + entry.size, 0);
    const used = totals.reduce((sum, entry) => sum + entry.used, 0);

    return {partitions: internal, external, total, used};
}

/**
 * 系统指标采集器。
 *
 * CPU / 内存 / AMD GPU / 运行时长走同步读取，代价极低；
 * NVIDIA 与磁盘容量走异步查询，避免阻塞 GNOME Shell 主循环。
 */
export class SystemMonitor {
    constructor() {
        this._destroyed = false;
        this._cancellable = new Gio.Cancellable();

        this._prevCpuTotal = null;
        this._prevCores = null;
        this._cpuInfo = this._readCpuInfo();

        this._nvidia = [];
        this._nvidiaSupported = GLib.find_program_in_path('nvidia-smi') !== null;
        this._nvidiaBusy = false;

        this._storage = {partitions: [], external: [], total: 0, used: 0};
        this._storageBusy = false;
        this._storagePending = null;
        this._storageGeneration = 0;

        this._prevNet = null;
        this._primaryInterface = null;
        this._addressBusy = false;
        this._addressPending = null;
        this._wifiBusy = false;
        this._wifiPending = null;
        this._wifiInfo = null;
    }

    _readCpuInfo() {
        const text = readText('/proc/cpuinfo') || '';
        const match = text.match(/^model name\s*:\s*(.+)$/m);
        let model = match ? match[1] : '未知处理器';

        model = model
            .replace(/\((R|TM|C)\)/gi, '')
            .replace(/\s+/g, ' ')
            .trim();

        const count = (text.match(/^processor\s*:/gm) || []).length || 1;
        return {model, count};
    }

    getCpuInfo() {
        return this._cpuInfo;
    }

    getHostname() {
        let name = (readText('/etc/hostname') || '').trim();
        if (!name)
            name = (readText('/proc/sys/kernel/hostname') || '').trim();

        if (!name || name === 'localhost' || name.startsWith('localhost.'))
            name = GLib.get_user_name();

        return name || '本机';
    }

    /** 读一次 CPU 计数器作为基线，避免第一次采样出现 100% 的假数据。 */
    prime() {
        this.sampleCpu();
    }

    sampleCpu() {
        const text = readText('/proc/stat');
        if (!text) {
            return {
                usage: 0,
                cores: [],
                model: this._cpuInfo.model,
                count: this._cpuInfo.count,
            };
        }

        let total = null;
        const cores = [];

        for (const line of text.split('\n')) {
            if (line.startsWith('cpu '))
                total = parseCpuCounters(line);
            else if (/^cpu\d+\s/.test(line))
                cores.push(parseCpuCounters(line));
        }

        const usage = cpuUsage(total, this._prevCpuTotal);
        const coreUsage = cores.map((core, index) =>
            cpuUsage(core, this._prevCores ? this._prevCores[index] : null));

        this._prevCpuTotal = total;
        this._prevCores = cores;

        return {
            usage,
            cores: coreUsage,
            model: this._cpuInfo.model,
            count: cores.length || this._cpuInfo.count,
        };
    }

    sampleMemory() {
        const text = readText('/proc/meminfo');
        if (!text)
            return {total: 0, used: 0, available: 0, swapTotal: 0, swapUsed: 0};

        const values = {};
        for (const line of text.split('\n')) {
            const separator = line.indexOf(':');
            if (separator < 0)
                continue;

            const key = line.slice(0, separator);
            const kb = Number.parseInt(line.slice(separator + 1).trim(), 10);
            if (Number.isFinite(kb))
                values[key] = kb * 1024;
        }

        const total = values.MemTotal || 0;
        const available = values.MemAvailable ??
            ((values.MemFree || 0) + (values.Buffers || 0) + (values.Cached || 0));
        const swapTotal = values.SwapTotal || 0;
        const swapFree = values.SwapFree || 0;

        return {
            total,
            used: Math.max(0, total - available),
            available,
            swapTotal,
            swapUsed: Math.max(0, swapTotal - swapFree),
        };
    }

    sampleUptime() {
        const text = readText('/proc/uptime');
        if (!text)
            return 0;
        const seconds = Number.parseFloat(text.trim().split(/\s+/)[0]);
        return Number.isFinite(seconds) ? seconds : 0;
    }

    /**
     * 判断接口名是否是物理网卡（排除回环、Docker 网桥、虚拟设备等）。
     */
    _isPhysicalInterface(name) {
        if (name === 'lo')
            return false;
        const virtualPrefixes = [
            'docker', 'br-', 'veth', 'virbr', 'tun', 'tap', 'wg',
            'tailscale', 'zt', 'flannel', 'cni', 'kube', 'vxlan', 'gre',
            'sit', 'ip6tnl', 'erspan', 'ifb', 'teql', 'dummy', 'bond',
        ];
        return !virtualPrefixes.some(prefix => name.startsWith(prefix));
    }

    /**
     * 读取 /proc/net/wireless 获取 WiFi 信号强度（旧内核）。
     * 返回 {quality, signal} 或 null。
     */
    _readWifiQualitySysfs(interfaceName) {
        const text = readText('/proc/net/wireless');
        if (!text)
            return null;

        for (const line of text.split('\n')) {
            if (!line.includes(`${interfaceName}:`))
                continue;

            const fields = line.split(/\s+/).filter(Boolean);
            const quality = Number.parseInt(fields[3], 10);
            const level = Number.parseInt(fields[4], 10);
            if (Number.isFinite(quality) && Number.isFinite(level))
                return {quality, signal: level};
            return null;
        }

        return null;
    }

    /**
     * 异步用 iw 命令获取 WiFi 连接信息（SSID、信号强度、频段）。
     * /proc/net/wireless 在新内核上常不可用，iw 是更可靠的来源。
     */
    refreshWifiInfo(interfaceName, callback) {
        if (this._wifiBusy) {
            this._wifiPending = {interfaceName, callback};
            return;
        }

        this._wifiBusy = true;

        let process;
        try {
            process = Gio.Subprocess.new(
                ['iw', 'dev', interfaceName, 'link'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            this._wifiBusy = false;
            callback?.(null);
            return;
        }

        process.communicate_utf8_async(null, this._cancellable, (proc, result) => {
            this._wifiBusy = false;
            if (this._destroyed) {
                callback?.(null);
                return;
            }

            let stdout = '';
            try {
                const [, output] = proc.communicate_utf8_finish(result);
                stdout = output ?? '';
            } catch (e) {
                // 被取消或命令不存在
            }

            callback?.(this._parseIwLink(stdout));

            const pending = this._wifiPending;
            this._wifiPending = null;
            if (pending)
                this.refreshWifiInfo(pending.interfaceName, pending.callback);
        });
    }

    _parseIwLink(text) {
        const ssidMatch = text.match(/SSID:\s*(.+)/);
        const signalMatch = text.match(/signal:\s*(-?\d+)\s*dBm/);
        if (!signalMatch)
            return null;

        const signal = Number.parseInt(signalMatch[1], 10);
        if (!Number.isFinite(signal))
            return null;

        // dBm 转质量百分比：-50dBm≈100%，-100dBm≈0%
        const quality = Math.max(0, Math.min(100, (signal + 100) * 2));

        return {
            ssid: ssidMatch ? ssidMatch[1].trim() : null,
            signal,
            quality,
        };
    }

    /**
     * 异步获取网络接口的 IP 地址（用 ip 命令）。
     * 结果通过 callback 返回：{interface, address} 或 null。
     */
    refreshAddresses(callback) {
        if (this._addressBusy) {
            this._addressPending = callback ?? null;
            return;
        }

        this._addressBusy = true;

        let process;
        try {
            process = Gio.Subprocess.new(
                ['ip', '-brief', 'addr'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            this._addressBusy = false;
            callback?.(null);
            return;
        }

        process.communicate_utf8_async(null, this._cancellable, (proc, result) => {
            this._addressBusy = false;
            if (this._destroyed) {
                callback?.(null);
                return;
            }

            let stdout = '';
            try {
                const [, output] = proc.communicate_utf8_finish(result);
                stdout = output ?? '';
            } catch (e) {
                // 被取消或命令不存在
            }

            const addresses = this._parseIpBrief(stdout);
            callback?.(addresses);

            const pending = this._addressPending;
            this._addressPending = null;
            if (pending)
                this.refreshAddresses(pending);
        });
    }

    _parseIpBrief(text) {
        // 输出示例：
        // lo               UNKNOWN        127.0.0.1/8 ::1/128
        // wlo1             UP             10.7.3.63/16 fe80::.../64
        const map = {};

        for (const line of text.split('\n')) {
            const parts = line.trim().split(/\s+/);
            if (parts.length < 2)
                continue;

            const name = parts[0];
            const state = parts[1];
            const addresses = parts.slice(2).filter(a => !a.startsWith('fe80:'));

            if (addresses.length > 0)
                map[name] = {state, address: addresses[0]};
            else
                map[name] = {state, address: null};
        }

        return map;
    }

    /**
     * 采样网络流量。与上次采样差分得到下载/上传速率。
     * 返回 {interface, type, rxSpeed, txSpeed, rxTotal, txTotal, wifi} 或 null。
     */
    sampleNetwork() {
        const text = readText('/proc/net/dev');
        if (!text)
            return null;

        const interfaces = [];
        let totalRx = 0;
        let totalTx = 0;

        for (const line of text.split('\n')) {
            const colon = line.indexOf(':');
            if (colon < 0)
                continue;

            const name = line.slice(0, colon).trim();
            if (!this._isPhysicalInterface(name))
                continue;

            const fields = line.slice(colon + 1).trim().split(/\s+/);
            const rxBytes = Number.parseInt(fields[0], 10) || 0;
            const txBytes = Number.parseInt(fields[8], 10) || 0;

            interfaces.push({name, rxBytes, txBytes});
            totalRx += rxBytes;
            totalTx += txBytes;
        }

        if (interfaces.length === 0)
            return null;

        // 速率计算
        const now = GLib.get_monotonic_time();
        let rxSpeed = 0;
        let txSpeed = 0;

        if (this._prevNet && this._prevNet.interface === this._primaryInterface) {
            const elapsed = (now - this._prevNet.time) / 1e6;
            if (elapsed > 0.1) {
                rxSpeed = Math.max(0, (totalRx - this._prevNet.rx) / elapsed);
                txSpeed = Math.max(0, (totalTx - this._prevNet.tx) / elapsed);
            }
        }

        // 选择主接口：优先 UP 的 WiFi，其次 UP 的以太网
        let primary = null;
        for (const iface of interfaces) {
            const state = readText(`/sys/class/net/${iface.name}/operstate`);
            if (state && state.trim() === 'up') {
                if (!primary)
                    primary = iface;
                if (/^(wlan|wlp|wlo|wl)/.test(iface.name))
                    primary = iface;
            }
        }
        primary = primary ?? interfaces[0];

        this._primaryInterface = primary.name;
        this._prevNet = {
            time: now,
            interface: primary.name,
            rx: totalRx,
            tx: totalTx,
        };

        const isWifi = /^(wlan|wlp|wlo|wl)/.test(primary.name);
        const wifi = isWifi
            ? this._readWifiQualitySysfs(primary.name) ?? this._wifiInfo
            : null;

        return {
            interface: primary.name,
            type: isWifi ? 'WiFi' : '以太网',
            rxSpeed,
            txSpeed,
            rxTotal: primary.rxBytes,
            txTotal: primary.txBytes,
            wifi,
            up: true,
        };
    }

    _readAmdGpu(card) {
        const base = `/sys/class/drm/${card}/device`;
        const vendor = (readText(`${base}/vendor`) || '').trim();
        if (vendor !== '0x1002')
            return null;

        const util = readInt(`${base}/gpu_busy_percent`);
        if (util === null)
            return null;

        const vramUsed = readInt(`${base}/mem_info_vram_used`);
        const vramTotal = readInt(`${base}/mem_info_vram_total`);
        const gttUsed = readInt(`${base}/mem_info_gtt_used`);
        const gttTotal = readInt(`${base}/mem_info_gtt_total`);

        // APU（核显）没有独立显存，BIOS 预留的 VRAM 通常只有几百 MB，
        // 真正可用的是共享系统内存（GTT）。优先显示 GTT，避免出现
        // “16 MB / 512 MB”这种容易误解的数据。
        const apu = vramTotal !== null && vramTotal < 1024 * MIB;
        const shared = apu && gttTotal !== null && gttTotal > 0;
        const shownUsed = shared ? gttUsed : vramUsed;
        const shownTotal = shared ? gttTotal : vramTotal;

        let temp = null;
        let power = null;
        const hwmonRoot = `${base}/hwmon`;
        let enumerator = null;

        try {
            enumerator = Gio.File.new_for_path(hwmonRoot).enumerate_children(
                'standard::name', Gio.FileQueryInfoFlags.NONE, null);

            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                const dir = `${hwmonRoot}/${info.get_name()}`;
                if (temp === null) {
                    const raw = readInt(`${dir}/temp1_input`);
                    if (raw !== null)
                        temp = raw / 1000;
                }
                if (power === null) {
                    const raw = readInt(`${dir}/power1_average`) ??
                        readInt(`${dir}/power1_input`);
                    if (raw !== null)
                        power = raw / 1e6;
                }
            }
        } catch (e) {
            // 某些显卡没有 hwmon，忽略即可
        } finally {
            try {
                enumerator?.close(null);
            } catch (e) {
                // ignore
            }
        }

        return {
            id: `amd:${card}`,
            vendor: 'amd',
            name: apu ? 'AMD Radeon 核显' : 'AMD Radeon 显卡',
            apu,
            util,
            vramUsed: shownUsed,
            vramTotal: shownTotal,
            vramLabel: shared ? '共享显存' : '显存',
            temp,
            power,
            fan: null,
        };
    }

    sampleAmdGpus() {
        const gpus = [];
        let enumerator = null;

        try {
            enumerator = Gio.File.new_for_path('/sys/class/drm').enumerate_children(
                'standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);

            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                const card = info.get_name();
                if (!/^card\d+$/.test(card))
                    continue;

                const gpu = this._readAmdGpu(card);
                if (gpu)
                    gpus.push(gpu);
            }
        } catch (e) {
            // 没有 DRM 设备时忽略
        } finally {
            try {
                enumerator?.close(null);
            } catch (e) {
                // ignore
            }
        }

        return gpus;
    }

    getGpus() {
        return [...this._nvidia, ...this.sampleAmdGpus()];
    }

    refreshNvidia(callback) {
        if (!this._nvidiaSupported || this._nvidiaBusy || this._destroyed) {
            callback?.();
            return;
        }

        this._nvidiaBusy = true;

        let process;
        try {
            process = Gio.Subprocess.new([
                'nvidia-smi',
                '--query-gpu=name,utilization.gpu,memory.used,memory.total,' +
                    'temperature.gpu,power.draw,fan.speed',
                '--format=csv,noheader,nounits',
            ], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
        } catch (e) {
            this._nvidiaBusy = false;
            callback?.();
            return;
        }

        process.communicate_utf8_async(null, this._cancellable, (proc, result) => {
            this._nvidiaBusy = false;
            if (this._destroyed)
                return;

            let stdout = '';
            try {
                const [, output] = proc.communicate_utf8_finish(result);
                stdout = output ?? '';
            } catch (e) {
                // 被取消或进程启动失败
            }

            if (stdout.trim()) {
                const parsed = this._parseNvidia(stdout);
                if (parsed.length > 0)
                    this._nvidia = parsed;
            }

            callback?.();
        });
    }

    _parseNvidia(text) {
        const parseNumber = value => {
            if (!value)
                return null;
            const cleaned = value.trim();
            if (/N\/A|Not Supported|Unknown/i.test(cleaned))
                return null;
            const number = Number.parseFloat(cleaned);
            return Number.isFinite(number) ? number : null;
        };

        const gpus = [];
        text.trim().split('\n').forEach((line, index) => {
            const parts = line.split(',').map(part => part.trim());
            if (parts.length < 4)
                return;

            const used = parseNumber(parts[2]);
            const total = parseNumber(parts[3]);

            gpus.push({
                id: `nvidia:${index}`,
                vendor: 'nvidia',
                name: parts[0] || 'NVIDIA GPU',
                apu: false,
                util: parseNumber(parts[1]),
                vramUsed: used !== null ? used * MIB : null,
                vramTotal: total !== null ? total * MIB : null,
                vramLabel: '显存',
                temp: parseNumber(parts[4]),
                power: parseNumber(parts[5]),
                fan: parseNumber(parts[6]),
            });
        });

        return gpus;
    }

    /**
     * 异步读取各挂载点的容量。完成后回调最新的存储快照。
     */
    refreshStorage(callback) {
        if (this._destroyed)
            return;

        if (this._storageBusy) {
            // 记录一次待刷新请求，避免挂载变化恰好撞上正在进行的查询时被丢弃。
            this._storagePending = callback ?? null;
            return;
        }

        this._storageBusy = true;
        const generation = ++this._storageGeneration;
        const mounts = readMounts();

        if (mounts.length === 0) {
            this._storageBusy = false;
            this._storage = {partitions: [], external: [], total: 0, used: 0};
            callback?.(this._storage);
            return;
        }

        const results = [];
        let pending = mounts.length;

        const finish = () => {
            if (this._destroyed || generation !== this._storageGeneration)
                return;

            this._storageBusy = false;
            this._storage = buildStorage(results);
            callback?.(this._storage);

            const pending = this._storagePending;
            this._storagePending = null;
            if (pending)
                this.refreshStorage(pending);
        };

        for (const mount of mounts) {
            const file = Gio.File.new_for_path(mount.mount);
            file.query_filesystem_info_async(
                'filesystem::size,filesystem::free',
                GLib.PRIORITY_DEFAULT,
                this._cancellable,
                (source, result) => {
                    try {
                        const info = source.query_filesystem_info_finish(result);
                        const size = info.get_attribute_uint64('filesystem::size');
                        const free = info.get_attribute_uint64('filesystem::free');
                        if (size > 0) {
                            results.push({
                                ...mount,
                                size,
                                free,
                                used: Math.max(0, size - free),
                            });
                        }
                    } catch (e) {
                        // 挂载点可能刚刚被卸载，跳过
                    }

                    pending--;
                    if (pending === 0)
                        finish();
                });
        }
    }

    getStorage() {
        return this._storage;
    }

    destroy() {
        this._destroyed = true;
        this._cancellable.cancel();
        this._nvidia = [];
        this._storagePending = null;
        this._storage = {partitions: [], external: [], total: 0, used: 0};
    }
}
