"""The Catalogues section's entry lists (#302): the loader, the builder and the shipped file."""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from app.catalog import aliases_for, objects_catalog
from app.catalog.collections import CollectionEntry, collections, load_collections
from scripts import build_collections_catalog as builder
from scripts.build_collections_catalog import (
    MAGNITUDE_OVERRIDES,
    NAME_OVERRIDES,
    SIZE_OVERRIDES,
    TYPE_LABELS,
    caldwell_entries,
    diameters_from,
    messier_entries,
    positional_entries,
)
from scripts.build_objects_catalog import SUPPLEMENT
from scripts.constellations import constellation_of

SUPPLEMENT_NAMES = {str(row["names"][0]) for row in SUPPLEMENT}  # type: ignore[index]

# --- the loader -----------------------------------------------------------------------------


def entry(**over: object) -> dict[str, object]:
    return {
        "designation": "M 1",
        "type": "Supernova remnant",
        "ra": 83.6331,
        "dec": 22.0145,
    } | over


KEYS = ("messier", "caldwell", "sharpless", "barnard")


def write(
    path: Path,
    payload: list[dict[str, object]],
    version: object = "2026-11-30",
    complete: bool = True,
) -> Path:
    """``payload`` followed, unless it is empty or ``complete`` is off, by a sound collection for
    every key it lacks: a file is refused for the fault under test, not for being short."""
    if payload and complete:
        have = {c.get("key") for c in payload}
        payload = payload + [
            {"key": k, "title": k.title(), "entries": [entry()]} for k in KEYS if k not in have
        ]
    path.write_text(json.dumps({"version": version, "collections": payload}), encoding="utf-8")
    return path


def test_load_collections_reads_entries_and_optional_fields(tmp_path: Path) -> None:
    path = write(
        tmp_path / "collections.json",
        [
            {
                "key": "messier",
                "title": "Messier",
                "entries": [
                    entry(name="Crab Nebula", constellation="Tau", size_arcmin=8.0, magnitude=8.4),
                    entry(designation="M 40", type="Double star"),
                ],
            }
        ],
    )
    cols = load_collections(path)
    assert cols.version == "2026-11-30"
    assert (cols.collections[0].key, cols.collections[0].title) == ("messier", "Messier")
    first, second = cols.collections[0].entries
    assert first == CollectionEntry(
        "M 1", "Supernova remnant", 83.6331, 22.0145, "Crab Nebula", "Tau", 8.0, 8.4
    )
    assert second.name is None and second.constellation is None
    assert second.size_arcmin is None and second.magnitude is None
    assert first.magnitude_band is None and second.magnitude_band is None


def test_load_collections_reads_a_blue_magnitude(tmp_path: Path) -> None:
    blue = entry(magnitude=7.0, magnitude_band="B")
    path = write(tmp_path / "collections.json", [MESSIER | {"entries": [blue]}])
    only = load_collections(path).collections[0].entries[0]
    assert (only.magnitude, only.magnitude_band) == (7.0, "B")


MESSIER = {"key": "messier", "title": "Messier"}


@pytest.mark.parametrize(
    "bad",
    [
        [{"key": "ngc", "title": "NGC", "entries": [entry()]}],  # unknown key
        [MESSIER | {"entries": [entry()]}, MESSIER | {"entries": [entry()]}],  # key twice
        [MESSIER | {"entries": [entry(), entry()]}],  # duplicate designation
        [MESSIER | {"entries": [entry(ra=360.0)]}],  # off the sphere
        [MESSIER | {"entries": [entry(dec=-91)]}],
        [MESSIER | {"entries": [entry(type="")]}],  # empty type
        [MESSIER | {"entries": [entry(designation="")]}],
        [MESSIER | {"entries": [entry(size_arcmin=0)]}],  # non-positive size
        [MESSIER | {"entries": [entry(name=None)]}],  # unknown is absent, never null
        [MESSIER | {"entries": [entry(magnitude="bright")]}],
        [MESSIER | {"entries": [entry(magnitude=8.4, magnitude_band="V")]}],  # only B is marked
        [MESSIER | {"entries": [entry(magnitude_band="B")]}],  # a band with no magnitude
        [MESSIER | {"entries": [entry(magnitude=8.4, magnitude_band=None)]}],  # absent, never null
        [MESSIER | {"entries": [entry(colour="red")]}],  # a field this build does not know
        [MESSIER | {"entries": [entry()], "colour": "red"}],  # the same on a collection
        [MESSIER | {"entries": [entry(designation=" M 1 ")]}],  # text with stray spaces
        [MESSIER | {"entries": [entry(ra=10**400)]}],  # an integer no float can hold
        [MESSIER | {"entries": []}],  # empty collection
        [MESSIER | {"title": "", "entries": [entry()]}],
        [MESSIER],  # no entries at all
        [],  # no collections
    ],
)
def test_load_collections_refuses_a_bad_file(tmp_path: Path, bad: list[dict[str, object]]) -> None:
    with pytest.raises(ValueError, match=r"^collections\.json: "):
        load_collections(write(tmp_path / "collections.json", bad))


def test_load_collections_refuses_a_file_without_all_four_collections_in_order(
    tmp_path: Path,
) -> None:
    one: list[dict[str, object]] = [MESSIER | {"entries": [entry()]}]
    with pytest.raises(ValueError, match=r"^collections\.json: .*caldwell"):
        load_collections(write(tmp_path / "collections.json", one, complete=False))
    swapped: list[dict[str, object]] = [
        {"key": k, "title": k, "entries": [entry()]} for k in (KEYS[1], KEYS[0], *KEYS[2:])
    ]
    with pytest.raises(ValueError, match=r"^collections\.json: "):
        load_collections(write(tmp_path / "collections.json", swapped))


def test_load_collections_refuses_a_file_that_is_not_the_catalogue(tmp_path: Path) -> None:
    path = tmp_path / "collections.json"
    path.write_text("not json", encoding="utf-8")
    with pytest.raises(ValueError, match=r"^collections\.json: "):
        load_collections(path)
    with pytest.raises(ValueError, match=r"^collections\.json: "):
        load_collections(write(path, [MESSIER | {"entries": [entry()]}], version=3))
    with pytest.raises(ValueError, match=r"^collections\.json: "):
        load_collections(write(path, [MESSIER | {"entries": [entry()]}], version=" "))
    path.write_text(
        json.dumps(
            {"version": "1", "extra": 1, "collections": json.loads(path.read_text())["collections"]}
        ),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match=r"^collections\.json: "):
        load_collections(path)
    path.write_text("[" * 100_000, encoding="utf-8")
    with pytest.raises(ValueError, match=r"^collections\.json: "):
        load_collections(path)
    with pytest.raises(ValueError, match=r"^collections\.json: ") as info:
        load_collections(tmp_path / "missing" / "collections.json")
    assert str(tmp_path) not in str(info.value)  # the base name only, never a server path


# --- the builder ----------------------------------------------------------------------------

COLUMNS = (
    "Name",
    "Type",
    "RA",
    "Dec",
    "Const",
    "MajAx",
    "B-Mag",
    "V-Mag",
    "M",
    "NGC",
    "IC",
    "Identifiers",
    "Common names",
)


_KEYWORD_COLUMNS = {"V_Mag": "V-Mag", "B_Mag": "B-Mag", "Common_names": "Common names"}


def row(name: str, type_: str = "G", **extra: str) -> dict[str, str]:
    """One OpenNGC row at 1 h, +10° in Pisces unless ``extra`` says otherwise."""
    base = dict.fromkeys(COLUMNS, "") | {
        "Name": name,
        "Type": type_,
        "RA": "01:00:00.0",
        "Dec": "+10:00:00",
        "Const": "Psc",
    }
    return base | {_KEYWORD_COLUMNS.get(k, k): v for k, v in extra.items()}


def messier_rows(*special: dict[str, str]) -> list[dict[str, str]]:
    """110 filler galaxies numbered M 1 to M 110, with ``special`` rows put first: the builder
    takes the first usable row for a number, so a special row wins over its filler."""
    return [*special, *(row(f"NGC{9000 + n}", M=f"{n:03d}") for n in range(1, 111))]


def by_designation(entries: list[dict[str, object]]) -> dict[str, dict[str, object]]:
    return {str(e["designation"]): e for e in entries}


def test_messier_entry_takes_its_fields_from_openngc() -> None:
    crab = row(
        "NGC1952",
        "SNR",
        RA="05:34:31.97",
        Dec="+22:00:52.1",
        Const="Tau",
        MajAx="8.00",
        V_Mag="8.40",
        M="001",
        Common_names="Crab Nebula,Taurus A",
    )
    entries = messier_entries(messier_rows(crab))
    assert [e["designation"] for e in entries] == [f"M {n}" for n in range(1, 111)]
    assert entries[0] == {
        "designation": "M 1",
        "name": "Crab Nebula",
        "type": "Supernova remnant",
        "constellation": "Tau",
        "ra": 83.6332,
        "dec": 22.0145,
        "size_arcmin": 8.0,
        "magnitude": 8.4,
    }
    # A filler row has no name, size or magnitude: the keys are absent, not null.
    assert entries[1] == {
        "designation": "M 2",
        "type": "Galaxy",
        "constellation": "Psc",
        "ra": 15.0,
        "dec": 10.0,
    }


def test_m102_is_ngc_5866_and_the_duplicate_row_is_never_a_source() -> None:
    rows = [r for r in messier_rows() if r["M"] != "102"]
    rows += [row("M102", "Dup", M="101", Const="UMa"), row("NGC5866", Const="Dra")]
    assert by_designation(messier_entries(rows))["M 102"]["constellation"] == "Dra"


def test_a_duplicate_row_listed_before_the_real_one_is_passed_over() -> None:
    rows = messier_rows(row("NGC5000", "Dup", M="007", Const="Leo"))
    assert by_designation(messier_entries(rows))["M 7"]["constellation"] == "Psc"


def test_m40_and_m45_come_from_the_addendum() -> None:
    m40 = row("M040", "**", M="040", V_Mag="8.00")
    m45 = row("Mel022", "OCl", M="045", MajAx="150.00", Common_names="Pleiades")
    got = by_designation(messier_entries(messier_rows(m40, m45)))
    assert got["M 40"]["type"] == "Double star" and "size_arcmin" not in got["M 40"]
    assert got["M 45"]["name"] == "Pleiades" and got["M 45"]["size_arcmin"] == 150.0


def test_serpens_halves_are_written_ser() -> None:
    rows = messier_rows(
        row("NGC5904", "GCl", M="005", Const="Se1"), row("NGC6611", "Neb", M="016", Const="Se2")
    )
    got = by_designation(messier_entries(rows))
    assert got["M 5"]["constellation"] == "Ser" and got["M 16"]["constellation"] == "Ser"


def test_magnitude_falls_back_to_b_when_v_is_missing() -> None:
    rows = messier_rows(
        row("NGC0001", M="003", B_Mag="9.26"), row("NGC0002", M="004", B_Mag="9.0", V_Mag="8.44")
    )
    got = by_designation(messier_entries(rows))
    assert got["M 3"]["magnitude"] == 9.3 and got["M 4"]["magnitude"] == 8.4
    # ... and says so, so the card can mark it (#311); a visual magnitude carries no band.
    assert got["M 3"]["magnitude_band"] == "B" and "magnitude_band" not in got["M 4"]


def test_an_override_replaces_openngc_magnitude_and_size_and_is_visual() -> None:
    """#311: M 20's V of 8.5 is two magnitudes fainter than its own B; M 22 has neither."""
    rows = messier_rows(
        row("NGC0001", M="020", B_Mag="6.3", V_Mag="8.5"),
        row("NGC0002", M="022", MajAx="12.6"),
        row("NGC0003", M="035", B_Mag="5.6"),
        row("NGC0004", M="016", MajAx="120.00", V_Mag="6.0"),
        row("NGC0005", M="073"),
    )
    got = by_designation(messier_entries(rows))
    assert got["M 20"]["magnitude"] == MAGNITUDE_OVERRIDES["M 20"] == 6.3
    assert got["M 22"]["magnitude"] == 5.1 and got["M 22"]["size_arcmin"] == 12.6
    assert got["M 35"]["magnitude"] == 5.3 and "magnitude_band" not in got["M 35"]
    assert got["M 16"]["size_arcmin"] == SIZE_OVERRIDES["M 16"] == 70.0
    assert got["M 16"]["magnitude"] == 6.0
    assert got["M 73"]["size_arcmin"] == 2.8


def test_every_value_override_is_a_shipped_messier_or_caldwell_value() -> None:
    """A mistyped key would otherwise do nothing, silently; and the shipped file is a build."""
    shipped = {e.designation: e for c in collections().collections[:2] for e in c.entries}
    assert {k: shipped[k].magnitude for k in MAGNITUDE_OVERRIDES} == MAGNITUDE_OVERRIDES
    assert all(shipped[k].magnitude_band is None for k in MAGNITUDE_OVERRIDES)
    assert {k: shipped[k].size_arcmin for k in SIZE_OVERRIDES} == SIZE_OVERRIDES


def test_shipped_magnitudes_are_plausible_and_blue_ones_are_marked() -> None:
    """Every Messier and Caldwell entry but the two with no brightness to give (a variable
    nebula, a dark one) has a magnitude a small telescope could mean, and the blue ones are
    exactly the nebulae and galaxies OpenNGC has no visual figure for."""
    messier, caldwell = collections().collections[:2]
    entries = [*messier.entries, *caldwell.entries]
    assert [e.designation for e in entries if e.magnitude is None] == ["C 68", "C 99"]
    assert all(0.0 <= e.magnitude <= 13.0 for e in entries if e.magnitude is not None)
    blue = [e.designation for e in entries if e.magnitude_band == "B"]
    assert blue == [f"C {n}" for n in (4, 5, 11, 20, 27, 31, 33, 34, 49, 61, 92, 100)]


def test_common_names_get_the_names_builds_two_fixes() -> None:
    rows = messier_rows(
        row("NGC6618", "Neb", M="017", Common_names="omega Nebula,Swan Nebula"),
        row("NGC1977", "Cl+N", M="018", Common_names="the Running Man Nebula"),
    )
    got = by_designation(messier_entries(rows))
    assert got["M 17"]["name"] == "Omega Nebula" and got["M 18"]["name"] == "Running Man Nebula"


def test_a_name_override_replaces_openngc_first_common_name_or_supplies_one() -> None:
    rows = messier_rows(
        row("NGC6705", "OCl", M="011", Common_names="Amas de l'Ecu de Sobieski,Wild Duck Cluster"),
        row("NGC5457", M="101"),
    )
    got = by_designation(messier_entries(rows))
    assert got["M 11"]["name"] == "Wild Duck Cluster"
    assert got["M 101"]["name"] == "Pinwheel Galaxy"


def test_every_name_override_names_a_shipped_entry() -> None:
    """A mistyped key would otherwise do nothing, silently."""
    shipped = {e.designation: e.name for c in collections().collections for e in c.entries}
    assert {k: shipped.get(k) for k in NAME_OVERRIDES} == NAME_OVERRIDES


def test_no_shipped_name_is_an_abbreviation_or_starts_in_lower_case() -> None:
    odd = [
        f"{e.designation}: {e.name}"
        for c in collections().collections
        for e in c.entries
        if e.name
        and (e.name[0].islower() or re.search(r"\b(Sgr|Dor|Tuc|Vel|Nor|Cen|Car)\b", e.name))
    ]
    assert odd == []


def test_a_missing_messier_number_fails_the_build() -> None:
    with pytest.raises(ValueError, match=r"M 7\b"):
        messier_entries([r for r in messier_rows() if r["M"] != "007"])


def test_an_openngc_type_without_a_label_fails_the_build() -> None:
    with pytest.raises(ValueError, match=r"M 9\b.*Nova"):
        messier_entries(messier_rows(row("NGC0009", "Nova", M="009")))


def caldwell_rows(*special: dict[str, str]) -> list[dict[str, str]]:
    return [
        *special,
        *(row(f"NGC{8000 + n}", "OCl", Identifiers=f"C {n:03d}") for n in range(1, 110)),
    ]


def test_caldwell_entry_follows_the_alias_group_and_skips_duplicates() -> None:
    # As OpenNGC has the Rosette's cluster: NGC 2244 is a duplicate of NGC 2239, which is C 50.
    rows = [r for r in caldwell_rows() if r["Identifiers"] != "C 050"]
    rows += [
        row("NGC2244", "Dup", NGC="2239"),
        row("NGC2239", "OCl", Const="Mon", Identifiers="C 050", MajAx="29.00"),
    ]
    entries = caldwell_entries(rows)
    assert [e["designation"] for e in entries] == [f"C {n}" for n in range(1, 110)]
    c50 = by_designation(entries)["C 50"]
    assert (c50["type"], c50["constellation"], c50["size_arcmin"]) == ("Open cluster", "Mon", 29.0)


def test_a_caldwell_object_that_is_its_own_openngc_row_is_found() -> None:
    rows = [r for r in caldwell_rows() if r["Identifiers"] not in ("C 009", "C 014")]
    rows += [
        row(
            "C009",
            "HII",
            Const="Cep",
            MajAx="50.00",
            Identifiers="LBN 529",
            Common_names="Cave Nebula",
        ),
        row(
            "C014", "*Ass", Const="Per", MajAx="50.00", Common_names="Double Cluster,h & chi Persei"
        ),
    ]
    got = by_designation(caldwell_entries(rows))
    assert (got["C 9"]["name"], got["C 9"]["type"]) == ("Cave Nebula", "Emission nebula")
    # OpenNGC types the Double Cluster a stellar association; on a card it is an open cluster.
    assert (got["C 14"]["name"], got["C 14"]["type"]) == ("Double Cluster", "Open cluster")


def test_c99_takes_its_size_from_the_supplement() -> None:
    rows = [r for r in caldwell_rows() if r["Identifiers"] != "C 099"]
    rows.append(row("C099", "DrkN", Const="Cru", Common_names="Coalsack Nebula"))
    c99 = by_designation(caldwell_entries(rows))["C 99"]
    assert (c99["type"], c99["size_arcmin"]) == ("Dark nebula", 420.0)


def test_an_entry_with_a_supplement_row_takes_that_rows_position() -> None:
    """The card and the object a solve reports must name one place. OpenNGC puts the Coalsack at
    its western edge; the supplement keeps the cloud's centre, and the entry follows it."""
    rows = [r for r in caldwell_rows() if r["Identifiers"] != "C 099"]
    rows.append(
        row(
            "C099",
            "DrkN",
            RA="12:31:19.0",
            Dec="-63:44:36",
            Const="Cru",
            Common_names="Coalsack Nebula",
        )
    )
    c99 = by_designation(caldwell_entries(rows))["C 99"]
    assert (c99["ra"], c99["dec"]) == (192.5, -62.5)


def test_a_missing_caldwell_number_fails_the_build() -> None:
    with pytest.raises(ValueError, match=r"C 12\b"):
        caldwell_entries([r for r in caldwell_rows() if r["Identifiers"] != "C 012"])


def obj(
    name: str, ra: float, dec: float, radius: float, type_: str, *more: str
) -> dict[str, object]:
    return {"names": [name, *more], "ra": ra, "dec": dec, "radius_arcmin": radius, "type": type_}


def test_sharpless_entry_takes_position_from_objects_and_size_from_the_table() -> None:
    objects = [
        obj("Sh2-101", 300.0, 35.3, 10.0, "sharpless", "LBN 168"),
        obj("PGC 1", 10.0, 10.0, 1.0, "pgc"),
        obj("LBN 5", 20.0, 20.0, 1.0, "lbn", "Sh2-999"),  # a cross-name is not an entry
    ]
    entries = positional_entries(objects, "sharpless", {"101": 20.0})
    assert entries == [
        {
            "designation": "Sh2-101",
            "type": "Emission nebula",
            "constellation": "Cyg",
            "ra": 300.0,
            "dec": 35.3,
            "size_arcmin": 20.0,
        }
    ]


def test_a_real_ten_arcminute_object_keeps_its_size_and_an_unsized_one_has_none() -> None:
    # Both rows carry the catalogue's 5′ radius: one measured, one the default for "no size".
    objects = [
        obj("Sh2-7", 240.0, -20.0, 5.0, "sharpless"),
        obj("Sh2-8", 250.0, -30.0, 5.0, "sharpless"),
    ]
    seven, eight = positional_entries(objects, "sharpless", {"7": 10.0})
    assert seven["size_arcmin"] == 10.0
    assert "size_arcmin" not in eight


def test_barnard_entries_are_dark_nebulae_in_number_then_suffix_order() -> None:
    objects = [
        obj("B 45", 255.0, -22.0, 5.0, "barnard"),
        obj("B 44a", 250.5, -24.0, 2.5, "barnard"),
        obj("B 5", 56.0, 32.9, 30.0, "barnard"),
        obj("B 44", 250.0, -24.0, 17.5, "barnard"),
    ]
    entries = positional_entries(objects, "barnard", {"44": 35.0, "44a": 5.0})
    assert [e["designation"] for e in entries] == ["B 5", "B 44", "B 44a", "B 45"]
    assert {e["type"] for e in entries} == {"Dark nebula"}
    assert [e.get("size_arcmin") for e in entries] == [None, 35.0, 5.0, None]


def test_sharpless_and_barnard_get_a_computed_constellation() -> None:
    (orion,) = positional_entries([obj("Sh2-281", 83.8, -5.4, 30.0, "sharpless")], "sharpless", {})
    assert orion["constellation"] == "Ori"


# --- the shipped file -----------------------------------------------------------------------


def test_the_shipped_collections_have_the_agreed_sizes_and_order() -> None:
    cols = collections()
    assert cols.version
    assert [(c.key, c.title, len(c.entries)) for c in cols.collections] == [
        ("messier", "Messier", 110),
        ("caldwell", "Caldwell", 109),
        ("sharpless", "Sharpless", 313),
        ("barnard", "Barnard", 349),
    ]
    assert [e.designation for e in cols.collections[0].entries] == [f"M {i}" for i in range(1, 111)]
    assert [e.designation for e in cols.collections[1].entries] == [f"C {i}" for i in range(1, 110)]
    assert cols.collections[2].entries[0].designation == "Sh2-1"
    assert cols.collections[3].entries[0].designation == "B 1"


def test_every_shipped_entry_has_a_constellation_and_a_known_type() -> None:
    labels = set(TYPE_LABELS.values())
    for c in collections().collections:
        for e in c.entries:
            assert e.constellation and e.type in labels, e.designation


def test_the_shipped_landmarks_read_as_expected() -> None:
    messier, caldwell, sharpless, barnard = (
        {e.designation: e for e in c.entries} for c in collections().collections
    )
    assert messier["M 42"].name == "Orion Nebula"
    assert (messier["M 11"].name, messier["M 17"].name) == ("Wild Duck Cluster", "Omega Nebula")
    assert (messier["M 87"].name, caldwell["C 103"].name) == ("Virgo A", "Tarantula Nebula")
    assert (messier["M 102"].constellation, messier["M 102"].type) == ("Dra", "Galaxy")
    assert messier["M 40"].type == "Double star" and messier["M 40"].size_arcmin is None
    assert messier["M 5"].constellation == "Ser"
    assert caldwell["C 14"].type == "Open cluster"
    assert caldwell["C 99"].size_arcmin == 420.0
    assert (caldwell["C 99"].ra, caldwell["C 99"].dec) == (192.5, -62.5)
    assert sharpless["Sh2-281"].constellation == "Ori" and sharpless["Sh2-281"].magnitude is None
    assert barnard["B 33"].type == "Dark nebula" and barnard["B 33"].constellation == "Ori"


def test_computed_constellations_agree_with_openngc_for_messier_and_caldwell() -> None:
    """The boundary lookup is only used for Sharpless and Barnard; the two lists whose source
    names a constellation check it: 219 positions, the lookup and OpenNGC must agree on all."""
    for c in collections().collections[:2]:
        for e in c.entries:
            assert constellation_of(e.ra, e.dec) == e.constellation, e.designation


def test_shipped_positions_are_the_position_catalogues() -> None:
    """collections.json is rebuilt after objects.json; a stale file shows a card position that
    differs from where a solve reports the object."""
    rows = {o.names[0]: o for o in objects_catalog().objects}
    checked = 0
    for c in collections().collections:
        for e in c.entries:
            row = rows.get(e.designation)
            if row is None or (
                c.key in ("messier", "caldwell") and e.designation not in SUPPLEMENT_NAMES
            ):
                continue
            assert (e.ra, e.dec) == (round(row.ra, 4) % 360.0, round(row.dec, 4)), e.designation
            checked += 1
    assert checked == 313 + 349 + 5
    sizes = {e.designation: e.size_arcmin for c in collections().collections for e in c.entries}
    assert [sizes[n] for n in ("M 45", "C 14", "C 41", "C 99")] == [150.0, 50.0, 329.0, 420.0]


TABLE = "#c\n\nSh2\tDiam\n \tarcmin\n---\t---\n101\t 20\n101\t 30\n102\t\n"


def test_diameters_take_the_largest_and_skip_a_blank_cell() -> None:
    assert diameters_from(TABLE, "Sh2") == {"101": 30.0}


@pytest.mark.parametrize(
    "table",
    [
        "<html>Service unavailable</html>",
        TABLE.replace("Diam", "Diameter"),
        TABLE.replace("Sh2", "S"),
    ],
)
def test_a_diameter_table_that_is_empty_or_lost_a_column_fails_the_build(table: str) -> None:
    with pytest.raises(ValueError, match="Sh2"):
        diameters_from(table, "Sh2")


def test_a_right_ascension_that_rounds_to_360_wraps_to_zero() -> None:
    near = {
        "names": ["Sh2-1"],
        "ra": 359.99996,
        "dec": 10.0,
        "radius_arcmin": 5.0,
        "type": "sharpless",
    }
    assert positional_entries([near], "sharpless", {})[0]["ra"] == 0.0


def test_every_sharpless_and_barnard_designation_is_in_the_position_catalogue() -> None:
    names = {n for o in objects_catalog().objects for n in o.names}
    for c in collections().collections[2:]:
        assert {e.designation for e in c.entries} <= names


def test_every_collection_entry_can_be_reported_by_a_solve() -> None:
    """The point of #302's data work: no entry is unreachable. An entry is reachable when the
    names table knows its designation (a solve reports the NGC/IC object and the lookup adds the
    alias) or the position catalogue carries it. M 45's aliases (Mel 22, Pleiades) are no help:
    nova reports neither, so only the supplement row makes it reachable."""
    positional = {n for o in objects_catalog().objects for n in o.names}
    for c in collections().collections:
        for e in c.entries:
            names = [e.designation, *aliases_for(e.designation)]
            assert any(n in positional or n.startswith(("NGC ", "IC ")) for n in names), (
                e.designation
            )


# --- build() and main(), end to end (#310) ---------------------------------------------------


def shipped_objects() -> list[dict[str, object]]:
    raw: list[dict[str, object]] = json.loads(builder.OBJECTS.read_text(encoding="utf-8"))[
        "objects"
    ]
    return raw


def test_build_returns_the_four_collections_and_refuses_a_short_one() -> None:
    rows = [*messier_rows(), *caldwell_rows()]
    objects = shipped_objects()
    built = builder.build(rows, objects, {"sharpless": {}, "barnard": {}})
    assert [(c["key"], c["title"], len(c["entries"])) for c in built] == [  # type: ignore[arg-type]
        ("messier", "Messier", 110),
        ("caldwell", "Caldwell", 109),
        ("sharpless", "Sharpless", 313),
        ("barnard", "Barnard", 349),
    ]
    # A position catalogue that lost a row: the list would be one short, silently.
    without = [o for o in objects if o["names"] != ["Sh2-2"] and "Sh2-2" not in o["names"]]  # type: ignore[operator]
    with pytest.raises(ValueError, match=r"^sharpless: 312 entries, expected 313$"):
        builder.build(rows, without, {"sharpless": {}, "barnard": {}})


def tsv(column: str, rows: list[tuple[str, str]]) -> str:
    lines = ["#c", "", f"{column}\tDiam", " \tarcmin", "---\t---", *(f"{n}\t{d}" for n, d in rows)]
    return "\n".join(lines) + "\n"


def test_main_builds_a_loadable_file_from_a_source_directory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """`--from DIR` end to end: the four source files in, a file the app's loader accepts out,
    without the network and without touching the shipped file."""
    source = tmp_path / "source"
    source.mkdir()
    rows = [*messier_rows(), *caldwell_rows()]
    header = ";".join(COLUMNS)
    body = "\n".join(";".join(r.get(c, "") for c in COLUMNS) for r in rows)
    (source / "NGC.csv").write_text(f"{header}\n{body}\n", encoding="utf-8")
    (source / "addendum.csv").write_text(f"{header}\n", encoding="utf-8")
    (source / "sharpless.tsv").write_text(tsv("Sh2", [("1", "150"), ("2", "60")]), encoding="utf-8")
    (source / "barnard.tsv").write_text(tsv("Barn", [("1", "30"), ("2", "")]), encoding="utf-8")
    out = tmp_path / "collections.json"
    monkeypatch.setattr(builder, "OUT", out)
    shipped = builder.OBJECTS.read_bytes()

    assert builder.main(["--from", str(source), "--version", "2026-01-02"]) == 0

    loaded = load_collections(out)
    assert loaded.version == "2026-01-02"
    assert [len(c.entries) for c in loaded.collections] == [110, 109, 313, 349]
    sizes = {e.designation: e.size_arcmin for c in loaded.collections[2:] for e in c.entries}
    assert (sizes["Sh2-1"], sizes["Sh2-2"], sizes["Sh2-3"]) == (150.0, 60.0, None)
    assert (sizes["B 1"], sizes["B 2"]) == (30.0, None)
    assert "wrote collections.json (version 2026-01-02): messier 110" in capsys.readouterr().out
    assert builder.OBJECTS.read_bytes() == shipped


def test_main_fails_on_a_diameter_table_that_is_an_error_page(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name in ("sharpless", "barnard"):
        (tmp_path / f"{name}.tsv").write_text("<html>Page unavailable</html>", encoding="utf-8")
    out = tmp_path / "collections.json"
    monkeypatch.setattr(builder, "OUT", out)
    with pytest.raises(ValueError, match="Sh2 table"):
        builder.main(["--from", str(tmp_path), "--version", "2026-01-02"])
    assert not out.exists()


def test_a_failed_openngc_download_ends_the_build_in_one_plain_line(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from scripts import build_names_catalog as names_build
    from scripts import build_objects_catalog as objects_build

    def down(url: str) -> str:
        raise TimeoutError("timed out")

    written: list[str] = []
    monkeypatch.setattr(objects_build, "fetch", lambda name: "")  # VizieR answered
    monkeypatch.setattr(builder, "diameters_from", lambda text, prefix: {})
    monkeypatch.setattr(names_build, "_download", down)
    monkeypatch.setattr(Path, "write_text", lambda self, *a, **k: written.append(self.name))

    assert objects_build.run(builder.main, []) == 1
    err = capsys.readouterr().err
    assert err.startswith("error: could not download NGC.csv from OpenNGC")
    assert "Traceback" not in err and err.count("\n") == 1
    assert written == []  # the shipped file is untouched
