"""Editable siblings must not recreate, reveal or replace protected Bedrock enchantments."""

import pytest

from mcbe_editor import inventory, nbt, root_equipment
from mcbe_editor.bedrock_nbt import load_player_nbt, save_player_nbt
from mcbe_editor.item_data import ENCHANTMENTS
from mcbe_editor.players import encode_player_key
from tests.test_player_routes_disk_workflows import TARGET, _read, _write
from tests.test_player_routes_disk_workflows import workflow as workflow
from tests.test_root_equipment import modern_equipped_player
from tests.test_source_digest_opaque_values import _assert_stale_copy_rejected
from tests.test_special_items import item, parsed, player_for, save


def enchant(key, level):
    return nbt.CompoundTag({"id": nbt.ShortTag(key), "lvl": nbt.ShortTag(level)})


def rows(*pairs):
    return [{"id": key, "lvl": level} for key, level in pairs]


def test_compatible_edits_and_partial_removal_preserve_each_incompatible_original():
    power = nbt.CompoundTag({"id": nbt.StringTag("19"), "lvl": nbt.IntTag(5), "addon": nbt.string_from_bytes(b"\xff")})
    original = item("minecraft:crossbow", ench=nbt.ListTag([enchant(35, 1), enchant(22, 1), power]))
    payload = parsed(original)
    assert "locked_enchantment_ids" not in payload
    payload["enchantments"] = rows((19, 5), (35, 3), (17, 1))
    result = inventory.build_inventory_nbt(player_for(original), [payload], ENCHANTMENTS)[0]
    assert result["tag"]["ench"][1].save_to() == power.save_to()
    assert parsed(result)["enchantments"] == rows((35, 3), (19, 5), (17, 1))


@pytest.mark.parametrize("name", ["minecraft:crossbow", "minecraft:book", "addon:unlisted"])
def test_incompatible_entries_require_matching_id_and_level_on_the_resolved_item(name):
    original = item(name, ench=nbt.ListTag([enchant(22, 1), enchant(19, 4)]))
    player = player_for(original)
    before = player.save_to()
    payload = {**parsed(original), "enchantments": rows((19, 4))}
    assert inventory.build_inventory_nbt(player, [payload], ENCHANTMENTS)[0]["tag"]["ench"].save_to() == nbt.ListTag([enchant(19, 4)]).save_to()
    for changed in (rows((19, 5)), rows((19, 4), (20, 1))):
        with pytest.raises(ValueError, match="passen nicht|nicht verzauberbar"):
            inventory.build_inventory_nbt(player, [{**payload, "enchantments": changed, "locked_enchantment_ids": [19, 20]}], ENCHANTMENTS)
    assert player.save_to() == before


@pytest.mark.parametrize("level", [None, nbt.ShortTag(0), nbt.ShortTag(4), nbt.FloatTag(1.5), nbt.StringTag("invalid")])
def test_hidden_known_id_cannot_be_added_again(level):
    hidden = nbt.CompoundTag({"id": nbt.StringTag("35")})
    if level is not None:
        hidden["lvl"] = level
    original = item("minecraft:crossbow", ench=nbt.ListTag([enchant(32000, 1), hidden, enchant(17, 1)]))
    payload = parsed(original)
    assert payload["has_unknown_enchantments"] and payload["has_protected_nbt"]
    assert payload["enchantments"] == rows((17, 1))
    assert payload.pop("locked_enchantment_ids") == [35]
    before = original.save_to()
    with pytest.raises(ValueError, match="Verzauberung 35"):
        inventory.build_inventory_nbt(player_for(original), [{**payload, "enchantments": rows((35, 1))}], ENCHANTMENTS)
    assert original.save_to() == before
    # A client cannot introduce a lock for a valid sibling either.
    result = inventory.build_inventory_nbt(player_for(original), [{**payload, "enchantments": rows((17, 3)), "locked_enchantment_ids": [17]}], ENCHANTMENTS)[0]
    assert result["tag"]["ench"].save_to() == nbt.ListTag([enchant(32000, 1), hidden, enchant(17, 3)]).save_to()


@pytest.mark.parametrize("split", [False, True])
@pytest.mark.parametrize("levels", [(1, 2), (1, 1), (4, 1), (1, 4)])
def test_ambiguous_id_is_locked_even_if_only_one_occurrence_is_visible(split, levels):
    first, second = (enchant(35, level) for level in levels)
    original = item("minecraft:crossbow", ench=nbt.ListTag([first, enchant(17, 1)]))
    tag = original["tag"]
    if split:
        tag["enchantments"] = nbt.ListTag([second])
    else:
        tag["ench"].append(second)
    payload = parsed(original)
    assert payload["locked_enchantment_ids"] == [35]
    assert "2 nicht eindeutig bearbeitbare Verzauberungseinträge" in payload["protected_nbt_summary"]
    assert [row for row in payload["enchantments"] if row["id"] == 35] == rows((35, 1))
    before = original.save_to()
    for rejected in ([], rows((35, 3))):
        with pytest.raises(ValueError, match="Verzauberung 35"):
            inventory.build_inventory_nbt(player_for(original), [{**payload, "locked_enchantment_ids": [], "enchantments": rejected}], ENCHANTMENTS)
    assert original.save_to() == before
    result = inventory.build_inventory_nbt(player_for(original), [{**payload, "enchantments": rows((35, 1), (17, 3))}], ENCHANTMENTS)[0]
    expected = load_player_nbt(save_player_nbt(nbt.NamedTag(original))).tag
    expected["tag"]["ench"][1]["lvl"] = nbt.ShortTag(3)
    assert result.save_to() == expected.save_to()
    assert original.save_to() == before


def test_first_visible_duplicate_is_protected_by_the_cross_player_source_digest():
    def source(level):
        return item("minecraft:bow", slot=5, ench=nbt.ListTag([enchant(19, level)]), enchantments=nbt.ListTag([enchant(19, 2)]))

    _assert_stale_copy_rejected(source(1), source(3))


def test_root_equipment_protects_id_zero_and_allows_compatible_neighbor_edit():
    player = modern_equipped_player()
    helmet = player["Armor"][0]
    helmet["tag"] = nbt.CompoundTag({"ench": nbt.ListTag([enchant(0, 1), enchant(0, 2), enchant(19, 1)])})
    view = {}
    root_equipment.merge_root_equipment_fallbacks(view, player, encoded_player_key="player", world_path="/world")
    payload = view[103]
    assert payload.pop("locked_enchantment_ids") == [0]
    with pytest.raises(ValueError, match="Verzauberung 0"):
        root_equipment.apply_root_equipment_writes(player, [{**payload, "enchantments": []}], ENCHANTMENTS, target_player_key="player")
    payload["enchantments"].append({"id": 17, "lvl": 3})
    root_equipment.apply_root_equipment_writes(player, [payload], ENCHANTMENTS, target_player_key="player")
    assert player["Armor"][0]["tag"]["ench"].save_to() == nbt.ListTag([enchant(0, 1), enchant(0, 2), enchant(19, 1), enchant(17, 3)]).save_to()


def test_contained_item_uses_its_parent_source_and_ignores_client_locks():
    child = item("minecraft:crossbow", ench=nbt.ListTag([enchant(35, 4), enchant(22, 1), enchant(19, 5)]))
    original = item("minecraft:bundle", storage_item_component_content=nbt.ListTag([child], 10))
    data = parsed(original)["special_item"]["data"]
    nested = data["items"][0]
    assert nested.pop("locked_enchantment_ids") == [35]
    assert save(original, data).save_to() == original.save_to()
    nested["enchantments"] = rows((35, 2))
    with pytest.raises(ValueError, match="Verzauberung 35"):
        save(original, data)
    nested["enchantments"] = rows((19, 5), (17, 2))
    nested["slot"] = 1
    result = save(original, data)
    assert (
        result["tag"]["storage_item_component_content"][1]["tag"]["ench"].save_to() == nbt.ListTag([enchant(35, 4), enchant(19, 5), enchant(17, 2)]).save_to()
    )


def test_inventory_to_ender_chest_move_rechecks_locks_and_returns_them_after_save(workflow):
    service = workflow.deps.service
    service.enchantments_db = ENCHANTMENTS
    key = encode_player_key(TARGET)
    world = str(workflow.world)
    player = load_player_nbt(_read(workflow.world)[TARGET])
    original = item("minecraft:crossbow", ench=nbt.ListTag([enchant(35, 4), enchant(17, 1), enchant(17, 2), enchant(22, 1), enchant(19, 5)]))
    player.tag["Inventory"] = nbt.ListTag([original])
    player.tag["EnderChestInventory"] = nbt.ListTag([], 10)
    _write(workflow.world, {TARGET: save_player_nbt(player)})
    before = _read(workflow.world)
    loaded = service.load_player(world, key)
    payload = {**loaded["inventory"][0], "slot": 2}
    assert payload.pop("locked_enchantment_ids") == [17, 35]
    assert "3 nicht eindeutig bearbeitbare Verzauberungseinträge" in payload["protected_nbt_summary"]
    with pytest.raises(ValueError, match="Verzauberung 17"):
        service.save_player(world, key, [], {}, [{**payload, "enchantments": []}], base_revision=loaded["player_revision"])
    assert _read(workflow.world) == before
    payload["enchantments"] = rows((17, 1), (19, 5))
    response = service.save_player(world, key, [], {}, [payload], base_revision=loaded["player_revision"])
    stored = load_player_nbt(_read(workflow.world)[TARGET]).tag["EnderChestInventory"][0]
    assert stored["tag"]["ench"].save_to() == nbt.ListTag([enchant(35, 4), enchant(17, 1), enchant(17, 2), enchant(19, 5)]).save_to()
    saved = response["saved_items"]["ender_chest"][2]
    assert saved["locked_enchantment_ids"] == [17, 35]
    assert saved["enchantments"] == payload["enchantments"]
    reloaded = service.load_player(world, key)
    assert reloaded["ender_chest"][2]["locked_enchantment_ids"] == [17, 35]
    echo = service.save_player(world, key, [], {}, [saved], base_revision=reloaded["player_revision"])
    assert echo["no_op"] and echo["saved_items"]["ender_chest"][2]["locked_enchantment_ids"] == [17, 35]
