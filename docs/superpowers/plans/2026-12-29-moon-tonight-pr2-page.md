# The Moon on the Catalogues page (#458, PR 2 of 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner's Catalogues page says what the Moon is doing tonight at the chosen site, marks each target it may affect with a `Moon 34°` pill, and shows the Moon's curve and numbers in the altitude chart dialog. Tonight's rule is untouched.

**Architecture:** One new pure module (`pages/moonTonight.ts`) turns PR 1's maths into the page's facts: tonight's Moon (once per site and reading of the clock) and each entry's distance and mark. `skyFormat.ts` writes the lines; the card, the page, the chart and the dialog draw them. No server change, no setting.

**Tech Stack:** React + TypeScript, vitest + Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-29-moon-tonight-design.md`. Needs PR 1 (#496) merged: it builds on `moonUp`, `moonLit`, `moonSeparation`, `MOON_HORIZON`, `CurvePoint.moon`.

## Global Constraints

- Owner only: a signed-out page has no Moon line, no pill, and makes no extra request.
- The Tonight chip, `?tonight=1`, the Tonight pill, the window and the month strip show exactly what they show now. No card is taller for the Moon.
- The two numbers are constants, not settings: marked when **more than 25 % lit**, **within 60°**, and the Moon is up at some moment of what is left of the target's window.
- Times are on the chosen site's clock, with its zone letters where that is not the reader's.
- The page line and the pills use the page's `now`; the dialog uses its own, as it does for the window.
- `moonUp` is called once per site and reading of the clock, never per entry.
- The chart dialog fits with no scrolling inside and Close in view at 1280 × 900, 390 × 844, 844 × 390, 667 × 375 and 568 × 320.
- Nothing on the page is `disabled`; no new dependency; SPEC § 5.6 kept in step; `make lint test` and `make e2e` pass.

## Review Focus

- **No dark stretch tonight (high-latitude summer):** the page line is the percentage alone, no card is marked, and nothing throws. (Task 1, Task 3 tests.)
- **A window already under way:** the Moon set before `now` but was up earlier in the window: not marked (only what is left counts). (Task 1 test.)
- **Exactly on the line:** 25 % lit, or 60° away, is not marked; just past either is. (Task 1 test.)
- **A site on another clock:** the page line's time carries the site's letters; the dialog line's too. (Task 2, Task 4 tests.)
- **Signed out:** no Moon anywhere on the page. (Task 3 test.)

---

### Task 1: Tonight's Moon and each entry's share of it

**Files:**
- Create: `frontend/src/pages/moonTonight.ts`, `frontend/src/pages/moonTonight.test.ts`

**Interfaces:**
- Consumes (PR 1): `moonUp`, `moonLit`, `moonSeparation`, `tonight`, `type Site`, `type Night`, `type Stretch`, `type SkyWindow` from `../sky`.
- Produces:

```ts
export const MOON_MIN_LIT = 0.25
export const MOON_MAX_SEPARATION = 60
/** Tonight's Moon at a site: how lit at `now`, what is left of the dark stretch (null: none), and the stretches of it the Moon is up. */
export interface MoonNight { lit: number; rest: Stretch | null; up: Stretch[] }
export function moonNight(site: Site, night: Night | null, now: Date): MoonNight
export type MoonEvent = { kind: 'sets' | 'rises'; at: Date } | { kind: 'up' } | { kind: 'down' }
/** What the Moon does over `moon.rest`; null where there is no dark stretch. */
export function moonEvent(moon: MoonNight): MoonEvent | null
/** How far the Moon is from a J2000 position tonight, in whole degrees, and whether it is marked; null where there is no dark stretch. */
export interface EntryMoon { separation: number; marked: boolean }
export function entryMoon(ra: number, dec: number, site: Site, moon: MoonNight, window: SkyWindow | null, now: Date): EntryMoon | null
```

  - `rest` is `[max(night.start, now), night.end]`; `up` is `moonUp(site, rest.start, rest.end)`.
  - `moonEvent`: up at `rest.start` and a stretch ends before `rest.end` → `sets` at that end; down at the start and a stretch begins → `rises` at its start; one stretch equal to `rest` → `up`; none → `down`. More than one event: the first.
  - `entryMoon`'s instant: with a window, `left = [max(window.start, now), window.end]`; if a stretch of `moon.up` overlaps `left`, the middle of the first overlap, and the entry is a candidate for the mark; else the middle of `left`. With no window, the middle of `rest`, never marked. `marked` = candidate and `moon.lit > MOON_MIN_LIT` and unrounded separation `< MOON_MAX_SEPARATION`.

- [ ] **Step 1: Write the failing tests** (`moonTonight.test.ts`), with real geometry from the fixture's evening (Zurich, `2026-12-27T21:00:00Z`: Moon 80 % lit, up until 10:03 UTC, M 42 69° away, C 80 73°) and hand-built `MoonNight` values for the edges:
  - `moonNight`: `rest.start` is `now` once the night has begun and `night.start` before; `night === null` gives `{ rest: null, up: [] }` with a finite `lit`.
  - `moonEvent`: the four kinds from hand-built stretches, the first of two events, and `null` for `rest: null`.
  - `entryMoon`: a target 30° from the Moon (build one: the Moon's own of-date position at mid-window, offset 30° in declination, precessed back is not needed, pass J2000 ≈ of-date and assert the separation within 1° of 30) with the Moon up in its window is marked at 80 % lit; the same with `lit: 0.25` is not, with `lit: 0.26` is; a target more than 60° away is not; a window whose remaining part the Moon is down for is not marked though the Moon was up before `now`; no window → `marked: false` with a separation; `rest: null` → `null`.
  - `separation` is a whole number.

- [ ] **Step 2: Run.** `npx vitest run src/pages/moonTonight.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the module as specified.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: tonight's Moon and how far it is from each target (#458)`

---

### Task 2: The Moon's two lines

**Files:**
- Modify: `frontend/src/pages/skyFormat.ts`, `frontend/src/pages/skyFormat.test.ts`

**Interfaces:**
- Consumes: `MoonNight`, `MoonEvent`, `moonEvent` (Task 1); `SiteClock`, `zoneLabelAt` from `./siteClock`; `clockTime`.
- Produces:

```ts
/** One time on a site's clock, with its letters where the clock is not the reader's: "1:40 AM", "01:40 CAT". */
export function timeOn(at: Date, clock: SiteClock): string
/** "Moon 78% lit · sets 1:40 AM" | "· rises …" | "· up all night" | "· down all night"; "Moon 78% lit" with no dark stretch. */
export function moonLine(moon: MoonNight, clock: SiteClock): string
/** "Moon 78% lit · 34° away · up until 1:40 AM" | "· rises …" | "· up all night" | "· down all night"; without the last part where there is no dark stretch. */
export function moonDetailLine(moon: MoonNight, separation: number, clock: SiteClock): string
```

  - The percentage is `Math.round(lit * 100)`.

- [ ] **Step 1: Write the failing tests:** each of the four events in both lines; the percentage rounds (0.8006 → `80%`, 0.004 → `0%`, 0.996 → `100%`); a clock with a label puts the letters after the time (`sets … CAT`) and a clock without does not; no dark stretch gives `Moon 80% lit` and `Moon 80% lit · 34° away`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: the Moon's lines, on the site's clock (#458)`

---

### Task 3: The page line and the pill

**Files:**
- Modify: `frontend/src/pages/catalogueSky.ts` (+ test), `frontend/src/pages/CatalogueCard.tsx` (+ test), `frontend/src/pages/CataloguesPage.tsx` (+ test), `frontend/src/styles.css`

**Interfaces:**
- Consumes: Tasks 1 and 2.
- Produces:
  - `catalogueSky.ts`: `export function moonOf(entries: CatalogueEntry[], settings: SkySettings, now: Date, upTonight: Map<string, SkyWindow>): { night: MoonNight; marks: Map<string, number> }` — `marks` holds the whole-degree separation of each marked entry. `moonNight` once; `entryMoon` only for entries in `upTonight`.
  - `EntrySky.moon?: number` — the separation, for a marked entry.
  - Card: the pills share a wrapper `span.pills` (which takes over the Tonight pill's absolute placement); the Moon pill is `<span className="moon-pill">Moon 34°<span className="visually-hidden"> away</span></span>` with a space the eye never sees between the two pills. Use the stylesheet's existing visually-hidden class if there is one; add `.visually-hidden` if not.
  - Page: `p.moon-line` with `moonLine(...)`, rendered when `settings !== null`, after the `planning` line.

- [ ] **Step 1: Write the failing tests.**
  - `catalogueSky.test.ts`: `moonOf` on the fixture evening at Zurich marks nothing among M 42 (69°) and M 31 (117°); with a made-up entry 30° from the Moon and a window, marks it with a whole number; `moonUp` is called once whatever the number of entries (spy on `../sky`).
  - `CatalogueCard.test.tsx`: with `moon: 34` and a Tonight window, the frame's text is `Tonight Moon 34° away` and the drawn pill reads `Moon 34°`; on all three layouts (photographed, gap, gap with the label off); without `moon`, the card's HTML is exactly what it was; `moon` without a window draws no pill; the caption's text is unchanged by `moon`.
  - `CataloguesPage.test.tsx`: owner with a site at the fixture evening sees `Moon 80% lit · up all night` in `.moon-line` (Zurich: the Moon sets after dawn); signed out, no `.moon-line` and no `.moon-pill`; owner with no site saved, none; with `?site=namibia` and the reader in Chicago the line's time, when there is one, carries `CAT` (pick an evening from the fixture's lunation where the Moon sets in Namibia's night); `?tonight=1` shows the same entries with the Moon on as it did before (compare `shown()` against the existing expectation).
- [ ] **Step 2: Run the three files.** Expected: FAIL.
- [ ] **Step 3: Implement,** with `moonOf` memoised on `[settings, entries, now, upTonight]` in the page.
- [ ] **Step 4: Run** the three files, `npx tsc --noEmit -p .`, `npx eslint src`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat: the Moon line on the Catalogues page and the Moon pill on a card (#458)`

---

### Task 4: The dialog's curve and line

**Files:**
- Modify: `frontend/src/pages/AltitudeChart.tsx` (+ test), `frontend/src/pages/SkyDialog.tsx` (+ test), `frontend/src/styles.css`

**Interfaces:**
- Consumes: `CurvePoint.moon`, `MOON_HORIZON` (PR 1); `moonNight`, `entryMoon` (Task 1); `moonDetailLine` (Task 2).
- Produces:
  - Chart: a `path.moon-curve` through the samples where `point.moon >= 0`, in as many pieces as that takes, drawn before the object's curve; none when the Moon is down throughout.
  - Dialog: `p.sky-moon` with `moonDetailLine(...)` under the window (or reason) lines, when there is a night; the chart's `label` gains `. ` + that line.

- [ ] **Step 1: Write the failing tests.**
  - `AltitudeChart.test.tsx`: points with the Moon up for part of the night draw one `.moon-curve` whose path starts at the first sample the Moon is up for; down throughout draws none; up, down, up draws two pieces; the object's curve is unchanged.
  - `SkyDialog.test.tsx`: at the fixture evening for M 42 from Zurich, `.sky-moon` reads `Moon 80% lit · 69° away · up all night` (the separation within a degree: read it from `entryMoon`) and the chart's accessible name ends with it; for a site on another clock the time carries its letters once and is not repeated for the reader; an entry with no window still has the line; "The sky does not get dark tonight." has no `.sky-moon`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement,** then the styles: the curve pale, thinner and dashed; the line in the dialog's meta colour. Adjust the chart's `grid-row` span for the new row. In the sideways rule, hide `.sky-moon` only if the measurement in Step 5 shows it does not fit.
- [ ] **Step 4: Run** both files. Expected: PASS.
- [ ] **Step 5: Measure on the dev server** (read-only Playwright script against :5173 with the config intercepted, as for #451): the dialog at 1280 × 900, 390 × 844, 844 × 390, 667 × 375, 568 × 320 has `scrollHeight <= clientHeight` and Close inside the viewport; the Moon pill does not overlap the `photos` badge or leave the frame at 390 wide. Record the numbers in the ledger. Expected: fits at every size, with `.sky-moon` hidden at most at 568 × 320.
- [ ] **Step 6: Commit.** `feat: the Moon's curve and numbers in the altitude chart dialog (#458)`

---

### Task 5: Browser suite, docs, screenshots, PR

**Files:**
- Modify: `frontend/e2e/catalogues.spec.ts`, `docs/SPEC.md` (§ 5.6: a "The Moon" bullet; the chart paragraph), `README.md` (Plan line), `docs/ARCHITECTURE.md`, `docs/screenshots/altitude-chart.png`, `docs/screenshots/catalogues.png`

- [ ] **Step 1: e2e.** In the owner's Catalogues test at the suite's fixed evening: `.moon-line` has text `Moon 80% lit · up all night`; opening a chart shows `.sky-moon` and a `.moon-curve`; the visitor test asserts no `.moon-line`. Run `make e2e`. Expected: PASS.
- [ ] **Step 2: Docs.** SPEC § 5.6 with the rule, the page line's forms, the pill, the dialog, the horizon convention and "about ten minutes at high latitudes, a hint". README and ARCHITECTURE one clause each.
- [ ] **Step 3: Screenshots.** `make screenshots`; commit `altitude-chart.png` and `catalogues.png`; put back any other that differs only by the date.
- [ ] **Step 4:** `make lint test`. Expected: PASS. Commit: `docs: the Moon on the Catalogues page (#458)`
- [ ] **Step 5:** Final whole-branch review and a silent-failure pass; fix; push; PR (`Closes #458`); restart `astrocaption-dev`; hand the owner the smoke list for :5173. No merge without their go.
