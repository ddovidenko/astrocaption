"""Owner settings: read, and write through the atomic config.json writer."""

from __future__ import annotations

import asyncio
import io
import logging
from collections.abc import Collection
from datetime import UTC, datetime
from functools import partial
from typing import NoReturn

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from PIL import Image

from ..ai.budget import month_usage
from ..ai.prices import TABLE
from ..config import (
    DEFAULT_WATERMARK_FONT,
    DEFAULT_WATERMARK_OPACITY,
    DEFAULT_WATERMARK_SIZE,
    Settings,
    SettingsSource,
    update_config,
    write_and_reload,
)
from ..db import Database
from ..fonts import list_fonts, resolve_font_file
from ..models import (
    MAX_EQUIPMENT,
    MAX_OBSERVER_SITES,
    AiUsageOut,
    ConfigOut,
    ConfigUpdate,
    EquipmentModel,
    ObserverSiteModel,
    StyleConfig,
    StyleDefaults,
    WatermarkSample,
)
from ..storage import NO_COMMENT
from ..tile_worker import TileWorker
from ..watermark import Watermark, active_watermark, draws, stamp, watermark_digest
from ..worker import SolveWorker
from .deps import AiWorkerDep, DbDep, SettingsDep, TileWorkerDep, WorkerDep, require_owner
from .errors import CONFIG_SAVED_BUT_UNREADABLE, config_write_guard

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["config"], dependencies=[Depends(require_owner)])

# Fixed built-ins the page shows for unset fields; sizes are derived per image instead.
# ``StyleDefaults`` lists exactly the non-size fields, so validating the model's defaults
# through it drops the size ones (a test pins the two field sets against each other).
STYLE_DEFAULTS = StyleDefaults.model_validate(StyleConfig(), from_attributes=True)


def style_defaults() -> dict[str, object]:
    return STYLE_DEFAULTS.model_dump()


def _ai_usage(db: Database) -> AiUsageOut:
    month = month_usage(db, datetime.now(UTC))
    average = month.average_usd
    return AiUsageOut(
        month_spend_usd=round(month.spend_usd, 4),
        overviews_this_month=month.overviews,
        average_usd=None if average is None else round(average, 4),
    )


def config_out(settings: Settings, worker: SolveWorker, db: Database) -> ConfigOut:
    # Counts of ids the config holds only: one it has lost reads as no tag everywhere.
    scope_use, site_use = db.tag_counts()
    equipment_use = {e.id: scope_use[e.id] for e in settings.equipment if e.id in scope_use}
    sites_use = {s.id: site_use[s.id] for s in settings.observer_sites if s.id in site_use}
    return ConfigOut(
        equipment_unread=settings.equipment_unread,
        equipment_use=equipment_use,
        site_use=sites_use,
        # The photos whose stored id the list does not hold (the list went missing from the
        # file, say): a save of that list takes the tag off them for good, so the page says
        # how many first. A number only, never the ids.
        equipment_strays=sum(scope_use.values()) - sum(equipment_use.values()),
        site_strays=sum(site_use.values()) - sum(sites_use.values()),
        solve_timeout_seconds=worker.timeout,
        site_title=settings.site_title,
        site_description=settings.site_description,
        max_upload_mb=settings.max_upload_mb,
        upload_chunk_mb=settings.upload_chunk_mb,
        public_gallery_enabled=settings.public_gallery_enabled,
        public_plain_zoom=settings.public_plain_zoom,
        watermark_enabled=settings.watermark_enabled,
        watermark_text=settings.watermark_text,
        watermark_corner=settings.watermark_corner,
        watermark_font=settings.watermark_font,
        watermark_size=settings.watermark_size,
        watermark_opacity=settings.watermark_opacity,
        catalogues_show_missing=settings.catalogues_show_missing,
        show_version=settings.show_version,
        catalogues_show_completion=settings.catalogues_show_completion,
        observer_sites=[
            ObserverSiteModel(
                id=site.id,
                name=site.name,
                latitude=site.latitude,
                longitude=site.longitude,
                time_zone=site.time_zone,
                public_coordinates=site.public_coordinates,
            )
            for site in settings.observer_sites
        ],
        equipment=[
            EquipmentModel(id=item.id, name=item.name, description=item.description)
            for item in settings.equipment
        ],
        equipment_default=settings.equipment_default,
        public_show_equipment=settings.public_show_equipment,
        public_show_sites=settings.public_show_sites,
        public_title_tags=settings.public_title_tags,
        observer_default_site=settings.observer_default_site,
        observer_sites_unread=settings.observer_sites_unread,
        observer_min_altitude=settings.observer_min_altitude,
        observer_min_minutes=settings.observer_min_minutes,
        nova_api_key_set=settings.nova_api_key_set,
        anthropic_api_key_set=settings.anthropic_api_key_set,
        ai_overview_enabled=settings.ai_overview_enabled,
        ai_overview_model=settings.ai_overview_model,
        ai_overview_web_search=settings.ai_overview_web_search,
        ai_overview_signed_in_only=settings.ai_overview_signed_in_only,
        ai_overview_monthly_budget_usd=settings.ai_overview_monthly_budget_usd,
        ai_prices_as_of=TABLE.as_of,
        ai_usage=_ai_usage(db),
        default_style=dict(settings.default_style),
        min_label_radius_percent=settings.min_label_radius_percent,
        style_defaults=STYLE_DEFAULTS,
        locked=sorted(settings.locked_by),
        locked_by=dict(settings.locked_by),
    )


@router.get("/config")
async def get_config(settings: SettingsDep, worker: WorkerDep, db: DbDep) -> ConfigOut:
    return config_out(settings, worker, db)


def _locked_message(locked: list[str], settings: Settings) -> str:
    if len(locked) == 1:
        return f"{locked[0]} is set by {settings.locked_by[locked[0]]}; unset it to change it here."
    named = ", ".join(f"{name} ({settings.locked_by[name]})" for name in locked)
    return f"{named} are set by the environment; unset them to change them here."


OBSERVER_NEEDS_DEFAULT = "Choose a default site from the list."
OBSERVER_TOO_MANY = f"At most {MAX_OBSERVER_SITES} sites can be saved."
# True in both directions (#501): the file came to hold sites that were not read, or the ones
# this page counted have been put right since and a save from it would drop them.
OBSERVER_UNREAD_CHANGED = (
    "The sites in config.json have changed since this page was opened. "
    "Reload this page before saving the sites."
)


# As OBSERVER_UNREAD_CHANGED, of the telescopes (#510).
EQUIPMENT_UNREAD_CHANGED = (
    "The telescopes in config.json have changed since this page was opened. "
    "Reload this page before saving the telescopes."
)
EQUIPMENT_NEEDS_DEFAULT = "Choose a default telescope from the list."
EQUIPMENT_TOO_MANY = f"At most {MAX_EQUIPMENT} telescopes can be saved."


def _refuse_telescope(index: int, why: str) -> NoReturn:
    """Refuse the save for the telescope at ``index``, named by its place from 1."""
    raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"Telescope {index + 1}: {why}")


def _refuse_site(index: int, why: str) -> NoReturn:
    """Refuse the save for the site at ``index``, named by its place in the list from 1."""
    raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"Site {index + 1}: {why}")


WATERMARK_NEEDS_TEXT = "Enter the watermark text before switching the watermark on."
# Characters the settings allow and no font has ink for (a joiner, a variation selector), or a
# font that cannot be read: saved, every picture would be "watermarked" and clean.
WATERMARK_DRAWS_NOTHING = "The watermark text has nothing that can be drawn. Nothing was changed."
WATERMARK_FONT_NOT_BUNDLED = "watermark_font is not a bundled font."


def _bundled_font(settings: Settings, font: str) -> str:
    """``font`` if the page could have offered it, else a plain 422: the same cached list,
    so a font is savable iff it is selectable."""
    if font not in {f.file for f in list_fonts(settings.fonts_dir)}:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, WATERMARK_FONT_NOT_BUNDLED)
    return font


def _updates_for(body: ConfigUpdate, settings: Settings) -> dict[str, object | None]:
    """Translate a partial update into config.json changes, or raise a plain 422."""
    locked = sorted(body.model_fields_set & settings.locked_by.keys())
    if locked:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, _locked_message(locked, settings)
        )
    updates: dict[str, object | None] = {}
    if body.site_title is not None:
        updates["site_title"] = body.site_title  # the model already stripped and length-checked it
    if body.site_description is not None:
        # Already one line and length-checked; an empty one takes the key out of the file.
        updates["site_description"] = body.site_description or None
    if body.max_upload_mb is not None:
        updates["max_upload_mb"] = body.max_upload_mb
    if body.public_gallery_enabled is not None:
        updates["public_gallery_enabled"] = body.public_gallery_enabled
    if body.public_plain_zoom is not None:
        updates["public_plain_zoom"] = body.public_plain_zoom
    if body.watermark_enabled is not None:
        updates["watermark_enabled"] = body.watermark_enabled
    if body.watermark_text is not None:
        updates["watermark_text"] = body.watermark_text
    if body.watermark_corner is not None:
        updates["watermark_corner"] = body.watermark_corner
    if body.watermark_font is not None:
        updates["watermark_font"] = _bundled_font(settings, body.watermark_font)
    if body.watermark_size is not None:
        updates["watermark_size"] = body.watermark_size
    if body.watermark_opacity is not None:
        updates["watermark_opacity"] = body.watermark_opacity
    # As it would stand after this save: on, with nothing to draw, is not a state to be in.
    # Asked only of a save that touches the two (a hand-edited file may already be in that
    # state, and must not make every other setting unsavable).
    if "watermark_enabled" in updates or "watermark_text" in updates:
        enabled = updates.get("watermark_enabled", settings.watermark_enabled)
        text = updates.get("watermark_text", settings.watermark_text)
        if enabled and not text:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, WATERMARK_NEEDS_TEXT)
    # Likewise of a save that changes the font: what one font draws, another may not.
    if updates.keys() & {"watermark_enabled", "watermark_text", "watermark_font"}:
        enabled = updates.get("watermark_enabled", settings.watermark_enabled)
        text = updates.get("watermark_text", settings.watermark_text)
        font = updates.get("watermark_font")
        if not isinstance(font, str):
            font = resolve_font_file(settings.fonts_dir, settings.watermark_font)
        if enabled and isinstance(text, str) and text and not draws(text, settings.fonts_dir, font):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, WATERMARK_DRAWS_NOTHING)
    if body.catalogues_show_missing is not None:
        updates["catalogues_show_missing"] = body.catalogues_show_missing
    if body.catalogues_show_completion is not None:
        updates["catalogues_show_completion"] = body.catalogues_show_completion
    if body.show_version is not None:
        updates["show_version"] = body.show_version
    if body.min_label_radius_percent is not None:
        updates["min_label_radius_percent"] = body.min_label_radius_percent
    # The observing sites (#451): the list replaces what is stored, and the default is one of
    # the sites as they will stand after this save. Asked only of a save that names either,
    # as above; a problem is said by the site's place in the list, never by a value.
    sent = body.observer_sites
    if sent is not None:
        # Sites the file holds unread go with this save (#488). It is taken only from a page
        # that had shown their number as it now stands: one opened before the file was
        # edited by hand, or a client that never looked, is told to look first.
        if settings.observer_sites_unread != (body.observer_sites_unread or 0):
            raise HTTPException(status.HTTP_409_CONFLICT, OBSERVER_UNREAD_CHANGED)
        if len(sent) > MAX_OBSERVER_SITES:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, OBSERVER_TOO_MANY)
        for index, site in enumerate(sent):
            earlier = sent[:index]
            if any(site.id == other.id for other in earlier):
                _refuse_site(index, "another site already has this id.")
            if any(site.name.casefold() == other.name.casefold() for other in earlier):
                _refuse_site(index, "another site already has this name.")
        updates["observer_sites"] = [site.model_dump() for site in sent] or None
        # The one site of before the list is in the list now, or was removed with it.
        updates["observer_latitude"] = None
        updates["observer_longitude"] = None
    default_sent = "observer_default_site" in body.model_fields_set
    if sent is not None or default_sent:
        ids = [site.id for site in (settings.observer_sites if sent is None else sent)]
        default = body.observer_default_site if default_sent else settings.observer_default_site
        if not ids and default_sent and default is not None:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, OBSERVER_NEEDS_DEFAULT)
        if ids and default not in ids:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, OBSERVER_NEEDS_DEFAULT)
        updates["observer_default_site"] = default if ids else None
    for name in ("observer_min_altitude", "observer_min_minutes"):
        if (value := getattr(body, name)) is not None:
            updates[name] = value
    # The telescopes (#510), as the sites above: the list replaces what is stored and the
    # default is one of them as they will stand after this save.
    scopes = body.equipment
    if scopes is not None:
        # Telescopes the file holds unread go with this save, as the sites' do (#488).
        if settings.equipment_unread != (body.equipment_unread or 0):
            raise HTTPException(status.HTTP_409_CONFLICT, EQUIPMENT_UNREAD_CHANGED)
        if len(scopes) > MAX_EQUIPMENT:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, EQUIPMENT_TOO_MANY)
        for index, scope in enumerate(scopes):
            before = scopes[:index]
            if any(scope.id == other.id for other in before):
                _refuse_telescope(index, "another telescope already has this id.")
            if any(scope.name.casefold() == other.name.casefold() for other in before):
                _refuse_telescope(index, "another telescope already has this name.")
        updates["equipment"] = [scope.model_dump() for scope in scopes] or None
    scope_default_sent = "equipment_default" in body.model_fields_set
    if scopes is not None or scope_default_sent:
        scope_ids = [scope.id for scope in (settings.equipment if scopes is None else scopes)]
        scope_default = body.equipment_default if scope_default_sent else settings.equipment_default
        if (not scope_ids and scope_default_sent and scope_default is not None) or (
            scope_ids and scope_default not in scope_ids
        ):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, EQUIPMENT_NEEDS_DEFAULT)
        updates["equipment_default"] = scope_default if scope_ids else None
    for name in ("public_show_equipment", "public_show_sites", "public_title_tags"):
        if (value := getattr(body, name)) is not None:
            updates[name] = value
    # Only for the two keys does an explicit null mean something: it (or a blank) clears the key.
    for secret in ("nova_api_key", "anthropic_api_key"):
        if secret in body.model_fields_set:
            updates[secret] = (getattr(body, secret) or "").strip() or None
    for name in (
        "ai_overview_enabled",
        "ai_overview_model",
        "ai_overview_web_search",
        "ai_overview_signed_in_only",
        "ai_overview_monthly_budget_usd",
    ):
        if (value := getattr(body, name)) is not None:
            updates[name] = value
    if body.default_style is not None:
        overrides = body.default_style.overrides()
        font = overrides.get("font_file")
        # The same cached list the page offers, so a font is savable iff it is selectable.
        if isinstance(font, str) and font not in {f.file for f in list_fonts(settings.fonts_dir)}:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                "default_style.font_file is not a bundled font.",
            )
        updates["default_style"] = overrides or None  # an empty set removes the key
    return updates


async def _drop_removed_tags(
    db: Database, was: Settings, fresh: Settings, saved: Collection[str]
) -> None:
    """A save of the telescopes or of the sites takes what it removed off the photos that
    carried it (#510): ids are made from names, so a later entry of the same name would
    otherwise take the old photos over. An entry kept under its id, renamed or not, keeps
    its photos.

    Only a save that names a list touches that list's column, and it keeps exactly the ids
    the list held before and holds still. So an entry that is new in this save never
    inherits a photo, and a tag left behind earlier (a clearing that failed, a tag written
    while a removal was being saved) goes now. A save of anything else clears nothing: a
    list that is missing from the file for another reason (a restored backup, a mistyped
    key, a file removed to get back in) must not cost every photo its tag.

    Never raises, for the reason `_follow_plain_zoom` gives: the settings are saved. Until
    the next save of that list the photos read as untagged all the same."""
    scopes = (
        {e.id for e in was.equipment} & {e.id for e in fresh.equipment}
        if "equipment" in saved
        else None
    )
    sites = (
        {s.id for s in was.observer_sites} & {s.id for s in fresh.observer_sites}
        if "observer_sites" in saved
        else None
    )
    if scopes is None and sites is None:
        return
    try:
        changed = await asyncio.to_thread(db.drop_unknown_tags, scopes, sites)
        if changed:
            log.info("tags: %d photo(s) lost a telescope or site this save removed", changed)
    except Exception:
        log.exception(
            "tags: could not take removed telescopes and sites off their photos;"
            " the next save of that list tries again"
        )


async def _follow_gallery(tile_worker: TileWorker, on: bool) -> None:
    """The public gallery was switched (#341). Off: every route of it answers 404 with this
    save, and the copies made for visitors (zoom tiles, stamped copies) go in the background,
    between cuts. On: whatever is missing is made, in the background.
    Never raises, for the reason `_follow_plain_zoom` gives."""
    try:
        if on:
            queued = await tile_worker.queue_stale()
            log.info("tiles: the public gallery is on; %d image(s) to make copies of", queued)
        else:
            tile_worker.remove_gallery_copies_soon()
    except Exception:
        what = "queue the gallery copies" if on else "start removing the gallery copies"
        log.exception("tiles: could not %s; the next start does it", what)


async def _follow_plain_zoom(tile_worker: TileWorker, on: bool) -> None:
    """The unlabelled-zoom switch was turned (#303). On: every published image gets its
    unlabelled set, in the background. Off: the gallery stops serving them with this save, and
    the files go in the background, between cuts.

    Never raises: the setting is saved by now, and an error from here would tell the owner it
    was not. What could not be queued is cut at the next start, publish or export."""
    try:
        if on:
            queued = await tile_worker.queue_stale()
            log.info("tiles: unlabelled zoom is on; %d image(s) to cut", queued)
        else:
            tile_worker.remove_plain_soon()
    except Exception:
        what = "queue the unlabelled sets" if on else "start removing the unlabelled sets"
        log.exception("tiles: could not %s; the next start does it", what)


async def _follow_watermark(tile_worker: TileWorker, *, on: bool) -> None:
    """The watermark changed (#303): switched on or off, or its text, corner or font. Every stamped
    copy and every tile set now reads as old, and is re-made in the background, previews
    first. Off: the gallery serves the clean files with this save, and the stamped ones go.
    Never raises, for the reason `_follow_plain_zoom` gives."""
    try:
        if not on:
            tile_worker.remove_public_soon()
        queued = await tile_worker.queue_stale()
        log.info("tiles: the watermark changed; %d image(s) to re-make", queued)
    except Exception:
        log.exception(
            "tiles: could not queue the re-making of the visitors' copies; with a watermark "
            "on, images without stamped previews stay out of the gallery until the next start"
        )


@router.post("/config/watermark-sample")
async def watermark_sample(body: WatermarkSample, settings: SettingsDep, db: DbDep) -> Response:
    """What the mark looks like, for the config page: the real stamp on the newest published
    picture's preview, or on a dark sky when there is none. Made in memory; nothing is kept."""
    font = _bundled_font(settings, body.font or DEFAULT_WATERMARK_FONT)
    if not await asyncio.to_thread(draws, body.text, settings.fonts_dir, font):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, WATERMARK_DRAWS_NOTHING)
    mark = Watermark(
        body.text,
        body.corner,
        font,
        body.size or DEFAULT_WATERMARK_SIZE,
        body.opacity if body.opacity is not None else DEFAULT_WATERMARK_OPACITY,
    )
    jpeg = await asyncio.to_thread(_sample, settings, db, mark)
    return Response(jpeg, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


def _sample(settings: Settings, db: Database, mark: Watermark) -> bytes:
    picture: Image.Image | None = None
    for rec in db.published_images(limit=1):
        try:
            with Image.open(settings.data_dir / rec.preview_path) as opened:
                picture = opened.convert("RGB")
        except OSError as exc:
            # The sample is a convenience and the stand-in below will do; the same unreadable
            # preview will fail that image's stamping, so the log says which.
            log.warning(
                "watermark sample: cannot read the preview of %s: %s", rec.id, type(exc).__name__
            )
            picture = None
    if picture is None:
        picture = Image.linear_gradient("L").resize((1200, 800)).point(lambda v: 6 + v // 6)
        picture = Image.merge("RGB", (picture, picture, picture.point(lambda v: v + 10)))
    stamp(picture, mark, settings.fonts_dir)
    out = io.BytesIO()
    picture.save(out, "JPEG", quality=85, **NO_COMMENT)
    return out.getvalue()


@router.put("/config")
async def put_config(
    body: ConfigUpdate,
    request: Request,
    settings: SettingsDep,
    worker: WorkerDep,
    tile_worker: TileWorkerDep,
    ai_worker: AiWorkerDep,
    db: DbDep,
) -> ConfigOut:
    updates = _updates_for(body, settings)
    if not updates:  # nothing to change: never rewrite the file that holds the secrets
        return config_out(settings, worker, db)
    source: SettingsSource = request.app.state.settings_source
    lock: asyncio.Lock = request.app.state.config_write_lock
    async with lock:  # two saves (or a save and setup) must not read-modify-write over each other
        # As it stands now, not as it stood when this request arrived: another save may have
        # turned the switch while this one waited for the lock.
        was = source.current()
        # And the checks asked again of that: two saves, each fine against what it first saw
        # (one takes the watermark text away, one switches the watermark on), must not
        # together leave a state neither would have been allowed alone (#343).
        updates = _updates_for(body, was)
        # A save that only names the default that already is one changes nothing (#451): the
        # file that holds the secrets is not rewritten for it. Decided here, of the settings
        # as they stand, after the check above has had its say about a default that is gone.
        # The same of the default telescope (#510), alone or beside the other.
        unchanged = {
            "observer_default_site": was.observer_default_site,
            "equipment_default": was.equipment_default,
        }
        if all(name in unchanged and unchanged[name] == value for name, value in updates.items()):
            return config_out(was, worker, db)
        with config_write_guard("Settings", "config.json could not be written"):
            _, fresh = await asyncio.to_thread(
                write_and_reload,
                source,
                partial(update_config, settings.config_path, updates),
            )
        # Under the lock still: `was` and `fresh` are this save's own two ends, and the next
        # save must not add an entry before this one has cleared what it removed.
        if fresh.config_error is None:
            await _drop_removed_tags(db, was, fresh, updates)
    log.info("config updated: %s", ", ".join(sorted(updates)))  # names only, never values
    if fresh.config_error is None:
        if fresh.public_gallery_enabled != was.public_gallery_enabled:
            await _follow_gallery(tile_worker, fresh.public_gallery_enabled)
        if fresh.public_plain_zoom != was.public_plain_zoom:
            await _follow_plain_zoom(tile_worker, fresh.public_plain_zoom)
        if watermark_digest(fresh) != watermark_digest(was):
            await _follow_watermark(tile_worker, on=active_watermark(fresh) is not None)
        # The AI overviews look again (#385): a key, the budget, the gallery or the switch
        # may be what the queue was waiting for. Switching on queues nothing by itself.
        ai_worker.wake()
    if fresh.config_error is not None:  # the write landed, the file no longer parses
        log.error("config.json unusable immediately after a write: %s", fresh.config_error)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, CONFIG_SAVED_BUT_UNREADABLE)
    return config_out(fresh, worker, db)
