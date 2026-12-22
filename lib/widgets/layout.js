// SPDX-License-Identifier: GPL-3.0-or-later

export function normalizeRect(rect) {
    return {
        x: Math.round(Number(rect?.x) || 0),
        y: Math.round(Number(rect?.y) || 0),
        width: Math.max(1, Math.round(Number(rect?.width) || 1)),
        height: Math.max(1, Math.round(Number(rect?.height) || 1)),
    };
}

export function rectsOverlap(a, b, gap = 8) {
    const left = normalizeRect(a);
    const right = normalizeRect(b);
    return !(left.x + left.width + gap <= right.x ||
        right.x + right.width + gap <= left.x ||
        left.y + left.height + gap <= right.y ||
        right.y + right.height + gap <= left.y);
}

export function clampRect(rect, bounds, gap = 0) {
    const value = normalizeRect(rect);
    const area = normalizeRect(bounds);
    const maxX = Math.max(area.x, area.x + area.width - value.width - gap);
    const maxY = Math.max(area.y, area.y + area.height - value.height - gap);
    return {
        ...value,
        x: Math.max(area.x + gap, Math.min(maxX, value.x)),
        y: Math.max(area.y + gap, Math.min(maxY, value.y)),
    };
}

export function canPlace(rect, others, bounds = null, gap = 8) {
    const value = normalizeRect(rect);
    const candidate = bounds ? clampRect(value, bounds, gap) : value;
    return !others.some(other => rectsOverlap(candidate, other, gap));
}

export function findFreePosition(desired, others, bounds, gridSize = 20, gap = 8) {
    const area = normalizeRect(bounds);
    const step = Math.max(8, Math.round(gridSize));
    const origin = clampRect(desired, area, gap);
    const maxRadius = Math.max(area.width, area.height);

    for (let radius = 0; radius <= maxRadius; radius += step) {
        const offsets = [];
        if (radius === 0) {
            offsets.push([0, 0]);
        } else {
            for (let x = -radius; x <= radius; x += step)
                offsets.push([x, -radius], [x, radius]);
            for (let y = -radius + step; y < radius; y += step)
                offsets.push([-radius, y], [radius, y]);
        }

        offsets.sort((a, b) =>
            Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]));

        for (const [dx, dy] of offsets) {
            const candidate = clampRect({
                ...origin,
                x: origin.x + dx,
                y: origin.y + dy,
            }, area, gap);
            if (canPlace(candidate, others, area, gap))
                return candidate;
        }
    }

    return null;
}

export function resolveOverlaps(widgets, bounds, gridSize = 20, gap = 8) {
    const placed = [];
    const result = [];
    const ordered = [...widgets].sort((a, b) => a.y - b.y || a.x - b.x);

    for (const widget of ordered) {
        const rect = normalizeRect({
            x: widget.x,
            y: widget.y,
            width: widget.width,
            height: widget.height,
        });
        const free = canPlace(rect, placed, bounds, gap)
            ? clampRect(rect, bounds, gap)
            : findFreePosition(rect, placed, bounds, gridSize, gap);
        if (!free)
            continue;

        placed.push(free);
        result.push({
            ...widget,
            x: free.x,
            y: free.y,
            width: free.width,
            height: free.height,
        });
    }

    const byId = new Map(result.map(widget => [widget.id, widget]));
    return widgets.map(widget => byId.get(widget.id) ?? widget);
}
