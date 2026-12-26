"""Read placed Bedrock containers without resolving loot or retaining world NBT."""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from functools import lru_cache
from typing import Any

from . import native_discovery, nbt
from .block_layer import BlockLayer, read_layer
from .entities import _chunk_key, scalar_integer
from .i18n import t
from .inventory import ITEM_ID_RE, MAX_BEDROCK_STACK_COUNT, _item_entry_is_empty_placeholder
from .item_containers import CAPACITIES, CONTAINER_KEYS
from .leveldb_readonly import ReadonlyLevelDbAdapter, WorldChangedWhileReadingError
from .mount_block_probe import SUBCHUNK_PREFIX_TAG, _chunk_key_bases, _get_optional
from .read_operation import checkpoint
from .special_items import kind_for_name

_KINDS = {"Chest": "chest", "TrappedChest": "chest", "Barrel": "barrel", "ShulkerBox": "shulker"}
_KIND_BYTES = tuple(name.encode("ascii") for name in _KINDS)
_ID_FIELD = frozenset({"id"})
_STORAGE_FIELDS = _ID_FIELD.union({"x", "y", "z", "Items", "LootTable", "CustomName", "pairx", "pairz", "pairlead", "forceunpair"})
_MAX_BLOCKS = 100_000
_MAX_STACKS = 250_000
type _Location = tuple[int, int, int, int]  # dimension, x, y, z


def _text(value: Any) -> str:
    return value.py_data[:128] if isinstance(value, nbt.StringTag) else ""


def _items(entries: Any, *, capacity: int = 27, nested: bool = False) -> tuple[list[dict[str, Any]], bool]:
    """Keep independently readable slots. No winner for duplicate slot numbers."""
    if not isinstance(entries, nbt.ListTag) or len(entries) > capacity:
        return [], True
    by_slot: dict[int, dict[str, Any] | None] = {}
    partial = False
    for item in entries:
        if not isinstance(item, nbt.CompoundTag):
            partial = True
            continue
        slot = scalar_integer(item.get("Slot"))
        if slot is None or not 0 <= slot < capacity:
            partial = True
            continue
        duplicate = slot in by_slot
        by_slot[slot] = None
        if duplicate:
            partial = True
            continue
        count = scalar_integer(item.get("Count"))
        name = item.get("Name")
        if not isinstance(name, nbt.StringTag) or not name.py_data or name.py_data in ("minecraft:air", "air") or count is None or count <= 0:
            if not _item_entry_is_empty_placeholder(item):
                partial = True
            continue
        if count > MAX_BEDROCK_STACK_COUNT or len(name.py_data) > 256 or not ITEM_ID_RE.fullmatch(name.py_data):
            partial = True
            continue
        entry = {"slot": slot, "name": name.py_data, "count": count}
        by_slot[slot] = entry
        damage = scalar_integer(item.get("Damage"))
        if damage is not None and -(2**15) <= damage < 2**15:
            entry["damage"] = damage
        tag = item.get("tag")
        if not isinstance(tag, nbt.CompoundTag):
            continue
        display = tag.get("display")
        if isinstance(display, nbt.CompoundTag) and (custom_name := _text(display.get("Name"))):
            entry["custom_name"] = custom_name
        kind = kind_for_name(name.py_data)
        if kind in CONTAINER_KEYS and CONTAINER_KEYS[kind] in tag:
            # Never recursively unfold arbitrary NBT. The search includes one
            # layer of carried shulker boxes and bundles, even inside chests.
            children = tag[CONTAINER_KEYS[kind]]
            if nested or count != 1:
                # Empty bundles can carry a full list of 64 empty slots.
                if (
                    not isinstance(children, nbt.ListTag)
                    or len(children) > CAPACITIES[kind]
                    or not all(_item_entry_is_empty_placeholder(child) for child in children)
                ):
                    partial = True
                continue
            contents, incomplete = _items(children, capacity=CAPACITIES[kind], nested=True)
            partial |= incomplete
            if contents:
                entry["contents"] = contents
    return [entry for _, entry in sorted(by_slot.items()) if entry is not None], partial


@dataclass(slots=True)
class _Block:
    identifier: str
    name: str
    items: list[dict[str, Any]]
    loot: bool
    partial: bool
    partner: _Location | None = None
    lead: bool = False
    pair_uncertain: bool = False


def _block(tag: nbt.CompoundTag, identifier: str, location: _Location) -> _Block:
    items, partial = _items(tag.get("Items"))
    loot = tag.get("LootTable")
    block = _Block(identifier, _text(tag.get("CustomName")), items, bool(_text(loot)), partial or (loot is not None and not isinstance(loot, nbt.StringTag)))
    if _KINDS[identifier] != "chest":
        return block
    force = scalar_integer(tag["forceunpair"]) if "forceunpair" in tag else 0
    block.pair_uncertain = force not in (0, 1)
    if any(key in tag for key in ("pairx", "pairz", "pairlead")):
        dim, x, y, z = location
        px, pz, lead = (scalar_integer(tag.get(key)) for key in ("pairx", "pairz", "pairlead"))
        if px is not None and pz is not None and abs(px - x) + abs(pz - z) == 1:
            block.partner = dim, px, y, pz
        block.lead = lead == 1
        block.pair_uncertain = block.partner is None or lead not in (0, 1) or force != 0
    return block


def _resolve_chests(db: Any, blocks: dict[_Location, _Block | None]) -> None:
    """Bedrock restores a lead's one-way link even when the free half retains forceunpair."""
    claims = Counter(b.partner for b in blocks.values() if b and b.partner is not None)

    @lru_cache(maxsize=32)
    def layer(dim: int, cx: int, sy: int, cz: int) -> BlockLayer | None:
        if not -128 <= sy <= 127 or not hasattr(db, "get"):
            return None
        for base in _chunk_key_bases(cx, cz, dim):
            raw = _get_optional(db, base + bytes([SUBCHUNK_PREFIX_TAG, sy & 255]))
            if raw is not None:
                return read_layer(raw, sy)
        return None

    def chest(location: _Location) -> tuple[str, str] | None:
        dim, x, y, z = location
        section = layer(dim, x // 16, y // 16, z // 16)
        if not section:
            return None
        name = section.name(x, y, z)
        state = section.state(x, y, z) or {}
        facing = state.get("minecraft:cardinal_direction")
        if name not in ("minecraft:chest", "minecraft:trapped_chest") or not isinstance(facing, str):
            return None
        return name, facing

    for location, block in blocks.items():
        if not block or block.partner is None:
            continue
        partner = block.partner
        if claims[partner] > 1:
            block.pair_uncertain = True
        other = blocks.get(partner)
        if not other or other.partner is not None or _KINDS[other.identifier] != "chest":
            continue
        # A follower, conflicting reference or mere adjacency cannot establish a pair.
        if block.lead and not claims[location] and not block.pair_uncertain and not other.pair_uncertain and block.identifier == other.identifier:
            checkpoint()
            first = chest(location)
            directions = ("north", "south") if location[1] != partner[1] else ("east", "west")
            if first and first[1] in directions and first == chest(partner):
                other.partner = location
                continue
        other.pair_uncertain = True


def _position(location: _Location) -> dict[str, int]:
    return {"x": location[1], "y": location[2], "z": location[3]}


def _containers(blocks: dict[_Location, _Block | None]) -> list[dict[str, Any]]:
    rows = []
    for location, block in blocks.items():
        if block is None:
            continue
        other = blocks.get(block.partner) if block.partner is not None else None
        if not (
            other
            and not (block.pair_uncertain or other.pair_uncertain)
            and other.identifier == block.identifier
            and other.partner == location
            and other.lead != block.lead
        ):
            other = None
        elif not block.lead:
            continue  # Only the lead half emits a combined row.
        items = block.items
        if other:
            items = items + [{**item, "slot": item["slot"] + 27} for item in other.items]
        uncertain = block.pair_uncertain or (block.partner is not None and other is None)
        rows.append(
            {
                "id": ":".join(map(str, location)),
                "kind": "double_chest" if other else _KINDS[block.identifier],
                "dimension": location[0],
                "position": _position(location),
                "pair": _position(block.partner) if other and block.partner is not None else None,
                "name": block.name or (other.name if other else ""),
                "items": items,
                "loot": block.loot or bool(other and other.loot),
                "pair_uncertain": uncertain,
                "partial": block.partial or (other.partial if other else uncertain),
            }
        )
    return rows


def scan_storage(db: Any) -> dict[str, Any]:
    """Scan all dimensions in one caller-owned read-only database view."""
    checkpoint("storage", current=0)
    token = db.content_token() if type(db) is ReadonlyLevelDbAdapter else None
    native = native_discovery.try_scan(db, token, for_storage=True) if token is not None else None
    records = native[1] if native is not None else db.iter_items()
    blocks: dict[_Location, _Block | None] = {}
    scanned = candidates = unreadable = stacks = 0
    for scanned, (key, raw) in enumerate(records, 1):
        if scanned % 256 == 0:
            checkpoint(current=scanned)
        if not native_discovery.is_block_entity_key(key):
            continue
        chunk = _chunk_key(key, suffix=b"\x31")
        assert chunk is not None
        cx, cz, dimension = chunk
        candidates += 1
        # ASCII identifiers occur literally in Bedrock UTF-8. Still validate
        # unrelated chunks so malformed tags cannot silently escape diagnostics.
        fields = _STORAGE_FIELDS if any(name in raw for name in _KIND_BYTES) else _ID_FIELD
        try:
            for root in nbt.iter_bedrock_roots(raw, root_fields=fields):
                checkpoint()
                tag = root.tag
                if not isinstance(tag, nbt.CompoundTag) or not isinstance(tag.get("id"), nbt.StringTag):
                    unreadable += 1
                    continue
                identifier = tag["id"].py_data
                if identifier not in _KINDS:
                    continue
                x, y, z = (scalar_integer(tag.get(axis)) for axis in "xyz")
                if x is None or y is None or z is None or x // 16 != cx or z // 16 != cz or not -(2**31) <= y < 2**31:
                    unreadable += 1
                    continue
                location = (dimension, x, y, z)
                if location in blocks:
                    # Two roots claiming a single position cannot safely be counted.
                    blocks[location] = None
                    unreadable += 1
                    continue
                block = _block(tag, identifier, location)
                blocks[location] = block
                stacks += sum(1 + len(item.get("contents", ())) for item in block.items)
                if len(blocks) > _MAX_BLOCKS or stacks > _MAX_STACKS:
                    raise ValueError(t("Die Welt enthält zu viele Lagerdaten für eine vollständige Suche."))
        except (nbt.NBTError, TypeError, OverflowError):
            # Earlier complete roots in the same chunk remain readable.
            unreadable += 1
    _resolve_chests(db, blocks)
    if token is not None and db.content_token() != token:
        raise WorldChangedWhileReadingError(token[0])
    rows = _containers(blocks)
    checkpoint()
    return {
        "containers": rows,
        "summary": {
            "total": len(rows),
            "scanned_records": scanned if native is None else native[0],
            "block_entity_records": candidates,
            "unreadable": unreadable,
            "partial": sum(row["partial"] for row in rows),
            "loot": sum(row["loot"] for row in rows),
            "native": native is not None,
        },
    }
