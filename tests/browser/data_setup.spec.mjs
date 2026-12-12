import { expect, test } from "@playwright/test";
import {
  prepareBannerTextures,
  NORMAL_BASE_URL,
  collectBrowserErrors,
  openAppWithEmptyWorldScan,
  captureBrowserEvidence,
} from "./fixtures/app.mjs";

for (const [width, locale] of [[1440, "de"], [390, "en"]]) {
  test(`item database preview distinguishes active data and expires on scope changes (${width}/${locale})`, async ({ page }) => {
    const errors = collectBrowserErrors(page);
    await page.setViewportSize({ width, height: 900 });
    await page.context().addCookies([{ name: "mcbe_locale", value: locale, url: NORMAL_BASE_URL }]);
    const requests = [];
    const release = "v1.26.70.3";
    const itemDb = {
      status: "ok", verification: { verified: true }, counts: { items: 2197, effects: 38, enchantments: 42 },
      source_version_present: true, source_version: { resource_pack_release: release },
    };
    await page.route("**/api/item-db/status", route => route.fulfill({ json: { success: true, item_db: itemDb } }));
    await page.route("**/api/update_db", route => {
      const request = route.request().postDataJSON();
      requests.push(request);
      const change = { added: 0, removed: 0, changed: 1 };
      return route.fulfill({ json: {
        success: true, resource_pack_release: release, verification_required: false,
        ...(request.dry_run ? { update_review_token: String(requests.length).repeat(64) }
          : { outcome: "updated", update_committed: true, reloaded: true, item_db: itemDb }),
        summary: {
          schema: 1, status: "available", release, previous_release: "v1.26.50.4",
          sections: { items: change, stack_limits: { added: 28, removed: 0, changed: 0 } },
          change_details: { stack_limits: { before_count: 1628, after_count: 1656, added_existing_items: 12 } },
          effective: { sections: requests.length === 1 ? {} : { items: change }, already_active_limits: 28 },
        },
      } });
    });
    await openAppWithEmptyWorldScan(page);
    await page.locator('.app-workflow-nav [data-workflow-view="tools"]').click();
    await page.locator('[data-tab-dash="dashUpdate"]').click();
    const preview = page.locator("#btnUpdateDbDryRun"), apply = page.locator("#btnUpdateDbApply");
    const result = page.locator("#updateDbResult"), hint = page.locator("#updateDbActionHint");
    await preview.click();
    await expect(result).toContainText(locale === "de" ? "Die Werte im Editor bleiben gleich" : "Values in the editor stay the same");
    await expect(result).not.toContainText(/1[.,]628/);
    await page.locator("#updateDbDetails summary").click();
    await expect(page.locator("#updateDbAudit")).toContainText(locale === "de" ? "1.628 → 1.656" : "1,628 → 1,656");
    await page.locator(".update-db-options summary").click();
    for (const scope of ["effects", ""]) {
      await page.locator("#updateOnlySelect").selectOption(scope);
      await expect(page.locator(".update-db-output-wrapper")).toBeHidden();
      await expect(apply).toBeDisabled();
      await expect(hint).toContainText(locale === "de" ? "Bereich geändert" : "Scope changed");
    }
    await page.locator(".update-db-options summary").click();
    await preview.click();
    await expect(result).toContainText(locale === "de" ? "Änderungen im Editor" : "Changes in the editor");
    await expect(result).toContainText(locale === "de" ? "Anzeigenamen" : "Display names");
    await expect(result).toContainText(locale === "de" ? "28 Stapellimits waren" : "28 stack limits were");
    await expect(page.locator("#updateDbDetails")).not.toHaveAttribute("open", "");
    await captureBrowserEvidence(page, `db-effective-preview-${width}-${locale}`, "#dashUpdate");
    await apply.click();
    await page.locator("#confirmOk").click();
    await expect(hint).toContainText(locale === "de" ? "Gespeichert." : "Saved.");
    await expect(apply).toBeDisabled();
    await expect(preview).toBeEnabled();
    expect(requests).toHaveLength(3);
    expect(requests[2]).toMatchObject({ dry_run: false, only: null, expected_update_review_token: "2".repeat(64) });
    await captureBrowserEvidence(page, `db-effective-saved-${width}-${locale}`, "#dashUpdate");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  });

  test(`saved changes awaiting server reload show the restart step (${width}/${locale})`, async ({ page }) => {
    const errors = collectBrowserErrors(page);
    await page.setViewportSize({ width, height: 900 });
    await page.context().addCookies([{ name: "mcbe_locale", value: locale, url: NORMAL_BASE_URL }]);
    const sections = { effects: { added: 0, removed: 0, changed: 1 } };
    const warning = locale === "de" ? "Die Item-Datenbank wurde gespeichert. Bitte den Editor neu starten, um sie zu laden."
      : "The item database was saved. Restart the editor to load it.";
    let saved = false;
    await page.route("**/api/item-db/status", route => route.fulfill({ json: {
      success: true, item_db: { status: "ok", verification: { verified: !saved }, reload_warning: saved ? warning : "",
        counts: { items: 2197, effects: 38, enchantments: 42 },
        source_version_present: true, source_version: { resource_pack_release: saved ? "v1.26.70.3" : "v1.26.50.4" } },
    } }));
    await page.route("**/api/update_db", route => {
      saved = true;
      return route.fulfill({ json: {
        success: true, update_committed: true, reloaded: false, outcome: "updated", verification_required: true,
        reload_warning: warning,
        summary: { status: "available", previous_mixed: true, release: "v1.26.70.3", sections, effective: { sections } },
      } });
    });
    await openAppWithEmptyWorldScan(page);
    await page.locator('.app-workflow-nav [data-workflow-view="tools"]').click();
    await page.locator('[data-tab-dash="dashUpdate"]').click();
    await page.locator("#btnUpdateDbApply").click();
    await page.locator("#confirmOk").click();
    const result = page.locator("#updateDbResult");
    await expect(result).toContainText(locale === "de" ? "Gespeichert, noch nicht aktiv" : "Saved, not yet active");
    await expect(result).toContainText(locale === "de" ? "Änderungen nach dem Neustart" : "Changes after restart");
    await expect(result).toContainText(locale === "de" ? "Bitte den Editor neu starten." : "Please restart the editor.");
    await expect(result).not.toContainText(/Änderungen im Editor|Changes in the editor|übernommen|Update completed/);
    await expect(page.locator("#itemDbStatusPanel")).toContainText(warning);
    await expect(page.locator("#itemDbStatusPanel")).not.toContainText(/Aktualisierung fehlgeschlagen|update failed/i);
    await expect(page.locator("#updateDbActionHint")).toContainText(locale === "de" ? "erneutes Anwenden" : "no need to apply");
    await expect(page.locator("#btnUpdateDbApply")).toBeDisabled();
    await expect(page.locator("#btnUpdateDbDryRun")).toBeEnabled();
    await page.locator("#updateDbDetails summary").click();
    await expect(page.locator("#updateDbAudit")).toContainText(locale === "de" ? "Verschiedene Quellenstände" : "Mixed source versions");
    await captureBrowserEvidence(page, `db-restart-${width}-${locale}`, "#dashUpdate");
    expect(errors).toEqual([]);
  });

  test(`a locked catalog section takes priority over a valid file receipt (${width}/${locale})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.context().addCookies([{ name: "mcbe_locale", value: locale, url: NORMAL_BASE_URL }]);
    await page.route("**/api/item-db/status", route => route.fulfill({ json: { success: true, item_db: {
      status: "conflict", verification: { verified: true }, message: "Synthetic catalog conflict",
    } } }));
    await page.route("**/api/icons/status*", route => route.fulfill({ json: {
      success: true, count: 1, icons: {}, warnings: [], sources: [],
    } }));
    await openAppWithEmptyWorldScan(page);
    await page.locator("#btnSetupTodoBanner").click();
    const row = page.locator('[data-first-run-todo="item_db"]');
    await expect(row.locator('[data-role="mark"]')).toHaveText("!");
    await expect(row.locator('[data-role="state"]')).toContainText(locale === "de" ? "Katalogbereich gesperrt" : "Catalog section locked");
    await expect(row.locator('[data-role="run"]')).toBeFocused();
    await row.locator("summary").click();
    await expect(row.locator('[data-role="details-content"]')).toContainText("Synthetic catalog conflict");
    await captureBrowserEvidence(page, `db-setup-conflict-${width}-${locale}`, ".first-run-box");
  });

  test(`legacy item icons keep banner setup pending until all faces are available (${width}/${locale})`, async ({ page }) => {
    const errors = collectBrowserErrors(page);
    await page.setViewportSize({ width, height: 900 });
    await page.context().addCookies([{ name: "mcbe_locale", value: locale, url: NORMAL_BASE_URL }]);
    await page.route("**/api/item-db/status", route => route.fulfill({ json: {
      success: true, item_db: { status: "ok", verification: { verified: true }, counts: { items: 1 } },
    } }));
    let current = { success: true, icons: {}, banner_patterns: {}, missing_banner_patterns: ["base", "illager"], count: 1, sources: [], warnings: [] };
    await page.route("**/api/icons/status*", route => route.fulfill({ json: current }));
    await openAppWithEmptyWorldScan(page);
    const { response } = await prepareBannerTextures(page, { synthetic: true, publish: false });
    const complete = { ...response, count: 1, missing_banner_patterns: [] };
    const partial = { ...complete, banner_patterns: { ...complete.banner_patterns }, missing_banner_patterns: ["illager"] };
    delete partial.banner_patterns.illager;
    let attempts = 0;
    await page.route("**/api/icons/vanilla/update", route => {
      attempts++;
      if (attempts === 1) return route.fulfill({ json: { success: false, error: "Synthetic interrupted update" } });
      current = attempts === 2 ? partial : complete;
      return route.fulfill({ json: current });
    });

    const hint = locale === "de" ? /Bannermuster fehlen/ : /missing banner patterns/;
    const banner = page.locator("#setupTodoBanner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(hint);
    await expect(banner).not.toContainText(/Slots zeigen Ersatzsymbole|Slots show placeholders/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await captureBrowserEvidence(page, `banner-upgrade-notice-${width}-${locale}`, "#setupTodoBanner");
    await page.locator("#btnSetupTodoBanner").click();
    const row = page.locator('[data-first-run-todo="icons"]');
    const run = row.locator('[data-role="run"]');
    await expect(row).toContainText(hint);
    await expect(run).toBeFocused();
    await run.click();
    await expect(row).toContainText("Synthetic interrupted update");
    await expect(run).toBeEnabled();
    await run.click();
    await expect(row.locator('[data-role="mark"]')).toHaveText("!");
    await expect(row.locator('[data-role="state"]')).toHaveText(locale === 'de' ? 'Prüfung unvollständig. Details prüfen.' : 'Verification incomplete. Check the details.');
    await expect(row.locator('[data-role="details-content"]')).toBeHidden();
    await expect(row.locator('[data-role="details-content"]')).toContainText(/weiterhin Bannermuster|banner patterns are still missing/);
    await expect(page.locator(".toast-warning")).toContainText(locale === 'de' ? 'Icon-Prüfung unvollständig. Details prüfen.' : 'Icon check incomplete. See the details.');
    await page.locator("#btnFirstRunSetupClose").click();
    await expect(banner).toContainText(hint);
    await page.locator("#btnSetupTodoBanner").click();
    await run.click();
    await expect(row.locator('[data-role="mark"]')).toHaveText("✓");
    await expect(run).toBeHidden();
    await expect(page.locator(".toast-success")).toContainText(/Vanilla-Icons aktualisiert|Vanilla icons updated/);
    await page.locator("#btnFirstRunSetupClose").click();
    await expect(banner).toBeHidden();
    expect(attempts).toBe(3);
    expect(errors).toEqual([]);
  });
}

test("fresh browser storage does not turn unavailable data statuses into setup work", async ({ page }) => {
  await page.route("**/api/item-db/status", route => route.fulfill({
    status: 503,
    contentType: "application/json",
    body: JSON.stringify({ success: false, error: "Item-DB status unavailable" }),
  }));
  await page.route("**/api/icons/status*", route => route.fulfill({
    status: 503,
    contentType: "application/json",
    body: JSON.stringify({ success: false, error: "Icon status unavailable" }),
  }));
  await page.route("**/api/scan_worlds", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ success: true, worlds: [] }),
  }));

  await page.goto(NORMAL_BASE_URL + "/");

  await expect(page.locator("#assetDataStatusPanel")).toContainText(/Status nicht verfügbar|status unavailable/);
  await expect(page.locator("#firstRunSetupOverlay")).toBeHidden();
  await expect(page.locator("#setupTodoBanner")).toBeHidden();
  expect(await page.evaluate(() => window.localStorage.getItem("mcbe-inventory-editor:workspace"))).toBeNull();
});

test("regular tools update refreshes the dismissed setup banner and resolves releases automatically", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  // This flow exercises asset updates; server polling is covered separately
  // and must not consume the shared read budget of the smoke-test process.
  await page.route("**/api/server_status", route => route.fulfill({ json: {
    success: true, status: "offline", write_gate: { allowed: true, read_allowed: true },
  } }));
  // Opening Tools also refreshes the diagnostic panel, which is outside this
  // asset-update flow and must not depend on earlier tests' shared read budget.
  await page.route("**/api/diagnostics/status", route => route.fulfill({ json: {
    success: true, mode: "local", data_root: { writable: true },
    write_gate: { allowed: true, read_allowed: true },
  } }));
  let updateRequest = null;
  await page.route("**/api/item-db/status", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      item_db: {
        status: "ok",
        verification: { verified: false, reason: "missing" },
        source_version_present: true,
        source_version: {},
        counts: { items: 2048, effects: 37, enchantments: 42 },
      },
    }),
  }));
  await page.route("**/api/icons/status*", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      success: true,
      icons: { "minecraft:apple": "/api/icons/minecraft:apple" },
      display_icons: {},
      count: 1,
      sources: [{ enabled: true, exists: true }],
      warnings: [],
    }),
  }));
  await page.route("**/api/update_db", route => {
    updateRequest = route.request().postDataJSON();
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        returncode: 0,
        output: "Alles aktuell, keine Änderungen.",
        update_committed: true,
        reloaded: true,
        item_db: {
          status: "ok",
          verification: { verified: true, reason: "verified" },
          source_version_present: true,
          source_version: {},
          counts: { items: 2048, effects: 37, enchantments: 42 },
        },
      }),
    });
  });
  await page.route("**/api/scan_worlds", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ success: true, worlds: [] }),
  }));

  await page.goto(NORMAL_BASE_URL + "/");

  const banner = page.locator("#setupTodoBanner");
  await expect(page.locator("#firstRunSetupOverlay")).toBeHidden();
  await expect(banner).toBeVisible();
  await expect(banner.locator("[data-role='detail']")).toContainText(/Item-Datenbank|Item database/);
  await expect(banner.locator("[data-role='detail']")).not.toContainText(/Item-Icons|Item icons/);

  await page.locator('.app-section-nav button[data-workflow-view="tools"]').click();
  await page.locator('.tab-btn-dash[data-tab-dash="dashUpdate"]').click();
  await expect(page.locator("#updateDbUseCache")).toHaveCount(0);
  await expect(page.locator("#btnUpdateDbApply")).toBeEnabled();

  await page.locator("#btnUpdateDbApply").click();
  await expect(page.locator("#confirmOverlay")).toBeVisible();
  const updateResponse = page.waitForResponse(response => response.url().endsWith("/api/update_db"));
  await page.locator("#confirmOk").click();
  await updateResponse;
  await expect(page.locator("#itemDbStatusPanel")).toContainText(/geprüft|verified/);
  expect(Object.hasOwn(updateRequest || {}, "use_cache")).toBe(false);

  await page.locator('.tab-btn-dash[data-tab-dash="dashIcons"]').click();
  await expect(page.locator("#updateIconsUseCache")).toHaveCount(0);
  await expect(page.locator("#dashIcons")).toContainText(/Gültige Bilder bleiben erhalten|Valid images are kept/);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.app-section-nav button[data-workflow-view="tools"]').click();
  await page.locator('.tab-btn-dash[data-tab-dash="dashIcons"]').click();
  await expect(page.locator("#dashIcons")).toContainText(/Gültige Bilder bleiben erhalten|Valid images are kept/);

  await page.locator('.layout-context-chip[data-workflow-view="world"]').click();
  await expect(banner).toBeHidden();
  expect(browserErrors, `unexpected browser errors: ${JSON.stringify(browserErrors)}`).toEqual([]);
});

test("the wizard checks all sources afresh after a partially blocked tools preview", async ({ page }) => {
  const errors = collectBrowserErrors(page);
  const requests = [];
  const itemDb = () => ({ status: "ok", verification: { verified: requests.length === 2 } });
  await page.route("**/api/item-db/status", route => route.fulfill({ json: { success: true, item_db: itemDb() } }));
  await page.route("**/api/update_db", route => {
    const request = route.request().postDataJSON();
    requests.push(request);
    return route.fulfill({ json: request.dry_run ? {
      success: false, returncode: 1, resource_pack_release: "v-partial", update_review_token: "a".repeat(64),
      summary: { status: "incomplete", blocked: [{ section: "ITEMS", reason: "Synthetic source error" }] },
    } : {
      success: true, outcome: "current", reloaded: true, update_committed: true, item_db: itemDb(),
      summary: { status: "current" }, verification_required: false,
    } });
  });
  await openAppWithEmptyWorldScan(page);
  await page.locator('.app-workflow-nav [data-workflow-view="tools"]').click();
  await page.locator('[data-tab-dash="dashUpdate"]').click();
  await page.locator("#btnUpdateDbDryRun").click();
  await expect(page.locator("#updateDbActionHint")).toContainText(/geprüften Änderungen|reviewed changes/i);
  await page.locator('.layout-context-chip[data-workflow-view="world"]').click();
  await page.locator("#btnSetupTodoBanner").click();
  const row = page.locator('[data-first-run-todo="item_db"]');
  await row.locator('[data-role="run"]').click();
  await expect(row).toHaveClass(/is-done/);
  expect(requests).toHaveLength(2);
  expect(requests[1]).toMatchObject({ dry_run: false, only: null, force: true });
  expect(requests[1]).not.toHaveProperty("expected_update_review_token");
  await expect(page.locator("#btnUpdateDbApply")).toBeDisabled();
  expect(errors).toEqual([]);
});

test("first-run setup overlay guides through item DB and icons, then hands over to the banner", async ({ page }) => {
  // Force the fresh-install state: bundled item snapshot, no icons yet.
  let itemDbVerified = false;
  let requestedUpdateScope = undefined;
  await page.route("**/api/item-db/status", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      item_db: {
        status: "ok",
        matches_bundled_snapshot: true,
        verification: { verified: itemDbVerified, reason: itemDbVerified ? "verified" : "missing" },
        source_version_present: true,
        source_version: {},
        counts: { items: 2048, effects: 37, enchantments: 42 },
      },
    }),
  }));
  await page.route("**/api/icons/status*", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ success: true, icons: {}, display_icons: {}, count: 0, sources: [], warnings: [] }),
  }));
  await page.route("**/api/update_db", route => {
    itemDbVerified = true;
    requestedUpdateScope = route.request().postDataJSON().only;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        returncode: 0,
        output: "Alles aktuell, keine Änderungen.",
        summary: { status: "current" },
        verification_required: false,
        update_committed: true,
        reloaded: true,
        item_db: {
          status: "ok",
          matches_bundled_snapshot: true,
          verification: { verified: true, reason: "verified" },
          source_version_present: true,
          source_version: {},
          counts: { items: 2048, effects: 37, enchantments: 42 },
        },
      }),
    });
  });
  await page.route("**/api/scan_worlds", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ success: true, worlds: [] }),
  }));

  await page.goto(NORMAL_BASE_URL + "/");

  const overlay = page.locator("#firstRunSetupOverlay");
  await expect(overlay).toBeHidden();
  await expect(page.locator("#setupTodoBanner strong")).toHaveText(/^(Item-Daten und Icons|Item data and icons)$/);
  await page.locator('.app-workflow-nav [data-workflow-view="tools"]').click();
  await page.locator('[data-tab-dash="dashUpdate"]').click();
  await page.locator(".update-db-options summary").click();
  await page.locator("#updateOnlySelect").selectOption("items");
  await page.locator('.layout-context-chip[data-workflow-view="world"]').click();
  await page.getByRole("button", { name: /^(Assistent öffnen|Open wizard)$/ }).click();
  await expect(overlay).toBeVisible();
  await expect(overlay.locator("#firstRunSetupTitle")).toHaveText(/^(Assistent für Item-Daten und Icons|Item data and icons wizard)$/);
  await expect(overlay.locator("[data-first-run-todo='item_db'] [data-role='mark']")).toHaveText("○");
  await expect(overlay.locator("[data-first-run-todo='icons'] [data-role='mark']")).toHaveText("○");

  const banner = page.locator("#setupTodoBanner");
  await expect(banner).toBeHidden();

  // The setup action must remain a full verification run even if the tools
  // workspace currently points at a partial update scope.
  await overlay.locator("[data-first-run-todo='item_db'] [data-role='run']").click();
  await expect(overlay.locator("[data-first-run-todo='item_db'] [data-role='mark']")).toHaveText("✓");
  await expect(overlay.locator("[data-first-run-todo='item_db'] [data-role='state']")).toHaveText(/^(Erledigt|Done)\.$/);
  expect(requestedUpdateScope).toBeNull();
  await expect(page.locator("#updateOnlySelect")).toHaveValue("");
  await expect(page.locator("#updateScopeSummary")).toHaveText(/^(Alles|Everything)$/);
  await expect(page.locator("#btnUpdateDbApply")).toBeDisabled();
  expect(await page.evaluate(() => JSON.parse(
    window.localStorage.getItem("mcbe-inventory-editor:workspace") || "{}",
  ).first_run_item_db_verified)).toBeUndefined();

  await page.locator("#btnFirstRunSetupClose").click();
  await expect(overlay).toBeHidden();

  // Dismissing must not lose the todos: the banner is the documented way back.
  await expect(banner).toBeVisible();
  await expect(banner.locator("[data-role='detail']")).toContainText(/Item-Icons|Item icons/);
  await expect(banner.locator("[data-role='detail']")).not.toContainText(/Item-Datenbank|Item database/);
  await page.locator("#btnSetupTodoBanner").click();
  await expect(overlay).toBeVisible();
  await expect(banner).toBeHidden();
  await expect(overlay.locator("[data-first-run-todo='icons'] [data-role='run']")).toBeFocused();

  // Modal keyboard behavior must return to the banner without leaving focus
  // behind the overlay.
  await page.keyboard.press("Escape");
  await expect(overlay).toBeHidden();
  await expect(banner).toBeVisible();
  await expect(page.locator("#btnSetupTodoBanner")).toBeFocused();
});
