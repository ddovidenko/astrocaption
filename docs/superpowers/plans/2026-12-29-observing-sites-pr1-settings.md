# Observing sites, PR 1 of 2: settings, API and the Config panel — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner can save several named observing sites, each with a position and an optional time zone, and choose a default; the Catalogues page uses the default and behaves as it does today.

**Architecture:** The list lives in `config.json` (`observer_sites`, `observer_default_site`) and travels whole through `GET`/`PUT /api/config`, as `default_style` does. A file that still holds the two old coordinate keys is read as one site, "Home". The Config page's panel becomes a list with one site open at a time; nothing saves outside the page's one Save.

**Tech Stack:** FastAPI, Pydantic, stdlib only on the server; React, TypeScript, Testing Library, Playwright. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-29-observing-sites-design.md` (read it first; it builds on `2026-12-26-catalogue-opportunities-design.md`). Issue #451, milestone Later (post-v1). SPEC § 5.6 and § 8.

## Global Constraints

- No new dependency, backend or frontend.
- Nothing reaches a visitor: no public response, served page or sitemap carries a site, its name, a coordinate or a zone.
- Coordinates, names and zones are never logged and never echoed in an API error (CLAUDE.md).
- At most 20 sites. Name: one line of plain text (`is_one_line`), 1–40 characters after trimming, unique without regard to case. Id: 1–32 of `a-z 0-9 -`, unique. Latitude −90…90, longitude −180…180, strict numbers. Time zone: null, or 1–64 characters of letters, digits and `_ + - /` (shape only; the server never checks that the zone exists).
- The one rule stays: `observer_min_altitude`, `observer_min_minutes`, unchanged.
- Nothing on the Config page is `disabled`; a control that cannot be used is `aria-disabled` and does nothing (#389). The page never saves on its own (#348).
- Panel name in the unsaved-changes bar and in `CONFIG_PANELS`: `Observing sites`.
- Conventional commits; stage by path, never `git add -A`. Branch `feat/451-observing-sites-settings`; the spec and this plan are committed on it.
- Before pushing: `make lint test` and `make e2e` (two specs list the Config page's panels).

## Review Focus

1. A `config.json` from before this change with one coordinate, or one out of range: no site, a warning without values, the app starts (as today).
2. A save from a tab whose list is stale, after another save removed the site it names as default: refused under the write lock, nothing written.
3. A stored time zone the browser does not list (an old spelling, a hand edit): shown in the select and still there after a save that changed something else.
4. Two sites whose names differ only by case or surrounding spaces, and two sites added with the same name: refused or kept apart by distinct ids, never merged.
5. A device location that answers after its site was removed or closed: it fills nothing.

---

### Task 1: Read the list from `config.json`

**Files:**
- Modify: `backend/app/config.py` (the `Settings` fields at 181–184, `_observer_site` at 501, the `Settings(...)` call at 719–720)
- Test: `backend/tests/test_config.py` (beside `test_observer_settings_default_and_read_from_config`)

**Interfaces:**
- Produces:
  ```python
  @dataclass(frozen=True)
  class ObserverSite:
      id: str
      name: str
      latitude: float
      longitude: float
      time_zone: str | None

  MAX_OBSERVER_SITES = 20
  LEGACY_SITE_ID, LEGACY_SITE_NAME = "home", "Home"
  def is_site_id(value: object) -> bool      # 1–32 of a-z 0-9 -
  def is_time_zone_shape(value: object) -> bool   # str, 1–64 of [A-Za-z0-9_+\-/]
  # Settings: observer_sites: tuple[ObserverSite, ...] = ()
  #           observer_default_site: str | None = None
  # Settings.observer_latitude / observer_longitude are removed.
  ```
  `is_site_id`, `is_time_zone_shape`, `MAX_OBSERVER_SITES` and the name rule live in `backend/app/models.py` beside `is_one_line` (config.py already imports from it) and are what Task 2's request model uses.

- [ ] **Step 1: Write the failing tests** in `test_config.py`, one test each:
  - `test_observer_sites_are_read_in_order_with_their_default`: three valid entries and `observer_default_site` naming the second → `settings.observer_sites` is those three `ObserverSite`s in order, default is that id; a `time_zone` of `"Africa/Windhoek"` is kept, a missing or null one is `None`.
  - `test_the_old_single_site_is_read_as_home`: only `observer_latitude: 0, observer_longitude: -122.33` → one site `ObserverSite("home", "Home", 0.0, -122.33, None)`, default `"home"`; the file on disk is unchanged after load.
  - `test_the_list_wins_over_the_old_keys`: both present → the list.
  - `test_a_bad_site_entry_is_dropped_and_the_rest_kept` (parametrized over: not an object, latitude 91, longitude a string, a boolean coordinate, name blank, name of 41 characters, name with a line break, id `"Home!"`, a duplicate id, a name equal to an earlier one but for case): that entry is gone, its valid neighbours remain, and `caplog` has a warning that names the entry's position and holds none of its values.
  - `test_a_time_zone_that_is_not_one_is_read_as_none_and_the_site_kept`: `time_zone` `"a b"`, `7`, 65 characters → the site is there with `time_zone=None`, and a warning names the entry (the spec: a site is never dropped for its zone).
  - `test_more_than_twenty_sites_keeps_the_first_twenty`.
  - `test_a_default_that_names_no_site_falls_to_the_first`, and no sites → default `None`.
  - `test_half_an_old_site_is_no_site` (Review Focus 1): `observer_latitude` alone, and `observer_latitude: 95` with a longitude → `()`, a warning, no crash.
- [ ] **Step 2: Run** `cd backend && .venv/bin/pytest -q tests/test_config.py -k "observer or site or home"`. Expected: the new tests fail (attribute or assertion errors).
- [ ] **Step 3: Implement** `_observer_sites(cfg) -> tuple[tuple[ObserverSite, ...], str | None]` in `config.py`, replacing `_observer_site`. A time zone of the wrong shape is read as none and the site is kept. Warnings say `observer_sites[2]` and the reason, never a value.
- [ ] **Step 4: Run** the same command, then `.venv/bin/mypy app` (other readers of `settings.observer_latitude` now fail to type-check; they are fixed in Task 2). Expected: the tests pass.
- [ ] **Step 5: Commit** `feat: config.json holds a list of observing sites, and the old single site is read as Home (#451)`.

### Task 2: The API takes and returns the list

**Files:**
- Modify: `backend/app/models.py` (`ConfigOut` ~984, `ConfigUpdate` ~1098, `VALIDATION_MESSAGES`), `backend/app/api/config.py` (`config_out` ~83, `_updates_for` ~188, `OBSERVER_NEEDS_BOTH`), `backend/app/main.py` only if the validation handler needs the "Site N" wording below
- Test: `backend/tests/test_config_api.py` (the observer tests from ~1002 on are rewritten for the list)

**Interfaces:**
- Consumes: Task 1's `ObserverSite`, `is_site_id`, `is_time_zone_shape`, `MAX_OBSERVER_SITES`.
- Produces (the JSON the frontend types in Task 3 mirror):
  ```python
  class ObserverSiteModel(BaseModel):   # request and response
      model_config = ConfigDict(extra="forbid")
      id: str; name: str; latitude: StrictFloat; longitude: StrictFloat; time_zone: str | None = None
  # ConfigOut:    observer_sites: list[ObserverSiteModel]; observer_default_site: str | None
  # ConfigUpdate: observer_sites: list[ObserverSiteModel] | None = None
  #               observer_default_site: str | None = None
  # ConfigOut and ConfigUpdate lose observer_latitude and observer_longitude.
  ```
- Behaviour of `PUT`, checked as the settings will stand after it and again under the write lock (the existing second `_updates_for(body, was)`):
  - `observer_sites` present replaces the stored list. Names are stored trimmed.
  - An empty list removes `observer_sites` and `observer_default_site` from the file.
  - With sites after the save, the default after the save (sent, else stored) must name one: else 422 `Choose a default site from the list.`
  - `observer_default_site` alone moves the default among stored sites.
  - Any save that sends `observer_sites` also removes `observer_latitude` and `observer_longitude` from the file (same write).
  - 422 sentences, none echoing a value: `Site 2: another site already has this name.`, `Site 2: another site already has this id.`, `At most 20 sites can be saved.` Field errors from the model read `Site 2 latitude: must be at most 90` (position from the error's `loc`, one-based); a name fails with the existing `not_one_line` or length wording, a zone with a new type `not_time_zone`: `must be a time zone name such as Africa/Windhoek`.

- [ ] **Step 1: Write the failing tests** in `test_config_api.py`:
  - `test_observer_sites_are_reported_saved_replaced_and_cleared`: GET on a fresh install → `[]` and `None`; PUT three sites and a default → 200, the response and `read_config` hold them in order with trimmed names; PUT two → the third is gone; PUT `[]` → both keys absent from the file; the rule fields still save alone.
  - `test_an_old_site_is_reported_as_home_and_the_first_save_rewrites_it`: a file with the two old keys → GET shows Home as the default; PUT the list back with a second site → the file has `observer_sites` and neither old key.
  - `test_the_default_must_name_a_site` (parametrized): sites with no default sent and none stored; a default naming an id not in the list; `observer_default_site` alone naming nothing → 422 with the sentence above, file unchanged. And: sites sent without a default while the stored default still names one of them → 200.
  - `test_site_values_are_checked_without_echoing_them` (parametrized over each bad field of Global Constraints, duplicate name by case, duplicate id, 21 sites, an unknown key in a site): 422, the response text holds none of the submitted values, the file is unchanged. Assert the exact sentence for the duplicate name, the duplicate id and the count, and that a field error starts `Site 2 `.
  - `test_a_zone_the_server_does_not_know_is_accepted`: `"Asia/Calcutta"` and `"Etc/GMT+12"` → 200 and stored as sent.
  - `test_the_sites_are_checked_against_the_settings_as_they_stand_under_the_lock` (Review Focus 2): copy the pattern of `test_half_a_site_is_checked_against_the_settings_as_they_stand_under_the_lock`: save two sites with default `b`; take the stale snapshot; save a list without `b` (default `a`); with the stale snapshot as the dependency, PUT `{"observer_default_site": "b"}` → 422, file unchanged.
  - `test_the_old_coordinate_fields_are_no_longer_accepted`: PUT `{"observer_latitude": 47.1, "observer_longitude": 8.5}` → 422 (unknown field), file unchanged.
  - Extend `test_the_site_reaches_no_visitor`: save a site named `Xyzzy Ridge` at 47.1234, 8.5678 in `Africa/Windhoek`; none of `observer_`, `47.1234`, `8.5678`, `Xyzzy`, `Windhoek` appears in any of the listed public responses.
  - Delete the tests that only made sense for two loose coordinates (`test_one_coordinate_without_the_other_is_refused`, `test_clearing_one_coordinate_of_a_saved_site_is_refused`, `test_changing_one_coordinate_of_a_saved_site_is_allowed`, `test_half_a_site_is_checked_…`, `test_a_refused_coordinate_is_not_echoed`): their cases are covered above.
- [ ] **Step 2: Run** `.venv/bin/pytest -q tests/test_config_api.py -k "site or observer or home or zone"`. Expected: fail.
- [ ] **Step 3: Implement** the model, `config_out`, and the list branch of `_updates_for`. Check `ConfigUpdate` already forbids unknown fields; if it does not, the "no longer accepted" test instead asserts the two keys are ignored and never written, and the test's name says so.
- [ ] **Step 4: Run** `.venv/bin/pytest -q tests/test_config_api.py tests/test_config.py && .venv/bin/ruff check app tests && .venv/bin/ruff format --check app tests && .venv/bin/mypy app`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: the config API takes and returns the list of observing sites (#451)`.

### Task 3: Frontend types, form helpers, and the Catalogues page on the default site

**Files:**
- Modify: `frontend/src/api.ts` (`ConfigOut` ~216, `ConfigUpdate` ~269), `frontend/src/pages/configForm.ts`, `frontend/src/pages/catalogueSky.ts` (`skySettings`), test data that builds a `ConfigOut` (`frontend/src/pages/catalogueTestData.ts` `siteConfig`, `ConfigPage.test.tsx`'s `config`, `configForm.test.ts`)
- Create: `frontend/src/pages/timeZones.ts`, `frontend/src/pages/timeZones.test.ts`
- Test: `frontend/src/pages/configForm.test.ts`, `frontend/src/pages/catalogueSky.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // api.ts
  export interface ObserverSite { id: string; name: string; latitude: number; longitude: number; time_zone: string | null }
  // ConfigOut:    observer_sites: ObserverSite[]; observer_default_site: string | null
  // ConfigUpdate: observer_sites?: ObserverSite[]; observer_default_site?: string | null

  // configForm.ts
  export interface SiteDraft { id: string; name: string; latitude: string; longitude: string; timeZone: string }  // '' = this device's clock
  export const MAX_SITES = 20
  export const MAX_SITE_NAME = 40
  export function draftsOf(config: ConfigOut): SiteDraft[]
  export function newSiteId(name: string, taken: readonly string[]): string
  // ConfigForm: sites: SiteDraft[]; defaultSite: string   (replacing siteLatitude, siteLongitude)
  // CONFIG_PANELS and the panel map: 'Observing sites'

  // timeZones.ts
  export function deviceTimeZone(): string
  export function timeZoneOptions(now: Date, stored?: string): { value: string; label: string }[]
  ```
  `newSiteId`: the name lower-cased, runs of anything but `a-z0-9` turned into one `-`, trimmed of `-`, cut to 32; `site` when nothing is left; `-2`, `-3`… appended (within 32) until it is not in `taken`.
  `timeZoneOptions`: `Intl.supportedValuesOf('timeZone')` in the browser's order, each labelled `Africa/Windhoek (CAT, UTC+2)` from `Intl.DateTimeFormat` at `now` (`timeZoneName: 'short'` and `'shortOffset'`, `GMT` written `UTC`); `stored`, when given and not in the list, is added at the top labelled with its bare name; where `supportedValuesOf` is missing, the list is the device's zone and `stored`.
- `buildUpdate`: the sites as they would be stored are `{id, name: trimmed, latitude: Number, longitude: Number, time_zone: timeZone || null}`. When that list or the default differs from the config's, the body carries **both** `observer_sites` and `observer_default_site` (the default `null` for an empty list). A draft whose latitude or longitude is not a finite number makes the body carry neither (#459's guard: a number box cannot hold such text, and the browser's validation stops a blank one first).
- `skySettings(config)` returns the default site's position and the rule, or null with no sites. (PR 2 gives it a chosen id and the zone.)

- [ ] **Step 1: Write the failing tests.**
  - `configForm.test.ts`: `draftsOf` turns numbers into text and a null zone into `''`; `buildUpdate` sends nothing for an untouched form, including a saved `0` shown as `0` and a name with spaces around it; sends both keys when a name, a coordinate, a zone, the order by removal, or only the default changes; sends `[]` and `null` when the last site is removed; sends neither for `latitude: 'abc'`; `changedPanels({ observer_sites: [] })` is `['Observing sites']` and the panel sits after Catalogues; `newSiteId('Dark site', [])` is `dark-site`, `newSiteId('Namibia', ['namibia'])` is `namibia-2`, `newSiteId('日本', [])` is `site`, a 60-character name gives 32 characters, and two calls for the same name with the first result taken differ (Review Focus 4).
  - `timeZones.test.ts` (with `process.env.TZ` set per test, as `chartHours.test.ts` does): the options include `Africa/Windhoek` with a label ending `(CAT, UTC+2)` on 2026-12-29; a stored `Asia/Calcutta` that the runtime's list lacks is first in the list with that value (Review Focus 3; if the runtime lists it, use a made-up `Mars/Olympus`); with `Intl.supportedValuesOf` stubbed away the list is the device's zone and the stored one.
  - `catalogueSky.test.ts`: `skySettings` reads the default site among three; null for no sites; a default of latitude 0 is a site.
- [ ] **Step 2: Run** `cd frontend && npx vitest run src/pages/configForm.test.ts src/pages/timeZones.test.ts src/pages/catalogueSky.test.ts`. Expected: fail.
- [ ] **Step 3: Implement.** Update every fixture that builds a `ConfigOut` so `npx tsc --noEmit` passes outside `ConfigPage.tsx` and `ObservingSitePanel.tsx`, which Tasks 4 and 5 replace (leave them failing to compile until then, or stub the two form fields there for this commit).
- [ ] **Step 4: Run** the three test files again and `npx vitest run src/pages/CataloguesPage.test.tsx src/pages/SkyDialog.test.tsx`. Expected: pass.
- [ ] **Step 5: Commit** `feat: the config form holds a list of sites, and Catalogues reads the default one (#451)`.

### Task 4: The "Observing sites" panel

**Files:**
- Create: `frontend/src/pages/ObservingSitesPanel.tsx`, `frontend/src/pages/ObservingSitesPanel.test.tsx`
- Delete: `frontend/src/pages/ObservingSitePanel.tsx`, `frontend/src/pages/ObservingSitePanel.test.tsx` (every behaviour its tests pin is carried into the new file's tests)
- Modify: `frontend/src/styles.css` (the rules under "The Observing site panel (#444)", ~171)

**Interfaces:**
- Consumes: `SiteDraft`, `MAX_SITES`, `MAX_SITE_NAME`, `newSiteId`, `OBSERVER_LIMITS`, `timeZoneOptions`, `deviceTimeZone`.
- Produces:
  ```tsx
  export interface SitesPanelHandle { abandon(): void }
  export const LOCATE_GIVE_UP_MS = 20_000
  export default function ObservingSitesPanel(props: {
    sites: SiteDraft[]
    defaultSite: string
    rule: { minAltitude: string; minMinutes: string }
    onSites: (sites: SiteDraft[], defaultSite: string) => void     // an edit of the owner's
    onRule: (field: 'minAltitude' | 'minMinutes', value: string) => void
    onLate: (siteId: string, latitude: string, longitude: string) => void   // a location held through a save (#446)
    busy: boolean
    ref?: Ref<SitesPanelHandle>
  })
  ```
- Copy and behaviour (spec § "Config page"; exact words):
  - Heading `Observing sites`; lead: `Where you observe from. The Catalogues page uses the site you pick there to show what can be photographed. Visitors never see any of it.` With no sites the list is replaced by `No site yet.`
  - One line per site: name, a `Default` mark on the default, coordinates to two decimals joined by `, ` (a draft that is not a number shows as typed), ` · ` and the zone name or `this device's clock`; a button `Edit` (`aria-expanded="false"`, accessible name `Edit Namibia`) or `Close` (`aria-expanded="true"`, `Close Namibia`). Opening one site closes the other. Which site is open is the panel's own state, not the form's.
  - Open site: `Name` (text, required, `maxLength` 40), `Latitude`, `Longitude` (number boxes with today's limits and notes, both required), `Time zone` (a select; first option value `''`, label `This device's clock (America/Chicago)` from `deviceTimeZone()`), then `Use this device's location`, `Make default` (absent on the default site), `Remove site`.
  - `+ Add a site`: appends `{ id: newSiteId('New site', ids), name: 'New site', latitude: '', longitude: '', timeZone: '' }`, opens it and puts the focus in its Name field with the text selected; the first site added is the default. `aria-disabled` with the note `At most 20 sites.` at 20.
  - `Remove site`: removes it; if it was the default, the first remaining site is; the focus goes to the `+ Add a site` button.
  - A site with a problem the browser can see (blank name, blank coordinate, out of range) must be open for the browser to show it: when the form's `invalid` event fires inside the panel for a closed site, open that site. A duplicate name sets a custom validity on the later one's Name field: `Another site has this name.`
  - Device location: exactly today's behaviour and messages (`This browser does not offer a location here.`, `Location access was refused. Enter the coordinates by hand.`, `Could not get a location. Enter the coordinates by hand.`, `Locating…`, the 20 s give-up, insecure page, the message cleared when a coordinate of that site is edited, held through a save and delivered by `onLate`, `abandon()`), for the site that was open when the button was pressed. An answer for a site that has since been removed, or after `abandon()`, fills nothing (Review Focus 5). Closing the site does not cancel the request; the answer still fills that site.
  - Under the list, a small heading `What counts, at every site`, then the two rule fields exactly as they are today.
  - Nothing is `disabled`; while `busy` the buttons are `aria-disabled` and do nothing.

- [ ] **Step 1: Write the failing tests** in `ObservingSitesPanel.test.tsx`, a `mount(sites, defaultSite, busy)` helper that keeps the list in test state so `onSites` round-trips. One test per bullet above, with the exact strings; port each existing test of `ObservingSitePanel.test.tsx` to the open site (rounding to two decimals, `0.00`, the give-up, a late answer after the give-up, the insecure page, no control ever `disabled`, focus kept on the pressed button). Add: a stored zone missing from the browser's list is the selected option and survives an edit of the name (Review Focus 3); an answer after `Remove site` calls neither `onSites` nor `onLate` (Review Focus 5); Add at 20 does nothing.
- [ ] **Step 2: Run** `npx vitest run src/pages/ObservingSitesPanel.test.tsx`. Expected: fail (no such module).
- [ ] **Step 3: Implement** the panel and its styles within the settled patterns (`.field`, `.row2`, `.actions`, `.field-note`); the list line wraps under 640 px (name and mark on the first line, coordinates and zone on the second, the button at the right).
- [ ] **Step 4: Run** the test file, `npx eslint src/pages` and `npx tsc --noEmit -p .` (ConfigPage still fails until Task 5 unless stubbed). Expected: the panel's tests pass.
- [ ] **Step 5: Commit** `feat: the Observing sites panel lists the sites, one open at a time (#451)`.

### Task 5: The Config page, the docs, the browser suite

**Files:**
- Modify: `frontend/src/pages/ConfigPage.tsx` (state ~75, `adopt` ~130, `form` ~196, `SITE_SETTERS` ~376, the panel ~649), `frontend/src/pages/ConfigPage.test.tsx` (the `the Observing site panel (#444)` block and the two #475 tests that use a device location), `frontend/e2e/layout.spec.ts:135`, any e2e spec that fills the old Latitude/Longitude fields (`grep -rn "Latitude\|Observing site" frontend/e2e`), `docs/SPEC.md` (§ 5.6 and § 8), `docs/INSTALL.md`, `README.md` (the Plan paragraph)
- Test: `frontend/src/pages/ConfigPage.test.tsx`, `make e2e`

**Interfaces:**
- Consumes: Task 3's `ConfigForm.sites` / `defaultSite`, `draftsOf`; Task 4's panel.

- [ ] **Step 1: Rewrite the page tests first.** In `ConfigPage.test.tsx`, the block becomes `the Observing sites panel (#451)`:
  - comes after Catalogues, says `No site yet.`, the rule reads 30 and 30, no bar;
  - shows three saved sites with the default marked, 0 included;
  - Add a site, type a name and coordinates, pick a zone: the bar reads `Unsaved changes: Observing sites`; Save sends `{ observer_sites: [...], observer_default_site: 'new-site' }` with the id made from the name the site was added under, and the page shows what the server answered;
  - Make default alone is a change and sends both keys; Remove site then Discard brings the site back; removing the last site sends `[]` and `null`;
  - a site with a blank longitude is not saved (`updateConfig` not called) and is opened;
  - the five device-location cases of the existing block (ordinary moment, held through a save, held through a failed save, Discard abandons, the focus hand-back) for an open site, and the two #475 cases (held through a save whose refresh failed; Discard in the moment before a held one fills);
  - Save and leave with a location held leaves and does not save it.
- [ ] **Step 2: Run** `npx vitest run src/pages/ConfigPage.test.tsx`. Expected: fail.
- [ ] **Step 3: Wire the page.** `sites` and `defaultSite` in state, set by `adopt` from `draftsOf`; `onSites` goes through `edit`; `onLate` sets the one site's coordinates without `edit` (as today). Remove the old panel's import and setters.
- [ ] **Step 4: Docs.** SPEC § 8: the panel's paragraph rewritten from the spec's "Config page" section, the settings list gains `observer_sites` and `observer_default_site` and loses the two coordinates, with the carry-over rule; § 5.6: "the owner's site" becomes "the default site" where PR 1 changes it (the switcher and clocks are PR 2's to add). INSTALL: one line that an existing site carries over as "Home" with this device's clock. README Plan paragraph: "Tell it where you observe from" gains "(one place or several)". Update the e2e panel-name list and any spec that typed into the old fields.
- [ ] **Step 5: Run** `make lint test` then `make e2e`. Expected: both pass. Check the panel by eye on `:5173` at 1280, 390 and 844 × 390 with three sites and one open (restart `astrocaption-dev` first), signed in read-only as in earlier sessions.
- [ ] **Step 6: Commit** `feat: the Config page saves the list of observing sites (#451)`, then open the PR (`Refs #451`; PR 2 closes it) and stop for the owner's smoke test before any merge.
