import { zoneShortName } from './timeZones'

/** Whose clock a site's times are read on (#451, SPEC § 5.6): the site's own zone where the
 *  browser can use it, else the clock of the device that is looking. Pure, and `Intl` only:
 *  the browser's own zone data, none shipped. */

/** A zone the browser can use, or undefined for the device's own clock. */
export type ClockZone = string | undefined

/** One formatter per zone, kept: a chart asks for the hour of a hundred instants. */
const readers = new Map<string, Intl.DateTimeFormat | null>()
function reader(zone: string): Intl.DateTimeFormat | null {
  let format = readers.get(zone)
  if (format === undefined) {
    try {
      format = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      })
    } catch {
      format = null // not a zone this browser knows
    }
    readers.set(zone, format)
  }
  return format
}

/** The site's zone if the browser can use it; undefined for a site with none, or with one
 *  this browser does not know. */
export function usableZone(zone: string | null): ClockZone {
  return zone && reader(zone) !== null ? zone : undefined
}

/** The fields of `at` on the zone's clock, the month from 0. */
function fields(zone: string, at: Date) {
  const read: Record<string, number> = {}
  for (const part of reader(zone)!.formatToParts(at)) if (part.type !== 'literal') read[part.type] = Number(part.value)
  return { year: read.year!, month: read.month! - 1, day: read.day!, hour: read.hour! % 24, minute: read.minute!, second: read.second! }
}

/** The year, month (0 to 11), hour (0 to 23) and minute it is at `at` on the zone's clock;
 *  on the device's own for undefined. */
export function wallClock(zone: ClockZone, at: Date): { year: number; month: number; hour: number; minute: number } {
  if (zone === undefined) return { year: at.getFullYear(), month: at.getMonth(), hour: at.getHours(), minute: at.getMinutes() }
  const { year, month, hour, minute } = fields(zone, at)
  return { year, month, hour, minute }
}

/** How far the zone's clock is ahead of UTC at `at`, in minutes (behind is negative); the
 *  device's own for undefined. */
export function offsetMinutes(zone: ClockZone, at: Date): number {
  if (zone === undefined) return -at.getTimezoneOffset()
  const f = fields(zone, at)
  const asUtc = Date.UTC(f.year, f.month, f.day, f.hour, f.minute, f.second)
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000)
}

/** What a page needs to print a site's times. */
export interface SiteClock {
  /** The zone to format times in; undefined for the device's own clock. */
  zone: ClockZone
  /** The zone's letters ("CAT", or "UTC+2" where it has none), when the site's clock does
   *  not read the same as the device's just now; else null, and times are written bare. */
  label: string | null
  /** A sentence for the reader about whose clock it is, or null when it is simply theirs. */
  note: string | null
}

const UNKNOWN_ZONE = "This browser does not know the site's time zone; times are on your clock."

/** "8 hours", "1 hour", "5 hours 30 minutes", "45 minutes". */
function span(minutes: number): string {
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  const parts = [hours > 0 ? `${hours} hour${hours === 1 ? '' : 's'}` : '', rest > 0 ? `${rest} minute${rest === 1 ? '' : 's'}` : '']
  return parts.filter(Boolean).join(' ')
}

/** "UTC+2", "UTC−9", "UTC+5:45": an offset in minutes, written out. */
function offsetLabel(minutes: number): string {
  const size = Math.abs(minutes)
  const rest = size % 60
  return `UTC${minutes < 0 ? '−' : '+'}${Math.floor(size / 60)}${rest ? `:${String(rest).padStart(2, '0')}` : ''}`
}

const HOUR = 60 * 60_000

/** The zone's letters at `at`, or its offset worked out where the browser will not name it:
 *  never empty. */
const lettersAt = (zone: string, at: Date) => zoneShortName(zone, at) || offsetLabel(offsetMinutes(zone, at))

/** The clock for a site with this time zone, as it stands at `at`. Two clocks are the same
 *  when they read the same, whatever their zones are called: a site an hour's drive away in
 *  another zone of the same offset is on "your" clock, and says nothing. They must read the
 *  same at every hour of the day ahead as well: the times printed are tonight's, hours from
 *  now, and on the night one of the two clocks changes and the other does not, an unlabelled
 *  time would be an hour off the reader's own. On such a night the sentence says that the
 *  gap changes (either clock may be the one, or both, hours apart); each time printed takes its own letters (`zoneLabelAt`). */
export function siteClock(timeZone: string | null, at: Date): SiteClock {
  const zone = usableZone(timeZone)
  if (zone === undefined) return { zone, label: null, note: timeZone ? UNKNOWN_ZONE : null }
  const ahead = (when: Date) => offsetMinutes(zone, when) - offsetMinutes(undefined, when)
  const now = ahead(at)
  let changes = false
  for (let hour = 1; hour <= 24 && !changes; hour += 1) changes = ahead(new Date(at.getTime() + hour * HOUR)) !== now
  if (now === 0 && !changes) return { zone, label: null, note: null }
  const label = lettersAt(zone, at)
  // The site's own letters change within the day ahead (#501): the sentence names both, as
  // each printed time takes its own. `label` stays the letters of this moment.
  let later: string | null = null
  for (let hour = 1; hour <= 24 && later === null; hour += 1) {
    const then = lettersAt(zone, new Date(at.getTime() + hour * HOUR))
    if (then !== label) later = then
  }
  const letters = later === null ? label : `${label}, then ${later}`
  const apart = now === 0 ? '' : `, ${span(Math.abs(now))} ${now > 0 ? 'ahead of' : 'behind'} yours`
  return { zone, label, note: `Times are the site's (${letters})${apart}.${changes ? ' The gap between the two clocks changes within a day.' : ''}` }
}

/** What to write after a time printed on this clock: the zone's letters as they are at that
 *  time ("PDT" before the clocks go back, "PST" after), or null for a clock that is simply
 *  the reader's. */
export function zoneLabelAt(clock: SiteClock, at: Date): string | null {
  return clock.label === null || clock.zone === undefined ? null : lettersAt(clock.zone, at)
}
