"""Saved village associations are not inferred from nearby blocks."""

import pytest

from mcbe_editor import nbt
from mcbe_editor.villagers import scan_villagers
from tests.test_entities import EntityDb, add_actor, entity_tag
from tests.test_villagers import VILLAGE_ID, dwellers

UID = 9007199254740999
BASE = f"VILLAGE_Overworld_{VILLAGE_ID}_".encode()


def place(kind, x):
    return nbt.CompoundTag(
        {
            "Name": nbt.StringTag(("villager", "villager", "librarian")[kind]),
            "Skip": nbt.ByteTag(0),
            "OwnerCount": nbt.LongTag(1),
            "Capacity": nbt.LongTag(1),
            "Type": nbt.IntTag(kind),
            "X": nbt.IntTag(x),
            "Y": nbt.IntTag(65),
            "Z": nbt.IntTag(-22),
        }
    )


def skipped():
    return nbt.CompoundTag({"Skip": nbt.ByteTag(1)})


def owner(identity=UID):
    return nbt.CompoundTag({"VillagerID": nbt.LongTag(identity), "instances": nbt.ListTag([place(0, 6), skipped(), place(2, 8)])})


def scan(*records, variant=5, baby=False, assigned=True, **actor_fields):
    db = EntityDb()
    actor = entity_tag(UID)
    actor["Variant"] = nbt.IntTag(variant)
    actor["IsBaby"] = nbt.ByteTag(int(baby))
    actor.update(actor_fields)
    add_actor(db, actor)
    if assigned:
        db.records[BASE + b"DWELLERS"] = dwellers(UID)
    db.records[BASE + b"POI"] = nbt.CompoundTag({"POI": nbt.ListTag(records)}).save_to()
    return scan_villagers(db)["villagers"][0]


def test_positions_require_verified_owner_and_matching_profession():
    row = scan(owner())
    assert row["bed"] == {"x": 6, "y": 65, "z": -22}
    assert row["workstation"] == {"x": 8, "y": 65, "z": -22}
    assert "bed" not in scan(owner(), assigned=False)
    assert "workstation" not in scan(owner(), variant=1)
    assert "workstation" not in scan(owner(), owner())
    assert "bed" not in scan(owner(), owner(UID + 1))
    assert "bed" not in scan(owner(UID + 1))


@pytest.mark.parametrize("dwellers_record", [None, b"broken"])
def test_conflicting_bed_from_an_incomplete_neighbor_village_still_blocks_assignment(dwellers_record):
    db = EntityDb()
    actor = entity_tag(UID)
    actor["Variant"] = nbt.IntTag(5)
    actor["IsBaby"] = nbt.ByteTag(0)
    add_actor(db, actor)
    db.records[BASE + b"DWELLERS"] = dwellers(UID)
    db.records[BASE + b"POI"] = nbt.CompoundTag({"POI": nbt.ListTag([owner()])}).save_to()
    other = b"VILLAGE_Overworld_ffffffff-aaaa-4444-8888-0123456789ab_"
    if dwellers_record is not None:
        db.records[other + b"DWELLERS"] = dwellers_record
    record = owner(UID + 1)
    record["instances"][2] = skipped()
    db.records[other + b"POI"] = nbt.CompoundTag({"POI": nbt.ListTag([record])}).save_to()
    [row] = scan_villagers(db)["villagers"]
    assert "bed" not in row
    assert row["workstation"]["x"] == 8


@pytest.mark.parametrize("damage", ["missing_id", "incomplete_slots"])
def test_partial_poi_still_conflicts_with_a_claim_to_the_same_position(damage):
    other = owner(UID + 1)
    if damage == "missing_id":
        del other["VillagerID"]
        other["instances"][2] = skipped()
    else:
        del other["instances"][2]
    row = scan(owner(), other)
    assert "bed" not in row
    assert row["workstation"]["x"] == 8


def test_conflicting_entity_identifiers_cannot_verify_a_bed():
    row = scan(owner(), Id=nbt.StringTag("minecraft:cow"))
    assert row["village_status"] == "ambiguous"
    assert "bed" not in row


def test_invalid_profession_type_cannot_verify_a_job_or_a_missing_workstation():
    record = owner()
    assert "workstation" not in scan(record, Variant=nbt.ShortTag(5))
    record["instances"][2] = skipped()
    assert "missing_workstation" not in scan(record, Variant=nbt.ShortTag(5))


@pytest.mark.parametrize("fields", [{"Age": nbt.IntTag(-100)}, {"Age": nbt.FloatTag(0)}, {"definitions": nbt.ListTag([nbt.StringTag("+baby")])}])
def test_contradictory_or_malformed_adult_evidence_does_not_establish_a_worker(fields):
    record = owner()
    row = scan(record, **fields)
    assert row["is_baby"] is None
    assert "bed" in row and "workstation" not in row
    record["instances"][2] = skipped()
    assert "missing_workstation" not in scan(record, **fields)


@pytest.mark.parametrize("changes", [{"Type": nbt.IntTag(0)}, {"OwnerCount": nbt.LongTag(2)}, {"X": nbt.FloatTag(8)}, {"Skip": nbt.ByteTag(1)}])
def test_malformed_or_shared_workstation_is_unknown(changes):
    record = owner()
    record["instances"][2].update(changes)
    row = scan(record)
    assert "workstation" not in row and "missing_workstation" not in row
    assert "bed" in row


def test_only_explicitly_empty_work_slot_on_an_adult_worker_counts_as_missing():
    record = owner()
    record["instances"][2] = skipped()
    assert scan(record)["missing_workstation"] is True
    assert "missing_workstation" not in scan()
    assert "missing_workstation" not in scan(record, baby=True)
    assert "missing_workstation" not in scan(record, variant=0)
    assert "missing_workstation" not in scan(record, variant=14)
    del record["instances"][2]
    assert "missing_workstation" not in scan(record)
