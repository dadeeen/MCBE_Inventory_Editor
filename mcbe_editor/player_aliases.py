"""Editor-only aliases for players discovered in a particular world."""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import stat
from collections.abc import Callable
from pathlib import Path
from typing import Any

from .i18n import t
from .path_safety import is_linklike, is_linklike_stat
from .runtime_data import atomic_write_private_text, ensure_private_parent
from .world_locks import lock_key, locked_operation

MAX_ALIASES = 10_000
MAX_ALIAS_BYTES = 2 * 1024 * 1024
_DIGEST = re.compile(r"[0-9a-f]{64}")
_PLAYER_KEY = re.compile(r"[A-Za-z0-9_-]{1,512}")


class PlayerAliasStaleError(ValueError):
    pass


def _alias(value: Any) -> str:
    # Also excludes Unicode line separators, isolated surrogates and bidi controls.
    if not isinstance(value, str) or len(value) > 80 or not value.isprintable():
        raise ValueError(t("Der Spieler-Alias darf höchstens 80 Zeichen und keine Steuerzeichen oder Zeilenumbrüche enthalten."))
    return value.strip()


def _unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError
    return result


def _read_error() -> str:
    return t("Die Spieler-Aliase konnten nicht gelesen werden. Die gespeicherten Daten bleiben unverändert.")


def _read(path: Path) -> dict[str, str]:
    try:
        try:
            info = path.lstat()
        except FileNotFoundError:
            return {}
        if not stat.S_ISREG(info.st_mode) or is_linklike_stat(info):
            raise ValueError
        with path.open("rb") as handle:
            raw = handle.read(MAX_ALIAS_BYTES + 1)
        if len(raw) > MAX_ALIAS_BYTES:
            raise ValueError
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique_object)
        if not isinstance(data, dict) or set(data) != {"version", "aliases"} or type(data["version"]) is not int or data["version"] != 1:
            raise ValueError
        aliases = data["aliases"]
        if not isinstance(aliases, dict) or len(aliases) > MAX_ALIASES:
            raise ValueError
        if any(not _DIGEST.fullmatch(key) or not name or _alias(name) != name for key, name in aliases.items()):
            raise ValueError
        return aliases
    except (OSError, ValueError, RecursionError) as exc:
        raise ValueError(_read_error()) from exc


def _identifier(path: Path, key: str) -> str:
    # No account identifiers or world paths in the alias file.
    return hashlib.sha256(f"{path.stem}:{key}".encode("ascii")).hexdigest()


class PlayerAliases:
    def __init__(self, directory: Path, *, secret_key: Callable[[], str | bytes]):
        self.directory = directory
        self._secret_key = secret_key

    def _path(self, world_path: str) -> Path:
        world = lock_key(world_path)
        if is_linklike(self.directory) or Path(lock_key(str(self.directory))).is_relative_to(world):
            raise ValueError(_read_error())
        digest = hashlib.sha256(world.encode("utf-8", "surrogatepass")).hexdigest()
        return self.directory / f"{digest}.json"

    def _revision(self, identifier: str, alias: str) -> str:
        # Bind the previous alias to a world/player pair actually returned by
        # discovery. Saving a label then needs no access to the world database.
        secret = self._secret_key()
        key = secret.encode("utf-8") if isinstance(secret, str) else secret
        return hmac.digest(key, f"mcbe-player-alias-v1:{identifier}:{alias}".encode(), "sha256").hex()

    def annotate(self, world_path: str, result: dict[str, Any]) -> None:
        """Enrich outgoing rows only. A damaged alias file must not block world reads."""
        try:
            path = self._path(world_path)
            aliases = _read(path)
        except (OSError, ValueError):
            result["alias_warning"] = _read_error()
            aliases = None
        rows = list(result.get("players", ()))
        if "player" in result:
            rows.append(result["player"])
        for row in rows:
            key = row.get("player_key")
            if aliases is None or not isinstance(key, str) or not _PLAYER_KEY.fullmatch(key):
                row.update(alias="", alias_revision="")
                continue
            identifier = _identifier(path, key)
            alias = aliases.get(identifier, "")
            row.update(alias=alias, alias_revision=self._revision(identifier, alias))

    def save(self, world_path: str, *, player_key: str, alias: Any, alias_revision: Any) -> dict[str, str]:
        if not _PLAYER_KEY.fullmatch(player_key):
            raise ValueError(t("Ungültiger Spieler-Key."))
        name = _alias(alias)
        path = self._path(world_path)
        identifier = _identifier(path, player_key)
        # Create the private parent before the lock helper creates its namespace.
        ensure_private_parent(path)
        with locked_operation(f"player-aliases:{path.stem}", root=self.directory):
            aliases = _read(path)
            previous = aliases.get(identifier, "")
            if (
                not isinstance(alias_revision, str)
                or not _DIGEST.fullmatch(alias_revision)
                or not hmac.compare_digest(alias_revision, self._revision(identifier, previous))
            ):
                raise PlayerAliasStaleError(t("Der Spieler-Alias wurde zwischenzeitlich geändert. Bitte die Spielerliste aktualisieren."))
            if name != previous:
                if name:
                    aliases[identifier] = name
                else:
                    del aliases[identifier]
                encoded = json.dumps({"version": 1, "aliases": aliases}, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
                if len(aliases) > MAX_ALIASES or len(encoded.encode()) > MAX_ALIAS_BYTES:
                    raise ValueError(t("Die Aliasliste ist ungültig oder zu groß."))
                atomic_write_private_text(path, encoded)
        return {"player_key": player_key, "alias": name, "alias_revision": self._revision(identifier, name)}
