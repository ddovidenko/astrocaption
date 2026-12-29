/** The time zones a site can be given (#451). The browser's own list and names: no zone data
 *  is shipped. The server keeps whatever name is chosen, by its shape alone. */

/** The zone of the clock this device is showing. */
export function deviceTimeZone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone
}

/** How `zone` is written at `at` in `locale`, or '' where the browser cannot say. */
function zonePart(zone: string, at: Date, timeZoneName: 'short' | 'shortOffset', locale?: string): string {
  try {
    const parts = new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName }).formatToParts(at)
    return parts.find((part) => part.type === 'timeZoneName')?.value ?? ''
  } catch {
    return '' // not a zone this browser knows
  }
}

/** A browser names a zone by its letters only in a locale where they are in everyday use:
 *  "CAT" in South African English, "GMT+2" in American. The reader's own locale is asked
 *  first, then these, so a site in Namibia reads "CAT" wherever its owner sits. */
const NAMING_LOCALES = [undefined, 'en-US', 'en-GB', 'en-ZA', 'en-AU', 'en-IN', 'en-NZ', 'en-CA']
/** Whether a zone's short name is only its offset ("GMT+2", "UTC−6"), not letters of its own. */
export const isOffsetName = (name: string) => /^(GMT|UTC)[+\-−]/.test(name)

/** "UTC+2", "UTC−6", "UTC+5:45", "UTC+0": how far the zone is from UTC at `at`; '' for a
 *  zone the browser does not know. */
export function zoneOffset(zone: string, at: Date): string {
  const offset = zonePart(zone, at, 'shortOffset', 'en-US')
  if (offset === '') return ''
  return (offset === 'GMT' ? 'GMT+0' : offset).replace('GMT', 'UTC').replace('-', '−')
}

/** The zone's letters at `at` ("CAT", "CST", "CEST"), or its offset ("UTC+5:45") where it has
 *  none in any locale asked; '' for a zone the browser does not know. */
export function zoneShortName(zone: string, at: Date): string {
  for (const locale of NAMING_LOCALES) {
    const name = zonePart(zone, at, 'short', locale)
    if (name !== '' && !isOffsetName(name)) return name
  }
  return zoneOffset(zone, at)
}

/** The browser's zones, named for one day on one device clock: some four hundred, each asked
 *  of `Intl` several times over, about a tenth of a second on a laptop and more on a phone.
 *  Named once a day, not every time a site is opened. */
let named: { key: string; options: { value: string; label: string }[] } | null = null

/** What the select offers, in the browser's order: every zone it knows, as
 *  "Africa/Windhoek (CAT, UTC+2)" for today, and UTC, which some browsers leave out of their
 *  list. A stored zone that is not among them (an older spelling, a hand edit) comes first
 *  under its bare name, so opening a site never loses it. Where the browser cannot list zones
 *  at all, the choice is the device's own, UTC and that one. */
export function timeZoneOptions(now: Date, stored?: string): { value: string; label: string }[] {
  const key = `${now.toISOString().slice(0, 10)}|${deviceTimeZone()}`
  if (named?.key !== key) {
    let zones: string[]
    try {
      zones = Intl.supportedValuesOf('timeZone')
    } catch {
      zones = [deviceTimeZone()]
    }
    if (!zones.includes('UTC')) zones = [...zones, 'UTC']
    const options = zones.map((zone) => {
      const short = zoneShortName(zone, now)
      const offset = zoneOffset(zone, now)
      // A zone with no letters of its own is its offset both ways, and UTC is UTC: once is enough.
      const detail = short === offset || short === 'UTC' ? offset : `${short}, ${offset}`
      return { value: zone, label: detail ? `${zone} (${detail})` : zone }
    })
    named = { key, options }
  }
  const options = named.options
  return stored && !options.some((zone) => zone.value === stored) ? [{ value: stored, label: stored }, ...options] : options
}
