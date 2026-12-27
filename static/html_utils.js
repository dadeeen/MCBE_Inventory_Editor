(function () {
    "use strict";

    function escapeHtml(value) {
        return String(value)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;")
            .replace(/`/g, "&#96;");
    }

    function escapeAttr(value) {
        return escapeHtml(value);
    }

    // 16 columns by 10 rows. Background percentages refer to the free
    // space after scaling, so the last column and row are at 100%.
    function itemIconPosition(index) {
        if (!Number.isInteger(index) || index < 0 || index > 150) index = 0;
        return `${(index % 16) * 100 / 15}% ${Math.floor(index / 16) * 100 / 9}%`;
    }

    function itemIconHtml({ iconUrl = "", fallbackIcon = 0, iconTint = "", lazy = false } = {}) {
        if (!iconUrl) {
            return `<span class="item-pixel" aria-hidden="true" style="background-position:${itemIconPosition(fallbackIcon)}"></span>`;
        }
        const tint = iconTint ? ` data-icon-tint="${escapeAttr(iconTint)}"` : "";
        const loading = lazy ? ' loading="lazy"' : "";
        return `<img src="${escapeAttr(iconUrl)}" alt="" draggable="false"${loading} data-icon-fallback="${escapeAttr(fallbackIcon)}"${tint}>`;
    }

    // Backend-Zeitstempel kommen als ISO-UTC-Wert. Formatiert wird erst an der
    // Anzeigegrenze, in der aktiven Seitensprache und der Zeitzone des Browsers
    // -- so wie die Oberfläche Serverzeitstempel auch sonst schon darstellt.
    // Ein Monatsname statt reiner Ziffern ist hier Absicht: "03.08." liest sich
    // je nach Locale als 3. August oder 8. März, und bei Backups entscheidet
    // dieses Datum, welches Archiv jemand wiederherstellt.
    // fallback bleibt als Kompatibilitätspfad für ältere Serverantworten oder
    // ungültige ISO-Werte erhalten.
    function formatTimestamp(isoValue, fallback = "") {
        const raw = String(isoValue ?? "").trim();
        if (!raw) return String(fallback ?? "");
        const date = new Date(raw);
        if (Number.isNaN(date.getTime())) return String(fallback ?? "") || raw;
        try {
            const formatted = window.MCBEI18n?.formatDate?.(date, { dateStyle: "medium", timeStyle: "medium" });
            if (formatted) return formatted;
        } catch (_e) {
            // Intl-Implementierungen ohne dateStyle/timeStyle werfen hier. Ein
            // Formatierungsproblem darf die aufrufende Ansicht nicht mitreißen:
            // in der Backupliste käme sonst eine vollständig geladene Liste als
            // "Fehler beim Laden der Backups" beim Benutzer an.
        }
        return date.toLocaleString();
    }

    window.MCBEHtmlUtils = {
        escapeAttr,
        escapeHtml,
        formatTimestamp,
        itemIconHtml,
        itemIconPosition,
    };
}());

(function () {
    "use strict";

    const ID_REFS = [
        ["worldPathEl", "worldPath"],
        ["btnBrowse", "btnBrowse"],
        ["btnLoad", "btnLoad"],
        ["worldPicker", "worldPicker"],
        ["worldList", "worldList"],
        ["btnRefreshWorlds", "btnRefreshWorlds"],
        ["btnToggleManualWorld", "btnToggleManualWorld"],
        ["manualWorldPanel", "manualWorldPanel"],
        ["selectedWorldBar", "selectedWorldBar"],
        ["selectedWorldName", "selectedWorldName"],
        ["selectedWorldPath", "selectedWorldPath"],
        ["selectedWorldSafetyNote", "selectedWorldSafetyNote"],
        ["worldDiagnostics", "worldDiagnostics"],
        ["btnCopyDiagnostics", "btnCopyDiagnostics"],
        ["btnToggleDiagnostics", "btnToggleDiagnostics"],
        ["worldSearchInput", "worldSearchInput"],
        ["worldSortSelect", "worldSortSelect"],
        ["worldCountHint", "worldCountHint"],
        ["btnCopySelectedWorldPath", "btnCopySelectedWorldPath"],
        ["btnOpenSelectedWorld", "btnOpenSelectedWorld"],
        ["dirtyBanner", "dirtyBanner"],
        ["dirtyBannerText", "dirtyBannerText"],
        ["btnDirtyReview", "btnDirtyReview"],
        ["btnDirtySave", "btnDirtySave"],
        ["btnDirtyDiscardChanges", "btnDirtyDiscardChanges"],
        ["btnSafeEditDiscardChanges", "btnSafeEditDiscardChanges"],
        ["recentWorldsEl", "recentWorlds"],
        ["recentWorldsList", "recentWorldsList"],
        ["btnSave", "btnSave"],
        ["btnShowSavePreview", "btnShowSavePreview"],
        ["safeEditBanner", "safeEditBanner"],
        ["saveReviewOverlay", "saveReviewOverlay"],
        ["saveReviewSummary", "saveReviewSummary"],
        ["btnSaveReviewConfirm", "btnSaveReviewConfirm"],
        ["btnSaveReviewCancel", "btnSaveReviewCancel"],
        ["btnSaveReviewClose", "btnSaveReviewClose"],
        ["btnSaveReviewCopy", "btnSaveReviewCopy"],
        ["restoreReviewOverlay", "restoreReviewOverlay"],
        ["restoreReviewSummary", "restoreReviewSummary"],
        ["restoreConfirmInput", "restoreConfirmInput"],
        ["btnRestoreReviewConfirm", "btnRestoreReviewConfirm"],
        ["btnRestoreReviewCancel", "btnRestoreReviewCancel"],
        ["btnRestoreReviewClose", "btnRestoreReviewClose"],
        ["themeSelect", "themeSelect"],
        ["workspacePanel", "workspacePanel"],
        ["btnFavoriteCurrentWorld", "btnFavoriteCurrentWorld"],
        ["btnCopyWorkspace", "btnCopyWorkspace"],
        ["btnClearWorkspace", "btnClearWorkspace"],
        ["assetDataStatusPanel", "assetDataStatusPanel"],
        ["itemDbStatusPanel", "itemDbStatusPanel"],
        ["iconManagerPanel", "iconManagerPanel"],
        ["iconSourcePathEl", "iconSourcePath"],
        ["btnAddIconSource", "btnAddIconSource"],
        ["btnPickIconPack", "btnPickIconPack"],
        ["btnPickIconFolder", "btnPickIconFolder"],
        ["btnRescanIcons", "btnRescanIcons"],
        ["btnUpdateVanillaIcons", "btnUpdateVanillaIcons"],
        ["worldBanner", "worldBanner"],
        ["worldNameEl", "worldName"],
        ["inventoryContainer", "inventoryContainer"],
        ["statusMsg", "statusMsg"],
        ["serverStatusBadge", "serverStatusBadge"],
        ["statusStackButton", "statusStackButton"],
        ["statusStackPanel", "statusStackPanel"],
        ["statusStackCount", "statusStackCount"],
        ["statusStackHeadline", "statusStackHeadline"],
        ["statusStackSummary", "statusStackSummary"],
        ["loadErrorPanel", "loadErrorPanel"],
        ["autoPathHint", "autoPathHint"],
        ["emptyState", "emptyState"],
        ["playerManager", "playerManager"],
        ["playersList", "playersList"],
        ["btnRefreshPlayers", "btnRefreshPlayers"],
        ["btnCopyPlayerDiagnostics", "btnCopyPlayerDiagnostics"],
        ["btnExportPlayer", "btnExportPlayer"],
        ["btnOpenPlayerExportFolder", "btnOpenPlayerExportFolder"],
        ["playerImportPath", "playerImportPath"],
        ["playerImportAsExportedKey", "playerImportAsExportedKey"],
        ["playerImportTargetHint", "playerImportTargetHint"],
        ["playerImportPreview", "playerImportPreview"],
        ["btnBrowsePlayerExport", "btnBrowsePlayerExport"],
        ["btnImportPlayer", "btnImportPlayer"],
        ["playerInventorySummary", "playerInventorySummary"],
        ["playerSummaryName", "playerSummaryName"],
        ["summaryBadgeInventory", "summaryBadgeInventory"],
        ["summaryBadgeEnder", "summaryBadgeEnder"],
        ["summaryBadgeDamaged", "summaryBadgeDamaged"],
        ["toggleSlotNumbers", "toggleSlotNumbers"],
        ["enderChestMeta", "enderChestMeta"],
        ["sessionLogContainer", "sessionLogContainer"],
        ["undoRedoPanel", "undoRedoPanel"],
        ["worldAnalysisPanel", "worldAnalysisPanel"],
        ["btnCopyWorldAnalysis", "btnCopyWorldAnalysis"],
        ["btnCopySessionLog", "btnCopySessionLog"],
        ["btnClearSessionLog", "btnClearSessionLog"],
        ["statusCenterPanel", "statusCenterPanel"],
        ["copySourcePlayerSelect", "copySourcePlayerSelect"],
        ["btnComparePlayer", "btnComparePlayer"],
        ["btnCopyFromPlayer", "btnCopyFromPlayer"],
        ["copyInventoryArea", "copyInventoryArea"],
        ["copyEnderArea", "copyEnderArea"],
        ["copyStatsArea", "copyStatsArea"],
        ["playerToolsPanel", "playerToolsPanel"],
        ["multiSelectPanel", "multiSelectPanel"],
        ["detailEditorPanel", "detailEditorPanel"],
        ["dashboardPanel", "dashboardPanel"],
        ["saveWorkflowPanel", "saveWorkflowPanel"],
        ["saveWorkflowSummary", "saveWorkflowSummary"],
        ["btnSaveWorkflowRefresh", "btnSaveWorkflowRefresh"],
        ["btnSaveWorkflowCopy", "btnSaveWorkflowCopy"],
        ["btnSaveWorkflowRun", "btnSaveWorkflowRun"],
        ["saveDecisionLog", "saveDecisionLog"],
        ["saveReviewDecisionLog", "saveReviewDecisionLog"],
        ["btnSaveReviewCopyDetails", "btnSaveReviewCopyDetails"],
        ["slotInspectorPanel", "slotInspectorPanel"],
        ["slotInspectorTitle", "slotInspectorTitle"],
        ["slotInspectorBody", "slotInspectorBody"],
        ["btnCloseSlotInspector", "btnCloseSlotInspector"],
        ["btnCopySlotInspector", "btnCopySlotInspector"],
        ["copyFallbackOverlay", "copyFallbackOverlay"],
        ["copyFallbackText", "copyFallbackText"],
        ["btnCopyFallbackClose", "btnCopyFallbackClose"],
        ["btnCopyFallbackSelect", "btnCopyFallbackSelect"],
        ["btnCopyFallbackDone", "btnCopyFallbackDone"],
        ["selectedCountEl", "selectedCount"],
        ["btnClearSelection", "btnClearSelection"],
        ["bulkItemSearch", "bulkItemSearch"],
        ["bulkItemAutocomplete", "bulkItemAutocomplete"],
        ["detailItemSearch", "detailItemSearch"],
        ["detailItemAutocomplete", "detailItemAutocomplete"],
        ["bulkCount", "bulkCount"],
        ["bulkDamage", "bulkDamage"],
        ["btnBulkFill", "btnBulkFill"],
        ["btnBulkClear", "btnBulkClear"],
        ["btnBulkSetCount", "btnBulkSetCount"],
        ["btnBulkRepairSelected", "btnBulkRepairSelected"],
        ["btnRepairAll", "btnRepairAll"],
        ["detailSlotNum", "detailSlotNum"],
        ["detailCount", "detailCount"],
        ["detailDamage", "detailDamage"],
        ["detailCustomName", "detailCustomName"],
        ["detailLore", "detailLore"],
        ["detailPreview", "detailPreview"],
        ["detailPreviewIcon", "detailPreviewIcon"],
        ["detailPreviewName", "detailPreviewName"],
        ["detailPreviewMeta", "detailPreviewMeta"],
        ["detailPreviewLore", "detailPreviewLore"],
        ["detailPreviewEnchantments", "detailPreviewEnchantments"],
        ["slotQuickActions", "slotQuickActions"],
        ["slotQuickTitle", "slotQuickTitle"],
        ["slotQuickSubtitle", "slotQuickSubtitle"],
        ["btnInspectSlotNbt", "btnInspectSlotNbt"],
        ["btnQuickClearSlot", "btnQuickClearSlot"],
        ["btnQuickMaxStack", "btnQuickMaxStack"],
        ["btnQuickRepairSlot", "btnQuickRepairSlot"],
        ["enchantsContainer", "enchantsContainer"],
        ["btnMaxAllEnch", "btnMaxAllEnch"],
        ["btnClearAllEnch", "btnClearAllEnch"],
        ["diagCountEl", "enchCount"],
        ["statDimensionId", "statDimensionId"],
        ["statPosX", "statPosX"],
        ["statPosY", "statPosY"],
        ["statPosZ", "statPosZ"],
        ["statHealth", "statHealth"],
        ["statGamemode", "statGamemode"],
        ["statXpLevel", "statXpLevel"],
        ["statXpProgress", "statXpProgress"],
        ["statFoodLevel", "statFoodLevel"],
        ["statFoodSaturation", "statFoodSaturation"],
        ["btnConvertOverworldNether", "btnConvertOverworldNether"],
        ["btnApplyStats", "btnApplyStats"],
        ["backupsContainer", "backupsContainer"],
        ["btnRefreshBackups", "btnRefreshBackups"],
        ["btnOpenBackupFolder", "btnOpenBackupFolder"],
        ["btnCopyBackupDir", "btnCopyBackupDir"],
        ["runtimeDiagnostics", "runtimeDiagnostics"],
        ["recentLogsPanel", "recentLogsPanel"],
        ["btnRefreshRuntimeDiagnostics", "btnRefreshRuntimeDiagnostics"],
        ["btnCopyRuntimeDiagnostics", "btnCopyRuntimeDiagnostics"],
        ["btnRefreshRecentLogs", "btnRefreshRecentLogs"],
        ["btnCopyRecentLogs", "btnCopyRecentLogs"],
        ["auditEventsContainer", "auditEventsContainer"],
        ["btnRefreshAudit", "btnRefreshAudit"],
        ["btnExportAudit", "btnExportAudit"],
        ["btnUpdateDbDryRun", "btnUpdateDbDryRun"],
        ["btnUpdateDbApply", "btnUpdateDbApply"],
        ["btnClearUpdateOutput", "btnClearUpdateOutput"],
        ["updateDbOutput", "updateDbOutput"],
        ["updateOnlySelect", "updateOnlySelect"],
        ["btnUndo", "btnUndo"],
        ["btnRedo", "btnRedo"],
        ["gridSearch", "gridSearch"],
    ];

    const QUERY_REFS = [
        ["detailDamageLabel", 'label[for="detailDamage"]'],
        ["mainInventoryGrid", '.main-inventory-grid'],
        ["hotbarGrid", '.hotbar-grid'],
    ];

    const QUERY_ALL_REFS = [
        ["workflowNavButtons", '[data-workflow-view]'],
    ];

    function collectAppDomRefs(doc = document) {
        const refs = {};
        ID_REFS.forEach(([name, id]) => { refs[name] = doc.getElementById(id); });
        QUERY_REFS.forEach(([name, selector]) => { refs[name] = doc.querySelector(selector); });
        QUERY_ALL_REFS.forEach(([name, selector]) => { refs[name] = Array.from(doc.querySelectorAll(selector)); });
        return refs;
    }

    window.MCBEAppDomRefs = { collectAppDomRefs };
}());
