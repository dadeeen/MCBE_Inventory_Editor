"""Synthetic Bedrock subchunks and overhead maps, including the read-only API."""

import base64
import struct
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing

import pytest

from mcbe_editor import nbt, terrain
from mcbe_editor.block_icon_renderer import decode_png
from mcbe_editor.block_layer import read_layer
from mcbe_editor.leveldb_writer import LevelDbWriter
from mcbe_editor.world import world_fingerprint
from mcbe_editor.world_locks import world_lock_if_free
from tests.test_storage_workflow import _snapshot, client as client, world as world

AREA = {"chunk_x": -2, "chunk_z": -5, "width": 3, "height": 2, "dimension": 0}
URL = "/api/map/terrain"


def _entry(name, **states):
    return nbt.CompoundTag({"name": nbt.StringTag("minecraft:" + name), "states": nbt.CompoundTag(states)}).save_to()


def test_v9_padded_words_and_states_at_negative_world_coordinates():
    # Three bits per block, ten blocks per word. Local X=2 Z=12 Y=7 is index 711.
    words = bytearray(410 * 4)
    words[71 * 4] = (1 << 3) | 7  # preceding block has an out-of-range palette index
    chest = _entry("chest", facing_direction=nbt.IntTag(2), persistent_bit=nbt.ByteTag(1), facing=nbt.StringTag("north"))
    raw = bytes([9, 1, 255, 6]) + words + struct.pack("<i", 2) + _entry("air") + chest
    layer = read_layer(raw, -1)
    assert layer is not None
    assert layer.name(-14, -9, -4) == "minecraft:chest"
    assert layer.state(-14, -9, -4) == {"facing_direction": 2, "persistent_bit": 1, "facing": "north"}
    assert layer.name(-14, -8, -4) == "minecraft:air"
    assert layer.name(-14, -10, -4) is layer.state(-14, -10, -4) is None
    assert layer.name(-14, 7, -4) is None
    assert read_layer(raw, 0) is None


def test_v8_singleton_palette_uses_only_first_layer():
    layer = read_layer(bytes([8, 2, 0]) + _entry("oak_stairs") + b"\0" + _entry("water"), 4)
    assert layer is not None
    assert layer.name(15, 79, 15) == "minecraft:oak_stairs"


@pytest.mark.parametrize(
    "raw",
    [
        None,
        b"\x09\x01",
        bytes([9, 1, 0, 1]) + _entry("stone"),  # runtime IDs
        bytes([9, 1, 0, 2]) + bytes(512) + struct.pack("<i", 3) + _entry("stone") * 3,
        bytes([9, 1, 0, 2]) + bytes(512) + struct.pack("<i", 2) + _entry("air"),
        bytes([9, 1, 0, 0]) + struct.pack("<i", 2) + _entry("air") + _entry("stone"),
        bytes([9, 1, 0, 0]) + _entry("stone")[:-1],
        bytes([9, 1, 0, 0]) + nbt.CompoundTag({"name": nbt.IntTag(1)}).save_to(),
    ],
    ids=["missing", "short-header", "runtime-ids", "oversize-palette", "missing-entry", "invalid-singleton-count", "truncated-entry", "wrong-name-type"],
)
def test_unreadable_layer_is_unavailable(raw):
    assert read_layer(raw, 0) is None


def _block(section, x, y, z, name):
    # One occupied block in an otherwise empty one-bit layer, local XZY order.
    packed = bytearray(512)
    packed[32 * x + 2 * z + y // 8] = 1 << (y % 8)
    return bytes([9, 1, section & 255, 2]) + packed + struct.pack("<i", 2) + _entry("air") + _entry(name)


def test_map_png_places_surface_and_thin_blocks_in_a_sparse_rectangle(client, world):
    base = struct.pack("<ii", -2, -4)
    heights = [0] * 256
    heights[10 * 16 + 3] = 1
    heights[6 * 16 + 14] = 64
    heights[3 * 16 + 8] = 64
    heights[11 * 16 + 5] = 384
    heights[12 * 16 + 5] = 385
    with closing(LevelDbWriter(str(world / "db"))) as writer:
        writer.put_batch(
            {
                base + b"+": struct.pack("<256H", *heights),
                base + b"/\xfc": _block(-4, 3, 0, 10, "water"),
                base + b"/\xff": _block(-1, 14, 15, 6, "lava"),
                base + b"/\x00": _block(0, 8, 0, 3, "grass"),
                base + b"/\x13": _block(19, 5, 15, 11, "stone"),
            }
        )
    before = _snapshot(world)
    revision = world_fingerprint(str(world))
    response = client.post(URL, json={**AREA, "world_path": str(world), "world_revision": revision})
    assert response.status_code == 200
    assert _snapshot(world) == before
    body = response.get_json()
    assert body["success"] and body["world_revision"] == revision
    prefix, data = body["image"].split(",", 1)
    assert prefix == "data:image/png;base64"
    image = decode_png(base64.b64decode(data, validate=True))
    assert (image.width, image.height) == (48, 32)
    pixels = {(i % image.width, i // image.width): image.rgba[4 * i : 4 * i + 3] for i, alpha in enumerate(image.rgba[3::4]) if alpha}
    assert pixels.keys() == {(3, 26), (14, 22), (8, 19), (5, 27)}
    for pos, channel in [((3, 26), 2), ((14, 22), 0), ((8, 19), 1)]:
        assert pixels[pos].index(max(pixels[pos])) == channel


def test_missing_or_damaged_chunks_leave_an_empty_map():
    base = struct.pack("<ii", -1, -5)
    db = {
        struct.pack("<ii", -2, -5) + b"+": bytes(511),
        base + b"+": struct.pack("<H", 65) * 256,
        base + b"/\0": b"broken",
    }
    assert terrain.render(db, AREA) == {"image": None}


def _heights(x, z, value):
    return struct.pack("<iiB", x, z, 43), struct.pack("<H", value) * 256


def _pixels(result):
    return decode_png(base64.b64decode(result["image"].split(",")[1]))


def test_river_crosses_chunks_at_all_scales_and_section_only_change_refreshes_cache(world, monkeypatch):
    monkeypatch.setenv("MCBE_NATIVE_SCAN", "0")
    # One block wide along Z, across a tile boundary at negative coordinates.
    river = bytes([9, 1, 4, 2]) + b"\xff" * 32 + bytes(480) + struct.pack("<i", 2) + _entry("grass") + _entry("water")
    records = dict(_heights(-2, z, 129) for z in (-33, -32))
    sections = [key[:8] + b"/\x04" for key in records]
    with closing(LevelDbWriter(str(world / "db"))) as writer:
        writer.put_batch({**records, **dict.fromkeys(sections, river)})

    def pixels(step):
        area = dict(AREA, chunk_z=-34, width=2, height=4, step=step)
        with closing(terrain.ReadonlyLevelDbAdapter(str(world / "db"))) as reader:
            return _pixels(terrain.render(reader, area)).rgba

    assert pixels(4) == bytes(128) + (terrain._WATER + terrain._tint(129) * 3 + bytes(16)) * 8 + bytes(128)
    assert pixels(16) == bytes(8) + (terrain._WATER + bytes(4)) * 2 + bytes(8)
    assert pixels(32) == terrain._WATER * 2
    with closing(LevelDbWriter(str(world / "db"))) as writer:
        writer.put_batch(
            {
                sections[0]: bytes([8, 2, 0]) + _entry("oak_stairs") + b"\0" + _entry("water"),
                sections[1]: _block(4, 1, 1, 1, "water"),
            }
        )
    assert pixels(32) == terrain._BUILDING + terrain._tint(129)
    assert pixels(16) == bytes(8) + terrain._BUILDING + bytes(4) + terrain._tint(129) + bytes(12)
    assert pixels(4)[128:144] == terrain._BUILDING * 4
    assert pixels(4)[256:272] == terrain._tint(129) * 4


def test_distant_surface_uses_known_area_and_preserves_low_dry_ground():
    assert terrain._surface_color(100, 0, 0, 16) == terrain._tint(100) != terrain._WATER
    assert terrain._surface_color(120, 16, 0, 32, 4) == terrain._tint(120)
    assert terrain._surface_color(120, 48, 0, 32, 4) == terrain._WATER
    assert terrain._surface_color(120, 48, 64, 32, 4) == terrain._BUILDING
    assert terrain._surface_color(120, 3, 3, 4) == terrain._WATER
    assert terrain._surface_color(0, 0, 0, 4) == bytes(4)


def test_relief_uses_the_same_tiles_at_all_scales_and_refreshes_after_a_write(client, world, monkeypatch):
    monkeypatch.setenv("MCBE_NATIVE_SCAN", "0")
    key, low = _heights(-1, -1, 127)
    _, high = _heights(-1, -1, 143)
    with closing(LevelDbWriter(str(world / "db"))) as writer:
        writer.put_batch(dict([(key, low), _heights(-2, -2, 143), _heights(0, -2, 65535), (struct.pack("<iiiB", 0, -1, 1, 43), high)]))
    before = _snapshot(world)
    scans = []
    scan = terrain.native_discovery.try_scan

    def tracking(*args, **kwargs):
        scans.append(kwargs)
        return scan(*args, **kwargs)

    monkeypatch.setattr(terrain.native_discovery, "try_scan", tracking)
    query = dict(world_path=str(world), world_revision=world_fingerprint(str(world)), chunk_x=-2, chunk_z=-2, width=4, height=2, dimension=0)

    def relief(step):
        response = client.post(URL, json={**query, "step": step})
        assert response.status_code == 200
        return _pixels(response.get_json())

    medium = relief(16)
    assert (medium.width, medium.height) == (4, 2)
    assert medium.rgba == terrain._tint(143) + bytes(16) + terrain._tint(127) + bytes(8)
    assert relief(32).rgba == terrain._tint(135) + bytes(4)
    closer = relief(4)
    assert (closer.width, closer.height) == (16, 8)
    assert closer.rgba[:64] == terrain._tint(143) * 4 + bytes(48)
    assert closer.rgba[-64:] == bytes(16) + terrain._tint(127) * 4 + bytes(32)
    assert scans == [{"for_terrain": True}]
    assert _snapshot(world) == before
    with closing(LevelDbWriter(str(world / "db"))) as writer:
        writer.put_batch({key: high})
    assert client.post(URL, json={**query, "step": 32}).status_code == 409
    query["world_revision"] = world_fingerprint(str(world))
    assert relief(32).rgba == terrain._tint(143) + bytes(4)
    assert len(scans) == 2


def test_interrupted_overview_does_not_publish_partial_tiles(world, monkeypatch):
    from mcbe_editor.read_operation import ReadStoppedError

    with closing(LevelDbWriter(str(world / "db"))) as writer:
        writer.put_batch(dict([_heights(0, 0, 127), _heights(2, 1, 164)]))
    with closing(terrain.ReadonlyLevelDbAdapter(str(world / "db"))) as reader:
        first = terrain._tile_cache

        def cancel():
            raise ReadStoppedError

        monkeypatch.setattr(terrain, "checkpoint", cancel)
        with pytest.raises(ReadStoppedError):
            terrain.render(reader, {**AREA, "step": 4})
        assert terrain._tile_cache is first


@pytest.mark.parametrize("limit", ["_MAX_TILES", "_MAX_CHUNKS"])
def test_oversized_overview_does_not_rescan_or_block_detail_and_recovers_on_change(world, monkeypatch, limit):
    monkeypatch.setattr(terrain, limit, 1)
    monkeypatch.setattr(terrain, "_tile_cache", None)
    key, high = _heights(0, 0, 129)
    far, value = _heights(-32, 0, 127)
    with closing(LevelDbWriter(str(world / "db"))) as writer:
        writer.put_batch({key: high, far: value, key[:8] + b"/\x04": bytes([9, 1, 4, 0]) + _entry("grass")})
    scans = []

    def fallback(*args, **kwargs):
        scans.append(kwargs)

    monkeypatch.setattr(terrain.native_discovery, "try_scan", fallback)
    area = dict(AREA, chunk_x=0, chunk_z=0, width=1, height=1)
    for step in (4, 16, 4):
        with closing(terrain.ReadonlyLevelDbAdapter(str(world / "db"))) as db:
            assert terrain.render(db, dict(area, step=step)) == {"image": None, "overview_limited": True}
            assert terrain.render(db, area)["image"]
    assert len(scans) == 1
    with closing(LevelDbWriter(str(world / "db"))) as writer:
        writer.put_batch({far: bytes(512)})
    with closing(terrain.ReadonlyLevelDbAdapter(str(world / "db"))) as db:
        assert _pixels(terrain.render(db, dict(area, step=16))).rgba == terrain._tint(129)
    assert len(scans) == 2


def test_unrenderable_chunks_do_not_consume_the_overview_budget(monkeypatch):
    monkeypatch.setattr(terrain, "_MAX_CHUNKS", 1)

    class Database:
        def iter_items(self):
            yield _heights(0, terrain.MAX_CHUNK + 1, 134)
            yield _heights(-terrain.MAX_CHUNK - 1, 0, 127)
            yield _heights(-2, -5, 151)

    assert _pixels(terrain.render(Database(), dict(AREA, width=1, height=1, step=16))).rgba == terrain._tint(151)


def test_counted_singleton_at_section_boundary_and_invalid_neighbor_heights():
    base = struct.pack("<ii", -2, -5)
    key = base + b"+"
    heights = [160] * 256  # Y=95, final block of section 5
    db = {
        key: struct.pack("<256H", *heights),
        base + b"/\x05": bytes([9, 1, 5, 0]) + struct.pack("<i", 1) + _entry("stone"),
    }

    def pixels():
        result = terrain.render(db, {**AREA, "width": 1, "height": 1})
        return decode_png(base64.b64decode(result["image"].split(",")[1])).rgba

    flat = pixels()
    assert flat[3::4] == b"\xff" * 256
    heights[1], heights[16] = 0, 65535
    db[key] = struct.pack("<256H", *heights)
    sparse = pixels()
    assert sparse[3::4].count(0) == 2
    for i in (0, 2, 17, 32):
        assert sparse[4 * i : 4 * i + 4] == flat[4 * i : 4 * i + 4]


def test_paths_stone_bricks_and_bedrock_are_not_mistaken_for_grass_bricks_or_beds():
    assert terrain._color("minecraft:grass_path") != terrain._color("minecraft:grass_block")
    assert terrain._color("minecraft:stone_bricks") == terrain._color("minecraft:stone")
    assert terrain._color("minecraft:stone_bricks") != terrain._color("minecraft:brick_block")
    assert terrain._color("minecraft:bedrock") != terrain._color("minecraft:bed")


@pytest.mark.parametrize(
    "change",
    [
        {"chunk_x": -2_000_001},
        {"chunk_z": 2_000_001},
        {"chunk_x": 1_999_999},
        {"chunk_z": 2_000_000},
        {"width": 17},
        {"height": 0},
        {"width": True},
        {"chunk_x": 1.5},
        {"dimension": 1},
        {"step": True},
        {"step": 0},
        {"step": 8},
        {"step": 48},
        {"step": 262144},
        {"step": 32, "chunk_x": -3},
        {"step": 4, "width": 129},
        {"step": 16, "height": 513},
    ],
)
def test_invalid_map_bounds_rejected_before_chunk_access(change):
    with pytest.raises(ValueError):
        terrain.render(None, {**AREA, **change})


def test_map_requires_csrf_valid_bounds_and_the_scanned_revision(client, world):
    query = {**AREA, "world_path": str(world), "world_revision": world_fingerprint(str(world))}
    assert client.post(URL, json={**query, "width": 0}).status_code == 400
    (world / "level.dat").write_bytes(b"changed after scan")
    response = client.post(URL, json=query)
    assert response.status_code == 409 and response.get_json()["code"] == "world_changed_while_reading"
    assert "image" not in response.get_json()
    client.environ_base.pop("HTTP_X_CSRF_TOKEN")
    assert client.post(URL, json=query).status_code == 403


def test_world_lock_covers_render_and_concurrent_changes_discard_image(client, world, monkeypatch):
    def available():
        with world_lock_if_free(str(world)) as acquired:
            return acquired

    def render(db, area):
        assert not worker.submit(available).result(timeout=5)
        (world / "level.dat").write_bytes(b"changed while rendering")
        return {"image": "stale"}

    monkeypatch.setattr(terrain, "render", render)
    with ThreadPoolExecutor(max_workers=1) as worker:
        response = client.post(URL, json={**AREA, "world_path": str(world), "world_revision": world_fingerprint(str(world))})
        assert response.status_code == 409 and "image" not in response.get_json()
        assert worker.submit(available).result(timeout=5)
