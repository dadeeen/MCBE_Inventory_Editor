import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { captureBrowserEvidence, collectBrowserErrors, expectTerrainToFillFrame, openAppWithSmokeWorldScan, NORMAL_BASE_URL, VIEWER_BASE_URL } from "./fixtures/app.mjs";

for (const [width, locale] of [[1440, "de"], [390, "en"], [320, "de"]]) {
    test(`career XP preview follows the selected tier and profession at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        const dictionary = JSON.parse(await fs.readFile(path.resolve("static/i18n/en.json"), "utf8"));
        const t = key => locale === "en" ? dictionary[key] || key : key;
        const resident = { ...manyVillagers(1, locale)[0], trade_tier: 2, trade_tier_label: t("Geselle"), trade_experience: 130,
            career: { editable: true, profession: "librarian", trade_tier: 2, trade_experience: 130,
                profession_editable: true, tier_editable: true, can_set_tier_on_profession_change: true,
                professions: [{ id: "librarian", label: t("Bibliothekar") }, { id: "farmer", label: t("Farmer") }, { id: "unemployed", label: t("Arbeitslos") }],
                tiers: ["Neuling", "Lehrling", "Geselle", "Experte", "Meister"].map((label, value) => ({
                    value, label: t(label), minimum_experience: [0, 10, 70, 150, 250][value], target_experience: [1, 10, 130, 150, 250][value],
                })) } };
        await openVillagerFixture(page, { rows: [resident], locale });
        if (width === 320) await page.addStyleTag({ content: ":root { font-size: 20px; }" });
        await page.locator("#villagerRows .villager-name").click();
        await page.locator("#villagerCareerDetails > summary").click();
        const value = page.locator("#villagerCareerValue"), next = page.locator("#villagerCareerNext");
        const tier = page.locator("#villagerCareerTier"), profession = page.locator("#villagerCareerProfession");
        const progress = page.locator("#villagerCareerProgress");
        await expect(value).toHaveText("130 XP");
        await tier.selectOption("3");
        await expect(value).toHaveText("130 → 150 XP");
        await expect(next).toHaveText(locale === "de" ? "Meister ab 250 XP" : "Master at 250 XP");
        await expect(progress).toHaveJSProperty("value", 150);
        await expect(progress).toHaveJSProperty("max", 250);
        await captureBrowserEvidence(page, "career-xp-" + width, "#villagerCareerDetails");
        const label = await page.locator("#villagerCareerExperience label").boundingBox();
        const xp = await value.boundingBox();
        expect(xp.y >= label.y + label.height || xp.x >= label.x + label.width + 8).toBe(true);
        expect(xp.x + xp.width).toBeLessThanOrEqual(width);
        if (width === 320) expect((await tier.boundingBox()).y).toBeGreaterThan((await profession.boundingBox()).y);
        await tier.selectOption("4");
        await expect(next).toHaveText(t("Höchste Stufe"));
        await expect(progress).toHaveJSProperty("position", 1);
        await tier.selectOption("0");
        await expect(value).toHaveText("130 → 1 XP");
        await profession.selectOption("farmer");
        await expect(value).toHaveText("130 → 0 XP");
        await tier.selectOption("2");
        await expect(value).toHaveText("130 → 70 XP");
        await profession.selectOption("unemployed");
        await expect(value).toHaveText("130 → 0 XP");
        await expect(progress).toBeHidden();
        await profession.selectOption("librarian");
        await expect(value).toHaveText("130 XP");
    });
}

test("career XP shows only saved values for worlds with unverified trading rules", async ({ page }) => {
    const resident = { ...manyVillagers(1)[0], trade_tier: 2, trade_tier_label: "Geselle", trade_experience: 130,
        career: { editable: false, reason: "Behavior-Pack", profession: "librarian", trade_tier: 2, trade_experience: 130,
            profession_editable: false, tier_editable: false, professions: [{ id: "librarian", label: "Bibliothekar" }],
            tiers: [{ value: 2, label: "Geselle", minimum_experience: 70, target_experience: 130 },
                { value: 3, label: "Experte", minimum_experience: 150, target_experience: 150 }] } };
    await openVillagerFixture(page, { rows: [resident] });
    await page.locator("#villagerRows .villager-name").click();
    await page.locator("#villagerCareerDetails > summary").click();
    await expect(page.locator("#villagerCareerTier")).toBeDisabled();
    await expect(page.locator("#villagerCareerValue")).toHaveText("130 XP");
    await expect(page.locator("#villagerCareerProgress")).toBeHidden();
    await expect(page.locator("#villagerCareerNext")).toBeHidden();
});

function manyVillagers(count, locale = "de") {
    return Array.from({ length: count }, (_, index) => ({
        id: `actor:resident-${index + 1}`, unique_id: String(-9007199254740993n - BigInt(index)),
        revision: (index + 1).toString(16).padStart(64, "0"), identifier: "minecraft:villager_v2",
        name: `${locale === "en" ? "Villager" : "Bewohner"} ${String(index + 1).padStart(3, "0")}`,
        profession: index % 2 ? { id: "farmer", label: locale === "en" ? "Farmer" : "Farmer" }
            : { id: "librarian", label: locale === "en" ? "Librarian" : "Bibliothekar" },
        trade_tier: index % 5, trade_tier_label: (locale === "en" ? ["Novice", "Apprentice", "Journeyman", "Expert", "Master"] : ["Neuling", "Lehrling", "Geselle", "Experte", "Meister"])[index % 5],
        trade_experience: index * 2, health: { current: index % 3 ? 20 : 12, max: 20, editable: true, max_editable: true },
        position: { x: index * 4, y: 64, z: -index * 2 }, dimension: index % 10 ? 0 : 1,
        editable: true, storage: "actor", is_baby: false, issues: [], trade_count: 1, equipment_count: 0,
    }));
}

function villagerInventoryFixture({ editable = true, protectedSlot = false, locale = "de" } = {}) {
    return { capacity: 8, present: true, editable,
        slots: Array.from({ length: 8 }, (_, slot) => ({ slot, editable: editable && !(protectedSlot && slot === 7),
            item: slot === 0 ? { name: "minecraft:bread", count: 3 } : slot === 1 ? { name: "minecraft:carrot", count: 5 }
                : protectedSlot && slot === 7 ? { name: "minecraft:diamond", count: 1 } : null,
            reason: protectedSlot && slot === 7 ? "Geschützter Inhalt bleibt unverändert." : editable ? "" : "Älteres Format: nur lesen.",
        })),
        allowed_items: [
            { name: "minecraft:bread", label: locale === "en" ? "Bread" : "Brot", max_count: 64 },
            { name: "minecraft:carrot", label: locale === "en" ? "Carrot" : "Karotte", max_count: 64 },
            { name: "minecraft:wheat_seeds", label: locale === "en" ? "Wheat Seeds" : "Weizensamen", max_count: 64 },
        ],
    };
}

function villagerEquipmentFixture({ occupied = false, unknownExtra = false } = {}) {
    const slots = [
        ...Array.from({ length: 4 }, (_, index) => ({ container: "Armor", index })),
        { container: "Mainhand", index: 0 }, { container: "Offhand", index: 0 },
        { container: "Armor", index: 4 },
        ...(unknownExtra ? [{ container: "Armor", index: 5 }] : []),
    ].map(({ container, index }) => ({ container, index, slot: `${container}[${index}]`,
        state: occupied && container === "Mainhand" ? "occupied" : unknownExtra && container === "Armor" && index === 5 ? "unknown" : "empty",
        item: occupied && container === "Mainhand" ? { name: "minecraft:bread", count: 1, damage: 0 }
            : unknownExtra && container === "Armor" && index === 5 ? null : { name: "", count: 0, damage: 0 },
    }));
    return { slots, total: slots.length, occupied_count: occupied ? 1 : 0, unknown_count: unknownExtra ? 1 : 0, unknown_containers: [], truncated: false,
        containers: ["Armor", "Mainhand", "Offhand"].map(container => ({ container, present: true,
            total: slots.filter(slot => slot.container === container).length,
            occupied_count: slots.filter(slot => slot.container === container && slot.state === "occupied").length,
            unknown_count: slots.filter(slot => slot.container === container && slot.state === "unknown").length,
            truncated: false,
        })),
    };
}

function orphanVillagerFixture(index) {
    const original = manyVillagers(index + 1)[index];
    const reason = "Der Actor-Datensatz ist keinem lesbaren Chunk-Index zugeordnet.";
    return { ...original, id: `actor:orphan-${index + 1}`, name: `Ohne Chunk ${index + 1}`, dimension: null,
        editable: false, inventory_editable: false,
        health: { ...original.health, editable: false, max_editable: false, reason },
        inventory: { ...villagerInventoryFixture({ editable: false }), reason },
        issues: [{ code: "orphan_actor", message: reason }],
    };
}

async function openVillagerFixture(page, { readOnly = false, rows: suppliedRows, locale = "de", preferences: suppliedPreferences, withPlayer = false, withSecondPlayer = false, playerAlias = "", mapPlayers: suppliedMapPlayers = [], equipment: suppliedEquipment, diagnostics = [], diagnosticSummary = {}, startInList = true } = {}) {
    const rows = structuredClone(suppliedRows || [
        { id: "actor:a", unique_id: "-9007199254740993", revision: "a".repeat(64), identifier: "minecraft:villager_v2", name: "Bücherwart",
            profession: { id: "librarian", label: "Bibliothekar" }, trade_tier: 4, trade_tier_label: "Meister", trade_experience: 250,
            health: { current: 12, max: 20, editable: true, max_editable: true }, position: { x: 10, y: 64, z: -10 }, dimension: 0,
            editable: true, storage: "actor", is_baby: false, issues: [], trade_count: 1, equipment_count: 0 },
        { id: "actor:b", unique_id: "-9007199254740994", revision: "b".repeat(64), identifier: "minecraft:villager_v2", name: "Rüdiger",
            profession: { id: "farmer", label: "Farmer" }, trade_tier: 2, trade_tier_label: "Geselle", trade_experience: 80,
            health: { current: 20, max: 20, editable: true, max_editable: true }, position: { x: 50, y: 64, z: 50 }, dimension: 0,
            editable: true, storage: "actor", is_baby: false, issues: [], trade_count: 0, equipment_count: 0 },
        { id: "legacy:c", unique_id: "-9007199254740995", revision: "c".repeat(64), identifier: "minecraft:villager", name: "Altbestand",
            profession: { id: "nitwit", label: "Nichtsnutz" }, trade_tier: null, trade_tier_label: "—",
            health: { current: 10, max: 20, editable: false, max_editable: false, reason: "Älteres Format: nur lesen." }, position: { x: 10, y: 64, z: -10 }, dimension: 1,
            editable: false, storage: "legacy", is_baby: false, issues: [], trade_count: 0, equipment_count: 0 },
    ]);
    for (const row of rows) row.name_editable ??= row.storage !== "legacy" && row.editable;
    const inventories = new Map(rows.map(row => [row.id, structuredClone(row.inventory || villagerInventoryFixture({ editable: row.editable, locale }))]));
    const equipment = new Map(rows.map(row => [row.id, structuredClone(row.equipment || suppliedEquipment || { slots: [], total: 0, occupied_count: 0, unknown_count: 0, truncated: false })]));
    const writes = [], previews = [], preferencesWrites = [], scans = [], details = [], playerWrites = [];
    const baseURL = readOnly ? VIEWER_BASE_URL : NORMAL_BASE_URL;
    await page.context().addCookies([{ name: "mcbe_locale", value: locale, url: baseURL }]);
    let preferences = { revision: "prefs-1", aliases: {}, regions: [], ...suppliedPreferences };
    let worldRevision = "world-1";
    let lastPreview = null;
    const signedPreviews = new Map();
    const guard = { server_guard_epoch: 1, server_guard_token: "villager-guard" };
    await page.route("**/api/server_status", route => route.fulfill({ json: { success: true,
        server_status: { status: "offline" }, write_gate: { allowed: !readOnly, read_allowed: true,
            ...(readOnly ? { reason: "Read-Only-Modus", read_only: true } : {}), server_status: { status: "offline" }, ...guard }, ...guard,
    } }));
    for (const [url, json] of Object.entries({
        "**/api/item-db/status": { success: true, item_db: { status: "ready", counts: {} } },
        "**/api/icons/status*": { success: true, icons: {}, count: 0, sources: [], warnings: [] },
        "**/api/icons/scan": { success: true, icons: {}, count: 0 },
        "**/api/heartbeat": { success: true },
        "**/api/backups": { success: true, backups: [] },
    })) await page.route(url, route => route.fulfill({ json }));
    // Most scenarios also cover worlds without any player record.
    const player = { player_key: "villager-test-player", label: "Testspieler", editable: true, exportable: true,
        has_inventory_tag: true, has_ender_chest_tag: true, position: { x: 0, y: 64, z: 0 }, dimension: 0 };
    const players = withPlayer ? [player] : [];
    if (withSecondPlayer) players.push({ ...player, player_key: "second", label: "Zweiter Spieler" });
    const mapPlayers = structuredClone([...players, ...suppliedMapPlayers]);
    if (playerAlias) Object.assign(player, { alias: playerAlias, short_id: "…000001" });
    await page.route("**/api/players", route => route.fulfill({ json: { success: true, world_name: "Villager Test World", players, ...guard } }));
    if (withPlayer) await page.route("**/api/player/load", route => route.fulfill({ json: {
        success: true, player: players.find(row => row.player_key === route.request().postDataJSON().player_key),
        player_revision: "player-1", world_fingerprint: worldRevision, ...guard,
        inventory: { 0: { slot: 0, name: "minecraft:stone", count: 2, damage: 0 } }, ender_chest: {}, has_ender_chest: true,
        stats: { pos: [0, 64, 0], dimension_id: 0, health: 20, xp_level: 0, xp_progress: 0, food_level: 20, food_saturation: 5, gamemode: 0 },
        protected_nbt: { has_inventory_tag: true, has_ender_chest_tag: true },
        hidden_unknown_slots: { inventory: 0, ender_chest: 0 },
        items_db: { "minecraft:stone": ["Stein", "Stone"] }, ench_db: {},
        stack_limits: { __default__: 64, "minecraft:stone": 64 }, max_damage: { __default__: 0 },
    } }));
    if (withPlayer) await page.route("**/api/player/save", route => {
        const request = route.request().postDataJSON();
        playerWrites.push(request);
        worldRevision = "world-after-player-save";
        return route.fulfill({ json: { success: true, write_committed: true, player_revision: "player-2",
            saved_items: { inventory: request.inventory, ender_chest: request.ender_chest || {} } } });
    });
    await page.route("**/api/world/presence", route => route.fulfill({ json: { success: true, other_sessions: [], world_fingerprint: worldRevision } }));
    await page.context().route("**/api/map/terrain", route => route.fulfill({ json: {
        success: true, world_revision: route.request().postDataJSON().world_revision, image: null,
    } }));
    await page.route("**/api/villagers/scan", route => {
        scans.push(route.request().postDataJSON());
        return route.fulfill({ json: { success: true, villagers: rows,
            world_revision: worldRevision, preferences, diagnostics, summary: { total: rows.length, ...diagnosticSummary }, ...guard,
        } });
    });
    await page.route("**/api/villagers/map_players", route => route.fulfill({ json: {
        success: true, map_players: mapPlayers, world_revision: worldRevision,
    } }));
    await page.route("**/api/villagers/detail", route => {
        const request = route.request().postDataJSON();
        details.push(request);
        const row = rows.find(row => row.id === request.id);
        return route.fulfill({ json: { success: true, villager: { ...row,
            inventory: inventories.get(row.id),
            trades: row.trades || { total: 1, offers: [{ buy_a: { name: "minecraft:emerald", count: 12 }, sell: { name: "minecraft:book", count: 1 }, uses: 0, max_uses: 12 }] },
            equipment: equipment.get(row.id),
            nbt: { type: "CompoundTag", value: { UniqueID: { type: "LongTag", value: row.unique_id },
                CustomName: { type: "StringTag", value: "<img src=x onerror=alert(1)>" } } },
        } } });
    });
    await page.route("**/api/villagers/preview", route => {
        const request = route.request().postDataJSON();
        previews.push(request);
        const previewRows = request.selection.map(selected => {
            const row = rows.find(row => row.id === selected.id);
            if (Object.hasOwn(request.changes, "name")) {
                return { id: row.id, name: row.name, kind: "name", before: { name: row.name }, after: { name: request.changes.name },
                    status: !row.name_editable ? "skipped" : row.name === request.changes.name ? "unchanged" : "changed" };
            }
            if (request.changes.inventory) {
                const inventory = inventories.get(row.id);
                const before = { slots: request.changes.inventory.map(change => ({ slot: change.slot, item: inventory.slots.find(slot => slot.slot === change.slot).item })) };
                const after = { slots: request.changes.inventory };
                return { id: row.id, name: row.name, kind: "inventory", before, after,
                    status: !inventory.editable ? "skipped" : JSON.stringify(before) === JSON.stringify(after) ? "unchanged" : "changed" };
            }
            const max = request.changes.max_health ?? row.health.max;
            const after = row.editable ? { current: request.changes.heal ? max : request.changes.current_health ?? Math.min(row.health.current, max), max } : row.health;
            return { id: row.id, name: row.name, status: !row.editable ? "skipped" : after.current === row.health.current && after.max === row.health.max ? "unchanged" : "changed", before: row.health,
                after,
                reason: row.editable ? "" : "Älteres Format: nur lesen." };
        });
        lastPreview = { success: true, rows: previewRows, preview_token: previewRows.some(row => row.status === "changed") ? `signed-preview-${previews.length}` : null,
            change_count: previewRows.filter(row => row.status === "changed").length,
            skipped_count: previewRows.filter(row => row.status === "skipped").length, unchanged_count: previewRows.filter(row => row.status === "unchanged").length };
        signedPreviews.set(lastPreview.preview_token, request);
        return route.fulfill({ json: lastPreview });
    });
    await page.route("**/api/workspace/save", route => {
        const payload = route.request().postDataJSON();
        writes.push(payload);
        if (payload.inventory) playerWrites.push(payload);
        for (const token of payload.villager_previews) {
        const request = signedPreviews.get(token);
        for (const selected of request.selection) {
            const row = rows.find(row => row.id === selected.id);
            if (!row.editable) continue;
            if (request.changes.inventory) {
                const inventory = inventories.get(row.id);
                for (const change of request.changes.inventory) {
                    const slot = inventory.slots.find(slot => slot.slot === change.slot);
                    if (inventory.editable && slot.editable) slot.item = structuredClone(change.item);
                }
            } else if (Object.hasOwn(request.changes, "name")) {
                if (row.name_editable) row.name = request.changes.name;
            } else {
                row.health.max = request.changes.max_health ?? row.health.max;
                row.health.current = request.changes.heal ? row.health.max : request.changes.current_health ?? Math.min(row.health.current, row.health.max);
            }
            row.revision = "d".repeat(64);
        }
        }
        worldRevision = "world-2";
        return route.fulfill({ json: { success: true, write_committed: true, changed_count: lastPreview.change_count, backup_file: "world-before-villagers.zip", validation: { ok: true }, player_revision: "player-2", saved_items: { inventory: payload.inventory || {}, ender_chest: {} } } });
    });
    await page.route("**/api/villagers/preferences", route => {
        const request = route.request().postDataJSON();
        preferencesWrites.push(request);
        preferences = { aliases: request.aliases, regions: request.regions, revision: `prefs-${preferencesWrites.length + 1}` };
        return route.fulfill({ json: { success: true, preferences } });
    });
    await openAppWithSmokeWorldScan(page, baseURL);
    if (startInList) await page.evaluate(() => localStorage.setItem("mcbe-inventory-editor:villagerView", "list"));
    await page.locator(".world-card").click();
    await page.locator("#btnLoad").click();
    if (withSecondPlayer) await page.locator('.player-row[data-player-key="villager-test-player"]').click();
    await expect(page.locator("#loadingOverlay")).toBeHidden();
    await page.locator('.app-workflow-nav [data-workflow-view="villagers"]').click();
    await expect(page.locator("#villagerResults")).toBeVisible();
    await expect(page.locator("#villagerRows .villager-name")).toHaveCount(Math.min(rows.length, 50));
    return { rows, writes, previews, preferencesWrites, scans, details, playerWrites, mapPlayers, inventories, equipment };
}

test("the first villager map follows the available residents when the Overworld is empty", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openVillagerFixture(page, { rows: manyVillagers(1), startInList: false });
    await expect(page.locator("#villagerMapDimension")).toHaveValue("1");
    await expect(page.locator("#villagerMap .villager-map-point")).toBeVisible();
    await expect(page.locator("#villagerMapTerrain")).toBeDisabled();
});

for (const width of [390, 1100, 1101, 1440]) {
    test("map views start on desktop only and remember independent choices at " + width, async ({ page }) => {
        await page.setViewportSize({ width, height: 950 });
        const desktop = width >= 1101;
        const terrain = [];
        await page.route("**/api/map/terrain", route => {
            terrain.push(route.request().postDataJSON());
            return route.fallback();
        });
        await page.route("**/api/storage/scan", route => route.fulfill({ json: {
            success: true, world_revision: "world-1", containers: [
                { id: "home", kind: "chest", position: { x: 1, y: 64, z: 2 }, dimension: 0, items: [] },
            ],
        } }));
        const saved = () => page.evaluate(() => ["villagerView", "storageView"].map(key =>
            localStorage.getItem("mcbe-inventory-editor:" + key)));
        const storage = page.locator('.app-workflow-nav [data-workflow-view="storage"]');
        const villagers = page.locator("#villagerMapToggle");
        await openVillagerFixture(page, { startInList: false });
        await expect(villagers).toHaveAttribute("aria-expanded", String(desktop));
        if (desktop) await expect(page.locator("#villagerMap .terrain-status")).toBeVisible();
        else expect(terrain).toHaveLength(0);
        expect(await saved()).toEqual([null, null]);
        await villagers.click();
        await storage.click();
        await expect(page.locator("#storageMapButton")).toHaveAttribute("aria-pressed", String(desktop));
        await expect(page.locator(desktop ? "#storageMap" : "#storageListView")).toBeVisible();
        expect(await saved()).toEqual([desktop ? "list" : "map", null]);
        await page.locator(desktop ? "#storageMapButton" : "#storageListButton").click();
        const preferences = desktop ? ["list", "map"] : ["map", "list"];
        expect(await saved()).toEqual(preferences);
        await page.setViewportSize({ width: desktop ? 390 : 1440, height: 950 });
        await expect(page.locator("#storageMapButton")).toHaveAttribute("aria-pressed", String(desktop));
        await page.reload();
        await page.locator(".world-card").click();
        await page.locator("#btnLoad").click();
        await expect(page.locator("#loadingOverlay")).toBeHidden();
        await page.locator('.app-workflow-nav [data-workflow-view="villagers"]').click();
        await expect(villagers).toBeVisible();
        await expect(villagers).toHaveAttribute("aria-expanded", String(!desktop));
        await storage.click();
        await expect(page.locator(desktop ? "#storageMap" : "#storageListView")).toBeVisible();
        expect(await saved()).toEqual(preferences);
    });
}

async function saveVillagers(page, { returnToVillagers = true } = {}) {
    await page.locator("#villagerSave").click();
    await expect(page.locator("#villagerPreviewDialog")).toBeHidden();
    await page.locator("#villagerReviewPending").click();
    await expect(page.locator("#saveWorkflowPanel")).toBeVisible();
    await page.locator("#btnSaveWorkflowRun").click();
    await expect.poll(() => page.evaluate(() => getSaveAppController().isSaving())).toBe(false);
    if (returnToVillagers) await page.locator('.app-workflow-nav [data-workflow-view="villagers"]').click();
}

for (const [width, locale] of [[1440, "de"], [320, "en"]]) {
    test(`trade search shows saved prices, remaining uses and location without loading every detail (${locale}, ${width}px)`, async ({ page }) => {
        await page.setViewportSize({ width, height: 960 });
        const rows = manyVillagers(3, locale);
        const offer = (names, level, price, remaining, tier) => ({
            buy_a: { name: "minecraft:emerald", names: ["Smaragd", "Emerald"], count: price },
            buy_b: { name: "minecraft:book", names: ["Buch", "Book"], count: 1 },
            sell: { name: "minecraft:enchanted_book", names: ["Verzaubertes Buch", "Enchanted Book"],
                count: 1, enchantments: [{ names, level }] },
            max_uses: 6, uses: 6 - remaining, remaining, tier,
        });
        rows[0].position = { x: 123, y: 64, z: -45 };
        rows[0].missing_workstation = true;
        rows[0].trades = { total: 2, offers: [
            offer(["Haltbarkeit", "Unbreaking"], 3, 13, 5, 0), offer(["Effizienz", "Efficiency"], 5, 22, 0, 4),
        ] };
        rows[1].trades = { total: 1, offers: [{
            sell: { name: "minecraft:bed", names: ["Weißes Bett", "White Bed"], count: 1, damage: 14 },
            buy_a: { name: "minecraft:banner", names: ["Schwarzes Banner", "Black Banner"], count: 2, damage: 1 },
            buy_b: { name: null, count: null, damage: null },
        }] };
        rows[2].trades = { total: 1, offers: [offer(["Haltbarkeit", "Unbreaking"], 2, 8, 2, 0)] };
        const harness = await openVillagerFixture(page, { rows, locale });
        const input = page.locator("#villagerTradeSearch");
        const match = page.locator("#villagerRows .villager-trade-match");
        const names = page.locator("#villagerRows .villager-name");
        const de = locale === "de";
        await input.fill("Unbreaking III");
        await expect(names).toHaveText([rows[0].name]);
        await expect(page.locator("#villagerRows")).toContainText("123 / 64 / -45");
        await expect(match).toContainText(de ? "Haltbarkeit III" : "Unbreaking III");
        await expect(match).toContainText(de ? "13 × Smaragd + 1 × Buch" : "13 × Emerald + 1 × Book");
        await expect(match).toContainText(de ? "5 übrig" : "5 left");
        await input.fill("Effizienz 5");
        await expect(match).toContainText(de ? "Effizienz V" : "Efficiency V");
        await expect(match).toContainText(de ? "0 übrig · Ab Stufe 5" : "0 left · From level 5");
        await expect(match).toContainText("22 ×");
        expect(harness.details).toHaveLength(0);
        await names.click();
        const details = page.locator("#villagerTradesDetails");
        await expect(details).toHaveJSProperty("open", true);
        await expect(details.locator("li")).toHaveCount(2);
        await expect(details.locator("li.is-match")).toContainText(de ? "Effizienz V" : "Efficiency V");
        await expect(details).toContainText(de ? "5 übrig" : "5 left");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
        await page.locator('[data-action="remove-filter"][data-filter="trade"]').click();
        await expect(input).toHaveValue("");
        await expect(names).toHaveCount(3);
        await input.fill("Haltbarkeit");
        await expect(names).toHaveCount(2);
        await expect(details.locator("li.is-match")).toContainText(de ? "Haltbarkeit III" : "Unbreaking III");
        await details.locator("summary").click();
        await names.filter({ hasText: rows[0].name }).click();
        await expect(details).toHaveJSProperty("open", true);
        await expect(details.locator("li.is-match")).toBeInViewport();
        expect(harness.details).toHaveLength(1);
        await page.locator("#villagerMoreFilters summary").click();
        await page.locator("#villagerMissingJob").check();
        await expect(names).toHaveText([rows[0].name]);
        await page.locator("#villagerMoreFilters summary").click();
        await page.locator('[data-action="remove-filter"][data-filter="missingJob"]').click();
        await expect(page.locator("#villagerMoreFilters summary")).toBeFocused();
        await expect(names).toHaveCount(2);
        await page.locator("#villagerMoreFilters summary").click();
        await page.locator("#villagerMissingJob").check();
        await page.locator("#villagerResetFilters").click();
        await expect(page.locator("#villagerMissingJob")).not.toBeChecked();
        await expect(input).toHaveValue("");
        await expect(match).toHaveCount(0);
        await input.fill("Rotes Bett");
        await expect(match).toContainText(de ? "1 × Rotes Bett" : "1 × Red Bed");
        await expect(match).toContainText(de ? "2 × Rotes Banner" : "2 × Red Banner");
        await expect(match).toContainText(de ? "+ — × Unbekannt" : "+ — × Unknown");
        await input.fill("Red Banner");
        await names.click();
        await expect(details.locator("li.is-match")).toContainText(de ? "Rotes Bett" : "Red Bed");
        await input.fill("White Bed");
        await expect(names).toHaveCount(0);
        expect(harness.writes).toHaveLength(0);
    });
}

for (const width of [1440, 360]) {
    test("villager site markers lead to their owner and missing terrain leaves the map usable " + width, async ({ page }) => {
        const errors = collectBrowserErrors(page);
        await page.setViewportSize({ width, height: 900 });
        const rows = manyVillagers(2);
        Object.assign(rows[0], { dimension: 0, workstation: { x: -10, y: 62, z: 8 }, bed: { x: 13, y: 68, z: 8 } });
        const h = await openVillagerFixture(page, { rows });
        await page.locator("#villagerMapToggle").click();
        await page.locator("#villagerMapJobs").click();
        await page.locator("#villagerMapBeds").click();
        await expect(page.locator(".villager-site.bed")).toHaveAttribute("title", /Bett.*13 \/ 68 \/ 8/);
        const marker = page.locator(".villager-site.workstation");
        await expect(marker).toHaveAttribute("title", /Arbeitsplatz.*-10 \/ 62 \/ 8/);
        await expect(page.locator("#villagerMapTerrain")).toHaveAttribute("aria-pressed", "true");
        await expect(page.locator("#villagerMap .terrain-status")).toContainText("Kein Gelände");
        await marker.click();
        await expect(page.locator("#villagerDetailTitle")).toContainText(rows[0].name);
        await expect(page.locator(".villager-detail-location").filter({hasText: "Bett"})).toContainText("13 / 68 / 8");
        await page.locator('#villagerDetail [data-action="close-detail"]').click();
        await expect(marker).toBeFocused();
        expect(h.writes).toHaveLength(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
        expect(errors).toEqual([]);
    });
}

test("villager map combines overlapping layers while keeping counts and owners separate", async ({ page }) => {
    const rows = manyVillagers(2).map((row, i) => ({ ...row, dimension: 0,
        position: { x: .5, y: 64 + i, z: .5 }, bed: { x: 0, y: 64 + i, z: 0 } }));
    rows[0].workstation = { x: 0, y: 70, z: 0 };
    const h = await openVillagerFixture(page, { rows });
    await page.locator("#villagerMapToggle").click();
    await page.locator("#villagerMapBeds").click();
    await page.locator("#villagerMapJobs").click();
    const group = page.locator("#villagerMapMarkers button");
    await expect(group).toHaveCount(1);
    await expect(group).toHaveText("2");
    await expect(group).toHaveAttribute("data-sites", "3");
    await expect(group).toHaveAccessibleName(/2 Bewohner.*3 Standorte/);
    await group.click();
    const choices = page.locator("#villagerMapChoicesList button");
    await expect(choices).toHaveCount(5);
    await choices.filter({ hasText: "Bett" }).filter({ hasText: "0 / 65 / 0" }).click();
    await expect(page.locator("#villagerDetailTitle")).toHaveText(rows[1].name);
    await page.locator("#villagerMapBeds").click();
    await expect(group).toHaveAttribute("data-sites", "1");
    await page.locator("#villagerMapJobs").click();
    await expect(group).not.toHaveAttribute("data-sites");
    await expect(group).toHaveClass(/active/);
    expect(h.scans).toHaveLength(1);
    expect(h.writes).toHaveLength(0);
});

test("villager map keeps a player at a crowded location reachable on the first page", async ({ page }) => {
    const rows = manyVillagers(30).map((row, i) => ({ ...row, dimension: 0, position: { x: 0, y: 60 + i, z: 0 } }));
    await openVillagerFixture(page, { rows, withPlayer: true });
    await page.locator("#villagerMapToggle").click();
    await expect(page.locator(".villager-map-cluster")).toHaveText("30");
    const player = page.locator(".villager-map-player");
    await expect(player).toBeVisible();
    const badge = await page.locator(".villager-map-cluster").boundingBox();
    const icon = await player.boundingBox();
    expect(icon.x).toBeGreaterThan(badge.x + badge.width / 2);
    await player.click();
    const entries = page.locator("#villagerMapChoicesList button");
    await expect(entries).toHaveCount(20);
    await expect(entries.first()).toContainText("Testspieler");
    await entries.first().click();
    await expect(page.locator("#villagerMapPlayerTooltip")).toContainText("Testspieler");
});

test("villager site groups count locations separately and open the correct owner at a shared X/Z", async ({ page }) => {
    const rows = mapVillagers();
    rows[0].bed = { x: 45, y: 80, z: -30 };
    rows[1].workstation = { x: 45, y: 62, z: -30 };
    const h = await openVillagerFixture(page, { rows });
    await page.locator("#villagerMapToggle").click();
    await page.locator("#villagerMapBeds").click();
    await expect(page.locator(".villager-site.bed")).toBeVisible();
    await page.locator("#villagerMapJobs").click();
    const sites = page.locator(".villager-site-cluster");
    await expect(sites).toHaveText("2");
    await expect(page.locator("#villagerMapCaption")).toContainText("5 von 5");
    await sites.click();
    const choices = page.locator("#villagerMapChoicesList button");
    await expect(choices).toHaveCount(2);
    await expect(choices.filter({ hasText: "Bett" })).toContainText("45 / 80 / -30");
    await choices.filter({ hasText: "Arbeitsplatz" }).click();
    await expect(page.locator("#villagerDetailTitle")).toHaveText(rows[1].name);
    expect(h.details.at(-1).id).toBe(rows[1].id);
    await page.locator("#villagerMapJobs").click();
    await expect(sites).toHaveCount(0);
    await expect(page.locator(".villager-site.bed")).toBeVisible();
});

test("sorting the villager list preserves the same map groups", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const rows = manyVillagers(3).map((row, i) => ({
        ...row, dimension: 0, position: { x: [-2.5, 2.5, 0][i], y: 64, z: 0 },
    }));
    await openVillagerFixture(page, { rows });
    await page.addStyleTag({ content: "#villagerMap { height: 360px; }" });
    await page.locator("#villagerMapToggle").click();
    const group = page.locator("#villagerMapMarkers .villager-map-cluster");
    const single = page.locator("#villagerMapMarkers .villager-map-point");
    await expect(group).toHaveText("2");
    await expect(single).toHaveAttribute("data-id", rows[1].id);
    await page.locator('#villagerTableHead [data-sort="name"]').click();
    await expect(page.locator('[data-sort-columns="name"]')).toHaveAttribute("aria-sort", "descending");
    await expect(group).toHaveText("2");
    await expect(single).toHaveAttribute("data-id", rows[1].id);
});

for (const edge of [false, true]) {
    const scenario = edge ? "two neighboring badges at the map edge" : "the same badge";
    test(`a shared diamond offers every player displayed at ${scenario}`, async ({ page }) => {
        // At 10px per block, two groups 42px apart share a diamond when
        // the rightmost badge places its player on the left to avoid clipping.
        const xs = edge ? [...Array(125).fill(0), ...Array(125).fill(4.2), -21] : Array(125).fill(0);
        const rows = manyVillagers(xs.length).map((row, i) => ({ ...row, dimension: 0, position: { x: xs[i], y: 64, z: 0 } }));
        const mapPlayers = (edge ? [0, 4.2] : [-2.1, 2.1]).map((x, i) => ({
            player_key: "player" + i, label: i ? "Ost" : "West", position: { x, y: 64, z: 0 }, dimension: 0,
        }));
        await openVillagerFixture(page, { rows, mapPlayers });
        await page.addStyleTag({ content: ":root { font-size: 20px; } #villagerMap { width: 300px; height: 320px; }" });
        await page.locator("#villagerMapToggle").click();
        await page.locator("#villagerMapPlayers").selectOption("all");
        const diamonds = page.locator(".villager-map-player.shared");
        await expect(diamonds).toHaveCount(2);
        await diamonds.last().click();
        const choices = page.locator("#villagerMapChoicesList");
        await expect(choices).toContainText("West");
        await expect(choices).toContainText("Ost");
    });
}

test("the player marker leaves large stacked counts readable with enlarged text", async ({ page }) => {
    const position = { x: 0, y: 64, z: 0 };
    const points = Array.from({ length: 100 }, (_, i) => ({ kind: "chest", dimension: 0, position: { ...position, y: i } }));
    await page.route("**/api/storage/scan", route => route.fulfill({ json: { success: true, world_revision: "world-1", points } }));
    await openVillagerFixture(page, { rows: manyVillagers(100).map(row => ({ ...row, dimension: 0, position })), withPlayer: true });
    await page.addStyleTag({ content: ":root { font-size: 20px; }" });
    await page.locator("#villagerMapToggle").click();
    await page.locator("#villagerMapStorage").click();
    const markers = page.locator("#villagerMapMarkers");
    await expect(markers.locator(".villager-map-player.shared")).toBeVisible();
    const count = markers.locator(".map-count-storage");
    await expect(count).toHaveText("100");
    const visible = await count.evaluate(label => {
        const range = document.createRange();
        range.selectNodeContents(label);
        const { right, top, height } = range.getBoundingClientRect();
        return document.elementFromPoint(right - 3, top + height / 2)?.closest("button") === label.closest("button");
    });
    expect(visible).toBe(true);
});

test("villager map can isolate storage and opens only the intended resident at a shared position", async ({ page }) => {
    const calls = [];
    await page.route("**/api/storage/scan", route => {
        calls.push(route.request().postDataJSON());
        return route.fulfill({ json: { success: true, world_revision: "world-1", points: [
            { name: "Werkzeuglager", kind: "double_chest", dimension: 0,
                position: { x: -4, y: 58, z: 8 }, pair: { x: -3, y: 58, z: 8 } },
        ] } });
    });
    const rows = manyVillagers(1);
    Object.assign(rows[0], { dimension: 0, position: { x: -3, y: 73, z: 8.5 } });
    const h = await openVillagerFixture(page, { rows });
    await page.locator("#villagerMapToggle").click();
    const villagers = page.locator("#villagerMapVillagers"), storage = page.locator("#villagerMapStorage");
    const markers = page.locator("#villagerMapMarkers");
    await expect(villagers).toHaveAttribute("aria-pressed", "true");
    await expect(storage).toHaveAttribute("aria-pressed", "false");
    expect(calls).toHaveLength(0);
    await storage.click();
    await villagers.click();
    await expect(markers.locator("button")).toHaveAccessibleName(/Werkzeuglager/);
    await expect(markers.locator("[data-action='map-detail']")).toHaveCount(0);
    await villagers.click();
    const count = markers.locator(".map-count-storage");
    await expect(count).toHaveText("1");
    const original = await count.elementHandle();
    const startX = (await count.boundingBox()).x;
    await page.locator("#villagerMap").press("ArrowRight");
    await expect.poll(async () => (await count.boundingBox()).x).toBeLessThan(startX - 10);
    expect(await original.evaluate(node => node.isConnected)).toBe(true);
    await markers.locator("button").click();
    const choices = page.locator("#villagerMapChoicesList");
    await expect(choices).toContainText("Werkzeuglager");
    await expect(choices.locator("[data-action='map-detail']")).toHaveCount(1);
    expect(h.details).toHaveLength(0);
    await choices.locator("[data-action='map-detail']").click();
    await expect(page.locator("#villagerDetailTitle")).toHaveText(rows[0].name);
    expect(h.details.map(detail => detail.id)).toEqual([rows[0].id]);
    expect(calls).toEqual([expect.objectContaining({ world_path: h.scans[0].world_path, map_only: true })]);
    expect(h.writes).toHaveLength(0);
});

test("a world change closes an open mixed selection and removes outdated storage", async ({ page }) => {
    const rows = manyVillagers(1);
    Object.assign(rows[0], { dimension: 0, position: { x: 0, y: 64, z: .5 } });
    await openVillagerFixture(page, { rows });
    await page.route("**/api/storage/scan", route => route.fulfill({ json: {
        success: true, world_revision: "world-1", points: [
            { name: "Werkzeuglager", kind: "double_chest", dimension: 0,
                position: { x: -1, y: 58, z: 0 }, pair: { x: 0, y: 58, z: 0 } },
        ],
    } }));
    await page.locator("#villagerMapToggle").click();
    await page.locator("#villagerMapStorage").click();
    await page.locator("#villagerMapMarkers .map-counts").click();
    const choices = page.locator("#villagerMapChoicesList");
    await expect(choices).toContainText("Werkzeuglager");
    await page.locator("#villagerMap").evaluate(map => map.dispatchEvent(new Event("map-world-changed")));
    await expect(page.locator("#villagerStale")).toBeVisible();
    await expect(choices).toBeHidden();
    await expect(page.locator("#villagerMapMarkers .map-counts")).toHaveCount(0);
});

test("a late storage layer preserves both corners of a villager area selection", async ({ page }) => {
    const rows = manyVillagers(1);
    Object.assign(rows[0], { dimension: 0, position: { x: 0, y: 64, z: 0 } });
    await openVillagerFixture(page, { rows });
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route("**/api/storage/scan", async route => {
        await pending;
        await route.fulfill({ json: { success: true, world_revision: "world-1", points: [
            { kind: "chest", dimension: 0, position: { x: 1200, y: 58, z: 20 } },
        ] } });
    });
    await page.locator("#villagerMapToggle").click();
    const map = page.locator("#villagerMap");
    const select = page.locator("#villagerMapSelectArea");
    const mapOffset = () => map.evaluate(node =>
        node.getBoundingClientRect().top - node.closest("#villagerMapPanel").getBoundingClientRect().top);
    const before = await mapOffset();
    await page.locator("#villagerMapStorage").click();
    try {
        const status = page.locator("#villagerMapLayerStatus");
        await expect(status).toBeVisible();
        await expect(status).toHaveCSS("pointer-events", "none");
        expect(await mapOffset()).toBe(before);
        await captureBrowserEvidence(page, "villager-layer-loading", "#villagerMapPanel");
        await select.click();
        await map.press("ArrowLeft");
        await map.press("Enter");
        await map.press("ArrowRight");
        await map.press("ArrowRight");
        await map.press("ArrowDown");
    } finally { release(); }
    await expect(page.locator("#villagerMapLayerStatus")).toBeHidden();
    expect(await mapOffset()).toBe(before);
    await expect(page.locator("#villagerMapSelection")).toBeVisible();
    await map.press("Enter");
    await expect(select).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator(".villager-map-point.selected")).toHaveCount(1);
    await page.locator("#villagerMapVillagers").click();
    await expect(select).toBeDisabled();
});

test("a newer storage layer cannot be mixed into an older villager map", async ({ page }) => {
    const h = await openVillagerFixture(page);
    await page.route("**/api/storage/scan", route => route.fulfill({ json: {
        success: true, world_revision: "world-2", points: [
            { name: "Neue Kiste", kind: "chest", dimension: 0, position: { x: 25, y: 58, z: 20 } },
        ],
    } }));
    await page.locator("#villagerMapToggle").click();
    await page.locator("#villagerMapStorage").click();
    await expect(page.locator("#villagerStale")).toBeVisible();
    await expect(page.locator("#villagerMapMarkers button")).toHaveCount(2);
    await expect(page.locator("#villagerMapMarkers [title*='Neue Kiste']")).toHaveCount(0);
    expect(h.scans).toHaveLength(1);
});

test("a manual villager rescan refreshes players and refuses a storage layer from another database snapshot", async ({ page }) => {
    const h = await openVillagerFixture(page);
    await page.route("**/api/villagers/scan", route => {
        h.scans.push(route.request().postDataJSON());
        return route.fulfill({ json: { success: true, world_revision: "world-1", map_revision: "new",
            villagers: h.rows, summary: { total: h.rows.length }, preferences: { revision: "p", regions: [], aliases: {} } } });
    });
    await page.route("**/api/villagers/map_players", route => route.fulfill({ json: {
        success: true, world_revision: "world-1", map_revision: "new", map_players: [],
    } }));
    await page.route("**/api/map/terrain", route => route.fulfill({ json: {
        success: true, world_revision: "world-1", map_revision: route.request().postDataJSON().map_revision, image: null,
    } }));
    let layerRevision = "old";
    await page.route("**/api/storage/scan", route => route.fulfill({ json: {
        success: true, world_revision: "world-1", map_revision: layerRevision, points: [],
    } }));
    await page.locator("#villagerScan").click();
    await expect.poll(() => h.scans.map(call => call.refresh)).toEqual([undefined, true]);
    await page.locator("#villagerMapToggle").click();
    await expect(page.locator("#villagerMap .terrain-status")).toContainText("Kein Gelände");
    await expect(page.locator("#villagerStale")).toBeHidden();
    await page.locator("#villagerMapStorage").click();
    await expect(page.locator("#villagerStale")).toBeVisible();
    await expect(page.locator("#villagerMapTerrain")).toBeDisabled();
    layerRevision = "new";
    await page.locator("#villagerScan").click();
    await expect.poll(() => h.scans.length).toBe(3);
    expect(h.scans[2].refresh).toBeUndefined();
    await expect(page.locator("#villagerStale")).toBeHidden();
    await expect(page.locator("#villagerMapTerrain")).toBeEnabled();
});

for (const stale of [false, true]) {
    test(`another database cannot add markers to an unchanged world fingerprint (stale guard: ${stale})`, async ({ page }) => {
        const h = await openVillagerFixture(page, { withPlayer: true });
        await page.route("**/api/villagers/map_players", route => route.fulfill({ json: {
            success: true, world_revision: "world-1", map_revision: "different", snapshot_stale: stale, map_players: h.mapPlayers,
        } }));
        await page.locator("#villagerMapToggle").click();
        await expect(page.locator("#villagerStale")).toBeVisible();
        await expect(page.locator(".villager-map-player")).toHaveCount(0);
        await expect(page.locator("#villagerMapTerrain")).toBeDisabled();
    });
}

test("terrain survives cancelling an area and is discarded when a pan detects a stale villager scan", async ({ page }) => {
    const calls = [];
    await openVillagerFixture(page);
    const image = await page.evaluate(() => document.createElement("canvas").toDataURL());
    await page.route("**/api/map/terrain", route => {
        const area = route.request().postDataJSON();
        calls.push(area);
        if (calls.length > 1) return route.fulfill({ status: 409, json: { success: false, code: "world_changed_while_reading" } });
        return route.fulfill({ json: { success: true, image, world_revision: area.world_revision } });
    });
    await page.locator("#villagerMapToggle").click();
    const terrain = page.locator("#villagerMapTerrain");
    const background = page.locator("#villagerMap .terrain-image");
    const map = page.locator("#villagerMap");
    await expect(background).toBeVisible();
    await page.locator("#villagerMapSelectArea").click();
    await map.press("Enter");
    await map.press("Escape");
    await expect(page.locator("#villagerMapSelectArea")).toHaveAttribute("aria-pressed", "false");
    await expect(terrain).toHaveAttribute("aria-pressed", "true");
    await expect(background).toBeVisible();
    for (let i = 0; i < 4; i++) await map.press("ArrowRight");
    await expect(page.locator("#villagerStale")).toBeVisible();
    await expect(background).toBeHidden();
    await expect(terrain).toBeDisabled();
    await expect(terrain).toHaveAttribute("aria-pressed", "false");
    expect(calls).toHaveLength(2);
});

test("switching dimensions cancels pending terrain without losing the next result", async ({ page }) => {
    await openVillagerFixture(page);
    let requests = 0;
    await page.route("**/api/map/terrain", route => {
        requests++;
        if (requests === 1) return route.fulfill({ json: {
            success: true, pending: true, read_id: route.request().headers()["x-mcbe-read-id"],
        } });
        return route.fulfill({ json: { success: true, image: null, world_revision: route.request().postDataJSON().world_revision } });
    });
    await page.route("**/api/world_reads/*", route => route.fulfill({ json: {
        success: true, pending: true, read_id: route.request().url().split("/").pop(),
    } }));
    const terrain = page.locator("#villagerMapTerrain");
    const dimension = page.locator("#villagerMapDimension");
    const status = page.locator("#villagerMap .terrain-status");
    const poll = page.waitForRequest(request => request.method() === "GET" && request.url().includes("/api/world_reads/"));
    await page.locator("#villagerMapToggle").click();
    const job = await poll;
    const cancellation = page.waitForRequest(request => request.method() === "DELETE" && request.url() === job.url());
    await dimension.selectOption("1");
    await cancellation;
    await expect(terrain).toBeDisabled();
    await expect(status).toBeHidden();
    await dimension.selectOption("0");
    await expect(status).toContainText("Kein Gelände");
    await expect(terrain).toHaveAttribute("aria-pressed", "true");
    expect(requests).toBe(2);
});

test("villager layers preserve the viewport until Show all fits newly visible sites", async ({ page }) => {
    const rows = manyVillagers(2);
    Object.assign(rows[0], { dimension: 0, workstation: { x: 1200, y: 64, z: 300 } });
    rows[1].workstation = { x: 1, y: 64, z: 8 };
    await page.setViewportSize({ width: 1440, height: 900 });
    await openVillagerFixture(page, { rows, startInList: false });
    const coords = page.locator("#villagerMapCoordinates");
    const zoom = page.locator("#villagerMapZoom");
    const jobs = page.locator("#villagerMapJobs");
    await expect(coords).toContainText("X ");
    const initial = await coords.textContent();
    await jobs.click();
    await expect(coords).toHaveText(initial);
    await expect(zoom).toHaveText("100 %");
    await expect(page.locator(".villager-site.workstation")).toHaveCount(1);
    await page.locator("#villagerMapFit").click();
    await expect(coords).not.toHaveText(initial);
    await expect(page.locator(".villager-site.workstation")).toHaveCount(1);
    await expect(page.locator(".villager-site.workstation")).toHaveAttribute("title", /1200|1\.200/);
    await page.locator("#villagerMapZoomIn").click();
    const close = await coords.textContent(), factor = await zoom.textContent();
    await jobs.click();
    await expect(coords).toHaveText(close);
    await expect(zoom).toHaveText(factor);
    await page.locator("#villagerMap").press("Home");
    await expect(coords).toHaveText(initial);
});

test("wide terrain covers both distant residents and toggling it keeps the overview", async ({ page }) => {
    const rows = manyVillagers(2);
    rows[0].dimension = 0;
    rows[1].position.x = 20000;
    const requested = [];
    const image = await page.evaluate(() => document.createElement("canvas").toDataURL());
    await page.route("**/api/map/terrain", route => {
        const area = route.request().postDataJSON();
        requested.push(area);
        return route.fulfill({ json: { success: true, world_revision: area.world_revision, image: requested.length === 1 ? null : image } });
    });
    await openVillagerFixture(page, { rows });
    await page.locator("#villagerMapToggle").click();
    await expect(page.locator("#villagerMapZoom")).toHaveText("100 %");
    await expect(page.locator("#villagerMap .terrain-status")).toContainText("Kein Gelände");
    expect(requested).toHaveLength(1);
    const area = requested[0];
    expect(area.step).toBeGreaterThan(1);
    expect(area.chunk_x).toBeLessThanOrEqual(0);
    expect((area.chunk_x + area.width) * 16).toBeGreaterThan(20000);
    const terrain = page.locator("#villagerMapTerrain");
    const key = page.locator("#villagerMapTerrainLegend");
    await expect(key).toBeHidden();
    await expect(terrain).toHaveAttribute("title", /Wasser.*Baumaterialien/);
    await terrain.click();
    await expect(page.locator("#villagerMap .terrain-status")).toBeHidden();
    await terrain.click();
    await expect(key).toBeVisible();
    await expect(key.locator("span")).toHaveText(["Wasser", "Baumaterialien", "Höhe"]);
    await expect(page.locator("#villagerMapZoom")).toHaveText("100 %");
    await expect(page.locator(".villager-map-point")).toHaveCount(2);
    await terrain.click();
    await expect(key).toBeHidden();
});

function onlineVillagerStatus() {
    return { success: true, server_status: { status: "online" },
        write_gate: { allowed: false, read_allowed: true, server_status: { status: "online" },
            server_guard_token: "online-guard", server_guard_epoch: 2 },
        server_guard_token: "online-guard", server_guard_epoch: 2 };
}

test("the villager scan immediately blocks an online snapshot and one fresh scan after stopping permits edits", async ({ page }) => {
    const h = await openVillagerFixture(page);
    const online = onlineVillagerStatus().write_gate;
    let response = { server_guard_token: "villager-guard", server_guard_epoch: 1, write_gate: online };
    await page.route("**/api/villagers/scan", route => route.fulfill({ json: {
        success: true, world_revision: "world-1", villagers: h.rows, ...response,
    } }));
    await page.locator("#villagerScan").click();
    await expect(page.locator("#villagerStale")).toBeVisible();
    expect(await page.evaluate(() => currentWriteGate.server_status.status)).toBe("online");
    const guard = { server_guard_token: "online-guard", server_guard_epoch: 2 };
    response = { ...guard, write_gate: { ...guard, allowed: false, requires_unknown_server_confirmation: true,
        server_status: { status: "unknown" } } };
    await page.locator("#villagerScan").click();
    await expect(page.locator("#villagerStale")).toBeHidden();
    await page.locator('.villager-name[data-id="actor:a"]').click();
    await expect(page.locator("#villagerDetailCurrent")).toBeEnabled();
    expect(h.details.at(-1).server_guard_token).toBe("online-guard");
    expect(await page.evaluate(() => currentWriteGate.requires_unknown_server_confirmation)).toBe(true);
});

test("a delayed villager scan cannot lift a more recent online block", async ({ page }) => {
    const h = await openVillagerFixture(page);
    let pending;
    await page.route("**/api/villagers/scan", route => { pending = route; });
    await page.locator("#villagerScan").click();
    await expect.poll(() => Boolean(pending)).toBe(true);
    await setVillagerServerOnline(page);
    const guard = { server_guard_token: "villager-guard", server_guard_epoch: 1 };
    await pending.fulfill({ json: { success: true, world_revision: "world-1", villagers: h.rows, ...guard,
        write_gate: { ...guard, allowed: true, server_status: { status: "offline" } } } });
    await expect(page.locator("#villagerScan")).toBeEnabled();
    await expect(page.locator("#villagerStale")).toBeVisible();
    expect(await page.evaluate(() => currentWriteGate.server_status.status)).toBe("online");
});

test("villager details and markers share a pending status check and react to a late online reply", async ({ page }) => {
    const h = await openVillagerFixture(page);
    await page.evaluate(() => { appConfig.server_host = "bedrock.invalid"; });
    const checks = [];
    await page.route("**/api/server_status", route => { checks.push(route); });
    await page.locator('.villager-name[data-id="actor:a"]').click();
    await expect(page.locator("#villagerDetailTitle")).toHaveText("Bücherwart");
    await expect.poll(() => checks.length).toBe(1);
    expect(h.details.at(-1).server_guard_token).toBe("villager-guard");
    const players = page.waitForRequest("**/api/villagers/map_players");
    await page.locator("#villagerMapToggle").click();
    expect((await players).postDataJSON().server_guard_token).toBe("villager-guard");
    await expect(page.locator("#villagerDetailCurrent")).toBeEnabled();
    expect(checks).toHaveLength(1);
    await checks[0].fulfill({ json: onlineVillagerStatus() });
    await expect(page.locator("#villagerStale")).toBeVisible();
    await expect(page.locator("#villagerDetailCurrent")).toBeDisabled();
    await expect(page.locator("#villagerDetailCurrent")).toHaveValue("12");
    expect(h.writes).toHaveLength(0);
});

async function setVillagerServerOnline(page) {
    const status = onlineVillagerStatus();
    await page.route("**/api/server_status", route => route.fulfill({ json: status }));
    await page.evaluate(status => renderServerStatus(status), status);
}

for (const [width, locale] of [[1440, "de"], [390, "de"], [1440, "en"], [390, "en"]]) {
    test(`last scan details remain read-only online with one notice at ${width}px in ${locale}`, async ({ page }) => {
        const errors = collectBrowserErrors(page);
        await page.setViewportSize({ width, height: 1000 });
        const h = await openVillagerFixture(page, { locale, withPlayer: true });
        await setVillagerServerOnline(page);
        const button = page.locator('.villager-name[data-id="actor:a"]');
        await expect(button).toBeEnabled();
        await button.click();
        await expect(page.locator("#villagerDetailTitle")).toHaveText("Bücherwart");
        await expect(page.locator("#villagerDetailCurrent")).toHaveValue("12");
        for (const id of ["villagerDetailCurrent", "villagerDetailMax", "villagerDetailPreview", "villagerName", "villagerNamePreview", "villagerStockCount0", "villagerInventoryPreview"]) {
            await expect(page.locator(`#${id}`)).toBeDisabled();
        }
        await expect(page.locator("#villagerStale")).toContainText(locale === "de" ? "Letzter Scanstand" : "Last scan");
        await expect(page.locator("#villagerWriteGate")).toBeHidden();
        await expect(page.locator("#villagerStatus")).toBeHidden();
        await expect(page.locator("#villagersPanel .villager-notice.warning:visible")).toHaveCount(1);
        await page.locator("#villagerMapToggle").click();
        await expect(page.locator("#villagerMapPlayerHint")).toBeHidden();
        await expect(page.locator("#villagerMapPlayerStatus")).toBeHidden();
        await page.locator("#villagerMapToggle").click();
        await page.locator('.villager-name[data-id="actor:b"]').click();
        await expect(page.locator("#villagerDetailTitle")).toHaveText("Rüdiger");
        await expect(page.locator("#villagerDetailCurrent")).toBeDisabled();
        expect(h.details).toHaveLength(2);
        expect(h.previews).toHaveLength(0);
        expect(h.writes).toHaveLength(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
        await fs.mkdir(path.resolve(".tmp/output/playwright"), { recursive: true });
        await page.locator("#villagersPanel").screenshot({ path: path.resolve(`.tmp/output/playwright/scan-details-${width}-${locale}.png`) });
        expect(errors).toEqual([]);
    });

    test(`area selection errors stay at the form and clear after correction at ${width}px in ${locale}`, async ({ page }) => {
        const errors = collectBrowserErrors(page);
        await page.setViewportSize({ width, height: 1000 });
        const h = await openVillagerFixture(page, { locale });
        await setVillagerServerOnline(page);
        await page.locator("#villagerRegionsToggle").click();
        const action = page.locator("#villagerRegionUseSelection"), error = page.locator("#villagerRegionError");
        await action.focus();
        await action.press("Enter");
        await expect(action).toBeFocused();
        await expect(error).toHaveText(locale === "de" ? "Markiere zuerst Dorfbewohner." : "Select villagers first.");
        await page.locator("#villagerRegionName").fill("Dorf 1");
        await page.locator("#villagerRegionCoordinates > summary").click();
        await page.locator("#villagerRegionMinX").fill("-20");
        await page.locator("#villagerSelectFiltered").click();
        await action.click();
        await expect(error).toHaveText(locale === "de" ? "Die Auswahl enthält Bewohner aus mehreren Dimensionen." : "The selection contains villagers from different dimensions.");
        await expect(page.locator("#villagerRegionMinX")).toHaveValue("-20");
        await expect(page.locator("#villagerStatus")).toBeHidden();
        await expect(error).toBeInViewport();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
        await fs.mkdir(path.resolve(".tmp/output/playwright"), { recursive: true });
        await page.locator("#villagerRegionsPanel").screenshot({ path: path.resolve(`.tmp/output/playwright/region-error-${width}-${locale}.png`) });
        await page.locator('#villagerRows input[data-action="select"][data-id="legacy:c"]').uncheck();
        await expect(error).toBeHidden();
        await action.click();
        await expect(page.locator("#villagerRegionMinX")).toHaveValue("10");
        await expect(page.locator("#villagerRegionMaxX")).toHaveValue("50");
        await page.locator("#villagerRegionSave").click();
        await expect.poll(() => h.preferencesWrites.length).toBe(1);
        await expect(error).toBeHidden();
        expect(h.writes).toHaveLength(0);
        expect(errors).toEqual([]);
    });
}

test("retrying player positions leaves room for a detail read during a slow terrain request", async ({ page }) => {
    const h = await openVillagerFixture(page);
    let terrain, players = 0;
    await page.route("**/api/map/terrain", route => { terrain = route; });
    await page.route("**/api/villagers/map_players", route => {
        players++;
        return route.fulfill({ json: players === 1 ? { success: false, error: "Testfehler" }
            : { success: true, map_players: [], world_revision: "world-1" } });
    });
    await page.locator("#villagerMapToggle").click();
    await expect.poll(() => Boolean(terrain)).toBe(true);
    await page.locator("#villagerMapPlayersRetry").click();
    await page.locator('.villager-name[data-id="actor:a"]').click();
    await expect(page.locator("#villagerDetailCurrent")).toHaveValue("12");
    expect(h.details).toHaveLength(1);
    expect(players).toBe(1);
    await terrain.fulfill({ json: { success: true, world_revision: "world-1", image: null } });
    await expect.poll(() => players).toBe(2);
    await expect(page.locator("#villagerMapPlayerStatus")).toBeHidden();
});

for (const width of [390, 1440]) {
    test(`map loads player positions on demand and offers retry at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        let requests = 0, release;
        const waiting = new Promise(resolve => { release = resolve; });
        await openVillagerFixture(page);
        await setVillagerServerOnline(page);
        await page.route("**/api/villagers/map_players", async route => {
            requests += 1;
            if (requests === 1) {
                await waiting;
                await route.fulfill({ json: { success: false, error: "Karten-Testfehler" } });
            } else {
                const request = route.request().postDataJSON();
                await route.fulfill({ json: { success: true, map_players: [], world_revision: request.world_revision } });
            }
        });
        expect(requests).toBe(0);
        await page.locator("#villagerRows [data-action='detail'][data-id='actor:a']").click();
        await expect(page.locator("#villagerDetailCurrent")).toHaveValue("12");
        expect(requests).toBe(0);
        await page.locator("#villagerMapToggle").click();
        await expect(page.locator("#villagerMapPlayerStatus")).toHaveText("Spielerpositionen werden geladen …");
        await expect(page.locator("#villagerMapPlayerHint")).toBeHidden();
        release();
        await expect(page.locator("#villagerMapPlayerStatus")).toContainText("Karten-Testfehler");
        await expect(page.locator("#villagerMapPlayersRetry")).toBeVisible();
        const directory = process.env.MCBE_MAP_QA_DIR;
        if (directory) await fs.mkdir(directory, { recursive: true });
        await page.screenshot({ path: directory ? path.join(directory, `map-retry-${width}.png`) : test.info().outputPath(`map-retry-${width}.png`), fullPage: true });
        await page.locator("#villagerMapPlayersRetry").focus();
        await page.keyboard.press("Enter");
        await expect(page.locator("#villagerMapPlayerStatus")).toBeHidden();
        await expect(page.locator("#villagerMapPlayersRetry")).toBeHidden();
        await page.locator("#villagerMapToggle").click();
        await page.locator("#villagerMapToggle").click();
        expect(requests).toBe(2);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
}

for (const [width, locale] of [[1440, "de"], [390, "de"], [1440, "en"], [390, "en"]]) {
    test(`selected player stays visible online and can be found across dimensions at ${width}px in ${locale}`, async ({ page }) => {
        const errors = collectBrowserErrors(page);
        await page.setViewportSize({ width, height: 1000 });
        const h = await openVillagerFixture(page, { locale, withPlayer: true });
        h.mapPlayers[0].position = { ...h.rows[0].position };
        let requests = 0;
        await page.route("**/api/villagers/map_players", route => {
            requests += 1;
            return route.fulfill({ json: { success: true, world_revision: "world-after-scan", snapshot_stale: true, map_players: h.mapPlayers } });
        });
        await setVillagerServerOnline(page);
        await page.locator("#villagerMapToggle").click();
        const marker = page.locator('.villager-map-player[data-player-key="villager-test-player"]');
        const findPlayer = page.locator("#villagerMapFocusPlayer"), map = page.locator("#villagerMap");
        await expect(marker).toBeVisible();
        await expect(marker).toHaveCSS("background-color", "rgb(75, 159, 255)");
        await marker.click();
        await expect(page.locator("#villagerMapChoices")).toBeVisible();
        await page.locator("#villagerMapChoicesList button").filter({ hasText: "Testspieler" }).click();
        expect(h.details).toHaveLength(0);
        await expect(page.locator("#villagerMapPlayerTooltip")).toContainText("Testspieler · 10 / 64 / -10");
        await expect(page.locator("#villagerMapPlayerHint")).toBeHidden();
        await expect(page.locator("#villagersPanel .villager-notice.warning:visible")).toHaveCount(1);
        await page.locator("#villagerMapDimension").selectOption("1");
        await expect(marker).toHaveCount(0);
        await expect(page.locator("#villagerMapPlayerHint")).toContainText(locale === "de" ? "anderen Dimension" : "another dimension");
        await expect(findPlayer).toHaveText(locale === "de" ? "Zum Spieler" : "Find player");
        await findPlayer.focus(); await findPlayer.press("Enter");
        await expect(page.locator("#villagerMapDimension")).toHaveValue("0");
        await expect(marker).toBeFocused();
        await map.focus();
        for (let step = 0; step < 12; step += 1) await map.press("ArrowRight");
        await expect(marker).toHaveCount(0);
        await findPlayer.click();
        await expect(marker).toBeFocused();
        const mapBox = await map.boundingBox(), markerBox = await marker.boundingBox();
        expect(Math.abs(markerBox.x + markerBox.width / 2 - mapBox.x - mapBox.width / 2)).toBeLessThan(2);
        expect(Math.abs(markerBox.y + markerBox.height / 2 - mapBox.y - mapBox.height / 2)).toBeLessThan(2);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
        await fs.mkdir(path.resolve(".tmp/output/playwright"), { recursive: true });
        await page.locator("#villagerMapPanel").screenshot({ path: path.resolve(`.tmp/output/playwright/map-player-${width}-${locale}.png`) });
        await page.locator("#villagerMapToggle").click();
        await page.locator("#villagerMapToggle").click();
        await expect(marker).toBeVisible();
        expect(requests).toBe(1);
        expect(h.scans).toHaveLength(1);
        expect(h.writes).toHaveLength(0);
        expect(h.playerWrites).toHaveLength(0);
        expect(errors).toEqual([]);
    });
}

test("missing saved coordinates never substitute another player and remain explained online", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    const h = await openVillagerFixture(page, { withPlayer: true, mapPlayers: [
        { player_key: "neighbor", label: "Nachbarin", position: { x: 40, y: 66, z: -30 }, dimension: 0 },
    ] });
    h.mapPlayers.shift();
    await setVillagerServerOnline(page);
    await page.locator("#villagerMapToggle").click();
    await expect(page.locator("#villagerMapPlayerHint")).toHaveText("Für den ausgewählten Spieler ist keine gespeicherte Position verfügbar.");
    await expect(page.locator(".villager-map-player")).toHaveCount(0);
    await expect(page.locator("#villagerMapFocusPlayer")).toBeHidden();
    await page.locator("#villagerMapPlayers").selectOption("all");
    await expect(page.locator(".villager-map-player")).toHaveCount(0);
    await page.locator("#villagerMapFit").click();
    await expect(page.locator('.villager-map-player[data-player-key="neighbor"]')).toBeVisible();
    await expect(page.locator("#villagerMapFocusPlayer")).toBeHidden();
    expect(h.playerWrites).toHaveLength(0);
    expect(errors).toEqual([]);
});

test("lazy player positions add map dimensions without resident or region references", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    await openVillagerFixture(page, { rows: mapVillagers(), mapPlayers: [
        { player_key: "custom-dimension-player", label: "Dimensionsbesucher", position: { x: 40, y: 66, z: -30 }, dimension: 7 },
    ] });
    await expect(page.locator('#villagerMapDimension option[value="7"]')).toHaveCount(0);
    await page.locator("#villagerMapToggle").click();
    await page.locator("#villagerMapPlayers").selectOption("all");
    await expect(page.locator('#villagerMapDimension option[value="7"]')).toHaveCount(1);
    await expect(page.locator('#villagerRegionDimension option[value="7"]')).toHaveCount(1);
    await page.locator("#villagerMapDimension").selectOption("7");
    await expect(page.locator('.villager-map-player[data-player-key="custom-dimension-player"]')).toBeVisible();
    expect(errors).toEqual([]);
});

for (const interaction of ["untouched", "layer", "pan", "selection", "selection-fit", "selection-home"]) {
    const customView = interaction !== "untouched";
    const areaSelection = interaction.startsWith("selection");
    const scenario = areaSelection ? `preserve a map area selection (${interaction})`
        : interaction === "layer" ? "preserve the map after switching player visibility"
        : customView ? "preserve a manually chosen map view" : "fit an untouched map view";
    test(`lazy player positions ${scenario}`, async ({ page }) => {
        await page.setViewportSize({ width: 1440, height: 1050 });
        const errors = collectBrowserErrors(page);
        let release;
        const waiting = new Promise(resolve => { release = resolve; });
        await openVillagerFixture(page, { rows: mapVillagers(), withPlayer: true });
        await page.route("**/api/villagers/map_players", async route => {
            await waiting;
            const request = route.request().postDataJSON();
            await route.fulfill({ json: { success: true, world_revision: request.world_revision, map_players: [
                { player_key: "villager-test-player", label: "Entfernter Spieler", position: { x: 1000, y: 64, z: 0 }, dimension: 0 },
            ] } });
        });
        await page.locator("#villagerMapToggle").click();
        await expect(page.locator("#villagerMapPlayerStatus")).toHaveText("Spielerpositionen werden geladen …");
        const map = page.locator("#villagerMap");
        if (interaction === "layer") {
            await page.locator("#villagerMapPlayers").selectOption("all");
        } else if (interaction === "pan") {
            await map.focus();
            await page.keyboard.press("+");
            await page.keyboard.press("ArrowRight");
        } else if (areaSelection) {
            await page.locator("#villagerMapSelectArea").click();
            if (interaction === "selection-fit") await page.locator("#villagerMapFit").click();
            if (interaction === "selection-home") await map.press("Home");
            const a = await mapAreaPoint(page, .3, .3);
            await page.mouse.click(a.x, a.y);
        }
        const coordinates = await page.locator("#villagerMapCoordinates").textContent();
        release();
        await expect(page.locator("#villagerMapPlayerStatus")).toBeHidden();
        if (customView) {
            await expect(page.locator("#villagerMapCoordinates")).toHaveText(coordinates);
            await expect(page.locator('.villager-map-player[data-player-key="villager-test-player"]')).toHaveCount(0);
            if (areaSelection) {
                const b = await mapAreaPoint(page, .7, .7);
                await page.mouse.click(b.x, b.y);
                await expect(page.locator(".villager-map-point.selected")).toHaveCount(3);
            }
            await page.locator("#villagerMapFit").click();
        } else {
            await expect(page.locator("#villagerMapCoordinates")).not.toHaveText(coordinates);
        }
        await expect(page.locator('.villager-map-player[data-player-key="villager-test-player"]')).toBeVisible();
        expect(errors).toEqual([]);
    });
}

test("late player positions cannot move a tablet map during a drag or select a second resident", async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1000 });
    const rows = manyVillagers(2);
    rows[0].dimension = 0;
    rows[1].position = { x: 0, y: 64, z: -4 };
    const h = await openVillagerFixture(page, { rows, withPlayer: true });
    let release;
    const waiting = new Promise(resolve => { release = resolve; });
    await page.route("**/api/villagers/map_players", async route => {
        await waiting;
        await route.fulfill({ json: { success: true, world_revision: route.request().postDataJSON().world_revision, map_players: h.mapPlayers } });
    });
    await page.locator("#villagerMapToggle").click();
    await expect(page.locator("#villagerMapPlayerStatus")).toBeVisible();
    await page.locator("#villagerMapSelectArea").click();
    const map = page.locator("#villagerMap");
    await map.scrollIntoViewIfNeeded();
    const { x, y } = await mapPointCenter(map.locator('[data-id="actor:resident-1"]'));
    await page.mouse.move(x - 18, y + 18);
    await page.mouse.down();
    await page.mouse.move(x + 18, y - 27, { steps: 4 });
    const rect = await map.boundingBox();
    release();
    await expect(page.locator("#villagerMapFocusPlayer")).toBeVisible();
    const after = await map.boundingBox();
    await page.mouse.up();
    await expect(page.locator("#villagerRows input:checked")).toHaveCount(1);
    await expect(page.locator('[data-villager-id="actor:resident-1"] input[type="checkbox"]')).toBeChecked();
    expect(after).toEqual(rect);
});

test("world-only villagers: filter, select all, inspect skipped rows, save and reload", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    const h = await openVillagerFixture(page);
    await expect(page.locator('#villagerRows tr')).toHaveCount(3);
    await page.locator("#villagerOnlyInjured").check();
    await expect(page.locator('#villagerRows tr')).toHaveCount(2);
    await page.locator("#villagerResetFilters").click();
    await page.locator("#villagerSelectFiltered").click();
    await page.locator("#villagerBatchMax").fill("40");
    await page.locator("#villagerBatchHeal").check();
    await page.locator("#villagerBatchPreview").click();
    await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
    await expect(page.locator("#villagerPreviewSummary")).toContainText("2 Änderungen");
    await expect(page.locator("#villagerPreviewSummary")).toContainText("1 übersprungen");
    expect(h.previews[0].changes).toEqual({ max_health: 40, heal: true });
    expect(h.previews[0].selection).toHaveLength(3);
    await test.step("the mobile preview has an opaque surface, readable header and reachable actions", async () => {
        await page.setViewportSize({ width: 320, height: 844 });
        await page.locator("#villagerPreviewTitle").scrollIntoViewIfNeeded();
        const header = await page.locator("#villagerPreviewDialog").evaluate(dialog => {
            const bounds = dialog.getBoundingClientRect();
            const title = dialog.querySelector("#villagerPreviewTitle");
            const close = dialog.querySelector("#villagerPreviewClose");
            const background = getComputedStyle(dialog).backgroundColor;
            const alpha = background.startsWith("rgb(") ? 1 : Number(background.match(/^rgba\(.+,\s*([\d.]+)\)$/)?.[1] ?? 0);
            return { alpha, titleFits: title.scrollWidth <= title.clientWidth + 1,
                headerWithinDialog: [title, close].every(element => {
                    const rect = element.getBoundingClientRect();
                    return rect.left >= bounds.left && rect.right <= bounds.right + 1
                        && rect.top >= bounds.top && rect.bottom <= bounds.bottom + 1;
                }), dialogWithinViewport: bounds.left >= 0 && bounds.right <= window.innerWidth + 1 };
        });
        expect(header).toEqual({ alpha: 1, titleFits: true, headerWithinDialog: true, dialogWithinViewport: true });
        const afterColumn = page.locator(".villager-preview-table-scroll th").nth(2);
        await expect(afterColumn).toHaveText("Nachher");
        await expect(afterColumn).toBeVisible();
        await afterColumn.scrollIntoViewIfNeeded();
        expect(await afterColumn.evaluate(column => {
            const columnBounds = column.getBoundingClientRect();
            const viewport = column.closest(".villager-preview-table-scroll").getBoundingClientRect();
            return columnBounds.left >= viewport.left && columnBounds.right <= viewport.right + 1;
        })).toBe(true);
        await expect(page.locator("#villagerPreviewRows tr").first().locator("td").nth(2)).toBeVisible();
        await page.locator("#villagerPreviewCancel").focus();
        await page.keyboard.press("Tab");
        await expect(page.locator("#villagerSave")).toBeFocused();
        await page.locator(".villager-preview-table-scroll").focus();
        await page.keyboard.press("Shift+Tab");
        await expect(page.locator("#villagerPreviewClose")).toBeFocused();
    });
    await saveVillagers(page);
    await expect(page.locator("#villagerPreviewDialog")).toBeHidden();
    await expect(page.locator("#villagerStatus")).toContainText("world-before-villagers.zip");
    await expect(page.locator('#villagerRows tr').filter({ hasText: "Bücherwart" })).toContainText("40 / 40");
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0].villager_previews).toEqual(["signed-preview-1"]);
    expect(h.writes[0].server_guard_token).toBe("villager-guard");
    expect(errors).toEqual([]);
});

async function openVillagerStock(page, id = "actor:a") {
    await page.locator(`#villagerRows .villager-name[data-id="${id}"]`).click();
    await page.locator("#villagerInventoryDetails > summary").click();
    await expect(page.locator("#villagerInventoryForm")).toBeVisible();
}

test("villager career controls preview a new profession and tier while preserving a separate health draft", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    const resident = { ...manyVillagers(1)[0], trade_tier: 4, trade_tier_label: "Meister", trade_experience: 250,
        career: { editable: true, profession: "librarian", trade_tier: 4, trade_experience: 250,
            profession_editable: true, tier_editable: true, can_set_tier_on_profession_change: true,
            professions: [{ id: "unemployed", label: "Arbeitslos", job_site: "Kein Arbeitsplatz" },
                { id: "librarian", label: "Bibliothekar", job_site: "Lesepult" }, { id: "farmer", label: "Farmer", job_site: "Komposter" }],
            tiers: ["Neuling", "Lehrling", "Geselle", "Experte", "Meister"].map((label, value) => ({ value, label })),
        } };
    const h = await openVillagerFixture(page, { rows: [resident] }), previews = [];
    await page.route("**/api/villagers/preview", route => {
        previews.push(route.request().postDataJSON());
        return route.fulfill({ json: { success: true, change_count: 1, preview_token: "career-preview", rows: [{ id: resident.id, kind: "career", status: "changed",
            before: { profession: "librarian", profession_label: "Bibliothekar", trade_tier: 4, trade_tier_label: "Meister", trade_experience: 250 },
            after: { profession: "farmer", profession_label: "Farmer", trade_tier: 4, trade_tier_label: "Meister", trade_experience: 250 },
            warnings: ["Der Berufswechsel verwirft die bisherigen Handelsangebote."] }] } });
    });
    await page.locator("#villagerRows .villager-name").click();
    await page.locator("#villagerDetailCurrent").fill("17");
    await page.locator("#villagerCareerDetails > summary").click();
    await expect(page.locator("#villagerCareerProfession")).toHaveValue("librarian");
    await expect(page.locator("#villagerCareerTier")).toHaveValue("4");
    await expect(page.locator("#villagerCareerPreview")).toBeDisabled();
    await page.locator("#villagerCareerProfession").selectOption("unemployed");
    await expect(page.locator("#villagerCareerTier")).toBeDisabled();
    await expect(page.locator("#villagerCareerTier option:checked")).toHaveText("Keine Handelsstufe");
    await page.locator("#villagerCareerReset").click();
    await expect(page.locator("#villagerCareerProfession")).toHaveValue("librarian");
    await expect(page.locator("#villagerCareerTier")).toHaveValue("4");
    await page.locator("#villagerCareerProfession").selectOption("unemployed");
    await page.locator("#villagerCareerProfession").selectOption("librarian");
    await expect(page.locator("#villagerCareerTier")).toHaveValue("4");
    await expect(page.locator("#villagerCareerPreview")).toBeDisabled();
    await page.locator("#villagerCareerProfession").selectOption("farmer");
    await expect(page.locator("#villagerCareerTier")).toBeEnabled();
    await expect(page.locator("#villagerCareerTier")).toHaveValue("0");
    await page.locator("#villagerCareerTier").selectOption("4");
    await page.locator("#villagerCareerPreview").click();
    await expect(page.locator("#villagerPreviewRows")).toContainText("Bibliothekar · Meister");
    await expect(page.locator("#villagerPreviewRows")).toContainText("Farmer · Meister");
    await expect(page.locator("#villagerPreviewCareerNotes")).toContainText("verwirft die bisherigen Handelsangebote");
    expect(previews[0].changes).toEqual({ career: { profession: "farmer", trade_tier: 4 } });
    expect(previews[0].selection).toEqual([{ id: resident.id, revision: resident.revision }]);
    await page.locator("#villagerSave").click();
    await expect(page.locator("#villagerPreviewDialog")).toBeHidden();
    await expect(page.locator("#villagerDetailCurrent")).toHaveValue("17");
    await expect(page.locator("#villagerCareerPreview")).toBeDisabled();
    await page.locator("#villagerReviewPending").click();
    await expect(page.locator("#saveWorkflowPanel")).toContainText("Beruf und Handelsstufe");
    await expect(page.locator("#saveWorkflowPanel")).toContainText("Bibliothekar · Meister");
    await expect(page.locator("#saveWorkflowPanel")).toContainText("Farmer · Meister");
    expect(h.writes).toHaveLength(0);
    expect(errors).toEqual([]);
});

test("villager equipment shows seven stored empty slots as zero occupied in separate armor and hand groups", async ({ page }) => {
    const h = await openVillagerFixture(page, { equipment: villagerEquipmentFixture() });
    await page.locator('#villagerRows .villager-name[data-id="actor:a"]').click();
    const equipment = page.locator("#villagerEquipmentDetails");
    await expect(equipment.locator("summary")).toHaveText("Ausrüstung (0 belegt)");
    await equipment.locator("summary").click();
    await expect(equipment.locator('[data-equipment-group="Armor"] h4')).toHaveText("Rüstung (Armor)");
    await expect(equipment.getByRole("heading", { name: "Haupt- und Nebenhand" })).toBeVisible();
    await expect(equipment.locator('[data-equipment-group="Mainhand"] dt')).toHaveText("Haupthand");
    await expect(equipment.locator('[data-equipment-group="Offhand"] dt')).toHaveText("Nebenhand");
    await expect(equipment.locator("dd")).toHaveCount(7);
    for (const slot of await equipment.locator("dd").all()) await expect(slot).toHaveText("Leer");
    await expect(equipment.locator("form, input, select, textarea, [contenteditable='true']")).toHaveCount(0);
    expect(h.equipment.get("actor:a").total).toBe(7);
    expect(h.previews).toHaveLength(0);
    expect(h.writes).toHaveLength(0);
});

test("villager equipment counts the occupied hand and preserves an unknown extra armor slot", async ({ page }) => {
    const h = await openVillagerFixture(page, { equipment: villagerEquipmentFixture({ occupied: true, unknownExtra: true }) });
    await page.locator('#villagerRows .villager-name[data-id="actor:a"]').click();
    const equipment = page.locator("#villagerEquipmentDetails");
    await expect(equipment.locator("summary")).toHaveText("Ausrüstung (1 belegt, weitere unklar)");
    await equipment.locator("summary").click();
    await expect(equipment.locator('[data-equipment-group="Mainhand"] dd')).toContainText("minecraft:bread");
    await expect(equipment.locator('[data-equipment-group="Mainhand"] dd')).toContainText("1");
    const armor = equipment.locator('[data-equipment-group="Armor"]');
    await expect(armor.locator("dt")).toHaveCount(6);
    await expect(armor.locator("dd")).toHaveCount(6);
    await expect(armor.locator("dt").nth(4)).toHaveText("Zusatzslot (Body)");
    await expect(armor.locator("dt").last()).toHaveText("Zusätzlicher Rüstungsplatz 6");
    await expect(armor.locator("dd").last()).not.toHaveText("Leer");
    await expect(armor.locator("dd").last()).toContainText(/unbekannt|unlesbar|nicht.*lesbar/i);
    await expect(equipment.locator('[data-equipment-group="Offhand"] dd')).toHaveText("Leer");
    await expect(equipment.locator("form, input, select, textarea, [contenteditable='true']")).toHaveCount(0);
    expect(h.equipment.get("actor:a").slots).toHaveLength(8);
    expect(h.writes).toHaveLength(0);
});

for (const [width, locale] of [[1440, "de"], [390, "de"], [1440, "en"], [390, "en"]]) {
    test(`scan diagnostics identify grouped findings and open affected residents at ${width}px in ${locale}`, async ({ page }) => {
        const errors = collectBrowserErrors(page);
        await page.setViewportSize({ width, height: 1000 });
        const rows = Array.from({ length: 4 }, (_, index) => orphanVillagerFixture(index));
        const diagnostics = [{ code: "missing_actor", message: "Missing creature", actor: "0102030405060708" },
            ...rows.map(row => ({ code: "orphan_actor", message: row.issues[0].message, id: row.id }))];
        const h = await openVillagerFixture(page, { rows, locale, diagnostics });
        await setVillagerServerOnline(page);
        const panel = page.locator("#villagerDiagnostics"), summary = page.locator("#villagerDiagnosticsSummary");
        await expect(summary).toContainText("(5)");
        await expect(page.locator("#villagerDiagnosticList")).toBeEmpty();
        await summary.focus(); await summary.press("Enter");
        await expect(panel.locator(".villager-diagnostic-group")).toHaveCount(2);
        const orphans = panel.locator('[data-diagnostic-code="orphan_actor"]');
        await expect(orphans.locator("summary")).toHaveText(locale === "de" ? "Chunk-Zuordnung fehlt (4)" : "Chunk assignment missing (4)");
        await expect(orphans).toHaveJSProperty("open", false);
        await orphans.locator("summary").focus(); await orphans.locator("summary").press("Enter");
        await expect(orphans.locator(".villager-diagnostic-link")).toHaveCount(4);
        const target = orphans.locator('[data-id="actor:orphan-3"]');
        await expect(target).toContainText("Ohne Chunk 3");
        await expect(target).toContainText(rows[2].unique_id);
        await expect(target).toContainText("8 / 64 / -4");
        const missing = panel.locator('[data-diagnostic-code="missing_actor"]');
        await missing.locator("summary").click();
        await expect(missing).toContainText(locale === "de" ? "Ob es ein Dorfbewohner war" : "whether it was a villager");
        await expect(missing.locator("code")).toContainText("0102030405060708");
        await expect(missing.locator("button")).toHaveCount(0);
        await fs.mkdir(path.resolve(".tmp/output/playwright"), { recursive: true });
        await panel.screenshot({ path: path.resolve(`.tmp/output/playwright/scan-diagnostics-${width}-${locale}.png`) });
        await page.locator("#villagerSearch").fill("does not match a resident");
        await expect(orphans).toHaveJSProperty("open", true);
        await target.focus(); await target.press("Enter");
        await expect(page.locator("#villagerDetailTitle")).toHaveText("Ohne Chunk 3");
        await expect(page.locator("#villagerDetailTitle")).toBeInViewport();
        await expect(page.locator("#villagerDetailCurrent")).toBeDisabled();
        expect(h.details.at(-1).id).toBe("actor:orphan-3");
        await page.locator('[data-action="close-detail"]').click();
        await expect(target).toBeFocused();
        await expect(page.locator("#villagerSearch")).toHaveValue("does not match a resident");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
        expect(h.previews).toHaveLength(0);
        expect(h.writes).toHaveLength(0);
        expect(errors).toEqual([]);
    });
}

for (const filtered of [false, true]) {
    test(`scan diagnostics restore focus to the original group before and after an alias edit with filtered=${filtered}`, async ({ page }) => {
        const resident = { ...orphanVillagerFixture(0), name: "" };
        resident.issues.unshift({ code: "invalid_actor_index", message: "Der Chunk-Index enthält eine ungültige Referenz." });
        const diagnostics = resident.issues.map(issue => ({ ...issue, id: resident.id }));
        const h = await openVillagerFixture(page, { rows: [resident], diagnostics });
        await setVillagerServerOnline(page);
        await page.locator("#villagerDiagnosticsSummary").click();
        await expect(page.locator('[data-diagnostic-code="invalid_actor_index"]')).toHaveJSProperty("open", false);
        await page.locator('[data-diagnostic-code="orphan_actor"] > summary').click();
        if (filtered) await page.locator("#villagerSearch").fill("does not match a resident");
        const target = page.locator('[data-diagnostic-code="orphan_actor"] [data-action="diagnostic-detail"][data-id="actor:orphan-1"]');
        await target.click();
        await page.locator('[data-action="close-detail"]').click();
        await expect(target).toBeFocused();
        await target.click();
        await page.locator("#villagerAliasDetails > summary").click();
        await page.locator("#villagerAlias").fill("Leseecke");
        await page.locator("#villagerAliasSave").click();
        await expect(target).toContainText("Leseecke");
        await page.locator('[data-action="close-detail"]').click();
        await expect(target).toBeFocused();
        expect(h.preferencesWrites).toHaveLength(1);
        expect(h.previews).toHaveLength(0);
        expect(h.writes).toHaveLength(0);
    });
}

test("truncated scan diagnostics disclose the total and reset after a clean rescan", async ({ page }) => {
    const diagnostics = [{ code: "missing_actor", message: "Missing creature", actor: "0102030405060708" }];
    const diagnosticSummary = { diagnostic_count: 205, diagnostics_truncated: true };
    await openVillagerFixture(page, { locale: "en", diagnostics, diagnosticSummary });
    await expect(page.locator("#villagerDiagnosticsSummary")).toContainText("(205)");
    await page.locator("#villagerDiagnosticsSummary").click();
    await expect(page.locator("#villagerDiagnosticsTruncated")).toHaveText("The diagnostic display is limited; additional findings are not listed.");
    diagnostics.length = 0;
    Object.assign(diagnosticSummary, { diagnostic_count: 0, diagnostics_truncated: false });
    await page.locator("#villagerScan").click();
    await expect(page.locator("#villagerDiagnostics")).toBeHidden();
});

test("villager equipment and orphan notices explain all four missing chunk assignments without weakening write protection", async ({ page }) => {
    const healthy = { ...manyVillagers(1)[0], id: "actor:healthy", name: "Gesunder Bewohner", dimension: 0, inventory_editable: true };
    const rows = [healthy, ...Array.from({ length: 4 }, (_, index) => orphanVillagerFixture(index))];
    const h = await openVillagerFixture(page, { rows, equipment: villagerEquipmentFixture() });
    await expect(page.locator("#villagerRows .villager-orphan-badge")).toHaveCount(4);
    for (const badge of await page.locator("#villagerRows .villager-orphan-badge").all()) await expect(badge).toHaveText("Chunk-Zuordnung fehlt");
    await expect(page.locator('#villagerRows tr[data-villager-id="actor:healthy"] .villager-orphan-badge')).toHaveCount(0);
    await page.locator('#villagerRows .villager-name[data-id="actor:orphan-1"]').click();
    const notice = page.locator("#villagerIntegrityNotice");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("Chunk-Zuordnung fehlt");
    expect(await notice.evaluate(element => Boolean(element.compareDocumentPosition(document.getElementById("villagerDetailHealthForm")) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
    await expect(page.locator("#villagerDetailCurrent")).toBeDisabled();
    await expect(page.locator("#villagerDetailMax")).toBeDisabled();
    await expect(page.locator("#villagerDetailPreview")).toBeDisabled();
    await page.locator("#villagerInventoryDetails > summary").click();
    await expect(page.locator("#villagerInventoryFields")).toHaveJSProperty("disabled", true);
    await expect(page.locator("#villagerStockItem0, #villagerInventoryPreview")).toHaveCount(0);
    await page.locator("#villagerDetailTitle").press("Control+s");
    expect(h.previews).toHaveLength(0);
    await page.locator('#villagerRows .villager-name[data-id="actor:healthy"]').click();
    await expect(notice).toBeHidden();
    await expect(page.locator("#villagerDetailCurrent")).toBeEnabled();
    await page.locator("#villagerDetailCurrent").fill("18");
    await page.locator("#villagerDetailPreview").click();
    await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
    expect(h.previews[0].selection.map(row => row.id)).toEqual(["actor:healthy"]);
    expect(h.previews[0].changes).toEqual({ current_health: 18 });
    expect(h.writes).toHaveLength(0);
});

for (const [width, locale] of [[1440, "de"], [768, "en"], [320, "de"]]) {
    test(`villager equipment and orphan warnings fit studio at ${width}px in ${locale}`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width: 1440, height: 1050 });
        const h = await openVillagerFixture(page, { locale, rows: [orphanVillagerFixture(0)],
            equipment: villagerEquipmentFixture({ occupied: true, unknownExtra: true }) });
        await page.setViewportSize({ width, height: 1024 });
        await page.locator('#villagerRows .villager-name[data-id="actor:orphan-1"]').click();
        await expect(page.locator("#villagerIntegrityNotice")).toBeVisible();
        await page.locator("#villagerEquipmentDetails > summary").click();
        await expect(page.locator("#villagerEquipmentDetails > summary")).toContainText(locale === "en" ? "1 occupied" : "1 belegt");
        const groups = page.locator("[data-equipment-group]");
        await expect(groups).toHaveCount(3);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
        for (const group of await groups.all()) {
            const sizes = await group.evaluate(element => ({ width: element.clientWidth, scroll: element.scrollWidth }));
            expect(sizes.scroll).toBeLessThanOrEqual(sizes.width + 1);
        }
        await page.locator("#villagerEquipmentDetails").scrollIntoViewIfNeeded();
        const directory = process.env.MCBE_MAP_QA_DIR;
        if (directory) await fs.mkdir(directory, { recursive: true });
        await page.locator("#villagerEquipmentDetails").screenshot({ path: directory ? path.join(directory, `villager-equipment-studio-${width}.png`) : testInfo.outputPath(`villager-equipment-studio-${width}.png`) });
        await page.locator("#villagerIntegrityNotice").scrollIntoViewIfNeeded();
        await page.locator("#villagerDetail").screenshot({ path: directory ? path.join(directory, `villager-orphan-studio-${width}.png`) : testInfo.outputPath(`villager-orphan-studio-${width}.png`) });
        expect(h.writes).toHaveLength(0);
    });
}

test("villager stock saves only edited slots and preserves separate health and alias drafts in both directions", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    const h = await openVillagerFixture(page);
    await openVillagerStock(page);
    await page.locator("#villagerDetailCurrent").fill("18");
    await page.locator("#villagerAliasDetails > summary").click();
    await page.locator("#villagerAlias").fill("Noch offen");
    await page.locator("#villagerStockCount0").fill("9");
    await page.locator("#villagerStockItem1").selectOption("");
    await expect(page.locator("#villagerStockCount1")).toBeDisabled();
    await page.locator("#villagerStockItem2").selectOption("minecraft:wheat_seeds");
    await expect(page.locator("#villagerStockCount2")).toHaveValue("1");
    await page.locator("#villagerStockCount2").fill("64");
    await page.locator("#villagerStockCount2").press("Control+s");
    await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
    expect(h.previews[0].changes).toEqual({ inventory: [
        { slot: 0, item: { name: "minecraft:bread", count: 9 } }, { slot: 1, item: null },
        { slot: 2, item: { name: "minecraft:wheat_seeds", count: 64 } },
    ] });
    expect(h.previews[0].selection.map(row => row.id)).toEqual(["actor:a"]);
    await expect(page.locator("#villagerPreviewRows")).toContainText("Vorräte");
    await expect(page.locator("#villagerPreviewRows td").nth(1)).toContainText("3 × Brot");
    await expect(page.locator("#villagerPreviewRows td").nth(2)).toContainText("64 × Weizensamen");
    await saveVillagers(page);
    await expect(page.locator("#villagerPreviewDialog")).toBeHidden();
    await expect(page.locator("#villagerInventoryDirty")).toBeHidden();
    await expect(page.locator("#villagerStockCount0")).toHaveValue("9");
    await expect(page.locator("#villagerStockItem1")).toHaveValue("");
    await expect(page.locator("#villagerStockCount2")).toHaveValue("64");
    await expect(page.locator("#villagerDetailCurrent")).toHaveValue("18");
    await expect(page.locator("#villagerDetailDirty")).toBeVisible();
    await expect(page.locator("#villagerAlias")).toHaveValue("Noch offen");
    expect(h.rows[0].health.current).toBe(12);
    expect(h.inventories.get("actor:a").slots[0].item.count).toBe(9);
    await page.locator("#villagerStockCount0").fill("10");
    await page.locator("#villagerDetailCurrent").press("Control+s");
    await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
    expect(h.previews[1].changes).toEqual({ current_health: 18 });
    await saveVillagers(page);
    await expect(page.locator("#villagerPreviewDialog")).toBeHidden();
    await expect(page.locator("#villagerDetailDirty")).toBeHidden();
    await expect(page.locator("#villagerStockCount0")).toHaveValue("10");
    await expect(page.locator("#villagerInventoryDirty")).toBeVisible();
    await expect(page.locator("#villagerAlias")).toHaveValue("Noch offen");
    expect(h.rows[0].health.current).toBe(18);
    expect(h.inventories.get("actor:a").slots[0].item.count).toBe(9);
    expect(h.writes).toHaveLength(2);
    expect(h.preferencesWrites).toHaveLength(0);
    expect(errors).toEqual([]);
});

test("villager stock rejects invalid quantities and keeps protected slots outside the editable form", async ({ page }) => {
    const rows = manyVillagers(1).map(row => ({ ...row, inventory: villagerInventoryFixture({ protectedSlot: true }) }));
    const h = await openVillagerFixture(page, { rows });
    await openVillagerStock(page, rows[0].id);
    await expect(page.locator("#villagerStockItem7, #villagerStockCount7")).toHaveCount(0);
    await expect(page.locator(".villager-stock-protected")).toContainText("minecraft:diamond");
    await expect(page.locator(".villager-stock-protected")).toContainText("Geschützter Inhalt");
    const count = page.locator("#villagerStockCount0");
    for (const invalid of ["0", "65", "1.5", ""]) {
        await count.fill(invalid);
        await count.press("Control+s");
        await expect(page.locator("#villagerStatus")).toContainText("ganze Anzahl zwischen 1 und 64");
        await expect(page.locator("#villagerPreviewDialog")).toBeHidden();
        expect(h.previews).toHaveLength(0);
    }
    await count.fill("");
    await count.press("-");
    expect(await count.evaluate(input => input.validity.badInput)).toBe(true);
    await count.press("Control+s");
    expect(h.previews).toHaveLength(0);
    await page.locator("#villagerInventoryReset").click();
    await expect(count).toHaveValue("3");
    await expect(page.locator("#villagerInventoryDirty")).toBeHidden();
    await page.locator("#villagerStockItem2").selectOption("minecraft:carrot");
    await page.locator("#villagerStockItem2").selectOption("");
    await expect(page.locator("#villagerStockCount2")).toBeDisabled();
    await expect(page.locator("#villagerInventoryDirty")).toBeHidden();
    await count.fill("4");
    await page.locator("#villagerInventoryPreview").click();
    await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
    expect(h.previews[0].changes.inventory).toEqual([{ slot: 0, item: { name: "minecraft:bread", count: 4 } }]);
    expect(h.writes).toHaveLength(0);
});

test("villager stock draft survives a health save when its refreshed slot becomes protected", async ({ page }) => {
    const h = await openVillagerFixture(page);
    await openVillagerStock(page);
    await page.locator("#villagerStockCount0").fill("9");
    await page.locator("#villagerDetailCurrent").fill("18");
    await page.route("**/api/workspace/save", async route => {
        const slot = h.inventories.get("actor:a").slots[0];
        slot.editable = false;
        slot.reason = "Geschützter Inhalt bleibt unverändert.";
        await route.fallback();
    });
    await page.locator("#villagerDetailPreview").click();
    await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
    await saveVillagers(page);
    await expect(page.locator("#villagerPreviewDialog")).toBeHidden();
    await expect(page.locator("#villagerStale")).toBeVisible();
    await expect(page.locator("#villagerStockCount0")).toHaveValue("9");
    await expect(page.locator("#villagerStockCount0")).toBeDisabled();
    await expect(page.locator("#villagerInventoryDirty")).toBeVisible();
    await expect(page.locator("#villagerInventoryPreview")).toBeDisabled();
    expect(h.writes).toHaveLength(1);
    expect(h.rows[0].health.current).toBe(18);
    expect(h.inventories.get("actor:a").slots[0].item.count).toBe(3);
});

test("villager stock drafts require discard before closing or changing the inspected resident", async ({ page }) => {
    const h = await openVillagerFixture(page);
    await openVillagerStock(page);
    await page.locator("#villagerStockCount0").fill("9");
    await page.locator('#villagerRows .villager-name[data-id="actor:b"]').click();
    await expect(page.locator("#confirmOverlay")).toBeVisible();
    await page.locator("#confirmCancel").click();
    await expect(page.locator("#villagerDetailTitle")).toHaveText("Bücherwart");
    await expect(page.locator("#villagerStockCount0")).toHaveValue("9");
    await page.locator('#villagerDetail [data-action="close-detail"]').click();
    await page.locator("#confirmCancel").click();
    await expect(page.locator("#villagerInventoryDirty")).toBeVisible();
    await page.locator('#villagerRows .villager-name[data-id="actor:b"]').click();
    await page.locator("#confirmOk").click();
    await expect(page.locator("#villagerDetailTitle")).toHaveText("Rüdiger");
    await openVillagerStock(page);
    await expect(page.locator("#villagerStockCount0")).toHaveValue("3");
    await page.locator("#villagerStockCount0").fill("8");
    await page.locator('#villagerDetail [data-action="close-detail"]').click();
    await page.locator("#confirmOk").click();
    await expect(page.locator("#villagerDetail")).toBeHidden();
    expect(h.writes).toHaveLength(0);
});

test("leaving a delayed villager stock preview cancels it while keeping the draft", async ({ page }) => {
    const h = await openVillagerFixture(page);
    let release, started, completed, readId;
    const held = new Promise(resolve => { release = resolve; });
    const begun = new Promise(resolve => { started = resolve; });
    const finished = new Promise(resolve => { completed = resolve; });
    const cancellations = [];
    await page.route("**/api/world_reads/*", route => {
        if (route.request().method() !== "DELETE" || !route.request().url().endsWith(readId)) return route.fallback();
        cancellations.push(readId);
        return route.fulfill({ json: { success: true, read_id: readId, cancelled: true } });
    });
    await page.route("**/api/villagers/preview", async route => {
        readId = route.request().headers()["x-mcbe-read-id"];
        started();
        await held;
        try { await route.fulfill({ json: { success: true, rows: [], change_count: 1, preview_token: "obsolete-stock-preview" } }); }
        finally { completed(); }
    });
    try {
        await openVillagerStock(page);
        await page.locator("#villagerStockCount0").fill("9");
        await page.locator("#villagerInventoryPreview").click();
        await begun;
        await page.locator('.layout-context-chip[data-workflow-view="world"]').click();
        await page.locator('.app-workflow-nav [data-workflow-view="villagers"]').click();
        await expect.poll(() => cancellations).toEqual([readId]);
        release();
        await finished;
        await expect(page.locator("#villagerPreviewDialog")).toBeHidden();
        await expect(page.locator("#villagerStockCount0")).toHaveValue("9");
        await expect(page.locator("#villagerInventoryDirty")).toBeVisible();
        await expect(page.locator("#villagerInventoryPreview")).toBeEnabled();
        expect(h.writes).toHaveLength(0);
    } finally { release(); }
});

for (const readOnly of [true, false]) {
    test(`villager stock remains protected when ${readOnly ? "the viewer is read-only" : "the scan becomes stale"}`, async ({ page }) => {
        const h = await openVillagerFixture(page, { readOnly });
        await openVillagerStock(page);
        if (!readOnly) {
            await page.locator("#villagerStockCount0").fill("9");
            await page.evaluate(() => renderServerStatus({ write_gate: { allowed: false, server_status: { status: "online" },
                server_guard_token: "stock-new-server-state", server_guard_epoch: 2 }, server_guard_token: "stock-new-server-state", server_guard_epoch: 2 }));
            await expect(page.locator("#villagerStockCount0")).toHaveValue("9");
            await expect(page.locator("#villagerInventoryDirty")).toBeVisible();
        }
        await expect(page.locator("#villagerInventoryFields")).toHaveJSProperty("disabled", true);
        await expect(page.locator("#villagerStockItem0")).toBeDisabled();
        await expect(page.locator("#villagerStockCount0")).toBeDisabled();
        await expect(page.locator("#villagerInventoryPreview")).toBeDisabled();
        await page.locator("#villagerDetailTitle").press("Control+s");
        expect(h.previews).toHaveLength(0);
        expect(h.writes).toHaveLength(0);
    });
}

for (const [width, locale] of [[1440, "de"], [768, "en"], [320, "de"]]) {
    test(`villager stock editor fits studio at ${width}px in ${locale}`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width: 1440, height: 1050 });
        const h = await openVillagerFixture(page, { locale });
        await page.setViewportSize({ width, height: 1024 });
        await openVillagerStock(page);
        await expect(page.locator("#villagerInventoryDetails > summary")).toContainText(locale === "en" ? "Supplies" : "Vorräte");
        await page.locator("#villagerStockCount0").fill("4");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
        const rows = await page.locator(".villager-stock-row").evaluateAll(elements => elements.map(element => ({
            width: element.clientWidth, scroll: element.scrollWidth,
            bounds: Array.from(element.querySelectorAll("input,select")).map(control => {
                const rect = control.getBoundingClientRect(); return { left: rect.left, right: rect.right };
            }),
        })));
        for (const row of rows) {
            expect(row.scroll).toBeLessThanOrEqual(row.width + 1);
            for (const bounds of row.bounds) { expect(bounds.left).toBeGreaterThanOrEqual(0); expect(bounds.right).toBeLessThanOrEqual(width + 1); }
        }
        await page.locator("#villagerInventoryDetails").scrollIntoViewIfNeeded();
        const directory = process.env.MCBE_MAP_QA_DIR;
        if (directory) await fs.mkdir(directory, { recursive: true });
        await page.locator("#villagerInventoryDetails").screenshot({ path: directory ? path.join(directory, `villager-stock-studio-${width}.png`) : testInfo.outputPath(`villager-stock-studio-${width}.png`) });
        await page.locator("#villagerInventoryPreview").click();
        await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
        await expect(page.locator("#villagerPreviewRows")).toContainText(locale === "en" ? "4 × Bread" : "4 × Brot");
        await page.locator("#villagerPreviewCancel").click();
        await expect(page.locator("#villagerInventoryDirty")).toBeVisible();
        expect(h.writes).toHaveLength(0);
    });
}

test("villager detail actions stay stable when the pointer rests at their bottom edge", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1050 });
    await openVillagerFixture(page);
    await page.setViewportSize({ width: 320, height: 1024 });
    await openVillagerStock(page);
    await page.locator("#villagerStockCount0").fill("4");
    const preview = page.locator("#villagerInventoryPreview");
    await preview.scrollIntoViewIfNeeded();
    const bounds = await preview.boundingBox();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height - 0.25);
    const tops = await preview.evaluate(element => new Promise(resolve => {
        const samples = [];
        const sample = () => {
            samples.push(element.getBoundingClientRect().top);
            if (samples.length < 30) requestAnimationFrame(sample);
            else resolve(samples);
        };
        requestAnimationFrame(sample);
    }));
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(0.1);
    await preview.click();
    await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
    await expect(page.locator("#villagerPreviewRows")).toContainText("4 × Brot");
});

test("villager details, aliases, regions and map are usable in studio", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1050 });
    const errors = collectBrowserErrors(page);
    const h = await openVillagerFixture(page);
    await page.locator('.villager-name[data-id="actor:a"]').click();
    await expect(page.locator("#villagerDetail")).toBeVisible();
    await expect(page.locator("#villagerDetailMax")).toBeVisible();
    await expect(page.locator("#villagerTechnicalDetails")).toHaveJSProperty("open", false);
    await page.locator("#villagerDetail summary").filter({ hasText: "Handelsangebote" }).click();
    await expect(page.locator(".villager-trades")).toContainText("minecraft:emerald");
    await page.locator("#villagerTechnicalDetails > summary").click();
    await expect(page.locator("#villagerTechnicalDetails")).toContainText("-9007199254740993");
    await page.locator("#villagerDetail summary").filter({ hasText: "Rohdaten" }).click();
    await expect(page.locator(".villager-nbt")).toContainText("<img src=x onerror=alert(1)>");
    await expect(page.locator(".villager-nbt img")).toHaveCount(0);
    await page.locator("#villagerAliasDetails > summary").click();
    await page.locator("#villagerAlias").fill("Handelsmeister");
    await page.locator("#villagerAliasSave").click();
    await expect(page.locator("#villagerDetailTitle")).toHaveText("Bücherwart");
    await expect(page.locator('tr[data-villager-id="actor:a"]')).toContainText("Editor-Alias: Handelsmeister");
    await page.locator("#villagerRegionsToggle").click();
    await expect(page.locator("#villagerRegionsToggle")).toHaveAttribute("aria-expanded", "true");
    await page.locator("#villagerRegionName").fill("Hauptdorf");
    await page.locator("#villagerRegionCoordinates > summary").click();
    for (const [field, value] of Object.entries({ MinX: "-20", MaxX: "20", MinZ: "-20", MaxZ: "20" })) {
        await page.locator(`#villagerRegion${field}`).fill(value);
    }
    await page.locator("#villagerRegionSave").click();
    await expect(page.locator("#villagerRegionList")).toContainText("Hauptdorf");
    await expect(page.locator("#villagerRegionList")).toContainText("1 Bewohner");
    await page.locator("#villagerRegion").selectOption({ label: "Hauptdorf" });
    await expect(page.locator("#villagerRows tr")).toHaveCount(1);
    await page.locator("#villagerMapToggle").click();
    await expect(page.locator("#villagerMapToggle")).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(".villager-map-point")).toHaveCount(1);
    await page.locator(".villager-map-point").click();
    await expect(page.locator("#villagerDetailTitle")).toBeFocused();
    await expect(page.locator("#villagerDetailTitle")).toBeInViewport();
    await page.locator('#villagerDetail [data-action="close-detail"]').click();
    await expect(page.locator(".villager-map-point")).toBeFocused();
    await expect(page.locator(".villager-map-point")).toBeInViewport();
    expect(h.preferencesWrites).toHaveLength(2);
    expect(h.writes).toHaveLength(0);
    expect(errors).toEqual([]);
});

for (const width of [320, 390, 768]) {
    test(`villager list and inspector remain readable without page overflow in studio at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width: 1440, height: 1050 });
        await openVillagerFixture(page);
        await page.setViewportSize({ width, height: 844 });
        const row = page.locator('#villagerRows tr[data-villager-id="actor:a"]');
        await row.scrollIntoViewIfNeeded();
        const visibleText = await row.innerText();
        expect(visibleText).toContain("Bibliothekar");
        expect(visibleText).toContain("Meister");
        expect(visibleText).toMatch(/10\s*\/\s*64\s*\/\s*-10/);
        expect(visibleText).toMatch(/12\s*\/\s*20/);
        const sizing = await page.locator(".villager-table-scroll").evaluate(element => ({
            pageWidth: document.documentElement.scrollWidth, viewportWidth: window.innerWidth,
            tableWidth: element.scrollWidth, viewport: element.clientWidth,
        }));
        expect(sizing.pageWidth).toBeLessThanOrEqual(sizing.viewportWidth + 1);
        if (width <= 640) expect(sizing.tableWidth).toBeLessThanOrEqual(sizing.viewport + 1);
        await row.locator(".villager-name").click();
        await expect(page.locator("#villagerDetailTitle")).toHaveText("Bücherwart");
        await expect(page.locator("#villagerDetailMax")).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    });
}

function mapVillagers() {
    return manyVillagers(5).map((row, index) => ({ ...row, dimension: 0,
        position: { x: [-80, -20, 0, 20, 80][index], y: 64, z: [-80, -20, 0, 20, 80][index] } }));
}

async function mapAreaPoint(page, x, y) {
    const map = page.locator("#villagerMap");
    await map.scrollIntoViewIfNeeded();
    const box = await map.boundingBox();
    return { x: box.x + box.width * x, y: box.y + box.height * y };
}

async function dragMapArea(page, start = [.3, .3], end = [.7, .7]) {
    await page.locator("#villagerMapSelectArea").click();
    const a = await mapAreaPoint(page, ...start), b = await mapAreaPoint(page, ...end);
    await page.mouse.move(a.x, a.y); await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 8 }); await page.mouse.up();
}

for (const width of [1440, 390]) {
    test(`villager map rectangle replaces selection and creates a compact region at ${width}px`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width, height: 1050 });
        const errors = collectBrowserErrors(page);
        const rows = mapVillagers();
        rows.push({ ...rows[2], id: "other-dimension", dimension: 1 });
        const h = await openVillagerFixture(page, { rows });
        await page.locator('#villagerRows tr[data-villager-id="actor:resident-1"] input[type="checkbox"]').check();
        await page.locator("#villagerMapToggle").click();
        await dragMapArea(page);
        await expect(page.locator("#villagerSelectionInfo")).toContainText("3 markiert");
        await expect(page.locator("#villagerRows input:checked")).toHaveCount(3);
        await expect(page.locator("#villagerMapMarkers .selected").first()).toBeVisible();
        await expect(page.locator('.villager-map-point[data-id="actor:resident-1"]')).not.toHaveClass(/selected/);
        await expect(page.locator("#villagerMapSelectArea")).toHaveAttribute("aria-pressed", "false");
        expect(h.details).toHaveLength(0);
        await mapScreenshot(page, testInfo, `villager-map-area-${width}.png`);
        await page.locator("#villagerRegionsToggle").click();
        await expect(page.locator("#villagerRegionCoordinates")).toHaveJSProperty("open", false);
        await expect(page.locator("#villagerRegionList")).toBeHidden();
        await page.locator("#villagerRegionUseSelection").click();
        await page.locator("#villagerRegionName").fill("Kartenauswahl");
        await expect(page.locator("#villagerRegionBounds")).toContainText("X -20 … 20 · Z -20 … 20");
        await expect(page.locator("#villagerRegionCoordinates")).toHaveJSProperty("open", false);
        const directory = process.env.MCBE_MAP_QA_DIR;
        if (directory) await fs.mkdir(directory, { recursive: true });
        await page.locator("#villagerRegionsPanel").screenshot({ path: directory ? path.join(directory, `villager-region-${width}.png`) : testInfo.outputPath(`villager-region-${width}.png`) });
        await page.locator("#villagerRegionSave").click();
        await expect(page.locator("#villagerRegionList")).toContainText("Kartenauswahl");
        expect(h.preferencesWrites.at(-1).regions).toEqual([expect.objectContaining({ name: "Kartenauswahl", dimension: 0, min_x: -20, max_x: 20, min_z: -20, max_z: 20 })]);
        expect(h.writes).toHaveLength(0);
        expect(errors).toEqual([]);
    });
}

test("villager map two-corner selection respects filters and cancels without changing the selection", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1050 });
    const h = await openVillagerFixture(page, { rows: mapVillagers() });
    await page.locator("#villagerProfession").selectOption("farmer");
    await page.locator("#villagerMapToggle").click();
    const toggle = page.locator("#villagerMapSelectArea"), map = page.locator("#villagerMap"), box = page.locator("#villagerMapSelection");
    await toggle.click();
    let a = await mapAreaPoint(page, .02, .02), b = await mapAreaPoint(page, .98, .98);
    await page.mouse.click(a.x, a.y);
    await expect(box).toBeVisible();
    await page.mouse.click(b.x, b.y);
    await expect(page.locator(".villager-map-point.selected")).toHaveCount(2);
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    a = await mapAreaPoint(page, .3, .3);
    await page.mouse.click(a.x, a.y);
    await map.press("Escape");
    await expect(box).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator(".villager-map-point.selected")).toHaveCount(2);
    await toggle.click();
    await page.mouse.click(a.x, a.y);
    await page.locator("#villagerMapZoomIn").click();
    await expect(box).toBeHidden();
    await page.locator("#villagerMapDimension").selectOption("1");
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await page.locator("#villagerMapDimension").selectOption("0");
    await toggle.click();
    await page.locator("#villagerMapToggle").click();
    await page.locator("#villagerMapToggle").click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator(".villager-map-point.selected")).toHaveCount(2);
    expect(h.details).toHaveLength(0);
    expect(h.writes).toHaveLength(0);
});

test("villager map selects only members inside the rectangle and regroups filtered residents", async ({ page }) => {
    const rows = manyVillagers(2).map((row, i) => ({ ...row, dimension: 0, position: { x: i - .5, y: 64, z: 0 } }));
    const h = await openVillagerFixture(page, { rows });
    await page.locator("#villagerMapToggle").click();
    const cluster = page.locator(".villager-map-cluster");
    await expect(cluster).toHaveText("2");
    // Both residents share one marker, but the rectangle ends between them.
    await dragMapArea(page, [.3, .3], [.5, .7]);
    await expect(page.locator('#villagerRows input[data-id="actor:resident-1"]')).toBeChecked();
    await expect(page.locator('#villagerRows input[data-id="actor:resident-2"]')).not.toBeChecked();
    await expect(cluster).toHaveClass(/selected/);
    await page.locator("#villagerProfession").selectOption("farmer");
    await expect(cluster).toHaveCount(0);
    await expect(page.locator(".villager-map-point")).toHaveAttribute("data-id", rows[1].id);
    await expect(page.locator(".villager-map-point")).not.toHaveClass(/selected/);
    await page.locator("#villagerResetFilters").click();
    await expect(cluster).toHaveText("2");
    await expect(cluster).toHaveClass(/selected/);
    expect(h.scans).toHaveLength(1);
    expect(h.writes).toHaveLength(0);
});

test("villager map counts every member of a group and preserves selection above the edit limit", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1050 });
    const rows = manyVillagers(1001).map(row => ({ ...row, dimension: 0, position: { x: 0, y: 64, z: 0 } }));
    const h = await openVillagerFixture(page, { rows });
    await page.locator('#villagerRows tr[data-villager-id="actor:resident-1"] input[type="checkbox"]').check();
    await page.locator("#villagerMapToggle").click();
    const cluster = page.locator(".villager-map-cluster");
    await expect(cluster).toHaveText("1001");
    await expect(cluster).toHaveClass(/selected/);
    await dragMapArea(page);
    await expect(page.locator("#villagerStatus")).toContainText("höchstens 1000");
    await expect(page.locator("#villagerSelectionInfo")).toHaveText("1 markiert");
    await expect(page.locator('#villagerRows input[data-id="actor:resident-1"]')).toBeChecked();
    await expect(cluster).toHaveClass(/selected/);
    expect(h.details).toHaveLength(0);
    expect(h.writes).toHaveLength(0);
});

for (const width of [1440, 390]) {
    test(`villager map dimensions and player details keep card height stable at ${width}px`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width, height: 1050 });
        const rows = mapVillagers();
        // Keep the resident at the player's coordinates separate from nearby
        // residents even on a narrow phone. The click must offer both records.
        rows[1].position.x = -40;
        rows[3].position.x = 40;
        const h = await openVillagerFixture(page, { rows, withPlayer: true });
        h.mapPlayers[0].label = "player_server_long-technical-identifier-without-a-display-name";
        await page.locator("#villagerMapToggle").click();
        const panel = page.locator("#villagerMapPanel"), tooltip = page.locator("#villagerMapPlayerTooltip");
        const height = (await panel.boundingBox()).height;
        await expect(tooltip).toBeHidden();
        await page.locator(".villager-map-player").click();
        await expect(page.locator("#villagerMapChoicesList button")).toHaveCount(2);
        await page.locator("#villagerMapChoicesList button").filter({ hasText: "player_server_" }).click();
        await expect(tooltip).toBeVisible();
        expect((await panel.boundingBox()).height).toBeCloseTo(height, 0);
        const mapBox = await page.locator("#villagerMap").boundingBox(), tipBox = await tooltip.boundingBox();
        const zoomBox = await page.locator(".villager-map-zoom").boundingBox();
        if (width >= 1000) expect(mapBox.width).toBeGreaterThan(800);
        expect(zoomBox.y + zoomBox.height).toBeLessThanOrEqual(mapBox.y);
        expect(tipBox.x).toBeGreaterThanOrEqual(mapBox.x);
        expect(tipBox.x + tipBox.width).toBeLessThanOrEqual(mapBox.x + mapBox.width);
        for (const dimension of ["1", "2", "0"]) {
            await page.locator("#villagerMapDimension").selectOption(dimension);
            expect((await panel.boundingBox()).height).toBeCloseTo(height, 0);
            await expect(tooltip).toBeHidden();
        }
        await mapScreenshot(page, testInfo, `villager-map-stable-${width}.png`);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
}

test("compact region form reveals invalid coordinates and keeps manual entry available", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    const h = await openVillagerFixture(page);
    await page.locator("#villagerRegionsToggle").click();
    await page.locator("#villagerRegionName").fill("Manuell");
    await page.locator("#villagerRegionSave").click();
    await expect(page.locator("#villagerRegionCoordinates")).toHaveJSProperty("open", true);
    await expect(page.locator("#villagerRegionMinX")).toBeFocused();
    expect(h.preferencesWrites).toHaveLength(0);
    for (const [field, value] of Object.entries({ MinX: "0", MaxX: "10", MinZ: "0", MaxZ: "10", MinY: "60", MaxY: "70" })) {
        await page.locator(`#villagerRegion${field}`).fill(value);
    }
    await page.locator("#villagerRegionCoordinates > summary").click();
    await expect(page.locator("#villagerRegionBounds")).toContainText("Y 60 … 70");
    await page.locator("#villagerRegionSave").click();
    await expect(page.locator("#villagerRegionList")).toContainText("Manuell");
    expect(h.preferencesWrites[0].regions[0]).toMatchObject({ min_y: 60, max_y: 70 });
    expect(errors).toEqual([]);
});

for (const invalid of ["reversed", "partial-height"]) {
    test(`compact region validation reveals ${invalid} bounds beside the form`, async ({ page }) => {
        const h = await openVillagerFixture(page);
        await page.locator("#villagerRegionsToggle").click();
        await page.locator("#villagerRegionName").fill("Prüfdorf");
        await page.locator("#villagerRegionCoordinates > summary").click();
        for (const [field, value] of Object.entries({ MinX: invalid === "reversed" ? "20" : "0", MaxX: "10", MinZ: "0", MaxZ: "10" })) {
            await page.locator(`#villagerRegion${field}`).fill(value);
        }
        if (invalid === "partial-height") await page.locator("#villagerRegionMinY").fill("60");
        await page.locator("#villagerRegionCoordinates > summary").click();
        await page.locator("#villagerRegionSave").click();
        await expect(page.locator("#villagerRegionError")).toContainText(invalid === "reversed" ? "kleinste Koordinate" : "zwei gültige Koordinaten");
        await expect(page.locator("#villagerRegionCoordinates")).toHaveJSProperty("open", true);
        await expect(page.locator("#villagerRegionName")).toHaveValue("Prüfdorf");
        expect(h.preferencesWrites).toHaveLength(0);
        await page.locator(invalid === "reversed" ? "#villagerRegionMinX" : "#villagerRegionMaxY").fill(invalid === "reversed" ? "0" : "70");
        await expect(page.locator("#villagerRegionError")).toBeHidden();
        await page.locator("#villagerRegionSave").click();
        await expect(page.locator("#villagerRegionList")).toContainText("Prüfdorf");
    });
}

for (const focusElsewhere of [false, true]) {
    test(`compact region keyboard save ${focusElsewhere ? "preserves a new focus chosen while saving" : "restores a visible focus after collapsing coordinates"}`, async ({ page }) => {
        await openVillagerFixture(page);
        let release;
        const waiting = new Promise(resolve => { release = resolve; });
        await page.route("**/api/villagers/preferences", async route => { await waiting; await route.fallback(); });
        await page.locator("#villagerRegionsToggle").click();
        await page.locator("#villagerRegionName").fill("Tastaturdorf");
        await page.locator("#villagerRegionCoordinates > summary").click();
        for (const [field, value] of Object.entries({ MinX: "0", MaxX: "10", MinZ: "0", MaxZ: "10", MinY: "60", MaxY: "70" })) {
            await page.locator(`#villagerRegion${field}`).fill(value);
        }
        await page.locator("#villagerRegionMaxY").press("ControlOrMeta+s");
        await expect(page.locator("#villagerRegionName")).toBeDisabled();
        if (focusElsewhere) await page.locator("#villagerSearch").focus();
        release();
        await expect(page.locator("#villagerRegionList")).toContainText("Tastaturdorf");
        await expect(page.locator("#villagerRegionCoordinates")).toHaveJSProperty("open", false);
        await expect(page.locator(focusElsewhere ? "#villagerSearch" : "#villagerRegionName")).toBeFocused();
    });
}

for (const command of ["wheel", "Home", "ArrowRight"]) {
    test(`villager map ${command} cancels a held rectangle without a later camera jump`, async ({ page }) => {
        await page.setViewportSize({ width: 1440, height: 1050 });
        const h = await openVillagerFixture(page, { rows: mapVillagers() });
        await page.locator("#villagerMapToggle").click();
        await page.locator("#villagerMapSelectArea").click();
        const a = await mapAreaPoint(page, .3, .3), b = await mapAreaPoint(page, .7, .7);
        await page.mouse.move(a.x, a.y); await page.mouse.down();
        await page.mouse.move(b.x, b.y, { steps: 8 });
        await expect(page.locator("#villagerMapSelection")).toBeVisible();
        if (command === "wheel") await page.mouse.wheel(0, -150);
        else await page.keyboard.press(command);
        await expect(page.locator("#villagerMapSelection")).toBeHidden();
        const coordinates = await page.locator("#villagerMapCoordinates").textContent();
        await page.mouse.move(b.x + 1, b.y + 1);
        await expect(page.locator("#villagerMapCoordinates")).toHaveText(coordinates);
        await page.mouse.up();
        await expect(page.locator(".villager-map-point.selected")).toHaveCount(0);
        expect(h.details).toHaveLength(0);
        await page.locator("#villagerMap").press("Escape");
        await page.locator("#villagerMapFit").click();
        await dragMapArea(page);
        await expect(page.locator(".villager-map-point.selected")).toHaveCount(3);
    });
}

test("villager map cancels an unfinished area when leaving the workspace", async ({ page }) => {
    const h = await openVillagerFixture(page, { rows: mapVillagers(), withPlayer: true });
    await page.locator("#villagerMapToggle").click();
    await page.locator("#villagerMapSelectArea").click();
    const a = await mapAreaPoint(page, .3, .3);
    await page.mouse.click(a.x, a.y);
    await expect(page.locator("#villagerMapSelection")).toBeVisible();
    await page.locator('.app-workflow-nav [data-workflow-view="player-edit"]').click();
    await page.locator('.app-workflow-nav [data-workflow-view="villagers"]').click();
    await expect(page.locator("#villagerMapSelectArea")).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator("#villagerMapSelection")).toBeHidden();
    await expect(page.locator(".villager-map-point.selected")).toHaveCount(0);
    expect(h.writes).toHaveLength(0);
});

async function mapPointCenter(locator) {
    const bounds = await locator.boundingBox();
    expect(bounds).not.toBeNull();
    return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
}

async function mapScreenshot(page, testInfo, filename) {
    const directory = process.env.MCBE_MAP_QA_DIR;
    if (directory) await fs.mkdir(directory, { recursive: true });
    await page.locator("#villagerMapPanel").screenshot({
        path: directory ? path.join(directory, filename) : testInfo.outputPath(filename),
    });
}

test("villager map mouse zoom anchors the pointed location and dragging does not open a resident", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1050 });
    const errors = collectBrowserErrors(page);
    const h = await openVillagerFixture(page, { rows: mapVillagers() });
    await page.locator("#villagerMapToggle").click();
    const map = page.locator("#villagerMap");
    await map.scrollIntoViewIfNeeded();
    const anchor = map.locator('[data-id="actor:resident-2"]');
    const center = map.locator('[data-id="actor:resident-3"]');
    const originalAnchor = await mapPointCenter(anchor);
    const originalCenter = await mapPointCenter(center);
    const scrollBefore = await page.evaluate(() => window.scrollY);
    await page.mouse.move(originalAnchor.x, originalAnchor.y);
    await page.mouse.wheel(0, -240);
    await expect.poll(async () => (await mapPointCenter(center)).x - (await mapPointCenter(anchor)).x)
        .toBeGreaterThan((originalCenter.x - originalAnchor.x) * 1.15);
    const anchored = await mapPointCenter(anchor);
    expect(Math.abs(anchored.x - originalAnchor.x)).toBeLessThan(1.5);
    expect(Math.abs(anchored.y - originalAnchor.y)).toBeLessThan(1.5);
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);

    await page.locator("#villagerMapFit").click();
    const beforeDrag = await mapPointCenter(center);
    await page.mouse.move(beforeDrag.x, beforeDrag.y);
    await page.mouse.down();
    await page.mouse.move(beforeDrag.x + 36, beforeDrag.y + 24, { steps: 6 });
    await page.mouse.up();
    const afterDrag = await mapPointCenter(center);
    expect(afterDrag.x - beforeDrag.x).toBeCloseTo(36, 0);
    expect(afterDrag.y - beforeDrag.y).toBeCloseTo(24, 0);
    expect(h.details).toHaveLength(0);
    await expect(page.locator("#villagerDetail")).toBeHidden();
    await center.click();
    await expect(page.locator("#villagerDetailTitle")).toHaveText("Bewohner 003");
    expect(h.details).toHaveLength(1);
    expect(h.writes).toHaveLength(0);
    expect(errors).toEqual([]);
});

test("villager counts follow their groups throughout a horizontal drag", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const image = await page.evaluate(() => {
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.fillStyle = "#61905a";
        ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
        return ctx.canvas.toDataURL();
    });
    await page.route("**/api/map/terrain", route => route.fulfill({ json: {
        success: true, image, world_revision: route.request().postDataJSON().world_revision,
    } }));
    const positions = [[-11, 0], [11, 0], [0, 0], [-11, 1], [11, 1], [0, -100], [0, 100]];
    const rows = manyVillagers(positions.length).map((row, i) => ({
        ...row, dimension: 0, position: { x: positions[i][0], y: 64, z: positions[i][1] },
    }));
    await openVillagerFixture(page, { rows });
    await page.locator("#villagerMapToggle").click();
    const map = page.locator("#villagerMap");
    await map.scrollIntoViewIfNeeded();
    const badges = map.locator(".villager-map-cluster");
    await expect(badges).toHaveCount(2);
    await expectTerrainToFillFrame(map);
    const start = await badges.allTextContents();
    expect([...start].sort()).toEqual(["2", "3"]);
    const rect = await map.boundingBox();
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 3;
    const origin = (await badges.first().boundingBox()).x;
    const terrain = map.locator(".terrain-image");
    const imageX = (await terrain.boundingBox()).x;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (const dx of [9, 18, 27, 36, 45, 0]) {
        await page.mouse.move(x + dx, y);
        expect(await badges.allTextContents()).toEqual(start);
        expect((await badges.first().boundingBox()).x - origin).toBeCloseTo(dx, 0);
        expect((await terrain.boundingBox()).x - imageX).toBeCloseTo(dx, 0);
        await expectTerrainToFillFrame(map);
    }
    await page.mouse.up();
    await mapScreenshot(page, testInfo, "villager-map-pan.png");
});

test("villager map buttons and keyboard zoom, pan and restore the whole view", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1050 });
    await openVillagerFixture(page, { rows: mapVillagers() });
    await page.locator("#villagerMapToggle").click();
    const map = page.locator("#villagerMap");
    await map.scrollIntoViewIfNeeded();
    const left = map.locator('[data-id="actor:resident-2"]');
    const center = map.locator('[data-id="actor:resident-3"]');
    const originalCenter = await mapPointCenter(center);
    const distance = async () => (await mapPointCenter(center)).x - (await mapPointCenter(left)).x;
    const originalDistance = await distance();
    await page.locator("#villagerMapZoomIn").click();
    expect(await distance()).toBeGreaterThan(originalDistance * 1.1);
    await page.locator("#villagerMapZoomOut").click();
    expect(await distance()).toBeCloseTo(originalDistance, 0);
    await map.focus();
    await expect(map).toBeFocused();
    await page.keyboard.press("+");
    expect(await distance()).toBeGreaterThan(originalDistance * 1.1);
    await page.keyboard.press("ArrowRight");
    const panned = await mapPointCenter(center);
    expect(Math.abs(panned.x - originalCenter.x)).toBeGreaterThan(15);
    await page.keyboard.press("Home");
    const restored = await mapPointCenter(center);
    expect(restored.x).toBeCloseTo(originalCenter.x, 0);
    expect(restored.y).toBeCloseTo(originalCenter.y, 0);
    expect(await distance()).toBeCloseTo(originalDistance, 0);
});

test("villager map player modes use saved scan positions and separate dimensions", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1050 });
    const errors = collectBrowserErrors(page);
    const h = await openVillagerFixture(page, { rows: mapVillagers(), withPlayer: true, playerAlias: "Mika", mapPlayers: [
        { player_key: "neighbor", label: "Nachbarin", position: { x: 40, y: 66, z: -30 }, dimension: 0 },
        { player_key: "nether-player", label: "Netherbesucher", position: { x: 10, y: 70, z: 12 }, dimension: 1 },
    ] });
    await page.locator("#villagerMapToggle").click();
    const markers = page.locator(".villager-map-player");
    await expect(page.locator("#villagerMapPlayers")).toHaveValue("selected");
    await expect(markers).toHaveCount(1);
    await expect(markers.first()).toHaveAttribute("aria-label", /…000001 · Mika/);
    const playerInfo = page.locator("#villagerMapPlayerTooltip");
    await expect(playerInfo).toBeHidden();
    await markers.first().focus();
    await expect(playerInfo).toBeVisible();
    await expect(playerInfo).toContainText("…000001 · Mika · 0 / 64 / 0");
    const savedPosition = await markers.first().getAttribute("aria-label");
    // Editing the player's location must not move a marker sourced from the scan.
    await page.locator('.app-workflow-nav [data-workflow-view="player-edit"]').click();
    await page.locator("#statPosX").fill("5000");
    await page.locator("#statPosZ").fill("5000");
    await page.locator('.app-workflow-nav [data-workflow-view="villagers"]').click();
    await expect(markers.first()).toHaveAttribute("aria-label", savedPosition);
    await page.locator("#villagerMapPlayers").selectOption("all");
    await expect(markers).toHaveCount(2);
    await page.locator('.villager-map-player[data-player-key="neighbor"]').click();
    await expect(playerInfo).toContainText("Nachbarin · 40 / 66 / -30");
    await expect(playerInfo).toContainText("Zuletzt gespeicherte Position");
    await page.locator('.villager-map-player[data-player-key="villager-test-player"]').focus();
    await expect(playerInfo).toContainText("…000001 · Mika · 0 / 64 / 0");
    await expect(page.locator('.villager-map-player[aria-label*="Netherbesucher"]')).toHaveCount(0);
    await page.locator("#villagerMapDimension").selectOption("1");
    await expect(markers).toHaveCount(1);
    await expect(markers.first()).toHaveAttribute("aria-label", /Netherbesucher/);
    await markers.first().click();
    await expect(playerInfo).toContainText("Netherbesucher · 10 / 70 / 12");
    await page.locator("#villagerMapPlayers").selectOption("selected");
    await expect(markers).toHaveCount(0);
    await expect(playerInfo).toBeHidden();
    await expect(page.locator("#villagerMapPlayerHint")).toContainText("anderen Dimension");
    await expect(page.locator("#villagerMapEmpty")).toBeVisible();
    await page.locator("#villagerMapDimension").selectOption("0");
    await expect(markers).toHaveCount(1);
    await page.locator("#villagerMapPlayers").selectOption("none");
    await expect(markers).toHaveCount(0);
    await page.locator("#villagerMapPlayers").selectOption("all");
    await expect(markers).toHaveCount(2);
    await page.evaluate(() => renderServerStatus({ write_gate: { allowed: false, server_status: { status: "online" },
        server_guard_token: "map-new-server-state", server_guard_epoch: 2 }, server_guard_token: "map-new-server-state", server_guard_epoch: 2 }));
    await expect(page.locator("#villagerStale")).toBeVisible();
    await expect(markers).toHaveCount(2);
    await markers.first().click();
    await page.locator("#villagerMapChoicesList button").filter({ hasText: "…000001 · Mika" }).click();
    await expect(playerInfo).toBeVisible();
    expect(h.playerWrites).toHaveLength(0);
    expect(h.writes).toHaveLength(0);
    expect(errors).toEqual([]);
});

test.describe("touch villager map", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 768, height: 1024 } });
    test("tapping a group reveals separate markers before opening details", async ({ page }) => {
        const rows = manyVillagers(2).map((row, i) => ({ ...row, dimension: 0, position: { x: i, y: 64, z: 0 } }));
        const h = await openVillagerFixture(page, { rows });
        await page.locator("#villagerMapToggle").tap();
        await page.locator(".villager-map-cluster").tap();
        await expect(page.locator(".villager-map-point")).toHaveCount(2);
        expect(h.details).toHaveLength(0);
        await page.locator('.villager-map-point[data-id="actor:resident-2"]').tap();
        await expect(page.locator("#villagerDetailTitle")).toHaveText(rows[1].name);
        expect(h.details).toHaveLength(1);
    });
    test("area selection supports taps and dragging while cancellation and pinch leave residents unchanged", async ({ page, context }) => {
        const h = await openVillagerFixture(page, { rows: mapVillagers() });
        await page.locator("#villagerMapToggle").click();
        await page.locator("#villagerMapSelectArea").click();
        const a = await mapAreaPoint(page, .3, .3), b = await mapAreaPoint(page, .7, .7);
        const cdp = await context.newCDPSession(page);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ id: 1, ...a }] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ id: 1, ...b }] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
        await expect(page.locator("#villagerMapSelection")).toBeHidden();
        await expect(page.locator(".villager-map-point.selected")).toHaveCount(0);
        const center = await mapAreaPoint(page, .5, .5);
        const fingers = radius => [-1, 1].map((sign, index) => ({ id: index + 1, x: center.x + sign * radius, y: center.y }));
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(35) });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: fingers(65) });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await expect(page.locator(".villager-map-point.selected")).toHaveCount(0);
        await expect(page.locator("#villagerMapSelection")).toBeHidden();
        await expect(page.locator("#villagerMapInstruction")).toContainText("Erste Ecke");
        await expect(page.locator("#villagerMapCursor")).toBeVisible();
        await page.locator("#villagerMapFit").click();
        await page.touchscreen.tap(a.x, a.y);
        await page.touchscreen.tap(b.x, b.y);
        await expect(page.locator(".villager-map-point.selected")).toHaveCount(3);
        await expect(page.locator("#villagerMapSelectArea")).toHaveAttribute("aria-pressed", "false");
        await page.locator("#villagerMapSelectArea").click();
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ id: 1, ...a }] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ id: 1, ...b }] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await expect(page.locator(".villager-map-point.selected")).toHaveCount(3);
        await expect(page.locator("#villagerMapSelectArea")).toHaveAttribute("aria-pressed", "false");
        expect(h.details).toHaveLength(0);
        expect(h.writes).toHaveLength(0);
        await cdp.detach();
    });
    test("two fingers zoom and pan without activating a resident", async ({ page, context }, testInfo) => {
        const errors = collectBrowserErrors(page);
        const h = await openVillagerFixture(page, { rows: mapVillagers(), withPlayer: true, mapPlayers: [
            { player_key: "tablet-neighbor", label: "Tablet-Nachbarin", position: { x: 50, y: 66, z: -25 }, dimension: 0 },
        ] });
        await page.locator("#villagerMapToggle").click();
        const map = page.locator("#villagerMap");
        await map.scrollIntoViewIfNeeded();
        const center = map.locator('[data-id="actor:resident-3"]');
        const left = map.locator('[data-id="actor:resident-2"]');
        const originalCenter = await mapPointCenter(center);
        const gap = async () => (await mapPointCenter(center)).x - (await mapPointCenter(left)).x;
        const originalGap = await gap();
        const cdp = await context.newCDPSession(page);
        const fingers = (radius, x = 0, y = 0) => [-1, 1].map((direction, index) => ({
            id: index + 1, x: originalCenter.x + x + direction * radius, y: originalCenter.y + y,
        }));
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(35) });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: fingers(65) });
        await expect.poll(gap).toBeGreaterThan(originalGap * 1.5);
        const zoomedGap = await gap();
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: fingers(65, 26, 18) });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        const panned = await mapPointCenter(center);
        expect(panned.x - originalCenter.x).toBeCloseTo(26, 0);
        expect(panned.y - originalCenter.y).toBeCloseTo(18, 0);
        expect(await gap()).toBeCloseTo(zoomedGap, 0);
        expect(h.details).toHaveLength(0);
        await expect(page.locator("#villagerDetail")).toBeHidden();
        await page.locator("#villagerMapFit").click();
        await page.locator("#villagerMapPlayers").selectOption("all");
        await page.locator('.villager-map-player[data-player-key="tablet-neighbor"]').tap();
        await expect(page.locator("#villagerMapPlayerTooltip")).toContainText("Tablet-Nachbarin · 50 / 66 / -25");
        expect(h.details).toHaveLength(0);
        await mapScreenshot(page, testInfo, "villager-map-tablet-touch.png");
        await cdp.detach();
        expect(errors).toEqual([]);
    });
});

test("villager map counts every resident past 1000 and expands a distant group on click or wheel", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1050 });
    const rows = manyVillagers(1002).map((row, index) => ({ ...row,
        name: `Bewohner ${String(index + 1).padStart(5, "0")}`, dimension: 0,
        position: { x: index < 1000 ? -100 : index === 1000 ? 95 : 100, y: 64, z: 0 },
    }));
    const h = await openVillagerFixture(page, { rows });
    await page.locator("#villagerMapToggle").click();
    const map = page.locator("#villagerMap");
    await map.scrollIntoViewIfNeeded();
    const distant = map.locator('.villager-map-cluster[data-count="2"]');
    await expect(map.locator(".villager-map-cluster")).toHaveCount(2);
    await expect(map.locator('.villager-map-cluster[data-count="1000"]')).toHaveText("1000");
    await expect(distant).toHaveText("2");
    const last = map.locator('[data-id="actor:resident-1002"]');
    await expect(last).toHaveCount(0);
    await distant.click();
    await expect(last).toBeVisible();
    await expect(map.locator(".villager-map-point")).toHaveCount(2);
    await expect(map.locator(".villager-map-cluster")).toHaveCount(0);
    await expect(page.locator("#villagerMapChoices")).toBeHidden();
    expect(h.details).toHaveLength(0);
    await page.locator("#villagerMapFit").click();
    await expect(distant).toBeVisible();
    await distant.hover();
    await page.mouse.wheel(0, -300);
    await expect(last).toBeVisible();
    await expect(map.locator(".villager-map-point")).toHaveCount(2);
    await expect(page.locator("#villagerMapCaption")).not.toContainText("weitere Punkte");
    await last.click();
    await expect(page.locator("#villagerDetailTitle")).toHaveText("Bewohner 01002");
    expect(h.details.at(-1).id).toBe("actor:resident-1002");
    await page.locator("#villagerMapFit").click();
    await expect(distant).toHaveClass(/active/);
    expect(h.scans).toHaveLength(1);
    expect(h.writes).toHaveLength(0);
});

test("empty English villager map explains missing positions and exposes translated help", async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    const h = await openVillagerFixture(page, { rows: [], locale: "en" });
    await page.locator("#villagerMapToggle").click();
    await expect(page.locator("#villagerMapEmpty")).toBeVisible();
    await expect(page.locator("#villagerMapEmpty")).toHaveText("No matching coordinates in this dimension.");
    await expect(page.locator("#villagerMapMarkers button")).toHaveCount(0);
    await expect(page.locator("#villagerMapPlayerTooltip")).toBeHidden();
    await expect(page.locator("#villagerMapPlayerHint")).toContainText("No selected player");
    await expect(page.locator("#villagerMapFit")).toHaveText("Show all");
    await expect(page.locator("#villagerMapScale")).toContainText("Grid:");
    const help = page.locator(".villager-map-help");
    await expect(help).toHaveJSProperty("open", false);
    await expect(help.locator("summary")).toHaveText("Map controls");
    await help.locator("summary").click();
    await expect(page.locator("#villagerMapHelp")).toBeVisible();
    await expect(page.locator("#villagerMapHelp")).toContainText("Zoom with the wheel");
    await expect(page.locator("#villagerMapHelp")).toContainText("Page Up / Down");
    await expect(page.locator("#villagerMapHelp")).toContainText("two fingers");
    await page.locator("#villagerMapPlayers").selectOption("all");
    await expect(page.locator("#villagerMapPlayerHint")).toContainText("No saved player positions");
    await page.locator("#villagerMapDimension").selectOption("2");
    await expect(page.locator("#villagerMapEmpty")).toBeVisible();
    await page.locator("#villagerMapZoomIn").click();
    await page.locator("#villagerMapFit").click();
    await expect(page.locator("#villagerMapZoom")).toHaveText("100 %");
    expect(h.writes).toHaveLength(0);
});

for (const width of [1440, 768, 320]) {
    test(`villager map controls fit in studio at ${width}px`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width: 1440, height: 1050 });
        await openVillagerFixture(page, { rows: manyVillagers(80), withPlayer: true });
        await page.setViewportSize({ width, height: 1024 });
        await page.locator("#villagerMapToggle").click();
        const map = page.locator("#villagerMap");
        await expect(map).toBeVisible();
        const widths = await map.evaluate(element => ({ map: element.getBoundingClientRect().width,
            page: document.documentElement.scrollWidth, viewport: window.innerWidth }));
        expect(widths.page).toBeLessThanOrEqual(widths.viewport + 1);
        expect(widths.map).toBeGreaterThan(180);
        for (const id of ["villagerMapZoomIn", "villagerMapZoomOut", "villagerMapSelectArea", "villagerMapFit", "villagerMapPlayers", "villagerMapDimension"]) {
            const control = page.locator(`#${id}`);
            await expect(control).toBeVisible();
            const bounds = await control.boundingBox();
            expect(bounds.x).toBeGreaterThanOrEqual(0);
            expect(bounds.x + bounds.width).toBeLessThanOrEqual(width + 1);
        }
        await mapScreenshot(page, testInfo, `villager-map-studio-${width}.png`);
        if (width === 320) {
            await page.locator("#villagerMapClose").click();
            await expect(map).toBeHidden();
            await expect(page.locator("#villagerMapToggle")).toBeFocused();
            await expect(page.locator("#villagerMapToggle")).toHaveAttribute("aria-expanded", "false");
        }
    });
}

test("a changed server guard invalidates a prepared villager preview", async ({ page }) => {
    const h = await openVillagerFixture(page);
    await page.locator("#villagerSelectFiltered").click();
    await page.locator("#villagerBatchHeal").check();
    await page.locator("#villagerBatchPreview").click();
    await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
    await page.evaluate(() => renderServerStatus({ write_gate: { allowed: false, server_status: { status: "online" },
        server_guard_token: "new-server-state", server_guard_epoch: 2 }, server_guard_token: "new-server-state", server_guard_epoch: 2 }));
    await expect(page.locator("#villagerPreviewDialog")).toBeHidden();
    await expect(page.locator("#villagerStale")).toBeVisible();
    await expect(page.locator("#villagerBatchFields")).toHaveJSProperty("disabled", true);
    await expect(page.locator("#villagerBatchMax")).toBeDisabled();
    await expect(page.locator("#villagerBatchPreview")).toBeDisabled();
    expect(h.writes).toHaveLength(0);
});

test("stale health drafts can be discarded separately without losing metadata drafts or keyboard focus", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    const h = await openVillagerFixture(page);
    await page.locator('.villager-name[data-id="actor:a"]').click();
    await page.locator("#villagerDetailCurrent").fill("18");
    await page.locator("#villagerAliasDetails > summary").click();
    await page.locator("#villagerAlias").fill("Offener Alias");
    await page.locator("#villagerRegionsToggle").click();
    await page.locator("#villagerRegionName").fill("Offene Region");
    await page.locator('#villagerRows input[data-action="select"][data-id="actor:b"]').check();
    await page.locator("#villagerBatchMax").fill("40");

    await page.evaluate(() => renderServerStatus({ write_gate: { allowed: false, server_status: { status: "online" },
        server_guard_token: "new-server-state", server_guard_epoch: 2 }, server_guard_token: "new-server-state", server_guard_epoch: 2 }));
    await expect(page.locator("#villagerStale")).toBeVisible();
    await expect(page.locator("#villagerDetailCurrent")).toBeDisabled();
    await expect(page.locator("#villagerDetailPreview")).toBeDisabled();
    await expect(page.locator("#villagerDetailReset")).toBeEnabled();
    await page.locator("#villagerDetailReset").click();
    await expect(page.locator("#villagerDetailCurrent")).toHaveValue("12");
    await expect(page.locator("#villagerDetailDirty")).toBeHidden();
    await expect(page.locator("#villagerDetailTitle")).toBeFocused();
    await expect(page.locator("#villagerBatchDirty")).toBeVisible();
    await page.locator("#villagerBatchReset").click();
    await expect(page.locator("#villagerBatchDirty")).toBeHidden();
    await expect(page.locator("#villagerSelectFiltered")).toBeFocused();
    await expect(page.locator('#villagerRows input[data-action="select"][data-id="actor:b"]')).toBeChecked();
    await expect(page.locator("#villagerAlias")).toHaveValue("Offener Alias");
    await expect(page.locator("#villagerAliasDirty")).toBeVisible();
    await expect(page.locator("#villagerRegionName")).toHaveValue("Offene Region");
    await expect(page.locator("#villagerRegionDirty")).toBeVisible();
    expect(h.previews).toHaveLength(0);
    expect(h.writes).toHaveLength(0);
    expect(h.preferencesWrites).toHaveLength(0);
    expect(errors).toEqual([]);
});

test("legacy aliases stay with their exact identity after slot reuse and a chunk move", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    const rows = manyVillagers(2).map((row, index) => ({ ...row, storage: "legacy", id: `legacy:chunk-a:${index}`,
        alias_key: `legacy-uid:${row.unique_id}` }));
    const firstKey = rows[0].alias_key, secondKey = rows[1].alias_key;
    const h = await openVillagerFixture(page, { rows, preferences: { aliases: {
        [rows[0].id]: "Unsichere alte Zuordnung", [firstKey]: "Bibliothek", [secondKey]: "Bauernhof",
    } } });
    await expect(page.locator("#villagerRows")).not.toContainText("Unsichere alte Zuordnung");
    await page.locator('.villager-name[data-id="legacy:chunk-a:0"]').click();
    await page.locator("#villagerAliasDetails > summary").click();
    await expect(page.locator("#villagerAlias")).toHaveValue("Bibliothek");
    await page.locator("#villagerAlias").fill("Hauptbibliothek");
    await page.locator("#villagerAliasSave").click();
    await expect(page.locator("#villagerAliasDirty")).toBeHidden();
    expect(h.preferencesWrites).toHaveLength(1);
    expect(h.preferencesWrites[0].aliases[firstKey]).toBe("Hauptbibliothek");
    expect(h.preferencesWrites[0].aliases[rows[0].id]).toBe("Unsichere alte Zuordnung");

    h.rows.splice(0, 1);
    h.rows[0].id = "legacy:chunk-a:0";
    await page.locator("#villagerScan").click();
    await expect(page.locator("#villagerRows .villager-name")).toHaveCount(1);
    await expect(page.locator("#villagerRows .villager-name")).toHaveText(h.rows[0].name);
    await expect(page.locator("#villagerRows")).toContainText("Bauernhof");
    await page.locator("#villagerRows .villager-name").click();
    await page.locator("#villagerAliasDetails > summary").click();
    await expect(page.locator("#villagerAlias")).toHaveValue("Bauernhof");

    h.rows[0].id = "legacy:chunk-b:0";
    await page.locator("#villagerScan").click();
    await page.locator('.villager-name[data-id="legacy:chunk-b:0"]').click();
    await expect(page.locator("#villagerDetailTitle")).toHaveText(h.rows[0].name);
    await page.locator("#villagerAliasDetails > summary").click();
    await expect(page.locator("#villagerAlias")).toHaveValue("Bauernhof");

    h.rows[0].alias_key = null;
    h.rows[0].unique_id = null;
    await page.locator("#villagerScan").click();
    await expect(page.locator("#villagerRows .villager-name")).toHaveText(h.rows[0].name);
    await page.locator("#villagerRows .villager-name").click();
    await page.locator("#villagerAliasDetails > summary").click();
    await expect(page.locator("#villagerAliasDetails")).toContainText("keine eindeutige, dauerhafte Kennung");
    await expect(page.locator("#villagerAlias")).toHaveValue("");
    await expect(page.locator("#villagerAlias")).toBeDisabled();
    await expect(page.locator("#villagerAliasSave")).toBeDisabled();
    expect(h.preferencesWrites).toHaveLength(1);
    expect(h.writes).toHaveLength(0);
    expect(errors).toEqual([]);
});

test("300 villagers keep selection across pages and filters without replacing rows during health input", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1050 });
    const errors = collectBrowserErrors(page);
    const h = await openVillagerFixture(page, { rows: manyVillagers(300) });
    await expect(page.locator("#villagerBatchForm")).toBeHidden();
    await expect(page.locator("#villagerRows tr[data-villager-id]")).toHaveCount(50);
    await page.locator("#villagerSelectPage").check();
    await expect(page.locator("#villagerDetail")).toBeHidden();
    await page.locator("#villagerNextPage").click();
    await page.locator('#villagerRows input[data-action="select"]').first().check();
    await expect(page.locator("#villagerSelectionInfo")).toContainText("51");
    await page.locator("#villagerSearch").fill("Bewohner 299");
    await expect(page.locator("#villagerRows .villager-name")).toHaveCount(1);
    await page.locator('#villagerRows input[data-action="select"]').check();
    await expect(page.locator("#villagerSelectionInfo")).toContainText("52");
    await expect(page.locator("#villagerSelectionInfo")).toContainText("51");

    await page.evaluate(() => {
        window.__villagerRowReplacements = 0;
        window.__villagerRowObserver = new MutationObserver(records => {
            window.__villagerRowReplacements += records.filter(record => record.type === "childList").length;
        });
        window.__villagerRowObserver.observe(document.getElementById("villagerRows"), { childList: true });
    });
    await page.locator("#villagerBatchMax").fill("40");
    await expect(page.locator("#villagerBatchMax")).toBeFocused();
    await expect(page.locator("#villagerBatchDirty")).toBeVisible();
    await page.locator("#villagerBatchHeal").check();
    expect(await page.evaluate(() => {
        window.__villagerRowObserver.disconnect();
        return window.__villagerRowReplacements;
    })).toBe(0);

    await page.locator("#villagerBatchPreview").click();
    await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
    const expectedIds = [...h.rows.slice(0, 51), h.rows[298]].map(row => row.id).sort();
    expect(h.previews[0].selection.map(row => row.id).sort()).toEqual(expectedIds);
    expect(h.previews[0].selection.every(selected => h.rows.some(row => row.id === selected.id && row.revision === selected.revision))).toBe(true);
    await expect(page.locator("#villagerPreviewRows tr")).toHaveCount(52);
    await page.locator("#villagerPreviewCancel").click();
    await expect(page.locator("#villagerBatchDirty")).toBeVisible();
    await page.locator("#villagerBatchReset").click();
    await expect(page.locator("#villagerBatchDirty")).toBeHidden();
    await expect(page.locator("#villagerBatchMax")).toHaveValue("");
    await page.locator("#villagerClearSelection").click();
    await expect(page.locator("#villagerBatchForm")).toBeHidden();
    expect(h.scans).toHaveLength(1);
    expect(h.writes).toHaveLength(0);
    expect(errors).toEqual([]);
});

test("villager column headings sort every criterion in both directions with unknown values last", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 1050 });
    const [a, b, c] = manyVillagers(3);
    const rows = [
        { ...a, id: "actor:a", name: "Zoe", profession: { id: "farmer", label: "Farmer" }, trade_tier: 0,
            health: { ...a.health, current: 2 }, dimension: 1, position: { x: 10, y: 64, z: 10 } },
        { ...b, id: "actor:b", name: "Anna", profession: { id: "librarian", label: "Bibliothekar" }, trade_tier: 4,
            health: { ...b.health, current: 20 }, dimension: 0, position: { x: 100, y: 64, z: 100 } },
        { ...c, id: "actor:c", name: "", profession: { id: "unknown", label: "Unbekannt" }, trade_tier: null,
            health: { current: null, max: null, editable: false }, dimension: null, position: null },
    ];
    const h = await openVillagerFixture(page, { rows, preferences: { regions: [
        { id: "alpha", name: "Alpha", dimension: 1, min_x: 0, max_x: 20, min_z: 0, max_z: 20 },
        { id: "zulu", name: "Zulu", dimension: 0, min_x: 90, max_x: 110, min_z: 90, max_z: 110 },
    ] } });
    const ids = () => page.locator("#villagerRows tr").evaluateAll(elements => elements.map(element => element.dataset.villagerId));
    const heading = key => page.locator(`#villagerTableHead [data-sort="${key}"]`);
    await expect(page.locator("#villagerSort")).toBeHidden();
    expect(await ids()).toEqual(["actor:b", "actor:a", "actor:c"]);
    await heading("name").focus();
    await page.keyboard.press("Enter");
    expect(await ids()).toEqual(["actor:a", "actor:b", "actor:c"]);
    await expect(heading("name")).toBeFocused();
    await expect(heading("name").locator(".villager-sort-arrow")).toHaveText("↓");
    await expect(heading("name").locator("..")).toHaveAttribute("aria-sort", "descending");
    await page.keyboard.press("Space");
    expect(await ids()).toEqual(["actor:b", "actor:a", "actor:c"]);
    for (const [key, order] of [
        ["profession", ["actor:b", "actor:a", "actor:c"]], ["tier", ["actor:a", "actor:b", "actor:c"]],
        ["health", ["actor:a", "actor:b", "actor:c"]], ["region", ["actor:a", "actor:b", "actor:c"]],
        ["dimension", ["actor:b", "actor:a", "actor:c"]],
    ]) {
        await heading(key).click();
        expect(await ids()).toEqual(order);
        await expect(heading(key)).toHaveAttribute("aria-pressed", "true");
        await expect(page.locator("#villagerTableHead th[aria-sort]")).toHaveCount(1);
        await expect(page.locator("#villagerTableHead th[aria-sort]")).toHaveAttribute("aria-sort", "ascending");
        await heading(key).click();
        expect(await ids()).toEqual([order[1], order[0], order[2]]);
        await expect(heading(key)).toBeFocused();
        await expect(page.locator("#villagerTableHead th[aria-sort]")).toHaveAttribute("aria-sort", "descending");
    }
    expect(h.writes).toHaveLength(0);
    const directory = process.env.MCBE_MAP_QA_DIR;
    if (directory) await fs.mkdir(directory, { recursive: true });
    await page.locator(".villager-table-scroll").screenshot({ path: directory ? path.join(directory, "villager-sort-studio-1440.png") : testInfo.outputPath("villager-sort-studio-1440.png") });
});

test("villager heading sorting resets pagination and preserves marked residents and keyboard focus", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1050 });
    await openVillagerFixture(page, { rows: manyVillagers(65) });
    await page.locator('#villagerRows [data-action="select"]').first().check();
    await page.locator("#villagerNextPage").click();
    await expect(page.locator("#villagerPreviousPage")).toBeEnabled();
    const tier = page.locator('#villagerTableHead [data-sort="tier"]');
    await tier.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#villagerPreviousPage")).toBeDisabled();
    await expect(tier).toBeFocused();
    await expect(page.locator('#villagerRows [data-action="select"][data-id="actor:resident-1"]')).toBeChecked();
    await expect(page.locator("#villagerSelectionInfo")).toContainText("1 markiert");
    await expect(page.locator("#villagerSort")).toHaveValue("tier");
});

test("villager mobile sorting retains all criteria and matches the visible column heading", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 1050 });
    await openVillagerFixture(page, { rows: manyVillagers(65) });
    await page.setViewportSize({ width: 320, height: 844 });
    const select = page.locator("#villagerSort");
    await expect(select).toBeVisible();
    expect(await select.locator("option").evaluateAll(options => options.map(option => option.value)))
        .toEqual(["name", "profession", "tier", "health", "region", "dimension"]);
    await page.locator("#villagerNextPage").click();
    await select.selectOption("tier");
    await expect(page.locator("#villagerPreviousPage")).toBeDisabled();
    await expect(page.locator("#villagerRows .villager-mobile-profession").first()).toContainText("Neuling");
    await page.locator("#villagerSortDirection").click();
    await expect(page.locator("#villagerRows .villager-mobile-profession").first()).toContainText("Meister");
    await select.selectOption("health");
    await expect(page.locator("#villagerRows .villager-health").first()).toContainText("12 / 20");
    const health = page.locator('#villagerTableHead [data-sort="health"]');
    await expect(health).toBeVisible();
    await expect(health).toHaveAttribute("aria-pressed", "true");
    await health.click();
    await expect(page.locator("#villagerSortDirection")).toHaveText("↓");
    await expect(page.locator("#villagerRows .villager-health").first()).toContainText("20 / 20");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    const directory = process.env.MCBE_MAP_QA_DIR;
    if (directory) await fs.mkdir(directory, { recursive: true });
    await page.locator(".villager-list-toolbar").scrollIntoViewIfNeeded();
    await page.screenshot({ path: directory ? path.join(directory, "villager-sort-focus-320.png") : testInfo.outputPath("villager-sort-focus-320.png") });
});

for (const locale of ["de", "en"]) {
    test(`villager tier filter separates non-traders from unknown levels in ${locale}`, async ({ page }) => {
        const [novice, unemployed, unknown] = manyVillagers(3, locale);
        const noneLabel = locale === "de" ? "Keine Handelsstufe" : "No trading level";
        const unknownLabel = locale === "de" ? "Unbekannt" : "Unknown";
        Object.assign(unemployed, { profession: { id: "unemployed", label: locale === "de" ? "Arbeitslos" : "Unemployed" }, trade_tier: null, trade_tier_label: noneLabel });
        Object.assign(unknown, { trade_tier: null, trade_tier_label: unknownLabel });
        await openVillagerFixture(page, { rows: [novice, unemployed, unknown], locale });
        await page.locator("#villagerMoreFilters > summary").click();
        const tier = page.locator("#villagerTier");
        for (const [value, row] of [["none", unemployed], ["unknown", unknown], ["0", novice]]) {
            await tier.selectOption(value);
            await expect(tier.locator("option:checked")).toHaveText(row.trade_tier_label);
            await expect(page.locator("#villagerRows .villager-name")).toHaveText([row.name]);
        }
    });
}

test("100 villagers remain searchable and sortable with removable filters and editable regions", async ({ page }) => {
    const h = await openVillagerFixture(page, { rows: manyVillagers(100), preferences: {
        regions: [{ id: "north", name: "Norddorf", dimension: 0, min_x: 0, max_x: 196, min_z: -98, max_z: 0 }],
    } });
    await expect(page.locator("#villagerMoreFilters")).toHaveJSProperty("open", false);
    await page.locator("#villagerProfession").selectOption("librarian");
    await page.locator("#villagerMoreFilters > summary").click();
    await page.locator("#villagerDimension").selectOption("0");
    await expect(page.locator("#villagerRows .villager-name")).toHaveCount(40);
    await page.locator("#villagerMoreFilters > summary").click();
    await page.locator('[data-action="remove-filter"][data-filter="dimension"]').click();
    await expect(page.locator("#villagerProfession")).toHaveValue("librarian");
    await expect(page.locator("#villagerDimension")).toHaveValue("");
    await expect(page.locator("#villagerRows .villager-name")).toHaveCount(50);
    await page.locator("#villagerMoreFilters > summary").click();
    await page.locator("#villagerTier").selectOption("4");
    await expect(page.locator("#villagerRows .villager-name")).toHaveCount(10);
    await page.locator("#villagerResetFilters").click();
    await page.locator('#villagerTableHead [data-sort="health"]').click();
    await expect(page.locator("#villagerRows .villager-health").first()).toContainText("12 / 20");
    await page.locator('#villagerTableHead [data-sort="health"]').click();
    await expect(page.locator("#villagerRows .villager-health").first()).toContainText("20 / 20");
    await page.locator("#villagerRegion").selectOption("north");
    await expect(page.locator("#villagerRows .villager-name")).toHaveCount(45);
    await page.locator("#villagerRegionsToggle").click();
    await page.locator('[data-action="edit-region"][data-id="north"]').click();
    await expect(page.locator("#villagerRegionName")).toHaveValue("Norddorf");
    await expect(page.locator("#villagerRegionDirty")).toBeHidden();
    await page.locator("#villagerRegionName").fill("Handelsplatz");
    await expect(page.locator("#villagerRegionDirty")).toBeVisible();
    await page.locator("#villagerRegionSave").click();
    await expect(page.locator("#villagerRegion option:checked")).toHaveText("Handelsplatz");
    await page.locator('[data-action="delete-region"][data-id="north"]').click();
    await page.locator("#confirmOk").click();
    await expect(page.locator("#villagerRegion")).toHaveValue("");
    await expect(page.locator("#villagerRegionList")).not.toContainText("Handelsplatz");
    await page.locator("#villagerSearch").fill(h.rows[98].unique_id);
    await expect(page.locator("#villagerRows .villager-name")).toHaveText("Bewohner 099");
    await page.locator("#villagerSearch").fill("this villager does not exist");
    await expect(page.locator("#villagerRows .villager-name")).toHaveCount(0);
    await expect(page.locator("#villagerRows")).toContainText("Keine Dorfbewohner entsprechen diesen Filtern.");
    await page.locator("#villagerResetFilters").click();
    await expect(page.locator("#villagerRows .villager-name")).toHaveCount(50);
    expect(h.preferencesWrites).toHaveLength(2);
    expect(h.writes).toHaveLength(0);
});

test("editing a region preserves a dimension without currently discovered villagers", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    const region = { id: "remote", name: "Remote village", dimension: 7, min_x: 0, max_x: 10, min_z: 0, max_z: 10 };
    const h = await openVillagerFixture(page, { preferences: { regions: [region] } });
    await page.locator("#villagerRegionsToggle").click();
    await page.locator('#villagerRegionList [data-action="edit-region"]').click();
    await expect(page.locator("#villagerRegionDimension")).toHaveValue("7");
    await page.locator("#villagerRegionName").fill("Remote trading village");
    await page.locator("#villagerRegionSave").click();
    await expect(page.locator("#villagerRegionList")).toContainText("Remote trading village");
    expect(h.preferencesWrites).toHaveLength(1);
    expect(h.preferencesWrites[0].regions).toEqual([{ ...region, name: "Remote trading village" }]);
    expect(errors).toEqual([]);
});

test("deleting a saved region keeps the custom dimension of another unsaved region", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    const region = { id: "remote", name: "Altes Dorf", dimension: 7, min_x: 0, max_x: 10, min_z: 0, max_z: 10 };
    const h = await openVillagerFixture(page, { preferences: { regions: [region] } });
    await page.locator("#villagerRegionsToggle").click();
    await page.locator("#villagerRegionName").fill("Neues Dorf");
    await page.locator("#villagerRegionCoordinates > summary").click();
    await page.locator("#villagerRegionDimension").selectOption("7");
    for (const [field, value] of Object.entries({ MinX: "20", MaxX: "30", MinZ: "40", MaxZ: "50" })) {
        await page.locator(`#villagerRegion${field}`).fill(value);
    }
    await page.locator('[data-action="delete-region"][data-id="remote"]').click();
    await page.locator("#confirmOk").click();
    await expect(page.locator("#villagerRegionList")).not.toContainText("Altes Dorf");
    await expect(page.locator("#villagerRegionDimension")).toHaveValue("7");
    await expect(page.locator("#villagerRegionName")).toHaveValue("Neues Dorf");
    await expect(page.locator("#villagerRegionDirty")).toBeVisible();
    await page.locator("#villagerRegionSave").click();
    await expect(page.locator("#villagerRegionList")).toContainText("Neues Dorf");
    expect(h.preferencesWrites).toHaveLength(2);
    expect(h.preferencesWrites[1].regions).toEqual([expect.objectContaining({ name: "Neues Dorf", dimension: 7,
        min_x: 20, max_x: 30, min_z: 40, max_z: 50 })]);
    expect(h.writes).toHaveLength(0);
    expect(errors).toEqual([]);
});

test("keyboard shortcuts reject incomplete number text without dropping health or optional region bounds", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    const h = await openVillagerFixture(page);
    await page.locator('#villagerRows .villager-name[data-id="actor:a"]').click();
    await page.locator("#villagerDetailCurrent").fill("18");
    await page.locator("#villagerDetailMax").fill("");
    await page.locator("#villagerDetailMax").press("-");
    expect(await page.locator("#villagerDetailMax").evaluate(input => input.validity.badInput)).toBe(true);
    await page.locator("#villagerDetailMax").press("ControlOrMeta+s");
    await expect(page.locator("#villagerStatus")).toContainText("Lebenspunkte müssen zwischen 1 und 2048 liegen.");
    await expect(page.locator("#villagerPreviewDialog")).not.toBeVisible();
    expect(h.previews).toHaveLength(0);
    await page.locator("#villagerDetailHealAction").click();
    await expect(page.locator("#villagerPreviewDialog")).not.toBeVisible();
    expect(h.previews).toHaveLength(0);
    await page.locator("#villagerRegionsToggle").click();
    await page.locator("#villagerRegionCoordinates > summary").click();
    for (const [field, value] of [["Name", "Town"], ["MinX", "0"], ["MaxX", "10"], ["MinZ", "0"], ["MaxZ", "10"]]) {
        await page.locator(`#villagerRegion${field}`).fill(value);
    }
    await page.locator("#villagerRegionMinY").press("-");
    expect(await page.locator("#villagerRegionMinY").evaluate(input => input.validity.badInput)).toBe(true);
    await page.locator("#villagerRegionMinY").press("ControlOrMeta+s");
    await expect(page.locator("#villagerRegionError")).toContainText("Trage für jede verwendete Achse zwei gültige Koordinaten ein.");
    expect(h.preferencesWrites).toHaveLength(0);
    await expect(page.locator("#villagerRegionName")).toHaveValue("Town");
    await expect(page.locator("#villagerRegionDirty")).toBeVisible();
    expect(errors).toEqual([]);
});

test("leaving and returning while a preview loads keeps drafts without reopening the old modal", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    const h = await openVillagerFixture(page);
    let started, release, completed, previewReadId;
    const cancellations = [];
    const previewStarted = new Promise(resolve => { started = resolve; });
    const previewReleased = new Promise(resolve => { release = resolve; });
    const previewCompleted = new Promise(resolve => { completed = resolve; });
    // The delayed preview is synthetic, so its cancellation must not be sent
    // to the real job registry, which has no record of this request.
    await page.route("**/api/world_reads/*", route => {
        if (route.request().method() !== "DELETE" || new URL(route.request().url()).pathname.split("/").at(-1) !== previewReadId) return route.fallback();
        cancellations.push(previewReadId);
        return route.fulfill({ json: { success: true, read_id: previewReadId, cancelled: true } });
    });
    await page.route("**/api/villagers/preview", async route => {
        previewReadId = route.request().headers()["x-mcbe-read-id"];
        started();
        await previewReleased;
        try {
            await route.fulfill({ json: { success: true, rows: [], change_count: 1, preview_token: "obsolete-preview" } });
        } finally { completed(); }
    });
    await page.locator("#villagerSelectFiltered").click();
    await page.locator("#villagerBatchMax").fill("40");
    await page.locator("#villagerBatchPreview").click();
    await previewStarted;
    await page.locator('.layout-context-chip[data-workflow-view="world"]').click();
    await page.locator('.app-workflow-nav [data-workflow-view="villagers"]').click();
    await expect.poll(() => cancellations).toEqual([previewReadId]);
    release();
    await previewCompleted;
    await expect(page.locator("#villagerBatchPreview")).toBeEnabled();
    await expect(page.locator("#villagerPreviewDialog")).not.toBeVisible();
    await expect(page.locator("#villagerBatchMax")).toHaveValue("40");
    await expect(page.locator("#villagerBatchDirty")).toBeVisible();
    expect(h.writes).toHaveLength(0);
    expect(errors).toEqual([]);
});

test("a delayed health preview leaves a pending discard confirmation reachable and focused", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    const h = await openVillagerFixture(page);
    let releasePreview;
    const held = new Promise(resolve => { releasePreview = resolve; });
    await page.route("**/api/villagers/preview", async route => { await held; await route.fallback(); });
    await page.locator('.villager-name[data-id="actor:a"]').click();
    await page.locator("#villagerDetailCurrent").fill("18");
    await page.locator("#villagerDetailPreview").click();
    await page.locator('#villagerDetail [data-action="close-detail"]').click();
    await expect(page.locator("#confirmOverlay")).toBeVisible();
    await page.locator("#confirmCancel").focus();
    releasePreview();
    await expect.poll(() => page.evaluate(() => getVillagerController().getState().busy)).toBe(false);
    await expect(page.locator("#villagerPreviewDialog")).toBeHidden();
    await expect(page.locator("#confirmCancel")).toBeFocused();
    await page.locator("#confirmCancel").click();
    await expect(page.locator("#villagerDetailCurrent")).toHaveValue("18");
    await expect(page.locator("#villagerDetailDirty")).toBeVisible();
    await page.locator("#villagerDetailPreview").click();
    await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
    await page.locator("#villagerPreviewCancel").click();
    expect(h.writes).toHaveLength(0);
    expect(errors).toEqual([]);
});

test("Ctrl+S cannot start a preferences write while a health preview is still loading", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    const h = await openVillagerFixture(page);
    let releasePreview, releasePreferences, preferencesRequests = 0;
    const previewHeld = new Promise(resolve => { releasePreview = resolve; });
    const preferencesHeld = new Promise(resolve => { releasePreferences = resolve; });
    await page.route("**/api/villagers/preview", async route => { await previewHeld; await route.fallback(); });
    await page.route("**/api/villagers/preferences", async route => {
        preferencesRequests++;
        await preferencesHeld;
        await route.fallback();
    });
    try {
        await page.locator('.villager-name[data-id="actor:a"]').click();
        await page.locator("#villagerAliasDetails > summary").click();
        await page.locator("#villagerAlias").fill("Neuer Anzeigename");
        await page.locator("#villagerDetailCurrent").fill("18");
        await page.locator("#villagerDetailPreview").click();
        await expect(page.locator("#villagerAliasSave")).toBeDisabled();
        await page.locator("#villagerAlias").press("Control+s");
        expect(await page.evaluate(() => getVillagerController().getState().preferencesBusy)).toBe(false);
        expect(preferencesRequests).toBe(0);

        releasePreview();
        await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
        await page.locator("#villagerPreviewCancel").click();
        await expect(page.locator("#villagerAlias")).toHaveValue("Neuer Anzeigename");
        await page.locator("#villagerAlias").press("Control+s");
        await expect.poll(() => preferencesRequests).toBe(1);
        releasePreferences();
        await expect(page.locator("#villagerAliasDirty")).toBeHidden();
        await expect(page.locator("#villagerDetailCurrent")).toHaveValue("18");
        expect(h.preferencesWrites).toHaveLength(1);
        expect(h.writes).toHaveLength(0);
        expect(errors).toEqual([]);
    } finally {
        releasePreview(); releasePreferences();
    }
});

test("a maximum-only edit preserves an original sub-one health value through the normal form", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    const rows = manyVillagers(1);
    rows[0].health.current = 0.5;
    const h = await openVillagerFixture(page, { rows });
    await page.locator("#villagerRows .villager-name").click();
    await page.locator("#villagerDetailMax").fill("40");
    await page.locator("#villagerDetailPreview").click();
    await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
    expect(h.previews).toHaveLength(1);
    expect(h.previews[0].changes).toEqual({ max_health: 40 });
    await saveVillagers(page);
    await expect(page.locator("#villagerPreviewDialog")).not.toBeVisible();
    await expect(page.locator("#villagerDetailMax")).toHaveValue("40");
    await expect(page.locator("#villagerDetailCurrent")).toHaveValue("0.5");
    await page.locator("#villagerDetailCurrent").fill("0.75");
    await page.locator("#villagerDetailPreview").click();
    await expect(page.locator("#villagerStatus")).toContainText("Lebenspunkte müssen zwischen 1 und 2048 liegen.");
    await expect(page.locator("#villagerPreviewDialog")).not.toBeVisible();
    expect(h.previews).toHaveLength(1);
    expect(h.writes).toHaveLength(1);
    expect(errors).toEqual([]);
});

test("a rejected stale save closes the modal so the user can rescan without Escape", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    await openVillagerFixture(page);
    let writes = 0;
    await page.route("**/api/workspace/save", route => {
        writes += 1;
        return route.fulfill({ status: 409, json: { success: false, code: "villager_preview_stale", error: "Die Änderungsvorschau ist veraltet." } });
    });
    await page.locator("#villagerSelectFiltered").click();
    await page.locator("#villagerBatchMax").fill("40");
    await page.locator("#villagerBatchPreview").click();
    await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
    await saveVillagers(page);
    await expect(page.locator("#villagerPreviewDialog")).not.toBeVisible();
    await expect(page.locator("#villagerStale")).toContainText("Veralteter Scanstand · schreibgeschützt.");
    await expect(page.locator("#villagerScan")).toBeEnabled();
    await expect(page.locator("#villagerPending")).toBeVisible();
    expect(writes).toBe(1);
    expect(errors).toEqual([]);
});

test("central save combines villager health with the loaded player inventory", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    const h = await openVillagerFixture(page, { withPlayer: true });
    await page.locator('.app-workflow-nav [data-workflow-view="inventory"]').click();
    await page.locator('.inventory-slot[data-slot="0"]').click();
    await page.locator("#detailCount").fill("7");
    expect(await page.evaluate(() => isDirty)).toBe(true);

    await page.locator('.app-workflow-nav [data-workflow-view="villagers"]').click();
    await page.locator('.villager-name[data-id="actor:a"]').click();
    await page.locator("#villagerDetailCurrent").fill("18");
    await page.locator("#villagerDetailCurrent").press("Control+s");
    await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
    await saveVillagers(page);
    await expect(page.locator("#villagerPreviewDialog")).toBeHidden();
    await expect(page.locator("#villagerDetailCurrent")).toHaveValue("18");
    await expect(page.locator("#villagerDetailDirty")).toBeHidden();
    expect(await page.evaluate(() => ({ dirty: isDirty, count: inventory[0].count }))).toEqual({ dirty: false, count: 7 });

    await page.locator('.app-workflow-nav [data-workflow-view="inventory"]').click();
    await expect(page.locator("#detailCount")).toHaveValue("7");
    await expect(page.locator("#btnUndo")).toBeDisabled();
    expect(await page.evaluate(() => isDirty)).toBe(false);
    expect(h.writes).toHaveLength(1);
    expect(h.playerWrites).toHaveLength(1);
    expect(errors).toEqual([]);
});

test("saving a player preserves villager drafts while invalidating their older world snapshot", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    const h = await openVillagerFixture(page, { withPlayer: true });
    await page.locator('.villager-name[data-id="actor:a"]').click();
    await page.locator("#villagerDetailCurrent").fill("18");
    await page.locator("#villagerAliasDetails > summary").click();
    await page.locator("#villagerAlias").fill("Noch nicht gespeichert");
    await page.locator('.app-workflow-nav [data-workflow-view="inventory"]').click();
    await page.locator('.inventory-slot[data-slot="0"]').click();
    await page.locator("#detailCount").fill("7");
    await page.keyboard.press("Control+s");
    await expect(page.locator("#saveWorkflowPanel")).toBeVisible();
    await expect(page.locator(".save-draft-warning")).toContainText("erst gespeichert, wenn du sie vormerkst");
    await page.locator("#btnSaveWorkflowRun").click();
    await expect.poll(() => page.evaluate(() => getSaveAppController().isSaving())).toBe(false);
    expect(await page.evaluate(() => isDirty)).toBe(false);

    await page.locator('.app-workflow-nav [data-workflow-view="villagers"]').click();
    await expect(page.locator("#villagerStale")).toBeVisible();
    await expect(page.locator("#villagerDetailCurrent")).toHaveValue("18");
    await expect(page.locator("#villagerDetailCurrent")).toBeDisabled();
    await expect(page.locator("#villagerAlias")).toHaveValue("Noch nicht gespeichert");
    await expect(page.locator("#villagerDraftStatus")).toBeVisible();
    expect(h.playerWrites).toHaveLength(1);
    expect(h.writes).toHaveLength(0);
    expect(h.preferencesWrites).toHaveLength(0);
    expect(errors).toEqual([]);
});

test("English tablet single editing shows real drafts and preserves aliases and regions after saving health", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 900 });
    const errors = collectBrowserErrors(page);
    const h = await openVillagerFixture(page, { locale: "en", rows: manyVillagers(10, "en") });
    await expect(page.locator("#villagersTitle")).toHaveText("Villagers");
    await expect(page.locator("#villagerMoreFilters > summary")).toContainText("filters");
    await page.locator('.villager-name[data-id="actor:resident-1"]').click();
    await expect(page.locator("#villagerTechnicalDetails > summary")).toContainText("Technical");
    await page.locator("#villagerDetailCurrent").fill("18");
    await expect(page.locator("#villagerDetailDirty")).toBeVisible();
    await expect(page.locator("#villagerDraftStatus")).toContainText(/unsaved|pending/i);
    await page.locator("#villagerDetailCurrent").fill("12");
    await expect(page.locator("#villagerDetailDirty")).toBeHidden();
    await expect(page.locator("#villagerDraftStatus")).toBeHidden();
    await page.locator("#villagerAliasDetails > summary").click();
    await page.locator("#villagerAlias").fill("Bookkeeper");
    await page.locator("#villagerDetailMax").fill("40");
    await page.locator("#villagerDetailHeal").check();
    await page.locator("#villagerDetailReset").click();
    await expect(page.locator("#villagerDetailMax")).toHaveValue("20");
    await expect(page.locator("#villagerDetailCurrent")).toHaveValue("12");
    await expect(page.locator("#villagerAlias")).toHaveValue("Bookkeeper");
    await expect(page.locator("#villagerAliasDirty")).toBeVisible();
    await page.locator("#villagerRegionsToggle").click();
    await page.locator("#villagerRegionName").fill("Trading hall");
    await page.locator("#villagerDetailCurrent").fill("18");
    await page.locator('#villagerDetailHealthForm button[type="submit"]').click();
    await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
    expect(h.previews[0].selection.map(row => row.id)).toEqual(["actor:resident-1"]);
    await saveVillagers(page);
    await expect(page.locator("#villagerPreviewDialog")).toBeHidden();
    await expect(page.locator("#villagerDetailCurrent")).toHaveValue("18");
    await expect(page.locator("#villagerDetailDirty")).toBeHidden();
    await expect(page.locator("#villagerAlias")).toHaveValue("Bookkeeper");
    await expect(page.locator("#villagerRegionName")).toHaveValue("Trading hall");
    await expect(page.locator("#villagerDraftStatus")).toContainText(/unsaved|pending/i);
    expect(h.preferencesWrites).toHaveLength(0);
    expect(h.writes).toHaveLength(1);
    expect(h.scans).toHaveLength(2);
    expect(errors).toEqual([]);
});

test("keyboard review targets the focused villager and closing details restores row focus", async ({ page }) => {
    const h = await openVillagerFixture(page);
    await page.locator('#villagerRows input[data-action="select"][data-id="actor:b"]').check();
    await expect(page.locator("#villagerDetail")).toBeHidden();
    await page.locator("#villagerBatchMax").fill("40");
    for (const closeWith of ["escape", "button"]) {
        await page.locator("#villagerBatchPreview").click();
        await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
        if (closeWith === "escape") await page.keyboard.press("Escape");
        else await page.locator("#villagerPreviewClose").click();
        await expect(page.locator("#villagerPreviewDialog")).toBeHidden();
        await expect(page.locator("#villagerBatchPreview")).toBeFocused();
        await expect(page.locator("#villagerBatchMax")).toHaveValue("40");
        await expect(page.locator('#villagerRows input[data-action="select"][data-id="actor:b"]')).toBeChecked();
    }
    const name = page.locator('.villager-name[data-id="actor:a"]');
    await name.focus(); await name.press("Enter");
    await page.locator("#villagerDetailCurrent").fill("18");
    await page.locator("#villagerDetailCurrent").press("Control+s");
    await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
    expect(h.previews.at(-1).selection.map(row => row.id)).toEqual(["actor:a"]);
    expect(h.previews.at(-1).changes.current_health).toBe(18);
    await page.keyboard.press("Escape");
    await expect(page.locator("#villagerPreviewDialog")).toBeHidden();
    await expect(page.locator("#villagerDetail")).toBeVisible();
    await expect(page.locator("#villagerDetailCurrent")).toBeFocused();
    await expect(page.locator("#villagerDetailCurrent")).toHaveValue("18");
    await page.locator("#villagerDetailReset").click();
    await expect(page.locator("#villagerBatchMax")).toHaveValue("40");
    await page.locator("#villagerDetailHealAction").click();
    await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
    expect(h.previews.at(-1).selection.map(row => row.id)).toEqual(["actor:a"]);
    expect(h.previews.at(-1).changes.heal).toBe(true);
    expect(h.previews.at(-1).changes.current_health).toBeUndefined();
    await page.locator("#villagerPreviewCancel").click();
    await expect(page.locator("#villagerDetailHealAction")).toBeFocused();
    await page.locator("#villagerDetailReset").click();
    await page.locator("#villagerDetailTitle").focus();
    await page.keyboard.press("Escape");
    await expect(page.locator("#villagerDetail")).toBeHidden();
    await expect(name).toBeFocused();
    await expect(page.locator("#villagerBatchDirty")).toBeVisible();
    expect(h.writes).toHaveLength(0);
});

test("unsupported records explain read-only fields and protected maxima still allow current health", async ({ page }) => {
    const rows = manyVillagers(2);
    rows[0].health.max_editable = false;
    rows[0].health.max_reason = "Dieses Maximum bleibt geschützt.";
    rows[1].editable = false;
    rows[1].health = { current: 12, max: 20, editable: false, max_editable: false, reason: "Älteres Format: nur lesen." };
    const h = await openVillagerFixture(page, { rows });
    await page.locator('.villager-name[data-id="actor:resident-2"]').click();
    await expect(page.locator("#villagerDetail")).toContainText("Älteres Format: nur lesen.");
    await expect(page.locator("#villagerDetailCurrent")).toBeDisabled();
    await page.locator('.villager-name[data-id="actor:resident-1"]').click();
    await expect(page.locator("#villagerDetail")).toContainText("Dieses Maximum bleibt geschützt.");
    await expect(page.locator("#villagerDetailMax")).toBeDisabled();
    await expect(page.locator("#villagerDetailCurrent")).toBeEnabled();
    await page.locator("#villagerDetailCurrent").fill("18");
    await page.locator('#villagerDetailHealthForm button[type="submit"]').click();
    await expect(page.locator("#villagerPreviewDialog")).toBeVisible();
    expect(h.previews[0].changes).toEqual({ current_health: 18 });
    expect(h.writes).toHaveLength(0);
});

test("read-only viewer retains discovery and detail access while all edit forms stay protected", async ({ page }) => {
    const h = await openVillagerFixture(page, { readOnly: true });
    await page.locator('.villager-name[data-id="actor:a"]').click();
    await expect(page.locator("#villagerDetailMax")).toBeDisabled();
    await expect(page.locator("#villagerDetailCurrent")).toBeDisabled();
    await page.locator("#villagerAliasDetails > summary").click();
    await expect(page.locator("#villagerAlias")).toBeDisabled();
    await expect(page.locator("#villagerAliasSave")).toBeDisabled();
    await page.locator("#villagerRegionsToggle").click();
    await expect(page.locator("#villagerRegionName")).toBeDisabled();
    await expect(page.locator("#villagerRegionSave")).toBeDisabled();
    expect(h.details).toHaveLength(1);
    expect(h.previews).toHaveLength(0);
    expect(h.preferencesWrites).toHaveLength(0);
    expect(h.writes).toHaveLength(0);
});

test("empty scans and recoverable failures remain distinct from a populated world", async ({ page }) => {
    const h = await openVillagerFixture(page, { rows: [] });
    await expect(page.locator("#villagerRows")).toContainText(/Keine.*Dorfbewohner/);
    await expect(page.locator("#villagerBatchForm")).toBeHidden();
    const failure = route => route.fulfill({ status: 503, json: { success: false, error: "Lesen derzeit nicht möglich." } });
    await page.route("**/api/villagers/scan", failure);
    await page.locator("#villagerScan").click();
    await expect(page.locator("#villagerStatus")).toContainText("Lesen derzeit nicht möglich.");
    await expect(page.locator("#villagerScan")).toBeEnabled();
    await page.unroute("**/api/villagers/scan", failure);
    h.rows.push(...manyVillagers(10));
    await page.locator("#villagerScan").click();
    await expect(page.locator("#villagerRows .villager-name")).toHaveCount(10);
    await expect(page.locator("#villagerStatus")).not.toContainText("Lesen derzeit nicht möglich.");
});


for (const waitForDetail of [true, false]) {
    test(`a pending alias save stays clean when reopened detail loads ${waitForDetail ? "before" : "after"} its response`, async ({ page }) => {
        const errors = collectBrowserErrors(page);
        const h = await openVillagerFixture(page);
        let releasePreferences, releaseDetail, preferencesRequests = 0, detailRequests = 0;
        const preferencesHeld = new Promise(resolve => { releasePreferences = resolve; });
        const detailHeld = new Promise(resolve => { releaseDetail = resolve; });
        await page.route("**/api/villagers/preferences", async route => {
            preferencesRequests++;
            await preferencesHeld;
            await route.fallback();
        });
        try {
            await page.locator('.villager-name[data-id="actor:a"]').click();
            await page.locator("#villagerAliasDetails > summary").click();
            await page.locator("#villagerAlias").fill("Hauptbibliothek");
            await page.locator("#villagerAliasSave").click();
            await expect.poll(() => preferencesRequests).toBe(1);
            await page.locator('#villagerDetail [data-action="close-detail"]').click();
            await page.locator("#confirmOk").click();
            await expect(page.locator("#villagerDetail")).toBeHidden();
            if (!waitForDetail) await page.route("**/api/villagers/detail", async route => {
                detailRequests++;
                await detailHeld;
                await route.fallback();
            });
            await page.locator('.villager-name[data-id="actor:a"]').click();
            if (waitForDetail) {
                await page.locator("#villagerAliasDetails > summary").click();
                await expect(page.locator("#villagerAlias")).toHaveValue("");
            } else await expect.poll(() => detailRequests).toBe(1);
            releasePreferences();
            await expect.poll(() => h.preferencesWrites.length).toBe(1);
            await expect.poll(() => page.evaluate(() => getVillagerController().getState().preferencesBusy)).toBe(false);
            releaseDetail();
            if (!waitForDetail) await page.locator("#villagerAliasDetails > summary").click();
            await expect(page.locator("#villagerAlias")).toHaveValue("Hauptbibliothek");
            await expect(page.locator("#villagerAliasDirty")).toBeHidden();
            await expect(page.locator("#villagerAliasSave")).toBeDisabled();
            await expect(page.locator("#villagerDetailTitle")).toHaveText("Bücherwart");
            await page.locator("#villagerAlias").press("Control+s");
            expect(h.preferencesWrites).toHaveLength(1);
            expect(h.writes).toHaveLength(0);
            expect(errors).toEqual([]);
        } finally {
            releasePreferences(); releaseDetail();
        }
    });
}

for (const [width, enlargedText] of [[1440, false], [768, false], [390, false], [768, true]]) {
    test(`staged health and supplies share one world-only save at ${width}px${enlargedText ? " with enlarged text" : ""}`, async ({ page }, testInfo) => {
        await page.setViewportSize({width, height: 1000});
        const errors = collectBrowserErrors(page);
        const h = await openVillagerFixture(page);
        if (enlargedText) await page.addStyleTag({content: ":root { font-size: 20px; }"});
        await openVillagerStock(page);
        await page.locator("#villagerDetailCurrent").fill("18");
        await page.locator("#villagerDetailPreview").click();
        await page.locator("#villagerSave").click();
        expect(h.writes).toHaveLength(0);
        await page.locator("#villagerStockCount0").fill("9");
        await page.locator("#villagerInventoryPreview").click();
        await page.locator("#villagerSave").click();
        expect(h.writes).toHaveLength(0);
        await expect(page.locator("#villagerPendingRows button")).toHaveCount(2);
        await page.locator("#villagerReviewPending").click();
        await expect(page.locator(".save-comparison tbody tr").filter({ hasText: "12 / 20" }).locator("td")).toHaveText(["12 / 20", "18 / 20"]);
        await expect(page.locator("#saveWorkflowSummary")).toContainText("9 × Brot");
        await expect(page.locator(".save-workflow-target")).toContainText("1 Dorfbewohner");
        await expect(page.locator(".save-workflow-target")).not.toContainText("Spieler");
        await expect(page.locator("#btnSaveWorkflowRun")).toBeEnabled();
        if (enlargedText) {
            for (const button of [page.locator("#btnHelp"), page.locator('.layout-context-chip[data-workflow-view="world"]')]) {
                await button.focus();
                await expect(button).toBeInViewport({ratio: 1});
            }
        }
        const pageWidth = await page.evaluate(() => ({
            viewport: innerWidth,
            document: document.documentElement.scrollWidth,
            overflow: [...document.querySelectorAll("body *")].flatMap(element => {
                const rect = element.getBoundingClientRect();
                return rect.width && rect.right > innerWidth + 1
                    ? [{element: element.id || element.className || element.tagName, right: rect.right, width: rect.width}]
                    : [];
            }),
        }));
        expect(pageWidth.document, JSON.stringify(pageWidth)).toBeLessThanOrEqual(pageWidth.viewport + 1);
        const screenshotName = `central-save-${width}${enlargedText ? "-enlarged" : ""}.png`;
        const directory = process.env.MCBE_MAP_QA_DIR;
        if (directory) await fs.mkdir(directory, {recursive: true});
        await page.screenshot({path: directory ? path.join(directory, screenshotName) : testInfo.outputPath(screenshotName), fullPage: true});
        await page.locator("#btnSaveWorkflowRun").click();
        await expect.poll(() => h.writes.length).toBe(1);
        await expect.poll(() => page.evaluate(() => isDirty)).toBe(false);
        expect(h.writes[0].villager_previews).toHaveLength(2);
        expect(h.rows[0].health.current).toBe(18);
        expect(h.inventories.get("actor:a").slots[0].item.count).toBe(9);
        expect(h.playerWrites).toHaveLength(0);
        expect(errors).toEqual([]);
    });
}

test("removing one staged preview retains the other and writes nothing", async ({page}) => {
    const h = await openVillagerFixture(page);
    await openVillagerStock(page);
    await page.locator("#villagerDetailCurrent").fill("18");
    await page.locator("#villagerDetailPreview").click();
    await page.locator("#villagerSave").click();
    await page.locator("#villagerStockCount0").fill("9");
    await page.locator("#villagerInventoryPreview").click();
    await page.locator("#villagerSave").click();
    await page.locator("#villagerPendingRows button").first().click();
    await expect(page.locator("#villagerPendingRows button")).toHaveCount(1);
    await page.locator("#villagerReviewPending").click();
    await expect(page.locator("#saveWorkflowSummary")).not.toContainText("18 / 20");
    await expect(page.locator("#saveWorkflowSummary")).toContainText("9 × Brot");
    await page.locator("#btnReviewDiscardChanges").click();
    await page.locator("#confirmOk").click();
    await expect(page.locator("#btnSaveWorkflowRun")).toBeDisabled();
    expect(h.writes).toHaveLength(0);
});

test("an unreadable world-only commit blocks replay until the world is reloaded", async ({page}) => {
    await openVillagerFixture(page);
    let requests = 0;
    await page.route("**/api/workspace/save", route => { requests++; return route.fulfill({status: 200, body: "incomplete"}); });
    await page.locator('.villager-name[data-id="actor:a"]').click();
    await page.locator("#villagerDetailCurrent").fill("18");
    await page.locator("#villagerDetailPreview").click();
    await saveVillagers(page, {returnToVillagers: false});
    await expect(page.locator("#btnSaveWorkflowRun")).toBeDisabled();
    await page.evaluate(() => saveCurrentPlayer({skipReview: true}));
    expect(requests).toBe(1);
    expect(await page.evaluate(() => getVillagerController().getPendingChanges().length)).toBe(1);
});

for (const withPlayer of [false, true]) {
    test(`reloading the same world discards villager staging only after a successful read (${withPlayer ? "player" : "world-only"})`, async ({page}) => {
        const h = await openVillagerFixture(page, {withPlayer});
        await page.locator('.villager-name[data-id="actor:a"]').click();
        await page.locator("#villagerDetailCurrent").fill("18");
        await page.locator("#villagerDetailPreview").click();
        await page.locator("#villagerSave").click();
        await page.locator('.layout-context-chip[data-workflow-view="world"]').click();

        await page.locator("#btnLoad").click();
        await page.locator("#confirmCancel").click();
        await expect(page.locator("#confirmOverlay")).toBeHidden();
        expect(await page.evaluate(() => getVillagerController().getPendingChanges().length)).toBe(1);
        expect(await page.evaluate(() => isDirty)).toBe(true);

        const failRead = route => route.fulfill({json: {success: false, error: "Welt vorübergehend nicht lesbar."}});
        await page.route("**/api/players", failRead);
        await page.locator("#btnLoad").click();
        await page.locator("#confirmOk").click();
        await expect(page.locator("#loadingOverlay")).toBeHidden();
        expect(await page.evaluate(() => getVillagerController().getPendingChanges().length)).toBe(1);
        expect(await page.evaluate(() => isDirty)).toBe(true);
        await page.unroute("**/api/players", failRead);

        await page.locator("#btnLoad").click();
        await page.locator("#confirmOk").click();
        await expect(page.locator("#loadingOverlay")).toBeHidden();
        expect(await page.evaluate(() => getVillagerController().getPendingChanges().length)).toBe(0);
        expect(await page.evaluate(() => getVillagerController().getState().loaded)).toBe(false);
        expect(await page.evaluate(() => isDirty)).toBe(false);
        await page.locator('.app-workflow-nav [data-workflow-view="villagers"]').click();
        await expect.poll(() => h.scans.length).toBe(2);
        await expect(page.locator("#villagerPending")).toBeHidden();
        expect(h.writes).toHaveLength(0);
    });
}

test("player list refresh and export-only selection preserve saveable villager staging", async ({page}) => {
    const errors = collectBrowserErrors(page);
    const h = await openVillagerFixture(page);
    await page.locator('.villager-name[data-id="actor:a"]').click();
    await page.locator("#villagerDetailCurrent").fill("18");
    await page.locator("#villagerDetailPreview").click();
    await page.locator("#villagerSave").click();
    await page.route("**/api/players", route => route.fulfill({json: {
        success: true, world_name: "Villager Test World", server_guard_epoch: 1, server_guard_token: "villager-guard",
        players: [{player_key: "export-only", label: "Archivspieler", editable: false, exportable: true}],
    }}));
    await page.locator('.layout-context-chip[data-workflow-view="player"]').click();
    await page.locator("#btnRefreshPlayers").click();
    await expect(page.locator('.player-row[data-player-key="export-only"]')).toBeVisible();
    await expect(page.locator("#confirmOverlay")).toBeHidden();
    expect(await page.evaluate(() => isDirty)).toBe(true);
    expect(await page.evaluate(() => getVillagerController().getPendingChanges().length)).toBe(1);
    await page.locator('.player-row[data-player-key="export-only"]').click();
    await expect(page.locator("#confirmOverlay")).toBeHidden();
    await expect.poll(() => page.evaluate(() => currentPlayerKey)).toBe("export-only");
    expect(await page.evaluate(() => isDirty)).toBe(true);
    await page.locator('#layoutSaveAction').click();
    await expect(page.locator("#btnSaveWorkflowRun")).toBeEnabled();
    await page.locator("#btnSaveWorkflowRun").click();
    await expect.poll(() => h.writes.length).toBe(1);
    expect(h.writes[0].player_key).toBeUndefined();
    expect(h.rows[0].health.current).toBe(18);
    expect(errors).toEqual([]);
});


for (const width of [1440, 390]) {
    test(`Minecraft names use central save and preserve other drafts at ${width}px`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width, height: 1000 });
        const errors = collectBrowserErrors(page);
        const h = await openVillagerFixture(page, { preferences: { aliases: { "actor:a": "Bibliothek" } } });
        await page.locator('.villager-name[data-id="actor:a"]').click();
        await expect(page.locator("#villagerName")).toHaveValue("Bücherwart");
        await expect(page.locator("#villagerNamePreview")).toBeDisabled();
        await page.locator("#villagerDetailCurrent").fill("18");
        await page.locator("#villagerName").fill('Jörg <img src=x onerror=alert(1)> 🐑');
        await page.locator("#villagerName").press("Control+s");
        await expect(page.locator("#villagerPreviewRows")).toContainText('Jörg <img src=x onerror=alert(1)> 🐑');
        await expect(page.locator("#villagerPreviewRows img")).toHaveCount(0);
        expect(h.previews.at(-1).changes).toEqual({ name: 'Jörg <img src=x onerror=alert(1)> 🐑' });
        await page.locator("#villagerSave").click();
        expect(h.writes).toHaveLength(0);
        await expect(page.locator("#villagerDetailCurrent")).toHaveValue("18");
        await expect(page.locator("#villagerNameDirty")).toBeHidden();
        await page.locator("#villagerDetailPreview").click();
        await page.locator("#villagerSave").click();
        await page.locator("#villagerReviewPending").click();
        const rename = page.locator(".save-comparison tbody tr").filter({ hasText: "Name in Minecraft" });
        await expect(rename.locator("td")).toHaveText(["Bücherwart", 'Jörg <img src=x onerror=alert(1)> 🐑']);
        await expect(rename.locator("img")).toHaveCount(0);
        expect(h.writes).toHaveLength(0);
        await page.locator("#btnSaveWorkflowRun").click();
        await expect.poll(() => h.writes.length).toBe(1);
        expect(h.writes[0].villager_previews).toHaveLength(2);
        await expect.poll(() => page.evaluate(() => getSaveAppController().isSaving())).toBe(false);
        await page.locator('.app-workflow-nav [data-workflow-view="villagers"]').click();
        await expect(page.locator("#villagerName")).toHaveValue('Jörg <img src=x onerror=alert(1)> 🐑');
        await expect(page.locator("#villagerDetailCurrent")).toHaveValue("18");
        await expect(page.locator("#villagerDetailTitle")).toHaveText('Jörg <img src=x onerror=alert(1)> 🐑');
        await expect(page.locator("#villagerDetail img")).toHaveCount(0);
        await page.locator("#villagerAliasDetails > summary").click();
        await expect(page.locator("#villagerAlias")).toHaveValue("Bibliothek");
        expect(h.preferencesWrites).toHaveLength(0);
        await page.locator("#villagerDetailTitle").scrollIntoViewIfNeeded();
        await page.screenshot({ path: testInfo.outputPath(`villager-name-${width}.png`), fullPage: true });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
        expect(errors).toEqual([]);
    });
}

test("removing a Minecraft name is reviewed explicitly, cancellable and persisted", async ({ page }) => {
    const h = await openVillagerFixture(page);
    await page.locator('.villager-name[data-id="actor:a"]').click();
    await page.locator("#villagerNameRemove").click();
    await expect(page.locator("#villagerName")).toBeFocused();
    await expect(page.locator("#villagerName")).toHaveValue("");
    await expect(page.locator("#villagerNameDirty")).toBeVisible();
    await page.locator("#villagerNameReset").click();
    await expect(page.locator("#villagerName")).toHaveValue("Bücherwart");
    await expect(page.locator("#villagerNameDirty")).toBeHidden();
    await page.locator("#villagerNameRemove").click();
    await page.locator("#villagerName").press("Enter");
    await expect(page.locator("#villagerPreviewRows")).toContainText("Ohne Namen");
    await page.locator("#villagerPreviewCancel").click();
    await expect(page.locator("#villagerName")).toHaveValue("");
    expect(h.writes).toHaveLength(0);
    await page.locator("#villagerNamePreview").click();
    await saveVillagers(page);
    expect(h.rows[0].name).toBe("");
    await expect(page.locator("#villagerName")).toHaveValue("");
    await expect(page.locator("#villagerNameRemove")).toBeDisabled();
    await expect(page.locator("#villagerDetailTitle")).toContainText("Dorfbewohner #");
});

test("name drafts survive health saves and leaving a detail requires a discard decision", async ({ page }) => {
    const h = await openVillagerFixture(page);
    await page.locator('.villager-name[data-id="actor:a"]').click();
    await page.locator("#villagerName").fill("Offener Name");
    await page.locator('.villager-name[data-id="actor:b"]').click();
    await expect(page.locator("#confirmOverlay")).toBeVisible();
    await page.locator("#confirmCancel").click();
    await expect(page.locator("#villagerName")).toHaveValue("Offener Name");
    await page.locator("#villagerDetailCurrent").fill("18");
    await page.locator("#villagerDetailPreview").click();
    await saveVillagers(page);
    await expect(page.locator("#villagerName")).toHaveValue("Offener Name");
    await expect(page.locator("#villagerNameDirty")).toBeVisible();
    expect(h.rows[0].name).toBe("Bücherwart");
    expect(h.previews).toHaveLength(1);
});

test("invalid name lengths, read-only worlds and unsupported actors block name writes", async ({ page }) => {
    const h = await openVillagerFixture(page);
    await page.locator('.villager-name[data-id="actor:a"]').click();
    await page.locator("#villagerName").fill("🐑".repeat(81));
    await page.locator("#villagerName").press("Control+s");
    await expect(page.locator("#villagerStatus")).toContainText("höchstens 80 Zeichen");
    expect(h.previews).toHaveLength(0);
    await page.locator("#villagerNameReset").click();
    await page.locator('.villager-name[data-id="legacy:c"]').click();
    await expect(page.locator("#villagerName")).toBeDisabled();
    await expect(page.locator("#villagerNamePreview")).toBeDisabled();
    await expect(page.locator("#villagerNameRemove")).toBeDisabled();
});

test("Minecraft name controls remain read-only in viewer mode", async ({ page }) => {
    const h = await openVillagerFixture(page, { readOnly: true });
    await page.locator('.villager-name[data-id="actor:a"]').click();
    for (const id of ["villagerName", "villagerNamePreview", "villagerNameRemove"]) await expect(page.locator(`#${id}`)).toBeDisabled();
    expect(h.previews).toHaveLength(0);
});


test("an unchanged stored name with whitespace does not become a draft after another field is saved", async ({ page }) => {
    const rows = manyVillagers(1);
    rows[0].name = "  Egon  ";
    const h = await openVillagerFixture(page, { rows });
    await page.locator("#villagerRows .villager-name").click();
    await page.locator("#villagerDetailCurrent").fill("18");
    await page.locator("#villagerDetailPreview").click();
    await saveVillagers(page);
    await expect(page.locator("#villagerName")).toHaveValue("  Egon  ");
    await expect(page.locator("#villagerNameDirty")).toBeHidden();
    await expect(page.locator("#villagerNamePreview")).toBeDisabled();
    expect(h.previews).toHaveLength(1);
});

for (const [width, locale] of [[1440, "de"], [390, "de"], [1440, "en"], [390, "en"]]) {
    test(`career preview keeps consequences readable at ${width}px in ${locale}`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width, height: 1000 });
        const dictionary = JSON.parse(await fs.readFile(path.resolve("static/i18n/en.json"), "utf8"));
        const t = key => locale === "en" ? dictionary[key] || key : key;
        const resident = { ...manyVillagers(1, locale)[0], trade_tier: 4, trade_tier_label: t("Meister"), trade_experience: 250,
            career: { editable: true, profession: "librarian", trade_tier: 4, trade_experience: 250,
                profession_editable: true, tier_editable: true, can_set_tier_on_profession_change: true,
                professions: [{ id: "librarian", label: t("Bibliothekar"), job_site: t("Lesepult") }, { id: "farmer", label: t("Farmer"), job_site: t("Komposter") }],
                tiers: ["Neuling", "Lehrling", "Geselle", "Experte", "Meister"].map((label, value) => ({ value, label: t(label) })) } };
        await openVillagerFixture(page, { rows: [resident], locale });
        const warnings = [t("Der Berufswechsel setzt Handelsangebote und Handelserfahrung zurück."),
            t("Arbeitsplatz im Spiel ersetzen: {job_site}.").replace("{job_site}", t("Komposter"))];
        await page.route("**/api/villagers/preview", route => route.fulfill({ json: { success: true, change_count: 1, preview_token: "career-layout",
            rows: [{ id: resident.id, kind: "career", status: "changed", warnings,
                before: { profession_label: t("Bibliothekar"), trade_tier_label: t("Meister"), trade_experience: 250 },
                after: { profession_label: t("Farmer"), trade_tier_label: t("Neuling"), trade_experience: 0 } }] } }));
        await page.locator("#villagerRows .villager-name").click();
        await page.locator("#villagerCareerDetails > summary").click();
        await page.locator("#villagerCareerProfession").selectOption("farmer");
        await page.locator("#villagerDetail").screenshot({ path: testInfo.outputPath("career-detail.png") });
        await page.locator("#villagerCareerPreview").click();
        const notes = page.locator("#villagerPreviewCareerNotes");
        await expect(notes).toBeVisible();
        await expect(notes.locator("p")).toHaveCount(1);
        for (const warning of warnings) await expect(notes).toContainText(warning);
        await expect(page.locator("#villagerPreviewRows")).not.toContainText(warnings[0]);
        expect(await page.locator(".villager-preview-table-scroll").evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        await page.locator("#villagerPreviewDialog").screenshot({ path: testInfo.outputPath("career-preview.png") });
        await page.locator("#villagerSave").click();
        await expect(page.locator("#villagerPreviewDialog")).toBeHidden();
        await page.locator("#villagerReviewPending").click();
        await expect(page.locator("#saveWorkflowPanel")).toContainText(t("Beruf und Handelsstufe"));
        await expect(page.locator("#saveWorkflowPanel")).toContainText(t("Meister") + " · 250 XP");
        await expect(page.locator("#saveWorkflowPanel")).toContainText(t("Neuling") + " · 0 XP");
        await captureBrowserEvidence(page, "career-save-" + width + "-" + locale, "#saveWorkflowPanel");
    });
}

test("review groups the one affected player and distinct staged villagers in one save", async ({page}) => {
    const errors = collectBrowserErrors(page);
    const h = await openVillagerFixture(page, { withPlayer: true });
    const stage = async (id, value) => {
        await page.locator(`#villagerRows .villager-name[data-id="${id}"]`).click();
        await page.locator("#villagerDetailCurrent").fill(value);
        await page.locator("#villagerDetailPreview").click();
        await page.locator("#villagerSave").click();
    };
    await stage("actor:a", "18");
    await stage("actor:b", "16");
    await page.locator("#villagerReviewPending").click();
    await expect(page.locator(".save-workflow-target")).toContainText("2 Dorfbewohner");
    await expect(page.locator("#saveWorkflowSummary")).not.toContainText("Testspieler");
    await page.locator("#btnLeaveReview").click();
    await expect(page.locator("#villagerReviewPending")).toBeFocused();
    await page.locator('.app-workflow-nav [data-workflow-view="inventory"]').click();
    await page.locator('.inventory-slot[data-slot="0"]').click();
    await page.locator("#detailCount").fill("7");
    await page.keyboard.press("Control+s");
    const table = page.locator(".save-comparison");
    await expect(table.locator("thead th")).toHaveText(["3 Änderungen", "Vorher", "Nachher"]);
    await expect(table.locator('[scope="rowgroup"]')).toHaveText(["Spieler Testspieler", "2 Dorfbewohner"]);
    await expect(table.locator("tbody").first()).toContainText("Hotbar 1");
    await expect(table.locator("tbody").last()).toContainText("Bücherwart");
    await expect(table.locator("tbody").last()).toContainText("Rüdiger");
    await expect(page.locator(".save-draft-warning")).toHaveCount(0);
    expect(h.writes).toHaveLength(0);
    await page.locator("#btnSaveWorkflowRun").click();
    await expect.poll(() => h.writes.length).toBe(1);
    expect(h.writes[0].villager_previews).toHaveLength(2);
    expect(h.writes[0].inventory.find(item => item.slot === 0)).toMatchObject({count: 7});
    await expect.poll(() => page.evaluate(() => getSaveAppController().isSaving())).toBe(false);
    expect(h.rows.slice(0, 2).map(row => row.health.current)).toEqual([18, 16]);
    expect(errors).toEqual([]);
});

test("a thousand staged villagers stay bounded and page changes keep the whole batch", async ({page}) => {
    test.setTimeout(60_000);
    const errors = collectBrowserErrors(page);
    const rows = manyVillagers(1000).map((row, i) => ({...row, name: "Bewohner " + String(i + 1).padStart(4, "0")}));
    const h = await openVillagerFixture(page, {rows});
    await page.locator("#villagerSelectFiltered").click();
    await page.locator("#villagerBatchMax").fill("40");
    await page.locator("#villagerBatchHeal").check();
    await page.locator("#villagerBatchPreview").click();
    await expect(page.locator("#villagerPreviewSummary")).toContainText("1000 Änderungen");
    await page.locator("#villagerSave").click();
    await page.locator("#villagerReviewPending").click();
    const range = page.locator("#saveResidentPage");
    await expect(range.locator("option")).toHaveCount(20);
    await expect(page.locator("#saveWorkflowSummary")).toContainText("Gespeichert werden alle 1000 Änderungen.");
    const table = page.locator(".save-comparison");
    await expect(table.locator("tbody tr")).toHaveCount(50);
    const names = new Set(await table.locator("tbody th").allTextContents());
    await range.selectOption("19");
    await expect(range).toBeFocused();
    await expect(range.locator("option:checked")).toHaveText("951–1000 von 1000");
    await expect(table.locator("tbody tr")).toHaveCount(50);
    expect((await table.locator("tbody th").allTextContents()).some(name => names.has(name))).toBe(false);
    for (const width of [1440, 390, 320]) {
        await page.setViewportSize({width, height: 900});
        const list = page.locator("#saveComparedValues");
        expect((await list.boundingBox()).height).toBeLessThanOrEqual(433);
        expect(await list.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
        await captureBrowserEvidence(page, `grosspruefung-${width}`, "#saveWorkflowPanel");
    }
    const list = page.locator("#saveComparedValues");
    await list.focus();
    await list.evaluate(node => { node.scrollTop = node.scrollHeight; });
    const offset = await list.evaluate(node => node.scrollTop);
    expect(offset).toBeGreaterThan(0);
    await page.evaluate(() => refreshServerStatus());
    await expect(list).toBeFocused();
    expect(await list.evaluate(node => node.scrollTop)).toBe(offset);
    await expect(range).toHaveValue("19");
    const copied = await page.evaluate(() => buildChangeSummaryText(buildChangeSummary({limit: Infinity})));
    expect(copied).toContain("Bewohner 0001");
    expect(copied).toContain("Bewohner 1000");
    expect(copied).not.toContain("Spieler:");
    expect(h.writes).toHaveLength(0);
    await page.locator("#btnSaveWorkflowRun").click();
    await expect.poll(() => h.writes.length).toBe(1);
    expect(h.rows.filter(row => row.health.current === 40)).toHaveLength(1000);
    expect(errors).toEqual([]);
});

for (const choice of ["save", "discard", "world only"]) {
    test("player switch handles staged villagers separately from player edits on " + choice, async ({ page }) => {
        const errors = collectBrowserErrors(page);
        const h = await openVillagerFixture(page, { withPlayer: true, withSecondPlayer: true });
        await page.locator('.villager-name[data-id="actor:a"]').click();
        await page.locator("#villagerDetailCurrent").fill("18");
        await page.locator("#villagerDetailPreview").click();
        await page.locator("#villagerSave").click();
        if (choice === "save") {
            await page.locator('.app-workflow-nav [data-workflow-view="inventory"]').click();
            await page.locator('.inventory-slot[data-slot="0"]').click();
            await page.locator("#detailCount").fill("7");
            await page.locator("#btnCloseDetail").click();
        } else if (choice === "discard") {
            await page.evaluate(() => getMountController().setPendingMounts([{
                id: "synthetic-mount", mountType: "minecraft:donkey", mountLabel: "Esel", worldPath,
                playerKey: currentPlayerKey, createMode: "synthetic_full", selectedPosition: { x: 2, y: 64, z: 2 },
                safetyStatus: "unchecked", allowUncheckedPlacement: true,
            }], { renderPanel: false }));
        }
        await page.locator('.layout-context-chip[data-workflow-view="player"]').click();
        await page.locator('.player-row[data-player-key="second"]').click();
        if (choice !== "world only") {
            await expect(page.locator("#confirmMessage")).toContainText("eine Änderung");
            await expect(page.locator("#confirmMessage")).toContainText("Dorfbewohner");
            if (choice === "save") {
                await page.locator("#confirmOk").click();
                await expect(page.locator("#saveWorkflowSummary")).toContainText("2 Änderungen");
                await expect(page.locator("#saveWorkflowSummary")).toContainText("Bücherwart");
                await page.locator("#btnSaveWorkflowRun").click();
            } else {
                await expect(page.locator("#confirmMessage")).toContainText("Reittiere");
                await captureBrowserEvidence(page, "spielerwechsel-mit-dorfbewohnern");
                await page.locator("#confirmDiscard").click();
            }
        }
        await expect.poll(() => page.evaluate(() => currentPlayerKey)).toBe("second");
        await expect(page.locator("#confirmOverlay")).toBeHidden();
        expect(await page.evaluate(() => getMountController().getPendingMounts().length)).toBe(0);
        expect(await page.evaluate(() => getVillagerController().getPendingChanges().length)).toBe(choice === "save" ? 0 : 1);
        expect(await page.evaluate(() => isDirty)).toBe(choice !== "save");
        expect(h.writes).toHaveLength(choice === "save" ? 1 : 0);
        if (choice === "save") {
            expect(h.writes[0].player_key).toBe("villager-test-player");
            expect(h.writes[0].villager_previews).toHaveLength(1);
            expect(h.rows[0].health.current).toBe(18);
        }
        expect(errors).toEqual([]);
    });
}

test("villager map resolves coincident residents by name and height without opening the wrong record", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const rows = manyVillagers(22).map((row, i) => ({ ...row, dimension: 0, position: { x: 10, y: 64 + i, z: 8 } }));
    const h = await openVillagerFixture(page, { rows });
    await page.locator("#villagerMapToggle").click();
    const cluster = page.locator(".villager-map-cluster");
    await expect(cluster).toHaveText("22");
    await page.locator("#villagerMap").press("PageDown");
    await expect(cluster).toBeFocused();
    await page.keyboard.press("Enter");
    const dialog = page.locator("#villagerMapChoices"), list = dialog.locator("#villagerMapChoicesList button");
    await expect(list).toHaveCount(20);
    await expect(list.first()).toContainText("10 / 64 / 8");
    await expect(list.first()).toContainText("Verletzt");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(h.details).toHaveLength(0);
    await cluster.click();
    await dialog.locator("#villagerMapChoicesMore").click();
    await expect(list).toHaveCount(22);
    await list.filter({ hasText: "Bewohner 021" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator("#villagerDetailTitle")).toHaveText("Bewohner 021");
    await expect(cluster).toHaveClass(/active/);
    await page.locator('#villagerDetail [data-action="close-detail"]').click();
    await expect(cluster).toBeFocused();
    await expect(cluster).toBeInViewport();
    expect(h.details).toHaveLength(1);
    expect(h.writes).toHaveLength(0);
});

test("villager map has one tab stop and keyboard corners select residents without opening details", async ({ page }) => {
    const h = await openVillagerFixture(page, { rows: mapVillagers() });
    await page.locator("#villagerMapToggle").click();
    const map = page.locator("#villagerMap"), select = page.locator("#villagerMapSelectArea");
    await map.focus();
    await page.keyboard.press("PageDown");
    await expect(page.locator(".villager-map-point").first()).toBeFocused();
    await expect(page.locator(".villager-map-point").first()).toHaveAttribute("aria-label", /Verletzt/);
    await page.keyboard.press("Tab");
    await expect(page.locator("#villagerMapToList")).toBeFocused();
    await select.press("Enter");
    await expect(map).toBeFocused();
    for (const key of ["ArrowLeft", "ArrowUp", "Enter", "ArrowRight", "ArrowRight", "ArrowDown", "ArrowDown", "Enter"]) {
        await page.keyboard.press(key);
    }
    await expect(select).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator(".villager-map-point.selected")).toHaveCount(1);
    await expect(page.locator(".villager-map-point.selected")).toHaveAttribute("aria-label", /Ausgewählt/);
    await select.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(page.locator(".villager-table-scroll")).toBeFocused();
    await expect(select).toHaveAttribute("aria-pressed", "false");
    expect(h.details).toHaveLength(0);
    expect(h.writes).toHaveLength(0);
});

test("villager map leaves browser zoom untouched and focus never scrolls its marker layer", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 870 });
    await openVillagerFixture(page, { rows: manyVillagers(45) });
    await page.locator("#villagerMapToggle").click();
    const map = page.locator("#villagerMap");
    for (const modifier of ["ctrlKey", "metaKey"]) {
        expect(await map.evaluate((node, key) => node.dispatchEvent(new WheelEvent("wheel", {
            cancelable: true, deltaY: -120, [key]: true,
        })), modifier)).toBe(true);
        await expect(page.locator("#villagerMapZoom")).toHaveText("100 %");
    }
    const p = await mapAreaPoint(page, .5, .5);
    await page.mouse.move(p.x, p.y);
    await page.mouse.wheel(0, -120);
    await expect(page.locator("#villagerMapZoom")).toContainText("143");
    await map.focus();
    const count = await map.locator("#villagerMapMarkers button").count();
    expect(count).toBeGreaterThan(10);
    for (let i = 0; i < count; i++) await page.keyboard.press("PageDown");
    expect(await map.evaluate(el => [getComputedStyle(el).overflow, el.scrollTop, el.scrollLeft])).toEqual(["clip", 0, 0]);
});

test("villager map explains a conflicting dimension filter and resets only that filter", async ({ page }) => {
    await openVillagerFixture(page, { rows: manyVillagers(12), withPlayer: true });
    await page.locator("#villagerSearch").fill("Bewohner");
    await page.locator("#villagerMoreFilters summary").click();
    await page.locator("#villagerDimension").selectOption("1");
    await page.locator("#villagerMapToggle").click();
    await page.locator("#villagerMapFocusPlayer").click();
    await expect(page.locator("#villagerMapDimension")).toHaveValue("0");
    await expect(page.locator("#villagerMapConflict")).toContainText("Nether");
    await expect(page.locator(".villager-map-point, .villager-map-cluster")).toHaveCount(0);
    await page.locator("#villagerMapResetDimension").click();
    await expect(page.locator("#villagerMapConflict")).toBeHidden();
    await expect(page.locator("#villagerDimension")).toHaveValue("");
    await expect(page.locator("#villagerSearch")).toHaveValue("Bewohner");
    await expect(page.locator(".villager-map-point")).toHaveCount(10);
    await expect(page.locator("#villagerMapDimension")).toBeFocused();
});

test.describe("touch villager map in landscape", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 844, height: 390 } });
    test("keeps all markers above the save bar and scrolls the page with one finger", async ({ page, context }) => {
        const h = await openVillagerFixture(page, { rows: mapVillagers() });
        await page.locator("#villagerMapToggle").tap();
        await expect(page.locator("#villagerMapClose")).toBeInViewport();
        const bar = await page.locator(".layout-context-action").boundingBox();
        for (const marker of await page.locator("#villagerMapMarkers button").all()) {
            const box = await marker.boundingBox();
            expect(box.y).toBeGreaterThanOrEqual(0);
            expect(box.y + box.height).toBeLessThan(bar.y);
        }
        const map = await page.locator("#villagerMap").boundingBox(), before = await page.evaluate(() => scrollY);
        const cdp = await context.newCDPSession(page);
        const finger = dy => [{ id: 1, x: map.x + 70, y: map.y + map.height - 20 - dy }];
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: finger(0) });
        for (const step of [30, 60, 90]) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: finger(step) });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(before + 12);
        await cdp.detach();
        expect(h.details).toHaveLength(0);
    });
});

test("villager map resolves an open choice by id after a resize removes the marker", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 870 });
    const rows = mapVillagers();
    rows[1].position = { ...rows[0].position, y: 80 };
    await openVillagerFixture(page, { rows });
    await page.locator("#villagerMapToggle").click();
    await page.locator("#villagerMapZoomIn").click();
    const marker = page.locator('.villager-map-cluster[data-count="2"]');
    // Keep Z near the center so narrowing the viewport culls only the X extremes.
    const map = page.locator("#villagerMap");
    await map.press("ArrowUp");
    await map.press("ArrowUp");
    const point = await mapPointCenter(marker);
    await page.mouse.click(point.x, point.y);
    await expect(page.locator("#villagerMapChoices")).toBeVisible();
    await page.setViewportSize({ width: 320, height: 844 });
    await expect(marker).toHaveCount(0);
    await page.locator("#villagerMapChoicesList button").filter({ hasText: "Bewohner 001" }).click();
    await expect(page.locator("#villagerDetailTitle")).toHaveText("Bewohner 001");
});

test("villager map keyboard focus stays visible on reopening in landscape", async ({ page }) => {
    await page.setViewportSize({ width: 740, height: 320 });
    await openVillagerFixture(page, { rows: mapVillagers() });
    const toggle = page.locator("#villagerMapToggle"), dimension = page.locator("#villagerMapDimension");
    for (let i = 0; i < 2; i++) {
        await toggle.press("Enter");
        await expect(dimension).toBeFocused();
        await expect(dimension).toBeInViewport({ ratio: 1 });
        await toggle.press("Enter");
    }
});

test("the player selector preserves the zoomed map and toolbar position on tablets", async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1000 });
    await openVillagerFixture(page, { rows: mapVillagers(), withPlayer: true, mapPlayers: [
        { player_key: "far", label: "Fern", position: { x: 1200, y: 64, z: 0 }, dimension: 0 },
    ] });
    await page.locator("#villagerMapToggle").click();
    const map = page.locator("#villagerMap");
    const mode = page.locator("#villagerMapPlayers");
    const focusPlayer = page.locator("#villagerMapFocusPlayer");
    await expect(focusPlayer).toBeVisible();
    await page.locator("#villagerMapZoomIn").click();
    await map.press("ArrowRight");
    const coords = page.locator("#villagerMapCoordinates");
    const before = await coords.textContent();
    const top = () => map.evaluate(el => el.getBoundingClientRect().top + scrollY);
    const initialTop = await top();
    await mode.selectOption("none");
    await expect(focusPlayer).toBeDisabled();
    await expect(map.locator(".villager-map-player")).toHaveCount(0);
    await expect(coords).toHaveText(before);
    expect(await top()).toBe(initialTop);
    await mode.selectOption("all");
    await expect(focusPlayer).toBeEnabled();
    await expect(coords).toHaveText(before);
    await expect(page.locator("#villagerMapZoom")).toHaveText("150 %");
    expect(await top()).toBe(initialTop);
    const distant = map.locator('[data-player-key="far"]');
    await expect(distant).toHaveCount(0);
    await page.locator("#villagerMapFit").click();
    await expect(distant).toBeVisible();
});
