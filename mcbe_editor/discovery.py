"""Share one complete, bounded subset of a read-only scan between views."""

from __future__ import annotations

import threading
from collections.abc import Iterator
from dataclasses import dataclass

from . import native_discovery
from .discovery_blocks import looks_like_player_key
from .discovery_scan import player_scan_items
from .entities import may_contain_entities
from .leveldb_readonly import ReadonlyLevelDbAdapter, _ContentToken
from .players import _looks_like_unknown_player_candidate
from .read_operation import checkpoint

_MAX_RECORDS = 100_000
_MAX_BYTES = 48 * 1024 * 1024
_Item = tuple[bytes, bytes]


@dataclass(frozen=True)
class _Subset:
    token: tuple[object, ...]
    for_players: bool
    total: int
    items: tuple[_Item, ...]


def _player_candidate(key: bytes, value: bytes) -> bool:
    # Leave classification, the fallback limit and position reads to the
    # player scanner, in the same order as the original merged stream.
    return looks_like_player_key(key) or _looks_like_unknown_player_candidate(value)


class DiscoveryReader:
    """Only for directory misses. Direct lookups always use the new reader."""

    def __init__(self, db: ReadonlyLevelDbAdapter, token: _ContentToken, for_players: bool, source: _Subset | None):
        self._db = db
        self._token = token
        self._for_players = for_players
        self.source = source
        self._scan = player_scan_items(db, token) if for_players and source is None else None
        self.captured: _Subset | None = None
        self.scanned_records = 0

    def close(self) -> None:
        # A cancelled caller may retain the traceback and the outer iterator.
        # Release the pool now, independently of generator garbage collection.
        if self._scan is not None:
            self._scan.close()

    def get(self, key: bytes) -> bytes:
        return self._db.get(key)

    def iter_items(self) -> Iterator[_Item]:
        if self.source is not None:
            yield from self.source.items
            return

        # Observe live records after WAL/table merging and deletion handling.
        # Keep the other view's input, never a DB handle or parsed NBT tree.
        items: list[_Item] | None = []
        remaining = _MAX_BYTES
        native = native_discovery.try_scan(self._db, self._token) if self._scan is not None else None
        stream: Iterator[tuple[bytes, bytes | None]] = self._scan if self._scan is not None else self._db.iter_items()
        if native is not None:
            self.scanned_records = native[0]
            checkpoint(current=self.scanned_records)
            stream = iter(native[1])
        for count, (key, value) in enumerate(stream, 1):
            if native is None:
                self.scanned_records = count
            if self._db._closed:
                raise RuntimeError("Datenbank ist geschlossen.")
            if value is None:
                if self.scanned_records % 256 == 0:
                    checkpoint(current=self.scanned_records)
                continue
            yield key, value
            if items is None:
                continue
            keep = may_contain_entities(key) if self._for_players else _player_candidate(key, value)
            if keep:
                remaining -= len(key) + len(value) + 192  # bytes objects, tuple and container slots
                if remaining < 0 or len(items) >= _MAX_RECORDS:
                    items = None
                    continue
                items.append((key, value))
        if native is not None:
            # Commit the full count even for empty projections. Include the
            # phase to recheck cancellation before caching a fast response.
            checkpoint("scanning", current=self.scanned_records)
        if items is not None:
            self.captured = _Subset(self._token, not self._for_players, self.scanned_records, tuple(items))


class DiscoveryCache:
    """One single-use slot across worlds. Callers verify the token again before publication."""

    def __init__(self) -> None:
        self._guard = threading.Lock()
        self._subset: _Subset | None = None

    def reader(self, db: ReadonlyLevelDbAdapter, token: _ContentToken | None, *, for_players: bool) -> ReadonlyLevelDbAdapter | DiscoveryReader:
        # In particular, never wrap a LevelDbWriter (a subclass of the reader).
        if token is None or type(db) is not ReadonlyLevelDbAdapter:
            return db
        with self._guard:
            source = self._subset
            if source is not None and source.for_players == for_players and source.token == token:
                self._subset = None
            else:
                source = None
        return DiscoveryReader(db, token, for_players, source)

    def publish(self, reader: object) -> None:
        if isinstance(reader, DiscoveryReader) and reader.captured is not None:
            with self._guard:
                self._subset = reader.captured
