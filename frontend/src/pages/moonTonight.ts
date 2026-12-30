import { DARK_SUN_ALTITUDE, moonLit, moonSeparation, moonUp, sunAltitude, type Night, type Site, type SkyWindow, type Stretch } from '../sky'

/** The Moon on the Catalogues page (#458, SPEC § 5.6): what it does tonight at the owner's
 *  site, and what that means for one target. The page says so and decides nothing: Tonight's
 *  rule never looks at any of this. Two numbers draw the line for the mark, and they are not
 *  settings. */

/** A target is marked only when more than this much of the Moon is lit… */
export const MOON_MIN_LIT = 0.25
/** …and the Moon is nearer to it than this, in degrees. */
export const MOON_MAX_SEPARATION = 60

/** Tonight's Moon at a site: how much of it is lit, what is left of the dark stretch (null
 *  where the sky does not get dark, or the night is as good as over), whether that night has
 *  already begun, and the stretches of what is left during which the Moon is up. The lit
 *  fraction is the night's own, read in the middle of what is left of it: the page is often
 *  read by day, hours before, when the Moon is a few per cent off what it will be. */
export interface MoonNight {
  lit: number
  /** The instant the Moon is described at: the middle of what is left of the night, or now
   *  where there is none. Its phase in words is read at the same instant as its lit part. */
  at: Date
  rest: Stretch | null
  underWay: boolean
  /** The dark stretch ends in a dawn. Not so where it is dark for days (#501): its end is
   *  then only where the search for one stopped, a day on, and nothing is "until dawn". */
  dawns: boolean
  up: Stretch[]
}

/** A night with less than this left is over, for the Moon: nothing is said about its last
 *  seconds. The night's end is found to the second, so a reading in its last second can find
 *  none of it left at all, and a Moon that is up would be called down. */
const LEAST_REST_MS = 60_000
/** How long after a night's end the Sun is looked at, to tell a dawn from a search that stopped. */
const AFTER_DAWN_MS = 5 * 60_000

/** Worked out once per site and reading of the clock: `moonUp` samples the whole night. */
export function moonNight(site: Site, night: Night | null, now: Date): MoonNight {
  const from = night === null ? Number.NaN : Math.max(night.start.getTime(), now.getTime())
  if (night === null || !(night.end.getTime() - from >= LEAST_REST_MS)) return { lit: moonLit(now), at: now, rest: null, underWay: false, dawns: false, up: [] }
  const rest = { start: new Date(from), end: night.end }
  const at = middle(from, night.end.getTime())
  // The night's end is found to the second: a little after it the Sun is past the line, or
  // the end was no dawn.
  const dawns = sunAltitude(site, new Date(night.end.getTime() + AFTER_DAWN_MS)) >= DARK_SUN_ALTITUDE
  return { lit: moonLit(at), at, rest, underWay: now.getTime() > night.start.getTime(), dawns, up: moonUp(site, rest.start, rest.end) }
}

const middle = (from: number, to: number) => new Date((from + to) / 2)

/** What the Moon does over what is left of the night: it sets, it rises, or it is up or down
 *  throughout. */
export type MoonEvent = { kind: 'sets' | 'rises'; at: Date } | { kind: 'up' } | { kind: 'down' }

/** The first thing the Moon does in `moon.rest`; null where there is no dark stretch. */
export function moonEvent(moon: MoonNight): MoonEvent | null {
  if (moon.rest === null) return null
  const first = moon.up[0]
  if (first === undefined) return { kind: 'down' }
  if (first.start.getTime() > moon.rest.start.getTime()) return { kind: 'rises', at: first.start }
  if (first.end.getTime() < moon.rest.end.getTime()) return { kind: 'sets', at: first.end }
  return { kind: 'up' }
}

/** The Moon and one target tonight: how far apart, in whole degrees, and whether the card is
 *  marked. */
export interface EntryMoon {
  separation: number
  marked: boolean
}

/** How far the Moon is from a J2000 position tonight, and whether that marks it; null where
 *  there is no dark stretch, or for a position that is not a number. The distance is one
 *  reading (the Moon moves half a degree an hour against the stars), taken:
 *  - with a window, in the middle of the first stretch the Moon is up in what is left of it,
 *    and only then can the target be marked;
 *  - with a window the Moon is down for, in the middle of what is left of the window;
 *  - with no window, in the middle of what is left of the night. */
export function entryMoon(ra: number, dec: number, site: Site, moon: MoonNight, window: SkyWindow | null, now: Date): EntryMoon | null {
  if (moon.rest === null) return null
  let at = middle(moon.rest.start.getTime(), moon.rest.end.getTime())
  let moonIsUp = false
  if (window !== null) {
    const from = Math.max(window.start.getTime(), now.getTime())
    const to = window.end.getTime()
    at = middle(from, to)
    for (const stretch of moon.up) {
      const start = Math.max(stretch.start.getTime(), from)
      const end = Math.min(stretch.end.getTime(), to)
      if (end > start) {
        at = middle(start, end)
        moonIsUp = true
        break
      }
    }
  }
  const apart = moonSeparation(ra, dec, site, at)
  if (!Number.isFinite(apart)) return null
  // On the numbers as they are printed, so that the page never shows a mark beside "25% lit"
  // or a pill that reads "Moon 60°".
  const separation = Math.round(apart)
  return { separation, marked: moonIsUp && Math.round(moon.lit * 100) > MOON_MIN_LIT * 100 && separation < MOON_MAX_SEPARATION }
}
