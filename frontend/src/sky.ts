/** Where the catalogues' objects are in the owner's sky (#444, SPEC § 5.6). Pure functions of a
 *  position, a site and an instant; nothing here knows about React or the page.
 *
 *  The model is the real sky without air, kept simple: catalogue positions (J2000) are precessed
 *  to the date, and that is all. No refraction, nutation or aberration. It is pinned against
 *  astropy's full chain in `tests/fixtures/sky/vectors.json` (`make sky-vectors`): altitude
 *  within half a degree, a crossing time within three minutes. Angles are degrees throughout. */

/** An observing site; north and east are positive. */
export interface Site {
  latitude: number
  longitude: number
}

/** A direction in the site's sky. Azimuth runs from north through east, 0 ≤ azimuth < 360. */
export interface Horizontal {
  altitude: number
  azimuth: number
}

const RAD = Math.PI / 180
const sin = (deg: number) => Math.sin(deg * RAD)
const cos = (deg: number) => Math.cos(deg * RAD)
const asin = (x: number) => Math.asin(Math.max(-1, Math.min(1, x))) / RAD
const atan2 = (y: number, x: number) => Math.atan2(y, x) / RAD
/** An angle folded into 0…360. */
const turn = (deg: number) => ((deg % 360) + 360) % 360

const J2000 = 2451545
/** Days since J2000.0. UTC is read as UT1; they are never a second apart. */
const daysSinceJ2000 = (at: Date) => at.getTime() / 86_400_000 + 2440587.5 - J2000

/** Greenwich mean sidereal time, as an angle. */
function siderealTime(at: Date): number {
  const d = daysSinceJ2000(at)
  const t = d / 36525
  return turn(280.46061837 + 360.98564736629 * d + 0.000387933 * t * t - (t * t * t) / 38_710_000)
}

/** A J2000 position precessed to `at`: the rigorous rotation (Meeus, ch. 21), which holds near
 *  the poles where the linear shortcut does not. */
export function precess(ra: number, dec: number, at: Date): { ra: number; dec: number } {
  const t = daysSinceJ2000(at) / 36525
  const zeta = (2306.2181 * t + 0.30188 * t * t + 0.017998 * t * t * t) / 3600
  const z = (2306.2181 * t + 1.09468 * t * t + 0.018203 * t * t * t) / 3600
  const theta = (2004.3109 * t - 0.42665 * t * t - 0.041833 * t * t * t) / 3600
  const a = cos(dec) * sin(ra + zeta)
  const b = cos(theta) * cos(dec) * cos(ra + zeta) - sin(theta) * sin(dec)
  const c = sin(theta) * cos(dec) * cos(ra + zeta) + cos(theta) * sin(dec)
  return { ra: turn(atan2(a, b) + z), dec: asin(c) }
}

/** Where a position of the date is, from `site` at `at`. */
export function horizontal(ra: number, dec: number, site: Site, at: Date): Horizontal {
  const hourAngle = siderealTime(at) + site.longitude - ra
  const altitude = asin(sin(site.latitude) * sin(dec) + cos(site.latitude) * cos(dec) * cos(hourAngle))
  const azimuth = atan2(-cos(dec) * sin(hourAngle), sin(dec) * cos(site.latitude) - cos(dec) * cos(hourAngle) * sin(site.latitude))
  return { altitude, azimuth: turn(azimuth) }
}

/** The Sun's altitude: the Astronomical Almanac's low-precision position, good to a hundredth of
 *  a degree for decades either side of 2000, which is far inside what dusk needs. */
export function sunAltitude(site: Site, at: Date): number {
  const d = daysSinceJ2000(at)
  const meanAnomaly = 357.528 + 0.9856003 * d
  const longitude = 280.46 + 0.9856474 * d + 1.915 * sin(meanAnomaly) + 0.02 * sin(2 * meanAnomaly)
  const obliquity = 23.439 - 0.0000004 * d
  const ra = atan2(cos(obliquity) * sin(longitude), cos(longitude))
  const dec = asin(sin(obliquity) * sin(longitude))
  return horizontal(ra, dec, site, at).altitude
}
