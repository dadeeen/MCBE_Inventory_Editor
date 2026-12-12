"""Shared denylist for local/private artifacts that must never ship."""

from __future__ import annotations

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
        "data",
        "diagnostics",
        "dist",
        "htmlcov",
        "node_modules",
        "player_exports",
        "playwright-report",
        "private",
        "test-results",
        "vendor",
        "venv",
    }
)
BLOCKED_RELEASE_DIR_PREFIXES = (".pytest-",)

BLOCKED_RELEASE_SUFFIXES = frozenset({".bak", ".jsonl", ".log", ".orig", ".pyc", ".pyo", ".rollback", ".swp", ".tmp", ".transaction.json"})
BLOCKED_RELEASE_FILE_PREFIXES = (".coverage",)
BLOCKED_RELEASE_FILE_NAMES = frozenset(
    {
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


def is_generated_world_work_dir(part: str) -> bool:
    part = part.casefold()
    return part.endswith("_backups") or part.endswith("_restoring") or "_restoring_" in part or "_rollback_" in part


def is_rotated_log_name(name: str) -> bool:
    normalized = name.casefold()
    return ".log." in normalized or ".jsonl." in normalized


def is_blocked_release_dir_name(part: str) -> bool:
    normalized = part.casefold()
    return normalized in BLOCKED_RELEASE_DIR_NAMES or any(normalized.startswith(prefix) for prefix in BLOCKED_RELEASE_DIR_PREFIXES)
