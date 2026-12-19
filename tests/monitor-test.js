// SPDX-License-Identifier: GPL-3.0-or-later

import GLib from 'gi://GLib';

import {SystemMonitor} from '../lib/monitor.js';

const monitor = new SystemMonitor();
monitor.prime();
const loop = GLib.MainLoop.new(null, false);

print(`CPU: ${monitor.getCpuInfo().model} / ${monitor.getCpuInfo().count} 线程`);
print(`内存: ${JSON.stringify(monitor.sampleMemory())}`);
print(`运行时长: ${monitor.sampleUptime().toFixed(0)} 秒`);

monitor.refreshNvidia(() => {
    print('GPU:');
    for (const gpu of monitor.getGpus()) {
        print(`  ${gpu.vendor} | ${gpu.name} | 负载 ${gpu.util}% | ` +
            `${gpu.vramLabel ?? '显存'} ${gpu.vramUsed}/${gpu.vramTotal} | ` +
            `温度 ${gpu.temp} | 功耗 ${gpu.power} | APU ${gpu.apu}`);
    }

    monitor.refreshStorage(storage => {
        print(`存储汇总: ${storage.used} / ${storage.total}`);
        for (const partition of storage.partitions)
            print(`  分区 ${partition.mount} (${partition.fstype}) ${partition.used}/${partition.size}`);
        for (const drive of storage.external)
            print(`  外置 ${drive.model} ${drive.mount} ${drive.used}/${drive.size}`);

        monitor.destroy();
        loop.quit();
    });
});

loop.run();
