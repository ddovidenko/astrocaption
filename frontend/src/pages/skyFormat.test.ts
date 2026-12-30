import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MoonPhases, SkyWindow } from '../sky'
import type { MoonNight } from './moonTonight'
import type { SiteClock } from './siteClock'
import {
  clockTime,
  MONTH_LETTERS,
  monthsLabel,
  moonAhead,
  moonDetailLine,
  moonLine,
  moonPhaseWord,
  moonSince,
  neverLine,
  nowLine,
  pathLine,
  reasonLine,
  timeOn,
  windowLine,
} from './skyFormat'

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

describe('the Moon\'s lines (#458)', () => {
  const at = (iso: string) => new Date(iso)
  const rest = { start: at('2026-12-27T21:00:00Z'), end: at('2026-12-28T05:00:00Z') }
  const mine: SiteClock = { zone: undefined, label: null, note: null }
  const windhoek: SiteClock = { zone: 'Africa/Windhoek', label: 'CAT', note: "Times are the site's (CAT), 8 hours ahead of yours." }
  const night = (up: { start: Date; end: Date }[], lit = 0.8006, underWay = false): MoonNight => ({ lit, at: rest.start, rest, underWay, dawns: true, up })
  const SETS = at('2026-12-28T01:40:00Z')
  const RISES = at('2026-12-27T23:20:00Z')
  const sets = night([{ start: rest.start, end: SETS }])
  const rises = night([{ start: RISES, end: rest.end }])

  it('timeOn is a bare time on the reader\'s clock, and carries the letters on another', () => {
    expect(timeOn(SETS, mine)).toBe(clockTime(SETS))
    expect(timeOn(SETS, windhoek)).toBe(`${clockTime(SETS, { timeZone: 'Africa/Windhoek' })} CAT`)
  })

  it('the page line says how lit the Moon is and the first thing it does tonight', () => {
    expect(moonLine(sets, mine)).toBe(`Moon 80% lit · sets ${clockTime(SETS)}`)
    expect(moonLine(rises, mine)).toBe(`Moon 80% lit · rises ${clockTime(RISES)}`)
    expect(moonLine(night([rest]), mine)).toBe('Moon 80% lit · up all night')
    expect(moonLine(night([]), mine)).toBe('Moon 80% lit · down all night')
  })

  it('the dialog line adds the distance, and says a setting Moon is up until then', () => {
    expect(moonDetailLine(sets, 34, mine)).toBe(`Moon 80% lit · 34° away · up until ${clockTime(SETS)}`)
    expect(moonDetailLine(rises, 34, mine)).toBe(`Moon 80% lit · 34° away · rises ${clockTime(RISES)}`)
    expect(moonDetailLine(night([rest]), 112, mine)).toBe('Moon 80% lit · 112° away · up all night')
    expect(moonDetailLine(night([]), 34, mine)).toBe('Moon 80% lit · 34° away · down all night')
  })

  it('once the night is under way, "all night" would be untrue of it: until dawn', () => {
    // The Moon rose an hour ago: it was not up all night, and the chart shows that.
    expect(moonLine(night([rest], 0.8006, true), mine)).toBe('Moon 80% lit · up until dawn')
    expect(moonLine(night([], 0.8006, true), mine)).toBe('Moon 80% lit · down until dawn')
    expect(moonDetailLine(night([rest], 0.8006, true), 34, mine)).toBe('Moon 80% lit · 34° away · up until dawn')
    expect(moonDetailLine(night([], 0.8006, true), 34, mine)).toBe('Moon 80% lit · 34° away · down until dawn')
    // A rise or a set reads the same before and after dusk.
    expect(moonLine({ ...sets, underWay: true }, mine)).toBe(moonLine(sets, mine))
  })

  it('where it is dark for days no dawn is coming: the stretch looked at, in hours (#501)', () => {
    const day = { start: rest.start, end: new Date(rest.start.getTime() + 24 * 3_600_000) }
    const polar: MoonNight = { lit: 0.8006, at: day.start, rest: day, underWay: true, dawns: false, up: [day] }
    expect(moonLine(polar, mine)).toBe('Moon 80% lit · up for the next 24 hours')
    expect(moonLine({ ...polar, up: [] }, mine)).toBe('Moon 80% lit · down for the next 24 hours')
    expect(moonDetailLine(polar, 34, mine)).toBe('Moon 80% lit · 34° away · up for the next 24 hours')
    // Before such a stretch begins it is still "all night".
    expect(moonLine({ ...polar, underWay: false }, mine)).toBe('Moon 80% lit · up all night')
  })

  it('on a site\'s clock the time has its letters, in both lines', () => {
    const there = `${clockTime(SETS, { timeZone: 'Africa/Windhoek' })} CAT`
    expect(moonLine(sets, windhoek)).toBe(`Moon 80% lit · sets ${there}`)
    expect(moonDetailLine(sets, 34, windhoek)).toBe(`Moon 80% lit · 34° away · up until ${there}`)
  })

  it('the percentage is a whole number, 0 and 100 included', () => {
    expect(moonLine(night([], 0.004), mine)).toBe('Moon 0% lit · down all night')
    expect(moonLine(night([], 0.996), mine)).toBe('Moon 100% lit · down all night')
    expect(moonLine(night([], 0.255), mine)).toBe('Moon 26% lit · down all night')
  })

  it('with no dark stretch, the lines are what can still be said', () => {
    const none: MoonNight = { lit: 0.8006, at: rest.start, rest: null, underWay: false, dawns: true, up: [] }
    expect(moonLine(none, mine)).toBe('Moon 80% lit')
    expect(moonDetailLine(none, 34, mine)).toBe('Moon 80% lit · 34° away')
  })
})

describe('the Moon\'s phase in words (#458)', () => {
  const at = (iso: string) => new Date(iso)
  const NOW = at('2026-12-27T21:00:00Z')
  /** That evening: full was on the 24th at 01:28, new comes on 7 January at 20:24. */
  const waning: MoonPhases = {
    waxing: false,
    lastNew: at('2026-12-09T00:52:00Z'),
    nextNew: at('2027-01-07T20:24:00Z'),
    lastFull: at('2026-12-24T01:28:00Z'),
    nextFull: at('2027-01-22T12:17:00Z'),
  }
  const mine: SiteClock = { zone: undefined, label: null, note: null }
  const rest = { start: NOW, end: at('2026-12-28T05:00:00Z') }
  const night: MoonNight = { lit: 0.78, at: NOW, rest, underWay: true, dawns: true, up: [rest] }

  it('says waxing or waning, or new or full within half a day of one', () => {
    expect(moonPhaseWord(waning, NOW)).toBe('waning')
    expect(moonPhaseWord({ ...waning, waxing: true }, NOW)).toBe('waxing')
    expect(moonPhaseWord(waning, at('2026-12-24T10:00:00Z'))).toBe('full') // 8.5 h after
    expect(moonPhaseWord(waning, at('2027-01-07T10:00:00Z'))).toBe('new') // 10.4 h before
    expect(moonPhaseWord(waning, at('2026-12-24T14:00:00Z'))).toBe('waning') // 12.5 h after
  })

  it('the page line carries the word after the percentage', () => {
    expect(moonLine(night, mine, 'waning')).toBe('Moon 78% lit, waning · up until dawn')
    expect(moonLine(night, mine)).toBe('Moon 78% lit · up until dawn')
    expect(moonLine({ ...night, rest: null, underWay: false, dawns: true, up: [] }, mine, 'waning')).toBe('Moon 78% lit, waning')
  })

  it('counts whole days to the next new and the next full, the nearer first', () => {
    expect(moonAhead(waning, NOW)).toBe('new in 11 days · full in 26 days')
    const waxing = { ...waning, waxing: true, nextFull: at('2026-12-31T21:00:00Z'), nextNew: at('2027-01-15T21:00:00Z') }
    expect(moonAhead(waxing, NOW)).toBe('full in 4 days · new in 19 days')
  })

  it('one day is a day, and under half a day is today', () => {
    const soon = { ...waning, nextNew: at('2026-12-28T20:00:00Z'), nextFull: at('2026-12-28T06:00:00Z') }
    expect(moonAhead(soon, NOW)).toBe('full today · new in 1 day')
  })

  it('and how long since the last of each, the more recent first', () => {
    expect(moonSince(waning, NOW)).toBe('Full 4 days ago · New 19 days ago')
    const fresh = { ...waning, lastNew: at('2026-12-27T15:00:00Z'), lastFull: at('2026-12-26T20:00:00Z') }
    expect(moonSince(fresh, NOW)).toBe('New today · Full 1 day ago')
  })

  it('a passing that is still to come as the page is read is today\'s, not a day ago', () => {
    // Read at eight in the morning, described for the night 16 hours on: the Moon is full
    // three hours from now, which is 13 hours before that night's middle.
    const read = at('2027-07-18T13:00:00Z')
    const tonight = at('2027-07-19T05:00:00Z')
    const morning = { ...waning, lastFull: at('2027-07-18T15:48:00Z'), lastNew: at('2027-07-04T03:00:00Z') }
    expect(moonSince(morning, tonight)).toBe('Full 1 day ago · New 15 days ago')
    expect(moonSince(morning, tonight, read)).toBe('Full today · New 15 days ago')
    // One that has happened by the time of reading is counted as ever.
    expect(moonSince(morning, tonight, at('2027-07-18T16:00:00Z'))).toBe('Full 1 day ago · New 15 days ago')
  })

  it('says nothing where the dates are not numbers', () => {
    const none = { ...waning, nextNew: at('x'), nextFull: at('x'), lastNew: at('x'), lastFull: at('x') }
    expect(moonAhead(none, NOW)).toBe('')
    expect(moonSince(none, NOW)).toBe('')
  })
})
