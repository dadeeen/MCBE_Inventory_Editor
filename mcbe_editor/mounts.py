"""Preview helpers for experimental mount creation."""

from __future__ import annotations

import math
import struct
from dataclasses import dataclass
from typing import Any

from .i18n import t

# Vanilla adult collision boxes, with the camel standing. Width is both X and Z
# extent; visual model proportions do not determine placement clearance.
# Sources: https://github.com/Mojang/bedrock-samples/tree/main/behavior_pack/entities
# https://github.com/Mojang/bedrock-schemas/blob/main/types/bp/entities/components/MinecraftCollisionBox.d.ts
MOUNT_TYPE_DEFINITIONS: dict[str, dict[str, Any]] = {
    "minecraft:horse": {
        "label": "Pferd",
        "category": "classic",
        "collision_width": 1.4,
        "collision_height": 1.6,
        "create_available": True,
    },
    "minecraft:donkey": {
        "label": "Esel",
        "category": "classic",
        "collision_width": 1.4,
        "collision_height": 1.6,
        "create_available": True,
    },
    "minecraft:mule": {
        "label": "Maultier",
        "category": "classic",
        "collision_width": 1.4,
        "collision_height": 1.6,
        "create_available": True,
    },
    "minecraft:camel": {
        "label": "Kamel",
        "category": "classic",
        "collision_width": 1.7,
        "collision_height": 2.375,
        "create_available": True,
    },
    "minecraft:skeleton_horse": {
        "label": "Skelettpferd",
        "category": "classic",
        "collision_width": 1.4,
        "collision_height": 1.6,
        "create_available": True,
    },
}
SUPPORTED_MOUNT_TYPES = frozenset(MOUNT_TYPE_DEFINITIONS)
DEFAULT_MOUNT_TYPE = "minecraft:horse"
OVERWORLD_DIMENSION_ID = 0

# Bedrock stores the player Pos around body/eye height, while entity Pos for a
# horse created by the game is the feet/bottom position.  The observed delta in
# the test world was 68.62 -> 67.00, so preview/create candidates compensate by
# this amount until real block-height probing is available.
ENTITY_FOOT_Y_FROM_PLAYER_Y = -1.62

MIN_PLACEMENT_RADIUS = 2
DEFAULT_PLACEMENT_RADIUS = 6
MAX_PLACEMENT_RADIUS = 16


@dataclass(frozen=True)
class PlayerReference:
    player_key: str
    player_label: str
    position: dict[str, float]
    dimension_id: int | None
    rotation: list[float] | None = None
    yaw: float | None = None


def mount_type_options() -> list[dict[str, Any]]:
    return [
        {
            "id": mount_type,
            "label": t(str(definition["label"])),
            "category": definition.get("category", "classic"),
            "notes": [t(str(note)) for note in definition.get("notes", [])],
            "create_available": bool(definition.get("create_available")),
        }
        for mount_type, definition in MOUNT_TYPE_DEFINITIONS.items()
    ]


def normalize_mount_type(value: str | None) -> str:
    mount_type = (value or DEFAULT_MOUNT_TYPE).strip() or DEFAULT_MOUNT_TYPE
    if mount_type not in SUPPORTED_MOUNT_TYPES:
        supported = ", ".join(sorted(SUPPORTED_MOUNT_TYPES))
        raise ValueError(t("Mount-Typ '{type}' wird noch nicht unterstützt. Unterstützt: {supported}.", type=mount_type, supported=supported))
    return mount_type


def normalize_placement_radius(value: Any) -> int:
    if value in (None, ""):
        return DEFAULT_PLACEMENT_RADIUS
    if isinstance(value, bool):
        raise ValueError(t("placement_radius muss eine Zahl sein."))
    try:
        radius = int(round(float(value)))
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(t("placement_radius muss eine Zahl sein.")) from exc
    if not MIN_PLACEMENT_RADIUS <= radius <= MAX_PLACEMENT_RADIUS:
        raise ValueError(
            t(
                "placement_radius muss zwischen {min} und {max} liegen.",
                min=MIN_PLACEMENT_RADIUS,
                max=MAX_PLACEMENT_RADIUS,
            )
        )
    return radius


def mount_type_label(mount_type: str) -> str:
    return t(str(MOUNT_TYPE_DEFINITIONS[mount_type]["label"]))


def mount_create_available(mount_type: str) -> bool:
    return bool(MOUNT_TYPE_DEFINITIONS[mount_type].get("create_available"))


def mount_collision_width(mount_type: str) -> float:
    return float(MOUNT_TYPE_DEFINITIONS[mount_type]["collision_width"])


def mount_collision_height(mount_type: str) -> float:
    return float(MOUNT_TYPE_DEFINITIONS[mount_type]["collision_height"])


def dimension_allows_create(dimension_id: int | None) -> bool:
    return type(dimension_id) is int and dimension_id == OVERWORLD_DIMENSION_ID


def _float_value(value: Any, field_name: str) -> float:
    if isinstance(value, bool):
        raise ValueError(t("{field} muss eine Zahl sein.", field=field_name))
    try:
        result = float(value)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(t("{field} muss eine Zahl sein.", field=field_name)) from exc
    if not math.isfinite(result):
        raise ValueError(t("{field} muss endlich sein.", field=field_name))
    return result


def normalize_mount_position(value: Any) -> dict[str, float]:
    """Use the exact stored Float32 coordinates before placement decisions."""
    if not isinstance(value, dict):
        raise ValueError(t("selected_position muss ein Objekt mit x/y/z sein."))
    result = {}
    for axis in ("x", "y", "z"):
        number = round(_float_value(value.get(axis), f"selected_position.{axis}"), 3)
        try:
            stored = struct.unpack("<f", struct.pack("<f", number))[0]
        except (OverflowError, struct.error) as exc:
            raise ValueError(t("Mount-Position ist nicht als endlicher Float32-Wert speicherbar.")) from exc
        if not math.isfinite(stored):
            raise ValueError(t("Mount-Position ist nicht als endlicher Float32-Wert speicherbar."))
        if axis in ("x", "z") and not -(2**35) <= stored < 2**35:
            raise ValueError(t("Mount-Position liegt außerhalb des unterstützten Chunk-Koordinatenbereichs."))
        result[axis] = stored
    return result


def _position_from_stats(stats: dict[str, Any]) -> dict[str, float]:
    pos = stats.get("pos")
    if not isinstance(pos, list) or len(pos) < 3:
        raise ValueError(t("Spielerposition fehlt oder ist unvollständig. Bitte Spieler neu laden."))
    return {
        "x": _float_value(pos[0], "Position X"),
        "y": _float_value(pos[1], "Position Y"),
        "z": _float_value(pos[2], "Position Z"),
    }


def _rotation_from_stats(stats: dict[str, Any]) -> list[float] | None:
    rotation = stats.get("rotation") or stats.get("Rotation")
    if not isinstance(rotation, list) or not rotation:
        return None
    values: list[float] = []
    for index, value in enumerate(rotation[:2]):
        values.append(_float_value(value, f"Rotation {index}"))
    return values or None


def _yaw_from_rotation(rotation: list[float] | None) -> float | None:
    if not rotation:
        return None
    # Bedrock entity/player Rotation is treated as [yaw, pitch] by the current
    # diagnostics and writer.  Keep this optional: when unavailable, candidates
    # fall back to a cardinal ring around the player.
    return rotation[0]


def _dimension_from_stats(stats: dict[str, Any]) -> int | None:
    for key in ("dimension_id", "DimensionId", "dimension"):
        value = stats.get(key)
        if isinstance(value, bool):
            continue
        if isinstance(value, int):
            return value
    return None


def _player_label(snapshot: dict[str, Any], player_key: str) -> str:
    player = snapshot.get("player") if isinstance(snapshot, dict) else None
    if isinstance(player, dict):
        for key in ("label", "name", "display_name", "player_name"):
            value = player.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
    return player_key


def player_reference_from_snapshot(snapshot: dict[str, Any], player_key: str) -> PlayerReference:
    stats = snapshot.get("stats") if isinstance(snapshot, dict) else None
    if not isinstance(stats, dict):
        raise ValueError(t("Spieler-Stats fehlen. Bitte Spieler neu laden."))
    rotation = _rotation_from_stats(stats)
    return PlayerReference(
        player_key=player_key,
        player_label=_player_label(snapshot, player_key),
        position=_position_from_stats(stats),
        dimension_id=_dimension_from_stats(stats),
        rotation=rotation,
        yaw=_yaw_from_rotation(rotation),
    )


def _candidate_position(base: dict[str, float], dx: float, dy: float, dz: float) -> dict[str, float]:
    # Apply the vertical step to the same rounded origin as the terrain scan.
    # Rounding only after adding dy can move a DoubleTag's half-step by a block.
    foot_y = round(base["y"] + ENTITY_FOOT_Y_FROM_PLAYER_Y, 3)
    return normalize_mount_position(
        {
            "x": round(base["x"] + dx, 3),
            "y": round(foot_y + dy, 3),
            "z": round(base["z"] + dz, 3),
        }
    )


def mount_horizontal_distance(base: dict[str, float], position: dict[str, float]) -> float:
    distance = math.hypot(position["x"] - base["x"], position["z"] - base["z"])
    # Rounding to 0.001 and then storing Float32 can shorten a valid two-block
    # step to 1.9990234375. Allow one unit of the editor's coordinate precision
    # on the stored distance only. The requested offset is checked strictly.
    if MIN_PLACEMENT_RADIUS - 0.001 < distance < MIN_PLACEMENT_RADIUS:
        return float(MIN_PLACEMENT_RADIUS)
    return round(distance, 3)


def mount_distance_limit(radius: int) -> float:
    # Whole-block rounding can add half a block per axis. The first diagonal
    # step at radius 2 is (2, 2). Retain the stored-coordinate tolerance above.
    return max(radius + math.sqrt(0.5), MIN_PLACEMENT_RADIUS * math.sqrt(2)) + 0.001


def require_mount_distance(distance: float, radius: int = MAX_PLACEMENT_RADIUS) -> None:
    if distance < MIN_PLACEMENT_RADIUS:
        raise ValueError(t("Der Abstand zum Spieler muss mindestens {distance} Blöcke betragen.", distance=MIN_PLACEMENT_RADIUS))
    if distance > mount_distance_limit(radius):
        raise ValueError(t("Der Standplatz liegt außerhalb des Suchradius. Bitte prüfe die Platzierung erneut."))


def _normalized_preferred_offset(value: Any, radius: int) -> tuple[float, float, float] | None:
    if value in (None, ""):
        return None
    if not isinstance(value, dict):
        raise ValueError(t("preferred_offset muss ein Objekt mit x/y/z sein."))
    dx = _float_value(value.get("x", 0), "preferred_offset.x")
    dy = _float_value(value.get("y", 0), "preferred_offset.y")
    dz = _float_value(value.get("z", 0), "preferred_offset.z")
    if abs(dx) > MAX_PLACEMENT_RADIUS or abs(dy) > 8 or abs(dz) > MAX_PLACEMENT_RADIUS:
        raise ValueError(t("preferred_offset ist zu groß. Erlaubt sind maximal {limit} Blöcke horizontal und 8 Blöcke vertikal.", limit=MAX_PLACEMENT_RADIUS))
    require_mount_distance(math.hypot(dx, dz), radius)
    return dx, dy, dz


def _ceil_away_from_zero(value: float) -> int:
    return int(math.copysign(math.ceil(abs(value)), value)) if value else 0


def horizontal_block_offset(dx: float, dz: float, distance: int, minimum: int = MIN_PLACEMENT_RADIUS) -> tuple[int, int]:
    """Snap a horizontal direction to the nearest whole blocks, never inside ``minimum``.

    Offsets are whole blocks, so a diagonal cannot hit an arbitrary distance
    exactly.  Nearest rounding keeps the candidate closest to the requested
    distance and inside the search radius the user chose -- but it also shortens
    diagonals, and at the inner end that breaks the floor: a 45° direction at
    distance 2 rounds to (1, 1), which is 1.41 blocks and closer to the player
    than MIN_PLACEMENT_RADIUS allows.

    Only in that case are the components rounded away from zero instead, which
    can only lengthen the vector.  Overshooting the requested distance is then
    unavoidable (no integer diagonal sits between 1.41 and 2.83), so it is
    confined to the one step where the alternative would violate the floor.
    """
    horizontal = math.hypot(dx, dz)
    if horizontal <= 0:
        return 0, 0
    # max(): keeps the guarantee total even if a caller ever asks for less than
    # the floor, instead of silently returning a too-close offset.
    reach = max(float(distance), float(minimum))
    exact_x = dx / horizontal * reach
    exact_z = dz / horizontal * reach
    rounded_x, rounded_z = int(round(exact_x)), int(round(exact_z))
    if math.hypot(rounded_x, rounded_z) >= minimum:
        return rounded_x, rounded_z
    return _ceil_away_from_zero(exact_x), _ceil_away_from_zero(exact_z)


def _candidate_directions(yaw: float | None, radius: int) -> dict[str, tuple[float, float]]:
    """Keep the original direction so each distance is rounded independently."""
    if yaw is None:
        return {f"east_{radius}": (1, 0), f"west_{radius}": (-1, 0), f"south_{radius}": (0, 1), f"north_{radius}": (0, -1)}
    angle = math.radians(yaw)
    x, z = -math.sin(angle), math.cos(angle)
    return {
        f"blickrichtung_{radius}": (x, z),
        f"rechts_{radius}": (-z, x),
        f"links_{radius}": (z, -x),
        f"hinter_dir_{radius}": (-x, -z),
    }


def _candidate_warning(*, block_checked: bool = False) -> str:
    if block_checked:
        return t("Blockfreiheit geprüft.")
    return t("Sicherheitsstatus: Blockfreiheit noch nicht geprüft. Nicht als sicher platzierbar bewerten.")


def build_mount_preview(
    player_snapshot: dict[str, Any],
    player_key: str,
    *,
    mount_type: str | None = None,
    preferred_offset: Any = None,
    placement_radius: Any = None,
) -> dict[str, Any]:
    resolved_mount_type = normalize_mount_type(mount_type)
    radius = normalize_placement_radius(placement_radius)
    reference = player_reference_from_snapshot(player_snapshot, player_key)
    create_available = mount_create_available(resolved_mount_type) and dimension_allows_create(reference.dimension_id)
    # Only current limitations belong in the preview. Search mechanics are
    # explained next to the distance results; validation history stays in docs.
    warnings = []
    if not mount_create_available(resolved_mount_type):
        warnings.append(t("Dieser Mount-Typ kann noch nicht erzeugt werden."))
    elif reference.dimension_id is None:
        warnings.append(t("Die Dimension des Spielers konnte nicht bestimmt werden. Lade den Spieler erneut, bevor du ein Mount erzeugst."))
    elif not dimension_allows_create(reference.dimension_id):
        warnings.append(t("Mounts können nur in der Oberwelt erzeugt werden. Wechsle mit dem Spieler in die Oberwelt und lade ihn erneut."))
    elif reference.yaw is None:
        warnings.append(t("Die Blickrichtung ist nicht verfügbar. Die Suche verwendet die vier Himmelsrichtungen."))

    directions = _candidate_directions(reference.yaw, radius)
    offsets: list[tuple[str, float, float, float]] = []
    for candidate_id, direction in directions.items():
        outer_x, outer_z = horizontal_block_offset(*direction, radius)
        offsets.append((candidate_id, outer_x, 0.0, outer_z))
    # Older callers may specify only a bounded offset without a search radius.
    preferred_radius = MAX_PLACEMENT_RADIUS if placement_radius in (None, "") else radius
    preferred = _normalized_preferred_offset(preferred_offset, preferred_radius)
    if preferred is not None:
        offsets.insert(0, ("preferred_offset", *preferred))

    candidates = []
    for candidate_id, dx, dy, dz in offsets:
        position = _candidate_position(reference.position, dx, dy, dz)
        distance = mount_horizontal_distance(reference.position, position)
        if candidate_id == "preferred_offset":
            require_mount_distance(distance, preferred_radius)
            warning = t("Vom Client gewählter Kandidaten-Offset; serverseitig begrenzt, aber Blockfreiheit noch nicht geprüft.")
        else:
            # At large coordinates Float32 can move an outer point beyond the
            # search radius. Keep this direction if an inner point still fits.
            if distance > mount_distance_limit(radius):
                for step in range(radius - 1, MIN_PLACEMENT_RADIUS - 1, -1):
                    inner_x, inner_z = horizontal_block_offset(*directions[candidate_id], step)
                    position = _candidate_position(reference.position, inner_x, dy, inner_z)
                    distance = mount_horizontal_distance(reference.position, position)
                    if MIN_PLACEMENT_RADIUS <= distance <= mount_distance_limit(radius):
                        dx, dz = inner_x, inner_z
                        break
                else:
                    continue
            if distance < MIN_PLACEMENT_RADIUS:
                continue  # At large coordinates multiple offsets can round to the player.
            warning = _candidate_warning()
        candidates.append(
            {
                "id": candidate_id,
                **position,
                "offset": {"x": dx, "y": dy, "z": dz},
                "scan_direction": directions.get(candidate_id),
                "distance": distance,
                "block_check": "not_checked",
                "safe_to_place": None,
                "warning": warning,
            },
        )
    if not candidates:
        raise ValueError(t("Die Koordinaten lassen sich im gewählten Suchradius nicht genau genug speichern."))
    selected_candidate_id = candidates[0]["id"]
    selected_position = {key: candidates[0][key] for key in ("x", "y", "z")}

    return {
        "success": True,
        "mount_type": resolved_mount_type,
        "mount_label": mount_type_label(resolved_mount_type),
        "mount_options": mount_type_options(),
        "player_reference": {
            "player_key": reference.player_key,
            "player_label": reference.player_label,
        },
        "player_position": reference.position,
        "player_rotation": reference.rotation,
        "player_yaw": reference.yaw,
        "dimension_id": reference.dimension_id,
        "placement_search": {
            "radius": radius,
            "candidate_count": len(candidates),
            "prefers_view_direction": reference.yaw is not None,
            "block_check": "not_implemented",
            "search_shape": "four_direction_lines",
            "full_area_scan": False,
            "radius_scan_min_distance": MIN_PLACEMENT_RADIUS,
            "radius_scan_max_distance": radius,
        },
        "candidate_positions": candidates,
        "selected_candidate_id": selected_candidate_id,
        "selected_position": selected_position,
        "warnings": warnings,
        "can_create": create_available,
        "create_available": create_available,
    }
