// SPDX-License-Identifier: GPL-3.0-or-later
//
// 小组件图片服务：本地单图、文件夹轮换和 Unsplash 随机图片。
// 网络模块使用 Soup 3；没有网络或下载失败时始终尝试回退到本地图片。

import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Soup from 'gi://Soup?version=3.0';

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp']);
const UNSPLASH_API = 'https://api.unsplash.com/photos/random';

export const DEFAULT_IMAGE_SETTINGS = Object.freeze({
    mode: 'single',          // single / folder / unsplash
    localPath: '',           // single 模式的本地图片
    folderPath: '',          // folder 模式的本地目录
    order: 'random',         // random / sequential
    interval: 'daily',       // daily / hourly
    unsplashQuery: '',       // Unsplash 搜索关键词
    unsplashAccessKey: '',   // 可选的 Unsplash Access Key
});

/** 返回设置的对象副本，避免调用方修改模块级默认值。 */
function copySettings(settings) {
    return {...settings};
}

function firstString(...values) {
    for (const value of values) {
        if (typeof value === 'string')
            return value.trim();
    }
    return '';
}

function normalizeOrder(value, randomize) {
    if (typeof randomize === 'boolean')
        return randomize ? 'random' : 'sequential';
    if (typeof value === 'boolean')
        return value ? 'random' : 'sequential';

    const order = firstString(value).toLowerCase();
    if (['sequential', 'sequence', 'order', 'ordered', '顺序'].includes(order))
        return 'sequential';
    return 'random';
}

function normalizeInterval(value) {
    const interval = firstString(value).toLowerCase();
    if (['hour', 'hourly', '每小时'].includes(interval))
        return 'hourly';
    return 'daily';
}

/**
 * 归一化外部配置，同时兼容少量常见的旧字段名。
 * 该函数不访问文件系统，可单独用于测试。
 */
export function normalizeImageSettings(settings = {}) {
    const source = settings && typeof settings === 'object' ? settings : {};
    const mode = firstString(source.mode).toLowerCase();

    return {
        mode: ['single', 'folder', 'unsplash'].includes(mode) ? mode : 'single',
        localPath: firstString(
            source.localPath, source.imagePath, source.singlePath, source.path),
        folderPath: firstString(
            source.folderPath, source.folder, source.directory),
        order: normalizeOrder(source.order ?? source.rotation, source.randomize),
        interval: normalizeInterval(
            source.interval ?? source.changeInterval ?? source.frequency),
        unsplashQuery: firstString(
            source.unsplashQuery, source.query, source.keyword),
        unsplashAccessKey: firstString(
            source.unsplashAccessKey, source.unsplashKey, source.accessKey),
    };
}

function expandHome(path) {
    if (path === '~')
        return GLib.get_home_dir();
    if (path.startsWith('~/'))
        return GLib.build_filenamev([GLib.get_home_dir(), path.slice(2)]);
    return path;
}

function imageExtension(path) {
    const match = /\.([^.\\/]+)$/.exec(path || '');
    return match ? match[1].toLowerCase() : '';
}

function isImagePath(path) {
    return IMAGE_EXTENSIONS.has(imageExtension(path));
}

function makeError(message, reason) {
    const error = new Error(message);
    error.reason = reason;
    return error;
}

function bytesFromResponseValue(value) {
    if (value instanceof Uint8Array)
        return value;
    if (value instanceof GLib.Bytes)
        return value.toArray();
    if (Array.isArray(value))
        return new Uint8Array(value);
    return null;
}

/**
 * 管理图片设置、自动轮换、网络请求和本地回退。
 *
 * 可注入项（用于测试）：settings、settingsFile、cacheDir、fetchImpl、
 * randomImpl、now、timeoutMs、onChanged。
 */
export class ImageService {
    constructor(options = {}) {
        const configDir = GLib.build_filenamev([
            GLib.get_user_config_dir(), 'macos-stats',
        ]);
        this._settingsFile = options.settingsFile === undefined
            ? GLib.build_filenamev([configDir, 'images.json'])
            : options.settingsFile;
        this._cacheDir = options.cacheDir ?? GLib.build_filenamev([
            GLib.get_user_cache_dir(), 'macos-stats', 'widget-images',
        ]);

        this._fetchImpl = options.fetchImpl ?? null;
        this._randomImpl = options.randomImpl ?? Math.random;
        this._now = options.now ?? (() => Date.now() / 1000);
        this._timeoutMs = options.timeoutMs ?? 12000;
        this.onChanged = options.onChanged ?? null;

        this._settings = options.settings
            ? normalizeImageSettings(options.settings)
            : this._loadSettings();
        this._widgets = new Map();
        this._folderStates = new Map();
        this._requestTokens = new Map();
        this._rotationTimer = 0;
        this._running = false;
        this._session = new Soup.Session();
        this._session.timeout = Math.max(1, Math.ceil(this._timeoutMs / 1000));
    }

    /** 启动定时器；图片的实际刷新由 refresh() 或轮换边界触发。 */
    start() {
        if (this._running)
            return true;
        this._running = true;
        this._scheduleRotation();
        return true;
    }

    /** 停止轮换，并忽略尚未完成请求的迟到结果。 */
    stop() {
        this._running = false;
        if (this._rotationTimer) {
            GLib.source_remove(this._rotationTimer);
            this._rotationTimer = 0;
        }
        for (const widgetId of this._widgets.keys())
            this._invalidateRequest(widgetId);
        return true;
    }

    getSettings() {
        return copySettings(this._settings);
    }

    /** 保存设置后立即刷新已注册的小组件；返回值是归一化后的完整设置。 */
    saveSettings(patch = {}) {
        this._settings = normalizeImageSettings({
            ...this._settings,
            ...(patch && typeof patch === 'object' ? patch : {}),
        });
        this._persistSettings();

        for (const widgetId of this._widgets.keys()) {
            this._widgets.set(widgetId, copySettings(this._settings));
            this.refresh(widgetId);
        }
        this._scheduleRotation();
        return this.getSettings();
    }

    /**
     * 刷新指定小组件。
     * settingsOverride 只影响该小组件，不写回全局设置。
     * 返回 {ok, widgetId, path, pixbuf, source, fallback, ...}。
     */
    async refresh(widgetId, settingsOverride = null) {
        const settings = settingsOverride === null
            ? copySettings(this._settings)
            : normalizeImageSettings({...this._settings, ...settingsOverride});
        this._widgets.set(widgetId, settings);
        const token = this._invalidateRequest(widgetId) + 1;
        this._requestTokens.set(widgetId, token);

        let result;
        try {
            if (settings.mode === 'unsplash') {
                try {
                    result = await this._fetchUnsplash(settings);
                } catch (error) {
                    result = this._localFallback(settings, error);
                }
            } else {
                result = this._resolveLocal(settings);
            }
        } catch (error) {
            result = {
                ok: false,
                path: null,
                pixbuf: null,
                source: null,
                fallback: false,
                reason: 'unexpected-error',
                error: error?.message ?? String(error),
            };
        }

        const payload = {widgetId, ...result};
        if (this._requestTokens.get(widgetId) === token)
            this.onChanged?.(payload);
        return payload;
    }

    /** 选择一张图片，取消时返回 null。 */
    chooseImage(parent = null) {
        return this._chooseFile(parent, false);
    }

    /** 选择图片文件夹，取消时返回 null。 */
    chooseFolder(parent = null) {
        return this._chooseFile(parent, true);
    }

    _chooseFile(parent, selectFolder) {
        return new Promise(resolve => {
            const params = {
                title: selectFolder ? '选择图片文件夹' : '选择图片',
                action: selectFolder
                    ? Gtk.FileChooserAction.SELECT_FOLDER
                    : Gtk.FileChooserAction.OPEN,
                accept_label: selectFolder ? '选择' : '打开',
                cancel_label: '取消',
                modal: true,
            };
            if (parent)
                params.transient_for = parent;

            const dialog = new Gtk.FileChooserNative(params);
            if (!selectFolder) {
                const filter = new Gtk.FileFilter();
                filter.set_name('图片（PNG、JPG、JPEG、WebP）');
                filter.add_pattern('*.[pP][nN][gG]');
                filter.add_pattern('*.[jJ][pP][gG]');
                filter.add_pattern('*.[jJ][pP][eE][gG]');
                filter.add_pattern('*.[wW][eE][bB][pP]');
                dialog.add_filter(filter);
            }

            dialog.connect('response', (_native, response) => {
                const file = response === Gtk.ResponseType.ACCEPT
                    ? dialog.get_file() : null;
                resolve(file?.get_path() ?? null);
                dialog.destroy();
            });
            dialog.show();
        });
    }

    _loadSettings() {
        if (!this._settingsFile)
            return copySettings(DEFAULT_IMAGE_SETTINGS);
        try {
            const [ok, contents] = GLib.file_get_contents(this._settingsFile);
            if (!ok)
                return copySettings(DEFAULT_IMAGE_SETTINGS);
            const parsed = JSON.parse(new TextDecoder('utf-8').decode(contents));
            return normalizeImageSettings(parsed);
        } catch (_error) {
            return copySettings(DEFAULT_IMAGE_SETTINGS);
        }
    }

    _persistSettings() {
        if (!this._settingsFile)
            return;
        try {
            const dir = GLib.path_get_dirname(this._settingsFile);
            GLib.mkdir_with_parents(dir, 0o755);
            GLib.file_set_contents(
                this._settingsFile, JSON.stringify(this._settings, null, 2));
        } catch (error) {
            console.error(`[macos-stats] 保存图片设置失败: ${error.message}`);
        }
    }

    _invalidateRequest(widgetId) {
        const previous = this._requestTokens.get(widgetId) ?? 0;
        this._requestTokens.set(widgetId, previous + 1);
        return previous;
    }

    _resolveLocal(settings) {
        // folder 模式优先使用文件夹；其他模式优先使用显式选择的单图。
        if (settings.mode !== 'folder' && settings.localPath) {
            try {
                return this._loadLocalFile(settings.localPath, 'single', false);
            } catch (error) {
                // 单图失效时继续尝试文件夹。
            }
        }
        if (settings.folderPath) {
            try {
                const files = this._listFolderImages(settings.folderPath);
                if (files.length === 0) {
                    throw makeError('图片文件夹中没有支持的图片', 'empty-folder');
                }
                const selection = this._selectFolderImage(settings, files);
                return this._loadLocalFile(
                    selection.path, 'folder', false, selection.index);
            } catch (error) {
                // 下面统一返回错误。
            }
        }

        // folder 模式在目录失效时，仍可退回已配置的单张图片。
        if (settings.mode === 'folder' && settings.localPath) {
            try {
                return this._loadLocalFile(settings.localPath, 'single', false);
            } catch (error) {
                // 没有可用图片，返回统一错误。
            }
        }

        const reason = settings.mode === 'folder'
            ? 'folder-unavailable' : 'local-unavailable';
        return {
            ok: false,
            path: null,
            pixbuf: null,
            source: null,
            fallback: false,
            reason,
            error: '没有可用的本地图片或图片文件夹',
        };
    }

    _localFallback(settings, originalError) {
        const local = this._resolveLocal(settings);
        if (local.ok) {
            return {
                ...local,
                fallback: true,
                reason: originalError?.reason ?? 'network-error',
                error: originalError?.message ?? String(originalError),
            };
        }
        return {
            ...local,
            fallback: true,
            reason: 'no-local-image',
            error: `${originalError?.message ?? String(originalError)}；${local.error}`,
        };
    }

    _loadLocalFile(path, source, fallback, index = null) {
        const expanded = expandHome(path);
        if (!isImagePath(expanded)) {
            throw makeError(`不支持的图片扩展名: ${path}`, 'unsupported-extension');
        }
        const file = Gio.File.new_for_path(expanded);
        if (!file.query_exists(null)) {
            throw makeError(`图片不存在: ${expanded}`, 'missing-file');
        }
        let pixbuf;
        try {
            pixbuf = GdkPixbuf.Pixbuf.new_from_file(expanded);
        } catch (error) {
            throw makeError(`图片加载失败: ${error.message}`, 'invalid-image');
        }
        return {
            ok: true,
            path: expanded,
            pixbuf,
            source,
            fallback,
            index,
            error: null,
        };
    }

    /** 仅枚举目录第一层的常规文件，并按文件名稳定排序。 */
    _listFolderImages(folderPath) {
        const expanded = expandHome(folderPath);
        const directory = Gio.File.new_for_path(expanded);
        if (!directory.query_exists(null) ||
            directory.query_file_type(Gio.FileQueryInfoFlags.NONE, null) !==
                Gio.FileType.DIRECTORY) {
            throw makeError(`图片文件夹不存在: ${expanded}`, 'missing-folder');
        }

        const files = [];
        const enumerator = directory.enumerate_children(
            'standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
        let info;
        while ((info = enumerator.next_file(null))) {
            if (info.get_file_type() !== Gio.FileType.REGULAR)
                continue;
            const name = info.get_name();
            if (!isImagePath(name))
                continue;
            files.push({
                name,
                path: GLib.build_filenamev([expanded, name]),
            });
        }
        enumerator.close(null);
        files.sort((a, b) => GLib.utf8_collate(a.name, b.name));
        return files;
    }

    _selectFolderImage(settings, files) {
        const bucket = this._timeBucket(settings.interval);
        const key = `${settings.folderPath}\u0000${settings.order}\u0000${settings.interval}`;
        const previous = this._folderStates.get(key);

        // 同一个切换周期内保持同一张图，避免界面每次重绘都跳动。
        if (previous?.bucket === bucket)
            return files[previous.index % files.length];

        let index = 0;
        if (settings.order === 'sequential') {
            index = previous ? (previous.index + 1) % files.length : 0;
        } else {
            index = Math.floor(this._randomImpl() * files.length);
            index = Math.max(0, Math.min(files.length - 1, index));
        }
        this._folderStates.set(key, {bucket, index});
        return files[index];
    }

    _timeBucket(interval) {
        const now = Math.floor(this._now());
        if (interval === 'hourly')
            return Math.floor(now / 3600);
        const date = GLib.DateTime.new_from_unix_local(now);
        return date.get_year() * 10000 +
            (date.get_month() + 1) * 100 + date.get_day_of_month();
    }

    async _fetchUnsplash(settings) {
        if (!settings.unsplashAccessKey) {
            throw makeError('未配置 Unsplash Access Key', 'missing-key');
        }

        const params = [`orientation=landscape`];
        if (settings.unsplashQuery)
            params.push(`query=${encodeURIComponent(settings.unsplashQuery)}`);
        const metadata = await this._requestJson(
            `${UNSPLASH_API}?${params.join('&')}`,
            {Authorization: `Client-ID ${settings.unsplashAccessKey}`});
        const imageUrl = metadata?.urls?.regular ??
            metadata?.urls?.full ?? metadata?.urls?.raw;
        if (typeof imageUrl !== 'string' || !imageUrl) {
            throw makeError('Unsplash 响应中没有图片地址', 'invalid-response');
        }

        let image;
        try {
            image = await this._requestBytes(imageUrl, {});
        } catch (error) {
            throw makeError(`Unsplash 图片下载失败: ${error.message}`,
                error.reason === 'timeout' ? 'timeout' : 'download-failed');
        }
        const pixbuf = this._pixbufFromBytes(image.bytes);
        if (!pixbuf) {
            throw makeError('Unsplash 返回内容不是有效图片', 'invalid-image');
        }
        const path = this._cacheImage(image.bytes, image.contentType, pixbuf);
        return {
            ok: true,
            path,
            pixbuf,
            source: 'unsplash',
            fallback: false,
            index: null,
            url: imageUrl,
            error: null,
        };
    }

    async _requestJson(url, headers) {
        const response = await this._requestBytes(url, headers);
        try {
            const text = new TextDecoder('utf-8').decode(response.bytes);
            return JSON.parse(text);
        } catch (_error) {
            throw makeError('Unsplash 返回了无效 JSON', 'invalid-response');
        }
    }

    /** 优先使用注入的 fake fetch；默认实现走 Soup 3。 */
    async _requestBytes(url, headers = {}) {
        if (this._fetchImpl) {
            try {
                const response = await this._withTimeout(
                    Promise.resolve(this._fetchImpl(url, {method: 'GET', headers})),
                    this._timeoutMs);
                return await this._withTimeout(
                    this._readFetchResponse(response), this._timeoutMs);
            } catch (error) {
                if (error.reason)
                    throw error;
                throw makeError(`网络请求失败: ${error.message}`, 'network-error');
            }
        }
        return this._soupRequest(url, headers);
    }

    async _readFetchResponse(response) {
        if (!response || response.ok === false) {
            const status = response?.status ?? 0;
            throw makeError(`HTTP 请求失败（${status || '无响应'}）`, 'http-error');
        }
        let bytes = bytesFromResponseValue(response.bytes);
        if (!bytes && typeof response.arrayBuffer === 'function')
            bytes = new Uint8Array(await response.arrayBuffer());
        if (!bytes)
            throw makeError('网络响应没有内容', 'invalid-response');

        let contentType = '';
        if (typeof response.headers?.get === 'function')
            contentType = response.headers.get('content-type') ?? '';
        else if (response.headers)
            contentType = response.headers['content-type'] ?? '';
        return {bytes, contentType};
    }

    _soupRequest(url, headers) {
        return new Promise((resolve, reject) => {
            let settled = false;
            const finish = (callback, value) => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timer);
                callback(value);
            };
            const timer = setTimeout(() => finish(reject,
                makeError('网络请求超时', 'timeout')), this._timeoutMs);

            try {
                const message = Soup.Message.new('GET', url);
                for (const [name, value] of Object.entries(headers))
                    message.request_headers.append(name, value);
                this._session.timeout = Math.max(1, Math.ceil(this._timeoutMs / 1000));
                this._session.send_and_read_async(
                    message, GLib.Priority.DEFAULT, null, (session, result) => {
                        if (settled)
                            return;
                        try {
                            const bytes = session.send_and_read_finish(result);
                            const status = message.get_status();
                            if (status < 200 || status >= 300) {
                                finish(reject, makeError(
                                    `HTTP 请求失败（${status}）`, 'http-error'));
                                return;
                            }
                            const contentType = message.get_response_headers()
                                ?.get_content_type() ?? '';
                            finish(resolve, {bytes: bytes.toArray(), contentType});
                        } catch (error) {
                            finish(reject, makeError(
                                `Soup 请求失败: ${error.message}`, 'network-error'));
                        }
                    });
            } catch (error) {
                finish(reject, makeError(
                    `Soup 请求失败: ${error.message}`, 'network-error'));
            }
        });
    }

    _withTimeout(promise, timeoutMs) {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(
                makeError('网络请求超时', 'timeout')), timeoutMs);
            promise.then(value => {
                clearTimeout(timer);
                resolve(value);
            }, error => {
                clearTimeout(timer);
                reject(error);
            });
        });
    }

    _pixbufFromBytes(bytes) {
        try {
            const loader = new GdkPixbuf.PixbufLoader();
            loader.write(bytes);
            loader.close();
            return loader.get_pixbuf();
        } catch (_error) {
            return null;
        }
    }

    _cacheImage(bytes, contentType, pixbuf) {
        GLib.mkdir_with_parents(this._cacheDir, 0o755);
        const checksum = GLib.Checksum.new(GLib.ChecksumType.SHA256);
        checksum.update(bytes);
        const extension = this._imageExtension(contentType, pixbuf);
        const path = GLib.build_filenamev([
            this._cacheDir, `unsplash-${checksum.get_string()}.${extension}`,
        ]);
        GLib.file_set_contents(path, bytes);
        return path;
    }

    _imageExtension(contentType, pixbuf) {
        const type = (contentType || '').toLowerCase();
        if (type.includes('png'))
            return 'png';
        if (type.includes('webp'))
            return 'webp';
        if (type.includes('jpeg') || type.includes('jpg'))
            return 'jpg';
        const format = pixbuf?.get_format?.().get_name().toLowerCase() ?? '';
        if (format.includes('png'))
            return 'png';
        if (format.includes('webp'))
            return 'webp';
        return 'jpg';
    }

    _scheduleRotation() {
        if (this._rotationTimer) {
            GLib.source_remove(this._rotationTimer);
            this._rotationTimer = 0;
        }
        if (!this._running || this._widgets.size === 0)
            return;

        let delay = Infinity;
        for (const settings of this._widgets.values()) {
            if (settings.mode === 'single')
                continue;
            delay = Math.min(delay, this._secondsToNextInterval(settings.interval));
        }
        if (!Number.isFinite(delay))
            return;

        this._rotationTimer = GLib.timeout_add_seconds(
            GLib.Priority.DEFAULT, Math.max(1, Math.ceil(delay)), () => {
                this._rotationTimer = 0;
                if (!this._running)
                    return GLib.SOURCE_REMOVE;
                for (const widgetId of this._widgets.keys())
                    this.refresh(widgetId);
                this._scheduleRotation();
                return GLib.SOURCE_REMOVE;
            });
    }

    _secondsToNextInterval(interval) {
        const now = this._now();
        if (interval === 'hourly')
            return 3600 - (Math.floor(now) % 3600);

        const date = GLib.DateTime.new_from_unix_local(now);
        const tomorrow = date.add_days(1);
        const midnight = GLib.DateTime.new_local(
            tomorrow.get_year(), tomorrow.get_month(),
            tomorrow.get_day_of_month(), 0, 0, 0);
        return Math.max(1, midnight.to_unix() - now);
    }
}
