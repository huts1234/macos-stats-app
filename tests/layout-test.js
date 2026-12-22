// SPDX-License-Identifier: GPL-3.0-or-later

import System from 'system';

import {
    canPlace,
    findFreePosition,
    normalizeRect,
    rectsOverlap,
    resolveOverlaps,
} from '../lib/widgets/layout.js';

let failures = 0;
function check(condition, message) {
    if (condition)
        print(`✓ ${message}`);
    else {
        failures++;
        print(`✗ ${message}`);
    }
}

const bounds = {x: 0, y: 0, width: 1000, height: 800};
const a = {x: 100, y: 100, width: 200, height: 160};

check(rectsOverlap(a, {x: 150, y: 120, width: 100, height: 100}), '相交矩形被识别');
check(!rectsOverlap(a, {x: 400, y: 100, width: 100, height: 100}), '分离矩形不冲突');
check(!rectsOverlap(a, {x: 308, y: 100, width: 100, height: 100}, 8), '保留 8px 间隙');
check(canPlace(a, [{x: 400, y: 100, width: 100, height: 100}], bounds), '空位允许放置');
check(!canPlace(a, [{x: 150, y: 120, width: 100, height: 100}], bounds), '重叠位置被拒绝');

const free = findFreePosition(a, [{x: 100, y: 100, width: 200, height: 160}], bounds, 20);
check(Boolean(free), '重叠时可以找到附近空位');
check(free && canPlace(free, [{x: 100, y: 100, width: 200, height: 160}], bounds), '自动空位不重叠');

const resolved = resolveOverlaps([
    {id: 'a', x: 100, y: 100, width: 200, height: 160},
    {id: 'b', x: 140, y: 130, width: 200, height: 160},
], bounds, 20);
check(!rectsOverlap(resolved[0], resolved[1]), '启动时自动消除已有组件重叠');
check(normalizeRect(resolved[0]).width === 200, '消除重叠不改变组件尺寸');

if (failures > 0) {
    print(`layout-test: ${failures} 项失败`);
    System.exit(1);
}
print('layout-test: 全部通过');
