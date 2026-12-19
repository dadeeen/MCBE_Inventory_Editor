"""Item creation and off-hand rules for the saved Bedrock world."""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from functools import cached_property

from . import nbt
from .i18n import t
from .world import read_level_dat_fields, world_experiment_enabled

WINTER_ITEMS = frozenset({"minecraft:frostbite_spawn_egg", "minecraft:ice_ball", "minecraft:ice_crystal", "minecraft:icicle"})
DEEP_FREEZE_ITEMS = WINTER_ITEMS | {
    "minecraft:brittle_ice",
    "minecraft:calcite_pillar",
    "minecraft:calcite_slab",
    "minecraft:calcite_stairs",
    "minecraft:calcite_wall",
    "minecraft:chiseled_packed_ice",
    "minecraft:chiseled_soulshale",
    "minecraft:music_disc_flurry",
    "minecraft:packed_ice_brick_slab",
    "minecraft:packed_ice_brick_stairs",
    "minecraft:packed_ice_brick_wall",
    "minecraft:packed_ice_bricks",
    "minecraft:polished_calcite",
    "minecraft:polished_calcite_brick_slab",
    "minecraft:polished_calcite_brick_stairs",
    "minecraft:polished_calcite_brick_wall",
    "minecraft:polished_calcite_bricks",
    "minecraft:polished_calcite_slab",
    "minecraft:polished_calcite_stairs",
    "minecraft:polished_calcite_wall",
    "minecraft:snow_brick_slab",
    "minecraft:snow_brick_stairs",
    "minecraft:snow_brick_wall",
    "minecraft:snow_bricks",
}
_world_rule: ContextVar[WorldItemCreation | None] = ContextVar("world_item_creation", default=None)


@dataclass(frozen=True)
class WorldItemFeatures:
    deep_freeze: bool = False
    winter_experiment: bool = False
    offhand_parity: bool = False

    @property
    def available(self) -> frozenset[str]:
        if self.deep_freeze:
            return DEEP_FREEZE_ITEMS
        return WINTER_ITEMS if self.winter_experiment else frozenset()

    def addable_items(self, registry: frozenset[str]) -> frozenset[str]:
        return registry - (DEEP_FREEZE_ITEMS - self.available)


def read_world_features(world_path: str) -> WorldItemFeatures:
    try:
        root = read_level_dat_fields(world_path, frozenset({"lastOpenedWithVersion", "experiments"}))
    except (OSError, ValueError, TypeError, RecursionError):
        return WorldItemFeatures()
    tag = root.get("lastOpenedWithVersion")
    version = ()
    if isinstance(tag, nbt.ListTag) and tag.list_data_type == nbt.IntTag.tag_id and len(tag) == 5 and all(n.py_data >= 0 for n in tag):
        version = tuple(n.py_data for n in tag)
    # Pre-release 26.70.2x builds precede 26.70.3 despite their higher build number.
    released = version == (1, 26, 70, 3, 0) or version[:3] > (1, 26, 70)

    def flag(key: str) -> bool:
        try:
            return world_experiment_enabled(root, key)
        except ValueError:
            return False

    return WorldItemFeatures(released, flag("y_2026_drop_4"), released and flag("offhand_parity"))


def _disabled_error(name: str) -> ValueError:
    if name in WINTER_ITEMS:
        return ValueError(t("{name} benötigt Bedrock 26.70 oder das Winter-Experiment dieser Welt.", name=name))
    return ValueError(t("{name} benötigt eine mit Bedrock 26.70 oder neuer gespeicherte Welt.", name=name))


class WorldItemCreation:
    def __init__(self, world_path: str):
        self.world_path = world_path
        self.required_items: set[str] = set()
        self.offhand_required = False
        # A shallow copy of a protected record retains its Name tag. Deep-copied
        # records get a new one. Retain those tags so their IDs cannot be reused
        # during this save, and associate each with the actual source record.
        self.copied_sources: dict[int, tuple[nbt.StringTag, int]] = {}

    def source_id(self, name: nbt.StringTag) -> int:
        copied = self.copied_sources.get(id(name))
        return copied[1] if copied is not None else id(name)

    @cached_property
    def features(self) -> WorldItemFeatures:
        return read_world_features(self.world_path)

    def require(self, name: str) -> None:
        if name not in self.features.available:
            raise _disabled_error(name)
        self.required_items.add(name)

    def write_precondition(self, previous: Callable[[], None] | None) -> Callable[[], None] | None:
        if not self.required_items and not self.offhand_required:
            return previous

        def check() -> None:
            if previous:
                previous()
            current = read_world_features(self.world_path)
            for name in self.required_items:
                if name not in current.available:
                    raise _disabled_error(name)
            if self.offhand_required and not current.offhand_parity:
                raise ValueError(t("Das Nebenhand-Experiment dieser Welt ist nicht mehr aktiviert."))

        return check


@contextmanager
def for_save(world_path: str) -> Iterator[WorldItemCreation]:
    rule = WorldItemCreation(world_path)
    token = _world_rule.set(rule)
    try:
        yield rule
    finally:
        _world_rule.reset(token)


def creation_allowed(name: str) -> bool:
    rule = _world_rule.get()
    return rule is not None and name in rule.features.available


def require_creation(name: str) -> None:
    rule = _world_rule.get()
    if rule is None:
        raise _disabled_error(name)
    rule.require(name)


def inventory_lists(player):
    return tuple(player.get(key) for key in ("Inventory", "EnderChestInventory", "Armor", "Offhand"))


def _restricted_stacks(item, copies=1):
    """Track version-gated items and existing oversized stacks, even inside containers."""
    if not isinstance(item, nbt.CompoundTag):
        return
    name, count = item.get("Name"), item.get("Count")
    if not isinstance(name, nbt.StringTag) or not isinstance(count, (nbt.ByteTag, nbt.ShortTag, nbt.IntTag, nbt.LongTag)) or count.py_data <= 0:
        return
    from .item_data import get_max_stack, is_known_item_id

    item_id = name.py_data.strip().lower()
    if item_id in DEEP_FREEZE_ITEMS or count.py_data > 1 and is_known_item_id(item_id) and count.py_data > get_max_stack(item_id):
        yield name, count.py_data, copies
    tag = item.get("tag")
    if not isinstance(tag, nbt.CompoundTag):
        return
    from .item_containers import CONTAINER_KEYS
    from .special_items import kind_for_name

    if key := CONTAINER_KEYS.get(kind_for_name(name.py_data)):
        children = tag.get(key)
        if isinstance(children, nbt.ListTag):
            for child in children:
                yield from _restricted_stacks(child, copies * count.py_data)


def remember_stack_sources(original, clone) -> None:
    """Bind restricted stacks in a byte-exact clone before any container or slot edits."""
    if (rule := _world_rule.get()) is not None:
        for (source, _, _), (copied, _, _) in zip(_restricted_stacks(original), _restricted_stacks(clone), strict=True):
            rule.copied_sources[id(copied)] = (copied, rule.source_id(source))


def _inventory_stacks(lists):
    for items in lists:
        if isinstance(items, nbt.ListTag):
            for item in items:
                yield from _restricted_stacks(item)


def check_stack_increases(original_lists, player, rule: WorldItemCreation) -> None:
    from .item_data import get_max_stack

    after = list(_inventory_stacks(inventory_lists(player)))
    if not after:
        return
    before = {id(name): (count, copies) for name, count, copies in _inventory_stacks(original_lists)}
    used: Counter[int] = Counter()
    oversized: Counter[int] = Counter()
    for name, count, copies in after:
        origin = rule.source_id(name)
        old_count, old_copies = before.get(origin, (0, 0))
        used[origin] += copies
        item_id = name.py_data.strip().lower()
        if item_id in DEEP_FREEZE_ITEMS and (used[origin] > old_copies or count > old_count):
            rule.require(item_id)
        # Only existing physical stacks inherit an oversized original count.
        # Small legal copies may precede or follow the one preserved original.
        maximum = get_max_stack(item_id)
        if count > maximum:
            oversized[origin] += copies
            if count != old_count or oversized[origin] > old_copies:
                raise ValueError(t("Menge {count} überschreitet das speicherbare Stacklimit {max} für {id}.", count=count, max=maximum, id=item_id))
