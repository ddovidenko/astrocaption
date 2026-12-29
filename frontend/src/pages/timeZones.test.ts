import { afterEach, describe, expect, it, vi } from 'vitest'
import { deviceTimeZone, timeZoneOptions } from './timeZones'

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

  it('keeps a stored zone the browser does not list, first, under its bare name', () => {
    const options = timeZoneOptions(NOW, 'Mars/Olympus')
    expect(options[0]).toEqual({ value: 'Mars/Olympus', label: 'Mars/Olympus' })
    expect(options.filter((o) => o.value === 'Mars/Olympus')).toHaveLength(1)
    // One the browser does list is not added twice.
    const known = timeZoneOptions(NOW, 'Africa/Windhoek')
    expect(known.filter((o) => o.value === 'Africa/Windhoek')).toHaveLength(1)
    expect(known[0]!.value).not.toBe('Africa/Windhoek')
  })

  it("falls back to the device's zone and the stored one where the browser cannot list any", () => {
    process.env.TZ = 'Europe/Zurich'
    vi.spyOn(Intl, 'supportedValuesOf').mockImplementation(() => {
      throw new RangeError('not supported')
    })
    expect(timeZoneOptions(NOW, 'Africa/Windhoek').map((o) => o.value)).toEqual(['Africa/Windhoek', 'Europe/Zurich'])
    expect(timeZoneOptions(NOW).map((o) => o.value)).toEqual(['Europe/Zurich'])
  })
})
