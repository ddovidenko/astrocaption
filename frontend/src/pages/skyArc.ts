import type { NightArc } from '../sky'

/** The card's arc (#509) as geometry: the drawing is as wide as the night, dusk at its left
 *  and dawn at its right. Its box is stretched to the room beside the path when drawn, so only
 *  the proportions along it matter. Pure, so it is tested without a browser. */

/** The drawing's box, and where in it the night and the altitudes go. */
export const ARC_BOX = { width: 120, height: 18, left: 2, right: 118, base: 16, top: 4 } as const

export interface ArcShape {
  /** The part of the object's window that is already gone, and the part still to come, as
   *  SVG paths; null for a part that is empty. */
  past: string | null
  ahead: string | null
  /** Where the object crosses the meridian (a point of the curve), and whether it already
   *  has; null when it does not while it is up. */
  tick: { x: number; y: number; past: boolean } | null
  /** Now on the base line; null before dusk and after dawn. */
  nowX: number | null
}

const round = (n: number) => Math.round(n * 10) / 10

/** The arc at `now`. The curve rises from just above the base line at the minimum altitude
 *  to the top of the box at the zenith, so a low object draws a low arc. */
export function arcShape(arc: NightArc, minAltitude: number, now: Date): ArcShape {
  const { left, right, base, top } = ARC_BOX
  const dusk = arc.night.start.getTime()
  const span = arc.night.end.getTime() - dusk
  const x = (ms: number) => round(left + (span > 0 ? Math.min(Math.max((ms - dusk) / span, 0), 1) : 0) * (right - left))
  const room = 90 - minAltitude
  const y = (altitude: number) => round(base - 2 - (room > 0 ? Math.min(Math.max((altitude - minAltitude) / room, 0), 1) : 0) * (base - 2 - top))
  const at = now.getTime()
  const past: string[] = []
  const ahead: string[] = []
  arc.curve.forEach((point, i) => {
    const before = arc.curve[i - 1]
    // The curve is cut at now: the point there belongs to both parts.
    if (before && before.at < at && at < point.at) {
      const share = (at - before.at) / (point.at - before.at)
      const cut = `${x(at)} ${y(before.altitude + (point.altitude - before.altitude) * share)}`
      past.push(cut)
      ahead.push(cut)
    }
    ;(point.at <= at ? past : ahead).push(`${x(point.at)} ${y(point.altitude)}`)
    if (point.at === at) ahead.push(`${x(point.at)} ${y(point.altitude)}`)
  })
  const path = (points: string[]) => (points.length > 1 ? `M${points.join(' L')}` : null)
  const transit = arc.transit?.getTime()
  /** The curve's altitude at an instant inside it, between the two samples around it. */
  const altitudeAt = (ms: number) => {
    const after = arc.curve.findIndex((point) => point.at >= ms)
    const [a, b] = [arc.curve[Math.max(after - 1, 0)], arc.curve[after]]
    if (!a || !b) return arc.curve[arc.curve.length - 1]?.altitude ?? minAltitude
    return b.at === a.at ? b.altitude : a.altitude + ((b.altitude - a.altitude) * (ms - a.at)) / (b.at - a.at)
  }
  return {
    past: path(past),
    ahead: path(ahead),
    tick: transit === undefined ? null : { x: x(transit), y: y(altitudeAt(transit)), past: transit < at },
    nowX: at >= dusk && at <= dusk + span ? x(at) : null,
  }
}
