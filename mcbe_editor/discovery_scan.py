"""Bounded read-ahead for a large, non-overlapping LevelDB table stream."""

from __future__ import annotations

import concurrent.futures as futures
import logging
import os
import sys
import threading
from collections import deque
from collections.abc import Generator, Iterator

from . import leveldb_readonly as db
from .discovery_blocks import ProjectedEntry, project_blocks
from .read_operation import checkpoint

LOGGER = logging.getLogger(__name__)
_MIN_LEVEL_BYTES = 96 * 1024 * 1024
_READ_AHEAD_BYTES = 1024 * 1024
_GROUP_BYTES = 128 * 1024
_GROUP_BLOCKS = 16
_MAX_PENDING = 6
_slot = threading.Lock()
_pool_factory = getattr(futures, "InterpreterPoolExecutor", None)


def _groups(table: db._Table) -> Iterator[tuple[bytes, ...]]:
    """Keep handles, file limits and checksum checks in the owning reader."""
    index = table._load_index()
    data = b""
    base = 0
    start = 0
    while start < len(index):
        checkpoint()
        if table._closed:
            raise RuntimeError("Datenbank ist geschlossen.")
        _, offset, size = index[start]
        end = offset + size + 5
        stop = start + 1
        while stop < len(index) and stop - start < _GROUP_BLOCKS:
            _, next_offset, next_size = index[stop]
            if next_offset != end or end + next_size + 5 - offset > _GROUP_BYTES:
                break
            end += next_size + 5
            stop += 1
        # Amortize seek/read across groups without changing worker batches,
        # checksum validation or the cancellation points between groups.
        if offset < base or end > base + len(data):
            base = offset
            ahead = min(_READ_AHEAD_BYTES, table._size - base, db._MAX_BLOCK_BYTES + 5)
            data = table._read_at(base, max(end - base, ahead))
        # A tuple of bytes can be shared directly with another interpreter.
        blocks = tuple(data[pos - base : pos - base + length + 5] for _, pos, length in index[start:stop])
        for raw in blocks:
            db._validate_block(raw)
        yield blocks
        start = stop


def _projected_stream(reader: db.ReadonlyLevelDbAdapter, rank: int, numbers: tuple[int, ...], pool: futures.Executor) -> Iterator[ProjectedEntry]:
    pending: deque[tuple[tuple[bytes, ...], futures.Future[list[ProjectedEntry] | None] | None]] = deque()
    enabled = True

    def consume() -> Iterator[ProjectedEntry]:
        nonlocal enabled
        blocks, future = pending.popleft()
        rows = None
        if future is not None:
            try:
                rows = future.result()
            except Exception:
                # Only a failure to obtain worker output can disable read-ahead.
                # Never catch exceptions from the reader or its checkpoints.
                enabled = False
                LOGGER.debug("Discovery worker unavailable, decoding locally.", exc_info=True)
        checkpoint()
        if rows is not None:
            for row in rows:
                if reader._closed:
                    raise RuntimeError("Datenbank ist geschlossen.")
                yield row
            return
        for raw in blocks:
            checkpoint()
            if reader._closed:
                raise RuntimeError("Datenbank ist geschlossen.")
            for internal, value in db._iter_block_entries(db._decompress_block(raw)):
                key, sequence, kind = db._split_internal_key(internal)
                yield key, -sequence, rank, kind, value

    for number in numbers:
        for blocks in _groups(reader._table(number)):
            # Never queue an unusually large block, even on a suspended stream.
            if not enabled or len(blocks[0]) > _GROUP_BYTES:
                while pending:
                    yield from consume()
                pending.append((blocks, None))
                yield from consume()
                continue
            try:
                future = pool.submit(project_blocks, blocks, rank, db._MAX_BLOCK_BYTES)
            except Exception:
                enabled = False
                future = None
                LOGGER.debug("Discovery submission unavailable, decoding locally.", exc_info=True)
            pending.append((blocks, future))
            if len(pending) >= _MAX_PENDING:
                yield from consume()
    while pending:
        yield from consume()


def player_scan_items(reader: db.ReadonlyLevelDbAdapter, token: db._ContentToken) -> Generator[tuple[bytes, bytes | None], None, None]:
    """Only for discovery. A None payload is a non-candidate, still counted after the merge."""
    if _pool_factory is None or getattr(sys, "frozen", False) or type(reader) is not db.ReadonlyLevelDbAdapter:
        yield from reader.iter_items()
        return
    workers = min(4, (getattr(os, "process_cpu_count", os.cpu_count)() or 1) - 1)
    sizes = {number: size for number, _, size, *_ in token[2]}
    # An ambiguous manifest must not give multiple streams their own queue.
    if sum(map(len, reader._files.values())) != len(sizes):
        yield from reader.iter_items()
        return
    level_size, level = max(
        ((sum(sizes[n] for n in files), level) for level, files in reader._files.items() if level > 0),
        default=(0, 0),
    )
    ordered = reader._disjoint_level_order(level) if level_size >= _MIN_LEVEL_BYTES and workers >= 2 else None
    if not ordered or not _slot.acquire(blocking=False):
        yield from reader.iter_items()
        return

    try:
        try:
            pool = _pool_factory(max_workers=workers)
        except Exception:
            LOGGER.debug("Discovery pool unavailable, scanning locally.", exc_info=True)
            yield from reader.iter_items()
            return

        # One stream owns the bounded queue. Other levels, overlapping tables
        # and the WAL retain their original ordering and exact values.
        selected = tuple(ordered)

        def table_stream(rank: int, *numbers: int) -> Iterator[ProjectedEntry]:
            if numbers == selected:
                yield from _projected_stream(reader, rank, numbers, pool)
            else:
                yield from reader._table_stream(rank, *numbers)

        try:
            yield from reader._merged_items(table_stream)
        finally:
            pool.shutdown(wait=True, cancel_futures=True)
    finally:
        _slot.release()
