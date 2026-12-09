import json
import struct

import pytest

from mcbe_editor import item_data, nbt, world_item_rules
from mcbe_editor.bedrock_nbt import load_player_nbt, save_player_nbt
from mcbe_editor.players import encode_player_key
from scripts import update_db
from tests.test_player_routes_disk_workflows import TARGET, _read, _write
from tests.test_player_routes_disk_workflows import workflow as workflow

LIMITS = {"minecraft:ice_ball": 16, "minecraft:ice_crystal": 64, "minecraft:icicle": 64, "minecraft:frostbite_spawn_egg": 64}
KEY = encode_player_key(TARGET)


def metadata(flag=None, *, version=(), offhand=False):
    experiments = nbt.CompoundTag({"experiments_ever_used": nbt.ByteTag(1)})
    if flag is not None:
        experiments["y_2026_drop_4"] = flag
    if offhand:
        experiments["offhand_parity"] = nbt.ByteTag(1)
    root = nbt.CompoundTag({"experiments": experiments})
    if version:
        root["lastOpenedWithVersion"] = nbt.ListTag([nbt.IntTag(part) for part in version])
    raw = save_player_nbt(nbt.NamedTag(root))
    return struct.pack("<II", 10, len(raw)) + raw


def save(fixture, items, **kwargs):
    revision = fixture.deps.service.stored_player_revision(str(fixture.world), KEY)
    return fixture.deps.service.save_player(str(fixture.world), KEY, items, {}, base_revision=revision, **kwargs)


def load(fixture):
    return fixture.deps.service.load_player(str(fixture.world), KEY)


def typed_stack(slot, name, count, marker):
    return nbt.CompoundTag(
        {
            "Slot": nbt.ByteTag(slot),
            "Name": nbt.StringTag(name),
            "Count": nbt.ShortTag(count),
            "Damage": nbt.ShortTag(0),
            "tag": nbt.CompoundTag({"addon:opaque": nbt.LongTag(marker)}),
        }
    )


def seed_inventory(fixture, items):
    named = load_player_nbt(_read(fixture.world)[TARGET])
    named.tag["Inventory"] = nbt.ListTag(items)
    _write(fixture.world, {TARGET: save_player_nbt(named)})


@pytest.mark.parametrize("updated", [False, True], ids=["bundled", "updated"])
def test_world_controls_picker_creation_and_verified_limits_after_updates(workflow, tmp_path, updated):
    if updated:
        raw = json.loads(item_data.BUNDLED_ITEM_DB_JSON.read_bytes())
        raw["addable_items"] = sorted(set(raw["addable_items"]) - (world_item_rules.DEEP_FREEZE_ITEMS - LIMITS.keys()))
        raw["behavior_item_source"]["resource_pack_release"] = "v1.26.60.5"
        for name in LIMITS:
            del raw["stack_limits"][name]  # A database updated before this correction.
        path = tmp_path / "updated.json"
        path.write_text(json.dumps(raw), encoding="utf-8")
        workflow.deps.service.item_catalog = item_data.prepare_item_catalog(path)
        assert LIMITS.keys() <= workflow.deps.service.item_catalog["ADDABLE_ITEM_IDS"]
    limits, _ = update_db.merge_item_limits({}, {}, {}, {})
    assert {name: limits[name] for name in LIMITS} == LIMITS
    level_dat = workflow.world / "level.dat"
    payload = [{"slot": slot, "name": name, "count": count} for slot, (name, count) in enumerate(LIMITS.items())]
    for enabled in (False, True, False):
        level_dat.write_bytes(metadata(nbt.ByteTag(int(enabled))))
        loaded = load(workflow)
        assert set(loaded["addable_items"]) & LIMITS.keys() == (LIMITS.keys() if enabled else set())
        assert {name: loaded["stack_limits"][name] for name in LIMITS} == LIMITS
        if enabled:
            assert LIMITS.keys() <= loaded["items_db"].keys()
            for item in payload:
                with pytest.raises(ValueError, match="Stacklimit"):
                    save(workflow, [{**item, "count": item["count"] + 1}])
            assert save(workflow, payload)["success"]
        else:
            before = _read(workflow.world)
            for item in payload:
                with pytest.raises(ValueError, match="Winter|winter"):
                    save(workflow, [{**item, "slot": 20}])
            assert _read(workflow.world) == before


@pytest.mark.parametrize(
    "raw",
    [None, b"invalid", metadata(None), metadata(nbt.IntTag(1)), metadata(nbt.ByteTag(2)), metadata(nbt.ByteTag(1))[:-1]],
    ids=["missing-file", "invalid-header", "missing-flag", "wrong-type", "invalid-value", "truncated"],
)
def test_missing_or_ambiguous_flag_fails_closed_only_for_winter_creation(workflow, raw):
    if raw is not None:
        (workflow.world / "level.dat").write_bytes(raw)
    assert LIMITS.keys().isdisjoint(load(workflow)["addable_items"])
    with pytest.raises(ValueError, match="Winter|winter"):
        save(workflow, None, ender_chest_list=[{"slot": 0, "name": "minecraft:ice_ball", "count": 1}], allow_create_ender_chest=True)
    assert save(workflow, [{"slot": 0, "name": "minecraft:stone", "count": 1}])["success"]


@pytest.mark.parametrize("level_data", [metadata(nbt.ByteTag(0)), b"invalid"], ids=["disabled", "unreadable"])
def test_preserves_all_existing_typed_stacks_and_nested_contents_when_disabled(workflow, level_data):
    (workflow.world / "level.dat").write_bytes(level_data)
    named = load_player_nbt(_read(workflow.world)[TARGET])
    originals = [typed_stack(slot, name, limit + 1, 2**50 + slot) for slot, (name, limit) in enumerate(LIMITS.items())]
    box = nbt.CompoundTag(
        {
            "Slot": nbt.ByteTag(4),
            "Name": nbt.StringTag("minecraft:shulker_box"),
            "Count": nbt.ByteTag(1),
            "Damage": nbt.ShortTag(0),
            "tag": nbt.CompoundTag({"Items": nbt.ListTag([originals[0].copy()])}),
        }
    )
    named.tag["Inventory"] = nbt.ListTag([*originals, box])
    named.tag["EnderChestInventory"] = nbt.ListTag([originals[0].copy()])
    _write(workflow.world, {TARGET: save_player_nbt(named)})
    loaded = load(workflow)
    payload = list(loaded["inventory"].values())
    assert save(workflow, [*payload, {"slot": 8, "name": "minecraft:stone", "count": 2}], ender_chest_list=list(loaded["ender_chest"].values()))["success"]
    saved = load_player_nbt(_read(workflow.world)[TARGET]).tag
    assert [item.save_to() for item in saved["Inventory"][:5]] == [item.save_to() for item in [*originals, box]]
    assert saved["EnderChestInventory"].save_to() == named.tag["EnderChestInventory"].save_to()
    for copied in (payload[0], payload[4]):
        with pytest.raises(ValueError, match="Winter|winter"):
            save(workflow, [*payload, {**copied, "slot": 12}])
    # Move an existing over-limit stack between containers, retaining its exact bytes.
    assert save(workflow, payload[1:], ender_chest_list=[*loaded["ender_chest"].values(), {**payload[0], "slot": 1}])["success"]
    moved = load_player_nbt(_read(workflow.world)[TARGET]).tag["EnderChestInventory"][1]
    assert moved.save_to() == nbt.CompoundTag({**originals[0], "Slot": nbt.ByteTag(1)}).save_to()


def test_disabled_copy_cannot_consume_another_original_of_same_type(workflow):
    originals = [typed_stack(slot, "minecraft:ice_ball", 4, 41 + slot) for slot in range(2)]
    seed_inventory(workflow, originals)
    first, second = load(workflow)["inventory"].values()
    before = _read(workflow.world)
    with pytest.raises(ValueError, match="Winter"):
        save(workflow, [first, {**first, "slot": 1}])
    assert _read(workflow.world) == before

    assert save(workflow, [{**first, "slot": 1, "count": 3, "display_name": "Frost"}, {**second, "slot": 0}])["success"]
    items = load_player_nbt(_read(workflow.world)[TARGET]).tag["Inventory"]
    assert [item["tag"]["addon:opaque"].py_data for item in items] == [42, 41]
    assert items[1]["Count"].save_to() == nbt.ShortTag(3).save_to()
    assert items[1]["tag"]["display"]["Name"].py_data == "Frost"


@pytest.mark.parametrize("name,limit", LIMITS.items())
def test_enabled_copy_cannot_reuse_an_oversized_stack_allowance(workflow, name, limit):
    (workflow.world / "level.dat").write_bytes(metadata(nbt.ByteTag(1)))
    original = typed_stack(0, name, limit + 1, 41)
    seed_inventory(workflow, [original])
    first = load(workflow)["inventory"][0]
    before = _read(workflow.world)
    with pytest.raises(ValueError, match="Stacklimit"):
        save(workflow, [first, {**first, "slot": 1}])
    assert _read(workflow.world) == before

    assert save(workflow, [{**first, "count": limit}, {**first, "slot": 1}])["success"]
    items = load_player_nbt(_read(workflow.world)[TARGET]).tag["Inventory"]
    assert [item["Count"].py_data for item in items] == [limit, limit + 1]
    assert items[1].save_to() == nbt.CompoundTag({**original, "Slot": nbt.ByteTag(1)}).save_to()


def test_nested_sources_survive_container_edits_and_copies(workflow):
    originals = [typed_stack(slot, "minecraft:ice_ball", 17, 41 + slot) for slot in range(2)]
    box = typed_stack(0, "minecraft:shulker_box", 1, 60)
    box["tag"]["Items"] = nbt.ListTag(originals)
    seed_inventory(workflow, [box])
    payload = load(workflow)["inventory"][0]
    first, second = payload["special_item"]["data"]["items"]
    copied = {**first, "slot": 1}
    copied["copy_source_index"] = copied.pop("source_index")
    duplicate = {"kind": "shulker", "data": {"items": [first, copied]}}
    before = _read(workflow.world)
    with pytest.raises(ValueError, match="Winter"):
        save(workflow, [{**payload, "special_edit": duplicate}])
    (workflow.world / "level.dat").write_bytes(metadata(nbt.ByteTag(1)))
    for edited in ([{**payload, "special_edit": duplicate}], [payload, {**payload, "slot": 1}]):
        with pytest.raises(ValueError, match="Stacklimit"):
            save(workflow, edited)
    assert _read(workflow.world) == before

    (workflow.world / "level.dat").write_bytes(metadata(nbt.ByteTag(0)))
    moved = {"kind": "shulker", "data": {"items": [{**first, "slot": 2, "display_name": "Frost"}, second]}}
    assert save(workflow, [{**payload, "special_edit": moved}])["success"]
    children = load_player_nbt(_read(workflow.world)[TARGET]).tag["Inventory"][0]["tag"]["Items"]
    by_slot = {child["Slot"].py_data: child for child in children}
    assert by_slot[1].save_to() == originals[1].save_to()
    assert by_slot[2]["tag"]["display"]["Name"].py_data == "Frost"
    assert by_slot[2]["tag"]["addon:opaque"].py_data == 41


def test_nested_creation_and_existing_stack_increase_use_same_world_rule(workflow):
    child = {"slot": 0, "name": "minecraft:ice_ball", "count": 1}
    box = {"slot": 1, "name": "minecraft:undyed_shulker_box", "count": 1, "special_edit": {"kind": "shulker", "data": {"items": [child]}}}
    with pytest.raises(ValueError, match="Winter|winter"):
        save(workflow, [box])
    level_dat = workflow.world / "level.dat"
    level_dat.write_bytes(metadata(nbt.ByteTag(1)))
    assert save(workflow, [child, box])["success"]
    loaded = load(workflow)
    level_dat.write_bytes(metadata(nbt.ByteTag(0)))
    with pytest.raises(ValueError, match="Winter|winter"):
        save(workflow, [{**loaded["inventory"][0], "count": 2}, loaded["inventory"][1]])


def test_flag_disabled_at_write_boundary_rejects_stale_creation(workflow):
    level_dat = workflow.world / "level.dat"
    level_dat.write_bytes(metadata(nbt.ByteTag(1)))
    before = _read(workflow.world)
    assert LIMITS.keys() <= set(load(workflow)["addable_items"])

    def disable():
        level_dat.write_bytes(metadata(nbt.ByteTag(0)))

    with pytest.raises(ValueError, match="Winter|winter"):
        save(workflow, [{"slot": 0, "name": "minecraft:icicle", "count": 64}], write_precondition=disable)
    assert _read(workflow.world) == before


@pytest.mark.parametrize(
    ("version", "flag", "expected"),
    [
        ((1, 26, 66, 1, 0), 0, set()),
        ((1, 26, 66, 1, 0), 1, LIMITS.keys()),
        ((1, 26, 70, 26, 0), 0, set()),
        ((1, 26, 70, 3), 0, set()),
        ((1, 26, 70, 3, 0), 0, world_item_rules.DEEP_FREEZE_ITEMS),
        ((1, 26, 71, 1, 0), 0, world_item_rules.DEEP_FREEZE_ITEMS),
    ],
)
def test_target_world_controls_deep_freeze_items(workflow, version, flag, expected):
    (workflow.world / "level.dat").write_bytes(metadata(nbt.ByteTag(flag), version=version))
    loaded = load(workflow)
    assert set(loaded["addable_items"]) & world_item_rules.DEEP_FREEZE_ITEMS == expected
    assert loaded["offhand_parity"] is False
    limits = loaded["stack_limits"]
    assert len(world_item_rules.DEEP_FREEZE_ITEMS) == 28
    for name in world_item_rules.DEEP_FREEZE_ITEMS:
        assert limits[name] == {"minecraft:ice_ball": 16, "minecraft:music_disc_flurry": 1}.get(name, 64)
    if expected:
        items = [{"slot": i, "name": name, "count": limits[name]} for i, name in enumerate(sorted(expected))]
        assert save(workflow, items)["success"]
        assert {item["name"]: item["count"] for item in load(workflow)["inventory"].values()} == {name: limits[name] for name in expected}
    if not loaded["deep_freeze"]:
        with pytest.raises(ValueError, match="26.70"):
            save(workflow, [{"slot": 0, "name": "minecraft:calcite_pillar", "count": 1}])


def test_downgrade_preserves_new_stacks_and_rechecks_mixed_creation(workflow):
    level = workflow.world / "level.dat"
    stable = metadata(version=(1, 26, 70, 3, 0))
    older = metadata(nbt.ByteTag(1), version=(1, 26, 66, 1, 0))
    level.write_bytes(stable)
    originals = [typed_stack(0, "minecraft:snow_bricks", 64, 83)]
    seed_inventory(workflow, originals)
    before = _read(workflow.world)
    items = list(load(workflow)["inventory"].values())
    with pytest.raises(ValueError, match="26.70"):
        save(
            workflow,
            [*items, {**items[0], "slot": 1}, {"slot": 2, "name": "minecraft:ice_ball", "count": 16}],
            write_precondition=lambda: level.write_bytes(older),
        )
    assert _read(workflow.world) == before
    assert save(workflow, [*items, {"slot": 3, "name": "minecraft:ice_ball", "count": 1}])["success"]
    assert load_player_nbt(_read(workflow.world)[TARGET]).tag["Inventory"][0].save_to() == originals[0].save_to()


def test_offhand_parity_is_world_scoped_and_rechecked_before_writing(workflow):
    from tests.test_root_equipment import empty_root_entry

    level = workflow.world / "level.dat"
    default = metadata(version=(1, 26, 70, 3, 0))
    enabled = metadata(version=(1, 26, 70, 3, 0), offhand=True)
    player = load_player_nbt(_read(workflow.world)[TARGET])
    player.tag["Offhand"] = nbt.ListTag([empty_root_entry()])
    _write(workflow.world, {TARGET: save_player_nbt(player)})
    before = _read(workflow.world)
    item = [{"slot": -106, "name": "minecraft:calcite_pillar", "count": 2}]
    level.write_bytes(default)
    with pytest.raises(ValueError, match="Schildhand"):
        save(workflow, item)
    level.write_bytes(enabled)
    assert load(workflow)["offhand_parity"]
    with pytest.raises(ValueError, match="Nebenhand-Experiment"):
        save(workflow, item, write_precondition=lambda: level.write_bytes(default))
    assert _read(workflow.world) == before
    level.write_bytes(enabled)
    assert save(workflow, item)["success"]
    assert load(workflow)["inventory"][-106]["count"] == 2
    level.write_bytes(default)
    saved = load(workflow)
    assert not saved["offhand_parity"]
    assert save(workflow, [*saved["inventory"].values(), {"slot": 0, "name": "minecraft:stone", "count": 1}])["success"]
