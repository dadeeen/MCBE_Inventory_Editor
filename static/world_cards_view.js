(function () {
    "use strict";

    const t = window.t || ((text, params) => String(text).replace(/\{(\w+)\}/g, (m, k) => (params && k in params ? String(params[k]) : m)));

    function escapeHtml(value) {
        if (window.MCBEHtmlUtils?.escapeHtml) return window.MCBEHtmlUtils.escapeHtml(value ?? "");
        return String(value ?? "")
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
            .replaceAll('"', "&quot;")
            .replaceAll("'", "&#039;");
    }

    function worldCountText({ visibleCount = 0, allCount = 0, query = "" } = {}) {
        if (query) return t("{visible} von {all} Welten sichtbar", { visible: visibleCount, all: allCount });
        return allCount === 1 ? t("1 Welt gefunden") : t("{count} Welten gefunden", { count: allCount });
    }

    function emptyWorldsHtml(query = "") {
        return query
            ? `<strong>${t("Keine Treffer für „{query}“", { query: escapeHtml(query) })}</strong><span>${t("Suche nach Weltname, Ordner, Quelle oder Pfad. Entferne den Filter, um alle Welten zu sehen.")}</span>`
            : `<strong>${t("Keine Welten automatisch gefunden")}</strong>`
                + `<span>${t("Liegt deine Welt an einem eigenen Ort (verschoben, NAS, OneDrive, Serverkopie)? Dann füge den Ordner als Suchbereich hinzu.")}</span>`;
    }

    function worldSearchStatusHtml(title, message) {
        return `<strong>${escapeHtml(title)}</strong><span>${escapeHtml(message)}</span>`;
    }

    function distinctFolder(world) {
        const folder = world.folder || world.path || "";
        return folder === world.name ? "" : folder;
    }

    function worldCardsHtml(worlds = [], {
        selectedPath = "",
        tabStopPath = selectedPath,
        loadedWorldPath = "",
        isDirty = false,
        groupBySource = true,
        sourceLabelForWorld = () => t("Suchergebnis"),
        formatModified = () => t("unbekannt"),
    } = {}) {
        const focusPath = worlds.some(world => world.path === tabStopPath)
            ? tabStopPath
            : worlds[0]?.path;
        const nameCounts = new Map();
        worlds.forEach(world => {
            const name = world.name || t("Unbenannte Welt");
            nameCounts.set(name, (nameCounts.get(name) || 0) + 1);
        });
        // Keep the global name/date order across sources. Only the explicit
        // source sort splits the results into separate groups.
        const sources = new Map(worlds.map(world => [world, sourceLabelForWorld(world)]));
        const showSource = !groupBySource && new Set(sources.values()).size > 1;
        const groups = new Map();
        worlds.forEach(world => {
            const key = showSource ? t("Gefundene Welten") : sources.get(world);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(world);
        });

        return Array.from(groups.entries()).map(([source, groupWorlds]) => {
            const heading = showSource ? t("Welt") : source;
            const showFolder = groupWorlds.some(distinctFolder);
            const count = groupWorlds.length === 1 ? t("1 Welt") : t("{count} Welten", { count: groupWorlds.length });
            const cards = groupWorlds.map(world => {
                const isSelected = selectedPath === world.path;
                const isLoaded = Boolean(loadedWorldPath && world.path === loadedWorldPath);
                const hasUnsavedChanges = isDirty && isLoaded;
                const name = world.name || t("Unbenannte Welt");
                const folder = distinctFolder(world);
                // Keep arrow-key announcements brief. The folder disambiguates
                // duplicate names; the selected state is provided by ARIA.
                const accessibleName = [name,
                    nameCounts.get(name) > 1 ? folder || world.path : "",
                    isLoaded ? t("Geladen") : "",
                    hasUnsavedChanges ? t("Ungespeichert") : "",
                ].filter(Boolean).join(" · ");
                const modified = formatModified(world);
                const sourceName = showSource ? escapeHtml(sources.get(world)) : "";
                const description = [sourceName, escapeHtml(t("zuletzt geändert {when}", { when: modified }))].filter(Boolean).join(" · ");
                return `<button class="world-card${isSelected ? " selected" : ""}" type="button" role="option" aria-selected="${isSelected}" tabindex="${world.path === focusPath ? "0" : "-1"}" data-world-path="${escapeHtml(world.path || "")}" aria-label="${escapeHtml(accessibleName)}" aria-description="${description}" title="${escapeHtml(world.path || "")}">
                    <span class="world-card-main">
                        <span class="world-card-name">
                            <strong title="${escapeHtml(name)}">${escapeHtml(name)}</strong>
                            <span class="world-card-badges">
                                ${isLoaded ? `<span class="world-card-loaded">${t("Geladen")}</span>` : ""}
                                ${isSelected && !isLoaded ? `<span class="world-card-action">${t("Ausgewählt")}</span>` : ""}
                                ${hasUnsavedChanges ? `<span class="world-card-dirty">${t("Ungespeichert")}</span>` : ""}
                            </span>
                        </span>
                        ${showFolder ? `<code>${escapeHtml(folder || "–")}</code>` : ""}
                        ${showSource ? `<span class="world-card-source" title="${sourceName}">${sourceName}</span>` : ""}
                        <small>${escapeHtml(modified)}</small>
                    </span>
                </button>`;
            }).join("");
            return `<section class="world-source-group${showFolder ? " has-folders" : ""}${showSource ? " has-sources" : ""}" role="group" aria-label="${escapeHtml(source)}">
                <div class="world-source-title" aria-hidden="true">
                    <span title="${escapeHtml(heading)}">${escapeHtml(heading)}${groups.size > 1 ? ` · ${count}` : ""}</span>
                    ${showFolder ? `<span class="world-folder-heading">${t("Ordner")}</span>` : ""}
                    ${showSource ? `<span class="world-source-heading">${t("Quelle")}</span>` : ""}
                    <span>${t("Zuletzt geändert")}</span>
                </div>
                ${cards}
            </section>`;
        }).join("");
    }

    function worldDiagnosticsHtml(scanData = {}, scanRootKindLabel = () => t("Suchbereich")) {
        const roots = Array.isArray(scanData.scan_roots) ? scanData.scan_roots : [];
        if (!roots.length) return "";
        const total = Array.isArray(scanData.worlds) ? scanData.worlds.length : 0;
        const issues = roots.filter(root => !["ok", "missing", "disabled"].includes(root.status)).length;
        const rows = roots.map(root => {
            const ok = root.status === "ok" && root.world_count > 0;
            const muted = root.status === "disabled" || root.status === "missing" || (root.status === "ok" && !root.world_count);
            const icon = ok ? "✓" : (muted ? "·" : "!");
            const cls = ok ? "ok" : (muted ? "muted" : "warn");
            const label = root.kind === "user-root" && root.label && root.label !== "Eigener Suchort"
                ? root.label
                : scanRootKindLabel(root.kind);
            const rootCount = root.world_count || 0;
            const rootCountText = rootCount === 1 ? t("1 Welt") : t("{count} Welten", { count: rootCount });
            const detail = `${rootCountText} · ${root.message || root.status || t("geprüft")}`;
            return `<div class="diagnostic-row ${cls}"><span>${icon}</span><div><strong>${escapeHtml(label)}</strong><small>${escapeHtml(detail)}</small><code>${escapeHtml(root.path || "")}</code></div></div>`;
        }).join("");
        const issueText = issues ? ` · ${issues === 1 ? t("1 Hinweis") : t("{count} Hinweise", { count: issues })}` : "";
        const totalText = total === 1 ? t("1 Welt") : t("{count} Welten", { count: total });
        return `<div class="diagnostic-title">${t("Automatische Suche: {worlds} gefunden · {dirs} Ordner geprüft{issues}", { worlds: totalText, dirs: scanData.checked_dirs || 0, issues: issueText })}</div>${rows}`;
    }

    function applyWorldCardsRender({ worldList, emptyEl, worldCountHint } = {}, worlds = [], {
        allCount = worlds.length,
        query = "",
        selectedPath = "",
        tabStopPath = selectedPath,
        loadedWorldPath = "",
        isDirty = false,
        groupBySource = true,
        sourceLabelForWorld = () => t("Suchergebnis"),
        formatModified = () => t("unbekannt"),
    } = {}) {
        if (!worldList) return false;
        worldList.innerHTML = "";
        // Keep the search and selection controls in place even at zero matches.
        worldList.toggleAttribute?.("data-has-worlds", allCount > 0);
        if (worldCountHint) worldCountHint.textContent = worldCountText({ visibleCount: worlds.length, allCount, query });
        if (!worlds.length) {
            if (emptyEl) {
                emptyEl.innerHTML = emptyWorldsHtml(query);
                emptyEl.style.display = "flex";
            }
            return true;
        }
        if (emptyEl) emptyEl.style.display = "none";
        worldList.innerHTML = worldCardsHtml(worlds, {
            selectedPath,
            tabStopPath,
            loadedWorldPath,
            isDirty,
            groupBySource,
            sourceLabelForWorld,
            formatModified,
        });
        return true;
    }

    // Keep the click target and its focus intact between the two clicks.
    function applyWorldCardSelection(cards, selectedCard) {
        cards.forEach(card => {
            const selected = card === selectedCard;
            card.tabIndex = selected ? 0 : -1;
            if (card.getAttribute("aria-selected") === String(selected)) return;
            card.setAttribute("aria-selected", String(selected));
            card.classList.toggle("selected", selected);
            if (card.querySelector(".world-card-loaded")) return;
            if (selected) {
                const badge = card.ownerDocument.createElement("span");
                badge.className = "world-card-action";
                badge.textContent = t("Ausgewählt");
                card.querySelector(".world-card-badges").prepend(badge);
            } else {
                card.querySelector(".world-card-action")?.remove();
            }
        });
    }

    function applyWorldDiagnostics(worldDiagnostics, scanData = {}, scanRootKindLabel = () => t("Suchbereich")) {
        if (!worldDiagnostics) return false;
        const roots = Array.isArray(scanData?.scan_roots) ? scanData.scan_roots : [];
        if (!roots.length) {
            worldDiagnostics.style.display = "none";
            worldDiagnostics.innerHTML = "";
            return true;
        }
        const wasExpanded = worldDiagnostics.classList.contains("expanded");
        worldDiagnostics.innerHTML = worldDiagnosticsHtml(scanData, scanRootKindLabel);
        worldDiagnostics.classList.toggle("expanded", wasExpanded);
        worldDiagnostics.classList.toggle("collapsed", !wasExpanded);
        worldDiagnostics.style.display = "block";
        return true;
    }

    window.MCBEWorldCardsView = {
        applyWorldCardSelection,
        applyWorldCardsRender,
        applyWorldDiagnostics,
        worldCountText,
        emptyWorldsHtml,
        worldSearchStatusHtml,
        worldCardsHtml,
        worldDiagnosticsHtml,
    };
}());
