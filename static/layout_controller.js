(function () {
    "use strict";

    function editingContextModel({ worldLoaded = false, playerLoaded = false, isDirty = false,
        pendingSlotDraft = false, pendingStatsDraft = false, changeCount = 0, worldLabel = "", playerLabel = "" } = {}) {
        // The labels are presentation-only. Never use them for API/world/player identity.
        return {
            world: worldLoaded && worldLabel.trim() ? worldLabel.trim() : "Welt auswählen",
            player: playerLoaded && playerLabel.trim() ? playerLabel.trim() : "Spieler auswählen",
            saveStatus: pendingSlotDraft ? "Eingaben offen" : pendingStatsDraft
                ? changeCount === 1 ? "1 Änderung · Spielerwerte offen"
                    : changeCount > 1 ? "{count} Änderungen · Spielerwerte offen" : "Spielerwerte offen"
                : isDirty
                ? changeCount === 1 ? "1 Änderung" : changeCount > 1 ? "{count} Änderungen" : "Ungespeicherte Änderungen"
                : "Keine Änderungen",
        };
    }

    function init(doc = document, win = window) {
        const { body } = doc;
        const byId = id => doc.getElementById(id);
        const world = byId("worldName");
        const player = byId("playerSummaryName");
        const t = (value, params) => win.t ? win.t(value, params) : value;

        function updateLabel(target, value) {
            if (target && target.textContent !== value) target.textContent = value;
        }

        function refreshContext() {
            const worldLoaded = body.classList.contains("app-world-loaded");
            const playerLoaded = body.classList.contains("app-player-loaded");
            const changeCount = Number(body.dataset.changeCount || 0);
            const state = editingContextModel({
                worldLoaded, playerLoaded, changeCount,
                isDirty: body.classList.contains("app-dirty"),
                pendingSlotDraft: body.dataset.slotDraftPending === "true",
                pendingStatsDraft: playerLoaded && body.dataset.statsDraftPending === "true",
                worldLabel: world?.textContent || "",
                playerLabel: player?.textContent || "",
            });
            // User-supplied names must never be treated as translation keys.
            updateLabel(byId("layoutCurrentWorld"), worldLoaded && world?.textContent.trim() ? state.world : t("Welt auswählen"));
            updateLabel(byId("layoutCurrentPlayer"), playerLoaded && player?.textContent.trim() ? state.player : t("Spieler auswählen"));
            updateLabel(byId("layoutSaveStatus"), t(state.saveStatus, { count: changeCount }));
            const review = byId("layoutSaveAction");
            if (review) updateLabel(review, t(playerLoaded && body.dataset.statsDraftPending === "true" && body.dataset.slotDraftPending !== "true" ? "Spielerwerte übernehmen und prüfen" : "Änderungen prüfen"));
            const draftHint = byId("focusStatsDraft");
            if (draftHint) draftHint.hidden = !playerLoaded || body.dataset.statsDraftPending !== "true";
        }

        const context = new MutationObserver(refreshContext);
        context.observe(body, { attributes: true, attributeFilter: ["class", "data-change-count", "data-slot-draft-pending", "data-stats-draft-pending"] });
        for (const source of [world, player]) {
            if (source) context.observe(source, { childList: true, subtree: true, characterData: true });
        }
        refreshContext();

        // Only reveal an editor for a new selection, never while typing.
        for (const id of ["detailEditorPanel", "multiSelectPanel"]) {
            const panel = byId(id);
            if (!panel) continue;
            let open = false;
            function reveal() {
                win.requestAnimationFrame(() => {
                    if (!open || body.dataset.workflowView !== "inventory") return;
                    if (win.innerWidth <= 1180) {
                        // Keep keyboard focus in the newly visible editor.
                        // Empty slots already focus their item search field.
                        if (doc.activeElement?.matches?.(".inventory-slot:focus-visible")) {
                            panel.querySelector?.("#btnCloseDetail, #btnClearSelection")?.focus({ preventScroll: true });
                        }
                        panel.scrollIntoView({ behavior: "instant", block: "start" });
                    } else {
                        panel.parentElement.scrollTop = 0;
                    }
                });
            }
            panel.addEventListener?.("slotselected", reveal);
            new MutationObserver(() => {
                const previous = open;
                open = panel.style.display === "flex";
                if (!previous && open) reveal();
            }).observe(panel, { attributes: true, attributeFilter: ["style"] });
        }
    }

    window.MCBELayoutController = { editingContextModel, init };
    if (typeof document !== "undefined") {
        if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => init());
        else init();
    }
}());
