// SPDX-License-Identifier: GPL-3.0-or-later

import Cairo from 'gi://cairo';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';

const TAU = Math.PI * 2;

export function hexToRgba(hex, alpha = 1) {
    const value = (hex || '#0A84FF').replace('#', '');
    const full = value.length === 3
        ? value.split('').map(ch => ch + ch).join('')
        : value.padEnd(6, '0');
    const red = Number.parseInt(full.slice(0, 2), 16) / 255;
    const green = Number.parseInt(full.slice(2, 4), 16) / 255;
    const blue = Number.parseInt(full.slice(4, 6), 16) / 255;
    return [red, green, blue, alpha];
}

function roundedRect(cr, x, y, width, height, radius) {
    const r = Math.max(0, Math.min(radius, width / 2, height / 2));
    cr.newSubPath();
    cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
    cr.arc(x + width - r, y + r, r, 1.5 * Math.PI, TAU);
    cr.arc(x + width - r, y + height - r, r, 0, 0.5 * Math.PI);
    cr.arc(x + r, y + height - r, r, 0.5 * Math.PI, Math.PI);
    cr.closePath();
}

function traceSmooth(cr, points) {
    cr.moveTo(points[0].x, points[0].y);
    let current = points[0];

    for (let i = 1; i < points.length - 1; i++) {
        const control = points[i];
        const next = points[i + 1];
        const end = {
            x: (control.x + next.x) / 2,
            y: (control.y + next.y) / 2,
        };
        const c1 = {
            x: current.x + 2 / 3 * (control.x - current.x),
            y: current.y + 2 / 3 * (control.y - current.y),
        };
        const c2 = {
            x: end.x + 2 / 3 * (control.x - end.x),
            y: end.y + 2 / 3 * (control.y - end.y),
        };
        cr.curveTo(c1.x, c1.y, c2.x, c2.y, end.x, end.y);
        current = end;
    }

    const last = points[points.length - 1];
    cr.lineTo(last.x, last.y);
}

export const Dot = GObject.registerClass(
    {GTypeName: 'MacosStatsGtkDot'},
    class Dot extends Gtk.DrawingArea {
        _init() {
            super._init({
                content_width: 8,
                content_height: 8,
                valign: Gtk.Align.CENTER,
            });
            this._color = '#0A84FF';
            this.set_draw_func((_area, cr, width, height) => {
                const radius = Math.min(width, height) / 2;
                cr.setSourceRGBA(...hexToRgba(this._color, 1));
                cr.arc(width / 2, height / 2, radius, 0, TAU);
                cr.fill();
            });
        }

        setColor(color) {
            this._color = color;
            this.queue_draw();
        }
    });

export const Sparkline = GObject.registerClass(
    {GTypeName: 'MacosStatsGtkSparkline'},
    class Sparkline extends Gtk.DrawingArea {
        _init() {
            super._init({hexpand: true, valign: Gtk.Align.CENTER});
            this._color = '#0A84FF';
            this._values = [];
            this._maxPoints = 60;
            this.set_content_height(36);

            this.set_draw_func((_area, cr, width, height) => this._draw(cr, width, height));
        }

        setColor(color) {
            this._color = color;
            this.queue_draw();
        }

        setContentHeight(height) {
            this.set_content_height(height);
        }

        push(value) {
            const number = Number.isFinite(value) ? value : 0;
            this._values.push(Math.max(0, Math.min(100, number)));
            while (this._values.length > this._maxPoints)
                this._values.shift();
            this.queue_draw();
        }

        clear() {
            this._values = [];
            this.queue_draw();
        }

        _draw(cr, width, height) {
            if (width <= 2 || height <= 2)
                return;

            const values = this._values;
            const top = 2;
            const bottom = height - 2;

            // 基线
            cr.setLineWidth(1);
            cr.setSourceRGBA(...hexToRgba(this._color, 0.14));
            cr.moveTo(0, bottom);
            cr.lineTo(width, bottom);
            cr.stroke();

            if (values.length < 2)
                return;

            const step = width / (this._maxPoints - 1);
            const offset = width - (values.length - 1) * step;
            const points = values.map((value, index) => ({
                x: offset + index * step,
                y: bottom - (value / 100) * (bottom - top),
            }));
            const last = points[points.length - 1];

            // 曲线下方的渐变填充
            cr.newPath();
            traceSmooth(cr, points);
            cr.lineTo(last.x, bottom);
            cr.lineTo(points[0].x, bottom);
            cr.closePath();
            const gradient = new Cairo.LinearGradient(0, top, 0, bottom);
            gradient.addColorStopRGBA(0, ...hexToRgba(this._color, 0.28));
            gradient.addColorStopRGBA(1, ...hexToRgba(this._color, 0.02));
            cr.setSource(gradient);
            cr.fill();

            cr.newPath();
            traceSmooth(cr, points);
            cr.setLineWidth(1.8);
            cr.setLineCap(1);
            cr.setLineJoin(1);
            cr.setSourceRGBA(...hexToRgba(this._color, 0.95));
            cr.stroke();
        }
    });

export const Bar = GObject.registerClass(
    {GTypeName: 'MacosStatsGtkBar'},
    class Bar extends Gtk.DrawingArea {
        _init() {
            super._init({hexpand: true, valign: Gtk.Align.CENTER});
            this._color = '#0A84FF';
            this._fraction = 0;
            this._height = 6;
            this.set_content_height(this._height);
            this.set_draw_func((_area, cr, width, height) => this._draw(cr, width, height));
        }

        setColor(color) {
            this._color = color;
            this.queue_draw();
        }

        setContentHeight(height) {
            this._height = height;
            this.set_content_height(height);
        }

        setFraction(fraction) {
            this._fraction = Math.max(0, Math.min(1,
                Number.isFinite(fraction) ? fraction : 0));
            this.queue_draw();
        }

        _draw(cr, width, height) {
            const radius = height / 2;

            roundedRect(cr, 0, 0, width, height, radius);
            cr.setSourceRGBA(0.5, 0.5, 0.5, 0.24);
            cr.fill();

            if (this._fraction <= 0)
                return;

            const fillWidth = Math.max(height, width * this._fraction);
            roundedRect(cr, 0, 0, fillWidth, height, radius);
            cr.setSourceRGBA(...hexToRgba(this._color, 0.95));
            cr.fill();
        }
    });

export const CoreGrid = GObject.registerClass(
    {GTypeName: 'MacosStatsGtkCoreGrid'},
    class CoreGrid extends Gtk.DrawingArea {
        _init() {
            super._init({hexpand: true, valign: Gtk.Align.CENTER});
            this._loads = [];
            this.set_content_height(24);
            this.set_draw_func((_area, cr, width, height) => this._draw(cr, width, height));
        }

        setLoads(loads) {
            this._loads = Array.isArray(loads) ? loads : [];
            const columns = Math.max(1, Math.min(16, this._loads.length || 1));
            const rows = Math.ceil(this._loads.length / columns) || 1;
            const barHeight = 8;
            const gap = 3;
            this.set_content_height(rows * barHeight + (rows - 1) * gap);
            this.queue_draw();
        }

        _draw(cr, width, height) {
            const loads = this._loads;
            if (loads.length === 0)
                return;

            const columns = Math.max(1, Math.min(16, loads.length));
            const rows = Math.ceil(loads.length / columns);
            const gap = 3;
            const barHeight = (height - (rows - 1) * gap) / rows;
            const cellWidth = (width - (columns - 1) * gap) / columns;

            loads.forEach((load, index) => {
                const column = index % columns;
                const row = Math.floor(index / columns);
                const x = column * (cellWidth + gap);
                const y = row * (barHeight + gap);
                const value = Math.max(0, Math.min(100, load || 0));

                roundedRect(cr, x, y, cellWidth, barHeight, 2);
                cr.setSourceRGBA(0.5, 0.5, 0.5, 0.20);
                cr.fill();

                if (value <= 0)
                    return;

                const fillHeight = Math.max(1.5, barHeight * value / 100);
                const color = value >= 90 ? '#FF453A'
                    : value >= 70 ? '#FF9F0A'
                        : '#0A84FF';
                roundedRect(cr, x, y + barHeight - fillHeight,
                    cellWidth, fillHeight, 2);
                cr.setSourceRGBA(...hexToRgba(color, 0.95));
                cr.fill();
            });
        }
    });

/**
 * 圆形进度环。只负责画弧线，中间的文字用 Gtk.Overlay 叠加标签实现，
 * 这样能直接复用 CSS 样式和字体设置。
 */
export const Ring = GObject.registerClass(
    {GTypeName: 'MacosStatsGtkRing'},
    class Ring extends Gtk.DrawingArea {
        _init() {
            super._init({
                halign: Gtk.Align.CENTER,
                valign: Gtk.Align.CENTER,
            });
            this._fraction = 0;
            this._color = '#0A84FF';
            this._size = 64;
            this._thickness = 7;
            this._trackAlpha = 0.14;
            this.set_content_width(this._size);
            this.set_content_height(this._size);
            this.set_draw_func((_area, cr, width, height) => this._draw(cr, width, height));
        }

        setFraction(fraction) {
            this._fraction = Math.max(0, Math.min(1,
                Number.isFinite(fraction) ? fraction : 0));
            this.queue_draw();
        }

        setColor(color) {
            this._color = color;
            this.queue_draw();
        }

        setSize(size) {
            this._size = size;
            this.set_content_width(size);
            this.set_content_height(size);
        }

        setThickness(thickness) {
            this._thickness = thickness;
            this.queue_draw();
        }

        setTrackAlpha(alpha) {
            this._trackAlpha = alpha;
            this.queue_draw();
        }

        _draw(cr, width, height) {
            const cx = width / 2;
            const cy = height / 2;
            const radius = Math.max(1,
                Math.min(width, height) / 2 - this._thickness / 2 - 1);

            cr.setLineWidth(this._thickness);

            // 轨道
            cr.setSourceRGBA(0.5, 0.5, 0.5, this._trackAlpha);
            cr.arc(cx, cy, radius, 0, TAU);
            cr.stroke();

            if (this._fraction <= 0.002)
                return;

            // 进度弧：从顶部开始，顺时针
            const start = -Math.PI / 2;
            const end = start + TAU * this._fraction;

            cr.setLineCap(1);
            cr.setLineJoin(1);
            cr.setSourceRGBA(...hexToRgba(this._color, 0.95));
            cr.arc(cx, cy, radius, start, end);
            cr.stroke();
        }
    });

/**
 * 双线折线图，用于同时显示下载（下行）和上传（上行）速率。
 * 两条线分别用不同颜色，下方各自带浅色渐变填充。
 */
export const DualSparkline = GObject.registerClass(
    {GTypeName: 'MacosStatsGtkDualSparkline'},
    class DualSparkline extends Gtk.DrawingArea {
        _init() {
            super._init({hexpand: true, valign: Gtk.Align.CENTER});
            this._downloadColor = '#30D158';
            this._uploadColor = '#0A84FF';
            this._download = [];
            this._upload = [];
            this._maxPoints = 60;
            this._peak = 1024 * 1024; // 初始刻度 1 MB/s，会随流量自动放大
            this.set_content_height(40);

            this.set_draw_func((_area, cr, width, height) => this._draw(cr, width, height));
        }

        setColors(downloadColor, uploadColor) {
            this._downloadColor = downloadColor;
            this._uploadColor = uploadColor;
            this.queue_draw();
        }

        setContentHeight(height) {
            this.set_content_height(height);
        }

        push(download, upload) {
            this._download.push(Math.max(0, download || 0));
            this._upload.push(Math.max(0, upload || 0));
            while (this._download.length > this._maxPoints)
                this._download.shift();
            while (this._upload.length > this._maxPoints)
                this._upload.shift();
            this.queue_draw();
        }

        clear() {
            this._download = [];
            this._upload = [];
            this.queue_draw();
        }

        _draw(cr, width, height) {
            if (width <= 2 || height <= 2)
                return;

            const top = 2;
            const bottom = height - 2;
            const drawHeight = bottom - top;

            // 当前两系列的最大值，决定纵轴刻度；平滑过渡避免跳动
            const currentPeak = Math.max(
                ...this._download,
                ...this._upload,
                64 * 1024,
            );
            this._peak = Math.max(currentPeak, this._peak * 0.96);

            // 基线
            cr.setLineWidth(1);
            cr.setSourceRGBA(0.5, 0.5, 0.5, 0.18);
            cr.moveTo(0, bottom);
            cr.lineTo(width, bottom);
            cr.stroke();

            this._drawSeries(cr, width, top, bottom, drawHeight,
                this._download, this._downloadColor);
            this._drawSeries(cr, width, top, bottom, drawHeight,
                this._upload, this._uploadColor);
        }

        _drawSeries(cr, width, top, bottom, drawHeight, values, color) {
            if (values.length < 2)
                return;

            const step = width / (this._maxPoints - 1);
            const offset = width - (values.length - 1) * step;
            const points = values.map((value, index) => ({
                x: offset + index * step,
                y: bottom - Math.min(1, value / this._peak) * drawHeight,
            }));
            const last = points[points.length - 1];

            // 渐变填充
            cr.newPath();
            traceSmooth(cr, points);
            cr.lineTo(last.x, bottom);
            cr.lineTo(points[0].x, bottom);
            cr.closePath();
            const gradient = new Cairo.LinearGradient(0, top, 0, bottom);
            gradient.addColorStopRGBA(0, ...hexToRgba(color, 0.22));
            gradient.addColorStopRGBA(1, ...hexToRgba(color, 0.01));
            cr.setSource(gradient);
            cr.fill();

            // 折线
            cr.newPath();
            traceSmooth(cr, points);
            cr.setLineWidth(1.6);
            cr.setLineCap(1);
            cr.setLineJoin(1);
            cr.setSourceRGBA(...hexToRgba(color, 0.95));
            cr.stroke();
        }
    });
