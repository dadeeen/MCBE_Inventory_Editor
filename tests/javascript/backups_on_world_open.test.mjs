import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

function harness() {
    const state = { worldPath: "A" };
    const calls = [], actions = [];
    const button = dataset => ({ dataset, addEventListener(type, fn) { this[type] = fn; } });
    const restore = button({ backupFilename: "old.zip" }), remove = button({ deleteBackupFilename: "old.zip" });
    const copy = button(), open = button();
    const container = {
        visible: false,
        getClientRects() { return this.visible ? [{}] : []; },
        querySelectorAll(selector) {
            if (selector.startsWith(".restore-btn")) return [restore];
            if (selector.startsWith(".delete-backup-btn")) return [remove];
            return [];
        },
    };
    const context = {
        AbortController, console,
        window: { MCBEBackupRestoreLogic: { openBackupFolderOutcome: data => data } },
        fetch: async (url, init) => {
            calls.push([url, init && JSON.parse(init.body).world_path]);
            if (url === "/api/backup/settings") return { success: true, settings: { max_uncompressed_mib: 2048 } };
            return { success: true, backup_dir: "old", backups: [{ filename: "old.zip", size_mb: 1 }] };
        },
    };
    for (const name of ["backups_view", "player_view_models", "player_load_controller", "workflow_state"]) {
        vm.runInNewContext(readFileSync(`static/${name}.js`, "utf8"), context);
    }
    const backups = context.window.MCBEBackupsView.createBackupsController({
        elements: { container, copyFolderButton: copy, openFolderButton: open, settingsInput: {}, settingsSaveButton: button() },
        getWorldPath: () => state.worldPath, parseJsonResponse: async data => data,
        onRestoreBackup: file => actions.push(file), confirmDelete: file => { actions.push(file); return false; },
        copyTextToClipboard: path => actions.push(path), showToast: message => actions.push(message),
    });
    backups.wire();
    const api = { listPlayers: async () => ({ success: true, players: [] }) };
    const worldPathInput = {};
    const controller = context.window.MCBEPlayerLoadController.createPlayerLoadController({
        api, elements: { worldPathInput }, loadBackupsList: backups.loadBackupsList,
        getState: () => state, setState: patch => Object.assign(state, patch),
    });
    const load = world => { worldPathInput.value = world; return controller.loadWorldFromInput(); };
    return { state, context, calls, actions, api, backups, container, copy, open, restore, remove, load };
}

test("world open defers hidden backups until the dashboard requests them", async () => {
    const h = harness();
    assert.equal(await h.load("B"), true);
    assert.deepEqual(h.calls, []);
    const tools = { addEventListener() {}, querySelector: () => ({ getAttribute: () => "dashBackups" }) };
    const tabs = h.context.window.MCBEWorkflowState.createConfiguredDashboardTabController({
        doc: { querySelectorAll: () => [], getElementById: () => tools },
        loadBackupsList: h.backups.loadBackupsList,
    });
    h.container.visible = true;
    tabs.switchTo("dashBackups");
    assert.deepEqual(h.calls, [["/api/backup/settings", undefined], ["/api/backups", "B"]]);
    tabs.restoreTool();
    assert.deepEqual(h.calls.at(-1), ["/api/backups", "B"]);
    assert.equal(h.calls.length, 3);
    assert.equal(await h.load("C"), true);
    assert.deepEqual(h.calls.at(-1), ["/api/backups", "C"]);
});

test("only a successful world read invalidates old backups, even if the automatic player load is cancelled", async () => {
    const h = harness();
    await h.backups.loadBackupsList();
    const cancel = async () => { throw Object.assign(new Error(), { name: "AbortError" }); };
    h.api.listPlayers = cancel;
    assert.equal(await h.load("B"), false);
    assert.match(h.container.innerHTML, /old\.zip/);
    assert.equal(h.copy.disabled, false);

    h.api.listPlayers = async () => ({ success: true, players: [{ player_key: "local", editable: true }] });
    h.api.loadPlayer = cancel;
    assert.equal(await h.load("B"), false);
    assert.equal(h.state.worldPath, "B");
    assert.doesNotMatch(h.container.innerHTML, /old\.zip/);
    assert.equal(h.copy.disabled, true);
    assert.equal(h.open.disabled, true);
    h.copy.click();
    assert.deepEqual(h.actions, []);
    assert.equal(h.calls.length, 2);
});

test("returning to the same path cannot reactivate detached buttons or late folder and list replies", async () => {
    const h = harness();
    await h.backups.loadBackupsList();
    let finish;
    const late = new Promise(resolve => { finish = resolve; });
    h.context.fetch = () => late;
    const folder = h.backups.openBackupFolder();
    await h.load("B");
    await h.load("A");
    h.restore.click();
    h.remove.click();
    finish({ ok: true, nextBackupDir: "old", toast: { message: "old" } });
    assert.equal(await folder, false);
    h.copy.click();
    assert.deepEqual(h.actions, []);

    h.context.fetch = () => new Promise(resolve => { finish = resolve; });
    const list = h.backups.loadBackupsList();
    await h.load("B");
    await h.load("A");
    finish({ success: true, backup_dir: "old", backups: [{ filename: "old.zip" }] });
    assert.equal(await list, false);
    assert.doesNotMatch(h.container.innerHTML, /old\.zip/);
    assert.equal(h.copy.disabled, true);
});
