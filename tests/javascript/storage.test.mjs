import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const context = { window: {} };
for (const name of ["villager_model", "storage"]) {
    vm.runInNewContext(readFileSync(`static/${name}.js`, "utf8"), context, { filename: name });
}
const { indexRows, search } = context.window.MCBEStorage;
const position = (x, y, z) => ({ x, y, z });
const store = (id, fields = {}) => ({ id, kind: "chest", dimension: 0, position: position(0, 64, 0), items: [], ...fields });
const item = (slot, name, count, extra) => ({ slot, name, count, ...extra });
const ids = result => Array.from(result.result, hit => hit.row.id);
const pair = store("pair", {
    kind: "double_chest", name: "Lager: Holz", position: position(-20, 64, 37), pair: position(-19, 64, 37),
    items: [
        item(0, "minecraft:diamond", 6),
        item(38, "minecraft:shulker_box", 1, { contents: [
            item(3, "minecraft:diamond", 24),
            item(4, "minecraft:book", 2, { custom_name: "Buch: Karte" }),
        ] }),
    ],
});
const barrel = store("barrel", {
    kind: "barrel", position: position(-16, 68, 37), items: [
        item(0, "minecraft:diamond", 17), item(1, "minecraft:diamond_sword", 1),
    ],
});
const other = store("other", { kind: "shulker", dimension: 1, position: pair.pair, items: [item(0, "mod:diamond", 5)] });
const index = indexRows([barrel, pair, other], stack => ({
    "minecraft:diamond": "Diamant", "minecraft:diamond_sword": "Diamantschwert",
}[stack.name] || ""));

test("exact item IDs count all matching stacks, including contents in the second chest half", () => {
    const hits = search(index, { query: "  MINECRAFT:DIAMOND  " });
    assert.deepEqual(ids(hits), ["pair", "barrel"]);
    assert.equal(hits.count, 47);
    assert.deepEqual(Array.from(hits.top, s => [s.name, s.count]), [["minecraft:diamond", 47]]);
    assert.equal(hits.result[0].amount, 30);
    assert.deepEqual(Array.from(hits.result[0].hits, hit => hit.slot), [0, 38]);
    assert.equal(hits.result[0].hits[1].item, pair.items[1].contents[0]);
    assert.equal(search(index, { query: "minecraft:diamon" }).count, 0);
    assert.equal(search(index, { query: "mod:diamond" }).count, 5);
    assert.equal(search(index, { query: "minecraft:shulker_box" }).count, 1);
    const named = indexRows([store("decoy", { name: "minecraft:diamond" })], () => "");
    assert.deepEqual(ids(search(named, { query: "minecraft:diamond" })), []);
});

test("map searches count other dimensions once per container with the same filters", () => {
    const options = { query: "diamond", dimension: 1, mapped: true };
    const result = search(index, options);
    assert.deepEqual(ids(result), ["other"]);
    assert.equal(result.count, 5);
    assert.equal(result.otherDimensions.get(0), 2);
    assert.equal(search(index, { ...options, kind: "barrel" }).otherDimensions.get(0), 1);
    assert.equal(search(index, { ...options, query: "minecraft:diamond" }).otherDimensions.get(0), 2);
    assert.equal(search(index, { ...options, query: "-19 64 37" }).otherDimensions.get(0), 1);
    assert.equal(search(index, { ...options, radius: 64, player: other }).otherDimensions.size, 0);
    assert.equal(search(index, { ...options, mapped: false }).otherDimensions.size, 0);
    assert.equal(search(index, { ...options, query: "" }).otherDimensions.size, 0);
});

test("localized labels, word separators and custom names are searchable without copying names to similar stacks", () => {
    assert.equal(search(index, { query: "diamANT" }).count, 48);
    assert.deepEqual(ids(search(index, { query: "diamond sword" })), ["barrel"]);
    const books = indexRows([pair, store("plain", { items: [item(5, "minecraft:book", 8)] })], () => "");
    assert.deepEqual(ids(search(books, { query: "Karte" })), ["pair"]);
    assert.equal(search(books, { query: "Buch: Karte" }).count, 2);
    const named = search(books, { query: "Lager: Holz" });
    assert.deepEqual(ids(named), ["pair"]);
    assert.equal(named.count, 0);
});

test("an XYZ query matches either chest half with exact signed coordinates", () => {
    for (const query of ["-20 / 64 / 37", "-19, 64, 37", "-19 64 37"]) {
        assert.deepEqual(ids(search(index, { dimension: 0, query })), ["pair"]);
    }
    for (const query of ["20 64 37", "19 / 64 / 3", "-19 64 3", "64 37 -19"]) {
        assert.deepEqual(ids(search(index, { query })), [], query);
    }
});

test("a region can contain only the second half and still returns the whole double chest once", () => {
    const region = { min_x: -19, max_x: -19, min_z: 37, max_z: 37, min_y: 64, max_y: 64, dimension: 0 };
    assert.deepEqual(ids(search(index, { region })), ["pair"]);
    assert.equal(search(index, { region: { ...region, min_x: -20 }, query: "Diamant" }).count, 30);
    assert.deepEqual(ids(search(index, { region: { ...region, min_y: 65, max_y: 70 } })), []);
    assert.deepEqual(ids(search(index, { region: { ...region, dimension: 1 } })), ["other"]);
});

test("distance uses XYZ and the nearer chest half in the player's dimension", () => {
    const player = { dimension: 0, position: position(-16, 64, 37) };
    const hits = search(index, { player });
    assert.deepEqual(ids(hits), ["pair", "barrel", "other"]);
    assert.deepEqual(Array.from(hits.result, hit => hit.away), [3, 4, Infinity]);
    assert.deepEqual(ids(search(index, { player, radius: 3 })), ["pair"]);
    assert.deepEqual(ids(search(index, { player, radius: 2 })), []);
    assert.deepEqual(ids(search(index, { player, radius: 64, dimension: 1 })), []);
    assert.deepEqual(ids(search(index, { player, radius: 0, dimension: 1 })), ["other"]);
});

test("kind and contents filters keep unresolved loot distinct from stored items", () => {
    const stores = indexRows([store("loot", { loot: true }), store("empty"), barrel, pair], () => "");
    assert.equal(search(stores).result.length, 4);
    assert.deepEqual(ids(search(stores, { filled: true, kind: "chest" })), []);
    assert.deepEqual(ids(search(stores, { filled: true, kind: "double_chest" })), ["pair"]);
    assert.equal(search(stores, { query: "diamond", kind: "barrel" }).count, 18);
});

test("variant labels remain searchable per stack while top items aggregate by ID", () => {
    const items = [
        item(0, "minecraft:potion", 1, { damage: 5 }),
        item(1, "minecraft:potion", 1, { damage: 8 }),
        ...Array.from({ length: 7 }, (_, i) => item(i + 2, "mod:item_" + i, i + 3)),
    ];
    const stores = indexRows([store("shelf", { items })], stack => ({ 5: "Nachtsicht", 8: "Sprungkraft" }[stack.damage] || ""));
    const found = search(stores, { query: "Sprungkraft" });
    assert.deepEqual(Array.from(found.result[0].hits, hit => hit.slot), [1]);
    assert.equal(found.top[0].damage, 8);
    const mixed = search(stores, { query: "minecraft:potion" }).top;
    assert.deepEqual(Array.from(mixed, s => [s.name, s.count, s.damage]), [["minecraft:potion", 2, undefined]]);
    assert.deepEqual(Array.from(search(stores).top, s => s.count), [9, 8, 7, 6, 5, 4]);
    assert.equal(search(stores).count, 44);
});
