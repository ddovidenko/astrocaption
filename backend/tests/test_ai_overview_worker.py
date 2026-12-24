"""The worker that writes AI overviews (#385): one run and how it ends, then the queue."""

from __future__ import annotations

import asyncio
import dataclasses
import json
import logging
import sqlite3
import time
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from app.ai import overview_worker
from app.ai.budget import month_usage
from app.ai.facts import LabelFact, drawn_facts, facts_json, labels_key
from app.ai.overview_worker import OverviewWorker
from app.ai.prices import Usage
from app.ai.writer import FAILURE_SENTENCES, OverviewFailure
from app.config import Settings
from app.db import Database
from app.models import ImageRecord, OverviewRow
from tests.ai_helpers import FACTS, MARKDOWN, FakeWriter, written
from tests.conftest import (
    FakeSolver,
    ai_settings,
    make_client,
    make_overview_worker,
    publish_exported,
)

NOW = datetime(2026, 12, 15, 12, 0, tzinfo=UTC)
T0 = "2026-12-15T11:00:00+00:00"
COST = 0.22  # tests.ai_helpers.ONE_RESPONSE on Claude Sonnet 5.6
OTHER = [LabelFact(name="M 42", kind="nebula", also=[], where="centre")]


@pytest.fixture
def settings(settings: Settings) -> Settings:
    return ai_settings(settings)


@pytest.fixture
def db(settings: Settings) -> Database:
    database = Database(settings.db_path)
    settings.ensure_dirs()
    database.init()
    return database


def photo(
    settings: Settings,
    db: Database,
    image_id: str = "img-1",
    facts: list[LabelFact] | None = FACTS,
    at: str | None = T0,
) -> None:
    """A published, exported image with its drawn labels, queued at ``at`` (None: not)."""
    n = int(image_id.rsplit("-", 1)[1])
    publish_exported(settings, db, image_id, stamp=f"2026-12-0{n}T10:00:00Z")
    if facts is not None:
        db.update_image(image_id, {"exported_labels_json": facts_json(facts)})
    else:
        # An export from before the list was kept, whose document has changed since.
        db.update_image(image_id, {"exported_hash": "as-exported"})
    if at is not None:
        assert db.queue_overview(image_id, at)


def worker_for(settings: Settings, db: Database, writer: FakeWriter, **kw: Any) -> OverviewWorker:
    kw.setdefault("now", lambda: NOW)
    made: OverviewWorker = make_overview_worker(settings, db, writer, **kw)
    return made


def row_of(db: Database, image_id: str = "img-1") -> OverviewRow:
    row = db.get_overview(image_id)
    assert row is not None
    return row


def usage_rows(db: Database) -> list[dict[str, Any]]:
    with db.connect() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM ai_usage ORDER BY id")]


def run[T](work: Callable[[], Awaitable[T]]) -> T:
    async def go() -> T:
        return await work()

    return asyncio.run(go())


# -- one run -------------------------------------------------------------------------------


def test_a_run_stores_the_text_and_puts_its_cost_on_the_books(
    settings: Settings, db: Database
) -> None:
    photo(settings, db)
    writer = FakeWriter()
    assert run(lambda: worker_for(settings, db, writer).process("img-1")) is True
    row = row_of(db)
    assert (row.state, row.attempts, row.failure) == ("ready", 0, None)
    assert row.labels_key == row.job_key == labels_key(FACTS)
    assert (row.markdown, row.model, row.web_search) == (MARKDOWN, "claude-sonnet-5-6", True)
    assert row.written_at == NOW.isoformat()
    assert row.blocks_json and json.loads(row.blocks_json)[0]["type"] == "heading"
    assert row.sources_json == "[]"
    spent = month_usage(db, NOW)
    assert spent.overviews == 1 and spent.spend_usd == pytest.approx(COST)
    assert usage_rows(db)[0]["image_id"] == "img-1"
    (request,) = writer.requests
    assert request.facts == FACTS and request.picture.startswith(b"\xff\xd8")
    assert (request.api_key, request.model, request.web_search) == ("k", "claude-sonnet-5-6", True)


def test_a_first_failure_waits_for_its_retry_and_a_second_gives_up(
    settings: Settings, db: Database
) -> None:
    photo(settings, db)
    worker = worker_for(settings, db, FakeWriter(OverviewFailure("rate_limited")))
    assert run(lambda: worker.process("img-1")) is True
    row = row_of(db)
    wait = timedelta(seconds=overview_worker.RETRY_DELAY_SECONDS)
    assert (row.state, row.attempts, row.not_before) == ("queued", 1, (NOW + wait).isoformat())
    assert db.next_overview(NOW.isoformat()) is None
    assert run(lambda: worker.process("img-1")) is True
    row = row_of(db)
    assert (row.state, row.failure) == ("failed", "rate_limited")
    assert month_usage(db, NOW).overviews == 0 and len(usage_rows(db)) == 2


def test_a_run_that_timed_out_is_not_tried_again(settings: Settings, db: Database) -> None:
    photo(settings, db)
    writer = FakeWriter(OverviewFailure("timed_out"), usages=())
    run(lambda: worker_for(settings, db, writer).process("img-1"))
    assert (row_of(db).state, row_of(db).failure) == ("failed", "timed_out")


def test_the_usage_of_a_response_that_died_is_charged_as_an_estimate(
    settings: Settings, db: Database
) -> None:
    photo(settings, db)
    died = OverviewFailure("unreachable", Usage(input_tokens=2_000))
    run(lambda: worker_for(settings, db, FakeWriter(died, usages=())).process("img-1"))
    (charged,) = usage_rows(db)
    assert (charged["estimated"], charged["completed"], charged["cost_usd"]) == (1, 0, 1.0)
    assert (charged["image_id"], charged["input_tokens"]) == ("img-1", 2_000)


def test_a_whole_response_that_arrived_before_the_failure_is_charged_exactly(
    settings: Settings, db: Database
) -> None:
    photo(settings, db)
    whole = Usage(input_tokens=100_000, output_tokens=2_000)
    late = OverviewFailure("timed_out", whole, partial_exact=True)
    run(lambda: worker_for(settings, db, FakeWriter(late, usages=())).process("img-1"))
    (charged,) = usage_rows(db)
    assert (charged["estimated"], charged["cost_usd"]) == (0, pytest.approx(COST))


def test_an_account_failure_pauses_the_queue_and_costs_the_photo_no_attempt(
    settings: Settings, db: Database
) -> None:
    photo(settings, db)
    worker = worker_for(settings, db, FakeWriter(OverviewFailure("no_credits"), usages=()))
    assert worker.held() is None and worker.notice is None
    assert run(lambda: worker.process("img-1")) is True
    row = row_of(db)
    assert (row.state, row.attempts, row.failure) == ("queued", 0, None)
    assert worker.held() == "no_credits"
    assert worker.notice == FAILURE_SENTENCES["no_credits"]


def test_an_unexpected_error_in_the_run_is_a_failure_with_a_fixed_code(
    settings: Settings, db: Database, caplog: pytest.LogCaptureFixture
) -> None:
    photo(settings, db)
    worker = worker_for(settings, db, FakeWriter(RuntimeError("boom: /srv/data")))
    with caplog.at_level(logging.ERROR, logger="app.ai.overview_worker"):
        run(lambda: worker.process("img-1"))
        assert row_of(db).state == "queued"  # its one retry
        run(lambda: worker.process("img-1"))
    row = row_of(db)
    assert (row.state, row.failure) == ("failed", "other")
    assert "boom" not in row.model_dump_json()
    assert "img-1" in caplog.text and "boom" in caplog.text  # the traceback is in the log


def test_a_cancelled_run_goes_back_to_the_queue_with_its_attempt(
    settings: Settings, db: Database
) -> None:
    photo(settings, db)

    async def cancelled() -> None:
        writer = FakeWriter(gate=asyncio.Event())
        task = asyncio.create_task(worker_for(settings, db, writer).process("img-1"))
        await asyncio.wait_for(writer.entered.wait(), 5)
        assert row_of(db).state == "writing"
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    run(cancelled)
    row = row_of(db)
    assert (row.state, row.attempts) == ("queued", 0)


async def _mid_run(
    settings: Settings, db: Database, change: Callable[[], object], writer: FakeWriter
) -> bool:
    """Run ``img-1`` with ``change`` applied while the writer is at work."""
    assert writer.gate is not None
    task = asyncio.create_task(worker_for(settings, db, writer).process("img-1"))
    await asyncio.wait_for(writer.entered.wait(), 5)
    change()
    writer.gate.set()
    return await task


def test_an_image_deleted_during_the_run_leaves_no_row_and_keeps_its_cost(
    settings: Settings, db: Database
) -> None:
    photo(settings, db)
    writer = FakeWriter(gate=asyncio.Event())
    run(lambda: _mid_run(settings, db, lambda: db.delete_image("img-1"), writer))
    assert db.get_overview("img-1") is None
    assert month_usage(db, NOW).spend_usd == pytest.approx(COST)


def test_an_image_unpublished_during_the_run_keeps_the_text(
    settings: Settings, db: Database
) -> None:
    photo(settings, db)
    writer = FakeWriter(gate=asyncio.Event())
    unpublish = lambda: db.update_image("img-1", {"published": False})
    run(lambda: _mid_run(settings, db, unpublish, writer))
    assert (row_of(db).state, row_of(db).markdown) == ("ready", MARKDOWN)


def test_labels_exported_during_the_run_queue_another(settings: Settings, db: Database) -> None:
    photo(settings, db)
    writer = FakeWriter(gate=asyncio.Event())
    export = lambda: db.update_image("img-1", {"exported_labels_json": facts_json(OTHER)})
    run(lambda: _mid_run(settings, db, export, writer))
    row = row_of(db)
    assert (row.state, row.labels_key, row.markdown) == ("queued", labels_key(FACTS), MARKDOWN)
    assert (row.attempts, row.queued_at) == (0, NOW.isoformat())


def test_a_failed_replacement_leaves_the_old_text_readable(
    settings: Settings, db: Database
) -> None:
    photo(settings, db)
    writer = FakeWriter(written("old"), OverviewFailure("timed_out"))
    worker = worker_for(settings, db, writer)
    run(lambda: worker.process("img-1"))
    db.queue_overview("img-1", T0)
    run(lambda: worker.process("img-1"))
    row = row_of(db)
    assert (row.state, row.failure, row.markdown) == ("failed", "timed_out", "old")


def test_an_old_export_whose_labels_changed_fails_asking_for_an_export(
    settings: Settings, db: Database
) -> None:
    photo(settings, db, facts=None)  # exported before the list was kept; no matching document
    writer = FakeWriter()
    assert run(lambda: worker_for(settings, db, writer).process("img-1")) is True
    assert (row_of(db).state, row_of(db).failure) == ("failed", "needs_export")
    assert writer.requests == [] and usage_rows(db) == []
    assert overview_worker.sentence("needs_export") == (
        "Export this image again to write its overview."
    )


def test_a_missing_picture_fails_asking_for_an_export(settings: Settings, db: Database) -> None:
    photo(settings, db)
    (settings.renders_dir / "img-1" / "annotated_preview.jpg").unlink()
    writer = FakeWriter()
    run(lambda: worker_for(settings, db, writer).process("img-1"))
    assert (row_of(db).state, row_of(db).failure) == ("failed", "needs_export")
    assert writer.requests == []


def test_a_photo_with_no_enabled_label_drops_its_job_without_a_call(
    settings: Settings, db: Database
) -> None:
    photo(settings, db, facts=[])
    writer = FakeWriter()
    assert run(lambda: worker_for(settings, db, writer).process("img-1")) is True
    assert db.get_overview("img-1") is None and writer.requests == []


def test_an_unpublished_or_unknown_image_is_left_alone(settings: Settings, db: Database) -> None:
    photo(settings, db)
    db.update_image("img-1", {"published": False})
    writer = FakeWriter()
    worker = worker_for(settings, db, writer)
    assert run(lambda: worker.process("img-1")) is False
    assert run(lambda: worker.process("nope")) is False
    assert row_of(db).state == "queued" and writer.requests == []


def test_an_unknown_code_reads_as_the_general_sentence() -> None:
    assert overview_worker.sentence("something new") == FAILURE_SENTENCES["other"]
    assert overview_worker.sentence(None) == FAILURE_SENTENCES["other"]


# -- the queue -----------------------------------------------------------------------------


def three(settings: Settings, db: Database) -> None:
    for n, minute in ((2, 1), (1, 2), (3, 3)):
        photo(settings, db, f"img-{n}", at=f"2026-12-15T11:0{minute}:00+00:00")


def test_the_queue_is_worked_oldest_first_one_at_a_time(settings: Settings, db: Database) -> None:
    three(settings, db)
    writer = FakeWriter(usages=())
    worker = worker_for(settings, db, writer)

    async def steps() -> list[bool]:
        return [await worker.step() for _ in range(4)]

    assert run(steps) == [True, True, True, False]
    assert [r.facts for r in writer.requests] == [FACTS] * 3
    assert [row_of(db, f"img-{n}").state for n in (1, 2, 3)] == ["ready"] * 3


def test_the_writer_is_asked_in_queue_order(settings: Settings, db: Database) -> None:
    three(settings, db)
    seen: list[str] = []
    worker = worker_for(settings, db, FakeWriter(usages=()))
    process = worker.process

    async def noting(image_id: str) -> bool:
        seen.append(image_id)
        return await process(image_id)

    worker.process = noting  # type: ignore[method-assign]

    async def steps() -> None:
        while await worker.step():
            pass

    run(steps)
    assert seen == ["img-2", "img-1", "img-3"]


@pytest.mark.parametrize(
    "change, held",
    [
        ({"ai_overview_enabled": False}, "off"),
        ({"anthropic_api_key": None}, "off"),
        ({"public_gallery_enabled": False}, "gallery_off"),
        ({"ai_overview_monthly_budget_usd": 0.0}, "budget"),
    ],
)
def test_nothing_is_written_while_the_queue_is_held(
    settings: Settings, db: Database, change: dict[str, Any], held: str
) -> None:
    photo(settings, db)
    writer = FakeWriter()
    worker = worker_for(dataclasses.replace(settings, **change), db, writer)
    assert worker.held() == held
    assert run(worker.step) is False
    assert row_of(db).state == "queued" and writer.requests == []


def test_the_budget_stops_the_queue_after_the_overview_that_passed_it(
    settings: Settings, db: Database
) -> None:
    three(settings, db)
    worker = worker_for(
        dataclasses.replace(settings, ai_overview_monthly_budget_usd=0.01), db, FakeWriter()
    )

    async def steps() -> list[bool]:
        return [await worker.step(), await worker.step()]

    assert run(steps) == [True, False]
    assert worker.held() == "budget"
    states = sorted(row_of(db, f"img-{n}").state for n in (1, 2, 3))
    assert states == ["queued", "queued", "ready"]


def test_a_new_month_lets_the_waiting_ones_through(settings: Settings, db: Database) -> None:
    three(settings, db)
    clock = [NOW]
    worker = worker_for(
        dataclasses.replace(settings, ai_overview_monthly_budget_usd=0.01),
        db,
        FakeWriter(),
        now=lambda: clock[0],
    )

    async def steps() -> list[bool]:
        first = [await worker.step(), await worker.step()]
        clock[0] = datetime(2027, 1, 1, 0, 0, 1, tzinfo=UTC)
        return [*first, await worker.step()]

    assert run(steps) == [True, False, True]


def test_a_waiting_retry_is_taken_up_when_it_is_due(settings: Settings, db: Database) -> None:
    photo(settings, db)
    clock = [NOW]
    writer = FakeWriter(OverviewFailure("unreachable"), written(), usages=())
    worker = worker_for(settings, db, writer, now=lambda: clock[0])

    async def steps() -> list[bool]:
        early = [await worker.step(), await worker.step()]
        clock[0] = NOW + timedelta(seconds=overview_worker.RETRY_DELAY_SECONDS)
        return [*early, await worker.step()]

    assert run(steps) == [True, False, True]
    assert row_of(db).state == "ready"


def test_a_paused_queue_resumes_when_woken(settings: Settings, db: Database) -> None:
    photo(settings, db)
    writer = FakeWriter(OverviewFailure("no_credits"), written(), usages=())
    worker = worker_for(settings, db, writer)

    async def steps() -> list[bool]:
        paused = [await worker.step(), await worker.step()]
        worker.wake(clear_pause=False)
        still = await worker.step()
        worker.wake()
        return [*paused, still, await worker.step()]

    assert run(steps) == [True, False, False, True]
    assert worker.notice is None and row_of(db).state == "ready"


def _left_writing(db: Database, attempts: int) -> None:
    for attempt in range(attempts):
        assert db.start_overview("img-1", "k")
        if attempt + 1 < attempts:
            assert db.retry_overview("img-1", None)


def test_a_row_left_writing_by_a_killed_process_is_charged_and_queued_again(
    settings: Settings, db: Database
) -> None:
    photo(settings, db)
    _left_writing(db, 1)
    writer = FakeWriter(gate=asyncio.Event())  # the restarted run never gets to finish here
    worker = worker_for(settings, db, writer)

    async def restart() -> None:
        await worker.start()
        await asyncio.wait_for(writer.entered.wait(), 5)
        await worker.stop()

    run(restart)
    estimates = [r for r in usage_rows(db) if r["estimated"]]
    assert [(r["image_id"], r["cost_usd"], r["completed"]) for r in estimates] == [
        ("img-1", 1.0, 0)
    ]
    row = row_of(db)
    assert (row.state, row.attempts) == ("queued", 1)  # the killed run keeps its attempt


def test_a_row_killed_on_its_last_attempt_is_given_up(settings: Settings, db: Database) -> None:
    photo(settings, db)
    _left_writing(db, overview_worker.MAX_ATTEMPTS)
    writer = FakeWriter()
    worker = worker_for(settings, db, writer)

    async def restart() -> None:
        await worker.start()
        await asyncio.sleep(0.05)
        await worker.stop()

    run(restart)
    assert (row_of(db).state, row_of(db).failure) == ("failed", "other")
    assert writer.requests == [] and len(usage_rows(db)) == 1


def test_a_start_that_cannot_settle_what_was_left_still_runs(
    settings: Settings,
    db: Database,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    photo(settings, db)
    real = db.writing_overviews
    calls = [0]

    def locked() -> list[OverviewRow]:
        calls[0] += 1
        if calls[0] == 1:
            raise RuntimeError("database is locked")
        return real()

    monkeypatch.setattr(db, "writing_overviews", locked)
    writer = FakeWriter(usages=())
    worker = worker_for(settings, db, writer)

    async def go() -> None:
        with caplog.at_level(logging.ERROR, logger="app.ai.overview_worker"):
            await worker.start()
        await asyncio.wait_for(writer.entered.wait(), 5)
        await asyncio.sleep(0.01)
        await worker.stop()

    run(go)
    assert "could not settle" in caplog.text and row_of(db).state == "ready"


def test_a_row_the_run_cannot_move_does_not_spin_the_loop(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    photo(settings, db)
    worker = worker_for(settings, db, FakeWriter())
    calls = [0]

    async def stuck(image_id: str) -> bool:
        calls[0] += 1
        return False

    monkeypatch.setattr(worker, "process", stuck)
    monkeypatch.setattr(overview_worker, "LOOK_SECONDS", 0.05)
    monkeypatch.setattr(overview_worker, "MIN_NAP_SECONDS", 0.05)

    async def a_while() -> None:
        await worker.start()
        await asyncio.sleep(0.3)
        await worker.stop()

    run(a_while)
    assert 1 <= calls[0] < 10


def test_a_step_that_breaks_is_logged_and_the_loop_goes_on(
    settings: Settings,
    db: Database,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    photo(settings, db)
    writer = FakeWriter(usages=())
    worker = worker_for(settings, db, writer)
    failing_once(monkeypatch, db, "next_overview")  # the queue cannot be read, once
    monkeypatch.setattr(overview_worker, "LOOK_SECONDS", 0.02)
    monkeypatch.setattr(overview_worker, "HELD_RETRY_SECONDS", 0.02)
    monkeypatch.setattr(overview_worker, "MIN_NAP_SECONDS", 0.02)

    async def a_while() -> None:
        with caplog.at_level(logging.ERROR, logger="app.ai.overview_worker"):
            await worker.start()
            await asyncio.wait_for(writer.entered.wait(), 5)
            await asyncio.sleep(0.01)
            await worker.stop()

    run(a_while)
    assert "a pass over the queue failed" in caplog.text and row_of(db).state == "ready"


def test_the_hourly_look_lifts_an_account_pause(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    photo(settings, db)
    writer = FakeWriter(OverviewFailure("key_refused"), written(), usages=())
    worker = worker_for(settings, db, writer)
    monkeypatch.setattr(overview_worker, "LOOK_SECONDS", 0.05)
    monkeypatch.setattr(overview_worker, "MIN_NAP_SECONDS", 0.05)

    async def a_while() -> None:
        await worker.start()
        for _ in range(100):
            if row_of(db).state == "ready":
                break
            await asyncio.sleep(0.02)
        await worker.stop()

    run(a_while)
    assert row_of(db).state == "ready" and len(writer.requests) == 2


def test_stop_ends_the_worker_mid_run_and_can_be_called_twice(
    settings: Settings, db: Database
) -> None:
    photo(settings, db)
    writer = FakeWriter(gate=asyncio.Event())
    worker = worker_for(settings, db, writer)

    async def stopped() -> None:
        await worker.start()
        await asyncio.wait_for(writer.entered.wait(), 5)
        await worker.stop()
        await worker.stop()

    run(stopped)
    row = row_of(db)
    assert (row.state, row.attempts) == ("queued", 0)
    assert month_usage(db, NOW).spend_usd == pytest.approx(COST)  # reported before the stop


def test_a_woken_worker_takes_up_what_was_queued_meanwhile(
    settings: Settings, db: Database
) -> None:
    writer = FakeWriter(usages=())
    worker = worker_for(settings, db, writer)

    async def later() -> None:
        await worker.start()
        await asyncio.sleep(0.02)  # asleep on an empty queue
        photo(settings, db)
        worker.wake()
        await asyncio.wait_for(writer.entered.wait(), 2)
        await asyncio.sleep(0.01)
        await worker.stop()

    run(later)
    assert row_of(db).state == "ready"


def test_the_app_starts_and_stops_the_worker(settings: Settings, fake_solver: FakeSolver) -> None:
    photo(settings, Database(settings.db_path))
    writer = FakeWriter(usages=())
    with make_client(settings, lambda: fake_solver, overview_writer=writer) as client:
        worker = client.app.state.ai_worker  # type: ignore[attr-defined]
        assert isinstance(worker, OverviewWorker)
        for _ in range(200):
            if row_of(Database(settings.db_path)).state == "ready":
                break
            time.sleep(0.01)
    assert row_of(Database(settings.db_path)).state == "ready"
    assert worker._task is None  # stopped with the app


# -- when the worker's own writes fail (review of part 3) ------------------------------------


def failing_once(
    monkeypatch: pytest.MonkeyPatch, db: Database, name: str, times: int = 1
) -> list[int]:
    """Make ``db.<name>`` raise the first ``times`` calls; the count of calls so far."""
    real = getattr(db, name)
    calls = [0]

    def flaky(*args: Any, **kwargs: Any) -> Any:
        calls[0] += 1
        if calls[0] <= times:
            raise sqlite3.OperationalError("disk I/O error")
        return real(*args, **kwargs)

    monkeypatch.setattr(db, name, flaky)
    return calls


def test_a_text_that_could_not_be_stored_is_kept_and_stored_on_the_next_pass(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    photo(settings, db)
    failing_once(monkeypatch, db, "finish_overview")
    writer = FakeWriter()
    worker = worker_for(settings, db, writer)

    async def passes() -> list[bool]:
        return [await worker.step(), await worker.step(), await worker.step()]

    # The run; then the pass that stores what the run could not; then nothing left to do.
    assert run(passes) == [True, True, False]
    row = row_of(db)
    assert (row.state, row.markdown) == ("ready", MARKDOWN)
    assert len(writer.requests) == 1 and len(usage_rows(db)) == 1  # paid for once


def test_a_failure_that_could_not_be_stored_is_stored_on_the_next_pass(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    photo(settings, db)
    failing_once(monkeypatch, db, "retry_overview")
    died = OverviewFailure("unreachable", Usage(input_tokens=2_000))
    writer = FakeWriter(died, usages=())
    worker = worker_for(settings, db, writer)

    async def passes() -> None:
        await worker.step()
        assert row_of(db).state == "writing"  # stranded for the moment
        await worker.step()

    run(passes)
    row = row_of(db)
    assert (row.state, row.attempts) == ("queued", 1) and row.not_before is not None
    assert len(usage_rows(db)) == 1  # the partial charge is not booked again


def test_no_new_run_starts_while_an_outcome_waits_to_be_stored(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    three(settings, db)
    failing_once(monkeypatch, db, "finish_overview", times=3)
    writer = FakeWriter(usages=())
    worker = worker_for(settings, db, writer)

    async def passes() -> list[bool]:
        return [await worker.step() for _ in range(3)]

    assert run(passes) == [True, False, False]
    assert len(writer.requests) == 1


def test_a_shutdown_is_not_swallowed_when_the_row_cannot_be_released(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    photo(settings, db)
    failing_once(monkeypatch, db, "release_overview", times=99)
    writer = FakeWriter(gate=asyncio.Event())
    worker = worker_for(settings, db, writer)

    async def stopped() -> None:
        await worker.start()
        await asyncio.wait_for(writer.entered.wait(), 5)
        await asyncio.wait_for(worker.stop(), 2)

    run(stopped)


def test_every_interrupted_row_is_settled_and_charged_once_though_one_write_fails(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    three(settings, db)
    with db.connect() as conn:
        conn.execute("UPDATE ai_overviews SET state = 'writing', attempts = 2")
    failing_once(monkeypatch, db, "add_ai_usage")
    worker = worker_for(settings, db, FakeWriter())

    async def restart() -> None:
        await worker.start()
        await asyncio.sleep(0.05)
        await worker.stop()

    run(restart)
    assert [row_of(db, f"img-{n}").state for n in (1, 2, 3)] == ["failed"] * 3
    charged = sorted(r["image_id"] for r in usage_rows(db))
    assert charged == ["img-1", "img-2", "img-3"]


def test_a_charge_that_could_not_be_recorded_holds_the_queue_until_it_is(
    settings: Settings,
    db: Database,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    three(settings, db)
    failing_once(monkeypatch, db, "add_ai_usage", times=2)
    writer = FakeWriter()
    worker = worker_for(settings, db, writer)

    async def passes() -> list[Any]:
        with caplog.at_level(logging.ERROR, logger="app.ai.overview_worker"):
            first = await worker.step()
        held = worker.held()
        notice = worker.notice
        second = await worker.step()  # the charge still cannot be written: nothing starts
        third = await worker.step()  # now it can: booked, and still no new run in this pass
        booked = (len(writer.requests), worker.held(), len(usage_rows(db)))
        fourth = await worker.step()  # the queue moves on
        return [first, held, notice, second, third, booked, fourth]

    got = run(passes)
    assert got[:2] == [True, "books"]
    assert got[2] == "AI overviews are paused: what they cost could not be recorded."
    assert got[3:] == [False, True, (1, None, 1), True]
    assert "img-2" in caplog.text
    costs = [round(r["cost_usd"], 2) for r in usage_rows(db)]
    assert costs == [COST, COST]  # the first run's charge, booked once, then the second run's
    assert len(writer.requests) == 2
    assert row_of(db, "img-2").state == "ready"  # the text itself was never at risk


def test_a_row_that_breaks_before_its_run_is_failed_and_the_next_one_is_written(
    settings: Settings,
    db: Database,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    three(settings, db)  # img-2 is the oldest
    real = drawn_facts

    def broken(database: Database, rec: Any) -> Any:
        if rec.id == "img-2":
            raise RuntimeError("an unreadable row")
        return real(database, rec)

    monkeypatch.setattr("app.ai.overview_worker.drawn_facts", broken)
    writer = FakeWriter(usages=())
    worker = worker_for(settings, db, writer)

    async def passes() -> list[bool]:
        with caplog.at_level(logging.ERROR, logger="app.ai.overview_worker"):
            return [await worker.step() for _ in range(4)]

    assert run(passes) == [True, True, True, False]
    assert (row_of(db, "img-2").state, row_of(db, "img-2").failure) == ("failed", "other")
    assert [row_of(db, f"img-{n}").state for n in (1, 3)] == ["ready", "ready"]
    assert "img-2" in caplog.text


def test_a_step_that_keeps_breaking_does_not_spin_the_loop(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    photo(settings, db)
    worker = worker_for(settings, db, FakeWriter())
    calls = [0]

    async def broken() -> bool:
        calls[0] += 1
        raise sqlite3.OperationalError("disk I/O error")

    monkeypatch.setattr(worker, "step", broken)
    monkeypatch.setattr(overview_worker, "LOOK_SECONDS", 0.05)
    monkeypatch.setattr(overview_worker, "MIN_NAP_SECONDS", 0.05)

    async def a_while() -> None:
        await worker.start()
        await asyncio.sleep(0.3)
        await asyncio.wait_for(worker.stop(), 2)

    run(a_while)
    assert 1 <= calls[0] < 10


def test_usage_reported_after_the_image_was_deleted_is_still_charged(
    settings: Settings, db: Database
) -> None:
    photo(settings, db)
    died = OverviewFailure("unreachable", Usage(input_tokens=2_000))
    writer = FakeWriter(died, usages=(), gate=asyncio.Event())
    run(lambda: _mid_run(settings, db, lambda: db.delete_image("img-1"), writer))
    (charged,) = usage_rows(db)
    assert (charged["image_id"], charged["estimated"]) == ("img-1", 1)
    assert db.get_overview("img-1") is None


def test_a_hook_that_breaks_is_logged_and_queues_nothing(
    settings: Settings,
    db: Database,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    photo(settings, db, at=None)
    failing_once(monkeypatch, db, "get_overview")
    worker = worker_for(settings, db, FakeWriter())
    rec = db.get_image("img-1")
    assert rec is not None
    with caplog.at_level(logging.ERROR, logger="app.ai.overview_worker"):
        assert worker.on_published(rec) is False
    assert "img-1" in caplog.text


def test_publishing_again_wakes_the_worker_for_a_row_already_queued(
    settings: Settings, db: Database
) -> None:
    photo(settings, db)  # queued
    worker = worker_for(settings, db, FakeWriter())
    rec = db.get_image("img-1")
    assert rec is not None

    async def hook() -> bool:
        worker._wake.clear()
        assert worker.on_published(rec) is False  # nothing new to queue
        return worker._wake.is_set()

    assert run(hook) is True


def test_an_early_cut_off_is_charged_at_least_what_an_overview_costs(
    settings: Settings, db: Database
) -> None:
    photo(settings, db)
    # One cheap response on the books (a pause, a refusal) must not become "the dearest".
    cheap = ((Usage(input_tokens=5_000, output_tokens=100), False, True),)
    died = OverviewFailure("unreachable", Usage(input_tokens=2_000))
    run(lambda: worker_for(settings, db, FakeWriter(died, usages=cheap)).process("img-1"))
    exact, estimate = usage_rows(db)
    assert (exact["estimated"], estimate["estimated"]) == (0, 1)
    assert estimate["cost_usd"] == pytest.approx(0.28)  # the trial's figure with search on


def _exported_again(db: Database, facts: list[LabelFact]) -> tuple[ImageRecord, ImageRecord]:
    """The record before and after an export that drew ``facts``."""
    before = db.get_image("img-1")
    assert before is not None
    db.update_image("img-1", {"exported_labels_json": facts_json(facts)})
    after = db.get_image("img-1")
    assert after is not None
    return before, after


def test_an_export_with_the_same_labels_writes_nothing_for_a_photo_with_no_overview(
    settings: Settings, db: Database
) -> None:
    photo(settings, db, at=None)  # published before the feature was switched on
    worker = worker_for(settings, db, FakeWriter())
    before, after = _exported_again(db, list(reversed(FACTS)))  # a new style, the same names
    assert worker.on_exported(before, after) is False
    assert db.get_overview("img-1") is None


def test_an_export_with_other_labels_queues_a_photo_with_no_overview(
    settings: Settings, db: Database
) -> None:
    photo(settings, db, at=None)
    worker = worker_for(settings, db, FakeWriter())
    before, after = _exported_again(db, FACTS[:-1])
    assert worker.on_exported(before, after) is True
    assert row_of(db).state == "queued"


def test_an_export_of_a_photo_whose_older_labels_are_not_known_writes_nothing(
    settings: Settings, db: Database
) -> None:
    photo(settings, db, facts=None, at=None)  # exported before the list was kept, edited since
    db.update_image("img-1", {"exported_hash": "stale"})
    worker = worker_for(settings, db, FakeWriter())
    before, after = _exported_again(db, FACTS)
    assert worker.on_exported(before, after) is False
    assert db.get_overview("img-1") is None


def test_an_export_with_other_labels_replaces_a_text_as_a_publish_would(
    settings: Settings, db: Database
) -> None:
    photo(settings, db)
    run(lambda: worker_for(settings, db, FakeWriter()).process("img-1"))
    assert row_of(db).state == "ready"
    worker = worker_for(settings, db, FakeWriter())
    same = _exported_again(db, FACTS)
    assert worker.on_exported(*same) is False
    other = _exported_again(db, FACTS[:-1])
    assert worker.on_exported(*other) is True


def test_an_export_hook_that_breaks_is_logged_and_queues_nothing(
    settings: Settings,
    db: Database,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    photo(settings, db, at=None)
    worker = worker_for(settings, db, FakeWriter())
    before, after = _exported_again(db, FACTS[:-1])
    failing_once(monkeypatch, db, "get_overview")
    with caplog.at_level(logging.ERROR, logger="app.ai.overview_worker"):
        assert worker.on_exported(before, after) is False
    assert "img-1" in caplog.text


async def _until(check: Callable[[], bool]) -> None:
    for _ in range(500):
        if check():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("it never happened")


def test_a_text_still_held_at_shutdown_is_stored_before_the_worker_stops(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    photo(settings, db)
    failing_once(monkeypatch, db, "finish_overview", times=2)  # the run, and the next pass
    writer = FakeWriter()
    worker = worker_for(settings, db, writer)

    async def restarted() -> None:
        await worker.start()
        await _until(lambda: worker.held() == "books" and worker._wake.is_set() is False)
        await asyncio.sleep(0.05)  # it naps on what it holds
        await asyncio.wait_for(worker.stop(), 2)
        again = worker_for(settings, db, writer)
        await again.start()
        await asyncio.wait_for(again.stop(), 2)

    run(restarted)
    row = row_of(db)
    assert (row.state, row.markdown) == ("ready", MARKDOWN)
    (charged,) = usage_rows(db)  # no estimate on top of the exact charge, no second run
    assert charged["estimated"] == 0 and len(writer.requests) == 1


def test_a_charge_still_held_at_shutdown_is_recorded_before_the_worker_stops(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    photo(settings, db)
    failing_once(monkeypatch, db, "add_ai_usage", times=2)
    worker = worker_for(settings, db, FakeWriter())

    async def stopped() -> None:
        await worker.start()
        await _until(lambda: row_of(db).state == "ready")
        await asyncio.sleep(0.05)
        assert usage_rows(db) == []
        await asyncio.wait_for(worker.stop(), 2)

    run(stopped)
    assert month_usage(db, NOW).spend_usd == pytest.approx(COST)


def test_what_is_held_is_tried_again_soon_not_at_the_next_regular_look(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    photo(settings, db)
    failing_once(monkeypatch, db, "finish_overview", times=2)
    monkeypatch.setattr(overview_worker, "HELD_RETRY_SECONDS", 0.02)
    worker = worker_for(settings, db, FakeWriter())

    async def a_while() -> None:
        await worker.start()
        try:
            await _until(lambda: row_of(db).state == "ready")
        finally:
            failing_once(monkeypatch, db, "finish_overview", times=99)  # stop() adds nothing
            await asyncio.wait_for(worker.stop(), 2)

    run(a_while)


def test_labels_exported_during_the_run_still_queue_another_when_that_write_fails_once(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    photo(settings, db)
    writer = FakeWriter(gate=asyncio.Event())
    worker = worker_for(settings, db, writer)

    async def passes() -> None:
        task = asyncio.create_task(worker.step())
        await asyncio.wait_for(writer.entered.wait(), 5)
        db.update_image("img-1", {"exported_labels_json": facts_json(OTHER)})
        failing_once(monkeypatch, db, "queue_overview")
        assert writer.gate is not None
        writer.gate.set()
        await task
        assert row_of(db).state == "ready"  # the text is in; the new job is not, yet
        await worker.step()

    run(passes)
    row = row_of(db)
    assert (row.state, row.labels_key, row.markdown) == ("queued", labels_key(FACTS), MARKDOWN)


def test_a_database_that_cannot_be_read_fails_no_photo_and_is_tried_again_soon(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    three(settings, db)
    failing_once(monkeypatch, db, "get_image", times=3)
    writer = FakeWriter(usages=())
    worker = worker_for(settings, db, writer)

    async def passes() -> list[bool]:
        first = [await worker.step() for _ in range(3)]
        assert worker._nap() == overview_worker.HELD_RETRY_SECONDS
        return [*first, await worker.step()]

    assert run(passes) == [False, False, False, True]
    assert [row_of(db, f"img-{n}").state for n in (1, 2, 3)] == ["queued", "ready", "queued"]
    assert len(writer.requests) == 1


def test_a_row_the_database_keeps_refusing_to_read_is_given_up_and_the_rest_are_written(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    three(settings, db)  # img-2 is the oldest
    real = drawn_facts

    def broken(database: Database, rec: Any) -> Any:
        if rec.id == "img-2":
            raise sqlite3.DatabaseError("database disk image is malformed")
        return real(database, rec)

    monkeypatch.setattr("app.ai.overview_worker.drawn_facts", broken)
    worker = worker_for(settings, db, FakeWriter(usages=()))

    async def passes() -> list[bool]:
        return [await worker.step() for _ in range(overview_worker.UNREAD_TRIES + 3)]

    held = [False] * (overview_worker.UNREAD_TRIES - 1)
    assert run(passes) == [*held, True, True, True, False]
    assert (row_of(db, "img-2").state, row_of(db, "img-2").failure) == ("failed", "other")
    assert [row_of(db, f"img-{n}").state for n in (1, 3)] == ["ready", "ready"]


def test_a_read_that_works_again_starts_the_count_afresh(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    photo(settings, db)
    tries = overview_worker.UNREAD_TRIES - 1
    failing_once(monkeypatch, db, "get_image", times=tries)
    worker = worker_for(settings, db, FakeWriter(OverviewFailure("unreachable"), usages=()))

    async def passes() -> None:
        for _ in range(tries + 1):
            await worker.step()  # the last of these runs, and fails for a reason of its own
        db.retry_overview("img-1", None)
        failing_once(monkeypatch, db, "get_image", times=tries)
        for _ in range(tries):
            await worker.step()

    run(passes)
    assert row_of(db).state == "queued"  # not given up: these were new troubles


def test_a_queue_that_could_not_be_read_at_all_is_looked_at_again_soon(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    photo(settings, db)
    failing_once(monkeypatch, db, "next_overview")
    failing_once(monkeypatch, db, "next_overview_time")
    monkeypatch.setattr(overview_worker, "HELD_RETRY_SECONDS", 0.02)
    worker = worker_for(settings, db, FakeWriter())

    async def a_while() -> None:
        await worker.start()
        try:
            await _until(lambda: row_of(db).state == "ready")
        finally:
            await asyncio.wait_for(worker.stop(), 2)

    run(a_while)


def test_an_account_pause_outlasts_the_short_naps_on_what_is_held(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    photo(settings, db)
    failing_once(monkeypatch, db, "release_overview", times=2)
    monkeypatch.setattr(overview_worker, "HELD_RETRY_SECONDS", 0.02)
    writer = FakeWriter(OverviewFailure("key_refused"), usages=())
    worker = worker_for(settings, db, writer)

    async def a_while() -> str | None:
        await worker.start()
        try:
            await _until(lambda: row_of(db).state == "queued")
            await asyncio.sleep(0.2)
            return worker.held()
        finally:
            await asyncio.wait_for(worker.stop(), 2)

    assert run(a_while) == "key_refused"
    assert len(writer.requests) == 1
