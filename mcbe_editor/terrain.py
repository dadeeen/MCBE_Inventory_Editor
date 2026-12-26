"""Bounded, read-only overhead map for a visible Overworld rectangle."""

from __future__ import annotations

import base64
import struct
from array import array
from collections.abc import Iterator
from functools import lru_cache
from typing import Any

from . import native_discovery
from .block_icon_renderer import encode_rgba_png
from .block_layer import BlockLayer, read_layer
from .i18n import t
from .leveldb_readonly import ReadonlyLevelDbAdapter, WorldChangedWhileReadingError
from .mount_block_probe import _get_optional
from .read_operation import checkpoint

MAX_SIDE = 16  # chunks, at most 256 × 256 block pixels per request
MAX_PIXELS = 512  # longest side of a relief image
MAX_CHUNK = 2_000_000
_MAX_CHUNKS = 500_000
_MAX_TILES = 32_768
_TILE = 32  # chunks per side
_SAMPLE = struct.Struct(f"BB{native_discovery.TERRAIN_SAMPLE_SIZE}s")
type _Tiles = dict[tuple[int, int], bytearray]
# One immutable snapshot shared by both maps. Never retain a DB handle or raw NBT.
_tile_cache: tuple[object, _Tiles | None] | None = None


def _tiles(db: Any) -> _Tiles | None:
    global _tile_cache
    token = db.content_token() if type(db) is ReadonlyLevelDbAdapter else None
    cached = _tile_cache
    if token is not None and cached and cached[0] == token:
        return cached[1]
    native = native_discovery.try_scan(db, token, for_terrain=True) if token is not None else None
    tiles = _build_tiles(db, native)
    if token is not None:
        checkpoint()
        if db.content_token() != token:
            raise WorldChangedWhileReadingError(token[0])
        _tile_cache = (token, tiles)
    return tiles


def _python_samples(db: Any) -> Iterator[tuple[bytes, bytes]]:
    # The merged iterator is sorted by raw key. Data3D (+) precedes its
    # sections (/), including negative Y sections stored after positive Y.
    key = raw = b""
    sections: dict[int, bytes] = {}
    for i, (k, value) in enumerate(db.iter_items()):
        if i % 1024 == 0:
            checkpoint()
        if native_discovery.is_terrain_key(k):
            if key:
                yield key, native_discovery.terrain_sample(raw, sections.get)
            key, raw = k, value
            sections.clear()
        elif len(k) == 10 and k[8] == 0x2F and k[:8] == key[:8] and len(value) <= 1024 * 1024:
            section = k[9] if k[9] < 128 else k[9] - 256
            if -4 <= section <= 19:
                sections[section] = value
    if key:
        yield key, native_discovery.terrain_sample(raw, sections.get)


def _build_tiles(db: Any, native: native_discovery.Projection | None) -> _Tiles | None:
    records = native[1] if native is not None else _python_samples(db)
    tiles: _Tiles = {}
    count = 0
    for i, (key, sample) in enumerate(records):
        if i % 1024 == 0:
            checkpoint()
        x, z = struct.unpack_from("<ii", key)
        if max(abs(x), abs(z)) > MAX_CHUNK:
            continue
        if not sample[0]:
            continue
        tile = (x // _TILE, z // _TILE)
        if tile not in tiles:
            tiles[tile] = bytearray()
        count += 1
        if count > _MAX_CHUNKS or len(tiles) > _MAX_TILES:
            # Remember a deterministic limit for this snapshot, never a partial
            # map. Panning must not restart an expensive scan of the same world.
            return None
        tiles[tile].extend(_SAMPLE.pack(x % _TILE, z % _TILE, sample))
    return tiles


# Elevation alone cannot distinguish low ground from a lake.
def _tint(h: int) -> bytes:
    if h == 0:
        return bytes(4)
    stops = (
        (1, (67, 87, 67)),
        (127, (126, 153, 97)),
        (128, (159, 178, 103)),
        (142, (71, 125, 75)),
        (167, (121, 142, 95)),
        (199, (158, 143, 116)),
        (255, (235, 239, 240)),
    )
    for (lo, a), (hi, b) in zip(stops, stops[1:], strict=False):
        if h <= hi:
            return bytes(round(x + (y - x) * (h - lo) / (hi - lo)) for x, y in zip(a, b, strict=True)) + b"\xff"
    raise AssertionError(h)


_RELIEF = tuple(_tint(h) for h in range(256))
_WATER = bytes((51, 126, 179, 255))
_BUILDING = bytes((202, 139, 90, 255))


def _surface_color(height: int, water: int, built: int, step: int, chunks: int = 1) -> bytes:
    # Keep narrow channels and small roofs visible without magnifying one
    # isolated block into a whole river or village at distant zooms.
    if step == 4:
        water_min, built_min = 3, 2
    elif step == 16:
        water_min, built_min = 16, 12
    else:
        water_min, built_min = 12 * chunks, 8 * chunks
    if water >= water_min and water >= built:
        return _WATER
    if built >= built_min:
        return _BUILDING
    return _RELIEF[height]


def _overview(tiles: _Tiles, x: int, z: int, width: int, height: int, step: int) -> dict[str, Any]:
    stride, rows = width * 16 // step, height * 16 // step
    pixels = bytearray(stride * rows * 4)
    # At distant zooms average only known chunks in each world-aligned pixel.
    if step > 16:
        sums, water, built, counts = (array("I", [0]) * (stride * rows) for _ in range(4))
    for (tx, tz), packed in tiles.items():
        left, top = tx * _TILE - x, tz * _TILE - z
        if not (-_TILE < left < width and -_TILE < top < height):
            continue
        checkpoint()
        for dx, dz, sample in _SAMPLE.iter_unpack(packed):
            cx, cz = left + dx, top + dz
            if not (0 <= cx < width and 0 <= cz < height):
                continue
            i = cz * 16 // step * stride + cx * 16 // step
            if step == 4:
                for j in range(16):
                    pos = 4 * (i + j // 4 * stride + j % 4)
                    pixels[pos : pos + 4] = _surface_color(sample[1 + j], sample[18 + j], sample[35 + j], step)
            elif step == 16:
                pixels[4 * i : 4 * i + 4] = _surface_color(sample[0], sample[17], sample[34], step)
            else:
                sums[i] += sample[0]
                water[i] += sample[17]
                built[i] += sample[34]
                counts[i] += 1
    if step > 16:
        for i, n in enumerate(counts):
            if n:
                pixels[4 * i : 4 * i + 4] = _surface_color((sums[i] + n // 2) // n, water[i], built[i], step, n)
    if not any(pixels[3::4]):
        return {"image": None}
    return _image(stride, rows, bytes(pixels))


def _image(width: int, height: int, pixels: bytes) -> dict[str, Any]:
    png = encode_rgba_png(width, height, pixels)
    return {"image": "data:image/png;base64," + base64.b64encode(png).decode("ascii")}


# A small map palette, independent of installed resource packs.
_COLORS = (
    (("water", "kelp", "seagrass", "bubble_column"), (56, 121, 177)),
    (("lava", "magma"), (224, 95, 39)),
    (("ice",), (146, 202, 221)),
    (("snow", "quartz", "white_", "calcite"), (225, 233, 232)),
    (("leaves", "vine", "azalea"), (55, 112, 63)),
    (("path", "wheat", "hay", "bee"), (200, 163, 83)),
    (("grass", "moss", "sapling", "bamboo", "fern", "cactus", "carrot", "potato"), (123, 164, 83)),
    (("red_sand", "terracotta", "acacia", "mangrove", "copper", ":brick", "nether_brick"), (181, 100, 65)),
    (("sand", "birch", "end_stone"), (224, 204, 148)),
    (("dirt", "mud", "farmland", "podzol", "log", "spruce", "dark_oak"), (126, 91, 61)),
    (("planks", "oak", "jungle", "wood", "chest", "barrel", "fence", "crafting"), (182, 141, 91)),
    (("deepslate", "black", "obsidian", "coal", "bedrock"), (65, 66, 75)),
    (("gravel", "clay", "andesite"), (149, 143, 142)),
    (("red_", "bed"), (189, 71, 66)),
)


@lru_cache(maxsize=256)
def _color(name: str) -> tuple[int, int, int]:
    return next((rgb for words, rgb in _COLORS if any(word in name for word in words)), (134, 139, 141))


def _chunk(db: Any, cx: int, cz: int, pixels: bytearray, start: int, stride: int) -> bool:
    base = struct.pack("<ii", cx, cz)
    data = _get_optional(db, base + b"+")
    if not data or len(data) < 512:
        return False
    # Data3D stores Z-major heights relative to -64. Thin blocks (stairs,
    # snow, etc.) may occupy the column just above the solid surface.
    heights = struct.unpack_from("<256H", data)
    layers: dict[int, BlockLayer | None] = {}
    painted = False
    for i, height in enumerate(heights):
        if not 1 <= height <= 384:
            continue
        z, x = divmod(i, 16)
        for y in (height - 64, height - 65):
            if y > 319:
                continue
            section = y // 16
            if section not in layers:
                layers[section] = read_layer(_get_optional(db, base + b"/" + struct.pack("b", section)), section)
            layer = layers[section]
            block = layer.name(x, y, z) if layer else None
            if not block or block in ("minecraft:air", "minecraft:invisible_bedrock"):
                continue
            red, green, blue = _color(block)
            # Missing or corrupt neighbors must not cast a shadow on a valid column.
            adjacent_z = heights[i - 16 if z else i + 16]
            adjacent_x = heights[i - 1 if x else i + 1]
            dz = height - adjacent_z if 1 <= adjacent_z <= 384 else 0
            dx = height - adjacent_x if 1 <= adjacent_x <= 384 else 0
            slope = (dz if z else -dz) + (dx if x else -dx)
            # Keep subtle surface variation anchored to the block when panning.
            grain = ((cx * 16 + x) * 71 ^ (cz * 16 + z) * 137) % 13 - 6
            shade = max(-32, min(22, slope * 10 + grain))
            offset = start + 4 * (z * stride + x)
            pixels[offset : offset + 4] = bytes((red + shade, green + shade, blue + shade, 255))
            painted = True
            break
    return painted


def render(db: Any, request: dict[str, Any]) -> dict[str, Any]:
    def integer(key: str) -> int:
        value = request.get(key)
        if type(value) is not int:
            raise ValueError(t("Ungültiger Kartenausschnitt."))
        return value

    x, z, width, height, dimension = (integer(key) for key in ("chunk_x", "chunk_z", "width", "height", "dimension"))
    step = integer("step") if "step" in request else 1
    valid_step = step in (1, 4) or (16 <= step <= 131072 and step.bit_count() == 1)
    if dimension != 0 or min(width, height) < 1 or not valid_step:
        raise ValueError(t("Ungültiger Kartenausschnitt."))
    if step == 1 and max(width, height) > MAX_SIDE:
        raise ValueError(t("Ungültiger Kartenausschnitt."))
    if max(width, height) * 16 > MAX_PIXELS * step or any(n * 16 % step for n in (x, z, width, height)):
        raise ValueError(t("Ungültiger Kartenausschnitt."))
    if min(x, z) < -MAX_CHUNK or max(x + width - 1, z + height - 1) > MAX_CHUNK:
        raise ValueError(t("Ungültiger Kartenausschnitt."))
    if step > 1:
        tiles = _tiles(db)
        if tiles is None:
            return {"image": None, "overview_limited": True}
        return _overview(tiles, x, z, width, height, step)
    stride = 16 * width
    rgba = bytearray(stride * height * 16 * 4)
    painted = False
    for dz in range(height):
        for dx in range(width):
            checkpoint()
            painted |= _chunk(db, x + dx, z + dz, rgba, (dz * stride + dx) * 16 * 4, stride)
    if not painted:
        return {"image": None}
    return _image(stride, height * 16, bytes(rgba))
