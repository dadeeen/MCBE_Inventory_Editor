(function () {
    "use strict";

    const t = window.t || ((text, params) => String(text).replace(/\{(\w+)\}/g, (m, k) => params && k in params ? String(params[k]) : m));
    const model = window.MCBEVillagerModel;
    const { fitCamera, zoomCamera, markerSpacing, groupsInView, groupCamera, sameMembers } = window.MCBEMapGeometry;
    function createVillagerMap({ doc = document, loadTerrain, loadLayer } = {}) {
        const el = id => doc.getElementById(id);
        const map = el("villagerMap"), layer = el("villagerMapMarkers");
        let camera = fitCamera([]), fitted = camera, state = null, rows = [], players = [];
        let resetKey = "", sourceRows = null, nodes = new Map(), suppressClickUntil = 0, renderVersion = 0, inspectedPlayerKey = "";
        let lastPlayerMode, lastPlayerKey;
        let aspect = 1;
        const xSpan = () => camera.span * aspect;
        const pointers = new Map();
        const choices = el("villagerMapChoices");
        const cursor = el("villagerMapCursor");
        let keyboardPoint = null;
        let gesture = null, cameraAdjusted = false, selecting = false, selectionStart = null, selectionEnd = null;
        const revision = () => state.staleReason || state.scanning || state.saving ? "" : state.worldRevision;
        const layers = window.MCBEMapLayers.create(map, loadLayer, ({ toggled }) => {
            renderVersion++;
            if (toggled) {
                cameraAdjusted = true;
                resetInteraction();
            }
            updateSites();
            layout();
        });
        const terrain = window.MCBEMapTerrain.create(map, loadTerrain, layers.scheduleRead);
        const sites = [
            { key: "workstation", button: el("villagerMapJobs"), label: t("Arbeitsplatz") },
            { key: "bed", button: el("villagerMapBeds"), label: t("Bett") },
        ];
        let points = [], hasStorage = false;
        function updateSites() {
            // Put residents first so they anchor a shared marker. Sites have
            // their own count and use the exact center of the assigned block.
            const extra = layers.points(state.worldPath, revision(), Number(state.mapDimension), state.mapRevision, state.mapPlayersLoading);
            if (hasStorage && !extra.length && choices.open) choices.close();
            const residents = layers.enabled("Villagers");
            el("villagerMapSelectArea").disabled = !residents || state.busy || state.scanning || !rows.length;
            points = residents ? rows : [];
            for (const site of sites) {
                if (!site.button) continue;
                site.button.hidden = !state.rows.some(row => row[site.key]);
                site.button.disabled = !rows.some(row => row[site.key]);
                if (site.button.disabled || site.button.getAttribute("aria-pressed") !== "true") continue;
                if (points === rows) points = rows.slice();
                for (const row of rows) {
                    const block = row[site.key];
                    if (block) points.push({ row, position: { x: block.x + .5, z: block.z + .5 }, site });
                }
            }
            hasStorage = extra.length > 0;
            if (hasStorage) points = points.concat(extra);
        }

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
        function resetInteraction() {
            if (choices.open) choices.close();
            setSelecting(false); pointers.clear();
        }
        function deactivate() {
            terrain?.clear();
            layers.stop();
            resetInteraction();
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
            // Test real coordinates, even if an on-screen group spans the selection boundary.
            const ids = rows.filter(({ position: p }) => p.x >= minX && p.x <= maxX && p.z >= minZ && p.z <= maxZ).map(row => row.id);
            setSelecting(false);
            map.dispatchEvent(new CustomEvent("villager-map-select", { detail: { ids } }));
        }
        function fit() { cancelGesture(); hidePlayerInfo(); cameraAdjusted = false; layout(); }
        function zoom(factor, point) { cancelGesture(); hidePlayerInfo(); cameraAdjusted = true; camera = zoomCamera(camera, factor, point, Math.min(2 ** 39, fitted.span * 16), aspect); draw(); }
        function translate(dx, dz) {
            cameraAdjusted = true;
            camera = { ...camera, x: Math.max(-(2 ** 36), Math.min(2 ** 36, camera.x + dx)),
                z: Math.max(-(2 ** 36), Math.min(2 ** 36, camera.z + dz)) };
        }
        function labelFor(point, kind) {
            if (point.extra) return window.MCBEMapLayers.describe(point);
            const row = point.site ? point.row : point;
            const player = kind === "player";
            const name = player ? playerName(row) : model.displayName(row, state.preferences.aliases);
            const parts = point.site ? [point.site.label, model.positionText({ position: row[kind] })] : [model.positionText(row)];
            if (player) parts.push(t("Zuletzt gespeicherte Position"));
            if (!player && model.isInjured(row)) parts.push(t("Verletzt"));
            if (!player && state.selected.has(row.id)) parts.push(t("Ausgewählt"));
            return { name, description: parts.join(" · ") };
        }
        function buttonAt(key, x, z) {
            let node = nodes.get(key);
            if (!node) {
                node = doc.createElement("button");
                node.type = "button";
                node.tabIndex = -1;
                nodes.set(key, node);
                layer.append(node);
            }
            node.style.left = `${x * 100}%`;
            node.style.top = `${z * 100}%`;
            return node;
        }
        function marker(point, kind, x, z) {
            const row = point.site ? point.row : point;
            const player = kind === "player";
            const key = point.extra ? `storage:${point.index}` : `${kind}:${player ? row.player_key : row.id}`;
            const node = buttonAt(key, x, z);
            if (node.mapRenderVersion !== renderVersion) {
                if (player) node.dataset.playerKey = row.player_key;
                else if (!point.extra) { node.dataset.id = row.id; node.dataset.action = "map-detail"; }
                const active = player ? row.player_key === state.selectedPlayerKey : row.id === state.activeId;
                node.className = point.extra ? "map-storage-pin " + point.kind
                    : player ? `villager-map-player${active ? " active" : ""}`
                    : point.site ? `villager-site ${kind}${active ? " active" : ""}`
                    : `villager-map-point${model.isInjured(row) ? " injured" : ""}${active ? " active" : ""}${state.selected.has(row.id) ? " selected" : ""}`;
                const { name, description } = labelFor(point, kind);
                node.title = name + " · " + description;
                node.setAttribute("aria-label", node.title);
                node.mapPoint = point;
                node.mapRenderVersion = renderVersion;
            }
            return key;
        }
        function cluster(group, residents, x, z) {
            const members = group.rows, first = members[0];
            const key = first.extra ? `storage-group:${first.index}`
                : residents ? `group:${first.id}` : `sites:${first.site.key}:${first.row.id}`;
            const node = buttonAt(key, x, z);
            const previous = node.mapGroup;
            node.mapGroup = group;
            // Mixed badges have separate DOM elements for each layer.
            if (hasStorage && node.mapRenderVersion === renderVersion && sameMembers(previous.rows, members)) return key;
            node.mapRenderVersion = renderVersion;
            const storageIndex = hasStorage ? members.findIndex(p => p.extra) : -1;
            const storage = storageIndex === -1 ? 0 : members.length - storageIndex;
            const locations = members.length - residents - storage;
            const active = state.activeId && members.some(p => (p.site ? p.row : p).id === state.activeId);
            const selected = residents && state.selected.size && members.some(p => !p.site && state.selected.has(p.id));
            const type = residents || storage ? "villager-map-cluster" : "villager-site-cluster";
            const className = type + (active ? " active" : "") + (selected ? " selected" : "");
            if (node.className !== className) node.className = className;
            const count = String(residents || locations);
            if (storage) delete node.dataset.count;
            else if (node.textContent !== count || node.childElementCount) node.textContent = node.dataset.count = count;
            if (residents && locations && !storage) {
                if (node.dataset.sites !== String(locations)) node.dataset.sites = String(locations);
            } else if (node.hasAttribute("data-sites")) {
                delete node.dataset.sites;
            }
            const label = storage ? window.MCBEMapLayers.counts(node, storage, residents, locations) + (selected ? " · " + t("Ausgewählt") : "") : [
                residents && (residents === 1 ? t("1 Bewohner") : t("{count} Bewohner", { count: residents })),
                locations && (locations === 1 ? t("1 Standort") : t("{count} Standorte", { count: locations })),
                selected && t("Ausgewählt"),
            ].filter(Boolean).join(" · ");
            if (node.title !== label) {
                node.title = label;
                node.setAttribute("aria-label", label);
            }
            return key;
        }
        function draw() {
            if (!state) return;
            terrain.draw(camera, Number(state.mapDimension), state.worldPath, revision(), state.mapPlayersLoading, state.mapRevision);
            const kept = new Set();
            const width = map.clientWidth, height = map.clientHeight;
            let visible = 0;
            // Keep site counts separate: a resident with a bed and a job counts once.
            const spacing = markerSpacing(points.length, hasStorage ? 3 : points === rows ? 1 : 2);
            const groups = groupsInView(points, camera, width, height, undefined, spacing);
            for (const group of groups) {
                const x = group.x / width, z = group.y / height, first = group.rows[0];
                const siteIndex = points === rows ? -1 : group.rows.findIndex(p => p.site || p.extra);
                const residents = siteIndex < 0 ? group.rows.length : siteIndex;
                visible += residents;
                kept.add(group.rows.length === 1 ? marker(first, first.site?.key || "villager", x, z)
                    : cluster(group, residents, x, z));
            }
            for (const row of players) {
                let x = .5 + (row.position.x - camera.x) / xSpan(), z = .5 + (row.position.z - camera.z) / camera.span;
                if (x < 0 || x > 1 || z < 0 || z > 1) continue;
                // Include the diamond's overhang. Its corners can cover digits
                // even when its center lies just outside the badge.
                let badge, closest = spacing / 2 + 12;
                for (const group of groups) {
                    if (group.rows.length < 2) continue;
                    const distance = Math.max(Math.abs(group.x - x * width), Math.abs(group.y - z * height));
                    if (distance < closest) {
                        closest = distance;
                        badge = group;
                    }
                }
                // Use the visible position for picking and tooltips, including
                // diamonds from different groups that meet at the map edge.
                if (badge) {
                    const dx = badge.x + spacing / 2 + 10 <= width ? spacing / 2 : -spacing / 2;
                    x = (badge.x + dx) / width;
                    z = (badge.y + 10 - spacing / 2) / height;
                }
                const key = marker(row, "player", x, z);
                kept.add(key);
                const node = nodes.get(key);
                node.sharedGroup = badge;
                node.classList.toggle("shared", !!badge);
            }
            for (const [key, node] of nodes) if (!kept.has(key)) {
                if (doc.activeElement === node) map.focus({ preventScroll: true });
                node.remove(); nodes.delete(key);
            }
            // A world-aligned grid moves and changes scale with the camera.
            const target = camera.span / 8, power = 10 ** Math.floor(Math.log10(target));
            const step = [1, 2, 5, 10].map(n => n * power).find(n => n >= target);
            const scale = height / camera.span;
            const size = step * scale;
            const gridX = width / 2 - (camera.x % step) * scale;
            const gridZ = height / 2 - (camera.z % step) * scale;
            const canvas = map.parentElement;
            canvas.style.backgroundSize = `${size}px ${size}px`;
            canvas.style.backgroundPosition = `${gridX}px ${gridZ}px`;
            el("villagerMapEmpty").hidden = points.length > 0 || players.length > 0 || !layers.enabled("Villagers");
            const caption = t("{visible} von {count} im Ausschnitt", { count: rows.length, visible });
            text("villagerMapCaption", layers.enabled("Villagers") ? caption : "");
            text("villagerMapScale", t("Raster: {blocks} Blöcke", { blocks: model.healthNumber(step) }));
            text("villagerMapCoordinates", `X ${model.healthNumber(camera.x - xSpan() / 2)} … ${model.healthNumber(camera.x + xSpan() / 2)} · Z ${model.healthNumber(camera.z - camera.span / 2)} … ${model.healthNumber(camera.z + camera.span / 2)}`);
            const zoomFactor = fitted.span / camera.span;
            text("villagerMapZoom", zoomFactor >= 10 ? `${model.healthNumber(Math.round(zoomFactor))}×` : `${model.healthNumber(zoomFactor * 100)} %`);
            el("villagerMapZoomIn").disabled = camera.span <= 4;
            el("villagerMapZoomOut").disabled = camera.span >= Math.min(2 ** 39, fitted.span * 16);
            if (selecting && !pointers.size) showCursor(keyboardPoint || { x: .5, z: .5 });
            showPlayerInfo();
        }

        function render(nextState, info) {
            state = nextState;
            renderVersion += 1;
            const dimension = Number(state.mapDimension);
            rows = info.filtered.filter(row => row.dimension === dimension && model.hasMapPosition(row));
            updateSites();
            const allPlayers = (state.mapPlayers || []).filter(model.hasMapPosition);
            players = state.mapPlayerMode === "none" ? [] : allPlayers.filter(row => row.dimension === dimension
                && (state.mapPlayerMode === "all" || row.player_key === state.selectedPlayerKey));
            el("villagerMapPlayers").value = state.mapPlayerMode;
            const selected = allPlayers.find(row => row.player_key === state.selectedPlayerKey);
            // Reserve the button's space before positions arrive. Reflow during
            // a drag would move the map under the pointer and change the selection.
            const focusButton = el("villagerMapFocusPlayer");
            focusButton.hidden = !state.selectedPlayerKey;
            focusButton.style.visibility = selected ? "" : "hidden";
            focusButton.disabled = !selected || state.mapPlayerMode === "none";
            text("villagerMapPlayerHint", state.mapPlayerMode === "none" ? ""
                : state.mapPlayerMode === "selected" && !state.selectedPlayerKey ? t("Kein Spieler ausgewählt. Wähle einen Spieler oder „Alle Spieler“.")
                : state.mapPlayerMode === "selected" && !selected ? t("Für den ausgewählten Spieler ist keine gespeicherte Position verfügbar.")
                : state.mapPlayerMode === "selected" && selected.dimension !== Number(state.mapDimension) ? t("Der ausgewählte Spieler ist in einer anderen Dimension.")
                : !players.length ? t("Keine gespeicherten Spielerpositionen in dieser Dimension.") : "");
            const key = JSON.stringify([state.worldPath, state.mapDimension, state.filters]);
            const reset = key !== resetKey || sourceRows !== state.rows
                || (state.mapPlayerMode === "selected" && lastPlayerKey !== state.selectedPlayerKey);
            if (reset || lastPlayerMode !== state.mapPlayerMode) {
                // Changing the player overlay is a layer toggle, even while positions are loading.
                cameraAdjusted = !reset;
                resetInteraction();
            }
            resetKey = key;
            sourceRows = state.rows;
            lastPlayerMode = state.mapPlayerMode;
            lastPlayerKey = state.selectedPlayerKey;
            if (state.busy || state.scanning) resetInteraction();
            layout();
        }

        function layout() {
            if (!state?.mapOpen || !map.clientWidth || !map.clientHeight) return;
            aspect = map.clientWidth / map.clientHeight;
            // Keep both the viewport and its 100% reference stable while
            // comparing layers, including markers that finish loading later.
            if (!cameraAdjusted) {
                fitted = fitCamera(players.length ? points.concat(players) : points.length ? points : rows, aspect);
                camera = { ...fitted };
            }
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
            if (event.key === "Escape") { resetInteraction(); }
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
            // The dialog can outlive a resize. Retain the original records and
            // only format the next page, even for thousands on the same block.
            const choicesAtPoint = hits.flatMap(({ node }) => node.mapGroup?.rows || [node.mapPoint]);
            // A player or the currently inspected resident must stay reachable
            // on the first page even in a tall stack.
            if (state.activeId || hits.length > 1) {
                const priority = point => point.player_key ? 0 : point.id === state.activeId ? 1 : 2;
                choicesAtPoint.sort((a, b) => priority(a) - priority(b));
            }
            let offset = 0;
            function appendBatch() {
                const batch = choicesAtPoint.slice(offset, offset + 20);
                const first = offset;
                for (const point of batch) {
                    const button = doc.createElement(point.extra ? "div" : "button"), description = doc.createElement("small");
                    const key = point.player_key;
                    const label = labelFor(point, key ? "player" : point.site?.key || "villager");
                    if (point.extra) button.tabIndex = -1;
                    else button.type = "button";
                    button.textContent = label.name;
                    description.textContent = label.description;
                    button.append(description);
                    if (point.extra) {
                        list.append(button);
                        continue;
                    }
                    if (!key) {
                        button.dataset.action = "map-detail";
                        button.dataset.id = point.site ? point.row.id : point.id;
                    }
                    button.addEventListener("click", () => {
                        choices.close();
                        if (!key) return;
                        const marker = nodes.get(`player:${key}`);
                        if (marker) marker.focus({ preventScroll: true });
                        else focusPlayer(key);
                    });
                    list.append(button);
                }
                offset += batch.length;
                more.hidden = offset >= choicesAtPoint.length;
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
            const group = event.target.mapGroup;
            if (group) {
                const next = groupCamera(group, camera, aspect);
                if (next) {
                    event.preventDefault(); event.stopImmediatePropagation();
                    cancelGesture();
                    hidePlayerInfo();
                    cameraAdjusted = true;
                    camera = next;
                    map.focus({ preventScroll: true });
                    draw();
                    return;
                }
            }
            if (!event.detail) {
                if (group || event.target.mapPoint?.extra) chooseMarker([{ node: event.target }]);
                return;
            }
            const rect = map.getBoundingClientRect(), hits = [];
            const shared = event.target.sharedGroup;
            for (const node of nodes.values()) {
                const dx = event.clientX - rect.left - parseFloat(node.style.left) * rect.width / 100;
                const dy = event.clientY - rect.top - parseFloat(node.style.top) * rect.height / 100;
                const distance = Math.hypot(dx, dy);
                const radius = node.mapGroup ? 16 : node.classList.contains("active") || node.dataset.playerKey ? 14 : 10;
                if (node === event.target || (shared && node.mapGroup === shared)
                    || distance <= (event.pointerType === "touch" ? 15 : radius)) hits.push({ node, distance });
            }
            if (!group && !event.target.mapPoint?.extra && hits.length < 2) return;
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
        return { render, focusPlayer, deactivate, scheduleRead: layers.scheduleRead };
    }

    window.MCBEVillagerMap = { createVillagerMap };
}());
