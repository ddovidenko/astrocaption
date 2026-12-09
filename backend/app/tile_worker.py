"""Background cutting of the gallery viewer's tiles (#303).

One image at a time, in a thread, under a lock the export route shares: a cut and an export
each hold a whole picture in memory, and two of the largest at once could take the single
process down. ``asyncio.Lock`` wakes its waiters in order, so an export asked for during a cut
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

    def enqueue(self, image_id: str) -> None:
        if image_id not in self._queued:
            self._queued.add(image_id)
            self._queue.put_nowait(image_id)

    def _stale(self) -> list[str]:
        settings = self.settings
        return [
            rec.id
            for rec in self.db.published_images()
            if export_exists(settings, rec) and not annotated_is_current(settings, rec)
        ]

    def enqueue_stale(self) -> int:
        """Queue every published image whose annotated set is not current; how many that is."""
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
        async with self.lock:
            rec = self._visible(image_id)
            if rec is None or annotated_is_current(self.settings, rec):
                return
            started = time.monotonic()
            # Before the cut, so the log names the image even if the process dies under it.
            log.info("tiles: cutting %s (%d × %d)", image_id, rec.width, rec.height)
            try:
                await asyncio.to_thread(self._cut, rec)
            except Exception:
                if self.db.get_image(image_id) is None:
                    await self._drop_deleted(image_id)  # which may be all that made it fail
                else:
                    # Left without tiles; the viewer falls back to the preview. Tried again
                    # at the next start or export.
                    log.exception("tiles: cutting %s failed", image_id)
                return
            after = self.db.get_image(image_id)
            if after is None:
                await self._drop_deleted(image_id)
                return
            log.info("tiles: cut %s in %.1f s", image_id, time.monotonic() - started)
            if not annotated_is_current(self.settings, after):
                self.enqueue(image_id)  # exported again meanwhile: these tiles are already old

    async def _drop_deleted(self, image_id: str) -> None:
        """The image was deleted while its cut ran. The delete stays the last word: whatever
        the cut wrote goes, and only that (the upload's directory is the delete route's)."""
        await asyncio.to_thread(shutil.rmtree, render_dir(self.settings, image_id), True)
        log.info("tiles: %s was deleted during its cut", image_id)

    def _cut(self, rec: ImageRecord) -> None:
        settings = self.settings
        source = export_source(settings, rec)
        if source is None:  # _visible saw the file a moment ago
            raise FileNotFoundError("the export went away before its cut")
        img, icc = open_for_tiles(render_dir(settings, rec.id) / "annotated.jpg")
        cut_tiles(img, tiles_dir(settings, rec.id, "annotated"), source, icc=icc)
