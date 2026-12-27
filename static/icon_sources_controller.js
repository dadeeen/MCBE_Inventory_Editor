(function () {
    "use strict";

    const t = window.t || ((text, params) => String(text).replace(/\{(\w+)\}/g, (m, k) => (params && k in params ? String(params[k]) : m)));

    function createIconSourcesController({
        elements = {},
        fetchImpl = fetch,
        parseJsonResponse,
        withCsrf,
        iconManagerView = window.MCBEIconManagerView,
        appConfig = {},
        permissions = null,
        getVersion = () => "dev",
        getWorldPath = () => "",
        getSelectedWorldPath = () => "",
        itemFallback = () => 0,
        itemLabel = value => value,
        loadWorkspace = () => ({}),
        saveWorkspace = () => ({}),
        isInventoryOpen = () => false,
        onIconData = () => {},
        onIconDataApplied = () => {},
        onIconStatusUnavailable = () => {},
        copyTextToClipboard = async () => {},
        showToast = () => {},
        showConfirmDialog = async () => true,
        showLoading = () => {},
        hideLoading = () => {},
        logStatus = () => {},
        consoleObj = console,
        startUpdateProgress = title => window.MCBEAssetUpdateProgress?.start(title),
    } = {}) {
        const {
            panel,
            sourcePathInput,
            addButton,
            pickPackButton,
            pickFolderButton,
            rescanButton,
            updateVanillaButton,
            hintBanner,
            emptyStateHint,
            emptyStateVanillaButton,
            sourceDialog, openSourceButton, closeSourceButton, sourceFeedback,
            updateFeedback, updateResult, updateHint, updateOutput, updateLogDetails, updateDetails, updateReason, clearUpdateOutputButton,
        } = elements;
        let iconSourceSummary = { status: "loading", roots: [], warnings: [] };
        let iconWorld = null;
        let iconRescanRunning = false;
        let iconRequestId = 0;
        let sourceAdding = false;
        let availableVanillaUpdate = null;
        let updateExplanation = "";

        function currentIconWorld() {
            return getWorldPath() || getSelectedWorldPath() || "";
        }

        function beginIconRequest() {
            return { id: ++iconRequestId, world: currentIconWorld() };
        }

        function iconRequestIsCurrent(request) {
            return request.id === iconRequestId && request.world === currentIconWorld();
        }

        function summaryFromIconData(data) {
            const { icons: _icons, _by_token: _byToken, ...summary } = data || {};
            return summary;
        }

        async function postJson(url, body = undefined, extraHeaders = {}) {
            const options = {
                method: "POST",
                headers: { ...withCsrf(), ...extraHeaders },
            };
            if (body !== undefined) options.body = JSON.stringify(body);
            const res = await fetchImpl(url, options);
            return await parseJsonResponse(res);
        }

        function requireSuccess(data, fallbackMessage) {
            if (!data || data.success === false) {
                throw new Error(data?.error || fallbackMessage);
            }
            return data;
        }

        function applyIconIndexData(data, request = beginIconRequest()) {
            if (!iconRequestIsCurrent(request)) return null;
            iconWorld = request.world;
            iconSourceSummary = summaryFromIconData(data);
            onIconData({
                data,
                icons: data?.icons || {},
                summary: iconSourceSummary,
            });
            renderIconManager(data);
            renderIconHints();
            onIconDataApplied(data);
            return iconSourceSummary;
        }

        function canRescanIcons() {
            if (typeof permissions === "function") {
                return permissions()?.canRescanIcons !== false;
            }
            return appConfig?.read_only !== true;
        }

        function canWriteAppState() {
            if (typeof permissions === "function") {
                return permissions()?.canWriteAppState !== false;
            }
            return appConfig?.read_only !== true;
        }

        const READ_ONLY_SOURCES_MESSAGE = t("Icon-Quellen können im Read-Only-Modus nicht geändert werden.");

        function applyAppStateControlLocks() {
            const locked = !canWriteAppState();
            const controls = [addButton, pickPackButton, pickFolderButton, updateVanillaButton, emptyStateVanillaButton, sourcePathInput, openSourceButton];
            for (const control of controls) {
                if (!control) continue;
                control.disabled = locked || sourceAdding;
                control.title = locked ? READ_ONLY_SOURCES_MESSAGE : "";
            }
            if (updateVanillaButton) updateVanillaButton.textContent = availableVanillaUpdate
                ? availableVanillaUpdate.update_kind === "local" ? t("Lokal aktualisieren") : t("Icons herunterladen")
                : t("Aktualität prüfen");
        }

        function invalidateUpdateCheck() {
            availableVanillaUpdate = null;
            applyAppStateControlLocks();
        }

        function iconManagerSummaryText(data = null) {
            return iconManagerView.iconManagerSummaryText(data || iconSourceSummary || {}, {
                version: getVersion() || "dev",
            });
        }

        function renderIconManager(data = null) {
            if (!panel) return;
            const summary = data || iconSourceSummary || {};
            const detailsOpen = panel.querySelector("[data-icon-details]")?.open || false;
            panel.innerHTML = iconManagerView.iconManagerHtml(summary, {
                itemFallback,
                itemLabel,
            });
            const details = panel.querySelector("[data-icon-details]");
            if (details) details.open = detailsOpen;
            panel.querySelector("#btnFocusIconSource")?.addEventListener("click", openSourceDialog);
            const sourcesLocked = !canWriteAppState();
            const wireSourceButton = (selector, handler) => {
                panel.querySelectorAll(selector).forEach(btn => {
                    if (sourcesLocked) {
                        btn.disabled = true;
                        btn.title = READ_ONLY_SOURCES_MESSAGE;
                        return;
                    }
                    btn.addEventListener("click", () => handler(btn));
                });
            };
            wireSourceButton(".icon-source-remove", btn => removeIconSource(btn.dataset.path || ""));
            wireSourceButton(".icon-source-toggle", btn => setIconSourceEnabled(btn.dataset.path || "", btn.dataset.enabled === "1"));
            wireSourceButton(".icon-source-move", btn => moveIconSource(btn.dataset.path || "", btn.dataset.direction || "up"));
            panel.querySelector("#btnCopyIconDiagnostics")?.addEventListener("click", () => {
                copyTextToClipboard(iconManagerSummaryText(summary), t("Icon-Diagnose kopiert."));
            });
        }

        async function confirmVanillaIconsUpdate() {
            const ok = await showConfirmDialog(
                t("Vanilla-Icons aus dem offiziellen Mojang/bedrock-samples Full-Release laden?") + "\n\n" +
                t("Das lädt ein Resource-Pack-ZIP von GitHub/Mojang, extrahiert nur relevante Texturen nach data/icons/vanilla und scannt den Icon-Index neu.")
            );
            if (!ok) return;
            await updateVanillaIcons();
        }

        async function checkOrUpdateVanillaIcons() {
            if (!availableVanillaUpdate) return updateVanillaIcons({ checkOnly: true });
            const local = availableVanillaUpdate.update_kind === "local";
            const ok = await showConfirmDialog(local
                ? t("Icons mit dem vorhandenen Quellarchiv prüfen und bei Bedarf lokal aktualisieren? Identische Bilddateien bleiben erhalten.")
                : t("Benötigte Quelldaten von Mojang herunterladen und die Icons prüfen und bei Bedarf aktualisieren?"));
            if (ok) return updateVanillaIcons({ allowDownload: !local });
        }

        function renderIconHints() {
            if (["loading", "unavailable"].includes(iconSourceSummary?.status)) {
                if (emptyStateHint) emptyStateHint.style.display = "none";
                if (hintBanner) {
                    hintBanner.style.display = "none";
                    hintBanner.innerHTML = "";
                }
                return;
            }
            const count = Number(iconSourceSummary?.count || 0);
            const missingPatterns = count > 0 && Boolean(iconSourceSummary?.missing_banner_patterns?.length);
            if (emptyStateHint) emptyStateHint.style.display = count > 0 ? "none" : "";
            if (!hintBanner) return;
            const dismissed = Boolean(loadWorkspace()?.icon_hint_dismissed);
            if ((count > 0 && !missingPatterns) || dismissed || !isInventoryOpen()) {
                hintBanner.style.display = "none";
                hintBanner.innerHTML = "";
                return;
            }
            const locked = !canWriteAppState();
            hintBanner.innerHTML = `
                <div class="icon-hint-banner-text">
                    <strong>${missingPatterns ? t("Bannermuster fehlen") : t("Integrierte Item-Icons aktiv")}</strong>
                    <span>${missingPatterns
                        ? t("Bannermuster fehlen im lokalen Icon-Cache. Lade die Vanilla-Icons, um die Bannervorschau zu vervollständigen.")
                        : t("Für weitere Items kannst du Vanilla-Icons laden oder unter „Icons“ ein Resource-Pack wählen.")}</span>
                </div>
                <div class="inline-actions">
                    <button id="btnIconHintVanilla" class="btn btn-primary btn-sm" type="button"${locked ? ` disabled title="${READ_ONLY_SOURCES_MESSAGE}"` : ""}>${t("Vanilla-Icons laden")}</button>
                    <button id="btnIconHintDismiss" class="btn-text" type="button">${t("Nicht mehr anzeigen")}</button>
                </div>`;
            hintBanner.style.display = "";
            hintBanner.querySelector("#btnIconHintVanilla")?.addEventListener("click", () => confirmVanillaIconsUpdate());
            hintBanner.querySelector("#btnIconHintDismiss")?.addEventListener("click", () => {
                saveWorkspace({ icon_hint_dismissed: true });
                renderIconHints();
            });
        }

        async function loadLocalIconIndex({ rescan = false, throwOnError = false } = {}) {
            const request = beginIconRequest();
            // Never keep another world's textures while waiting or after an error.
            if (iconWorld !== null && iconWorld !== request.world) {
                applyIconIndexData({ status: "loading", count: 0, icons: {}, warnings: [], sources: [] }, request);
            }
            try {
                const data = rescan && canRescanIcons()
                    ? await postJson("/api/icons/scan", { world_path: request.world })
                    : await parseJsonResponse(await fetchImpl(`/api/icons/status?world_path=${encodeURIComponent(request.world)}`));
                if (!iconRequestIsCurrent(request)) return null;
                requireSuccess(
                    data,
                    rescan ? t("Icon-Scan fehlgeschlagen.") : t("Icon-Status konnte nicht geladen werden."),
                );
                return applyIconIndexData(data, request);
            } catch (err) {
                if (!iconRequestIsCurrent(request)) return null;
                consoleObj.warn("Local icon index unavailable", err);
                iconSourceSummary = { ...iconSourceSummary, status: "unavailable", message: err.message };
                renderIconHints();
                onIconStatusUnavailable(err);
                if (throwOnError) throw err;
                return null;
            }
        }

        async function refreshIconSources({ rescan = false, throwOnError = false } = {}) {
            return await loadLocalIconIndex({ rescan, throwOnError });
        }

        async function applyMutationIconIndexData(data, request) {
            if (iconRequestIsCurrent(request)) return applyIconIndexData(data, request);
            // A source mutation can commit after a newer load. Its old-world
            // index must not be applied, but its saved changes still need a
            // fresh view in the currently selected world.
            return await loadLocalIconIndex({ rescan: true, throwOnError: true });
        }

        async function addIconSource(path) {
            if (sourceAdding) return;
            if (!canWriteAppState()) {
                showToast(READ_ONLY_SOURCES_MESSAGE, "warning");
                return;
            }
            const clean = String(path || "").trim();
            if (!clean) {
                sourceMessage(t("Bitte Resource-Pack-, ZIP-, MCPACK- oder Icon-Ordner-Pfad eingeben."));
                showToast(t("Bitte Resource-Pack-, ZIP-, MCPACK- oder Icon-Ordner-Pfad eingeben."), "warning");
                return;
            }
            if (addButton) addButton.disabled = true;
            sourceAdding = true;
            sourceMessage(t("Icon-Quelle wird geprüft und indiziert..."));
            if (pickPackButton) pickPackButton.disabled = true;
            if (pickFolderButton) pickFolderButton.disabled = true;
            showLoading(t("Icon-Quelle wird geprüft und indiziert..."));
            const request = beginIconRequest();
            try {
                const data = requireSuccess(
                    await postJson("/api/icons/sources/add", { path: clean, world_path: request.world }),
                    t("Icon-Quelle konnte nicht hinzugefügt werden.")
                );
                await applyMutationIconIndexData(data, request);
                if (sourcePathInput) sourcePathInput.value = "";
                sourceDialog?.close();
                showToast(t("Icon-Quelle gespeichert. {count} Icons erkannt.", { count: data.count || 0 }), "success");
            } catch (err) {
                sourceMessage(err?.message || t("Icon-Quelle konnte nicht hinzugefügt werden."));
                showToast(err?.message || t("Icon-Quelle konnte nicht hinzugefügt werden."), "error");
            } finally {
                hideLoading();
                sourceAdding = false;
                applyAppStateControlLocks();
            }
        }

        async function removeIconSource(path) {
            if (!path) return;
            if (!canWriteAppState()) {
                showToast(READ_ONLY_SOURCES_MESSAGE, "warning");
                return;
            }
            const ok = await showConfirmDialog(t("Icon-Quelle entfernen? Gespeichert ist nur der Pfad; Texturen werden nicht gelöscht."));
            if (!ok) return;
            const request = beginIconRequest();
            try {
                const data = requireSuccess(
                    await postJson("/api/icons/sources/remove", { path, world_path: request.world }),
                    t("Icon-Quelle konnte nicht entfernt werden.")
                );
                await applyMutationIconIndexData(data, request);
                showToast(t("Icon-Quelle entfernt."), "success");
            } catch (err) {
                showToast(err?.message || t("Icon-Quelle konnte nicht entfernt werden."), "error");
            }
        }

        async function setIconSourceEnabled(path, enabled) {
            if (!path) return;
            if (!canWriteAppState()) {
                showToast(READ_ONLY_SOURCES_MESSAGE, "warning");
                return;
            }
            const request = beginIconRequest();
            try {
                const data = requireSuccess(
                    await postJson("/api/icons/sources/set_enabled", { path, enabled, world_path: request.world }),
                    t("Icon-Quelle konnte nicht aktualisiert werden.")
                );
                await applyMutationIconIndexData(data, request);
                showToast(enabled ? t("Icon-Quelle aktiviert.") : t("Icon-Quelle deaktiviert."), "success");
            } catch (err) {
                showToast(err?.message || t("Icon-Quelle konnte nicht aktualisiert werden."), "error");
            }
        }

        async function moveIconSource(path, direction) {
            if (!path) return;
            if (!canWriteAppState()) {
                showToast(READ_ONLY_SOURCES_MESSAGE, "warning");
                return;
            }
            const request = beginIconRequest();
            try {
                const data = requireSuccess(
                    await postJson("/api/icons/sources/move", { path, direction, world_path: request.world }),
                    t("Icon-Quelle konnte nicht verschoben werden.")
                );
                await applyMutationIconIndexData(data, request);
                showToast(t("Icon-Quelle verschoben."), "success");
            } catch (err) {
                showToast(err?.message || t("Icon-Quelle konnte nicht verschoben werden."), "error");
            }
        }

        async function pickIconSource(kind) {
            if (!canWriteAppState()) {
                showToast(READ_ONLY_SOURCES_MESSAGE, "warning");
                return;
            }
            try {
                const endpoint = kind === "folder" ? "/api/icons/pick_folder" : "/api/icons/pick_pack";
                const data = requireSuccess(await postJson(endpoint), t("Icon-Quelle konnte nicht gewählt werden."));
                if (data.path) await addIconSource(data.path);
            } catch (err) {
                sourceMessage(err?.message || t("Icon-Quelle konnte nicht gewählt werden."));
                showToast(err?.message || t("Icon-Quelle konnte nicht gewählt werden."), "error");
            }
        }

        function showUpdateResult(message, state, data = {}) {
            const brief = state === "incomplete" ? t("Icon-Prüfung unvollständig. Details prüfen.") : message;
            updateExplanation = [brief !== message ? message : "", data.hint].filter(Boolean).join("\n\n");
            if (updateFeedback) updateFeedback.hidden = false;
            if (updateResult) {
                updateResult.textContent = brief;
                updateResult.dataset.state = state;
            }
            if (updateReason) updateReason.textContent = brief !== message ? message : "";
            if (updateDetails) {
                updateDetails.hidden = brief === message && !data.hint;
                updateDetails.open = false;
            }
            if (updateHint) {
                updateHint.textContent = data.hint || "";
                updateHint.hidden = !data.hint;
            }
            if (updateOutput) {
                let output = String(data.output || "");
                for (const detail of [message, data.hint]) {
                    if (detail && !output.includes(detail)) output += (output ? "\n" : "") + detail;
                }
                updateOutput.textContent = output;
            }
            return brief;
        }

        async function updateVanillaIcons({ checkOnly = false, allowDownload = true } = {}) {
            if (window.MCBEAssetUpdateProgress?.isRunning()) {
                return { success: false, busy: true, error: t("Ein Update läuft bereits.") };
            }
            if (!canWriteAppState()) {
                showToast(READ_ONLY_SOURCES_MESSAGE, "warning");
                return { success: false, error: READ_ONLY_SOURCES_MESSAGE };
            }
            for (const control of [updateVanillaButton, emptyStateVanillaButton]) {
                if (control) control.disabled = true;
            }
            availableVanillaUpdate = null;
            const runningMessage = checkOnly ? t("Icon-Aktualität wird geprüft…") : t("Icons werden geprüft und bei Bedarf aktualisiert…");
            showLoading(runningMessage);
            if (updateLogDetails) updateLogDetails.open = false;
            showUpdateResult(runningMessage, "running");
            const progress = startUpdateProgress(checkOnly ? t("Aktualität prüfen") : t("Icons aktualisieren"));
            const updateStatus = (message, type, active = undefined) => logStatus(message, type, {
                key: "vanilla-icons-update",
                active,
                details: updateExplanation,
            });
            updateStatus(runningMessage, "running", true);
            const request = beginIconRequest();
            let responseData = {};
            try {
                const data = await postJson("/api/icons/vanilla/update", {
                    world_path: request.world,
                    ...(checkOnly ? { check_only: true } : {}),
                    ...(!allowDownload ? { allow_download: false } : {}),
                }, progress?.headers);
                responseData = data || {};
                if (data.success) progress?.finalizing();
                if (!data.success) {
                    const message = data.error || t("Vanilla-Icons konnten nicht geladen werden.");
                    const brief = showUpdateResult(message, "incomplete", data);
                    updateStatus(brief, "error", true);
                    showToast(brief, "error", 6000);
                    return { ...data, success: false, error: message };
                }
                if (data.icon_update?.needs_update) {
                    availableVanillaUpdate = data.icon_update;
                    const local = availableVanillaUpdate.update_kind === "local";
                    const message = local ? t("Lokaler Icon-Abgleich verfügbar.") : t("Quelldaten für den Icon-Abgleich benötigt.");
                    const hint = local
                        ? t("Die Icon-Daten können aus dem vorhandenen Quellarchiv geprüft und bei Bedarf aktualisiert werden.")
                        : availableVanillaUpdate.reason === "legacy" && availableVanillaUpdate.source_unchanged
                            ? t("Die vorhandenen Icons bleiben nutzbar. Für eine vollständige Prüfung muss das Quellarchiv erneut geladen werden.")
                            : t("Der Download beginnt erst nach deiner Bestätigung. Vorhandene Icons bleiben bis zum erfolgreichen Abschluss erhalten.");
                    showUpdateResult(message, "available", { ...data, hint });
                    updateStatus(message, "info", false);
                    return data;
                }
                if (data.scan_warning) {
                    const brief = showUpdateResult(data.scan_warning, "incomplete", data);
                    updateStatus(brief, "warning", true);
                    showToast(brief, "warning", 8000);
                    return { ...data, success: false, error: data.scan_warning };
                }
                const summary = await applyMutationIconIndexData(data, request);
                if (summary?.missing_banner_patterns?.length && !data.icon_update?.already_current) {
                    const message = t("Vanilla-Icons wurden geladen, aber es fehlen weiterhin Bannermuster. Prüfe die Icon-Quellen unter Werkzeuge & Einstellungen.");
                    const brief = showUpdateResult(message, "incomplete", data);
                    updateStatus(brief, "warning", true);
                    showToast(brief, "warning", 8000);
                    return { ...data, client_warning: message };
                }
                const mapped = data.manifest?.mapped_items ?? data.count ?? 0;
                const known = data.manifest?.known_items ?? "?";
                const message = data.icon_update?.already_current
                    ? t("Bereits aktuell.")
                    : t("Vanilla-Icons aktualisiert: {mapped} von {known} Item-IDs zugeordnet.", { mapped, known });
                showUpdateResult(message, "success", data);
                updateStatus(message, "success", false);
                showToast(message, "success", 5000);
                return data;
            } catch (err) {
                consoleObj.error("updateVanillaIcons:", err);
                const message = err?.message || t("Verbindungsfehler beim Laden der Vanilla-Icons.");
                const brief = showUpdateResult(message, "incomplete", responseData);
                updateStatus(brief, "error", true);
                showToast(brief, "error", 6000);
                return { success: false, error: message };
            } finally {
                progress?.stop();
                hideLoading();
                applyAppStateControlLocks();
            }
        }

        function sourceMessage(message) {
            if (!sourceFeedback) return;
            sourceFeedback.textContent = message;
            sourceFeedback.hidden = !message;
        }
        function openSourceDialog() {
            if (!canWriteAppState()) return;
            sourceMessage("");
            sourceDialog?.showModal();
        }
        function wire() {
            applyAppStateControlLocks();
            clearUpdateOutputButton?.addEventListener("click", () => {
                invalidateUpdateCheck();
                if (updateFeedback) updateFeedback.hidden = true;
                if (updateResult) updateResult.textContent = "";
                if (updateHint) {
                    updateHint.textContent = "";
                    updateHint.hidden = true;
                }
                if (updateOutput) updateOutput.textContent = "";
                if (updateReason) updateReason.textContent = "";
                if (updateDetails) { updateDetails.open = false; updateDetails.hidden = true; }
                if (updateLogDetails) updateLogDetails.open = false;
                updateVanillaButton?.focus();
            });
            openSourceButton?.addEventListener("click", openSourceDialog);
            closeSourceButton?.addEventListener("click", () => sourceDialog?.close());
            sourceDialog?.addEventListener("click", event => {
                if (event.target !== sourceDialog) return;
                const bounds = sourceDialog.getBoundingClientRect();
                if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) sourceDialog.close();
            });
            addButton?.addEventListener("click", () => addIconSource(sourcePathInput?.value || ""));
            sourcePathInput?.addEventListener("keydown", event => {
                if (event.key === "Enter") {
                    event.preventDefault();
                    addIconSource(sourcePathInput.value || "");
                }
            });
            pickPackButton?.addEventListener("click", () => pickIconSource("pack"));
            pickFolderButton?.addEventListener("click", () => pickIconSource("folder"));
            rescanButton?.addEventListener("click", async () => {
                if (iconRescanRunning) return;
                if (!canRescanIcons()) {
                    await refreshIconSources({ rescan: false });
                    showToast(t("Icon-Scan ist im Read-Only-Modus deaktiviert."), "warning");
                    return;
                }
                iconRescanRunning = true;
                if (rescanButton) rescanButton.disabled = true;
                showLoading(t("Icon-Quellen werden erneut gescannt..."));
                try {
                    const summary = await refreshIconSources({ rescan: true, throwOnError: true });
                    if (!summary) return;
                    const count = Number(summary.count || 0);
                    showToast(count ? t("Icon-Scan abgeschlossen: {count} Icons.", { count }) : t("Icon-Scan abgeschlossen: keine passenden Texturen gefunden."), count ? "success" : "warning");
                } catch (err) {
                    showToast(err?.message || t("Icon-Scan fehlgeschlagen."), "error", 6000);
                } finally {
                    hideLoading();
                    iconRescanRunning = false;
                    if (rescanButton) rescanButton.disabled = false;
                }
            });
            updateVanillaButton?.addEventListener("click", () => checkOrUpdateVanillaIcons());
            emptyStateVanillaButton?.addEventListener("click", () => confirmVanillaIconsUpdate());
        }

        return {
            addIconSource,
            applyAppStateControlLocks,
            applyIconIndexData,
            canRescanIcons,
            canWriteAppState,
            confirmVanillaIconsUpdate,
            checkOrUpdateVanillaIcons,
            invalidateUpdateCheck,
            iconManagerSummaryText,
            loadLocalIconIndex,
            moveIconSource,
            pickIconSource,
            refreshIconSources,
            removeIconSource,
            renderIconHints,
            renderIconManager,
            setIconSourceEnabled,
            updateVanillaIcons,
            wire,
        };
    }

    function collectInventoryIconSourceElements(doc = document) {
        return {
            panel: doc.getElementById("iconManagerPanel"),
            sourceDialog: doc.getElementById("iconSourceDialog"),
            openSourceButton: doc.getElementById("btnOpenIconSource"),
            closeSourceButton: doc.getElementById("btnCloseIconSource"),
            sourceFeedback: doc.getElementById("iconSourceFeedback"),
            sourcePathInput: doc.getElementById("iconSourcePath"),
            addButton: doc.getElementById("btnAddIconSource"),
            pickPackButton: doc.getElementById("btnPickIconPack"),
            pickFolderButton: doc.getElementById("btnPickIconFolder"),
            rescanButton: doc.getElementById("btnRescanIcons"),
            updateVanillaButton: doc.getElementById("btnUpdateVanillaIcons"),
            updateFeedback: doc.getElementById("iconUpdateFeedback"),
            updateResult: doc.getElementById("iconUpdateResult"),
            updateDetails: doc.getElementById("iconUpdateDetails"),
            updateReason: doc.getElementById("iconUpdateReason"),
            updateHint: doc.getElementById("iconUpdateHint"),
            updateOutput: doc.getElementById("iconUpdateOutput"),
            updateLogDetails: doc.getElementById("iconUpdateLogDetails"),
            clearUpdateOutputButton: doc.getElementById("btnClearIconUpdateOutput"),
            hintBanner: doc.getElementById("iconHintBanner"),
            emptyStateHint: doc.getElementById("emptyStateIconHint"),
            emptyStateVanillaButton: doc.getElementById("btnEmptyStateVanillaIcons"),
        };
    }

    function createInventoryIconSourcesController({
        doc = document,
        api = {},
        appConfig = {},
        permissions = null,
        itemCatalog = {},
        itemLabel = value => value,
        getWorldPath = () => "",
        getSelectedWorldPath = () => "",
        loadWorkspace = () => ({}),
        saveWorkspace = () => ({}),
        isInventoryOpen = () => false,
        copyTextToClipboard = async () => {},
        showToast = () => {},
        showConfirmDialog = async () => true,
        showLoading = () => {},
        hideLoading = () => {},
        logStatus = () => {},
        onIconData = () => {},
        onIconDataApplied = () => {},
        onIconStatusUnavailable = () => {},
    } = {}) {
        return createIconSourcesController({
            elements: collectInventoryIconSourceElements(doc),
            parseJsonResponse: api.parseJsonResponse,
            withCsrf: api.withCsrf,
            appConfig,
            permissions,
            getVersion: () => appConfig?.distribution?.project_version || "dev",
            getWorldPath,
            getSelectedWorldPath,
            itemFallback: itemCatalog.getItemFallback,
            itemLabel,
            loadWorkspace,
            saveWorkspace,
            isInventoryOpen,
            copyTextToClipboard,
            showToast,
            showConfirmDialog,
            showLoading,
            hideLoading,
            logStatus,
            onIconData,
            onIconDataApplied,
            onIconStatusUnavailable,
        });
    }

    window.MCBEIconSourcesController = {
        collectInventoryIconSourceElements,
        createIconSourcesController,
        createInventoryIconSourcesController,
    };
}());
