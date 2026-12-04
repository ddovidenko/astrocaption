# Catalogue views PR 2 (index) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Store, for every image, which catalogue entries it has photographed, keep that in step with every label write, and let both image lists be filtered by one entry.

**Architecture:** A pure module `backend/app/collection_index.py` turns an image's objects and labels into a set of `(collection, designation)`. `db.py` gains table `collection_entries` (schema 9) and rewrites an image's rows inside the same transaction as each of the three label writes; a start-up pass re-derives every image. `ListFilter` gains `entry`, exposed as the `entry` query parameter of `GET /api/images` and `GET /api/gallery`.

**Tech Stack:** Python 3.13+ standard library, SQLite, FastAPI, pytest. No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-30-catalogue-views-design.md`, section "The index (PR 2)". Issue #302, milestone "Later (post-v1)". SPEC.md sections touched: § 7 (data model), § 8 (API).

**One departure from the spec, accepted by the owner 2026-12-04:** the frontend's `entry` chip in the list pages' filter bar moves to PR 4, where the Catalogues page first links to a filtered list. This PR is backend only; the parameter is live and tested here.

## Global Constraints

- Work in a git worktree on branch `feat/catalogue-index`, not in `~/astrocaption`: that checkout is served by the `astrocaption-dev` unit and a start on this branch migrates the dev database to schema 9, which `main` then refuses to open ("database schema 9 is newer than this build").
- Tests never use the network and never call nova. Never touch `data/`.
- No new dependency. Type hints everywhere; `make lint test` must pass.
- A collection is one of `messier`, `caldwell`, `sharpless`, `barnard`; a designation is spelled as in `collections.json` (`M 42`, `C 14`, `Sh2-155`, `B 33`).
- An entry counts when an object carrying its designation has an **enabled** label, or is at the same spot as an object that has one. Nothing about publication or solve status is stored in the table.
- Same spot (original pixels): neither object is a `star` or `galaxy` by `kind_of`, neither has a type in `DARK_SOURCES`, both radii are above zero, the smaller's centre lies inside the larger's circle, and the larger radius is at most 5 times the smaller. Symmetric, not chained.
- Start-up must never be blocked by one odd stored row: a row that cannot be read is skipped with a warning naming the image id, never its contents.
- API responses carry no server paths or exception text; a bad `entry` value is a 422 with a plain message.
- Do not commit before the owner's smoke test. Stage by path, never `git add -A`.

## Review Focus

1. **A label for an object that no longer exists**, or an object with no label at all, must not count and must not raise. Test in Task 1.
2. **An autosave that loses the version race** must leave the index as it was. Test in Task 2.
3. **A stored `labels_json` or `catalog_names` cell that is not what this code writes** must not stop the server from starting; that image gets no rows and a warning. Test in Task 2.
4. **Barnard's Loop must not be ticked by a small nebula inside it**, and a Barnard dark nebula must not be ticked by the bright nebula behind it. Test in Task 1.
5. **A name spelled the long way** (`Messier 42`, `Sharpless 2-155`, `Sh 2-155`, `Barnard 33`, `Caldwell 14`) on a stored object must count the same as the short form, and so must `entry=messier:m42` on the wire. Tests in Tasks 1 and 3.

---

### Task 1: the derivation

**Files:**
- Create: `backend/app/collection_index.py`
- Test: `backend/tests/test_collection_index.py`

**Interfaces:**
- Consumes: `app.catalog.normalise`, `app.catalog.collections.collections()`, `CollectionKey`; `app.objects.kind_of`, `DARK_SOURCES`; `app.models.SolveObject`, `Label`.
- Produces:
  - `Entry = tuple[CollectionKey, str]`
  - `entry_of(name: str) -> Entry | None` — the collection entry a catalogue name designates, or None.
  - `same_spot(a: SolveObject, b: SolveObject) -> bool`
  - `entries_for(objects: Sequence[SolveObject], labels: Sequence[Label]) -> set[Entry]`
  - `SAME_SPOT_MAX_RATIO = 5.0`

- [ ] **Step 1: Write the failing tests** in `backend/tests/test_collection_index.py`. Build objects with a local helper `obj(id, names, type="", x=0.0, y=0.0, radius=10.0)` and labels with `Label(object_id=..., enabled=...)`. The kinds come from the real names table, so use real names: `NGC 1976` (nebula), `NGC 224` (galaxy), `NGC 869` (cluster), type `"bright"` for a star, type `"barnard"` / `"sharpless"` for catalogue rows.

```python
@pytest.mark.parametrize(
    ("name", "entry"),
    [
        ("M 42", ("messier", "M 42")),
        ("m42", ("messier", "M 42")),
        ("Messier 42", ("messier", "M 42")),
        ("C 14", ("caldwell", "C 14")),
        ("Caldwell 14", ("caldwell", "C 14")),
        ("Sh2-155", ("sharpless", "Sh2-155")),
        ("Sh 2-155", ("sharpless", "Sh2-155")),
        ("Sharpless 2-155", ("sharpless", "Sh2-155")),
        ("B 33", ("barnard", "B 33")),
        ("Barnard 33", ("barnard", "B 33")),
        ("B 44a", ("barnard", "B 44a")),
        ("M 111", None),
        ("NGC 1976", None),
        ("Orion Nebula", None),
        ("", None),
    ],
)
def test_entry_of(name, entry): assert entry_of(name) == entry

def test_an_enabled_label_counts_every_designation_of_its_object():
    # one object named M 42 / NGC 1976 / Sh2-281, label on -> {messier M 42, sharpless Sh2-281}

def test_a_disabled_label_an_object_without_a_label_and_a_label_without_an_object_count_nothing()

def test_a_nebula_and_a_catalogue_row_at_the_same_spot_count_together():
    # NGC 7000 (label on, r=100) and Sh2-117 (type sharpless, no label, same centre, r=120)
    # -> sharpless Sh2-117 is in the set

def test_same_spot_rule():
    # true: equal centres, radii 100 and 500 (ratio exactly 5); nebula with cluster
    # false: ratio 5.01; smaller centre just outside the larger circle; either radius 0;
    #        either a star; either a galaxy; either type in DARK_SOURCES
    # symmetric: same_spot(a, b) == same_spot(b, a) for every pair above

def test_same_spot_is_not_chained():
    # A (label on) matches B; B matches C; A does not match C -> C's designation is absent

def test_barnards_loop_is_not_ticked_by_a_small_nebula_inside_it():
    # Sh2-276 radius 3000, M 42 (label on) radius 300 at its centre -> no sharpless Sh2-276

def test_a_dark_nebula_needs_its_own_label():
    # B 33 (type barnard) on top of IC 434 (label on) -> no barnard B 33; with B 33's own label on -> present
```

- [ ] **Step 2: Run** `cd backend && .venv/bin/python -m pytest -q tests/test_collection_index.py`. Expected: collection error, `No module named 'app.collection_index'`.

- [ ] **Step 3: Implement `backend/app/collection_index.py`.** `entry_of` reads a dict built once (`functools.lru_cache`) from `collections()`: for every entry, `normalise(designation)` and the normalised long forms map to `(key, designation)`. Long forms: `Messier N` for `M N`, `Caldwell N` for `C N`, `Barnard N` for `B N`, and `Sharpless 2-N` and `Sh 2-N` for `Sh2-N`. `entries_for` takes the objects whose label is enabled (labels joined to objects by `object_id == id`), adds every object that is `same_spot` with one of them, and maps each of their `catalog_names` through `entry_of`.

- [ ] **Step 4: Run** the same command. Expected: all pass.

- [ ] **Step 5: Run** `cd backend && .venv/bin/ruff check . && .venv/bin/ruff format --check . && .venv/bin/mypy .` Expected: three clean results.

---

### Task 2: the table and keeping it in step

**Files:**
- Modify: `backend/app/db.py` (`SCHEMA_VERSION`, `MIGRATIONS`, the schema text, `store_solve_result`, `save_annotations`, `update_annotations_if_version`, new `reindex_collections`)
- Modify: `backend/app/main.py` (start-up, after the catalogue backfill)
- Test: `backend/tests/test_db.py`, `backend/tests/test_collection_reindex.py` (new)

**Interfaces:**
- Consumes: `collection_index.entries_for`.
- Produces:
  - table `collection_entries (image_id TEXT NOT NULL REFERENCES images (id) ON DELETE CASCADE, collection TEXT NOT NULL, designation TEXT NOT NULL, PRIMARY KEY (image_id, collection, designation))` and index `collection_entries_by_entry` on `(collection, designation)`
  - `Database.reindex_collections() -> int` — re-derive every image, return how many images' rows changed
  - `Database.collection_entries(image_id: str) -> set[tuple[str, str]]` — an image's rows (used by tests and by PR 3)
  - module function `_reindex_image(conn, image_id) -> bool` — rewrite one image's rows inside the caller's transaction; True when they changed

- [ ] **Step 1: Write the failing tests.** Use the existing `test_db.py` fixtures for a database and an image; objects as in Task 1.

```python
def test_schema_9_has_the_collection_entries_table_and_index()
def test_a_database_at_schema_8_is_migrated_and_filled():
    # build a schema-8 file by hand (image, objects, annotations with one enabled label on M 42),
    # open it with Database(...).init() -> user_version 9 and the row (messier, M 42) exists
def test_store_solve_result_writes_the_images_entries()
def test_a_re_solve_replaces_the_images_entries():
    # second store_solve_result without M 42 -> its row is gone
def test_save_annotations_rewrites_the_entries()            # label switched off -> row gone
def test_an_autosave_that_applies_rewrites_the_entries()   # label switched on -> row appears
def test_an_autosave_that_loses_the_version_race_changes_nothing()
def test_deleting_an_image_removes_its_entries()
def test_reindex_collections_reports_only_images_that_changed():
    # delete one image's rows by hand, add a stray row to another -> returns 2, both repaired;
    # a second call returns 0
def test_reindex_skips_an_image_whose_stored_cells_cannot_be_read(caplog):
    # set one image's labels_json to "nonsense" and another's objects.catalog_names to "{}":
    # reindex_collections() returns without raising, those images have no rows, and the
    # warning names the image id but not the cell's text
```

- [ ] **Step 2: Run** `cd backend && .venv/bin/python -m pytest -q tests/test_db.py tests/test_collection_reindex.py`. Expected: the new tests fail (no table, no method).

- [ ] **Step 3: Implement.**
  - `SCHEMA_VERSION = 9`; add the table and index to the schema text for new databases, and `MIGRATIONS[9]` as the two `CREATE` statements followed by a function that fills every image.
  - `_reindex_image(conn, image_id)`: read the image's objects (`_row_to_object`) and labels (`_load_labels`), call `entries_for`, compare with the stored rows, and when they differ delete and insert. An object row whose names cell is not a JSON list of strings is left out with one warning for the image.
  - `store_solve_result`: call `_reindex_image` before `COMMIT`.
  - `save_annotations` and `update_annotations_if_version`: wrap the write in `BEGIN` … `COMMIT` with the `ROLLBACK` pattern `store_solve_result` uses, and call `_reindex_image` after the write (for the autosave, only when `rowcount == 1`).
  - `reindex_collections`: one transaction over every image id, counting those that changed.
  - `main.py`: after the backfill, `changed = await asyncio.to_thread(db.reindex_collections)`; when non-zero log `catalogue index: %d image(s) re-derived`.

- [ ] **Step 4: Run** the same command. Expected: all pass.

- [ ] **Step 5: Run** `cd backend && .venv/bin/python -m pytest -q`. Expected: the whole backend suite passes (other tests that pin `user_version` or the table list need their expected values moved to 9).

---

### Task 3: the `entry` filter

**Files:**
- Modify: `backend/app/db.py` (`ListFilter`, `_filter_conditions`)
- Modify: `backend/app/api/images.py`, `backend/app/api/gallery.py`
- Test: `backend/tests/test_db.py`, `backend/tests/test_api_images.py` and `backend/tests/test_api_gallery.py` (or the files that hold today's list-filter tests; find them with `grep -ln "kind=" backend/tests`)

**Interfaces:**
- Consumes: `collection_index.entry_of`, `Entry`.
- Produces:
  - `ListFilter.entry: Entry | None = None`
  - query parameter `entry` on both list endpoints, written `collection:designation` (`entry=messier:M 42`)
  - `parse_entry(value: str) -> Entry` in `backend/app/api/images.py`, raising `HTTPException(422, "Unknown catalogue entry.")`

- [ ] **Step 1: Write the failing tests.**

```python
# db
def test_the_entry_filter_selects_images_that_have_the_entry()
def test_the_entry_filter_combines_with_the_other_filters_and_with_paging()

# api
def test_images_list_filters_by_entry(client):      # GET /api/images?entry=messier:M 42
def test_the_entry_value_is_matched_like_a_name(client):  # entry=messier:m42 and messier:Messier 42
@pytest.mark.parametrize("value", ["messier", "ngc:NGC 1976", "messier:M 111", "caldwell:M 42", ":", ""])
def test_a_bad_entry_value_is_a_422_with_a_plain_message(client, value):
    # status 422, detail == "Unknown catalogue entry.", no path or exception text
def test_gallery_filters_by_entry_and_shows_published_images_only(client)
```

- [ ] **Step 2: Run** the three files. Expected: the new tests fail (unexpected keyword `entry`, parameter ignored).

- [ ] **Step 3: Implement.** The condition is `EXISTS (SELECT 1 FROM collection_entries ce WHERE ce.image_id = images.id AND ce.collection = ? AND ce.designation = ?)`, placed before the search term in `_filter_conditions` (cheap, indexed). `parse_entry` splits on the first `:`, requires the collection to be a `CollectionKey`, and accepts the designation when `entry_of(designation)` returns an entry of that same collection; the returned entry carries the canonical spelling. An empty string is a 422 like any other bad value. Both endpoints declare `entry: Annotated[str | None, Query(max_length=40)] = None`.

- [ ] **Step 4: Run** the same files. Expected: all pass.

---

### Task 4: documentation and the hand-off

**Files:**
- Modify: `docs/SPEC.md` (§ 7: the table and what a row means; § 8: the `entry` parameter on both lists and its 422)
- Modify: `docs/ARCHITECTURE.md` (one line for `collection_index.py`)
- Modify: `docs/INSTALL.md` (schema 9: a database opened by this version cannot be opened by an older one; back up before upgrading, as for every schema change, if the file already says so in general terms, add nothing)

- [ ] **Step 1:** Write the three doc changes.
- [ ] **Step 2: Run** `make lint test` in a checkout with `node_modules` (or the backend half in the worktree, saying which). Expected: all pass.
- [ ] **Step 3: Stop.** Hand off to the owner for the smoke test: the first start logs the index pass; the dev database moves to schema 9 and cannot be opened by `main` afterwards, so the hand-off offers a copy of `data/astrocaption.sqlite` taken by the owner (not by the agent) before the start. No commit, no PR until the owner says go.
