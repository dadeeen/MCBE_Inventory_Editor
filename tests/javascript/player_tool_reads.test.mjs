import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

function harness({ holdSource = false, holdPlayer = false } = {}) {
    let now = 0, timerId = 0, readId = 0;
    const timers = new Map(), jobs = new Map(), calls = [], held = [];
    const state = { worldPath: "world-A", currentPlayerKey: "target", players: [] };
    const feedback = { errors: [], toasts: [], records: [], inventoryWrites: 0, undoWrites: 0, overlay: false, onCancel: null };
    const panel = { innerHTML: "" }, selected = { value: "source-A" };
    const context = {
        window: {}, AbortController, console: { error() {}, warn() {} }, Date: { now: () => now },
        setTimeout(fn, ms) { const id = ++timerId; timers.set(id, { fn, at: now + ms }); return id; },
        clearTimeout(id) { timers.delete(id); },
    };
    for (const name of ["api_client", "player_api", "player_view_models", "player_compare_view", "player_tools", "player_load_controller", "player_load_app"]) {
        vm.runInNewContext(readFileSync(`static/${name}.js`, "utf8"), context);
    }
    const snapshot = key => ({ success: true, player: { label: key, editable: true }, inventory: { 0: { name: "minecraft:apple", count: 1 } }, stats: {} });
    const pending = id => ({ success: true, pending: true, read_id: id, progress: { phase: "scanning" } });
    const active = () => [...jobs.values()].filter(job => !job.result).length;
    const fetchFn = async (url, options = {}) => {
        const method = options.method || "GET";
        const id = options.headers?.["X-MCBE-Read-ID"] || url.split("/").at(-1);
        const body = options.body ? JSON.parse(options.body) : null;
        calls.push({ url, method, id, body, signal: options.signal });
        if (method === "DELETE") {
            const result = { success: false, code: "read_cancelled", http_status: 408 };
            jobs.set(id, { result });
            return result;
        }
        if (method === "GET") return jobs.get(id)?.result || pending(id);
        if (active() >= 2) return { success: false, code: "read_jobs_busy", http_status: 429 };
        if (body.player_key?.startsWith("source-")) {
            jobs.set(id, {});
            if (holdSource) return new Promise(resolve => held.push({ id, resolve, body }));
            return pending(id);
        }
        if (holdPlayer && url === "/api/player/load") return new Promise(resolve => held.push({ id, resolve, body }));
        return url === "/api/players" ? { success: true, players: [], world_name: "Synthetic" } : snapshot(body.player_key);
    };
    const createApi = () => context.window.MCBEPlayerApi.createPlayerApiClient({
        fetchFn, parseJsonResponse: data => data,
        withCsrf: () => ({ "X-CSRF-Token": "synthetic" }),
        createReadId: () => (++readId).toString(16).padStart(32, "0"),
    });
    const showLoading = (_message, options = {}) => { feedback.overlay = true; feedback.onCancel = options.onCancel; };
    const hideLoading = () => { feedback.overlay = false; feedback.onCancel = null; };
    const tools = context.window.MCBEPlayerTools.createPlayerToolsController({
        api: createApi(), elements: {
            copySourcePlayerSelect: selected, playerToolsPanel: panel,
            copyInventoryArea: { checked: true }, copyEnderArea: { checked: false }, copyStatsArea: { checked: false },
        },
        getWorldPath: () => state.worldPath, getCurrentPlayerKey: () => state.currentPlayerKey,
        getPlayers: () => [{ player_key: selected.value, label: selected.value }],
        showConfirmDialog: async () => true, showLoading, hideLoading,
        showToast: (message, type) => feedback.toasts.push({ message, type }),
        recordAction: message => feedback.records.push(message),
        setInventory: () => { feedback.inventoryWrites++; }, pushUndo: () => { feedback.undoWrites++; },
    });
    // Exercise the production app bridge as well as the load controller: a
    // controller-only test would miss an unwired cancellation dependency.
    const app = context.window.MCBEPlayerLoadApp.createInventoryPlayerLoadApp({
        doc: { getElementById: () => null },
        state: { getPlayerLoadState: () => state, assignAppState: patch => Object.assign(state, patch) },
        feedback: { showLoading, hideLoading },
        actions: {
            cancelPlayerToolReads: () => tools.cancelPendingReads(),
            renderLoadError: error => feedback.errors.push(error),
        },
        controllerFactory: deps => context.window.MCBEPlayerLoadController.createInventoryPlayerLoadController({ ...deps, api: createApi() }),
    });
    const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
    const advance = async milliseconds => {
        const target = now + milliseconds;
        await flush();
        while (true) {
            const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
            if (!next || next[1].at > target) break;
            now = next[1].at;
            timers.delete(next[0]);
            next[1].fn();
            await flush();
        }
        now = target;
        await flush();
    };
    const posts = () => calls.filter(call => call.method === "POST");
    const deletes = () => calls.filter(call => call.method === "DELETE");
    const polls = id => calls.filter(call => call.method === "GET" && call.id === id).length;
    return { tools, app, state, feedback, panel, selected, jobs, calls, held, timers, snapshot, active, flush, advance, posts, deletes, polls };
}

for (const sameSource of [false, true]) {
    test(`a replacement comparison cancels the obsolete ${sameSource ? "same" : "different"} source without reusing its cancelled ID`, async () => {
        const h = harness();
        const first = h.tools.compareSelectedPlayer();
        await h.advance(200);
        const oldId = h.posts()[0].id;
        const oldPolls = h.polls(oldId);
        if (!sameSource) h.selected.value = "source-B";
        const second = h.tools.compareSelectedPlayer();
        await h.flush();
        assert.deepEqual(h.deletes().map(call => call.id), [oldId]);
        assert.equal(await first, false);
        const newId = h.posts()[1].id;
        assert.notEqual(newId, oldId);
        assert.equal(h.active(), 1);
        assert.equal(h.deletes()[0].signal.aborted, false, "DELETE has an independent transport");
        h.jobs.get(newId).result = h.snapshot(h.selected.value);
        await h.advance(200);
        assert.equal(await second, true);
        await h.advance(3000);
        assert.equal(h.polls(oldId), oldPolls);
        assert.match(h.panel.innerHTML, new RegExp(h.selected.value));
        assert.equal(h.feedback.records.length, 1);
        assert.deepEqual(h.feedback.toasts, []);
        assert.equal(h.timers.size, 0);
    });
}

for (const transition of ["world", "player", "reset", "list"]) {
    test(`${transition} transition cancels tool polling through the app bridge and frees read capacity`, async () => {
        const h = harness();
        const comparing = h.tools.compareSelectedPlayer();
        await h.advance(200);
        const oldId = h.posts()[0].id;
        const oldPolls = h.polls(oldId);
        // Another session already owns the other globally bounded read slot.
        h.jobs.set("other-session", {});
        let loading;
        if (transition === "world") {
            h.state.worldPath = "world-B";
            loading = h.app.loadWorldFromInput();
        } else if (transition === "player") loading = h.app.loadPlayer("next-player", true);
        else if (transition === "list") loading = h.app.loadPlayersList(false);
        else h.app.resetLoadedPlayerState();
        await h.flush();
        assert.deepEqual(h.deletes().map(call => call.id), [oldId]);
        assert.equal(await comparing, false);
        if (loading) assert.equal(await loading, true, "the fresh load has capacity without waiting for the old lease");
        await h.advance(3000);
        assert.equal(h.polls(oldId), oldPolls);
        assert.equal(h.active(), 1, "only the unrelated session remains active");
        assert.deepEqual(h.feedback.errors, []);
        assert.deepEqual(h.feedback.toasts, []);
        assert.equal(h.timers.size, 0);
    });
}

test("copy replaces a comparison of the same source and user cancellation cannot apply inventory or undo state", async () => {
    const h = harness();
    const comparing = h.tools.compareSelectedPlayer();
    await h.flush();
    const oldId = h.posts()[0].id;
    const copying = h.tools.copyFromSelectedPlayer();
    await h.flush();
    assert.deepEqual(h.deletes().map(call => call.id), [oldId]);
    assert.equal(await comparing, false);
    const copyId = h.posts()[1].id;
    assert.notEqual(copyId, oldId);
    assert.equal(h.feedback.overlay, true);
    assert.equal(typeof h.feedback.onCancel, "function");
    h.feedback.onCancel();
    await h.flush();
    assert.equal(await copying, false);
    assert.deepEqual(h.deletes().map(call => call.id), [oldId, copyId]);
    assert.equal(h.feedback.overlay, false);
    assert.equal(h.feedback.inventoryWrites, 0);
    assert.equal(h.feedback.undoWrites, 0);
    assert.equal(h.active(), 0);
    assert.deepEqual(h.feedback.toasts.filter(toast => toast.type === "error"), []);
    assert.equal(h.timers.size, 0);
});

test("an aborted copy's late response and finally cannot modify the new player or hide its loading overlay", async () => {
    const h = harness({ holdSource: true, holdPlayer: true });
    const copying = h.tools.copyFromSelectedPlayer();
    await h.flush();
    assert.equal(h.held.length, 1);
    const oldRequest = h.held[0];
    const loading = h.app.loadPlayer("next-player", true);
    await h.flush();
    assert.deepEqual(h.deletes().map(call => call.id), [oldRequest.id]);
    assert.equal(await copying, false);
    assert.equal(h.held.length, 2);
    assert.equal(h.feedback.overlay, true);
    assert.equal(h.app.isLoading(), true);
    oldRequest.resolve(h.snapshot("source-A"));
    await h.flush();
    assert.equal(h.feedback.overlay, true, "the old copy does not own the new load overlay");
    assert.equal(h.feedback.inventoryWrites, 0);
    assert.equal(h.feedback.undoWrites, 0);
    assert.deepEqual(h.feedback.toasts.filter(toast => toast.type === "error"), []);
    h.held[1].resolve(h.snapshot("next-player"));
    assert.equal(await loading, true);
    assert.equal(h.state.currentPlayerKey, "next-player");
    assert.equal(h.feedback.overlay, false);
    assert.equal(h.timers.size, 0);
});

function copyFixture(source, target, overrides = {}) {
    const context = { window: {}, AbortController };
    for (const name of ["player_view_models", "player_compare_view", "player_tools", "save_logic", "save_payload_logic", "ability_state"]) {
        vm.runInNewContext(readFileSync(`static/${name}.js`, "utf8"), context);
    }
    const result = { undo: 0, reads: 0, dirty: 0, prompts: [], panel: { innerHTML: "" } };
    const original = structuredClone(target);
    const tools = context.window.MCBEPlayerTools.createPlayerToolsController({
        elements: {
            copySourcePlayerSelect: { value: "B" }, playerToolsPanel: result.panel,
            copyInventoryArea: { checked: !!source.inventory }, copyEnderArea: { checked: !!source.ender_chest },
            copyStatsArea: { checked: !!source.stats },
        },
        api: { loadPlayerOrThrow: async () => { result.reads++; return source; } },
        getPlayers: () => [{ player_key: "B", label: "Quelle" }], getWorldPath: () => "world", getCurrentPlayerKey: () => "A",
        getProtectedNbt: () => target.protected_nbt || {}, getHiddenUnknownSlots: () => target.hidden_unknown_slots || {},
        getInventory: () => target.inventory, getEnderChestInventory: () => target.ender_chest, getPlayerStats: () => target.stats,
        setInventory: next => { target.inventory = next; }, setEnderChestState: next => { target.ender_chest = next.inventory; },
        setPlayerStats: next => { target.stats = next; }, pushUndo: () => result.undo++, setDirty: () => result.dirty++,
        annotateItemOrigins: items => Object.values(items).forEach(item => { item.source_player_key = "B"; }),
        showConfirmDialog: async message => { result.prompts.push(message); return true; }, ...overrides,
    });
    const save = context.window.MCBESavePayloadLogic.createSavePayloadLogic({
        getCleanSnapshot: () => original, getPlayerStats: () => target.stats,
        removeProtectedStatsFromPayload: payload => context.window.MCBEAbilityState.removeProtectedStatsFromPayload(payload, target.protected_nbt),
    });
    return { tools, result, payload: () => JSON.parse(JSON.stringify(save.buildChangedStatsPayload())) };
}

const sampleStats = { pos: [0, 64, 0], dimension_id: 0, health: 18, xp_level: 17, xp_progress: .2, food_level: 12, food_saturation: 4 };

test("player copy protects the whole location and target scalar fields, while a manual position edit remains possible", async () => {
    const source = { stats: { ...sampleStats, dimension_id: 1, pos: [800, 70, 900], health: 12, xp_level: 6 } };
    for (const flag of ["dimension_id_missing", "dimension_id_opaque", "pos_missing", "pos_opaque"]) {
        const target = { stats: { ...sampleStats }, protected_nbt: { [flag]: true, stat_fields_opaque: { health: "Health" } } };
        const { tools, result, payload } = copyFixture(source, target);
        assert.equal(await tools.copyFromSelectedPlayer(), true);
        assert.match(result.prompts[0], /Dimension und Position/);
        assert.match(result.prompts[0], /XP-Level · 17 → 6/);
        assert.equal(target.stats.health, 18);
        assert.deepEqual(target.stats.pos, sampleStats.pos);
        assert.equal(target.stats.dimension_id, 0);
        assert.deepEqual(payload(), { xp_level: 6 });
        if (flag.startsWith("dimension")) {
            target.stats.pos = [3, 70, 3];
            assert.deepEqual(payload().pos, target.stats.pos);
            target.stats.dimension_id = 1;
            assert.deepEqual(payload(), { xp_level: 6 });
        }
    }
});

test("protected slots preserve both target contents and origin, while real empty slots clear", async () => {
    const source = { hidden_unknown_slots: {} }, target = { hidden_unknown_slots: {} };
    for (const area of ["inventory", "ender_chest"]) {
        source.hidden_unknown_slots[area + "_protected_known_slots"] = [2];
        target.hidden_unknown_slots[area + "_protected_known_slots"] = [4];
        source[area] = { 0: { name: "bread" }, 4: { name: "apple" } };
        target[area] = { 2: { name: "diamond", source_player_key: "A" }, 3: { name: "stone" } };
    }
    const { tools, result } = copyFixture(source, target);
    await tools.copyFromSelectedPlayer();
    assert.match(result.prompts[0], /Plätze 3, 5/);
    for (const area of ["inventory", "ender_chest"]) {
        assert.deepEqual(target[area][2], { name: "diamond", source_player_key: "A" });
        assert.equal(target[area][0].source_player_key, "B");
        assert.equal(target[area][3], undefined);
        assert.equal(target[area][4], undefined);
    }
    assert.equal(result.undo, 1);
});

test("unreadable containers never offer to erase the target or leave a dirty draft", async () => {
    for (const extra of [{ protected_nbt: { inventory_opaque: true } }, { hidden_unknown_slots: { inventory_protected_known: 1 } },
        { hidden_unknown_slots: { inventory: 1 } }, { inventory: [] }]) {
        const target = { inventory: { 0: { name: "diamond" } } };
        const { tools, result } = copyFixture({ inventory: {}, ...extra }, target);
        assert.equal(await tools.copyFromSelectedPlayer(), false);
        assert.equal(result.prompts.length + result.undo + result.dirty, 0);
        assert.equal(target.inventory[0].name, "diamond");
    }
});

test("comparison separates equipment, shows location, XP progress and saturation, and leaves fallback values unhighlighted", async () => {
    const inventory = Object.fromEntries([...Array(36).keys(), 100, 101, 102, 103, -106].map(i => [i, { name: "stone" }]));
    const source = { stats: { ...sampleStats, dimension_id: 1, pos: [800, 70, 900], food_saturation: 5, xp_progress: .8, xp_level: 0 },
        inventory, ender_chest: {}, protected_nbt: { stat_fields_unreadable: ["xp_level"] } };
    const { tools, result } = copyFixture(source, { stats: sampleStats, inventory, ender_chest: {} });
    await tools.compareSelectedPlayer();
    const html = result.panel.innerHTML;
    assert.equal((html.match(/class="different"/g) || []).length, 4);
    for (const value of ["Nether", "800 / 70 / 900", "80 %", "Unbekannt", "36", "5"]) assert.ok(html.includes(`<td>${value}</td>`));
    assert.ok(!html.includes("<td>41</td>"));
});

test("pending input blocks comparison and copy, including input appearing during confirmation", async () => {
    let pending = true;
    const target = { stats: { ...sampleStats } };
    const { tools, result } = copyFixture({ stats: { ...sampleStats, xp_level: 6 } }, target, {
        guardPendingInputs: () => pending, showConfirmDialog: async () => { pending = true; return true; },
    });
    await tools.compareSelectedPlayer();
    await tools.copyFromSelectedPlayer();
    assert.equal(result.reads, 0);
    pending = false;
    assert.equal(await tools.copyFromSelectedPlayer(), false);
    assert.equal(target.stats.xp_level, 17);
    assert.equal(result.undo, 0);
});

test("copy ignores origin-only differences but includes changed item data", async () => {
    const stone = { slot: 1, name: "minecraft:stone", count: 1, source_item_digest: "A" };
    const source = { inventory: { 1: { ...stone, source_player_key: "B" } } };
    const target = { inventory: { 1: { ...stone, source_player_key: "A" } } };
    const { tools, result } = copyFixture(source, target);
    assert.equal(await tools.copyFromSelectedPlayer(), false);
    assert.equal(result.prompts.length + result.undo + result.dirty, 0);
    source.inventory[2] = { ...stone, slot: 2 };
    assert.equal(await tools.copyFromSelectedPlayer(), true);
    assert.equal(target.inventory[1].source_player_key, "A");
    assert.equal(target.inventory[2].source_player_key, "B");
    source.inventory[1].source_item_digest = "changed";
    assert.equal(await tools.copyFromSelectedPlayer(), true);
    assert.equal(target.inventory[1].source_player_key, "B");
});

test("copy leaves invalid source stats unchanged and lists them before applying valid edits", async () => {
    const source = { stats: { ...sampleStats, xp_level: 25000, health: -1, xp_progress: 0.999999999, food_level: 22, food_saturation: 8 } };
    const target = { stats: { ...sampleStats } };
    const { tools, result, payload } = copyFixture(source, target);
    assert.equal(await tools.copyFromSelectedPlayer(), true);
    assert.match(result.prompts[0], /XP-Level \(außerhalb des gültigen Bereichs\)/);
    assert.deepEqual(payload(), { food_saturation: 8 });
});
