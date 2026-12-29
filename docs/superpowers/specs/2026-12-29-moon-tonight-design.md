# The Moon on the Catalogues page (#458)

Status: draft for the owner's approval, 2026-12-29. Follow-up to #444 (what to shoot tonight,
`2026-12-26-catalogue-opportunities-design.md`) and built on #451 (several sites, each with
its clock, `2026-12-29-observing-sites-design.md`). SPEC § 5.6.

## Intent

"Tonight" on the Catalogues page looks at darkness and altitude only. A bright Moon near a
target can spoil a night that the altitude calls good. The owner wants the page to *say so*
and leave the call to them: some people shoot near the Moon and some do not, narrowband
targets hardly care, and remote observatories sell Moon nights cheaply or give them away, so
a Moon night is often exactly the night being planned.

The page informs; the owner decides.

## Goals

- Say once, on the page, what the Moon is doing tonight at the chosen site: how much of it is
  lit and when it rises or sets.
- Mark each target the Moon may affect tonight, with how far away the Moon is.
- Give the detail in the altitude chart dialog: the Moon's altitude through the night beside
  the target's, and one line of numbers.

## Non-goals

- No change to what "Tonight" means. The rule (minimum altitude, minimum time) is untouched;
  the Tonight chip and `?tonight=1` show exactly the targets they show now.
- No Moon setting of any kind: no threshold to tune, no switch, nothing in `config.json` or
  the API.
- No per-target or per-filter knowledge (narrowband, broadband).
- No Moon on the month strip, and no "next Moon-free night".
- No other bodies (planets, comets).
- Nothing for visitors: owner only, as the rest of § 5.6.

## Anti-goals

- A target hidden, dropped from Tonight, greyed out or reordered because of the Moon.
- A mark that reads as a verdict ("bad night"). It is a fact with a number.
- A card that grows taller because of the Moon (the owner rejected a text line on the card
  for that reason).
- A new dependency.

## Constraints

- All sky maths stays in the browser, in `frontend/src/sky.ts`, and is pinned against the
  astropy fixture (`tests/fixtures/sky/vectors.json`, `make sky-vectors`). astropy is never a
  project dependency.
- The Moon follows the chosen site (`?site=`) and that site's clock, with zone letters where
  the clock is not the reader's (`siteClock`, `zoneLabelAt`, `clockTime`), exactly as the
  window times do.
- Nothing owner-only reaches a visitor; the Moon is worked out from the site, so a signed-out
  page has none of it.
- The chart dialog must still fit with no scrolling inside at 844 × 390, 667 × 375 and
  568 × 320 (phone held sideways), with Close in view.
- The page reads the clock as it does now (settings arriving, every five minutes in view, on
  coming back, on choosing a site); the page line and the pills use that `now`. The dialog
  keeps its own clock, read on opening and every minute, as it already does for the window:
  its numbers may differ from the pill's by a degree or a per cent, as its window can.

## Approaches

1. **Hand-written Moon in `sky.ts`** (chosen by the owner). The Astronomical Almanac's
   low-precision lunar formula, as the Sun already is, plus the correction for the observer's
   place on Earth (parallax, up to about 1°). Good to about a third of a degree, far inside
   what a 60° line and a rise or set time to a few minutes need. No dependency; new Moon rows
   in the fixture.
2. **`astronomy-engine`.** Arcsecond accuracy and ready-made phase and rise/set, at the cost
   of a browser dependency for one body, on a page whose other maths is ours; it would still
   have to be pinned against the fixture. Worth it only if more bodies were coming.
3. **On the server with astropy.** Dropped: astropy is deliberately not a dependency and the
   page's maths is all in the browser.

## Design

### When a target is marked (the owner chose one fixed line)

A target is marked when all of these hold tonight, at the chosen site:

1. it has a window tonight (it wears the Tonight pill);
2. the Moon is **more than 25 % lit**;
3. the Moon is **above the horizon at some moment of the target's window** (what is left of
   it: from `max(window start, now)` to the window's end);
4. the Moon is **within 60°** of the target.

The two numbers are constants in the code, named and documented, not settings.

*My calls:*

- The distance is taken once, at one instant, and that instant is the same rule everywhere
  a distance is shown (the pill and the dialog):
  - the target has a window and the Moon is up during part of what is left of it: the middle
    of that part;
  - the target has a window and the Moon is down throughout it: the middle of what is left of
    the window;
  - the target has no window tonight: the middle of what is left of the dark stretch.
  The Moon moves about half a degree an hour against the stars, so over a long window one
  reading can be a few degrees off at its ends. It is the number shown, to the whole degree.
- "Lit" is read once, at the page's `now`. It changes by under 1 % an hour.
- "Above the horizon", here and for rise and set, is the Moon's centre above −0.8°: the
  almanac's convention, which allows for refraction and the Moon's half-width, so that a
  printed `sets 1:40 AM` is within a few minutes of a published moonset at mid-latitudes.
  (The Sun's dusk in this module is "sky without air"; the Moon's horizon is the one place an
  allowance is made, because its times are printed.) Where the Moon grazes the horizon (high
  latitudes) a printed time can be many minutes off, or a short rise missed: it is a hint.
- A target with no window tonight gets no mark on its card, whatever the Moon does.

### The page's Moon line

One line, owner only, shown whenever the page has a site to plan for (the same condition as
the Tonight chip), under the `Planning for` line where there is one and in its place where
there is none:

`Moon 78% lit · sets 1:40 AM`

- The percentage is a whole number.
- The second part describes the Moon across tonight's dark stretch (`tonight(site, now)`),
  from `max(night start, now)` to the night's end:
  - up now (or at the start) and sets before the end: `sets 1:40 AM`
  - down and rises before the end: `rises 11:20 PM`
  - up throughout: `up all night`
  - down throughout: `down all night`
  - (added after the owner's smoke test of PR 2, their choice of mockup B: a small drawn
    Moon before the words, `waxing` / `waning` after the percentage, the days to the next new
    and full Moon at the end, and the days since the last of each on a press or a hover)
  - (as built, after review: once the night is under way these two read `up until dawn` and
    `down until dawn`, since the Moon may have risen or set earlier in it; the percentage is
    read in the middle of what is left of the night, and the mark is decided on the whole
    numbers as printed)
  - more than one event in the stretch (rare): the first one.
- Times are on the site's clock, with its zone letters where that is not the reader's
  (`sets 01:40 CAT`): one time with its letters, from `clockTime` and `zoneLabelAt` (a small
  new function in `skyFormat.ts`; `windowLine` formats a pair).
- At a site with no dark stretch tonight (high-latitude summer), the line is the percentage
  alone: `Moon 78% lit`.
- The line is there on a dark-Moon night too (`Moon 3% lit · down all night`): it is the
  glance that says what kind of night this is.

### The card: a second pill (mockup A, chosen by the owner, with the distance added)

A marked card wears a pale pill beside `Tonight` on its picture:

`Moon 34°`

- Pale grey-blue on the dark picture, the same shape and size as the Tonight pill, after it.
  The Tonight pill is placed by itself today (`position: absolute`), so the two need a shared
  wrapper or a second offset: the builder's choice.
- The card's text does not change; no card is taller for it.
- Read as text, the two pills are apart: "Tonight Moon 34° away". That takes a space the eye
  never sees between them (the Tonight pill has none before it today) and the word `away` in
  the pill for a screen reader only (visually hidden text, not `aria-label` on a span).
- The pill is on every layout of the card that carries the Tonight pill: photographed, gap,
  and gap with the label off.

### The chart dialog

For any target, marked or not, when there is a night to chart:

- **A second curve**: the Moon's altitude at each sample of the night, drawn fainter than the
  target's (pale, thinner, dashed), only where it is above the horizon. No dot, no label on
  the curve; the legend is the line below.
- **One line under the window line**:
  `Moon 78% lit · 34° away · up until 1:40 AM`
  - the third part, over the same stretch as the page line: `up until …`, `rises …`,
    `up all night`, `down all night`;
  - the distance is given for every target, also far ones (`· 112° away`), so the owner can
    judge an unmarked target too; for a target with no window tonight it is taken at the
    middle of the dark stretch;
  - the time is on the site's clock, with its letters where that is not the reader's, and is
    not repeated on the reader's clock (the window line above it has both).
- The chart's accessible name gains the Moon sentence after the window sentence.
- On a phone held sideways the Moon line stays wherever it fits without the dialog scrolling
  inside; it is left out only at sizes where it does not (expected: the smallest, 568 × 320),
  where the curve stays and the page's own Moon line and the pill have said the rest. It is
  not hidden by the blanket sideways rule the clock note uses. (The chart's `grid-row` span in
  `styles.css` counts the column's rows and changes with the new line.)

### Maths (`frontend/src/sky.ts`)

New, all pure functions of an instant and a site, beside `sunAltitude`:

- the Moon's geocentric ecliptic longitude, latitude and distance from the Astronomical
  Almanac's low-precision series, turned into right ascension and declination with the same
  obliquity as the Sun's;
- the topocentric correction for the site's latitude and the local sidereal time (the
  observer on the Earth's surface, sea level);
- `moonPosition(site, at)` → topocentric `{ ra, dec }` of date; `moonAltitude(site, at)`;
- `moonLit(at)` → the lit fraction, 0 to 1, from the Sun–Moon elongation (the Sun's longitude
  is already in `sunAltitude`; lift it out to share);
- `separation(a, b)` → the angle between two of-date positions; the target's J2000 position
  is precessed first (`precess`), as for its altitude;
- a rise/set finder over a stretch, by the same sampling-and-bisection the window finder
  uses.

`CurvePoint` gains `moon: number` (the Moon's altitude at the sample).

### The fixture

`backend/scripts/make_sky_vectors.py` gains two sections, from astropy
(`get_body('moon', …)` with the site's location, so topocentric; the pinned astropy needs no
new package for it):

- `moon`: for the fixture's existing sites and a spread of instants across a month, the
  Moon's topocentric altitude and azimuth, the lit fraction, and the separation from a
  handful of the fixture's fixed positions. astropy has no lit-fraction function: the
  generator works it out from astropy's geocentric Sun and Moon (the elongation), which is
  what `moonLit(at)`, with no site, means.
- `moon_crossings`: Moon rise and set instants (centre at −0.8°) for a few nights at the
  mid-latitude sites, found on a fine grid as the existing `crossings` rows are. No
  high-latitude site: there the Moon's path is too shallow for a time tolerance to mean
  anything.

`frontend/src/sky.test.ts` replays them. Tolerances, written into the test:

- Moon altitude: within 0.5°; azimuth within 0.5° on the sky (the difference scaled by the
  cosine of the altitude, as the test already does for stars);
- lit fraction: within 0.02;
- separation: within 0.5°;
- rise and set: within 5 minutes.

As built (PR 1, after its review): the tests hold the maths tighter than this, at 0.4°, 0.005
and three minutes, since at the looser numbers a dropped term of the series still passed. The
measured worst cases are about 0.3°, 0.0025 and 100 seconds.

### What changes in the code, in outline

- `sky.ts`: the functions above; `nightCurve` fills `moon`.
- `catalogueSky.ts`: per entry, tonight's Moon facts (`{ separation, marked }`), worked out
  with the window; per page, the Moon line's facts.
- `skyFormat.ts`: the Moon line and the dialog line, as strings.
- `CatalogueCard.tsx`: the second pill. `CataloguesPage.tsx`: the page line.
- `AltitudeChart.tsx`: the second curve. `SkyDialog.tsx`: the line and the chart's name.
- `styles.css`: the pill, the curve, the line.

No server change, no schema change, no setting.

## SPEC and docs

- SPEC § 5.6: a "The Moon" bullet with the rule, the page line's forms, the pill and the
  dialog; the chart paragraph gains the second curve.
- README's Plan line: one clause.
- ARCHITECTURE: the Moon beside the Sun in the sky maths paragraph.
- Screenshots (`make screenshots`): `altitude-chart.png`, since the chart gains a curve, and
  `catalogues.png`, since the suite's fixed evening (2026-12-27T21:00Z) has an 80 % Moon up,
  so the page line and possibly pills appear in it.

## Left to the builder

- The exact Almanac series terms and their arrangement in the code.
- The colours of the pill and the curve, within the page's palette and legible on the
  picture and the chart's three sky shades.
- How the Moon facts are memoised with the existing per-entry work so that the grid is not
  slower to draw.
- Whether the Moon line on the page is its own element or joins the `planning` line's
  paragraph, so long as it reads as a line of its own.
- Wording of the dialog line at widths where it wraps.

## PRs

1. **Maths and fixture**: `sky.ts`, `make_sky_vectors.py`, the regenerated fixture, the
   replay tests. Nothing visible.
2. **The page**: the Moon line, the pill, the dialog's curve and line, SPEC and docs,
   screenshot. Closes #458.
