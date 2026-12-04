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

#: An entry's designation to the images that have it, newest first. Only photographed entries
#: of one collection are keys.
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
    *,
    with_missing: bool = True,
) -> list[CatalogueEntryOut]:
    """The collection's cards in catalogue order, each with its photo count and its newest
    image; without the entries nobody has photographed when `with_missing` is off."""
    cards: list[CatalogueEntryOut] = []
    for entry in collection.entries:
        images = photos.get(entry.designation, [])
        if not images and not with_missing:
            continue
        image = (
            CatalogueImage(id=images[0].id, title=images[0].title, thumb_url=thumb_url(images[0]))
            if images
            else None
        )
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
                photos=len(images),
                image=image,
            )
        )
    return cards
