"""Change plans read fresh, complete targets and validate all other identities."""

import os
from contextlib import closing
from pathlib import Path
from unittest.mock import Mock

import pytest

from mcbe_editor import entities, native_actors, native_discovery, nbt, villager_service, villagers
from mcbe_editor.bedrock_nbt import LOAD_KWARGS
from mcbe_editor.leveldb_readonly import ReadonlyLevelDbAdapter, WorldChangedWhileReadingError
from mcbe_editor.leveldb_writer import LevelDbWriter
from tests.test_entities import EntityDb, add_actor, entity_tag
from tests.test_readonly_format_regressions import _key, _new_file, _table, _world_db
from tests.test_villager_workflow import villager_world as villager_world
from tests.test_villagers import populated_db, selection


def test_workspace_projects_only_union_of_selected_actors_and_preserves_originals(monkeypatch):
    db, first = populated_db()
    second = add_actor(db, entity_tag(2), suffix=b"abcdefgh")
    ignored = add_actor(db, entity_tag(3), suffix=b"ignored!")
    snapshot = villagers._scan(db)
    chosen = [item for item in selection(villagers.scan_villagers(db)) if item["id"] != entities.entity_id(ignored)]
    changes = {"heal": True}
    expected = villagers.prepare_villager_changes(db, chosen, changes, _snapshot=snapshot)
    previews = []
    for item in chosen:
        single = villagers.prepare_villager_changes(db, [item], changes, _snapshot=snapshot)
        previews.append({"selection": [item], "changes": changes, "plan_digest": villager_service.plan_digest(single)})

    project = Mock(wraps=villagers._project)
    load = Mock(wraps=nbt.load)
    monkeypatch.setattr(villagers, "_project", project)
    monkeypatch.setattr(nbt, "load", load)
    db.iter_items = Mock(wraps=db.iter_items)
    plan = villager_service.prepare_workspace_changes(db, previews)

    db.iter_items.assert_called_once()
    assert [call.args[0].key for call in project.call_args_list] == [first, second]
    assert [call.kwargs.get("root_fields") for call in load.call_args_list if call.args[0] == db.records[ignored]] == [frozenset({"UniqueID"})]
    assert set(plan.writes) == {first, second}
    assert plan.writes == expected.writes and plan.before_records == expected.before_records
    assert "UnknownPluginData" in nbt.load(plan.writes[first], **LOAD_KWARGS).tag


def test_selected_rows_keep_global_identity_index_legacy_and_village_evidence():
    db = EntityDb()
    key = add_actor(db, entity_tag(42))
    chosen = selection(villagers.scan_villagers(db))
    add_actor(db, entity_tag(43), suffix=b"abcdefgh")
    db.records[bytes(8) + b"\x32"] = entity_tag(42, identifier="minecraft:cow").save_to() + entity_tag(44).save_to()
    db.records[b"VILLAGE_bad_DWELLERS"] = b"bad"
    db.records[b"digpbad"] = key[-8:]
    db.records[b"actorprefixtruncat!"] = db.records[key][:-1]
    full, rows = villagers._scan(db)

    scan, selected = villagers._scan_selection(db, chosen)
    identity = chosen[0]["id"]
    assert selected == {identity: rows[identity]}
    assert not selected[identity]["editable"]
    assert scan.scanned_entities == full.scanned_entities == 4
    assert scan.legacy_records == full.legacy_records == 1
    assert scan.village_records == full.village_records and scan.index_records == full.index_records
    assert {"duplicate_unique_id", "unreadable_actor", "invalid_actor_index", "unsupported_village_record"} <= {item["code"] for item in scan.diagnostics}
    assert not villagers.prepare_villager_changes(db, chosen, {"heal": True}).writes


@pytest.mark.parametrize("limit", ["MAX_ENTITY_RECORDS", "MAX_INDEX_REFERENCES"])
def test_unselected_actors_still_count_towards_limits(limit, monkeypatch):
    db = EntityDb()
    add_actor(db, entity_tag(1))
    chosen = selection(villagers.scan_villagers(db))
    add_actor(db, entity_tag(2), suffix=b"abcdefgh")
    monkeypatch.setattr(entities, limit, 1)
    with pytest.raises(ValueError, match="zu viele"):
        villagers.prepare_villager_changes(db, chosen, {"heal": True})


def test_change_selection_ignores_map_projection_and_identity_shortcut_for_target():
    db, key = populated_db()
    reduced = nbt.load(db.records[key], **LOAD_KWARGS)
    del reduced.tag["UnknownPluginData"]
    identity = entities.entity_id(key)
    scan, _ = villagers._scan(db, map_roots={key: reduced}, other_actor_ids={key: 1}, selected_ids=frozenset({identity}))
    assert scan.records[identity].value == db.records[key]
    assert "UnknownPluginData" in scan.records[identity].tag


def test_real_helper_and_python_fallback_produce_byte_identical_plans(tmp_path, monkeypatch):
    monkeypatch.delenv("MCBE_NATIVE_SCAN", raising=False)
    monkeypatch.setattr(native_discovery, "_MIN_LEVEL_BYTES", 1)
    monkeypatch.setattr(native_discovery.os, "process_cpu_count", lambda: 5, raising=False)
    monkeypatch.setattr(native_actors, "_MIN_ACTORS", 1)
    if native_discovery._executable() is None:
        pytest.skip("Build with python scripts/build_scan.py to exercise the real Rust process")
    db, selected = populated_db()
    chosen = selection(villagers.scan_villagers(db))
    other = add_actor(db, entity_tag(2), suffix=b"abcdefgh")
    db.records[b"unrelated"] = b"terrain"
    entries = [(_key(k, 1), v) for k, v in sorted(db.iter_items())]
    data = _table([entries], 4)
    root = _world_db(tmp_path, manifest=_new_file(1, 3, data, entries[0][0], entries[-1][0]))
    (root / "000003.ldb").write_bytes(data)
    expected = villagers.prepare_villager_changes(db, chosen, {"heal": True}, _snapshot=villagers._scan(db))

    with closing(ReadonlyLevelDbAdapter(str(root))) as reader:
        monkeypatch.setattr(reader, "iter_items", lambda: pytest.fail("unexpected full scan"))
        load = Mock(wraps=nbt.load)
        monkeypatch.setattr(nbt, "load", load)
        scan, _ = villagers._scan_selection(reader, chosen)
        assert scan.scanned_records == len(db.records)
        assert [call.args[0] for call in load.call_args_list] == [db.records[selected]]
        assert villagers.prepare_villager_changes(reader, chosen, {"heal": True}) == expected

        # If the separate actor helper is unavailable, the same fresh rows
        # undergo Python identity checks. Discard all reduced data on fallback.
        monkeypatch.setattr(native_actors, "unselected_actor_ids", lambda *_: {})
        assert villagers.prepare_villager_changes(reader, chosen, {"heal": True}) == expected
        assert any(call.args[0] == db.records[other] for call in load.call_args_list)


def test_fresh_projection_rechecks_content_token_and_detects_duplicate_before_plan(villager_world, monkeypatch):
    world, _ = villager_world
    monkeypatch.setattr(native_discovery, "helper_enabled", lambda: True)
    with closing(ReadonlyLevelDbAdapter(str(Path(world) / "db"))) as reader:
        chosen = selection(villagers.scan_villagers(reader))[:1]
        rows = list(reader.iter_items())
        projection = Mock(return_value=(len(rows), rows))
        monkeypatch.setattr(native_discovery, "try_scan", projection)
        assert villagers.prepare_villager_changes(reader, chosen, {"heal": True}).writes
        selected = next(value for key, value in rows if entities.entity_id(key) == chosen[0]["id"])
        rows.append((b"actorprefixduplicat", selected))
        assert not villagers.prepare_villager_changes(reader, chosen, {"heal": True}).writes
        assert projection.call_count == 2
        monkeypatch.setattr(reader, "content_token", Mock(side_effect=[reader.content_token(), ("changed", (), ())]))
        with pytest.raises(WorldChangedWhileReadingError):
            villagers.prepare_villager_changes(reader, chosen, {"heal": True})


@pytest.mark.parametrize("native_enabled", [False, True])
def test_python_selection_detects_in_place_table_change(tmp_path, monkeypatch, native_enabled):
    monkeypatch.setenv("MCBE_NATIVE_SCAN", "1" if native_enabled else "0")
    db, selected = populated_db()
    chosen = selection(villagers.scan_villagers(db))
    entries = [(_key(k, 1), v) for k, v in sorted(db.iter_items())]
    data = _table([entries], 0)
    root = _world_db(tmp_path, manifest=_new_file(1, 3, data, entries[0][0], entries[-1][0]))
    table = root / "000003.ldb"
    table.write_bytes(data)
    before = table.stat()
    with closing(ReadonlyLevelDbAdapter(str(root))) as reader:
        original = reader.iter_items

        def changing():
            for key, value in original():
                yield key, value
                if key == selected:
                    os.utime(table, ns=(before.st_atime_ns, before.st_mtime_ns + 5_000_000_000))

        monkeypatch.setattr(reader, "iter_items", changing)
        with pytest.raises(WorldChangedWhileReadingError):
            villagers.prepare_villager_changes(reader, chosen, {"heal": True})


def test_writer_revalidates_complete_originals_without_native_discovery(villager_world, monkeypatch):
    world, _ = villager_world
    monkeypatch.setattr(native_discovery, "helper_enabled", lambda: True)
    monkeypatch.setattr(native_discovery, "try_scan", lambda *_args, **_kwargs: pytest.fail("unexpected native scan under writer lock"))
    with closing(LevelDbWriter(str(Path(world) / "db"))) as writer:
        chosen = selection(villagers.scan_villagers(writer))[:1]
        plan = villagers.prepare_villager_changes(writer, chosen, {"heal": True})
        assert len(plan.writes) == 1
        key, value = next(iter(plan.writes.items()))
        assert plan.before_records[key] == writer.get(key)
        assert "UnknownAddonState" in nbt.load(value, **LOAD_KWARGS).tag
