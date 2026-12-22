"""The worker that writes AI overviews (#385): one run and how it ends, then the queue."""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from app.ai import overview_worker
from app.ai.budget import month_usage
from app.ai.facts import LabelFact, facts_json, labels_key
from app.ai.overview_worker import OverviewWorker
from app.ai.prices import Usage
from app.ai.writer import FAILURE_SENTENCES, OverviewFailure
from app.config import Settings
from app.db import Database
from app.models import OverviewRow
from tests.ai_helpers import FACTS, MARKDOWN, FakeWriter, written
from tests.conftest import ai_settings, make_overview_worker, publish_exported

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
        await writer.entered.wait()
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
    await writer.entered.wait()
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
