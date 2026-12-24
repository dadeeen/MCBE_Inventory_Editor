(function () {
    "use strict";

    const t = window.t || ((text, params) => String(text).replace(/\{(\w+)\}/g, (m, k) => (params && k in params ? String(params[k]) : m)));

    function escapeHtml(value) {
        return String(value ?? "")
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
            .replaceAll('"', "&quot;")
            .replaceAll("'", "&#039;");
    }

    function loadPathChecklist(pathText = "") {
        return [
            { ok: !!pathText, text: t("Pfad ist ausgewählt") },
            { ok: pathText.toLowerCase().includes("minecraftworlds") || pathText.includes("/worlds/") || pathText.includes("\\worlds\\"), text: t("Pfad wirkt wie ein Bedrock-Weltpfad") },
            { ok: !/minecraftworlds[\\/]*$/i.test(pathText), text: t("Nicht nur der Sammelordner gewählt") },
        ];
    }

    function loadErrorHtml({ message, hints = [], pathText = "", worldName = "", requestId = "", code = "" } = {}) {
        const checklistHtml = (code.startsWith("read_") || code === "connection_error" ? [] : loadPathChecklist(pathText))
            .map(item => `<div class="load-check ${item.ok ? "ok" : "warn"}"><span>${item.ok ? "✓" : "!"}</span>${escapeHtml(item.text)}</div>`)
            .join("");
        const requestHtml = requestId ? `<div class="error-request">Request-ID: <code>${escapeHtml(requestId)}</code></div>` : "";
        const cleanHints = Array.isArray(hints) ? hints.filter(Boolean) : [];
        const hintsHtml = cleanHints.length
            ? `<ul>${cleanHints.map(hint => `<li>${escapeHtml(hint)}</li>`).join("")}</ul>`
            : `<ul><li>${t("Prüfe, ob der Pfad auf den direkten Weltordner zeigt, der den Unterordner <code>db</code> enthält.")}</li><li>${t("Schließe Minecraft/den Bedrock Server vollständig und versuche es erneut.")}</li></ul>`;
        const title = worldName
            ? t("Letzter Ladeversuch · {world}", { world: escapeHtml(worldName) })
            : t("Welt konnte nicht geladen werden");
        return `
        <div class="load-error-title" title="${escapeHtml(pathText)}">${title}</div>
        <div class="load-error-message">${escapeHtml(message)}</div>
        <div class="load-checklist">${checklistHtml}</div>
        <div class="load-error-help"><strong>${t("Was du tun kannst:")}</strong>${hintsHtml}</div>
        ${requestHtml}
    `;
    }

    function applyLoadErrorPanel(element, html = "") {
        if (!element) return;
        element.innerHTML = html;
        element.style.display = "block";
    }

    function clearLoadErrorPanel(element) {
        if (!element) return;
        element.style.display = "none";
        element.innerHTML = "";
    }

    function selectedWorldDirtyHint({ isDirty = false, worldPath = "", selectedPath = "" } = {}) {
        const visible = Boolean(isDirty && worldPath && selectedPath === worldPath);
        return {
            visible,
            text: visible ? t("Ungespeicherte Änderungen") : "",
        };
    }

    function selectedWorldBarModel({ selectedWorld = null, fromManual = false, isDocker = false } = {}) {
        if (!selectedWorld) {
            return {
                visible: false,
                kicker: t("Welt auswählen"),
                loadDisabled: true,
                copyDisabled: true,
                openDisabled: true,
                openTitle: "",
                name: t("Keine Welt ausgewählt"),
                pathText: t("Wähle unten eine Welt aus, um sie zu laden."),
                pathTitle: "",
            };
        }
        const source = selectedWorld.source_label ? t(selectedWorld.source_label) : (fromManual ? t("Manueller Pfad") : t("Suchergebnis"));
        const folder = selectedWorld.folder || selectedWorld.path || "";
        const openDisabled = isDocker === true;
        return {
            visible: true,
            kicker: t("Ausgewählt"),
            loadDisabled: false,
            copyDisabled: false,
            name: selectedWorld.name || selectedWorld.folder || t("Ausgewählte Welt"),
            openDisabled,
            openTitle: openDisabled
                ? t("Im Docker-/LAN-Modus kann der Browser keinen Host-Explorer öffnen.")
                : t("Ausgewählten Weltordner im Dateimanager öffnen"),
            pathText: fromManual && source === selectedWorld.name ? selectedWorld.path
                : folder && folder !== selectedWorld.name ? `${source} · ${folder}` : source,
            pathTitle: selectedWorld.path || "",
        };
    }

    function pathHintModel(text = "", type = "") {
        return {
            text,
            className: `path-card-hint ${type}`.trim(),
        };
    }

    function applyPathHintModel(element, model = {}) {
        if (!element) return;
        element.textContent = model.text || "";
        element.className = model.className || "path-card-hint";
    }

    function applySelectedWorldBarModel(elements = {}, model = {}) {
        const {
            bar = null,
            kicker = null,
            name = null,
            path = null,
            safetyNote = null,
            loadButton = null,
            copyButton = null,
            openButton = null,
        } = elements;
        const hasSelection = Boolean(model.visible);
        if (bar) {
            bar.style.display = hasSelection ? "flex" : "none";
            bar.classList?.toggle("is-empty", !hasSelection);
        }
        if (kicker) kicker.textContent = model.kicker || t(hasSelection ? "Ausgewählt" : "Welt auswählen");
        if (name) {
            name.textContent = model.name || (hasSelection ? "" : t("Keine Welt ausgewählt"));
            name.title = hasSelection ? name.textContent : "";
        }
        if (path) {
            path.textContent = model.pathText || (hasSelection ? "" : t("Wähle unten eine Welt aus, um sie zu laden."));
            path.title = model.pathTitle || "";
        }
        if (safetyNote) {
            safetyNote.textContent = "";
            safetyNote.style.display = "none";
        }
        if (loadButton) loadButton.disabled = !hasSelection || Boolean(model.loadDisabled);
        if (copyButton) copyButton.disabled = !hasSelection || Boolean(model.copyDisabled);
        if (openButton) {
            openButton.disabled = !hasSelection || Boolean(model.openDisabled);
            openButton.title = model.openTitle || "";
        }
        return hasSelection;
    }

    function applySelectedWorldDirtyHint(element, hint = {}) {
        if (!element) return;
        element.textContent = hint.text || "";
        element.style.display = hint.visible ? "inline-flex" : "none";
    }

    function changeCountText(total = 0) {
        if (total > 0) return total === 1 ? t("1 Änderung") : t("{count} Änderungen", { count: total });
        return t("Änderungen");
    }

    function dirtyBannerText({ playerLabel = "", changeTotal = 0 } = {}) {
        return t("{player} · {changes} · Backup automatisch vor dem Schreiben.", { player: playerLabel, changes: changeCountText(changeTotal) });
    }

    function safeEditBannerText({ blocked = false, blockedReason = "", isDirty = false, changeTotal = 0 } = {}) {
        if (blocked && isDirty) {
            const dirtyText = t("Ungespeicherte Änderungen: {changes}", { changes: changeCountText(changeTotal) });
            return `${dirtyText} · ${blockedReason || t("Schreibaktionen sind aktuell blockiert.")}`;
        }
        if (blocked) return blockedReason || t("Schreibaktionen sind aktuell blockiert.");
        if (isDirty) return t("Ungespeicherte Änderungen: {changes}", { changes: changeCountText(changeTotal) });
        return t("Keine ungespeicherten Änderungen.");
    }

    function safeEditBannerTitle({ blocked = false, isDirty = false } = {}) {
        if (blocked) return t("Schreiben gesperrt");
        if (isDirty) return t("Bereit zum Speichern");
        return t("Bereit zum Bearbeiten");
    }

    function dirtyUiModel({
        worldPath = "",
        currentPlayerKey = "",
        isDirty = false,
        blocked = false,
        blockedReason = "",
        playerLabel = "",
        changeTotal = 0,
    } = {}) {
        const hasEditablePlayer = Boolean(worldPath && currentPlayerKey);
        const showDirtyBanner = Boolean(hasEditablePlayer && isDirty);
        const safeEditChangeTotal = isDirty ? changeTotal : 0;
        return {
            dirtyBannerDisplay: showDirtyBanner ? "flex" : "none",
            dirtyBannerText: showDirtyBanner ? dirtyBannerText({ playerLabel, changeTotal }) : "",
            dirtyReviewDisabled: !showDirtyBanner || blocked,
            dirtySaveDisabled: !showDirtyBanner || blocked,
            dirtyDiscardDisabled: !showDirtyBanner,
            savePreviewDisabled: !worldPath || !isDirty || blocked,
            saveDiscardDisabled: !worldPath || !isDirty,
            safeEditBlocked: Boolean(blocked),
            safeEditDirty: Boolean(isDirty),
            safeEditTitle: safeEditBannerTitle({ blocked, isDirty }),
            safeEditText: safeEditBannerText({
                blocked,
                blockedReason,
                isDirty,
                changeTotal: safeEditChangeTotal,
            }),
        };
    }

    function applyDirtyBannerModel(elements = {}, model = {}) {
        const {
            banner = null,
            text = null,
            reviewButton = null,
            saveButton = null,
            discardButton = null,
        } = elements;
        if (banner) banner.style.display = model.dirtyBannerDisplay || "none";
        if (text && model.dirtyBannerText) text.textContent = model.dirtyBannerText;
        if (reviewButton) reviewButton.disabled = Boolean(model.dirtyReviewDisabled);
        if (saveButton) saveButton.disabled = Boolean(model.dirtySaveDisabled);
        if (discardButton) discardButton.disabled = Boolean(model.dirtyDiscardDisabled);
    }

    function applySavePreviewTriggerModel(elements = {}, model = {}) {
        const {
            previewButton = null,
            discardButton = null,
            safeEditBanner = null,
        } = elements;
        if (previewButton) previewButton.disabled = Boolean(model.savePreviewDisabled);
        if (discardButton) discardButton.disabled = Boolean(model.saveDiscardDisabled);
        if (elements.reviewDiscardButton) elements.reviewDiscardButton.disabled = Boolean(model.saveDiscardDisabled);
        if (safeEditBanner) {
            safeEditBanner.classList.toggle("dirty", Boolean(model.safeEditDirty));
            safeEditBanner.classList.toggle("blocked", Boolean(model.safeEditBlocked));
            const title = safeEditBanner.querySelector("strong");
            const text = safeEditBanner.querySelector("span");
            if (title) title.textContent = model.safeEditTitle || "";
            if (text) text.textContent = model.safeEditText || "";
        }
    }



    function createWorldStatusController({
        elements = {},
        appConfig = {},
        buildErrorMessage = (data, fallback = t("Fehler")) => data?.error || fallback,
        getSelectedWorld = () => null,
        setSelectedWorld = () => {},
        getWorldPath = () => "",
        getIsDirty = () => false,
        getCurrentPlayerKey = () => "",
        getLastRenderedWorlds = () => [],
        buildChangeSummary = () => ({ total: 0 }),
        effectiveWriteGate = () => ({}),
        writeBlocked = gate => gate?.allowed === false && gate?.requires_unknown_server_confirmation !== true,
        currentPlayerLabel = () => t("Spieler"),
        renderWorldCards = () => {},
        showConfirmDialog = async () => false,
    } = {}) {
        const {
            loadErrorPanel = null,
            autoPathHint = null,
            worldPathInput = null,
            selectedWorldBar = null,
            selectedWorldName = null,
            selectedWorldPath = null,
            selectedWorldSafetyNote = null,
            loadButton = null,
            openSelectedWorldButton = null,
            dirtyBanner = null,
            dirtyBannerText = null,
            dirtyReviewButton = null,
            dirtySaveButton = null,
            dirtyDiscardButton = null,
            savePreviewButton = null,
            safeEditDiscardButton = null,
            reviewDiscardButton = null,
            safeEditBanner = null,
        } = elements;

        function clearLoadError() {
            clearLoadErrorPanel(loadErrorPanel);
        }

        function renderLoadError(data, fallback = t("Welt konnte nicht geladen werden."), failedPath = getWorldPath()) {
            if (!loadErrorPanel) return;
            const message = buildErrorMessage(data, fallback);
            const selectedWorld = getSelectedWorld();
            const pathText = (failedPath || selectedWorld?.path || worldPathInput?.value || "").trim();
            const html = loadErrorHtml({
                message,
                hints: data?.hints,
                pathText,
                worldName: getLastRenderedWorlds().find(world => world.path === pathText)?.name || pathText.split(/[\\/]/).filter(Boolean).pop(),
                requestId: data?.request_id || "",
                code: data?.code || "",
            });
            applyLoadErrorPanel(loadErrorPanel, html);
        }

        function updateAutoPathHint(text, type = "") {
            const model = pathHintModel(text, type);
            applyPathHintModel(autoPathHint, model);
        }

        function localWorldAccessNeedsConfirmation() {
            // Reads stay available; server status is enforced at write boundaries.
            return false;
        }

        async function confirmLocalWorldAccessBeforeOpen(_path) {
            return true;
        }

        function updateSelectedWorld(world, { fromManual = false } = {}) {
            const selectedWorld = world && world.path ? world : null;
            setSelectedWorld(selectedWorld);
            updateWorldSummary();
            // Keep the caret and trailing spaces intact while a path is being typed.
            if (selectedWorld && worldPathInput && !fromManual) worldPathInput.value = selectedWorld.path;
            const model = selectedWorldBarModel({
                selectedWorld,
                fromManual,
                isDocker: appConfig.is_docker === true || appConfig.mode === "docker",
            });
            const visible = applySelectedWorldBarModel({
                bar: selectedWorldBar,
                kicker: elements.selectedWorldKicker,
                name: selectedWorldName,
                path: selectedWorldPath,
                safetyNote: selectedWorldSafetyNote,
                loadButton,
                copyButton: elements.copySelectedWorldButton,
                openButton: openSelectedWorldButton,
            }, model);
            if (!visible) return;
            updateSelectedWorldDirtyHint();
        }

        function updateWorldSummary() {
            const path = getSelectedWorld()?.path;
            const rows = getLastRenderedWorlds();
            const visible = path && rows.some(world => world.path === path);
            const loaded = getWorldPath();
            selectedWorldBar?.classList?.toggle("is-current", Boolean(visible && path === loaded));
            selectedWorldBar?.classList?.toggle("is-single", Boolean(visible && rows.length === 1 && (!loaded || path === loaded)));
        }

        function updateSelectedWorldDirtyHint() {
            const selectedWorld = getSelectedWorld();
            const hint = selectedWorldDirtyHint({
                isDirty: getIsDirty(),
                worldPath: getWorldPath(),
                selectedPath: selectedWorld?.path || "",
            });
            applySelectedWorldDirtyHint(selectedWorldSafetyNote, hint);
        }

        function dirtyModel(preparedSummary) {
            const gate = effectiveWriteGate();
            const blocked = writeBlocked(gate);
            const summary = getIsDirty() ? preparedSummary || buildChangeSummary({ limit: 0, includeSections: true }) : { total: 0 };
            return dirtyUiModel({
                worldPath: getWorldPath(),
                currentPlayerKey: getCurrentPlayerKey(),
                isDirty: getIsDirty(),
                blocked,
                blockedReason: gate?.reason || "",
                playerLabel: currentPlayerLabel(),
                changeTotal: summary.total,
            });
        }

        function updateSavePreviewTrigger(model = null) {
            const viewModel = model || dirtyModel();
            applySavePreviewTriggerModel({
                previewButton: savePreviewButton,
                discardButton: safeEditDiscardButton,
                reviewDiscardButton,
                safeEditBanner,
            }, viewModel);
        }

        function updateDirtyBanner(preparedSummary) {
            const model = dirtyModel(preparedSummary);
            applyDirtyBannerModel({
                banner: dirtyBanner,
                text: dirtyBannerText,
                reviewButton: dirtyReviewButton,
                saveButton: dirtySaveButton,
                discardButton: dirtyDiscardButton,
            }, model);
            updateSelectedWorldDirtyHint();
            const lastRenderedWorlds = getLastRenderedWorlds();
            if (Array.isArray(lastRenderedWorlds) && lastRenderedWorlds.length) renderWorldCards(lastRenderedWorlds);
            updateSavePreviewTrigger(model);
        }

        return {
            clearLoadError,
            confirmLocalWorldAccessBeforeOpen,
            localWorldAccessNeedsConfirmation,
            renderLoadError,
            updateAutoPathHint,
            updateDirtyBanner,
            updateSavePreviewTrigger,
            updateSelectedWorld,
            updateSelectedWorldDirtyHint,
            updateWorldSummary,
        };
    }

    function collectWorldStatusElements(doc = document) {
        return {
            loadErrorPanel: doc.getElementById("loadErrorPanel"),
            autoPathHint: doc.getElementById("autoPathHint"),
            worldPathInput: doc.getElementById("worldPath"),
            selectedWorldBar: doc.getElementById("selectedWorldBar"),
            selectedWorldKicker: doc.getElementById("selectedWorldKicker"),
            copySelectedWorldButton: doc.getElementById("btnCopySelectedWorldPath"),
            selectedWorldName: doc.getElementById("selectedWorldName"),
            selectedWorldPath: doc.getElementById("selectedWorldPath"),
            selectedWorldSafetyNote: doc.getElementById("selectedWorldSafetyNote"),
            loadButton: doc.getElementById("btnLoad"),
            openSelectedWorldButton: doc.getElementById("btnOpenSelectedWorld"),
            dirtyBanner: doc.getElementById("dirtyBanner"),
            dirtyBannerText: doc.getElementById("dirtyBannerText"),
            dirtyReviewButton: doc.getElementById("btnDirtyReview"),
            dirtySaveButton: doc.getElementById("btnDirtySave"),
            dirtyDiscardButton: doc.getElementById("btnDirtyDiscardChanges"),
            savePreviewButton: doc.getElementById("btnShowSavePreview"),
            safeEditDiscardButton: doc.getElementById("btnSafeEditDiscardChanges"),
            reviewDiscardButton: doc.getElementById("btnReviewDiscardChanges"),
            safeEditBanner: doc.getElementById("safeEditBanner"),
        };
    }

    function createInventoryWorldStatusController({ doc = document, ...deps } = {}) {
        return createWorldStatusController({
            ...deps,
            elements: collectWorldStatusElements(doc),
        });
    }

    window.MCBEWorldStatusView = {
        applyDirtyBannerModel,
        collectWorldStatusElements,
        createInventoryWorldStatusController,
        createWorldStatusController,
        applyLoadErrorPanel,
        applyPathHintModel,
        applySavePreviewTriggerModel,
        applySelectedWorldBarModel,
        applySelectedWorldDirtyHint,
        clearLoadErrorPanel,
        loadErrorHtml,
        selectedWorldDirtyHint,
        selectedWorldBarModel,
        pathHintModel,
        dirtyUiModel,
        dirtyBannerText,
        safeEditBannerText,
        safeEditBannerTitle,
    };
}());
