# The Moon in the sky maths (#458, PR 1 of 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `frontend/src/sky.ts` can say where the Moon is from a site, how much of it is lit, how far it is from a target and when it is up, all pinned against astropy. Nothing visible changes.

**Architecture:** Pure functions beside `sunAltitude`, from the Astronomical Almanac's low-precision lunar series plus the topocentric correction. The astropy fixture (`tests/fixtures/sky/vectors.json`) gains two sections that `sky.test.ts` replays. No server code, no setting, no dependency.

**Tech Stack:** TypeScript (vitest), Python with astropy in the tool's own venv (`make sky-vectors`).

**Spec:** `docs/superpowers/specs/2026-12-29-moon-tonight-design.md` (sections "Maths" and "The fixture"). SPEC § 5.6 is not touched by this PR: nothing a reader sees changes.

## Global Constraints

- No new dependency, in the browser or in `backend/tools/sky-vectors.in`.
- astropy is never a project dependency; the generator runs only under `make sky-vectors`.
- Angles are degrees throughout `sky.ts`; instants are `Date`.
- "Above the horizon" for the Moon is its centre above **−0.8°** (`MOON_HORIZON`), here and for rise and set.
- Tolerances against the fixture: Moon altitude within 0.5°; azimuth within 0.5° on the sky (difference × cos altitude); lit fraction within 0.02; separation within 0.5°; rise and set within 5 minutes.
- The existing fixture sections (`positions`, `sun`, `nights`, `crossings`) must come out of the regenerated file unchanged, and the existing length assertions still hold.
- A function given an instant that is not a number returns NaN or an empty list; it never loops for ever.
- `make lint test` passes; conventional commits; stage by path.

## Review Focus

- **A span that is empty, backwards or NaN** given to `moonUp`: an empty list, at once. (Task 3 test.)
- **The Moon up for the whole span, or down for the whole span:** one stretch covering it, or none; no invented edge. (Task 3 test.)
- **A grazing Moon at high latitude (Tromso):** `moonUp` returns without error and its stretches lie inside the span, in order, not overlapping; no time tolerance is asserted there. (Task 3 test.)
- **Near the zenith (Quito, Sydney):** azimuth is compared on the sky, never as a bare number. (Task 2 test.)
- **`nightCurve` on a backwards night** still returns `[]`, and every point of a real night carries a finite `moon`. (Task 3 test.)

---

### Task 1: The fixture's Moon sections

**Files:**
- Modify: `backend/scripts/make_sky_vectors.py`
- Regenerate: `tests/fixtures/sky/vectors.json` (`make sky-vectors`)
- Test: `frontend/src/sky.test.ts` (the "has the fixture it expects" case)

**Interfaces:**
- Produces, in `vectors.json`:
  - `moon`: rows `{ site: {latitude, longitude}, site_name, at, altitude, azimuth, lit, separations: [{ name, ra, dec, separation }] }` for every site in `SITES` × `MOON_INSTANTS`. `MOON_INSTANTS` is the four `INSTANTS` plus eight more, 3 days 17 hours apart from `2026-12-20T02:00:00Z` (a whole lunation, at varied hours). `separations` covers `M 42`, `M 31` and `C 80`.
  - `moon_crossings`: rows `{ site, site_name, from, to, up: [{ start, end }] }` for the sites `Zurich`, `Seattle`, `Sydney`, `Quito` × the four `INSTANTS`, each span 24 h from the instant. `up` is every stretch in the span during which the Moon's altitude is at or above −0.8°, in order; a stretch cut by the span's edge starts or ends at that edge.

- [ ] **Step 1: Write the failing test.** In "has the fixture it expects" add:

```ts
expect(vectors.moon).toHaveLength(60)
expect(vectors.moon_crossings).toHaveLength(16)
expect(vectors.moon.every((v) => v.lit >= 0 && v.lit <= 1 && v.separations.length === 3)).toBe(true)
```

- [ ] **Step 2: Run it.** `cd frontend && npx vitest run src/sky.test.ts -t "has the fixture"`. Expected: FAIL (type error or undefined `moon`).

- [ ] **Step 3: Extend the generator.**
  - Moon direction: `get_body("moon", times, location(site)).transform_to(frame(site, times))` (topocentric, pressure 0); altitude and azimuth rounded to 4 places.
  - Separation: the object's `SkyCoord(..., frame="icrs").transform_to(frame(site, now))` `.separation(...)` the Moon's AltAz, so both are directions from the site; rounded to 4 places.
  - Lit fraction, geocentric (astropy has no function for it): `sun = get_sun(t)`, `moon = get_body("moon", t)`; elongation `psi = sun.separation(moon)`; phase angle `i = atan2(r_sun · sin psi, r_moon − r_sun · cos psi)`; `lit = (1 + cos i) / 2`; rounded to 4 places.
  - Crossings: the Moon's altitude on the existing 10-second `grid` over the span; stretches of `alt >= -0.8`.
  - Add both lists to the JSON and to the closing `print`. Update the module docstring (the Moon, its horizon, the tolerances).

- [ ] **Step 4: Regenerate and check nothing else moved.** `make sky-vectors`, then `git diff --stat tests/fixtures/sky/vectors.json` and a check that the four old sections are byte-identical apart from `generated`:

```bash
python3 - <<'EOF'
import json, subprocess
new = json.load(open('tests/fixtures/sky/vectors.json'))
old = json.loads(subprocess.check_output(['git', 'show', 'HEAD:tests/fixtures/sky/vectors.json']))
for k in ('positions', 'sun', 'nights', 'crossings'):
    assert new[k] == old[k], k
print('old sections unchanged')
EOF
```

Expected: `old sections unchanged`.

- [ ] **Step 5: Run the test.** Expected: PASS.

- [ ] **Step 6: Commit.** `git add backend/scripts/make_sky_vectors.py tests/fixtures/sky/vectors.json frontend/src/sky.test.ts` · `test: the Moon in the astropy fixture (#458)`

---

### Task 2: Where the Moon is, how lit, how far

**Files:**
- Modify: `frontend/src/sky.ts`
- Test: `frontend/src/sky.test.ts`

**Interfaces:**
- Consumes: `vectors.moon` (Task 1).
- Produces:
  - `export const MOON_HORIZON = -0.8`
  - `export function moonPosition(site: Site, at: Date): { ra: number; dec: number }` — topocentric, of date.
  - `export function moonHorizontal(site: Site, at: Date): Horizontal`
  - `export function moonLit(at: Date): number` — 0…1, geocentric.
  - `export function separation(a: { ra: number; dec: number }, b: { ra: number; dec: number }): number` — 0…180.
  - `export function moonSeparation(ra: number, dec: number, site: Site, at: Date): number` — a J2000 position, precessed to `at`, from the topocentric Moon.

- [ ] **Step 1: Write the failing tests.** A `describe('the Moon against astropy')`:

```ts
it.each(vectors.moon)('from $site_name at $at', (v) => {
  const at = new Date(v.at)
  const got = moonHorizontal(v.site, at)
  expect(Math.abs(got.altitude - v.altitude)).toBeLessThan(0.5)
  expect(Math.abs(angle(got.azimuth - v.azimuth)) * Math.cos(rad(v.altitude))).toBeLessThan(0.5)
  expect(Math.abs(moonLit(at) - v.lit)).toBeLessThan(0.02)
  for (const s of v.separations) expect(Math.abs(moonSeparation(s.ra, s.dec, v.site, at) - s.separation)).toBeLessThan(0.5)
})
```

and unit cases: `separation` of a position from itself is 0, from its antipode 180, of `(0,0)` and `(90,0)` is 90, and survives rounding (`separation(p, p)` is not NaN); `moonLit(new Date(NaN))` is NaN.

- [ ] **Step 2: Run them.** `npx vitest run src/sky.test.ts -t "Moon"`. Expected: FAIL (not exported).

- [ ] **Step 3: Implement.**
  - Lift the Sun's ecliptic longitude out of `sunAltitude` into a private `sunLongitude(d)`; `sunAltitude` must give the same numbers as before (its fixture test is the check).
  - The Moon's geocentric ecliptic longitude, latitude and horizontal parallax from the Astronomical Almanac's low-precision series (T in centuries from J2000):

```
λ = 218.32 + 481267.881 T + 6.29 sin(135.0 + 477198.87 T) − 1.27 sin(259.3 − 413335.36 T)
    + 0.66 sin(235.7 + 890534.22 T) + 0.21 sin(269.9 + 954397.74 T)
    − 0.19 sin(357.5 + 35999.05 T) − 0.11 sin(186.5 + 966404.03 T)
β = 5.13 sin(93.3 + 483202.02 T) + 0.28 sin(228.2 + 960400.89 T)
    − 0.28 sin(318.3 + 6003.15 T) − 0.17 sin(217.6 − 407332.21 T)
π = 0.9508 + 0.0518 cos(135.0 + 477198.87 T) + 0.0095 cos(259.3 − 413335.36 T)
    + 0.0078 cos(235.7 + 890534.22 T) + 0.0028 cos(269.9 + 954397.74 T)
```

  - Topocentric: the Moon's geocentric equatorial unit vector times `1 / sin π` Earth radii, minus the observer's vector `(cos φ cos θ, cos φ sin θ, sin φ)` with `θ` the local sidereal time (spherical Earth, sea level); the direction of the difference is the topocentric right ascension and declination.
  - `moonLit`: `(1 − cos ψ) / 2` with `cos ψ = cos β · cos(λ − λ_sun)`.
  - `separation`: by `atan2` of the cross and dot products (stable at 0 and 180), not a bare `acos`.

- [ ] **Step 4: Run all of `sky.test.ts`.** Expected: PASS, the Sun's rows included.

- [ ] **Step 5: Commit.** `feat: where the Moon is, how lit and how far, in the sky maths (#458)`

---

### Task 3: When the Moon is up, and the Moon on the night's curve

**Files:**
- Modify: `frontend/src/sky.ts`, and every `CurvePoint` literal in tests (`grep -rn "sun:" frontend/src --include=*.test.ts*`)
- Test: `frontend/src/sky.test.ts`

**Interfaces:**
- Consumes: `moonHorizontal`, `MOON_HORIZON` (Task 2); `vectors.moon_crossings` (Task 1); the private `edge` and `STEP`.
- Produces:
  - `export interface Stretch { start: Date; end: Date }`
  - `export function moonUp(site: Site, from: Date, to: Date): Stretch[]` — every stretch of `[from, to]` with the Moon at or above `MOON_HORIZON`, in order, edges to the second; `[]` for a span that is empty, backwards or not a number.
  - `CurvePoint` gains `moon: number` (the Moon's altitude at the sample), filled by `nightCurve`.

- [ ] **Step 1: Write the failing tests.**

```ts
it.each(vectors.moon_crossings)('the Moon is up from $site_name over the day from $from', (v) => {
  const got = moonUp(v.site, new Date(v.from), new Date(v.to))
  expect(got).toHaveLength(v.up.length)
  got.forEach((stretch, i) => {
    expect(Math.abs(stretch.start.getTime() - Date.parse(v.up[i]!.start))).toBeLessThan(5 * 60_000)
    expect(Math.abs(stretch.end.getTime() - Date.parse(v.up[i]!.end))).toBeLessThan(5 * 60_000)
  })
})
```

plus the Review Focus cases: empty, backwards and NaN spans give `[]`; a span the Moon is up throughout gives one stretch equal to the span, and down throughout gives none (pick both from `moon_crossings` rows or a one-hour span around a fixture instant with the Moon high or low); Tromso over 24 h from each `INSTANTS` entry returns stretches inside the span, ordered and disjoint; every point of `nightCurve` for a real night has a finite `moon` equal to `moonHorizontal(site, point.at).altitude`, and a backwards night still gives `[]`.

- [ ] **Step 2: Run them.** Expected: FAIL (not exported; `moon` missing).

- [ ] **Step 3: Implement** `moonUp` by sampling every `STEP` and refining each change with `edge`, as `longestWindow` does; add `moon` to `CurvePoint` and `nightCurve`; add `moon` to the test literals the type check now flags.

- [ ] **Step 4: Run** `make lint test`. Expected: PASS.

- [ ] **Step 5: Commit.** `feat: when the Moon is up, and its altitude on the night's curve (#458)`

---

### Task 4: Docs and the PR

**Files:**
- Modify: `docs/ARCHITECTURE.md` (the Moon beside the Sun in the sky maths paragraph), `CLAUDE.md` only if the `make sky-vectors` line needs the Moon named, the header comment of `frontend/src/sky.ts` (the Moon's series, its horizon, the tolerances).

- [ ] **Step 1:** Make the edits; `make lint test` once more. Expected: PASS.
- [ ] **Step 2: Commit.** `docs: the Moon in the sky maths (#458)`
- [ ] **Step 3:** Push, open the PR (`Part of #458`; nothing visible; what is pinned and to what tolerance), wait for CI. Stop for the owner: no merge without their go.
