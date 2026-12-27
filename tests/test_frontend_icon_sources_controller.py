import textwrap

from tests.node_runner import run_node


def test_status_failure_hides_download_hints_and_preserves_existing_icon_data() -> None:
    run_node(r"""
        (async () => {
            const assert = require('node:assert/strict');
            const vm = require('node:vm');
            const fs = require('node:fs');
            const context = {window: {}, console};
            vm.runInNewContext(fs.readFileSync('static/icon_sources_controller.js', 'utf8'), context);
            const hint = {style: {}, innerHTML: '', querySelector() {return null;}};
            const empty = {style: {}};
            const applied = [], errors = [], requests = [];
            const responses = [
                {success: false, status: 'unavailable', error: 'Icon-Status: Permission denied'},
                {success: true, count: 1, icons: {apple: 'existing'}, missing_banner_patterns: []},
            ];
            const controller = context.window.MCBEIconSourcesController.createIconSourcesController({
                elements: {hintBanner: hint, emptyStateHint: empty},
                fetchImpl: async url => {requests.push(url); return responses.shift();},
                parseJsonResponse: async data => data,
                isInventoryOpen: () => true,
                onIconData: data => applied.push(data),
                onIconStatusUnavailable: error => errors.push(error.message),
                consoleObj: {warn() {}},
            });
            controller.applyIconIndexData({success: true, count: 0, icons: {custom: 'preserved'}});
            assert.match(hint.innerHTML, /Vanilla-Icons laden/);
            await controller.loadLocalIconIndex();
            assert.equal(hint.style.display, 'none');
            assert.equal(empty.style.display, 'none');
            assert.equal(applied.length, 1);
            assert.deepEqual(errors, ['Icon-Status: Permission denied']);
            await controller.loadLocalIconIndex();
            assert.equal(applied.length, 2);
            assert.equal(applied[1].icons.apple, 'existing');
            assert.deepEqual(requests, ['/api/icons/status?world_path=', '/api/icons/status?world_path=']);
        })().catch(error => {console.error(error); process.exit(1);});
    """)


def test_populated_icons_show_missing_banner_hint_and_respect_read_only_controls() -> None:
    run_node(r"""
        const assert = require('node:assert/strict');
        const vm = require('node:vm');
        const fs = require('node:fs');
        const context = {window: {}, console};
        vm.runInNewContext(fs.readFileSync('static/icon_sources_controller.js', 'utf8'), context);
        for (const readOnly of [true, false]) {
            const hint = {style: {}, innerHTML: '', querySelector() {return null;}};
            const empty = {style: {}};
            const controller = context.window.MCBEIconSourcesController.createIconSourcesController({
                elements: {hintBanner: hint, emptyStateHint: empty},
                fetchImpl: () => {throw new Error('No request is needed to render the hint');},
                appConfig: {read_only: readOnly}, isInventoryOpen: () => true,
            });
            controller.applyIconIndexData({count: 1972, missing_banner_patterns: ['illager']});
            assert.equal(empty.style.display, 'none');
            assert.equal(hint.style.display, '');
            assert.match(hint.innerHTML, /Bannermuster fehlen/);
            assert.doesNotMatch(hint.innerHTML, /Integrierte Item-Icons aktiv/);
            assert.equal(/disabled title/.test(hint.innerHTML), readOnly);
            controller.applyIconIndexData({count: 1972, missing_banner_patterns: []});
            assert.equal(hint.style.display, 'none');
            controller.applyIconIndexData({count: 0, missing_banner_patterns: ['base']});
            assert.match(hint.innerHTML, /Integrierte Item-Icons aktiv/);
        }
    """)


def test_missing_banner_faces_remain_visible_in_icon_status_and_diagnostics() -> None:
    run_node(r"""
        const assert = require('node:assert/strict');
        const vm = require('node:vm');
        const fs = require('node:fs');
        const context = {window: {}, console};
        for (const name of ['data_source_view', 'icon_manager_view']) {
            vm.runInNewContext(fs.readFileSync(`static/${name}.js`, 'utf8'), context);
        }
        const summary = {count: 1972, warnings: [], health: {status: 'ok', warning_count: 0}, missing_banner_patterns: ['illager']};
        const before = JSON.stringify(summary);
        const status = context.window.MCBEDataSourceView.iconStateSummary(summary);
        assert.equal(status.rank, 1);
        assert.match(status.detail, /Bannermuster fehlen/);
        const view = context.window.MCBEIconManagerView;
        assert.match(view.iconManagerHtml(summary), /bereit mit Einschränkungen/);
        assert.match(view.iconManagerHtml(summary), /Bannermuster fehlen/);
        assert.match(view.iconManagerSummaryText(summary), /Bannermuster fehlen/);
        assert.equal(JSON.stringify(summary), before);
        summary.missing_banner_patterns = [];
        assert.equal(context.window.MCBEDataSourceView.iconStateSummary(summary).rank, 0);
        assert.doesNotMatch(view.iconManagerHtml(summary), /Bannermuster fehlen/);
    """)


def test_icon_load_ignores_stale_success_and_failure_in_every_world_context() -> None:
    run_node(
        textwrap.dedent(r"""
        (async () => {
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { window: {}, console };
            vm.runInNewContext(fs.readFileSync("static/icon_sources_controller.js", "utf8"), context);
            for (const nextWorld of ["A", "B", ""]) {
                for (const failure of [false, true]) {
                    let world = "A";
                    const pending = [], applied = [], unavailable = [];
                    const controller = context.window.MCBEIconSourcesController.createIconSourcesController({
                        fetchImpl: (url, options) => new Promise((resolve, reject) => pending.push({url, options, resolve, reject})),
                        parseJsonResponse: async data => data,
                        withCsrf: () => ({}),
                        getWorldPath: () => world,
                        onIconData: ({ data }) => applied.push(data.marker),
                        onIconStatusUnavailable: error => unavailable.push(error),
                    });
                    const older = controller.loadLocalIconIndex({ rescan: true, throwOnError: true });
                    world = nextWorld;
                    const newer = controller.loadLocalIconIndex({ rescan: true });
                    pending[1].resolve({ success: true, marker: "current", icons: {} });
                    await newer;
                    if (failure) pending[0].reject(new Error("old request failed"));
                    else pending[0].resolve({ success: true, marker: "old", icons: {} });
                    assert.strictEqual(await older, null);
                    assert.deepStrictEqual(applied, ["current"]);
                    assert.deepStrictEqual(unavailable, []);
                    assert.strictEqual(JSON.parse(pending[0].options.body).world_path, "A");
                    assert.strictEqual(JSON.parse(pending[1].options.body).world_path, nextWorld);
                }
            }
            // Leaving a world invalidates its result even before a new player
            // has loaded far enough to request icons.
            let world = "A", resolve, applied = false;
            const controller = context.window.MCBEIconSourcesController.createIconSourcesController({
                fetchImpl: () => new Promise(done => { resolve = done; }),
                parseJsonResponse: async data => data, withCsrf: () => ({}),
                getWorldPath: () => world, onIconData: () => { applied = true; },
            });
            const request = controller.loadLocalIconIndex();
            world = "B";
            resolve({ success: true, icons: {} });
            assert.strictEqual(await request, null);
            assert.strictEqual(applied, false);

            // A failed refresh may keep this world's good index, never a previous world's.
            let current;
            const packs = context.window.MCBEIconSourcesController.createIconSourcesController({
                getWorldPath: () => world,
                fetchImpl: async () => { throw new Error("offline"); },
                onIconData: data => { current = data; },
                consoleObj: { warn() {} },
            });
            packs.applyIconIndexData({ icons: { stone: {} }, banner_patterns: { base: {} } });
            await packs.loadLocalIconIndex();
            assert.ok(current.icons.stone && current.summary.banner_patterns.base);
            world = "C";
            const failed = packs.loadLocalIconIndex();
            assert.deepEqual(Object.keys(current.icons), []);
            assert.ok(!current.summary.banner_patterns);
            await failed;
            assert.deepEqual(Object.keys(current.icons), []);
        })().catch(error => { console.error(error); process.exitCode = 1; });
    """)
    )


def test_local_icon_validity_warns_about_damage_without_requiring_legacy_updates() -> None:
    run_node(r"""
        const assert = require('node:assert/strict');
        const vm = require('node:vm');
        const fs = require('node:fs');
        const context = {window: {}, console};
        for (const name of ['data_source_view', 'icon_manager_view']) {
            vm.runInNewContext(fs.readFileSync(`static/${name}.js`, 'utf8'), context);
        }
        for (const state of ['current', 'unverified', 'stale', 'damaged']) {
            const data = {count: 1, sources: [], missing_banner_patterns: [], vanilla_cache: {state}};
            const warning = ['stale', 'damaged'].includes(state);
            const status = context.window.MCBEDataSourceView.iconStateSummary(data);
            assert.equal(status.rank, warning ? 1 : 0);
            const html = context.window.MCBEIconManagerView.iconManagerHtml(data);
            if (warning) {
                assert.match(status.detail, /Aktualität/);
                assert.match(html, /bereit mit Einschränkungen/);
                assert.match(html, /Aktualität/);
            } else {
                assert.doesNotMatch(html, /bereit mit Einschränkungen/);
            }
        }
    """)


def test_icon_mutations_refresh_the_current_world_when_their_response_is_stale() -> None:
    run_node(
        textwrap.dedent(r"""
        (async () => {
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { window: {}, console };
            vm.runInNewContext(fs.readFileSync("static/icon_sources_controller.js", "utf8"), context);
            const actions = [
                controller => controller.addIconSource("pack"),
                controller => controller.removeIconSource("pack"),
                controller => controller.setIconSourceEnabled("pack", false),
                controller => controller.moveIconSource("pack", "up"),
                controller => controller.updateVanillaIcons(),
            ];
            for (const action of actions) {
                for (const mutationFirst of [true, false]) {
                    let world = "A";
                    const pending = [], applied = [];
                    const controller = context.window.MCBEIconSourcesController.createIconSourcesController({
                        fetchImpl: (url, options) => new Promise(resolve => pending.push({ url, options, resolve })),
                        parseJsonResponse: async data => data, withCsrf: () => ({}),
                        getWorldPath: () => world, onIconData: ({ data }) => applied.push(data.marker),
                    });
                    const first = mutationFirst ? action(controller) : controller.loadLocalIconIndex();
                    await new Promise(setImmediate);
                    if (mutationFirst) world = "B";
                    const second = mutationFirst ? controller.loadLocalIconIndex({ rescan: true }) : action(controller);
                    await new Promise(setImmediate);
                    const mutationRequest = pending.find(request =>
                        request.url.startsWith("/api/icons/sources/") || request.url === "/api/icons/vanilla/update");
                    assert.strictEqual(JSON.parse(mutationRequest.options.body).world_path, "A");
                    pending[1].resolve({ success: true, marker: "current", icons: {} });
                    await second;
                    pending[0].resolve({ success: true, marker: "stale", icons: {} });
                    await new Promise(setImmediate);
                    if (mutationFirst) {
                        // The source change really happened. Refresh its result
                        // for B without ever displaying A's stale icon index.
                        assert.deepStrictEqual(applied, ["current"]);
                        assert.strictEqual(pending[2].url, "/api/icons/scan");
                        assert.strictEqual(JSON.parse(pending[2].options.body).world_path, "B");
                        pending[2].resolve({ success: true, marker: "refreshed", icons: {} });
                    }
                    await first;
                    assert.deepStrictEqual(applied, mutationFirst ? ["current", "refreshed"] : ["current"]);
                }
            }
        })().catch(error => { console.error(error); process.exitCode = 1; });
    """)
    )


def test_icon_status_binds_the_selected_world_and_encodes_its_path() -> None:
    run_node(
        textwrap.dedent(r"""
        (async () => {
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { window: {}, console };
            vm.runInNewContext(fs.readFileSync("static/icon_sources_controller.js", "utf8"), context);
            for (const world of ["C:/Welten/A & B #1/Überwelt", ""]) {
                const requested = [];
                const controller = context.window.MCBEIconSourcesController.createIconSourcesController({
                    appConfig: { read_only: true },
                    getSelectedWorldPath: () => world,
                    fetchImpl: async url => { requested.push(url); return { success: true, icons: {} }; },
                    parseJsonResponse: async data => data,
                });
                await controller.loadLocalIconIndex({ rescan: true });
                assert.strictEqual(requested.length, 1);
                const url = new URL(requested[0], "http://localhost");
                assert.strictEqual(url.pathname, "/api/icons/status");
                assert.strictEqual(url.searchParams.get("world_path"), world);
            }
        })().catch(error => { console.error(error); process.exitCode = 1; });
    """)
    )


def test_stale_icon_mutation_reports_a_failed_refresh_instead_of_success() -> None:
    run_node(
        textwrap.dedent(r"""
        (async () => {
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { window: {}, console };
            vm.runInNewContext(fs.readFileSync("static/icon_sources_controller.js", "utf8"), context);
            const actions = [
                controller => controller.addIconSource("pack"),
                controller => controller.removeIconSource("pack"),
                controller => controller.setIconSourceEnabled("pack", false),
                controller => controller.moveIconSource("pack", "up"),
                controller => controller.updateVanillaIcons(),
            ];
            for (const action of actions) {
                let world = "A";
                const pending = [], toasts = [], unavailable = [];
                const controller = context.window.MCBEIconSourcesController.createIconSourcesController({
                    fetchImpl: (url, options) => new Promise(resolve => pending.push({ url, options, resolve })),
                    parseJsonResponse: async data => data, withCsrf: () => ({}),
                    getWorldPath: () => world,
                    showToast: (message, type) => toasts.push({ message, type }),
                    onIconStatusUnavailable: error => unavailable.push(error.message),
                    consoleObj: { warn() {}, error() {} },
                });
                const mutation = action(controller);
                await new Promise(setImmediate);
                world = "B";
                const newer = controller.loadLocalIconIndex({ rescan: true });
                pending[1].resolve({ success: true, icons: {} });
                await newer;
                pending[0].resolve({ success: true, icons: {} });
                await new Promise(setImmediate);
                assert.strictEqual(pending[2].url, "/api/icons/scan");
                pending[2].resolve({ success: false, error: "Icon-Scan fehlgeschlagen." });
                await mutation;
                assert.deepStrictEqual(unavailable, ["Icon-Scan fehlgeschlagen."]);
                assert.deepStrictEqual(toasts, [{ message: action === actions.at(-1)
                    ? 'Icon-Prüfung unvollständig. Details prüfen.' : 'Icon-Scan fehlgeschlagen.', type: 'error' }]);
            }
        })().catch(error => { console.error(error); process.exitCode = 1; });
    """)
    )


def test_frontend_icon_sources_controller_loads_applies_and_renders() -> None:
    run_node(
        textwrap.dedent(
            r"""
            (async () => {
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const code = fs.readFileSync("static/icon_sources_controller.js", "utf8");
            const context = { window: {}, console };
            vm.runInNewContext(code, context, { filename: "static/icon_sources_controller.js" });

            const panel = {
                innerHTML: "",
                querySelector() { return null; },
                querySelectorAll() { return []; },
            };
            const calls = [];
            const controller = context.window.MCBEIconSourcesController.createIconSourcesController({
                elements: { panel },
                fetchImpl: async url => {
                    calls.push({ url });
                    return { ok: true, headers: { get: () => "application/json" }, text: async () => "{}" };
                },
                parseJsonResponse: async () => ({
                    success: true,
                    icons: { "minecraft:apple": "/icons/apple.png" },
                    count: 1,
                    sources: [],
                    cache: { state: "hit" },
                    health: { existing_sources: 1, enabled_sources: 1 },
                }),
                withCsrf: () => ({ "Content-Type": "application/json", "X-CSRF-Token": "token" }),
                iconManagerView: {
                    iconManagerHtml(summary) { return `count:${summary.count}`; },
                    iconManagerSummaryText(summary) { return `summary:${summary.count}`; },
                },
                onIconData: payload => calls.push({ payload }),
                onIconDataApplied: () => calls.push({ applied: true }),
            });

            await controller.loadLocalIconIndex();
            assert.strictEqual(panel.innerHTML, "count:1");
            assert.deepStrictEqual(calls.find(call => call.payload).payload.icons, { "minecraft:apple": "/icons/apple.png" });
            assert.strictEqual(calls.find(call => call.payload).payload.summary.count, 1);
            assert.ok(calls.some(call => call.applied));
            assert.ok(calls.some(call => call.url === "/api/icons/status?world_path="));
            })();
            """
        )
    )


def test_frontend_icon_sources_controller_reports_unavailable_status_without_fake_empty_result() -> None:
    run_node(
        textwrap.dedent(
            r"""
            (async () => {
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const code = fs.readFileSync("static/icon_sources_controller.js", "utf8");
            const context = { window: {}, console: { warn() {} } };
            vm.runInNewContext(code, context, { filename: "static/icon_sources_controller.js" });

            const calls = [];
            const controller = context.window.MCBEIconSourcesController.createIconSourcesController({
                fetchImpl: async () => ({}),
                parseJsonResponse: async () => { throw new Error("Statusdienst nicht erreichbar"); },
                withCsrf: () => ({}),
                iconManagerView: {
                    iconManagerHtml() { return ""; },
                    iconManagerSummaryText() { return ""; },
                },
                onIconData: payload => calls.push({ payload }),
                onIconStatusUnavailable: error => calls.push({ unavailable: error.message }),
            });

            await controller.loadLocalIconIndex();
            assert.deepStrictEqual(calls, [{ unavailable: "Statusdienst nicht erreichbar" }]);
            await assert.rejects(
                controller.loadLocalIconIndex({ throwOnError: true }),
                /Statusdienst nicht erreichbar/,
            );
            assert.strictEqual(calls.filter(call => call.unavailable).length, 2);
            assert.ok(!calls.some(call => call.payload));
            })();
            """
        )
    )


def test_frontend_icon_sources_controller_wires_source_actions_and_move() -> None:
    run_node(
        textwrap.dedent(
            r"""
            (async () => {
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const code = fs.readFileSync("static/icon_sources_controller.js", "utf8");
            const context = { window: {}, console };
            vm.runInNewContext(code, context, { filename: "static/icon_sources_controller.js" });

            function element() {
                return {
                    listeners: {},
                    addEventListener(type, fn) { this.listeners[type] = fn; },
                };
            }

            const calls = [];
            const loading = [];
            const addButton = element();
            const rescanButton = element();
            const sourcePathInput = element();
            sourcePathInput.value = "C:/packs/main.mcpack";
            const panel = {
                innerHTML: "",
                querySelector() { return null; },
                querySelectorAll(selector) {
                    if (selector === ".icon-source-move") {
                        return [{
                            dataset: { path: "C:/packs/main.mcpack", direction: "down" },
                            addEventListener(type, fn) { calls.push({ moveListener: type, fn }); },
                        }];
                    }
                    return [];
                },
            };
            const controller = context.window.MCBEIconSourcesController.createIconSourcesController({
                elements: { panel, sourcePathInput, addButton, rescanButton },
                fetchImpl: async (url, options = {}) => {
                    calls.push({ url, options });
                    return { ok: true, headers: { get: () => "application/json" }, text: async () => "{}" };
                },
                parseJsonResponse: async () => ({ success: true, icons: {}, count: 2, sources: [] }),
                withCsrf: () => ({ "Content-Type": "application/json", "X-CSRF-Token": "token" }),
                iconManagerView: {
                    iconManagerHtml(summary) { return `count:${summary.count}`; },
                    iconManagerSummaryText(summary) { return `summary:${summary.count}`; },
                },
                showToast: (message, type) => calls.push({ toast: message, type }),
                showLoading: message => loading.push(["show", message]),
                hideLoading: () => loading.push(["hide"]),
            });

            controller.wire();
            await addButton.listeners.click();
            assert.ok(calls.some(call => call.url === "/api/icons/sources/add"));
            assert.strictEqual(sourcePathInput.value, "");

            loading.length = 0;
            await rescanButton.listeners.click();
            assert.ok(calls.some(call => call.url === "/api/icons/scan"));
            assert.ok(calls.some(call => call.toast === "Icon-Scan abgeschlossen: 2 Icons."));
            assert.deepStrictEqual(loading, [
                ["show", "Icon-Quellen werden erneut gescannt..."],
                ["hide"],
            ]);
            assert.strictEqual(rescanButton.disabled, false);

            await calls.find(call => call.moveListener === "click").fn();
            const moveCall = calls.find(call => call.url === "/api/icons/sources/move");
            assert.ok(moveCall);
            assert.strictEqual(JSON.parse(moveCall.options.body).direction, "down");
            })();
            """
        )
    )


def test_frontend_icon_rescan_reports_failure_instead_of_stale_success() -> None:
    run_node(
        textwrap.dedent(
            r"""
            (async () => {
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const code = fs.readFileSync("static/icon_sources_controller.js", "utf8");
            const context = { window: {}, console };
            vm.runInNewContext(code, context, { filename: "static/icon_sources_controller.js" });

            const rescanButton = {
                disabled: false,
                listeners: {},
                addEventListener(type, fn) { this.listeners[type] = fn; },
            };
            const toasts = [];
            const loading = [];
            const controller = context.window.MCBEIconSourcesController.createIconSourcesController({
                elements: { rescanButton },
                fetchImpl: async () => ({ ok: false }),
                parseJsonResponse: async () => ({ success: false, error: "LevelDB-Scan fehlgeschlagen." }),
                withCsrf: () => ({ "Content-Type": "application/json" }),
                iconManagerView: {
                    iconManagerHtml() { return ""; },
                    iconManagerSummaryText() { return ""; },
                },
                showToast: (message, type) => toasts.push({ message, type }),
                showLoading: message => loading.push(["show", message]),
                hideLoading: () => loading.push(["hide"]),
                consoleObj: { warn() {}, error() {} },
            });

            controller.applyIconIndexData({ success: true, count: 7, icons: {} });
            controller.wire();
            await rescanButton.listeners.click();

            assert.deepStrictEqual(toasts, [
                { message: "LevelDB-Scan fehlgeschlagen.", type: "error" },
            ]);
            assert.deepStrictEqual(loading, [
                ["show", "Icon-Quellen werden erneut gescannt..."],
                ["hide"],
            ]);
            assert.strictEqual(rescanButton.disabled, false);
            })();
            """
        )
    )


def test_frontend_icon_sources_controller_does_not_apply_failed_mutations() -> None:
    run_node(
        textwrap.dedent(
            r"""
            (async () => {
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const code = fs.readFileSync("static/icon_sources_controller.js", "utf8");
            const context = { window: {}, console };
            vm.runInNewContext(code, context, { filename: "static/icon_sources_controller.js" });

            const calls = [];
            const sourcePathInput = { value: "C:/missing" };
            const panel = {
                innerHTML: "before",
                querySelector() { return null; },
                querySelectorAll() { return []; },
            };
            const controller = context.window.MCBEIconSourcesController.createIconSourcesController({
                elements: { panel, sourcePathInput },
                fetchImpl: async () => ({ ok: false, headers: { get: () => "application/json" }, text: async () => "{}" }),
                parseJsonResponse: async () => ({ success: false, error: "Pfad fehlt." }),
                withCsrf: () => ({ "Content-Type": "application/json", "X-CSRF-Token": "token" }),
                iconManagerView: {
                    iconManagerHtml(summary) { return `count:${summary.count}`; },
                    iconManagerSummaryText(summary) { return `summary:${summary.count}`; },
                },
                onIconData: payload => calls.push({ payload }),
                onIconDataApplied: () => calls.push({ applied: true }),
                showToast: (message, type) => calls.push({ toast: message, type }),
            });

            await controller.addIconSource(sourcePathInput.value);
            assert.strictEqual(panel.innerHTML, "before");
            assert.strictEqual(sourcePathInput.value, "C:/missing");
            assert.ok(!calls.some(call => call.payload));
            assert.ok(!calls.some(call => call.applied));
            assert.deepStrictEqual(calls.find(call => call.toast), { toast: "Pfad fehlt.", type: "error" });
            })();
            """
        )
    )


def test_frontend_icon_sources_controller_uses_status_in_read_only_even_when_rescan_requested() -> None:
    run_node(
        textwrap.dedent(
            r"""
            (async () => {
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const code = fs.readFileSync("static/icon_sources_controller.js", "utf8");
            const context = { window: {}, console };
            vm.runInNewContext(code, context, { filename: "static/icon_sources_controller.js" });

            const calls = [];
            const controller = context.window.MCBEIconSourcesController.createIconSourcesController({
                appConfig: { read_only: true },
                fetchImpl: async (url, options = {}) => {
                    calls.push({ url, options });
                    return { ok: true, headers: { get: () => "application/json" }, text: async () => "{}" };
                },
                parseJsonResponse: async () => ({ success: true, icons: {}, count: 0, sources: [] }),
                withCsrf: () => ({ "Content-Type": "application/json", "X-CSRF-Token": "token" }),
                iconManagerView: {
                    iconManagerHtml(summary) { return `count:${summary.count}`; },
                    iconManagerSummaryText(summary) { return `summary:${summary.count}`; },
                },
            });

            await controller.loadLocalIconIndex({ rescan: true });

            assert.strictEqual(controller.canRescanIcons(), false);
            assert.ok(calls.some(call => call.url === "/api/icons/status?world_path="));
            assert.ok(!calls.some(call => call.url === "/api/icons/scan"));
            })();
            """
        )
    )


def test_frontend_icon_sources_controller_prefers_central_permissions_model() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const code = fs.readFileSync("static/icon_sources_controller.js", "utf8");
            const context = { window: {}, console };
            vm.runInNewContext(code, context, { filename: "static/icon_sources_controller.js" });

            const create = context.window.MCBEIconSourcesController.createIconSourcesController;
            const view = {
                iconManagerHtml() { return ""; },
                iconManagerSummaryText() { return ""; },
            };

            // Zentrales Permission-Modell gewinnt gegenüber appConfig.
            const blocked = create({
                appConfig: {},
                permissions: () => ({ canRescanIcons: false }),
                fetchImpl: async () => ({}),
                iconManagerView: view,
            });
            assert.strictEqual(blocked.canRescanIcons(), false);

            const allowed = create({
                appConfig: { read_only: true },
                permissions: () => ({ canRescanIcons: true }),
                fetchImpl: async () => ({}),
                iconManagerView: view,
            });
            assert.strictEqual(allowed.canRescanIcons(), true);

            // Ohne injiziertes Modell bleibt der appConfig-Fallback erhalten.
            const fallback = create({ appConfig: { read_only: true }, fetchImpl: async () => ({}), iconManagerView: view });
            assert.strictEqual(fallback.canRescanIcons(), false);
            """
        )
    )


def test_frontend_icon_sources_controller_locks_write_controls_in_read_only() -> None:
    run_node(
        textwrap.dedent(
            r"""
            (async () => {
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const code = fs.readFileSync("static/icon_sources_controller.js", "utf8");
            const context = { window: {}, console };
            vm.runInNewContext(code, context, { filename: "static/icon_sources_controller.js" });

            function element() {
                return {
                    disabled: false,
                    title: "",
                    listeners: {},
                    addEventListener(type, fn) { this.listeners[type] = fn; },
                };
            }

            const addButton = element();
            const pickPackButton = element();
            const pickFolderButton = element();
            const updateVanillaButton = element();
            const sourcePathInput = element();
            const removeButton = element();
            removeButton.dataset = { path: "C:/packs" };
            const panel = {
                innerHTML: "",
                querySelector() { return null; },
                querySelectorAll(selector) {
                    return selector === ".icon-source-remove" ? [removeButton] : [];
                },
            };

            const calls = [];
            const controller = context.window.MCBEIconSourcesController.createIconSourcesController({
                elements: { panel, sourcePathInput, addButton, pickPackButton, pickFolderButton, updateVanillaButton },
                permissions: () => ({ canWriteAppState: false, canRescanIcons: false }),
                fetchImpl: async (url, options = {}) => {
                    calls.push({ url, options });
                    return { ok: true, headers: { get: () => "application/json" }, text: async () => "{}" };
                },
                parseJsonResponse: async () => ({ success: true, icons: {}, count: 0, sources: [] }),
                withCsrf: () => ({ "Content-Type": "application/json" }),
                iconManagerView: {
                    iconManagerHtml() { return ""; },
                    iconManagerSummaryText() { return ""; },
                },
                showToast: (message, type) => calls.push({ toast: message, type }),
            });

            controller.wire();
            assert.strictEqual(controller.canWriteAppState(), false);
            for (const control of [addButton, pickPackButton, pickFolderButton, updateVanillaButton, sourcePathInput]) {
                assert.strictEqual(control.disabled, true);
                assert.ok(control.title.includes("Read-Only"));
            }

            // Per-Quelle-Buttons werden beim Rendern deaktiviert statt verdrahtet.
            controller.renderIconManager({ count: 0 });
            assert.strictEqual(removeButton.disabled, true);
            assert.ok(removeButton.title.includes("Read-Only"));
            assert.strictEqual(removeButton.listeners.click, undefined);

            // Aktionen brechen mit Hinweis ab, ohne das Backend anzusprechen.
            await controller.addIconSource("C:/packs");
            await controller.removeIconSource("C:/packs");
            await controller.setIconSourceEnabled("C:/packs", false);
            await controller.moveIconSource("C:/packs", "up");
            await controller.pickIconSource("pack");
            await controller.updateVanillaIcons();
            assert.ok(!calls.some(call => call.url));
            assert.strictEqual(calls.filter(call => call.toast && call.toast.includes("Read-Only")).length, 6);
            })();
            """
        )
    )


_HINT_BANNER_HARNESS = r"""
    const assert = require("assert");
    const fs = require("fs");
    const vm = require("vm");
    const code = fs.readFileSync("static/icon_sources_controller.js", "utf8");
    const context = { window: {}, console };
    vm.runInNewContext(code, context, { filename: "static/icon_sources_controller.js" });

    function bannerElement() {
        return {
            style: {},
            innerHTML: "",
            buttons: {},
            querySelector(selector) {
                if (!this.innerHTML.includes(selector.slice(1))) return null;
                if (!this.buttons[selector]) {
                    this.buttons[selector] = {
                        listeners: {},
                        addEventListener(type, fn) { this.listeners[type] = fn; },
                    };
                }
                return this.buttons[selector];
            },
        };
    }

    const panel = { innerHTML: "", querySelector() { return null; }, querySelectorAll() { return []; } };
    const iconManagerView = {
        iconManagerHtml(summary) { return `count:${summary.count}`; },
        iconManagerSummaryText(summary) { return `summary:${summary.count}`; },
    };
"""


def test_frontend_icon_hint_banner_shows_and_dismisses_via_workspace() -> None:
    run_node(
        _HINT_BANNER_HARNESS
        + textwrap.dedent(
            r"""
            (async () => {
            const hintBanner = bannerElement();
            const emptyStateHint = { style: {} };
            let workspace = {};
            const controller = context.window.MCBEIconSourcesController.createIconSourcesController({
                elements: { panel, hintBanner, emptyStateHint },
                fetchImpl: async () => ({ ok: true, headers: { get: () => "application/json" }, text: async () => "{}" }),
                parseJsonResponse: async () => ({ success: true, icons: {}, count: 0, sources: [] }),
                withCsrf: () => ({ "Content-Type": "application/json" }),
                iconManagerView,
                loadWorkspace: () => workspace,
                saveWorkspace: patch => { workspace = { ...workspace, ...patch }; return workspace; },
                isInventoryOpen: () => true,
            });

            await controller.loadLocalIconIndex();
            assert.strictEqual(hintBanner.style.display, "");
            assert.ok(hintBanner.innerHTML.includes("btnIconHintVanilla"));
            assert.ok(hintBanner.innerHTML.includes("btnIconHintDismiss"));
            assert.ok(!hintBanner.innerHTML.includes("disabled"));
            assert.strictEqual(emptyStateHint.style.display, "");

            hintBanner.buttons["#btnIconHintDismiss"].listeners.click();
            assert.strictEqual(workspace.icon_hint_dismissed, true);
            assert.strictEqual(hintBanner.style.display, "none");
            assert.strictEqual(hintBanner.innerHTML, "");
            // Der Empty-State-Hinweis bleibt als passiver Tipp sichtbar.
            assert.strictEqual(emptyStateHint.style.display, "");
            })();
            """
        )
    )


def test_frontend_icon_hint_banner_hidden_when_icons_exist_or_inventory_closed() -> None:
    run_node(
        _HINT_BANNER_HARNESS
        + textwrap.dedent(
            r"""
            (async () => {
            // Mit vorhandenen Icons verschwinden Banner und Empty-State-Hinweis.
            const hintBanner = bannerElement();
            const emptyStateHint = { style: {} };
            const withIcons = context.window.MCBEIconSourcesController.createIconSourcesController({
                elements: { panel, hintBanner, emptyStateHint },
                fetchImpl: async () => ({ ok: true, headers: { get: () => "application/json" }, text: async () => "{}" }),
                parseJsonResponse: async () => ({ success: true, icons: { "minecraft:apple": "/i/a.png" }, count: 1, sources: [] }),
                withCsrf: () => ({ "Content-Type": "application/json" }),
                iconManagerView,
                loadWorkspace: () => ({}),
                isInventoryOpen: () => true,
            });
            await withIcons.loadLocalIconIndex();
            assert.strictEqual(hintBanner.style.display, "none");
            assert.strictEqual(emptyStateHint.style.display, "none");

            // Ohne offenes Inventar bleibt der Banner trotz fehlender Icons aus.
            const closedBanner = bannerElement();
            const closedHint = { style: {} };
            const closed = context.window.MCBEIconSourcesController.createIconSourcesController({
                elements: { panel, hintBanner: closedBanner, emptyStateHint: closedHint },
                fetchImpl: async () => ({ ok: true, headers: { get: () => "application/json" }, text: async () => "{}" }),
                parseJsonResponse: async () => ({ success: true, icons: {}, count: 0, sources: [] }),
                withCsrf: () => ({ "Content-Type": "application/json" }),
                iconManagerView,
                loadWorkspace: () => ({}),
                isInventoryOpen: () => false,
            });
            await closed.loadLocalIconIndex();
            assert.strictEqual(closedBanner.style.display, "none");
            assert.strictEqual(closedHint.style.display, "");

            // Bereits abgelehnter Hinweis bleibt dauerhaft aus.
            const dismissedBanner = bannerElement();
            const dismissed = context.window.MCBEIconSourcesController.createIconSourcesController({
                elements: { panel, hintBanner: dismissedBanner },
                fetchImpl: async () => ({ ok: true, headers: { get: () => "application/json" }, text: async () => "{}" }),
                parseJsonResponse: async () => ({ success: true, icons: {}, count: 0, sources: [] }),
                withCsrf: () => ({ "Content-Type": "application/json" }),
                iconManagerView,
                loadWorkspace: () => ({ icon_hint_dismissed: true }),
                isInventoryOpen: () => true,
            });
            await dismissed.loadLocalIconIndex();
            assert.strictEqual(dismissedBanner.style.display, "none");
            })();
            """
        )
    )


def test_frontend_icon_hint_banner_vanilla_button_confirms_and_updates() -> None:
    run_node(
        _HINT_BANNER_HARNESS
        + textwrap.dedent(
            r"""
            (async () => {
            const hintBanner = bannerElement();
            const calls = [];
            let iconCount = 0;
            const controller = context.window.MCBEIconSourcesController.createIconSourcesController({
                elements: { panel, hintBanner },
                fetchImpl: async (url, options = {}) => {
                    calls.push({ url, options });
                    return { ok: true, headers: { get: () => "application/json" }, text: async () => "{}" };
                },
                parseJsonResponse: async () => {
                    if (calls.some(call => call.url === "/api/icons/vanilla/update")) iconCount = 5;
                    return { success: true, icons: {}, count: iconCount, sources: [] };
                },
                withCsrf: () => ({ "Content-Type": "application/json" }),
                iconManagerView,
                loadWorkspace: () => ({}),
                isInventoryOpen: () => true,
                showConfirmDialog: async message => { calls.push({ confirm: message }); return true; },
            });

            await controller.loadLocalIconIndex();
            assert.strictEqual(hintBanner.style.display, "");

            await hintBanner.buttons["#btnIconHintVanilla"].listeners.click();
            assert.ok(calls.some(call => call.confirm && call.confirm.includes("Vanilla-Icons")));
            assert.ok(calls.some(call => call.url === "/api/icons/vanilla/update"));
            // Nach erfolgreichem Laden verschwindet der Banner automatisch.
            assert.strictEqual(hintBanner.style.display, "none");
            })();
            """
        )
    )


def test_vanilla_update_feedback_uses_current_banner_completeness() -> None:
    run_node(
        textwrap.dedent(r"""
        (async () => {
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = { window: {}, console };
            vm.runInNewContext(fs.readFileSync("static/icon_sources_controller.js", "utf8"), context);
            for (const [updatedMissing, currentMissing, switchWorld] of [
                [true, true, false], [false, false, false],
                [true, false, true], [false, true, true],
            ]) {
                let world = "A", resolveUpdate;
                const toasts = [], statuses = [], applied = [];
                const result = missing => ({
                    success: true, icons: { "minecraft:apple": "/apple.png" }, count: 1,
                    missing_banner_patterns: missing ? ["illager"] : [],
                    manifest: { mapped_items: 1, known_items: 1 },
                });
                const controller = context.window.MCBEIconSourcesController.createIconSourcesController({
                    fetchImpl: (url, options) => {
                        if (url === "/api/icons/vanilla/update") return new Promise(resolve => { resolveUpdate = resolve; });
                        assert.strictEqual(url, "/api/icons/scan");
                        assert.strictEqual(JSON.parse(options.body).world_path, "B");
                        return Promise.resolve(result(currentMissing));
                    },
                    parseJsonResponse: async data => data, withCsrf: () => ({}),
                    getWorldPath: () => world,
                    onIconData: ({ summary }) => applied.push(summary),
                    showToast: (message, type) => toasts.push({ message, type }),
                    logStatus: (message, type, options) => statuses.push({ message, type, options }),
                });
                const updating = controller.updateVanillaIcons();
                if (switchWorld) world = "B";
                resolveUpdate(result(updatedMissing));
                assert.strictEqual((await updating).success, true);
                assert.strictEqual(applied.length, 1);
                assert.strictEqual(applied[0].missing_banner_patterns.length > 0, currentMissing);
                assert.strictEqual(toasts.length, 1);
                assert.strictEqual(toasts[0].type, currentMissing ? "warning" : "success");
                assert.strictEqual(statuses.at(-1).type, toasts[0].type);
                assert.strictEqual(statuses.at(-1).options.active, currentMissing);
                if (currentMissing) assert.equal(toasts[0].message, 'Icon-Prüfung unvollständig. Details prüfen.');
            }
        })().catch(error => { console.error(error); process.exitCode = 1; });
        """)
    )


def test_frontend_icon_update_keeps_its_own_output_and_clears_stale_failure_details() -> None:
    run_node(
        textwrap.dedent(
            r"""
            (async () => {
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const code = fs.readFileSync("static/icon_sources_controller.js", "utf8");
            const context = {
                window: {
                    t: text => text === "Vanilla-Icons" ? "Vanilla icons" : text,
                },
                console,
            };
            vm.runInNewContext(code, context, { filename: "static/icon_sources_controller.js" });

            const output = {textContent: ''};
            const result = {textContent: '', dataset: {}};
            const hint = {textContent: '', hidden: true};
            const reason = {textContent: ''}, details = {hidden: true, open: false};
            const feedback = {hidden: true};
            const logDetails = {open: false};
            let response = {success: false, error: 'GitHub request limit reached.',
                hint: 'Try again later', output: '<script>technical HTTP 403</script>'};
            let refreshFails = false;
            let requestFails = false;
            const controller = context.window.MCBEIconSourcesController.createIconSourcesController({
                elements: {updateOutput: output, updateResult: result, updateHint: hint, updateReason: reason, updateDetails: details,
                    updateFeedback: feedback, updateLogDetails: logDetails},
                fetchImpl: async () => {
                    if (requestFails) throw new Error('connection failed');
                    return {ok: true, headers: {get: () => 'application/json'}, text: async () => '{}'};
                },
                parseJsonResponse: async () => response,
                withCsrf: () => ({ "Content-Type": "application/json" }),
                iconManagerView: {
                    iconManagerHtml() { return ""; },
                    iconManagerSummaryText() { return ""; },
                },
                appendUpdateOutput: () => { throw new Error('Item DB output must not be touched'); },
                onIconDataApplied: () => { if (refreshFails) throw new Error('refresh failed'); },
                consoleObj: {error() {}},
            });

            await controller.updateVanillaIcons();

            assert.ok(output.textContent.includes(response.output));
            assert.equal(result.textContent, 'Icon-Prüfung unvollständig. Details prüfen.');
            assert.equal(reason.textContent, response.error);
            assert.equal(details.hidden, false);
            assert.equal(details.open, false);
            assert.equal(hint.textContent, response.hint);
            assert.equal(hint.hidden, false);
            assert.equal(feedback.hidden, false);
            assert.equal(logDetails.open, false);
            response = {success: true, output: 'Icons: 1/1 inventory items mapped', icons: {},
                count: 1, sources: [], manifest: {mapped_items: 1, known_items: 1}};
            await controller.updateVanillaIcons();
            assert.ok(output.textContent.includes(response.output));
            assert.equal(result.dataset.state, 'success');
            assert.equal(hint.textContent, '');
            assert.equal(hint.hidden, true);
            assert.ok(!result.textContent.includes('limit'));
            assert.equal(reason.textContent, '');
            assert.equal(details.hidden, true);
            refreshFails = true;
            await controller.updateVanillaIcons();
            assert.equal(reason.textContent, 'refresh failed');
            assert.equal(details.hidden, false);
            assert.ok(output.textContent.includes(response.output));
            assert.ok(output.textContent.includes('refresh failed'));
            requestFails = true;
            await controller.updateVanillaIcons();
            assert.equal(reason.textContent, 'connection failed');
            assert.equal(result.textContent, 'Icon-Prüfung unvollständig. Details prüfen.');
            assert.ok(!output.textContent.includes(response.output));
            })();
            """
        )
    )


def test_frontend_icon_hint_banner_locks_vanilla_button_in_read_only() -> None:
    run_node(
        _HINT_BANNER_HARNESS
        + textwrap.dedent(
            r"""
            (async () => {
            const hintBanner = bannerElement();
            const controller = context.window.MCBEIconSourcesController.createIconSourcesController({
                elements: { panel, hintBanner },
                permissions: () => ({ canWriteAppState: false, canRescanIcons: false }),
                fetchImpl: async () => ({ ok: true, headers: { get: () => "application/json" }, text: async () => "{}" }),
                parseJsonResponse: async () => ({ success: true, icons: {}, count: 0, sources: [] }),
                withCsrf: () => ({ "Content-Type": "application/json" }),
                iconManagerView,
                loadWorkspace: () => ({}),
                isInventoryOpen: () => true,
            });

            await controller.loadLocalIconIndex();
            assert.strictEqual(hintBanner.style.display, "");
            assert.ok(hintBanner.innerHTML.includes("disabled"));
            assert.ok(hintBanner.innerHTML.includes("Read-Only"));
            })();
            """
        )
    )
