"""Optional read-only projection of a large disjoint level for world scans.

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
from bisect import bisect_left
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager, suppress
from contextvars import Context
from pathlib import Path
from typing import IO

from . import discovery_scan
from . import leveldb_readonly as db
from .block_layer import surface_counts
from .path_safety import is_linklike
from .read_operation import checkpoint, record_player_scan

_LOGGER = logging.getLogger(__name__)
_MIN_LEVEL_BYTES = 96 * 1024 * 1024
_MIN_TERRAIN_BYTES = 2 * 1024 * 1024  # even compact levels can hold thousands of surface palettes
_MAX_OVERLAY_BYTES = 16 * 1024 * 1024
_MAX_KEYS = 32768
_TIMEOUT = 20
_BATCH_BYTES = 2 * 1024 * 1024
_BATCH_CHUNKS = 4096
_MAGIC = b"MCBES001"
# A separate request and reply prevents older directory-only helpers from
# silently reporting that a world has no block entities.
_STORAGE_MAGIC = b"MCBEB001"
_TERRAIN_MAGIC = b"MCBET002"
TERRAIN_SAMPLE_SIZE = 51  # 17 height means, 17 water counts, 17 building material counts
_HEADER = struct.Struct("<8sQQII")
_ROW = struct.Struct("<IIQ")
_SIZE = struct.Struct("<I")
_ROOT = Path(__file__).resolve().parents[1]
# Sequence, type, value and whether the projected level precedes this
# entry in the ordinary reader's merge order for equal sequences.
type _Overlay = dict[bytes, tuple[int, int, bytes, bool]]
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


def is_block_entity_key(key: bytes) -> bool:
    return len(key) in (9, 13) and key[-1] == 0x31


def is_terrain_key(key: bytes) -> bool:
    return len(key) == 9 and key[-1] == 0x2B


def terrain_sample(value: bytes, section_data: Callable[[int], bytes | None] | None = None) -> bytes:
    """Mirror the native chunk and sixteen Z-major 4×4 cells."""
    if len(value) < 512:
        return bytes(TERRAIN_SAMPLE_SIZE)
    heights = struct.unpack_from("<256H", value)
    sums = [0] * 16
    counts = [0] * 16
    for i, height in enumerate(heights):
        if 1 <= height <= 384:
            cell = i // 64 * 4 + i % 16 // 4
            sums[cell] += height
            counts[cell] += 1
    sums.insert(0, sum(sums))
    counts.insert(0, sum(counts))
    means = bytes(min(255, (total + n // 2) // n) if n else 0 for total, n in zip(sums, counts, strict=True))
    return means + (surface_counts(heights, section_data) if section_data and means[0] else bytes(34))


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
    entries: _Overlay = {key: (seq, kind, value, False) for key, (seq, kind, value) in reader._memtable.items()}
    remaining = _MAX_OVERLAY_BYTES - sum(len(k) + len(v) for k, (_, _, v, _) in entries.items())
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
                    entries[key] = (-negative, kind, value, level > primary)
                    if len(entries) > _MAX_KEYS:
                        raise _UnavailableError
    if remaining < 0 or sum(map(len, entries)) > 2 * 1024 * 1024 or any(len(k) > 4096 for k in entries):
        raise _UnavailableError
    return entries


def _send(write: Callable[[bytes], None], groups: Iterable[tuple[bytes, ...]], workers: int, overlay: _Overlay, magic: bytes) -> int:
    write(struct.pack("<8sII", magic, workers, len(overlay)))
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


def _receive(pipe: IO[bytes], count: int, overlay: _Overlay, expected_magic: bytes = _MAGIC) -> Projection:
    with _helper_io():
        header = pipe.read(_HEADER.size)
    if len(header) != _HEADER.size:
        raise _UnavailableError
    magic, blocks, live, rows, size = _HEADER.unpack(header)
    limit = 500_000 if expected_magic == _TERRAIN_MAGIC else 100_000
    if magic != expected_magic or blocks != count or live > blocks * 1024 * 1024 // 11 or rows > limit or size > 48 * 1024 * 1024:
        raise _UnavailableError
    with _helper_io():
        data = pipe.read(size)
        if len(data) != size or pipe.read(1):
            raise _UnavailableError
    match_key = is_terrain_key if magic == _TERRAIN_MAGIC else is_block_entity_key if magic == _STORAGE_MAGIC else None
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
        selected = kind and (match_key is None or match_key(key))
        if magic == _TERRAIN_MAGIC and value_size != (TERRAIN_SAMPLE_SIZE if selected else 0):
            raise _UnavailableError
        if key in overlay:
            # Keep only winning overlay records, with their original bytes.
            seq, _, _, primary_first = overlay[key]
            if tail >> 8 > seq or (tail >> 8 == seq and primary_first):
                del overlay[key]
            else:
                live -= kind
                continue
        elif not selected:
            raise _UnavailableError
        if selected:
            items.append((key, value))
    if pos != size or live < len(items):
        raise _UnavailableError
    for key, (_, kind, value, _) in overlay.items():
        if kind:
            live += 1
            if match_key is None or match_key(key):
                items.append((key, terrain_sample(value) if magic == _TERRAIN_MAGIC else value))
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


def _run(exe: Path, groups: Iterable[tuple[bytes, ...]], workers: int, overlay: _Overlay, magic: bytes = _MAGIC) -> Projection:
    return _exchange(exe, lambda write: _send(write, groups, workers, overlay, magic), lambda pipe, count: _receive(pipe, count, overlay, magic))


def _refresh_surfaces(reader: db.ReadonlyLevelDbAdapter, primary: int, tables: list[int], overlay: _Overlay, rows: list[tuple[bytes, bytes]]) -> None:
    # Heights and sections can come from different files. Use the same
    # sequence and tie order as the scan, even for an older level-0 record.
    touched = {k[:8] for k in overlay if is_terrain_key(k) or (len(k) == 10 and k[8] == 0x2F)}
    if not touched:
        return
    ranges = reader._files[primary]
    ends = [db._split_internal_key(ranges[n][1])[0] for n in tables]

    def lookup(key: bytes) -> bytes | None:
        if key in overlay:
            _, kind, data, _ = overlay[key]
            return data if kind else None
        for i in range(bisect_left(ends, key), len(tables)):
            number = tables[i]
            if db._split_internal_key(ranges[number][0])[0] > key:
                break
            entry = reader._table(number).get(key)
            if entry is not None:
                return entry[2] if entry[1] else None
        return None

    for i, (key, sample) in enumerate(rows):
        if sample[0] and key[:8] in touched:
            checkpoint()
            raw = lookup(key)
            if raw is None:
                raise _UnavailableError
            rows[i] = key, terrain_sample(raw, lambda y, base=key[:8]: lookup(base + b"/" + bytes([y & 255])))


def _acquire_slot(*, wait: bool) -> bool:
    if discovery_scan._slot.acquire(blocking=False):
        return True
    # A short scan of another world can otherwise trigger a full Python
    # terrain scan. Allow up to one second, checking for cancellation.
    if wait:
        for _ in range(20):
            checkpoint()
            if discovery_scan._slot.acquire(timeout=0.05):
                return True
    return False


def try_scan(
    reader: db.ReadonlyLevelDbAdapter, token: db._ContentToken, *, for_players: bool = True, for_storage: bool = False, for_terrain: bool = False
) -> Projection | None:
    if type(reader) is not db.ReadonlyLevelDbAdapter or reader._closed or not helper_enabled():
        return None
    workers = min(12, (getattr(os, "process_cpu_count", os.cpu_count)() or 1) - 1)
    if workers < 2 or db._MAX_BLOCK_BYTES < 1024 * 1024:
        return None
    sizes = {number: size for number, _, size, *_ in token[2]}
    if sum(map(len, reader._files.values())) != len(sizes):
        return None
    size, primary = max(
        ((sum(sizes[n] for n in files), level) for level, files in reader._files.items() if level > 0),
        default=(0, 0),
    )
    minimum = _MIN_TERRAIN_BYTES if for_terrain else _MIN_LEVEL_BYTES
    if size < minimum or sum(sizes.values()) - size > _MAX_OVERLAY_BYTES:
        return None
    tables = reader._disjoint_level_order(primary)
    if not tables or not _acquire_slot(wait=for_terrain and size >= _MIN_LEVEL_BYTES):
        return None
    magic = _TERRAIN_MAGIC if for_terrain else _STORAGE_MAGIC if for_storage else _MAGIC
    try:
        with _helper_io():
            exe = _executable()
        if exe is None:
            return None
        groups = (blocks for number in tables for blocks in discovery_scan._groups(reader._table(number)))
        overlay = _overlay(reader, primary)
        projection = _run(exe, groups, workers, overlay, magic)
        if magic == _TERRAIN_MAGIC and overlay:
            _refresh_surfaces(reader, primary, tables, overlay, projection[1])
        if for_players and magic == _MAGIC:
            record_player_scan("rust")
        return projection
    except _UnavailableError:
        if for_players and magic == _MAGIC:
            record_player_scan("python_fallback")
        _LOGGER.debug("Native discovery unavailable, retrying in Python.")
        return None
    finally:
        discovery_scan._slot.release()
