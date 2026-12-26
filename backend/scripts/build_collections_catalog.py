"""Build app/catalog/collections.json: the Catalogues section's four entry lists (#302).

Usage (from backend/):  python -m scripts.build_collections_catalog [--from DIR] [--version YYYY-MM-DD]

Messier and Caldwell come from OpenNGC (``NGC.csv``, ``addendum.csv``); Sharpless and Barnard
from the shipped ``objects.json`` (membership and position, so the two files cannot disagree)
and from the CDS tables' own diameter column (``objects.json`` cannot tell a measured 5′ radius
from its 5′ default). With ``--from DIR`` the four source files are read from ``DIR``
(``NGC.csv``, ``addendum.csv``, ``sharpless.tsv``, ``barnard.tsv``) instead of the network.
Run it after ``build_names_catalog`` or ``build_objects_catalog`` changed their output.
"""

from __future__ import annotations

import datetime as dt
import json
import re
import sys
from collections.abc import Iterable
from pathlib import Path

from app.catalog import STAR_SOURCES
from app.catalog.collections import load_collections
from scripts import build_names_catalog as names_build
from scripts import build_objects_catalog as objects_build
from scripts.constellations import constellation_of

CATALOG_DIR = Path(__file__).resolve().parent.parent / "app" / "catalog"
OUT = CATALOG_DIR / "collections.json"
OBJECTS = CATALOG_DIR / "objects.json"

Entry = dict[str, object]

#: Key, title, number of entries: fixed by the catalogues themselves, and checked on every build
#: so a source that lost a row cannot quietly shorten a list.
COLLECTIONS: tuple[tuple[str, str, int], ...] = (
    ("messier", "Messier", 110),
    ("caldwell", "Caldwell", 109),
    ("sharpless", "Sharpless", 313),
    ("barnard", "Barnard", 349),
)

#: OpenNGC's Type column as a card prints it.
TYPE_LABELS: dict[str, str] = {
    "G": "Galaxy",
    "GPair": "Galaxy pair",
    "GTrpl": "Galaxy group",
    "GGroup": "Galaxy group",
    "OCl": "Open cluster",
    "GCl": "Globular cluster",
    "PN": "Planetary nebula",
    "HII": "Emission nebula",
    "EmN": "Emission nebula",
    "RfN": "Reflection nebula",
    "Neb": "Nebula",
    "Cl+N": "Cluster with nebula",
    "SNR": "Supernova remnant",
    "DrkN": "Dark nebula",
    "**": "Double star",
    "*Ass": "Star cloud",
    "Other": "Asterism",
}
#: OpenNGC types the Double Cluster a stellar association ("*Ass", a star cloud such as M 24).
TYPE_OVERRIDES: dict[str, str] = {"C 14": "Open cluster"}
#: Card names OpenNGC's first common name gets wrong for a reader: a French or little-used name
#: listed first, an abbreviated star name, or no name at all for an object everyone knows by one.
#: Cards only: the label names in names.json are ranked by their own rules (SPEC § 7).
NAME_OVERRIDES: dict[str, str] = {
    "M 11": "Wild Duck Cluster",
    "M 17": "Omega Nebula",
    "M 24": "Sagittarius Star Cloud",
    "M 42": "Orion Nebula",
    "M 43": "De Mairan's Nebula",
    "M 44": "Beehive Cluster",
    "M 76": "Little Dumbbell Nebula",
    "M 87": "Virgo A",
    "M 101": "Pinwheel Galaxy",
    "C 2": "Bow-Tie Nebula",
    "C 22": "Blue Snowball Nebula",
    "C 34": "Western Veil",
    "C 46": "Hubble's Variable Nebula",
    "C 59": "Ghost of Jupiter",
    "C 65": "Sculptor Galaxy",
    "C 85": "Omicron Velorum Cluster",
    "C 89": "S Normae Cluster",
    "C 94": "Jewel Box",
    "C 100": "Lambda Centauri Nebula",
    "C 102": "Southern Pleiades",
    "C 103": "Tarantula Nebula",
    "C 106": "47 Tucanae",
}
#: Visual magnitudes where OpenNGC has none or one that is plainly wrong (#311): a V fainter than
#: its own B by magnitudes (Sculptor Galaxy 11.1, Trifid 8.5), or far from every published
#: figure (Omega Centauri 5.3, NGC 6882 14.1). Messier values are the SEDS Messier catalogue's,
#: Caldwell values the Caldwell list's, both as tabulated on Wikipedia's "Messier object" and
#: "Caldwell catalogue" pages (read 2026-12-05). Entries where the lists and OpenNGC merely
#: differ by taste (planetary nebulae, the nebulae with a B magnitude only) are left alone.
#: C 37 (NGC 6885, OpenNGC's row NGC 6882) was checked against a second source (#327): the SEDS
#: NGC database also gives 6 (read 2026-12-25). Figures of 5.7 to 6.0 count the foreground star
#: 20 Vulpeculae the cluster surrounds; the 8.1 some references give is the cluster without it.
#: The card keeps the list's own figure, as every other Caldwell override does.
MAGNITUDE_OVERRIDES: dict[str, float] = {
    # OpenNGC has no magnitude
    "M 22": 5.1,
    "M 35": 5.3,
    "M 62": 6.5,
    "M 69": 7.6,
    "M 70": 7.9,
    "M 71": 8.2,
    "M 107": 7.9,
    "C 9": 7.7,
    "C 14": 4.0,
    "C 41": 0.5,
    "C 47": 8.9,
    "C 64": 4.1,
    "C 66": 10.2,
    "C 73": 7.3,
    "C 78": 6.6,
    "C 79": 6.8,
    "C 81": 8.2,
    "C 82": 5.2,
    "C 84": 7.6,
    "C 94": 4.2,
    "C 102": 1.9,
    "C 105": 7.4,
    "C 107": 9.3,
    # OpenNGC's value is wrong
    "M 10": 6.6,  # 5.0
    "M 14": 7.6,  # 5.7
    "M 17": 6.0,  # 7.0, a magnitude fainter than its own B
    "M 19": 6.8,  # 5.6
    "M 20": 6.3,  # 8.5, against a B of 6.3
    "C 37": 6.0,  # 14.1; confirmed against SEDS, see above
    "C 38": 9.6,  # 10.9, fainter than its own B
    "C 65": 7.1,  # 11.1, against a B of 7.9
    "C 80": 3.7,  # 5.3
    "C 83": 9.0,  # 11.9, against a B of 9.3
    "C 108": 7.8,  # 9.8
}
#: Sizes in arcminutes where OpenNGC has none or the wrong one (#311), from the same Messier
#: table: OpenNGC gives the Eagle Nebula 120′ and M 108 half its length, and no size for M 73.
SIZE_OVERRIDES: dict[str, float] = {"M 16": 70.0, "M 73": 2.8, "M 108": 8.7}
#: The type of every entry taken from objects.json, by its source.
POSITIONAL_TYPES: dict[str, str] = {"sharpless": "Emission nebula", "barnard": "Dark nebula"}

_UNUSABLE = frozenset({"Dup", "NonEx"})
_SERPENS = {"Se1": "Ser", "Se2": "Ser"}  # OpenNGC splits Serpens into Caput and Cauda
_NUMBER = re.compile(r"(\d+)([a-z]?)$")


def _degrees(ra: str, dec: str) -> tuple[float, float]:
    """OpenNGC's ``hh:mm:ss.s`` and ``±dd:mm:ss.s`` as J2000 degrees, four decimals."""
    h, m, s = (float(part) for part in ra.split(":"))
    sign = -1.0 if dec.startswith("-") else 1.0
    d, dm, ds = (float(part) for part in dec.lstrip("+-").split(":"))
    return round((h + m / 60 + s / 3600) * 15, 4) % 360.0, round(
        sign * (d + dm / 60 + ds / 3600), 4
    )


def _usable(row: dict[str, str]) -> bool:
    return row["Type"] not in _UNUSABLE and row["Name"] not in names_build.SKIPPED_ROWS


def _supplement_row(designation: str) -> dict[str, object] | None:
    """The position catalogue's supplement row for this designation, if it has one."""
    for supplement in objects_build.SUPPLEMENT:
        names = supplement["names"]
        assert isinstance(names, list)
        if designation in names:
            return supplement
    return None


def _supplement_size(supplement: dict[str, object] | None) -> float | None:
    """Twice the radius of the supplement row, for an entry OpenNGC gives no size (the
    Coalsack). A star's radius only marks the point (M 40) and is no size."""
    if supplement is None or supplement["type"] in STAR_SOURCES:
        return None
    radius = supplement["radius_arcmin"]
    assert isinstance(radius, float)
    return radius * 2


def _numbered(prefix: str, key: str, by_number: dict[int, dict[str, str]]) -> list[Entry]:
    """``prefix 1`` to the catalogue's last number, in order; a number no row carries fails."""
    count = next(n for k, _, n in COLLECTIONS if k == key)
    for n in range(1, count + 1):
        if n not in by_number:
            raise ValueError(f"{prefix} {n}: no usable OpenNGC row carries this number")
    return [_openngc_entry(f"{prefix} {n}", by_number[n]) for n in range(1, count + 1)]


def _openngc_entry(designation: str, row: dict[str, str]) -> Entry:
    label = TYPE_OVERRIDES.get(designation) or TYPE_LABELS.get(row["Type"])
    if label is None:
        raise ValueError(f"{designation}: OpenNGC type {row['Type']!r} has no label")
    if not row["RA"] or not row["Dec"]:
        raise ValueError(f"{designation}: OpenNGC row {row['Name']} has no position")
    ra, dec = _degrees(row["RA"], row["Dec"])
    supplement = _supplement_row(designation)
    if supplement is not None:
        # The card shows where a solve reports the object: the supplement row's position, which
        # is OpenNGC's own except for the Coalsack (see build_objects_catalog.SUPPLEMENT).
        ra, dec = round(float(supplement["ra"]), 4), round(float(supplement["dec"]), 4)  # type: ignore[arg-type]
    entry: Entry = {"designation": designation}
    common = row["Common names"].split(",")[0].strip().removeprefix("the ")
    name = NAME_OVERRIDES.get(designation) or names_build.COMMON_NAME_FIXES.get(common, common)
    if name:
        entry["name"] = name
    entry["type"] = label
    const = row["Const"].strip()
    entry["constellation"] = _SERPENS.get(const, const) if const else constellation_of(ra, dec)
    entry["ra"], entry["dec"] = ra, dec
    size = SIZE_OVERRIDES.get(designation) or (
        float(row["MajAx"]) if row["MajAx"] else _supplement_size(supplement)
    )
    if size is not None and size > 0:
        entry["size_arcmin"] = size
    if designation in MAGNITUDE_OVERRIDES:
        entry["magnitude"] = MAGNITUDE_OVERRIDES[designation]
    elif row["V-Mag"]:
        entry["magnitude"] = round(float(row["V-Mag"]), 1)
    elif row["B-Mag"]:
        # A blue magnitude where OpenNGC has no visual one: the card says so (#311).
        entry["magnitude"] = round(float(row["B-Mag"]), 1)
        entry["magnitude_band"] = "B"
    return entry


def messier_entries(rows: list[dict[str, str]]) -> list[Entry]:
    """M 1 to M 110, each from the first usable OpenNGC row that carries the number: its ``M``
    column, or the names build's ``EXTRA_MESSIER`` (M 102 is NGC 5866)."""
    by_number: dict[int, dict[str, str]] = {}
    for row in rows:
        if not _usable(row):
            continue
        number = names_build.EXTRA_MESSIER.get(row["Name"]) or (int(row["M"]) if row["M"] else None)
        if number is not None:
            by_number.setdefault(number, row)
    return _numbered("M", "messier", by_number)


def caldwell_entries(rows: list[dict[str, str]]) -> list[Entry]:
    """C 1 to C 109. OpenNGC has no Caldwell column: the number is an identifier of the row (or
    the row's own name, for the few objects with no NGC or IC number), which is what the names
    build's alias groups hold. An entry is the first usable row its group names."""
    by_name = {names_build.pretty(row["Name"]): row for row in rows}
    groups, _ = names_build.build(rows)
    by_number: dict[int, dict[str, str]] = {}
    for group in groups:
        for member in group:
            m = re.fullmatch(r"C (\d+)", member)
            if m is None or int(m.group(1)) in by_number:
                continue
            row = next((by_name[n] for n in group if n in by_name and _usable(by_name[n])), None)
            if row is not None:
                by_number[int(m.group(1))] = row
    return _numbered("C", "caldwell", by_number)


def _order(designation: str) -> tuple[int, str]:
    m = _NUMBER.search(designation)
    if m is None:
        raise ValueError(f"{designation}: no catalogue number to order by")
    return int(m.group(1)), m.group(2)


def positional_entries(
    objects: Iterable[dict[str, object]], source: str, diameters: dict[str, float]
) -> list[Entry]:
    """One entry per ``objects.json`` row of ``source``, named by the row's first name and
    ordered by number then suffix. ``diameters`` maps the catalogue number as text (``"101"``,
    ``"44a"``) to the source table's diameter in arcminutes; a number it lacks has no size."""
    entries: list[Entry] = []
    for obj in objects:
        if obj["type"] != source:
            continue
        names = obj["names"]
        assert isinstance(names, list)
        designation = str(names[0])
        # 359.99996° rounds to 360.0, which is off the sphere for every reader: wrap it.
        ra, dec = round(float(obj["ra"]), 4) % 360.0, round(float(obj["dec"]), 4)  # type: ignore[arg-type]
        entry: Entry = {
            "designation": designation,
            "type": POSITIONAL_TYPES[source],
            "constellation": constellation_of(ra, dec),
            "ra": ra,
            "dec": dec,
        }
        number, suffix = _order(designation)
        size = diameters.get(f"{number}{suffix}")
        if size is not None and size > 0:
            entry["size_arcmin"] = size
        entries.append(entry)
    return sorted(entries, key=lambda e: _order(str(e["designation"])))


def diameters_from(table: str, column: str) -> dict[str, float]:
    """Catalogue number (as text) to the largest positive ``Diam`` a CDS table gives it. A blank
    cell is an object the catalogue gives no size (57 Barnard objects); a table with no rows, or
    without either column, is an error page or a changed table and fails the build."""
    rows = objects_build.parse_tsv(table)
    if not rows or column not in rows[0] or "Diam" not in rows[0]:
        raise ValueError(f"the {column} table has no rows or lacks its {column} or Diam column")
    out: dict[str, float] = {}
    for row in rows:
        number = row[column].strip()
        try:
            diameter = float(row["Diam"])
        except ValueError:
            continue
        if number and diameter > 0:
            out[number] = max(diameter, out.get(number, 0.0))
    return out


def build(
    openngc_rows: list[dict[str, str]],
    objects: list[dict[str, object]],
    diameters: dict[str, dict[str, float]],
) -> list[dict[str, object]]:
    """The four collections, in order, each checked against its catalogue's size."""
    entries = {
        "messier": messier_entries(openngc_rows),
        "caldwell": caldwell_entries(openngc_rows),
        "sharpless": positional_entries(objects, "sharpless", diameters["sharpless"]),
        "barnard": positional_entries(objects, "barnard", diameters["barnard"]),
    }
    out: list[dict[str, object]] = []
    for key, title, count in COLLECTIONS:
        if len(entries[key]) != count:
            raise ValueError(f"{key}: {len(entries[key])} entries, expected {count}")
        out.append({"key": key, "title": title, "entries": entries[key]})
    return out


def main(argv: list[str]) -> int:
    source = Path(argv[argv.index("--from") + 1]) if "--from" in argv else None
    version = (
        argv[argv.index("--version") + 1]
        if "--version" in argv
        else dt.datetime.now(dt.UTC).date().isoformat()
    )
    tables = {
        name: (source / f"{name}.tsv").read_text(encoding="utf-8")
        if source is not None
        else objects_build.fetch(name)
        for name in ("sharpless", "barnard")
    }
    diameters = {
        "sharpless": diameters_from(tables["sharpless"], "Sh2"),
        "barnard": diameters_from(tables["barnard"], "Barn"),
    }
    objects = json.loads(OBJECTS.read_text(encoding="utf-8"))["objects"]
    built = build(names_build.load_rows(source), objects, diameters)
    payload = {"version": version, "collections": built}
    OUT.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8"
    )
    loaded = load_collections(OUT)  # what the app does at start: refuse a bad file here
    counts = ", ".join(
        f"{c.key} {len(c.entries)} ({sum(e.size_arcmin is not None for e in c.entries)} sized)"
        for c in loaded.collections
    )
    print(f"wrote {OUT.name} (version {version}): {counts}; {OUT.stat().st_size // 1024} KB")
    return 0


if __name__ == "__main__":
    sys.exit(objects_build.run(main, sys.argv[1:]))
