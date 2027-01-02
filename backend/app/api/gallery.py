"""The public gallery (SPEC § 5.5, § 8): published, solved, exported images for visitors.

This router carries no owner dependency, so it is the one file whose every handler must gate
itself. The rules are: the whole gallery is 404 when ``public_gallery_enabled`` is off (a
router-level dependency answers 404 for every route then); an image is served only when it
is published, solved and its export files exist; every miss is the same ``Image not found.``,
so a visitor cannot tell "off" from "unpublished" from "unknown". Nothing here reads the
original, the objects or the annotations; the tiles the worker cut from the original are
served only while ``public_plain_zoom`` is on (#303).
"""

from __future__ import annotations

import logging
import re
import stat
from collections.abc import Sequence
from datetime import date
from pathlib import Path
from urllib.parse import quote
from xml.sax.saxutils import escape as xml_escape

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import FileResponse, PlainTextResponse, Response

from ..addresses import Addresses
from ..ai.view import OverviewOut, public_overview, public_state
from ..catalog.collections import collections
from ..collection_index import Entry
from ..config import Settings
from ..db import PAGE_LIMIT, Database, ListFilter, UnknownCursor
from ..models import (
    GalleryEquipment,
    GalleryItem,
    GalleryNeighbours,
    GallerySite,
    GalleryZoom,
    ImageRecord,
    ObjectKind,
    Page,
    PublicOverview,
    TileSet,
)
from ..public_files import (
    download_dir,
    download_exists,
    listable,
    previews_dir,
    public_version,
)
from ..storage import export_exists, render_dir, slug_of
from ..tags import NO_TAGS, PublicTags, named_ids, public_tags, public_title
from ..tiles import (
    MEDIA_TYPES,
    PLAIN_DOWNLOAD,
    TILE_SETS,
    annotated_is_current,
    plain_is_current,
    read_meta,
    tile_encoding,
    tile_path,
    tiles_dir,
)
from ..watermark import active_watermark, watermark_digest
from .deps import PUBLIC_METHODS, DbDep, SettingsDep, base_url, is_authenticated
from .images import (
    PAGE_GONE,
    BeforeParam,
    DateParam,
    EntryParam,
    KindParam,
    LimitParam,
    QParam,
)

log = logging.getLogger(__name__)

NOT_FOUND = "Image not found."
CACHE = "public, no-cache"  # revalidate every use: an unpublished image must not live on in a cache (_file answers 304 when the browser's copy is still the file)

PUBLIC_FILE_KINDS = ("thumb", "preview", "annotated-preview", "export", "plain-export")


def _not_found() -> HTTPException:
    return HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)


def _file(request: Request, path: Path, media_type: str, filename: str | None = None) -> Response:
    """The file, or 304 when the visitor's browser already holds this very file. ``CACHE``
    makes a browser ask before every reuse; without the 304 each ask would be a download."""
    try:
        found = path.stat()
    except OSError:
        raise _not_found() from None  # gone since the caller looked: the same miss as any other
    if not stat.S_ISREG(found.st_mode):
        raise _not_found()
    response = FileResponse(
        path,
        media_type=media_type,
        filename=filename,
        stat_result=found,  # so the ETag exists now rather than when the body is sent
        headers={"Cache-Control": CACHE},
    )
    etag = response.headers["etag"]
    sent = request.headers.get("if-none-match", "")
    held = {tag.strip().removeprefix("W/") for tag in sent.split(",")}
    if etag in held or "*" in held:
        return Response(status_code=304, headers={"ETag": etag, "Cache-Control": CACHE})
    return response


def require_gallery_open(settings: SettingsDep) -> None:
    """Router-level gate: every route in this router answers 404 when the gallery is off."""
    if not settings.public_gallery_enabled:
        raise _not_found()


router = APIRouter(
    prefix="/api/gallery", tags=["gallery"], dependencies=[Depends(require_gallery_open)]
)


def _set_is_public(settings: Settings, rec: ImageRecord, tile_set: str) -> bool:
    """Whether a visitor may have this set of ``rec`` now: it is whole and current, and for
    the unlabelled one the owner allows it. The setting is asked first and alone decides:
    a set still on disk after it was switched off is nobody's to see."""
    if tile_set == "plain":
        return settings.public_plain_zoom and plain_is_current(settings, rec)
    return tile_set == "annotated" and annotated_is_current(settings, rec)


def _tile_version(settings: Settings, rec: ImageRecord, tile_set: str) -> str:
    """The ``?v=`` of a set's tile addresses: what the set was cut from, so a new cut is a new
    address. With a watermark it names that too, and changes when the stamp does (#303);
    without one it is what it was."""
    digest = watermark_digest(settings)
    mark = f"-{digest}" if digest else ""
    cut_from = tile_encoding() if tile_set == "plain" else rec.exported_at or ""
    return f"{cut_from}{mark}"


def _tile_set(settings: Settings, rec: ImageRecord, tile_set: str) -> TileSet | None:
    if not _set_is_public(settings, rec, tile_set):
        return None
    version = _tile_version(settings, rec, tile_set)
    meta = read_meta(tiles_dir(settings, rec.id, tile_set))
    if meta is None:  # removed between the two reads
        return None
    return TileSet(
        width=meta.width,
        height=meta.height,
        tile_size=meta.tile_size,
        levels=meta.levels,
        url=f"/api/gallery/{rec.id}/tiles/{tile_set}/{{level}}/{{col}}_{{row}}?v={quote(version)}",
    )


def zoom_of(settings: Settings, rec: ImageRecord) -> GalleryZoom:
    """The tile sets of ``rec`` a visitor may zoom (#303): the annotated one once it is cut
    from the current export, the unlabelled one only while ``public_plain_zoom`` is on. Until
    the background cut has caught up this names none, and the viewer shows the preview."""
    return GalleryZoom(
        annotated=_tile_set(settings, rec, "annotated"),
        plain=_tile_set(settings, rec, "plain"),
    )


def tags_of(settings: Settings | None, rec: ImageRecord) -> PublicTags:
    """What a visitor may have of ``rec``'s telescope and site (#510); nothing for a caller
    that has no settings to say (it only wants a file address)."""
    if settings is None:
        return NO_TAGS
    return public_tags(settings, rec.equipment_id, rec.site_id)


def address_of(addresses: Addresses, settings: Settings, rec: ImageRecord) -> str:
    """``rec``'s page: the one place a public address is put together, so the list, the
    viewer's steps, the sitemap and the served pages cannot disagree about it."""
    return addresses.path(rec.id, rec.title, tags_of(settings, rec).tail)


def gallery_item(
    rec: ImageRecord,
    zoom: GalleryZoom | None = None,
    settings: Settings | None = None,
    overview: PublicOverview = "none",
    *,
    addresses: Addresses | None,
    entries: Sequence[str] = (),
) -> GalleryItem:
    """``rec`` as a visitor gets it. ``addresses`` gives its page's address (#449); a caller
    that only wants one of its file addresses says None, in so many words: with a default, one
    that answers a client could forget it and send the id form of the address (#475). With
    ``settings`` that carry a watermark the addresses name the stamped copies now on disk (their ``?v=`` changes when those are re-made), and
    there is a download only once its stamped copy exists. Without, or with none given (the
    head tags only need the address), they are what they have always been."""
    assert rec.exported_at  # export_exists() checked it
    tags = tags_of(settings, rec)
    path = (
        addresses.path(rec.id, rec.title, tags.tail)
        if addresses is not None
        else f"/gallery/{rec.id}"
    )
    title = public_title(rec.title, tags)
    equipment = (
        GalleryEquipment(name=tags.equipment.name, description=tags.equipment.description)
        if tags.equipment
        else None
    )
    site = (
        GallerySite(name=tags.site.name, latitude=tags.site.latitude, longitude=tags.site.longitude)
        if tags.site
        else None
    )
    base = f"/api/gallery/{rec.id}/files"
    v = quote(rec.exported_at)
    # The unlabelled download lives in the unlabelled set (#437): named exactly when that
    # set is, so never while `public_plain_zoom` is off or the set is not current.
    plain_export = (
        f"{base}/plain-export?v={quote(_tile_version(settings, rec, 'plain'))}"
        if settings is not None
        and zoom is not None
        and zoom.plain is not None
        # A picture too long for a JPEG has the set and no download in it.
        and (tiles_dir(settings, rec.id, "plain") / PLAIN_DOWNLOAD).is_file()
        else None
    )
    if settings is not None and active_watermark(settings) is not None:
        shown = public_version(previews_dir(settings, rec.id)) or v
        # Its meta.json alone would offer a link that answers 404 (#333).
        there = download_exists(settings, rec.id)
        download = public_version(download_dir(settings, rec.id)) if there else None
        return GalleryItem(
            id=rec.id,
            path=path,
            title=title,
            equipment=equipment,
            site=site,
            width=rec.width,
            height=rec.height,
            created_at=rec.created_at,
            taken_on=rec.taken_day,
            entries=list(entries),
            exported_at=rec.exported_at,
            thumb_url=f"{base}/thumb",
            preview_url=f"{base}/preview?v={shown}",
            annotated_preview_url=f"{base}/annotated-preview?v={shown}",
            export_url=f"{base}/export?v={download}" if download else None,
            plain_export_url=plain_export,
            zoom=zoom or GalleryZoom(),
            overview=overview,
        )
    return GalleryItem(
        id=rec.id,
        path=path,
        title=title,
        equipment=equipment,
        site=site,
        width=rec.width,
        height=rec.height,
        created_at=rec.created_at,
        taken_on=rec.taken_day,
        entries=list(entries),
        exported_at=rec.exported_at,
        thumb_url=f"{base}/thumb",
        preview_url=f"{base}/preview",
        annotated_preview_url=f"{base}/annotated-preview?v={v}",
        export_url=f"{base}/export?v={v}",
        plain_export_url=plain_export,
        zoom=zoom or GalleryZoom(),
        overview=overview,
    )


def visible_image(settings: Settings, db: Database, image_id: str) -> ImageRecord | None:
    """The record a visitor may see, or None: published, solved, with its export files. The
    one rule for the API, the files and the page's head tags (#187)."""
    rec = db.get_image(image_id)
    if rec is None or not rec.published or not listable(settings, rec):
        return None
    return rec


def _visible(settings: Settings, db: Database, image_id: str) -> ImageRecord:
    """The record a visitor may see, or the one 404."""
    rec = visible_image(settings, db, image_id)
    if rec is None:
        raise _not_found()
    return rec


# The public API answers HEAD too (#233), the way the file route has since #137: the second
# decorator keeps the OpenAPI operation ids distinct.
def _public_filter(
    settings: Settings,
    q: str,
    kind: ObjectKind | None,
    since: date | None,
    until: date | None,
    entry: Entry | None,
) -> ListFilter:
    """The gallery's filter. A search also matches the name of a telescope or a site, each
    only while the owner shows that kind to visitors (#510): with its switch off the list is
    what it was before photos carried either."""
    telescopes, sites = named_ids(settings, q, public=True)
    return ListFilter(
        q=q,
        kind=kind,
        since=since,
        until=until,
        entry=entry,
        equipment_ids=telescopes,
        site_ids=sites,
    )


@router.get("")
@router.head("", include_in_schema=False)
async def list_gallery(
    request: Request,
    settings: SettingsDep,
    db: DbDep,
    limit: LimitParam = PAGE_LIMIT,
    before: BeforeParam = None,
    q: QParam = "",
    kind: KindParam = None,
    since: DateParam = None,
    until: DateParam = None,
    entry: EntryParam = None,
) -> Page[GalleryItem]:
    try:
        page = db.list_published_images(
            limit, before, _public_filter(settings, q, kind, since, until, entry)
        )
    except UnknownCursor:
        raise HTTPException(status.HTTP_410_GONE, PAGE_GONE) from None
    # Each item's AI overview state (#385): one read for the page.
    overviews = db.overviews_of([rec.id for rec in page.items]) if settings.ai_overview_on else {}
    signed_in = is_authenticated(request, settings)
    addresses = Addresses.load(db)
    # Each item's catalogue entries, for its card's chips (#535): one read for the page.
    entries = db.labelled_entries_of([rec.id for rec in page.items])
    items: list[GalleryItem] = []
    for rec in page.items:
        if not export_exists(settings, rec):
            # Published, then the render dir was emptied by hand: not the visitor's problem.
            # The row still counts towards the page, so a skipped one short-changes the page
            # by one rather than repeating or hiding a neighbour.
            log.warning(
                "gallery: skipping published image %s: its export files are missing", rec.id
            )
            continue
        if not listable(settings, rec):
            continue  # its stamped previews are moments away (#303); nothing to tell anyone
        state = public_state(overviews.get(rec.id), settings, signed_in=signed_in)
        items.append(
            gallery_item(
                rec,
                zoom_of(settings, rec),
                settings,
                state,
                addresses=addresses,
                entries=entries.get(rec.id, ()),
            )
        )
    return Page(items=items, next=page.next)


@router.get("/{image_id}")
@router.head("/{image_id}", include_in_schema=False)
async def get_gallery_item(
    image_id: str, request: Request, settings: SettingsDep, db: DbDep
) -> GalleryItem:
    # The one route that also reads the last part of a page address (#449): the app opened at
    # ``/gallery/{words}-{short id}`` has nothing else to ask with. The answer carries the
    # whole id, which everything under it takes.
    addresses = Addresses.load(db)
    found = addresses.find(image_id)
    if found is None:
        raise _not_found()
    rec = _visible(settings, db, found)
    row = db.overviews_of([rec.id]).get(rec.id) if settings.ai_overview_on else None
    state = public_state(row, settings, signed_in=is_authenticated(request, settings))
    return gallery_item(
        rec,
        zoom_of(settings, rec),
        settings,
        state,
        addresses=addresses,
        entries=db.labelled_entries_of([rec.id]).get(rec.id, ()),
    )


@router.get("/{image_id}/overview")
@router.head("/{image_id}/overview", include_in_schema=False)
async def get_gallery_overview(
    image_id: str, request: Request, settings: SettingsDep, db: DbDep
) -> OverviewOut:
    """The image's AI overview (#385), to whoever may see the image and, while the owner
    keeps overviews to themselves, is signed in. Read-only: no public route starts one, so
    a visitor can never spend the owner's money. The same 404 as an image that is not
    there for every way it is not this reader's to see."""
    rec = _visible(settings, db, image_id)
    row = db.get_overview(rec.id) if settings.ai_overview_on else None
    try:
        out = public_overview(row, settings, signed_in=is_authenticated(request, settings))
    except ValueError:
        # Stored by another build, or damaged: the page gets nothing rather than a guess.
        log.exception("gallery: the stored AI overview of %s does not read", rec.id)
        raise _not_found() from None
    if out is None:
        raise _not_found()
    return out


@router.get("/{image_id}/neighbours")
@router.head("/{image_id}/neighbours", include_in_schema=False)
async def get_gallery_neighbours(
    image_id: str,
    settings: SettingsDep,
    db: DbDep,
    q: QParam = "",
    kind: KindParam = None,
    since: DateParam = None,
    until: DateParam = None,
    entry: EntryParam = None,
) -> GalleryNeighbours:
    """The viewer's Previous and Next (#303): the images either side of this one in the list
    these filters give. A row the list would skip (its export files are gone) is passed over
    here too, or a step would land on "not published"."""
    _visible(settings, db, image_id)
    around = db.published_neighbours(
        image_id, _public_filter(settings, q, kind, since, until, entry)
    )
    if around is None:
        return GalleryNeighbours()

    def nearest(rows: list[ImageRecord]) -> ImageRecord | None:
        for rec in rows:
            if listable(settings, rec):
                return rec
            if not export_exists(settings, rec):
                log.warning(
                    "gallery: passing over published image %s: its export files are missing",
                    rec.id,
                )
        return None

    addresses = Addresses.load(db)
    previous, following = nearest(around.newer), nearest(around.older)
    return GalleryNeighbours(
        previous=previous.id if previous else None,
        next=following.id if following else None,
        previous_path=address_of(addresses, settings, previous) if previous else None,
        next_path=address_of(addresses, settings, following) if following else None,
        position=around.position,
        total=around.total,
    )


# A link checker or a crawler probing a gallery URL gets 200 rather than 405 (#137); FileResponse
# serves a HEAD as headers only.
@router.get("/{image_id}/files/{kind}")
@router.head("/{image_id}/files/{kind}", include_in_schema=False)
async def gallery_file(
    request: Request, image_id: str, kind: str, settings: SettingsDep, db: DbDep
) -> Response:
    rec = _visible(settings, db, image_id)
    if kind not in PUBLIC_FILE_KINDS:
        raise _not_found()
    out = render_dir(settings, image_id)
    if kind == "thumb":
        path = settings.data_dir / rec.thumb_path  # too small for a mark to read: as it is
    elif kind == "plain-export":
        # The photo without labels at full size (#437): the copy in the unlabelled set, which
        # carries the mark when there is one. Under that set's rule, so never while the
        # setting is off, and never the upload itself.
        if not _set_is_public(settings, rec, "plain"):
            raise _not_found()
        path = tiles_dir(settings, image_id, "plain") / PLAIN_DOWNLOAD
    elif active_watermark(settings) is not None:
        # Only ever a stamped copy (#303). `_visible` saw the previews; the download may not
        # be made yet, and then there is none. One made with an older text is still stamped.
        if kind == "export":
            if not download_exists(settings, image_id):
                raise _not_found()
            path = download_dir(settings, image_id) / "annotated.jpg"
        else:
            name = "preview.jpg" if kind == "preview" else "annotated_preview.jpg"
            path = previews_dir(settings, image_id) / name
    elif kind == "preview":
        path = settings.data_dir / rec.preview_path
    elif kind == "annotated-preview":
        path = out / "annotated_preview.jpg"
    else:
        path = out / "annotated.jpg"
    if not path.is_file():
        raise _not_found()
    slug = slug_of(rec.title)
    names = {"export": f"{slug}-annotated.jpg", "plain-export": f"{slug}.jpg"}
    return _file(request, path, "image/jpeg", names.get(kind))


# ASCII digits in their shortest form: one URL per tile (no "00", no other scripts' digits).
_TILE_LEVEL = re.compile(r"0|[1-9][0-9]{0,2}")
_TILE_NAME = re.compile(r"(0|[1-9][0-9]{0,5})_(0|[1-9][0-9]{0,5})")


# One tile of the viewer's pyramid (#303). The same gate as every gallery file, and the same
# cache rule: a browser keeps a tile but asks before using it again, so an unpublished image
# is gone at once. The path is built from three integers, never from the request's text, and
# only a set cut from the current export is served: tiles of an older one would not match the
# picture the page describes. For the same reason a `v` that names an earlier cut is a 404
# (#334): a viewer left open across a re-export would otherwise mix the new tiles into the old
# picture without ever noticing, and on a failed tile it reads the item again. An address with
# no `v` at all is served, as the file routes do.
@router.get("/{image_id}/tiles/{tile_set}/{level}/{name}")
@router.head("/{image_id}/tiles/{tile_set}/{level}/{name}", include_in_schema=False)
async def gallery_tile(
    request: Request,
    image_id: str,
    tile_set: str,
    level: str,
    name: str,
    settings: SettingsDep,
    db: DbDep,
    v: str | None = None,
) -> Response:
    rec = _visible(settings, db, image_id)
    named = _TILE_NAME.fullmatch(name)
    if tile_set not in TILE_SETS or not _TILE_LEVEL.fullmatch(level) or named is None:
        raise _not_found()
    if not _set_is_public(settings, rec, tile_set):
        raise _not_found()
    if v is not None and v != _tile_version(settings, rec, tile_set):
        raise _not_found()
    set_dir = tiles_dir(settings, image_id, tile_set)
    meta = read_meta(set_dir)
    path = tile_path(set_dir, meta, int(level), int(named[1]), int(named[2])) if meta else None
    if meta is None or path is None or not path.is_file():
        raise _not_found()
    return _file(request, path, MEDIA_TYPES[meta.format])


# Two public files outside /api and outside the gallery-off gate: with the gallery off the
# sitemap is empty rather than a 404, so a crawler that already knows it sees "nothing here"
# instead of an error it will retry (#187).
public_router = APIRouter(include_in_schema=False)

# The preview-card image and the page's own data live under /api, and a bot that obeys
# robots.txt (Twitterbot, LinkedIn, Google's renderer) drops a card image it may not fetch;
# the longest matching rule wins, so the two Allow lines beat the Disallow. The disallowed
# routes are owner routes that would only index as empty shells. No slash ends the gallery
# rule: the list is asked for at ``/api/gallery?…``, which a rule ending in one does not
# match, and Google's renderer drew the page with "Request failed" in the grid's place (#448).
ROBOTS = (
    "User-agent: *\nAllow: /api/gallery\nAllow: /api/health\nDisallow: /api/\n"
    "Disallow: /login\nDisallow: /setup\nDisallow: /config\nDisallow: /images/\n"
)


@public_router.api_route("/sitemap.xml", methods=PUBLIC_METHODS)
async def sitemap(request: Request, settings: SettingsDep, db: DbDep) -> Response:
    base = xml_escape(base_url(request))
    urls: list[str] = []
    if settings.public_gallery_enabled:
        urls.append(f"  <url><loc>{base}/gallery</loc></url>")
        # The Catalogues pages (#302). `/catalogues` shows the first of them and names that
        # page as its canonical URL, so it is not listed a second time.
        urls.extend(
            f"  <url><loc>{base}/catalogues/{c.key}</loc></url>" for c in collections().collections
        )
        addresses = Addresses.load(db)
        for rec in db.published_images():
            if not export_exists(settings, rec):
                log.warning(
                    "sitemap: skipping published image %s: its export files are missing", rec.id
                )
                continue
            if not listable(settings, rec):
                continue  # not in the gallery yet (#303): no page to send a crawler to
            assert rec.exported_at  # export_exists checked it
            # The page's picture, for image search (#391): the annotated preview, under the
            # address the gallery gives it (the stamped copy while a watermark is on).
            picture = xml_escape(
                base_url(request)
                + gallery_item(rec, settings=settings, addresses=None).annotated_preview_url
            )
            urls.append(
                f"  <url><loc>{base}{xml_escape(address_of(addresses, settings, rec))}</loc>"
                f"<lastmod>{xml_escape(rec.exported_at)}</lastmod>"
                f"<image:image><image:loc>{picture}</image:loc></image:image></url>"
            )
    body = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"'
        ' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n'
        + "".join(f"{url}\n" for url in urls)
        + "</urlset>\n"
    )
    return Response(body, media_type="application/xml", headers={"Cache-Control": CACHE})


@public_router.api_route("/robots.txt", methods=PUBLIC_METHODS)
async def robots(request: Request) -> PlainTextResponse:
    return PlainTextResponse(
        f"{ROBOTS}Sitemap: {base_url(request)}/sitemap.xml\n", headers={"Cache-Control": CACHE}
    )
