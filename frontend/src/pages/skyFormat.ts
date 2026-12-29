import { compass16, type Horizontal, type NoWindowReason, type Rule, type SkyWindow } from '../sky'
import { moonEvent, type MoonNight } from './moonTonight'
import { zoneLabelAt, type SiteClock } from './siteClock'

/** How a catalogue card says what the sky module worked out (#444, SPEC § 5.6). Pure, as
 *  `catalogueFormat` is: the card and, later, the chart print the same words. */

/** Whose clock the times are read on; both default to the browser's. */
export interface Clock {
  locale?: string
  timeZone?: string
}

/** One formatter per clock, kept: a grid of cards asks for the same one hundreds of times a
 *  render. The browser's own zone is known by the offset it reports now, which is cheap to
 *  ask: when the computer's zone changes while the page is open, the times follow it, as the
 *  month strip does. */
const formatters = new Map<string, Intl.DateTimeFormat>()

/** A time of day on a clock: "19:10", or "7:10 PM" where that is the habit. */
export function clockTime(at: Date, clock: Clock = {}): string {
  const key = `${clock.locale ?? ''}|${clock.timeZone ?? `offset ${new Date().getTimezoneOffset()}`}`
  let format = formatters.get(key)
  if (!format) {
    // The locale's own short time: "03:20" in en-GB, "3:20 AM" in en-US.
    format = new Intl.DateTimeFormat(clock.locale, { timeStyle: 'short', timeZone: clock.timeZone })
    formatters.set(key, format)
  }
  return format.format(at)
}

/** "19:10–03:20": the window's times alone. A window already under way at `now` starts "now". */
export function windowTimes(w: SkyWindow, now: Date, clock: Clock = {}): string {
  const from = w.start.getTime() <= now.getTime() ? 'now' : clockTime(w.start, clock)
  return `${from}–${clockTime(w.end, clock)}`
}

/** What comes after a time on a clock that is not the reader's: the same letters for every
 *  time, or what they are at a given one (they change with the clock, some nights). */
export type ZoneLabel = string | null | ((at: Date) => string | null)

/** "19:10–03:20 · peak 47°"; with the letters of a clock that is not the reader's (#451),
 *  "21:10–02:35 CAT · peak 72°": once, after the end, or after each time on the night the
 *  clock changes between them, "9:00 PM PDT–3:00 AM PST · peak 72°". */
export function windowLine(w: SkyWindow, now: Date, clock: Clock = {}, zoneLabel?: ZoneLabel): string {
  const at = (when: Date) => (typeof zoneLabel === 'function' ? zoneLabel(when) : (zoneLabel ?? null))
  const [first, last] = [at(w.start), at(w.end)]
  const underWay = w.start.getTime() <= now.getTime()
  const from = underWay ? 'now' : `${clockTime(w.start, clock)}${first && first !== last ? ` ${first}` : ''}`
  return `${from}–${clockTime(w.end, clock)}${last ? ` ${last}` : ''} · peak ${w.peak}°`
}

/** "ESE → S → WSW": where the object is at the window's start, its peak and its end. */
export function pathLine(w: SkyWindow): string {
  return w.path.join(' → ')
}

/** For an object that never reaches the minimum from the site. */
export function neverLine(minAltitude: number): string {
  return `Never above ${minAltitude}° from here`
}

/** The strip's twelve cells, January first. */
export const MONTH_LETTERS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'] as const

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** The strip in words, for a reader who cannot see it: "Best November to February". Runs of lit
 *  months are read round the end of the year, and several runs in calendar order of their start. */
export function monthsLabel(lit: boolean[]): string {
  const count = lit.filter(Boolean).length
  if (count === 0) return 'No month is good enough from here'
  if (count === 12) return 'Good all year'
  const runs: string[] = []
  for (let m = 0; m < 12; m++) {
    if (!lit[m] || lit[(m + 11) % 12]) continue // not the start of a run
    let end = m
    while (lit[(end + 1) % 12]) end = (end + 1) % 12
    runs.push(end === m ? MONTHS[m]! : `${MONTHS[m]} to ${MONTHS[end]}`)
  }
  const list = runs.length === 1 ? runs[0]! : `${runs.slice(0, -1).join(', ')} and ${runs.at(-1)}`
  return `Best ${runs[0]!.includes(' to ') ? '' : 'in '}${list}`
}

/** Where the object is at this minute: "Now: alt 38°, az 131° (SE)". Anything under the
 *  horizon, however little, is below it. A position that is not a pair of numbers (none can
 *  be worked out from the app today) is said to be unknown, never printed (#457). */
export function nowLine(where: Horizontal): string {
  if (!Number.isFinite(where.altitude) || !Number.isFinite(where.azimuth)) return 'Now: position not known'
  if (where.altitude < 0) return 'Now: below the horizon'
  const azimuth = Math.round(where.azimuth) % 360
  return `Now: alt ${Math.round(where.altitude)}°, az ${azimuth}° (${compass16(where.azimuth)})`
}

/** Why an entry has no window tonight, in a few words with the owner's rule in them. */
export function reasonLine(reason: NoWindowReason, rule: Rule): string {
  const why: Record<NoWindowReason, string> = {
    'no-darkness': 'the sky does not get dark',
    'too-low': `it stays below ${rule.minAltitude}°`,
    'too-short': `above ${rule.minAltitude}° for less than ${rule.minMinutes} min`,
    // Not "is left", which reads as "still up": it may be below now, with a short spell to come.
    ending: `the rest of the night has less than ${rule.minMinutes} min above ${rule.minAltitude}°`,
    over: `its time above ${rule.minAltitude}° has passed`,
  }
  return `Does not qualify tonight: ${why[reason]}.`
}

/** One time on a site's clock (#458): bare where that clock is the reader's, "1:40 AM"; with
 *  the zone's letters as they are at that time where it is not, "01:40 CAT". */
export function timeOn(at: Date, clock: SiteClock): string {
  const letters = zoneLabelAt(clock, at)
  return `${clockTime(at, { timeZone: clock.zone })}${letters ? ` ${letters}` : ''}`
}

const moonLitPart = (moon: MoonNight) => `Moon ${Math.round(moon.lit * 100)}% lit`

/** The Moon up or down for all that is left of the night: "all night" where that is the whole
 *  night, "until dawn" once the night is under way, when it may have risen or set already. */
const throughout = (kind: 'up' | 'down', moon: MoonNight) => `${kind} ${moon.underWay ? 'until dawn' : 'all night'}`

/** The Catalogues page's line about tonight's Moon: "Moon 78% lit · sets 1:40 AM", or
 *  "rises …", "up all night", "down all night" ("until dawn" once the night has begun): the
 *  first thing it does in what is left of the night. The percentage alone where the sky does
 *  not get dark. */
export function moonLine(moon: MoonNight, clock: SiteClock): string {
  const event = moonEvent(moon)
  if (event === null) return moonLitPart(moon)
  const does = event.kind === 'up' || event.kind === 'down' ? throughout(event.kind, moon) : `${event.kind} ${timeOn(event.at, clock)}`
  return `${moonLitPart(moon)} · ${does}`
}

/** The altitude chart dialog's line: "Moon 78% lit · 34° away · up until 1:40 AM". A Moon
 *  that sets is "up until" then here, beside a chart that shows it up. */
export function moonDetailLine(moon: MoonNight, separation: number, clock: SiteClock): string {
  const event = moonEvent(moon)
  const apart = `${moonLitPart(moon)} · ${separation}° away`
  if (event === null) return apart
  const does =
    event.kind === 'up' || event.kind === 'down' ? throughout(event.kind, moon) : `${event.kind === 'sets' ? 'up until' : 'rises'} ${timeOn(event.at, clock)}`
  return `${apart} · ${does}`
}
