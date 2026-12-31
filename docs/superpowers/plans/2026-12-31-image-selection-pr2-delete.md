# Image selection, PR 2: Delete from the bar — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The bar of selected photos on the Images page gets "Delete…", which deletes the photos ticked by hand after a confirm with numbers, and never "all that match".

**Architecture:** A new owner route `POST /api/images/delete` takes ids only (its model has no filter form), counts first (how many still exist, how many of those are published) and writes only when those numbers still hold. Rows go in one transaction; then, per deleted photo, what the single delete does (the tile worker forgets it, its files are removed off the event loop). The page sends only ticked ids that are on the page.

**Tech Stack:** FastAPI, Pydantic, stdlib sqlite3; React + TypeScript; pytest, vitest, Playwright. No new dependency, no schema change.

**Spec:** `docs/superpowers/specs/2026-12-31-image-selection-design.md` (Delete in "The actions", "API", anti-goals). SPEC.md § 5.2, § 8.

## Global Constraints

- Delete acts on hand-ticked photos only. With "all that match" selected the button is `aria-disabled` with: "Delete works on photos you ticked yourself, not on “all that match”. Clear, then tick the ones to delete."
- The request names ids (1 to 500, unique, never null); there is no filter form, and a request without `ids` is 422.
- An id that no longer exists is left out. `expect` is `{matched, published}`; a mismatch is 409 `The photos have changed since they were counted. Check the numbers again.` and deletes nothing.
- A ticked photo that is not on the page ("N not shown") is not deleted: the page sends only ticked ids among the loaded cards, and the confirm says how many were left out.
- All rows or none. A file removal or a tile-worker call that fails afterwards is logged (no ids) and does not fail the request or stop the others.
- Confirm wording: "Delete 3 photos? Their files, labels and gallery copies go with them. This cannot be undone." plus, when some are published, "2 of them are published and will leave the gallery." Button "Delete 3 photos", in the danger style; focus starts on Cancel.
- Owner only; responses carry no paths or exception text; logs carry counts only.
- No commit before the owner's smoke test on :5173; stage by path.

## Review Focus

1. **A delete that reaches more than the owner saw:** ids ∪ anything else — a filter parameter on the URL, `ids` missing, null or empty, "all that match" on the page, a ticked photo off the page. Tests in Task 1 and Task 3.
2. **A photo published elsewhere between the count and the confirm:** the write is refused and recounted, and the confirm then says it is published. Task 1, Task 2.
3. **A file removal failing for one photo:** the answer is still 200, the other photos' files are removed, the rows are gone. Task 1.
4. **A photo being solved while deleted:** deleted like any other, as the card's Delete does; the worker's later write to a missing row must not crash (check what the single delete relies on). Task 1.
5. **The selection after a delete:** cleared, the list re-read, the result line said, and no tick reappears on a photo that takes a deleted one's place. Task 3.

---

### Task 1: `POST /api/images/delete`

**Files:** Modify `backend/app/db.py`, `backend/app/models.py`, `backend/app/api/images.py`. Create `backend/tests/test_delete_bulk.py`.

**Interfaces — Produces:**

```python
@dataclass(frozen=True)
class BulkDeleted: matched: int; published: int; deleted_ids: tuple[str, ...] = ()
Database.delete_many(ids: Collection[str], *, dry_run: bool, expect: tuple[int, int] | None = None) -> BulkDeleted
class BulkDeleteCounts(BaseModel): matched, published      # StrictInt >= 0, extra forbid
class BulkDeleteRequest(BaseModel): ids (required, 1..500, unique strings); dry_run: bool = False; expect: BulkDeleteCounts | None = None   # extra forbid
class BulkDeleteOut(BaseModel): matched: int; published: int; applied: bool
```

- [ ] **Step 1: failing tests:** dry run counts existing and published and deletes nothing; the write deletes exactly those rows and their upload and render folders, and calls the tile worker's `forget` for each; an unknown id is left out; `expect` mismatch (one published since, one deleted since) → 409 and nothing deleted; no `ids`, `ids: null`, `[]`, 501, a duplicate, an extra key → 422; a filter parameter on the URL changes nothing about which photos go (only the named ones); a file removal that raises for one photo → 200, the others' files gone, all rows gone; a solving photo is deleted; signed out → 401.
- [ ] **Step 2:** `backend/.venv/bin/pytest backend/tests/test_delete_bulk.py -q`. Expected: FAIL (404/405). **Step 3:** implement, the route declared before `/{image_id}`. **Step 4:** PASS, with `backend/tests/test_api.py -k delete`.

### Task 2: Client call and the confirm

**Files:** Modify `frontend/src/api.ts` (+ test). Create `frontend/src/pages/BulkDeleteDialog.tsx`, `BulkDeleteDialog.test.tsx`; extend `frontend/src/pages/bulkPublish.ts` → add `deleteQuestion`, `deleteSummary` (+ tests).

**Interfaces — Produces:** `api.deleteFor(ids: string[], change: { dry_run: boolean; expect?: { matched: number; published: number } }): Promise<BulkDeleteOut>`; `<BulkDeleteDialog ids={string[]} leftOut={number} onClose onDone={(r: BulkDeleteOut) => void} onFailed />`; `deleteQuestion(found, leftOut): { can: boolean; lines: string[] }`; `deleteSummary(r): string` ("3 photos deleted.").

- [ ] **Step 1: failing tests:** wording for 1 and many, with and without published ones, with `leftOut` ("1 selected photo is not shown here and is left alone."), none left ("These photos no longer exist." with Close only); count first with focus on Cancel; write with `expect`; 409 → message and recount; unknown outcome wording; Escape and backdrop cancel except while deleting; the button is the danger style and reads "Delete 3 photos".
- [ ] **Step 2:** `npx vitest run src/pages/BulkDeleteDialog.test.tsx src/pages/bulkPublish.test.ts src/api.test.ts`. Expected: FAIL. **Step 3:** implement with `useModalKeys`. **Step 4:** PASS.

### Task 3: The bar and the page

**Files:** Modify `frontend/src/pages/SelectionBar.tsx` (+ test), `frontend/src/pages/ImagesPage.tsx` (+ test), `frontend/src/styles.css`.

- Bar: `onDelete` prop and a "Delete…" button in the danger style after Unpublish; `aria-disabled` with its reason line while `selection.all`; also off past 500 ticks. Four buttons on a phone: two rows of two.
- Page: `openBulk('delete')` freezes `ids` = ticked ids that are on the page and `leftOut` = the rest; `bulkFinished(deleteSummary(result))`.

- [ ] **Step 1: failing tests:** bar: Delete calls `onDelete` when ticked; with all that match it is disabled, says why and does not call; page: tick two → Delete… → `api.deleteFor(['a','b'], …)` dry run then write → result line "2 photos deleted.", selection cleared, list re-read; a ticked photo off the page is not in the ids and the dialog says it was left alone; "all that match" → Delete does nothing.
- [ ] **Step 2:** run the bar and page tests. Expected: FAIL. **Step 3:** implement. **Step 4:** PASS.

### Task 4: Docs, browser spec, full checks

**Files:** Modify `docs/SPEC.md` (§ 5.2, § 8), `docs/INSTALL.md`, `frontend/e2e/selection.spec.ts`.

- [ ] **Step 1:** Playwright: upload a throwaway photo, tick it, Delete… from the bar, confirm, see "1 photo deleted." and the card gone; with all that match selected Delete is disabled and says why.
- [ ] **Step 2:** `make lint`, `make test`, `make e2e`. Expected: all pass.
- [ ] **Step 3:** whole-change review and silent-failure pass; fix with tests; restart `astrocaption-dev`; the owner's smoke test on :5173. No commit before it.
