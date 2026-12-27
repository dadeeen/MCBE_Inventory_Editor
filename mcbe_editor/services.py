from __future__ import annotations

import contextlib
import hashlib
import logging
import os
import secrets
from collections.abc import Callable
from functools import wraps
from pathlib import Path
from typing import Any, Concatenate

from mcbe_editor import item_data, nbt, read_operation, storage, terrain, world_item_rules
from mcbe_editor.item_availability import item_availability_client_payload
from mcbe_editor.item_data import selectable_item_catalog

from .backup import (
    BACKUP_KIND_MANUAL,
    BACKUP_KIND_PRE_RESTORE,
    RETENTION_RECOVERY,
    create_backup,
    delete_backup,
    get_backups_dir,
    prune_backups,
    remove_backup_after_aborted_write,
    resolve_backup_path,
    snapshot_backup_for_restore,
)
from .backup import list_backups as scan_backups
from .backup import preview_backup as preview_world_backup
from .backup import restore_backup as restore_world_backup
from .backup_consistency import source_snapshot
from .backup_types import BackupCreateResult
from .bedrock_nbt import load_player_nbt, save_player_nbt
from .compatibility import analyze_player_compatibility, analyze_world_structure, assert_serialized_player_roundtrip
from .config import load_config
from .db import LevelDbAdapter, close_db_preserving_active_exception
from .i18n import t
from .inventory import (
    ABILITY_TAG_FIELDS,
    _item_source_matches,
    apply_abilities,
    apply_effects,
    apply_player_stats,
    build_ender_chest_nbt,
    build_inventory_nbt,
    count_hidden_unknown_slots,
    extract_player_stats,
    items_by_slot_for_origin,
    nbt_to_json,
    parse_abilities,
    parse_effects,
    parse_ender_chest,
    protected_player_nbt_flags,
)
from .leveldb_readonly import ReadonlyLevelDbAdapter, WorldChangedWhileReadingError
from .numeric_catalog_policy import numeric_catalog_conflict_messages
from .path_safety import is_linklike
from .player_directory import PlayerDirectory
from .player_state_transfer import (
    PLAYER_STATE_TRANSFER_SCHEMA_VERSION,
    build_player_state_transfer_plan,
    prepare_player_state_transfer,
    transfer_policy_id,
    validate_player_state_transfer,
)
from .players import (
    classify_player_record,
    classify_player_record_and_tag,
    create_player_export,
    decode_player_key,
    encode_player_key,
    evaluate_player_import_preview,
    player_location,
    player_preview_from_bytes,
    player_short_ids,
    read_player_export,
    snapshot_player_export_for_import,
)
from .root_equipment import (
    apply_root_equipment_writes,
    filter_read_only_root_equipment_payload,
    filter_root_equipment_presence_flags,
    merge_root_equipment_fallbacks,
    merge_root_equipment_protected_slots,
    reject_root_equipment_fallback_slot_writes,
    root_equipment_original_items_by_slot,
    split_root_equipment_writes,
)
from .runtime_data import atomic_write_private_text
from .service_errors import (
    PlayerImportPreviewStaleError,
    PlayerImportRecordRollbackError,
    PlayerImportRolledBackError,
    PlayerStateTransferPreviewStaleError,
    PlayerStateTransferRollbackError,
    PlayerStateTransferRolledBackError,
    WriteOutcomeUnknownError,
    denied_write_actor,
    denied_write_permission_hint,
    log_error_detail,
    step_failure_text,
)
from .villager_directory import VillagerDirectory
from .world import LOCAL_PLAYER_KEY, detect_capabilities, ensure_valid_world_path, get_world_name, read_world_metadata_file, world_fingerprint
from .world_locks import get_world_lock, lock_key, locked_world, world_lock_if_free
from .write_results import (
    ExtraBatchBuilder,
    ExtraBatchValidator,
    ImportResult,
    RestoreResult,
    SavedItemState,
    SaveResult,
    WriteCheck,
    import_completed,
    restore_completed,
    save_completed,
    save_no_op,
    save_post_write_failure,
)
from .write_transaction import WritePlan, WriteState

LOGGER = logging.getLogger(__name__)


def _read_map_stamp(path: Path) -> bytes | None:
    try:
        data = read_world_metadata_file(path, 32)
    except FileNotFoundError:
        return None
    except ValueError:
        if not path.is_file():
            raise
        return None
    return data if len(data) == 32 else None


def _catalog_operation[**P, R](func: Callable[Concatenate[BedrockEditorService, P], R]) -> Callable[Concatenate[BedrockEditorService, P], R]:
    @wraps(func)
    def wrapper(self: BedrockEditorService, *args: P.args, **kwargs: P.kwargs) -> R:
        with item_data.use_item_catalog(self.item_catalog):
            return func(self, *args, **kwargs)

    return wrapper


class BedrockEditorService:
    def __init__(
        self,
        items_db,
        enchantments_db,
        db_factory=LevelDbAdapter,
        readonly_db_factory=ReadonlyLevelDbAdapter,
        *,
        item_catalog=None,
        player_directory: PlayerDirectory | None = None,
        terrain_cache_path: Path | None = None,
    ):
        """Without ``item_catalog``, operations read the current module data; that suits tests and standalone scripts."""

        self.item_catalog = item_catalog
        self.items_db = items_db
        self.enchantments_db = enchantments_db
        self.db_factory = db_factory
        self.readonly_db_factory = readonly_db_factory
        self._player_directory = player_directory if player_directory is not None else PlayerDirectory()
        self._villager_directory = VillagerDirectory(discovery=self._player_directory.discovery)
        self._terrain_cache_path = terrain_cache_path
        self._map_generations: dict[str, bytes] = {}

    @staticmethod
    def _lock_key(world_path: str) -> str:
        return lock_key(world_path)

    @staticmethod
    def _get_world_lock(world_path: str):
        return get_world_lock(world_path)

    def _locked_world(self, world_path: str):
        if read_operation.is_observed():
            return read_operation.cancellable_world_lock(world_path)
        return locked_world(world_path)

    def _open_db(self, world_path):
        db_path = ensure_valid_world_path(world_path)
        scope = self._cache_scope(world_path)
        db = self.db_factory(db_path)
        if type(db) is LevelDbAdapter:
            db.scope_cache(scope)
        return db

    def _open_db_readonly(self, world_path):
        """Open the world database without mutating it.

        The pure-Python readonly reader never touches LOCK/MANIFEST/WAL, so
        browsing worlds leaves them byte-identical.  Tests can inject a
        readonly_db_factory, but real read paths never fall back to the
        mutating LevelDB engine.
        """

        db_path = ensure_valid_world_path(world_path)
        scope = self._cache_scope(world_path)
        try:
            db = self.readonly_db_factory(db_path)
            if type(db) is ReadonlyLevelDbAdapter:
                db.scope_cache(scope)
            return db
        except (WorldChangedWhileReadingError, read_operation.ReadStoppedError):
            # Not a broken world: a running server changed it meanwhile.
            raise
        except Exception as exc:
            LOGGER.warning("Readonly-Reader konnte %s nicht öffnen.", db_path, exc_info=True)
            raise RuntimeError("Readonly-LevelDB konnte nicht geöffnet werden. Die Welt wurde nicht mit dem mutierenden LevelDB-Adapter geöffnet.") from exc

    def _read_player(self, db, player_key):
        try:
            return db.get(player_key)
        except KeyError as exc:
            raise ValueError("Der ausgewählte Spieler wurde in dieser Welt nicht gefunden.") from exc

    @staticmethod
    def _player_revision(player_bytes: bytes) -> str:
        # Content revision for optimistic concurrency.  It lets several browser
        # clients share the same Docker webservice without silent last-writer-wins
        # overwrites.  The hash is stable and does not expose the NBT content.
        return hashlib.sha256(player_bytes).hexdigest()

    @staticmethod
    def _normalize_revision(value) -> str | None:
        if value is None:
            return None
        if not isinstance(value, str):
            raise ValueError("Feld 'base_revision' muss ein Textwert sein.")
        value = value.strip().lower()
        if not value:
            return None
        if len(value) != 64 or any(ch not in "0123456789abcdef" for ch in value):
            raise ValueError("Ungültige Player-Revision. Bitte Spieler neu laden.")
        return value

    def _assert_player_revision_current(self, player_bytes: bytes, base_revision: str | None):
        expected = self._normalize_revision(base_revision)
        if not expected:
            raise ValueError("Speichern abgelehnt: Der geladene Spielerstand fehlt. Bitte Spieler neu laden.")
        current = self._player_revision(player_bytes)
        if current != expected:
            raise ValueError(
                "Speichern abgelehnt: Dieser Spieler wurde seit dem Laden geändert "
                "oder ein Backup wurde wiederhergestellt. Bitte Spieler neu laden und Änderungen erneut prüfen."
            )

    def _assert_import_target_revision_current(self, player_bytes: bytes, base_revision: str | None) -> None:
        expected = self._normalize_revision(base_revision)
        if expected and self._player_revision(player_bytes) == expected:
            return
        raise PlayerImportPreviewStaleError(
            t("Spieler-Import abgelehnt: Der geladene Zielspielerstand fehlt oder ist veraltet. Lade den Zielspieler neu und prüfe den Import erneut."),
            target_revision_stale=True,
        )

    def _scan_players(self, db) -> list[dict]:
        """Get identity, editability and map coordinates for this database state."""

        return self._player_directory.list_players(db, details=False)

    def _map_players(self, db: Any) -> list[dict[str, Any]]:
        return [
            {field: player[field] for field in ("player_key", "label", "position", "dimension")}
            for player in self._scan_players(db)
            if player.get("position") is not None and player.get("dimension") is not None
        ]

    def _get_player_info(self, db, player_key, *, raw_bytes=None):
        return self._get_player_info_and_tag(db, player_key, raw_bytes=raw_bytes)[0]

    def _get_player_info_and_tag(self, db, player_key, *, raw_bytes=None, use_directory=False):
        """Classify the selected record; also return the NBT parsed for it, if any."""

        # Revalidate the selected record itself. Familiar player keys do not
        # require whole-world discovery just to validate a save/export/import.
        if raw_bytes is None:
            raw_bytes = self._read_player(db, player_key)
        player, named_tag = classify_player_record_and_tag(player_key, raw_bytes)
        if player is not None:
            return player, named_tag
        # Preserve bounded discovery membership for unfamiliar keys; accepting
        # arbitrary candidate-shaped records directly would broaden selection.
        # Only read views opt in to accelerated discovery. A cached match
        # must never authorize a save, import or mount creation.
        players = self._player_directory.list_players(db, details=False, use_cache=use_directory)
        encoded_key = encode_player_key(player_key)
        if any(entry["player_key"] == encoded_key for entry in players):
            player, named_tag = classify_player_record_and_tag(player_key, raw_bytes, allow_unknown_key=True)
            if player is not None:
                return player, named_tag
        raise ValueError("Der ausgewählte Datensatz wurde nicht als Spieler erkannt.")

    @staticmethod
    def _capabilities_for_players(world_path, players):
        capabilities = detect_capabilities(world_path)
        editable_players = [player for player in players if player.get("editable")]
        capabilities.update(
            {
                "supports_local_player": any(player.get("kind") == "local" for player in players),
                "supports_multiple_players": len(players) > 1,
                "write_mode": "selected_player" if editable_players else "read_only",
                "player_count": len(players),
                "editable_player_count": len(editable_players),
            }
        )
        return capabilities

    def _annotate_item_origins(self, items_by_slot, encoded_player_key, container_name):
        for item in items_by_slot.values():
            item["source_player_key"] = encoded_player_key
            item["source_container"] = container_name
        return items_by_slot

    def _saved_item_state(self, player_tag, encoded_player_key, world_path) -> SavedItemState:
        inventory_data, _original_items = nbt_to_json(player_tag)
        self._annotate_item_origins(inventory_data, encoded_player_key, "inventory")
        merge_root_equipment_fallbacks(inventory_data, player_tag, encoded_player_key=encoded_player_key, world_path=world_path)
        ender_chest_data = parse_ender_chest(player_tag)
        self._annotate_item_origins(ender_chest_data, encoded_player_key, "ender_chest")

        def digest_map(items_by_slot):
            return {str(slot): item["source_item_digest"] for slot, item in items_by_slot.items() if isinstance(item.get("source_item_digest"), str)}

        return {
            "saved_player": {
                **player_location(player_tag),
                "has_inventory": isinstance(player_tag.get("Inventory"), nbt.ListTag),
                "has_ender_chest": isinstance(player_tag.get("EnderChestInventory"), nbt.ListTag),
            },
            "item_source_digests": {"inventory": digest_map(inventory_data), "ender_chest": digest_map(ender_chest_data)},
            # Origins inside lists refer to the serialized record, not the old
            # browser draft. Return canonical items for subsequent saves/edits.
            "saved_items": {"inventory": inventory_data, "ender_chest": ender_chest_data},
        }

    def _collect_external_source_items(self, db, target_world_path, target_player_key, *item_lists):
        """Resolve explicit same-world item origins used for player-crossing paste.

        The browser only sends editable JSON fields.  When a slot was copied from
        another player in the same world, source_player_key/source_container lets
        us copy that original item CompoundTag and mutate only the controlled
        fields, preserving add-on/future NBT data. Cross-world origins are
        rejected before any same-player source maps are added; unresolved or
        stale same-world origins fail closed in the inventory write policy.
        """

        target_encoded = encode_player_key(target_player_key)
        target_world_realpath = os.path.normcase(os.path.realpath(os.path.abspath(os.path.normpath(target_world_path))))
        requested = set()
        for item_list in item_lists:
            if not isinstance(item_list, list):
                continue
            for item in item_list:
                if not isinstance(item, dict):
                    continue
                source_key = str(item.get("source_player_key") or "").strip()
                source_container = str(item.get("source_container") or "").strip()
                source_world_path = str(item.get("source_world_path") or "").strip()
                if source_world_path:
                    source_world_realpath = os.path.normcase(os.path.realpath(os.path.abspath(os.path.normpath(source_world_path))))
                    if source_world_realpath != target_world_realpath:
                        raise ValueError(
                            t("Speichern abgelehnt: Item-Herkunft verweist auf eine andere Welt. Bitte das Item in der aktuellen Welt erneut kopieren.")
                        )
                if not source_key:
                    continue
                if source_container not in {"inventory", "ender_chest"}:
                    continue
                if source_key == target_encoded:
                    # Same-player origins are resolved from the already-loaded
                    # target player tag in save_player, including cross-container
                    # moves between Inventory and EnderChestInventory.
                    continue
                requested.add((source_key, source_container))

        source_item_maps = {}
        parsed_tags = {}
        for source_key, source_container in requested:
            try:
                raw_source_key = decode_player_key(source_key)
            except ValueError:
                continue
            if raw_source_key == target_player_key:
                continue
            if source_key not in parsed_tags:
                try:
                    source_bytes = self._read_player(db, raw_source_key)
                    parsed_tags[source_key] = load_player_nbt(source_bytes).tag
                except Exception:
                    continue
            tag = parsed_tags[source_key]
            source_items = self._source_items_for_container(tag, source_container)
            if source_items is None:
                continue
            source_item_maps[(source_key, source_container)] = source_items
        return source_item_maps

    @staticmethod
    def _source_items_for_container(player_tag, source_container):
        tag_name = "EnderChestInventory" if source_container == "ender_chest" else "Inventory"
        source_list_tag = player_tag.get(tag_name)
        if source_container != "inventory" and not isinstance(source_list_tag, nbt.ListTag):
            return None
        source_items = items_by_slot_for_origin(source_list_tag)
        if source_container == "inventory":
            # Ausrüstung aus editierbaren Root-Listen wird in der UI unter
            # den Slots 100-103/-106 geführt; für Player-übergreifendes
            # Einfügen muss das Original-NBT dort auflösbar sein.
            source_items = {**root_equipment_original_items_by_slot(player_tag), **source_items}
        return source_items

    def _assert_external_item_sources_current(self, db, source_checks) -> None:
        if not source_checks:
            return

        parsed_tags = {}
        source_maps = {}
        stale_message = t(
            "Speichern abgelehnt: Eine verwendete Item-Herkunft wurde während der Backup-Erstellung geändert. "
            "Bitte Spieler neu laden und das Item erneut kopieren oder verschieben."
        )
        for source_key, source_container, source_slot, expected_name, expected_digest in sorted(source_checks):
            try:
                if source_key not in parsed_tags:
                    raw_source_key = decode_player_key(source_key)
                    parsed_tags[source_key] = load_player_nbt(self._read_player(db, raw_source_key)).tag
                map_key = (source_key, source_container)
                if map_key not in source_maps:
                    source_maps[map_key] = self._source_items_for_container(parsed_tags[source_key], source_container)
                source_items = source_maps[map_key]
                source_item = source_items.get(source_slot) if source_items is not None else None
            except Exception as exc:
                raise ValueError(stale_message) from exc
            if not _item_source_matches(source_item, expected_name, expected_digest):
                raise ValueError(stale_message)

    def _items_by_slot_from_tag(self, player_tag, tag_name):
        source_list_tag = player_tag.get(tag_name)
        if not isinstance(source_list_tag, nbt.ListTag):
            return {}
        return items_by_slot_for_origin(source_list_tag)

    @_catalog_operation
    def list_players(self, world_path):
        db = None
        with self._locked_world(world_path):
            try:
                db = self._open_db_readonly(world_path)
                players = self._player_directory.list_players(db)
                read_operation.checkpoint("analyzing")
                short_ids = player_short_ids(players)
                for player in players:
                    player["short_id"] = short_ids.get(player["player_key"], "")
                capabilities = self._capabilities_for_players(world_path, players)
                compatibility = analyze_world_structure(world_path)
                return {
                    "success": True,
                    "world_name": get_world_name(world_path),
                    "players": players,
                    "capabilities": capabilities,
                    "compatibility": compatibility,
                }
            finally:
                close_db_preserving_active_exception(db, context="Spielerliste laden")

    def _cache_scope(self, world_path: str) -> bytes:
        # Player discovery is shared with both maps. Keep the same scope on
        # normal reads and on the cache receipts of the editor's own writes.
        generation = self._map_generation(world_path)
        try:
            info = os.stat(os.path.join(world_path, "level.dat"))
            metadata = (info.st_size, info.st_mtime_ns, info.st_dev, info.st_ino)
        except FileNotFoundError:
            return generation
        return ascii(metadata).encode("ascii") + generation

    def _map_generation(self, world_path: str, *, refresh: bool = False) -> bytes:
        # A manual rescan must also invalidate immutable tables overwritten in
        # place with the original size and timestamps. Share the generation
        # across processes under the world lock, without touching the world.
        key = hashlib.sha256(os.fsencode(lock_key(world_path))).hexdigest()
        if not refresh and self._terrain_cache_path is None:
            return self._map_generations.get(key, b"")
        if self._terrain_cache_path is not None:
            path = self._terrain_cache_path.with_name(f"map-{key}.stamp")
            try:
                if not is_linklike(path.parent) and not is_linklike(path):
                    # After a local rescan the old stamp on disk is stale.
                    if not refresh and key not in self._map_generations:
                        data = _read_map_stamp(path)
                        if data is not None:
                            return data
                    # Never reuse a pre-refresh snapshot after losing its stamp.
                    stamp = secrets.token_hex(16)
                    atomic_write_private_text(path, stamp)
                    self._map_generations.pop(key, None)
                    return stamp.encode("ascii")
            except (OSError, ValueError):
                pass
        # Keep a stable local generation until the cache is writable again.
        if refresh or key not in self._map_generations:
            self._map_generations[key] = secrets.token_bytes(16)
        return self._map_generations[key]

    @staticmethod
    def _map_revision(db: Any) -> str:
        if type(db) is not ReadonlyLevelDbAdapter:
            return ""
        return hashlib.sha256(ascii(db.content_token()).encode("ascii")).hexdigest()

    def _map_snapshot(
        self, world_path: str, read: Callable[[Any], dict[str, Any]], expected: str | None = None, *, expected_map: str | None = None, refresh: bool = False
    ) -> dict[str, Any]:
        ensure_valid_world_path(world_path)
        with self._locked_world(world_path):
            revision = world_fingerprint(world_path)
            if expected is not None and revision != expected:
                raise WorldChangedWhileReadingError(world_path)
            read_operation.checkpoint("opening")
            if refresh:
                self._map_generation(world_path, refresh=True)
            db = self._open_db_readonly(world_path)
            try:
                map_revision = self._map_revision(db)
                if expected_map is not None and expected_map != map_revision:
                    raise terrain.MapRevisionChangedError(world_path)
                result = read(db)
            finally:
                close_db_preserving_active_exception(db, context="Kartendaten lesen")
            if world_fingerprint(world_path) != revision:
                raise WorldChangedWhileReadingError(world_path)
            read_operation.checkpoint("finishing")
        return {**result, "world_revision": revision, "map_revision": map_revision}

    def map_terrain(self, world_path: str, revision: str, area: dict[str, Any]) -> dict[str, Any]:
        return self._map_snapshot(
            world_path,
            lambda db: terrain.render(db, area, cache_path=self._terrain_cache_path, revision=revision),
            revision,
            expected_map=area.get("map_revision"),
        )

    @_catalog_operation
    def storage_item(self, world_path: str, revision: str, map_revision: str, data: dict[str, Any]) -> dict[str, Any]:
        return self._map_snapshot(world_path, lambda db: storage.item_detail(db, data), revision, expected_map=map_revision)

    @_catalog_operation
    def scan_storage(self, world_path: str, *, map_only: bool = False, refresh: bool = False) -> dict[str, Any]:
        """Keep distance filters and container locations on the same saved world state."""
        if map_only:
            return self._map_snapshot(world_path, storage.scan_storage)

        def read(db: Any) -> dict[str, Any]:
            result = storage.scan_storage(db)
            result["map_players"] = self._map_players(db) if result["containers"] else []
            names = {entry["name"] for row in result["containers"] for stack in row["items"] for entry in (stack, *stack.get("contents", ()))}
            result.update(item_data.scan_item_catalog(world_path, names))
            result["enchantment_names"] = {key: pair[:2] for key, pair in item_data.catalog_values()["ENCHANTMENTS"].items()}
            return result

        return self._map_snapshot(world_path, read, refresh=refresh)

    def load_world(self, world_path):
        return self.load_player(world_path, encode_player_key(LOCAL_PLAYER_KEY))

    @_catalog_operation
    def load_player(self, world_path, encoded_player_key):
        catalog = item_data.catalog_values()
        db = None
        with self._locked_world(world_path):
            try:
                ensure_valid_world_path(world_path)
                # Taken before reading, so a change during loading still
                # differs from it later.
                try:
                    fingerprint = world_fingerprint(world_path)
                except OSError:
                    fingerprint = ""
                db = self._open_db_readonly(world_path)
                player_key = decode_player_key(encoded_player_key)
                player_bytes = self._read_player(db, player_key)
                player_info, player_named_tag = self._get_player_info_and_tag(db, player_key, raw_bytes=player_bytes, use_directory=True)
                if not player_info["editable"]:
                    raise ValueError(f"Dieser Spieler ist read-only: {player_info['reason']}")
                # The API still returns complete world-wide capabilities. Keep
                # their discovery separate from validation of the chosen record.
                players = self._scan_players(db)
                read_operation.checkpoint("player")
                player_info["short_id"] = player_short_ids(players).get(player_info["player_key"], "")
                if player_named_tag is None:
                    player_named_tag = load_player_nbt(player_bytes)
                player_tag = player_named_tag.tag
                inventory_data, _ = nbt_to_json(player_tag)
                ender_chest_data = parse_ender_chest(player_tag)
                # Analyzed before the views below gain origins and root
                # equipment fallbacks, as from a fresh parse of the record.
                player_compatibility = analyze_player_compatibility(
                    player_tag,
                    read_from_serialized=True,
                    inventory=inventory_data,
                    ender_chest=ender_chest_data,
                )
                encoded_player_key = encode_player_key(player_key)
                self._annotate_item_origins(inventory_data, encoded_player_key, "inventory")
                root_equipment_slots = merge_root_equipment_fallbacks(
                    inventory_data,
                    player_tag,
                    encoded_player_key=encoded_player_key,
                    world_path=world_path,
                )
                protected_flags = filter_root_equipment_presence_flags(player_tag, protected_player_nbt_flags(player_tag))
                has_ender_chest = "EnderChestInventory" in player_tag and not protected_flags["ender_chest_opaque"]
                self._annotate_item_origins(ender_chest_data, encoded_player_key, "ender_chest")
                hidden_unknown_slots = merge_root_equipment_protected_slots(
                    count_hidden_unknown_slots(player_tag),
                    root_equipment_slots,
                )
                features = world_item_rules.read_world_features(world_path)
                addable_items = features.addable_items(catalog["ADDABLE_ITEM_IDS"])
                selectable_items_db = selectable_item_catalog(
                    self.items_db,
                    addable_item_ids=addable_items,
                    block_only_item_ids=catalog["BLOCK_ONLY_ITEM_IDS"],
                    compat_item_aliases=catalog["COMPAT_ITEM_ALIASES"],
                )

                return {
                    "success": True,
                    "world_name": get_world_name(world_path),
                    "player": player_info,
                    "player_revision": self._player_revision(player_bytes),
                    "world_fingerprint": fingerprint,
                    "inventory": inventory_data,
                    "ender_chest": ender_chest_data,
                    "has_ender_chest": has_ender_chest,
                    "stats": extract_player_stats(player_tag),
                    "effects": parse_effects(player_tag),
                    "abilities": parse_abilities(player_tag),
                    "hidden_unknown_slots": hidden_unknown_slots,
                    "protected_nbt": protected_flags,
                    "compatibility": {
                        "world": analyze_world_structure(world_path),
                        "player": player_compatibility,
                    },
                    "capabilities": self._capabilities_for_players(world_path, players),
                    "items_db": selectable_items_db,
                    "compat_item_aliases": catalog["COMPAT_ITEM_ALIASES"],
                    "addable_items": sorted(addable_items),
                    "deep_freeze": features.deep_freeze,
                    "offhand_parity": features.offhand_parity,
                    "block_only_items": sorted(catalog["BLOCK_ONLY_ITEM_IDS"]),
                    "block_items": sorted(catalog["BLOCK_ITEM_IDS"]),
                    "item_availability": item_availability_client_payload(),
                    "ench_db": {k: {"name_de": v[0], "name_en": v[1], "max_lvl": v[2]} for k, v in self.enchantments_db.items()},
                    "enchantment_compatibility": catalog["ENCHANTMENT_COMPATIBILITY"],
                    "item_components": catalog["ITEM_COMPONENTS"],
                    "effects_db": catalog["EFFECTS"],
                    "catalog_warnings": numeric_catalog_conflict_messages(catalog.get("ITEM_DB_CONFLICTS", {})),
                    "stack_limits": {**catalog["STACK_LIMITS"], "__default__": catalog["DEFAULT_MAX_STACK"]},
                    "max_damage": {**catalog["DURABILITY"], "__default__": catalog["MAX_DATA_VALUE"]},
                }
            finally:
                close_db_preserving_active_exception(db, context="Spieler laden")

    @_catalog_operation
    def stored_player_revision(self, world_path, encoded_player_key) -> str | None:
        """Revision of the player's stored record, "" if it is gone.

        None while this or another process loads or saves the world: the
        periodic check then tries again instead of waiting.
        """

        with world_lock_if_free(world_path) as free:
            if not free:
                return None
            db = None
            try:
                db = self._open_db_readonly(world_path)
                try:
                    return self._player_revision(db.get(decode_player_key(encoded_player_key)))
                except KeyError:
                    return ""
            finally:
                close_db_preserving_active_exception(db, context="Spielerstand prüfen")

    def save_world(self, world_path, inventory_list, stats, base_revision=None):
        return self.save_player(world_path, encode_player_key(LOCAL_PLAYER_KEY), inventory_list, stats, base_revision=base_revision)

    @_catalog_operation
    def save_player(
        self,
        world_path,
        encoded_player_key,
        inventory_list,
        stats,
        ender_chest_list=None,
        effects_list=None,
        abilities_dict=None,
        base_revision=None,
        allow_create_inventory=False,
        allow_create_ender_chest=False,
        allow_create_effects=False,
        allow_create_abilities=False,
        root_equipment_editable=False,
        pre_write_check: WriteCheck | None = None,
        extra_batch_builder: ExtraBatchBuilder | None = None,
        extra_batch_validator: ExtraBatchValidator | None = None,
        extra_batch_reopen_validator: ExtraBatchValidator | None = None,
        write_precondition: WriteCheck | None = None,
    ) -> SaveResult:
        with self._locked_world(world_path), world_item_rules.for_save(world_path) as item_rules:
            ensure_valid_world_path(world_path)
            backup_file = None
            db = None
            write_state = WriteState()
            try:
                # Phase 1 (read-only): read, validate and serialize entirely in
                # memory. Keep no-ops and rejected edits independent of writer
                # initialization/locks, and back up before opening any writer.
                db = self._open_db_readonly(world_path)
                player_key = decode_player_key(encoded_player_key)
                player_bytes = self._read_player(db, player_key)
                player_info, player_named_tag = self._get_player_info_and_tag(db, player_key, raw_bytes=player_bytes)
                if not player_info["editable"]:
                    raise ValueError(f"Dieser Spieler ist read-only: {player_info['reason']}")
                self._assert_player_revision_current(player_bytes, base_revision)
                if player_named_tag is None:
                    player_named_tag = load_player_nbt(player_bytes)
                player_tag = player_named_tag.tag
                original_storage = world_item_rules.inventory_lists(player_tag)
                original_inventory_data, _ = nbt_to_json(player_tag)
                inventory_list = filter_read_only_root_equipment_payload(inventory_list)
                ender_chest_list = filter_read_only_root_equipment_payload(ender_chest_list)
                inventory_list, root_equipment_items = split_root_equipment_writes(player_tag, inventory_list, original_inventory_data.keys())
                reject_root_equipment_fallback_slot_writes(player_tag, inventory_list, original_inventory_data.keys())

                source_item_maps = self._collect_external_source_items(db, world_path, player_key, inventory_list, ender_chest_list, root_equipment_items)
                used_external_source_checks = set()
                target_encoded_key = encode_player_key(player_key)
                root_equipment_originals = root_equipment_original_items_by_slot(player_tag)
                inventory_originals = self._items_by_slot_from_tag(player_tag, "Inventory")
                source_item_maps[(target_encoded_key, "inventory")] = {**root_equipment_originals, **inventory_originals}
                source_item_maps[(target_encoded_key, "ender_chest")] = self._items_by_slot_from_tag(player_tag, "EnderChestInventory")

                if inventory_list is not None:
                    has_inventory_tag = "Inventory" in player_tag
                    if has_inventory_tag and not isinstance(player_tag.get("Inventory"), nbt.ListTag):
                        raise ValueError("Speichern abgelehnt: Inventory-Tag hat einen unbekannten NBT-Typ und wird nicht ersetzt.")
                    if has_inventory_tag:
                        player_tag["Inventory"] = build_inventory_nbt(
                            player_tag,
                            inventory_list,
                            self.enchantments_db,
                            source_item_maps=source_item_maps,
                            target_player_key=target_encoded_key,
                            extra_original_items=root_equipment_originals,
                            used_external_source_checks=used_external_source_checks,
                        )
                    elif inventory_list:
                        if not allow_create_inventory:
                            raise ValueError(
                                "Speichern abgelehnt: Dieser Spieler hat keinen Inventory-Tag. "
                                "Ein neues Inventar würde den Player-NBT-Aufbau ändern und muss ausdrücklich bestätigt werden."
                            )
                        player_tag["Inventory"] = build_inventory_nbt(
                            player_tag,
                            inventory_list,
                            self.enchantments_db,
                            source_item_maps=source_item_maps,
                            target_player_key=target_encoded_key,
                            extra_original_items=root_equipment_originals,
                            used_external_source_checks=used_external_source_checks,
                        )
                    # else: Inventory fehlt und die UI sendet eine leere Liste.
                    # Bewusst nichts schreiben, damit ein normaler Save keine
                    # neue leere Inventory-Liste erzeugt. Auch allow_create_inventory
                    # legt ohne echte Items keine leere Liste an.
                    apply_root_equipment_writes(
                        player_tag,
                        root_equipment_items,
                        self.enchantments_db,
                        source_item_maps=source_item_maps,
                        target_player_key=target_encoded_key,
                        extra_original_items=inventory_originals,
                        original_inventory_slots=original_inventory_data.keys(),
                        # Ein Payload ohne Ausrüstungs-Items bedeutet nur dann
                        # "Slots leeren", wenn der Client die editierbaren
                        # Root-Listen kennt. Stale Clients löschen so nichts.
                        allow_clears=bool(root_equipment_editable),
                        world_rules=item_rules,
                        used_external_source_checks=used_external_source_checks,
                    )
                if ender_chest_list is not None:
                    has_ec = "EnderChestInventory" in player_tag
                    if has_ec and not isinstance(player_tag.get("EnderChestInventory"), nbt.ListTag):
                        raise ValueError("Speichern abgelehnt: EnderChestInventory hat einen unbekannten NBT-Typ und wird nicht ersetzt.")
                    if has_ec:
                        player_tag["EnderChestInventory"] = build_ender_chest_nbt(
                            player_tag,
                            ender_chest_list,
                            self.enchantments_db,
                            source_item_maps=source_item_maps,
                            target_player_key=target_encoded_key,
                            used_external_source_checks=used_external_source_checks,
                        )
                    elif ender_chest_list:
                        if not allow_create_ender_chest:
                            raise ValueError(
                                "Speichern abgelehnt: Dieser Spieler hat keinen EnderChestInventory-Tag. "
                                "Eine neue Enderchest-Liste würde den Player-NBT-Aufbau ändern und muss ausdrücklich bestätigt werden."
                            )
                        player_tag["EnderChestInventory"] = build_ender_chest_nbt(
                            player_tag,
                            ender_chest_list,
                            self.enchantments_db,
                            source_item_maps=source_item_maps,
                            target_player_key=target_encoded_key,
                            used_external_source_checks=used_external_source_checks,
                        )
                    # else: EnderChestInventory fehlt und die UI sendet eine leere Liste.
                    # Bewusst nichts schreiben, damit ein normaler Save keine
                    # neue leere Enderchest-Liste erzeugt.
                if effects_list is not None:
                    has_effects_tag = "ActiveEffects" in player_tag
                    if has_effects_tag and not isinstance(player_tag.get("ActiveEffects"), nbt.ListTag):
                        raise ValueError("Speichern abgelehnt: ActiveEffects hat einen unbekannten NBT-Typ und wird nicht ersetzt.")
                    if not has_effects_tag and effects_list and not allow_create_effects:
                        raise ValueError(
                            "Speichern abgelehnt: Dieser Spieler hat keinen ActiveEffects-Tag. "
                            "Eine neue Effektliste würde den Player-NBT-Aufbau ändern und muss ausdrücklich bestätigt werden."
                        )
                if isinstance(abilities_dict, dict) and any(field in abilities_dict for field in ABILITY_TAG_FIELDS):
                    has_abilities_tag = "abilities" in player_tag
                    if has_abilities_tag and not isinstance(player_tag.get("abilities"), nbt.CompoundTag):
                        raise ValueError("Speichern abgelehnt: abilities hat einen unbekannten NBT-Typ und wird nicht ersetzt.")
                    if not has_abilities_tag and abilities_dict and not allow_create_abilities:
                        raise ValueError(
                            "Speichern abgelehnt: Dieser Spieler hat keinen abilities-Tag. "
                            "Ein neuer Fähigkeiten-Compound würde den Player-NBT-Aufbau ändern und muss ausdrücklich bestätigt werden."
                        )

                apply_effects(player_tag, effects_list)
                apply_abilities(player_tag, abilities_dict)
                apply_player_stats(player_tag, stats)

                serialized_bytes = save_player_nbt(player_named_tag)
                saved_item_state = self._saved_item_state(assert_serialized_player_roundtrip(serialized_bytes).tag, encoded_player_key, world_path)
                player_changed = serialized_bytes != player_bytes
                if player_changed and (inventory_list is not None or ender_chest_list is not None):
                    world_item_rules.check_stack_increases(original_storage, player_tag, item_rules)
                    write_precondition = item_rules.write_precondition(write_precondition)
                if not player_changed and extra_batch_builder is None:
                    return save_no_op(saved_item_state, self._player_revision(player_bytes))

                # Phase 2 (write): from here on the world is modified.  The
                # read-only handle is released first so the mutating adapter can
                # take LOCK, and the backup is created before anything opens the
                # world for writing.
                if db:
                    try:
                        close_db_preserving_active_exception(db, context="Spieler-Speichern: Readonly-Phase vor Backup-Erstellung")
                    finally:
                        db = None

                try:
                    if pre_write_check:
                        pre_write_check()
                    backup_file = create_backup(world_path, prune_after=False)
                except PermissionError as exc:
                    raise ValueError(
                        t(
                            "Speichern abgelehnt: {actor} verweigert Zugriff beim Erstellen des Backups. Backup-Ordner: {backup_dir}. {hint}",
                            actor=denied_write_actor(),
                            backup_dir=get_backups_dir(world_path),
                            hint=denied_write_permission_hint(),
                        )
                    ) from exc
                try:
                    # Check immediately before opening the mutating adapter so a
                    # server that became unsafe during backup creation cannot
                    # trigger LOCK/MANIFEST/CURRENT changes. The check below
                    # stays the last gate before the write batch.
                    if pre_write_check:
                        pre_write_check()
                    db = self._open_db(world_path)
                    # The readonly reader is a best-effort snapshot and can see a
                    # torn state while another process writes.  Re-reading through
                    # the locked writer and comparing against phase 1 makes any such
                    # drift -- and any external change during backup creation --
                    # fail closed instead of overwriting it.
                    current_player_bytes = self._read_player(db, player_key)
                    if current_player_bytes != player_bytes:
                        raise ValueError("Speichern abgelehnt: Der Spieler wurde während der Backup-Erstellung extern geändert. Bitte neu laden.")
                    if player_changed:
                        self._assert_external_item_sources_current(db, used_external_source_checks)
                    if pre_write_check:
                        pre_write_check()
                    extra_batch = extra_batch_builder(db, player_key) if extra_batch_builder else {}
                    extra_writes = dict(extra_batch.get("writes") or {})
                    if player_changed:
                        extra_writes[player_key] = serialized_bytes
                    if pre_write_check:
                        pre_write_check()
                    if extra_batch_builder:
                        if not extra_writes:
                            raise ValueError("Speichern abgelehnt: Der gemeinsame Schreibplan ist leer.")
                        write_state.execute(db, WritePlan(extra_writes, precondition=write_precondition))
                    else:
                        write_state.execute(db, WritePlan.single(player_key, serialized_bytes, precondition=write_precondition))
                except PermissionError as exc:
                    raise ValueError(
                        t(
                            "Speichern abgelehnt: {actor} verweigert Zugriff beim Schreiben der Welt-Datenbank. "
                            "Weltordner: {world_path}. Minecraft/Bedrock muss komplett geschlossen sein. {hint}",
                            actor=denied_write_actor(),
                            world_path=world_path,
                            hint=denied_write_permission_hint(),
                        )
                    ) from exc

                # Ab hier ist der Batch committed. Fehler beim Validator-Wrapper,
                # beim Schließen der DB, beim Bereinigen der Backups oder beim
                # Aufbau der Antwort dürfen den Schreibstatus nicht mehr in einen
                # scheinbar wiederholbaren Fehler verwandeln; die gemeinsame
                # Post-Write-Grenze meldet jede Ausnahme strukturiert.
                try:
                    post_write_errors: list[str] = []
                    if extra_batch_builder is None:
                        self._player_directory.accept_committed_write(db)
                    if extra_batch_builder and extra_batch_validator:
                        try:
                            extra_batch_validator(db, extra_batch)
                        except Exception as exc:
                            post_write_errors.append(
                                step_failure_text("Nachvalidierung nach dem Schreiben fehlgeschlagen", exc, context="player.save post_write")
                            )
                    try:
                        db.close()
                    except Exception as exc:
                        post_write_errors.append(
                            step_failure_text("Datenbank konnte nach dem Schreiben nicht sauber geschlossen werden", exc, context="player.save post_write")
                        )
                    finally:
                        db = None
                    if extra_batch_reopen_validator:
                        verify_db = None
                        try:
                            verify_db = self._open_db_readonly(world_path)
                            extra_batch_reopen_validator(verify_db, extra_batch)
                        except Exception as exc:
                            post_write_errors.append(
                                step_failure_text("Nachprüfung der gespeicherten Welt fehlgeschlagen", exc, context="workspace.save reopen")
                            )
                        finally:
                            close_db_preserving_active_exception(verify_db, context="Workspace-Nachprüfung")
                    try:
                        prune_backups(world_path, keep_paths=[backup_file])
                    except Exception as exc:
                        post_write_errors.append(
                            step_failure_text("Alte Backups konnten nach dem Schreiben nicht bereinigt werden", exc, context="player.save post_write")
                        )

                    return save_completed(
                        saved_item_state,
                        self._player_revision(serialized_bytes),
                        os.path.basename(backup_file),
                        extra_batch.get("result") if extra_batch_builder else None,
                        post_write_errors,
                    )
                except Exception as exc:
                    # Unerwarteter Fehler nach dem Commit (z. B. beim Aufbau der
                    # Antwort). Der Batch ist geschrieben: strukturiert als
                    # Post-Write-Fehler melden, niemals als wiederholbaren 500.
                    log_error_detail("player.save post_write", exc)
                    with contextlib.suppress(Exception):
                        if db is not None:
                            db.close()
                    db = None
                    return save_post_write_failure(saved_item_state, os.path.basename(backup_file) if backup_file else None)
            except Exception as exc:
                if backup_file and not write_state.attempted:
                    remove_backup_after_aborted_write(backup_file, exc, operation="player.save")
                if write_state.outcome_unknown:
                    # Once the batch reached the log, a raised put does not prove
                    # a rollback: the WAL may be durable before in-memory
                    # bookkeeping fails. Earlier failures keep their own message.
                    raise WriteOutcomeUnknownError(exc, backup_file=backup_file) from exc
                raise
            finally:
                close_db_preserving_active_exception(db, context="Spieler-Speichern vor dem Commit")

    @_catalog_operation
    def compatibility_report(self, world_path, encoded_player_key=None):
        db = None
        with self._locked_world(world_path):
            try:
                ensure_valid_world_path(world_path)
                report = {"success": True, "world_name": get_world_name(world_path), "world": analyze_world_structure(world_path)}
                if encoded_player_key:
                    db = self._open_db_readonly(world_path)
                    player_key = decode_player_key(encoded_player_key)
                    player_bytes = self._read_player(db, player_key)
                    player_tag = load_player_nbt(player_bytes).tag
                    report["player"] = analyze_player_compatibility(player_tag, read_from_serialized=True)
                return report
            finally:
                close_db_preserving_active_exception(db, context="Kompatibilitätsbericht laden")

    @staticmethod
    def _state_transfer_player_summary(player_info: dict) -> dict:
        return {
            "player_key": player_info.get("player_key"),
            "label": player_info.get("label"),
            "kind": player_info.get("kind"),
            "editable": bool(player_info.get("editable")),
            "reason": player_info.get("reason"),
        }

    def _load_state_transfer_players(self, db, encoded_source_player_key, encoded_target_player_key):
        if not encoded_source_player_key or not encoded_target_player_key:
            raise ValueError(t("Zustandsübertragung abgelehnt: Quelle und Ziel müssen gewählt werden."))
        if encoded_source_player_key == encoded_target_player_key:
            raise ValueError(t("Zustandsübertragung abgelehnt: Quelle und Ziel müssen unterschiedliche Spieler sein."))

        source_key = decode_player_key(encoded_source_player_key)
        target_key = decode_player_key(encoded_target_player_key)
        # Only known local/remote keys can participate. Validate the very
        # records used for the preview token and transfer without discovery.
        source_raw = self._read_player(db, source_key)
        target_raw = self._read_player(db, target_key)
        source_info = classify_player_record(source_key, source_raw)
        target_info = classify_player_record(target_key, target_raw)
        if source_info is None or target_info is None:
            raise ValueError("Der ausgewählte Datensatz wurde nicht als Spieler erkannt.")
        if not source_info.get("editable"):
            raise ValueError(t("Quellspieler ist nicht sicher übertragbar: {reason}", reason=t(source_info.get("reason") or "Unbekannter Grund")))
        if not target_info.get("editable"):
            raise ValueError(t("Zielspieler ist read-only: {reason}", reason=t(target_info.get("reason") or "Unbekannter Grund")))
        if {source_info.get("kind"), target_info.get("kind")} != {"local", "remote"}:
            raise ValueError(t("Zustandsübertragung abgelehnt: Erlaubt ist nur zwischen vorhandenem lokalem Spieler und vorhandenem Multiplayer-Spieler."))

        return source_key, target_key, source_info, target_info, source_raw, target_raw

    def _state_transfer_token(self, world_path, source_info, target_info, source_raw, target_raw):
        return {
            "version": PLAYER_STATE_TRANSFER_SCHEMA_VERSION,
            "policy_id": transfer_policy_id(),
            "world_id": hashlib.sha256(self._lock_key(world_path).encode("utf-8")).hexdigest(),
            "source_player_key": source_info["player_key"],
            "target_player_key": target_info["player_key"],
            "source_revision": self._player_revision(source_raw),
            "target_revision": self._player_revision(target_raw),
        }

    def _assert_state_transfer_token_current(
        self,
        token,
        world_path,
        source_info,
        target_info,
        source_raw,
        target_raw,
    ):
        if not isinstance(token, dict):
            raise PlayerStateTransferPreviewStaleError(t("Spielermigration abgelehnt: Die Vorschau fehlt oder ist veraltet. Bitte Migration erneut prüfen."))
        expected = self._state_transfer_token(world_path, source_info, target_info, source_raw, target_raw)
        if any(token.get(key) != value for key, value in expected.items()):
            raise PlayerStateTransferPreviewStaleError(
                t("Spielermigration abgelehnt: Welt, Quelle oder Ziel haben sich seit der Vorschau geändert. Bitte Migration erneut prüfen.")
            )

    @_catalog_operation
    def preview_player_state_transfer(self, world_path, encoded_source_player_key, encoded_target_player_key):
        db = None
        with self._locked_world(world_path):
            try:
                ensure_valid_world_path(world_path)
                db = self._open_db_readonly(world_path)
                _source_key, _target_key, source_info, target_info, source_raw, target_raw = self._load_state_transfer_players(
                    db,
                    encoded_source_player_key,
                    encoded_target_player_key,
                )
                source_tag = load_player_nbt(source_raw).tag
                target_tag = load_player_nbt(target_raw).tag
                plan = build_player_state_transfer_plan(source_tag, target_tag)
                token = self._state_transfer_token(world_path, source_info, target_info, source_raw, target_raw)
                direction = "local_to_multiplayer" if source_info.get("kind") == "local" else "multiplayer_to_local"
                return {
                    "success": True,
                    "mode": "safe_state_transfer",
                    "direction": direction,
                    "source_player": self._state_transfer_player_summary(source_info),
                    "target_player": self._state_transfer_player_summary(target_info),
                    "transfer_token": token,
                    "plan": plan,
                    "safety": {
                        "writes_selected_world": True,
                        "source_record_preserved": True,
                        "target_key_preserved": True,
                        "target_identity_fields_preserved": True,
                        "unknown_target_root_fields_preserved": True,
                        "unknown_target_ability_attribute_fields_preserved": True,
                        "recipe_unlocks_merged_without_removing_target_recipes": True,
                        "reviewed_vanilla_attributes_transferred": True,
                        "last_death_state_transferred_atomically": True,
                        "unknown_source_root_fields_skipped": True,
                        "unknown_source_ability_attribute_fields_skipped": True,
                        "external_entity_ownership_transferred": False,
                        "backup_before_write": True,
                        "post_write_validation": True,
                        "target_record_rollback_on_failure": True,
                    },
                }
            finally:
                close_db_preserving_active_exception(db, context="Spielermigration prüfen")

    def _restore_player_record(self, db, target_key, target_before_raw, written_raw):
        """Recheck and restore using the same locked write session."""
        current = self._read_optional_player(db, target_key)
        if current == target_before_raw:
            return False
        if current != written_raw:
            raise ValueError(t("Automatischer Rollback würde neuere Zieldaten überschreiben."))
        if target_before_raw is None:
            db.put_batch({target_key: None})
        else:
            db.put(target_key, target_before_raw)
        return True

    def _rollback_player_state_transfer(self, world_path, target_key, target_before_raw, transferred_raw):
        failures = []
        db = None
        current_target = None
        try:
            db = self._open_db_readonly(world_path)
            current_target = self._read_player(db, target_key)
        except Exception as exc:
            failures.append((t("Aktueller Zielzustand konnte vor dem Rollback nicht gelesen werden"), exc))
        finally:
            if db:
                try:
                    db.close()
                except Exception as exc:
                    failures.append((t("Readonly-Datenbank konnte vor dem Rollback nicht geschlossen werden"), exc))
                finally:
                    db = None

        if failures:
            return failures, False
        rollback_required = current_target != target_before_raw
        if rollback_required:
            if current_target != transferred_raw:
                return (
                    [
                        (
                            t("Zielzustand wurde nach dem Migrationsschreibversuch extern verändert"),
                            ValueError(t("Automatischer Rollback würde neuere Zieldaten überschreiben.")),
                        )
                    ],
                    False,
                )
            rollback_required = False
            try:
                db = self._open_db(world_path)
                rollback_required = self._restore_player_record(db, target_key, target_before_raw, transferred_raw)
            except Exception as exc:
                failures.append((t("Vorheriger Zielzustand konnte nicht zurückgeschrieben werden"), exc))
            finally:
                if db:
                    try:
                        db.close()
                    except Exception as exc:
                        failures.append((t("Datenbank konnte nach dem Rollback nicht geschlossen werden"), exc))
                    finally:
                        db = None

        try:
            db = self._open_db_readonly(world_path)
            if self._read_player(db, target_key) != target_before_raw:
                failures.append(
                    (t("Zurückgeschriebener Zielzustand stimmt nicht mit dem Zustand vor der Migration überein"), ValueError(t("Bytevergleich fehlgeschlagen")))
                )
        except Exception as exc:
            failures.append((t("Rollback konnte nicht nachvalidiert werden"), exc))
        finally:
            if db:
                try:
                    db.close()
                except Exception as exc:
                    failures.append((t("Readonly-Datenbank konnte nach dem Rollback nicht geschlossen werden"), exc))
                finally:
                    db = None
        return failures, rollback_required

    @_catalog_operation
    def transfer_player_state(
        self,
        world_path,
        encoded_source_player_key,
        encoded_target_player_key,
        *,
        confirm_transfer=False,
        transfer_token=None,
        write_gate_check: WriteCheck | None = None,
    ):
        if not confirm_transfer:
            raise ValueError(t("Spielermigration blockiert: Die Übertragung muss ausdrücklich bestätigt werden."))

        backup_file = None
        db = None
        source_key = None
        target_key = None
        source_raw = None
        target_raw = None
        merged_raw = None
        write_state = WriteState()
        with self._locked_world(world_path):
            ensure_valid_world_path(world_path)
            try:
                db = self._open_db_readonly(world_path)
                source_key, target_key, source_info, target_info, source_raw, target_raw = self._load_state_transfer_players(
                    db,
                    encoded_source_player_key,
                    encoded_target_player_key,
                )
                self._assert_state_transfer_token_current(
                    transfer_token,
                    world_path,
                    source_info,
                    target_info,
                    source_raw,
                    target_raw,
                )
                # The merge validates its output against the two reviewed records.
                # Keep this in the read-only phase, including for no-op transfers.
                merged_raw, applied_plan, validation = prepare_player_state_transfer(source_raw, target_raw)
                if applied_plan["policy_id"] != transfer_token["policy_id"]:
                    raise PlayerStateTransferPreviewStaleError(t("Spielermigration abgelehnt: Die Feldrichtlinie hat sich seit der Vorschau geändert."))
                transfer_result = {
                    "success": True,
                    "world_path": world_path,
                    "source_player": self._state_transfer_player_summary(source_info),
                    "target_player": self._state_transfer_player_summary(target_info),
                    "direction": "local_to_multiplayer" if source_info.get("kind") == "local" else "multiplayer_to_local",
                    "plan": applied_plan,
                    "source_deleted": False,
                }
                if merged_raw == target_raw:
                    return {
                        **transfer_result,
                        "no_op": True,
                        "write_committed": False,
                        "world_changed": False,
                        "backup_file": None,
                        "validation": validation,
                    }
                assert_serialized_player_roundtrip(merged_raw)
            finally:
                if db:
                    try:
                        close_db_preserving_active_exception(db, context="Spielermigration vorbereiten")
                    finally:
                        db = None

            try:
                if write_gate_check is not None:
                    write_gate_check()
                backup_file = create_backup(world_path, prune_after=False)
                if write_gate_check is not None:
                    write_gate_check()

                db = self._open_db(world_path)
                current_source = self._read_player(db, source_key)
                current_target = self._read_player(db, target_key)
                if current_source != source_raw or current_target != target_raw:
                    raise PlayerStateTransferPreviewStaleError(
                        t("Spielermigration abgelehnt: Quelle oder Ziel wurden während der Backup-Erstellung geändert. Bitte Migration erneut prüfen.")
                    )
                if applied_plan["policy_id"] != transfer_policy_id():
                    raise PlayerStateTransferPreviewStaleError(t("Spielermigration abgelehnt: Die Feldrichtlinie hat sich seit der Vorschau geändert."))
                if write_gate_check is not None:
                    write_gate_check()
                write_state.execute(db, WritePlan.single(target_key, merged_raw))
                try:
                    close_db_preserving_active_exception(db, context="Spielermigration schreiben")
                finally:
                    db = None

                db = self._open_db_readonly(world_path)
                source_after = self._read_player(db, source_key)
                target_after = self._read_player(db, target_key)
                validation = validate_player_state_transfer(
                    source_raw,
                    target_raw,
                    target_after,
                    source_after_raw=source_after,
                    expected_plan=applied_plan,
                )
                resulting_info = classify_player_record(target_key, target_after)
                if not resulting_info or not resulting_info.get("editable") or resulting_info.get("kind") != target_info.get("kind"):
                    raise ValueError(t("Nachvalidierung fehlgeschlagen: Die Zielidentität ist nicht mehr sicher erkennbar."))
                try:
                    close_db_preserving_active_exception(db, context="Spielermigration nachvalidieren")
                finally:
                    db = None
            except Exception as exc:
                close_failures = []
                if db:
                    try:
                        db.close()
                    except Exception as close_exc:
                        close_failures.append((t("Datenbank konnte vor dem Migrations-Rollback nicht geschlossen werden"), close_exc))
                    finally:
                        db = None
                if write_state.attempted:
                    rollback_failures, rollback_performed = self._rollback_player_state_transfer(
                        world_path,
                        target_key,
                        target_raw,
                        merged_raw,
                    )
                    rollback_failures = close_failures + rollback_failures
                    if rollback_failures:
                        raise PlayerStateTransferRollbackError(
                            exc,
                            backup_file=backup_file,
                            rollback_failures=rollback_failures,
                        ) from exc
                    if rollback_performed:
                        raise PlayerStateTransferRolledBackError(exc, backup_file=backup_file) from exc
                remove_backup_after_aborted_write(backup_file, exc, operation="player.state_transfer")
                raise

            cleanup_warning = None
            try:
                prune_backups(world_path, keep_paths=[backup_file])
            except Exception as exc:
                cleanup_warning = t("Migration war erfolgreich, alte Backups konnten aber nicht bereinigt werden: {error}", error=exc)
                LOGGER.exception("Backup-Retention nach erfolgreicher Spielermigration fehlgeschlagen.")

            result = {
                **transfer_result,
                "no_op": False,
                "write_committed": write_state.committed,
                "backup_file": os.path.basename(backup_file),
                "validation": validation,
                "world_changed": True,
            }
            if cleanup_warning:
                result["cleanup_warning"] = cleanup_warning
            return result

    @_catalog_operation
    def export_player(self, world_path, encoded_player_key):
        db = None
        with self._locked_world(world_path):
            try:
                db = self._open_db_readonly(world_path)
                player_key = decode_player_key(encoded_player_key)
                raw_bytes = self._read_player(db, player_key)
                player_info, _ = self._get_player_info_and_tag(db, player_key, raw_bytes=raw_bytes, use_directory=True)
                if not player_info["exportable"]:
                    raise ValueError(f"Dieser Spieler kann nicht exportiert werden: {player_info['reason']}")
            finally:
                close_db_preserving_active_exception(db, context="Spieler exportieren")

        export_path = create_player_export(world_path, player_info, raw_bytes)
        return {
            "success": True,
            "export_path": export_path,
            "player": player_info,
        }

    @staticmethod
    def _read_optional_player(db, player_key):
        try:
            return db.get(player_key)
        except KeyError:
            return None

    def _rollback_player_import(self, world_path, target_key, target_before_raw, imported_raw):
        failures = []
        db = None
        current_target = None
        try:
            db = self._open_db_readonly(world_path)
            current_target = self._read_optional_player(db, target_key)
        except Exception as exc:
            failures.append((t("Aktueller Zielzustand konnte vor dem Import-Rollback nicht gelesen werden"), exc))
        finally:
            if db:
                try:
                    db.close()
                except Exception as exc:
                    failures.append((t("Readonly-Datenbank konnte vor dem Import-Rollback nicht geschlossen werden"), exc))
                finally:
                    db = None

        if failures:
            return failures, False
        rollback_required = current_target != target_before_raw
        if rollback_required:
            if current_target != imported_raw:
                return (
                    [
                        (
                            t("Zielzustand wurde nach dem Importschreibversuch extern verändert"),
                            ValueError(t("Automatischer Rollback würde neuere Zieldaten überschreiben.")),
                        )
                    ],
                    False,
                )
            rollback_required = False
            try:
                db = self._open_db(world_path)
                rollback_required = self._restore_player_record(db, target_key, target_before_raw, imported_raw)
            except Exception as exc:
                action = (
                    t("Neu angelegter Spieler-Key konnte nicht entfernt werden")
                    if target_before_raw is None
                    else t("Vorheriger Zielzustand konnte nicht zurückgeschrieben werden")
                )
                failures.append((action, exc))
            finally:
                if db:
                    try:
                        db.close()
                    except Exception as exc:
                        failures.append((t("Datenbank konnte nach dem Import-Rollback nicht geschlossen werden"), exc))
                    finally:
                        db = None

        try:
            db = self._open_db_readonly(world_path)
            if self._read_optional_player(db, target_key) != target_before_raw:
                failures.append(
                    (t("Zielzustand stimmt nach dem Import-Rollback nicht mit dem Ausgangszustand überein"), ValueError(t("Bytevergleich fehlgeschlagen")))
                )
        except Exception as exc:
            failures.append((t("Import-Rollback konnte nicht nachvalidiert werden"), exc))
        finally:
            if db:
                try:
                    db.close()
                except Exception as exc:
                    failures.append((t("Readonly-Datenbank konnte nach dem Import-Rollback nicht geschlossen werden"), exc))
                finally:
                    db = None
        return failures, rollback_required

    @_catalog_operation
    def preview_player_export(self, export_zip, target_world_path):
        ensure_valid_world_path(target_world_path)
        snapshot_path, import_token = snapshot_player_export_for_import(export_zip, target_world_path)
        cleanup_warning = None
        operation_error = None
        try:
            manifest, _preview, raw_bytes = read_player_export(snapshot_path)
        except Exception as exc:
            operation_error = exc
            raise
        finally:
            try:
                os.remove(snapshot_path)
            except OSError as exc:
                warning = t("Temporärer Import-Snapshot konnte nicht entfernt werden: {path} ({error})", path=snapshot_path, error=exc)
                if operation_error is not None:
                    existing = getattr(operation_error, "cleanup_warning", None)
                    operation_error.cleanup_warning = f"{existing} {warning}" if existing else warning
                    operation_error.source_snapshot_path = snapshot_path
                else:
                    cleanup_warning = warning
                LOGGER.exception("Temporärer Spieler-Import-Snapshot konnte nach der Vorschau nicht entfernt werden: %s", snapshot_path)
        preview = player_preview_from_bytes(raw_bytes)
        import_decision = evaluate_player_import_preview(preview)
        export_player_meta = manifest.get("player") if isinstance(manifest.get("player"), dict) else {}
        exported_encoded_key = str(export_player_meta.get("player_key") or "").strip()
        player_label = str(export_player_meta.get("label") or export_player_meta.get("raw_key_preview") or "Unbekannter Spieler")
        result = {
            "success": True,
            "export_path": export_zip,
            "import_token": import_token,
            "format": manifest.get("format"),
            "version": manifest.get("version"),
            "created_at": manifest.get("created_at"),
            "source_world_name": manifest.get("source_world_name"),
            "player": {
                "player_key": exported_encoded_key,
                "label": player_label,
                "kind": export_player_meta.get("kind"),
                "editable_at_export": bool(export_player_meta.get("editable")),
                "exportable_at_export": bool(export_player_meta.get("exportable")),
                "reason": export_player_meta.get("reason"),
            },
            "preview": {
                "inventory_count": preview.get("inventory_count", 0),
                "has_inventory": bool(preview.get("has_inventory")),
                "has_inventory_tag": bool(preview.get("has_inventory_tag")),
                "has_ender_chest": bool(preview.get("has_ender_chest")),
                "has_ender_chest_tag": bool(preview.get("has_ender_chest_tag")),
                "has_player_hints": bool(preview.get("has_player_hints")),
                "inventory_will_be_created": bool(preview.get("inventory_will_be_created")),
                "inventory_opaque": import_decision["inventory_opaque"],
                "ender_chest_opaque": import_decision["ender_chest_opaque"],
                "root_tag_type": preview.get("root_tag_type"),
                "stats": preview.get("stats", {}),
            },
            "importable": import_decision["importable"],
            "import_scope": "complete_player_nbt",
            "message": import_decision["message"],
        }
        if cleanup_warning:
            result["cleanup_warning"] = cleanup_warning
        return result

    @_catalog_operation
    def import_player(
        self,
        export_zip,
        target_world_path,
        encoded_target_player_key,
        confirm_overwrite=False,
        import_as_exported_player=False,
        import_token=None,
        base_revision=None,
        write_gate_check: WriteCheck | None = None,
    ) -> ImportResult:
        if not confirm_overwrite:
            raise ValueError("Import blockiert: Überschreiben muss ausdrücklich bestätigt werden.")
        if not isinstance(import_token, dict):
            raise PlayerImportPreviewStaleError("Spieler-Import abgelehnt: Die Import-Vorschau fehlt oder ist veraltet. Bitte Vorschau neu laden.")

        ensure_valid_world_path(target_world_path)
        source_snapshot, _actual_token = snapshot_player_export_for_import(
            export_zip,
            target_world_path,
            expected_token=import_token,
        )
        result = None
        operation_error = None
        try:
            manifest, _preview, raw_bytes = read_player_export(source_snapshot)
            preview = player_preview_from_bytes(raw_bytes)
            import_decision = evaluate_player_import_preview(preview)
            if not import_decision["importable"]:
                raise ValueError(f"Spieler-Import abgelehnt: {import_decision['message'].removeprefix('Nicht importierbar: ').strip()}")

            export_player_meta = manifest.get("player") if isinstance(manifest.get("player"), dict) else {}
            exported_encoded_key = str(export_player_meta.get("player_key") or "").strip()
            exported_player_key = decode_player_key(exported_encoded_key) if exported_encoded_key else None

            if import_as_exported_player:
                if exported_player_key is None:
                    raise ValueError("Import als neuer Spieler nicht möglich: Der Export enthält keinen Spieler-Key.")
                exported_info = classify_player_record(exported_player_key, raw_bytes)
                if not exported_info or not exported_info.get("editable"):
                    raise ValueError("Import als neuer Spieler abgelehnt: Export-Key und NBT-Daten ergeben keinen bearbeitbaren Spieler.")
                target_player_key = exported_player_key
                target_info = {**exported_info, "will_create": True}
            else:
                if not encoded_target_player_key:
                    raise ValueError("Kein Zielspieler gewählt. Wähle einen vorhandenen Spieler oder aktiviere Import als exportierter Spieler.")
                target_player_key = decode_player_key(encoded_target_player_key)
                target_info = None

            backup_file = None
            db = None
            target_before_raw = None
            write_state = WriteState()
            with self._locked_world(target_world_path):
                ensure_valid_world_path(target_world_path)
                try:
                    db = self._open_db_readonly(target_world_path)
                    if import_as_exported_player:
                        existing = self._read_optional_player(db, target_player_key)
                        if existing is not None:
                            existing_info = classify_player_record(target_player_key, existing)
                            label = existing_info["label"] if existing_info else encode_player_key(target_player_key)
                            raise ValueError(
                                t(
                                    "Dieser Spieler-Key existiert in der Zielwelt bereits "
                                    "({label}). Wähle den vorhandenen Spieler und importiere gezielt darauf, "
                                    "statt ihn als neuen Datensatz anzulegen.",
                                    label=label,
                                )
                            )
                        target_before_raw = None
                    else:
                        target_before_raw = self._read_player(db, target_player_key)
                        target_info = self._get_player_info(db, target_player_key, raw_bytes=target_before_raw)
                        if not target_info["editable"]:
                            raise ValueError(f"Zielspieler ist read-only: {target_info['reason']}")
                        self._assert_import_target_revision_current(target_before_raw, base_revision)
                        # Fallback-discovered players are valid existing targets,
                        # but the replacement must still be recognizable under
                        # that same key. Reject an incompatible shape before any
                        # backup or mutating connection, not after the commit.
                        replacement_info = classify_player_record(target_player_key, raw_bytes, allow_unknown_key=True)
                        if not replacement_info or not replacement_info.get("editable"):
                            raise ValueError(t("Spieler-Import abgelehnt: Der Export ist unter dem Ziel-Key nicht sicher als Spieler erkennbar."))
                finally:
                    if db:
                        try:
                            close_db_preserving_active_exception(db, context="Import-Zielspieler prüfen")
                        finally:
                            db = None

                try:
                    if write_gate_check is not None:
                        write_gate_check()
                    backup_file = create_backup(target_world_path, prune_after=False)
                    if write_gate_check is not None:
                        write_gate_check()

                    db = self._open_db(target_world_path)
                    current_target = self._read_optional_player(db, target_player_key)
                    if current_target != target_before_raw:
                        raise PlayerImportPreviewStaleError(
                            t(
                                "Spieler-Import abgelehnt: Der Zielspieler wurde während der Backup-Erstellung geändert. "
                                "Lade den Zielspieler neu und prüfe den Import erneut."
                            ),
                            target_revision_stale=True,
                        )
                    assert_serialized_player_roundtrip(raw_bytes)
                    if write_gate_check is not None:
                        write_gate_check()
                    write_state.execute(db, WritePlan.single(target_player_key, raw_bytes))
                    try:
                        close_db_preserving_active_exception(db, context="Spieler-Import nach dem Schreiben")
                    finally:
                        db = None

                    db = self._open_db_readonly(target_world_path)
                    imported_after = self._read_optional_player(db, target_player_key)
                    if imported_after != raw_bytes:
                        raise ValueError(
                            t("Nachvalidierung fehlgeschlagen: Importierter Player-Datensatz stimmt nicht bytegenau mit der Import-Datei überein.")
                        )
                    resulting_info = classify_player_record(target_player_key, imported_after, allow_unknown_key=not import_as_exported_player)
                    if not resulting_info or not resulting_info.get("editable"):
                        raise ValueError(t("Nachvalidierung fehlgeschlagen: Der importierte Player-Datensatz ist unter dem Ziel-Key nicht sicher bearbeitbar."))
                    try:
                        close_db_preserving_active_exception(db, context="Spieler-Import nachvalidieren")
                    finally:
                        db = None
                    cleanup_warning = None
                    try:
                        prune_backups(target_world_path, keep_paths=[backup_file])
                    except Exception as exc:
                        cleanup_warning = t("Import war erfolgreich, alte Backups konnten aber nicht bereinigt werden: {error}", error=exc)
                        LOGGER.exception("Backup-Retention nach erfolgreichem Spieler-Import fehlgeschlagen.")

                    result = import_completed(target_world_path, os.path.basename(backup_file), resulting_info, preview, bool(import_as_exported_player))
                    if cleanup_warning:
                        result["cleanup_warning"] = cleanup_warning
                except Exception as exc:
                    close_failures = []
                    if db:
                        try:
                            db.close()
                        except Exception as close_exc:
                            close_failures.append((t("Datenbank konnte vor dem Import-Rollback nicht geschlossen werden"), close_exc))
                        finally:
                            db = None
                    rollback_failures = []
                    rollback_performed = False
                    if write_state.attempted:
                        rollback_failures, rollback_performed = self._rollback_player_import(
                            target_world_path,
                            target_player_key,
                            target_before_raw,
                            raw_bytes,
                        )
                        rollback_failures = close_failures + rollback_failures
                        if rollback_failures:
                            raise PlayerImportRecordRollbackError(
                                exc,
                                backup_file=backup_file,
                                rollback_failures=rollback_failures,
                            ) from exc

                    if write_state.attempted and rollback_performed:
                        raise PlayerImportRolledBackError(exc, backup_file=backup_file) from exc
                    remove_backup_after_aborted_write(backup_file, exc, operation="player.import")
                    raise
                finally:
                    close_db_preserving_active_exception(db, context="Spieler-Import abschließen")
            return result
        except Exception as exc:
            operation_error = exc
            raise
        finally:
            try:
                os.remove(source_snapshot)
            except OSError as exc:
                warning = t("Temporärer Import-Snapshot konnte nicht entfernt werden: {path} ({error})", path=source_snapshot, error=exc)
                if result and result.get("success"):
                    existing = result.get("cleanup_warning")
                    result["cleanup_warning"] = f"{existing} {warning}" if existing else warning
                    LOGGER.exception("Temporärer Spieler-Import-Snapshot blieb nach erfolgreichem Import zurück.")
                else:
                    if operation_error is not None:
                        existing = getattr(operation_error, "cleanup_warning", None)
                        operation_error.cleanup_warning = f"{existing} {warning}" if existing else warning
                        operation_error.source_snapshot_path = source_snapshot
                    LOGGER.exception("Temporärer Spieler-Import-Snapshot konnte nach fehlgeschlagenem Import nicht entfernt werden.")

    def list_backups(self, world_path):
        with self._locked_world(world_path):
            ensure_valid_world_path(world_path)
            config = load_config()
            return {
                "success": True,
                "backup_dir": get_backups_dir(world_path),
                "max_backups_per_world": config.max_backups_per_world,
                "max_pre_restore_backups_per_world": config.max_pre_restore_backups_per_world,
                "backups": scan_backups(world_path),
            }

    def preview_backup_restore(self, world_path, backup_file):
        with self._locked_world(world_path):
            ensure_valid_world_path(world_path)
            return preview_world_backup(world_path, backup_file)

    def create_manual_backup(self, world_path: str) -> BackupCreateResult:
        """Create an on-demand backup of the world.

        Manuelle Backups werden bewusst nicht automatisch rotiert. Der Benutzer
        kann sie über die Backupansicht gezielt löschen.
        """

        with self._locked_world(world_path):
            ensure_valid_world_path(world_path)
            backup_file = create_backup(
                world_path,
                prune_after=False,
                backup_kind=BACKUP_KIND_MANUAL,
            )
            return {
                "success": True,
                "backup_file": os.path.basename(backup_file),
            }

    def delete_backup(self, world_path, backup_file):
        with self._locked_world(world_path):
            ensure_valid_world_path(world_path)
            deleted = delete_backup(world_path, backup_file)
            return {
                "success": True,
                "backup_file": os.path.basename(deleted),
            }

    def restore_backup(self, world_path, backup_file, *, backup_token=None, pre_restore_check: WriteCheck | None = None) -> RestoreResult:
        with self._locked_world(world_path):
            ensure_valid_world_path(world_path)
            # Resolve the requested backup before creating the pre-restore
            # safety backup.  Otherwise a small retention limit could prune the
            # requested old backup before restore has a chance to open it.
            selected_backup = resolve_backup_path(world_path, backup_file)
            if not os.path.exists(selected_backup):
                raise FileNotFoundError("Backup-Datei existiert nicht.")
            restore_source_snapshot = snapshot_backup_for_restore(
                world_path,
                selected_backup,
                expected_token=backup_token,
            )
            cleanup_warnings = []
            restore_succeeded = False
            operation_error = None
            pre_restore_backup = None
            try:
                world_snapshot_before_backup = source_snapshot(world_path)
                pre_restore_backup = create_backup(
                    world_path,
                    prune_after=False,
                    backup_kind=BACKUP_KIND_PRE_RESTORE,
                    restore_source=selected_backup,
                )
                cleanup_warnings.extend(
                    restore_world_backup(
                        world_path,
                        os.path.basename(selected_backup),
                        resolved_backup_path=restore_source_snapshot,
                        pre_restore_check=pre_restore_check,
                        expected_source_snapshot=world_snapshot_before_backup,
                    )
                    or []
                )
                restore_succeeded = True
            except Exception as exc:
                operation_error = exc
                if pre_restore_backup:
                    exc.pre_restore_backup = os.path.basename(pre_restore_backup)
                raise
            finally:
                try:
                    os.remove(restore_source_snapshot)
                except OSError as exc:
                    warning = t(
                        "Der private Restore-Snapshot konnte nicht entfernt werden und blieb unter {path} zurück: {error}",
                        path=restore_source_snapshot,
                        error=exc,
                    )
                    if restore_succeeded:
                        cleanup_warnings.append(warning)
                        LOGGER.exception("Restore-Snapshot blieb nach erfolgreichem Restore zurück: %s", restore_source_snapshot)
                    else:
                        if operation_error is not None:
                            existing = getattr(operation_error, "cleanup_warning", None)
                            operation_error.cleanup_warning = f"{existing} {warning}" if existing else warning
                            operation_error.source_snapshot_path = restore_source_snapshot
                        LOGGER.exception("Restore-Snapshot konnte nach fehlgeschlagenem Restore nicht entfernt werden: %s", restore_source_snapshot)
                if pre_restore_backup:
                    # Preserve the selected source for a retry if the restore
                    # was blocked. It can itself be an older recovery backup.
                    try:
                        prune_backups(
                            world_path,
                            keep_paths=[pre_restore_backup] if restore_succeeded else [pre_restore_backup, selected_backup],
                            retention_classes=[RETENTION_RECOVERY],
                        )
                    except Exception as exc:
                        warning = t("Alte Vor-Wiederherstellungs-Backups konnten nicht bereinigt werden: {error}", error=exc)
                        if restore_succeeded:
                            cleanup_warnings.append(warning)
                        elif operation_error is not None:
                            existing = getattr(operation_error, "cleanup_warning", None)
                            operation_error.cleanup_warning = f"{existing} {warning}" if existing else warning
                        LOGGER.exception("Backup-Retention nach Restore-Versuch fehlgeschlagen.")
            result = restore_completed(os.path.basename(pre_restore_backup), os.path.basename(selected_backup))
            if cleanup_warnings:
                result["cleanup_warning"] = " ".join(cleanup_warnings)
            return result
