(function () {
    "use strict";

    const t = window.t;
    const names = { chest: t("Kiste"), double_chest: t("Doppelkiste"), barrel: t("Fass"), shulker: t("Shulkerkiste"),
        villager: t("Dorfbewohner"), bed: t("Bett"), workstation: t("Arbeitsplatz") };

    // Only an explicit choice overrides the initial layout. Resizing must not
    // close a map, change focus or write a preference.
    function viewPreference(key) {
        return {
            read() {
                try {
                    const saved = window.localStorage.getItem(key);
                    if (saved === "map" || saved === "list") return saved === "map";
                } catch { /* Storage may be disabled. */ }
                return window.matchMedia("(min-width: 1101px)").matches;
            },
            write(open) {
                try { window.localStorage.setItem(key, open ? "map" : "list"); }
                catch { /* The current view still works without persistence. */ }
            },
        };
    }

    function describe(point) {
        const { kind, name, original, pair } = point;
        const coords = position => window.MCBEVillagerModel.positionText({ position });
        const location = pair ? coords(original) + " + " + coords(pair) : coords(original);
        return { name: name || names[kind], description: [name && names[kind], location].filter(Boolean).join(" · ") };
    }

    // Both maps keep their own filters and selection. Extra points carry no editable IDs.
    function create(map, load, refresh) {
        const el = key => document.getElementById(map.id + key);
        const enabled = key => el(key).getAttribute("aria-pressed") === "true";
        const storage = map.id === "storageMap";
        const extra = storage ? ["Villagers", "Jobs", "Beds"] : ["Storage"];
        let path, revision, mapRevision, request, records, waitingForPlayers;

        // Terrain, player positions and optional layers share one server slot.
        // Keep the other free for details. A pan or toggle can supersede a
        // waiting read before it has sent anything to the server.
        let lastRead = Promise.resolve();
        function scheduleRead(signal, read) {
            const start = () => signal.aborted ? undefined : read();
            lastRead = lastRead.then(start, start);
            return lastRead;
        }

        function status(message) {
            el("LayerStatus").textContent = message;
            el("LayerStatus").hidden = !message;
        }
        function stop() {
            request?.abort();
            request = null;
            status("");
        }
        async function fetchPoints(controller) {
            // A rescan can render once before it starts loading player positions.
            if (waitingForPlayers) return stop();
            try {
                const data = await load(path, { signal: controller.signal });
                if (controller.signal.aborted) return;
                if (data.code === "world_changed_while_reading" || data.code === "villager_snapshot_stale"
                    || (data.success && (data.world_revision !== revision || data.map_revision !== mapRevision))) {
                    stop();
                    const mapChanged = data.success && data.world_revision === revision;
                    map.dispatchEvent(new CustomEvent("map-world-changed", { detail: { mapChanged } }));
                    return;
                }
                if (!data.success || !Array.isArray(data.points)) throw new Error();
                records = data.points;
                refresh({ loaded: true });
            } catch {
                if (controller.signal.aborted) return;
                for (const key of extra) el(key).setAttribute("aria-pressed", "false");
                status(t("Ebene nicht verfügbar."));
            } finally {
                if (request === controller) request = null;
            }
        }
        function points(world, current, dimension, nextMapRevision, playersLoading = false) {
            waitingForPlayers = playersLoading;
            if (world !== path || current !== revision || nextMapRevision !== mapRevision) {
                stop();
                records = null;
                if (path && path !== world) {
                    for (const key of extra) el(key).setAttribute("aria-pressed", "false");
                    el(storage ? "Storage" : "Villagers").setAttribute("aria-pressed", "true");
                }
                path = world;
                revision = current;
                mapRevision = nextMapRevision;
            }
            for (const key of extra) el(key).disabled = !path || !revision;
            if (!path || !revision || !extra.some(enabled)) { stop(); return []; }
            if (!records) {
                if (!request && !waitingForPlayers) {
                    const controller = new AbortController();
                    request = controller;
                    status(t("Ebene wird geladen …"));
                    scheduleRead(controller.signal, () => fetchPoints(controller));
                }
                return [];
            }
            const result = [];
            const residents = enabled("Villagers"), jobs = enabled("Jobs"), beds = enabled("Beds");
            function add(row, kind, original, pair = null) {
                const end = pair || original;
                const position = kind === "villager" ? original
                    : { x: (original.x + end.x + 1) / 2, z: (original.z + end.z + 1) / 2 };
                result.push({ extra: true, index: result.length, kind, name: row.name, position, original, pair });
            }
            for (const row of records) {
                if (row.dimension !== dimension) continue;
                if (!storage) add(row, row.kind, row.position, row.pair);
                else {
                    if (residents) add(row, "villager", row.position);
                    if (jobs && row.workstation) add(row, "workstation", row.workstation);
                    if (beds && row.bed) add(row, "bed", row.bed);
                }
            }
            status(result.length ? "" : t("Keine Punkte auf dieser Ebene."));
            return result;
        }
        const keys = ["Villagers", "Storage", "Jobs", "Beds"];
        if (storage) keys.push("Players");
        for (const key of keys) {
            el(key).onclick = () => {
                el(key).setAttribute("aria-pressed", String(!enabled(key)));
                refresh({ toggled: true });
            };
        }
        return { enabled, points, stop, scheduleRead };
    }

    function counts(node, storage, residents, sites) {
        const labels = [];
        node.replaceChildren();
        function add(kind, count, label) {
            const part = document.createElement("span");
            part.className = "map-count-" + kind;
            part.textContent = String(count);
            node.append(part);
            labels.push(label);
        }
        if (storage) add("storage", storage, storage === 1 ? t("1 Lager") : t("{count} Lager", { count: storage }));
        if (residents) add("villagers", residents, residents === 1 ? t("1 Bewohner") : t("{count} Bewohner", { count: residents }));
        if (sites) add("sites", sites, sites === 1 ? t("1 Standort") : t("{count} Standorte", { count: sites }));
        node.classList.add("map-counts");
        return labels.join(" · ");
    }
    window.MCBEMapLayers = { create, describe, counts, viewPreference };
}());
