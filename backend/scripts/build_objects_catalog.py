"""Build app/catalog/objects.json from five CDS VizieR tables (see CDS-ATTRIBUTION.md).

Usage (from backend/):  python scripts/build_objects_catalog.py [--from DIR] [--version YYYY-MM-DD]

Downloads Sharpless (VII/20), Barnard (VII/220A), LDN (VII/7A), LBN (VII/9) and PGC (VII/237,
D25 ≥ 1′) as TSV, or reads ``DIR/<source>.tsv``, and writes ``{"version": ..., "objects":
[{"names", "ra", "dec", "radius_arcmin", "type"}, ...]}``: the objects nova does not annotate,
looked up by position through each image's stored WCS (SPEC § 5.2, #17).
"""

from __future__ import annotations

import datetime as dt
import json
import math
import re
import sys
import urllib.request
from collections.abc import Callable, Iterable
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "app" / "catalog" / "objects.json"
#: VizieR hosts, tried in this order: Strasbourg, then the CfA mirror, which serves the same
#: tables (the rows came out byte-identical while Strasbourg answered 404 in December 2026, #308).
MIRRORS: tuple[str, ...] = ("https://vizier.cds.unistra.fr", "https://vizier.cfa.harvard.edu")
VIZIER = "/viz-bin/asu-tsv"

# Each source's path and query on a VizieR host. J2000 degrees come from VizieR's computed
# columns (_RAJ2000/_DEJ2000), so the 1900 and 1950 epochs of the older lists never reach this
# code.
QUERIES: dict[str, str] = {
    "sharpless": f"{VIZIER}?-source=VII/20&-out.max=unlimited&-out=Sh2,Diam&-out.add=_RAJ2000,_DEJ2000",
    "barnard": f"{VIZIER}?-source=VII/220A&-out.max=unlimited&-out=Barn,Diam&-out.add=_RAJ2000,_DEJ2000",
    "ldn": f"{VIZIER}?-source=VII/7A&-out.max=unlimited&-out=LDN,Area&-out.add=_RAJ2000,_DEJ2000",
    "lbn": f"{VIZIER}?-source=VII/9&-out.max=unlimited&-out=Seq,Diam1,Diam2,Name&-out.add=_RAJ2000,_DEJ2000",
    # logD25 is log10 of D25 in 0.1 arcmin: 1.0 is a one-arcminute galaxy. The cut is server-side.
    "pgc": f"{VIZIER}?-source=VII/237&-out.max=unlimited&-out=PGC,logD25,ANames&-out.add=_RAJ2000,_DEJ2000&logD25=>=1.0",
}

# A Barnard or LBN row without a size still marks a real object; a modest default keeps it
# listed (and, at 5′, below the default-enabled threshold on most fields).
DEFAULT_RADIUS_ARCMIN = 5.0

# The supplement (#302): Messier and Caldwell objects that neither nova nor the five tables
# report, so that both lists can be completed. Positions (J2000) and the M 45, C 14 and C 41
# sizes are OpenNGC's (addendum.csv rows M040, Mel022, C014, C041; radius is half MajAx), with
# two exceptions. M 40 is the double star Winnecke 4, 52″ apart: 1′ marks the pair. The Coalsack
# (C 99): OpenNGC's position (12h31m, -63°45′) is the cloud's western edge beside Acrux and it
# gives no size, so the row is hand-kept at the cloud's centre, 12h50m, -62°30′, with a 210′
# radius, half the long axis of 7° × 5° (both from Wikipedia's "Coalsack Nebula" infobox, read
# 2026-12-01); a frame aimed at the Coalsack must contain the row's centre to report it.
# C 14 is the Double Cluster: one position between NGC 869 and NGC 884, wide enough for both.
# The type carries each row's kind (see app.catalog.KIND_BY_SOURCE and STAR_SOURCES). One name
# each: the names table adds Mel 22, Pleiades, Hyades and the rest when a hit is enriched.
SUPPLEMENT: tuple[dict[str, object], ...] = (
    {
        "names": ["M 40"],
        "ra": 185.5671,
        "dec": 58.0844,
        "radius_arcmin": 1.0,
        "type": "supplement-star",
    },
    {
        "names": ["M 45"],
        "ra": 56.8692,
        "dec": 24.1053,
        "radius_arcmin": 75.0,
        "type": "supplement-cluster",
    },
    {
        "names": ["C 14"],
        "ra": 35.175,
        "dec": 57.1375,
        "radius_arcmin": 25.0,
        "type": "supplement-cluster",
    },
    {
        "names": ["C 41"],
        "ra": 66.725,
        "dec": 15.8667,
        "radius_arcmin": 164.5,
        "type": "supplement-cluster",
    },
    {
        "names": ["C 99"],
        "ra": 192.5,
        "dec": -62.5,
        "radius_arcmin": 210.0,
        "type": "supplement-dark",
    },
)

# PGC cross-names worth carrying (they are what the merge with nova's objects matches on).
KEEP_CROSS = {"NGC", "IC", "UGC", "ARP"}
_CROSS = re.compile(r"^\(?([A-Za-z]+)0*(\d+[A-Za-z]?)\)?$")
_LBN_SHARPLESS = re.compile(r"^S\s*(\d+)$")

Row = dict[str, object]


def designation(prefix: str, number: str) -> str:
    """``NGC`` + ``7814`` → ``NGC 7814``; ``ARP`` → ``Arp``."""
    prefix = "Arp" if prefix.upper() == "ARP" else prefix.upper()
    return f"{prefix} {number}"


def parse_tsv(text: str) -> list[dict[str, str]]:
    """VizieR's asu-tsv: comments, a blank line, the header, a units line, a dashes line, rows."""
    lines = [ln for ln in text.splitlines() if ln and not ln.startswith("#")]
    if len(lines) < 3:
        return []
    header = [h.strip() for h in lines[0].split("\t")]
    rows: list[dict[str, str]] = []
    for line in lines[3:]:
        cells = [c.strip() for c in line.split("\t")]
        if len(cells) != len(header):
            continue
        rows.append(dict(zip(header, cells, strict=True)))
    return rows


def _number(row: dict[str, str], column: str) -> int | None:
    """The row's catalogue number, or None for the few unnumbered entries (nothing to call
    them, so no object)."""
    text = row.get(column, "").strip()
    return int(text) if text.isdigit() else None


def _position(row: dict[str, str]) -> tuple[float, float]:
    return float(row["_RAJ2000"]), float(row["_DEJ2000"])


def _radius_from_diameter(text: str) -> float:
    try:
        d = float(text)
    except ValueError:
        return DEFAULT_RADIUS_ARCMIN
    return d / 2 if d > 0 else DEFAULT_RADIUS_ARCMIN


def _row(names: list[str], ra: float, dec: float, radius: float, type_: str) -> Row:
    return {"names": names, "ra": ra, "dec": dec, "radius_arcmin": radius, "type": type_}


def rows_from_sharpless(rows: Iterable[dict[str, str]]) -> list[Row]:
    out = []
    for r in rows:
        ra, dec = _position(r)
        n = _number(r, "Sh2")
        if n is None:
            continue
        radius = _radius_from_diameter(r["Diam"])
        out.append(_row([f"Sh2-{n}"], ra, dec, radius, "sharpless"))
    return out


def rows_from_barnard(rows: Iterable[dict[str, str]]) -> list[Row]:
    out = []
    for r in rows:
        ra, dec = _position(r)
        if not r["Barn"].strip():
            continue
        radius = _radius_from_diameter(r["Diam"])
        out.append(_row([f"B {r['Barn'].strip()}"], ra, dec, radius, "barnard"))
    return out


def rows_from_ldn(rows: Iterable[dict[str, str]]) -> list[Row]:
    out = []
    for r in rows:
        ra, dec = _position(r)
        try:
            area = float(r["Area"])
        except ValueError:
            area = 0.0
        radius = math.sqrt(area / math.pi) * 60 if area > 0 else DEFAULT_RADIUS_ARCMIN
        n = _number(r, "LDN")
        if n is None:
            continue
        out.append(_row([f"LDN {n}"], ra, dec, radius, "ldn"))
    return out


def rows_from_lbn(rows: Iterable[dict[str, str]]) -> list[Row]:
    out = []
    for r in rows:
        ra, dec = _position(r)
        diameters = [float(d) for d in (r["Diam1"], r["Diam2"]) if d]
        largest = max(diameters) if diameters else 0.0
        radius = largest / 2 if largest > 0 else DEFAULT_RADIUS_ARCMIN
        n = _number(r, "Seq")
        if n is None:
            continue
        names = [f"LBN {n}"]
        m = _LBN_SHARPLESS.match(r.get("Name", ""))
        if m:
            names.append(f"Sh2-{int(m.group(1))}")
        out.append(_row(names, ra, dec, radius, "lbn"))
    return out


def rows_from_pgc(rows: Iterable[dict[str, str]]) -> list[Row]:
    out = []
    for r in rows:
        ra, dec = _position(r)
        radius = 10 ** float(r["logD25"]) * 0.1 / 2
        n = _number(r, "PGC")
        if n is None:
            continue
        names = [f"PGC {n}"]
        for token in r.get("ANames", "").split():
            m = _CROSS.match(token)
            if m and m.group(1).upper() in KEEP_CROSS:
                name = designation(m.group(1), m.group(2))
                if name not in names:
                    names.append(name)
        out.append(_row(names, ra, dec, radius, "pgc"))
    return out


PARSERS: dict[str, Callable[[Iterable[dict[str, str]]], list[Row]]] = {
    "sharpless": rows_from_sharpless,
    "barnard": rows_from_barnard,
    "ldn": rows_from_ldn,
    "lbn": rows_from_lbn,
    "pgc": rows_from_pgc,
}


def _names(row: Row) -> list[str]:
    names = row["names"]
    assert isinstance(names, list)
    return names


def build(tables: dict[str, str]) -> list[Row]:
    """Every source's rows, then: a row whose own designation (its first name) repeats folds
    into the first one, and an LBN row naming a Sharpless number folds into that Sharpless row;
    a fold merges the names and keeps the larger radius. Only designations fold rows: a
    cross-name such as an Arp number or a shared NGC name belongs to several galaxies, and
    folding on it would turn a pair or a group into one object."""
    rows: list[Row] = []
    for source, parser in PARSERS.items():
        rows.extend(parser(parse_tsv(tables[source])))
    by_designation: dict[str, Row] = {}
    unique: list[Row] = []
    for r in rows:
        names = _names(r)
        existing = next((by_designation[n] for n in names if n in by_designation), None)
        if existing is None:
            by_designation[names[0]] = r
            unique.append(r)
            continue
        # Fold: keep the existing row, take the union of names and the larger radius.
        merged = _names(existing)
        for n in names:
            if n not in merged:
                merged.append(n)
        existing["radius_arcmin"] = max(
            float(existing["radius_arcmin"]),  # type: ignore[arg-type]
            float(r["radius_arcmin"]),  # type: ignore[arg-type]
        )
    # Copies: a fold above edits rows in place, and the constant must survive a second build.
    unique.extend({**row, "names": list(_names(row))} for row in SUPPLEMENT)
    return unique


class FetchError(Exception):
    """A source table could not be downloaded. The message is for the person running the build."""


def _download(url: str) -> str:
    with urllib.request.urlopen(url, timeout=300) as resp:
        return str(resp.read().decode("utf-8"))


def fetch(source: str, download: Callable[[str], str] = _download) -> str:
    """One source's TSV from the first mirror that returns a table. A host that is down, slow
    or answers with an error page (HTTP 404 from Strasbourg, #308; a page with no rows) is
    passed over; when none answers the build stops with every host's reason."""
    failures: list[str] = []
    for mirror in MIRRORS:
        try:
            text = download(mirror + QUERIES[source])
        except (OSError, ValueError) as exc:  # URLError, HTTPError and timeouts are OSErrors
            failures.append(f"{mirror}: {exc}")
            continue
        if parse_tsv(text):
            return text
        failures.append(f"{mirror}: the answer holds no table rows")
    raise FetchError(
        f"could not download the {source} table from VizieR ("
        + "; ".join(failures)
        + "). Try again later, or download the tables by hand and pass --from DIR."
    )


def run(main_: Callable[[list[str]], int], argv: list[str]) -> int:
    """`main_(argv)`, with a failed download as one plain line on stderr and exit status 1."""
    try:
        return main_(argv)
    except FetchError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


def main(argv: list[str]) -> int:
    source_dir = Path(argv[argv.index("--from") + 1]) if "--from" in argv else None
    version = (
        argv[argv.index("--version") + 1]
        if "--version" in argv
        else dt.datetime.now(dt.UTC).date().isoformat()
    )
    tables: dict[str, str] = {}
    for source in PARSERS:
        if source_dir is not None:
            tables[source] = (source_dir / f"{source}.tsv").read_text(encoding="utf-8")
        else:
            tables[source] = fetch(source)
    rows = build(tables)
    payload = {"version": version, "objects": rows}
    OUT.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8"
    )
    sources = [*PARSERS, *dict.fromkeys(str(r["type"]) for r in SUPPLEMENT)]
    counts = {source: sum(1 for r in rows if r["type"] == source) for source in sources}
    print(
        f"wrote {OUT.name} (version {version}): {len(rows)} objects,"
        f" {OUT.stat().st_size // 1024} KB; {counts}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(run(main, sys.argv[1:]))
