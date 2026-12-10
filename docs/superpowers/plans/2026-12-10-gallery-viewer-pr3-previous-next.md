# Gallery viewer PR 3: Previous / Next — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (the owner chose native execution) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A visitor in the viewer steps to the previous and next image of the list they came from, sees "n of N", and returns to that same filtered list.

**Architecture:** The list pages put their public filter in the link to `/gallery/:id`. The viewer reads it from its own URL, asks a new public route for the neighbours within that filter, and carries the same query on its Previous, Next and Back links. No client-side list cache: a direct link and a reload work the same as a click.

**Tech Stack:** FastAPI + SQLite (keyset on `rowid`, as the list), React + react-router, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-08-gallery-viewer-design.md` (API and Viewer sections); SPEC § 5.5 and § 8. Issue #303, milestone "Later (post-v1)".

## Global Constraints

- Public routes are read-only and never expose unpublished images: a neighbour is always a row the list itself would show (published, solved, export files present).
- Every miss is the one 404 `Image not found.`; the whole router is 404 with the gallery off.
- API responses carry ids only, never paths or exception text.
- The route answers `HEAD` as well as `GET` (#233) and is added to the public-route allowlist in `backend/tests/test_auth_api.py`.
- No new dependency. No change to either renderer; `e2e/parity.spec.ts` must still pass.
- Order is the list's: newest first by `rowid`. **Previous is the newer image, Next the older one.**
- Never put pinch on a manual smoke list. Smoke test on :5173.

## Decisions in this plan (to confirm with the owner)

1. **Keys:** `←` `→` step to the previous / next image while the picture is fitted (or not yet zoomable), and pan once it is zoomed. `↑` `↓` always pan. The on-screen arrows always step.
2. **"n of N"** is added to the neighbours answer (`position`, `total`); the design named only `previous` and `next`.
3. **Stepping replaces the history entry**, so the browser's Back goes to the list, not back through every picture viewed.
4. **Back and `Esc`** return to the list with the same filter, from its top (the Show more position is not kept, as today).

## Review Focus

- A published row whose export files were removed by hand: the list skips it, so Previous / Next must skip it too, not land on a 404.
- The image is not in the filtered set (a hand-edited or stale query): no arrows, no count, the picture still shows.
- A neighbours answer that arrives after the visitor stepped again must be dropped.
- An invalid filter value in the viewer's URL (bad `entry`, bad day): the viewer must not fail; it reads as no filter, exactly as the list page reads it.
- The first and the last image: one arrow absent, the key does nothing, no wrap-around.

---

### Task 1: `published_neighbours` in the database

**Files:**
- Modify: `backend/app/db.py` (beside `list_published_images`)
- Test: `backend/tests/test_db.py` (or the file that tests `list_published_images`; follow where those tests live)

**Interfaces:**
- Produces:
  ```python
  @dataclass(frozen=True)
  class Neighbourhood:
      newer: list[ImageRecord]   # nearest first, at most `reach`
      older: list[ImageRecord]   # nearest first, at most `reach`
      position: int              # 1-based place in the filtered list, newest = 1
      total: int                 # rows in the filtered list

  def published_neighbours(self, image_id: str, filter: ListFilter = NO_FILTER, reach: int = 5) -> Neighbourhood | None
  ```
  `None` when `image_id` is not a row of the filtered gallery set. Same conditions as `list_published_images` (`_GALLERY_CONDS` + `_filter_conditions(filter)`), rows read with `_LIGHT_COLUMNS`.

- [ ] **Step 1: Write the failing tests**
  - `test_neighbours_follow_the_list_order`: five published solved images A…E inserted in that order; for C: `newer == [D, E]` by id, `older == [B, A]`, `position == 3`, `total == 5`.
  - `test_neighbours_at_the_ends`: for E `newer == []`, `position == 1`; for A `older == []`, `position == 5`.
  - `test_neighbours_respect_the_filter`: with `ListFilter(q=...)` matching A, C, E only; for C: `newer == [E]`, `older == [A]`, `position == 2`, `total == 3`.
  - `test_neighbours_of_an_image_outside_the_set_is_none`: an unpublished image, an unknown id, and a published image the filter excludes all give `None`.
  - `test_neighbours_reach_is_bounded`: 8 images, `reach=2` → two each side.
- [ ] **Step 2: Run** `cd backend && .venv/bin/pytest -q -k neighbours` — Expected: FAIL, `published_neighbours` not defined.
- [ ] **Step 3: Implement.** One connection: the row's `rowid` within the conditions (None → return None); `rowid > ? ORDER BY rowid ASC LIMIT reach` (newer); `rowid < ? ORDER BY rowid DESC LIMIT reach` (older); `COUNT(*)` with `rowid >= ?` (position) and without (total).
- [ ] **Step 4: Run** the same command — Expected: PASS.
- [ ] **Step 5: Commit** `feat: neighbours of a published image within a filter (#303)`.

### Task 2: `GET|HEAD /api/gallery/{id}/neighbours`

**Files:**
- Modify: `backend/app/models.py` (model `GalleryNeighbours`), `backend/app/api/gallery.py`, `backend/tests/test_auth_api.py` (allowlist), `docs/SPEC.md` § 8
- Test: `backend/tests/test_gallery.py`

**Interfaces:**
- Consumes: `Database.published_neighbours` (Task 1); `_visible`, `export_exists`, the `QParam`, `KindParam`, `DateParam`, `EntryParam` already imported in `gallery.py`.
- Produces: `GalleryNeighbours{previous: str | None, next: str | None, position: int | None, total: int}`.
  - `previous` = the nearest **newer** row whose `export_exists`, `next` = the nearest **older** one; rows without export files are passed over (log nothing new: the list already warns).
  - The image itself is gated by `_visible` (404 otherwise).
  - Visible but not in the filtered set: `previous = next = position = None`, `total = 0`.
  - Register the route **before** nothing it could shadow: `/{image_id}/neighbours` is a distinct path from `/{image_id}/files/{kind}`.

- [ ] **Step 1: Write the failing tests** (use the file's existing publish helpers)
  - `test_neighbours_of_a_published_image`: three published images; the middle one answers `{previous: newest, next: oldest, position: 2, total: 3}`; `HEAD` answers 200.
  - `test_neighbours_follow_each_public_filter`: one case each for `q`, `kind`, `since`/`until`, `entry`, reusing the fixtures of `test_gallery_filters_by_kind_and_upload_day` and `test_gallery_filters_by_catalogue_entry_and_lists_published_images_only`.
  - `test_neighbours_pass_over_a_row_whose_export_vanished`: three published, the middle one's render dir emptied; the newest answers `next == oldest`.
  - `test_neighbours_outside_the_filter_are_empty`: a published image with `q` that excludes it → 200 with all three `null` and `total == 0`.
  - `test_neighbours_are_404_for_unpublished_unknown_and_gallery_off`: same body `Image not found.` in each case.
  - `test_neighbours_ignore_owner_filters`: `?status=failed&published=false` changes nothing (the route does not declare them).
  - Add `"/api/gallery/{image_id}/neighbours"` to the allowlist in `test_auth_api.py`.
- [ ] **Step 2: Run** `cd backend && .venv/bin/pytest -q tests/test_gallery.py tests/test_auth_api.py -k "neighbours or public"` — Expected: FAIL with 404/405 on the new route.
- [ ] **Step 3: Implement** `get_gallery_neighbours(image_id, settings, db, q, kind, since, until, entry) -> GalleryNeighbours`.
- [ ] **Step 4: Run** `cd backend && .venv/bin/pytest -q` — Expected: all pass.
- [ ] **Step 5: SPEC § 8:** add the route with its answer and the two rules (passes over rows without files; outside the filter answers nulls).
- [ ] **Step 6: Commit** `feat: public neighbours route for the gallery viewer (#303)`.

### Task 3: The list links carry the filter

**Files:**
- Modify: `frontend/src/pages/listQuery.ts`, `frontend/src/pages/GalleryPage.tsx`, `frontend/src/api.ts`
- Test: `frontend/src/pages/listQuery.test.ts`, `frontend/src/pages/GalleryPage.test.tsx`

**Interfaces:**
- Produces:
  - `viewerSearch(query: ListQuery): string` — `''` or `?…` with only the public keys `q`, `kind`, `since`, `until`, `entry`, in `writeListQuery`'s fixed order; never `status`, `published` or `before`.
  - `api.galleryNeighbours(id: string, query: PageQuery): Promise<GalleryNeighbours>` (no session, via the existing `paged` builder on `/api/gallery/${id}/neighbours`), and `interface GalleryNeighbours { previous: string | null; next: string | null; position: number | null; total: number }`.

- [ ] **Step 1: Write the failing tests**
  - `viewerSearch(EMPTY_QUERY) === ''`.
  - `viewerSearch({...EMPTY_QUERY, q: 'M 42', kind: 'galaxy', entry: 'messier:M 42', status: 'failed', published: false})` equals `'?q=M+42&kind=galaxy&entry=messier%3AM+42'` (assert through `new URLSearchParams` so encoding details do not matter: keys are exactly `q`, `kind`, `entry`).
  - GalleryPage at `/gallery?q=orion&before=abc`: each card's link is `/gallery/<id>?q=orion`.
  - GalleryPage at `/gallery`: the link is `/gallery/<id>` with no `?`.
- [ ] **Step 2: Run** `cd frontend && npx vitest run src/pages/listQuery.test.ts src/pages/GalleryPage.test.tsx` — Expected: FAIL, `viewerSearch` not exported.
- [ ] **Step 3: Implement** the helper, the `to` on `GalleryCard`, and the API function.
- [ ] **Step 4: Run** the same command — Expected: PASS.
- [ ] **Step 5: Commit** `feat: gallery links carry the list's filter to the viewer (#303)`.

### Task 4: Previous / Next in the viewer

**Files:**
- Modify: `frontend/src/pages/GalleryImagePage.tsx`, `frontend/src/styles.css` ("Gallery viewer" block)
- Test: `frontend/src/pages/GalleryImagePage.test.tsx`

**Interfaces:**
- Consumes: `viewerSearch`, `readListQuery`, `toPageQuery` (`listQuery.ts`); `api.galleryNeighbours`; the page's existing `route` ref (stale-answer guard), `PAN` table, `zoom` state, `viewerFailed`.
- Produces (markup the browser test relies on):
  - `<Link replace className="viewer-step previous" aria-label="Previous image" title="Previous image (←)">` and `… next" aria-label="Next image" title="Next image (→)">`, each present only when that neighbour exists, to `/gallery/<id><search>`.
  - `<span className="viewer-count" data-testid="viewer-count">3 of 54</span>` inside `.viewer-what`, present only when `position` is not null.
  - Back link and `Esc` go to `/gallery<search>`.

**Behaviour to pin:**
- `search` = `viewerSearch(readListQuery(searchParams))`: an invalid value in the URL reads as unset.
- Neighbours are fetched on `[id, search]`; an answer for an id the page has left is dropped; a failed fetch leaves no arrows and no count and is logged with `console.warn` (the picture is unaffected).
- Until the new image's neighbours arrive, the previous image's arrows are not shown (no step from stale neighbours).
- `ArrowLeft` / `ArrowRight`: when `zoom === null || zoom.atMin || viewerFailed`, navigate (replace) to previous / next if there is one, else nothing; otherwise pan as today. `ArrowUp` / `ArrowDown` pan as today. Ctrl/Meta/Alt and form fields stay ignored.
- The Labels choice survives a step (the route component is not remounted; add no `key`).
- The step arrows fade with the other controls (same idle rule, same hold on focus and hover, same waking-press swallow) and are 44 px targets at mid-height on the left and right edges.
- Fetch ahead: once neighbours arrive with a `next`, read that item (`api.galleryImage`) and preload its `preview_url` and `annotated_preview_url` with `new Image()`; failures are ignored; nothing is preloaded for `previous`.

- [ ] **Step 1: Write the failing tests** (mocked `api`, the file's stand-in viewer)
  - `shows Previous and Next with the filter on their links` — at `/gallery/b?q=orion`, neighbours `{previous: 'c', next: 'a', position: 2, total: 3}` → links `/gallery/c?q=orion`, `/gallery/a?q=orion`; count reads `2 of 3`; `galleryNeighbours` was called with `('b', {q: 'orion'})`.
  - `shows no arrow where there is no neighbour` — `{previous: null, next: 'a', …}` → no "Previous image" link.
  - `shows neither arrows nor a count outside the filtered set` — all null.
  - `Back and Esc return to the filtered list` — link `to` is `/gallery?q=orion`; `Escape` navigates there.
  - `the arrow keys step while the picture is fitted and pan once it is zoomed` — stand-in reports `atMin: true` → `ArrowRight` lands on `/gallery/a?q=orion`; reports `atMin: false` → `ArrowRight` calls `pan(1, 0)` and the location is unchanged.
  - `ArrowLeft does nothing on the newest image when fitted`.
  - `the labels stay off across a step` — press `L`, step, the stand-in still receives `labels={false}`.
  - `drops a neighbours answer for an image the page has left` — resolve b's answer after stepping to a.
  - `a failed neighbours request leaves the picture and no arrows`.
  - `an invalid filter in the address reads as none` — `/gallery/b?entry=nope&since=20261` → `galleryNeighbours('b', {})` and links without `?`.
  - `fetches the next picture's previews ahead` — spy on `window.Image`; both of the next item's preview addresses are requested, none for previous.
- [ ] **Step 2: Run** `cd frontend && npx vitest run src/pages/GalleryImagePage.test.tsx` — Expected: the new tests FAIL (no such links), the existing ones pass.
- [ ] **Step 3: Implement**, then style `.viewer-step` and `.viewer-count` in the viewer block (reuse `--glass`, the pill's border and blur; add both to the idle-fade and coarse-pointer rules).
- [ ] **Step 4: Run** `make lint test` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: Previous and Next in the gallery viewer (#303)`.

### Task 5: Browser test, canonical check, docs

**Files:**
- Modify: `frontend/e2e/viewer.spec.ts`, `backend/tests/test_seo.py`, `docs/SPEC.md` § 5.5, `docs/superpowers/specs/2026-12-08-gallery-viewer-design.md` (keys line), `docs/screenshots/gallery-image.png` via `make screenshots` if the viewer's look changed

- [ ] **Step 1: e2e.** In `viewer.spec.ts`, publish a second image (helpers `uploadImage`, `ensureSolvedImage`, `ensureExported` with a second title; delete it at the end with `deleteImageIfPresent`). Then, as a visitor: open the gallery, search for a term matching both, click the newer card → the address carries `?q=`; the count reads `1 of 2`; "Next image" lands on the older one with `?q=` kept and the count `2 of 2`; `ArrowLeft` returns to the first; press `1`, then `ArrowRight` pans (address unchanged); `Esc` lands on `/gallery?q=…` with both cards; the browser's Back from the viewer after a step lands on the list, not on the other picture.
- [ ] **Step 2: Run** `make e2e` — Expected: all pass, parity included.
- [ ] **Step 3: Canonical.** Add `test_the_image_page_canonical_ignores_the_query` to `test_seo.py`: the head tags for `/gallery/<id>?q=x` name `/gallery/<id>`. Expected to pass as the code stands; if it fails, fix `seo.py` (that is then a finding, ledger it).
- [ ] **Step 4: Docs.** SPEC § 5.5: Previous / Next (order, filter carried, keys, history replace, count, no wrap); design doc: replace the "proposal" wording on the keys line with what was built.
- [ ] **Step 5: Run** `make lint test && make e2e && make build`; image under 400 MB.
- [ ] **Step 6: Commit** `test: browser coverage and docs for Previous / Next (#303)`.

Then: review ritual (`/code-review high`, silent-failure pass, `/simplify`), owner smoke test on :5173, PR with `Refs #303`.

## Smoke test for the owner (after Task 5)

1. From the gallery, open a picture: arrows at the left and right edges, "n of N" by the title.
2. Click Next a few times, then the browser's Back: you land on the list.
3. From Catalogues, follow a card (e.g. M 42) to its list and open a picture: the count is that object's images only, and "← Gallery" returns to that filtered list.
4. Fitted: `←` `→` change the picture. Zoomed in: they pan.
5. Switch Labels off and step: they stay off.
