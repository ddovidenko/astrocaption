# AI overview, PR 1 of 5: settings, prices and budget Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the backend the AI overview's settings, a shipped price table that a make target keeps current, and a record of what each Claude response cost, so later PRs can write overviews inside a monthly budget.

**Architecture:** A new package `backend/app/ai/` holds the price table (`prices.json`, loaded once) and the budget arithmetic. Settings follow the existing `config.py` pattern (config.json, one env-locked secret). Usage is one SQLite row per API response in a new `ai_usage` table (schema 11). Nothing in this PR talks to Anthropic and no dependency is added; the `anthropic` SDK arrives with PR 2.

**Tech Stack:** Python 3.13+, FastAPI, Pydantic, stdlib `sqlite3` and `urllib`, pytest; a types-only change in the frontend.

**Spec:** `docs/superpowers/specs/2026-12-22-ai-overview-design.md` (sections "Settings", "Storage", "Prices", "API" → Owner → `GET /config`). Issue #385. This PR is not user-visible on its own: no page reads the new fields yet.

## Global Constraints

- Secrets live only in `data/config.json` and env vars; never in logs, never returned by any endpoint (CLAUDE.md). The Claude key is reported only as `anthropic_api_key_set`.
- A bad value in config.json is logged by key, never by value, and the default applies.
- Tests never call Anthropic or any network host.
- No new dependency in this PR.
- `GET /api/ai/models` (the spec's owner route that lists the key's models) needs the SDK, so it is PR 2's, not this one's.
- Setting names and defaults, exactly: `anthropic_api_key` (none; env `ANTHROPIC_API_KEY` sets and locks it), `ai_overview_enabled` (false), `ai_overview_model` (`claude-sonnet-5-6`), `ai_overview_web_search` (true), `ai_overview_signed_in_only` (false), `ai_overview_monthly_budget_usd` (5; 0–1000).
- Booleans accept a JSON true/false only (`StrictBool` in the API, `_bool_from_config` in the file).
- The budget month is the calendar month in UTC.
- A model the price table does not know is priced at the dearest model in the table.
- Schema goes 10 → 11 here. PR 2 adds `ai_overviews` and `images.exported_labels_json` as schema 12 (the spec says "10 → 11" for all of it; splitting the bump across the two PRs is this plan's call).
- Python: type hints everywhere, ruff defaults (line length 100), Pydantic models for every response.
- Finish with `make lint test`. Branch `feat/385-ai-settings-prices-budget`, conventional commits, PR body says `Part of #385`.

## Review Focus

1. **Garbage in config.json for the new settings** (a string budget, a negative or NaN budget, a model id with spaces or 500 characters, `"yes"` for a switch): the app starts, the default applies, the log names the key and not the value. Tests in Task 3.
2. **The month boundary:** a response at `2026-12-31T23:59:59Z` belongs to December and one at `2027-01-01T00:00:00Z` to January, whatever the server's local time zone. Test in Task 4.
3. **A model id the table lacks or spells differently** (`claude-haiku-4-5-20251001`, `claude-next-9`): a dated id takes its base model's price, an unknown one the dearest. Tests in Task 1.
4. **The pricing page changes shape** (table gone, a column renamed, a price that is not a number, fewer than five models): `make ai-prices` and `make ai-prices-check` fail with a sentence and never write an empty or partial table. Tests in Task 2.
5. **The key leaking or sticking:** not in `GET /config`, not in the `PUT` answer, not in a log line when a save is refused; a blank or whitespace key clears it; an env-set key cannot be changed through the API. Tests in Task 5.

---

### Task 1: The price table and cost arithmetic

**Files:**
- Create: `backend/app/ai/__init__.py` (docstring only), `backend/app/ai/prices.json`, `backend/app/ai/prices.py`
- Modify: `backend/pyproject.toml` (`[tool.setuptools.package-data]`: add `"ai/*.json"` to `app`)
- Test: `backend/tests/test_ai_prices.py`

**Interfaces:**
- Produces, in `app.ai.prices`:
  - `@dataclass(frozen=True) class Rates: input: float; cache_write: float; cache_read: float; output: float` (USD per million tokens)
  - `@dataclass(frozen=True) class ModelPrice: name: str; rates: Rates; over_prompt_tokens: int | None = None; over: Rates | None = None`
  - `@dataclass(frozen=True) class PriceTable: as_of: str; source: str; web_search_usd_per_1000: float; models: Mapping[str, ModelPrice]`
  - `@dataclass(frozen=True) class Usage: input_tokens: int = 0; cache_write_tokens: int = 0; cache_read_tokens: int = 0; output_tokens: int = 0; searches: int = 0`
  - `load_table(path: Path = PRICES_PATH) -> PriceTable` (raises `ValueError` with a plain sentence on a malformed file)
  - `TABLE: PriceTable` (loaded at import)
  - `PriceTable.price_of(model: str) -> tuple[ModelPrice, bool]` (the bool is "known")
  - `PriceTable.cost_usd(model: str, usage: Usage) -> float`
- `prices.json` shape: `{"as_of": "2026-12-22", "source": "https://platform.claude.com/docs/en/about-claude/pricing", "web_search_usd_per_1000": 10.0, "models": {"claude-sonnet-5-6": {"name": "Claude Sonnet 5.6", "input": 2.0, "cache_write": 2.5, "cache_read": 0.1, "output": 10.0}, "claude-haiku-5-5": {"name": "Claude Haiku 5.5", "input": 0.1, "cache_write": 0.125, "cache_read": 0.01, "output": 0.5, "over_prompt_tokens": 100000, "over": {"input": 0.5, "cache_write": 0.625, "cache_read": 0.05, "output": 2.5}}}}`. `cache_write` is the page's 5-minute column. Write the file by hand for this task with exactly the models Task 2's fixture yields; Task 2 then proves the script reproduces it.

- [ ] **Step 1: Write the failing tests**

```python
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
    assert TABLE.cost_usd("claude-haiku-5-5", over) == pytest.approx(0.03 + 40_001 * 0.05 / 1e6 + 2.5)

def test_a_dated_id_takes_its_base_models_price() -> None:
    price, known = TABLE.price_of("claude-haiku-4-5-20251001")
    assert known and price.name == "Claude Haiku 4.5"

def test_an_unknown_model_is_priced_at_the_dearest() -> None:
    price, known = TABLE.price_of("claude-next-9")
    assert not known
    assert price.rates.output == max(p.rates.output for p in TABLE.models.values())

@pytest.mark.parametrize("text", ["{", "{}", '{"as_of": "x", "models": {}}',
    '{"as_of":"2026-12-22","source":"s","web_search_usd_per_1000":10,"models":{"m":{"name":"M","input":"two"}}}'])
def test_a_malformed_table_is_refused(tmp_path: Path, text: str) -> None:
    bad = tmp_path / "prices.json"; bad.write_text(text)
    with pytest.raises(ValueError):
        load_table(bad)
```

- [ ] **Step 2: Run them and see them fail**

Run: `cd backend && .venv/bin/pytest tests/test_ai_prices.py -q`
Expected: collection error, `No module named 'app.ai'`.

- [ ] **Step 3: Implement `app/ai/prices.py` and write `prices.json`**

`price_of`: exact id; else the longest table id `t` such that the model id starts with `t + "-"`; else the entry with the highest `rates.output` and `known=False`. `cost_usd`: prompt tokens are input + cache write + cache read; use `over` when `over_prompt_tokens` is set and prompt tokens exceed it; add `searches * web_search_usd_per_1000 / 1000`. `load_table` rejects: not an object, a missing key, an empty `models`, a non-number or negative rate, `over` without `over_prompt_tokens` or the reverse.

- [ ] **Step 4: Run the tests and see them pass**

Run: `cd backend && .venv/bin/pytest tests/test_ai_prices.py -q`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add backend/app/ai backend/pyproject.toml backend/tests/test_ai_prices.py
git commit -m "feat: a shipped Claude price table and cost arithmetic (#385)"
```

### Task 2: `make ai-prices` and `make ai-prices-check`

**Files:**
- Create: `backend/scripts/build_ai_prices.py`, `backend/tests/fixtures/ai/pricing.md`, `backend/tests/test_build_ai_prices.py`
- Modify: `Makefile` (two targets, next to `runtime-eol`), `.github/workflows/audit.yml` (one step), `CLAUDE.md` (Commands block)

**Interfaces:**
- Consumes: `app.ai.prices.load_table`, `PRICES_PATH`.
- Produces, in `scripts.build_ai_prices`:
  - `URL = "https://platform.claude.com/docs/en/about-claude/pricing.md"`, `MIN_MODELS = 5`
  - `class PricingPageError(Exception)`
  - `parse(markdown: str) -> dict[str, object]` (the `prices.json` object without `as_of`)
  - `fetch() -> str` (stdlib `urllib`, timeout 20 s, 3 attempts 5 s apart, as `check_runtime_eol.py` does; raises `PricingPageError`)
  - `differences(shipped: dict[str, object], live: dict[str, object]) -> list[str]` (one plain sentence each, e.g. `"claude-opus-5-6: output is $20 in the file and $25 on the page"`, `"claude-opus-5-7 is on the page and not in the file"`; `as_of` is ignored)
  - `main(argv: list[str] | None = None) -> int`: no flag writes `prices.json` with today's UTC date as `as_of` and prints what changed; `--check` writes nothing, prints the differences and returns 1 when there are any. A fetch or parse failure returns 1 either way.
- Fixture: the "Model pricing" section (from `## Model pricing` up to `## Cloud platform pricing`) and the "Web search tool" section (from `#### Web search tool` up to `#### Web fetch tool`) of the page as fetched on 2026-12-22, joined; about 6 kB. Fetch it once with `curl -sL` while writing this task.

Parsing rules (the tests pin them):
- The model table is the first Markdown table after `## Model pricing` whose header row contains `Base input tokens`. Columns are found by header text, not position: `Model`, `Base input tokens`, `5m cache writes`, `Cache hits and refreshes`, `Output tokens`.
- A cell's price is the first `$<number>` in it (`$0.20 / MTok<sup>1</sup>` → 0.20).
- A model cell: strip Markdown links to their text; a row whose cell contains `retired` is skipped; any other parenthetical is dropped (`Claude Mythos 5.2 (limited availability)` → `Claude Mythos 5.2`), except `(for prompts up to N tokens)` and `(for prompts over N tokens)`, which make the base row and the `over` tier with `over_prompt_tokens` N.
- The id is the name lower-cased with spaces and dots turned into hyphens (`Claude Sonnet 5.6` → `claude-sonnet-5-6`).
- Web search: the number in `$<number> USD per 1,000 searches`.
- Fewer than `MIN_MODELS` models, a missing column, a missing price or no web search price raises `PricingPageError` naming what was not found.

- [ ] **Step 1: Save the fixture and write the failing tests**

```python
FIXTURE = Path(__file__).parent / "fixtures" / "ai" / "pricing.md"

def test_the_fixture_parses_to_the_shipped_table() -> None:
    shipped = json.loads(PRICES_PATH.read_text())
    shipped.pop("as_of")
    assert parse(FIXTURE.read_text()) == shipped

def test_tiers_notes_and_retired_rows() -> None:
    table = parse(FIXTURE.read_text())["models"]
    assert table["claude-haiku-5-5"]["over_prompt_tokens"] == 100_000
    assert table["claude-haiku-5-5"]["over"]["output"] == 2.5
    assert table["claude-fable-5-2"]["cache_read"] == 0.2          # "$0.20 / MTok<sup>1</sup>"
    assert table["claude-mythos-5-2"]["name"] == "Claude Mythos 5.2"  # the link and note are dropped
    assert "claude-opus-4-1" not in table and "claude-sonnet-4" not in table  # retired

@pytest.mark.parametrize("damage, names", [
    (lambda s: s.replace("## Model pricing", "## Prices"), "Model pricing"),
    (lambda s: s.replace("Output tokens", "Output"), "Output tokens"),
    (lambda s: s.replace("$10 USD per 1,000 searches", "a fee per search"), "web search"),
    (lambda s: s.replace("| Claude Sonnet 5.6 | $2 / MTok", "| Claude Sonnet 5.6 | two / MTok"), "Claude Sonnet 5.6"),
])
def test_a_page_that_changed_shape_is_an_error(damage, names) -> None:
    with pytest.raises(PricingPageError, match=names):
        parse(damage(FIXTURE.read_text()))

def test_check_reports_a_changed_price_and_a_new_model_and_writes_nothing(tmp_path, monkeypatch, capsys) -> None:
    page = FIXTURE.read_text().replace("| Claude Opus 5.6 | $4 / MTok", "| Claude Opus 5.6 | $5 / MTok")
    page = page.replace("| Claude Opus 5.6 |", "| Claude Opus 5.7 | $4 / MTok | $5 / MTok | $8 / MTok | $0.20 / MTok | $20 / MTok |\n| Claude Opus 5.6 |", 1)
    monkeypatch.setattr(build_ai_prices, "fetch", lambda: page)
    before = PRICES_PATH.read_bytes()
    assert main(["--check"]) == 1
    out = capsys.readouterr().out
    assert "claude-opus-5-6: input is $4 in the file and $5 on the page" in out
    assert "claude-opus-5-7 is on the page and not in the file" in out
    assert PRICES_PATH.read_bytes() == before

def test_check_passes_on_the_same_page(monkeypatch) -> None:
    monkeypatch.setattr(build_ai_prices, "fetch", FIXTURE.read_text)
    assert main(["--check"]) == 0

def test_a_fetch_failure_fails_the_check(monkeypatch, capsys) -> None:
    def boom() -> str: raise PricingPageError("the pricing page could not be fetched")
    monkeypatch.setattr(build_ai_prices, "fetch", boom)
    assert main(["--check"]) == 1 and main([]) == 1

def test_a_rebuild_writes_the_table_with_todays_date(tmp_path, monkeypatch) -> None:
    out = tmp_path / "prices.json"
    monkeypatch.setattr(build_ai_prices, "PRICES_PATH", out)
    monkeypatch.setattr(build_ai_prices, "fetch", FIXTURE.read_text)
    assert main([]) == 0
    assert load_table(out).as_of == datetime.now(UTC).date().isoformat()
```

- [ ] **Step 2: Run them and see them fail**

Run: `cd backend && .venv/bin/pytest tests/test_build_ai_prices.py -q`
Expected: `No module named 'scripts.build_ai_prices'`.

- [ ] **Step 3: Implement the script**

A rebuild with no differences still succeeds but leaves the file (and its `as_of`) untouched, so a no-op run makes no diff.

- [ ] **Step 4: Run the tests and see them pass**

Run: `cd backend && .venv/bin/pytest tests/test_build_ai_prices.py tests/test_ai_prices.py -q`
Expected: all pass.

- [ ] **Step 5: Add the make targets, the workflow step and the CLAUDE.md lines**

Makefile, after `runtime-eol`:
```make
ai-prices: $(VENV)/.installed ## Rebuild backend/app/ai/prices.json from Anthropic's pricing page (network)
	cd backend && .venv/bin/python -m scripts.build_ai_prices

ai-prices-check: $(VENV)/.installed ## Fail when Anthropic's pricing page and backend/app/ai/prices.json differ (network; audit.yml runs it weekly)
	cd backend && .venv/bin/python -m scripts.build_ai_prices --check
```
Add both names to `.PHONY` if the Makefile lists the neighbours there. `audit.yml`, after the `runtime-eol` step: `- run: make ai-prices-check` with `if: ${{ !cancelled() }}` and a two-line comment saying a red step means "run `make ai-prices`, open a PR, release". CLAUDE.md Commands block, after `make runtime-eol`: one line each for `make ai-prices` and `make ai-prices-check`.

- [ ] **Step 6: Run the real check once**

Run: `make ai-prices-check`
Expected: exit 0 and no differences (the table was written from today's page). If it reports a difference, the page moved since the fixture was saved: run `make ai-prices`, refresh the fixture, and re-run Task 1's and this task's tests.

- [ ] **Step 7: Commit**

```bash
git add backend/scripts/build_ai_prices.py backend/tests/fixtures/ai backend/tests/test_build_ai_prices.py Makefile .github/workflows/audit.yml CLAUDE.md backend/app/ai/prices.json
git commit -m "feat: make ai-prices and a weekly check keep the price table current (#385)"
```

### Task 3: Settings

**Files:**
- Modify: `backend/app/config.py` (`LOCKABLE`, `Settings`, `load_settings`, two small parsers)
- Test: `backend/tests/test_config.py`

**Interfaces:**
- Produces on `Settings`: `anthropic_api_key: str | None = field(default=None, repr=False)`, `ai_overview_enabled: bool = False`, `ai_overview_model: str = DEFAULT_AI_OVERVIEW_MODEL`, `ai_overview_web_search: bool = True`, `ai_overview_signed_in_only: bool = False`, `ai_overview_monthly_budget_usd: float = DEFAULT_AI_BUDGET_USD`; properties `anthropic_api_key_set -> bool` and `ai_overview_on -> bool` (enabled and a key is set).
- Constants in `config.py`: `DEFAULT_AI_OVERVIEW_MODEL = "claude-sonnet-5-6"`, `DEFAULT_AI_BUDGET_USD = 5.0`, `MIN_AI_BUDGET_USD = 0.0`, `MAX_AI_BUDGET_USD = 1000.0`, `AI_MODEL_ID = re.compile(r"[a-z0-9][a-z0-9.\-]{0,99}")` (full match).
- `LOCKABLE["anthropic_api_key"] = ("ANTHROPIC_API_KEY",)`.

- [ ] **Step 1: Write the failing tests** (in `test_config.py`, with its `env_for` helper)

```python
def test_ai_settings_default(tmp_path: Path) -> None:
    s = load_settings(env_for(tmp_path))
    assert (s.anthropic_api_key, s.ai_overview_enabled, s.ai_overview_model) == (None, False, "claude-sonnet-5-6")
    assert (s.ai_overview_web_search, s.ai_overview_signed_in_only, s.ai_overview_monthly_budget_usd) == (True, False, 5.0)
    assert not s.anthropic_api_key_set and not s.ai_overview_on

def test_ai_settings_read_from_config(tmp_path: Path) -> None:
    (tmp_path / "config.json").write_text(json.dumps({"anthropic_api_key": " sk-ant-x ", "ai_overview_enabled": True,
        "ai_overview_model": "claude-opus-5-6", "ai_overview_web_search": False,
        "ai_overview_signed_in_only": True, "ai_overview_monthly_budget_usd": 12.5}))
    s = load_settings(env_for(tmp_path))
    assert s.anthropic_api_key == "sk-ant-x" and s.ai_overview_on
    assert (s.ai_overview_model, s.ai_overview_web_search, s.ai_overview_signed_in_only) == ("claude-opus-5-6", False, True)
    assert s.ai_overview_monthly_budget_usd == 12.5
    assert "sk-ant-x" not in repr(s)

def test_enabled_without_a_key_is_not_on(tmp_path: Path) -> None:
    (tmp_path / "config.json").write_text(json.dumps({"ai_overview_enabled": True}))
    assert not load_settings(env_for(tmp_path)).ai_overview_on

def test_the_env_key_wins_and_locks(tmp_path: Path) -> None:
    (tmp_path / "config.json").write_text(json.dumps({"anthropic_api_key": "from-file"}))
    s = load_settings(env_for(tmp_path, ANTHROPIC_API_KEY="from-env"))
    assert s.anthropic_api_key == "from-env" and s.locked_by["anthropic_api_key"] == "ANTHROPIC_API_KEY"

@pytest.mark.parametrize("key, bad", [
    ("ai_overview_monthly_budget_usd", "SECRET"), ("ai_overview_monthly_budget_usd", -1),
    ("ai_overview_monthly_budget_usd", 1e9), ("ai_overview_monthly_budget_usd", float("nan")),
    ("ai_overview_monthly_budget_usd", True),
    ("ai_overview_model", "SECRET model"), ("ai_overview_model", "x" * 500), ("ai_overview_model", 7),
    ("ai_overview_enabled", "SECRET"), ("ai_overview_web_search", 1), ("ai_overview_signed_in_only", "yes"),
])
def test_a_bad_ai_setting_keeps_its_default_and_is_logged_by_key(tmp_path, caplog, key, bad) -> None:
    (tmp_path / "config.json").write_text(json.dumps({key: bad}))  # json.dumps writes NaN as NaN, which json.loads reads back
    with caplog.at_level(logging.WARNING):
        s = load_settings(env_for(tmp_path))
    assert getattr(s, key) == getattr(Settings.__dataclass_fields__[key], "default")
    assert key in caplog.text and "SECRET" not in caplog.text
```

A budget of `1e9` or `-1` falls back to the default (not clamped): a typo must not silently become a $1000 cap.

- [ ] **Step 2: Run them and see them fail**

Run: `cd backend && .venv/bin/pytest tests/test_config.py -q -k ai_`
Expected: failures on the missing attributes.

- [ ] **Step 3: Implement** two parsers next to `_label_radius_percent` (`_ai_budget_usd(raw: object) -> float`, `_ai_model(raw: object) -> str`), the `Settings` fields and properties, and the `load_settings` wiring (key: env first, then file, stripped, blank is None, exactly as `nova_api_key`).

- [ ] **Step 4: Run the tests and see them pass**

Run: `cd backend && .venv/bin/pytest tests/test_config.py -q`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add backend/app/config.py backend/tests/test_config.py
git commit -m "feat: AI overview settings in config.json (#385)"
```

### Task 4: The usage table and the month's budget

**Files:**
- Modify: `backend/app/db.py` (`SCHEMA`, `SCHEMA_VERSION = 11`, `MIGRATIONS[11]`, two methods)
- Create: `backend/app/ai/budget.py`
- Test: `backend/tests/test_db.py` (migration), `backend/tests/test_ai_budget.py`

**Interfaces:**
- Consumes: `app.ai.prices.TABLE`, `Usage`; `Settings.ai_overview_monthly_budget_usd`.
- Table (in `SCHEMA` and as `MIGRATIONS[11]`):
```sql
CREATE TABLE IF NOT EXISTS ai_usage (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,                 -- UTC, ISO 8601, as utc_now() writes elsewhere
  image_id TEXT,                    -- no foreign key: the row outlives its image
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  searches INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL,
  estimated INTEGER NOT NULL DEFAULT 0,   -- 1: no usage was reported; the cost is a stand-in
  completed INTEGER NOT NULL DEFAULT 0    -- 1 on the response that finished an overview
);
CREATE INDEX IF NOT EXISTS ai_usage_at ON ai_usage (at);
```
- `Database.add_ai_usage(*, at: str, image_id: str | None, model: str, usage: Usage, cost_usd: float, estimated: bool = False, completed: bool = False) -> None`
- `Database.ai_usage_between(start: str, end: str) -> tuple[float, int]` (sum of `cost_usd` and sum of `completed` for `start <= at < end`; `(0.0, 0)` when empty)
- `Database.ai_dearest_overview() -> float | None` is **not** in this PR (PR 2 needs it for cut-off runs).
- In `app.ai.budget`:
  - `month_bounds(now: datetime) -> tuple[str, str]` (first instant of `now`'s UTC month and of the next, formatted as `at` is stored)
  - `@dataclass(frozen=True) class MonthUsage: spend_usd: float; overviews: int` with property `average_usd -> float | None` (None when `overviews` is 0)
  - `month_usage(db: Database, now: datetime) -> MonthUsage`
  - `under_budget(settings: Settings, db: Database, now: datetime) -> bool` (`spend < budget`; a budget of 0 is never under)
  - `record(db: Database, *, image_id: str | None, model: str, usage: Usage, completed: bool, now: datetime) -> float` (prices with `TABLE`, stores the row, returns the cost)

- [ ] **Step 1: Write the failing tests**

```python
# test_db.py, in the style of the migration tests already there
def test_migration_from_v10_adds_the_ai_usage_table(tmp_path: Path) -> None:
    # build a v10 database (SCHEMA minus the ai_usage statements, user_version 10), then init()
    ...
    assert conn.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION == 11
    assert conn.execute("SELECT count(*) FROM ai_usage").fetchone()[0] == 0

# test_ai_budget.py
DEC = datetime(2026, 12, 15, 12, 0, tzinfo=UTC)

def test_month_bounds_are_utc_whatever_the_zone() -> None:
    late = datetime(2026, 12, 31, 20, 0, tzinfo=timezone(timedelta(hours=-6)))  # 2027-01-01 02:00 UTC
    start, end = month_bounds(late)
    assert start.startswith("2027-01-01T00:00:00") and end.startswith("2027-02-01T00:00:00")

def test_the_month_boundary_splits_spend(db: Database) -> None:
    for at, cost in (("2026-12-31T23:59:59+00:00", 1.0), ("2027-01-01T00:00:00+00:00", 2.0)):
        db.add_ai_usage(at=at, image_id="i", model="claude-sonnet-5-6", usage=Usage(), cost_usd=cost, completed=True)
    assert month_usage(db, DEC) == MonthUsage(1.0, 1)
    assert month_usage(db, datetime(2027, 1, 3, tzinfo=UTC)) == MonthUsage(2.0, 1)

def test_record_prices_and_stores_and_failed_runs_count(db: Database) -> None:
    usage = Usage(input_tokens=137_619, output_tokens=3_464, searches=4)
    assert record(db, image_id="i", model="claude-sonnet-5-6", usage=usage, completed=True, now=DEC) == pytest.approx(0.3499, abs=1e-4)
    record(db, image_id="i", model="claude-sonnet-5-6", usage=Usage(input_tokens=1_000_000), completed=False, now=DEC)
    got = month_usage(db, DEC)
    assert got.overviews == 1 and got.spend_usd == pytest.approx(2.3499, abs=1e-4)
    assert got.average_usd == pytest.approx(2.3499, abs=1e-4)   # the month's spend over the overviews it bought

def test_no_overviews_means_no_average(db: Database) -> None:
    assert month_usage(db, DEC).average_usd is None

@pytest.mark.parametrize("budget, spent, under", [(5.0, 4.99, True), (5.0, 5.0, False), (5.0, 7.0, False), (0.0, 0.0, False)])
def test_under_budget(db, settings_with, budget, spent, under) -> None:
    if spent:
        db.add_ai_usage(at=DEC.isoformat(), image_id=None, model="m", usage=Usage(), cost_usd=spent)
    assert under_budget(settings_with(ai_overview_monthly_budget_usd=budget), db, DEC) is under

def test_usage_outlives_its_image(db_with_image) -> None:
    db, image_id = db_with_image
    db.add_ai_usage(at=DEC.isoformat(), image_id=image_id, model="m", usage=Usage(), cost_usd=0.5)
    assert db.delete_image(image_id)
    assert month_usage(db, DEC).spend_usd == 0.5
```

`db`, `settings_with` and `db_with_image` are small fixtures local to `test_ai_budget.py`: a `Database` on `tmp_path` after `init()`, `dataclasses.replace` over `load_settings(env_for(tmp_path))`, and one image row inserted the way `test_db.py` already does it.

- [ ] **Step 2: Run them and see them fail**

Run: `cd backend && .venv/bin/pytest tests/test_ai_budget.py tests/test_db.py -q -k "ai_ or budget or month or usage"`
Expected: import error for `app.ai.budget`; the migration test fails on `no such table`.

- [ ] **Step 3: Implement** the schema, the migration entry, the two `Database` methods and `budget.py`. Store `at` with the same formatter the other tables use so string comparison orders correctly; `month_bounds` must format its bounds the same way.

- [ ] **Step 4: Run the whole backend suite**

Run: `cd backend && .venv/bin/pytest -q`
Expected: all pass (any test that pins `SCHEMA_VERSION == 10` or the table list is updated in this step).

- [ ] **Step 5: Commit**

```bash
git add backend/app/db.py backend/app/ai/budget.py backend/tests/test_db.py backend/tests/test_ai_budget.py
git commit -m "feat: record what each Claude response cost and sum the month (#385, schema 11)"
```

### Task 5: The config API, and the docs

**Files:**
- Modify: `backend/app/models.py` (`ConfigOut`, `ConfigUpdate`, new `AiUsageOut`), `backend/app/api/config.py` (`config_out`, the `PUT` handler), `frontend/src/api.ts` (`ConfigOut` only), the three frontend test fixtures that build a `ConfigOut` (`ConfigPage.test.tsx`, `configForm.test.ts`, `ImagesPage.test.tsx`), `docs/SPEC.md` (§ 7 config keys and `ai_usage` table, § 8 `GET/PUT /config`), `docs/INSTALL.md` (settings table)
- Test: `backend/tests/test_config_api.py`, `backend/tests/test_api.py` (the exact-payload test)

**Interfaces:**
- Consumes: Task 3's settings, Task 4's `month_usage`, `TABLE.as_of`.
- `class AiUsageOut(BaseModel)`: `month_spend_usd: float`, `overviews_this_month: int`, `average_usd: float | None`. Money is rounded to 4 places in the response.
- `ConfigOut` gains: `anthropic_api_key_set: bool`, `ai_overview_enabled: bool`, `ai_overview_model: str`, `ai_overview_web_search: bool`, `ai_overview_signed_in_only: bool`, `ai_overview_monthly_budget_usd: float`, `ai_prices_as_of: str`, `ai_usage: AiUsageOut`.
- `ConfigUpdate` gains: `anthropic_api_key: str | None = Field(default=None, max_length=300)` (null or blank clears, as `nova_api_key`), `ai_overview_enabled`, `ai_overview_web_search`, `ai_overview_signed_in_only` (`StrictBool | None`), `ai_overview_model` (stripped, must fully match `AI_MODEL_ID`), `ai_overview_monthly_budget_usd: float | None = Field(default=None, ge=0, le=1000, allow_inf_nan=False)`. An explicit null is rejected for all but the key (add them to `_null_is_not_a_value`).
- The TypeScript `ConfigUpdate` is **not** extended here: `configForm.ts`'s `FIELD_PANEL` must name a panel for every update field, and the panel is PR 3's.
- `config_out` needs the database for `ai_usage`; pass it the way the handler already receives its dependencies (`deps.py`).

- [ ] **Step 1: Write the failing tests** (in `test_config_api.py`, with `owner_client` and `read_config`)

```python
def test_ai_settings_are_reported_saved_and_strict(tmp_path, monkeypatch) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        body = client.get("/api/config").json()
        assert body["anthropic_api_key_set"] is False and body["ai_overview_enabled"] is False
        assert body["ai_overview_model"] == "claude-sonnet-5-6" and body["ai_overview_monthly_budget_usd"] == 5
        assert body["ai_prices_as_of"] == TABLE.as_of
        assert body["ai_usage"] == {"month_spend_usd": 0, "overviews_this_month": 0, "average_usd": None}
        saved = client.put("/api/config", json={"ai_overview_enabled": True, "ai_overview_model": " claude-opus-5-6 ",
            "ai_overview_web_search": False, "ai_overview_signed_in_only": True, "ai_overview_monthly_budget_usd": 12.5})
        assert saved.status_code == 200, saved.text
        assert saved.json()["ai_overview_model"] == "claude-opus-5-6"
        assert read_config(tmp_path)["ai_overview_monthly_budget_usd"] == 12.5
        for bad in ({"ai_overview_enabled": "yes"}, {"ai_overview_enabled": None}, {"ai_overview_model": "has space"},
                    {"ai_overview_model": ""}, {"ai_overview_monthly_budget_usd": -1},
                    {"ai_overview_monthly_budget_usd": 1001}, {"ai_overview_monthly_budget_usd": None}):
            assert client.put("/api/config", json=bad).status_code == 422, bad

def test_the_claude_key_is_write_only_and_a_blank_clears_it(tmp_path, monkeypatch, caplog) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        with caplog.at_level(logging.DEBUG):
            saved = client.put("/api/config", json={"anthropic_api_key": "  sk-ant-SECRET  "})
        assert saved.status_code == 200 and saved.json()["anthropic_api_key_set"] is True
        assert read_config(tmp_path)["anthropic_api_key"] == "sk-ant-SECRET"
        assert "SECRET" not in saved.text and "SECRET" not in client.get("/api/config").text
        assert "SECRET" not in caplog.text
        assert client.put("/api/config", json={"anthropic_api_key": "   "}).json()["anthropic_api_key_set"] is False
        assert "anthropic_api_key" not in read_config(tmp_path)
        client.put("/api/config", json={"anthropic_api_key": "k"})
        assert client.put("/api/config", json={"anthropic_api_key": None}).json()["anthropic_api_key_set"] is False

def test_an_env_key_is_locked(tmp_path, monkeypatch, caplog) -> None:
    with owner_client(tmp_path, monkeypatch, ANTHROPIC_API_KEY="env-SECRET") as client:
        body = client.get("/api/config").json()
        assert body["anthropic_api_key_set"] is True and "anthropic_api_key" in body["locked"]
        assert body["locked_by"]["anthropic_api_key"] == "ANTHROPIC_API_KEY"
        with caplog.at_level(logging.DEBUG):
            refused = client.put("/api/config", json={"anthropic_api_key": "other-SECRET"})
        assert refused.status_code == 422
        assert "SECRET" not in refused.text and "SECRET" not in caplog.text

def test_the_months_usage_is_reported(tmp_path, monkeypatch) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        db = client.app.state.db   # however the other tests in this file reach the Database
        now = datetime.now(UTC)
        record(db, image_id=None, model="claude-sonnet-5-6", usage=Usage(input_tokens=137_619, output_tokens=3_464, searches=4), completed=True, now=now)
        usage = client.get("/api/config").json()["ai_usage"]
        assert usage == {"month_spend_usd": 0.3499, "overviews_this_month": 1, "average_usd": 0.3499}

def test_the_public_routes_say_nothing_about_ai(tmp_path, monkeypatch) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        client.put("/api/config", json={"anthropic_api_key": "k", "ai_overview_enabled": True})
        client.cookies.clear()
        assert "ai_" not in client.get("/api/health").text and "anthropic" not in client.get("/api/health").text
        assert client.get("/api/config").status_code == 401
```

Also extend the exact-payload assertion in `test_api.py::test_health_and_fonts` with the eight new `ConfigOut` keys at their defaults.

- [ ] **Step 2: Run them and see them fail**

Run: `cd backend && .venv/bin/pytest tests/test_config_api.py tests/test_api.py -q -k "ai_ or claude or env_key or usage or health"`
Expected: `KeyError: 'anthropic_api_key_set'` and 422s where 200 is wanted.

- [ ] **Step 3: Implement** the models, `config_out` and the `PUT` branches (the key's branch copies `nova_api_key`'s: only `model_fields_set` makes a null mean "clear").

- [ ] **Step 4: Update the frontend types and fixtures**

`frontend/src/api.ts`: add the eight fields to `ConfigOut` (`ai_usage: { month_spend_usd: number; overviews_this_month: number; average_usd: number | null }`). Add them at their defaults to the three test fixtures.

- [ ] **Step 5: Update the docs**

SPEC § 7: the six keys with defaults and the rule for bad values, the `ai_usage` table, schema 11. SPEC § 8: the new `GET/PUT /config` fields and that the key is write-only. `docs/INSTALL.md` settings table: one row per setting, the `ANTHROPIC_API_KEY` env variable, and one sentence that nothing uses them until the feature's later parts ship. No other SPEC section changes in this PR.

- [ ] **Step 6: Run everything**

Run: `make lint test`
Expected: ruff, mypy, eslint and tsc clean; pytest and vitest pass.

- [ ] **Step 7: Commit**

```bash
git add backend/app/models.py backend/app/api/config.py backend/tests/test_config_api.py backend/tests/test_api.py frontend/src/api.ts frontend/src/pages/ConfigPage.test.tsx frontend/src/pages/configForm.test.ts frontend/src/pages/ImagesPage.test.tsx docs/SPEC.md docs/INSTALL.md
git commit -m "feat: the config API carries the AI overview settings and the month's spend (#385)"
```

## After the last task

- `make lint test` once more on the whole branch; `make e2e` is not needed (no page changed), but run it if any frontend file beyond types and fixtures was touched.
- No manual smoke test is possible for this PR (nothing is visible); say so in the PR body, with what was verified instead: the test suites and one real `make ai-prices-check`.
- Open the PR as `feat: AI overview settings, price table and budget accounting (#385, part 1 of 5)`, body `Part of #385`, and stop for the owner before merging.
