# Gallery Copy Status, Backend (PR 1 of 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The server knows, per published image, whether its gallery copies are ready, being made or failed and what visitors get meanwhile; it retries a failure once, and the owner's API reports it and offers a retry (#333).

**Architecture:** What visitors lack (`effect`) is read from disk by one pure function. Whether work is under way or has failed is the tile worker's in-memory knowledge. The worker joins the two into `GalleryCopies`, which every owner route returning an `ImageOut` fills in. No schema change, no dependency.

**Tech Stack:** Python 3.13+, FastAPI, Pydantic, asyncio, pytest (`backend/tests`, run from `backend/` with `.venv/bin/pytest`).

**Spec:** `docs/superpowers/specs/2026-12-11-gallery-copy-status-design.md`. This plan covers its backend; the Images page (PR 2) gets its own plan once this is merged.

## Global Constraints

- No exception text, file path or traceback in any API response (CLAUDE.md hard rule). Tracebacks go to the log, as today.
- Nothing here appears on, or changes, the public `/api/gallery` routes. The new routes are owner-only, under the existing session guard.
- What visitors are served does not change, with one exception the spec names: an image whose stamped preview *files* are gone is no longer listable.
- No database schema change; failures live in the worker's memory.
- `RETRY_DELAY_SECONDS = 60` (module constant in `tile_worker.py`); exactly one automatic retry.
- Exact values: states `ok`, `preparing`, `failed`; effects `hidden`, `outdated`, `no_zoom`, `no_download`, `no_plain_zoom`, first that applies in that order; list filter `gallery=not_ready`; routes `POST /api/images/{id}/gallery-retry`, `GET /api/images/gallery-problems`, `POST /api/images/gallery-retry`.
- Type hints everywhere, Pydantic models for every response, ruff + mypy clean.
- Commits: one conventional commit per task on `feat/333-gallery-copy-status`, staged by path. Push and PR at the end; no merge without the owner's go. Nothing in this PR is visible in the UI, so there is no browser smoke test; the owner is told so.

## Review Focus

1. **A failure whose message holds a server path** (`OSError(28, 'No space left', '/data/renders/…')`): no response body contains the path or the message. → Task 4.
2. **Both of an image's queue stages failing in one pass** (stamped previews, then full size): one attempt, not two; the automatic retry still happens. → Task 3.
3. **Settings change under a remembered failure** (watermark switched off while an image is `failed` for its stamped copies): the state follows today's settings, never a stale `failed`. → Task 3.
4. **Unpublish, delete or `stop()` while a retry is waiting:** the timer does nothing afterwards; no error, no queueing after stop. → Task 3.
5. **`gallery=not_ready` when nothing is not ready:** an empty page, not the whole list. → Task 4.

## File Structure

- `backend/app/public_files.py` (modify): a stamped set is whole only with its picture files.
- `backend/app/gallery_copies.py` (create): `applies`, `effect_of`; disk reads only, no worker.
- `backend/app/models.py` (modify): `GalleryCopies`, `GalleryProblems`, `GalleryRetryOut`, `ImageOut.gallery`.
- `backend/app/tile_worker.py` (modify): failure memory, the one retry, what is active, the state.
- `backend/app/db.py` (modify): `ListFilter.ids`.
- `backend/app/api/images.py` (modify): the field on every `ImageOut`, three routes, the filter, the export-failure queue.
- Tests: `tests/test_public_files.py`, `tests/test_gallery.py`, `tests/test_gallery_copies.py` (new), `tests/test_tile_worker.py`, `tests/test_images_gallery_copies.py` (new).
- `docs/SPEC.md`, `docs/INSTALL.md`.

---

### Task 1: A stamped set is whole only with its files

**Files:** Modify `backend/app/public_files.py`; Test `backend/tests/test_public_files.py`, `backend/tests/test_gallery.py`.

**Interfaces:**
- Produces (signatures unchanged, meaning tightened): `previews_exist`, `previews_are_current` are False unless `preview.jpg` **and** `annotated_preview.jpg` are files in `public/previews`; `download_exists`, `download_is_current` are False unless `annotated.jpg` is a file in `public/download`. `public_version` is unchanged (reads `meta.json` only).

- [ ] **Step 1: Failing tests** in `test_public_files.py`, using that file's existing helpers for a stamped image:
  - `test_previews_missing_a_picture_are_neither_there_nor_current`: make previews; delete `public/previews/annotated_preview.jpg`; assert `previews_exist(...) is False` and `previews_are_current(...) is False`; same after restoring it and deleting `preview.jpg`.
  - `test_a_download_missing_its_picture_is_neither_there_nor_current`: likewise for `public/download/annotated.jpg`.
  In `test_gallery.py`: `test_an_image_whose_stamped_preview_was_deleted_is_not_in_the_gallery`: with a watermark on and the image stamped, delete `public/previews/preview.jpg`; `GET /api/gallery` lists nothing and `GET /api/gallery/{id}` is 404.
- [ ] **Step 2:** `.venv/bin/pytest tests/test_public_files.py tests/test_gallery.py -q`. Expected: the three new tests FAIL (the set still reads as present).
- [ ] **Step 3:** Implement: one private helper that takes the set directory and its required file names and returns the source only when `meta.json` is readable and every file `is_file()`; the four public functions use it with module constants `PREVIEW_FILES = ("preview.jpg", "annotated_preview.jpg")` and `DOWNLOAD_FILES = ("annotated.jpg",)`.
- [ ] **Step 4:** Re-run. Expected: PASS, and the rest of both files still pass.
- [ ] **Step 5:** Commit `fix: a stamped set without its picture files is not a set (#343)`.

### Task 2: What visitors lack, read from disk

**Files:** Create `backend/app/gallery_copies.py`; Modify `backend/app/models.py`; Test `backend/tests/test_gallery_copies.py` (new).

**Interfaces:**
- Consumes: Task 1's tightened checks; `annotated_is_current`, `plain_is_current` (`tiles.py`); `active_watermark`, `watermark_blocked` (`watermark.py`); `export_exists` (`storage.py`).
- Produces:
  ```python
  # models.py
  GalleryState = Literal["ok", "preparing", "failed"]
  GalleryEffect = Literal["hidden", "outdated", "no_zoom", "no_download", "no_plain_zoom"]
  class GalleryCopies(BaseModel):
      state: GalleryState
      effect: GalleryEffect | None   # None exactly when state == "ok"
  class GalleryProblems(BaseModel):
      failed: int
      preparing: int
  class GalleryRetryOut(BaseModel):
      queued: int
  # ImageOut gains:  gallery: GalleryCopies | None = None

  # gallery_copies.py
  def applies(settings: Settings, rec: ImageRecord) -> bool
      """Published, with its export files, the public gallery on, the watermark not blocked."""
  def effect_of(settings: Settings, rec: ImageRecord) -> GalleryEffect | None
      """What visitors lack now, the first that applies; None when every wanted part is current.
      Only meaningful when applies() is True."""
  ```
  Order and conditions, from the spec's table: `hidden` (watermark active, `previews_exist` False); `outdated` (watermark active, previews exist, `previews_are_current` False); `no_zoom` (`annotated_is_current` False); `no_download` (watermark active, `download_is_current` False); `no_plain_zoom` (`public_plain_zoom` on, `plain_is_current` False).

- [ ] **Step 1: Failing tests** (`test_gallery_copies.py`), each building its state with a real `TileWorker` run (as `test_tile_worker.py`'s `publish_exported` and `marked` do; move those two helpers to `conftest.py` so both files share them) and then removing or ageing one part:
  - `test_nothing_is_lacking_once_everything_wanted_is_cut`: no watermark, cut → `effect_of` is None; with `public_plain_zoom` on and the plain set removed → `"no_plain_zoom"`.
  - `test_each_effect_in_order`: watermark on and nothing stamped → `"hidden"`; previews made from an older export (export again, do not run the worker) → `"outdated"`; everything current but `tiles/annotated` removed → `"no_zoom"`; only `public/download` removed → `"no_download"`.
  - `test_applies_only_to_what_a_visitor_could_see`: False when unpublished; when `public_gallery_enabled` is False; when the export files are missing; when the watermark is enabled with an empty text. True otherwise.
- [ ] **Step 2:** `.venv/bin/pytest tests/test_gallery_copies.py -q`. Expected: FAIL, module `app.gallery_copies` not found.
- [ ] **Step 3:** Implement the models and the two functions.
- [ ] **Step 4:** Re-run. Expected: PASS.
- [ ] **Step 5:** Commit `feat: what visitors lack of a published image, read from disk (#333)`.

### Task 3: The worker remembers, retries once, and reports

**Files:** Modify `backend/app/tile_worker.py`; Test `backend/tests/test_tile_worker.py`.

**Interfaces:**
- Consumes: `applies`, `effect_of`, `GalleryCopies` (Task 2).
- Produces, on `TileWorker`:
  ```python
  RETRY_DELAY_SECONDS = 60   # module level; read when a retry is scheduled, so tests can shorten it

  def enqueue(self, image_id: str) -> None
      # as today, and now also: forgets a remembered failure, forgets that the image had its
      # automatic retry, cancels a waiting retry. Every outside caller means "start over".
  def forget(self, image_id: str) -> None
      # the same forgetting without queueing: for unpublish and delete.
  def is_preparing(self, image_id: str) -> bool
      # a stage of it is queued, or it is the image being worked on, or its retry is waiting.
  async def gallery_of(self, recs: Sequence[ImageRecord]) -> dict[str, GalleryCopies | None]
      # disk reads for all of recs in one thread hop; then, on the loop, per record:
      #   not applies            -> None
      #   effect is None         -> ok
      #   is_preparing           -> preparing
      #   remembered failure     -> failed
      #   otherwise              -> enqueue(id), preparing      (the spec's queue-on-read)
  async def gallery_one(self, rec: ImageRecord) -> GalleryCopies | None
  async def not_ready(self) -> tuple[list[str], list[str]]
      # (failed ids, preparing ids) among db.published_images(), by gallery_of.
  async def retry_failed(self) -> int
      # enqueue every failed image; how many.
  ```
- Behaviour:
  - A failed attempt (the `except Exception` branches of `_previews` and `_cut_set`, when the image still exists) calls one private `_failed_attempt(image_id)`: if a retry is already waiting for the image, nothing; else if the image has not had its automatic retry, mark that it has and schedule one re-queue after `RETRY_DELAY_SECONDS` (`loop.call_later`, handle kept per image); else remember the failure and log, at ERROR, `tiles: giving up on <id>; retry it from the Images page, or it is tried again at the next export or start`.
  - The scheduled re-queue queues the image's stages **without** the forgetting `enqueue` does.
  - The image being worked on is recorded for the length of its `_run` iteration.
  - When an image's work ends with `effect_of` None, its failure memory and "had its retry" mark are dropped.
  - `stop()` cancels every waiting retry. A retry that fires for an image no longer visible does nothing.

- [ ] **Step 1: Failing tests** in `test_tile_worker.py` (failure injected as `test_a_failing_cut_is_logged_and_the_next_image_is_cut` does; `monkeypatch.setattr(tile_worker, "RETRY_DELAY_SECONDS", 0.01)` unless the test is about the wait):
  - `test_a_failed_cut_is_retried_once_and_then_remembered`: cut fails always; after `drain()`, a short sleep and `drain()` again: the cut was attempted exactly twice; `gallery_one(rec)` is `GalleryCopies(state="failed", effect="no_zoom")`; "giving up on img-1" is logged once.
  - `test_an_image_waiting_for_its_retry_is_preparing`: with the delay left at 60, after the first failure `gallery_one` gives `state="preparing"`; then `stop()` and assert no further attempt was made.
  - `test_a_retry_that_succeeds_leaves_nothing_remembered`: fail once, then succeed: state `ok`, and a later forced failure gets its automatic retry again.
  - `test_previews_and_full_size_failing_in_one_pass_is_one_attempt`: watermark on, `make_previews` fails always: `make_previews` is called from two stages in the first pass, yet the automatic retry still happens and only then is the state `failed` with effect `hidden`.
  - `test_enqueue_from_outside_starts_over`: after `failed`, `enqueue("img-1")` makes it `preparing`, and a failure after that is retried automatically again.
  - `test_a_queued_or_running_image_is_preparing`: queued but worker not started → `preparing`; during a cut held open by an `asyncio.Event` in the patched `cut_tiles` → `preparing`.
  - `test_reading_the_state_queues_what_nothing_else_would`: everything cut; delete `tiles/annotated`; `gallery_one` → `preparing`, and after `drain()` → `ok`. A second read of an image that is `failed` queues nothing (attempt count unchanged).
  - `test_the_state_follows_todays_settings`: watermark on, stamping fails to `failed`/`hidden`; switch the watermark off in the settings source: `gallery_one` is not `failed` (it is `ok` or `preparing` for the clean set).
  - `test_forget_and_stop_silence_a_waiting_retry`: first failure, then `forget("img-1")`: after the delay no second attempt. Likewise an image unpublished in the database before the timer fires: no attempt, no error logged.
  - `test_not_ready_and_retry_failed`: two images, one failing: `not_ready()` is `(["img-1"], [])`; `retry_failed()` returns 1 and `not_ready()` then lists it under preparing.
- [ ] **Step 2:** `.venv/bin/pytest tests/test_tile_worker.py -q`. Expected: the new tests FAIL (`gallery_one` not defined, one attempt only).
- [ ] **Step 3:** Implement as specified.
- [ ] **Step 4:** Re-run the whole file. Expected: PASS, including every existing test. Two existing assertions may need the retry acknowledged (a failing cut is now attempted twice when the worker is left running past the delay); change only the count, never the behaviour under test.
- [ ] **Step 5:** Commit `feat: the tile worker retries a failed cut once and remembers what failed (#333)`.

### Task 4: The owner's API

**Files:** Modify `backend/app/api/images.py`, `backend/app/db.py`; Test `backend/tests/test_images_gallery_copies.py` (new).

**Interfaces:**
- Consumes: `gallery_of`, `gallery_one`, `not_ready`, `retry_failed`, `enqueue`, `forget` (Task 3); the models (Task 2).
- Produces:
  - `image_out(...)` and `_image_out_for(...)` take `gallery: GalleryCopies | None`; **every** route that returns an `ImageOut` or a page of them passes the worker's answer (`gallery_of` once for a page). The upload route passes None (nothing is published yet).
  - `ListFilter.ids: frozenset[str] | None = None`; None means no narrowing, an empty set matches nothing; `_filter_conditions` adds `id IN (…)` (or a false condition for the empty set).
  - `GET /api/images?gallery=not_ready` (`Literal["not_ready"] | None`): `ids` = failed + preparing from `not_ready()`.
  - `GET /api/images/gallery-problems` → `GalleryProblems`.
  - `POST /api/images/gallery-retry` → `GalleryRetryOut`.
  - `POST /api/images/{image_id}/gallery-retry` → `ImageOut`; 404 for an unknown id; 409 `Publish the image first.` when it is not published; otherwise `enqueue` and the fresh state.
  - Unpublish (`PUT …/published` to false) and delete call `forget`.
  - `export_image`: if anything raises after the render began and the image is published, `enqueue` it, then re-raise unchanged.
  - The two fixed paths are declared before `/{image_id}` routes of the same method.

- [ ] **Step 1: Failing tests** (`test_images_gallery_copies.py`, with the `client` fixture; an image is uploaded, solved with the fake solver, exported and published through the API; the app's worker is reached as `client.app.state.tile_worker`, and a cut is made to fail by patching `tile_worker.cut_tiles` as in Task 3):
  - `test_an_unpublished_image_has_no_gallery_state` and `test_a_published_image_reports_its_copies`: `gallery` is null before publishing; after publishing and the worker draining, `{"state": "ok", "effect": null}` on `GET /api/images/{id}` and in `GET /api/images`.
  - `test_a_failed_cut_is_reported_without_its_reason`: the patched cut raises `OSError(28, "No space left on device", "/srv/data/renders/x")`; once failed, `GET /api/images/{id}` has `{"state": "failed", "effect": "no_zoom"}` and the text of every response in the test (`item`, `list`, `gallery-problems`, both retries) contains neither `"/srv/"` nor `"No space"`.
  - `test_gallery_problems_counts_and_the_filter_lists_them`: one ok and one failed image: `gallery-problems` is `{"failed": 1, "preparing": 0}`; `?gallery=not_ready` lists only the failed id.
  - `test_the_filter_lists_nothing_when_all_is_well`: `?gallery=not_ready` → `{"items": [], "next": null}`.
  - `test_retry_one_and_retry_all`: `POST {id}/gallery-retry` → 200 with `state` `preparing`; the image stays in `?gallery=not_ready`; `POST gallery-retry` → `{"queued": n}`; with the patch removed and the worker drained, state `ok` and `gallery-problems` all zero.
  - `test_retry_refuses_an_unpublished_image_and_an_unknown_one`: 409 with `Publish the image first.`; 404.
  - `test_the_new_routes_are_the_owners`: with `anon_client`, all three routes and `?gallery=not_ready` are 401; `GET /api/gallery` items carry no `gallery` key.
  - `test_an_export_that_fails_after_rendering_queues_a_recut`: published image; patch `db.update_image` to raise for the `exported_at` write; the export answers its error as today, and the image is `preparing` afterwards.
  - `test_unpublishing_forgets_the_failure`: failed, unpublish, publish again: `preparing`, not `failed`.
- [ ] **Step 2:** `.venv/bin/pytest tests/test_images_gallery_copies.py -q`. Expected: FAIL (`gallery` key missing; routes 404/405).
- [ ] **Step 3:** Implement as specified.
- [ ] **Step 4:** `.venv/bin/pytest -q`. Expected: the whole backend suite PASSES.
- [ ] **Step 5:** Commit `feat: the owner's API reports each image's gallery copies and retries them (#333)`.

### Task 5: Docs and full verification

**Files:** Modify `docs/SPEC.md` (§ 5.5 where the tile worker and stamped copies are described; § 8 `ImageOut`, the list parameters and the image routes), `docs/INSTALL.md`.

- [ ] **Step 1:** SPEC § 5.5: the three states, the five effects and what each means for visitors, the one automatic retry after 60 s, memory not database, queue-on-read, the stamped-files rule, the export-failure queue. § 8: `gallery` on `ImageOut`, `gallery=not_ready`, the three routes with their answers. Say that the Images page shows this from the next PR.
- [ ] **Step 2:** INSTALL.md: a short "A published image is missing from the gallery or has no zoom" paragraph: the server log line to look for (`tiles: cutting … failed`, `tiles: stamping … failed`, `tiles: giving up on …`), the usual causes (disk space, permissions on `data/renders`), and that a restart or a new export tries again.
- [ ] **Step 3:** From the repo root: `make lint test`. Expected: ruff, mypy, eslint, tsc clean; pytest and vitest all pass. (The frontend's `ImageOut` type gains nothing in this PR; the extra JSON field is ignored by the page.)
- [ ] **Step 4:** `make e2e`. Expected: all pass (the gallery and viewer specs exercise the worker end to end).
- [ ] **Step 5:** Commit `docs: gallery copy states in SPEC and INSTALL (#333)`; push; `gh pr create` (body references #333 and the #343 cases; does **not** close #333, which PR 2 closes); `gh pr checks --watch`; stop for the owner's go.
