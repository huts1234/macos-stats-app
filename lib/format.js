// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * 把字节数格式化成人类可读的字符串。
 * 1024 进制，数值 >= 100 时省略小数，避免卡片里出现过长的数字。
 */
export function formatBytes(bytes, decimals = 1) {
    if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0)
        return '—';

    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let value = bytes;
    let unit = 0;

    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }

    if (unit === 0)
        return `${Math.round(value)} B`;

    const digits = value >= 100 ? 0 : value >= 10 ? 1 : decimals;
    return `${value.toFixed(digits)} ${units[unit]}`;
}

/**
 * 运行时长：3 天 4 小时 / 4 小时 12 分 / 12 分钟
 */
export function formatUptime(seconds) {
    const total = Math.max(0, Math.floor(seconds || 0));
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const minutes = Math.floor((total % 3600) / 60);

    if (days > 0)
        return `${days} 天 ${hours} 小时`;
    if (hours > 0)
        return `${hours} 小时 ${minutes} 分`;
    return `${minutes} 分钟`;
}

export function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

/**
 * 把每秒字节数格式化成速率字符串：1.5 MB/s / 820 KB/s / 0 B/s
 */
export function formatSpeed(bytesPerSecond) {
    if (bytesPerSecond === null || bytesPerSecond === undefined ||
        !Number.isFinite(bytesPerSecond) || bytesPerSecond < 0)
        return '0 B/s';

    const units = ['B/s', 'KB/s', 'MB/s', 'GB/s', 'TB/s'];
    let value = bytesPerSecond;
    let unit = 0;

    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }

    if (unit === 0)
        return `${Math.round(value)} B/s`;

    const digits = value >= 100 ? 0 : 1;
    return `${value.toFixed(digits)} ${units[unit]}`;
}

export function formatPercent(value) {
    if (value === null || value === undefined || !Number.isFinite(value))
        return '—';
    return `${Math.round(clamp(value, 0, 100))}%`;
}
