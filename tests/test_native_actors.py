"""Read-only villager maps must keep every identity and diagnostic."""

import io
import struct
from pathlib import Path

import pytest

from mcbe_editor import discovery_scan, entities, native_actors, native_discovery, nbt, read_operation, villager_service, villagers
from mcbe_editor.services import BedrockEditorService
from tests.test_entities import EntityDb, add_actor, entity_tag
from tests.test_nbt_projection import sample
from tests.test_readonly_format_regressions import _snapshot
from tests.test_villager_map_players import _bytes, _write
from tests.test_villager_workflow import villager_world as villager_world

TARGETS = villagers.VILLAGER_IDENTIFIERS


@pytest.fixture(autouse=True)
def allow_small_records(monkeypatch):
    monkeypatch.setattr(native_actors, "_MIN_ACTORS", 1)
    monkeypatch.delenv("MCBE_NATIVE_SCAN", raising=False)


@pytest.fixture
def executable():
    if native_discovery._executable() is None:
        pytest.skip("Build with python scripts/build_scan.py to exercise the real Rust process")


@pytest.mark.parametrize("uid", [-(2**63), 0, 2**63 - 1])
def test_real_helper_validates_nested_fields_and_binary_storage_key(executable, uid):
    tag = sample()
    tag["UniqueID"] = nbt.LongTag(uid)
    tag["StorageKey"] = nbt.StringTag(nbt.utf8_escape_decoder(b"\xff\x01\x00\x02"))
    tag["nested"] = nbt.CompoundTag({"UniqueID": nbt.LongTag(11)})
    raw = _bytes(tag)
    records = [(b"actorprefixok", raw)]
    for i, bad in enumerate(
        [raw[:end] for end in range(len(raw))]
        + [
            raw + b"extra",
            raw[:-1] + raw[3:],
            raw[:-1] + b"\x01\x01\0\xff\0\0",
            _bytes(nbt.CompoundTag({"UniqueID": nbt.IntTag(3)})),
            _bytes(nbt.CompoundTag({"nested": tag})),
        ]
    ):
        records.append((b"actorprefix" + str(i).encode(), bad))
    assert native_actors.other_actor_ids(tuple(records), TARGETS) == {b"actorprefixok": uid}


def test_conflicting_aliases_and_unreadable_records_still_use_python(executable):
    db = EntityDb()
    cow = entity_tag(17, identifier="minecraft:cow")
    key = add_actor(db, cow)
    cow["Id"] = nbt.StringTag("minecraft:villager")
    add_actor(db, cow, suffix=b"abcdefgh")
    db.records[b"actorprefixbad"] = b"broken"
    ids = native_actors.other_actor_ids(tuple(db.iter_items()), TARGETS)
    assert ids == {key: 17}
    expected = villagers.scan_villagers(db)
    actual = villagers.scan_result(*villagers._scan(db, other_actor_ids=ids))
    assert actual == expected
    assert {"duplicate_unique_id", "unreadable_actor"} <= {issue["code"] for issue in actual["diagnostics"]}


def test_map_matches_full_scan_including_collisions_and_count_limits(villager_world, executable, monkeypatch):
    world, _ = villager_world
    key = b"actorprefixabcdefgh"
    _write(world, {key: _bytes(entity_tag(9007199254740993, identifier="minecraft:cow"))})
    before = _snapshot(Path(world) / "db")
    expected = villager_service.scan(BedrockEditorService({}, {}), world)
    service = BedrockEditorService({}, {})
    service.list_players(world)
    calls = []
    real = native_actors.other_actor_ids

    def checked(*args):
        result = real(*args)
        calls.append(result)
        return result

    monkeypatch.setattr(native_actors, "other_actor_ids", checked)
    actual = villager_service.scan(service, world)
    assert calls == [{key: 9007199254740993}]
    assert actual == expected
    assert actual["summary"]["scanned_entities"] == 3
    assert any(d["code"] == "duplicate_unique_id" for d in actual["diagnostics"])
    fresh = BedrockEditorService({}, {})
    fresh.list_players(world)
    monkeypatch.setattr(entities, "MAX_ENTITY_RECORDS", 2)
    with pytest.raises(ValueError, match="zu viele"):
        villager_service.scan(fresh, world)
    assert not fresh._villager_directory._entries
    assert _snapshot(Path(world) / "db") == before


@pytest.mark.parametrize("reason", ["disabled", "missing", "busy", "limit", "offset", "protocol", "unsupported"])
def test_unavailable_or_malformed_response_falls_back(tmp_path, monkeypatch, reason):
    raw = _bytes(sample())
    items = ((b"actorprefixa", raw), (b"actorprefixb", raw))
    monkeypatch.setattr(native_discovery, "_ROOT", tmp_path)
    if reason != "missing":
        monkeypatch.setattr(native_discovery, "_executable", lambda: tmp_path / "fake")

    def respond(exe, send, receive):
        if reason == "offset":
            return struct.pack("<II", raw.index(b"UniqueID") + 8, len(raw))
        if reason == "protocol":
            return receive(io.BytesIO(b"short"), 2)
        pytest.fail("unexpected launch")

    monkeypatch.setattr(native_discovery, "_exchange", respond)
    if reason == "disabled":
        monkeypatch.setenv("MCBE_NATIVE_SCAN", "0")
    elif reason == "limit":
        monkeypatch.setattr(native_actors, "_MAX_INPUT", 1)
    elif reason == "busy":
        import threading

        monkeypatch.setattr(discovery_scan, "_slot", threading.Lock())
        discovery_scan._slot.acquire()
    elif reason == "unsupported":
        monkeypatch.setattr(nbt, "MAX_DEPTH", 12)
    assert native_actors.other_actor_ids(items, TARGETS) == {}
    assert discovery_scan._slot.locked() == (reason == "busy")


def test_cancel_before_native_map_does_not_start_fallback(tmp_path, monkeypatch):
    monkeypatch.setattr(native_discovery, "_executable", lambda: tmp_path / "fake")

    def cancel(*args, **kw):
        raise read_operation.ReadStoppedError

    with read_operation.observe(cancel), pytest.raises(read_operation.ReadStoppedError):
        native_actors.other_actor_ids(((b"actorprefix", _bytes(sample())),), TARGETS)
    assert not discovery_scan._slot.locked()
