# Gallery copy status on the Images page (#333, PR 2 of 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Images page tells the owner, per card and in one line at the top, when a published image's gallery copies are being made or could not be made, and lets them retry.

**Architecture:** The server side merged as PR #352: `ImageOut.gallery`, `GET /api/images/gallery-problems`, `POST /api/images/gallery-retry`, `POST /api/images/{id}/gallery-retry`, `GET /api/images?gallery=not_ready`. This PR adds the client calls, a `gallery` key to the list query (URL, chip), a pure copy table, the card line with Retry, the page notice, and extends the existing 3-second poll. Two small server fixes deferred from #352's review ride along.

**Tech Stack:** React + TypeScript (vitest, Testing Library), FastAPI + SQLite (pytest). No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-11-gallery-copy-status-design.md` ("The Images page", "API"). SPEC.md § 5.5 and § 8; milestone Later (post-v1). Closes #333.

## Global Constraints

- No exception text, file path or traceback on the page; the failed line points at the server log and nothing more.
- Nothing here reaches a logged-out visitor: `viewerSearch` never carries `gallery`; the public routes are unchanged except the download link fix in Task 1.
- Copy is exactly as in the table in Task 3 and the notice in Task 4.
- UI follows the settled patterns: `.meta` muted text, `.error` colour, `.notice`, `button.secondary`, `Chip`. No new colours.
- Vitest is run from `frontend/` (`cd frontend && npx vitest run …`), never with `npm --prefix` from the repo root.
- No commit before the owner's smoke test on :5173 (the change is visible). Then two commits, staged by path: the server fixes, the Images page.
- Never touch `data/` without the owner's say-so.

## Review Focus

1. A retry that fails again while the owner watches: the card goes preparing → failed and the notice returns, with no reload. (Task 4 test.)
2. A failure on an image beyond "Show more": the notice shows it though no such card is on screen. (Task 4 test.)
3. The poll stopping: once nothing is solving and nothing is preparing, no request is sent every 3 seconds. (Task 4 test.)
4. An older server answer without `gallery` (a cached page against a restarted older build) or `gallery: null`: the card shows nothing and does not throw. (Task 3 test.)
5. A hand-edited `?gallery=anything`: reads as no filter. (Task 2 test.)

---

### Task 1: Two server fixes deferred from #352

**Files:**
- Modify: `backend/app/db.py` (`_list_images`, `list_images`, `_filter_conditions` or a sibling)
- Modify: `backend/app/api/gallery.py` (`gallery_item`)
- Test: `backend/tests/test_images_gallery_copies.py`, `backend/tests/test_gallery.py`

**Interfaces:**
- Produces: `GET /api/images?gallery=not_ready&before=<id>` answers 200 when `<id>` is an image that has since left the not-ready set; still 410 for an id that is no row, or no row of the *other* filters.

- [ ] **Step 1: failing tests**
  - `test_show_more_under_not_ready_pages_on_after_its_cursor_image_is_mended`: two failed published images (older `a`, newer `b`); make `b`'s copies current and clear its failure (`gallery-retry` then let the worker run); `GET /api/images?gallery=not_ready&before=<b>` → 200, ids `[a]`.
  - `test_show_more_under_not_ready_is_gone_for_a_deleted_cursor`: same, but `b` deleted → 410.
  - in `test_gallery.py`, `test_no_download_link_while_the_stamped_download_file_is_missing`: watermark on, stamped download made, delete `annotated.jpg` from the download set leaving `meta.json` → `GET /api/gallery/<id>` has `export_url` null, and the list item too.
- [ ] **Step 2:** run them; expected: first FAILS with 410, second passes already (pins it), third FAILS with a non-null `export_url`.
- [ ] **Step 3:** `ListFilter.ids` narrows the page but is not part of the cursor check: in `_list_images` the cursor row is looked up under every condition except the id set, and the id set is applied to the page query only. The other callers of `_filter_conditions` keep the id set. `gallery_item` offers `export_url` only when `download_exists(settings, rec.id)`.
- [ ] **Step 4:** `cd backend && .venv/bin/pytest tests/test_images_gallery_copies.py tests/test_gallery.py tests/test_db.py -q` → all pass.

**Ruling recorded here (third deferred finding):** the repeated small file reads in `effect_of` stay. They run in a thread, only for published images, and every 3 seconds only while something is preparing; a few hundred page-cached reads of sub-kilobyte files. Cost if wrong: a little CPU during a re-make on a very large library.

### Task 2: Client calls and the `gallery` list filter

**Files:**
- Modify: `frontend/src/api.ts`, `frontend/src/pages/listQuery.ts`, `frontend/src/pages/ListFilters.tsx`
- Modify (fixtures, add `gallery: null`): `frontend/src/editor/testDoc.ts`, `frontend/src/pages/ImageCard.test.tsx`, `frontend/src/pages/ImagesPage.test.tsx`
- Test: `frontend/src/pages/listQuery.test.ts`, `frontend/src/pages/ListFilters.test.tsx`

**Interfaces — Produces:**
```ts
// api.ts
export type GalleryState = 'ok' | 'preparing' | 'failed'
export type GalleryEffect = 'hidden' | 'outdated' | 'no_zoom' | 'no_download' | 'no_plain_zoom'
export interface GalleryCopies { state: GalleryState; effect: GalleryEffect | null }
export interface GalleryProblems { failed: number; preparing: number }
// ImageOut gains:  gallery: GalleryCopies | null
// PageQuery gains: gallery?: 'not_ready'      (paged() writes it after `published`)
api.galleryProblems(): Promise<GalleryProblems>            // GET  /api/images/gallery-problems
api.galleryRetry(id: string): Promise<ImageOut>            // POST /api/images/{id}/gallery-retry
api.galleryRetryAll(): Promise<{ queued: number }>         // POST /api/images/gallery-retry
// listQuery.ts
ListQuery.gallery: 'not_ready' | null    // URL key `gallery`, written after `published`
export const GALLERY_NOT_READY_LABEL = 'Gallery copies not ready'
```

- [ ] **Step 1: failing tests**
  - `listQuery.test.ts`: `readListQuery('gallery=not_ready')` → `gallery: 'not_ready'`; `gallery=x` → null; `writeListQuery` puts it after `published` and drops `before`; `toPageQuery` carries it; `isFiltered` true with only it set; `viewerSearch` never carries it.
  - `ListFilters.test.tsx`: with `owner` and `gallery: 'not_ready'` a pressed chip `Gallery copies not ready ×` shows in a group labelled "Gallery"; pressing it calls `onChange({ gallery: null })`; it is absent when unset, and absent without `owner`; it counts in the phone Filters badge.
- [ ] **Step 2:** `cd frontend && npx vitest run src/pages/listQuery.test.ts src/pages/ListFilters.test.tsx` → the new tests FAIL.
- [ ] **Step 3:** implement as the Interfaces block says. The chip follows the Catalogue-entry chip: shown only when set, a press removes it, there is no way to pick it in the bar.
- [ ] **Step 4:** same command → pass; `npx tsc --noEmit` clean (the fixtures).

### Task 3: The card line and Retry

**Files:**
- Create: `frontend/src/pages/galleryCopies.ts`, `frontend/src/pages/galleryCopies.test.ts`
- Modify: `frontend/src/pages/ImagesPage.tsx` (`ImageCard`), `frontend/src/styles.css`
- Test: `frontend/src/pages/ImageCard.test.tsx`

**Interfaces — Produces:**
```ts
/** The card's line for a published image's copies; null when there is nothing to say. */
export function galleryLine(copies: GalleryCopies | null | undefined): { text: string; failed: boolean } | null
export const SERVER_LOG_HINT = 'The server log has the details.'
```

Copy (exact):

| state | effect | text |
|---|---|---|
| preparing | hidden | Not in the gallery yet: its watermarked copies are being made. |
| preparing | any other | Preparing the gallery copies… |
| failed | hidden | Not in the gallery: its watermarked copies could not be made. |
| failed | outdated | Visitors still see the previous version: its watermarked copies could not be re-made. |
| failed | no_zoom | No zoom for visitors: its zoom tiles could not be made. |
| failed | no_download | No download for visitors: its watermarked download could not be made. |
| failed | no_plain_zoom | No zoom without labels for visitors: its tiles could not be made. |

`ok`, null, undefined, or a not-ok state with a null effect → null.

- [ ] **Step 1: failing tests**
  - `galleryCopies.test.ts`: every row of the table; the four null cases.
  - `ImageCard.test.tsx`: a published image with `{state:'preparing', effect:'no_zoom'}` shows the preparing sentence in `.meta` style and no Retry; `{state:'failed', effect:'hidden'}` shows its sentence with class `error`, `title` = `SERVER_LOG_HINT`, and a **Retry** button; pressing Retry calls `api.galleryRetry(id)` once, disables the card's buttons while it runs, then calls `onChange`; a refused retry (ApiError 409 "Publish the image first.") shows that sentence on the card; `gallery: null` and a fixture with the key deleted render no line.
- [ ] **Step 2:** `npx vitest run src/pages/galleryCopies.test.ts src/pages/ImageCard.test.tsx` → new tests FAIL.
- [ ] **Step 3:** implement. The line is its own paragraph `p.gallery-copies` directly under the card's meta row (not inside it, so it wraps cleanly on a phone), `meta` or `error` by `failed`, with the secondary Retry button inline after the text; Retry goes through the card's existing `run()`.
- [ ] **Step 4:** same command → pass.

### Task 4: The notice, Show them, Retry all, and the poll

**Files:**
- Modify: `frontend/src/pages/ImagesPage.tsx`, `frontend/src/styles.css`
- Test: `frontend/src/pages/ImagesPage.test.tsx` (add `galleryProblems`, `galleryRetryAll` to the mocked api; default `galleryProblems` → `{failed: 0, preparing: 0}` in `beforeEach` so the existing tests stand)

**Behaviour:**
- `problems: GalleryProblems | null`, read on mount (beside the config), in every `refresh`, and in the poll tick as below. Its failure is the page's error like any other part of a refresh.
- Notice, only while `problems.failed > 0`, above the filters, `div.notice.error.gallery-notice` with `role="status"`:
  `1 published image has a gallery problem.` / `N published images have a gallery problem.` then **Show them** (secondary; sets `gallery: 'not_ready'`; not rendered while that filter is already set) and **Retry all** (secondary; disabled while its request runs; `api.galleryRetryAll()` then `refresh()`; a failure shows on the page's error line).
- The poll (`POLL_MS`) runs while any row is solving, any row's `gallery.state` is `preparing`, or `problems.preparing > 0`. A tick fetches the solving and the preparing rows by id and merges them as today; it also reads the count when any row is preparing or `problems.preparing > 0`. When the `failed` number differs from the one held, the tick ends with a full `refresh()`.

- [ ] **Step 1: failing tests** (fake timers, as the file does)
  - "shows the notice in the singular and the plural, and nothing at zero".
  - "Show them puts gallery=not_ready in the URL, lists with it, and leaves the notice without that button".
  - "Retry all asks the server, then refreshes the list and the count".
  - "a preparing row is re-fetched every 3 s and its line goes when it is ok; the poll then stops" (advance two more ticks: no further `api.image` or `api.galleryProblems` calls).
  - "the count is re-read while anything is preparing, with no such row on screen, and a rise in failed refreshes the list and shows the notice" (Review Focus 1 and 2).
  - "a retried card that fails again turns failed without a reload".
- [ ] **Step 2:** `npx vitest run src/pages/ImagesPage.test.tsx` → the six FAIL, the existing ones pass.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** same command → all pass; then `npx vitest run` (whole frontend) → all pass.

### Task 5: Docs, full checks, review, smoke, PR

- [ ] `docs/SPEC.md` § 5.5: the Images page paragraph of the "Gallery copies and what the owner is told (#333)" bullet (card line, notice, Show them, Retry all, the poll rule); § 8: `before` under `gallery=not_ready` is not refused for an image that left the set; the public item's download link needs the file.
- [ ] `docs/INSTALL.md`, "A published image is missing from the gallery, or has no zoom": lead with what the Images page now shows and the Retry buttons; the log line stays as the second step.
- [ ] `make lint test` → green. `make e2e` → 29 passed, 1 skipped (no new browser spec: a failed cut cannot be staged honestly there; if an existing spec trips on the new "Preparing…" line, fix the spec's locator, not the page).
- [ ] Final review: one fresh reviewer on the whole diff, with this plan's Review Focus.
- [ ] `sudo systemctl restart astrocaption-dev`; owner smoke on **http://localhost:5173/** :
  1. Publish an exported image: "Preparing the gallery copies…" shows and goes by itself.
  2. Config → watermark on: published cards read "Not in the gallery yet: …", then clear.
  3. A staged failure (needs the owner's OK, since it touches dev `data/`: one image's tile folder made read-only, restored afterwards): the card's red line and Retry, the notice, Show them, Retry all; after the folder is restored, Retry clears it.
  4. Phone width: the line and the notice wrap; buttons reachable.
- [ ] After the owner's go: two commits staged by path (`fix:` Task 1; `feat:` Tasks 2–5), push, `gh pr create` ("Closes #333"), `gh pr checks --watch`, stop and ask before merging.
