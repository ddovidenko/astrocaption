"""A Claude price table and the arithmetic over it (#385): how ``prices.json`` is read, with
nothing loaded at import. ``prices`` holds the table the app ships; the script that rebuilds
the file imports this module, so it can start when the shipped file is missing or broken.
All rates are US dollars per million tokens.
"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

PRICES_PATH = Path(__file__).parent / "prices.json"
_RATE_KEYS = ("input", "cache_write", "cache_read", "output")
#: The date suffix of a pinned model id.
_DATED = re.compile(r"-\d{8}$")


class PriceTableError(ValueError):
    """``prices.json`` is not a price table; the message is a plain sentence."""


@dataclass(frozen=True)
class Rates:
    input: float
    cache_write: float
    cache_read: float
    output: float


@dataclass(frozen=True)
class ModelPrice:
    name: str
    rates: Rates
    #: A request whose prompt is longer than this pays ``over`` instead (Claude Haiku 5.5).
    over_prompt_tokens: int | None = None
    over: Rates | None = None


@dataclass(frozen=True)
class Usage:
    """One API response's usage, as the response reports it."""

    input_tokens: int = 0
    cache_write_tokens: int = 0
    cache_read_tokens: int = 0
    output_tokens: int = 0
    searches: int = 0


@dataclass(frozen=True)
class PriceTable:
    as_of: str
    source: str
    web_search_usd_per_1000: float
    models: Mapping[str, ModelPrice]

    def price_of(self, model: str) -> tuple[ModelPrice, bool]:
        """The model's price and whether the table knows it. Only a dated id
        (``claude-haiku-4-5-20251001``) takes its base model's price. Anything else the table
        lacks, a newer minor of a known family included, is priced at the dearest rate of
        every kind, so a stale table can never let the budget be overspent."""
        base = _DATED.sub("", model)
        if base in self.models:
            return self.models[base], True
        every = [r for p in self.models.values() for r in (p.rates, p.over) if r is not None]
        if not every:  # a table built by hand; ``table_from`` refuses an empty one
            raise PriceTableError("the price table lists no models")
        dearest = Rates(*(max(getattr(r, key) for r in every) for key in _RATE_KEYS))
        return ModelPrice(name=model, rates=dearest), False

    def cost_usd(self, model: str, usage: Usage) -> float:
        price, _ = self.price_of(model)
        prompt = usage.input_tokens + usage.cache_write_tokens + usage.cache_read_tokens
        rates = price.rates
        if (
            price.over
            and price.over_prompt_tokens is not None
            and prompt > price.over_prompt_tokens
        ):
            rates = price.over
        tokens = (
            usage.input_tokens * rates.input
            + usage.cache_write_tokens * rates.cache_write
            + usage.cache_read_tokens * rates.cache_read
            + usage.output_tokens * rates.output
        )
        return tokens / 1e6 + usage.searches * self.web_search_usd_per_1000 / 1000


def _number(value: object, what: str) -> float:
    if isinstance(value, int | float) and not isinstance(value, bool):
        try:
            number = float(value)
        except OverflowError:  # an integer too large for a float, in a hand-edited file
            number = math.inf
        if math.isfinite(number) and number >= 0:
            return number
    raise PriceTableError(f"the price table's {what} is not a price")


def _rates(raw: object, what: str) -> Rates:
    if not isinstance(raw, dict):
        raise PriceTableError(f"the price table's {what} is not an object")
    return Rates(*(_number(raw.get(key), f"{what} {key}") for key in _RATE_KEYS))


def table_from(data: object) -> PriceTable:
    """A parsed ``prices.json`` as a table; ``PriceTableError`` with a plain sentence when it is
    not one."""
    if not isinstance(data, dict):
        raise PriceTableError("the price table is not an object")
    as_of, source, raw_models = data.get("as_of"), data.get("source"), data.get("models")
    if not isinstance(as_of, str) or not isinstance(source, str):
        raise PriceTableError("the price table lacks its date or its source")
    if not isinstance(raw_models, dict) or not raw_models:
        raise PriceTableError("the price table lists no models")
    models: dict[str, ModelPrice] = {}
    for model_id, raw in raw_models.items():
        if not isinstance(raw, dict) or not isinstance(raw.get("name"), str):
            raise PriceTableError(f"the price table's entry for {model_id} has no name")
        threshold, over = raw.get("over_prompt_tokens"), raw.get("over")
        if (threshold is None) != (over is None):
            raise PriceTableError(f"the price table's entry for {model_id} has half a higher tier")
        if threshold is not None and (
            isinstance(threshold, bool) or not isinstance(threshold, int)
        ):
            raise PriceTableError(
                f"the price table's entry for {model_id} has a bad tier threshold"
            )
        models[model_id] = ModelPrice(
            name=raw["name"],
            rates=_rates(raw, model_id),
            over_prompt_tokens=threshold,
            over=None if over is None else _rates(over, f"{model_id} higher tier"),
        )
    search = _number(data.get("web_search_usd_per_1000"), "web search price")
    return PriceTable(as_of=as_of, source=source, web_search_usd_per_1000=search, models=models)


def load_table(path: Path = PRICES_PATH) -> PriceTable:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise PriceTableError("the price table is not valid JSON") from exc
    return table_from(data)
