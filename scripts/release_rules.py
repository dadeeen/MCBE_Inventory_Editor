"""Shared denylist for local/private artifacts that must never ship."""

from __future__ import annotations

from pathlib import PurePath

RELEASE_MANIFEST_NAME = "RELEASE_MANIFEST.json"

BLOCKED_RELEASE_DIR_NAMES = frozenset(
    {
        ".agents",
        ".claude",
        ".codex",
        ".engine-tests",
        ".git",
        ".idea",
        ".lockcheck",
        ".mypy_cache",
        ".operation_locks",
        ".pip-tools-cache",
        ".playwright-cli",
        ".pytest_cache",
        ".ruff_cache",
        ".tmp",
        ".venv",
        ".vscode",
        "__pycache__",
        "behavior_packs",
        "data",
        "db",
        "diagnostics",
        "dist",
        "fixtures",
        "htmlcov",
        "icon_index_contexts",
        "node_modules",
        "player_exports",
        "playwright-report",
        "private",
        "resource_packs",
        "test-results",
        "tests",
        "vendor",
        "venv",
    }
)
BLOCKED_RELEASE_DIR_PREFIXES = (".pytest-",)

WORLD_FILE_NAMES = frozenset(
    {
        "level.dat",
        "level.dat_old",
        "levelname.txt",
        "terrain.bin",
        "icon_sources.json",
        "icon_index_cache.json",
        "world_icon.jpeg",
        "world_icon.png",
        "world_template_icon.jpeg",
        "world_template_icon.png",
        "world_behavior_packs.json",
        "world_resource_packs.json",
        "world_behavior_pack_history.json",
        "world_resource_pack_history.json",
        "valid_known_packs.json",
    }
)
WORLD_FILE_SUFFIXES = frozenset({".ldb", ".sst", ".stamp"})
BLOCKED_RELEASE_SUFFIXES = WORLD_FILE_SUFFIXES | frozenset(
    {".bak", ".jsonl", ".log", ".orig", ".pyc", ".pyo", ".rollback", ".swp", ".tmp", ".transaction.json"}
)
BLOCKED_RELEASE_FILE_PREFIXES = (".coverage",)
BLOCKED_RELEASE_FILE_NAMES = WORLD_FILE_NAMES | frozenset(
    {
        RELEASE_MANIFEST_NAME,
        ".DS_Store",
        "AGENTS.md",
        "AGENTS.override.md",
        "Desktop.ini",
        "bedrock_server",
        "bedrock_server.exe",
        "Sample-World.zip",
        "Thumbs.db",
        "coverage.xml",
        "item_db.py",
        "player_raw_export_index.json",
        "settings.json",
        "backup_settings.json",
        "setup.json",
        "source_version.json",
        "source_version_history.json",
    }
)


_BLOCKED_NAMES = frozenset(name.casefold() for name in BLOCKED_RELEASE_FILE_NAMES)
_BLOCKED_SUFFIXES = tuple(BLOCKED_RELEASE_SUFFIXES)


def is_generated_world_work_dir(part: str) -> bool:
    part = part.casefold()
    return part.endswith("_backups") or part.endswith("_restoring") or "_restoring_" in part or "_rollback_" in part


def is_rotated_log_name(name: str) -> bool:
    normalized = name.casefold()
    return ".log." in normalized or ".jsonl." in normalized


def is_blocked_release_dir_name(part: str) -> bool:
    normalized = part.casefold()
    return normalized in BLOCKED_RELEASE_DIR_NAMES or any(normalized.startswith(prefix) for prefix in BLOCKED_RELEASE_DIR_PREFIXES)


def release_exclusion(path: PurePath) -> str | None:
    """Apply the same privacy rules to source files, ZIP members and staged desktop files."""
    for part in path.parts:
        if is_blocked_release_dir_name(part):
            return "forbidden path part"
        if is_generated_world_work_dir(part):
            return "forbidden generated world work directory"
        normalized = part.casefold()
        if normalized == ".env" or (normalized.startswith(".env.") and normalized != ".env.example"):
            return "forbidden environment file"
    name = path.name.casefold()
    if name in _BLOCKED_NAMES or any(name == prefix or name.startswith(prefix + ".") for prefix in BLOCKED_RELEASE_FILE_PREFIXES):
        return "forbidden local/generated file"
    if name.endswith(_BLOCKED_SUFFIXES) or is_rotated_log_name(name):
        return "forbidden generated or log file"
    if name.endswith("~"):
        return "forbidden editor backup file"
    if name.endswith((".zip", ".mcworld", ".mcpack", ".mcaddon")):
        return "forbidden private/pack fixture artifact"
    return None
