"""Verify that read-only scan reuse is interchangeable with fresh discovery."""

import pytest

from mcbe_editor import discovery, nbt, read_operation, villager_service
from mcbe_editor.leveldb_readonly import ReadonlyLevelDbAdapter
from mcbe_editor.players import encode_player_key
from mcbe_editor.services import BedrockEditorService
from tests.test_villager_map_players import _bytes, _player, _write
from tests.test_villager_workflow import villager_world as villager_world


@pytest.fixture
def passes(monkeypatch):
    seen = []
    real = ReadonlyLevelDbAdapter.iter_items

    def counted(db):
        seen.append(1)
        yield from real(db)

    monkeypatch.setattr(ReadonlyLevelDbAdapter, "iter_items", counted)
    return seen


@pytest.mark.parametrize("players_first", [False, True])
def test_one_complete_pass_matches_two_independent_scans_in_either_order(villager_world, passes, players_first):
    world, _ = villager_world
    unknown = _player()
    unknown["EnderChestInventory"] = nbt.ListTag([], 10)
    other = nbt.CompoundTag({"identifier": nbt.StringTag("minecraft:cow"), "UniqueID": nbt.LongTag(9007199254740993)})
    _write(
        world,
        {
            b"unusual": _bytes(unknown),
            b"player_one": _bytes(_player()),
            b"\xffPlAyEr": b"broken player",
            b"actorprefixabcdefgh": _bytes(other),
            b"digpbad": b"broken index",
            b"VILLAGE_test_INFO": b"bad village",
            b"\0" * 8 + b"\x32": b"bad legacy",
            b"\0" * 12 + b"\x32": _bytes(other),
        },
    )
    expected_players = BedrockEditorService({}, {}).list_players(world)
    expected_villagers = villager_service.scan(BedrockEditorService({}, {}), world)
    assert len(passes) == 2
    passes.clear()
    service = BedrockEditorService({}, {})
    if players_first:
        assert service.list_players(world) == expected_players
    view = villager_service.scan(service, world)
    assert view == expected_villagers
    assert view["summary"]["legacy_records"] == 2
    markers = villager_service.map_players(service, world, view["world_revision"])
    assert {row["player_key"] for row in markers["map_players"]} == {encode_player_key(b"unusual"), encode_player_key(b"player_one")}
    assert service.list_players(world) == expected_players
    assert len(passes) == 1


@pytest.mark.parametrize("limit", ["_MAX_RECORDS", "_MAX_BYTES"])
def test_over_budget_drops_the_entire_subset(villager_world, passes, monkeypatch, limit):
    world, _ = villager_world
    monkeypatch.setattr(discovery, limit, 1)
    service = BedrockEditorService({}, {})
    service.list_players(world)
    assert len(villager_service.scan(service, world)["villagers"]) == 2
    assert len(passes) == 2


def test_changed_world_cannot_reuse_old_entities(villager_world, passes):
    world, _ = villager_world
    service = BedrockEditorService({}, {})
    service.list_players(world)
    _write(world, {b"actorprefixchanged": b"invalid actor"})
    view = villager_service.scan(service, world)
    assert view["summary"]["diagnostic_count"] > 0
    assert len(passes) == 2


def test_preview_bypasses_matching_entity_subset(villager_world, passes):
    world, _ = villager_world
    view = villager_service.scan(BedrockEditorService({}, {}), world)
    passes.clear()
    service = BedrockEditorService({}, {})
    service.list_players(world)
    row = view["villagers"][0]
    selection = [{"id": row["id"], "revision": row["revision"]}]
    villager_service.preview(service, world, view["world_revision"], selection, {"heal": True})
    assert len(passes) == 2
    assert villager_service.scan(service, world) == view
    assert len(passes) == 2


@pytest.mark.parametrize("failure", ["cancel", "missing_token", "different_token"])
def test_unverified_discovery_never_publishes_a_subset(villager_world, passes, monkeypatch, failure):
    world, _ = villager_world
    service = BedrockEditorService({}, {})
    token = ReadonlyLevelDbAdapter.content_token
    calls = 0

    def unstable(db):
        nonlocal calls
        calls += 1
        if calls < 2:
            return token(db)
        if failure == "missing_token":
            raise OSError("Unverified scan")
        return (*token(db), "changed")

    def stop_after_first_record(db):
        yield next(original(db))
        raise read_operation.ReadStoppedError()

    with monkeypatch.context() as patch:
        if failure == "cancel":
            original = ReadonlyLevelDbAdapter.iter_items
            patch.setattr(ReadonlyLevelDbAdapter, "iter_items", stop_after_first_record)
            with pytest.raises(read_operation.ReadStoppedError):
                service.list_players(world)
        else:
            patch.setattr(ReadonlyLevelDbAdapter, "content_token", unstable)
            service.list_players(world)
    assert len(villager_service.scan(service, world)["villagers"]) == 2
    assert len(passes) == 2
