"""Synthetic Bedrock subchunks and overhead maps, including the read-only API."""

import base64
import os
import struct
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from dataclasses import replace
from unittest.mock import Mock

import pytest

from mcbe_editor import nbt, server_status, terrain
from mcbe_editor.block_icon_renderer import decode_png
from mcbe_editor.block_layer import read_layer
from mcbe_editor.leveldb_writer import LevelDbWriter
from mcbe_editor.services import BedrockEditorService
from mcbe_editor.world import world_fingerprint
from mcbe_editor.world_locks import world_lock_if_free
from tests.test_readonly_format_regressions import _key, _new_file, _table, _world_db
from tests.test_storage import _chunk, _root
from tests.test_storage_workflow import _snapshot, client as client, world as world
from tests.test_villager_map_players import _bytes, _player
from tests.test_villager_workflow import _actor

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


def test_panning_reuses_detail_chunks_including_gaps_and_refreshes_after_a_write(world, monkeypatch):
    water = bytes([9, 1, 4, 0]) + _entry("water")
    grass = bytes([9, 1, 4, 0]) + _entry("grass")
    records = dict(_heights(x, z, 129) for x, z in [(-2, -5), (-1, -4), (0, -5), (1, -4)])
    with closing(LevelDbWriter(str(world / "db"))) as writer:
        writer.put_batch({**records, **{key[:8] + b"/\x04": water for key in records}})

    calls = []
    original = terrain._chunk

    def track(db, x, z):
        calls.append((x, z))
        return original(db, x, z)

    monkeypatch.setattr(terrain, "_chunk", track)

    def view(**changes):
        with closing(terrain.ReadonlyLevelDbAdapter(str(world / "db"))) as reader:
            return terrain.render(reader, {**AREA, **changes})

    first = view()
    assert len(calls) == 6
    calls.clear()
    shifted = view(chunk_x=-1)
    assert calls == [(1, -5), (1, -4)]
    assert view() == first
    assert len(calls) == 2
    monkeypatch.setattr(terrain, "_detail_cache", None)
    assert view(chunk_x=-1) == shifted

    # A previously empty chunk becomes visible, and only the block layer changes in another.
    new_key, heights = _heights(-1, -5, 129)
    with closing(LevelDbWriter(str(world / "db"))) as writer:
        writer.put_batch({new_key: heights, new_key[:8] + b"/\x04": grass, struct.pack("<ii", -1, -4) + b"/\x04": grass})
    calls.clear()
    updated = _pixels(view(chunk_x=-1))
    assert len(calls) == 6
    for row in (0, 16):
        red, green, blue, alpha = updated.rgba[row * 48 * 4 : row * 48 * 4 + 4]
        assert green > max(red, blue) and alpha == 255


def test_detail_cache_is_bounded_and_an_empty_view_does_not_show_old_pixels(world):
    key, heights = _heights(0, 0, 129)
    with closing(LevelDbWriter(str(world / "db"))) as writer:
        writer.put_batch({key: heights, key[:8] + b"/\x04": bytes([9, 1, 4, 0]) + _entry("water")})
    with closing(terrain.ReadonlyLevelDbAdapter(str(world / "db"))) as db:
        area = dict(AREA, chunk_x=0, chunk_z=0, width=16, height=16)
        first = terrain.render(db, area)
        assert first["image"]
        assert terrain.render(db, dict(area, chunk_x=1)) == {"image": None}
        assert len(terrain._detail_cache[1]) == 256
        assert (0, 0) not in terrain._detail_cache[1]
        assert terrain.render(db, area) == first


def test_changed_or_interrupted_detail_read_does_not_publish_its_chunks(world, monkeypatch):
    from mcbe_editor.read_operation import ReadStoppedError

    with closing(terrain.ReadonlyLevelDbAdapter(str(world / "db"))) as db:
        terrain.render(db, AREA)
        saved = terrain._detail_cache
        before = saved[1].copy()
        token = db.content_token()
        tokens = iter([token, ("changed",)])
        with monkeypatch.context() as patch:
            patch.setattr(db, "content_token", lambda: next(tokens))
            with pytest.raises(terrain.WorldChangedWhileReadingError):
                terrain.render(db, dict(AREA, chunk_x=12))

        def cancel():
            raise ReadStoppedError

        monkeypatch.setattr(terrain, "checkpoint", cancel)
        with pytest.raises(ReadStoppedError):
            terrain.render(db, AREA)
        assert terrain._detail_cache is saved and saved[1] == before


def test_detail_images_at_identical_coordinates_stay_separate_between_worlds(world, tmp_path):
    other = tmp_path / "other"
    other.mkdir()
    key, heights = _heights(-2, -5, 129)
    for db, name in [(world / "db", "water"), (other, "lava")]:
        with closing(LevelDbWriter(str(db))) as writer:
            writer.put_batch({key: heights, key[:8] + b"/\x04": bytes([9, 1, 4, 0]) + _entry(name)})
    with closing(terrain.ReadonlyLevelDbAdapter(str(world / "db"))) as first, closing(terrain.ReadonlyLevelDbAdapter(str(other))) as second:
        water = terrain.render(first, AREA)
        lava = terrain.render(second, AREA)
        assert water["image"] and lava["image"] and water != lava
        assert terrain.render(first, AREA) == water


def test_river_crosses_chunks_at_all_scales_and_section_only_change_refreshes_cache(world, tmp_path, monkeypatch):
    monkeypatch.setenv("MCBE_NATIVE_SCAN", "0")
    cache = tmp_path / "cache" / "terrain.bin"
    # One block wide along Z, across a tile boundary at negative coordinates.
    river = bytes([9, 1, 4, 2]) + b"\xff" * 32 + bytes(480) + struct.pack("<i", 2) + _entry("grass") + _entry("water")
    records = dict(_heights(-2, z, 129) for z in (-33, -32))
    sections = [key[:8] + b"/\x04" for key in records]
    with closing(LevelDbWriter(str(world / "db"))) as writer:
        writer.put_batch({**records, **dict.fromkeys(sections, river)})

    def pixels(step):
        area = dict(AREA, chunk_z=-34, width=2, height=4, step=step)
        with closing(terrain.ReadonlyLevelDbAdapter(str(world / "db"))) as reader:
            monkeypatch.setattr(terrain, "_tile_cache", None)
            return _pixels(terrain.render(reader, area, cache_path=cache)).rgba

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


def test_relief_uses_the_same_tiles_at_all_scales_and_refreshes_after_a_write(client, world, monkeypatch, tmp_path):
    import main

    cache = tmp_path / "cache" / "terrain.bin"
    monkeypatch.setattr(main.editor_service, "_terrain_cache_path", cache)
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
    saved = cache.read_bytes()
    assert str(world).encode() not in saved and b"private bytes" not in saved
    if os.name != "nt":
        assert cache.stat().st_mode & 0o077 == 0
    monkeypatch.setattr(terrain, "_tile_cache", None)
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
    assert cache.read_bytes() == saved
    query["world_revision"] = world_fingerprint(str(world))
    assert relief(32).rgba == terrain._tint(143) + bytes(4)
    assert len(scans) == 2
    assert cache.read_bytes() != saved
    (stamp,) = cache.parent.glob("map-*.stamp")
    assert len(stamp.read_bytes()) == 32
    assert set(cache.parent.iterdir()) == {cache, stamp}


@pytest.mark.parametrize("restart", [False, True])
def test_table_replaced_at_same_path_with_same_size_and_timestamp_invalidates_terrain(tmp_path, monkeypatch, restart):
    key = _key(_heights(-2, -5, 120)[0], 1)

    def table(height):
        return _table([[(key, _heights(-2, -5, height)[1])]], 0)

    raw = table(120)
    root = _world_db(tmp_path, manifest=_new_file(1, 3, raw, key, key))
    path = root / "000003.ldb"
    path.write_bytes(raw)
    cache = tmp_path / "terrain.bin"

    def color():
        with closing(terrain.ReadonlyLevelDbAdapter(str(root))) as db:
            return _pixels(terrain.render(db, dict(AREA, width=1, height=1, step=16), cache_path=cache)).rgba

    assert color() == terrain._tint(120)
    replacement = tmp_path / "replacement.ldb"
    replacement.write_bytes(table(153))
    assert replacement.stat().st_size == len(raw)
    stamp = path.stat().st_mtime_ns
    os.utime(replacement, ns=(stamp, stamp))
    replacement.replace(path)
    if restart:
        monkeypatch.setattr(terrain, "_tile_cache", None)
    assert color() == terrain._tint(153)


def test_detail_drops_cached_chunks_when_only_the_world_revision_changes(world, monkeypatch):
    area = dict(AREA, width=1, height=1)
    colors = iter([None, b"\x01\x02\x03\xff" * 256])
    monkeypatch.setattr(terrain, "_chunk", lambda *_: next(colors))
    with closing(terrain.ReadonlyLevelDbAdapter(str(world / "db"))) as db:
        for _ in range(2):
            assert terrain.render(db, area, revision="a")["image"] is None
        assert _pixels(terrain.render(db, area, revision="b")).rgba[:4] == b"\x01\x02\x03\xff"


@pytest.mark.parametrize("change", ["replace", "wal", "level", "storage", "villagers"])
def test_both_maps_reject_old_views_and_refresh_hidden_overwrites(client, tmp_path, monkeypatch, change):
    import main
    from tests.test_leveldb_readonly import _log_record, _write_batch

    cache = tmp_path / "cache" / "terrain.bin"
    monkeypatch.setattr(main.editor_service, "_terrain_cache_path", cache)
    world = tmp_path / "world"
    world.mkdir()
    (world / "level.dat").write_bytes(b"fixture")
    suffix = bytes.fromhex("00000002ff000001")

    def records(x, block):
        actor = nbt.load(_actor(suffix, 42)).tag
        actor["Pos"][0] = nbt.FloatTag(x)
        return sorted(
            [
                _heights(0, 0, 129),
                (struct.pack("<iiBB", 0, 0, 47, 4), bytes([9, 1, 4, 0]) + _entry(block)),
                (_chunk(), _root(x=x)),
                (b"player_map", _bytes(_player(position=(float(x), 64.0, 1.0)))),
                (b"actorprefix" + suffix, _bytes(actor)),
                (b"digp" + struct.pack("<ii", 0, 0), suffix),
            ]
        )

    old, new = records(1, "water"), records(10, "grass")
    if change == "wal":
        path = _world_db(world, wal=_write_batch(1, old)) / "000002.log"
        replacement = _log_record(_write_batch(1, new))
    else:

        def table(entries):
            return _table([[(_key(k, i), v) for i, (k, v) in enumerate(entries, 1)]], 0)

        raw, replacement = table(old), table(new)
        path = _world_db(world, manifest=_new_file(1, 3, raw, _key(old[0][0], 1), _key(old[-1][0], len(old)))) / "000003.ldb"
        path.write_bytes(raw)

    def scan(name, **options):
        response = client.post(f"/api/{name}/scan", json=dict(world_path=str(world), **options))
        assert response.status_code == 200
        return response.get_json()

    def view(data):
        return dict(world_path=str(world), world_revision=data["world_revision"], map_revision=data["map_revision"])

    def image(query, step):
        return client.post(URL, json=dict(query, chunk_x=0, chunk_z=0, width=1, height=1, dimension=0, step=step))

    first = view(scan("storage"))
    assert first == view(scan("villagers"))
    before = [image(first, step).get_json()["image"] for step in (1, 16)]
    assert all(before) and cache.is_file()
    stamp = path.stat().st_mtime_ns
    assert path.stat().st_size == len(replacement)
    target = tmp_path / "other.ldb" if change == "replace" else path
    target.write_bytes(replacement)
    os.utime(target, ns=(stamp, stamp))
    if target != path:
        target.replace(path)
    if change == "level":
        (world / "level.dat").write_bytes(b"changed metadata")
    else:
        assert world_fingerprint(str(world)) == first["world_revision"]
    unchanged = _snapshot(world)
    if change in ("storage", "villagers"):
        scan(change, refresh=True)
    for step in (1, 16):
        rejected = image(first, step)
        assert rejected.status_code == 409 and "image" not in rejected.get_json()
    storage = scan("storage")
    current = view(storage)
    assert current != first
    assert storage["containers"][0]["position"]["x"] == storage["map_players"][0]["position"]["x"] == 10
    for name in ("storage", "villagers"):
        layer = scan(name, map_only=True, refresh=True)
        assert current == view(layer)
        assert layer["points"][0]["position"]["x"] == 10
    players = client.post("/api/villagers/map_players", json=current).get_json()
    assert view(players) == view(scan("villagers")) == current
    assert players["map_players"][0]["position"]["x"] == 10
    # A second reader with cold RAM must reject the old overview on disk too.
    monkeypatch.setattr(terrain, "_tile_cache", None)
    for step, previous in zip((1, 16), before, strict=True):
        data = image(current, step).get_json()
        assert view(data) == current and data["image"] and data["image"] != previous
    assert _snapshot(world) == unchanged


def test_manual_refresh_reaches_other_readers_without_invalidating_other_worlds(world, tmp_path):
    cache = tmp_path / "cache" / "terrain.bin"
    first = BedrockEditorService({}, {}, terrain_cache_path=cache)
    other = BedrockEditorService({}, {}, terrain_cache_path=cache)
    separate = tmp_path / "separate"
    separate.mkdir()
    _world_db(separate)
    before = first.scan_storage(str(world))["map_revision"]
    unaffected = first.scan_storage(str(separate))["map_revision"]
    current = other.scan_storage(str(world), refresh=True)["map_revision"]
    assert before != current == first.scan_storage(str(world))["map_revision"]
    assert unaffected == other.scan_storage(str(separate))["map_revision"]
    assert not cache.exists()


@pytest.mark.parametrize("size", [None, 0, 33])
def test_missing_or_damaged_stamp_never_reactivates_the_previous_map(world, tmp_path, size):
    cache = tmp_path / "cache" / "terrain.bin"
    service = BedrockEditorService({}, {}, terrain_cache_path=cache)
    before = service.scan_storage(str(world))["map_revision"]
    refreshed = service.scan_storage(str(world), refresh=True)["map_revision"]
    (stamp,) = cache.parent.glob("map-*.stamp")
    if size is None:
        stamp.unlink()
    else:
        stamp.write_bytes(b"x" * size)
    fallback = service.scan_storage(str(world))["map_revision"]
    assert fallback not in (before, refreshed)
    assert service.scan_storage(str(world))["map_revision"] == fallback
    other = BedrockEditorService({}, {}, terrain_cache_path=cache)
    assert other.scan_storage(str(world))["map_revision"] == fallback
    recovered = other.scan_storage(str(world), refresh=True)["map_revision"]
    assert recovered != fallback
    assert service.scan_storage(str(world))["map_revision"] == recovered


def test_manual_refresh_still_works_with_an_unwritable_cache(world, tmp_path):
    blocked = tmp_path / "file"
    blocked.write_bytes(b"keep")
    service = BedrockEditorService({}, {}, terrain_cache_path=blocked / "terrain.bin")
    before = service.scan_storage(str(world))["map_revision"]
    current = service.scan_storage(str(world), refresh=True)["map_revision"]
    assert before != current == service.scan_storage(str(world))["map_revision"]
    assert blocked.read_bytes() == b"keep"


def test_readers_share_rescans_again_after_a_temporary_cache_failure(world, tmp_path, monkeypatch):
    cache = tmp_path / "cache" / "terrain.bin"
    first = BedrockEditorService({}, {}, terrain_cache_path=cache)
    other = BedrockEditorService({}, {}, terrain_cache_path=cache)
    before = first.scan_storage(str(world))["map_revision"]

    def unavailable(*args):
        raise PermissionError

    with monkeypatch.context() as patch:
        patch.setattr("mcbe_editor.services.atomic_write_private_text", unavailable)
        local = first.scan_storage(str(world), refresh=True)["map_revision"]
        assert before != local == first.scan_storage(str(world))["map_revision"]

    recovered = first.scan_storage(str(world))["map_revision"]
    assert before != recovered == other.scan_storage(str(world))["map_revision"]
    refreshed = other.scan_storage(str(world), refresh=True)["map_revision"]
    assert recovered != refreshed == first.scan_storage(str(world))["map_revision"]


def test_overview_file_is_bound_to_world_path_and_revision(world, tmp_path, monkeypatch):
    with closing(LevelDbWriter(str(world / "db"))) as writer:
        writer.put_batch(dict([_heights(-2, -5, 123)]))
    cache = tmp_path / "terrain.bin"
    with closing(terrain.ReadonlyLevelDbAdapter(str(world / "db"))) as db:
        result = terrain.render(db, dict(AREA, step=4), cache_path=cache, revision="a")
        token = db.content_token()
        assert terrain._load_tiles(cache, (token, "a"))
        other = (str(tmp_path / "other" / "db"), *token[1:])
        assert terrain._load_tiles(cache, (other, "a")) is None
        assert terrain._load_tiles(cache, (token, "b")) is None
        monkeypatch.setattr(terrain, "_tile_cache", None)
        assert terrain.render(db, dict(AREA, step=4), cache_path=cache, revision="b") == result
        assert terrain._load_tiles(cache, (token, "b"))


def test_disk_hit_rechecks_the_database_before_publishing(world, tmp_path, monkeypatch):
    with closing(LevelDbWriter(str(world / "db"))) as writer:
        writer.put_batch(dict([_heights(-2, -5, 143)]))
    cache = tmp_path / "terrain.bin"
    area = dict(AREA, step=16)
    with closing(terrain.ReadonlyLevelDbAdapter(str(world / "db"))) as db:
        terrain.render(db, area, cache_path=cache)
        saved = cache.read_bytes()
        monkeypatch.setattr(terrain, "_tile_cache", None)
        monkeypatch.setattr(terrain, "_build_tiles", lambda *_: pytest.fail("unexpected scan"))
        tokens = iter([db.content_token(), ("changed",)])
        monkeypatch.setattr(db, "content_token", lambda: next(tokens))
        with pytest.raises(terrain.WorldChangedWhileReadingError):
            terrain.render(db, area, cache_path=cache)
        assert terrain._tile_cache is None and cache.read_bytes() == saved


@pytest.mark.parametrize("failure", ["truncated", "bit_flip", "oversize", "unwritable"])
def test_bad_cache_is_optional_and_repaired_without_changing_the_map(world, tmp_path, monkeypatch, failure):
    monkeypatch.setattr(terrain, "_tile_cache", None)
    with closing(LevelDbWriter(str(world / "db"))) as writer:
        writer.put_batch(dict([_heights(-2, -5, 148)]))
    cache = tmp_path / "cache" / "terrain.bin"
    area = dict(AREA, step=16)
    with closing(terrain.ReadonlyLevelDbAdapter(str(world / "db"))) as db:
        before = terrain.render(db, area, cache_path=cache)
        saved = cache.read_bytes()
        if failure == "oversize":
            with cache.open("wb") as handle:
                handle.truncate(32 * 1024 * 1024)
        elif failure == "bit_flip":
            cache.write_bytes(saved[:-1] + bytes([saved[-1] ^ 1]))
        elif failure == "unwritable":
            cache.unlink()
            cache.mkdir()
        else:
            cache.write_bytes(saved[:-1])
        monkeypatch.setattr(terrain, "_tile_cache", None)
        assert terrain.render(db, area, cache_path=cache) == before
        assert list(cache.parent.iterdir()) == [cache]
        if failure != "unwritable":
            assert cache.read_bytes() == saved


def test_cancelled_publication_leaves_last_complete_file_and_no_temp_files(tmp_path, monkeypatch):
    from mcbe_editor.read_operation import ReadStoppedError

    cache = tmp_path / "terrain.bin"
    cache.write_bytes(b"previous")

    def cancel():
        raise ReadStoppedError

    monkeypatch.setattr(terrain, "checkpoint", cancel)
    with pytest.raises(ReadStoppedError):
        terrain._save_tiles(cache, "new", {(0, 0): bytearray(terrain._SAMPLE.size)})
    assert cache.read_bytes() == b"previous"
    assert list(tmp_path.iterdir()) == [cache]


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
def test_oversized_overview_does_not_rescan_or_block_detail_and_recovers_on_change(world, tmp_path, monkeypatch, limit):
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
    cache = tmp_path / "terrain.bin"
    for step in (4, 16, 4):
        with closing(terrain.ReadonlyLevelDbAdapter(str(world / "db"))) as db:
            assert terrain.render(db, dict(area, step=step), cache_path=cache) == {"image": None, "overview_limited": True}
            assert terrain.render(db, area, cache_path=cache)["image"]
    assert not cache.exists()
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


def test_terrain_pans_skip_unresponsive_server_but_writes_still_probe(client, world, monkeypatch):
    import main

    monkeypatch.setattr(main, "APP_CONFIG", replace(main.APP_CONFIG, server_host="bedrock.invalid", require_server_offline=True, read_only=False))
    probe = Mock(side_effect=TimeoutError)
    monkeypatch.setattr(server_status, "_probe_server", probe)
    query = {**AREA, "world_path": str(world), "world_revision": world_fingerprint(str(world))}
    before = _snapshot(world)
    for step in (1, 4, 16, 32):
        for x in (-2, 0, -2):
            response = client.post(URL, json={**query, "chunk_x": x, "chunk_z": -4, "width": 4, "step": step})
            assert response.status_code == 200
            query["map_revision"] = response.get_json()["map_revision"]
    probe.assert_not_called()
    assert _snapshot(world) == before

    with main.app.test_request_context(method="POST", json={}):
        assert main.require_world_write_allowed() is not None
        probe.assert_called_once()
        with pytest.raises(main.FinalWriteGateBlockedError):
            main.require_final_world_write_allowed("test")
        assert probe.call_count == 2


def test_map_requires_csrf_valid_bounds_and_the_scanned_revision(client, world):
    query = {**AREA, "world_path": str(world), "world_revision": world_fingerprint(str(world))}
    assert client.post(URL, json={**query, "width": 0}).status_code == 400
    conflict = client.post(URL, json={**query, "map_revision": "old"})
    assert conflict.status_code == 409 and conflict.get_json()["map_revision_changed"] is True
    (world / "level.dat").write_bytes(b"changed after scan")
    response = client.post(URL, json=query)
    assert response.status_code == 409 and response.get_json()["code"] == "world_changed_while_reading"
    assert "map_revision_changed" not in response.get_json()
    assert "image" not in response.get_json()
    client.environ_base.pop("HTTP_X_CSRF_TOKEN")
    assert client.post(URL, json=query).status_code == 403


def test_world_lock_covers_render_and_concurrent_changes_discard_image(client, world, monkeypatch):
    def available():
        with world_lock_if_free(str(world)) as acquired:
            return acquired

    def render(db, area, **kwargs):
        assert not worker.submit(available).result(timeout=5)
        (world / "level.dat").write_bytes(b"changed while rendering")
        return {"image": "stale"}

    monkeypatch.setattr(terrain, "render", render)
    with ThreadPoolExecutor(max_workers=1) as worker:
        response = client.post(URL, json={**AREA, "world_path": str(world), "world_revision": world_fingerprint(str(world))})
        assert response.status_code == 409 and "image" not in response.get_json()
        assert worker.submit(available).result(timeout=5)
