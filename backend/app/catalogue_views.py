"""The Catalogues section's figures (#302): the stored index folded into tiles and cards.

``Database.entry_photos`` says which image has which entry, for the owner or for a visitor;
the functions here join that with the bundled entry lists (``collections.json``). They are pure:
the two routers (``api/catalogues.py``) differ only in the rows they pass in.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable

from .catalog.collections import Collection
from .db import EntryPhoto
from .models import (
    CatalogueEntryOut,
    CatalogueImage,
    CatalogueSummary,
    ImageRecord,
)

#: An entry's designation to the images that have it, newest first. Only entries of one
#: collection that some row names are keys.
Photos = dict[str, list[ImageRecord]]


def photos_of(collection: Collection, rows: Iterable[EntryPhoto]) -> Photos:
    """The photos of `collection`'s entries among `rows` (newest first, as the database returns
    them). A row whose designation the collection does not list is ignored: a hand-edited row,
    or one written by a newer data file."""
    listed = {entry.designation for entry in collection.entries}
    photos: Photos = {}
    for row in rows:
        if row.collection == collection.key and row.designation in listed:
            photos.setdefault(row.designation, []).append(row.image)
    return photos


def summary(collection: Collection, photos: Photos, *, with_total: bool = True) -> CatalogueSummary:
    return CatalogueSummary(
        key=collection.key,
        title=collection.title,
        photographed=len(photos),
        total=len(collection.entries) if with_total else None,
    )


def entries(
    collection: Collection,
    photos: Photos,
    thumb_url: Callable[[ImageRecord], str],
    title_of: Callable[[ImageRecord], str],
    *,
    with_missing: bool = True,
    unlabelled: Photos | None = None,
) -> list[CatalogueEntryOut]:
    """The collection's cards in catalogue order, each with its photo count and its newest
    image under the title ``title_of`` gives it (what a visitor reads, #510); without the entries nobody has photographed when `with_missing` is off. A missing
    entry that `unlabelled` has (the owner's rows only, #307) names the newest image holding
    it with its label off."""

    def picture(images: list[ImageRecord]) -> CatalogueImage | None:
        if not images:
            return None
        return CatalogueImage(
            id=images[0].id, title=title_of(images[0]), thumb_url=thumb_url(images[0])
        )

    cards: list[CatalogueEntryOut] = []
    for entry in collection.entries:
        images = photos.get(entry.designation, [])
        if not images and not with_missing:
            continue
        off = [] if images or unlabelled is None else unlabelled.get(entry.designation, [])
        cards.append(
            CatalogueEntryOut(
                designation=entry.designation,
                name=entry.name,
                type=entry.type,
                constellation=entry.constellation,
                ra=entry.ra,
                dec=entry.dec,
                size_arcmin=entry.size_arcmin,
                magnitude=entry.magnitude,
                magnitude_band=entry.magnitude_band,
                photos=len(images),
                image=picture(images),
                unlabelled=picture(off),
            )
        )
    return cards
