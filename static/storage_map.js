(function () {
    "use strict";

    const { fitCamera, zoomCamera, markerSpacing, groupsInView, groupCamera, sameMembers } = window.MCBEMapGeometry;
    const t = window.t;

    // Blocks occupy [x, x + 1) and [z, z + 1). Players already have precise
    // world positions. Keep the original integer coordinates for labels.
    function markerPosition({ kind, position, pair = null, extra }) {
        if (kind === "player" || extra) return position;
        const other = pair || position;
        return { x: (position.x + other.x + 1) / 2, z: (position.z + other.z + 1) / 2 };
    }

    function create({ onSelect, label, loadTerrain, loadLayer }) {
        const el = id => document.getElementById("storageMap" + id);
        const map = el(""), layer = el("Markers"), dialog = el("Choices"), list = el("List"), more = el("More");
        const pointers = new Map();
        let camera, fitted, points = [], selected, dimension, frame = 0, dragged = false, adjusted = false;
        let markers = new Map(), lastSpan, lastAspect;
        const aspect = () => map.clientWidth / map.clientHeight;
        let worldPath, revision, mapRevision, containers = [], playerRows = [], hasExtra = false;
        const layers = window.MCBEMapLayers.create(map, loadLayer, updatePoints);
        const terrain = window.MCBEMapTerrain.create(map, loadTerrain, layers.scheduleRead);
        function describe(row) {
            if (row.extra) {
                const { name, description } = window.MCBEMapLayers.describe(row);
                return name + " · " + description;
            }
            return row.kind === "player"
                ? [row.label || t("Spieler"), window.MCBEVillagerModel.positionText(row)].join(" · ") : label(row);
        }

        function choose(rows) {
            if (rows.length === 1 && rows[0].id && !rows[0].extra && rows[0].kind !== "player") return onSelect(rows[0].id);
            list.replaceChildren();
            let offset = 0;
            function append() {
                const batch = rows.slice(offset, offset + 30);
                for (const row of batch) {
                    const info = row.kind === "player" || row.extra;
                    const entry = document.createElement(info ? "div" : "button");
                    entry.textContent = describe(row);
                    entry.dataset.kind = row.kind;
                    if (info) entry.tabIndex = -1;
                    else {
                        entry.type = "button";
                        entry.dataset.id = row.id;
                        entry.onclick = () => { dialog.close(); onSelect(row.id); };
                    }
                    list.append(entry);
                }
                if (offset) list.children[offset].focus();
                offset += batch.length;
                more.hidden = offset >= rows.length;
            }
            more.onclick = append;
            append();
            dialog.showModal();
            list.scrollTop = 0;
        }
        el("Close").onclick = () => dialog.close();
        dialog.onclose = () => {
            list.replaceChildren();
            more.onclick = null;
        };

        function draw() {
            frame = 0;
            const width = map.clientWidth, height = map.clientHeight;
            if (!width || !height || !camera) return;
            terrain.draw(camera, dimension, worldPath, revision, false, mapRevision);
            const scale = height / camera.span, step = Math.max(1, 2 ** Math.round(Math.log2(52 / scale)));
            const style = map.parentElement.style;
            style.backgroundSize = `${step * scale}px ${step * scale}px`;
            style.backgroundPosition = `${width / 2 - camera.x % step * scale}px ${height / 2 - camera.z % step * scale}px`;
            el("Scale").textContent = t("Raster: {blocks} Blöcke", { blocks: step });
            el("ZoomIn").disabled = camera.span <= 4;
            el("ZoomOut").disabled = camera.span >= fitted.span * 16;
            if (layer.contains(document.activeElement)) map.focus({ preventScroll: true });
            const ratio = width / height;
            // A pan preserves the label and click target only for the exact same group.
            const reuse = lastSpan === camera.span && lastAspect === ratio;
            const next = new Map();
            const spacing = markerSpacing(points.length, hasExtra ? 3 : 1);
            for (const group of groupsInView(points, camera, width, height, markerPosition, spacing)) {
                const { x, y, rows } = group, first = rows[0];
                const old = reuse && markers.get(first);
                const marker = old && sameMembers(old.rows, rows) ? old : { rows, node: createMarker(group, ratio) };
                marker.node.style.left = x + "px";
                marker.node.style.top = y + "px";
                next.set(first, marker);
            }
            for (const [first, marker] of markers) {
                if (next.get(first) !== marker) marker.node.remove();
            }
            // Keep PageUp/PageDown in the same order as the visible groups.
            let before = layer.firstChild;
            for (const { node } of next.values()) {
                if (node === before) before = before.nextSibling;
                else layer.insertBefore(node, before);
            }
            markers = next;
            lastSpan = camera.span;
            lastAspect = ratio;
        }
        function createMarker(group, ratio) {
            const { rows } = group;
            const node = document.createElement("button"), first = rows[0];
            const closer = rows.length > 1 && groupCamera(group, camera, ratio, markerPosition);
            node.type = "button";
            node.tabIndex = -1;
            if (rows.length > 1) {
                node.className = "storage-cluster";
                let players = 0, residents = 0, sites = 0;
                for (const row of rows) {
                    if (row.kind === "player") players++;
                    else if (row.kind === "villager") residents++;
                    else if (row.extra) sites++;
                }
                const count = rows.length - players - residents - sites;
                if (!residents && !sites) node.textContent = String(count || players);
                if (players) node.classList.add("has-player");
                node.title = [
                    residents || sites ? window.MCBEMapLayers.counts(node, count, residents, sites)
                        : count && (count === 1 ? t("1 Lager") : t("{count} Lager", { count })),
                    players && (players === 1 ? t("Spieler") : t("{count} Spieler", { count: players })),
                    closer ? t("Vergrößern") : t("Punkt auswählen"),
                ].filter(Boolean).join(" · ");
            } else {
                node.dataset.kind = first.kind;
                if (first.kind !== "player" && !first.extra) node.dataset.id = first.id;
                node.title = describe(first);
            }
            if (selected && rows.some(row => row.id === selected)) {
                node.classList.add("active");
                node.title += " · " + t("Ausgewählt");
            }
            node.setAttribute("aria-label", node.title);
            node.onclick = event => {
                if (dragged && event.detail) return;
                if (!closer) return choose(rows);
                adjusted = true;
                camera = closer;
                redraw();
            };
            return node;
        }
        function redraw() { if (!frame) frame = requestAnimationFrame(draw); }
        function layout() {
            if (!map.clientWidth || !map.clientHeight) return;
            if (!adjusted) {
                fitted = fitCamera(points.length ? points : containers, aspect(), markerPosition);
                camera = fitted;
            }
            redraw();
        }
        function fit() { adjusted = false; layout(); }
        function zoom(factor, anchor) {
            adjusted = true;
            camera = zoomCamera(camera, factor, anchor, fitted.span * 16, aspect());
            redraw();
        }
        function pan(dx, dy) {
            adjusted = true;
            camera = { ...camera, x: camera.x - dx * camera.span / map.clientHeight, z: camera.z - dy * camera.span / map.clientHeight };
            redraw();
        }
        function anchor(x, y) {
            const rect = map.getBoundingClientRect();
            return { x: (x - rect.left) / rect.width, z: (y - rect.top) / rect.height };
        }
        el("Fit").onclick = fit;
        el("ZoomIn").onclick = () => zoom(1.6);
        el("ZoomOut").onclick = () => zoom(1 / 1.6);
        new ResizeObserver(layout).observe(map);
        map.addEventListener("wheel", event => {
            if (event.ctrlKey || event.metaKey) return;
            event.preventDefault();
            const dy = event.deltaY * (event.deltaMode ? 30 : 1);
            zoom(Math.exp(-Math.max(-300, Math.min(300, dy)) * .003), anchor(event.clientX, event.clientY));
        }, { passive: false });
        map.addEventListener("keydown", event => {
            if (event.ctrlKey || event.metaKey || event.altKey) return;
            const steps = { ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40] };
            if (steps[event.key]) pan(...steps[event.key]);
            else if (event.key === "Home") fit();
            else if (event.key === "+" || event.key === "=") zoom(1.6);
            else if (event.key === "-") zoom(1 / 1.6);
            else if (event.key === "PageUp" || event.key === "PageDown") {
                const buttons = [...layer.children], i = buttons.indexOf(document.activeElement);
                const next = event.key === "PageDown" ? i + 1 : Math.max(0, i) - 1;
                if (buttons.length) buttons[(next + buttons.length) % buttons.length].focus({ preventScroll: true });
            } else return;
            event.preventDefault();
        });

        // Leave single-finger page scrolling intact. Two fingers pan and zoom.
        map.addEventListener("touchstart", event => {
            if (event.touches.length > 1 && event.cancelable) event.preventDefault();
        }, { passive: false });
        map.addEventListener("pointerdown", event => {
            if (event.button !== 0 || pointers.size >= 2) return;
            dragged = pointers.size > 0;
            pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
            event.target.setPointerCapture(event.pointerId);
        });
        map.addEventListener("pointermove", event => {
            const p = pointers.get(event.pointerId);
            if (!p || (event.pointerType === "touch" && pointers.size < 2)) return;
            const dx = event.clientX - p.x, dy = event.clientY - p.y;
            if (!dragged && Math.hypot(dx, dy) < 5) return;
            dragged = true;
            map.classList.add("panning");
            for (const id of pointers.keys()) map.setPointerCapture(id);
            const other = [...pointers.values()].find(point => point !== p);
            if (other) {
                const before = Math.hypot(p.x - other.x, p.y - other.y);
                const after = Math.hypot(event.clientX - other.x, event.clientY - other.y);
                if (before > 1 && after > 1) zoom(after / before, anchor((p.x + other.x) / 2, (p.y + other.y) / 2));
                pan(dx / 2, dy / 2);
            } else pan(dx, dy);
            p.x = event.clientX;
            p.y = event.clientY;
        });
        function end(event) {
            if (event.type === "lostpointercapture" && map.hasPointerCapture(event.pointerId)) return;
            pointers.delete(event.pointerId);
            if (!pointers.size) map.classList.remove("panning");
        }
        for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) map.addEventListener(type, end);

        function deactivate() {
            terrain.clear();
            layers.stop();
            if (dialog.open) dialog.close();
            pointers.clear();
            map.classList.remove("panning");
            cancelAnimationFrame(frame);
            frame = 0;
            points = containers = playerRows = [];
            markers.clear();
            layer.replaceChildren();
        }
        function updatePoints({ loaded, toggled } = {}) {
            if (toggled && camera) adjusted = true;
            lastSpan = null;
            if (dialog.open && !loaded) dialog.close();
            const extra = layers.points(worldPath, revision, dimension, mapRevision);
            hasExtra = extra.length > 0;
            // A mixed group stays anchored to the player's precise world position.
            points = layers.enabled("Players") ? playerRows.slice() : [];
            if (layers.enabled("Storage")) points = points.concat(containers);
            if (hasExtra) points = points.concat(extra);
            layout();
        }
        function render({ rows, players = [], activeId, dimension: next, reset, worldPath: path, revision: current, mapRevision: nextMapRevision }) {
            if (worldPath !== path || dimension !== next || revision !== current || mapRevision !== nextMapRevision) {
                deactivate();
                adjusted = false;
            } else if (reset) {
                // A filter changes the primary markers only. Keep the terrain
                // and any in-flight villager scan for this world revision.
                pointers.clear();
                map.classList.remove("panning");
                if (rows.length && layers.enabled("Storage")) adjusted = false;
            }
            worldPath = path;
            revision = current;
            mapRevision = nextMapRevision;
            dimension = next;
            containers = rows;
            playerRows = players.map(row => ({ ...row, kind: "player" }));
            el("Players").disabled = !players.length;
            selected = activeId;
            updatePoints();
        }
        return { render, deactivate };
    }

    window.MCBEStorageMap = { create, markerPosition };
}());
