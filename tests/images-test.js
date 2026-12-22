// SPDX-License-Identifier: GPL-3.0-or-later
//
// 图片服务离线测试：不访问 Unsplash，也不弹文件选择框。

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    DEFAULT_IMAGE_SETTINGS,
    ImageService,
    normalizeImageSettings,
} from '../lib/widgets/images.js';

const PNG_BASE64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const PNG_BYTES = GLib.base64_decode(PNG_BASE64);

function assert(condition, message) {
    if (!condition)
        throw new Error(`断言失败: ${message}`);
}

function assertEqual(actual, expected, message) {
    assert(actual === expected,
        `${message}: 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}

function makeService(root, options = {}) {
    return new ImageService({
        settingsFile: GLib.build_filenamev([root, 'settings.json']),
        cacheDir: GLib.build_filenamev([root, 'cache']),
        ...options,
    });
}

function response(bytes, options = {}) {
    return {
        ok: options.ok ?? true,
        status: options.status ?? 200,
        bytes: typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes,
        headers: {
            get: name => name.toLowerCase() === 'content-type'
                ? (options.contentType ?? '') : null,
        },
    };
}

function removeTree(path) {
    const file = Gio.File.new_for_path(path);
    if (file.query_file_type(Gio.FileQueryInfoFlags.NONE, null) ===
        Gio.FileType.DIRECTORY) {
        const enumerator = file.enumerate_children(
            'standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
        let info;
        while ((info = enumerator.next_file(null))) {
            removeTree(GLib.build_filenamev([path, info.get_name()]));
        }
        enumerator.close(null);
    }
    file.delete(null);
}

function testNormalization() {
    const defaults = normalizeImageSettings();
    assertEqual(defaults.mode, 'single', '默认模式');
    assertEqual(defaults.localPath, '', '默认本地路径');
    assertEqual(defaults.order, 'random', '默认随机顺序');
    assertEqual(defaults.interval, 'daily', '默认每天轮换');

    const normalized = normalizeImageSettings({
        mode: 'invalid',
        path: ' ~/Pictures/a.png ',
        folder: '~/Pictures/albums',
        rotation: 'sequential',
        changeInterval: 'hourly',
        query: '  nature  ',
        accessKey: '  secret  ',
    });
    assertEqual(normalized.mode, 'single', '非法模式回退');
    assertEqual(normalized.localPath, '~/Pictures/a.png', '本地路径归一化');
    assertEqual(normalized.folderPath, '~/Pictures/albums', '文件夹别名');
    assertEqual(normalized.order, 'sequential', '顺序别名');
    assertEqual(normalized.interval, 'hourly', '每小时别名');
    assertEqual(normalized.unsplashQuery, 'nature', '关键词去空格');
    assertEqual(normalized.unsplashAccessKey, 'secret', 'Access Key 去空格');
    assertEqual(normalizeImageSettings({randomize: false}).order,
        'sequential', '布尔随机开关');
    assert(DEFAULT_IMAGE_SETTINGS.localPath === '', '默认设置未被修改');
    print('✓ 设置归一化');
}

async function testFolderRotation(root) {
    const folder = GLib.build_filenamev([root, 'folder']);
    GLib.mkdir_with_parents(folder, 0o755);
    const names = ['01.png', '02.jpg', '03.jpeg', '04.webp', '05.PNG'];
    for (const name of names) {
        GLib.file_set_contents(GLib.build_filenamev([folder, name]), PNG_BYTES);
    }
    GLib.file_set_contents(
        GLib.build_filenamev([folder, 'ignore.txt']), new TextEncoder().encode('x'));
    const nested = GLib.build_filenamev([folder, 'nested']);
    GLib.mkdir_with_parents(nested, 0o755);
    GLib.file_set_contents(
        GLib.build_filenamev([nested, 'hidden.png']), PNG_BYTES);

    let now = 1704067200; // 2024-01-01 00:00:00 UTC
    let random = 0;
    const service = makeService(root, {
        settings: {
            mode: 'folder',
            folderPath: folder,
            order: 'sequential',
            interval: 'hourly',
        },
        now: () => now,
        randomImpl: () => random,
    });

    const first = await service.refresh('folder-widget');
    assert(first.ok, `文件夹首张图加载: ${first.error}`);
    assertEqual(first.source, 'folder', '文件夹来源');
    assert(first.path.endsWith('01.png'), '筛选和排序后的第一张图');

    now += 3600;
    const second = await service.refresh('folder-widget');
    assert(second.path.endsWith('02.jpg'), '下一个小时顺序切换');

    random = 0.99;
    service.saveSettings({order: 'random'});
    const randomLast = await service.refresh('random-widget');
    assert(randomLast.path.endsWith('05.PNG'), '随机模式选择最后一张筛选图');
    random = 0;
    const randomSameBucket = await service.refresh('random-widget');
    assert(randomSameBucket.path.endsWith('05.PNG'), '同一小时内随机结果保持稳定');
    now += 3600;
    const randomNext = await service.refresh('random-widget');
    assert(randomNext.path.endsWith('01.png'), '下一个小时重新随机');

    let dailyNow = GLib.DateTime.new_local(2024, 1, 1, 12, 0, 0).to_unix();
    const dailyService = makeService(root, {
        settings: {
            mode: 'folder', folderPath: folder,
            order: 'sequential', interval: 'daily',
        },
        now: () => dailyNow,
    });
    const dailyFirst = await dailyService.refresh('daily-widget');
    dailyNow += 3600;
    const dailySameDay = await dailyService.refresh('daily-widget');
    dailyNow += 23 * 3600;
    const dailyNext = await dailyService.refresh('daily-widget');
    assert(dailyFirst.path.endsWith('01.png'), '每天模式首图');
    assert(dailySameDay.path.endsWith('01.png'), '同一天内不轮换');
    assert(dailyNext.path.endsWith('02.jpg'), '下一天顺序轮换');

    const empty = GLib.build_filenamev([root, 'empty']);
    GLib.mkdir_with_parents(empty, 0o755);
    GLib.file_set_contents(
        GLib.build_filenamev([empty, 'readme.txt']), new TextEncoder().encode('x'));
    const noImage = await service.refresh('empty-widget', {
        mode: 'folder', folderPath: empty, localPath: '',
    });
    assert(!noImage.ok, '空文件夹返回失败');
    print('✓ 文件夹扩展名筛选与每天/每小时、随机/顺序轮换');
    return folder;
}

async function testFallbacks(root, folder) {
    const localPath = GLib.build_filenamev([folder, '01.png']);
    let fetchCalls = 0;
    const noKeyService = makeService(root, {
        settings: {mode: 'unsplash', localPath, folderPath: ''},
        fetchImpl: () => {
            fetchCalls++;
            throw new Error('无 Key 不应发起网络请求');
        },
    });
    const noKey = await noKeyService.refresh('no-key');
    assert(noKey.ok && noKey.fallback, '无 Key 回退本地图片');
    assertEqual(noKey.source, 'single', '无 Key 回退来源');
    assertEqual(fetchCalls, 0, '无 Key 不访问网络');

    const networkService = makeService(root, {
        settings: {
            mode: 'unsplash', localPath, folderPath: '',
            unsplashAccessKey: 'test-key',
        },
        fetchImpl: () => {
            fetchCalls++;
            throw new Error('模拟断网');
        },
    });
    const network = await networkService.refresh('network');
    assert(network.ok && network.fallback, '网络失败回退本地图片');
    assertEqual(network.reason, 'network-error', '网络失败原因');

    const timeoutService = makeService(root, {
        settings: {
            mode: 'unsplash', localPath: '', folderPath: folder,
            unsplashAccessKey: 'test-key',
        },
        timeoutMs: 20,
        fetchImpl: () => new Promise(() => {}),
    });
    const timeout = await timeoutService.refresh('timeout');
    assert(timeout.ok && timeout.fallback, '超时回退文件夹');
    assertEqual(timeout.source, 'folder', '超时回退来源');
    assertEqual(timeout.reason, 'timeout', '超时原因');

    let downloadCalls = 0;
    const downloadService = makeService(root, {
        settings: {
            mode: 'unsplash',
            localPath: '',
            folderPath: folder,
            unsplashAccessKey: 'test-key',
        },
        fetchImpl: () => {
            downloadCalls++;
            if (downloadCalls === 1) {
                return response(JSON.stringify({
                    urls: {regular: 'https://example.invalid/image.png'},
                }), {contentType: 'application/json'});
            }
            return response('', {ok: false, status: 503});
        },
    });
    const download = await downloadService.refresh('download');
    assert(download.ok && download.fallback, '图片下载失败回退文件夹');
    assertEqual(download.source, 'folder', '下载失败回退来源');
    assertEqual(downloadCalls, 2, '先请求元数据再请求图片');
    print('✓ 无 Key、网络失败、超时、下载失败的本地回退');
}

async function testUnsplashCache(root) {
    let metadataUrl = '';
    let requestedHeaders = null;
    let calls = 0;
    const service = makeService(root, {
        settings: {
            mode: 'unsplash',
            localPath: '',
            folderPath: '',
            unsplashAccessKey: 'cache-key',
            unsplashQuery: 'mountain lake',
        },
        fetchImpl: (url, options) => {
            calls++;
            if (calls === 1) {
                metadataUrl = url;
                requestedHeaders = options.headers;
                return response(JSON.stringify({
                    urls: {regular: 'https://example.invalid/cached-image'},
                }), {contentType: 'application/json'});
            }
            return response(PNG_BYTES, {contentType: 'image/png'});
        },
    });

    const image = await service.refresh('unsplash-widget');
    assert(image.ok && !image.fallback,
        `Unsplash 成功路径: ${image.error ?? '未知错误'}`);
    assertEqual(image.source, 'unsplash', 'Unsplash 来源');
    assert(decodeURIComponent(metadataUrl).includes('mountain lake'), '关键词进入接口');
    assertEqual(requestedHeaders.Authorization, 'Client-ID cache-key',
        'Access Key 请求头');
    assert(image.path.includes(`${root}/cache/`), '缓存位于注入缓存目录');
    assert(image.path.endsWith('.png'), '缓存扩展名');
    assert(Gio.File.new_for_path(image.path).query_exists(null), '缓存文件已写入');
    print('✓ Unsplash 请求、图片解码与磁盘缓存');
}

async function testPersistence(root) {
    const service = makeService(root, {
        settings: {mode: 'single', localPath: ''},
    });
    service.saveSettings({mode: 'folder', folderPath: '/tmp/example'});
    const reloaded = makeService(root);
    assertEqual(reloaded.getSettings().mode, 'folder', '设置持久化读取');
    assertEqual(reloaded.getSettings().folderPath, '/tmp/example', '文件夹设置保存');
    print('✓ 设置保存与重新加载');
}

async function main() {
    print('图片服务离线测试');
    const root = GLib.dir_make_tmp('macos-stats-images-test-XXXXXX');
    try {
        testNormalization();
        const folder = await testFolderRotation(root);
        await testFallbacks(root, folder);
        await testUnsplashCache(root);
        await testPersistence(root);
        print('全部图片服务测试通过');
    } finally {
        removeTree(root);
    }
}

const loop = GLib.MainLoop.new(null, false);
let testError = null;
main().then(() => loop.quit(), error => {
    testError = error;
    loop.quit();
});
loop.run();
if (testError)
    throw testError;
