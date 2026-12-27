(function () {
    "use strict";

    const t = window.t;
    const slotLabel = slot => t("Slot {slot}", { slot: slot + 1 });
    const quantity = item => item.count > 1 ? " × " + item.count : "";
    const percent = d => Math.round(d.remaining * 100 / d.max);
    const level = window.MCBEVillagerModel.tradeLevel;
    function create({ loadItem, inspector, itemTitle, itemLabel, icon, node, button, markStale, getWorld }) {
        let request, observer;
        function cancel() {
            request?.abort();
            request = null;
        }
        function close() {
            cancel();
            inspector.hideStorage();
        }
        function clear() {
            close();
            observer?.disconnect();
            observer = null;
        }
        function enchantment(ench, snapshot) {
            const names = snapshot.enchantment_names?.[ench.id];
            return names ? window.MCBEI18n.localizedPair(...names).primary : "#" + ench.id;
        }
        function meter(d) {
            const bar = node("progress", "storage-durability");
            bar.max = d.max;
            bar.value = d.remaining;
            bar.classList.toggle("low", percent(d) <= 20);
            bar.setAttribute("aria-label", t("Resthaltbarkeit"));
            bar.title = d.remaining + " / " + d.max;
            return bar;
        }
        function overview(target, item, data, snapshot) {
            const list = node("dl", "storage-properties");
            function field(label, value) {
                if (value) list.append(node("dt", "", label), node("dd", "", value));
            }
            if (item.custom_name) field(t("Gegenstand"), itemLabel(item));
            if (item.durability) {
                const d = item.durability;
                field(t("Resthaltbarkeit"), d.remaining + " / " + d.max + " · " + percent(d) + " %");
                list.append(meter(d));
            } else if (item.damage) field(t("Datenwert"), String(item.damage));
            if (data.trim) field(t("Rüstungsbesatz"), data.trim.filter(Boolean).join(" · "));
            field(t("Farbe"), data.color);
            if (list.childElementCount) target.append(list);
            if (item.enchantments?.length) {
                target.append(node("h3", "", t("Verzauberungen")));
                for (const ench of item.enchantments) {
                    const line = node("div", "storage-enchantment");
                    line.append(node("span", "", enchantment(ench, snapshot)), node("b", "storage-chip-level", level(ench.level)));
                    target.append(line);
                }
            }
            if (item.enchantments_incomplete) target.append(node("p", "hint-text", t("Verzauberungen teilweise unlesbar. Siehe NBT-Baum.")));
            if (data.lore?.length) {
                target.append(node("h3", "", t("Beschreibung")), node("p", "storage-lore", data.lore.join("\n")));
            }
            if (data.text_incomplete) target.append(node("p", "hint-text", t("Name oder Beschreibung gekürzt oder unlesbar. Siehe NBT-Baum.")));
            const special = data.special_item;
            if (special?.kind === "book" && !special.data) target.append(node("p", "hint-text", special.reason));
            if (special?.kind === "book" && special.data) {
                const { title, author, pages } = special.data;
                if (title || author) target.append(node("h3", "", [title, author].filter(Boolean).join(" · ")));
                for (const [i, page] of pages.entries()) {
                    const part = node("details", "storage-page");
                    part.append(node("summary", "", t("Seite {number}", { number: i + 1 })), node("p", "", page.text));
                    target.append(part);
                }
            }
            if (item.contents?.length) {
                target.append(node("h3", "", t("Behälterinhalt")));
                const grid = node("div", "storage-contents");
                const bySlot = new Map(item.contents.map(child => [child.slot, child]));
                const shulker = item.name.endsWith("shulker_box");
                const description = node("p", "hint-text");
                for (let i = 0; i < (shulker ? 27 : item.contents.length); i++) {
                    const child = shulker ? bySlot.get(i) : item.contents[i];
                    if (!child) { grid.append(node("span")); continue; }
                    const name = [slotLabel(child.slot), itemTitle(child) + quantity(child),
                        ...(child.enchantments || []).map(e => enchantment(e, snapshot) + " " + level(e.level))].join(" · ");
                    const cell = button("", () => { description.textContent = name; });
                    cell.title = name;
                    cell.classList.toggle("enchanted", !!child.enchantments?.length);
                    cell.setAttribute("aria-label", name);
                    cell.append(icon(child));
                    if (child.count > 1) cell.append(node("b", "", String(child.count)));
                    grid.append(cell);
                }
                target.append(grid, description);
            }
            const id = node("div", "storage-item-id");
            id.append(node("span", "", t("Item-ID")), node("code", "", item.name));
            target.append(id);
        }

        // Keep one line of badges. The complete list is also keyboard-accessible via Details.
        function badges(info, item, snapshot, trigger, matches) {
            const inside = item.contents?.length;
            const strip = node("div", inside ? "storage-inside" : "storage-enchants");
            const tags = [];
            for (const child of item.contents || []) {
                const tag = node("span", matches(child) ? "match" : "");
                tag.title = itemTitle(child) + quantity(child);
                tag.append(icon(child), node("span", "", "× " + child.count));
                tags.push(tag);
            }
            if (inside) tags.sort((a, b) => Number(b.classList.contains("match")) - Number(a.classList.contains("match")));
            else for (const ench of item.enchantments || []) {
                tags.push(node("span", "storage-chip-level", enchantment(ench, snapshot) + " " + level(ench.level)));
            }
            if (!tags.length) return;
            const more = button("storage-chip-level storage-extra", () => trigger.click());
            more.disabled = trigger.disabled;
            // Keep the overflow icons in the DOM so a late resource pack refreshes them too.
            const candidates = tags.slice(0, 10);
            strip.append(...candidates, more);
            info.append(strip);
            function fit() {
                if (!strip.clientWidth) return;
                for (const tag of candidates) tag.hidden = false;
                for (let i = candidates.length; i >= 0; i--) {
                    if (i < candidates.length) candidates[i].hidden = true;
                    more.hidden = i === tags.length;
                    more.textContent = more.hidden ? "" : "+" + (tags.length - i);
                    if (strip.scrollWidth <= strip.clientWidth) break;
                }
            }
            fit();
            observer = new ResizeObserver(fit);
            observer.observe(strip);
        }
        function select({ info, row, item, snapshot, stale, inspect, title, matches }) {
            cancel();
            observer?.disconnect();
            observer = null;
            const line = node("div", "storage-item-heading");
            const text = node("span");
            const subtitle = node("small", "", slotLabel(item.slot) + " · ");
            if (item.durability) {
                subtitle.append(node("span", "storage-wear-label", t("Resthaltbarkeit")), meter(item.durability), node("span", "", percent(item.durability) + " %"));
            } else subtitle.append(node("span", "storage-id", item.name));
            text.append(node("strong", "", itemTitle(item) + quantity(item)), subtitle);
            const trigger = button("btn btn-secondary btn-sm", () => open(item));
            trigger.id = "storageItemDetails";
            trigger.textContent = t("Details");
            trigger.setAttribute("aria-haspopup", "dialog");
            trigger.disabled = !!stale;
            line.append(icon(item), text, trigger);
            info.append(line);
            badges(info, item, snapshot, trigger, matches);

            async function open(chosen, navigating = false) {
                if (request || trigger.disabled) return;
                info.querySelector('[role="alert"]')?.remove();
                const current = new AbortController();
                request = current;
                const path = getWorld().path;
                const { world_revision, map_revision } = snapshot;
                const position = chosen.slot >= 27 ? row.pair : row.position;
                const slot = chosen.slot % 27;
                const status = document.getElementById("itemInspectorCopyStatus");
                if (navigating) status.textContent = t("Wird geladen …");
                else trigger.setAttribute("aria-busy", "true");
                try {
                    const data = await loadItem({ world_path: path, world_revision, map_revision, dimension: row.dimension, ...position, slot }, { signal: current.signal });
                    if (request !== current || path !== getWorld().path) return;
                    if (data.code === "world_changed_while_reading" || (data.success && (data.world_revision !== world_revision || data.map_revision !== map_revision))) {
                        markStale(data.map_revision_changed || data.world_revision === world_revision ? "map" : "world");
                        return;
                    }
                    const detail = data.item;
                    if (!data.success || !detail?.nbt_view || detail.name !== chosen.name || detail.count !== chosen.count || detail.slot !== slot) {
                        throw new Error(t("Item-Details konnten nicht geladen werden."));
                    }
                    request = null;
                    if (navigating) inspect(chosen);
                    const index = row.items.indexOf(chosen);
                    inspector.showStorage({ ...chosen, ...detail }, {
                        title: (detail.display_name || itemTitle(chosen)) + quantity(chosen),
                        location: title + " · " + slotLabel(chosen.slot),
                        icon: icon(chosen), trigger: document.getElementById("storageItemDetails"),
                        render: target => overview(target, chosen, detail, snapshot),
                        onClose: cancel,
                        canStep: delta => Boolean(row.items[index + delta]),
                        step: delta => { if (row.items[index + delta]) open(row.items[index + delta], true); },
                    });
                } catch {
                    if (current.signal.aborted) return;
                    const error = t("Item-Details konnten nicht geladen werden.");
                    if (navigating) status.textContent = error;
                    else {
                        const warning = node("small", "hint-text", error);
                        warning.setAttribute("role", "alert");
                        if (!info.querySelector('[role="alert"]')) info.append(warning);
                    }
                } finally {
                    trigger.removeAttribute("aria-busy");
                    if (request === current) request = null;
                }
            }
        }
        return { select, close, clear };
    }
    window.MCBEStorageItem = { create };
}());
