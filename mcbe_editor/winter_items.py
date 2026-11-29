"""World-scoped creation rules for the four items in the 2026 winter experiment."""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from functools import cached_property

from . import nbt
from .i18n import t
from .world import read_world_experiment

WINTER_ITEMS = frozenset({"minecraft:frostbite_spawn_egg", "minecraft:ice_ball", "minecraft:ice_crystal", "minecraft:icicle"})
_world_rule: ContextVar[WinterItemCreation | None] = ContextVar("winter_item_creation", default=None)


def enabled(world_path: str) -> bool:
    try:
        return read_world_experiment(world_path, "y_2026_drop_4")
    except (OSError, ValueError, TypeError, RecursionError):
        return False


def addable_items(world_path: str, registry: frozenset[str]) -> frozenset[str]:
    return registry | WINTER_ITEMS if enabled(world_path) else registry - WINTER_ITEMS


def _disabled_error(name: str) -> ValueError:
    return ValueError(t("Zum Erzeugen von {name} muss das Winter-Experiment dieser Welt aktiviert sein.", name=name))


class WinterItemCreation:
    def __init__(self, world_path: str):
        self.world_path = world_path
        self.required_item: str | None = None
        # A shallow copy of a protected record retains its Name tag. Deep-copied
        # records get a new one. Retain those tags so their IDs cannot be reused
        # during this save, and associate each with the actual source record.
        self.copied_sources: dict[int, tuple[nbt.StringTag, int]] = {}

    def source_id(self, name: nbt.StringTag) -> int:
        copied = self.copied_sources.get(id(name))
        return copied[1] if copied is not None else id(name)

    @cached_property
    def allowed(self) -> bool:
        return enabled(self.world_path)

    def require(self, name: str) -> None:
        if not self.allowed:
            raise _disabled_error(name)
        self.required_item = name

    def write_precondition(self, previous: Callable[[], None] | None) -> Callable[[], None] | None:
        name = self.required_item
        if name is None:
            return previous

        def check() -> None:
            if previous:
                previous()
            if not enabled(self.world_path):
                raise _disabled_error(name)

        return check


@contextmanager
def for_save(world_path: str) -> Iterator[WinterItemCreation]:
    rule = WinterItemCreation(world_path)
    token = _world_rule.set(rule)
    try:
        yield rule
    finally:
        _world_rule.reset(token)


def creation_allowed() -> bool:
    rule = _world_rule.get()
    return rule is not None and rule.allowed


def require_creation(name: str) -> None:
    rule = _world_rule.get()
    if rule is None:
        raise _disabled_error(name)
    rule.require(name)


def inventory_lists(player):
    return tuple(player.get(key) for key in ("Inventory", "EnderChestInventory", "Armor", "Offhand"))


def _winter_stacks(item, copies=1):
    """Yield the Name tag, amount and number of physical copies of each stack."""
    if not isinstance(item, nbt.CompoundTag):
        return
    name, count = item.get("Name"), item.get("Count")
    if not isinstance(name, nbt.StringTag) or not isinstance(count, (nbt.ByteTag, nbt.ShortTag, nbt.IntTag, nbt.LongTag)) or count.py_data <= 0:
        return
    if name.py_data.strip().lower() in WINTER_ITEMS:
        yield name, count.py_data, copies
        return
    tag = item.get("tag")
    if not isinstance(tag, nbt.CompoundTag):
        return
    from .item_containers import CONTAINER_KEYS
    from .special_items import kind_for_name

    if key := CONTAINER_KEYS.get(kind_for_name(name.py_data)):
        children = tag.get(key)
        if isinstance(children, nbt.ListTag):
            for child in children:
                yield from _winter_stacks(child, copies * count.py_data)


def remember_stack_sources(original, clone) -> None:
    """Bind winter stacks in a byte-exact clone before any container or slot edits."""
    if (rule := _world_rule.get()) is not None:
        for (source, _, _), (copied, _, _) in zip(_winter_stacks(original), _winter_stacks(clone), strict=True):
            rule.copied_sources[id(copied)] = (copied, rule.source_id(source))


def _inventory_stacks(lists):
    for items in lists:
        if isinstance(items, nbt.ListTag):
            for item in items:
                yield from _winter_stacks(item)


def check_stack_increases(original_lists, player, rule: WinterItemCreation) -> None:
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
        if used[origin] > old_copies or count > old_count:
            rule.require(item_id)
        # Only existing physical stacks inherit an oversized original count.
        # Small legal copies may precede or follow the one preserved original.
        maximum = get_max_stack(item_id)
        if count > maximum:
            oversized[origin] += copies
            if count != old_count or oversized[origin] > old_copies:
                raise ValueError(t("Menge {count} überschreitet das speicherbare Stacklimit {max} für {id}.", count=count, max=maximum, id=item_id))
