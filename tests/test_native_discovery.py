"""Exercise the pipe boundary and compare synthetic SSTs to normal discovery."""

import io
import os
import subprocess
import sys
import threading
import time
from contextlib import closing
from pathlib import Path

import pytest

from mcbe_editor import discovery_scan, leveldb_readonly as db, native_discovery as native, read_operation
from mcbe_editor.leveldb_writer import LevelDbWriter
from mcbe_editor.player_directory import PlayerDirectory
from mcbe_editor.players import PlayerScanner
from tests.test_discovery_scan import _world
from tests.test_readonly_format_regressions import _key, _new_file, _snapshot, _table, _world_db


@pytest.fixture(autouse=True)
def allow_small_world(monkeypatch):
    monkeypatch.setattr(native, "_MIN_LEVEL_BYTES", 1)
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


def test_inconsistent_overlay_ranges_fall_back_to_stream_order(tmp_path, executable):
    # The manifest claims disjoint ranges but the deleted key actually
    # reappears out of order across a file boundary in the same stream.
    manifest = b""
    files = {}
    for level, number, actual, claimed in [
        (1, 3, _key(b"player_hidden", 3, 0), _key(b"a", 3)),
        (1, 4, _key(b"player_hidden", 4), _key(b"b", 4)),
        (2, 5, _key(b"z", 1), _key(b"z", 1)),
    ]:
        files[number] = _table([[(actual, b"")]], 0)
        manifest += _new_file(level, number, files[number], claimed, claimed)
    root = _world_db(tmp_path, manifest=manifest)
    for number, data in files.items():
        (root / f"{number:06d}.ldb").write_bytes(data)
    with closing(db.ReadonlyLevelDbAdapter(str(root))) as reader:
        assert native.try_scan(reader, reader.content_token()) is None
        assert list(reader.iter_items()) == [(b"z", b"")]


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
    data = _table([[(first, b"x" * (1024 * 1024 if failure == "oversize" else 1))], [(_key(user, 1), b"old")]], 4)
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

    def send_or_stall(write, groups, workers, overlay):
        assert threading.get_ident() == owner
        if stage == "write":
            # The child never drains the pipe. A second batch or the final
            # flush must wait while the first one is still being written.
            write(b"x" * (2 * native._BATCH_BYTES))
            blocked.set()
            return 0
        return send(write, groups, workers, overlay)

    def receive_or_stall(pipe, count, overlay):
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
