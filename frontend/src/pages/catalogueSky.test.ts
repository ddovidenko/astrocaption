import { describe, expect, it, vi } from 'vitest'
import type { ConfigOut } from '../api'
import * as skyModule from '../sky'
import { monthsOf, moonOf, skySettings, tonightOf } from './catalogueSky'
import { entryMoon } from './moonTonight'
import { andromeda, beehive, m14, omegaCen, orion, siteAt, siteConfig, ZURICH } from './catalogueTestData'

vi.mock('../sky', async (importOriginal) => {
  const real = await importOriginal<typeof import('../sky')>()
  return { ...real, moonUp: vi.fn(real.moonUp) }
})

/** A config with Zurich as the site, unless told otherwise. */
const config = (over: Partial<ConfigOut> = {}) => siteConfig({ ...ZURICH, ...over })
const zurich = skySettings(config())!
const entries = [orion, andromeda, m14, omegaCen]

describe('skySettings', () => {
  it('is null while no site is saved', () => {
    expect(skySettings(null)).toBeNull()
    expect(skySettings(siteConfig())).toBeNull()
  })

  it('reads the default site and the rule, and 0 is a coordinate', () => {
    expect(skySettings(siteConfig({ ...siteAt(0, 0), observer_min_altitude: 20, observer_min_minutes: 45 }))).toEqual({
      site: { latitude: 0, longitude: 0 },
      rule: { minAltitude: 20, minMinutes: 45 },
      siteId: 'home',
      timeZone: null,
    })
  })

  it('reads the default among several, wherever it is in the list (#451)', () => {
    const sites = [
      { id: 'home', name: 'Home', latitude: 30.27, longitude: -97.74, time_zone: null },
      { id: 'namibia', name: 'Namibia', latitude: -23.24, longitude: 16.36, time_zone: 'Africa/Windhoek' },
      { id: 'dark-site', name: 'Dark site', latitude: 30.6, longitude: -104.02, time_zone: null },
    ]
    expect(skySettings(siteConfig({ observer_sites: sites, observer_default_site: 'namibia' }))!.site).toEqual({ latitude: -23.24, longitude: 16.36 })
    // The site asked for by its id, with its zone; one that is not there is the default.
    const config = siteConfig({ observer_sites: sites, observer_default_site: 'home' })
    expect(skySettings(config, 'namibia')).toMatchObject({ site: { latitude: -23.24, longitude: 16.36 }, siteId: 'namibia', timeZone: 'Africa/Windhoek' })
    expect(skySettings(config, 'gone')).toMatchObject({ siteId: 'home', timeZone: null })
    expect(skySettings(config, null)).toMatchObject({ siteId: 'home' })
    expect(skySettings(config)).toMatchObject({ siteId: 'home' })
    // A default that names nothing (the server never sends one) is the first site, not none.
    expect(skySettings(siteConfig({ observer_sites: sites, observer_default_site: 'gone' }))!.site).toEqual({ latitude: 30.27, longitude: -97.74 })
  })
})

describe('monthsOf', () => {
  const months = monthsOf(entries, zurich, 2026)

  it('has every entry, by designation', () => {
    expect([...months.keys()]).toEqual(['M 42', 'M 31', 'M 14', 'C 80'])
  })

  it('gives twelve months to an object that can get high enough', () => {
    const m42 = months.get('M 42')!
    expect(m42).toHaveLength(12)
    expect(m42[0]).toBe(true)
    expect(m42[6]).toBe(false)
    const summer = months.get('M 14')!
    expect(summer[11]).toBe(false)
    expect(summer[5] || summer[6]).toBe(true)
  })

  it('gives null to one that never does', () => {
    expect(months.get('C 80')).toBeNull()
  })
})

describe('tonightOf', () => {
  it('holds the entries that qualify in what is left of tonight, each with its window', () => {
    const now = new Date('2026-12-27T21:00:00Z')
    const up = tonightOf(entries, zurich, now)
    expect([...up.keys()]).toEqual(['M 42', 'M 31'])
    const m42 = up.get('M 42')!
    expect(m42.start.getTime()).toBe(now.getTime()) // under way: it rose past 30° at 20:27
    expect(m42.end.toISOString().slice(0, 16)).toMatch(/^2026-12-28T00:4[4-8]$/)
    expect(m42.path.length).toBeGreaterThan(0)
  })

  it('is empty once the night is over, and holds the next night after dawn', () => {
    expect(tonightOf(entries, zurich, new Date('2026-12-28T05:30:00Z')).has('M 42')).toBe(true) // the 28th's evening
    const lateAtNight = tonightOf(entries, zurich, new Date('2026-12-28T05:00:00Z'))
    expect(lateAtNight.has('M 42')).toBe(false) // set hours ago, and this night is the one that counts
    expect(lateAtNight.has('M 31')).toBe(false)
  })

  it('is empty where there is no dark stretch', () => {
    const tromso = skySettings(config(siteAt(69.65, 18.96)))!
    expect(tonightOf(entries, tromso, new Date('2026-06-21T22:30:00Z')).size).toBe(0)
  })
})

describe('moonOf (#458)', () => {
  const now = new Date('2026-12-27T21:00:00Z')
  const zurich = skySettings(siteConfig(ZURICH))!
  const all = [orion, andromeda, m14, omegaCen, beehive]

  it('marks the entries with a window that the Moon is near, each with its distance in whole degrees', () => {
    const up = tonightOf(all, zurich, now)
    expect([...up.keys()]).toEqual(['M 42', 'M 31', 'M 44'])
    const { night, marks } = moonOf(all, zurich, now, up)
    expect(Math.round(night.lit * 100)).toBe(80)
    // M 42 is 69° away and M 31 117°: past the line. The Beehive is inside it.
    expect([...marks.keys()]).toEqual(['M 44'])
    expect(marks.get('M 44')).toBe(entryMoon(beehive.ra, beehive.dec, zurich.site, night, up.get('M 44')!, now)!.separation)
    expect(marks.get('M 44')).toBeLessThan(40)
  })

  it('works out when the Moon is up once, however many entries there are', () => {
    vi.mocked(skyModule.moonUp).mockClear()
    moonOf(all, zurich, now, tonightOf(all, zurich, now))
    expect(skyModule.moonUp).toHaveBeenCalledTimes(1)
  })

  it('where the sky does not get dark there is a lit fraction and no mark', () => {
    const tromso = skySettings(siteConfig(siteAt(69.65, 18.96)))!
    const midsummer = new Date('2026-06-21T22:30:00Z')
    const { night, marks } = moonOf(all, tromso, midsummer, tonightOf(all, tromso, midsummer))
    expect(night.rest).toBeNull()
    expect(marks.size).toBe(0)
  })
})
