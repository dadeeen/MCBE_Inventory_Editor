"""Optional map-only validation of already buffered non-villager NBT records."""

from __future__ import annotations

import os
import struct
from collections.abc import Callable
from typing import IO

from . import discovery_scan, nbt
from . import native_discovery as native
from .bedrock_nbt import LOAD_KWARGS
from .entities import ACTOR_PREFIX
from .read_operation import checkpoint

_MAGIC = b"MCBEA001"
_LONG_ID = b"\x04\x08\x00UniqueID"
_MIN_ACTORS = 512
_MAX_ACTORS = 32_768
_MAX_RECORD = 64 * 1024
_MAX_INPUT = 32 * 1024 * 1024
type _Items = tuple[tuple[bytes, bytes], ...]


def _read_offsets(pipe: IO[bytes], count: int) -> bytes:
    if pipe.read(12) != _MAGIC + struct.pack("<I", count):
        raise native._UnavailableError
    data = pipe.read(count * 4)
    if len(data) != count * 4 or pipe.read(1):
        raise native._UnavailableError
    return data


def other_actor_ids(items: _Items, identifiers: frozenset[str]) -> dict[bytes, int]:
    """Keep all possible matches and unusual records on the normal Python path.

    Only the read-only directory passes an immutable, token-matched subset.
    A matching ASCII identifier necessarily occurs verbatim in the payload.
    Escaping invalid bytes in Bedrock strings inserts a non-ASCII character.
    """
    if os.environ.get("MCBE_NATIVE_SCAN") == "0" or len(items) < _MIN_ACTORS or not identifiers:
        return {}
    if nbt.MAX_NODES < 16_384 or nbt.MAX_DEPTH < 64 or nbt.MAX_BYTES < _MAX_RECORD:
        return {}
    if LOAD_KWARGS.get("string_decoder") is not nbt.utf8_escape_decoder or not all(name.isascii() for name in identifiers):
        return {}
    if not discovery_scan._slot.acquire(blocking=False):
        return {}
    try:
        with native._helper_io():
            exe = native._executable()
        if exe is None:
            return {}
        markers = tuple(name.encode("utf-8") for name in identifiers)
        records: list[tuple[bytes, bytes]] = []
        remaining = _MAX_INPUT
        for i, (key, value) in enumerate(items):
            if i % 256 == 0:
                checkpoint()
            if not key.startswith(ACTOR_PREFIX) or len(value) > _MAX_RECORD or any(marker in value for marker in markers):
                continue
            if len(records) == _MAX_ACTORS or len(value) > remaining:
                break
            remaining -= len(value)
            records.append((key, value))
        if len(records) < _MIN_ACTORS:
            return {}

        def send(write: Callable[[bytes], None]) -> int:
            write(_MAGIC + struct.pack("<I", len(records)))
            for _, value in records:
                write(struct.pack("<I", len(value)))
                write(value)
            return len(records)

        data = native._exchange(exe, send, _read_offsets)
        identities: dict[bytes, int] = {}
        for i, (key, value) in enumerate(records):
            if i % 256 == 0:
                checkpoint()
            pos = struct.unpack_from("<I", data, i * 4)[0]
            if pos == 0:
                continue  # Not a fully validated ordinary actor. Use the Python codec.
            if pos < len(_LONG_ID) or pos + 8 > len(value) or value[pos - len(_LONG_ID) : pos] != _LONG_ID:
                raise native._UnavailableError
            identities[key] = struct.unpack_from("<q", value, pos)[0]
        return identities
    except native._UnavailableError:
        return {}
    finally:
        discovery_scan._slot.release()
