"""Alias persistence, conflict handling and the HTTP boundary with synthetic players."""

from __future__ import annotations

import os
import stat
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from threading import Barrier

import pytest

from mcbe_editor import player_aliases
from mcbe_editor.player_aliases import PlayerAliases, PlayerAliasStaleError
from mcbe_editor.players import encode_player_key
from tests.test_leveldb_readonly import _write_batch
from tests.test_player_routes_disk_workflows import _player
from tests.test_readonly_format_regressions import _world_db

PLAYER = encode_player_key(b"player_server_example")
OTHER = encode_player_key(b"player_server_other")


@pytest.fixture
def store(tmp_path):
    return PlayerAliases(tmp_path / "data" / "player_aliases", secret_key=lambda: "test-secret")


def _row(store, world, player_key=PLAYER):
    result = {"player": {"player_key": player_key}}
    store.annotate(str(world), result)
    return result["player"]


def test_aliases_are_world_scoped_and_do_not_store_player_keys(store, tmp_path):
    world = tmp_path / "first-world"
    world.mkdir()
    before = _row(store, world)
    assert before["alias"] == ""
    assert not store.directory.exists()
    saved = store.save(str(world), player_key=PLAYER, alias="  Käpt’n  ", alias_revision=before["alias_revision"])
    assert _row(store, world / ".") == saved
    assert saved["alias"] == "Käpt’n"
    assert _row(store, tmp_path / "second-world")["alias"] == ""
    assert _row(store, world, OTHER)["alias"] == ""
    path = next(store.directory.glob("*.json"))
    raw = path.read_text(encoding="utf-8")
    assert "Käpt’n" in raw
    assert not any(token in raw + path.name for token in ("first-world", PLAYER, "player_server_example", saved["alias_revision"]))
    if os.name != "nt":
        assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert store.save(str(world), player_key=PLAYER, alias="  ", alias_revision=saved["alias_revision"]) == before
    assert "Käpt’n" not in path.read_text(encoding="utf-8")
    assert not list(world.iterdir())


def test_concurrent_aliases_only_conflict_for_the_same_player(store, tmp_path):
    world = str(tmp_path / "world")
    revision = _row(store, world)["alias_revision"]
    other_revision = _row(store, world, OTHER)["alias_revision"]
    barrier = Barrier(2)

    def save(name):
        barrier.wait(timeout=5)
        try:
            return store.save(world, player_key=PLAYER, alias=name, alias_revision=revision)
        except PlayerAliasStaleError:
            return None

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(save, ["Eins", "Zwei"]))
    assert results.count(None) == 1
    store.save(world, player_key=OTHER, alias="Drei", alias_revision=other_revision)
    assert _row(store, world) in results
    assert _row(store, world, OTHER)["alias"] == "Drei"


@pytest.mark.parametrize("value", [None, 42, False, [], "a" * 81, "x\r", "x\ny", "a\x7f", "x\x85", "x\u2028", "x\u202e", "x\u2066", "\ud800"])
def test_invalid_alias_cannot_clear_a_previous_name(store, tmp_path, value):
    world = str(tmp_path / "world")
    current = store.save(world, player_key=PLAYER, alias="Behalten", alias_revision=_row(store, world)["alias_revision"])
    with pytest.raises(ValueError, match="80"):
        store.save(world, player_key=PLAYER, alias=value, alias_revision=current["alias_revision"])
    assert _row(store, world) == current


@pytest.mark.parametrize(
    "raw",
    [b"{}", b'{"version":1,"aliases":{},"aliases":{}}', b'{"version":true,"aliases":{}}', b"[" * 2000, b'{"version":1,"aliases":{"x":"invalid"}}', b"\xff"],
)
def test_invalid_storage_disables_aliases_only_and_cannot_be_overwritten(store, tmp_path, raw):
    world = str(tmp_path / "world")
    saved = store.save(world, player_key=PLAYER, alias="Alpha", alias_revision=_row(store, world)["alias_revision"])
    path = next(store.directory.glob("*.json"))
    path.write_bytes(raw)
    result = {"success": True, "players": [{"player_key": PLAYER, "label": "unchanged"}]}
    store.annotate(world, result)
    assert result["success"] and result["alias_warning"]
    assert result["players"] == [{"player_key": PLAYER, "label": "unchanged", "alias": "", "alias_revision": ""}]
    with pytest.raises(ValueError, match="nicht gelesen"):
        store.save(world, player_key=PLAYER, alias="Beta", alias_revision=saved["alias_revision"])
    assert path.read_bytes() == raw


@pytest.mark.parametrize(("setting", "limit"), [("MAX_ALIASES", 1), ("MAX_ALIAS_BYTES", 150)])
def test_exceeding_limit_preserves_other_names(store, tmp_path, monkeypatch, setting, limit):
    world = str(tmp_path / "world")
    monkeypatch.setattr(player_aliases, setting, limit)
    saved = store.save(world, player_key=PLAYER, alias="Alpha", alias_revision=_row(store, world)["alias_revision"])
    with pytest.raises(ValueError, match="zu groß"):
        store.save(world, player_key=OTHER, alias="Beta", alias_revision=_row(store, world, OTHER)["alias_revision"])
    assert _row(store, world) == saved
    assert _row(store, world, OTHER)["alias"] == ""


def test_storage_within_the_world_is_refused(store, tmp_path):
    assert _row(store, tmp_path)["alias_revision"] == ""
    with pytest.raises(ValueError, match="nicht gelesen"):
        store.save(str(tmp_path), player_key=PLAYER, alias="Alpha", alias_revision="0" * 64)
    assert not store.directory.exists()


def test_player_alias_api_preserves_the_world_and_rejects_stale_or_retargeted_requests(store, tmp_path, monkeypatch):
    import main

    world = tmp_path / "world"
    world.mkdir()
    _world_db(world, manifest=b"\x03\x03\x04\x03", wal=_write_batch(1, [(b"player_server_example", _player(3, 5)), (b"player_server_other", _player(4, 6))]))
    another = tmp_path / "other"
    (another / "db").mkdir(parents=True)

    def files():
        return {p: p.read_bytes() for p in world.rglob("*") if p.is_file()}

    before = files()
    monkeypatch.setattr(main, "CSRF_TOKEN", "alias-test")
    monkeypatch.setattr(main, "PLAYER_ALIASES", store)
    monkeypatch.setattr(main, "world_db_access_gate", lambda: {"read_allowed": True})
    monkeypatch.setattr(main, "require_world_db_access_allowed", lambda: None)
    client = main.app.test_client()
    client.environ_base["HTTP_X_CSRF_TOKEN"] = "alias-test"
    listed = client.post("/api/players", json={"world_path": str(world)}).get_json()
    player = next(row for row in listed["players"] if row["player_key"] == PLAYER)
    payload = {"world_path": str(world), "player_key": PLAYER, "alias": "Wiesenwind", "alias_revision": player["alias_revision"]}
    endpoint = "/api/player/alias"
    assert client.post(endpoint, json=payload, headers={"X-CSRF-Token": "invalid"}).status_code == 403
    with monkeypatch.context() as scoped:
        scoped.setattr(main, "APP_CONFIG", replace(main.APP_CONFIG, read_only=True))
        denied = client.post(endpoint, json=payload)
        assert denied.status_code == 403 and denied.get_json()["code"] == "read_only"
    assert client.post(endpoint, json={**payload, "world_path": str(tmp_path / "missing")}).status_code == 400
    assert client.post(endpoint, json={**payload, "alias": None}).status_code == 400
    assert client.post(endpoint, json={**payload, "player_key": "../bad"}).status_code == 400
    assert not store.directory.exists()
    for changed in ({"player_key": OTHER}, {"player_key": "missing"}, {"world_path": str(another)}, {"alias_revision": None}):
        response = client.post(endpoint, json={**payload, **changed})
        assert response.status_code == 409 and response.get_json()["code"] == "player_alias_stale"
    saved = client.post(endpoint, json=payload)
    assert saved.status_code == 200 and saved.get_json()["alias"] == "Wiesenwind"
    assert client.post(endpoint, json={**payload, "alias": ""}).status_code == 409
    loaded = client.post("/api/player/load", json={"world_path": str(world), "player_key": PLAYER}).get_json()
    assert loaded["player"]["alias_revision"] == saved.get_json()["alias_revision"]
    assert loaded["player"]["alias"] == "Wiesenwind"
    assert files() == before
