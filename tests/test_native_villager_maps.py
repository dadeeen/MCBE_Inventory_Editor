"""The native list projection must preserve Python permissions and original detail bytes."""

import hashlib
import io
import struct

import pytest

from mcbe_editor import native_actors, native_discovery, nbt, villager_service, villagers
from mcbe_editor.services import BedrockEditorService
from tests.test_entities import EntityDb, add_actor, entity_tag
from tests.test_villager_career import career_tag
from tests.test_villager_inventory import _slot, _supplies
from tests.test_villager_workflow import villager_world as villager_world


@pytest.fixture
def executable(monkeypatch):
    monkeypatch.delenv("MCBE_NATIVE_SCAN", raising=False)
    monkeypatch.setattr(native_actors, "_MIN_VILLAGERS", 1)
    if native_discovery._executable() is None:
        pytest.skip("Build with python scripts/build_scan.py to exercise the real Rust process")


def _check_map(db):
    expected = villagers.scan_villagers(db)
    roots = native_actors.villager_map_roots(tuple(db.iter_items()), villagers.VILLAGER_IDENTIFIERS)
    scan, rows = villagers._scan(db, map_roots=roots)
    assert villagers.scan_result(scan, rows) == expected
    for identifier, record in scan.records.items():
        if record.key in roots:
            assert record.named_tag is roots[record.key]
        original = db.records[record.key]
        assert record.value == original
        assert rows[identifier]["revision"] == hashlib.sha256(original).hexdigest()
    return roots, list(rows.values())


def test_small_map_skips_native_process(monkeypatch, tmp_path):
    db = EntityDb()
    add_actor(db, entity_tag(17))
    monkeypatch.setattr(native_actors, "_MIN_VILLAGERS", 2)
    monkeypatch.delenv("MCBE_NATIVE_SCAN", raising=False)
    monkeypatch.setattr(native_discovery, "_executable", lambda: tmp_path / "fake")
    monkeypatch.setattr(native_discovery, "_exchange", lambda *_: pytest.fail("unexpected launch"))
    assert native_actors.villager_map_roots(tuple(db.iter_items()), villagers.VILLAGER_IDENTIFIERS) == {}


@pytest.mark.parametrize("extra", [b"", b"!"])
def test_map_response_allocation_is_bounded_by_actual_batch(monkeypatch, tmp_path, extra):
    db = EntityDb()
    key = add_actor(db, entity_tag(17))
    raw = db.records[key]
    frame = struct.pack("<II", raw.index(b"UniqueID") + 8, len(raw)) + raw
    reads = []

    class Pipe(io.BytesIO):
        def read(self, size=-1):
            reads.append(size)
            return super().read(size)

    def exchange(_exe, send, receive):
        count = send(lambda _data: None)
        return receive(Pipe(native_actors._MAP_MAGIC + struct.pack("<I", count) + frame + extra), count)

    monkeypatch.delenv("MCBE_NATIVE_SCAN", raising=False)
    monkeypatch.setattr(native_actors, "_MIN_VILLAGERS", 1)
    monkeypatch.setattr(native_discovery, "_executable", lambda: tmp_path / "fake")
    monkeypatch.setattr(native_discovery, "_exchange", exchange)
    roots, _ = _check_map(db)
    assert reads == [12, len(frame) + 1]
    assert set(roots) == (set() if extra else {key})


def test_incidental_marker_discards_projected_tree_but_keeps_collision_and_ambiguous_alias(executable):
    db = EntityDb()
    cow = entity_tag(17, identifier="minecraft:cow")
    cow["CustomName"] = nbt.StringTag("minecraft:villager")
    cow["Inventory"] = nbt.ListTag([nbt.CompoundTag()] * 1500)
    add_actor(db, cow)
    villager = add_actor(db, entity_tag(17), suffix=b"resident")
    ambiguous = entity_tag(23, identifier="minecraft:cow")
    ambiguous["Id"] = nbt.StringTag("minecraft:villager_v2")
    conflict = add_actor(db, ambiguous, suffix=b"conflict")
    roots, rows = _check_map(db)
    assert set(roots) == {villager, conflict}
    assert {"duplicate_unique_id", "ambiguous_identifier"} <= {issue["code"] for row in rows for issue in row["issues"]}


def test_wrong_identity_in_second_response_discards_entire_projection(monkeypatch, tmp_path):
    db = EntityDb()
    key = add_actor(db, entity_tag(17))
    add_actor(db, entity_tag(23), suffix=b"abcdefgh")
    raw = db.records[key]
    frame = struct.pack("<II", raw.index(b"UniqueID") + 8, len(raw)) + raw
    monkeypatch.delenv("MCBE_NATIVE_SCAN", raising=False)
    monkeypatch.setattr(native_actors, "_MIN_VILLAGERS", 1)
    monkeypatch.setattr(native_discovery, "_executable", lambda: tmp_path / "fake")
    monkeypatch.setattr(native_discovery, "_exchange", lambda *_: frame * 2)
    roots, rows = _check_map(db)
    assert roots == {} and [row["unique_id"] for row in rows] == ["17", "23"]


@pytest.mark.parametrize("case", ["ordinary", "modifier", "effect", "sparse", "unknown_buy_b", "wrong_buy_b_type", "protected_inventory"])
def test_villager_map_preserves_health_trades_equipment_and_inventory(executable, case):
    db = EntityDb()
    tag = career_tag()
    tag["UniqueID"] = nbt.LongTag(2**53 + 1)
    tag["CustomName"] = nbt.StringTag("Bücherwurm")
    tag["ChestItems"] = _supplies()
    tag["Armor"] = nbt.ListTag([_slot(0), _slot(1, "minecraft:iron_chestplate", 1)])
    tag["Mainhand"] = nbt.ListTag([_slot(0, "minecraft:book", 1)])
    health = tag["Attributes"][0]
    tag["Attributes"] = nbt.ListTag([nbt.CompoundTag({"Name": nbt.StringTag("minecraft:movement")}), health])
    recipe = tag["Offers"]["Recipes"][-1]
    recipe["buyB"] = nbt.CompoundTag()
    if case == "modifier":
        health["Modifiers"] = nbt.ListTag([nbt.CompoundTag({"Amount": nbt.FloatTag(2)})])
    elif case == "effect":
        tag["ActiveEffects"] = nbt.ListTag([nbt.CompoundTag({"Id": nbt.ByteTag(21)})])
    elif case == "sparse":
        del health["Current"], health["Max"]
    elif case == "unknown_buy_b":
        # Dropping the only unknown field would turn a malformed input into a valid empty stack.
        recipe["buyB"]["Opaque"] = nbt.IntTag(1)
    elif case == "wrong_buy_b_type":
        recipe["buyB"] = nbt.IntTag(0)
    elif case == "protected_inventory":
        for slot in tag["ChestItems"]:
            slot["Opaque"] = nbt.ByteTag(1)
    key = add_actor(db, tag)
    roots, [row] = _check_map(db)
    assert key in roots and "UnknownPassiveState" not in roots[key].tag
    assert row["unique_id"] == "9007199254740993"
    assert row["health"]["editable"] is (case not in {"modifier", "effect"})
    assert row["health"]["current"] == (20 if case == "sparse" else 12)
    malformed_cost = case in {"unknown_buy_b", "wrong_buy_b_type"}
    assert row["career"]["tier_editable"] is not malformed_cost
    assert row["trades"]["offers"][-1]["buy_b"] == ({"name": None, "count": None, "damage": None} if malformed_cost else None)
    assert row["trade_count"] == 5 and row["equipment_count"] == 2
    assert row["inventory_editable"] is (case != "protected_inventory")


def test_unreadable_records_use_python_and_other_mobs_still_block_duplicate_ids(executable):
    db = EntityDb()
    key = add_actor(db, entity_tag(17))
    add_actor(db, entity_tag(17, identifier="minecraft:cow"), suffix=b"abcdefgh")
    raw = db.records[key]
    db.records[b"actorprefixtruncat!"] = raw[:-1]
    db.records[b"actorprefixunknown!"] = raw[:-1] + b"\x7f\x01\x00X\x00"
    # A non-UTF-8 field name is readable by the Bedrock escape decoder only.
    escaped = add_actor(db, entity_tag(23), suffix=b"escaped!")
    db.records[escaped] = db.records[escaped][:-1] + b"\x01\x01\x00\xff\x00\x00"
    roots, [row, fallback] = _check_map(db)
    assert set(roots) == {key}
    assert any(issue["code"] == "duplicate_unique_id" for issue in row["issues"])
    assert fallback["unique_id"] == "23" and fallback["editable"]


def test_map_retains_trade_costs_counters_and_enchantments_without_unrelated_stack_nbt(executable):
    db = EntityDb()
    tag = career_tag()
    recipe = tag["Offers"]["Recipes"][0]
    recipe["buyB"] = nbt.CompoundTag({"Name": nbt.StringTag("minecraft:book"), "Count": nbt.ByteTag(1)})
    recipe["sell"] = nbt.CompoundTag(
        {
            "Name": nbt.StringTag("minecraft:enchanted_book"),
            "Count": nbt.ByteTag(1),
            "Damage": nbt.ShortTag(0),
            "tag": nbt.CompoundTag(
                {
                    "ench": nbt.ListTag([nbt.CompoundTag({"id": nbt.ShortTag(26), "lvl": nbt.ShortTag(1)})]),
                    "opaque": nbt.StringTag("unrelated metadata"),
                }
            ),
        }
    )
    key = add_actor(db, tag)
    roots, [row] = _check_map(db)
    assert set(roots[key].tag["Offers"]["Recipes"][0]["sell"]["tag"]) == {"ench"}
    trade = row["trades"]["offers"][0]
    assert (trade["remaining"], trade["trader_experience"]) == (9, 1)
    assert trade["buy_b"]["name"] == "minecraft:book"
    assert trade["sell"]["enchantments"][0]["id"] == 26


def test_cached_detail_reloads_full_nbt_after_native_map(villager_world, executable, monkeypatch):
    world, _ = villager_world
    service = BedrockEditorService({}, {})
    service.list_players(world)
    projected = {}
    real = native_actors.villager_map_roots

    def checked(*args):
        roots = real(*args)
        projected.update(roots)
        return roots

    monkeypatch.setattr(native_actors, "villager_map_roots", checked)
    result = villager_service.scan(service, world)
    assert len(projected) == 2
    assert all("UnknownAddonState" not in root.tag for root in projected.values())
    row = result["villagers"][0]
    detail = villager_service.detail(service, world, row["id"], row["revision"], result["world_revision"])
    assert detail["nbt"]["value"]["UnknownAddonState"] == {"type": "LongTag", "value": "9223372036854775807"}
    assert detail["trades"]["offers"][0]["buy_a"]["count"] == 3
