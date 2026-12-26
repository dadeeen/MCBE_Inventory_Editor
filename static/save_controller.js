(function () {
    "use strict";

    const t = window.t || ((text, params) => String(text).replace(/\{(\w+)\}/g, (m, k) => (params && k in params ? String(params[k]) : m)));
    const SAVE_STATUS_KEY = "player-save";

    function createSaveController(deps) {
        const {
            applyCreatedTagState,
            buildChangeSummary,
            buildSavePayload,
            finalizePendingMounts = () => {},
            finalizePendingVillagers = () => {},
            confirmPresenceConflict,
            currentPlayerLabel,
            flashSaveButton,
            getCreateRequiresConfirmation,
            getCurrentPlayerKey,
            getCurrentWriteGate,
            getIsDirty,
            getPendingMounts = () => [],
            getPendingVillagers = () => [],
            getWorldPath,
            hideLoading,
            loadBackupsList,
            logStatus,
            markReloadRequired = () => {},
            markCleanState,
            normalizeOriginsToCurrentSavedState,
            openSaveReview,
            onSaveBusyChanged = () => {},
            onSaveRejected = () => {},
            payloadContainsUserChanges,
            postSavePayload,
            recordAction,
            renderWriteGate,
            setPrimarySaveDisabled,
            setReviewConfirmDisabled,
            showConfirmDialog,
            showLoading,
            showToast,
            updateCurrentPlayerRevision,
            updateWorldPresence,
            updateWriteControls,
            validateInventoryState,
            writeBlocked,
            guardWorldWriteAction = null,
        } = deps;

        function logSaveStatus(message, type = "") {
            logStatus(message, type, { key: SAVE_STATUS_KEY });
        }

        function currentWriteActionBlocked() {
            if (typeof guardWorldWriteAction === "function") {
                return guardWorldWriteAction() === true;
            }
            if (!writeBlocked()) return false;
            const currentWriteGate = getCurrentWriteGate();
            const reason = currentWriteGate.reason || t("Schreibaktion aktuell blockiert.");
            logSaveStatus(reason, "error");
            showToast(reason, "error", 5000);
            return true;
        }

        async function confirmMissingTagCreates(payload) {
            const createFlags = getCreateRequiresConfirmation();
            if (createFlags.inventory && Array.isArray(payload.inventory) && payload.inventory.length > 0) {
                const ok = await showConfirmDialog(
                    t("Dieser Spieler hat aktuell keinen Inventory-Tag. Wenn du Inventar-Slots speicherst, legt die App erstmals einen neuen Bedrock-Inventory-Tag an.") + " " +
                    t("Das ist absichtlich möglich, aber nicht automatisch.") + " " + t("Wirklich ein neues Inventar für diesen Spieler anlegen?")
                );
                if (!ok) {
                    logSaveStatus(t("Speichern abgebrochen: Inventory-Tag wurde nicht angelegt."), "warning");
                    return false;
                }
                payload.allow_create_inventory = true;
            }
            if (createFlags.enderChest && Array.isArray(payload.ender_chest) && payload.ender_chest.length > 0) {
                const ok = await showConfirmDialog(
                    t("Dieser Spieler hat aktuell keinen EnderChestInventory-Tag. Wenn du Enderchest-Slots speicherst, legt die App erstmals eine neue Bedrock-Enderchest-Liste an.") + " " +
                    t("Das ist absichtlich möglich, aber nicht automatisch.") + " " + t("Wirklich eine neue Enderchest-Liste für diesen Spieler anlegen?")
                );
                if (!ok) {
                    logSaveStatus(t("Speichern abgebrochen: EnderChestInventory-Tag wurde nicht angelegt."), "warning");
                    return false;
                }
                payload.allow_create_ender_chest = true;
            }
            if (createFlags.effects && Array.isArray(payload.effects) && payload.effects.length > 0) {
                const ok = await showConfirmDialog(
                    t("Dieser Spieler hat aktuell keinen ActiveEffects-Tag. Wenn du aktive Effekte speicherst, legt die App erstmals eine neue Bedrock-Effektliste an.") + " " +
                    t("Das ist absichtlich möglich, aber nicht automatisch.") + " " + t("Wirklich eine neue Effektliste anlegen?")
                );
                if (!ok) {
                    logSaveStatus(t("Speichern abgebrochen: ActiveEffects-Tag wurde nicht angelegt."), "warning");
                    return false;
                }
                payload.allow_create_effects = true;
            }
            if (createFlags.abilities && payload.abilities && Object.keys(payload.abilities).some(key => key !== "_opaque")) {
                const ok = await showConfirmDialog(
                    t("Dieser Spieler hat aktuell keinen abilities-Tag. Wenn du Fähigkeiten speicherst, legt die App erstmals einen neuen Bedrock-abilities-Compound an.") + " " +
                    t("Das ist absichtlich möglich, aber nicht automatisch.") + " " + t("Wirklich Fähigkeiten für diesen Spieler anlegen?")
                );
                if (!ok) {
                    logSaveStatus(t("Speichern abgebrochen: abilities-Tag wurde nicht angelegt."), "warning");
                    return false;
                }
                payload.allow_create_abilities = true;
            }
            return true;
        }

        async function confirmUnknownServerStatus(writeGate) {
            if (!writeGate?.requires_unknown_server_confirmation) return false;
            renderWriteGate(writeGate);
            hideLoading();
            const status = writeGate.server_status || {};
            const detailText = [
                writeGate.reason,
                status.message,
                status.server_host ? `Server: ${status.server_host}:${status.server_port || "?"}` : "",
            ].filter(Boolean).join("\n");
            const ok = await showConfirmDialog(
                t("Der Serverstatus konnte nicht sicher geprüft werden. Es wurde noch nichts geschrieben.") + "\n\n" +
                t("Bestätige nur, wenn du sicher bist, dass Minecraft bzw. der Bedrock-Server diese Welt nicht geöffnet hat.") + " " +
                t("Wenn der Server beim erneuten Prüfversuch online erkannt wird, blockiert die App den Schreibvorgang weiterhin."),
                {
                    okLabel: t("Ich bin sicher, der Server ist gestoppt"),
                    cancelLabel: t("Nicht speichern"),
                    detailLabel: t("Statusprüfung"),
                    detailText,
                }
            );
            if (!ok) {
                logSaveStatus(t("Speichern abgebrochen: Serverstatus wurde nicht bestätigt."), "warning");
                showToast(t("Speichern abgebrochen: Serverstatus nicht bestätigt."), "warning", 5000);
                return false;
            }
            logSaveStatus(t("Serverstatus unbekannt wurde bestätigt. Schreibprüfung wird erneut ausgeführt..."), "running");
            return true;
        }

        function finalizeCommittedMountResults(results, options) {
            try {
                const outcome = finalizePendingMounts(results, options);
                return outcome && typeof outcome === "object"
                    ? outcome
                    : { complete: true, reloadRequired: false };
            } catch (error) {
                // Der Server-Commit ist bereits bestätigt. Ein Fehler beim lokalen
                // Verarbeiten optionaler Mount-Details darf deshalb weder als Erfolg
                // erscheinen noch einen erneuten Save ermöglichen.
                console.error("finalizePendingMounts:", error);
                return { complete: false, reloadRequired: true, reason: "finalize_error" };
            }
        }

        function enterReloadRequiredState(message) {
            try {
                markReloadRequired(message);
            } catch (error) {
                // Der lokale Schreibschutz ist Nachbearbeitung eines bereits
                // bestätigten Commits. Auch ein Fehler darin darf die eigentliche
                // committed-response-Behandlung nicht unterbrechen.
                console.error("markReloadRequired:", error);
            }
        }

        async function performSaveCurrentPlayer({ skipReview = false } = {}) {
            if (!getWorldPath() || !getIsDirty()) return;
            if (currentWriteActionBlocked()) return;

            const saveWorldPath = getWorldPath();
            const savePlayerKey = getCurrentPlayerKey();
            const saveContextIsCurrent = () => getWorldPath() === saveWorldPath && getCurrentPlayerKey() === savePlayerKey;
            const payload = buildSavePayload();
            const hasPlayerChanges = payloadContainsUserChanges(payload);
            const pendingMounts = getPendingMounts();
            const pendingVillagers = getPendingVillagers();
            payload.villager_previews = pendingVillagers.map(entry => entry.token);
            const hasForeignPendingMount = pendingMounts.some(mount => (
                (mount?.worldPath && mount.worldPath !== saveWorldPath)
                || (mount?.playerKey && mount.playerKey !== savePlayerKey)
            ));
            if (hasForeignPendingMount) {
                const message = t("Vorgemerkte Mounts gehören zu einer anderen Welt oder einem anderen Spieler. Speichern wurde zum Schutz der Weltdaten blockiert; Welt neu laden.");
                enterReloadRequiredState(message);
                logSaveStatus(message, "error");
                showToast(message, "error", 8000);
                updateWriteControls();
                return;
            }
            if (!hasPlayerChanges && pendingMounts.length === 0 && pendingVillagers.length === 0) {
                markCleanState();
                logSaveStatus(t("Keine speicherbaren Änderungen erkannt. Es wurde kein Backup erstellt und nichts geschrieben."), "warning");
                showToast(t("Keine speicherbaren Änderungen erkannt."), "warning", 3000);
                return;
            }
            if (hasPlayerChanges) {
                const confirmedCreates = await confirmMissingTagCreates(payload);
                if (!confirmedCreates) return;
                if (!saveContextIsCurrent()) return;
            }

            const summary = buildChangeSummary({ limit: 14, includeSections: true });
            const validation = validateInventoryState({ limit: 14 });
            if (!skipReview) {
                const confirmed = await openSaveReview(summary, validation);
                if (!confirmed) return;
                if (!saveContextIsCurrent()) return;
            } else if (validation.errors > 0) {
                logSaveStatus(t("Speichern wegen Validierungsfehlern blockiert."), "error");
                showToast(t("Speichern wegen Validierungsfehlern blockiert."), "error", 5000);
                return;
            }

            // Dialoge und Vorschauen sind asynchrone Grenzen. Der aktuelle
            // Write-Gate-Zustand muss unmittelbar vor dem Request erneut gelten.
            if (currentWriteActionBlocked()) return;

            setPrimarySaveDisabled(true);
            setReviewConfirmDisabled(true);
            const wasDirty = getIsDirty();
            // Sobald der Server einen (Teil-)Commit bestätigt, darf die UI nicht mehr in
            // einen wiederholbaren Zustand zurückfallen – auch nicht, wenn die Verarbeitung
            // optionaler Mount-Details anschließend fehlschlägt.
            let writeCommitted = false;
            let lastSaveResponse = null;
            const shownCleanupWarnings = new Set();
            const cleanupWarningText = () => Array.from(shownCleanupWarnings).join(" ");
            const logSaveOutcome = (message, type = "") => {
                const cleanupWarning = cleanupWarningText();
                const finalMessage = cleanupWarning
                    ? `${message} ${t("Hinweis: {warning}", { warning: cleanupWarning })}`
                    : message;
                const finalType = cleanupWarning && type === "success" ? "warning" : type;
                logSaveStatus(finalMessage, finalType);
            };
            const reportChangedSaveContext = data => {
                let message = "";
                let type = "warning";
                if (data?.success === true && data.no_op === true && !(Array.isArray(data.mounts) && data.mounts.length)) {
                    message = t("Für den vorherigen Spieler wurde nichts geschrieben, da keine Änderungen vorlagen. Die aktuelle Ansicht wurde nicht verändert.");
                } else if (data?.success || data?.write_committed === true) {
                    message = data.validation_failed === true
                        ? t("Vorheriger Spieler wurde geschrieben, aber die Nachvalidierung ist fehlgeschlagen. Nicht erneut speichern; Backup prüfen.")
                        : t("Vorheriger Spieler wurde gespeichert; aktuelle Ansicht wurde nicht überschrieben.");
                    type = data.validation_failed === true ? "error" : "warning";
                } else if (data?.response_unreadable || data?.write_outcome_unknown === true) {
                    message = t("Der Speicherausgang für den vorherigen Spieler ist unklar. Vor weiteren Änderungen die betroffene Welt neu laden und das Backup prüfen. Die aktuelle Ansicht wurde nicht verändert.");
                    type = "error";
                } else if (data?.error) {
                    message = t("Speicherversuch für den vorherigen Spieler fehlgeschlagen: {error}. Die aktuelle Ansicht wurde nicht verändert.", {
                        error: data.error,
                    });
                    type = "error";
                } else {
                    message = t("Speichern abgebrochen: Welt oder Spieler wurde während des Vorgangs gewechselt.");
                }
                logSaveOutcome(message, type);
                showToast(message, type, 6500);
            };
            const surfaceCleanupWarning = data => {
                const warning = String(data?.cleanup_warning || "").trim();
                if (!warning || shownCleanupWarnings.has(warning)) return;
                shownCleanupWarnings.add(warning);
                showToast(warning, "warning", 8000);
            };
            const postCheckedSavePayload = async () => {
                // A retry has its own outcome; an earlier rejection says nothing
                // about whether this new request committed before a connection loss.
                lastSaveResponse = null;
                const data = await postSavePayload(payload, pendingMounts);
                // An unreadable response cannot establish whether the write committed.
                // Use the same recovery path as a connection failure, including retries
                // after server-status or presence confirmation.
                if (data?.response_unreadable || typeof data?.success !== "boolean") {
                    throw new Error(data?.error || t("Unbekannter Fehler"));
                }
                lastSaveResponse = data;
                // Do not retry a batch whose storage outcome is unknown, even
                // when the response also contains a confirmation request.
                if (data.write_outcome_unknown === true) {
                    throw new Error(data.error || t("Ob die Änderungen bereits geschrieben wurden, ist unbekannt. Nicht erneut speichern; Welt neu laden und Backup prüfen."));
                }
                if (data.reload_required === true && !data.success && data.write_committed !== true) {
                    throw new Error(data.error || t("Die Spieleransicht muss vor weiteren Schreibaktionen neu geladen werden."));
                }
                // Record the storage result before warning/render callbacks.
                // Those callbacks can fail, but cannot make a known commit
                // retryable again.
                const responseHasMounts = Array.isArray(data.mounts) && data.mounts.length > 0;
                if (data.write_committed === true || (data.success && (data.no_op !== true || responseHasMounts))) {
                    writeCommitted = true;
                }
                return data;
            };

            showLoading(t("Speichern läuft: Backup erstellen, Änderung schreiben, Datenbankverbindung schließen..."));
            logSaveStatus(t("Backup wird erstellt, Änderung gespeichert und DB-Verbindung geschlossen..."), "running");
            try {
                if (pendingMounts.length) {
                    showLoading(pendingMounts.length === 1
                        ? t("1 vorgemerkte Mount-Erzeugung wird gespeichert und validiert...")
                        : t("{count} vorgemerkte Mount-Erzeugungen werden gemeinsam gespeichert und validiert...", { count: pendingMounts.length }));
                }
                let data = await postCheckedSavePayload();
                surfaceCleanupWarning(data);
                if (!saveContextIsCurrent()) {
                    reportChangedSaveContext(data);
                    return;
                }
                if (!data.success && data.write_committed !== true && data.reload_required !== true
                    && data.write_gate?.requires_unknown_server_confirmation && payload.confirm_unknown_server_status !== true) {
                    const proceed = await confirmUnknownServerStatus(data.write_gate);
                    if (!proceed) {
                        logSaveOutcome(t("Speichern abgebrochen: Serverstatus wurde nicht bestätigt."), "warning");
                        if (wasDirty) setPrimarySaveDisabled(false);
                        return;
                    }
                    if (!saveContextIsCurrent()) {
                        reportChangedSaveContext();
                        return;
                    }
                    if (currentWriteActionBlocked()) return;
                    payload.confirm_unknown_server_status = true;
                    showLoading(t("Serverstatus bestätigt: Schreibprüfung wird erneut ausgeführt..."));
                    data = await postCheckedSavePayload();
                    surfaceCleanupWarning(data);
                    if (!saveContextIsCurrent()) {
                        reportChangedSaveContext(data);
                        return;
                    }
                }
                if (!data.success && data.write_committed !== true && data.reload_required !== true && data.presence_conflict) {
                    hideLoading();
                    const proceed = await confirmPresenceConflict(data);
                    if (!proceed) {
                        logSaveOutcome(t("Speichern wegen Bearbeitungskonflikt abgebrochen."), "warning");
                        if (wasDirty) setPrimarySaveDisabled(false);
                        return;
                    }
                    if (!saveContextIsCurrent()) {
                        reportChangedSaveContext();
                        return;
                    }
                    if (currentWriteActionBlocked()) return;
                    showLoading(t("Speichere trotz bestätigtem Bearbeitungskonflikt..."));
                    payload.confirm_presence_conflict = true;
                    data = await postCheckedSavePayload();
                    surfaceCleanupWarning(data);
                    if (!saveContextIsCurrent()) {
                        reportChangedSaveContext(data);
                        return;
                    }
                }

                if (data.write_gate) {
                    renderWriteGate(data.write_gate);
                }
                if (pendingVillagers.length && (data.success || data.write_committed === true)) finalizePendingVillagers(data);
                const mountResults = Array.isArray(data.mounts) ? data.mounts : [];
                const committedWriteFailure = data.success === false && data.write_committed === true;
                if (committedWriteFailure) {
                    writeCommitted = true;
                    if (pendingMounts.length) {
                        finalizeCommittedMountResults(mountResults, { validationFailed: true });
                    }
                    updateCurrentPlayerRevision(data.player_revision);
                    if (hasPlayerChanges) {
                        applyCreatedTagState(payload, data.saved_player);
                        normalizeOriginsToCurrentSavedState(data.item_source_digests, data.saved_items);
                    }
                    markCleanState();
                    await updateWorldPresence();
                    if (!saveContextIsCurrent()) {
                        reportChangedSaveContext(data);
                        return;
                    }
                    loadBackupsList();
                    const message = data.error || t("Die Änderungen wurden geschrieben, aber die Nachprüfung ist fehlgeschlagen. Nicht erneut speichern; Backup prüfen.");
                    enterReloadRequiredState(message);
                    logSaveOutcome(message, "error");
                    showToast(message, "error", 8000);
                    recordAction(t("Geschrieben, Nachvalidierung fehlgeschlagen. Backup: {backup}", { backup: data.backup_file || t("erstellt") }), "error");
                } else if (data.success) {
                    const noWritePerformed = data.no_op === true && mountResults.length === 0;
                    writeCommitted = !noWritePerformed;
                    const mountFinalization = pendingMounts.length
                        ? finalizeCommittedMountResults(mountResults)
                        : { complete: true, reloadRequired: false };
                    showLoading(t("Speichern abschließen: Antwort prüfen und UI aktualisieren..."));
                    updateCurrentPlayerRevision(data.player_revision);
                    if (mountFinalization.reloadRequired === true || data.reload_required === true) {
                        if (hasPlayerChanges) {
                            applyCreatedTagState(payload, data.saved_player);
                            normalizeOriginsToCurrentSavedState(data.item_source_digests, data.saved_items);
                        }
                        markCleanState();
                        await updateWorldPresence();
                        if (!saveContextIsCurrent()) {
                            reportChangedSaveContext(data);
                            return;
                        }
                        loadBackupsList();
                        const message = data.reload_required === true
                            ? data.error || t("Die Spieleransicht muss vor weiteren Schreibaktionen neu geladen werden.")
                            : mountFinalization.reason === "count_mismatch"
                            ? t("Änderungen wurden geschrieben, aber die Mount-Antwort des Servers ist unvollständig. Nicht erneut speichern; Welt neu laden und Backup prüfen.")
                            : t("Änderungen wurden geschrieben, aber die Mount-Nachbearbeitung ist fehlgeschlagen. Nicht erneut speichern; Welt neu laden und Backup prüfen.");
                        enterReloadRequiredState(message);
                        logSaveOutcome(message, "error");
                        showToast(message, "error", 8000);
                        recordAction(t("Geschrieben, Neuladen erforderlich. Backup: {backup}", { backup: data.backup_file || t("erstellt") }), "error");
                    } else if (noWritePerformed) {
                        if (hasPlayerChanges) {
                            // The save response is authoritative even when bytes match.
                            // Refresh provenance before marking the UI clean.
                            normalizeOriginsToCurrentSavedState(data.item_source_digests, data.saved_items);
                        }
                        markCleanState();
                        await updateWorldPresence();
                        if (!saveContextIsCurrent()) {
                            reportChangedSaveContext(data);
                            return;
                        }
                        const message = data.message || t("Keine Änderungen erkannt. Es wurde nichts geschrieben.");
                        logSaveOutcome(message, "warning");
                        showToast(t("Keine speicherbaren Änderungen erkannt."), "warning", 3000);
                        recordAction(t("Speichern übersprungen: keine Änderung"), "save");
                    } else {
                        if (hasPlayerChanges) {
                            applyCreatedTagState(payload, data.saved_player);
                            normalizeOriginsToCurrentSavedState(data.item_source_digests, data.saved_items);
                        }
                        markCleanState();
                        await updateWorldPresence();
                        if (!saveContextIsCurrent()) {
                            reportChangedSaveContext(data);
                            return;
                        }
                        const mountText = mountResults.length ? ` · ${mountResults.length === 1 ? t("1 Mount erzeugt") : t("{count} Mounts erzeugt", { count: mountResults.length })}` : "";
                        logSaveOutcome(t("Änderungen gespeichert{mounts}. Backup: {backup}", { mounts: mountText, backup: data.backup_file || mountResults[0]?.backup_file || t("erstellt") }), "success");
                        loadBackupsList();
                        showToast(t("Änderungen gespeichert{mounts}. Sicherung: {backup}", { mounts: mountText, backup: data.backup_file || mountResults[0]?.backup_file || t("erstellt") }), "success", 4500);
                        recordAction(t("Gespeichert. Backup: {backup}", { backup: data.backup_file || t("erstellt") }), "save");
                        flashSaveButton();
                        return true;
                    }
                } else {
                    onSaveRejected(data);
                    if (data.write_gate) {
                        renderWriteGate(data.write_gate);
                    }
                    // The backend message already says what failed.
                    const message = window.MCBEApiClient.errorMessageInContext(
                        data,
                        reason => t("Fehler beim Speichern: {error}", { error: reason }),
                    );
                    logSaveOutcome(message, "error");
                    showToast(message, "error", 5000);
                    if (wasDirty) setPrimarySaveDisabled(false);
                }
            } catch (e) {
                console.error("saveCurrentPlayer:", e);
                if (!saveContextIsCurrent()) {
                    reportChangedSaveContext(lastSaveResponse || { write_committed: writeCommitted, response_unreadable: !writeCommitted });
                    return;
                }
                if (writeCommitted) {
                    // Der Schreibvorgang ist bestätigt. Der Fehler betrifft nur die
                    // Nachbearbeitung; ein erneutes Speichern würde denselben Batch
                    // doppelt schreiben. Button gesperrt lassen, Neuladen empfehlen.
                    const message = t("Änderungen wurden geschrieben, aber die Nachbearbeitung ist fehlgeschlagen. Nicht erneut speichern; Welt neu laden und Backup prüfen.");
                    enterReloadRequiredState(message);
                    logSaveOutcome(message, "error");
                    showToast(message, "error", 8000);
                } else if (lastSaveResponse?.write_outcome_unknown === true || lastSaveResponse?.reload_required === true) {
                    const message = e.message;
                    enterReloadRequiredState(message);
                    logSaveOutcome(message, "error");
                    showToast(message, "error", 8000);
                    loadBackupsList();
                } else if (pendingMounts.length || pendingVillagers.length) {
                    // Bei einem Transport-/Parsingfehler kann der atomare Workspace-
                    // Batch bereits committed worden sein, obwohl keine auswertbare
                    // Antwort angekommen ist. Ein erneuter Save könnte die Mounts mit
                    // neuen Actor-IDs doppelt erzeugen; deshalb bleibt Schreiben bis
                    // zum Neuladen gesperrt.
                    const message = t("Die Verbindung wurde während der gemeinsamen Speicherung unterbrochen. Ob der Batch bereits geschrieben wurde, ist unbekannt. Nicht erneut speichern; Welt neu laden und Backup prüfen.");
                    enterReloadRequiredState(message);
                    logSaveOutcome(message, "error");
                    showToast(message, "error", 8000);
                } else {
                    const message = e?.message || t("Verbindungsfehler beim Speichern.");
                    logSaveOutcome(t("Fehler beim Speichern: {error}", { error: message }), "error");
                    showToast(t("Fehler beim Speichern: {error}", { error: message }), "error", 5000);
                    if (wasDirty) setPrimarySaveDisabled(false);
                }
            } finally {
                setReviewConfirmDisabled(false);
                hideLoading();
                updateWriteControls();
            }
        }

        let activeSavePromise = null;

        function saveCurrentPlayer(options = {}) {
            if (activeSavePromise) return activeSavePromise;
            const attempt = performSaveCurrentPlayer(options);
            const trackedAttempt = attempt.finally(() => {
                if (activeSavePromise === trackedAttempt) activeSavePromise = null;
                onSaveBusyChanged(false);
            });
            activeSavePromise = trackedAttempt;
            // Covers confirmation/review dialogs as well as the request. A
            // visual loading overlay alone does not stop keyboard mutations.
            onSaveBusyChanged(true);
            return trackedAttempt;
        }

        return {
            confirmMissingTagCreates,
            confirmUnknownServerStatus,
            isSaving: () => activeSavePromise !== null,
            saveCurrentPlayer,
        };
    }


    function createdTagStatePatch(payload = {}, { currentPlayer, listedPlayer, protectedNbt, savedPlayer } = {}) {
        const patch = {};
        const summary = {};
        if (savedPlayer && payload.stats?.pos) {
            // Pos can round to a different block when serialized as TAG_Float.
            summary.position = savedPlayer.position;
            summary.dimension = savedPlayer.dimension;
        }
        if (payload.allow_create_inventory && savedPlayer?.has_inventory !== false) {
            patch.inventoryCreateRequiresConfirmation = false;
            summary.has_inventory_tag = summary.has_inventory = true;
            summary.inventory_create_requires_confirmation = false;
            if (protectedNbt) protectedNbt.has_inventory_tag = true;
        }
        if (payload.allow_create_ender_chest && savedPlayer?.has_ender_chest !== false) {
            patch.enderChestCreateRequiresConfirmation = false;
            patch.hasEnderChest = true;
            summary.has_ender_chest_tag = summary.has_ender_chest = true;
            if (protectedNbt) protectedNbt.has_ender_chest_tag = true;
        }
        if ((summary.has_inventory || summary.has_ender_chest) && currentPlayer?.reason_code === "missing_inventory_safe_shape") {
            summary.reason_code = "ok";
            summary.reason = "";
        }
        if (currentPlayer) Object.assign(currentPlayer, summary);
        if (listedPlayer) Object.assign(listedPlayer, summary);
        if (payload.allow_create_effects) {
            patch.effectsCreateRequiresConfirmation = false;
            if (protectedNbt) protectedNbt.has_active_effects_tag = true;
        }
        if (payload.allow_create_abilities) {
            patch.abilitiesCreateRequiresConfirmation = false;
            if (protectedNbt) protectedNbt.has_abilities_tag = true;
        }
        return patch;
    }


    function createSaveAppController(deps = {}) {
        const {
            logic = {},
            payload = {},
            controller = {},
        } = deps;
        let saveLogic = null;
        let savePayloadLogic = null;
        let saveController = null;

        function getSaveLogic() {
            if (!saveLogic) {
                saveLogic = window.MCBESaveLogic.createSaveLogic(logic);
            }
            return saveLogic;
        }

        function getSavePayloadLogic() {
            if (!savePayloadLogic) {
                savePayloadLogic = window.MCBESavePayloadLogic.createSavePayloadLogic(payload);
            }
            return savePayloadLogic;
        }

        function getSaveController() {
            if (!saveController) {
                saveController = createSaveController({
                    ...controller,
                    buildSavePayload: () => getSavePayloadLogic().buildSavePayload(),
                });
            }
            return saveController;
        }

        return {
            buildChangedStatsPayload: () => getSavePayloadLogic().buildChangedStatsPayload(),
            buildChangeSummary: options => getSaveLogic().buildChangeSummary(options),
            buildChangeSummaryText: (summary, validation) => getSaveLogic().buildChangeSummaryText(summary, validation),
            changeKindLabel: kind => getSaveLogic().changeKindLabel(kind),
            collectEditorDecisionDetails: (summary, validation) => getSaveLogic().collectEditorDecisionDetails(summary, validation),
            decisionLogText: (summary, validation) => getSaveLogic().decisionLogText(summary, validation),
            isSaving: () => saveController?.isSaving() || false,
            saveCurrentPlayer: options => getSaveController().saveCurrentPlayer(options),
            shouldSyncAbilitiesFromUIForSave: () => getSavePayloadLogic().shouldSyncAbilitiesFromUIForSave(),
            validateInventoryState: options => getSaveLogic().validateInventoryState(options),
        };
    }

    function createConfiguredSaveAppController(deps = {}) {
        const {
            api = {},
            constants = {},
            helpers = {},
            itemCatalog = {},
            state = {},
            ui = {},
        } = deps;
        const {
            fetchFn = fetch,
            parseJsonResponse = async res => res.json(),
            withCsrf = () => ({}),
        } = api;
        const {
            maxBedrockStackCount = 127,
        } = constants;
        const {
            assignAppState = () => {},
            beginServerStatusRequest = () => null,
            buildChangeSummary = () => ({}),
            collectAbilitiesFromUI = () => ({}),
            finalizePendingMounts = () => {},
            finalizePendingVillagers = () => {},
            afterSaveSettled = () => {},
            onSaveRejected = () => {},
            confirmPresenceConflict = async () => false,
            currentPlayerLabel = () => t("Spieler"),
            hideLoading = () => {},
            itemDisplayName = item => item?.Name || item?.id || "Item",
            itemIsVisiblePresent = () => false,
            itemRequiresOriginalNbt = () => false,
            loadBackupsList = () => {},
            logStatus = () => {},
            markReloadRequired = () => {},
            markCleanState = () => {},
            normalizeOriginsToCurrentSavedState = () => {},
            openSaveReview = async () => false,
            recordAction = () => {},
            removeProtectedStatsFromPayload = payload => payload,
            renderPlayersList = () => {},
            renderServerStatus = () => {},
            sectionChanged = () => false,
            showConfirmDialog = async () => false,
            showLoading = () => {},
            showToast = () => {},
            slotDisplayName = () => "Slot",
            syncEffectsFromUI = () => [],
            takeSnapshot = () => ({}),
            updateWorldPresence = async () => {},
            updateUndoButtons = () => {},
            updateWriteControls = () => {},
            validateInventoryState = () => ({ errors: 0 }),
            writeBlocked = () => false,
            guardWorldWriteAction = null,
        } = helpers;
        const {
            saveButton = null,
            saveReviewConfirmButton = null,
            editorContainer = null,
            flashDurationMs = 1500,
            getWorldLabel = () => t("Geladene Welt"),
        } = ui;

        let saveAppController = null;
        const saveStatusRequestOrders = new WeakMap();
        const getCreateRequiresConfirmation = () => ({
            inventory: state.getInventoryCreateRequiresConfirmation?.() || false,
            enderChest: state.getEnderChestCreateRequiresConfirmation?.() || false,
            effects: state.getEffectsCreateRequiresConfirmation?.() || false,
            abilities: state.getAbilitiesCreateRequiresConfirmation?.() || false,
        });
        const getCleanSnapshot = () => state.getCleanSnapshot?.() || null;

        function flashSaveButton() {
            if (!saveButton) return;
            saveButton.classList.add("save-flash");
            setTimeout(() => saveButton.classList.remove("save-flash"), flashDurationMs);
        }

        async function postSavePayload(payload, pendingMountsOverride = null) {
            const statusRequestOrder = beginServerStatusRequest();
            const pendingMounts = Array.isArray(pendingMountsOverride)
                ? pendingMountsOverride
                : (state.getPendingMounts?.() || []);
            const requestPayload = { ...payload };
            if (pendingMounts.length) {
                requestPayload.mounts = pendingMounts.map(mount => ({
                    mount_type: mount.mountType,
                    create_mode: mount.createMode,
                    placement_radius: mount.placementRadius,
                    preferred_offset: mount.preferredOffset,
                    preview_player_revision: mount.previewPlayerRevision,
                    preview_position: mount.selectedPosition,
                    horse_profile: mount.horseProfile,
                    mount_stats: mount.mountStats,
                    tamed: mount.tamed === true,
                    allow_unchecked_placement: mount.allowUncheckedPlacement === true,
                }));
            }
            const res = await fetchFn(pendingMounts.length || payload.villager_previews?.length ? "/api/workspace/save" : "/api/player/save", {
                method: "POST",
                headers: withCsrf(),
                body: JSON.stringify(requestPayload),
            });
            const data = await parseJsonResponse(res);
            if (data?.write_gate && typeof data.write_gate === "object") {
                saveStatusRequestOrders.set(data.write_gate, statusRequestOrder);
            }
            return data;
        }

        saveAppController = createSaveAppController({
            logic: {
                buildChangedStatsPayload: () => saveAppController.buildChangedStatsPayload(),
                currentPlayerLabel,
                getCleanSnapshot,
                getCreateRequiresConfirmation,
                getCurrentPlayerKey: () => state.getCurrentPlayerKey?.() || "",
                getCurrentWriteGate: () => state.getCurrentWriteGate?.(),
                getEnchantmentsDb: () => state.getEnchantmentsDb?.() || {},
                getEffectsDb: () => state.getEffectsDb?.() || {},
                getEnderChestInventory: () => state.getEnderChestInventory?.() || {},
                getHasEnderChest: () => state.getHasEnderChest?.() || false,
                getHiddenUnknownSlots: () => state.getHiddenUnknownSlots?.() || {},
                getInventory: () => state.getInventory?.() || {},
                getPendingMounts: () => state.getPendingMounts?.() || [],
                getPendingVillagers: () => state.getPendingVillagers?.() || [],
                getHasEditablePlayer: () => Boolean(state.getCurrentPlayerKey?.()),
                getPlayerAbilities: () => state.getPlayerAbilities?.() || {},
                getPlayerEffects: () => state.getPlayerEffects?.() || [],
                getProtectedKnownSlots: () => state.getProtectedKnownSlots?.() || {},
                getProtectedNbt: () => state.getProtectedNbt?.() || {},
                getWorldLabel,
                itemCatalog,
                getMaxDamage: itemCatalog.getMaxDamage,
                getMaxStack: itemCatalog.getMaxStack,
                hasVerifiedStackLimit: itemCatalog.hasVerifiedStackLimit,
                hasMeaningfulObjectKeys: window.MCBESavePayloadLogic.hasMeaningfulObjectKeys,
                itemDisplayName,
                itemIsVisiblePresent,
                isKnownItemId: itemCatalog.isKnownItemId,
                isValidItemId: itemCatalog.isValidItemId,
                maxBedrockStackCount,
                sectionChanged,
                slotDisplayName,
                takeSnapshot,
                writeBlocked,
            },
            payload: {
                collectAbilitiesFromUI,
                getAbilitiesTouched: () => state.getAbilitiesTouched?.() || false,
                getCleanSnapshot,
                getCurrentPlayerKey: () => state.getCurrentPlayerKey?.() || "",
                getCurrentPlayerRevision: () => state.getCurrentPlayerRevision?.() || "",
                getEnderChestInventory: () => state.getEnderChestInventory?.() || {},
                getEffectsTouched: () => state.getEffectsTouched?.() || false,
                getInventory: () => state.getInventory?.() || {},
                getPlayerAbilities: () => state.getPlayerAbilities?.() || {},
                getPlayerEffects: () => state.getPlayerEffects?.() || [],
                getPlayerStats: () => state.getPlayerStats?.() || {},
                getProtectedNbt: () => state.getProtectedNbt?.() || {},
                getServerGuardEpoch: () => state.getCurrentPlayerServerGuardEpoch?.() || 0,
                getServerGuardToken: () => state.getCurrentPlayerServerGuardToken?.() || "",
                getWorldPath: () => state.getWorldPath?.() || "",
                getWorldPresenceSessionId: () => state.getWorldPresenceSessionId?.() || "",
                itemIsVisiblePresent,
                itemRequiresOriginalNbt,
                removeProtectedStatsFromPayload,
                sectionChanged,
                setPlayerAbilities: value => state.setPlayerAbilities?.(value),
                syncEffectsFromUI,
            },
            controller: {
                applyCreatedTagState: (payload, savedPlayer) => {
                    const currentPlayer = state.getCurrentPlayer?.();
                    const listedPlayer = state.getPlayers?.().find(player => player.player_key === currentPlayer?.player_key);
                    assignAppState(createdTagStatePatch(payload, {
                        currentPlayer, listedPlayer, savedPlayer, protectedNbt: state.getProtectedNbt?.(),
                    }));
                    if (listedPlayer && (payload.stats?.pos || payload.allow_create_inventory || payload.allow_create_ender_chest)) {
                        renderPlayersList();
                    }
                },
                buildChangeSummary,
                finalizePendingMounts,
                finalizePendingVillagers,
                confirmPresenceConflict,
                currentPlayerLabel,
                flashSaveButton,
                getCreateRequiresConfirmation,
                getCurrentPlayerKey: () => state.getCurrentPlayerKey?.() || "",
                getCurrentWriteGate: () => state.getCurrentWriteGate?.(),
                getIsDirty: () => state.getIsDirty?.() || false,
                getPendingMounts: () => state.getPendingMounts?.() || [],
                getPendingVillagers: () => state.getPendingVillagers?.() || [],
                getHasEditablePlayer: () => Boolean(state.getCurrentPlayerKey?.()),
                getWorldPath: () => state.getWorldPath?.() || "",
                hideLoading,
                loadBackupsList,
                logStatus,
                markReloadRequired,
                markCleanState,
                normalizeOriginsToCurrentSavedState,
                openSaveReview,
                onSaveRejected,
                onSaveBusyChanged: busy => {
                    if (editorContainer) editorContainer.inert = busy;
                    updateWriteControls();
                    updateUndoButtons();
                    if (!busy) afterSaveSettled();
                },
                payloadContainsUserChanges: window.MCBESavePayloadLogic.payloadContainsUserChanges,
                postSavePayload,
                recordAction,
                renderWriteGate: writeGate => renderServerStatus(
                    { server_status: writeGate.server_status, write_gate: writeGate },
                    {
                        requestOrder: saveStatusRequestOrders.get(writeGate) ?? null,
                        authoritativeBlock: true,
                    },
                ),
                setPrimarySaveDisabled: disabled => { if (saveButton) saveButton.disabled = disabled; },
                setReviewConfirmDisabled: disabled => { if (saveReviewConfirmButton) saveReviewConfirmButton.disabled = disabled; },
                showConfirmDialog,
                showLoading,
                showToast,
                updateCurrentPlayerRevision: playerRevision => state.setCurrentPlayerRevision?.(playerRevision || state.getCurrentPlayerRevision?.() || ""),
                updateWorldPresence,
                updateWriteControls,
                validateInventoryState,
                writeBlocked,
                guardWorldWriteAction,
            },
        });

        return saveAppController;
    }


    window.MCBESaveController = {
        createConfiguredSaveAppController,
        createSaveAppController,
        createSaveController,
        createdTagStatePatch,
    };
}());
