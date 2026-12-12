# No gallery copies while the public gallery is off (#341) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The tile worker makes nothing while `public_gallery_enabled` is off, removes what exists when it goes off, and makes what is missing when it goes on.

**Architecture:** One gate inside `TileWorker` (`enqueue`, `_stale`, `_visible`), one new removal beside `remove_plain` / `remove_public`, one new follow-up in the config save beside `_follow_plain_zoom` / `_follow_watermark`, and a start-up branch. Backend only.

**Tech Stack:** FastAPI, asyncio, pytest. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-12-no-copies-while-gallery-off-design.md`. SPEC.md § 5.5; milestone Later (post-v1). Closes #341.

## Global Constraints

- Only `renders/<id>/tiles` and `renders/<id>/public` are ever removed. Never the original, `annotated.jpg`, or the owner's previews.
- A removal runs under the worker's lock, never under a cut, and re-checks the setting after taking the lock and after finishing.
- The config save never fails because of a follow-up: the setting is saved by then.
- No change to any route's answer while the gallery is on. No frontend change.
- Log lines carry counts and image ids, never paths beyond what the existing lines carry.
- No owner smoke test (nothing visible): commit per task, staged by path.

## Review Focus

1. Off then on again before the background removal gets the lock: every file is kept and nothing is re-made needlessly.
2. Off then on again while the removal is deleting: what went is queued.
3. A cut in progress when the switch goes off: it finishes or fails cleanly, and its output does not survive the removal.
4. A start with the gallery off on a data directory that has copies: they go, nothing is queued, and a second start does nothing.
5. With the gallery off: publish, export, Retry, Retry all, a watermark change and an unlabelled-zoom change all queue nothing and answer as they do today.

---

### Task 1: The worker makes nothing while the gallery is off

**Files:** Modify `backend/app/tile_worker.py`. Test: create `backend/tests/test_gallery_off.py` (helpers imported from `tests/test_gallery.py` and `tests/conftest.py`).

**Interfaces — Produces:** `TileWorker.enqueue(image_id)` queues nothing while the gallery is off (it still calls `forget`); `TileWorker._stale()` returns `[]`; `TileWorker._visible(image_id)` returns `None`.

- [ ] **Step 1: failing tests**, each on an app made with `dataclasses.replace(settings, public_gallery_enabled=False)`:
  - `test_publish_and_export_make_no_copies_while_the_gallery_is_off`: publish an exported image, `wait_idle`, export again, `wait_idle` → `renders/<id>/tiles` and `renders/<id>/public` do not exist; `annotated.jpg` does.
  - same with the watermark on and `public_plain_zoom` on → still nothing.
  - `test_retry_routes_queue_nothing_while_the_gallery_is_off`: `POST /api/images/{id}/gallery-retry` → 200 with `gallery` null; `POST /api/images/gallery-retry` → `{"queued": 0}`; nothing on disk.
  - worker-level (`make_tile_worker`): `test_a_job_queued_before_the_gallery_went_off_is_dropped`: enqueue with the gallery on, switch the worker's settings source to off before the worker runs, run → nothing cut, no failure remembered.
- [ ] **Step 2:** run → the tests FAIL (tiles exist).
- [ ] **Step 3:** implement the three gates.
- [ ] **Step 4:** `cd backend && .venv/bin/pytest tests/test_gallery_off.py tests/test_tile_worker.py tests/test_gallery.py tests/test_images_gallery_copies.py -q` → pass.
- [ ] **Step 5:** commit `feat: the tile worker makes nothing while the public gallery is off (#341)`.

### Task 2: Switching off removes, switching on makes, and start-up honours the switch

**Files:** Modify `backend/app/tiles.py` (a removal of every image's tile sets, beside `remove_plain_sets`), `backend/app/tile_worker.py`, `backend/app/api/config.py`. Test: `backend/tests/test_gallery_off.py`.

**Interfaces — Produces:**
```python
# tiles.py
def remove_all_tile_sets(settings: Settings) -> int: ...      # annotated and plain; how many sets went
# tile_worker.py
async def remove_gallery_copies(self) -> None: ...            # tiles + stamped copies; under self.lock; forgets every remembered failure
def remove_gallery_copies_soon(self) -> None: ...
# api/config.py
async def _follow_gallery(tile_worker: TileWorker, on: bool) -> None: ...   # never raises
```
`remove_gallery_copies`: after taking the lock, if the gallery is on again → log and keep; after removing, if it is on again → `queue_stale()`. `TileWorker.start()`: gallery off → `remove_gallery_copies()` (its failure logged, as the other two) and no stale pass.

- [ ] **Step 1: failing tests**
  - `test_switching_the_gallery_off_removes_the_copies_and_on_makes_them_again`: watermark on; publish; `wait_idle`; tiles and `public/` exist. `PUT /api/config {"public_gallery_enabled": false}` → 200; wait for the removal → both gone, `annotated.jpg` and the owner's preview files still there. `PUT … true` → `wait_idle` → both back; `GET /api/gallery/<id>` 200 with a zoom address.
  - `test_a_start_with_the_gallery_off_removes_the_copies_and_queues_nothing`: make copies with the gallery on, close the app, start one on the same data directory with it off → gone; nothing queued.
  - `test_on_again_before_the_removal_runs_keeps_the_copies` (worker-level): hold `worker.lock`, call `remove_gallery_copies_soon()` with the source off, switch the source on, release → every file kept (compare `meta.json` bytes).
  - `test_on_again_during_the_removal_queues_what_went` (worker-level): patch the removal helper to switch the source on from inside it → afterwards the image is queued.
  - `test_a_failed_follow_up_does_not_fail_the_save`: patch `queue_stale` to raise → the `PUT` is 200 and the setting is saved.
  - `test_other_switches_queue_nothing_while_the_gallery_is_off`: watermark and unlabelled-zoom saves with the gallery off → nothing on disk afterwards.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement. In `put_config`, the gallery follow-up runs first; when the gallery is (now) off the other two follow-ups still run as today (their queueing is a no-op through Task 1's gate; their removals are harmless).
- [ ] **Step 4:** `cd backend && .venv/bin/pytest -q` → all pass.
- [ ] **Step 5:** commit `feat: switching the public gallery off removes its copies, and on makes them (#341)`.

### Task 3: Docs, full checks, review, PR

- [ ] `docs/SPEC.md` § 5.5: the `public_gallery_enabled` bullet (copies are not made while off, removed at switch-off or at a start with it off, made at switch-on) and the tile bullet's list of what queues a cut. `docs/INSTALL.md`: one or two sentences where the switch is described.
- [ ] `make lint test` → green. `make e2e` → 29 passed, 1 skipped.
- [ ] One fresh reviewer on the whole branch with this plan's Review Focus; fix Critical/Important test-first.
- [ ] Commit `docs: …`, push, `gh pr create` ("Closes #341", milestone Later (post-v1)), `gh pr checks --watch`; stop and ask before merging; afterwards check `main`'s own CI run.
