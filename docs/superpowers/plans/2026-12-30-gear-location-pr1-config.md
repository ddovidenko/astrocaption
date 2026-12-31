# Gear and location, PR 1 of 3: Config Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner can enter telescopes, tick which sites may show coordinates, and set three "what visitors see" switches on the Config page; all of it is stored and returned, and nothing else in the app reads it yet.

**Architecture:** Equipment is a second list in `config.json` built exactly like `observer_sites` (#451): a frozen dataclass on `Settings`, a Pydantic model on the API, the list replaced whole by a save, one default while the list is not empty. The three switches and the per-site tick are plain booleans. The frontend adds an `EquipmentPanel` modelled on `ObservingSitesPanel` and a "Photo details" panel for the switches, both riding the existing form, `buildUpdate` and unsaved-changes bar.

**Tech Stack:** FastAPI, Pydantic, pytest; React, TypeScript, vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-30-gear-and-location-design.md` (§ Design → Config). Issue #510. SPEC § 7 and § 8 (config).

## Global Constraints

- No new dependency. No schema change in this PR (schema stays 12).
- All four new booleans default to **false**; `equipment` defaults to empty. An upgraded install behaves exactly as before.
- Config-file only: no environment override for any new key, so none appears in `locked`.
- Owner-only: no new key in `/api/health`, any `/api/gallery…` route or served HTML.
- Equipment limits: at most 20 entries; id is 1–32 of `a-z 0-9 -` (`is_site_id`); name is one line of 1–40 characters (`site_name`); description is one line of at most 300 characters and may be empty (`is_site_description` after `one_line`).
- Logs name keys and list positions, never values (existing rule for sites).
- Nothing on the page is ever `disabled`: a control that cannot be used is `aria-disabled` and does nothing (#389).
- Branch `feat/510-gear-location-config`. No commit until the owner has smoke-tested on :5173; then one conventional commit, PR, and stop after CI is green (the owner merges).
- Not in this PR (they need schema 13, PR 2): photo use counts in `GET /api/config`, the "N photos use this" warning, clearing removed ids from photos.

## Review Focus

1. A `config.json` from before this PR (no new keys) loads with the same `Settings` as before plus the defaults. Test in Task 1.
2. A hand-edited `equipment` that is not a list, or holds a bad or duplicate entry, never stops the app from starting: bad entries are dropped and logged by position. Test in Task 1.
3. A save that sends sites **without** `public_coordinates` (an older tab) must not be refused, and must store `false` for them. Test in Task 2.
4. Removing the default telescope in the panel must leave exactly one default (the first remaining) or none when the list is empty, so Save is never refused for it. Test in Task 4.
5. With both "show" switches off, pressing "Add them to titles and addresses" does nothing, and an already-on value is still sent as it stands (not silently forced off). Test in Task 5.

---

### Task 1: Settings read the new keys

**Files:**
- Modify: `backend/app/models.py` (near `MAX_OBSERVER_SITES`, line ~535)
- Modify: `backend/app/config.py` (`ObserverSite` ~157, `Settings` ~170, `_site_entry` ~543, the loader ~809)
- Test: `backend/tests/test_config.py`

**Interfaces:**
- Produces, in `models.py`: `MAX_EQUIPMENT = 20`; `def equipment_description(value: object) -> str | None` (the value as one line when `is_site_description` accepts it, else `None`).
- Produces, in `config.py`:
  - `@dataclass(frozen=True) class Equipment: id: str; name: str; description: str`
  - `ObserverSite` gains a last field `public_coordinates: bool = False`.
  - `Settings` gains `equipment: tuple[Equipment, ...] = ()`, `equipment_default: str | None = None`, `public_show_equipment: bool = False`, `public_show_sites: bool = False`, `public_title_tags: bool = False`.
  - `def _equipment(cfg: Mapping[str, object]) -> tuple[tuple[Equipment, ...], str | None]`

- [ ] **Step 1: Write the failing tests** in `test_config.py`, using the file's existing helper for loading settings from a written `config.json`:

```python
def test_new_keys_default_off(...):          # file without any of them
    assert s.equipment == () and s.equipment_default is None
    assert (s.public_show_equipment, s.public_show_sites, s.public_title_tags) == (False, False, False)
    assert all(site.public_coordinates is False for site in s.observer_sites)

def test_equipment_is_read(...):
    # equipment: [{"id":"s30","name":" Seestar S30 ","description":"ZWO  smart\nscope"},
    #             {"id":"s50","name":"Seestar S50 Pro"}], equipment_default: "s50"
    assert s.equipment == (Equipment("s30", "Seestar S30", "ZWO smart scope"),
                           Equipment("s50", "Seestar S50 Pro", ""))
    assert s.equipment_default == "s50"

def test_equipment_default_falls_back_to_first(...):   # default names no entry, or is absent
    assert s.equipment_default == "s30"

@pytest.mark.parametrize("bad", ["x", {"id": "S 30", "name": "a"}, {"id": "a", "name": ""},
                                 {"id": "a", "name": "ok", "description": 5},
                                 {"id": "a", "name": "ok", "description": "x" * 301}])
def test_bad_equipment_entry_is_dropped_and_logged_by_position(bad, caplog, ...):
    # equipment: [good, bad]
    assert [e.id for e in s.equipment] == ["s30"]
    assert "equipment[1]" in caplog.text and "Seestar" not in caplog.text

def test_equipment_duplicates_and_cap(...):
    # same id twice, same name in another case twice, 21 good entries
    # → first of each kept; exactly MAX_EQUIPMENT kept
def test_equipment_not_a_list(...):          # "equipment": "s30" → () and a warning

def test_site_public_coordinates(...):
    # one site with true, one with "yes", one without the key
    assert [x.public_coordinates for x in s.observer_sites] == [True, False, False]
    # the "yes" site is kept, with a warning that names observer_sites[1] only

@pytest.mark.parametrize("key", ["public_show_equipment", "public_show_sites", "public_title_tags"])
def test_switch_reads_true_and_ignores_non_bool(key, ...):   # true → True; "true" → False + warning
```

- [ ] **Step 2: Run** `backend/.venv/bin/pytest backend/tests/test_config.py -k "equipment or public_coordinates or new_keys or switch_reads" -q`. Expected: FAIL (no attribute `equipment`).

- [ ] **Step 3: Implement.** `_equipment` mirrors `_observer_sites` minus the legacy and unread parts: not a list → warning, `()`; each entry checked by a small `_equipment_entry(raw) -> Equipment | str`; duplicates by id and by case-folded name dropped; stop at `MAX_EQUIPMENT`; warnings say `equipment[i]` and the reason. A missing `description` is `""`. The three switches are read with whichever existing helper reads `catalogues_show_missing`. In `_site_entry`, a `public_coordinates` that is present and not a bool logs `ignoring the public_coordinates of {where}` and reads as `False`; the site is never dropped for it. Reword the comments on `Settings.observer_sites` and `models.py:534` only where they would now be false about what is *stored*; "no public route carries any of it" stays true until PR 3.

- [ ] **Step 4: Run** the same command, then `backend/.venv/bin/pytest backend/tests/test_config.py -q`. Expected: PASS.

### Task 2: The config API returns and saves them

**Files:**
- Modify: `backend/app/models.py` (`ObserverSiteModel` ~975, `ConfigOut` ~1014, `ConfigUpdate` ~1138 and its list of plain fields ~1241)
- Modify: `backend/app/api/config.py` (`config_out` ~70, `_updates_for` ~218, the no-op guard in `put_config` ~392)
- Test: `backend/tests/test_config_api.py`

**Interfaces:**
- Consumes: Task 1's `Settings` fields, `Equipment`, `MAX_EQUIPMENT`, `equipment_description`.
- Produces (JSON, used by Task 3):
  - `EquipmentModel`: `{id: str, name: str, description: str = ""}`, `extra="forbid"`, validators as `ObserverSiteModel`'s for id and name, description normalised with `one_line` and refused over 300.
  - `ObserverSiteModel.public_coordinates: StrictBool = False`.
  - `ConfigOut`: `equipment: list[EquipmentModel]`, `equipment_default: str | None`, `public_show_equipment: bool`, `public_show_sites: bool`, `public_title_tags: bool`.
  - `ConfigUpdate`: `equipment: list[EquipmentModel] | None = None`, `equipment_default: str | None = None`, the three as `StrictBool | None = None`.
- Error texts (module constants beside `OBSERVER_TOO_MANY`): `EQUIPMENT_TOO_MANY = "At most 20 telescopes can be saved."`, `EQUIPMENT_NEEDS_DEFAULT = "The default telescope must be one of the telescopes."`, and per entry `"Telescope {n}: another telescope already has this id."` / `"…this name."` (n counts from 1, as `_refuse_site` does).

- [ ] **Step 1: Write the failing tests** (the file's existing client and config fixtures):

```python
def test_get_config_carries_the_new_fields_with_defaults(...):
    assert body["equipment"] == [] and body["equipment_default"] is None
    assert body["public_show_equipment"] is body["public_show_sites"] is body["public_title_tags"] is False

def test_put_equipment_round_trips(...):
    # PUT {"equipment":[{"id":"s30","name":"Seestar S30","description":"a\n b"}], "equipment_default":"s30"}
    # → 200; GET returns description "a b"; config.json holds both keys

def test_put_equipment_without_default_picks_none_only_when_empty(...):
    # PUT {"equipment":[one]} with no default stored → 422 EQUIPMENT_NEEDS_DEFAULT
    # PUT {"equipment":[], "equipment_default": None} → 200, both keys gone from the file
    # PUT {"equipment_default":"nope"} → 422

def test_put_equipment_refusals(...):
    # 21 entries → 422 EQUIPMENT_TOO_MANY; duplicate id → "Telescope 2: another telescope already has this id."
    # duplicate name differing in case → "...this name."; description of 301 → 422; extra key → 422

def test_put_default_that_already_is_one_does_not_rewrite_the_file(...):
    # mtime of config.json unchanged after PUT {"equipment_default": current}

def test_put_switches(...):                    # each true → stored, returned; "true" (string) → 422

def test_sites_saved_without_public_coordinates_store_false(...):   # Review Focus 3
def test_site_public_coordinates_round_trips(...):

def test_health_carries_none_of_it(...):
    # GET /api/health as a visitor: none of the five new key names, nor "public_coordinates"
```

- [ ] **Step 2: Run** `backend/.venv/bin/pytest backend/tests/test_config_api.py -k "equipment or switches or public_coordinates or new_fields or health_carries" -q`. Expected: FAIL.

- [ ] **Step 3: Implement.** In `_updates_for`, the equipment block is the sites block without the unread check: `updates["equipment"] = [e.model_dump() for e in sent] or None`, and the default resolved against the list as it will stand (`"equipment_default" in body.model_fields_set`). The three switches join the loop of plain optional fields. `config_out` passes `public_coordinates` through for each site. In `put_config`, widen the no-op guard: drop from `updates` any of `observer_default_site` / `equipment_default` that equals the current value when it is the only kind of key left, so a save naming only unchanged defaults returns without writing.

- [ ] **Step 4: Run** `backend/.venv/bin/pytest backend/tests/test_config_api.py backend/tests/test_config.py -q`. Expected: PASS.

### Task 3: Form state and the update it builds

**Files:**
- Modify: `frontend/src/api.ts` (`ObserverSite` ~183, `ConfigOut` ~228, `ConfigUpdate` ~285)
- Modify: `frontend/src/pages/configForm.ts`
- Modify: `frontend/src/pages/healthTestData.ts` or whichever test-data file builds a `ConfigOut` (add the new fields with defaults)
- Test: `frontend/src/pages/configForm.test.ts`

**Interfaces:**
- Consumes: Task 2's JSON.
- Produces:
  - `api.ts`: `export interface Equipment { id: string; name: string; description: string }`; `ObserverSite.public_coordinates: boolean`; the five fields on `ConfigOut`; the same five optional on `ConfigUpdate`.
  - `configForm.ts`:
    - `SiteDraft` gains `publicCoordinates: boolean`.
    - `export interface EquipmentDraft { key: string; id: string; name: string; description: string }`
    - `export const MAX_EQUIPMENT = 20`, `export const MAX_EQUIPMENT_DESCRIPTION = 300`
    - `export function equipmentDraftsOf(config: ConfigOut, onPage?: readonly EquipmentDraft[]): EquipmentDraft[]` (same key-keeping rule as `draftsOf`)
    - `newSiteId(name, taken, fallback = 'site')`; equipment calls it with `'telescope'`.
    - `export function equipmentToStore(drafts: readonly EquipmentDraft[]): Equipment[] | null` (`null` while a name is blank or repeats another, case-folded).
    - `ConfigForm` gains `equipment: EquipmentDraft[]`, `equipmentDefault: string` (`''` with none), `publicShowEquipment`, `publicShowSites`, `publicTitleTags: boolean`.
    - `CONFIG_PANELS` becomes `['Site', 'Watermark', 'Catalogues', 'Observing sites', 'Equipment', 'Photo details', 'AI overview', 'Solver', 'Default labels']`; `FIELD_PANEL`: `equipment`, `equipment_default` → `'Equipment'`; the three switches → `'Photo details'`.

- [ ] **Step 1: Write the failing tests:**

```ts
it('sends nothing new for an untouched form', …)            // buildUpdate(formOf(config), config) has none of the five keys
it('sends the equipment list and its default when a telescope is added', …)
  // → { equipment: [{ id: 'seestar-s30', name: 'Seestar S30', description: '' }], equipment_default: 'seestar-s30' }
it('sends the description as one line', …)                   // 'a\n  b' → 'a b'
it('sends only equipment_default when only the default moved', …)
it('sends observer_sites when only a site tick changed, with public_coordinates on every site', …)
it('sends each switch only when it differs', …)
it('names the panels: Equipment, Photo details, Observing sites', …)   // changedPanels of the three updates above
it('counts a telescope with a blank or repeated name as unsaved Equipment work and sends no list', …)
it('gives a telescope with no letters the id "telescope", then "telescope-2"', …)
it('keeps a draft\'s key across equipmentDraftsOf when its id is still there', …)
```

- [ ] **Step 2: Run** `npm --prefix frontend exec vitest run src/pages/configForm.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement.** `buildUpdate` compares `equipmentToStore(form.equipment)` with `config.equipment` (order, id, name, description) the way it compares sites; `unsavedPanels` adds `'Equipment'` while `equipmentToStore` is `null`. `draftsOf` fills `publicCoordinates`; the function that turns site drafts into stored sites carries it out again.

- [ ] **Step 4: Run** the same command and `npm --prefix frontend exec tsc -- --noEmit -p frontend`. Expected: PASS, and tsc reports only the `ConfigPage.tsx` errors Task 5 fixes (the form object there lacks the new fields).

### Task 4: The Equipment panel

**Files:**
- Create: `frontend/src/pages/EquipmentPanel.tsx`
- Create: `frontend/src/pages/EquipmentPanel.test.tsx` (line 1: `// @vitest-environment jsdom`)
- Modify: `frontend/src/styles.css` only if a `site-*` class cannot be reused as it is

**Interfaces:**
- Consumes: `EquipmentDraft`, `MAX_EQUIPMENT`, `MAX_EQUIPMENT_DESCRIPTION`, `MAX_SITE_NAME`, `newSiteId`, `newSiteKey`, `foldedName`, `descriptionLength` from `configForm`.
- Produces: `export default function EquipmentPanel(props: { equipment: EquipmentDraft[]; defaultId: string; savedIds: readonly string[]; onChange: (equipment: EquipmentDraft[], defaultId: string) => void; busy: boolean })`

Behaviour (the sites panel's, minus location and clock):
- `<section className="panel">`, heading **Equipment**, lead: "The telescopes you photograph with. Each photo can say which one it was taken with. Visitors see none of it unless you switch it on under Photo details."
- One line per telescope: name, a "Default" mark, the description's first line; **Edit** opens its fields under the line, one open at a time, **Done** shuts them. A telescope whose name is blank or repeats another cannot be closed ("Another telescope has this name.").
- Fields: **Model** (`required`, `maxLength` 40, hint "The overall model, such as Seestar S50 Pro."), **Description** (`<textarea>`, counter against 300 by `descriptionLength`, hint "Accessories, camera, filters or settings. Optional."), **Make default** (absent on the default), **Remove telescope**.
- **+ Add a telescope** opens a new, empty one; `aria-disabled` with "At most 20 telescopes." at the cap.
- An unsaved telescope's id follows its name (`newSiteId(name, taken, 'telescope')`, `taken` = other drafts' ids + `savedIds`); a saved one's id never changes.
- The first telescope added becomes the default. Removing the default makes the first remaining one the default; removing the last gives `''`.

- [ ] **Step 1: Write the failing tests** (render with Testing Library, assert on `onChange` calls and the DOM):

```tsx
it('adds a telescope, opens its fields and makes the first one the default', …)
it('follows the name with the id until saved, and keeps a saved id on rename', …)
it('will not close a telescope with a blank name, or one that repeats another in any case', …)
it('removing the default passes the default to the first one left; removing the last leaves none', …)   // Review Focus 4
it('Make default moves the mark', …)
it('counts the description as one line and marks it over 300', …)
it('at 20 telescopes Add is aria-disabled and does nothing', …)
it('disables nothing while busy: buttons are aria-disabled', …)
```

- [ ] **Step 2: Run** `npm --prefix frontend exec vitest run src/pages/EquipmentPanel.test.tsx`. Expected: FAIL (module not found).

- [ ] **Step 3: Implement** `EquipmentPanel.tsx`. Read `ObservingSitesPanel.tsx` first and reuse its class names, its open/close handling and its `aria-disabled` helper; do not copy the geolocation, time zone, `unread` or rule code.

- [ ] **Step 4: Run** the same command. Expected: PASS.

### Task 5: The site tick, the switches, and the page wiring

**Files:**
- Modify: `frontend/src/pages/ObservingSitesPanel.tsx` (`LEAD_NOTE` ~12, the site line ~313, the site fields ~337)
- Modify: `frontend/src/pages/ConfigPage.tsx` (state ~147, form object, after the sites panel ~648)
- Test: `frontend/src/pages/ObservingSitesPanel.test.tsx`, `frontend/src/pages/ConfigPage.test.tsx`

**Interfaces:**
- Consumes: Tasks 3 and 4.

Sites panel:
- `LEAD_NOTE` ends "…what can be photographed. Visitors see none of it unless you switch it on under Photo details."
- In each site's fields, after the time zone: a checkbox **Visitors may see the coordinates**, hint "Only on photos taken here, and only while site names are shown. Leave it off for a home address."
- On the line of a ticked site, after the clock: the words "coordinates public".

Config page, a new `<section className="panel">` after `EquipmentPanel` (which goes directly after `ObservingSitesPanel`):
- Heading **Photo details**, lead: "What visitors see about how a published photo was taken. All off, a photo's page shows only its title."
- Checkbox **Show the telescope on published photos**.
- Checkbox **Show the observing site's name on published photos**, hint "Names only. Coordinates are shown only for the sites ticked under Observing sites."
- Checkbox **Add them to titles and addresses**, hint "For example: Gamma Cygni Nebula (Seestar S30 @ Cherry Springs Park, PA)." While both of the first two are off it is `aria-disabled`, a press changes nothing, and the hint reads "Switch on the telescope or the site name first." Its stored value is left alone (not cleared) while disabled.
- Under the three, while the photo-tagging PR has not shipped: one line, "Photos get their telescope and site in an upcoming version; until then these change nothing." (Removed in PR 2.)
- `load`/Discard reset the new state from the fresh config with `equipmentDraftsOf(fresh, onPage)`.

- [ ] **Step 1: Write the failing tests:**

```tsx
// ObservingSitesPanel.test.tsx
it('ticking "Visitors may see the coordinates" reports the site with publicCoordinates true', …)
it('marks a ticked site\'s line "coordinates public"', …)

// ConfigPage.test.tsx (the file's mocked api)
it('shows Equipment after Observing sites and Photo details after it', …)
it('saves a new telescope and the two show switches in one update', …)
  // expect(putConfig).toHaveBeenCalledWith(expect.objectContaining({
  //   equipment: [{ id: 'seestar-s30', name: 'Seestar S30', description: '' }],
  //   equipment_default: 'seestar-s30', public_show_equipment: true, public_show_sites: true }))
it('names Equipment and Photo details in the unsaved-changes bar', …)
it('"Add them to titles" is aria-disabled and inert while both show switches are off', …)     // Review Focus 5
it('a stored public_title_tags=true with both shows off is not sent as a change', …)           // Review Focus 5
it('Discard puts the equipment list and the switches back', …)
```

- [ ] **Step 2: Run** `npm --prefix frontend exec vitest run src/pages/ObservingSitesPanel.test.tsx src/pages/ConfigPage.test.tsx`. Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run** `npm --prefix frontend exec vitest run src/pages` and `make lint`. Expected: PASS, no tsc errors.

### Task 6: Docs, full checks, review, hand-over

**Files:**
- Modify: `docs/SPEC.md` § 7 (config.json keys) and § 8 (`GET`/`PUT /api/config`): the five keys, `public_coordinates` on a site, their limits and defaults, and one sentence that nothing reads them until the photo-tagging and public parts of #510.
- Modify: `docs/INSTALL.md`: the Equipment and Photo details panels exist; all switches are off after the upgrade.
- Include in the commit: `docs/superpowers/specs/2026-12-30-gear-and-location-design.md`, this plan.

- [ ] **Step 1:** Update SPEC and INSTALL as above.
- [ ] **Step 2:** Run `make lint test`. Expected: all pass. Run `make e2e`. Expected: all pass (the Config page gained panels; `layout.spec.ts` checks its two columns).
- [ ] **Step 3:** Review ritual from CLAUDE.md on the working-tree diff: `/code-review high`, a silent-failure pass, `/simplify`; fix; re-run `make lint test`.
- [ ] **Step 4:** Restart the `astrocaption-dev` unit and hand the owner a smoke list for `http://localhost:5173/config`, each step saying what it is for and what pass and fail look like: add two telescopes and save; reload and see them; rename and re-default; remove the default; tick a site's coordinates; the third switch disabled until one of the first two is on; the unsaved-changes bar names the right panels; Discard; a phone-width and a sideways-phone look at both new panels. Wait for the verdict.
- [ ] **Step 5:** After the owner's go: `git checkout -b feat/510-gear-location-config`, stage the changed files by path, commit `feat: telescopes, per-site coordinates tick and visitor switches in Config (#510, part 1 of 3)`, push, `gh pr create` (body: "Part 1 of 3 for #510", what it does not do yet, test evidence), `gh pr checks --watch`. Stop when green; do not merge.
