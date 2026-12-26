(function () {
    "use strict";

    const t = window.t || ((text, params) => String(text).replace(/\{(\w+)\}/g, (m, k) => (params && k in params ? String(params[k]) : m)));

    function hasLoadedEditablePlayer(context = {}) {
        return Boolean(context.currentPlayerKey && context.currentPlayer && context.inventoryVisible);
    }

    function hasLoadedMountReferencePlayer(context = {}) {
        return Boolean(context.worldPath && context.currentPlayerKey && context.currentPlayer);
    }

    function viewAllowed(view, context = {}) {
        if (view === "world" || view === "tools") return true;
        if (view === "player" || view === "villagers" || view === "storage" || view === "save") return Boolean(context.worldPath);
        if (view === "inventory" || view === "player-edit") return hasLoadedEditablePlayer(context);
        if (view === "mounts") return hasLoadedMountReferencePlayer(context);
        return false;
    }

    function fallbackView(context = {}) {
        if (hasLoadedEditablePlayer(context)) return context.activeWorkflowView === "save" ? "save" : "inventory";
        if (context.worldPath) return "player";
        return "world";
    }

    function viewTitle(view) {
        return {
            world: t("Welt auswählen"),
            player: t("Spieler wählen"),
            inventory: t("Inventar bearbeiten"),
            "player-edit": t("Spielerdaten bearbeiten"),
            mounts: t("Mounts erzeugen"),
            villagers: t("Dorfbewohner verwalten"),
            storage: t("Lager durchsuchen"),
            save: t("Änderungen prüfen & speichern"),
            tools: t("Tools & Diagnose"),
        }[view] || t("Arbeitsbereich");
    }

    function disabledReason(view, context = {}) {
        if (view === "world") return t("Welt suchen oder wechseln.");
        if ((view === "player" || view === "villagers" || view === "storage" || view === "save") && !context.worldPath) return t("Lade zuerst eine Welt.");
        if (view === "tools") return t("Diagnose, Icons, Backups und technische Details öffnen.");
        if ((view === "inventory" || view === "player-edit") && !hasLoadedEditablePlayer(context)) return t("Lade zuerst einen bearbeitbaren Spieler.");
        if (view === "mounts" && !hasLoadedMountReferencePlayer(context)) return t("Lade zuerst einen Spieler.");
        if (view === "save" && context.hasPendingSlotDraft) return t("Eingaben offen");
        if (view === "save" && context.hasPendingStatsDraft) return t("Spielerwerte übernehmen und prüfen");
        if (view === "save" && !context.isDirty) return t("Keine ungespeicherten Änderungen.");
        return viewTitle(view);
    }

    function unavailableMessage(view) {
        if (view === "inventory" || view === "player-edit") return t("Lade zuerst einen bearbeitbaren Spieler.");
        if (view === "mounts") return t("Lade zuerst einen Spieler.");
        if (view === "player" || view === "villagers" || view === "storage" || view === "save") return t("Lade zuerst eine Welt.");
        return t("Dieser Arbeitsbereich ist aktuell nicht verfügbar.");
    }

    function resolvedView(requestedView, context = {}) {
        const requested = String(requestedView || "world");
        return viewAllowed(requested, context) ? requested : fallbackView(context);
    }

    function navButtonModel(view, activeView, context = {}) {
        const active = view === activeView;
        return {
            active,
            ariaCurrent: active ? "page" : "false",
            disabled: !viewAllowed(view, context) || view === "save" && Boolean(context.hasPendingSlotDraft),
            title: disabledReason(view, context),
        };
    }

    function appBodyClassModel(context = {}) {
        return {
            "app-world-loaded": Boolean(context.worldPath),
            "app-player-loaded": hasLoadedEditablePlayer(context),
            "app-dirty": Boolean(context.isDirty),
        };
    }


    function createWorkflowShellController({
        doc = document,
        body = document.body,
        navButtons = [],
        getActiveView = () => "world",
        setActiveView = () => {},
        getContext = () => ({}),
        getScrollTarget = () => doc.body,
        showToast = () => {},
        switchToPlayerDashboard = () => {},
        renderSaveWorkflowPanel = () => {},
        renderToolsDashboard = () => {},
        renderMountsPanel = () => {},
        renderVillagersPanel = () => {},
        renderStoragePanel = () => {},
        guardSaveView = () => false,
    } = {}) {
        const buttons = Array.from(navButtons || []);

        function currentContext() {
            return getContext() || {};
        }

        function applyShellState() {
            const activeView = getActiveView();
            body.dataset.workflowView = activeView;
            // In der dedizierten Tools-Ansicht sollen die Werkzeug-Tabs sofort
            // sichtbar sein; im kombinierten Dashboard bleiben sie eingeklappt,
            // bis der Nutzer sie braucht.
            const toolsDetails = doc.getElementById("toolsSettingsDetails");
            if (toolsDetails && activeView === "tools") toolsDetails.open = true;
            refreshNavigation();
        }

        function refreshNavigation() {
            const activeView = getActiveView();
            const context = currentContext();
            buttons.forEach(btn => {
                const model = navButtonModel(btn.dataset.workflowView, activeView, context);
                btn.classList.toggle("active", model.active);
                btn.disabled = model.disabled;
                btn.title = model.title;
                btn.setAttribute("aria-current", model.ariaCurrent);
            });
        }

        function updateAppMode({ summary } = {}) {
            const classModel = appBodyClassModel(currentContext());
            Object.entries(classModel).forEach(([className, enabled]) => {
                body.classList.toggle(className, enabled);
            });
            setActiveView(resolvedView(getActiveView(), currentContext()));
            applyShellState();
            renderSaveWorkflowPanel(summary);
        }

        function setWorkflowView(view, { scroll = true, user = false, preserveEditor = false } = {}) {
            const requested = String(view || "world");
            if (requested === "save" && guardSaveView()) return;
            if (user && !viewAllowed(requested, currentContext())) showToast(unavailableMessage(requested), "warning", 2600);
            const activeView = resolvedView(requested, currentContext());
            setActiveView(activeView);
            applyShellState();

            if (!preserveEditor && (activeView === "player" || activeView === "player-edit")) switchToPlayerDashboard();
            if (activeView === "save") {
                renderSaveWorkflowPanel();
                if (user) doc.querySelector?.('[data-view-landing="save"]')?.focus?.({ preventScroll: true });
            }
            if (activeView === "tools") renderToolsDashboard();
            if (activeView === "mounts") renderMountsPanel();
            if (activeView === "villagers") renderVillagersPanel();
            if (activeView === "storage") renderStoragePanel();

            if (scroll || user) {
                const target = getScrollTarget(activeView) || doc.body;
                // The rail and the mobile review button can be used from deep
                // inside a long editor. Reveal a new view if its start is above us.
                if (scroll || target?.getBoundingClientRect?.().top < 0) {
                    target?.scrollIntoView?.({ behavior: "instant", block: "start" });
                }
            }
        }

        function wireNav() {
            buttons.forEach(btn => {
                btn.addEventListener("click", () => setWorkflowView(btn.dataset.workflowView, { scroll: false, user: true }));
            });
        }

        return { applyShellState, refreshNavigation, setWorkflowView, updateAppMode, wireNav };
    }




    function createInventoryEditorWorkflowShell({
        doc = document,
        body = document.body,
        navButtons = [],
        getActiveView = () => "world",
        setActiveView = () => {},
        getContext = () => ({}),
        targets = {},
        showToast = () => {},
        onPlayerView = () => {},
        onSaveView = () => {},
        onToolsView = () => {},
        onMountsView = () => {},
        onVillagersView = () => {},
        onStorageView = () => {},
        guardSaveView = () => false,
    } = {}) {
        const workflowShellController = createWorkflowShellController({
            doc,
            body,
            navButtons,
            getActiveView,
            setActiveView,
            getContext,
            showToast,
            getScrollTarget: view => view === "world" ? (targets.world || doc.body)
                : view === "player" ? targets.player
                : view === "mounts" ? targets.mounts
                : view === "villagers" ? targets.villagers
                : view === "storage" ? targets.storage
                : view === "save" ? targets.save
                : view === "tools" || view === "player-edit" ? targets.tools
                : targets.inventory,
            switchToPlayerDashboard: onPlayerView,
            renderSaveWorkflowPanel: onSaveView,
            renderToolsDashboard: onToolsView,
            renderMountsPanel: onMountsView,
            renderVillagersPanel: onVillagersView,
            renderStoragePanel: onStorageView,
            guardSaveView,
        });
        workflowShellController.wireNav();
        return {
            workflowShellController,
            setWorkflowView: (view, options = {}) => workflowShellController.setWorkflowView(view, options),
            updateAppMode: options => workflowShellController.updateAppMode(options),
            refreshNavigation: () => workflowShellController.refreshNavigation(),
        };
    }


    function createConfiguredInventoryEditorWorkflowShell({
        doc = document,
        state = {},
        actions = {},
        helpers = {},
    } = {}) {
        const inventoryContainer = doc.getElementById("inventoryContainer");
        return createInventoryEditorWorkflowShell({
            doc,
            body: doc.body,
            navButtons: Array.from(doc.querySelectorAll('[data-workflow-view]')),
            getActiveView: state.getActiveView || (() => "world"),
            setActiveView: state.setActiveView || (() => {}),
            getContext: () => ({
                activeWorkflowView: state.getActiveView?.() || "world",
                currentPlayer: state.getCurrentPlayer?.() || null,
                currentPlayerKey: state.getCurrentPlayerKey?.() || "",
                inventoryVisible: Boolean(inventoryContainer && inventoryContainer.style.display !== "none"),
                isDirty: Boolean(state.getIsDirty?.()),
                hasPendingSlotDraft: Boolean(state.getHasPendingSlotDraft?.()),
                hasPendingStatsDraft: Boolean(state.getHasPendingStatsDraft?.()),
                worldPath: state.getWorldPath?.() || "",
            }),
            targets: {
                world: doc.getElementById("worldPicker"),
                player: doc.getElementById("playerManager"),
                inventory: inventoryContainer,
                mounts: doc.getElementById("mountsPanel"),
                villagers: doc.getElementById("villagersPanel"),
                storage: doc.getElementById("storagePanel"),
                save: doc.getElementById("saveWorkflowPanel"),
                tools: doc.getElementById("dashboardPanel"),
            },
            showToast: helpers.showToast,
            onPlayerView: actions.onPlayerView,
            onSaveView: actions.onSaveView,
            onToolsView: actions.onToolsView,
            onMountsView: actions.onMountsView,
            onVillagersView: actions.onVillagersView,
            onStorageView: actions.onStorageView,
            guardSaveView: actions.guardSaveView,
        });
    }


    function createTabController({
        doc = document,
        buttonSelector = ".tab-btn",
        contentSelector = ".tab-content",
        buttonAttribute = "data-tab",
        activeClass = "active",
        onSwitch = () => {},
    } = {}) {
        function switchTo(tabId) {
            const target = String(tabId || "");
            doc.querySelectorAll(buttonSelector).forEach(btn => {
                const selected = btn.getAttribute(buttonAttribute) === target;
                btn.classList.toggle(activeClass, selected);
                if (btn.getAttribute("role") === "tab") {
                    btn.setAttribute("aria-selected", String(selected));
                    btn.tabIndex = selected ? 0 : -1;
                }
            });
            doc.querySelectorAll(contentSelector).forEach(content => {
                content.classList.toggle(activeClass, content.id === target);
            });
            onSwitch(target);
        }

        function wire() {
            doc.querySelectorAll(buttonSelector).forEach(btn => {
                btn.addEventListener("click", event => {
                    const targetTab = event.currentTarget.getAttribute(buttonAttribute);
                    if (targetTab) switchTo(targetTab);
                });
                if (btn.getAttribute?.("role") !== "tab") return;
                btn.addEventListener("keydown", event => {
                    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                    const tabs = [...btn.parentElement.querySelectorAll('[role="tab"]:not(:disabled):not([hidden])')];
                    const step = event.key === "ArrowRight" ? 1 : -1;
                    const index = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
                        : (tabs.indexOf(btn) + step + tabs.length) % tabs.length;
                    event.preventDefault();
                    switchTo(tabs[index].getAttribute(buttonAttribute));
                    tabs[index].focus();
                });
            });
        }

        return { switchTo, wire };
    }

    function isModalOpen(doc = document) {
        return Boolean(doc.querySelector?.("dialog[open]")
            || Array.from(doc.querySelectorAll?.(".modal-overlay, .loading-overlay") || [])
                .some(overlay => overlay.getClientRects().length > 0));
    }

    function createAppKeyboardController({
        doc = document,
        inventoryClipboardController = null,
        isEditableTextTarget = target => target?.matches?.("input, textarea, select, [contenteditable='true']"),
        undo = () => {},
        redo = () => {},
        saveButton = null,
        onDisabledSave = () => {},
        getActiveWorkflowView = () => "world",
        inventoryContainer = null,
        gridSearch = null,
        currentSelectionState = () => ({}),
        hasSelection = selection => Boolean(selection),
        clearSelection = () => {},
        showToast = () => {},
        handleWorkspaceShortcut = () => false,
    } = {}) {
        function handleKeydown(event) {
            // Modal dialogs make the page inert, but document listeners still
            // receive keyboard events. Keep editor actions outside all modals.
            if (isModalOpen(doc)) {
                if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") event.preventDefault();
                return;
            }
            // Header popovers have their own Escape handler. It may run
            // before or after this listener, depending on initialization.
            if (event.key === "Escape" && (event.defaultPrevented || event.repeat ||
                doc.querySelector?.("#focusSettingsPanel:not([hidden]), #focusServerStatusPanel:not([hidden])"))) return;
            if (handleWorkspaceShortcut(event)) return;
            const isEditableTarget = isEditableTextTarget(event.target);
            const key = event.key.toLowerCase();
            if ((event.ctrlKey || event.metaKey) && key === "z" && !event.shiftKey && !isEditableTarget) {
                event.preventDefault();
                undo();
                return;
            }
            if ((event.ctrlKey || event.metaKey) && (key === "y" || (key === "z" && event.shiftKey)) && !isEditableTarget) {
                event.preventDefault();
                redo();
                return;
            }
            if (inventoryClipboardController?.handleKeydown?.(event)) return;
            if ((event.ctrlKey || event.metaKey) && event.key === "s") {
                event.preventDefault();
                // A form can have a draft before any changes can be saved.
                if (event.repeat || getActiveWorkflowView() === "save") return;
                if (saveButton?.disabled) onDisabledSave();
                else saveButton?.click();
                return;
            }
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f" && !isEditableTarget) {
                if (getActiveWorkflowView() === "inventory" && inventoryContainer && inventoryContainer.style.display !== "none" && gridSearch) {
                    event.preventDefault();
                    gridSearch.focus();
                    gridSearch.select();
                }
            }
            if (event.key === "Escape" && !doc.querySelector('.modal-overlay[style*="flex"]')) {
                if (hasSelection(currentSelectionState())) {
                    event.preventDefault();
                    clearSelection();
                }
            }
        }

        function wire() {
            doc.addEventListener("keydown", handleKeydown);
        }

        return { handleKeydown, wire };
    }


    function createConfiguredAppKeyboardController({
        doc = document,
        inventoryClipboardController = null,
        actions = {},
        state = {},
        selection = {},
        helpers = {},
    } = {}) {
        return createAppKeyboardController({
            doc,
            inventoryClipboardController,
            isEditableTextTarget: helpers.isEditableTextTarget,
            undo: actions.undo,
            redo: actions.redo,
            saveButton: doc.getElementById("layoutSaveAction"),
            onDisabledSave: actions.onDisabledSave,
            getActiveWorkflowView: state.getActiveWorkflowView,
            inventoryContainer: doc.getElementById("inventoryContainer"),
            gridSearch: doc.getElementById("gridSearch"),
            currentSelectionState: selection.currentSelectionState,
            hasSelection: selection.hasSelection,
            clearSelection: selection.clearSelection,
            showToast: helpers.showToast,
            handleWorkspaceShortcut: actions.handleWorkspaceShortcut,
        });
    }

    function createConfiguredSlotTabController({ doc = document } = {}) {
        return createTabController({
            doc,
            buttonSelector: ".tab-btn",
            contentSelector: ".tab-content",
            buttonAttribute: "data-tab",
        });
    }

    function createConfiguredDashboardTabController({
        doc = document,
        loadAuditEvents = () => {},
        loadRuntimeDiagnostics = () => {},
        loadBackupsList = () => {},
    } = {}) {
        let lastTool = "dashDiagnostics";
        const controller = createTabController({
            doc,
            buttonSelector: ".tab-btn-dash",
            contentSelector: ".tab-content-dash",
            buttonAttribute: "data-tab-dash",
            onSwitch(tabId) {
                const active = toolsDetails?.querySelector?.(".tab-btn-dash.active");
                if (active?.getAttribute("data-tab-dash") === tabId) lastTool = tabId;
                if (tabId === "dashAudit") loadAuditEvents();
                if (tabId === "dashDiagnostics") loadRuntimeDiagnostics();
                if (tabId === "dashBackups") loadBackupsList();
            },
        });
        // When the collapsible tools section is closed while one of its tabs
        // is active, fall back to the player stats tab so no orphaned tool
        // panel stays visible below the collapsed section.
        const toolsDetails = doc.getElementById("toolsSettingsDetails");
        toolsDetails?.addEventListener("toggle", () => {
            if (toolsDetails.open) return;
            const activeButton = doc.querySelector(".tab-btn-dash.active");
            if (activeButton && toolsDetails.contains(activeButton)) {
                doc.querySelector('.tab-btn-dash[data-tab-dash="dashStats"]')?.click();
            }
        });
        return { ...controller, restoreTool: () => controller.switchTo(lastTool) };
    }




    function createDirtyStateController({
        getIsDirty = () => false,
        setIsDirty = () => {},
        getWorldPath = () => "",
        effectiveWriteGate = () => null,
        logStatus = () => {},
        clearStatus = () => false,
        transientDirtyNoticeCategory = "dirty",
        scheduleWorldPresenceUpdate = () => {},
        updateWriteControls = () => {},
        renderPlayerInventorySummary = () => {},
        renderStatusCenter = () => {},
        updateAppMode = () => {},
    } = {}) {
        function setDirty(dirty) {
            const changed = getIsDirty() !== dirty;
            setIsDirty(Boolean(dirty));
            // The final mode refresh renders the review once, from this edit.
            const summary = updateWriteControls({ deferReview: true });
            renderPlayerInventorySummary();
            if (changed && getWorldPath()) scheduleWorldPresenceUpdate();
            if (dirty) {
                const gate = effectiveWriteGate();
                if (
                    gate?.allowed !== false
                    || gate?.requires_unknown_server_confirmation === true
                ) {
                    logStatus(t("Ungespeicherte Änderungen vorhanden"), "warning", {
                        category: transientDirtyNoticeCategory,
                        key: transientDirtyNoticeCategory,
                        active: true,
                    });
                }
            } else {
                clearStatus(transientDirtyNoticeCategory);
            }
            renderStatusCenter();
            updateAppMode({ summary });
        }

        return { setDirty };
    }

    function createAppLifecycleController({
        win = window,
        appConfig = {},
        withCsrf = () => ({}),
        getIsDirty = () => false,
        refreshServerStatus = async () => {},
        getWorldPresenceController = () => null,
        scanPathsController = null,
        scanWorlds = () => {},
        renderRecentWorlds = () => {},
    } = {}) {
        function wireDirtyUnload() {
            win.addEventListener("beforeunload", event => {
                if (!getIsDirty()) return;
                event.preventDefault();
                event.returnValue = "";
            });
        }

        function startHeartbeat() {
            if (appConfig?.mode !== "local" || appConfig.heartbeat_enabled !== true) return;
            win.setInterval(async () => {
                try {
                    await fetch("/api/heartbeat", { method: "POST", headers: withCsrf() });
                } catch (_e) {}
            }, 2000);
        }

        function startServerStatusPolling() {
            refreshServerStatus();
            win.setInterval(refreshServerStatus, 10000);
        }

        function startWorldPresence() {
            const controller = getWorldPresenceController();
            controller?.startPolling?.();
            controller?.wireBeforeUnload?.();
        }

        function startInitialWorldScan() {
            scanPathsController?.loadScanPaths?.().finally(scanWorlds);
            renderRecentWorlds();
        }

        function start() {
            wireDirtyUnload();
            startHeartbeat();
            startServerStatusPolling();
            startWorldPresence();
            startInitialWorldScan();
        }

        return {
            start,
            startHeartbeat,
            startInitialWorldScan,
            startServerStatusPolling,
            startWorldPresence,
            wireDirtyUnload,
        };
    }

    function createInventoryEditorBootController({
        doc = document,
        helpOverlayController = null,
        inventoryViewPreferences = null,
        closeDetailButton = null,
        clearSelection = () => {},
        lifecycleController = null,
        workspaceController = null,
        workspaceActions = {},
        renderWorkspacePanel = () => {},
        iconSourcesController = null,
        loadLocalIconIndex = () => {},
        loadItemDbStatus = () => {},
        onInitialDataLoaded = () => {},
        setInitialWorkflowView = () => {},
        updateGridVisuals = () => {},
    } = {}) {
        function wireInventoryViewControls() {
            const detailClose = closeDetailButton || doc.getElementById("btnCloseDetail");
            inventoryViewPreferences?.wireControls?.({ onSlotNumbersChanged: updateGridVisuals });
            detailClose?.addEventListener?.("click", clearSelection);
        }

        function wireWorkspace() {
            const configuredWorkspaceActions = {
                doc,
                themeSelect: doc.getElementById("themeSelect"),
                favoriteButton: doc.getElementById("btnFavoriteCurrentWorld"),
                copyButton: doc.getElementById("btnCopyWorkspace"),
                clearButton: doc.getElementById("btnClearWorkspace"),
                ...workspaceActions,
            };
            workspaceController?.wireActions?.(configuredWorkspaceActions);
            renderWorkspacePanel();
        }

        async function startInitialDataLoads() {
            iconSourcesController?.wire?.();
            // The first-run overlay decides from both statuses, so it may only run
            // once each load settled. allSettled keeps a failing status from
            // suppressing the other one's todo.
            await Promise.allSettled([loadLocalIconIndex({ rescan: false }), loadItemDbStatus()]);
            onInitialDataLoaded();
        }

        function start() {
            const configuredHelpOverlayController = helpOverlayController || window.MCBEUiFeedback?.createHelpOverlayController?.({
                doc,
                openButton: doc.getElementById("btnHelp"),
                closeButton: doc.getElementById("btnHelpClose"),
                overlay: doc.getElementById("helpOverlay"),
            });
            configuredHelpOverlayController?.wire?.();
            wireInventoryViewControls();
            lifecycleController?.start?.();
            wireWorkspace();
            startInitialDataLoads();
            setInitialWorkflowView("world", { scroll: false });
        }

        return {
            start,
            startInitialDataLoads,
            wireInventoryViewControls,
            wireWorkspace,
        };
    }

    window.MCBEWorkflowState = {
        isModalOpen,
        appBodyClassModel,
        hasLoadedEditablePlayer,
        hasLoadedMountReferencePlayer,
        navButtonModel,
        resolvedView,
        unavailableMessage,
        viewAllowed,
        fallbackView,
        viewTitle,
        disabledReason,
        createWorkflowShellController,
        createInventoryEditorWorkflowShell,
        createConfiguredInventoryEditorWorkflowShell,
        createInventoryEditorBootController,
        createAppKeyboardController,
        createConfiguredAppKeyboardController,
        createConfiguredSlotTabController,
        createConfiguredDashboardTabController,
        createDirtyStateController,
        createAppLifecycleController,
        createTabController,
    };
}());
