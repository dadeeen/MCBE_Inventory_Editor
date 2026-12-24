"""Optional read-only projection of the last disjoint level for player discovery.

Only checksum-verified blocks and keys cross the pipe. Keep the WAL, other
levels, the final merge and every decision about players in Python. Never
expose partial results, even if the helper exits during the last block.
"""

from __future__ import annotations

import concurrent.futures as futures
import hashlib
import logging
import os
import struct
import subprocess
import sys
import time
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager, suppress
from contextvars import Context
from pathlib import Path
from typing import IO

from . import discovery_scan
from . import leveldb_readonly as db
from .path_safety import is_linklike
from .read_operation import checkpoint, record_player_scan

_LOGGER = logging.getLogger(__name__)
_MIN_LEVEL_BYTES = 96 * 1024 * 1024
_MAX_OVERLAY_BYTES = 16 * 1024 * 1024
_MAX_KEYS = 32768
_TIMEOUT = 20
_BATCH_BYTES = 2 * 1024 * 1024
_BATCH_CHUNKS = 4096
_MAGIC = b"MCBES001"
_HEADER = struct.Struct("<8sQQII")
_ROW = struct.Struct("<IIQ")
_SIZE = struct.Struct("<I")
_ROOT = Path(__file__).resolve().parents[1]
type _Overlay = dict[bytes, tuple[int, int, bytes]]
type Projection = tuple[int, list[tuple[bytes, bytes]]]


class _UnavailableError(Exception):
    """Unsupported layout, exhausted budget or incomplete helper response."""


@contextmanager
def _helper_io() -> Iterator[None]:
    # Keep reader errors and cooperative cancellation outside this boundary.
    try:
        yield
    except OSError as exc:
        raise _UnavailableError from exc


def helper_enabled() -> bool:
    return os.environ.get("MCBE_NATIVE_SCAN") != "0"


def valid_helper_sizes(binary: int, checksum: int) -> bool:
    """Apply the same limits to packaged files and extracted helpers."""
    return 0 < binary <= 16 * 1024 * 1024 and 0 < checksum <= 66


def _executable() -> Path | None:
    # Never look in PATH, the working directory or a user-selected world.
    directory = _ROOT / "native" / "scan" / "bin"
    exe = directory / ("mcbe-scan.exe" if os.name == "nt" else "mcbe-scan")
    digest = exe.with_suffix(".sha256")
    if not exe.is_file() or not digest.is_file():
        return None
    if any(is_linklike(p) for p in (directory.parent.parent, directory.parent, directory, exe, digest)):
        return None
    if not valid_helper_sizes(exe.stat().st_size, digest.stat().st_size):
        return None
    with exe.open("rb") as handle:
        actual = hashlib.file_digest(handle, "sha256").hexdigest()
        if actual.encode() != digest.read_bytes().strip() or (getattr(sys, "frozen", False) and actual != getattr(sys, "_mcbe_scan_sha256", None)):
            return None
    return exe


def helper_status() -> str:
    """Check installation on demand, without starting a subprocess or opening a world."""
    if not helper_enabled():
        return "disabled"
    try:
        exe = _executable()
        if exe is not None and os.access(exe, os.X_OK):
            return "available"
    except OSError:
        pass
    return "unavailable"


def _overlay(reader: db.ReadonlyLevelDbAdapter, primary: int) -> _Overlay:
    # Same rank order as _merged_items. Keep the first entry on equal
    # sequences, including deletes. A small overlay bounds both RAM and IPC.
    if len(reader._memtable) > _MAX_KEYS:
        raise _UnavailableError
    entries = reader._memtable.copy()
    remaining = _MAX_OVERLAY_BYTES - sum(len(k) + len(v) for k, (_, _, v) in entries.items())
    for level in sorted(reader._files):
        if level == primary:
            continue
        ordered = reader._disjoint_level_order(level) if level else None
        previous: tuple[bytes, int] | None = None
        for number in ordered or sorted(reader._files[level]):
            checkpoint()
            if ordered is None:
                previous = None
            for key, negative, _, kind, value in reader._table_stream(0, number):
                current = (key, negative)
                if previous is not None and current < previous:
                    raise _UnavailableError
                previous = current
                remaining -= len(key) + len(value) + 32
                if remaining < 0:
                    raise _UnavailableError
                if key not in entries or -negative > entries[key][0]:
                    entries[key] = (-negative, kind, value)
                    if len(entries) > _MAX_KEYS:
                        raise _UnavailableError
    if remaining < 0 or sum(map(len, entries)) > 2 * 1024 * 1024 or any(len(k) > 4096 for k in entries):
        raise _UnavailableError
    return entries


def _send(write: Callable[[bytes], None], groups: Iterable[tuple[bytes, ...]], workers: int, overlay: _Overlay) -> int:
    write(struct.pack("<8sII", _MAGIC, workers, len(overlay)))
    for key in overlay:
        write(_SIZE.pack(len(key)))
        write(key)
    count = 0
    for blocks in groups:
        size = sum(map(len, blocks))
        if size > 128 * 1024:
            raise _UnavailableError
        write(_SIZE.pack(size + 4 * len(blocks)))
        for block in blocks:
            write(_SIZE.pack(len(block)))
            write(block)
        count += len(blocks)
    write(_SIZE.pack(0))
    return count


def _receive(pipe: IO[bytes], count: int, overlay: _Overlay) -> Projection:
    with _helper_io():
        header = pipe.read(_HEADER.size)
    if len(header) != _HEADER.size:
        raise _UnavailableError
    magic, blocks, live, rows, size = _HEADER.unpack(header)
    if magic != _MAGIC or blocks != count or live > blocks * 1024 * 1024 // 11 or rows > 100_000 or size > 48 * 1024 * 1024:
        raise _UnavailableError
    with _helper_io():
        data = pipe.read(size)
        if len(data) != size or pipe.read(1):
            raise _UnavailableError
    items: list[tuple[bytes, bytes]] = []
    previous = None
    pos = 0
    for _ in range(rows):
        if pos + _ROW.size > size:
            raise _UnavailableError
        key_size, value_size, tail = _ROW.unpack_from(data, pos)
        pos += _ROW.size
        kind = tail & 255
        if kind > 1 or key_size > 4096 or value_size > 1024 * 1024 or pos + key_size + value_size > size:
            raise _UnavailableError
        key = data[pos : pos + key_size]
        pos += key_size
        value = data[pos : pos + value_size]
        pos += value_size
        if previous is not None and key <= previous:
            raise _UnavailableError
        previous = key
        if key in overlay:
            # Remove the primary contribution. Count the winner once below.
            live -= kind
            if tail >> 8 > overlay[key][0]:
                overlay[key] = (tail >> 8, kind, value)
        elif kind:
            items.append((key, value))
        else:
            raise _UnavailableError
    if pos != size or live < len(items):
        raise _UnavailableError
    for key, (_, kind, value) in overlay.items():
        if kind:
            live += 1
            items.append((key, value))
    items.sort()
    return live, items


def _submit[T](pool: futures.ThreadPoolExecutor, action: Callable[[], T]) -> futures.Future[T]:
    # Even on Python builds that inherit context, only the caller may run
    # the read observer. A worker only handles the pipes and response bytes.
    try:
        return pool.submit(Context().run, action)
    except (OSError, RuntimeError) as exc:
        raise _UnavailableError from exc


def _wait[T](job: futures.Future[T], deadline: float) -> T:
    # Include the time spent producing batches, even on completed writes.
    while True:
        checkpoint()
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise _UnavailableError
        if job.done():
            break
        futures.wait((job,), timeout=min(remaining, 0.1))
    with _helper_io():
        return job.result()


def _exchange[T](exe: Path, send: Callable[[Callable[[bytes], None]], int], receive: Callable[[IO[bytes], int], T]) -> T:
    """Keep the caller available for cancellation even on a stalled pipe."""
    with _helper_io():
        process = subprocess.Popen(
            [str(exe)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            cwd=exe.parent,
            env={k: os.environ[k] for k in ("SYSTEMROOT", "WINDIR") if k in os.environ},
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            bufsize=512 * 1024,
        )
    with process:
        pool = futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix="scan-pipe")
        try:
            stdin, stdout = process.stdin, process.stdout
            assert stdin is not None and stdout is not None
            deadline = time.monotonic() + _TIMEOUT
            pending: futures.Future[None] | None = None
            chunks: list[bytes] = []
            size = 0

            def write(data: bytes) -> None:
                # Retain immutable blocks by reference. At most one batch
                # is being prepared while the worker streams the previous one.
                nonlocal chunks, size, pending
                chunks.append(data)
                size += len(data)
                if size >= _BATCH_BYTES or len(chunks) >= _BATCH_CHUNKS:
                    if pending is not None:
                        _wait(pending, deadline)
                    batch, chunks, size = chunks, [], 0
                    pending = _submit(pool, lambda: stdin.writelines(batch))

            count = send(write)
            if pending is not None:
                _wait(pending, deadline)

            def finish() -> T:
                stdin.writelines(chunks)
                stdin.close()
                result = receive(stdout, count)
                if process.wait() != 0:
                    raise _UnavailableError
                return result

            result = _wait(_submit(pool, finish), deadline)
            checkpoint()
            return result
        except _UnavailableError:
            checkpoint()
            raise
        finally:
            if process.poll() is None:
                process.kill()
            # Killing the child unblocks the pipe. Join before closing its
            # streams, so neither the caller nor a retry races the worker.
            pool.shutdown(wait=True, cancel_futures=True)
            # Closing a buffered writer after killing the child can raise
            # BrokenPipeError. Never replace a CRC error or cancellation.
            if process.stdin is not None:
                with suppress(OSError):
                    process.stdin.close()


def _run(exe: Path, groups: Iterable[tuple[bytes, ...]], workers: int, overlay: _Overlay) -> Projection:
    return _exchange(exe, lambda write: _send(write, groups, workers, overlay), lambda pipe, count: _receive(pipe, count, overlay))


def try_scan(reader: db.ReadonlyLevelDbAdapter, token: db._ContentToken) -> Projection | None:
    if type(reader) is not db.ReadonlyLevelDbAdapter or not helper_enabled():
        return None
    workers = min(12, (getattr(os, "process_cpu_count", os.cpu_count)() or 1) - 1)
    primary = max((level for level, files in reader._files.items() if files), default=0)
    if not primary or workers < 2 or db._MAX_BLOCK_BYTES < 1024 * 1024:
        return None
    sizes = {number: size for number, _, size, *_ in token[2]}
    if sum(map(len, reader._files.values())) != len(sizes):
        return None
    size = sum(sizes[n] for n in reader._files[primary])
    if size < _MIN_LEVEL_BYTES or sum(sizes.values()) - size > _MAX_OVERLAY_BYTES:
        return None
    tables = reader._disjoint_level_order(primary)
    if not tables or not discovery_scan._slot.acquire(blocking=False):
        return None
    try:
        with _helper_io():
            exe = _executable()
        if exe is None:
            return None
        groups = (blocks for number in tables for blocks in discovery_scan._groups(reader._table(number)))
        projection = _run(exe, groups, workers, _overlay(reader, primary))
        record_player_scan("rust")
        return projection
    except _UnavailableError:
        record_player_scan("python_fallback")
        _LOGGER.debug("Native discovery unavailable, retrying in Python.")
        return None
    finally:
        discovery_scan._slot.release()
