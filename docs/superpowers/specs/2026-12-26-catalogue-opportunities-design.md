# What to shoot tonight: opportunities on the Catalogues page (#444)

SPEC § 5.6 (Catalogues), § 7 and § 8 (config); milestone Later (post-v1). A project: three PRs.

## Intent

The Catalogues page tells the owner what is still missing from Messier, Caldwell, Sharpless
and Barnard. It does not say which of those can be photographed now. The owner wants to open
the page and see, from where they observe, what is worth pointing at tonight and what season
each object belongs to, on every card, whether or not it has a photo yet.

## Goals

- The owner enters an observing site and a rule: a minimum altitude and a minimum time above
  it (30° for 30 min; 70° for 1 h).
- A card whose object meets the rule during tonight's darkness is marked, and says when, how
  high and across which part of the sky.
- Every card shows which months of the year the object meets the rule.
- "Missing and up tonight" is one filter away.
- A fuller altitude chart for one object opens on request.

## Non-goals

- The Moon (phase, distance from the object). A follow-up issue, where an astronomy library
  may be worth its weight.
- Weather, light pollution, a local horizon mask (trees, a house), several sites.
- Planets, comets, anything not in the four catalogues.
- A yearly altitude chart: the month strip stands in for it.
- Sorting the grid by opportunity; notifications.
- Anything for visitors.

## Anti-goals

- The site's position reaching a visitor: not in any public route, not in `/api/health`, not
  in served HTML, not derivable from anything a signed-out page shows.
- The Catalogues page changing in any way, for anyone, while no site is set.
- A grid that is slower to appear or to scroll (Barnard is 349 cards).

## Constraints

- No new dependency, backend or frontend.
- Secrets rule unchanged; the position is not a secret in the config sense (the owner's
  `GET /api/config` returns it) but is owner-only.
- No sidecar, no new table, no schema change.

## Approaches

**Where the sky maths runs (the owner chose 1):**
1. **In the browser.** The server stores and returns four settings; a TypeScript module does
   the rest from the `ra`/`dec` every entry already carries. Live, in the owner's time zone,
   nothing to cache. A catalogue-year is a few hundred thousand altitude evaluations.
2. On the server: one implementation under pytest, but it does not know the browser's time
   zone, its answer goes stale while the page is open, and the chart needs curve points sent.
3. A browser astronomy library (`astronomy-engine`): less to get wrong, and the Moon later,
   but a dependency for about sixty lines of trigonometry.

Dropped: server for the months and browser for tonight (the same maths twice, kept in step).

**What "current" means (the owner chose both):** tonight, as the mark and the filter; and in
season, as a fixed twelve-month strip.

**The card (the owner chose C with the path):** of words only (A), tonight's curve on every
card (B) and a year strip (C), the owner chose C, and of three compass readings the path
across the window, not the direction now (that goes in the chart).

## Design

### Settings (PR 1)

Four values in `data/config.json`, no environment overrides, returned by `GET /api/config`
and accepted by `PUT` like the other fields (builder's names; suggested):

| Key | Meaning | Range | Default |
|---|---|---|---|
| `observer_latitude` | degrees, north positive | −90…90 | unset |
| `observer_longitude` | degrees, east positive | −180…180 | unset |
| `observer_min_altitude` | degrees | 0…89, whole | 30 |
| `observer_min_minutes` | minutes | 1…720, whole | 30 |

The feature is on when latitude and longitude are both set. One without the other is refused
in plain language. Clearing both switches it off.

Config page: a panel of its own (my call: "Observing site", after Catalogues), in the page's
settled patterns (`.field` rhythm, the unsaved-changes bar names the panel). Latitude and
longitude as decimal degrees in two fields, a **Use this device's location** button
(`navigator.geolocation`, filled in rounded to two decimals, about 1 km; a refusal or failure
is said in plain language beside the button and changes nothing), a **Clear** way back to
unset, the altitude in degrees and the time in minutes. A line under the panel's heading says
what it is for and that visitors never see it.

No public response gains a field. A test pins that the public catalogue routes, the gallery
routes and `/api/health` do not carry the four keys.

### The maths (PR 2)

One module (suggested `frontend/src/sky.ts`), pure functions, no React:

- Altitude and azimuth of a fixed RA/Dec at an instant and a site (Greenwich sidereal time,
  hour angle, the usual two formulas).
- The Sun's altitude from a low-precision solar position.
- Catalogue positions are J2000; they are precessed to the date before use (my call, after
  the builder check: unprecessed they are 0.38° off, which is within the altitude target but
  can put a slow crossing ten minutes out). No refraction, no nutation, no aberration.
  Target accuracy against the real, airless sky: altitude within 0.5°, a crossing time
  within 3 minutes. Tests replay reference values from an independent source (JPL
  Horizons, Stellarium or astropy run once by hand, refraction off), kept as a fixture that
  names its source;
  cases include a southern site, a site east and west of Greenwich, a circumpolar object and
  one that never rises.

Definitions, all mine and agreed in outline by the owner:

- **Dark:** the Sun more than 18° below the horizon.
- **Tonight:** the dark stretch that contains now, or else the next one to begin. A site and
  date with no dark stretch (high latitudes in summer) has no tonight: nothing qualifies.
- **What is left of tonight** (the owner's choice): before the dark stretch begins, all of
  it; once it has begun, from now to its end. An object whose time has passed no longer
  counts.
- **Window:** the longest unbroken stretch inside what is left of tonight during which the
  object is at or above the minimum altitude. The object **qualifies** when the window is at
  least the minimum time. For a month's 15th the whole dark stretch is used.
- **Peak:** the highest altitude inside the window, in whole degrees.
- **Path:** the 16-point compass direction at the window's start, at the peak and at its
  end, joined by arrows; neighbours that are the same are merged ("S → WSW" when the window
  opens at the peak).
- **A month is lit** when the object would qualify on the night that begins on the 15th of
  that month, this year.
- **Never from here:** the object's greatest possible altitude, 90° − |latitude − Dec|, is
  below the minimum.

How the night is sampled, and how crossings are refined, is the builder's. Results per
catalogue are computed once per load and settings, not per render; tonight is worked out
again every few minutes while the page is open and in view, when it comes back into view,
and when the dark stretch it was computed for has ended, so cards lose the mark as the night
goes on.

### The card (PR 2)

Owner only, site set. Under the existing three lines of text, on photographed cards, gaps and
"In frame, label off" cards alike:

```
┌ Tonight ─────────────┐   gold outline (--accent) on the frame, pill top-left
│        M 42          │
└──────────────────────┘
M 42 · Orion Nebula
Nebula · Ori · mag 4.0
19:10–03:20 · peak 47°     accent colour; only when it qualifies tonight
ESE → S → WSW              accent colour; only when it qualifies tonight
J F M A M J J A S O N D    lit months filled, this month outlined
```

- Times are the browser's time zone and locale, hours and minutes. A window already under
  way starts at "now" ("now–03:20"), and its path starts from where the object is now.
- An object that qualifies in no month but is not "never from here" shows the strip with
  nothing lit. A "never from here" object shows one muted line, "Never above 30° from here",
  and no strip.
- The strip, the pill and the outline each have a text equivalent for a screen reader
  ("Best November to February", "Up tonight"); lit is not said by colour alone (the lit
  cells differ in weight or fill as well).
- Two columns on a phone make a card about 160 px wide: the two accent lines may wrap, the
  strip must not.
- The mockups the owner chose from are in `.superpowers/brainstorm/` (not committed); the
  sketch above is the record.

### The Tonight chip (PR 2)

A fourth chip, **Tonight**, beside All / Photographed / Missing but a switch of its own: it
narrows whichever of the three is chosen, so Missing + Tonight is the shooting list. In the
URL as its own parameter (suggested `?tonight=1`), kept when the catalogue is changed like
`show`. Drawn only for the owner with a site set; the parameter is ignored otherwise. A
choice that leaves nothing says "Nothing qualifies tonight."

The picker's tiles and counts are unchanged.

### The chart (PR 3)

A small button on each card (owner, site set, not on "never from here") opens a dialog, in
the page, over a dimmed window, behaving as `LeaveDialog` does for focus, Escape, a click
outside and the focus going back to the button. Photographed cards are one big link today; a
button cannot sit inside a link, so the card's markup changes (builder's call how) without
changing what a click on the picture or the text does.

In the dialog: the designation and name; a hand-drawn SVG (no chart library) of tonight from
a little before dusk to a little after dawn, with twilight shaded, the altitude curve, the
minimum as a dashed line, the window marked, and a **now** line while now is on the chart; a
line "Now: alt 38°, az 131° (SE)", refreshed each minute, or "Below the horizon"; the
window, peak and path as on the card, or "Does not qualify tonight" with the reason in a few
words (too low, too short, already over, no darkness); the best months in words. The curve
is always the whole night, whatever is left of it. With no tonight (no dark
stretch) the chart says so in place of the curve.

## SPEC and docs

- SPEC § 5.6 gains the card lines, the chip and the chart; § 7 the four keys beside the other
  config keys; § 8 the config fields.
- `docs/INSTALL.md`'s settings table gains the four keys, and a sentence that the position
  stays with the owner.
- `make screenshots` is not changed by this work (a README picture can be its own issue).

## Left to the builder

Names of keys, files, CSS classes and the URL parameter; night sampling and caching; the
card's markup change for the button; the chart's exact drawing; test layout. Component tests
follow the repo's convention; the e2e suite gets one pass through set site → pill on a card →
Tonight chip → chart, with the clock fixed.

## PRs

1. Settings: config keys, API, Config panel, the no-leak test, SPEC § 7 and § 8, INSTALL.
2. Maths module with its reference tests; card lines, pill, strip; Tonight chip; SPEC § 5.6.
3. Chart dialog and the card's button.
