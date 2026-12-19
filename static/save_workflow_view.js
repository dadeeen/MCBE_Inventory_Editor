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

    function uniqueElements(elements = []) {
        const seen = new Set();
        const result = [];
        for (const element of elements) {
            if (!element || seen.has(element)) continue;
            seen.add(element);
            result.push(element);
        }
        return result;
    }

    const RESIDENTS_PER_PAGE = 50;

    function villagerRangePicker(total, selectedPage) {
        if (total <= RESIDENTS_PER_PAGE) return "";
        const options = [];
        for (let start = 0; start < total; start += RESIDENTS_PER_PAGE) {
            const page = start / RESIDENTS_PER_PAGE;
            const label = t("{first}–{last} von {total}", {
                first: start + 1, last: Math.min(start + RESIDENTS_PER_PAGE, total), total,
            });
            options.push(`<option value="${page}"${page === selectedPage ? " selected" : ""}>${escapeHtml(label)}</option>`);
        }
        return `<label class="save-resident-range">${t("Dorfbewohner")}
            <select id="saveResidentPage" aria-controls="saveComparedValues">${options.join("")}</select>
        </label>`;
    }

    function reviewGroups(summary, playerLabel, residentPage = 0) {
        const player = [], mounts = [], villagers = [];
        for (const change of summary.shown || []) {
            if (change.type === "villager") {
                if (Math.floor((change.residentIndex || 0) / RESIDENTS_PER_PAGE) === residentPage) villagers.push(change);
            } else if (change.type === "mount") mounts.push(change);
            else player.push(change);
        }
        const count = summary.villagerCount || 0;
        return [
            { title: t("Spieler"), name: playerLabel, changes: player },
            { title: t("Reittiere"), name: playerLabel, changes: mounts },
            { title: count === 1 ? t("1 Dorfbewohner") : t("{count} Dorfbewohner", { count }), changes: villagers },
        ].filter(group => group.changes.length);
    }

    function groupLabel(group) {
        return escapeHtml(group.title) + (group.name ? ` <strong>${escapeHtml(group.name)}</strong>` : "");
    }

    function changeRows(summary, groups = reviewGroups(summary || {}, "")) {
        if (!summary?.total) return `<div class="save-workflow-empty">${t("Keine ungespeicherten Änderungen.")}</div>`;
        const count = summary.total === 1 ? t("1 Änderung") : t("{count} Änderungen", { count: summary.total });
        const bodies = groups.map(group => {
            const heading = groups.length > 1
                ? `<tr><th scope="rowgroup" colspan="3">${groupLabel(group)}</th></tr>` : "";
            const rows = group.changes.map(change => {
                if (!change.field) return `<tr><td colspan="3">${escapeHtml(change.label)}</td></tr>`;
                const note = change.detail ? `<small>${escapeHtml(change.detail)}</small>` : "";
                return `<tr>
                    <th scope="row">${escapeHtml(change.field)}</th>
                    <td>${escapeHtml(change.previous)}</td>
                    <td>${escapeHtml(change.next)}${note}</td>
                </tr>`;
            }).join("");
            return `<tbody>${heading}${rows}</tbody>`;
        }).join("");
        const more = summary.hidden > 0 ? `<div class="save-change-more">+ ${summary.hidden === 1
            ? t("1 weitere Änderung") : t("{count} weitere Änderungen", { count: summary.hidden })}</div>` : "";
        const scroll = summary.shown.length > 8 ? ` tabindex="0" role="region" aria-label="${escapeHtml(count)}"` : "";
        return `<div id="saveComparedValues" class="save-comparison-wrap"${scroll}><table class="save-comparison">
            <thead><tr><th scope="col">${escapeHtml(count)}</th><th scope="col">${t("Vorher")}</th><th scope="col">${t("Nachher")}</th></tr></thead>
            ${bodies}
        </table></div>${more}`;
    }

    function validationLabel(validation = {}) {
        if (validation.errors > 0) return t("{count} Fehler blockieren das Speichern", { count: validation.errors });
        if (validation.warnings > 0) return validation.warnings === 1 ? t("1 Warnung") : t("{count} Warnungen", { count: validation.warnings });
        return t("Eingaben gültig");
    }

    function validationRows(validation = {}) {
        return (validation.shown || []).map(issue => {
            const level = issue.level === "error" ? t("Fehler") : issue.level === "warning" ? t("Warnung") : t("Hinweis");
            return `<div class="save-validation-row ${escapeHtml(issue.level)}"><span>${escapeHtml(level)}</span><p>${escapeHtml(issue.label)}</p></div>`;
        }).join("");
    }

    function workflowSummaryHtml({ summary = {}, validation = {}, playerLabel = "", worldLabel = "", unstagedVillagers = false, residentPage = 0 } = {}) {
        const validationClass = validation.errors > 0 ? "error" : validation.warnings > 0 ? "warning" : "ok";
        const rows = validationRows(validation);
        const groups = reviewGroups(summary, playerLabel, residentPage);
        const range = villagerRangePicker(summary.villagerCount || 0, residentPage);
        const subject = groups.length === 1 && !range ? `<span>${groupLabel(groups[0])}</span>` : "";
        return `
        <div class="save-workflow-overview">
            <div class="save-workflow-target">
                <span>${t("Welt")} <strong>${escapeHtml(worldLabel)}</strong></span>
                ${subject}${range}
            </div>
            ${summary.total || validationClass !== "ok" ? `<span class="save-workflow-check ${validationClass}">${escapeHtml(validationLabel(validation))}</span>` : ""}
        </div>
        ${changeRows(summary, groups)}
        ${range ? `<small class="save-range-note">${t("Gespeichert werden alle {count} Änderungen.", { count: summary.total })}</small>` : ""}
        ${unstagedVillagers ? `<p class="save-draft-warning">${t("Offene Eingaben bei Dorfbewohnern werden erst gespeichert, wenn du sie vormerkst.")}</p>` : ""}
        ${rows || validation.hidden > 0 ? `<div class="save-review-section">
            ${rows}
            ${validation.hidden > 0 ? `<div class="save-change-more">+ ${validation.hidden === 1 ? t("1 weitere Prüfmeldung") : t("{count} weitere Prüfmeldungen", { count: validation.hidden })}</div>` : ""}
        </div>` : ""}
    `;
    }

    function emptyWorkflowHtml() {
        return `<div class="no-backups">${t("Lade zuerst eine Welt.")}</div>`;
    }

    function emptyDecisionLogHtml() {
        return `<div class="no-backups">${t("Lade zuerst eine Welt.")}</div>`;
    }

    function decisionLogHtml(rows = []) {
        if (!rows || !rows.length) return `<div class="no-backups">${t("Keine Entscheidungsdetails verfügbar.")}</div>`;
        return rows.map(row => `
        <div class="decision-log-row ${escapeHtml(row.severity || "ok")}">
            <span>${escapeHtml(row.title || "Detail")}</span>
            <p>${escapeHtml(row.text || "")}</p>
        </div>
    `).join("");
    }

    // A server-status refresh must not reset a scrolled review or its keyboard focus.
    const renderedSections = new WeakMap();
    function renderSection(element, html = "") {
        if (!element || renderedSections.get(element) === html) return;
        element.innerHTML = html;
        renderedSections.set(element, html);
    }

    function applyWorkflowPanelModel(elements = {}, model = {}) {
        const {
            summary = null,
            decisionLog = null,
            copyButton = null,
            runButton = null,
        } = elements;
        renderSection(summary, model.summaryHtml);
        renderSection(decisionLog, model.decisionLogHtml);
        if (copyButton) copyButton.disabled = Boolean(model.copyDisabled);
        if (runButton) runButton.disabled = Boolean(model.runDisabled);
    }



    function createSaveWorkflowController({
        elements = {},
        workflowStateContext = () => ({}),
        getWorldLabel = () => "",
        buildChangeSummary = () => ({ total: 0, shown: [], hidden: 0 }),
        buildChangeSummaryText = () => "",
        validateInventoryState = () => ({ errors: 0, warnings: 0, shown: [], hidden: 0 }),
        currentPlayerLabel = () => t("Spieler"),
        hasVillagerDrafts = () => false,
        collectEditorDecisionDetails = () => [],
        getIsDirty = () => false,
        writeBlocked = () => false,
        copyTextToClipboard = () => {},
        saveCurrentPlayer = () => {},
    } = {}) {
        const {
            panel = null,
            summary = null,
            decisionLog = null,
            refreshButton = null,
            copyButton = null,
            runButton = null,
        } = elements;

        function render(preparedSummary) {
            if (!panel || !summary) return;
            const hasPlayer = window.MCBEWorkflowState.hasLoadedEditablePlayer(workflowStateContext());
            if (!workflowStateContext().worldPath) {
                applyWorkflowPanelModel({
                    summary,
                    decisionLog,
                    copyButton,
                    runButton,
                }, {
                    summaryHtml: emptyWorkflowHtml(),
                    decisionLogHtml: emptyDecisionLogHtml(),
                    copyDisabled: true,
                    runDisabled: true,
                });
                return;
            }
            const changeSummary = preparedSummary || buildChangeSummary({ limit: Infinity, includeSections: true });
            const validation = validateInventoryState({ limit: 16 });
            const page = Number(summary.querySelector?.("#saveResidentPage")?.value || 0);
            const residentPage = page * RESIDENTS_PER_PAGE < changeSummary.villagerCount ? page : 0;
            applyWorkflowPanelModel({
                summary,
                decisionLog,
                copyButton,
                runButton,
            }, {
                summaryHtml: workflowSummaryHtml({
                    summary: changeSummary,
                    validation,
                    worldLabel: getWorldLabel(),
                    playerLabel: hasPlayer ? currentPlayerLabel() : "",
                    unstagedVillagers: hasVillagerDrafts(),
                    residentPage,
                }),
                decisionLogHtml: decisionLogHtml(collectEditorDecisionDetails(changeSummary, validation)),
                copyDisabled: !changeSummary.total && !validation.shown?.length,
                runDisabled: !getIsDirty() || writeBlocked() || validation.errors > 0,
            });
        }

        function copySummary() {
            copyTextToClipboard(
                buildChangeSummaryText(
                    buildChangeSummary({ limit: Infinity, includeSections: true }),
                    validateInventoryState({ limit: 100 }),
                ),
                t("Änderungsübersicht kopiert."),
            );
        }

        function wire() {
            summary?.addEventListener?.("change", event => {
                if (event.target.id !== "saveResidentPage") return;
                render();
                summary.querySelector("#saveResidentPage")?.focus({ preventScroll: true });
            });
            refreshButton?.addEventListener("click", render);
            copyButton?.addEventListener("click", copySummary);
            runButton?.addEventListener("click", () => saveCurrentPlayer({ skipReview: true }));
        }

        return {
            copySummary,
            render,
            wire,
        };
    }



    function collectSaveWorkflowElements(doc = document) {
        return {
            panel: doc.getElementById("saveWorkflowPanel"),
            summary: doc.getElementById("saveWorkflowSummary"),
            decisionLog: doc.getElementById("saveDecisionLog"),
            refreshButton: doc.getElementById("btnSaveWorkflowRefresh"),
            copyButton: doc.getElementById("btnSaveWorkflowCopy"),
            runButton: doc.getElementById("btnSaveWorkflowRun"),
        };
    }

    function createInventorySaveWorkflowController({ doc = document, ...deps } = {}) {
        return createSaveWorkflowController({
            ...deps,
            elements: collectSaveWorkflowElements(doc),
        });
    }



    function createDirtyActionsController({
        elements = {},
        getCurrentPlayerKey = () => "",
        getPendingVillagers = () => [],
        discardPendingVillagers = () => {},
        saveCurrentPlayer = () => {},
        setWorkflowView = () => {},
        loadPlayer = async () => {},
        showConfirmDialog = async () => false,
        showToast = () => {},
    } = {}) {
        const {
            saveButton = null,
            reviewButton = null,
            showPreviewButton = null,
            discardButton = null,
            discardButtons = [],
        } = elements;
        const allDiscardButtons = discardButtons.length ? uniqueElements(discardButtons) : [discardButton].filter(Boolean);

        function openReview() {
            setWorkflowView("save", { user: true });
        }

        async function discardChanges() {
            const playerKey = getCurrentPlayerKey();
            const hasVillagers = getPendingVillagers().length > 0;
            if (!playerKey && !hasVillagers) return false;
            const ok = await showConfirmDialog(hasVillagers
                ? t("Vorgemerkte Dorfbewohneränderungen und ungespeicherte Spieleränderungen verwerfen?")
                : t("Ungespeicherte Änderungen verwerfen und den zuletzt gespeicherten Spielerstand neu laden?"));
            if (!ok) return false;
            const reloaded = playerKey ? await loadPlayer(playerKey, true) : true;
            if (reloaded !== true) {
                showToast(
                    t("Änderungen konnten nicht verworfen werden. Der gespeicherte Spielerstand wurde nicht neu geladen."),
                    "error",
                    5200,
                );
                return false;
            }
            if (hasVillagers) discardPendingVillagers();
            showToast(t("Änderungen verworfen. Zuletzt gespeicherter Stand wurde neu geladen."), "success", 3500);
            return true;
        }

        function wire() {
            saveButton?.addEventListener("click", () => saveCurrentPlayer({ skipReview: false }));
            reviewButton?.addEventListener("click", openReview);
            showPreviewButton?.addEventListener("click", openReview);
            allDiscardButtons.forEach(button => button?.addEventListener("click", discardChanges));
        }

        return { discardChanges, openReview, wire };
    }

    function markDiscardActionButton(button, id) {
        if (!button) return null;
        if (button.setAttribute) button.setAttribute("data-discard-changes", "true");
        if (button.id === "btnDiscardChanges") button.id = id;
        return button;
    }

    function normalizeDiscardActionButtons(doc = document) {
        const explicitButtons = Array.from(doc.querySelectorAll?.("[data-discard-changes]") || []);
        const legacyButtons = Array.from(doc.querySelectorAll?.("#btnDiscardChanges") || []);
        const namedButtons = [doc.getElementById?.("btnDirtyDiscardChanges"), doc.getElementById?.("btnSafeEditDiscardChanges")];
        const legacyOrNamedButtons = uniqueElements([...legacyButtons, ...namedButtons]);
        legacyOrNamedButtons.forEach((button, index) => {
            markDiscardActionButton(button, index === 0 ? "btnDirtyDiscardChanges" : "btnSafeEditDiscardChanges");
        });
        explicitButtons.forEach(button => markDiscardActionButton(button, button.id));
        return uniqueElements([...explicitButtons, ...legacyOrNamedButtons]);
    }

    function collectDirtyActionElements(doc = document) {
        const discardButtons = normalizeDiscardActionButtons(doc);
        return {
            saveButton: doc.getElementById("btnDirtySave"),
            reviewButton: doc.getElementById("btnDirtyReview"),
            showPreviewButton: doc.getElementById("btnShowSavePreview"),
            discardButton: discardButtons[0] || null,
            discardButtons,
        };
    }

    function createInventoryDirtyActionsController({
        doc = document,
        getCurrentPlayerKey = () => "",
        getPendingVillagers = () => [],
        discardPendingVillagers = () => {},
        saveCurrentPlayer = () => {},
        setWorkflowView = () => {},
        loadPlayer = async () => {},
        showConfirmDialog = async () => false,
        showToast = () => {},
    } = {}) {
        return createDirtyActionsController({
            elements: collectDirtyActionElements(doc),
            getCurrentPlayerKey,
            getPendingVillagers,
            discardPendingVillagers,
            saveCurrentPlayer,
            setWorkflowView,
            loadPlayer,
            showConfirmDialog,
            showToast,
        });
    }


    window.MCBESaveWorkflowView = {
        applyWorkflowPanelModel,
        createSaveWorkflowController,
        collectSaveWorkflowElements,
        createInventorySaveWorkflowController,
        collectDirtyActionElements,
        createInventoryDirtyActionsController,
        createDirtyActionsController,
        changeRows,
        decisionLogHtml,
        emptyDecisionLogHtml,
        emptyWorkflowHtml,
        normalizeDiscardActionButtons,
        workflowSummaryHtml,
    };
}());
