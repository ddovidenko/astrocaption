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

from .config import Settings, SettingsSource
from .db import Database
from .models import ImageRecord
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
    tiles_dir,
)

log = logging.getLogger(__name__)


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
        self._queue: asyncio.Queue[str] = asyncio.Queue()
        self._queued: set[str] = set()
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
            if not self.settings.public_plain_zoom:
                # Switched off between two runs (the environment can do that): what was cut
                # while it was on must not lie about.
                await self.remove_plain()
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
        if image_id not in self._queued:
            self._queued.add(image_id)
            self._queue.put_nowait(image_id)

    def _wants_plain(self, rec: ImageRecord) -> bool:
        settings = self.settings
        return settings.public_plain_zoom and not plain_is_current(settings, rec)

    def _stale(self) -> list[str]:
        settings = self.settings
        return [
            rec.id
            for rec in self.db.published_images()
            if export_exists(settings, rec)
            and (not annotated_is_current(settings, rec) or self._wants_plain(rec))
        ]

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
            image_id = await self._queue.get()
            self._queued.discard(image_id)
            try:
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
        """Cut whichever of the image's sets is missing or old. The lock is let go between
        the two, so an export that has been waiting goes before the second."""
        if await self._cut_set(image_id, "annotated"):
            await self._cut_set(image_id, "plain")

    def _needed(self, rec: ImageRecord, tile_set: str) -> bool:
        if tile_set == "plain":
            return self._wants_plain(rec)
        return not annotated_is_current(self.settings, rec)

    async def _cut_set(self, image_id: str, tile_set: str) -> bool:
        """One set of one image, if it is needed. False when the image is gone or no longer
        a visitor's to see, so there is nothing further to do for it."""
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
                return True
            after = self.db.get_image(image_id)
            if after is None:
                await self._drop_deleted(image_id)
                return False
            log.info("tiles: cut %s in %.1f s", what, time.monotonic() - started)
            if tile_set == "plain":
                if not self.settings.public_plain_zoom:
                    # Switched off while this was being cut: its removal pass has been and gone.
                    await asyncio.to_thread(
                        shutil.rmtree, tiles_dir(self.settings, image_id, "plain"), True
                    )
            elif not annotated_is_current(self.settings, after):
                self.enqueue(image_id)  # exported again meanwhile: these tiles are already old
            return True

    async def remove_plain(self) -> None:
        """Remove every unlabelled set, between cuts. For the setting going off: nothing
        serves the sets from that moment, this only gives the disk back."""
        async with self.lock:
            removed = await asyncio.to_thread(remove_plain_sets, self.settings)
        if removed:
            log.info("tiles: removed %d unlabelled set(s); the setting is off", removed)

    def remove_plain_soon(self) -> None:
        """``remove_plain`` in the background, for a caller that must not wait for a cut."""

        async def remove() -> None:
            try:
                await self.remove_plain()
            except Exception:
                # Nothing serves the sets while the setting is off; the next start removes them.
                log.exception("tiles: could not remove the unlabelled sets")

        task = asyncio.create_task(remove(), name="remove-plain-tiles")
        self._removals.add(task)
        task.add_done_callback(self._removals.discard)

    async def _drop_deleted(self, image_id: str) -> None:
        """The image was deleted while its cut ran. The delete stays the last word: whatever
        the cut wrote goes, and only that (the upload's directory is the delete route's)."""
        await asyncio.to_thread(shutil.rmtree, render_dir(self.settings, image_id), True)
        log.info("tiles: %s was deleted during its cut", image_id)

    def _cut(self, rec: ImageRecord, tile_set: str) -> None:
        settings = self.settings
        if tile_set == "plain":
            # Read, never written: the upload is the owner's file (CLAUDE.md).
            img, icc = open_for_tiles(settings.data_dir / rec.original_path)
            cut_tiles(img, tiles_dir(settings, rec.id, "plain"), plain_source(), icc=icc)
            return
        source = export_source(settings, rec)
        if source is None:  # _visible saw the file a moment ago
            raise FileNotFoundError("the export went away before its cut")
        img, icc = open_for_tiles(render_dir(settings, rec.id) / "annotated.jpg")
        cut_tiles(img, tiles_dir(settings, rec.id, "annotated"), source, icc=icc)
