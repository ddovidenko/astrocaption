import { describe, expect, it } from 'vitest'
import type { CatalogueEntry } from '../api'
import { horizontal, longestWindow, nightArc, precess, tonight, transitIn, windowTonight, type NightArc } from '../sky'
import { arcsOf, type SkySettings } from './catalogueSky'
import { ARC_BOX, arcShape } from './skyArc'
import { arcLabel, durationWords } from './skyFormat'

// Cherry Springs State Park, Pennsylvania.
const SITE = { latitude: 41.66, longitude: -77.82 }
const M1 = { ra: 83.63, dec: 22.01 }
const M3 = { ra: 205.55, dec: 28.38 }
const EVENING = new Date('2027-01-02T01:00:00Z') // 20:00 on the site's clock, after dusk
const MINUTE = 60_000

describe('when an object crosses the meridian (#509)', () => {
  const night = tonight(SITE, EVENING)!

  it('is the instant it is due south, and highest', () => {
    const at = transitIn(M1.ra, M1.dec, SITE, night.start, night.end)!
    const now = precess(M1.ra, M1.dec, night.start)
    const there = horizontal(now.ra, now.dec, SITE, at)
    // `horizontal` is what the astropy fixture pins: the crossing is checked against it.
    expect(Math.abs(there.azimuth - 180)).toBeLessThan(0.05)
    for (const away of [-10 * MINUTE, 10 * MINUTE]) {
      expect(horizontal(now.ra, now.dec, SITE, new Date(at.getTime() + away)).altitude).toBeLessThan(there.altitude)
    }
    expect(at.getTime()).toBeGreaterThan(night.start.getTime())
    expect(at.getTime()).toBeLessThan(night.end.getTime())
  })

  it('an object north of the zenith crosses due north', () => {
    const polar = { ra: 40, dec: 80 }
    const at = transitIn(polar.ra, polar.dec, SITE, night.start, new Date(night.start.getTime() + 24 * 60 * MINUTE))!
    const now = precess(polar.ra, polar.dec, night.start)
    const azimuth = horizontal(now.ra, now.dec, SITE, at).azimuth
    expect(Math.min(azimuth, 360 - azimuth)).toBeLessThan(0.05)
  })

  it('is null when the crossing falls outside the span, and for a span that is no span', () => {
    const at = transitIn(M1.ra, M1.dec, SITE, night.start, night.end)!
    expect(transitIn(M1.ra, M1.dec, SITE, night.start, new Date(at.getTime() - MINUTE))).toBeNull()
    expect(transitIn(M1.ra, M1.dec, SITE, new Date(at.getTime() + MINUTE), new Date(at.getTime() + 60 * MINUTE))).toBeNull()
    expect(transitIn(M1.ra, M1.dec, SITE, night.end, night.start)).toBeNull()
    expect(transitIn(M1.ra, M1.dec, SITE, new Date(NaN), night.end)).toBeNull()
    expect(transitIn(M1.ra, M1.dec, SITE, night.start, new Date(NaN))).toBeNull()
  })

  it('a span that begins on the crossing has it', () => {
    const at = transitIn(M1.ra, M1.dec, SITE, night.start, night.end)!
    expect(Math.abs(transitIn(M1.ra, M1.dec, SITE, at, night.end)!.getTime() - at.getTime())).toBeLessThan(1000)
  })
})

describe('the whole night for one object (#509)', () => {
  const night = tonight(SITE, EVENING)!
  const RULE = { minAltitude: 30, minMinutes: 60 }

  it('is the whole of the stretch the card\'s window is the rest of, with the crossing inside it and the curve between its ends', () => {
    // The card's window at 20:00 begins "now"; the object has been up since before that.
    const left = windowTonight(M1.ra, M1.dec, SITE, RULE, night, EVENING)!
    expect(left.start).toEqual(EVENING)
    const arc = nightArc(M1.ra, M1.dec, SITE, 30, night, left)
    const whole = longestWindow(M1.ra, M1.dec, SITE, 30, night.start, night.end)!
    expect(Math.abs(arc.start.getTime() - whole.start.getTime())).toBeLessThan(2000)
    expect(arc.start.getTime()).toBeLessThan(EVENING.getTime())
    expect(arc.end).toEqual(left.end)
    expect(arc.transit!.getTime()).toBeGreaterThan(arc.start.getTime())
    expect(arc.transit!.getTime()).toBeLessThan(arc.end.getTime())
    expect(arc.curve).toHaveLength(17)
    expect(arc.curve[0]!.at).toBe(arc.start.getTime())
    expect(arc.curve[16]!.at).toBe(arc.end.getTime())
    expect(Math.round(Math.max(...arc.curve.map((p) => p.altitude)))).toBe(whole.peak)
    expect(Math.min(...arc.curve.map((p) => p.altitude))).toBeGreaterThan(29.9)
  })

  it('an object that rises late and is still climbing at dawn has no crossing', () => {
    const arc = nightArc(M3.ra, M3.dec, SITE, 30, night, windowTonight(M3.ra, M3.dec, SITE, RULE, night, EVENING)!)
    expect(arc.transit).toBeNull()
    expect(arc.end).toEqual(night.end)
  })

  it('an object that is up twice in a night: the arc is the stretch the card speaks of, not the longer one that is over', () => {
    // The Cat's Eye from 41.7° north in December: high in the evening, under the pole
    // mid-night, high again before dawn. At 02:00 UTC the evening's stretch is over.
    const cat = { ra: 269.6, dec: 66.6 }
    const at = new Date('2026-12-21T02:00:00Z')
    const long = tonight(SITE, at)!
    const left = windowTonight(cat.ra, cat.dec, SITE, RULE, long, at)!
    const evening = longestWindow(cat.ra, cat.dec, SITE, 30, long.start, long.end)!
    expect(evening.end.getTime()).toBeLessThan(at.getTime())
    const arc = nightArc(cat.ra, cat.dec, SITE, 30, long, left)
    expect(arc.start).toEqual(left.start)
    expect(arc.end).toEqual(left.end)
    // Something of it is still to come, as the card says.
    expect(arcShape(arc, 30, at).ahead).not.toBeNull()
  })

  it('arcsOf gives an arc to each entry that is up tonight, around its own window, and to no other', () => {
    const settings = { site: SITE, rule: RULE } as SkySettings
    const entries = [
      { designation: 'M 1', ...M1 },
      { designation: 'M 3', ...M3 },
      { designation: 'low', ra: 270, dec: -34.8 },
    ] as CatalogueEntry[]
    const up = new Map(entries.flatMap((e) => {
      const w = windowTonight(e.ra, e.dec, SITE, RULE, night, EVENING)
      return w ? [[e.designation, w] as const] : []
    }))
    const arcs = arcsOf(entries, settings, EVENING, up)
    expect([...arcs.keys()]).toEqual(['M 1', 'M 3'])
    expect(arcs.get('M 1')!.end).toEqual(up.get('M 1')!.end)
    expect(arcs.get('M 3')!.start).toEqual(up.get('M 3')!.start)
  })

  it('arcsOf builds each arc around the window it is handed, for an object that is up twice in a night', () => {
    const cat = { designation: 'NGC 6543', ra: 269.6, dec: 66.6 } as CatalogueEntry
    const at = new Date('2026-12-21T02:00:00Z')
    const left = windowTonight(cat.ra, cat.dec, SITE, RULE, tonight(SITE, at)!, at)!
    const arc = arcsOf([cat], { site: SITE, rule: RULE } as SkySettings, at, new Map([[cat.designation, left]])).get(cat.designation)!
    expect(arc.start).toEqual(left.start)
    expect(arc.end).toEqual(left.end)
  })
})

describe('the arc as a drawing (#509)', () => {
  const at = (hour: number) => new Date(Date.UTC(2027, 0, 2, hour))
  // A night from 00:00 to 10:00; the object is up 02:00–08:00 and crosses at 05:00.
  const arc: NightArc = {
    night: { start: at(0), end: at(10) },
    start: at(2),
    end: at(8),
    transit: at(5),
    curve: [2, 3, 4, 5, 6, 7, 8].map((h) => ({ at: at(h).getTime(), altitude: 60 - 10 * Math.abs(h - 5) })),
  }
  const xs = (path: string) => [...path.matchAll(/[ML]([\d.]+) /g)].map((m) => Number(m[1]))
  const ys = (path: string) => [...path.matchAll(/[ML][\d.]+ ([\d.]+)/g)].map((m) => Number(m[1]))

  it('before dusk: the whole curve is to come, and there is no now', () => {
    const shape = arcShape(arc, 30, new Date(at(0).getTime() - 3_600_000))
    expect(shape.past).toBeNull()
    expect(xs(shape.ahead!)).toHaveLength(7)
    expect(shape.nowX).toBeNull()
    // Half-way through the night, standing on the curve's highest point.
    expect(shape.tick).toEqual({ x: (ARC_BOX.left + ARC_BOX.right) / 2, y: Math.min(...ys(shape.ahead!)), past: false })
  })

  it('the night is the width: dusk at the left, dawn at the right', () => {
    const shape = arcShape(arc, 30, at(0))
    expect(shape.nowX).toBe(ARC_BOX.left)
    expect(xs(shape.ahead!)[0]).toBeCloseTo(ARC_BOX.left + 0.2 * (ARC_BOX.right - ARC_BOX.left), 1)
    expect(xs(shape.ahead!)[6]).toBeCloseTo(ARC_BOX.left + 0.8 * (ARC_BOX.right - ARC_BOX.left), 1)
    expect(arcShape(arc, 30, at(10)).nowX).toBe(ARC_BOX.right)
  })

  it('under way: the curve is cut at now, and both parts meet there', () => {
    const shape = arcShape(arc, 30, new Date(at(6).getTime() + 1_800_000))
    const [past, ahead] = [xs(shape.past!), xs(shape.ahead!)]
    expect(past[past.length - 1]).toBe(ahead[0])
    expect(past[past.length - 1]).toBe(shape.nowX)
    expect(past.length + ahead.length).toBe(9)
    expect(shape.tick).toMatchObject({ x: (ARC_BOX.left + ARC_BOX.right) / 2, past: true })
  })

  it('a point that is exactly now ends the past and begins what is to come', () => {
    const shape = arcShape(arc, 30, at(4))
    expect(xs(shape.past!)).toHaveLength(3)
    expect(xs(shape.ahead!)).toHaveLength(5)
    expect(xs(shape.ahead!)[0]).toBe(shape.nowX)
  })

  it('after the window: nothing is to come', () => {
    const shape = arcShape(arc, 30, at(9))
    expect(shape.ahead).toBeNull()
    expect(xs(shape.past!)).toHaveLength(7)
  })

  it('higher is higher, inside the box, and the minimum altitude sits just above the base line', () => {
    const heights = ys(arcShape(arc, 30, at(0)).ahead!)
    expect(Math.min(...heights)).toBe(heights[3])
    expect(heights[0]).toBe(ARC_BOX.base - 2)
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(ARC_BOX.top)
    // A rule that asks for the zenith leaves no room to scale: the curve is flat, not NaN.
    expect(ys(arcShape(arc, 90, at(0)).ahead!).every((y) => y === ARC_BOX.base - 2)).toBe(true)
  })

  it('no crossing, no tick; a night that is no night draws nothing that is not a number', () => {
    expect(arcShape({ ...arc, transit: null }, 30, at(3)).tick).toBeNull()
    const flat = arcShape({ ...arc, night: { start: at(2), end: at(2) } }, 30, at(3))
    expect(`${flat.past}${flat.ahead}`).not.toContain('NaN')
  })

  it('in words: crossed, crosses, or does not, and never a flip', () => {
    const clock = { timeZone: 'UTC' }
    const crosses = arcLabel('now–08:00 · peak 60°', at(5), at(3), clock)
    expect(crosses).toMatch(/^Tonight, dusk to dawn: up now–08:00 · peak 60°, crosses the meridian at /)
    expect(arcLabel('now–08:00 · peak 60°', at(5), at(6), clock)).toContain(', crossed the meridian at ')
    expect(arcLabel('now–08:00 · peak 60°', at(5), at(6), clock, () => 'CAT')).toMatch(/ CAT$/)
    expect(arcLabel('now–08:00 · peak 60°', null, at(6), clock)).toBe('Tonight, dusk to dawn: up now–08:00 · peak 60°, does not cross the meridian tonight while it is up')
    expect(`${crosses}`).not.toMatch(/flip/i)
  })
})

describe('a length of time in words (#509)', () => {
  it('is hours and minutes, with whichever is nothing left out', () => {
    expect(durationWords(193 * MINUTE)).toBe('3h 13m')
    expect(durationWords(45 * MINUTE)).toBe('45m')
    expect(durationWords(120 * MINUTE)).toBe('2h')
    expect(durationWords(-5)).toBe('0m')
  })
})
