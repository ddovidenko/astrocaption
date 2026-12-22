"""What the API says about an image's AI overview (#385): to its owner here, to a visitor
further down. Pure functions over the stored row; a stored failure code only ever leaves as
its fixed sentence."""

from __future__ import annotations

from collections.abc import Sequence

from ..models import ImageOverview, ImageRecord, OverviewRow
from .overview_worker import OverviewWorker, held_sentence, sentence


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
