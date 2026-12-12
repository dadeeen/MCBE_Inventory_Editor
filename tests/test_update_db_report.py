import json

import pytest

from mcbe_editor.update_db_report import REPORT_PREFIX, audit_items, build_report, effective_changes, extract_report
from mcbe_editor.item_name_policy import EXPECTED_ITEM_NAME_DIFFERENCES
from scripts.update_db import complete_registry_names


def test_effective_changes_separate_already_active_limits_from_new_values(tmp_path):
    path = tmp_path / "stored.json"
    bundle = tmp_path / "bundle.json"
    bundle.write_text(json.dumps({"items": {}, "stack_limits": {"minecraft:stone": 64}}), encoding="utf-8")
    path.write_text('{"items": {}}', encoding="utf-8")
    limits = {"minecraft:stone": 64, "minecraft:new": 16}
    result = effective_changes(path, bundle, {"items": {}, "stack_limits": limits}, {"stack_limits": ({}, limits)})
    assert result == {"sections": {"stack_limits": {"added": 1, "removed": 0, "changed": 0}}, "already_active_limits": 1}
    path.write_text("{}", encoding="utf-8")
    assert effective_changes(path, bundle, {"items": {}}, {}) is None


@pytest.mark.parametrize(("old_value", "new_value", "already_active"), [(64, 16, 0), (None, 64, 1), (16, 64, 1)])
def test_canonical_stack_limit_masks_alias_changes(tmp_path, old_value, new_value, already_active):
    path = tmp_path / "stored.json"
    bundle = tmp_path / "bundle.json"
    alias, canonical = "minecraft:andesite", "minecraft:stone"
    bundle.write_text(json.dumps({"items": {}, "stack_limits": {canonical: 64}, "compat_item_aliases": {alias: canonical}}), encoding="utf-8")
    original = {alias: old_value} if old_value else {}
    proposed = {alias: new_value}
    path.write_text(json.dumps({"items": {}, "stack_limits": original}), encoding="utf-8")
    result = effective_changes(path, bundle, {"items": {}, "stack_limits": proposed}, {"stack_limits": (original, proposed)})
    assert result == {"sections": {}, "already_active_limits": already_active}


def test_effective_changes_include_source_precedence_without_a_stored_limit_diff(tmp_path):
    path = tmp_path / "stored.json"
    bundle = tmp_path / "bundle.json"

    def catalog(version, limit):
        return {
            "items": {},
            "stack_limits": {"minecraft:stone": limit},
            "behavior_item_source": {"resource_pack_release": version, "stack_limit_items": ["minecraft:stone"]},
        }

    bundle.write_text(json.dumps(catalog("v2.0.0", 64)), encoding="utf-8")
    path.write_text(json.dumps(catalog("v1.0.0", 16)), encoding="utf-8")
    result = effective_changes(path, bundle, catalog("v3.0.0", 16), {})
    assert result == {"sections": {"stack_limits": {"added": 0, "removed": 0, "changed": 1}}, "already_active_limits": 0}


def test_storing_the_visible_fallback_name_does_not_change_the_item_browser(tmp_path):
    path = tmp_path / "stored.json"
    bundle = tmp_path / "bundle.json"
    item = "minecraft:future_widget"
    raw = {"items": {}, "addable_items": [item]}
    bundle.write_text(json.dumps(raw), encoding="utf-8")
    path.write_text(json.dumps(raw), encoding="utf-8")
    raw["items"][item] = ["Future Widget", "Future Widget"]
    assert effective_changes(path, bundle, raw, {})["sections"] == {}
    raw["items"][item][0] = "Zukunftsobjekt"
    assert effective_changes(path, bundle, raw, {})["sections"]["items"]["changed"] == 1


def test_missing_registry_names_use_exact_reviewed_names_without_replacing_existing_names():
    assert complete_registry_names(
        {"minecraft:old": ("Alt", "Old")},
        ["minecraft:old", "minecraft:new", "minecraft:future"],
        {"minecraft:old": ["Anders", "Different"], "minecraft:new": ["Neu", "New"], "minecraft:removed": ["Weg", "Gone"]},
    ) == {
        "minecraft:old": ("Alt", "Old"),
        "minecraft:new": ("Neu", "New"),
    }


@pytest.mark.parametrize(
    "changed,metadata,blocked,state",
    [
        (False, False, [], "current"),
        (False, True, [], "metadata_only"),
        (False, "labels", [], "metadata_only"),
        (True, True, [], "available"),
        (True, False, [("effects", "missing IDs")], "incomplete"),
    ],
)
def test_report_classifies_content_metadata_and_partial_failures(changed, metadata, blocked, state):
    sections = {"items": ({"a": 1}, {"a": 2} if changed else {"a": 1})}
    if metadata == "labels":
        sections["confirmed_item_labels"] = ({}, {"a": ["Deutsch", "English"]})
    report = build_report(scope="items", release="v1", sections=sections, metadata_changed=metadata is True, audit=None, blocked=blocked)
    assert report["status"] == state
    assert report["scope"] == "items"
    assert report["sections"]["items"] == {"added": 0, "removed": 0, "changed": int(changed)}


def test_report_explains_content_changes_and_compares_source_versions():
    report = build_report(
        scope=None,
        previous_release="v1.26.40.05",
        release="v1.26.50.4",
        metadata_changed=True,
        audit=None,
        blocked=[],
        sections={
            "items": (
                {"minecraft:stone": ("Stein", "Stone"), "minecraft:canbreak": ("Zerstörbar", "Can break"), "minecraft:removed": ("Alt", "Old")},
                {"minecraft:stone": ("Stein", "Stone"), "minecraft:new": ("Neu", "New")},
            ),
            "stack_limits": ({}, {"minecraft:stone": 64, "minecraft:new": 16}),
            "effects": (
                {1: ("Tempo", "Speed", "Alt", "Old"), 2: ("Alt", "Old", "Text", "Text")},
                {1: ("Tempo", "Speed", "Neu", "New"), 2: ("Neu", "New", "Text", "Text"), 3: ("Extra", "Extra", "", "")},
            ),
            "durability": ({"minecraft:rod": 64, "minecraft:unchanged": 10}, {"minecraft:rod": 384, "minecraft:unchanged": 10}),
        },
    )
    assert report["previous_release"] == "v1.26.40.05"
    assert report["release"] == "v1.26.50.4"
    assert report["change_details"] == {
        "items": {"removed_non_items": ["minecraft:canbreak"]},
        "stack_limits": {"before_count": 0, "after_count": 2, "added_existing_items": 1},
        "effects": {"descriptions_only": 1, "other_changes": 1},
        "durability": {"changes": [{"id": "minecraft:rod", "before": 64, "after": 384}]},
    }
    assert report["sections"]["effects"] == {"added": 1, "removed": 0, "changed": 2}


def test_description_only_update_is_available_even_with_the_same_source_release():
    report = build_report(
        scope="effects",
        previous_release="v1",
        release="v1",
        sections={"effects": ({1: ("Tempo", "Speed", "", "")}, {1: ("Tempo", "Speed", "Beschreibung", "Description")})},
        metadata_changed=False,
        audit=None,
        blocked=[],
    )
    assert report["status"] == "available"
    assert report["change_details"]["effects"] == {"descriptions_only": 1, "other_changes": 0}
    assert "items" not in report["change_details"]


def test_audit_does_not_confuse_same_language_names_with_missing_translations():
    audit = audit_items(
        {"minecraft:test": ("Test", "Test")},
        ["minecraft:test"],
        {"minecraft:test": 64},
        {},
        {"de": {"minecraft:test": "Test"}, "en": {"minecraft:test": "Test"}},
        {},
        {},
    )
    assert audit == {"checked_items": 1, "issues": [], "expected_name_differences": []}


@pytest.mark.parametrize("identifier,expected_status", [("minecraft:future_widget", "current"), ("minecraft:bad ID", "incomplete")])
def test_missing_registry_names_do_not_hide_invalid_registry_ids(identifier, expected_status):
    audit = audit_items({}, [identifier], {}, {}, {}, {}, {})
    report = build_report(scope="items", release="v999.0.0", sections={}, metadata_changed=False, audit=audit, blocked=[])
    assert report["status"] == expected_status
    if expected_status == "incomplete":
        assert next(issue for issue in audit["issues"] if issue["code"] == "invalid_ids")["items"] == [identifier]


def test_audit_separates_errors_source_conflicts_and_preserved_names():
    audit = audit_items(
        {"bad ID": ("", "Name"), "minecraft:test": ("Erhaltener Name", "Test")},
        ["minecraft:missing", "minecraft:test"],
        {"minecraft:test": True},
        {"minecraft:test": -1},
        {"de": {"minecraft:test": "Offizieller Name"}},
        {"stack_limits": {"minecraft:test": 16}},
        {"stack_limits": {"minecraft:test": 64}},
    )
    issues = {issue["code"]: issue for issue in audit["issues"]}
    assert issues["invalid_ids"]["items"] == ["bad ID"]
    assert issues["missing_names"]["severity"] == "error"
    assert issues["missing_entries"]["items"] == ["minecraft:missing"]
    assert issues["invalid_stack_limits"]["severity"] == "error"
    assert issues["invalid_durability"]["severity"] == "error"
    assert issues["source_conflicts_stack_limits"]["severity"] == "warning"
    assert issues["name_differences_de"]["severity"] == "info"
    report = build_report(scope=None, release="v1", sections={}, metadata_changed=False, audit=audit, blocked=[])
    assert report["status"] == "incomplete"


def test_report_protocol_never_interprets_human_log_messages():
    report = {"schema": 1, "status": "metadata_only"}
    log = "Everything current\nAlles aktuell\n" + REPORT_PREFIX + json.dumps(report) + "\nDone\n"
    assert extract_report(log) == ("Everything current\nAlles aktuell\nDone\n", report)
    assert extract_report("Alles aktuell") == ("Alles aktuell", None)
    assert extract_report(REPORT_PREFIX + "bad JSON") == ("", None)


@pytest.mark.parametrize(
    "source,reason,warning",
    [
        ("curated", None, False),
        ("curated", "editorial", False),
        ("composed", "composed", False),
        ("existing", None, False),
        ("curated", "category", False),
        ("microsoft", None, False),
        ("identifier", None, True),
        ("other_language", None, True),
        ("curated", "ambiguous", True),
    ],
)
def test_name_origin_warning_policy_agrees_with_browser(source, reason, warning):
    from mcbe_editor.update_db_report import quality_has_warnings, update_outcome
    from tests.node_runner import run_node

    origin = {"id": "minecraft:test", "source": source, **({"reason": reason} if reason else {})}
    quality = {
        "schema": 1,
        "sections": {
            "items": {
                "status": "checked",
                "locales": {
                    "de": {"total": 1, "official": 0, "fallbacks": [origin]},
                },
            }
        },
    }
    assert quality_has_warnings(quality) is warning
    assert update_outcome(success=True, committed=True, report={"quality": quality}) == ("updated_with_warnings" if warning else "updated")
    run_node(
        """
        const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
        const context = {window: {}};
        vm.runInNewContext(fs.readFileSync('static/data_source_view.js', 'utf8'), context);
    """
        + f"assert.equal(context.window.MCBEDataSourceView.itemDbQualityModel({json.dumps(quality)}).hasWarnings, {json.dumps(warning)});"
    )


def test_name_warning_policy_keeps_missing_classification_and_blocked_sections_visible():
    from mcbe_editor.update_db_report import quality_has_warnings

    assert quality_has_warnings(
        {
            "schema": 1,
            "sections": {
                "items": {
                    "status": "checked",
                    "locales": {
                        "de": {"total": 160, "official": 0, "fallbacks": []},
                    },
                }
            },
        }
    )
    assert quality_has_warnings({"schema": 1, "sections": {"effects": {"status": "blocked", "locales": {}}}})


@pytest.mark.parametrize("retained", [[], [{"id": "minecraft:test", "source": "curated", "reason": "editorial"}]])
def test_display_name_origins_roundtrip_separately_from_available_source_coverage(retained):
    from mcbe_editor.update_db_report import snapshot_update_quality, quality_has_warnings

    quality = {
        "schema": 1,
        "sections": {
            "items": {
                "status": "checked",
                "release": "v-test",
                "attempted_release": "v-test",
                "locales": {
                    "de": {"total": 1, "official": 1, "fallbacks": [], **({"retained": retained} if retained else {})},
                },
            }
        },
    }
    assert snapshot_update_quality(quality) == quality
    assert not quality_has_warnings(quality)


@pytest.mark.parametrize("retained", [None, {}, [None], [{"id": "a", "source": []}], [{"id": "a", "source": "curated"}] * 2])
def test_malformed_retained_name_origins_are_not_accepted(retained):
    from mcbe_editor.update_db_report import snapshot_update_quality

    assert (
        snapshot_update_quality(
            {
                "schema": 1,
                "sections": {
                    "items": {
                        "status": "checked",
                        "locales": {
                            "de": {"total": 1, "official": 1, "fallbacks": [], "retained": retained},
                        },
                    }
                },
            }
        )
        == {}
    )


@pytest.mark.parametrize("field", ["source", "reason"])
@pytest.mark.parametrize("invalid", [[], {}, 1, None, "unknown"])
def test_malformed_name_provenance_is_rejected_without_raising(field, invalid):
    from mcbe_editor.update_db_report import snapshot_update_quality

    entry = {"id": "minecraft:probe", "source": "curated", field: invalid}
    assert (
        snapshot_update_quality(
            {
                "schema": 1,
                "sections": {
                    "items": {
                        "status": "checked",
                        "locales": {
                            "de": {"total": 1, "official": 0, "fallbacks": [entry]},
                        },
                    }
                },
            }
        )
        == {}
    )


def test_expected_names_are_reported_separately_from_findings():
    items = {key: value[0] for key, value in EXPECTED_ITEM_NAME_DIFFERENCES.items()}
    source = {locale: {key: value[1][index] for key, value in EXPECTED_ITEM_NAME_DIFFERENCES.items()} for index, locale in enumerate(("de", "en"))}
    audit = audit_items(items, [], {}, {}, source, {}, {})
    assert audit["issues"] == []
    assert len(audit["expected_name_differences"]) == 2 * len(EXPECTED_ITEM_NAME_DIFFERENCES)
    assert {entry["id"] for entry in audit["expected_name_differences"]} == set(items)
    assert {entry["locale"] for entry in audit["expected_name_differences"]} == {"de", "en"}


@pytest.mark.parametrize("item_id", EXPECTED_ITEM_NAME_DIFFERENCES)
@pytest.mark.parametrize("change", ["catalog_de", "catalog_en", "source_de", "source_en", "missing_source", "different_id"])
def test_expected_name_classification_never_masks_new_differences(item_id, change):
    catalog_pair, source_pair = EXPECTED_ITEM_NAME_DIFFERENCES[item_id]
    names = list(catalog_pair)
    source = {"de": {item_id: source_pair[0]}, "en": {item_id: source_pair[1]}}
    if change.startswith("catalog_"):
        names[0 if change.endswith("de") else 1] += " changed"
    elif change.startswith("source_"):
        source[change[-2:]][item_id] += " changed"
    elif change == "missing_source":
        source["de"].clear()
    else:
        item_id = "minecraft:different"
        source = {"de": {item_id: source_pair[0]}, "en": {item_id: source_pair[1]}}
    audit = audit_items({item_id: names}, [], {}, {}, source, {}, {})
    assert audit["expected_name_differences"] == []
    assert any(issue["code"].startswith("name_differences_") for issue in audit["issues"])
