# Gallery viewer PR 5: watermark on visitor copies — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (the owner chose native execution) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With the watermark switched on, every picture a visitor can see at 2048 px or larger, or download, carries the owner's one-line mark in the chosen corner; the owner's own files are untouched.

**Architecture:** A stamp step outside both renderers (`backend/app/watermark.py`) draws the text onto a decoded picture in memory. The tile worker gains a light first stage that makes stamped 2048 px previews (`renders/<id>/public/previews/`) and, in its existing heavy stage, a stamped full-size download (`renders/<id>/public/download/`) and tiles cut from the stamped pictures. Every derived set's `meta.json` source carries a digest of the watermark settings, so "export changed", "watermark changed" and "just upgraded" are one staleness rule. The public routes serve the stamped files while the watermark is on, and nothing unstamped.

**Tech Stack:** Pillow (text, blur, alpha composite), the PR 1 tile worker and set-swap, FastAPI, the React config page.

**Spec:** `docs/superpowers/specs/2026-12-08-gallery-viewer-design.md`, section Watermark; SPEC § 5.5, § 7, § 8. Issue #303, milestone "Later (post-v1)". The owner's decisions: mark on visitor copies only, custom text or the site's address, owner picks the corner.

## Global Constraints

- `render.py`, the editor, the annotation JSON, `annotated.jpg`, `annotated_preview.jpg`, the upload's `preview.jpg` and the original are never changed by this PR. `e2e/parity.spec.ts` must pass untouched, and the owner's routes serve the same bytes as before.
- Config keys: `watermark_enabled: bool = False`; `watermark_text: str = ""` (one line, at most 80 characters after trimming, no control characters); `watermark_corner` one of `top-left`, `top-right`, `bottom-left`, `bottom-right`, default `bottom-right`. No environment variables. An unreadable value in `config.json` means: enabled off, text empty, corner default, each logged by key.
- Enabling with an empty text is refused: 422 `Enter the watermark text before switching the watermark on.`
- **Never a clean copy by accident.** While the watermark is on, no public route serves an unstamped `preview`, `annotated-preview`, `export` or tile. An image with no stamped previews yet is not in the gallery at all (list, item, files, neighbours, head tags); an image with no stamped download yet has `export_url: null`; tiles are served only when current. Thumbnails (400 px) stay clean.
- A stamped file made with an older text or an older export is still stamped: it is served until its replacement is swapped in.
- With the watermark off, every `source` string and every URL is byte-for-byte what `main` produces today (no re-cut on upgrade).
- The text is drawn as text with the bundled `Inter-Regular.ttf`, named by file. It is never used as a path, never logged, never interpreted as markup.
- One large picture in memory at a time: the heavy stage holds the worker's lock as today. The stamp touches only the patch of the picture under the mark (no second full-size copy).
- Public routes read-only; every miss the one 404; no paths or exception text in responses.
- No new dependency. Image under 400 MB. Smoke test on :5173; never pinch on a smoke list.

## Builder's calls in this plan

1. **Look:** white text at 70 % opacity over a blurred black edge; text height 2.2 % of the picture's shorter side (at least 12 px); inset from the corner by the text height; shrunk to fit 90 % of the picture's width. Judged with the owner at the smoke test; constants in one place.
2. **Stamped download:** JPEG quality 92 with the export's own chroma subsampling and colour profile.
3. **Previews first:** the worker's queue is ordered so that every image's stamped previews (milliseconds each) are made before any full-size work, so switching the watermark on empties the gallery for seconds, not for the whole re-cut.
4. **The config page's sample is drawn by the server** (owner-only route), so it is the real stamp and not a CSS imitation.
5. **Switching off** serves the clean files at once, removes every `public/` directory in the background, and re-cuts the tiles clean (they were cut from stamped pictures).

## Review Focus

- Any public URL that returns unstamped pixels of 2048 px or more while the watermark is on: first publish, just switched on, export just re-made, stamped files deleted by hand, a failed stamp.
- The owner's files: byte-identical before and after, with the watermark on (hash them).
- Text edge cases: 80 characters on a narrow portrait picture, non-Latin text the font lacks, leading/trailing spaces, a newline or a tab in the PUT, markup-looking text (`<b>`), path-looking text (`../../x`).
- A text or corner change with 50 published images: every stamped thing is re-made, old stamped files are served meanwhile, the queue does previews first.
- Off → on → off quickly, and the interplay with `public_plain_zoom` (the plain set is cut from a stamped copy of the original, in memory only).
- `?v=` on every public URL changes when the stamp changes, so a browser never keeps the old picture.

---

### Task 1: The stamp

**Files:**
- Create: `backend/app/watermark.py`
- Test: `backend/tests/test_watermark.py`

**Interfaces:**
- Produces:
  ```python
  CORNERS = ("top-left", "top-right", "bottom-left", "bottom-right")
  WATERMARK_FONT = "Inter-Regular.ttf"

  @dataclass(frozen=True)
  class Watermark:
      text: str
      corner: str

  def stamp(img: Image.Image, mark: Watermark, fonts_dir: Path) -> None
  ```
  `stamp` draws onto the RGB image **in place** and returns nothing. It composes the mark on an RGBA patch the size of the text plus its blur margin, alpha-composites that onto the matching crop, and pastes the crop back.

- [ ] **Step 1: Failing tests**
  - `test_the_mark_lands_in_the_chosen_corner_and_nowhere_else`: for each corner, a 2000 × 1200 mid-grey image; after `stamp`, the pixels that differ from the grey all lie inside that corner's quadrant, within `inset + text height + margin` of the two edges, and there are some.
  - `test_the_mark_reads_on_black_and_on_white`: on an all-black and an all-white image the stamped region contains pixels at least 60 levels away from the background (the white text on black; the dark edge on white).
  - `test_the_mark_scales_with_the_picture`: the changed region's height on a 8000 × 5320 image is 3.5 to 4.5 times that on a 2048 × 1362 one.
  - `test_long_text_is_shrunk_to_fit_a_narrow_picture`: 80 × `W` on a 600 × 2000 image changes no pixel outside the picture's 5 %–95 % width band and raises nothing.
  - `test_text_is_only_ever_text`: `"<b>../../etc/passwd</b>"` and `"M 42 • © Sky"` stamp without error and without touching the filesystem (run in `tmp_path` cwd; no new files).
  - `test_stamp_keeps_mode_and_size_and_makes_no_copy`: mode `RGB`, same size, same object identity.
- [ ] **Step 2:** `cd backend && .venv/bin/pytest -q tests/test_watermark.py` — Expected: FAIL, module missing.
- [ ] **Step 3:** Implement with `fonts.load_font`, `ImageDraw.textbbox`, `ImageFilter.GaussianBlur`, `Image.alpha_composite`.
- [ ] **Step 4:** same command — PASS.
- [ ] **Step 5:** Commit `feat: the watermark stamp (#303)`.

### Task 2: The settings

**Files:**
- Modify: `backend/app/config.py`, `backend/app/models.py`, `backend/app/api/config.py`, `backend/app/watermark.py`
- Test: `backend/tests/test_config.py`, `backend/tests/test_config_api.py`, `backend/tests/test_api.py` (the pinned settings list)

**Interfaces:**
- Produces: `Settings.watermark_enabled`, `.watermark_text`, `.watermark_corner`; the same three on `ConfigOut`; `ConfigUpdate.watermark_enabled: StrictBool | None`, `.watermark_text: str | None` (trimmed, ≤ 80, no control characters; an empty string is allowed and means "no text"), `.watermark_corner: Literal[...] | None`.
- In `watermark.py`: `active_watermark(settings: Settings) -> Watermark | None` (None unless enabled **and** the text is non-empty) and `watermark_digest(settings: Settings) -> str` (`""` when `active_watermark` is None, else the first 12 hex digits of a SHA-256 over text, corner and a `STAMP_VERSION` constant that is bumped whenever the look changes).
- `_updates_for`: after merging the body onto the current settings, enabled with an empty text → 422 with the sentence in Global Constraints. Clearing the text while enabled is the same refusal.

- [ ] **Step 1: Failing tests**
  - defaults; the three keys read from config.json; `"watermark_enabled": "yes"` → off + warning; a 200-character text in the file → truncated? **No**: treated as unreadable → empty text + warning, and therefore no watermark; an unknown corner → default + warning. No log line contains the text.
  - `GET /api/config` carries the three; `PUT {"watermark_text": "  sky.example  ", "watermark_enabled": true}` saves the trimmed text and enables; `PUT {"watermark_enabled": true}` with no text → the 422 and nothing written; `PUT {"watermark_text": ""}` while enabled → the 422; `PUT {"watermark_text": "a\nb"}`, an 81-character text, `{"watermark_corner": "middle"}` → 422.
  - `active_watermark` is None when disabled or empty; `watermark_digest` is `""` then, stable for equal settings, and different when the text or the corner changes.
- [ ] **Step 2:** `cd backend && .venv/bin/pytest -q -k watermark` — Expected: the new ones FAIL.
- [ ] **Step 3:** Implement. Update the pinned lists in `test_api.py`.
- [ ] **Step 4:** `cd backend && .venv/bin/pytest -q` — all pass.
- [ ] **Step 5:** Commit `feat: watermark settings, off by default (#303)`.

### Task 3: Stamped files and the worker

**Files:**
- Create: `backend/app/public_files.py`
- Modify: `backend/app/tiles.py` (sources carry the digest; a shared "write into a temporary sibling, then rename" helper extracted from `cut_tiles`, behaviour unchanged), `backend/app/tile_worker.py`
- Test: `backend/tests/test_public_files.py`, `backend/tests/test_tile_worker.py`, `backend/tests/test_tiles.py`

**Interfaces:**
- Consumes: `stamp`, `active_watermark`, `watermark_digest`; `export_source`, `plain_source`, `cut_tiles`, `open_for_tiles`, `remove_set`.
- Produces in `tiles.py`:
  - `export_source(settings, rec)` and `plain_source(settings)` append `f" wm:{digest}"` **only when the digest is non-empty**. (`plain_source` gains the `settings` parameter; update its callers.)
- Produces in `public_files.py` (sets under `renders/<id>/public/`, each a directory with a `meta.json` written last, swapped in by rename):
  - `previews_dir(settings, image_id) -> Path` (`…/public/previews`, holding `preview.jpg`, `annotated_preview.jpg`), `download_dir(settings, image_id) -> Path` (`…/public/download`, holding `annotated.jpg`).
  - `previews_exist(settings, image_id) -> bool`, `download_exists(...) -> bool` (whole set present: what the routes ask).
  - `previews_are_current(settings, rec) -> bool`, `download_is_current(settings, rec) -> bool` (meta source == `export_source(settings, rec)`: what the worker asks).
  - `public_version(set_dir: Path) -> str | None` → a short digest of the set's `meta.json` source, for `?v=`.
  - `make_previews(settings, rec, mark) -> None`: decodes the two 2048 px JPEGs, stamps each, writes them at `PREVIEW_QUALITY` with their colour profiles.
  - `write_download(settings, rec, stamped: Image.Image, icc, subsampling) -> None`: saves the already-stamped full-size picture (quality 92).
  - `remove_public_sets(settings) -> int`: removes every `renders/*/public` (rename-aside first, as `remove_set`).
- Produces in `TileWorker`:
  - The queue is a priority queue: stage `previews` before stage `full`; `enqueue(image_id)` queues both when a watermark is active, `full` alone otherwise. `drain`, `stop`, the `_queued` de-duplication and `queue_stale` keep their meaning.
  - Stage `previews` (no lock; small pictures): `make_previews` when a watermark is active and `not previews_are_current`.
  - Stage `full`, annotated part, under the lock: open the export once; when a watermark is active, `stamp` it, `write_download` if not current, then `cut_tiles` from the stamped picture if the annotated set is not current. Without a watermark: exactly today's path.
  - Plain part: as today, with `stamp` applied to the decoded original first when a watermark is active.
  - `_stale()` also lists an image whose previews or download are not current while a watermark is active.
  - `remove_public()` / `remove_public_soon()`: mirror `remove_plain` (under the lock; keeps everything if a watermark is active again when it runs).
  - `start()`: with no active watermark, remove `public/` directories (own `try`, as the plain removal).
  - A failed stamp or write is logged as `tiles: stamping <id> failed` and leaves the image without that stamped set: it is then out of the gallery (no previews) or without download/zoom, never clean.

- [ ] **Step 1: Failing tests**
  - Sources: with no watermark `export_source` and `plain_source` equal what they are on `main` (assert the exact strings); with one they end in ` wm:<digest>`; a text change changes them.
  - `make_previews`: both files exist at the source files' sizes, differ from the sources only in the chosen corner's region, and `preview.jpg` / `annotated_preview.jpg` of the owner are byte-identical afterwards.
  - Worker, watermark on, one published image: after `drain`, previews and download are current; `public/download/annotated.jpg` has the export's size and differs from it in the corner region only (beyond JPEG noise: compare a downscaled difference); level-0 tiles of the corner carry the mark (differ from tiles cut clean); `annotated.jpg` is byte-identical to before.
  - With `public_plain_zoom` on as well: the plain set's corner tile differs from a clean cut's; the original's bytes are unchanged.
  - Order: three published images queued with a watermark → the three `previews` stages run before any `full` stage (record the calls).
  - Text change: after `drain`, every set's source names the new digest; during the re-make `previews_exist` stays true (the old set is replaced by rename, never absent).
  - Watermark off: no `public/` directory is created; sources and tiles as on `main`.
  - Switched off with stamped files present: `remove_public()` removes them, the annotated tiles become stale and are re-cut clean (level-0 corner tile equals a clean cut's).
  - A stamp that raises (monkeypatch `stamp`): logged, no previews directory, no download, no annotated tiles for that image; the next image is processed.
  - Start-up with no watermark and a `public/` directory on disk: removed.
- [ ] **Step 2:** `cd backend && .venv/bin/pytest -q tests/test_public_files.py tests/test_tile_worker.py tests/test_tiles.py` — Expected: the new ones FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `cd backend && .venv/bin/pytest -q` — all pass.
- [ ] **Step 5:** Commit `feat: stamped previews, download and tiles for visitors (#303)`.

### Task 4: Serving, and the settings taking effect

**Files:**
- Modify: `backend/app/api/gallery.py`, `backend/app/api/config.py`, `backend/app/models.py` (`GalleryItem.export_url: str | None`), `backend/app/seo.py` only if it bypasses `visible_image`, `docs/SPEC.md` § 8
- Test: `backend/tests/test_gallery.py`, `backend/tests/test_config_api.py`, `backend/tests/test_seo.py`

**Interfaces:**
- Consumes: Task 3's `previews_exist`, `download_exists`, `public_version`, dirs; `active_watermark`, `watermark_digest`; `TileWorker.queue_stale`, `.remove_public_soon`.
- Produces:
  - `visible_image`: additionally requires `previews_exist` while a watermark is active. The list and the neighbours' `nearest` use the same rule (one helper).
  - `gallery_file`: while a watermark is active, `preview` and `annotated-preview` come from `public/previews/`, `export` from `public/download/` (404 when that set does not exist); `thumb` as today. Without one: today's files.
  - `gallery_item`: while a watermark is active, `preview_url` and `annotated_preview_url` carry `?v=<public_version(previews)>`, `export_url` is `…/export?v=<public_version(download)>` or `null`. Without one: today's URLs exactly.
  - Tiles: no route change (they are current only when cut from the stamped picture, by their source).
  - `PUT /api/config`: when `watermark_digest` changed across the save → `await tile_worker.queue_stale()`; when it changed to `""` also `tile_worker.remove_public_soon()`. Same never-raise wrapper as the plain-zoom hook (fold both into one function).
  - Owner-only `POST /api/config/watermark-sample` with `{text, corner}` (same validation as the settings) → `image/jpeg`: the newest published image's 2048 px preview with the mark, or a generated dark gradient (1200 × 800) when there is none. Nothing is written to disk.

- [ ] **Step 1: Failing tests**
  - **The sweep:** with a watermark active and a published image fully processed, fetch `preview`, `annotated-preview`, `export` and a level-0 corner tile as a visitor: each differs from the owner's corresponding file in the corner region; and the owner's routes (`/api/images/{id}/files/...`) return bytes identical to the files on disk.
  - Not ready: watermark active, stamped previews absent (worker stopped or `make_previews` patched to fail) → the image is absent from the list, `GET /api/gallery/{id}` and each file kind are 404 `Image not found.`, neighbours skip it, the head tags are the plain shell's. Thumbnails of *other* images are unaffected.
  - Previews ready, download absent → the item has `export_url: null`, `export` is 404, the previews are 200.
  - Old stamped files (text changed, re-make blocked) → still served (200), and the item's `v` values are the old ones; after the re-make the `v` values change.
  - Watermark off → URLs and bytes exactly as before this PR (compare with the files on disk), no `v` on `preview_url`.
  - `PUT` enabling → `queue_stale` awaited; changing the text → again; a save that does not touch the three keys → not; switching off → `queue_stale` and `remove_public_soon`.
  - The sample route: 401/403 for a visitor; 200 `image/jpeg` for the owner; 422 for an 81-character text; with no published image it still answers 200; no file appears under `data/`.
  - Public-route allowlist unchanged (the sample route is the owner's).
- [ ] **Step 2:** `cd backend && .venv/bin/pytest -q tests/test_gallery.py tests/test_config_api.py tests/test_seo.py -k "watermark or stamped"` — Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `cd backend && .venv/bin/pytest -q` — all pass.
- [ ] **Step 5:** SPEC § 8: the three config keys, the sample route, `export_url` nullable, the `v` rule.
- [ ] **Step 6:** Commit `feat: the gallery serves stamped copies while the watermark is on (#303)`.

### Task 5: Config page and viewer

**Files:**
- Modify: `frontend/src/api.ts`, `frontend/src/pages/configForm.ts`, `frontend/src/pages/ConfigPage.tsx`, `frontend/src/pages/GalleryImagePage.tsx`, `frontend/src/styles.css`
- Create: `frontend/src/pages/WatermarkSample.tsx`
- Test: `configForm.test.ts`, `ConfigPage.test.tsx`, `GalleryImagePage.test.tsx`, `WatermarkSample.test.tsx`

**Interfaces:**
- A "Watermark" panel after "Site": checkbox "Watermark the pictures visitors see"; text field "Text" (`maxLength` 80) with a button "Use this site's address" that fills it with `window.location.host`; a "Corner" select (Top left, Top right, Bottom left, Bottom right); the sample; and the note, verbatim: "Applies to the gallery's pictures, the zoom and the download, not to your own files. Saving a change here re-makes the pictures of every published image, which can take a few minutes; until then visitors see the previous ones."
- `WatermarkSample({ text, corner })`: asks `api.watermarkSample` 400 ms after the last change, shows the returned picture (object URL, revoked on change and unmount), "Enter a text to see the mark." when empty, and a plain sentence if the request fails.
- `buildUpdate` sends each of the three keys only when changed. Ticking the checkbox with an empty text shows the server's 422 sentence as every other refused save does.
- `GalleryItem.export_url: string | null`; the viewer renders no Download link when it is null.

- [ ] **Step 1: Failing tests** for each bullet above (the sample component with a mocked `api.watermarkSample` and fake timers; the address button; the three keys in the body; the null download).
- [ ] **Step 2:** `cd frontend && npx vitest run src/pages` — Expected: the new ones FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `make lint test` — all pass.
- [ ] **Step 5:** Commit `feat: watermark settings on the config page (#303)`.

### Task 6: Browser test, docs

**Files:**
- Modify: `frontend/e2e/viewer.spec.ts`, `docs/SPEC.md` (§ 5.5, § 7), `docs/INSTALL.md` (settings table, what it costs: one more full-size JPEG and two stamped previews per published image, a full re-cut on every change), `docs/ARCHITECTURE.md` (`watermark.py`, `public_files.py`, the worker's stages)

- [ ] **Step 1: e2e.** Switch the watermark on through the API with a text, publish Orion, wait until the item has `export_url` and `zoom.annotated`; as a visitor: the annotated preview's bottom-right corner differs from the owner's `annotated_preview.jpg` (pixel compare of that region, fetched through both routes); the downloaded export differs from the owner's export; the viewer opens and zooms. Switch it off: the visitor's annotated preview equals the owner's again. Restore in `finally`.
- [ ] **Step 2:** `make e2e` — all pass; `parity.spec.ts` untouched and green.
- [ ] **Step 3:** Docs.
- [ ] **Step 4:** `make lint test && make build`; image under 400 MB.
- [ ] **Step 5:** Commit `test: browser coverage and docs for the watermark (#303)`.

Then: two fresh reviewers (a code review briefed with the Review Focus, and a silent-failure pass), one fix pass, the owner's smoke test on :5173, PR with `Closes #303`.

## Smoke test for the owner (after Task 6)

1. Config page: a "Watermark" panel. Type a text (or press "Use this site's address"): the sample shows the mark. Try each corner.
2. Tick the box and save. Within seconds the gallery's pictures carry the mark; zoom and download return image by image as they are re-made (watch `journalctl -u astrocaption-dev -f`).
3. A gallery picture: the mark is in the corner on the page, when zoomed into that corner, with Labels off, and in the downloaded file.
4. Your own Images page and the editor's export: no mark.
5. Judge the look on a bright nebula and on dark sky: size, opacity, legibility.
6. Change the text, save: the old mark stays until each picture is re-made, then the new one shows.
7. Untick, save: the clean pictures are back at once.
