import { test, expect } from "@playwright/test";
import { captureBrowserEvidence, expectTerrainToFillFrame, openAppWithSmokeWorldScan, VIEWER_BASE_URL, NORMAL_BASE_URL } from "./fixtures/app.mjs";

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

const tools = [stack(0, "diamond", 12), stack(36, "diamond_pickaxe", 1, {
    custom_name: "Bergwerk", durability: { remaining: 1284, max: 1561 },
    enchantments: [{ id: 15, level: 5 }, { id: 17, level: 3 }, { id: 18, level: 3 }, { id: 26, level: 1 }],
}), stack(50, "written_book", 1)];
const toolStorage = {
    ...sample, map_revision: "map-a", containers: [{ ...sample.containers[0], items: tools }],
    item_names: { ...sample.item_names, "minecraft:diamond_pickaxe": ["Diamantspitzhacke", "Diamond Pickaxe"] },
    enchantment_names: { 15: ["Effizienz", "Efficiency"], 17: ["Haltbarkeit", "Unbreaking"], 18: ["Glück", "Fortune"], 26: ["Reparatur", "Mending"] },
};
function toolDetail({ x, slot }) {
    const stack = tools.find(item => item.slot === (x === 59 ? 27 : 0) + slot);
    const item = { slot, count: stack.count, name: stack.name, display_name: stack.custom_name,
        nbt_view: { type: "CompoundTag", value: { Name: { type: "StringTag", value: stack.name } } } };
    if (stack.slot === 36) item.lore = ["Glück im Berg", "Eigentum der Mine"];
    if (stack.slot === 50) item.special_item = { kind: "book", data: {
        title: "Werkstatt", author: "Test", pages: [{ text: "Erste Seite" }, { text: "<b>Zweite Seite</b>" }],
    } };
    return { success: true, world_revision: sample.world_revision, map_revision: toolStorage.map_revision, item };
}

for (const [width, locale] of [[1440, "de"], [390, "en"], [320, "de"]]) {
    test(`storage inspector reads only the selected half and slot at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 820 });
        const reads = [];
        await page.route("**/api/storage/item", route => {
            const request = route.request().postDataJSON();
            reads.push(request);
            return route.fulfill({ json: toolDetail(request) });
        });
        await open(page, locale, toolStorage);
        if (width === 390) await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
        const pickaxe = page.locator('#storageSlots [data-slot="36"]');
        await expect(pickaxe).toHaveClass(/enchanted/);
        await pickaxe.click();
        await expect(page.locator("#storageItem")).toContainText("82 %");
        await expect(page.locator("#storageItem")).toContainText("Bergwerk");
        expect(reads).toHaveLength(0);
        await captureBrowserEvidence(page, "storage-summary-" + width, "#storageDetail");
        const trigger = page.locator("#storageItemDetails");
        const dialog = page.locator("#slotInspectorPanel");
        await trigger.click();
        await expect(dialog).toBeVisible();
        expect(reads).toHaveLength(1);
        expect(reads[0]).toMatchObject({ dimension: 0, x: 59, y: 64, z: 12, slot: 9, world_revision: "revision-1", map_revision: "map-a" });
        await expect(page.locator("#itemInspectorLocation")).toContainText("37");
        const overview = page.locator("#inspectorOverview");
        await expect(overview).toContainText("1284 / 1561");
        await expect(overview.getByRole("heading", { name: locale === "de" ? "Beschreibung" : "Lore" })).toBeVisible();
        await expect(overview.locator(".storage-lore")).toHaveText("Glück im Berg\nEigentum der Mine", { useInnerText: true });
        await expect(overview.locator(".storage-enchantment")).toHaveCount(4);
        await expect(overview.locator(".storage-enchantment").first()).toHaveText(locale === "de" ? "EffizienzV" : "EfficiencyV");
        await captureBrowserEvidence(page, "storage-inspector-" + width, "#slotInspectorPanel");
        expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().width <= innerWidth)).toBe(true);
        await page.locator("#inspectorTabTree").click();
        await expect(page.locator("#itemInspectorTree")).toContainText("Name");
        await page.locator("#inspectorTabJson").click();
        await expect(page.locator("#itemInspectorJson")).toContainText("minecraft:diamond_pickaxe");
        await page.locator("#storageItemNext").click();
        await expect(overview).toContainText("Werkstatt · Test");
        await overview.locator(".storage-page summary").last().click();
        await expect(overview.locator(".storage-page p").last()).toHaveText("<b>Zweite Seite</b>");
        await expect(page.locator("#storageItemNext")).toBeDisabled();
        await page.keyboard.press("ArrowLeft");
        await expect(page.locator("#slotInspectorTitle")).toHaveText("Bergwerk");
        await page.locator("#storageItemPrevious").click();
        await expect(page.locator("#slotInspectorTitle")).toContainText("× 12");
        await expect(page.locator("#storageItemPrevious")).toBeDisabled();
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        await expect(trigger).toBeFocused();
        await expect(page.locator('#storageSlots [data-slot="0"]')).toHaveAttribute("aria-pressed", "true");
    });
}

test("storage inspector keeps the content and controls accessible in landscape with long names", async ({ page }) => {
    const name = "Werkzeug der Bergarbeiter ".repeat(9);
    const tool = { ...tools[1], custom_name: name.slice(0, 128) };
    await page.route("**/api/storage/item", route => {
        const detail = toolDetail(route.request().postDataJSON());
        detail.item.display_name = name;
        detail.item.text_incomplete = true;
        return route.fulfill({ json: detail });
    });
    await open(page, "de", { ...toolStorage, containers: [{ ...sample.containers[0], name: name.slice(0, 128), items: [tool] }] });
    await page.addStyleTag({ content: ":root { font-size: 20px; }" });
    await page.locator("#storageItemDetails").click();
    const panel = page.locator("#slotInspectorPanel");
    await expect(page.locator("#slotInspectorTitle")).toHaveText(name);
    for (const [width, height] of [[640, 360], [568, 320]]) {
        await page.setViewportSize({ width, height });
        await captureBrowserEvidence(page, "storage-landscape-" + width, "#slotInspectorPanel");
        expect(await panel.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
        expect((await page.locator("#slotInspectorBody").boundingBox()).height).toBeGreaterThan(70);
        await expect(page.locator("#storageItemNext")).toBeInViewport({ ratio: 1 });
    }
    await expect(page.locator("#inspectorOverview")).toContainText("gekürzt");
});

test("storage inspector discards late details and stops when the snapshot changes", async ({ page }) => {
    await open(page, "de", toolStorage);
    let resolve;
    const delayed = new Promise(done => { resolve = done; });
    await page.route("**/api/storage/item", async route => {
        const request = route.request().postDataJSON();
        if (request.x === 58) await delayed;
        return route.fulfill({ json: { ...toolDetail(request), map_revision: request.x === 58 ? "map-a" : "changed" } });
    });
    const trigger = page.locator("#storageItemDetails");
    const started = page.waitForRequest("**/api/storage/item");
    await trigger.click();
    await started;
    await page.locator('#storageSlots [data-slot="36"]').click();
    resolve();
    await trigger.click();
    await expect(trigger).toBeDisabled();
    await expect(page.locator("#slotInspectorPanel")).toBeHidden();
    await expect(page.locator("#storageItem")).toContainText("Bergwerk");
});

test("storage inspector can retry, inspect a nested stack and cancel navigation without reopening", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 840 });
    const shulker = stack(2, "shulker_box", 1, { contents: [{ ...tools[1], slot: 26 }] });
    const data = { ...toolStorage, containers: [{ ...sample.containers[0], items: [shulker, tools[1]] }] };
    let reads = 0, release;
    const delayed = new Promise(done => { release = done; });
    await page.route("**/api/storage/item", async route => {
        if (++reads === 1) return route.fulfill({ json: { success: false } });
        const request = route.request().postDataJSON();
        const response = toolDetail({ x: 58, slot: 0 });
        if (request.x === 59) {
            await delayed;
            return route.fulfill({ json: toolDetail(request) });
        }
        return route.fulfill({ json: { ...response, item: { ...response.item, ...shulker } } });
    });
    await open(page, "de", data);
    const trigger = page.locator("#storageItemDetails");
    await trigger.click();
    await expect(page.locator("#storageItem [role=alert]")).toBeVisible();
    await trigger.click();
    const grid = page.locator(".storage-contents");
    await expect(grid.locator(":scope > *")).toHaveCount(27);
    await expect(page.locator("#storageItem [role=alert]")).toHaveCount(0);
    await grid.locator("button.enchanted").click();
    await expect(page.locator("#inspectorOverview")).toContainText("Slot 27 · Bergwerk");
    await expect(page.locator("#inspectorOverview")).toContainText("Glück III");
    await captureBrowserEvidence(page, "storage-shulker", "#slotInspectorPanel");
    const started = page.waitForRequest("**/api/storage/item");
    await page.locator("#storageItemNext").click();
    const request = await started;
    await page.keyboard.press("Escape");
    release();
    await request.response();
    await expect(page.locator("#slotInspectorPanel")).toBeHidden();
    await expect(page.locator('#storageSlots [data-slot="2"]')).toHaveAttribute("aria-pressed", "true");
});

async function open(page, locale, response = sample, players = [], { startInList = true } = {}) {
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
    if (startInList) await page.evaluate(() => localStorage.setItem("mcbe-inventory-editor:storageView", "list"));
    await page.locator(".world-card").click();
    await page.locator("#btnLoad").click();
    await expect(page.locator("#loadingOverlay")).toBeHidden();
    await page.locator('.app-workflow-nav [data-workflow-view="storage"]').click();
    return requests;
}

test("the first storage map with non-empty only starts in a dimension with matches", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await open(page, "de", { ...sample, containers: [sample.containers[4], sample.containers[2]] }, [], { startInList: false });
    await expect(page.locator("#storageMap")).toBeVisible();
    await expect(page.locator("#storageDimension")).toHaveValue("1");
    await expect(page.locator("#storageDetailName")).toHaveText("Portal");
    await page.locator("#storageListButton").click();
    await expect(page.locator("#storageDimension")).toHaveValue("");
    await page.locator("#storageFilled").uncheck();
    await expect(page.locator("#storageRows button")).toHaveCount(2);
});

test("desktop storage finds matching containers in other dimensions without mixing totals", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const reads = await open(page, "de", sample, [], { startInList: false });
    await expect(page.locator("#storageMap")).toBeVisible();
    const query = page.locator("#storageSearch");
    const elsewhere = page.locator("#storageOtherDimensions button");
    await query.fill("minecraft:diamond");
    await expect(page.locator("#storageCount")).toHaveText("2 Lager · 140 Stück");
    await expect(elsewhere).toHaveText("Nether · 1 Lager");
    await query.fill("Portal");
    await expect(page.locator("#storageCount")).toHaveText("0 Lager");
    await expect(page.locator("#storageNoMatch")).toBeHidden();
    await elsewhere.press("Enter");
    await expect(page.locator("#storageDimension")).toBeFocused();
    await expect(page.locator("#storageDimension")).toHaveValue("1");
    await expect(page.locator("#storageDetailName")).toHaveText("Portal");
    await expect(elsewhere).toHaveCount(0);
    await query.fill("minecraft:diamond");
    await expect(elsewhere).toHaveText("Oberwelt · 2 Lager");
    await page.locator("#storageListButton").click();
    await expect(page.locator("#storageCount")).toHaveText("3 Lager · 150 Stück");
    await expect(elsewhere).toHaveCount(0);
    expect(reads).toHaveLength(1);
});

test("storage without a player replaces old pack icons and keeps the selected slot when world textures arrive", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route("**/api/icons/status*", async route => {
        const world = new URL(route.request().url()).searchParams.get("world_path");
        if (world) await pending;
        await route.fulfill({ json: { success: true, count: 1, sources: [], warnings: [],
            icons: { "minecraft:diamond": { url: world ? "/api/icons/world-diamond" : "/api/icons/old-diamond" },
                "minecraft:shulker_box": { url: world ? "/api/icons/world-shulker" : "/api/icons/old-shulker" } },
        } });
    });
    await page.route("**/api/icons/*-*", route => route.fulfill({
        contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>',
    }));
    const contents = Array.from({ length: 9 }, (_, i) => stack(i, "diamond", 1));
    const shulker = stack(28, "shulker_box", 1, { contents });
    const container = { ...sample.containers[0], items: [tools[0], shulker] };
    await page.route("**/api/storage/item", route => {
        const detail = toolDetail({ x: 58, slot: 0 });
        detail.item = { name: shulker.name, count: 1, slot: 1, nbt_view: detail.item.nbt_view };
        return route.fulfill({ json: detail });
    });
    const reads = await open(page, "de", { ...toolStorage, containers: [container] });
    const slot = page.locator("#storageSlots button[data-slot='28']");
    await slot.click();
    const nested = page.locator(".storage-inside .storage-icon:visible");
    try {
        await expect(nested.first().locator(".item-pixel")).toBeVisible({ timeout: 2000 });
        await expect(page.locator(".storage-extra")).toBeVisible();
        await page.locator("#storageItemDetails").click();
        await expect(page.locator(".storage-contents .item-pixel")).toHaveCount(9);
    } finally {
        release();
    }
    await expect(page.locator("#storageInspectorIcon img")).toHaveAttribute("src", "/api/icons/world-shulker");
    await expect(page.locator('.storage-contents img[src="/api/icons/world-diamond"]')).toHaveCount(9);
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 800, height: 950 });
    await expect(nested.locator('img[src="/api/icons/world-diamond"]')).toHaveCount(9);
    await expect(page.locator("#storageSlots button[data-slot='0'] img")).toHaveAttribute("src", "/api/icons/world-diamond");
    await expect(page.locator("#storageItemDetails")).toBeFocused();
    await expect(slot).toHaveAttribute("aria-pressed", "true");
    expect(reads.length).toBe(1);
});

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
        const diamond = page.locator("#storageSlots button[data-slot='0'] .item-pixel");
        await expect(diamond).toHaveCSS("background-image", /item-icons\.png/);
        const diamondPosition = await diamond.evaluate(el => getComputedStyle(el).backgroundPosition);
        expect(diamondPosition).not.toBe("0% 0%");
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
        await expect(page.locator(".storage-inside .match .item-pixel")).toHaveCSS("background-position", diamondPosition);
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

test("the storage player diamond clears the last digit of stacked counts at large font sizes", async ({ page }) => {
    const position = { x: .5, y: 64, z: .5 };
    const containers = Array.from({ length: 125 }, (_, y) =>
        box("c" + y, 0, 0, "chest", [stack(0, "carrot", 1)], { position: { x: 0, y, z: 0 } }));
    await page.route("**/api/villagers/scan", route => route.fulfill({ json: {
        success: true, world_revision: sample.world_revision, points: [{ name: "Alex", dimension: 0, position }],
    } }));
    await open(page, "de", { ...sample, containers }, [{ player_key: "p", label: "Sam", dimension: 0, position }]);
    await page.addStyleTag({ content: ":root { font-size: 20px; }" });
    await page.locator("#storageMapButton").click();
    await page.locator("#storageMapVillagers").click();
    const count = page.locator("#storageMapMarkers .has-player .map-count-storage");
    await expect(count).toHaveText("125");
    const gap = await count.evaluate(label => {
        const badge = label.closest("button"), diamond = getComputedStyle(badge, "::after");
        const box = badge.getBoundingClientRect(), size = parseFloat(diamond.width);
        const cx = box.right - badge.clientLeft - parseFloat(diamond.right) - size / 2;
        const cy = box.top + badge.clientTop + parseFloat(diamond.top) + size / 2;
        const range = document.createRange();
        range.selectNodeContents(label);
        const text = range.getBoundingClientRect();
        // Perpendicular distance from the digits to the 45° edge, including its 3px outline.
        return (cx - text.right + text.top + text.height / 4 - cy) / Math.SQRT2 - size / 2 - 3;
    });
    expect(gap).toBeGreaterThan(0);
});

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

test("playerless storage uses the scanned aliases and only shows unambiguous variants", async ({ page }) => {
    await open(page, "de", {
        ...sample, deep_freeze: true,
        compat_item_aliases: { "minecraft:item.bed": "minecraft:bed", "minecraft:item.wheat": "minecraft:wheat" },
        item_names: {
            "minecraft:item.bed": ["Weißes Bett", "White Bed"], "minecraft:item.wheat": ["Weizen", "Wheat"],
            "minecraft:wool": ["Wolle", "Wool"], "minecraft:potion": ["Trank", "Potion"],
        },
        containers: [box("variants", 0, 0, "chest", [
            stack(0, "wool", 32, { damage: 15, custom_name: "Ink" }), stack(1, "wool", 4, { damage: 0 }),
            stack(2, "wool", 8), stack(3, "item.wheat", 7), stack(4, "item.bed", 1, { damage: 14 }),
            stack(5, "item.bed", 1), stack(6, "potion", 1, { damage: 47 }),
            stack(7, "banner", 1, { damage: 15 }), stack(8, "banner", 2, { damage: 15, banner_type: 1 }),
        ])],
    });
    const search = page.locator("#storageSearch");
    const chip = page.locator('#storageTopItems [title="minecraft:wool"] .item-pixel');
    const slot = index => page.locator('#storageSlots [data-slot="' + index + '"] .item-pixel');
    const position = icon => icon.evaluate(el => getComputedStyle(el).backgroundPosition);
    await expect(chip).toHaveCSS("background-position", "0% 0%");
    expect(await position(slot(2))).toBe("0% 0%");
    const black = await position(slot(0));
    expect(black).not.toBe("0% 0%");
    expect(black).not.toBe(await position(slot(1)));
    await search.fill("Ink");
    await expect(chip).toHaveCSS("background-position", black);
    await search.fill("Weizen");
    await expect(page.locator("#storageCount")).toContainText("7 Stück");
    expect(await position(slot(3))).not.toBe("0% 0%");
    await search.fill("Red Bed");
    await expect(page.locator("#storageTopItems")).toContainText("Rotes Bett");
    await search.fill("White Bed");
    await expect(page.locator("#storageNoMatch")).toBeVisible();
    await search.fill("Frost");
    await expect(page.locator("#storageTopItems")).toContainText("Frost");
    await expect(page.locator("#storageTopItems")).not.toContainText("experimentell");
    await search.fill("banner");
    await expect(page.locator("#storageCount")).toContainText("3 Stück");
    await expect(page.locator("#storageTopItems")).not.toContainText(/Weißes|Ominöses/);
    await search.fill("Ominous Banner");
    await expect(page.locator("#storageCount")).toContainText("2 Stück");
    await expect(page.locator("#storageTopItems")).toContainText("Ominöses Banner");
    await search.fill("White Banner");
    await expect(page.locator("#storageCount")).toContainText("1 Stück");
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
    const controls = await page.locator(".storage-map-controls").boundingBox();
    expect(controls.y + controls.height).toBeLessThanOrEqual((await page.locator("#storageMap").boundingBox()).y);
    const original = await cluster.elementHandle();
    const startX = (await cluster.boundingBox()).x;
    await page.locator("#storageMap").press("ArrowLeft");
    await expect.poll(async () => (await cluster.boundingBox()).x).toBeGreaterThan(startX + 30);
    expect(await original.evaluate(node => node.isConnected)).toBe(true);
    await expect(distant).toHaveCount(0);
    await page.locator("#storageMap").press("ArrowRight");
    await expect(distant).toBeVisible();
    await page.locator("#storageMap").press("PageDown");
    await expect(cluster).toBeFocused();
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

test("panning a group across the edge updates its count and click target together", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 980 });
    const containers = [
        box("lower", 8, 0, "barrel", [stack(0, "apple", 4)]),
        box("upper", 8, 0, "chest", [stack(0, "apple", 3)], { position: { x: 8, y: 65, z: 0 } }),
        box("edge", 0, 0, "chest", [stack(0, "apple", 2)]),
        box("far", 300, 0, "chest", [stack(0, "apple", 1)]),
    ];
    await open(page, "en", { ...sample, containers });
    await page.locator("#storageMapButton").click();
    const map = page.locator("#storageMap"), cluster = map.locator(".storage-cluster");
    await expect(cluster).toHaveAccessibleName(/3 containers.*Zoom in/);
    await map.scrollIntoViewIfNeeded();
    const { x, y, width, height } = await map.boundingBox();
    // The leftmost container is 8% from the edge. Keep the stack just inside.
    await page.mouse.move(x + width / 2, y + height / 3);
    await page.mouse.down();
    await page.mouse.move(x + width * .41, y + height / 3);
    await page.mouse.up();
    await expect(cluster).toHaveText("2");
    await cluster.click();
    const entries = page.locator("#storageMapList button");
    await expect(entries).toHaveCount(2);
    expect(await entries.evaluateAll(nodes => nodes.map(n => n.dataset.id))).toEqual(["lower", "upper"]);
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
    const rescan = page.waitForRequest("**/api/storage/scan");
    await page.locator("#storageReload").click();
    expect((await rescan).postDataJSON().refresh).toBe(true);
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

async function storageViewport(page) {
    return page.locator("#storageMap").evaluate(map => {
        const grid = map.parentElement.style;
        const markers = [...map.querySelectorAll("button[data-id]")].map(node => [node.dataset.id, node.style.left, node.style.top]);
        return [grid.backgroundPosition, grid.backgroundSize, markers];
    });
}

test("storage navigation keeps the zoomed viewport and inspected slot until the search changes", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route("**/api/villagers/scan", route => route.fulfill({ json: {
        success: true, world_revision: sample.world_revision, villagers: [], summary: { total: 0 },
    } }));
    const scans = await open(page, "de", sample, [], { startInList: false });
    const map = page.locator("#storageMap");
    const storage = page.locator('.app-workflow-nav [data-workflow-view="storage"]');
    const slot = page.locator('#storageSlots [data-slot="3"]');
    await expect(map.locator('[data-id="main"]')).toBeVisible();
    const initial = await storageViewport(page);
    await map.press("+");
    await map.press("ArrowRight");
    await slot.click();
    await expect.poll(() => storageViewport(page)).not.toEqual(initial);
    const moved = await storageViewport(page);
    await page.locator('.app-workflow-nav [data-workflow-view="villagers"]').click();
    await expect(page.locator("#villagerResults")).toBeVisible();
    await storage.click();
    await expect(map.locator("button[data-id]").first()).toBeVisible();
    expect(await storageViewport(page)).toEqual(moved);
    await expect(slot).toHaveAttribute("aria-pressed", "true");
    await storage.click();
    expect(await storageViewport(page)).toEqual(moved);
    await page.locator("#storageListButton").click();
    await page.locator("#storageRows button").filter({ hasText: "Schatzkammer" }).click();
    await page.locator("#storageMapButton").click();
    await expect(map.locator("button[data-id]").first()).toBeVisible();
    expect(await storageViewport(page)).toEqual(moved);
    await expect(slot).toHaveAttribute("aria-pressed", "true");
    await page.locator("#storageListButton").click();
    await page.locator("#storageRows button").filter({ hasText: "Vorräte" }).click();
    await page.locator("#storageMapButton").click();
    await expect(map.locator('[data-id="food"]')).toHaveClass(/active/);
    expect(await storageViewport(page)).toEqual(initial);
    await page.locator("#storageSearch").fill("minecraft:iron_ingot");
    await expect(map.locator('[data-id="main"]')).toBeVisible();
    await expect(page.locator('#storageSlots [data-slot="2"]')).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => storageViewport(page)).not.toEqual(initial);
    // Switch views before the scheduled search has had a chance to paint.
    await page.locator("#storageSearch").evaluate(input => {
        input.value = "minecraft:bread";
        input.dispatchEvent(new Event("input"));
        document.querySelector("#storageListButton").click();
    });
    await expect(slot).toHaveAttribute("aria-pressed", "true");
    expect(scans).toHaveLength(1);
});

test("selecting a storage marker never recenters the map after toggling a layer", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, "de", sample, [], { startInList: false });
    const map = page.locator("#storageMap");
    const barrel = map.locator('[data-id="barrel"]');
    await expect(barrel).toBeVisible();
    const before = await storageViewport(page);
    for (const id of ["barrel", "main"]) {
        const marker = map.locator('[data-id="' + id + '"]');
        await marker.click();
        await expect(marker).toHaveClass(/active/);
        expect(await storageViewport(page)).toEqual(before);
    }
    await page.locator("#storageMapStorage").click();
    await expect(barrel).toHaveCount(0);
    await page.locator("#storageMapStorage").click();
    await barrel.click();
    await expect(barrel).toHaveClass(/active/);
    expect(await storageViewport(page)).toEqual(before);
});

test("storage layers preserve the viewport when distant villagers load until Show all", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route("**/api/villagers/scan", route => route.fulfill({ json: {
        success: true, world_revision: sample.world_revision, points: [
            { name: "Nah", dimension: 0, position: { x: 0, y: 64, z: 0 } },
            { name: "Fern", dimension: 0, position: { x: 1500, y: 64, z: 10 } },
        ],
    } }));
    await open(page, "de", sample, [], { startInList: false });
    const map = page.locator("#storageMap");
    const pin = map.locator('[data-id="main"]');
    const grid = () => map.evaluate(el => el.parentElement.style.backgroundPosition + "/" + el.parentElement.style.backgroundSize);
    await expect(pin).toBeVisible();
    const before = await grid();
    await page.locator("#storageMapVillagers").click();
    await expect(map.locator('[data-kind="villager"]')).toHaveCount(1);
    expect(await grid()).toBe(before);
    await expect(pin).toBeVisible();
    await page.locator("#storageMapFit").click();
    await expect.poll(grid).not.toBe(before);
    const fit = await grid();
    await page.locator("#storageMapVillagers").click();
    await expect(map.locator('[data-kind="villager"]')).toHaveCount(0);
    expect(await grid()).toBe(fit);
    await map.press("Home");
    await expect.poll(grid).toBe(before);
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
    await expectTerrainToFillFrame(page.locator("#storageMap"));
    const bounds = await key.boundingBox();
    const map = await page.locator("#storageMap").boundingBox();
    expect(bounds.y).toBeGreaterThanOrEqual(map.y + map.height);
    expect(await key.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const mapTop = () => page.locator("#storageMap").evaluate(el => el.getBoundingClientRect().top + scrollY);
    const top = await mapTop();
    await page.locator("#storageMapStorage").click();
    await expect(page.locator(".storage-map-key")).toBeHidden();
    expect(await mapTop()).toBe(top);
    await page.locator("#storageMapStorage").click();
    await expect(page.locator(".storage-map-key")).toBeVisible();
    expect(await mapTop()).toBe(top);
    await dimension.selectOption("1");
    await expect(key).toBeHidden();
});

test("a manual storage rescan replaces both terrain and villagers even when the world fingerprint stays unchanged", async ({ page }) => {
    const data = { ...sample, map_revision: "old" };
    const terrain = [], layers = [];
    await page.route("**/api/map/terrain", async route => {
        const area = route.request().postDataJSON();
        terrain.push(area.map_revision);
        const image = await page.evaluate(() => document.createElement("canvas").toDataURL());
        await route.fulfill({ json: { success: true, world_revision: data.world_revision, map_revision: data.map_revision, image } });
    });
    await page.route("**/api/villagers/scan", route => {
        layers.push(data.map_revision);
        return route.fulfill({ json: { success: true, world_revision: data.world_revision, map_revision: data.map_revision,
            points: [{ name: data.map_revision, dimension: 0, position: { x: 8, y: 64, z: 25 } }] } });
    });
    const calls = await open(page, "de", data);
    await page.locator("#storageMapButton").click();
    await page.locator("#storageMapVillagers").click();
    const marker = page.locator("#storageMapMarkers [data-kind='villager']");
    await expect(marker).toHaveAttribute("title", /old/);
    await expect(page.locator("#storageMap .terrain-image")).toBeVisible();
    data.map_revision = "new";
    await page.locator("#storageReload").click();
    await expect(marker).toHaveAttribute("title", /new/);
    await expect(page.locator("#storageMap .terrain-image")).toBeVisible();
    expect(calls.map(call => call.refresh)).toEqual([undefined, true]);
    expect(terrain).toEqual(["old", "new"]);
    expect(layers).toEqual(["old", "new"]);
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
    await expectTerrainToFillFrame(page.locator("#storageMap"));
    await expect(terrain).toHaveAttribute("title", "Blockfarben");
    await expect(page.locator("#storageMapTerrainLegend")).toBeHidden();
    expect(calls[0].world_revision).toBe(sample.world_revision);
    expect(calls[0].width).toBeLessThanOrEqual(16);
    const map = page.locator("#storageMap");
    const initialX = (await surface.boundingBox()).x;
    for (const [key, dx] of [["ArrowRight", -40], ["ArrowLeft", 0]]) {
        await map.press(key);
        await expect.poll(async () => (await surface.boundingBox()).x - initialX).toBeCloseTo(dx, 0);
        await expectTerrainToFillFrame(map);
    }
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
