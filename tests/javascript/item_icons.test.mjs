import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const context = { window: {} };
for (const name of ["item_catalog", "html_utils", "inventory_rendering", "slot_display"]) {
    vm.runInNewContext(readFileSync(`static/${name}.js`, "utf8"), context, { filename: name });
}
const db = JSON.parse(readFileSync("mcbe_editor/resources/item_db.json", "utf8"));
const addable = new Set(db.addable_items);
const pack = { "minecraft:stone": { url: "stone.png" }, "minecraft:potion": { url: "potion.png" } };
const { getItemFallback: icon, getItemIconMeta } = context.window.MCBEItemCatalog.createItemCatalog({
    getCompatItemAliases: () => db.compat_item_aliases,
    getAddableItems: () => addable,
    getItemIconIndex: () => pack,
});
const { itemIconPosition, itemIconHtml } = context.window.MCBEHtmlUtils;

test("the built-in icons cover 150 distinct catalog items including all tool and armor tiers", () => {
    const cells = db.addable_items.map(id => icon(id)).filter(Boolean);
    assert.deepEqual(cells.sort((a, b) => a - b), Array.from({ length: 150 }, (_, i) => i + 1));
    assert.equal(new Set(cells.map(itemIconPosition)).size, 150);
    for (const id of db.addable_items) {
        if (/^minecraft:(wooden|stone|chainmail|leather|iron|copper|golden|diamond|netherite)_(sword|pickaxe|axe|hoe|shovel|helmet|chestplate|leggings|boots)$/.test(id)) {
            assert.ok(icon(id), id);
        }
    }
});

test("match exact items and legacy variants without guessing by substring or material alias", () => {
    assert.equal(icon({ name: "minecraft:iron_hoe", damage: 12 }), icon("minecraft:iron_hoe"));
    assert.notEqual(icon("minecraft:stone"), icon("minecraft:redstone"));
    assert.equal(icon("minecraft:wool", 15), icon("minecraft:black_wool"));
    assert.equal(icon("minecraft:wool", 0), icon("minecraft:white_wool"));
    assert.equal(icon("minecraft:item.wheat"), icon("minecraft:wheat"));
    for (const id of ["minecraft:composter", "minecraft:andesite", "minecraft:redstone_block", "addon:iron_hoe", "minecraft:fake_iron_hoe", ""]) {
        assert.equal(icon(id), 0, id);
    }
});

test("scan catalogs retain world-specific aliases and potion names while packs update live", () => {
    let icons = {};
    const player = context.window.MCBEItemCatalog.createItemCatalog({
        getCompatItemAliases: () => ({}), getDeepFreeze: () => false, getItemIconIndex: () => icons,
    });
    const scan = player.forScan({ deep_freeze: true, compat_item_aliases: {
        "minecraft:item.wheat": "minecraft:wheat", "minecraft:item.bed": "minecraft:bed",
    } });
    assert.equal(scan.getItemFallback("minecraft:item.wheat"), icon("minecraft:wheat"));
    assert.equal(player.getItemFallback("minecraft:item.wheat"), 0);
    assert.equal(scan.savedVariantNames("minecraft:item.bed")[1], "Bed");
    assert.equal(scan.savedVariantNames("minecraft:item.bed", 14)[1], "Red Bed");
    assert.doesNotMatch(scan.savedVariantNames("minecraft:potion", 47)[1], /Experimental/);
    assert.match(player.savedVariantNames("minecraft:potion", 47)[1], /Experimental/);
    icons = { "minecraft:wheat": { url: "wheat.png" }, "minecraft:stone": { url: "stone.png" } };
    assert.equal(scan.getItemIconMeta("minecraft:item.wheat").url, "wheat.png");
    assert.equal(scan.getItemIconMeta("minecraft:granite"), null);
});

test("sharing icon artwork with a nearby item does not change a legacy stack's display name", () => {
    const catalog = context.window.MCBEItemCatalog.createItemCatalog({ getItemIconIndex: () => ({}) });
    const scan = catalog.forScan({ item_names: {
        "minecraft:poppy": ["Mohn", "Poppy"], "minecraft:red_stained_glass": ["Rotes Glas", "Red Stained Glass"],
    } });
    assert.equal(scan.savedVariantNames("minecraft:red_flower", 0), null);
    assert.equal(scan.savedVariantNames("minecraft:hard_stained_glass", 14), null);
    assert.equal(scan.savedVariantNames("minecraft:stained_glass", 14)[1], "Red Stained Glass");
    assert.equal(scan.savedVariantNames("minecraft:stained_glass")[1], "Stained Glass");
    assert.equal(scan.savedVariantNames("minecraft:concretepowder")[1], "Concrete Powder");
    assert.equal(scan.savedVariantNames("minecraft:concrete")[1], "Concrete");
});

test("a partial pack cannot mask distinct materials or unrelated add-on items", () => {
    assert.equal(getItemIconMeta("minecraft:stone"), pack["minecraft:stone"]);
    assert.equal(getItemIconMeta("minecraft:granite"), null);
    const nbt_view = { value: { Block: { value: { name: { value: "minecraft:stone" } } } } };
    assert.equal(getItemIconMeta({ name: "minecraft:granite", nbt_view }), null);
    assert.equal(getItemIconMeta({ name: "minecraft:legacy", nbt_view }), pack["minecraft:stone"]);
    assert.equal(getItemIconMeta("minecraft:andesite"), null);
    assert.equal(getItemIconMeta("addon:super_potion"), null);
    assert.equal(getItemIconMeta("minecraft:potion_stand"), null);
    assert.equal(getItemIconMeta("minecraft:mundane_potion"), pack["minecraft:potion"]);
});

test("inventory labels and slot filters agree on saved colors and ominous banners", () => {
    const itemCatalog = context.window.MCBEItemCatalog.createItemCatalog({
        getItemsDb: () => db.items, getCompatItemAliases: () => db.compat_item_aliases,
    });
    const { detailItemLabel } = context.window.MCBESlotDisplay.createInventorySlotDisplayFacade({ itemCatalog });
    const { slotMatchesGridFilter } = context.window.MCBEInventoryRendering.createInventoryRenderer({
        ...itemCatalog, itemRequiresOriginalNbt: () => false,
    });
    for (const [name, damage, label, query, wrong] of [
        ["stained_glass", 14, "Rotes Glas", "red stained glass", "white stained glass"],
        ["dye", 1, "Roter Farbstoff", "red dye", "ink sac"],
        ["bed", 14, "Rotes Bett", "red bed", "white bed"],
        ["banner", 1, "Rotes Banner", "red banner", "black banner"],
        ["wool", 15, "Schwarze Wolle", "black wool", "white wool"],
    ]) {
        const item = { name: "minecraft:" + name, damage };
        assert.equal(detailItemLabel(item.name, "", damage, item), label);
        assert.equal(slotMatchesGridFilter(item, query), true, query);
        assert.equal(slotMatchesGridFilter(item, wrong), false, wrong);
    }
    const banner = { name: "minecraft:banner", damage: 15, special_item: { kind: "banner", data: { type: 1 } } };
    assert.equal(detailItemLabel(banner.name, "", banner.damage, banner), "Ominöses Banner");
    assert.equal(slotMatchesGridFilter(banner, "ominous banner"), true);
    assert.equal(slotMatchesGridFilter(banner, "white banner"), false);
});

test("invalid cells render the neutral placeholder without injecting CSS or markup", () => {
    for (const value of [-1, 151, 0.1, NaN, '0; color:red" onclick="alert(1)']) {
        assert.equal(itemIconHtml({ fallbackIcon: value }), itemIconHtml());
    }
});
