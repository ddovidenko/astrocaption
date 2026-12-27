// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { longestWindow, nightCurve, tonight, type Night, type SkyWindow } from '../sky'
import AltitudeChart from './AltitudeChart'

afterEach(cleanup)

const zurich = { latitude: 47.37, longitude: 8.54 }
const M42 = { ra: 83.8187, dec: -5.3897 }
const OMEGA_CEN = { ra: 201.6912, dec: -47.4769 }
const NINE = new Date('2026-12-27T21:00:00Z')
const night: Night = tonight(zurich, NINE)!
const window42: SkyWindow = longestWindow(M42.ra, M42.dec, zurich, 30, night.start, night.end)!

function show(over: Partial<Parameters<typeof AltitudeChart>[0]> = {}) {
  const view = render(
    <AltitudeChart
      points={nightCurve(M42.ra, M42.dec, zurich, night)}
      minAltitude={30}
      window={window42}
      now={NINE}
      label="Altitude of M 42 tonight. 21:27–01:46 · peak 37°"
      {...over}
    />,
  )
  return view.container.querySelector('svg')!
}
const low = () => nightCurve(OMEGA_CEN.ra, OMEGA_CEN.dec, zurich, night)
const numbers = (svg: Element, names: string[]) =>
  [...svg.querySelectorAll('*')].flatMap((el) => names.map((n) => el.getAttribute(n)).filter((v): v is string => v !== null).map(Number))

describe('AltitudeChart (#444)', () => {
  it('is one image named by its label, with its own text kept from a screen reader', () => {
    const svg = show()
    expect(screen.getByRole('img', { name: 'Altitude of M 42 tonight. 21:27–01:46 · peak 37°' })).toBe(svg)
    expect(svg.getAttribute('viewBox')).toBe('0 0 600 240')
    const texts = [...svg.querySelectorAll('text')]
    expect(texts.length).toBeGreaterThan(0)
    expect(texts.every((t) => t.closest('[aria-hidden="true"]') !== null)).toBe(true)
  })

  it('draws the curve only above the horizon', () => {
    const d = show().querySelector('path.curve')!.getAttribute('d')!
    expect(d).toMatch(/^M[\d. ,-]+(L[\d. ,-]+)+/)
    cleanup()
    expect(show({ points: low(), window: null }).querySelector('path.curve')).toBeNull()
  })

  it('writes the minimum on its dashed line', () => {
    const svg = show()
    expect(svg.querySelector('line.min-line')).toBeTruthy()
    expect(svg.querySelector('.min-label')!.textContent).toBe('30°')
    cleanup()
    const high = show({ minAltitude: 70 })
    expect(high.querySelector('.min-label')!.textContent).toBe('70°')
    // Higher on the chart than 30° was.
    expect(Number(high.querySelector('line.min-line')!.getAttribute('y1'))).toBeLessThan(Number(svg.querySelector('line.min-line')!.getAttribute('y1')))
  })

  it('marks the window when there is one, and not otherwise', () => {
    const svg = show()
    const band = svg.querySelectorAll('rect.window-band')
    expect(band).toHaveLength(1)
    const x = Number(band[0]!.getAttribute('x'))
    const width = Number(band[0]!.getAttribute('width'))
    expect(width).toBeGreaterThan(0)
    // About 4 h 19 min of a 13 h 47 min chart.
    const plot = Number(svg.querySelector('rect.plot')!.getAttribute('width'))
    expect(width / plot).toBeGreaterThan(0.25)
    expect(width / plot).toBeLessThan(0.37)
    expect(x).toBeGreaterThan(Number(svg.querySelector('rect.plot')!.getAttribute('x')))
    cleanup()
    expect(show({ window: null }).querySelector('rect.window-band')).toBeNull()
  })

  it('shades day or twilight, then night, then twilight or day again', () => {
    const kinds = [...show().querySelectorAll('rect.sky')].map((r) => r.getAttribute('class')!.replace('sky ', ''))
    expect(kinds.every((kind, i) => i === 0 || kind !== kinds[i - 1])).toBe(true) // one rect per stretch
    expect(kinds.filter((kind) => kind === 'sky-night')).toHaveLength(1)
    expect(kinds[0]).not.toBe('sky-night')
    expect(kinds.at(-1)).not.toBe('sky-night')
    expect(kinds).toContain('sky-twilight')
  })

  it('has a now line and dot while now is on the chart and the object is up', () => {
    const up = show()
    expect(up.querySelector('line.now-line')).toBeTruthy()
    expect(up.querySelector('circle.now-dot')).toBeTruthy()
    cleanup()
    const noon = show({ now: new Date('2026-12-28T12:00:00Z') })
    expect(noon.querySelector('.now-line, .now-dot')).toBeNull()
    cleanup()
    const below = show({ points: low(), window: null })
    expect(below.querySelector('line.now-line')).toBeTruthy()
    expect(below.querySelector('circle.now-dot')).toBeNull()
  })

  it('keeps everything inside the viewBox, with no number that is not one', () => {
    for (const over of [{}, { points: low(), window: null }, { minAltitude: 0 }, { minAltitude: 89 }]) {
      const svg = show(over)
      const xs = numbers(svg, ['x', 'x1', 'x2', 'cx'])
      const ys = numbers(svg, ['y', 'y1', 'y2', 'cy'])
      expect(xs.length).toBeGreaterThan(10)
      expect(xs.every((v) => v >= 0 && v <= 600)).toBe(true)
      expect(ys.every((v) => v >= 0 && v <= 240)).toBe(true)
      expect(svg.outerHTML).not.toMatch(/NaN|Infinity|undefined/)
      cleanup()
    }
  })

  it('labels whole hours along the bottom', () => {
    const labels = [...show().querySelectorAll('.hour-label')].map((t) => t.textContent!)
    expect(labels.length).toBeGreaterThanOrEqual(4)
    expect(labels.every((label) => /^\d{1,2}:00(\s?[AP]M)?$/.test(label))).toBe(true)
    expect(new Set(labels).size).toBe(labels.length)
  })

  it('writes no hour so near an edge that it would be cut off', () => {
    // An hour label is centred on its hour and, in a phone's larger type, some 80 units wide
    // ("12:00 AM"): none may start within half of that of either end of the picture.
    const xs = [...show().querySelectorAll('.hour-label')].map((t) => Number(t.getAttribute('x')))
    expect(xs.every((x) => x >= 40 + 40 && x <= 590 - 40)).toBe(true) // the plot runs from 40 to 590
    // Every one that is written has its tick, and no tick stands without its hour.
    expect(show().querySelectorAll('.hour-tick')).toHaveLength(xs.length)
  })

  it('labels whole hours where the clock is 45 minutes off the hour from UTC', () => {
    const zone = process.env.TZ
    process.env.TZ = 'Asia/Kathmandu' // UTC+5:45
    try {
      const labels = [...show().querySelectorAll('.hour-label')].map((t) => t.textContent!)
      expect(labels.length).toBeGreaterThanOrEqual(4)
      expect(labels.every((label) => /^\d{1,2}:00(\s?[AP]M)?$/.test(label))).toBe(true)
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })

  it("leaves out an hour whose label a phone's larger type would cut off", () => {
    const zone = process.env.TZ
    process.env.TZ = 'UTC'
    try {
      // The chart runs 20:26 to 04:26: 04:00 is 26 minutes, some 30 units, from its right end.
      const night = { start: new Date('2026-12-27T21:26:00Z'), end: new Date('2026-12-28T03:26:00Z') }
      const svg = show({ points: nightCurve(M42.ra, M42.dec, zurich, night), window: null })
      const labels = [...svg.querySelectorAll('.hour-label')]
      expect(labels).toHaveLength(3) // ten, midnight and two, in whatever habit the locale has
      expect(labels.some((t) => /^0?4:00/.test(t.textContent!))).toBe(false)
      expect(labels.every((t) => Number(t.getAttribute('x')) <= 590 - 40)).toBe(true)
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })

  it.each([
    ['an hour of darkness', '2026-06-21T23:20:00Z', 60],
    // The chart runs 22:02 to 00:08: its one whole hour clear of the edges is 23:00, an odd one.
    ['a few minutes of darkness, with only an odd hour on the chart', '2026-06-21T23:02:00Z', 6],
  ])('a short night still has an hour a phone will show: %s', (_name, from, minutes) => {
    const zone = process.env.TZ
    process.env.TZ = 'UTC'
    try {
      // High summer at 49° N: the chart is the dark stretch and an hour either side.
      const start = new Date(from)
      const short = { start, end: new Date(start.getTime() + minutes * 60_000) }
      const labels = [...show({ points: nightCurve(M42.ra, M42.dec, zurich, short), window: null, now: start }).querySelectorAll('.hour-label')]
      expect(labels.length).toBeGreaterThanOrEqual(1)
      expect(labels[0]!.classList.contains('minor')).toBe(false)
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })

  it('marks every other hour as one a narrow window can leave out', () => {
    const labels = [...show().querySelectorAll('.hour-label')]
    const minor = labels.map((t) => t.classList.contains('minor'))
    expect(minor.filter(Boolean).length).toBeGreaterThanOrEqual(1)
    expect(minor.every((is, i) => i === 0 || is !== minor[i - 1])).toBe(true) // alternating
  })
})
