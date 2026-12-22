# AI overview, part 3 of 6: the worker, storage and routes — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Publishing a photo leads to a stored overview: a background worker asks the writer
(part 2) for it within the monthly budget, and the API serves it to visitors and reports its
state to the owner. No page shows it yet (parts 4 and 5).

**Architecture:** One row per image in a new `ai_overviews` table holds both the text visitors
read and the state of the newest job, so a failed or waiting replacement never removes a text.
`OverviewWorker` is one asyncio task whose queue is the `queued` rows; it is started with the
app like `TileWorker` and is the only caller of the writer. Routes and hooks only queue rows
and read them.

**Tech Stack:** FastAPI, stdlib `sqlite3`, pydantic, asyncio, pytest. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-22-ai-overview-design.md` (sections "What Claude is
sent", "Storage", "The worker", "API"). Extends SPEC § 7 and § 8. Milestone: Later (post-v1).
Issue #385.

## Global Constraints

- Tests never call Anthropic: the worker is driven through a fake writer
  (`tests/ai_helpers.py`), the app through `create_app(overview_writer=...)`.
- Public routes are read-only: no route without `require_owner` queues, writes or spends.
- No response carries a server path, raw exception text, the key, or anything Anthropic said
  in an error. Failures are stored as fixed codes and served as fixed sentences.
- Secrets never reach a log line; log image ids and codes only.
- Every Claude response is priced into `ai_usage` whether or not its run succeeded. Usage
  marked not exact is charged `max(its price, the estimate)` and stored `estimated = 1`.
- A run starts only while: `settings.ai_overview_on`, `settings.public_gallery_enabled`, the
  image is published with an export, and the month's spend is under the budget.
- A failed or waiting replacement never removes a text visitors can read.
- Schema goes 11 → 12; the migration is additive.
- Pydantic models for every request and response; type hints everywhere; ruff and mypy clean.
- Stage by path, never `git add -A`. Conventional commits ending with the two attribution
  lines the session uses.

## Review Focus

Each line names the task whose tests pin it.

1. **The process is killed mid-run.** A row left `writing` is charged an estimate at the next
   start and queued again, or failed once its attempts are used up; it never stays `writing`
   and the budget never loses that response. (Task 5)
2. **The image is deleted or unpublished while its overview is being written.** The run ends
   without an error, what it used is on the books, and no row is created for a deleted image.
   (Task 4)
3. **The labels change (a re-export) while a run is under way.** The text that lands is
   stored, and a new job is queued for the new label set. (Task 4)
4. **Two requests for the same photo, or a publish while it is being written.** One run, not
   two. (Tasks 1 and 6)
5. **The loop meets a row it cannot move.** It naps; it does not spin on it. (Task 5)

The whole-branch review also covers, by agreement with the owner, the writer's cost and
failure paths from part 2 (`backend/app/ai/writer.py`): how `on_usage` with `exact=False`,
`OverviewFailure.partial` and `partial_exact`, and a cancellation reach `budget.record`.

---

## File map

| File | Change |
|---|---|
| `backend/app/models.py` | `ImageRecord.exported_labels_json`; `OverviewRow`, `ImageOverview`, `OverviewOut`, `AiMissingOut`, `AiQueuedOut`, `AiStatusOut`; `ImageOut.overview`, `GalleryItem.overview` |
| `backend/app/db.py` | schema 12, the `ai_overviews` methods, `dearest_ai_usage` |
| `backend/app/ai/budget.py` | `record(..., exact=)`, `ESTIMATE_FALLBACK_USD`, `likely_cost_usd` |
| `backend/app/ai/facts.py` | `facts_json`, `drawn_facts` |
| `backend/app/ai/overview_worker.py` | new: `OverviewWorker`, `Refused`, the sentences |
| `backend/app/ai/view.py` | new: `public_state`, `owner_view` |
| `backend/app/main.py`, `backend/app/api/deps.py` | the worker in the lifespan, `AiWorkerDep`, `create_app(overview_writer=)` |
| `backend/app/api/images.py` | publish, export and payload hooks; `POST /{id}/overview` |
| `backend/app/api/ai.py` | `GET`/`POST /api/ai/missing`, `GET /api/ai/status` |
| `backend/app/api/config.py` | a save wakes the worker |
| `backend/app/api/gallery.py` | `GalleryItem.overview`, `GET /{id}/overview` |
| `backend/tests/ai_helpers.py`, `backend/tests/conftest.py` | `FakeWriter`, `make_overview_worker`, `make_client(overview_writer=)` |
| `docs/SPEC.md`, the design doc, `docs/INSTALL.md` | § 7, § 8; the rulings below; the upgrade note |

## Rulings made while planning (they go into the design doc in Task 8)

- **Holding a text and a newer job:** one row, two sets of columns (text columns; job columns).
- **`job_key`:** the label key the last started job was written from. A publish or re-export
  queues a photo only when its current key has neither a text nor a failed attempt, so
  toggling Published does not pay twice for the same failure. The owner's Retry always queues.
- **The estimate for a cut-off response** is the dearest single exact response in `ai_usage`
  (`MAX(cost_usd) WHERE estimated = 0`), or $1. The design says "dearest single overview"; a
  cut-off is one response, and rows are per response.
- **A graceful shutdown gives the attempt back; a crash does not.** Both are charged.
- **A visitor's `"writing"`** means the row's state is `writing` and there is no text. A
  `queued` row without a text reads `"none"` to everyone on the public routes.
- **`GET /api/ai/status`** is new: the one account notice the Images page and config panel
  show. The design names the notice but no route for it.
- **Retry delay** 300 s. **Timed-out runs and `needs_export`** fail at once, without a retry.
- **A deleted image's run is left to finish** (its result is dropped): cancelling would turn
  an exact charge into an estimate at the dearest price.

---

### Task 1: Storage — schema 12 and the `ai_overviews` rows

**Files:**
- Modify: `backend/app/models.py`, `backend/app/db.py`
- Modify: `backend/tests/test_collection_reindex.py:46` (`== 11` → `== 12`)
- Test: `backend/tests/test_ai_overviews_db.py` (new)

**Interfaces:**
- Produces, in `models.py`:

```python
OverviewJobState = Literal["queued", "writing", "ready", "failed"]

class OverviewRow(BaseModel):
    image_id: str
    state: OverviewJobState          # of the newest job; "ready" = nothing pending
    queued_at: str | None = None
    not_before: str | None = None    # a retry waits until then
    attempts: int = 0                # runs started for this job
    failure: str | None = None       # a fixed code while state == "failed"
    job_key: str | None = None       # labels key the last started job was written from
    # the text visitors read; all None until one was written
    labels_key: str | None = None
    markdown: str | None = None
    blocks_json: str | None = None
    sources_json: str | None = None
    model: str | None = None
    web_search: bool | None = None
    written_at: str | None = None

    @property
    def has_text(self) -> bool: ...   # written_at is not None
```

  `ImageRecord.exported_labels_json: str | None = None` (the column has the same name).
- Produces, on `Database` (all times are strings as `utcnow_iso` writes them):

```python
def get_overview(self, image_id: str) -> OverviewRow | None
def overviews_of(self, image_ids: Sequence[str]) -> dict[str, OverviewRow]   # markdown, blocks_json, sources_json left None
def queue_overview(self, image_id: str, at: str) -> bool      # False when already queued or writing, or the image is gone
def next_overview(self, now: str) -> str | None                # oldest queued row of a published image whose not_before is NULL or <= now
def next_overview_time(self, now: str) -> str | None           # earliest not_before > now among those rows
def start_overview(self, image_id: str, job_key: str | None) -> bool   # queued -> writing, attempts + 1
def finish_overview(self, image_id: str, *, labels_key: str, markdown: str, blocks_json: str,
                    sources_json: str, model: str, web_search: bool, written_at: str) -> bool
def fail_overview(self, image_id: str, code: str) -> bool      # -> failed
def retry_overview(self, image_id: str, not_before: str | None) -> bool   # -> queued, attempts kept
def release_overview(self, image_id: str) -> bool              # writing -> queued, attempts - 1 (never below 0)
def drop_overview_job(self, image_id: str) -> None             # has a text: -> ready, failure NULL; none: the row is deleted
def writing_overviews(self) -> list[OverviewRow]
def images_missing_overview(self) -> list[ImageRecord]         # published, solved, exported; no row, or no text and state "failed"; oldest created_at first
```

  `queue_overview` sets `state = 'queued'`, `queued_at = at`, `attempts = 0`,
  `failure = NULL`, `not_before = NULL` and leaves the text columns and `job_key` alone.
  `finish_overview` sets `state = 'ready'`, `attempts = 0`, `failure = NULL` and only acts on
  a row in `writing`. Each `bool` is whether a row changed.

- [ ] **Step 1: Write the failing tests** in `backend/tests/test_ai_overviews_db.py`, with a
  `db` fixture like `tests/test_tile_worker.py`'s and images from `publish_exported`:

```python
def test_a_database_at_schema_11_gains_the_table_and_the_column(settings):
    # build at SCHEMA_VERSION, DROP TABLE ai_overviews, ALTER TABLE images DROP COLUMN
    # exported_labels_json, PRAGMA user_version = 11, then db.init()
    assert version == SCHEMA_VERSION == 12
    assert db.get_overview("img-1") is None and db.queue_overview("img-1", T0)

def test_queueing_twice_is_one_job(db):
    assert db.queue_overview("img-1", T0) is True
    assert db.queue_overview("img-1", T1) is False
    assert db.start_overview("img-1", "k1") and db.queue_overview("img-1", T1) is False  # writing

def test_queueing_an_unknown_image_changes_nothing(db):
    assert db.queue_overview("nope", T0) is False

def test_the_queue_is_oldest_first_and_passes_over_unpublished_and_waiting_rows(db):
    # img-1 queued at T0 then unpublished; img-2 queued at T1 with not_before T3; img-3 at T2
    assert db.next_overview(T2) == "img-3"
    assert db.next_overview_time(T2) == T3
    assert db.next_overview(T3) == "img-2"

def test_a_new_job_keeps_the_text_until_the_next_one_lands(db):
    # queue, start, finish(markdown="old"); queue again, start, fail_overview(.., "refused")
    row = db.get_overview("img-1")
    assert (row.state, row.failure, row.markdown, row.has_text) == ("failed", "refused", "old", True)

def test_finish_only_lands_on_a_row_being_written(db):
    assert db.finish_overview("img-1", **TEXT) is False      # no row at all
    # and False again for a row that is queued, not writing

def test_release_gives_the_attempt_back_and_retry_keeps_it(db): ...
    # start -> attempts 1; release -> ("queued", 0); start, retry_overview(.., T3) -> ("queued", 1, T3)

def test_dropping_a_job_keeps_a_text_and_removes_an_empty_row(db): ...

def test_deleting_the_image_deletes_its_overview(db):
    db.delete_image("img-1"); assert db.get_overview("img-1") is None

def test_missing_lists_published_exported_photos_without_a_text_or_a_job(db):
    # img-1 no row; img-2 ready with text; img-3 queued; img-4 failed without text; img-5 unpublished
    assert [r.id for r in db.images_missing_overview()] == ["img-1", "img-4"]

def test_overviews_of_leaves_the_text_bodies_out(db):
    assert db.overviews_of(["img-1"])["img-1"].markdown is None
    assert db.overviews_of(["img-1"])["img-1"].has_text
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd backend && .venv/bin/pytest tests/test_ai_overviews_db.py -q`
Expected: FAIL (`AttributeError: 'Database' object has no attribute 'queue_overview'`)

- [ ] **Step 3: Implement.** In `db.py`: `SCHEMA_VERSION = 12`; `_AI_OVERVIEWS_TABLE` with
  `image_id TEXT PRIMARY KEY REFERENCES images (id) ON DELETE CASCADE`, `state TEXT NOT NULL`,
  `attempts INTEGER NOT NULL DEFAULT 0`, `web_search INTEGER` and the other columns `TEXT`;
  an index on `(state, queued_at)`; `MIGRATIONS[12] = ("ALTER TABLE images ADD COLUMN
  exported_labels_json TEXT", _AI_OVERVIEWS_TABLE, _AI_OVERVIEWS_INDEX)`; the same column and
  table in `SCHEMA`. State changes are single `UPDATE … WHERE image_id = ? AND state = ?`
  statements, so a hook and the worker cannot both win.

- [ ] **Step 4: Run the tests**

Run: `cd backend && .venv/bin/pytest tests/test_ai_overviews_db.py tests/test_db.py tests/test_collection_reindex.py -q`
Expected: PASS

- [ ] **Step 5: Commit** `feat: store AI overviews and their jobs (#385, schema 12)`

---

### Task 2: Charging a response that was cut off

**Files:**
- Modify: `backend/app/ai/budget.py`, `backend/app/db.py`
- Test: `backend/tests/test_ai_budget.py`

**Interfaces:**
- Produces: `Database.dearest_ai_usage() -> float | None` (`MAX(cost_usd)` over rows with
  `estimated = 0`; None when there are none).
- Produces: `budget.ESTIMATE_FALLBACK_USD = 1.0` and

```python
def record(db, *, image_id: str | None, model: str, usage: Usage, completed: bool,
           now: datetime, exact: bool = True) -> float
```

  With `exact=False` the cost is `max(TABLE.cost_usd(model, usage), db.dearest_ai_usage() or
  ESTIMATE_FALLBACK_USD)` and the row is stored with `estimated=True`.
- Produces: `budget.likely_cost_usd(settings: Settings, db: Database, now: datetime) -> float`:
  the month's `average_usd` when there is one; otherwise `TRIAL_SONNET_USD[web_search]`
  (`{True: 0.28, False: 0.03}`) scaled by the chosen model's output rate over
  `claude-sonnet-5-6`'s in `TABLE`.

- [ ] **Step 1: Write the failing tests**

```python
def test_a_cut_off_response_is_charged_the_dearest_exact_one(db):
    record(db, image_id="a", model=SONNET, usage=Usage(input_tokens=100_000, output_tokens=2_000), completed=True, now=DEC)  # $0.22
    cost = record(db, image_id="b", model=SONNET, usage=Usage(input_tokens=2_000), completed=False, now=DEC, exact=False)
    assert cost == pytest.approx(0.22)
    assert db_rows(db)[-1]["estimated"] == 1

def test_with_nothing_on_the_books_a_cut_off_response_costs_a_dollar(db):
    assert record(db, ..., usage=Usage(), completed=False, now=DEC, exact=False) == 1.0

def test_an_estimate_never_feeds_the_next_estimate(db):
    # two cut-offs in a row with no exact row: both cost 1.0, not more

def test_a_floor_dearer_than_the_estimate_is_charged_as_it_is(db):
    # exact row of $0.01; floor Usage(input_tokens=1_000_000) on SONNET -> $2.00

def test_the_likely_cost_is_the_months_average_or_the_trials_figure(db, settings):
    assert likely_cost_usd(settings, db, DEC) == pytest.approx(0.28)          # search on, Sonnet
    # with ai_overview_web_search False -> 0.03; with an average on the books -> that average
```

- [ ] **Step 2: Run** `cd backend && .venv/bin/pytest tests/test_ai_budget.py -q` — Expected: FAIL
  (`record() got an unexpected keyword argument 'exact'`)
- [ ] **Step 3: Implement** as the Interfaces block says.
- [ ] **Step 4: Run** the same command — Expected: PASS
- [ ] **Step 5: Commit** `feat: charge a cut-off Claude response an estimate (#385)`

---

### Task 3: What an overview is written from — the labels as exported

**Files:**
- Modify: `backend/app/ai/facts.py`, `backend/app/api/images.py` (`export_image`)
- Test: `backend/tests/test_ai_facts.py`, `backend/tests/test_api.py` (or the file that
  already tests `POST /export`)

**Interfaces:**
- Produces, in `facts.py`:

```python
def facts_json(facts: Sequence[LabelFact]) -> str                    # a JSON list of LabelFact
def drawn_facts(db: Database, rec: ImageRecord) -> list[LabelFact] | None
```

  `drawn_facts` returns the labels as the export drew them: parsed from
  `rec.exported_labels_json` when it is set; otherwise (an export from before schema 12)
  `label_facts(...)` of the current annotations when `db.annotations_hash(rec.id) ==
  rec.exported_hash`. **None** means "not known: export again" (never exported, the document
  changed since, or the stored list does not parse, which is logged). `[]` means no enabled
  label.
- `export_image` writes `exported_labels_json` in the same `db.update_image` call that stamps
  `exported_at` and `exported_hash`, from the `ann` and `objects` it rendered.

- [ ] **Step 1: Write the failing tests**

```python
def test_an_export_stores_the_labels_it_drew(client, ...):
    # export, then switch one label off through PUT /annotations without exporting
    rec = db.get_image(image_id)
    assert [f.name for f in drawn_facts(db, rec)] == names_before   # as drawn, not as edited

def test_an_old_export_uses_the_current_labels_while_they_still_match(db, settings): ...
    # exported_labels_json NULL, annotations hash == exported_hash -> the current facts

def test_an_old_export_whose_labels_changed_since_is_not_known(db, settings):
    assert drawn_facts(db, rec) is None

def test_a_stored_list_that_does_not_parse_is_not_known_and_is_logged(db, settings, caplog): ...

def test_an_export_with_no_enabled_label_is_an_empty_list(db, settings):
    assert drawn_facts(db, rec) == []
```

- [ ] **Step 2: Run** `cd backend && .venv/bin/pytest tests/test_ai_facts.py -q` — Expected: FAIL
  (`ImportError: cannot import name 'drawn_facts'`)
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `cd backend && .venv/bin/pytest tests/test_ai_facts.py tests/test_api.py -q` — Expected: PASS
- [ ] **Step 5: Commit** `feat: an export keeps the label list it drew (#385)`

---

### Task 4: `OverviewWorker` — one run and how it ends

**Files:**
- Create: `backend/app/ai/overview_worker.py`
- Modify: `backend/tests/ai_helpers.py`, `backend/tests/conftest.py`
- Test: `backend/tests/test_ai_overview_worker.py` (new)

**Interfaces:**
- Consumes: Task 1's `Database` methods; Task 2's `budget.record(..., exact=)` and
  `budget.under_budget`; Task 3's `drawn_facts`; from part 2 `OverviewWriter`, `WriteRequest`,
  `Written`, `OverviewFailure` (`.code`, `.account`, `.partial`, `.partial_exact`),
  `FAILURE_SENTENCES`, `labels_key`.
- Produces, in `overview_worker.py`:

```python
RETRY_DELAY_SECONDS: float = 300    # read when the retry is scheduled
MAX_ATTEMPTS = 2
NEEDS_EXPORT = "needs_export"
SENTENCES: dict[str, str]           # FAILURE_SENTENCES plus needs_export: "Export this image again to write its overview."
HELD_SENTENCES = {
    "off": "AI overviews are switched off.",
    "gallery_off": "Waiting for the public gallery to be switched on.",
    "budget": "Waiting for next month's budget.",
}                                    # an account pause uses SENTENCES[code]

def sentence(code: str | None) -> str   # an unknown or missing code -> SENTENCES["other"]

class OverviewWorker:
    def __init__(self, db: Database, settings: SettingsSource | Settings, writer: OverviewWriter,
                 *, now: Callable[[], datetime] = lambda: datetime.now(UTC)) -> None
    @property
    def settings(self) -> Settings
    def held(self) -> str | None            # "off" | "gallery_off" | an account failure code | "budget" | None, checked in that order
    @property
    def notice(self) -> str | None          # the account failure's sentence while the queue is paused for one
    async def process(self, image_id: str) -> bool   # one run; whether the row moved
```

- Produces, in `tests/ai_helpers.py`: `FakeWriter(*results: Written | BaseException,
  usages: Sequence[tuple[Usage, bool, bool]] = ((Usage(input_tokens=1000, output_tokens=500),
  True, True),))` with `.requests: list[WriteRequest]`; `write()` reports each `(usage,
  completed, exact)` through `on_usage` with the request's model, then returns or raises the
  next result; an optional `gate: asyncio.Event` it awaits first. And `written(markdown="##
  M 45\n\nText.") -> Written`. In `conftest.py`: `make_overview_worker(settings, db, writer,
  now=...) -> OverviewWorker`.

**What `process` does, in order:**

1. Read the image. Gone, or not published: return False (the row is left as it is).
2. `facts = drawn_facts(db, rec)`. `None` → `fail_overview(id, "needs_export")`, return True.
   `[]` → `drop_overview_job(id)`, return True.
3. Read `render_dir(settings, id) / "annotated_preview.jpg"` in a thread. Missing →
   `needs_export`, as above.
4. `key = labels_key(facts)`; `start_overview(id, key)`; False → return False.
5. `writer.write(WriteRequest(api_key, model, web_search, picture, facts, rec.calibration),
   on_usage)`, where `on_usage(model, usage, completed, exact)` calls `budget.record(db,
   image_id=id, model=model, usage=usage, completed=completed, exact=exact, now=self._now())`.
6. **Written:** `finish_overview(...)` with `blocks_json` and `sources_json` as JSON lists of
   the parsed models' dumps and `written_at = utcnow_iso()`-style from `self._now()`. Then
   read the image again: when it is still published and `drawn_facts` now gives a non-empty
   list with another key, `queue_overview` it.
7. **`OverviewFailure`:** when `partial` is set, `budget.record` it with `completed=False,
   exact=failure.partial_exact`. Then: `.account` → remember the code as the pause and
   `release_overview`; `code == "timed_out"` or `attempts >= MAX_ATTEMPTS` →
   `fail_overview(id, code)`; otherwise `retry_overview(id, now + RETRY_DELAY_SECONDS)`.
8. **`asyncio.CancelledError`:** `release_overview(id)`, re-raise. (The writer has already
   reported what the response used.)
9. **Any other exception:** `log.exception` with the image id, then as a failure with code
   `"other"` in step 7.

- [ ] **Step 1: Write the failing tests** in `backend/tests/test_ai_overview_worker.py`.
  Settings come from `dataclasses.replace(settings, anthropic_api_key="k",
  ai_overview_enabled=True)`; each test publishes with `publish_exported`, stores
  `exported_labels_json` with `facts_json([...])`, queues, and awaits `worker.process` through
  `asyncio.run`.

```python
def test_a_run_stores_the_text_and_puts_its_cost_on_the_books(settings, db):
    row = db.get_overview("img-1")
    assert (row.state, row.attempts, row.failure) == ("ready", 0, None)
    assert row.labels_key == row.job_key == labels_key(FACTS)
    assert json.loads(row.blocks_json)[0]["type"] == "heading"
    assert month_usage(db, NOW) == MonthUsage(pytest.approx(COST), 1)
    assert writer.requests[0].facts == FACTS and writer.requests[0].picture.startswith(b"\xff\xd8")

def test_a_first_failure_waits_for_its_retry_and_a_second_gives_up(settings, db, monkeypatch):
    # FakeWriter(OverviewFailure("rate_limited"), OverviewFailure("rate_limited"))
    assert (row.state, row.attempts, row.not_before) == ("queued", 1, stamp(NOW + 300 s))
    # second process -> ("failed", "rate_limited")

def test_a_run_that_timed_out_is_not_tried_again(settings, db):
    assert (row.state, row.failure) == ("failed", "timed_out")

def test_the_usage_of_a_response_that_died_is_charged_as_an_estimate(settings, db):
    # OverviewFailure("unreachable", Usage(input_tokens=2000)), usages=()
    assert ai_usage_rows(db) == [{"estimated": 1, "completed": 0, "cost_usd": 1.0, ...}]

def test_a_whole_response_that_arrived_before_the_failure_is_charged_exactly(settings, db):
    # OverviewFailure("timed_out", Usage(100_000, output_tokens=2_000), partial_exact=True) -> estimated 0

def test_an_account_failure_pauses_the_queue_and_costs_the_photo_no_attempt(settings, db):
    # OverviewFailure("no_credits")
    assert (row.state, row.attempts) == ("queued", 0)
    assert worker.held() == "no_credits" and worker.notice == FAILURE_SENTENCES["no_credits"]

def test_an_unexpected_error_in_the_run_is_a_failure_with_a_fixed_code(settings, db, caplog):
    # FakeWriter(RuntimeError("boom: /srv/data")) twice -> ("failed", "other"); "boom" not in the row

def test_a_cancelled_run_goes_back_to_the_queue_with_its_attempt(settings, db):
    # gate never set; cancel the task
    assert (row.state, row.attempts) == ("queued", 0)

def test_an_image_deleted_during_the_run_leaves_no_row_and_keeps_its_cost(settings, db):   # Review Focus 2
    # the fake's gate lets the test delete the image mid-run
    assert db.get_overview("img-1") is None and month_usage(db, NOW).spend_usd > 0

def test_an_image_unpublished_during_the_run_keeps_the_text(settings, db):                 # Review Focus 2
    assert db.get_overview("img-1").state == "ready"

def test_labels_exported_during_the_run_queue_another(settings, db):                       # Review Focus 3
    assert (row.state, row.labels_key, row.markdown) == ("queued", labels_key(FACTS), MARKDOWN)

def test_a_failed_replacement_leaves_the_old_text_readable(settings, db):
    assert (row.state, row.markdown) == ("failed", "old")

def test_an_old_export_whose_labels_changed_fails_asking_for_an_export(settings, db):
    assert (row.state, row.failure) == ("failed", "needs_export") and writer.requests == []

def test_a_photo_with_no_enabled_label_drops_its_job_without_a_call(settings, db):
    assert db.get_overview("img-1") is None and writer.requests == []

def test_an_unpublished_or_unknown_image_is_left_alone(settings, db):
    assert asyncio.run(worker.process("nope")) is False
```

- [ ] **Step 2: Run** `cd backend && .venv/bin/pytest tests/test_ai_overview_worker.py -q` —
  Expected: FAIL (`ModuleNotFoundError: No module named 'app.ai.overview_worker'`)
- [ ] **Step 3: Implement** `process`, `held`, `notice`, `sentence` and the constants. `held`
  reads `settings.ai_overview_on`, `settings.public_gallery_enabled`, the pause, then
  `budget.under_budget(settings, db, now)`.
- [ ] **Step 4: Run** the same command — Expected: PASS
- [ ] **Step 5: Commit** `feat: the worker's run that writes one AI overview (#385)`

---

### Task 5: `OverviewWorker` — the queue loop, and the app wiring

**Files:**
- Modify: `backend/app/ai/overview_worker.py`, `backend/app/main.py`,
  `backend/app/api/deps.py`, `backend/tests/conftest.py`
- Test: `backend/tests/test_ai_overview_worker.py`

**Interfaces:**
- Produces, on `OverviewWorker`:

```python
LOOK_SECONDS: float = 3600           # module constant; read at each nap
async def start(self) -> None        # settle rows left "writing", then start the task
async def stop(self) -> None         # cancel and await the task; safe to call twice
def wake(self, *, clear_pause: bool = True) -> None
async def step(self) -> bool         # one pass: False when held, nothing is due, or the row did not move
```

- `start()` for each `db.writing_overviews()` row: `budget.record(db, image_id=…,
  model=settings.ai_overview_model, usage=Usage(), completed=False, exact=False, now=…)`,
  then `fail_overview(id, "other")` when `attempts >= MAX_ATTEMPTS`, else
  `retry_overview(id, None)`. A failure here is logged and the task still starts.
- The loop: clear the wake event, `step()`, and when it returned False wait for the event or
  for `min(LOOK_SECONDS, seconds until db.next_overview_time(now), seconds until the next UTC
  month)`, at least 1 s. A wait that ended by timeout clears the account pause ("its hourly
  look"). An exception from `step()` is logged and counts as False.
- `create_app(..., overview_writer: OverviewWriter | None = None)` builds
  `OverviewWorker(db, source, overview_writer or ClaudeWriter())`, starts it after
  `tile_worker`, stops it before `tile_worker`, and sets `app.state.ai_worker`.
  `deps.AiWorkerDep`. `conftest.make_client(settings, solver_factory, overview_writer=None)`.

- [ ] **Step 1: Write the failing tests**

```python
def test_the_queue_is_worked_oldest_first_one_at_a_time(settings, db): ...
    # three queued rows; after `await worker.step()` x3 the writer saw them in queue order

def test_nothing_is_written_while_the_feature_is_off_the_gallery_is_off_or_the_budget_is_spent(settings, db):
    # one case each; step() is False, the row stays "queued", writer.requests == []

def test_the_budget_stops_the_queue_after_the_overview_that_passed_it(settings, db):
    # budget 0.01, two rows; first step True, second False; one row ready, one queued

def test_a_new_month_lets_the_waiting_ones_through(settings, db):
    # spend in December reaches the budget; with now() moved to 1 January step() is True

def test_a_paused_queue_resumes_when_woken(settings, db):
    # no_credits pauses; wake() -> held() is None -> step() True

def test_a_row_left_writing_by_a_killed_process_is_charged_and_queued_again(settings, db):   # Review Focus 1
    # row forced to ("writing", attempts 1); await worker.start(); await worker.stop()
    assert estimated_rows(db) == 1 and db.get_overview("img-1").state in ("queued", "ready")

def test_a_row_killed_on_its_last_attempt_is_given_up(settings, db):                          # Review Focus 1
    # ("writing", attempts 2) -> ("failed", "other")

def test_a_row_the_run_cannot_move_does_not_spin_the_loop(settings, db, monkeypatch):         # Review Focus 5
    # process patched to return False and count calls; LOOK_SECONDS patched to 0.05;
    # after 0.2 s the count is below 10

def test_stop_ends_the_worker_mid_run_and_can_be_called_twice(settings, db): ...
    # a gated FakeWriter; after stop() the row is ("queued", attempts 0)

def test_the_app_starts_and_stops_the_worker(settings, fake_solver):
    with make_client(settings, lambda: fake_solver, overview_writer=FakeWriter()) as c:
        assert isinstance(c.app.state.ai_worker, OverviewWorker)
```

- [ ] **Step 2: Run** `cd backend && .venv/bin/pytest tests/test_ai_overview_worker.py -q` —
  Expected: FAIL (`AttributeError: 'OverviewWorker' object has no attribute 'step'`)
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `cd backend && .venv/bin/pytest tests/test_ai_overview_worker.py tests/test_api.py -q` — Expected: PASS
- [ ] **Step 5: Commit** `feat: the AI overview queue runs with the app (#385)`

---

### Task 6: The owner's side — hooks, payloads and routes

**Files:**
- Create: `backend/app/ai/view.py`
- Modify: `backend/app/ai/overview_worker.py`, `backend/app/models.py`,
  `backend/app/api/images.py`, `backend/app/api/ai.py`, `backend/app/api/config.py`
- Test: `backend/tests/test_ai_overview_api.py` (new), `backend/tests/test_ai_overview_worker.py`

**Interfaces:**
- Produces, on `OverviewWorker`:

```python
class Refused(Exception):            # .sentence: what the owner is told (409)
def on_published(self, rec: ImageRecord) -> bool     # a publish, or an export of a published image
def request(self, image_id: str) -> None             # the owner asks; raises Refused
def missing(self) -> list[str]                       # ids from images_missing_overview() whose drawn_facts is a non-empty list
def queue_missing(self) -> int
```

  `on_published` queues only when the feature is on, the image is published, and its key
  (`labels_key(drawn_facts)`) has neither a text (`row.labels_key`) nor a failed attempt
  (`row.state == "failed" and row.job_key == key`); with `drawn_facts` None it queues only
  when there is no row at all; with `[]` never. It then calls `wake(clear_pause=False)`.
  `request` refuses, in this order, with: `HELD_SENTENCES["off"]`; "Publish the image before
  writing its overview."; `SENTENCES["needs_export"]` (no export, or `drawn_facts` None);
  "This image has no labels to write about."; "This month's AI overview budget is spent."
  Otherwise it queues and calls `wake()`. A photo already queued or being written is not an
  error.
- Produces, in `models.py`:

```python
class ImageOverview(BaseModel):
    state: Literal["none", "queued", "writing", "ready", "failed"]
    failure: str | None = None       # the sentence, while failed
    waiting: str | None = None       # why a queued one is not being written now
class AiMissingOut(BaseModel): count: int; estimated_usd: float
class AiQueuedOut(BaseModel): queued: int
class AiStatusOut(BaseModel): notice: str | None
```

  `ImageOut.overview: ImageOverview | None = None`.
- Produces, in `view.py`:
  `owner_view(row: OverviewRow | None, held: str | None) -> ImageOverview`. `waiting` is set
  only for a `queued` row while `held` is not None (`HELD_SENTENCES[held]`, or
  `sentence(held)` for an account code).
- Routes: `POST /api/images/{image_id}/overview` → `ImageOut` (404 unknown; 409 with
  `Refused.sentence`). `GET /api/ai/missing` → `AiMissingOut(count=len(missing),
  estimated_usd=count * likely_cost_usd(...))`. `POST /api/ai/missing` → `AiQueuedOut` (409
  with `HELD_SENTENCES["off"]` while the feature is off). `GET /api/ai/status` → `AiStatusOut`.
- Hooks: `set_published` calls `ai_worker.on_published(rec)` after a change to published;
  `export_image` calls it for `after` when published; `put_config` calls `ai_worker.wake()`
  whenever the write landed and the file still parses. Deleting needs no hook.
- Payload: `ImageOut.overview` is None while the feature is off or the image is not
  published; `list_images` reads `db.overviews_of(ids)` once per page and `held()` once.

- [ ] **Step 1: Write the failing tests** in `backend/tests/test_ai_overview_api.py`, with a
  client built by `make_client(..., overview_writer=FakeWriter(...))` on settings with the
  feature on, and images seeded by `publish_exported` plus `exported_labels_json`:

```python
def test_publishing_queues_an_overview_and_it_is_written(...):
    # PUT published true; poll GET /api/images/{id} until overview.state == "ready"

def test_with_the_feature_off_publishing_queues_nothing_and_the_payload_has_no_overview(...):
    assert body["overview"] is None and db.get_overview(id) is None

def test_switching_the_feature_on_writes_nothing_for_photos_already_published(...):
    # PUT /api/config ai_overview_enabled true -> still no row

def test_a_re_export_with_the_same_labels_queues_nothing_and_with_new_ones_queues_one(...)

def test_publishing_again_does_not_retry_a_failure_of_the_same_labels(...):               # the job_key ruling
    # failed "refused"; unpublish, publish -> still failed, writer called no more

def test_a_publish_while_it_is_being_written_is_one_run(...):                              # Review Focus 4
    # gated FakeWriter; POST overview and PUT published during the run; len(writer.requests) == 1

def test_retry_queues_a_failed_one_again(...):
    # POST /api/images/{id}/overview -> 200, overview.state in ("queued", "writing", "ready")

@pytest.mark.parametrize(...)   # feature off; unpublished; old export with changed labels; no labels; budget spent
def test_the_owners_request_is_refused_with_a_sentence(...):
    assert resp.status_code == 409 and resp.json()["detail"] == sentence

def test_a_failed_overview_reads_as_its_sentence_never_its_code(...):
    assert body["overview"] == {"state": "failed", "failure": FAILURE_SENTENCES["refused"], "waiting": None}

def test_a_queued_one_says_what_it_is_waiting_for(...):
    # budget spent -> {"state": "queued", "failure": None, "waiting": "Waiting for next month's budget."}

def test_missing_counts_what_has_no_overview_and_names_the_likely_cost(...):
    assert client.get("/api/ai/missing").json() == {"count": 2, "estimated_usd": pytest.approx(0.56)}
    assert client.post("/api/ai/missing").json() == {"queued": 2}
    assert client.get("/api/ai/missing").json()["count"] == 0

def test_status_carries_the_account_notice_while_the_queue_is_paused(...)
def test_saving_the_config_lets_a_paused_queue_try_again(...)

@pytest.mark.parametrize("method, path", [("post", "/api/images/img-1/overview"), ("get", "/api/ai/missing"),
                                          ("post", "/api/ai/missing"), ("get", "/api/ai/status")])
def test_the_owner_routes_need_a_session(anon_client, method, path):
    assert getattr(anon_client, method)(path).status_code == 401
```

- [ ] **Step 2: Run** `cd backend && .venv/bin/pytest tests/test_ai_overview_api.py -q` —
  Expected: FAIL (404 on `/api/ai/missing`; `KeyError: 'overview'`)
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `cd backend && .venv/bin/pytest tests/test_ai_overview_api.py tests/test_ai_overview_worker.py tests/test_api.py tests/test_config_api.py tests/test_images_gallery_copies.py -q` — Expected: PASS
- [ ] **Step 5: Commit** `feat: publish and export queue AI overviews; the owner's routes (#385)`

---

### Task 7: The visitor's side — read-only

**Files:**
- Modify: `backend/app/ai/view.py`, `backend/app/models.py`, `backend/app/api/gallery.py`
- Test: `backend/tests/test_ai_overview_gallery.py` (new)

**Interfaces:**
- Produces, in `view.py`:

```python
PublicOverview = Literal["ready", "writing", "none"]
def public_state(row: OverviewRow | None, settings: Settings, *, signed_in: bool) -> PublicOverview
```

  `"none"` while `not settings.ai_overview_on`, or `settings.ai_overview_signed_in_only and
  not signed_in`, or there is no row. Otherwise `"ready"` when the row has a text (whatever
  its job state), `"writing"` when it has none and its state is `writing`, else `"none"`.
- Produces, in `models.py`: `GalleryItem.overview: PublicOverview = "none"` and

```python
class OverviewOut(BaseModel):
    state: Literal["ready", "writing"]
    blocks: list[Block] | None = None
    sources: list[Source] | None = None
    written_at: str | None = None
    model: str | None = None
```

- `gallery_item(rec, zoom, settings, overview: PublicOverview = "none")`. `list_gallery`
  (one `db.overviews_of` per page) and `get_gallery_item` pass it; `seo.py` keeps the default.
- `GET` and `HEAD /api/gallery/{image_id}/overview` → `OverviewOut`, under the router's gate
  and `_visible`; 404 (`NOT_FOUND`) when `public_state` is `"none"`. A stored `blocks_json` or
  `sources_json` that no longer parses is logged and answered 404, not 500.
- `signed_in` is `is_authenticated(request, settings)`.

- [ ] **Step 1: Write the failing tests**

```python
def test_a_visitor_reads_a_ready_overview(anon_client, ...):
    body = anon_client.get("/api/gallery/img-1/overview").json()
    assert body["state"] == "ready" and body["blocks"][0]["type"] == "heading"
    assert set(body) == {"state", "blocks", "sources", "written_at", "model"}   # no markdown, no labels_key, no cost
    assert anon_client.get("/api/gallery/img-1").json()["overview"] == "ready"

def test_while_it_is_written_the_state_is_writing_and_there_is_no_text(...)
def test_a_queued_one_without_a_text_is_none_and_404(...)
def test_a_failed_or_queued_replacement_still_serves_the_old_text(...)

@pytest.mark.parametrize(...)   # feature off; signed-in only as a visitor; gallery off; unpublished; unknown id
def test_the_overview_is_not_there(...):
    assert resp.status_code == 404 and resp.json() == {"detail": "Image not found."}

def test_signed_in_only_serves_the_owner(client, ...):
    assert client.get("/api/gallery/img-1/overview").status_code == 200

def test_the_list_carries_each_items_state(anon_client, ...)

def test_no_public_route_writes(anon_client, ...):
    for method in ("post", "put", "delete", "patch"):
        assert getattr(anon_client, method)("/api/gallery/img-1/overview").status_code == 405
    assert writer.requests == []

def test_an_unreadable_stored_text_is_404_and_logged(...)
```

- [ ] **Step 2: Run** `cd backend && .venv/bin/pytest tests/test_ai_overview_gallery.py -q` —
  Expected: FAIL (404 where 200 is expected; `KeyError: 'overview'`)
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `cd backend && .venv/bin/pytest tests/test_ai_overview_gallery.py tests/test_gallery.py tests/test_gallery_off.py tests/test_seo.py -q` — Expected: PASS
- [ ] **Step 5: Commit** `feat: visitors read a photo's AI overview (#385)`

---

### Task 8: Documents, and the whole suite

**Files:**
- Modify: `docs/SPEC.md` (§ 7: `ai_overviews`, `images.exported_labels_json`, schema 12, the
  worker's rules; § 8: the five routes, `GalleryItem.overview`, `ImageOut.overview`),
  `docs/superpowers/specs/2026-12-22-ai-overview-design.md` (the "Rulings made while planning"
  above, each marked as the builder's call; "Storage (schema 11 → 12)"; six parts),
  `docs/INSTALL.md` (the upgrade runs an additive migration to schema 12; with the feature on
  and a key saved, each publish now sends the annotated preview and label list to Anthropic
  and spends from the monthly budget; nothing is written while the public gallery is off).

- [ ] **Step 1:** Write the three documents' changes.
- [ ] **Step 2: Run** `make lint test` from the repo root — Expected: ruff, mypy, eslint and
  tsc clean; pytest and vitest pass.
- [ ] **Step 3: Run** `make e2e` — Expected: PASS (the feature is off in `frontend/e2e/app.env`,
  so this only shows that the new worker and payload fields break nothing).
- [ ] **Step 4: Commit** `docs: the AI overview worker, storage and routes (#385)`

---

### Task 9: One real run, on a scratch data directory (needs the owner's go: about $0.30)

Not committed. This is the first time the worker, the writer and Anthropic meet.

- [ ] **Step 1:** Ask the owner before spending. Without a yes, skip this task and say in the
  hand-off that the path is untested against the real API.
- [ ] **Step 2:** Build a scratch data directory under the session scratchpad: a consistent
  copy of the dev database (`sqlite3` `.backup`, read-only on `data/`) and the `images/` and
  `renders/` folders of one published image, with a fresh `config.json` (`ASTROCAPTION_PASSWORD`
  for a throwaway password, `ai_overview_enabled: true`, a $1 budget). Nothing under `data/`
  is changed.
- [ ] **Step 3:** Start uvicorn on port 8011 on that directory with `ANTHROPIC_API_KEY` read
  from `~/.anthropic-key` into the environment (never printed). Sign in, export the image
  again (so the label list is stored), unpublish and publish it.
- [ ] **Step 4:** Poll `GET /api/images/{id}` until `overview.state` is `ready` or `failed`.
  Expected: `ready` within about two minutes; `GET /api/gallery/{id}/overview` signed out
  returns blocks and sources, every link on a trusted site; `GET /api/config` shows the
  month's spend equal to the sum of the `ai_usage` rows.
- [ ] **Step 5:** Stop the server. Report the cost, the time and the state to the owner.
