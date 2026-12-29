# Observing sites, PR 2 of 2: the Catalogues switcher and each site's clock — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the Catalogues page the owner picks which saved site to plan for, and every time on the page is read on that site's clock, labelled with its zone wherever that is not the browser's.

**Architecture:** The choice is a URL parameter, `?site=<id>`, beside `show` and `tonight`; nothing is saved. One new pure module, `siteClock.ts`, answers every question about a site's clock (is its zone usable, is it the browser's clock right now, what hour, month and year it is there, the sentence that says how far ahead it is). `skySettings` returns the chosen site with its clock; the card, the chart and its dialog take the clock from there. `sky.ts` is not touched: it already works from the site's position.

**Tech Stack:** React, TypeScript, `Intl` only. No new dependency. No server change.

**Spec:** `docs/superpowers/specs/2026-12-29-observing-sites-design.md` (sections "Catalogues page: the switcher" and "Whose clock"). Builds on PR 1 (`2026-12-29-observing-sites-pr1-settings.md`, PR #487), which must be merged first. Issue #451; this PR closes it. SPEC § 5.6.

## Global Constraints

- No new dependency; no server or API change; nothing new reaches a visitor (the page reads the sites from `GET /api/config`, which only the signed-in owner can).
- A time that is not on the browser's clock always carries its zone. A time that is carries none, and the page is then exactly what it is today.
- "The site's clock" is the site's `time_zone` when the browser can use it, else the browser's own.
- "Not the browser's clock" means: the site's zone is usable and its offset from UTC at the instant the page last read the clock differs from the browser's at that instant. A site in another zone with the same offset today (Dark site, `America/Chicago`, from Austin) shows no label and no sentence.
- Zone letters come from `zoneShortName` in `frontend/src/pages/timeZones.ts` (PR 1), so the Config list and this page agree: "CAT", or "UTC+2" where the browser has no letters.
- Exact copy:
  - the line: `Planning for ` + the select; then, when the clocks differ, `Times are the site's (CAT), 8 hours ahead of yours.` (`behind`; `1 hour`; `5 hours 30 minutes`; `45 minutes`);
  - when the browser cannot use the site's zone: `This browser does not know the site's time zone; times are on your clock.`;
  - card: `21:10–02:35 CAT · peak 72°`, and `now–23:40 CAT · peak 42°`;
  - dialog, when the clocks differ: `21:10–02:35 at the site · 1:10 PM–6:35 PM for you`, with `now` in both halves for a window under way.
- The select is shown to the owner only, and only with more than one site saved.
- `?site=` with an id that names no site reads as the default and is left in the address as it came. The default site is the address without the parameter: choosing it removes `site`.
- Check every new line and the dialog at 390 px and at 844 × 390 and 667 × 375 before the owner's look.
- Branch `feat/451-observing-sites-switcher` off `main` once PR #487 is merged. Before pushing: `make lint test` and `make e2e`.

## Review Focus

1. A bookmark with `?site=` naming a site that has since been removed: the default site, no error, the parameter left alone.
2. A site whose zone this browser cannot use: the browser's clock, no zone letters on any time, and the sentence that says so.
3. A site in another zone with the same offset as the browser's today: the page is exactly today's, no label, no sentence.
4. Offsets that are not whole hours (India, Nepal) and a site behind the browser: the sentence's wording and the chart's whole hours on the site's clock.
5. The first and last day of a month or year for a site across the date line: the strip's outlined month, and the year the strip is for, are the site's.

---

### Task 1: `siteClock.ts`, the site's clock as pure functions

**Files:**
- Create: `frontend/src/pages/siteClock.ts`, `frontend/src/pages/siteClock.test.ts`

**Interfaces:**
- Consumes: `zoneShortName(zone: string, at: Date): string` from `./timeZones`.
- Produces:
  ```ts
  /** A usable IANA zone, or undefined for the browser's own clock. */
  export type ClockZone = string | undefined
  export function usableZone(zone: string | null): ClockZone                 // undefined for null or one Intl refuses
  export function offsetMinutes(zone: ClockZone, at: Date): number          // east positive; the browser's for undefined
  export function wallClock(zone: ClockZone, at: Date): { year: number; month: number; hour: number; minute: number }  // month 0–11, hour 0–23
  export interface SiteClock {
    zone: ClockZone            // what to format times in
    label: string | null       // "CAT" when the clocks differ at `at`, else null
    note: string | null        // the sentence for the Planning line, or null
  }
  export function siteClock(timeZone: string | null, at: Date): SiteClock
  ```
  `note` is `Times are the site's (CAT), 8 hours ahead of yours.` when the clocks differ, the unknown-zone sentence when `timeZone` is given and not usable, else null.

- [ ] **Step 1: Write the failing tests** (`process.env.TZ` set per test and restored, as `chartHours.test.ts` does; instants fixed):
  - `usableZone`: `Africa/Windhoek` → itself; `null` → undefined; `Mars/Olympus` → undefined.
  - `offsetMinutes`: Windhoek 120; `Asia/Kathmandu` (or `Asia/Katmandu`, whichever the runtime knows) 345; `America/Chicago` −360 on 2026-12-29 and −300 on 2026-07-01; `undefined` under `TZ=America/Chicago` −360.
  - `wallClock`: 2026-12-31T23:30:00Z in `Pacific/Auckland` → `{ year: 2027, month: 0, hour: 12, minute: 30 }`; in `undefined` under `TZ=America/Chicago` → `{ year: 2026, month: 11, hour: 17, minute: 30 }`; midnight is hour 0, never 24.
  - `siteClock`, under `TZ=America/Chicago` at 2026-12-29T18:00Z: Windhoek → `{ zone: 'Africa/Windhoek', label: 'CAT', note: "Times are the site's (CAT), 8 hours ahead of yours." }`; `null` → `{ zone: undefined, label: null, note: null }`; `America/Chicago` → label and note null, zone `'America/Chicago'`; `America/Mexico_City` (same offset that day) → label and note null (Review Focus 3); `Mars/Olympus` → zone undefined, label null, note the unknown-zone sentence (Review Focus 2).
  - The sentence's arithmetic (Review Focus 4): from Chicago, `Asia/Kolkata`/`Calcutta` → `11 hours 30 minutes ahead`; from `TZ=Africa/Windhoek`, `America/Chicago` → `8 hours behind`; from `TZ=Europe/Zurich`, `Europe/London` → `1 hour behind`; from `TZ=Asia/Kolkata`, Kathmandu → `15 minutes ahead`.
- [ ] **Step 2: Run** `cd frontend && npx vitest run src/pages/siteClock.test.ts`. Expected: fail, no such module.
- [ ] **Step 3: Implement.** `wallClock` and `offsetMinutes` read `Intl.DateTimeFormat(..., { timeZone, hourCycle: 'h23', year/month/day/hour/minute: 'numeric' }).formatToParts`; one formatter per zone is kept in a module map. For `undefined` use the `Date`'s own getters.
- [ ] **Step 4: Run** the test file. Expected: pass.
- [ ] **Step 5: Commit** `feat: a site's clock as pure functions (#451)`.

### Task 2: The chosen site and its clock in `skySettings`; times, hours and months on it

**Files:**
- Modify: `frontend/src/pages/catalogueSky.ts` (`SkySettings`, `skySettings`), `frontend/src/pages/skyFormat.ts` (`windowLine`), `frontend/src/pages/chartHours.ts` (`hourLabels`), `frontend/src/pages/CatalogueCard.tsx` (`EntrySky`, the strip's month, the window line), `frontend/src/pages/AltitudeChart.tsx` (hour labels)
- Test: `catalogueSky.test.ts`, `skyFormat.test.ts`, `chartHours.test.ts`, `CatalogueCard.test.tsx`, `AltitudeChart.test.tsx`

**Interfaces:**
- Consumes: Task 1.
- Produces:
  ```ts
  // catalogueSky.ts
  export interface SkySettings { site: Site; rule: Rule; siteId: string; timeZone: string | null }
  export function skySettings(config: ConfigOut | null, siteId?: string | null): SkySettings | null   // siteId unknown or absent → the default
  // skyFormat.ts
  export function windowLine(w: SkyWindow, now: Date, clock?: Clock, zoneLabel?: string | null): string
  // chartHours.ts
  export function hourLabels(first: number, last: number, labelWidth: number, zone?: ClockZone): number[]
  // CatalogueCard.tsx — EntrySky gains:
  //   thisMonth: number        (0–11, on the site's clock)
  //   clock: SiteClock
  // AltitudeChart.tsx — a prop `zone?: ClockZone`
  ```

- [ ] **Step 1: Write the failing tests.**
  - `catalogueSky.test.ts`: `skySettings(config, 'namibia')` returns Namibia's position, `siteId: 'namibia'`, `timeZone: 'Africa/Windhoek'`; `skySettings(config, 'gone')` and `skySettings(config)` return the default's (Review Focus 1).
  - `skyFormat.test.ts`: `windowLine(w, now, { timeZone: 'Africa/Windhoek', locale: 'en-GB' }, 'CAT')` is `21:10–02:35 CAT · peak 72°`; under way: `now–02:35 CAT · peak 72°`; with no label, today's text exactly.
  - `chartHours.test.ts`: under `TZ=America/Chicago`, `hourLabels(first, last, WIDE_LABEL, 'Asia/Kathmandu')` are all instants whose Kathmandu wall clock has minute 0 (via `wallClock`), at least six of them, and they are not whole hours of the browser's clock (Review Focus 4); with `zone` undefined every existing test passes unchanged; a fall-back night of `Europe/Zurich` asked for from `TZ=America/Chicago` writes its repeated 02:00 once.
  - `CatalogueCard.test.tsx`: with `clock.label` `'CAT'` and `clock.zone` Windhoek the window line ends `CAT · peak …` and its times are Windhoek's; the strip outlines `thisMonth` as given, not the browser's month; with `label` null the card's text is exactly what it is today.
  - `AltitudeChart.test.tsx`: with `zone="Africa/Windhoek"` under `TZ=America/Chicago` the hour labels are whole hours of Windhoek's clock, written with `clockTime` in that zone.
- [ ] **Step 2: Run** the five files. Expected: the new cases fail.
- [ ] **Step 3: Implement.** `hourLabels` reads the hour and minute with `wallClock(zone, …)` where it used `getHours`/`getMinutes`. The card and chart pass `{ timeZone: clock.zone }` to `clockTime`.
- [ ] **Step 4: Run** the five files and `npx tsc --noEmit -p .` (`CataloguesPage.tsx` and `SkyDialog.tsx` fail to compile until Tasks 3 and 4, as they build `EntrySky`; stub the two new fields there for this commit: `thisMonth: now.getMonth()`, `clock: siteClock(null, now)`). Expected: pass.
- [ ] **Step 5: Commit** `feat: catalogue cards and the altitude chart read times on a given clock (#451)`.

### Task 3: The "Planning for" line and `?site=` on the Catalogues page

**Files:**
- Modify: `frontend/src/pages/CataloguesPage.tsx`, `frontend/src/styles.css` (after `.section-head`)
- Test: `frontend/src/pages/CataloguesPage.test.tsx`, `frontend/src/pages/catalogueTestData.ts` (a `THREE_SITES` config: Home at Zurich's position with no zone as default, Namibia with `Africa/Windhoek`, Dark site with the test zone's own name)

**Interfaces:**
- Consumes: `skySettings(config, siteId)`, `siteClock`, `wallClock`.

- [ ] **Step 1: Write the failing tests** in the `the sky from the owner's site` block (its `open()` helper fixes the instant; add `process.env.TZ = 'America/Chicago'` for these and restore it):
  - one site saved: no `Planning for`, no select, the page as today;
  - three sites: a select named `Planning for` with the three names in saved order, the default selected, no sentence (Home has no zone);
  - choosing Namibia puts `site=namibia` in the address (replacing, as the chips do), shows `Times are the site's (CAT), 8 hours ahead of yours.`, and the qualifying cards change to Namibia's sky: assert M 42's window line ends `CAT · peak` and that ω Centauri (C 80, never above 30° from Zurich) now has a month strip;
  - choosing the default again removes `site` from the address;
  - `?site=namibia&tonight=1&show=missing` opens on Namibia with both filters applied, and each catalogue tile's link keeps all three parameters;
  - `?site=gone` opens on the default, the select shows the default, and the address still has `site=gone` (Review Focus 1);
  - Dark site, whose zone has the browser's offset: no sentence and M 42's line carries no letters (Review Focus 3);
  - a site with `time_zone: 'Mars/Olympus'`: the unknown-zone sentence, no letters on any card (Review Focus 2);
  - under `TZ=America/Chicago` at 2026-12-31T23:30:00Z with a site in `Pacific/Auckland` chosen: the strip outlines January and `monthsOf` was worked out for 2027 (assert the outlined cell is the first; Review Focus 5);
  - a visitor (`authenticated: false`) with `?site=namibia`: no select, no config read, the page as a visitor's.
- [ ] **Step 2: Run** `npx vitest run src/pages/CataloguesPage.test.tsx`. Expected: the new cases fail.
- [ ] **Step 3: Implement.** `const siteParam = params.get('site')`; `settings = skySettings(config, siteParam)`; `clock = siteClock(settings.timeZone, now)`; `year` and `thisMonth` from `wallClock(clock.zone, now)`; the line under `.section-head` inside the owner-and-sites condition; `carried` (the tiles' query) keeps `site` as it keeps `tonight`. The select is a plain `<select>` with a visible label, in a `p.planning` whose sentence is a `span` (so the line wraps on a phone: label and select first, the sentence under them).
- [ ] **Step 4: Run** the page's tests, `npx eslint src/pages` and `npx tsc --noEmit -p .`. Expected: pass (the dialog still shows the browser's clock until Task 4).
- [ ] **Step 5: Commit** `feat: the Catalogues page plans for the site picked in its address (#451)`.

### Task 4: The dialog on the site's clock, with both clocks when they differ

**Files:**
- Modify: `frontend/src/pages/SkyDialog.tsx`, `frontend/src/pages/CataloguesPage.tsx` (what it hands the dialog), `frontend/src/styles.css` only if the longer line needs it
- Test: `frontend/src/pages/SkyDialog.test.tsx`

**Interfaces:**
- Consumes: `SkySettings.timeZone`, `siteClock`, `windowLine`, `AltitudeChart`'s `zone`.
- The dialog works its own clock out from `settings.timeZone` and its own `now` (it reads the clock each minute), so the label follows a daylight-saving change while it is open.

- [ ] **Step 1: Write the failing tests** (under `TZ=America/Chicago`, settings for Namibia's position and zone):
  - the chart's hour labels are whole hours at the site;
  - the window line is `21:10–02:35 at the site · 1:10 PM–6:35 PM for you` (compute the two halves with `clockTime` in the test, do not hard-code the hours), and `now–… at the site · now–… for you` for a window under way;
  - the chart's accessible name carries the site's half only: `Altitude of M 42 tonight. 21:10–02:35 CAT · peak 72°`;
  - with a site on the browser's clock the dialog's text is exactly today's (the existing tests stand unchanged);
  - with `Mars/Olympus`: today's text, the browser's clock.
- [ ] **Step 2: Run** `npx vitest run src/pages/SkyDialog.test.tsx`. Expected: the new cases fail.
- [ ] **Step 3: Implement**, then look at the dialog on `:5173` with Namibia chosen at 1280, 390, 844 × 390 and 667 × 375: the two-clock line must not push Close out of view or make the dialog scroll inside at the landscape sizes (the e2e spec asserts no inner scroll at three of them).
- [ ] **Step 4: Run** the dialog's and the page's tests. Expected: pass.
- [ ] **Step 5: Commit** `feat: the altitude chart's dialog gives the site's clock and yours (#451)`.

### Task 5: The browser suite, the docs, the PR

**Files:**
- Modify: `frontend/e2e/catalogues.spec.ts` (the `with a site saved…` test), `docs/SPEC.md` § 5.6, `README.md` (Plan paragraph), `docs/INSTALL.md` (the Observing sites row: the dropdown), `docs/ARCHITECTURE.md` (the Catalogues paragraph: `siteClock.ts`)

- [ ] **Step 1: Extend the e2e test.** Save two sites through the API (Home at Zurich with no zone as default, and Namibia at −23.24, 16.36 with `Africa/Windhoek`); with the page clock fixed as it is now, assert: the select is there with both names; choosing Namibia changes the address to `?site=namibia`, shows a sentence starting `Times are the site's (`, and M 42's window line carries zone letters or an offset; the altitude chart dialog's window line contains ` at the site · ` and ` for you`, with Close in view and no inner scroll at 844 × 390; a visitor's page with `?site=namibia` has no select. Put the settings back in the `finally` as now.
- [ ] **Step 2: Run** `make e2e`. Expected: the new assertions fail before Tasks 3 and 4 are in (they are, so expect a pass; if writing this step first, see it fail on the missing select).
- [ ] **Step 3: Docs.** SPEC § 5.6: the Planning line, `?site=`, whose clock on cards, in the chart and its dialog, the strip's month and year, the unknown-zone fallback, and that a visitor sees none of it. README Plan paragraph: one clause, "switch between your saved sites, each on its own clock". INSTALL: the row says the Catalogues page has the switcher. ARCHITECTURE: `siteClock.ts` beside `catalogueSky.ts`.
- [ ] **Step 4: Run** `make lint test` and `make e2e`. Expected: both pass. `make screenshots` is not needed (the README's Catalogues shot has one site).
- [ ] **Step 5: Commit** `feat: the site switcher in the browser suite and the docs (#451)`, open the PR (`Closes #451`), and stop for the owner's smoke test before any merge.
