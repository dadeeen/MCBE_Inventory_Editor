"""Explicit file layout for the auditable runtime source bundle."""

from __future__ import annotations

import os
from collections.abc import Iterator
from pathlib import Path, PurePath

RUNTIME_ROOT_FILES = frozenset(
    {
        ".dockerignore",
        "Dockerfile",
        "LICENSE",
        "README.md",
        "README.de.md",
        "SECURITY.md",
        "SECURITY.de.md",
        "docker-compose.example.yml",
        "docker-compose.viewer.example.yml",
        "main.py",
        "pyproject.toml",
        "setup.bat",
        "start.bat",
    }
)

RUNTIME_TREE_DIRS = frozenset({"mcbe_editor", "static", "templates"})

RUNTIME_DOC_PATHS = frozenset(
    {
        "docs/assets/editor-inventory.png",
        "docs/assets/editor-map.png",
        "docs/assets/editor-map-de.png",
        "docs/assets/editor-overview.png",
        "docs/assets/editor-storage.png",
        "docs/assets/editor-terrain.png",
        "docs/assets/editor-terrain-de.png",
        "docs/assets/editor-villagers.png",
    }
)

RUNTIME_REQUIREMENT_PATHS = frozenset(
    {
        "requirements/bootstrap.lock",
        "requirements/bootstrap.txt",
        "requirements/crc32c.lock",
        "requirements/crc32c.txt",
        "requirements/dev.lock",
        "requirements/dev.txt",
        "requirements/docker.lock",
        "requirements/docker.txt",
        "requirements/runtime.lock",
        "requirements/runtime.txt",
    }
)

RUNTIME_SCRIPT_PATHS = frozenset(
    {
        "scripts/__init__.py",
        "scripts/docker/build_image.bat",
        "scripts/docker/build_image.sh",
        "scripts/docker/export_image.bat",
        "scripts/doctor.py",
        "scripts/export_player_raws.py",
        "scripts/fixture_world.py",
        "scripts/hash_password.py",
        "scripts/horse_diagnostic.py",
        "scripts/horse_diagnostic_gui.cmd",
        "scripts/horse_diagnostic_gui.py",
        "scripts/security_check.py",
        "scripts/update_db.py",
        "scripts/update_icons.py",
        "scripts/windows_setup.py",
    }
)

# The bundled Dockerfile builds the scanner from source.
RUNTIME_SCAN_PATHS = frozenset(
    {"native/scan/Cargo.toml", "native/scan/Cargo.lock", "native/scan/src/main.rs", "native/scan/src/actors.rs", "native/scan/src/terrain.rs"}
)

# Archive-only outputs. Never enumerate a checkout's native/scan/bin directory.
WINDOWS_SCAN_FILES = (
    "native/scan/bin/mcbe-scan.exe",
    "native/scan/bin/mcbe-scan.sha256",
    "native/scan/bin/adler2-LICENSE.txt",
    "native/scan/bin/miniz_oxide-LICENSE.txt",
)

RUNTIME_EXACT_PATHS = RUNTIME_ROOT_FILES | RUNTIME_REQUIREMENT_PATHS | RUNTIME_SCRIPT_PATHS | RUNTIME_DOC_PATHS | RUNTIME_SCAN_PATHS

REQUIRED_RUNTIME_FILES = frozenset(
    set(RUNTIME_EXACT_PATHS)
    | {
        "mcbe_editor/__init__.py",
        "mcbe_editor/runtime_versions.py",
        "mcbe_editor/resources/enchantment_max_levels.json",
        "mcbe_editor/resources/item_availability.json",
        "mcbe_editor/resources/item_db.json",
        "mcbe_editor/resources/CRC32C-LICENSE.txt",
        "mcbe_editor/resources/item_db_source.json",
        "mcbe_editor/resources/item_db_source_history.json",
        "static/app.js",
        "static/item-icons.png",
        "templates/index.html",
    }
)


def is_runtime_relative_path(path: PurePath) -> bool:
    """Return whether a relative file path belongs in the runtime bundle."""

    parts = path.parts
    if not parts or any(part in {"", ".", ".."} for part in parts):
        return False
    if len(parts) == 1:
        return parts[0] in RUNTIME_ROOT_FILES
    if parts[0] in RUNTIME_TREE_DIRS:
        return True
    relative = path.as_posix()
    return relative in RUNTIME_EXACT_PATHS


def iter_runtime_files(root: Path) -> Iterator[Path]:
    """Yield only files that can belong to a runtime package.

    Enumerating the explicit top-level allowlist prevents local caches, private
    fixtures, virtual environments, and test artifacts from being traversed at
    all. Hygiene filtering still happens separately so unexpected files inside
    one of the runtime trees remain excluded.
    """

    from mcbe_editor.path_safety import is_linklike

    root = root.expanduser().resolve()
    for relative in sorted(RUNTIME_EXACT_PATHS):
        candidate = root / Path(relative)
        if candidate.is_file() and not any(is_linklike(parent) for parent in (candidate, *candidate.parents) if parent.is_relative_to(root)):
            yield candidate

    for directory in sorted(RUNTIME_TREE_DIRS):
        tree_root = root / directory
        if not tree_root.is_dir() or is_linklike(tree_root):
            continue
        for current, dirs, files in os.walk(tree_root, followlinks=False):
            dirs[:] = sorted(name for name in dirs if not is_linklike(Path(current) / name))
            for name in sorted(files):
                candidate = Path(current) / name
                if candidate.is_file() and not is_linklike(candidate):
                    yield candidate
