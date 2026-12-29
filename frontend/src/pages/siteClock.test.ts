import { afterEach, describe, expect, it } from 'vitest'
import { offsetMinutes, siteClock, usableZone, wallClock } from './siteClock'

const zone = process.env.TZ
afterEach(() => {
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
})
const at = (iso: string) => new Date(iso)
/** Whichever spelling this runtime has. */
const known = (...names: string[]) => names.find((name) => usableZone(name) !== undefined)!
const KATHMANDU = known('Asia/Kathmandu', 'Asia/Katmandu')
const KOLKATA = known('Asia/Kolkata', 'Asia/Calcutta')
const UNKNOWN = "This browser does not know the site's time zone; times are on your clock."

describe('a site clock (#451)', () => {
  it('uses a zone the browser knows, and the device clock for none or one it does not', () => {
    expect(usableZone('Africa/Windhoek')).toBe('Africa/Windhoek')
    expect(usableZone(null)).toBeUndefined()
    expect(usableZone('Mars/Olympus')).toBeUndefined()
    expect(usableZone('')).toBeUndefined()
  })

  it('knows how far a zone is from UTC at an instant, east positive', () => {
    expect(offsetMinutes('Africa/Windhoek', at('2026-12-29T18:00:00Z'))).toBe(120)
    expect(offsetMinutes(KATHMANDU, at('2026-12-29T18:00:00Z'))).toBe(345)
    expect(offsetMinutes('America/Chicago', at('2026-12-29T18:00:00Z'))).toBe(-360)
    expect(offsetMinutes('America/Chicago', at('2026-07-01T18:00:00Z'))).toBe(-300)
    process.env.TZ = 'America/Chicago'
    expect(offsetMinutes(undefined, at('2026-12-29T18:00:00Z'))).toBe(-360)
    expect(offsetMinutes(undefined, at('2026-07-01T18:00:00Z'))).toBe(-300)
  })

  it('reads the year, month, hour and minute on a zone clock', () => {
    expect(wallClock('Pacific/Auckland', at('2026-12-31T23:30:00Z'))).toEqual({ year: 2027, month: 0, hour: 12, minute: 30 })
    expect(wallClock(KATHMANDU, at('2026-12-29T18:00:00Z'))).toEqual({ year: 2026, month: 11, hour: 23, minute: 45 })
    // Midnight is hour 0, never 24.
    expect(wallClock('Africa/Windhoek', at('2026-12-29T22:00:00Z'))).toEqual({ year: 2026, month: 11, hour: 0, minute: 0 })
    process.env.TZ = 'America/Chicago'
    expect(wallClock(undefined, at('2026-12-31T23:30:00Z'))).toEqual({ year: 2026, month: 11, hour: 17, minute: 30 })
  })

  describe('seen from Chicago', () => {
    const NOW = at('2026-12-29T18:00:00Z')
    const from = (timeZone: string | null) => {
      process.env.TZ = 'America/Chicago'
      return siteClock(timeZone, NOW)
    }

    it('a site in Namibia is on its own clock, labelled, with how far ahead it is', () => {
      expect(from('Africa/Windhoek')).toEqual({ zone: 'Africa/Windhoek', label: 'CAT', note: "Times are the site's (CAT), 8 hours ahead of yours." })
    })

    it('a site with no zone is on this device clock, with nothing to say', () => {
      expect(from(null)).toEqual({ zone: undefined, label: null, note: null })
    })

    it('a site whose clock reads the same as this one today has no label and no sentence', () => {
      expect(from('America/Chicago')).toEqual({ zone: 'America/Chicago', label: null, note: null })
      expect(from('America/Mexico_City')).toEqual({ zone: 'America/Mexico_City', label: null, note: null })
    })

    it('a zone the browser does not know falls back to this clock, and says so', () => {
      expect(from('Mars/Olympus')).toEqual({ zone: undefined, label: null, note: UNKNOWN })
    })

    it('half hours are written out', () => {
      expect(from(KOLKATA).note).toMatch(/, 11 hours 30 minutes ahead of yours\.$/)
    })
  })

  it.each([
    ['Africa/Windhoek', 'America/Chicago', '8 hours behind yours.'],
    ['Europe/Zurich', 'Europe/London', '1 hour behind yours.'],
    ['Europe/London', 'Europe/Zurich', '1 hour ahead of yours.'],
    [KOLKATA, KATHMANDU, '15 minutes ahead of yours.'],
    [KATHMANDU, KOLKATA, '15 minutes behind yours.'],
  ])('from %s, a site in %s is %s', (mine, theirs, ends) => {
    process.env.TZ = mine
    const { note, label } = siteClock(theirs, at('2026-12-29T18:00:00Z'))
    expect(note).toBe(`Times are the site's (${label}), ${ends}`)
  })
})
