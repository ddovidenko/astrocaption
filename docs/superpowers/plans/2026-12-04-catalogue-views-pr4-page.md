# Catalogue views, PR 4: the page — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (the owner chose
> native execution for this feature) to implement this plan task-by-task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** The Catalogues section a person can open: a picker of four catalogues with their
completion, a grid of every entry, the two visitor switches on the Config page, and the
`entry` filter chip the cards link to.

**Architecture:** One new page (`CataloguesPage`) serves owner and visitor, as `GalleryPage`
does: signed in it calls `/api/catalogues`, signed out `/api/gallery/catalogues`. All state is
the URL (`/catalogues/:key?show=`). Formatting of position, size and brightness is a pure
frontend module. The server fills head tags for the two public routes and lists them in the
sitemap. No backend behaviour changes besides head tags and the sitemap.

**Tech Stack:** React, TypeScript, react-router, Vitest + Testing Library, Playwright; FastAPI
(`seo.py`, `spa.py`). No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-30-catalogue-views-design.md`, sections "The page
(PR 4)", "The `entry` list filter" (frontend half), "Errors", "Tests", "Documents". Implements
SPEC.md § 5.6 (new), milestone "Later (post-v1)", issue #302.

## Global Constraints

- No new dependency. `render.py`, `metrics.ts`, the placer and every vectors file are untouched.
- A visitor never learns anything about an unpublished image: the page calls only
  `/api/gallery/...` when signed out, and links only to `/gallery?...`.
- No server path or exception text on the page; a failed load shows `describeError(err)` with a
  retry.
- Component tests: `*.test.tsx` beside the component, `// @vitest-environment jsdom` on line 1,
  assertions on the DOM, `vi.mock('../api', ...)` as `GalleryPage.test.tsx` does.
- Code identifiers and CSS classes use the repo's `catalog`/`catalogue` spellings as they stand
  (`catalogues` in routes, API names and visible text).
- Never touch `data/`. Never call nova. e2e uses the Orion fixture and leaves the shared data
  dir as found (unpublish, restore labels, restore config in `finally`).
- Stage by path; no commit before the owner's smoke test on **:5173**; no merge without the
  owner's go.
- Design values, verbatim: grid `minmax(200px, 1fr)`, two columns on a phone (≤ 640 px); boxes
  3:2; badge when `photos > 1`; sizes in arcminutes, degrees from 90′; RA to the minute, Dec to
  the arcminute; chips All / Photographed / Missing in `?show=`; visitor navigation "Gallery
  Catalogues Log in" while the gallery is on.

## Calls made while planning (for the owner's review)

1. **`/catalogues` and `/catalogues/messier` are one page for crawlers.** The design lists both
   in the sitemap. Both show Messier, so the head of `/catalogues` names
   `/catalogues/messier` as its canonical URL and the sitemap lists the four
   `/catalogues/{key}` URLs only. Departure from the design; recorded there.
2. **Percentage rounds down**, so "100 %" appears only when a catalogue is complete; 1 of 349
   reads "0 %" beside "1 of 349".
3. **Switching catalogue keeps the All / Photographed / Missing choice.**
4. **The filter chip** reads "M 42 ×" in a group labelled "Catalogue" and is removed by
   pressing it or by Clear. A URL whose `entry` names none of the four catalogues reads as no
   filter; a real catalogue with an unknown designation shows the server's "Unknown catalogue
   entry."
5. **Empty results:** Photographed with none: "Nothing photographed yet." Missing with none:
   "Every entry is photographed."
6. **Link-preview picture** for a catalogue page is its newest visible photo; none when the
   catalogue has no published photo.
7. **Config notes** (wording): "Visitors see how much of each catalogue is photographed,
   counting published images only. Off hides the total and the percentage, not the count." and
   "Off: visitors see only the entries that have a published photo."
8. **The page title** is "Messier catalogue · {site title}", in the shell and while the page
   is open.

## Review Focus

- A hand-edited URL: `/catalogues/nope`, `?show=zzz`, `?entry=nope:x`, `?entry=messier:` — each
  lands on a working page, none on an error. (Tasks 2, 5.)
- Visitor with the gallery switched off opening `/catalogues`: no API call, the gallery's own
  "Nothing to see here yet."; the owner's page still works. (Task 5.)
- An entry with no size, no magnitude, no common name or no constellation: the card omits the
  part and leaves no dangling separator. (Task 3.)
- Changing catalogue while the previous catalogue's request is in flight: the late answer must
  not paint the wrong grid. (Task 5.)
- The debounced search box firing after the entry chip was removed (or the reverse): the chip
  must not come back. (Task 2; `useListQuery.change` already merges onto the live URL.)

---

### Task 1: API client

**Files:**
- Modify: `frontend/src/api.ts`
- Test: `frontend/src/api.test.ts`

**Interfaces — Produces:**

```ts
export const CATALOGUE_KEYS = ['messier', 'caldwell', 'sharpless', 'barnard'] as const
export type CatalogueKey = (typeof CATALOGUE_KEYS)[number]
export interface CatalogueImage { id: string; title: string; thumb_url: string }
export interface CatalogueSummary { key: CatalogueKey; title: string; photographed: number; total: number | null }
export interface CatalogueEntry {
  designation: string; name: string | null; type: string | null; constellation: string | null
  ra: number; dec: number; size_arcmin: number | null; magnitude: number | null
  photos: number; image: CatalogueImage | null
}
/** `show_missing`/`show_completion` are present on the public route only. */
export interface CatalogueDetail extends CatalogueSummary {
  entries: CatalogueEntry[]; show_missing?: boolean; show_completion?: boolean
}
// PageQuery gains:  entry?: string   // "messier:M 42" (SPEC § 8)
// ConfigOut gains:  catalogues_show_missing: boolean; catalogues_show_completion: boolean
// ConfigUpdate gains both, optional
api.catalogues(owner: boolean): Promise<CatalogueSummary[]>
api.catalogue(key: string, owner: boolean): Promise<CatalogueDetail>
```

Before writing the types, compare field by field with `CatalogueEntryOut` and friends in
`backend/app/models.py`; the backend is the authority on names and nullability.

- [ ] **Step 1: failing tests** in `api.test.ts`, in the file's existing fetch-stub style:
  `api.catalogues(true)` requests `/api/catalogues`; `api.catalogues(false)` requests
  `/api/gallery/catalogues`; `api.catalogue('messier', false)` requests
  `/api/gallery/catalogues/messier`; `api.listImages({ entry: 'messier:M 42' })` requests
  `/api/images?entry=messier%3AM+42`; a 401 on the public catalogue call does not run the
  unauthorized handler (it is sent `{ sessionAware: false }`, as `api.gallery` is).
- [ ] **Step 2:** `npm --prefix frontend test -- api.test` → FAIL (no such method).
- [ ] **Step 3:** add the types and methods; `paged` writes `entry` after `until`, before
  `before`. Public calls pass `{ sessionAware: false }`.
- [ ] **Step 4:** same command → PASS; `npm --prefix frontend run typecheck` (or the Makefile's
  tsc step) will fail in files that build a `ConfigOut` literal: add the two fields there
  (`ConfigPage.test.tsx`, `configForm.test.ts`) with `false` / `true`.

### Task 2: the `entry` filter on both list pages

**Files:**
- Modify: `frontend/src/pages/listQuery.ts`, `frontend/src/pages/ListFilters.tsx`
- Test: `frontend/src/pages/listQuery.test.ts`, `frontend/src/pages/ListFilters.test.tsx`,
  `frontend/src/pages/GalleryPage.test.tsx`

**Interfaces:**
- Consumes: `CATALOGUE_KEYS`, `PageQuery.entry` (Task 1).
- Produces: `ListQuery.entry: string | null`; `EMPTY_QUERY.entry === null`;
  `entryOf(value: string | null): string | null` (exported); URL key `entry`, written last in
  `entries()` (after `until`).

- [ ] **Step 1: failing tests.**
  `listQuery.test.ts`:
  - `readListQuery(new URLSearchParams('entry=messier:M 42')).entry === 'messier:M 42'`
  - `entryOf('nope:M 42')`, `entryOf('messier:')`, `entryOf('messier')`, `entryOf(null)` are
    all `null`
  - round trip: `writeListQuery(new URLSearchParams(), { ...EMPTY_QUERY, entry: 'sharpless:Sh2-155' })`
    read back gives the same query; `toPageQuery` carries `entry`; `isFiltered` is true for an
    entry alone; `pageHref` keeps it before `before`.
  `ListFilters.test.tsx`:
  - with `query.entry = 'messier:M 42'` a pressed button named "M 42 ×" is shown inside a group
    labelled "Catalogue"; pressing it calls `onChange({ entry: null })`
  - without an entry there is no "Catalogue" group
  - Clear calls `onChange(EMPTY_QUERY)` (entry null) and the phone Filters button counts the
    entry ("Filters, 1 active").
  `GalleryPage.test.tsx`: rendered at `/gallery?entry=messier:M 42`, `api.gallery` is called
  with `{ entry: 'messier:M 42', before: null }`.
- [ ] **Step 2:** `npm --prefix frontend test -- listQuery ListFilters GalleryPage` → FAIL.
- [ ] **Step 3:** implement. `entryOf` accepts `<key>:<designation>` where `<key>` is one of
  `CATALOGUE_KEYS` and the designation is non-empty after trimming. The chip is the existing
  `Chip` (`pressed`, `title="Remove this filter"`, children `` `${designation} ×` ``) in a
  `Group label="Catalogue"` placed first in `.filter-groups`; add `query.entry` to `hidden`.
- [ ] **Step 4:** same command → PASS. `ImagesPage` needs no change (`toPageQuery` carries the
  entry); confirm with its existing tests.

### Task 3: card text formatting

**Files:**
- Create: `frontend/src/pages/catalogueFormat.ts`
- Test: `frontend/src/pages/catalogueFormat.test.ts`

**Interfaces — Produces:**

```ts
raLabel(deg: number): string            // 83.82 → "5h 35m"; rounds to the minute, 359.99 → "0h 00m"
decLabel(deg: number): string           // 22.0 → "+22° 00′"; -5.39 → "−5° 23′" (U+2212, U+2032)
sizeLabel(arcmin: number): string       // 8 → "8′"; 7.5 → "7.5′"; 90 → "1.5°"; 190 → "3.2°"
percent(photographed: number, total: number): number   // Math.floor; total 0 → 0
countLabel(photographed: number, total: number | null): string  // "41 of 110" | "41 photographed"
/** Line 2 and line 3 of a card; a line with nothing to say is left out. */
detailLines(entry: CatalogueEntry): string[]
```

`detailLines`: line 2 is type and constellation joined by " · "; line 3 is
`` `${raLabel} ${decLabel}` ``, then the size, then `` `mag ${magnitude.toFixed(1)}` ``, joined
by " · ". Arcminute sizes print with at most one decimal and no trailing ".0".

- [ ] **Step 1: failing tests** pinning every example above, plus:
  `detailLines` for the Crab (`type: 'Supernova remnant', constellation: 'Tau', ra: 83.63,
  dec: 22.01, size_arcmin: 8, magnitude: 8.4`) is
  `['Supernova remnant · Tau', '5h 35m +22° 01′ · 8′ · mag 8.4']`; with `type` and
  `constellation` null the first line is absent; with `size_arcmin` and `magnitude` null line 3
  is the position alone; `decLabel(-0.2)` is `"−0° 12′"`; `percent(109, 110) === 99`;
  `percent(110, 110) === 100`.
- [ ] **Step 2:** `npm --prefix frontend test -- catalogueFormat` → FAIL.
- [ ] **Step 3:** implement (round the total minutes first, then split, so 59.6 minutes carries).
- [ ] **Step 4:** PASS.

### Task 4: the card

**Files:**
- Create: `frontend/src/pages/CatalogueCard.tsx`
- Test: `frontend/src/pages/CatalogueCard.test.tsx`

**Interfaces:**
- Consumes: `CatalogueEntry`, `detailLines`.
- Produces: `CatalogueCard({ entry, to }: { entry: CatalogueEntry; to: string })`; `to` is the
  filtered list's URL and is used only when the entry has an image.

Markup, from the approved mockup (`figure.catalogue-entry`, `.gap` for a missing one):
photographed → `<Link className="catalogue-entry" to={to}>` wrapping a figure whose
`.catalogue-frame` holds `<img src={image.thumb_url} alt={image.title} loading="lazy">` and,
when `photos > 1`, `<span className="photos">3 photos</span>`; gap →
`<figure className="catalogue-entry gap">` whose frame holds
`<span className="ghost" aria-hidden="true">M 2</span>` and no link. Caption for both:
`<span className="designation">M 1</span>`, then `<span className="common"> · Crab Nebula</span>`
when there is a name, then one `<span className="detail">` per `detailLines` line.

- [ ] **Step 1: failing tests:** a photographed entry renders a link to `to` with the image
  (`alt` is the image title) and no badge when `photos === 1`; "3 photos" when `photos === 3`;
  a gap renders no link and no `img`, and its caption still has the designation and both detail
  lines; an entry with no name renders the designation with no " · ".
- [ ] **Step 2:** `npm --prefix frontend test -- CatalogueCard` → FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** PASS.

### Task 5: the page, its routes and the navigation

**Files:**
- Create: `frontend/src/pages/CataloguesPage.tsx`
- Modify: `frontend/src/App.tsx`, `frontend/src/styles.css`
- Test: `frontend/src/pages/CataloguesPage.test.tsx`

**Interfaces:**
- Consumes: Tasks 1, 3, 4; `Chip`; `describeError`.
- Produces: `CataloguesPage({ health }: { health: HealthOut })`, routed at `/catalogues` and
  `/catalogues/:key`, both `requireAuth={false}`.

Behaviour:
- `owner = health.authenticated`. A visitor with `public_gallery_enabled` off gets the
  gallery's `section.gallery-off` text and no API call.
- `key = useParams().key ?? 'messier'`; a key outside `CATALOGUE_KEYS` renders
  `<Navigate to="/catalogues" replace />`.
- Two loads, each cancelled on change as `GalleryPage`'s effect is: `api.catalogues(owner)`
  once, `api.catalogue(key, owner)` per key. While a new key loads, the old grid is not shown
  (show "Loading…"). A failure of either shows `<p className="error">` with the message and a
  "Try again" button that re-runs both.
- Picker: `nav.catalogues` (`aria-label="Catalogues"`) of four
  `<Link className="catalogue" aria-current={selected ? 'page' : undefined}>` to
  `/catalogues/<key>` plus the current `?show=` when set. Tile content: title; with a total,
  `{percent} %`, a `.bar` whose inner span has `style.width = percent%`, and "41 of 110";
  with `total === null`, the title and "41 photographed" only.
- Heading: `<h2>Messier <span className="count">· 41 of 110</span></h2>` (or "· 41
  photographed"), figures from the detail response.
- Chips All / Photographed / Missing (`role="group"`, `aria-label="Show"`), drawn when `owner`
  or `detail.show_missing`; the choice is `?show=photographed|missing`, absent for All, written
  with `setSearchParams(..., { replace: true })`; any other value reads as All. Without chips
  `show` is ignored.
- Grid: `section.catalogue-grid` (`aria-label` = the catalogue title) of `CatalogueCard`s in
  response order, filtered by the chip. `to` is `/?entry=…` for the owner and
  `/gallery?entry=…` for a visitor, built with `URLSearchParams` so the designation is encoded.
- Empty: "Nothing photographed yet." when the shown list is empty and the choice is All or
  Photographed; "Every entry is photographed." for Missing.
- Title: `document.title = `${detail.title} catalogue · ${health.site_title}`` while a detail
  is shown, restored to the site title on unmount (as `GalleryImagePage`).
- `App.tsx` navigation: owner "Images, Gallery, Catalogues, Config, Log out"; visitor
  "Gallery, Catalogues, Log in" while `health.public_gallery_enabled`, "Log in" alone
  otherwise.
- CSS: port the mockup's `.catalogues`, `.catalogue*`, `.bar`, `.section-head`, `.grid` (as
  `.catalogue-grid`), `.entry` (as `.catalogue-entry`), `.frame` (as `.catalogue-frame`, with
  `img { width: 100%; height: 100%; object-fit: contain }` on black like `.gallery-frame`) and
  the ≤ 640 px rules from
  `scratchpad/mockup-template.html` of this feature's session; where the file is gone, the
  values are in the design's "The page (PR 4)" and Global Constraints above. The selected tile
  uses `[aria-current='page']` where the mockup used `aria-pressed`.

- [ ] **Step 1: failing tests** (`MemoryRouter` with both routes and `testUrl`'s `Url`;
  `api.catalogues` and `api.catalogue` mocked; a small fixture of one photographed entry with
  `photos: 2`, one gap):
  - owner at `/catalogues`: calls `api.catalogues(true)` and `api.catalogue('messier', true)`;
    four tiles; the Messier tile is `aria-current="page"` and reads "1 of 2" and "50 %"; the
    photographed card links to `/?entry=messier%3AM+1` and the gap is shown
  - chips: pressing Missing writes `?show=missing` and leaves only the gap; `?show=zzz` shows
    both
  - tile links keep `?show=missing`
  - visitor, `show_missing: false`, `total: null`: public API called (`false`); no chips; tile
    and heading read "1 photographed"; no "%"; the card links to `/gallery?entry=…`
  - visitor with gaps hidden and no entries: "Nothing photographed yet."
  - visitor with the gallery off: neither API method is called; "Nothing to see here yet."
  - `/catalogues/nope` lands on `/catalogues` (Messier requested)
  - a rejected load shows the message and "Try again"; pressing it calls the API again and the
    grid appears
  - going from `/catalogues/messier` to `/catalogues/caldwell` while Messier's request is
    still pending, then resolving Messier late: the grid shows Caldwell's entries only.
- [ ] **Step 2:** `npm --prefix frontend test -- CataloguesPage` → FAIL.
- [ ] **Step 3:** implement the page, the two routes, the navigation and the CSS.
- [ ] **Step 4:** PASS; then `make lint` (eslint's `react-hooks/set-state-in-effect` rule
  shapes the effects: follow `GalleryPage`'s pattern).

### Task 6: the Config panel

**Files:**
- Modify: `frontend/src/pages/configForm.ts`, `frontend/src/pages/ConfigPage.tsx`
- Test: `frontend/src/pages/configForm.test.ts`, `frontend/src/pages/ConfigPage.test.tsx`

**Interfaces — Produces:** `ConfigForm.cataloguesShowMissing: boolean`,
`ConfigForm.cataloguesShowCompletion: boolean`.

- [ ] **Step 1: failing tests.** `configForm.test.ts`: `buildUpdate` sends
  `catalogues_show_missing: true` only when the form differs from the config, likewise
  `catalogues_show_completion: false`; an untouched form sends neither key.
  `ConfigPage.test.tsx`: a panel headed "Catalogues" holds two checkboxes, "Show completion to
  visitors" (checked from the config) and "Show missing entries to visitors"; ticking the
  second and saving calls `api.updateConfig({ catalogues_show_missing: true })`; after the save
  the boxes follow the returned config.
- [ ] **Step 2:** `npm --prefix frontend test -- configForm ConfigPage` → FAIL.
- [ ] **Step 3:** implement: a `section.panel` "Catalogues" after "Site", two
  `label.field.checkbox` with the notes from call 7; state seeded in the load effect and in
  `adopt`. The two settings are never locked (no environment override).
- [ ] **Step 4:** PASS.

### Task 7: head tags and sitemap

**Files:**
- Modify: `backend/app/seo.py`, `backend/app/spa.py`, `backend/app/api/gallery.py` (sitemap),
  `backend/app/api/catalogues.py` (rename `_visible_rows` → `visible_rows`, used by `seo`)
- Test: `backend/tests/test_seo.py`

**Interfaces — Produces:**

```python
def catalogue_head(base: str, site_title: str, collection: Collection, photographed: int,
                   total: int | None, newest: ImageRecord | None) -> Head
def catalogue_head_for(settings: Settings, db: Database, base: str, key: str = "messier") -> Head | None
```

`catalogue_head_for` returns None while the gallery is off or for an unknown key; otherwise it
counts through `visible_rows(settings, db.entry_photos(public=True, collection=key))` and
`photos_of` (the public router's own figures), with `total` None while
`catalogues_show_completion` is off, and `newest` the first visible row's image. Title
`"Messier catalogue · {site_title}"`; `og:title` `"Messier catalogue"`; canonical and `og:url`
`{base}/catalogues/{key}`; `og:type` `website`; description "41 of 110 Messier objects
photographed." / "41 Messier objects photographed." (completion hidden) / "The Messier
catalogue in photographs." (none yet). `spa.py` gains `/catalogues` and `/catalogues/{key}`
routes, `PUBLIC_METHODS`, `miss=404`, registered before the catch-all; update the module
docstring's list of public routes. The sitemap adds, after `/gallery`, one
`<url><loc>{base}/catalogues/{key}</loc></url>` per collection while the gallery is on.

- [ ] **Step 1: failing tests** in `test_seo.py`, using its `shell_client`, `head_of` and
  `assert_plain_shell` helpers and the publish helpers the catalogue API tests use
  (`tests/test_catalogues_api.py`):
  - `catalogue_head` pinned for 41 of 110, for `total=None`, and for 0 photographed; a site
    title with `<&"` is escaped
  - `/catalogues/messier` with one published image labelled M 42: 200, the title, the
    description "1 of 110 Messier objects photographed.", canonical
    `/catalogues/messier`, an `og:image` under `/api/gallery/`
  - `/catalogues` carries the same head (canonical `/catalogues/messier`)
  - an unpublished image is not counted in the description and gives no `og:image`
  - `/catalogues/nope` → plain shell, 404; gallery off → plain shell, 404 for both routes
  - HEAD answers like GET (extend the existing parametrised test's route list)
  - the sitemap lists the four `/catalogues/{key}` URLs after `/gallery`, none when the gallery
    is off (extend the two existing sitemap tests).
- [ ] **Step 2:** `backend/.venv/bin/python -m pytest backend/tests/test_seo.py -q` → FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** PASS, then the whole backend suite (`test_auth_api.py`'s route allow-list
  covers `/api` routes only; if it objects to the two page routes, add them as PR 3 did).

### Task 8: e2e, screenshots, documents

**Files:**
- Create: `frontend/e2e/catalogues.spec.ts`
- Modify: `frontend/e2e/layout.spec.ts`, `frontend/e2e/screenshots.spec.ts`, `README.md`,
  `docs/SPEC.md`, `docs/INSTALL.md`, `docs/ARCHITECTURE.md`,
  `docs/superpowers/specs/2026-11-30-catalogue-views-design.md`
- Regenerate: `docs/screenshots/catalogues.png` (`make screenshots`)

- [ ] **Step 1: `catalogues.spec.ts`** (built bundle, Orion fixture, helpers from
  `helpers.ts`; everything restored in `finally`):
  - owner: `ensureSolvedImage`, open Catalogues from the navigation, read N from the Messier
    tile ("N of 110"); inside `withAnnotationsRestored`, switch M 42's label off (find its
    object with `fetchObjects`, `putAnnotations` with that label's `enabled: false`), reload
    `/catalogues`, expect "N−1 of 110" and M 42 shown as a gap; after the restore, "N of 110"
    again and the M 42 card links to `/?entry=messier%3AM+42`; following it shows the Orion
    card and the "M 42 ×" chip; pressing the chip returns to the unfiltered list.
    (The design says "in the editor"; the label is switched through the same save route the
    editor uses, which keeps the spec independent of the Objects tab's layout.)
  - visitor (second context), after `ensureExported` and Publish: navigation reads Gallery,
    Catalogues, Log in; `/catalogues` shows only cards with pictures (no `.gap`), no Show
    chips; the M 42 card leads to `/gallery?entry=…` with the Orion card; the page title is
    "Messier catalogue · …"; `GET /catalogues/messier` contains the canonical link.
  - with `catalogues_show_missing: true` put through `/api/config`, the visitor's reload shows
    gaps and the chips; restore the setting.
- [ ] **Step 2:** `make e2e` → the new spec passes with the rest.
- [ ] **Step 3: `layout.spec.ts`:** in the phone-width block add
  `expectNoHorizontalOverflow(page, 'catalogues page')` after opening `/catalogues`, and the
  visitor's `/catalogues` beside the public gallery check.
- [ ] **Step 4: screenshots:** in `screenshots.spec.ts` capture the owner's
  `/catalogues` as `catalogues.png` (wait for the first thumbnail's `naturalWidth > 0`); add it
  to `README.md` with alt text and one sentence; run `make screenshots` and check that
  `editor.png` and `gallery-image.png` changed only if the header's navigation is in them
  (it is: both gain "Catalogues"; commit all three).
- [ ] **Step 5: documents.**
  - `SPEC.md`: new § 5.6 "Catalogues" (routes, picker, grid, card text, chips, what counts as
    photographed with a pointer to § 7, visitor rules and the two settings, empty states, head
    tags and sitemap); § 5.5: the `entry` chip on both lists and the visitor navigation; § 8:
    nothing new unless a shape changed.
  - `INSTALL.md`: the two settings rows now say the switches are on the Config page; one line
    that the Catalogues link appears for visitors while the public gallery is on.
  - `ARCHITECTURE.md`: `CataloguesPage`, `catalogueFormat`, the two `spa.py` routes.
  - Design doc: a dated "Changed 2026-12-04" note under "The page (PR 4)" for call 1
    (canonical and sitemap), and one for the label toggle in e2e.
- [ ] **Step 6:** `make lint test` → exit 0; then the review ritual (`/code-review high`, a
  silent-failure pass on the diff, `/simplify`), fixes test-first, `make lint test` again.
- [ ] **Step 7:** hand over for the owner's smoke test on **:5173** (owner and a private
  window as visitor; both switches; phone width). Commit only after the owner's verdict:

```bash
git add <each file by path>
git commit -m "feat: Catalogues page, Config switches and the entry filter chip (#302, PR 4 of 4)"
```

  PR body ends with `Closes #302`.

## Changed during execution

- Task 1: `CatalogueEntry.type` is a string, never null (the backend model says so).
- Task 5: the tile prints "50%" as the approved mockup does, not "50 %".
- Task 7: `api/catalogues.py` exposes `find_collection` and `public_rows` (what a visitor may
  count) instead of a renamed `visible_rows`; the newest photo is the first of those rows, which
  the database orders by insertion, not by `created_at` (#214).
- Task 8: the e2e spec switches every label off, not M 42's alone: the same-spot rule keeps
  M 42 ticked through M 43 and Sh2-279. The README shot is the grid around M 42, since the
  top of the page holds only gaps on the fixture.
