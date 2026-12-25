"""The background writing of AI overviews (#385).

One overview at a time. The queue is the ``queued`` rows of ``ai_overviews``, oldest first,
so it survives a restart; routes and hooks only add to it. Nothing here is reachable from a
public route: a visitor can never start a run.

A run starts only while the feature is on, the public gallery is on, the image is published
with an export, and the month's spend is under the budget. Every Claude response is put on
the books as it is reported, whether or not its run comes to anything.
"""

from __future__ import annotations

import asyncio
import json
import logging
import sqlite3
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from functools import partial

from ..config import Settings, SettingsSource
from ..db import Database
from ..models import ImageRecord
from ..storage import render_dir
from . import budget
from .facts import LabelFact, drawn_facts, labels_key
from .prices import Usage
from .writer import (
    FAILURE_SENTENCES,
    FailureCode,
    OverviewFailure,
    OverviewWriter,
    WriteRequest,
    Written,
)

log = logging.getLogger(__name__)

#: How long after a failed run the photo is tried once more. Read when the retry is scheduled.
RETRY_DELAY_SECONDS: float = 300
#: Runs a job may start before it is given up: the first and its one retry.
MAX_ATTEMPTS = 2

#: The longest the worker sleeps before it looks at the queue again by itself. Read at each
#: nap.
LOOK_SECONDS: float = 3600
#: And the shortest, so that a row it cannot move never turns the loop into a spin.
MIN_NAP_SECONDS: float = 1
#: How soon to try again what the database would not take, or would not let be read.
HELD_RETRY_SECONDS: float = 30
#: After this many database errors in a row on one photo before its run, the trouble is
#: taken to be that photo's rows: it is given up, so that it does not block the queue.
UNREAD_TRIES = 20

#: The worker's own failure: what the export drew is not known, or its picture is gone.
NEEDS_EXPORT = "needs_export"
SENTENCES: dict[str, str] = {
    **{str(code): text for code, text in FAILURE_SENTENCES.items()},
    NEEDS_EXPORT: "Export this image again to write its overview.",
}
#: Why nothing is being written at the moment, when it is not the account's doing.
HELD_SENTENCES: dict[str, str] = {
    "off": "AI overviews are switched off.",
    "books": "AI overviews are paused: what they cost could not be recorded.",
    "gallery_off": "Waiting for the public gallery to be switched on.",
    "budget": "Waiting for next month's budget.",
}


def sentence(code: str | None) -> str:
    """What the owner is told for a stored failure code. A code this build does not know (a
    newer build wrote it) reads as the general sentence, never as itself."""
    return SENTENCES.get(code or "", SENTENCES["other"])


def held_sentence(held: str) -> str:
    return HELD_SENTENCES.get(held) or sentence(held)


class Refused(Exception):
    """The owner asked for an overview that cannot be written now; ``sentence`` says why."""

    def __init__(self, sentence: str) -> None:
        super().__init__(sentence)
        self.sentence = sentence


NOT_PUBLISHED = "Publish the image before writing its overview."
NO_LABELS = "This image has no labels to write about."
BUDGET_SPENT = "This month's AI overview budget is spent."
FOREIGN_STATE = (
    "This photo's overview was left by a newer version of AstroCaption; update to change it."
)


def _stamp(moment: datetime) -> str:
    return moment.astimezone(UTC).replace(microsecond=0).isoformat()


class OverviewWorker:
    def __init__(
        self,
        db: Database,
        settings: SettingsSource | Settings,
        writer: OverviewWriter,
        *,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.db = db
        self._source = (
            settings if isinstance(settings, SettingsSource) else SettingsSource(settings)
        )
        self._writer = writer
        self._now = now
        #: The account failure the queue is paused for. In memory: a restart tries again.
        self._paused: FailureCode | None = None
        self._task: asyncio.Task[None] | None = None
        # What a failing database (a full disk, an I/O error) kept this process from
        # writing down. Held here and written on a later pass, and until then no new run
        # starts: the budget must not be blind, and a row must not stay ``writing``.
        #: Charges not yet on the books, each a call that records one.
        self._unbooked: list[Callable[[], object]] = []
        #: Per image, the outcome of its run that is not yet stored (it is still ``writing``).
        self._unsettled: dict[str, Callable[[], object]] = {}
        #: The last pass could not read the database: look again soon, and fail no photo.
        self._unread = False
        #: The photo whose run the database kept from starting, and how often in a row.
        self._unread_row: tuple[str, int] = ("", 0)
        self._wake = asyncio.Event()

    @property
    def settings(self) -> Settings:
        return self._source.current()

    # -- lifecycle --------------------------------------------------------------------

    async def start(self) -> None:
        """Settle what a killed process left half done, then start working the queue."""
        try:
            self._settle_interrupted()
        except Exception:
            log.exception("AI overviews: could not settle the runs an earlier process left")
        if self._task is None:
            self._task = asyncio.create_task(self._run(), name="overview-worker")

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is None:
            return
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        # What is held lives in this process alone. Lost, a text already paid for would be
        # written (and charged) again after the restart, or a charge would never be booked.
        if self._unbooked or self._unsettled:
            self._catch_up()
        if self._unbooked or self._unsettled:
            log.error(
                "AI overviews: stopping with %d charge(s) and %d outcome(s) the database "
                "would not take; they are lost",
                len(self._unbooked),
                len(self._unsettled),
            )

    def wake(self, *, clear_pause: bool = True) -> None:
        """Look at the queue now: something was queued, or the settings changed. Unless told
        otherwise this also lifts an account pause, since whoever calls may have just fixed
        the account (a saved key) or asks for another try."""
        if clear_pause:
            self._paused = None
        self._wake.set()

    def _settle_interrupted(self) -> None:
        """A row still ``writing`` belongs to a process that died mid-run. Its response was
        paid for and never reported, so an estimate goes on the books; the run keeps its
        attempt, which bounds what a crash loop can spend."""
        for row in self.db.writing_overviews():
            log.warning("AI overview of %s: its run was interrupted by a restart", row.image_id)
            self._charge(
                row.image_id,
                self.settings.ai_overview_model,
                Usage(),
                completed=False,
                exact=False,
            )
            if row.attempts >= MAX_ATTEMPTS:
                self._settle(row.image_id, partial(self.db.fail_overview, row.image_id, "other"))
            else:
                self._settle(row.image_id, partial(self.db.retry_overview, row.image_id, None))

    async def _run(self) -> None:
        while True:
            self._wake.clear()
            try:
                worked = await self.step()
            except Exception as exc:
                log.exception("AI overviews: a pass over the queue failed")
                # A queue that cannot be read is looked at again soon, as a row is.
                self._unread = self._unread or isinstance(exc, sqlite3.Error)
                worked = False
            if worked:
                continue
            regular = not (self._unbooked or self._unsettled or self._unread)
            try:
                await asyncio.wait_for(self._wake.wait(), timeout=self._nap())
            except TimeoutError:
                # The look it takes by itself is also when an account pause is tried again;
                # the short naps on what is held are not that look.
                if regular:
                    self._paused = None

    def _nap(self) -> float:
        """Seconds until there may be something to do without anyone saying so: a retry
        falls due, a month (and its budget) starts, or the regular look."""
        if self._unbooked or self._unsettled or self._unread:
            return HELD_RETRY_SECONDS
        now = self._now()
        waits = [LOOK_SECONDS]
        _, month_end = budget.month_bounds(now)
        waits.append((datetime.fromisoformat(month_end) - now).total_seconds())
        try:
            due = self.db.next_overview_time(_stamp(now))
            if due is not None:
                waits.append((datetime.fromisoformat(due) - now).total_seconds())
        except Exception:
            log.exception("AI overviews: could not read when the next retry is due")
        return max(MIN_NAP_SECONDS, min(waits))

    async def step(self) -> bool:
        """One pass: write the oldest due overview. False when the queue is held, nothing is
        due, or the row did not move (so the loop naps and never spins on it)."""
        self._unread = False
        if self._unbooked or self._unsettled:
            # First what an earlier pass could not write down; whether that moved anything.
            return self._catch_up()
        if self.held() is not None:
            return False
        image_id = self.db.next_overview(_stamp(self._now()))
        if image_id is None:
            return False
        try:
            worked = await self.process(image_id)
        except sqlite3.Error:
            # The database's trouble, not this photo's: it stays queued, and so do those
            # behind it, which would fail the same way. Unless it goes on for this one
            # photo: then its own rows are what cannot be read, and it is given up.
            log.exception("AI overview of %s: the database could not be read", image_id)
            tries = self._unread_row[1] + 1 if self._unread_row[0] == image_id else 1
            if tries >= UNREAD_TRIES:
                self._unread_row = ("", 0)
                return self.db.fail_overview(image_id, "other")
            self._unread_row = (image_id, tries)
            self._unread = True
            return False
        except Exception:
            # Before its run started (after that, ``process`` keeps its own house). Given
            # up, so that one row that cannot be read does not hold up all those behind it.
            log.exception("AI overview of %s: could not be started", image_id)
            self._unread_row = ("", 0)
            return self.db.fail_overview(image_id, "other")
        self._unread_row = ("", 0)
        return worked

    def _catch_up(self) -> bool:
        """Write down what earlier passes could not. Whether anything got written."""
        moved = False
        for book in list(self._unbooked):
            try:
                book()
            except Exception:
                log.exception("AI overviews: a charge still cannot be recorded")
                break
            self._unbooked.remove(book)
            moved = True
        for image_id, settle in list(self._unsettled.items()):
            try:
                settle()
            except Exception:
                log.exception("AI overview of %s: its outcome still cannot be stored", image_id)
                break
            del self._unsettled[image_id]
            moved = True
        return moved

    def _settle(self, image_id: str, settle: Callable[[], object]) -> None:
        """Store a run's outcome. If the database will not take it the row would stay
        ``writing`` for as long as this process lives, with a text already paid for lost:
        the outcome is kept and stored on a later pass instead."""
        try:
            settle()
        except Exception:
            log.exception("AI overview of %s: its outcome could not be stored; kept", image_id)
            self._unsettled[image_id] = settle

    # -- what holds the queue ---------------------------------------------------------

    def held(self) -> str | None:
        """Why no run may start now, or None: ``off``, ``gallery_off``, ``books`` (something
        could not be written to the database yet), an account failure's code, or ``budget``."""
        settings = self.settings
        if not settings.ai_overview_on:
            return "off"
        if not settings.public_gallery_enabled:
            return "gallery_off"  # nobody could read it (as with gallery copies, #341)
        if self._unbooked or self._unsettled:
            return "books"
        if self._paused is not None:
            return self._paused
        if not budget.under_budget(settings, self.db, self._now()):
            return "budget"
        return None

    @property
    def notice(self) -> str | None:
        """What the whole queue waits on that the owner has to know of, as its sentence: an
        account failure, or costs that could not be recorded."""
        if self._unbooked or self._unsettled:
            return HELD_SENTENCES["books"]
        return None if self._paused is None else FAILURE_SENTENCES[self._paused]

    # -- what queues an overview ----------------------------------------------------

    def on_published(self, rec: ImageRecord) -> bool:
        """A publish, or an export of a published image: queue its overview unless these
        very labels already have a text or a failed attempt (so that toggling Published
        never pays twice for the same failure; the owner's Retry does that). Whether it was
        queued. Never while the feature is off: switching it on writes nothing by itself."""
        try:
            return self._on_published(rec)
        except Exception:
            # The publish or the export this follows has succeeded and must say so.
            log.exception("AI overview of %s: could not be queued after its publish", rec.id)
            return False

    def on_exported(self, before: ImageRecord, after: ImageRecord) -> bool:
        """An export of a published image, given its record before and after. As a publish,
        except that a photo with no overview is queued only when this export changed which
        labels it shows: a new style alone never spends anything, and a photo published
        before the feature was switched on waits for the owner's request. Labels that were
        not kept by the older export (before schema 12, edited since) count as unchanged."""
        try:
            had = drawn_facts(self.db, before)
            return self._on_published(after, had=had, exported=True)
        except Exception:
            log.exception("AI overview of %s: could not be queued after its export", after.id)
            return False

    def _on_published(
        self, rec: ImageRecord, *, had: list[LabelFact] | None = None, exported: bool = False
    ) -> bool:
        if not self.settings.ai_overview_on or not rec.published:
            return False
        facts = drawn_facts(self.db, rec)
        row = self.db.get_overview(rec.id)
        if facts is None:
            wanted = row is None  # once, so that the owner is told to export again
        elif not facts:
            wanted = False
        elif row is None:
            wanted = not exported or (had is not None and labels_key(had) != labels_key(facts))
        else:
            key = labels_key(facts)
            covered = (row.has_text and row.labels_key == key) or (
                row.state == "failed" and row.job_key == key
            )
            wanted = not covered
        queued = wanted and self.db.queue_overview(rec.id, _stamp(self._now()))
        if queued or (row is not None and row.state == "queued"):
            # Also for a row that was queued before and has only now become due again (it
            # waited while the image was unpublished).
            self.wake(clear_pause=False)
        return queued

    def request(self, image_id: str) -> None:
        """The owner asks for this image's overview (Write, Retry, Regenerate). Raises
        ``Refused`` with the reason; one already queued or being written is not an error."""
        settings = self.settings
        if not settings.ai_overview_on:
            raise Refused(HELD_SENTENCES["off"])
        rec = self.db.get_image(image_id)
        if rec is None or not rec.published:
            raise Refused(NOT_PUBLISHED)
        facts = drawn_facts(self.db, rec)
        if facts is None:
            raise Refused(SENTENCES[NEEDS_EXPORT])
        if not facts:
            raise Refused(NO_LABELS)
        if not budget.under_budget(settings, self.db, self._now()):
            raise Refused(BUDGET_SPENT)
        if self.db.overview_is_foreign(image_id):
            # Read as "none" everywhere, but there is a row, and queueing over it would
            # change nothing: said, so that Write is not a button that does nothing (#392).
            raise Refused(FOREIGN_STATE)
        self.db.queue_overview(image_id, _stamp(self._now()))
        self.wake()

    def missing(self) -> list[str]:
        """The published photos an overview could be written for that have none and none on
        the way, oldest first."""
        return self._missing()[0]

    def needs_export(self) -> int:
        """How many published photos have no overview and cannot get one until they are
        exported again: what their last export drew is not known."""
        return self._missing()[1]

    def _missing(self) -> tuple[list[str], int]:
        writable: list[str] = []
        unknown = 0
        for rec in self.db.images_missing_overview():
            facts = drawn_facts(self.db, rec)
            if facts is None:
                unknown += 1
            elif facts:
                writable.append(rec.id)
        return writable, unknown

    def queue_missing(self) -> int:
        if not self.settings.ai_overview_on:
            raise Refused(HELD_SENTENCES["off"])
        at = _stamp(self._now())
        queued = sum(self.db.queue_overview(image_id, at) for image_id in self.missing())
        self.wake()
        return queued

    # -- one run ------------------------------------------------------------------------

    async def process(self, image_id: str) -> bool:
        """Write the queued overview of one image. Whether its row moved: False leaves it
        exactly as it was (the image is gone or not published, or the job is not queued)."""
        settings = self.settings
        rec = self.db.get_image(image_id)
        if rec is None or not rec.published:
            return False
        facts = drawn_facts(self.db, rec)
        if facts is None:
            log.info("AI overview of %s: what its export drew is not known", image_id)
            return self.db.fail_overview(image_id, NEEDS_EXPORT)
        if not facts:
            self.db.drop_overview_job(image_id)  # nothing labelled: nothing to write about
            return True
        try:
            preview = render_dir(settings, image_id) / "annotated_preview.jpg"
            picture = await asyncio.to_thread(preview.read_bytes)
        except OSError as exc:
            log.warning("AI overview of %s: its annotated preview does not read: %s", image_id, exc)
            return self.db.fail_overview(image_id, NEEDS_EXPORT)
        key = labels_key(facts)
        if not self.db.start_overview(image_id, key):
            return False
        model, web_search = settings.ai_overview_model, settings.ai_overview_web_search
        request = WriteRequest(
            api_key=settings.anthropic_api_key,
            model=model,
            web_search=web_search,
            picture=picture,
            facts=facts,
            calibration=rec.calibration,
        )

        def on_usage(used_model: str, usage: Usage, completed: bool, exact: bool) -> None:
            self._charge(
                image_id, used_model, usage, completed=completed, exact=exact, search=web_search
            )

        log.info("AI overview of %s: writing with %s", image_id, model)
        try:
            written = await self._writer.write(request, on_usage)
        except asyncio.CancelledError:
            # Shutting down. The writer has reported what the response used; the photo is
            # not to blame, so it keeps its attempt. Nothing here may stand in the way of
            # the cancellation: a row left ``writing`` is settled at the next start.
            try:
                self.db.release_overview(image_id)
            except Exception:
                log.exception("AI overview of %s: not released at shutdown", image_id)
            raise
        except OverviewFailure as failure:
            self._failed(image_id, model, web_search, failure)
        except Exception:
            # The writer promises fixed failures only; this is a mistake of ours.
            log.exception("AI overview of %s: the run broke", image_id)
            self._failed(image_id, model, web_search, OverviewFailure("other"))
        else:
            self._settle(image_id, partial(self._landed, image_id, key, written, web_search))
        return True

    def _charge(
        self,
        image_id: str,
        model: str,
        usage: Usage,
        *,
        completed: bool,
        exact: bool,
        search: bool | None = None,
    ) -> None:
        """Put one response on the books. Never raises: a charge the database will not take
        is kept and recorded on a later pass, and holds the queue until then."""
        if search is None:
            search = self.settings.ai_overview_web_search
        book = partial(
            budget.record,
            self.db,
            image_id=image_id,
            model=model,
            usage=usage,
            completed=completed,
            exact=exact,
            # What a cut-off response is charged at the least: an overview's usual cost.
            at_least=0.0 if exact else budget.trial_cost_usd(model, search),
            now=self._now(),
        )
        try:
            book()
        except Exception:
            log.exception(
                "AI overview of %s: its cost could not be recorded; kept (%s, %s, exact=%s)",
                image_id,
                model,
                usage,
                exact,
            )
            self._unbooked.append(book)

    def _landed(self, image_id: str, key: str, written: Written, web_search: bool) -> None:
        stored = self.db.finish_overview(
            image_id,
            labels_key=key,
            markdown=written.markdown,
            blocks_json=json.dumps([b.model_dump() for b in written.overview.blocks]),
            sources_json=json.dumps([s.model_dump() for s in written.overview.sources]),
            model=written.model,
            web_search=web_search,
            written_at=_stamp(self._now()),
        )
        if stored:
            log.info("AI overview of %s: written", image_id)
        else:
            # Gone during the run, unless this is a second go at an outcome whose text an
            # earlier go stored before it broke: what follows is then still owed.
            row = self.db.get_overview(image_id)
            if row is None or not row.has_text or row.labels_key != key:
                log.info("AI overview of %s: its image went away during the run", image_id)
                return
        # An export during the run drew other labels: the text is already behind.
        rec = self.db.get_image(image_id)
        if rec is not None and rec.published:
            facts = drawn_facts(self.db, rec)
            if facts and labels_key(facts) != key:
                self.db.queue_overview(image_id, _stamp(self._now()))

    def _failed(
        self, image_id: str, model: str, web_search: bool, failure: OverviewFailure
    ) -> None:
        if failure.partial is not None:
            # A response that was under way when the run died and was never reported.
            self._charge(
                image_id,
                model,
                failure.partial,
                completed=False,
                exact=failure.partial_exact,
                search=web_search,
            )
        if failure.account:
            # The next photo would fail the same way: the queue waits, and this photo has
            # not used up an attempt.
            log.warning("AI overviews paused: %s", failure.code)
            self._paused = failure.code
            self._settle(image_id, partial(self.db.release_overview, image_id))
            return
        self._settle(image_id, partial(self._store_failure, image_id, failure.code))

    def _store_failure(self, image_id: str, code: str) -> None:
        row = self.db.get_overview(image_id)
        if row is None:
            return  # deleted during the run
        # A run that timed out is not tried again by itself: the slow ones are the dear ones.
        if code == "timed_out" or row.attempts >= MAX_ATTEMPTS:
            log.warning("AI overview of %s: given up (%s)", image_id, code)
            self.db.fail_overview(image_id, code)
        else:
            later = self._now() + timedelta(seconds=RETRY_DELAY_SECONDS)
            log.info("AI overview of %s: failed (%s); one more try later", image_id, code)
            self.db.retry_overview(image_id, _stamp(later))
