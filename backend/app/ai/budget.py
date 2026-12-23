"""The AI overview's monthly budget (#385): what was spent, and whether a run may start.

The month is the calendar month in UTC. Spend is the sum of what each response really cost
(``ai_usage``), failed runs and regenerations included, so the cap can be passed by at most the
one overview that was running when it was reached.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime

from ..config import Settings
from ..db import Database
from .prices import TABLE, Usage


def _stamp(moment: datetime) -> str:
    """A moment as ``ai_usage.at`` holds it: UTC to the second, like ``utcnow_iso``."""
    return moment.astimezone(UTC).replace(microsecond=0).isoformat()


def month_bounds(now: datetime) -> tuple[str, str]:
    """The first instant of ``now``'s UTC month and of the next one."""
    start = now.astimezone(UTC).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    following = start.replace(year=start.year + start.month // 12, month=start.month % 12 + 1)
    return _stamp(start), _stamp(following)


@dataclass(frozen=True)
class MonthUsage:
    spend_usd: float
    overviews: int

    @property
    def average_usd(self) -> float | None:
        """The month's spend over the overviews it bought; none bought, no average."""
        return self.spend_usd / self.overviews if self.overviews else None


def month_usage(db: Database, now: datetime) -> MonthUsage:
    return MonthUsage(*db.ai_usage_between(*month_bounds(now)))


def under_budget(settings: Settings, db: Database, now: datetime) -> bool:
    """Whether a new overview may start: only while the month's spend is under the budget. A
    budget of 0 is never under."""
    return month_usage(db, now).spend_usd < settings.ai_overview_monthly_budget_usd


#: What a cut-off response is charged when nothing exact is on the books yet to go by.
ESTIMATE_FALLBACK_USD = 1.0
#: What one overview cost in the trial of 2026-12-22 with Claude Sonnet 5.6, by whether web
#: search was on. Other models are scaled by their output rate.
TRIAL_MODEL = "claude-sonnet-5-6"
TRIAL_SONNET_USD = {True: 0.28, False: 0.03}


def record(
    db: Database,
    *,
    image_id: str | None,
    model: str,
    usage: Usage,
    completed: bool,
    now: datetime,
    exact: bool = True,
    at_least: float = 0.0,
) -> float:
    """Price one response's usage, put it on the books, and return what it cost.

    ``exact=False`` is a response that was cut off: its usage is only a floor, because the
    API sends the output tokens, the searches and what the search results weighed with its
    last event. It is charged the greater of that floor's price and the dearest response
    that did report in full, and the row is marked as an estimate (which never feeds the
    next one). ``at_least`` is what the caller knows such a response to cost: without it one
    cheap response on the books (a pause, a refusal) would pass for the dearest."""
    cost = TABLE.cost_usd(model, usage)
    if not exact:
        cost = max(cost, at_least, db.dearest_ai_usage() or ESTIMATE_FALLBACK_USD)
    db.add_ai_usage(
        at=_stamp(now),
        image_id=image_id,
        model=model,
        usage=usage,
        cost_usd=cost,
        estimated=not exact,
        completed=completed,
    )
    return cost


def trial_cost_usd(model: str, web_search: bool) -> float:
    """What the trial found one overview to cost, scaled to this model's output rate."""
    chosen, _ = TABLE.price_of(model)
    trial, _ = TABLE.price_of(TRIAL_MODEL)
    return TRIAL_SONNET_USD[web_search] * chosen.rates.output / trial.rates.output


def likely_cost_usd(settings: Settings, db: Database, now: datetime) -> float:
    """What one more overview will probably cost: this month's average, or with nothing
    bought yet the trial's figure for these settings."""
    average = month_usage(db, now).average_usd
    if average is not None:
        return average
    return trial_cost_usd(settings.ai_overview_model, settings.ai_overview_web_search)
