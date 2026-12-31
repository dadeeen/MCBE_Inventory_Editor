import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { expandSlotDetails, openSpecialFixture, NORMAL_BASE_URL, collectBrowserErrors } from "./fixtures/app.mjs";

for (const [locale, width] of [["de", 1440], ["en", 1024], ["de", 390]]) {
  test(`valid slot input applies directly with grouped undo (${locale}/${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 950 });
    await page.context().addCookies([{ name: "mcbe_locale", value: locale, url: NORMAL_BASE_URL }]);
    const errors = collectBrowserErrors(page);
    let writes = 0;
    page.on("request", request => { if (request.url().endsWith("/api/player/save")) writes++; });
    await openSpecialFixture(page, { 0: { slot: 0, name: "minecraft:diamond", count: 2, damage: 0, display_name: "Original" } });
    await page.locator('.inventory-slot[data-slot="0"]').click();

    const name = page.locator("#detailCustomName");
    await name.fill("");
    await name.pressSequentially("Neuer Name");
    expect(await page.evaluate(() => inventory[0].display_name)).toBe("Neuer Name");
    expect(await page.evaluate(() => slotDetailController.hasPendingChanges())).toBe(false);
    await expect(page.locator("#btnApplySingle, #btnApplySingleEnch")).toHaveCount(0);
    await expect(page.locator("#detailFormError")).toBeHidden();
    await page.locator("#btnUndo").click();
    await expect(page.locator("#sessionLogContainer .edit")).toHaveCount(1);
    await expect(page.locator("#sessionLogContainer .edit")).toContainText("Neuer Name");
    await expect(name).toHaveValue("Original");
    await expect(page.locator("#btnUndo")).toBeDisabled();
    await page.locator("#btnRedo").click();
    await expect(name).toHaveValue("Neuer Name");
    await page.locator("#detailCount").fill("12");
    expect(await page.evaluate(() => inventory[0].count)).toBe(12);
    await page.locator("#detailCount").fill("");
    expect(await page.evaluate(() => inventory[0].count)).toBe(12);
    await expect(page.locator("#detailFormError")).toBeVisible();
    await page.keyboard.press("Control+s");
    await expect(page.locator("#saveReviewOverlay")).toBeHidden();
    await page.locator("#detailCount").fill("4");
    expect(await page.evaluate(() => inventory[0].count)).toBe(4);
    await expandSlotDetails(page);
    await page.locator("#detailLore").fill("Zeile 1\nZeile 2");
    expect(await page.evaluate(() => inventory[0].lore)).toEqual(["Zeile 1", "Zeile 2"]);
    expect(await page.evaluate(() => window.MCBEDesktop.closeState().dirty)).toBe(true);
    if (process.env.MCBE_QA_SLOT_DIR) {
      mkdirSync(process.env.MCBE_QA_SLOT_DIR, { recursive: true });
      await expect(page.locator(".toast-container .toast")).toHaveCount(0, { timeout: 6000 });
      await page.locator("#detailEditorPanel .hint-text").last().scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${process.env.MCBE_QA_SLOT_DIR}/${locale}-${width}-studio.png`, animations: "disabled" });
    }
    expect(writes).toBe(0);
    await page.keyboard.press("Control+s");
    await expect(page.locator("#saveWorkflowPanel")).toBeVisible();
    expect(writes).toBe(0);
    expect(errors).toEqual([]);
  });
}

test("search prefixes and empty IDs retain the slot until a valid selection or explicit clear", async ({ page }) => {
  await openSpecialFixture(page, { 0: { slot: 0, name: "minecraft:diamond_sword", count: 1, damage: 37,
    display_name: "Original", lore: ["Keep"], enchantments: [{ id: 9, lvl: 2 }] } });
  await page.locator('.inventory-slot[data-slot="0"]').click();
  const before = await page.evaluate(() => JSON.stringify(inventory[0]));
  const search = page.locator("#detailItemSearch");
  await search.fill("minecraft:diamond");
  expect(await page.evaluate(() => JSON.stringify(inventory[0]))).toBe(before);
  await page.locator("#detailItemAutocomplete .autocomplete-item").filter({
    has: page.locator(".item-id", { hasText: /^minecraft:diamond_sword$/ }),
  }).click();
  expect(await page.evaluate(() => JSON.stringify(inventory[0]))).toBe(before);
  await search.fill("minecraft:diamond");
  await page.locator("#detailEditorTitle").click();
  expect(await page.evaluate(() => inventory[0])).toMatchObject({ name: "minecraft:diamond", count: 1, damage: 0, display_name: "", lore: [] });
  await search.fill("");
  await page.locator("#detailEditorTitle").click();
  expect(await page.evaluate(() => inventory[0].name)).toBe("minecraft:diamond");
  await page.locator("#btnQuickClearSlot").click();
  expect(await page.evaluate(() => inventory[0])).toBeUndefined();
  expect(await page.evaluate(() => slotDetailController.hasPendingChanges())).toBe(false);
  await page.locator("#btnUndo").click();
  expect(await page.evaluate(() => inventory[0].name)).toBe("minecraft:diamond");
});

test("IME composition stays local until complete and invalid input never overwrites an item", async ({ page }) => {
  await openSpecialFixture(page, { 0: { slot: 0, name: "minecraft:diamond", count: 1, damage: 0, display_name: "Original" } });
  await page.locator('.inventory-slot[data-slot="0"]').click();
  const name = page.locator("#detailCustomName");
  await name.dispatchEvent("compositionstart");
  await name.fill("入力");
  expect(await page.evaluate(() => inventory[0].display_name)).toBe("Original");
  await name.dispatchEvent("compositionend");
  expect(await page.evaluate(() => inventory[0].display_name)).toBe("入力");
  const invalidName = "x".repeat(await page.evaluate(() => MAX_DISPLAY_NAME + 1));
  await name.fill(invalidName);
  expect(await page.evaluate(() => inventory[0].display_name)).toBe("入力");
  await expect(page.locator("#detailFormError")).toBeVisible();
  await page.locator('.inventory-slot[data-slot="1"]').click();
  await expect(page.locator("#confirmOverlay")).toBeVisible();
  await page.locator("#confirmCancel").click();
  await expect(name).toHaveValue(invalidName);
});

test("entity edits survive subsequent slot changes and ender chest edits apply directly", async ({ page }) => {
  await openSpecialFixture(page, { 0: { slot: 0, name: "minecraft:axolotl_bucket", count: 1, damage: 0,
    entity_variant: { entity_id: "minecraft:axolotl", variant: 1, is_baby: false, can_edit: true } } }, {
    ender_chest: { 0: { slot: 0, name: "minecraft:diamond", count: 2, damage: 0 } },
  });
  await page.locator('.inventory-slot[data-slot="0"]').click();
  await page.locator("#detailAxolotlColor").selectOption("4");
  await page.locator("#detailAxolotlAge").selectOption("baby");
  await page.locator("#detailCustomName").fill("Axolotl");
  expect(await page.evaluate(() => inventory[0].entity_variant_edit)).toMatchObject({ variant: 4, is_baby: true });
  await page.locator('.inventory-slot[data-ender-slot="0"]').click();
  await page.locator("#detailCount").fill("5");
  expect(await page.evaluate(() => enderChestInventory[0].count)).toBe(5);
  await page.locator("#btnUndo").click();
  expect(await page.evaluate(() => enderChestInventory[0].count)).toBe(2);
  expect(await page.evaluate(() => inventory[0].entity_variant_edit)).toMatchObject({ variant: 4, is_baby: true });
});

const enchantmentCatalog = {
  items_db: {
    "minecraft:crossbow": ["Armbrust", "Crossbow"],
    "minecraft:book": ["Buch", "Book"],
    "minecraft:undyed_shulker_box": ["Shulkerkiste", "Shulker Box"],
  },
  addable_items: ["minecraft:crossbow", "minecraft:book", "minecraft:undyed_shulker_box"],
  stack_limits: { "minecraft:crossbow": 1, "minecraft:book": 64, "minecraft:undyed_shulker_box": 1 },
  max_damage: { "minecraft:crossbow": 464 },
  ench_db: {
    35: { name_de: "Schnelles Laden", name_en: "Quick Charge", max_lvl: 3 },
    17: { name_de: "Haltbarkeit", name_en: "Unbreaking", max_lvl: 3 },
    22: { name_de: "Unendlichkeit", name_en: "Infinity", max_lvl: 1 },
    19: { name_de: "Stärke", name_en: "Power", max_lvl: 5 },
  },
  enchantment_compatibility: {
    item_slots: { "minecraft:crossbow": ["crossbow"] },
    compatible_slots: { 35: ["crossbow"], 17: ["bow", "crossbow"], 22: ["bow"], 19: ["bow"] },
  },
};

async function openEnchantedSlot(page, enchantments, overrides = {}) {
  const item = { slot: 2, name: "minecraft:crossbow", count: 1, damage: 12, enchantments, ...overrides };
  await openSpecialFixture(page, { 2: item }, enchantmentCatalog);
  await page.locator('.inventory-slot[data-slot="2"]').click();
  await page.locator('[data-tab="tabEnchants"]').click();
  return page.locator("#enchantsContainer");
}

for (const locale of ["de", "en"]) {
  test(`crossbow shows preserved bow enchantments without disabled selectors (${locale})`, async ({ page }) => {
    const errors = collectBrowserErrors(page);
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.context().addCookies([{ name: "mcbe_locale", value: locale, url: NORMAL_BASE_URL }]);
    const enchantments = [{ id: 35, lvl: 3 }, { id: 17, lvl: 3 }, { id: 22, lvl: 1 }, { id: 19, lvl: 5 }];
    const panel = await openEnchantedSlot(page, enchantments);
    const hint = locale === "de" ? "Nur für Bögen · bleibt erhalten" : "Bows only · preserved";
    await expect(panel.locator(".ench-compatibility")).toHaveText([hint, hint]);
    await expect(panel.locator(".ench-level")).toHaveCount(2);
    for (const [id, level] of [[22, 1], [19, 5]]) {
      const row = panel.locator(`[data-enchantment-id="${id}"]`);
      await expect(row).toContainText(locale === "de" ? `Stufe ${level} von ${level}` : `Level ${level} of ${level}`);
      await expect(row.locator("select")).toHaveCount(0);
      await expect(row.locator(".ench-remove")).toBeEnabled();
    }
    for (const width of [1680, 1440, 390, 320]) {
      await page.setViewportSize({ width, height: 960 });
      await expect(panel).toBeVisible();
      expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      if (process.env.MCBE_QA_SLOT_DIR) {
        mkdirSync(process.env.MCBE_QA_SLOT_DIR, { recursive: true });
        await page.locator("#detailEditorPanel").screenshot({ path: `${process.env.MCBE_QA_SLOT_DIR}/${locale}-${width}-enchants.png`, animations: "disabled" });
      }
    }
    expect(await page.evaluate(() => inventory[2].enchantments)).toEqual(enchantments);
    await expect(page.locator("#btnUndo")).toBeDisabled();
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.locator("#btnQuickRepairSlot").click();
    expect(await page.evaluate(() => inventory[2])).toMatchObject({ damage: 0, enchantments });
    await page.locator('[data-tab="tabEnchants"]').click();
    await panel.locator('[data-enchantment-id="22"] .ench-remove').press("Enter");
    const withoutInfinity = enchantments.filter(entry => entry.id !== 22);
    expect(await page.evaluate(() => inventory[2].enchantments)).toEqual(withoutInfinity);
    expect(await page.evaluate(() => slotDetailController.hasPendingChanges())).toBe(false);
    await expect(panel.locator('[data-enchantment-id="19"] .ench-remove')).toBeFocused();
    await panel.locator('[data-enchantment-id="19"] .ench-remove').click();
    expect(await page.evaluate(() => inventory[2].enchantments)).toEqual(enchantments.slice(0, 2));
    await page.locator("#btnUndo").click();
    expect(await page.evaluate(() => inventory[2])).toMatchObject({ damage: 0, enchantments: withoutInfinity });
    await page.locator("#btnUndo").click();
    expect(await page.evaluate(() => inventory[2])).toMatchObject({ damage: 0, enchantments });
    await page.locator("#btnUndo").click();
    expect(await page.evaluate(() => inventory[2])).toMatchObject({ damage: 12, enchantments });
    await expect(page.locator("#btnUndo")).toBeDisabled();
    expect(errors).toEqual([]);
  });
}

test("compatible additions, levels and Max preserve incompatible crossbow entries", async ({ page }) => {
  const errors = collectBrowserErrors(page);
  const preserved = [{ id: 22, lvl: 1 }, { id: 19, lvl: 4 }];
  const initial = [{ id: 35, lvl: 1 }, ...preserved];
  const panel = await openEnchantedSlot(page, initial);
  await panel.locator(".ench-add select").selectOption("17");
  const added = [...initial, { id: 17, lvl: 1 }];
  expect(await page.evaluate(() => inventory[2].enchantments)).toEqual(added);
  await panel.locator('[data-enchantment-id="35"] .ench-level').selectOption("2");
  const adjusted = [{ id: 35, lvl: 2 }, ...preserved, { id: 17, lvl: 1 }];
  expect(await page.evaluate(() => inventory[2].enchantments)).toEqual(adjusted);
  await page.locator("#btnMaxAllEnch").click();
  expect(await page.evaluate(() => inventory[2].enchantments)).toEqual([{ id: 35, lvl: 3 }, ...preserved, { id: 17, lvl: 3 }]);
  await expect(page.locator("#btnMaxAllEnch")).toBeDisabled();
  expect(await page.evaluate(() => slotDetailController.hasPendingChanges())).toBe(false);
  for (const expected of [adjusted, added, initial]) {
    await page.locator("#btnUndo").click();
    expect(await page.evaluate(() => inventory[2].enchantments)).toEqual(expected);
  }
  expect(errors).toEqual([]);
});

test("the wear error stays visible on the enchantment tab until the draft is corrected", async ({ page }) => {
  const errors = collectBrowserErrors(page);
  const enchantments = [{ id: 35, lvl: 1 }];
  const panel = await openEnchantedSlot(page, enchantments);
  await page.locator('[data-tab="tabGeneral"]').click();
  await page.locator("#detailDamage").fill("");
  const alert = page.locator("#detailEditorPanel").getByRole("alert");
  await expect(alert).toBeVisible();
  const message = await alert.innerText();
  expect(message.trim()).not.toBe("");
  await page.locator('[data-tab="tabEnchants"]').click();
  await expect(panel).toBeVisible();
  await expect(alert).toHaveText(message);
  await panel.locator(".ench-level").selectOption("2");
  await expect(alert).toBeVisible();
  await expect(alert).toHaveText(message);
  expect(await page.evaluate(() => inventory[2])).toMatchObject({ damage: 12, enchantments });
  expect(await page.evaluate(() => slotDetailController.hasPendingChanges())).toBe(true);
  await expect(page.locator("#btnUndo")).toBeDisabled();
  await page.locator('[data-tab="tabGeneral"]').click();
  await page.locator("#detailDamage").fill("11");
  await expect(alert).toBeHidden();
  expect(await page.evaluate(() => inventory[2])).toMatchObject({ damage: 11, enchantments: [{ id: 35, lvl: 2 }] });
  expect(await page.evaluate(() => slotDetailController.hasPendingChanges())).toBe(false);
  expect(errors).toEqual([]);
});

test("opaque levels reserve the enchantment ID without blocking other additions", async ({ page }) => {
  const errors = collectBrowserErrors(page);
  await page.context().addCookies([{ name: "mcbe_locale", value: "en", url: NORMAL_BASE_URL }]);
  const locked = { locked_enchantment_ids: [35], has_protected_nbt: true, has_preserved_nbt: true };
  const panel = await openEnchantedSlot(page, [], locked);
  const add = panel.locator(".ench-add select");
  await expect(panel.locator(".ench-locked")).toBeVisible();
  await expect(panel.locator(".ench-locked")).toContainText("Quick Charge");
  await expect(panel.locator(".ench-empty")).toHaveCount(0);
  await expect(panel.locator('[data-enchantment-id="35"]')).toHaveCount(0);
  await expect(add.locator('option[value="35"]')).toHaveCount(0);
  await expect(page.locator("#btnClearAllEnch")).toBeDisabled();
  await add.selectOption("17");
  expect(await page.evaluate(() => inventory[2])).toMatchObject({ ...locked, enchantments: [{ id: 17, lvl: 1 }] });
  await expect(page.locator("#btnClearAllEnch")).toHaveText("Remove unlocked");
  await expect(page.locator("#btnClearAllEnch")).toBeEnabled();
  await expect(add.locator('option[value="35"]')).toHaveCount(0);
  await page.locator("#btnUndo").click();
  expect(await page.evaluate(() => inventory[2])).toMatchObject({ ...locked, enchantments: [] });
  await page.locator('[data-tab="tabEnchants"]').click();
  await expect(panel.locator(".ench-locked")).toBeVisible();
  await expect(add.locator('option[value="35"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("Max and Clear skip duplicate enchantment IDs while unlocked entries remain editable", async ({ page }) => {
  const errors = collectBrowserErrors(page);
  const locked = { locked_enchantment_ids: [19, 35], has_protected_nbt: true, has_preserved_nbt: true };
  const duplicates = [{ id: 35, lvl: 1 }, { id: 19, lvl: 4 }];
  const initial = [...duplicates, { id: 17, lvl: 1 }, { id: 22, lvl: 1 }];
  const panel = await openEnchantedSlot(page, initial, locked);
  await expect(page.locator("#btnClearAllEnch")).toHaveText("Ungesperrte entfernen");
  for (const id of locked.locked_enchantment_ids) {
    const row = panel.locator(`.ench-row.readonly[data-enchantment-id="${id}"]`);
    await expect(row).toBeVisible();
    await expect(row.locator(".ench-compatibility")).toHaveText("Mehrdeutiger Eintrag · gesperrt");
    await expect(row.locator(".ench-level, .ench-remove")).toHaveCount(0);
  }
  await page.locator("#btnMaxAllEnch").click();
  const raised = [...duplicates, { id: 17, lvl: 3 }, { id: 22, lvl: 1 }];
  expect(await page.evaluate(() => inventory[2])).toMatchObject({ ...locked, enchantments: raised });
  await expect(page.locator("#btnMaxAllEnch")).toBeDisabled();
  await page.locator("#btnClearAllEnch").click();
  expect(await page.evaluate(() => inventory[2])).toMatchObject({ ...locked, enchantments: duplicates });
  await expect(panel.locator(".ench-row")).toHaveCount(2);
  await expect(panel.locator(".ench-remove, .ench-level")).toHaveCount(0);
  await expect(page.locator("#btnClearAllEnch")).toBeDisabled();
  expect(await page.evaluate(() => slotDetailController.hasPendingChanges())).toBe(false);
  for (const enchantments of [raised, initial]) {
    await page.locator("#btnUndo").click();
    expect(await page.evaluate(() => inventory[2])).toMatchObject({ ...locked, enchantments });
  }
  expect(errors).toEqual([]);
});

for (const [locale, message] of [
  ["de", "Der Editor erhält vorhandene Verzauberungen auf normalen Büchern. Für neue Verzauberungen wähle „Verzaubertes Buch“."],
  ["en", "The editor preserves existing enchantments on regular books. To add enchantments, choose “Enchanted Book”."],
]) {
  test(`a plain book permits individual removal but no new enchantments (${locale})`, async ({ page }) => {
    const errors = collectBrowserErrors(page);
    await page.context().addCookies([{ name: "mcbe_locale", value: locale, url: NORMAL_BASE_URL }]);
    const enchantments = [{ id: 19, lvl: 4 }, { id: 22, lvl: 1 }];
    const panel = await openEnchantedSlot(page, enchantments, { name: "minecraft:book", damage: 0 });
    await expect(panel.locator(".no-backups")).toHaveText(message);
    await expect(panel.locator(".ench-level")).toHaveCount(0);
    await expect(panel.locator(".ench-add")).toBeHidden();
    await expect(page.locator("#btnMaxAllEnch")).toBeDisabled();
    await expect(page.locator("#btnMaxAllEnch")).toHaveAttribute("title", locale === "de"
      ? "Der Editor kann die Verzauberungen dieses Items nicht erhöhen." : "The editor cannot raise enchantment levels on this item.");
    await panel.locator('[data-enchantment-id="19"] .ench-remove').click();
    expect(await page.evaluate(() => inventory[2])).toMatchObject({ name: "minecraft:book", enchantments: [{ id: 22, lvl: 1 }] });
    expect(await page.evaluate(() => slotDetailController.hasPendingChanges())).toBe(false);
    await page.locator("#btnUndo").click();
    expect(await page.evaluate(() => inventory[2].enchantments)).toEqual(enchantments);
    expect(errors).toEqual([]);
  });
}

test("a shulker child retains opaque and duplicate enchantment locks across an edit and undo", async ({ page }) => {
  const errors = collectBrowserErrors(page);
  await page.context().addCookies([{ name: "mcbe_locale", value: "en", url: NORMAL_BASE_URL }]);
  const child = { slot: 4, source_index: 0, name: "minecraft:crossbow", count: 1, damage: 12,
    locked_enchantment_ids: [19, 35], has_protected_nbt: true, has_preserved_nbt: true,
    enchantments: [{ id: 19, lvl: 4 }, { id: 22, lvl: 1 }] };
  await openSpecialFixture(page, { 0: { slot: 0, name: "minecraft:undyed_shulker_box", count: 1, damage: 0,
    special_item: { kind: "shulker", editable: true, data: { items: [child] } } } }, enchantmentCatalog);
  await page.locator('.inventory-slot[data-slot="0"]').click();
  await page.locator("#btnSpecialItem").click();
  const dialog = page.locator("#specialItemDialog");
  await dialog.locator('[data-special-slot="4"]').click();
  const locked = dialog.locator('.ench-row.readonly[data-enchantment-id="19"]');
  await expect(locked).toBeVisible();
  await expect(locked.locator(".ench-compatibility")).toHaveText("Ambiguous entry · locked");
  await expect(locked.locator(".ench-level, .ench-remove")).toHaveCount(0);
  await expect(dialog.locator(".ench-locked")).toBeVisible();
  await expect(dialog.locator('.ench-add option[value="35"]')).toHaveCount(0);
  await dialog.locator('[data-enchantment-id="22"] .ench-remove').click();
  await dialog.locator(".ench-add select").selectOption("17");
  await dialog.locator('[data-special="accept"]').click();
  await dialog.locator('[data-special="accept"]').click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => inventory[0].special_edit.data.items[0])).toMatchObject({
    ...child, enchantments: [{ id: 19, lvl: 4 }, { id: 17, lvl: 1 }],
  });
  await page.locator("#btnUndo").click();
  expect(await page.evaluate(() => inventory[0].special_edit)).toBeUndefined();
  expect(await page.evaluate(() => inventory[0].special_item.data.items[0])).toEqual(child);
  expect(errors).toEqual([]);
});

test("equipment wear and enchantments apply directly and undo separately", async ({ page }) => {
  await openSpecialFixture(page, { 103: { slot: 103, name: "minecraft:diamond_helmet", count: 1, damage: 16 } }, {
    items_db: { "minecraft:diamond_helmet": ["Diamanthelm", "Diamond Helmet"] },
    max_damage: { "minecraft:diamond_helmet": 363 },
    stack_limits: { "minecraft:diamond_helmet": 1 },
    ench_db: { 0: { name_de: "Schutz", name_en: "Protection", max_lvl: 4 } },
    enchantment_compatibility: { item_slots: { "minecraft:diamond_helmet": ["head"] }, compatible_slots: { 0: ["head"] } },
  });
  await page.locator('.armor-slot[data-slot="103"]').click();
  await page.locator("#detailDamage").fill("21");
  expect(await page.evaluate(() => inventory[103].damage)).toBe(21);
  await page.locator('[data-tab="tabEnchants"]').click();
  await page.locator("#enchantsContainer .ench-add select").selectOption("0");
  expect(await page.evaluate(() => inventory[103].enchantments)).toEqual([{ id: 0, lvl: 1 }]);
  await page.locator("#enchantsContainer .ench-level").selectOption("3");
  expect(await page.evaluate(() => inventory[103].enchantments)).toEqual([{ id: 0, lvl: 3 }]);
  await page.locator("#btnUndo").click();
  expect(await page.evaluate(() => inventory[103])).toMatchObject({ damage: 21, enchantments: [{ id: 0, lvl: 1 }] });
  await page.locator('[data-tab="tabEnchants"]').click();
  await page.locator("#btnMaxAllEnch").click();
  expect(await page.evaluate(() => inventory[103].enchantments)).toEqual([{ id: 0, lvl: 4 }]);
  await page.locator("#btnClearAllEnch").click();
  expect(await page.evaluate(() => inventory[103].enchantments)).toEqual([]);
  expect(await page.evaluate(() => slotDetailController.hasPendingChanges())).toBe(false);
});
