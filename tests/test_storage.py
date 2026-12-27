"""Synthetic, non-playable Bedrock BlockEntity streams for storage discovery."""

import struct
from contextlib import closing
from types import SimpleNamespace

import pytest

from mcbe_editor import native_discovery, nbt, storage
from mcbe_editor.leveldb_readonly import ReadonlyLevelDbAdapter, WorldChangedWhileReadingError
from mcbe_editor.read_operation import ReadStoppedError, observe
from tests.test_readonly_format_regressions import _key, _new_file, _snapshot, _table, _world_db


def _chunk(cx=0, cz=0, dimension=0):
    return struct.pack("<ii", cx, cz) + (struct.pack("<i", dimension) if dimension else b"") + b"\x31"


def _stack(slot=0, name="minecraft:diamond", count=3, **attributes):
    return nbt.CompoundTag({"Slot": nbt.ByteTag(slot), "Name": nbt.StringTag(name), "Count": nbt.ByteTag(count), **attributes})


def _root(kind="Chest", x=1, y=64, z=2, items=(), **attributes):
    return nbt.CompoundTag(
        {"id": nbt.StringTag(kind), "x": nbt.IntTag(x), "y": nbt.IntTag(y), "z": nbt.IntTag(z), "Items": nbt.ListTag(items), **attributes}
    ).save_to()


def _scan(*rows):
    return storage.scan_storage(SimpleNamespace(iter_items=lambda: iter(rows)))


def test_storage_reads_concatenated_roots_and_distinguishes_dimensions():
    chest = _root(items=[_stack(26, count=64)], CustomName=nbt.StringTag("Vorräte"))
    result = _scan(
        (b"unrelated", chest),
        (_chunk(), chest + _root("Furnace", x=4) + _root("Barrel", x=5, LootTable=nbt.StringTag("example.json"))),
        (_chunk(dimension=1), chest),
        (_chunk(-1, -2, 2), _root("ShulkerBox", x=-1, z=-17)),
    )
    a, barrel, b, shulker = result["containers"]
    assert a["name"] == "Vorräte" and a["kind"] == "chest"
    assert a["items"] == b["items"] == [{"slot": 26, "name": "minecraft:diamond", "count": 64}]
    assert a["id"] != b["id"] and a["dimension"] == 0 and b["dimension"] == 1
    assert barrel["loot"] and barrel["kind"] == "barrel" and not barrel["items"]
    assert shulker["kind"] == "shulker" and shulker["position"] == {"x": -1, "y": 64, "z": -17}
    assert result["summary"] == {"total": 4, "scanned_records": 4, "block_entity_records": 3, "partial": 0, "loot": 1, "unreadable": 0, "native": False}


def test_storage_distinguishes_ominous_banners_without_exposing_raw_item_data():
    def banner(slot, banner_type):
        tag = nbt.CompoundTag({"Type": banner_type, "other": nbt.StringTag("unrelated")})
        return _stack(slot, "minecraft:banner", 1, Damage=nbt.ShortTag(15), tag=tag)

    items = [banner(0, nbt.IntTag(1)), banner(1, nbt.IntTag(0)), banner(2, nbt.ByteTag(1))]
    (row,) = _scan((_chunk(), _root(items=items)))["containers"]
    assert row["items"][0] == {"name": "minecraft:banner", "slot": 0, "count": 1, "damage": 15, "banner_type": 1}
    assert all("banner_type" not in item for item in row["items"][1:])


def test_storage_uses_tool_wear_without_reinterpreting_variant_data():
    tag = nbt.CompoundTag(
        {
            "Damage": nbt.IntTag(277),
            "ench": nbt.ListTag([nbt.CompoundTag({"id": nbt.ShortTag(15), "lvl": nbt.ShortTag(5)})]),
            "enchantments": nbt.ListTag([nbt.CompoundTag({"id": nbt.ShortTag(1234), "lvl": nbt.ShortTag(7)})]),
            "display": nbt.CompoundTag({"Lore": nbt.ListTag([nbt.StringTag("Details only")])}),
        }
    )
    items = [
        _stack(0, "minecraft:diamond_pickaxe", 1, Damage=nbt.ShortTag(0), tag=tag),
        _stack(1, "minecraft:diamond_pickaxe", 1, Damage=nbt.ShortTag(40)),
        _stack(2, "minecraft:wool", 1, Damage=nbt.ShortTag(7)),
        _stack(3, "minecraft:diamond_pickaxe", 1, tag=nbt.CompoundTag({"Damage": nbt.IntTag(-1)})),
    ]
    result = _scan((_chunk(), _root(items=items)))
    tool, older, wool, invalid = result["containers"][0]["items"]
    assert tool["durability"] == {"max": 1561, "remaining": 1284}
    assert older["durability"]["remaining"] == 1521
    assert tool["enchantments"] == [{"id": 15, "level": 5}, {"id": 1234, "level": 7}]
    assert "durability" not in wool and wool["damage"] == 7
    assert "durability" not in invalid
    assert "Details only" not in repr(result)


def test_storage_enchantments_read_legacy_numbers_without_rounding_or_guessing():
    def enchantment(identity, level):
        return nbt.CompoundTag({"id": identity, "lvl": level})

    entries = [
        enchantment(nbt.StringTag("15"), nbt.FloatTag(5.0)),
        enchantment(nbt.ShortTag(17), nbt.StringTag("3")),
        enchantment(nbt.ShortTag(18), nbt.FloatTag(1.5)),
        enchantment(nbt.ShortTag(26), nbt.ShortTag(0)),
        enchantment(nbt.ShortTag(-1), nbt.ShortTag(4)),
        enchantment(nbt.LongTag(2**53 + 1), nbt.ShortTag(1)),
        enchantment(nbt.ShortTag(88), nbt.LongTag(2**53 + 1)),
    ]
    tag = nbt.CompoundTag({"ench": nbt.ListTag(entries)})
    (item,) = _scan((_chunk(), _root(items=[_stack(tag=tag)])))["containers"][0]["items"]
    assert item["enchantments_incomplete"]
    assert item["enchantments"] == [
        {"id": 15, "level": 5},
        {"id": 17, "level": 3},
        {"id": 18, "level": None},
        {"id": 26, "level": None},
        {"id": 88, "level": None},
    ]


def test_storage_detail_uses_the_full_item_name_and_marks_truncated_descriptions():
    name = "Langer Name " * 22
    display = nbt.CompoundTag({"Name": nbt.StringTag(name), "Lore": nbt.ListTag([nbt.StringTag("a" * 513)])})
    chest = _root(items=[_stack(tag=nbt.CompoundTag({"display": display}))])
    (item,) = _scan((_chunk(), chest))["containers"][0]["items"]
    assert item["custom_name"] == name[:128]
    detail = storage.item_detail({_chunk(): chest}, {"x": 1, "y": 64, "z": 2, "dimension": 0, "slot": 0})["item"]
    assert detail["display_name"] == name
    assert detail["lore"] == ["a" * 512]
    assert detail["text_incomplete"]


@pytest.mark.parametrize("display", [nbt.IntTag(5), nbt.CompoundTag({"Name": nbt.IntTag(5)}), nbt.CompoundTag({"Lore": nbt.IntTag(5)})])
def test_storage_detail_flags_unreadable_display_data_without_losing_the_original(display):
    chest = _root(items=[_stack(tag=nbt.CompoundTag({"display": display}))])
    item = storage.item_detail({_chunk(): chest}, {"x": 1, "y": 64, "z": 2, "dimension": 0, "slot": 0})["item"]
    assert item["text_incomplete"] and not item["display_name"] and not item["lore"]
    assert "display" in item["nbt_view"]["value"]["tag"]["value"]


def test_read_only_storage_inspector_accepts_uneditable_stacks_and_rejects_ambiguous_locations():
    position = {"x": 1, "y": 64, "z": 2, "dimension": 0, "slot": 3}
    tag = nbt.CompoundTag({"ench": nbt.ListTag([nbt.CompoundTag({"id": nbt.ShortTag(77)})])})
    stack = _stack(3, Damage=nbt.StringTag("opaque"), tag=tag)
    chest = _root(items=[stack])
    item = _scan((_chunk(), chest))["containers"][0]["items"][0]
    assert item["enchantments_incomplete"] and item["enchantments"] == [{"id": 77, "level": None}]
    detail = storage.item_detail({_chunk(): chest}, position)["item"]
    assert detail["nbt_view"]["value"]["Damage"]["value"] == "opaque"
    for ambiguous in (chest + chest, _root(items=[stack, stack]), _root(items=[_stack(3, count=0)])):
        with pytest.raises(ValueError):
            storage.item_detail({_chunk(): ambiguous}, position)


@pytest.mark.parametrize("reverse", [True, False])
def test_double_chest_uses_lead_for_slot_order_across_chunks(reverse):
    rows = [
        (_chunk(), _root(x=15, pairx=nbt.IntTag(16), pairz=nbt.IntTag(2), pairlead=nbt.ByteTag(0), items=[_stack(26)], CustomName=nbt.StringTag("Shop"))),
        (_chunk(1), _root(x=16, pairx=nbt.IntTag(15), pairz=nbt.IntTag(2), pairlead=nbt.ByteTag(1), items=[_stack(0, count=2)])),
    ]
    (row,) = _scan(*reversed(rows) if reverse else rows)["containers"]
    assert row["kind"] == "double_chest" and not row["partial"]
    assert row["position"]["x"] == 16 and row["pair"]["x"] == 15 and row["name"] == "Shop"
    assert [(item["slot"], item["count"]) for item in row["items"]] == [(0, 2), (53, 3)]


def _chest_layer(name="minecraft:chest", facing="north"):
    states = nbt.CompoundTag({"minecraft:cardinal_direction": nbt.StringTag(facing)})
    return bytes([9, 1, 4, 0]) + nbt.CompoundTag({"name": nbt.StringTag(name), "states": states}).save_to()


def _one_sided_chest(*, lead=1, force=None, left=None, right=None, extra=b"", reverse=False):
    a = _root(x=15, pairx=nbt.IntTag(16), pairz=nbt.IntTag(2), pairlead=nbt.ByteTag(lead), items=[_stack(2, count=4)])
    flags = {} if force is None else {"forceunpair": nbt.ByteTag(force)}
    b = _root(x=16, items=[_stack(0, count=5), _stack(26, count=7)], **flags)
    rows = [(_chunk(), a), (_chunk(1), b + extra)]
    layers = {_chunk()[:-1] + b"\x2f\x04": left, _chunk(1)[:-1] + b"\x2f\x04": right}
    db = SimpleNamespace(iter_items=lambda: reversed(rows) if reverse else iter(rows), get=layers.get)
    return storage.scan_storage(db)


@pytest.mark.parametrize("reverse", [True, False])
@pytest.mark.parametrize("force", [None, 1])
def test_lead_can_identify_a_free_chest_even_if_it_keeps_forceunpair(reverse, force):
    result = _one_sided_chest(left=_chest_layer(), right=_chest_layer(), force=force, reverse=reverse)
    (row,) = result["containers"]
    assert row["kind"] == "double_chest" and not row["partial"]
    assert row["position"]["x"] == 15 and row["pair"]["x"] == 16
    assert [(item["slot"], item["count"]) for item in row["items"]] == [(2, 4), (27, 5), (53, 7)]


@pytest.mark.parametrize(
    "changes",
    [
        {"lead": 0},
        {"force": 2},
        {"right": None},
        {"right": _chest_layer("minecraft:trapped_chest")},
        {"right": _chest_layer(facing="south")},
        {"left": _chest_layer(facing="east"), "right": _chest_layer(facing="east")},
        {"extra": _root(x=17, pairx=nbt.IntTag(16), pairz=nbt.IntTag(2), pairlead=nbt.ByteTag(1))},
    ],
)
def test_no_guessing_from_a_follower_or_ambiguous_neighbours(changes):
    result = _one_sided_chest(**{"left": _chest_layer(), "right": _chest_layer(), **changes})
    rows = result["containers"]
    assert len(rows) == (3 if "extra" in changes else 2)
    assert all(r["kind"] == "chest" and r["pair_uncertain"] and r["partial"] for r in rows)
    assert [item["slot"] for row in rows for item in row["items"]] == [2, 0, 26]


def test_unclaimed_neighbours_keep_their_own_slots():
    a = _root(items=[_stack()])
    b = _root(x=2, forceunpair=nbt.ByteTag(1), items=[_stack()])
    db = SimpleNamespace(iter_items=lambda: iter([(_chunk(), a + b)]), get=lambda key: pytest.fail("unnecessary terrain read"))
    rows = storage.scan_storage(db)["containers"]
    assert len(rows) == 2 and all(r["kind"] == "chest" and not r["pair_uncertain"] and not r["partial"] for r in rows)


@pytest.mark.parametrize("dimension", [0, 1])
def test_one_sided_pair_on_z_axis_needs_same_dimension_and_reads_the_layer_once(dimension):
    a = _root(z=-1, pairx=nbt.IntTag(1), pairz=nbt.IntTag(-2), pairlead=nbt.ByteTag(1), items=[_stack()])
    b = _root(z=-2, items=[_stack()])
    reads = []
    chunk = _chunk(cz=-1, dimension=1)
    terrain = _chunk(cz=-1, dimension=dimension)[:-1] + b"\x2f\x04"

    def get(key):
        reads.append(key)
        if key != terrain:
            raise KeyError(key)
        return _chest_layer("minecraft:trapped_chest", facing="west")

    rows = storage.scan_storage(SimpleNamespace(iter_items=lambda: iter([(chunk, a + b)]), get=get))["containers"]
    assert reads == [chunk[:-1] + b"\x2f\x04"]
    if dimension:
        assert len(rows) == 1 and rows[0]["kind"] == "double_chest" and rows[0]["pair"]["z"] == -2
        assert not rows[0]["pair_uncertain"]
    else:
        assert len(rows) == 2 and all(r["pair_uncertain"] for r in rows)


@pytest.mark.parametrize(
    "changes,dimension",
    [
        ({"pairlead": nbt.ByteTag(1)}, 0),
        ({"forceunpair": nbt.ByteTag(1)}, 0),
        ({"pairx": nbt.IntTag(3)}, 0),
        ({"kind": "Barrel"}, 0),
        ({"y": 65}, 0),
        ({}, 1),
    ],
)
def test_incompatible_pairs_remain_separate(changes, dimension):
    a = _root(pairx=nbt.IntTag(2), pairz=nbt.IntTag(2), pairlead=nbt.ByteTag(1), items=[_stack()])
    b = _root(x=2, items=[_stack()], **{"pairx": nbt.IntTag(1), "pairz": nbt.IntTag(2), "pairlead": nbt.ByteTag(0), **changes})
    result = _scan((_chunk(), a), (_chunk(dimension=1), b)) if dimension else _scan((_chunk(), a + b))
    left, right = result["containers"]
    assert left["partial"] and left["pair"] is right["pair"] is None
    assert [row["items"][0]["slot"] for row in (left, right)] == [0, 0]


def test_zero_color_is_distinct_from_an_unknown_color_in_storage():
    items = [_stack(0, "minecraft:bed"), _stack(1, "minecraft:bed", Damage=nbt.ShortTag(0))]
    (row,) = _scan((_chunk(), _root(items=items)))["containers"]
    assert "damage" not in row["items"][0]
    assert row["items"][1]["damage"] == 0


def test_known_nested_storage_extracts_only_searchable_fields():
    gem = _stack(3, tag=nbt.CompoundTag({"display": nbt.CompoundTag({"Name": nbt.StringTag("Schatz")}), "opaque": nbt.StringTag("secret")}))
    box = _stack(5, "minecraft:red_shulker_box", 1, tag=nbt.CompoundTag({"Items": nbt.ListTag([gem])}))
    bundle = _stack(0, "minecraft:bundle", 1, tag=nbt.CompoundTag({"storage_item_component_content": nbt.ListTag([_stack(60)])}))
    unrelated = _stack(8, "minecraft:potion", 1, Damage=nbt.ShortTag(5), tag=nbt.CompoundTag({"Items": nbt.ListTag([gem])}))
    (row,) = _scan((_chunk(), _root(items=[box, bundle, unrelated])))["containers"]
    assert not row["partial"]
    bundle_result, box_result, ordinary = row["items"]
    assert bundle_result["contents"] == [{"slot": 60, "name": "minecraft:diamond", "count": 3}]
    assert box_result["contents"] == [{"slot": 3, "name": "minecraft:diamond", "count": 3, "custom_name": "Schatz"}]
    assert ordinary == {"slot": 8, "name": "minecraft:potion", "count": 1, "damage": 5}


@pytest.mark.parametrize("filled", [False, True])
def test_nested_empty_bundle_placeholders_do_not_trigger_incomplete_results(filled):
    def bundle(entries):
        return _stack(0, "minecraft:bundle", 1, tag=nbt.CompoundTag({"storage_item_component_content": nbt.ListTag(entries)}))

    slots = [_stack(n, "", 0) for n in range(64)]
    if filled:
        slots[0] = _stack(count=5)
    (row,) = _scan((_chunk(), _root(items=[bundle([bundle(slots)])])))["containers"]
    assert row["partial"] is filled
    assert row["items"][0]["contents"] == [{"slot": 0, "name": "minecraft:bundle", "count": 1}]


def test_bad_slots_and_duplicate_positions_are_not_double_counted():
    a = _root(items=[_stack(1), _stack(1), _stack(27), _stack(2, count=-1), _stack(3), _stack(8, "", 0)])
    b = _root("Barrel", x=2, items=[_stack(0)])
    result = _scan((_chunk(), a + b + b + _root(x=16) + b"\x0a"))
    (row,) = result["containers"]
    assert row["items"] == [{"slot": 3, "name": "minecraft:diamond", "count": 3}]
    assert row["partial"] and result["summary"]["partial"] == 1
    assert result["summary"]["unreadable"] == 3


def test_projected_roots_match_full_decode_and_still_reject_corruption(monkeypatch):
    sign = _root("Sign", Text=nbt.StringTag("unrelated"))
    duplicate = sign.replace(b"\x03\x01\x00y", b"\x03\x01\x00x")
    # A sign containing a storage identifier still requires an actual matching id.
    mixed = _root("Sign", Text=nbt.StringTag("Chest")) + _root("Barrel", x=8, items=[_stack()])
    rows = [(_chunk(), mixed), (_chunk(1), sign + duplicate), (_chunk(2), sign[:-2])]
    projected = _scan(*rows)
    assert projected["summary"]["total"] == 1 and projected["summary"]["unreadable"] == 2
    assert projected["containers"][0]["kind"] == "barrel"
    original = nbt.iter_bedrock_roots
    monkeypatch.setattr(nbt, "iter_bedrock_roots", lambda raw, *, root_fields: original(raw))
    assert _scan(*rows) == projected


def test_projected_concatenated_roots_share_the_same_node_budget_as_full_reads(monkeypatch):
    data = _root() + _root(x=2)
    monkeypatch.setattr(nbt, "MAX_NODES", 11)  # Each root requires six nodes.
    for fields in (None, frozenset({"id"})):
        roots = nbt.iter_bedrock_roots(data, root_fields=fields)
        first = next(roots)
        assert ("Items" in first.tag) == (fields is None)
        with pytest.raises(nbt.NBTError):
            next(roots)


def test_scan_is_cancellable_between_roots_and_bounded(monkeypatch):
    chunk = _chunk(), _root() + _root(x=2, items=[_stack()])

    def cancel(phase, *, current=None):
        if phase is None and current is None:
            raise ReadStoppedError

    with observe(cancel), pytest.raises(ReadStoppedError):
        _scan(chunk)
    monkeypatch.setattr(storage, "_MAX_STACKS", 0)
    with pytest.raises(ValueError, match="zu viele Lagerdaten"):
        _scan(chunk)


def test_native_scan_matches_python_and_keeps_database_untouched(tmp_path, monkeypatch):
    monkeypatch.delenv("MCBE_NATIVE_SCAN", raising=False)
    if native_discovery._executable() is None:
        pytest.skip("Build with python scripts/build_scan.py to exercise the real Rust process")
    monkeypatch.setattr(native_discovery, "_MIN_LEVEL_BYTES", 1)
    monkeypatch.setattr(native_discovery.os, "process_cpu_count", lambda: 5, raising=False)
    rows = [(_key(_chunk(), 1), _root(items=[_stack()])), (_key(b"other", 2), _root())]
    data = _table([rows], 4)
    root = _world_db(tmp_path, manifest=_new_file(1, 3, data, rows[0][0], rows[1][0]))
    (root / "000003.ldb").write_bytes(data)
    before = _snapshot(root)
    with closing(ReadonlyLevelDbAdapter(str(root))) as reader:
        native = storage.scan_storage(reader)
        monkeypatch.setenv("MCBE_NATIVE_SCAN", "0")
        python = storage.scan_storage(reader)
        assert native["summary"].pop("native") and not python["summary"].pop("native")
        assert native == python
    assert _snapshot(root) == before


def test_changed_database_token_during_storage_detail_rejects_the_item(tmp_path, monkeypatch):
    with closing(ReadonlyLevelDbAdapter(str(_world_db(tmp_path)))) as reader:
        token = reader.content_token()
        chest = _root(items=[_stack()])

        def get(key):
            monkeypatch.setattr(reader, "content_token", lambda: (*token, "changed"))
            return chest if key == _chunk() else None

        monkeypatch.setattr(reader, "get", get)
        with pytest.raises(WorldChangedWhileReadingError):
            storage.item_detail(reader, {"x": 1, "y": 64, "z": 2, "dimension": 0, "slot": 0})


def test_changed_database_token_rejects_the_snapshot(tmp_path, monkeypatch):
    with closing(ReadonlyLevelDbAdapter(str(_world_db(tmp_path)))) as reader:
        token = reader.content_token()
        tokens = iter([token, (*token, "changed")])
        monkeypatch.setattr(reader, "content_token", lambda: next(tokens))
        with pytest.raises(WorldChangedWhileReadingError):
            storage.scan_storage(reader)
