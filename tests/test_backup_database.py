"""Use real LevelDB framing for archive selection, rotation and restore."""

import json
import os
from datetime import UTC, datetime
from pathlib import Path
from zipfile import ZipFile

import pytest

from mcbe_editor import backup
from mcbe_editor.services import BedrockEditorService
from tests.backup_fixtures import LEVELDB_FILES, add_backup_db, write_backup_db
from tests.test_leveldb_readonly import _log_record
from tests.test_readonly_format_regressions import _key, _new_file, _table


@pytest.fixture
def world_and_folder(tmp_path, monkeypatch):
    monkeypatch.setenv("MCBE_BACKUP_ROOT", str(tmp_path / "backups"))
    monkeypatch.setenv("MCBE_MAX_BACKUPS_PER_WORLD", "2")
    world = tmp_path / "world"
    write_backup_db(world)
    (world / "levelname.txt").write_bytes(b"current world")
    folder = Path(backup.get_backups_dir(str(world)))
    folder.mkdir(parents=True)
    return world, folder


def _contents(world):
    return {path.relative_to(world): path.read_bytes() for path in world.rglob("*") if path.is_file()}


def _table_database(*, deletion=False):
    key = _key(b"synthetic", 1, 0 if deletion else 1)
    table = _table([[(key, b"" if deletion else b"test")]], 4)
    return {
        "db/CURRENT": b"MANIFEST-000001\n",
        "db/MANIFEST-000001": _log_record(b"\x02\x02\x03\x04\x04\x01" + _new_file(1, 3, table, key, key)),
        "db/000003.ldb": table,
    }


@pytest.mark.parametrize(
    "files",
    [
        pytest.param({"other.txt": b"unrelated"}, id="foreign"),
        pytest.param({"db/": b"", "levelname.txt": b"empty"}, id="empty"),
        pytest.param({"db/file.bin": b"unrelated"}, id="no-current"),
        pytest.param({"db/CURRENT": LEVELDB_FILES["db/CURRENT"]}, id="missing-manifest"),
        pytest.param({**LEVELDB_FILES, "db/CURRENT": b"../MANIFEST-000001\n"}, id="invalid-name"),
        pytest.param({**LEVELDB_FILES, "db/CURRENT": b"\xff"}, id="encoding"),
        pytest.param({**LEVELDB_FILES, "db/MANIFEST-000001": b"bad"}, id="invalid-manifest"),
        pytest.param({**LEVELDB_FILES, "db/MANIFEST-000001": _log_record(b"\x02\x02")}, id="missing-counters"),
        pytest.param({**LEVELDB_FILES, "db/MANIFEST-000001": _log_record(b"\x02\x02\x03\x02\x04\x01")}, id="reused-log-number"),
        pytest.param({**LEVELDB_FILES, "db/MANIFEST-000001": _log_record(b"\x02\x02\x09\x03\x03\x03\x04\x01")}, id="reused-prev-log"),
        pytest.param({**LEVELDB_FILES, "db/MANIFEST-000001": _log_record(b"\x01\x05other\x02\x02\x03\x03\x04\x01")}, id="unsupported-comparator"),
        pytest.param({k: v for k, v in _table_database().items() if not k.endswith(".ldb")}, id="missing-table"),
        pytest.param({**_table_database(), "db/000003.ldb": b"x"}, id="short-table"),
        pytest.param({k: v for k, v in LEVELDB_FILES.items() if not k.endswith(".log")}, id="missing-wal"),
        pytest.param({**LEVELDB_FILES, "db/000002.log": b"x"}, id="short-wal"),
        pytest.param({**LEVELDB_FILES, "db/000002.log": LEVELDB_FILES["db/000002.log"] + b"\x01"}, id="wal-tail"),
        pytest.param({**_table_database(), "db/000002.log": LEVELDB_FILES["db/000002.log"] + b"\x01"}, id="table-and-torn-wal"),
        pytest.param({**LEVELDB_FILES, "db/000002.log": _log_record(b"\x00" * 12)}, id="no-live-keys"),
    ],
)
def test_incomplete_archives_cannot_replace_or_displace_real_worlds(world_and_folder, files):
    world, folder = world_and_folder
    before = _contents(world)
    oldest, valid, invalid, current = [folder / name for name in ("oldest.zip", "legacy.zip", "invalid.zip", "current.zip")]
    for index, path in enumerate((oldest, valid, invalid, current), start=1):
        with ZipFile(path, "w") as archive:
            if path == invalid:
                for name, value in files.items():
                    archive.writestr(name, value)
            else:
                add_backup_db(archive)
        os.utime(path, (index, index))
    original = invalid.read_bytes()
    entries = {entry["filename"]: entry for entry in backup.list_backups(str(world))}
    assert entries[invalid.name]["restorable"] is False
    assert entries[valid.name]["restorable"] is True
    backup.prune_backups(str(world), keep_paths=[str(current)])
    assert valid.is_file() and current.is_file() and not oldest.exists()
    # Even an invalid ZIP older than every real backup must survive pruning.
    os.utime(invalid, (1, 1))
    backup.prune_backups(str(world))
    assert invalid.read_bytes() == original
    service = BedrockEditorService({}, {})
    with pytest.raises(ValueError, match="LevelDB"):
        service.preview_backup_restore(str(world), invalid.name)
    with pytest.raises(ValueError, match="LevelDB"):
        service.restore_backup(str(world), invalid.name)
    with pytest.raises(ValueError, match="LevelDB"):
        backup.restore_backup(str(world), invalid.name)
    assert _contents(world) == before
    assert not list(world.parent.glob(".world_*"))
    assert not list(folder.glob("*__pre_restore__*"))


@pytest.mark.parametrize("damage", ["table-block", "staged-wal-tail", "staged-manifest"])
def test_readonly_validation_stops_before_swap_even_with_valid_zip_crc(world_and_folder, damage, monkeypatch):
    world, folder = world_and_folder
    before = _contents(world)
    path = folder / "broken.zip"
    if damage == "table-block":
        files = _table_database()
        table = files["db/000003.ldb"]
        # The table footer and index remain valid. Only reading the actual
        # data block exposes the damage.
        files["db/000003.ldb"] = bytes([table[0] ^ 1]) + table[1:]
    else:
        files = LEVELDB_FILES
        extract = backup.safe_extract_zip

        def change_manifest(archive, target):
            extract(archive, target)
            if damage == "staged-wal-tail":
                (Path(target) / "db/000002.log").write_bytes(LEVELDB_FILES["db/000002.log"] + b"\x01")
            else:
                (Path(target) / "db/MANIFEST-000001").write_bytes(_log_record(b"\x02\x02"))

        monkeypatch.setattr(backup, "safe_extract_zip", change_manifest)
    with ZipFile(path, "w") as archive:
        for name, value in files.items():
            archive.writestr(name, value)
    service = BedrockEditorService({}, {})
    token = service.preview_backup_restore(str(world), path.name)["backup_token"]
    with pytest.raises(ValueError, match="LevelDB") as error:
        service.restore_backup(str(world), path.name, backup_token=token)
    assert (folder / error.value.pre_restore_backup).is_file()
    assert _contents(world) == before
    assert not list(world.parent.glob(".world_*"))
    assert not list(world.parent.glob(".mcbe_restore_*.json"))


@pytest.mark.parametrize(
    "members",
    [("db/CURRENT",), ("../outside.txt",), ("payload/",), ("folder", "folder.txt", "folder/file.txt"), ("folder/file.txt", "folder")],
)
def test_invalid_zip_layout_does_not_count_towards_retention(world_and_folder, members):
    world, folder = world_and_folder
    valid, invalid, current = [folder / name for name in ("valid.zip", "invalid.zip", "current.zip")]
    for index, path in enumerate((valid, invalid, current), start=1):
        with ZipFile(path, "w") as archive:
            add_backup_db(archive)
            for member in members if path == invalid else ():
                if member == "db/CURRENT":
                    with pytest.warns(UserWarning, match="Duplicate name"):
                        archive.writestr(member, LEVELDB_FILES[member])
                else:
                    archive.writestr(member, b"extra")
        os.utime(path, (index, index))
    backup.prune_backups(str(world))
    entries = {entry["filename"]: entry["restorable"] for entry in backup.list_backups(str(world))}
    assert entries == {valid.name: True, invalid.name: False, current.name: True}
    with pytest.raises(ValueError):
        backup.preview_backup(str(world), invalid.name)


@pytest.mark.parametrize("buffer_limit", [0, 8192])
def test_rotation_checks_changed_table_blocks_before_displacing_a_good_backup(world_and_folder, monkeypatch, buffer_limit):
    world, folder = world_and_folder
    monkeypatch.setenv("MCBE_MAX_BACKUPS_PER_WORLD", "1")
    monkeypatch.setattr(backup, "_TABLE_BUFFER_LIMIT", buffer_limit)
    checks = []
    validate = backup._Table.validate_stream

    def observe(stream, size, name):
        checks.append(name)
        return validate(stream, size, name)

    monkeypatch.setattr(backup._Table, "validate_stream", staticmethod(observe))
    valid, broken, copy = [folder / name for name in ("valid.zip", "broken.zip", "copy.zip")]
    for index, path in enumerate((valid, broken, copy), start=1):
        with ZipFile(path, "w") as archive:
            for name, value in _table_database().items():
                if path == broken and name.endswith(".ldb"):
                    value = bytes([value[0] ^ 1]) + value[1:]
                archive.writestr(name, value)
        os.utime(path, (index, index))
        backup.prune_backups(str(world), keep_paths=[str(path)])
        if path == broken:
            assert valid.exists()
            assert not next(entry for entry in backup.list_backups(str(world)) if entry["filename"] == broken.name)["restorable"]
    assert copy.exists() and broken.exists() and not valid.exists()
    assert checks == ["db/000003.ldb", "db/000003.ldb"]


@pytest.mark.parametrize("deleted_key,restorable", [(None, False), (b"synthetic", False), (b"different", True)])
def test_rotation_requires_a_live_key_after_deletions(world_and_folder, monkeypatch, deleted_key, restorable):
    world, folder = world_and_folder
    monkeypatch.setenv("MCBE_MAX_BACKUPS_PER_WORLD", "1")
    valid, newer = folder / "valid.zip", folder / "newer.zip"
    with ZipFile(valid, "w") as archive:
        add_backup_db(archive)
    os.utime(valid, (1, 1))
    with ZipFile(newer, "w") as archive:
        for name, value in _table_database(deletion=deleted_key is None).items():
            archive.writestr(name, value)
        if deleted_key:
            batch = (2).to_bytes(8, "little") + (1).to_bytes(4, "little") + bytes([0, len(deleted_key)]) + deleted_key
            archive.writestr("db/000002.log", _log_record(batch))
    backup.prune_backups(str(world), keep_paths=[str(newer)])
    assert valid.exists() is not restorable
    assert newer.exists()
    assert backup.list_backups(str(world))[0]["restorable"] is restorable


def test_legacy_recovery_replays_previous_log_even_below_threshold(world_and_folder):
    world, folder = world_and_folder
    path = folder / "legacy.zip"
    with ZipFile(path, "w") as archive:
        archive.writestr("db/CURRENT", LEVELDB_FILES["db/CURRENT"])
        archive.writestr("db/MANIFEST-000001", _log_record(b"\x02\x03\x09\x02\x03\x04\x04\x01"))
        archive.writestr("db/000002.log", LEVELDB_FILES["db/000002.log"])
    assert backup.list_backups(str(world))[0]["restorable"] is True
    backup.restore_backup(str(world), path.name)
    assert not (world / "levelname.txt").exists()
    assert (world / "db" / "000002.log").read_bytes() == LEVELDB_FILES["db/000002.log"]


@pytest.mark.parametrize("extension", ["sst", "ldb"])
def test_legacy_table_only_backup_restores_without_extra_snapshot_crc_scan(world_and_folder, monkeypatch, extension):
    world, folder = world_and_folder
    path = folder / "legacy.zip"
    with ZipFile(path, "w") as archive:
        for name, value in _table_database().items():
            archive.writestr(name.replace(".ldb", f".{extension}"), value)
    scans = []
    verify = backup._verify_zip_integrity

    def observe(source):
        if ".restore_sources" in str(source):
            scans.append(source)
        return verify(source)

    monkeypatch.setattr(backup, "_verify_zip_integrity", observe)
    service = BedrockEditorService({}, {})
    token = service.preview_backup_restore(str(world), path.name)["backup_token"]
    result = service.restore_backup(str(world), path.name, backup_token=token)
    assert result["success"]
    assert len(scans) == 1
    assert (world / "db" / f"000003.{extension}").read_bytes() == _table_database()["db/000003.ldb"]


def test_extraction_rechecks_non_database_member_crc_before_swap(world_and_folder):
    world, folder = world_and_folder
    path = folder / "corrupt.zip"
    before = _contents(world)
    with ZipFile(path, "w") as archive:
        add_backup_db(archive)
        archive.writestr("levelname.txt", b"archived name")
    path.write_bytes(path.read_bytes().replace(b"archived name", b"tampered name"))
    with pytest.raises(ValueError, match="ZIP"):
        backup.restore_backup(str(world), path.name)
    assert _contents(world) == before
    assert not list(world.parent.glob(".world_*"))


@pytest.mark.parametrize("legacy_seconds", [False, True])
def test_rotation_and_listing_keep_subsecond_order(world_and_folder, legacy_seconds):
    world, folder = world_and_folder
    paths = [folder / name for name in ("z.zip", "b.zip", "a.zip")]
    for index, path in enumerate(paths, start=1):
        created = datetime(2026, 1, 1, microsecond=0 if legacy_seconds else 100_000 * index, tzinfo=UTC)
        metadata = backup._backup_metadata(str(world), kind=backup.BACKUP_KIND_AUTOMATIC, created_at=created)
        with ZipFile(path, "w") as archive:
            add_backup_db(archive)
            archive.comment = json.dumps(metadata).encode()
        # Metadata has priority over the filesystem timestamp when available.
        mtime = index if legacy_seconds else 4 - index
        os.utime(path, (mtime, mtime))
    assert [entry["filename"] for entry in backup.list_backups(str(world))] == ["a.zip", "b.zip", "z.zip"]
    backup.prune_backups(str(world), keep_paths=[str(paths[-1])])
    assert sorted(p.name for p in folder.glob("*.zip")) == ["a.zip", "b.zip"]
