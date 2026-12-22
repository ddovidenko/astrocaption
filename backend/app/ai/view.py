"""What the API says about an image's AI overview (#385): to its owner here, to a visitor
further down. Pure functions over the stored row; a stored failure code only ever leaves as
its fixed sentence."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Literal

from pydantic import BaseModel, TypeAdapter

from ..config import Settings
from ..models import ImageOverview, ImageRecord, OverviewRow, PublicOverview
from .overview_worker import OverviewWorker, held_sentence, sentence
from .parse import Block, Source


def owner_view(row: OverviewRow | None, held: str | None) -> ImageOverview:
    """The newest job's state. ``waiting`` says why a queued one is not being written now
    (``held`` is the worker's reason, None while the queue moves)."""
    if row is None:
        return ImageOverview(state="none")
    return ImageOverview(
        state=row.state,
        failure=sentence(row.failure) if row.state == "failed" else None,
        waiting=held_sentence(held) if row.state == "queued" and held is not None else None,
    )


def owner_views(
    worker: OverviewWorker, recs: Sequence[ImageRecord]
) -> dict[str, ImageOverview | None]:
    """Each image's overview for its payload: None while the feature is off or the image is
    not published. One read of the rows for the whole page."""
    if not worker.settings.ai_overview_on:
        return {rec.id: None for rec in recs}
    rows = worker.db.overviews_of([rec.id for rec in recs if rec.published])
    held = worker.held() if any(row.state == "queued" for row in rows.values()) else None
    return {rec.id: owner_view(rows.get(rec.id), held) if rec.published else None for rec in recs}


# -- to a visitor ---------------------------------------------------------------------------


class OverviewOut(BaseModel):
    """A published image's AI overview as anyone may read it: the parsed structure the page
    draws. Never the model's Markdown, the labels key, the job or what it cost."""

    state: Literal["ready", "writing"]
    blocks: list[Block] | None = None
    sources: list[Source] | None = None
    written_at: str | None = None
    model: str | None = None


_BLOCKS = TypeAdapter(list[Block])
_SOURCES = TypeAdapter(list[Source])


def public_state(row: OverviewRow | None, settings: Settings, *, signed_in: bool) -> PublicOverview:
    """What this reader may know of the overview. A text is ``ready`` whatever became of a
    newer job, so a replacement that waits or failed takes nothing away. ``writing`` is a
    first text really being written; one that only waits in the queue is ``none``, since
    nobody can say when its turn comes."""
    if not settings.ai_overview_on or row is None:
        return "none"
    if settings.ai_overview_signed_in_only and not signed_in:
        return "none"
    if row.has_text:
        return "ready"
    return "writing" if row.state == "writing" else "none"


def public_overview(
    row: OverviewRow | None, settings: Settings, *, signed_in: bool
) -> OverviewOut | None:
    """The overview for the page, or None when this reader has none. Raises ``ValueError``
    when the stored text no longer reads as the structure (the caller logs it)."""
    state = public_state(row, settings, signed_in=signed_in)
    if state == "none" or row is None:
        return None
    if state == "writing":
        return OverviewOut(state="writing")
    return OverviewOut(
        state="ready",
        blocks=_BLOCKS.validate_json(row.blocks_json or ""),
        sources=_SOURCES.validate_json(row.sources_json or ""),
        written_at=row.written_at,
        model=row.model,
    )
