# Gallery viewer PR 4: sharp unlabelled zoom behind a site setting — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (the owner chose native execution) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With a new site setting on, a visitor who switches Labels off can zoom the unlabelled photo down to its own pixels; with it off (the default) nothing about the original beyond the 2048 px preview is reachable.

**Architecture:** A second tile set, `plain`, cut from the original upload by the existing tile worker under the existing lock. The setting gates three things at once: whether the worker cuts the set, whether the item names it, and whether the tile route serves it. The viewer already draws `zoom.plain` when the item carries it, so the frontend change is the config page.

**Tech Stack:** FastAPI, Pillow, the PR 1 tile module and worker; React config page.

**Spec:** `docs/superpowers/specs/2026-12-08-gallery-viewer-design.md` (sections Tiles, Setting, API); SPEC § 5.5, § 7, § 8 and the config section. Issue #303, milestone "Later (post-v1)".

## Global Constraints

- Config key `public_plain_zoom: bool = False`, env `ASTROCAPTION_PUBLIC_PLAIN_ZOOM`, resolved and reported like `public_gallery_enabled`, lockable by the env var. **An unreadable value means off**, in the file and in the env (the gallery switch's fallback is "on"; this one must not copy that).
- The uploaded JPG is never modified: the cut only reads it.
- With the setting off, no route serves a plain tile and no item names one, from the moment the setting is saved; this must not depend on the files having been removed yet.
- Public routes stay read-only; every miss is the one 404 `Image not found.`; no paths or exception text in responses.
- One large picture in memory at a time: every cut holds the worker's lock, one set per hold, so an export can go between an image's two cuts.
- Tile encoding, tile size, atomic swap and `meta.json` exactly as the annotated set (`cut_tiles`); the set name is `plain`.
- Checkbox wording, verbatim: "Let visitors zoom the unlabelled photo at full resolution. Anyone can then copy it."
- No new dependency. Image under 400 MB. Never pinch on a smoke list; smoke test on :5173.

## Builder's calls in this plan

1. A plain set's `source` is `original <tile_encoding()>`: the original never changes, so only a change of encoding makes a set stale.
2. Switching the setting off removes every plain set in the background (design); switching it on again cuts them all again.
3. The tile URL's `?v=` for the plain set is the tile encoding (the route ignores `v`, #334).

## Review Focus

- Setting off while plain sets still exist on disk (removal pending, or failed): the route must 404 and the item must say `plain: null`.
- The setting switched off while a plain cut is running: the finished set must not stay.
- An original that is missing or unreadable: the plain cut fails and is logged; the annotated set and the gallery are unaffected.
- `ASTROCAPTION_PUBLIC_PLAIN_ZOOM=maybe` and `"public_plain_zoom": "yes"` in config.json: both mean off, with a log line.
- An export made with `scale` below 1: the plain set is larger than the annotated one; the viewer must register both over the same rectangle and Labels on/off must not move the picture.

---

### Task 1: The setting

**Files:**
- Modify: `backend/app/config.py`, `backend/app/models.py` (`ConfigOut`, `ConfigUpdate` and its validator list), `backend/app/api/config.py` (`config_out`, `_updates_for`)
- Test: the files that test `public_gallery_enabled` resolution and the config API (follow `grep -rn public_gallery_enabled backend/tests`)

**Interfaces:**
- Produces: `Settings.public_plain_zoom: bool` (default False); `LOCKABLE["public_plain_zoom"] = ("ASTROCAPTION_PUBLIC_PLAIN_ZOOM",)`; `ConfigOut.public_plain_zoom: bool`; `ConfigUpdate.public_plain_zoom: StrictBool | None`.
- `_flag_from_env` gains what it needs to fall back to **off** for this key and to name the right consequence in its log line ("unlabelled zoom stays off").

- [ ] **Step 1: Failing tests**
  - default is False with nothing set; `{"public_plain_zoom": true}` in config.json → True; `"yes"` (a string) → False with a warning logged.
  - env `1`/`true`/`on` → True and the key is in `locked_by`; env `off` → False and locked; env `maybe` → False, locked, a warning that never prints the value.
  - `GET /api/config` carries `public_plain_zoom`; `PUT {"public_plain_zoom": true}` persists and reads back; a non-boolean is 422; with the env var set the PUT is the existing "locked" 422.
- [ ] **Step 2:** `cd backend && .venv/bin/pytest -q -k plain_zoom` — Expected: FAIL (unknown field / attribute).
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** same command — PASS; then `.venv/bin/pytest -q` — all pass.
- [ ] **Step 5:** Commit `feat: public_plain_zoom setting, off by default (#303)`.

### Task 2: The plain set in the tile module and worker

**Files:**
- Modify: `backend/app/tiles.py`, `backend/app/tile_worker.py`
- Test: `backend/tests/test_tiles.py`, `backend/tests/test_gallery.py` (worker tests live with the publish tests there)

**Interfaces:**
- Consumes: `Settings.public_plain_zoom` (Task 1); `cut_tiles`, `read_meta`, `tiles_dir`, `tile_encoding`, `open_for_tiles`.
- Produces in `tiles.py`:
  - `TILE_SETS = ("annotated", "plain")`
  - `plain_source() -> str` → `f"original {tile_encoding()}"`
  - `plain_is_current(settings: Settings, rec: ImageRecord) -> bool` (set whole and `meta.source == plain_source()`); it does **not** look at the setting.
  - `remove_plain_sets(settings: Settings) -> int` → removes every `renders/<id>/tiles/plain` (and any partial sibling of it), returns how many sets went; a directory that will not go is logged, not raised.
- Produces in `TileWorker`:
  - `_stale()` also lists a published image when the setting is on and its plain set is not current.
  - `process(image_id)`: the annotated cut as today; then, in a **second** `async with self.lock`, the plain cut when the setting is on and the set is not current. The original is opened with `open_for_tiles(settings.data_dir / rec.original_path)` (check how `original_path` is resolved elsewhere and follow it). After a plain cut: if the setting is now off, remove that set.
  - `async def remove_plain(self) -> None`: under the lock, `remove_plain_sets` in a thread; logs the count.
  - `start()`: when the setting is off and plain sets exist, remove them (the env var may have changed between runs).
  - A failed plain cut is logged as `tiles: cutting the unlabelled set of %s failed` and does not touch the annotated set.

- [ ] **Step 1: Failing tests**
  - `test_tiles.py`: `plain_is_current` is False with no set, True after `cut_tiles(..., plain_source())`, False when the meta names another encoding; `remove_plain_sets` removes plain sets of two images, leaves their annotated sets, returns 2.
  - Worker, setting off (default): publishing cuts the annotated set and **no** plain directory exists after `drain()`.
  - Worker, setting on: publishing cuts both; the plain set's `width × height` equals the original's; the original file's bytes are unchanged (hash before and after).
  - Start-up with the setting on and a published image lacking the plain set: it is cut. Start-up with the setting off and a plain set on disk: it is removed.
  - Export of a published image with the setting on: the annotated set is re-cut, the plain set is **not** (its `meta.json` mtime is unchanged).
  - An original that cannot be decoded (overwrite the test's original with garbage after publish, then enqueue): the annotated set stays current, an error is logged, no plain set, the worker keeps working.
  - Setting switched off during a plain cut (block `cut_tiles` with an event as `test_an_export_waits_for_a_running_cut_and_then_succeeds` does): no plain set remains after `drain()`.
- [ ] **Step 2:** `cd backend && .venv/bin/pytest -q tests/test_tiles.py tests/test_gallery.py -k "plain or unlabelled"` — Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `cd backend && .venv/bin/pytest -q` — all pass.
- [ ] **Step 5:** Commit `feat: cut the unlabelled tile set when the setting allows it (#303)`.

### Task 3: Serving it, and the switch taking effect

**Files:**
- Modify: `backend/app/api/gallery.py` (`zoom_of`, `gallery_tile`), `backend/app/api/config.py` (the PUT), `docs/SPEC.md` § 8
- Test: `backend/tests/test_gallery.py`, the config API tests

**Interfaces:**
- Consumes: `plain_is_current`, `plain_source`, `TileWorker.enqueue_stale`, `TileWorker.remove_plain`, `TileWorkerDep`.
- Produces:
  - `zoom_of`: `plain` is a `TileSet` only when the setting is on **and** the plain set is current; URL `/api/gallery/{id}/tiles/plain/{level}/{col}_{row}?v=<tile encoding>`. `annotated` and `plain` are independent: either may be null without the other.
  - `gallery_tile`: `tile_set` in `TILE_SETS`; `plain` is 404 unless the setting is on and the set is current.
  - `PUT /api/config`: when `public_plain_zoom` changes to true → `tile_worker.enqueue_stale()`; to false → `tile_worker.remove_plain()` as a background task whose reference is kept until it finishes (failures logged). No change → nothing.

- [ ] **Step 1: Failing tests**
  - Setting on, published, drained: the item's `zoom.plain` names a set with the original's size; `GET` a level-0 plain tile is 200 `image/jpeg` with the gallery cache header; `HEAD` is 200.
  - Setting off with a plain set present on disk (cut it directly with `cut_tiles`): the item says `plain: null` and every plain tile URL is 404 `Image not found.`.
  - Unpublished image, setting on: plain tiles are 404.
  - `PUT {"public_plain_zoom": true}` on an instance with two published images: after `drain()` both have plain sets. `PUT false`: the tile URL is 404 immediately, and after the removal task both plain directories are gone; the annotated sets remain and still serve.
  - An unknown set name (`/tiles/original/0/0_0`) stays 404.
- [ ] **Step 2:** `cd backend && .venv/bin/pytest -q tests/test_gallery.py -k "plain or unlabelled"` — Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `cd backend && .venv/bin/pytest -q` — all pass.
- [ ] **Step 5:** SPEC § 8: `zoom.plain`, the tile route's `plain` set and its gate.
- [ ] **Step 6:** Commit `feat: serve unlabelled tiles while the setting is on (#303)`.

### Task 4: Config page

**Files:**
- Modify: `frontend/src/api.ts` (`ConfigOut`, `ConfigUpdate` types), `frontend/src/pages/configForm.ts`, `frontend/src/pages/ConfigPage.tsx`
- Test: `frontend/src/pages/configForm.test.ts`, `frontend/src/pages/ConfigPage.test.tsx`, `frontend/src/pages/GalleryImagePage.test.tsx`

**Interfaces:**
- Produces: form field `publicPlainZoom: boolean`; a checkbox directly under "Public gallery", label "Unlabelled zoom", note = the verbatim wording from Global Constraints, plus the locked note when the env var sets it. Disabled (with its value kept) while "Public gallery" is unchecked, since nothing is public then.

- [ ] **Step 1: Failing tests**
  - configForm: the body carries `public_plain_zoom` only when it changed and is not locked.
  - ConfigPage: the checkbox shows the loaded value; ticking and saving sends `{public_plain_zoom: true}`; it is disabled with the lock note when `locked_by` names the key; the note text is the verbatim wording.
  - GalleryImagePage: an item with `zoom.plain` hands those tiles to the viewer as `plain.tiles` (extend "hands the viewer both pictures").
- [ ] **Step 2:** `cd frontend && npx vitest run src/pages` — Expected: the new tests FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `make lint test` — all pass.
- [ ] **Step 5:** Commit `feat: the unlabelled-zoom switch on the config page (#303)`.

### Task 5: Browser test, docs

**Files:**
- Modify: `frontend/e2e/viewer.spec.ts`, `docs/SPEC.md` (§ 5.5 viewer paragraph: Labels off is sharp with the setting on; § 7 files; config section), `docs/INSTALL.md` (the env var, what it exposes, disk: about one more tile set per published image), `docs/ARCHITECTURE.md` if it lists tile sets, the design doc only if behaviour diverged.

- [ ] **Step 1: e2e.** In a new test: switch the setting on through `PUT /api/config`, publish Orion, wait until the item names `zoom.plain`; as a visitor open the viewer, press `L` (labels off) and `1`; expect a response 200 for a `/tiles/plain/0/` tile. Switch the setting off: the same tile URL answers 404 and the item says `plain: null`. Restore the setting and unpublish in `finally`.
- [ ] **Step 2:** `make e2e` — all pass, parity included.
- [ ] **Step 3:** Docs as listed.
- [ ] **Step 4:** `make lint test && make build`; image under 400 MB.
- [ ] **Step 5:** Commit `test: browser coverage and docs for unlabelled zoom (#303)`.

Then: two fresh reviewers (code review with the Review Focus, silent-failure pass), one fix pass, owner smoke test on :5173, PR with `Refs #303`.

## Smoke test for the owner (after Task 5)

1. Config page: the new "Unlabelled zoom" checkbox is under "Public gallery", off.
2. With it off: open a picture, Labels off, zoom to 100%: soft, as today.
3. Tick it and save. The server cuts the unlabelled tiles in the background (watch the log, or wait a minute per large image).
4. Open a picture, Labels off, zoom to 100%: sharp. Toggle Labels at 100%: the picture does not move.
5. Untick and save: Labels off at 100% is soft again at once.
