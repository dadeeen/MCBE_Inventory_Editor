import { test, expect } from "@playwright/test";
import { captureBrowserEvidence, openAppWithSmokeWorldScan, VIEWER_BASE_URL, NORMAL_BASE_URL } from "./fixtures/app.mjs";

const stack = (slot, name, count, extra) => ({ slot, name: "minecraft:" + name, count, ...extra });
const box = (id, x, z, kind, items, extra) => ({ id, dimension: 0, position: { x, y: 64, z }, kind, items, ...extra });
const sample = {
    success: true, world_revision: "revision-1",
    item_names: {
        "minecraft:diamond": ["Diamant", "Diamond"], "minecraft:iron_ingot": ["Eisenbarren", "Iron Ingot"],
        "minecraft:shulker_box": ["Shulkerkiste", "Shulker Box"], "minecraft:carrot": ["Karotte", "Carrot"],
        "minecraft:apple": ["Apfel", "Apple"], "minecraft:bread": ["Brot", "Bread"],
    },
    containers: [
        box("main", 58, 12, "double_chest", [
            stack(0, "diamond", 48), stack(1, "diamond", 64), stack(2, "iron_ingot", 32), stack(3, "bread", 16),
            stack(28, "shulker_box", 1, { contents: [stack(4, "diamond", 16)] }),
        ], { pair: { x: 59, y: 64, z: 12 }, name: "Schatzkammer" }),
        box("barrel", -20, 54, "barrel", [stack(2, "diamond", 12), stack(8, "apple", 6)]),
        box("nether", -120, 45, "shulker", [stack(22, "diamond", 10)], { dimension: 1, name: "Portal" }),
        box("food", 4, -26, "chest", [stack(4, "carrot", 64), stack(7, "bread", 16)], { name: "Vorräte" }),
        box("loot", 32, -40, "chest", [], { loot: true }),
    ],
    regions: [{ id: "base", name: "Basis", dimension: 0, min_x: 0, max_x: 100, min_z: -50, max_z: 50 }],
};

async function open(page, locale, response = sample, players = []) {
    const url = locale === "de" ? NORMAL_BASE_URL : VIEWER_BASE_URL;
    await page.context().addCookies([{ name: "mcbe_locale", value: locale, url }]);
    const requests = [];
    await page.route("**/api/players", route => route.fulfill({ json: { success: true, world_name: "Test", players } }));
    await page.route("**/api/world/presence", route => route.fulfill({ json: {
        success: true, other_sessions: [], world_fingerprint: sample.world_revision,
    } }));
    await page.context().route("**/api/map/terrain", route => route.fulfill({ json: {
        success: true, world_revision: route.request().postDataJSON().world_revision, image: null,
    } }));
    await page.route("**/api/backups", route => route.fulfill({ json: { success: true, backups: [] } }));
    await page.route("**/api/storage/scan", route => {
        requests.push(route.request().postDataJSON());
        return route.fulfill({ json: { map_players: players, ...response } });
    });
    await openAppWithSmokeWorldScan(page, url);
    await page.locator(".world-card").click();
    await page.locator("#btnLoad").click();
    await expect(page.locator("#loadingOverlay")).toBeHidden();
    await page.locator('.app-workflow-nav [data-workflow-view="storage"]').click();
    return requests;
}

for (const [locale, width] of [["de", 1440], ["en", 390], ["de", 320]]) {
    test("storage search, nested slots, map and loot without a player " + locale + " " + width, async ({ page }) => {
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
        await page.setViewportSize({ width, height: 900 });
        const reads = await open(page, locale);
        await expect(page.locator("#storageResults")).toBeVisible();
        const search = page.locator("#storageSearch");
        await expect(page.locator("#storageRows button")).toHaveCount(4);
        await expect(page.locator("#storageSlots > *")).toHaveCount(54);
        const frames = await page.locator("#storageSlots").evaluate(grid => {
            const frame = cell => {
                const style = getComputedStyle(cell);
                return [style.backgroundColor, style.borderTopColor, style.borderTopWidth];
            };
            return { filled: frame(grid.querySelector("button[data-slot='1']")), empty: frame(grid.querySelector(":scope > span")) };
        });
        expect(frames.filled).toEqual(frames.empty);
        expect(frames.filled[0]).not.toBe("rgba(0, 0, 0, 0)");
        await captureBrowserEvidence(page, `storage-slots-${width}`, "#storageDetail");
        if (process.env.MCBE_STORAGE_SCREENSHOT) await page.screenshot({path: ".tmp/storage-" + width + ".png"});
        await search.fill(locale === "de" ? "Diamant" : "Diamond");
        await expect(page.locator("#storageCount")).toContainText(locale === "de" ? "3 Lager · 150 Stück" : "3 containers · 150 items");
        await page.locator("#storageSlots button[data-slot='28']").click();
        await expect(page.locator(".storage-inside .match")).toContainText("16");
        await page.locator("#storageMapButton").click();
        await expect(page.locator("#storageMap")).toBeVisible();
        await expect(page.locator("#storageCount")).toContainText("140");
        await expect(page.locator("#storageMapMarkers button[data-id]")).toHaveCount(2);
        if (process.env.MCBE_STORAGE_SCREENSHOT) await page.screenshot({path: ".tmp/storage-map-" + width + ".png"});
        await page.locator("#storageMapMarkers [data-id='barrel']").click();
        await expect(page.locator("#storageDetailInfo")).toContainText("-20 / 64 / 54");
        if (width < 400) {
            await expect(page.locator("#storageDetailName")).toBeInViewport();
            await page.locator("#storageBack").click();
            await expect(page.locator("#storageMap")).toBeFocused();
        }
        await page.locator("#storageDimension").selectOption("1");
        await expect(page.locator("#storageDetailName")).toHaveText("Portal");
        await page.locator("#storageListButton").click();
        await page.locator("#storageClear").click();
        await search.fill("59 64 12");
        await expect(page.locator("#storageRows button")).toHaveCount(1);
        await expect(page.locator("#storageDetailName")).toHaveText("Schatzkammer");
        await search.fill("32 64 -40");
        await expect(page.locator("#storageDetailNotice")).toContainText(locale === "de" ? "Beute" : "Loot");
        await expect(page.locator("#storageSlots")).toBeHidden();
        await search.fill("absent");
        await expect(page.locator("#storageNoMatch")).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
        expect(reads).toHaveLength(1);
        await expect(page.locator("#storageNotice")).toBeHidden();
        expect(errors).toEqual([]);
    });
}

test("storage filters saved regions and player distance locally and pages stacked containers", async ({ page }) => {
    const stacked = Array.from({ length: 10 }, (_, n) =>
        box("c" + n, 58, 12, "chest", [stack(0, "carrot", 1)], { position: { x: 58, y: n + 65, z: 12 } }));
    const player = { player_key: "p", label: "Alex", dimension: 0, position: { x: 58.5, y: 64, z: 12.5 }, editable: false };
    const reads = await open(page, "de", { ...sample, containers: [...sample.containers, ...stacked] }, [player]);
    await page.locator("#storageRegion").selectOption("base");
    await expect(page.locator("#storageCount")).toContainText("12 Lager");
    await page.locator("#storageRadius").selectOption("64");
    await expect(page.locator("#storageCount")).toContainText("11 Lager");
    await page.locator("#storageNext").click();
    await expect(page.locator("#storageRows button")).toHaveCount(4);
    await expect(page.locator("#storageRows button").first()).toBeFocused();
    await page.locator("#storageMapButton").click();
    const stackMarker = page.locator("#storageMapMarkers .storage-cluster.has-player");
    await expect(stackMarker).toHaveText("11");
    await expect(stackMarker).toHaveAccessibleName(/11 Lager.*Spieler.*Vergrößern/);
    await page.locator("#storageMapPlayers").click();
    await expect(stackMarker).toHaveCount(0);
    await expect(page.locator("#storageMapMarkers .storage-cluster")).toHaveText("11");
    await page.locator("#storageMapPlayers").click();
    await expect(stackMarker).toHaveText("11");
    await page.locator("#storageMap").focus();
    await page.keyboard.press("PageDown");
    await page.keyboard.press("Enter");
    await expect(page.locator("#storageMapChoices")).toBeHidden();
    await expect(page.locator("#storageMapMarkers [data-id='main']")).toBeVisible();
    await expect(stackMarker).toHaveText("10");
    await expect(stackMarker).toHaveAccessibleName(/10 Lager.*Spieler.*Punkt auswählen/);
    await page.keyboard.press("PageDown");
    await expect(stackMarker).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#storageMapChoices")).toBeVisible();
    await expect(page.locator("#storageMapList [data-kind='player']")).toContainText("Alex");
    await page.locator("#storageMapList [data-id='c9']").click();
    await expect(page.locator("#storageDetailInfo")).toContainText("58 / 74 / 12");
    await page.locator("#storageListButton").click();
    await expect(page.locator("#storageRows [aria-pressed='true']")).toContainText("58 / 74 / 12");
    expect(reads).toHaveLength(1);
});

test("storage distinguishes unknown, zero and nonzero colors in both search languages", async ({ page }) => {
    await open(page, "de", {
        ...sample, item_names: { "minecraft:bed": ["Weißes Bett", "White Bed"], "minecraft:banner": ["Schwarzes Banner", "Black Banner"] },
        containers: [box("colors", 0, 0, "chest", [
            stack(0, "bed", 1), stack(1, "bed", 1, { damage: 0 }), stack(2, "bed", 1, { damage: 14 }),
            stack(3, "banner", 1, { damage: 24 }), stack(4, "banner", 1, { damage: 15 }),
        ])],
    });
    const search = page.locator("#storageSearch");
    const slots = page.locator("#storageSlots .match");
    await expect(page.locator("#storageTopItems")).not.toContainText("Weißes Bett");
    for (const [label, slot] of [["Weißes Bett", 1], ["Red Bed", 2], ["Weißes Banner", 4]]) {
        await search.fill(label);
        await expect(slots).toHaveCount(1);
        await expect(slots).toHaveAttribute("data-slot", String(slot));
    }
    await search.fill("Schwarzes Banner");
    await expect(page.locator("#storageNoMatch")).toBeVisible();
    await search.fill("minecraft:bed");
    await expect(slots).toHaveCount(3);
});

test("storage distance follows a rescan and never substitutes another player for the selected one", async ({ page }) => {
    const active = { player_key: "alex", label: "Alex", dimension: 0, position: { x: 58, y: 64, z: 12 }, editable: false, exportable: true };
    const other = { ...active, player_key: "sam", label: "Sam" };
    await open(page, "de", sample, [active, other]);
    await page.locator('.layout-context-chip[data-workflow-view="player"]').click();
    await page.locator('.player-row[data-player-key="alex"]').click();
    await page.locator('.app-workflow-nav [data-workflow-view="storage"]').click();
    const radius = page.locator("#storageRadius");
    await radius.selectOption("64");
    await expect(page.locator("#storageRows button")).toHaveCount(1);
    let positions = [other, { ...active, dimension: 1, position: { x: -120, y: 45, z: 10 } }];
    await page.route("**/api/storage/scan", route => route.fulfill({ json: { ...sample, map_players: positions } }));
    await page.locator("#storageReload").click();
    await expect(page.locator("#storageDetailName")).toHaveText("Portal");
    positions = [other];
    await page.locator("#storageReload").click();
    await expect(radius).toBeHidden();
    await expect(page.locator("#storageRows button")).toHaveCount(4);
});

test("storage clusters zoom locally and keep stacked containers accessible after filtering", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 820 });
    const stacked = Array.from({ length: 34 }, (_, n) =>
        box("c" + n, -303, 420, "chest", [stack(0, "carrot", 1)], { position: { x: -303, y: n + 20, z: 420 } }));
    const containers = [...stacked, box("near", -294, 420, "barrel", [stack(0, "apple", 1)]),
        box("distant", 15000, -657, "chest", [stack(0, "bread", 1)])];
    const reads = await open(page, "en", { ...sample, containers });
    await page.locator("#storageMapButton").click();
    const cluster = page.locator("#storageMapMarkers .storage-cluster");
    const distant = page.locator("#storageMapMarkers [data-id='distant']");
    await expect(distant).toBeVisible();
    await expect(cluster).toHaveText("35");
    await expect(cluster).toHaveAccessibleName(/35 containers.*Zoom in/);
    const scale = await page.locator("#storageMapScale").boundingBox();
    expect(scale.x + scale.width).toBeLessThanOrEqual((await page.locator("#storageMap").boundingBox()).x);
    await cluster.click();
    await expect(cluster).toHaveText("34");
    await expect(page.locator("#storageMapMarkers [data-id='near']")).toBeVisible();
    await expect(distant).toHaveCount(0);
    await page.locator("#storageMapFit").click();
    await expect(distant).toBeVisible();
    await page.locator("#storageSearch").fill("Carrot");
    await expect(cluster).toHaveText("34");
    await cluster.click();
    const entries = page.locator("#storageMapList button");
    await expect(entries).toHaveCount(30);
    await page.locator("#storageMapMore").click();
    await expect(entries).toHaveCount(34);
    await expect(entries.nth(30)).toBeFocused();
    await entries.last().click();
    await expect(page.locator("#storageDetailInfo")).toContainText("-303 / 53 / 420");
    await expect(cluster).toHaveClass(/active/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    expect(reads).toHaveLength(1);
});

test("cancelling a rescan keeps the last results and the warning about a changed world", async ({ page }) => {
    await open(page, "de");
    const notice = page.locator("#storageNotice");
    await page.locator('#storageTopItems [title="minecraft:diamond"]').click();
    await expect(page.locator("#storageSearch")).toHaveValue("minecraft:diamond");
    await page.route("**/api/world/presence", route => route.fulfill({ json: {
        success: true, other_sessions: [], world_fingerprint: "revision-2",
    } }));
    await page.evaluate(() => updateWorldPresence());
    await expect(notice).toContainText("verändert");
    await page.route("**/api/storage/scan", route => route.fulfill({ json: {
        success: true, pending: true, read_id: route.request().headers()["x-mcbe-read-id"],
    } }));
    await page.route("**/api/world_reads/*", route => route.fulfill({ json: {
        success: true, pending: true, read_id: route.request().url().split("/").pop(),
    } }));
    const cancelled = page.waitForRequest(request => request.method() === "DELETE" && request.url().includes("/api/world_reads/"));
    await page.locator("#storageReload").click();
    await page.locator("#storageCancel").click();
    await cancelled;
    await expect(notice).toContainText("abgebrochen");
    await expect(notice).toContainText("verändert");
    await expect(page.locator("#storageCount")).toContainText("150 Stück");
    await page.route("**/api/storage/scan", route => route.fulfill({ json: {
        ...sample, world_revision: "revision-2", containers: [sample.containers[1]],
    } }));
    await page.locator("#storageReload").click();
    await expect(page.locator("#storageCount")).toContainText("12 Stück");
    await expect(notice).toBeHidden();
});

test("an empty item search keeps the map and its pending villager layer usable", async ({ page }) => {
    let release, calls = 0;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route("**/api/villagers/scan", async route => {
        calls++;
        await pending;
        await route.fulfill({ json: { success: true, world_revision: sample.world_revision, points: [
            { name: "Frieda", dimension: 0, position: { x: 58, y: 77, z: 12 } },
        ] } });
    });
    await open(page, "de");
    await page.locator("#storageDimension").selectOption("0");
    await page.locator("#storageMapButton").click();
    const started = page.waitForRequest("**/api/villagers/scan");
    const residents = page.locator("#storageMapVillagers");
    const storage = page.locator("#storageMapStorage");
    const search = page.locator("#storageSearch");
    const mapOffset = () => page.locator("#storageMapView").evaluate(view =>
        view.querySelector("#storageMap").getBoundingClientRect().top - view.getBoundingClientRect().top);
    const before = await mapOffset();
    await residents.click();
    await started;
    await expect(page.locator("#storageMapLayerStatus")).toBeVisible();
    expect(await mapOffset()).toBe(before);
    await captureBrowserEvidence(page, "storage-layer-loading", "#storageMapView");
    await storage.click();
    await search.fill("minecraft:not_here");
    await expect(page.locator("#storageNoMatch")).toBeVisible();
    await expect(page.locator("#storageDetail")).toBeHidden();
    await expect(page.locator("#storageMap")).toBeVisible();
    release();
    await expect(page.locator("#storageMapMarkers [data-kind='villager']")).toBeVisible();
    await expect(page.locator("#storageMapMarkers [data-id]")).toHaveCount(0);
    await search.fill("");
    await storage.click();
    await expect(page.locator("#storageDetail")).toBeVisible();
    expect(calls).toBe(1);
    await search.fill("minecraft:not_here");
    await page.route("**/api/world/presence", route => route.fulfill({ json: {
        success: true, other_sessions: [], world_fingerprint: "revision-2",
    } }));
    await page.evaluate(() => updateWorldPresence());
    await expect(residents).toBeDisabled();
    await expect(page.locator("#storageMapTerrain")).toBeDisabled();
});

test("storage map loads one villager layer for residents, beds and jobs and keeps storage selection separate", async ({ page }) => {
    const calls = [];
    await page.route("**/api/villagers/scan", route => {
        calls.push(route.request().postDataJSON());
        return route.fulfill({ json: { success: true, world_revision: sample.world_revision, points: [
            { name: "Frieda", dimension: 0, position: { x: 4.5, y: 68, z: -25.5 },
                bed: { x: 4, y: 74, z: -26 }, workstation: { x: 4, y: 56, z: -26 } },
            { name: "Nethergast", dimension: 1, position: { x: 4.5, y: 70, z: -25.5 } },
        ] } });
    });
    const scans = await open(page, "de", { ...sample, containers: [sample.containers[0], sample.containers[3]] });
    await page.locator("#storageMapButton").click();
    const residents = page.locator("#storageMapVillagers");
    await expect(page.locator("#storageMapStorage")).toHaveAttribute("aria-pressed", "true");
    await expect(residents).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator("#storageMapMarkers [data-id='food']")).toBeVisible();
    expect(calls).toHaveLength(0);
    await residents.click();
    const group = page.locator("#storageMapMarkers .storage-cluster");
    await expect(group).toBeVisible();
    await residents.click();
    await expect(group).toHaveCount(0);
    await page.locator("#storageMapBeds").click();
    await page.locator("#storageMapJobs").click();
    await residents.click();
    await group.click();
    const choices = page.locator("#storageMapList");
    await expect(choices).toContainText("Frieda");
    await expect(choices).not.toContainText("Nethergast");
    await expect(choices).toContainText("Bett");
    await expect(choices).toContainText("Arbeitsplatz");
    await expect(choices.locator("[data-id]")).toHaveCount(1);
    const icons = await choices.locator("[data-kind]").evaluateAll(rows => rows.map(row => {
        const style = getComputedStyle(row, "::before");
        return [style.backgroundImage, style.backgroundColor, style.borderRadius].join(" ");
    }));
    expect(new Set(icons).size).toBe(4);
    await expect(page.locator("#storageDetailName")).toHaveText("Schatzkammer");
    await choices.locator("[data-id='food']").click();
    await expect(page.locator("#storageDetailName")).toHaveText("Vorräte");
    expect(calls).toEqual([expect.objectContaining({ world_path: scans[0].world_path, map_only: true })]);
    expect(scans).toHaveLength(1);
});

test("the storage terrain key fits below a narrow overview and follows the dimension", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    const image = await page.evaluate(() => document.createElement("canvas").toDataURL());
    await page.route("**/api/map/terrain", route => route.fulfill({ json: {
        success: true, image, world_revision: sample.world_revision,
    } }));
    await open(page, "en", { ...sample, containers: [...sample.containers, box("far", 900, 20, "chest", [stack(0, "apple", 1)])] });
    const dimension = page.locator("#storageDimension");
    await dimension.selectOption("0");
    await page.locator("#storageMapButton").click();
    const key = page.locator("#storageMapTerrainLegend");
    await expect(key).toBeVisible();
    await expect(key.locator("span")).toHaveText(["Water", "Building materials", "Elevation"]);
    const bounds = await key.boundingBox();
    const map = await page.locator("#storageMap").boundingBox();
    expect(bounds.y).toBeGreaterThanOrEqual(map.y + map.height);
    expect(await key.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await dimension.selectOption("1");
    await expect(key).toBeHidden();
});

test("terrain starts enabled, zoom reuses the image and the list follows an explicit dimension change", async ({ page }) => {
    const calls = [];
    await page.route("**/api/map/terrain", async route => {
        const area = route.request().postDataJSON();
        calls.push(area);
        const image = await page.evaluate(() => document.createElement("canvas").toDataURL());
        await route.fulfill({ json: { success: true, image, world_revision: area.world_revision } });
    });
    await open(page, "de");
    const terrain = page.locator("#storageMapTerrain");
    const surface = page.locator("#storageMap .terrain-image");
    const dimension = page.locator("#storageDimension");
    await dimension.selectOption("0");
    await page.locator("#storageMapButton").click();
    await expect(terrain).toHaveAttribute("aria-pressed", "true");
    await expect(surface).toBeVisible();
    await expect(terrain).toHaveAttribute("title", "Blockfarben");
    await expect(page.locator("#storageMapTerrainLegend")).toBeHidden();
    expect(calls[0].world_revision).toBe(sample.world_revision);
    expect(calls[0].width).toBeLessThanOrEqual(16);
    const initialWidth = (await surface.boundingBox()).width;
    await page.locator("#storageMapZoomIn").click();
    await expect.poll(async () => (await surface.boundingBox()).width).toBeGreaterThan(initialWidth);
    await terrain.click();
    await expect(surface).toBeHidden();
    await expect(terrain).toHaveAttribute("aria-pressed", "false");
    await dimension.selectOption("1");
    await expect(terrain).toBeDisabled();
    await expect(terrain).toHaveAttribute("aria-pressed", "false");
    await expect(surface).toBeHidden();
    await page.locator("#storageListButton").click();
    await expect(dimension).toHaveValue("1");
    await expect(page.locator("#storageDetailName")).toHaveText("Portal");
    expect(calls).toHaveLength(1);
});

test("terrain and layer notices share the mobile map without overlapping or moving it", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    await open(page, "de");
    await page.route("**/api/map/terrain", route => route.fulfill({ json: {
        success: true, image: null, world_revision: sample.world_revision,
    } }));
    await page.route("**/api/villagers/scan", route => route.fulfill({ json: {
        success: true, points: [], world_revision: sample.world_revision,
    } }));
    await page.locator("#storageMapButton").click();
    const terrain = page.locator("#storageMap .terrain-status");
    const layer = page.locator("#storageMapLayerStatus");
    await expect(terrain).toContainText("Kein Gelände");
    const terrainTop = () => terrain.evaluate(el => el.offsetTop);
    const before = await terrainTop();
    await page.locator("#storageMapVillagers").click();
    await expect(layer).toContainText("Keine Punkte");
    expect(await terrainTop()).toBe(before);
    const box = await layer.boundingBox();
    expect(box.y + box.height).toBeLessThanOrEqual((await terrain.boundingBox()).y);
    await expect(layer).toHaveCSS("pointer-events", "none");
    await captureBrowserEvidence(page, "storage-map-notices-320", "#storageMapView");
    await page.locator("#storageMapVillagers").click();
    await expect(layer).toBeHidden();
    await expect(terrain).toBeVisible();
});

test("a stale villager layer invalidates the storage map immediately", async ({ page }) => {
    await open(page, "de");
    await page.route("**/api/villagers/scan", route => route.fulfill({
        status: 409, json: { success: false, code: "villager_snapshot_stale" },
    }));
    await page.locator("#storageDimension").selectOption("0");
    await page.locator("#storageMapButton").click();
    await page.locator("#storageMapVillagers").click();
    await expect(page.locator("#storageNotice")).toContainText("seit dem Scan verändert");
    await expect(page.locator("#storageMapVillagers")).toBeDisabled();
    await expect(page.locator("#storageMapTerrain")).toBeDisabled();
});

test("terrain detects an outdated storage scan before the next presence poll", async ({ page }) => {
    await open(page, "de");
    await page.route("**/api/map/terrain", route => route.fulfill({
        status: 409, json: { success: false, code: "world_changed_while_reading" },
    }));
    await page.locator("#storageDimension").selectOption("0");
    await page.locator("#storageMapButton").click();
    const terrain = page.locator("#storageMapTerrain");
    await expect(page.locator("#storageNotice")).toContainText("seit dem Scan verändert");
    await expect(terrain).toBeDisabled();
    await expect(page.locator("#storageMap .terrain-image")).toBeHidden();
    await page.route("**/api/map/terrain", route => route.fulfill({ json: {
        success: true, image: null, world_revision: sample.world_revision,
    } }));
    await page.locator("#storageReload").click();
    await expect(terrain).toBeEnabled();
    await expect(page.locator("#storageMap .terrain-status")).toContainText("Kein Gelände");
    await expect(page.locator("#storageNotice")).toBeHidden();
});

test("a conflicting storage rescan marks the previous map stale", async ({ page }) => {
    await open(page, "de");
    await page.locator("#storageDimension").selectOption("0");
    await page.locator("#storageMapButton").click();
    await page.route("**/api/storage/scan", route => route.fulfill({
        status: 409, json: { success: false, code: "world_changed_while_reading" },
    }));
    await page.locator("#storageReload").click();
    await expect(page.locator("#storageNotice")).toContainText("seit dem Scan verändert");
    await expect(page.locator("#storageMapTerrain")).toBeDisabled();
    await expect(page.locator("#storageMapVillagers")).toBeDisabled();
    await expect(page.locator("#storageDetailName")).toHaveText("Schatzkammer");
});

test("storage can retry a failed scan and shows an empty snapshot", async ({ page }) => {
    await open(page, "de", { success: false, error: "Welt nicht verfügbar" });
    await expect(page.locator("#storageNotice")).toContainText("Welt nicht verfügbar");
    await page.route("**/api/storage/scan", route => route.fulfill({ json: { ...sample, containers: [] } }));
    await page.locator("#storageReload").click();
    await expect(page.locator("#storageEmpty")).toBeVisible();
    await expect(page.locator("#storageResults")).toBeHidden();
});
