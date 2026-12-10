"""Owner settings: read, and write through the atomic config.json writer."""

from __future__ import annotations

import asyncio
import logging
from functools import partial

from fastapi import APIRouter, Depends, HTTPException, Request, status

from ..config import Settings, SettingsSource, update_config, write_and_reload
from ..fonts import list_fonts
from ..models import ConfigOut, ConfigUpdate, StyleConfig, StyleDefaults
from ..tile_worker import TileWorker
from ..worker import SolveWorker
from .deps import SettingsDep, TileWorkerDep, WorkerDep, require_owner
from .errors import CONFIG_SAVED_BUT_UNREADABLE, config_write_guard

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["config"], dependencies=[Depends(require_owner)])

# Fixed built-ins the page shows for unset fields; sizes are derived per image instead.
# ``StyleDefaults`` lists exactly the non-size fields, so validating the model's defaults
# through it drops the size ones (a test pins the two field sets against each other).
STYLE_DEFAULTS = StyleDefaults.model_validate(StyleConfig(), from_attributes=True)


def style_defaults() -> dict[str, object]:
    return STYLE_DEFAULTS.model_dump()


def config_out(settings: Settings, worker: SolveWorker) -> ConfigOut:
    return ConfigOut(
        solve_timeout_seconds=worker.timeout,
        site_title=settings.site_title,
        max_upload_mb=settings.max_upload_mb,
        upload_chunk_mb=settings.upload_chunk_mb,
        public_gallery_enabled=settings.public_gallery_enabled,
        public_plain_zoom=settings.public_plain_zoom,
        watermark_enabled=settings.watermark_enabled,
        watermark_text=settings.watermark_text,
        watermark_corner=settings.watermark_corner,
        catalogues_show_missing=settings.catalogues_show_missing,
        catalogues_show_completion=settings.catalogues_show_completion,
        nova_api_key_set=settings.nova_api_key_set,
        default_style=dict(settings.default_style),
        min_label_radius_percent=settings.min_label_radius_percent,
        style_defaults=STYLE_DEFAULTS,
        locked=sorted(settings.locked_by),
        locked_by=dict(settings.locked_by),
    )


@router.get("/config")
async def get_config(settings: SettingsDep, worker: WorkerDep) -> ConfigOut:
    return config_out(settings, worker)


def _locked_message(locked: list[str], settings: Settings) -> str:
    if len(locked) == 1:
        return f"{locked[0]} is set by {settings.locked_by[locked[0]]}; unset it to change it here."
    named = ", ".join(f"{name} ({settings.locked_by[name]})" for name in locked)
    return f"{named} are set by the environment; unset them to change them here."


WATERMARK_NEEDS_TEXT = "Enter the watermark text before switching the watermark on."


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
    # As it would stand after this save: on, with nothing to draw, is not a state to be in.
    enabled = updates.get("watermark_enabled", settings.watermark_enabled)
    if enabled and not updates.get("watermark_text", settings.watermark_text):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, WATERMARK_NEEDS_TEXT)
    if body.catalogues_show_missing is not None:
        updates["catalogues_show_missing"] = body.catalogues_show_missing
    if body.catalogues_show_completion is not None:
        updates["catalogues_show_completion"] = body.catalogues_show_completion
    if body.min_label_radius_percent is not None:
        updates["min_label_radius_percent"] = body.min_label_radius_percent
    if "nova_api_key" in body.model_fields_set:  # only here does an explicit null mean something
        key = (body.nova_api_key or "").strip()
        updates["nova_api_key"] = key or None  # null (or blank) clears the key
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


@router.put("/config")
async def put_config(
    body: ConfigUpdate,
    request: Request,
    settings: SettingsDep,
    worker: WorkerDep,
    tile_worker: TileWorkerDep,
) -> ConfigOut:
    updates = _updates_for(body, settings)
    if not updates:  # nothing to change: never rewrite the file that holds the secrets
        return config_out(settings, worker)
    source: SettingsSource = request.app.state.settings_source
    lock: asyncio.Lock = request.app.state.config_write_lock
    async with lock:  # two saves (or a save and setup) must not read-modify-write over each other
        # As it stands now, not as it stood when this request arrived: another save may have
        # turned the switch while this one waited for the lock.
        plain_zoom_was = source.current().public_plain_zoom
        with config_write_guard("Settings", "config.json could not be written"):
            _, fresh = await asyncio.to_thread(
                write_and_reload,
                source,
                partial(update_config, settings.config_path, updates),
            )
    log.info("config updated: %s", ", ".join(sorted(updates)))  # names only, never values
    if fresh.config_error is None and fresh.public_plain_zoom != plain_zoom_was:
        await _follow_plain_zoom(tile_worker, fresh.public_plain_zoom)
    if fresh.config_error is not None:  # the write landed, the file no longer parses
        log.error("config.json unusable immediately after a write: %s", fresh.config_error)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, CONFIG_SAVED_BUT_UNREADABLE)
    return config_out(fresh, worker)
