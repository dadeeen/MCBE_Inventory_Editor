(function () {
    "use strict";

    function createFocusWorkspaceController({ doc = document, win = window, observerFactory = callback => new MutationObserver(callback) } = {}) {
        const byId = id => doc.getElementById(id);
        const body = doc.body;
        let wired = false;

        function filterPlayers() {
            const query = String(byId("playerManagerSearch")?.value || "").trim().toLocaleLowerCase();
            let visiblePlayers = 0;
            let totalPlayers = 0;
            byId("playersList")?.querySelectorAll(".player-row").forEach(row => {
                const name = row.querySelector(".player-name")?.textContent || "";
                totalPlayers++;
                const matches = `${name} ${row.dataset?.searchText || ""} ${row.dataset?.playerKey || ""}`.toLocaleLowerCase().includes(query);
                const entry = row.closest?.(".player-entry") || row;
                entry.style.display = matches ? "" : "none";
                if (matches) visiblePlayers++;
            });
            const managerEmpty = byId("playerManagerSearchEmpty");
            if (managerEmpty) managerEmpty.hidden = !query || visiblePlayers > 0;
            const count = byId("playerManagerCount");
            if (count) count.textContent = `${visiblePlayers} / ${totalPlayers}`;
        }

        function fieldValue(id) {
            return byId(id)?.value?.trim?.() || "";
        }

        function readableNumber(id) {
            const raw = fieldValue(id);
            return raw && Number.isFinite(Number(raw)) ? raw : "—";
        }

        function updateFacts() {
            const hasPlayer = body.classList.contains("app-player-loaded");
            const display = (id, value) => {
                const el = byId(id);
                if (el) el.textContent = hasPlayer && value ? value : "—";
            };
            const name = byId("playerSummaryName")?.textContent?.trim();
            display("focusSummaryPlayerName", name);
            display("focusVitalXp", readableNumber("statXpLevel"));
            display("focusVitalHealth", readableNumber("statHealth"));
            display("focusVitalFood", readableNumber("statFoodLevel"));
        }

        function updateFocusStatusLabels() {
            // Never replace the underlying status text/ARIA information: this
            // is a short, visual label; clicking reveals the full live log.
            const server = byId("serverStatusBadge");
            const status = byId("statusStackButton");
            if (!server?.dataset || !status?.dataset) return;
            const local = text => win.t ? win.t(text) : text;
            const is = name => Boolean(server.classList?.contains?.(name));
            const serverText = String(server.textContent || "").toLowerCase();
            let serverLabel;
            if (is("status-check-failed")) serverLabel = local("Prüfung fehlgeschlagen");
            else if (server.dataset.confirmBeforeWrite === "true") {
                serverLabel = body.classList.contains("app-world-loaded") ? local("Bestätigung nötig") : local("Server ungeprüft");
            } else if (is("blocked")) serverLabel = local("Schreiben gesperrt");
            else if (/wird geprüft|checking/.test(serverText)) serverLabel = local("Serverstatus wird geprüft");
            else if (is("online")) serverLabel = local("Server online");
            else if (is("offline")) serverLabel = local("Server offline");
            else serverLabel = local("Server ungeprüft");
            if (server.dataset.focusLabel !== serverLabel) server.dataset.focusLabel = serverLabel;
            server.setAttribute("role", "button");
            server.setAttribute("tabindex", "0");
            server.setAttribute("aria-controls", "focusServerStatusPanel");
            if (!server.hasAttribute?.("aria-expanded")) server.setAttribute("aria-expanded", "false");
            const text = byId("focusServerStatusText");
            const hint = byId("focusServerStatusHint");
            if (text) text.textContent = server.textContent?.trim() || "";
            if (hint) {
                hint.textContent = server.title || "";
                hint.hidden = !server.title;
            }

            const needsAttention = status.classList?.contains?.("error") || status.classList?.contains?.("warning");
            const count = Number(byId("statusStackCount")?.textContent) || 0;
            const headline = byId("statusStackHeadline")?.textContent || local("Meldungen");
            const statusLabel = headline === local("Meldungen") && needsAttention && count > 0
                ? `${headline} (${count})` : headline;
            if (status.dataset.focusLabel !== statusLabel) status.dataset.focusLabel = statusLabel;
        }

        function sync() {
            updateFacts();
            updateFocusStatusLabels();
            filterPlayers();
        }

        function closeServerDetails({ restoreFocus = false } = {}) {
            const panel = byId("focusServerStatusPanel");
            const badge = byId("serverStatusBadge");
            if (!panel || panel.hidden) return;
            panel.hidden = true;
            badge?.setAttribute("aria-expanded", "false");
            if (restoreFocus) badge?.focus?.();
        }

        function closeSettings({ restoreFocus = false } = {}) {
            const panel = byId("focusSettingsPanel");
            const toggle = byId("focusSettingsToggle");
            if (!panel || panel.hidden) return;
            panel.hidden = true;
            toggle?.setAttribute("aria-expanded", "false");
            if (restoreFocus) toggle?.focus?.();
        }

        function fitSettingsPanel() {
            const panel = byId("focusSettingsPanel");
            const toggle = byId("focusSettingsToggle");
            if (!panel || panel.hidden || !toggle?.getBoundingClientRect) return;
            const rect = toggle.getBoundingClientRect();
            const below = Math.max(0, win.innerHeight - rect.bottom - 20);
            const above = Math.max(0, rect.top - 20);
            const openAbove = below < Math.min(260, panel.scrollHeight) && above > below;
            panel.style.top = openAbove ? "auto" : "calc(100% + 8px)";
            panel.style.bottom = openAbove ? "calc(100% + 8px)" : "auto";
            panel.style.maxHeight = `${Math.min(480, openAbove ? above : below)}px`;
        }

        function positionStatusDetails() {
            for (const [triggerId, panelId, preferredWidth] of [
                ["serverStatusBadge", "focusServerStatusPanel", 440],
                ["statusStackButton", "statusStackPanel", 520],
            ]) {
                const trigger = byId(triggerId);
                const panel = byId(panelId);
                if (!panel || panel.hidden || !trigger?.getBoundingClientRect) continue;
                const anchor = trigger.getBoundingClientRect();
                const viewportWidth = doc.documentElement.clientWidth || win.innerWidth;
                const width = Math.min(preferredWidth, viewportWidth - 24);
                panel.style.position = "absolute";
                panel.style.width = `${width}px`;
                panel.style.right = "auto";
                panel.style.bottom = "auto";
                panel.style.margin = "0";
                const parent = panel.offsetParent;
                if (!parent) continue;
                const origin = parent.getBoundingClientRect();
                const below = Math.max(0, win.innerHeight - anchor.bottom - 20);
                const above = Math.max(0, anchor.top - 20);
                const openAbove = below < 120 && above > below;
                panel.style.maxHeight = `${Math.min(320, openAbove ? above : below)}px`;
                const left = Math.max(12, Math.min(anchor.left, viewportWidth - width - 12));
                const top = openAbove ? anchor.top - 8 - panel.getBoundingClientRect().height : anchor.bottom + 8;
                panel.style.left = `${left - origin.left + parent.scrollLeft - parent.clientLeft}px`;
                panel.style.top = `${top - origin.top + parent.scrollTop - parent.clientTop}px`;
            }
        }

        function wire() {
            if (wired) return;
            wired = true;
            const settingsToggle = byId("focusSettingsToggle");
            const settingsPanel = byId("focusSettingsPanel");
            settingsToggle?.addEventListener("click", () => {
                if (!settingsPanel) return;
                closeServerDetails();
                const willOpen = settingsPanel.hidden;
                settingsPanel.hidden = !willOpen;
                settingsToggle.setAttribute("aria-expanded", String(willOpen));
                if (willOpen) fitSettingsPanel();
            });
            win.addEventListener?.("resize", fitSettingsPanel);
            win.addEventListener?.("resize", () => {
                positionStatusDetails();
            });
            doc.addEventListener("scroll", positionStatusDetails, true);
            for (const id of ["focusServerStatusPanel", "statusStackPanel"]) {
                const panel = byId(id);
                if (panel) observerFactory(positionStatusDetails).observe(panel, {
                    attributes: true, attributeFilter: ["hidden"], childList: true, subtree: true, characterData: true,
                });
            }
            if (win.ResizeObserver) {
                const geometryObserver = new win.ResizeObserver(positionStatusDetails);
                for (const selector of [".app-header", "#serverStatusBadge", "#statusStackButton"]) {
                    const element = doc.querySelector(selector);
                    if (element) geometryObserver.observe(element);
                }
            }
            const serverBadge = byId("serverStatusBadge");
            const serverPanel = byId("focusServerStatusPanel");
            serverBadge?.addEventListener("click", () => {
                if (!serverPanel) return;
                closeSettings();
                const willOpen = serverPanel.hidden;
                serverPanel.hidden = !willOpen;
                serverBadge.setAttribute("aria-expanded", String(willOpen));
                positionStatusDetails();
            });
            serverBadge?.addEventListener("keydown", event => {
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    serverBadge.click();
                }
            });
            doc.addEventListener("click", event => {
                if (settingsPanel && !settingsPanel.hidden && !byId("focusSettingsMenu")?.contains?.(event.target)) closeSettings();
                if (serverPanel && !serverPanel.hidden && !serverBadge?.contains?.(event.target) && !serverPanel.contains?.(event.target)) closeServerDetails();
            });
            doc.addEventListener("keydown", event => {
                if (event.key !== "Escape" || (settingsPanel?.hidden !== false && serverPanel?.hidden !== false)) return;
                event.preventDefault?.();
                closeSettings({ restoreFocus: true });
                closeServerDetails({ restoreFocus: true });
            });
            byId("playerManagerSearch")?.addEventListener("input", filterPlayers);
            const trackedInputs = new Set(["statHealth", "statFoodLevel", "statXpLevel"]);
            const onFormChange = event => {
                if (trackedInputs.has(event.target?.id)) updateFacts();
                if (event.target?.id === "languageSelect") updateFocusStatusLabels();
            };
            doc.addEventListener("input", onFormChange);
            doc.addEventListener("change", onFormChange);
            const shellObserver = observerFactory(sync);
            shellObserver.observe(body, { attributes: true, attributeFilter: ["class", "data-workflow-view"] });
            const name = byId("playerSummaryName");
            if (name) observerFactory(updateFacts).observe(name, { childList: true, subtree: true, characterData: true });
            const list = byId("playersList");
            if (list) observerFactory(filterPlayers).observe(list, { childList: true });
            // Backend status and progress update asynchronously; keep the
            // compact labels in sync without observing our own data attributes.
            const server = byId("serverStatusBadge");
            if (server) observerFactory(updateFocusStatusLabels).observe(server, {
                attributes: true, attributeFilter: ["class", "title", "data-confirm-before-write"], childList: true, characterData: true, subtree: true,
            });
            const status = byId("statusStackButton");
            if (status) observerFactory(updateFocusStatusLabels).observe(status, {
                attributes: true, attributeFilter: ["class", "aria-label"], childList: true, characterData: true, subtree: true,
            });
            sync();
        }

        return { sync, wire, updateFacts, updateFocusStatusLabels, filterPlayers };
    }

    function init() {
        const controller = createFocusWorkspaceController();
        window.MCBEFocusWorkspace = controller;
        controller.wire();
    }
    window.MCBEFocusWorkspaceFactory = { createFocusWorkspaceController };
    if (typeof document !== "undefined") {
        if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
        else init();
    }
}());
