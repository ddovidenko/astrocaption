/** Where the catalogues' objects are in the owner's sky (#444, SPEC § 5.6). Pure functions of a
 *  position, a site and an instant; nothing here knows about React or the page.
 *
 *  The model is the real sky without air, kept simple: catalogue positions (J2000) are precessed
 *  to the date, and that is all. No refraction, nutation or aberration. It is pinned against
 *  astropy's full chain in `tests/fixtures/sky/vectors.json` (`make sky-vectors`): altitude
 *  within half a degree, a crossing time within three minutes. Angles are degrees throughout.
 *
 *  The Moon (#458) is here as well, from the Astronomical Almanac's low-precision series and
 *  moved to where the site sees it: its position within 0.4° of astropy's, its lit
 *  fraction within 0.005, a rise or set within three minutes at mid-latitudes. Its horizon is the
 *  one place air is allowed for (`MOON_HORIZON`). */

/** An observing site; north and east are positive. */
export interface Site {
  latitude: number
  longitude: number
}

/** A direction in the site's sky. Azimuth runs from north through east, 0 ≤ azimuth < 360. */
export interface Horizontal {
  altitude: number
  azimuth: number
}

const RAD = Math.PI / 180
const sin = (deg: number) => Math.sin(deg * RAD)
const cos = (deg: number) => Math.cos(deg * RAD)
const asin = (x: number) => Math.asin(Math.max(-1, Math.min(1, x))) / RAD
const atan2 = (y: number, x: number) => Math.atan2(y, x) / RAD
/** An angle folded into 0…360. */
const turn = (deg: number) => ((deg % 360) + 360) % 360

const J2000 = 2451545
/** Days since J2000.0, from an instant in milliseconds. UTC is read as UT1; they are never a second apart. */
const daysSinceJ2000 = (ms: number) => ms / 86_400_000 + 2440587.5 - J2000

/** Greenwich mean sidereal time, as an angle. */
function siderealTime(ms: number): number {
  const d = daysSinceJ2000(ms)
  const t = d / 36525
  return turn(280.46061837 + 360.98564736629 * d + 0.000387933 * t * t - (t * t * t) / 38_710_000)
}

/** A J2000 position precessed to `at`: the rigorous rotation (Meeus, ch. 21), which holds near
 *  the poles where the linear shortcut does not. */
export function precess(ra: number, dec: number, at: Date): { ra: number; dec: number } {
  const t = daysSinceJ2000(at.getTime()) / 36525
  const zeta = (2306.2181 * t + 0.30188 * t * t + 0.017998 * t * t * t) / 3600
  const z = (2306.2181 * t + 1.09468 * t * t + 0.018203 * t * t * t) / 3600
  const theta = (2004.3109 * t - 0.42665 * t * t - 0.041833 * t * t * t) / 3600
  const a = cos(dec) * sin(ra + zeta)
  const b = cos(theta) * cos(dec) * cos(ra + zeta) - sin(theta) * sin(dec)
  const c = sin(theta) * cos(dec) * cos(ra + zeta) + cos(theta) * sin(dec)
  return { ra: turn(atan2(a, b) + z), dec: asin(c) }
}

/** Where a position of the date is, from `site` at `at`. */
export function horizontal(ra: number, dec: number, site: Site, at: Date): Horizontal {
  const hourAngle = siderealTime(at.getTime()) + site.longitude - ra
  const altitude = asin(sin(site.latitude) * sin(dec) + cos(site.latitude) * cos(dec) * cos(hourAngle))
  const azimuth = atan2(-cos(dec) * sin(hourAngle), sin(dec) * cos(site.latitude) - cos(dec) * cos(hourAngle) * sin(site.latitude))
  return { altitude, azimuth: turn(azimuth) }
}

/** The Sun's altitude: the Astronomical Almanac's low-precision position, good to a hundredth of
 *  a degree for decades either side of 2000, which is far inside what dusk needs. */
export function sunAltitude(site: Site, at: Date): number {
  const d = daysSinceJ2000(at.getTime())
  const longitude = sunLongitude(d)
  const obliquity = obliquityAt(d)
  const ra = atan2(cos(obliquity) * sin(longitude), cos(longitude))
  const dec = asin(sin(obliquity) * sin(longitude))
  return horizontal(ra, dec, site, at).altitude
}

/** The Sun's ecliptic longitude, `d` days from J2000 (the same Almanac series). */
function sunLongitude(d: number): number {
  const meanAnomaly = 357.528 + 0.9856003 * d
  return 280.46 + 0.9856474 * d + 1.915 * sin(meanAnomaly) + 0.02 * sin(2 * meanAnomaly)
}

/** The tilt of the Earth's axis to the ecliptic, `d` days from J2000. */
const obliquityAt = (d: number) => 23.439 - 0.0000004 * d

/** A position of the date on the sky: right ascension and declination. */
export interface Equatorial {
  ra: number
  dec: number
}

/** The Moon's horizon (#458): its centre this far below the mathematical one, the almanac's
 *  allowance for refraction and the Moon's half-width. The one place this module allows for
 *  air: the Moon's rise and set are printed, and are read against published ones. */
export const MOON_HORIZON = -0.8

/** The Moon from the Earth's centre: ecliptic longitude and latitude, and its horizontal
 *  parallax (the angle the Earth's radius fills, seen from it). The Astronomical Almanac's
 *  low-precision series: about 0.3° in longitude and 0.2° in latitude, pinned against astropy
 *  in `tests/fixtures/sky/vectors.json` to half a degree on the sky. */
function moonEcliptic(d: number): { longitude: number; latitude: number; parallax: number } {
  const t = d / 36525
  const longitude =
    218.32 +
    481267.881 * t +
    6.29 * sin(135.0 + 477198.87 * t) -
    1.27 * sin(259.3 - 413335.36 * t) +
    0.66 * sin(235.7 + 890534.22 * t) +
    0.21 * sin(269.9 + 954397.74 * t) -
    0.19 * sin(357.5 + 35999.05 * t) -
    0.11 * sin(186.5 + 966404.03 * t)
  const latitude =
    5.13 * sin(93.3 + 483202.02 * t) + 0.28 * sin(228.2 + 960400.89 * t) - 0.28 * sin(318.3 + 6003.15 * t) - 0.17 * sin(217.6 - 407332.21 * t)
  const parallax =
    0.9508 +
    0.0518 * cos(135.0 + 477198.87 * t) +
    0.0095 * cos(259.3 - 413335.36 * t) +
    0.0078 * cos(235.7 + 890534.22 * t) +
    0.0028 * cos(269.9 + 954397.74 * t)
  return { longitude, latitude, parallax }
}

/** Where the Moon is on the sky from `site` at `at`, of the date: not from the Earth's centre
 *  but from the site on its surface (a round Earth, sea level), which moves the Moon by up to
 *  a degree. */
export function moonPosition(site: Site, at: Date): Equatorial {
  const ms = at.getTime()
  const d = daysSinceJ2000(ms)
  const { longitude, latitude, parallax } = moonEcliptic(d)
  const obliquity = obliquityAt(d)
  // The Moon from the centre, in Earth radii, on the equator's axes.
  const far = 1 / sin(parallax)
  const x = far * cos(latitude) * cos(longitude)
  const y = far * (cos(obliquity) * cos(latitude) * sin(longitude) - sin(obliquity) * sin(latitude))
  const z = far * (sin(obliquity) * cos(latitude) * sin(longitude) + cos(obliquity) * sin(latitude))
  // Less where the site is: one radius out, towards its zenith.
  const overhead = siderealTime(ms) + site.longitude
  const dx = x - cos(site.latitude) * cos(overhead)
  const dy = y - cos(site.latitude) * sin(overhead)
  const dz = z - sin(site.latitude)
  return { ra: turn(atan2(dy, dx)), dec: atan2(dz, Math.hypot(dx, dy)) }
}

/** Where the Moon is in the site's sky. */
export function moonHorizontal(site: Site, at: Date): Horizontal {
  const moon = moonPosition(site, at)
  return horizontal(moon.ra, moon.dec, site, at)
}

/** How much of the Moon's disc is lit, 0 (new) to 1 (full): from its angle to the Sun, seen
 *  from the Earth's centre. The Sun is taken as infinitely far, which is within a quarter of a
 *  per cent. */
export function moonLit(at: Date): number {
  const d = daysSinceJ2000(at.getTime())
  const moon = moonEcliptic(d)
  return (1 - cos(moon.latitude) * cos(moon.longitude - sunLongitude(d))) / 2
}

/** The new and full Moons either side of an instant, and whether the Moon is waxing at it. */
export interface MoonPhases {
  waxing: boolean
  lastNew: Date
  nextNew: Date
  lastFull: Date
  nextFull: Date
}

/** How far east of the Sun the Moon is along the ecliptic, 0…360: 0 at new, 180 at full. */
function elongation(ms: number): number {
  const d = daysSinceJ2000(ms)
  return turn(moonEcliptic(d).longitude - sunLongitude(d))
}

/** The instant nearest `from`, going `direction`, at which the Moon's elongation passes
 *  `target` (0 for new, 180 for full), to the minute; not a number where `from` is not. The
 *  elongation grows by about 12° a day, so six-hour steps cannot step over a passing. */
function phaseAt(from: number, direction: 1 | -1, target: number): Date {
  if (!Number.isFinite(from)) return new Date(Number.NaN)
  // Past the target by this much, folded to −180…180: it goes from negative to positive as
  // the Moon passes it.
  const past = (ms: number) => ((((elongation(ms) - target + 180) % 360) + 360) % 360) - 180
  const step = 6 * 60 * MINUTE
  let at = from
  // A lunation and a little: there is always one passing in it.
  for (let i = 0; i < 124; i += 1) {
    const next = at + direction * step
    const [early, late] = direction === 1 ? [at, next] : [next, at]
    const [before, after] = [past(early), past(late)]
    if (before < 0 && after >= 0 && after - before < 90) {
      let [low, high] = [early, late]
      while (high - low > MINUTE) {
        const middle = (low + high) / 2
        if (past(middle) < 0) low = middle
        else high = middle
      }
      return new Date(high)
    }
    at = next
  }
  return new Date(Number.NaN)
}

/** The new and full Moons before and after `at` (#458), each within half an hour of the true
 *  one (the low-precision series is good to a third of a degree, which the Moon gains on the
 *  Sun in about that), and whether the Moon is waxing: east of the Sun by less than half a turn. */
export function moonPhases(at: Date): MoonPhases {
  const ms = at.getTime()
  return {
    waxing: elongation(ms) < 180,
    lastNew: phaseAt(ms, -1, 0),
    nextNew: phaseAt(ms, 1, 0),
    lastFull: phaseAt(ms, -1, 180),
    nextFull: phaseAt(ms, 1, 180),
  }
}

/** The angle between two positions on the sky, 0…180. By the cross and dot products of their
 *  directions: steady at 0 and at 180, where an arc cosine is not. */
export function separation(a: Equatorial, b: Equatorial): number {
  const [ax, ay, az] = [cos(a.dec) * cos(a.ra), cos(a.dec) * sin(a.ra), sin(a.dec)]
  const [bx, by, bz] = [cos(b.dec) * cos(b.ra), cos(b.dec) * sin(b.ra), sin(b.dec)]
  const cross = Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx)
  return atan2(cross, ax * bx + ay * by + az * bz)
}

/** How far the Moon is from a J2000 position, as seen from `site` at `at`. */
export function moonSeparation(ra: number, dec: number, site: Site, at: Date): number {
  return separation(precess(ra, dec, at), moonPosition(site, at))
}

/** The owner's rule: how high, in degrees, and for how many minutes. */
export interface Rule {
  minAltitude: number
  minMinutes: number
}

/** A dark stretch: the Sun more than 18° below the horizon from `start` to `end`. */
export interface Night {
  start: Date
  end: Date
}

/** The longest stretch an object spends at or above the minimum altitude. `peak` is its highest
 *  altitude in the stretch, in whole degrees; `path` the compass points at its start, its peak
 *  and its end, with equal neighbours merged, so one to three of them. */
export interface SkyWindow {
  start: Date
  end: Date
  peak: number
  path: string[]
}

/** Astronomical night: the Sun at least this far below the horizon. */
export const DARK_SUN_ALTITUDE = -18

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** How finely a night and a window are sampled; crossings are refined between samples. */
const STEP = 2 * MINUTE

/** The instant between `inside` and `outside` (two instants a step apart, either order) where
 *  `holds` stops being true, to the second. */
function edge(inside: number, outside: number, holds: (ms: number) => boolean): number {
  while (Math.abs(outside - inside) > 1000) {
    const middle = (inside + outside) / 2
    if (holds(middle)) inside = middle
    else outside = middle
  }
  return inside
}

/** From an instant where `holds` is true, the last instant it still is going `direction`
 *  (+1 forward, −1 back), searched no further than `limit`. The test for the limit is written
 *  so that an instant that is not a number ends the search too. */
function lastWhile(from: number, direction: 1 | -1, limit: number, holds: (ms: number) => boolean): number {
  let at = from
  for (;;) {
    const next = at + direction * STEP
    if (!((next - limit) * direction <= 0)) return limit
    if (!holds(next)) return edge(at, next, holds)
    at = next
  }
}

/** The dark stretch that contains `now`, or else the next to begin within 24 hours; null when
 *  there is none (high latitudes in summer). Where it is dark for days, each end is capped 24
 *  hours from where its search began. */
export function tonight(site: Site, now: Date): Night | null {
  const at = now.getTime()
  const dark = (ms: number) => sunAltitude(site, new Date(ms)) < DARK_SUN_ALTITUDE
  if (dark(at)) {
    return { start: new Date(lastWhile(at, -1, at - DAY, dark)), end: new Date(lastWhile(at, 1, at + DAY, dark)) }
  }
  const light = (ms: number) => !dark(ms)
  const lastLight = lastWhile(at, 1, at + DAY, light)
  if (!(lastLight < at + DAY)) return null // light all day, or an instant that is not a number
  // `lastLight` is within a second of dusk; the stretch begins there.
  const start = lastLight + 1000
  if (!dark(start)) return null
  return { start: new Date(start), end: new Date(lastWhile(start, 1, start + DAY, dark)) }
}

/** The dark stretch that begins on the evening of the 15th of `month` (0 is January) of `year`
 *  at the site: the one that follows the site's own mean noon that day. */
export function nightOfMonth(site: Site, year: number, month: number): Night | null {
  const noon = Date.UTC(year, month, 15, 12) - (site.longitude / 15) * 60 * MINUTE
  return tonight(site, new Date(noon))
}

const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']

/** The nearest of the sixteen compass points. */
export function compass16(azimuth: number): string {
  return POINTS[Math.round(turn(azimuth) / 22.5) % 16]!
}

/** A stretch above the minimum as it is found: its ends, and when and how high it peaked. */
interface Run {
  start: number
  end: number
  peakAt: number
  peak: number
}

/** The longest stretch in [from, to] during which a J2000 position is at or above
 *  `minAltitude`; null when it never is, or the span is empty. */
export function longestWindow(ra: number, dec: number, site: Site, minAltitude: number, from: Date, to: Date): SkyWindow | null {
  const first = from.getTime()
  const last = to.getTime()
  if (!(last > first)) return null // empty, backwards, or not a number
  // Precession over one night is nothing: once, for the span's start.
  const now = precess(ra, dec, from)
  // The altitude alone, with everything that does not change over the night worked out once:
  // this is asked for every two minutes of every night of every entry of a catalogue.
  const high = sin(site.latitude) * sin(now.dec)
  const wide = cos(site.latitude) * cos(now.dec)
  const altitudeAt = (ms: number) => asin(high + wide * cos(siderealTime(ms) + site.longitude - now.ra))
  const up = (ms: number) => altitudeAt(ms) >= minAltitude

  const runs: Run[] = []
  let open: Omit<Run, 'end'> | null = null
  let before = first
  for (let at = first; ; at = Math.min(at + STEP, last)) {
    const altitude = altitudeAt(at)
    if (altitude >= minAltitude) {
      if (open === null) open = { start: at === first ? first : edge(at, before, up), peakAt: at, peak: altitude }
      else if (altitude > open.peak) [open.peakAt, open.peak] = [at, altitude]
    } else if (open !== null) {
      runs.push({ ...open, end: edge(before, at, up) })
      open = null
    }
    before = at
    if (at === last) break
  }
  if (open !== null) runs.push({ ...open, end: last })
  if (runs.length === 0) return null
  // The first of equal ones.
  const found = runs.reduce((longest, run) => (run.end - run.start > longest.end - longest.start ? run : longest))
  const path = [found.start, found.peakAt, found.end].map((ms) => compass16(horizontal(now.ra, now.dec, site, new Date(ms)).azimuth))
  return {
    start: new Date(found.start),
    end: new Date(found.end),
    peak: Math.round(found.peak),
    path: path.filter((point, i) => i === 0 || point !== path[i - 1]),
  }
}

/** Degrees the sky turns in a millisecond. */
const SIDEREAL_RATE = 360.98564736629 / DAY

/** The first instant in [from, to] at which a J2000 position crosses the meridian at its
 *  highest (its upper transit, hour angle zero), to the second; null when it does not in
 *  that span, or the span is backwards or not a number. */
export function transitIn(ra: number, dec: number, site: Site, from: Date, to: Date): Date | null {
  const first = from.getTime()
  const last = to.getTime()
  if (!(last >= first)) return null
  const now = precess(ra, dec, from)
  /** West of the meridian is positive: −180…180. */
  const hourAngle = (ms: number) => {
    const folded = turn(siderealTime(ms) + site.longitude - now.ra)
    return folded > 180 ? folded - 360 : folded
  }
  // The sky turns at an all but constant rate: one step to the crossing, and one to correct it.
  let at = first + turn(-hourAngle(first)) / SIDEREAL_RATE
  at -= hourAngle(at) / SIDEREAL_RATE
  return at >= first && at <= last ? new Date(Math.round(at)) : null
}

/** One object over the whole of a night (#509), for the card's small arc: the stretch at or
 *  above the minimum altitude that the card's window is the rest of, counted from where it
 *  began (or from dusk) and not from now; its altitude along that stretch, ends included; and
 *  when in it the object crosses the meridian, if it does. */
export interface NightArc {
  night: Night
  start: Date
  end: Date
  transit: Date | null
  curve: { at: number; altitude: number }[]
}

/** How many steps the arc's curve is sampled in. */
const ARC_STEPS = 16

/** The arc of a J2000 position over `night`, around `window`: the window the card states,
 *  which is what is left of the night. The arc is the whole of the stretch that window is the
 *  rest of, back to where the object came up to the minimum altitude or to dusk, so the two
 *  never speak of different stretches for an object that is up twice in a night. */
export function nightArc(ra: number, dec: number, site: Site, minAltitude: number, night: Night, window: { start: Date; end: Date }): NightArc {
  const now = precess(ra, dec, night.start)
  const up = (ms: number) => horizontal(now.ra, now.dec, site, new Date(ms)).altitude >= minAltitude
  const end = window.end.getTime()
  const from = window.start.getTime()
  const start = from > night.start.getTime() && up(from) ? lastWhile(from, -1, night.start.getTime(), up) : from
  const curve = Array.from({ length: ARC_STEPS + 1 }, (_, i) => {
    const at = start + ((end - start) * i) / ARC_STEPS
    return { at, altitude: horizontal(now.ra, now.dec, site, new Date(at)).altitude }
  })
  return { night, start: new Date(start), end: window.end, transit: transitIn(ra, dec, site, new Date(start), window.end), curve }
}

/** What is left of `night` at `now`: all of it before it begins, from now on once it has. */
const restOf = (night: Night, now: Date) => new Date(Math.max(night.start.getTime(), now.getTime()))
/** Whether a stretch lasts at least the rule's minimum time. */
const longEnough = (found: SkyWindow, rule: Rule) => found.end.getTime() - found.start.getTime() >= rule.minMinutes * MINUTE

/** The window in what is left of `night` at `now`, when that window is at least the rule's
 *  minimum time; null otherwise. */
export function windowTonight(ra: number, dec: number, site: Site, rule: Rule, night: Night, now: Date): SkyWindow | null {
  const found = longestWindow(ra, dec, site, rule.minAltitude, restOf(night, now), night.end)
  return found !== null && longEnough(found, rule) ? found : null
}

/** January first: whether a J2000 position meets the rule on each month's night, the whole
 *  dark stretch counted. `nights` are `nightOfMonth`'s twelve, worked out once for a catalogue. */
export function goodMonths(ra: number, dec: number, site: Site, rule: Rule, nights: (Night | null)[]): boolean[] {
  return nights.map((night) => night !== null && windowTonight(ra, dec, site, rule, night, night.start) !== null)
}

/** True when the object's highest possible altitude from the site is below the minimum. */
export function neverFromHere(dec: number, site: Site, minAltitude: number): boolean {
  return 90 - Math.abs(site.latitude - dec) < minAltitude
}

/** Why an object has no window in what is left of tonight. */
export type NoWindowReason = 'no-darkness' | 'too-low' | 'too-short' | 'ending' | 'over'

/** The window, or the reason there is none. */
export type Verdict = { window: SkyWindow; reason: null } | { window: null; reason: NoWindowReason }

/** Whether a J2000 position meets the rule in what is left of `night` at `now`, and if not,
 *  why: there is no dark stretch; it is never high enough in the whole of it; it is, but not for
 *  long enough; the whole night would have done, and in what is left it is still high enough at
 *  some point but no longer for long enough (`ending`); or it is not high enough again (`over`). */
export function verdictTonight(ra: number, dec: number, site: Site, rule: Rule, night: Night | null, now: Date): Verdict {
  if (night === null) return { window: null, reason: 'no-darkness' }
  const left = longestWindow(ra, dec, site, rule.minAltitude, restOf(night, now), night.end)
  if (left !== null && longEnough(left, rule)) return { window: left, reason: null }
  const whole = longestWindow(ra, dec, site, rule.minAltitude, night.start, night.end)
  if (whole === null) return { window: null, reason: 'too-low' }
  if (!longEnough(whole, rule)) return { window: null, reason: 'too-short' }
  return { window: null, reason: left !== null ? 'ending' : 'over' }
}

/** A stretch of time. */
export interface Stretch {
  start: Date
  end: Date
}

/** Every stretch of [from, to] during which the Moon is at or above its horizon
 *  (`MOON_HORIZON`) from `site`, in order, each edge to the second; one cut by the span starts
 *  or ends at the span's own edge. None for a span that is empty, backwards or not a number.
 *  Where the Moon skims the horizon (high latitudes) a rise or a set can be many minutes from
 *  a published one, or a short stretch missed: the position is good to a third of a degree. */
export function moonUp(site: Site, from: Date, to: Date): Stretch[] {
  const first = from.getTime()
  const last = to.getTime()
  if (!(last > first)) return []
  const up = (ms: number) => moonHorizontal(site, new Date(ms)).altitude >= MOON_HORIZON
  const stretches: Stretch[] = []
  let start: number | null = null
  let before = first
  for (let at = first; ; at = Math.min(at + STEP, last)) {
    if (up(at)) {
      if (start === null) start = at === first ? first : edge(at, before, up)
    } else if (start !== null) {
      stretches.push({ start: new Date(start), end: new Date(edge(before, at, up)) })
      start = null
    }
    before = at
    if (at === last) break
  }
  if (start !== null) stretches.push({ start: new Date(start), end: new Date(last) })
  return stretches
}

/** One sample of a night's chart: the object's altitude, the Sun's and the Moon's, at an instant. */
export interface CurvePoint {
  at: Date
  altitude: number
  sun: number
  moon: number
}

/** How far before and after the dark stretch its chart runs, and how finely it is sampled. */
export const CURVE_MARGIN_MS = 60 * MINUTE
export const CURVE_STEP_MS = 5 * MINUTE

/** A J2000 position's altitude across a whole night, from an hour before the dark stretch to an
 *  hour after it, with the Sun's beside it for the chart's shading and the Moon's for its curve. The last sample is exactly
 *  the end. Empty for a night that is backwards or not a number. */
export function nightCurve(ra: number, dec: number, site: Site, night: Night): CurvePoint[] {
  const first = night.start.getTime() - CURVE_MARGIN_MS
  const last = night.end.getTime() + CURVE_MARGIN_MS
  if (!(last > first)) return []
  const now = precess(ra, dec, night.start)
  const points: CurvePoint[] = []
  for (let ms = first; ; ms = Math.min(ms + CURVE_STEP_MS, last)) {
    const at = new Date(ms)
    points.push({ at, altitude: horizontal(now.ra, now.dec, site, at).altitude, sun: sunAltitude(site, at), moon: moonHorizontal(site, at).altitude })
    if (ms === last) break
  }
  return points
}
