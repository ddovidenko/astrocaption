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


def record(
    db: Database, *, image_id: str | None, model: str, usage: Usage, completed: bool, now: datetime
) -> float:
    """Price one response's usage, put it on the books, and return what it cost."""
    cost = TABLE.cost_usd(model, usage)
    db.add_ai_usage(
        at=_stamp(now),
        image_id=image_id,
        model=model,
        usage=usage,
        cost_usd=cost,
        completed=completed,
    )
    return cost
