(function () {
    "use strict";

    const t = window.t;
    // Keep pixels aligned to the world across pans, including west/north of zero.
    // Both maps reuse the same height and surface samples outside the detail view.
    function viewport(camera, aspect) {
        const span = camera.span * Math.max(1, aspect) / 16;
        for (let step = 1; step <= 131072; step *= step < 16 ? 4 : 2) {
            const unit = Math.max(1, step / 16);
            // Reserve one grid cell for rounding. A pan at constant zoom
            // must not alternate between relief and surface block colors.
            if (step < 131072 && span > (step === 1 ? 16 : 32 * step) - unit) continue;
            const limit = Math.floor(2000000 / unit) * unit;
            const box = (center, span) => [
                Math.max(-limit, Math.floor((center - span / 2) / (16 * unit)) * unit),
                Math.min(limit, Math.ceil((center + span / 2) / (16 * unit)) * unit),
            ];
            const [x, endX] = box(camera.x, camera.span * aspect);
            const [z, endZ] = box(camera.z, camera.span);
            if (endX <= x || endZ <= z) return null;
            if (Math.max(endX - x, endZ - z) <= (step === 1 ? 16 : 32 * step)) {
                return { chunk_x: x, chunk_z: z, width: endX - x, height: endZ - z, step };
            }
        }
        return null;
    }

    function create(map, load) {
        const button = document.getElementById(map.id + "Terrain");
        const legend = document.getElementById(map.id + "TerrainLegend");
        const image = document.createElement("img");
        image.alt = "";
        image.className = "terrain-image";
        const status = document.createElement("span");
        status.className = "terrain-status";
        status.setAttribute("role", "status");
        image.hidden = status.hidden = true;
        map.prepend(image);
        map.append(status);
        let timer, pending, cached, lastRequest, view, enabled = true;

        function message(value) {
            status.textContent = value;
            status.hidden = !value;
        }
        function stop() {
            clearTimeout(timer);
            pending?.controller.abort();
            pending = null;
        }
        function hideImage() {
            cached = null;
            image.hidden = legend.hidden = true;
            image.removeAttribute("src");
            message("");
        }
        function clear() {
            stop();
            lastRequest = null;
            hideImage();
        }
        function position() {
            const { camera, width, height } = view;
            const scale = height / camera.span;
            image.style.left = width / 2 + (cached.chunk_x * 16 - camera.x) * scale + "px";
            image.style.top = height / 2 + (cached.chunk_z * 16 - camera.z) * scale + "px";
            image.style.width = cached.width * 16 * scale + "px";
            image.style.height = cached.height * 16 * scale + "px";
        }
        async function request(job) {
            const { box, controller } = job;
            job.started = true;
            lastRequest = box;
            try {
                const data = await load(box, { signal: controller.signal });
                if (controller.signal.aborted) return;
                if (data.code === "world_changed_while_reading" || (data.success &&
                    (data.world_revision !== box.world_revision || data.map_revision !== box.map_revision))) {
                    clear();
                    const mapChanged = data.map_revision_changed === true || (data.success && data.world_revision === box.world_revision);
                    map.dispatchEvent(new CustomEvent("map-world-changed", { detail: { mapChanged } }));
                    return;
                }
                if (!data.success) throw new Error();
                if (job.moved) return;
                const note = data.overview_limited ? t("Übersicht zu groß. Für Blockfarben näher heranzoomen.")
                    : data.image ? "" : t("Kein Gelände gespeichert.");
                cached = { ...box, note };
                image.hidden = !data.image;
                legend.hidden = image.hidden || box.step === 1;
                if (data.image) { image.src = data.image; position(); }
                message(note);
            } catch {
                if (!controller.signal.aborted && !job.moved) {
                    hideImage();
                    message(t("Gelände nicht verfügbar."));
                }
            } finally {
                if (pending === job) {
                    pending = null;
                    if (job.moved) redraw();
                }
            }
        }
        function redraw() {
            draw(view.camera, view.dimension, view.path, view.revision, view.defer, view.mapRevision);
        }
        function draw(camera, dimension, path, revision, defer = false, mapRevision) {
            const width = map.clientWidth, height = map.clientHeight;
            view = { camera, dimension, path, revision, width, height, defer, mapRevision };
            button.hidden = false;
            button.disabled = dimension !== 0 || !path || !revision;
            button.title = dimension !== 0 ? t("Gelände ist nur in der Oberwelt verfügbar.") : "";
            button.setAttribute("aria-pressed", String(enabled && !button.disabled));
            if (!enabled || button.disabled) { if (pending || cached || !status.hidden) clear(); return; }
            const area = viewport(camera, width / height);
            if (!area) { clear(); message(t("Kein Gelände gespeichert.")); return; }
            const box = { ...area, dimension, world_path: path, world_revision: revision };
            if (mapRevision !== undefined) box.map_revision = mapRevision;
            const sameSnapshot = other => other?.world_path === path && other.world_revision === revision && other.map_revision === mapRevision;
            button.title = box.step === 1 ? t("Blockfarben")
                : t("Höhenrelief · Blau für Wasser · Orangebraun für typische Baumaterialien");
            const key = JSON.stringify(box);
            if (pending && !sameSnapshot(pending.box)) stop();
            // Keep at most one read in flight. A cancelled read reserves server
            // capacity, so finish it and follow up only for the latest viewport.
            if (pending?.started) pending.moved = pending.key !== key;
            if (cached && (!sameSnapshot(cached) || cached.step !== box.step)) hideImage();
            if (cached) {
                position();
                if (box.chunk_x >= cached.chunk_x && box.chunk_z >= cached.chunk_z
                    && box.chunk_x + box.width <= cached.chunk_x + cached.width
                    && box.chunk_z + box.height <= cached.chunk_z + cached.height) {
                    if (!pending?.started) stop();
                    message(cached.note);
                    return;
                }
            }
            if (pending?.started || (!defer && pending?.key === key)) return;
            stop();
            // Leave a read slot free for the user's actions while the map
            // loads player positions. Their arrival may refit the view anyway.
            if (defer) return;
            const controller = new AbortController();
            pending = { key, controller, box };
            // Let a synchronous player refit cancel the first draw. Only
            // debounce movement after a read for this view actually started.
            const first = !sameSnapshot(lastRequest);
            timer = setTimeout(() => {
                if (image.hidden) message(t("Gelände wird geladen …"));
                request(pending);
            }, first ? 0 : 200);
        }
        button.onclick = () => {
            enabled = !enabled;
            button.setAttribute("aria-pressed", String(enabled));
            if (!enabled || !view) return clear();
            redraw();
        };
        return { draw, clear };
    }
    window.MCBEMapTerrain = { create, viewport };
}());
