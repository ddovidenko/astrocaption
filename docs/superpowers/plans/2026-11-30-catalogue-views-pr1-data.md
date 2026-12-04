# Catalogue views PR 1 (data) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the data the Catalogues section needs: the four entry lists as a bundled file, the five objects no solve reports, and M 102 on NGC 5866, so that Messier and Caldwell can reach 100 %.

**Architecture:** Three build scripts under `backend/scripts/` produce three bundled JSON files under `backend/app/catalog/`. `names.json` and `objects.json` exist and change slightly; `collections.json` is new, with a loader module beside it. Nothing reads `collections.json` at run time yet (PR 2 does); this PR only changes what a solve and the start-up backfill report: five more objects and one more name.

**Tech Stack:** Python 3.13+ standard library only (`csv`, `json`, `math`, `urllib`), pytest. No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-30-catalogue-views-design.md`, section "Data (PR 1)". Issue #302, milestone "Later (post-v1)"; the SPEC.md section it will become is § 5.6, and this PR touches § 5.2 "Local catalogue".

## Global Constraints

- Work in a git worktree on branch `feat/catalogue-data`, not in `~/astrocaption` itself: that checkout is served by the `astrocaption-dev` unit, and a start with a new `objects.json` version runs the backfill over the owner's dev database. Never touch `data/`.
- Tests never use the network and never call nova. Every build script keeps a `--from DIR` mode and its tests feed it literal rows.
- No new dependency. Type hints everywhere; `make lint test` must pass.
- Collections, in this order, with these counts: `messier` 110, `caldwell` 109, `sharpless` 313, `barnard` 349.
- Designations are written `M 1`, `C 1`, `Sh2-1`, `B 1` (Barnard suffixes such as `B 44a` are entries of their own).
- M 102 is NGC 5866. No M 101 object carries M 102 today, so nothing is removed from stored data.
- The Serpens halves `Se1` and `Se2` are written `Ser`.
- Do not commit. The owner smoke-tests on `make dev` first (CLAUDE.md); stage by path when the time comes, never `git add -A`.
- API responses and logs carry no server paths; a malformed bundled file is a `ValueError` naming the file by its base name only.

## Review Focus

1. **An image that already holds NGC 5866** must gain `M 102` at the first start after the upgrade, without a re-solve. Test in Task 2 (backfill).
2. **A frame where nova did not report NGC 5866** must still get one object for it, not two. M 102 is therefore an extra name on the existing PGC row, not a row of its own. Test in Task 2 (build).
3. **A real 10′ Sharpless or Barnard object** must keep its size on the card. `objects.json` cannot tell a real 5′ radius from the 5′ default, so sizes come from the source table's `Diam` column. Test in Task 4.
4. **A position at RA just under 24 h, and one near either pole**, must get a constellation, not a miss or a crash. Test in Task 3.
5. **M 40 must stay a star and C 99 must stay apart** through a database reopen: the stored kind is recomputed from `(type, names)` at every start, and a dark nebula never joins a bright one by position. Tests in Task 2.

---

### Task 1: M 102 in the names table

**Files:**
- Modify: `backend/scripts/build_names_catalog.py` (`build`)
- Modify: `backend/app/catalog/names.json` (regenerated)
- Test: `backend/tests/test_build_names_catalog.py`

**Interfaces:**
- Produces: `names.json` in which the group of `NGC 5866` contains `M 102`, and no group pairs `M 102` with `M 101`. `app.catalog.enrich_names` is unchanged.

- [ ] **Step 1: Write the failing tests**

```python
def test_m102_is_ngc_5866_and_not_a_second_name_of_m101() -> None:
    rows = [
        row("NGC5457", "G", M="101"),
        row("NGC5866", "G"),
        row("M102", "Dup", M="101"),
    ]
    groups, _ = build(rows)
    assert ["NGC 5866", "M 102"] in groups
    assert ["NGC 5457", "M 101"] in groups
    assert not any("M 102" in g and "M 101" in g for g in groups)


def test_the_shipped_table_enriches_ngc_5866_with_m102() -> None:
    assert "M 102" in enrich_names(["NGC 5866"])
    assert "M 101" not in enrich_names(["M 102"])
    assert "M 102" not in enrich_names(["NGC 5457"])
```

Use the file's existing row helper (or add `row(name, type_, **columns)` filling every column `build` reads with `""`).

- [ ] **Step 2: Run them and see them fail**

Run: `cd backend && .venv/bin/pytest tests/test_build_names_catalog.py -k m102 -v`
Expected: both FAIL (`['M 102', 'M 101']` is a group today).

- [ ] **Step 3: Implement in `build`**

Two module constants and their use: `SKIPPED_ROWS = frozenset({"M102"})` (OpenNGC's duplicate row, skipped entirely) and `EXTRA_MESSIER = {"NGC5866": 102}` (a row whose `Name` is a key gets `M <n>` as if its `M` column held it). Comment both with the reason: OpenNGC reads M 102 as M 101; the app follows the usual modern reading (#302).

- [ ] **Step 4: Regenerate and inspect the file**

Run: `make names-catalog`, then compare old and new groups with a short throwaway Python diff of the `aliases` lists (not a line diff: the file is one line).
Expected: `['M 102', 'M 101']` gone, `NGC 5866` group gains `M 102`. OpenNGC may have moved since the last build (2026-10-13); list any other changed group in the hand-off note, do not hand-edit the file.

- [ ] **Step 5: Run the names tests and the vectors**

Run: `cd backend && .venv/bin/pytest tests/test_build_names_catalog.py tests/test_names_vectors.py tests/test_objects.py -v` and `make names-vectors && git status --short tests/fixtures/names`
Expected: PASS; `vectors.json` unchanged (it is built from `models.py`, not the table). If it changed, stop and report.

---

### Task 2: Five objects and one name in the position catalogue

**Files:**
- Modify: `backend/tests/conftest.py` (`tan_wcs_text`)
- Modify: `backend/scripts/build_objects_catalog.py` (`SUPPLEMENT`, `EXTRA_NAMES`, `build`, the counts line in `main`)
- Modify: `backend/app/catalog/__init__.py` (`Source`, `KIND_BY_SOURCE`, new `STAR_SOURCES`, `load_objects_catalog`)
- Modify: `backend/app/objects.py` (`STAR_TYPES`, `DARK_SOURCES`)
- Modify: `backend/app/catalog/objects.json` (regenerated)
- Modify: `docs/SPEC.md` § 5.2 "Local catalogue" and the `objects.type` line of § 7
- Test: `backend/tests/test_build_objects_catalog.py`, `backend/tests/test_objects.py`, `backend/tests/test_catalog_backfill.py`, `backend/tests/test_db.py`

**Interfaces:**
- Produces, in `build_objects_catalog.py`:
  `SUPPLEMENT: tuple[Row, ...]` with exactly these rows (J2000 degrees, radius in arcminutes):

  | names | ra | dec | radius_arcmin | type |
  |---|---|---|---|---|
  | `["M 40"]` | 185.5671 | 58.0844 | 1.0 | `supplement-star` |
  | `["M 45"]` | 56.8692 | 24.1053 | 75.0 | `supplement-cluster` |
  | `["C 14"]` | 35.1750 | 57.1375 | 25.0 | `supplement-cluster` |
  | `["C 41"]` | 66.7250 | 15.8667 | 164.5 | `supplement-cluster` |
  | `["C 99"]` | 187.8292 | -63.7433 | 180.0 | `supplement-dark` |

  Positions and the M 45, C 14 and C 41 sizes are OpenNGC's (`M040`, `Mel022`, `C014`, `C041`, `C099` in `addendum.csv`; radius is half `MajAx`). M 40 has no size there: 1′ marks the pair. C 99 has none either: 180′ stands for the roughly 7° × 5° cloud; cite the figure's source in the comment. Each row carries one name: `enrich_names` adds Mel 22, Pleiades, Double Cluster, Hyades and Coalsack Nebula from the names table.
  `EXTRA_NAMES: dict[str, tuple[str, ...]] = {"NGC 5866": ("M 102",)}`.
- Produces, in `app.catalog`: `STAR_SOURCES: frozenset[str] = frozenset({"supplement-star"})`; `KIND_BY_SOURCE` gains `"supplement-cluster": "cluster"` and `"supplement-dark": "nebula"`; `Source` gains the three values.
- Task 4 consumes `SUPPLEMENT` (for C 99's size) and `parse_tsv`, `fetch`, `QUERIES`.

- [ ] **Step 1: Write the failing tests**

In `test_build_objects_catalog.py`, `TABLES` is a new module constant: the dict of the file's five `*_TSV` constants keyed by source, with one line added to the PGC text: `226.622500\t+55.763056\t  53933\t 1.80\tNGC5866               UGC9723`.

```python
def test_build_appends_the_supplement_rows() -> None:
    rows = build(TABLES)
    by_first = {r["names"][0]: r for r in rows}
    assert by_first["M 40"]["type"] == "supplement-star"
    assert by_first["M 45"]["radius_arcmin"] == 75.0
    assert by_first["C 14"] == {"names": ["C 14"], "ra": 35.175, "dec": 57.1375,
                                "radius_arcmin": 25.0, "type": "supplement-cluster"}
    assert by_first["C 41"]["type"] == "supplement-cluster"
    assert by_first["C 99"]["type"] == "supplement-dark"


def test_build_adds_m102_to_the_row_that_carries_ngc_5866_and_makes_no_second_row() -> None:
    rows = build(TABLES)
    carrying = [r for r in rows if "NGC 5866" in r["names"]]
    assert len(carrying) == 1
    assert carrying[0]["names"] == ["PGC 53933", "NGC 5866", "UGC 9723", "M 102"]
    assert carrying[0]["type"] == "pgc"


def test_load_objects_catalog_accepts_a_star_source(tmp_path: Path) -> None:
    path = write_catalog(tmp_path / "objects.json", [
        {"names": ["M 40"], "ra": 185.5671, "dec": 58.0844, "radius_arcmin": 1.0,
         "type": "supplement-star"}])
    assert load_objects_catalog(path).objects[0].type == "supplement-star"


def test_the_shipped_catalogue_carries_the_supplement_and_m102() -> None:
    cat = objects_catalog()
    names = {n for o in cat.objects for n in o.names}
    assert {"M 40", "M 45", "C 14", "C 41", "C 99", "M 102"} <= names
    assert sum(1 for o in cat.objects if "NGC 5866" in o.names) == 1
```

Update `test_kind_by_source_covers_every_source` so that every `Source` value is in `KIND_BY_SOURCE` or `STAR_SOURCES`, and none in both.

In `test_objects.py`:

```python
def test_supplement_sources_classify_by_their_type() -> None:
    assert classify("supplement-star", ["M 40"]) == "star"
    assert classify("supplement-cluster", ["M 45", "Mel 22", "Pleiades"]) == "cluster"
    assert classify("supplement-dark", ["C 99", "Coalsack Nebula"]) == "nebula"


def test_the_coalsack_never_joins_a_bright_nebula_at_the_same_place() -> None:
    bright = SolveObject(id=1, catalog_names=["NGC 4755"], type="lbn", x=500, y=500, radius=200)
    coalsack = SolveObject(id=0, catalog_names=["C 99"], type="supplement-dark", x=500, y=500, radius=200)
    merged = merge_objects([bright], [coalsack], next_id=2)
    assert [o.catalog_names for o in merged] == [["NGC 4755"], ["C 99"]]


def test_a_frame_on_the_double_cluster_gets_c14_between_its_two_clusters() -> None:
    # A 2° field centred on the supplement's C 14 position, 3.6″ per pixel, north up.
    wcs = wcs_for(ra=35.175, dec=57.1375, width=2000, height=2000, arcsec_per_px=3.6)
    hits = objects_from_catalog(wcs, 1.0, objects_catalog())
    c14 = next(o for o in hits if "C 14" in o.catalog_names)
    assert c14.type == "supplement-cluster"
    assert {"Double Cluster", "h & chi Persei"} <= set(c14.catalog_names)
    assert abs(c14.x - 1000) < 2 and abs(c14.y - 1000) < 2
```

The existing tests only have the recorded Orion header (`fixtures/nova/wcs.fits`), which holds none of the new objects. Add one helper to `tests/conftest.py`, `tan_wcs_text(ra: float, dec: float, width: int, height: int, arcsec_per_px: float) -> str`, that writes a minimal north-up TAN header in the form `Wcs.from_text` reads (model it on the recorded file's keywords), and `wcs_for(...)` here is `Wcs.from_text(tan_wcs_text(...))`. The backfill test below stores the same text as the image's `wcs_text`.

In `test_catalog_backfill.py`, following the file's existing setup for a solved image with a stored WCS:

```python
def test_backfill_gives_a_stored_ngc_5866_object_the_name_m102(...) -> None:
    # stored: one object ["NGC 5866"], type "ngc", inside a frame centred on 226.6225, 55.7631;
    # objects_catalog stamp older than the shipped version
    run(db, settings)
    names = db.get_objects(image_id)[0].catalog_names
    assert names[0] == "NGC 5866" and "M 102" in names
    assert len(db.get_objects(image_id)) == 1
```

In `test_db.py`, beside the existing reclassify tests:

```python
def test_reclassify_keeps_a_supplement_star_a_star(...) -> None:
    # store an object type "supplement-star", names ["M 40"]; reopen; reclassify_objects()
    assert db.get_objects(image_id)[0].kind == "star"   # read `kind` the way the neighbouring tests do
```

- [ ] **Step 2: Run them and see them fail**

Run: `cd backend && .venv/bin/pytest tests/test_build_objects_catalog.py tests/test_objects.py tests/test_catalog_backfill.py tests/test_db.py -v`
Expected: the new tests FAIL (unknown type `supplement-star`, no `M 40` row, no `M 102`).

- [ ] **Step 3: Implement**

- `app/catalog/__init__.py`: the constants above; `load_objects_catalog` accepts a `type` in `KIND_BY_SOURCE` or `STAR_SOURCES`.
- `app/objects.py`: `STAR_TYPES = frozenset({"bright", "hd"}) | STAR_SOURCES`; `DARK_SOURCES` gains `"supplement-dark"`.
- `build_objects_catalog.py`: `build` appends copies of `SUPPLEMENT` after the folding (they fold with nothing), then applies `EXTRA_NAMES`: every row whose names include a key gets the extra names it lacks, appended. `main`'s counts line reports the supplement types too.

- [ ] **Step 4: Regenerate and inspect**

Run: `cd backend && .venv/bin/python scripts/build_objects_catalog.py --version 2026-11-30`
Expected output counts: `sharpless` 313, `barnard` 349, `ldn` 1787, `lbn` 934, `pgc` 22800, plus 1 `supplement-star`, 3 `supplement-cluster`, 1 `supplement-dark`. If a CDS table's count moved, stop and report: the collections' sizes are pinned by the spec.

- [ ] **Step 5: Run the backend suite**

Run: `cd backend && .venv/bin/pytest -q`
Expected: PASS. A test that pins the catalogue's version string or total count needs its number updated; nothing else should move.

- [ ] **Step 6: SPEC**

§ 5.2 "Local catalogue": name the supplement (five objects, three source values, why: #302), and that NGC 5866 carries M 102. § 7 `objects.type`: add `supplement-star|supplement-cluster|supplement-dark`.

---

### Task 3: Constellation from a position

**Files:**
- Create: `backend/scripts/constellations.py`
- Create: `backend/scripts/constellation_boundaries.tsv` (CDS VI/42, 357 rows)
- Modify: `backend/app/catalog/CDS-ATTRIBUTION.md`
- Test: `backend/tests/test_constellations.py`

**Interfaces:**
- Produces: `constellation_of(ra_deg: float, dec_deg: float) -> str`: the IAU three-letter abbreviation (`"Tau"`, `"Ser"`; the table's own spelling, which has one `Ser`) for a J2000 position. Raises `ValueError` for a position outside `0 <= ra < 360`, `-90 <= dec <= 90`.
- Produces: `precess_to_b1875(ra_deg: float, dec_deg: float) -> tuple[float, float]`.

- [ ] **Step 1: Fetch the table once (network, not a test)**

VizieR `asu-tsv` for `VI/42/data`, all columns, saved as the TSV above with VizieR's comment header kept (it names the columns and units). The table has four columns: lower RA and upper RA in hours, lower declination in degrees (all epoch B1875), and the abbreviation, ordered north to south. Check the header for the real column names before parsing; the names in this plan are descriptions.

- [ ] **Step 2: Write the failing tests**

```python
@pytest.mark.parametrize(("ra", "dec", "expected"), [
    (83.6331, 22.0145, "Tau"),    # M 1
    (10.6847, 41.2687, "And"),    # M 31
    (83.8221, -5.3911, "Ori"),    # M 42
    (229.6384, 2.0810, "Ser"),    # M 5
    (187.8292, -63.7433, "Cru"),  # Coalsack
    (37.9546, 89.2641, "UMi"),    # Polaris
    (317.0, -88.95, "Oct"),       # sigma Octantis' neighbourhood
    (359.99, 0.0, "Psc"),         # just under 24 h
    (0.0, 0.0, "Psc"),
])
def test_constellation_of_known_positions(ra: float, dec: float, expected: str) -> None:
    assert constellation_of(ra, dec) == expected


def test_precession_moves_the_pole_star_as_expected() -> None:
    ra, dec = precess_to_b1875(37.9546, 89.2641)
    assert 0 <= ra < 360 and 88.6 < dec < 88.8   # Polaris was about 1.3° from the pole in 1875


def test_constellation_of_refuses_a_position_off_the_sphere() -> None:
    with pytest.raises(ValueError):
        constellation_of(10.0, 91.0)
```

- [ ] **Step 3: Run them and see them fail**

Run: `cd backend && .venv/bin/pytest tests/test_constellations.py -v`
Expected: FAIL, module not found.

- [ ] **Step 4: Implement**

Precession from J2000 to B1875 with the IAU 1976 angles (the signature does not determine this):

```
T     = (2405889.25855 - 2451545.0) / 36525          # Julian centuries from J2000 to B1875.0
zeta  = (2306.2181*T + 0.30188*T**2 + 0.017998*T**3) arcseconds
z     = (2306.2181*T + 1.09468*T**2 + 0.018203*T**3) arcseconds
theta = (2004.3109*T - 0.42665*T**2 - 0.041833*T**3) arcseconds
A = cos(dec) * sin(ra + zeta)
B = cos(theta) * cos(dec) * cos(ra + zeta) - sin(theta) * sin(dec)
C = sin(theta) * cos(dec) * cos(ra + zeta) + cos(theta) * sin(dec)
ra_1875 = atan2(A, B) + z   (normalised to 0..360°),   dec_1875 = asin(C)
```

Lookup: with the B1875 RA in hours, the first table row, in file order, with `dec >= lower_dec and lower_ra <= ra < upper_ra`. The table is read once (`lru_cache`). A row count other than 357 is a `ValueError` naming the file.

- [ ] **Step 5: Run the tests**

Run: `cd backend && .venv/bin/pytest tests/test_constellations.py -v`
Expected: PASS. If a known position lands in a neighbouring constellation, the precession sign or the column order is wrong; fix that, do not change the expectation.

- [ ] **Step 6: Attribution**

Add CDS VI/42 (Roman 1987, "Identification of a constellation from a position") to `CDS-ATTRIBUTION.md` in the file's existing form.

---

### Task 4: `collections.json`, its builder, its loader

**Files:**
- Create: `backend/scripts/build_collections_catalog.py`
- Create: `backend/app/catalog/collections.py`
- Create: `backend/app/catalog/collections.json` (generated)
- Modify: `Makefile` (target `collections-catalog`, `.PHONY`), `CLAUDE.md` (the Commands block)
- Test: `backend/tests/test_build_collections_catalog.py`

**Interfaces:**
- Consumes: `build_names_catalog.load_rows`, `.build`, `.pretty`, `.COMMON_NAME_FIXES`, `.EXTRA_MESSIER`, `.SKIPPED_ROWS`; `build_objects_catalog.parse_tsv`, `.fetch`, `.SUPPLEMENT`; `constellations.constellation_of`; the shipped `objects.json`.
- Produces, in `app/catalog/collections.py`:

```python
CollectionKey = Literal["messier", "caldwell", "sharpless", "barnard"]
COLLECTIONS_FILE: Path

@dataclass(frozen=True)
class CollectionEntry:
    designation: str
    type: str
    ra: float
    dec: float
    name: str | None = None
    constellation: str | None = None
    size_arcmin: float | None = None
    magnitude: float | None = None

@dataclass(frozen=True)
class Collection:
    key: CollectionKey
    title: str
    entries: tuple[CollectionEntry, ...]

@dataclass(frozen=True)
class Collections:
    version: str
    collections: tuple[Collection, ...]

def load_collections(path: Path) -> Collections: ...   # every defect a ValueError naming path.name
def collections() -> Collections: ...                  # the shipped file, read once (lru_cache)
```

- Produces, in the script: `build(openngc_rows, objects, diameters) -> list[dict[str, object]]` where `objects` is the `objects` list of `objects.json` and `diameters` is `{"sharpless": {number_text: diam_arcmin}, "barnard": {...}}` parsed from the two CDS tables; `TYPE_LABELS: dict[str, str]`; `main(argv)` with `--from DIR` (reads `NGC.csv`, `addendum.csv`, `sharpless.tsv`, `barnard.tsv` there) and `--version`.

The file format is the spec's ("Data (PR 1)" → `collections.json`); JSON keys are the dataclass field names, optional ones omitted when unknown.

- [ ] **Step 1: Write the failing loader tests**

```python
def entry(**over: object) -> dict[str, object]:
    return {"designation": "M 1", "type": "Supernova remnant", "ra": 83.6331, "dec": 22.0145} | over

def write(path: Path, collections: list[dict[str, object]]) -> Path:
    path.write_text(json.dumps({"version": "2026-11-30", "collections": collections}), encoding="utf-8")
    return path

def test_load_collections_reads_entries_and_optional_fields(tmp_path: Path) -> None:
    path = write(tmp_path / "collections.json", [
        {"key": "messier", "title": "Messier",
         "entries": [entry(name="Crab Nebula", constellation="Tau", size_arcmin=8.0, magnitude=8.4),
                     entry(designation="M 40", type="Double star")]}])
    cols = load_collections(path)
    assert cols.version == "2026-11-30" and cols.collections[0].key == "messier"
    first, second = cols.collections[0].entries
    assert first == CollectionEntry("M 1", "Supernova remnant", 83.6331, 22.0145,
                                    "Crab Nebula", "Tau", 8.0, 8.4)
    assert second.name is None and second.size_arcmin is None

@pytest.mark.parametrize("bad", [
    [{"key": "ngc", "title": "NGC", "entries": [entry()]}],                       # unknown key
    [{"key": "messier", "title": "Messier", "entries": [entry(), entry()]}],      # duplicate designation
    [{"key": "messier", "title": "Messier", "entries": [entry(ra=360.0)]}],       # off the sphere
    [{"key": "messier", "title": "Messier", "entries": [entry(type="")]}],        # empty type
    [{"key": "messier", "title": "Messier", "entries": [entry(size_arcmin=0)]}],  # non-positive size
    [{"key": "messier", "title": "Messier", "entries": []}],                      # empty collection
])
def test_load_collections_refuses_a_bad_file(tmp_path: Path, bad: list[dict[str, object]]) -> None:
    with pytest.raises(ValueError, match="collections.json"):
        load_collections(write(tmp_path / "collections.json", bad))
```

- [ ] **Step 2: Write the failing builder tests**

Feed `build` literal OpenNGC rows (a `row(...)` helper as in Task 1), a literal `objects` list and literal diameters. One test per rule:

```python
def test_messier_entry_takes_its_fields_from_openngc() -> None:
    # NGC1952: Type SNR, RA 05:34:31.97, Dec +22:00:52.1, Const Tau, MajAx 8.00, V-Mag 8.40,
    # M 001, Common names "Crab Nebula"
    assert messier["M 1"] == {"designation": "M 1", "name": "Crab Nebula", "type": "Supernova remnant",
                              "constellation": "Tau", "ra": 83.6332, "dec": 22.0145,
                              "size_arcmin": 8.0, "magnitude": 8.4}

def test_m102_is_ngc_5866_and_the_duplicate_row_is_never_a_source() -> None:
    # rows: NGC5457 (M 101), M102 (Dup, M 101), NGC5866 (G, Const Dra)
    assert messier["M 102"]["constellation"] == "Dra"

def test_m40_and_m45_come_from_the_addendum() -> None:
    assert messier["M 40"]["type"] == "Double star" and "size_arcmin" not in messier["M 40"]
    assert messier["M 45"]["name"] == "Pleiades"

def test_serpens_halves_are_written_ser() -> None:          # a row with Const "Se1"
def test_magnitude_falls_back_to_b_when_v_is_missing() -> None:
def test_caldwell_entry_follows_the_alias_group_and_skips_duplicates() -> None:
    # NGC2244 (Dup of NGC2239) and NGC2239 (OCl) both carry C 50 → type "Open cluster"
def test_c14_is_an_open_cluster_not_a_star_cloud() -> None:  # OpenNGC types it *Ass
def test_c99_takes_its_size_from_the_supplement() -> None:
    assert caldwell["C 99"]["size_arcmin"] == 360.0
def test_sharpless_entry_takes_position_from_objects_and_size_from_the_table() -> None:
    # objects: {"names": ["Sh2-101", "LBN 168"], "ra": 300.0, "dec": 35.3, "radius_arcmin": 10.0, "type": "sharpless"}
    # diameters["sharpless"] = {"101": 20.0}
    assert sharpless["Sh2-101"]["type"] == "Emission nebula" and sharpless["Sh2-101"]["size_arcmin"] == 20.0
def test_a_real_ten_arcminute_object_keeps_its_size_and_an_unsized_one_has_none() -> None:
    # two rows with radius_arcmin 5.0: diameters {"7": 10.0}, and "8" absent → size 10.0 / no size
def test_barnard_entries_are_dark_nebulae_in_number_then_suffix_order() -> None:
    assert [e["designation"] for e in barnard] == ["B 44", "B 44a", "B 45"]
def test_sharpless_and_barnard_get_a_computed_constellation() -> None:
    # Sh2-281 at 83.8, -5.4 → "Ori"
def test_a_missing_messier_number_fails_the_build() -> None:
    with pytest.raises(ValueError, match="M 7"): ...
```

And over the shipped files:

```python
def test_the_shipped_collections_have_the_agreed_sizes_and_order() -> None:
    cols = collections()
    assert [(c.key, c.title, len(c.entries)) for c in cols.collections] == [
        ("messier", "Messier", 110), ("caldwell", "Caldwell", 109),
        ("sharpless", "Sharpless", 313), ("barnard", "Barnard", 349)]
    assert [e.designation for e in cols.collections[0].entries] == [f"M {i}" for i in range(1, 111)]
    assert [e.designation for e in cols.collections[1].entries] == [f"C {i}" for i in range(1, 110)]

def test_every_shipped_entry_has_a_constellation_and_a_known_type() -> None:
    labels = set(TYPE_LABELS.values()) | {"Dark nebula", "Emission nebula"}
    for c in collections().collections:
        for e in c.entries:
            assert e.constellation and e.type in labels, e.designation

def test_computed_constellations_agree_with_openngc_for_messier_and_caldwell() -> None:
    for c in collections().collections[:2]:
        for e in c.entries:
            assert constellation_of(e.ra, e.dec) == e.constellation, e.designation

def test_every_sharpless_and_barnard_designation_is_in_the_position_catalogue() -> None:
    names = {n for o in objects_catalog().objects for n in o.names}
    for c in collections().collections[2:]:
        assert {e.designation for e in c.entries} <= names

def test_every_collection_entry_can_be_reported_by_a_solve() -> None:
    # The point of the PR: no entry is unreachable. An entry is reachable when the names table
    # knows its designation (a solve reports the NGC/IC object and enrich_names adds it) or the
    # position catalogue carries it.
    positional = {n for o in objects_catalog().objects for n in o.names}
    for c in collections().collections:
        for e in c.entries:
            assert e.designation in positional or aliases_for(e.designation), e.designation
```

- [ ] **Step 3: Run them and see them fail**

Run: `cd backend && .venv/bin/pytest tests/test_build_collections_catalog.py -v`
Expected: FAIL, modules not found.

- [ ] **Step 4: Implement the loader** (`app/catalog/collections.py`)

Validation, each a `ValueError` beginning with `path.name`: version is a string; exactly the known keys, each at most once; non-empty entries; unique designations within a collection; `ra`/`dec` on the sphere; non-empty `type`; `size_arcmin` positive when present; unknown optional fields absent rather than `null`.

- [ ] **Step 5: Implement the builder**

Rules the tests do not fully determine:

- `TYPE_LABELS` (OpenNGC `Type` → card text): `G` Galaxy, `GPair` Galaxy pair, `GTrpl`/`GGroup` Galaxy group, `OCl` Open cluster, `GCl` Globular cluster, `PN` Planetary nebula, `HII`/`EmN` Emission nebula, `RfN` Reflection nebula, `Neb` Nebula, `Cl+N` Cluster with nebula, `SNR` Supernova remnant, `DrkN` Dark nebula, `**` Double star, `*Ass` Star cloud, `Other` Asterism. A source row whose type is not in the table fails the build, naming the entry.
- `TYPE_OVERRIDES = {"C 14": "Open cluster"}`.
- Messier `n`: the row with `int(M) == n` that is not `Dup`/`NonEx` and not in `SKIPPED_ROWS`, or the `EXTRA_MESSIER` row. Caldwell `n`: from the alias groups `build_names_catalog.build` returns, the first member of a group containing `C n` that names a row that is not `Dup`/`NonEx`.
- `name`: the first of the row's common names, with the names build's two fixes (`the ` prefix, `COMMON_NAME_FIXES`).
- `ra`, `dec` in degrees rounded to 4 places; `size_arcmin` is `MajAx`; `magnitude` is `V-Mag`, else `B-Mag`, rounded to 1 place.
- An entry with no `MajAx` whose designation is a `SUPPLEMENT` row with a radius above 1′ takes twice that radius (C 99 only, by the data).
- Sharpless and Barnard: one entry per `objects.json` row of that type, designation its first name, ordered by number then suffix; type `Emission nebula` / `Dark nebula`; constellation from `constellation_of`; size from `diameters` when the table has a positive `Diam`, else omitted; no magnitude, no name.
- A collection whose count differs from the Global Constraints fails the build.

- [ ] **Step 6: Makefile and CLAUDE.md**

`collections-catalog: $(VENV)/.installed ## Rebuild backend/app/catalog/collections.json from OpenNGC, two CDS tables and objects.json (network)` running `cd backend && .venv/bin/python scripts/build_collections_catalog.py`; add it to `.PHONY`. CLAUDE.md Commands gains the line `make collections-catalog   # rebuild backend/app/catalog/collections.json (the Catalogues section's four entry lists) from OpenNGC, CDS and objects.json (network); run it after make names-catalog or make objects-catalog`.

- [ ] **Step 7: Generate**

Run: `make collections-catalog`
Expected: a line reporting `messier 110, caldwell 109, sharpless 313, barnard 349`. `pyproject.toml` already packages `catalog/*.json`.

- [ ] **Step 8: Run the tests**

Run: `cd backend && .venv/bin/pytest tests/test_build_collections_catalog.py tests/test_constellations.py -v`
Expected: PASS. If `test_computed_constellations_agree_with_openngc...` fails for an entry, report the entry and both answers; do not add an exception list on your own.

---

### Task 5: Whole-branch check and hand-off

- [ ] **Step 1:** `make lint test` in the worktree. Expected: clean, all green. Report the real output if not.
- [ ] **Step 2:** `git status --short`. Expected: only the files named in Tasks 1 to 4, the three regenerated JSON files and `docs/` changes. Nothing under `data/`.
- [ ] **Step 3:** Write the hand-off note for the owner: what changed in `names.json` beyond M 102 (Task 1 Step 4), the `objects.json` counts, and the smoke test. The smoke test is on `make dev` (**:5173**), after switching the served checkout to the branch and restarting the unit: the first start logs `catalogue backfill: N images visited`; an image containing M 45, the Double Cluster or NGC 5866 shows the new object or name in the editor's Objects tab; images that gained one read as needing a new export. Say plainly that this start changes the dev database.
- [ ] **Step 4:** Stop. No commit, no PR until the owner has smoke-tested and said go.
