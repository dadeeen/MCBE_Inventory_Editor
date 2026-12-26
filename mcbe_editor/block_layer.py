"""Indexed first block layer for read-only map and chest lookups."""

from __future__ import annotations

import struct
from collections.abc import Callable
from dataclasses import dataclass
from functools import lru_cache

from . import nbt
from .mount_block_probe import TAG_COMPOUND, _storage_word_shape, _subchunk_block_index, _subchunk_storage_header_offset


@dataclass(slots=True)
class BlockLayer:
    section_y: int
    bits: int
    per_word: int
    words: tuple[int, ...]
    names: list[str]
    states: list[dict[str, int | str] | None]

    def _index(self, x: int, y: int, z: int) -> int | None:
        if y // 16 != self.section_y:
            return None
        if not self.bits:
            return 0
        word, slot = divmod(_subchunk_block_index(x & 15, y & 15, z & 15), self.per_word)
        index = (self.words[word] >> (slot * self.bits)) & ((1 << self.bits) - 1)
        return index if index < len(self.names) else None

    def name(self, x: int, y: int, z: int) -> str | None:
        index = self._index(x, y, z)
        return None if index is None else self.names[index]

    def state(self, x: int, y: int, z: int) -> dict[str, int | str] | None:
        index = self._index(x, y, z)
        return None if index is None else self.states[index]


def read_layer(raw: bytes | None, section_y: int) -> BlockLayer | None:
    """Decode the disk palette once, without interpreting waterlogged layers as blocks."""
    if not raw or len(raw) > 1024 * 1024 or raw[0] not in (8, 9):
        return None
    header, stored_y, _ = _subchunk_storage_header_offset(raw)
    if header is None or not 1 <= raw[1] <= 8 or (stored_y is not None and stored_y != section_y):
        return None
    bits = raw[header] >> 1
    if raw[header] & 1 or bits not in (0, 1, 2, 3, 4, 5, 6, 8, 16):
        return None
    per_word, word_count = _storage_word_shape(bits)
    assert word_count is not None
    start = header + 1
    offset = start + 4 * word_count
    if offset + 4 > len(raw):
        return None
    # Zero-bit layers can start with the compound itself or an explicit count of one.
    implicit = not bits and raw[offset] == TAG_COMPOUND
    count = 1 if implicit else struct.unpack_from("<i", raw, offset)[0]
    if not 1 <= count <= min(1 << bits, 4096):
        return None
    if not implicit:
        offset += 4
    names, states = [], []
    try:
        roots = nbt.iter_bedrock_roots(raw[offset:], root_fields=frozenset({"name", "states"}))
        for _index in range(count):
            entry = next(roots).tag
            if not isinstance(entry, nbt.CompoundTag) or not isinstance(entry.get("name"), nbt.StringTag):
                return None
            names.append(entry["name"].py_data)
            props = entry.get("states")
            states.append(
                {k: v.py_data for k, v in props.items() if isinstance(v, (nbt.ByteTag, nbt.IntTag, nbt.StringTag))}
                if isinstance(props, nbt.CompoundTag)
                else None
            )
    except (nbt.NBTError, StopIteration, TypeError, OverflowError):
        return None
    words = struct.unpack_from(f"<{word_count}I", raw, start)
    return BlockLayer(section_y, bits, per_word or 1, words, names, states)


# Match native/scan/src/terrain.rs. These are visible materials, not a
# structure detector. A natural stone, log or patch of sand is not a house.
_WATER = {"water", "flowing_water", "seagrass", "kelp", "bubble_column"}
_BUILT = {
    "brick_block",
    "stonebrick",
    "glass",
    "glass_pane",
    "planks",
    "bookshelf",
    "crafting_table",
    "chest",
    "furnace",
    "barrel",
    "polished_andesite",
    "polished_diorite",
}
_BUILT_SUFFIXES = ("_planks", "_stairs", "_slab", "_bricks", "_concrete", "_glass", "_tiles", "_wall")
_MATERIAL_HINTS = tuple(name.encode("ascii") for name in (*sorted(_WATER | _BUILT), *_BUILT_SUFFIXES))


@lru_cache(maxsize=256)
def _material(name: str) -> int:
    if not name.startswith("minecraft:"):
        return 0
    block = name[10:]
    if block in _WATER:
        return 1
    return 2 if block in _BUILT or block.endswith(_BUILT_SUFFIXES) else 0


def surface_counts(heights: tuple[int, ...], section_data: Callable[[int], bytes | None]) -> bytes:
    """Count water and building materials at the same two heights as the detail map."""
    sections = {y // 16 for h in set(heights) if 1 <= h <= 384 for y in (h - 64, h - 65) if y <= 319}
    raw = {s: section_data(s) for s in sections}
    # Skip dry chunks cheaply. A match only warrants decoding the real first
    # layer, including any non-material blocks above a possible river or roof.
    if not any(hint in data for data in raw.values() if data for hint in _MATERIAL_HINTS):
        return bytes(34)
    layers = {s: read_layer(data, s) for s, data in raw.items()}
    counts = bytearray(34)
    for i, height in enumerate(heights):
        if not 1 <= height <= 384:
            continue
        for y in (height - 64, height - 65):
            if y > 319:
                continue
            layer = layers[y // 16]
            name = layer.name(i % 16, y, i // 16) if layer else None
            if name is None or name in ("minecraft:air", "minecraft:invisible_bedrock"):
                continue
            kind = _material(name)
            if kind:
                counts[(kind - 1) * 17 + 1 + i // 64 * 4 + i % 16 // 4] += 1
            break
    counts[0] = min(255, sum(counts[1:17]))
    counts[17] = min(255, sum(counts[18:]))
    return bytes(counts)
