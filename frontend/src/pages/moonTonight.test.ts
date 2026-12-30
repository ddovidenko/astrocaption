import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as skyModule from '../sky'
import { moonLit, moonPosition, moonSeparation, tonight, type SkyWindow, type Stretch } from '../sky'
import { entryMoon, moonEvent, moonNight, MOON_MAX_SEPARATION, MOON_MIN_LIT, type MoonNight } from './moonTonight'

// The real maths, watched: which instant a distance is read at is part of the rule.
vi.mock('../sky', async (importOriginal) => {
  const real = await importOriginal<typeof import('../sky')>()
  return { ...real, moonSeparation: vi.fn(real.moonSeparation) }
})

const zurich = { latitude: 47.37, longitude: 8.54 }
/** The tests' evening: dusk was at 17:34 UTC, the Moon rose at 20:13 and is up until 10:03 the
 *  next morning, some 80 % lit. */
const EVENING = new Date('2026-12-27T21:00:00Z')
const at = (iso: string) => new Date(iso)
const stretch = (start: string, end: string): Stretch => ({ start: at(start), end: at(end) })
const windowOf = (start: string, end: string): SkyWindow => ({ start: at(start), end: at(end), peak: 50, path: ['E', 'S', 'W'] })
const between = (a: Date, b: Date) => new Date((a.getTime() + b.getTime()) / 2)

describe('moonNight (#458)', () => {
  it('is what is left of the dark stretch, how lit the Moon is in the middle of it, and when it is up in it', () => {
    const night = tonight(zurich, EVENING)!
    const moon = moonNight(zurich, night, EVENING)
    expect(moon.rest).toEqual({ start: EVENING, end: night.end }) // the night has begun
    expect(moon.underWay).toBe(true)
    expect(moon.dawns).toBe(true)
    expect(moon.up).toEqual([{ start: EVENING, end: night.end }]) // up all that is left
    // The percentage is the night's, not this moment's: read by day it would be hours out.
    expect(moon.at).toEqual(between(EVENING, night.end))
    expect(moon.lit).toBe(moonLit(moon.at))
    expect(moon.lit).not.toBe(moonLit(EVENING))
  })

  it('before the night begins, what is left is all of it', () => {
    const afternoon = at('2026-12-27T13:00:00Z')
    const night = tonight(zurich, afternoon)!
    const moon = moonNight(zurich, night, afternoon)
    expect(moon.rest).toEqual({ start: night.start, end: night.end })
    expect(moon.underWay).toBe(false)
    expect(moon.at).toEqual(between(night.start, night.end))
    expect(moon.lit).toBe(moonLit(moon.at))
  })

  it('where it is dark for days the stretch ends a day on, and not in a dawn (#501)', () => {
    const pole = { latitude: 88, longitude: 0 }
    const night = tonight(pole, EVENING)!
    expect(night.end.getTime() - EVENING.getTime()).toBe(24 * 3_600_000)
    const moon = moonNight(pole, night, EVENING)
    expect(moon.underWay).toBe(true)
    expect(moon.dawns).toBe(false)
  })

  it('with no dark stretch there is still a lit fraction, read now, and nothing else', () => {
    const midsummer = at('2026-06-21T22:30:00Z')
    const moon = moonNight({ latitude: 69.65, longitude: 18.96 }, null, midsummer)
    expect(moon).toEqual({ lit: moonLit(midsummer), at: midsummer, rest: null, underWay: false, dawns: false, up: [] })
  })

  it('a night with under a minute left is over: nothing is said of a Moon in its last seconds', () => {
    const night = tonight(zurich, EVENING)!
    const lastSeconds = new Date(night.end.getTime() - 30_000)
    expect(moonNight(zurich, night, lastSeconds).rest).toBeNull()
    expect(moonNight(zurich, night, night.end).rest).toBeNull()
    expect(moonNight(zurich, night, new Date(night.end.getTime() - 90_000)).rest).not.toBeNull()
  })
})

describe('moonEvent', () => {
  const rest = stretch('2026-12-27T21:00:00Z', '2026-12-28T05:00:00Z')
  const night = (up: Stretch[]): MoonNight => ({ lit: 0.8, at: at('2026-12-28T01:00:00Z'), rest, underWay: true, dawns: true, up })

  it('up as the stretch begins and gone before it ends: it sets', () => {
    expect(moonEvent(night([stretch('2026-12-27T21:00:00Z', '2026-12-28T01:40:00Z')]))).toEqual({ kind: 'sets', at: at('2026-12-28T01:40:00Z') })
  })

  it('down as it begins: it rises', () => {
    expect(moonEvent(night([stretch('2026-12-27T23:20:00Z', '2026-12-28T05:00:00Z')]))).toEqual({ kind: 'rises', at: at('2026-12-27T23:20:00Z') })
  })

  it('up throughout, and down throughout', () => {
    expect(moonEvent(night([rest]))).toEqual({ kind: 'up' })
    expect(moonEvent(night([]))).toEqual({ kind: 'down' })
  })

  it('of two events, the first', () => {
    const twice = night([stretch('2026-12-27T21:00:00Z', '2026-12-27T22:00:00Z'), stretch('2026-12-28T03:00:00Z', '2026-12-28T05:00:00Z')])
    expect(moonEvent(twice)).toEqual({ kind: 'sets', at: at('2026-12-27T22:00:00Z') })
  })

  it('with no dark stretch there is nothing to say', () => {
    expect(moonEvent({ lit: 0.8, at: EVENING, rest: null, underWay: false, dawns: true, up: [] })).toBeNull()
  })
})

describe('entryMoon', () => {
  const night = tonight(zurich, EVENING)!
  const real = moonNight(zurich, night, EVENING)
  const window = windowOf('2026-12-27T22:00:00Z', '2026-12-28T02:00:00Z')
  const MID = at('2026-12-28T00:00:00Z')
  /** A target `degrees` from the Moon as the maths measures it at `when`, to a hundredth:
   *  south of the Moon by an offset found by halving. */
  const apartBy = (degrees: number, when: Date = MID) => {
    const moon = moonPosition(zurich, when)
    let [low, high] = [degrees - 3, degrees + 3]
    for (let i = 0; i < 40; i += 1) {
      const offset = (low + high) / 2
      if (moonSeparation(moon.ra, moon.dec - offset, zurich, when) < degrees) low = offset
      else high = offset
    }
    // Forgotten again: the only reading a test then sees is the one `entryMoon` makes.
    vi.mocked(skyModule.moonSeparation).mockClear()
    return { ra: moon.ra, dec: moon.dec - (low + high) / 2 }
  }
  /** The instant the distance was last read at. */
  const readAt = () => vi.mocked(skyModule.moonSeparation).mock.lastCall![3]
  // In braces: what a beforeEach returns is run as its clean-up, and mockClear returns the mock.
  beforeEach(() => {
    vi.mocked(skyModule.moonSeparation).mockClear()
  })

  it('reads the distance in the middle of the window when the Moon is up for all of it, in whole degrees', () => {
    const target = apartBy(30)
    const got = entryMoon(target.ra, target.dec, zurich, real, window, EVENING)!
    expect(readAt()).toEqual(MID)
    expect(got).toEqual({ separation: 30, marked: true })
  })

  it('a quarter lit as printed is not marked; 26 % is', () => {
    const target = apartBy(30)
    const lit = (value: number) => entryMoon(target.ra, target.dec, zurich, { ...real, lit: value }, window, EVENING)!.marked
    expect(lit(MOON_MIN_LIT)).toBe(false)
    expect(lit(0.254)).toBe(false) // prints "25% lit"
    expect(lit(0.255)).toBe(true) // prints "26% lit"
  })

  it('60° as printed is not marked; 59° is: no pill ever reads "Moon 60°"', () => {
    const on = (degrees: number) => {
      const target = apartBy(degrees)
      return entryMoon(target.ra, target.dec, zurich, real, window, EVENING)!
    }
    expect(MOON_MAX_SEPARATION).toBe(60)
    expect(on(59.4)).toEqual({ separation: 59, marked: true })
    expect(on(59.6)).toEqual({ separation: 60, marked: false })
    expect(on(60.4)).toEqual({ separation: 60, marked: false })
  })

  it('only what is left of the window counts: a Moon that set before now marks nothing, though the window had it', () => {
    const target = apartBy(30)
    const late = at('2026-12-27T23:30:00Z') // the window is under way; the Moon set at 23:00
    const stale: MoonNight = { ...real, up: [stretch('2026-12-27T21:00:00Z', '2026-12-27T23:00:00Z')] }
    const got = entryMoon(target.ra, target.dec, zurich, stale, window, late)!
    expect(got.marked).toBe(false)
    // The distance is still given, from the middle of what is left of the window.
    expect(readAt()).toEqual(at('2026-12-28T00:45:00Z'))
  })

  it('a Moon that is up only after the window, or only until it begins, marks nothing', () => {
    const target = apartBy(30)
    const after: MoonNight = { ...real, up: [stretch('2026-12-28T03:00:00Z', '2026-12-28T05:00:00Z')] }
    expect(entryMoon(target.ra, target.dec, zurich, after, window, EVENING)!.marked).toBe(false)
    expect(readAt()).toEqual(MID)
    const untilItBegins: MoonNight = { ...real, up: [stretch('2026-12-27T21:00:00Z', '2026-12-27T22:00:00Z')] }
    expect(entryMoon(target.ra, target.dec, zurich, untilItBegins, window, EVENING)!.marked).toBe(false)
    expect(readAt()).toEqual(MID)
  })

  it('a Moon up for part of what is left: the middle of that part, clipped to the window', () => {
    const target = apartBy(30, at('2026-12-27T22:30:00Z'))
    const partly: MoonNight = { ...real, up: [stretch('2026-12-27T21:00:00Z', '2026-12-27T23:00:00Z')] }
    expect(entryMoon(target.ra, target.dec, zurich, partly, window, EVENING)!.marked).toBe(true)
    expect(readAt()).toEqual(at('2026-12-27T22:30:00Z')) // 22:00–23:00, not 21:00–23:00
    // And clipped at the other end: a stretch that outlasts the window.
    const outlasts: MoonNight = { ...real, up: [stretch('2026-12-28T01:00:00Z', '2026-12-28T05:00:00Z')] }
    entryMoon(target.ra, target.dec, zurich, outlasts, window, EVENING)
    expect(readAt()).toEqual(at('2026-12-28T01:30:00Z'))
  })

  it('of several stretches, the first that falls in the window', () => {
    const target = apartBy(30)
    const twice: MoonNight = { ...real, up: [stretch('2026-12-27T21:00:00Z', '2026-12-27T21:30:00Z'), stretch('2026-12-28T01:00:00Z', '2026-12-28T01:40:00Z')] }
    expect(entryMoon(target.ra, target.dec, zurich, twice, window, EVENING)!.marked).toBe(true)
    expect(readAt()).toEqual(at('2026-12-28T01:20:00Z'))
    // And of two that both do, the earlier.
    const both: MoonNight = { ...real, up: [stretch('2026-12-27T22:00:00Z', '2026-12-27T22:40:00Z'), stretch('2026-12-28T01:00:00Z', '2026-12-28T01:40:00Z')] }
    entryMoon(target.ra, target.dec, zurich, both, window, EVENING)
    expect(readAt()).toEqual(at('2026-12-27T22:20:00Z'))
  })

  it('a target with no window tonight has a distance, from the middle of what is left of the night, and no mark', () => {
    const target = apartBy(30)
    const got = entryMoon(target.ra, target.dec, zurich, real, null, EVENING)!
    expect(readAt()).toEqual(between(EVENING, night.end))
    expect(got.marked).toBe(false)
    expect(Number.isInteger(got.separation)).toBe(true)
  })

  it('with no dark stretch, or a position that is not a number, there is nothing', () => {
    expect(entryMoon(83.8, -5.4, zurich, { lit: 0.8, at: EVENING, rest: null, underWay: false, dawns: true, up: [] }, null, EVENING)).toBeNull()
    expect(entryMoon(Number.NaN, -5.4, zurich, real, window, EVENING)).toBeNull()
  })
})
