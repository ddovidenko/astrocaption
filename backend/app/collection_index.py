"""Which catalogue entries an image has photographed (#302).

An entry of a collection (``collections.json``) counts for an image when an object carrying its
designation has an enabled label, or sits at the same spot as an object that has one. An entry
whose object is in the image without such a label is in frame only (#307): stored, never
counted. This module is the pure derivation; ``db.py`` stores its result per image in
``collection_entries``.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from functools import lru_cache

from .catalog import normalise
from .catalog.collections import CollectionKey, collections
from .models import Label, SolveObject
from .objects import DARK_SOURCES, kind_of

Entry = tuple[CollectionKey, str]

#: Two objects are the same spot only when the larger is at most this many times the smaller:
#: without it Barnard's Loop, 10° across, is ticked by every nebula in Orion.
SAME_SPOT_MAX_RATIO = 5.0

#: Each collection's short prefix and the other ways a name may write it. Not every spelling
#: the naming model's patterns accept (``models._NAME_PATTERNS``): the bundled data writes the
#: short form only, and these are the ones a person types. "Sharpless 255" is Sh2-255, never
#: Sh2-55.
_PREFIXES: dict[CollectionKey, tuple[str, tuple[str, ...]]] = {
    "messier": ("M ", ("Messier ",)),
    "caldwell": ("C ", ("Caldwell ",)),
    "sharpless": ("Sh2-", ("Sh2 ", "Sh 2 ", "Sharpless ", "Sharpless 2-")),
    "barnard": ("B ", ("Barnard ",)),
}


@lru_cache(maxsize=1)
def _lookup() -> dict[str, Entry]:
    """Normalised name to the entry it designates, short and long forms alike."""
    out: dict[str, Entry] = {}
    for collection in collections().collections:
        for entry in collection.entries:
            target = (collection.key, entry.designation)
            out[normalise(entry.designation)] = target
            short, others = _PREFIXES[collection.key]
            for other in others:
                out[normalise(other + entry.designation.removeprefix(short))] = target
    return out


def entry_of(name: str) -> Entry | None:
    """The collection entry a catalogue name designates, or None."""
    return _lookup().get(normalise(name))


def _can_match(o: SolveObject) -> bool:
    """Whether the same-spot rule applies to this object at all."""
    return o.radius > 0 and o.type not in DARK_SOURCES and kind_of(o) not in ("star", "galaxy")


def _overlap(a: SolveObject, b: SolveObject) -> bool:
    """The geometry of `same_spot`, for two objects that both pass `_can_match`."""
    small, large = (a.radius, b.radius) if a.radius <= b.radius else (b.radius, a.radius)
    return large <= small * SAME_SPOT_MAX_RATIO and math.hypot(a.x - b.x, a.y - b.y) <= large


def _entries(o: SolveObject) -> list[Entry]:
    """The collection entries an object's names designate."""
    return [e for name in o.catalog_names if (e := entry_of(name)) is not None]


def _different_entries(a: Sequence[Entry], b: Sequence[Entry]) -> bool:
    """Whether two objects each have their own number in one catalogue: M 42 and M 43, or
    Sh2-279 and Sh2-281. A catalogue lists an object once, so those are two objects, however
    their circles lie (#316)."""
    return any(ka == kb and da != db for ka, da in a for kb, db in b)


def entries_in_frame(objects: Sequence[SolveObject]) -> set[Entry]:
    """Every entry an object of the image carries, whatever its label says: `entries_for` is
    always a subset. The rest are in frame with their label off (#307)."""
    return {e for o in objects for e in _entries(o)}


def same_spot(a: SolveObject, b: SolveObject) -> bool:
    """Whether two objects of one image are one thing under two catalogues' names: neither a
    star, a galaxy or a dark nebula, both sized, the smaller's centre inside the larger's
    circle, the sizes within `SAME_SPOT_MAX_RATIO` of each other, and no catalogue that
    numbers them as two entries. A nebula and a cluster may match: the sources class M 16 or
    IC 1805 either way."""
    return (
        _can_match(a)
        and _can_match(b)
        and _overlap(a, b)
        and not _different_entries(_entries(a), _entries(b))
    )


def entries_for(objects: Sequence[SolveObject], labels: Sequence[Label]) -> set[Entry]:
    """The entries an image with these objects and labels has photographed. Not chained: an
    object matched to a labelled one does not pull in its own neighbours.

    This runs inside every label write's transaction, on up to the label cap of objects, so the
    pairwise test is kept to the few objects that name an entry against the labelled objects
    the rule can apply to."""
    enabled = {label.object_id for label in labels if label.enabled}
    found: set[Entry] = set()
    anchors = [(a, _entries(a)) for a in objects if a.id in enabled and _can_match(a)]
    for o in objects:
        entries = _entries(o)
        if not entries:
            continue
        if o.id in enabled or (
            _can_match(o)
            and any(
                _overlap(o, a) and not _different_entries(entries, theirs) for a, theirs in anchors
            )
        ):
            found.update(entries)
    return found
