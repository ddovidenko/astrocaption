import type { NightArc } from '../sky'
import { ARC_BOX, arcShape } from './skyArc'

/** Tonight at a glance for one object (#509): a small strip beside the card's compass path
 *  that is the night, dusk at its left and dawn at its right; the chart dialog is the full picture. The curve is the object's window, higher where the
 *  object is higher: dim where it is already gone, the accent where it is still to come. The
 *  dot on the base line is now, and the tick across the curve is the moment the object
 *  crosses the meridian. `label` says the same in words, to a screen reader and on hover.
 *  The box is stretched to its room (styles.css keeps the strokes their own width), so the
 *  dot is a stroke with round ends, which stays round, and not a circle, which would not. */
export default function SkyArc({ arc, minAltitude, now, label }: { arc: NightArc; minAltitude: number; now: Date; label: string }) {
  const shape = arcShape(arc, minAltitude, now)
  const { width, height, left, right, base } = ARC_BOX
  return (
    <svg className="sky-arc" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <title>{label}</title>
      <path className="arc-night" d={`M${left} ${base}H${right}`} />
      {shape.past && <path className="arc-past" d={shape.past} />}
      {shape.ahead && <path className="arc-ahead" d={shape.ahead} />}
      {shape.tick && <path className={shape.tick.past ? 'arc-tick past' : 'arc-tick'} d={`M${shape.tick.x} ${shape.tick.y - 3.5}v7`} />}
      {shape.nowX !== null && <path className="arc-now" d={`M${shape.nowX} ${base}h0.01`} />}
    </svg>
  )
}
