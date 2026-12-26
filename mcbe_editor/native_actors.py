"""Bounded read-only actor projections from one merged database snapshot."""

from __future__ import annotations

import struct
from collections.abc import Callable, Sequence
from functools import partial
from typing import IO

from . import discovery_scan, nbt
from . import native_discovery as native
from .bedrock_nbt import LOAD_KWARGS
from .entities import ACTOR_PREFIX, entity_id, matches_entity_type
from .read_operation import checkpoint

_MAGIC = b"MCBEA001"
_MAP_MAGIC = b"MCBEV002"
_LONG_ID = b"\x04\x08\x00UniqueID"
_MIN_ACTORS = 512
_MIN_VILLAGERS = 64
_MAX_ACTORS = 32_768
_MAX_RECORD = 64 * 1024
_MAX_INPUT = 32 * 1024 * 1024
type _Items = Sequence[tuple[bytes, bytes]]


def _read_offsets(pipe: IO[bytes], count: int) -> bytes:
    if pipe.read(12) != _MAGIC + struct.pack("<I", count):
        raise native._UnavailableError
    data = pipe.read(count * 4)
    if len(data) != count * 4 or pipe.read(1):
        raise native._UnavailableError
    return data


def _read_rows(pipe: IO[bytes], count: int, *, input_bytes: int) -> bytes:
    if pipe.read(12) != _MAP_MAGIC + struct.pack("<I", count):
        raise native._UnavailableError
    # Each projection is at most as large as its original. A fixed upper
    # bound would allocate 32 MiB for even the smallest qualifying batch.
    limit = input_bytes + count * 8
    data = pipe.read(limit + 1)
    if len(data) > limit:
        raise native._UnavailableError
    return data


def _project(items: _Items, include: Callable[[bytes, bytes], bool], *, map_rows: bool = False) -> tuple[_Items, bytes]:
    minimum = _MIN_VILLAGERS if map_rows else _MIN_ACTORS
    if not native.helper_enabled() or len(items) < minimum:
        return (), b""
    if nbt.MAX_NODES < 16_384 or nbt.MAX_DEPTH < 64 or nbt.MAX_BYTES < _MAX_RECORD:
        return (), b""
    if LOAD_KWARGS.get("string_decoder") is not nbt.utf8_escape_decoder or not LOAD_KWARGS.get("little_endian") or LOAD_KWARGS.get("compressed"):
        return (), b""
    if not discovery_scan._slot.acquire(blocking=False):
        return (), b""
    try:
        with native._helper_io():
            exe = native._executable()
        if exe is None:
            return (), b""
        records: list[tuple[bytes, bytes]] = []
        remaining = _MAX_INPUT
        for i, (key, value) in enumerate(items):
            if i % 256 == 0:
                checkpoint()
            if not key.startswith(ACTOR_PREFIX) or len(value) > _MAX_RECORD or not include(key, value):
                continue
            if len(records) == _MAX_ACTORS or len(value) > remaining:
                break
            remaining -= len(value)
            records.append((key, value))
        if len(records) < minimum:
            return (), b""

        def send(write: Callable[[bytes], None]) -> int:
            write((_MAP_MAGIC if map_rows else _MAGIC) + struct.pack("<I", len(records)))
            for _, value in records:
                write(struct.pack("<I", len(value)))
                write(value)
            return len(records)

        receive = partial(_read_rows, input_bytes=_MAX_INPUT - remaining) if map_rows else _read_offsets
        return records, native._exchange(exe, send, receive)
    finally:
        discovery_scan._slot.release()


def _unique_id(value: bytes, pos: int) -> int:
    if pos < len(_LONG_ID) or pos + 8 > len(value) or value[pos - len(_LONG_ID) : pos] != _LONG_ID:
        raise native._UnavailableError
    return int(struct.unpack_from("<q", value, pos)[0])


def _actor_ids(items: _Items, include: Callable[[bytes, bytes], bool]) -> dict[bytes, int]:
    try:
        records, data = _project(items, include)
        identities: dict[bytes, int] = {}
        for i, (key, value) in enumerate(records):
            if i % 256 == 0:
                checkpoint()
            pos = struct.unpack_from("<I", data, i * 4)[0]
            if pos == 0:
                continue  # Not a fully validated ordinary actor. Use the Python codec.
            identities[key] = _unique_id(value, pos)
        return identities
    except native._UnavailableError:
        return {}


def other_actor_ids(items: _Items, identifiers: frozenset[str]) -> dict[bytes, int]:
    """Keep possible matches for the map. ASCII identifiers occur verbatim,
    since the Bedrock decoder inserts a non-ASCII character for escaped bytes.
    """
    if not identifiers or not all(name.isascii() for name in identifiers):
        return {}
    markers = tuple(name.encode("ascii") for name in identifiers)
    return _actor_ids(items, lambda key, value: not any(marker in value for marker in markers))


def unselected_actor_ids(items: _Items, selected_ids: frozenset[str]) -> dict[bytes, int]:
    """Preserve global duplicate detection without decoding unrelated actors twice."""
    return _actor_ids(items, lambda key, value: entity_id(key) not in selected_ids)


def villager_map_roots(items: _Items, identifiers: frozenset[str]) -> dict[bytes, nbt.NamedTag]:
    """List rows only. Never use these reduced tags for details or change plans."""
    if not identifiers or not all(name.isascii() for name in identifiers):
        return {}
    markers = tuple(name.encode("ascii") for name in identifiers)
    try:
        records, data = _project(items, lambda key, value: any(marker in value for marker in markers), map_rows=True)
        roots: dict[bytes, nbt.NamedTag] = {}
        cursor = 0
        for i, (key, value) in enumerate(records):
            if i % 32 == 0:
                checkpoint()
            if cursor + 8 > len(data):
                raise native._UnavailableError
            pos, size = struct.unpack_from("<II", data, cursor)
            cursor += 8
            if size == pos == 0:
                continue  # Unsupported input. The caller reads the original bytes.
            if not 0 < size <= len(value) or cursor + size > len(data):
                raise native._UnavailableError
            uid = _unique_id(value, pos)
            root = nbt.load(data[cursor : cursor + size], **LOAD_KWARGS)
            cursor += size
            if not isinstance(root.tag, nbt.CompoundTag) or not isinstance(root.tag.get("UniqueID"), nbt.LongTag) or root.tag["UniqueID"].py_data != uid:
                raise native._UnavailableError
            # A marker in e.g. a name is not an entity type. Do not retain
            # unbounded decoded inventories for incidental matches. The
            # regular scan still checks their original IDs for collisions.
            if matches_entity_type(root.tag, identifiers):
                roots[key] = root
        if cursor != len(data):
            raise native._UnavailableError
        return roots
    except (native._UnavailableError, nbt.NBTError, TypeError, OverflowError):
        return {}
