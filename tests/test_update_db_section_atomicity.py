"""Section planning uses recovered inputs and publishes only complete candidates."""

from __future__ import annotations

import base64
import copy
import hashlib
import json
import sys
from unittest.mock import Mock

import pytest

from tests.test_update_db import update_db
from tests.test_update_source_quality import _members
from tests.test_update_source_quality import updater as updater


@pytest.mark.parametrize("full_noop", [False, True])
def test_external_edit_at_confirmation_is_neither_overwritten_nor_certified(updater, monkeypatch, full_noop):
    if full_noop:
        assert updater.run()[0] == 0
        assert updater.run("--dry-run")[1]["status"] == "current"
    else:
        db = updater.read_db()
        db["effects"] = {}
        updater.write_db(db)
    edited = {}

    def edit_while_confirming(_prompt):
        db = updater.read_db()
        db["items"]["minecraft:stone"] = ["Mein Stein", "My Stone"]
        updater.write_db(db)
        edited.update(updater.snapshot())
        return "j"

    monkeypatch.setattr("builtins.input", edit_while_confirming)
    monkeypatch.setattr(sys, "argv", ["update_db.py", "--cache", *([] if full_noop else ["--only", "effects"])])
    with pytest.raises(RuntimeError, match="während der Prüfung geändert"):
        update_db.main()
    assert updater.snapshot() == edited
    assert not update_db.item_db_transaction.journal_path((update_db.ITEM_DB_PATH,)).exists()
    if full_noop:
        assert not update_db.item_db_verification.item_db_verification_snapshot(updater.read_metadata(), update_db.ITEM_DB_PATH)["verified"]


@pytest.mark.parametrize("target", ["ITEM_DB_PATH", "SOURCE_VERSION_JSON", "SOURCE_VERSION_HISTORY"])
def test_preview_does_not_bind_to_a_concurrent_edit(updater, monkeypatch, target):
    verification = update_db.item_db_verification
    original = verification.record_update_review_plan

    def edit_before_receipt(**kwargs):
        with getattr(update_db, target).open("ab") as stream:
            stream.write(b" ")
        original(**kwargs)

    monkeypatch.setattr(verification, "record_update_review_plan", edit_before_receipt)
    with pytest.raises(RuntimeError, match="während der Prüfung geändert"):
        updater.run("--only", "effects", "--dry-run")
    assert not (update_db.CACHE_DIR / verification.UPDATE_REVIEW_PLAN_FILENAME).exists()


@pytest.mark.parametrize("defaults", [None, "legacy", {"max_damage": 123, "max_data_value": 654, "extra": True}])
def test_item_update_handles_legacy_defaults_and_preserves_valid_settings(updater, defaults):
    db = updater.read_db()
    db["defaults"] = defaults
    db["items"].pop("minecraft:stone")
    updater.write_db(db)
    before = updater.snapshot()
    assert updater.run("--only", "items", "--dry-run")[0] == 0
    assert updater.snapshot() == before
    assert updater.run("--only", "items")[0] == 0
    expected = defaults if isinstance(defaults, dict) else {"max_damage": 1561, "max_data_value": 32767}
    assert updater.read_db()["defaults"] == {**expected, "max_stack": 1}


@pytest.mark.parametrize(("section", "scope"), [("effects", "effects"), ("enchantments", "enchants")])
def test_numeric_key_collision_blocks_only_that_section_and_keeps_entry_order(updater, section, scope):
    from mcbe_editor.item_catalog_file import read_catalog_file

    db = updater.read_db()
    db["items"].pop("minecraft:stone")
    db[section]["01"] = ["Eigener Name", "Custom", *db[section]["1"][2:]]
    updater.write_db(db)
    before = read_catalog_file(update_db.ITEM_DB_PATH, bundled_path=update_db.BUNDLED_ITEM_DB_JSON)
    assert set(before["ITEM_DB_CONFLICTS"]) == {section}
    assert before["ITEM_DB_CONFLICTS"][section]["ids"] == [1]
    assert updater.run("--only", "items")[0] == 0
    assert "minecraft:stone" in updater.read_db()["items"]
    assert list(updater.read_db()[section].items()) == list(db[section].items())
    after = read_catalog_file(update_db.ITEM_DB_PATH, bundled_path=update_db.BUNDLED_ITEM_DB_JSON)
    assert after[section.upper()] == before[section.upper()]
    code, report = updater.run("--only", scope)
    assert code == 1
    assert report["blocked"][0]["section"] == section.upper()
    assert list(updater.read_db()[section].items()) == list(db[section].items())


def test_previous_release_follows_the_requested_section_after_a_partial_update(updater):
    assert updater.run()[0] == 0
    release = update_db.read_release_metadata()
    release["resource_pack_release"] = "v999.0.1"
    release["resource_pack_url"] = release["resource_pack_url"].replace("v999.0.0", "v999.0.1")
    updater.write_source()
    assert updater.run("--only", "effects")[0] == 0
    assert updater.run("--dry-run", "--only", "enchants")[1]["previous_release"] == "v999.0.0"
    assert updater.run("--dry-run", "--only", "effects")[1]["previous_release"] == "v999.0.1"
    report = updater.run("--dry-run")[1]
    assert report["previous_release"] is None
    assert report["previous_mixed"] is True


def test_entirely_blocked_attempt_preserves_last_source_and_history(updater):
    assert updater.run()[0] == 0
    before = updater.snapshot()
    previous = updater.read_metadata()
    release = update_db.read_release_metadata()
    release["resource_pack_release"] = "v999.0.1"
    release["resource_pack_url"] = release["resource_pack_url"].replace("v999.0.0", "v999.0.1")
    broken = _members()
    broken["metadata/vanilladata_modules/mojang-items.json"] = "{}"
    updater.write_source(broken)
    code, report = updater.run("--only", "items")
    assert code == 1
    assert report["status"] == "incomplete"
    assert "effective" not in report
    after = updater.snapshot()
    assert after["item_db.json"] == before["item_db.json"]
    assert after["source_version_history.json"] == before["source_version_history.json"]
    stored = updater.read_metadata()
    assert update_db.source_identity_from_metadata(stored) == update_db.source_identity_from_metadata(previous)
    assert stored["update_quality"]["sections"]["items"]["attempted_release"] == "v999.0.1"
    assert update_db.item_db_verification.VERIFICATION_FIELD not in stored


def test_preview_and_apply_compare_the_same_effective_catalog(updater):
    db = updater.read_db()
    db["effects"] = {}
    updater.write_db(db)
    before = updater.snapshot()
    code, preview = updater.run("--only", "effects", "--dry-run")
    assert code == 0
    assert updater.snapshot() == before
    assert preview["sections"]["effects"]["added"] > 0
    assert "effects" not in preview["effective"]["sections"]
    code, result = updater.run("--only", "effects")
    assert code == 0
    assert result["effective"] == preview["effective"]
    assert updater.read_db()["effects"]


def _stage_interrupted_update():
    targets = update_db.item_db_transaction.configured_targets(update_db.ITEM_DB_PATH, update_db.SOURCE_VERSION_JSON, update_db.SOURCE_VERSION_HISTORY)
    entries = []
    for target in targets:
        content = target.read_bytes() if target.exists() else None
        entries.append(
            {
                "path": str(target),
                "old": base64.b64encode(content).decode("ascii") if content is not None else None,
                "old_sha256": hashlib.sha256(content).hexdigest() if content is not None else None,
            }
        )
    update_db.item_db_transaction._save_journal(update_db.item_db_transaction.journal_path(targets), {"version": 1, "phase": "prepared", "entries": entries})
    return targets


@pytest.mark.parametrize("dry_run", [False, True])
@pytest.mark.parametrize("intermediate_metadata", ["wrong-generation", "invalid-json"])
def test_cli_recovers_before_reading_any_base_metadata(updater, dry_run, intermediate_metadata):
    assert updater.run()[0] == 0
    before = updater.snapshot()
    previous = updater.read_metadata()
    targets = _stage_interrupted_update()
    interrupted = copy.deepcopy(previous)
    interrupted["resource_pack_release"] = "v-uncommitted"
    interrupted["update_quality"]["sections"]["items"]["release"] = "v-uncommitted"
    update_db.SOURCE_VERSION_JSON.write_text(json.dumps(interrupted) if intermediate_metadata == "wrong-generation" else "{interrupted", encoding="utf-8")
    options = ("--only", "effects", "--dry-run") if dry_run else ("--only", "effects")
    code, report = updater.run(*options)
    assert code == 0
    assert report["previous_release"] == previous["resource_pack_release"]
    assert report["quality"]["sections"]["items"] == previous["update_quality"]["sections"]["items"]
    assert updater.snapshot() == before
    assert not update_db.item_db_transaction.journal_path(targets).exists()


def test_cli_recovers_bundled_limits_before_loading_curated_values(updater, monkeypatch):
    monkeypatch.setattr(update_db, "BUNDLED_ITEM_DB_JSON", update_db.ITEM_DB_PATH)
    _stage_interrupted_update()
    interrupted = updater.read_db()
    interrupted["stack_limits"]["minecraft:stone"] = 5
    updater.write_db(interrupted)
    update_db._bundled_limits.cache_clear()
    try:
        assert update_db._bundled_limits()["stack_limits"]["minecraft:stone"] == 5
        assert updater.run()[0] == 0
        assert updater.read_db()["stack_limits"]["minecraft:stone"] == 64
    finally:
        update_db._bundled_limits.cache_clear()


@pytest.mark.parametrize("managed", [False, True])
def test_cli_leaves_acknowledgement_only_for_a_managed_worker(updater, monkeypatch, managed):
    transaction = update_db.item_db_transaction
    targets = transaction.configured_targets(update_db.ITEM_DB_PATH, update_db.SOURCE_VERSION_JSON, update_db.SOURCE_VERSION_HISTORY)
    if managed:
        monkeypatch.setenv(transaction.PARENT_LOCK_ENV, str(targets[0]))
    else:
        monkeypatch.delenv(transaction.PARENT_LOCK_ENV, raising=False)
    assert updater.run()[0] == 0
    assert transaction.journal_path(targets).exists() is managed
    if managed:
        assert transaction.recover_item_db(targets) == "committed"
    with update_db.ITEM_DB_PATH.open("ab") as stream:
        stream.write(b"\n")
    assert updater.run("--dry-run")[0] == 0


@pytest.mark.parametrize("section", ["effects", "enchantments"])
def test_exact_duplicate_json_keys_are_isolated_and_never_reserialized(updater, section):
    from mcbe_editor.item_data import prepare_item_catalog

    path = update_db.ITEM_DB_PATH
    db = updater.read_db()
    db["items"].pop("minecraft:stone")
    key = f'"{section}": {{'
    path.write_text(json.dumps(db).replace(key, key + '"1": ' + json.dumps(db[section]["1"]) + ", ", 1), encoding="utf-8")
    before = updater.snapshot()
    catalog = prepare_item_catalog(path)
    assert catalog["ITEM_DB_CONFLICTS"][section]["ids"] == [1]
    assert not catalog[section.upper()]
    for options in (("--dry-run",), ("--only", "items")):
        with pytest.raises(RuntimeError, match="doppelten JSON-Schlüssel"):
            updater.run(*options)
        assert updater.snapshot() == before


@pytest.mark.parametrize("partial", ["registry", "definitions", "empty", "untracked"])
def test_incomplete_package_blocks_only_the_item_section(updater, partial):
    db = json.loads(update_db.BUNDLED_ITEM_DB_JSON.read_bytes())
    db["effects"] = {}
    updater.write_db(db)
    source = _members()
    if partial != "registry":
        source["metadata/vanilladata_modules/mojang-items.json"] = json.dumps({"data_items": [{"name": key} for key in db["addable_items"]]})
    if partial in ("empty", "untracked"):
        components = {} if partial == "empty" else {"minecraft:display_name": {"value": "Stone"}}
        source["behavior_pack/items/stone.json"] = json.dumps({"minecraft:item": {"description": {"identifier": "minecraft:stone"}, "components": components}})
    updater.write_source(source)
    for options in (("--dry-run",), ()):
        code, report = updater.run(*options)
        assert code == 1
        assert [entry["section"] for entry in report["blocked"]] == ["ITEMS"]
        assert ("Item-Registry" if partial == "registry" else "behavior_pack/items/") in report["blocked"][0]["reason"]
        result = updater.read_db()
        for key in ("items", "addable_items", "stack_limits", "durability", "behavior_item_source", "item_components"):
            assert result[key] == db[key]
    assert "38" in result["effects"]
    assert "verification" not in updater.read_metadata()


def test_unversioned_local_components_do_not_imply_previous_source_coverage(updater):
    db = updater.read_db()
    db.pop("behavior_item_source")
    db["item_components"] = {"allow_off_hand": {"addon:probe": {"value": True}}}
    updater.write_db(db)
    code, report = updater.run("--only", "items")
    assert code == 0
    assert not report["blocked"]


def test_update_replaces_malformed_quality_status_without_failing(updater):
    from mcbe_editor.update_db_report import snapshot_update_quality

    malformed = {"schema": 1, "sections": {"items": {"status": []}}}
    update_db.SOURCE_VERSION_JSON.write_text(json.dumps({"update_quality": malformed}), encoding="utf-8")
    assert snapshot_update_quality(malformed) == {}
    assert updater.run()[0] == 0
    assert updater.read_metadata()["update_quality"]["sections"]["items"]["status"] == "checked"


@pytest.mark.parametrize("dry_run", [False, True])
def test_damaged_item_components_preserve_all_item_fields_and_skip_unused_listing(updater, monkeypatch, dry_run):
    original = updater.read_db()
    original["effects"] = {}
    updater.write_db(original)
    members = _members()
    members["behavior_pack/items/probe.json"] = "{broken JSON"
    updater.write_source(members)
    listing = Mock(side_effect=AssertionError("Damaged item sources cannot consume Learn data"))
    monkeypatch.setattr(update_db, "resolve_microsoft_item_listing_snapshot", listing)
    code, report = updater.run(*(("--dry-run",) if dry_run else ()))
    assert code == 1 and report["applied"] is not dry_run
    assert report["quality"]["sections"]["items"]["status"] == "blocked"
    assert report["quality"]["sections"]["effects"]["status"] == "checked"
    assert "probe.json" in report["blocked"][0]["reason"]
    listing.assert_not_called()
    result = updater.read_db()
    for key in original.keys() - {"effects", "enchantments", "schema_version"}:
        assert result[key] == original[key], key
    assert ("38" in result["effects"]) is not dry_run
    if not dry_run:
        assert "verification" not in updater.read_metadata()
        updater.write_source(_members())
        monkeypatch.setattr(update_db, "resolve_microsoft_item_listing_snapshot", lambda **kwargs: ({}, {}))
        assert updater.run()[0] == 0
        assert update_db.item_db_verification.item_db_verification_snapshot(updater.read_metadata(), update_db.ITEM_DB_PATH)["verified"]


@pytest.mark.parametrize("failure", ["late-source", "audit"])
def test_rejected_complete_item_candidate_cannot_leak_names_limits_or_source_metadata(updater, monkeypatch, failure):
    assert updater.run()[0] == 0
    original = updater.read_db()
    original["effects"] = {}
    updater.write_db(original)
    metadata = updater.read_metadata()
    members = _members()
    members["resource_pack/texts/en_US.lang"] += "item.future_probe.name=Future Probe\n"
    members["resource_pack/texts/de_DE.lang"] += "item.future_probe.name=Quellenname\n"
    updater.write_source(members)
    monkeypatch.setattr(update_db, "merge_item_limits", lambda *args, **kwargs: ({"minecraft:future_probe": 0 if failure == "audit" else 16}, {}))
    if failure == "late-source":
        monkeypatch.setattr(update_db, "compute_block_item_ids", Mock(side_effect=RuntimeError("Synthetic late item source failure")))
    code, report = updater.run()
    assert code == 1 and report["applied"] is True
    assert report["quality"]["sections"]["items"]["status"] == "blocked"
    assert report["sections"]["items"] == {"added": 0, "removed": 0, "changed": 0}
    result = updater.read_db()
    for key in original.keys() - {"effects", "enchantments", "schema_version"}:
        assert result[key] == original[key], key
    assert "38" in result["effects"]
    assert updater.read_metadata()["update_quality"]["sections"]["items"]["locales"] == metadata["update_quality"]["sections"]["items"]["locales"]


@pytest.mark.parametrize("scope", ["items", "effects", "enchants"])
def test_scoped_update_preserves_unselected_legacy_sections_without_normalizing(updater, scope):
    original = updater.read_db()
    # Older installations omit optional descriptions and component fields.
    original["effects"] = {"1": ["Eigene Geschwindigkeit", "Custom speed"]}
    original["enchantments"] = {"17": ["Eigene Haltbarkeit", "Custom durability", 3]}
    original["items"] = {"minecraft:stone": ["Eigener Stein", "Custom stone"]}
    original.pop("item_components", None)
    updater.write_db(original)

    code, report = updater.run("--only", scope)

    assert code == 0 and report["applied"] is True
    result = updater.read_db()
    updated_keys = {"items": {"items"}, "effects": {"effects"}, "enchants": {"enchantments"}}[scope]
    for key in {"items", "effects", "enchantments"} - updated_keys:
        assert result[key] == original[key]
    if scope != "items":
        assert "item_components" not in result
        for key in original.keys() - {"schema_version", "effects", "enchantments"}:
            assert result[key] == original[key], key
