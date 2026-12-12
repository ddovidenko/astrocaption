"""What visitors lack of a published image, read from disk (#333, SPEC § 5.5).

A published image's *gallery copies* are what the tile worker makes of it: its annotated zoom
tiles; while a watermark is on, its stamped previews and stamped download; while
``public_plain_zoom`` is on, its unlabelled tiles. This module answers one question from the
files alone: which of the wanted copies is not current, and what that means for a visitor.
Whether the missing copy is being made or could not be made is the worker's knowledge
(``TileWorker.gallery_of``), which joins the two.
"""

from __future__ import annotations

from .config import Settings
from .models import GalleryEffect, ImageRecord
from .public_files import download_is_current, previews_are_current, previews_exist
from .storage import export_exists
from .tiles import annotated_is_current, plain_is_current
from .watermark import active_watermark, watermark_blocked


def applies(settings: Settings, rec: ImageRecord) -> bool:
    """Whether anything of ``rec`` is public, so that its copies have a state at all: it is
    published with its export files, the public gallery is on, and the watermark is not
    switched on without a text (then the gallery shows nothing, which is no image's own
    state)."""
    return (
        rec.published
        and settings.public_gallery_enabled
        and not watermark_blocked(settings)
        and export_exists(settings, rec)
    )


def effect_of(settings: Settings, rec: ImageRecord) -> GalleryEffect | None:
    """What visitors lack of ``rec`` now, the gravest that applies; None when every copy the
    settings ask for is current. Only meaningful where ``applies`` is true."""
    marked = active_watermark(settings) is not None
    if marked and not previews_exist(settings, rec.id):
        return "hidden"  # never a clean picture in their place
    if marked and not previews_are_current(settings, rec):
        return "outdated"  # the previous export's, or the previous mark's, are still served
    if not annotated_is_current(settings, rec):
        return "no_zoom"  # the viewer falls back to the 2048 px preview
    if marked and not download_is_current(settings, rec):
        return "no_download"
    if settings.public_plain_zoom and not plain_is_current(settings, rec):
        return "no_plain_zoom"
    return None
