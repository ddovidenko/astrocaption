import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SkyWindow } from '../sky'
import { clockTime, MONTH_LETTERS, monthsLabel, neverLine, nowLine, pathLine, reasonLine, windowLine } from './skyFormat'

const w: SkyWindow = { start: new Date('2026-12-27T19:10:00Z'), end: new Date('2026-12-28T03:20:00Z'), peak: 47, path: ['ESE', 'S', 'WSW'] }
const utc = { locale: 'en-GB', timeZone: 'UTC' }
const months = (...on: number[]) => Array.from({ length: 12 }, (_, i) => on.includes(i))

describe('windowLine', () => {
  it('prints the window and its peak', () => {
    expect(windowLine(w, new Date('2026-12-27T15:00:00Z'), utc)).toBe('19:10–03:20 · peak 47°')
  })

  it('a window under way starts now', () => {
    expect(windowLine(w, new Date('2026-12-27T19:10:00Z'), utc)).toBe('now–03:20 · peak 47°')
    expect(windowLine(w, new Date('2026-12-27T23:00:00Z'), utc)).toBe('now–03:20 · peak 47°')
    expect(windowLine(w, new Date('2026-12-27T19:09:59Z'), utc)).toBe('19:10–03:20 · peak 47°')
  })

  it("is in the reader's time zone and habit", () => {
    const line = windowLine(w, new Date('2026-12-27T15:00:00Z'), { locale: 'en-US', timeZone: 'America/Los_Angeles' })
    expect(line).toMatch(/^11:10\s?AM–7:20\s?PM · peak 47°$/)
    expect(windowLine(w, new Date('2026-12-27T15:00:00Z'), { locale: 'en-GB', timeZone: 'Australia/Sydney' })).toBe('06:10–14:20 · peak 47°')
  })

  it('uses the browser when no clock is given', () => {
    expect(windowLine(w, new Date('2026-12-27T15:00:00Z'))).toMatch(/^.+–.+ · peak 47°$/)
  })
})

describe("the browser's own clock", () => {
  afterEach(() => vi.restoreAllMocks())
  const afternoon = new Date('2026-12-27T15:00:00Z')

  it('builds its formatter once for a grid of cards', () => {
    windowLine(w, afternoon) // whatever came before, the formatter for this zone exists now
    const built = vi.spyOn(Intl, 'DateTimeFormat')
    for (let card = 0; card < 50; card++) windowLine(w, afternoon)
    expect(built).not.toHaveBeenCalled()
  })

  it("follows the computer's time zone when it changes while the page is open", () => {
    windowLine(w, afternoon)
    // The zone moved: the offset the browser reports is no longer the one the formatter was built in.
    const offset = new Date().getTimezoneOffset()
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(offset + 60)
    const built = vi.spyOn(Intl, 'DateTimeFormat')
    windowLine(w, afternoon)
    expect(built).toHaveBeenCalledTimes(1)
    windowLine(w, afternoon)
    expect(built).toHaveBeenCalledTimes(1)
  })

  it('a named zone is not rebuilt for that', () => {
    windowLine(w, afternoon, utc)
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-720)
    const built = vi.spyOn(Intl, 'DateTimeFormat')
    expect(windowLine(w, afternoon, utc)).toBe('19:10–03:20 · peak 47°')
    expect(built).not.toHaveBeenCalled()
  })
})

describe('pathLine', () => {
  it('joins the compass points with arrows', () => {
    expect(pathLine(w)).toBe('ESE → S → WSW')
    expect(pathLine({ ...w, path: ['S', 'SW'] })).toBe('S → SW')
    expect(pathLine({ ...w, path: ['S'] })).toBe('S')
  })
})

describe('neverLine', () => {
  it('names the minimum', () => {
    expect(neverLine(30)).toBe('Never above 30° from here')
    expect(neverLine(0)).toBe('Never above 0° from here')
  })
})

describe('monthsLabel', () => {
  it('has twelve letters for the strip', () => {
    expect(MONTH_LETTERS.join('')).toBe('JFMAMJJASOND')
  })

  it('says one run as a span, round the end of the year too', () => {
    expect(monthsLabel(months(10, 11, 0, 1))).toBe('Best November to February')
    expect(monthsLabel(months(2, 3, 4))).toBe('Best March to May')
    expect(monthsLabel(months(11, 0))).toBe('Best December to January')
  })

  it('says one month by itself', () => {
    expect(monthsLabel(months(5))).toBe('Best in June')
  })

  it('says several runs in calendar order', () => {
    expect(monthsLabel(months(2, 3, 8, 9))).toBe('Best March to April and September to October')
    expect(monthsLabel(months(0, 4, 5, 9))).toBe('Best in January, May to June and October')
  })

  it('says all and none in words', () => {
    expect(monthsLabel(months(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11))).toBe('Good all year')
    expect(monthsLabel(months())).toBe('No month is good enough from here')
  })
})

describe('windowLine on a clock that is not the reader\'s (#451)', () => {
  const w = { start: new Date('2026-12-27T19:10:00Z'), end: new Date('2026-12-28T00:35:00Z'), peak: 72, peakAt: new Date('2026-12-27T22:00:00Z'), path: ['ENE', 'N', 'WNW'] }
  const windhoek = { locale: 'en-GB', timeZone: 'Africa/Windhoek' }

  it('writes the zone after the times', () => {
    expect(windowLine(w, new Date('2026-12-27T15:00:00Z'), windhoek, 'CAT')).toBe('21:10–02:35 CAT · peak 72°')
    expect(windowLine(w, new Date('2026-12-27T20:00:00Z'), windhoek, 'CAT')).toBe('now–02:35 CAT · peak 72°')
  })

  it('takes the letters in force at each time, and writes both when they differ', () => {
    const la = { locale: 'en-US', timeZone: 'America/Los_Angeles' }
    // The night Los Angeles goes back to standard time: 9 PM PDT to 3 AM PST.
    const night = { ...w, start: new Date('2026-11-01T04:00:00Z'), end: new Date('2026-11-01T11:00:00Z') }
    const letters = (at: Date) => (at.getTime() < Date.parse('2026-11-01T09:00:00Z') ? 'PDT' : 'PST')
    expect(windowLine(night, new Date('2026-11-01T02:00:00Z'), la, letters)).toBe('9:00 PM PDT–3:00 AM PST · peak 72°')
    expect(windowLine(night, new Date('2026-11-01T05:00:00Z'), la, letters)).toBe('now–3:00 AM PST · peak 72°')
    // An ordinary night: once, after the end.
    expect(windowLine(w, new Date('2026-12-27T15:00:00Z'), windhoek, () => 'CAT')).toBe('21:10–02:35 CAT · peak 72°')
    expect(windowLine(w, new Date('2026-12-27T15:00:00Z'), windhoek, () => null)).toBe('21:10–02:35 · peak 72°')
  })

  it('writes none when there is none to write', () => {
    expect(windowLine(w, new Date('2026-12-27T15:00:00Z'), windhoek, null)).toBe('21:10–02:35 · peak 72°')
    expect(windowLine(w, new Date('2026-12-27T15:00:00Z'), windhoek)).toBe('21:10–02:35 · peak 72°')
  })
})

describe('nowLine', () => {
  it('prints the altitude, the azimuth and its compass point, in whole degrees', () => {
    expect(nowLine({ altitude: 38.4, azimuth: 131.2 })).toBe('Now: alt 38°, az 131° (SE)')
    expect(nowLine({ altitude: 89.6, azimuth: 180 })).toBe('Now: alt 90°, az 180° (S)')
  })

  it('never prints 360', () => {
    expect(nowLine({ altitude: 0.2, azimuth: 359.7 })).toBe('Now: alt 0°, az 0° (N)')
  })

  it('says below the horizon for anything under it, before rounding', () => {
    expect(nowLine({ altitude: -0.4, azimuth: 90 })).toBe('Now: below the horizon')
    expect(nowLine({ altitude: -40, azimuth: 10 })).toBe('Now: below the horizon')
    expect(nowLine({ altitude: 0, azimuth: 90 })).toBe('Now: alt 0°, az 90° (E)')
  })

  it('never prints a number that is not one (#457)', () => {
    expect(nowLine({ altitude: NaN, azimuth: 90 })).toBe('Now: position not known')
    expect(nowLine({ altitude: 30, azimuth: NaN })).toBe('Now: position not known')
    expect(nowLine({ altitude: Infinity, azimuth: 90 })).toBe('Now: position not known')
  })
})

describe('reasonLine', () => {
  const rule = { minAltitude: 30, minMinutes: 30 }

  it('says each reason in a few words, with the rule in it', () => {
    expect(reasonLine('too-low', rule)).toBe('Does not qualify tonight: it stays below 30°.')
    expect(reasonLine('too-short', { minAltitude: 70, minMinutes: 60 })).toBe('Does not qualify tonight: above 70° for less than 60 min.')
    expect(reasonLine('over', rule)).toBe('Does not qualify tonight: its time above 30° has passed.')
    // True of an object that is up there now and of one that will be again (#457): "is left"
    // read as if it were still up.
    expect(reasonLine('ending', rule)).toBe('Does not qualify tonight: the rest of the night has less than 30 min above 30°.')
    expect(reasonLine('no-darkness', rule)).toBe('Does not qualify tonight: the sky does not get dark.')
  })
})

describe('clockTime', () => {
  it("is the window line's own time, for the chart's axis", () => {
    expect(clockTime(new Date('2026-12-27T19:10:00Z'), utc)).toBe('19:10')
    expect(clockTime(new Date('2026-12-27T19:10:00Z'), { locale: 'en-US', timeZone: 'America/Los_Angeles' })).toMatch(/^11:10\s?AM$/)
    expect(windowLine(w, new Date('2026-12-27T15:00:00Z'), utc).startsWith(clockTime(w.start, utc))).toBe(true)
  })
})
