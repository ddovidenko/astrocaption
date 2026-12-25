"""Rebuild, or check, the Claude price table the app ships (#385).

The app budgets AI overviews from ``app/ai/prices.json``. The Models API carries no prices, so
the table is read off Anthropic's published pricing page, which is also served as Markdown.

    python -m scripts.build_ai_prices            rewrite prices.json when the page differs
    python -m scripts.build_ai_prices --check    write nothing; exit 1 when the page differs
    python -m scripts.build_ai_prices --allow-removed   a rebuild may drop what the page lost
                                                        (`make ai-prices ALLOW_REMOVED=1`)

Run from backend/ (or ``make ai-prices`` / ``make ai-prices-check``; network). The weekly audit
workflow runs the check as a step of its own: a red step means run ``make ai-prices``, open a
PR and release, so installed copies learn the new prices.

A page that cannot be fetched, or that no longer has the shape this reads, is a failure and
never a rewrite: a check that passes when it could not look is no check, and an empty table
would price everything at nothing.
"""

from __future__ import annotations

import argparse
import http.client
import json
import re
import sys
import time
import urllib.request
from datetime import UTC, datetime

# Not `app.ai.prices`: that reads the shipped file at import, and this must be able to start
# (and rebuild the file) when it is missing or broken (#392).
from app.ai.price_table import PRICES_PATH, PriceTableError, table_from

URL = "https://platform.claude.com/docs/en/about-claude/pricing.md"
SOURCE = "https://platform.claude.com/docs/en/about-claude/pricing"
TIMEOUT = 20
ATTEMPTS = 3
PAUSE = 5.0
#: Fewer models than this means the table was not found whole, whatever did parse.
MIN_MODELS = 5

_COLUMNS = {
    "input": "Base input tokens",
    "cache_write": "5m cache writes",
    "cache_read": "Cache hits and refreshes",
    "output": "Output tokens",
}
#: The whole cell, once its footnote marks are off: "$0.20 / MTok". Anchored, so a price
#: written another way ("$40,000 / MTok") is an error and not its first digits.
_PRICE = re.compile(r"\$(\d+(?:\.\d+)?) */ *MTok")
_NOTE = re.compile(r"<sup>.*?</sup>")
_LINK = re.compile(r"\[([^\]]*)\]\([^)]*\)")
_TIER = re.compile(r"\(for prompts (up to|over) ([\d,]+) tokens\)")
_SEARCH = re.compile(r"\$(\d+(?:\.\d+)?) USD per 1,000 searches")


_GONE = " is in the file and not on the page"


class PricingPageError(Exception):
    """The pricing page could not be fetched or read; the message is a plain sentence."""


def _cells(line: str) -> list[str]:
    return [cell.strip() for cell in line.strip().strip("|").split("|")]


def _price(cell: str, model: str, column: str) -> float:
    found = _PRICE.fullmatch(_NOTE.sub("", cell).strip())
    if found is None:
        raise PricingPageError(f"the pricing page gives no {column} price for {model}")
    return float(found.group(1))


def parse(markdown: str) -> dict[str, object]:
    """The page as a ``prices.json`` object, without ``as_of``."""
    lines = markdown.splitlines()
    try:
        start = next(i for i, line in enumerate(lines) if line.strip() == "## Model pricing")
    except StopIteration:
        raise PricingPageError('the pricing page has no "Model pricing" section') from None
    header = next(
        (i for i in range(start, len(lines)) if lines[i].startswith("|") and "Model" in lines[i]),
        None,
    )
    if header is None:
        raise PricingPageError('the pricing page has no table under "Model pricing"')
    heads = _cells(lines[header])
    missing = [title for title in ("Model", *_COLUMNS.values()) if title not in heads]
    if missing:
        raise PricingPageError(f'the pricing table has no "{missing[0]}" column')
    at = {key: heads.index(title) for key, title in _COLUMNS.items()}
    name_at = heads.index("Model")

    models: dict[str, dict[str, object]] = {}
    for line in lines[header + 2 :]:
        if not line.startswith("|"):
            break
        cells = _cells(line)
        if len(cells) != len(heads):
            raise PricingPageError("a row of the pricing table has the wrong number of cells")
        label = _LINK.sub(r"\1", cells[name_at])
        if "retired" in label:
            continue
        tier = _TIER.search(label)
        name = re.sub(r"\s*\(.*\)\s*$", "", label).strip()
        rates: dict[str, object] = {key: _price(cells[i], name, key) for key, i in at.items()}
        model_id = name.lower().replace(" ", "-").replace(".", "-")
        if tier and tier.group(1) == "over":
            if model_id not in models:
                raise PricingPageError(f"the pricing page has a higher tier for {name} alone")
            if "over" in models[model_id]:
                raise PricingPageError(f"the pricing page lists {name}'s higher tier twice")
            models[model_id]["over_prompt_tokens"] = int(tier.group(2).replace(",", ""))
            models[model_id]["over"] = rates
        else:
            # A second row must not quietly replace the first (a reworded tier note would
            # put a higher tier's rates in the base row's place).
            if model_id in models:
                raise PricingPageError(f"the pricing page lists {name} twice")
            models[model_id] = {"name": name, **rates}
    if len(models) < MIN_MODELS:
        raise PricingPageError(f"the pricing table lists only {len(models)} models")

    search = _SEARCH.search(markdown)
    if search is None:
        raise PricingPageError("the pricing page gives no web search price")
    table: dict[str, object] = {
        "source": SOURCE,
        "web_search_usd_per_1000": float(search.group(1)),
        "models": models,
    }
    try:
        table_from({"as_of": "", **table})
    except PriceTableError as exc:
        raise PricingPageError(f"the pricing page did not make a table: {exc}") from exc
    return table


def fetch() -> str:
    """The pricing page as Markdown. The check runs once a week, so one dropped connection
    should not cost a week's answer."""
    for attempt in range(ATTEMPTS):
        try:
            request = urllib.request.Request(URL, headers={"User-Agent": "ai-prices-check"})
            with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
                body: bytes = response.read()
            return body.decode("utf-8")
        except (OSError, http.client.HTTPException, UnicodeDecodeError) as exc:
            reason = type(exc).__name__
            if attempt + 1 < ATTEMPTS:
                time.sleep(PAUSE)
    raise PricingPageError(f"the pricing page could not be fetched ({reason})")


def _usd(value: object) -> str:
    return f"${value:g}" if isinstance(value, int | float) else str(value)


def _flat(entry: dict[str, object]) -> dict[str, object]:
    """One model's entry with its higher tier spelled out as ``over input`` and so on."""
    flat = {key: value for key, value in entry.items() if key != "over"}
    over = entry.get("over")
    if isinstance(over, dict):
        flat.update({f"higher-tier {key}": value for key, value in over.items()})
    return flat


def differences(shipped: dict[str, object], live: dict[str, object]) -> list[str]:
    """What differs between the file and the page, one plain sentence each; ``as_of`` aside."""
    found: list[str] = []
    if shipped.get("web_search_usd_per_1000") != live.get("web_search_usd_per_1000"):
        was, now = shipped.get("web_search_usd_per_1000"), live.get("web_search_usd_per_1000")
        found.append(f"web search is {_usd(was)} per 1,000 in the file and {_usd(now)} on the page")
    old, new = shipped.get("models"), live.get("models")
    old = old if isinstance(old, dict) else {}
    new = new if isinstance(new, dict) else {}
    for model_id in new:
        if model_id not in old:
            found.append(f"{model_id} is on the page and not in the file")
            continue
        was_raw, now_raw = old[model_id], new[model_id]
        was_raw = was_raw if isinstance(was_raw, dict) else {}
        if "over" in was_raw and "over" not in now_raw:
            # Said as a removal, so a rebuild refuses it like a model that went missing.
            found.append(f"{model_id}'s higher tier{_GONE}")
            was_raw = {k: v for k, v in was_raw.items() if k not in ("over", "over_prompt_tokens")}
        was_entry, now_entry = _flat(was_raw), _flat(now_raw)
        for key in sorted(was_entry.keys() | now_entry.keys()):
            if was_entry.get(key) != now_entry.get(key):
                was, now = _usd(was_entry.get(key)), _usd(now_entry.get(key))
                found.append(f"{model_id}: {key} is {was} in the file and {now} on the page")
    found.extend(f"{model_id}{_GONE}" for model_id in old if model_id not in new)
    return found


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--check", action="store_true", help="write nothing; exit 1 on a difference"
    )
    parser.add_argument(
        "--allow-removed",
        action="store_true",
        help="let a rebuild drop models that are in the file and not on the page",
    )
    args = parser.parse_args(argv)
    try:
        live = parse(fetch())
    except PricingPageError as exc:
        print(f"ai-prices: {exc}")
        return 1
    try:
        shipped = json.loads(PRICES_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        shipped = {}
    if not isinstance(shipped, dict):  # a file that is some other JSON: all of it differs
        shipped = {}
    changed = differences(shipped, live)
    for line in changed:
        print(f"ai-prices: {line}")
    if not changed:
        print("ai-prices: the shipped table matches the page")
        return 0
    if args.check:
        print("ai-prices: the shipped table is out of date; run `make ai-prices`")
        return 1
    # A model or a higher tier missing from the page is far more often a page this misread (a
    # table cut short, a reworded note) than something Anthropic stopped pricing, and dropping
    # one would misprice whoever uses it.
    if not args.allow_removed and any(line.endswith(_GONE) for line in changed):
        print(
            "ai-prices: nothing written; if they are really gone,"
            " run `make ai-prices ALLOW_REMOVED=1`"
        )
        return 1
    table = {"as_of": datetime.now(UTC).date().isoformat(), **live}
    PRICES_PATH.write_text(json.dumps(table, indent=2) + "\n", encoding="utf-8")
    print(f"ai-prices: wrote {PRICES_PATH.name} with {len(changed)} change(s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
