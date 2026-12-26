import { expect, test } from "@playwright/test";
import {
  captureBrowserEvidence,
  collectBrowserErrors,
  openAppAndWaitForScan,
  openAppWithEmptyWorldScan,
  openDragFixture,
  selectSetting,
} from "./fixtures/app.mjs";

// Headless Chromium hides scrollbars, masking width changes when results shrink.
test.use({
  launchOptions: async ({ launchOptions }, use) => {
    await use({ ...launchOptions, ignoreDefaultArgs: ["--hide-scrollbars"] });
  },
});

test("Studio keeps warnings visible and shows the current world only once across views", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  await page.route("**/api/world/presence", route => route.fulfill({ json: {
    success: true, other_sessions: 1, same_player_sessions: 1,
    other_dirty_sessions: 1, same_player_dirty_sessions: 1,
  } }));
  await openDragFixture(page);
  await page.evaluate(() => updateWorldPresence());
  await page.evaluate(() => MCBEWorldStatusView.applyLoadErrorPanel(
    document.getElementById("loadErrorPanel"),
    MCBEWorldStatusView.loadErrorHtml({ message: "Spieler konnte nicht erneut geladen werden." }),
  ));
  await page.locator("#worldName").evaluate(node => {
    node.textContent = "Unsere gemeinsame Abenteuerwelt mit einem besonders langen Namen";
  });

  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    for (const view of ["inventory", "player-edit", "player", "save", "inventory"]) {
      const selector = view === "player" ? '.layout-context-chip[data-workflow-view="player"]'
        : view === "save" ? "#layoutSaveAction" : `.app-workflow-nav [data-workflow-view="${view}"]`;
      await page.locator(selector).click();
      const warning = page.locator("#statusStackButton");
      await expect(warning).toBeVisible();
      await expect(warning).toHaveAttribute("data-focus-label", "Parallel bearbeitet");
      await warning.click();
      await expect(page.locator("#statusStackPanel")).toContainText("Eine andere Sitzung hat ungespeicherte Änderungen");
      await page.keyboard.press("Escape");
      await expect(page.locator("#worldSection #loadErrorPanel")).toBeVisible();
      await expect(page.locator("#selectedWorldBar")).toBeHidden();
      await expect(page.locator("#layoutCurrentWorld")).toBeVisible();
      await expect(page.locator(".toast").filter({ hasText: "andere Sitzung" })).toHaveCount(0);
      await expect(page.locator("#loadErrorPanel")).toHaveCount(1);
      if (view === "player" || view === "save") {
        expect(await page.locator("#layoutCurrentWorld").evaluate(node => {
          const style = getComputedStyle(node);
          return node.getBoundingClientRect().height <= parseFloat(style.lineHeight) * 2 + 1
            && style.webkitLineClamp === "2";
        })).toBe(true);
        await expect(page.locator(view === "player" ? "#playerManager" : "#saveWorkflowPanel")).toBeVisible();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    }
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator("#statusStackButton.error")).toBeVisible();
  expect(browserErrors).toEqual([]);
});

test("Studio keeps warning details readable and its status log inside narrow windows", async ({ page }) => {
  await openDragFixture(page);
  const message = "Die Welt wurde außerhalb des Editors verändert. Spieler neu laden, bevor Änderungen gespeichert werden.";
  await page.evaluate(message => logStatus(message, "warning", { key: "visual-warning", active: true }), message);
  const status = page.locator("#statusStackButton");
  const panel = page.locator("#statusStackPanel");

  for (const viewport of [{ width: 1920, height: 1080 }, { width: 1600, height: 900 }, { width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 568 }]) {
    await page.setViewportSize(viewport);
    await expect(status).toBeVisible();
    await expect(page.locator("#statusStackSummary")).toHaveText(message);
    await expect(status).toHaveAttribute("data-focus-label", "Meldungen (1)");
    await expect(page.locator("#statusStackSummary")).toBeHidden();
    if (viewport.width >= 1600) {
      const centers = await page.evaluate(() =>
        [".logo", ".header-status-area", ".focus-command-bar"].map(selector => {
          const rect = document.querySelector(`.app-header ${selector}`).getBoundingClientRect();
          return rect.y + rect.height / 2;
        }));
      expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);
    }
    const server = page.locator("#serverStatusBadge");
    await expect(server).toBeInViewport();
    await expect(server).toHaveAttribute("data-focus-label", /\S/);
    // The full status text belongs in the popover, not next to the short label.
    expect(await server.evaluate(node => {
      const text = document.createRange();
      text.selectNodeContents(node);
      return text.getBoundingClientRect().width;
    })).toBe(0);
    await server.press("Enter");
    await expect(page.locator("#focusServerStatusPanel")).toBeVisible();
    await expect(page.locator("#focusServerStatusText")).toHaveText(await server.textContent());
    await page.keyboard.press("Escape");
    await expect(page.locator("#focusServerStatusPanel")).toBeHidden();
    await expect(server).toBeFocused();
    await status.focus();
    await page.keyboard.press("Enter");
    await expect(status).toHaveAttribute("aria-expanded", "true");
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(message);
    const box = await panel.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    await page.keyboard.press("Enter");
    await expect(panel).toBeHidden();
  }
});

test("Studio keeps the inspector in view while scrolling and locks the page for the item browser", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDragFixture(page);
  await page.locator('[data-slot="0"]').click();
  await page.evaluate(() => window.scrollTo(0, 0));
  const inspector = page.locator(".workspace > .right-panel");
  const stickyTop = (await page.locator(".layout-controls").boundingBox()).y;
  const initialTop = (await inspector.boundingBox()).y;
  await page.evaluate(top => window.scrollTo(0, top + 60), initialTop);
  // The available scroll distance varies with the platform's font metrics.
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(initialTop - stickyTop);
  await expect.poll(async () => Math.abs((await inspector.boundingBox()).y - stickyTop)).toBeLessThan(2);
  await expect(page.locator("#detailItemSearch")).toBeInViewport();

  const trigger = page.locator("#btnBrowserDetail");
  await trigger.scrollIntoViewIfNeeded();
  const scrollBefore = await page.evaluate(() => window.scrollY);
  await trigger.click();
  await expect(page.locator("#itemBrowserOverlay")).toBeVisible();
  await expect(page.locator("#browserSearchInput")).toBeFocused();
  const grid = page.locator(".main-inventory-grid");
  const gridTop = (await grid.boundingBox()).y;
  await page.mouse.move(8, 8);
  await page.mouse.wheel(0, -500);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect((await grid.boundingBox()).y).toBeCloseTo(gridTop, 1);
  await page.keyboard.press("Escape");
  await expect(page.locator("#itemBrowserOverlay")).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(scrollBefore);
  await expect.poll(async () => Math.abs((await inspector.boundingBox()).y - stickyTop)).toBeLessThan(2);
  expect(browserErrors).toEqual([]);
});

test("adaptive item icons keep equipment numbers separate across screen sizes", async ({ page }) => {
  const errors = collectBrowserErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  // A non-square flipbook catches accidental stretching when equipment tiles
  // grow vertically to make room for their optional number row.
  const iconUrl = "/api/icons/equipment-size-fixture";
  await page.route("**/api/icons/equipment-size-fixture", route => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="48"><path fill="#ddd" d="M0 0h16v16H0z"/></svg>',
  }));
  await page.route("**/api/icons/status*", route => route.fulfill({ json: {
    success: true, count: 1, icons: { "minecraft:iron_helmet": { url: iconUrl } }, sources: [], warnings: [],
  } }));
  await openDragFixture(page, {
    inventory: Object.fromEntries([9, 100, 101, 102, 103, -106].map(slot => [slot, {
      slot, name: "minecraft:iron_helmet", count: 1, damage: 0,
      enchantments: slot === 102 ? [{ id: 0, lvl: 1 }] : [],
    }])),
  });
  await page.evaluate(() => loadLocalIconIndex({ rescan: false }));
  await expect(page.locator('.armor-slot[data-slot="103"] .item-visual img')).toBeVisible();

  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const numbers of [true, false]) {
      await page.locator("#toggleSlotNumbers").setChecked(numbers);
      const geometry = await page.locator(".armor-slot, .offhand-slot").evaluateAll(slots => slots.map(slot => {
        const image = slot.querySelector(".item-visual img");
        const badge = slot.querySelector(".slot-number-badge");
        const s = slot.getBoundingClientRect(), i = image.getBoundingClientRect(), b = badge?.getBoundingClientRect();
        const label = slot.querySelector(".studio-equipment-label");
        const caption = label.getBoundingClientRect();
        const hit = document.elementFromPoint(caption.x + caption.width / 2, caption.y + caption.height / 2);
        const frame = slot.closest(".armor-offhand-layout").getBoundingClientRect();
        const offhand = document.querySelector(".offhand-slot-container").getBoundingClientRect();
        return { slot: slot.dataset.slot, w: i.width, h: i.height, badge: !!badge,
          gap: b ? i.top - b.bottom : null,
          captionVisible: label.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !!hit,
          captionInterceptsClick: label.contains(hit),
          captionFrameGap: frame.bottom - caption.bottom,
          captionSeparatorGap: slot.classList.contains("armor-slot") ? offhand.left - caption.right : null,
          centered: (i.top + i.bottom - s.top - s.bottom) / 2,
          inside: i.top >= s.top && i.bottom <= s.bottom && i.left >= s.left && i.right <= s.right };
      }));
      expect(geometry).toHaveLength(5);
      for (const item of geometry) {
        const context = JSON.stringify({ width, numbers, ...item });
        expect(item.badge, context).toBe(numbers);
        expect(item.w, context).toBeGreaterThanOrEqual(27);
        expect(item.w, context).toBeLessThanOrEqual(32);
        expect(Math.abs(item.w - item.h), context).toBeLessThan(0.5);
        expect(item.inside, context).toBe(true);
        expect(item.captionVisible, context).toBe(true);
        expect(item.captionInterceptsClick, context).toBe(false);
        expect(item.captionFrameGap, context).toBeGreaterThanOrEqual(8);
        if (item.captionSeparatorGap !== null) {
          expect(item.captionSeparatorGap, context).toBeGreaterThanOrEqual(10);
        }
        if (numbers) expect(item.gap, context).toBeGreaterThanOrEqual(2);
        else expect(Math.abs(item.centered), context).toBeLessThan(1);
      }
      const inventoryIcon = await page.locator('.main-inventory-grid [data-slot="9"] img').boundingBox();
      expect(inventoryIcon.width).toBeLessThanOrEqual(40);
      if (width === 1440) expect(inventoryIcon.width).toBeGreaterThan(28);
      const enderHeading = await page.locator(".ender-title").boundingBox();
      const enderGrid = await page.locator(".ender-chest-grid").boundingBox();
      expect(enderGrid.y - enderHeading.y - enderHeading.height).toBeGreaterThanOrEqual(8);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    }
  }
  expect(errors).toEqual([]);
});

test("Studio shows a dozen worlds at a glance and keeps folders and dates aligned", async ({ page }) => {
  const errors = collectBrowserErrors(page);
  const worlds = Array.from({ length: 12 }, (_, i) => ({
    name: i < 2 ? "Survival" : `Testwelt ${i}`,
    folder: `Ordner${i}`,
    path: `tests/fixtures/worlds/Ordner${i}`,
    source_kind: "minecraft-default",
    modified_ts: 1700000000 - i * 86400,
  }));
  await page.route("**/api/scan_worlds", route => route.fulfill({ json: { success: true, worlds } }));
  await page.setViewportSize({ width: 1556, height: 1068 });
  await openAppAndWaitForScan(page);
  const rows = page.getByRole("option").and(page.locator(".world-card"));
  await expect(rows).toHaveCount(12);
  await expect(page.locator("#worldCountHint")).toHaveText("12 Welten gefunden");
  await expect(rows.first()).toHaveAccessibleName("Survival · Ordner0");
  await expect(rows.nth(1)).toHaveAccessibleName("Survival · Ordner1");
  for (const [width, height, minimum] of [[1556, 1068, 12], [1440, 900, 12], [1366, 768, 10]]) {
    await page.setViewportSize({ width, height });
    const result = await rows.evaluateAll(items => {
      const list = document.getElementById("worldList").getBoundingClientRect();
      const bounds = items.map(el => el.getBoundingClientRect());
      const columns = items.map(el => ["strong", "code", "small"].map(selector => el.querySelector(selector).getBoundingClientRect()));
      return {
        fullRows: bounds.filter(r => r.top >= list.top && r.bottom <= Math.min(list.bottom, innerHeight)).length,
        aligned: columns.every(([name, folder, date]) =>
          name.right < folder.left && folder.right < date.left && folder.left === columns[0][1].left && date.right === columns[0][2].right),
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    expect(result.fullRows, `visible rows at ${width}×${height}`).toBeGreaterThanOrEqual(minimum);
    expect(result.aligned).toBe(true);
    expect(result.overflow).toBe(0);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#worldSearchInput").fill("No matching world");
  await expect(page.locator("#worldCountHint")).toHaveText("0 von 12 Welten sichtbar");
  await expect(page.locator("#worldCountHint")).toBeVisible();
  await expect(page.locator("#autoPathHint")).toBeHidden();
  await expect(page.locator("#worldScanEmpty")).toContainText("Keine Treffer");
  await page.locator("#worldSearchInput").fill("Survival");
  await expect(page.locator("#worldCountHint")).toHaveText("2 von 12 Welten sichtbar");
  await rows.first().focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#selectedWorldPath")).toContainText("Ordner1");
  await expect(page.locator("#btnLoad")).toBeInViewport({ ratio: 1 });
  expect(errors).toEqual([]);
});

test("date and name sort across search locations, source sort groups them", async ({ page }) => {
  const worlds = ["Zeder", "Apfel", "Birke", "Eiche"].map((name, i) => ({
    name, folder: name, path: `tests/fixtures/worlds/${name}`,
    source_kind: "user-root", source_label: i % 2 ? "Kopien" : "Originale",
    modified_ts: 1700000000 - i * 3600,
  }));
  const scan_roots = [{ status: "ok", kind: "user-root", label: "Kopien", world_count: 2 }];
  await page.route("**/api/scan_worlds", route => route.fulfill({ json: { success: true, worlds, scan_roots } }));
  await openAppAndWaitForScan(page);
  const names = page.locator(".world-card strong");
  await expect(names).toHaveText(["Zeder", "Apfel", "Birke", "Eiche"]);
  await expect(page.locator(".world-card-source")).toHaveText(["Originale", "Kopien", "Originale", "Kopien"]);
  await page.locator("#worldSortSelect").selectOption("name");
  await expect(names).toHaveText(["Apfel", "Birke", "Eiche", "Zeder"]);
  await page.locator("#worldSortSelect").selectOption("source");
  await expect(page.locator(".world-source-group")).toHaveCount(2);
  await expect(page.getByRole("group", { name: "Kopien" }).locator("strong")).toHaveText(["Apfel", "Eiche"]);
  await expect(page.locator("#worldDiagnostics")).toBeHidden();
  const toggle = page.locator("#btnToggleDiagnostics");
  const buttonTop = await toggle.evaluate(el => el.getBoundingClientRect().top);
  await toggle.click();
  await expect(page.locator("#worldDiagnostics .diagnostic-row")).toBeVisible();
  expect(await toggle.evaluate(el => el.getBoundingClientRect().top)).toBe(buttonTop);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.click();
  await expect(page.locator("#worldDiagnostics")).toBeHidden();
});

test("a single world needs no duplicate summary and filtering never hides the loaded world", async ({ page }) => {
  const worlds = ["Insel", "Berge"].map(name => ({
    name, folder: name, path: `/worlds/${name}`, source_kind: "docker-root",
  }));
  let visible = worlds.slice(0, 1);
  await page.route("**/api/scan_worlds", route => route.fulfill({ json: { success: true, worlds: visible } }));
  await page.route("**/api/world/presence", route => route.fulfill({ json: { success: true, other_sessions: [] } }));
  await page.route("**/api/players", route => route.fulfill({ json: { success: true, players: [], world_name: "Insel" } }));
  await openAppAndWaitForScan(page);
  const row = page.locator(".world-card").first();
  await expect(row).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#selectedWorldName")).toBeHidden();
  await expect(page.locator(".world-folder-heading")).toHaveText("Ordner");
  await expect(row.locator("code")).toHaveText("Insel");
  await page.setViewportSize({ width: 390, height: 900 });
  await page.locator("#btnToggleManualWorld").click();
  await page.locator("#worldPath").fill("/worlds/Other");
  await page.locator("#btnToggleManualWorld").click();
  await expect(row).toHaveAttribute("aria-selected", "false");
  await row.dblclick({ delay: 30 });
  await expect(page.locator("body")).toHaveClass(/app-world-loaded/);
  await page.locator('.layout-context-chip[data-workflow-view="world"]').click();
  await expect(row).toHaveAccessibleName("Insel · Geladen");
  await expect(page.locator("#worldBanner")).toBeHidden();
  await expect(page.locator("#btnCopySelectedWorldPath")).toBeVisible();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.locator("#btnLoad")).toBeInViewport();
    await expect(row.locator("code")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await captureBrowserEvidence(page, `single-world-${width}`, "#worldSection");
  }
  await page.locator("#worldSearchInput").fill("Berge");
  await expect(page.locator("#worldBanner")).toBeVisible();
  await expect(page.locator("#selectedWorldName")).toBeVisible();
  await page.locator("#worldSearchInput").clear();
  visible = worlds;
  await page.locator("#btnRefreshWorlds").click();
  await page.getByRole("option", {name: "Berge"}).click();
  await expect(page.locator("#selectedWorldName")).toHaveText("Berge");
  await expect(page.locator("#selectedWorldPath")).toContainText("Berge");
  await expect(page.locator("#worldBanner")).toBeVisible();
  await expect(page.locator("#worldName")).toHaveText("Insel");
  await expect(page.getByRole("option", {name: "Insel · Geladen"})).toHaveAttribute("aria-selected", "false");
  await captureBrowserEvidence(page, "world-switch", "#worldSection");
});

for (const width of [320, 390, 1440]) {
  test(`double-clicks keep the same target before and after a load error at ${width}px`, async ({ page }) => {
    const worlds = Array.from({ length: 8 }, (_, i) => ({
      name: `Welt ${i}`, folder: `Welt ${i}`, path: `/worlds/${i}`, source_kind: "docker-root",
    }));
    const requests = [];
    await page.setViewportSize({ width, height: 900 });
    await page.route("**/api/scan_worlds", route => route.fulfill({ json: { success: true, worlds } }));
    await page.route("**/api/world/presence", route => route.fulfill({ json: { success: true, other_sessions: [] } }));
    await page.route("**/api/players", route => {
      requests.push(route.request().postDataJSON().world_path);
      return route.fulfill({ json: requests.length === 1
        ? { success: false, error: "Fehler beim Öffnen" }
        : { success: true, players: [], world_name: "Welt 0" } });
    });
    await openAppAndWaitForScan(page);
    if (width === 390) await page.evaluate(() => { appConfig.is_docker = true; });
    const rows = page.locator(".world-card");
    await expect(rows).toHaveCount(worlds.length);
    const doubleClick = async index => {
      await rows.nth(index).scrollIntoViewIfNeeded();
      const { x, y, height } = await rows.nth(index).boundingBox();
      await page.mouse.dblclick(x + 40, y + height / 2, { delay: 30 });
    };
    await doubleClick(1);
    await expect(page.locator("#loadErrorPanel .load-error-title")).toContainText("Welt 1");
    await rows.nth(2).click();
    await expect(page.locator("#loadErrorPanel .load-error-title")).toContainText("Welt 1");
    if (width === 390) await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await doubleClick(0);
    await expect(page.locator("#worldName")).toHaveText("Welt 0");
    await expect(page.locator("#loadErrorPanel")).toBeHidden();
    expect(requests).toEqual(["/worlds/1", "/worlds/0"]);
    if (width === 390) {
      await page.locator('.layout-context-chip[data-workflow-view="world"]').click();
      await rows.nth(1).click();
      await expect(page.locator("#worldBanner")).toBeVisible();
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await doubleClick(0);
      await expect.poll(() => requests).toEqual(["/worlds/1", "/worlds/0", "/worlds/0"]);
    }
  });
}

test("the loaded world name fits beside unsaved changes in a four-column list", async ({ page }) => {
  await openAppWithEmptyWorldScan(page);
  await expect(page.locator("#worldScanLoading")).toBeHidden();
  const list = page.locator("#worldList");
  await list.evaluate(worldList => MCBEWorldCardsView.applyWorldCardsRender({ worldList }, [
    { path: "/a", name: "Welt A", folder: "Welt A", source: "Docker-Weltenordner" },
    { path: "/b", name: "Welt B", folder: "Kopie", source: "Eigene" },
  ], { loadedWorldPath: "/a", isDirty: true, groupBySource: false, sourceLabelForWorld: world => world.source }));
  await expect(list.locator(".world-card-dirty")).toBeVisible();
  for (const width of [701, 720, 780]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await list.locator("strong").first().evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
});

test("Studio world selection keeps the card and world list stationary", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const worlds = Array.from({ length: 10 }, (_, i) => ({
    path: `tests/fixtures/worlds/StableWorld${i}`,
    name: `Welt ${i + 1}`,
    folder: `StableWorld${i}`,
    source_kind: "configured-root",
    source_label: "Konfigurierter Welt-Root",
    modified_ts: null,
    modified_iso: "",
  }));
  await page.route("**/api/scan_worlds", route => route.fulfill({ json: { success: true, worlds } }));
  await openAppAndWaitForScan(page);
  // Receiving headers does not mean the response body has been rendered yet.
  await expect(page.locator(".world-card")).toHaveCount(worlds.length);
  await expect(page.locator("#worldScanLoading")).toBeHidden();
  const selection = page.locator("#selectedWorldBar");
  await expect(selection).toBeVisible();
  await expect(selection).toContainText("Keine Welt ausgewählt");
  await expect(page.locator("#btnLoad")).toBeDisabled();
  await expect(page.locator("#btnCopySelectedWorldPath")).toBeDisabled();
  await expect(page.locator("#btnOpenSelectedWorld")).toBeDisabled();
  const geometry = async () => page.evaluate(() => ({
    card: document.getElementById("selectedWorldBar").getBoundingClientRect().toJSON(),
    picker: document.getElementById("worldPicker").getBoundingClientRect().toJSON(),
    list: document.getElementById("worldList").getBoundingClientRect().toJSON(),
  }));
  const before = await geometry();
  await page.locator(".world-card").first().click();
  await expect(selection).toContainText("Welt 1");
  await expect(page.locator("#btnLoad")).toBeEnabled();
  expect(await page.locator("body").evaluate(el => el.classList.contains("app-world-loaded"))).toBe(false);
  const after = await geometry();
  for (const part of ["card", "picker", "list"]) {
    expect(Math.abs(after[part].y - before[part].y), `${part} moved after selecting a world`).toBeLessThanOrEqual(1);
  }
  expect(Math.abs(after.card.height - before.card.height)).toBeLessThanOrEqual(1);
  await page.reload();
  await expect(selection).toContainText("Keine Welt ausgewählt");
  await expect(page.locator("#btnLoad")).toBeDisabled();
  await expect(selection).toBeVisible();
});

test("Studio routine status messages keep the workspace stable across font metrics and window sizes", async ({ page }) => {
  await openAppWithEmptyWorldScan(page);
  await expect(page.locator("#worldScanLoading")).toBeHidden();
  await expect(page.locator("#serverStatusBadge")).not.toHaveText("Status wird geprüft");
  const worldSection = page.locator("#worldSection");
  const top = () => worldSection.evaluate(node => node.getBoundingClientRect().top + window.scrollY);
  const messages = ["Keine Hinweise", "Welt ausgewählt. Mit Doppelklick oder „Welt laden“ öffnen.", "Erfolgreich"];
  // Arial reproduces the header wrap seen with Linux's narrower font metrics.
  for (const font of ["Segoe UI", "Arial"]) {
    const style = await page.addStyleTag({ content: `body, button { font-family: "${font}", sans-serif !important; }` });
    for (const width of [320, 390, 1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      // Resize/font changes animate button sizes. Compare messages only after
      // those finite transitions finish; keep infinite loading animations out.
      await page.evaluate(async () => {
        const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await frames();
        await Promise.all(document.getAnimations()
          .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().iterations))
          .map(animation => animation.finished.catch(() => {})));
        await frames();
      });
      let before;
      for (const message of messages) {
        await page.evaluate(message => logStatus(message, "success", { key: "stable-status" }), message);
        await expect(page.locator("#statusStackSummary")).toHaveText(message);
        const after = await top();
        if (before !== undefined) expect(Math.abs(after - before), `${font}, ${width}px, ${message}`).toBeLessThanOrEqual(1);
        before = after;
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    }
    await style.evaluate(node => node.remove());
  }
});

test("world rescans retain keyboard focus and scroll when the results are unchanged", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const worlds = Array.from({ length: 28 }, (_, i) => ({
    path: `tests/fixtures/worlds/RescanWorld${i}`,
    name: `Rescan Welt ${String(i + 1).padStart(2, "0")}`,
    folder: `RescanWorld${i}`,
    source_kind: "configured-root",
  }));
  let releaseScan;
  let holdScan = false;
  await page.route("**/api/scan_worlds", async route => {
    if (holdScan) await new Promise(resolve => { releaseScan = resolve; });
    await route.fulfill({ json: { success: true, worlds } });
  });
  await openAppAndWaitForScan(page);
  holdScan = true;
  releaseScan = undefined;
  await page.locator("#btnRefreshWorlds").click();
  await expect.poll(() => Boolean(releaseScan)).toBe(true);
  const card = page.locator(".world-card").nth(20);
  await card.focus();
  const focusedPath = await card.getAttribute("data-world-path");
  const previousScroll = await page.locator("#worldList").evaluate(el => el.scrollTop);
  expect(previousScroll).toBeGreaterThan(0);
  releaseScan();
  await expect(page.locator("#worldScanLoading")).toBeHidden();
  await expect(page.locator(".world-card").nth(20)).toBeFocused();
  expect(await page.locator("#worldList").evaluate(el => el.scrollTop)).toBe(previousScroll);
  expect(await page.locator(":focus").getAttribute("data-world-path")).toBe(focusedPath);
});

for (const failure of ["response", "connection"]) {
  test(`failed world rescans clear obsolete selectable results (${failure})`, async ({ page }) => {
    let failScan = false;
    await page.route("**/api/scan_worlds", route => {
      if (failScan) return failure === "connection" ? route.abort("failed")
        : route.fulfill({ status: 500, json: { success: false, error: "Synthetic scan failure" } });
      return route.fulfill({ json: { success: true, worlds: [
        { name: "Test A", folder: "A", path: "tests/fixtures/worlds/A" },
        { name: "Test B", folder: "B", path: "tests/fixtures/worlds/B" },
      ] } });
    });
    await openAppAndWaitForScan(page);
    await expect(page.locator(".world-card")).toHaveCount(2);
    failScan = true;
    await page.locator("#btnRefreshWorlds").click();
    await expect(page.locator("#worldScanEmpty")).toContainText(failure === "connection" ? "Weltsuche nicht erreichbar" : "Weltsuche fehlgeschlagen");
    await expect(page.locator(".world-card")).toHaveCount(0);
    await expect(page.locator("#selectedWorldBar")).toBeHidden();
    await page.locator("#worldSearchInput").press("Enter");
    await expect(page.locator("#btnLoad")).toBeDisabled();
  });
}

test("Studio keeps the world load action in view while long search results scroll independently", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const worlds = Array.from({ length: 28 }, (_, i) => ({
    path: `tests/fixtures/worlds/StudioWorld${i}`,
    name: `Studio Welt ${i + 1}`,
    folder: `StudioWorld${i}`,
    source_kind: "configured-root",
    source_label: "Konfigurierter Welt-Root",
    modified_ts: null,
    modified_iso: "",
  }));
  await page.route("**/api/scan_worlds", route => route.fulfill({ json: { success: true, worlds } }));
  await openAppAndWaitForScan(page);
  const cards = page.locator(".world-card");
  const list = page.locator("#worldList");
  const load = page.locator("#btnLoad");
  await cards.first().click();
  await expect(load).toBeInViewport({ ratio: 1 });
  const before = await load.boundingBox();
  expect(before.y + before.height).toBeLessThan((await list.boundingBox()).y);
  await cards.first().press("End");
  await expect(cards.last()).toBeFocused();
  await expect(cards.last()).toBeInViewport({ ratio: 1 });
  // The card can be fully visible even when the list clips its focus ring.
  const focus = await cards.last().evaluate(card => {
    const list = card.closest("#worldList");
    const style = getComputedStyle(card);
    const width = parseFloat(style.outlineWidth);
    const bottom = card.getBoundingClientRect().bottom + width + parseFloat(style.outlineOffset);
    const listBottom = list.getBoundingClientRect().top + list.clientTop + list.clientHeight;
    return { width, clipped: bottom - listBottom };
  });
  expect(focus.width).toBeGreaterThan(0);
  expect(focus.clipped).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(1);

  // Focusing a card can scroll even a list that ignores the mouse wheel.
  const lastScroll = await list.evaluate(el => el.scrollTop);
  expect(lastScroll).toBeGreaterThan(0);
  await list.hover();
  await page.mouse.wheel(0, -300);
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeLessThan(lastScroll);
  expect((await load.boundingBox()).y).toBe(before.y);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  const search = page.locator("#worldSearchInput");
  const query = worlds.at(-1).name;
  const match = cards.filter({ hasText: query });
  const widthBeforeFilter = (await match.boundingBox()).width;
  await search.fill(query);
  await expect(cards).toHaveCount(1);
  expect(await list.evaluate(el => el.scrollHeight - el.clientHeight)).toBe(0);
  expect(Math.abs((await match.boundingBox()).width - widthBeforeFilter)).toBeLessThanOrEqual(1);
  await search.clear();
  await expect(cards).toHaveCount(worlds.length);

  // Expanded controls can naturally exceed the viewport. The sidebar follows
  // the page while the world list retains its own bounded scroll region.
  await page.setViewportSize({ width: 1440, height: 650 });
  await page.locator("#btnToggleManualWorld").click();
  await page.locator("#btnScanPaths").click();
  const sidebar = page.locator(".layout-controls");
  const top = (await sidebar.boundingBox()).y;
  await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
  });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
  await expect(sidebar).toBeInViewport({ ratio: 1 });
  expect(Math.abs((await sidebar.boundingBox()).y - top)).toBeLessThanOrEqual(1);
});
