"""What Claude is told about a photo (#385): the labels as they are drawn, and where the
field is. The owner's title is not part of it (it is often a file name)."""

from __future__ import annotations

import hashlib
import json
import logging
import sqlite3
from collections.abc import Sequence

from pydantic import BaseModel, TypeAdapter

from ..db import Database
from ..models import Annotations, Calibration, ImageRecord, SolveObject
from ..render import label_text

log = logging.getLogger(__name__)

_ACROSS = ("left", "centre", "right")
_DOWN = ("top", "middle", "bottom")


class LabelFact(BaseModel):
    """One enabled label, as the overview's prompt states it."""

    #: The name as printed on the picture (the owner's text when there is one).
    name: str
    kind: str
    #: The object's other catalogue names, in catalogue order.
    also: list[str]
    #: Which ninth of the frame the object is in: "top left" … "centre" … "bottom right".
    where: str


def _third(value: float, size: int) -> int:
    if size <= 0:
        return 1
    return min(2, max(0, int(value * 3 // size)))


def _where(x: float, y: float, width: int, height: int) -> str:
    across, down = _ACROSS[_third(x, width)], _DOWN[_third(y, height)]
    if across == "centre" and down == "middle":
        return "centre"
    return f"{down} {across}"


def label_facts(
    ann: Annotations | None, objects: list[SolveObject], width: int, height: int
) -> list[LabelFact]:
    """The enabled labels in label order. A label whose object is gone is skipped, as the
    export skips it."""
    if ann is None:
        return []
    by_id = {obj.id: obj for obj in objects}
    facts: list[LabelFact] = []
    for label in ann.labels:
        obj = by_id.get(label.object_id)
        if not label.enabled or obj is None:
            continue
        name = label_text(obj, label, ann.style).primary
        facts.append(
            LabelFact(
                name=name,
                kind=obj.kind or "other",
                also=[other for other in obj.catalog_names if other != name],
                where=_where(obj.x, obj.y, width, height),
            )
        )
    return facts


_FACTS = TypeAdapter(list[LabelFact])


def facts_json(facts: Sequence[LabelFact]) -> str:
    """The list as ``images.exported_labels_json`` holds it."""
    return _FACTS.dump_json(list(facts)).decode()


def drawn_facts(db: Database, rec: ImageRecord) -> list[LabelFact] | None:
    """The labels as the image's export drew them, which is what an overview is written
    from: a visitor reads it beside that picture. None when that is not known and the image
    has to be exported again: it never was, or it was before the list was kept (schema 12)
    and the document has changed since. (An export too old to compare, with no hash, has
    its list filled in once by ``keep_old_exports``.) An empty list is an export with no label on it."""
    if not rec.exported_at:
        return None
    if rec.exported_labels_json is not None:
        try:
            return _FACTS.validate_json(rec.exported_labels_json)
        except ValueError as exc:
            log.warning("image %s: its exported label list does not read: %s", rec.id, exc)
            return None
    if rec.exported_hash is None or db.annotations_hash(rec.id) != rec.exported_hash:
        return None
    return label_facts(db.get_annotations(rec.id), db.get_objects(rec.id), rec.width, rec.height)


def keep_old_exports(db: Database) -> int:
    """Give every export that is too old to compare the label list it lacks, from the image's
    labels as they are now. How many were given one.

    Such an export (before schema 5) kept neither its label list nor the hash that would show
    whether the document changed since. Nothing says it did, and on an older gallery most
    photos are in this state, so they are taken as drawn rather than sent back to be exported
    one by one (owner's decision, 2026-12-23). Once, at startup: from then on the stored list
    stands, as for any export, and a later edit, re-solve or catalogue update no longer moves
    what the overview is written from. ``updated_at`` is left alone: nothing visible changed."""
    kept = 0
    for rec in db.exports_without_hash():
        # One odd row must not keep the server from starting, nor the others from their
        # list: it is logged and stays "export again", and the next start tries it anew.
        try:
            ann = db.get_annotations(rec.id)
            if ann is None:  # nothing to take as drawn; [] would read as "no label on it"
                log.warning("image %s: an old export with no annotations; left as it is", rec.id)
                continue
            facts = label_facts(ann, db.get_objects(rec.id), rec.width, rec.height)
            db.update_image(rec.id, {"exported_labels_json": facts_json(facts)}, stamp=False)
        except (ValueError, sqlite3.Error) as exc:
            log.warning(
                "image %s: its old export's labels do not read (%s); left as it is",
                rec.id,
                type(exc).__name__,
            )
            continue
        kept += 1
    return kept


def labels_key(facts: Sequence[LabelFact]) -> str:
    """A hash of the names the overview is written from. An overview is stale when its key
    differs from its image's: moving a label or changing its style does not change it."""
    names = sorted([fact.name, *fact.also] for fact in facts)
    return hashlib.sha256(json.dumps(names, ensure_ascii=False).encode()).hexdigest()


def facts_text(facts: Sequence[LabelFact], calibration: Calibration | None) -> str:
    lines = [f"Labelled objects ({len(facts)}):"]
    for fact in facts:
        line = f"- {fact.name} ({fact.kind}; {fact.where} of the frame"
        if fact.also:
            line += f"; also catalogued as {', '.join(fact.also)}"
        lines.append(line + ")")
    text = "\n".join(lines)
    if calibration is None:
        return text
    return (
        f"Field centre: RA {calibration.ra:.3f} deg, Dec {calibration.dec:+.3f} deg."
        f" The frame is about {2 * calibration.radius:.1f} degrees corner to corner.\n\n" + text
    )
