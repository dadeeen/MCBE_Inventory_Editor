import { expect, test } from "@playwright/test";
import { openDragFixture } from "./fixtures/app.mjs";

for (const iconsFirst of [true, false]) {
    test(`automatic player selection shows the missing pattern hint when ${iconsFirst ? "icons load" : "the player loads"} first`, async ({ page }) => {
        let requests = 0;
        await page.route("**/api/icons/status*", async route => {
            const world = new URL(route.request().url()).searchParams.get("world_path");
            if (world) {
                requests++;
                if (!iconsFirst) await page.locator("#inventoryContainer").waitFor({ state: "visible" });
            }
            await route.fulfill({ json: {
                success: true, icons: {}, count: 1, missing_banner_patterns: world ? ["illager"] : [], sources: [], warnings: [],
            } });
        });
        await openDragFixture(page, async () => {
            if (iconsFirst) await page.waitForFunction(() => iconSourceSummary.missing_banner_patterns?.includes("illager"));
            return {};
        });
        await expect(page.locator("#iconHintBanner")).toContainText("Bannermuster fehlen");
        expect(requests).toBe(1);
    });
}

test("pack icons take priority and a broken image restores the same built-in item across views", async ({ page }) => {
    const items = {
        "minecraft:iron_hoe": ["Eisenhacke", "Iron Hoe"],
        "minecraft:stone": ["Stein", "Stone"],
        "minecraft:composter": ["Komposter", "Composter"],
    };
    const icons = {};
    await page.route("**/api/icons/status*", route => route.fulfill({ json: {
        success: true, icons, count: Object.keys(icons).length, sources: [], warnings: [],
    } }));
    await openDragFixture(page, {
        items_db: items, addable_items: Object.keys(items),
        inventory: Object.fromEntries(Object.keys(items).map((name, slot) => [slot, { name, slot, count: 1, damage: 0 }])),
    });
    const slot = n => page.locator(`.inventory-slot[data-slot="${n}"]`);
    const hoe = slot(0).locator(".item-pixel");
    await expect(hoe).toHaveCSS("background-image", /item-icons\.png/);
    const position = await hoe.evaluate(el => getComputedStyle(el).backgroundPosition);
    expect(position).not.toBe("0% 0%");
    await expect(slot(2).locator(".item-pixel")).toHaveCSS("background-position", "0% 0%");
    await expect(slot(3).locator(".item-pixel")).toHaveCount(0);

    icons["minecraft:stone"] = { url: "/api/icons/test-stone" };
    icons["minecraft:iron_hoe"] = { url: "/api/icons/test-hoe" };
    await page.route("**/api/icons/test-stone", route => route.fulfill({
        contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>',
    }));
    await page.route("**/api/icons/test-hoe", route => route.fulfill({ contentType: "image/png", body: "broken" }));
    const requested = page.waitForRequest("**/api/icons/test-hoe");
    await page.evaluate(() => loadLocalIconIndex({ rescan: false }));
    await requested;
    await expect(slot(1).locator("img")).toHaveAttribute("src", "/api/icons/test-stone");
    await expect(hoe).toHaveCSS("background-position", position);
    await slot(0).click();
    await expect(page.locator("#detailPreviewIcon .item-pixel")).toHaveCSS("background-position", position);
    await page.locator("#btnBrowserDetail").click();
    await page.locator("#browserSearchInput").fill("minecraft:iron_hoe");
    await expect(page.locator(".browser-item-icon .item-pixel")).toHaveCSS("background-position", position);
    const result = page.locator(".browser-item");
    await result.focus();
    icons["minecraft:iron_hoe"] = { url: "/api/icons/test-stone" };
    await page.evaluate(() => loadLocalIconIndex({ rescan: false }));
    await expect(result.locator("img")).toHaveAttribute("src", "/api/icons/test-stone");
    await expect(result).toBeFocused();
});

test("numbered mobile slots leave room for the item", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    await openDragFixture(page);
    await page.locator("#toggleSlotNumbers").setChecked(true);
    const slot = page.locator('.inventory-slot[data-slot="0"]');
    const number = await slot.locator(".slot-number-badge").boundingBox();
    const item = await slot.locator(".item-pixel").boundingBox();
    expect(item.y).toBeGreaterThanOrEqual(number.y + number.height);
    expect(item.width).toBeGreaterThanOrEqual(18);
    expect(item.height).toBe(item.width);
});

test("slot numbers, NBT warnings and item icons stay separate in equipment and the ender chest", async ({ page }) => {
    const item = { name: "minecraft:iron_helmet", count: 1, damage: 0, has_protected_nbt: true };
    await openDragFixture(page, {
        inventory: { 103: { ...item, slot: 103 }, "-106": { ...item, slot: -106 } },
        ender_chest: { 26: { ...item, slot: 26 } },
    });
    await page.locator("#toggleSlotNumbers").setChecked(true);
    for (const [width, font] of [[1440, 16], [1181, 16], [390, 16], [320, 20]]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(size => { document.documentElement.style.fontSize = size + "px"; }, font);
        const slots = page.locator(".inventory-slot:has(.item-unknown-badge)");
        await expect(slots).toHaveCount(3);
        const collisions = await slots.evaluateAll(nodes => nodes.filter(slot => {
            const rect = selector => slot.querySelector(selector).getBoundingClientRect();
            const n = rect(".slot-number-badge"), w = rect(".item-unknown-badge"), i = rect(".item-pixel");
            const box = slot.getBoundingClientRect();
            return n.right > box.right || n.bottom > w.top && n.right > w.left || Math.max(n.bottom, w.bottom) > i.top;
        }).map(slot => slot.dataset.slotLabel));
        expect(collisions, `${width}px / ${font}px`).toEqual([]);
    }
});
