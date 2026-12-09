"""Build app/catalog/names.json from OpenNGC (CC BY-SA 4.0).

Usage (from backend/):  python -m scripts.build_names_catalog [--from DIR]

Downloads NGC.csv and addendum.csv from the OpenNGC repository (or reads them from DIR)
and writes ``{"aliases": [...], "kinds": {...}}``: name groups such as
``["NGC 1976", "M 42", ...]`` for every object with an alias worth showing, and the kind
(galaxy / nebula / cluster) of every object whose OpenNGC type has one.
"""

from __future__ import annotations

import csv
import json
import re
import sys
import urllib.request
from collections.abc import Callable
from pathlib import Path

from scripts.build_objects_catalog import FetchError, run

RAW = "https://raw.githubusercontent.com/mattiaverga/OpenNGC/master/database_files/"
FILES = ("NGC.csv", "addendum.csv")
OUT = Path(__file__).resolve().parent.parent / "app" / "catalog" / "names.json"

# Identifier prefixes worth showing on a label (star ids, survey ids and galaxy catalogues
# such as PGC/UGC/MCG/2MASX/IRAS/LEDA/MWSC are deliberately left out).
KEEP_PREFIXES = {
    "C",
    "Cr",
    "Mel",
    "Tr",
    "Sh2",
    "Sh",
    "LBN",
    "LDN",
    "B",
    "vdB",
    "Ced",
    "RCW",
    "Gum",
    "Abell",
    "Arp",
    "Stock",
    "King",
    "Berkeley",
    "Be",
    "Ru",
    "Pismis",
    "Westerlund",
    "Basel",
    "Haffner",
    "Bochum",
    "Czernik",
    "Dolidze",
    "Roslund",
    "Harvard",
    "Hickson",
    "HCG",
    "Pal",
    "Terzan",
    "Jones",
    "Minkowski",
    "PK",
    "PNG",
    "Mrk",
    "SNR",
    "CTB",
    "DWB",
    "VV",
    "AM",
    "Hodge",
}
NAME_RE = re.compile(r"^([A-Za-z]+)0*(\d+)(.*)$")

# Common names OpenNGC spells in a way a label should not (#152). Only the odd one out goes here:
# a lowercase first word is normally a Bayer letter before its constellation ("eta Car Nebula",
# "h Persei Cluster", "kappa Crucis Cluster") and must stay as it is.
COMMON_NAME_FIXES = {"omega Nebula": "Omega Nebula"}

# OpenNGC's Type column folded into the editor's four buckets (spec § C "Objects tab"). Types not
# listed (stars, associations, novae, non-existent and duplicate entries) get no entry: the API
# reports them as "other".
KIND_BY_TYPE: dict[str, str] = {
    "G": "galaxy",
    "GPair": "galaxy",
    "GTrpl": "galaxy",
    "GGroup": "galaxy",
    "Neb": "nebula",
    "EmN": "nebula",
    "RfN": "nebula",
    "HII": "nebula",
    "PN": "nebula",
    "SNR": "nebula",
    "DrkN": "nebula",
    # Cluster + nebulosity (M 42, the Cocoon, the Running Man, War and Peace): astrophotographers
    # look for these under "nebula", not "cluster".
    "Cl+N": "nebula",
    "OCl": "cluster",
    "GCl": "cluster",
}


# M 102: OpenNGC follows the reading that it is a second observation of M 101 and lists it as a
# duplicate row. The app follows the usual modern reading, NGC 5866, so that the Messier list has
# 110 objects to photograph (#302): the duplicate row is dropped and NGC 5866 gets the number.
SKIPPED_ROWS = frozenset({"M102"})
EXTRA_MESSIER: dict[str, int] = {"NGC5866": 102}


def pretty(designation: str) -> str:
    """``NGC1976`` → ``NGC 1976``, ``C 031`` → ``C 31``, ``Mel022`` → ``Mel 22``."""
    d = " ".join(designation.split())
    m = NAME_RE.match(d.replace(" ", "", 1) if re.match(r"^[A-Za-z]+ \d", d) else d)
    if not m:
        return d
    prefix, number, rest = m.groups()
    return f"{prefix} {number}{rest}"


def _download(url: str) -> str:
    with urllib.request.urlopen(url, timeout=120) as resp:
        return str(resp.read().decode("utf-8"))


def load_rows(
    source: Path | None, download: Callable[[str], str] | None = None
) -> list[dict[str, str]]:
    """The rows of both OpenNGC files, read from ``source`` or downloaded. OpenNGC has no
    mirror, so a failed download stops the build with a plain message (#328)."""
    rows: list[dict[str, str]] = []
    for name in FILES:
        if source is not None:
            text = (source / name).read_text(encoding="utf-8")
        else:
            try:
                text = (download or _download)(RAW + name)
            except (OSError, ValueError) as exc:  # URLError, HTTPError and timeouts are OSErrors
                raise FetchError(
                    f"could not download {name} from OpenNGC ({RAW + name}: {exc}). Try again "
                    f"later, or download {' and '.join(FILES)} by hand and pass --from DIR."
                ) from exc
        rows.extend(csv.DictReader(text.splitlines(), delimiter=";"))
    return rows


def build(rows: list[dict[str, str]]) -> tuple[list[list[str]], dict[str, str]]:
    by_name: dict[str, dict[str, str]] = {r["Name"]: r for r in rows}
    groups: list[list[str]] = []
    kinds: dict[str, str] = {}
    for row in rows:
        if row["Name"] in SKIPPED_ROWS:
            continue
        canonical = row
        extra: list[str] = []
        if row["Type"] == "Dup":
            target = (
                f"NGC{row['NGC']}" if row.get("NGC") else f"IC{row['IC']}" if row.get("IC") else ""
            )
            if target in by_name:
                canonical = by_name[target]
                extra.append(pretty(target))
        kind = KIND_BY_TYPE.get(canonical["Type"])
        if kind is not None:
            kinds[pretty(row["Name"])] = kind
        names: list[str] = [pretty(row["Name"])] + extra
        if canonical.get("M"):
            names.append(f"M {int(canonical['M'])}")
        if canonical["Name"] in EXTRA_MESSIER:
            names.append(f"M {EXTRA_MESSIER[canonical['Name']]}")
        for ident in canonical.get("Identifiers", "").split(","):
            ident = ident.strip()
            m = re.match(r"^([A-Za-z]+)", ident)
            if not m or m.group(1) not in KEEP_PREFIXES:
                continue
            names.append(pretty(ident))
        for common in canonical.get("Common names", "").split(","):
            # A few are written "the Running Man Nebula": the lowercase article reads oddly as a
            # label's first word (#147).
            common = common.strip().removeprefix("the ")
            if common:
                names.append(COMMON_NAME_FIXES.get(common, common))
        deduped: list[str] = []
        for n in names:
            if n not in deduped:
                deduped.append(n)
        if len(deduped) > 1:
            groups.append(deduped)
    return groups, kinds


def check_overrides(rows: list[dict[str, str]]) -> None:
    """Fail when a row the hand-kept tables name is gone from OpenNGC: ``build`` matches them by
    name alone, so a renamed row would otherwise change the Messier names without a word."""
    present = {row["Name"] for row in rows}
    gone = sorted((SKIPPED_ROWS | EXTRA_MESSIER.keys()) - present)
    if gone:
        raise ValueError(f"OpenNGC no longer has the row(s) {', '.join(gone)}: check the overrides")


def main(argv: list[str]) -> int:
    source = Path(argv[argv.index("--from") + 1]) if "--from" in argv else None
    rows = load_rows(source)
    check_overrides(rows)
    groups, kinds = build(rows)
    payload = {"aliases": groups, "kinds": kinds}
    OUT.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8"
    )
    print(
        f"wrote {OUT.name}: {len(groups)} groups, {len(kinds)} kinds, {OUT.stat().st_size // 1024} KB"
    )
    return 0


if __name__ == "__main__":
    sys.exit(run(main, sys.argv[1:]))
