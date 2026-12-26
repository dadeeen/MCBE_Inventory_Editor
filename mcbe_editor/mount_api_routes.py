"""Handlers for experimental mount API routes.

Route registration belongs in main.py.  This module validates request payloads
and delegates preview/write work to the mount domain helpers.
"""

from __future__ import annotations

import hashlib
import math
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from mcbe_editor import nbt

from . import villager_api_routes, villager_service
from .api_errors import (
    add_exception_cleanup_details,
    error_code_for_status,
    error_payload,
    save_refusal_payload,
    uncertain_write_payload,
)
from .bedrock_nbt import load_player_nbt
from .db import close_db_preserving_active_exception
from .entities import entity_position, scalar_integer
from .i18n import t
from .mount_placement import mark_preview_probe_failed, placement_safety_from_preview, refine_preview_placement, validate_selected_placement
from .mount_write import (
    CREATE_MODE_SYNTHETIC_FULL,
    MOUNT_WRITE_LABELS,
    StagedMountDbView,
    build_horse_mount_record,
    create_horse_mount_with_service,
    mount_owner_unique_id_from_player,
    normalize_create_mode,
    validate_horse_mount_write,
)
from .mounts import build_mount_preview, dimension_allows_create, mount_collision_height, mount_collision_width
from .players import decode_player_key
from .service_errors import WriteOutcomeUnknownError, public_error_text


def _default_blocked_none(*_args, **_kwargs):
    return None


def _default_final_write_allowed(_action_label: str):
    return None


class _DefaultFinalWriteGateBlockedError(ValueError):
    write_gate = {}


def _default_server_guard_snapshot() -> dict[str, object]:
    return {"server_guard_epoch": 0, "server_guard_token": ""}


@dataclass(frozen=True)
class MountRouteDeps:
    service: Any
    jsonify: Callable[..., Any]
    api_error: Callable[..., Any]
    log_api_exception: Callable[[str, Exception], None]
    json_string: Callable[..., str]
    require_world_db_access_allowed: Callable[[], Any]
    audit_event: Callable[..., None]
    server_online_epoch: Callable[[], int]
    require_world_write_allowed: Callable[[], Any] = _default_blocked_none
    require_server_guard_current: Callable[[dict], Any] = _default_blocked_none
    require_final_world_write_allowed: Callable[[str], Any] = _default_final_write_allowed
    presence_conflict_response: Callable[..., Any] = _default_blocked_none
    final_write_gate_blocked_error: type[Exception] = _DefaultFinalWriteGateBlockedError
    world_db_access_gate: Callable[[], dict] | None = None
    db_access_block_response: Callable[[dict], Any] = _default_blocked_none
    server_guard_snapshot: Callable[[], dict[str, object]] = _default_server_guard_snapshot


def _mount_player_snapshot(deps: MountRouteDeps, world_path: str, encoded_player_key: str, *, tamed: bool = False) -> dict[str, Any]:
    """Derive editability, placement and revision from one fresh player record."""

    raw_player_key = decode_player_key(encoded_player_key)
    with deps.service._locked_world(world_path):
        db = deps.service._open_db_readonly(world_path)
        try:
            player_bytes = deps.service._read_player(db, raw_player_key)
            player, named_tag = deps.service._get_player_info_and_tag(db, raw_player_key, raw_bytes=player_bytes)
            if not player["editable"]:
                raise ValueError(f"Dieser Spieler ist read-only: {player['reason']}")
        finally:
            close_db_preserving_active_exception(db, context="Mount-Vorschau: Spielerposition laden")

    try:
        player_tag = named_tag.tag if named_tag is not None else load_player_nbt(player_bytes).tag
        if tamed:
            mount_owner_unique_id_from_player(player_tag)
        position = entity_position(player_tag)
        if position is None:
            raise ValueError("Spielerposition fehlt oder ist ungültig. Mount-Vorschau wurde sicherheitshalber abgebrochen.")
        stats: dict[str, Any] = {"pos": [position[axis] for axis in ("x", "y", "z")]}
        rotation = player_tag.get("Rotation")
        if (
            isinstance(rotation, nbt.ListTag)
            and len(rotation) in (1, 2)
            and all(isinstance(value, (nbt.FloatTag, nbt.DoubleTag)) and math.isfinite(value.py_data) for value in rotation)
        ):
            stats["rotation"] = [value.py_data for value in rotation]
        # A conflicting or unreadable alias makes the dimension unknown.
        dimensions = {scalar_integer(player_tag[key]) for key in ("DimensionId", "dimension_id", "dimension") if key in player_tag}
        if len(dimensions) == 1 and None not in dimensions:
            stats["dimension_id"] = dimensions.pop()
        return {"player": player, "stats": stats, "player_revision": hashlib.sha256(player_bytes).hexdigest()}
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError("Aktuelle Spielerposition konnte nicht sicher aus dem Player-NBT gelesen werden.") from exc


def _annotate_preview_with_chunk_probe(deps: MountRouteDeps, world_path: str, preview: dict[str, Any]) -> dict[str, Any]:
    db = None
    result = preview
    try:
        db = deps.service._open_db_readonly(world_path)
        result = refine_preview_placement(db, preview)
    except Exception as exc:
        deps.log_api_exception("mount.preview.block_probe", exc)
        result = mark_preview_probe_failed(preview)
    finally:
        try:
            close_db_preserving_active_exception(db, context="Optionale Mount-Blockprüfung")
        except Exception as exc:
            # Die Blockprüfung ist eine konservative Zusatzannotation. Auch ein
            # reiner Close-Fehler darf daher die eigentliche Vorschau nicht in
            # einen vollständigen API-Fehler verwandeln.
            deps.log_api_exception("mount.preview.block_probe.close", exc)
            result = mark_preview_probe_failed(preview)
    return result


def _preview_from_request(data: dict, deps: MountRouteDeps):
    world_path = deps.json_string(data, "world_path")
    player_key = deps.json_string(data, "player_key")
    mount_type = deps.json_string(data, "mount_type", "minecraft:horse")
    player_snapshot = _mount_player_snapshot(deps, world_path, player_key, tamed=_strict_boolean(data, "tamed"))
    result = build_mount_preview(
        player_snapshot,
        player_key,
        mount_type=mount_type,
        preferred_offset=data.get("preferred_offset"),
        placement_radius=data.get("placement_radius"),
    )
    result = _annotate_preview_with_chunk_probe(deps, world_path, result)
    result["player_revision"] = player_snapshot["player_revision"]
    guard = deps.server_guard_snapshot()
    result["server_guard_epoch"] = int(guard.get("server_guard_epoch") or deps.server_online_epoch())
    result["server_guard_token"] = str(guard.get("server_guard_token") or "")
    return world_path, player_key, result


def _validate_mount_selection(data: dict[str, Any], preview: dict[str, Any], *, workspace_revision: str | None = None) -> None:
    if not dimension_allows_create(preview.get("dimension_id")):
        raise ValueError("Mount-Create ist aktuell nur im Overworld-Kontext erlaubt. Wechsle vor dem Erzeugen in die Overworld.")
    # Client values are assertions only. The fresh player snapshot and bounded
    # offset determine the actual position used by the locked terrain check.
    if ("preview_player_revision" in data and data["preview_player_revision"] != preview["player_revision"]) or (
        isinstance(workspace_revision, str) and workspace_revision.strip().lower() != preview["player_revision"]
    ):
        raise ValueError(t("Der Spielerstand passt nicht zur Mount-Vorschau. Bitte lade den Spieler neu und prüfe den Standplatz erneut."))
    if "preview_position" in data:
        position = data["preview_position"]
        if not isinstance(position, dict) or position != preview["selected_position"] or any(type(value) not in (int, float) for value in position.values()):
            raise ValueError(t("Der Standplatz stimmt nicht mit der Mount-Vorschau überein. Bitte prüfe ihn erneut."))


def _mounts_overlap(first: dict[str, Any], second: dict[str, Any]) -> bool:
    """Compare the exact planned boxes. Touching a face is allowed."""
    a, b = first["selected_position"], second["selected_position"]
    min_separation = (mount_collision_width(first["mount_type"]) + mount_collision_width(second["mount_type"])) / 2
    return (
        abs(a["x"] - b["x"]) < min_separation
        and abs(a["z"] - b["z"]) < min_separation
        and -mount_collision_height(first["mount_type"]) < a["y"] - b["y"] < mount_collision_height(second["mount_type"])
    )


def _allow_unchecked_placement(data: dict[str, Any]) -> bool:
    return data.get("allow_unchecked_placement") is True


def _strict_boolean(data: dict[str, Any], key: str, default: bool = False) -> bool:
    value = data.get(key, default)
    if not isinstance(value, bool):
        raise ValueError(f"{key} muss ein Boolean sein.")
    return value


def preview_mount(data: dict, deps: MountRouteDeps):
    gate = deps.world_db_access_gate() if deps.world_db_access_gate is not None else None
    if gate is not None:
        if not gate.get("read_allowed", gate.get("allowed", False)):
            return deps.db_access_block_response(gate)
    else:
        blocked = deps.require_world_db_access_allowed()
        if blocked:
            return blocked
    try:
        world_path, player_key, result = _preview_from_request(data, deps)
        if gate is not None:
            status = gate.get("server_status") or {}
            stale = status.get("status") == "online" and (gate.get("config") or {}).get("require_server_offline") is True
            epoch = int(gate.get("server_guard_epoch") or 0)
            result["server_guard_epoch"] = max(0, epoch - 1) if stale else epoch
            result["server_guard_token"] = str((gate.get("_server_guard_previous_token") or "") if stale else (gate.get("server_guard_token") or ""))
        placement_search = result.get("placement_search", {}) if isinstance(result.get("placement_search"), dict) else {}
        deps.audit_event(
            "mount.preview",
            "success",
            world_path=world_path,
            player_key=player_key,
            details={
                "mount_type": result.get("mount_type"),
                "selected_candidate_id": result.get("selected_candidate_id"),
                "create_available": result.get("create_available"),
                "placement_radius": placement_search.get("radius"),
                "prefers_view_direction": placement_search.get("prefers_view_direction"),
                "block_check": placement_search.get("block_check"),
                "vertical_search": placement_search.get("vertical_search"),
                "footprint_check": placement_search.get("footprint_check"),
                "radius_scan": placement_search.get("radius_scan"),
            },
        )
        return deps.jsonify(result)
    except ValueError as exc:
        deps.audit_event("mount.preview", "failure", world_path=data.get("world_path"), player_key=data.get("player_key"), error=str(exc))
        return deps.api_error(exc)
    except Exception as exc:
        deps.log_api_exception("mount.preview", exc)
        deps.audit_event("mount.preview", "failure", world_path=data.get("world_path"), player_key=data.get("player_key"), error=str(exc))
        return deps.api_error(t("Fehler beim Erzeugen der Mount-Vorschau: {error}", error=public_error_text(exc)), 500)


def create_mount(data: dict, deps: MountRouteDeps):
    blocked = deps.require_world_write_allowed()
    if blocked:
        return blocked
    try:
        world_path, player_key, preview = _preview_from_request(data, deps)
        create_mode = normalize_create_mode(data.get("create_mode") or CREATE_MODE_SYNTHETIC_FULL)
        horse_profile = data.get("horse_profile")
        mount_stats = data.get("mount_stats")
        tamed = _strict_boolean(data, "tamed")
        if not preview.get("create_available"):
            raise ValueError("Create ist für diesen Mount-Typ oder diese Dimension aktuell deaktiviert.")
        _validate_mount_selection(data, preview)
        placement_safety = placement_safety_from_preview(preview)
        if placement_safety.get("safe_to_place") is False:
            raise ValueError(str(placement_safety.get("message") or "Das Mount kann an der gewählten Position nicht sicher platziert werden."))
        if placement_safety.get("safe_to_place") is None and not _allow_unchecked_placement(data):
            raise ValueError("Mount-Create abgelehnt: Die gewählte Position ist ungeprüft. Bestätige ungeprüfte Platzierung explizit und versuche es erneut.")
        blocked = deps.require_server_guard_current(data)
        if blocked:
            deps.audit_event("mount.create", "blocked", world_path=world_path, player_key=player_key, details={"reason": "server_guard"})
            return blocked
        conflict = deps.presence_conflict_response(data, world_path=world_path, player_key=player_key, same_player_only=False)
        if conflict:
            deps.audit_event("mount.create", "blocked", world_path=world_path, player_key=player_key, details={"reason": "presence_conflict"})
            return conflict
        blocked = deps.require_world_write_allowed()
        if blocked:
            deps.audit_event("mount.create", "blocked", world_path=world_path, player_key=player_key, details={"reason": "write_gate_recheck"})
            return blocked

        def check_placement(db: Any) -> None:
            placement_safety.update(validate_selected_placement(db, preview, allow_unchecked=_allow_unchecked_placement(data)))

        result = create_horse_mount_with_service(
            deps.service,
            world_path,
            player_key,
            preview,
            create_mode=create_mode,
            horse_profile=horse_profile,
            mount_stats=mount_stats,
            tamed=tamed,
            base_revision=preview["player_revision"],
            pre_write_check=lambda: deps.require_final_world_write_allowed("Mount erzeugen"),
            placement_check=check_placement,
        )
        result["placement_safety"] = placement_safety
        validation = result.get("post_create_validation") if isinstance(result.get("post_create_validation"), dict) else {}
        placement_search = preview.get("placement_search", {}) if isinstance(preview.get("placement_search"), dict) else {}
        validation_failed = result.get("validation_failed") is True
        if validation_failed:
            result.update(
                error_payload(
                    result.get("error") or "Mount wurde geschrieben, aber die Nachvalidierung ist fehlgeschlagen.",
                    code="mount_post_write_validation_failed",
                )
            )
        deps.audit_event(
            "mount.create",
            "partial" if validation_failed else "success",
            world_path=world_path,
            player_key=player_key,
            details={
                "mount_type": result.get("mount_type"),
                "backup_file": result.get("backup_file"),
                "actor_key_hex": result.get("actor_key_hex"),
                "digp_key_hex": result.get("digp_key_hex"),
                "create_mode_requested": result.get("create_mode_requested"),
                "create_mode_effective": result.get("create_mode_effective"),
                "template_identifier": result.get("template_identifier"),
                "horse_profile": result.get("horse_profile"),
                "mount_stats": result.get("mount_stats"),
                "tamed": result.get("tamed"),
                "post_create_validation_ok": validation.get("ok"),
                "placement_radius": placement_search.get("radius"),
                "prefers_view_direction": placement_search.get("prefers_view_direction"),
                "placement_safety_status": placement_safety.get("status"),
                "allow_unchecked_placement": _allow_unchecked_placement(data),
                "block_check": placement_safety.get("block_check"),
                "vertical_search": placement_search.get("vertical_search"),
                "footprint_check": placement_search.get("footprint_check"),
                "radius_scan": placement_search.get("radius_scan"),
            },
        )
        response = deps.jsonify(result)
        return (response, 500) if validation_failed else response
    except WriteOutcomeUnknownError as exc:
        deps.log_api_exception("mount.create", exc)
        deps.audit_event("mount.create", "uncertain", world_path=data.get("world_path"), player_key=data.get("player_key"), error=str(exc))
        return deps.jsonify(uncertain_write_payload(exc)), 500
    except deps.final_write_gate_blocked_error as exc:
        message = str(exc)
        deps.audit_event(
            "mount.create",
            "blocked",
            world_path=data.get("world_path"),
            player_key=data.get("player_key"),
            details={"reason": "final_write_gate"},
            error=message,
        )
        payload = error_payload(message, code="final_write_gate_blocked")
        payload["write_gate"] = exc.write_gate
        add_exception_cleanup_details(payload, exc)
        return deps.jsonify(payload), 409
    except ValueError as exc:
        deps.audit_event("mount.create", "failure", world_path=data.get("world_path"), player_key=data.get("player_key"), error=str(exc))
        if getattr(exc, "cleanup_warning", None):
            return deps.jsonify(add_exception_cleanup_details(error_payload(exc, code="mount_create_failed"), exc)), 400
        return deps.api_error(exc)
    except Exception as exc:
        deps.log_api_exception("mount.create", exc)
        deps.audit_event("mount.create", "failure", world_path=data.get("world_path"), player_key=data.get("player_key"), error=str(exc))
        if getattr(exc, "cleanup_warning", None):
            payload = add_exception_cleanup_details(
                error_payload(
                    "Fehler beim experimentellen Erzeugen des Mounts: {error}",
                    code="mount_create_failed",
                    params={"error": public_error_text(exc)},
                ),
                exc,
            )
            return deps.jsonify(payload), 500
        return deps.api_error(t("Fehler beim experimentellen Erzeugen des Mounts: {error}", error=public_error_text(exc)), 500)


def save_workspace(data: dict, deps: MountRouteDeps, player_deps, villager_deps=None):
    blocked = deps.require_world_write_allowed()
    if blocked:
        villager_api_routes._audit(
            deps,
            "workspace.save",
            "blocked",
            world_path=data.get("world_path"),
            player_key=data.get("player_key"),
            details={"reason": "write_gate"},
        )
        return blocked
    try:
        world_path = player_deps.json_string(data, "world_path")
        player_key = player_deps.json_string(data, "player_key") if data.get("player_key") else None
        mounts = data.get("mounts", [])
        if not isinstance(mounts, list):
            raise ValueError("mounts muss eine Liste sein.")
        if len(mounts) > 32:
            raise ValueError("Pro Speichervorgang sind höchstens 32 Mounts erlaubt.")
        previews = []
        if data.get("villager_previews") is not None:
            if villager_deps is None:
                raise ValueError("Dorfbewohner-Vorschauen sind nicht verfügbar.")
            previews, blocked = villager_api_routes.load_workspace_previews(data, villager_deps, world_path)
            if blocked is not None:
                return blocked
        if not player_key and (mounts or any(data.get(name) is not None for name in ("inventory", "stats", "ender_chest", "effects", "abilities"))):
            raise ValueError(t("Spieleränderungen und Mounts benötigen einen geladenen Spieler."))
        if not player_key and not previews:
            raise ValueError(t("Es wurden keine Änderungen vorgemerkt."))
        stats = data.get("stats")
        if mounts and isinstance(stats, dict) and ("pos" in stats or "dimension_id" in stats):
            raise ValueError(
                t(
                    "Standortänderung und Mount-Erzeugung können nicht gemeinsam gespeichert werden. "
                    "Speichere zuerst den neuen Spielerstandort, lade den Spieler neu und erstelle danach eine neue Mount-Vorschau."
                )
            )

        blocked = deps.require_server_guard_current(data)
        if blocked:
            villager_api_routes._audit(
                deps,
                "workspace.save",
                "blocked",
                world_path=world_path,
                player_key=player_key,
                details={"reason": "server_guard"},
            )
            return blocked
        conflict = deps.presence_conflict_response(data, world_path=world_path, player_key=player_key, same_player_only=False)
        if conflict:
            villager_api_routes._audit(
                deps,
                "workspace.save",
                "blocked",
                world_path=world_path,
                player_key=player_key,
                details={"reason": "presence_conflict"},
            )
            return conflict
        blocked = deps.require_world_write_allowed()
        if blocked:
            villager_api_routes._audit(
                deps,
                "workspace.save",
                "blocked",
                world_path=world_path,
                player_key=player_key,
                details={"reason": "write_gate_recheck"},
            )
            return blocked

        villager_plan = villager_service.workspace_preview(deps.service, world_path, previews) if previews else None

        def write_precondition() -> None:
            if previews:
                villager_service._assert_revision(world_path, previews[0]["world_revision"])
                villager_service.assert_career_world_allowed(world_path, previews=previews)

        def final_check() -> None:
            deps.require_final_world_write_allowed("Workspace speichern")
            write_precondition()

        if not player_key:
            result = villager_service.save(
                deps.service,
                world_path,
                world_revision=previews[0]["world_revision"],
                selection=None,
                changes=None,
                expected_plan_digest=villager_service.plan_digest(villager_plan),
                pre_write_check=final_check,
                previews=previews,
            )
            result.update(mounts=[], villagers={"changed_count": result.get("changed_count", 0)}, atomic_batch=True)
            if result.get("success"):
                result["reload_required"] = False
                result["no_op"] = result.get("write_committed") is False
            villager_api_routes._audit(
                villager_deps,
                "workspace.save",
                "success" if result["success"] else "partial",
                world_path=world_path,
                details={"backup_file": result.get("backup_file"), "atomic_batch": True, "villager_change_count": result.get("changed_count", 0)},
            )
            return deps.jsonify(result), 200 if result["success"] else 500

        specs = []
        for mount in mounts:
            if not isinstance(mount, dict):
                raise ValueError("Jeder Mount-Entwurf muss ein Objekt sein.")
            request_data = {**mount, "world_path": world_path, "player_key": player_key}
            _world_path, _player_key, preview = _preview_from_request(request_data, deps)
            if not preview.get("create_available"):
                raise ValueError("Create ist für diesen Mount-Typ oder diese Dimension aktuell deaktiviert.")
            _validate_mount_selection(request_data, preview, workspace_revision=data.get("base_revision"))
            placement_safety = placement_safety_from_preview(preview)
            if placement_safety.get("safe_to_place") is False:
                raise ValueError(str(placement_safety.get("message") or "Ein vorgemerkter Mount ist nicht sicher platzierbar."))
            if placement_safety.get("safe_to_place") is None and not _allow_unchecked_placement(request_data):
                raise ValueError(t("Speichern abgelehnt: Eine Mount-Position ist ungeprüft und nicht explizit bestätigt."))
            for spec in specs:
                previous = spec["preview"]
                if previous["selected_position"] == preview["selected_position"]:
                    raise ValueError(t("Speichern abgelehnt: Zwei Mounts verwenden dieselbe Position."))
                if _mounts_overlap(previous, preview):
                    raise ValueError(t("Zwei vorgemerkte Mounts würden sich überlappen. Wähle weiter auseinanderliegende Standplätze."))
            specs.append(
                {
                    "preview": preview,
                    "allow_unchecked": _allow_unchecked_placement(request_data),
                    "create_mode": normalize_create_mode(mount.get("create_mode") or CREATE_MODE_SYNTHETIC_FULL),
                    "horse_profile": mount.get("horse_profile"),
                    "mount_stats": mount.get("mount_stats"),
                    "tamed": _strict_boolean(mount, "tamed"),
                }
            )

        def build_extra_batch(db, decoded_player_key):
            villager_service.assert_career_world_allowed(world_path, previews=previews)
            fresh_villagers = villager_service.prepare_workspace_changes(db, previews) if previews else None
            if fresh_villagers:
                villager_service._assert_plan(fresh_villagers, villager_service.plan_digest(villager_plan))
            staged = StagedMountDbView(
                db,
                templates=any(spec["create_mode"] != CREATE_MODE_SYNTHETIC_FULL and spec["preview"].get("mount_type") == "minecraft:horse" for spec in specs),
                initial_writes=fresh_villagers.writes if fresh_villagers else None,
            )
            player_tag = load_player_nbt(deps.service._read_player(db, decoded_player_key)).tag
            owner_unique_id = mount_owner_unique_id_from_player(player_tag) if any(spec["tamed"] for spec in specs) else None
            records = []
            results = []
            for spec in specs:
                preview = spec["preview"]
                tamed = spec["tamed"]
                placement_safety = validate_selected_placement(db, preview, allow_unchecked=spec["allow_unchecked"])
                record = build_horse_mount_record(
                    staged,
                    preview.get("selected_position"),
                    create_mode=spec["create_mode"],
                    horse_profile=spec["horse_profile"],
                    mount_type=preview.get("mount_type"),
                    mount_stats=spec["mount_stats"],
                    tamed=tamed,
                    owner_unique_id=owner_unique_id if tamed else None,
                )
                staged.add_mount(record)
                records.append(record)
                results.append(
                    {
                        "mount_type": record.mount_type,
                        "mount_label": MOUNT_WRITE_LABELS[record.mount_type],
                        "selected_position": record.position,
                        "horse_profile": record.horse_profile,
                        "mount_stats": record.mount_stats,
                        "tamed": record.tamed,
                        "placement_safety": placement_safety,
                    }
                )
            return {
                "writes": staged.writes,
                "records": records,
                "villager_plan": fresh_villagers,
                "result": {"mounts": results, "villagers": {"changed_count": fresh_villagers.summary["changed"]} if fresh_villagers else {}},
            }

        def validate_villagers(db, batch):
            plan = batch.get("villager_plan")
            if plan:
                # Mounts can append to the same chunk index. Verify that final
                # shared value as well as every untouched villager record.
                expected = {**plan.before_records, **batch["writes"]}
                if any(db.get(key) != value for key, value in expected.items()):
                    raise ValueError(t("Die gemeinsame Nachprüfung der Dorfbewohner ist fehlgeschlagen."))

        def validate_extra_batch(db, batch):
            validate_villagers(db, batch)
            for result, record in zip(batch["result"]["mounts"], batch["records"], strict=True):
                try:
                    validation = validate_horse_mount_write(
                        db,
                        record,
                        expected_digp_value=batch["writes"].get(record.digp_key),
                    )
                except Exception as exc:
                    # save_player hat den gemeinsamen Batch an dieser Stelle
                    # bereits committed. Die Ausnahme muss daher als
                    # Post-Write-Teilfehler bis zum Client transportiert werden.
                    deps.log_api_exception("workspace.post_create_validation", exc)
                    validation = {
                        "ok": False,
                        "checks": {},
                        "details": {"exception_type": type(exc).__name__},
                        "errors": [t("Nachvalidierung konnte nicht abgeschlossen werden: {error}", error=public_error_text(exc))],
                    }
                result["post_create_validation"] = validation
                if not validation["ok"]:
                    result["validation_warning"] = t("Mount wurde atomar geschrieben, konnte danach aber nicht vollständig bestätigt werden: ") + ", ".join(
                        validation["errors"]
                    )

        result = player_deps.service.save_player(
            world_path,
            player_key,
            data.get("inventory"),
            data.get("stats", {}),
            ender_chest_list=data.get("ender_chest"),
            effects_list=data.get("effects"),
            abilities_dict=data.get("abilities"),
            base_revision=data.get("base_revision"),
            allow_create_inventory=player_deps.json_bool(data, "allow_create_inventory", False),
            allow_create_ender_chest=player_deps.json_bool(data, "allow_create_ender_chest", False),
            allow_create_effects=player_deps.json_bool(data, "allow_create_effects", False),
            allow_create_abilities=player_deps.json_bool(data, "allow_create_abilities", False),
            root_equipment_editable=player_deps.json_bool(data, "root_equipment_editable", False),
            pre_write_check=final_check,
            extra_batch_builder=build_extra_batch if specs or previews else None,
            extra_batch_validator=validate_extra_batch if specs or previews else None,
            **({"extra_batch_reopen_validator": validate_villagers, "write_precondition": write_precondition} if previews else {}),
        )
        workspace = result.get("workspace") or {"mounts": []}
        result["mounts"] = workspace.get("mounts", [])
        result["villagers"] = workspace.get("villagers", {})
        result["atomic_batch"] = bool(specs or previews)
        if result.get("success") and not result.get("no_op"):
            result["write_committed"] = True
        failed_validations = []
        for mount in result["mounts"]:
            if not isinstance(mount, dict):
                continue
            validation = mount.get("post_create_validation")
            if not isinstance(validation, dict) or validation.get("ok") is not True:
                failed_validations.append(mount)
        # save_player kann bereits einen Post-Write-Fehler (DB schließen, Backup-Pruning,
        # Validator-Wrapper) signalisiert haben. Ein bestätigter Commit darf danach nie
        # mehr als sicher wiederholbarer Fehler an den Client gemeldet werden.
        committed_write_failure = result.get("write_committed") is True and result.get("success") is False
        committed_failure = bool(failed_validations) or committed_write_failure
        if committed_failure:
            message = result.get("error") or t(
                "Die Änderungen wurden geschrieben, aber mindestens ein Mount konnte danach nicht validiert werden. "
                "Nicht erneut speichern; stelle bei Zweifeln das angegebene Backup wieder her."
            )
            result.update(
                {
                    "write_committed": True,
                    "validation_failed": True,
                    **error_payload(message, code="workspace_post_write_validation_failed"),
                }
            )
        villager_api_routes._audit(
            deps,
            "workspace.save",
            "partial" if committed_failure else "success",
            world_path=world_path,
            player_key=player_key,
            details={
                "mount_count": len(specs),
                "backup_file": result.get("backup_file"),
                "atomic_batch": bool(specs or previews),
                "villager_change_count": villager_plan.summary["changed"] if villager_plan else 0,
            },
        )
        response = deps.jsonify(result)
        return (response, 500) if committed_failure else response
    except WriteOutcomeUnknownError as exc:
        deps.log_api_exception("workspace.save", exc)
        villager_api_routes._audit(deps, "workspace.save", "uncertain", world_path=data.get("world_path"), player_key=data.get("player_key"), error=str(exc))
        return deps.jsonify(uncertain_write_payload(exc)), 500
    except deps.final_write_gate_blocked_error as exc:
        villager_api_routes._audit(
            deps,
            "workspace.save",
            "blocked",
            world_path=data.get("world_path"),
            player_key=data.get("player_key"),
            details={"reason": "final_write_gate"},
            error=str(exc),
        )
        payload = error_payload(str(exc), code="final_write_gate_blocked")
        payload["write_gate"] = exc.write_gate
        add_exception_cleanup_details(payload, exc)
        return deps.jsonify(payload), 409
    except (villager_service.VillagerSnapshotStaleError, villager_api_routes.VillagerPreviewStaleError) as exc:
        code = "villager_preview_stale" if isinstance(exc, villager_api_routes.VillagerPreviewStaleError) else "villager_snapshot_stale"
        return deps.jsonify(add_exception_cleanup_details(error_payload(exc, code=code), exc)), 409
    except ValueError as exc:
        villager_api_routes._audit(
            deps,
            "workspace.save",
            "failure",
            world_path=data.get("world_path"),
            player_key=data.get("player_key"),
            error=str(exc),
        )
        code = "workspace_save_failed" if getattr(exc, "cleanup_warning", None) else error_code_for_status(400)
        return deps.jsonify(add_exception_cleanup_details(save_refusal_payload(exc, code=code), exc)), 400
    except Exception as exc:
        deps.log_api_exception("workspace.save", exc)
        villager_api_routes._audit(
            deps,
            "workspace.save",
            "failure",
            world_path=data.get("world_path"),
            player_key=data.get("player_key"),
            error=str(exc),
        )
        if getattr(exc, "cleanup_warning", None):
            payload = add_exception_cleanup_details(
                error_payload(
                    "Fehler beim gemeinsamen Speichern der Änderungen: {error}",
                    code="workspace_save_failed",
                    params={"error": public_error_text(exc)},
                ),
                exc,
            )
            return deps.jsonify(payload), 500
        return deps.api_error(t("Fehler beim gemeinsamen Speichern der Änderungen: {error}", error=public_error_text(exc)), 500)
