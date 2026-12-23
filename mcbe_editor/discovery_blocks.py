"""Stateless filters for the player scan. Workers receive only checked SST bytes."""

from __future__ import annotations

import warnings

from .entities import may_contain_entities

type ProjectedEntry = tuple[bytes, int, int, int, bytes | None]

_BLOCK_LIMIT = 1024 * 1024
_RESULT_LIMIT = 2 * 1024 * 1024


def looks_like_player_key(key: bytes) -> bool:
    # Covers both local aliases and player_ prefixes as well as embedded markers.
    return b"player" in key.lower()


def may_contain_inventory(value: bytes) -> bool:
    # A single-byte search cheaply skips large terrain values that happen
    # to start with 0x0a. Both accepted inventory names contain this byte.
    return bool(value) and value[0] == 10 and b"v" in value and b"Inventory" in value


def project_blocks(blocks: tuple[bytes, ...], rank: int, block_limit: int) -> list[ProjectedEntry] | None:
    """Keep all versions for merging, but avoid transferring terrain payloads.

    The reader checks CRCs before dispatch. The optional native CRC extension
    can be unavailable in subinterpreters and isn't used by the decoder here.
    Do not import players or services here: they initialize the item catalog.
    """
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", category=RuntimeWarning, module="google_crc32c")
        from . import leveldb_readonly as db

    remaining = _RESULT_LIMIT
    rows: list[ProjectedEntry] = []
    try:
        for raw in blocks:
            block = db._decode_checked_block(raw, min(block_limit, _BLOCK_LIMIT))
            for internal, value in db._iter_block_entries(block):
                key, sequence, kind = db._split_internal_key(internal)
                keep = may_contain_entities(key) or looks_like_player_key(key) or may_contain_inventory(value)
                remaining -= 256 + len(key) + (len(value) if keep else 0)
                if remaining < 0:
                    return None
                rows.append((key, -sequence, rank, kind, value if keep else None))
    except db.CorruptDatabaseError:
        # A speculative limit or format error is resolved on the normal
        # reader, in stream order and with its original checks and limits.
        return None
    return rows
