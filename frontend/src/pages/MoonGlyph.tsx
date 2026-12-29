const R = 9
const C = 10

/** Tonight's Moon as a small disc (#458): the lit part drawn to its real fraction, on the
 *  side it is really lit on. From the northern hemisphere a waxing Moon is lit on the right
 *  and a waning one on the left; from the southern, the other way round. The edge of the lit
 *  part (the terminator) is half an ellipse: flat at half, curving back for a crescent,
 *  bulging past the middle for a gibbous Moon. For the eye only: the line beside it says the
 *  same in words. */
export default function MoonGlyph({ lit, waxing, south }: { lit: number; waxing: boolean; south: boolean }) {
  const part = Number.isFinite(lit) ? Math.min(Math.max(lit, 0), 1) : 0
  // How far the terminator is from the middle, in radii; rounded so that the path is stable.
  const reach = Math.round(Math.abs(1 - 2 * part) * R * 10) / 10
  const shape = `M${C} ${C - R} A${R} ${R} 0 0 1 ${C} ${C + R} A${reach} ${R} 0 0 ${part >= 0.5 ? 1 : 0} ${C} ${C - R} Z`
  return (
    <svg className="moon-glyph" viewBox="0 0 20 20" aria-hidden="true">
      <circle className="moon-glyph-disc" cx={C} cy={C} r={R} />
      {part > 0 && <path className="moon-glyph-lit" d={shape} transform={waxing !== south ? undefined : 'translate(20 0) scale(-1 1)'} />}
    </svg>
  )
}
