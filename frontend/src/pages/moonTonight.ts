import { moonLit, moonSeparation, moonUp, type Night, type Site, type SkyWindow, type Stretch } from '../sky'

/** The Moon on the Catalogues page (#458, SPEC § 5.6): what it does tonight at the owner's
 *  site, and what that means for one target. The page says so and decides nothing: Tonight's
 *  rule never looks at any of this. Two numbers draw the line for the mark, and they are not
 *  settings. */

/** A target is marked only when more than this much of the Moon is lit… */
export const MOON_MIN_LIT = 0.25
/** …and the Moon is nearer to it than this, in degrees. */
export const MOON_MAX_SEPARATION = 60

/** Tonight's Moon at a site: how much of it is lit at the moment it was worked out, what is
 *  left of the dark stretch (null where the sky does not get dark), and the stretches of
 *  that during which the Moon is up. */
export interface MoonNight {
  lit: number
  rest: Stretch | null
  up: Stretch[]
}

/** Worked out once per site and reading of the clock: `moonUp` samples the whole night. */
export function moonNight(site: Site, night: Night | null, now: Date): MoonNight {
  const lit = moonLit(now)
  if (night === null) return { lit, rest: null, up: [] }
  const rest = { start: new Date(Math.max(night.start.getTime(), now.getTime())), end: night.end }
  return { lit, rest, up: moonUp(site, rest.start, rest.end) }
}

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

const middle = (from: number, to: number) => new Date((from + to) / 2)

/** How far the Moon is from a J2000 position tonight, and whether that marks it; null where
 *  there is no dark stretch. The distance is one reading (the Moon moves half a degree an
 *  hour against the stars), taken:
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
  return { separation: Math.round(apart), marked: moonIsUp && moon.lit > MOON_MIN_LIT && apart < MOON_MAX_SEPARATION }
}
