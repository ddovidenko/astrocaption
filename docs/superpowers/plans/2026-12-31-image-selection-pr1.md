# Image selection, PR 1: ticking, the bar, tags and publish — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the Images page the owner ticks photos (whole card as the target) or selects all that match, and from a bar at the foot sets their telescope and site, publishes or unpublishes them.

**Architecture:** The selection is page state (`selection.ts`, a pure reducer). Each action is one owner route that takes a target, either `ids` in the body or the list's filters in the query string, runs a dry run for numbers and then a write that is refused if the numbers moved. The tags route gains `ids`; a new `POST /api/images/published` follows the same pattern. Delete is PR 2.

**Tech Stack:** FastAPI, Pydantic, stdlib sqlite3; React + TypeScript; pytest, vitest, Playwright. No new dependency, no schema change.

**Spec:** `docs/superpowers/specs/2026-12-31-image-selection-design.md`. SPEC.md § 5.2, § 8.

## Global Constraints

- A target is exactly one of `ids` (1 to 500, unique) or the list's filter query parameters; both together is 422. An id that no longer exists is left out and not an error.
- Every write sends back the dry run's numbers (`expect`) and is refused with 409 `The photos have changed since they were counted. Check the numbers again.` before any row changes.
- Bulk publish does per changed photo what `set_published` does (tile queue or forget, `ai_worker.on_published`), and nothing for a skipped one. It stamps `updated_at` as the single route does; the tags route keeps its no-stamp rule for busy rows.
- A click on a card's button, picker, link, field, label or title never ticks the card.
- The exported picture at the card's foot is no longer a link; it ticks the card.
- Changing the search or a filter clears the selection; Show more keeps it; unticking a card while all are selected returns to the hand-ticked set without that card.
- No Delete in the bar in this PR (PR 2 adds it).
- Owner routes only; responses carry no paths or raw exception text; logs carry counts only.
- Example names in tests and docs: "Seestar S30", "Cherry Springs Park, PA". Never a real home location.
- No commit before the owner's smoke test on :5173; stage by path.

## Review Focus

1. **A click on a control inside a card bubbling to the card** (a picker's option, the rename field, Export's label, a nova link, the retry buttons): must not tick. Test in Task 4 over every interactive element kind.
2. **Publish of a selection where every photo is skipped or already published:** the confirm says nothing will change and offers only Close; the write is never sent. Test in Task 5.
3. **A ticked photo deleted in another tab before the write:** dry run counts it out, the write succeeds for the rest, the selection drops it after the refresh. Test in Task 1 (route) and Task 5 (page).
4. **"All that match" with the gallery=not_ready filter** (an id set that is a moment's answer): the published route uses the same `_list_filter` as the list, so it matches what the list shows. Test in Task 2.
5. **Bulk publish with the AI overview on:** `on_published` is called once per changed photo, never for a skipped or already-published one. Test in Task 2.

---

### Task 1: `ids` as a target on the tags route

**Files:** Modify `backend/app/models.py`, `backend/app/api/images.py`, `backend/tests/test_tags_bulk.py`.

**Interfaces — Produces:**

```python
MAX_BULK_IDS = 500
class BulkTarget(BaseModel):            # mixin for bulk requests
    ids: list[str] | None = None        # 1..500, unique; None = the query-string filters
class BulkTagsRequest(TagsRequest, BulkTarget): ...
async def _bulk_filter(body_ids, settings, tile_worker, q, status_filter, published, kind, since, until, entry, gallery) -> ListFilter
BOTH_TARGETS = "Give the photos by id or by the list's filters, not both."
```

`_bulk_filter` returns `ListFilter(ids=frozenset(ids))` for ids (422 `BOTH_TARGETS` when any filter parameter was also given) and `_list_filter(...)` otherwise.

- [ ] **Step 1: failing tests:** by ids only those photos change, others matching nothing else are untouched; an unknown id among them is left out (`matched` counts the rest); 501 ids → 422; a duplicate id → 422; an empty list → 422; ids with `?q=x` → 422 with `BOTH_TARGETS`; `expect` from a dry run by ids, then one of the photos deleted → 409 and nothing written; a busy photo by id keeps its `updated_at`.
- [ ] **Step 2:** `backend/.venv/bin/pytest backend/tests/test_tags_bulk.py -q`. Expected: the new tests FAIL.
- [ ] **Step 3:** implement. **Step 4:** PASS, with `backend/tests/test_tags.py`.

### Task 2: `POST /api/images/published`

**Files:** Modify `backend/app/db.py`, `backend/app/models.py`, `backend/app/api/images.py`. Create `backend/tests/test_publish_bulk.py`.

**Interfaces — Consumes:** `BulkTarget`, `_bulk_filter`, `CountsMoved`. **Produces:**

```python
@dataclass(frozen=True)
class BulkPublished: matched: int; changed: int; unsolved: int; unexported: int; already: int; changed_ids: tuple[str, ...]
Database.publish_matching(filter: ListFilter, published: bool, *, why_not: Callable[[ImageRecord], Literal["unsolved", "unexported"] | None], dry_run: bool, expect: tuple[int, int, int, int, int] | None = None) -> BulkPublished
class PublishSkipped(BaseModel): unsolved: int; unexported: int; already: int
class BulkPublishCounts(BaseModel): matched, changed, unsolved, unexported, already   # StrictInt >= 0, extra forbid
class BulkPublishRequest(BulkTarget): published: StrictBool; dry_run: bool = False; expect: BulkPublishCounts | None = None
class BulkPublishOut(BaseModel): matched: int; changed: int; skipped: PublishSkipped; applied: bool
```

`publish_matching` reads the filter's rows in one transaction (immediate for a write), classes each row (already in the wanted state → `already`; for publish, `why_not(rec)` → `unsolved`/`unexported`; else changed; unpublish never asks `why_not`), raises `CountsMoved` on an `expect` mismatch before any UPDATE, then sets `published` on the changed rows with the stamp. The route's `why_not` is "unsolved" unless the row is solved, "unexported" unless `export_exists(settings, rec)`. After a write the route does, per changed id, what `set_published` does. Declared before the `/{image_id}` routes. Log line: counts only.

- [ ] **Step 1: failing tests:** publish by ids over one exported, one solved-not-exported, one unsolved, one already published → `{matched: 4, changed: 1, skipped: {unsolved: 1, unexported: 1, already: 1}}` on the dry run with nothing written, and the same with `applied: true` on the write; the single photo is published and the others unchanged; the tile worker's `enqueue` and the AI worker's `on_published` were called for the changed photo only (fakes as the existing publish tests use); unpublish by filter (`?published=true`) changes all published and calls `forget`; `expect` mismatch → 409, nothing changed; the `gallery=not_ready` filter matches what `GET /api/images?gallery=not_ready` lists; ids with filters → 422; signed out → 401; `published` not a JSON boolean → 422.
- [ ] **Step 2:** `pytest backend/tests/test_publish_bulk.py -q`. Expected: FAIL (404/405). **Step 3:** implement. **Step 4:** PASS with `backend/tests/test_gallery.py`.

### Task 3: Client calls and the selection reducer

**Files:** Modify `frontend/src/api.ts`, `frontend/src/api.test.ts`. Create `frontend/src/pages/selection.ts`, `frontend/src/pages/selection.test.ts`.

**Interfaces — Produces:**

```ts
export type BulkTargetArg = { ids: string[] } | { page: PageQuery }
api.setTagsFor(target: BulkTargetArg, change: BulkTagsChange): Promise<BulkTagsOut>      // replaces setTagsForAll
api.setPublishedFor(target: BulkTargetArg, change: { published: boolean; dry_run: boolean; expect?: BulkPublishCounts }): Promise<BulkPublishOut>
export const MAX_BULK_IDS = 500
// selection.ts
export interface Selection { ticked: ReadonlySet<string>; all: boolean }
export const NONE: Selection
export function toggle(s: Selection, id: string): Selection      // while `all`: back to ticked without id
export function selectAll(s: Selection): Selection
export function pruned(s: Selection, present: Iterable<string>): Selection   // drops ticked ids no longer listed
export function isSelected(s: Selection, id: string): boolean
export function count(s: Selection, matching: number | null): number | null   // all → matching
export function target(s: Selection, page: PageQuery): BulkTargetArg
```

- [ ] **Step 1: failing tests:** reducer cases above including "select all, untick one → the hand-ticked set from before without it" and `pruned` keeping `all`; `api` sends ids in the body with no filter query, and filters in the query with no `ids` key.
- [ ] **Step 2:** `cd frontend && npx vitest run src/pages/selection.test.ts src/api.test.ts`. Expected: FAIL. **Step 3:** implement; update `BulkTagsDialog` call sites to `setTagsFor({ page }, …)`. **Step 4:** PASS.

### Task 4: Ticking a card

**Files:** Modify `frontend/src/pages/ImagesPage.tsx` (`ImageCard`), `frontend/src/pages/ImageCard.test.tsx`, `frontend/src/styles.css`.

**Interfaces — Produces:** `ImageCard` props `selected?: boolean`, `onSelect?: (id: string) => void`. Without `onSelect` the card is as today except the picture (no link).

- A checkbox `aria-label="Select {title}"` at the start of the title row.
- `onClick` on the `<article>`: ignored when `e.target.closest('a, button, input, select, textarea, label, summary, [role="button"], .title-button, .rename')` is set, when the click ends a text selection (`window.getSelection()?.toString()`), or when `e.defaultPrevented`; else `onSelect(id)`.
- The picture: `<img>` without the `<a>`; inside the card, so a click ticks.
- `.card.selected` accent outline and lifted background; `.card.selectable` pointer cursor and brighter border on hover.

- [ ] **Step 1: failing tests:** clicking the card's meta line calls `onSelect`; clicking the checkbox calls it once (not twice); clicking each of: Edit link, Export button, a tag picker, the title button, the rename field, Delete, a nova link, the download link does not; the picture is not inside a link and a click on it calls `onSelect`; `selected` sets `aria-checked`/checked and the class.
- [ ] **Step 2:** `npx vitest run src/pages/ImageCard.test.tsx`. Expected: FAIL. **Step 3:** implement. **Step 4:** PASS.

### Task 5: The bar, the confirms and the page

**Files:** Create `frontend/src/pages/SelectionBar.tsx`, `SelectionBar.test.tsx`, `frontend/src/pages/BulkPublishDialog.tsx`, `BulkPublishDialog.test.tsx`. Modify `frontend/src/pages/BulkTagsDialog.tsx` (+ test), `frontend/src/pages/bulkTags.ts`, `frontend/src/pages/ImagesPage.tsx` (+ test), `frontend/src/styles.css`.

**Interfaces — Consumes:** Task 3. **Produces:**

```tsx
<SelectionBar selection={s} matching={n | null} tagsOffered={bool} onSelectAll onClear onTags onPublish onUnpublish />
<BulkPublishDialog target={BulkTargetArg} publish={boolean} onClose onDone={(r: BulkPublishOut) => void} onFailed />
<BulkTagsDialog … target={BulkTargetArg} selected={number | null} />   // replaces page + filtered
publishSummary(r: BulkPublishOut, publish: boolean): string
```

- Bar: `.selection-bar` styled as `.unsaved-bar` (fixed foot, `role="region"`, `aria-label="Selected photos"`); count line `role="status"`: "1 selected", "3 selected", "All 55 that match are selected"; "Select all N that match" only when `matching > ticked.size` and not `all`; more than 500 ticked → actions `aria-disabled` with the sentence from the design. The page gets bottom padding while it shows.
- `matching` comes from one dry run of the tags route by the page's filters, re-read when the query changes or the list refreshes while something is selected.
- `BulkPublishDialog`: dry run on open; confirm text per the design ("Publish 4 photos? 2 will be skipped: 1 is not solved, 1 has no export yet."; unpublish: "Unpublish 5 photos? Visitors will no longer see them."); nothing to change → "None of these photos can be published: …" / "None of these photos is published." with Close only; write with `expect`; 409 → message and recount; unknown outcome → the tag dialog's wording, recount and `onFailed`; same focus, Escape, backdrop and Tab-trap rules as `BulkTagsDialog` (share its shell if that is less code).
- `BulkTagsDialog` first line by ids: "For the 3 photos you selected." / "For the 1 photo you selected."
- Page: `selection` state keyed to `queryKey` (a change clears it); `pruned` after each full refresh; cards get `selected`/`onSelect`; today's "Set telescope and site…" button is removed and its result line becomes the page's one result line for every action; a successful write clears the selection and refreshes.

- [ ] **Step 1: failing tests** for each bullet (bar states; dialog wording for mixed, all-skipped, singular; 409 and unknown-outcome paths; page: tick two → bar "2 selected", change search → bar gone, Show more keeps, select all then untick one → "1 selected" when one was hand-ticked before; publish done → result line, selection cleared, list refreshed; the old button is gone).
- [ ] **Step 2:** `npx vitest run src/pages/SelectionBar.test.tsx src/pages/BulkPublishDialog.test.tsx src/pages/BulkTagsDialog.test.tsx src/pages/ImagesPage.test.tsx`. Expected: FAIL. **Step 3:** implement. **Step 4:** PASS.

### Task 6: Docs, browser spec, full checks

**Files:** Modify `docs/SPEC.md` (§ 5.2, § 8), `docs/INSTALL.md`, `frontend/e2e/bulk-tags.spec.ts` (the dialog now opens from the bar). Create `frontend/e2e/selection.spec.ts`.

- [ ] **Step 1:** Playwright: tick a card by clicking its body, the bar reads "1 selected"; "Select all N that match" then untick → back to none/ticked; open "Set telescope and site…" from the bar and apply (the existing spec, re-pointed); publish from the bar with an exported and a not-exported photo selected and read the result line; the bar fits a 393 px window; restore state in `finally`.
- [ ] **Step 2:** `make lint`, `make test`, `make e2e`. Expected: all pass.
- [ ] **Step 3:** whole-change review and silent-failure pass; fix with tests; restart `astrocaption-dev`; the owner's smoke test on :5173. No commit before it.
