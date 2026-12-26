"""Exercise the Lager API on a synthetic, playerless on-disk Bedrock world."""

from contextlib import closing
from dataclasses import replace

import pytest

from mcbe_editor import nbt, player_api_routes, storage
from mcbe_editor.leveldb_writer import LevelDbWriter
from mcbe_editor.read_operation import ReadStoppedError, observe
from mcbe_editor.villager_preferences import VillagerPreferences
from mcbe_editor.world import world_fingerprint
from mcbe_editor.world_locks import world_lock_if_free
from tests.test_storage import _chunk, _root, _stack
from tests.test_villager_map_players import _bytes, _player


@pytest.fixture
def world(tmp_path):
    path = tmp_path / "world"
    (path / "db").mkdir(parents=True)
    (path / "levelname.txt").write_text("Storage fixture", encoding="utf-8")
    (path / "level.dat").write_bytes(b"fixture metadata")
    with closing(LevelDbWriter(str(path / "db"))) as writer:
        writer.put_batch(
            {
                _chunk(): _root(x=15, pairx=nbt.IntTag(16), pairz=nbt.IntTag(2), pairlead=nbt.ByteTag(0), items=[_stack(8, count=11)]),
                _chunk(1): _root(x=16, pairx=nbt.IntTag(15), pairz=nbt.IntTag(2), pairlead=nbt.ByteTag(1), items=[_stack(0, count=2)]),
                _chunk(dimension=1): _root("Barrel", CustomName=nbt.StringTag("Vorräte")),
                b"unrelated": b"private bytes",
            }
        )
    return path


@pytest.fixture
def client(monkeypatch, tmp_path):
    import main

    monkeypatch.setattr(main, "APP_CONFIG", replace(main.APP_CONFIG, require_server_offline=False, read_only=True))
    monkeypatch.setattr(main, "VILLAGER_PREFERENCES", VillagerPreferences(tmp_path / "preferences"))
    monkeypatch.setattr(main, "CSRF_TOKEN", "storage-test-session")
    client = main.app.test_client()
    client.environ_base["HTTP_X_CSRF_TOKEN"] = "storage-test-session"
    return client


def _snapshot(path):
    return {f.relative_to(path): (f.stat().st_mtime_ns, f.read_bytes()) for f in path.rglob("*") if f.is_file()}


def test_storage_scan_in_viewer_preserves_the_world_and_uses_existing_regions(client, world, monkeypatch):
    import main

    prefs = main.VILLAGER_PREFERENCES
    region = {"id": "home", "name": "Lager", "dimension": 0, "min_x": 10, "max_x": 20, "min_z": 0, "max_z": 10}
    prefs.save(str(world), revision=prefs.read(str(world))["revision"], regions=[region], aliases={"actor:private": "Secret"})
    monkeypatch.setattr(main.editor_service, "db_factory", lambda *_: pytest.fail("opened writer"))
    monkeypatch.setattr(main.editor_service, "list_players", lambda *_: pytest.fail("requested players"))
    before = _snapshot(world)
    response = client.post("/api/storage/scan", json={"world_path": str(world)})
    assert response.status_code == 200
    payload = response.get_json()
    assert payload["success"] and payload["world_revision"] == world_fingerprint(str(world))
    assert payload["regions"] == [region] and "aliases" not in payload
    assert payload["item_names"] == {"minecraft:diamond": ["Diamant", "Diamond"]}
    assert payload["summary"]["total"] == 2
    rows = {r["kind"]: r for r in payload["containers"]}
    assert rows["barrel"]["name"] == "Vorräte" and rows["barrel"]["dimension"] == 1
    assert [(item["slot"], item["count"]) for item in rows["double_chest"]["items"]] == [(0, 2), (35, 11)]
    assert b"private bytes" not in response.data
    assert _snapshot(world) == before


def test_storage_rescan_reads_player_positions_from_the_same_snapshot(client, world):
    for x, dimension in [(15, 0), (250, 1)]:
        with closing(LevelDbWriter(str(world / "db"))) as writer:
            writer.put_batch({b"player_map_test": _bytes(_player(position=(x, 64, 2), dimension=dimension))})
        payload = client.post("/api/storage/scan", json={"world_path": str(world)}).get_json()
        assert payload["world_revision"] == world_fingerprint(str(world))
        (player,) = payload["map_players"]
        assert set(player) == {"player_key", "label", "position", "dimension"}
        assert player["position"] == {"x": x, "y": 64, "z": 2}
        assert player["dimension"] == dimension


def test_storage_map_layer_preserves_pair_and_dimension_without_inventory(client, world, monkeypatch):
    import main

    monkeypatch.setattr(main.editor_service, "_scan_players", lambda *_: pytest.fail("unnecessary player lookup"))
    response = client.post("/api/storage/scan", json={"world_path": str(world), "map_only": True})
    payload = response.get_json()
    assert response.status_code == 200 and payload["success"]
    assert set(payload) == {"success", "world_revision", "points"}
    assert payload["world_revision"] == world_fingerprint(str(world))
    assert sorted(payload["points"], key=lambda row: row["dimension"]) == [
        {"kind": "double_chest", "name": "", "dimension": 0, "position": {"x": 16, "y": 64, "z": 2}, "pair": {"x": 15, "y": 64, "z": 2}},
        {"kind": "barrel", "name": "Vorräte", "dimension": 1, "position": {"x": 1, "y": 64, "z": 2}, "pair": None},
    ]


@pytest.mark.parametrize("map_only", [False, True])
def test_storage_discards_rows_if_the_world_changed_before_the_response(client, world, monkeypatch, map_only):
    scan = storage.scan_storage

    def concurrent_change(db):
        result = scan(db)
        (world / "level.dat").write_bytes(b"externally changed metadata")
        return result

    monkeypatch.setattr(storage, "scan_storage", concurrent_change)
    response = client.post("/api/storage/scan", json={"world_path": str(world), "map_only": map_only})
    assert response.status_code == 409
    assert response.get_json()["code"] == "world_changed_while_reading"
    assert not {"containers", "points"}.intersection(response.get_json())


def test_cancelled_scan_releases_the_reader_and_world_lock(client, world, monkeypatch):
    import main

    opened = []
    open_reader = main.editor_service._open_db_readonly

    def track(path):
        opened.append(open_reader(path))
        return opened[-1]

    def cancel(phase, *, current=None):
        if phase == "storage":
            raise ReadStoppedError

    monkeypatch.setattr(main.editor_service, "_open_db_readonly", track)
    with main.app.test_request_context("/api/storage/scan"), observe(cancel), pytest.raises(ReadStoppedError):
        player_api_routes.scan_storage({"world_path": str(world)}, main.player_route_deps())
    assert len(opened) == 1 and opened[0]._closed
    with world_lock_if_free(str(world)) as acquired:
        assert acquired


def test_storage_requires_csrf_and_a_valid_world(client, tmp_path):
    response = client.post("/api/storage/scan", json={"world_path": str(tmp_path / "missing")})
    assert response.status_code == 400
    assert "containers" not in response.get_json()
    client.environ_base.pop("HTTP_X_CSRF_TOKEN")
    assert client.post("/api/storage/scan", json={}).status_code == 403
