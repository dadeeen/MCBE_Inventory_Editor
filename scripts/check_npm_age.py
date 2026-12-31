"""Verify every locked npm tarball and its publication date before npm ci."""

import json
import re
import sys
from datetime import UTC, datetime, timedelta
from http.client import HTTPException, HTTPSConnection
from pathlib import Path
from typing import Any
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
REGISTRY = "registry.npmjs.org"
MINIMUM_AGE = timedelta(days=7)
PACKAGE_NAME = r"(?:@[a-z0-9~-][a-z0-9._~-]*/)?[a-z0-9~-][a-z0-9._~-]*"
PACKAGE_PATH = re.compile(rf"(?:node_modules/{PACKAGE_NAME}/)*node_modules/({PACKAGE_NAME})")
VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?")


def registry_metadata(name: str) -> dict[str, Any]:
    # Never request a URL from the lock or follow a registry redirect.
    connection = HTTPSConnection(REGISTRY, timeout=30)
    try:
        connection.request("GET", "/" + quote(name, safe="@"), headers={"Accept": "application/json"})
        response = connection.getresponse()
        if response.status != 200:
            raise ValueError(f"{name}: registry returned HTTP {response.status}")
        metadata = json.load(response)
        if not isinstance(metadata, dict):
            raise ValueError(f"{name}: expected an npm registry document")
        return metadata
    finally:
        connection.close()


def check_lock(lock: dict[str, Any], now: datetime) -> int:
    packages = lock.get("packages")
    if lock.get("lockfileVersion") != 3 or not isinstance(packages, dict) or not isinstance(packages.get(""), dict) or len(packages) < 2:
        raise ValueError("Expected a non-empty npm v3 lock with a root package")

    locked: dict[str, dict[str, tuple[str, str]]] = {}
    for path, entry in packages.items():
        if path == "":
            continue
        match = PACKAGE_PATH.fullmatch(path)
        if not match or not isinstance(entry, dict) or entry.get("link"):
            raise ValueError(f"Unsupported package entry {path!r}")
        name = entry.get("name", match[1])  # npm aliases carry the registry name explicitly.
        version = entry.get("version")
        if not isinstance(name, str) or not re.fullmatch(PACKAGE_NAME, name) or not isinstance(version, str) or not VERSION.fullmatch(version):
            raise ValueError(f"Invalid name or version for {path!r}")
        tarball = f"https://{REGISTRY}/{name}/-/{name.split('/')[-1]}-{version}.tgz"
        integrity = entry.get("integrity")
        if entry.get("resolved") != tarball or not isinstance(integrity, str) or not re.fullmatch(r"sha512-[A-Za-z0-9+/]{86}==", integrity):
            raise ValueError(f"{name}@{version}: expected a registry tarball with SHA-512 integrity")
        expected = locked.setdefault(name, {}).setdefault(version, (tarball, integrity))
        if expected != (tarball, integrity):
            raise ValueError(f"{name}@{version}: conflicting integrity values")

    for name, versions in locked.items():
        metadata = registry_metadata(name)
        for version, (tarball, integrity) in versions.items():
            try:
                release = metadata["versions"][version]
                dist = release["dist"]
                published = datetime.fromisoformat(metadata["time"][version])
                matches = release["name"] == name and release["version"] == version and dist["integrity"] == integrity and dist["tarball"] == tarball
            except (KeyError, TypeError, ValueError) as exc:
                raise ValueError(f"{name}@{version}: missing or invalid registry metadata") from exc
            if not matches or published.tzinfo is None:
                raise ValueError(f"{name}@{version}: unverified registry entry or publication time")
            if published > now - MINIMUM_AGE:
                raise ValueError(f"{name}@{version}: published {published.isoformat()}, minimum age is seven days")
    return len(packages) - 1


def main() -> int:
    try:
        if (ROOT / "npm-shrinkwrap.json").exists():
            raise ValueError("npm-shrinkwrap.json would override package-lock.json")
        lock = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))
        if not isinstance(lock, dict):
            raise ValueError("Invalid npm lock")
        count = check_lock(lock, datetime.now(UTC))
    except (OSError, HTTPException, ValueError) as exc:
        print(f"npm age check failed: {exc}", file=sys.stderr)
        return 1
    print(f"Verified {count} locked npm packages aged at least seven days.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
