# Catalogue views PR 3 (API and settings) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve, for the owner and for visitors, each catalogue's completion and its entries with the newest photo of each, and add the two visitor settings.

**Architecture:** One database method returns the `(collection, designation, image)` rows of the index for either audience; a pure function folds those rows and `collections.json` into response models. A new `backend/app/api/catalogues.py` holds two routers, owner (`/api/catalogues`) and public (`/api/gallery/catalogues`), the public one behind the gallery's own gate. `Settings`, `ConfigOut` and `ConfigUpdate` gain two booleans.

**Tech Stack:** Python 3.13+ standard library, SQLite, FastAPI, Pydantic, pytest. No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-30-catalogue-views-design.md`, section "API and settings (PR 3)". Issue #302, milestone "Later (post-v1)". SPEC.md sections touched: § 7 (config keys), § 8 (API).

**Two departures from the spec, for the owner to accept:**

1. **The Config page's "Catalogues" panel moves to PR 4.** The spec's PR list puts it here; its page section lists it with the page. A panel whose two checkboxes change nothing a person can see until the page exists would confuse, so this PR is backend only: the settings are live through `/api/config` and `config.json`.
2. **A published image whose export files are gone is neither counted nor linked** for visitors. The spec counts it in SQL and only skips it as the card's picture. The filtered gallery a card opens already skips such an image, so counting it would show "3 photos" above a list of 2.

**Changed during review (2026-12-04):** `photos_of` takes no `keep` callback; the public routes filter the rows first (`api/catalogues.py::_visible_rows`, one disk check and one warning per image per request). `entry_photos` reads the two index columns as BLOBs and skips a row that is not UTF-8. `_flag_from_config` and the new reader are one function, `_bool_from_config`.

## Global Constraints

- Work in the worktree `/home/dmitr/astrocaption-worktrees/catalogue-api` on branch `feat/catalogue-api`; run checks from its `backend` directory with the shared venv `/home/dmitr/astrocaption/backend/.venv/bin/{python,ruff,mypy}`.
- Tests never use the network and never call nova. Never touch `data/`.
- No new dependency. Type hints everywhere; Pydantic models for every response; `make lint test` must pass.
- Public routes are read-only and never expose an unpublished, unsolved or unexported image: not its id, title, thumbnail, nor a count that includes it.
- An owner's figures count every **solved** image; the same solved-only rule the `entry` filter uses, from one shared constant.
- A visitor's figures count images that are published, solved, have `exported_at` set, and whose export files are on disk (`storage.export_exists`).
- With `public_gallery_enabled` off every public route answers 404 `Image not found.`, before anything else is validated.
- An unknown catalogue key is a 404 `Catalogue not found.` on both routers.
- API responses carry no server paths or exception text.
- The two settings live in `config.json` only: no environment override, not in `LOCKABLE`.
- Do not commit before the owner's smoke test. Stage by path, never `git add -A`.

## Review Focus

1. **An unpublished image with M 42 beside a published one**: the visitor's count is 1, `photos` is 1 and the card's image is the published one even when the unpublished one is newer. One test per hiding condition (unpublished, re-solve failed, never exported, export files deleted). Task 2.
2. **Missing entries hidden** (the default): a visitor's `entries` holds photographed entries only, and with completion hidden `total` is null in both public routes. Task 3.
3. **Route order**: `/api/gallery/catalogues` must not be swallowed by `/api/gallery/{image_id}` (it would answer 404 `Image not found.` with the gallery on). Task 3.
4. **An index row whose designation is not in `collections.json`** (a hand-edited row, or a row from a newer data file after a downgrade) must not raise and must not push `photographed` above `total`. Task 2.
5. **A `config.json` value that is not a JSON boolean** (`"no"`, `0`, `null`) keeps the default with a warning naming the key, never the value. Task 1.

---

### Task 1: the two settings

**Files:**
- Modify: `backend/app/config.py` (`Settings`, `_flag_from_config`, `load_settings`)
- Modify: `backend/app/models.py` (`ConfigOut`, `ConfigUpdate`)
- Modify: `backend/app/api/config.py` (`config_out`, `_updates_for`)
- Test: `backend/tests/test_config.py`, `backend/tests/test_config_api.py`, `backend/tests/test_api.py` (the two full `ConfigOut` bodies at lines 62 and 71)

**Interfaces:**
- Produces:
  - `Settings.catalogues_show_missing: bool = False`
  - `Settings.catalogues_show_completion: bool = True`
  - `ConfigOut.catalogues_show_missing: bool`, `ConfigOut.catalogues_show_completion: bool`
  - `ConfigUpdate.catalogues_show_missing: bool | None = None`, `ConfigUpdate.catalogues_show_completion: bool | None = None`

- [ ] **Step 1: Write the failing tests.**

In `test_config.py`:

```python
def test_catalogue_settings_default_and_read_from_config(tmp_path: Path) -> None:
    s = load_settings(env_for(tmp_path))
    assert (s.catalogues_show_missing, s.catalogues_show_completion) == (False, True)
    (tmp_path / "config.json").write_text(
        json.dumps({"catalogues_show_missing": True, "catalogues_show_completion": False})
    )
    s = load_settings(env_for(tmp_path))
    assert (s.catalogues_show_missing, s.catalogues_show_completion) == (True, False)
    assert s.locked_by == {}


@pytest.mark.parametrize("bad", ["no", 0, 1, [], "SECRET"])
def test_a_catalogue_setting_that_is_not_a_boolean_keeps_its_default(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, bad: object
) -> None:
    (tmp_path / "config.json").write_text(
        json.dumps({"catalogues_show_missing": bad, "catalogues_show_completion": bad})
    )
    with caplog.at_level(logging.WARNING):
        s = load_settings(env_for(tmp_path))
    assert (s.catalogues_show_missing, s.catalogues_show_completion) == (False, True)
    assert "catalogues_show_missing" in caplog.text
    assert "catalogues_show_completion" in caplog.text
    assert "SECRET" not in caplog.text
```

In `test_config_api.py` (use the file's existing client fixtures and its pattern for a saved-then-read value):

```python
def test_catalogue_settings_are_reported_saved_and_reject_null(client: TestClient) -> None:
    body = client.get("/api/config").json()
    assert body["catalogues_show_missing"] is False
    assert body["catalogues_show_completion"] is True
    saved = client.put(
        "/api/config", json={"catalogues_show_missing": True, "catalogues_show_completion": False}
    )
    assert saved.status_code == 200
    assert saved.json()["catalogues_show_missing"] is True
    assert client.get("/api/config").json()["catalogues_show_completion"] is False
    assert client.put("/api/config", json={"catalogues_show_missing": None}).status_code == 422
    assert client.put("/api/config", json={"catalogues_show_completion": "yes"}).status_code == 422
```

Add both keys (`False`, `True`) to the two expected `ConfigOut` bodies in `test_api.py`.

- [ ] **Step 2: Run them.** `pytest tests/test_config.py tests/test_config_api.py tests/test_api.py -q` — Expected: the new tests FAIL (`AttributeError` / `KeyError` on the new names).

- [ ] **Step 3: Implement.**
  - `config.py`: generalise `_flag_from_config(raw: object, *, key: str = "public_gallery_enabled", default: bool = True) -> bool`. For the gallery key the existing warning text stays word for word (a test pins it); for other keys the warning is `"ignoring %s in config.json: not true/false; the default applies"` with the key. `load_settings` passes the two new `Settings` fields.
  - `models.py`: the four fields above; add both names to `ConfigUpdate`'s `_null_is_not_a_value` validator. `ConfigUpdate` booleans must be strict (`"yes"` is a 422): check how `public_gallery_enabled` behaves today and declare the new ones the same way; if today's field accepts `"yes"`, use `StrictBool | None` for the new two and leave the old one alone.
  - `api/config.py`: both fields in `config_out`; in `_updates_for`, `if body.X is not None: updates["X"] = body.X` for each.

- [ ] **Step 4: Run again.** Same command — Expected: PASS. Then `pytest -q` — Expected: all pass.

---

### Task 2: the rows and the fold

**Files:**
- Modify: `backend/app/db.py` (shared solved-only constant, `EntryPhoto`, `Database.entry_photos`)
- Modify: `backend/app/models.py` (response models)
- Create: `backend/app/catalogue_views.py`
- Test: `backend/tests/test_catalogue_views.py`

**Interfaces:**
- Consumes: `collection_entries` (PR 2), `app.catalog.collections.collections()`, `Collection`, `CollectionKey`, `storage.export_exists`.
- Produces, in `db.py`:
  - `_SOLVED_COND = "solve_status = 'solved'"`, used by `_filter_conditions`' entry branch and by `entry_photos`.
  - `@dataclass(frozen=True) class EntryPhoto: collection: str; designation: str; image: ImageRecord`
  - `Database.entry_photos(self, *, public: bool, collection: CollectionKey | None = None) -> list[EntryPhoto]` — the index's rows joined with `images`, newest image first (`images.rowid DESC`), solved only; with `public` also `published = 1 AND exported_at IS NOT NULL`. `_LIGHT_COLUMNS` for the image (no WCS header). One query.
- Produces, in `models.py`:

```python
class CatalogueImage(BaseModel):
    id: str
    title: str
    thumb_url: str


class CatalogueSummary(BaseModel):
    key: str
    title: str
    photographed: int
    total: int | None  # null only for a visitor while completion is hidden


class CatalogueEntryOut(BaseModel):
    designation: str
    name: str | None
    type: str
    constellation: str | None
    ra: float
    dec: float
    size_arcmin: float | None
    magnitude: float | None
    photos: int
    image: CatalogueImage | None


class CatalogueDetail(CatalogueSummary):
    entries: list[CatalogueEntryOut]


class PublicCatalogueDetail(CatalogueDetail):
    show_missing: bool
    show_completion: bool
```

- Produces, in `catalogue_views.py`:
  - `Photos = dict[str, list[ImageRecord]]` (designation to its images, newest first)
  - `photos_of(collection: Collection, rows: Iterable[EntryPhoto], keep: Callable[[ImageRecord], bool] = lambda _: True) -> Photos` — rows of this collection whose designation the collection lists and whose image passes `keep`; `keep` is called once per image id.
  - `summary(collection: Collection, photos: Photos, *, with_total: bool = True) -> CatalogueSummary`
  - `entries(collection: Collection, photos: Photos, thumb_url: Callable[[ImageRecord], str], *, with_missing: bool = True) -> list[CatalogueEntryOut]` — catalogue order; `photos` is the list's length, `image` its first element.

- [ ] **Step 1: Write the failing tests** in `backend/tests/test_catalogue_views.py`. Seed with the helpers of `test_collection_reindex.py` (`solved(settings, image_id, enabled)`: object 1 is M 42, object 2 is M 43); mark rows published and exported by direct `UPDATE images SET published = 1, exported_at = '2026-12-01T00:00:00Z'` on the test database. If the seed helpers are needed in three test files now, move them to `tests/conftest.py` rather than copying a fourth time.

```python
def test_entry_photos_lists_solved_images_newest_first(settings: Settings) -> None:
    db = solved(settings, "old")
    solved(settings, "new")
    rows = db.entry_photos(public=False, collection="messier")
    assert [(r.designation, r.image.id) for r in rows] == [("M 42", "new"), ("M 42", "old")]
    assert db.entry_photos(public=False, collection="barnard") == []
    assert len(db.entry_photos(public=False)) == 2


def test_entry_photos_leaves_out_an_image_that_is_no_longer_solved(settings: Settings) -> None:
    db = solved(settings)
    with db.connect() as conn:
        conn.execute("UPDATE images SET solve_status = 'failed'")
    assert db.entry_photos(public=False) == []


@pytest.mark.parametrize(
    "hide",
    ["published = 0", "exported_at = NULL", "solve_status = 'failed'"],
)
def test_public_entry_photos_need_published_solved_and_exported(
    settings: Settings, hide: str
) -> None:
    db = solved(settings, "shown")
    solved(settings, "hidden")  # newer
    with db.connect() as conn:
        conn.execute("UPDATE images SET published = 1, exported_at = '2026-12-01T00:00:00Z'")
        conn.execute(f"UPDATE images SET {hide} WHERE id = 'hidden'")
    assert [r.image.id for r in db.entry_photos(public=True)] == ["shown"]


def test_the_fold_counts_and_orders(settings: Settings) -> None:
    db = solved(settings, "a", enabled=(True, True))
    solved(settings, "b")  # M 42 only, newer
    messier = collections().collections[0]
    photos = photos_of(messier, db.entry_photos(public=False))
    assert summary(messier, photos) == CatalogueSummary(
        key="messier", title="Messier", photographed=2, total=110
    )
    assert summary(messier, photos, with_total=False).total is None
    cards = entries(messier, photos, lambda rec: f"/t/{rec.id}")
    assert [c.designation for c in cards] == [e.designation for e in messier.entries]
    m42 = next(c for c in cards if c.designation == "M 42")
    assert (m42.photos, m42.image) == (
        2, CatalogueImage(id="b", title=m42.image.title, thumb_url="/t/b")
    )
    assert (m42.name, m42.type, m42.constellation) == ("Orion Nebula", m42.type, "Ori")
    m1 = next(c for c in cards if c.designation == "M 1")
    assert (m1.photos, m1.image) == (0, None)
    assert [c.designation for c in entries(messier, photos, str, with_missing=False)] == [
        "M 42", "M 43",
    ]


def test_keep_drops_an_image_everywhere_and_falls_back_to_the_next(settings: Settings) -> None:
    db = solved(settings, "old")
    solved(settings, "new")
    messier = collections().collections[0]
    seen: list[str] = []

    def keep(rec: ImageRecord) -> bool:
        seen.append(rec.id)
        return rec.id != "new"

    photos = photos_of(messier, db.entry_photos(public=False), keep)
    assert [r.id for r in photos["M 42"]] == ["old"]
    assert sorted(seen) == ["new", "old"]  # once per image, not once per row


def test_a_row_for_a_designation_the_collection_does_not_list_is_ignored(
    settings: Settings,
) -> None:
    db = solved(settings)
    with db.connect() as conn:
        conn.execute("INSERT INTO collection_entries VALUES ('img-1', 'messier', 'M 999')")
    messier = collections().collections[0]
    photos = photos_of(messier, db.entry_photos(public=False))
    assert set(photos) == {"M 42"}
    assert summary(messier, photos).photographed == 1
```

- [ ] **Step 2: Run.** `pytest tests/test_catalogue_views.py -q` — Expected: FAIL at import (`catalogue_views` does not exist).

- [ ] **Step 3: Implement** the constant, `EntryPhoto`, `entry_photos`, the models and the three functions as specified. `entry_photos` builds its WHERE from `_SOLVED_COND` and, for `public`, from `_GALLERY_CONDS` plus `exported_at IS NOT NULL`; the collection is a bound parameter.

- [ ] **Step 4: Run.** Same command — Expected: PASS. Then `pytest -q` — Expected: all pass (the `entry` filter tests prove the shared constant changed nothing).

---

### Task 3: the two routers

**Files:**
- Create: `backend/app/api/catalogues.py`
- Modify: `backend/app/main.py` (`API_ROUTERS`: `catalogues.public_router` **before** `gallery.router`, `catalogues.router` anywhere)
- Test: `backend/tests/test_catalogues_api.py`

**Interfaces:**
- Consumes: Task 1's settings, Task 2's `entry_photos`, `photos_of`, `summary`, `entries`; `gallery.require_gallery_open`, `gallery.gallery_item` (for the public thumb URL shape), `storage.export_exists`; `deps.require_owner`, `DbDep`, `SettingsDep`.
- Produces:
  - `router = APIRouter(prefix="/api/catalogues", tags=["catalogues"], dependencies=[Depends(require_owner)])`
    - `GET ""` → `list[CatalogueSummary]`
    - `GET "/{key}"` → `CatalogueDetail`; thumb URL `/api/images/{id}/files/thumb`
  - `public_router = APIRouter(prefix="/api/gallery/catalogues", tags=["gallery"], dependencies=[Depends(require_gallery_open)])`
    - `GET ""` and `HEAD ""` → `list[CatalogueSummary]`, `total` null unless `catalogues_show_completion`
    - `GET "/{key}"` and `HEAD` → `PublicCatalogueDetail`; thumb URL `/api/gallery/{id}/files/thumb`; `keep` is `export_exists`; `with_missing` is `catalogues_show_missing`
  - `CATALOGUE_NOT_FOUND = "Catalogue not found."`

- [ ] **Step 1: Write the failing tests** in `backend/tests/test_catalogues_api.py`, with the `client` / `anon_client` fixtures and the `solved_image`, `exported_image`, `published_image`, `set_published` helpers of `test_gallery.py` (import them, or move them to `conftest.py` if importing between test modules is not the suite's habit). The Orion fixture holds M 42 and M 43; assert on those and derive expected counts from the owner's response where the fixture's full contents are not the point.

```python
def test_owner_routes_need_a_session(anon_client: TestClient) -> None:
    for url in ("/api/catalogues", "/api/catalogues/messier"):
        resp = anon_client.get(url)
        assert resp.status_code == 401 and resp.json() == {"detail": "Sign in to continue."}


def test_owner_sees_every_solved_image_and_all_gaps(client: TestClient, sample_jpeg: Path) -> None:
    first = solved_image(client, sample_jpeg)
    second = solved_image(client, sample_jpeg)  # not exported, not published
    tiles = client.get("/api/catalogues").json()
    assert [(t["key"], t["total"]) for t in tiles] == [
        ("messier", 110), ("caldwell", 109), ("sharpless", 313), ("barnard", 349),
    ]
    body = client.get("/api/catalogues/messier").json()
    assert body["photographed"] == tiles[0]["photographed"] >= 1
    assert len(body["entries"]) == 110
    m42 = next(e for e in body["entries"] if e["designation"] == "M 42")
    assert m42["photos"] == 2
    assert m42["image"] == {
        "id": second["id"], "title": second["title"],
        "thumb_url": f"/api/images/{second['id']}/files/thumb",
    }
    assert client.get(m42["image"]["thumb_url"]).status_code == 200
    assert first["id"] != second["id"]


def test_an_unknown_catalogue_is_a_404(
    client: TestClient, anon_client: TestClient
) -> None:
    for c, url in ((client, "/api/catalogues/ngc"), (anon_client, "/api/gallery/catalogues/ngc")):
        resp = c.get(url)
        assert resp.status_code == 404 and resp.json() == {"detail": "Catalogue not found."}


def test_visitor_sees_published_images_only_and_no_gaps_by_default(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path
) -> None:
    published = published_image(client, sample_jpeg)
    exported_image(client, sample_jpeg)  # newer, exported, not published
    solved_image(client, sample_jpeg)  # newest, not exported
    body = anon_client.get("/api/gallery/catalogues/messier").json()
    assert (body["show_missing"], body["show_completion"]) == (False, True)
    assert body["total"] == 110
    assert all(e["photos"] == 1 for e in body["entries"])
    assert len(body["entries"]) == body["photographed"]
    m42 = next(e for e in body["entries"] if e["designation"] == "M 42")
    assert m42["image"]["id"] == published["id"]
    assert m42["image"]["thumb_url"] == f"/api/gallery/{published['id']}/files/thumb"
    assert anon_client.get(m42["image"]["thumb_url"]).status_code == 200
    text = anon_client.get("/api/gallery/catalogues/messier").text
    assert "/api/images/" not in text and "data/" not in text
    tiles = anon_client.get("/api/gallery/catalogues").json()
    assert tiles[0] == {
        "key": "messier", "title": "Messier",
        "photographed": body["photographed"], "total": 110,
    }
    assert anon_client.head("/api/gallery/catalogues").status_code == 200
    assert anon_client.head("/api/gallery/catalogues/messier").status_code == 200


def test_visitor_figures_drop_an_image_whose_export_files_are_gone(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path, settings: Settings
) -> None:
    kept = published_image(client, sample_jpeg)
    gone = published_image(client, sample_jpeg)  # newer
    shutil.rmtree(render_dir(settings, gone["id"]))
    body = anon_client.get("/api/gallery/catalogues/messier").json()
    m42 = next(e for e in body["entries"] if e["designation"] == "M 42")
    assert (m42["photos"], m42["image"]["id"]) == (1, kept["id"])


def test_unpublishing_empties_the_visitors_catalogue(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path
) -> None:
    image = published_image(client, sample_jpeg)
    assert anon_client.get("/api/gallery/catalogues/messier").json()["photographed"] >= 1
    assert set_published(client, image["id"], False).status_code == 200
    body = anon_client.get("/api/gallery/catalogues/messier").json()
    assert (body["photographed"], body["entries"]) == (0, [])


def test_the_two_settings_shape_the_visitors_response(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path
) -> None:
    published_image(client, sample_jpeg)
    resp = client.put(
        "/api/config", json={"catalogues_show_missing": True, "catalogues_show_completion": False}
    )
    assert resp.status_code == 200
    body = anon_client.get("/api/gallery/catalogues/messier").json()
    assert (body["show_missing"], body["show_completion"]) == (True, False)
    assert body["total"] is None and body["photographed"] >= 1
    assert len(body["entries"]) == 110
    assert next(e for e in body["entries"] if e["designation"] == "M 1")["image"] is None
    assert all(t["total"] is None for t in anon_client.get("/api/gallery/catalogues").json())
    # the owner's view never follows the visitor settings
    assert client.get("/api/catalogues/messier").json()["total"] == 110


def test_public_catalogue_routes_are_404_with_the_gallery_off(
    tmp_path: Path, fake_solver: Any
) -> None:
    # build the client the way test_gallery_is_404_everywhere_when_switched_off does
    ...
    for url in ("/api/gallery/catalogues", "/api/gallery/catalogues/messier",
                "/api/gallery/catalogues/ngc"):
        resp = anon.get(url)
        assert resp.status_code == 404 and resp.json() == {"detail": "Image not found."}
```

The last test's set-up copies `test_gallery_is_404_everywhere_when_switched_off` (`make_settings(tmp_path, public_gallery_enabled=False)`); write it out in full there.

- [ ] **Step 2: Run.** `pytest tests/test_catalogues_api.py -q` — Expected: FAIL (401/404 where 200 is expected; with the gallery on, the public URLs answer `Image not found.` from `/api/gallery/{image_id}`).

- [ ] **Step 3: Implement** `api/catalogues.py` and register the routers. Each handler is: look the collection up by key (404), `db.entry_photos(...)` once, `photos_of`, then `summary` / `entries`. The list handlers call `entry_photos` once without a collection and fold per collection. The module docstring states the public router's rules as `gallery.py`'s does.

- [ ] **Step 4: Run.** Same command — Expected: PASS. Then `pytest -q`, `ruff check .`, `ruff format --check .`, `mypy` — Expected: all clean.

---

### Task 4: documents

**Files:**
- Modify: `docs/SPEC.md` (§ 7: the two config keys; § 8: the four routes, their fields, the 404s, what a visitor's figures count)
- Modify: `docs/ARCHITECTURE.md` (lines for `catalogue_views.py` and `api/catalogues.py`)
- Modify: `docs/INSTALL.md` (the two `config.json` keys and their defaults; no environment variable; the Config page gains them with the Catalogues page)
- Modify: `docs/superpowers/specs/2026-11-30-catalogue-views-design.md` (the two departures at the top of this plan, dated, in "API and settings (PR 3)" and "PRs")

- [ ] **Step 1:** Write the four edits. SPEC § 5.6 (the section itself) arrives with the page in PR 4.
- [ ] **Step 2:** `make lint test` from the worktree root is not possible without its own `node_modules`; run the backend checks of Task 3 Step 4 here, and the full `make lint test` in `~/astrocaption` once the branch is checked out there for the smoke test. Expected: all pass.

---

## After the tasks

Review ritual (CLAUDE.md): `/code-review high`, a silent-failure pass on the diff, `/simplify`; fix; re-run the checks. Then hand over for the owner's smoke test on `make dev` (**:5173**): signed in, `http://localhost:5173/api/catalogues` and `/api/catalogues/messier`; in a private window, `http://localhost:5173/api/gallery/catalogues/messier`. No commit before the owner's verdict; no merge without the owner's go.
