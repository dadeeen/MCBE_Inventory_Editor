import { expect, test } from "@playwright/test";
import {
  collectBrowserErrors, openAppWithSmokeWorldScan, openDragFixture, NORMAL_BASE_URL, VIEWER_BASE_URL,
} from "./fixtures/app.mjs";

function playerList() {
  return [1, 2, 3].map(i => ({
    label: "player_server_00000000-0000-4000-8000-00000000000" + i,
    player_key: "synthetic-" + i, kind: "remote", short_id: "…00000" + i,
    alias: "", alias_revision: "revision-" + i, editable: true, exportable: true,
    position: { x: -1.5, y: 64, z: 17.8 }, dimension: 0,
    ...(i === 1 && { saved_name: "Mika", name_source: "PlayerName" }),
    ...(i === 2 && { saved_name: "Mika", name_source: "NameTag" }),
  }));
}

async function showPlayers(page, players) {
  await openDragFixture(page, ({ player_key }) => ({ player: players.find(p => p.player_key === player_key) }), players);
  await page.locator('.layout-context-chip[data-workflow-view="player"]').first().click();
  await expect(page.locator("#playerManagerSearch")).toBeVisible();
}

test("short IDs, name sources and stored positions remain legible on narrow screens", async ({ page }) => {
  const errors = collectBrowserErrors(page);
  const players = playerList();
  await showPlayers(page, players);
  await expect(page.locator(".player-name")).toHaveText(["Mika …000001", "Mika …000002", "Spieler …000003"]);
  await expect(page.locator(".player-meta").first()).toContainText("Name aus der Welt · Oberwelt · -2, 64, 17");
  await expect(page.locator(".player-meta").nth(1)).toContainText("Namensschild");
  await expect(page.locator(".player-row[aria-current=true]")).toHaveCount(1);
  await expect(page.locator(".player-badge")).toHaveCount(0);
  for (const width of [1366, 390, 320]) {
    await page.setViewportSize({ width, height: 768 });
    expect(await page.locator("#playersList, .player-name, .player-entry, .player-row").evaluateAll(nodes =>
      nodes.every(node => node.scrollWidth <= node.clientWidth + 1 &&
        (node.id === "playersList" || node.scrollHeight <= node.clientHeight + 1)))).toBe(true);
    await page.locator(".player-alias-button").first().click();
    await expect(page.locator("#playerAliasInput")).toBeFocused();
    expect(await page.locator("#playerAliasDialog").evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(page.locator(".player-alias-button").first()).toBeFocused();
  }
  await page.locator("#playerManagerSearch").fill(players[2].label);
  await expect(page.locator(".player-entry:visible .player-name")).toHaveText(["Spieler …000003"]);
  await page.locator(".player-entry:visible .player-alias-button").click();
  await expect(page.locator("#playerAliasSource")).toContainText("Kein Name in der Welt gespeichert");
  expect(errors).toEqual([]);
});

test("the list and alias dialog show the saved location without another world scan", async ({ page }) => {
  const players = playerList();
  const saved = { position: { x: 124, y: 64, z: 0 }, dimension: 1, has_inventory: true, has_ender_chest: true };
  await page.route("**/api/player/save", route => route.fulfill({ json: {
    success: true, player_revision: "after-move", saved_player: saved,
  } }));
  await showPlayers(page, players);
  let rescans = 0;
  page.on("request", request => { if (request.url().endsWith("/api/players")) rescans++; });
  // A retry can resume a lost read until this player is saved.
  const reads = [];
  await page.route("**/api/player/load", route => {
    reads.push(route.request().headers()["x-mcbe-read-id"]);
    if (reads.length === 1) return route.fulfill({ status: 504, json: { success: false } });
    return route.fallback();
  });
  expect(await page.evaluate(() => loadPlayer(currentPlayerKey))).toBe(false);
  await page.locator('.app-workflow-nav [data-workflow-view="player-edit"]').click();
  await page.locator("#statPosX").fill("123.9999999");
  await page.locator("#statDimensionId").selectOption("1");
  await page.locator("#layoutSaveAction").click();
  await page.locator("#btnSaveWorkflowRun").click();
  await expect.poll(() => page.evaluate(() => currentPlayerRevision)).toBe("after-move");
  expect(await page.evaluate(() => currentPlayer.position)).toEqual(saved.position);
  await page.locator('.layout-context-chip[data-workflow-view="player"]').first().click();
  await expect(page.locator(".player-row.active .player-location")).toHaveText("Nether · 124, 64, 0");
  await expect(page.locator(".player-row .player-location").nth(1)).toContainText("Oberwelt");
  await page.locator(".player-alias-button").first().click();
  await expect(page.locator("#playerAliasSource")).toContainText("Nether · 124, 64, 0");
  await page.keyboard.press("Escape");
  Object.assign(players[0], saved);
  expect(await page.evaluate(() => loadPlayer(currentPlayerKey))).toBe(true);
  expect(reads[1]).not.toBe(reads[0]);
  expect(rescans).toBe(0);
});

test("long aliases leave room for the ID, export restrictions and dialog controls in English", async ({ page }) => {
  const errors = collectBrowserErrors(page);
  const players = playerList();
  await page.context().addCookies([{ name: "mcbe_locale", value: "en", url: NORMAL_BASE_URL }]);
  await page.setViewportSize({ width: 320, height: 768 });
  Object.assign(players[2], { alias: "A".repeat(80), editable: false, reason: "Synthetic record" });
  await showPlayers(page, players);
  const entry = page.locator(".player-entry").last();
  await expect(entry.locator(".player-short-id")).toHaveText("…000003");
  await expect(entry.locator(".player-badge")).toHaveText("Export only");
  await expect(entry.locator(".player-meta")).toContainText("Synthetic record");
  expect(await entry.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await entry.getByRole("button", { name: /Edit alias for/ }).click();
  await expect(page.locator("#playerAliasInput")).toHaveValue(players[2].alias);
  await expect(page.locator("#playerAliasKey")).toBeHidden();
  await page.locator("#playerAliasDialog summary").click();
  await expect(page.locator("#playerAliasKey")).toHaveText(players[2].label);
  expect(await page.locator("#playerAliasDialog").evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await page.locator("#playerAliasCancel").click();
  await expect(page.locator(".player-row.active")).toHaveAttribute("data-player-key", "synthetic-1");
  expect(errors).toEqual([]);
});

test("aliases are independent of player selection and inventory drafts, including removal and conflicts", async ({ page }) => {
  const errors = collectBrowserErrors(page);
  const players = playerList();
  const writes = [];
  await page.route("**/api/player/alias", route => {
    const body = route.request().postDataJSON();
    writes.push(body);
    if (body.player_key === players[1].player_key) {
      return route.fulfill({ status: 409, json: { success: false, code: "player_alias_stale", error: "Liste aktualisieren" } });
    }
    return route.fulfill({ json: { success: true, player_key: body.player_key, alias: body.alias, alias_revision: "new-revision" } });
  });
  await showPlayers(page, players);
  await page.locator('.app-workflow-nav [data-workflow-view="player-edit"]').click();
  await page.locator("#statHealth").fill("7");
  await page.locator('.layout-context-chip[data-workflow-view="player"]').first().click();
  const edit = page.locator(".player-alias-button");
  await edit.first().click();
  await expect(page.locator("#playerAliasSave")).toBeDisabled();
  await page.locator("#playerAliasInput").fill("  <Alex>  ");
  await page.keyboard.press("Enter");
  await expect(page.locator("#playerAliasDialog")).toBeHidden();
  await expect(page.locator(".player-row.active .player-name")).toHaveText("<Alex> …000001");
  await expect(page.locator("#layoutCurrentPlayer")).toContainText("<Alex>");
  await expect(edit.first()).toBeFocused();
  expect(writes[0]).toEqual({
    world_path: "tests/fixtures/worlds/SmokeWorld", player_key: "synthetic-1", alias: "<Alex>", alias_revision: "revision-1",
  });
  const search = page.locator("#playerManagerSearch");
  await search.fill("mika");
  await expect(page.locator(".player-entry:visible")).toHaveCount(2);
  await edit.nth(1).click();
  await page.locator("#playerAliasInput").fill("Nina");
  await page.locator("#playerAliasSave").click();
  await expect(page.locator("#playerAliasError")).toContainText("Liste aktualisieren");
  await expect(page.locator("#playerAliasInput")).toHaveValue("Nina");
  await page.locator("#playerAliasCancel").click();
  await expect(page.locator(".player-row.active")).toHaveAttribute("data-player-key", "synthetic-1");
  await search.fill("alex");
  await expect(page.locator(".player-entry:visible")).toHaveCount(1);
  await edit.first().click();
  await expect(page.locator("#playerAliasSource")).toContainText("Mika");
  await page.locator("#playerAliasRemove").click();
  await expect(search).toBeFocused();
  await expect(page.locator(".player-entry:visible")).toHaveCount(0);
  expect(writes[2]).toMatchObject({ alias: "", alias_revision: "new-revision" });
  await search.clear();
  await expect(page.locator(".player-row.active .player-name")).toHaveText("Mika …000001");
  await expect(page.locator("#statHealth")).toHaveValue("7");
  expect(await page.evaluate(() => hasUnsavedChanges())).toBe(true);
  expect(errors).toEqual([]);
});

test("read-only editor shows shared aliases without editing controls", async ({ page }) => {
  const players = playerList();
  players[0].alias = "Alex";
  await page.route("**/api/players", route => route.fulfill({ json: { success: true, world_name: "Test", players } }));
  await openAppWithSmokeWorldScan(page, VIEWER_BASE_URL);
  await page.locator(".world-card").click();
  await page.locator("#btnLoad").click();
  await expect(page.locator(".player-row").first()).toContainText("Alex …000001");
  await expect(page.locator(".player-alias-button")).toHaveCount(0);
});
