(function () {
    "use strict";

    const t = window.t || ((text, params) => String(text).replace(/\{(\w+)\}/g, (m, k) => (params && k in params ? String(params[k]) : m)));

    const playerViewModels = window.MCBEPlayerViewModels;
    if (!playerViewModels) throw new Error("MCBEPlayerViewModels must be loaded before MCBEPlayerLoadController.");
    const {
        playerLabel,
        playerListStatusHtml,
        playerRowElement,
        playerRowModel,
    } = playerViewModels;

    const PLAYER_WORKFLOW_VIEWS = new Set(["player-edit", "inventory", "mounts", "save", "tools"]);
    const PLAYER_LOAD_STATUS_KEY = "player-load";

    function readFailure(error, fallback) {
        const timedOut = error?.name === "TimeoutError";
        const message = error?.code === "read_timeout" ? t("Das Laden der Welt hat zu lange gedauert. Der Lesevorgang wurde beendet.")
            : timedOut ? t("Zeitüberschreitung: Der Editor-Server hat nicht rechtzeitig geantwortet.") : fallback;
        return {
            message, error: message,
            code: error?.code || (timedOut ? "read_response_timeout" : "connection_error"),
            details: error?.message || "",
            hints: [t("Prüfe die Verbindung zum Editor-Server und versuche es erneut. Ein laufender Leseauftrag wird dabei wieder aufgenommen.")],
        };
    }

    function readProgressText(progress = {}) {
        const labels = {
            waiting: t("Warte auf den Zugriff auf die Welt..."),
            opening: t("Öffne die Weltdatenbank..."),
            scanning: t("Durchsuche die Weltdatenbank nach Spielern..."),
            cached: t("Verwende die geprüfte Spielerliste..."),
            analyzing: t("Prüfe die Weltinformationen..."),
            player: t("Bereite den Spieler vor..."),
        };
        const parts = [labels[progress.phase] || t("Lade Welt und Spieler...")];
        if (progress.phase === "scanning" && Number.isFinite(progress.current) && progress.current > 0) {
            parts.push(t("{count} Datensätze geprüft", { count: progress.current }));
        }
        if (Number.isFinite(progress.elapsed_seconds) && progress.elapsed_seconds >= 5) {
            parts.push(t("{seconds} Sekunden", { seconds: progress.elapsed_seconds }));
        }
        return parts.join(" · ");
    }

    function workflowViewAfterPlayerLoad(activeView) {
        const normalized = String(activeView || "");
        return PLAYER_WORKFLOW_VIEWS.has(normalized) ? normalized : "inventory";
    }

    function createPlayerLoadController(deps = {}) {
        const {
            elements = {},
            getState = () => ({}),
            setState = () => {},
            hasUnsavedChanges = () => getState().isDirty,
            hasUnsavedPlayerChanges = hasUnsavedChanges,
            hasStagedVillagers = () => false,
            getPlayerSwitchInfo,
            reviewPlayerSwitch,
            discardEditorDrafts = () => {},
            withCsrf = () => ({}),
            parseJsonResponse = async response => response.json(),
            buildErrorMessage = (data, fallback = t("Fehler")) => data?.error || fallback,
            showConfirmDialog = async () => false,
            showToast = () => {},
            logStatus = () => {},
            copyTextToClipboard = () => {},
            buildPlayersDiagnosticsText = () => "",
            renderLoadError = () => {},
            saveWorkspace = () => {},
            annotateItemOrigins = () => {},
            updateProtectedKnownSlotsFromMeta = () => {},
            normalizeServerGuardEpoch = value => Number(value) || 0,
            beginServerStatusRequest = () => null,
            clearLoadedPlayerStaleState = () => {},
            markLoadedPlayerStale = () => {},
            renderServerStatus = () => {},
            updatePlayerExportFolderControl = () => {},
            updateImportControls = () => {},
            scheduleWorldPresenceUpdate = () => {},
            renderPlayerToolOptions = () => {},
            cancelPlayerToolReads = () => {},
            renderStatusCenter = () => {},
            updateAppMode = () => {},
            renderWorldAnalysis = () => {},
            setWorkflowView = () => {},
            getActiveWorkflowView = () => "world",
            loadLocalIconIndex = () => {},
            renderIconHints = () => {},
            renderStatsForm = () => {},
            clearTouchedStatsFields = () => {},
            setStatsProtectionUI = () => {},
            buildGrids = () => {},
            getInventoryViewPreferences = () => null,
            updateGridVisuals = () => {},
            clearSelection = () => {},
            markCleanState = () => {},
            clearPendingMounts = () => {},
            renderPlayerInventorySummary = () => {},
            recordAction = () => {},
            getCurrentPlayerLabel = () => t("Spieler"),
            getAnalysisLogic = () => null,
            resetUndoRedoForUnloadedPlayer = () => {},
            clearGridSearch = () => {},
            clearLoadError = () => {},
            confirmLocalWorldAccessBeforeOpen = async () => true,
            loadBackupsList = () => {},
            showLoading = () => {},
            hideLoading = () => {},
            onLoadBusyChanged = () => {},
            defaultMaxDamage = 32767,
            appConfig = {},
            exportBlocked = () => false,
            api = null,
        } = deps;
        const {
            playersList,
            playerManagerSearch,
            playerManager,
            inventoryContainer,
            btnExportPlayer,
            btnImportPlayer,
            btnSave,
            btnUndo,
            btnRedo,
            btnRefreshPlayers,
            playerInventorySummary,
            emptyState,
            detailEditorPanel,
            multiSelectPanel,
            dashboardPanel,
            recentWorldsEl,
            recentWorldsList,
            loadButton,
            worldPathInput,
            worldSearchInput,
            worldNameElement,
            worldBanner,
        } = elements;
        let playerApi = api;
        let playerLoadRequestId = 0;
        let playerListRequestId = 0;
        let worldLoadRequestId = 0;
        let playerLoadAbort = null;
        let playerListAbort = null;
        let worldLoadAbort = null;
        let playerLoadingOverlayRequestId = null;
        const pendingLoads = new Set();
        const lastPlayerByWorld = new Map();
        let wasLoading = false;
        const aliasEditor = elements.aliasDialog && !appConfig.read_only
            ? window.MCBEPlayerAliases.createAliasEditor({
                dialog: elements.aliasDialog, getState, getPlayerApi, isLoading, buildErrorMessage,
                onSaved: applyPlayerAlias,
            }) : null;

        function renderAliasWarning(data) {
            if (!elements.aliasWarning) return;
            elements.aliasWarning.textContent = data.alias_warning || "";
            elements.aliasWarning.hidden = !data.alias_warning;
        }

        function applyPlayerAlias(player, patch) {
            const state = getState();
            Object.assign(player, patch);
            if (state.currentPlayerKey === player.player_key && state.currentPlayer) {
                Object.assign(state.currentPlayer, patch);
                if (state.currentPlayer.editable) {
                    renderPlayerInventorySummary();
                    saveWorkspace({ player_key: player.player_key, player_label: playerLabel(player), world_path: state.worldPath });
                }
                scheduleWorldPresenceUpdate();
            }
            renderPlayersList();
            renderPlayerToolOptions();
            renderStatusCenter();
            renderWorldAnalysis();
            showToast(patch.alias ? t("Alias gespeichert.") : t("Alias entfernt."), "success");
            // The search filter runs after the list mutation and may hide a renamed entry.
            queueMicrotask(() => {
                const row = [...playersList.querySelectorAll(".player-row")].find(el => el.dataset.playerKey === player.player_key);
                const button = row?.nextElementSibling;
                (button?.getClientRects().length ? button : playerManagerSearch)?.focus();
            });
        }

        function isLoading() {
            // Superseded responses may still be pending, but must neither keep
            // the editor locked nor release a newer request's lock on completion.
            return [...pendingLoads].some(load => load.isCurrent());
        }

        function syncLoadBusyState() {
            const loading = isLoading();
            if (loading === wasLoading) return;
            wasLoading = loading;
            onLoadBusyChanged(loading);
        }

        async function whileLoading(isCurrent, action) {
            const load = { isCurrent };
            pendingLoads.add(load);
            try {
                syncLoadBusyState();
                return await action();
            } finally {
                pendingLoads.delete(load);
                syncLoadBusyState();
            }
        }

        function invalidatePlayerLoad() {
            cancelPlayerToolReads();
            playerLoadRequestId += 1;
            playerLoadAbort?.abort();
            playerLoadAbort = null;
            playerListAbort?.abort();
            playerListAbort = null;
            syncLoadBusyState();
            if (playerLoadingOverlayRequestId !== null) {
                playerLoadingOverlayRequestId = null;
                hideLoading();
            }
        }

        function logLoadStatus(message, type = "") {
            logStatus(message, type, { key: PLAYER_LOAD_STATUS_KEY });
        }

        function getPlayerApi() {
            if (!playerApi) {
                if (!window.MCBEPlayerApi?.createPlayerApiClient) {
                    throw new Error("MCBEPlayerApi must be loaded before player-load API calls.");
                }
                playerApi = window.MCBEPlayerApi.createPlayerApiClient({
                    withCsrf,
                    parseJsonResponse,
                    buildErrorMessage,
                });
            }
            return playerApi;
        }

        function resetLoadedPlayerState({ showEmptyState = true } = {}) {
            invalidatePlayerLoad();
            const state = getState();
            discardEditorDrafts();
            // Clearing mounts may notify the dirty-state observer. Finish by
            // assigning the unloaded state so that notification cannot keep it dirty.
            clearPendingMounts();
            setState({
                inventory: {},
                enderChestInventory: {},
                hasEnderChest: false,
                enderChestCreateRequiresConfirmation: false,
                inventoryCreateRequiresConfirmation: false,
                currentPlayerKey: "",
                currentPlayer: null,
                currentPlayerRevision: "",
                loadedWorldFingerprint: "",
                currentPlayerServerGuardEpoch: state.currentServerGuardEpoch || 0,
                currentPlayerServerGuardToken: state.currentServerGuardToken || "",
                playerStats: {
                    pos: [0.0, 70.0, 0.0],
                    dimension_id: null,
                    health: 20.0,
                    gamemode: 0,
                    xp_level: 0,
                    xp_progress: 0.0,
                    food_level: 20,
                    food_saturation: 20.0,
                },
                playerEffects: [],
                playerAbilities: {},
                effectsDb: {},
                hiddenUnknownSlots: { inventory: 0, ender_chest: 0 },
                protectedKnownSlots: { inventory: [], ender_chest: [] },
                protectedNbt: {},
                currentCompatibility: {},
                lastPlayerExportDir: "",
                isDirty: false,
            });
            // Clearing the view is not a successful reload. Keep write
            // protection through failed refreshes and export-only selections.
            clearSelection();
            resetUndoRedoForUnloadedPlayer();
            if (btnExportPlayer) btnExportPlayer.disabled = true;
            updatePlayerExportFolderControl();
            if (btnImportPlayer) btnImportPlayer.disabled = true;
            if (btnSave) btnSave.disabled = true;
            if (btnUndo) btnUndo.disabled = true;
            if (btnRedo) btnRedo.disabled = true;
            if (inventoryContainer) inventoryContainer.style.display = "none";
            if (playerInventorySummary) playerInventorySummary.style.display = "none";
            if (emptyState) emptyState.style.display = showEmptyState ? "flex" : "none";
            if (detailEditorPanel) detailEditorPanel.style.display = "none";
            if (multiSelectPanel) multiSelectPanel.style.display = "none";
            if (dashboardPanel) dashboardPanel.style.display = "none";
            getInventoryViewPreferences()?.applyEnderChestVisibility?.();
            updateImportControls();
            scheduleWorldPresenceUpdate();
            renderPlayerToolOptions();
            renderStatusCenter();
            updateAppMode();
        }

        async function selectReadOnlyPlayer(player, skipDirtyCheck = false) {
            invalidatePlayerLoad();
            let requestId = playerLoadRequestId;
            const requestedWorldPath = getState().worldPath;
            const isCurrent = () => requestId === playerLoadRequestId && requestedWorldPath === getState().worldPath;
            return whileLoading(isCurrent, async () => {
                if (!skipDirtyCheck && hasUnsavedPlayerChanges()) {
                    const ok = await showConfirmDialog(t("Es gibt ungespeicherte Änderungen. Fortfahren?"));
                    if (!ok) return false;
                }
                if (!isCurrent()) return false;
                resetLoadedPlayerState({ showEmptyState: false });
                requestId = playerLoadRequestId;
                syncLoadBusyState();
                setState({ currentPlayerKey: player.player_key || "", currentPlayer: player });
                if (btnExportPlayer) btnExportPlayer.disabled = !player.exportable || exportBlocked();
                updateImportControls();
                renderPlayersList();
                if (!player.exportable) {
                    copyTextToClipboard(buildPlayersDiagnosticsText(), t("Spieler-Diagnose kopiert."));
                    logLoadStatus(player.reason, "warning");
                } else {
                    scheduleWorldPresenceUpdate();
                    if (!isCurrent()) return false;
                    setWorkflowView("player", { scroll: false });
                    logLoadStatus(t("{player} ausgewählt – nur Export möglich.", { player: getCurrentPlayerLabel() }), "warning");
                }
                updateWriteControlsSafe();
                return true;
            });
        }

        const selectExportOnlyPlayer = selectReadOnlyPlayer;

        function updateWriteControlsSafe() {
            deps.updateWriteControls?.();
        }

        function playerLoadLabel(playerKey) {
            const player = (getState().players || []).find(candidate => candidate.player_key === playerKey);
            return playerLabel(player) || playerKey || t("Spieler");
        }

        async function choosePlayer(player, row) {
            const select = skip => player.editable
                ? loadPlayer(player.player_key, skip)
                : selectReadOnlyPlayer(player, skip);
            const { worldPath, currentPlayerKey, currentPlayer } = getState();
            if (!currentPlayerKey || currentPlayerKey === player.player_key || !currentPlayer?.editable
                || !getPlayerSwitchInfo || !reviewPlayerSwitch) return select(false);
            if (!hasUnsavedPlayerChanges()) return select(true);
            const info = getPlayerSwitchInfo();

            invalidatePlayerLoad();
            const request = playerLoadRequestId;
            const isCurrent = () => {
                const state = getState();
                return request === playerLoadRequestId && state.worldPath === worldPath
                    && state.currentPlayerKey === currentPlayerKey && state.players.includes(player);
            };
            const target = playerLabel(player) || t("Spieler");
            const message = [
                info.openInputs || !info.count
                    ? t("Du hast noch offene Eingaben. Prüfe sie vor dem Wechsel zu „{target}“.", { target })
                    : info.count === 1
                        ? t("Vor dem Wechsel zu „{target}“ kannst du eine Änderung prüfen.", { target })
                        : t("Vor dem Wechsel zu „{target}“ kannst du {count} Änderungen prüfen.", { target, count: info.count }),
                info.mounts && t("Deine Wahl gilt auch für vorgemerkte Reittiere."),
                hasStagedVillagers() && t("Vorgemerkte Dorfbewohner werden mitgespeichert. Beim Verwerfen bleiben sie vorgemerkt."),
            ].filter(Boolean).join("\n\n");
            const choice = await whileLoading(isCurrent, () => showConfirmDialog(message, {
                heading: t("Änderungen für „{player}“ speichern?", { player: getCurrentPlayerLabel() }),
                okLabel: t("Speichern und wechseln"),
                discardLabel: t("Verwerfen und wechseln"),
            }));
            if (!isCurrent()) return false;
            row.focus?.({ preventScroll: true });
            if (choice === "discard") return select(true);
            // End the load lock before the review validates open player fields.
            if (choice === true) reviewPlayerSwitch({ target, isCurrent, load: () => select(true) });
            return false;
        }

        function renderPlayersList() {
            const state = getState();
            if (!playersList) return;
            playersList.innerHTML = "";
            if (!state.players?.length) {
                playersList.innerHTML = playerListStatusHtml("empty");
                return;
            }
            state.players.forEach(player => {
                const model = playerRowModel(player, state.currentPlayerKey);
                if (!state.currentPlayerKey && player.editable && lastPlayerByWorld.get(state.worldPath) === player.player_key) {
                    model.meta = [t("Zuletzt geöffnet"), model.meta].filter(Boolean).join(" · ");
                }
                const row = playerRowElement(model);
                if (player.editable || player.exportable || player.reason) {
                    row.addEventListener("click", () => choosePlayer(player, row));
                }
                playersList.appendChild(aliasEditor ? aliasEditor.wrapRow(player, row) : row);
            });
        }

        async function loadPlayersList(selectFirst = true) {
            const requestId = ++playerListRequestId;
            playerListAbort?.abort();
            const requestedWorldPath = getState().worldPath;
            const requestedPlayerContextId = playerLoadRequestId;
            if (!requestedWorldPath) return false;
            if (hasUnsavedPlayerChanges()) {
                const ok = await showConfirmDialog(t("Es gibt ungespeicherte Änderungen. Fortfahren?"));
                if (!ok) {
                    logLoadStatus(t("Aktualisierung der Spielerliste abgebrochen."), "warning");
                    return false;
                }
                if (requestId !== playerListRequestId || requestedWorldPath !== getState().worldPath
                    || requestedPlayerContextId !== playerLoadRequestId) return false;
            }
            logLoadStatus(t("Suche Spieler in der Welt..."), "running");
            resetLoadedPlayerState({ showEmptyState: false });
            const playerContextId = playerLoadRequestId;
            const listContextIsCurrent = () => requestId === playerListRequestId
                && requestedWorldPath === getState().worldPath && playerContextId === playerLoadRequestId;
            if (playerManager) playerManager.style.display = "flex";
            if (playersList) playersList.innerHTML = playerListStatusHtml("loading");
            const controller = new AbortController();
            playerListAbort = controller;
            try {
                const data = await getPlayerApi().listPlayers(requestedWorldPath, {
                    signal: controller.signal,
                    onProgress: progress => { if (listContextIsCurrent()) logLoadStatus(readProgressText(progress), "running"); },
                });
                if (!listContextIsCurrent()) return false;
                if (!data.success) {
                    if (playersList) playersList.innerHTML = playerListStatusHtml("loadError");
                    const msg = buildErrorMessage(data, t("Spieler konnten nicht geladen werden."));
                    logLoadStatus(msg, "error");
                    renderLoadError(data, t("Spieler konnten nicht geladen werden."));
                    return false;
                }
                setState({ players: data.players || [], playerScan: data.player_scan || "" });
                renderAliasWarning(data);
                renderPlayersList();
                renderPlayerToolOptions();
                renderWorldAnalysis();
                scheduleWorldPresenceUpdate();
                if (!listContextIsCurrent()) return false;
                const firstEditable = (getState().players || []).find(p => p.editable);
                if (selectFirst && firstEditable) {
                    const loaded = await loadPlayer(firstEditable.player_key);
                    if (!loaded) return false;
                    if (requestId !== playerListRequestId || requestedWorldPath !== getState().worldPath) return false;
                } else if (!firstEditable) {
                    setWorkflowView("player", { scroll: false });
                    logLoadStatus(t("Keine editierbaren Spieler erkannt. Read-only Datensätze können nur exportiert werden."), "warning");
                } else {
                    logLoadStatus(t("Spielerliste aktualisiert: {count} Datensätze.", {
                        count: getState().players.length,
                    }), "info");
                }
                return true;
            } catch (e) {
                if (!listContextIsCurrent()) return false;
                if (e?.name === "AbortError") return false;
                console.error("loadPlayersList:", e);
                if (playersList) playersList.innerHTML = playerListStatusHtml("connectionError");
                const data = readFailure(e, t("Verbindungsfehler beim Laden der Spieler."));
                logLoadStatus(buildErrorMessage(data), "error");
                renderLoadError(data, t("Verbindungsfehler beim Laden der Spieler."));
                return false;
            } finally {
                if (playerListAbort === controller) playerListAbort = null;
            }
        }

        async function loadPlayer(playerKey, skipDirtyCheck = false, options = {}) {
            invalidatePlayerLoad();
            const requestId = playerLoadRequestId;
            const requestedWorldPath = getState().worldPath;
            return whileLoading(
                () => requestId === playerLoadRequestId && requestedWorldPath === getState().worldPath,
                () => performPlayerLoad(playerKey, skipDirtyCheck, options, requestId, requestedWorldPath),
            );
        }

        async function performPlayerLoad(playerKey, skipDirtyCheck, options, requestId, requestedWorldPath) {
            const { showLoadingOverlay = true } = options || {};
            if (!skipDirtyCheck && hasUnsavedPlayerChanges()) {
                const reloading = getState().currentPlayerKey === playerKey;
                const message = [
                    reloading
                        ? t("„{player}“ neu laden? Dabei gehen ungespeicherte Änderungen verloren.", { player: getCurrentPlayerLabel() })
                        : getState().currentPlayerKey && t("Beim Wechsel gehen ungespeicherte Spieleränderungen und vorgemerkte Reittiere verloren."),
                    reloading && getPlayerSwitchInfo?.().mounts && t("Auch vorgemerkte Reittiere werden verworfen."),
                    hasStagedVillagers() && t("Vorgemerkte Änderungen an Dorfbewohnern bleiben erhalten."),
                    !reloading && t("Spieler trotzdem wechseln?"),
                ].filter(Boolean).join(" ");
                const ok = await showConfirmDialog(message, reloading ? { okLabel: t("Verwerfen und neu laden") } : {});
                if (!ok) {
                    if (reloading) logLoadStatus(t("Neuladen abgebrochen."), "info");
                    else logLoadStatus(t("Spielerwechsel abgebrochen."), "warning");
                    return false;
                }
                if (requestId !== playerLoadRequestId || requestedWorldPath !== getState().worldPath) return false;
            }
            logLoadStatus(t("Lade Spieler..."), "running");
            const controller = new AbortController();
            playerLoadAbort = controller;
            const cancelRead = () => controller.abort();
            if (showLoadingOverlay) {
                showLoading(t("{player} wird geladen...", { player: playerLoadLabel(playerKey) }), { onCancel: cancelRead });
                playerLoadingOverlayRequestId = requestId;
            }
            try {
                let statusRequestOrder = beginServerStatusRequest();
                const data = await getPlayerApi().loadPlayer(requestedWorldPath, playerKey, {
                    signal: controller.signal,
                    operationContext: statusRequestOrder,
                    onOperation: originalOrder => { statusRequestOrder = originalOrder; },
                    onProgress: progress => {
                        if (requestId !== playerLoadRequestId || requestedWorldPath !== getState().worldPath) return;
                        if (showLoadingOverlay || options.worldLoadOverlay) showLoading(readProgressText(progress), { onCancel: cancelRead });
                    },
                });
                if (requestId !== playerLoadRequestId || requestedWorldPath !== getState().worldPath) return false;
                if (!data.success) {
                    const msg = buildErrorMessage(data, t("Spieler konnte nicht geladen werden."));
                    logLoadStatus(msg, "error");
                    renderLoadError(data, t("Spieler konnte nicht geladen werden."));
                    return false;
                }

                // Ein erfolgreicher Reload ersetzt den gesamten lokalen Spielerzustand.
                // Vorgemerkte Mounts gehören zu dem zuvor geladenen Spieler und dürfen
                // weder als sauberer Zustand des neuen Spielers übernommen noch später
                // relativ zu dessen Position geschrieben werden.
                discardEditorDrafts();
                clearPendingMounts();
                const state = getState();
                const listed = state.players?.find(player => player.player_key === playerKey);
                if (listed && data.player?.player_key === playerKey && "alias_revision" in data.player) {
                    Object.assign(listed, data.player, { saved_name: data.player.saved_name, name_source: data.player.name_source });
                    renderAliasWarning(data);
                }
                const responseServerEpoch = normalizeServerGuardEpoch(data.server_guard_epoch);
                const nextServerEpoch = Math.max(state.currentServerGuardEpoch || 0, responseServerEpoch);
                const nextPlayerServerEpoch = normalizeServerGuardEpoch(
                    data.player_server_guard_epoch ?? data.server_guard_epoch,
                );
                const responseServerGuardToken = typeof data.server_guard_token === "string"
                    ? data.server_guard_token
                    : "";
                const nextPlayerServerGuardToken = typeof data.player_server_guard_token === "string"
                    ? data.player_server_guard_token
                    : responseServerGuardToken;
                const nextInventory = data.inventory || {};
                const nextEnder = data.ender_chest || {};
                annotateItemOrigins(nextInventory, playerKey, "inventory");
                annotateItemOrigins(nextEnder, playerKey, "ender_chest");
                // A missing numeric tag is not equal to an explicitly entered 0 or 20.
                // Keep absence in the draft and its undo snapshots, never the display fallback.
                const { stat_fields_unreadable: unreadable = [], ...nextProtectedNbt } = data.protected_nbt || {};
                const nextStats = { ...data.stats };
                for (const field of unreadable) {
                    if (Object.hasOwn(nextStats, field)) nextStats[field] = null;
                }
                const nextHiddenUnknownSlots = data.hidden_unknown_slots || { inventory: 0, ender_chest: 0 };
                const addableItems = new Set(data.addable_items || []);

                setState({
                    currentPlayerKey: playerKey,
                    currentPlayer: data.player,
                    currentPlayerRevision: data.player_revision || "",
                    loadedWorldFingerprint: data.world_fingerprint || "",
                    currentServerGuardEpoch: nextServerEpoch,
                    currentPlayerServerGuardEpoch: nextPlayerServerEpoch,
                    currentPlayerServerGuardToken: nextPlayerServerGuardToken,
                    inventory: nextInventory,
                    enderChestInventory: nextEnder,
                    hasEnderChest: data.has_ender_chest === true,
                    enderChestCreateRequiresConfirmation: !Boolean(data.player?.has_ender_chest_tag),
                    protectedNbt: nextProtectedNbt,
                    inventoryCreateRequiresConfirmation: data.player?.inventory_create_requires_confirmation === true || (data.player?.has_inventory_tag === false && !nextProtectedNbt.inventory_opaque),
                    effectsCreateRequiresConfirmation: nextProtectedNbt.has_active_effects_tag === false && !nextProtectedNbt.active_effects_opaque,
                    abilitiesCreateRequiresConfirmation: nextProtectedNbt.has_abilities_tag === false && !nextProtectedNbt.abilities_opaque,
                    effectsTouched: false,
                    abilitiesTouched: false,
                    itemsDb: data.items_db,
                    compatItemAliases: data.compat_item_aliases || {},
                    addableItems,
                    deepFreeze: data.deep_freeze === true,
                    offhandItems: data.offhand_parity === true ? addableItems : null,
                    blockOnlyItems: new Set(data.block_only_items || []),
                    blockItems: new Set(data.block_items || []),
                    itemAvailability: data.item_availability || {},
                    enchDb: data.ench_db,
                    enchantmentCompatibility: data.enchantment_compatibility || {},
                    itemComponents: data.item_components || {},
                    effectsDb: data.effects_db || {},
                    stackLimits: data.stack_limits || { "__default__": 1 },
                    maxDamage: data.max_damage || { "__default__": defaultMaxDamage },
                    playerStats: nextStats,
                    playerEffects: data.effects || [],
                    playerAbilities: data.abilities || {},
                    hiddenUnknownSlots: nextHiddenUnknownSlots,
                    currentCompatibility: data.compatibility || {},
                    gridFilter: "",
                });
                clearLoadedPlayerStaleState();
                if (data.write_gate) {
                    renderServerStatus(data, { requestOrder: statusRequestOrder });
                }
                const latestState = getState();
                const staleAtLoad = data.server_guard_stale === true
                    || (
                        responseServerGuardToken
                        && nextPlayerServerGuardToken
                        && (latestState.currentServerGuardToken || responseServerGuardToken) !== nextPlayerServerGuardToken
                    )
                    || (
                        !responseServerGuardToken
                        && appConfig?.require_server_offline === true
                        && nextServerEpoch > nextPlayerServerEpoch
                    );
                if (staleAtLoad) {
                    const staleReason = t(
                        data.server_guard_stale_reason_key
                            || data.server_guard_stale_reason
                            || "Nur ansehen: Der Bedrock-Server wurde seit dem Laden dieses Spielers online gesehen. Stoppe den Server und lade den Spieler neu, um ihn zu bearbeiten.",
                    );
                    markLoadedPlayerStale(staleReason);
                }
                saveWorkspace({ player_key: playerKey, player_label: playerLabel(data.player) || playerKey, world_path: state.worldPath, world_name: worldNameElement?.textContent || state.worldPath });
                updateProtectedKnownSlotsFromMeta(nextHiddenUnknownSlots);
                if (options.refreshIcons !== false) loadLocalIconIndex({ rescan: false });
                else renderIconHints(); // The world's icon request may have finished before automatic player selection.
                if (inventoryContainer) inventoryContainer.style.display = "flex";
                if (btnExportPlayer) btnExportPlayer.disabled = !data.player?.exportable || exportBlocked();
                updateImportControls();
                renderStatsForm();
                clearTouchedStatsFields();
                setStatsProtectionUI();
                buildGrids();
                getInventoryViewPreferences()?.applyInventoryViewPreferences?.();
                getInventoryViewPreferences()?.applyEnderChestVisibility?.();
                clearGridSearch();
                updateGridVisuals();
                clearSelection();
                markCleanState();
                renderPlayerInventorySummary();
                recordAction(t("{player} geladen", { player: getCurrentPlayerLabel() }), "load");
                updateAppMode();
                lastPlayerByWorld.set(requestedWorldPath, playerKey);
                renderPlayersList();
                renderPlayerToolOptions();
                renderStatusCenter();
                renderWorldAnalysis();
                // Presence has its own bounded transport and selection guards.
                // It must not extend the load overlay after the player is ready.
                scheduleWorldPresenceUpdate();
                if (requestId !== playerLoadRequestId || requestedWorldPath !== getState().worldPath) return false;
                setWorkflowView(workflowViewAfterPlayerLoad(getActiveWorkflowView()), { scroll: false });
                const analysis = getAnalysisLogic();
                const loadProtectionMessages = analysis?.currentLoadProtectionMessages?.() || [];
                if (loadProtectionMessages.length > 0) {
                    const warning = analysis.playerLoadStatusMessage();
                    logLoadStatus(warning, "warning");
                } else {
                    logLoadStatus(t("{player} geladen", { player: getCurrentPlayerLabel() }), "info");
                }
                for (const warning of data.catalog_warnings || []) {
                    logLoadStatus(warning, "warning");
                    showToast(warning, "warning", 8000);
                }
                return true;
            } catch (e) {
                if (requestId !== playerLoadRequestId || requestedWorldPath !== getState().worldPath) return false;
                if (e?.name === "AbortError") {
                    logLoadStatus(t("Laden abgebrochen."), "warning");
                    return false;
                }
                console.error("loadPlayer:", e);
                const data = readFailure(e, t("Verbindungsfehler beim Laden des Spielers."));
                logLoadStatus(buildErrorMessage(data), "error");
                renderLoadError(data, t("Verbindungsfehler beim Laden des Spielers."));
                return false;
            } finally {
                if (playerLoadAbort === controller) playerLoadAbort = null;
                if (playerLoadingOverlayRequestId === requestId) {
                    playerLoadingOverlayRequestId = null;
                    hideLoading();
                }
            }
        }



        async function loadWorldFromInput() {
            const requestId = ++worldLoadRequestId;
            worldLoadAbort?.abort();
            playerListAbort?.abort();
            return whileLoading(
                () => requestId === worldLoadRequestId,
                () => performWorldLoad(requestId),
            );
        }

        async function performWorldLoad(requestId) {
            // A world change invalidates every player response started for the
            // previously selected world, even before the new world request has
            // completed.
            invalidatePlayerLoad();
            playerListRequestId += 1;
            clearLoadError();
            const state = getState();
            if (hasUnsavedChanges()) {
                const ok = await showConfirmDialog(t("Es gibt ungespeicherte Änderungen. Welt trotzdem wechseln?"));
                if (!ok) {
                    logLoadStatus(t("Weltwechsel abgebrochen."), "warning");
                    return false;
                }
                if (requestId !== worldLoadRequestId) return false;
            }

            const nextWorldPath = String(state.selectedWorld?.path ?? worldPathInput?.value ?? state.worldPath ?? "").trim();
            if (!nextWorldPath) {
                logLoadStatus(t("Bitte erst eine Welt auswählen oder einen direkten Weltordner angeben."), "error");
                worldSearchInput?.focus?.();
                return false;
            }

            const localAccessOk = await confirmLocalWorldAccessBeforeOpen(nextWorldPath);
            if (requestId !== worldLoadRequestId) return false;
            if (!localAccessOk) {
                logLoadStatus(t("Laden abgebrochen. Schließe Minecraft/Server, bevor du die Welt öffnest."), "warning");
                return false;
            }

            if (loadButton) loadButton.disabled = true;
            const controller = new AbortController();
            worldLoadAbort = controller;
            const cancelRead = () => { controller.abort(); playerLoadAbort?.abort(); };
            showLoading(t("1/2 Welt prüfen und Spieler erkennen..."), { onCancel: cancelRead });
            logLoadStatus(t("Lade Welt und Spieler..."), "running");
            try {
                const data = await getPlayerApi().listPlayers(nextWorldPath, {
                    signal: controller.signal,
                    onProgress: progress => {
                        if (requestId === worldLoadRequestId) showLoading(readProgressText(progress), { onCancel: cancelRead });
                    },
                });
                if (requestId !== worldLoadRequestId) return false;

                if (!data.success) {
                    const msg = buildErrorMessage(data, t("Welt konnte nicht geladen werden."));
                    logLoadStatus(msg, "error");
                    renderLoadError(data, t("Welt konnte nicht geladen werden."), nextWorldPath);
                    showToast(t("Welt konnte nicht geladen werden – Details stehen unter dem Pfadfeld."), "error", 6000);
                    return false;
                }

                showLoading(t("2/2 Spieler vorbereiten..."), { onCancel: cancelRead });
                const nextPlayers = data.players || [];
                // Never attach the previous player's inventory/revision to the
                // new world, including when the following player read fails.
                resetLoadedPlayerState({ showEmptyState: false });
                setState({ worldPath: nextWorldPath, players: nextPlayers, playerScan: data.player_scan || "" });
                // Storage can open before (or without) a player selection.
                loadLocalIconIndex({ rescan: false });
                // Invalidate the old world's actions immediately. A hidden
                // backup scan would compete with player reads for the world lock.
                loadBackupsList({ deferIfHidden: true });
                renderAliasWarning(data);
                if (playerManagerSearch) playerManagerSearch.value = "";
                // This explicit world read succeeded, including empty worlds.
                // A reset or a list refresh alone cannot establish that fact.
                clearLoadedPlayerStaleState();
                if (worldNameElement) worldNameElement.innerText = data.world_name;
                if (worldBanner) worldBanner.style.display = "flex";
                if (playerManager) playerManager.style.display = "flex";
                renderPlayersList();
                recordAction(t("Welt geladen: {world}", { world: data.world_name || nextWorldPath }), "load");
                saveRecentWorld(nextWorldPath, data.world_name);
                renderRecentWorlds();
                renderWorldAnalysis();

                const editablePlayers = nextPlayers.filter(player => player.editable);
                if (editablePlayers.length === 1) {
                    const playerLoaded = await loadPlayer(editablePlayers[0].player_key, true, {
                        showLoadingOverlay: false, worldLoadOverlay: true, refreshIcons: false,
                    });
                    if (requestId !== worldLoadRequestId) return false;
                    if (!playerLoaded) return false;
                } else {
                    renderPlayerToolOptions();
                    scheduleWorldPresenceUpdate();
                    if (requestId !== worldLoadRequestId) return false;
                    updateAppMode();
                    setWorkflowView("player", { scroll: true });
                    if (editablePlayers.length) {
                        logLoadStatus(t("Welt geladen. Wähle einen Spieler aus."), "info");
                    } else {
                        logLoadStatus(t("Welt geladen, aber keine editierbaren Spieler erkannt. Details stehen in der Spieler-Liste und in der Spieler-Diagnose."), "warning");
                    }
                }
                return true;
            } catch (e) {
                if (requestId !== worldLoadRequestId) return false;
                if (e?.name === "AbortError") {
                    logLoadStatus(t("Laden abgebrochen."), "warning");
                    return false;
                }
                console.error("loadWorldFromInput:", e);
                const data = readFailure(e, t("Verbindungsfehler beim Laden der Welt."));
                logLoadStatus(buildErrorMessage(data), "error");
                renderLoadError(data, t("Verbindungsfehler beim Laden der Welt."), nextWorldPath);
                return false;
            } finally {
                if (worldLoadAbort === controller) worldLoadAbort = null;
                if (requestId === worldLoadRequestId) {
                    hideLoading();
                    if (loadButton) loadButton.disabled = false;
                }
            }
        }

        function saveRecentWorld(path, name) {
            saveWorkspace({ world_path: path, world_name: name || path });
            deps.clearRecentWorldSession?.();
        }

        function renderRecentWorlds() {
            if (recentWorldsEl) recentWorldsEl.style.display = "none";
            if (recentWorldsList) recentWorldsList.innerHTML = "";
        }

        function wire() {
            btnRefreshPlayers?.addEventListener?.("click", () => loadPlayersList(false));
        }

        return {
            isLoading,
            invalidatePlayerReads: (worldPath, playerKey) => playerApi?.invalidatePlayerReads(worldPath, playerKey),
            loadPlayer,
            loadPlayersList,
            loadWorldFromInput,
            renderPlayersList,
            renderRecentWorlds,
            resetLoadedPlayerState,
            saveRecentWorld,
            selectExportOnlyPlayer,
            selectReadOnlyPlayer,
            wire,
        };
    }

    function collectPlayerLoadElements(doc = document) {
        return {
            playersList: doc.getElementById("playersList"),
            aliasDialog: doc.getElementById("playerAliasDialog"),
            aliasWarning: doc.getElementById("playerAliasWarning"),
            playerManagerSearch: doc.getElementById("playerManagerSearch"),
            playerManager: doc.getElementById("playerManager"),
            inventoryContainer: doc.getElementById("inventoryContainer"),
            btnExportPlayer: doc.getElementById("btnExportPlayer"),
            btnImportPlayer: doc.getElementById("btnImportPlayer"),
            btnSave: doc.getElementById("btnSave"),
            btnUndo: doc.getElementById("btnUndo"),
            btnRedo: doc.getElementById("btnRedo"),
            btnRefreshPlayers: doc.getElementById("btnRefreshPlayers"),
            playerInventorySummary: doc.getElementById("playerInventorySummary"),
            emptyState: doc.getElementById("emptyState"),
            detailEditorPanel: doc.getElementById("detailEditorPanel"),
            multiSelectPanel: doc.getElementById("multiSelectPanel"),
            dashboardPanel: doc.getElementById("dashboardPanel"),
            recentWorldsEl: doc.getElementById("recentWorlds"),
            recentWorldsList: doc.getElementById("recentWorldsList"),
            loadButton: doc.getElementById("btnLoad"),
            worldPathInput: doc.getElementById("worldPath"),
            worldSearchInput: doc.getElementById("worldSearchInput"),
            worldNameElement: doc.getElementById("worldName"),
            worldBanner: doc.getElementById("worldBanner"),
        };
    }

    function createInventoryPlayerLoadController({ doc = document, ...deps } = {}) {
        return createPlayerLoadController({
            ...deps,
            elements: collectPlayerLoadElements(doc),
        });
    }

    window.MCBEPlayerLoadController = {
        collectPlayerLoadElements,
        createInventoryPlayerLoadController,
        createPlayerLoadController,
        workflowViewAfterPlayerLoad,
    };
}());
