"""The Catalogues section's API (#302, SPEC § 8): each catalogue's completion and its entries.

Two routers, split the way images and gallery are. The owner's counts every solved image. The
public one carries no owner dependency, so its rules are stated here: it sits behind the
gallery's own gate (404 for every route while ``public_gallery_enabled`` is off); it asks the
database for published, solved, exported images only and then drops any whose export files are
gone (`_visible_rows`), so an image the gallery would not show is neither counted nor linked; every URL it sends
is under ``/api/gallery``. Its paths start with ``/api/gallery/catalogues``, so it must be
registered before the gallery router, whose ``/{image_id}`` would answer them otherwise.
"""

from __future__ import annotations

import logging
from collections.abc import Callable

from fastapi import APIRouter, Depends, HTTPException, status

from ..catalog.collections import Collection, collections
from ..catalogue_views import entries, photos_of, summary
from ..config import Settings
from ..db import Database, EntryPhoto
from ..models import CatalogueDetail, CatalogueSummary, ImageRecord, PublicCatalogueDetail
from ..public_files import listable
from ..storage import export_exists
from ..tags import public_tags, public_title
from .deps import DbDep, SettingsDep, require_owner
from .gallery import require_gallery_open

log = logging.getLogger(__name__)

CATALOGUE_NOT_FOUND = "Catalogue not found."

router = APIRouter(
    prefix="/api/catalogues", tags=["catalogues"], dependencies=[Depends(require_owner)]
)
public_router = APIRouter(
    prefix="/api/gallery/catalogues",
    tags=["gallery"],
    dependencies=[Depends(require_gallery_open)],
)


def find_collection(key: str) -> Collection | None:
    return next((c for c in collections().collections if c.key == key), None)


def _collection(key: str) -> Collection:
    collection = find_collection(key)
    if collection is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, CATALOGUE_NOT_FOUND)
    return collection


def _visible_rows(settings: Settings, rows: list[EntryPhoto]) -> list[EntryPhoto]:
    """`rows` without the images whose export files are gone (the owner emptied data/renders
    by hand): the gallery skips such an image, so the visitor's figures do too. Each image is
    checked, and logged, once per request."""
    visible: dict[str, bool] = {}
    for row in rows:
        if row.image.id not in visible:
            visible[row.image.id] = listable(settings, row.image)
            if not export_exists(settings, row.image):
                log.warning(
                    "catalogues: skipping published image %s: its export files are missing",
                    row.image.id,
                )
    return [row for row in rows if visible[row.image.id]]


def public_rows(settings: Settings, db: Database, collection: Collection) -> list[EntryPhoto]:
    """What a visitor may know of one catalogue: its index rows for published, solved,
    exported images whose files are on disk, newest image first. The public route and the
    page's head tags (``seo``) both count from this, so they cannot disagree."""
    return _visible_rows(settings, db.entry_photos(public=True, collection=collection.key))


def _owner_thumb(rec: ImageRecord) -> str:
    return f"/api/images/{rec.id}/files/thumb"


def _public_thumb(rec: ImageRecord) -> str:
    return f"/api/gallery/{rec.id}/files/thumb"


def _public_title(settings: Settings) -> Callable[[ImageRecord], str]:
    """A card's title as the gallery gives it (#510). The owner's page too: what the owner
    sees in the Catalogues section is what visitors see."""
    return lambda rec: public_title(rec.title, public_tags(settings, rec.equipment_id, rec.site_id))


@router.get("")
async def list_catalogues(db: DbDep) -> list[CatalogueSummary]:
    rows = db.entry_photos(public=False)
    return [summary(c, photos_of(c, rows)) for c in collections().collections]


@router.get("/{key}")
async def get_catalogue(key: str, settings: SettingsDep, db: DbDep) -> CatalogueDetail:
    collection = _collection(key)
    photos = photos_of(collection, db.entry_photos(public=False, collection=collection.key))
    # In frame with the label off (#307): the owner's alone, so only this route asks for it.
    off = photos_of(
        collection, db.entry_photos(public=False, collection=collection.key, labelled=False)
    )
    return CatalogueDetail(
        **summary(collection, photos).model_dump(),
        entries=entries(collection, photos, _owner_thumb, _public_title(settings), unlabelled=off),
    )


# HEAD as well as GET, like the rest of the public API (#233); the second decorator keeps the
# OpenAPI operation ids distinct.
@public_router.get("")
@public_router.head("", include_in_schema=False)
async def list_public_catalogues(settings: SettingsDep, db: DbDep) -> list[CatalogueSummary]:
    rows = _visible_rows(settings, db.entry_photos(public=True))
    return [
        summary(c, photos_of(c, rows), with_total=settings.catalogues_show_completion)
        for c in collections().collections
    ]


@public_router.get("/{key}")
@public_router.head("/{key}", include_in_schema=False)
async def get_public_catalogue(key: str, settings: SettingsDep, db: DbDep) -> PublicCatalogueDetail:
    collection = _collection(key)
    photos = photos_of(collection, public_rows(settings, db, collection))
    return PublicCatalogueDetail(
        **summary(collection, photos, with_total=settings.catalogues_show_completion).model_dump(),
        entries=entries(
            collection,
            photos,
            _public_thumb,
            _public_title(settings),
            with_missing=settings.catalogues_show_missing,
        ),
        show_missing=settings.catalogues_show_missing,
        show_completion=settings.catalogues_show_completion,
    )
