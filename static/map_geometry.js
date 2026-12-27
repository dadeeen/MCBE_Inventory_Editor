(function () {
    "use strict";

    const position = row => row.position;
    function bounds(rows, positionOf) {
        let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
        for (const row of rows) {
            const p = positionOf(row);
            minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
            minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
        }
        return { minX, minZ, maxX, maxZ };
    }

    // The vertical span determines both scales so blocks stay square.
    function fitCamera(rows, aspect = 1, positionOf = position, minSpan = 32) {
        if (!rows.length) return { x: 0, z: 0, span: minSpan };
        const { minX, minZ, maxX, maxZ } = bounds(rows, positionOf);
        return { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2,
            span: Math.max(minSpan, (maxX - minX) / (.84 * aspect), (maxZ - minZ) / .84) };
    }

    function zoomCamera(camera, factor, anchor = { x: .5, z: .5 }, maxSpan = 2 ** 39, aspect = 1) {
        // The fit can shrink after hiding a distant layer or resizing the map.
        // Never force an adjusted camera to zoom in when the user zooms out.
        const span = Math.max(4, Math.min(Math.max(camera.span, maxSpan), camera.span / factor));
        return { x: camera.x + (anchor.x - .5) * (camera.span - span) * aspect,
            z: camera.z + (anchor.z - .5) * (camera.span - span), span };
    }

    // A flat grid avoids nine map lookups per point on large overviews.
    // Include a one-cell border and keep sparse storage for widely separated points.
    function anchorGrid(points, positionOf, distance) {
        if (points.length < 5000) return null;
        const { minX, minZ, maxX, maxZ } = bounds(points, positionOf);
        const left = Math.floor(minX / distance) - 1, top = Math.floor(minZ / distance) - 1;
        const width = Math.floor(maxX / distance) - left + 2;
        const stride = Math.floor(maxZ / distance) - top + 2;
        const size = width * stride;
        return size <= 65536 ? { left, top, stride, cells: new Array(size) } : null;
    }

    // Both maps replace the point array when their data or layers change.
    // Assign anchors in world space once per scale, before clipping. Otherwise
    // losing one anchor at the edge can regroup a whole chain of nearby points.
    const partitions = new WeakMap();
    function worldAnchors(points, positionOf, distance) {
        const cached = partitions.get(points);
        if (cached?.distance === distance && cached.positionOf === positionOf) return cached.anchors;
        const grid = anchorGrid(points, positionOf, distance);
        const columns = grid ? null : new Map(), anchors = [];
        for (const point of points) {
            const p = positionOf(point);
            const col = Math.floor(p.x / distance), row = Math.floor(p.z / distance);
            const cell = grid ? (col - grid.left) * grid.stride + (row - grid.top) : 0;
            let nearest, best = Infinity;
            // At most one anchor per cell. Ties follow the fixed world grid.
            for (let i = -1; i <= 1; i++) {
                const column = grid ? null : columns.get(col + i);
                if (!grid && !column) continue;
                for (let j = -1; j <= 1; j++) {
                    const other = grid ? grid.cells[cell + i * grid.stride + j] : column.get(row + j);
                    if (!other) continue;
                    const dx = other.x - p.x, dz = other.z - p.z;
                    if (Math.abs(dx) >= distance || Math.abs(dz) >= distance) continue;
                    const squared = dx * dx + dz * dz;
                    if (squared < best) { nearest = other; best = squared; }
                }
            }
            if (!nearest && grid) grid.cells[cell] = p;
            else if (!nearest) {
                if (!columns.has(col)) columns.set(col, new Map());
                columns.get(col).set(row, p);
            }
            anchors.push(nearest || p);
        }
        partitions.set(points, { distance, positionOf, anchors });
        return anchors;
    }

    // Reserve room for .75rem tabular digits and up to three stacked counts.
    // Use the entire layer, so a pan never changes the grouping distance.
    function markerSpacing(count, lines, rem = parseFloat(getComputedStyle(document.documentElement).fontSize)) {
        const font = .75 * rem;
        const width = 14 + String(count).length * .6 * font;
        const height = lines === 3 ? Math.max(54, 14 + 3 * 1.05 * font) : lines === 2 ? 44 : 36;
        return Math.ceil(Math.max(width, height));
    }

    function groupsInView(points, camera, width, height, positionOf = position, spacing = 36) {
        if (!width || !height) return [];
        const scale = height / camera.span;
        const anchors = worldAnchors(points, positionOf, spacing / scale);
        const padX = Math.min(Math.max(24, spacing / 2), width / 2), padY = Math.min(spacing / 2, height / 2);
        const visible = new Map(), groups = [];
        for (let i = 0; i < points.length; i++) {
            const point = points[i];
            const pos = positionOf(point);
            const px = width / 2 + (pos.x - camera.x) * scale;
            const py = height / 2 + (pos.z - camera.z) * scale;
            if (px < 0 || px > width || py < 0 || py > height) continue;
            const anchor = anchors[i];
            let group = visible.get(anchor);
            if (!group) {
                // Use the first visible member if the anchor is offscreen. It
                // lies within one spacing of the edge, so only groups within
                // two spacings can collide. Merge those as whole groups.
                const x = Math.max(padX, Math.min(width - padX, px));
                const y = Math.max(padY, Math.min(height - padY, py));
                if (Math.min(x, y, width - x, height - y) < 2 * spacing) {
                    group = groups.find(g => Math.abs(g.x - x) < spacing - 1e-6 && Math.abs(g.y - y) < spacing - 1e-6);
                }
                if (!group) {
                    group = { x, y, px, py, rows: [] };
                    groups.push(group);
                }
                visible.set(anchor, group);
            }
            group.rows.push(point);
        }
        for (const group of groups) if (group.rows.length === 1) {
            group.x = group.px;
            group.y = group.py;
        }
        return groups;
    }

    function groupCamera(group, camera, aspect, positionOf = position) {
        if (camera.span <= 4) return null;
        const next = fitCamera(group.rows, aspect, positionOf, 0);
        // A stack on different floors cannot be separated by zooming in X/Z.
        if (!next.span || next.span >= camera.span) return null;
        next.span = Math.max(4, next.span);
        return next;
    }

    function sameMembers(a, b) {
        return a.length === b.length && a.every((row, i) => row === b[i]);
    }

    window.MCBEMapGeometry = { fitCamera, zoomCamera, markerSpacing, groupsInView, groupCamera, sameMembers };
}());
