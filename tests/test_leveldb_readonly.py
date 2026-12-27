"""Tests for the pure-Python readonly LevelDB reader."""

import hashlib
import os
import random
import shutil
import struct
import unittest

import pytest

from mcbe_editor.leveldb_readonly import (
    CorruptDatabaseError,
    ReadonlyLevelDbAdapter,
    WorldChangedWhileReadingError,
    _RECORD_FIRST,
    _RECORD_FULL,
    _RECORD_LAST,
    _RECORD_MIDDLE,
    _TAG_LOG_NUMBER,
    _TAG_NEW_FILE,
    _TAG_PREV_LOG_NUMBER,
    _TYPE_VALUE,
    _crc32c,
    _iter_log_records,
    _mask_crc32c,
    _parse_manifest,
)

try:
    import leveldb  # amulet-leveldb

    HAS_LEVELDB = True
except ImportError:
    HAS_LEVELDB = False

import tempfile


def _snapshot_dir(path):
    result = {}
    for name in os.listdir(path):
        full = os.path.join(path, name)
        stat = os.stat(full)
        result[name] = (stat.st_size, stat.st_mtime_ns)
    return result


def _varint(value: int) -> bytes:
    encoded = bytearray()
    while value >= 0x80:
        encoded.append((value & 0x7F) | 0x80)
        value >>= 7
    encoded.append(value)
    return bytes(encoded)


def _length_prefixed(value: bytes) -> bytes:
    return _varint(len(value)) + value


def _log_record(payload: bytes, record_type: int = _RECORD_FULL) -> bytes:
    checksum = _mask_crc32c(_crc32c(bytes((record_type,)) + payload))
    return struct.pack("<IHB", checksum, len(payload), record_type) + payload


def _write_batch(sequence: int, entries: list[tuple[bytes, bytes]]) -> bytes:
    payload = bytearray(struct.pack("<QI", sequence, len(entries)))
    for key, value in entries:
        payload.append(_TYPE_VALUE)
        payload.extend(_length_prefixed(key))
        payload.extend(_length_prefixed(value))
    return bytes(payload)


def test_log_record_crc_is_validated():
    record = bytearray(_log_record(b"manifest-entry"))
    record[0] ^= 0x01

    with unittest.TestCase().assertRaises(CorruptDatabaseError):
        list(_iter_log_records(bytes(record)))


def _bitwise_crc32c(data: bytes) -> int:
    crc = 0xFFFFFFFF
    for byte in data:
        crc ^= byte
        for _ in range(8):
            crc = (crc >> 1) ^ 0x82F63B78 if crc & 1 else crc >> 1
    return crc ^ 0xFFFFFFFF


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        (b"", 0x00000000),
        (b"123456789", 0xE3069283),
        (bytes(32), 0x8A9136AA),
        (b"\xff" * 32, 0x62A8AB43),
        (bytes(range(32)), 0x46DD794E),
        (bytes(range(31, -1, -1)), 0x113FDB5C),
    ],
)
def test_crc32c_matches_published_check_values(data, expected):
    # "123456789" is the standard check input; the 32-byte vectors are RFC 3720's.
    assert _crc32c(data) == expected


def test_crc32c_matches_a_bitwise_reference_at_every_length_and_alignment():
    data = random.Random(3720).randbytes(80)
    for start in range(4):
        for end in range(start, len(data) + 1):
            expected = _bitwise_crc32c(data[start:end])
            assert _crc32c(data[start:end]) == expected
            assert _crc32c(memoryview(data)[start:end]) == expected


def _new_file_edit(file_no: int, smallest: bytes, largest: bytes) -> bytes:
    return (
        _varint(_TAG_NEW_FILE)
        + _varint(0)
        + _varint(file_no)
        + _varint(100)
        + _length_prefixed(smallest + struct.pack("<Q", (1 << 8) | _TYPE_VALUE))
        + _length_prefixed(largest + struct.pack("<Q", (1 << 8) | _TYPE_VALUE))
    )


def test_content_token_rejects_a_cached_table_without_file_identity(tmp_path):
    db_path = tmp_path / "db"
    db_path.mkdir()
    (db_path / "CURRENT").write_text("MANIFEST-000001\n", encoding="utf-8")
    (db_path / "MANIFEST-000001").write_bytes(_log_record(_varint(_TAG_LOG_NUMBER) + _varint(5) + _new_file_edit(3, b"a", b"z")))
    (db_path / "000003.ldb").write_bytes(b"table")
    reader = ReadonlyLevelDbAdapter(str(db_path))
    try:
        table = reader._table(3)
        table._close_handle()
        table._identity = None
        with pytest.raises(WorldChangedWhileReadingError):
            reader.content_token()
        assert reader._content_token is None
    finally:
        reader.close()


@pytest.mark.parametrize("change", ["current", "manifest", "none"])
def test_missing_unopened_table_only_signals_world_change_after_compaction(tmp_path, change):
    current = tmp_path / "CURRENT"
    manifest = tmp_path / "MANIFEST-000001"
    current.write_text(manifest.name + "\n", encoding="utf-8")
    manifest.write_bytes(_log_record(_varint(_TAG_LOG_NUMBER) + _varint(5) + _new_file_edit(3, b"a", b"z")))
    table = tmp_path / "000003.ldb"
    table.write_bytes(b"table")
    reader = ReadonlyLevelDbAdapter(str(tmp_path), hold_tables=False)
    try:
        if change == "current":
            current.write_text("MANIFEST-000002\n", encoding="utf-8")
        elif change == "manifest":
            with manifest.open("ab") as handle:
                handle.write(_log_record(_varint(_TAG_LOG_NUMBER) + _varint(6)))
        table.unlink()
        with pytest.raises(FileNotFoundError if change == "none" else WorldChangedWhileReadingError):
            reader.content_token()
        assert reader._content_token is None
    finally:
        reader.close()


def test_content_token_changes_exactly_when_a_file_the_reader_uses_changes(tmp_path):
    db_path = tmp_path / "db"
    db_path.mkdir()
    (db_path / "CURRENT").write_text("MANIFEST-000001\n", encoding="utf-8")
    (db_path / "MANIFEST-000001").write_bytes(_log_record(_varint(_TAG_LOG_NUMBER) + _varint(5) + _new_file_edit(3, b"a", b"z")))
    table = db_path / "000003.ldb"
    table.write_bytes(b"table")
    log = db_path / "000005.log"
    first_record = _log_record(_write_batch(1, [(b"player", b"one")]))
    log.write_bytes(first_record)

    def token():
        reader = ReadonlyLevelDbAdapter(str(db_path))
        try:
            return reader.content_token()
        finally:
            reader.close()

    first = token()
    assert token() == first
    replacement = db_path / "replacement-table"
    shutil.copy2(table, replacement)
    os.replace(replacement, table)
    assert token() != first  # Restore can retain file size and modification time.
    first = token()
    # Files outside the reader's view: an obsolete log, the engine's info log.
    (db_path / "000004.log").write_bytes(_log_record(_write_batch(9, [(b"player", b"stale")])))
    (db_path / "LOG").write_text("engine info", encoding="utf-8")
    assert token() == first

    with log.open("ab") as handle:
        handle.write(_log_record(_write_batch(2, [(b"player", b"two")])))
    appended = token()
    assert appended != first
    # An engine writing into space it reserved earlier keeps the size and may
    # keep the modification time; the digest of the parsed bytes still differs.
    stat = log.stat()
    log.write_bytes(first_record + _log_record(_write_batch(2, [(b"player", b"TWO")])))
    os.utime(log, ns=(stat.st_atime_ns, stat.st_mtime_ns))
    assert log.stat().st_size == stat.st_size
    rewritten = token()
    assert rewritten != appended
    appended = rewritten
    (db_path / "000006.log").write_bytes(_log_record(_write_batch(3, [(b"other", b"x")])))
    new_log = token()
    assert new_log != appended
    table.write_bytes(b"a replaced table")
    assert token() != new_log


def test_fragmented_log_record_requires_first_fragment():
    with unittest.TestCase().assertRaises(CorruptDatabaseError):
        list(_iter_log_records(_log_record(b"middle", _RECORD_MIDDLE)))

    with unittest.TestCase().assertRaises(CorruptDatabaseError):
        list(_iter_log_records(_log_record(b"last", _RECORD_LAST)))


def test_full_log_record_does_not_reuse_unfinished_fragments():
    data = _log_record(b"stale", _RECORD_FIRST) + _log_record(b"complete", _RECORD_FULL)

    assert list(_iter_log_records(data)) == [b"complete"]


def test_valid_fragmented_log_record_is_joined():
    data = _log_record(b"first-", _RECORD_FIRST) + _log_record(b"middle-", _RECORD_MIDDLE) + _log_record(b"last", _RECORD_LAST)

    assert list(_iter_log_records(data)) == [b"first-middle-last"]


def test_manifest_tracks_prev_log_number():
    manifest = _log_record(_varint(_TAG_LOG_NUMBER) + _varint(7) + _varint(_TAG_PREV_LOG_NUMBER) + _varint(6))

    state = _parse_manifest(manifest)

    assert state.log_number == 7
    assert state.prev_log_number == 6
    assert state.next_file_number is None and state.last_sequence is None


def test_prev_log_number_is_replayed(tmp_path):
    db_path = tmp_path / "db"
    db_path.mkdir()
    (db_path / "CURRENT").write_text("MANIFEST-000001\n", encoding="utf-8")
    (db_path / "MANIFEST-000001").write_bytes(_log_record(_varint(_TAG_LOG_NUMBER) + _varint(7) + _varint(_TAG_PREV_LOG_NUMBER) + _varint(6)))
    (db_path / "000005.log").write_bytes(_log_record(_write_batch(1, [(b"ignored", b"old")])))
    (db_path / "000006.log").write_bytes(_log_record(_write_batch(2, [(b"player", b"from-prev-log")])))

    reader = ReadonlyLevelDbAdapter(str(db_path))
    try:
        assert reader.get(b"player") == b"from-prev-log"
        with unittest.TestCase().assertRaises(KeyError):
            reader.get(b"ignored")
    finally:
        reader.close()


def _physical_log_offsets(data):
    offsets = []
    for block_start in range(0, len(data), 32768):
        pos = block_start
        block_end = min(block_start + 32768, len(data))
        while pos + 7 <= block_end:
            _crc, size, kind = struct.unpack_from("<IHB", data, pos)
            if kind == 0 and size == 0:
                break
            assert pos + 7 + size <= block_end
            offsets.append(pos)
            pos += 7 + size
    return offsets


@pytest.mark.skipif(not HAS_LEVELDB, reason="Native LevelDB is required for the recovery comparison")
@pytest.mark.parametrize("value_size", [32, 70_000])
@pytest.mark.parametrize("damage", ["payload", "header", "crc", "missing_fragment"])
def test_wal_tail_recovery_matches_native_engine_without_world_writes(tmp_path, caplog, value_size, damage):
    from mcbe_editor import nbt
    from mcbe_editor.players import encode_player_key
    from mcbe_editor.services import BedrockEditorService
    from tests.nbt_fixtures import make_minimal_player_tag

    world = tmp_path / "world"
    world.mkdir()
    db_path = world / "db"
    player = make_minimal_player_tag()
    raw = nbt.NamedTag(player).save_to(compressed=False, little_endian=True)
    expected = {b"~local_player": raw, **{f"k{i:02d}".encode(): b"saved" for i in range(39)}}
    db = leveldb.LevelDB(str(db_path), True)
    try:
        for key, value in expected.items():
            db.put(key, value)
        player["Health"] = nbt.FloatTag(1.0)
        db.putBatch(
            {
                b"k00": b"x" * value_size,
                b"k01": None,
                b"uncommitted": b"new",
                b"~local_player": nbt.NamedTag(player).save_to(compressed=False, little_endian=True),
            }
        )
    finally:
        db.close()

    wal = max(db_path.glob("*.log"), key=lambda path: int(path.stem))
    data = wal.read_bytes()
    last = _physical_log_offsets(data)[-1]
    if damage == "payload":
        data = data[:-5]
    elif damage == "header":
        data = data[: last + 4]
    elif damage == "crc":
        data = data[:-1] + bytes([data[-1] ^ 1])
    else:
        # For a small batch, leave only its header; for a large batch, leave
        # intact FIRST/MIDDLE fragments without the final fragment.
        data = data[:last] if value_size > 32768 else data[: last + 7]
    wal.write_bytes(data)
    before = {path.name: path.read_bytes() for path in db_path.iterdir()}
    before_stat = _snapshot_dir(str(db_path))

    engine_path = tmp_path / "engine-copy"
    shutil.copytree(db_path, engine_path)
    native = leveldb.LevelDB(str(engine_path))
    try:
        assert dict(native.items()) == expected
    finally:
        native.close()

    reader = ReadonlyLevelDbAdapter(str(db_path))
    try:
        assert dict(reader.iter_items()) == expected
        for key, value in expected.items():
            assert reader.get(key) == value
    finally:
        reader.close()

    def write_tripwire(_path):
        pytest.fail("Read paths must not open the mutating engine")

    service = BedrockEditorService({}, {}, db_factory=write_tripwire, readonly_db_factory=ReadonlyLevelDbAdapter)
    listed = service.list_players(str(world))
    assert listed["success"] and len(listed["players"]) == 1
    loaded = service.load_player(str(world), encode_player_key(b"~local_player"))
    assert loaded["success"]
    assert loaded["player_revision"] == hashlib.sha256(raw).hexdigest()
    assert "WAL" in caplog.text and "verworfen" in caplog.text
    assert {path.name: path.read_bytes() for path in db_path.iterdir()} == before
    assert _snapshot_dir(str(db_path)) == before_stat


@pytest.mark.parametrize("case", ["same_block", "later_block", "older_wal", "manifest", "impossible_length"])
def test_wal_tail_recovery_does_not_hide_other_corruption(tmp_path, case):
    db_path = tmp_path / "db"
    db_path.mkdir()
    (db_path / "CURRENT").write_bytes(b"MANIFEST-000001\n")
    manifest = _log_record(_varint(_TAG_LOG_NUMBER) + _varint(2))
    good = _log_record(_write_batch(1, [(b"a", b"saved")]))
    bad = bytearray(_log_record(_write_batch(2, [(b"a", b"corrupt")])))
    bad[0] ^= 1
    wal = good + bytes(bad)
    if case == "same_block":
        wal += good
    elif case == "later_block":
        wal = wal.ljust(32768, b"\0") + good
    elif case == "older_wal":
        (db_path / "000003.log").write_bytes(good)
    elif case == "manifest":
        manifest = manifest[:-1] + bytes([manifest[-1] ^ 1])
        wal = good
    else:
        wal = good + struct.pack("<IHB", 0, 32768, _RECORD_FULL) + b"short"
    (db_path / "MANIFEST-000001").write_bytes(manifest)
    (db_path / "000002.log").write_bytes(wal)
    before = {path.name: path.read_bytes() for path in db_path.iterdir()}
    with pytest.raises(CorruptDatabaseError):
        ReadonlyLevelDbAdapter(str(db_path))
    assert {path.name: path.read_bytes() for path in db_path.iterdir()} == before


def test_service_readonly_open_does_not_fallback_to_mutating_adapter(monkeypatch, tmp_path):
    from mcbe_editor import services

    world_path = tmp_path / "world"
    (world_path / "db").mkdir(parents=True)
    fallback_calls = []

    def mutating_adapter(_db_path):
        fallback_calls.append(_db_path)
        raise AssertionError("mutating adapter must not be called")

    class FailingReadonlyAdapter:
        def __init__(self, _db_path):
            raise CorruptDatabaseError("broken manifest")

    monkeypatch.setattr(services, "LevelDbAdapter", mutating_adapter)
    monkeypatch.setattr(services, "ReadonlyLevelDbAdapter", FailingReadonlyAdapter)
    service = services.BedrockEditorService({}, {}, db_factory=mutating_adapter)

    with unittest.TestCase().assertRaises(RuntimeError):
        service._open_db_readonly(str(world_path))

    assert fallback_calls == []


@unittest.skipUnless(HAS_LEVELDB, "amulet-leveldb wird für die Fixture-Erstellung benötigt")
class ReadonlyLevelDbAdapterTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.db_path = os.path.join(self._tmp.name, "db")

    def _create_db(self, entries, *, deletes=(), close=True):
        db = leveldb.LevelDB(self.db_path, True)
        for key, value in entries:
            db.put(key, value)
        for key in deletes:
            db.delete(key)
        if close:
            db.close()
        return db

    def test_reads_wal_only_data(self):
        # Small writes stay in the write-ahead log; no table files exist yet.
        entries = [(f"key_{i}".encode(), f"value_{i}".encode()) for i in range(50)]
        self._create_db(entries)
        self.assertFalse(any(name.endswith((".ldb", ".sst")) for name in os.listdir(self.db_path)))

        reader = ReadonlyLevelDbAdapter(self.db_path)
        try:
            for key, value in entries:
                self.assertEqual(reader.get(key), value)
            self.assertEqual(dict(reader.iter_items()), dict(entries))
        finally:
            reader.close()

    def test_reads_compacted_table_files(self):
        # Large values force memtable flushes into .ldb table files.
        entries = [(f"key_{i:05d}".encode(), os.urandom(64) * 256) for i in range(300)]
        db = self._create_db(entries, close=False)
        db.compact()
        db.close()
        self.assertTrue(any(name.endswith((".ldb", ".sst")) for name in os.listdir(self.db_path)))

        reader = ReadonlyLevelDbAdapter(self.db_path)
        try:
            self.assertEqual(reader.get(entries[0][0]), entries[0][1])
            self.assertEqual(reader.get(entries[-1][0]), entries[-1][1])
            self.assertEqual(dict(reader.iter_items()), dict(entries))
        finally:
            reader.close()

    def test_overwrites_and_deletes(self):
        entries = [(b"stable", b"v1"), (b"changed", b"old"), (b"gone", b"bye")]
        db = self._create_db(entries, close=False)
        db.put(b"changed", b"new")
        db.delete(b"gone")
        db.close()

        reader = ReadonlyLevelDbAdapter(self.db_path)
        try:
            self.assertEqual(reader.get(b"stable"), b"v1")
            self.assertEqual(reader.get(b"changed"), b"new")
            with self.assertRaises(KeyError):
                reader.get(b"gone")
            with self.assertRaises(KeyError):
                reader.get(b"never_existed")
            self.assertEqual(dict(reader.iter_items()), {b"stable": b"v1", b"changed": b"new"})
        finally:
            reader.close()

    def test_overwrite_across_compaction_and_wal(self):
        # Old value lands in a table file, newer value only in the WAL.
        db = self._create_db([(b"player", b"old"), (b"filler", os.urandom(1024))], close=False)
        db.compact()
        db.put(b"player", b"new")
        db.delete(b"filler")
        db.close()

        reader = ReadonlyLevelDbAdapter(self.db_path)
        try:
            self.assertEqual(reader.get(b"player"), b"new")
            with self.assertRaises(KeyError):
                reader.get(b"filler")
            self.assertEqual(dict(reader.iter_items()), {b"player": b"new"})
        finally:
            reader.close()

    def test_matches_amulet_reader(self):
        entries = [(f"k{i}".encode(), f"v{i}".encode() * (i % 7 + 1)) for i in range(200)]
        db = self._create_db(entries, deletes=[b"k13", b"k77"], close=False)
        db.compact()
        db.put(b"k5", b"overwritten")
        db.close()

        expected = {}
        verify = leveldb.LevelDB(self.db_path)
        for key, value in verify.items():
            expected[key] = value
        verify.close()

        reader = ReadonlyLevelDbAdapter(self.db_path)
        try:
            self.assertEqual(dict(reader.iter_items()), expected)
            for key, value in expected.items():
                self.assertEqual(reader.get(key), value)
        finally:
            reader.close()

    def test_prefix_keys_at_block_boundaries(self):
        # Regression: when a key is a prefix of its successor, LevelDB cannot
        # shorten the index separator, so the separator's user-key equals the
        # block's last key.  A bytewise internal-key search would then pick the
        # wrong block and miss the key entirely.  Large values force one entry
        # per block so every such pair sits on a block boundary.
        entries = []
        for i in range(40):
            base = f"prefix_{i:03d}".encode()
            entries.append((base, os.urandom(8) * 1024))
            entries.append((base + b"0", os.urandom(8) * 1024))
        db = self._create_db(entries, close=False)
        db.compact()
        db.close()

        reader = ReadonlyLevelDbAdapter(self.db_path)
        try:
            for key, value in entries:
                self.assertEqual(reader.get(key), value, f"Key {key!r} nicht gefunden")
            self.assertEqual(dict(reader.iter_items()), dict(entries))
        finally:
            reader.close()

    def test_multi_level_compaction(self):
        # Two compaction rounds push tables into levels >= 1; overwrites after
        # the last compaction live only in the WAL.  get() must search all
        # levels and iter_items() must merge them with correct precedence.
        db = leveldb.LevelDB(self.db_path, True)
        for i in range(1500):
            db.put(f"k{i:05d}".encode(), os.urandom(2048))
        db.compact()
        for i in range(1500, 3000):
            db.put(f"k{i:05d}".encode(), os.urandom(2048))
        db.compact()
        overwrites = {f"k{i:05d}".encode(): b"v2_%d" % i for i in range(0, 3000, 7)}
        for key, value in overwrites.items():
            db.put(key, value)
        db.close()

        expected = {}
        verify = leveldb.LevelDB(self.db_path)
        for key, value in verify.items():
            expected[key] = value
        verify.close()

        reader = ReadonlyLevelDbAdapter(self.db_path)
        try:
            deep_levels = [level for level in reader._files if level >= 1]
            self.assertTrue(deep_levels, "Fixture erzeugte keine tiefen Levels")
            for key, value in overwrites.items():
                self.assertEqual(reader.get(key), value)
            self.assertEqual(dict(reader.iter_items()), expected)
        finally:
            reader.close()

    def test_put_is_rejected(self):
        self._create_db([(b"a", b"1")])
        reader = ReadonlyLevelDbAdapter(self.db_path)
        try:
            with self.assertRaises(RuntimeError):
                reader.put(b"a", b"2")
        finally:
            reader.close()

    def test_does_not_modify_database_directory(self):
        entries = [(f"key_{i}".encode(), os.urandom(512)) for i in range(100)]
        db = self._create_db(entries, close=False)
        db.compact()
        db.close()

        before = _snapshot_dir(self.db_path)
        reader = ReadonlyLevelDbAdapter(self.db_path)
        try:
            dict(reader.iter_items())
            reader.get(entries[0][0])
        finally:
            reader.close()
        self.assertEqual(_snapshot_dir(self.db_path), before)

    def test_missing_current_raises(self):
        os.makedirs(self.db_path)
        with self.assertRaises(FileNotFoundError):
            ReadonlyLevelDbAdapter(self.db_path)

    def test_corrupt_current_raises(self):
        os.makedirs(self.db_path)
        with open(os.path.join(self.db_path, "CURRENT"), "wb") as handle:
            handle.write(b"../evil\n")
        with self.assertRaises(CorruptDatabaseError):
            ReadonlyLevelDbAdapter(self.db_path)

    def test_closed_reader_rejects_access(self):
        self._create_db([(b"a", b"1")])
        reader = ReadonlyLevelDbAdapter(self.db_path)
        reader.close()
        with self.assertRaises(RuntimeError):
            reader.get(b"a")
        with self.assertRaises(RuntimeError):
            list(reader.iter_items())


@unittest.skipUnless(HAS_LEVELDB, "amulet-leveldb wird für die Fixture-Erstellung benötigt")
class ServiceReadonlyIntegrationTests(unittest.TestCase):
    """End-to-end: read paths of the service must not mutate the world."""

    def setUp(self):
        try:
            from mcbe_editor import nbt  # noqa: F401
        except ImportError:
            self.skipTest("amulet_nbt wird für die Fixture-Erstellung benötigt")
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.world_path = os.path.join(self._tmp.name, "world")
        os.makedirs(self.world_path)
        with open(os.path.join(self.world_path, "levelname.txt"), "w", encoding="utf-8") as handle:
            handle.write("Readonly Testwelt")
        self._write_local_player()

    def _write_local_player(self):
        from mcbe_editor import nbt

        player = nbt.CompoundTag(
            {
                "Inventory": nbt.ListTag(),
                "Pos": nbt.ListTag([nbt.DoubleTag(1.0), nbt.DoubleTag(64.0), nbt.DoubleTag(3.0)]),
                "Health": nbt.FloatTag(20.0),
                "PlayerGameType": nbt.IntTag(0),
            }
        )
        raw = nbt.NamedTag(player).save_to(compressed=False, little_endian=True)
        db = leveldb.LevelDB(os.path.join(self.world_path, "db"), True)
        db.put(b"~local_player", raw)
        db.close()

    def test_read_paths_leave_world_untouched(self):
        from mcbe_editor.services import BedrockEditorService
        from mcbe_editor.world import LOCAL_PLAYER_KEY

        service = BedrockEditorService({}, {})
        db_dir = os.path.join(self.world_path, "db")
        before = _snapshot_dir(db_dir)

        listed = service.list_players(self.world_path)
        self.assertTrue(listed["success"])
        self.assertEqual(len(listed["players"]), 1)

        from mcbe_editor.players import encode_player_key

        loaded = service.load_player(self.world_path, encode_player_key(LOCAL_PLAYER_KEY))
        self.assertTrue(loaded["success"])

        self.assertEqual(_snapshot_dir(db_dir), before, "Lesepfade dürfen die Welt nicht verändern")

    def _counting_player_scans(self):
        from unittest import mock

        from mcbe_editor.players import PlayerScanner

        return mock.patch.object(PlayerScanner, "list_players", autospec=True, side_effect=PlayerScanner.list_players)

    def test_player_list_is_reused_until_the_database_changes(self):
        from mcbe_editor.players import encode_player_key
        from mcbe_editor.services import BedrockEditorService
        from mcbe_editor.world import LOCAL_PLAYER_KEY

        service = BedrockEditorService({}, {})
        with self._counting_player_scans() as scans:
            listed = service.list_players(self.world_path)
            listed["players"][0]["label"] = "changed by the caller"
            self.assertTrue(service.load_player(self.world_path, encode_player_key(LOCAL_PLAYER_KEY))["success"])
            again = service.list_players(self.world_path)
            self.assertEqual(scans.call_count, 1)
            self.assertNotEqual(again["players"][0]["label"], "changed by the caller")
            again["players"][0]["label"] = "changed by the caller"
            self.assertNotEqual(service.list_players(self.world_path)["players"][0]["label"], "changed by the caller")
            self.assertEqual(scans.call_count, 1)

            db = leveldb.LevelDB(os.path.join(self.world_path, "db"))
            try:
                db.put(b"player_server_11111111-2222-3333-4444-555555555555", db.get(b"~local_player"))
            finally:
                db.close()
            changed = service.list_players(self.world_path)
            self.assertEqual(scans.call_count, 2)
            self.assertEqual(len(changed["players"]), 2)

    def test_reused_player_list_speaks_the_language_of_each_request(self):
        flask = pytest.importorskip("flask")
        from mcbe_editor.services import BedrockEditorService

        server_key = "player_server_11111111-2222-3333-4444-555555555555"
        db = leveldb.LevelDB(os.path.join(self.world_path, "db"))
        try:
            db.put(server_key.encode("ascii"), db.get(b"~local_player"))
        finally:
            db.close()
        app = flask.Flask(__name__)
        service = BedrockEditorService({}, {})

        def labels(language):
            with app.test_request_context("/", headers={"Accept-Language": language}):
                players = service.list_players(self.world_path)["players"]
            return [(player["label"], player["raw_key_preview"], player["debug"]["key_label"]) for player in players]

        english = [("Local player",) * 3, (server_key,) * 3]
        german = [("Lokaler Spieler",) * 3, (server_key,) * 3]
        with self._counting_player_scans() as scans:
            self.assertEqual(labels("en"), english)
            self.assertEqual(labels("de"), german)
            self.assertEqual(labels("en"), english)
        self.assertEqual(scans.call_count, 1)

    def test_readers_that_cannot_identify_their_state_are_scanned_every_time(self):
        from mcbe_editor.leveldb_readonly import ReadonlyLevelDbAdapter as RealReadonlyAdapter
        from mcbe_editor.services import BedrockEditorService

        class ReaderWithoutToken:
            def __init__(self, db_path):
                self._reader = RealReadonlyAdapter(db_path)

            def get(self, key):
                return self._reader.get(key)

            def iter_items(self):
                return self._reader.iter_items()

            def close(self):
                self._reader.close()

        class ReaderWhoseTokenFails(RealReadonlyAdapter):
            def content_token(self):
                raise PermissionError("simulated stat failure")

        for factory in (ReaderWithoutToken, ReaderWhoseTokenFails):
            service = BedrockEditorService({}, {}, readonly_db_factory=factory)
            with self._counting_player_scans() as scans:
                self.assertEqual(len(service.list_players(self.world_path)["players"]), 1)
                self.assertEqual(len(service.list_players(self.world_path)["players"]), 1)
            self.assertEqual(scans.call_count, 2, factory.__name__)

    def _db_content_digest(self):
        """Hash every db file by content, not just size/mtime.

        Opening the mutating adapter rewrites CURRENT in place at identical
        size, so a size-only comparison would miss it.
        """

        db_dir = os.path.join(self.world_path, "db")
        digest = {}
        for name in sorted(os.listdir(db_dir)):
            full = os.path.join(db_dir, name)
            if os.path.isfile(full):
                with open(full, "rb") as handle:
                    digest[name] = hashlib.sha256(handle.read()).hexdigest()
        return digest

    def _loaded_player(self, service):
        from mcbe_editor.players import encode_player_key
        from mcbe_editor.world import LOCAL_PLAYER_KEY

        encoded_key = encode_player_key(LOCAL_PLAYER_KEY)
        loaded = service.load_player(self.world_path, encoded_key)
        self.assertTrue(loaded["success"])
        return encoded_key, loaded

    def _service_with_write_tripwire(self):
        """Service whose mutating adapter fails loudly if phase 1 ever opens it.

        A write gate can mask the effect by refusing the open before any file is
        touched, so comparing file digests alone is not enough to prove that the
        mutating adapter was never reached.
        """

        from mcbe_editor.item_data import ENCHANTMENTS, ITEMS
        from mcbe_editor.leveldb_readonly import ReadonlyLevelDbAdapter as RealReadonlyAdapter
        from mcbe_editor.services import BedrockEditorService

        opened = []

        def tripwire(db_path):
            opened.append(db_path)
            raise AssertionError("Der mutierende LevelDB-Adapter darf hier nicht geöffnet werden.")

        # Pass the real readonly factory explicitly: conftest mirrors an injected
        # db_factory onto readonly_db_factory unless one is given.
        service = BedrockEditorService(ITEMS, ENCHANTMENTS, db_factory=tripwire, readonly_db_factory=RealReadonlyAdapter)
        return service, opened

    def test_no_op_save_leaves_the_world_byte_identical(self):
        """A save that produces identical bytes must not open the mutating adapter.

        The engine replays the write-ahead log and rewrites CURRENT/MANIFEST on
        every open, so phase 1 has to run on the readonly reader.  The payload
        mirrors what buildSavePayload() sends when nothing was touched: only
        changed sections are included, so inventory/effects/abilities stay None.
        """

        service, opened_for_write = self._service_with_write_tripwire()
        encoded_key, loaded = self._loaded_player(service)
        before = self._db_content_digest()

        result = service.save_player(
            self.world_path,
            encoded_key,
            None,
            {},
            base_revision=loaded.get("player_revision"),
        )

        self.assertTrue(result["no_op"], result.get("message"))
        self.assertIsNone(result["backup_file"])
        self.assertEqual(opened_for_write, [], "Ein No-op-Save darf den mutierenden Adapter nicht öffnen")
        self.assertEqual(self._db_content_digest(), before, "Ein No-op-Save darf keine Weltdatei anfassen")

    def test_rejected_save_leaves_the_world_byte_identical(self):
        """Validation runs before any write handle exists, so rejections are inert."""

        service, opened_for_write = self._service_with_write_tripwire()
        encoded_key, _loaded = self._loaded_player(service)
        before = self._db_content_digest()

        with self.assertRaises(ValueError):
            service.save_player(self.world_path, encoded_key, None, {}, base_revision="0" * 64)

        self.assertEqual(opened_for_write, [], "Ein abgelehnter Save darf den mutierenden Adapter nicht öffnen")
        self.assertEqual(self._db_content_digest(), before, "Ein abgelehnter Save darf keine Weltdatei anfassen")

    def test_final_write_guard_rejection_never_opens_the_mutating_adapter(self):
        """A guard rejection after backup creation must still leave the DB untouched."""

        service, opened_for_write = self._service_with_write_tripwire()
        encoded_key, loaded = self._loaded_player(service)
        before = self._db_content_digest()
        guard_calls = []

        def reject_write():
            guard_calls.append("check")
            raise ValueError("finaler Write-Guard blockiert")

        with self.assertRaisesRegex(ValueError, "finaler Write-Guard"):
            service.save_player(
                self.world_path,
                encoded_key,
                [
                    {
                        "slot": 0,
                        "name": "minecraft:stone",
                        "count": 1,
                        "damage": 0,
                        "display_name": "",
                        "lore": [],
                        "enchantments": [],
                    }
                ],
                {},
                base_revision=loaded.get("player_revision"),
                pre_write_check=reject_write,
            )

        self.assertEqual(guard_calls, ["check"])
        self.assertEqual(opened_for_write, [], "Ein blockierter Save darf den mutierenden Adapter nicht öffnen")
        self.assertEqual(self._db_content_digest(), before, "Ein blockierter Save darf keine Weltdatei anfassen")


if __name__ == "__main__":
    unittest.main()
