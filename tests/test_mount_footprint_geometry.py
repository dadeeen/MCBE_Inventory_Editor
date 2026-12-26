"""Placement must inspect the grid columns overlapped by the stored collision box."""

from __future__ import annotations

import pytest

from mcbe_editor import mount_placement
from mcbe_editor.mounts import build_mount_preview, mount_collision_width
from tests.test_mount_block_probe import (
    FINALIZED_STATE_TAG,
    SUBCHUNK_PREFIX_TAG,
    FakeDb,
    _chunk_base,
    _finalized,
    _single_layer_payload_with_palette_indices,
)


@pytest.mark.parametrize(
    ("x", "z", "expected_x", "expected_z", "center"),
    [
        (8.0, 8.0, {7, 8}, {7, 8}, (8, 8)),
        (8.0, 8.5, {7, 8}, {7, 8, 9}, (8, 8)),
        (8.5, 8.0, {7, 8, 9}, {7, 8}, (8, 8)),
        (8.5, 8.5, {7, 8, 9}, {7, 8, 9}, (8, 8)),
        (-8.5, -8.0, {-10, -9, -8}, {-9, -8}, (-9, -8)),
        (-0.5, -0.5, {-2, -1, 0}, {-2, -1, 0}, (-1, -1)),
    ],
)
def test_footprint_follows_position_instead_of_a_fixed_grid(x, z, expected_x, expected_z, center) -> None:
    columns = mount_placement._candidate_footprint_columns({"x": x, "y": 65.0, "z": z}, half_width=0.7)

    assert {(column["block_x"], column["block_z"]) for column in columns} == {(block_x, block_z) for block_x in expected_x for block_z in expected_z}
    assert [(column["block_x"], column["block_z"]) for column in columns if column["center"]] == [center]


def test_default_footprint_uses_the_same_horse_width_as_live_placement() -> None:
    # This position exposes the former 0.75 default, which unnecessarily read x=9.
    candidate = {"x": 8.27, "y": 65.0, "z": 8.5}
    columns = mount_placement._candidate_footprint_columns(candidate)

    assert {column["block_x"] for column in columns} == {7, 8}
    assert columns == mount_placement._candidate_footprint_columns(candidate, half_width=mount_collision_width("minecraft:horse") / 2)


@pytest.mark.parametrize(
    ("x", "chunk_x", "safe_to_place"),
    [(15.25, 0, True), (15.251, 0, None), (-16.75, -2, True), (-16.749, -2, None)],
)
def test_footprint_requires_neighbor_chunk_only_when_box_overlaps_it(x, chunk_x, safe_to_place) -> None:
    base = _chunk_base(chunk_x, 0)
    floor = {(local_x, 0, local_z) for local_x in (14, 15) for local_z in (7, 8)}
    db = FakeDb(
        {
            base + bytes([SUBCHUNK_PREFIX_TAG, 4]): _single_layer_payload_with_palette_indices(floor),
            base + bytes([FINALIZED_STATE_TAG]): _finalized(2),
        }
    )
    # Use an exactly representable half-width and Float32 position to distinguish
    # touching a block face from even a small real overlap after serialization.
    candidate = {"id": "edge", "x": x, "y": 65.0, "z": 8.25}
    result = mount_placement._candidate_with_footprint_probe(db, candidate, 0, half_width=0.75)

    assert result["safe_to_place"] is safe_to_place
    footprint = result["chunk_probe"]["footprint_check"]
    assert footprint["column_count"] == (4 if safe_to_place else 6)
    assert footprint["all_chunks_finalized"] is (safe_to_place is True)


@pytest.mark.parametrize(
    ("mount_type", "safe_to_place", "column_count", "clearance_blocks"),
    [
        ("minecraft:horse", True, 6, 2),
        ("minecraft:donkey", True, 6, 2),
        ("minecraft:mule", True, 6, 2),
        ("minecraft:skeleton_horse", True, 6, 2),
        ("minecraft:camel", False, 9, 3),
    ],
)
def test_selected_mount_size_controls_the_actual_block_probe(monkeypatch, mount_type, safe_to_place, column_count, clearance_blocks) -> None:
    base = _chunk_base(0, 0)
    floor = {(local_x, 0, local_z) for local_x in range(7, 10) for local_z in range(7, 10)}
    # The side obstacle lies outside a horse's box but inside a camel's box.
    payload = _single_layer_payload_with_palette_indices(floor | {(9, 1, 8)})
    db = FakeDb({base + bytes([SUBCHUNK_PREFIX_TAG, 4]): payload, base + bytes([FINALIZED_STATE_TAG]): _finalized(2)})
    monkeypatch.setattr(mount_placement, "VERTICAL_PLACEMENT_Y_OFFSETS", (0,))
    preview = {
        "mount_type": mount_type,
        "dimension_id": 0,
        "placement_search": {"radius": 2},
        "candidate_positions": [{"id": "east_2", "x": 8.2, "y": 65.0, "z": 8.5, "offset": {"x": 2, "y": 0, "z": 0}}],
    }

    result = mount_placement._adjust_vertical_placement_candidates(db, preview)
    candidate = result["candidate_positions"][0]

    assert candidate["safe_to_place"] is safe_to_place
    assert candidate["chunk_probe"]["footprint_check"]["column_count"] == column_count
    assert candidate["chunk_probe"]["footprint_check"]["clearance_blocks"] == clearance_blocks


def test_tall_mount_requires_finalization_evidence_for_upper_subchunk():
    base = _chunk_base(0, 0)
    explicit_overworld = base + bytes(4)
    floor = {(x, 13, z) for x in range(7, 10) for z in range(7, 10)}
    db = FakeDb(
        {
            base + bytes([FINALIZED_STATE_TAG]): _finalized(2),
            base + bytes([SUBCHUNK_PREFIX_TAG, 4]): _single_layer_payload_with_palette_indices(floor),
            explicit_overworld + bytes([FINALIZED_STATE_TAG]): _finalized(0),
            explicit_overworld + bytes([SUBCHUNK_PREFIX_TAG, 5]): _single_layer_payload_with_palette_indices(set()),
        }
    )
    position = {"x": 8.5, "y": 78.0, "z": 8.5}
    assert mount_placement._candidate_with_footprint_probe(db, position, 0)["safe_to_place"] is True
    result = mount_placement._candidate_with_footprint_probe(db, position, 0, half_width=0.85, clearance_blocks=3)
    assert result["safe_to_place"] is None
    assert result["chunk_probe"]["footprint_check"]["all_chunks_finalized"] is False
    assert result["placement_issues"][0]["code"] == "generation_incomplete"


@pytest.mark.parametrize(("yaw", "offset"), [(10, (0, 2)), (31, (-1, 2)), (31, (-2, 3))])
def test_diagonal_scan_keeps_inner_points_and_the_original_rounded_endpoint(yaw, offset):
    base = _chunk_base(0, 0)
    dx, dz = offset
    db = FakeDb(
        {
            base + bytes([FINALIZED_STATE_TAG]): _finalized(2),
            base + bytes([SUBCHUNK_PREFIX_TAG, 4]): _single_layer_payload_with_palette_indices({(8 + dx, 7, 8 + dz)}),
        }
    )
    player = {"stats": {"pos": [8.5, 73.62, 8.5], "rotation": [yaw, 0.0], "dimension_id": 0}}
    preview = build_mount_preview(player, "player", placement_radius=3)
    # At 10° the outer X rounds to -1. Scaling that rounded offset would
    # miss the only platform at X=0 relative to the player.
    assert preview["candidate_positions"][0]["offset"] == {"x": -1 if yaw == 10 else -2, "y": 0, "z": 3}
    scanned = mount_placement.refine_preview_placement(db, preview)
    chosen = scanned["candidate_positions"][0]
    assert chosen["safe_to_place"] is True
    assert chosen["offset"] == {"x": dx, "y": 0, "z": dz}
    fixed = build_mount_preview(player, "player", placement_radius=3, preferred_offset=chosen["offset"])
    checked = mount_placement.refine_preview_placement(db, fixed)
    assert checked["selected_position"] == scanned["selected_position"]
    assert mount_placement.validate_selected_placement(db, checked)["safe_to_place"] is True


def test_rechecking_a_selected_offset_cannot_shift_to_a_nearer_or_lower_platform():
    base = _chunk_base(0, 0)
    floor = {(x, y, z) for x, y in [(9, 12), (10, 12), (12, 15), (13, 15)] for z in range(7, 10)}
    db = FakeDb(
        {
            base + bytes([FINALIZED_STATE_TAG]): _finalized(2),
            base + bytes([SUBCHUNK_PREFIX_TAG, 3]): _single_layer_payload_with_palette_indices(floor),
            base + bytes([SUBCHUNK_PREFIX_TAG, 4]): _single_layer_payload_with_palette_indices(set()),
        }
    )
    player = {"stats": {"pos": [8.5, 66.62, 8.5], "dimension_id": 0}}
    initial = mount_placement.refine_preview_placement(db, build_mount_preview(player, "player"))
    assert initial["selected_candidate_id"] == "east_4"
    offset = initial["candidate_positions"][0]["offset"]
    assert offset == {"x": 4, "y": -1, "z": 0}
    fixed = build_mount_preview(player, "player", preferred_offset=offset)
    checked = mount_placement.refine_preview_placement(db, fixed)
    assert checked["selected_candidate_id"] == "preferred_offset"
    assert checked["placement_search"]["candidate_count"] == len(checked["candidate_positions"]) == 1
    assert checked["selected_position"] == initial["selected_position"] == {"x": 12.5, "y": 64, "z": 8.5}
    assert mount_placement.validate_selected_placement(db, checked)["safe_to_place"] is True

    # A new obstacle makes the old spot unsafe, even though its top, the
    # closer platform and other candidates are now available.
    db.items[base + bytes([SUBCHUNK_PREFIX_TAG, 4])] = _single_layer_payload_with_palette_indices({(12, 0, 8)})
    blocked = mount_placement.refine_preview_placement(db, fixed)
    assert blocked["selected_position"] == checked["selected_position"]
    assert mount_placement.placement_safety_from_preview(blocked)["safe_to_place"] is False
    with pytest.raises(ValueError, match="blockiert"):
        mount_placement.validate_selected_placement(db, blocked, allow_unchecked=True)


def test_failed_preview_snaps_fractional_height_before_rechecking_on_the_writer():
    base = _chunk_base(0, 0)
    blocks = {(14, 0, 8), (14, 3, 8)}
    db = FakeDb(
        {
            base + bytes([FINALIZED_STATE_TAG]): _finalized(2),
            base + bytes([SUBCHUNK_PREFIX_TAG, 4]): _single_layer_payload_with_palette_indices(blocks),
        }
    )
    player = {"stats": {"pos": [8.5, 67.32, 8.5], "dimension_id": 0}}
    preview = build_mount_preview(player, "player", preferred_offset={"x": 6})
    # At Y=65.7 the horse would intersect the ceiling at Y=67.
    with pytest.raises(ValueError, match="Standhöhe"):
        mount_placement.validate_selected_placement(db, preview, allow_unchecked=True)
    fallback = mount_placement.mark_preview_probe_failed(preview)
    assert fallback["selected_position"] == {"x": 14.5, "y": 65, "z": 8.5}
    assert fallback["candidate_positions"][0]["y"] == 65
    assert mount_placement.placement_safety_from_preview(fallback)["safe_to_place"] is None
    assert mount_placement.validate_selected_placement(db, fallback, allow_unchecked=True)["safe_to_place"] is True


@pytest.mark.parametrize("dimension", [None, 1, 2, False])
def test_non_overworld_preview_never_claims_safety_or_allows_writing(dimension):
    player = {"stats": {"pos": [8.5, 66.62, 8.5], "dimension_id": dimension}}
    preview = build_mount_preview(player, "player")
    db = object()  # No reads, especially no accidental Overworld lookup.
    checked = mount_placement.refine_preview_placement(db, preview)
    assert all(candidate["safe_to_place"] is None for candidate in checked["candidate_positions"])
    with pytest.raises(ValueError, match="Oberwelt"):
        mount_placement.validate_selected_placement(db, checked, allow_unchecked=True)
