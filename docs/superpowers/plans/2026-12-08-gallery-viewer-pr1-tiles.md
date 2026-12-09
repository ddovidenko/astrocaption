# Gallery viewer PR 1: tiles — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The server cuts a tile pyramid of each published image's annotated export, serves the
tiles on a public route and names them on `GalleryItem.zoom`; nothing visible changes yet.

**Architecture:** A pure cutter (`app/tiles.py`) writes a pyramid into a temporary directory and
swaps it in by rename. A background `TileWorker` (one image at a time, like `SolveWorker`) cuts
on publish, on export while published and at start-up, holding an `asyncio.Lock` it shares with
the export route so two large pictures are never decoded together. `gallery.py` serves tiles
under the existing visibility rule and reports a set on the item only when its `meta.json`
names the current export.

**Tech Stack:** Python 3.13+, FastAPI, Pillow (already installed; no new dependency in this PR),
pytest. One type-only change in `frontend/src/api.ts`.

**Spec:** `docs/superpowers/specs/2026-12-08-gallery-viewer-design.md` (sections "Tiles
(backend)", "API", "Tests", split item 1). Issue #303, milestone "Later (post-v1)"; SPEC.md
§ 5.5, § 7, § 8.

## Global Constraints

- Branch `feat/303-tiles` from `main`; conventional commits; stage files by path, never
  `git add -A`. Do not merge: stop when CI is green and the owner has smoke-tested.
- No new dependency. Tiles are cut with Pillow.
- The uploaded JPG and `annotated.jpg` are never modified; tiles are new files.
- Never read or write the repo's `data/` in tests or from a subagent; tests use `tmp_path`.
  The measurement (Task 2) reads image files the owner names and writes only to its `OUT`.
- API responses and logs shown to visitors carry no server paths or exception text; every
  gallery miss is the same 404 `Image not found.`.
- Public routes are read-only and never serve an unpublished image.
- Tile size 512 px, no overlap. Level 0 is the full size; level `k` is
  `ceil(w / 2**k) × ceil(h / 2**k)`; the last level is the first whose longer side is ≤ 512.
- Provisional encoding until the owner picks from the measurement: JPEG, quality 90
  (`TILE_FORMAT = "jpeg"`, `TILE_QUALITY = 90`). The format is recorded in `meta.json`.
- Tile responses use `gallery.CACHE` (`public, no-cache`) unchanged.
- Type hints everywhere, Pydantic models for responses, ruff defaults; `make lint test` passes
  before the PR.
- Renderers, annotation JSON and the parity contract are not touched.

## Review Focus

1. **The image is deleted or unpublished while its cut is queued or running.** Expected: no
   crash, the worker moves on, no directory is re-created for a deleted image, and no tile of
   an unpublished image is served. (Tests in Task 3 and Task 5.)
2. **The process dies mid-cut.** Expected: the half-written temporary directory is never
   served, is removed at the next start-up, and the set is cut again. (Task 1, Task 4.)
3. **Odd shapes:** an image smaller than one tile, a 1 px edge remainder, a very long strip
   (20000 × 300). Expected: a valid pyramid, last level one tile, no zero-sized tile. (Task 1.)
4. **The disk is full or the render directory is unwritable during a cut.** Expected: the
   failure is logged with a traceback, the previous set (if any) stays in place and whole, the
   lock is released, and the next image is still cut. (Task 1, Task 3.)
5. **Requests for tiles that do not exist:** unknown set name, negative or huge level, column
   or row outside the pyramid, a non-numeric name, `plain`. Expected: 404 `Image not found.`,
   never a 500 and never a path built from request text. (Task 5.)

---

### Task 1: The cutter (`app/tiles.py`)

**Files:**
- Create: `backend/app/tiles.py`
- Test: `backend/tests/test_tiles.py`

**Interfaces:**
- Produces:
  ```python
  TILE_SIZE = 512
  TILE_FORMAT = "jpeg"          # "jpeg" | "webp"
  TILE_QUALITY = 90
  TILE_SETS = ("annotated", "plain")
  MEDIA_TYPES = {"jpeg": "image/jpeg", "webp": "image/webp"}
  EXTENSIONS = {"jpeg": "jpg", "webp": "webp"}

  @dataclass(frozen=True)
  class TileSetMeta:
      width: int; height: int; tile_size: int; levels: int; format: str; source: str

  def level_sizes(width: int, height: int, tile_size: int = TILE_SIZE) -> list[tuple[int, int]]
  def tiles_dir(settings: Settings, image_id: str, tile_set: str) -> Path
      # render_dir(settings, image_id) / "tiles" / tile_set
  def read_meta(set_dir: Path) -> TileSetMeta | None      # None when absent or unreadable
  def tile_path(set_dir: Path, meta: TileSetMeta, level: int, col: int, row: int) -> Path | None
      # None when the tile is outside the pyramid; built from the ints only
  def cut_tiles(img: Image.Image, set_dir: Path, source: str, *, icc: bytes | None = None,
                fmt: str = TILE_FORMAT, quality: int = TILE_QUALITY) -> TileSetMeta
  def clear_partial_sets(settings: Settings) -> int        # removes leftover temporary dirs
  ```
- `cut_tiles` writes `<level>/<col>_<row>.<ext>` and `meta.json` into a sibling directory named
  `.<set>-<uuid hex>` and renames it over `set_dir` (an existing set is moved aside first and
  removed after); on any exception the temporary directory is removed and `set_dir` is left as
  it was. Each level is the previous one halved with a box filter; `img` must be RGB.

- [ ] **Step 1: Write the failing tests** in `backend/tests/test_tiles.py`:

```python
def test_level_sizes_halve_up_to_one_tile() -> None:
    assert level_sizes(2049, 1025) == [(2049, 1025), (1025, 513), (513, 257), (257, 129)]
    assert level_sizes(300, 200) == [(300, 200)]
    assert level_sizes(512, 512) == [(512, 512)]
    assert level_sizes(20000, 300)[-1] == (313, 5)

def test_cut_writes_every_tile_and_meta(tmp_path: Path) -> None:
    meta = cut_tiles(Image.new("RGB", (1100, 600), "navy"), tmp_path / "annotated", "2026-12-08T00:00:00Z")
    assert meta == TileSetMeta(1100, 600, 512, 3, "jpeg", "2026-12-08T00:00:00Z")
    assert read_meta(tmp_path / "annotated") == meta
    names = sorted(p.relative_to(tmp_path / "annotated").as_posix() for p in (tmp_path / "annotated").rglob("*.jpg"))
    assert names == ["0/0_0.jpg", "0/0_1.jpg", "0/1_0.jpg", "0/1_1.jpg", "0/2_0.jpg", "0/2_1.jpg",
                     "1/0_0.jpg", "1/1_0.jpg", "2/0_0.jpg"]
    with Image.open(tmp_path / "annotated/0/2_1.jpg") as edge:
        assert edge.size == (1100 - 1024, 600 - 512)      # edge tiles are smaller, never empty

def test_tile_path_refuses_anything_outside_the_pyramid(tmp_path: Path) -> None:
    meta = cut_tiles(Image.new("RGB", (1100, 600)), tmp_path / "s", "x")
    assert tile_path(tmp_path / "s", meta, 0, 2, 1) == tmp_path / "s/0/2_1.jpg"
    for level, col, row in [(3, 0, 0), (-1, 0, 0), (0, 3, 0), (0, 0, 2), (0, -1, 0), (10**9, 0, 0)]:
        assert tile_path(tmp_path / "s", meta, level, col, row) is None

def test_a_failed_cut_leaves_the_old_set_whole(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    old = cut_tiles(Image.new("RGB", (600, 600)), tmp_path / "s", "old")
    # make the third tile save raise OSError("No space left on device")
    with pytest.raises(OSError):
        cut_tiles(Image.new("RGB", (1100, 600)), tmp_path / "s", "new")
    assert read_meta(tmp_path / "s") == old
    assert [p.name for p in tmp_path.iterdir()] == ["s"]      # no temporary directory left

def test_a_set_without_meta_reads_as_absent_and_partials_are_cleared(settings: Settings) -> None:
    # tiles_dir(...)/"0"/"0_0.jpg" present, no meta.json -> read_meta is None
    # a leftover ".annotated-abc" directory under renders/<id>/tiles -> clear_partial_sets == 1, gone

def test_webp_tiles_when_the_build_has_webp(tmp_path: Path) -> None:
    if not features.check("webp"): pytest.skip("Pillow built without WebP")
    meta = cut_tiles(Image.new("RGB", (600, 400)), tmp_path / "s", "x", fmt="webp", quality=85)
    assert meta.format == "webp" and (tmp_path / "s/0/1_0.webp").is_file()
```

- [ ] **Step 2: Run** `cd backend && .venv/bin/pytest -q tests/test_tiles.py`. Expected: FAIL,
  `ModuleNotFoundError: app.tiles`.
- [ ] **Step 3: Implement `app/tiles.py`** to the interface above. `meta.json` is the dataclass
  as JSON, written last inside the temporary directory. `read_meta` returns `None` for a
  missing file, bad JSON, or missing keys (logged at warning without the path's parents).
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: cut tile pyramids from an image (#303)` (the two files).

### Task 2: The measurement and the owner's choice

**Files:**
- Create: `backend/scripts/measure_tiles.py`
- Modify: `Makefile` (target `tile-measure`, in `.PHONY`; `CLAUDE.md` Commands list gains the
  line `make tile-measure IMAGES="a.jpg b.jpg" OUT=dir`)
- Test: `backend/tests/test_measure_tiles.py`

**Interfaces:**
- Consumes: `cut_tiles`, `level_sizes` from Task 1.
- Produces: `measure(image: Path, out: Path, fmt: str, quality: int) -> Measurement` with
  fields `megapixels, fmt, quality, set_bytes, source_bytes, seconds, peak_rss_mb,
  worst_tile_psnr_db`; `main(argv)` runs every combination of JPEG at 85/90/95 and WebP at
  80/90 (WebP skipped with a printed note when unavailable), each in its own subprocess so the
  peak memory is that run's own, prints one Markdown table and writes, per image and setting,
  two 512 px level-0 crops as PNG beside the same crop of the source: the worst-PSNR tile and
  the centre tile.
- PSNR per tile from `ImageChops.difference` and `ImageStat.Stat(...).rms`; peak memory from
  `resource.getrusage(RUSAGE_SELF).ru_maxrss`.

- [ ] **Step 1: Write the failing test**: `measure` on a 1100 × 600 gradient-plus-noise image
  written to `tmp_path` returns `megapixels == pytest.approx(0.66)`, `set_bytes > 0`,
  `worst_tile_psnr_db > 30` at JPEG 90, and writes its tiles under `out` only (the source
  file's bytes and mtime are unchanged).
- [ ] **Step 2: Run** `.venv/bin/pytest -q tests/test_measure_tiles.py`. Expected: FAIL (no module).
- [ ] **Step 3: Implement** the script and the Makefile target
  (`cd backend && .venv/bin/python -m scripts.measure_tiles --out "$(abspath $(OUT))" $(abspath-ed IMAGES)`).
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Run the measurement for the owner.** The lead (not a subagent) names three
  originals from the dev library (the 18252 × 12016 mosaic, one 12494 × 8350 frame, one image
  near 18 MP) and their `annotated.jpg`, with `OUT` in the session scratch directory. Record
  the table in the PR description and show the owner the table and the crops.
- [ ] **Step 6: Owner's choice (gate on the merge, not on Tasks 3–6).** Set `TILE_FORMAT` and
  `TILE_QUALITY` to what the owner picks; note the cutting time of the largest image (it is
  the longest an export can wait, Task 3) in the PR description and in INSTALL (Task 6).
- [ ] **Step 7: Commit** `chore: measure tile formats on real images (#303)`.

### Task 3: The cutting worker and the shared lock

**Files:**
- Create: `backend/app/tile_worker.py`
- Modify: `backend/tests/conftest.py` (a `make_tile_worker(settings, db)` helper)
- Test: `backend/tests/test_tile_worker.py`

**Interfaces:**
- Consumes: `cut_tiles`, `read_meta`, `tiles_dir`, `clear_partial_sets` (Task 1);
  `gallery.visible_image(settings, db, image_id) -> ImageRecord | None` (existing);
  `db.published_images()` (existing).
- Produces:
  ```python
  class TileWorker:
      def __init__(self, db: Database, settings: SettingsSource | Settings,
                   lock: asyncio.Lock) -> None
      lock: asyncio.Lock                     # held around every cut; the export route takes it too
      async def start(self) -> None          # clear_partial_sets, then enqueue_stale(), then the task
      async def stop(self) -> None
      def enqueue(self, image_id: str) -> None       # no duplicate while already queued
      def enqueue_stale(self) -> int                 # every published image whose set is not current
      async def process(self, image_id: str) -> None # one image; public for tests
      async def drain(self) -> None                  # await queue.join(); for tests
  def annotated_is_current(settings: Settings, rec: ImageRecord) -> bool
      # meta present and meta.source == rec.exported_at
  ```
- `process`: under the lock, re-read the record with `visible_image`; return if it is gone, not
  visible, or already current; open `annotated.jpg`, convert to RGB keeping its ICC profile,
  `cut_tiles(..., source=rec.exported_at)` in `asyncio.to_thread`. After the cut, if the
  record's `exported_at` moved meanwhile, enqueue it again. If the image was deleted during
  the cut, remove the set just written (`delete_image_files` must stay the last word). Any
  exception from the cut is logged with `log.exception("tiles: cutting %s failed", image_id)`
  and swallowed; `asyncio.CancelledError` is re-raised.

- [ ] **Step 1: Write the failing tests** (each builds a published, exported record on
  `tmp_path` with `seed_image` plus a small `annotated.jpg`/`annotated_preview.jpg` and
  `db.update_image(...)`; factor that into a local `published(settings, db, image_id)` helper):

```python
def test_process_cuts_a_published_image_once(...)        # meta.source == exported_at; a second process() does not rewrite (mtime of meta.json unchanged)
def test_an_unpublished_or_unknown_image_is_skipped(...) # no tiles directory created; no exception
def test_start_cuts_what_is_missing_or_stale_and_nothing_else(...)  # three images: current, stale source, missing -> enqueue_stale() == 2; after drain all current; a leftover ".annotated-x" dir is gone
def test_a_failing_cut_is_logged_and_the_next_image_is_cut(...)     # monkeypatch cut_tiles to raise OSError for img-1; caplog has "cutting img-1 failed"; img-2 current; lock not held afterwards
def test_an_image_deleted_during_its_cut_leaves_no_files(...)       # cut_tiles wrapper deletes the record and files mid-way; render dir absent afterwards
def test_a_newer_export_during_the_cut_is_cut_again(...)            # exported_at changes mid-cut; after drain meta.source is the new stamp
def test_the_lock_is_held_while_cutting(...)                        # inside the patched cut, worker.lock.locked() is True
def test_enqueue_ignores_an_id_already_queued(...)
```

- [ ] **Step 2: Run** `.venv/bin/pytest -q tests/test_tile_worker.py`. Expected: FAIL (no module).
- [ ] **Step 3: Implement `TileWorker`** on the pattern of `SolveWorker` (`asyncio.Queue[str]`,
  a `_queued` set, one task named `tile-worker`, the same last-resort guard in the loop).
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat: background worker that cuts annotated tiles (#303)`.

### Task 4: Wire the worker into the app, publish and export

**Files:**
- Modify: `backend/app/main.py` (create one `asyncio.Lock` and the `TileWorker`; put the worker
  on `app.state`; `await tile_worker.start()` after `worker.start()`, `stop()` in the `finally`)
- Modify: `backend/app/api/deps.py` (`get_tile_worker`, `TileWorkerDep`)
- Modify: `backend/app/api/images.py` (`set_published`: enqueue when it becomes true;
  `export_image`: take `tile_worker.lock` around the `asyncio.to_thread(_render_export, ...)`
  call, and enqueue after `db.update_image` when the record is published)
- Test: `backend/tests/test_gallery.py` (append)

**Interfaces:**
- Consumes: `TileWorker`, `annotated_is_current` (Task 3).
- Produces: `TileWorkerDep`; `request.app.state.tile_worker`.

- [ ] **Step 1: Write the failing tests** (the `TestClient` runs the lifespan; wait for the cut
  with a short poll on `annotated_is_current`, the way `wait_for_status` polls):

```python
def test_publishing_cuts_the_annotated_tiles(client, settings, sample_jpeg)       # after publish, meta.json appears with source == exported_at
def test_an_export_of_a_published_image_recuts(client, settings, sample_jpeg)     # export again -> meta.source becomes the new exported_at
def test_an_export_of_an_unpublished_image_cuts_nothing(client, settings, sample_jpeg)
def test_unpublishing_keeps_the_tiles_and_deleting_removes_them(client, settings, sample_jpeg)
def test_start_up_cuts_a_published_image_that_has_no_tiles(settings, fake_solver, sample_jpeg)
    # publish with one client, remove the tiles dir, close; a second make_client on the same settings cuts them again
def test_an_export_waits_for_a_running_cut_and_then_succeeds(client, settings, sample_jpeg, monkeypatch)
    # a patched cut_tiles blocks on a threading.Event; the export request (in a thread) has not returned
    # while it blocks; set the event; the export returns 200 and the set ends current for the new export
```

- [ ] **Step 2: Run** `.venv/bin/pytest -q tests/test_gallery.py`. Expected: the six new tests FAIL.
- [ ] **Step 3: Implement** the wiring. The lock is created inside `create_app` and passed to
  `TileWorker`; the export route reaches it through `TileWorkerDep`.
- [ ] **Step 4: Run** `.venv/bin/pytest -q`. Expected: PASS (whole backend suite: the lifespan
  now starts a second worker for every existing test).
- [ ] **Step 5: Commit** `feat: cut tiles on publish, on export and at start-up (#303)`.

### Task 5: The tile route and `zoom` on the gallery item

**Files:**
- Modify: `backend/app/models.py` (`TileSet`, `GalleryZoom`; `GalleryItem.zoom`)
- Modify: `backend/app/api/gallery.py` (`gallery_item` takes `settings`; the route)
- Modify: `backend/app/seo.py` and any other caller of `gallery_item` (pass `settings`)
- Modify: `frontend/src/api.ts` (`TileSet`, `GalleryItem.zoom`), `frontend/src/pages/galleryTestItem.ts`
- Test: `backend/tests/test_gallery.py` (append)

**Interfaces:**
- Consumes: `read_meta`, `tile_path`, `tiles_dir`, `MEDIA_TYPES`, `TILE_SETS` (Task 1);
  `annotated_is_current` (Task 3).
- Produces:
  ```python
  class TileSet(BaseModel):
      width: int; height: int; tile_size: int; levels: int
      url: str   # "/api/gallery/<id>/tiles/annotated/{level}/{col}_{row}?v=<quoted exported_at>"
  class GalleryZoom(BaseModel):
      annotated: TileSet | None = None
      plain: TileSet | None = None      # always None in this PR
  # GalleryItem gains:  zoom: GalleryZoom
  def gallery_item(rec: ImageRecord, settings: Settings) -> GalleryItem
  ```
  ```
  GET|HEAD /api/gallery/{image_id}/tiles/{tile_set}/{level}/{name}
  ```
  `level` is taken as text and must match `^\d{1,3}$` (so a bad value is the gallery's 404, not
  a validation error); `name` must match `^(\d{1,6})_(\d{1,6})$`; `tile_set` must be `"annotated"`
  (`"plain"` and anything else: 404). Order of checks: `_visible`, the set name, `read_meta`,
  `tile_path`, `is_file`; every miss is `_not_found()`. Response: `FileResponse` with
  `MEDIA_TYPES[meta.format]` and `Cache-Control: CACHE`. The `{level}`, `{col}`, `{row}` braces
  in `TileSet.url` are literal text for the viewer to fill.
  TypeScript mirror: `interface TileSet { width: number; height: number; tile_size: number;
  levels: number; url: string }`, `zoom: { annotated: TileSet | null; plain: TileSet | null }`.

- [ ] **Step 1: Write the failing tests:**

```python
def test_the_item_names_the_annotated_tiles_once_they_are_cut(anon_client, client, settings, sample_jpeg)
    # zoom == {"annotated": {"width": W, "height": H, "tile_size": 512, "levels": n,
    #          "url": f"/api/gallery/{id}/tiles/annotated/{{level}}/{{col}}_{{row}}?v={quote(exported_at)}"}, "plain": None}
def test_the_item_has_no_zoom_before_the_cut_and_after_a_newer_export(...)   # annotated is None both times (patch the worker's cut to block)
def test_a_tile_is_served_to_a_visitor_with_the_gallery_cache_header(anon_client, ...)
    # GET level 0 tile 0_0: 200, image/jpeg, Cache-Control == "public, no-cache", a JPEG ≤ 512 px; HEAD: 200, empty body
def test_tiles_of_an_unpublished_image_and_with_the_gallery_off_are_404(...)
@pytest.mark.parametrize("path", ["plain/0/0_0", "nope/0/0_0", "annotated/99/0_0", "annotated/-1/0_0",
    "annotated/0/999_0", "annotated/0/0_999", "annotated/0/a_b", "annotated/0/0_0.jpg",
    "annotated/0/..%2F..%2Fmeta.json", "annotated/0/1234567_0", "annotated/x/0_0"])
def test_a_tile_that_does_not_exist_is_the_plain_404(anon_client, published, path)
    # status 404 (422 is not acceptable: declare level so a non-integer is a 404), detail "Image not found.", no server path in the body
def test_the_list_and_the_single_item_agree_on_zoom(...)
```

- [ ] **Step 2: Run** `.venv/bin/pytest -q tests/test_gallery.py tests/test_seo.py`. Expected: new tests FAIL.
- [ ] **Step 3: Implement.** Update `frontend/src/api.ts`
  and `galleryTestItem.ts` (`zoom: { annotated: null, plain: null }`).
- [ ] **Step 4: Run** `make lint test` from the repo root. Expected: PASS (backend and frontend).
- [ ] **Step 5: Commit** `feat: public tile route and zoom on the gallery item (#303)`.

### Task 6: Documents, smoke test, pull request

**Files:**
- Modify: `backend/app/storage.py` (module docstring: the `data/renders/<id>/tiles/…` lines)
- Modify: `docs/SPEC.md` (§ 7: the tile files and `meta.json`; § 8: the tile route and
  `zoom` on the gallery item; § 5.5 is left for the viewer PR)
- Modify: `docs/INSTALL.md` (tiles take disk, with the measured figure per megapixel; the first
  start after the upgrade cuts tiles for every published image and an export started meanwhile
  waits for the image in progress, with the measured worst case)
- Modify: `docs/ARCHITECTURE.md` (the tile worker and the shared lock, one paragraph)

- [ ] **Step 1:** Write the four document changes with the measured numbers from Task 2.
- [ ] **Step 2:** `make lint test` and `make e2e`. Expected: PASS, including `parity.spec.ts`
  (unchanged behaviour; this proves the second worker does not disturb the app under the
  browser suite).
- [ ] **Step 3:** `make build` then `docker image ls astrocaption:local`. Expected: under 400 MB.
- [ ] **Step 4: Review ritual** (CLAUDE.md): `/code-review high`, a silent-failure pass on the
  diff, `/simplify`; fix; re-run `make lint test`.
- [ ] **Step 5: Owner smoke test on `make dev`** (restart the `astrocaption-dev` unit first;
  smoke on :5173). Hand the owner this list and wait for the verdict before committing the
  last fixes: the gallery and an image page look and behave exactly as before; after publishing
  an image `GET /api/gallery/<id>` shows `zoom.annotated` within the measured time; an export
  of a published image still completes; the server log shows one "tiles" line per image cut at
  start-up and no traceback.
- [ ] **Step 6:** Commit `docs: tile files, route and worker (#303)`; push; `gh pr create` with
  the measurement table, "Part of #303" (not "Closes"), and what was and was not verified;
  `gh pr checks --watch`. Stop there: the owner merges.
