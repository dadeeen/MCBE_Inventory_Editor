(function () {
    "use strict";

    const t = window.t || ((text, params) => String(text).replace(/\{(\w+)\}/g, (m, k) => (params && k in params ? String(params[k]) : m)));
    const WORLD_FOLDER_PICKER_STATUS_KEY = "world-folder-picker";
    const WORLD_FOLDER_OPEN_STATUS_KEY = "world-folder-open";

    function sourceLabelForWorld(world) {
        const systemLabels = {
            "configured-root": t("Konfigurierter Welt-Root"),
            "docker-root": t("Docker-Weltenordner"),
            "minecraft-default": t("Minecraft-Standardordner"),
            "manual-root": t("Manueller Suchbereich"),
        };
        if (systemLabels[world?.source_kind]) return systemLabels[world.source_kind];
        if (world?.source_kind === "user-root" && world?.source_label === "Eigener Suchort") return t("Eigener Suchort");
        return world?.source_label || t("Suchbereich");
    }

    function formatModified(world) {
        const ts = Number(world?.modified_ts || 0);
        const date = new Date(ts * 1000);
        if (ts <= 0 || !Number.isFinite(date.getTime())) return t("unbekannt");
        const options = { dateStyle: "short", timeStyle: "short" };
        return window.MCBEI18n?.formatDate?.(date, options) || date.toLocaleString(undefined, options);
    }

    function worldSearchText(world) {
        return [world?.name, world?.folder, world?.path, world?.source_label, world?.source_kind]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
    }

    function compareWorldName(a, b) {
        const left = String(a.name || a.folder || "");
        const right = String(b.name || b.folder || "");
        return window.MCBEI18n?.compare?.(left, right) ?? left.localeCompare(right, undefined, { sensitivity: "base" });
    }

    function filterWorlds(worlds, { query = "", sort = "recent" } = {}) {
        const all = Array.isArray(worlds) ? worlds.slice() : [];
        const normalizedQuery = String(query || "").trim().toLowerCase();
        const filtered = normalizedQuery ? all.filter(world => worldSearchText(world).includes(normalizedQuery)) : all;
        filtered.sort((a, b) => {
            if (sort === "name") return compareWorldName(a, b);
            if (sort === "source") {
                const leftSource = sourceLabelForWorld(a);
                const rightSource = sourceLabelForWorld(b);
                const sourceCompare = window.MCBEI18n?.compare?.(leftSource, rightSource)
                    ?? leftSource.localeCompare(rightSource, undefined, { sensitivity: "base" });
                if (sourceCompare !== 0) return sourceCompare;
                return compareWorldName(a, b);
            }
            return (Number(b.modified_ts || 0) - Number(a.modified_ts || 0))
                || String(a.name || "").localeCompare(String(b.name || ""), undefined, { sensitivity: "base" });
        });
        return filtered;
    }



    function createWorldBrowserController({
        elements = {},
        getLastWorldScan = () => null,
        getLastRenderedWorlds = () => [],
        setLastRenderedWorlds = () => {},
        getSelectedWorld = () => null,
        getWorldPath = () => "",
        getWorldPathInputValue = () => "",
        getIsDirty = () => false,
        getPlayers = () => [],
        getScanSummary = () => "",
        getWorldName = () => "-",
        setLastWorldScan = () => {},
        updateSelectedWorld = () => {},
        clearLoadError = () => {},
        updateAutoPathHint = () => {},
        buildErrorMessage = (data, fallback) => data?.error || fallback,
        logStatus = () => {},
        showToast = () => {},
        copyTextToClipboard = () => {},
        parseJsonResponse = response => response.json(),
        withCsrf = () => ({}),
        appConfig = {},
        loadWorldFromInput = () => {},
        getIsLoading = () => false,
    } = {}) {
        const {
            worldPathInput = null,
            worldPicker = null,
            worldList = null,
            refreshButton = null,
            searchInput = null,
            sortSelect = null,
            countHint = null,
            diagnosticsPanel = null,
            diagnosticsToggleButton = null,
            copySelectedPathButton = null,
            openSelectedWorldButton = null,
            scanLoading = null,
            scanWarning = null,
            scanEmpty = null,
            loadButton = null,
            browseButton = null,
            manualToggleButton = null,
            manualPanel = null,
            copyDiagnosticsButton = null,
            copyPlayerDiagnosticsButton = null,
        } = elements;

        let scanRequestId = 0;
        let isOpeningFolder = false;
        let renderedWorldOrder = "";
        let worldTypeahead = "";
        let worldTypeaheadAt = 0;

        function setLoadingState(isLoading) {
            if (scanLoading) scanLoading.style.display = isLoading ? "block" : "none";
            if (isLoading && scanEmpty) {
                scanEmpty.style.display = "none";
                scanEmpty.innerHTML = "";
            }
            if (isLoading && scanWarning) {
                scanWarning.style.display = "none";
                scanWarning.textContent = "";
            }
        }

        function showScanEmpty(title, body) {
            if (!scanEmpty) return;
            scanEmpty.innerHTML = window.MCBEWorldCardsView.worldSearchStatusHtml(title, body);
            scanEmpty.style.display = "flex";
        }

        async function openPathInFileManager(path) {
            if (!path || isOpeningFolder) return;
            isOpeningFolder = true;
            const previousLabel = openSelectedWorldButton?.textContent;
            if (openSelectedWorldButton) {
                openSelectedWorldButton.textContent = t("Öffne Ordner…");
                openSelectedWorldButton.setAttribute("aria-busy", "true");
                // Keep native disabled state owned by the world-status view.
                // A late response must not re-enable a cleared/Docker selection.
                openSelectedWorldButton.setAttribute("aria-disabled", "true");
            }
            logStatus(t("Öffne Ordner…"), "running", { key: WORLD_FOLDER_OPEN_STATUS_KEY });
            try {
                const res = await fetch("/api/open_folder", {
                    method: "POST",
                    headers: withCsrf(),
                    body: JSON.stringify({ path })
                });
                const data = await parseJsonResponse(res);
                if (res.ok !== false && data?.success === true) {
                    // The API confirms the launch request, not OS window focus.
                    logStatus(t("Ordner an den Dateimanager übergeben: {path}", { path }), "info", { key: WORLD_FOLDER_OPEN_STATUS_KEY });
                    showToast(t("Ordner wird im Dateimanager geöffnet. Verdeckte Fenster findest du über die Taskleiste oder das Dock."), "info", 8000);
                } else {
                    const msg = buildErrorMessage(data, t("Ordner konnte nicht geöffnet werden."));
                    logStatus(msg, "error", { key: WORLD_FOLDER_OPEN_STATUS_KEY });
                    showToast(msg, "error", 5000);
                }
            } catch (e) {
                const msg = t("Ordner konnte nicht geöffnet werden: {error}", { error: e?.message || t("Verbindungsfehler") });
                logStatus(msg, "error", { key: WORLD_FOLDER_OPEN_STATUS_KEY });
                showToast(msg, "error", 5000);
            } finally {
                isOpeningFolder = false;
                if (openSelectedWorldButton) {
                    openSelectedWorldButton.textContent = previousLabel;
                    openSelectedWorldButton.removeAttribute("aria-busy");
                    openSelectedWorldButton.removeAttribute("aria-disabled");
                }
            }
        }

        function renderWorldCards(worlds = []) {
            if (!worldList) return;
            const activeElement = worldList.ownerDocument?.activeElement;
            const hadListFocus = Boolean(activeElement && worldList.contains?.(activeElement));
            const focusedPath = hadListFocus ? activeElement.dataset?.worldPath : "";
            const previousScrollTop = worldList.scrollTop || 0;
            const nextWorldOrder = JSON.stringify(worlds.map(world => world.path));
            const sameResults = nextWorldOrder === renderedWorldOrder;
            const scan = getLastWorldScan();
            const allCount = Array.isArray(scan?.worlds) ? scan.worlds.length : worlds.length;
            const query = (searchInput?.value || "").trim();
            setLastRenderedWorlds(worlds);
            const selectedWorld = getSelectedWorld();
            const rendered = window.MCBEWorldCardsView.applyWorldCardsRender({
                worldList,
                emptyEl: scanEmpty,
                worldCountHint: countHint,
            }, worlds, {
                allCount,
                query,
                selectedPath: selectedWorld?.path || "",
                tabStopPath: focusedPath || selectedWorld?.path || "",
                loadedWorldPath: getWorldPath(),
                isDirty: Boolean(getIsDirty()),
                groupBySource: sortSelect?.value === "source",
                sourceLabelForWorld,
                formatModified,
            });
            if (!rendered) return;
            renderedWorldOrder = nextWorldOrder;
            // Selecting a result only updates its selected state. Keep the
            // reader's place; a different filter/order starts at the top.
            worldList.scrollTop = sameResults ? previousScrollTop : 0;
            const cards = Array.from(worldList.querySelectorAll("[data-world-path]"));
            if (!cards.length) {
                if (hadListFocus) searchInput?.focus({ preventScroll: true });
                return;
            }
            const worldsByPath = new Map(worlds.map(world => [world.path, world]));
            let firstClick = null;
            const focusCard = (card, preventScroll = false) => {
                cards.forEach(option => { option.tabIndex = option === card ? 0 : -1; });
                card?.focus({ preventScroll });
            };
            cards.forEach((el, index) => {
                el.addEventListener("focus", () => {
                    cards.forEach(option => { option.tabIndex = option === el ? 0 : -1; });
                });
                el.addEventListener("keydown", event => {
                    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
                    let nextIndex = index;
                    if (event.key === "ArrowDown") nextIndex = Math.min(index + 1, cards.length - 1);
                    else if (event.key === "ArrowUp") nextIndex = Math.max(index - 1, 0);
                    else if (event.key === "Home") nextIndex = 0;
                    else if (event.key === "End") nextIndex = cards.length - 1;
                    else if (event.key.length === 1 && event.key !== " ") {
                        const now = Date.now();
                        const character = event.key.toLocaleLowerCase();
                        worldTypeahead = now - worldTypeaheadAt > 700 ? character : worldTypeahead + character;
                        worldTypeaheadAt = now;
                        const prefix = [...worldTypeahead].every(value => value === character)
                            ? character : worldTypeahead;
                        const start = prefix.length > 1 ? index : index + 1;
                        for (let offset = 0; offset < cards.length; offset += 1) {
                            const candidateIndex = (start + offset) % cards.length;
                            const candidate = worldsByPath.get(cards[candidateIndex].dataset.worldPath);
                            const name = String(candidate?.name || candidate?.folder || "").toLocaleLowerCase();
                            if (name.startsWith(prefix)) {
                                nextIndex = candidateIndex;
                                break;
                            }
                        }
                    } else return; // Native Enter/Space activates the option; Tab leaves the list.
                    if (event.key.length !== 1) worldTypeahead = "";
                    event.preventDefault();
                    focusCard(cards[nextIndex]);
                });
                el.addEventListener("click", event => {
                    if (getIsLoading() || !worldList.contains(el)) return;
                    const selected = worldsByPath.get(el.dataset.worldPath);
                    if (!selected) return;
                    // Use the browser's click count, but never combine clicks across rows or rescans.
                    if (event.detail === 2) {
                        const sameRow = firstClick === el;
                        firstClick = null;
                        if (sameRow && getSelectedWorld()?.path === selected.path && getWorldPathInputValue() === selected.path) {
                            loadButton?.click();
                        }
                        return;
                    }
                    firstClick = event.detail === 1 ? el : null;
                    // The next load clears the previous error. Removing it here moves the second click.
                    updateSelectedWorld(selected);
                    window.MCBEWorldCardsView.applyWorldCardSelection(cards, el);
                    logStatus(t("Welt ausgewählt. Mit Doppelklick oder „Welt laden“ öffnen."), "info");
                });
            });
            if (hadListFocus) {
                focusCard(cards.find(card => card.dataset.worldPath === focusedPath)
                    || cards.find(card => card.tabIndex === 0) || cards[0], sameResults);
            }
        }

        function renderFilteredWorlds() {
            renderWorldCards(filterWorlds(getLastWorldScan()?.worlds, {
                query: searchInput?.value || "",
                sort: sortSelect?.value || "recent",
            }));
        }

        function renderWorldDiagnostics(scanData) {
            window.MCBEWorldCardsView.applyWorldDiagnostics(diagnosticsPanel, scanData, window.MCBEScanPathsView.scanRootKindLabel);
        }

        function buildWorldDiagnosticsText({ appConfig: diagnosticsAppConfig = appConfig } = {}) {
            return window.MCBEPlayerDiagnostics.buildWorldDiagnosticsText({
                appConfig: diagnosticsAppConfig,
                scan: getLastWorldScan() || {},
                scanSummary: getScanSummary(),
                selectedWorld: getSelectedWorld(),
                players: getPlayers(),
                worldName: getWorldName() || getSelectedWorld()?.name || "-",
                worldPath: getWorldPath() || getSelectedWorld()?.path || "-",
            });
        }

        function buildPlayersDiagnosticsText() {
            return window.MCBEPlayerDiagnostics.buildPlayersDiagnosticsText({
                scanSummary: getScanSummary(),
                players: getPlayers(),
                worldName: getWorldName() || getSelectedWorld()?.name || "-",
                worldPath: getWorldPath() || getSelectedWorld()?.path || "-",
                selectedWorld: getSelectedWorld(),
            });
        }



        function selectManualPath() {
            const path = (worldPathInput?.value || "").trim();
            const previous = getSelectedWorld()?.path || "";
            if (path === previous) return;
            const match = getLastWorldScan()?.worlds?.find(world => world.path === path);
            const world = path ? match || { path, name: t("Manueller Pfad"), folder: path } : null;
            updateSelectedWorld(world, { fromManual: !match });
            // Only refresh rows when the selection enters or leaves the list.
            const rows = getLastRenderedWorlds();
            if (rows.some(row => row.path === previous || row.path === path)) renderWorldCards(rows);
        }

        async function browseWorldFolder() {
            clearLoadError();
            const pickerStatus = (message, type = "") => logStatus(message, type, {
                key: WORLD_FOLDER_PICKER_STATUS_KEY,
            });
            pickerStatus(t("Öffne Ordnerauswahl..."), "running");
            try {
                const res = await fetch("/api/pick_folder", { method: "POST", headers: withCsrf() });
                const data = await parseJsonResponse(res);
                if (data.success && data.path) {
                    if (worldPathInput) worldPathInput.value = data.path;
                    selectManualPath();
                    pickerStatus(t("Welt-Ordner ausgewählt. Bereit zum Laden."), "info");
                } else if (data.error) {
                    pickerStatus(window.MCBEApiClient.errorMessageInContext(data, reason => t("Fehler: {error}", { error: reason })), "error");
                } else {
                    pickerStatus(t("Auswahl abgebrochen."), "");
                }
            } catch (e) {
                console.error("browseWorldFolder:", e);
                pickerStatus(t("Fehler beim Öffnen des Dialogs."), "error");
            }
        }

        function toggleManualWorldPanel() {
            if (!manualPanel) return;
            const show = manualPanel.style.display === "none" || !manualPanel.style.display;
            manualPanel.style.display = show ? "block" : "none";
            if (show) worldPathInput?.focus();
        }

        function handleWorldPathKeydown(event) {
            if (event.key !== "Enter" || event.isComposing) return;
            event.preventDefault();
            selectManualPath();
            loadButton?.click();
        }

        async function scanWorlds() {
            const requestId = ++scanRequestId;
            setLoadingState(true);
            try {
                const res = await fetch("/api/scan_worlds");
                const data = await parseJsonResponse(res);
                if (requestId !== scanRequestId) return;
                setLastWorldScan(data);
                // Let the renderer capture focus and scroll before replacing
                // the results. Clearing here loses both during a rescan.
                renderWorldDiagnostics(data);
                if (scanWarning && data.warnings && data.warnings.length) {
                    scanWarning.textContent = data.warnings.join(" ");
                    scanWarning.style.display = "block";
                }
                if (!data.success) {
                    if (worldPicker) worldPicker.style.display = "block";
                    renderWorldCards([]);
                    showScanEmpty(t("Weltsuche fehlgeschlagen"), buildErrorMessage(data, t("Unbekannter Fehler")));
                    if (countHint) countHint.textContent = t("Suche fehlgeschlagen");
                    updateAutoPathHint(t("Weltsuche fehlgeschlagen"), "error");
                    return;
                }
                const worlds = Array.isArray(data.worlds) ? data.worlds : [];
                if (worldPicker) worldPicker.style.display = "block";
                if (!worlds.length) {
                    updateAutoPathHint(t("Keine Welt gefunden · eigener Ort möglich"), "warning");
                    renderWorldCards([]);
                    return;
                }
                updateAutoPathHint(worlds.length === 1
                    ? t("1 Welt automatisch gefunden")
                    : t("{count} Welten automatisch gefunden", { count: worlds.length }), "info");

                if (!getSelectedWorld() && !String(worldPathInput?.value || "").trim() && worlds.length === 1) {
                    updateSelectedWorld(worlds[0]);
                    logStatus(t("Eine Welt wurde automatisch vorausgewählt. Laden bleibt bewusst manuell."), "info");
                }
                renderFilteredWorlds();
            } catch (e) {
                if (requestId !== scanRequestId) return;
                console.error("scanWorlds:", e);
                if (worldPicker) worldPicker.style.display = "block";
                const nextScan = { success: false, error: e?.message || t("Weltsuche nicht erreichbar") };
                setLastWorldScan(nextScan);
                renderWorldCards([]);
                showScanEmpty(
                    t("Weltsuche nicht erreichbar"),
                    t("Der lokale App-Server konnte die Suche nicht beantworten. Seite neu laden oder Konsole prüfen.")
                );
                renderWorldDiagnostics(nextScan);
                if (countHint) countHint.textContent = t("Suche nicht erreichbar");
                updateAutoPathHint(t("Weltsuche nicht erreichbar"), "error");
            } finally {
                if (requestId === scanRequestId) setLoadingState(false);
            }
        }

        function wire() {
            refreshButton?.addEventListener("click", scanWorlds);
            browseButton?.addEventListener("click", browseWorldFolder);
            manualToggleButton?.addEventListener("click", toggleManualWorldPanel);
            worldPathInput?.addEventListener("input", selectManualPath);
            worldPathInput?.addEventListener("keydown", handleWorldPathKeydown);
            loadButton?.addEventListener("click", loadWorldFromInput);
            copyDiagnosticsButton?.addEventListener("click", () => copyTextToClipboard(buildWorldDiagnosticsText(), t("Diagnose in die Zwischenablage kopiert.")));
            copyPlayerDiagnosticsButton?.addEventListener("click", () => copyTextToClipboard(buildPlayersDiagnosticsText(), t("Spieler-Diagnose in die Zwischenablage kopiert.")));
            searchInput?.addEventListener("input", renderFilteredWorlds);
            searchInput?.addEventListener("keydown", (event) => {
                const renderedWorlds = getLastRenderedWorlds();
                if (event.key === "Enter" && renderedWorlds.length === 1) {
                    event.preventDefault();
                    updateSelectedWorld(renderedWorlds[0]);
                    renderWorldCards(renderedWorlds);
                    loadButton?.focus();
                }
            });
            sortSelect?.addEventListener("change", renderFilteredWorlds);
            if (diagnosticsToggleButton && diagnosticsPanel) {
                diagnosticsToggleButton.addEventListener("click", () => {
                    const expand = !diagnosticsPanel.classList.contains("expanded");
                    diagnosticsPanel.classList.toggle("expanded", expand);
                    diagnosticsPanel.classList.toggle("collapsed", !expand);
                    diagnosticsToggleButton.setAttribute("aria-expanded", String(expand));
                    diagnosticsToggleButton.textContent = expand ? t("Suchdetails ausblenden") : t("Suchdetails");
                });
            }
            copySelectedPathButton?.addEventListener("click", () => {
                copyTextToClipboard(getSelectedWorld()?.path || "", t("Weltpfad kopiert."));
            });
            openSelectedWorldButton?.addEventListener("click", () => {
                openPathInFileManager(getSelectedWorld()?.path || "");
            });
        }

        return {
            buildPlayersDiagnosticsText,
            buildWorldDiagnosticsText,
            openPathInFileManager,
            renderFilteredWorlds,
            renderWorldCards,
            renderWorldDiagnostics,
            browseWorldFolder,
            scanWorlds,
            toggleManualWorldPanel,
            wire,
        };
    }

    function collectWorldBrowserElements(doc = document) {
        return {
            worldPathInput: doc.getElementById("worldPath"),
            worldPicker: doc.getElementById("worldPicker"),
            worldList: doc.getElementById("worldList"),
            refreshButton: doc.getElementById("btnRefreshWorlds"),
            searchInput: doc.getElementById("worldSearchInput"),
            sortSelect: doc.getElementById("worldSortSelect"),
            countHint: doc.getElementById("worldCountHint"),
            diagnosticsPanel: doc.getElementById("worldDiagnostics"),
            diagnosticsToggleButton: doc.getElementById("btnToggleDiagnostics"),
            copySelectedPathButton: doc.getElementById("btnCopySelectedWorldPath"),
            openSelectedWorldButton: doc.getElementById("btnOpenSelectedWorld"),
            scanLoading: doc.getElementById("worldScanLoading"),
            scanWarning: doc.getElementById("worldScanWarning"),
            scanEmpty: doc.getElementById("worldScanEmpty"),
            loadButton: doc.getElementById("btnLoad"),
            browseButton: doc.getElementById("btnBrowse"),
            manualToggleButton: doc.getElementById("btnToggleManualWorld"),
            manualPanel: doc.getElementById("manualWorldPanel"),
            copyDiagnosticsButton: doc.getElementById("btnCopyDiagnostics"),
            copyPlayerDiagnosticsButton: doc.getElementById("btnCopyPlayerDiagnostics"),
        };
    }

    function createInventoryWorldBrowserController({ doc = document, ...deps } = {}) {
        return createWorldBrowserController({
            ...deps,
            elements: collectWorldBrowserElements(doc),
        });
    }

    window.MCBEWorldBrowser = {
        collectWorldBrowserElements,
        createInventoryWorldBrowserController,
        createWorldBrowserController,
        filterWorlds,
        formatModified,
        sourceLabelForWorld,
        worldSearchText,
    };
}());
