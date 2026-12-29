import { describe, expect, it } from 'vitest'
import { moonPosition, moonSeparation, tonight, type SkyWindow, type Stretch } from '../sky'
import { entryMoon, moonEvent, moonNight, MOON_MAX_SEPARATION, MOON_MIN_LIT, type MoonNight } from './moonTonight'

const zurich = { latitude: 47.37, longitude: 8.54 }
/** The fixture's evening: the Moon 80 % lit, up from before dusk until 10:03 UTC the next day. */
const EVENING = new Date('2026-12-27T21:00:00Z')
const at = (iso: string) => new Date(iso)
const stretch = (start: string, end: string): Stretch => ({ start: at(start), end: at(end) })
const windowOf = (start: string, end: string): SkyWindow => ({ start: at(start), end: at(end), peak: 50, path: ['E', 'S', 'W'] })

describe('moonNight (#458)', () => {
  it('is what is left of the dark stretch, how lit the Moon is now, and when it is up in it', () => {
    const night = tonight(zurich, EVENING)!
    const moon = moonNight(zurich, night, EVENING)
    expect(moon.lit).toBeCloseTo(0.8, 1)
    expect(moon.rest).toEqual({ start: EVENING, end: night.end }) // the night has begun
    expect(moon.up).toEqual([{ start: EVENING, end: night.end }]) // up all of it
  })

  it('before the night begins, what is left is all of it', () => {
    const afternoon = at('2026-12-27T13:00:00Z')
    const night = tonight(zurich, afternoon)!
    expect(moonNight(zurich, night, afternoon).rest).toEqual({ start: night.start, end: night.end })
  })

  it('with no dark stretch there is still a lit fraction, and nothing else', () => {
    const moon = moonNight({ latitude: 69.65, longitude: 18.96 }, null, at('2026-06-21T22:30:00Z'))
    expect(moon.rest).toBeNull()
    expect(moon.up).toEqual([])
    expect(moon.lit).toBeGreaterThanOrEqual(0)
    expect(moon.lit).toBeLessThanOrEqual(1)
  })
})

describe('moonEvent', () => {
  const rest = stretch('2026-12-27T21:00:00Z', '2026-12-28T05:00:00Z')
  const night = (up: Stretch[]): MoonNight => ({ lit: 0.8, rest, up })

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
    expect(moonEvent({ lit: 0.8, rest: null, up: [] })).toBeNull()
  })
})

describe('entryMoon', () => {
  const night = tonight(zurich, EVENING)!
  const real = moonNight(zurich, night, EVENING)
  const window = windowOf('2026-12-27T22:00:00Z', '2026-12-28T02:00:00Z')
  const MID = at('2026-12-28T00:00:00Z')
  /** A target about `degrees` from where the Moon is in the middle of the window. Its of-date
   *  place is passed as if it were J2000: a third of a degree out, which the tests allow for. */
  const near = (degrees: number) => {
    const moon = moonPosition(zurich, MID)
    return { ra: moon.ra, dec: moon.dec - degrees }
  }

  it('the distance is taken in the middle of the time the Moon is up in what is left of the window, in whole degrees', () => {
    const target = near(30)
    const got = entryMoon(target.ra, target.dec, zurich, real, window, EVENING)!
    expect(Number.isInteger(got.separation)).toBe(true)
    expect(got.separation).toBe(Math.round(moonSeparation(target.ra, target.dec, zurich, MID)))
    expect(Math.abs(got.separation - 30)).toBeLessThanOrEqual(1)
    expect(got.marked).toBe(true)
  })

  it('exactly a quarter lit is not marked; just over is', () => {
    const target = near(30)
    expect(entryMoon(target.ra, target.dec, zurich, { ...real, lit: MOON_MIN_LIT }, window, EVENING)!.marked).toBe(false)
    expect(entryMoon(target.ra, target.dec, zurich, { ...real, lit: MOON_MIN_LIT + 0.01 }, window, EVENING)!.marked).toBe(true)
  })

  it('60° and more away is not marked; nearer is', () => {
    const far = near(MOON_MAX_SEPARATION + 2)
    const close = near(MOON_MAX_SEPARATION - 2)
    expect(entryMoon(far.ra, far.dec, zurich, real, window, EVENING)!.marked).toBe(false)
    expect(entryMoon(close.ra, close.dec, zurich, real, window, EVENING)!.marked).toBe(true)
  })

  it('a Moon that is down for all that is left of the window marks nothing, though it was up earlier in it', () => {
    const target = near(30)
    const setEarly: MoonNight = { ...real, up: [stretch('2026-12-27T21:00:00Z', '2026-12-27T23:00:00Z')] }
    const late = at('2026-12-27T23:30:00Z') // the window is under way, the Moon has set
    const got = entryMoon(target.ra, target.dec, zurich, { ...setEarly, rest: { start: late, end: night.end }, up: [] }, window, late)!
    expect(got.marked).toBe(false)
    // The distance is still given, from the middle of what is left of the window.
    expect(got.separation).toBe(Math.round(moonSeparation(target.ra, target.dec, zurich, at('2026-12-28T00:45:00Z'))))
  })

  it('a Moon up for part of what is left: the middle of that part', () => {
    const target = near(30)
    const partly: MoonNight = { ...real, up: [stretch('2026-12-27T21:00:00Z', '2026-12-27T23:00:00Z')] }
    const got = entryMoon(target.ra, target.dec, zurich, partly, window, EVENING)!
    expect(got.marked).toBe(true)
    expect(got.separation).toBe(Math.round(moonSeparation(target.ra, target.dec, zurich, at('2026-12-27T22:30:00Z'))))
  })

  it('a target with no window tonight has a distance, from the middle of what is left of the night, and no mark', () => {
    const target = near(30)
    const got = entryMoon(target.ra, target.dec, zurich, real, null, EVENING)!
    const middle = new Date((EVENING.getTime() + night.end.getTime()) / 2)
    expect(got).toEqual({ separation: Math.round(moonSeparation(target.ra, target.dec, zurich, middle)), marked: false })
  })

  it('with no dark stretch there is nothing', () => {
    expect(entryMoon(83.8, -5.4, zurich, { lit: 0.8, rest: null, up: [] }, null, EVENING)).toBeNull()
  })
})
