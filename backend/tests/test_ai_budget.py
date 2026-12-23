"""What Claude cost this month (#385): the usage rows and the sums the budget is held to."""

from __future__ import annotations

import dataclasses
from collections.abc import Callable
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path

import pytest

from app.ai.budget import (
    ESTIMATE_FALLBACK_USD,
    MonthUsage,
    likely_cost_usd,
    month_bounds,
    month_usage,
    record,
    under_budget,
)
from app.ai.prices import Usage
from app.config import Settings, load_settings
from app.db import Database
from app.models import ImageRecord, SolveStatus
from tests.conftest import env_for

DEC = datetime(2026, 12, 15, 12, 0, tzinfo=UTC)
JAN = datetime(2027, 1, 3, tzinfo=UTC)
SONNET = "claude-sonnet-5-6"


@pytest.fixture
def db(tmp_path: Path) -> Database:
    database = Database(tmp_path / "x.sqlite")
    database.init()
    return database


@pytest.fixture
def settings_with(tmp_path: Path) -> Callable[..., Settings]:
    return lambda **over: dataclasses.replace(load_settings(env_for(tmp_path)), **over)


def test_month_bounds_are_utc_whatever_the_zone() -> None:
    late = datetime(2026, 12, 31, 20, 0, tzinfo=timezone(timedelta(hours=-6)))  # 02:00 UTC, 1 Jan
    assert month_bounds(late) == ("2027-01-01T00:00:00+00:00", "2027-02-01T00:00:00+00:00")
    assert month_bounds(DEC) == ("2026-12-01T00:00:00+00:00", "2027-01-01T00:00:00+00:00")


def test_the_month_boundary_splits_spend(db: Database) -> None:
    for at, cost in (("2026-12-31T23:59:59+00:00", 1.0), ("2027-01-01T00:00:00+00:00", 2.0)):
        db.add_ai_usage(
            at=at, image_id="i", model="m", usage=Usage(), cost_usd=cost, completed=True
        )
    assert month_usage(db, DEC) == MonthUsage(1.0, 1)
    assert month_usage(db, JAN) == MonthUsage(2.0, 1)


def test_record_stamps_the_row_in_utc(db: Database) -> None:
    late = datetime(2026, 12, 31, 20, 0, 0, 999, tzinfo=timezone(timedelta(hours=-6)))
    record(db, image_id=None, model="m", usage=Usage(output_tokens=1000), completed=True, now=late)
    assert month_usage(db, DEC).overviews == 0
    assert month_usage(db, JAN).overviews == 1


def test_record_prices_and_stores_and_failed_runs_count(db: Database) -> None:
    usage = Usage(input_tokens=137_619, output_tokens=3_464, searches=4)
    cost = record(db, image_id="i", model="claude-sonnet-5-6", usage=usage, completed=True, now=DEC)
    assert cost == pytest.approx(0.3499, abs=1e-4)
    record(
        db,
        image_id="i",
        model="claude-sonnet-5-6",
        usage=Usage(input_tokens=1_000_000),
        completed=False,
        now=DEC,
    )
    got = month_usage(db, DEC)
    assert got.overviews == 1 and got.spend_usd == pytest.approx(2.3499, abs=1e-4)
    # The month's spend over the overviews it bought: a failed run's cost is part of the price.
    assert got.average_usd == pytest.approx(2.3499, abs=1e-4)


def test_the_row_keeps_what_was_used(db: Database) -> None:
    usage = Usage(
        input_tokens=1, cache_write_tokens=2, cache_read_tokens=3, output_tokens=4, searches=5
    )
    db.add_ai_usage(
        at="2026-12-15T12:00:00+00:00",
        image_id="i",
        model="claude-sonnet-5-6",
        usage=usage,
        cost_usd=0.25,
        estimated=True,
        completed=False,
    )
    with db.connect() as conn:
        row = dict(conn.execute("SELECT * FROM ai_usage").fetchone())
    row.pop("id")
    assert row == {
        "at": "2026-12-15T12:00:00+00:00",
        "image_id": "i",
        "model": "claude-sonnet-5-6",
        "input_tokens": 1,
        "cache_write_tokens": 2,
        "cache_read_tokens": 3,
        "output_tokens": 4,
        "searches": 5,
        "cost_usd": 0.25,
        "estimated": 1,
        "completed": 0,
    }


def test_no_overviews_means_no_average(db: Database) -> None:
    assert month_usage(db, DEC) == MonthUsage(0.0, 0)
    assert month_usage(db, DEC).average_usd is None


@pytest.mark.parametrize(
    ("budget", "spent", "under"),
    [(5.0, 0.0, True), (5.0, 4.99, True), (5.0, 5.0, False), (5.0, 7.0, False), (0.0, 0.0, False)],
)
def test_under_budget(
    db: Database, settings_with: Callable[..., Settings], budget: float, spent: float, under: bool
) -> None:
    if spent:
        db.add_ai_usage(
            at="2026-12-15T12:00:00+00:00", image_id=None, model="m", usage=Usage(), cost_usd=spent
        )
    settings = settings_with(ai_overview_monthly_budget_usd=budget)
    assert under_budget(settings, db, DEC) is under


def test_last_months_spend_does_not_count(
    db: Database, settings_with: Callable[..., Settings]
) -> None:
    db.add_ai_usage(
        at="2026-12-15T12:00:00+00:00", image_id=None, model="m", usage=Usage(), cost_usd=99.0
    )
    assert under_budget(settings_with(ai_overview_monthly_budget_usd=5.0), db, JAN) is True


def test_usage_outlives_its_image(db: Database) -> None:
    db.insert_image(
        ImageRecord(
            id="img",
            created_at="2026-12-01T00:00:00+00:00",
            updated_at="2026-12-01T00:00:00+00:00",
            title="img",
            original_name="x.jpg",
            original_path="uploads/img/original.jpg",
            preview_path="uploads/img/preview.jpg",
            thumb_path="uploads/img/thumb.jpg",
            width=100,
            height=80,
            solve_status=SolveStatus.SOLVED,
        )
    )
    db.add_ai_usage(
        at="2026-12-15T12:00:00+00:00", image_id="img", model="m", usage=Usage(), cost_usd=0.5
    )
    assert db.delete_image("img")
    assert month_usage(db, DEC).spend_usd == 0.5


# -- a response that was cut off (#385, part 3) ------------------------------------------


def _rows(db: Database) -> list[dict[str, object]]:
    with db.connect() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM ai_usage ORDER BY id")]


def _cut_off(db: Database, usage: Usage | None = None) -> float:
    return record(
        db,
        image_id="b",
        model=SONNET,
        usage=usage or Usage(),
        completed=False,
        now=DEC,
        exact=False,
    )


def test_a_cut_off_response_is_charged_the_dearest_exact_one(db: Database) -> None:
    whole = Usage(input_tokens=100_000, output_tokens=2_000)
    record(db, image_id="a", model=SONNET, usage=whole, completed=True, now=DEC)  # $0.22
    record(db, image_id="a", model=SONNET, usage=Usage(input_tokens=1_000), completed=True, now=DEC)
    assert _cut_off(db, Usage(input_tokens=2_000)) == pytest.approx(0.22)
    last = _rows(db)[-1]
    assert (last["estimated"], last["completed"], last["input_tokens"]) == (1, 0, 2_000)
    assert _rows(db)[0]["estimated"] == 0


def test_with_nothing_on_the_books_a_cut_off_response_costs_a_dollar(db: Database) -> None:
    assert _cut_off(db) == ESTIMATE_FALLBACK_USD == 1.0


def test_an_estimate_never_feeds_the_next_estimate(db: Database) -> None:
    _cut_off(db, Usage(input_tokens=1_000_000))  # its floor alone is $2
    assert _cut_off(db) == 1.0


def test_a_floor_dearer_than_the_estimate_is_charged_as_it_is(db: Database) -> None:
    record(db, image_id="a", model=SONNET, usage=Usage(input_tokens=5_000), completed=True, now=DEC)
    assert _cut_off(db, Usage(input_tokens=1_000_000)) == pytest.approx(2.0)


def test_the_likely_cost_is_the_months_average_or_the_trials_figure(
    db: Database, settings: Settings
) -> None:
    assert likely_cost_usd(settings, db, DEC) == pytest.approx(0.28)  # search on, Sonnet 5.6
    plain = dataclasses.replace(settings, ai_overview_web_search=False)
    assert likely_cost_usd(plain, db, DEC) == pytest.approx(0.03)
    opus = dataclasses.replace(settings, ai_overview_model="claude-opus-5-6")
    assert likely_cost_usd(opus, db, DEC) == pytest.approx(0.56)  # twice Sonnet's rates
    record(
        db, image_id="a", model=SONNET, usage=Usage(output_tokens=40_000), completed=True, now=DEC
    )
    assert likely_cost_usd(settings, db, DEC) == pytest.approx(0.40)
