import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const load = (context, name) => vm.runInNewContext(readFileSync(`static/${name}.js`, "utf8"), context, { filename: name });
const plain = value => JSON.parse(JSON.stringify(value));
const context = { window: {}, AbortController, Date, setTimeout, clearTimeout };
load(context, "villager_model");
load(context, "map_geometry");
load(context, "villager_map");
load(context, "villager_controller");
const { fitCamera, zoomCamera, groupsInView, groupCamera } = context.window.MCBEMapGeometry;
const position = (x, z) => ({ position: { x, y: 64, z }, dimension: 0 });
const worldAt = (camera, anchor) => ({ x: camera.x + (anchor.x - .5) * camera.span, z: camera.z + (anchor.z - .5) * camera.span });
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 1e-12 * Math.max(1, Math.abs(expected)), `${actual} differs from ${expected}`);

test("camera fitting provides useful finite views for empty and coincident positions", () => {
    const empty = fitCamera([]);
    assert.ok(Object.values(empty).every(Number.isFinite));
    assert.ok(empty.span >= 4);
    const single = fitCamera([position(-120, 84), position(-120, 84)]);
    assert.equal(single.x, -120);
    assert.equal(single.z, 84);
    assert.ok(single.span >= 4);
});

test("camera fits every point with padding and uses the same scale on both axes", () => {
    const rows = [position(-100, 25), position(300, 75), position(150, -25)];
    const camera = fitCamera(rows);
    assert.equal(camera.x, 100);
    assert.equal(camera.z, 25);
    for (const { position: point } of rows) for (const axis of ["x", "z"]) {
        const screen = .5 + (point[axis] - camera[axis]) / camera.span;
        assert.ok(screen >= .079999 && screen <= .920001);
    }
    const swapped = fitCamera(rows.map(({ position: point }) => position(point.z, point.x)));
    assert.equal(swapped.span, camera.span);
    assert.equal(swapped.x, camera.z);
    assert.equal(swapped.z, camera.x);
});

test("portrait and wide maps fit all residents and zoom around the same world point", () => {
    const rows = [position(-500, -120), position(250, 400)];
    for (const aspect of [0.65, 2.4]) {
        const view = fitCamera(rows, aspect);
        for (const { position: p } of rows) {
            assert.ok(Math.abs((p.x - view.x) / (view.span * aspect)) <= .420001);
            assert.ok(Math.abs((p.z - view.z) / view.span) <= .420001);
        }
        const anchor = { x: .23, z: .8 };
        const zoomed = zoomCamera(view, 2, anchor, undefined, aspect);
        const pointX = camera => camera.x + (anchor.x - .5) * camera.span * aspect;
        close(pointX(view), pointX(zoomed));
        close(worldAt(view, anchor).z, worldAt(zoomed, anchor).z);
    }
});

test("50,000 residents are represented exactly once per viewport and stay reachable after zoom", () => {
    const points = Array.from({ length: 50000 }, (_, i) => position(i % 250 - 155, Math.floor(i / 250) - 70));
    for (const [width, height] of [[288, 400], [1100, 360]]) {
        const aspect = width / height;
        const overview = fitCamera(points, aspect);
        for (const camera of [overview, { x: -72, z: 25, span: 40 }]) {
            const groups = groupsInView(points, camera, width, height);
            const expected = new Set(points.filter(({ position: p }) =>
                Math.abs(p.x - camera.x) <= camera.span * aspect / 2 && Math.abs(p.z - camera.z) <= camera.span / 2));
            const shown = groups.flatMap(group => group.rows);
            assert.equal(shown.length, expected.size);
            assert.deepEqual(new Set(shown), expected);
            assert.ok(groups.length < 500);
            for (const group of groups) {
                if (group.rows.length < 2) continue;
                const next = groupCamera(group, camera, aspect);
                assert.ok(next.span < camera.span && next.span >= 4);
                const inner = groupsInView(group.rows, next, width, height);
                assert.equal(inner.reduce((total, g) => total + g.rows.length, 0), group.rows.length);
            }
        }
    }
});

test("dense and sparse grids choose identical anchors, including ties and clipped groups", () => {
    const points = Array.from({ length: 6000 }, (_, i) =>
        position((i % 100 - 50) * 9, (Math.floor(i / 100) - 30) * 9));
    // The distant outlier forces sparse storage without changing what is visible.
    const sparse = [...points, position(2 ** 35, -(2 ** 35))];
    for (const spacing of [36, 44, 54]) {
        for (const span of [400, 163.25, 4, 400]) {
            const camera = { x: -128.5, z: 57, span };
            const groups = rows => groupsInView(rows, camera, 720, 400, undefined, spacing);
            assert.deepEqual(groups(points), groups(sparse));
        }
    }
});

test("panning never moves a resident between two nearby groups at a fixed scale", () => {
    for (const spacing of [36, 44, 54]) {
        const d = spacing * .7;
        const rows = [position(-d, 0), position(d, 0), position(0, 0), position(-d, 1), position(d, 1)];
        const memberships = (x, z) => groupsInView(rows, { x, z, span: 400 }, 600, 400, undefined, spacing)
            .map(group => group.rows.map(row => rows.indexOf(row)));
        const reference = memberships(0, 0);
        assert.equal(reference.length, 2);
        for (let i = -60; i <= 60; i++) assert.deepEqual(memberships(i + .25, -i), reference);
    }
});

test("clipping an anchor at the map edge cannot regroup a chain across the viewport", () => {
    const points = Array.from({ length: 60 }, (_, i) => position(i * 25, -1000));
    for (const x of [300, 301, 325, 360, 401, 525, 605]) {
        const groups = groupsInView(points, { x, z: -1000, span: 400 }, 600, 400);
        const visible = groups.flatMap(group => group.rows);
        assert.equal(visible.length, new Set(visible).size);
        assert.deepEqual(new Set(visible), new Set(points.filter(p => Math.abs(p.position.x - x) <= 300)));
        const center = groups.find(group => group.rows.includes(points[18]));
        assert.deepEqual([...center.rows], points.slice(18, 20));
    }
});

test("pins left behind by two offscreen anchors do not cover one another", () => {
    const points = [position(-100, -201), position(-54, -201), position(-78, -195), position(-76, -194)];
    const groups = groupsInView(points, { x: 0, z: 0, span: 400 }, 400, 400);
    assert.equal(groups.length, 1);
    assert.deepEqual([...groups[0].rows], points.slice(2));
    assert.ok(groups[0].y >= 18);
});

test("edge counts stay legible without shifting a lone pin or admitting points outside the viewport", () => {
    const stack = [position(-50, 49), position(-49, 50)];
    const [badge, single] = groupsInView([...stack, position(50, -49), position(50.001, -49)], { x: 0, z: 0, span: 100 }, 400, 400);
    assert.deepEqual([...badge.rows], stack);
    assert.ok(badge.x >= 18 && badge.y <= 382);
    assert.equal(single.rows.length, 1);
    assert.equal(single.x, 400);
    assert.equal(single.y, 4);
});

test("stacked residents and unresolved groups at maximum zoom use the list", () => {
    const camera = { x: 0, z: 0, span: 32 };
    const stack = [position(1, -1), position(1, -1)];
    stack[1].position.y += 8;
    assert.equal(groupCamera({ rows: stack }, camera, 1), null);
    const nearby = { rows: [...stack, position(1.01, -1)] };
    const zoomed = groupCamera(nearby, camera, 1);
    assert.equal(zoomed.span, 4);
    assert.equal(groupCamera(nearby, zoomed, 1), null);
});

test("opposite supported coordinate extremes remain finite and fit in view", () => {
    const extent = 2 ** 35;
    const camera = fitCamera([position(-extent, extent), position(extent, -extent)]);
    assert.ok(Object.values(camera).every(Number.isFinite));
    assert.equal(camera.x, 0);
    assert.equal(camera.z, 0);
    assert.ok(camera.span > extent * 2);
    assert.ok(camera.span < 2 ** 39);
});

for (const factor of [2, .25, 1e300, 1e-300]) {
    test(`zoom preserves the world coordinate under the pointer, including clamps (factor ${factor})`, () => {
        const original = { x: -1500, z: 700, span: 400 };
        for (const anchor of [{ x: .5, z: .5 }, { x: 0, z: 1 }, { x: .84, z: .17 }]) {
            const before = worldAt(original, anchor);
            const zoomed = zoomCamera(original, factor, anchor, 6400);
            const after = worldAt(zoomed, anchor);
            close(after.x, before.x); close(after.z, before.z);
            assert.ok(zoomed.span >= 4 && zoomed.span <= 6400);
            assert.ok(Object.values(zoomed).every(Number.isFinite));
        }
        assert.deepEqual(original, { x: -1500, z: 700, span: 400 });
    });
}

test("centered zoom reverses without drift and repeated zoom respects both limits", () => {
    const original = { x: 2 ** 35, z: -(2 ** 35), span: 64 };
    const zoomed = zoomCamera(original, 1.5);
    const restored = zoomCamera(zoomed, 1 / 1.5);
    close(restored.x, original.x); close(restored.z, original.z); close(restored.span, original.span);
    let smallest = original, largest = original;
    for (let i = 0; i < 100; i += 1) {
        smallest = zoomCamera(smallest, 2, undefined, 1024);
        largest = zoomCamera(largest, .5, undefined, 1024);
    }
    assert.equal(smallest.span, 4);
    assert.equal(largest.span, 1024);
});

function controllerHarness() {
    const world = { path: "world-A", selected: "player-A", gate: { allowed: true }, markers: [{ player_key: "player-A", label: "A", ...position(10, 20) }] };
    const response = () => ({ success: true, villagers: [], world_revision: "revision-A" });
    const api = { scan: async () => response(), mapPlayers: async payload => ({ success: true, world_revision: payload.world_revision, map_players: plain(world.markers) }) };
    const renders = [];
    const controls = Object.fromEntries(["villagerMapToggle", "villagerMapPlayers", "villagerMapPlayersRetry"].map(id =>
        [id, { addEventListener(type, handler) { this[type] = handler; } }]));
    const controller = context.window.MCBEVillagerController.createVillagerController({
        doc: {}, api,
        view: {
            element: id => controls[id],
            scheduleMapRead: (_signal, read) => read(),
            render(state) {
                renders.push({ open: state.mapOpen, loading: state.mapPlayersLoading, mode: state.mapPlayerMode });
                return { page: 1 };
            },
            renderDetail() {},
        },
        getWorldPath: () => world.path, getSelectedPlayerKey: () => world.selected, getWriteGate: () => world.gate,
    });
    controller.wire();
    return { world, api, response, controller, renders, toggle: controls.villagerMapToggle,
        mode: controls.villagerMapPlayers, retry: controls.villagerMapPlayersRetry };
}

test("map opening, mode changes and retries each render once before the position response", async () => {
    const h = controllerHarness();
    await h.controller.scan();
    const requests = [];
    h.api.mapPlayers = (_payload, { signal }) => new Promise(resolve => requests.push({ signal, resolve }));
    h.renders.length = 0;
    const expectRender = (mode, loading, open = true) => {
        assert.deepEqual(h.renders.splice(0), [{ mode, loading, open }]);
    };
    h.toggle.click();
    expectRender("selected", true);
    h.mode.value = "all";
    h.mode.change();
    expectRender("all", true);
    assert.equal(requests.length, 1);
    h.mode.value = "none";
    h.mode.change();
    expectRender("none", false);
    assert.equal(requests[0].signal.aborted, true);
    h.mode.value = "selected";
    h.mode.change();
    expectRender("selected", true);
    requests[0].resolve({ success: true, world_revision: "revision-A", map_players: h.world.markers });
    await new Promise(setImmediate);
    assert.deepEqual(h.renders, []);
    requests[1].resolve({ success: false, error: "offline" });
    await new Promise(setImmediate);
    expectRender("selected", false);
    h.retry.click();
    expectRender("selected", true);
    requests[2].resolve({ success: true, world_revision: "revision-A", map_players: h.world.markers });
    await new Promise(setImmediate);
    expectRender("selected", false);
    h.toggle.click();
    expectRender("selected", false, false);
    h.toggle.click();
    expectRender("selected", false);
    assert.equal(requests.length, 3);
});

test("each successful scan replaces map positions and absent marker data never reuses older positions", async () => {
    const h = controllerHarness();
    assert.equal(await h.controller.scan(), true);
    assert.deepEqual(plain(h.controller.getState().mapPlayers), []);
    h.toggle.click();
    await new Promise(setImmediate);
    assert.deepEqual(plain(h.controller.getState().mapPlayers), h.world.markers);
    h.world.markers = [{ player_key: "player-A", label: "A", ...position(100, 200) }];
    assert.equal(await h.controller.scan(), true);
    await new Promise(setImmediate);
    assert.deepEqual(plain(h.controller.getState().mapPlayers), h.world.markers);
    h.api.scan = async () => ({ success: true, villagers: [], world_revision: "revision-B" });
    h.api.mapPlayers = async () => ({ success: true, world_revision: "revision-B" });
    assert.equal(await h.controller.scan(), true);
    await new Promise(setImmediate);
    assert.deepEqual(plain(h.controller.getState().mapPlayers), []);
});

test("world changes clear saved map markers and ignore a late response from the previous world", async () => {
    const h = controllerHarness();
    await h.controller.scan();
    let finish;
    let signal;
    h.api.scan = async (_world, options) => {
        signal = options.signal;
        return new Promise(resolve => { finish = resolve; });
    };
    const pending = h.controller.scan();
    const oldResponse = h.response();
    h.world.path = "world-B";
    h.controller.updateContext();
    assert.equal(signal.aborted, true);
    assert.deepEqual(plain(h.controller.getState().mapPlayers), []);
    finish(oldResponse);
    assert.equal(await pending, false);
    assert.equal(h.controller.getState().worldPath, "world-B");
    assert.deepEqual(plain(h.controller.getState().mapPlayers), []);
});

test("player selection changes only the selected key and retains saved snapshot positions", async () => {
    const h = controllerHarness();
    await h.controller.scan();
    h.toggle.click();
    await new Promise(setImmediate);
    assert.equal(h.controller.getState().selectedPlayerKey, "player-A");
    h.world.selected = "player-B";
    h.controller.updateContext();
    assert.equal(h.controller.getState().selectedPlayerKey, "player-B");
    assert.deepEqual(plain(h.controller.getState().mapPlayers), h.world.markers);
});

for (const timing of ["before", "during", "after"]) {
    test(`a server start ${timing} the map read preserves saved player markers`, async () => {
        const h = controllerHarness();
        await h.controller.scan();
        let finish, signal, requests = 0;
        h.api.mapPlayers = (_payload, options) => {
            requests += 1; signal = options.signal;
            return new Promise(resolve => { finish = resolve; });
        };
        const online = () => {
            h.world.gate = { allowed: false, read_allowed: true, server_status: { status: "online" } };
            h.controller.updateContext();
        };
        if (timing === "before") online();
        h.toggle.click();
        assert.equal(requests, 1);
        if (timing === "during") online();
        assert.equal(signal.aborted, false);
        finish({ success: true, world_revision: "revision-A", map_players: h.world.markers });
        await new Promise(setImmediate);
        if (timing === "after") online();
        assert.ok(h.controller.getState().staleReason);
        assert.deepEqual(plain(h.controller.getState().mapPlayers), h.world.markers);
        h.toggle.click(); h.toggle.click();
        assert.equal(requests, 1);
    });
}

test("changing worlds cancels a pending player read and never leaks its positions", async () => {
    const h = controllerHarness();
    await h.controller.scan();
    let finish, signal;
    h.api.mapPlayers = (_payload, options) => {
        signal = options.signal;
        return new Promise(resolve => { finish = resolve; });
    };
    h.toggle.click();
    h.world.path = "world-B";
    h.controller.updateContext();
    assert.equal(signal.aborted, true);
    finish({ success: true, world_revision: "revision-A", map_players: h.world.markers });
    await new Promise(setImmediate);
    assert.deepEqual(plain(h.controller.getState().mapPlayers), []);
});
