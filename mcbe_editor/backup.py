from __future__ import annotations

import contextlib
import errno
import hashlib
import io
import json
import logging
import os
import re
import secrets
import shutil
import stat
import sys
import tempfile
import zipfile
from collections.abc import Callable, Iterable
from datetime import UTC, datetime, timedelta
from functools import wraps
from itertools import pairwise
from pathlib import Path, PurePosixPath
from typing import Any, BinaryIO, TypeGuard, cast

from .archive_errors import ZIP_READ_ERRORS as _ZIP_READ_ERRORS
from .backup_consistency import BackupSourceChangedError, reject_linklike_entry, source_snapshot
from .backup_settings import BackupLimitError, get_backup_settings
from .backup_types import BackupDescriptor, BackupListEntry, BackupPath, RestoreToken
from .config import load_config
from .i18n import t
from .leveldb_readonly import _MAX_METADATA_BYTES, _TYPE_VALUE, LogTail, ReadonlyLevelDbAdapter, _parse_manifest, _replay_wal, _Table
from .path_safety import is_linklike
from .path_safety import is_unsafe_windows_name as _is_unsafe_windows_name
from .runtime_data import atomic_write_private_text
from .service_errors import UserFacingError, UserFacingRuntimeError, log_error_detail, public_error_text
from .world import get_world_name
from .world_locks import locked_world

MAX_BACKUP_UNCOMPRESSED_MB = 1024
MAX_BACKUP_MEMBERS = 50000
MAX_BACKUP_BASENAME_LENGTH = 80
MAX_BACKUP_FILENAME_LENGTH = 180
BACKUP_DIR_HASH_LENGTH = 12
_MAX_DIRECTORY_COMPONENT_BYTES = 255
RESTORE_TOKEN_VERSION = 1
BACKUP_METADATA_VERSION = 1
BACKUP_KIND_AUTOMATIC = "automatic"
BACKUP_KIND_MANUAL = "manual"
BACKUP_KIND_PRE_RESTORE = "pre_restore"
BACKUP_KIND_LEGACY = "legacy"
BACKUP_KINDS = {
    BACKUP_KIND_AUTOMATIC,
    BACKUP_KIND_MANUAL,
    BACKUP_KIND_PRE_RESTORE,
    BACKUP_KIND_LEGACY,
}
RETENTION_ROLLING = "rolling"
RETENTION_PINNED = "pinned"
RETENTION_RECOVERY = "recovery"
BACKUP_KIND_LABELS = {
    BACKUP_KIND_AUTOMATIC: "Automatisch",
    BACKUP_KIND_MANUAL: "Manuell",
    BACKUP_KIND_PRE_RESTORE: "Vor Wiederherstellung",
    BACKUP_KIND_LEGACY: "Legacy",
}
STALE_BACKUP_ARTIFACT_SECONDS = 24 * 60 * 60
_MIN_FREE_SPACE_RESERVE = 64 * 1024 * 1024
# Bedrock's LevelDB tables are already deflate-compressed block by block.
# Deflating them again took most of the backup time for a few percent of size.
_STORED_BACKUP_SUFFIXES = (".ldb", ".sst")
_TABLE_BUFFER_LIMIT = 8 * 1024 * 1024
BACKUP_INTEGRITY_CACHE_FILENAME = ".backup_integrity_cache.json"
BACKUP_INTEGRITY_CACHE_VERSION = 2
RESTORE_TRANSACTION_VERSION = 1
RESTORE_TRANSACTION_RE = re.compile(r"^\.mcbe_restore_([0-9a-f]{16})\.json$")
BACKUP_FILENAME_METADATA_RE = re.compile(
    r"__(automatic|manual|pre_restore)__\d{8}T\d{6}Z__[0-9a-f]{16}\.zip$",
    re.IGNORECASE,
)

LOGGER = logging.getLogger(__name__)

StrPath = str | os.PathLike[str]
JsonObject = dict[str, Any]


def _set_error_detail(error: BaseException, name: str, value: str | bool) -> None:
    """Attach API recovery details without changing the original exception type."""

    setattr(error, name, value)


def remove_backup_after_aborted_write(backup_file: str | None, operation_error: BaseException, *, operation: str) -> None:
    """Remove a pre-write backup or attach a user-visible cleanup warning."""

    if not backup_file:
        return
    try:
        os.remove(backup_file)
    except FileNotFoundError:
        return
    except OSError as cleanup_exc:
        warning = t(
            "Ein zusätzliches Backup aus dem abgebrochenen Vorgang konnte nicht entfernt werden und blieb unter {path} zurück: {error}",
            path=backup_file,
            error=cleanup_exc,
        )
        existing = getattr(operation_error, "cleanup_warning", None)
        _set_error_detail(operation_error, "cleanup_warning", f"{existing} {warning}" if existing else warning)
        LOGGER.exception(
            "Zusätzliches Backup nach abgebrochenem Vorgang konnte nicht entfernt werden operation=%s path=%s",
            operation,
            backup_file,
        )


def _fsync_directory(path: str) -> None:
    """Persist restore directory changes with the same I/O policy as backups."""

    _sync_backup_directory(path)


def _sync_backup_directory(path: str) -> None:
    """Persist publication where supported; actual I/O errors must abort writes."""

    if os.name == "nt" or not hasattr(os, "O_DIRECTORY"):
        return
    unsupported = {errno.EINVAL, errno.ENOSYS}
    for name in ("ENOTSUP", "EOPNOTSUPP"):
        value = getattr(errno, name, None)
        if value is not None:
            unsupported.add(value)
    try:
        fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    except OSError as exc:
        if exc.errno in unsupported:
            return
        raise
    try:
        try:
            os.fsync(fd)
        except OSError as exc:
            if exc.errno not in unsupported:
                raise
    except BaseException:
        # Closing must not replace a real sync failure with an unsupported-
        # operation error that could otherwise turn it into a successful backup.
        with contextlib.suppress(OSError):
            os.close(fd)
        raise
    else:
        os.close(fd)


def _create_backup_directory(path: str) -> None:
    # Persist newly created ancestor entries too. Syncing only the final
    # directory would not persist its name in its own parent after a hard stop.
    missing: list[str] = []
    current = os.path.abspath(path)
    while not os.path.exists(current):
        missing.append(current)
        parent = os.path.dirname(current)
        if parent == current:
            break
        current = parent
    os.makedirs(path, exist_ok=True)
    for directory in reversed(missing):
        _sync_backup_directory(os.path.dirname(directory))


def _is_valid_world_directory(path: str) -> bool:
    try:
        return os.path.isdir(path) and not is_linklike(path) and os.path.isdir(os.path.join(path, "db")) and not is_linklike(os.path.join(path, "db"))
    except OSError:
        return False


def _valid_transaction_basename(value: object, *, prefix: str = "") -> TypeGuard[str]:
    return (
        isinstance(value, str)
        and value not in {"", ".", ".."}
        and value == os.path.basename(value)
        and "\x00" not in value
        and (not prefix or value.startswith(prefix))
    )


def _write_restore_transaction(
    parent_dir: str,
    world_dir_name: str,
    rollback_dir: str,
    temp_restore_dir: str,
    transaction_id: str,
) -> str:
    journal_path = os.path.join(parent_dir, f".mcbe_restore_{transaction_id}.json")
    payload = {
        "schema_version": RESTORE_TRANSACTION_VERSION,
        "transaction_id": transaction_id,
        "world_dir_name": world_dir_name,
        "rollback_dir_name": os.path.basename(rollback_dir),
        "staging_dir_name": os.path.basename(temp_restore_dir),
        "created_at": datetime.now(UTC).isoformat(),
    }
    if os.path.lexists(journal_path):
        raise FileExistsError(f"Restore-Transaktionsmarker existiert bereits: {journal_path}")
    try:
        # Publish only a complete, fsynced JSON document. A hard stop before
        # os.replace can leave at most an ignored temporary file; the world swap
        # starts only after this function has returned successfully.
        atomic_write_private_text(
            Path(journal_path),
            json.dumps(payload, ensure_ascii=False, separators=(",", ":"), sort_keys=True),
        )
        _fsync_directory(parent_dir)
    except BaseException as exc:
        # No world rename has happened yet, so a marker left by a failed journal
        # publication must not turn a harmless abort into manual recovery.
        try:
            os.remove(journal_path)
        except FileNotFoundError:
            pass
        except OSError as cleanup_exc:
            warning = t(
                "Der unvollständige Restore-Transaktionsmarker konnte nicht entfernt werden und blieb unter {path} zurück: {error}",
                path=journal_path,
                error=cleanup_exc,
            )
            existing = getattr(exc, "cleanup_warning", None)
            _set_error_detail(exc, "cleanup_warning", f"{existing} {warning}" if existing else warning)
            _set_error_detail(exc, "transaction_journal_path", journal_path)
            LOGGER.exception("Unvollständiger Restore-Transaktionsmarker konnte nicht entfernt werden: %s", journal_path)
        else:
            with contextlib.suppress(OSError):
                _fsync_directory(parent_dir)
        raise
    return journal_path


def _remove_restore_transaction(journal_path: str) -> None:
    os.remove(journal_path)
    _fsync_directory(os.path.dirname(journal_path))


def _load_restore_transaction(journal_path: str) -> JsonObject:
    filename = os.path.basename(journal_path)
    match = RESTORE_TRANSACTION_RE.fullmatch(filename)
    if not match or is_linklike(journal_path):
        raise ValueError("Ungültiger Restore-Transaktionsmarker.")
    with open(journal_path, encoding="utf-8") as journal:
        payload = json.load(journal)
    if not isinstance(payload, dict) or payload.get("schema_version") != RESTORE_TRANSACTION_VERSION:
        raise ValueError("Unbekannte Restore-Transaktionsversion.")
    transaction_id = payload.get("transaction_id")
    world_name = payload.get("world_dir_name")
    rollback_name = payload.get("rollback_dir_name")
    staging_name = payload.get("staging_dir_name")
    if transaction_id != match.group(1):
        raise ValueError("Restore-Transaktionskennung stimmt nicht überein.")
    if not _valid_transaction_basename(world_name):
        raise ValueError("Ungültiger Weltordner im Restore-Transaktionsmarker.")
    # Retain old journals, including long names legal on Windows. New bounded
    # names must be derived from this exact target, never an arbitrary prefix.
    stems = {world_name, _restore_directory_stem(os.path.join(os.path.dirname(journal_path), world_name))}
    rollback_prefixes = tuple(f".{stem}_rollback_" for stem in stems)
    staging_prefixes = tuple(f".{stem}_restoring_" for stem in stems)
    if not _valid_transaction_basename(rollback_name) or not rollback_name.startswith(rollback_prefixes) or not rollback_name.endswith(f"_{transaction_id}"):
        raise ValueError("Ungültiger Rollback-Ordner im Restore-Transaktionsmarker.")
    if not _valid_transaction_basename(staging_name) or not staging_name.startswith(staging_prefixes):
        raise ValueError("Ungültiger Staging-Ordner im Restore-Transaktionsmarker.")
    return payload


def _remove_restore_staging(path: str) -> None:
    if not os.path.lexists(path):
        return
    if is_linklike(path) or not os.path.isdir(path):
        raise OSError(f"Restore-Staging ist kein regulärer Ordner: {path}")
    shutil.rmtree(path)


def recover_restore_transaction(journal_path: str, *, recovery_gate_check: Callable[[], object] | None = None) -> JsonObject:
    """Finish or roll back one journaled restore after an interrupted process."""

    journal_path = os.path.abspath(os.path.normpath(journal_path))
    parent_dir = os.path.dirname(journal_path)
    try:
        payload = _load_restore_transaction(journal_path)
    except FileNotFoundError:
        return {"status": "already-resolved"}
    world_path = os.path.join(parent_dir, payload["world_dir_name"])

    with locked_world(world_path):
        if not os.path.exists(journal_path):
            return {"status": "already-resolved", "world_path": world_path}
        payload = _load_restore_transaction(journal_path)
        locked_world_path = os.path.join(parent_dir, payload["world_dir_name"])
        if os.path.normcase(locked_world_path) != os.path.normcase(world_path):
            raise RuntimeError("Restore-Transaktionsziel wurde während der Prüfung verändert.")
        if recovery_gate_check is not None:
            gate = recovery_gate_check()
            if isinstance(gate, dict) and gate.get("allowed") is not True:
                return {
                    "status": "deferred-write-gate",
                    "world_path": world_path,
                    "journal_path": journal_path,
                    "reason": str(gate.get("reason") or "Schreibschutzprüfung blockiert die Wiederaufnahme."),
                }
        rollback_path = os.path.join(parent_dir, payload["rollback_dir_name"])
        staging_path = os.path.join(parent_dir, payload["staging_dir_name"])
        world_valid = _is_valid_world_directory(world_path)
        rollback_valid = _is_valid_world_directory(rollback_path)

        if not os.path.lexists(world_path) and rollback_valid:
            os.replace(rollback_path, world_path)
            _fsync_directory(parent_dir)
            _remove_restore_staging(staging_path)
            _remove_restore_transaction(journal_path)
            return {"status": "original-restored", "world_path": world_path}

        # A completed atomic swap consumes the staging directory.  If a valid
        # world and the original rollback exist while staging is still present,
        # the world may have been recreated externally after the first rename.
        # Never delete either candidate automatically in that ambiguous state.
        if world_valid and not os.path.lexists(staging_path):
            # The process may have stopped after the replacement rename and
            # before its sync. Persist that entry before removing the original.
            _fsync_directory(parent_dir)
            if os.path.lexists(rollback_path):
                if is_linklike(rollback_path) or not os.path.isdir(rollback_path):
                    raise RuntimeError(f"Restore-Rollback ist kein regulärer Ordner: {rollback_path}")
                shutil.rmtree(rollback_path)
            _remove_restore_staging(staging_path)
            _fsync_directory(parent_dir)
            _remove_restore_transaction(journal_path)
            return {"status": "committed-cleaned", "world_path": world_path}

        # Without any rollback entry the swap never (net) happened: either the
        # process died before the first rename, or an interrupted recovery
        # already moved the original back and only its staging/journal cleanup
        # is missing.  The world directory is then the only world candidate and
        # staging merely mirrors a still-existing backup ZIP, so cleaning up is
        # safe and keeps re-running the recovery idempotent.
        if world_valid and not os.path.lexists(rollback_path):
            _remove_restore_staging(staging_path)
            _fsync_directory(parent_dir)
            _remove_restore_transaction(journal_path)
            return {"status": "not-started-cleaned", "world_path": world_path}

        raise RuntimeError(
            f"Unterbrochener Restore konnte nicht automatisch aufgelöst werden: Welt={world_path}, Rollback={rollback_path}, Staging={staging_path}. "
            "Keine der vorhandenen Weltkopien wurde gelöscht."
        )


def _is_searchable_directory(path: str) -> bool:
    # An entry whose type cannot be read holds no readable journal. Skip it
    # instead of aborting recovery for every configured root.
    try:
        return not is_linklike(path)
    except OSError:
        return False


def _restore_journals_below(root_path: str, *, max_depth: int, max_dirs: int) -> list[str]:
    root = os.path.abspath(os.path.normpath(root_path))
    journals: list[str] = []
    if not os.path.isdir(root) or not _is_searchable_directory(root):
        return journals
    for checked, (current, dirs, files) in enumerate(os.walk(root, topdown=True, followlinks=False), start=1):
        depth = len(os.path.relpath(current, root).split(os.sep)) if current != root else 0
        dirs[:] = [
            name
            for name in dirs
            if depth < max_depth
            and name not in {"db", "backups", ".git", ".hg", ".svn", "__pycache__"}
            and not name.endswith("_backups")
            and not (name.startswith(".") and ("_restoring_" in name or "_rollback_" in name))
            and _is_searchable_directory(os.path.join(current, name))
        ]
        journals.extend(os.path.join(current, name) for name in files if RESTORE_TRANSACTION_RE.fullmatch(name))
        if checked >= max_dirs:
            break
    return journals


def recover_interrupted_restores(
    scan_roots: Iterable[StrPath],
    *,
    max_depth: int = 4,
    max_dirs: int = 2000,
    recovery_gate_check: Callable[[], object] | None = None,
) -> list[JsonObject]:
    """Recover journaled restores found inside configured world roots."""

    journal_paths = set()
    for value in scan_roots:
        root = os.path.abspath(os.path.normpath(os.fspath(value)))
        journal_paths.update(_restore_journals_below(root, max_depth=max_depth, max_dirs=max_dirs))
        # A configured path may point directly at one world. Its transaction
        # marker necessarily lives in the parent, so inspect only markers whose
        # declared target resolves exactly to that configured path.
        parent = os.path.dirname(root)
        if os.path.isdir(parent):
            with contextlib.suppress(OSError):
                for name in os.listdir(parent):
                    if RESTORE_TRANSACTION_RE.fullmatch(name):
                        candidate = os.path.join(parent, name)
                        with contextlib.suppress(OSError, ValueError, json.JSONDecodeError, UnicodeDecodeError):
                            payload = _load_restore_transaction(candidate)
                            if os.path.normcase(os.path.join(parent, payload["world_dir_name"])) == os.path.normcase(root):
                                journal_paths.add(candidate)

    results = []
    for journal_path in sorted(journal_paths):
        try:
            results.append(recover_restore_transaction(journal_path, recovery_gate_check=recovery_gate_check))
        except Exception as exc:
            results.append({"status": "manual-recovery-required", "journal_path": journal_path, "error": str(exc)})
    return results


def _world_locked[**P, R](function: Callable[P, R]) -> Callable[P, R]:
    @wraps(function)
    def wrapper(*args: P.args, **kwargs: P.kwargs) -> R:
        # All decorated functions have world_path first. Preserve its keyword
        # form as well as the complete public signature through ParamSpec.
        world_path = cast(str, args[0] if args else kwargs["world_path"])
        with locked_world(world_path):
            return function(*args, **kwargs)

    return wrapper


class BackupRetentionError(UserFacingError, OSError):
    """Report backup files that could not be removed during retention."""

    def __init__(self, failures: Iterable[tuple[str, OSError]]) -> None:
        self.failures = tuple(failures)
        details = "; ".join(f"{os.path.basename(path)}: {exc}" for path, exc in self.failures)
        super().__init__(t("{count} alte Backup-Datei(en) konnten nicht gelöscht werden: {details}", count=len(self.failures), details=details))


def _safe_backup_name(name: str) -> str:
    cleaned = "".join(ch if ch.isalnum() or ch in "._- " else "_" for ch in name).strip()
    cleaned = cleaned[:MAX_BACKUP_BASENAME_LENGTH].rstrip(" ._-")
    return cleaned or "world"


def _retention_class_for_kind(kind: str) -> str:
    if kind == BACKUP_KIND_MANUAL:
        return RETENTION_PINNED
    if kind == BACKUP_KIND_PRE_RESTORE:
        return RETENTION_RECOVERY
    return RETENTION_ROLLING


def _normalize_backup_kind(kind: str) -> str:
    if kind not in BACKUP_KINDS - {BACKUP_KIND_LEGACY}:
        raise ValueError(f"Unbekannte Backup-Art: {kind}")
    return kind


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _metadata_created_at(dt: datetime) -> str:
    return dt.astimezone(UTC).isoformat().replace("+00:00", "Z")


def _utc_datetime_from_timestamp(timestamp: float) -> datetime | None:
    """Convert a POSIX timestamp without relying on the platform C runtime.

    Windows can store NTFS mtimes before 1970 even though
    ``datetime.fromtimestamp`` rejects them. POSIX arithmetic keeps those valid
    filesystem values available to the language-neutral API fields.
    """

    try:
        return datetime(1970, 1, 1, tzinfo=UTC) + timedelta(seconds=float(timestamp))
    except (OverflowError, TypeError, ValueError):
        return None


def _backup_display_datetime(dt: datetime | None) -> str:
    if dt is None:
        return t("unbekannt")
    try:
        displayed = dt.astimezone()
    except (OSError, OverflowError, ValueError):
        # Windows local-time conversion has a narrower range than NTFS. The
        # ISO field remains UTC and authoritative; keep the legacy display
        # fallback usable instead of failing the complete backup response.
        displayed = dt
    try:
        return displayed.strftime("%d.%m.%Y %H:%M:%S")
    except (OSError, OverflowError, ValueError):
        return t("unbekannt")


def _parse_created_at(value: object) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=UTC)
        return parsed.astimezone(UTC)
    except (ValueError, OverflowError):
        return None


def _backup_metadata(world_path: str, *, kind: str, created_at: datetime, restore_source: str | None = None) -> JsonObject:
    metadata = {
        "schema_version": BACKUP_METADATA_VERSION,
        "kind": kind,
        "retention_class": _retention_class_for_kind(kind),
        "created_at": _metadata_created_at(created_at),
        "world_id": _restore_world_id(world_path),
        "world_name": get_world_name(world_path),
    }
    if restore_source:
        metadata["restore_source"] = os.path.basename(restore_source)
    return metadata


def _metadata_comment(metadata: JsonObject) -> bytes:
    encoded = json.dumps(metadata, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8")
    if len(encoded) > 65_535:
        raise ValueError("Backup-Metadaten sind zu groß.")
    return encoded


def _metadata_from_filename(filename: str) -> JsonObject | None:
    match = BACKUP_FILENAME_METADATA_RE.search(filename)
    if match is None:
        return None
    kind = match.group(1).lower()
    return {
        "schema_version": BACKUP_METADATA_VERSION,
        "kind": kind,
        "retention_class": _retention_class_for_kind(kind),
    }


def _read_backup_metadata(zipf: zipfile.ZipFile, filename: str) -> JsonObject:
    metadata = None
    if zipf.comment:
        try:
            candidate = json.loads(zipf.comment.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError, RecursionError):
            candidate = None
        if isinstance(candidate, dict):
            kind = candidate.get("kind")
            created_at = _parse_created_at(candidate.get("created_at"))
            if candidate.get("schema_version") == BACKUP_METADATA_VERSION and isinstance(kind, str) and kind in BACKUP_KINDS - {BACKUP_KIND_LEGACY}:
                metadata = {
                    **candidate,
                    "kind": kind,
                    "retention_class": _retention_class_for_kind(kind),
                    "_trusted_complete": True,
                }
                if created_at is not None:
                    metadata["created_at"] = _metadata_created_at(created_at)
                else:
                    metadata.pop("created_at", None)
    if metadata is None:
        metadata = _metadata_from_filename(filename)
    if metadata is None:
        metadata = {
            "schema_version": 0,
            "kind": BACKUP_KIND_LEGACY,
            "retention_class": RETENTION_ROLLING,
        }
    metadata.setdefault("_trusted_complete", False)
    return metadata


def _is_path_inside_or_same(path: StrPath, root: StrPath) -> bool:
    try:
        # Resolve symlinks as well as ``..`` segments.  A backup root that looks
        # outside the world but is a symlink back into it would otherwise be
        # deleted during restore together with the world directory.
        normalized_path = os.path.normcase(os.path.realpath(os.path.abspath(os.path.normpath(path))))
        normalized_root = os.path.normcase(os.path.realpath(os.path.abspath(os.path.normpath(root))))
        return os.path.commonpath([normalized_root, normalized_path]) == normalized_root
    except (OSError, ValueError):
        return False


def _world_backup_id(world_path: StrPath) -> str:
    """Return a stable-enough, path-based ID to isolate equal world folder names."""

    normalized = os.path.normcase(os.path.realpath(os.path.abspath(os.path.normpath(world_path))))
    return hashlib.sha256(normalized.encode("utf-8", errors="surrogatepass")).hexdigest()[:BACKUP_DIR_HASH_LENGTH]


def _short_world_directory_name(world_path: str) -> str:
    name = _safe_backup_name(os.path.basename(os.path.normpath(world_path)))
    name = name.encode("utf-8")[:MAX_BACKUP_BASENAME_LENGTH].decode("utf-8", errors="ignore").rstrip(" ._-") or "world"
    return f"{name}_{_world_backup_id(world_path)}"


def _restore_directory_stem(world_path: str) -> str:
    name = os.path.basename(os.path.normpath(world_path))
    # Rollback uses the longest suffix: timestamp plus the 16-character ID.
    longest = f".{name}_rollback_2000-01-01_00-00-00-000000_0000000000000000"
    return name if len(os.fsencode(longest)) <= _MAX_DIRECTORY_COMPONENT_BYTES else _short_world_directory_name(world_path)


def get_backups_dir(world_path: str) -> str:
    config = load_config()
    world_dir_name = os.path.basename(os.path.normpath(world_path))
    if config.backup_root:
        # In Docker/LAN setups many worlds can share a folder name, for example
        # /worlds/server1/world and /worlds/server2/world.  A basename-only
        # backup directory would mix those backups and could allow restoring the
        # wrong world.  Keep the human-readable folder name, but isolate it with
        # a short hash of the normalized real world path.
        backup_dir_name = f"{_safe_backup_name(world_dir_name)}_{_world_backup_id(world_path)}"
        parent_dir = os.path.abspath(os.path.normpath(config.backup_root))
    else:
        parent_dir = os.path.dirname(os.path.normpath(world_path))
        backup_dir_name = f"{world_dir_name}_backups"
    candidate = os.path.join(parent_dir, backup_dir_name)
    if len(os.fsencode(backup_dir_name)) > _MAX_DIRECTORY_COMPONENT_BYTES and not os.path.isdir(candidate):
        # Keep existing legal Windows paths and all ordinary directory IDs.
        # Only previously uncreatable names need a bounded, collision-safe form.
        backup_dir_name = _short_world_directory_name(world_path) + ("" if config.backup_root else "_backups")
        candidate = os.path.join(parent_dir, backup_dir_name)
    return candidate


def ensure_safe_backup_location(world_path: str) -> str:
    """Return the backup directory and reject dangerous in-world locations."""

    backups_dir = os.path.abspath(os.path.normpath(get_backups_dir(world_path)))
    world_dir = os.path.abspath(os.path.normpath(world_path))
    if _is_path_inside_or_same(backups_dir, world_dir):
        raise ValueError(
            "Backup-Ordner darf nicht innerhalb des Weltordners liegen. "
            "Bitte MCBE_BACKUP_ROOT auf einen externen Ordner setzen, sonst können "
            "Backups beim Restore mit gelöscht werden."
        )
    return backups_dir


def _retention_limits() -> dict[str, int | None]:
    config = load_config()
    return {
        RETENTION_ROLLING: config.max_backups_per_world,
        RETENTION_RECOVERY: config.max_pre_restore_backups_per_world,
        RETENTION_PINNED: None,
    }


def _normalized_path(path: StrPath) -> str:
    return os.path.normcase(os.path.abspath(os.path.normpath(path)))


def _cleanup_stale_backup_artifacts(backups_dir: str, *, now: float | None = None) -> None:
    """Best-effort cleanup for abandoned temporary files older than one day."""

    if not os.path.isdir(backups_dir):
        return
    cutoff = (datetime.now().timestamp() if now is None else now) - STALE_BACKUP_ARTIFACT_SECONDS
    candidates: list[str] = []
    try:
        candidates.extend(os.path.join(backups_dir, name) for name in os.listdir(backups_dir) if name.startswith(".mcbe_backup_") and name.endswith(".part"))
    except OSError:
        return
    restore_sources = os.path.join(backups_dir, ".restore_sources")
    if os.path.isdir(restore_sources) and not is_linklike(restore_sources):
        with contextlib.suppress(OSError):
            candidates.extend(
                os.path.join(restore_sources, name) for name in os.listdir(restore_sources) if name.startswith("restore_source_") and name.endswith(".zip")
            )
    for path in candidates:
        try:
            stat_info = os.stat(path, follow_symlinks=False)
            if stat.S_ISREG(stat_info.st_mode) and stat_info.st_mtime < cutoff:
                os.remove(path)
        except OSError:
            continue


def _load_integrity_cache(backups_dir: str) -> JsonObject:
    path = os.path.join(backups_dir, BACKUP_INTEGRITY_CACHE_FILENAME)
    try:
        with open(path, encoding="utf-8") as cache_file:
            payload = json.load(cache_file)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, RecursionError):
        return {}
    if not isinstance(payload, dict):
        return {}
    if payload.get("schema_version") != BACKUP_INTEGRITY_CACHE_VERSION or not isinstance(payload.get("entries"), dict):
        return {}
    return cast(JsonObject, payload["entries"])


def _write_integrity_cache(backups_dir: str, entries: JsonObject) -> None:
    path = os.path.join(backups_dir, BACKUP_INTEGRITY_CACHE_FILENAME)
    fd = None
    temp_path = None
    try:
        fd, temp_path = tempfile.mkstemp(prefix=".backup_integrity_cache_", suffix=".tmp", dir=backups_dir)
        with os.fdopen(fd, "w", encoding="utf-8") as cache_file:
            fd = None
            json.dump(
                {
                    "schema_version": BACKUP_INTEGRITY_CACHE_VERSION,
                    "entries": entries,
                },
                cache_file,
                ensure_ascii=False,
                separators=(",", ":"),
                sort_keys=True,
            )
            cache_file.flush()
            os.fsync(cache_file.fileno())
        os.replace(temp_path, path)
        temp_path = None
    except OSError:
        LOGGER.warning("Backup-Integritätscache konnte nicht aktualisiert werden: %s", path, exc_info=True)
    finally:
        if fd is not None:
            with contextlib.suppress(OSError):
                os.close(fd)
        if temp_path is not None:
            with contextlib.suppress(OSError):
                os.remove(temp_path)


def _archive_identity(stat_info: os.stat_result) -> dict[str, int]:
    return {
        "device": stat_info.st_dev,
        "inode": stat_info.st_ino,
        "size_bytes": stat_info.st_size,
        "mtime_ns": stat_info.st_mtime_ns,
        "ctime_ns": stat_info.st_ctime_ns,
    }


def _cached_integrity_is_valid(path: str, stat_info: os.stat_result, cache: JsonObject, cache_dirty: list[bool]) -> bool:
    filename = os.path.basename(path)
    record = cache.get(filename)
    identity = _archive_identity(stat_info)
    if isinstance(record, dict) and all(record.get(key) == value for key, value in identity.items()):
        return record.get("crc_ok") is True
    try:
        _verify_zip_integrity(path)
        crc_ok = True
    except ValueError:
        crc_ok = False
    cache[filename] = {**identity, "crc_ok": crc_ok}
    cache_dirty[0] = True
    return crc_ok


def _seed_verified_integrity_cache(backups_dir: str, path: str) -> None:
    """Record a just-verified published archive without reading it again."""

    try:
        stat_info = os.stat(path, follow_symlinks=False)
    except OSError:
        return
    cache = _load_integrity_cache(backups_dir)
    cache[os.path.basename(path)] = {**_archive_identity(stat_info), "crc_ok": True}
    _write_integrity_cache(backups_dir, cache)


def _check_rotation_tables(path: str, record: JsonObject, verified: JsonObject) -> bool:
    # LevelDB tables are immutable. Reuse checks of unchanged ZIP members
    # across consecutive backups of this world, never for the actual restore.
    tables = record.get("tables")
    if not isinstance(tables, dict):
        return False
    if not tables:
        return True
    if record.get("tables_verified") is not True:
        try:
            deleted, written = record["wal_sequences"]
            with zipfile.ZipFile(path) as archive:
                for name, signature in tables.items():
                    entry = archive.getinfo(name)
                    if signature[:2] != [entry.file_size, entry.CRC]:
                        return False
                    previous = verified.get(name)
                    if previous and previous[:2] == signature[:2]:
                        sequences = previous[2:]
                    elif entry.file_size <= _TABLE_BUFFER_LIMIT:
                        sequences = _Table.validate_stream(io.BytesIO(archive.read(entry)), entry.file_size, name)
                    else:
                        with archive.open(entry) as stream:
                            sequences = _Table.validate_stream(stream, entry.file_size, name)
                    signature[2:] = sequences
                    deleted = max(deleted, sequences[0])
                    written = max(written, sequences[1])
                if written < 0:
                    record["restorable"] = False
                    return False
                if deleted >= written:
                    # The newest update could have removed the last key. Only
                    # a merged read can distinguish that from an unrelated delete.
                    directory = os.path.dirname(path)
                    try:
                        _ensure_space(directory, _archive_size(path, directory))
                    except ValueError:
                        return False
                    with tempfile.TemporaryDirectory(dir=directory) as staging:
                        safe_extract_zip(archive, staging)
                        _validate_staged_database(staging)
        except (OSError, KeyError, TypeError, IndexError):
            return False
        except _ZIP_READ_ERRORS:
            return False
        except ValueError:
            record["restorable"] = False
            return False
        record["tables_verified"] = True
    verified.update(tables)
    return True


@_world_locked
def prune_backups(
    world_path: str,
    keep_paths: Iterable[str | None] | None = None,
    *,
    retention_classes: Iterable[str] | None = None,
) -> None:
    limits = _retention_limits()
    target_classes = set(retention_classes or (RETENTION_ROLLING, RETENTION_RECOVERY))
    target_classes &= {RETENTION_ROLLING, RETENTION_RECOVERY}
    if not target_classes or all(limits[retention_class] is None for retention_class in target_classes):
        return
    backups_dir = ensure_safe_backup_location(world_path)
    if not os.path.isdir(backups_dir):
        return
    _cleanup_stale_backup_artifacts(backups_dir)
    keep = {_normalized_path(path) for path in (keep_paths or []) if path}
    integrity_cache = _load_integrity_cache(backups_dir)
    cache_dirty = [False]
    entries_by_class: dict[str, list[BackupDescriptor]] = {retention_class: [] for retention_class in target_classes}
    for filename in os.listdir(backups_dir):
        if not filename.lower().endswith(".zip"):
            continue
        file_path = os.path.join(backups_dir, filename)
        descriptor = _backup_file_descriptor(file_path, integrity_cache=integrity_cache, cache_dirty=cache_dirty)
        if descriptor is None or not descriptor["restorable"]:
            continue
        retention_class = descriptor["retention_class"]
        if retention_class not in target_classes:
            continue
        entries_by_class[retention_class].append(descriptor)

    delete_candidates = []
    for retention_class, entries in entries_by_class.items():
        max_count = limits[retention_class]
        if max_count is None or len(entries) <= max_count:
            continue
        # A ZIP CRC alone cannot detect corruption already present in the
        # world when it was backed up. Only pay for block checks before deletion.
        verified: JsonObject = {}
        entries.sort(key=_backup_sort_key)
        entries = [entry for entry in entries if _check_rotation_tables(entry["path"], integrity_cache[entry["filename"]], verified)]
        cache_dirty[0] = True
        entries.reverse()
        unprotected = [entry["path"] for entry in entries if _normalized_path(entry["path"]) not in keep]
        protected_count = len(entries) - len(unprotected)
        delete_candidates.extend(unprotected[max(0, max_count - protected_count) :])

    failures = []
    for old_file in delete_candidates:
        try:
            os.remove(old_file)
            if integrity_cache.pop(os.path.basename(old_file), None) is not None:
                cache_dirty[0] = True
        except OSError as exc:
            failures.append((old_file, exc))
    if cache_dirty[0]:
        _write_integrity_cache(backups_dir, integrity_cache)
    if failures:
        raise BackupRetentionError(failures)


def _verify_zip_integrity(zip_path: StrPath | BinaryIO) -> None:
    """Verify all member CRCs of a ZIP archive; raise ValueError on corruption."""

    try:
        with zipfile.ZipFile(zip_path, "r") as zipf:
            bad_member = zipf.testzip()
    except _ZIP_READ_ERRORS as exc:
        # testzip also raises for damaged compressed streams, encrypted members
        # and unsupported methods (NotImplementedError is a RuntimeError).
        # Normalize only at this archive-reading boundary.
        raise ValueError("Backup-Datei ist keine gültige ZIP-Datei oder ist beschädigt.") from exc
    except OSError as exc:
        # The text of an OSError names the full path; the server log keeps it.
        log_error_detail("backup.verify_zip", exc)
        raise ValueError(t("Backup-Datei kann nicht gelesen werden: {error}", error=public_error_text(exc))) from exc
    if bad_member is not None:
        raise ValueError(t("Backup-Datei ist beschädigt (CRC-Fehler): {member}", member=bad_member))


def _ignore_symlink_names(directory: str, names: list[str]) -> list[str]:
    return [name for name in names if is_linklike(os.path.join(directory, name))]


def _raise_walk_error(exc: OSError) -> None:
    if isinstance(exc, PermissionError):
        path = getattr(exc, "filename", None) or t("unbekannt")
        raise ValueError(
            t(
                "Backup abgebrochen: Ein Weltordner kann nicht durchsucht werden. "
                "Pfad: {path}. Bitte Minecraft/Server, Cloud-Sync, Antivirus oder andere Tools schließen.",
                path=path,
            )
        ) from exc
    raise exc


def _backup_target_path(backups_dir: str, display_name: str, timestamp: str, kind: str) -> str:
    """Return a high-entropy final name without creating a visible ZIP placeholder."""

    for _attempt in range(32):
        suffix = f"__{kind}__{timestamp}__{secrets.token_hex(8)}.zip"
        # POSIX filename limits count encoded bytes, not Unicode characters.
        # Keep the existing portable limit without splitting a UTF-8 character.
        max_display_bytes = max(1, MAX_BACKUP_FILENAME_LENGTH - len(suffix))
        safe_display_name = _safe_backup_name(display_name).encode("utf-8")[:max_display_bytes].decode("utf-8", errors="ignore").rstrip(" ._-") or "world"
        path = os.path.join(
            backups_dir,
            f"{safe_display_name}{suffix}",
        )
        if not os.path.lexists(path):
            return path
    raise RuntimeError("Kein freier Dateiname für das Backup verfügbar.")


def _publish_archive_no_clobber(temp_path: str, target_path: str) -> bool:
    """Publish one completed archive without replacing an existing target.

    A hard link gives POSIX and Windows local filesystems an atomic no-clobber
    publish.  Some mounted filesystems do not support hard links; there we copy
    into an exclusively created target.  Listing and retention reject incomplete
    ZIP files, so even a process crash during that fallback cannot turn a partial
    file into a usable backup.
    """

    # Closing and reading the ZIP is not a durability barrier. On Windows the
    # writable descriptor also allows os.fsync() to call the CRT's _commit().
    with open(temp_path, "r+b") as archive:
        os.fsync(archive.fileno())

    try:
        os.link(temp_path, target_path)
    except FileExistsError:
        return False
    except OSError as exc:
        unsupported = {errno.EPERM, errno.EXDEV}
        for name in ("ENOTSUP", "EOPNOTSUPP"):
            value = getattr(errno, name, None)
            if value is not None:
                unsupported.add(value)
        if exc.errno not in unsupported:
            raise
        try:
            fd = os.open(target_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            return False
        try:
            with os.fdopen(fd, "wb") as target, open(temp_path, "rb") as source:
                shutil.copyfileobj(source, target, length=1024 * 1024)
                target.flush()
                os.fsync(target.fileno())
            _verify_zip_integrity(target_path)
        except BaseException as exc:
            remove_backup_after_aborted_write(target_path, exc, operation="backup.copy")
            raise
    try:
        with contextlib.suppress(OSError):
            os.remove(temp_path)
        _sync_backup_directory(os.path.dirname(target_path))
    except Exception as exc:
        # This function only owns a target after link/O_EXCL succeeded. Never
        # allow an unconfirmed publication to authorize a subsequent DB write.
        remove_backup_after_aborted_write(target_path, exc, operation="backup.publish")
        raise
    return True


def _backup_sort_key(entry: BackupDescriptor) -> tuple[float, int, str]:
    # Older metadata has whole seconds only. A random suffix is not a clock.
    return entry["sort_timestamp"], entry["mtime_ns"], entry["filename"]


def _invalid_backup_database() -> ValueError:
    return ValueError(t("Wiederherstellung abgelehnt: Die LevelDB im Backup fehlt, ist unvollständig oder kann nicht gelesen werden."))


def _has_backup_database(archive: zipfile.ZipFile, cache_entry: JsonObject | None = None) -> bool:
    """Check the live LevelDB file set, including legacy ZIPs without a comment."""
    try:
        current = archive.getinfo("db/CURRENT")
        if not 0 < current.file_size <= 4096:
            return False
        manifest_name = archive.read(current).decode("utf-8").strip()
        if not re.fullmatch(r"MANIFEST-[0-9]{6,}", manifest_name):
            return False
        manifest_entry = archive.getinfo(f"db/{manifest_name}")
        if not 0 < manifest_entry.file_size <= _MAX_METADATA_BYTES:
            return False
        manifest = _parse_manifest(archive.read(manifest_entry))
        manifest.validate_for_write()
        tables = {number for level in manifest.files.values() for number in level}
        for number in tables:
            try:
                table = archive.getinfo(f"db/{number:06d}.ldb")
            except KeyError:
                table = archive.getinfo(f"db/{number:06d}.sst")
            if table.file_size < 48:  # SST footer
                return False
            if cache_entry is not None:
                cache_entry["tables"][table.filename] = [table.file_size, table.CRC]
        # A valid ZIP checksum can still cover a torn write. Check active logs
        # before this archive can displace an older backup during rotation.
        logs = []
        remaining = _MAX_METADATA_BYTES - manifest_entry.file_size
        for entry in archive.infolist():
            if not entry.filename.startswith("db/"):
                continue
            log_number = manifest.live_log_number(entry.filename[3:])
            if log_number is not None:
                remaining -= entry.file_size
                if remaining < 0:
                    return False
                logs.append((log_number, entry.filename))
        memtable: dict[bytes, tuple[int, int, bytes]] = {}
        for _, name in sorted(logs):
            tail = LogTail()
            _replay_wal(archive.read(name), memtable, recover_tail=True, tail=tail)
            if tail.discarded_at is not None:
                return False
        newest = [-1, -1]
        for sequence, kind, _ in memtable.values():
            newest[kind] = max(newest[kind], sequence)
        if cache_entry is not None:
            cache_entry["wal_sequences"] = newest
        return bool(tables) or newest[_TYPE_VALUE] >= 0
    except (KeyError, ValueError):
        return False


def _validate_staged_database(staging_dir: str) -> None:
    # Opening alone can leave large sets of tables unopened. Read all live
    # blocks through the same bounded reader as the editor before the swap.
    try:
        with contextlib.closing(ReadonlyLevelDbAdapter(os.path.join(staging_dir, "db"))) as reader:
            reader._manifest.validate_for_write()
            found = False
            # Normal browsing may recover the prefix of a torn log. A restore
            # must not silently replace a good world with that partial state.
            if reader._wal_tail.discarded_at is None:
                for _ in reader.iter_items():
                    found = True
    except (OSError, ValueError) as exc:
        raise _invalid_backup_database() from exc
    if not found:
        raise _invalid_backup_database()


def _backup_file_descriptor(
    path: str,
    *,
    integrity_cache: JsonObject | None = None,
    cache_dirty: list[bool] | None = None,
) -> BackupDescriptor | None:
    """Read listing/retention metadata, caching full checks by file identity."""

    try:
        stat_info = os.stat(path, follow_symlinks=False)
        if is_linklike(path) or not stat.S_ISREG(stat_info.st_mode) or stat_info.st_size <= 0:
            return None
        filename = os.path.basename(path)
        cached = None
        if integrity_cache is not None and cache_dirty is not None:
            # Every archive, including one carrying valid-looking metadata, must
            # have passed a complete CRC scan. App-created backups seed this
            # cache immediately after their verified atomic publication; copied
            # or changed archives are scanned once and then reused by identity.
            if not _cached_integrity_is_valid(path, stat_info, integrity_cache, cache_dirty):
                return None
            cached = integrity_cache[filename]
        else:
            _verify_zip_integrity(path)
        with zipfile.ZipFile(path, "r") as zipf:
            metadata = _read_backup_metadata(zipf, filename)
            if cached is not None and type(cached.get("restorable")) is bool and isinstance(cached.get("tables"), dict):
                restorable = cached["restorable"]
            else:
                if cached is not None:
                    cached["tables"] = {}
                try:
                    # Check permanent layout errors, not an operator's adjustable
                    # size limit. A large but valid archive can be restored after
                    # raising that limit without changing its cache identity.
                    _check_zip_members(zipf, os.path.dirname(path), limit_mib=None)
                    restorable = _has_backup_database(zipf, cached)
                except ValueError:
                    restorable = False
                if cached is not None and cache_dirty is not None:
                    cached["restorable"] = restorable
                    cache_dirty[0] = True
    except (OSError, ValueError, zipfile.BadZipFile):
        return None

    created_at = _parse_created_at(metadata.get("created_at"))
    sort_timestamp = created_at.timestamp() if created_at is not None else stat_info.st_mtime
    return {
        "path": path,
        "filename": os.path.basename(path),
        "size_bytes": stat_info.st_size,
        "mtime": stat_info.st_mtime,
        "mtime_ns": stat_info.st_mtime_ns,
        "restorable": restorable,
        "created_at": created_at,
        "sort_timestamp": sort_timestamp,
        "kind": metadata["kind"],
        "kind_label": BACKUP_KIND_LABELS[metadata["kind"]] if restorable else t("Keine vollständige Bedrock-Welt"),
        "retention_class": metadata["retention_class"],
        "restore_source": metadata.get("restore_source"),
        "schema_version": metadata.get("schema_version", 0),
    }


def _is_complete_backup_file(path: str) -> bool:
    descriptor = _backup_file_descriptor(path)
    return descriptor is not None and descriptor["restorable"]


@_world_locked
def create_backup(
    world_path: str,
    *,
    prune_after: bool = True,
    backup_kind: str = BACKUP_KIND_AUTOMATIC,
    restore_source: str | None = None,
) -> BackupPath:
    if not os.path.exists(world_path):
        raise FileNotFoundError("Welt-Ordner existiert nicht.")

    backup_kind = _normalize_backup_kind(backup_kind)
    backups_dir = ensure_safe_backup_location(world_path)
    _create_backup_directory(backups_dir)
    _cleanup_stale_backup_artifacts(backups_dir)

    source_before = source_snapshot(world_path)
    created_at = _utc_now()
    timestamp = created_at.strftime("%Y%m%dT%H%M%SZ")
    display_name = _safe_backup_name(get_world_name(world_path))
    metadata = _backup_metadata(
        world_path,
        kind=backup_kind,
        created_at=created_at,
        restore_source=restore_source,
    )
    backups_dir_normalized = os.path.normpath(os.path.abspath(backups_dir))
    total_bytes, entry_count = _backup_tree_stats(world_path, backups_dir)
    _ensure_space(backups_dir, _zip_space_estimate(total_bytes, entry_count))

    try:
        fd, tmp_path = tempfile.mkstemp(prefix=".mcbe_backup_", suffix=".part", dir=backups_dir)
        os.close(fd)
    except PermissionError as exc:
        raise ValueError(f"Backup abgebrochen: Der Backup-Ordner ist nicht beschreibbar. Pfad: {backups_dir}.") from exc

    backup_zip_path = None
    try:
        # ZIP dates cannot represent every valid filesystem timestamp. Clamp
        # archive metadata only; source files and their contents stay untouched.
        with zipfile.ZipFile(tmp_path, "w", zipfile.ZIP_DEFLATED, strict_timestamps=False) as zipf:
            for root, dirs, files in os.walk(world_path, onerror=_raise_walk_error):
                reject_linklike_entry(root)
                root_abs = os.path.normpath(os.path.abspath(root))
                if _is_path_inside_or_same(root_abs, backups_dir_normalized):
                    dirs[:] = []
                    continue
                for name in dirs + files:
                    reject_linklike_entry(os.path.join(root, name))
                dirs[:] = [d for d in dirs if not _is_path_inside_or_same(os.path.join(root, d), backups_dir_normalized)]
                for dirname in dirs:
                    dir_path = os.path.join(root, dirname)
                    arcname = os.path.relpath(dir_path, world_path).replace(os.sep, "/").rstrip("/") + "/"
                    try:
                        zipf.write(dir_path, arcname)
                    except PermissionError as exc:
                        raise ValueError(
                            t(
                                "Backup abgebrochen: Ein Weltordner kann nicht gelesen werden. "
                                "Pfad: {path}. Bitte Minecraft/Server, Cloud-Sync, Antivirus oder andere Tools schließen.",
                                path=dir_path,
                            )
                        ) from exc
                    except FileNotFoundError as exc:
                        raise ValueError(
                            "Backup abgebrochen: Weltordner ist während der Sicherung verschwunden. "
                            "Bitte Minecraft/Server vollständig stoppen und erneut speichern."
                        ) from exc
                for file in files:
                    file_path = os.path.join(root, file)
                    reject_linklike_entry(file_path)
                    if _is_path_inside_or_same(file_path, backups_dir_normalized):
                        continue
                    arcname = os.path.relpath(file_path, world_path)
                    try:
                        compress_type = zipfile.ZIP_STORED if file.lower().endswith(_STORED_BACKUP_SUFFIXES) else None
                        zipf.write(file_path, arcname, compress_type=compress_type)
                    except PermissionError as exc:
                        raise ValueError(
                            t(
                                "Backup abgebrochen: Eine Weltdatei kann nicht gelesen werden. "
                                "Pfad: {path}. Bitte Minecraft/Server, Cloud-Sync, Antivirus oder andere Tools schließen.",
                                path=file_path,
                            )
                        ) from exc
                    except FileNotFoundError as exc:
                        raise ValueError(
                            "Backup abgebrochen: Weltdatei ist während der Sicherung verschwunden. "
                            "Bitte Minecraft/Server vollständig stoppen und erneut speichern."
                        ) from exc
            zipf.comment = _metadata_comment(metadata)
            # A published recovery copy must satisfy the restore contract.
            validate_zip_members(zipf, world_path)

        _verify_zip_integrity(tmp_path)
        # Reject a mixed archive while it still has its private temporary name.
        # A crash or failed cleanup after publication must not expose it as a
        # usable recovery copy.
        if source_snapshot(world_path) != source_before:
            raise BackupSourceChangedError(
                "Backup verworfen: Die Welt wurde während der Sicherung verändert. Bitte Server vollständig stoppen und erneut versuchen."
            )
        for _attempt in range(32):
            candidate = _backup_target_path(backups_dir, display_name, timestamp, backup_kind)
            try:
                published = _publish_archive_no_clobber(tmp_path, candidate)
            except PermissionError as exc:
                error = ValueError(f"Backup abgebrochen: Die fertige Backup-ZIP kann nicht im Backup-Ordner abgelegt werden. Pfad: {candidate}.")
                if warning := getattr(exc, "cleanup_warning", None):
                    _set_error_detail(error, "cleanup_warning", warning)
                raise error from exc
            if published:
                backup_zip_path = candidate
                break
        if backup_zip_path is None:
            raise RuntimeError("Backup konnte nicht kollisionsfrei veröffentlicht werden.")
        # Check after synchronization/publication as well as compression. The
        # world lock keeps listing/retention away until this check has passed.
        if source_snapshot(world_path) != source_before:
            raise BackupSourceChangedError(
                "Backup verworfen: Die Welt wurde während der Sicherung verändert. Bitte Server vollständig stoppen und erneut versuchen."
            )
    except Exception as exc:
        remove_backup_after_aborted_write(backup_zip_path, exc, operation="backup.verify")
        try:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
        except OSError:
            LOGGER.exception("Temporäre Backup-Datei konnte nach einem Fehler nicht entfernt werden: %s", tmp_path)
        raise

    _seed_verified_integrity_cache(backups_dir, backup_zip_path)

    if prune_after:
        retention_class = _retention_class_for_kind(backup_kind)
        if retention_class != RETENTION_PINNED:
            prune_backups(world_path, keep_paths=[backup_zip_path], retention_classes=[retention_class])
    return BackupPath(backup_zip_path)


def _validate_backup_path_for_world(world_path: str, backup_path: str) -> str:
    backups_dir = os.path.abspath(ensure_safe_backup_location(world_path))
    candidate = os.path.abspath(os.path.normpath(backup_path))
    if os.path.commonpath([backups_dir, candidate]) != backups_dir:
        raise ValueError("Backup-Datei liegt außerhalb des Backup-Ordners.")
    if not candidate.lower().endswith(".zip"):
        raise ValueError("Backup-Datei muss eine ZIP-Datei sein.")
    if is_linklike(candidate):
        raise ValueError("Backup-Datei darf kein Symlink sein.")
    real_candidate = os.path.realpath(candidate)
    real_backups_dir = os.path.realpath(backups_dir)
    if os.path.commonpath([real_backups_dir, real_candidate]) != real_backups_dir:
        raise ValueError("Backup-Datei liegt real außerhalb des Backup-Ordners.")
    return candidate


def resolve_backup_path(world_path: str, backup_file: str) -> str:
    if not isinstance(backup_file, str) or not backup_file:
        raise ValueError("Ungültiger Backup-Dateiname.")
    # Treat both POSIX and Windows separators as path separators on every host.
    # Otherwise ``..\outside.zip`` is a plain filename on Linux and can bypass
    # the basename check while still being interpreted as traversal by Windows
    # clients/tools.
    if any(sep in backup_file for sep in ("/", "\\")) or backup_file in {".", ".."}:
        raise ValueError("Ungültiger Backup-Dateiname.")

    backups_dir = os.path.abspath(ensure_safe_backup_location(world_path))
    return _validate_backup_path_for_world(world_path, os.path.join(backups_dir, backup_file))


@_world_locked
def delete_backup(world_path: str, backup_file: str) -> str:
    backup_path = resolve_backup_path(world_path, backup_file)
    try:
        stat_info = os.stat(backup_path, follow_symlinks=False)
    except FileNotFoundError as exc:
        raise FileNotFoundError("Backup-Datei existiert nicht.") from exc
    if not stat.S_ISREG(stat_info.st_mode):
        raise ValueError("Backup-Datei ist keine reguläre Datei.")
    os.remove(backup_path)
    backups_dir = ensure_safe_backup_location(world_path)
    integrity_cache = _load_integrity_cache(backups_dir)
    if integrity_cache.pop(os.path.basename(backup_path), None) is not None:
        _write_integrity_cache(backups_dir, integrity_cache)
    return backup_path


def _restore_world_id(world_path: str) -> str:
    normalized = os.path.normcase(os.path.realpath(os.path.abspath(os.path.normpath(world_path))))
    return hashlib.sha256(normalized.encode("utf-8", errors="surrogatepass")).hexdigest()


def _restore_token(world_path: str, backup_path: str, *, size_bytes: int, sha256: str) -> RestoreToken:
    return {
        "version": RESTORE_TOKEN_VERSION,
        "world_id": _restore_world_id(world_path),
        "filename": os.path.basename(backup_path),
        "size_bytes": size_bytes,
        "sha256": sha256,
    }


def _validated_restore_token(token: object) -> RestoreToken:
    if not isinstance(token, dict):
        raise ValueError("Restore abgelehnt: Die Restore-Vorschau fehlt oder ist veraltet. Bitte Vorschau neu laden.")
    version = token.get("version")
    world_id = token.get("world_id")
    filename = token.get("filename")
    size_bytes = token.get("size_bytes")
    sha256 = token.get("sha256")
    if version != RESTORE_TOKEN_VERSION:
        raise ValueError("Restore abgelehnt: Die Restore-Vorschau hat ein unbekanntes Format. Bitte Vorschau neu laden.")
    if not isinstance(world_id, str) or len(world_id) != 64 or any(ch not in "0123456789abcdef" for ch in world_id):
        raise ValueError("Restore abgelehnt: Die Restore-Vorschau ist ungültig. Bitte Vorschau neu laden.")
    if not isinstance(filename, str) or not filename:
        raise ValueError("Restore abgelehnt: Die Restore-Vorschau ist ungültig. Bitte Vorschau neu laden.")
    if isinstance(size_bytes, bool) or not isinstance(size_bytes, int) or size_bytes < 0:
        raise ValueError("Restore abgelehnt: Die Restore-Vorschau ist ungültig. Bitte Vorschau neu laden.")
    if not isinstance(sha256, str) or len(sha256) != 64 or any(ch not in "0123456789abcdef" for ch in sha256):
        raise ValueError("Restore abgelehnt: Die Restore-Vorschau ist ungültig. Bitte Vorschau neu laden.")
    return {
        "version": version,
        "world_id": world_id,
        "filename": filename,
        "size_bytes": size_bytes,
        "sha256": sha256,
    }


@_world_locked
def snapshot_backup_for_restore(world_path: str, backup_path: str, *, expected_token: object = None) -> str:
    """Copy the selected backup to a private immutable restore source.

    The source is opened once after path validation.  Later restore work reads
    only the private snapshot, so replacing the user-visible ZIP while the
    pre-restore backup is being created cannot change what gets restored.
    """

    source_path = _validate_backup_path_for_world(world_path, backup_path)
    normalized_token = _validated_restore_token(expected_token) if expected_token is not None else None
    if normalized_token is not None:
        if not secrets.compare_digest(normalized_token["world_id"], _restore_world_id(world_path)):
            raise ValueError("Restore abgelehnt: Die ausgewählte Welt wurde seit der Vorschau gewechselt. Bitte Vorschau neu laden.")
        if normalized_token["filename"] != os.path.basename(source_path):
            raise ValueError("Restore abgelehnt: Das ausgewählte Backup stimmt nicht mehr mit der Vorschau überein. Bitte Vorschau neu laden.")
    source_stat = os.stat(source_path, follow_symlinks=False)
    if not stat.S_ISREG(source_stat.st_mode):
        raise ValueError("Backup-Datei ist keine reguläre Datei.")
    backups_dir = os.path.abspath(ensure_safe_backup_location(world_path))
    _preflight_restore(world_path, source_path, backups_dir)
    snapshot_dir = os.path.join(backups_dir, ".restore_sources")
    os.makedirs(snapshot_dir, exist_ok=True)
    if is_linklike(snapshot_dir) or not _is_path_inside_or_same(snapshot_dir, backups_dir):
        raise ValueError("Temporärer Restore-Ordner ist unsicher.")
    fd, snapshot_path = tempfile.mkstemp(prefix="restore_source_", suffix=".zip", dir=snapshot_dir)
    try:
        with open(source_path, "rb") as source, os.fdopen(fd, "wb") as snapshot:
            # fdopen owns and closes the descriptor from this point onward.
            # Invalidate our raw handle before any operation in the with-body can
            # fail, so cleanup can never close a descriptor number reused elsewhere.
            fd = -1
            if not os.path.samestat(source_stat, os.fstat(source.fileno())):
                raise ValueError("Backup-Datei wurde während der Restore-Vorbereitung ersetzt.")
            digest = hashlib.sha256()
            size_bytes = 0
            while chunk := source.read(1024 * 1024):
                snapshot.write(chunk)
                digest.update(chunk)
                size_bytes += len(chunk)
            snapshot.flush()
            os.fsync(snapshot.fileno())
        actual_token = _restore_token(
            world_path,
            source_path,
            size_bytes=size_bytes,
            sha256=digest.hexdigest(),
        )
        if normalized_token is not None and (
            normalized_token["size_bytes"] != actual_token["size_bytes"] or not secrets.compare_digest(normalized_token["sha256"], actual_token["sha256"])
        ):
            raise ValueError("Restore abgelehnt: Die Backup-Datei wurde seit der Vorschau verändert. Bitte Vorschau neu laden.")
        _verify_zip_integrity(snapshot_path)
        with zipfile.ZipFile(snapshot_path) as archive:
            if not _has_backup_database(archive):
                raise _invalid_backup_database()
        return snapshot_path
    except Exception as exc:
        if fd >= 0:
            with contextlib.suppress(OSError):
                os.close(fd)
        try:
            os.remove(snapshot_path)
        except OSError as cleanup_exc:
            warning = t("Temporärer Restore-Snapshot konnte nicht entfernt werden: {path} ({error})", path=snapshot_path, error=cleanup_exc)
            existing = getattr(exc, "cleanup_warning", None)
            _set_error_detail(exc, "cleanup_warning", f"{existing} {warning}" if existing else warning)
            _set_error_detail(exc, "source_snapshot_path", snapshot_path)
            LOGGER.exception("Temporärer Restore-Snapshot konnte nach einem Fehler nicht entfernt werden: %s", snapshot_path)
        raise


# Win32 turns these names into streams, devices or silently shortened paths.
# On POSIX they are ordinary names that Linux/Docker worlds may contain, so
# applying the rules there would block every backup of such a world.
_WINDOWS_PATH_RULES = os.name == "nt"


def _safe_zip_member_name(name: str) -> str:
    if not name or "\0" in name or "\\" in name:
        raise ValueError(f"Unsicherer Pfad im Backup: {name}")
    # Check raw components before PurePosixPath collapses '.' or empty parts.
    for part in name.removesuffix("/").split("/"):
        if part in {"", ".", ".."} or (_WINDOWS_PATH_RULES and _is_unsafe_windows_name(part)):
            raise ValueError(f"Unsicherer Pfad im Backup: {name}")
    path = PurePosixPath(name)
    if path.is_absolute() or any(part in ("", ".", "..") for part in path.parts):
        raise ValueError(f"Unsicherer Pfad im Backup: {name}")
    return str(path)


def _check_backup_totals(total_bytes: int, entry_count: int, limit_mib: int) -> None:
    if entry_count > MAX_BACKUP_MEMBERS:
        raise ValueError(t("Backup enthält zu viele Dateien (max {limit}).", limit=MAX_BACKUP_MEMBERS))
    if total_bytes > limit_mib * 1024 * 1024:
        raise BackupLimitError(
            t(
                "Backup überschreitet maximal {limit} MiB unkomprimiert (benötigt: {required} MiB). "
                "Bitte das Backup-Limit unter Werkzeuge & Einstellungen → Backup-Manager anpassen.",
                limit=limit_mib,
                required=(total_bytes + 1024 * 1024 - 1) // (1024 * 1024),
            )
        )


def _backup_tree_stats(world_path: str, backups_dir: str) -> tuple[int, int]:
    """Reject unsupported entries before creating a complete-world ZIP."""
    limit = get_backup_settings(default_mib=MAX_BACKUP_UNCOMPRESSED_MB)["max_uncompressed_mib"]
    total_bytes = entry_count = 0
    for root, dirs, files in os.walk(world_path, onerror=_raise_walk_error):
        reject_linklike_entry(root)
        if _is_path_inside_or_same(root, backups_dir):
            dirs[:] = []
            continue
        for name in dirs + files:
            reject_linklike_entry(os.path.join(root, name))
        dirs[:] = [d for d in dirs if not _is_path_inside_or_same(os.path.join(root, d), backups_dir)]
        entry_count += len(dirs)
        for name in files:
            path = os.path.join(root, name)
            reject_linklike_entry(path)
            if _is_path_inside_or_same(path, backups_dir):
                continue
            info = os.stat(path, follow_symlinks=False)
            if not stat.S_ISREG(info.st_mode):
                raise ValueError(t("Backup abgebrochen: Die Welt enthält eine nicht reguläre Datei: {path}", path=path))
            total_bytes += info.st_size
            entry_count += 1
            _check_backup_totals(total_bytes, entry_count, limit)
        _check_backup_totals(total_bytes, entry_count, limit)
    return total_bytes, entry_count


def _zip_space_estimate(total_bytes: int, entry_count: int) -> int:
    # DEFLATE can expand incompressible input; also reserve archive metadata.
    return total_bytes + total_bytes // 100 + entry_count * 4096 + 1024 * 1024


def _ensure_space(path: str, required_bytes: int) -> None:
    reserve = max(_MIN_FREE_SPACE_RESERVE, required_bytes // 20)
    free = shutil.disk_usage(path).free
    if free < required_bytes + reserve:
        raise ValueError(
            t(
                "Nicht genügend freier Speicherplatz für Backup/Restore: benötigt ca. {required} MiB einschließlich Reserve, verfügbar {free} MiB.",
                required=(required_bytes + reserve + 1024 * 1024 - 1) // (1024 * 1024),
                free=free // (1024 * 1024),
            )
        )


def _archive_size(archive_path: str, world_path: str) -> int:
    try:
        with zipfile.ZipFile(archive_path) as zipf:
            validate_zip_members(zipf, world_path)
            return sum(member.file_size for member in zipf.infolist())
    except zipfile.BadZipFile as exc:
        raise ValueError("Backup-Datei ist keine gültige ZIP-Datei oder ist beschädigt.") from exc


def _preflight_restore(world_path: str, archive_path: str, backups_dir: str) -> None:
    """Budget staging, immutable source and pre-restore backup per filesystem."""
    unpacked = _archive_size(archive_path, world_path)
    current_size, current_count = _backup_tree_stats(world_path, backups_dir)
    requirements = [
        (os.path.dirname(os.path.abspath(world_path)), unpacked),
        (backups_dir, os.path.getsize(archive_path) + _zip_space_estimate(current_size, current_count)),
    ]
    volumes: dict[int, tuple[str, int]] = {}
    for path, size in requirements:
        device = os.stat(path).st_dev
        previous = volumes.get(device, (path, 0))
        volumes[device] = (path, previous[1] + size)
    for path, size in volumes.values():
        _ensure_space(path, size)


def validate_zip_members(zipf: zipfile.ZipFile, target_dir: str) -> int:
    """Validate all members and return the uncompressed limit applied, in MiB."""
    limit = get_backup_settings(default_mib=MAX_BACKUP_UNCOMPRESSED_MB)["max_uncompressed_mib"]
    _check_zip_members(zipf, target_dir, limit_mib=limit)
    return limit


def _check_zip_members(zipf: zipfile.ZipFile, target_dir: str, *, limit_mib: int | None) -> None:
    target_dir = os.path.abspath(target_dir)
    total_uncompressed = 0
    members: dict[str, zipfile.ZipInfo] = {}
    for i, member in enumerate(zipf.infolist()):
        if i >= MAX_BACKUP_MEMBERS:
            raise ValueError(t("Backup enthält zu viele Dateien (max {limit}).", limit=MAX_BACKUP_MEMBERS))
        safe_name = _safe_zip_member_name(member.filename)
        if member.flag_bits & 0x1:
            raise ValueError("Verschlüsselte Backup-ZIP-Einträge werden nicht unterstützt.")
        if member.is_dir() and member.file_size:
            raise ValueError("Backup-Datei ist keine gültige ZIP-Datei oder ist beschädigt.")
        member_target = os.path.abspath(os.path.join(target_dir, *PurePosixPath(safe_name).parts))
        if os.path.commonpath([target_dir, member_target]) != target_dir:
            raise ValueError(f"Unsicherer Pfad im Backup: {member.filename}")
        # A trailing separator sorts each parent immediately before its
        # descendants, even with siblings such as "folder.txt".
        norm_name = os.path.normcase(os.path.normpath(safe_name)) + os.sep
        if norm_name in members:
            raise ValueError(f"Doppelter Eintrag im Backup: {member.filename}")
        members[norm_name] = member
        total_uncompressed += member.file_size
        if limit_mib is not None:
            _check_backup_totals(total_uncompressed, i + 1, limit_mib)
    for parent, child in pairwise(sorted(members)):
        if child.startswith(parent) and not members[parent].is_dir():
            raise ValueError(f"Unsicherer Pfad im Backup: {members[child].filename}")


def safe_extract_zip(zipf: zipfile.ZipFile, target_dir: str) -> None:
    validate_zip_members(zipf, target_dir)
    target_dir = os.path.abspath(target_dir)
    os.makedirs(target_dir, exist_ok=True)
    created_dirs = {os.path.normcase(target_dir): target_dir}
    for member in zipf.infolist():
        safe_name = _safe_zip_member_name(member.filename)
        parts = PurePosixPath(safe_name).parts
        target_path = os.path.join(target_dir, *parts)
        try:
            directory = target_dir
            for part in parts if member.is_dir() else parts[:-1]:
                directory = os.path.join(directory, part)
                normalized = os.path.normcase(directory)
                if normalized not in created_dirs:
                    # Only reuse directories created under the same spelling.
                    # DOS 8.3 aliases can otherwise merge unrelated ZIP trees.
                    os.mkdir(directory)
                    created_dirs[normalized] = directory
            if member.is_dir():
                # Direct restore also checks the local header and CRC of each
                # directory, even when no regular file uses that directory.
                with zipf.open(member) as source:
                    if source.read(1):
                        raise zipfile.BadZipFile("Unexpected ZIP directory payload")
                continue
            # Lexically distinct names may alias on the target filesystem.
            # Never overwrite an earlier member in the private staging tree.
            with zipf.open(member, "r") as src, open(target_path, "xb") as dst:
                shutil.copyfileobj(src, dst)
                if dst.tell() != member.file_size:
                    raise zipfile.BadZipFile("Incomplete ZIP member")
                # Closing alone can leave dirty pages and deferred I/O errors.
                # Persist each staged file before the current world is renamed
                # and its rollback directory can be removed.
                dst.flush()
                os.fsync(dst.fileno())
        except FileExistsError as exc:
            raise ValueError(t("Backup enthält kollidierende Dateisystempfade: {path}", path=member.filename)) from exc
    # Children were created after their parents. Persist their entries first;
    # real sync errors must abort while the original world is still in place.
    for directory in reversed(created_dirs.values()):
        _sync_backup_directory(directory)


def _restore_xattr_names(path: str) -> list[str]:
    if sys.platform != "win32":
        try:
            return os.listxattr(path, follow_symlinks=False)
        except OSError as exc:
            if exc.errno not in {errno.ENOTSUP, errno.EINVAL}:
                raise
    return []


def _preserve_restore_access(world_path: str, staging_dir: str) -> None:
    """Keep the existing POSIX access policy instead of publishing mkdtemp's 0700.

    ZIPs carry neither ownership nor a complete ACL policy. Existing paths use
    the current world's metadata; restored-only paths inherit the nearest
    existing directory's owner, group, access mode and default ACL. Never
    publish under a different owner merely because a process cannot preserve
    that identity.
    """

    if sys.platform != "win32" and os.name == "posix":
        world_path = os.path.abspath(world_path)
        staging_dir = os.path.abspath(staging_dir)
        try:
            for directory, _dirs, files in os.walk(staging_dir, topdown=False, onerror=_raise_walk_error):
                for target in [*(os.path.join(directory, name) for name in files), directory]:
                    target_is_dir = os.path.isdir(target)
                    source = os.path.join(world_path, os.path.relpath(target, staging_dir))
                    exact_source = os.path.exists(source) and os.path.isdir(source) == target_is_dir
                    if not exact_source:
                        source = os.path.dirname(source)
                        while not os.path.isdir(source):
                            source = os.path.dirname(source)
                    reject_linklike_entry(source)
                    source_info = os.stat(source, follow_symlinks=False)
                    target_info = os.stat(target, follow_symlinks=False)
                    if (target_info.st_uid, target_info.st_gid) != (source_info.st_uid, source_info.st_gid):
                        os.chown(target, source_info.st_uid, source_info.st_gid, follow_symlinks=False)
                    if exact_source:
                        shutil.copystat(source, target, follow_symlinks=False)
                        # The content changed. Keep the extraction timestamps so
                        # lightweight world-change checks notice the replacement.
                        os.utime(target, ns=(target_info.st_atime_ns, target_info.st_mtime_ns), follow_symlinks=False)
                    # copystat treats unsupported/denied xattrs as optional.
                    # An existing access/default ACL is not optional here.
                    inherited_access_acl = False
                    if hasattr(os, "listxattr"):
                        # Query each filesystem independently. Unsupported
                        # staging xattrs must not bypass a source ACL, and an
                        # unsupported source must not retain staging-only ACLs.
                        source_attrs = _restore_xattr_names(source)
                        target_attrs = _restore_xattr_names(target)
                        names = ("system.posix_acl_access", "system.posix_acl_default") if target_is_dir else ("system.posix_acl_access",)
                        for name in names:
                            source_name = name if exact_source else "system.posix_acl_default"
                            if source_name in source_attrs:
                                acl = os.getxattr(source, source_name, follow_symlinks=False)
                                if not exact_source:
                                    # Setting a minimal access ACL can make
                                    # Linux store only mode bits, with no
                                    # readable access-ACL xattr afterwards.
                                    os.setxattr(target, name, acl, follow_symlinks=False)
                                    if name == "system.posix_acl_access":
                                        inherited_access_acl = True
                                elif os.getxattr(target, name, follow_symlinks=False) != acl:
                                    raise OSError("Restore-ACL konnte nicht übernommen werden.")
                            elif name in target_attrs:
                                # An inherited staging ACL must not grant
                                # access that the original path never had.
                                os.removexattr(target, name, follow_symlinks=False)
                    if not exact_source:
                        # chmod also changes an access ACL's mask. Inherited
                        # defaults define their own permissions independently
                        # of the source directory's current access mode.
                        permission_source = os.stat(target, follow_symlinks=False) if inherited_access_acl else source_info
                        mode = stat.S_IMODE(permission_source.st_mode) & (0o777 if target_is_dir else 0o666)
                        if target_is_dir:
                            mode |= source_info.st_mode & stat.S_ISGID
                        os.chmod(target, mode)
                    if target_is_dir:
                        _sync_backup_directory(target)
                    else:
                        with open(target, "rb") as restored:
                            os.fsync(restored.fileno())
        except OSError as exc:
            raise ValueError(
                t(
                    "Restore abgelehnt: Die vorhandenen Dateirechte der Welt können nicht übernommen werden. "
                    "Verwende für Editor und Server dieselbe unprivilegierte Benutzer- und Gruppenzuordnung."
                )
            ) from exc


@_world_locked
def list_backups(world_path: str) -> list[BackupListEntry]:
    backups_dir = ensure_safe_backup_location(world_path)
    backups_list: list[BackupListEntry] = []

    if os.path.exists(backups_dir):
        _cleanup_stale_backup_artifacts(backups_dir)
        integrity_cache = _load_integrity_cache(backups_dir)
        cache_dirty = [False]
        for file in os.listdir(backups_dir):
            if not file.lower().endswith(".zip"):
                continue
            file_path = os.path.join(backups_dir, file)
            descriptor = _backup_file_descriptor(file_path, integrity_cache=integrity_cache, cache_dirty=cache_dirty)
            if descriptor is None:
                continue
            created_at = descriptor["created_at"]
            modified_at = _utc_datetime_from_timestamp(descriptor["mtime"])
            display_datetime = _backup_display_datetime(created_at or modified_at)
            backups_list.append(
                {
                    "filename": file,
                    "size_mb": round(descriptor["size_bytes"] / (1024 * 1024), 2),
                    "date": display_datetime,
                    "created_at": _metadata_created_at(created_at) if created_at is not None else None,
                    "modified_at": _metadata_created_at(modified_at) if modified_at is not None else None,
                    "kind": descriptor["kind"],
                    "kind_label": descriptor["kind_label"],
                    "retention_class": descriptor["retention_class"],
                    "restore_source": descriptor["restore_source"],
                    "restorable": descriptor["restorable"],
                    "sort_key": _backup_sort_key(descriptor),
                }
            )
        if cache_dirty[0]:
            _write_integrity_cache(backups_dir, integrity_cache)

    backups_list.sort(key=lambda x: x["sort_key"], reverse=True)
    for entry in backups_list:
        entry.pop("sort_key", None)
    return backups_list


@_world_locked
def preview_backup(world_path: str, backup_file: str) -> JsonObject:
    """Return a safe, non-mutating preview for a restore candidate."""
    backup_zip_path = resolve_backup_path(world_path, backup_file)
    if not os.path.exists(backup_zip_path):
        raise FileNotFoundError("Backup-Datei existiert nicht.")
    _archive_size(backup_zip_path, world_path)

    stat_info = os.stat(backup_zip_path, follow_symlinks=False)
    if not stat.S_ISREG(stat_info.st_mode):
        raise ValueError("Backup-Datei ist keine reguläre Datei.")
    try:
        with open(backup_zip_path, "rb") as source:
            if not os.path.samestat(stat_info, os.fstat(source.fileno())):
                raise ValueError("Backup-Datei wurde während der Vorschau ersetzt.")
            digest = hashlib.sha256()
            size_bytes = 0
            while chunk := source.read(1024 * 1024):
                digest.update(chunk)
                size_bytes += len(chunk)
            source.seek(0)
            # Die Vorschau ist die Sicherheitsentscheidung vor der Bestätigung.
            # Deshalb muss sie denselben vollständigen CRC-Check wie der eigentliche
            # Restore durchführen und nicht nur die wenigen angezeigten Mitglieder
            # lesen. Das offene Handle bindet die Prüfung an dieselbe Dateiidentität.
            _verify_zip_integrity(source)
            source.seek(0)
            with zipfile.ZipFile(source, "r") as zipf:
                metadata = _read_backup_metadata(zipf, os.path.basename(backup_zip_path))
                limit_mib = validate_zip_members(zipf, world_path)
                infos = zipf.infolist()
                file_count = sum(1 for member in infos if not member.is_dir())
                dir_count = sum(1 for member in infos if member.is_dir())
                total_uncompressed = sum(member.file_size for member in infos)
                top_level = sorted({PurePosixPath(member.filename).parts[0] for member in infos if PurePosixPath(member.filename).parts})[:20]
                if not _has_backup_database(zipf):
                    raise _invalid_backup_database()
                levelname = None
                for candidate in ("levelname.txt", "world_icon.jpeg"):
                    if candidate in zipf.namelist():
                        if candidate == "levelname.txt":
                            try:
                                with zipf.open(candidate, "r") as levelname_file:
                                    levelname = levelname_file.read(2048).decode("utf-8", errors="replace").strip()[:160]
                            except (OSError, UnicodeDecodeError):
                                levelname = None
                        break
    except zipfile.BadZipFile as exc:
        raise ValueError("Backup-Datei ist keine gültige ZIP-Datei oder ist beschädigt.") from exc

    created_at = _parse_created_at(metadata.get("created_at"))
    modified_at = _utc_datetime_from_timestamp(stat_info.st_mtime)
    displayed_timestamp = _backup_display_datetime(created_at or modified_at)

    return {
        "success": True,
        "backup_token": _restore_token(
            world_path,
            backup_zip_path,
            size_bytes=size_bytes,
            sha256=digest.hexdigest(),
        ),
        "backup": {
            "filename": os.path.basename(backup_zip_path),
            "size_mb": round(stat_info.st_size / (1024 * 1024), 2),
            "modified": displayed_timestamp,
            "created_at": _metadata_created_at(created_at) if created_at is not None else None,
            "modified_at": _metadata_created_at(modified_at) if modified_at is not None else None,
            "kind": metadata["kind"],
            "kind_label": BACKUP_KIND_LABELS[metadata["kind"]],
            "retention_class": metadata["retention_class"],
            "restore_source": metadata.get("restore_source"),
            "uncompressed_mb": round(total_uncompressed / (1024 * 1024), 2),
            "max_uncompressed_mib": limit_mib,
            "file_count": file_count,
            "dir_count": dir_count,
            "has_db": True,
            "levelname": levelname,
            "top_level_entries": top_level,
        },
        "target_world": {
            "name": get_world_name(world_path),
            "folder": os.path.basename(os.path.normpath(world_path)),
        },
        "effects": [
            "Aktuelle Welt wird vor dem Restore automatisch erneut gesichert.",
            "Dateien der Zielwelt werden durch den Backup-Inhalt ersetzt.",
            "Ungespeicherte UI-Änderungen gehen verloren.",
        ],
    }


@_world_locked
def restore_backup(
    world_path: str,
    backup_file: str,
    *,
    resolved_backup_path: str | None = None,
    pre_restore_check: Callable[[], object] | None = None,
    expected_source_snapshot: str | None = None,
) -> list[str]:
    # Service-level restore first resolves the selected backup, then creates a
    # pre-restore safety backup.  Accepting that pre-resolved path avoids a
    # second filename lookup afterwards, so an external file swap cannot make us
    # restore a different ZIP with the same basename between those two steps.
    backup_zip_path = (
        _validate_backup_path_for_world(world_path, resolved_backup_path) if resolved_backup_path is not None else resolve_backup_path(world_path, backup_file)
    )
    if not os.path.exists(backup_zip_path):
        raise FileNotFoundError("Backup-Datei existiert nicht.")

    # Directory transactions need an actual parent path even when the caller
    # supplied a bare relative world name; fsync("") is not fsync(".").
    world_path = os.path.abspath(os.path.normpath(world_path))

    # The service supplies the state from before its pre-restore backup. Direct
    # callers still detect changes during this function's preparation/extraction.
    source_before = expected_source_snapshot if expected_source_snapshot is not None else source_snapshot(world_path)
    parent_dir = os.path.dirname(os.path.normpath(world_path))
    unpacked = _archive_size(backup_zip_path, world_path)
    _ensure_space(parent_dir or ".", unpacked)
    world_dir_name = os.path.basename(os.path.normpath(world_path))
    transaction_stem = _restore_directory_stem(world_path)
    transaction_id = secrets.token_hex(8)
    temp_restore_dir = tempfile.mkdtemp(prefix=f".{transaction_stem}_restoring_", dir=parent_dir)
    rollback_dir = os.path.join(
        parent_dir,
        f".{transaction_stem}_rollback_{datetime.now().strftime('%Y-%m-%d_%H-%M-%S-%f')}_{transaction_id}",
    )
    transaction_journal = None
    transaction_resolved = False
    cleanup_warnings = []
    restore_committed = False
    operation_error = None

    try:
        # The private snapshot was already verified before the safety backup.
        # Reading every member to EOF during extraction checks its CRC again,
        # including for direct callers without a private snapshot.
        try:
            with zipfile.ZipFile(backup_zip_path, "r") as zipf:
                if not _has_backup_database(zipf):
                    raise _invalid_backup_database()
                safe_extract_zip(zipf, temp_restore_dir)
        except _ZIP_READ_ERRORS as exc:
            raise ValueError("Backup-Datei ist keine gültige ZIP-Datei oder ist beschädigt.") from exc

        _validate_staged_database(temp_restore_dir)

        _preserve_restore_access(world_path, temp_restore_dir)
        if pre_restore_check:
            pre_restore_check()
        # The application lock cannot stop an external writer. A server may have
        # saved and stopped again during extraction, leaving the final gate open
        # while the pre-restore backup no longer contains the latest world state.
        if source_snapshot(world_path) != source_before:
            raise BackupSourceChangedError(
                t("Restore abgelehnt: Die Zielwelt wurde während der Vorbereitung verändert. Bitte Server vollständig stoppen und den Restore erneut starten.")
            )
        # Metadata scans can take time too; preserve a final server-status check
        # after the scan, immediately before starting the directory transaction.
        if pre_restore_check:
            pre_restore_check()
        transaction_journal = _write_restore_transaction(
            parent_dir,
            world_dir_name,
            rollback_dir,
            temp_restore_dir,
            transaction_id,
        )
        try:
            os.replace(world_path, rollback_dir)
            _fsync_directory(parent_dir)
        except Exception:
            # A failing os.replace leaves the original world in place, but the
            # following directory fsync can fail after the rename completed.
            # Only discard the journal when the filesystem still proves that
            # no rollback state was created.
            transaction_resolved = os.path.lexists(world_path) and not os.path.lexists(rollback_dir)
            raise
        try:
            os.replace(temp_restore_dir, world_path)
            _fsync_directory(parent_dir)
            restore_committed = True
            transaction_resolved = True
        except Exception as exc:
            if not os.path.exists(world_path):
                try:
                    os.replace(rollback_dir, world_path)
                    _fsync_directory(parent_dir)
                    transaction_resolved = True
                except OSError as rollback_exc:
                    raise UserFacingRuntimeError(
                        t(
                            "Restore fehlgeschlagen. Die Originalwelt wurde nicht gelöscht, konnte aber nicht automatisch zurückgeschoben werden: {path}",
                            path=rollback_dir,
                        )
                    ) from rollback_exc
            raise exc

        try:
            shutil.rmtree(rollback_dir)
            _fsync_directory(parent_dir)
        except OSError as exc:
            cleanup_warnings.append(
                t("Die vorherige Weltkopie konnte nicht entfernt werden und blieb unter {path} zurück: {error}", path=rollback_dir, error=exc)
            )
            LOGGER.exception("Rollback-Verzeichnis blieb nach erfolgreichem Restore zurück: %s", rollback_dir)
    except Exception as exc:
        if transaction_journal and not transaction_resolved:
            # A rename may already have changed the world. Retain recovery state
            # and report neither a durable commit nor a rollback.
            _set_error_detail(exc, "write_outcome_unknown", True)
        operation_error = exc
        raise
    finally:
        unresolved_transaction = bool(transaction_journal and not transaction_resolved)
        if os.path.exists(temp_restore_dir) and not unresolved_transaction:
            try:
                shutil.rmtree(temp_restore_dir)
            except OSError as exc:
                warning = t(
                    "Der temporäre Restore-Ordner konnte nicht entfernt werden und blieb unter {path} zurück: {error}", path=temp_restore_dir, error=exc
                )
                if restore_committed:
                    cleanup_warnings.append(warning)
                    LOGGER.exception("Temporärer Restore-Ordner blieb nach erfolgreichem Restore zurück: %s", temp_restore_dir)
                else:
                    if operation_error is not None:
                        existing = getattr(operation_error, "cleanup_warning", None)
                        _set_error_detail(operation_error, "cleanup_warning", f"{existing} {warning}" if existing else warning)
                        _set_error_detail(operation_error, "temp_restore_path", temp_restore_dir)
                    LOGGER.exception("Temporärer Restore-Ordner konnte nach fehlgeschlagenem Restore nicht entfernt werden: %s", temp_restore_dir)
        elif os.path.exists(temp_restore_dir) and unresolved_transaction:
            warning = t("Der Staging-Ordner bleibt für die Wiederaufnahme erhalten: {path}", path=temp_restore_dir)
            if operation_error is not None:
                existing = getattr(operation_error, "cleanup_warning", None)
                _set_error_detail(operation_error, "cleanup_warning", f"{existing} {warning}" if existing else warning)
                _set_error_detail(operation_error, "temp_restore_path", temp_restore_dir)
            LOGGER.warning("Restore-Staging bleibt für die Transaktionswiederaufnahme erhalten: %s", temp_restore_dir)

        if transaction_journal and transaction_resolved and os.path.exists(transaction_journal):
            try:
                _remove_restore_transaction(transaction_journal)
            except OSError as exc:
                warning = t(
                    "Der Restore-Transaktionsmarker konnte nicht entfernt werden und wird beim nächsten Start erneut geprüft: {path}: {error}",
                    path=transaction_journal,
                    error=exc,
                )
                if restore_committed:
                    cleanup_warnings.append(warning)
                elif operation_error is not None:
                    existing = getattr(operation_error, "cleanup_warning", None)
                    _set_error_detail(operation_error, "cleanup_warning", f"{existing} {warning}" if existing else warning)
                LOGGER.exception("Restore-Transaktionsmarker konnte nicht entfernt werden: %s", transaction_journal)

    return cleanup_warnings
