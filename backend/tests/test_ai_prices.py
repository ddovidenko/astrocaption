"""The shipped Claude price table and the arithmetic over it (#385)."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.ai.price_table import PriceTable, PriceTableError, table_from
from app.ai.prices import TABLE, Usage, load_table


def test_the_shipped_table_loads_and_knows_the_default_model() -> None:
    assert TABLE.as_of == "2026-12-22"
    assert TABLE.web_search_usd_per_1000 == 10.0
    price, known = TABLE.price_of("claude-sonnet-5-6")
    assert known and (price.rates.input, price.rates.output) == (2.0, 10.0)


def test_cost_is_tokens_plus_searches() -> None:
    # The trial's restricted-search Pleiades run: 137,619 in, 3,464 out, 4 searches.
    usage = Usage(input_tokens=137_619, output_tokens=3_464, searches=4)
    assert TABLE.cost_usd("claude-sonnet-5-6", usage) == pytest.approx(0.3499, abs=1e-4)


def test_cache_tokens_are_priced_at_their_own_rates() -> None:
    usage = Usage(cache_write_tokens=1_000_000, cache_read_tokens=1_000_000)
    assert TABLE.cost_usd("claude-sonnet-5-6", usage) == pytest.approx(2.5 + 0.1)


def test_haiku_pays_the_higher_tier_above_100k_prompt_tokens() -> None:
    under = Usage(input_tokens=100_000, output_tokens=1_000_000)
    over = Usage(input_tokens=60_000, cache_read_tokens=40_001, output_tokens=1_000_000)
    assert TABLE.cost_usd("claude-haiku-5-5", under) == pytest.approx(0.01 + 0.5)
    assert TABLE.cost_usd("claude-haiku-5-5", over) == pytest.approx(
        0.03 + 40_001 * 0.05 / 1e6 + 2.5
    )


def test_a_dated_id_takes_its_base_models_price() -> None:
    price, known = TABLE.price_of("claude-haiku-4-5-20251001")
    assert known and price.name == "Claude Haiku 4.5"


@pytest.mark.parametrize(
    "model", ["claude-sonnet-5-7", "claude-fable-5-3", "claude-opus-5-latest", "claude-opus-4-9"]
)
def test_only_a_date_suffix_makes_a_known_model(model: str) -> None:
    # A newer minor (claude-sonnet-5-7) must not pass for its family's older base model: it
    # may cost more, and the budget's promise is that a stale table never under-prices.
    price, known = TABLE.price_of(model)
    assert not known
    assert price.rates.output == max(p.rates.output for p in TABLE.models.values())


def test_the_unknown_price_is_the_dearest_of_every_rate() -> None:
    price, _ = TABLE.price_of("claude-next-9")
    for rate in ("input", "cache_write", "cache_read", "output"):
        dearest = max(getattr(p.over or p.rates, rate) for p in TABLE.models.values())
        assert getattr(price.rates, rate) == max(
            dearest, max(getattr(p.rates, rate) for p in TABLE.models.values())
        )


def test_an_unknown_model_is_priced_at_the_dearest() -> None:
    price, known = TABLE.price_of("claude-next-9")
    assert not known
    assert price.rates.output == max(p.rates.output for p in TABLE.models.values())


@pytest.mark.parametrize(
    "text",
    [
        "{",
        "[]",
        (
            '{"as_of":"2026-12-22","source":"s","web_search_usd_per_1000":10,'
            '"models":{"m":{"name":"M","input":Infinity,"cache_write":1,"cache_read":1,"output":1}}}'
        ),
        "{}",
        '{"as_of": "x", "source": "s", "web_search_usd_per_1000": 10, "models": {}}',
        (
            '{"as_of":"2026-12-22","source":"s","web_search_usd_per_1000":10,'
            '"models":{"m":{"name":"M","input":"two","cache_write":1,"cache_read":1,"output":1}}}'
        ),
        (
            '{"as_of":"2026-12-22","source":"s","web_search_usd_per_1000":10,'
            '"models":{"m":{"name":"M","input":-1,"cache_write":1,"cache_read":1,"output":1}}}'
        ),
        (
            '{"as_of":"2026-12-22","source":"s","web_search_usd_per_1000":10,'
            '"models":{"m":{"name":"M","input":1,"cache_write":1,"cache_read":1,"output":1,'
            '"over_prompt_tokens":5}}}'
        ),
    ],
)
def test_a_malformed_table_is_refused(tmp_path: Path, text: str) -> None:
    bad = tmp_path / "prices.json"
    bad.write_text(text)
    with pytest.raises(ValueError):
        load_table(bad)


def test_a_number_too_large_for_a_float_is_not_a_price() -> None:
    data = {
        "as_of": "2026-12-22",
        "source": "x",
        "web_search_usd_per_1000": 10,
        "models": {
            "m": {"name": "M", "input": 10**400, "cache_write": 1, "cache_read": 1, "output": 1}
        },
    }
    with pytest.raises(PriceTableError, match="m input is not a price"):
        table_from(data)


def test_an_empty_table_built_by_hand_says_so() -> None:
    empty = PriceTable(as_of="", source="", web_search_usd_per_1000=0.0, models={})
    with pytest.raises(PriceTableError, match="lists no models"):
        empty.price_of("claude-sonnet-5-6")
