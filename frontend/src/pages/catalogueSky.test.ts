import { describe, expect, it } from 'vitest'
import type { ConfigOut } from '../api'
import { monthsOf, skySettings, tonightOf, SKY_TICK_MS } from './catalogueSky'
import { andromeda, m14, omegaCen, orion } from './catalogueTestData'

/** Only what the sky reads of a config. */
const config = (over: Partial<ConfigOut> = {}) =>
  ({ observer_latitude: 47.37, observer_longitude: 8.54, observer_min_altitude: 30, observer_min_minutes: 30, ...over }) as ConfigOut
const zurich = skySettings(config())!
const entries = [orion, andromeda, m14, omegaCen]

describe('skySettings', () => {
  it('is null until both coordinates are saved', () => {
    expect(skySettings(null)).toBeNull()
    expect(skySettings(config({ observer_latitude: null, observer_longitude: null }))).toBeNull()
    expect(skySettings(config({ observer_longitude: null }))).toBeNull()
    expect(skySettings(config({ observer_latitude: null }))).toBeNull()
  })

  it('reads the site and the rule, and 0 is a coordinate', () => {
    expect(skySettings(config({ observer_latitude: 0, observer_longitude: 0, observer_min_altitude: 20, observer_min_minutes: 45 }))).toEqual({
      site: { latitude: 0, longitude: 0 },
      rule: { minAltitude: 20, minMinutes: 45 },
    })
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
    const tromso = skySettings(config({ observer_latitude: 69.65, observer_longitude: 18.96 }))!
    expect(tonightOf(entries, tromso, new Date('2026-06-21T22:30:00Z')).size).toBe(0)
  })
})

it('reads the clock every five minutes', () => {
  expect(SKY_TICK_MS).toBe(300_000)
})
