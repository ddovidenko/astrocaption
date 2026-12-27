# Catalogue opportunities, PR 1: the observing site settings — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner can save an observing site (latitude, longitude) and a rule (minimum altitude, minimum minutes above it) on the Config page; nothing reads them yet.

**Architecture:** Four keys in `data/config.json`, loaded into `Settings`, returned by `GET /api/config` and changed by `PUT /api/config` like every other setting. The Config page gets a panel of its own, saved by the page's one Save. No public response changes.

**Tech Stack:** FastAPI + Pydantic (backend), React + TypeScript (frontend), pytest, vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-26-catalogue-opportunities-design.md` (§ "Settings (PR 1)"). SPEC § 7, § 8; milestone Later. PR 2 (maths, card, chip) and PR 3 (chart) get their own plans.

**Branch:** `feat/444-observing-site`, cut from `docs/444-opportunities-design` so the design and this plan ship in the PR. PR body: `Part of #444` (not `Closes`).

## Global Constraints

- No new dependency, backend or frontend. No schema change, no new table.
- No environment override for any of the four keys.
- Keys and ranges: `observer_latitude` −90…90 (north positive), `observer_longitude` −180…180 (east positive), both unset by default; `observer_min_altitude` whole degrees 0…89, default 30; `observer_min_minutes` whole minutes 1…720, default 30.
- The site is set when latitude and longitude are both set. One without the other is refused in plain language. Clearing both switches it off.
- The position never reaches a visitor: no public route, `/api/health` or served HTML carries it.
- API messages are plain language: no paths, no exception text.
- Config page patterns: `.field` rhythm, `field-note` for help text, the unsaved-changes bar names the panel, the page's one Save and its `reportValidity()` check.
- Stage by path, never `git add -A`. Conventional commits. Never push to `main`.

## Review Focus

1. **Latitude or longitude 0** (the equator, Greenwich) is a value, not "unset": loads, saves, shows as `0` in the field, and the site counts as set. (Tasks 1, 2, 3.)
2. **A hand-edited `config.json` with one coordinate, a string, or one out of range:** the app starts, the site is unset, a warning names the key, the value is not logged. (Task 1.)
3. **One coordinate filled and the other blank on the page:** the browser's own check stops the save and points at the empty field; if a client skips that, the server's 422 is shown in the bar and nothing is saved. (Tasks 2, 4.)
4. **"Use this device's location" where the browser has no geolocation, or the owner refuses:** a plain line beside the button, the fields unchanged, no unsaved changes. (Task 4.)
5. **Clear with no site saved, and blank rule fields:** no update is built, the bar stays quiet. (Task 3.)

---

### Task 1: Load the four settings

**Files:**
- Modify: `backend/app/config.py` (constants near the other defaults; `Settings` after `catalogues_show_completion`; `load_settings`)
- Test: `backend/tests/test_config.py`

**Interfaces:**
- Produces: constants `MIN_OBSERVER_ALTITUDE = 0`, `MAX_OBSERVER_ALTITUDE = 89`, `DEFAULT_OBSERVER_MIN_ALTITUDE = 30`, `MIN_OBSERVER_MINUTES = 1`, `MAX_OBSERVER_MINUTES = 720`, `DEFAULT_OBSERVER_MIN_MINUTES = 30`; `Settings.observer_latitude: float | None`, `Settings.observer_longitude: float | None`, `Settings.observer_min_altitude: int`, `Settings.observer_min_minutes: int`.

- [ ] **Step 1: Write the failing tests** (in the style of `test_catalogue_settings_default_and_read_from_config`)

```python
def test_observer_settings_default_and_read_from_config(tmp_path: Path) -> None:
    s = load_settings(env_for(tmp_path))
    assert (s.observer_latitude, s.observer_longitude) == (None, None)
    assert (s.observer_min_altitude, s.observer_min_minutes) == (30, 30)
    (tmp_path / "config.json").write_text(json.dumps({
        "observer_latitude": -33.87, "observer_longitude": 151, "observer_min_altitude": 70,
        "observer_min_minutes": 60}))
    s = load_settings(env_for(tmp_path))
    assert (s.observer_latitude, s.observer_longitude) == (-33.87, 151.0)
    assert (s.observer_min_altitude, s.observer_min_minutes) == (70, 60)
    assert s.locked_by == {}


def test_a_site_on_the_equator_at_greenwich_is_set(tmp_path: Path) -> None:
    (tmp_path / "config.json").write_text(json.dumps({"observer_latitude": 0, "observer_longitude": 0}))
    s = load_settings(env_for(tmp_path))
    assert (s.observer_latitude, s.observer_longitude) == (0.0, 0.0)


@pytest.mark.parametrize("site", [
    {"observer_latitude": 47.1},                                  # one without the other
    {"observer_longitude": 8.5},
    {"observer_latitude": "SECRET", "observer_longitude": 8.5},   # not a number
    {"observer_latitude": True, "observer_longitude": 8.5},
    {"observer_latitude": 90.5, "observer_longitude": 8.5},       # out of range
    {"observer_latitude": 47.1, "observer_longitude": -180.5},
])
def test_a_site_that_is_not_two_good_numbers_is_unset(tmp_path, caplog, site) -> None:
    (tmp_path / "config.json").write_text(json.dumps(site))
    with caplog.at_level(logging.WARNING):
        s = load_settings(env_for(tmp_path))
    assert (s.observer_latitude, s.observer_longitude) == (None, None)
    assert "observer_l" in caplog.text
    assert "SECRET" not in caplog.text and "47.1" not in caplog.text


@pytest.mark.parametrize("bad", ["30", 30.5, True, -1, 90, 0.0])
def test_a_bad_minimum_altitude_keeps_the_default(tmp_path, caplog, bad) -> None: ...
    # config {"observer_min_altitude": bad} -> 30, and "observer_min_altitude" in caplog.text


@pytest.mark.parametrize("bad", ["30", 30.5, True, 0, 721])
def test_a_bad_minimum_time_keeps_the_default(tmp_path, caplog, bad) -> None: ...
    # config {"observer_min_minutes": bad} -> 30, and "observer_min_minutes" in caplog.text
```

Also assert the bounds are values: `{"observer_min_altitude": 0}` → 0 and `89` → 89; `{"observer_min_minutes": 1}` → 1 and `720` → 720.

- [ ] **Step 2: Run** `cd backend && .venv/bin/pytest tests/test_config.py -k observer -q` — expected: FAIL (`Settings` has no `observer_latitude`).

- [ ] **Step 3: Implement.** Add the constants and the four `Settings` fields with a comment naming #444. In `load_settings`, read the pair with one helper `_observer_site(cfg: Mapping[str, object]) -> tuple[float | None, float | None]` (both absent → `(None, None)` silently; anything else that is not two finite in-range numbers, `bool` excluded → `(None, None)` with one warning that names the keys and never the values) and the two whole numbers as `_watermark_opacity` does: ignored, never clamped, with a warning.

- [ ] **Step 4: Run** the same command — expected: PASS. Then `.venv/bin/pytest tests/test_config.py -q` — PASS.

- [ ] **Step 5: Commit** `backend/app/config.py backend/tests/test_config.py` — `feat: load the observing site settings (#444)`.

---

### Task 2: Report and save them through the config API; nothing public carries them

**Files:**
- Modify: `backend/app/models.py` (`ConfigOut`, `ConfigUpdate`), `backend/app/api/config.py` (`config_out`, `_updates_for`)
- Modify: `backend/tests/test_api.py:87` (the expected config body gains the four keys)
- Test: `backend/tests/test_config_api.py`

**Interfaces:**
- Consumes: Task 1's `Settings` fields and constants.
- Produces: `ConfigOut.observer_latitude: float | None`, `.observer_longitude: float | None`, `.observer_min_altitude: int`, `.observer_min_minutes: int`; the same four names optional on `ConfigUpdate`. For the two coordinates an explicit `null` clears the key (as for `nova_api_key`); for the two whole numbers `null` is refused (add them to `_null_is_not_a_value`'s list). The refusal text, a module constant in `api/config.py`: `OBSERVER_NEEDS_BOTH = "Enter both a latitude and a longitude, or clear both."`

- [ ] **Step 1: Write the failing tests** (with the file's `owner_client` and `read_config`)

```python
def test_observer_settings_are_reported_saved_and_cleared(tmp_path, monkeypatch) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        body = client.get("/api/config").json()
        assert body["observer_latitude"] is None and body["observer_longitude"] is None
        assert (body["observer_min_altitude"], body["observer_min_minutes"]) == (30, 30)
        saved = client.put("/api/config", json={"observer_latitude": 0, "observer_longitude": -122.33,
                                                "observer_min_altitude": 70, "observer_min_minutes": 60})
        assert saved.status_code == 200, saved.text
        assert saved.json()["observer_latitude"] == 0
        assert read_config(tmp_path)["observer_longitude"] == -122.33
        assert read_config(tmp_path)["observer_min_altitude"] == 70
        # the rule alone, with a site set or not
        assert client.put("/api/config", json={"observer_min_minutes": 45}).status_code == 200
        cleared = client.put("/api/config", json={"observer_latitude": None, "observer_longitude": None})
        assert cleared.status_code == 200
        assert cleared.json()["observer_latitude"] is None
        assert "observer_latitude" not in read_config(tmp_path)
        assert "observer_longitude" not in read_config(tmp_path)
        assert read_config(tmp_path)["observer_min_minutes"] == 45


@pytest.mark.parametrize("body", [
    {"observer_latitude": 47.1},                                   # no site saved: one alone
    {"observer_longitude": 8.5},
    {"observer_latitude": 47.1, "observer_longitude": None},
])
def test_one_coordinate_without_the_other_is_refused(tmp_path, monkeypatch, body) -> None:
    # 422, detail == "Enter both a latitude and a longitude, or clear both."; config.json unchanged


def test_clearing_one_coordinate_of_a_saved_site_is_refused(tmp_path, monkeypatch) -> None:
    # save 47.1 / 8.5, then PUT {"observer_latitude": None} -> 422 with the same detail; both still saved


def test_changing_one_coordinate_of_a_saved_site_is_allowed(tmp_path, monkeypatch) -> None:
    # save 47.1 / 8.5, then PUT {"observer_longitude": 9} -> 200; file has 47.1 and 9


@pytest.mark.parametrize("body", [
    {"observer_latitude": 90.1, "observer_longitude": 0}, {"observer_latitude": 0, "observer_longitude": 180.1},
    {"observer_latitude": "47", "observer_longitude": 0}, {"observer_latitude": True, "observer_longitude": 0},
    {"observer_min_altitude": 90}, {"observer_min_altitude": 30.5}, {"observer_min_altitude": None},
    {"observer_min_minutes": 0}, {"observer_min_minutes": 721}, {"observer_min_minutes": None},
])
def test_observer_values_out_of_range_or_of_the_wrong_kind_are_refused(...) -> None:
    # 422; config.json unchanged


def test_the_site_reaches_no_visitor(tmp_path, monkeypatch) -> None:
    # owner saves observer_latitude 47.1234, observer_longitude 8.5678 with the public gallery on,
    # then a signed-out client reads /api/health, /api/gallery, /api/gallery/catalogues,
    # /api/gallery/catalogues/messier, /gallery, /catalogues/messier, /sitemap.xml:
    # none of the bodies contains "observer_", "47.1234" or "8.5678"; /api/config is 401.
```

- [ ] **Step 2: Run** `.venv/bin/pytest tests/test_config_api.py -k "observer or coordinate or visitor" -q` — expected: FAIL (unknown fields → 422 on the first PUT).

- [ ] **Step 3: Implement.** `ConfigOut`: four fields with a `#:` comment (#444, owner only). `ConfigUpdate`: the coordinates as finite floats with the ranges above that accept a JSON integer and refuse a boolean or a string; the two whole numbers as `Annotated[StrictInt, Field(ge=…, le=…)] | None` built from Task 1's constants. `config_out`: pass the four through. `_updates_for`: a coordinate named in `body.model_fields_set` goes into `updates` (its value, or `None` to remove the key); then, only for a save that names either, work out the pair as it would stand after the save (`updates.get(name, settings.<name>)`) and raise 422 `OBSERVER_NEEDS_BOTH` when exactly one is `None`; the two whole numbers go in when not `None`.

- [ ] **Step 4: Run** `.venv/bin/pytest tests/test_config_api.py tests/test_api.py -q` — expected: PASS.

- [ ] **Step 5: Commit** the four files — `feat: observing site in the config API, owner only (#444)`.

---

### Task 3: The form's logic

**Files:**
- Modify: `frontend/src/api.ts` (`ConfigOut`, `ConfigUpdate`), `frontend/src/pages/configForm.ts`
- Modify (fixtures the type check will flag): `frontend/src/pages/ConfigPage.test.tsx`, `ImagesPage.test.tsx`, `configForm.test.ts`, any other `ConfigOut` literal `npx tsc --noEmit` names
- Test: `frontend/src/pages/configForm.test.ts`

**Interfaces:**
- Produces, in `api.ts`: `ConfigOut` gains `observer_latitude: number | null`, `observer_longitude: number | null`, `observer_min_altitude: number`, `observer_min_minutes: number`; `ConfigUpdate` gains `observer_latitude?: number | null`, `observer_longitude?: number | null`, `observer_min_altitude?: number`, `observer_min_minutes?: number`.
- Produces, in `configForm.ts`: `ConfigForm` gains `siteLatitude: string`, `siteLongitude: string`, `siteMinAltitude: string`, `siteMinMinutes: string` (all as typed); `CONFIG_PANELS` becomes `['Site', 'Watermark', 'Catalogues', 'Observing site', 'AI overview', 'Solver', 'Default labels']`; the four update fields map to `'Observing site'` in `FIELD_PANEL`; exported `OBSERVER_LIMITS = { latitude: [-90, 90], longitude: [-180, 180], altitude: [0, 89], minutes: [1, 720] } as const`.

- [ ] **Step 1: Write the failing tests** (beside the existing `buildUpdate` cases; `form`/`config` are the file's fixtures, with the site unset, altitude 30, minutes 30, and the form mirroring them: `''`, `''`, `'30'`, `'30'`)

```ts
it('sends a new site as two numbers', () => {
  expect(buildUpdate({ ...form, siteLatitude: ' 47.37 ', siteLongitude: '8.54' }, config))
    .toEqual({ observer_latitude: 47.37, observer_longitude: 8.54 })
})
it('treats 0 as a coordinate', () => {
  expect(buildUpdate({ ...form, siteLatitude: '0', siteLongitude: '0' }, config))
    .toEqual({ observer_latitude: 0, observer_longitude: 0 })
  const at0 = { ...config, observer_latitude: 0, observer_longitude: 0 }
  expect(buildUpdate({ ...form, siteLatitude: '0', siteLongitude: '0' }, at0)).toEqual({})
})
it('sends only the coordinate that changed', () => {
  const set = { ...config, observer_latitude: 47.37, observer_longitude: 8.54 }
  expect(buildUpdate({ ...form, siteLatitude: '47.37', siteLongitude: '9' }, set)).toEqual({ observer_longitude: 9 })
})
it('clears a saved site when both fields are blank, and says nothing when none is saved', () => {
  const set = { ...config, observer_latitude: 47.37, observer_longitude: 8.54 }
  expect(buildUpdate({ ...form, siteLatitude: '', siteLongitude: ' ' }, set))
    .toEqual({ observer_latitude: null, observer_longitude: null })
  expect(buildUpdate({ ...form, siteLatitude: '', siteLongitude: '' }, config)).toEqual({})
})
it('sends one blank coordinate as null, for the server to refuse', () => {
  const set = { ...config, observer_latitude: 47.37, observer_longitude: 8.54 }
  expect(buildUpdate({ ...form, siteLatitude: '', siteLongitude: '8.54' }, set)).toEqual({ observer_latitude: null })
})
it('reads a blank rule field as unchanged', () => {
  expect(buildUpdate({ ...form, siteMinAltitude: '', siteMinMinutes: ' ' }, config)).toEqual({})
  expect(buildUpdate({ ...form, siteMinAltitude: '70', siteMinMinutes: '60' }, config))
    .toEqual({ observer_min_altitude: 70, observer_min_minutes: 60 })
})
it('names the Observing site panel', () => {
  expect(changedPanels({ observer_latitude: 1, catalogues_show_missing: true })).toEqual(['Catalogues', 'Observing site'])
})
```

- [ ] **Step 2: Run** `cd frontend && npx vitest run src/pages/configForm.test.ts` — expected: FAIL.

- [ ] **Step 3: Implement** the types, the four form fields, the `buildUpdate` branches (a coordinate is compared as a number against the saved one; blank is `null`), the panel name and the limits.

- [ ] **Step 4: Run** the same test — PASS; then `npx tsc --noEmit` and add the four fields to every `ConfigOut` fixture it names until it is clean. (The page itself does not compile against `ConfigForm` until Task 4; if `tsc` names `ConfigPage.tsx`, do Task 4's state wiring first and commit the two tasks together.)

- [ ] **Step 5: Commit** the touched files by path — `feat: observing site in the config form's update (#444)`.

---

### Task 4: The Observing site panel

**Files:**
- Create: `frontend/src/pages/ObservingSitePanel.tsx`, `frontend/src/pages/ObservingSitePanel.test.tsx`
- Modify: `frontend/src/pages/ConfigPage.tsx` (state, adopting a fresh config, the form handed to `buildUpdate`, the panel after the Catalogues `<section>`), `frontend/src/pages/ConfigPage.test.tsx`, `frontend/src/styles.css` only if the existing `.field` rules do not already lay two fields side by side

**Interfaces:**
- Consumes: Task 3's `ConfigForm` fields and `OBSERVER_LIMITS`.
- Produces:

```ts
export interface SiteValues { latitude: string; longitude: string; minAltitude: string; minMinutes: string }
export default function ObservingSitePanel(props: {
  values: SiteValues
  onChange: (field: keyof SiteValues, value: string) => void
  busy: boolean
}): JSX.Element
```

Exact copy (the spec fixes the meaning; these are the words):
- Heading: `Observing site`
- Lead (`field-note` under the heading): `Where you observe from, and how high for how long an object must be to count. The Catalogues page uses this to show what can be photographed. Visitors never see any of it.`
- Fields: `Latitude` (note `Degrees, −90 to 90. South is negative.`), `Longitude` (note `Degrees, −180 to 180. West is negative.`), `Minimum altitude` (note `Degrees above the horizon, 0 to 89.`), `Minimum time above it` (note `Minutes, 1 to 720.`)
- Buttons: `Use this device's location` (reads `Locating…` and is disabled while it waits), `Clear` (disabled when both coordinates are blank)
- Messages, in a `role="status"` line beside the button: no `navigator.geolocation` → `This browser does not offer a location here.`; refused (`error.code === 1`) → `Location access was refused. Enter the coordinates by hand.`; any other failure → `Could not get a location. Enter the coordinates by hand.`

Behaviour:
- All four are `type="number"` inputs with `min`/`max` from `OBSERVER_LIMITS`; the coordinates `step="any"`, the rule fields `step="1"`. Each coordinate is `required` exactly when the other is not blank, so the page's `reportValidity()` stops a half-entered site.
- The location button calls `navigator.geolocation.getCurrentPosition` with `{ timeout: 10000, maximumAge: 600000 }` and on success calls `onChange` for both coordinates with `toFixed(2)` of each, and clears any message. A failure changes no field.
- `Clear` calls `onChange('latitude', '')` and `onChange('longitude', '')`.
- Everything is disabled while `busy`.

- [ ] **Step 1: Write the failing component tests** (`// @vitest-environment jsdom` on line 1; Testing Library; `navigator.geolocation` stubbed with `vi.stubGlobal` or `Object.defineProperty`, restored after each)

```ts
it('fills both coordinates, rounded to two decimals, from the device', ...)
  // getCurrentPosition calls ok({ coords: { latitude: 47.37689, longitude: 8.54169 } })
  // -> onChange called with ('latitude', '47.38') and ('longitude', '8.54')
it('fills a coordinate of 0 as "0.00"', ...)
it('says so and changes nothing when the browser has no geolocation', ...)
  // text 'This browser does not offer a location here.'; onChange not called
it('says so and changes nothing when the owner refuses', ...)   // fail({ code: 1 })
it('says so and changes nothing on any other failure', ...)     // fail({ code: 3 })
it('requires the other coordinate once one is typed', ...)
  // values { latitude: '47', longitude: '' } -> the Longitude input is required, the Latitude is too;
  // values both '' -> neither is required
it('Clear blanks both coordinates and is disabled when both are blank', ...)
it('disables every control while busy', ...)
```

- [ ] **Step 2: Run** `npx vitest run src/pages/ObservingSitePanel.test.tsx` — expected: FAIL (no module).

- [ ] **Step 3: Implement the panel.**

- [ ] **Step 4: Run** the same — PASS.

- [ ] **Step 5: Write the failing page tests** in `ConfigPage.test.tsx`, in the style of the Catalogues save test at its line ~315:

```ts
it('shows the saved site and rule, 0 included', ...)
  // config { observer_latitude: 0, observer_longitude: -122.33, observer_min_altitude: 70, observer_min_minutes: 60 }
  // -> Latitude field has value 0, Longitude -122.33, Minimum altitude 70, Minimum time above it 60
it('saves a typed site and names the panel in the bar', ...)
  // type 47.37 / 8.54 -> bar reads 'Unsaved changes: Observing site' -> Save
  // -> updateConfig called with { observer_latitude: 47.37, observer_longitude: 8.54 }
it('Clear on an unsaved page with no site leaves nothing to save', ...)
it('shows the server\'s refusal and keeps the fields', ...)
  // updateConfig rejects with the page's error type carrying
  // 'Enter both a latitude and a longitude, or clear both.' -> that text is on the page, fields as typed
```

- [ ] **Step 6: Run** `npx vitest run src/pages/ConfigPage.test.tsx` — expected: FAIL.

- [ ] **Step 7: Wire the page.** Four `useState<string>` values; when a config is adopted set them to `String(value)` or `''` for a `null` coordinate (never `value || ''`); pass them in the form given to `buildUpdate`; render `<ObservingSitePanel>` after the Catalogues section with `onChange` going through the page's `edit(...)` so Discard and the leave dialog cover it.

- [ ] **Step 8: Run** `npx vitest run src/pages` — expected: PASS.

- [ ] **Step 9: Commit** the touched files by path — `feat: Observing site panel on the config page (#444)`.

---

### Task 5: SPEC, INSTALL, the whole suite, and the owner's look

**Files:**
- Modify: `docs/SPEC.md` (§ 7 beside `catalogues_show_missing` at line ~988; § 8 `GET`/`PUT /config` field list at line ~1185; § 5 Config page panel list where the Catalogues panel is described), `docs/INSTALL.md` (settings table after line 71)

- [ ] **Step 1: SPEC.** § 7: the four keys, ranges and defaults from Global Constraints, "no environment override", "the site is set when both coordinates are", "a file with one coordinate or a bad value reads as unset, with a warning", "owner only: returned by `GET /api/config` and nowhere else" (#444). § 8: the four names in the config field list, `null` clears a coordinate, the 422 text. Config page: the Observing site panel, its two buttons and their three messages. Say that nothing reads the settings until the Catalogues work that follows.

- [ ] **Step 2: INSTALL.** Four table rows in the file's existing form (key in `data/config.json`, "no environment variable, or the config page (Observing site panel)", default), and one sentence under the table: the position is shown to the signed-in owner only and is not in any page or response a visitor gets.

- [ ] **Step 3: Run** `make lint test` — expected: all green. Fix what it names.

- [ ] **Step 4: Commit** the two docs — `docs: observing site settings in SPEC and INSTALL (#444)`.

- [ ] **Step 5: Hand to the owner for a look on `make dev`** (restart the `astrocaption-dev` unit first; the page is on **:5173**, not :8000), in plain words, each with what pass looks like:
  1. Config shows an "Observing site" panel after Catalogues that does not look cramped at desktop width and on a phone-width window.
  2. Type a latitude only and press Save: the browser points at the empty Longitude field and nothing is saved.
  3. Press "Use this device's location" and allow it: both fields fill with two decimals and the bar says "Unsaved changes: Observing site". Refuse it instead: a plain line appears and the fields do not change.
  4. Save, reload: the values are still there. Clear, Save, reload: both coordinate fields are empty and the rule fields keep their values.
  5. Signed out, the Catalogues page looks exactly as before.

  Wait for the owner's verdict before pushing.

- [ ] **Step 6: After the owner's go:** push, `gh pr create` (title `feat: observing site settings (#444, part 1 of 3)`, body with `Part of #444`), `gh pr checks --watch`. Stop when CI is green; merging needs the owner's explicit go.
