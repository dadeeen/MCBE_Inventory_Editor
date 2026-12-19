import { expect, test } from "@playwright/test";
import { collectBrowserErrors, openSpecialFixture } from "./fixtures/app.mjs";

test("bulk replacement warns before emptying a shulker and again in the save review", async ({ page }) => {
  const errors = collectBrowserErrors(page);
  const name = "minecraft:undyed_shulker_box";
  await openSpecialFixture(page, {
    0: { slot: 0, name, count: 1, damage: 0, has_preserved_nbt: true,
      special_item: { kind: "shulker", editable: true, data: {
        items: [{ slot: 0, name: "minecraft:diamond", count: 64, damage: 0 }],
      } } },
  });
  const before = await page.evaluate(() => JSON.stringify(inventory));
  await page.locator('[data-slot="0"]').click();
  await page.locator('[data-slot="1"]').click({ modifiers: ["Control"] });
  await page.locator("#bulkItemSearch").fill(name);
  await page.locator("#bulkCount").fill("1");
  await page.locator("#btnBulkFill").click();
  await expect(page.locator("#confirmMessage")).toContainText(/Inhalt geht verloren.*diamond x64/i);
  await expect(page.locator("#confirmCancel")).toBeFocused();
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => JSON.stringify(inventory))).toBe(before);
  await page.locator("#btnBulkFill").click();
  await expect(page.locator("#confirmOk")).toHaveText("Ersetzen");
  await page.locator("#confirmOk").click();
  expect(await page.evaluate(() => inventory[0].replace_original_nbt)).toBe(true);
  await page.locator("#layoutSaveAction").click();
  await expect(page.locator("#saveComparedValues")).toContainText(/Inhalt geht verloren.*diamond x64/i);
  await expect(page.locator(".save-validation-row.warning")).toContainText(/Inhalt geht verloren.*diamond x64/i);
  await page.locator("#btnLeaveReview").click();
  await page.locator("#btnUndo").click();
  expect(await page.evaluate(() => JSON.stringify(inventory))).toBe(before);
  expect(errors).toEqual([]);
});

test("mixed bulk selection suggests compatible items and rejects unsupported data values", async ({ page }) => {
  const errors = collectBrowserErrors(page);
  await openSpecialFixture(page, {}, {
    items_db: { "minecraft:apple": ["Apfel", "Apple"], "minecraft:iron_helmet": ["Eisenhelm", "Iron Helmet"] },
    addable_items: ["minecraft:apple", "minecraft:iron_helmet"],
    stack_limits: { "minecraft:apple": 64, "minecraft:iron_helmet": 1 },
  });
  await page.locator('[data-slot="0"]').click();
  await page.locator('.armor-slot[data-slot="100"]').click({ modifiers: ["Control"] });
  await page.locator('.armor-slot[data-slot="103"]').click({ modifiers: ["Control"] });
  await page.locator("#bulkItemSearch").fill("apple");
  await page.locator("#bulkItemAutocomplete .autocomplete-item").filter({ hasText: "minecraft:apple" }).click();
  await page.locator("#bulkCount").fill("1");
  await page.locator("#bulkDamage").fill("7");
  await page.locator("#btnBulkFill").click();
  await expect(page.locator(".toast").filter({ hasText: "nur der Datenwert 0" })).toBeVisible();
  expect(await page.evaluate(() => Object.keys(inventory))).toEqual([]);
  await page.locator("#bulkDamage").fill("0");
  await page.locator("#btnBulkFill").click();
  expect(await page.evaluate(() => Object.keys(inventory))).toEqual(["0"]);
  expect(await page.evaluate(() => inventory[0].name)).toBe("minecraft:apple");
  expect(errors).toEqual([]);
});

test("partial database update keeps Apply locked through a fresh preview and scope changes", async ({ page }) => {
  const errors = collectBrowserErrors(page);
  await openSpecialFixture(page, {});
  const requests = [];
  // The live status can still describe a usable, older catalog while the
  // committed one is waiting for the editor to restart.
  await page.route("**/api/item-db/status", route => route.fulfill({ json: { success: true, item_db: {
    status: "ok", counts: { items: 8 }, verification: { verified: false, reason: "runtime-reload-failed" },
    reload_warning: "Bitte den Editor neu starten.",
  } } }));
  await page.route("**/api/update_db", route => {
    const { dry_run } = route.request().postDataJSON();
    requests.push(dry_run);
    return route.fulfill({ json: dry_run ? {
      success: true, outcome: "current", verification_required: true, summary: { status: "current" },
      resource_pack_release: "v1.26.70.3", update_review_token: "1".repeat(64),
    } : {
      success: false, outcome: "partial", update_committed: true, reloaded: false,
      reload_warning: "Bitte den Editor neu starten.", error: "Quelle unvollständig.",
      summary: { status: "incomplete", blocked: [{ section: "effects", reason: "Quelle unvollständig." }] },
    } });
  });
  await page.locator('.app-workflow-nav [data-workflow-view="tools"]').click();
  await page.locator('[data-tab-dash="dashUpdate"]').click();
  await page.locator("#btnUpdateDbApply").click();
  await page.locator("#confirmOk").click();
  await expect(page.locator("#updateDbResult")).toContainText("Bitte den Editor neu starten.");
  await expect(page.locator("#btnUpdateDbApply")).toBeDisabled();
  await page.locator("#btnUpdateDbDryRun").click();
  await expect(page.locator("#updateDbResult")).toContainText("Keine inhaltlichen Änderungen");
  await expect(page.locator("#updateDbResult")).not.toContainText("Update anwenden");
  await expect(page.locator("#btnUpdateDbApply")).toBeDisabled();
  await page.locator(".update-db-options > summary").click();
  await page.locator("#updateOnlySelect").selectOption("items");
  await expect(page.locator("#btnUpdateDbApply")).toBeDisabled();
  await expect(page.locator("#updateDbActionHint")).toContainText("Bitte den Editor neu starten.");
  expect(requests).toEqual([false, true]);
  expect(errors).toEqual([]);
});

test("catalog refresh reads the icon index only once when it reloads a clean player", async ({ page }) => {
  const errors = collectBrowserErrors(page);
  await openSpecialFixture(page, {});
  await page.locator('.app-workflow-nav [data-workflow-view="tools"]').click();
  await page.locator('[data-tab-dash="dashUpdate"]').click();
  let iconReads = 0;
  await page.route("**/api/icons/status*", route => {
    iconReads++;
    return route.fulfill({ json: { success: true, icons: {}, count: 0, sources: [], warnings: [] } });
  });
  await page.route("**/api/update_db", route => route.fulfill({ json: {
    success: true, outcome: "updated", update_committed: true, reloaded: true,
    item_db: { status: "ok", verification: { verified: true }, counts: { items: 9 } },
    summary: { status: "available" },
  } }));
  const playerRead = page.waitForResponse(response => response.url().endsWith("/api/player/load"));
  await page.locator("#btnUpdateDbApply").click();
  await page.locator("#confirmOk").click();
  await playerRead;
  await expect(page.locator("#btnUpdateDbDryRun")).toBeEnabled();
  expect(iconReads).toBe(1);
  expect(errors).toEqual([]);
});
