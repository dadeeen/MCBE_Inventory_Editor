(function () {
    "use strict";

    const t = window.t;
    const MAX_CHUNK = 2_000_000;
    const maxSide = step => step === 1 ? 16 : 32 * step;
    // Keep pixels aligned to the world across pans, including west/north of zero.
    // Both maps reuse the same height and surface samples outside the detail view.
    function viewport(camera, aspect) {
        const span = camera.span * Math.max(1, aspect) / 16;
        for (let step = 1; step <= 131072; step *= step < 16 ? 4 : 2) {
            const unit = Math.max(1, step / 16);
            // Reserve one grid cell for rounding. A pan at constant zoom
            // must not alternate between relief and surface block colors.
            if (step < 131072 && span > maxSide(step) - unit) continue;
            const limit = Math.floor(MAX_CHUNK / unit) * unit;
            const box = (center, span) => [
                Math.max(-limit, Math.floor((center - span / 2) / (16 * unit)) * unit),
                Math.min(limit, Math.ceil((center + span / 2) / (16 * unit)) * unit),
            ];
            const [x, endX] = box(camera.x, camera.span * aspect);
            const [z, endZ] = box(camera.z, camera.span);
            if (endX <= x || endZ <= z) return null;
            if (Math.max(endX - x, endZ - z) <= maxSide(step)) {
                return { chunk_x: x, chunk_z: z, width: endX - x, height: endZ - z, step };
            }
        }
        return null;
    }

    // Choose resolution from the visible area first. Use spare pixels for
    // one neighboring detail chunk or about 1/8 of the overview on each side.
    function withMargin(box) {
        const unit = Math.max(1, box.step / 16);
        const limit = Math.floor(MAX_CHUNK / unit) * unit;
        function expand(start, size) {
            const desired = box.step === 1 ? 1 : Math.max(1, Math.round(size / (8 * unit)));
            const margin = unit * Math.min(desired, Math.floor((maxSide(box.step) - size) / (2 * unit)));
            const first = Math.max(-limit, start - margin);
            return [first, Math.min(limit, start + size + margin) - first];
        }
        const [chunk_x, width] = expand(box.chunk_x, box.width);
        const [chunk_z, height] = expand(box.chunk_z, box.height);
        return { ...box, chunk_x, chunk_z, width, height };
    }

    function covers(outer, inner) {
        return outer.step === inner.step && outer.chunk_x <= inner.chunk_x && outer.chunk_z <= inner.chunk_z
            && outer.chunk_x + outer.width >= inner.chunk_x + inner.width
            && outer.chunk_z + outer.height >= inner.chunk_z + inner.height;
    }

    function create(map, load, scheduleRead = (_signal, read) => read()) {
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
            if (pending && !sameSnapshot(pending.box)) stop();
            // Keep at most one read in flight. A cancelled read reserves server
            // capacity, so finish it and follow up only for the latest viewport.
            if (pending?.started) pending.moved = !covers(pending.box, box);
            if (cached && (!sameSnapshot(cached) || cached.step !== box.step)) hideImage();
            if (cached) {
                position();
                if (covers(cached, box)) {
                    if (!pending?.started) stop();
                    message(cached.note);
                    return;
                }
            }
            if (pending?.started || (!defer && pending && covers(pending.box, box))) return;
            stop();
            // Leave a read slot free for the user's actions while the map
            // loads player positions. Their arrival may refit the view anyway.
            if (defer) return;
            const controller = new AbortController();
            const job = { controller, box: withMargin(box) };
            pending = job;
            // Let a synchronous player refit cancel the first draw. Only
            // debounce movement after a read for this view actually started.
            const first = !sameSnapshot(lastRequest);
            timer = setTimeout(() => scheduleRead(controller.signal, () => {
                if (image.hidden) message(t("Gelände wird geladen …"));
                return request(job);
            }), first ? 0 : 200);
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
