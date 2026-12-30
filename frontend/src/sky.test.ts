import { describe, expect, it } from 'vitest'
import vectors from '../../tests/fixtures/sky/vectors.json'
import {
  compass16,
  goodMonths,
  horizontal,
  longestWindow,
  moonHorizontal,
  moonLit,
  moonPhases,
  moonSeparation,
  moonUp,
  MOON_HORIZON,
  separation,
  neverFromHere,
  nightCurve,
  nightOfMonth,
  precess,
  sunAltitude,
  tonight,
  verdictTonight,
  windowTonight,
  CURVE_MARGIN_MS,
  CURVE_STEP_MS,
  type Night,
} from './sky'

const rad = (deg: number) => (deg * Math.PI) / 180
/** A difference of two directions, folded into −180…180. */
const angle = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180

describe('positions against astropy (tests/fixtures/sky/vectors.json)', () => {
  it('has the fixture it expects', () => {
    expect(vectors.source).toMatch(/^astropy /)
    expect(vectors.positions).toHaveLength(140)
    expect(vectors.sun).toHaveLength(20)
    expect(vectors.moon).toHaveLength(62)
    expect(vectors.moon_crossings).toHaveLength(16)
    expect(vectors.moon_phases).toHaveLength(12)
    expect(vectors.moon.every((v) => v.lit >= 0 && v.lit <= 1 && v.separations.length === 4)).toBe(true)
    // The two rows a lunation at five sites does not happen to hold (#501): the Moon within
    // two degrees of the zenith, and the Moon beside an object.
    expect(Math.max(...vectors.moon.map((v) => v.altitude))).toBeGreaterThan(88)
    expect(Math.min(...vectors.moon.flatMap((v) => v.separations.map((s) => s.separation)))).toBeLessThan(1)
  })

  it.each(vectors.positions)('$name from $site_name at $at', (v) => {
    const at = new Date(v.at)
    const now = precess(v.ra, v.dec, at)
    const got = horizontal(now.ra, now.dec, v.site, at)
    expect(Math.abs(got.altitude - v.altitude)).toBeLessThan(0.5)
    // Azimuth is compared on the sky, not as a number: near the zenith a degree of azimuth is nothing.
    expect(Math.abs(angle(got.azimuth - v.azimuth)) * Math.cos(rad(v.altitude))).toBeLessThan(0.5)
    expect(got.azimuth).toBeGreaterThanOrEqual(0)
    expect(got.azimuth).toBeLessThan(360)
  })

  it.each(vectors.sun)('the Sun from $site_name at $at', (v) => {
    expect(Math.abs(sunAltitude(v.site, new Date(v.at)) - v.altitude)).toBeLessThan(0.5)
  })
})

describe('the Moon against astropy (#458)', () => {
  it.each(vectors.moon)('from $site_name at $at', (v) => {
    const at = new Date(v.at)
    const got = moonHorizontal(v.site, at)
    // Tighter than the half degree the page needs: the series is good to 0.3°, and at 0.5° a
    // dropped term of it would still pass.
    expect(Math.abs(got.altitude - v.altitude)).toBeLessThan(0.4)
    // On the sky, as for the stars: the Moon passes near the zenith from Quito and Sydney.
    expect(Math.abs(angle(got.azimuth - v.azimuth)) * Math.cos(rad(v.altitude))).toBeLessThan(0.4)
    expect(Math.abs(moonLit(at) - v.lit)).toBeLessThan(0.005)
    for (const s of v.separations) expect(Math.abs(moonSeparation(s.ra, s.dec, v.site, at) - s.separation)).toBeLessThan(0.4)
  })

  it('the fixture covers a lunation, new to full', () => {
    const lit = vectors.moon.map((v) => v.lit)
    expect(Math.min(...lit)).toBeLessThan(0.05)
    expect(Math.max(...lit)).toBeGreaterThan(0.95)
  })

  it('an instant that is not a number gives no number', () => {
    expect(moonLit(new Date(NaN))).toBeNaN()
    expect(moonHorizontal({ latitude: 47.37, longitude: 8.54 }, new Date(NaN)).altitude).toBeNaN()
  })
})

describe('when the Moon is up (#458)', () => {
  // Three minutes, as for the stars' crossings; and the horizon itself is pinned, since a
  // rise or set moves only a minute or two for a few tenths of a degree of it.
  const CLOSE = 3 * 60_000

  it('the Moon\'s horizon is the almanac\'s', () => {
    expect(MOON_HORIZON).toBe(-0.8)
  })

  it.each(vectors.moon_crossings)('from $site_name over the day from $from', (v) => {
    const got = moonUp(v.site, new Date(v.from), new Date(v.to))
    expect(got).toHaveLength(v.up.length)
    got.forEach((stretch, i) => {
      expect(Math.abs(stretch.start.getTime() - Date.parse(v.up[i]!.start))).toBeLessThan(CLOSE)
      expect(Math.abs(stretch.end.getTime() - Date.parse(v.up[i]!.end))).toBeLessThan(CLOSE)
    })
  })

  it('the fixture has days that begin with the Moon up and days that begin with it down', () => {
    const begins = vectors.moon_crossings.map((v) => v.up[0]?.start === v.from)
    expect(begins).toContain(true)
    expect(begins).toContain(false)
  })

  it('a span that is empty, backwards or not a number has no stretch, at once', () => {
    const zurich = { latitude: 47.37, longitude: 8.54 }
    const at = new Date('2026-12-27T21:00:00Z')
    expect(moonUp(zurich, at, at)).toEqual([])
    expect(moonUp(zurich, at, new Date(at.getTime() - 3_600_000))).toEqual([])
    expect(moonUp(zurich, new Date(NaN), at)).toEqual([])
    expect(moonUp(zurich, at, new Date(NaN))).toEqual([])
  })

  it('up for the whole span is the span itself, and down for the whole span is nothing', () => {
    const hour = 3_600_000
    const length = (s: { start: string; end: string }) => Date.parse(s.end) - Date.parse(s.start)
    // From the fixture: the middle of a long stretch the Moon is up.
    const upDay = vectors.moon_crossings.find((v) => v.up.some((s) => length(s) > 4 * hour))!
    const long = upDay.up.find((s) => length(s) > 4 * hour)!
    const inUp = { from: new Date(Date.parse(long.start) + hour), to: new Date(Date.parse(long.end) - hour) }
    expect(moonUp(upDay.site, inUp.from, inUp.to)).toEqual([{ start: inUp.from, end: inUp.to }])
    // And the middle of a long gap between two.
    const downDay = vectors.moon_crossings.find((v) => v.up.length === 2 && Date.parse(v.up[1]!.start) - Date.parse(v.up[0]!.end) > 4 * hour)!
    const inDown = { from: new Date(Date.parse(downDay.up[0]!.end) + hour), to: new Date(Date.parse(downDay.up[1]!.start) - hour) }
    expect(moonUp(downDay.site, inDown.from, inDown.to)).toEqual([])
  })

  // No times from astropy here: where the Moon skims the horizon a third of a degree is many
  // minutes. What is asserted is that the stretches are the Moon's own: up in the middle of
  // each, down in the middle of each gap, and every edge inside the span on the horizon.
  it.each([
    ['2026-12-27T21:00:00Z', 2],
    ['2026-06-21T22:30:00Z', 1],
    ['2027-03-15T03:00:00Z', 1], // up all day
    ['2026-09-22T12:00:00Z', 1], // a graze: under four hours, never much above a degree
  ])('where the Moon skims the horizon (Tromsø, %s) the stretches are the Moon\'s own', (iso, count) => {
    const tromso = { latitude: 69.65, longitude: 18.96 }
    const from = new Date(iso)
    const to = new Date(from.getTime() + 24 * 3_600_000)
    const got = moonUp(tromso, from, to)
    expect(got).toHaveLength(count)
    const altitudeAt = (ms: number) => moonHorizontal(tromso, new Date(ms)).altitude
    let before = from.getTime()
    for (const stretch of got) {
      const [start, end] = [stretch.start.getTime(), stretch.end.getTime()]
      expect(start).toBeGreaterThanOrEqual(before)
      expect(end).toBeGreaterThan(start)
      expect(altitudeAt((start + end) / 2)).toBeGreaterThanOrEqual(MOON_HORIZON)
      if (start > before) expect(altitudeAt((before + start) / 2)).toBeLessThan(MOON_HORIZON)
      if (start > from.getTime()) expect(Math.abs(altitudeAt(start) - MOON_HORIZON)).toBeLessThan(0.01)
      if (end < to.getTime()) expect(Math.abs(altitudeAt(end) - MOON_HORIZON)).toBeLessThan(0.01)
      before = end
    }
    expect(before).toBeLessThanOrEqual(to.getTime())
    if (before < to.getTime()) expect(altitudeAt((before + to.getTime()) / 2)).toBeLessThan(MOON_HORIZON)
  })

  it('each stretch is where the Moon is at or above its horizon, and its edges are on it', () => {
    const zurich = { latitude: 47.37, longitude: 8.54 }
    const from = new Date('2026-12-27T21:00:00Z')
    const to = new Date('2026-12-28T21:00:00Z')
    const [stretch] = moonUp(zurich, from, to)
    expect(stretch!.start).toEqual(from) // up as the span begins
    expect(Math.abs(moonHorizontal(zurich, stretch!.end).altitude - MOON_HORIZON)).toBeLessThan(0.01)
    expect(moonHorizontal(zurich, new Date(stretch!.end.getTime() + 60_000)).altitude).toBeLessThan(MOON_HORIZON)
  })
})

describe('the new and full Moons either side of an instant (#458)', () => {
  // The series finds them within about 25 minutes over many years; at two hours a cruder
  // one would pass.
  const CLOSE = 45 * 60_000

  it.each(vectors.moon_phases)('around $at', (v) => {
    const got = moonPhases(new Date(v.at))
    expect(got.waxing).toBe(v.waxing)
    expect(Math.abs(got.lastNew.getTime() - Date.parse(v.last_new))).toBeLessThan(CLOSE)
    expect(Math.abs(got.nextNew.getTime() - Date.parse(v.next_new))).toBeLessThan(CLOSE)
    expect(Math.abs(got.lastFull.getTime() - Date.parse(v.last_full))).toBeLessThan(CLOSE)
    expect(Math.abs(got.nextFull.getTime() - Date.parse(v.next_full))).toBeLessThan(CLOSE)
  })

  it('the last is before the instant and the next after it, a lunation apart', () => {
    const at = new Date('2026-12-27T21:00:00Z')
    const got = moonPhases(at)
    for (const [last, next] of [
      [got.lastNew, got.nextNew],
      [got.lastFull, got.nextFull],
    ] as const) {
      expect(last.getTime()).toBeLessThanOrEqual(at.getTime())
      expect(next.getTime()).toBeGreaterThan(at.getTime())
      const days = (next.getTime() - last.getTime()) / 86_400_000
      expect(days).toBeGreaterThan(29.2)
      expect(days).toBeLessThan(29.9)
    }
  })

  it('on a new or a full Moon, and seconds either side of it, the last is still before and the next after', () => {
    const { nextNew, nextFull } = moonPhases(new Date('2026-12-27T21:00:00Z'))
    for (const event of [nextNew, nextFull]) {
      for (const offset of [-120_000, -1000, 0, 1000, 120_000]) {
        const at = new Date(event.getTime() + offset)
        const got = moonPhases(at)
        for (const last of [got.lastNew, got.lastFull]) expect(last.getTime()).toBeLessThanOrEqual(at.getTime())
        for (const next of [got.nextNew, got.nextFull]) expect(next.getTime()).toBeGreaterThan(at.getTime())
      }
    }
  })

  it('just after a new Moon the next is a whole lunation off, and is still found', () => {
    const { nextNew } = moonPhases(new Date('2026-12-27T21:00:00Z'))
    const after = moonPhases(new Date(nextNew.getTime() + 5 * 60_000))
    const days = (after.nextNew.getTime() - nextNew.getTime()) / 86_400_000
    expect(days).toBeGreaterThan(29.2)
    expect(days).toBeLessThan(29.9)
    const before = moonPhases(new Date(nextNew.getTime() - 5 * 60_000))
    expect((nextNew.getTime() - before.lastNew.getTime()) / 86_400_000).toBeGreaterThan(29.2)
  })

  it('waxes from new to full and wanes from full to new', () => {
    const { nextNew, nextFull } = moonPhases(new Date('2026-12-27T21:00:00Z')) // waning: new comes first
    expect(nextNew.getTime()).toBeLessThan(nextFull.getTime())
    expect(moonPhases(new Date(nextNew.getTime() + 86_400_000)).waxing).toBe(true)
    expect(moonPhases(new Date(nextFull.getTime() + 86_400_000)).waxing).toBe(false)
  })

  it('an instant that is not a number gives no dates, at once', () => {
    const got = moonPhases(new Date(Number.NaN))
    expect(got.nextNew.getTime()).toBeNaN()
    expect(got.lastFull.getTime()).toBeNaN()
  })
})

describe('separation', () => {
  it('is 0 from itself and 180 from the opposite point, with no rounding trouble at either', () => {
    const p = { ra: 83.8187, dec: -5.3897 }
    expect(separation(p, p)).toBe(0)
    expect(separation(p, { ra: p.ra + 180, dec: -p.dec })).toBeCloseTo(180, 9)
  })

  it('is the angle on the sky, whichever way round', () => {
    expect(separation({ ra: 0, dec: 0 }, { ra: 90, dec: 0 })).toBeCloseTo(90, 9)
    expect(separation({ ra: 90, dec: 0 }, { ra: 0, dec: 0 })).toBeCloseTo(90, 9)
    expect(separation({ ra: 10, dec: 89 }, { ra: 190, dec: 89 })).toBeCloseTo(2, 9) // across the pole
    expect(separation({ ra: 359.5, dec: 0 }, { ra: 0.5, dec: 0 })).toBeCloseTo(1, 9) // across 0h
  })
})

describe('horizontal', () => {
  const quito = { latitude: 0, longitude: -78.47 }
  const at = new Date('2026-12-27T21:00:00Z')

  it('azimuth runs from north through east', () => {
    // On the equator a star on the celestial equator rises due east and sets due west. Find the
    // sidereal time from a star that is on the meridian: scan RA for the highest one.
    let best = 0
    for (let ra = 0; ra < 360; ra += 0.25) if (horizontal(ra, 0, quito, at).altitude > horizontal(best, 0, quito, at).altitude) best = ra
    const rising = horizontal(best + 45, 0, quito, at) // three hours east of the meridian
    const setting = horizontal(best - 45, 0, quito, at)
    expect(rising.altitude).toBeCloseTo(45, 0)
    expect(rising.azimuth).toBeCloseTo(90, 0)
    expect(setting.azimuth).toBeCloseTo(270, 0)
  })

  it('the pole is as high as the latitude, due north', () => {
    const up = horizontal(0, 89.999, { latitude: 47.37, longitude: 8.54 }, at)
    expect(up.altitude).toBeCloseTo(47.37, 1)
    expect(Math.abs(angle(up.azimuth))).toBeLessThan(0.1)
  })
})

describe('precess', () => {
  it('changes nothing at J2000', () => {
    const got = precess(83.8187, -5.3897, new Date('2000-01-01T12:00:00Z'))
    expect(got.ra).toBeCloseTo(83.8187, 4)
    expect(got.dec).toBeCloseTo(-5.3897, 4)
  })

  it('moves M 42 by about a third of a degree by the end of 2026', () => {
    const got = precess(83.8187, -5.3897, new Date('2026-12-27T00:00:00Z'))
    const moved = Math.hypot((got.ra - 83.8187) * Math.cos(rad(-5.3897)), got.dec + 5.3897)
    expect(moved).toBeGreaterThan(0.3)
    expect(moved).toBeLessThan(0.4)
    expect(got.ra).toBeGreaterThan(83.8187) // right ascension grows
  })

  it('keeps right ascension in 0…360 across the wrap', () => {
    const got = precess(359.95, 10, new Date('2026-12-27T00:00:00Z'))
    expect(got.ra).toBeGreaterThanOrEqual(0)
    expect(got.ra).toBeLessThan(360)
    expect(got.ra).toBeLessThan(1) // carried past 360
  })
})

const minutesApart = (a: Date, b: string | Date) => Math.abs(a.getTime() - new Date(b).getTime()) / 60_000
const minutes = (n: number) => n * 60_000
const zurich = { latitude: 47.37, longitude: 8.54 }
const sydney = { latitude: -33.87, longitude: 151.21 }
const tromso = { latitude: 69.65, longitude: 18.96 }
const M42 = { ra: 83.8187, dec: -5.3897 }
const M8 = { ra: 270.922, dec: -24.3802 }
const M81 = { ra: 148.8882, dec: 69.0653 }
const M13 = { ra: 250.4235, dec: 36.4613 }
const OMEGA_CEN_DEC = -47.4769
/** The fixture's night at a site for the 2026-12-27 instant, and an object's window in it. */
const december = (site: string): Night => {
  const row = vectors.nights.find((n) => n.site_name === site && n.now === '2026-12-27T21:00:00Z')!
  return { start: new Date(row.start!), end: new Date(row.end!) }
}
const reference = (site: string, name: string) =>
  vectors.crossings.find((c) => c.site_name === site && c.name === name && c.from === vectors.nights.find((n) => n.site_name === site && n.now === '2026-12-27T21:00:00Z')!.start)!

describe('nights against astropy', () => {
  it.each(vectors.nights)('the night at $site_name for $now', (v) => {
    const got = tonight(v.site, new Date(v.now))
    if (v.start === null || v.end === null) {
      expect(got).toBeNull()
      return
    }
    expect(minutesApart(got!.start, v.start)).toBeLessThan(3)
    expect(minutesApart(got!.end, v.end)).toBeLessThan(3)
  })

  it('no dark stretch: nothing qualifies and nothing throws', () => {
    expect(tonight(tromso, new Date('2026-06-21T22:30:00Z'))).toBeNull()
    expect(nightOfMonth(tromso, 2026, 5)).toBeNull()
    const nights = Array.from({ length: 12 }, (_, m) => nightOfMonth(tromso, 2026, m))
    expect(goodMonths(M81.ra, M81.dec, tromso, { minAltitude: 30, minMinutes: 30 }, nights)[5]).toBe(false)
  })

  it('a site or an instant that is not a number has no night, and the search ends', () => {
    const at = new Date('2026-12-27T21:00:00Z')
    expect(tonight({ latitude: 50, longitude: Number.NaN }, at)).toBeNull()
    expect(tonight({ latitude: Number.NaN, longitude: 8 }, at)).toBeNull()
    expect(tonight({ latitude: 50, longitude: 8 }, new Date(Number.NaN))).toBeNull()
    expect(nightOfMonth({ latitude: 50, longitude: Number.NaN }, 2026, 0)).toBeNull()
    expect(nightOfMonth({ latitude: 50, longitude: Number.POSITIVE_INFINITY }, 2026, 0)).toBeNull()
    // And a window asked for directly, as the chart will: no window, and an answer.
    const bad = new Date(Number.NaN)
    expect(longestWindow(M42.ra, M42.dec, zurich, 30, bad, at)).toBeNull()
    expect(longestWindow(M42.ra, M42.dec, zurich, 30, at, bad)).toBeNull()
    expect(longestWindow(M42.ra, M42.dec, { latitude: Number.NaN, longitude: 8 }, 30, at, new Date(at.getTime() + 3_600_000))).toBeNull()
    expect(windowTonight(Number.NaN, M42.dec, zurich, { minAltitude: 30, minMinutes: 30 }, december('Zurich'), at)).toBeNull()
  })

  it('dark all day is capped', () => {
    const night = tonight({ latitude: 85, longitude: 0 }, new Date('2026-12-27T21:00:00Z'))!
    expect(night).not.toBeNull()
    expect(night.end.getTime() - night.start.getTime()).toBeLessThanOrEqual(minutes(48 * 60))
    expect(night.start.getTime()).toBeLessThan(new Date('2026-12-27T21:00:00Z').getTime())
  })

  it("a month's night begins on the evening of its 15th at the site", () => {
    const night = nightOfMonth(sydney, 2026, 11)!
    // Dusk in Sydney on 15 December is about 10:45 UTC the same day (21:45 local).
    expect(night.start.toISOString().slice(0, 10)).toBe('2026-12-15')
    expect(night.start.getUTCHours()).toBeGreaterThanOrEqual(10)
    expect(night.start.getUTCHours()).toBeLessThanOrEqual(11)
    const far = nightOfMonth({ latitude: 47.61, longitude: -122.33 }, 2026, 11)!
    expect(far.start.toISOString().slice(0, 10)).toBe('2026-12-16') // 18:00 on the 15th in Seattle is the 16th in UTC
  })
})

describe('windows against astropy', () => {
  it.each(vectors.crossings)('$name above $min_altitude° from $site_name, night from $from', (v) => {
    const got = longestWindow(v.ra, v.dec, v.site, v.min_altitude, new Date(v.from), new Date(v.to))
    if (v.start === null || v.end === null || v.peak === null) {
      expect(got).toBeNull()
      return
    }
    expect(minutesApart(got!.start, v.start)).toBeLessThan(3)
    expect(minutesApart(got!.end, v.end)).toBeLessThan(3)
    expect(Math.abs(got!.peak - v.peak)).toBeLessThanOrEqual(1)
    expect(Number.isInteger(got!.peak)).toBe(true)
    // One to three compass points, no two neighbours the same.
    expect(got!.path.length).toBeGreaterThanOrEqual(1)
    expect(got!.path.length).toBeLessThanOrEqual(3)
    expect(got!.path.every((point, i) => i === 0 || point !== got!.path[i - 1])).toBe(true)
  })

  it('an empty or backwards span has no window', () => {
    const at = new Date('2026-12-27T21:00:00Z')
    expect(longestWindow(M42.ra, M42.dec, zurich, 30, at, at)).toBeNull()
    expect(longestWindow(M42.ra, M42.dec, zurich, 30, at, new Date(at.getTime() - 1))).toBeNull()
  })
})

describe('compass16', () => {
  it('names sixteen points, each 22.5° wide and centred on its direction', () => {
    expect([0, 11.24, 11.26, 90, 180, 191.25, 348.74, 348.76, 359.9].map(compass16)).toEqual(['N', 'N', 'NNE', 'E', 'S', 'SSW', 'NNW', 'N', 'N'])
  })
})

describe('neverFromHere', () => {
  it('compares the highest the object can get with the minimum', () => {
    expect(neverFromHere(OMEGA_CEN_DEC, zurich, 30)).toBe(true)
    expect(neverFromHere(M42.dec, zurich, 30)).toBe(false) // it reaches 37°
    expect(neverFromHere(M42.dec, zurich, 40)).toBe(true)
    expect(neverFromHere(OMEGA_CEN_DEC, sydney, 70)).toBe(false) // 76° there
    expect(neverFromHere(89, sydney, 0)).toBe(true) // never rises
  })
})

describe('the path', () => {
  it('from the north runs east, south, west', () => {
    const night = december('Zurich')
    const { path } = longestWindow(M42.ra, M42.dec, zurich, 30, night.start, night.end)!
    expect(path).toHaveLength(3)
    expect(['ESE', 'SE', 'SSE']).toContain(path[0])
    expect(path[1]).toBe('S')
    expect(['SSW', 'SW', 'WSW']).toContain(path[2])
  })

  it('from Sydney runs through north', () => {
    const night = december('Sydney')
    const { path } = longestWindow(M42.ra, M42.dec, sydney, 30, night.start, night.end)!
    expect(path).toContain('N')
    expect(path.some((point) => point.includes('S'))).toBe(false)
  })

  it('merges the peak with an end it coincides with', () => {
    // M 13 from Tromsø is still climbing when the night ends: the peak is the end.
    const night = december('Tromso')
    const { path } = longestWindow(M13.ra, M13.dec, tromso, 30, night.start, night.end)!
    expect(path.length).toBeLessThanOrEqual(2)
  })
})

describe('what is left of tonight', () => {
  const night = december('Zurich')
  const whole = reference('Zurich', 'M 42') // 20:27:20 to 00:46:10
  const rule = { minAltitude: 30, minMinutes: 30 }
  const left = (now: string, r = rule) => windowTonight(M42.ra, M42.dec, zurich, r, night, new Date(now))

  it('before dusk the whole night counts', () => {
    const got = left('2026-12-27T14:30:00Z')!
    expect(minutesApart(got.start, whole.start!)).toBeLessThan(3)
    expect(minutesApart(got.end, whole.end!)).toBeLessThan(3)
  })

  it('early in the night, before the window, it is the same window', () => {
    expect(minutesApart(left('2026-12-27T18:00:00Z')!.start, whole.start!)).toBeLessThan(3)
  })

  it('a window under way starts now', () => {
    const got = left('2026-12-27T21:27:20Z')!
    expect(got.start.toISOString()).toBe('2026-12-27T21:27:20.000Z')
    expect(minutesApart(got.end, whole.end!)).toBeLessThan(3)
    expect(compass16(horizontal(...Object.values(precess(M42.ra, M42.dec, got.start)) as [number, number], zurich, got.start).azimuth)).toBe(got.path[0])
  })

  it('one already over is gone', () => {
    expect(left('2026-12-28T00:50:00Z')).toBeNull()
  })

  it('what remains must still be long enough', () => {
    expect(left('2026-12-28T00:26:10Z')).toBeNull() // twenty minutes left, thirty asked
    expect(left('2026-12-28T00:26:10Z', { minAltitude: 30, minMinutes: 15 })).not.toBeNull()
  })

  it('after the night has ended there is nothing', () => {
    expect(left('2026-12-28T05:20:30Z')).toBeNull()
    expect(left('2026-12-28T09:00:00Z')).toBeNull()
  })

  it('a window shorter than the rule does not qualify', () => {
    expect(left('2026-12-27T14:30:00Z', { minAltitude: 30, minMinutes: 300 })).toBeNull() // it is up for 4 h 19 min
    expect(left('2026-12-27T14:30:00Z', { minAltitude: 30, minMinutes: 250 })).not.toBeNull()
  })
})

describe('goodMonths', () => {
  const rule = { minAltitude: 30, minMinutes: 30 }
  const nightsOf = (site: typeof zurich) => Array.from({ length: 12 }, (_, m) => nightOfMonth(site, 2026, m))

  it('M 42 from Zurich is a winter object', () => {
    const good = goodMonths(M42.ra, M42.dec, zurich, rule, nightsOf(zurich))
    expect(good).toHaveLength(12)
    expect([good[0], good[1], good[10], good[11]]).toEqual([true, true, true, true])
    expect([good[4], good[5], good[6], good[7]]).toEqual([false, false, false, false])
  })

  it('a circumpolar object above the minimum is good in every month that has a night long enough', () => {
    const nights = nightsOf(tromso)
    const good = goodMonths(M81.ra, M81.dec, tromso, rule, nights)
    const longEnough = nights.map((n) => n !== null && n.end.getTime() - n.start.getTime() >= minutes(30))
    expect(good).toEqual(longEnough)
    expect(good[11]).toBe(true)
    expect(good[5]).toBe(false)
    // And tonight, in December, its window is the whole night.
    const night = december('Tromso')
    const all = windowTonight(M81.ra, M81.dec, tromso, rule, night, new Date('2026-12-27T12:00:00Z'))!
    expect(all.start.getTime()).toBe(night.start.getTime())
    expect(all.end.getTime()).toBe(night.end.getTime())
  })

  it('months flip with the hemisphere', () => {
    // M 8 reaches only 18° from Zurich, so the rule there is 15° for 30 min.
    const north = goodMonths(M8.ra, M8.dec, zurich, { minAltitude: 15, minMinutes: 30 }, nightsOf(zurich))
    expect(north.every((lit, m) => !lit || (m >= 4 && m <= 7))).toBe(true)
    expect(north[5] || north[6]).toBe(true)
    const south = goodMonths(M8.ra, M8.dec, sydney, rule, nightsOf(sydney))
    expect([south[5], south[6]]).toEqual([true, true])
    expect(south[11]).toBe(false)
  })

  it('is fast enough for a whole catalogue', () => {
    const nights = nightsOf(zurich)
    const started = performance.now()
    for (let i = 0; i < 349; i++) goodMonths((i * 1.03) % 360, -30 + (i % 120), zurich, rule, nights)
    expect(performance.now() - started).toBeLessThan(1500)
  })
})

describe('verdictTonight', () => {
  const night = december('Zurich')
  const rule = { minAltitude: 30, minMinutes: 30 }
  const at = (iso: string) => new Date(iso)

  it('is the window when the object qualifies in what is left', () => {
    const now = at('2026-12-27T21:00:00Z')
    const got = verdictTonight(M42.ra, M42.dec, zurich, rule, night, now)
    expect(got.reason).toBeNull()
    expect(got.window).toEqual(windowTonight(M42.ra, M42.dec, zurich, rule, night, now))
    expect(got.window).not.toBeNull()
  })

  it('counts a window that is still to come', () => {
    // M 13 clears 30° at about 04:08 and the night ends at 05:20.
    expect(verdictTonight(M13.ra, M13.dec, zurich, rule, night, at('2026-12-27T21:00:00Z')).window).not.toBeNull()
  })

  it('says when its time has passed', () => {
    expect(verdictTonight(M42.ra, M42.dec, zurich, rule, night, at('2026-12-28T00:50:00Z'))).toEqual({ window: null, reason: 'over' })
  })

  it('says when it is still up but not for long enough any more', () => {
    // Twenty minutes left of a window that was long enough: neither gone nor too short a night.
    expect(verdictTonight(M42.ra, M42.dec, zurich, rule, night, at('2026-12-28T00:26:10Z'))).toEqual({ window: null, reason: 'ending' })
    // The moment it drops below, it is over.
    expect(verdictTonight(M42.ra, M42.dec, zurich, rule, night, at('2026-12-28T00:49:00Z')).reason).toBe('over')
  })

  it('says when it never gets high enough tonight', () => {
    expect(verdictTonight(M8.ra, M8.dec, zurich, rule, night, at('2026-12-27T21:00:00Z'))).toEqual({ window: null, reason: 'too-low' })
  })

  it('says when it is not up for long enough', () => {
    const long = { minAltitude: 30, minMinutes: 300 } // M 42 is above 30° for 4 h 19 min
    expect(verdictTonight(M42.ra, M42.dec, zurich, long, night, at('2026-12-27T15:00:00Z')).reason).toBe('too-short')
    expect(verdictTonight(M42.ra, M42.dec, zurich, long, night, at('2026-12-28T00:50:00Z')).reason).toBe('too-short') // never 'over'
  })

  it('says when there is no dark stretch, whatever the object', () => {
    expect(verdictTonight(M81.ra, M81.dec, tromso, rule, null, at('2026-06-21T22:30:00Z'))).toEqual({ window: null, reason: 'no-darkness' })
  })
})

describe('nightCurve', () => {
  const night = december('Zurich')
  const curve = nightCurve(M42.ra, M42.dec, zurich, night)

  it('runs from an hour before the night to an hour after it, every five minutes', () => {
    expect(CURVE_MARGIN_MS).toBe(3_600_000)
    expect(CURVE_STEP_MS).toBe(300_000)
    expect(curve[0]!.at.getTime()).toBe(night.start.getTime() - CURVE_MARGIN_MS)
    expect(curve.at(-1)!.at.getTime()).toBe(night.end.getTime() + CURVE_MARGIN_MS)
    const gaps = curve.slice(1).map((p, i) => p.at.getTime() - curve[i]!.at.getTime())
    expect(gaps.slice(0, -1).every((gap) => gap === CURVE_STEP_MS)).toBe(true)
    expect(gaps.at(-1)).toBeGreaterThan(0)
    expect(gaps.at(-1)).toBeLessThanOrEqual(CURVE_STEP_MS)
  })

  it('has the altitude the rest of the module gives for each instant', () => {
    const now = precess(M42.ra, M42.dec, night.start)
    for (const point of [curve[0]!, curve[40]!, curve.at(-1)!]) {
      expect(point.altitude).toBeCloseTo(horizontal(now.ra, now.dec, zurich, point.at).altitude, 6)
      expect(point.sun).toBeCloseTo(sunAltitude(zurich, point.at), 9)
    }
  })

  it('carries the Sun, so the chart can shade the night', () => {
    const inside = curve.filter((p) => p.at.getTime() >= night.start.getTime() + CURVE_STEP_MS && p.at.getTime() <= night.end.getTime() - CURVE_STEP_MS)
    expect(inside.length).toBeGreaterThan(100)
    expect(inside.every((p) => p.sun < -18)).toBe(true)
    expect(curve[0]!.sun).toBeGreaterThan(-18)
    expect(curve.at(-1)!.sun).toBeGreaterThan(-18)
  })

  it('carries the Moon\'s altitude at every sample (#458)', () => {
    expect(curve.length).toBeGreaterThan(10)
    for (const point of curve) {
      expect(Number.isFinite(point.moon)).toBe(true)
      expect(point.moon).toBe(moonHorizontal(zurich, point.at).altitude)
    }
  })

  it('goes below the horizon without complaint', () => {
    const low = nightCurve(201.6912, OMEGA_CEN_DEC, zurich, night)
    expect(low).toHaveLength(curve.length)
    expect(low.every((p) => p.altitude < 0)).toBe(true)
  })

  it('a night that is not a number has no curve, and an answer', () => {
    expect(nightCurve(M42.ra, M42.dec, zurich, { start: new Date(Number.NaN), end: night.end })).toEqual([])
    expect(nightCurve(M42.ra, M42.dec, zurich, { start: night.start, end: new Date(Number.NaN) })).toEqual([])
    expect(nightCurve(M42.ra, M42.dec, zurich, { start: night.end, end: night.start })).toEqual([]) // backwards by more than the margins
  })
})
