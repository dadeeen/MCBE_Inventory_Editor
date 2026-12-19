import hashlib
import json
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pytest

from mcbe_editor import item_db_api_routes, item_db_verification
from tests.node_runner import run_node
from tests.test_update_db import update_db as updater_script
from tests.test_update_source_quality import _members
from tests.test_update_source_quality import updater as updater

_RESOLVE_LISTING = updater_script.resolve_microsoft_item_listing_snapshot


def _jsonify(payload):
    return ("json", payload)


def _api_error(message, status=400, **_kwargs):
    return ("error", str(message), status)


def _json_bool(data, key, default=False):
    value = data.get(key, default)
    if isinstance(value, bool):
        return value
    if value in ("true", "1", 1):
        return True
    if value in ("false", "0", 0):
        return False
    raise ValueError(f"Feld '{key}' muss ein boolescher Wert sein.")


def _deps(**overrides):
    deps = item_db_api_routes.ItemDbRouteDeps(
        item_db_path=overrides.pop("item_db_path", None),
        source_version_path=overrides.pop("source_version_path", None),
        source_version_history_path=overrides.pop("source_version_history_path", "history.json"),
        update_cache_dir=overrides.pop("update_cache_dir", None),
        jsonify=_jsonify,
        api_error=_api_error,
        log_api_exception=overrides.pop("log_api_exception", Mock()),
        json_bool=overrides.pop("json_bool", _json_bool),
        run_update_db=overrides.pop("run_update_db", Mock(return_value=(0, "ok"))),
        looks_like_network_failure=overrides.pop("looks_like_network_failure", Mock(return_value=False)),
        item_db_status_snapshot=overrides.pop("item_db_status_snapshot", Mock(return_value={"status": "ok"})),
        source_version_history_entries=overrides.pop("source_version_history_entries", Mock(return_value=[])),
        reload_item_db_after_update=overrides.pop("reload_item_db_after_update", Mock(return_value={"reloaded": True})),
        audit_event=overrides.pop("audit_event", Mock()),
        logger=overrides.pop("logger", SimpleNamespace(warning=Mock())),
    )
    assert not overrides
    return deps


@pytest.mark.parametrize("applied", [False, True])
def test_blocked_source_reports_applied_partial_separately_from_no_changes(applied):
    from mcbe_editor.update_db_report import REPORT_PREFIX

    report = {"schema": 1, "status": "incomplete", "applied": applied, "blocked": [{"section": "effects", "reason": "Missing reviewed effect ID"}]}
    deps = _deps(run_update_db=Mock(return_value=(2, REPORT_PREFIX + json.dumps(report))))
    result = item_db_api_routes.update_db({"dry_run": False, "force": True}, deps)[1]
    assert result["outcome"] == ("partial" if applied else "failed")
    assert result["success"] is False
    assert result["summary"]["blocked"] == report["blocked"]
    assert deps.reload_item_db_after_update.call_count == int(applied)
    assert ("teilweise" if applied else "nicht geändert") in result["error"]


@pytest.mark.parametrize("safe_change", ["none", "contents", "source"])
def test_partial_publication_distinguishes_changed_checked_sections_from_failure_metadata(updater, safe_change):
    from mcbe_editor.update_db_report import REPORT_PREFIX

    assert updater.run()[0] == 0
    members = _members()
    effects = "metadata/vanilladata_modules/mojang-effects.json"
    members[effects] = '{"data_items":[]}'.ljust(len(members[effects]))
    updater.write_source(members)
    if safe_change == "contents":
        db = updater.read_db()
        db["enchantments"] = {}
        updater.write_db(db)
    elif safe_change == "source":
        meta = updater.read_metadata()
        meta["update_quality"]["sections"]["enchants"]["release"] = "v-older"
        updater_script.SOURCE_VERSION_JSON.write_text(json.dumps(meta), encoding="utf-8")
    before = updater_script.ITEM_DB_PATH.read_bytes()
    for args in (("--dry-run",), ()):
        code, report = updater.run(*args)
        assert code == 1 and report["checked_sections_changed"] is (safe_change != "none")
        deps = _deps(run_update_db=Mock(return_value=(code, REPORT_PREFIX + json.dumps(report))))
        result = item_db_api_routes.update_db({"dry_run": bool(args), "force": True}, deps)[1]
        assert result["outcome"] == ("failed" if args or safe_change == "none" else "partial")
        if not args:
            assert result["update_committed"] is True
    if safe_change == "none":
        assert updater_script.ITEM_DB_PATH.read_bytes() == before
        assert "nicht geändert" in result["error"]


@pytest.mark.parametrize("changed", ["learn_labels", "wiki_revision", "learn_page_only", "unchecked_wiki"])
def test_partial_publication_counts_only_source_identities_checked_in_this_run(updater, monkeypatch, changed):
    from mcbe_editor.update_db_report import REPORT_PREFIX

    learn = {"stone": "Stone", **{f"test_item_{idx}": f"Test Item {idx}" for idx in range(999)}}
    stamp = {
        "microsoft_item_listing_content_hash": "a" * 64,
        "microsoft_item_listing_count": len(learn),
        "microsoft_item_listing_fetched_at": "fixture",
        "microsoft_item_listing_url": updater_script.MICROSOFT_ITEM_LISTINGS_URL,
    }
    wiki = {"wiki_revision_id": 123}
    monkeypatch.setattr(updater_script, "ITEM_LISTING_CACHE_PATH", updater_script.CACHE_DIR / item_db_verification.ITEM_LISTING_CACHE_FILENAME)
    monkeypatch.setattr(updater_script, "resolve_microsoft_item_listing_snapshot", _RESOLVE_LISTING)
    updater_script.write_microsoft_item_listing_cache(learn, stamp)
    monkeypatch.setattr(updater_script, "optional_wiki_enchantment_check", lambda enabled, _levels: wiki if enabled else None)
    assert updater.run("--check-wiki")[0] == 0
    members = _members()
    effects = "metadata/vanilladata_modules/mojang-effects.json"
    members[effects] = '{"data_items":[]}'.ljust(len(members[effects]))
    updater.write_source(members)
    options = () if changed == "unchecked_wiki" else ("--check-wiki",)
    if changed == "learn_labels":
        learn["stone"] = "Rock"  # The language-file label still wins.
    elif changed == "wiki_revision":
        wiki["wiki_revision_id"] += 1
    elif changed == "learn_page_only":
        stamp["microsoft_item_listing_content_hash"] = "b" * 64
    updater_script.write_microsoft_item_listing_cache(learn, stamp)
    expected_change = changed in {"learn_labels", "wiki_revision"}
    before = updater.snapshot()
    code, preview = updater.run("--dry-run", *options)
    assert code == 1 and preview["checked_sections_changed"] is expected_change and updater.snapshot() == before
    code, result = updater.run(*options)
    assert code == 1 and result["applied"] and result["checked_sections_changed"] is expected_change
    assert updater.snapshot()["item_db.json"] == before["item_db.json"]
    metadata = updater.read_metadata()
    assert metadata["microsoft_item_listing_items_hash"] == item_db_verification.item_listing_sha256(learn)
    assert metadata.get("wiki_revision_id") == (wiki["wiki_revision_id"] if options else None)
    deps = _deps(run_update_db=Mock(return_value=(code, REPORT_PREFIX + json.dumps(result))))
    response = item_db_api_routes.update_db({"dry_run": False, "force": True}, deps)[1]
    assert response["outcome"] == ("partial" if expected_change else "failed")


@pytest.mark.parametrize("scope", ["all", "effects"])
def test_persisting_only_blocked_metadata_is_not_reported_as_a_partial_data_update(scope):
    from mcbe_editor.update_db_report import REPORT_PREFIX

    sections = {name: {"status": "blocked" if scope == "all" or name == scope else "checked"} for name in ("items", "effects", "enchants")}
    report = {
        "schema": 1,
        "status": "incomplete",
        "applied": True,
        "scope": scope,
        "blocked": [{"section": "effects", "reason": "Unknown identity"}],
        "quality": {"schema": 1, "sections": sections},
    }
    deps = _deps(run_update_db=Mock(return_value=(1, REPORT_PREFIX + json.dumps(report))))
    payload = item_db_api_routes.update_db({"dry_run": False, "force": True, "only": None if scope == "all" else scope}, deps)[1]
    assert payload["update_committed"] is True  # The persisted failure provenance must reload.
    assert payload["outcome"] == "failed"
    assert "nicht geändert" in payload["error"]
    assert "teilweise" not in payload["error"]
    deps.reload_item_db_after_update.assert_called_once()


@pytest.mark.parametrize("status", ["current", "available"])
@pytest.mark.parametrize("source", ["curated", "identifier", "other_language"])
def test_successful_update_with_missing_official_names_is_not_a_failure(status, source):
    from mcbe_editor.update_db_report import REPORT_PREFIX

    quality = {
        "schema": 1,
        "sections": {
            "effects": {
                "status": "checked",
                "release": "v1",
                "attempted_release": "v1",
                "locales": {"de": {"total": 1, "official": 0, "fallbacks": [{"id": "freezing", "source": source}]}},
            }
        },
    }
    report = {"schema": 1, "status": status, "applied": True, "blocked": [], "quality": quality}
    deps = _deps(
        run_update_db=Mock(return_value=(0, REPORT_PREFIX + json.dumps(report))),
        reload_item_db_after_update=Mock(return_value={"reloaded": True, "item_db": {"verification": {"verified": True}, "update_quality": quality}}),
    )
    result = item_db_api_routes.update_db({"dry_run": False, "force": True}, deps)[1]
    assert result["success"] is True
    assert result["outcome"] == ("current" if status == "current" else "updated" if source == "curated" else "updated_with_warnings")
    assert result["verification_required"] is False
    assert "error" not in result


@pytest.mark.parametrize("timed_out", [False, True])
@pytest.mark.parametrize("recovery", ["none", "rolled_back", "committed"])
def test_update_db_reports_recovered_worker_outcome(recovery, timed_out):
    from mcbe_editor.update_script_runner import ItemDbUpdateInterruptedError

    interrupted = ItemDbUpdateInterruptedError(returncode=-1, output="partial output", recovery=recovery, timed_out=timed_out)
    deps = _deps(run_update_db=Mock(side_effect=interrupted))

    result = item_db_api_routes.update_db({"dry_run": False, "force": True}, deps)[1]

    assert result["success"] is False
    assert result["recovery"] == recovery
    assert result["output"] == "partial output"
    assert bool(result.get("update_committed")) is (recovery == "committed")
    assert deps.reload_item_db_after_update.call_count == int(recovery == "committed")
    assert deps.audit_event.call_args.kwargs["details"]["category"] == ("timeout" if timed_out else "worker-interrupted")
    assert result["outcome"] == ("updated_with_warnings" if recovery == "committed" else "failed")
    if recovery == "committed":
        assert "vollständig übernommen" in result["error"]
    elif recovery == "rolled_back":
        assert "wiederhergestellt" in result["error"]


def test_update_db_reports_failed_persistent_recovery():
    from mcbe_editor.item_db_transaction import ItemDbRecoveryError

    deps = _deps(run_update_db=Mock(side_effect=ItemDbRecoveryError("private path details")))
    result = item_db_api_routes.update_db({"dry_run": False, "force": True}, deps)
    assert result[0] == "error"
    assert result[2] == 500
    assert "nicht sicher wiederhergestellt" in result[1]
    assert "private path" not in result[1]
    deps.reload_item_db_after_update.assert_not_called()


@pytest.mark.parametrize("dry_run", [False, True])
@pytest.mark.parametrize("category,status", [("github-rate-limit", 403), ("github-rate-limit", 429), ("http-error", 403), ("http-error", 503)])
def test_update_http_failure_reaches_api_without_reloading_or_review_receipt(monkeypatch, dry_run, category, status):
    from mcbe_editor import update_http_errors

    monkeypatch.setattr(update_http_errors.time, "time", lambda: 2_000_000_000)
    record = {"schema": 1, "category": category, "http_status": status, "retry_at": 2_000_000_120}
    output = "technical cause\n" + update_http_errors.ERROR_PREFIX + json.dumps(record) + "\n"
    deps = _deps(run_update_db=Mock(return_value=(1, output)))

    result = item_db_api_routes.update_db({"dry_run": dry_run, "force": not dry_run}, deps)[1]

    assert result["success"] is False
    assert result["category"] == category
    assert result["http_status"] == status
    assert result["output"] == "technical cause\n"
    assert result["retry_at"] == 2_000_000_120
    assert "UTC" in result["hint"]
    assert ("GitHub" in result["error"]) is (category == "github-rate-limit")
    assert "update_committed" not in result and "update_review_token" not in result
    assert deps.audit_event.call_args.kwargs["details"]["category"] == category
    deps.reload_item_db_after_update.assert_not_called()


def test_update_db_returns_structured_report_without_protocol_in_visible_output():
    from mcbe_editor.update_db_report import REPORT_PREFIX

    report = {"schema": 1, "status": "available", "sections": {"items": {"added": 1, "removed": 0, "changed": 0}}}
    deps = _deps(run_update_db=Mock(return_value=(0, "Details\n" + REPORT_PREFIX + json.dumps(report) + "\n")))
    with patch.object(item_db_api_routes, "update_review_snapshot", return_value={"token": "a" * 64, "resource_pack_release": "v1"}):
        result = item_db_api_routes.update_db({"dry_run": True}, deps)[1]
    assert result["success"]
    assert result["summary"] == report
    assert result["output"] == "Details\n"


@pytest.mark.parametrize("verified", [False, True])
@pytest.mark.parametrize("only", [None, "items"])
def test_current_dry_run_reports_verification_independently_of_content_diff(verified, only):
    from mcbe_editor.update_db_report import REPORT_PREFIX

    report = {"schema": 1, "status": "current", "applied": False}
    deps = _deps(
        run_update_db=Mock(return_value=(0, REPORT_PREFIX + json.dumps(report))),
        item_db_status_snapshot=Mock(return_value={"verification": {"verified": verified}}),
    )
    with patch.object(item_db_api_routes, "update_review_snapshot", return_value={"token": "a" * 64, "resource_pack_release": "v1"}):
        result = item_db_api_routes.update_db({"dry_run": True, "only": only}, deps)[1]

    assert result["success"] is True
    assert result["summary"] == report
    assert result["verification_required"] is not verified
    assert result["update_review_token"] == "a" * 64
    deps.reload_item_db_after_update.assert_not_called()


def test_current_apply_uses_renewed_verification_from_reload():
    from mcbe_editor.update_db_report import REPORT_PREFIX

    report = {"schema": 1, "status": "current", "applied": True}
    deps = _deps(
        run_update_db=Mock(return_value=(0, REPORT_PREFIX + json.dumps(report))),
        item_db_status_snapshot=Mock(return_value={"verification": {"verified": False}}),
        reload_item_db_after_update=Mock(return_value={"reloaded": True, "item_db": {"verification": {"verified": True}}}),
    )
    result = item_db_api_routes.update_db({"dry_run": False, "force": True}, deps)[1]

    assert result["success"] is True
    assert result["summary"] == report
    assert result["verification_required"] is False
    assert result["update_committed"] is True
    deps.item_db_status_snapshot.assert_not_called()


def test_failed_reload_does_not_claim_current_database_is_verified():
    deps = _deps(reload_item_db_after_update=Mock(side_effect=RuntimeError("reload failed")))

    result = item_db_api_routes.update_db({"dry_run": False, "force": True}, deps)[1]

    assert result["success"] is True
    assert result["update_committed"] is True
    assert result["reloaded"] is False
    assert result["reload_warning"]
    assert result["verification_required"] is True
    deps.item_db_status_snapshot.assert_not_called()


def test_failed_update_keeps_partial_report_without_a_success_receipt():
    from mcbe_editor.update_db_report import REPORT_PREFIX

    report = {"schema": 1, "status": "incomplete"}
    deps = _deps(run_update_db=Mock(return_value=(1, REPORT_PREFIX + json.dumps(report))))
    result = item_db_api_routes.update_db({"dry_run": True}, deps)[1]
    assert not result["success"]
    assert result["summary"] == report
    assert "update_review_token" not in result
    deps.reload_item_db_after_update.assert_not_called()


@pytest.mark.parametrize("reload_fails", [False, True])
def test_partial_update_preserves_confirmed_writes_and_reloads_them(reload_fails):
    from mcbe_editor.update_db_report import REPORT_PREFIX

    preview = {"schema": 1, "status": "incomplete", "applied": False}
    committed = {**preview, "applied": True}
    output = "\n".join(REPORT_PREFIX + json.dumps(report) for report in (preview, committed))
    reload = Mock(side_effect=RuntimeError("reload failed")) if reload_fails else Mock(return_value={"reloaded": True})
    deps = _deps(run_update_db=Mock(return_value=(1, output)), reload_item_db_after_update=reload)
    result = item_db_api_routes.update_db({"dry_run": False, "force": True}, deps)[1]
    assert result["success"] is False
    assert result["summary"] == committed
    assert result["update_committed"] is True
    assert result["reloaded"] is not reload_fails
    assert ("reload_warning" in result) is reload_fails
    assert "update_review_token" not in result
    reload.assert_called_once()
    assert deps.audit_event.call_args.kwargs["details"]["update_committed"] is True
    assert deps.audit_event.call_args.kwargs["details"]["category"] == "script-error"


def test_update_db_rejects_invalid_scope_without_running_update():
    run_update_db = Mock()
    deps = _deps(run_update_db=run_update_db)

    result = item_db_api_routes.update_db({"only": "blocks"}, deps)

    assert result == ("error", "Ungültiger Update-Bereich. Erlaubt sind: items, effects, enchants.", 400)
    run_update_db.assert_not_called()


def test_update_db_rejects_falsey_non_string_scope_without_running_update():
    run_update_db = Mock()
    deps = _deps(run_update_db=run_update_db)

    result = item_db_api_routes.update_db({"only": []}, deps)

    assert result == ("error", "Feld 'only' muss ein Textwert sein.", 400)
    run_update_db.assert_not_called()


def test_update_db_successful_non_dry_run_merges_reload_payload():
    reload_item_db = Mock(return_value={"reloaded": True, "item_db": {"status": "ok"}})
    deps = _deps(reload_item_db_after_update=reload_item_db)

    result = item_db_api_routes.update_db({"dry_run": False, "force": True, "only": "items"}, deps)

    assert result == (
        "json",
        {
            "success": True,
            "returncode": 0,
            "output": "ok",
            "update_committed": True,
            "reloaded": True,
            "item_db": {"status": "ok"},
            "verification_required": True,
            "outcome": "updated",
        },
    )
    deps.run_update_db.assert_called_once_with(
        dry_run=False,
        force=True,
        only="items",
        use_cache=False,
        expected_review_token=None,
    )
    reload_item_db.assert_called_once()
    deps.audit_event.assert_called_once()


def test_update_db_rejects_write_without_explicit_confirmation():
    run_update_db = Mock()
    deps = _deps(run_update_db=run_update_db)

    result = item_db_api_routes.update_db({"dry_run": False, "force": False}, deps)

    assert result == ("error", "Ein schreibendes Item-DB-Update erfordert eine ausdrückliche Bestätigung.", 400)
    run_update_db.assert_not_called()


def test_update_db_network_failure_adds_hint_and_logs_failure():
    logger = SimpleNamespace(warning=Mock())
    deps = _deps(
        run_update_db=Mock(return_value=(1, "Temporary failure in name resolution")),
        looks_like_network_failure=Mock(return_value=True),
        logger=logger,
    )

    result = item_db_api_routes.update_db({}, deps)

    assert result[0] == "json"
    payload = result[1]
    assert payload["success"] is False
    assert payload["returncode"] == 1
    assert payload["error"] == "Item-DB-Update konnte die Online-Quellen nicht erreichen."
    assert payload["category"] == "network-or-dns"
    assert "HTTPS-Ausgang" in payload["hint"]
    logger.warning.assert_called_once()
    deps.audit_event.assert_called_once()


def test_item_db_versions_returns_newest_first_with_configured_path():
    entries = [{"id": 1}, {"id": 2}]
    deps = _deps(source_version_history_entries=Mock(return_value=entries), source_version_history_path="custom-history.json")

    result = item_db_api_routes.item_db_versions(deps)

    assert result == (
        "json",
        {
            "success": True,
            "entries": [{"id": 2}, {"id": 1}],
            "count": 2,
            "path": "custom-history.json",
        },
    )


def test_item_db_update_guard_serializes_complete_updates():
    import threading
    import time

    import main

    active = 0
    max_active = 0
    active_lock = threading.Lock()
    first_entered = threading.Event()
    release_first = threading.Event()

    @main.item_db_update_guard
    def guarded_update(name):
        nonlocal active, max_active
        with active_lock:
            active += 1
            max_active = max(max_active, active)
        if name == "first":
            first_entered.set()
            assert release_first.wait(timeout=2)
        with active_lock:
            active -= 1
        return name

    results = []
    first = threading.Thread(target=lambda: results.append(guarded_update("first")))
    second = threading.Thread(target=lambda: results.append(guarded_update("second")))
    first.start()
    assert first_entered.wait(timeout=2)
    second.start()
    time.sleep(0.05)
    assert max_active == 1
    release_first.set()
    first.join(timeout=2)
    second.join(timeout=2)

    assert sorted(results) == ["first", "second"]
    assert max_active == 1


def test_worker_lazily_reloads_item_db_after_external_commit():
    import main

    old_signature = (1, 1, 1, 1, 1)
    new_signature = (1, 2, 2, 2, 2)
    reload_item_db = Mock(return_value={"reloaded": True})
    with (
        patch.object(main, "_ITEM_DB_RUNTIME_SIGNATURE", old_signature),
        patch.object(main, "_item_db_file_signature", Mock(return_value=new_signature)),
        patch.object(main, "reload_item_db_after_update", reload_item_db),
    ):
        assert main.reload_item_db_after_external_worker_update() is None

    reload_item_db.assert_called_once_with()


def test_update_db_frontend_disables_controls_and_ignores_duplicate_run():
    import textwrap

    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const code = fs.readFileSync("static/update_db_view.js", "utf8");
            const context = { window: { fetch: async () => ({}) }, console };
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(code, context, { filename: "static/update_db_view.js" });
            const view = context.window.MCBEUpdateDbView;
            let resolveFetch;
            let fetchCount = 0;
            const fetchPromise = new Promise(resolve => { resolveFetch = resolve; });
            const dryRunButton = { disabled: false, addEventListener() {} };
            const applyButton = { disabled: false, addEventListener() {} };
            const onlySelect = { disabled: false, value: "items", options: [{ text: "Items" }], selectedIndex: 0 };
            const outputEl = { textContent: "Noch keine Prüfung ausgeführt.", scrollTop: 0, scrollHeight: 0 };
            const controller = view.createUpdateDbController({
                outputEl,
                dryRunButton,
                applyButton,
                onlySelect,
                fetchImpl: async () => { fetchCount += 1; return fetchPromise; },
                parseJsonResponse: response => response.json(),
                withCsrf: () => ({}),
            });

            (async () => {
                const first = controller.run(true, false);
                const second = controller.run(false, true);
                assert.strictEqual(controller.isRunning(), true);
                assert.strictEqual(fetchCount, 1);
                assert.strictEqual(dryRunButton.disabled, true);
                assert.strictEqual(applyButton.disabled, true);
                assert.strictEqual(onlySelect.disabled, true);
                resolveFetch({ json: async () => ({ success: true, output: "ok" }) });
                const [firstResult, secondResult] = await Promise.all([first, second]);
                assert.strictEqual(firstResult.success, true);
                assert.strictEqual(secondResult.success, false);
                assert.strictEqual(secondResult.busy, true);
                assert.strictEqual(controller.isRunning(), false);
                assert.strictEqual(dryRunButton.disabled, false);
                assert.strictEqual(applyButton.disabled, false);
                assert.strictEqual(onlySelect.disabled, false);
            })().catch(error => { console.error(error); process.exit(1); });
            """
        ),
    )


def _record_review_plan(review_cache, scope=None, blocked=None):
    item_db_verification.record_update_review_plan(
        result_hash="a" * 64,
        update_cache_dir=review_cache.cache_dir,
        item_db_path=review_cache.item_db_path,
        source_version_path=review_cache.source_version_path,
        source_version_history_path=review_cache.history_path,
        scope=scope,
        blocked=blocked or {},
    )


def _write_release_cache(tmp_path, release="v1.26.40.5", *, scope=None):
    cache_dir = tmp_path / "cache"
    cache_dir.mkdir()
    archive = cache_dir / "bedrock_resource_pack.zip"
    archive.write_bytes(b"reviewed-release")
    (cache_dir / "release_metadata.json").write_text(
        json.dumps(
            {
                "resource_pack_release": release,
                "resource_pack_asset": f"bedrock-samples-{release}-min.zip",
                "resource_pack_asset_size": archive.stat().st_size,
                "resource_pack_url": f"https://github.com/Mojang/bedrock-samples/releases/download/{release}/pack.zip",
            }
        ),
        encoding="utf-8",
    )
    listing_items = {f"test_item_{index}": f"Test Item {index}" for index in range(1_000)}
    listing_metadata = {
        "microsoft_item_listing_url": (
            "https://learn.microsoft.com/en-us/minecraft/creator/reference/content/vanillalistingsreference/items?view=minecraft-bedrock-stable"
        ),
        "microsoft_item_listing_fetched_at": "2026-08-14T12:00:00+00:00",
        "microsoft_item_listing_content_hash": hashlib.sha256(b"learn-listing").hexdigest(),
        "microsoft_item_listing_count": len(listing_items),
    }
    listing_payload = item_db_verification.build_item_listing_cache_payload(listing_items, listing_metadata)
    (cache_dir / item_db_verification.ITEM_LISTING_CACHE_FILENAME).write_text(
        json.dumps(listing_payload),
        encoding="utf-8",
    )
    item_db_path = tmp_path / "item_db.json"
    item_db_path.write_text('{"ITEMS": {}}\n', encoding="utf-8")
    source_version_path = tmp_path / "source_version.json"
    source_version_path.write_text("{}\n", encoding="utf-8")
    history_path = tmp_path / "source_version_history.json"
    history_path.write_text("[]\n", encoding="utf-8")
    review_cache = SimpleNamespace(
        cache_dir=cache_dir,
        item_db_path=item_db_path,
        source_version_path=source_version_path,
        history_path=history_path,
    )
    _record_review_plan(review_cache, scope)
    return review_cache


def _review_deps(review_cache, **overrides):
    return _deps(
        update_cache_dir=str(review_cache.cache_dir),
        item_db_path=str(review_cache.item_db_path),
        source_version_path=str(review_cache.source_version_path),
        source_version_history_path=str(review_cache.history_path),
        **overrides,
    )


def test_successful_dry_run_returns_source_review_receipt(tmp_path):
    review_cache = _write_release_cache(tmp_path)
    runner = Mock(return_value=(0, "dry-run"))
    deps = _review_deps(review_cache, run_update_db=runner)

    result = item_db_api_routes.update_db({"dry_run": True}, deps)

    payload = result[1]
    assert payload["success"] is True
    assert payload["resource_pack_release"] == "v1.26.40.5"
    assert len(payload["update_review_token"]) == 64
    assert payload["release_cache_token"] == payload["update_review_token"]
    runner.assert_called_once_with(
        dry_run=True,
        force=False,
        only=None,
        use_cache=False,
        expected_review_token=None,
    )


@pytest.mark.parametrize("safe_sections", [False, True])
def test_partial_preview_binds_safe_sections_without_claiming_full_success(tmp_path, safe_sections):
    from mcbe_editor.update_db_report import REPORT_PREFIX

    review_cache = _write_release_cache(tmp_path)
    _record_review_plan(review_cache, blocked={"effects": "Unknown effect identity"})
    report = {
        "schema": 1,
        "status": "incomplete",
        "applied": False,
        "blocked": [{"section": "effects", "reason": "Unknown effect identity"}],
        "sections": {"items": {"added": 1, "removed": 0, "changed": 0}} if safe_sections else {},
    }
    runner = Mock(return_value=(1, REPORT_PREFIX + json.dumps(report)))
    deps = _review_deps(review_cache, run_update_db=runner)
    payload = item_db_api_routes.update_db({"dry_run": True}, deps)[1]
    assert payload["success"] is False
    assert "update_committed" not in payload
    assert ("update_review_token" in payload) is safe_sections
    if safe_sections:
        token = payload["update_review_token"]
        item_db_api_routes.update_db({"dry_run": False, "force": True, "expected_update_review_token": token}, deps)
        assert runner.call_args.kwargs["use_cache"] is True
        assert runner.call_args.kwargs["expected_review_token"] == token


@pytest.mark.parametrize("initial,replacement", [(None, b"{}"), (b"{}", None), (b"{}", b"[]"), (b"", b"{}")])
def test_review_binds_absent_and_invalid_optional_listing_bytes(tmp_path, initial, replacement):
    review_cache = _write_release_cache(tmp_path)
    listing = review_cache.cache_dir / item_db_verification.ITEM_LISTING_CACHE_FILENAME
    if initial is None:
        listing.unlink()
    else:
        listing.write_bytes(initial)
    _record_review_plan(review_cache, blocked={"items": "Invalid source"})
    deps = _review_deps(review_cache, run_update_db=Mock())
    checked = item_db_api_routes.update_review_snapshot(deps, None)
    assert checked["token"]
    if replacement is None:
        listing.unlink()
    else:
        listing.write_bytes(replacement)
    result = item_db_api_routes.update_db({"dry_run": False, "force": True, "expected_update_review_token": checked["token"]}, deps)
    assert result[0] == "error"
    assert "Dry-Run erneut" in result[1]
    deps.run_update_db.assert_not_called()


@pytest.mark.parametrize("scope", ["effects", "enchants"])
def test_review_of_other_sections_does_not_depend_on_the_unused_listing_cache(tmp_path, scope):
    review_cache = _write_release_cache(tmp_path, scope=scope)
    deps = _review_deps(review_cache)
    checked = item_db_api_routes.update_review_snapshot(deps, scope)
    listing = review_cache.cache_dir / item_db_verification.ITEM_LISTING_CACHE_FILENAME
    listing.write_bytes(b"{invalid but unused")
    assert item_db_api_routes.update_review_snapshot(deps, scope) == checked
    listing.unlink()
    assert item_db_api_routes.update_review_snapshot(deps, scope) == checked


def test_partial_preview_cannot_bind_an_oversized_optional_listing(tmp_path, monkeypatch):
    from mcbe_editor.update_db_report import REPORT_PREFIX

    review_cache = _write_release_cache(tmp_path)
    monkeypatch.setattr(item_db_verification, "MAX_ITEM_LISTING_CACHE_BYTES", 4)
    (review_cache.cache_dir / item_db_verification.ITEM_LISTING_CACHE_FILENAME).write_bytes(b"large")
    report = {"schema": 1, "status": "incomplete", "blocked": [{"section": "items"}], "sections": {"effects": {"added": 1}}}
    deps = _review_deps(review_cache, run_update_db=Mock(return_value=(1, REPORT_PREFIX + json.dumps(report))))
    payload = item_db_api_routes.update_db({"dry_run": True}, deps)[1]
    assert "update_review_token" not in payload


def _real_cached_updater_deps(updater, monkeypatch):
    """Run the actual CLI against staged sources, with all online calls forbidden."""
    from mcbe_editor.update_db_report import REPORT_PREFIX

    cache = updater_script.CACHE_DIR
    archive = cache / item_db_verification.RESOURCE_PACK_CACHE_FILENAME
    metadata = {**updater_script.read_release_metadata(), "resource_pack_asset_size": archive.stat().st_size}
    (cache / item_db_verification.RESOURCE_PACK_METADATA_FILENAME).write_text(json.dumps(metadata), encoding="utf-8")
    monkeypatch.setattr(updater_script, "ITEM_LISTING_CACHE_PATH", cache / item_db_verification.ITEM_LISTING_CACHE_FILENAME)
    monkeypatch.setattr(updater_script, "resolve_microsoft_item_listing_snapshot", _RESOLVE_LISTING)
    monkeypatch.setattr(updater_script, "fetch_microsoft_item_listing_snapshot", Mock(side_effect=AssertionError("Unexpected online listing fetch")))
    monkeypatch.setattr(updater_script, "resolve_latest_rp", Mock(side_effect=AssertionError("Unexpected release refresh")))
    calls = []

    def run_update_db(**kwargs):
        calls.append(kwargs)
        options = []
        if kwargs["dry_run"]:
            options.append("--dry-run")
        else:
            assert kwargs["use_cache"] is True
        if kwargs["only"]:
            options.extend(("--only", kwargs["only"]))
        if kwargs["expected_review_token"]:
            options.extend(("--expected-review-token", kwargs["expected_review_token"]))
        code, report = updater.run(*options)
        return code, REPORT_PREFIX + json.dumps(report)

    return _deps(
        item_db_path=str(updater_script.ITEM_DB_PATH),
        source_version_path=str(updater_script.SOURCE_VERSION_JSON),
        source_version_history_path=str(updater_script.SOURCE_VERSION_HISTORY),
        update_cache_dir=str(cache),
        run_update_db=run_update_db,
    ), calls


@pytest.mark.parametrize("listing_content", [None, b"{broken", b""])
def test_partial_preview_and_apply_replay_same_sources_without_usable_listing(updater, monkeypatch, listing_content):
    members = _members()
    members["metadata/vanilladata_modules/mojang-items.json"] = "{}"
    updater.write_source(members)
    db = updater.read_db()
    db["effects"] = {}
    updater.write_db(db)
    before = updater.snapshot()
    if listing_content is not None:
        (updater_script.CACHE_DIR / item_db_verification.ITEM_LISTING_CACHE_FILENAME).write_bytes(listing_content)
    deps, calls = _real_cached_updater_deps(updater, monkeypatch)
    preview = item_db_api_routes.update_db({"dry_run": True}, deps)[1]
    assert preview["success"] is False
    assert preview["summary"]["quality"]["sections"]["items"]["status"] == "blocked"
    assert preview["update_review_token"]
    assert updater.snapshot() == before
    result = item_db_api_routes.update_db({"dry_run": False, "force": True, "expected_update_review_token": preview["update_review_token"]}, deps)[1]
    assert result["outcome"] == "partial"
    assert result["update_committed"] is True
    assert updater.read_db()["items"] == db["items"]
    assert "38" in updater.read_db()["effects"]
    assert calls[-1]["use_cache"] is True
    assert calls[-1]["expected_review_token"] == preview["update_review_token"]


@pytest.mark.parametrize("listing_content", [None, b"{broken", b""])
def test_cached_apply_never_publishes_items_or_fetches_online_when_required_listing_is_invalid(updater, monkeypatch, listing_content):
    if listing_content is not None:
        (updater_script.CACHE_DIR / item_db_verification.ITEM_LISTING_CACHE_FILENAME).write_bytes(listing_content)
    deps, _calls = _real_cached_updater_deps(updater, monkeypatch)
    # Even a manually constructed plan cannot authorize consuming invalid data.
    item_db_verification.record_update_review_plan(
        result_hash="a" * 64,
        update_cache_dir=updater_script.CACHE_DIR,
        item_db_path=updater_script.ITEM_DB_PATH,
        source_version_path=updater_script.SOURCE_VERSION_JSON,
        source_version_history_path=updater_script.SOURCE_VERSION_HISTORY,
        scope="items",
        blocked={},
    )
    token = item_db_api_routes.update_review_snapshot(deps, "items")["token"]
    before = updater_script.ITEM_DB_PATH.read_bytes()
    result = item_db_api_routes.update_db({"dry_run": False, "force": True, "only": "items", "expected_update_review_token": token}, deps)[1]
    assert result["success"] is False
    assert updater_script.ITEM_DB_PATH.read_bytes() == before
    assert result["summary"]["quality"]["sections"]["items"]["status"] == "blocked"


@pytest.mark.parametrize(
    "reference,scope",
    [("BUNDLED_ITEM_DB_JSON", None), ("BUNDLED_ITEM_DB_JSON", "items"), ("ENCHANTMENT_MAX_LEVELS_PATH", "enchants")],
)
def test_review_expires_when_the_bundled_reference_changes(tmp_path, monkeypatch, reference, scope):
    source = tmp_path / "bundled.json"
    source.write_bytes(b'{"version":1}')
    monkeypatch.setattr(item_db_verification, reference, source)
    deps = _review_deps(_write_release_cache(tmp_path, scope=scope), run_update_db=Mock())
    token = item_db_api_routes.update_review_snapshot(deps, scope)["token"]
    source.write_bytes(b'{"version":2}')
    result = item_db_api_routes.update_db({"dry_run": False, "force": True, "only": scope, "expected_update_review_token": token}, deps)
    assert result[0] == "error"
    assert "Dry-Run erneut" in result[1]
    deps.run_update_db.assert_not_called()


def test_update_review_plan_expires_with_updater_contract(tmp_path, monkeypatch):
    review_cache = _write_release_cache(tmp_path)
    deps = _review_deps(review_cache)
    current_snapshot = item_db_api_routes.update_review_snapshot(deps, None)

    monkeypatch.setattr(
        item_db_verification,
        "UPDATER_CONTRACT_VERSION",
        item_db_verification.UPDATER_CONTRACT_VERSION - 1,
    )
    previous_contract_snapshot = item_db_api_routes.update_review_snapshot(deps, None)

    assert current_snapshot["token"]
    assert previous_contract_snapshot == {}


def test_persisted_verification_rejects_previous_updater_contract(tmp_path):
    item_db_path = tmp_path / "item_db.json"
    item_db_path.write_text('{"schema_version": 3}\n', encoding="utf-8")
    metadata = item_db_verification.attach_item_db_verification(
        {"resource_pack_release": "v1.26.40.05"},
        item_db_path,
        verified_at="2026-08-15T12:00:00+00:00",
    )
    metadata["verification"]["updater_contract_version"] -= 1

    snapshot = item_db_verification.item_db_verification_snapshot(metadata, item_db_path)

    assert snapshot["verified"] is False
    assert snapshot["reason"] == "updater-contract-mismatch"


def test_apply_reuses_exact_sources_reviewed_by_dry_run(tmp_path):
    review_cache = _write_release_cache(tmp_path)
    runner = Mock(return_value=(0, "apply"))
    deps = _review_deps(review_cache, run_update_db=runner)
    snapshot = item_db_api_routes.update_review_snapshot(deps, None)

    result = item_db_api_routes.update_db(
        {
            "dry_run": False,
            "force": True,
            "expected_update_review_token": snapshot["token"],
        },
        deps,
    )

    assert result[1]["success"] is True
    runner.assert_called_once_with(
        dry_run=False,
        force=True,
        only=None,
        use_cache=True,
        expected_review_token=snapshot["token"],
    )


def test_apply_rejects_changed_release_cache_before_running(tmp_path):
    review_cache = _write_release_cache(tmp_path)
    runner = Mock()
    deps = _review_deps(review_cache, run_update_db=runner)

    result = item_db_api_routes.update_db(
        {
            "dry_run": False,
            "force": True,
            "expected_update_review_token": "0" * 64,
        },
        deps,
    )

    assert result[0] == "error"
    assert "Dry-Run erneut" in result[1]
    runner.assert_not_called()


def test_apply_rejects_changed_microsoft_listing_snapshot(tmp_path):
    review_cache = _write_release_cache(tmp_path)
    deps = _review_deps(review_cache, run_update_db=Mock())
    snapshot = item_db_api_routes.update_review_snapshot(deps, None)
    listing_path = review_cache.cache_dir / item_db_verification.ITEM_LISTING_CACHE_FILENAME
    listing_path.write_text(listing_path.read_text(encoding="utf-8") + "\n", encoding="utf-8")

    result = item_db_api_routes.update_db(
        {
            "dry_run": False,
            "force": True,
            "expected_update_review_token": snapshot["token"],
        },
        deps,
    )

    assert result[0] == "error"
    assert "Dry-Run erneut" in result[1]
    deps.run_update_db.assert_not_called()


def test_apply_rejects_changed_item_db_base_state(tmp_path):
    review_cache = _write_release_cache(tmp_path)
    deps = _review_deps(review_cache, run_update_db=Mock())
    snapshot = item_db_api_routes.update_review_snapshot(deps, None)
    review_cache.item_db_path.write_text('{"ITEMS": {"new": []}}\n', encoding="utf-8")

    result = item_db_api_routes.update_db(
        {
            "dry_run": False,
            "force": True,
            "expected_update_review_token": snapshot["token"],
        },
        deps,
    )

    assert result[0] == "error"
    assert "Ausgangsdaten" in result[1]
    deps.run_update_db.assert_not_called()


def test_apply_rejects_review_token_for_different_scope(tmp_path):
    review_cache = _write_release_cache(tmp_path, scope="items")
    deps = _review_deps(review_cache, run_update_db=Mock())
    snapshot = item_db_api_routes.update_review_snapshot(deps, "items")

    result = item_db_api_routes.update_db(
        {
            "dry_run": False,
            "force": True,
            "only": "effects",
            "expected_update_review_token": snapshot["token"],
        },
        deps,
    )

    assert result[0] == "error"
    assert "Dry-Run erneut" in result[1]
    deps.run_update_db.assert_not_called()


def test_legacy_use_cache_request_cannot_skip_latest_release_check():
    runner = Mock(return_value=(0, "dry-run"))
    deps = _deps(run_update_db=runner)

    item_db_api_routes.update_db({"dry_run": True, "use_cache": True}, deps)

    runner.assert_called_once_with(
        dry_run=True,
        force=False,
        only=None,
        use_cache=False,
        expected_review_token=None,
    )


def test_update_db_reports_reload_failure_after_successful_commit():
    reload_error = RuntimeError("reload failed")
    deps = _deps(reload_item_db_after_update=Mock(side_effect=reload_error))

    result = item_db_api_routes.update_db({"dry_run": False, "force": True}, deps)

    assert result[0] == "json"
    payload = result[1]
    assert payload["success"] is True
    assert payload["update_committed"] is True
    assert payload["reloaded"] is False
    assert "Editor neu starten" in payload["reload_warning"]
    deps.log_api_exception.assert_called_once_with("item_db_reload_after_update", reload_error)


def test_update_db_frontend_reports_post_commit_reload_warning():
    import textwrap

    run_node(
        textwrap.dedent(
            r"""
            const assert = require("assert");
            const fs = require("fs");
            const vm = require("vm");
            const code = fs.readFileSync("static/update_db_view.js", "utf8");
            const context = { window: { fetch: async () => ({}) }, console };
            vm.runInNewContext(fs.readFileSync("static/api_client.js", "utf8"), context, { filename: "static/api_client.js" });
            vm.runInNewContext(code, context, { filename: "static/update_db_view.js" });
            const view = context.window.MCBEUpdateDbView;
            const outputEl = { textContent: "Noch keine Prüfung ausgeführt.", scrollTop: 0, scrollHeight: 0 };
            const toasts = [];
            const statuses = [];
            const controller = view.createUpdateDbController({
                outputEl,
                fetchImpl: async () => ({
                    json: async () => ({
                        success: true,
                        update_committed: true,
                        reloaded: false,
                        reload_warning: "Gespeichert, Neustart nötig.",
                    }),
                }),
                parseJsonResponse: response => response.json(),
                withCsrf: () => ({}),
                showToast: (...args) => toasts.push(args),
                logStatus: (...args) => statuses.push(args),
            });

            (async () => {
                const updateResult = await controller.run(false, true);
                assert.strictEqual(updateResult.success, true);
                assert.strictEqual(updateResult.reloaded, false);
                assert.match(outputEl.textContent, /Gespeichert, Neustart nötig/);
                assert.strictEqual(toasts.at(-1)[1], "warning");
                assert.strictEqual(statuses.at(-1)[1], "warning");
                assert.doesNotMatch(outputEl.textContent, /Prüfung abgeschlossen/);
            })().catch(error => { console.error(error); process.exit(1); });
            """
        ),
    )
