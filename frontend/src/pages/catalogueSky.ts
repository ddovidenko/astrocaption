import type { CatalogueEntry, ConfigOut } from '../api'
import { goodMonths, neverFromHere, nightOfMonth, tonight, windowTonight, type Rule, type Site, type SkyWindow } from '../sky'

/** The Catalogues page's use of the sky module (#444, SPEC § 5.6): the owner's site and rule from
 *  the config, then a whole catalogue's months (once per catalogue and settings) and tonight's
 *  windows (again whenever the page reads the clock). Entries are known by their designation. */

export interface SkySettings {
  site: Site
  rule: Rule
}

/** How often an open, visible page reads the clock again: cards lose their mark as the night goes on. */
export const SKY_TICK_MS = 5 * 60_000

/** The owner's default site and the rule, or null while no site is saved. 0 is a coordinate. */
export function skySettings(config: ConfigOut | null): SkySettings | null {
  if (config === null || config.observer_sites.length === 0) return null
  // The default, or the first where it names none (the server never sends that).
  const chosen = config.observer_sites.find((site) => site.id === config.observer_default_site) ?? config.observer_sites[0]!
  return {
    site: { latitude: chosen.latitude, longitude: chosen.longitude },
    rule: { minAltitude: config.observer_min_altitude, minMinutes: config.observer_min_minutes },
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
