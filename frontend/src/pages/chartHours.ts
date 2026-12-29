import { wallClock, type ClockZone } from './siteClock'

/** The altitude chart's picture (#444), in its own units: the plot's box inside it leaves room
 *  on the left for the degrees and below for the hours. */
export const PICTURE = { width: 600, height: 240, left: 40, right: 590, top: 12, bottom: 212 } as const

/** The room an hour's label takes at its longest ("12:00 AM"), in the picture's units: in the
 *  chart's own type, and in the larger type it is given where it is drawn small (a phone). */
export const WIDE_LABEL = 52
export const NARROW_LABEL = 80

const HOUR = 60 * 60_000
const QUARTER = 15 * 60_000
/** How far apart two labels' centres must be, in label widths: a fifth of one between them. */
const APART = 1.2
const STEPS = [1, 2, 3, 4, 6, 12]

/** The whole hours to write along the bottom of a chart that runs from `first` to `last`
 *  (#457), as instants: every hour of the reader's clock that is a multiple of the smallest
 *  step (1, 2, 3, 4, 6 or 12 h) at which labels `labelWidth` wide stand clear of each other,
 *  less any whose label would run off the picture or over the one before it. One rule for a
 *  short night, a polar one, the night the clocks change and every window size.
 *
 *  The hours are looked for on the quarters of UTC, not stepped from the first: a clock is a
 *  whole number of quarters from UTC everywhere, but not of hours (Nepal), and not by the same
 *  amount all night (Lord Howe Island moves its clock by half an hour). The clock is `zone`'s
 *  (#451: the site's), or the device's own for none. */
export function hourLabels(first: number, last: number, labelWidth: number, zone?: ClockZone): number[] {
  const perMs = (PICTURE.right - PICTURE.left) / (last - first)
  const step = STEPS.find((hours) => hours * HOUR * perMs >= labelWidth * APART) ?? STEPS.at(-1)!
  const labels: number[] = []
  for (let ms = Math.ceil(first / QUARTER) * QUARTER; ms <= last; ms += QUARTER) {
    const at = wallClock(zone, new Date(ms))
    if (at.minute !== 0 || at.hour % step !== 0) continue
    const centre = PICTURE.left + (ms - first) * perMs
    if (centre - labelWidth / 2 < 0 || centre + labelWidth / 2 > PICTURE.width) continue
    // An hour the clock has twice (the night it goes back) is a multiple of the step at both
    // instants, an hour apart whatever the step: it is written once, at the first. Nor is
    // any label written over the one before it; one that only stands a little nearer than
    // the step allows (an hour is missing between them the night the clock goes forward) stays.
    const before = labels.at(-1)
    if (before !== undefined && wallClock(zone, new Date(before)).hour === at.hour && ms - before < 2 * HOUR) continue
    if (before !== undefined && (ms - before) * perMs < labelWidth) continue
    labels.push(ms)
  }
  return labels
}
