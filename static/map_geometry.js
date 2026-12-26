(function () {
    "use strict";

    const position = row => row.position;
    // The vertical span determines both scales so blocks stay square.
    function fitCamera(rows, aspect = 1, positionOf = position, minSpan = 32) {
        if (!rows.length) return { x: 0, z: 0, span: minSpan };
        let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
        for (const row of rows) {
            const p = positionOf(row);
            minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
            minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
        }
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

    // At most one anchor per cell, so the eight neighboring cells suffice
    // even for a very dense village.
    function groupsInView(points, camera, width, height, positionOf = position, spacing = 36) {
        const scale = height / camera.span;
        const stride = Math.floor(width / spacing) + 3;
        const padX = Math.min(24, width / 2), padY = Math.min(spacing / 2, height / 2);
        const cells = [], groups = [];
        for (const point of points) {
            const pos = positionOf(point);
            const px = width / 2 + (pos.x - camera.x) * scale;
            const py = height / 2 + (pos.z - camera.z) * scale;
            if (px < 0 || px > width || py < 0 || py > height) continue;
            // Reserve room for the whole badge at a screen edge. Only groups
            // use this inset; single markers retain their exact world position.
            const x = Math.max(padX, Math.min(width - padX, px));
            const y = Math.max(padY, Math.min(height - padY, py));
            const cell = (Math.floor(y / spacing) + 1) * stride + Math.floor(x / spacing) + 1;
            let group = cells[cell];
            for (let dy = -1; dy <= 1 && !group; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                    const other = cells[cell + dy * stride + dx];
                    if (other && Math.abs(other.x - x) < spacing && Math.abs(other.y - y) < spacing) {
                        group = other;
                        break;
                    }
                }
            }
            if (group) group.rows.push(point);
            else {
                cells[cell] = { x, y, px, py, rows: [point] };
                groups.push(cells[cell]);
            }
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

    window.MCBEMapGeometry = { fitCamera, zoomCamera, groupsInView, groupCamera };
}());
