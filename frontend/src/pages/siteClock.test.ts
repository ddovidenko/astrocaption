import { afterEach, describe, expect, it, vi } from 'vitest'
import { offsetMinutes, siteClock, usableZone, wallClock, zoneLabelAt } from './siteClock'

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
  describe('clocks that read the same now and part within a day', () => {
    it('are not the same clock: the times that follow are labelled', () => {
      // Phoenix keeps one offset all year; Los Angeles joins it for the summer and leaves it
      // at 09:00 UTC on 1 November 2026. The evening before, they read the same.
      process.env.TZ = 'America/Phoenix'
      const evening = at('2026-11-01T02:00:00Z')
      expect(offsetMinutes('America/Los_Angeles', evening)).toBe(offsetMinutes(undefined, evening))
      expect(siteClock('America/Los_Angeles', evening)).toEqual({
        zone: 'America/Los_Angeles',
        label: 'PDT',
        // Both sets of letters, on the night they change (#501).
        note: "Times are the site's (PDT, then PST). The gap between the two clocks changes within a day.",
      })
      // Each time is labelled with the letters in force at that time, not at this one.
      const clock = siteClock('America/Los_Angeles', evening)
      expect(zoneLabelAt(clock, at('2026-11-01T04:00:00Z'))).toBe('PDT')
      expect(zoneLabelAt(clock, at('2026-11-01T11:00:00Z'))).toBe('PST')
      // A week earlier, and a week later when they are an hour apart all night, the usual.
      expect(siteClock('America/Los_Angeles', at('2026-10-25T02:00:00Z'))).toEqual({ zone: 'America/Los_Angeles', label: null, note: null })
      expect(siteClock('America/Los_Angeles', at('2026-11-08T02:00:00Z')).note).toBe("Times are the site's (PST), 1 hour behind yours.")
    })

    it('whichever of the two clocks it is that changes', () => {
      process.env.TZ = 'America/Los_Angeles'
      expect(siteClock('America/Phoenix', at('2026-11-01T02:00:00Z'))).toMatchObject({
        label: 'MST',
        note: "Times are the site's (MST). The gap between the two clocks changes within a day.",
      })
    })

    it('and when they are apart already and will be apart by another amount', () => {
      // Chicago and Namibia: 7 hours until Chicago's clocks go back, 8 after.
      process.env.TZ = 'America/Chicago'
      expect(siteClock('Africa/Windhoek', at('2026-11-01T02:00:00Z')).note).toBe(
        "Times are the site's (CAT), 7 hours ahead of yours. The gap between the two clocks changes within a day.",
      )
    })

    it('and when both change, hours apart: the sentence does not say that only one does', () => {
      // Chicago goes back at 07:00 UTC on 1 November 2026, Los Angeles at 09:00: two hours
      // apart before and after, three in between.
      process.env.TZ = 'America/Chicago'
      expect(siteClock('America/Los_Angeles', at('2026-11-01T02:00:00Z')).note).toBe(
        "Times are the site's (PDT, then PST), 2 hours behind yours. The gap between the two clocks changes within a day.",
      )
    })

    it('a clock that leaves and comes back within the day is seen too', () => {
      // Havana goes forward at 05:00 UTC on 14 March 2027, New York two hours later: apart for
      // those two hours only, the same at either end of the day.
      process.env.TZ = 'America/New_York'
      const before = at('2027-03-14T01:00:00Z')
      expect(offsetMinutes('America/Havana', before)).toBe(offsetMinutes(undefined, before))
      expect(offsetMinutes('America/Havana', at('2027-03-15T01:00:00Z'))).toBe(offsetMinutes(undefined, at('2027-03-15T01:00:00Z')))
      // If this runtime's zone data ever stops saying so, the test must fail, not pass unasked.
      expect(offsetMinutes('America/Havana', at('2027-03-14T06:00:00Z'))).not.toBe(offsetMinutes(undefined, at('2027-03-14T06:00:00Z')))
      expect(siteClock('America/Havana', before).label).not.toBeNull()
    })

    it('zoneLabelAt has nothing to add to a clock that is the reader\'s', () => {
      process.env.TZ = 'America/Chicago'
      expect(zoneLabelAt(siteClock(null, at('2026-12-29T18:00:00Z')), at('2026-12-29T22:00:00Z'))).toBeNull()
      expect(zoneLabelAt(siteClock('Africa/Windhoek', at('2026-12-29T18:00:00Z')), at('2026-12-29T22:00:00Z'))).toBe('CAT')
    })
  })

  it('never has an empty label: a zone with no letters and no written offset gets a worked-out one', () => {
    process.env.TZ = 'America/Chicago'
    const real = Intl.DateTimeFormat
    // A browser that knows the zone and will not name it in any way (an old Safari).
    const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (this: unknown, locale?: string | string[], options?: Intl.DateTimeFormatOptions) {
      if (options?.timeZoneName) throw new RangeError('timeZoneName')
      return new real(locale, options)
    } as unknown as typeof Intl.DateTimeFormat)
    try {
      expect(siteClock(KATHMANDU, at('2026-12-29T18:00:00Z'))).toMatchObject({ label: 'UTC+5:45', note: "Times are the site's (UTC+5:45), 11 hours 45 minutes ahead of yours." })
      expect(siteClock('America/Anchorage', at('2026-12-29T18:00:00Z')).label).toBe('UTC−9')
      expect(siteClock('Africa/Windhoek', at('2026-12-29T18:00:00Z')).label).toBe('UTC+2')
    } finally {
      spy.mockRestore()
    }
  })
})
