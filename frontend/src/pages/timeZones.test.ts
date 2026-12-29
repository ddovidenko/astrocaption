import { afterEach, describe, expect, it, vi } from 'vitest'
import { deviceTimeZone, isOffsetName, timeZoneOptions } from './timeZones'

const zone = process.env.TZ
afterEach(() => {
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
  vi.restoreAllMocks()
})

const NOW = new Date('2026-12-29T12:00:00Z')

describe('time zones for a site (#451)', () => {
  it("knows the device's own zone", () => {
    expect(deviceTimeZone()).toBe(new Intl.DateTimeFormat().resolvedOptions().timeZone)
  })

  it('lists the zones the browser knows, each with its short name and offset today', () => {
    const options = timeZoneOptions(NOW)
    expect(options.length).toBeGreaterThan(300)
    expect(options.find((o) => o.value === 'Africa/Windhoek')!.label).toBe('Africa/Windhoek (CAT, UTC+2)')
    expect(options.find((o) => o.value === 'America/Chicago')!.label).toBe('America/Chicago (CST, UTC−6)')
    // Half and three-quarter hours are written out.
    // Browsers still list some zones under an older spelling; whichever this one has.
    expect(options.find((o) => /^Asia\/Kath?mandu$/.test(o.value))!.label).toMatch(/\(.*UTC\+5:45\)$/)
    expect(options.find((o) => o.value === 'UTC')?.label ?? 'UTC (UTC)').toMatch(/^UTC \(UTC/)
    expect(new Set(options.map((o) => o.value)).size).toBe(options.length)
  })

  it('offers UTC, which a browser may leave out of its list, and once only', () => {
    const real = Intl.supportedValuesOf('timeZone')
    vi.spyOn(Intl, 'supportedValuesOf').mockReturnValue(real.filter((zone) => zone !== 'UTC'))
    const without = timeZoneOptions(new Date('2026-12-30T12:00:00Z')) // another day: a list of its own
    expect(without.filter((o) => o.value === 'UTC')).toEqual([{ value: 'UTC', label: 'UTC (UTC+0)' }])
    vi.mocked(Intl.supportedValuesOf).mockReturnValue([...real.filter((zone) => zone !== 'UTC'), 'UTC'])
    const withIt = timeZoneOptions(new Date('2026-12-31T12:00:00Z'))
    expect(withIt.filter((o) => o.value === 'UTC')).toHaveLength(1)
  })

  it('names the zones once a day, not every time the list is asked for', () => {
    const made = vi.spyOn(Intl, 'DateTimeFormat')
    timeZoneOptions(new Date('2027-01-02T08:00:00Z'))
    const first = made.mock.calls.length
    expect(first).toBeGreaterThan(300)
    const again = timeZoneOptions(new Date('2027-01-02T20:00:00Z'), 'Mars/Olympus')
    expect(made.mock.calls.length - first).toBeLessThan(5) // the device's own zone is asked for, no more
    expect(again[0]!.value).toBe('Mars/Olympus') // the stored one is still put first, each time
    timeZoneOptions(new Date('2027-01-03T08:00:00Z'))
    expect(made.mock.calls.length).toBeGreaterThan(first)
  })

  it('takes letters for a name and an offset for an offset', () => {
    // Its own list has no zone that would show it, so the rule is asked directly.
    expect(isOffsetName('GMT+2')).toBe(true)
    expect(isOffsetName('UTC−6')).toBe(true)
    expect(isOffsetName('GMT-5:30')).toBe(true)
    for (const name of ['GMT', 'UTC', 'CAT', 'GMTx', 'UTC2', 'CEST']) expect(isOffsetName(name), name).toBe(false)
  })

  it('keeps a stored zone the browser does not list, first, under its bare name', () => {
    const options = timeZoneOptions(NOW, 'Mars/Olympus')
    expect(options[0]).toEqual({ value: 'Mars/Olympus', label: 'Mars/Olympus' })
    expect(options.filter((o) => o.value === 'Mars/Olympus')).toHaveLength(1)
    // One the browser does list is not added twice.
    const known = timeZoneOptions(NOW, 'Africa/Windhoek')
    expect(known.filter((o) => o.value === 'Africa/Windhoek')).toHaveLength(1)
    expect(known[0]!.value).not.toBe('Africa/Windhoek')
  })

  it("falls back to the device's zone, UTC and the stored one where the browser cannot list any", () => {
    process.env.TZ = 'Europe/Zurich'
    vi.spyOn(Intl, 'supportedValuesOf').mockImplementation(() => {
      throw new RangeError('not supported')
    })
    // A day of its own: the list is named once a day, and another test's must not be this one's.
    const day = new Date('2027-02-01T12:00:00Z')
    expect(timeZoneOptions(day, 'Africa/Windhoek').map((o) => o.value)).toEqual(['Africa/Windhoek', 'Europe/Zurich', 'UTC'])
    expect(timeZoneOptions(day).map((o) => o.value)).toEqual(['Europe/Zurich', 'UTC'])
  })
})
