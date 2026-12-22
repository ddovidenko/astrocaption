"""What Claude is told about a photo (#385): the labels as they are drawn, and where the
field is. The owner's title is not part of it (it is often a file name)."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Sequence

from pydantic import BaseModel

from ..models import Annotations, Calibration, SolveObject
from ..render import label_text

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
