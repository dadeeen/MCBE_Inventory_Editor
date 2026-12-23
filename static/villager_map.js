(function () {
    "use strict";

    const t = window.t || ((text, params) => String(text).replace(/\{(\w+)\}/g, (m, k) => params && k in params ? String(params[k]) : m));
    const model = window.MCBEVillagerModel;
    const LIMIT = 1000;
    const valid = row => model.hasPosition(row) && Number.isInteger(row.dimension)
        && Math.abs(row.position.x) <= 2 ** 35 && Math.abs(row.position.z) <= 2 ** 35;

    // span is the visible Z distance. X covers span * aspect so blocks
    // stay square on a wide monitor and in a narrow portrait viewport.
    function fitCamera(rows, aspect = 1) {
        if (!rows.length) return { x: 0, z: 0, span: 32 };
        let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
        for (const { position: p } of rows) {
            minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
            minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
        }
        return { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2, span: Math.max(32, (maxX - minX) / (.84 * aspect), (maxZ - minZ) / .84) };
    }

    function zoomCamera(camera, factor, anchor = { x: .5, z: .5 }, maxSpan = 2 ** 39, aspect = 1) {
        const span = Math.max(4, Math.min(maxSpan, camera.span / factor));
        return { x: camera.x + (anchor.x - .5) * (camera.span - span) * aspect,
            z: camera.z + (anchor.z - .5) * (camera.span - span), span };
    }

    function createVillagerMap({ doc = document } = {}) {
        const el = id => doc.getElementById(id);
        const map = el("villagerMap"), layer = el("villagerMapMarkers");
        let camera = fitCamera([]), fitted = camera, state = null, rows = [], players = [];
        let resetKey = "", sourceRows = null, nodes = new Map(), suppressClickUntil = 0, renderVersion = 0, inspectedPlayerKey = "";
        let aspect = 1;
        const xSpan = () => camera.span * aspect;
        const pointers = new Map();
        const choices = el("villagerMapChoices");
        const cursor = el("villagerMapCursor");
        let keyboardPoint = null;
        let gesture = null, cameraAdjusted = false, selecting = false, selectionStart = null, selectionEnd = null;

        function text(id, value) { const node = el(id); if (node && node.textContent !== value) node.textContent = value; }
        function anchor(clientX, clientY) {
            const rect = map.getBoundingClientRect();
            return { x: (clientX - rect.left) / rect.width, z: (clientY - rect.top) / rect.height };
        }
        function clearArea() {
            selectionStart = selectionEnd = keyboardPoint = null;
            cursor.hidden = true;
            el("villagerMapSelection").hidden = true;
            for (const point of pointers.values()) point.area = false;
        }
        function cancelGesture() {
            clearArea(); gesture = null;
            // Consume held pointers through release without panning or opening a marker.
            for (const point of pointers.values()) { point.cancelled = true; point.moved = true; }
            map.classList.remove("panning");
        }
        function setSelecting(value) {
            selecting = value; cancelGesture(); hidePlayerInfo();
            if (selecting) cameraAdjusted = true;
            map.classList.toggle("selecting", selecting);
            el("villagerMapSelectArea").setAttribute("aria-pressed", String(selecting));
            el("villagerMapInstruction").hidden = !selecting;
            el("villagerMapCaption").hidden = selecting;
            if (selecting) showCursor({ x: .5, z: .5 });
        }
        function deactivate() {
            if (choices.open) choices.close();
            setSelecting(false); pointers.clear();
        }
        function worldPoint(clientX, clientY) {
            const p = anchor(clientX, clientY);
            return { x: camera.x + (Math.max(0, Math.min(1, p.x)) - .5) * xSpan(),
                z: camera.z + (Math.max(0, Math.min(1, p.z)) - .5) * camera.span };
        }
        function drawArea() {
            if (!selectionStart || !selectionEnd) return;
            const box = el("villagerMapSelection");
            box.hidden = false;
            box.style.left = `${(.5 + (Math.min(selectionStart.x, selectionEnd.x) - camera.x) / xSpan()) * 100}%`;
            box.style.top = `${(.5 + (Math.min(selectionStart.z, selectionEnd.z) - camera.z) / camera.span) * 100}%`;
            box.style.width = `${Math.abs(selectionEnd.x - selectionStart.x) / xSpan() * 100}%`;
            box.style.height = `${Math.abs(selectionEnd.z - selectionStart.z) / camera.span * 100}%`;
        }
        function finishArea() {
            const minX = Math.min(selectionStart.x, selectionEnd.x), maxX = Math.max(selectionStart.x, selectionEnd.x);
            const minZ = Math.min(selectionStart.z, selectionEnd.z), maxZ = Math.max(selectionStart.z, selectionEnd.z);
            // Select from every filtered record, including markers omitted by the rendering limit.
            const ids = rows.filter(({ position: p }) => p.x >= minX && p.x <= maxX && p.z >= minZ && p.z <= maxZ).map(row => row.id);
            setSelecting(false);
            map.dispatchEvent(new CustomEvent("villager-map-select", { detail: { ids } }));
        }
        function fit() { cancelGesture(); hidePlayerInfo(); cameraAdjusted = false; camera = { ...fitted }; draw(); }
        function zoom(factor, point) { cancelGesture(); hidePlayerInfo(); cameraAdjusted = true; camera = zoomCamera(camera, factor, point, Math.min(2 ** 39, fitted.span * 16), aspect); draw(); }
        function translate(dx, dz) {
            cameraAdjusted = true;
            camera = { ...camera, x: Math.max(-(2 ** 36), Math.min(2 ** 36, camera.x + dx)),
                z: Math.max(-(2 ** 36), Math.min(2 ** 36, camera.z + dz)) };
        }
        function marker(row, kind, x, z) {
            const key = `${kind}:${kind === "player" ? row.player_key : row.id}`;
            let node = nodes.get(key);
            if (!node) {
                node = doc.createElement("button"); node.type = "button";
                node.tabIndex = -1;
                if (kind === "villager") { node.dataset.id = row.id; node.dataset.action = "map-detail"; }
                else node.dataset.playerKey = row.player_key;
                nodes.set(key, node); layer.append(node);
            }
            // Pan/zoom changes only coordinates; avoid repeatedly formatting
            // thousands of accessible labels during each pointer movement.
            if (node.mapRenderVersion !== renderVersion) {
                const isPlayer = kind === "player", active = isPlayer ? row.player_key === state.selectedPlayerKey : row.id === state.activeId;
                node.className = isPlayer ? `villager-map-player${active ? " active" : ""}`
                    : `villager-map-point${model.isInjured(row) ? " injured" : ""}${active ? " active" : ""}${state.selected.has(row.id) ? " selected" : ""}`;
                const name = isPlayer ? playerName(row) : model.displayName(row, state.preferences.aliases);
                const parts = [name, model.positionText(row)];
                if (isPlayer) parts.push(t("Zuletzt gespeicherte Position"));
                if (!isPlayer && model.isInjured(row)) parts.push(t("Verletzt"));
                if (!isPlayer && state.selected.has(row.id)) parts.push(t("Ausgewählt"));
                node.mapName = name;
                node.mapDescription = parts.slice(1).join(" · ");
                const label = parts.join(" · ");
                node.title = label; node.setAttribute("aria-label", label); node.mapRenderVersion = renderVersion;
            }
            node.style.left = `${x * 100}%`; node.style.top = `${z * 100}%`;
            return key;
        }
        function draw() {
            if (!state) return;
            const kept = new Set();
            let visible = 0, shown = 0;
            // Keep the inspected villager reachable even in a dense cluster.
            const ordered = state.activeId ? [...rows.filter(row => row.id === state.activeId), ...rows.filter(row => row.id !== state.activeId)] : rows;
            for (const row of ordered) {
                const x = .5 + (row.position.x - camera.x) / xSpan(), z = .5 + (row.position.z - camera.z) / camera.span;
                if (x < 0 || x > 1 || z < 0 || z > 1) continue;
                visible += 1;
                if (shown++ < LIMIT) kept.add(marker(row, "villager", x, z));
            }
            for (const row of players) {
                const x = .5 + (row.position.x - camera.x) / xSpan(), z = .5 + (row.position.z - camera.z) / camera.span;
                if (x >= 0 && x <= 1 && z >= 0 && z <= 1) kept.add(marker(row, "player", x, z));
            }
            for (const [key, node] of nodes) if (!kept.has(key)) {
                if (doc.activeElement === node) map.focus({ preventScroll: true });
                node.remove(); nodes.delete(key);
            }
            // A world-aligned grid moves and changes scale with the camera.
            const target = camera.span / 8, power = 10 ** Math.floor(Math.log10(target));
            const step = [1, 2, 5, 10].map(n => n * power).find(n => n >= target);
            const scale = map.clientHeight / camera.span;
            const size = step * scale;
            const gridX = map.offsetLeft + map.clientWidth / 2 - (camera.x % step) * scale;
            const gridZ = map.offsetTop + map.clientHeight / 2 - (camera.z % step) * scale;
            // Extend the same grid behind the zoom controls. The interactive
            // viewport excludes their strip so a marker can never land under it.
            const canvas = map.parentElement;
            canvas.style.backgroundSize = `${size}px ${size}px`;
            canvas.style.backgroundPosition = `${gridX}px ${gridZ}px`;
            el("villagerMapEmpty").hidden = rows.length > 0 || players.length > 0;
            const caption = t("{visible} von {count} im Ausschnitt", { count: rows.length, visible });
            text("villagerMapCaption", caption + (visible > LIMIT ? ` · ${t("{count} weitere Punkte: näher heranzoomen oder filtern.", { count: visible - LIMIT })}` : ""));
            text("villagerMapScale", t("Raster: {blocks} Blöcke", { blocks: model.healthNumber(step) }));
            text("villagerMapCoordinates", `X ${model.healthNumber(camera.x - xSpan() / 2)} … ${model.healthNumber(camera.x + xSpan() / 2)} · Z ${model.healthNumber(camera.z - camera.span / 2)} … ${model.healthNumber(camera.z + camera.span / 2)}`);
            text("villagerMapZoom", `${model.healthNumber(fitted.span / camera.span * 100)} %`);
            el("villagerMapZoomIn").disabled = camera.span <= 4;
            el("villagerMapZoomOut").disabled = camera.span >= Math.min(2 ** 39, fitted.span * 16);
            if (selecting && !pointers.size) showCursor(keyboardPoint || { x: .5, z: .5 });
            showPlayerInfo();
        }

        function render(nextState, info) {
            state = nextState;
            renderVersion += 1;
            rows = info.filtered.filter(row => valid(row) && row.dimension === Number(state.mapDimension));
            const allPlayers = (state.mapPlayers || []).filter(valid);
            players = state.mapPlayerMode === "none" ? [] : allPlayers.filter(row => row.dimension === Number(state.mapDimension)
                && (state.mapPlayerMode === "all" || row.player_key === state.selectedPlayerKey));
            el("villagerMapPlayers").value = state.mapPlayerMode;
            const selected = allPlayers.find(row => row.player_key === state.selectedPlayerKey);
            el("villagerMapFocusPlayer").hidden = !selected || state.mapPlayerMode === "none";
            text("villagerMapPlayerHint", state.mapPlayerMode === "none" ? ""
                : state.mapPlayerMode === "selected" && !state.selectedPlayerKey ? t("Kein Spieler ausgewählt. Wähle einen Spieler oder „Alle Spieler“.")
                : state.mapPlayerMode === "selected" && !selected ? t("Für den ausgewählten Spieler ist keine gespeicherte Position verfügbar.")
                : state.mapPlayerMode === "selected" && selected.dimension !== Number(state.mapDimension) ? t("Der ausgewählte Spieler ist in einer anderen Dimension.")
                : !players.length ? t("Keine gespeicherten Spielerpositionen in dieser Dimension.") : "");
            const key = JSON.stringify([state.worldPath, state.mapDimension, state.filters, state.mapPlayerMode,
                state.mapPlayerMode === "selected" ? state.selectedPlayerKey : null]);
            if (key !== resetKey || sourceRows !== state.rows) {
                resetKey = key; sourceRows = state.rows; cameraAdjusted = false; deactivate();
            }
            el("villagerMapSelectArea").disabled = state.busy || state.scanning || !rows.length;
            if (state.busy || state.scanning) deactivate();
            layout();
        }

        function layout() {
            if (!state?.mapOpen || !map.clientWidth || !map.clientHeight) return;
            aspect = map.clientWidth / map.clientHeight;
            fitted = fitCamera([...rows, ...players], aspect);
            // Late player markers and resizes only refit untouched overviews.
            if (!cameraAdjusted) camera = { ...fitted };
            draw();
            drawArea();
        }

        function hidePlayerInfo() {
            inspectedPlayerKey = "";
            el("villagerMapPlayerTooltip").hidden = true;
        }
        function playerName(player) {
            return state.playerLabels?.get(player.player_key) || player.label || t("Spieler");
        }
        function showPlayerInfo() {
            const player = players.find(row => row.player_key === inspectedPlayerKey);
            const node = nodes.get(`player:${inspectedPlayerKey}`), tooltip = el("villagerMapPlayerTooltip");
            if (!player || !node || selecting) { hidePlayerInfo(); return; }
            text("villagerMapPlayerTooltip", `${playerName(player)} · ${model.positionText(player)} · ${t("Zuletzt gespeicherte Position")}`);
            tooltip.hidden = false;
            const x = parseFloat(node.style.left) / 100 * map.clientWidth, y = parseFloat(node.style.top) / 100 * map.clientHeight;
            tooltip.style.left = `${Math.max(8, Math.min(map.clientWidth - tooltip.offsetWidth - 8, x - tooltip.offsetWidth / 2))}px`;
            tooltip.style.top = `${Math.max(8, y > tooltip.offsetHeight + 24 ? y - tooltip.offsetHeight - 18
                : Math.min(map.clientHeight - tooltip.offsetHeight - 8, y + 18))}px`;
        }
        function focusPlayer(key = state.selectedPlayerKey) {
            const player = players.find(row => row.player_key === key);
            if (!player) return;
            setSelecting(false);
            cameraAdjusted = true;
            camera = { x: player.position.x, z: player.position.z, span: Math.min(camera.span, 128) };
            inspectedPlayerKey = player.player_key;
            draw();
            nodes.get(`player:${player.player_key}`)?.focus({ preventScroll: true });
        }
        function inspectPlayer(event) {
            const button = event.target.closest?.(".villager-map-player");
            if (!button || selecting || pointers.size) { hidePlayerInfo(); return; }
            inspectedPlayerKey = button.dataset.playerKey; showPlayerInfo();
        }
        map.addEventListener("focusin", inspectPlayer);
        map.addEventListener("click", inspectPlayer);
        map.addEventListener("focusout", hidePlayerInfo);

        map.addEventListener("wheel", event => {
            if (event.ctrlKey || event.metaKey) return;
            event.preventDefault();
            const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? map.clientHeight : 1);
            zoom(Math.exp(-Math.max(-300, Math.min(300, delta)) * .003), anchor(event.clientX, event.clientY));
        }, { passive: false });
        map.addEventListener("keydown", event => {
            if (event.ctrlKey || event.metaKey || event.altKey) return;
            const steps = { ArrowLeft: [-.1, 0], ArrowRight: [.1, 0], ArrowUp: [0, -.1], ArrowDown: [0, .1] };
            if (event.key === "Escape") { deactivate(); }
            else if (event.key === "Tab") {
                if (selecting) setSelecting(false);
                return;
            }
            else if (selecting && (event.key === "Enter" || event.key === " ")) {
                if (!event.repeat && !pointers.size) {
                    showCursor(keyboardPoint || { x: .5, z: .5 });
                    if (selectionStart) finishArea();
                    else { selectionStart = selectionEnd; showCursor(keyboardPoint); }
                }
            }
            else if (selecting && steps[event.key]) {
                if (pointers.size) cancelGesture();
                const current = keyboardPoint || { x: .5, z: .5 };
                const [dx, dz] = steps[event.key], step = event.shiftKey ? .05 : .5;
                const clamp = n => Math.max(0, Math.min(1, n));
                showCursor({ x: clamp(current.x + dx * step), z: clamp(current.z + dz * step) });
            }
            else if (!selecting && (event.key === "PageDown" || event.key === "PageUp")) {
                const visible = [...nodes.values()];
                const index = visible.indexOf(doc.activeElement);
                const next = event.key === "PageDown" ? index + 1 : (index < 0 ? 0 : index) - 1;
                if (visible.length) visible[(next + visible.length) % visible.length].focus({ preventScroll: true });
            }
            else if (event.key === "+" || event.key === "=") zoom(1.5);
            else if (event.key === "-") zoom(1 / 1.5);
            else if (event.key === "Home") fit();
            else if (steps[event.key]) { cancelGesture(); hidePlayerInfo(); translate(steps[event.key][0] * xSpan(), steps[event.key][1] * camera.span); draw(); }
            else return;
            event.preventDefault(); event.stopPropagation();
        });
        function showCursor(point) {
            keyboardPoint = point;
            cursor.hidden = false;
            cursor.style.left = `${point.x * 100}%`;
            cursor.style.top = `${point.z * 100}%`;
            selectionEnd = { x: camera.x + (point.x - .5) * xSpan(), z: camera.z + (point.z - .5) * camera.span };
            drawArea();
            const action = selectionStart ? t("Zweite Ecke") : t("Erste Ecke");
            text("villagerMapInstruction", t("{corner} · X {x} / Z {z} · Tippen oder Pfeiltasten und Enter", {
                corner: action, x: model.healthNumber(selectionEnd.x), z: model.healthNumber(selectionEnd.z),
            }));
        }
        function currentGesture() {
            const points = [...pointers.values()];
            if (!points.length) return null;
            const [a, b] = points;
            return { x: b ? (a.x + b.x) / 2 : a.x, y: b ? (a.y + b.y) / 2 : a.y,
                distance: b ? Math.hypot(b.x - a.x, b.y - a.y) : 0, count: points.length };
        }
        // Keep native one-finger scrolling. Two fingers belong to map pan/zoom.
        map.addEventListener("touchstart", event => {
            if (event.touches.length > 1 && event.cancelable) event.preventDefault();
        }, { passive: false });
        map.addEventListener("pointerdown", event => {
            if (event.button !== 0 || pointers.size >= 2) return;
            if (!pointers.size) suppressClickUntil = 0;
            const cancelled = [...pointers.values()].some(point => point.cancelled);
            pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, type: event.pointerType, moved: cancelled, cancelled });
            if (cancelled) { map.setPointerCapture(event.pointerId); return; }
            if (selecting && pointers.size === 1) {
                cameraAdjusted = true;
                const point = pointers.get(event.pointerId);
                point.area = true; point.finishesArea = !!selectionStart;
                keyboardPoint = null;
                cursor.hidden = true;
                text("villagerMapInstruction", t("Zur zweiten Ecke ziehen oder tippen. Esc bricht ab."));
                selectionEnd = worldPoint(event.clientX, event.clientY);
                selectionStart ||= selectionEnd;
                drawArea(); map.focus({ preventScroll: true }); event.preventDefault();
            }
            (selecting ? map : event.target).setPointerCapture(event.pointerId);
            gesture = currentGesture();
            if (pointers.size === 2) { clearArea(); hidePlayerInfo(); for (const point of pointers.values()) point.moved = true; suppressClickUntil = Date.now() + 500; }
        });
        map.addEventListener("pointermove", event => {
            const point = pointers.get(event.pointerId);
            if (point?.cancelled) return;
            if (selecting && !keyboardPoint && selectionStart && (!point || point.area)) {
                selectionEnd = worldPoint(event.clientX, event.clientY); drawArea();
            }
            if (!point) return;
            point.x = event.clientX; point.y = event.clientY;
            const next = currentGesture();
            const moved = Math.hypot(point.x - point.startX, point.y - point.startY) > 5;
            if (moved) point.moved = true;
            if (point.area) { gesture = next; event.preventDefault(); return; }
            if (gesture && (pointers.size === 2 || point.type !== "touch") && (point.moved || pointers.size === 2)) {
                // Keep capture on the stable viewport once markers can leave
                // its bounds and be removed by viewport culling.
                for (const pointerId of pointers.keys()) map.setPointerCapture(pointerId);
                const rect = map.getBoundingClientRect();
                const previousSpan = camera.span;
                if (next.distance > 1 && gesture.distance > 1) camera = zoomCamera(camera, next.distance / gesture.distance,
                    anchor(gesture.x, gesture.y), Math.min(2 ** 39, fitted.span * 16), aspect);
                translate(-(next.x - gesture.x) / rect.width * xSpan(), -(next.y - gesture.y) / rect.height * camera.span);
                // Avoid page gestures and accidental opens after dragging a point.
                event.preventDefault(); suppressClickUntil = Date.now() + 500;
                hidePlayerInfo();
                map.classList.add("panning");
                if (previousSpan !== camera.span || next.x !== gesture.x || next.y !== gesture.y) draw();
            }
            gesture = next;
        });
        function endPointer(event) {
            if (event.type === "lostpointercapture" && map.hasPointerCapture(event.pointerId)) return;
            const point = pointers.get(event.pointerId);
            if (point?.moved || point?.area) suppressClickUntil = Date.now() + 500;
            pointers.delete(event.pointerId); gesture = currentGesture();
            if (!pointers.size) map.classList.remove("panning");
            if (point?.area) {
                if (event.type !== "pointerup") clearArea();
                else if (point.moved || point.finishesArea) {
                    selectionEnd = worldPoint(event.clientX, event.clientY); finishArea();
                }
            }
            // Pinching and pointer cancellation discard the first corner.
            if (selecting && !pointers.size && !selectionStart) showCursor({ x: .5, z: .5 });
        }
        for (const event of ["pointerup", "pointercancel", "lostpointercapture"]) map.addEventListener(event, endPointer);
        function chooseMarker(hits) {
            const list = el("villagerMapChoicesList"), more = el("villagerMapChoicesMore");
            list.replaceChildren();
            let offset = 0;
            function appendBatch() {
                const batch = hits.slice(offset, offset + 20);
                const first = offset;
                for (const { node } of batch) {
                    const button = doc.createElement("button"), description = doc.createElement("small");
                    button.type = "button";
                    button.textContent = node.mapName;
                    description.textContent = node.mapDescription;
                    button.append(description);
                    // Use the same delegated action as the marker. A resize may remove
                    // the physical marker while its record is still in the open list.
                    if (node.dataset.id) {
                        button.dataset.action = "map-detail";
                        button.dataset.id = node.dataset.id;
                    }
                    button.addEventListener("click", () => {
                        choices.close();
                        const key = node.dataset.playerKey;
                        if (!key) return;
                        const marker = nodes.get(`player:${key}`);
                        if (marker) marker.focus({ preventScroll: true });
                        else focusPlayer(key);
                    });
                    list.append(button);
                }
                offset += batch.length;
                more.hidden = offset >= hits.length;
                if (first) list.children[first].focus();
            }
            more.onclick = appendBatch;
            appendBatch();
            choices.showModal();
            list.firstElementChild.focus({ preventScroll: true });
            list.scrollTop = 0;
        }
        el("villagerMapChoicesClose").addEventListener("click", () => choices.close());
        choices.addEventListener("close", () => {
            el("villagerMapChoicesMore").onclick = null;
            el("villagerMapChoicesList").replaceChildren();
        });
        choices.addEventListener("click", event => {
            if (event.target !== choices) return;
            const box = choices.getBoundingClientRect();
            if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) choices.close();
        });
        map.addEventListener("click", event => {
            if (selecting || (event.detail && Date.now() < suppressClickUntil)) {
                event.preventDefault(); event.stopImmediatePropagation(); suppressClickUntil = 0;
                return;
            }
            if (!event.detail) return; // Keyboard and explicit choices already identify a unique marker.
            const rect = map.getBoundingClientRect(), hits = [];
            for (const node of nodes.values()) {
                const dx = event.clientX - rect.left - parseFloat(node.style.left) * rect.width / 100;
                const dy = event.clientY - rect.top - parseFloat(node.style.top) * rect.height / 100;
                const distance = Math.hypot(dx, dy);
                const radius = node.classList.contains("active") || node.dataset.playerKey ? 14 : 10;
                if (node === event.target || distance <= (event.pointerType === "touch" ? 15 : radius)) hits.push({ node, distance });
            }
            if (hits.length < 2) return;
            event.preventDefault(); event.stopImmediatePropagation();
            hidePlayerInfo();
            chooseMarker(hits.sort((a, b) => a.distance - b.distance));
        }, true);
        el("villagerMapZoomIn").addEventListener("click", () => zoom(1.5));
        el("villagerMapZoomOut").addEventListener("click", () => zoom(1 / 1.5));
        el("villagerMapFit").addEventListener("click", fit);
        el("villagerMapSelectArea").addEventListener("click", () => {
            setSelecting(!selecting);
            if (selecting) map.focus({ preventScroll: true });
        });
        if (typeof ResizeObserver !== "undefined") new ResizeObserver(layout).observe(map);
        return { render, focusPlayer, deactivate };
    }

    window.MCBEVillagerMap = { createVillagerMap, fitCamera, zoomCamera };
}());
