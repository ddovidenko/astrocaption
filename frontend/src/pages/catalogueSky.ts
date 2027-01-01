import type { CatalogueEntry, ConfigOut } from '../api'
import { goodMonths, neverFromHere, nightArc, nightOfMonth, tonight, windowTonight, type NightArc, type Rule, type Site, type SkyWindow } from '../sky'
import { entryMoon, moonNight, type MoonNight } from './moonTonight'

/** The Catalogues page's use of the sky module (#444, SPEC § 5.6): the owner's site and rule from
 *  the config, then a whole catalogue's months (once per catalogue and settings) and tonight's
 *  windows (again whenever the page reads the clock). Entries are known by their designation. */

export interface SkySettings {
  site: Site
  rule: Rule
  /** Which of the owner's sites this is (#451), and its time zone as saved: null for a site
   *  on the clock of whatever device is looking. Whether the browser can use the zone, and
   *  whether it differs from the device's, is `siteClock`'s to say, at an instant. */
  siteId: string
  timeZone: string | null
}

/** How often an open, visible page reads the clock again: cards lose their mark as the night goes on. */
export const SKY_TICK_MS = 5 * 60_000

/** The site the owner is planning for and the rule, or null while no site is saved: the one
 *  with `siteId` (the Catalogues address's `?site=`), or the default where that names none.
 *  0 is a coordinate. */
export function skySettings(config: ConfigOut | null, siteId?: string | null): SkySettings | null {
  if (config === null || config.observer_sites.length === 0) return null
  const sites = config.observer_sites
  // The default, or the first where it names none (the server never sends that).
  const chosen = sites.find((site) => site.id === siteId) ?? sites.find((site) => site.id === config.observer_default_site) ?? sites[0]!
  return {
    site: { latitude: chosen.latitude, longitude: chosen.longitude },
    rule: { minAltitude: config.observer_min_altitude, minMinutes: config.observer_min_minutes },
    siteId: chosen.id,
    timeZone: chosen.time_zone,
  }
}

/** Every entry's good months of `year`, January first; null for one that never reaches the
 *  minimum altitude from the site. The twelve nights are worked out once for all of them. */
export function monthsOf(entries: CatalogueEntry[], { site, rule }: SkySettings, year: number): Map<string, boolean[] | null> {
  const nights = Array.from({ length: 12 }, (_, month) => nightOfMonth(site, year, month))
  return new Map(
    entries.map((e) => [e.designation, neverFromHere(e.dec, site, rule.minAltitude) ? null : goodMonths(e.ra, e.dec, site, rule, nights)]),
  )
}

/** The entries that meet the rule in what is left of tonight at `now`, each with its window.
 *  Empty where there is no dark stretch to speak of. */
export function tonightOf(entries: CatalogueEntry[], { site, rule }: SkySettings, now: Date): Map<string, SkyWindow> {
  const up = new Map<string, SkyWindow>()
  const night = tonight(site, now)
  if (night === null) return up
  for (const e of entries) {
    if (neverFromHere(e.dec, site, rule.minAltitude)) continue
    const found = windowTonight(e.ra, e.dec, site, rule, night, now)
    if (found !== null) up.set(e.designation, found)
  }
  return up
}

/** The whole night's arc (#509) of each entry that qualifies tonight: where its window falls
 *  between dusk and dawn, the part already gone included, and when it crosses the meridian. */
export function arcsOf(entries: CatalogueEntry[], { site, rule }: SkySettings, now: Date, upTonight: Map<string, SkyWindow>): Map<string, NightArc> {
  const arcs = new Map<string, NightArc>()
  const night = tonight(site, now)
  if (night === null) return arcs
  for (const e of entries) {
    if (!upTonight.has(e.designation)) continue
    const arc = nightArc(e.ra, e.dec, site, rule.minAltitude, night)
    if (arc !== null) arcs.set(e.designation, arc)
  }
  return arcs
}

/** Tonight's Moon at the site (#458), and the entries it marks: each one of `upTonight` that
 *  the Moon is near while it is up in the entry's window, with how far away it is in whole
 *  degrees. When the Moon is up is worked out once, not per entry. Nothing here changes what
 *  qualifies tonight. */
export function moonOf(
  entries: CatalogueEntry[],
  { site }: SkySettings,
  now: Date,
  upTonight: Map<string, SkyWindow>,
): { night: MoonNight; marks: Map<string, number> } {
  const night = moonNight(site, tonight(site, now), now)
  const marks = new Map<string, number>()
  for (const e of entries) {
    const window = upTonight.get(e.designation)
    if (window === undefined) continue
    const found = entryMoon(e.ra, e.dec, site, night, window, now)
    if (found?.marked) marks.set(e.designation, found.separation)
  }
  return { night, marks }
}
