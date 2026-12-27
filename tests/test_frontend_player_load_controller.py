import textwrap

from tests.node_runner import run_node


def test_player_context_changes_invalidate_pending_loads_and_release_only_their_overlay() -> None:
    run_node(r"""
        const assert = require('node:assert/strict'), fs = require('fs'), vm = require('vm');
        const context = { AbortController, setTimeout, clearTimeout,window: {}};
        for (const name of ['player_view_models', 'player_load_controller']) {
            vm.runInNewContext(fs.readFileSync(`static/${name}.js`, 'utf8'), context);
        }
        function deferred() { let resolve; return {promise: new Promise(r => {resolve = r}), resolve}; }
        const loaded = key => ({success: true, player: {player_key: key, label: key}, inventory: {}, stats: {}});
        (async () => {
            for (const action of ['reset', 'export', 'refresh', 'new-load']) {
                const old = deferred(), next = deferred();
                const state = {worldPath: 'world', players: [], isDirty: false};
                let overlay = false, hidden = 0;
                const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                    getState: () => state, setState: patch => Object.assign(state, patch),
                    showLoading: () => {overlay = true}, hideLoading: () => {overlay = false; hidden++},
                    api: {loadPlayer: async (_world, key) => key === 'a' ? old.promise : next.promise,
                          listPlayers: async () => ({success: true, players: []})},
                });
                const pending = controller.loadPlayer('a');
                assert.equal(overlay, true);
                let newer;
                if (action === 'reset') controller.resetLoadedPlayerState();
                if (action === 'export') await controller.selectExportOnlyPlayer({player_key: 'b', exportable: true});
                if (action === 'refresh') await controller.loadPlayersList(false);
                if (action === 'new-load') newer = controller.loadPlayer('b');
                assert.equal(overlay, action === 'new-load', action);
                old.resolve(loaded('a'));
                assert.equal(await pending, false, action);
                assert.notEqual(state.currentPlayerKey, 'a');
                assert.equal(overlay, action === 'new-load', 'old completion must not hide a newer overlay');
                if (newer) { next.resolve(loaded('b')); assert.equal(await newer, true); }
                assert.equal(state.currentPlayerKey, ['export', 'new-load'].includes(action) ? 'b' : '');
                assert.equal(overlay, false);
                assert.equal(hidden, action === 'new-load' ? 2 : 1);
            }
            for (const action of ['reset', 'export', 'new-load']) {
                const list = deferred();
                const state = {worldPath: 'world', players: [], isDirty: false};
                const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                    getState: () => state, setState: patch => Object.assign(state, patch),
                    api: {listPlayers: async () => list.promise, loadPlayer: async (_world, key) => loaded(key)},
                });
                const refresh = controller.loadPlayersList(true);
                if (action === 'reset') controller.resetLoadedPlayerState();
                if (action === 'export') await controller.selectExportOnlyPlayer({player_key: 'b', exportable: true});
                if (action === 'new-load') await controller.loadPlayer('b');
                list.resolve({success: true, players: [{player_key: 'a', editable: true}]});
                assert.equal(await refresh, false);
                assert.equal(state.currentPlayerKey, action === 'reset' ? '' : 'b');
            }
        })().catch(error => {console.error(error); process.exitCode = 1});
    """)


def test_player_load_preserves_an_existing_workflow_view() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { AbortController, setTimeout, clearTimeout, window: {} };
            vm.runInNewContext(fs.readFileSync("static/player_view_models.js", "utf8"), context, {
                filename: "static/player_view_models.js",
            });
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(fs.readFileSync("static/player_load_controller.js", "utf8"), context, {
                filename: "static/player_load_controller.js",
            });

            const view = context.window.MCBEPlayerLoadController.workflowViewAfterPlayerLoad;
            assert.strictEqual(view("player"), "inventory");
            assert.strictEqual(view("inventory"), "inventory");
            assert.strictEqual(view("mounts"), "mounts");
            assert.strictEqual(view("save"), "save");
            assert.strictEqual(view("tools"), "tools");
            assert.strictEqual(view("world"), "inventory");
            assert.strictEqual(view("unexpected"), "inventory");
            """
        )
    )


def test_readonly_player_selection_confirms_before_discarding_edits() -> None:
    run_node(r"""
        const assert = require('node:assert/strict'), fs = require('fs'), vm = require('vm');
        const rows = [];
        const context = { AbortController, setTimeout, clearTimeout,window: {}, document: {createElement: () => ({
            classList: {add() {}}, listeners: {}, dataset: {},
            addEventListener(name, callback) {this.listeners[name] = callback},
        })}};
        for (const name of ['player_view_models', 'player_load_controller']) {
            vm.runInNewContext(fs.readFileSync(`static/${name}.js`, 'utf8'), context);
        }
        (async () => {
            for (const exportable of [false, true]) {
                const readonly = {player_key: 'bad', exportable, reason: 'Unreadable record'};
                const inventory = {0: {Name: 'minecraft:stone', Count: 16}};
                const state = {worldPath: 'world', currentPlayerKey: 'a', inventory,
                    isDirty: true, players: [readonly]};
                let accept = false, confirmations = 0, resets = 0, copies = 0;
                const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                    elements: {playersList: {appendChild(row) {rows.push(row)}}},
                    getState: () => state, setState: patch => Object.assign(state, patch),
                    showConfirmDialog: async () => {confirmations++; return accept},
                    resetUndoRedoForUnloadedPlayer: () => {resets++},
                    copyTextToClipboard: () => {copies++},
                });
                controller.renderPlayersList();
                const select = rows.at(-1).listeners.click;
                assert.equal(await select(), false);
                assert.equal(confirmations, 1);
                assert.equal(state.currentPlayerKey, 'a');
                assert.equal(state.inventory, inventory);
                assert.equal(state.isDirty, true);
                assert.equal(resets, 0);
                assert.equal(copies, 0);
                assert.equal(controller.isLoading(), false);
                accept = true;
                assert.equal(await select(), true);
                assert.equal(confirmations, 2);
                assert.equal(state.currentPlayerKey, 'bad');
                assert.equal(Object.keys(state.inventory).length, 0);
                assert.equal(state.isDirty, false);
                assert.equal(resets, 1);
                assert.equal(copies, exportable ? 0 : 1);
                assert.equal(controller.isLoading(), false);
            }
        })().catch(error => {console.error(error); process.exitCode = 1});
    """)


def test_load_busy_lifecycle_preserves_edits_and_does_not_unlock_newer_requests() -> None:
    run_node(r"""
        const assert = require('node:assert/strict'), fs = require('fs'), vm = require('vm');
        const context = { AbortController, setTimeout, clearTimeout,window: {}, console: {error() {}}};
        for (const name of ['player_view_models', 'player_load_controller', 'write_status_view']) {
            vm.runInNewContext(fs.readFileSync(`static/${name}.js`, 'utf8'), context);
        }
        function deferred() { let resolve, reject; return {
            promise: new Promise((a, b) => {resolve = a; reject = b}), resolve, reject}; }
        const loaded = key => ({success: true, player: {player_key: key}, inventory: {}, stats: {}});
        (async () => {
            let controller, confirmation = false;
            const state = {worldPath: 'world', currentPlayerKey: 'a', isDirty: true, inventory: {0: {Count: 16}}};
            const requests = [];
            const form = {disabled: false, title: '', dataset: {}};
            const container = {inert: false};
            const gate = context.window.MCBEWriteStatusView.createWriteGateController({
                getCurrentWriteGate: () => ({allowed: true}), getCurrentPlayerKey: () => state.currentPlayerKey,
                getIsDirty: () => state.isDirty, getIsLoading: () => controller?.isLoading() || false,
                elements: {editControls: [form], editorContainer: container},
            });
            controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                getState: () => state, setState: patch => Object.assign(state, patch),
                showConfirmDialog: async () => confirmation,
                onLoadBusyChanged: () => gate.updateWriteControls(),
                markCleanState: () => {state.isDirty = false},
                api: {loadPlayer: () => {const r = deferred(); requests.push(r); return r.promise}},
            });
            const cancelled = controller.loadPlayer('b');
            assert.equal(gate.editingBlocked(), true);
            assert.equal(container.inert, true);
            assert.equal(form.disabled, true);
            assert.equal(await cancelled, false);
            assert.equal(state.isDirty, true);
            assert.equal(state.inventory[0].Count, 16);
            assert.equal(requests.length, 0);
            assert.equal(gate.editingBlocked(), false);
            assert.equal(container.inert, false);
            assert.equal(form.disabled, false);

            for (const error of [false, true]) {
                const failed = controller.loadPlayer('b', true);
                assert.equal(gate.editingBlocked(), true);
                if (error) requests.at(-1).reject(new Error('offline'));
                else requests.at(-1).resolve({success: false, error: 'rejected'});
                assert.equal(await failed, false);
                assert.equal(state.isDirty, true);
                assert.equal(state.inventory[0].Count, 16);
                assert.equal(gate.editingBlocked(), false);
                assert.equal(container.inert, false);
            }
            for (const oldCompletesFirst of [true, false]) {
                const old = controller.loadPlayer('old', true), oldRequest = requests.at(-1);
                const latest = controller.loadPlayer('latest', true), latestRequest = requests.at(-1);
                if (oldCompletesFirst) {
                    oldRequest.resolve(loaded('old'));
                    assert.equal(await old, false);
                    assert.equal(gate.editingBlocked(), true);
                    assert.equal(container.inert, true);
                }
                latestRequest.resolve(loaded('latest'));
                assert.equal(await latest, true);
                assert.equal(state.currentPlayerKey, 'latest');
                assert.equal(gate.editingBlocked(), false);
                assert.equal(form.disabled, false);
                assert.equal(container.inert, false);
                if (!oldCompletesFirst) {
                    oldRequest.resolve(loaded('old'));
                    assert.equal(await old, false);
                    assert.equal(gate.editingBlocked(), false);
                    assert.equal(state.currentPlayerKey, 'latest');
                }
            }
            const invalidated = controller.loadPlayer('old', true);
            controller.resetLoadedPlayerState();
            assert.equal(controller.isLoading(), false);
            assert.equal(container.inert, false);
            requests.at(-1).resolve(loaded('old'));
            assert.equal(await invalidated, false);
            assert.equal(state.currentPlayerKey, '');
        })().catch(error => {console.error(error); process.exitCode = 1});
    """)


def test_loaded_controls_restore_current_protection_and_undo_after_busy_state() -> None:
    run_node(r"""
        const assert = require('node:assert/strict'), fs = require('fs'), vm = require('vm');
        const context = { AbortController, setTimeout, clearTimeout,window: {}};
        for (const name of ['player_view_models', 'player_load_controller', 'write_status_view',
                            'ability_state', 'ability_view', 'effects_logic', 'undo_redo_view', 'undo_redo_controller']) {
            vm.runInNewContext(fs.readFileSync(`static/${name}.js`, 'utf8'), context);
        }
        const protection = protectedFields => protectedFields ? {
            stat_fields_opaque: {health: 'Health'}, ability_fields_opaque: {fly_speed: 'flySpeed'},
        } : {};
        const control = () => ({disabled: false, title: '', dataset: {}, value: '', setAttribute(name, value) { this[name] = value; }});
        (async () => {
            for (const nextProtected of [false, true]) {
                let load;
                const health = control(), speed = control(), undoButton = control(), redoButton = control();
                const state = {worldPath: 'world', currentPlayerKey: 'a', isDirty: false,
                    protectedNbt: protection(!nextProtected), inventory: {0: {Count: 16}}};
                const gate = context.window.MCBEWriteStatusView.createWriteGateController({
                    getCurrentWriteGate: () => ({allowed: true}), getCurrentPlayerKey: () => state.currentPlayerKey,
                    getIsLoading: () => load?.isLoading() || false,
                    elements: {editControls: [health, speed, undoButton, redoButton]},
                });
                const effects = context.window.MCBEEffectsLogic.createEffectsAbilitiesController({
                    doc: {getElementById: id => id === 'abFlySpeed' ? speed : null},
                    statsFormElements: () => ({health}), getProtectedNbt: () => state.protectedNbt,
                    getPlayerStats: () => ({}), getPlayerAbilities: () => ({}),
                    editingBlocked: gate.editingBlocked,
                });
                const undo = context.window.MCBEUndoRedoController.createUndoRedoAppController({
                    buttons: {undo: undoButton, redo: redoButton},
                    takeSnapshot: () => ({inv: state.inventory}), snapshotHash: JSON.stringify,
                    editingBlocked: gate.editingBlocked, getEditingBlockedReason: gate.editingBlockedReason,
                });
                load = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                    getState: () => state, setState: patch => Object.assign(state, patch),
                    renderStatsForm: effects.loadAbilitiesUI, setStatsProtectionUI: effects.setStatsProtectionUI,
                    showConfirmDialog: async () => false,
                    onLoadBusyChanged: () => {gate.updateWriteControls(); undo.updateUndoButtons()},
                    api: {loadPlayer: async () => ({success: true, player: {player_key: 'b'}, stats: {},
                        inventory: {}, protected_nbt: protection(nextProtected)})},
                });
                effects.setStatsProtectionUI();
                effects.loadAbilitiesUI();
                assert.equal(health.disabled, !nextProtected);
                assert.equal(speed.disabled, !nextProtected);
                assert.equal(await load.loadPlayer('b'), true);
                assert.equal(load.isLoading(), false);
                assert.equal(health.disabled, nextProtected);
                assert.equal(speed.disabled, nextProtected);
                assert.equal(health.title.includes('Health'), nextProtected);
                assert.equal(speed.title.includes('flySpeed'), nextProtected);
                assert.equal(undoButton.disabled, true);
                state.isDirty = true;
                undo.pushUndo('Edit');
                assert.equal(undoButton.disabled, false);
                assert.equal(await load.loadPlayer('c'), false);
                assert.equal(undoButton.disabled, false);
                assert.equal(undoButton.title.includes('Edit'), true);
                assert.equal(health.disabled, nextProtected);
                assert.equal(speed.disabled, nextProtected);
            }
        })().catch(error => {console.error(error); process.exitCode = 1});
    """)


def test_recent_world_ui_is_cleared_instead_of_persisted() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { AbortController, setTimeout, clearTimeout, window: {} };
            vm.runInNewContext(fs.readFileSync("static/player_view_models.js", "utf8"), context);
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(fs.readFileSync("static/player_load_controller.js", "utf8"), context);

            const recentWorldsEl = { style: { display: "block" } };
            const recentWorldsList = { innerHTML: "stale row" };
            const workspaces = [];
            let cleared = 0;
            const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                elements: { recentWorldsEl, recentWorldsList },
                saveWorkspace: workspace => workspaces.push(workspace),
                clearRecentWorldSession: () => { cleared += 1; },
            });

            controller.saveRecentWorld("C:/World", "Test world");
            controller.renderRecentWorlds();

            assert.deepStrictEqual(JSON.parse(JSON.stringify(workspaces)), [
                { world_path: "C:/World", world_name: "Test world" },
            ]);
            assert.strictEqual(cleared, 1);
            assert.strictEqual(recentWorldsEl.style.display, "none");
            assert.strictEqual(recentWorldsList.innerHTML, "");
            """
        )
    )


def test_frontend_player_load_controller_collects_inventory_dom_elements() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const viewModelsCode = fs.readFileSync("static/player_view_models.js", "utf8");
            const loadControllerCode = fs.readFileSync("static/player_load_controller.js", "utf8");
            const context = { AbortController, setTimeout, clearTimeout, window: {} };
            vm.runInNewContext(viewModelsCode, context, { filename: "static/player_view_models.js" });
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(loadControllerCode, context, { filename: "static/player_load_controller.js" });

            const seenIds = [];
            const doc = {
                getElementById(id) {
                    seenIds.push(id);
                    return { id };
                },
            };
            const elements = context.window.MCBEPlayerLoadController.collectPlayerLoadElements(doc);

            assert.strictEqual(elements.playersList.id, "playersList");
            assert.strictEqual(elements.worldPathInput.id, "worldPath");
            assert.ok(seenIds.includes("btnRefreshPlayers"));
            assert.ok(seenIds.includes("worldBanner"));
            """
        )
    )


def test_frontend_player_load_controller_renders_player_rows_from_state() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const viewModelsCode = fs.readFileSync("static/player_view_models.js", "utf8");
            const loadControllerCode = fs.readFileSync("static/player_load_controller.js", "utf8");
            const appended = [];
            const doc = {
                createElement(tagName) {
                    const classes = new Set();
                    const el = {
                        tagName,
                        type: "",
                        className: "",
                        disabled: false,
                        innerHTML: "",
                        dataset: {},
                        listeners: {},
                        classList: {
                            add(name) {
                                classes.add(name);
                                el.className = [el.className, name].filter(Boolean).join(" ");
                            },
                            contains(name) {
                                return classes.has(name);
                            },
                        },
                        addEventListener(name, fn) {
                            el.listeners[name] = fn;
                        },
                    };
                    return el;
                },
            };
            const context = { AbortController, setTimeout, clearTimeout, window: {}, document: doc };
            vm.runInNewContext(viewModelsCode, context, { filename: "static/player_view_models.js" });
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(loadControllerCode, context, { filename: "static/player_load_controller.js" });

            const playersList = {
                innerHTML: "stale",
                appendChild(row) {
                    appended.push(row);
                },
            };
            const state = {
                players: [
                    { player_key: "local", label: "Alex", editable: true },
                    { player_key: "remote", label: "Steve", exportable: true, reason: "readonly" },
                ],
                currentPlayerKey: "local",
            };
            const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                elements: { playersList },
                getState: () => state,
            });
            controller.renderPlayersList();

            assert.strictEqual(playersList.innerHTML, "");
            assert.strictEqual(appended.length, 2);
            assert.strictEqual(appended[0].className, "player-row active");
            assert.strictEqual(appended[0].dataset.playerKey, "local");
            assert.strictEqual(typeof appended[0].listeners.click, "function");
            assert.ok(appended[0].innerHTML.includes("Alex"));
            assert.ok(appended[1].innerHTML.includes("Nur Export"));
            """
        )
    )


def test_frontend_player_load_controller_shows_overlay_while_loading_player() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const viewModelsCode = fs.readFileSync("static/player_view_models.js", "utf8");
            const loadControllerCode = fs.readFileSync("static/player_load_controller.js", "utf8");
            const context = { AbortController, setTimeout, clearTimeout, window: {} };
            vm.runInNewContext(viewModelsCode, context, { filename: "static/player_view_models.js" });
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(loadControllerCode, context, { filename: "static/player_load_controller.js" });

            (async () => {
                const loading = [];
                const statuses = [];
                let clearedPendingMounts = 0;
                const state = {
                    worldPath: "C:/World",
                    players: [{ player_key: "local", label: "Alex" }],
                    currentServerGuardEpoch: 0,
                    currentServerGuardToken: "new-token",
                };
                const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                    getState: () => state,
                    setState: patch => Object.assign(state, patch),
                    api: {
                        loadPlayer: async () => ({
                            success: true,
                            player: { label: "Alex", exportable: true },
                            inventory: {},
                            ender_chest: {},
                            stats: {},
                            item_availability: { schema_version: 1, classifications: { creative: ["minecraft:bedrock"] } },
                        }),
                    },
                    clearPendingMounts: () => { clearedPendingMounts += 1; },
                    showLoading: message => loading.push(message),
                    hideLoading: () => loading.push("hide"),
                    logStatus: (message, type, options) => statuses.push({ message, type, options }),
                });

                const loaded = await controller.loadPlayer("local", true);

                assert.strictEqual(loaded, true);
                assert.deepStrictEqual(loading, ["Alex wird geladen...", "hide"]);
                assert.strictEqual(state.currentPlayerKey, "local");
                assert.strictEqual(state.itemAvailability.classifications.creative[0], "minecraft:bedrock");
                assert.strictEqual(clearedPendingMounts, 1);
                assert.strictEqual(statuses[0].type, "running");
                assert.strictEqual(statuses.at(-1).type, "info");
                assert.ok(statuses.every(entry => entry.options.key === "player-load"));
            })().catch(error => {
                console.error(error);
                process.exit(1);
            });
            """
        )
    )


def test_frontend_player_load_controller_can_suppress_player_overlay_for_parent_flows() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const viewModelsCode = fs.readFileSync("static/player_view_models.js", "utf8");
            const loadControllerCode = fs.readFileSync("static/player_load_controller.js", "utf8");
            const context = { AbortController, setTimeout, clearTimeout, window: {} };
            vm.runInNewContext(viewModelsCode, context, { filename: "static/player_view_models.js" });
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(loadControllerCode, context, { filename: "static/player_load_controller.js" });

            (async () => {
                const loading = [];
                const state = { worldPath: "C:/World", players: [], currentServerGuardEpoch: 0 };
                const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                    getState: () => state,
                    setState: patch => Object.assign(state, patch),
                    api: {
                        loadPlayer: async () => ({
                            success: true,
                            player: { label: "Fallback" },
                            inventory: {},
                            ender_chest: {},
                            stats: {},
                        }),
                    },
                    showLoading: message => loading.push(message),
                    hideLoading: () => loading.push("hide"),
                });

                await controller.loadPlayer("local", true, { showLoadingOverlay: false });

                assert.deepStrictEqual(loading, []);
                assert.strictEqual(state.currentPlayerKey, "local");
            })().catch(error => {
                console.error(error);
                process.exit(1);
            });
            """
        )
    )


def test_frontend_player_load_marks_online_snapshot_stale_immediately() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { AbortController, setTimeout, clearTimeout, window: {} };
            vm.runInNewContext(fs.readFileSync("static/player_view_models.js", "utf8"), context);
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(fs.readFileSync("static/player_load_controller.js", "utf8"), context);

            (async () => {
                const staleReasons = [];
                const renderedStatuses = [];
                const state = {
                    worldPath: "C:/World",
                    players: [{ player_key: "local", label: "Alex" }],
                    currentServerGuardEpoch: 0,
                };
                const response = {
                    success: true,
                    player: { label: "Alex", exportable: true },
                    inventory: {},
                    ender_chest: {},
                    stats: {},
                    server_guard_epoch: 8,
                    server_guard_token: "new-token",
                    player_server_guard_epoch: 7,
                    player_server_guard_token: "old-token",
                    server_guard_stale: true,
                    server_guard_stale_reason: "Server war beim Laden online.",
                    write_gate: {
                        allowed: false,
                        server_status: { status: "online" },
                    },
                };
                const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                    appConfig: { require_server_offline: true },
                    getState: () => state,
                    setState: patch => Object.assign(state, patch),
                    api: { loadPlayer: async () => response },
                    markLoadedPlayerStale: reason => staleReasons.push(reason),
                    renderServerStatus: payload => renderedStatuses.push(payload),
                });

                await controller.loadPlayer("local", true, { showLoadingOverlay: false });

                assert.strictEqual(state.currentServerGuardEpoch, 8);
                assert.strictEqual(state.currentPlayerServerGuardEpoch, 7);
                assert.strictEqual(state.currentPlayerServerGuardToken, "old-token");
                assert.deepStrictEqual(staleReasons, ["Server war beim Laden online."]);
                assert.strictEqual(renderedStatuses.length, 1);
                assert.strictEqual(renderedStatuses[0], response);
            })().catch(error => {
                console.error(error);
                process.exit(1);
            });
            """
        )
    )


def test_frontend_player_load_carries_client_status_request_order() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { AbortController, setTimeout, clearTimeout, window: {} };
            vm.runInNewContext(fs.readFileSync("static/player_view_models.js", "utf8"), context);
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(fs.readFileSync("static/player_load_controller.js", "utf8"), context);

            (async () => {
                const renderedStatuses = [];
                const state = {
                    worldPath: "C:/World",
                    players: [{ player_key: "local", label: "Alex" }],
                    currentServerGuardEpoch: 5,
                    currentServerStatusRevision: 12,
                };
                const response = {
                    success: true,
                    player: { label: "Alex", exportable: true },
                    inventory: {},
                    ender_chest: {},
                    stats: {},
                    server_guard_epoch: 5,
                    player_server_guard_epoch: 5,
                    server_status_revision: 11,
                    write_gate: {
                        allowed: false,
                        server_status_revision: 11,
                        server_status: { status: "online", server_status_revision: 11 },
                    },
                };
                const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                    getState: () => state,
                    setState: patch => Object.assign(state, patch),
                    api: { loadPlayer: async () => response },
                    beginServerStatusRequest: () => 7,
                    renderServerStatus: (payload, options) => renderedStatuses.push({ payload, options }),
                });

                await controller.loadPlayer("local", true, { showLoadingOverlay: false });

                assert.strictEqual(state.currentServerStatusRevision, 12);
                assert.strictEqual(renderedStatuses.length, 1);
                assert.strictEqual(renderedStatuses[0].payload, response);
                assert.strictEqual(renderedStatuses[0].options.requestOrder, 7);
            })().catch(error => {
                console.error(error);
                process.exit(1);
            });
            """
        )
    )


def test_frontend_player_load_accepts_fresh_token_after_backend_epoch_reset() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { AbortController, setTimeout, clearTimeout, window: {} };
            vm.runInNewContext(fs.readFileSync("static/player_view_models.js", "utf8"), context);
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(fs.readFileSync("static/player_load_controller.js", "utf8"), context);

            (async () => {
                const staleReasons = [];
                const state = {
                    worldPath: "C:/World",
                    players: [{ player_key: "local", label: "Alex" }],
                    currentServerGuardEpoch: 50,
                    currentServerGuardToken: "old-process-token",
                };
                const response = {
                    success: true,
                    player: { label: "Alex", exportable: true },
                    inventory: {},
                    ender_chest: {},
                    stats: {},
                    server_guard_epoch: 1,
                    player_server_guard_epoch: 1,
                    server_guard_token: "new-process-token",
                    player_server_guard_token: "new-process-token",
                    write_gate: {
                        allowed: true,
                        server_guard_token: "new-process-token",
                        server_status: { status: "offline" },
                    },
                };
                const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                    appConfig: { require_server_offline: true },
                    getState: () => state,
                    setState: patch => Object.assign(state, patch),
                    api: { loadPlayer: async () => response },
                    renderServerStatus: payload => {
                        state.currentServerGuardToken = payload.server_guard_token;
                        return true;
                    },
                    markLoadedPlayerStale: reason => staleReasons.push(reason),
                });

                await controller.loadPlayer("local", true, { showLoadingOverlay: false });

                assert.strictEqual(state.currentServerGuardEpoch, 50);
                assert.strictEqual(state.currentPlayerServerGuardEpoch, 1);
                assert.strictEqual(state.currentPlayerServerGuardToken, "new-process-token");
                assert.deepStrictEqual(staleReasons, []);
            })().catch(error => {
                console.error(error);
                process.exit(1);
            });
            """
        )
    )


def test_frontend_player_load_controller_ignores_out_of_order_player_response() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const viewModelsCode = fs.readFileSync("static/player_view_models.js", "utf8");
            const loadControllerCode = fs.readFileSync("static/player_load_controller.js", "utf8");
            const context = { AbortController, setTimeout, clearTimeout, window: {} };
            vm.runInNewContext(viewModelsCode, context, { filename: "static/player_view_models.js" });
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(loadControllerCode, context, { filename: "static/player_load_controller.js" });

            function deferred() {
                let resolve;
                const promise = new Promise(done => { resolve = done; });
                return { promise, resolve };
            }

            (async () => {
                const requests = { a: deferred(), b: deferred() };
                const state = {
                    worldPath: "C:/World",
                    players: [
                        { player_key: "a", label: "Alex" },
                        { player_key: "b", label: "Steve" },
                    ],
                    currentServerGuardEpoch: 0,
                };
                const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                    getState: () => state,
                    setState: patch => Object.assign(state, patch),
                    api: { loadPlayer: async (_world, key) => requests[key].promise },
                });

                const loadA = controller.loadPlayer("a", true);
                const loadB = controller.loadPlayer("b", true);
                requests.b.resolve({ success: true, player: { label: "Steve" }, inventory: {}, ender_chest: {}, stats: {} });
                await loadB;
                requests.a.resolve({ success: true, player: { label: "Alex" }, inventory: {}, ender_chest: {}, stats: {} });
                await loadA;

                assert.strictEqual(state.currentPlayerKey, "b");
                assert.strictEqual(state.currentPlayer.label, "Steve");
            })().catch(error => {
                console.error(error);
                process.exit(1);
            });
            """
        )
    )


def test_frontend_player_load_cancellation_replaces_superseded_running_status() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { AbortController, setTimeout, clearTimeout, window: {} };
            vm.runInNewContext(fs.readFileSync("static/player_view_models.js", "utf8"), context);
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(fs.readFileSync("static/player_load_controller.js", "utf8"), context);

            function deferred() {
                let resolve;
                const promise = new Promise(done => { resolve = done; });
                return { promise, resolve };
            }

            (async () => {
                {
                    const request = deferred();
                    const statuses = [];
                    const state = {
                        worldPath: "C:/World",
                        players: [
                            { player_key: "p1", label: "P1" },
                            { player_key: "p2", label: "P2" },
                        ],
                        currentServerGuardEpoch: 0,
                        isDirty: true,
                    };
                    const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                        getState: () => state,
                        setState: patch => Object.assign(state, patch),
                        api: { loadPlayer: async () => request.promise },
                        showConfirmDialog: async () => false,
                        logStatus: (message, type, options) => statuses.push({ message, type, options }),
                    });

                    const first = controller.loadPlayer("p1", true);
                    await Promise.resolve();
                    await controller.loadPlayer("p2");
                    request.resolve({ success: true, player: { label: "P1" }, inventory: {}, ender_chest: {}, stats: {} });
                    await first;

                    assert.strictEqual(statuses[0].type, "running");
                    assert.strictEqual(statuses.at(-1).type, "warning");
                    assert.ok(statuses.at(-1).message.includes("Spielerwechsel abgebrochen"));
                    assert.strictEqual(statuses.at(-1).options.key, "player-load");
                }

                {
                    const request = deferred();
                    const statuses = [];
                    const state = { worldPath: "C:/World", players: [], isDirty: false };
                    const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                        getState: () => state,
                        setState: patch => Object.assign(state, patch),
                        api: { listPlayers: async () => request.promise },
                        showConfirmDialog: async () => false,
                        logStatus: (message, type, options) => statuses.push({ message, type, options }),
                    });

                    const first = controller.loadPlayersList(false);
                    await Promise.resolve();
                    state.isDirty = true;
                    await controller.loadPlayersList(false);
                    request.resolve({ success: true, players: [] });
                    await first;

                    assert.strictEqual(statuses[0].type, "running");
                    assert.strictEqual(statuses.at(-1).type, "warning");
                    assert.ok(statuses.at(-1).message.includes("Spielerliste abgebrochen"));
                    assert.strictEqual(statuses.at(-1).options.key, "player-load");
                }

                {
                    const statuses = [];
                    const state = { worldPath: "C:/World", players: [], isDirty: true };
                    const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                        elements: { worldPathInput: { value: "C:/OtherWorld" } },
                        getState: () => state,
                        setState: patch => Object.assign(state, patch),
                        showConfirmDialog: async () => false,
                        logStatus: (message, type, options) => statuses.push({ message, type, options }),
                    });

                    await controller.loadWorldFromInput();
                    assert.strictEqual(statuses.at(-1).type, "warning");
                    assert.ok(statuses.at(-1).message.includes("Weltwechsel abgebrochen"));
                    assert.strictEqual(statuses.at(-1).options.key, "player-load");
                }
            })().catch(error => {
                console.error(error);
                process.exit(1);
            });
            """
        )
    )


def test_frontend_player_list_refresh_ignores_previous_world_response() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const viewModelsCode = fs.readFileSync("static/player_view_models.js", "utf8");
            const loadControllerCode = fs.readFileSync("static/player_load_controller.js", "utf8");
            const context = { AbortController, setTimeout, clearTimeout, window: {} };
            vm.runInNewContext(viewModelsCode, context, { filename: "static/player_view_models.js" });
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(loadControllerCode, context, { filename: "static/player_load_controller.js" });

            function deferred() {
                let resolve;
                const promise = new Promise(done => { resolve = done; });
                return { promise, resolve };
            }

            (async () => {
                const requests = { A: deferred(), B: deferred() };
                const state = { worldPath: "A", players: [] };
                const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                    getState: () => state,
                    setState: patch => Object.assign(state, patch),
                    api: { listPlayers: async world => requests[world].promise },
                });

                const loadA = controller.loadPlayersList(false);
                state.worldPath = "B";
                const loadB = controller.loadPlayersList(false);
                requests.B.resolve({ success: true, players: [{ player_key: "b", label: "B", editable: false }] });
                await loadB;
                requests.A.resolve({ success: true, players: [{ player_key: "a", label: "A", editable: false }] });
                await loadA;

                assert.strictEqual(state.worldPath, "B");
                assert.strictEqual(state.players.length, 1);
                assert.strictEqual(state.players[0].player_key, "b");
            })().catch(error => {
                console.error(error);
                process.exit(1);
            });
            """
        )
    )


def test_world_open_renders_each_player_selection_once() -> None:
    run_node(r"""
        const assert = require("node:assert/strict"), fs = require("fs"), vm = require("vm");
        const document = { createElement: () => ({ dataset: {}, addEventListener() {}, classList: { add() {} } }) };
        const context = { AbortController, window: {}, document };
        for (const name of ["player_view_models", "player_load_controller"]) {
            vm.runInNewContext(fs.readFileSync(`static/${name}.js`, "utf8"), context);
        }
        (async () => {
            for (const scenario of ["empty", "export", "many", "single", "failed", "aborted"]) {
                const players = Array.from({ length: scenario === "many" ? 150 : scenario === "empty" ? 0 : 1 },
                    (_, i) => ({ player_key: "p" + i, label: "Player " + i, editable: scenario !== "export", exportable: true }));
                const state = { worldPath: "world" };
                const analyses = [], rows = [], iconLoads = [];
                const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                    elements: { playersList: { appendChild: row => rows.push(row.dataset.playerKey) } },
                    loadLocalIconIndex: () => iconLoads.push(state.worldPath),
                    getState: () => state,
                    setState: patch => Object.assign(state, patch),
                    renderWorldAnalysis: () => analyses.push(state.currentPlayerKey),
                    api: {
                        listPlayers: async () => ({ success: true, players }),
                        loadPlayer: async () => {
                            if (scenario === "aborted") throw Object.assign(new Error(), { name: "AbortError" });
                            return { success: scenario !== "failed", player: players[0] };
                        },
                    },
                });
                assert.equal(await controller.loadWorldFromInput(), !["failed", "aborted"].includes(scenario), scenario);
                assert.deepEqual(iconLoads, ["world"], scenario);
                // A successful automatic selection changes the active row. Failure and
                // cancellation must leave the new world's unselected list in place.
                assert.deepEqual(analyses, scenario === "single" ? ["", "p0"] : [""], scenario);
                assert.deepEqual(rows, scenario === "single" ? ["p0", "p0"] : players.map(p => p.player_key), scenario);
            }
        })().catch(error => { console.error(error); process.exitCode = 1; });
    """)


def test_world_switch_clears_old_player_before_loading_new_world_player() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { AbortController, setTimeout, clearTimeout, window: {}, console: { error() {} } };
            for (const name of ["player_view_models", "player_load_controller"]) {
                vm.runInNewContext(fs.readFileSync(`static/${name}.js`, "utf8"), context);
            }
            (async () => {
                for (const scenario of ["player-error", "player-connection-error", "success", "cancel", "world-error"]) {
                    const state = {
                        worldPath: "world-A", currentPlayerKey: "local", currentPlayerRevision: "revision-A",
                        inventory: { 0: { count: 7 } }, isDirty: true,
                    };
                    let playerReads = 0;
                    const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                        elements: { worldPathInput: { value: "world-B" } },
                        getState: () => state,
                        setState: patch => Object.assign(state, patch),
                        showConfirmDialog: async () => scenario !== "cancel",
                        api: {
                            listPlayers: async () => ({
                                success: scenario !== "world-error",
                                players: [{ player_key: "local", editable: true }],
                            }),
                            loadPlayer: async world => {
                                playerReads++;
                                assert.strictEqual(world, "world-B");
                                assert.strictEqual(state.currentPlayerKey, "");
                                assert.strictEqual(state.currentPlayerRevision, "");
                                assert.strictEqual(Object.keys(state.inventory).length, 0);
                                assert.strictEqual(state.isDirty, false);
                                if (scenario === "player-connection-error") throw new Error("Disconnected");
                                return { success: scenario === "success", player: { editable: true }, player_revision: "revision-B", inventory: {} };
                            },
                        },
                    });
                    const result = await controller.loadWorldFromInput();
                    assert.strictEqual(result, scenario === "success", scenario);
                    if (["cancel", "world-error"].includes(scenario)) {
                        assert.strictEqual(playerReads, 0);
                        assert.strictEqual(state.worldPath, "world-A");
                        assert.strictEqual(state.currentPlayerRevision, "revision-A");
                        assert.strictEqual(state.inventory[0].count, 7);
                    } else {
                        assert.strictEqual(playerReads, 1);
                        assert.strictEqual(state.worldPath, "world-B");
                        assert.strictEqual(state.currentPlayerRevision, scenario === "success" ? "revision-B" : "");
                    }
                }
            })().catch(error => { console.error(error); process.exit(1); });
            """
        )
    )


def test_frontend_player_load_controller_hides_overlay_after_load_failure() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const viewModelsCode = fs.readFileSync("static/player_view_models.js", "utf8");
            const loadControllerCode = fs.readFileSync("static/player_load_controller.js", "utf8");
            const context = { AbortController, setTimeout, clearTimeout, window: {} };
            vm.runInNewContext(viewModelsCode, context, { filename: "static/player_view_models.js" });
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(loadControllerCode, context, { filename: "static/player_load_controller.js" });

            (async () => {
                const loading = [];
                const errors = [];
                const state = {
                    worldPath: "C:/World",
                    players: [{ player_key: "local", label: "Alex" }],
                    currentPlayerKey: "",
                    currentServerGuardEpoch: 0,
                };
                const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                    getState: () => state,
                    setState: patch => Object.assign(state, patch),
                    api: {
                        loadPlayer: async () => ({ success: false, error: "NBT zu groß" }),
                    },
                    buildErrorMessage: (data, fallback) => `${fallback}: ${data.error}`,
                    renderLoadError: (data, fallback) => errors.push({ data, fallback }),
                    showLoading: message => loading.push(message),
                    hideLoading: () => loading.push("hide"),
                });

                const loaded = await controller.loadPlayer("local", true);

                assert.strictEqual(loaded, false);
                assert.deepStrictEqual(loading, ["Alex wird geladen...", "hide"]);
                assert.strictEqual(state.currentPlayerKey, "");
                assert.strictEqual(errors[0].fallback, "Spieler konnte nicht geladen werden.");
            })().catch(error => {
                console.error(error);
                process.exit(1);
            });
            """
        )
    )


def test_frontend_player_load_controller_uses_shared_icon_status_when_loading_players() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const viewModelsCode = fs.readFileSync("static/player_view_models.js", "utf8");
            const loadControllerCode = fs.readFileSync("static/player_load_controller.js", "utf8");
            const context = { AbortController, setTimeout, clearTimeout, window: {} };
            vm.runInNewContext(viewModelsCode, context, { filename: "static/player_view_models.js" });
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(loadControllerCode, context, { filename: "static/player_load_controller.js" });

            (async () => {
                for (const readOnly of [false, true]) {
                    const iconLoads = [];
                    const state = {
                        worldPath: "C:/World",
                        players: [{ player_key: "local", label: "Alex" }],
                        currentServerGuardEpoch: 0,
                    };
                    const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
                        appConfig: { read_only: readOnly },
                        getState: () => state,
                        setState: patch => Object.assign(state, patch),
                        api: {
                            loadPlayer: async () => ({
                                success: true,
                                player: { label: "Alex", exportable: true },
                                inventory: {},
                                ender_chest: {},
                                stats: {},
                            }),
                        },
                        loadLocalIconIndex: options => iconLoads.push(options),
                        exportBlocked: () => true,
                    });

                    await controller.loadPlayer("local", true, { showLoadingOverlay: false });

                    assert.deepStrictEqual(JSON.parse(JSON.stringify(iconLoads)), [{ rescan: false }]);
                }
            })().catch(error => {
                console.error(error);
                process.exit(1);
            });
            """
        )
    )
