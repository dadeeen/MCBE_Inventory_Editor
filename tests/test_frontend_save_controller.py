import textwrap
from pathlib import Path

from tests.node_runner import run_node


ROOT = Path(__file__).resolve().parents[1]


def test_new_inventory_updates_both_player_views_only_when_created() -> None:
    run_node(r"""
        const assert = require("node:assert/strict");
        global.window = {};
        require("./static/save_controller.js");
        require("./static/player_view_models.js");
        const listedPlayer = {
            editable: true, has_inventory: false, has_inventory_tag: false,
            inventory_create_requires_confirmation: true, reason_code: "missing_inventory_safe_shape",
        };
        const currentPlayer = {...listedPlayer};
        const protectedNbt = {has_inventory_tag: false};
        for (const created of [false, true]) {
            window.MCBESaveController.createdTagStatePatch({allow_create_inventory: true}, {
                listedPlayer, currentPlayer, protectedNbt, savedPlayer: {has_inventory: created},
            });
            for (const player of [currentPlayer, listedPlayer]) {
                assert.equal(player.has_inventory_tag, created);
                assert.equal(player.has_inventory, created);
                assert.equal(player.reason_code, created ? "ok" : "missing_inventory_safe_shape");
                assert.equal(window.MCBEPlayerViewModels.playerRowModel(player).standardAccess, created);
            }
            assert.equal(protectedNbt.has_inventory_tag, created);
        }
    """)


def test_unreadable_mount_save_response_blocks_retries_including_confirmation_requests() -> None:
    run_node(r"""
        const fs = require('fs');
        const vm = require('vm');
        const assert = require('node:assert/strict');
        const context = {window: {}, console};
        for (const name of ['api_client', 'save_controller']) {
            vm.runInNewContext(fs.readFileSync(`static/${name}.js`, 'utf8'), context);
        }
        const api = context.window.MCBEApiClient.createApiClient();
        async function check(bodyMode, confirmation, status = 200) {
            let posts = 0, reloadRequired = false, disabled = false, cleaned = false, finalized = 0, revision = "";
            const pendingMounts = [{mountType: 'minecraft:horse', worldPath: 'world', playerKey: 'target'}];
            const noop = () => {};
            const controller = context.window.MCBESaveController.createSaveController({
                getWorldPath: () => 'world', getCurrentPlayerKey: () => 'target',
                getIsDirty: () => true, getPendingMounts: () => pendingMounts,
                writeBlocked: () => reloadRequired, getCurrentWriteGate: () => ({}),
                buildSavePayload: () => ({stats: {}, base_revision: 'same-player-revision'}),
                payloadContainsUserChanges: () => false, buildChangeSummary: () => ({}),
                validateInventoryState: () => ({errors: 0}),
                finalizePendingMounts: () => { finalized += 1; return {complete: true}; },
                markCleanState: () => { cleaned = true; },
                updateCurrentPlayerRevision: value => { revision = value; },
                updateWorldPresence: async () => {}, loadBackupsList: noop,
                recordAction: noop, flashSaveButton: noop,
                setPrimarySaveDisabled: value => { disabled = value; },
                setReviewConfirmDisabled: noop, showLoading: noop, hideLoading: noop,
                logStatus: noop, showToast: noop, updateWriteControls: noop,
                renderWriteGate: noop, showConfirmDialog: async () => true,
                confirmPresenceConflict: async () => true,
                markReloadRequired: () => { reloadRequired = true; },
                postSavePayload: async () => {
                    posts += 1;
                    return api.parseJsonResponse({ok: status === 200, status,
                        headers: {get: () => 'application/json'},
                        text: async () => {
                            if (posts === 1 && confirmation === 'server') {
                                return JSON.stringify({success: false, write_gate: {requires_unknown_server_confirmation: true}});
                            }
                            if (posts === 1 && confirmation === 'presence') {
                                return JSON.stringify({success: false, presence_conflict: true});
                            }
                            if (bodyMode === 'read-error') throw new Error('response body interrupted');
                            return bodyMode;
                        },
                    });
                },
            });
            await controller.saveCurrentPlayer({skipReview: true});
            const confirmedRejection = bodyMode === '{"success":false,"error":"Backup failed"}';
            assert.equal(reloadRequired, !confirmedRejection, `${bodyMode}/${confirmation}/${status}`);
            assert.equal(disabled, !confirmedRejection);
            assert.equal(pendingMounts.length, 1);
            assert.equal(cleaned, false);
            assert.equal(finalized, 0);
            assert.equal(revision, "");
            await controller.saveCurrentPlayer({skipReview: true});
            assert.equal(posts, confirmedRejection ? 2 : (confirmation ? 2 : 1));
        }
        (async () => {
            for (const status of [200, 500]) {
                const unreadableBodies = [
                    'read-error', '{"success":true,"mounts":[', '', '<html>Error</html>', '{}', '[]', 'null',
                    '{"success":"true"}', '{"success":"false"}', '{"success":1}',
                ];
                for (const body of unreadableBodies) {
                    for (const confirmation of ['', 'server', 'presence']) await check(body, confirmation, status);
                }
                await check('{"success":false,"error":"Backup failed"}', '', status);
                if (status >= 400) {
                    for (const confirmation of ['', 'server', 'presence']) {
                        await check('{"success":true,"player_revision":"rev-2","mounts":[{"actor_id":"synthetic"}]}', confirmation, status);
                    }
                }
            }
        })().catch(error => {console.error(error); process.exitCode = 1;});
    """)


def test_save_failure_shows_a_specific_backend_message_without_a_second_prefix() -> None:
    run_node(r"""
        const fs = require('fs');
        const vm = require('vm');
        const assert = require('node:assert/strict');
        const context = {window: {}, console};
        for (const name of ['api_client', 'save_controller']) {
            vm.runInNewContext(fs.readFileSync(`static/${name}.js`, 'utf8'), context);
        }
        const api = context.window.MCBEApiClient.createApiClient();
        async function saveErrors(status, body) {
            const toasts = [];
            const statuses = [];
            const noop = () => {};
            const controller = context.window.MCBESaveController.createSaveController({
                getWorldPath: () => 'world', getCurrentPlayerKey: () => 'player',
                getIsDirty: () => true, getPendingMounts: () => [],
                writeBlocked: () => false, getCurrentWriteGate: () => ({}),
                buildSavePayload: () => ({stats: {}, base_revision: 'rev'}),
                payloadContainsUserChanges: () => true, buildChangeSummary: () => ({}),
                getCreateRequiresConfirmation: () => ({}),
                validateInventoryState: () => ({errors: 0}),
                setPrimarySaveDisabled: noop, setReviewConfirmDisabled: noop,
                showLoading: noop, hideLoading: noop, updateWriteControls: noop,
                renderWriteGate: noop, showConfirmDialog: async () => true,
                confirmPresenceConflict: async () => true, markReloadRequired: noop,
                logStatus: (message, type) => statuses.push({message, type}),
                showToast: (message, type) => toasts.push({message, type}),
                postSavePayload: async () => api.parseJsonResponse({
                    ok: status === 200, status,
                    headers: {get: () => 'application/json'},
                    text: async () => JSON.stringify(body),
                }),
            });
            await controller.saveCurrentPlayer({skipReview: true});
            assert.equal(statuses.at(-1).type, 'error');
            assert.equal(statuses.at(-1).message, toasts.at(-1).message);
            return toasts.filter(entry => entry.type === 'error').map(entry => entry.message);
        }
        (async () => {
            // The backend message already names the failed action.
            assert.deepEqual(await saveErrors(500, {
                success: false,
                code: 'internal_server_error',
                message_key: 'Fehler beim Speichern des Spielers: {error}',
                params: {error: 'Datenbank gesperrt'},
                message: 'Fehler beim Speichern des Spielers: Datenbank gesperrt',
                error: 'Fehler beim Speichern des Spielers: Datenbank gesperrt',
            }), ['Fehler beim Speichern des Spielers: Datenbank gesperrt']);
            // The generic answer of the server's error handler keeps the context.
            assert.deepEqual(await saveErrors(500, {
                success: false,
                code: 'internal_server_error',
                message_key: 'Interner Serverfehler',
                message: 'Interner Serverfehler',
                error: 'Interner Serverfehler',
            }), ['Fehler beim Speichern: Interner Serverfehler']);
            // An error answer without any message keeps the context as well.
            assert.deepEqual(await saveErrors(500, {success: false}), ['Fehler beim Speichern: HTTP 500: Anfrage fehlgeschlagen']);
            assert.deepEqual(await saveErrors(200, {success: false, error: 'Backup failed'}), ['Fehler beim Speichern: Backup failed']);
        })().catch(error => {console.error(error); process.exitCode = 1;});
    """)


def test_frontend_save_controller_preserves_save_orchestration_contract() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const code = fs.readFileSync("static/save_controller.js", "utf8");
            const context = { window: {}, console };
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(code, context, { filename: "static/save_controller.js" });

            function makeController(overrides = {}) {
                const state = {
                    worldPath: "C:/World",
                    currentPlayerKey: "local_player",
                    isDirty: true,
                    writeBlockedValue: false,
                    guardResults: null,
                    guardCalls: 0,
                    currentWriteGate: { reason: "blocked" },
                    createFlags: { inventory: false, enderChest: false, effects: false, abilities: false },
                    payload: {
                        world_path: "C:/World",
                        player_key: "local_player",
                        session_id: "presence-1",
                        base_revision: "rev-1",
                        stats: {},
                        inventory: [{ slot: 0, name: "minecraft:stone", count: 1 }],
                    },
                    payloadHasChanges: true,
                    pendingMounts: [],
                    committedMounts: 0,
                    confirmResponses: [],
                    reviewResponse: true,
                    presenceResponse: true,
                    validation: { errors: 0 },
                    postResponses: [{
                        success: true,
                        backup_file: "backup.zip",
                        player_revision: "rev-2",
                        item_source_digests: { inventory: { 0: "a".repeat(64) }, ender_chest: {} },
                    }],
                    postSavePayloadOverride: null,
                    posts: [],
                    statuses: [],
                    toasts: [],
                    actions: [],
                    loading: [],
                    primaryDisabled: [],
                    reviewDisabled: [],
                    createdPayload: null,
                    revision: "",
                    reloadRequiredReason: "",
                    cleanCount: 0,
                    presenceUpdates: 0,
                    backupsLoaded: 0,
                    normalized: 0,
                    normalizedDigests: null,
                    flashed: 0,
                    writeControlsUpdated: 0,
                    renderedWriteGates: [],
                    ...overrides,
                };
                const controller = context.window.MCBESaveController.createSaveController({
                    applyCreatedTagState: payload => {
                        state.createdPayload = { ...payload };
                    },
                    buildChangeSummary: () => ({ total: 1 }),
                    buildSavePayload: () => state.payload,
                    finalizePendingMounts: (results, options = {}) => {
                        state.finalizeOptions = options;
                        if (state.finalizeThrows) {
                            throw new Error("finalizePendingMounts kaputt");
                        }
                        state.committedMounts += results.length;
                        state.pendingMounts = [];
                        return state.finalizeResult;
                    },
                    confirmPresenceConflict: async () => state.presenceResponse,
                    currentPlayerLabel: () => "Steve",
                    flashSaveButton: () => {
                        state.flashed += 1;
                    },
                    getCreateRequiresConfirmation: () => state.createFlags,
                    getCurrentPlayerKey: () => state.currentPlayerKey,
                    getCurrentWriteGate: () => state.currentWriteGate,
                    getIsDirty: () => state.isDirty,
                    getPendingMounts: () => state.pendingMounts,
                    getWorldPath: () => state.worldPath,
                    hideLoading: () => state.loading.push("hide"),
                    loadBackupsList: () => {
                        state.backupsLoaded += 1;
                    },
                    logStatus: (message, type, options) => state.statuses.push({ message, type, options }),
                    markReloadRequired: reason => {
                        state.reloadRequiredReason = reason;
                    },
                    markCleanState: () => {
                        state.cleanCount += 1;
                        state.isDirty = false;
                    },
                    normalizeOriginsToCurrentSavedState: (digests, savedItems) => {
                        state.normalized += 1;
                        state.normalizedDigests = digests;
                        state.normalizedItems = savedItems;
                    },
                    openSaveReview: async () => state.reviewResponse,
                    payloadContainsUserChanges: () => state.payloadHasChanges,
                    postSavePayload: async payload => {
                        state.posts.push({ ...payload });
                        if (state.postSavePayloadOverride) return await state.postSavePayloadOverride(payload);
                        return state.postResponses.shift();
                    },
                    recordAction: (message, type) => state.actions.push({ message, type }),
                    renderWriteGate: gate => state.renderedWriteGates.push(gate),
                    setPrimarySaveDisabled: disabled => state.primaryDisabled.push(disabled),
                    setReviewConfirmDisabled: disabled => state.reviewDisabled.push(disabled),
                    showConfirmDialog: async message => {
                        state.statuses.push({ message, type: "confirm" });
                        return state.confirmResponses.shift();
                    },
                    showLoading: message => state.loading.push(message),
                    showToast: (message, type, duration) => state.toasts.push({ message, type, duration }),
                    updateCurrentPlayerRevision: revision => {
                        state.revision = revision || state.revision;
                    },
                    updateWorldPresence: async () => {
                        state.presenceUpdates += 1;
                        if (state.presenceThrows) {
                            throw new Error("updateWorldPresence kaputt");
                        }
                    },
                    updateWriteControls: () => {
                        state.writeControlsUpdated += 1;
                    },
                    validateInventoryState: () => state.validation,
                    writeBlocked: () => state.writeBlockedValue,
                    guardWorldWriteAction: state.guardResults
                        ? () => {
                            state.guardCalls += 1;
                            return state.guardResults.shift() === true;
                        }
                        : null,
                });
                return { controller, state };
            }

            (async () => {
                {
                    const { controller, state } = makeController({ payloadHasChanges: false });
                    await controller.saveCurrentPlayer();
                    assert.strictEqual(state.posts.length, 0);
                    assert.strictEqual(state.cleanCount, 1);
                    assert.strictEqual(state.statuses.at(-1).type, "warning");
                }

                {
                    const { controller, state } = makeController({
                        postResponses: [{
                            success: false,
                            error: "Schreibprüfung blockiert",
                            cleanup_warning: "Zusätzliches Backup blieb zurück",
                        }],
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.ok(state.toasts.some(entry => entry.type === "warning" && entry.message.includes("Zusätzliches Backup")));
                    assert.ok(state.toasts.some(entry => entry.type === "error" && entry.message.includes("Schreibprüfung blockiert")));
                    assert.strictEqual(state.statuses.at(-1).type, "error");
                    assert.ok(state.statuses.at(-1).message.includes("Zusätzliches Backup"));
                    assert.strictEqual(state.cleanCount, 0);
                    assert.strictEqual(state.isDirty, true);
                }

                {
                    const { controller, state } = makeController({
                        postResponses: [{
                            success: true,
                            backup_file: "workspace.zip",
                            player_revision: "rev-cleanup",
                            cleanup_warning: "Zusätzliches Backup blieb zurück",
                            item_source_digests: { inventory: {}, ender_chest: {} },
                        }],
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.strictEqual(state.statuses.at(-1).type, "warning");
                    assert.ok(state.statuses.at(-1).message.includes("Änderungen gespeichert"));
                    assert.ok(state.statuses.at(-1).message.includes("Zusätzliches Backup blieb zurück"));
                }

                {
                    const { controller, state } = makeController({
                        payloadHasChanges: false,
                        pendingMounts: [{ id: "mount-1", mountLabel: "Pferd" }],
                        postResponses: [{ success: true, backup_file: "workspace.zip", mounts: [{ mount_type: "minecraft:horse" }] }],
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.strictEqual(state.posts.length, 1);
                    assert.strictEqual(state.committedMounts, 1);
                    assert.strictEqual(state.cleanCount, 1);
                    assert.ok(state.toasts.at(-1).message.includes("1 Mount erzeugt"));
                }

                {
                    const { controller, state } = makeController({
                        pendingMounts: [{ id: "mount-1", mountLabel: "Pferd" }],
                        postResponses: [{
                            success: false,
                            write_committed: true,
                            validation_failed: true,
                            error: "Workspace geschrieben; Nachvalidierung fehlgeschlagen.",
                            backup_file: "workspace.zip",
                            player_revision: "rev-partial",
                            mounts: [{ mount_type: "minecraft:horse", post_create_validation: { ok: false } }],
                        }],
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.strictEqual(state.posts.length, 1);
                    assert.strictEqual(state.committedMounts, 1);
                    assert.strictEqual(state.finalizeOptions.validationFailed, true);
                    assert.strictEqual(state.pendingMounts.length, 0);
                    assert.strictEqual(state.cleanCount, 1);
                    assert.strictEqual(state.revision, "rev-partial");
                    assert.strictEqual(state.normalized, 1);
                    assert.strictEqual(state.presenceUpdates, 1);
                    assert.strictEqual(state.backupsLoaded, 1);
                    assert.strictEqual(state.statuses.at(-1).type, "error");
                    assert.strictEqual(state.toasts.at(-1).type, "error");
                    assert.ok(state.toasts.at(-1).message.includes("Nachvalidierung fehlgeschlagen"));
                    assert.strictEqual(state.primaryDisabled.at(-1), true);
                }

                {
                    const { controller, state } = makeController({
                        createFlags: { inventory: true, enderChest: false, effects: false, abilities: false },
                        confirmResponses: [true],
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.ok(state.loading.includes("Speichern läuft: Backup erstellen, Änderung schreiben, Datenbankverbindung schließen..."));
                    assert.ok(state.loading.includes("Speichern abschließen: Antwort prüfen und UI aktualisieren..."));
                    assert.ok(!state.loading.includes("1/3 Backup erstellen..."));
                    assert.ok(!state.loading.includes("2/3 Spieler speichern..."));
                    assert.strictEqual(state.posts.length, 1);
                    assert.strictEqual(state.posts[0].allow_create_inventory, true);
                    assert.strictEqual(state.createdPayload.allow_create_inventory, true);
                    assert.strictEqual(state.revision, "rev-2");
                    assert.strictEqual(state.cleanCount, 1);
                    assert.strictEqual(state.presenceUpdates, 1);
                    assert.strictEqual(state.normalizedDigests.inventory[0], "a".repeat(64));
                    const saveStatuses = state.statuses.filter(entry => entry.options?.key === "player-save");
                    assert.strictEqual(saveStatuses[0].type, "running");
                    assert.strictEqual(saveStatuses.at(-1).type, "success");
                }

                {
                    const noOpDigests = {
                        inventory: { 0: "b".repeat(64) },
                        ender_chest: {},
                    };
                    const savedItems = { inventory: { 0: { slot: 0, name: "minecraft:stone", count: 1 } }, ender_chest: {} };
                    const { controller, state } = makeController({
                        postResponses: [{
                            success: true,
                            no_op: true,
                            backup_file: null,
                            player_revision: "rev-1",
                            item_source_digests: noOpDigests,
                            saved_items: savedItems,
                        }],
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.strictEqual(state.cleanCount, 1);
                    assert.strictEqual(state.normalized, 1);
                    assert.deepStrictEqual(state.normalizedDigests, noOpDigests);
                    assert.strictEqual(state.normalizedItems, savedItems);
                    assert.strictEqual(state.createdPayload, null);
                    assert.strictEqual(state.flashed, 0);
                }

                {
                    const { controller, state } = makeController({
                        createFlags: { inventory: false, enderChest: true, effects: true, abilities: true },
                        payload: {
                            world_path: "C:/World",
                            player_key: "local_player",
                            session_id: "presence-1",
                            base_revision: "rev-1",
                            stats: {},
                            ender_chest: [{ slot: 1, name: "minecraft:diamond", count: 1 }],
                            effects: [{ id: 1, amplifier: 0 }],
                            abilities: { mayfly: true },
                        },
                        confirmResponses: [true, true, true],
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.strictEqual(state.posts.length, 1);
                    assert.strictEqual(state.statuses.filter(entry => entry.type === "confirm").length, 3);
                    assert.strictEqual(state.posts[0].allow_create_ender_chest, true);
                    assert.strictEqual(state.posts[0].allow_create_effects, true);
                    assert.strictEqual(state.posts[0].allow_create_abilities, true);
                }

                {
                    const { controller, state } = makeController({
                        createFlags: { inventory: true, enderChest: true, effects: true, abilities: true },
                        payload: {
                            world_path: "C:/World",
                            player_key: "local_player",
                            session_id: "presence-1",
                            base_revision: "rev-1",
                            stats: {},
                            inventory: [],
                            ender_chest: [],
                            effects: [],
                            abilities: { _opaque: false },
                        },
                        confirmResponses: [],
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.strictEqual(state.posts.length, 1);
                    assert.strictEqual(state.statuses.filter(entry => entry.type === "confirm").length, 0);
                    assert.strictEqual(state.posts[0].allow_create_inventory, undefined);
                    assert.strictEqual(state.posts[0].allow_create_ender_chest, undefined);
                    assert.strictEqual(state.posts[0].allow_create_effects, undefined);
                    assert.strictEqual(state.posts[0].allow_create_abilities, undefined);
                }

                {
                    const { controller, state } = makeController({
                        createFlags: { inventory: true, enderChest: false, effects: false, abilities: false },
                        confirmResponses: [false],
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.strictEqual(state.posts.length, 0);
                    assert.strictEqual(state.statuses.at(-1).type, "warning");
                }

                {
                    const { controller, state } = makeController({
                        postResponses: [
                            { success: false, presence_conflict: { sessions: [] } },
                            { success: true, backup_file: "backup.zip", player_revision: "rev-3" },
                        ],
                        presenceResponse: true,
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.strictEqual(state.posts.length, 2);
                    assert.strictEqual(state.posts[0].confirm_presence_conflict, undefined);
                    assert.strictEqual(state.posts[1].confirm_presence_conflict, true);
                    assert.strictEqual(state.revision, "rev-3");
                }

                {
                    const { controller, state } = makeController({
                        postResponses: [{ success: false, presence_conflict: { sessions: [] } }],
                        presenceResponse: false,
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.strictEqual(state.posts.length, 1);
                    assert.strictEqual(state.cleanCount, 0);
                    assert.strictEqual(state.isDirty, true);
                    assert.strictEqual(state.primaryDisabled.at(-1), false);
                }

                {
                    const { controller, state } = makeController({ writeBlockedValue: true });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.strictEqual(state.posts.length, 0);
                    assert.strictEqual(state.cleanCount, 0);
                    assert.strictEqual(state.statuses.at(-1).message, "blocked");
                    assert.strictEqual(state.statuses.at(-1).type, "error");
                    assert.strictEqual(state.statuses.at(-1).options.key, "player-save");
                    assert.deepStrictEqual(state.toasts.at(-1), { message: "blocked", type: "error", duration: 5000 });
                }

                {
                    const { controller, state } = makeController({ guardResults: [false, true] });
                    await controller.saveCurrentPlayer({ skipReview: false });
                    assert.strictEqual(state.posts.length, 0);
                    assert.strictEqual(state.guardCalls, 2);
                }

                {
                    const { controller, state } = makeController({
                        guardResults: [false, false, true],
                        postResponses: [{ success: false, presence_conflict: { sessions: [] } }],
                        presenceResponse: true,
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.strictEqual(state.posts.length, 1);
                    assert.strictEqual(state.guardCalls, 3);
                    assert.strictEqual(state.cleanCount, 0);
                }

                {
                    const { controller, state } = makeController({
                        guardResults: [false, false, true],
                        confirmResponses: [true],
                        postResponses: [{
                            success: false,
                            write_gate: {
                                requires_unknown_server_confirmation: true,
                                reason: "Serverstatus unbekannt",
                                server_status: { status: "unknown" },
                            },
                        }],
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.strictEqual(state.posts.length, 1);
                    assert.strictEqual(state.guardCalls, 3);
                    assert.strictEqual(state.cleanCount, 0);
                }

                {
                    let resolveSave;
                    const response = new Promise(resolve => { resolveSave = resolve; });
                    const { controller, state } = makeController({
                        postSavePayloadOverride: async () => response,
                    });
                    const saving = controller.saveCurrentPlayer({ skipReview: true });
                    await Promise.resolve();
                    state.currentPlayerKey = "other_player";
                    resolveSave({ success: true, backup_file: "backup.zip", player_revision: "rev-stale" });
                    await saving;
                    assert.strictEqual(state.cleanCount, 0);
                    assert.strictEqual(state.revision, "");
                    assert.strictEqual(state.normalized, 0);
                    assert.ok(state.toasts.some(entry => entry.type === "warning" && entry.message.includes("aktuelle Ansicht")));
                }

                {
                    let resolveSave;
                    const response = new Promise(resolve => { resolveSave = resolve; });
                    const { controller, state } = makeController({
                        postSavePayloadOverride: async () => response,
                    });
                    const saving = controller.saveCurrentPlayer({ skipReview: true });
                    await Promise.resolve();
                    state.currentPlayerKey = "other_player";
                    resolveSave({ success: false, error: "Schreibprüfung abgelehnt" });
                    await saving;
                    assert.strictEqual(state.statuses[0].type, "running");
                    assert.strictEqual(state.statuses.at(-1).type, "error");
                    assert.ok(state.statuses.at(-1).message.includes("Schreibprüfung abgelehnt"));
                    assert.ok(!state.statuses.some((entry, index) => index === state.statuses.length - 1 && entry.type === "running"));
                }

                {
                    // Committed-but-invalid response where finalizePendingMounts throws
                    // (e.g. mismatched mount count). The commit is confirmed, so the UI
                    // must stay non-repeatable: clean state applied, button not re-enabled.
                    const { controller, state } = makeController({
                        finalizeThrows: true,
                        pendingMounts: [{ id: "mount-1", mountLabel: "Pferd" }],
                        postResponses: [{
                            success: false,
                            write_committed: true,
                            validation_failed: true,
                            error: "Workspace geschrieben; Nachvalidierung fehlgeschlagen.",
                            backup_file: "workspace.zip",
                            player_revision: "rev-partial",
                            mounts: [{ mount_type: "minecraft:horse", post_create_validation: { ok: false } }],
                        }],
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.strictEqual(state.cleanCount, 1);
                    assert.strictEqual(state.revision, "rev-partial");
                    assert.ok(state.reloadRequiredReason.includes("Nachvalidierung fehlgeschlagen"));
                    assert.ok(!state.primaryDisabled.includes(false));
                    assert.strictEqual(state.primaryDisabled.at(-1), true);
                }

                {
                    // A committed write where a later post-processing step throws must
                    // not re-enable the save button via the generic catch.
                    const { controller, state } = makeController({
                        presenceThrows: true,
                        postResponses: [{ success: true, backup_file: "backup.zip", player_revision: "rev-9" }],
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.strictEqual(state.cleanCount, 1);
                    assert.ok(!state.primaryDisabled.includes(false));
                    assert.ok(state.toasts.some(entry => entry.type === "error" && entry.message.includes("Nicht erneut speichern")));
                }

                {
                    // A successful server no-op did not commit anything. If the
                    // following presence refresh fails, the generic pre-commit error
                    // path must remain active instead of forcing a reload lockout.
                    const { controller, state } = makeController({
                        presenceThrows: true,
                        postResponses: [{
                            success: true,
                            no_op: true,
                            message: "Keine Änderungen erkannt. Es wurde nichts geschrieben.",
                            player_revision: "rev-1",
                        }],
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.strictEqual(state.cleanCount, 1);
                    assert.strictEqual(state.reloadRequiredReason, "");
                    assert.ok(state.primaryDisabled.includes(false));
                    assert.ok(state.toasts.some(entry => entry.type === "error" && entry.message.includes("updateWorldPresence kaputt")));
                    assert.ok(!state.toasts.some(entry => entry.message.includes("Nicht erneut speichern")));
                }

                {
                    // The mount controller has detected an incomplete response after a
                    // successful atomic commit. The save controller must honor the
                    // structured reload requirement and must not continue with its
                    // normal success UI.
                    const { controller, state } = makeController({
                        pendingMounts: [
                            { id: "mount-1", mountLabel: "Pferd 1" },
                            { id: "mount-2", mountLabel: "Pferd 2" },
                        ],
                        finalizeResult: {
                            complete: false,
                            reloadRequired: true,
                            committedCount: 1,
                            expected: 2,
                            reason: "count_mismatch",
                        },
                        postResponses: [{
                            success: true,
                            backup_file: "workspace.zip",
                            player_revision: "rev-incomplete-mounts",
                            mounts: [{ mount_type: "minecraft:horse", post_create_validation: { ok: true } }],
                        }],
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.strictEqual(state.cleanCount, 1);
                    assert.strictEqual(state.revision, "rev-incomplete-mounts");
                    assert.ok(state.reloadRequiredReason.includes("Mount-Antwort"));
                    assert.strictEqual(state.flashed, 0);
                    assert.ok(!state.toasts.some(entry => entry.type === "success"));
                    assert.ok(state.toasts.some(entry => (
                        entry.type === "error"
                        && entry.message.includes("Mount-Antwort")
                        && entry.message.includes("Welt neu laden")
                    )));
                    assert.ok(!state.statuses.some(entry => entry.type === "success" && entry.message.startsWith("Änderungen gespeichert")));
                    assert.ok(state.actions.some(entry => entry.type === "error" && entry.message.includes("Neuladen erforderlich")));
                    assert.ok(!state.primaryDisabled.includes(false));
                }

                {
                    // Even an unexpected exception while finalizing optional mount
                    // details is a post-commit/reload-required state, never a success.
                    const { controller, state } = makeController({
                        finalizeThrows: true,
                        pendingMounts: [{ id: "mount-1", mountLabel: "Pferd" }],
                        postResponses: [{
                            success: true,
                            backup_file: "workspace.zip",
                            player_revision: "rev-finalize-error",
                            mounts: [{ mount_type: "minecraft:horse", post_create_validation: { ok: true } }],
                        }],
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.strictEqual(state.cleanCount, 1);
                    assert.ok(state.reloadRequiredReason.includes("Mount-Nachbearbeitung"));
                    assert.strictEqual(state.flashed, 0);
                    assert.ok(!state.toasts.some(entry => entry.type === "success"));
                    assert.ok(state.toasts.some(entry => entry.type === "error" && entry.message.includes("Mount-Nachbearbeitung")));
                    assert.ok(!state.primaryDisabled.includes(false));
                }

                {
                    // Ohne auswertbare Antwort ist bei einem Mount-Batch unbekannt,
                    // ob der Server bereits committed hat. Der Batch darf deshalb
                    // nicht erneut angeboten werden.
                    const { controller, state } = makeController({
                        payloadHasChanges: false,
                        pendingMounts: [{ id: "mount-1", mountLabel: "Pferd" }],
                        postSavePayloadOverride: async () => {
                            throw new Error("Verbindung abgebrochen");
                        },
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.ok(state.reloadRequiredReason.includes("unbekannt"));
                    assert.ok(state.toasts.some(entry => entry.type === "error" && entry.message.includes("Nicht erneut speichern")));
                    assert.ok(!state.primaryDisabled.includes(false));
                }

                for (const withMounts of [false, true]) {
                    for (const confirmation of [{}, {presence_conflict: true}, {write_gate: {requires_unknown_server_confirmation: true}}]) {
                        const { controller, state } = makeController({
                            payloadHasChanges: !withMounts,
                            pendingMounts: withMounts ? [{id: "mount-uncertain"}] : [],
                            postResponses: [{
                                success: false,
                                write_outcome_unknown: true,
                                backup_file: "uncertain.zip",
                                error: "Speicherausgang unbekannt. Nicht erneut speichern; Welt neu laden und Backup prüfen.",
                                ...confirmation,
                            }],
                        });
                        await controller.saveCurrentPlayer({skipReview: true});
                        assert.strictEqual(state.posts.length, 1);
                        assert.ok(state.reloadRequiredReason.includes("unbekannt"));
                        assert.strictEqual(state.cleanCount, 0);
                        assert.strictEqual(state.revision, "");
                        assert.strictEqual(state.normalized, 0);
                        assert.strictEqual(state.committedMounts, 0);
                        assert.strictEqual(state.pendingMounts.length, withMounts ? 1 : 0);
                        assert.strictEqual(state.backupsLoaded, 1);
                        assert.ok(!state.primaryDisabled.includes(false));
                    }
                }

                {
                    let resolvePost;
                    const deferredPost = new Promise(resolve => {
                        resolvePost = resolve;
                    });
                    const { controller, state } = makeController({
                        postSavePayloadOverride: async () => await deferredPost,
                    });

                    const firstSave = controller.saveCurrentPlayer({ skipReview: true });
                    const secondSave = controller.saveCurrentPlayer({ skipReview: true });
                    assert.strictEqual(firstSave, secondSave, "parallele Aufrufe müssen denselben Speicherversuch teilen");
                    await Promise.resolve();
                    await Promise.resolve();
                    assert.strictEqual(state.posts.length, 1);

                    resolvePost({
                        success: true,
                        backup_file: "single-save.zip",
                        player_revision: "rev-single",
                        item_source_digests: { inventory: {}, ender_chest: {} },
                    });
                    await Promise.all([firstSave, secondSave]);
                    assert.strictEqual(state.posts.length, 1, "es darf nur ein Schreibrequest entstehen");
                }

                {
                    const { controller, state } = makeController({
                        payloadHasChanges: false,
                        pendingMounts: [{ id: "mount-foreign", worldPath: "C:/World", playerKey: "other_player" }],
                    });
                    await controller.saveCurrentPlayer({ skipReview: true });
                    assert.strictEqual(state.posts.length, 0);
                    assert.ok(state.reloadRequiredReason.includes("anderen Spieler"));
                    assert.ok(state.toasts.some(entry => entry.type === "error" && entry.message.includes("blockiert")));
                }
            })().catch(error => {
                console.error(error);
                process.exit(1);
            });
            """
        )
    )


def test_configured_save_locks_editing_through_review_and_request_and_releases_on_exit() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { window: {}, console: { error() {} } };
            for (const name of ["write_status_view", "undo_redo_view", "undo_redo_controller", "workflow_state", "save_payload_logic", "save_controller"]) {
                vm.runInNewContext(fs.readFileSync(`static/${name}.js`, "utf8"), context);
            }
            const modules = context.window;
            function deferred() {
                let resolve, reject;
                const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
                return { promise, resolve, reject };
            }
            const tick = () => new Promise(resolve => setImmediate(resolve));

            (async () => {
                for (const outcome of ["success", "cancel", "rejected", "connection-error", "preparation-error"]) {
                    const state = { inventory: { 0: { slot: 0, name: "minecraft:stone", count: 1 } }, dirty: false };
                    const editorContainer = { inert: false };
                    const review = deferred();
                    const response = deferred();
                    const posts = [];
                    let saveApp;
                    const gate = modules.MCBEWriteStatusView.createWriteGateController({
                        getCurrentPlayerKey: () => "local",
                        getCurrentWriteGate: () => ({ allowed: true }),
                        getIsSaving: () => saveApp?.isSaving() || false,
                    });
                    const undo = modules.MCBEUndoRedoController.createUndoRedoAppController({
                        takeSnapshot: () => JSON.parse(JSON.stringify({ inv: state.inventory, ec: {}, stats: {}, effects: [], abilities: {} })),
                        snapshotHash: snapshot => JSON.stringify(snapshot),
                        setInventory: value => { state.inventory = value; },
                        setDirty: value => { state.dirty = value; },
                        editingBlocked: gate.editingBlocked,
                    });
                    undo.markCleanState();
                    undo.pushUndo("Change count");
                    state.inventory[0].count = 2;
                    state.dirty = true;
                    const keyboard = modules.MCBEWorkflowState.createAppKeyboardController({
                        doc: {}, undo: undo.undo, redo: undo.redo,
                    });
                    const pressUndo = () => keyboard.handleKeydown({
                        ctrlKey: true, key: "z", target: { matches: () => false }, preventDefault() {},
                    });
                    saveApp = modules.MCBESaveController.createConfiguredSaveAppController({
                        api: {
                            fetchFn: async (_url, options) => {
                                posts.push(JSON.parse(options.body));
                                return response.promise;
                            },
                        },
                        state: {
                            getWorldPath: () => "world-A",
                            getCurrentPlayerKey: () => "local",
                            getCurrentPlayerRevision: () => "revision-A",
                            getInventory: () => state.inventory,
                            getCleanSnapshot: undo.getCleanSnapshot,
                            getIsDirty: () => state.dirty,
                        },
                        ui: { editorContainer },
                        helpers: {
                            buildChangeSummary: () => {
                                if (outcome === "preparation-error") throw new Error("Preparation failed");
                                return { total: 1 };
                            },
                            sectionChanged: (before, after) => JSON.stringify(before) !== JSON.stringify(after),
                            itemIsVisiblePresent: item => Boolean(item?.name),
                            openSaveReview: () => review.promise,
                            markCleanState: undo.markCleanState,
                            updateUndoButtons: undo.updateUndoButtons,
                            guardWorldWriteAction: gate.writeBlocked,
                        },
                    });
                    const saving = saveApp.saveCurrentPlayer();
                    assert.strictEqual(saveApp.isSaving(), true);
                    assert.strictEqual(editorContainer.inert, true);
                    assert.strictEqual(gate.editingBlocked(), true);
                    assert.strictEqual(gate.writeBlocked(), false, "the current save must still pass the server gate");
                    pressUndo();
                    assert.strictEqual(state.inventory[0].count, 2, "review must lock keyboard editing");
                    if (outcome === "preparation-error") {
                        await assert.rejects(saving, /Preparation failed/);
                    } else {
                        await tick();
                        assert.strictEqual(posts.length, 0);
                        review.resolve(outcome !== "cancel");
                        await tick();
                        if (outcome !== "cancel") {
                            assert.strictEqual(posts.length, 1);
                            assert.strictEqual(posts[0].inventory[0].count, 2);
                            assert.strictEqual(editorContainer.inert, true);
                            pressUndo();
                            assert.strictEqual(state.inventory[0].count, 2, "pending request must lock keyboard editing");
                            if (outcome === "connection-error") response.reject(new Error("Disconnected"));
                            else response.resolve({ json: async () => ({ success: outcome === "success", player_revision: "revision-B" }) });
                        }
                        await saving;
                    }
                    assert.strictEqual(saveApp.isSaving(), false, outcome);
                    assert.strictEqual(editorContainer.inert, false, outcome);
                    assert.strictEqual(gate.editingBlocked(), false, outcome);
                    assert.strictEqual(state.dirty, outcome !== "success");
                    pressUndo();
                    assert.strictEqual(state.inventory[0].count, outcome === "success" ? 2 : 1, "failed/cancelled saves preserve undo");
                }
            })().catch(error => { console.error(error); process.exit(1); });
            """
        )
    )


def test_configured_save_controller_uses_atomic_workspace_endpoint_for_mounts() -> None:
    source = (ROOT / "static" / "save_controller.js").read_text(encoding="utf-8")

    assert 'pendingMounts.length || payload.villager_previews?.length ? "/api/workspace/save" : "/api/player/save"' in source
    assert "requestPayload.mounts = pendingMounts.map" in source
    assert "finalizeCommittedMountResults(mountResults)" in source
    assert "finalizeCommittedMountResults(mountResults, { validationFailed: true })" in source
    assert "mountFinalization.reloadRequired === true" in source
    assert "markReloadRequired" in source


def test_app_wiring_forwards_finalize_options_to_mount_controller() -> None:
    # Regression for the real app.js wiring: the second (options) argument must
    # reach the mount controller, not be dropped. app.js cannot be loaded in
    # isolation, so extract the wiring arrow and execute it against a spy.
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const code = fs.readFileSync("static/app.js", "utf8");
            const match = code.match(
                /finalizePendingMounts:\s*(\([^)]*\)\s*=>\s*getMountController\(\)\.finalizePendingMounts\([^)]*\))/
            );
            assert.ok(match, "finalizePendingMounts wiring not found in app.js");

            const calls = [];
            const getMountController = () => ({
                finalizePendingMounts: (...args) => calls.push(args),
            });
            const wired = eval(match[1]);
            wired([{ mount_type: "minecraft:horse" }], { validationFailed: true });

            assert.strictEqual(calls.length, 1);
            assert.deepStrictEqual(calls[0][0], [{ mount_type: "minecraft:horse" }]);
            assert.deepStrictEqual(
                calls[0][1],
                { validationFailed: true },
                "options argument must be forwarded to the mount controller"
            );
            assert.ok(
                code.includes("markReloadRequired: reason => { currentPlayerStaleReason = reason; }"),
                "reload-required state must be persisted through the app write gate"
            );
            """
        )
    )


def test_app_wiring_forwards_item_source_digests_to_origin_controller() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const code = fs.readFileSync("static/app.js", "utf8");
            const match = code.match(new RegExp(
                "function normalizeOriginsToCurrentSavedState\\([^)]*\\)\\s*\\{\\s*" +
                "return inventoryOriginController\\.normalizeOriginsToCurrentSavedState\\([^;]*\\);\\s*\\}"
            ));
            assert.ok(match, "normalizeOriginsToCurrentSavedState wiring not found in app.js");

            const calls = [];
            const inventoryOriginController = {
                normalizeOriginsToCurrentSavedState: (...args) => calls.push(args),
            };
            const wired = eval(`(${match[0]})`);
            const digests = {
                inventory: { 8: "d".repeat(64) },
                ender_chest: {},
            };
            const savedItems = { inventory: { 8: { slot: 8, name: "minecraft:bundle", count: 1 } }, ender_chest: {} };
            wired(digests, savedItems);

            assert.strictEqual(calls.length, 1);
            assert.strictEqual(calls[0].length, 2);
            assert.strictEqual(calls[0][0], digests);
            assert.strictEqual(calls[0][1], savedItems);
            """
        )
    )
