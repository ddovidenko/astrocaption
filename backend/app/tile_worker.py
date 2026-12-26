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
from collections.abc import Awaitable, Callable, Sequence
from pathlib import Path

from .config import Settings, SettingsSource
from .db import Database
from .gallery_copies import applies, effect_of
from .models import GalleryCopies, GalleryEffect, ImageRecord
from .public_files import (
    download_is_current,
    jpeg_subsampling,
    make_previews,
    previews_are_current,
    remove_public_sets,
    save_download,
    write_download,
)
from .storage import export_exists, render_dir
from .tiles import (
    PLAIN_DOWNLOAD,
    annotated_is_current,
    clear_partial_sets,
    cut_tiles,
    export_source,
    open_for_tiles,
    plain_is_current,
    plain_source,
    remove_all_tile_sets,
    remove_plain_sets,
    remove_set,
    tiles_dir,
)
from .watermark import active_watermark, stamp, watermark_blocked, watermark_digest

log = logging.getLogger(__name__)


class _NoState:
    """Nothing of the image is public, so its copies have no state (not "lacks nothing")."""


_NO_STATE = _NoState()

# What is queued for an image, in the order it is worked through: every waiting image's
# stamped previews (small pictures, moments each) before anyone's full-size work, so that
# switching the watermark on empties the gallery for seconds and not for the whole re-cut.
PREVIEWS, FULL = "previews", "full"
_STAGE_ORDER = {PREVIEWS: 0, FULL: 1}

#: How long after an image's failed attempt it is tried once more on its own (#333). Long
#: enough for a moment's disk pressure to pass; one retry only, because each attempt at a
#: full-size set decodes a whole picture and a damaged file will never cut. Read when the
#: retry is scheduled.
RETRY_DELAY_SECONDS: float = 60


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
        # What the owner is told (#333). In memory only: a restart queues everything that is
        # missing again, so a failure never needs to outlive the process.
        #: The image off the queue and being worked on now.
        self._active: str | None = None
        #: Images whose automatic retry is waiting, with the timer that will queue them.
        self._retries: dict[str, asyncio.TimerHandle] = {}
        #: Images that have had their automatic retry since they were last queued from outside.
        self._retried: set[str] = set()
        #: Images given up on, each with what the settings asked for when it failed: a failure
        #: to stamp says nothing once the watermark is off.
        self._failed: dict[str, tuple[str, bool]] = {}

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
        if not self.settings.public_gallery_enabled:
            # Off, perhaps since the last run (the environment can switch it): nothing serves
            # an image's copies, so none are kept and, below, none are queued (#341).
            try:
                await self.remove_gallery_copies()
            except Exception:
                log.exception("tiles: could not remove the gallery copies; nothing serves them")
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
        for retry in self._retries.values():
            retry.cancel()
        self._retries.clear()

    def enqueue(self, image_id: str) -> None:
        """Queue an image's work: its stamped previews first when there is a watermark, then
        its full-size sets. A stage already waiting for that image is not queued twice.

        Every caller of this means "start over" (a publish, an export, a changed setting, the
        owner's Retry): what is remembered of earlier failures goes, so the image gets its
        automatic retry again.

        While the public gallery is off nothing is queued (#341): nothing serves the copies,
        so none are made. Switching it on queues what is missing (``queue_stale``)."""
        self.forget(image_id)
        self._queue_stages(image_id)

    def forget(self, image_id: str) -> None:
        """Drop what is remembered of an image's failures and call off its waiting retry,
        without queueing anything: for an image unpublished or deleted."""
        self._failed.pop(image_id, None)
        self._retried.discard(image_id)
        retry = self._retries.pop(image_id, None)
        if retry is not None:
            retry.cancel()

    def _queue_stages(self, image_id: str) -> None:
        if not self.settings.public_gallery_enabled:
            return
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
        if not settings.public_gallery_enabled:
            return []  # nothing is anyone's to see (#341)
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
            self._active = image_id
            try:
                if stage == PREVIEWS:
                    await self._previews(image_id)
                else:
                    await self.process(image_id)
                await self._settle(image_id)
            except asyncio.CancelledError:
                raise
            except Exception:  # pragma: no cover - last-resort guard
                log.exception("tile worker crashed on image %s", image_id)
                self._failed_attempt(image_id)
            finally:
                self._active = None
                self._queue.task_done()

    # -- what the owner is told (#333) --------------------------------------------------

    def _wanted(self) -> tuple[str, bool]:
        """What the settings ask for beyond the annotated set: a failure is remembered with
        it, and counts only while it is still what is asked for."""
        settings = self.settings
        return (watermark_digest(settings), settings.public_plain_zoom)

    def _failed_attempt(self, image_id: str) -> None:
        """An attempt at an image's copies failed. The first time since it was queued from
        outside it is tried once more, after a wait; the second time it is given up on and
        remembered. Both of an image's stages failing in one pass are one attempt: the second
        finds the retry already waiting."""
        if image_id in self._retries or image_id in self._failed:
            return
        if image_id not in self._retried:
            self._retried.add(image_id)
            self._retries[image_id] = asyncio.get_running_loop().call_later(
                RETRY_DELAY_SECONDS, self._retry, image_id
            )
            return
        self._failed[image_id] = self._wanted()
        log.error(
            "tiles: giving up on %s; retry it from the Images page, or it is tried again at "
            "the next export or start",
            image_id,
        )

    def _retry(self, image_id: str) -> None:
        """The automatic retry: the image's stages again, with what is remembered kept. An
        image no longer a visitor's to see is skipped when its turn comes, as any other."""
        self._retries.pop(image_id, None)
        if self._task is not None:
            self._queue_stages(image_id)

    async def _settle(self, image_id: str) -> None:
        """After a stage that did not crash: if something is remembered of the image and it
        now lacks nothing, or is no longer anyone's to see, forget it."""
        if not (image_id in self._failed or image_id in self._retried or image_id in self._retries):
            return
        rec = self.db.get_image(image_id)
        if rec is None or await asyncio.to_thread(self._lacks, rec) in (_NO_STATE, None):
            self.forget(image_id)

    def _lacks(self, rec: ImageRecord) -> GalleryEffect | _NoState | None:
        settings = self.settings
        return effect_of(settings, rec) if applies(settings, rec) else _NO_STATE

    def is_preparing(self, image_id: str) -> bool:
        """A stage of the image is queued, it is the one being worked on, or its automatic
        retry is waiting."""
        return (
            self._active == image_id
            or image_id in self._retries
            or any((stage, image_id) in self._queued for stage in _STAGE_ORDER)
        )

    async def gallery_of(self, recs: Sequence[ImageRecord]) -> dict[str, GalleryCopies | None]:
        """The state of each record's gallery copies, by id: None where nothing of it is
        public, else whether its copies are all made, being made or given up on, with what
        visitors lack meanwhile. The disk is read in one thread hop.

        A record that lacks something while nothing is queued for it and no failure is
        remembered (a stamped file deleted by hand, a set that went old with nothing to queue
        it) is queued here and reported as being made: looking is what mends it. A remembered
        failure is never queued this way."""

        def read() -> list[GalleryEffect | _NoState | None]:
            return [self._lacks(rec) for rec in recs]

        lacking = await asyncio.to_thread(read)
        wanted = self._wanted()
        out: dict[str, GalleryCopies | None] = {}
        for rec, effect in zip(recs, lacking, strict=True):
            if isinstance(effect, _NoState):
                out[rec.id] = None
            elif effect is None:
                out[rec.id] = GalleryCopies(state="ok", effect=None)
            elif self.is_preparing(rec.id):
                out[rec.id] = GalleryCopies(state="preparing", effect=effect)
            elif self._failed.get(rec.id) == wanted:
                out[rec.id] = GalleryCopies(state="failed", effect=effect)
            else:
                self.enqueue(rec.id)
                out[rec.id] = GalleryCopies(state="preparing", effect=effect)
        return out

    async def gallery_one(self, rec: ImageRecord) -> GalleryCopies | None:
        return (await self.gallery_of([rec]))[rec.id]

    async def not_ready(self) -> tuple[list[str], list[str]]:
        """The published images whose copies are given up on, and those being made."""
        recs = await asyncio.to_thread(self.db.published_images)
        states = await self.gallery_of(recs)
        failed = [i for i, s in states.items() if s is not None and s.state == "failed"]
        preparing = [i for i, s in states.items() if s is not None and s.state == "preparing"]
        return failed, preparing

    async def retry_failed(self) -> int:
        """Queue every image given up on; how many that was."""
        failed, _ = await self.not_ready()
        for image_id in failed:
            self.enqueue(image_id)
        return len(failed)

    # -- one image --------------------------------------------------------------------

    def _visible(self, image_id: str) -> ImageRecord | None:
        # The gallery's rule (api.gallery.visible_image), repeated here because the API
        # modules import this one. With the gallery off nothing is visible, so a job that was
        # queued before the switch went off is dropped when it is reached (#341).
        if not self.settings.public_gallery_enabled:
            return None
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
                    # picture in their place. Tried once more after a wait, then left for the
                    # owner's Retry, the next export or the next start.
                    log.exception("tiles: stamping %s failed", image_id)
                    self._failed_attempt(image_id)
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
                # Left without that set; the viewer falls back to the preview. Tried once more
                # after a wait, then left for the owner's Retry, the next export or the next start.
                log.exception("tiles: cutting %s failed", what)
                self._failed_attempt(image_id)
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

    async def remove_gallery_copies(self) -> None:
        """Remove every image's gallery copies, between cuts: its tile sets and its stamped
        copies. For the public gallery going off (#341): nothing serves them from that moment,
        this gives the disk back. Never the owner's files (the original, the export, the
        previews the Images page shows). What was remembered of failed attempts goes too:
        with the gallery off no image has a state."""
        async with self.lock:
            if self.settings.public_gallery_enabled:
                # Switched on again while this waited for a cut to finish.
                log.info("tiles: the public gallery is on again; its copies are kept")
                return
            sets = await asyncio.to_thread(remove_all_tile_sets, self.settings)
            # Looked at again: on again while the tile sets went, the stamped copies are
            # wanted, and deleting them would only have them made afresh, previews first (#355).
            on_again = self.settings.public_gallery_enabled
            stamped = 0 if on_again else await asyncio.to_thread(remove_public_sets, self.settings)
        for image_id in [*self._failed, *self._retried, *self._retries]:
            self.forget(image_id)
        if sets or stamped:
            log.info(
                "tiles: the public gallery was switched off; removed %d tile set(s) and the "
                "stamped copies of %d image(s)",
                sets,
                stamped,
            )
        if self.settings.public_gallery_enabled:
            # On again while the copies were being deleted: the save's own look for missing
            # copies saw them still there and queued nothing.
            try:
                await self.queue_stale()
            except Exception:
                # Its own words: the removal above went through, and `_soon` would say it had
                # not. What is missing is queued at the next start, or by Retry all.
                log.exception(
                    "tiles: the public gallery is on again, but the copies that were removed "
                    "could not be queued to be made again"
                )

    def remove_gallery_copies_soon(self) -> None:
        """``remove_gallery_copies`` in the background, for a caller that must not wait."""
        self._soon(self.remove_gallery_copies, "the gallery copies")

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
        self.forget(image_id)
        await asyncio.to_thread(shutil.rmtree, render_dir(self.settings, image_id), True)
        log.info("tiles: %s was deleted during its cut", image_id)

    def _cut(self, rec: ImageRecord, tile_set: str) -> None:
        settings = self.settings  # one reading: the mark and the sources it is named in
        mark = active_watermark(settings)
        if tile_set == "plain":
            # Read, never written: the upload is the owner's file (CLAUDE.md). The mark goes
            # onto the decoded copy in memory.
            original = settings.data_dir / rec.original_path
            img, icc = open_for_tiles(original)
            if mark is not None:
                stamp(img, mark, settings.fonts_dir)
            subsampling = jpeg_subsampling(original)

            def download(set_dir: Path) -> None:
                # The visitor's unlabelled download (#437): these pixels, mark and all,
                # encoded anew. The upload itself is never what a visitor is handed.
                save_download(img, set_dir / PLAIN_DOWNLOAD, icc=icc, subsampling=subsampling)

            cut_tiles(
                img,
                tiles_dir(settings, rec.id, "plain"),
                plain_source(settings),
                icc=icc,
                also=download,
            )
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
