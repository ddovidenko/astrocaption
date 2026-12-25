"""`make ai-prices` / `make ai-prices-check` (#385): the pricing page, parsed from a saved copy.

The fixture is the "Model pricing" and "Web search tool" sections of
https://platform.claude.com/docs/en/about-claude/pricing.md as fetched on 2026-12-22.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

import pytest

from app.ai.prices import PRICES_PATH, load_table
from scripts import build_ai_prices
from scripts.build_ai_prices import PricingPageError, main, parse

FIXTURE = Path(__file__).parent / "fixtures" / "ai" / "pricing.md"
OPUS_56 = "| Claude Opus 5.6 | $4 / MTok"


def test_the_fixture_parses_to_the_shipped_table() -> None:
    shipped = json.loads(PRICES_PATH.read_text())
    shipped.pop("as_of")
    assert parse(FIXTURE.read_text()) == shipped


def test_tiers_notes_and_retired_rows() -> None:
    table = parse(FIXTURE.read_text())["models"]
    assert isinstance(table, dict)
    assert table["claude-haiku-5-5"]["over_prompt_tokens"] == 100_000
    assert table["claude-haiku-5-5"]["over"]["output"] == 2.5
    assert table["claude-fable-5-2"]["cache_read"] == 0.2  # "$0.20 / MTok<sup>1</sup>"
    assert table["claude-mythos-5-2"]["name"] == "Claude Mythos 5.2"  # link and note dropped
    assert "claude-opus-4-1" not in table and "claude-sonnet-4" not in table  # retired


@pytest.mark.parametrize(
    ("damage", "names"),
    [
        (lambda s: s.replace("## Model pricing", "## Prices"), "Model pricing"),
        (lambda s: s.replace("Output tokens", "Output"), "Output tokens"),
        (lambda s: s.replace("$10 USD per 1,000 searches", "a fee per search"), "web search"),
        (
            lambda s: s.replace("| Claude Sonnet 5.6 | $2 / MTok", "| Claude Sonnet 5.6 | two"),
            "Claude Sonnet 5.6",
        ),
        (lambda s: "\n".join(x for x in s.splitlines() if "| Claude" not in x), "models"),
        # A price written another way is not read as its first digits (#392).
        (lambda s: s.replace(OPUS_56, "| Claude Opus 5.6 | $40,000 / MTok"), "Claude Opus 5.6"),
        (lambda s: s.replace(OPUS_56, "| Claude Opus 5.6 | from $4 / MTok"), "Claude Opus 5.6"),
        # A model listed twice: the second row would replace the first without a word. Here
        # Haiku's higher tier, its note reworded, would have become its base price.
        (
            lambda s: s.replace("(for prompts over 100,000 tokens)", "(long prompts)"),
            "Claude Haiku 5.5 twice",
        ),
        (
            lambda s: s.replace(
                "(for prompts up to 100,000 tokens)", "(for prompts over 200,000 tokens)"
            ),
            "higher tier for Claude Haiku 5.5 alone",
        ),
    ],
)
def test_a_page_that_changed_shape_is_an_error(damage: Callable[[str], str], names: str) -> None:
    page = damage(FIXTURE.read_text())
    assert page != FIXTURE.read_text()
    with pytest.raises(PricingPageError, match=names):
        parse(page)


def test_check_reports_a_changed_price_and_a_new_model_and_writes_nothing(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    page = FIXTURE.read_text()
    assert OPUS_56 in page
    new_row = (
        "| Claude Opus 5.7 | $4 / MTok | $5 / MTok | $8 / MTok | $0.20 / MTok | $20 / MTok |\n"
    )
    page = page.replace(OPUS_56, new_row + "| Claude Opus 5.6 | $5 / MTok", 1)
    monkeypatch.setattr(build_ai_prices, "fetch", lambda: page)
    before = PRICES_PATH.read_bytes()
    assert main(["--check"]) == 1
    out = capsys.readouterr().out
    assert "claude-opus-5-6: input is $4 in the file and $5 on the page" in out
    assert "claude-opus-5-7 is on the page and not in the file" in out
    assert PRICES_PATH.read_bytes() == before


def test_check_reports_a_model_that_left_the_page(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    page = "\n".join(x for x in FIXTURE.read_text().splitlines() if "| Claude Opus 5.6 |" not in x)
    monkeypatch.setattr(build_ai_prices, "fetch", lambda: page)
    assert main(["--check"]) == 1
    assert "claude-opus-5-6 is in the file and not on the page" in capsys.readouterr().out


def test_check_passes_on_the_same_page(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(build_ai_prices, "fetch", FIXTURE.read_text)
    assert main(["--check"]) == 0


def test_a_fetch_failure_fails_both_ways(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def boom() -> str:
        raise PricingPageError("the pricing page could not be fetched")

    out = tmp_path / "prices.json"
    monkeypatch.setattr(build_ai_prices, "PRICES_PATH", out)
    monkeypatch.setattr(build_ai_prices, "fetch", boom)
    assert main(["--check"]) == 1
    assert main([]) == 1
    assert not out.exists()
    assert "the pricing page could not be fetched" in capsys.readouterr().out


def test_a_rebuild_writes_the_table_with_todays_date(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    out = tmp_path / "prices.json"
    monkeypatch.setattr(build_ai_prices, "PRICES_PATH", out)
    monkeypatch.setattr(build_ai_prices, "fetch", FIXTURE.read_text)
    assert main([]) == 0
    assert load_table(out).as_of == datetime.now(UTC).date().isoformat()


def test_a_rebuild_with_nothing_new_leaves_the_file_alone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    out = tmp_path / "prices.json"
    out.write_bytes(PRICES_PATH.read_bytes())
    monkeypatch.setattr(build_ai_prices, "PRICES_PATH", out)
    monkeypatch.setattr(build_ai_prices, "fetch", FIXTURE.read_text)
    assert main([]) == 0
    assert out.read_bytes() == PRICES_PATH.read_bytes()  # as_of is not bumped for no change


def test_a_rebuild_never_drops_a_model_unless_told_to(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # A blank line in the middle of the page's table ends it early: the rows after it would
    # vanish from the shipped table, the default model among them.
    page = FIXTURE.read_text().replace("\n| Claude Sonnet 5.6 |", "\n\n| Claude Sonnet 5.6 |", 1)
    assert page != FIXTURE.read_text()
    out = tmp_path / "prices.json"
    out.write_bytes(PRICES_PATH.read_bytes())
    monkeypatch.setattr(build_ai_prices, "PRICES_PATH", out)
    monkeypatch.setattr(build_ai_prices, "fetch", lambda: page)
    assert main([]) == 1
    assert out.read_bytes() == PRICES_PATH.read_bytes()
    said = capsys.readouterr().out
    assert "claude-sonnet-5-6 is in the file and not on the page" in said
    assert "make ai-prices ALLOW_REMOVED=1" in said
    assert main(["--allow-removed"]) == 0
    assert "claude-sonnet-5-6" not in load_table(out).models


def test_a_rebuild_never_drops_a_higher_tier_unless_told_to(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # Losing the "(for prompts over 100,000 tokens)" row would price long prompts 5x too low.
    page = "\n".join(x for x in FIXTURE.read_text().splitlines() if "for prompts over" not in x)
    assert page != FIXTURE.read_text().rstrip("\n")
    out = tmp_path / "prices.json"
    out.write_bytes(PRICES_PATH.read_bytes())
    monkeypatch.setattr(build_ai_prices, "PRICES_PATH", out)
    monkeypatch.setattr(build_ai_prices, "fetch", lambda: page)
    assert main([]) == 1
    assert out.read_bytes() == PRICES_PATH.read_bytes()
    assert (
        "claude-haiku-5-5's higher tier is in the file and not on the page"
        in capsys.readouterr().out
    )
    assert main(["--allow-removed"]) == 0
    assert load_table(out).models["claude-haiku-5-5"].over is None


def test_a_higher_tier_given_twice_is_an_error() -> None:
    page = FIXTURE.read_text()
    row = next(line for line in page.splitlines() if "for prompts over 100,000 tokens" in line)
    with pytest.raises(PricingPageError, match="higher tier twice"):
        parse(page.replace(row, f"{row}\n{row}"))


@pytest.mark.parametrize("broken", ["[1, 2]", '{"models": {"claude-opus-5-6": 7}}', "{not json"])
def test_a_shipped_file_that_is_not_a_table_is_rebuilt_not_crashed_on(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str], broken: str
) -> None:
    path = tmp_path / "prices.json"
    path.write_text(broken)
    monkeypatch.setattr(build_ai_prices, "PRICES_PATH", path)
    monkeypatch.setattr(build_ai_prices, "fetch", lambda: FIXTURE.read_text())
    assert main(["--check"]) == 1
    assert "out of date" in capsys.readouterr().out
    assert main([]) == 0
    assert load_table(path).models


def test_the_script_does_not_read_the_shipped_file_to_start() -> None:
    # `app.ai.prices` loads prices.json at import: with that file missing or broken the
    # script that rebuilds it could not start (#392).
    source = Path(build_ai_prices.__file__).read_text()
    assert "from app.ai.price_table import" in source
    assert "from app.ai.prices import" not in source
