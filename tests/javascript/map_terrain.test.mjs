import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync("static/map_terrain.js", "utf8");
const context = { window: {} };
vm.runInNewContext(source, context);
const { viewport } = context.window.MCBEMapTerrain;

test("terrain pixels cover the viewport on a fixed world grid across zoom steps and zero", () => {
    for (const aspect of [.4, 1, 2.45]) {
        for (const span of [4, 239, 256, 257, 2047, 8192, 40000, 20_000_000]) {
            const x = -17.25, z = 775.5;
            const box = viewport({ x, z, span }, aspect);
            assert.ok([1, 4, 16, 32, 64, 128, 256, 65536, 131072].includes(box.step));
            const pixels = n => n * 16 / box.step;
            for (const [origin, count, center, size] of [
                [box.chunk_x, box.width, x, span * aspect], [box.chunk_z, box.height, z, span],
            ]) {
                assert.ok(Number.isInteger(pixels(origin)) && Number.isInteger(pixels(count)));
                assert.ok(pixels(count) <= (box.step === 1 ? 256 : 512));
                assert.ok(origin * 16 <= center - size / 2);
                assert.ok((origin + count) * 16 >= center + size / 2);
            }
        }
    }
    assert.equal(viewport({ x: 0, z: 0, span: 240 }, 1).step, 1);
    assert.equal(viewport({ x: 0, z: 0, span: 257 }, 1).step, 4);
    assert.equal(viewport({ x: 0, z: 0, span: 2049 }, 1).step, 16);
    assert.equal(viewport({ x: 0, z: 0, span: 8193 }, 1).step, 32);
    assert.equal(viewport({ x: 2 ** 35, z: 0, span: 256 }, 1), null);
});

test("panning across chunk boundaries never changes the zoom level", () => {
    for (const [span, step] of [[240, 1], [250, 4], [2032, 4], [2048, 16], [8176, 16], [8192, 32], [16384, 64]]) {
        for (let x = -64; x <= 64; x += .5) {
            const box = viewport({ x, z: 13 - x, span }, 1);
            assert.equal(box.step, step);
            assert.ok(Math.max(box.width, box.height) * 16 <= step * (step === 1 ? 256 : 512));
        }
    }
});

function harness(scheduleRead) {
    const element = () => ({ style: {}, hidden: true, setAttribute() {}, removeAttribute() {} });
    const calls = [], timers = [];
    const legend = element(), button = element();
    const document = { createElement: element, getElementById: id => id === "testMapTerrainLegend" ? legend : button };
    const window = { t: value => value };
    vm.runInNewContext(source, { window, document, AbortController, CustomEvent,
        setTimeout: (fn, delay) => { fn.delay = delay; timers.push(fn); return fn; },
        clearTimeout: fn => { if (timers.includes(fn)) timers.splice(timers.indexOf(fn), 1); } });
    const map = { id: "testMap", clientWidth: 500, clientHeight: 500, prepend(img) { this.img = img; }, append(status) { this.status = status; },
        dispatchEvent(event) { this.event = event.type; this.mapChanged = event.detail.mapChanged; } };
    const terrain = window.MCBEMapTerrain.create(map, (area, { signal }) => new Promise(resolve => calls.push({ area, signal, resolve })), scheduleRead);
    const move = (x, span = 4096, path = "world", revision = "A") => terrain.draw({ x, z: 0, span }, 0, path, revision);
    const finish = async data => {
        calls.at(-1).resolve({ success: true, world_revision: "A", ...data });
        await new Promise(resolve => setImmediate(resolve));
    };
    return { calls, timers, map, terrain, move, finish, legend, button };
}

function layeredMap(id) {
    const window = { t: value => value }, controls = new Map(), scans = [];
    const document = { getElementById(key) {
        if (!controls.has(key)) controls.set(key, {
            getAttribute(name) { return this[name]; }, setAttribute(name, value) { this[name] = value; },
        });
        return controls.get(key);
    } };
    vm.runInNewContext(readFileSync("static/map_layers.js", "utf8"), { window, document, AbortController, CustomEvent });
    const points = loading => layers.points("world", "A", 0, undefined, loading);
    const layers = window.MCBEMapLayers.create({ id }, () => new Promise(resolve => scans.push(resolve)), () => points());
    const toggle = document.getElementById(id + (id === "storageMap" ? "Villagers" : "Storage")).onclick;
    return { ...harness(layers.scheduleRead), scans, toggle, points };
}

test("a villager rescan reserves the map read slot for player positions before the storage layer", async () => {
    const { toggle, scans, points } = layeredMap("villagerMap");
    toggle();
    points(true);
    await new Promise(setImmediate);
    assert.equal(scans.length, 0);
    points(false);
    await new Promise(setImmediate);
    assert.equal(scans.length, 1);
    scans[0]({ success: true, world_revision: "A", points: [] });
});

for (const id of ["storageMap", "villagerMap"]) {
    test(id + " leaves a detail slot free and skips layers toggled off during a terrain read", async () => {
        const { move, timers, finish, calls, toggle, scans } = layeredMap(id);
        move(0);
        timers.shift()();
        await new Promise(setImmediate);
        assert.equal(calls.length, 1);
        toggle(); toggle(); toggle();
        await new Promise(setImmediate);
        assert.equal(scans.length, 0);
        await finish({ success: false });
        assert.equal(scans.length, 1);
        scans[0]({ success: true, world_revision: "A", points: [] });
        await new Promise(setImmediate);
        toggle(); toggle();
        await new Promise(setImmediate);
        assert.equal(scans.length, 1, "the layer stays cached");
    });

    test(id + " waits for the extra layer, then loads only the latest viewport even on layer failure", async () => {
        const { move, timers, scans, calls, finish, map, toggle } = layeredMap(id);
        toggle();
        for (const x of [0, 1000, 2000]) {
            move(x, 64);
            timers.shift()();
        }
        await new Promise(setImmediate);
        assert.equal(scans.length, 1);
        assert.equal(calls.length, 0);
        scans[0]({ success: false });
        await new Promise(setImmediate);
        assert.equal(calls.length, 1);
        const { chunk_x, width } = calls[0].area;
        assert.equal((chunk_x + width / 2) * 16, 2000);
        await finish({ image: "latest" });
        assert.equal(map.img.src, "latest");
    });
}

test("a confirmed map-only conflict allows the other map to catch up without another invalidation", async () => {
    const { timers, terrain, map, finish } = harness();
    terrain.draw({ x: 0, z: 0, span: 64 }, 0, "world", "A", false, "old");
    timers.shift()();
    await finish({ success: false, code: "world_changed_while_reading", map_revision_changed: true });
    assert.equal(map.event, "map-world-changed");
    assert.equal(map.mapChanged, true);
});

test("a new DB snapshot cancels pending terrain and rejects mismatched images at the same world revision", async () => {
    const { timers, calls, terrain, map, finish } = harness();
    const draw = id => terrain.draw({ x: 0, z: 0, span: 64 }, 0, "world", "A", false, id);
    draw("old");
    timers.shift()();
    draw("new");
    assert.ok(calls[0].signal.aborted);
    timers.shift()();
    assert.equal(calls[1].area.map_revision, "new");
    await finish({ image: "current", map_revision: "new" });
    calls[0].resolve({ success: true, world_revision: "A", image: "stale", map_revision: "old" });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(map.img.src, "current");
    assert.equal(map.event, undefined);
    draw("next");
    assert.ok(map.img.hidden);
    timers.shift()();
    await finish({ image: "wrong", map_revision: "new" });
    assert.equal(map.event, "map-world-changed");
    assert.equal(map.mapChanged, true);
    assert.ok(map.img.hidden);
});

test("first terrain read skips the pan delay on open, re-enable and change of snapshot", async () => {
    const { timers, move, finish, terrain, button } = harness();
    move(0);
    assert.equal(timers[0].delay, 0);
    timers.shift()();
    await finish({ image: "overview" });
    move(5000);
    move(6000);
    assert.deepEqual(timers.map(fn => fn.delay), [200]);
    move(6000, 64);
    assert.deepEqual(timers.map(fn => fn.delay), [200]);
    button.onclick();
    assert.equal(timers.length, 0);
    button.onclick();
    assert.equal(timers[0].delay, 0);
    timers.shift()();
    await finish({ image: null });
    move(7000, 64);
    assert.equal(timers[0].delay, 200);
    move(7000, 64, "world", "B");
    assert.deepEqual(timers.map(fn => fn.delay), [0]);
    timers.shift()();
    move(7000, 64, "other", "B");
    assert.deepEqual(timers.map(fn => fn.delay), [0]);
    timers.shift()();
    terrain.clear();
    move(7000, 64, "other", "B");
    assert.deepEqual(timers.map(fn => fn.delay), [0]);
});

test("the color key follows the displayed overview across zoom, empty tiles and disabled terrain", async () => {
    const { timers, move, finish, legend, button } = harness();
    move(0);
    timers.shift()();
    assert.equal(legend.hidden, true);
    await finish({ image: "overview" });
    assert.equal(legend.hidden, false);
    move(0, 3200);
    assert.equal(legend.hidden, false);
    move(0, 64);
    assert.equal(legend.hidden, true);
    timers.shift()();
    await finish({ image: "detail" });
    assert.equal(legend.hidden, true);
    move(0);
    timers.shift()();
    await finish({ image: "overview" });
    assert.equal(legend.hidden, false);
    move(5000);
    timers.shift()();
    await finish({ image: null });
    assert.equal(legend.hidden, true);
    move(0);
    timers.shift()();
    await finish({ image: "overview" });
    button.onclick();
    assert.equal(legend.hidden, true);
});

test("player loads defer terrain and an oversized overview does not block detail", async () => {
    const { timers, terrain, map, move, finish } = harness();
    // Completing a rescan can render once before the player read starts.
    move(0);
    assert.equal(timers.length, 1);
    terrain.draw({ x: 0, z: 0, span: 4096 }, 0, "world", "A", true);
    assert.equal(timers.length, 0);
    move(0);
    assert.equal(timers[0].delay, 0);
    timers.shift()();
    await finish({ image: null, overview_limited: true });
    move(0, 3200);
    assert.match(map.status.textContent, /Übersicht zu groß/);
    assert.equal(timers.length, 0);
    move(0, 64);
    timers.shift()();
    await finish({ image: "blocks" });
    assert.equal(map.img.src, "blocks");
    assert.equal(map.status.hidden, true);
});

test("the margin covers small pans during and after a read, in both directions", async () => {
    for (const span of [64, 640, 4096, 12000, 48000]) {
        const { calls, timers, move, map, finish } = harness();
        move(0, span);
        timers.shift()();
        const area = calls[0].area;
        const visible = viewport({ x: 0, z: 0, span }, 1);
        assert.equal(area.step, visible.step);
        assert.ok(area.chunk_x < visible.chunk_x && area.chunk_z < visible.chunk_z);
        const shift = Math.max(16, span / 16);
        move(shift, span);
        await finish({ image: "padded" });
        assert.equal(map.img.src, "padded", `span ${span}`);
        const left = parseFloat(map.img.style.left);
        move(-shift, span);
        assert.ok(Math.abs(parseFloat(map.img.style.left) - left - 1000 * shift / span) < 1e-6);
        move(0, span);
        assert.equal(timers.length, 0);
        move(span, span);
        assert.equal(timers.length, 1);
        move(0, span);
        assert.equal(timers.length, 0);
        assert.equal(calls.length, 1);
    }
});

test("prefetch stays within the world, image limits and original pixel grid", () => {
    for (const aspect of [.4, 1, 2.45]) {
        for (const span of [4, 239, 240, 257, 2032, 8176, 16352, 40000, 20_000_000]) {
            for (const x of [-31999999, -13.1, 31999999]) {
                const { calls, timers, terrain, map } = harness();
                map.clientWidth = aspect * map.clientHeight;
                const camera = { x, z: -x, span };
                const visible = viewport(camera, aspect);
                terrain.draw(camera, 0, "world", "A");
                timers.shift()();
                const box = calls[0].area;
                assert.equal(box.step, visible.step);
                for (const [axis, size] of [["chunk_x", "width"], ["chunk_z", "height"]]) {
                    assert.ok(box[axis] >= -2_000_000 && box[axis] + box[size] <= 2_000_000);
                    assert.ok(box[axis] <= visible[axis] && box[axis] + box[size] >= visible[axis] + visible[size]);
                    assert.ok(Number.isInteger(box[axis] * 16 / box.step));
                    assert.ok(Number.isInteger(box[size] * 16 / box.step));
                    assert.ok(box[size] * 16 / box.step <= (box.step === 1 ? 256 : 512));
                }
            }
        }
    }
});

test("panning during the initial projection reuses the scan, then paints only the latest viewport", async () => {
    const { calls, timers, map, terrain, move, legend } = harness();
    move(0);
    timers.shift()();
    move(1000);
    move(3000);
    assert.equal(calls[0].signal.aborted, false);
    assert.equal(timers.length, 0);
    calls[0].resolve({ success: true, image: "old", world_revision: "A" });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(map.img.hidden, true);
    assert.equal(timers[0].delay, 200);
    timers.shift()();
    const latest = calls[1].area;
    assert.equal((latest.chunk_x + latest.width / 2) * 16, 3000);
    calls[1].resolve({ success: true, image: "new", world_revision: "A" });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(map.img.src, "new");
    assert.equal(legend.hidden, false);
    terrain.draw({ x: 0, z: 0, span: 4096 }, 1, "world", "A");
    assert.equal(map.img.hidden, true);
    assert.equal(legend.hidden, true);
});

test("detail pans coalesce without consuming cancellation slots and recover from a failed superseded request", async () => {
    const { calls, timers, map, move, finish } = harness();
    move(0, 64);
    timers.shift()();
    for (let i = 1; i <= 70; i++) move(i * 16, 64);
    assert.equal(calls[0].signal.aborted, false);
    assert.equal(timers.length, 0);
    await finish({ success: false });
    timers.shift()();
    assert.equal(calls.length, 2);
    assert.equal(calls[1].area.chunk_x + calls[1].area.width / 2, 70);
    await finish({ image: "latest" });
    assert.equal(map.img.src, "latest");
    move(0, 64);
    timers.shift()();
    move(70 * 16, 64);
    await finish({ image: "obsolete" });
    assert.equal(timers.length, 0);
    assert.equal(map.img.src, "latest");
});

test("switching levels never stretches a relief into a failed surface image", async () => {
    const { timers, move, map, finish } = harness();
    move(0, 20000);
    timers.shift()();
    await finish({ image: "relief" });
    move(0, 4);
    assert.equal(map.img.hidden, true);
    timers.shift()();
    await finish({ success: false });
    assert.equal(map.img.hidden, true);
    assert.equal(map.status.textContent, "Gelände nicht verfügbar.");
});

test("old worlds and old revisions cannot populate the next view", async () => {
    const { calls, timers, move, map, finish, legend } = harness();
    move(0);
    timers.shift()();
    move(0, 4096, "other");
    assert.ok(calls[0].signal.aborted);
    timers.shift()();
    move(0, 4096, "other", "B");
    assert.ok(calls[1].signal.aborted);
    timers.shift()();
    calls[0].resolve({ success: true, world_revision: "A", image: "wrong" });
    await finish({ world_revision: "B", image: "correct" });
    assert.equal(map.img.src, "correct");
    move(5000, 4096, "other", "B");
    timers.shift()();
    move(6000, 4096, "other", "B");
    await finish({ success: false, code: "world_changed_while_reading" });
    assert.equal(map.event, "map-world-changed");
    assert.equal(map.mapChanged, false);
    assert.equal(map.img.hidden, true);
    assert.equal(legend.hidden, true);
    assert.equal(timers.length, 0);
});
