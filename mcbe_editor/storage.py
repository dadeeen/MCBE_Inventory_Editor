"""Read placed Bedrock containers without resolving loot or retaining world NBT."""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from functools import lru_cache
from typing import Any

from . import inventory, item_data, native_discovery, nbt, special_items
from .block_layer import BlockLayer, read_layer
from .entities import _chunk_key, scalar_integer
from .i18n import t
from .inventory import ITEM_ID_RE, MAX_BEDROCK_STACK_COUNT, _item_entry_is_empty_placeholder
from .item_containers import CAPACITIES, CONTAINER_KEYS
from .leveldb_readonly import ReadonlyLevelDbAdapter, WorldChangedWhileReadingError
from .mount_block_probe import SUBCHUNK_PREFIX_TAG, _chunk_key_bases, _get_optional
from .read_operation import checkpoint
from .special_items import is_ominous_banner, kind_for_name

_KINDS = {"Chest": "chest", "TrappedChest": "chest", "Barrel": "barrel", "ShulkerBox": "shulker"}
_KIND_BYTES = tuple(name.encode("ascii") for name in _KINDS)
_ID_FIELD = frozenset({"id"})
_STORAGE_FIELDS = _ID_FIELD.union({"x", "y", "z", "Items", "LootTable", "CustomName", "pairx", "pairz", "pairlead", "forceunpair"})
_MAX_BLOCKS = 100_000
_MAX_STACKS = 250_000
type _Location = tuple[int, int, int, int]  # dimension, x, y, z


def _text(value: Any) -> str:
    return value.py_data[:128] if isinstance(value, nbt.StringTag) else ""


def _stack_identity(item: nbt.CompoundTag) -> tuple[str, int] | None:
    name = item.get("Name")
    count = scalar_integer(item.get("Count"))
    if not isinstance(name, nbt.StringTag) or name.py_data == "minecraft:air" or count is None or not 0 < count <= MAX_BEDROCK_STACK_COUNT:
        return None
    if len(name.py_data) > 256 or not ITEM_ID_RE.fullmatch(name.py_data):
        return None
    return name.py_data, count


def _enchantment_number(tag: Any) -> int | None:
    # Match the inventory's legacy formats, but never round large LongTags in the browser.
    value = inventory._enchantment_integer(tag) if isinstance(tag, (nbt.StringTag, nbt.FloatTag, nbt.DoubleTag)) else scalar_integer(tag)
    return value if value is not None and 0 <= value < 2**31 else None


def _equipment(entry: dict[str, Any], item: nbt.CompoundTag, maximum: int | None) -> None:
    """Keep the scan compact. Text, book pages and the NBT tree are read on demand."""
    data = item.get("tag")
    tag = data if isinstance(data, nbt.CompoundTag) else {}
    if maximum and (data is None or isinstance(data, nbt.CompoundTag)):
        # Bedrock tools store wear in tag.Damage. Root Damage may be zero.
        used = scalar_integer(tag.get("Damage", item.get("Damage"))) if "Damage" in tag or "Damage" in item else 0
        if used is not None and 0 <= used <= maximum:
            entry["durability"] = {"remaining": maximum - used, "max": maximum}
    remaining = 64
    for key in ("ench", "enchantments"):
        entries = tag.get(key)
        if entries is None:
            continue
        if not isinstance(entries, nbt.ListTag):
            entry["enchantments_incomplete"] = True
            continue
        for value in entries:
            if not remaining:
                entry["enchantments_incomplete"] = True
                break
            remaining -= 1
            if not isinstance(value, nbt.CompoundTag) or (identity := _enchantment_number(value.get("id"))) is None:
                entry["enchantments_incomplete"] = True
                continue
            level = _enchantment_number(value.get("lvl")) or None
            if level is None:
                entry["enchantments_incomplete"] = True
            entry.setdefault("enchantments", []).append({"id": identity, "level": level})


def _items(entries: Any, *, capacity: int = 27, nested: bool = False) -> tuple[list[dict[str, Any]], bool]:
    """Keep independently readable slots. No winner for duplicate slot numbers."""
    if not isinstance(entries, nbt.ListTag) or len(entries) > capacity:
        return [], True
    by_slot: dict[int, dict[str, Any] | None] = {}
    limits = item_data.catalog_values()["DURABILITY"]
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
        identity = _stack_identity(item)
        if identity is None:
            if not _item_entry_is_empty_placeholder(item):
                partial = True
            continue
        name, count = identity
        entry = {"slot": slot, "name": name, "count": count}
        _equipment(entry, item, limits.get(name))
        by_slot[slot] = entry
        damage = scalar_integer(item.get("Damage"))
        if damage is not None and -(2**15) <= damage < 2**15:
            entry["damage"] = damage
        tag = item.get("tag")
        if not isinstance(tag, nbt.CompoundTag):
            continue
        if is_ominous_banner(name, tag):
            entry["banner_type"] = 1
        display = tag.get("display")
        if isinstance(display, nbt.CompoundTag) and (custom_name := _text(display.get("Name"))):
            entry["custom_name"] = custom_name
        kind = kind_for_name(name)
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


def item_detail(db: Any, data: dict[str, Any]) -> dict[str, Any]:
    """Read exactly one physical slot. A double chest may cross a chunk boundary."""
    location = [data.get(key) for key in ("dimension", "x", "y", "z")]
    slot = data.get("slot")
    if any(type(value) is not int or not -(2**31) <= value < 2**31 for value in location) or type(slot) is not int or not 0 <= slot < 27:
        raise ValueError(t("Ungültige Lagerposition oder Slotnummer."))
    dim, x, y, z = location
    token = db.content_token() if type(db) is ReadonlyLevelDbAdapter else None
    found = None
    missing = t("Das Lager-Item ist nicht eindeutig lesbar. Bitte erneut scannen.")
    for base in _chunk_key_bases(x // 16, z // 16, dim):
        raw = _get_optional(db, base + b"\x31")
        if not raw:
            continue
        try:
            for root in nbt.iter_bedrock_roots(raw, root_fields=_STORAGE_FIELDS):
                checkpoint()
                tag = root.tag
                if not isinstance(tag, nbt.CompoundTag) or _text(tag.get("id")) not in _KINDS:
                    continue
                if tuple(scalar_integer(tag.get(key)) for key in ("x", "y", "z")) != (x, y, z):
                    continue
                entries = tag.get("Items")
                if found is not None or not isinstance(entries, nbt.ListTag) or len(entries) > 27:
                    raise ValueError(missing)
                matches = [it for it in entries if isinstance(it, nbt.CompoundTag) and scalar_integer(it.get("Slot")) == slot]
                if len(matches) != 1:
                    raise ValueError(missing)
                found = matches[0]
        except nbt.NBTError as exc:
            raise ValueError(missing) from exc
    if token is not None and db.content_token() != token:
        raise WorldChangedWhileReadingError(token[0])
    if found is None or (identity := _stack_identity(found)) is None:
        raise ValueError(missing)
    # Even non-editable stacks can be inspected. Never expand child inventories
    # into editable player records or expose the other slots in this block.
    name, count = identity
    detail = {"name": name, "count": count, "slot": slot, "nbt_view": inventory.nbt_view_value(found), "display_name": "", "lore": []}
    if kind_for_name(name) in {"book", "banner", "fireworks", "firework_star"}:
        detail["special_item"] = special_items.describe(found, None)
    tag = found.get("tag")
    if isinstance(tag, nbt.CompoundTag):
        display = tag.get("display")
        if isinstance(display, nbt.CompoundTag):
            name_tag = display.get("Name")
            if isinstance(name_tag, nbt.StringTag):
                detail["display_name"] = name_tag.py_data[: inventory.MAX_TEXT_LENGTH]
                if len(name_tag.py_data) > inventory.MAX_TEXT_LENGTH:
                    detail["text_incomplete"] = True
            elif name_tag is not None:
                detail["text_incomplete"] = True
            lore = display.get("Lore")
            if isinstance(lore, nbt.ListTag):
                lines = [line.py_data for line in lore[: inventory.MAX_LORE_LINES] if isinstance(line, nbt.StringTag)]
                detail["lore"] = [line[: inventory.MAX_TEXT_LENGTH] for line in lines]
                if len(lines) != len(lore) or any(len(line) > inventory.MAX_TEXT_LENGTH for line in lines):
                    detail["text_incomplete"] = True
            elif lore is not None:
                detail["text_incomplete"] = True
        elif display is not None:
            detail["text_incomplete"] = True
        trim = tag.get("Trim")
        if isinstance(trim, nbt.CompoundTag):
            detail["trim"] = [_text(trim.get("Pattern")), _text(trim.get("Material"))]
        if (color := scalar_integer(tag.get("customColor"))) is not None:
            detail["color"] = f"#{color & 0xFFFFFF:06X}"
    return {"item": detail}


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
