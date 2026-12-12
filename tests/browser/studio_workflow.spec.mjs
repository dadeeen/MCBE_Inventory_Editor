import { expect, test } from "@playwright/test";
import { collectBrowserErrors, openAppWithSmokeWorldScan, openDragFixture, selectSetting } from "./fixtures/app.mjs";

test("legacy preferences open Studio without interrupting world selection", async ({ page }) => {
  const errors = collectBrowserErrors(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem("mcbe-inventory-editor:storageSchema", "v3-dark-session-history");
    localStorage.setItem("mcbe-inventory-editor:theme", "minecraft");
    localStorage.setItem("mcbe-inventory-editor:layout", "classic");
  });
  await openAppWithSmokeWorldScan(page);
  await expect(page.locator("html")).toHaveAttribute("data-layout", "studio");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("#layoutSelect")).toHaveCount(0);
  await expect(page.locator("#themeSelect option")).toHaveText(["System", "Dunkel", "Hell"]);
  await expect(page.locator("#btnLoad")).toBeInViewport({ ratio: 1 });
  await page.locator(".world-card").first().click();
  await expect(page.locator("#btnLoad")).toBeEnabled();
  await selectSetting(page, "themeSelect", "light");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("#btnLoad")).toBeEnabled();
  expect(errors).toEqual([]);
});

for (const width of [320, 390, 947, 1366]) {
  test("all nine columns, advanced details and review are reachable at " + width + "px", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    await page.setViewportSize({ width, height: width === 320 ? 640 : 768 });
    await openDragFixture(page, { stack_limits: { "minecraft:stone": 64 } });
    const grid = await page.locator(".main-inventory-grid").evaluate(node => {
      const row = Array.from(node.querySelectorAll(".inventory-slot")).slice(0, 9);
      return row.map(slot => {
        const { left, right, y } = slot.getBoundingClientRect();
        return { left, right, y };
      });
    });
    expect(grid).toHaveLength(9);
    expect(grid[0].left).toBeGreaterThanOrEqual(0);
    expect(grid[8].right).toBeLessThanOrEqual(width);
    expect(grid[8].y).toBeCloseTo(grid[0].y, 1);

    const slot = page.locator('[data-slot="0"]');
    await slot.click();
    await expect(page.locator("#btnCloseDetail")).toBeInViewport();
    await expect(page.locator("#detailLore")).toBeHidden();
    await page.locator("#detailCount").fill("3");
    await page.locator("#slotAdvanced summary").first().click();
    await expect(page.locator("#detailLore")).toBeVisible();
    await page.locator("#btnCloseDetail").click();
    await expect(slot).toBeFocused();
    await expect(slot).toBeInViewport();
    await expect(page.locator("#layoutSaveStatus")).toHaveText("1 Änderung");
    await slot.click();
    const review = page.locator("#layoutSaveAction");
    await expect(review).toBeInViewport({ ratio: 1 });
    await review.click();
    await expect(page.locator('[data-view-landing="save"]')).toBeInViewport();
    await expect(page.locator("#playerManager")).toBeHidden();
    await expect(page.locator("#saveWorkflowSummary")).toContainText("Stein x3");
    await expect(page.locator("#btnReviewDiscardChanges")).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  });
}

test("a required server confirmation remains separate from valid input when returning to review with Ctrl+S", async ({ page }) => {
  await page.route("**/api/server_status", route => route.fulfill({ json: {
    success: true, server_status: { status: "unknown" }, status: "unknown",
    write_gate: { allowed: false, read_allowed: true, requires_unknown_server_confirmation: true },
  } }));
  await openDragFixture(page);
  await page.locator('[data-slot="0"]').dragTo(page.locator('[data-slot="1"]'));
  await expect(page.locator("#serverStatusBadge")).toHaveAttribute("data-focus-label", "Bestätigung nötig");
  await expect(page.locator("#serverStatusBadge")).not.toContainText("Schreiben gesperrt");
  await page.locator("#layoutSaveAction").click();
  await expect(page.locator("#saveWorkflowPanel .write-notice")).toContainText("Serverstatus unbekannt");
  await expect(page.locator("#saveWorkflowSummary")).toContainText("Eingaben gültig");
  await page.keyboard.press("Control+s");
  await expect(page.locator("#saveReviewOverlay")).toBeHidden();
  await expect(page.locator("#saveWorkflowPanel .write-notice")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#saveReviewOverlay")).toBeHidden();
});

test("holding Enter cannot discard player changes or accept the confirmation", async ({ page }) => {
  await openDragFixture(page);
  await page.locator('[data-slot="0"]').dragTo(page.locator('[data-slot="1"]'));
  await page.locator("#layoutSaveAction").click();
  const discard = page.locator("#btnReviewDiscardChanges");
  await discard.focus();
  await page.keyboard.down("Enter");
  try {
    await expect(page.locator("#confirmCancel")).toBeFocused();
    await page.keyboard.down("Enter");
    await expect(page.locator("#confirmOverlay")).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(page.locator("#confirmOk")).toBeFocused();
    await page.keyboard.down("Enter");
    await expect(page.locator("#confirmOverlay")).toBeVisible();
  } finally {
    await page.keyboard.up("Enter");
  }
  await page.keyboard.press("Escape");
  await expect(discard).toBeFocused();
  await expect(discard).toBeEnabled();
});

for (const trigger of ["focusSettingsToggle", "serverStatusBadge"]) {
  test("Escape closes only " + trigger + " while a slot draft is pending", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openDragFixture(page, { stack_limits: { "minecraft:stone": 64 } });
    const opener = page.locator("#" + trigger);
    const slot = page.locator('[data-slot="0"]');
    await slot.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#btnCloseDetail")).toBeFocused();
    await expect(page.locator("#btnCloseDetail")).toBeInViewport();
    await page.locator("#detailCount").fill("65");
    await expect(page.locator("#layoutSaveAction")).toBeDisabled();
    await opener.click();
    await expect(opener).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(opener).toHaveAttribute("aria-expanded", "false");
    await expect(opener).toBeFocused();
    await expect(page.locator("#confirmOverlay")).toBeHidden();
    await expect(page.locator("#detailCount")).toHaveValue("65");
    await page.locator("#btnCloseDetail").click();
    await expect(page.locator("#confirmCancel")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("#btnCloseDetail")).toBeFocused();
    await expect(page.locator("#detailCount")).toHaveValue("65");
  });
}

test("unapplied player stats stay marked until applied or reverted", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDragFixture(page);
  const xp = page.locator("#statXpLevel");
  const status = page.locator("#layoutSaveStatus");
  await page.locator('button[data-workflow-view="player-edit"]').first().click();
  const original = await xp.inputValue();
  const changed = original === "42" ? "43" : "42";
  await xp.fill(changed);
  await expect(status).toHaveText("Spielerwerte offen");
  await xp.fill(original);
  await expect(status).toHaveText("Keine Änderungen");
  await xp.fill(changed);
  await page.locator('button[data-workflow-view="inventory"]').first().click();
  await expect(page.locator("#focusStatsDraft")).toBeVisible();
  await expect(page.locator("#focusVitalXp")).toHaveText(changed);
  await expect(page.locator("#layoutSaveAction")).toHaveText("Spielerwerte übernehmen und prüfen");
  await page.locator("#layoutSaveAction").click();
  await expect(page.locator(".save-comparison tbody tr").filter({ hasText: "XP-Level" }).locator("td")).toHaveText([original, changed]);
  await page.keyboard.press("Control+s");
  await expect(page.locator("#saveReviewOverlay")).toBeHidden();
  await expect(status).toHaveText("1 Änderung");
  await page.locator('button[data-workflow-view="inventory"]').first().click();
  await expect(page.locator("#focusStatsDraft")).toBeHidden();
  await page.locator("#btnUndo").click();
  await expect(status).toHaveText("Keine Änderungen");
  await expect(xp).toHaveValue(original);
});

test("language selection keeps the original locale and cookie when there are unsaved changes", async ({ page }) => {
  await openDragFixture(page, { stack_limits: { "minecraft:stone": 64 } });
  const localeCookie = async () => (await page.context().cookies()).find(c => c.name === "mcbe_locale")?.value;
  const before = await localeCookie();
  const dialogs = [];
  page.on("dialog", async dialog => { dialogs.push(dialog.type()); await dialog.dismiss(); });
  await page.locator('[data-slot="0"]').click();
  for (const value of ["65", "3"]) {
    await page.locator("#detailCount").fill(value);
    await page.locator("#focusSettingsToggle").click();
    await page.locator("#languageSelect").selectOption("en");
    await expect(page.locator("#languageSelect")).toHaveValue("de");
    await expect(page.locator("html")).toHaveAttribute("lang", "de");
    await expect(page.locator("#detailCount")).toHaveValue(value);
    expect(await localeCookie()).toBe(before);
    await page.keyboard.press("Escape");
  }
  expect(dialogs).toEqual([]);
  await page.locator("#btnUndo").click();
  await expect(page.locator("#layoutSaveStatus")).toHaveText("Keine Änderungen");
  await page.locator("#focusSettingsToggle").click();
  await page.locator("#languageSelect").selectOption("en");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  expect(await localeCookie()).toBe("en");
});

for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }, { width: 320, height: 640 }]) {
  test(`presence does not move the selected slot or cover controls at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    let status = { other_sessions: 0 };
    await page.route("**/api/world/presence", route => route.fulfill({ json: { success: true, ...status } }));
    await openDragFixture(page);
    const slot = page.locator('.inventory-slot[data-slot="1"]');
    await slot.click();
    const search = page.locator("#detailItemSearch");
    await expect(search).toBeFocused();
    const geometry = () => page.evaluate(() => ["#inventoryContainer", '[data-slot="1"]', "#detailItemSearch"].map(selector => {
      const {x, y} = document.querySelector(selector).getBoundingClientRect();
      return [x, y];
    }));
    const baseline = await geometry();
    for (const [others, dirty, label] of [[2, 0, "Parallel geöffnet"], [2, 0, "Parallel geöffnet"],
            [2, 1, "Parallel bearbeitet"], [0, 0, "Meldungen"]]) {
      status = { other_sessions: others, same_player_sessions: others, same_player_dirty_sessions: dirty, other_dirty_sessions: dirty };
      await page.evaluate(() => updateWorldPresence());
      await expect(page.locator("#statusStackButton")).toHaveAttribute("data-focus-label", label);
      await expect(page.locator("#statusStackPanel .status-stack-entry.active").filter({ hasText: "Sitzungen" })).toHaveCount(others ? 1 : 0);
      await expect(page.locator(".toast:visible")).toHaveCount(0);
      await expect(search).toBeFocused();
      expect(await geometry()).toEqual(baseline);
    }
  });
}

test("a second mobile selection reopens the editor and search distinguishes direct matches", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDragFixture(page);
  await page.locator('[data-slot="2"]').click();
  await expect(page.locator("#detailCount")).toBeInViewport();
  await page.locator('[data-slot="0"]').click();
  await expect(page.locator("#detailCount")).toBeInViewport();
  await page.locator("#btnCloseDetail").click();
  await expect(page.locator('[data-slot="0"]')).toBeFocused();
  await page.locator("#gridSearch").fill("Stein");
  await expect(page.locator("#gridSearchResults")).toContainText("1 Treffer");
  await page.locator("#gridSearchResults").getByRole("button", { name: "Hotbar 1" }).click();
  await expect(page.locator('[data-slot="0"]')).toBeFocused();
  await page.locator("#gridSearch").fill("zzz-empty");
  await expect(page.locator("#gridSearchResults")).toContainText("Nichts gefunden");
  await page.getByRole("button", { name: "Suche löschen", exact: true }).click();
  await expect(page.locator("#gridSearch")).toBeFocused();
  await expect(page.locator("#gridSearchResults")).toBeHidden();
});

test("empty slot suggestions support arrows and Enter without moving the search field", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDragFixture(page, { addable_items: ["minecraft:stone", "minecraft:carrot"] });
  await page.locator('[data-slot="1"]').click();
  const search = page.locator("#detailItemSearch");
  await expect(search).toBeInViewport();
  await expect(page.locator("#detailCount")).toBeHidden();
  const top = (await search.boundingBox()).y;
  await search.fill("Ste");
  await search.press("ArrowDown");
  await expect(page.locator("#detailItemAutocomplete .autocomplete-item").first()).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(search).toBeFocused();
  await search.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(search).toHaveValue("minecraft:stone");
  await expect(page.locator("#detailCount")).toBeInViewport();
  expect(Math.abs((await search.boundingBox()).y - top)).toBeLessThan(3);
});

test("the active tool stays visible after returning to tools on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDragFixture(page);
  const tools = page.locator('.app-workflow-nav [data-workflow-view="tools"]');
  await tools.click();
  const audit = page.locator('[data-tab-dash="dashAudit"]');
  await audit.click();
  await page.locator('.app-workflow-nav [data-workflow-view="inventory"]').click();
  await tools.click();
  await expect(audit).toHaveClass(/active/);
  await expect(audit).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#dashAudit")).toBeVisible();
});
