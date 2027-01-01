import { useId } from 'react'
import type { CurvePoint, SkyWindow } from '../sky'
import { hourLabels, NARROW_LABEL, PICTURE, WIDE_LABEL } from './chartHours'
import type { ClockZone } from './siteClock'
import { clockTime } from './skyFormat'

const { width: WIDTH, height: HEIGHT, left: LEFT, right: RIGHT, top: TOP, bottom: BOTTOM } = PICTURE

/** What the Sun is doing at a sample, for the chart's background. */
function skyKind(sun: number): 'sky-day' | 'sky-twilight' | 'sky-night' {
  return sun >= 0 ? 'sky-day' : sun >= -18 ? 'sky-twilight' : 'sky-night'
}

const fixed = (n: number) => Number(n.toFixed(1))

/** Tonight's altitude of one object, drawn by hand (#444, SPEC § 5.6): no chart library. Time
 *  runs left to right across `points` (the whole night with an hour either side), altitude
 *  from the horizon at the bottom to the zenith at the top. Behind the curve the sky is shaded
 *  day, twilight and night from the Sun's altitude at each sample; the owner's minimum is a
 *  dashed line with its value written on it; the window that qualifies is a band; "now" is a
 *  line, with a dot at the object's altitude while it is above the horizon; the Moon's
 *  altitude is a second, fainter curve (#458). The object's curve is dim, and the accent
 *  inside the window (#509), as the card's arc is; the moment it crosses the meridian while
 *  it is up is a dashed line with the word on it. Under each curve is a faint fill, the
 *  object's inside its window only; the window's ends and the crossing are dots on the curve
 *  with their times. The whole hours
 *  along the bottom are written twice, for the chart's own type and for the larger type it is
 *  given where it is drawn small (`hourLabels`, #457); the stylesheet shows one set. It is
 *  one image to a screen reader, named by `label`, which says in words what the picture
 *  shows. A curve of fewer than two samples has no extent in time and is not drawn at all. */
export default function AltitudeChart({
  points,
  minAltitude,
  window,
  now,
  nowAltitude,
  transit = null,
  label,
  zone,
}: {
  /** From `nightCurve`. */
  points: CurvePoint[]
  minAltitude: number
  window: SkyWindow | null
  now: Date
  /** The object's altitude at `now`, as the line under the chart has it: the dot is put there,
   *  not between two samples, so the two never disagree about the horizon (#457). */
  nowAltitude: number
  /** When the object crosses the meridian while it is up tonight (#509); null when it does not. */
  transit?: Date | null
  label: string
  /** Whose clock the hours along the bottom are (#451): the site's, or the device's for none. */
  zone?: ClockZone
}) {
  const clipId = useId()
  if (points.length < 2) return null
  const first = points[0]!.at.getTime()
  const last = points.at(-1)!.at.getTime()
  const x = (ms: number) => fixed(LEFT + ((Math.min(Math.max(ms, first), last) - first) / (last - first)) * (RIGHT - LEFT))
  const y = (altitude: number) => fixed(BOTTOM - (Math.min(Math.max(altitude, 0), 90) / 90) * (BOTTOM - TOP))

  // One rectangle per stretch of the same sky, each running to where the next begins.
  const bands: { kind: string; from: number; to: number }[] = []
  for (const point of points) {
    const kind = skyKind(point.sun)
    const at = point.at.getTime()
    const open = bands.at(-1)
    if (open) open.to = at
    if (open?.kind !== kind) bands.push({ kind, from: at, to: at })
  }

  // A curve where its altitude is above the horizon, in as many pieces as that takes; each
  // piece is its points, "x y".
  const piecesOf = (altitudeOf: (point: CurvePoint) => number) => {
    const pieces: string[][] = []
    let piece: string[] = []
    for (const point of points) {
      const altitude = altitudeOf(point)
      if (altitude >= 0) piece.push(`${x(point.at.getTime())} ${y(altitude)}`)
      else if (piece.length > 0) {
        pieces.push(piece)
        piece = []
      }
    }
    if (piece.length > 0) pieces.push(piece)
    return pieces.filter((p) => p.length > 1)
  }
  const lineOf = (pieces: string[][]) => pieces.map((p) => `M${p.join(' L')}`).join(' ')
  // What is under a curve, down to the horizon (#509).
  const areaOf = (pieces: string[][]) =>
    pieces.map((p) => `M${p[0]!.split(' ')[0]} ${BOTTOM} L${p.join(' L')} L${p.at(-1)!.split(' ')[0]} ${BOTTOM}Z`).join(' ')
  const own = piecesOf((point) => point.altitude)
  const curve = lineOf(own)
  // The Moon's (#458), fainter and behind the object's: where it is in the sky while the
  // object is where the other curve says. What it means for the object is the dialog's line.
  // Drawn above the chart's own horizon, 0°; the line's "up until" allows for air and the
  // Moon's width (−0.8°), so its time is a few minutes after the curve meets the axis.
  const moon = piecesOf((point) => point.moon)
  const moonCurve = lineOf(moon)

  /** The object's altitude at an instant on the chart, between the two samples around it. */
  const altitudeAt = (ms: number) => {
    const after = points.findIndex((point) => point.at.getTime() >= ms)
    const [a, b] = [points[Math.max(after - 1, 0)]!, points[after === -1 ? points.length - 1 : after]!]
    const span = b.at.getTime() - a.at.getTime()
    return span > 0 ? a.altitude + ((b.altitude - a.altitude) * (ms - a.at.getTime())) / span : b.altitude
  }
  // The window's ends and the crossing, as dots on the curve with their times (#509). The
  // words are for a chart at its own size: the stylesheet leaves them out where it is small.
  const time = (ms: number) => clockTime(new Date(ms), { timeZone: zone })
  const marks: { key: string; cx: number; cy: number; note: string | null; anchor: 'start' | 'middle' | 'end'; dx: number; dy: number }[] = []
  if (window) {
    const [from, to] = [window.start.getTime(), window.end.getTime()]
    const underWay = from <= now.getTime()
    const [fx, tx] = [x(from), x(to)]
    marks.push({ key: 'start', cx: fx, cy: y(altitudeAt(from)), note: underWay ? null : time(from), ...(fx - LEFT < 70 ? { anchor: 'start', dx: 7 } : { anchor: 'end', dx: -7 }), dy: -7 })
    marks.push({ key: 'end', cx: tx, cy: y(altitudeAt(to)), note: time(to), ...(RIGHT - tx < 70 ? { anchor: 'end', dx: -7 } : { anchor: 'start', dx: 7 }), dy: -7 })
  }
  const nowMs = now.getTime()
  const nowOnChart = nowMs >= first && nowMs <= last
  const transitMs = transit?.getTime()
  const meridianX = transitMs !== undefined && transitMs >= first && transitMs <= last ? x(transitMs) : null
  if (meridianX !== null && transitMs !== undefined) {
    const altitude = altitudeAt(transitMs)
    const cy = y(altitude)
    // Over the dot, kept inside the plot: under it where the curve is at the top.
    marks.push({ key: 'peak', cx: meridianX, cy, note: `${Math.round(altitude)}° · ${time(transitMs)}`, anchor: 'middle', dx: fixed(Math.min(Math.max(meridianX, LEFT + 50), RIGHT - 50) - meridianX), dy: cy - 11 < TOP + 10 ? 20 : -11 })
  }
  // An end of the window that the crossing is close to leaves its time to the crossing's
  // note, which would lie over it: from further off where the end's own note runs towards
  // the crossing (an end near the plot's edge) than where it runs away from it.
  if (meridianX !== null)
    for (const mark of marks) {
      const towards = (mark.anchor === 'start') === (mark.cx < meridianX)
      if (mark.key !== 'peak' && Math.abs(mark.cx - meridianX) < (towards ? 100 : 35)) mark.note = null
    }
  // The word goes on the side of the line that has room for it.
  const meridianLeft = meridianX !== null && meridianX > RIGHT - 70

  return (
    <svg className="altitude-chart" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={label}>
      <g aria-hidden="true">
        <rect className="plot" x={LEFT} y={TOP} width={RIGHT - LEFT} height={BOTTOM - TOP} />
        {bands.map((band) => (
          <rect key={band.from} className={`sky ${band.kind}`} x={x(band.from)} y={TOP} width={fixed(x(band.to) - x(band.from))} height={BOTTOM - TOP} />
        ))}
        {window && (
          <>
            <rect className="window-band" x={x(window.start.getTime())} y={TOP} width={fixed(x(window.end.getTime()) - x(window.start.getTime()))} height={BOTTOM - TOP} />
            <clipPath id={clipId}>
              <rect x={x(window.start.getTime())} y={TOP} width={fixed(x(window.end.getTime()) - x(window.start.getTime()))} height={BOTTOM - TOP} />
            </clipPath>
          </>
        )}
        {[30, 60, 90].map((degrees) => (
          <g key={degrees}>
            <line className="grid-line" x1={LEFT} x2={RIGHT} y1={y(degrees)} y2={y(degrees)} />
            <text className="degree-label" x={LEFT - 6} y={y(degrees) + 4} textAnchor="end">
              {degrees}°
            </text>
          </g>
        ))}
        <line className="horizon" x1={LEFT} x2={RIGHT} y1={BOTTOM} y2={BOTTOM} />
        {(['wide', 'narrow'] as const).map((size) => (
          <g key={size} className={`hours ${size}`}>
            {hourLabels(first, last, size === 'wide' ? WIDE_LABEL : NARROW_LABEL, zone).map((ms) => (
              <g key={ms}>
                <line className="hour-tick" x1={x(ms)} x2={x(ms)} y1={BOTTOM} y2={BOTTOM + 4} />
                <text className="hour-label" x={x(ms)} y={BOTTOM + 18} textAnchor="middle">
                  {clockTime(new Date(ms), { timeZone: zone })}
                </text>
              </g>
            ))}
          </g>
        ))}
        <line className="min-line" x1={LEFT} x2={RIGHT} y1={y(minAltitude)} y2={y(minAltitude)} />
        <text className="min-label" x={RIGHT - 4} y={Math.max(y(minAltitude) - 4, TOP + 10)} textAnchor="end">
          {minAltitude}°
        </text>
        {moonCurve && <path className="moon-area" d={areaOf(moon)} />}
        {moonCurve && <path className="moon-curve" d={moonCurve} />}
        {curve && window && <path className="curve-area" d={areaOf(own)} clipPath={`url(#${clipId})`} />}
        {meridianX !== null && (
          <>
            <line className="meridian-line" x1={meridianX} x2={meridianX} y1={TOP} y2={BOTTOM} />
            <text className="meridian-label" x={meridianX + (meridianLeft ? -5 : 5)} y={BOTTOM - 6} textAnchor={meridianLeft ? 'end' : 'start'}>
              Meridian
            </text>
          </>
        )}
        {curve && <path className="curve" d={curve} />}
        {curve && window && <path className="curve-window" d={curve} clipPath={`url(#${clipId})`} />}
        {curve &&
          marks.map((mark) => (
            <g key={mark.key} className={`mark mark-${mark.key}`}>
              <circle className="mark-dot" cx={mark.cx} cy={mark.cy} r={3.5} />
              {mark.note && (
                <text className="chart-note" x={fixed(mark.cx + mark.dx)} y={fixed(mark.cy + mark.dy)} textAnchor={mark.anchor}>
                  {mark.note}
                </text>
              )}
            </g>
          ))}
        {nowOnChart && <line className="now-line" x1={x(nowMs)} x2={x(nowMs)} y1={TOP} y2={BOTTOM} />}
        {nowOnChart && nowAltitude >= 0 && <circle className="now-dot" cx={x(nowMs)} cy={y(nowAltitude)} r={4} />}
      </g>
    </svg>
  )
}
