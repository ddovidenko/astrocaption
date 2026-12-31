# Gear and location, PR 2b: tagging many photos at once — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner sets the telescope and the site of every photo the Images page's search and filters match, in one step, with the numbers shown first and an optional trim of a hand-typed "(Telescope @ Site)" from the end of titles; and Config says so before a save of a list would take tags off photos that carry an id the list does not hold.

**Architecture:** One owner route, `POST /api/images/tags`, takes the list's own query parameters (not ids) and a body naming what to change; `dry_run` answers the three numbers and writes nothing. The work is one database method that reads the matching rows, decides each row in Python (a pure function in a new `backend/app/tags.py`, which PR 3 will also compose public titles from) and writes the changed rows in one immediate transaction. The page opens a dialog (the `SkyDialog` shell: backdrop, `role="dialog"`, Escape) that reads the numbers on every change of its controls. The Config notice is two more counts on `GET /api/config`.

**Tech Stack:** FastAPI, stdlib sqlite3, Pydantic; React + TypeScript, Testing Library, vitest; one Playwright spec.

**Spec:** `docs/superpowers/specs/2026-12-30-gear-and-location-design.md`, section "Tagging (PR 2)", the two "Bulk" bullets. The Config notice is not in the spec: it closes the gap PR 2a documented in `docs/LOCKOUT.md` (owner agreed 2026-12-30 to fold it into this PR); Task 5 adds it to the spec.

## Global Constraints

- Owner-only. No public route, served HTML, sitemap or gallery response changes. `GalleryItem`/`GalleryImage` are not touched.
- Like a rename and a single tag: the bulk write never touches `exported_at`, `exported_hash`, `exported_labels_json`, the gallery copies or the AI overview. A row whose telescope, site and title all stay as they are is not written and its `updated_at` is not bumped. A row whose solve is queued or running is written without the stamp.
- An id Config does not hold is refused (422, the sentences of PR 2a: `UNKNOWN_TELESCOPE`, `UNKNOWN_SITE`). A photo's own stored id that Config does not hold counts as none when its title is judged.
- The trim rule is the spec's, exactly: the photo's telescope and site **as they will be after the change**; the text ` (Telescope @ Site)`, or ` (Telescope)` / ` (Site)` with one; the title with trailing spaces ignored must end with exactly that text (case and spacing as in Config); the text and the space before it are cut; a title that would be left empty is not changed; with neither set nothing is cut. Only that one form is tried.
- The bulk honours every filter the list has, including `gallery=not_ready` (the tile worker's id set) and `entry`; with no search and no filter it matches every photo.
- All matching rows change in one transaction or none do. No undo.
- Logs and error text never echo names, ids or titles; counts only.
- Nothing `disabled` on a control that must keep the focus: `aria-disabled` (#389). The dialog must fit a 320 px window and a phone held sideways (it scrolls inside, as `.sky-dialog` does).
- No new dependency. Component tests: `*.test.tsx`, `// @vitest-environment jsdom` on line 1, assert on the DOM.
- Stage by path. No commit before the owner's smoke test on :5173.

## Review Focus

1. A photo beyond the first page of 24 is changed, and one outside the filters is not. Task 2.
2. "Leave as it is" on one picker with trim on: the title is judged against the photo's own value for that one, so photos with different sites under one search are each trimmed by their own site. Tasks 1 and 2.
3. A title that is only the suffix (`(Seestar S30 @ Home)`) or ends with a near-miss (`... (seestar s30 @ Home)`, `...(Seestar S30 @ Home)` without the space, `... (Seestar S30 @ Home) v2`) is not changed. Task 1.
4. The numbers the dialog showed and the numbers the apply reports can differ (an upload in between): the apply recomputes and the page shows the apply's own numbers. Tasks 2 and 4.
5. A solve running on a matched row keeps its `updated_at`. Task 2.
6. Config's notice counts only ids the list does not hold; a list with unread hand-edited entries still shows it. Task 5.

---

### Task 1: The title text and the trim rule

**Files:**
- Create: `backend/app/tags.py`, `backend/tests/test_tag_text.py`

**Interfaces:**
- Produces: `suffix(telescope: str | None, site: str | None) -> str` — `" (T @ S)"`, `" (T)"`, `" (S)"` or `""`.
- Produces: `trimmed(title: str, telescope: str | None, site: str | None) -> str` — the title without that suffix under the rule above, else the title unchanged (trailing spaces of an unchanged title are kept as stored).

- [ ] **Step 1: failing tests** in `test_tag_text.py`, one parametrised table for `suffix` (four cases) and one for `trimmed`:
  - `"Gamma Cygni Nebula (Seestar S30 @ Cherry Springs Park, PA)"`, S30, Cherry Springs Park, PA → `"Gamma Cygni Nebula"`
  - same with two trailing spaces → `"Gamma Cygni Nebula"`
  - `"M 31 (Seestar S30)"`, S30, None → `"M 31"`; `"M 31 (Home)"`, None, Home → `"M 31"`
  - `"M 31 (Seestar S30)"`, S30, Home → unchanged (the full form is the only one tried)
  - `"(Seestar S30 @ Home)"` → unchanged; `"M 31(Seestar S30 @ Home)"` → unchanged; lower-case telescope → unchanged; `"... (Seestar S30 @ Home) v2"` → unchanged; neither set → unchanged
  - a title ending with the suffix twice loses one.
- [ ] **Step 2:** `backend/.venv/bin/pytest backend/tests/test_tag_text.py -q` — Expected: FAIL, no module `app.tags`.
- [ ] **Step 3:** implement both functions.
- [ ] **Step 4:** same command — Expected: PASS.

### Task 2: The database method and the route

**Files:**
- Modify: `backend/app/db.py`, `backend/app/models.py`, `backend/app/api/images.py`
- Test: `backend/tests/test_tags_bulk.py` (new)

**Interfaces:**
- Consumes: `tags.trimmed`; `ListFilter`, `_filter_conditions`, `_ids_condition`; `known_tags`, `_require_known`, `ids_named` from PR 2a.
- Produces (`models.py`): `BulkTagsRequest` (extra forbid): `equipment_id: str | None`, `site_id: str | None` — both optional, a missing key is "leave as it is", `null` is none, validated as `TagsRequest` does; `trim_titles: bool = False`; `dry_run: bool = False`. `BulkTagsOut`: `matched: int`, `changed: int` (rows whose telescope or site changes), `trimmed: int` (rows whose title changes), `applied: bool`.
- Produces (`db.py`): `BulkTags` frozen dataclass (`matched`, `changed`, `trimmed`) and
  `Database.tag_matching(filter: ListFilter, changes: Mapping[str, str | None], *, trim: bool, names: tuple[Mapping[str, str], Mapping[str, str]], dry_run: bool) -> BulkTags`.
  `changes` holds only the keys to set. `names` maps Config's telescope ids and site ids to their names; a row's stored id missing from it reads as none for the trim. Reads `id, title, equipment_id, site_id, solve_status` of the rows `_filter_conditions` + `_ids_condition` give, inside `_transaction(conn, immediate=True)`; per changed row one `UPDATE` through `_image_update(..., stamp=<row not busy>)`. A dry run takes no write lock and writes nothing.
- Produces (route): `POST /api/images/tags` with the list's query parameters (`q`, `status`, `published`, `kind`, `since`, `until`, `entry`, `gallery`; no `limit`/`before`) and a `BulkTagsRequest` body → `BulkTagsOut`. A body that names neither tag and has `trim_titles` false is 422 `NO_TAG_NAMED`. Declared **before** the `/{image_id}` routes. The database call runs in `asyncio.to_thread`. Logs one line with the three counts on an apply.
- Refactor: `list_images` and the new route build their `ListFilter` through one helper, `_list_filter(settings, tile_worker, ...)`, so the two can never disagree on what "matches" means.

- [ ] **Step 1: failing tests** in `test_tags_bulk.py` (helpers as `test_tags.py` has them):
  - `test_dry_run_counts_and_writes_nothing` (30 rows, 5 already tagged so, 3 titles ending with the suffix → `matched 30, changed 25, trimmed 3`, `applied false`; rows and `updated_at` unchanged)
  - `test_apply_reaches_rows_beyond_the_first_page` and `..._leaves_rows_outside_the_filter_alone` (`q`, `status`, `published`, `since` each once)
  - `test_a_missing_key_leaves_that_tag_alone`, `test_null_clears_a_tag`
  - `test_trim_uses_each_photos_own_site_when_the_site_is_left` (Review Focus 2)
  - `test_trim_alone_is_allowed_and_changes_no_tag`; `test_nothing_to_do_is_refused` (422)
  - `test_an_unknown_id_is_refused_and_nothing_is_written`
  - `test_unchanged_rows_keep_updated_at`; `test_a_row_being_solved_is_written_without_the_stamp`
  - `test_export_columns_and_overview_are_untouched`
  - `test_gallery_not_ready_narrows_the_bulk` (fake tile worker as the list's test uses)
  - `test_the_route_is_owner_only` (401 logged out)
  - `test_a_failed_write_changes_no_row` (make the third `UPDATE` raise; first two rows unchanged)
- [ ] **Step 2:** `backend/.venv/bin/pytest backend/tests/test_tags_bulk.py -q` — Expected: FAIL (404/405 on the route).
- [ ] **Step 3:** implement models, `tag_matching`, `_list_filter`, the route.
- [ ] **Step 4:** `backend/.venv/bin/pytest backend/tests/test_tags_bulk.py backend/tests/test_tags.py backend/tests/test_api.py -q` — Expected: PASS.

### Task 3: The client call

**Files:**
- Modify: `frontend/src/api.ts`; Test: `frontend/src/api.test.ts`

**Interfaces:**
- Produces: `BulkTagsOut` type; `api.setTagsForAll(page: PageQuery, change: Partial<ImageTags> & { trim_titles: boolean; dry_run: boolean }): Promise<BulkTagsOut>` — `POST` to `paged('/api/images/tags', page)` with `limit` and `before` stripped.

- [ ] **Step 1: failing test** `setTagsForAll posts the filters in the query and only the named tags in the body` (asserts URL and JSON body; a cursor in `page` is not sent).
- [ ] **Step 2:** `npx vitest run src/api.test.ts` (in `frontend/`) — Expected: FAIL.
- [ ] **Step 3:** implement. **Step 4:** same command — PASS.

### Task 4: The dialog and its button

**Files:**
- Create: `frontend/src/pages/BulkTagsDialog.tsx`, `frontend/src/pages/BulkTagsDialog.test.tsx`
- Modify: `frontend/src/pages/ImagesPage.tsx`, `frontend/src/pages/ImagesPage.test.tsx`, `frontend/src/styles.css`

**Interfaces:**
- Consumes: `api.setTagsForAll`, `toPageQuery`, `isFiltered`, `Equipment`/`ObserverSite` client types.
- Produces: `BulkTagsDialog({ equipment, sites, page, filtered, onClose, onDone })` — `page: PageQuery`, `filtered: boolean`, `onDone(result: BulkTagsOut)`.

Behaviour (exact copy):
- Button above the list, after the filters, only when Config holds a telescope or a site and the list is not empty: **Set telescope and site…**
- Dialog heading: "Set telescope and site". First line: "For the N photos that match the search and filters." or, unfiltered, "For all N photos." (N from the dry run; "…" while it is read).
- Two selects, "Telescope" and "Site", each: **Leave as it is** (default), **No telescope** / **No site**, then Config's entries. A select is left out when its list is empty.
- Tick: "Remove the telescope and site from the end of titles that already have them", with under it, muted: `"Gamma Cygni Nebula (Seestar S30 @ Cherry Springs Park, PA)" becomes "Gamma Cygni Nebula".` built from Config's default telescope and site names when both exist, else that literal example.
- Numbers line (`role="status"`), re-read 250 ms after any control changes, stale answers dropped by sequence number: "25 of 30 photos change telescope or site. 3 titles are shortened." With nothing chosen: "Choose a telescope, a site or the tick." With zero and zero: "Nothing would change."
- Buttons: **Set for N photos** (N = matched; `aria-disabled` with the reason as `aria-describedby` while nothing would change, while the numbers are being read, or while applying) and **Cancel** (focus on opening). Escape and a press on the backdrop cancel, except while applying.
- "This cannot be undone." beside the buttons when the tick is on.
- On success: `onDone(result)`, the page closes the dialog, refreshes the list and shows a notice (`role="status"`): "25 photos changed telescope or site; 3 titles shortened." (singulars handled; apply's own numbers). On failure: the error in the dialog, which stays open; a 422 for an id Config has lost says the server's sentence.

- [ ] **Step 1: failing tests** — `BulkTagsDialog.test.tsx`: opens with Cancel focused and reads a dry run; changing a select re-reads with only that key; "Leave as it is" sends no key, "No site" sends `null`; the confirm is `aria-disabled` until something would change; a stale dry-run answer is ignored; apply sends `dry_run: false` and calls `onDone` with the answer; a refused apply keeps the dialog and shows the sentence; Escape cancels but not while applying; a list with no sites shows no Site select. `ImagesPage.test.tsx`: the button is absent with no telescopes and sites, present otherwise; after `onDone` the list is re-read and the notice shows the apply's numbers.
- [ ] **Step 2:** `npx vitest run src/pages/BulkTagsDialog.test.tsx src/pages/ImagesPage.test.tsx` — Expected: FAIL.
- [ ] **Step 3:** implement; CSS `.bulk-tags-dialog` reusing `.leave-backdrop` and the `.sky-dialog` sizing rules (one shared selector, no copy).
- [ ] **Step 4:** same command — PASS; `npx tsc --noEmit && npx eslint src` clean.
- [ ] **Step 5:** one Playwright case in `frontend/e2e/` (the spec that already uploads the fixture): set a telescope in Config, open the dialog, apply, the card's picker shows it. `make e2e` — Expected: all pass.

### Task 5: Config's notice for tags a list does not hold

**Files:**
- Modify: `backend/app/db.py` (nothing new if `tag_counts` suffices), `backend/app/api/config.py`, `backend/app/models.py`, `frontend/src/api.ts`, `frontend/src/pages/EquipmentPanel.tsx`, `frontend/src/pages/ObservingSitesPanel.tsx`, `frontend/src/pages/ConfigPage.tsx`
- Test: `backend/tests/test_tags.py`, the two panels' tests

**Interfaces:**
- Produces: `ConfigOut.equipment_strays: int`, `ConfigOut.site_strays: int` — photos whose stored telescope / site id the list does not hold (from the `tag_counts` already read in `config_out`; no extra query). Optional in the client type; a missing value reads as 0.
- Panels take `strays?: number` and show, when above 0, a `notice` at the top of the panel:
  "7 photos carry a telescope that is not in this list. Saving this list takes it off them; to keep it, restore the entry in `data/config.json` first (docs/LOCKOUT.md)." — "1 photo carries…", and "a site" in the sites panel.

- [ ] **Step 1: failing tests** — backend: `test_config_counts_photos_whose_tag_the_list_does_not_hold` (list emptied in the file: strays = tagged photos, `equipment_use` empty; with unread entries too). Frontend: each panel shows the sentence with 7, the singular with 1, nothing with 0 or undefined.
- [ ] **Step 2:** run the named tests — Expected: FAIL.
- [ ] **Step 3:** implement. **Step 4:** same — PASS.

### Task 6: Docs and whole-suite checks

**Files:** `docs/SPEC.md` (§ 5.2 the action and dialog; § 8 `POST /api/images/tags`, the two config keys), `docs/INSTALL.md` (one line under Equipment: tagging many photos, no undo), `docs/LOCKOUT.md` (the notice now warns before that save), the design doc (the notice; mark 2b done).

- [ ] **Step 1:** write the docs.
- [ ] **Step 2:** `make lint` — Expected: clean. `make test` — Expected: all pass. `make e2e` — Expected: all pass (1 skipped as before).
- [ ] **Step 3:** whole-change review by a fresh reviewer and a silent-failure pass; fix; rerun Step 2.
- [ ] **Step 4:** restart `astrocaption-dev`, hand the owner the smoke list for :5173. Commit, PR (refers to #510, does not close it) and stop at green CI only after their go.

## Changed at review (2026-12-31)

- **The write is held to the dry run's numbers** (`expect` in the body; 409 and nothing written when they differ). Review Focus 4 said the apply recomputes and may differ; with no undo, writing something the owner did not confirm was judged the worse outcome.
- **A dry run may name nothing**, so the dialog can say how many photos match before a choice.
- **"None" leaves a photo's lost Config id alone**; a real choice replaces it.
- A failed or unanswered write counts again and re-reads the page; a failed count has "Count again"; the result line shows even when the list is empty afterwards and goes with the next search.
- The pickers' labels sit beside the selects, not around them (a wrapping label took the options' text into the accessible name; the browser test caught it).
