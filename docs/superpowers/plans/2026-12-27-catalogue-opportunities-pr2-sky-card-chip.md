# Catalogue opportunities, PR 2: the sky maths, the card and the Tonight chip — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With an observing site saved, the owner's Catalogues cards say what qualifies tonight (pill, window, peak, path), show each object's good months, and a Tonight chip narrows the grid.

**Architecture:** A pure TypeScript module does the astronomy from the `ra`/`dec` every entry already carries and the four settings PR 1 saved; it is pinned against reference values made once with astropy. A second pure module turns results into the card's words. The Catalogues page reads the owner's config, computes months once per catalogue and tonight on a slow tick, and hands each card its result. The server does not change.

**Tech Stack:** TypeScript, React, vitest + Testing Library, Playwright. astropy only as a fixture-making tool, fetched on demand by `uv run --with`, never a project dependency.

**Spec:** `docs/superpowers/specs/2026-12-26-catalogue-opportunities-design.md` (§ "The maths", "The card", "The Tonight chip"). SPEC § 5.6; milestone Later. PR 3 (chart dialog) has its own plan.

**Branch:** `feat/444-sky-card-chip` from `main`. PR body: `Part of #444`.

## Global Constraints

- No new project dependency, backend or frontend. No backend code change, no schema change.
- Owner only: a signed-out page never asks for the config and renders exactly what it renders today. With no site saved the owner's page is exactly today's too.
- Dark: the Sun more than 18° below the horizon. Tonight: the dark stretch that contains now, or else the next to begin; none means nothing qualifies.
- What is left of tonight: before the dark stretch begins, all of it; once begun, from now to its end.
- Window: the longest unbroken stretch inside what is left during which the object is at or above the minimum altitude. Qualifies: the window is at least the minimum time. Peak: the highest altitude inside the window, whole degrees. Path: 16-point compass at the window's start, peak and end, equal neighbours merged.
- A month is lit when the object would qualify on the night that begins on the 15th of that month of the current year, the whole dark stretch counted.
- Never from here: `90 − |latitude − Dec| < minimum altitude`.
- Positions are J2000, precessed to the date. No refraction, nutation or aberration. Accuracy against the fixture: altitude within 0.5°, a crossing time within 3 minutes.
- Exact copy: pill `Tonight`; window line `19:10–03:20 · peak 47°` (en dash, middle dot); a window under way starts `now–`; path `ESE → S → WSW`; `Never above 30° from here`; chip `Tonight`; empty result `Nothing qualifies tonight.`; URL parameter `tonight=1`.
- Times are the browser's time zone and locale, hours and minutes.
- Lit is not said by colour alone; the strip has a text equivalent.
- Two columns on a phone (about 160 px a card): the two accent lines may wrap, the strip must not.
- Stage by path. Conventional commits. Never push to `main`. Run `make e2e` before pushing (PR 1's lesson).

## Review Focus

1. **A southern site** (Sydney): the path runs through N, not S; months flip (M 8 is a winter-evening object there in June–August); nothing assumes latitude > 0. (Task 2.)
2. **No darkness, and darkness all day** (Tromsø in June, and in December): no tonight and no crash in the first; in the second the dark stretch is capped, not searched for ever. (Task 2.)
3. **A circumpolar object that never drops below the minimum:** the window is the whole of what is left, all twelve months lit, the label reads `Good all year`. (Tasks 2, 3.)
4. **The page left open overnight, or opened at 02:00:** cards lose the pill as their windows end; after dawn the next night is shown; a window under way reads `now–`. (Tasks 2, 5.)
5. **The config read fails, or the session has just ended:** the Catalogues page still shows its grid with no sky lines and no error of its own. (Task 5.)

---

### Task 1: Reference values, and where things are in the sky

**Files:**
- Create: `backend/scripts/make_sky_vectors.py`, `tests/fixtures/sky/vectors.json` (generated), `frontend/src/sky.ts`, `frontend/src/sky.test.ts`
- Modify: `Makefile` (target `sky-vectors`), `CLAUDE.md` (Commands list)

**Interfaces:**
- Produces, in `sky.ts`:

```ts
export interface Site { latitude: number; longitude: number }          // degrees; north, east positive
export interface Horizontal { altitude: number; azimuth: number }      // degrees; azimuth from north through east, 0 ≤ az < 360
/** A J2000 position precessed to `at`. */
export function precess(ra: number, dec: number, at: Date): { ra: number; dec: number }
/** Where an of-date position is. */
export function horizontal(ra: number, dec: number, site: Site, at: Date): Horizontal
export function sunAltitude(site: Site, at: Date): number
```

- Produces, the fixture (`tests/fixtures/sky/vectors.json`): `{ source: "astropy <version>, pressure 0, IERS auto-download off", generated: "<date>", positions: [{site, at, name, ra, dec, altitude, azimuth}], sun: [{site, at, altitude}], nights: [{site, now, start, end}], crossings: [{site, name, ra, dec, min_altitude, from, to, start, end, peak}] }`. All instants ISO-8601 UTC; `start`/`end` null where there is none.

- [ ] **Step 1: Write `make_sky_vectors.py`.** astropy `AltAz(pressure=0)` with `iers.conf.auto_download = False`; ICRS inputs. Sites: Zurich (47.37, 8.54), Seattle (47.61, −122.33), Sydney (−33.87, 151.21), Tromsø (69.65, 18.96), Quito (−0.18, −78.47). Objects, J2000 as in `backend/app/catalog/collections.json`: M 42, M 31, M 8, M 81, M 13, C 80 (ω Cen). Instants: 2026-12-27T21:00Z, 2026-06-21T22:30Z, 2027-03-15T03:00Z, 2026-09-22T12:00Z. `positions`: every site × object × instant. `sun`: every site × instant. `nights`: the −18° stretch containing or following each instant per site, found by 10 s sampling over 48 h (`null`s where the Sun never gets there; the stretch capped at the instant ± 24 h). `crossings`: per site × object, minimum altitude 30, over the night of the first and second instants: the longest stretch at or above it by 10 s sampling, and the peak altitude in it.

- [ ] **Step 2: Add the Makefile target and run it.**

```make
sky-vectors: ## Regenerate tests/fixtures/sky/vectors.json (what frontend/src/sky.ts is pinned against, #444) with astropy, fetched for the run by uv (network); never a project dependency
	uv run --no-project --with astropy==<latest at the time, pinned here> python backend/scripts/make_sky_vectors.py
```

Run `make sky-vectors`; expected: the file exists, `positions` has 120 rows, and M 42 from Zurich at 2026-12-27T21:00Z is between 25° and 40° up in the south-east. Add the target to CLAUDE.md's Commands block in that list's style.

- [ ] **Step 3: Write the failing tests** in `sky.test.ts` (reads the fixture as `names.test.ts` reads its own)

```ts
it.each(vectors.positions)('$name from $site.latitude,$site.longitude at $at', (v) => {
  const now = precess(v.ra, v.dec, new Date(v.at))
  const got = horizontal(now.ra, now.dec, v.site, new Date(v.at))
  expect(Math.abs(got.altitude - v.altitude)).toBeLessThan(0.5)
  // Azimuth is compared on the sky, not as a number: near the zenith a degree of azimuth is nothing.
  expect(Math.abs(angle(got.azimuth - v.azimuth)) * Math.cos(rad(v.altitude))).toBeLessThan(0.5)
})
it.each(vectors.sun)('the Sun from $site.latitude,$site.longitude at $at', (v) => {
  expect(Math.abs(sunAltitude(v.site, new Date(v.at)) - v.altitude)).toBeLessThan(0.5)
})
it('azimuth runs from north through east and stays in 0…360', ...)   // a star due east of Quito's meridian reads ≈ 90
it('precession moves M 42 by about a third of a degree between 2000 and 2026, and nothing at J2000', ...)
```

- [ ] **Step 4: Run** `cd frontend && npx vitest run src/sky.test.ts` — expected: FAIL (no module).

- [ ] **Step 5: Implement.** Julian date from `Date.getTime()`; Greenwich mean sidereal time (the IAU 1982 polynomial is enough); the standard hour-angle formulas; the low-precision solar position of the Astronomical Almanac (mean longitude, mean anomaly, ecliptic longitude, obliquity); precession by the rigorous three-angle rotation (ζ, z, θ; Meeus ch. 21), not the linear approximation, so high declinations hold.

- [ ] **Step 6: Run** the same — expected: PASS, every row.

- [ ] **Step 7: Commit** the six files — `feat: where a catalogue object and the Sun are, pinned against astropy (#444)`.

---

### Task 2: Nights, windows, paths, months

**Files:**
- Modify: `frontend/src/sky.ts`, `frontend/src/sky.test.ts`

**Interfaces:**
- Consumes: Task 1's functions and fixture (`nights`, `crossings`).
- Produces:

```ts
export interface Rule { minAltitude: number; minMinutes: number }
export interface Night { start: Date; end: Date }
export interface SkyWindow { start: Date; end: Date; peak: number; path: string[] }   // peak whole degrees; path 1–3 compass points
export const DARK_SUN_ALTITUDE = -18
/** The dark stretch that contains `now`, or the next to begin within 24 h; null when there is none. Capped at now ± 24 h. */
export function tonight(site: Site, now: Date): Night | null
/** The dark stretch that begins on the evening of the 15th of `month` (0–11) of `year` at the site. */
export function nightOfMonth(site: Site, year: number, month: number): Night | null
/** The longest stretch in [from, to] at or above `minAltitude`; null when the object never is. ra/dec J2000. */
export function longestWindow(ra: number, dec: number, site: Site, minAltitude: number, from: Date, to: Date): SkyWindow | null
/** The window in what is left of `night` at `now`, when it is at least rule.minMinutes; else null. */
export function windowTonight(ra: number, dec: number, site: Site, rule: Rule, night: Night, now: Date): SkyWindow | null
/** Twelve booleans, January first: does it qualify on that month's night. `nights` from nightOfMonth, shared by a whole catalogue. */
export function goodMonths(ra: number, dec: number, site: Site, rule: Rule, nights: (Night | null)[]): boolean[]
export function neverFromHere(dec: number, site: Site, minAltitude: number): boolean
export function compass16(azimuth: number): string   // 'N', 'NNE', … 'NNW'
```

- [ ] **Step 1: Write the failing tests**

```ts
it.each(vectors.nights)('the night at $site.latitude,$site.longitude for $now', (v) => {
  const got = tonight(v.site, new Date(v.now))
  if (v.start === null) return expect(got).toBeNull()
  expect(minutesApart(got!.start, v.start)).toBeLessThan(3)
  expect(minutesApart(got!.end, v.end)).toBeLessThan(3)
})
it.each(vectors.crossings)('$name above $min_altitude° from $site.latitude,$site.longitude', (v) => {
  const got = longestWindow(v.ra, v.dec, v.site, v.min_altitude, new Date(v.from), new Date(v.to))
  if (v.start === null) return expect(got).toBeNull()
  expect(minutesApart(got!.start, v.start)).toBeLessThan(3)
  expect(minutesApart(got!.end, v.end)).toBeLessThan(3)
  expect(Math.abs(got!.peak - v.peak)).toBeLessThanOrEqual(1)
})
it('compass16', () => {
  expect([0, 11.24, 11.26, 90, 180, 191.25, 348.74, 348.76, 359.9].map(compass16))
    .toEqual(['N', 'N', 'NNE', 'E', 'S', 'SSW', 'NNW', 'N', 'N'])
})
it('neverFromHere', () => {
  const zurich = { latitude: 47.37, longitude: 8.54 }
  expect(neverFromHere(-47.48, zurich, 30)).toBe(true)     // ω Cen
  expect(neverFromHere(-5.39, zurich, 30)).toBe(false)     // M 42 reaches 37°
  expect(neverFromHere(-5.39, zurich, 40)).toBe(true)
  expect(neverFromHere(-47.48, { latitude: -33.87, longitude: 151.21 }, 70)).toBe(false)
})
it('a path from the north reads through S; from Sydney through N', ...)
  // M 42, Zurich, the 2026-12-27 night, 30°: path[0] in the east half ('ESE'|'SE'|'SSE'), middle 'S', last in the west half
  // M 42, Sydney, same night: middle 'N'
it('merges equal neighbours in a path', ...)      // a window from the night's start with the object already past its peak has 2 points, or 1
it('what is left: a window under way starts now, one already over is null', ...)
  // night from the fixture; now = an hour after the fixture window's start -> start equals now, end unchanged
  // now = a minute after its end -> windowTonight is null
  // now = 20 min before its end with minMinutes 30 -> null; with minMinutes 15 -> a window
it('before dusk the whole night counts', ...)       // now = night.start − 3 h -> start is the fixture's
it('a circumpolar object above the minimum all night has the whole of what is left, and twelve lit months', ...)
  // M 81 (dec +69) from Tromsø, minimum 30: December night, window.start = night.start, window.end = night.end
  // goodMonths: true exactly in the months whose nightOfMonth is not null (the summer months there have no dark stretch)
it('no dark stretch: nothing qualifies and nothing throws', ...)   // Tromsø, 2026-06-21: tonight null; nightOfMonth(…, 5) null; goodMonths[5] false
it('dark all day is capped', ...)                                   // Tromsø is not polar-night at −18°; use latitude 85, December: end − start ≤ 48 h
it('months flip with the hemisphere', ...)
  // M 8 (dec −24.38) from Zurich reaches only 18.25°, so the rule here is 15° for 30 min:
  //   every lit month is within May…August, and June or July is lit
  // M 8, Sydney, 30°: lit months include June and July and exclude December
it('goodMonths is fast enough for a catalogue', ...)   // 349 positions × 12 nights in under 500 ms on this machine
```

- [ ] **Step 2: Run** — expected: FAIL (functions missing).

- [ ] **Step 3: Implement.** Sample at 2-minute steps and refine each crossing by linear interpolation between the two samples around it; precess once per call, not per sample. `tonight`: if the Sun is below −18° at `now`, walk back and forward to the crossings (each capped at 24 h); otherwise walk forward to the next start within 24 h, then to its end. `nightOfMonth`: `tonight` from the site's mean solar noon on the 15th (12:00 UTC − longitude/15 h). `windowTonight`: `longestWindow` over `[max(night.start, now), night.end]`, null when shorter than `rule.minMinutes` or when `now ≥ night.end`.

- [ ] **Step 4: Run** `npx vitest run src/sky.test.ts` — expected: PASS.

- [ ] **Step 5: Commit** — `feat: tonight's window, its path and the good months of a catalogue object (#444)`.

---

### Task 3: The card's words

**Files:**
- Create: `frontend/src/pages/skyFormat.ts`, `frontend/src/pages/skyFormat.test.ts`

**Interfaces:**
- Consumes: `SkyWindow` from Task 2.
- Produces:

```ts
export interface Clock { locale?: string; timeZone?: string }          // both default to the browser's
export function windowLine(w: SkyWindow, now: Date, clock?: Clock): string   // "19:10–03:20 · peak 47°" | "now–03:20 · peak 47°"
export function pathLine(w: SkyWindow): string                               // "ESE → S → WSW"
export function neverLine(minAltitude: number): string                       // "Never above 30° from here"
export const MONTH_LETTERS = ['J','F','M','A','M','J','J','A','S','O','N','D'] as const
export function monthsLabel(lit: boolean[]): string
```

- [ ] **Step 1: Write the failing tests**

```ts
const w = { start: new Date('2026-12-27T19:10:00Z'), end: new Date('2026-12-28T03:20:00Z'), peak: 47, path: ['ESE', 'S', 'WSW'] }
const utc = { locale: 'en-GB', timeZone: 'UTC' }
expect(windowLine(w, new Date('2026-12-27T15:00:00Z'), utc)).toBe('19:10–03:20 · peak 47°')
expect(windowLine(w, new Date('2026-12-27T19:10:00Z'), utc)).toBe('now–03:20 · peak 47°')   // at or after its start
expect(windowLine(w, new Date('2026-12-27T23:00:00Z'), utc)).toBe('now–03:20 · peak 47°')
expect(windowLine(w, new Date('2026-12-27T15:00:00Z'), { locale: 'en-US', timeZone: 'America/Los_Angeles' })).toMatch(/^11:10\s?AM–7:20\s?PM · peak 47°$/)
expect(pathLine(w)).toBe('ESE → S → WSW')
expect(pathLine({ ...w, path: ['S'] })).toBe('S')
expect(neverLine(30)).toBe('Never above 30° from here')
const months = (...on: number[]) => Array.from({ length: 12 }, (_, i) => on.includes(i))
expect(monthsLabel(months(10, 11, 0, 1))).toBe('Best November to February')     // one run, round the year's end
expect(monthsLabel(months(5))).toBe('Best in June')
expect(monthsLabel(months(2, 3, 8, 9))).toBe('Best March to April and September to October')
expect(monthsLabel(months(0,1,2,3,4,5,6,7,8,9,10,11))).toBe('Good all year')
expect(monthsLabel(months())).toBe('No month is good enough from here')
```

- [ ] **Step 2: Run** `npx vitest run src/pages/skyFormat.test.ts` — expected: FAIL.
- [ ] **Step 3: Implement** with `Intl.DateTimeFormat(locale, { hour: '2-digit' or the locale's own, minute: '2-digit', timeZone })`; month names are fixed English, as the rest of the page is.
- [ ] **Step 4: Run** — expected: PASS.
- [ ] **Step 5: Commit** — `feat: the catalogue card's words for tonight and the good months (#444)`.

---

### Task 4: The card

**Files:**
- Modify: `frontend/src/pages/CatalogueCard.tsx`, `frontend/src/pages/CatalogueCard.test.tsx`, `frontend/src/styles.css`

**Interfaces:**
- Consumes: Task 3's formatters, Task 2's `SkyWindow`.
- Produces:

```ts
/** What the sky says about one entry, from the owner's site. Absent: the card is today's. */
export interface EntrySky {
  /** The window when the entry qualifies in what is left of tonight; null when it does not. */
  tonight: SkyWindow | null
  /** January first; null when the object never reaches the minimum from the site. */
  months: boolean[] | null
  minAltitude: number
  now: Date
}
export default function CatalogueCard(props: { entry: CatalogueEntry; to: string; sky?: EntrySky }): JSX.Element
```

Markup, the same on all three card kinds (photo, gap, in frame with label off):
- Root element gains the class `up-tonight` when `sky.tonight` is not null.
- Inside `.catalogue-frame`, first child: `<span className="tonight-pill">Tonight</span>` when it qualifies.
- In the `figcaption`, after the existing `.detail` lines:
  - when it qualifies: `<span className="detail sky-window">{windowLine}</span>` and `<span className="detail sky-path">{pathLine}</span>`
  - `months` not null: `<span className="sky-months" role="img" aria-label={monthsLabel(months)}>` holding twelve `<span aria-hidden="true">` letters; class `lit` on a lit month, `now` on `sky.now.getMonth()`
  - `months` null: `<span className="detail sky-never">{neverLine(minAltitude)}</span>`, no strip

CSS: the outline and the two lines in `var(--accent)`; the pill top-left in the frame (the "In frame, label off" note is bottom-left, the photos badge bottom-right: no collision); the strip a 12-column grid that never wraps, lit cells filled **and** bold, this month outlined in `var(--text)`; the strip's letters about 0.6rem so twelve fit in 160 px.

- [ ] **Step 1: Write the failing tests** (jsdom; `crab` and `m2` from `catalogueTestData`; a third `labelOff` entry built from `m2` with `unlabelled`)

```ts
it('with no sky the card is exactly what it was', ...)       // no .tonight-pill, .sky-window, .sky-path, .sky-months, .sky-never; root class unchanged
it.each(['photo', 'gap', 'label off'])('a %s card that qualifies has the pill, the two lines and the strip', ...)
  // text 'Tonight' inside .catalogue-frame; .sky-window matches /^\S+–\S+ · peak 47°$/; .sky-path 'ESE → S → WSW';
  // root has class up-tonight; photographed and label-off cards are still one link with the same href
it('a card that does not qualify tonight keeps the strip and has no pill or lines', ...)
it('the strip says its months in words, marks lit and this month, and hides its letters from a screen reader', ...)
  // months Nov–Feb, now 2026-12-27: role img name 'Best November to February'; 12 children all aria-hidden;
  // .lit on indexes 0,1,10,11; .now on index 11 only
it('never from here: one line, no strip', ...)                // 'Never above 30° from here'; no .sky-months
it('a window under way reads from now', ...)                  // now inside the window -> .sky-window starts 'now–'
```

- [ ] **Step 2: Run** `npx vitest run src/pages/CatalogueCard.test.tsx` — expected: the new ones FAIL.
- [ ] **Step 3: Implement** the prop, the markup and the CSS.
- [ ] **Step 4: Run** — expected: PASS.
- [ ] **Step 5: Commit** — `feat: catalogue cards show tonight's window and the good months (#444)`.

---

### Task 5: The page: reading the site, the tick, the Tonight chip

**Files:**
- Create: `frontend/src/pages/catalogueSky.ts`, `frontend/src/pages/catalogueSky.test.ts`
- Modify: `frontend/src/pages/CataloguesPage.tsx`, `frontend/src/pages/CataloguesPage.test.tsx`

**Interfaces:**
- Consumes: Task 2's functions, Task 4's `EntrySky`, `ConfigOut` (PR 1's four fields).
- Produces, in `catalogueSky.ts`:

```ts
export interface SkySettings { site: Site; rule: Rule }
/** The owner's site and rule, or null while no site is saved (either coordinate null). 0 is a coordinate. */
export function skySettings(config: ConfigOut | null): SkySettings | null
/** By designation: twelve booleans, or null for "never from here". */
export function monthsOf(entries: CatalogueEntry[], settings: SkySettings, year: number): Map<string, boolean[] | null>
/** By designation: the window for entries that qualify in what is left of tonight; others absent. */
export function tonightOf(entries: CatalogueEntry[], settings: SkySettings, now: Date): Map<string, SkyWindow>
export const SKY_TICK_MS = 5 * 60_000
```

Page behaviour:
- Signed in, the page reads `api.config()` once (and again on Try again). A failure, or a 401, leaves the settings null and shows nothing: the grid is today's. Signed out it is never called.
- `now` is state: set on mount, every `SKY_TICK_MS` while the document is visible, and on `visibilitychange` to visible.
- `monthsOf` is memoised on (entries, settings, year); `tonightOf` on (entries, settings, now).
- With settings, each card gets `sky`. Without, none does.
- A fourth chip `Tonight` in the same `.chips` group, after `Missing`, `aria-pressed`, only with settings. It toggles `tonight=1` in the URL (replace, as `show` does) and narrows whichever of All / Photographed / Missing is chosen. The catalogue tiles' links carry it on, as they carry `show`. Without settings the parameter is ignored and left alone.
- Empty text: with the chip on and nothing shown, `Nothing qualifies tonight.`; otherwise today's two messages.

- [ ] **Step 1: Write the failing tests for `catalogueSky.ts`**

```ts
expect(skySettings(null)).toBeNull()
expect(skySettings({ ...config, observer_latitude: 47.37, observer_longitude: null })).toBeNull()
expect(skySettings({ ...config, observer_latitude: 0, observer_longitude: 0, observer_min_altitude: 20, observer_min_minutes: 45 }))
  .toEqual({ site: { latitude: 0, longitude: 0 }, rule: { minAltitude: 20, minMinutes: 45 } })
// monthsOf: an entry at dec −47.48 from Zurich at 30° maps to null; M 42 maps to 12 booleans with January true and July false
// tonightOf at 2026-12-27T21:00Z from Zurich at 30°/30 min: has M 42, lacks M 8 and ω Cen; each value has a path
```

- [ ] **Step 2: Run** `npx vitest run src/pages/catalogueSky.test.ts` — expected: FAIL. **Step 3: Implement. Step 4: Run** — PASS.

- [ ] **Step 5: Write the failing page tests** (the file's existing mocks; add `config` to the mocked `api`; fake timers with `vi.setSystemTime('2026-12-27T21:00:00Z')`; a detail whose entries are M 42 photographed, M 31 missing (dec +41: qualifies), M 8 missing (does not); config with Zurich, 30°, 30 min)

```ts
it('signed out: the config is never read and the page is unchanged', ...)       // api.config not called; no Tonight chip; no .sky-months anywhere
it('signed in with no site: no chip, no sky lines', ...)
it('signed in with a site: qualifying cards have the pill, every card a strip', ...)
  // pills on M 42 and M 31, not on M 8; three .sky-months
it('the Tonight chip narrows the grid and is kept in the URL', ...)
  // press Tonight -> M 8 gone, URL has tonight=1, chip aria-pressed true; press again -> all three, parameter gone
it('Tonight combines with Missing', ...)                                         // ?show=missing&tonight=1 -> M 31 only
it('says "Nothing qualifies tonight." when the two leave nothing', ...)          // ?show=photographed&tonight=1 with M 42 made a southern object
it('a catalogue tile keeps the Tonight choice', ...)                             // tile hrefs end ?tonight=1 (and ?show=missing&tonight=1)
it('?tonight=1 without a site filters nothing', ...)
it('a failed config read leaves the grid as it is, with no error', ...)          // api.config rejects with ApiError(500): three cards, no .error, no chip
it('cards lose the pill as the night goes on', ...)
  // advance the clock past M 42's window end (vi.setSystemTime + advanceTimersByTime(SKY_TICK_MS)) -> no pill on M 42
it('coming back to the tab reads the clock again', ...)                          // set time forward, dispatch visibilitychange -> updated without waiting for the tick
```

- [ ] **Step 6: Run** `npx vitest run src/pages/CataloguesPage.test.tsx` — expected: the new ones FAIL.
- [ ] **Step 7: Wire the page.**
- [ ] **Step 8: Run** `npm test` — expected: PASS, all files.
- [ ] **Step 9: Commit** — `feat: the Catalogues page marks what qualifies tonight, with a Tonight chip (#444)`.

---

### Task 6: Browser pass, SPEC, the review ritual and the owner's look

**Files:**
- Modify: `frontend/e2e/catalogues.spec.ts`, `docs/SPEC.md` (§ 5.6), `docs/INSTALL.md` (the Observing site rows: what the page now shows)

- [ ] **Step 1: Look up Playwright's clock API with Context7** (`page.clock.install` / `setFixedTime` in the installed 1.66) before writing the spec.

- [ ] **Step 2: Add one browser test** to `catalogues.spec.ts`, built bundle: save a site through `PUT /api/config` (Zurich, 30, 30), fix the clock at 2026-12-27T21:00:00Z, open `/catalogues`; the M 42 card (photographed on the Orion fixture) has `Tonight`, a line matching `/· peak \d+°/` and a path with `→`; press the Tonight chip: every card left has the pill and the URL has `tonight=1`; signed out, `/catalogues` has no chip and no `.sky-months`. Clear the site in `finally` with the file's `putBack`.

- [ ] **Step 3: Run** `make e2e` — expected: all specs pass, the new one included.

- [ ] **Step 4: SPEC § 5.6**: a paragraph for the sky lines (owner only, site set; the definitions from Global Constraints; the card lines and their exact copy; the strip and its words), one for the Tonight chip (URL, combining, the empty text), and that the page reads the clock every five minutes and on return to the tab. INSTALL: the Observing site row says what it now drives.

- [ ] **Step 5: Run** `make lint test` — expected: green.

- [ ] **Step 6: Commit** — `test: browser pass and SPEC for tonight on the Catalogues page (#444)`.

- [ ] **Step 7: Review ritual** (CLAUDE.md): `/code-review high` on the branch, a silent-failure pass, `/simplify`; fix what is real, each with a failing test first; `make lint test` and `make e2e` again.

- [ ] **Step 8: Hand to the owner on `make dev` (:5173)**, in plain words with what pass looks like: a site saved in Config; Catalogues shows gold-outlined cards with times that make sense for the hour; a known summer object has no pill and its summer months lit; Missing + Tonight is a believable shooting list; a phone-width window keeps the strip on one line; signed out nothing has changed. Wait for the verdict before pushing.

- [ ] **Step 9: After the owner's go:** push, `gh pr create` (`feat: tonight and the good months on catalogue cards (#444, part 2 of 3)`, `Part of #444`), `gh pr checks --watch`; stop at green CI.
