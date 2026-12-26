"""Join saved village POIs by owner ID, never by distance to a block."""

from __future__ import annotations

from collections import Counter
from typing import Any

from . import nbt
from .bedrock_nbt import LOAD_KWARGS
from .read_operation import checkpoint
from .villager_career import PROFESSIONS

_WORKERS = {entry[0] for entry in PROFESSIONS[1:]}


class VillageSites:
    def __init__(self) -> None:
        self.owners: dict[str, tuple[dict[str, Any], nbt.ListTag] | None] = {}
        self.claims: Counter[tuple[int, int, int, int]] = Counter()

    def add(self, village: dict[str, Any], raw: bytes) -> None:
        try:
            root = nbt.load(raw, **LOAD_KWARGS).tag
        except (ValueError, TypeError, OverflowError):
            return
        if not isinstance(root, nbt.CompoundTag) or not isinstance(root.get("POI"), nbt.ListTag):
            return
        for record in root["POI"]:
            checkpoint()
            if not isinstance(record, nbt.CompoundTag):
                continue
            sites = record.get("instances")
            # A partial record cannot establish an owner, but a readable
            # position still rules out an exclusive claim by another one.
            if isinstance(sites, nbt.ListTag):
                for site in sites:
                    if isinstance(site, nbt.CompoundTag) and all(isinstance(site.get(axis), nbt.IntTag) for axis in "XYZ"):
                        self.claims[(village["dimension"], site["X"].py_data, site["Y"].py_data, site["Z"].py_data)] += 1
            if not isinstance(record.get("VillagerID"), nbt.LongTag):
                continue
            uid = str(record["VillagerID"].py_data)
            if not isinstance(sites, nbt.ListTag) or len(sites) != 3 or not all(isinstance(s, nbt.CompoundTag) for s in sites):
                self.owners[uid] = None
                continue
            self.owners[uid] = (village, sites) if uid not in self.owners else None

    def attach(self, row: dict[str, Any]) -> None:
        assignment = self.owners.get(row["unique_id"])
        if not assignment or assignment[0] is not row["village"]:
            return
        profession = row["profession"]["id"]
        # The three saved slots are bed, meeting point and workstation. An
        # absent or malformed record cannot establish a missing workstation.
        for index, key in ((0, "bed"), (2, "workstation")):
            if index == 2 and (profession not in _WORKERS or row["is_baby"] is not False):
                continue
            site = assignment[1][index]
            skip = site.get("Skip")
            if not isinstance(skip, nbt.ByteTag):
                continue
            if skip.py_data == 1 and len(site) == 1 and index == 2:
                row["missing_workstation"] = True
                continue
            if skip.py_data != 0 or not isinstance(site.get("Type"), nbt.IntTag) or site["Type"].py_data != index:
                continue
            if not isinstance(site.get("Name"), nbt.StringTag) or site["Name"].py_data != ("villager" if index == 0 else profession):
                continue
            if not all(isinstance(site.get(k), nbt.LongTag) and site[k].py_data == 1 for k in ("OwnerCount", "Capacity")):
                continue
            if not all(isinstance(site.get(axis), nbt.IntTag) for axis in "XYZ"):
                continue
            x, y, z = (site[axis].py_data for axis in "XYZ")
            if self.claims[row["dimension"], x, y, z] == 1:
                row[key] = {"x": x, "y": y, "z": z}
