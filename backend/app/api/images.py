from __future__ import annotations

import asyncio
import logging
import os
import uuid
from collections import Counter
from collections.abc import Mapping
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Annotated, BinaryIO, Literal
from urllib.parse import quote

from fastapi import APIRouter, Depends, Form, HTTPException, Query, UploadFile, status
from fastapi.responses import FileResponse, JSONResponse
from starlette.requests import Request
from starlette.types import ASGIApp, Receive, Scope, Send

from ..ai.facts import facts_json, label_facts
from ..ai.overview_worker import OverviewWorker, Refused
from ..ai.view import owner_views
from ..collection_index import Entry, entry_of
from ..config import Settings, SettingsSource
from ..db import (
    PAGE_LIMIT,
    BulkDeleted,
    BulkPublished,
    BulkTags,
    CountsMoved,
    Database,
    ListFilter,
    ListStatus,
    PageDecoration,
    UnknownCursor,
    hash_of,
)
from ..fonts import list_fonts, resolved_style
from ..layout import autoplace, default_style
from ..models import (
    Annotations,
    AnnotationsUpdate,
    AutoarrangeRequest,
    BulkDeleteOut,
    BulkDeleteRequest,
    BulkPublishOut,
    BulkPublishRequest,
    BulkTagsOut,
    BulkTagsRequest,
    ExportOut,
    ExportRequest,
    GalleryCopies,
    GalleryProblems,
    GalleryRetryOut,
    ImageOut,
    ImageOverview,
    ImageRecord,
    NamePreference,
    ObjectKind,
    ObjectOut,
    Page,
    PublishRequest,
    PublishSkipped,
    RenameRequest,
    SolveHints,
    SolveObject,
    SolveStatus,
    StyleConfig,
    TagsRequest,
    utcnow_iso,
)
from ..objects import kind_of
from ..render import render_annotated
from ..solver.nova import job_log_url, status_url
from ..storage import (
    UnsupportedImageError,
    delete_image_files,
    export_exists,
    format_of,
    image_dir,
    image_files_gone,
    make_derivatives,
    normalised_extension,
    probe_image,
    read_taken_on,
    render_dir,
    slug_of,
)
from ..tags import named_ids
from ..tile_worker import TileWorker
from ..worker import SolveWorker
from .deps import (
    AiWorkerDep,
    DbDep,
    SettingsDep,
    TileWorkerDep,
    WorkerDep,
    is_authenticated,
    require_owner,
    unauthorized_response,
)
from .errors import DISK_FULL_ERRNOS

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/images", tags=["images"], dependencies=[Depends(require_owner)])

COPY_CHUNK = 1024 * 1024
# Room for the multipart framing and the title field on top of the file itself.
UPLOAD_ENVELOPE_BYTES = 64 * 1024
FileKind = Literal["original", "preview", "thumb", "annotated-preview"]


UNSUPPORTED_TYPE_MESSAGE = "Unsupported file type. Upload a JPG, PNG or TIFF."


class UploadTooLargeError(ValueError):
    pass


def too_large_detail(settings: Settings) -> str:
    return f"File is larger than the {settings.max_upload_mb} MB upload limit."


class UploadGuard:
    """Turn an upload away before its body is parsed: not signed in, or too large.

    FastAPI parses the multipart form before the route or its dependencies run, so a
    multi-gigabyte POST would otherwise fill temp space before ``upload_image`` could say
    no -- and an anonymous caller would have their body spooled, then learn the site's
    upload limit from a 413, before ``require_owner`` ever ran. The sign-in check therefore
    comes first. Requests without a usable
    Content-Length (chunked) fall through to the streaming cap in ``_copy_limited``, which
    stays the backstop for everything.
    """

    def __init__(self, app: ASGIApp, settings_source: SettingsSource) -> None:
        self._app = app
        self._source = settings_source

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope["type"] == "http"
            and scope["method"] == "POST"
            and _route_path(scope) == router.prefix
        ):
            settings = self._source.current()
            if not is_authenticated(Request(scope), settings):
                await unauthorized_response()(scope, receive, send)
                return
            declared = _declared_length(scope)
            if declared is not None and declared > (
                settings.max_upload_mb * 1024 * 1024 + UPLOAD_ENVELOPE_BYTES
            ):
                response = JSONResponse(
                    {"detail": too_large_detail(settings)},
                    status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                )
                await response(scope, receive, send)
                return
        await self._app(scope, receive, send)


def _route_path(scope: Scope) -> str:
    """The path the router sees: ASGI's ``path`` includes ``root_path``, routing strips it
    (a sub-path deployment, ``uvicorn --root-path /astro``, #40)."""
    path: str = scope["path"]
    root: str = scope.get("root_path", "")
    return path.removeprefix(root) if root else path


def _declared_length(scope: Scope) -> int | None:
    for name, value in scope["headers"]:
        if name == b"content-length":
            return int(value) if value.isdigit() else None
    return None


def _copy_limited(src: BinaryIO, dest: Path, limit: int) -> int:
    total = 0
    with dest.open("wb") as out:
        while chunk := src.read(COPY_CHUNK):
            total += len(chunk)
            if total > limit:
                raise UploadTooLargeError(total)
            out.write(chunk)
    return total


UNKNOWN_TELESCOPE = "That telescope is no longer in Config. Reload the page and choose again."
UNKNOWN_SITE = "That site is no longer in Config. Reload the page and choose again."
NO_TAG_NAMED = "Name the telescope or the site to change."
_TAG_KEYS = frozenset({"equipment_id", "site_id"})
COUNTS_MOVED = "The photos have changed since they were counted. Check the numbers again."


def known_tags(
    settings: Settings, equipment_id: str | None, site_id: str | None
) -> tuple[str | None, str | None]:
    """Each id as given when the config holds it, else None: a photo whose telescope or site
    was removed reads as having none (#510)."""
    telescopes = {e.id for e in settings.equipment}
    sites = {s.id for s in settings.observer_sites}
    return (
        equipment_id if equipment_id in telescopes else None,
        site_id if site_id in sites else None,
    )


def _require_known(settings: Settings, equipment_id: str | None, site_id: str | None) -> None:
    """422 in plain words for an id the config does not hold. The id is never echoed."""
    known = known_tags(settings, equipment_id, site_id)
    if equipment_id is not None and known[0] is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, UNKNOWN_TELESCOPE)
    if site_id is not None and known[1] is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, UNKNOWN_SITE)


def resolve_upload_tags(
    settings: Settings,
    equipment_id: str | None,
    site_id: str | None,
    *,
    equipment_said: bool,
    site_said: bool,
) -> tuple[str | None, str | None]:
    """What an upload's two fields mean (#510). Not said: the config's default (none when the
    list is empty). Said as nothing (null or an empty string): none. Said as an id: that id,
    or 422 when the config does not hold it."""
    telescope = (equipment_id or None) if equipment_said else settings.equipment_default
    site = (site_id or None) if site_said else settings.observer_default_site
    _require_known(settings, telescope, site)
    return telescope, site


def image_out(
    rec: ImageRecord,
    settings: Settings,
    object_count: int,
    annotations_hash: str | None,
    gallery: GalleryCopies | None = None,
    overview: ImageOverview | None = None,
) -> ImageOut:
    base = f"/api/images/{rec.id}"
    exported = quote(rec.exported_at) if rec.exported_at else None
    equipment_id, site_id = known_tags(settings, rec.equipment_id, rec.site_id)
    return ImageOut(
        equipment_id=equipment_id,
        site_id=site_id,
        id=rec.id,
        title=rec.title,
        original_name=rec.original_name,
        created_at=rec.created_at,
        taken_on=rec.taken_day,
        updated_at=rec.updated_at,
        width=rec.width,
        height=rec.height,
        solve_status=rec.solve_status,
        solve_error=rec.solve_error,
        check_available=rec.check_available,
        nova_submission_id=rec.nova_submission_id,
        nova_job_id=rec.nova_job_id,
        nova_status_url=(
            status_url(settings.nova_base_url, rec.nova_submission_id)
            if rec.nova_submission_id is not None
            else None
        ),
        nova_job_log_url=(
            job_log_url(settings.nova_base_url, rec.nova_job_id)
            if rec.nova_job_id is not None
            else None
        ),
        calibration=rec.calibration,
        published=rec.published,
        object_count=object_count,
        exported_at=rec.exported_at,
        annotations_hash=annotations_hash,
        exported_hash=rec.exported_hash,
        original_format=(fmt.name if (fmt := format_of(Path(rec.original_path))) else "image"),
        preview_url=f"{base}/files/preview",
        thumb_url=f"{base}/files/thumb",
        original_url=f"{base}/files/original",
        annotated_preview_url=f"{base}/files/annotated-preview?v={exported}" if exported else None,
        export_url=f"{base}/export?v={exported}" if exported else None,
        gallery=gallery,
        overview=overview,
    )


def _image_out_for(
    db: Database,
    settings: Settings,
    rec: ImageRecord,
    gallery: GalleryCopies | None = None,
    overview: ImageOverview | None = None,
) -> ImageOut:
    """``image_out`` for one stored record. ``gallery`` stays None for a row just handed to
    the solver: until it is solved again nothing of it is public."""
    return image_out(
        rec, settings, db.count_objects(rec.id), db.annotations_hash(rec.id), gallery, overview
    )


async def _image_with_gallery(
    db: Database,
    settings: Settings,
    tile_worker: TileWorker,
    ai_worker: OverviewWorker,
    rec: ImageRecord,
) -> ImageOut:
    """``_image_out_for`` with the state of the record's gallery copies (#333) and of its AI
    overview (#385)."""
    return _image_out_for(
        db, settings, rec, await tile_worker.gallery_one(rec), owner_views(ai_worker, [rec])[rec.id]
    )


def _get_or_404(db: Database, image_id: str) -> ImageRecord:
    rec = db.get_image(image_id)
    if rec is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Image not found.")
    return rec


def _start_solve(
    db: Database,
    settings: Settings,
    worker: SolveWorker,
    image_id: str,
    status_: SolveStatus,
    extra: Mapping[str, object] | None = None,
) -> ImageOut:
    """The one way a route hands a row to the worker: the status moves, the previous failure is
    cleared (``solve_error``/``solve_failure`` describe a FAILED row only), the row is queued,
    and the response is re-read so it carries the database's ``updated_at``."""
    fields: dict[str, object] = {
        "solve_status": status_,
        "solve_error": None,
        "solve_failure": None,
    }
    fields.update(extra or {})
    db.update_image(image_id, fields)
    worker.enqueue(image_id)
    return _image_out_for(db, settings, _get_or_404(db, image_id))


def _abandoned(rec: ImageRecord, worker: SolveWorker) -> bool:
    """A row left in ``solving`` that no solve will report back for (#80): the worker is not on
    it and has not queued it (a crash guard dropped it, or it was re-queued at a start that did
    not finish), and nothing has touched it for a whole solve timeout. Re-solve may take it
    back; the Images page offers that after the same wait."""
    if rec.solve_status != SolveStatus.SOLVING or worker.owns(rec.id):
        return False
    touched = datetime.fromisoformat(rec.updated_at)
    if touched.tzinfo is None:
        touched = touched.replace(tzinfo=UTC)
    return (datetime.now(UTC) - touched).total_seconds() > worker.timeout


def _require_idle(rec: ImageRecord) -> None:
    """409 when a solve is already queued or running: neither route may touch the row then."""
    if rec.busy:
        raise HTTPException(status.HTTP_409_CONFLICT, IN_PROGRESS_MESSAGE)


@router.post("", status_code=status.HTTP_201_CREATED)
async def upload_image(
    request: Request,
    file: UploadFile,
    settings: SettingsDep,
    db: DbDep,
    worker: WorkerDep,
    title: Annotated[str | None, Form()] = None,
    equipment_id: Annotated[str | None, Form(max_length=32)] = None,
    site_id: Annotated[str | None, Form(max_length=32)] = None,
) -> ImageOut:
    filename = file.filename or ""
    if normalised_extension(filename) is None:
        raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, UNSUPPORTED_TYPE_MESSAGE)
    # Before a byte is kept. An empty form field reaches the parameters as None, the same as
    # one left out, so which of the two it was is read from the form itself (parsed once,
    # cached by Starlette).
    form = await request.form()
    tags = resolve_upload_tags(
        settings,
        equipment_id,
        site_id,
        equipment_said="equipment_id" in form,
        site_said="site_id" in form,
    )
    limit = settings.max_upload_mb * 1024 * 1024
    image_id = str(uuid.uuid4())
    upload_path = start_image_dir(settings, image_id)
    try:
        await asyncio.to_thread(_copy_limited, file.file, upload_path, limit)
    except UploadTooLargeError:
        delete_image_files(settings, image_id)
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, too_large_detail(settings)) from None
    except Exception:
        delete_image_files(settings, image_id)
        raise
    return await ingest_upload(settings, db, worker, image_id, upload_path, filename, title, tags)


def start_image_dir(settings: Settings, image_id: str) -> Path:
    """A fresh image directory; returns where the incoming bytes go before they are probed."""
    directory = image_dir(settings, image_id)
    directory.mkdir(parents=True, exist_ok=False)
    return directory / "original.upload"


async def ingest_upload(
    settings: Settings,
    db: Database,
    worker: SolveWorker,
    image_id: str,
    upload_path: Path,
    filename: str,
    title: str | None,
    tags: tuple[str | None, str | None] = (None, None),
) -> ImageOut:
    """The one path from bytes on disk to a queued image row, shared by the single-shot upload
    and the chunked one (#166): probe, derivatives, row, enqueue. Any failure leaves nothing
    behind on disk."""
    directory = upload_path.parent
    try:
        # The stored extension follows the detected format, not the upload's file name.
        width, height, ext = await asyncio.to_thread(probe_image, upload_path)
        original = upload_path.with_name(f"original.{ext}")
        upload_path.rename(original)
        preview, thumb = await asyncio.to_thread(make_derivatives, original, directory)
        taken_on = await asyncio.to_thread(read_taken_on, original)
        now = utcnow_iso()
        rec = ImageRecord(
            id=image_id,
            created_at=now,
            updated_at=now,
            title=(title or "").strip() or Path(filename).stem or "Untitled",
            original_name=Path(filename).name,
            original_path=original.relative_to(settings.data_dir).as_posix(),
            preview_path=preview.relative_to(settings.data_dir).as_posix(),
            thumb_path=thumb.relative_to(settings.data_dir).as_posix(),
            width=width,
            height=height,
            equipment_id=tags[0],
            site_id=tags[1],
            taken_on=taken_on,
        )
        db.insert_image(rec)
        worker.enqueue(image_id)
    except UnsupportedImageError as exc:
        delete_image_files(settings, image_id)
        raise HTTPException(
            status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, f"Not a usable image: {exc}"
        ) from None
    except OSError as exc:
        delete_image_files(settings, image_id)
        if exc.errno in DISK_FULL_ERRNOS:
            raise HTTPException(
                status.HTTP_507_INSUFFICIENT_STORAGE, "The server is out of disk space."
            ) from None
        raise
    except Exception:  # any failure before the row exists leaves nothing behind on disk
        delete_image_files(settings, image_id)
        raise
    return image_out(rec, settings, 0, None)


# 410, not the 422 of a malformed parameter: the list page falls back to the top on a gone
# cursor and shows anything else as it is (#227).
PAGE_GONE = "That page is no longer available; reload the list."

LimitParam = Annotated[int, Query(ge=1, le=100)]
BeforeParam = Annotated[str | None, Query(min_length=1)]
#: The search box (SPEC § 8): title or any object name, case- and space-insensitive.
QParam = Annotated[str, Query(max_length=200)]
#: `status` on the wire; `status_filter` in the handler, where `status` is fastapi's module.
StatusParam = Annotated[ListStatus | None, Query(alias="status")]
PublishedParam = Annotated[bool | None, Query()]
#: Public filters (SPEC § 8): an object kind stored at insert, and upload days in UTC.
KindParam = Annotated[ObjectKind | None, Query()]
DateParam = Annotated[date | None, Query()]
UNKNOWN_ENTRY = "Unknown catalogue entry."


def parse_entry(entry: Annotated[str | None, Query()] = None) -> Entry | None:
    """The list filter's ``entry=collection:designation`` (#302) as an index key. The
    designation is matched the way a catalogue name is (``messier:m42``); anything that is not
    an entry of the named collection is a 422."""
    if entry is None:
        return None
    collection, _, designation = entry.partition(":")
    found = entry_of(designation)
    if found is None or found[0] != collection.strip().casefold():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, UNKNOWN_ENTRY)
    return found


#: Public filter: one catalogue entry, ``messier:M 42``, already resolved for the handler.
EntryParam = Annotated[Entry | None, Depends(parse_entry)]
#: Owner's filter (#333): the published images whose gallery copies are given up on or being
#: made. Both, so that an image stays listed while it is retried and if that fails again.
GalleryParam = Annotated[Literal["not_ready"] | None, Query()]


async def _list_filter(
    settings: Settings,
    tile_worker: TileWorker,
    q: str,
    status_filter: ListStatus | None,
    published: bool | None,
    kind: ObjectKind | None,
    since: date | None,
    until: date | None,
    entry: Entry | None,
    gallery: Literal["not_ready"] | None,
) -> ListFilter:
    """The owner's list as its query parameters name it. One place, so that the list and
    whatever acts on "every photo that matches" (#510) can never mean two things."""
    ids: frozenset[str] | None = None
    if gallery == "not_ready":
        failed, preparing = await tile_worker.not_ready()
        ids = frozenset(failed) | frozenset(preparing)
    named = named_ids(settings, q, public=False)
    return ListFilter(
        q=q,
        equipment_ids=named[0],
        site_ids=named[1],
        status=status_filter,
        published=published,
        kind=kind,
        since=since,
        until=until,
        entry=entry,
        ids=ids,
    )


BOTH_TARGETS = "Give the photos by id or by the list's filters, not both."


async def _bulk_filter(
    ids: list[str] | None,
    settings: Settings,
    tile_worker: TileWorker,
    q: str,
    status_filter: ListStatus | None,
    published: bool | None,
    kind: ObjectKind | None,
    since: date | None,
    until: date | None,
    entry: Entry | None,
    gallery: Literal["not_ready"] | None,
) -> ListFilter:
    """The photos a bulk request is about (#513): the ones it names by id, or what the
    list's own parameters give. Named photos are those and no others, so a request that
    gives both is refused: narrowing the ids by a filter the page did not show would act on
    fewer photos than the owner ticked, without a word."""
    if ids is None:
        return await _list_filter(
            settings, tile_worker, q, status_filter, published, kind, since, until, entry, gallery
        )
    if q or any(
        p is not None for p in (status_filter, published, kind, since, until, entry, gallery)
    ):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, BOTH_TARGETS)
    return ListFilter(ids=frozenset(ids))


@router.get("")
async def list_images(
    settings: SettingsDep,
    db: DbDep,
    tile_worker: TileWorkerDep,
    ai_worker: AiWorkerDep,
    limit: LimitParam = PAGE_LIMIT,
    before: BeforeParam = None,
    q: QParam = "",
    status_filter: StatusParam = None,
    published: PublishedParam = None,
    kind: KindParam = None,
    since: DateParam = None,
    until: DateParam = None,
    entry: EntryParam = None,
    gallery: GalleryParam = None,
) -> Page[ImageOut]:
    chosen = await _list_filter(
        settings, tile_worker, q, status_filter, published, kind, since, until, entry, gallery
    )
    try:
        page = db.list_images(limit, before, chosen)
    except UnknownCursor:
        raise HTTPException(status.HTTP_410_GONE, PAGE_GONE) from None
    decorations = db.page_decorations([rec.id for rec in page.items])
    states = await tile_worker.gallery_of(page.items)
    overviews = owner_views(ai_worker, page.items)
    return Page(
        items=[
            image_out(
                rec,
                settings,
                *decorations.get(rec.id, PageDecoration(0, None)),
                states[rec.id],
                overviews[rec.id],
            )
            for rec in page.items
        ],
        next=page.next,
    )


# The two fixed paths come before the ``/{image_id}`` routes of their method, so that neither
# is taken for an image's id.
@router.get("/gallery-problems")
async def gallery_problems(tile_worker: TileWorkerDep) -> GalleryProblems:
    """How many published images' gallery copies are given up on, and how many are being
    made (#333): the Images page's notice, and its reason to keep asking."""
    failed, preparing = await tile_worker.not_ready()
    return GalleryProblems(failed=len(failed), preparing=len(preparing))


@router.post("/gallery-retry")
async def retry_gallery_copies(tile_worker: TileWorkerDep) -> GalleryRetryOut:
    """Try again for every image given up on."""
    return GalleryRetryOut(queued=await tile_worker.retry_failed())


@router.post("/tags")
async def tag_matching_images(
    body: BulkTagsRequest,
    settings: SettingsDep,
    db: DbDep,
    tile_worker: TileWorkerDep,
    q: QParam = "",
    status_filter: StatusParam = None,
    published: PublishedParam = None,
    kind: KindParam = None,
    since: DateParam = None,
    until: DateParam = None,
    entry: EntryParam = None,
    gallery: GalleryParam = None,
) -> BulkTagsOut:
    """The telescope, the site or both for every photo the list's own search and filters
    give (#510), not only the cards a page has loaded; with ``trim_titles`` a hand-typed copy
    of their names leaves the end of the titles. Like a rename, nothing else about a photo is
    touched. ``dry_run`` answers the numbers first: there is no undo."""
    changes = {name: getattr(body, name) for name in sorted(body.model_fields_set & _TAG_KEYS)}
    # A dry run may name nothing: the page asks how many match before the owner has chosen.
    if not changes and not body.trim_titles and not body.dry_run:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, NO_TAG_NAMED)
    _require_known(settings, changes.get("equipment_id"), changes.get("site_id"))
    chosen = await _bulk_filter(
        body.ids,
        settings,
        tile_worker,
        q,
        status_filter,
        published,
        kind,
        since,
        until,
        entry,
        gallery,
    )
    expect = (
        None
        if body.expect is None
        else BulkTags(
            body.expect.matched,
            body.expect.changed,
            body.expect.trimmed,
            seen=body.expect.seen or "",
        )
    )
    try:
        found = await asyncio.to_thread(
            db.tag_matching,
            chosen,
            changes,
            trim=body.trim_titles,
            names=(
                {e.id: e.name for e in settings.equipment},
                {s.id: s.name for s in settings.observer_sites},
            ),
            dry_run=body.dry_run,
            expect=expect,
        )
    except CountsMoved:
        raise HTTPException(status.HTTP_409_CONFLICT, COUNTS_MOVED) from None
    if not body.dry_run:
        log.info(
            "tags: set for %d matching photos; %d changed telescope or site, %d titles shortened",
            found.matched,
            found.changed,
            found.trimmed,
        )
    return BulkTagsOut(
        matched=found.matched,
        changed=found.changed,
        trimmed=found.trimmed,
        applied=not body.dry_run,
        seen=found.seen,
    )


async def _remove_files(
    settings: Settings, db: Database, tile_worker: TileWorker, image_id: str
) -> bool:
    """Remove a deleted photo's files; False when some are still on disk. The delete noted
    in the database that they were to go (#524): the note is taken away only once they are
    seen to be gone, so what a restart or a stubborn file leaves here is removed at the
    next start. Never raises: the row is gone, and the answer must not say otherwise."""
    try:
        tile_worker.forget(image_id)
        await asyncio.to_thread(delete_image_files, settings, image_id)
        if not image_files_gone(settings, image_id):
            return False
    except Exception:
        log.exception("delete: removing one photo's files failed")
        return False
    # A cut or an export that began before the row went may still write the photo's render
    # folder back (the tile worker removes what its own cut wrote, unless the app stops
    # first). While one holds the lock the note stays: the next start removes whatever is
    # there then, and nothing if nothing is. None begins for a photo without a row: a cut
    # and an export each read the row again once they hold the lock.
    if tile_worker.lock.locked():
        return True
    try:
        await asyncio.to_thread(db.files_removed, [image_id])
    except Exception:
        # The files are gone; the next start finds nothing on disk and clears the note.
        log.exception("delete: the files went, but the note that they were to go stays")
    return True


@router.post("/delete")
async def delete_images(
    body: BulkDeleteRequest, settings: SettingsDep, db: DbDep, tile_worker: TileWorkerDep
) -> BulkDeleteOut:
    """Delete the photos named by id (#513), each as ``DELETE /images/{id}`` does: its row,
    what is remembered of its tiles, its files. By id only: this route has no "every photo
    the filters give", and the list's query parameters mean nothing to it."""
    e = body.expect
    expect = None if e is None else BulkDeleted(e.matched, e.published, seen=e.seen or "")
    try:
        found = await asyncio.to_thread(
            db.delete_many, body.ids, dry_run=body.dry_run, expect=expect
        )
    except CountsMoved:
        raise HTTPException(status.HTTP_409_CONFLICT, COUNTS_MOVED) from None
    if not body.dry_run:
        # The rows are gone by now: a photo whose files do not go must not keep the others'
        # on disk, nor turn the answer into an error that would say nothing was deleted.
        failed = 0
        for image_id in found.deleted_ids:
            failed += not await _remove_files(settings, db, tile_worker, image_id)
        log.info("delete: %d photos deleted; %d left files behind", found.matched, failed)
    return BulkDeleteOut(
        matched=found.matched,
        published=found.published,
        applied=not body.dry_run,
        seen=found.seen,
    )


@router.post("/published")
async def publish_matching_images(
    body: BulkPublishRequest,
    settings: SettingsDep,
    db: DbDep,
    tile_worker: TileWorkerDep,
    ai_worker: AiWorkerDep,
    q: QParam = "",
    status_filter: StatusParam = None,
    published: PublishedParam = None,
    kind: KindParam = None,
    since: DateParam = None,
    until: DateParam = None,
    entry: EntryParam = None,
    gallery: GalleryParam = None,
) -> BulkPublishOut:
    """Publish or unpublish the photos named by id, or every photo the list's filters give
    (#513). A photo that cannot be published (not solved, no export) is left and counted, as
    is one already in the wanted state; each photo that changes gets what the single
    ``PUT /images/{id}/published`` does for it."""
    chosen = await _bulk_filter(
        body.ids,
        settings,
        tile_worker,
        q,
        status_filter,
        published,
        kind,
        since,
        until,
        entry,
        gallery,
    )

    def why_not(rec: ImageRecord) -> Literal["unsolved", "unexported"] | None:
        if rec.solve_status != SolveStatus.SOLVED:
            return "unsolved"
        return None if export_exists(settings, rec) else "unexported"

    e = body.expect
    expect = (
        None
        if e is None
        else BulkPublished(
            e.matched, e.changed, e.unsolved, e.unexported, e.already, seen=e.seen or ""
        )
    )
    try:
        found = await asyncio.to_thread(
            db.publish_matching,
            chosen,
            body.published,
            why_not=why_not,
            dry_run=body.dry_run,
            expect=expect,
        )
    except CountsMoved:
        raise HTTPException(status.HTTP_409_CONFLICT, COUNTS_MOVED) from None
    if not body.dry_run:
        # The photos are published by now, whatever happens here: one whose follow-up fails
        # must not cost the others theirs, nor turn the answer into an error that would say
        # nothing was done. It is logged. Its tiles are queued the next time its gallery
        # state is read (the page's own refresh) or at the next start; its AI overview, if
        # it was never offered, waits for the owner to ask.
        failed = 0
        for image_id in found.changed_ids:
            try:
                if body.published:
                    rec = db.get_image(image_id)
                    if rec is None or not rec.published:
                        continue  # deleted or unpublished again in the moment since
                    tile_worker.enqueue(image_id)
                    ai_worker.on_published(rec)
                else:
                    tile_worker.forget(image_id)
            except Exception:
                failed += 1
                log.exception("published: the follow-up work for one photo failed")
        if failed:
            log.error("published: %d of %d photos were not queued", failed, found.changed)
        log.info(
            "published: %s %d photos; %d left as they were",
            "published" if body.published else "unpublished",
            found.changed,
            found.matched - found.changed,
        )
    return BulkPublishOut(
        matched=found.matched,
        changed=found.changed,
        skipped=PublishSkipped(
            unsolved=found.unsolved, unexported=found.unexported, already=found.already
        ),
        applied=not body.dry_run,
        seen=found.seen,
    )


RETRY_NEEDS_PUBLISH = "Publish the image first."


@router.post("/{image_id}/gallery-retry")
async def retry_gallery_copy(
    image_id: str,
    settings: SettingsDep,
    db: DbDep,
    tile_worker: TileWorkerDep,
    ai_worker: AiWorkerDep,
) -> ImageOut:
    """Try again for one image: what is remembered of its failures goes and its work is
    queued. Harmless for an image that lacks nothing (a current set is kept)."""
    rec = _get_or_404(db, image_id)
    if not rec.published:
        raise HTTPException(status.HTTP_409_CONFLICT, RETRY_NEEDS_PUBLISH)
    tile_worker.enqueue(image_id)
    return await _image_with_gallery(db, settings, tile_worker, ai_worker, rec)


@router.get("/{image_id}")
async def get_image(
    image_id: str,
    settings: SettingsDep,
    db: DbDep,
    tile_worker: TileWorkerDep,
    ai_worker: AiWorkerDep,
) -> ImageOut:
    return await _image_with_gallery(
        db, settings, tile_worker, ai_worker, _get_or_404(db, image_id)
    )


@router.delete("/{image_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_image(
    image_id: str, settings: SettingsDep, db: DbDep, tile_worker: TileWorkerDep
) -> None:
    if not db.delete_image(image_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Image not found.")
    if not await _remove_files(settings, db, tile_worker, image_id):
        log.warning("delete: a deleted photo left files behind; the next start tries again")


PUBLISH_NEEDS_EXPORT = "Export the image before publishing it."


@router.put("/{image_id}/published")
async def set_published(
    image_id: str,
    body: PublishRequest,
    settings: SettingsDep,
    db: DbDep,
    tile_worker: TileWorkerDep,
    ai_worker: AiWorkerDep,
) -> ImageOut:
    rec = _get_or_404(db, image_id)
    if body.published and not export_exists(settings, rec):
        raise HTTPException(status.HTTP_409_CONFLICT, PUBLISH_NEEDS_EXPORT)
    if rec.published != body.published:  # a no-op must not bump updated_at
        db.update_image(image_id, {"published": body.published})
        rec = _get_or_404(db, image_id)
        if rec.published:
            tile_worker.enqueue(image_id)  # the viewer's tiles (#303); a current set is kept
            ai_worker.on_published(rec)  # its AI overview, unless these labels have one (#385)
        else:
            tile_worker.forget(image_id)  # nothing of it is public: no failure to remember
    return await _image_with_gallery(db, settings, tile_worker, ai_worker, rec)


@router.post("/{image_id}/overview")
async def request_overview(
    image_id: str,
    settings: SettingsDep,
    db: DbDep,
    tile_worker: TileWorkerDep,
    ai_worker: AiWorkerDep,
) -> ImageOut:
    """The owner asks for this image's AI overview (#385): Write the overview, Retry,
    Regenerate. It is written in the background; 409 says in a sentence why it cannot be."""
    rec = _get_or_404(db, image_id)
    try:
        ai_worker.request(image_id)
    except Refused as refused:
        raise HTTPException(status.HTTP_409_CONFLICT, refused.sentence) from None
    return await _image_with_gallery(db, settings, tile_worker, ai_worker, rec)


@router.put("/{image_id}/title")
async def rename_image(
    image_id: str,
    body: RenameRequest,
    settings: SettingsDep,
    db: DbDep,
    tile_worker: TileWorkerDep,
    ai_worker: AiWorkerDep,
) -> ImageOut:
    """Everything that shows the title reads the row (cards, editor header, gallery and its
    served head tags, the search, the export's download name), so a rename touches nothing
    else (#231)."""
    rec = _get_or_404(db, image_id)
    if rec.title != body.title:  # a no-op must not bump updated_at
        # While a solve is queued or running, updated_at is the solve's clock (the abandonment
        # guard, the card's "stuck" rule), so the name lands without the stamp; the solve's own
        # end stamps the row. A rename right after an upload is the common case.
        db.update_image(image_id, {"title": body.title}, stamp=not rec.busy)
        rec = _get_or_404(db, image_id)
    return await _image_with_gallery(db, settings, tile_worker, ai_worker, rec)


@router.put("/{image_id}/tags")
async def tag_image(
    image_id: str,
    body: TagsRequest,
    settings: SettingsDep,
    db: DbDep,
    tile_worker: TileWorkerDep,
    ai_worker: AiWorkerDep,
) -> ImageOut:
    """The photo's telescope and site (#510). Like a rename it touches the row alone: not the
    export, its hash, the gallery copies or the overview; and it leaves a running solve's
    clock be. Only the keys sent are written."""
    rec = _get_or_404(db, image_id)
    sent = {name: getattr(body, name) for name in sorted(body.model_fields_set)}
    if not sent:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, NO_TAG_NAMED)
    _require_known(settings, sent.get("equipment_id"), sent.get("site_id"))
    changed = {name: value for name, value in sent.items() if getattr(rec, name) != value}
    if changed:  # a no-op must not bump updated_at
        db.update_image(image_id, changed, stamp=not rec.busy)
        rec = _get_or_404(db, image_id)
    return await _image_with_gallery(db, settings, tile_worker, ai_worker, rec)


@router.post("/{image_id}/solve")
async def solve_image(
    image_id: str,
    settings: SettingsDep,
    db: DbDep,
    worker: WorkerDep,
    hints: SolveHints | None = None,
) -> ImageOut:
    rec = _get_or_404(db, image_id)
    if not _abandoned(rec, worker):
        _require_idle(rec)
    return _start_solve(db, settings, worker, image_id, SolveStatus.PENDING, {"solve_hints": hints})


@router.post("/{image_id}/check")
async def check_solve(
    image_id: str, settings: SettingsDep, db: DbDep, worker: WorkerDep
) -> ImageOut:
    """Check again (#10): resume polling the stored nova submission/job of a row that timed
    out, instead of uploading the image again — the solve deadline (15 minutes by default) may
    have passed while nova was still working. The worker's resume branch does the polling; a
    stored job id skips the submission poll. Nothing about the row changes except the status
    and the cleared error, so the stored scale hints and ``solve_scale`` keep describing the
    attempt being resumed.
    Any other failure is refused (``ImageRecord.check_available``)."""
    rec = _get_or_404(db, image_id)
    _require_idle(rec)
    if rec.solve_status == SolveStatus.SOLVED:
        raise HTTPException(status.HTTP_409_CONFLICT, ALREADY_SOLVED_MESSAGE)
    if not rec.check_available:
        raise HTTPException(status.HTTP_409_CONFLICT, NOT_RESUMABLE_MESSAGE)
    return _start_solve(db, settings, worker, image_id, SolveStatus.SOLVING)


@router.get("/{image_id}/objects")
async def list_objects(image_id: str, db: DbDep) -> list[ObjectOut]:
    _get_or_404(db, image_id)
    ann = db.get_annotations(image_id)
    preference: NamePreference = ann.style.name_preference if ann else "popular"
    return [_object_out(o, preference) for o in db.get_objects(image_id)]


def _object_out(o: SolveObject, preference: NamePreference) -> ObjectOut:
    return ObjectOut(
        id=o.id,
        catalog_names=o.catalog_names,
        primary_name=o.primary_name_for(preference),
        type=o.type,
        # Stored at insert (schema 8), so the list's kind filter reports the same bucket.
        kind=o.kind or kind_of(o),
        x=o.x,
        y=o.y,
        radius=o.radius,
    )


@router.get("/{image_id}/annotations")
async def get_annotations(image_id: str, settings: SettingsDep, db: DbDep) -> Annotations:
    """The stored layout, also during a re-solve: the editor shows it read-only then
    (SPEC § 6) and the write routes refuse it (``_editable_layout``)."""
    _, ann = _stored_layout(db, image_id)
    resolved = resolved_style(settings.fonts_dir, ann.style)
    fallback = ann.style.font_file if resolved.font_file != ann.style.font_file else None
    return ann.model_copy(update={"style": resolved, "font_fallback": fallback})


@router.get("/{image_id}/default-style")
async def image_default_style(image_id: str, settings: SettingsDep, db: DbDep) -> StyleConfig:
    """The style a fresh solve of this image would get: size-relative built-ins with the site's
    ``default_style`` on top. The Style tab's "Reset to site defaults" (SPEC § 6.3)."""
    rec = _get_or_404(db, image_id)
    return default_style(rec.width, rec.height, settings.fonts_dir, settings.default_style)


SOLVING_MESSAGE = "The image is still being solved; try again when it is done."
IN_PROGRESS_MESSAGE = "A solve is already in progress."
NOT_RESUMABLE_MESSAGE = (
    "There is no nova.astrometry.net job to resume for this image; use Re-solve."
)
ALREADY_SOLVED_MESSAGE = "This image is already solved; use Re-solve to solve it again."
CONFLICT_MESSAGE = "This image was changed elsewhere. Reload to continue editing."
NOT_SOLVED_MESSAGE = "Image has not been solved yet."
# A document whose labels do not match the image's objects is stale (#115): a 409 like the version
# mismatch, so the editor offers Reload rather than a Retry that can never succeed. Which check
# failed is logged, not told.
OBJECTS_CHANGED_MESSAGE = "This image's objects changed; reload the editor."
FONT_MESSAGE = "style.font_file is not a bundled font."


def _check_version(doc: AnnotationsUpdate, stored: Annotations, image_id: str) -> None:
    """409 when the editor's document is not the stored version. Checked BEFORE
    ``_validate_document``: a stale document may name objects that no longer exist after a
    re-solve, and "reload" must win over a labels error (the compare-and-swap in the PUT
    still guards the write under a race)."""
    if doc.version != stored.version:
        log.info(
            "annotations for %s: stale version %d, stored %d", image_id, doc.version, stored.version
        )
        raise HTTPException(status.HTTP_409_CONFLICT, CONFLICT_MESSAGE)


def _layout_or_404(db: Database, image_id: str) -> Annotations:
    """The stored layout; 404 when there is none (never solved). The one "is this image
    solved" test (#68): the layout row is written by the first successful solve and survives
    a failed re-solve (SPEC § 5), so its existence is the test, not the status."""
    ann = db.get_annotations(image_id)
    if ann is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_SOLVED_MESSAGE)
    return ann


def _stored_layout(db: Database, image_id: str) -> tuple[ImageRecord, Annotations]:
    """The image and its stored layout for GET, also during a re-solve: the editor shows the
    previous layout read-only then (SPEC § 6)."""
    rec = _get_or_404(db, image_id)
    return rec, _layout_or_404(db, image_id)


def _editable_layout(db: Database, image_id: str) -> tuple[ImageRecord, Annotations]:
    """The same for the routes that change or render the layout: 409 while the worker owns the
    row, checked first so a first solve in flight reads as "still being solved" rather than
    "not solved"."""
    rec = _get_or_404(db, image_id)
    if rec.busy:
        raise HTTPException(status.HTTP_409_CONFLICT, SOLVING_MESSAGE)
    return rec, _layout_or_404(db, image_id)


def _validate_document(
    doc: AnnotationsUpdate, objects: list[SolveObject], settings: Settings, image_id: str
) -> None:
    """What the models cannot check. The document must list every one of the image's objects
    exactly once (the server always emits one label per object; a shorter list would silently
    delete labels on a full-replace PUT): duplicate, unknown and missing ids are each logged as
    their own cause and answered with one 409, the stale-document sentence (#115). A font that is
    not bundled is a plain 422. Messages never repeat the submitted value (CLAUDE.md); the
    offending ids go to the server log only.
    """
    ids = [lab.object_id for lab in doc.labels]
    known = {o.id for o in objects}
    duplicates = sorted(i for i, n in Counter(ids).items() if n > 1)
    if duplicates:
        log.info("annotations for %s rejected: duplicate object ids %s", image_id, duplicates)
        raise HTTPException(status.HTTP_409_CONFLICT, OBJECTS_CHANGED_MESSAGE)
    unknown = sorted(set(ids) - known)
    if unknown:
        log.info("annotations for %s rejected: unknown object ids %s", image_id, unknown)
        raise HTTPException(status.HTTP_409_CONFLICT, OBJECTS_CHANGED_MESSAGE)
    missing = sorted(known - set(ids))
    if missing:
        log.info("annotations for %s rejected: missing object ids %s", image_id, missing)
        raise HTTPException(status.HTTP_409_CONFLICT, OBJECTS_CHANGED_MESSAGE)
    if doc.style.font_file not in {f.file for f in list_fonts(settings.fonts_dir)}:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, FONT_MESSAGE)


@router.put("/{image_id}/annotations")
async def put_annotations(
    image_id: str, doc: AnnotationsUpdate, settings: SettingsDep, db: DbDep
) -> Annotations:
    """The editor's autosave (design § 4): stored as version + 1 when ``doc.version`` is still
    the stored one, else 409 and nothing written."""
    _, stored = _editable_layout(db, image_id)
    _check_version(doc, stored, image_id)
    objects = db.get_objects(image_id)
    _validate_document(doc, objects, settings, image_id)
    ann = Annotations(
        image_id=image_id, style=doc.style, labels=doc.labels, version=doc.version + 1
    )
    if not db.update_annotations_if_version(ann, expected_version=doc.version):
        if db.get_annotations(image_id) is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Image not found.")
        log.info("annotations for %s: compare-and-swap lost", image_id)
        raise HTTPException(status.HTTP_409_CONFLICT, CONFLICT_MESSAGE)  # lost the race
    return ann.model_copy(update={"content_hash": hash_of(ann, objects)})


@router.post("/{image_id}/autoarrange")
async def autoarrange(
    image_id: str, doc: AutoarrangeRequest, settings: SettingsDep, db: DbDep
) -> Annotations:
    """Run the placer on every enabled label of the submitted document and return the result
    without storing it; the editor applies it and autosaves (design § 4). Pinned labels stay
    where they are and block the others (spec § A); ``reset`` unpins everything first."""
    rec, stored = _editable_layout(db, image_id)
    _check_version(doc, stored, image_id)
    objects = db.get_objects(image_id)
    _validate_document(doc, objects, settings, image_id)
    labels = doc.labels
    if doc.reset:
        labels = [lab.model_copy(update={"pinned": False}) for lab in labels]
    keep = frozenset(lab.object_id for lab in labels if lab.enabled and lab.pinned)
    placed = await asyncio.to_thread(
        autoplace,
        rec.width,
        rec.height,
        doc.style,
        labels,
        objects,
        settings.fonts_dir,
        keep=keep,
    )
    return Annotations(
        image_id=image_id,
        style=doc.style,
        labels=placed,
        version=doc.version,
        updated_at=stored.updated_at,
    )


def _render_export(
    settings: Settings,
    rec: ImageRecord,
    objects: list[SolveObject],
    ann: Annotations,
    quality: int | None,
    scale: float,
) -> tuple[int, int, int, str]:
    out_dir = render_dir(settings, rec.id)
    out_dir.mkdir(parents=True, exist_ok=True)
    final = out_dir / "annotated.jpg"
    preview = out_dir / "annotated_preview.jpg"
    token = uuid.uuid4().hex
    tmp = out_dir / f".annotated-{token}.jpg"
    tmp_preview = out_dir / f".preview-{token}.jpg"
    try:
        result = render_annotated(
            settings.data_dir / rec.original_path,
            objects,
            ann,
            settings.fonts_dir,
            tmp,
            quality=quality,
            scale=scale,
            preview_path=tmp_preview,
        )
        # A set of tiles is known to be this export's by the file's modification time
        # (`tiles.export_source`): the stamp beside it has one-second resolution. A file
        # system's clock can be coarse enough for two exports in a row to get the same time
        # (#418), so the new file is never left with a time that is not later than the old.
        try:
            before = final.stat().st_mtime_ns
        except FileNotFoundError:
            before = None
        if before is not None:
            made = tmp.stat()
            if made.st_mtime_ns <= before:
                os.utime(tmp, ns=(made.st_atime_ns, before + 1))
        # Both files swap in only after the full render succeeded, so they always match.
        os.replace(tmp, final)
        os.replace(tmp_preview, preview)
    finally:
        tmp.unlink(missing_ok=True)
        tmp_preview.unlink(missing_ok=True)
    return result.width, result.height, final.stat().st_size, result.encoding


@router.post("/{image_id}/export")
async def export_image(
    image_id: str,
    settings: SettingsDep,
    db: DbDep,
    tile_worker: TileWorkerDep,
    ai_worker: AiWorkerDep,
    body: ExportRequest | None = None,
) -> ExportOut:
    rec, ann = _editable_layout(db, image_id)
    req = body or ExportRequest()
    objects = db.get_objects(image_id)
    # One whole picture in memory at a time: waits for a tile cut in progress (#303).
    try:
        async with tile_worker.lock:
            # Deleted while this waited for the lock (#524): nothing is rendered, so the
            # photo's render folder is not made again behind the delete.
            _get_or_404(db, image_id)
            width, height, size, encoding = await asyncio.to_thread(
                _render_export, settings, rec, objects, ann, req.quality, req.scale
            )
            # The document rendered, not the one stored now (#91; the pages compare the hashes).
            assert ann.content_hash is not None  # every read fills it
            exported_at = utcnow_iso()
            # Stamped before the lock is let go, so a cut never reads this file under the old
            # stamp.
            # With them the label list as drawn, which the AI overview is written from (#385).
            db.update_image(
                image_id,
                {
                    "exported_at": exported_at,
                    "exported_hash": ann.content_hash,
                    "exported_labels_json": facts_json(
                        label_facts(ann, objects, rec.width, rec.height)
                    ),
                },
            )
    except Exception:
        # The file may have been replaced with its stamp never written (#343): the sets on
        # disk are then old with nothing to queue them. Queued here, a set that is in fact
        # current is kept; the owner still gets this export's own error.
        if rec.published:
            tile_worker.enqueue(image_id)
        raise
    after = _get_or_404(db, image_id)
    if after.published:
        tile_worker.enqueue(image_id)  # the viewer's tiles follow the export (#303)
        ai_worker.on_exported(rec, after)  # and its AI overview, when the labels changed (#385)
    out = image_out(after, settings, len(objects), ann.content_hash)
    assert out.export_url and out.annotated_preview_url
    return ExportOut(
        export_url=out.export_url,
        annotated_preview_url=out.annotated_preview_url,
        width=width,
        height=height,
        bytes=size,
        exported_at=exported_at,
        exported_hash=ann.content_hash,
        encoding=encoding,
    )


@router.get("/{image_id}/export")
async def download_export(image_id: str, settings: SettingsDep, db: DbDep) -> FileResponse:
    rec = _get_or_404(db, image_id)
    path = render_dir(settings, image_id) / "annotated.jpg"
    if not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No export yet. Run an export first.")
    return FileResponse(
        path,
        media_type="image/jpeg",
        filename=f"{slug_of(rec.title)}-annotated.jpg",
        headers={"Cache-Control": "private, no-cache"},
    )


# GET and HEAD: a failed <img> in the editor carries no status, so it probes this URL again with
# HEAD (notices.ts `probeStatus`) — without it FastAPI would answer 405 before the session check.
# FileResponse serves a HEAD as headers only. Two routes rather than one with both methods: FastAPI
# would give them the same operation id and warn that the OpenAPI schema has a duplicate.
@router.get("/{image_id}/files/{kind}")
@router.head("/{image_id}/files/{kind}", include_in_schema=False)
async def image_file(
    image_id: str, kind: FileKind, settings: SettingsDep, db: DbDep
) -> FileResponse:
    rec = _get_or_404(db, image_id)
    if kind == "original":
        path = settings.data_dir / rec.original_path
        fmt = format_of(path)
        media = fmt.media_type if fmt else "application/octet-stream"
    elif kind == "preview":
        path, media = settings.data_dir / rec.preview_path, "image/jpeg"
    elif kind == "thumb":
        path, media = settings.data_dir / rec.thumb_path, "image/jpeg"
    else:
        path, media = render_dir(settings, image_id) / "annotated_preview.jpg", "image/jpeg"
    if not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "File not found.")
    cache = "private, no-cache" if kind == "annotated-preview" else "private, max-age=86400"
    return FileResponse(path, media_type=media, headers={"Cache-Control": cache})
