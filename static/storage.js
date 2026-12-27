(function () {
    "use strict";

    const t = window.t || (value => value);
    const model = window.MCBEVillagerModel;
    const kinds = { chest: t("Kiste"), double_chest: t("Doppelkiste"), barrel: t("Fass"), shulker: t("Shulkerkiste") };
    const number = n => window.MCBEI18n?.formatNumber(n) ?? String(n);
    const pieces = n => n === 1 ? t("1 Stück") : t("{count} Stück", { count: number(n) });
    const locations = n => n === 1 ? t("1 Lager") : t("{count} Lager", { count: number(n) });
    const coords = p => [p.x, p.y, p.z].join(" / ");
    const title = row => row.name || kinds[row.kind];
    const label = row => title(row) + " · " + coords(row.position);
    const size = row => row.kind === "double_chest" ? 54 : 27;
    const normalize = value => String(value).trim().toLowerCase().replace(/[_\s,\/]+/g, " ");
    const PAGE = 7;

    // Build the text index once per scan. Nested hits belong to their outer slot.
    function indexRows(rows, itemText) {
        const labels = new Map();
        function stack(item, slot) {
            const key = item.name + "/" + (item.damage ?? "") + "/" + (item.banner_type ?? "");
            if (!labels.has(key)) labels.set(key, normalize(item.name + " " + itemText(item)));
            return { item, slot, text: labels.get(key) + " " + normalize(item.custom_name || "") };
        }
        return rows.map(row => ({
            row,
            text: normalize([kinds[row.kind], row.name, coords(row.position), row.pair && coords(row.pair)].join(" ")),
            stacks: row.items.flatMap(item => [stack(item, item.slot), ...(item.contents || []).map(child => stack(child, item.slot))]),
        }));
    }

    function search(index, { query = "", kind, dimension, region, radius, player, filled, mapped = false } = {}) {
        const term = normalize(query);
        const exact = query.trim().toLowerCase();
        const byId = /^[\w.-]+:[\w./-]+$/.test(exact);
        const xyz = /^-?\d+ -?\d+ -?\d+$/.test(term);
        const result = [], totals = new Map(), otherDimensions = new Map();
        let count = 0;
        for (const { row, text, stacks } of index) {
            const elsewhere = dimension != null && row.dimension !== dimension;
            if ((kind && row.kind !== kind) || (elsewhere && !(mapped && term)) || (filled && !stacks.length)) continue;
            if (region && !model.matchingRegions(row, [region]).length
                && !(row.pair && model.matchingRegions({ ...row, position: row.pair }, [region]).length)) continue;
            const distance = p => Math.hypot(p.x - player.position.x, p.y - player.position.y, p.z - player.position.z);
            const away = player && player.dimension === row.dimension
                ? Math.min(distance(row.position), row.pair ? distance(row.pair) : Infinity) : Infinity;
            if (radius && away > radius) continue;
            if (xyz && ![row.position, row.pair].some(p => p && [p.x, p.y, p.z].join(" ") === term)) continue;
            const hits = term && !xyz ? stacks.filter(s => byId ? s.item.name.toLowerCase() === exact : s.text.includes(term)) : stacks;
            if (!hits.length && term && !xyz && (byId || !text.includes(term))) continue;
            // Count matching containers elsewhere, but never mix their items or
            // positions into the totals and markers for the displayed dimension.
            if (elsewhere) {
                otherDimensions.set(row.dimension, (otherDimensions.get(row.dimension) || 0) + 1);
                continue;
            }
            let amount = 0;
            for (const { item } of hits) {
                amount += item.count;
                const total = totals.get(item.name);
                if (total) {
                    total.count += item.count;
                    if (total.damage !== item.damage || total.banner_type !== item.banner_type) {
                        total.damage = undefined;
                        total.banner_type = undefined;
                    }
                } else {
                    totals.set(item.name, { name: item.name, count: item.count, damage: item.damage, banner_type: item.banner_type });
                }
            }
            count += amount;
            result.push({ row, hits, amount, away });
        }
        result.sort((a, b) => (term ? b.amount - a.amount : 0)
            || Number(!a.row.items.length) - Number(!b.row.items.length)
            || a.away - b.away || b.amount - a.amount || a.row.dimension - b.row.dimension);
        return { result, count, otherDimensions, top: [...totals.values()].sort((a, b) => b.count - a.count).slice(0, 6) };
    }

    function create({ scan, loadItem, inspector, loadTerrain, loadLayer, getWorld, getPlayers, getPlayerKey, createScanCatalog, buildErrorMessage, copyTextToClipboard, mapPreference }) {
        const el = key => document.getElementById("storage" + key);
        const input = el("Search"), dimension = el("Dimension"), kind = el("Kind"), region = el("Region"), radius = el("Radius"), filled = el("Filled");
        const map = window.MCBEStorageMap.create({ onSelect: id => select(id, true), label, loadTerrain, loadLayer });
        let snapshot = null, request = null, index = [], results = [], active, page = 0, mapped = false, previousDimension = "";
        let players = [], player = null, loadedAt = 0, stale = "", frame;
        let itemCatalog, previousMapRow = null;
        const names = id => itemCatalog.savedVariantNames(id) || itemCatalog.itemNamesForId(id);
        function itemLabel(item) {
            const labels = itemCatalog.savedVariantNames(item) || names(item.name);
            return window.MCBEI18n.localizedPair(...labels).primary || item.name;
        }
        const itemTitle = item => item.custom_name ? item.custom_name + " · " + itemLabel(item) : itemLabel(item);
        const details = window.MCBEStorageItem.create({
            loadItem, inspector, itemTitle, itemLabel, icon, node, button, markStale, getWorld,
        });
        function node(tag, className = "", text = "") {
            const n = document.createElement(tag);
            n.className = className;
            n.textContent = text;
            return n;
        }
        function button(className, action) {
            const b = node("button", className);
            b.type = "button";
            b.addEventListener("click", action);
            return b;
        }
        const iconItems = new WeakMap();
        function icon(item) {
            const visual = node("span", "storage-icon");
            iconItems.set(visual, item);
            visual.setAttribute("aria-hidden", "true");
            // A mixed group or missing data value must not look like variant zero.
            const unknownVariant = !Number.isInteger(item.damage) && itemCatalog.variantIconKey(item.name, 0);
            visual.innerHTML = window.MCBEHtmlUtils.itemIconHtml({
                iconUrl: unknownVariant ? "" : itemCatalog.getItemIconMeta(item)?.url,
                fallbackIcon: unknownVariant ? 0 : itemCatalog.getItemFallback(item),
                iconTint: itemCatalog.getItemIconTint(item),
            });
            return visual;
        }
        function notice(message) {
            if (stale) message = t("Die Welt wurde seit dem Scan verändert. Bitte erneut scannen.") + (message ? " " + message : "");
            el("Notice").textContent = message;
            el("Notice").hidden = !message;
        }
        function clearFilters() {
            input.value = kind.value = region.value = radius.value = "";
            previousDimension = "";
            if (!mapped) dimension.value = "";
            filled.checked = false;
        }
        function updatePlayers() {
            const labels = new Map(getPlayers().map(p => [p.player_key, p.label]));
            players = (snapshot.map_players || []).filter(model.hasMapPosition)
                .map(p => ({ ...p, label: labels.get(p.player_key) || p.label }));
            const key = getPlayerKey();
            player = key ? players.find(p => p.player_key === key) : players.length === 1 ? players[0] : null;
            radius.hidden = !player;
            if (!player) radius.value = "";
            radius.title = player?.label || "";
        }
        function filter() {
            previousMapRow = null;
            renderResults(true);
        }
        function renderResults(reset) {
            cancelAnimationFrame(frame);
            frame = null;
            if (!snapshot) return;
            const dim = dimension.value === "" ? null : Number(dimension.value);
            const { result, count, top, otherDimensions } = search(index, {
                mapped, dimension: dim, query: input.value, kind: kind.value, filled: filled.checked, player, radius: Number(radius.value),
                region: snapshot.regions?.find(r => r.id === region.value),
            });
            results = result;
            const previous = active?.row;
            const selected = results.findIndex(r => r.row.id === previous?.id);
            active = results[Math.max(0, selected)];
            page = Math.max(0, Math.floor(selected / PAGE));
            el("Count").textContent = locations(results.length) + (count ? " · " + pieces(count) : "");
            el("OtherDimensions").replaceChildren(...Array.from(otherDimensions, ([id, matches]) => {
                const jump = button("storage-chip", () => {
                    dimension.value = String(id);
                    changeDimension();
                    dimension.focus();
                });
                jump.textContent = model.dimensionLabel(id) + " · " + locations(matches);
                return jump;
            }));
            el("Clear").hidden = !(input.value || kind.value || filled.checked || region.value || radius.value || (!mapped && dimension.value));
            el("TopItems").replaceChildren(...top.map(item => {
                const { name, count } = item;
                const chip = button("storage-chip", () => {
                    input.value = input.value === name ? "" : name;
                    filter();
                    input.focus();
                    input.select();
                });
                chip.title = name;
                chip.setAttribute("aria-pressed", String(input.value === name));
                chip.append(icon(item), node("span", "", itemLabel(item)), node("b", "", number(count)));
                return chip;
            }));
            el("NoMatch").hidden = results.length !== 0 || otherDimensions.size > 0;
            el("Split").hidden = !mapped && !results.length;
            el("Detail").hidden = !active;
            el("ListView").hidden = mapped;
            el("MapView").hidden = !mapped;
            el("ListButton").setAttribute("aria-pressed", String(!mapped));
            el("MapButton").setAttribute("aria-pressed", String(mapped));
            renderLocations(reset || (mapped && previousMapRow !== active?.row));
            if (reset || previous !== active?.row) renderDetail();
        }
        function renderLocations(reset = false) {
            if (mapped && index.length) {
                map.render({ rows: results.map(entry => entry.row), players: players.filter(p => p.dimension === Number(dimension.value)),
                    dimension: Number(dimension.value), activeId: active?.row.id, reset, worldPath: getWorld().path,
                    revision: stale ? "" : snapshot.world_revision, mapRevision: snapshot.map_revision });
                return;
            }
            map.deactivate();
            const searching = Boolean(input.value.trim());
            const start = page * PAGE;
            el("Rows").replaceChildren(...results.slice(start, start + PAGE).map(entry => {
                const { row, away, amount } = entry;
                const line = button("storage-row", () => select(row.id, true));
                line.setAttribute("aria-pressed", String(entry === active));
                line.dataset.kind = row.kind;
                const where = node("span", "storage-where");
                where.append(node("strong", "", title(row)), node("small", "", model.dimensionLabel(row.dimension) + " · " + coords(row.position)));
                const glyph = node("span", "storage-glyph");
                if (row.name) glyph.title = kinds[row.kind];
                line.append(glyph, where);
                const badge = node("span", "storage-amount");
                const summary = searching && amount ? pieces(amount)
                    : row.loot && !row.items.length ? t("Beute offen") : row.items.length + " / " + size(row);
                badge.append(node("strong", "", summary));
                if (row.pair_uncertain) badge.append(node("small", "", t("Paarung unklar")));
                else if (row.partial) badge.append(node("small", "", t("Unvollständig")));
                else if (Number.isFinite(away)) badge.append(node("small", "", t("{count} Blöcke", { count: number(Math.round(away)) })));
                line.append(badge);
                return line;
            }));
            el("Pages").hidden = results.length <= PAGE;
            el("Page").textContent = (start + 1) + " – " + Math.min(start + PAGE, results.length) + " / " + number(results.length);
            el("Prev").disabled = page === 0;
            el("Next").disabled = start + PAGE >= results.length;
        }
        function select(id, jump) {
            const i = results.findIndex(entry => entry.row.id === id);
            if (i < 0) return;
            const changed = active !== results[i];
            active = results[i];
            page = Math.floor(i / PAGE);
            if (mapped) renderLocations();
            else Array.from(el("Rows").children).forEach((btn, n) => btn.setAttribute("aria-pressed", String(n === i % PAGE)));
            if (changed) renderDetail();
            if (jump && el("Back").offsetWidth && el("Detail").getBoundingClientRect().top > innerHeight / 2) {
                el("Detail").focus({ preventScroll: true });
                el("Detail").scrollIntoView({ block: "nearest" });
            }
        }
        function renderDetail() {
            details.clear();
            const slots = el("Slots"), info = el("Item");
            slots.replaceChildren();
            info.replaceChildren();
            if (!active) return;
            const { row, hits } = active;
            const matching = new Set(hits.map(hit => hit.slot));
            el("DetailName").textContent = title(row);
            const positions = [coords(row.position), row.pair && coords(row.pair)].filter(Boolean).join(" + ");
            el("DetailInfo").textContent = [row.name && kinds[row.kind], model.dimensionLabel(row.dimension), positions].filter(Boolean).join(" · ");
            const messages = [];
            if (row.loot) messages.push(t("Die Beute ist noch nicht erzeugt."));
            if (row.pair_uncertain) messages.push(t("Doppelkiste nicht bestätigt. Diese Kiste wird einzeln angezeigt."));
            else if (row.partial) messages.push(t("Nur eindeutig lesbare Inhalte werden angezeigt."));
            el("DetailNotice").textContent = messages.join(" ");
            el("DetailNotice").hidden = !messages.length;
            slots.hidden = !row.items.length && Boolean(messages.length);
            if (slots.hidden) return;
            function inspect(item) {
                for (const b of slots.querySelectorAll("button")) b.setAttribute("aria-pressed", String(Number(b.dataset.slot) === item.slot));
                info.replaceChildren();
                if (!item.name) return;
                details.select({ info, row, item, snapshot, stale, inspect, title: title(row),
                    matches: child => input.value.trim() && hits.some(hit => hit.item === child) });
            }
            const stacks = new Map(row.items.map(item => [item.slot, item]));
            for (let slot = 0; slot < size(row); slot++) {
                const item = stacks.get(slot);
                if (!item) { slots.append(node("span")); continue; }
                const cell = button(input.value.trim() && matching.has(slot) ? "match" : "", () => inspect(item));
                cell.dataset.slot = slot;
                cell.title = itemTitle(item) + " × " + item.count;
                if (item.enchantments?.length) {
                    cell.classList.add("enchanted");
                    cell.title += " · " + t("Verzaubert");
                }
                cell.setAttribute("aria-label", t("Slot {slot}", { slot: slot + 1 }) + " · " + cell.title);
                cell.append(icon(item));
                if (item.count > 1) cell.append(node("b", "", String(item.count)));
                slots.append(cell);
            }
            if (row.items.length) inspect(stacks.get(hits[0]?.slot) || row.items[0]);
            else info.textContent = t("Leer");
        }
        function changeMode(value) {
            mapPreference?.write(value);
            if (mapped === value) return;
            mapped = value;
            dimension.options[0].disabled = mapped;
            if (mapped) {
                previousDimension = dimension.value;
                if (!dimension.value) dimension.value = String(active?.row.dimension ?? snapshot.containers[0].dimension);
            } else {
                previousMapRow = active?.row;
                dimension.value = previousDimension;
            }
            // A view change can arrive before the next search frame.
            if (frame != null) filter();
            else renderResults(false);
        }
        function reset() {
            details.clear();
            request?.abort();
            request = null;
            cancelAnimationFrame(frame);
            frame = null;
            map.deactivate();
            snapshot = active = player = itemCatalog = previousMapRow = null;
            players = index = results = [];
            mapped = false;
            stale = "";
            page = 0;
            clearFilters();
            for (const id of ["Rows", "Slots", "Item", "TopItems", "OtherDimensions", "Region", "Dimension", "DetailName", "DetailInfo"]) el(id).replaceChildren();
            for (const id of ["Results", "Empty", "Progress", "Cancel", "Modes"]) el(id).hidden = true;
            el("Reload").hidden = false;
            notice("");
        }
        async function reload(refresh = false) {
            if (request) return;
            details.close();
            const { path } = getWorld();
            if (!path) return;
            const controller = new AbortController();
            request = controller;
            el("Progress").hidden = el("Cancel").hidden = false;
            el("ProgressText").textContent = t("Lager werden gesucht …");
            el("Reload").hidden = el("Empty").hidden = true;
            notice("");
            try {
                const data = await scan(path, { refresh, signal: controller.signal, onProgress: progress => {
                    if (controller === request && progress.current) el("ProgressText").textContent =
                        t("{count} Datensätze geprüft", { count: number(progress.current) });
                } });
                if (controller !== request || controller.signal.aborted || path !== getWorld().path) return;
                if (snapshot && data.code === "world_changed_while_reading") return markStale();
                if (!data.success) throw new Error(buildErrorMessage(data, t("Lager konnten nicht geladen werden.")));
                if (!Array.isArray(data.containers) || !data.world_revision) throw new Error(t("Die Scan-Antwort ist unvollständig. Bitte erneut scannen."));
                const first = !snapshot;
                snapshot = data;
                itemCatalog = createScanCatalog(data);
                loadedAt = Date.now();
                stale = "";
                updatePlayers();
                index = indexRows(data.containers, item => [
                    ...names(item.name), ...(itemCatalog.savedVariantNames(item) || []),
                ].join(" "));
                const dims = [...new Set(index.map(r => r.row.dimension))].sort((a, b) => a - b);
                if (first) {
                    mapped = mapPreference?.read() ?? false;
                    filled.checked = index.some(r => r.stacks.length) && index.some(r => !r.stacks.length);
                }
                if (previousDimension && !dims.includes(Number(previousDimension))) previousDimension = "";
                const oldDim = dimension.value, oldRegion = region.value;
                dimension.replaceChildren(new Option(t("Alle Dimensionen"), ""), ...dims.map(d => new Option(model.dimensionLabel(d), d)));
                dimension.options[0].disabled = mapped;
                dimension.value = oldDim && dims.includes(Number(oldDim)) ? oldDim : "";
                if (mapped && !dimension.value && dims.length) {
                    // The initial "non-empty only" filter can hide every chest in the Overworld.
                    const target = filled.checked ? dims.find(d => index.some(r => r.row.dimension === d && r.stacks.length)) : null;
                    dimension.value = String(target ?? dims[0]);
                }
                const regions = data.regions || [];
                region.replaceChildren(new Option(t("Alle Regionen"), ""), ...regions.map(r => new Option(r.name, r.id)));
                region.hidden = !regions.length;
                if (regions.some(r => r.id === oldRegion)) region.value = oldRegion;
                el("Results").hidden = el("Modes").hidden = !index.length;
                el("Empty").hidden = Boolean(index.length);
                notice(data.summary?.unreadable ? t("Nicht lesbare Datensätze werden ausgelassen ({count}).", { count: number(data.summary.unreadable) }) : "");
                filter();
            } catch (error) {
                if (controller === request && !controller.signal.aborted) notice(error.message || t("Lager konnten nicht geladen werden."));
            } finally {
                if (controller === request) {
                    el("Progress").hidden = el("Cancel").hidden = true;
                    el("Reload").hidden = false;
                    request = null;
                }
            }
        }
        function cancel() {
            if (!request) return;
            request.abort();
            request = null;
            el("Progress").hidden = el("Cancel").hidden = true;
            el("Reload").hidden = false;
            notice(t("Suche abgebrochen."));
        }
        function markStale(reason = "world") {
            stale = reason;
            details.close();
            for (const button of el("Item").querySelectorAll("button")) button.disabled = true;
            if (mapped && index.length) renderLocations();
            notice("");
        }
        el("Map").addEventListener("map-world-changed", event => markStale(event.detail?.mapChanged ? "map" : "world"));
        // Catch up to an already newer snapshot without expiring the other map again.
        el("Reload").onclick = () => reload(stale !== "map");
        el("Cancel").onclick = cancel;
        el("ListButton").onclick = () => changeMode(false);
        el("MapButton").onclick = () => changeMode(true);
        el("Clear").onclick = () => { clearFilters(); filter(); input.focus(); };
        el("Copy").onclick = () => {
            if (active) copyTextToClipboard(["x", "y", "z"].map(axis => active.row.position[axis]).join(" "));
        };
        el("Back").onclick = () => {
            const target = mapped ? el("Map") : el("Rows").querySelector('[aria-pressed="true"]');
            target?.focus();
        };
        for (const control of [kind, filled, radius, region]) control.onchange = filter;
        function changeDimension() {
            if (mapped && previousDimension !== "") previousDimension = dimension.value;
            filter();
        }
        dimension.onchange = changeDimension;
        input.addEventListener("input", () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(filter); });
        for (const [id, delta] of [["Next", 1], ["Prev", -1]]) {
            el(id).onclick = () => {
                page += delta;
                active = results[page * PAGE];
                renderLocations();
                renderDetail();
                el("Rows").firstElementChild?.focus();
            };
        }
        return {
            activate() {
                el("World").textContent = getWorld().label;
                if (!snapshot) { reload(); return; }
                const previousPlayer = player?.player_key;
                updatePlayers();
                // Returning to the tab is not a new search. Only a different
                // player changes distances, ordering and the radius filter.
                if (previousPlayer !== player?.player_key) filter();
                else renderLocations();
            },
            deactivate() { cancel(); details.close(); map.deactivate(); },
            refreshIcons() {
                // Preserve the inspected slot, keyboard focus and map viewport.
                for (const visual of document.querySelectorAll("#storagePanel .storage-icon, .storage-inspector .storage-icon")) {
                    visual.replaceWith(icon(iconItems.get(visual)));
                }
            },
            reset,
            hasScan: () => Boolean(snapshot),
            observeWorldStatus(data, { worldPath, startedAt } = {}) {
                if (!snapshot || request || stale || worldPath !== getWorld().path || !Number.isFinite(startedAt) || startedAt < loadedAt) return;
                if (data?.world_fingerprint && data.world_fingerprint !== snapshot.world_revision) markStale();
            },
        };
    }

    window.MCBEStorage = { create, indexRows, search };
}());
