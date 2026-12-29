import type { CatalogueEntry, ConfigOut } from '../api'

/** A photographed entry and a gap for the Catalogues tests. */
export const crab: CatalogueEntry = {
  designation: 'M 1',
  name: 'Crab Nebula',
  type: 'Supernova remnant',
  constellation: 'Tau',
  ra: 83.63,
  dec: 22.01,
  size_arcmin: 8,
  magnitude: 8.4,
  magnitude_band: null,
  photos: 2,
  image: { id: 'img-1', title: 'Crab in Ha', thumb_url: '/api/images/img-1/files/thumb' },
  unlabelled: null,
}

export const m2: CatalogueEntry = {
  designation: 'M 2',
  name: null,
  type: 'Globular cluster',
  constellation: 'Aqr',
  ra: 323.36,
  dec: -0.82,
  size_arcmin: 16,
  magnitude: 6.5,
  magnitude_band: null,
  photos: 0,
  image: null,
  unlabelled: null,
}

/** Entries with real positions, for the sky from a site (#444). From Zurich at 30° for 30 min on
 *  the night of 27 December 2026: M 42 and M 31 qualify, M 14 (a summer object) does not, and
 *  ω Centauri never gets that high at all. */
export const orion: CatalogueEntry = { ...crab, designation: 'M 42', name: 'Orion Nebula', ra: 83.8187, dec: -5.3897 }
export const andromeda: CatalogueEntry = { ...m2, designation: 'M 31', name: 'Andromeda Galaxy', ra: 10.6848, dec: 41.2691 }
export const m14: CatalogueEntry = { ...m2, designation: 'M 14', ra: 264.4, dec: -3.2458 }
export const omegaCen: CatalogueEntry = { ...m2, designation: 'C 80', name: 'Omega Centauri', ra: 201.6912, dec: -47.4769 }
/** The Beehive: about 24° from the Moon on the tests' evening (2026-12-27), with a window from Zurich. */
export const beehive: CatalogueEntry = { ...m2, designation: 'M 44', name: 'Beehive Cluster', ra: 130.1, dec: 19.67 }

/** One site, the default, at a position: what a `ConfigOut` holds of it. No time zone unless given. */
export const siteAt = (latitude: number, longitude: number, time_zone: string | null = null) => ({
  observer_sites: [{ id: 'home', name: 'Home', latitude, longitude, time_zone }],
  observer_default_site: 'home',
})

/** Only what the Catalogues page reads of the owner's config: the observing sites and the rule.
 *  No site unless one is given. */
export const siteConfig = (over: Partial<ConfigOut> = {}) =>
  ({ observer_sites: [], observer_default_site: null, observer_min_altitude: 30, observer_min_minutes: 30, ...over }) as ConfigOut
export const ZURICH = siteAt(47.37, 8.54)

/** Three sites (#451): Home at Zurich's position on this device's clock, the default; Namibia
 *  on its own clock; and one whose zone a browser does not know. */
export const THREE_SITES = {
  observer_sites: [
    { id: 'home', name: 'Home', latitude: 47.37, longitude: 8.54, time_zone: null },
    { id: 'namibia', name: 'Namibia', latitude: -23.24, longitude: 16.36, time_zone: 'Africa/Windhoek' },
    { id: 'dark-site', name: 'Dark site', latitude: 30.6, longitude: -104.02, time_zone: 'America/Mexico_City' },
  ],
  observer_default_site: 'home',
}
