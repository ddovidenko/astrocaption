"""The stored AI overviews and their jobs (#385, schema 12)."""

from __future__ import annotations

from typing import Any

import pytest

from app.config import Settings
from app.db import SCHEMA_VERSION, Database
from tests.conftest import publish_exported

T0, T1, T2, T3 = (f"2026-12-22T10:0{n}:00+00:00" for n in range(4))
TEXT: dict[str, Any] = {
    "labels_key": "k1",
    "markdown": "old",
    "blocks_json": "[]",
    "sources_json": "[]",
    "model": "claude-sonnet-5-6",
    "web_search": True,
    "written_at": T1,
}


@pytest.fixture
def db(settings: Settings) -> Database:
    database = Database(settings.db_path)
    settings.ensure_dirs()
    database.init()
    for n in range(1, 6):
        publish_exported(settings, database, f"img-{n}", stamp=f"2026-12-0{n}T10:00:00Z")
    return database


def written(db: Database, image_id: str = "img-1", **text: Any) -> None:
    assert db.queue_overview(image_id, T0)
    assert db.start_overview(image_id, "k1")
    assert db.finish_overview(image_id, **{**TEXT, **text})


def test_a_database_at_schema_11_gains_the_table_and_the_column(
    settings: Settings, db: Database
) -> None:
    with db.connect() as conn:
        conn.execute("DROP TABLE ai_overviews")
        conn.execute("ALTER TABLE images DROP COLUMN exported_labels_json")
        conn.execute("PRAGMA user_version = 11")
    db.init()
    with db.connect() as conn:
        version = conn.execute("PRAGMA user_version").fetchone()[0]
    assert version == SCHEMA_VERSION == 12
    assert db.get_overview("img-1") is None
    assert db.queue_overview("img-1", T0)
    rec = db.get_image("img-1")
    assert rec is not None and rec.exported_labels_json is None
    db.init()  # idempotent


def test_queueing_twice_is_one_job(db: Database) -> None:
    assert db.queue_overview("img-1", T0) is True
    assert db.queue_overview("img-1", T1) is False
    assert db.start_overview("img-1", "k1")
    assert db.queue_overview("img-1", T1) is False  # being written
    row = db.get_overview("img-1")
    assert row is not None
    assert (row.state, row.queued_at, row.attempts, row.job_key) == ("writing", T0, 1, "k1")


def test_queueing_an_unknown_image_changes_nothing(db: Database) -> None:
    assert db.queue_overview("nope", T0) is False
    assert db.get_overview("nope") is None


def test_the_queue_is_oldest_first_and_passes_over_unpublished_and_waiting_rows(
    db: Database,
) -> None:
    db.queue_overview("img-1", T0)
    db.update_image("img-1", {"published": False})
    db.queue_overview("img-2", T1)
    assert db.start_overview("img-2", "k")
    assert db.retry_overview("img-2", T3)
    db.queue_overview("img-3", T2)
    assert db.next_overview(T2) == "img-3"
    assert db.next_overview_time(T2) == T3
    assert db.start_overview("img-3", "k")
    assert db.next_overview(T2) is None
    assert db.next_overview(T3) == "img-2"
    assert db.next_overview_time(T3) is None


def test_a_new_job_keeps_the_text_until_the_next_one_lands(db: Database) -> None:
    written(db)
    assert db.queue_overview("img-1", T2)
    assert db.start_overview("img-1", "k2")
    assert db.fail_overview("img-1", "refused")
    row = db.get_overview("img-1")
    assert row is not None
    assert (row.state, row.failure, row.markdown, row.has_text) == (
        "failed",
        "refused",
        "old",
        True,
    )
    assert (row.labels_key, row.job_key) == ("k1", "k2")


def test_finish_only_lands_on_a_row_being_written(db: Database) -> None:
    assert db.finish_overview("img-1", **TEXT) is False  # no row at all
    db.queue_overview("img-1", T0)
    assert db.finish_overview("img-1", **TEXT) is False  # queued, not being written
    row = db.get_overview("img-1")
    assert row is not None and not row.has_text


def test_finishing_clears_the_job(db: Database) -> None:
    written(db)
    row = db.get_overview("img-1")
    assert row is not None
    assert (row.state, row.attempts, row.failure, row.web_search) == ("ready", 0, None, True)
    assert row.written_at == T1 and row.model == "claude-sonnet-5-6"


def test_release_gives_the_attempt_back_and_retry_keeps_it(db: Database) -> None:
    db.queue_overview("img-1", T0)
    db.start_overview("img-1", "k")
    assert db.release_overview("img-1")
    row = db.get_overview("img-1")
    assert row is not None and (row.state, row.attempts) == ("queued", 0)
    assert db.release_overview("img-1") is False  # not being written
    db.start_overview("img-1", "k")
    assert db.retry_overview("img-1", T3)
    row = db.get_overview("img-1")
    assert row is not None
    assert (row.state, row.attempts, row.not_before) == ("queued", 1, T3)


def test_queueing_again_resets_the_job(db: Database) -> None:
    db.queue_overview("img-1", T0)
    db.start_overview("img-1", "k")
    db.fail_overview("img-1", "refused")
    assert db.queue_overview("img-1", T2)
    row = db.get_overview("img-1")
    assert row is not None
    assert (row.state, row.attempts, row.failure, row.not_before, row.queued_at) == (
        "queued",
        0,
        None,
        None,
        T2,
    )


def test_dropping_a_job_keeps_a_text_and_removes_an_empty_row(db: Database) -> None:
    written(db)
    db.queue_overview("img-1", T2)
    db.drop_overview_job("img-1")
    row = db.get_overview("img-1")
    assert row is not None and (row.state, row.markdown) == ("ready", "old")
    db.queue_overview("img-2", T2)
    db.drop_overview_job("img-2")
    assert db.get_overview("img-2") is None


def test_deleting_the_image_deletes_its_overview(db: Database) -> None:
    written(db)
    db.delete_image("img-1")
    assert db.get_overview("img-1") is None


def test_missing_lists_published_exported_photos_without_a_text_or_a_job(db: Database) -> None:
    written(db, "img-2")
    db.queue_overview("img-3", T0)
    db.queue_overview("img-4", T0)
    db.start_overview("img-4", "k")
    db.fail_overview("img-4", "refused")
    db.update_image("img-5", {"published": False})
    assert [r.id for r in db.images_missing_overview()] == ["img-1", "img-4"]


def test_a_failed_replacement_of_a_text_is_not_missing(db: Database) -> None:
    written(db)
    db.queue_overview("img-1", T2)
    db.start_overview("img-1", "k2")
    db.fail_overview("img-1", "refused")
    assert "img-1" not in [r.id for r in db.images_missing_overview()]


def test_overviews_of_leaves_the_text_bodies_out(db: Database) -> None:
    written(db)
    rows = db.overviews_of(["img-1", "img-2"])
    assert set(rows) == {"img-1"}
    assert rows["img-1"].markdown is None and rows["img-1"].blocks_json is None
    assert rows["img-1"].has_text
    assert db.overviews_of([]) == {}


def test_rows_being_written_are_listed(db: Database) -> None:
    db.queue_overview("img-1", T0)
    db.queue_overview("img-2", T0)
    db.start_overview("img-2", "k")
    assert [r.image_id for r in db.writing_overviews()] == ["img-2"]
