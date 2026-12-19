"""Language-independent updater results and conservative catalog checks."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from .item_catalog_file import read_catalog_file, stack_limit_key
from .item_name_policy import catalog_display_names, is_expected_item_name_difference
from .item_registry_policy import is_non_item_lang_key_id

REPORT_PREFIX = "MCBE_UPDATE_REPORT_V1:"


def _snapshot_name_origins(value):
    if not isinstance(value, list):
        return None
    checked = []
    seen = set()
    for entry in value:
        if (
            not isinstance(entry, dict)
            or not isinstance(entry.get("id"), str)
            or not entry["id"].strip()
            or entry["id"] in seen
            or not isinstance(entry.get("source"), str)
            or entry["source"] not in {"curated", "existing", "other_language", "identifier", "microsoft", "composed"}
            or (
                "reason" in entry
                and (not isinstance(entry["reason"], str) or entry["reason"] not in {"ambiguous", "composed", "category", "editorial", "documented"})
            )
        ):
            return None
        seen.add(entry["id"])
        checked.append({key: entry[key] for key in ("id", "source", "reason") if key in entry})
    return checked


def snapshot_update_quality(value: object) -> dict[str, Any]:
    """Read persisted coverage without treating absent or malformed data as success."""
    if not isinstance(value, dict) or type(value.get("schema")) is not int or value["schema"] != 1 or not isinstance(value.get("sections"), dict):
        return {}
    sections = {}
    for name, entry in value["sections"].items():
        if name not in {"items", "effects", "enchants"} or not isinstance(entry, dict) or entry.get("status") not in ("checked", "blocked"):
            return {}
        if any(entry.get(key) is not None and not isinstance(entry[key], str) for key in ("release", "attempted_release", "reason")):
            return {}
        locales = entry.get("locales", {})
        if not isinstance(locales, dict):
            return {}
        checked_locales = {}
        for locale, coverage in locales.items():
            if locale not in {"de", "en"} or not isinstance(coverage, dict):
                return {}
            total, official = coverage.get("total"), coverage.get("official")
            fallbacks = _snapshot_name_origins(coverage.get("fallbacks", []))
            retained = _snapshot_name_origins(coverage.get("retained", []))
            if type(total) is not int or type(official) is not int or not 0 <= official <= total or fallbacks is None or retained is None:
                return {}
            if len(fallbacks) > total - official or len(retained) > official or {entry["id"] for entry in fallbacks} & {entry["id"] for entry in retained}:
                return {}
            checked_locales[locale] = {"total": total, "official": official, "fallbacks": fallbacks}
            if retained:
                checked_locales[locale]["retained"] = retained
        sections[name] = {
            "status": entry["status"],
            "release": entry.get("release"),
            "attempted_release": entry.get("attempted_release"),
            "locales": checked_locales,
            **({"reason": entry["reason"]} if entry.get("reason") else {}),
        }
    return {"schema": 1, "sections": sections}


def quality_has_warnings(value: object) -> bool:
    for section in snapshot_update_quality(value).get("sections", {}).values():
        if section["status"] == "blocked":
            return True
        for coverage in section["locales"].values():
            if len(coverage["fallbacks"]) < coverage["total"] - coverage["official"]:
                return True
            if any(
                entry.get("reason") == "ambiguous" or entry["source"] in {"identifier", "other_language"}
                for entry in [*coverage["fallbacks"], *coverage.get("retained", [])]
            ):
                return True
    return False


def update_outcome(*, success: bool, committed: bool, report: dict | None) -> str:
    """Keep committed partial results distinct from failures and successful no-ops."""
    report = report or {}
    if not success:
        if committed:
            if report.get("blocked"):
                if type(report.get("checked_sections_changed")) is bool:
                    return "partial" if report["checked_sections_changed"] else "failed"
                # Older worker reports do not record the checked sections' diff.
                quality = snapshot_update_quality(report.get("quality"))
                requested = {report["scope"]} if report.get("scope") not in (None, "all") else {"items", "effects", "enchants"}
                checked = any(section in requested and entry["status"] == "checked" for section, entry in quality.get("sections", {}).items())
                # Persisting failure provenance alone is not a partial data update.
                return "partial" if not quality or checked else "failed"
            return "updated_with_warnings"
        return "failed"
    if report.get("status") == "current":
        return "current"
    if quality_has_warnings(report.get("quality")):
        return "updated_with_warnings"
    return "updated"


def diff_counts(old: dict, new: dict) -> dict:
    return {
        "added": len(new.keys() - old.keys()),
        "removed": len(old.keys() - new.keys()),
        "changed": sum(old[key] != new[key] for key in old.keys() & new.keys()),
    }


def _limit_key(db: dict, key: str) -> str:
    return stack_limit_key(key, db["STACK_LIMITS"], db["COMPAT_ITEM_ALIASES"])


def _catalog_sections(db: dict, limit_keys: set[str]) -> dict[str, dict]:
    return {
        "items": catalog_display_names(db["ITEMS"], db["ADDABLE_ITEM_IDS"], db["BLOCK_ONLY_ITEM_IDS"], db["COMPAT_ITEM_ALIASES"]),
        "stack_limits": {key: value for key in limit_keys if (value := db["STACK_LIMITS"].get(_limit_key(db, key))) is not None},
        "durability": db["DURABILITY"],
        "effects": db["EFFECTS"],
        "enchants": db["ENCHANTMENTS"],
        "addable_items": dict.fromkeys(db["ADDABLE_ITEM_IDS"]),
        "block_items": dict.fromkeys(db["BLOCK_ITEM_IDS"]),
        "block_only_items": dict.fromkeys(db["BLOCK_ONLY_ITEM_IDS"]),
        "unreviewed_items": dict.fromkeys(db["UNREVIEWED_ITEM_IDS"]),
        **db["ITEM_COMPONENTS"],
    }


def effective_changes(
    path: Path, bundled_path: Path, candidate: dict, sections: dict, *, original_db: dict | None = None, bundled_db: dict | None = None
) -> dict | None:
    """Compare the catalogs the editor would load, including source precedence changes."""
    try:
        before = read_catalog_file(path, bundled_path=bundled_path, candidate=original_db, bundled_candidate=bundled_db)
        after = read_catalog_file(path, bundled_path=bundled_path, candidate=candidate, bundled_candidate=bundled_db)
    except (OSError, ValueError):
        return None
    if before["ITEM_DB_CONFLICTS"] or after["ITEM_DB_CONFLICTS"]:
        return None
    # Compare each active limit once, including aliases that lose or gain a canonical limit.
    limit_keys = {key for db in (before, after) for key in db["STACK_LIMITS"] if _limit_key(db, key) == key}
    old, new = _catalog_sections(before, limit_keys), _catalog_sections(after, limit_keys)
    counts = {key: diff_counts(old[key], values) for key, values in new.items()}
    # A stored addition only counts as already active when the same ID has
    # exactly that value on both sides of the editor comparison.
    original, proposed = sections.get("stack_limits", ({}, {}))
    already_active = sum(
        original.get(key) != value and before["STACK_LIMITS"].get(_limit_key(before, key)) == after["STACK_LIMITS"].get(_limit_key(after, key)) == value
        for key, value in proposed.items()
    )
    return {"sections": {key: diff for key, diff in counts.items() if any(diff.values())}, "already_active_limits": already_active}


def audit_items(items, addable, stack_limits, durability, source_names, component_limits, reviewed_limits):
    """Check structure and available source facts, without claiming engine equivalence."""
    issues = []
    expected_differences = []

    def issue(code, ids, severity="warning"):
        ids = sorted(set(ids))
        if ids:
            issues.append({"code": code, "severity": severity, "count": len(ids), "items": ids})

    issue("invalid_ids", [key for key in set(items) | set(addable) if not re.fullmatch(r"[a-z0-9_.-]+:[a-z0-9_./-]+", key)], "error")
    issue("missing_names", [key for key, names in items.items() if len(names) != 2 or any(not isinstance(n, str) or not n.strip() for n in names)], "error")
    # Official registry additions may precede both public localization sources.
    # The runtime supplies display-only fallback names for these exact IDs;
    # missing translations must not prevent their registry from being updated.
    issue("missing_entries", set(addable) - items.keys())
    issue("invalid_stack_limits", [key for key, value in stack_limits.items() if type(value) is not int or not 1 <= value <= 127], "error")
    issue("invalid_durability", [key for key, value in durability.items() if type(value) is not int or value < 0], "error")
    issue("unverified_stack_limits", set(addable) - stack_limits.keys())
    for locale, index in (("de", 0), ("en", 1)):
        source = source_names.get(locale, {})
        differences = [key for key, names in items.items() if len(names) == 2 and key in source and str(names[index]).strip() != source[key].strip()]
        expected = [key for key in differences if is_expected_item_name_difference(key, items[key], source_names)]
        expected_differences.extend({"id": key, "locale": locale, "catalog": items[key][index], "source": source[key]} for key in sorted(expected))
        differences = [key for key in differences if key not in expected]
        issue(
            f"name_differences_{locale}",
            differences,
            "info",
        )
        if differences:
            issues[-1]["comparisons"] = [{"id": key, "catalog": items[key][index], "source": source[key]} for key in sorted(differences)]
    for kind in ("stack_limits", "durability"):
        official = component_limits.get(kind, {})
        reviewed = reviewed_limits.get(kind, {})
        issue(f"source_conflicts_{kind}", [key for key in official.keys() & reviewed.keys() if official[key] != reviewed[key]])
    return {"checked_items": len(items), "issues": issues, "expected_name_differences": expected_differences}


def describe_changes(sections):
    """Explain actual field changes without interpreting localized log output."""
    details = {}
    old_items, new_items = sections.get("items", ({}, {}))
    if "items" in sections:
        details["items"] = {"removed_non_items": sorted(key for key in old_items.keys() - new_items.keys() if is_non_item_lang_key_id(key))}
    if "stack_limits" in sections:
        old, new = sections["stack_limits"]
        details["stack_limits"] = {
            "before_count": len(old),
            "after_count": len(new),
            "added_existing_items": len((new.keys() - old.keys()) & old_items.keys()),
        }
    if "effects" in sections:
        old, new = sections["effects"]
        changed = [key for key in old.keys() & new.keys() if old[key] != new[key]]
        descriptions_only = sum(len(old[key]) == len(new[key]) == 4 and old[key][:2] == new[key][:2] for key in changed)
        details["effects"] = {"descriptions_only": descriptions_only, "other_changes": len(changed) - descriptions_only}
    if "durability" in sections:
        old, new = sections["durability"]
        details["durability"] = {
            "changes": [{"id": key, "before": old[key], "after": new[key]} for key in sorted(old.keys() & new.keys()) if old[key] != new[key]]
        }
    return details


def build_report(*, scope, release, sections, metadata_changed, audit, blocked, previous_release=None, previous_quality=None, quality=None):
    previous_sections = (previous_quality or {}).get("sections", {})
    previous_mixed = False
    if previous_sections:
        requested = (scope,) if scope else ("items", "effects", "enchants")
        releases = {previous_sections.get(section, {}).get("release") for section in requested}
        previous_mixed = len(releases - {None}) > 1
        previous_release = next(iter(releases)) if len(releases) == 1 else None
    counts = {name: diff_counts(old, new) for name, (old, new) in sections.items()}
    changed = {name for name, values in counts.items() if any(values.values())}
    metadata_changed = metadata_changed or "confirmed_item_labels" in changed
    changed.discard("confirmed_item_labels")
    incomplete = bool(blocked) or any(issue["severity"] == "error" for issue in (audit or {}).get("issues", []))
    return {
        "schema": 1,
        "applied": False,
        "scope": scope or "all",
        "release": release,
        "previous_release": previous_release,
        "previous_mixed": previous_mixed,
        "status": "incomplete" if incomplete else "available" if changed else "metadata_only" if metadata_changed else "current",
        "sections": counts,
        "change_details": describe_changes(sections),
        "audit": audit,
        "blocked": [{"section": section, "reason": reason} for section, reason in blocked],
        "quality": snapshot_update_quality(quality),
    }


def extract_report(output: str):
    """Read the explicit JSON record, never infer a result from localized log prose."""
    lines = output.splitlines(keepends=True)
    report = None
    visible = []
    for line in lines:
        if line.startswith(REPORT_PREFIX):
            try:
                candidate = json.loads(line[len(REPORT_PREFIX) :])
                if isinstance(candidate, dict) and candidate.get("schema") == 1:
                    report = candidate
            except (ValueError, TypeError):
                pass
        else:
            visible.append(line)
    return "".join(visible), report
