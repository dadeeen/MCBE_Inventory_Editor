(function () {
    "use strict";

    const t = window.t || ((text, params) => String(text).replace(/\{(\w+)\}/g, (m, k) => (params && k in params ? String(params[k]) : m)));

    const playerViewModels = window.MCBEPlayerViewModels;
    if (!playerViewModels) throw new Error("MCBEPlayerViewModels must be loaded before MCBEPlayerTools.");
    const {
        copyFromPlayerRequestModel,
        editablePlayers,
        playerByKey,
        playerLabel,
        playerListStatusHtml,
        playerRowElement,
        playerRowHtml,
        playerRowModel,
        playerToolOptionModels,
        playerToolOptionsHtml,
        snapshotSummaryForComparison,
    } = playerViewModels;

    function isUntransferableRootEquipmentItem(item) {
        const shared = window.MCBESavePayloadLogic?.isReadOnlyRootEquipmentItem;
        if (shared) return shared(item);
        if (!item || typeof item !== "object") return false;
        if (item.root_equipment_read_only === true) return true;
        return ["armor", "offhand"].includes(String(item.source_container || ""));
    }

    function stripUntransferableRootEquipment(inventoryMap = {}) {
        // Read-only Root-Ausrüstung (Armor/Offhand in Legacy-/unbekanntem Shape)
        // ist nur in den Root-Listen des Quellspielers erhaltbar. Beim Kopieren
        // auf einen anderen Spieler würde die Save-Pipeline diese Items still
        // aus dem Payload filtern: Die UI zeigt dann Rüstung, die nie geschrieben
        // wird, und ein Ziel mit schreibbaren Root-Listen würde stattdessen
        // geleert. Deshalb werden solche Items gar nicht erst übernommen.
        const inventory = {};
        const skippedSlots = [];
        Object.entries(inventoryMap || {}).forEach(([slotKey, item]) => {
            if (isUntransferableRootEquipmentItem(item)) {
                skippedSlots.push(slotKey);
                return;
            }
            inventory[slotKey] = item;
        });
        return { inventory, skipped: skippedSlots.length, skippedSlots };
    }

    function protectedContainerSlots(data, area) {
        const known = data.hidden_unknown_slots?.[area + "_protected_known_slots"] || [];
        const gear = area === "inventory" ? stripUntransferableRootEquipment(data.inventory).skippedSlots : [];
        return [...known, ...(data.protectedSlots?.[area] || []), ...gear].map(String);
    }

    function slotSummary(slots) {
        const gear = { 103: t("Helm"), 102: t("Brust"), 101: t("Beine"), 100: t("Füße"), "-106": t("Nebenhand") };
        return [...slots].map(slot => gear[slot] || Number(slot) + 1).join(", ");
    }

    function copyableStat(field, value) {
        if (value < 0) return false;
        switch (field) {
            case "health": return value <= 1024;
            case "xp_level": return Number.isInteger(value) && value <= 24791;
            case "xp_progress": return Math.fround(value) < 1;
            case "food_level": return Number.isInteger(value) && value <= 20;
            case "food_saturation": return value <= 20;
            default: return false;
        }
    }

    // One plan drives the comparison, confirmation and the actual draft mutation.
    function playerCopyPlan(source, target, selected) {
        const { comparisonFields, comparisonValue, containerReadable, readableStat } = playerViewModels;
        const plan = { containers: {}, stats: null, changes: [], skipped: [], unavailable: [] };
        for (const [area, label] of [["inventory", t("Inventar + Ausrüstung")], ["ender_chest", t("Enderchest")]]) {
            if (!selected[area]) continue;
            if (!containerReadable(source, area) || !containerReadable(target, area)) {
                plan.skipped.push(label);
                plan.unavailable.push(area);
                continue;
            }
            const keep = new Set([...protectedContainerSlots(source, area), ...protectedContainerSlots(target, area)]);
            if (keep.size) {
                const slots = slotSummary(keep);
                plan.skipped.push(keep.size === 1
                    ? t("{area} (Platz {slot})", { area: label, slot: slots })
                    : t("{area} (Plätze {slots})", { area: label, slots }));
            }
            const items = {};
            for (const [slot, item] of Object.entries(source[area])) {
                if (keep.has(slot)) continue;
                // The review ignores provenance alone. Keep the original in that case.
                if (window.MCBESaveLogic?.sameComparableItem(item, target[area][slot])) keep.add(slot);
                else items[slot] = item;
            }
            const cleared = Object.keys(target[area]).filter(slot => !keep.has(slot) && !items[slot]);
            const count = Object.keys(items).length;
            if (!count && !cleared.length) continue;
            plan.containers[area] = { items, keep };
            plan.changes.push(t("{area} · {count} übernommen, {cleared} geleert", { area: label, count, cleared: cleared.length }));
        }
        if (!selected.stats) return plan;
        const safe = field => readableStat(source, field) && readableStat(target, field);
        const location = safe("pos") && safe("dimension_id");
        let available = false;
        if (!location) plan.skipped.push(t("Dimension und Position"));
        for (const [field, label] of comparisonFields()) {
            if (field === "pos" || field === "dimension_id") {
                if (!location) continue;
            } else if (!safe(field)) {
                plan.skipped.push(label);
                continue;
            } else if (!copyableStat(field, source.stats[field])) {
                plan.skipped.push(t("{field} (außerhalb des gültigen Bereichs)", { field: label }));
                continue;
            }
            available = true;
            const value = source.stats[field];
            if (JSON.stringify(value) === JSON.stringify(target.stats[field])) continue;
            plan.stats ??= { ...target.stats };
            plan.stats[field] = Array.isArray(value) ? [...value] : value;
            plan.changes.push(t("{field} · {from} → {to}", {
                field: label, from: comparisonValue(target, field), to: comparisonValue(source, field),
            }));
        }
        if (!available) plan.unavailable.push("stats");
        return plan;
    }

    function createPlayerToolsController(deps = {}) {
        const {
            elements = {},
            getPlayers = () => [],
            getCurrentPlayerKey = () => "",
            getWorldPath = () => "",
            getInventory = () => ({}),
            getEnderChestInventory = () => ({}),
            getPlayerStats = () => ({}),
            getProtectedNbt = () => ({}),
            getHiddenUnknownSlots = () => ({}),
            getProtectedKnownSlots = () => ({}),
            guardPendingInputs = () => false,
            setInventory = () => {},
            setEnderChestState = () => {},
            setPlayerStats = () => {},
            currentPlayerLabel = () => t("Spieler"),
            withCsrf = () => ({}),
            parseJsonResponse = async response => response.json(),
            buildErrorMessage = (data, fallback = t("Fehler")) => data?.error || fallback,
            itemIsVisiblePresent = item => Boolean(item),
            itemHasRepairableDamage = item => Number(item?.damage || 0) > 0,
            annotateItemOrigins = () => {},
            pushUndo = () => {},
            renderStatsForm = () => {},
            clearSelection = () => {},
            buildGrids = () => {},
            getInventoryViewPreferences = () => null,
            updateGridVisuals = () => {},
            renderPlayerInventorySummary = () => {},
            getIsDirty = () => false,
            writeBlocked = () => false,
            guardEditingAction = () => false,
            getServerGuardEpoch = () => null,
            getServerGuardToken = () => "",
            getWorldPresenceSessionId = () => "",
            confirmPresenceConflict = async () => false,
            beginServerStatusRequest = () => null,
            renderWriteGate = () => {},
            refreshAfterStateTransfer = async () => {},
            markReloadRequired = () => {},
            setDirty = () => {},
            recordAction = () => {},
            showToast = () => {},
            showConfirmDialog = async () => false,
            showLoading = () => {},
            hideLoading = () => {},
            api = null,
        } = deps;
        const {
            playerToolsContent,
            playerToolsEmpty,
            playerToolsTarget,
            copySourcePlayerSelect,
            copyInventoryArea,
            copyEnderArea,
            copyStatsArea,
            playerToolsPanel,
            compareButton,
            copyButton,
            stateTransferSourcePlayerSelect,
            stateTransferTargetPlayerSelect,
            stateTransferPreview,
            stateTransferPreviewButton,
            stateTransferApplyButton,
            stateTransferSwapButton,
            stateTransferDetailsOpenButton,
            stateTransferDetailsOverlay,
            stateTransferDetailsBody,
            stateTransferDetailsCloseButton,
        } = elements;
        let playerApi = api;
        let compareRequestId = 0;
        let copyRequestId = 0;
        let snapshotRead = null;
        let stateTransferRequestId = 0;
        let currentStateTransferPreview = null;
        let stateTransferBusy = false;

        function updateStateTransferWriteControl() {
            if (stateTransferApplyButton) {
                stateTransferApplyButton.disabled = stateTransferBusy
                    || !currentStateTransferPreview
                    || writeBlocked()
                    || getIsDirty();
            }
        }

        function setStateTransferApplyStatus(status = "ready") {
            if (!stateTransferApplyButton) return;
            const completed = status === "completed";
            stateTransferApplyButton.textContent = status === "unchanged" ? t("Keine Änderungen")
                : t(completed ? "Migration gespeichert" : "Migration speichern");
            stateTransferApplyButton.classList?.toggle("state-transfer-complete", completed);
        }

        function setStateTransferBusy(busy) {
            stateTransferBusy = Boolean(busy);
            [
                stateTransferSourcePlayerSelect,
                stateTransferTargetPlayerSelect,
                stateTransferPreviewButton,
                stateTransferSwapButton,
            ].forEach(element => {
                if (element && stateTransferBusy) element.disabled = true;
            });
            if (stateTransferApplyButton) {
                if (stateTransferBusy) stateTransferApplyButton.setAttribute?.("aria-busy", "true");
                else stateTransferApplyButton.removeAttribute?.("aria-busy");
            }
            if (!stateTransferBusy) renderStateTransferOptions();
            updateStateTransferWriteControl();
        }

        function closeStateTransferDetails({ restoreFocus = true } = {}) {
            if (stateTransferDetailsOverlay) stateTransferDetailsOverlay.style.display = "none";
            stateTransferDetailsOverlay?.setAttribute?.("aria-hidden", "true");
            stateTransferDetailsOpenButton?.setAttribute?.("aria-expanded", "false");
            if (restoreFocus) stateTransferDetailsOpenButton?.focus?.({ preventScroll: true });
        }

        function openStateTransferDetails() {
            if (!stateTransferDetailsOverlay || !stateTransferDetailsBody?.innerHTML) return false;
            stateTransferDetailsOverlay.style.display = "flex";
            stateTransferDetailsOverlay.setAttribute?.("aria-hidden", "false");
            stateTransferDetailsOpenButton?.setAttribute?.("aria-expanded", "true");
            stateTransferDetailsCloseButton?.focus?.({ preventScroll: true });
            return true;
        }

        function clearStateTransferDetails() {
            closeStateTransferDetails({ restoreFocus: false });
            if (stateTransferDetailsBody) stateTransferDetailsBody.innerHTML = "";
            if (stateTransferDetailsOpenButton) stateTransferDetailsOpenButton.style.display = "none";
        }

        const escapeHtml = value => window.MCBEHtmlUtils?.escapeHtml
            ? window.MCBEHtmlUtils.escapeHtml(value)
            : String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
        const escapeAttr = value => window.MCBEHtmlUtils?.escapeAttr ? window.MCBEHtmlUtils.escapeAttr(value) : escapeHtml(value);

        function playerContextIsCurrent(worldPath, playerKey) {
            return getWorldPath() === worldPath && getCurrentPlayerKey() === playerKey;
        }

        function stateTransferSelectionIsCurrent(worldPath, sourcePlayerKey, targetPlayerKey) {
            return getWorldPath() === worldPath
                && stateTransferSourcePlayerSelect?.value === sourcePlayerKey
                && stateTransferTargetPlayerSelect?.value === targetPlayerKey;
        }

        function getPlayerApi() {
            if (!playerApi) {
                if (!window.MCBEPlayerApi?.createPlayerApiClient) {
                    throw new Error("MCBEPlayerApi must be loaded before player tool API calls.");
                }
                playerApi = window.MCBEPlayerApi.createPlayerApiClient({
                    withCsrf,
                    parseJsonResponse,
                    buildErrorMessage,
                });
            }
            return playerApi;
        }

        function setUnavailableAreas(unavailable = []) {
            for (const [area, control] of [["inventory", copyInventoryArea], ["ender_chest", copyEnderArea], ["stats", copyStatsArea]]) {
                if (!control) continue;
                control.disabled = unavailable.includes(area);
                if (control.disabled) control.checked = false;
            }
        }

        function clearComparison() {
            setUnavailableAreas();
            if (snapshotRead?.kind === "compare") cancelPendingReads();
            if (playerToolsPanel) playerToolsPanel.innerHTML = "";
        }

        function renderOptions() {
            clearComparison();
            if (copySourcePlayerSelect) {
                const model = playerToolOptionModels(getPlayers(), {
                    currentPlayerKey: getCurrentPlayerKey(),
                    previousValue: copySourcePlayerSelect.value,
                });
                copySourcePlayerSelect.innerHTML = playerToolOptionsHtml(model, { disableCurrent: true });
                copySourcePlayerSelect.value = model.selectedValue;
                copySourcePlayerSelect.disabled = model.disabled;
                if (playerToolsContent) playerToolsContent.hidden = model.disabled;
                if (playerToolsEmpty) playerToolsEmpty.hidden = !model.disabled;
                if (playerToolsTarget) playerToolsTarget.textContent = currentPlayerLabel();
            }
            renderStateTransferOptions();
        }

        function transferLabel(player) {
            return playerLabel(playerByKey(getPlayers(), player?.player_key) || player);
        }

        function stateTransferCandidates() {
            return editablePlayers(getPlayers()).filter(player => ["local", "remote"].includes(player.kind));
        }

        function playerOptionsHtml(candidates, selectedValue) {
            return candidates.map(player => {
                const selected = player.player_key === selectedValue ? " selected" : "";
                return `<option value="${escapeAttr(player.player_key || "")}"${selected}>${escapeHtml(playerLabel(player) || player.player_key || "")}</option>`;
            }).join("");
        }

        function invalidateStateTransferPreview({ keepMessage = false } = {}) {
            currentStateTransferPreview = null;
            setStateTransferApplyStatus();
            clearStateTransferDetails();
            updateStateTransferWriteControl();
            if (!keepMessage && stateTransferPreview) {
                stateTransferPreview.style.display = "none";
                stateTransferPreview.innerHTML = "";
            }
        }

        function renderStateTransferTargetOptions(preferredTarget = "") {
            if (!stateTransferTargetPlayerSelect) return;
            const candidates = stateTransferCandidates();
            const source = candidates.find(player => player.player_key === stateTransferSourcePlayerSelect?.value);
            const targets = source ? candidates.filter(player => player.kind !== source.kind) : [];
            const selected = targets.some(player => player.player_key === preferredTarget)
                ? preferredTarget
                : (targets[0]?.player_key || "");
            stateTransferTargetPlayerSelect.innerHTML = targets.length
                ? playerOptionsHtml(targets, selected)
                : `<option value="">${escapeHtml(t("Kein passender Zielspieler"))}</option>`;
            stateTransferTargetPlayerSelect.disabled = stateTransferBusy || targets.length === 0;
            stateTransferTargetPlayerSelect.value = selected;
        }

        function renderStateTransferOptions() {
            if (!stateTransferSourcePlayerSelect || !stateTransferTargetPlayerSelect) return;
            const previousSource = stateTransferSourcePlayerSelect.value;
            const previousTarget = stateTransferTargetPlayerSelect.value;
            const candidates = stateTransferCandidates();
            const hasBothKinds = candidates.some(player => player.kind === "local") && candidates.some(player => player.kind === "remote");
            if (!hasBothKinds) {
                stateTransferSourcePlayerSelect.innerHTML = `<option value="">${escapeHtml(t("Lokaler und Multiplayer-Spieler erforderlich"))}</option>`;
                stateTransferSourcePlayerSelect.disabled = true;
                renderStateTransferTargetOptions("");
                if (stateTransferPreviewButton) stateTransferPreviewButton.disabled = true;
                if (stateTransferSwapButton) stateTransferSwapButton.disabled = true;
                invalidateStateTransferPreview();
                return;
            }
            const selectedSource = candidates.some(player => player.player_key === previousSource)
                ? previousSource
                : (candidates.find(player => player.kind === "local")?.player_key || candidates[0].player_key);
            stateTransferSourcePlayerSelect.innerHTML = playerOptionsHtml(candidates, selectedSource);
            stateTransferSourcePlayerSelect.disabled = stateTransferBusy;
            stateTransferSourcePlayerSelect.value = selectedSource;
            renderStateTransferTargetOptions(previousTarget);
            if (stateTransferPreviewButton) stateTransferPreviewButton.disabled = stateTransferBusy;
            if (stateTransferSwapButton) stateTransferSwapButton.disabled = stateTransferBusy;
            const token = currentStateTransferPreview?.transfer_token;
            if (token && (
                token.source_player_key !== stateTransferSourcePlayerSelect.value
                || token.target_player_key !== stateTransferTargetPlayerSelect.value
            )) invalidateStateTransferPreview();
        }

        function cancelPendingReads() {
            compareRequestId++;
            copyRequestId++;
            const previous = snapshotRead;
            snapshotRead = null;
            if (!previous) return;
            previous.controller.abort();
            // Release this read's UI before a replacement can show its overlay.
            // Its later finally must not hide the replacement's loading state.
            if (previous.kind === "copy") hideLoading();
            else if (playerToolsPanel) playerToolsPanel.innerHTML = "";
        }

        async function fetchSnapshot(playerKey, worldPath = getWorldPath(), options = {}) {
            if (!worldPath || !playerKey) throw new Error(t("Keine Welt oder kein Spieler ausgewählt."));
            return getPlayerApi().loadPlayerOrThrow(worldPath, playerKey, t("Spieler konnte nicht geladen werden."), options);
        }

        function snapshotSummary(data) {
            return snapshotSummaryForComparison(data, itemIsVisiblePresent, itemHasRepairableDamage);
        }

        function targetSnapshot() {
            return {
                inventory: getInventory(),
                ender_chest: getEnderChestInventory(),
                stats: getPlayerStats(),
                protected_nbt: getProtectedNbt(),
                hidden_unknown_slots: getHiddenUnknownSlots(),
                protectedSlots: getProtectedKnownSlots(),
            };
        }

        function renderComparison(otherData) {
            if (!playerToolsPanel) return;
            const target = targetSnapshot();
            const current = snapshotSummary(target);
            const plan = playerCopyPlan(otherData, target, { inventory: true, ender_chest: true, stats: true });
            setUnavailableAreas(plan.unavailable);
            const other = snapshotSummary(otherData);
            const otherLabel = playerLabel(otherData.player) || t("Vergleichsspieler");
            playerToolsPanel.innerHTML = window.MCBEPlayerCompareView.comparisonHtml({
                currentLabel: currentPlayerLabel(),
                skipped: plan.skipped,
                current,
                otherLabel,
                other,
            });
        }

        async function compareSelectedPlayer() {
            cancelPendingReads();
            if (guardPendingInputs()) return false;
            setUnavailableAreas();
            const requestId = compareRequestId;
            const worldPath = getWorldPath();
            const currentKey = getCurrentPlayerKey();
            if (!currentKey) { showToast(t("Lade zuerst einen Spieler."), "warning"); return; }
            const key = copySourcePlayerSelect?.value;
            if (!key || key === currentKey) { showToast(t("Wähle einen anderen Spieler zum Vergleichen."), "warning"); return; }
            const read = { controller: new AbortController(), kind: "compare" };
            snapshotRead = read;
            try {
                if (playerToolsPanel) playerToolsPanel.innerHTML = window.MCBEPlayerCompareView.comparisonLoadingHtml();
                const data = await fetchSnapshot(key, worldPath, { signal: read.controller.signal });
                if (read.controller.signal.aborted || requestId !== compareRequestId || !playerContextIsCurrent(worldPath, currentKey)) return false;
                if (key !== copySourcePlayerSelect.value || guardPendingInputs()) {
                    clearComparison();
                    return false;
                }
                renderComparison(data);
                recordAction(t("Vergleich mit {player} angezeigt", { player: playerLabel(data.player) || key }), "compare");
                return true;
            } catch (e) {
                if (e?.name === "AbortError" || requestId !== compareRequestId || !playerContextIsCurrent(worldPath, currentKey)) return false;
                if (playerToolsPanel) playerToolsPanel.innerHTML = window.MCBEPlayerCompareView.comparisonErrorHtml(e.message);
                showToast(e.message || t("Vergleich fehlgeschlagen."), "error");
                return false;
            } finally {
                if (snapshotRead === read) snapshotRead = null;
            }
        }

        async function copyFromSelectedPlayer() {
            if (guardEditingAction() || guardPendingInputs()) return false;
            cancelPendingReads();
            const requestId = copyRequestId;
            const worldPath = getWorldPath();
            const targetPlayerKey = getCurrentPlayerKey();
            const key = copySourcePlayerSelect?.value;
            const useInv = copyInventoryArea?.checked;
            const useEnder = copyEnderArea?.checked;
            const useStats = copyStatsArea?.checked;
            const source = playerByKey(getPlayers(), key);
            const request = copyFromPlayerRequestModel({
                currentPlayerKey: targetPlayerKey,
                sourcePlayerKey: key,
                useInventory: useInv,
                useEnder,
                useStats,
                sourceLabel: playerLabel(source),
                targetLabel: currentPlayerLabel(),
            });
            if (!request.valid) { showToast(request.message, "warning"); return; }
            const read = { controller: new AbortController(), kind: "copy" };
            snapshotRead = read;
            showLoading(t("Spielerdaten werden für die Übernahme geladen..."), { onCancel: cancelPendingReads });
            try {
                const data = await fetchSnapshot(key, worldPath, { signal: read.controller.signal });
                if (read.controller.signal.aborted) return false;
                if (requestId !== copyRequestId || !playerContextIsCurrent(worldPath, targetPlayerKey)) {
                    showToast(t("Übernahme abgebrochen: Welt oder Zielspieler wurde inzwischen gewechselt."), "warning");
                    return false;
                }
                if (key !== copySourcePlayerSelect.value || guardEditingAction() || guardPendingInputs()) return false;
                snapshotRead = null;
                hideLoading();
                const target = targetSnapshot();
                const plan = playerCopyPlan(data, target, { inventory: useInv, ender_chest: useEnder, stats: useStats });
                const skipText = plan.skipped.length
                    ? t("Bleibt unverändert · {fields}", { fields: plan.skipped.join(", ") }) : "";
                if (!plan.changes.length) {
                    renderComparison(data);
                    showToast([t("Keine übertragbaren Änderungen."), skipText].filter(Boolean).join(" "), "warning");
                    return false;
                }
                const message = [request.confirmationText, plan.changes.join("\n"), skipText].filter(Boolean).join("\n\n");
                const before = JSON.stringify(target);
                const ok = await showConfirmDialog(message, { heading: t("Was wird ersetzt?"), okLabel: t("Übernehmen") });
                if (!ok || requestId !== copyRequestId || !playerContextIsCurrent(worldPath, targetPlayerKey)
                    || key !== copySourcePlayerSelect.value || guardEditingAction() || guardPendingInputs()) return false;
                if (before !== JSON.stringify(targetSnapshot()) || useInv !== copyInventoryArea?.checked
                    || useEnder !== copyEnderArea?.checked || useStats !== copyStatsArea?.checked) {
                    showToast(t("Die Auswahl oder der Entwurf hat sich geändert. Bitte erneut prüfen."), "warning");
                    return false;
                }
                const actionMessage = t("Daten von {player} übernommen", { player: playerLabel(data.player) || key });
                pushUndo(actionMessage);
                for (const [area, container] of Object.entries(plan.containers)) {
                    const next = JSON.parse(JSON.stringify(container.items));
                    annotateItemOrigins(next, key, area);
                    // Restore skipped items only after annotation to retain their target NBT provenance.
                    for (const slot of container.keep) {
                        if (target[area][slot]) next[slot] = target[area][slot];
                    }
                    if (area === "inventory") setInventory(next);
                    else setEnderChestState({ inventory: next });
                }
                if (plan.stats) {
                    setPlayerStats(plan.stats);
                    renderStatsForm();
                }
                clearSelection();
                buildGrids();
                getInventoryViewPreferences()?.applyInventoryViewPreferences?.();
                getInventoryViewPreferences()?.applyEnderChestVisibility?.();
                updateGridVisuals();
                renderPlayerInventorySummary();
                setDirty(true);
                recordAction(actionMessage, "copy");
                if (skipText) showToast(t("Daten lokal übernommen. Ausgelassene Werte bleiben erhalten."), "warning");
                else showToast(t("Daten lokal übernommen. Prüfe die Änderungen vor dem Speichern."), "info");
                return true;
            } catch (e) {
                if (e?.name === "AbortError" || requestId !== copyRequestId || !playerContextIsCurrent(worldPath, targetPlayerKey)) return false;
                showToast(e.message || t("Übernahme fehlgeschlagen."), "error");
                return false;
            } finally {
                if (snapshotRead === read) {
                    snapshotRead = null;
                    hideLoading();
                }
            }
        }

        function renderStateTransferPreview(data) {
            if (!stateTransferPreview) return;
            const plan = data?.plan || {};
            const groups = (plan.groups || []).filter(group => Number(group.change_count || 0) > 0);
            const structured = plan.structured_fields || {};
            const abilities = structured.abilities || {};
            const attributes = structured.attributes || {};
            const recipes = structured.recipe_unlocking || {};
            const groupSummaryText = {
                inventory: "Inventar, Ausrüstung und Enderchest werden übernommen.",
                location: "Position, Spawnpunkt und letzter Todesort werden abgeglichen.",
                vitals: "Gesundheit, Hunger, Erschöpfung und aktive Effekte werden übernommen.",
                progress: "Erfahrung und Fortschritt werden übernommen.",
                gameplay: "Spielmodus und freigegebene Fähigkeiten werden übernommen.",
            };
            const summaryItems = groups.map(group => {
                const text = groupSummaryText[group.id] || "{area} wird übernommen.";
                const message = text === "{area} wird übernommen."
                    ? t(text, { area: t(group.label || group.id || "Bereich") })
                    : t(text);
                return `<li class="state-transfer-summary-item"><span aria-hidden="true">✓</span><span>${escapeHtml(message)}</span></li>`;
            }).join("");
            const addedRecipeCount = Number(recipes.added_recipe_count || 0);
            const sourceRecipeCount = Number(recipes.source_recipe_count || 0);
            let recipeSummaryText = "";
            if (recipes.source_present === true) {
                if (addedRecipeCount === 1) {
                    recipeSummaryText = t("1 fehlende Rezeptfreischaltung wird ergänzt; vorhandene Zielrezepte bleiben erhalten.");
                } else if (addedRecipeCount > 1) {
                    recipeSummaryText = t("{count} fehlende Rezeptfreischaltungen werden ergänzt; vorhandene Zielrezepte bleiben erhalten.", {
                        count: addedRecipeCount,
                    });
                } else if (sourceRecipeCount > 0) {
                    recipeSummaryText = t("Alle Rezeptfreischaltungen der Quelle sind am Ziel bereits vorhanden.");
                } else {
                    recipeSummaryText = t("Die Quelle enthält keine freigeschalteten Rezepte; vorhandene Zielrezepte bleiben erhalten.");
                }
            }
            const recipeSummaryItem = recipeSummaryText
                ? `<li class="state-transfer-summary-item"><span aria-hidden="true">✓</span><span>${escapeHtml(recipeSummaryText)}</span></li>`
                : "";
            const allSummaryItems = summaryItems + recipeSummaryItem;

            const abilityLabels = {
                flySpeed: "Fluggeschwindigkeit",
                verticalFlySpeed: "Vertikale Fluggeschwindigkeit",
                walkSpeed: "Lauf-Sichtfeld",
                mayfly: "Fliegen erlaubt",
                flying: "Flugstatus",
                invulnerable: "Unverwundbar",
                mayBuild: "Bauen erlaubt",
                maybuild: "Bauen erlaubt",
                instabuild: "Sofort bauen",
            };
            const attributeLabels = {
                "minecraft:health": "Gesundheit",
                "minecraft:player.level": "Spieler-Level",
                "minecraft:player.experience": "Erfahrung",
                "minecraft:player.hunger": "Spieler-Hunger",
                "minecraft:player.saturation": "Sättigung",
                "minecraft:player.exhaustion": "Erschöpfung",
                "minecraft:follow_range": "Sichtweite",
                "minecraft:knockback_resistance": "Rückstoßresistenz",
                "minecraft:movement": "Laufgeschwindigkeit",
                "minecraft:underwater_movement": "Unterwasserbewegung",
                "minecraft:lava_movement": "Lavabewegung",
                "minecraft:attack_damage": "Angriffsschaden",
                "minecraft:absorption": "Absorptionsleben",
                "minecraft:luck": "Glück",
                "minecraft:friction_modifier": "Reibungsmodifikator",
                "minecraft:bounciness": "Sprungfaktor",
                "minecraft:air_drag_modifier": "Luftwiderstandsmodifikator",
            };
            const recipeLabels = {
                unlocked_recipes: "Rezeptfreischaltungen",
                used_contexts: "Verwendete Rezeptkontexte",
            };
            const rootFieldLabels = {
                HasDiedBefore: "Vorheriger Tod vorhanden",
                DeathDimension: "Dimension des letzten Todes",
                DeathPositionX: "Letzter Todesort X",
                DeathPositionY: "Letzter Todesort Y",
                DeathPositionZ: "Letzter Todesort Z",
                TimeSinceRest: "Zeit seit der letzten Ruhe",
            };
            const groupLabelByField = {};
            (plan.groups || []).forEach(group => {
                [...(group.copied_fields || []), ...(group.cleared_fields || [])].forEach(field => {
                    groupLabelByField[field] = group.label || group.id || "Bereich";
                });
            });
            const describeField = (field, kind = "root") => {
                const technical = kind === "ability"
                    ? `abilities.${field}`
                    : kind === "recipe"
                        ? `recipe_unlocking.${field}`
                        : String(field);
                if (kind === "ability") {
                    return { label: t(abilityLabels[field] || "Fähigkeit"), technical };
                }
                if (kind === "recipe") {
                    return { label: t(recipeLabels[field] || "Rezeptstatus"), technical };
                }
                const attributeMatch = technical.match(/^Attributes\[(.+)\]$/);
                if (attributeMatch) {
                    return {
                        label: t(attributeLabels[attributeMatch[1]] || "Attribut"),
                        technical,
                    };
                }
                return {
                    label: t(rootFieldLabels[technical] || groupLabelByField[technical] || (
                        kind === "preserved" ? "Zielgebundenes oder unbekanntes Feld" : "Zustandsfeld"
                    )),
                    technical,
                };
            };
            const rootCopied = groups.flatMap(group => (group.copied_fields || []).map(field => describeField(field)));
            const rootCleared = groups.flatMap(group => (group.cleared_fields || []).map(field => describeField(field)));
            const copied = [
                ...rootCopied,
                ...(abilities.copied_fields || []).map(field => describeField(field, "ability")),
                ...(attributes.copied_fields || []).map(field => describeField(field, "attribute")),
                ...(recipes.copied_fields || []).map(field => describeField(field, "recipe")),
            ];
            const cleared = [
                ...rootCleared,
                ...(abilities.cleared_fields || []).map(field => describeField(field, "ability")),
                ...(attributes.cleared_fields || []).map(field => describeField(field, "attribute")),
                ...(recipes.cleared_fields || []).map(field => describeField(field, "recipe")),
            ];
            const preserved = [
                ...(plan.preserved_target_fields || []).map(field => describeField(field, "preserved")),
                ...(abilities.preserved_target_fields || []).map(field => describeField(field, "ability")),
                ...(attributes.preserved_target_fields || []).map(field => describeField(field, "attribute")),
                ...(recipes.preserved_target_fields || []).map(field => describeField(field, "recipe")),
            ];
            const skipped = [
                ...(plan.skipped_source_fields || []).map(field => describeField(field)),
                ...(abilities.skipped_source_fields || []).map(field => describeField(field, "ability")),
                ...(attributes.skipped_source_fields || []).map(field => describeField(field, "attribute")),
                ...(recipes.skipped_source_fields || []).map(field => describeField(field, "recipe")),
            ];
            const detailSection = (title, entries) => {
                if (!entries.length) return "";
                const uniqueEntries = entries.filter((entry, index, all) => (
                    all.findIndex(candidate => candidate.technical === entry.technical) === index
                ));
                return `
                    <section class="state-transfer-detail-section">
                        <h4>${escapeHtml(t(title))} <span>${uniqueEntries.length}</span></h4>
                        <ul class="state-transfer-detail-list">${uniqueEntries.map(entry => (
                            `<li><span>${escapeHtml(entry.label)}</span><code>${escapeHtml(entry.technical)}</code></li>`
                        )).join("")}</ul>
                    </section>`;
            };
            const technicalDetailsHtml = [
                detailSection("Übernommen", copied),
                detailSection("Am Ziel entfernt", cleared),
                detailSection("Am Ziel erhalten", preserved),
                detailSection("Aus der Quelle nicht übernommen", skipped),
            ].join("");
            const warningItems = cleared.slice(0, 3).map(entry => (
                `<li>${escapeHtml(entry.label)} <code>${escapeHtml(entry.technical)}</code></li>`
            )).join("");
            const warningMore = cleared.length > 3
                ? `<div>${escapeHtml(t("Weitere entfernte Werte stehen in den technischen Details."))}</div>`
                : "";
            const warning = cleared.length
                ? `<aside class="state-transfer-warning">
                    <strong>${escapeHtml(cleared.length === 1
                        ? t("1 vorhandener Zielwert wird entfernt.")
                        : t("{count} vorhandene Zielwerte werden entfernt.", { count: cleared.length }))}</strong>
                    <ul>${warningItems}</ul>
                    ${warningMore}
                </aside>`
                : "";
            stateTransferPreview.innerHTML = `
                <div class="state-transfer-summary">
                    <strong>${escapeHtml(transferLabel(data.source_player) || t("Quelle"))} → ${escapeHtml(transferLabel(data.target_player) || t("Ziel"))}</strong>
                    <ul>${allSummaryItems || `<li>${escapeHtml(t("Keine freigegebenen Zustandsfelder vorhanden."))}</li>`}</ul>
                    <div class="state-transfer-summary-item"><span aria-hidden="true">✓</span><span>${escapeHtml(t("Zielidentität und nicht freigegebene Zielwerte bleiben erhalten."))}</span></div>
                </div>
                ${warning}
                <p>${escapeHtml(t("Der Quelldatensatz bleibt unverändert. Vor dem Schreiben wird ein geprüftes Backup erstellt."))}</p>
                <p>${escapeHtml(t("Haustier- und andere Entity-Besitzbeziehungen werden nicht automatisch übertragen."))}</p>`;
            if (stateTransferDetailsBody) {
                stateTransferDetailsBody.innerHTML = technicalDetailsHtml || `<div class="no-backups">${escapeHtml(t("Keine technischen Änderungen vorhanden."))}</div>`;
            }
            if (stateTransferDetailsOpenButton) stateTransferDetailsOpenButton.style.display = "inline-flex";
            stateTransferPreview.style.display = "block";
        }

        function renderStateTransferError(message) {
            if (!stateTransferPreview) return;
            stateTransferPreview.innerHTML = `<div class="error">${escapeHtml(message || t("Migration fehlgeschlagen."))}</div>`;
            stateTransferPreview.style.display = "block";
        }

        function renderStateTransferSuccess(data) {
            if (!stateTransferPreview) return;
            clearStateTransferDetails();
            const transferredCount = Number(data.validation?.transferred_field_count || 0);
            const addedRecipeCount = Number(data.plan?.structured_fields?.recipe_unlocking?.added_recipe_count || 0);
            const recipeResult = addedRecipeCount > 0
                ? `<div>${escapeHtml(addedRecipeCount === 1
                    ? t("1 Rezeptfreischaltung wurde ergänzt; vorhandene Zielrezepte blieben erhalten.")
                    : t("{count} Rezeptfreischaltungen wurden ergänzt; vorhandene Zielrezepte blieben erhalten.", { count: addedRecipeCount }))}</div>`
                : "";
            const backupFile = data.backup_file || t("Backup erstellt");
            const backupLabel = t("Sicherungsbackup: {backup}", { backup: "" }).trim();
            stateTransferPreview.innerHTML = `
                <strong>${escapeHtml(t("Migration validiert"))}</strong>
                <div>${escapeHtml(t("{count} Zustandsfelder wurden übertragen. Der Quelldatensatz blieb unverändert und die Zielidentität wurde erhalten.", { count: transferredCount }))}</div>
                ${recipeResult}
                <div class="state-transfer-result-path">
                    <span>${escapeHtml(backupLabel)}</span>
                    <code title="${escapeAttr(backupFile)}">${escapeHtml(backupFile)}</code>
                </div>`;
            stateTransferPreview.style.display = "block";
            setStateTransferApplyStatus("completed");
        }

        async function previewStateTransfer() {
            const requestId = ++stateTransferRequestId;
            const worldPath = getWorldPath();
            const sourcePlayerKey = stateTransferSourcePlayerSelect?.value || "";
            const targetPlayerKey = stateTransferTargetPlayerSelect?.value || "";
            invalidateStateTransferPreview();
            if (!worldPath || !sourcePlayerKey || !targetPlayerKey) {
                showToast(t("Wähle Quelle und Ziel für die Migration."), "warning");
                return false;
            }
            if (sourcePlayerKey === targetPlayerKey) {
                showToast(t("Quelle und Ziel müssen unterschiedliche Spieler sein."), "warning");
                return false;
            }
            try {
                if (stateTransferPreview) {
                    stateTransferPreview.innerHTML = `<div>${escapeHtml(t("Migration wird geprüft..."))}</div>`;
                    stateTransferPreview.style.display = "block";
                }
                const data = await getPlayerApi().previewStateTransfer(worldPath, sourcePlayerKey, targetPlayerKey);
                if (requestId !== stateTransferRequestId || !stateTransferSelectionIsCurrent(worldPath, sourcePlayerKey, targetPlayerKey)) return false;
                if (!data.success) {
                    const error = new Error(buildErrorMessage(data, t("Migration konnte nicht geprüft werden.")));
                    Object.assign(error, data);
                    throw error;
                }
                currentStateTransferPreview = data;
                renderStateTransferPreview(data);
                updateStateTransferWriteControl();
                recordAction(t("Spielermigration geprüft"), "player-transfer-preview");
                return true;
            } catch (error) {
                if (requestId !== stateTransferRequestId || !stateTransferSelectionIsCurrent(worldPath, sourcePlayerKey, targetPlayerKey)) return false;
                invalidateStateTransferPreview({ keepMessage: true });
                const message = error?.message || t("Migration konnte nicht geprüft werden.");
                renderStateTransferError(message);
                showToast(message, "error");
                return false;
            }
        }

        function swapStateTransferDirection() {
            const source = stateTransferSourcePlayerSelect?.value || "";
            const target = stateTransferTargetPlayerSelect?.value || "";
            if (!source || !target) return;
            stateTransferSourcePlayerSelect.value = target;
            renderStateTransferTargetOptions(source);
            invalidateStateTransferPreview();
        }

        async function applyStateTransfer() {
            if (stateTransferBusy) return false;
            const preview = currentStateTransferPreview;
            const worldPath = getWorldPath();
            const sourcePlayerKey = stateTransferSourcePlayerSelect?.value || "";
            const targetPlayerKey = stateTransferTargetPlayerSelect?.value || "";
            if (!preview) {
                showToast(t("Prüfe zuerst die Migrationsvorschau."), "warning");
                return false;
            }
            if (getIsDirty()) {
                showToast(t("Speichere oder verwirf zuerst die offenen Editor-Änderungen."), "warning");
                return false;
            }
            if (writeBlocked()) {
                showToast(t("Migration ist derzeit durch die Schreibschutzprüfung blockiert."), "warning");
                return false;
            }
            if (
                preview.transfer_token?.source_player_key !== sourcePlayerKey
                || preview.transfer_token?.target_player_key !== targetPlayerKey
            ) {
                invalidateStateTransferPreview();
                showToast(t("Quelle oder Ziel wurde geändert. Prüfe die Migration erneut."), "warning");
                return false;
            }
            setStateTransferBusy(true);
            let requestId = null;
            let loadingVisible = false;
            let transferRequestUncertain = false;
            try {
                const confirmed = await showConfirmDialog(
                    t("Spielerzustand von {source} nach {target} in der ausgewählten Welt übertragen? Vor jeder Änderung wird ein Backup erstellt. Zielidentität und Quelldatensatz bleiben erhalten.", {
                        source: transferLabel(preview.source_player) || t("Quelle"),
                        target: transferLabel(preview.target_player) || t("Ziel"),
                    }),
                );
                if (!confirmed) return false;
                if (
                    currentStateTransferPreview !== preview
                    || !stateTransferSelectionIsCurrent(worldPath, sourcePlayerKey, targetPlayerKey)
                ) {
                    invalidateStateTransferPreview();
                    showToast(t("Welt, Quelle oder Ziel wurde während der Bestätigung geändert. Prüfe die Migration erneut."), "warning");
                    return false;
                }
                if (getIsDirty()) {
                    showToast(t("Speichere oder verwirf zuerst die offenen Editor-Änderungen."), "warning");
                    return false;
                }
                if (writeBlocked()) {
                    showToast(t("Migration ist derzeit durch die Schreibschutzprüfung blockiert."), "warning");
                    return false;
                }

                requestId = ++stateTransferRequestId;
                showLoading(t("Spielermigration läuft …"));
                loadingVisible = true;
                const request = async confirmConflict => {
                    transferRequestUncertain = true;
                    const data = await getPlayerApi().applyStateTransfer({
                        worldPath,
                        sourcePlayerKey,
                        targetPlayerKey,
                        transferToken: preview.transfer_token,
                        serverGuardEpoch: preview.server_guard_epoch ?? getServerGuardEpoch(),
                        serverGuardToken: preview.server_guard_token || getServerGuardToken(),
                        sessionId: getWorldPresenceSessionId(),
                        confirmPresenceConflict: confirmConflict,
                    });
                    if (data?.response_unreadable || typeof data?.success !== "boolean" || data.write_outcome_unknown === true) {
                        const error = new Error(data?.error || t("Unbekannter Fehler"));
                        if (typeof data?.success === "boolean" && !data.response_unreadable) Object.assign(error, data);
                        throw error;
                    }
                    transferRequestUncertain = false;
                    return data;
                };
                let statusRequestOrder = beginServerStatusRequest();
                let data = await request(false);
                if (data?.write_gate) renderWriteGate(data.write_gate, { requestOrder: statusRequestOrder });
                if (requestId !== stateTransferRequestId || getWorldPath() !== worldPath) return false;
                if (!data.success && data.presence_conflict && data.write_committed !== true && data.reload_required !== true) {
                    const proceed = await confirmPresenceConflict(data);
                    if (!proceed) {
                        const message = t("Migration wegen Bearbeitungskonflikt abgebrochen.");
                        renderStateTransferError(message);
                        updateStateTransferWriteControl();
                        showToast(message, "warning", 4500);
                        return false;
                    }
                    if (requestId !== stateTransferRequestId || getWorldPath() !== worldPath) return false;
                    if (
                        currentStateTransferPreview !== preview
                        || !stateTransferSelectionIsCurrent(worldPath, sourcePlayerKey, targetPlayerKey)
                    ) {
                        invalidateStateTransferPreview();
                        showToast(t("Welt, Quelle oder Ziel wurde während der Bestätigung geändert. Prüfe die Migration erneut."), "warning");
                        return false;
                    }
                    if (getIsDirty()) {
                        showToast(t("Speichere oder verwirf zuerst die offenen Editor-Änderungen."), "warning");
                        return false;
                    }
                    if (writeBlocked()) {
                        showToast(t("Migration ist derzeit durch die Schreibschutzprüfung blockiert."), "warning");
                        return false;
                    }
                    statusRequestOrder = beginServerStatusRequest();
                    data = await request(true);
                    if (data?.write_gate) renderWriteGate(data.write_gate, { requestOrder: statusRequestOrder });
                }
                if (requestId !== stateTransferRequestId || getWorldPath() !== worldPath) return false;
                if (!data.success) {
                    const error = new Error(buildErrorMessage(data, t("Migration fehlgeschlagen.")));
                    Object.assign(error, data);
                    throw error;
                }
                if (data.no_op === true) {
                    const message = t("Der Spielerzustand stimmt bereits überein. Es wurde nichts geschrieben und kein Backup erstellt.");
                    invalidateStateTransferPreview();
                    if (stateTransferPreview) {
                        stateTransferPreview.textContent = message;
                        stateTransferPreview.style.display = "block";
                    }
                    setStateTransferApplyStatus("unchanged");
                    recordAction(message, "player-transfer");
                    showToast(message, "info", 5000);
                    return true;
                }
                showLoading(t("Migration geschrieben. Spieleransicht wird aktualisiert..."));
                let refreshWarning = "";
                try {
                    if (await refreshAfterStateTransfer(worldPath) === false) {
                        throw new Error(t("Spieleransicht konnte nicht neu geladen werden."));
                    }
                } catch (refreshError) {
                    refreshWarning = refreshError?.message || t("Migration wurde gespeichert, aber die Spieleransicht konnte nicht aktualisiert werden. Lade die Spieler erneut.");
                }
                if (requestId !== stateTransferRequestId || getWorldPath() !== worldPath) return false;
                if (refreshWarning) markReloadRequired(refreshWarning);
                currentStateTransferPreview = null;
                updateStateTransferWriteControl();
                renderStateTransferSuccess(data);
                recordAction(t("Spielermigration gespeichert"), "player-transfer");
                showToast(t("Migration gespeichert und nachvalidiert."), "success", 5000);
                if (refreshWarning) showToast(refreshWarning, "warning", 6500);
                if (data.cleanup_warning) showToast(data.cleanup_warning, "warning", 6500);
                return true;
            } catch (error) {
                if (requestId !== null && (requestId !== stateTransferRequestId || getWorldPath() !== worldPath)) return false;
                const outcomeDetails = transferRequestUncertain && error?.write_outcome_unknown === true
                    ? ` ${buildErrorMessage(error, t("Migration fehlgeschlagen."))}`
                    : "";
                const message = transferRequestUncertain
                    ? t("Der Ausgang der Migration ist unklar. Nicht erneut migrieren; Welt neu laden und Backups prüfen.") + outcomeDetails
                    : error?.message || t("Migration fehlgeschlagen.");
                const reloadRequired = transferRequestUncertain || error?.reload_required === true;
                if (reloadRequired) markReloadRequired(message);
                const targetStateMayHaveChanged = !reloadRequired && error?.write_committed === true;
                renderStateTransferError(message);
                if (error?.preview_stale || targetStateMayHaveChanged || reloadRequired) invalidateStateTransferPreview({ keepMessage: true });
                else updateStateTransferWriteControl();
                if (targetStateMayHaveChanged) {
                    let refreshWarning = "";
                    try {
                        if (await refreshAfterStateTransfer(worldPath) === false) {
                            throw new Error(t("Spieleransicht konnte nicht neu geladen werden."));
                        }
                    } catch (refreshError) {
                        refreshWarning = refreshError?.message
                            ? t("Der Zielzustand ist nach dem fehlgeschlagenen Migrations-Rollback unsicher und konnte nicht neu geladen werden: {error}", { error: refreshError.message })
                            : t("Der Zielzustand ist nach dem fehlgeschlagenen Migrations-Rollback unsicher und konnte nicht neu geladen werden. Lade die Spieler erneut.");
                    }
                    if (requestId !== stateTransferRequestId || getWorldPath() !== worldPath) return false;
                    // Reloading player data can re-render the tools panel. Keep
                    // the backend's rollback error visible afterwards.
                    renderStateTransferError(message);
                    if (refreshWarning) {
                        markReloadRequired(refreshWarning);
                        showToast(refreshWarning, "warning", 8000);
                    }
                }
                showToast(message, "error", 6000);
                if (error?.cleanup_warning) showToast(error.cleanup_warning, "warning", 8000);
                return false;
            } finally {
                setStateTransferBusy(false);
                if (loadingVisible) hideLoading();
            }
        }

        function wire() {
            copySourcePlayerSelect?.addEventListener?.("change", () => {
                cancelPendingReads();
                clearComparison();
            });
            compareButton?.addEventListener("click", compareSelectedPlayer);
            copyButton?.addEventListener("click", copyFromSelectedPlayer);
            stateTransferSourcePlayerSelect?.addEventListener("change", () => {
                renderStateTransferTargetOptions("");
                invalidateStateTransferPreview();
            });
            stateTransferTargetPlayerSelect?.addEventListener("change", () => invalidateStateTransferPreview());
            stateTransferPreviewButton?.addEventListener("click", previewStateTransfer);
            stateTransferApplyButton?.addEventListener("click", applyStateTransfer);
            stateTransferSwapButton?.addEventListener("click", swapStateTransferDirection);
            stateTransferDetailsOpenButton?.addEventListener("click", openStateTransferDetails);
            stateTransferDetailsCloseButton?.addEventListener("click", () => closeStateTransferDetails());
            stateTransferDetailsOverlay?.addEventListener("click", event => {
                if (event.target === event.currentTarget) closeStateTransferDetails();
            });
            stateTransferDetailsOverlay?.addEventListener("keydown", event => {
                if (event.key === "Escape") {
                    event.preventDefault?.();
                    closeStateTransferDetails();
                } else if (event.key === "Tab") {
                    event.preventDefault?.();
                    stateTransferDetailsCloseButton?.focus?.({ preventScroll: true });
                }
            });
        }

        return {
            applyStateTransfer,
            cancelPendingReads,
            clearComparison,
            compareSelectedPlayer,
            closeStateTransferDetails,
            copyFromSelectedPlayer,
            fetchSnapshot,
            invalidateStateTransferPreview,
            openStateTransferDetails,
            previewStateTransfer,
            renderComparison,
            renderOptions,
            snapshotSummary,
            swapStateTransferDirection,
            updateStateTransferWriteControl,
            wire,
        };
    }
    function collectPlayerToolsElements(doc = document) {
        return {
            playerToolsContent: doc.getElementById("playerToolsContent"),
            playerToolsEmpty: doc.getElementById("playerToolsEmpty"),
            playerToolsTarget: doc.getElementById("playerToolsTarget"),
            copySourcePlayerSelect: doc.getElementById("copySourcePlayerSelect"),
            copyInventoryArea: doc.getElementById("copyInventoryArea"),
            copyEnderArea: doc.getElementById("copyEnderArea"),
            copyStatsArea: doc.getElementById("copyStatsArea"),
            playerToolsPanel: doc.getElementById("playerToolsPanel"),
            compareButton: doc.getElementById("btnComparePlayer"),
            copyButton: doc.getElementById("btnCopyFromPlayer"),
            stateTransferSourcePlayerSelect: doc.getElementById("stateTransferSourcePlayerSelect"),
            stateTransferTargetPlayerSelect: doc.getElementById("stateTransferTargetPlayerSelect"),
            stateTransferPreview: doc.getElementById("stateTransferPreview"),
            stateTransferPreviewButton: doc.getElementById("btnPreviewStateTransfer"),
            stateTransferApplyButton: doc.getElementById("btnApplyStateTransfer"),
            stateTransferSwapButton: doc.getElementById("btnSwapStateTransfer"),
            stateTransferDetailsOpenButton: doc.getElementById("btnOpenStateTransferDetails"),
            stateTransferDetailsOverlay: doc.getElementById("stateTransferDetailsOverlay"),
            stateTransferDetailsBody: doc.getElementById("stateTransferDetailsBody"),
            stateTransferDetailsCloseButton: doc.getElementById("btnCloseStateTransferDetails"),
        };
    }

    function createInventoryPlayerToolsController({ doc = document, ...deps } = {}) {
        return createPlayerToolsController({
            ...deps,
            elements: collectPlayerToolsElements(doc),
        });
    }

    function requirePlayerLoadController() {
        const controller = window.MCBEPlayerLoadController;
        if (!controller) throw new Error("MCBEPlayerLoadController must be loaded before using player-load helpers.");
        return controller;
    }

    function collectPlayerLoadElements(...args) {
        return requirePlayerLoadController().collectPlayerLoadElements(...args);
    }

    function createInventoryPlayerLoadController(...args) {
        return requirePlayerLoadController().createInventoryPlayerLoadController(...args);
    }

    function createPlayerLoadController(...args) {
        return requirePlayerLoadController().createPlayerLoadController(...args);
    }

    window.MCBEPlayerTools = {
        editablePlayers,
        collectPlayerToolsElements,
        createInventoryPlayerToolsController,
        collectPlayerLoadElements,
        createInventoryPlayerLoadController,
        copyFromPlayerRequestModel,
        playerByKey,
        playerListStatusHtml,
        playerRowElement,
        playerRowHtml,
        playerRowModel,
        playerToolOptionModels,
        playerToolOptionsHtml,
        snapshotSummaryForComparison,
        stripUntransferableRootEquipment,
        createPlayerToolsController,
        createPlayerLoadController,
    };
}());
