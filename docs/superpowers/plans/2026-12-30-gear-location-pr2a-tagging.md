# Gear and location, PR 2a: tagging a photo — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every photo can carry a telescope and a site: set from the Config defaults at upload, changed on its Images card, found by the owner's search, and kept in step with Config.

**Architecture:** Schema 13 adds two nullable id columns to `images`. The ids refer to `Settings.equipment` and `Settings.observer_sites`; an id Config does not hold reads as untagged everywhere. One owner route writes the two ids of one photo; upload takes them as two more fields. The owner's search resolves the query to matching ids in the API layer and hands them to `ListFilter`. Nothing public reads the columns in this PR.

**Tech Stack:** FastAPI, stdlib sqlite3, Pydantic; React + TypeScript, Testing Library, vitest; Playwright unchanged except selectors that break.

**Spec:** `docs/superpowers/specs/2026-12-30-gear-and-location-design.md` (sections "Tagging (PR 2)" and "Search"). The bulk action and its title trimming are **not** in this plan: they are PR 2b, with a plan of their own (ruling: the design's PR 2 is split in two to keep each PR reviewable and smoke-testable; 2a is releasable alone).

## Global Constraints

- Owner-only. No public route, served HTML, sitemap or gallery response may carry `equipment_id`, `site_id`, a telescope's or site's name, or use counts. `GalleryItem`/`GalleryImage` are not touched.
- Tagging is like a rename: it never touches `exported_at`, `exported_hash`, `exported_labels_json`, the gallery copies or the AI overview; a no-op does not bump `updated_at`; while a solve is queued or running the write lands with `stamp=False`.
- An id that Config does not hold is refused on write with a plain sentence and read as untagged (`null` in `ImageOut`).
- Logs and error text never echo names or ids from the request body; validation errors are plain language through `VALIDATION_MESSAGES`.
- Nothing `disabled` on new controls that must stay focusable: use `aria-disabled` (#389). `<select>` elements while the card is `working` follow the card's existing buttons (`disabled={working}`).
- New selects need an accessible name ("Telescope", "Site") and must fit the card at 320 px and at rotated-phone sizes without widening it.
- No new dependency.
- Component tests: `*.test.tsx`, `// @vitest-environment jsdom` on line 1, assert on the DOM.
- Stage by path. No commits before the owner's smoke test on :5173 (ruling carried from PR 1: no per-task commits, no worktree).

## Review Focus

1. A photo tagged with a telescope that is then removed in Config, and a new telescope later created with the same name (same generated id): the old photos must not come back tagged. Pinned by Task 5's clear-on-remove test.
2. A search for a telescope's name after the owner trimmed it from titles finds the photos; a query that matches no name adds no condition (results identical to today). Task 3.
3. An upload that names an id removed from Config between page load and upload: refused in plain words before any bytes are kept (single-shot) or at session creation (chunked). Task 2.
4. Paging under a name search: the cursor check uses the same conditions, so a second page works and an unknown cursor is still 410. Task 3.
5. A schema-12 database with rows: migration 13 leaves every row with both columns NULL and `PRAGMA user_version` 13; a rewound current database (columns already there) migrates without error. Task 1.

---

### Task 1: Schema 13 and the record

**Files:**
- Modify: `backend/app/models.py` (`ImageRecord`, `ImageOut`), `backend/app/db.py`, `backend/app/api/images.py` (`image_out`)
- Test: `backend/tests/test_db.py`, `backend/tests/test_api.py`

**Interfaces:**
- Produces: `ImageRecord.equipment_id: str | None = None`, `ImageRecord.site_id: str | None = None` (last two fields, so `IMAGE_COLUMNS` gains `equipment_id`, `site_id`); `SCHEMA_VERSION = 13`; `_migrate_13_tags(conn)` (adds each column unless present, as `_migrate_12_exported_labels` does); `ImageOut.equipment_id: str | None`, `ImageOut.site_id: str | None`.
- Produces: `known_tags(settings: Settings, equipment_id: str | None, site_id: str | None) -> tuple[str | None, str | None]` in `backend/app/api/images.py`: each id as given when Config holds it, else None. `image_out` passes the record's ids through it.

- [ ] **Step 1: failing tests.** `test_db.py`: `test_migration_13_adds_tag_columns` (build a schema-12 database the way the schema-12 test builds a schema-11 one, insert a row, `init()`, assert both columns NULL and `user_version == 13`); `test_migration_13_is_safe_on_a_rewound_database`; `test_insert_and_read_round_trip_tags`. `test_api.py`: `test_image_out_carries_known_tags_and_hides_unknown_ones` (row with `equipment_id="gone"` → `null`).
- [ ] **Step 2:** run `backend/.venv/bin/pytest backend/tests/test_db.py backend/tests/test_api.py -q`. Expected: the new tests FAIL (unknown column / missing attribute).
- [ ] **Step 3:** implement. `SCHEMA` gains the two columns after `exported_labels_json`; `MIGRATIONS[13] = (_migrate_13_tags,)` with a comment naming #510.
- [ ] **Step 4:** run the same command. Expected: PASS. Fix any test that pins the whole `ImageOut` dict.

### Task 2: Writing the tags — one route, and upload

**Files:**
- Modify: `backend/app/models.py`, `backend/app/api/images.py`, `backend/app/api/uploads.py`
- Test: `backend/tests/test_api.py` (or the file that holds the rename tests), `backend/tests/test_uploads_api.py`

**Interfaces:**
- Consumes: Task 1.
- Produces: `class TagsRequest(BaseModel)` (`extra="forbid"`): `equipment_id: str | None`, `site_id: str | None`, both **required** keys (null means none), each validated with `is_site_id` when not null. *(Changed at review: each key is optional and only a sent key is written; neither is a 422.)*
- Produces: `PUT /api/images/{image_id}/tags` → `ImageOut`. 404 unknown image. An id not in Config: 422 with `UNKNOWN_TELESCOPE = "That telescope is no longer in Config. Reload the page and choose again."` / `UNKNOWN_SITE = "That site is no longer in Config. Reload the page and choose again."`.
- Produces: `resolve_upload_tags(settings, equipment_id: str | None, site_id: str | None) -> tuple[str | None, str | None]`: for each, **absent (None) → the Config default** (which is None when the list is empty), **empty string → none**, a known id → itself, anything else → `HTTPException(422, UNKNOWN_…)`.
- Produces: `upload_image` gains `equipment_id: Annotated[str | None, Form()] = None`, `site_id` likewise, resolved **before** any bytes are copied; `ingest_upload(..., title, equipment_id: str | None, site_id: str | None)` takes resolved ids and writes them on the record. Chunked: the session-create body model gains the same two optional fields, resolved at creation and stored in `meta.json` as resolved ids (`null` or an id); at completion an id Config has since lost is stored as None (not an error: the bytes are already here).

- [ ] **Step 1: failing tests.** Route: sets both; sets one and clears the other with null; missing key → 422; unknown id → 422 with the sentence and no id echoed; no-op leaves `updated_at`; while `solve_status` is pending `updated_at` is unchanged but the ids land; `exported_hash`, `exported_at` and the `ai_overviews` row are unchanged after a tag (parametrise over an exported fixture row); logged-out → 401. Upload (single-shot and chunked, parametrised): no fields → Config defaults; `""` → none; explicit id → that id; unknown id → 422 and no image directory left behind; empty lists → both None.
- [ ] **Step 2:** run `backend/.venv/bin/pytest backend/tests/test_api.py backend/tests/test_uploads_api.py -q`. Expected: new tests FAIL (404/405 on the route, ids None on upload).
- [ ] **Step 3:** implement. The route mirrors `rename_image` (read, compare, `db.update_image(..., stamp=not rec.busy)`, `_image_with_gallery`). Declare it with the other `/{image_id}/…` PUTs.
- [ ] **Step 4:** run the same command. Expected: PASS.

### Task 3: The owner's search matches telescope and site names

**Files:**
- Modify: `backend/app/db.py` (`ListFilter`, `_filter_conditions`), `backend/app/api/images.py` (`list_images`)
- Test: `backend/tests/test_db.py`, `backend/tests/test_api.py`

**Interfaces:**
- Produces: `ListFilter.equipment_ids: frozenset[str] = frozenset()`, `ListFilter.site_ids: frozenset[str] = frozenset()`: ids whose photos the **search** also matches. They widen the `q` condition only (`title OR object names OR equipment_id IN (…) OR site_id IN (…)`); with an empty `q` they are ignored. Ids are bound as parameters in sorted order.
- Produces: `ids_named(settings: Settings, q: str) -> tuple[frozenset[str], frozenset[str]]` in `api/images.py`: the ids of telescopes and of sites whose `fold(name)` contains `fold(q)`; two empty sets for an empty needle. Descriptions and coordinates are never matched.
- `list_images` (owner) passes them. The gallery endpoint is **not** changed (PR 3).

- [ ] **Step 1: failing tests.** db: a photo titled "Veil" tagged `seestar-s30` is found by a filter with `q="seestar"`, `equipment_ids={"seestar-s30"}`; not found without the set; second page under that filter works and an unknown cursor raises `UnknownCursor`; empty `q` with a non-empty set returns everything. api: `GET /api/images?q=cherry` finds a photo tagged with the site "Cherry Springs Park, PA" and titled otherwise; `?q=zzz` returns none; `GET /api/gallery?q=seestar` does **not** find a published photo that only matches by tag.
- [ ] **Step 2:** run `backend/.venv/bin/pytest backend/tests/test_db.py backend/tests/test_api.py -q -k "search or named or tag"`. Expected: FAIL.
- [ ] **Step 3:** implement; build the search fragment per call (the `IN` lists vary), keeping it last in the condition order.
- [ ] **Step 4:** run `backend/.venv/bin/pytest backend -q`. Expected: all PASS.

### Task 4: Frontend — upload pickers and card pickers

**Files:**
- Modify: `frontend/src/api.ts`, `frontend/src/pages/ImagesPage.tsx`, `frontend/src/styles.css`
- Create: `frontend/src/pages/TagPickers.tsx`, `frontend/src/pages/TagPickers.test.tsx`
- Test: `frontend/src/pages/ImagesPage.test.tsx`, `frontend/src/pages/ImageCard.test.tsx`, `frontend/src/api.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces in `api.ts`: `ImageOut.equipment_id: string | null`, `ImageOut.site_id: string | null`; `export interface ImageTags { equipment_id: string | null; site_id: string | null }`; `api.setTags(id: string, tags: ImageTags): Promise<ImageOut>`; `api.upload(file, title, tags: ImageTags, onProgress, signal, chunkMb)` sending `""` for null in the form (single-shot) and null in the JSON body (chunked: the server model treats JSON null as "none" there — add that to Task 2's body model: for the chunked body, a **missing** key is the default and an explicit null or `""` is none).
- Produces: `TagPickers({ equipment, sites, value, onChange, disabled, idPrefix })`: two `<select>`s labelled "Telescope" and "Site" (visually hidden labels on the card, visible in the upload form via a `labels` prop), each rendered only when its list is non-empty; first option "No telescope" / "No site" (value `""`), then the entries by name in Config order. Returns null when both lists are empty.
- `UploadPanel` gains `equipment`, `sites`, `defaults: ImageTags`; its picker state starts at the defaults and resets to them after a successful upload and when the defaults change. `ImageCard` gains `equipment`, `sites`; changing a select calls `run(() => api.setTags(image.id, {...}))` at once; the selects sit in a `.card-tags` row directly under the title/rename control.
- `ImagesPage` passes `config?.equipment ?? []`, `config?.observer_sites ?? []` and the two defaults.

- [ ] **Step 1: failing tests.** `TagPickers.test.tsx`: renders nothing with empty lists; one select when only telescopes exist; options and names; `onChange` gives `null` for the first option. `ImageCard.test.tsx`: shows the photo's telescope and site selected; an unknown/absent id shows "No telescope"; choosing a site calls `api.setTags` with both ids and then `onChange`; a refusal's sentence shows on the card's error line. `ImagesPage.test.tsx`: the upload form starts at the Config defaults and `api.upload` receives them; choosing "No site" sends null; no pickers when Config has neither list.
- [ ] **Step 2:** run `cd frontend && npx vitest run src/pages/TagPickers.test.tsx src/pages/ImageCard.test.tsx src/pages/ImagesPage.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** implement. CSS: `.card-tags` is a wrapping flex row, selects `min-width: 0; max-width: 100%`, muted text when the "none" option is chosen; the upload form lays its pickers on a second row under the file and title inputs.
- [ ] **Step 4:** run `npm --prefix frontend test --silent`. Expected: all PASS; fix fixtures that build `ImageOut` (add the two nulls through the tests' shared image factory where one exists).

### Task 5: Config — use counts, clear on remove, unread telescopes, the Photo details line

**Files:**
- Modify: `backend/app/db.py`, `backend/app/config.py`, `backend/app/models.py`, `backend/app/api/config.py`, `frontend/src/api.ts`, `frontend/src/pages/ConfigPage.tsx`, `frontend/src/pages/EquipmentPanel.tsx`, `frontend/src/pages/ObservingSitesPanel.tsx`
- Test: `backend/tests/test_db.py`, `backend/tests/test_config.py`, `backend/tests/test_config_api.py`, the two panels' tests, `frontend/src/pages/ConfigPage.test.tsx`

**Interfaces:**
- Produces: `Database.tag_counts() -> tuple[dict[str, int], dict[str, int]]` (photos per equipment id, per site id; NULLs left out); `Database.clear_tags(equipment_ids: Collection[str], site_ids: Collection[str]) -> int` (sets the column NULL where it is one of the ids, no `updated_at` stamp; returns rows changed; a no-op for two empty collections).
- Produces: `ConfigOut.equipment_use: dict[str, int]`, `ConfigOut.site_use: dict[str, int]` (only ids Config holds; owner route only), `ConfigOut.equipment_unread: int`; `ConfigUpdate.equipment_unread` with the same rule as `observer_sites_unread` (#488): a save of `equipment` is refused with that feature's wording adapted ("telescopes") when the count the page showed differs from the file's.
- Produces: `Settings.equipment_unread: int = 0`, counted by `_equipment` the way `_observer_sites` counts.
- `put_config`: after a successful write, the ids present in `was.equipment` / `was.observer_sites` and absent from `fresh` are passed to `db.clear_tags` (in a thread). The log line gives the count only.
- Frontend: both panels take `use: Record<string, number>`; "Remove telescope" / "Remove site" on an entry with a count > 0 asks first through the existing `ConfirmInline`: "7 photos use this telescope. Removing it leaves them with none." (singular "1 photo uses"), buttons "Remove" / "Keep". Entries with no use remove at once as today. The removal still only takes effect on Save. `EquipmentPanel` shows the unread notice the way `ObservingSitesPanel` does, with "telescope(s)".
- The Photo details line changes from "Photos get their telescope and site in an upcoming version; until then these change nothing." to **"Visitors see these in an upcoming version; until then these switches change nothing."**

- [ ] **Step 1: failing tests.** db: counts; `clear_tags` clears only the named ids and leaves `updated_at`. config: a hand-written bad telescope counts as unread. api: `GET /api/config` carries counts for known ids only; removing a telescope in a save clears it from its photos and leaves other photos alone; **removing "Home" then adding a new site whose id is the same in a later save leaves the old photos untagged**; removing and re-adding in one save (same id still present) clears nothing; an `equipment` save with a stale unread count is refused; `GET /api/gallery` and `/api/health` carry none of the new keys. Panels: confirm appears only for a used entry, with the right number and plural; "Keep" changes nothing; the unread notice. Page: the new line's text.
- [ ] **Step 2:** run `backend/.venv/bin/pytest backend/tests/test_db.py backend/tests/test_config.py backend/tests/test_config_api.py -q` and `cd frontend && npx vitest run src/pages/EquipmentPanel.test.tsx src/pages/ObservingSitesPanel.test.tsx src/pages/ConfigPage.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** run both commands. Expected: PASS.

### Task 6: Docs and the whole suite

**Files:**
- Modify: `docs/SPEC.md` (§ 5.5 upload and card pickers; § 7 schema 13 and the two columns; § 8 `PUT /api/images/{id}/tags`, the upload fields, the search rule, the config keys), `docs/INSTALL.md` (schema 13: an older build refuses a newer database; removing a telescope or site clears it from its photos), `docs/ARCHITECTURE.md` if it lists the image columns, the design doc (PR 2 split into 2a and 2b; upload's absent-means-default rule)
- Modify: any Playwright spec whose selectors the new selects break.

- [ ] **Step 1:** update the docs.
- [ ] **Step 2:** run `make lint`. Expected: clean.
- [ ] **Step 3:** run `make test`. Expected: all pass.
- [ ] **Step 4:** run `make e2e`. Expected: all pass (1 skipped as usual).
- [ ] **Step 5:** review ritual on the whole diff (fresh whole-change reviewer and a silent-failure pass), one fix pass.
- [ ] **Step 6:** restart `astrocaption-dev`, hand the owner a smoke list for :5173 (Config: add two telescopes; upload with defaults and with "No site"; change a card's telescope; search by telescope name; remove a used telescope and see the count and the cleared card; check the card at phone width). Wait for the verdict.
- [ ] **Step 7:** on the owner's go: commit by path (`feat: a telescope and a site on each photo (#510, part 2a)`), push, open the PR, stop at green CI.
