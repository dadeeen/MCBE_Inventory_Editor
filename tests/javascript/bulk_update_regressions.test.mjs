import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

function modules(...names) {
  const context = { window: {}, console };
  for (const name of names) {
    const filename = "static/" + name + ".js";
    vm.runInNewContext(fs.readFileSync(filename, "utf8"), context, { filename });
  }
  return context.window;
}

const catalog = {
  isValidItemId: () => true, isAddableItemId: () => true, isKnownItemId: () => true,
  hasVerifiedStackLimit: () => true, getMaxStack: id => id === "minecraft:bed" ? 1 : 64,
  getMaxDamage: id => id === "minecraft:iron_helmet" ? 165 : 32767,
  itemUsesDurabilityDamage: id => id === "minecraft:iron_helmet",
  dataValueVariantsForId: id => id === "minecraft:empty_map" ? [{ damage: 0 }, { damage: 2 }] : [],
};
const item = (name, slot = 0, count = 1, damage = 0) => ({ slot, name: "minecraft:" + name, count, damage });

function inventoryFixture(before = {}, selectedSlots = [0, 1]) {
  const ui = modules("equipment_rules", "selection_state", "inventory_state", "bulk_edit_logic",
    "item_browser_logic", "item_browser_controller", "slot_detail_logic", "slot_display", "save_logic", "special_item_logic");
  const inventory = structuredClone(before), ender = {}, selection = { selectedSlots, selectedEnderSlot: -1 };
  const slotDisplayName = id => "Slot " + id;
  const itemDisplayName = value => ui.MCBESlotDisplay.itemDisplayName(value);
  const save = ui.MCBESaveLogic.createSaveLogic({
    ...catalog, itemCatalog: catalog, maxBedrockStackCount: 127, getCleanSnapshot: () => ({ inv: before, ec: {} }),
    getCurrentPlayerKey: () => "target",
    slotDisplayName, itemDisplayName, getInventory: () => inventory, getEnderChestInventory: () => ender,
    itemIsVisiblePresent: Boolean, getHasEnderChest: () => true, getCreateRequiresConfirmation: () => ({}),
    getPlayerAbilities: () => ({}), getPlayerEffects: () => [], buildChangedStatsPayload: () => ({}),
  });
  const fillButton = { addEventListener(event, callback) { this[event] = callback; } };
  const bulkInput = { value: "minecraft:apple" }, bulkDamage = { value: "0" };
  const actions = [], warnings = [], prompts = [];
  const edit = ui.MCBEBulkEditLogic.createBulkEditController({
    elements: { bulkItemSearch: bulkInput, fillButton, bulkCount: { value: 1 }, bulkDamage },
    itemCatalog: catalog, slotDisplayName, itemDisplayName,
    getSelectedSlots: () => selectedSlots, getSelectedEnderSlot: () => -1,
    getInventory: () => inventory, getCurrentSelectionState: () => selection,
    recordAction: message => actions.push(message), showToast: message => warnings.push(message),
    showConfirmDialog: message => new Promise(resolve => prompts.push({ message, resolve })),
  });
  edit.wire();
  const browser = ui.MCBEItemBrowserController.createItemBrowserController({
    documentObj: {}, elements: { bulkInput }, getEquipmentTargets: edit.selectedBulkTargets,
    getItemsDb: () => ({ "minecraft:apple": ["Apfel", "Apple"], "minecraft:iron_helmet": ["Eisenhelm", "Iron Helmet"] }),
  });
  return { save, inventory, ender, fill: fillButton.click, actions, warnings, prompts, bulkInput, bulkDamage,
    matches: text => browser.autocompleteMatches(text, bulkInput) };
}

test("bulk fill confirms current targets and the save review compares with the original contents", async () => {
  const before = { 0: { ...item("red_shulker_box"), has_preserved_nbt: true,
    special_item: { kind: "shulker", data: { items: [item("diamond", 0, 64)] } } } };
  const { inventory, save, prompts, bulkInput, fill, actions } = inventoryFixture(before);
  bulkInput.value = before[0].name;
  const cancelled = fill();
  assert.match(prompts[0].message, /Slot 0.*diamond x64/);
  prompts[0].resolve(false);
  await cancelled;
  assert.deepEqual(inventory, before);
  const stale = fill();
  inventory[0].special_edit = { kind: "shulker", data: { items: [item("emerald", 0, 5)] } };
  prompts[1].resolve(true);
  await stale;
  assert.equal(actions.length, 0);
  const confirmed = fill();
  assert.match(prompts[2].message, /emerald x5/);
  prompts[2].resolve(true);
  await confirmed;
  assert.equal(actions.length, 1);
  const [change] = save.collectItemChanges(before, inventory);
  assert.equal(change.previous, change.next);
  assert.match(change.detail, /Inhalt geht verloren.*diamond x64/);
  const review = save.validateInventoryState();
  assert.equal(review.errors, 0);
  assert.equal(review.warnings, 1);
  assert.match(review.shown[0].label, /diamond x64/);
});

test("replacement warnings distinguish books, banner patterns, fireworks and opaque fields", () => {
  const { replacementLoss } = modules("special_item_logic").MCBESpecialItemLogic;
  assert.match(replacementLoss({ special_edit: { data: { pages: ["draft"] } } }), /Buchinhalt/);
  assert.match(replacementLoss({ special_item: { data: { patterns: [{}] } } }), /Bannermuster/);
  assert.match(replacementLoss({ special_item: { data: { explosions: [{}] } } }), /Feuerwerksdaten/);
  assert.match(replacementLoss({ item_tag_opaque: true }), /Zusatzdaten/);
  assert.equal(replacementLoss(item("apple")), "");
});

test("mixed equipment suggestions and change counts reflect the targets that will actually change", async () => {
  const selected = [0, 103, 100];
  const { inventory, actions, matches, fill, bulkInput } = inventoryFixture({}, selected);
  assert.equal(matches("apple").length, 1);
  await fill();
  assert.deepEqual(Object.keys(inventory), ["0"]);
  assert.match(actions[0], /^1 markierte/);
  selected.shift();
  assert.equal(matches("apple").length, 0);
  assert.equal(matches("helmet").length, 1);
  bulkInput.value = "minecraft:iron_helmet";
  await fill();
  assert.deepEqual(Object.keys(inventory), ["0", "103"]);
  assert.match(actions[1], /^1 markierte/);
});

test("bulk and save reject new undocumented damage while preserving unmodified legacy values", async () => {
  const before = { 0: item("apple", 0, 1, 7) };
  const { inventory, fill, bulkInput, bulkDamage, save, warnings } = inventoryFixture(before);
  assert.equal(save.validateInventoryState().errors, 0);
  for (const [name, invalid, valid] of [["apple", 7, 0], ["empty_map", 1, 2], ["iron_helmet", 166, 123]]) {
    bulkInput.value = "minecraft:" + name;
    bulkDamage.value = invalid;
    const old = JSON.stringify(inventory);
    await fill();
    assert.equal(JSON.stringify(inventory), old);
    assert.match(warnings.at(-1), /Datenwert/);
    const replacement = { ...item(name, 0, 1, invalid), replace_original_nbt: true };
    assert.equal(save.validateItemInSlot(replacement, 0, "inventory")[0].level, "error");
    bulkDamage.value = valid;
    await fill();
    assert.equal(inventory[0].damage, valid);
    assert.equal(save.validateInventoryState().errors, 0);
  }
});

test("copying from another player preserves only the source data value and never an oversized count", () => {
  const { inventory, save } = inventoryFixture();
  const origins = modules("inventory_state").MCBEInventoryState.createInventoryOriginController();
  inventory[0] = { ...item("apple", 0, 1, 7), source_item_digest: "a".repeat(64) };
  origins.annotateItemOrigins(inventory, "source", "inventory");
  assert.equal(save.validateInventoryState().errors, 0);
  const original = inventory[0];
  for (const change of [{ damage: 8 }, { replace_original_nbt: true }, { source_item_digest: "" }, { count: 65 }]) {
    inventory[0] = { ...original, ...change };
    assert.equal(save.validateInventoryState().errors, 1);
  }
});

test("an oversized stack can move across containers but its origin cannot be used twice", () => {
  const before = { 0: item("bed", 0, 64), 1: item("bed", 1, 64) };
  const { inventory, ender, save } = inventoryFixture(before);
  assert.equal(save.validateInventoryState().errors, 0);
  ender[5] = { ...inventory[0], slot: 5, source_slot: 0, source_container: "inventory" };
  assert.equal(save.validateInventoryState().errors, 1);
  delete inventory[0];
  assert.equal(save.validateInventoryState().errors, 0);
  inventory[103] = { ...ender[5], slot: 103 };
  assert.equal(save.validateInventoryState().errors, 1);
  inventory[103].count = 1;
  assert.equal(save.validateInventoryState().errors, 0);
});

test("a single edit renders one full save review and uses the same summary for dirty indicators", () => {
  const ui = modules("workflow_state", "write_status_view");
  const previews = [], banners = [];
  let summaries = 0;
  const renderSaveWorkflowPanel = summary => previews.push(summary);
  const shell = ui.MCBEWorkflowState.createWorkflowShellController({
    body: { dataset: {}, classList: { toggle() {} } }, doc: { getElementById() {} }, renderSaveWorkflowPanel,
  });
  const gate = ui.MCBEWriteStatusView.createWriteGateController({
    buildChangeSummary({ limit, includeSections }) {
      assert.equal(limit, Infinity);
      assert.equal(includeSections, true);
      return { total: ++summaries };
    },
    renderSaveWorkflowPanel, updateDirtyBanner: summary => banners.push(summary),
  });
  const dirty = ui.MCBEWorkflowState.createDirtyStateController({
    updateWriteControls: gate.updateWriteControls, updateAppMode: shell.updateAppMode,
  });
  dirty.setDirty(true);
  dirty.setDirty(true);
  gate.updateWriteControls();
  assert.equal(summaries, 3);
  assert.deepEqual(previews, [{ total: 1 }, { total: 2 }, { total: 3 }]);
  assert.deepEqual(banners, previews);
});

test("only an active database can release the restart lock after a saved update", async () => {
  const ui = modules("api_client", "update_db_view");
  for (const outcome of ["updated", "partial"]) {
    const apply = { addEventListener(event, callback) { this[event] = callback; } };
    const scope = { ...apply, value: "" }, hint = {}, outputEl = { textContent: "" };
    const responses = [
      { success: outcome === "updated", outcome, update_committed: true, reloaded: false, reload_warning: "Restart required" },
      { success: true, outcome: "current", verification_required: true, summary: { status: "current" },
        resource_pack_release: "test", update_review_token: "1".repeat(64) },
    ];
    const controller = ui.MCBEUpdateDbView.createUpdateDbController({
      outputEl, applyButton: apply, onlySelect: scope, actionHint: hint, withCsrf: () => ({}),
      fetchImpl: async () => responses.shift(), parseJsonResponse: async response => response,
      showConfirmDialog: () => assert.fail("Cannot start another update while restart is pending"),
    });
    await controller.run(false, true);
    assert.equal(apply.disabled, true);
    await controller.run(true);
    assert.equal(apply.disabled, true);
    assert.doesNotMatch(outputEl.textContent, /Update anwenden/);
    scope.value = "items";
    scope.change();
    assert.equal(apply.disabled, true);
    await apply.click();
    assert.match(hint.textContent, /Editor neu starten/);
    controller.syncDatabaseStatus({ status: "unavailable" });
    assert.equal(apply.disabled, true);
    controller.syncDatabaseStatus({ status: "ok", reload_warning: "Restart required" });
    assert.equal(apply.disabled, true);
    controller.syncDatabaseStatus({ status: "ok" });
    assert.doesNotMatch(hint.textContent, /Editor neu starten/);
    assert.equal(apply.disabled, false);
  }
});
