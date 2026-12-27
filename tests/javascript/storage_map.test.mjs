import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const context = { window: {} };
for (const name of ["map_geometry", "storage_map"]) {
    vm.runInNewContext(readFileSync(`static/${name}.js`, "utf8"), context, { filename: name });
}
const { fitCamera, zoomCamera, groupCamera, groupsInView } = context.window.MCBEMapGeometry;
const { markerPosition } = context.window.MCBEStorageMap;
const row = (id, x, z, y = 64) => ({ id, position: { x, y, z } });

test("an invalid or unavailable saved map preference falls back to the current layout", () => {
    const window = { t: value => value, matchMedia: () => ({ matches: true }) };
    vm.runInNewContext(readFileSync("static/map_layers.js", "utf8"), { window });
    const view = window.MCBEMapLayers.viewPreference("test");
    window.localStorage = { getItem: () => "invalid" };
    assert.equal(view.read(), true);
    Object.defineProperty(window, "localStorage", { get() { throw new Error("storage disabled"); } });
    assert.equal(view.read(), true);
    assert.doesNotThrow(() => view.write(false));
    window.matchMedia = () => ({ matches: false });
    assert.equal(view.read(), false);
});

test("large counts and stacked layers fit at the edge even with larger text", () => {
    const { markerSpacing } = context.window.MCBEMapGeometry;
    assert.equal(markerSpacing(50, 1, 16), 36);
    assert.ok(markerSpacing(50000, 1, 16) >= 46);
    assert.ok(markerSpacing(50000, 1, 20) >= 55);
    const spacing = markerSpacing(50000, 3, 20);
    assert.ok(spacing >= 60);
    const rows = [row("a", -99, -99), row("b", -99, -99)];
    const [badge] = groupsInView(rows, { x: 0, z: 0, span: 200 }, 200, 200, markerPosition, spacing);
    assert.ok(badge.x >= spacing / 2 && badge.y >= spacing / 2);
});

test("hiding a distant layer cannot invert the next zoom or jump to the new fit", () => {
    const points = [row("chest", 0, 0), row("outer", 20000, 0)];
    const camera = zoomCamera(fitCamera(points, 2), 1.5);
    const limit = fitCamera(points.slice(0, 1), 2).span * 16;
    assert.ok(limit < camera.span / 2);
    const anchor = { x: .25, z: .1 };
    assert.deepEqual(zoomCamera(camera, .5, anchor, limit, 2), camera);
    assert.equal(zoomCamera(camera, 1.6, anchor, limit, 2).span, camera.span / 1.6);
});

test("storage map keeps coincident heights and nearby points across cell edges selectable", () => {
    const points = [row("chest", -1, 0), row("barrel", -1, 0, 77), row("shulker", 1, 0)];
    const camera = { x: 0, z: 0, span: 36 };
    const [group] = groupsInView(points, camera, 360, 360, markerPosition);
    assert.deepEqual([...group.rows], points);
    const zoomed = groupsInView(points, zoomCamera(camera, 3), 360, 360, markerPosition);
    assert.equal(zoomed.length, 2);
    assert.deepEqual([...zoomed[0].rows], points.slice(0, 2));
    assert.equal(zoomed[1].rows[0], points[2]);
});

test("storage, player and mixed layer counts stay attached to their groups while panning", () => {
    const points = [
        { ...row("player", -35.5, -12.5), kind: "player" },
        { ...row("double", 34, -13), pair: { x: 35, z: -13 } },
        row("barrel", -1, -13), { ...row("resident", 1, -12), extra: true },
    ];
    const memberships = x => groupsInView(points, { x, z: -12, span: 360 }, 600, 360, markerPosition, 54)
        .map(group => group.rows.map(point => point.id));
    const start = memberships(0);
    assert.equal(start.length, 2);
    for (let x = -54; x <= 54; x++) assert.deepEqual(memberships(x), start);
});

test("large layers stay complete at desktop and mobile aspect ratios", () => {
    const points = Array.from({ length: 5000 }, (_, i) => row(i, i % 100 - 500, Math.floor(i / 100) - 25));
    for (const width of [240, 1040]) {
        const height = 330, camera = fitCamera(points, width / height, markerPosition);
        const groups = groupsInView(points, camera, width, height, markerPosition);
        assert.deepEqual(new Set(groups.flatMap(group => group.rows)), new Set(points));
        assert.ok(groups.length <= Math.ceil(width / 36) * Math.ceil(height / 36));
        for (const { x, y } of groups) {
            assert.ok(x > 0 && x < width && y > 0 && y < height);
        }
        assert.equal(groupsInView(points, { ...camera, x: 0 }, width, height, markerPosition).length, 0);
    }
});

test("reusing a marker requires identical members in the same order, not just the same count", () => {
    const { sameMembers } = context.window.MCBEMapGeometry;
    const a = row("chest", 0, 0), b = row("barrel", 0, 0), c = row("new", 0, 0);
    assert.ok(sameMembers([a, b], [a, b]));
    assert.ok(!sameMembers([a, b], [a, c]));
    assert.ok(!sameMembers([a, b], [b, a]));
    assert.ok(!sameMembers([a], [a, b]));
    assert.ok(!sameMembers([a], [{ ...a }]));
});

test("terrain pins center blocks and double chests but keep fractional player positions", () => {
    const camera = { x: 0, z: 0, span: 4 };
    const [chest, pair, player] = groupsInView([
        row("chest", -2, 0), { ...row("pair", -1, -1), pair: { x: 0, z: -1 } },
        { ...row("p", 1.25, 0), kind: "player" },
    ], camera, 400, 400, markerPosition);
    assert.deepEqual([chest.x, chest.y, pair.x, pair.y, player.x, player.y], [50, 250, 200, 150, 325, 200]);
});

test("zoom centers on the real double chest and stops at coincident player and chest pins", () => {
    const player = { ...row("p", -1, 0.5), kind: "player" };
    const chest = { ...row("pair", -2, 0), pair: { x: -1, z: 0 } };
    const nearby = row("other", 2, 0);
    const camera = { x: 0, z: 0, span: 300 };
    const [group] = groupsInView([player, chest, nearby], camera, 400, 400, markerPosition);
    const closer = groupCamera(group, camera, 1, markerPosition);
    assert.ok(closer.span < camera.span);
    assert.equal(closer.x, 0.75);
    const [stack, separate] = groupsInView(group.rows, closer, 400, 400, markerPosition);
    assert.deepEqual([...stack.rows], [player, chest]);
    assert.equal(separate.rows[0], nearby);
    assert.equal(groupCamera(stack, closer, 1, markerPosition), null);
});
