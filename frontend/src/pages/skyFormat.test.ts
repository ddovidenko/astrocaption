import { describe, expect, it } from 'vitest'
import type { SkyWindow } from '../sky'
import { MONTH_LETTERS, monthsLabel, neverLine, pathLine, windowLine } from './skyFormat'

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
