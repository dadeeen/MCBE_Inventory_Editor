"""Exercise the pipe boundary and compare synthetic SSTs to normal discovery."""

import io
import os
import struct
import subprocess
import sys
import threading
import time
from contextlib import closing
from pathlib import Path

import pytest

from mcbe_editor import discovery_scan, leveldb_readonly as db, mount_write, native_discovery as native, nbt, read_operation, terrain
from mcbe_editor.discovery import actor_items
from mcbe_editor.leveldb_writer import LevelDbWriter
from mcbe_editor.player_directory import PlayerDirectory
from mcbe_editor.players import PlayerScanner
from scripts.export_mount_reference import collect
from tests.test_discovery_scan import _world
from tests.test_leveldb_readonly import _length_prefixed
from tests.test_readonly_format_regressions import _key, _new_file, _snapshot, _table, _world_db


@pytest.fixture(autouse=True)
def allow_small_world(monkeypatch):
    monkeypatch.setattr(native, "_MIN_LEVEL_BYTES", 1)
    monkeypatch.setattr(native, "_MIN_TERRAIN_BYTES", 1)
    monkeypatch.setattr(native.os, "process_cpu_count", lambda: 5, raising=False)
    monkeypatch.delenv("MCBE_NATIVE_SCAN", raising=False)


@pytest.fixture
def executable():
    if native._executable() is None:
        pytest.skip("Build with python scripts/build_scan.py to exercise the real Rust process")


@pytest.mark.parametrize("compression", [0, 2, 4])
@pytest.mark.parametrize("hold", [True, False])
def test_real_helper_matches_python_and_keeps_db_untouched(tmp_path, executable, compression, hold, monkeypatch):
    root = _world(tmp_path, compression)
    before = _snapshot(root)
    if not hold:
        # Exercise the handoff of many batches, including split headers,
        # while file handles are managed by the calling reader.
        monkeypatch.setattr(native, "_BATCH_CHUNKS", 2)
    with closing(db.ReadonlyLevelDbAdapter(str(root), hold_tables=hold)) as reader:
        expected = PlayerScanner(reader).list_players()
        full = dict(reader.iter_items())
        total, items = native.try_scan(reader, reader.content_token())
        assert total == len(full)
        assert items == [(k, v) for k, v in full.items() if k not in (b"a", b"hidden", b"z")]
        assert b"player_tie" not in dict(items) and b"player_gone" not in dict(items)
        assert dict(items)[b"player_wal"] == b"changed"

        def unexpected(*args):
            pytest.fail("unexpected Python rescan")
            yield

        monkeypatch.setattr("mcbe_editor.discovery.player_scan_items", unexpected)
        directory = PlayerDirectory()
        assert native.helper_status() == "available"
        with read_operation.collect_player_scan() as first:
            assert directory.list_players(reader) == expected
        with read_operation.collect_player_scan() as repeat:
            assert directory.list_players(reader) == expected
        assert first == {"player_scan": "rust"}
        assert repeat == {"player_scan": "cache"}
        assert directory.discovery._subset.total == total
        assert directory.discovery._subset.items == ((b"actorprefixabcdefgh", b"actor"), (b"digpbad", b"bad"))
        assert dict(reader.iter_items()) == full
    assert _snapshot(root) == before


def test_hidden_overlay_player_and_primary_deletion(tmp_path, executable):
    upper = [(_key(b"a", 1), b"\x0aInventory"), (_key(b"player_hidden", 1), b"old")]
    lower = [(_key(b"a", 2), b"terrain"), (_key(b"player_hidden", 2, 0), b"")]
    a, b = _table([upper], 0), _table([lower], 4)
    manifest = _new_file(0, 3, a, upper[0][0], upper[-1][0]) + _new_file(1, 4, b, lower[0][0], lower[-1][0])
    root = _world_db(tmp_path, manifest=manifest)
    (root / "000003.ldb").write_bytes(a)
    (root / "000004.ldb").write_bytes(b)
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        assert native.try_scan(reader, reader.content_token()) == (1, list(reader.iter_items()))


@pytest.mark.parametrize("compression", [0, 2, 4])
def test_storage_projection_merges_versions_wal_and_unrelated_keys(tmp_path, executable, compression, monkeypatch):
    a, b, c, d, e = (struct.pack("<iiB", x, -7, 0x31) for x in range(5))
    nether = struct.pack("<iiiB", -8, 3, 1, 0x31)
    monkeypatch.setattr(discovery_scan, "_GROUP_BLOCKS", 1)
    blocks = [
        [(_key(a, 2), b"opaque"), (_key(b, 5, 0), b"")],
        [(_key(b, 1), b"hidden"), (_key(c, 4), b"older"), (_key(d, 1), b"gone")],
        [(_key(b"actorprefixabcdefgh", 6), b"actor"), (_key(b"player_hidden", 7, 0), b""), (_key(nether, 1), b"")],
    ]
    top = [(_key(a, 1, 0), b""), (_key(b"player_hidden", 1), b"player"), (_key(b"terrain", 2), b"\x0aInventory")]
    primary, overlay = _table(blocks, compression), _table([top], 0)
    manifest = _new_file(1, 3, primary, blocks[0][0][0], blocks[-1][-1][0]) + _new_file(0, 4, overlay, top[0][0], top[-1][0])
    wal = struct.pack("<QI", 8, 4) + b"\x00" + _length_prefixed(d)
    for key in (c, e, b"player_wal"):
        wal += b"\x01" + _length_prefixed(key) + _length_prefixed(b"new")
    root = _world_db(tmp_path, manifest=manifest, wal=wal)
    (root / "000003.ldb").write_bytes(primary)
    (root / "000004.ldb").write_bytes(overlay)
    before = _snapshot(root)
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader, read_operation.collect_player_scan() as report:
        rows = list(reader.iter_items())
        expected = [(a, b"opaque"), (c, b"new"), (e, b"new"), (nether, b"")]
        assert [row for row in rows if native.is_block_entity_key(row[0])] == expected
        assert native.try_scan(reader, reader.content_token(), for_storage=True) == (len(rows), expected)
        assert not report
    assert _snapshot(root) == before


def test_terrain_means_ignore_unreadable_columns_and_preserve_z_major_order():
    heights = [0] * 256
    heights[0], heights[1], heights[4], heights[64], heights[255] = 1, 2, 385, 384, 13
    raw = struct.pack("<256H", *heights)
    assert native.terrain_sample(raw + b"biomes") == bytes([100, 2, 0, 0, 0, 255] + [0] * 10 + [13]) + bytes(34)
    assert native.terrain_sample(raw[:-1]) == bytes(native.TERRAIN_SAMPLE_SIZE)
    assert native.terrain_sample(struct.pack("<H", 384) * 256) == bytes([255] * 17) + bytes(34)


def test_compact_terrain_has_its_own_threshold_and_skips_a_busy_scanner(tmp_path, executable, monkeypatch):
    root = _world(tmp_path)
    size = sum((root / f"{n:06d}.ldb").stat().st_size for n in (3, 4))
    monkeypatch.setattr(native, "_MIN_LEVEL_BYTES", size + 1)
    monkeypatch.setattr(native, "_MIN_TERRAIN_BYTES", size)
    slot = threading.Lock()
    monkeypatch.setattr(discovery_scan, "_slot", slot)
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        token = reader.content_token()
        assert native.try_scan(reader, token, for_storage=True) is None
        assert native.try_scan(reader, token, for_terrain=True) == (len(list(reader.iter_items())), [])
        with slot:
            monkeypatch.setattr(native, "checkpoint", lambda: pytest.fail("compact level must not wait"))
            assert native.try_scan(reader, token, for_terrain=True) is None
        monkeypatch.setattr(native, "_MIN_TERRAIN_BYTES", size + 1)
        assert native.try_scan(reader, token, for_terrain=True) is None


def test_large_terrain_retries_when_another_scan_finishes(tmp_path, executable, monkeypatch):
    root = _world(tmp_path)
    slot = threading.Lock()
    monkeypatch.setattr(discovery_scan, "_slot", slot)
    slot.acquire()
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        token = reader.content_token()
        assert native.try_scan(reader, token, for_storage=True) is None

        def finish_other_scan():
            monkeypatch.setattr(native, "checkpoint", read_operation.checkpoint)
            slot.release()

        monkeypatch.setattr(native, "checkpoint", finish_other_scan)
        assert native.try_scan(reader, token, for_terrain=True) == (len(list(reader.iter_items())), [])
        assert not slot.locked()


def test_terrain_wait_is_bounded_and_cancellable(monkeypatch):
    waits = []

    class Busy:
        def acquire(self, blocking=True, timeout=None):
            if blocking:
                waits.append(timeout)
            return False

    monkeypatch.setattr(discovery_scan, "_slot", Busy())
    assert not native._acquire_slot(wait=True)
    assert 0 < sum(waits) <= 1.01
    waits.clear()

    def cancel():
        raise read_operation.ReadStoppedError

    monkeypatch.setattr(native, "checkpoint", cancel)
    with pytest.raises(read_operation.ReadStoppedError):
        native._acquire_slot(wait=True)
    assert not waits


@pytest.mark.parametrize("compression", [0, 2, 4])
def test_terrain_matches_python_across_split_versions_overlay_and_wal(tmp_path, executable, compression, monkeypatch):
    a, b, c, d, e, f, g, h = (struct.pack("<iiB", x, -7, 0x2B) for x in range(8))
    nether = struct.pack("<iiiB", -8, 3, 1, 0x2B)
    raw = struct.pack("<256H", *(i * 13 % 410 for i in range(256))) + b"biomes"
    old = struct.pack("<H", 70) * 256
    monkeypatch.setattr(discovery_scan, "_GROUP_BLOCKS", 1)
    blocks = [
        [(_key(a, 2), raw), (_key(b, 5, 0), b"")],
        [(_key(b, 1), old), (_key(c, 4), old), (_key(d, 1), old)],
        [(_key(e, 3), old), (_key(f, 2), b"x" * 17), (_key(g, 1), raw)],
        [(_key(b"player_hidden", 7, 0), b""), (_key(nether, 1), raw)],
    ]
    top = [(_key(a, 1), old), (_key(e, 4), raw), (_key(b"player_hidden", 1), b"player")]
    primary, overlay = _table(blocks, compression), _table([top], 0)
    manifest = _new_file(1, 3, primary, blocks[0][0][0], blocks[-1][-1][0]) + _new_file(0, 4, overlay, top[0][0], top[-1][0])
    wal = struct.pack("<QI", 8, 3) + b"\x00" + _length_prefixed(d)
    for key, value in ((c, raw), (h, b"x" * 17)):
        wal += b"\x01" + _length_prefixed(key) + _length_prefixed(value)
    root = _world_db(tmp_path, manifest=manifest, wal=wal)
    (root / "000003.ldb").write_bytes(primary)
    (root / "000004.ldb").write_bytes(overlay)
    before = _snapshot(root)
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader, read_operation.collect_player_scan() as report:
        rows = list(reader.iter_items())
        expected = [(k, native.terrain_sample(v)) for k, v in rows if native.is_terrain_key(k)]
        assert [k for k, v in expected if v[0]] == [a, c, e, g]
        assert native.try_scan(reader, reader.content_token(), for_terrain=True) == (len(rows), expected)
        assert not report
    assert _snapshot(root) == before


def _palette_entry(name):
    return nbt.CompoundTag({"name": nbt.StringTag("minecraft:" + name), "states": nbt.CompoundTag({})}).save_to()


@pytest.mark.parametrize("group_size", [1, 2, 64])
def test_surface_across_workers_newer_sections_and_deletes(tmp_path, executable, monkeypatch, group_size):
    monkeypatch.setattr(discovery_scan, "_GROUP_BLOCKS", group_size)
    a, b, c, d, e, f = (struct.pack("<ii", x, -7) for x in range(6))
    high, low = (struct.pack("<H", h) * 256 for h in (128, 127))
    water = bytes([8, 1, 0]) + _palette_entry("water")
    roof = bytes([9, 2, 4, 0]) + _palette_entry("oak_stairs") + b"\0" + _palette_entry("water")
    blocks = [
        [(_key(a + b"+", 4), high)],
        [(_key(a + b"+", 1), low), (_key(a + b"/\x03", 2), water)],
        [(_key(a + b"/\x04", 5), roof)],
        [(_key(a + b"/\x04", 1), water), (_key(b + b"+", 1), high), (_key(b + b"/\x04", 4, 0), b"")],
        [(_key(b + b"/\x04", 1), water), (_key(c + b"+", 2), high), (_key(c + b"/\x04", 2), water)],
        [(_key(d + b"+", 1), high), (_key(d + b"/\x04", 1), water)],
        [(_key(e + b"+", 1), low), (_key(e + b"/\x04", 1), water), (_key(f + b"+", 1), high)],
    ]
    top = [(_key(c + b"/\x04", 1), water), (_key(f + b"/\x04", 4), roof)]
    primary, overlay = _table(blocks, 4), _table([top], 0)
    manifest = _new_file(1, 3, primary, blocks[0][0][0], blocks[-1][-1][0]) + _new_file(0, 4, overlay, top[0][0], top[-1][0])
    wal = struct.pack("<QI", 8, 3) + b"\x01" + _length_prefixed(c + b"/\x04") + _length_prefixed(roof)
    wal += b"\x00" + _length_prefixed(d + b"/\x04") + b"\x01" + _length_prefixed(e + b"+") + _length_prefixed(high)
    root = _world_db(tmp_path, manifest=manifest, wal=wal)
    (root / "000003.ldb").write_bytes(primary)
    (root / "000004.ldb").write_bytes(overlay)
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        expected = list(terrain._python_samples(reader))
        assert [(s[17], s[34]) for _, s in expected] == [(0, 255), (0, 0), (0, 255), (0, 0), (255, 0), (0, 255)]
        assert native.try_scan(reader, reader.content_token(), for_terrain=True) == (len(list(reader.iter_items())), expected)


def test_surface_palettes_match_at_height_edges_and_padded_xzy_words(tmp_path, executable):
    water = _palette_entry("flowing_water")
    blocks = []

    def add(height, sections):
        prefix = struct.pack("<ii", len(blocks), -1)
        rows = [(_key(prefix + b"+", 1), struct.pack("<H", height) * 256)]
        rows.extend((_key(prefix + b"/" + bytes([y]), 1), data) for y, data in sorted(sections.items()))
        blocks.append(rows)

    add(64, {0: bytes([9, 1, 0, 0]) + _palette_entry("stone"), 255: bytes([9, 1, 255, 0]) + water})
    add(64, {0: bytes([9, 1, 0, 0]) + _palette_entry("air"), 255: bytes([9, 1, 255, 0]) + water})
    add(384, {19: bytes([9, 1, 19, 0]) + struct.pack("<i", 1) + _palette_entry("brick_block")})
    add(1, {252: bytes([9, 1, 252, 0]) + water[:-1]})
    add(1, {252: bytes([9, 1, 252, 1]) + water})
    add(1, {252: bytes([9, 1, 2, 0]) + water})
    for bits in (1, 2, 3, 4, 5, 6, 8, 16):
        n = 32 // bits
        words = [0] * ((4096 + n - 1) // n)
        for x, z in [(2, 12), (15, 15), (0, 4)]:
            i, slot = divmod(x * 256 + z * 16 + 7, n)
            words[i] |= 1 << (bits * slot)
        data = bytes([9, 1, 255, bits * 2]) + struct.pack(f"<{len(words)}Ii", *words, 2)
        add(55, {255: data + _palette_entry("stone") + water})
    primary = _table(blocks, 2)
    root = _world_db(tmp_path, manifest=_new_file(1, 3, primary, blocks[0][0][0], blocks[-1][-1][0]))
    (root / "000003.ldb").write_bytes(primary)
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        expected = list(terrain._python_samples(reader))
        assert [(s[17], s[34]) for _, s in expected[:6]] == [(0, 0), (255, 0), (0, 255), (0, 0), (0, 0), (0, 0)]
        for _, sample in expected[6:]:
            assert sample[17:34] == bytes([3] + [int(i in (4, 12, 15)) for i in range(16)])
        assert native.try_scan(reader, reader.content_token(), for_terrain=True) == (len(list(reader.iter_items())), expected)


@pytest.mark.parametrize("value", [b"", bytes(17), bytes(50), bytes(52), bytes(512)])
def test_terrain_rejects_malformed_samples_including_older_overlay_versions(value):
    key = b"abcdefgh+"
    payload = native._ROW.pack(len(key), len(value), 1) + key + value
    packet = native._HEADER.pack(native._TERRAIN_MAGIC, 1, 1, 1, len(payload)) + payload
    for overlay in ({}, {key: (1, 1, bytes(512), False)}):
        with pytest.raises(native._UnavailableError):
            native._receive(io.BytesIO(packet), 1, overlay, native._TERRAIN_MAGIC)


@pytest.mark.parametrize("terrain", [False, True])
def test_map_scans_reject_directory_only_helper_even_with_no_rows(tmp_path, monkeypatch, terrain):
    root = _world(tmp_path)

    def old_helper(_exe, send, receive):
        chunks = []
        count = send(chunks.append)
        assert chunks[0][:8] == (native._TERRAIN_MAGIC if terrain else native._STORAGE_MAGIC) != native._MAGIC
        return receive(io.BytesIO(native._HEADER.pack(native._MAGIC, count, 10, 0, 0)), count)

    monkeypatch.setattr(native, "_executable", lambda: Path("old-helper"))
    monkeypatch.setattr(native, "_exchange", old_helper)
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader, read_operation.collect_player_scan() as report:
        assert native.try_scan(reader, reader.content_token(), for_storage=not terrain, for_terrain=terrain) is None
        assert not report
    assert not discovery_scan._slot.locked()


def test_standalone_mount_reads_share_the_native_actor_filter(tmp_path, executable, monkeypatch):
    horse = nbt.CompoundTag({"identifier": nbt.StringTag("minecraft:horse")}).save_to()
    donkey = nbt.CompoundTag({"identifier": nbt.StringTag("minecraft:donkey")}).save_to()
    deleted, kept = b"actorprefixabcdefgh", b"actorprefixijklmnop"
    records = [(_key(deleted, 2, 0), b""), (_key(deleted, 1), horse), (_key(kept, 3), donkey), (_key(b"player_a", 1), horse)]
    data = _table([records], 4)
    root = _world_db(tmp_path, manifest=_new_file(1, 3, data, records[0][0], records[-1][0]))
    (root / "000003.ldb").write_bytes(data)
    before = _snapshot(root)
    monkeypatch.setenv("MCBE_NATIVE_SCAN", "0")
    expected = collect(tmp_path)
    assert set(expected) == {"minecraft:donkey"}
    monkeypatch.delenv("MCBE_NATIVE_SCAN")
    monkeypatch.setattr(db.ReadonlyLevelDbAdapter, "iter_items", lambda self: pytest.fail("unexpected full scan"))
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader, read_operation.collect_player_scan() as report:
        assert list(actor_items(reader)) == [(kept, donkey)]
        assert mount_write.find_equine_template_value(reader) == donkey
        assert collect(tmp_path) == expected
        assert report == {}
    assert _snapshot(root) == before


def test_mount_planning_never_uses_native_candidates(tmp_path, monkeypatch):
    root = _world(tmp_path)
    monkeypatch.setattr(native, "try_scan", lambda *args, **kwargs: pytest.fail("native scan in mount planning"))
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        record = mount_write.build_horse_mount_record(reader, {"x": 1.0, "y": 64.0, "z": 1.0}, create_mode="auto")
        assert record.create_mode == "synthetic_full"


def test_standalone_actor_scan_respects_reader_lifetime(tmp_path, executable):
    root = _world(tmp_path)
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        rows = actor_items(reader)
        assert next(rows)[0] == b"actorprefixabcdefgh"
    with pytest.raises(RuntimeError, match="geschlossen"):
        list(rows)
    with pytest.raises(RuntimeError, match="geschlossen"):
        list(actor_items(reader))


@pytest.mark.parametrize("change", ["close", "modify"])
def test_standalone_python_actor_scan_checks_buffered_rows_and_open_tables(tmp_path, monkeypatch, change):
    monkeypatch.setenv("MCBE_NATIVE_SCAN", "0")
    first, second = _key(b"actorprefixabcdefgh", 1), _key(b"actorprefixijklmnop", 2)
    data = _table([[(first, b"horse"), (second, b"donkey")]], 0)
    root = _world_db(tmp_path, manifest=_new_file(1, 3, data, first, second))
    table = root / "000003.ldb"
    table.write_bytes(data)
    with closing(db.ReadonlyLevelDbAdapter(str(root), hold_tables=True)) as reader:
        rows = actor_items(reader)
        assert next(rows) == (b"actorprefixabcdefgh", b"horse")
        if change == "close":
            reader.close()
            with pytest.raises(RuntimeError, match="geschlossen"):
                next(rows)
        else:
            before = table.stat()
            os.utime(table, ns=(before.st_atime_ns, before.st_mtime_ns + 5_000_000_000))
            with pytest.raises(db.WorldChangedWhileReadingError):
                list(rows)


def test_standalone_actor_scan_rejects_table_change_before_first_row(tmp_path, monkeypatch):
    root = _world(tmp_path)

    def changed(reader, token, *, for_players):
        assert not for_players
        rows = list(reader.iter_items())
        table = root / "000004.ldb"
        before = table.stat()
        os.utime(table, ns=(before.st_atime_ns, before.st_mtime_ns + 5_000_000_000))
        return len(rows), rows

    monkeypatch.setattr(native, "try_scan", changed)
    with closing(db.ReadonlyLevelDbAdapter(str(root), hold_tables=True)) as reader, pytest.raises(db.WorldChangedWhileReadingError):
        next(actor_items(reader))


def test_largest_level_keeps_merge_rank_on_both_sides(tmp_path, executable, monkeypatch):
    a, b, c, d, e = (b"player_" + bytes([i]) for i in b"abcde")
    levels = {
        1: [(_key(a, 2, 0), b""), (_key(b, 2), b"earlier")],
        2: [(_key(a, 2), b"hidden"), (_key(b, 2, 0), b""), (_key(c, 3), b"primary" * 50), (_key(d, 1, 0), b""), (_key(e, 3), b"old")],
        3: [(_key(c, 3, 0), b""), (_key(d, 1), b"hidden"), (_key(e, 4), b"new")],
    }
    files = {level: _table([entries], 0) for level, entries in levels.items()}
    manifest = b"".join(_new_file(level, level + 2, files[level], entries[0][0], entries[-1][0]) for level, entries in levels.items())
    root = _world_db(tmp_path, manifest=manifest)
    for level, data in files.items():
        (root / f"{level + 2:06d}.ldb").write_bytes(data)
    monkeypatch.setattr(native, "_MIN_LEVEL_BYTES", len(files[2]))
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        expected = list(reader.iter_items())
        assert expected == [(b, b"earlier"), (c, b"primary" * 50), (e, b"new")]
        assert native.try_scan(reader, reader.content_token()) == (3, expected)


@pytest.mark.parametrize("compression", [0, 2, 4])
def test_split_version_chains_keep_first_visible_value_across_jobs(tmp_path, executable, monkeypatch, compression):
    monkeypatch.setattr(discovery_scan, "_GROUP_BLOCKS", 1)
    blocks = [
        [(_key(b"a", 6), b"terrain")],
        [(_key(b"a", 5), b"\x0aInventory"), (_key(b"actorprefixa", 9, 0), b"")],
        [(_key(b"actorprefixa", 8), b"old")],
        [(_key(b"actorprefixa", 7), b"older"), (_key(b"player_b", 8), b"new")],
        [(_key(b"player_b", 6, 0), b""), (_key(b"player_c", 7), b"primary")],
        [(_key(b"player_c", 3), b"hidden"), (_key(b"player_d", 1), b"last")],
    ]
    primary = _table(blocks, compression)
    overlay_key = _key(b"player_c", 4)
    overlay = _table([[(overlay_key, b"overlay")]], 0)
    manifest = _new_file(1, 3, primary, blocks[0][0][0], blocks[-1][-1][0]) + _new_file(0, 4, overlay, overlay_key, overlay_key)
    root = _world_db(tmp_path, manifest=manifest)
    (root / "000003.ldb").write_bytes(primary)
    (root / "000004.ldb").write_bytes(overlay)
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        full = list(reader.iter_items())
        assert len(full) == 4 and full[0] == (b"a", b"terrain")
        assert native.try_scan(reader, reader.content_token()) == (len(full), full[1:])


@pytest.mark.parametrize("padding", [b"", bytes(512)], ids=["primary", "overlay"])
def test_inconsistent_ranges_fall_back_to_stream_order(tmp_path, executable, padding):
    # The manifest claims disjoint ranges but the deleted key actually
    # reappears out of order across a file boundary in the same stream.
    manifest = b""
    files = {}
    for level, number, actual, claimed in [
        (1, 3, _key(b"player_hidden", 3, 0), _key(b"a", 3)),
        (1, 4, _key(b"player_hidden", 4), _key(b"b", 4)),
        (2, 5, _key(b"z", 1), _key(b"z", 1)),
    ]:
        files[number] = _table([[(actual, padding if level == 2 else b"")]], 0)
        manifest += _new_file(level, number, files[number], claimed, claimed)
    root = _world_db(tmp_path, manifest=manifest)
    for number, data in files.items():
        (root / f"{number:06d}.ldb").write_bytes(data)
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        assert native.try_scan(reader, reader.content_token()) is None
        assert list(reader.iter_items()) == [(b"z", padding)]


def test_executable_must_have_matching_local_digest(tmp_path, monkeypatch):
    monkeypatch.setattr(native, "_ROOT", tmp_path)
    path = tmp_path / "native" / "scan" / "bin" / ("mcbe-scan.exe" if os.name == "nt" else "mcbe-scan")
    path.parent.mkdir(parents=True)
    path.write_bytes(b"synthetic")
    assert native._executable() is None
    path.with_suffix(".sha256").write_text("0" * 64, encoding="ascii")
    assert native._executable() is None
    assert native.helper_status() == "unavailable"


@pytest.mark.parametrize("reason", ["disabled", "missing", "launch", "limits", "cpu", "busy", "writer", "ambiguous"])
def test_python_fallback(tmp_path, monkeypatch, reason):
    root = _world(tmp_path)
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        expected = PlayerScanner(reader).list_players()
        if reason == "disabled":
            monkeypatch.setenv("MCBE_NATIVE_SCAN", "0")
            assert native.helper_status() == "disabled"
        elif reason == "missing":
            monkeypatch.setattr(native, "_ROOT", tmp_path)
        elif reason == "launch":
            monkeypatch.setattr(native, "_executable", lambda: tmp_path / "absent")
        elif reason == "limits":
            monkeypatch.setattr(native, "_MAX_OVERLAY_BYTES", 1)
        elif reason == "cpu":
            monkeypatch.setattr(native.os, "process_cpu_count", lambda: 1)
        elif reason == "busy":
            monkeypatch.setattr(discovery_scan, "_slot", threading.Lock())
            discovery_scan._slot.acquire()
        elif reason == "writer":
            assert native.try_scan(object.__new__(LevelDbWriter), reader.content_token()) is None
            return
        elif reason == "ambiguous":
            reader._files[3] = dict(reader._files[2])
        assert native.try_scan(reader, reader.content_token()) is None
        with read_operation.collect_player_scan() as report:
            assert PlayerDirectory().list_players(reader) == expected
        assert report["player_scan"] == ("python_fallback" if reason == "launch" else "python")


@pytest.mark.parametrize("failure", ["cancel", "io", "crc"])
def test_reader_errors_survive_child_cleanup(tmp_path, monkeypatch, executable, failure):
    root = _world(tmp_path)
    groups = discovery_scan._groups
    error = {"cancel": read_operation.ReadStoppedError, "io": OSError, "crc": db.CorruptDatabaseError}[failure]

    def broken(table):
        yield next(groups(table))
        raise error("original")

    monkeypatch.setattr(discovery_scan, "_groups", broken)
    directory = PlayerDirectory()
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader, pytest.raises(error, match="original"):
        directory.list_players(reader)
    assert not directory._entries and directory.discovery._subset is None
    assert not discovery_scan._slot.locked()


@pytest.mark.parametrize("failure", ["crc", "key", "oversize", "duplicate"])
def test_actual_corruption_or_unsupported_layout(tmp_path, executable, failure, monkeypatch):
    user = b"player_x"
    first = _key(user, 4, 7 if failure == "key" else 1)
    second = _key(user, 4 if failure == "duplicate" else 1)
    data = _table([[(first, b"x" * (1024 * 1024 if failure == "oversize" else 1))], [(second, b"old")]], 4)
    if failure == "crc":
        data = bytes([data[0] ^ 1]) + data[1:]
    root = _world_db(tmp_path, manifest=_new_file(1, 3, data, _key(user, 4), _key(user, 1)))
    (root / "000003.ldb").write_bytes(data)
    if failure == "duplicate":
        monkeypatch.setattr(discovery_scan, "_GROUP_BLOCKS", 1)
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        directory = PlayerDirectory()
        if failure in ("crc", "key"):
            with pytest.raises(db.CorruptDatabaseError):
                directory.list_players(reader)
            assert not directory._entries and directory.discovery._subset is None
        else:
            assert native.try_scan(reader, reader.content_token()) is None
            assert directory.list_players(reader) == PlayerScanner(reader).list_players()
    assert not discovery_scan._slot.locked()


@pytest.mark.parametrize("reason", ["timeout", "thread"])
def test_worker_failure_retries_without_publishing_partial_data(tmp_path, monkeypatch, executable, reason):
    root = _world(tmp_path)
    seen = []
    start = subprocess.Popen

    def launch(args, **kwargs):
        if reason == "timeout":
            args = [sys.executable, "-I", "-S", "-c", "import time; time.sleep(20)"]
        process = start(args, **kwargs)
        seen.append(process)
        return process

    def stop(*args, **kwargs):
        raise RuntimeError("no threads")

    monkeypatch.setattr(subprocess, "Popen", launch)
    if reason == "thread":
        monkeypatch.setattr(native.futures.ThreadPoolExecutor, "submit", stop)
    else:
        monkeypatch.setattr(native, "_TIMEOUT", 0.25)
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        assert PlayerDirectory().list_players(reader) == PlayerScanner(reader).list_players()
    assert len(seen) == 1 and seen[0].returncode not in (0, None)
    assert not discovery_scan._slot.locked()


def test_completed_writes_still_respect_overall_deadline():
    finished = native.futures.Future()
    finished.set_result(42)
    with pytest.raises(native._UnavailableError):
        native._wait(finished, time.monotonic() - 0.1)


@pytest.mark.parametrize("stage", ["write", "read", "wait"])
def test_stalled_pipe_can_be_cancelled_before_timeout(tmp_path, monkeypatch, stage):
    root = _world(tmp_path)
    owner = threading.get_ident()
    blocked = threading.Event()
    children = []
    start = subprocess.Popen
    send = native._send

    def launch(args, **kwargs):
        child = start([sys.executable, "-I", "-S", "-c", "import time; time.sleep(20)"], **kwargs)
        children.append(child)
        return child

    def send_or_stall(write, groups, workers, overlay, magic):
        assert threading.get_ident() == owner
        if stage == "write":
            # The child never drains the pipe. A second batch or the final
            # flush must wait while the first one is still being written.
            write(b"x" * (2 * native._BATCH_BYTES))
            blocked.set()
            return 0
        return send(write, groups, workers, overlay, magic)

    def receive_or_stall(pipe, count, overlay, magic):
        assert not read_operation.is_observed()
        blocked.set()
        if stage == "read":
            pipe.read(1)
        return 0, []

    def cancel(phase, *, current):
        assert threading.get_ident() == owner
        if blocked.is_set():
            raise read_operation.ReadStoppedError("cancelled")

    monkeypatch.setattr(subprocess, "Popen", launch)
    monkeypatch.setattr(native, "_executable", lambda: Path(sys.executable))
    monkeypatch.setattr(native, "_send", send_or_stall)
    monkeypatch.setattr(native, "_receive", receive_or_stall)
    monkeypatch.setattr(native, "_TIMEOUT", 5)
    directory = PlayerDirectory()
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        begin = time.monotonic()
        with read_operation.observe(cancel), pytest.raises(read_operation.ReadStoppedError, match="cancelled"):
            directory.list_players(reader)
        assert time.monotonic() - begin < 3
        assert len(children) == 1 and children[0].returncode != 0
        assert children[0].stdin.closed and children[0].stdout.closed
        assert not directory._entries and directory.discovery._subset is None
        assert not discovery_scan._slot.locked()
        # A retry starts with the same reader and no abandoned worker.
        monkeypatch.setenv("MCBE_NATIVE_SCAN", "0")
        assert directory.list_players(reader) == PlayerScanner(reader).list_players()


@pytest.mark.parametrize("hits", [0, 256])
@pytest.mark.parametrize("cancel", [True, False])
def test_native_progress_counts_all_visible_keys_before_publication(tmp_path, executable, hits, cancel):
    records = [(_key(b"actorprefix" + i.to_bytes(4, "big"), i), b"actor") for i in range(hits)]
    records += [(_key(b"terrain" + i.to_bytes(4, "big"), i), b"data") for i in range(512)]
    data = _table([records], 4)
    root = _world_db(tmp_path, manifest=_new_file(1, 3, data, records[0][0], records[-1][0]))
    (root / "000003.ldb").write_bytes(data)
    seen = []

    def observe(phase, *, current):
        if current is not None:
            seen.append(current)
        if cancel and phase == "scanning" and current == len(records):
            raise read_operation.ReadStoppedError()

    directory = PlayerDirectory()
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader, read_operation.observe(observe):
        if cancel:
            with pytest.raises(read_operation.ReadStoppedError):
                directory.list_players(reader)
            assert not directory._entries and directory.discovery._subset is None
        else:
            assert directory.list_players(reader) == []
            assert directory.discovery._subset.total == len(records)
            assert len(directory.discovery._subset.items) == hits
    assert seen[0] == 0 and seen[1:] and set(seen[1:]) == {len(records)}
    assert not discovery_scan._slot.locked()


def test_reject_incomplete_inconsistent_or_unbounded_output():
    def packet(rows=1, blocks=1, live=1, payload=b"", size=None):
        return native._HEADER.pack(native._MAGIC, blocks, live, rows, len(payload) if size is None else size) + payload

    row = native._ROW.pack(1, 1, 1) + b"ab"
    for bad in (
        b"",
        packet(),
        packet(size=2**32 - 1),
        packet(rows=100001),
        packet(blocks=0),
        packet(payload=row)[:-1],
        packet(payload=row) + b"extra",
        packet(payload=row[:-1]),
        packet(payload=row, live=0),
        packet(payload=row * 2, rows=2, live=2),
        packet(payload=native._ROW.pack(0, 0, 2)),
        packet(payload=native._ROW.pack(0, 0, 0)),
    ):
        with pytest.raises(native._UnavailableError):
            native._receive(io.BytesIO(bad), 1, {})
