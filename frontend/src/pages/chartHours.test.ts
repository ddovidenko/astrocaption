import { afterEach, describe, expect, it } from 'vitest'
import { hourLabels, NARROW_LABEL, PICTURE, WIDE_LABEL } from './chartHours'
import { usableZone, wallClock } from './siteClock'

const zone = process.env.TZ
afterEach(() => {
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
})

const HOUR = 3_600_000
const at = (iso: string) => new Date(iso).getTime()
/** The labels as "HH:MM" on the clock of the zone in force. */
const clock = (labels: number[]) => labels.map((ms) => new Date(ms).toTimeString().slice(0, 5))
/** Where a label is centred, in the picture's units. */
const x = (ms: number, first: number, last: number) => PICTURE.left + ((ms - first) / (last - first)) * (PICTURE.right - PICTURE.left)

describe('hourLabels (#457)', () => {
  it('takes the smallest step whose labels have room, anchored on the clock', () => {
    process.env.TZ = 'UTC'
    // A December night at 47° N with an hour either side: sixteen hours.
    const [first, last] = [at('2026-12-27T15:40:00Z'), at('2026-12-28T07:40:00Z')]
    expect(clock(hourLabels(first, last, WIDE_LABEL))).toEqual(['16:00', '18:00', '20:00', '22:00', '00:00', '02:00', '04:00', '06:00'])
    expect(clock(hourLabels(first, last, NARROW_LABEL))).toEqual(['18:00', '21:00', '00:00', '03:00', '06:00'])
    // Eight hours: every hour where the type is small, every second one where it is large.
    const [from, to] = [at('2026-12-27T20:26:00Z'), at('2026-12-28T04:26:00Z')]
    expect(clock(hourLabels(from, to, WIDE_LABEL))).toEqual(['21:00', '22:00', '23:00', '00:00', '01:00', '02:00', '03:00', '04:00'])
    // 04:00 is 26 minutes, some 30 units, from the right end: half of a wide label, not of a narrow one.
    expect(clock(hourLabels(from, to, NARROW_LABEL))).toEqual(['22:00', '00:00', '02:00'])
  })

  it('never writes a label that would run off the picture or into its neighbour', () => {
    process.env.TZ = 'UTC'
    for (const hours of [2.1, 3, 5, 8, 11.5, 16, 24, 26]) {
      for (const start of ['2026-06-21T21:02:00Z', '2026-12-27T15:40:00Z', '2026-03-01T18:59:00Z']) {
        for (const width of [WIDE_LABEL, NARROW_LABEL]) {
          const first = at(start)
          const last = first + hours * HOUR
          const xs = hourLabels(first, last, width).map((ms) => x(ms, first, last))
          const where = `${hours} h from ${start}, label ${width}`
          expect(xs.every((c) => c - width / 2 >= 0 && c + width / 2 <= PICTURE.width), where).toBe(true)
          expect(xs.every((c, i) => i === 0 || c - xs[i - 1]! >= width), where).toBe(true)
        }
      }
    }
  })

  it('a short night has more than one hour on a phone where the chart holds more than one', () => {
    process.env.TZ = 'UTC'
    // An hour of darkness and an hour either side: 22:20 to 01:20.
    const [first, last] = [at('2026-06-21T22:20:00Z'), at('2026-06-22T01:20:00Z')]
    expect(clock(hourLabels(first, last, NARROW_LABEL))).toEqual(['23:00', '00:00', '01:00'])
    // A few minutes of it: 22:02 to 00:08. Midnight is eight minutes from the plot's end, and
    // its label still ends inside the picture.
    expect(clock(hourLabels(at('2026-06-21T22:02:00Z'), at('2026-06-22T00:08:00Z'), NARROW_LABEL))).toEqual(['23:00', '00:00'])
  })

  it('a chart of thirty hours and more keeps its labels apart', () => {
    process.env.TZ = 'UTC'
    const [first, last] = [at('2026-12-27T11:10:00Z'), at('2026-12-28T17:10:00Z')]
    expect(clock(hourLabels(first, last, NARROW_LABEL))).toEqual(['12:00', '18:00', '00:00', '06:00', '12:00'])
    expect(clock(hourLabels(first, last, WIDE_LABEL))).toEqual(['12:00', '16:00', '20:00', '00:00', '04:00', '08:00', '12:00', '16:00'])
  })

  /** The whole clock hours that come twice between two instants: the night the clock goes back. */
  const repeated = (first: number, last: number) => {
    const seen = new Map<string, number>()
    const twice = new Set<string>()
    for (let ms = Math.ceil(first / 900_000) * 900_000; ms <= last; ms += 900_000) {
      const label = new Date(ms).toTimeString().slice(0, 5)
      if (!label.endsWith(':00')) continue
      if (seen.has(label) && ms - seen.get(label)! < 2 * HOUR) twice.add(label)
      seen.set(label, ms)
    }
    return [...twice]
  }

  it.each([
    // An hour comes twice on each of these nights, and it is a multiple of the step chosen for
    // at least one of the two label widths.
    ['Europe/Zurich', '2026-10-24T17:00:00Z', '2026-10-25T04:20:00Z', '02:00'],
    ['Europe/Helsinki', '2026-10-24T15:30:00Z', '2026-10-25T04:30:00Z', '03:00'],
    ['Europe/Athens', '2026-10-24T16:00:00Z', '2026-10-25T04:40:00Z', '03:00'],
    ['Atlantic/Azores', '2026-10-24T19:00:00Z', '2026-10-25T07:30:00Z', '00:00'],
    // 2025: the zone's rules for later years have changed between releases of the time-zone data.
    ['America/Havana', '2025-11-01T22:30:00Z', '2025-11-02T11:30:00Z', '00:00'],
  ])('writes an hour the clock repeats once, on the night the clocks go back: %s', (tz, from, to, hour) => {
    process.env.TZ = tz
    const [first, last] = [at(from), at(to)]
    expect(repeated(first, last), `${tz} has no repeated hour on this night: the row tests nothing`).toEqual([hour])
    for (const width of [WIDE_LABEL, NARROW_LABEL]) {
      const labels = hourLabels(first, last, width)
      const xs = labels.map((ms) => x(ms, first, last))
      const where = `${tz}, label ${width}: ${clock(labels).join(' ')}`
      expect(xs.every((c, i) => i === 0 || c - xs[i - 1]! >= width), where).toBe(true)
      expect(new Set(clock(labels)).size, where).toBe(labels.length)
      expect(labels.length, where).toBeGreaterThanOrEqual(3)
    }
  })

  it('writes a repeated hour once where its two instants would both have had room', () => {
    // A chart short enough that an hour is wider than a label: the second 02:00 would not be
    // over the first, only a second 02:00.
    process.env.TZ = 'Europe/Zurich'
    const [first, last] = [at('2026-10-24T20:00:00Z'), at('2026-10-25T05:30:00Z')]
    expect(clock(hourLabels(first, last, WIDE_LABEL))).toEqual(['22:00', '00:00', '02:00', '04:00', '06:00'])
  })

  it.each([
    // The repeated hour is 01:00, a multiple of neither step; and a half hour repeats, no whole one.
    ['America/New_York', '2026-10-31T21:30:00Z', '2026-11-01T11:00:00Z'],
    ['Australia/Lord_Howe', '2026-04-04T07:00:00Z', '2026-04-04T19:30:00Z'],
  ])('keeps its labels apart on a fall-back night whose repeated time is not labelled: %s', (tz, from, to) => {
    process.env.TZ = tz
    const [first, last] = [at(from), at(to)]
    for (const width of [WIDE_LABEL, NARROW_LABEL]) {
      const labels = hourLabels(first, last, width)
      const xs = labels.map((ms) => x(ms, first, last))
      expect(xs.every((c, i) => i === 0 || c - xs[i - 1]! >= width), `${tz}, label ${width}: ${clock(labels).join(' ')}`).toBe(true)
      expect(new Set(clock(labels)).size).toBe(labels.length)
    }
  })

  it('keeps a label that still has room the night the clock goes forward', () => {
    // Miami, 7 to 8 March 2026: 02:00 does not exist, so midnight and 03:00 are two hours
    // apart, not three. On a phone that is 94 units for an 80-unit label: nearer than the
    // step allows, and not over its neighbour. (06:00 is too near the chart's end.)
    process.env.TZ = 'America/New_York'
    const [first, last] = [at('2026-03-07T22:35:00Z'), at('2026-03-08T10:14:00Z')]
    expect(clock(hourLabels(first, last, NARROW_LABEL))).toEqual(['18:00', '21:00', '00:00', '03:00'])
  })

  it('labels whole hours where the clock is 45 minutes off the hour from UTC', () => {
    process.env.TZ = 'Asia/Kathmandu'
    const labels = clock(hourLabels(at('2026-12-27T12:00:00Z'), at('2026-12-28T02:00:00Z'), WIDE_LABEL))
    expect(labels.length).toBeGreaterThanOrEqual(6)
    expect(labels.every((label) => label.endsWith(':00'))).toBe(true)
  })

  it('keeps its whole hours across a daylight-saving step of half an hour', () => {
    // Lord Howe Island goes from UTC+10:30 to UTC+11 at 15:30 UTC on 3 October 2026: the whole
    // hours of its clock are on UTC's half hours before that, and on its hours after.
    process.env.TZ = 'Australia/Lord_Howe'
    const change = at('2026-10-03T15:30:00Z')
    const labels = hourLabels(at('2026-10-03T08:10:00Z'), at('2026-10-03T20:10:00Z'), WIDE_LABEL)
    expect(clock(labels).every((label) => label.endsWith(':00'))).toBe(true)
    expect(labels.filter((ms) => ms < change).length).toBeGreaterThanOrEqual(3)
    expect(labels.filter((ms) => ms >= change).length).toBeGreaterThanOrEqual(2)
  })
  describe('on a site clock that is not the reader\'s (#451)', () => {
    it('finds the whole hours of that clock, not of this one', () => {
      process.env.TZ = 'America/Chicago'
      const kathmandu = usableZone('Asia/Kathmandu') ?? 'Asia/Katmandu'
      const [first, last] = [at('2026-12-27T12:00:00Z'), at('2026-12-28T02:00:00Z')]
      const labels = hourLabels(first, last, WIDE_LABEL, kathmandu)
      expect(labels.length).toBeGreaterThanOrEqual(6)
      expect(labels.every((ms) => wallClock(kathmandu, new Date(ms)).minute === 0)).toBe(true)
      // Nepal is 5:45 from UTC: none of them is a whole hour in Chicago.
      expect(labels.every((ms) => new Date(ms).getMinutes() !== 0)).toBe(true)
      // And they are the step's multiples on that clock.
      expect(labels.every((ms) => wallClock(kathmandu, new Date(ms)).hour % 2 === 0)).toBe(true)
    })

    it('writes an hour that clock repeats once, whatever this one does that night', () => {
      process.env.TZ = 'America/Chicago'
      const [first, last] = [at('2026-10-24T20:00:00Z'), at('2026-10-25T05:30:00Z')]
      const hours = hourLabels(first, last, WIDE_LABEL, 'Europe/Zurich').map((ms) => wallClock('Europe/Zurich', new Date(ms)).hour)
      expect(hours).toEqual([22, 0, 2, 4, 6])
    })

    it('with no zone is what it was', () => {
      process.env.TZ = 'Europe/Zurich'
      const [first, last] = [at('2026-12-27T15:40:00Z'), at('2026-12-28T07:40:00Z')]
      expect(hourLabels(first, last, WIDE_LABEL, undefined)).toEqual(hourLabels(first, last, WIDE_LABEL))
    })
  })
})
