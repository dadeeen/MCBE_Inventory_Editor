"""Cold player discovery must match the ordinary read-only LevelDB stream."""

import concurrent.futures as futures
import struct
import threading
from contextlib import closing

import pytest

from mcbe_editor import discovery_blocks, discovery_scan, leveldb_readonly as db, read_operation
from mcbe_editor.player_directory import PlayerDirectory
from mcbe_editor.players import PlayerScanner
from tests.test_leveldb_readonly import _length_prefixed
from tests.test_player_directory import _player_bytes
from tests.test_readonly_format_regressions import _key, _new_file, _snapshot, _table, _world_db


@pytest.fixture
def fast(monkeypatch):
    # Exercise the scheduler on small synthetic files across Python versions.
    monkeypatch.setattr(discovery_scan, "_MIN_LEVEL_BYTES", 1)
    monkeypatch.setattr(discovery_scan.os, "process_cpu_count", lambda: 5, raising=False)
    monkeypatch.setattr(discovery_scan, "_pool_factory", futures.ThreadPoolExecutor)


def test_read_ahead_keeps_group_boundaries_and_validates_each_buffered_block(tmp_path, monkeypatch):
    raw = _table([[(_key(bytes([i]), i), bytes(64))] for i in range(5)], 0)
    path = tmp_path / "table.ldb"
    path.write_bytes(raw)
    monkeypatch.setattr(discovery_scan, "_GROUP_BLOCKS", 1)
    with closing(db._Table(str(path))) as table:
        index = table._load_index()
        # Two complete groups and a prefix of the next one per read.
        monkeypatch.setattr(discovery_scan, "_READ_AHEAD_BYTES", index[2][1] + 1)
        reads = []
        read = table._read_at

        def track(offset, size):
            reads.append(offset)
            return read(offset, size)

        monkeypatch.setattr(table, "_read_at", track)
        assert list(discovery_scan._groups(table)) == [(raw[pos : pos + size + 5],) for _, pos, size in index]
        assert reads == [pos for _, pos, _ in index[::2]]
        groups = discovery_scan._groups(table)
        next(groups)
    with pytest.raises(RuntimeError, match="geschlossen"):
        next(groups)

    bad = bytearray(raw)
    bad[index[1][1]] ^= 1
    path.write_bytes(bad)
    with closing(db._Table(str(path))) as table:
        groups = discovery_scan._groups(table)
        next(groups)
        with pytest.raises(db.CorruptDatabaseError, match="CRC"):
            next(groups)


def _world(tmp_path, compression=4):
    player = _player_bytes()
    first = [
        [(_key(b"a", 1), b"terrain"), (_key(b"actorprefixabcdefgh", 2), b"actor"), (_key(b"digpbad", 3), b"bad")],
        [(_key(b"hidden", 6), b"not a player"), (_key(b"hidden", 5), player), (_key(b"odd", 4), player)],
        [(_key(b"player_gone", 7), player), (_key(b"player_tie", 8), player), (_key(b"player_wal", 9), player)],
    ]
    second = [[(_key(b"prefixPLAYER", 10), player), (_key(b"z", 11), b"opaque"), (_key(b"~local_player", 12), player)]]
    top = [[(_key(b"player_tie", 8, 0), b"")]]
    files = {}
    manifest = b""
    for level, number, blocks in [(2, 4, first), (2, 3, second), (0, 5, top)]:
        files[number] = _table(blocks, compression)
        manifest += _new_file(level, number, files[number], blocks[0][0][0], blocks[-1][-1][0])
    wal = struct.pack("<QI", 13, 2) + b"\x00" + _length_prefixed(b"player_gone")
    wal += b"\x01" + _length_prefixed(b"player_wal") + _length_prefixed(b"changed")
    root = _world_db(tmp_path, manifest=manifest, wal=wal)
    for number, data in files.items():
        (root / f"{number:06d}.ldb").write_bytes(data)
    return root


@pytest.mark.parametrize("compression", [0, 2, 4])
@pytest.mark.parametrize("held", [True, False])
def test_filtered_merge_matches_fresh_scan_with_wal_ties_and_tombstones(tmp_path, fast, compression, held):
    root = _world(tmp_path, compression)
    before = _snapshot(root)
    with closing(db.ReadonlyLevelDbAdapter(str(root), hold_tables=held)) as reader:
        full = dict(reader.iter_items())
        projected = dict(discovery_scan.player_scan_items(reader, reader.content_token()))
        assert list(projected) == list(full)
        assert projected[b"a"] is projected[b"hidden"] is None
        assert projected[b"player_wal"] == b"changed"
        assert b"player_tie" not in projected and b"player_gone" not in projected
        assert all(projected[k] == v for k, v in full.items() if k not in (b"a", b"hidden", b"z"))
        directory = PlayerDirectory()
        assert directory.list_players(reader) == PlayerScanner(reader).list_players()
        assert directory.discovery._subset.total == len(full)
        assert directory.discovery._subset.items == ((b"actorprefixabcdefgh", b"actor"), (b"digpbad", b"bad"))
        assert dict(reader.iter_items()) == full
    assert _snapshot(root) == before


@pytest.mark.skipif(discovery_scan._pool_factory is None, reason="Python without isolated interpreters")
def test_real_interpreters_run_in_a_background_read(tmp_path, monkeypatch):
    root = _world(tmp_path)
    monkeypatch.setattr(discovery_scan, "_MIN_LEVEL_BYTES", 1)
    monkeypatch.setattr(discovery_scan.os, "process_cpu_count", lambda: 5)

    def run():
        with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
            return dict(discovery_scan.player_scan_items(reader, reader.content_token()))

    with futures.ThreadPoolExecutor(1) as executor:
        projected = executor.submit(run).result(timeout=30)
    assert projected[b"hidden"] is None
    assert projected[b"odd"] == _player_bytes()


@pytest.mark.parametrize("failure", ["initialization", "submit", "worker", "busy", "block_limit", "result_limit", "large_input"])
def test_unavailable_or_oversized_projection_falls_back_to_complete_reads(tmp_path, fast, monkeypatch, failure):
    root = _world(tmp_path)

    def unavailable(*args, **kwargs):
        raise RuntimeError("unavailable")

    if failure == "initialization":
        monkeypatch.setattr(discovery_scan, "_pool_factory", unavailable)
    elif failure == "submit":
        monkeypatch.setattr(futures.ThreadPoolExecutor, "submit", unavailable)
    elif failure == "worker":
        monkeypatch.setattr(discovery_scan, "project_blocks", unavailable)
    elif failure == "busy":
        monkeypatch.setattr(discovery_scan, "_slot", threading.Lock())
        discovery_scan._slot.acquire()
    elif failure == "block_limit":
        monkeypatch.setattr(discovery_blocks, "_BLOCK_LIMIT", 1)
    elif failure == "result_limit":
        monkeypatch.setattr(discovery_blocks, "_RESULT_LIMIT", 1)
    else:
        monkeypatch.setattr(discovery_scan, "_GROUP_BYTES", 1)
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        assert list(discovery_scan.player_scan_items(reader, reader.content_token())) == list(reader.iter_items())


@pytest.mark.parametrize("defect", ["crc", "key", "size"])
def test_read_ahead_still_rejects_bad_blocks(tmp_path, fast, monkeypatch, defect):
    key = _key(b"terrain", 1, 7 if defect == "key" else 1)
    data = _table([[(_key(b"a", 1), b"ok")], [(key, b"x" * 4096)]], 4)
    root = _world_db(tmp_path, manifest=_new_file(1, 3, data, _key(b"a", 1), _key(b"terrain", 1)))
    if defect == "crc":
        data = bytes([data[0] ^ 1]) + data[1:]
    if defect == "size":
        monkeypatch.setattr(db, "_MAX_BLOCK_BYTES", 2048)
    (root / "000003.ldb").write_bytes(data)
    directory = PlayerDirectory()
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        with pytest.raises(db.CorruptDatabaseError) as original:
            list(reader.iter_items())
        with pytest.raises(db.CorruptDatabaseError) as projected:
            directory.list_players(reader)
        assert str(projected.value) == str(original.value)
    assert not directory._entries and directory.discovery._subset is None
    assert not discovery_scan._slot.locked()


def test_cancel_pending_projection_releases_slot_without_publishing(tmp_path, fast, monkeypatch):
    root = _world(tmp_path)
    monkeypatch.setattr(discovery_scan, "_GROUP_BLOCKS", 1)
    calls = 0

    def cancel(*args, **kwargs):
        nonlocal calls
        if discovery_scan._slot.locked():
            calls += 1
            if calls == 3:
                raise read_operation.ReadStoppedError()

    directory = PlayerDirectory()
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        with read_operation.observe(cancel), pytest.raises(read_operation.ReadStoppedError):
            directory.list_players(reader)
        assert not discovery_scan._slot.locked()
        assert not directory._entries and directory.discovery._subset is None
        assert directory.list_players(reader) == PlayerScanner(reader).list_players()


@pytest.mark.parametrize("keep", [True, False])
def test_cancellation_inside_consumer_releases_workers_even_with_retained_traceback(tmp_path, fast, keep):
    prefix = b"actorprefix" if keep else b"terrain"
    records = [(_key(prefix + struct.pack(">I", i), i), b"x") for i in range(300)]
    data = _table([records], 4)
    root = _world_db(tmp_path, manifest=_new_file(1, 3, data, records[0][0], records[-1][0]))
    (root / "000003.ldb").write_bytes(data)

    def cancel(phase, *, current):
        if current == 256:
            raise read_operation.ReadStoppedError()

    directory = PlayerDirectory()
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        with read_operation.observe(cancel), pytest.raises(read_operation.ReadStoppedError) as stopped:
            directory.list_players(reader)
        assert stopped.value.__traceback__ is not None
        assert not discovery_scan._slot.locked()
        assert not directory._entries and directory.discovery._subset is None


def test_ambiguous_manifest_never_allocates_multiple_queues(tmp_path, fast):
    root = _world(tmp_path)
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        reader._files[3] = dict(reader._files[2])
        assert list(discovery_scan.player_scan_items(reader, reader.content_token())) == list(reader.iter_items())


def test_prefetched_blocks_are_unavailable_after_close(tmp_path, fast):
    root = _world(tmp_path)
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        items = discovery_scan.player_scan_items(reader, reader.content_token())
        assert next(items) == (b"a", None)
        reader.close()
        with pytest.raises(RuntimeError, match="geschlossen"):
            list(items)
    assert not discovery_scan._slot.locked()
