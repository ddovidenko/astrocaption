# Catalogue opportunities, PR 3: the altitude chart dialog — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A small button on each of the owner's catalogue cards opens a dialog with tonight's altitude curve for that object, a live "now" reading, and why it does or does not qualify.

**Architecture:** `sky.ts` gains the curve's samples and a verdict with a reason; `skyFormat.ts` the dialog's sentences. A pure SVG component draws the chart from those; a dialog component owns the minute tick and the modal behaviour. The Catalogues page wraps each card in a cell that holds the button beside the card (never inside its link) and renders one dialog for the chosen entry. No server change, no chart library.

**Tech Stack:** TypeScript, React, hand-drawn SVG, vitest + Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-26-catalogue-opportunities-design.md` (§ "The chart (PR 3)"). SPEC § 5.6; milestone Later. This PR closes #444.

**Branch:** `feat/444-chart-dialog` from `main`. PR body: `Closes #444`.

## Global Constraints

- No new dependency. No backend change.
- Owner only, with a site saved. A visitor's page and an owner's page with no site are exactly what they are on `main`: no cell wrapper, no button.
- No button on a "Never above N° from here" card.
- A button never sits inside a link; a click on a card's picture or text does what it does today.
- The dialog behaves as `LeaveDialog` does: in the page over a dimmed window, `role="dialog"`, `aria-modal`, focus moves in on opening, Escape and a click outside close it, Tab stays inside, and on closing the focus goes back to the button that opened it.
- The curve is always the whole night, from one hour before the dark stretch to one hour after it, whatever is left of it.
- Exact copy: button name `Altitude chart for M 42`; now line `Now: alt 38°, az 131° (SE)` or `Now: below the horizon`; reasons `Does not qualify tonight: it stays below 30°.`, `Does not qualify tonight: above 30° for less than 30 min.`, `Does not qualify tonight: its time above 30° has passed.`, `Does not qualify tonight: the sky does not get dark.`; with no dark stretch the chart's place says `The sky does not get dark tonight.`; close button `Close`.
- The now reading refreshes each minute while the dialog is open and the tab is in view.
- Times in the browser's zone and habit, through `skyFormat`'s formatter.
- Colour is never the only carrier: the minimum is a dashed line with its value written, the window is marked and also said in words, the chart has a text equivalent.
- Run `make e2e` before pushing. Stage by path. Never push to `main`.
- After the review ritual, every commit made after it gets a scoped independent review before the merge is offered (the owner's standing preference on #445 and #450).

## Review Focus

1. **Keyboard and focus:** open with Enter or Space on the button, Tab stays in the dialog, Escape closes, focus returns to that card's button; with the Tonight filter on and the entry dropping out of the grid while the dialog is open, closing does not throw and focus lands somewhere sensible. (Tasks 4, 5.)
2. **A photographed card:** the button does not navigate, the rest of the card still does, and a middle-click or Ctrl-click on the card still opens the link. (Task 5.)
3. **No dark stretch, and an object below the horizon all night:** the dialog opens and says so; nothing is drawn off the chart and nothing throws. (Tasks 1, 3, 4.)
4. **The dialog left open past the window's end, and past dawn:** the now line and the verdict follow the clock; after dawn the chart is the next night's. (Task 4.)
5. **A phone:** the dialog fits a 390 px window without horizontal scroll, the chart scales, the Close button is at least 44 px tall. (Tasks 4, 6.)

---

### Task 1: The curve and the verdict

**Files:** Modify `frontend/src/sky.ts`, `frontend/src/sky.test.ts`

**Interfaces — produces:**

```ts
export interface CurvePoint { at: Date; altitude: number; sun: number }   // degrees; sun is the Sun's altitude then
export const CURVE_MARGIN_MS = 60 * 60_000
export const CURVE_STEP_MS = 5 * 60_000
/** Samples from night.start − margin to night.end + margin inclusive, every step, the last one exactly at the end. */
export function nightCurve(ra: number, dec: number, site: Site, night: Night): CurvePoint[]
export type NoWindowReason = 'no-darkness' | 'too-low' | 'too-short' | 'over'
export type Verdict = { window: SkyWindow; reason: null } | { window: null; reason: NoWindowReason }
/** Whether a J2000 position qualifies in what is left of `night` at `now`, and if not, why. */
export function verdictTonight(ra: number, dec: number, site: Site, rule: Rule, night: Night | null, now: Date): Verdict
```

Reasons, in this order: `no-darkness` when `night` is null; `too-low` when the object is never at or above the minimum in the whole night; `too-short` when its longest whole-night stretch is shorter than the minimum time; `over` when the whole night would qualify and what is left does not.

- [ ] **Step 1: Failing tests** (Zurich, the fixture's 2026-12-27 night, rule 30° / 30 min unless said)

```ts
// verdictTonight
M 42 at 21:00Z            -> window not null, reason null, and equal to windowTonight(...) for the same arguments
M 42 at 2026-12-28T00:50Z -> { window: null, reason: 'over' }
M 8                        -> 'too-low'
M 42, minMinutes 300       -> 'too-short'
night null                 -> 'no-darkness' (whatever the object)
M 13 at 21:00Z (window 04:08–05:20) -> a window (later tonight still counts)
// nightCurve
first.at = night.start − 1 h exactly; last.at = night.end + 1 h exactly; consecutive points 5 min apart except the last gap, which is ≤ 5 min and > 0
every point's altitude equals horizontal(precess(...), site, at).altitude to 1e-9
points inside [night.start + 5 min, night.end − 5 min] have sun < −18; the first and last have sun > −18
C 80 from Zurich: every altitude < 0 (below the horizon all night), no throw
a night that is not a number (start NaN) -> [] and returns
```

- [ ] **Step 2: Run** `cd frontend && timeout 100 npx vitest run src/sky.test.ts` — FAIL (functions missing). **Step 3: Implement** (precess once per call; guard a non-finite span as `longestWindow` does). **Step 4: Run** — PASS. **Step 5: Commit** `feat: tonight's altitude curve and why an object does or does not qualify (#444)`.

---

### Task 2: The dialog's sentences

**Files:** Modify `frontend/src/pages/skyFormat.ts`, `frontend/src/pages/skyFormat.test.ts`

**Interfaces — produces:**

```ts
export function nowLine(where: Horizontal): string
export function reasonLine(reason: NoWindowReason, rule: Rule): string
export function clockTime(at: Date, clock?: Clock): string     // the existing cached formatter, exported for the chart's axis
```

- [ ] **Step 1: Failing tests**

```ts
nowLine({ altitude: 38.4, azimuth: 131.2 }) === 'Now: alt 38°, az 131° (SE)'
nowLine({ altitude: 0.2, azimuth: 359.7 }) === 'Now: alt 0°, az 0° (N)'        // 360 never printed
nowLine({ altitude: -0.4, azimuth: 90 }) === 'Now: below the horizon'           // below 0, before rounding
reasonLine('too-low', { minAltitude: 30, minMinutes: 30 }) === 'Does not qualify tonight: it stays below 30°.'
reasonLine('too-short', { minAltitude: 70, minMinutes: 60 }) === 'Does not qualify tonight: above 70° for less than 60 min.'
reasonLine('over', { minAltitude: 30, minMinutes: 30 }) === 'Does not qualify tonight: its time above 30° has passed.'
reasonLine('no-darkness', { minAltitude: 30, minMinutes: 30 }) === 'Does not qualify tonight: the sky does not get dark.'
clockTime(new Date('2026-12-27T19:10:00Z'), { locale: 'en-GB', timeZone: 'UTC' }) === '19:10'
```

- [ ] **Steps 2–5:** run (FAIL), implement, run (PASS), commit `feat: the altitude chart's sentences (#444)`.

---

### Task 3: The chart

**Files:** Create `frontend/src/pages/AltitudeChart.tsx`, `frontend/src/pages/AltitudeChart.test.tsx`; modify `frontend/src/styles.css`

**Interfaces — produces:**

```ts
export default function AltitudeChart(props: {
  points: CurvePoint[]            // from nightCurve; never empty
  night: Night
  minAltitude: number
  window: SkyWindow | null        // marked when present
  now: Date
  label: string                   // the chart in words, for role="img"
}): JSX.Element
```

Drawing, in a `viewBox="0 0 600 240"` SVG with `role="img"` and `aria-label={label}`, plot area inset for the axes:
- x is time across the points' span; y is altitude from 0° (bottom) to 90° (top); altitudes below 0 are clipped at the horizon (the path is drawn only where altitude ≥ 0, in as many pieces as that takes).
- Background bands, one `<rect>` per stretch with a class by the Sun's altitude at the samples: `sky-day` (above 0°), `sky-twilight` (0° to −18°), `sky-night` (below −18°).
- Horizontal grid lines and labels at 30°, 60°, 90°; the horizon line at 0°.
- The minimum: a dashed line across the plot, class `min-line`, with its value written at the right end (`30°`).
- The window, when present: a `<rect class="window-band">` from its start to its end, the full plot height, under the curve.
- The curve: `<path class="curve">`.
- Hour labels along the bottom at whole hours of the browser's clock, every second hour, through `clockTime`.
- Now: when `now` is inside the span, a vertical `<line class="now-line">` and, if the object is above the horizon then, a `<circle class="now-dot">` on the curve; neither when outside.
- All of the SVG's text is `aria-hidden`; the label carries the meaning.

- [ ] **Step 1: Failing component tests** (jsdom; points from `nightCurve` for M 42, Zurich, the fixture night; `now` 21:00Z)

```ts
it('is one image named by its label', ...)                          // getByRole('img', { name: label })
it('draws the curve only above the horizon', ...)                    // M 42: one path.curve with a non-empty d; C 80: no path.curve
it('writes the minimum on its dashed line', ...)                     // .min-line present; text '30°' in the svg; with minAltitude 70 -> '70°'
it('marks the window when there is one, and not otherwise', ...)     // rect.window-band count 1 / 0; its x and width lie inside the plot
it('shades day, twilight and night in that order from dusk', ...)    // classes of the band rects, left to right: starts sky-twilight or sky-day, contains sky-night, ends sky-twilight or sky-day; no two neighbours the same
it('has a now line and dot while now is on the chart and the object is up', ...)   // 21:00Z: both; 2026-12-28T12:00Z: neither; C 80 at 21:00Z: line, no dot
it('keeps everything inside the viewBox', ...)                       // every numeric x/x1/x2/cx in 0…600 and y/y1/y2/cy in 0…240; no NaN anywhere in the markup
it('labels whole hours', ...)                                        // at least 4 hour labels, each matching the clock's short time
```

- [ ] **Steps 2–5:** run (FAIL), implement with CSS in the app's palette (`--accent` curve, `--ok` minimum, `--text` now, panel-toned bands), run (PASS), commit `feat: a hand-drawn altitude chart (#444)`.

---

### Task 4: The dialog

**Files:** Create `frontend/src/pages/SkyDialog.tsx`, `frontend/src/pages/SkyDialog.test.tsx`; modify `frontend/src/styles.css`

**Interfaces — produces:**

```ts
export const SKY_DIALOG_TICK_MS = 60_000
export default function SkyDialog(props: {
  entry: CatalogueEntry
  settings: SkySettings
  months: boolean[]              // this entry's good months; the dialog is never opened for "never from here"
  onClose: () => void
}): JSX.Element
```

Content, top to bottom: heading `M 42 · Orion Nebula` (designation alone when there is no name); the chart, or the paragraph `The sky does not get dark tonight.` when `tonight()` is null; the now line; then either the card's two lines (`windowLine`, `pathLine`) or the reason line; `monthsLabel(months)`; a `Close` button.

Behaviour: its own `now` state, read on opening, every `SKY_DIALOG_TICK_MS` while the tab is visible, and on `visibilitychange`; everything shown is derived from that `now` (`tonight`, `nightCurve`, `verdictTonight`, `horizontal`). The modal behaviour is the Global Constraints' list; the backdrop reuses `LeaveDialog`'s look. The chart's label is the verdict in words: `Altitude of M 42 tonight. ` followed by the window line, or the reason line.

- [ ] **Step 1: Failing component tests** (fake `Date`/`setInterval` as `CataloguesPage.test.tsx` does; Zurich; `orion`, `m14`, entries from `catalogueTestData`)

```ts
it('is a modal dialog named by the entry, with the focus on Close', ...)
it('shows the chart, the now line, the window and path, and the months in words', ...)   // 21:00Z, M 42: 'Now: alt 3\d°, az 1\d\d° (SSE|SE)', /^now–.+ · peak 37°$/, a path, 'Best …'
it('says why an entry does not qualify', ...)                          // M 14 at 21:00Z: one of the reason lines; no window line
it('says the sky does not get dark, with no chart', ...)               // Tromsø, 2026-06-21T22:30Z: the paragraph, the no-darkness reason, no svg
it('follows the clock each minute', ...)                               // advance to 00:50Z in SKY_DIALOG_TICK_MS steps: M 42 becomes 'its time above 30° has passed.'
it('reads the clock on coming back to the tab, and not while hidden', ...)
it('Escape, Close and a click on the backdrop each close it; a click inside does not', ...)
it('keeps Tab inside', ...)                                            // Tab and Shift+Tab from Close stay on Close
it('gives the focus back to what had it', ...)                         // a button focused before mounting has the focus after unmounting
it('does not throw when what had the focus is gone', ...)              // remove that button from the document, then unmount
```

- [ ] **Steps 2–5:** run (FAIL), implement, run (PASS), commit `feat: the altitude chart dialog (#444)`.

---

### Task 5: The button on the card

**Files:** Modify `frontend/src/pages/CataloguesPage.tsx`, `frontend/src/pages/CataloguesPage.test.tsx`, `frontend/src/styles.css`

**Interfaces — consumes** `SkyDialog`, `EntrySky`.

Markup, only when the page has settings: each grid item is `<div className="catalogue-cell">` holding the unchanged `<CatalogueCard>` and, unless the entry's months are null, a sibling `<button type="button" className="sky-chart-button" aria-label="Altitude chart for M 42" title="Altitude chart">` with a small inline SVG glyph (`aria-hidden`). The cell is `position: relative`; the button sits over the frame's top-right corner (the pill is top-left, the photo count bottom-right, the label-off note bottom-left), at least 32 px square on a desktop and 44 px on a touch-width window. Without settings the grid's children are the cards themselves, as on `main`.

The page keeps `chartFor: string | null` (a designation). The dialog is rendered once, after the grid, for the entry of the loaded catalogue with that designation; changing catalogue or losing the settings closes it.

- [ ] **Step 1: Failing page tests** (in the existing `the sky from the owner's site` block)

```ts
it('every card that can get high enough has a chart button beside it, not inside its link', ...)
  // buttons named 'Altitude chart for M 42' / 'M 31' / 'M 14'; none for 'C 80';
  // for M 42: button.closest('a') is null, and the card link still has its href
it('the button opens the dialog for that entry and gives the focus back on closing', ...)
it('pressing the button does not follow the card\'s link', ...)       // where() unchanged after the click
it('without a site, and signed out, the grid\'s children are the cards themselves', ...)   // no .catalogue-cell, no button
it('the dialog closes when the catalogue changes', ...)
it('with Tonight on, an entry that drops out while its dialog is open keeps the dialog until it is closed', ...)
```

- [ ] **Steps 2–5:** run (FAIL), implement, `npm test` (PASS), commit `feat: a chart button beside each catalogue card (#444)`.

---

### Task 6: Browser pass, SPEC, reviews, the owner's look

**Files:** Modify `frontend/e2e/catalogues.spec.ts`, `frontend/e2e/layout.spec.ts` (if it lists what a phone-width Catalogues page may hold), `docs/SPEC.md` § 5.6

- [ ] **Step 1:** Extend the #444 browser test: with the site saved and the clock fixed, press `Altitude chart for M 42`; the dialog is visible with heading `M 42 · Orion Nebula`, an image whose name starts `Altitude of M 42 tonight.`, a line matching `/^Now: alt \d+°, az \d+° \(\w+\)$/`; the URL has not changed; Escape closes it and the button has the focus. At 390 px wide the dialog has no horizontal overflow (`expectNoHorizontalOverflow`) and Close is at least 44 px tall. Signed out: no chart buttons.
- [ ] **Step 2:** `make e2e` — all pass.
- [ ] **Step 3:** SPEC § 5.6: a "Chart" paragraph (who gets the button and where it sits, what the dialog holds, the four reasons' wording, the minute tick, the modal behaviour, that the curve is the whole night).
- [ ] **Step 4:** `make lint test` — green. Commit `test: browser pass and SPEC for the altitude chart (#444)`.
- [ ] **Step 5: Review ritual:** `/code-review high`, a silent-failure pass, `/simplify`; fix what is real, each with a failing test first; `make lint test` and `make e2e` again.
- [ ] **Step 6: Scoped independent review** of every commit made after the `/code-review` snapshot; repeat until one comes back with nothing important.
- [ ] **Step 7: Hand to the owner on `make dev` (:5173)** with two screenshots (desktop, phone) and plain steps: the button on a card, the dialog for an object that is up now, one that has set, one that never rises high; keyboard only (Tab to a button, Enter, Escape); a phone-width window.
- [ ] **Step 8: After the owner's go:** push, `gh pr create` (`feat: the altitude chart for a catalogue object (#444, part 3 of 3)`, `Closes #444`), `gh pr checks --watch`; stop at green CI.
