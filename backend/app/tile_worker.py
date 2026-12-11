"""Background cutting of the gallery viewer's tiles (#303).

One picture at a time, in a thread, under a lock the export route shares: a cut and an export
each hold a whole picture in memory, and two of the largest at once could take the single
process down. An image has up to two sets, its annotated export and, while
``public_plain_zoom`` is on, the photo without labels; each is cut under its own hold of the
lock. ``asyncio.Lock`` wakes its waiters in order, so an export asked for during a cut
runs as soon as that one image is done, ahead of whatever is still queued here.
"""

from __future__ import annotations

import asyncio
import logging
import shutil
import time
from collections.abc import Awaitable, Callable

from .config import Settings, SettingsSource
from .db import Database
from .models import ImageRecord
from .public_files import (
    download_is_current,
    jpeg_subsampling,
    make_previews,
    previews_are_current,
    remove_public_sets,
    write_download,
)
from .storage import export_exists, render_dir
from .tiles import (
    annotated_is_current,
    clear_partial_sets,
    cut_tiles,
    export_source,
    open_for_tiles,
    plain_is_current,
    plain_source,
    remove_plain_sets,
    remove_set,
    tiles_dir,
)
from .watermark import active_watermark, stamp, watermark_blocked

log = logging.getLogger(__name__)

# What is queued for an image, in the order it is worked through: every waiting image's
# stamped previews (small pictures, moments each) before anyone's full-size work, so that
# switching the watermark on empties the gallery for seconds and not for the whole re-cut.
PREVIEWS, FULL = "previews", "full"
_STAGE_ORDER = {PREVIEWS: 0, FULL: 1}


class TileWorker:
    def __init__(
        self, db: Database, settings: SettingsSource | Settings, lock: asyncio.Lock
    ) -> None:
        self.db = db
        self._source = (
            settings if isinstance(settings, SettingsSource) else SettingsSource(settings)
        )
        #: Held around every cut; the export route takes it around its render.
        self.lock = lock
        self._queue: asyncio.PriorityQueue[tuple[int, int, str, str]] = asyncio.PriorityQueue()
        self._queued: set[tuple[str, str]] = set()
        self._seq = 0  # keeps the queue first-in first-out within a stage
        self._task: asyncio.Task[None] | None = None
        #: Removals under way. Held here because the loop keeps only a weak reference to a task.
        self._removals: set[asyncio.Task[None]] = set()

    @property
    def settings(self) -> Settings:
        return self._source.current()

    # -- lifecycle --------------------------------------------------------------------

    async def start(self) -> None:
        """Clear what a killed cut left behind, queue every published image whose tiles are
        missing or older than its export (the backfill after an upgrade), and start cutting."""
        try:
            cleared = await asyncio.to_thread(clear_partial_sets, self.settings)
            if cleared:
                log.info("tiles: removed %d leftover set(s) of an interrupted cut", cleared)
        except Exception:
            log.exception("tiles: could not clear what an interrupted cut left behind")
        if not self.settings.public_plain_zoom:
            # Switched off between two runs (the environment can do that): what was cut while
            # it was on must not lie about. Its failure is its own: nothing serves those sets,
            # and the annotated ones below are still owed.
            try:
                await self.remove_plain()
            except Exception:
                log.exception("tiles: could not remove the unlabelled sets; nothing serves them")
        if watermark_blocked(self.settings):
            # Not "no watermark": the owner switched one on and its text is gone. What was
            # stamped stays, and the gallery shows nothing rather than clean pictures.
            log.error(
                "tiles: the watermark is switched on but has no usable text; the gallery "
                "shows nothing until watermark_text is set or watermark_enabled is off"
            )
        elif active_watermark(self.settings) is None:
            # Likewise the stamped copies of a watermark that is no more.
            try:
                await self.remove_public()
            except Exception:
                log.exception("tiles: could not remove the stamped copies; nothing serves them")
        try:
            stale = await asyncio.to_thread(self._stale)
        except Exception:
            # Tiles are an extra: the editor and the gallery must come up without them.
            log.exception(
                "tiles: the start-up pass failed; missing tiles wait for the next start, "
                "publish or export"
            )
            stale = []
        for image_id in stale:
            self.enqueue(image_id)
        if stale:
            log.info("tiles: %d published image(s) to cut", len(stale))
        self._task = asyncio.create_task(self._run(), name="tile-worker")

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None
        for removal in list(self._removals):
            removal.cancel()

    def enqueue(self, image_id: str) -> None:
        """Queue an image's work: its stamped previews first when there is a watermark, then
        its full-size sets. A stage already waiting for that image is not queued twice."""
        stages = (PREVIEWS, FULL) if active_watermark(self.settings) else (FULL,)
        for stage in stages:
            if (stage, image_id) not in self._queued:
                self._queued.add((stage, image_id))
                self._seq += 1
                self._queue.put_nowait((_STAGE_ORDER[stage], self._seq, stage, image_id))

    def _wants_previews(self, rec: ImageRecord) -> bool:
        settings = self.settings
        return active_watermark(settings) is not None and not previews_are_current(settings, rec)

    def _wants_plain(self, rec: ImageRecord) -> bool:
        settings = self.settings
        return settings.public_plain_zoom and not plain_is_current(settings, rec)

    def _stale(self) -> list[str]:
        settings = self.settings
        return [
            rec.id
            for rec in self.db.published_images()
            if export_exists(settings, rec)
            and (
                self._needed(rec, "annotated")
                or self._wants_plain(rec)
                or self._wants_previews(rec)
            )
        ]

    async def queue_stale(self) -> int:
        """``enqueue_stale`` for a request handler: the look through the database and the
        disk runs in a thread, the queuing here on the loop."""
        stale = await asyncio.to_thread(self._stale)
        for image_id in stale:
            self.enqueue(image_id)
        return len(stale)

    def enqueue_stale(self) -> int:
        """Queue every published image with a set that is missing or old; how many that is."""
        stale = self._stale()
        for image_id in stale:
            self.enqueue(image_id)
        return len(stale)

    async def drain(self) -> None:
        """Wait until everything queued has been worked through."""
        await self._queue.join()

    async def _run(self) -> None:
        while True:
            _, _, stage, image_id = await self._queue.get()
            self._queued.discard((stage, image_id))
            try:
                if stage == PREVIEWS:
                    await self._previews(image_id)
                else:
                    await self.process(image_id)
            except asyncio.CancelledError:
                raise
            except Exception:  # pragma: no cover - last-resort guard
                log.exception("tile worker crashed on image %s", image_id)
            finally:
                self._queue.task_done()

    # -- one image --------------------------------------------------------------------

    def _visible(self, image_id: str) -> ImageRecord | None:
        # The gallery's rule (api.gallery.visible_image), repeated here because the API
        # modules import this one.
        rec = self.db.get_image(image_id)
        if rec is None or not rec.published or not export_exists(self.settings, rec):
            return None
        return rec

    async def process(self, image_id: str) -> None:
        """Make whatever of the image's is missing or old: with a watermark its stamped
        previews, then its annotated set (and stamped download), then its unlabelled set. The
        lock is let go between them, so an export that has been waiting goes in between. A
        failure ends it there: the next full-size picture straight after would likely fail
        too, and nothing may be cut from a picture that could not be stamped."""
        if not await self._previews(image_id):
            return
        if await self._cut_set(image_id, "annotated"):
            await self._cut_set(image_id, "plain")

    async def _previews(self, image_id: str) -> bool:
        """The image's stamped 2048 px pictures, if there is a watermark and they are missing
        or old. False when there is nothing further to do for the image now. Under the lock:
        an export writes the files this reads."""
        async with self.lock:
            rec = self._visible(image_id)
            if rec is None:
                return False
            settings = self.settings  # one reading: the mark and the source it is named by
            mark = active_watermark(settings)
            if mark is None or previews_are_current(settings, rec):
                return True
            try:
                await asyncio.to_thread(make_previews, settings, rec, mark)
            except Exception:
                if self.db.get_image(image_id) is None:
                    await self._drop_deleted(image_id)
                else:
                    # Without stamped previews the image is not in the gallery: never a clean
                    # picture in their place. Tried again at the next start or export.
                    log.exception("tiles: stamping %s failed", image_id)
                return False
            return True

    def _needed(self, rec: ImageRecord, tile_set: str) -> bool:
        settings = self.settings
        if tile_set == "plain":
            return self._wants_plain(rec)
        wants_download = active_watermark(settings) is not None and not download_is_current(
            settings, rec
        )
        return wants_download or not annotated_is_current(settings, rec)

    async def _cut_set(self, image_id: str, tile_set: str) -> bool:
        """One set of one image, if it is needed. False when there is nothing further to do
        for the image now: it is gone, no longer a visitor's to see, or its cut failed."""
        # As the log has always named an image for its annotated set: by its id alone.
        what = image_id if tile_set == "annotated" else f"the unlabelled set of {image_id}"
        async with self.lock:
            rec = self._visible(image_id)
            if rec is None:
                return False
            if not self._needed(rec, tile_set):
                return True
            started = time.monotonic()
            # Before the cut, so the log names the image even if the process dies under it.
            log.info("tiles: cutting %s (%d × %d)", what, rec.width, rec.height)
            try:
                await asyncio.to_thread(self._cut, rec, tile_set)
            except Exception:
                if self.db.get_image(image_id) is None:
                    await self._drop_deleted(image_id)  # which may be all that made it fail
                    return False
                # Left without that set; the viewer falls back to the preview. Tried again at
                # the next start or export.
                log.exception("tiles: cutting %s failed", what)
                return False
            after = self.db.get_image(image_id)
            if after is None:
                await self._drop_deleted(image_id)
                return False
            log.info("tiles: cut %s in %.1f s", what, time.monotonic() - started)
            if tile_set == "plain" and not self.settings.public_plain_zoom:
                # Switched off while this was being cut. The removal pass either ran before
                # this cut began or waits behind this lock and finds nothing.
                await asyncio.to_thread(remove_set, tiles_dir(self.settings, image_id, "plain"))
            elif self._needed(after, tile_set):
                # Exported again, or the watermark changed, meanwhile: this is already old.
                self.enqueue(image_id)
            return True

    async def remove_plain(self) -> None:
        """Remove every unlabelled set, between cuts. For the setting going off: nothing
        serves the sets from that moment, this only gives the disk back."""
        async with self.lock:
            if self.settings.public_plain_zoom:
                # Switched on again while this waited for a cut to finish: these are the sets
                # of a setting that is on, and nothing would cut them again before a restart.
                log.info("tiles: unlabelled zoom is on again; its sets are kept")
                return
            removed = await asyncio.to_thread(remove_plain_sets, self.settings)
        if removed:
            log.info("tiles: removed %d unlabelled set(s); the setting is off", removed)
        if self.settings.public_plain_zoom:
            await self.queue_stale()  # on again mid-removal: see remove_public

    async def remove_public(self) -> None:
        """Remove every image's stamped copies, between cuts. For the watermark going off:
        the gallery serves the clean files from that moment, this only gives the disk back."""
        async with self.lock:
            if self.settings.watermark_enabled:
                # Switched on again while this waited (or on with its text missing): these
                # are a watermark's copies, and what is old among them is re-made, not deleted.
                log.info("tiles: the watermark is on again; the stamped copies are kept")
                return
            removed = await asyncio.to_thread(remove_public_sets, self.settings)
        if removed:
            log.info("tiles: removed the stamped copies of %d image(s); no watermark", removed)
        if active_watermark(self.settings) is not None:
            # Switched on again while the copies were being deleted: the look for old sets saw
            # them still there and queued nothing. Without this they would stay missing, and
            # their images out of the gallery, until the next start.
            await self.queue_stale()

    def remove_plain_soon(self) -> None:
        """``remove_plain`` in the background, for a caller that must not wait for a cut."""
        self._soon(self.remove_plain, "the unlabelled sets")

    def remove_public_soon(self) -> None:
        """``remove_public`` in the background, likewise."""
        self._soon(self.remove_public, "the stamped copies")

    def _soon(self, removal: Callable[[], Awaitable[None]], what: str) -> None:
        async def remove() -> None:
            try:
                await removal()
            except Exception:
                # Nothing serves them meanwhile; the next start removes them.
                log.exception("tiles: could not remove %s", what)

        task = asyncio.create_task(remove(), name="remove-derived-files")
        self._removals.add(task)
        task.add_done_callback(self._removals.discard)

    async def _drop_deleted(self, image_id: str) -> None:
        """The image was deleted while its cut ran. The delete stays the last word: whatever
        the cut wrote goes, and only that (the upload's directory is the delete route's)."""
        await asyncio.to_thread(shutil.rmtree, render_dir(self.settings, image_id), True)
        log.info("tiles: %s was deleted during its cut", image_id)

    def _cut(self, rec: ImageRecord, tile_set: str) -> None:
        settings = self.settings  # one reading: the mark and the sources it is named in
        mark = active_watermark(settings)
        if tile_set == "plain":
            # Read, never written: the upload is the owner's file (CLAUDE.md). The mark goes
            # onto the decoded copy in memory.
            img, icc = open_for_tiles(settings.data_dir / rec.original_path)
            if mark is not None:
                stamp(img, mark, settings.fonts_dir)
            cut_tiles(img, tiles_dir(settings, rec.id, "plain"), plain_source(settings), icc=icc)
            return
        source = export_source(settings, rec)
        if source is None:  # _visible saw the file a moment ago
            raise FileNotFoundError("the export went away before its cut")
        export = render_dir(settings, rec.id) / "annotated.jpg"
        img, icc = open_for_tiles(export)
        if mark is not None:
            # One decode serves both: the visitor's download and the tiles are the same
            # stamped picture.
            stamp(img, mark, settings.fonts_dir)
            if not download_is_current(settings, rec):
                write_download(
                    settings, rec, img, source, icc=icc, subsampling=jpeg_subsampling(export)
                )
        if not annotated_is_current(settings, rec):
            cut_tiles(img, tiles_dir(settings, rec.id, "annotated"), source, icc=icc)
