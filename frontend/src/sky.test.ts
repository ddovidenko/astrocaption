import { describe, expect, it } from 'vitest'
import vectors from '../../tests/fixtures/sky/vectors.json'
import { horizontal, precess, sunAltitude } from './sky'

const rad = (deg: number) => (deg * Math.PI) / 180
/** A difference of two directions, folded into −180…180. */
const angle = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180

describe('positions against astropy (tests/fixtures/sky/vectors.json)', () => {
  it('has the fixture it expects', () => {
    expect(vectors.source).toMatch(/^astropy /)
    expect(vectors.positions).toHaveLength(120)
    expect(vectors.sun).toHaveLength(20)
  })

  it.each(vectors.positions)('$name from $site_name at $at', (v) => {
    const at = new Date(v.at)
    const now = precess(v.ra, v.dec, at)
    const got = horizontal(now.ra, now.dec, v.site, at)
    expect(Math.abs(got.altitude - v.altitude)).toBeLessThan(0.5)
    // Azimuth is compared on the sky, not as a number: near the zenith a degree of azimuth is nothing.
    expect(Math.abs(angle(got.azimuth - v.azimuth)) * Math.cos(rad(v.altitude))).toBeLessThan(0.5)
    expect(got.azimuth).toBeGreaterThanOrEqual(0)
    expect(got.azimuth).toBeLessThan(360)
  })

  it.each(vectors.sun)('the Sun from $site_name at $at', (v) => {
    expect(Math.abs(sunAltitude(v.site, new Date(v.at)) - v.altitude)).toBeLessThan(0.5)
  })
})

describe('horizontal', () => {
  const quito = { latitude: 0, longitude: -78.47 }
  const at = new Date('2026-12-27T21:00:00Z')

  it('azimuth runs from north through east', () => {
    // On the equator a star on the celestial equator rises due east and sets due west. Find the
    // sidereal time from a star that is on the meridian: scan RA for the highest one.
    let best = 0
    for (let ra = 0; ra < 360; ra += 0.25) if (horizontal(ra, 0, quito, at).altitude > horizontal(best, 0, quito, at).altitude) best = ra
    const rising = horizontal(best + 45, 0, quito, at) // three hours east of the meridian
    const setting = horizontal(best - 45, 0, quito, at)
    expect(rising.altitude).toBeCloseTo(45, 0)
    expect(rising.azimuth).toBeCloseTo(90, 0)
    expect(setting.azimuth).toBeCloseTo(270, 0)
  })

  it('the pole is as high as the latitude, due north', () => {
    const up = horizontal(0, 89.999, { latitude: 47.37, longitude: 8.54 }, at)
    expect(up.altitude).toBeCloseTo(47.37, 1)
    expect(Math.abs(angle(up.azimuth))).toBeLessThan(0.1)
  })
})

describe('precess', () => {
  it('changes nothing at J2000', () => {
    const got = precess(83.8187, -5.3897, new Date('2000-01-01T12:00:00Z'))
    expect(got.ra).toBeCloseTo(83.8187, 4)
    expect(got.dec).toBeCloseTo(-5.3897, 4)
  })

  it('moves M 42 by about a third of a degree by the end of 2026', () => {
    const got = precess(83.8187, -5.3897, new Date('2026-12-27T00:00:00Z'))
    const moved = Math.hypot((got.ra - 83.8187) * Math.cos(rad(-5.3897)), got.dec + 5.3897)
    expect(moved).toBeGreaterThan(0.3)
    expect(moved).toBeLessThan(0.4)
    expect(got.ra).toBeGreaterThan(83.8187) // right ascension grows
  })

  it('keeps right ascension in 0…360 across the wrap', () => {
    const got = precess(359.95, 10, new Date('2026-12-27T00:00:00Z'))
    expect(got.ra).toBeGreaterThanOrEqual(0)
    expect(got.ra).toBeLessThan(360)
    expect(got.ra).toBeLessThan(1) // carried past 360
  })
})
