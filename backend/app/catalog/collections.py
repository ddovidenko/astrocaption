"""The Catalogues section's entry lists (#302): ``collections.json``.

Four catalogues an owner can complete (Messier, Caldwell, Sharpless, Barnard), each entry with
what a card shows: designation, common name, type, constellation, J2000 position, size and
magnitude. Built by ``scripts/build_collections_catalog.py`` from OpenNGC (CC BY-SA 4.0, see
``OPENNGC-LICENSE.md``), CDS tables (``CDS-ATTRIBUTION.md``) and ``objects.json``, with a few
dozen magnitudes and sizes corrected by hand in the script (#311).
"""

from __future__ import annotations

import json
import math
from collections import Counter
from dataclasses import dataclass, fields
from functools import lru_cache
from pathlib import Path
from typing import Literal, cast, get_args

from . import _bad

CollectionKey = Literal["messier", "caldwell", "sharpless", "barnard"]

COLLECTIONS_FILE = Path(__file__).with_name("collections.json")


@dataclass(frozen=True)
class CollectionEntry:
    """One object of a catalogue. The optional fields are None when the source does not say:
    a dark nebula has no magnitude, a double star no size."""

    designation: str
    type: str
    ra: float
    dec: float
    name: str | None = None
    constellation: str | None = None
    size_arcmin: float | None = None
    magnitude: float | None = None
    #: "B" when `magnitude` is a blue one, shown because the source has no visual magnitude
    #: (#311); None for a visual magnitude, and when there is no magnitude at all.
    magnitude_band: Literal["B"] | None = None


_FIELDS = frozenset(f.name for f in fields(CollectionEntry))


@dataclass(frozen=True)
class Collection:
    key: CollectionKey
    title: str
    entries: tuple[CollectionEntry, ...]


@dataclass(frozen=True)
class Collections:
    version: str
    collections: tuple[Collection, ...]


def _text(path: Path, where: str, field: str, value: object) -> str:
    if not isinstance(value, str) or not value.strip():
        _bad(path, f"{where} has no {field}")
    if value != value.strip():
        _bad(path, f"{where} has a {field} with stray spaces")
    return value


def _number(path: Path, where: str, field: str, value: object) -> float:
    # bool is an int in Python; a JSON true is not a number here.
    if isinstance(value, bool) or not isinstance(value, int | float):
        _bad(path, f"{where} has a {field} that is not a number")
    try:
        number = float(value)  # OverflowError: a JSON integer no float can hold
    except OverflowError:
        number = math.inf
    if not math.isfinite(number):
        _bad(path, f"{where} has a {field} that is not a number")
    return number


def _entry(path: Path, where: str, raw: object) -> CollectionEntry:
    if not isinstance(raw, dict):
        _bad(path, f"{where} is not an object")
    unknown = sorted(set(raw) - _FIELDS)
    if unknown:
        _bad(path, f"{where} has unknown fields {unknown}")
    designation = _text(path, where, "designation", raw.get("designation"))
    where = f"{where} ({designation})"
    ra = _number(path, where, "ra", raw.get("ra"))
    dec = _number(path, where, "dec", raw.get("dec"))
    if not (0.0 <= ra < 360.0) or not (-90.0 <= dec <= 90.0):
        _bad(path, f"{where} has ra/dec out of range")
    size = _number(path, where, "size_arcmin", raw["size_arcmin"]) if "size_arcmin" in raw else None
    if size is not None and size <= 0.0:
        _bad(path, f"{where} has no positive size_arcmin")
    band: Literal["B"] | None = None
    if "magnitude_band" in raw:
        if raw["magnitude_band"] != "B" or "magnitude" not in raw:
            _bad(path, f"{where} has a magnitude_band that is not B, or no magnitude with it")
        band = "B"
    return CollectionEntry(
        designation=designation,
        type=_text(path, where, "type", raw.get("type")),
        ra=ra,
        dec=dec,
        name=_text(path, where, "name", raw["name"]) if "name" in raw else None,
        constellation=(
            _text(path, where, "constellation", raw["constellation"])
            if "constellation" in raw
            else None
        ),
        size_arcmin=size,
        magnitude=_number(path, where, "magnitude", raw["magnitude"])
        if "magnitude" in raw
        else None,
        magnitude_band=band,
    )


def load_collections(path: Path) -> Collections:
    """Read and validate a collections file. Every problem is a ``ValueError`` naming the file
    by its base name: the file is bundled at build time, so a bad row is a defect in the
    generator, never something to skip quietly."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except OSError as exc:
        raise ValueError(f"{path.name}: cannot be read ({type(exc).__name__})") from exc
    except RecursionError as exc:
        raise ValueError(f"{path.name}: is not JSON (nested too deeply)") from exc
    except ValueError as exc:
        raise ValueError(f"{path.name}: is not JSON ({exc})") from exc
    if not isinstance(data, dict):
        _bad(path, "no version string")
    version = _text(path, "the file", "version", data.get("version"))
    unknown = data.keys() - {"version", "collections"}
    if unknown:
        _bad(path, f"unknown field {min(unknown)!r}")
    raw_collections = data.get("collections")
    if not isinstance(raw_collections, list) or not raw_collections:
        _bad(path, "no collections list")
    known = get_args(CollectionKey)
    seen: set[str] = set()
    out: list[Collection] = []
    for raw in raw_collections:
        key = raw.get("key") if isinstance(raw, dict) else None
        if not isinstance(key, str) or key not in known:
            _bad(path, f"unknown collection {key!r}")
        if key in seen:
            _bad(path, f"collection {key!r} appears twice")
        if raw.keys() - {"key", "title", "entries"}:
            _bad(path, f"collection {key!r} has an unknown field")
        seen.add(key)
        title = _text(path, f"collection {key!r}", "title", raw.get("title"))
        raw_entries = raw.get("entries")
        if not isinstance(raw_entries, list) or not raw_entries:
            _bad(path, f"collection {key!r} has no entries")
        entries = tuple(
            _entry(path, f"{key} entry {i}", raw_entry) for i, raw_entry in enumerate(raw_entries)
        )
        counts = Counter(e.designation for e in entries)
        repeated = min((d for d, n in counts.items() if n > 1), default=None)
        if repeated is not None:
            _bad(path, f"collection {key!r} lists {repeated} more than once")
        out.append(Collection(cast(CollectionKey, key), title, entries))
    if tuple(c.key for c in out) != known:
        _bad(path, f"the collections must be {', '.join(known)}, in that order")
    return Collections(version=version, collections=tuple(out))


@lru_cache(maxsize=1)
def collections() -> Collections:
    """The shipped collections, read once."""
    return load_collections(COLLECTIONS_FILE)
