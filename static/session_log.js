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

    function formatSessionTime(date = new Date()) {
        try {
            return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
        } catch (_e) {
            return date.toISOString().slice(11, 19);
        }
    }

    function sessionTypeLabel(type) {
        return {
            edit: t("Bearbeitung"),
            load: t("Laden"),
            save: t("Speichern"),
            backup: t("Backup"),
            export: t("Export"),
            undo: t("Rückgängig / Wiederholen"),
            warning: t("Hinweis"),
            error: t("Fehler"),
            copy: t("Übernahme"),
            compare: t("Vergleich"),
        }[type] || "Info";
    }

    function sessionLogHtml(entries = []) {
        if (!entries.length) {
            return `<div class="no-backups">${t("Noch keine lokalen Bearbeitungsschritte.")}</div>`;
        }
        return entries.map(entry => `
        <div class="session-log-row ${escapeHtml(entry.type || "info")}" role="listitem">
            <span class="session-log-time">${escapeHtml(entry.time)}</span>
            <div>
                <strong>${escapeHtml(entry.message)}</strong>
                <small>${[sessionTypeLabel(entry.type), entry.player, entry.world].filter(Boolean).map(escapeHtml).join(" · ")}</small>
            </div>
        </div>
    `).join("");
    }

    function buildSessionLogText(entries = [], context = {}) {
        const lines = [];
        lines.push(t("MCBE Inventory Editor - Sitzungs-Verlauf"));
        lines.push(`Version: ${context.version || "dev"}`);
        lines.push(t("Modus: {mode}", { mode: context.mode || t("unbekannt") }));
        if (context.worldPath) lines.push(t("Welt: {name} | {path}", { name: context.worldName || "", path: context.worldPath }));
        if (context.playerLabel) lines.push(t("Spieler: {player}", { player: context.playerLabel }));
        lines.push("");
        if (!entries.length) {
            lines.push(t("Keine lokalen Bearbeitungsschritte aufgezeichnet."));
        } else {
            entries.slice().reverse().forEach(entry => {
                const scope = [entry.player, entry.world].filter(Boolean).join(" · ");
                lines.push(`[${entry.time}] ${sessionTypeLabel(entry.type)}${scope ? ` (${scope})` : ""}: ${entry.message}`);
            });
        }
        return lines.join("\n");
    }



    function createStatusSessionController({
        elements = {},
        appConfig = {},
        statusNoticeStore = null,
        maxSessionLog = 80,
        getIsDirty = () => false,
        getWorldPath = () => "",
        getWorldName = () => "",
        getCurrentPlayer = () => null,
        getCurrentPlayerLabel = () => "",
        renderUndoRedoPanel = () => {},
        renderWorldAnalysis = () => {},
        copyTextToClipboard = () => {},
        showToast = () => {},
    } = {}) {
        const {
            statusMsg = null,
            statusStackButton = null,
            statusStackPanel = null,
            statusStackCount = null,
            statusStackHeadline = null,
            statusStackSummary = null,
            statusStackLive = null,
            sessionLogContainer = null,
            copyWorldAnalysisButton = null,
            copySessionLogButton = null,
            clearSessionLogButton = null,
        } = elements;
        let entries = [];
        let currentStatusKey = "";

        function updateHeaderStatusStack({ announce = true } = {}) {
            if (!statusStackButton || !statusStackSummary || !statusStackCount || !statusStackHeadline || !statusStackPanel) return;
            const statusText = String(statusMsg?.textContent || "").trim();
            const model = window.MCBEStatusStackView.statusStackModel({
                visibleNotices: statusNoticeStore?.visibleNotices({ isDirty: getIsDirty() }) || [],
                statusText,
                statusClassName: statusMsg?.className || "",
                isDirty: getIsDirty(),
                isTransientDirtyStatusText: window.MCBEStatusStore.isTransientDirtyStatusText,
            });
            window.MCBEStatusStackView.applyStatusStackModel({
                button: statusStackButton,
                count: statusStackCount,
                headline: statusStackHeadline,
                summary: statusStackSummary,
                panel: statusStackPanel,
                live: announce ? statusStackLive : null,
            }, model);
        }

        function logStatus(msg, type = "", options = {}) {
            if (!statusMsg) return;
            const text = String(msg || "").trim();
            if (!text) return;
            const normalizedType = String(type || "").trim();
            const category = String(options.category || "").trim();
            const key = String(options.key || "").trim();
            currentStatusKey = key;
            statusMsg.innerText = text;
            statusMsg.className = "save-status " + normalizedType;
            statusNoticeStore?.addNotice({
                time: formatSessionTime(),
                type: normalizedType,
                message: text,
                details: options.details,
                category,
                key,
                active: typeof options.active === "boolean" ? options.active : undefined,
                action: options.action,
                resolveKeys: options.resolveKeys,
            });
            updateHeaderStatusStack();
        }

        function clearStatus(key) {
            const removed = statusNoticeStore?.removeNotice(key) === true;
            if (removed) {
                if (currentStatusKey && currentStatusKey === String(key || "").trim()) {
                    statusMsg.innerText = "";
                    statusMsg.className = "save-status";
                    currentStatusKey = "";
                }
                if (statusStackLive) statusStackLive.textContent = "";
                updateHeaderStatusStack({ announce: false });
            }
            return removed;
        }

        function renderSessionLog() {
            if (clearSessionLogButton) clearSessionLogButton.disabled = entries.length === 0;
            if (!sessionLogContainer) return;
            sessionLogContainer.innerHTML = sessionLogHtml(entries);
        }

        function buildSessionLogTextForCopy() {
            return buildSessionLogText(entries, {
                version: appConfig?.distribution?.project_version || "dev",
                mode: appConfig?.mode || t("unbekannt"),
                worldName: getWorldName(),
                worldPath: getWorldPath(),
                playerLabel: getCurrentPlayer() ? getCurrentPlayerLabel() : "",
            });
        }

        function recordAction(message, type = "edit") {
            if (!message) return;
            entries.unshift({
                time: formatSessionTime(),
                type,
                message: String(message).slice(0, 400),
                player: getCurrentPlayer() ? getCurrentPlayerLabel() : "",
                world: getWorldName(),
            });
            if (entries.length > maxSessionLog) entries.length = maxSessionLog;
            renderSessionLog();
            renderUndoRedoPanel();
            renderWorldAnalysis();
        }

        function clearSessionLog() {
            entries = [];
            renderSessionLog();
            showToast(t("Sitzungs-Verlauf geleert."), "success", 2000);
        }

        function wire({ getWorldAnalysisText = () => "" } = {}) {
            const closeStatusStack = ({ restoreFocus = false } = {}) => {
                if (!statusStackPanel || statusStackPanel.hidden) return;
                statusStackPanel.hidden = true;
                statusStackButton?.setAttribute("aria-expanded", "false");
                if (restoreFocus) statusStackButton?.focus?.();
            };
            const handleStatusEscape = event => {
                if (event.key !== "Escape" || !statusStackPanel || statusStackPanel.hidden) return;
                // Keep Escape local to the open detail, so it does not also
                // clear an inventory selection through the document shortcut.
                event.preventDefault();
                event.stopPropagation();
                closeStatusStack({ restoreFocus: true });
            };
            statusStackButton?.addEventListener("click", () => {
                const open = statusStackPanel?.hidden === false;
                if (!statusStackPanel) return;
                statusStackPanel.hidden = open;
                statusStackButton.setAttribute("aria-expanded", String(!open));
            });
            statusStackButton?.addEventListener("keydown", handleStatusEscape);
            statusStackPanel?.addEventListener("keydown", handleStatusEscape);
            statusStackPanel?.addEventListener("click", (event) => {
                const button = event.target?.closest?.("[data-status-action]");
                if (!button) return;
                const action = statusNoticeStore?.noticeAction(button.dataset.statusAction);
                if (!action) return;
                // The panel is rebuilt with the notices; keep the focus on its toggle.
                closeStatusStack({ restoreFocus: true });
                action.onClick();
            });
            const closeOutsideStatus = event => {
                if (!statusStackPanel || statusStackPanel.hidden) return;
                if (statusStackPanel.contains(event.target) || statusStackButton?.contains(event.target)) return;
                closeStatusStack();
            };
            document.addEventListener("click", closeOutsideStatus);
            document.addEventListener("focusin", closeOutsideStatus);
            copyWorldAnalysisButton?.addEventListener("click", () => copyTextToClipboard(getWorldAnalysisText(), t("Spielerdiagnose kopiert.")));
            copySessionLogButton?.addEventListener("click", () => copyTextToClipboard(buildSessionLogTextForCopy(), t("Sitzungs-Verlauf kopiert.")));
            clearSessionLogButton?.addEventListener("click", clearSessionLog);
            renderSessionLog();
            updateHeaderStatusStack({ announce: false });
        }

        return {
            buildSessionLogText: buildSessionLogTextForCopy,
            clearStatus,
            clearSessionLog,
            logStatus,
            recordAction,
            renderSessionLog,
            updateHeaderStatusStack,
            wire,
        };
    }

    function collectStatusSessionElements(doc = document) {
        return {
            statusMsg: doc.getElementById("statusMsg"),
            statusStackButton: doc.getElementById("statusStackButton"),
            statusStackPanel: doc.getElementById("statusStackPanel"),
            statusStackCount: doc.getElementById("statusStackCount"),
            statusStackHeadline: doc.getElementById("statusStackHeadline"),
            statusStackSummary: doc.getElementById("statusStackSummary"),
            statusStackLive: doc.getElementById("statusStackLive"),
            sessionLogContainer: doc.getElementById("sessionLogContainer"),
            copyWorldAnalysisButton: doc.getElementById("btnCopyWorldAnalysis"),
            copySessionLogButton: doc.getElementById("btnCopySessionLog"),
            clearSessionLogButton: doc.getElementById("btnClearSessionLog"),
        };
    }

    function createInventoryStatusSessionController({ doc = document, ...deps } = {}) {
        return createStatusSessionController({
            ...deps,
            elements: collectStatusSessionElements(doc),
        });
    }

    window.MCBESessionLog = {
        collectStatusSessionElements,
        createInventoryStatusSessionController,
        createStatusSessionController,
        formatSessionTime,
        sessionTypeLabel,
        sessionLogHtml,
        buildSessionLogText,
    };
}());
