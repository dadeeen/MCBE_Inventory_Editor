"""Exercise preservation and source tracking through the real on-disk save path."""

import pytest

from mcbe_editor import item_data, nbt
from mcbe_editor.bedrock_nbt import load_player_nbt, save_player_nbt
from tests.test_player_routes_disk_workflows import TARGET, _read, _write
from tests.test_player_routes_disk_workflows import workflow as workflow
from tests.test_root_equipment import modern_equipped_player
from tests.test_winter_items import load, save, seed_inventory, typed_stack


def stored_inventory(fixture):
    return load_player_nbt(_read(fixture.world)[TARGET]).tag["Inventory"]


def test_oversized_stacks_can_move_but_cannot_borrow_another_stacks_origin(workflow):
    originals = [typed_stack(slot, "minecraft:bed", 64, 41 + slot) for slot in range(2)]
    seed_inventory(workflow, originals)
    first, second = load(workflow)["inventory"].values()
    before = _read(workflow.world)
    with pytest.raises(ValueError, match="Stacklimit"):
        save(workflow, [first, {**first, "slot": 1}])
    with pytest.raises(ValueError, match="Stacklimit"):
        save(workflow, [first, second], ender_chest_list=[first], allow_create_ender_chest=True)
    assert _read(workflow.world) == before
    legal_copy = {**first, "count": 1}
    assert save(workflow, [legal_copy, second], ender_chest_list=[first], allow_create_ender_chest=True)["success"]
    stored = load_player_nbt(_read(workflow.world)[TARGET]).tag
    assert stored["EnderChestInventory"][0].save_to() == originals[0].save_to()
    assert stored["Inventory"][0]["Count"].py_data == 1
    assert stored["Inventory"][1].save_to() == originals[1].save_to()


def test_oversized_nested_stack_cannot_be_duplicated_with_its_container(workflow):
    box = typed_stack(0, "minecraft:red_shulker_box", 1, 42)
    box["tag"]["Items"] = nbt.ListTag([typed_stack(3, "minecraft:bed", 64, 43)])
    seed_inventory(workflow, [box])
    original = load(workflow)["inventory"][0]
    with pytest.raises(ValueError, match="Stacklimit"):
        save(workflow, [original, {**original, "slot": 1}])
    assert stored_inventory(workflow)[0].save_to() == box.save_to()


def test_custom_stacks_without_known_limit_keep_their_original_range(workflow):
    seed_inventory(workflow, [typed_stack(0, "demo:custom", 100, 42)])
    original = load(workflow)["inventory"][0]
    assert save(workflow, [original, {**original, "slot": 1}])["success"]
    assert [item["Count"].py_data for item in stored_inventory(workflow)] == [100, 100]


@pytest.mark.parametrize(("name", "count"), [("demo:food/apple", 1), ("minecraft:stone", 128)])
def test_unrepresentable_item_is_protected_without_blocking_its_neighbor(workflow, name, count):
    original = typed_stack(0, name, count, 42)
    seed_inventory(workflow, [original, typed_stack(1, "minecraft:stone", 1, 43)])
    loaded = load(workflow)
    assert set(loaded["inventory"]) == {1}
    assert loaded["hidden_unknown_slots"]["inventory_protected_known_slots"] == [0]
    neighbor = {**loaded["inventory"][1], "count": 2}
    with pytest.raises(ValueError):
        save(workflow, [neighbor, {"slot": 0, "name": "minecraft:apple", "count": 1}])
    assert save(workflow, [neighbor])["success"]
    stored = stored_inventory(workflow)
    assert stored[0].save_to() == original.save_to()
    assert stored[1]["Count"].py_data == 2


def test_unrepresentable_equipment_and_ender_entries_survive_a_regular_edit(workflow):
    named = load_player_nbt(_read(workflow.world)[TARGET])
    named.tag.update(modern_equipped_player())
    named.tag["Offhand"][0]["Name"] = nbt.StringTag("demo:shield/red")
    named.tag["Armor"][0]["Count"] = nbt.ShortTag(128)
    named.tag["EnderChestInventory"] = nbt.ListTag([typed_stack(3, "demo:food/apple", 1, 123)])
    _write(workflow.world, {TARGET: save_player_nbt(named)})
    loaded = load(workflow)
    hidden = loaded["hidden_unknown_slots"]
    assert {-106, 103} <= set(hidden["inventory_protected_known_slots"])
    assert hidden["ender_chest_protected_known_slots"] == [3]
    loaded["inventory"][0]["count"] = 2
    assert save(workflow, list(loaded["inventory"].values()), ender_chest_list=[])["success"]
    stored = load_player_nbt(_read(workflow.world)[TARGET]).tag
    for key in ("Armor", "Offhand", "EnderChestInventory"):
        assert stored[key].save_to() == named.tag[key].save_to()
    assert stored["Inventory"][0]["Count"].py_data == 2


@pytest.mark.parametrize("placeholder_first", [False, True])
def test_empty_placeholder_sharing_a_slot_retains_its_position(workflow, placeholder_first):
    pair = [nbt.CompoundTag({"Slot": nbt.ByteTag(0)}), typed_stack(0, "minecraft:stone", 2, 43)]
    if not placeholder_first:
        pair.reverse()
    seed_inventory(workflow, pair)
    original = load(workflow)["inventory"][0]
    assert save(workflow, [original])["no_op"]
    assert save(workflow, [original, {"slot": 1, "name": "minecraft:apple", "count": 1}])["success"]
    assert [entry.save_to() for entry in stored_inventory(workflow)[:2]] == [entry.save_to() for entry in pair]


@pytest.mark.parametrize("key", ["ench", "enchantments"])
@pytest.mark.parametrize(
    ("raw_id", "level", "visible"),
    [(nbt.FloatTag(9.75), nbt.ShortTag(3), False), (nbt.ShortTag(9), nbt.DoubleTag(2.5), False), (nbt.StringTag("9"), nbt.ShortTag(3), True)],
)
def test_only_the_edited_enchantment_changes_type_or_value(workflow, key, raw_id, level, visible):
    workflow.deps.service.enchantments_db = item_data.catalog_values()["ENCHANTMENTS"]
    sword = typed_stack(0, "minecraft:diamond_sword", 1, 42)
    first = nbt.CompoundTag({"id": raw_id, "lvl": level, "custom": nbt.StringTag("preserve")})
    sword["tag"][key] = nbt.ListTag([first, nbt.CompoundTag({"id": nbt.ShortTag(17), "lvl": nbt.ShortTag(1)})])
    seed_inventory(workflow, [sword])
    original = load(workflow)["inventory"][0]
    assert [entry["id"] for entry in original["enchantments"]] == ([9, 17] if visible else [17])
    original["enchantments"][-1]["lvl"] = 2
    assert save(workflow, [original])["success"]
    stored = stored_inventory(workflow)[0]["tag"][key]
    assert stored[0].save_to() == first.save_to()
    assert stored[1]["lvl"].py_data == 2
