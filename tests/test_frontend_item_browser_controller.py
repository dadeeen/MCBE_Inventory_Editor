import textwrap

from tests.node_runner import run_node


def test_frontend_item_browser_controller_autocomplete_applies_detail_selection() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const code = fs.readFileSync("static/item_browser_controller.js", "utf8");
            const context = {
                window: {},
                document: { addEventListener() {} },
                Event: function Event(type, options = {}) { this.type = type; this.options = options; },
            };
            vm.runInNewContext(code, context, { filename: "static/item_browser_controller.js" });

            function input(value = "") {
                return {
                    value,
                    listeners: {},
                    dispatched: [],
                    addEventListener(type, fn) { this.listeners[type] = fn; },
                    dispatchEvent(event) { this.dispatched.push(event); },
                };
            }

            const rows = [];
            const detailInput = input("minecraft:stone");
            const detailList = {
                innerHTML: "",
                style: { display: "none" },
                appendChild(row) { rows.push(row); },
                contains() { return false; },
            };
            const calls = [];
            const controller = context.window.MCBEItemBrowserController.createItemBrowserController({
                elements: { detailInput, detailAutocomplete: detailList },
                itemBrowserLogic: {
                    autocompleteMatches: () => [{ id: "minecraft:apple", de: "Apfel", en: "Apple" }],
                    autocompleteItemElement(item, icon, availability) {
                        return { item, icon, availability, addEventListener(type, fn) { this[type] = fn; } };
                    },
                    browserItems: () => [],
                },
                getItemFallback: id => id === "minecraft:apple" ? 4 : 0,
                getItemIconMeta: id => id === "minecraft:apple" ? { url: "/api/icons/apple" } : null,
                getItemIconTint: id => id === "minecraft:apple" ? "#c06040" : "",
                getItemAvailability: id => id === "minecraft:apple" ? { key: "creative", label: "Kreativ" } : null,
                onDetailItemChanged: item => calls.push({ changed: item }),
                onApplyDetailItem: () => calls.push({ applied: true }),
                documentObj: { addEventListener() {} },
            });

            controller.wire();
            detailInput.listeners.input({ target: { value: "app" } });
            assert.strictEqual(detailList.style.display, "block");
            assert.strictEqual(rows.length, 1);
            assert.strictEqual(JSON.stringify(rows[0].icon), JSON.stringify({
                iconUrl: "/api/icons/apple",
                fallbackIcon: 4,
                iconTint: "#c06040",
            }));
            assert.strictEqual(JSON.stringify(rows[0].availability), JSON.stringify({ key: "creative", label: "Kreativ" }));
            rows[0].click();

            assert.strictEqual(detailInput.value, "minecraft:apple");
            assert.strictEqual(detailList.style.display, "none");
            assert.deepStrictEqual(calls, [{ changed: "minecraft:apple" }, { applied: true }]);
            assert.strictEqual(detailInput.dispatched[0].type, "input");
            assert.strictEqual(detailInput.dispatched[0].options.bubbles, true);
            """
        )
    )


def test_frontend_item_browser_controller_enter_resolves_names_without_guessing() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            let english = false;
            const context = {
                window: { MCBEI18n: { isEnglish: () => english } },
                document: { addEventListener() {} },
                Event: function Event(type) { this.type = type; },
            };
            for (const name of ["item_browser_logic", "item_browser_controller"]) {
                vm.runInNewContext(fs.readFileSync(`static/${name}.js`, "utf8"), context);
            }
            const data = JSON.parse(fs.readFileSync("mcbe_editor/resources/item_db.json", "utf8"));
            let items = data.items;
            let blocked = new Set(data.block_only_items);
            let addable = new Set(data.addable_items);
            const input = () => ({
                value: "", listeners: {},
                addEventListener(type, fn) { this.listeners[type] = fn; },
                dispatchEvent() {},
            });
            const detailInput = input();
            const bulkInput = input();
            const applied = [];
            const variants = [];
            const controller = context.window.MCBEItemBrowserController.createItemBrowserController({
                elements: {
                    detailInput, detailAutocomplete: { style: {}, innerHTML: "" },
                    bulkInput, bulkAutocomplete: { style: {}, innerHTML: "" },
                },
                getItemsDb: () => items,
                getBlockOnlyItems: () => blocked,
                getAddableItems: () => addable,
                getItemVariantsForId: id => id === "minecraft:bed" ? [
                    { damage: 0, names: ["Weißes Bett", "White Bed"], searchIds: ["minecraft:white_bed"] },
                    { damage: 15, names: ["Schwarzes Bett", "Black Bed"], searchIds: ["minecraft:black_bed"] },
                ] : [],
                onApplyDetailItem: () => applied.push(detailInput.value),
                onDetailItemVariantSelected: item => variants.push(item.damage),
            });
            controller.wire();
            function enter(query, expected, target = detailInput) {
                target.value = query;
                let prevented = false;
                const before = applied.length;
                target.listeners.keydown({ key: "Enter", preventDefault() { prevented = true; } });
                assert.strictEqual(target.value, expected || query, query);
                assert.strictEqual(prevented, Boolean(expected), query);
                assert.strictEqual(applied.length - before, Number(Boolean(expected) && target === detailInput));
            }
            detailInput.value = "minecraft:stone";
            for (const key of ["Enter", "Escape"]) {
                detailInput.listeners.keydown({key, isComposing: true, keyCode: 229,
                    preventDefault() { throw new Error('IME keys must be left to the input method'); }});
            }
            assert.deepStrictEqual(applied, []);
            for (const query of ["Stein", "  StEiN  ", "stone", "minecraft:stone"]) {
                enter(query, "minecraft:stone");
            }
            enter("stein", "minecraft:stone", bulkInput);
            enter("sto", null);
            enter("", null);
            blocked.add("minecraft:stone");
            enter("stein", null);
            blocked.delete("minecraft:stone");
            english = true;
            enter("stein", null);
            enter("stone", "minecraft:stone");
            english = false;
            enter("schwarzes bett", "minecraft:bed");
            enter("black_bed", "minecraft:bed");
            enter("minecraft:black_bed", "minecraft:bed");
            enter("minecraft:bed", "minecraft:bed");
            // A base id without namespace resolves like the full id.
            enter("bed", "minecraft:bed");
            assert.deepStrictEqual(variants, [15, 15, 15, 0, 0]);

            // Duplicate exact names beyond the visible ten must stay ambiguous.
            items = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [
                `test:duplicate_${i}`, ["Testname", "Test name"],
            ]));
            addable = null;
            blocked = null;
            assert.strictEqual(controller.autocompleteMatches("Testname").length, 10);
            enter("Testname", null);
            enter("test:duplicate_11", "test:duplicate_11");
            enter("duplicate_11", "test:duplicate_11");
            enter("cate_11", "test:duplicate_11");
            """
        )
    )


def test_frontend_item_browser_controller_keeps_suggestions_closed_after_selection() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = {
                window: {},
                document: { addEventListener() {} },
                Event: function Event(type) { this.type = type; },
            };
            vm.runInNewContext(fs.readFileSync("static/item_browser_controller.js", "utf8"), context);

            const detailInput = {
                value: "", listeners: {},
                addEventListener(type, fn) { this.listeners[type] = fn; },
                // The real input element runs its own listeners on a dispatched event.
                dispatchEvent(event) { this.listeners[event.type]?.({ type: event.type, target: this }); },
            };
            const detailList = {
                rows: [], style: { display: "none" },
                // Assigning an empty innerHTML detaches the rendered rows.
                set innerHTML(value) { if (!value) this.rows = []; this.html = value; },
                get innerHTML() { return this.html || ""; },
                appendChild(row) { this.rows.push(row); },
                contains() { return false; },
            };
            const applied = [];
            const controller = context.window.MCBEItemBrowserController.createItemBrowserController({
                elements: { detailInput, detailAutocomplete: detailList },
                itemBrowserLogic: {
                    autocompleteMatches: () => [
                        { id: "minecraft:stone", de: "Stein", en: "Stone" },
                        { id: "minecraft:stone_stairs", de: "Steintreppe", en: "Stone Stairs" },
                    ],
                    autocompleteSelection: matches => matches[0],
                    autocompleteItemElement: item => ({
                        item, addEventListener(type, fn) { this[type] = fn; },
                    }),
                },
                onApplyDetailItem: () => applied.push(detailInput.value),
            });
            controller.wire();

            function type(query) {
                detailInput.value = query;
                detailInput.listeners.input({ type: "input", target: detailInput });
            }

            type("stein");
            assert.strictEqual(detailList.style.display, "block");
            assert.strictEqual(detailList.rows.length, 2);

            detailInput.listeners.keydown({ key: "Enter", preventDefault() {} });
            assert.strictEqual(detailInput.value, "minecraft:stone");
            assert.strictEqual(detailList.style.display, "none");
            assert.strictEqual(detailList.rows.length, 0);
            assert.deepStrictEqual(applied, ["minecraft:stone"]);

            type("stein");
            assert.strictEqual(detailList.style.display, "block");
            detailList.rows[1].click();
            assert.strictEqual(detailInput.value, "minecraft:stone_stairs");
            assert.strictEqual(detailList.style.display, "none");
            assert.strictEqual(detailList.rows.length, 0);
            assert.deepStrictEqual(applied, ["minecraft:stone", "minecraft:stone_stairs"]);

            // Later input still opens the list again.
            type("stein");
            assert.strictEqual(detailList.style.display, "block");
            assert.strictEqual(detailList.rows.length, 2);
            """
        )
    )


def test_frontend_item_browser_controller_applies_only_after_selecting_bed_damage() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = {
                window: {},
                document: { addEventListener() {} },
                Event: function Event(type, options = {}) { this.type = type; this.options = options; },
            };
            vm.runInNewContext(fs.readFileSync("static/item_browser_controller.js", "utf8"), context, {
                filename: "static/item_browser_controller.js",
            });
            const detailInput = {
                value: "minecraft:bed",
                dispatched: [],
                dispatchEvent(event) { this.dispatched.push(event); },
            };
            const detailList = { style: {}, innerHTML: "" };
            const calls = [];
            const controller = context.window.MCBEItemBrowserController.createItemBrowserController({
                elements: { detailInput },
                onDetailItemChanged: value => calls.push(["changed", value]),
                onDetailItemVariantSelected: item => calls.push(["variant", item.damage]),
                onApplyDetailItem: () => calls.push(["apply"]),
                documentObj: { addEventListener() {} },
            });

            controller.selectAutocompleteItem(
                detailInput,
                detailList,
                { id: "minecraft:bed", damage: 15 },
            );

            // The controller selects the ID even when it equals the
            // query; only the item form knows the identity of its draft.
            assert.deepStrictEqual(calls, [["changed", "minecraft:bed"], ["variant", 15], ["apply"]]);
            assert.strictEqual(detailInput.value, "minecraft:bed");
            assert.strictEqual(detailInput.dispatched.length, 1);
            """
        )
    )


def test_frontend_item_browser_controller_applies_detail_but_keeps_bulk_as_draft() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const code = fs.readFileSync("static/item_browser_controller.js", "utf8");
            const context = {
                window: {},
                document: { addEventListener() {} },
                Event: function Event(type, options = {}) { this.type = type; this.options = options; },
            };
            vm.runInNewContext(code, context, { filename: "static/item_browser_controller.js" });

            function element() {
                return {
                    value: "",
                    listeners: {},
                    style: { display: "none" },
                    dispatched: [],
                    addEventListener(type, fn) { this.listeners[type] = fn; },
                    dispatchEvent(event) { this.dispatched.push(event); },
                    focus(options) { this.focused = true; this.focusOptions = options; },
                    setAttribute(name, value) { this.attributes = { ...(this.attributes || {}), [name]: value }; },
                    contains() { return false; },
                };
            }

            const cards = [];
            const overlay = element();
            overlay.showModal = function () { this.open = true; };
            overlay.close = function () { this.open = false; };
            const bulkInput = element();
            const bulkButton = element();
            const detailInput = element();
            const detailButton = element();
            const changed = [];
            const applied = [];
            const searchInput = element();
            const grid = {
                innerHTML: "old",
                children: [],
                appendChild(card) { cards.push(card); },
            };
            const count = { textContent: "" };
            const categorySelect = { value: "weapons", selectedIndex: 0, options: [{ text: "Alle Kategorien" }], addEventListener() {} };
            const sortSelect = { value: "az", addEventListener() {} };
            const rootClasses = new Set();
            const bodyClasses = new Set();
            const classList = classes => ({
                add(name) { classes.add(name); },
                remove(name) { classes.delete(name); },
            });
            const scrollCalls = [];
            const fakeDocument = {
                addEventListener() {},
                documentElement: { classList: classList(rootClasses) },
                body: { classList: classList(bodyClasses), style: {} },
                defaultView: { scrollY: 320, scrollTo(x, y) { scrollCalls.push([x, y]); } },
            };
            const controller = context.window.MCBEItemBrowserController.createItemBrowserController({
                elements: { overlay, grid, searchInput, categorySelect, sortSelect, count,
                    bulkInput, bulkBrowserButton: bulkButton, detailInput, detailBrowserButton: detailButton },
                itemBrowserLogic: {
                    autocompleteMatches: () => [],
                    browserItems: (_itemsDb, options) => {
                        assert.strictEqual(JSON.stringify(options), JSON.stringify({
                            query: "", category: "all", sortMode: "type", blockOnlyIds: null, addableIds: null, blockItemIds: null,
                        }));
                        return [["minecraft:apple", ["Apfel", "Apple"]]];
                    },
                    browserItemCardElement(model) {
                        return { model, addEventListener(type, fn) { this[type] = fn; } };
                    },
                    browserCountText: ({ count, categoryLabel, sortMode }) => `${count}:${categoryLabel}:${sortMode}`,
                    browserEmptyHtml: () => "empty",
                },
                getItemFallback: () => 4,
                getItemIconMeta: () => ({ url: "/icons/apple.png" }),
                getItemAvailability: id => id === "minecraft:apple" ? { key: "creative", label: "Kreativ" } : null,
                onDetailItemChanged: id => changed.push(id),
                onApplyDetailItem: () => applied.push(detailInput.value),
                documentObj: fakeDocument,
            });

            controller.wire();
            bulkButton.listeners.click();
            assert.strictEqual(overlay.style.display, "flex");
            assert.strictEqual(overlay.attributes["aria-hidden"], "false");
            assert.strictEqual(searchInput.focused, true);
            assert.strictEqual(categorySelect.value, "all");
            assert.strictEqual(sortSelect.value, "type");
            assert.strictEqual(count.textContent, "1:Alle Kategorien:type");
            assert.strictEqual(cards[0].model.iconUrl, "/icons/apple.png");
            assert.strictEqual(JSON.stringify(cards[0].model.availability), JSON.stringify({ key: "creative", label: "Kreativ" }));
            assert.strictEqual(rootClasses.has("item-browser-open"), true);
            assert.strictEqual(bodyClasses.has("item-browser-open"), true);
            assert.strictEqual(fakeDocument.body.style.top, "-320px");

            cards[0].click();
            assert.strictEqual(bulkInput.value, "minecraft:apple");
            assert.strictEqual(overlay.style.display, "none");
            assert.strictEqual(overlay.attributes["aria-hidden"], "true");
            assert.strictEqual(bulkButton.focused, true);
            assert.strictEqual(bulkButton.focusOptions.preventScroll, true);
            assert.strictEqual(rootClasses.has("item-browser-open"), false);
            assert.strictEqual(bodyClasses.has("item-browser-open"), false);
            assert.strictEqual(fakeDocument.body.style.top, "");
            assert.deepStrictEqual(scrollCalls, [[0, 320]]);
            assert.strictEqual(bulkInput.dispatched[0].type, "input");
            assert.deepStrictEqual(changed, []);
            assert.deepStrictEqual(applied, []);

            detailButton.listeners.click();
            cards.at(-1).click();
            assert.strictEqual(detailInput.value, "minecraft:apple");
            assert.strictEqual(overlay.style.display, "none");
            assert.strictEqual(detailButton.focused, true);
            assert.strictEqual(detailInput.dispatched[0].type, "input");
            assert.deepStrictEqual(changed, ["minecraft:apple"]);
            assert.deepStrictEqual(applied, ["minecraft:apple"]);
            """
        )
    )


def test_frontend_item_browser_controller_renders_in_chunks_with_load_more() -> None:
    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const context = {
                window: {},
                document: { addEventListener() {} },
                Event: function Event(type, options = {}) { this.type = type; this.options = options; },
            };
            vm.runInNewContext(fs.readFileSync("static/html_utils.js", "utf8"), context);
            vm.runInNewContext(fs.readFileSync("static/item_browser_logic.js", "utf8"), context, { filename: "static/item_browser_logic.js" });
            vm.runInNewContext(fs.readFileSync("static/item_browser_controller.js", "utf8"), context, { filename: "static/item_browser_controller.js" });

            function element() {
                return {
                    value: "",
                    listeners: {},
                    style: { display: "none" },
                    addEventListener(type, fn) { this.listeners[type] = fn; },
                    dispatchEvent() {},
                    focus() {},
                    contains() { return false; },
                };
            }

            // 450 Items ergeben 200 + 200 + 50 in drei Portionen.
            const itemsDb = {};
            for (let i = 0; i < 450; i++) {
                const id = `minecraft:item_${String(i).padStart(4, "0")}`;
                itemsDb[id] = [`Item ${i}`, `Item ${i}`];
            }

            const gridChildren = [];
            const grid = {
                innerHTML: "",
                appendChild(node) { gridChildren.push(node); },
            };
            const fakeDocument = {
                addEventListener() {},
                createElement(tag) {
                    return {
                        tagName: String(tag).toUpperCase(),
                        className: "",
                        textContent: "",
                        innerHTML: "",
                        listeners: {},
                        addEventListener(type, fn) { this.listeners[type] = fn; },
                        remove() {
                            const index = gridChildren.indexOf(this);
                            if (index >= 0) gridChildren.splice(index, 1);
                        },
                    };
                },
            };
            // Karten werden über browserItemCardElement mit dem globalen document gebaut.
            context.document = fakeDocument;

            const overlay = element();
            overlay.showModal = function () { this.open = true; };
            overlay.close = function () { this.open = false; };
            const searchInput = element();
            const count = { textContent: "" };
            const controller = context.window.MCBEItemBrowserController.createItemBrowserController({
                elements: { overlay, grid, searchInput, count, bulkInput: element(), bulkBrowserButton: element() },
                itemBrowserLogic: context.window.MCBEItemBrowserLogic,
                getItemsDb: () => itemsDb,
                getItemFallback: () => 0,
                getItemIconMeta: () => null,
                documentObj: fakeDocument,
            });

            controller.renderBrowserItems("");
            // 200 Karten plus der Nachlade-Button.
            assert.strictEqual(gridChildren.length, 201);
            const moreButton = gridChildren[200];
            assert.strictEqual(moreButton.className, "browser-load-more");
            assert.strictEqual(moreButton.textContent, "Weitere 200 von 250 anzeigen");
            assert.ok(count.textContent.startsWith("450 Items"));

            moreButton.listeners.click();
            // 400 Karten, Button mit aktualisiertem Label wieder am Ende.
            assert.strictEqual(gridChildren.length, 401);
            assert.strictEqual(gridChildren[400], moreButton);
            assert.strictEqual(moreButton.textContent, "Weitere 50 von 50 anzeigen");

            moreButton.listeners.click();
            // Alle 450 Karten, kein Button mehr.
            assert.strictEqual(gridChildren.length, 450);
            assert.ok(!gridChildren.includes(moreButton));

            // Eine Suche rendert klein und ohne Button.
            gridChildren.length = 0;
            controller.renderBrowserItems("item_0001");
            assert.strictEqual(gridChildren.length, 1);
            """
        )
    )


def test_item_picker_keeps_selection_isolated_and_rechecks_stale_or_blocked_targets() -> None:
    run_node(r"""
        const assert = require('assert');
        const vm = require('vm');
        const fs = require('fs');
        const ctx = {window: {}, document: {}};
        vm.runInNewContext(fs.readFileSync('static/item_browser_controller.js', 'utf8'), ctx);
        const element = () => ({style: {}, setAttribute() {}, addEventListener() {}, appendChild() {}, focus() {},
            showModal() {this.open=true;}, close() {this.open=false;}});
        const overlay = element();
        const cards = [];
        let reason = '', valid = true, selected = [], applied = 0;
        const controller = ctx.window.MCBEItemBrowserController.createItemBrowserController({
            elements: {overlay, grid: {...element(), appendChild(card) {cards.push(card);}}, searchInput: element(), count: element()},
            getEquipmentTargets: () => {throw new Error('Container picker must not inherit selected equipment slots');},
            documentObj: {createElement: element}, onApplyDetailItem: () => applied++,
            getItemVariantsForId: () => [{damage: 5}],
            itemBrowserLogic: {
                browserItems: (_, options) => {
                    assert.ok(options.itemVariantsForId);
                    return [['minecraft:goat_horn', ['Horn','Horn'], {damage:5}]];
                },
                browserCountText: () => '',
                browserItemCardElement: () => ({...element(), addEventListener(type, fn) {this[type]=fn;}}),
            },
        });
        const open = () => controller.openPicker({onSelect: item => selected.push(item),
            isCurrent: () => valid, selectionReason: () => reason, focusTarget: element()});
        open(); reason = 'blocked'; cards.at(-1).click();
        assert.strictEqual(overlay.open, true); assert.strictEqual(selected.length, 0);
        valid = false; cards.at(-1).click();
        assert.strictEqual(overlay.open, false); assert.strictEqual(selected.length, 0);
        valid = true; reason = ''; open(); cards.at(-1).click();
        assert.strictEqual(overlay.open, false);
        assert.deepStrictEqual(JSON.parse(JSON.stringify(selected)), [{id:'minecraft:goat_horn',damage:5}]);
        assert.strictEqual(applied, 0);
        open(); controller.closeBrowser(); assert.strictEqual(selected.length, 1);
    """)
