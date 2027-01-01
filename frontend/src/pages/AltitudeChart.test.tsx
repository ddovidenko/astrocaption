// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { longestWindow, nightCurve, tonight, type Night, type SkyWindow } from '../sky'
import AltitudeChart from './AltitudeChart'
import { hourLabels, NARROW_LABEL, PICTURE, WIDE_LABEL } from './chartHours'
import { clockTime } from './skyFormat'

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
      nowAltitude={25}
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
    const below = show({ points: low(), window: null, nowAltitude: -12 })
    expect(below.querySelector('line.now-line')).toBeTruthy()
    expect(below.querySelector('circle.now-dot')).toBeNull()
  })

  it('puts the dot at the altitude it is given, not between two samples (#457)', () => {
    // 45° is half way up the plot, which runs from 12 at the zenith to 212 at the horizon.
    expect(show({ nowAltitude: 45 }).querySelector('circle.now-dot')!.getAttribute('cy')).toBe('112')
    cleanup()
    // A hair under the horizon is under it, whatever the samples either side would suggest.
    expect(show({ nowAltitude: -0.05 }).querySelector('circle.now-dot')).toBeNull()
    cleanup()
    expect(show({ nowAltitude: 0 }).querySelector('circle.now-dot')!.getAttribute('cy')).toBe('212')
  })

  it('draws nothing for a curve with no extent in time (#457)', () => {
    const points = nightCurve(M42.ra, M42.dec, zurich, night)
    for (const few of [[], points.slice(0, 1)]) {
      const view = render(<AltitudeChart points={few} minAltitude={30} window={null} now={NINE} nowAltitude={25} label="x" />)
      expect(view.container.innerHTML).toBe('')
      cleanup()
    }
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

  // Which hours are written is `hourLabels`' to say (chartHours.test.ts); here, that the chart
  // writes them, once for each size of type, each with its tick.
  describe('the hours along the bottom (#457)', () => {
    const hours = (svg: Element, size: 'wide' | 'narrow') => [...svg.querySelectorAll(`.hours.${size} .hour-label`)]

    it('are whole hours on the clock, written once for each size of type', () => {
      const svg = show()
      expect(svg.querySelectorAll('.hours')).toHaveLength(2)
      for (const size of ['wide', 'narrow'] as const) {
        const labels = hours(svg, size).map((t) => t.textContent!)
        expect(labels.length, size).toBeGreaterThanOrEqual(4)
        expect(labels.every((label) => /^\d{1,2}:00(\s?[AP]M)?$/.test(label)), size).toBe(true)
        expect(new Set(labels).size, size).toBe(labels.length)
        // Every one that is written has its tick, and no tick stands without its hour.
        expect(svg.querySelectorAll(`.hours.${size} .hour-tick`), size).toHaveLength(labels.length)
      }
      // The larger type has room for fewer.
      expect(hours(svg, 'narrow').length).toBeLessThan(hours(svg, 'wide').length)
    })

    it('are those the rule gives for the chart and the room a label takes', () => {
      const points = nightCurve(M42.ra, M42.dec, zurich, night)
      const [first, last] = [points[0]!.at.getTime(), points.at(-1)!.at.getTime()]
      const svg = show()
      for (const [size, width] of [['wide', WIDE_LABEL], ['narrow', NARROW_LABEL]] as const) {
        const expected = hourLabels(first, last, width)
        expect(hours(svg, size)).toHaveLength(expected.length)
        // Centred on its hour, and whole inside the picture.
        const xs = hours(svg, size).map((t) => Number(t.getAttribute('x')))
        expect(xs.every((x) => x - width / 2 >= 0 && x + width / 2 <= 600), size).toBe(true)
        expect(hours(svg, size).every((t) => t.getAttribute('text-anchor') === 'middle')).toBe(true)
      }
    })

    it.each([
      ['an hour of darkness', '2026-06-21T23:20:00Z', 60, 3],
      ['a few minutes of darkness', '2026-06-21T23:02:00Z', 6, 2],
    ])('a short night has as many hours on a phone as the chart holds: %s', (_name, from, minutes, count) => {
      const zone = process.env.TZ
      process.env.TZ = 'UTC'
      try {
        // High summer at 49° N: the chart is the dark stretch and an hour either side.
        const start = new Date(from)
        const short = { start, end: new Date(start.getTime() + minutes * 60_000) }
        const svg = show({ points: nightCurve(M42.ra, M42.dec, zurich, short), window: null, now: start })
        expect(hours(svg, 'narrow')).toHaveLength(count)
      } finally {
        if (zone === undefined) delete process.env.TZ
        else process.env.TZ = zone
      }
    })
  })
  it('writes the hours of the site clock when it is given one (#451)', () => {
    const zone = process.env.TZ
    process.env.TZ = 'America/Chicago'
    try {
      const svg = show({ zone: 'Africa/Windhoek' })
      const points = nightCurve(M42.ra, M42.dec, zurich, night)
      const expected = hourLabels(points[0]!.at.getTime(), points.at(-1)!.at.getTime(), WIDE_LABEL, 'Africa/Windhoek')
      const labels = [...svg.querySelectorAll('.hours.wide .hour-label')].map((t) => t.textContent)
      expect(labels).toEqual(expected.map((ms) => clockTime(new Date(ms), { timeZone: 'Africa/Windhoek' })))
      expect(labels.length).toBeGreaterThanOrEqual(4)
      // Not this device's: the same instants read two hours earlier... eight, in Chicago.
      expect(labels).not.toEqual(expected.map((ms) => clockTime(new Date(ms))))
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })

  describe('the Moon\'s curve (#458)', () => {
    const base = nightCurve(M42.ra, M42.dec, zurich, night)
    const withMoon = (up: (i: number) => boolean) => base.map((p, i) => ({ ...p, moon: up(i) ? 20 : -20 }))
    const moonPath = (svg: Element) => svg.querySelector('.moon-curve')?.getAttribute('d') ?? null

    it('is drawn where the Moon is above the horizon, under the object\'s own curve', () => {
      const svg = show({ points: withMoon((i) => i >= 10 && i < 40) })
      const d = moonPath(svg)!
      expect(d.match(/M/g)).toHaveLength(1)
      expect(d.split('L')).toHaveLength(30)
      const paths = [...svg.querySelectorAll('path')].map((path) => path.getAttribute('class'))
      expect(paths.indexOf('moon-curve')).toBeLessThan(paths.indexOf('curve'))
    })

    it('comes in as many pieces as the Moon is up for', () => {
      const d = moonPath(show({ points: withMoon((i) => i < 20 || i >= 60) }))!
      expect(d.match(/M/g)).toHaveLength(2)
    })

    it('is not drawn at all for a Moon that stays down', () => {
      expect(moonPath(show({ points: withMoon(() => false) }))).toBeNull()
    })

    it('leaves the object\'s curve as it was', () => {
      const plain = show({ points: withMoon(() => false) }).querySelector('.curve')!.getAttribute('d')
      cleanup()
      expect(show({ points: withMoon(() => true) }).querySelector('.curve')!.getAttribute('d')).toBe(plain)
    })

    it('real points: from Zurich on the tests\' evening the Moon rises during the chart and stays up', () => {
      const d = moonPath(show())!
      expect(d.match(/M/g)).toHaveLength(1)
    })
  })
})

describe('AltitudeChart: the meridian and the window\'s curve (#509)', () => {
  const at = (h: number) => new Date(Date.UTC(2026, 11, 27, 18 + h))
  const points = Array.from({ length: 13 }, (_, h) => ({ at: at(h), altitude: 70 - 10 * Math.abs(h - 6), sun: -30, moon: -10 }))
  const window = { start: at(2), end: at(10), peak: 70, path: ['E', 'S', 'W'] }
  const draw = (extra: Partial<Parameters<typeof AltitudeChart>[0]>) =>
    render(<AltitudeChart points={points as never} minAltitude={30} window={window as never} now={at(1)} nowAltitude={20} label="x" {...extra} />).container

  it('draws a line with its word where the object crosses the meridian, and none without a crossing', () => {
    expect(draw({}).querySelector('.meridian-line, .meridian-label')).toBeNull()
    cleanup()
    const chart = draw({ transit: at(6) })
    const line = chart.querySelector('line.meridian-line')!
    // Half-way along the plot.
    expect(Number(line.getAttribute('x1'))).toBeCloseTo((PICTURE.left + PICTURE.right) / 2, 0)
    expect(chart.querySelector('text.meridian-label')!.getAttribute('text-anchor')).toBe('start')
    cleanup()
    // Near the right edge the word goes to the left of the line; off the chart there is no line.
    expect(draw({ transit: at(12) }).querySelector('text.meridian-label')!.getAttribute('text-anchor')).toBe('end')
    cleanup()
    expect(draw({ transit: at(20) }).querySelector('.meridian-line')).toBeNull()
  })

  it('draws the curve again in the accent inside the window, cut to it; with no window, once', () => {
    const chart = draw({})
    const bright = chart.querySelector('path.curve-window')!
    const clip = chart.querySelector('clipPath')!
    expect(bright.getAttribute('clip-path')).toBe(`url(#${clip.id})`)
    const [band, cut] = [chart.querySelector('rect.window-band')!, clip.querySelector('rect')!]
    expect([cut.getAttribute('x'), cut.getAttribute('width')]).toEqual([band.getAttribute('x'), band.getAttribute('width')])
    cleanup()
    expect(draw({ window: null }).querySelector('.curve-window, clipPath')).toBeNull()
  })

  it('fills under the curve inside the window, and under the Moon where it is up', () => {
    const chart = draw({ transit: at(6) })
    const area = chart.querySelector('path.curve-area')!
    expect(area.getAttribute('clip-path')).toBe(chart.querySelector('path.curve-window')!.getAttribute('clip-path'))
    // Closed down to the horizon at both ends.
    expect(area.getAttribute('d')).toMatch(new RegExp(`^M[\\d.]+ ${PICTURE.bottom} L.+ ${PICTURE.bottom}Z$`))
    expect(chart.querySelector('.moon-area')).toBeNull() // this Moon stays down
    cleanup()
    expect(draw({ window: null }).querySelector('.curve-area')).toBeNull()
  })

  it('marks the window\'s ends and the crossing with dots and their times, on the curve', () => {
    const chart = draw({ transit: at(6) })
    const dots = [...chart.querySelectorAll('circle.mark-dot')]
    expect(dots).toHaveLength(3)
    // The ends are at the window's altitude there (50° and 30° on this curve), the crossing at the top.
    const ys = dots.map((dot) => Number(dot.getAttribute('cy')))
    expect(ys[2]).toBeLessThan(Math.min(ys[0]!, ys[1]!))
    expect([...chart.querySelectorAll('.chart-note')].map((el) => el.textContent)).toEqual([
      clockTime(at(2)),
      clockTime(at(10)),
      `70° · ${clockTime(at(6))}`,
    ])
    cleanup()
    // A window under way: its start is a dot without a time. No window: no marks but the crossing's.
    expect([...draw({ now: at(3), transit: at(6) }).querySelectorAll('.chart-note')]).toHaveLength(2)
    cleanup()
    expect(draw({ window: null }).querySelector('.mark')).toBeNull()
    cleanup()
    // A crossing close to an end of the window: that end keeps its dot and leaves its time out,
    // which the crossing's note would lie over.
    const close = draw({ transit: at(2.5) })
    expect(close.querySelectorAll('circle.mark-dot')).toHaveLength(3)
    expect([...close.querySelectorAll('.chart-note')].map((el) => el.textContent)).toHaveLength(2)
    expect(close.querySelector('.mark-start .chart-note')).toBeNull()
    cleanup()
    // A little further off, that end's time runs away from the crossing and is kept.
    expect(draw({ transit: at(3.5) }).querySelectorAll('.chart-note')).toHaveLength(3)
  })
})
