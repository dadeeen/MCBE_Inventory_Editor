"""A readable, synthetic WAL-only database for filesystem and archive tests."""

from pathlib import Path
from zipfile import ZipFile

from tests.test_leveldb_readonly import _log_record, _write_batch

LEVELDB_FILES = {
    "db/CURRENT": b"MANIFEST-000001\n",
    "db/MANIFEST-000001": _log_record(b"\x02\x02\x03\x03\x04\x01"),
    "db/000002.log": _log_record(_write_batch(1, [(b"synthetic", b"test")])),
}


def write_backup_db(world: Path) -> None:
    (world / "db").mkdir(parents=True, exist_ok=True)
    for name, data in LEVELDB_FILES.items():
        (world / name).write_bytes(data)


def add_backup_db(archive: ZipFile) -> None:
    for name, data in LEVELDB_FILES.items():
        archive.writestr(name, data)
