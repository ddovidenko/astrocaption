import type { CurvePoint, SkyWindow } from '../sky'
import { clockTime } from './skyFormat'

const WIDTH = 600
const HEIGHT = 240
/** The plot's box inside the picture: room on the left for the degrees, below for the hours. */
const LEFT = 40
const RIGHT = 590
const TOP = 12
const BOTTOM = 212
const HOUR = 60 * 60_000
/** Half the room an hour's label takes ("12:00 AM"), so none is written off the picture. */
const HOUR_LABEL_HALF = 26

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
 *  line, with a dot on the curve while the object is above the horizon. It is one image to a
 *  screen reader, named by `label`, which says in words what the picture shows. */
export default function AltitudeChart({
  points,
  minAltitude,
  window,
  now,
  label,
}: {
  /** From `nightCurve`; never empty. */
  points: CurvePoint[]
  minAltitude: number
  window: SkyWindow | null
  now: Date
  label: string
}) {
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
    if (open && open.kind === kind) open.to = at
    else {
      if (open) open.to = at
      bands.push({ kind, from: at, to: at })
    }
  }

  // The curve where the object is above the horizon, in as many pieces as that takes.
  const pieces: string[] = []
  let piece: string[] = []
  for (const point of points) {
    if (point.altitude >= 0) piece.push(`${x(point.at.getTime())} ${y(point.altitude)}`)
    else if (piece.length > 0) {
      pieces.push(piece.join(' L'))
      piece = []
    }
  }
  if (piece.length > 0) pieces.push(piece.join(' L'))
  const curve = pieces.filter((p) => p.includes('L')).map((p) => `M${p}`).join(' ')

  // Whole hours on the reader's clock: every hour on a short chart, every second one on a long
  // one, and none so near an edge that its label would be cut off. They are stepped from the
  // first whole hour of that clock, which is not a whole hour of UTC everywhere. Every other
  // one that is written, from the second, is `minor`: a narrow window leaves those out, and
  // so always keeps the first.
  const every = last - first <= 5 * HOUR ? 1 : 2
  const firstHour = new Date(first)
  if (firstHour.getMinutes() !== 0 || firstHour.getSeconds() !== 0 || firstHour.getMilliseconds() !== 0) firstHour.setMinutes(60, 0, 0)
  const hours: { ms: number; minor: boolean }[] = []
  for (let ms = firstHour.getTime(); ms <= last; ms += HOUR) {
    const at = new Date(ms)
    if (at.getMinutes() !== 0 || at.getHours() % every !== 0) continue
    if (x(ms) < LEFT + HOUR_LABEL_HALF || x(ms) > RIGHT - HOUR_LABEL_HALF) continue
    hours.push({ ms, minor: hours.length % 2 === 1 })
  }

  const nowMs = now.getTime()
  const nowOnChart = nowMs >= first && nowMs <= last
  // The object's altitude now, between the two samples around it.
  let nowAltitude: number | null = null
  if (nowOnChart) {
    const after = points.findIndex((p) => p.at.getTime() >= nowMs)
    const b = points[after]!
    const a = points[Math.max(after - 1, 0)]!
    const span = b.at.getTime() - a.at.getTime()
    nowAltitude = span > 0 ? a.altitude + ((nowMs - a.at.getTime()) / span) * (b.altitude - a.altitude) : b.altitude
  }

  return (
    <svg className="altitude-chart" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={label}>
      <g aria-hidden="true">
        <rect className="plot" x={LEFT} y={TOP} width={RIGHT - LEFT} height={BOTTOM - TOP} />
        {bands.map((band) => (
          <rect key={band.from} className={`sky ${band.kind}`} x={x(band.from)} y={TOP} width={fixed(x(band.to) - x(band.from))} height={BOTTOM - TOP} />
        ))}
        {window && <rect className="window-band" x={x(window.start.getTime())} y={TOP} width={fixed(x(window.end.getTime()) - x(window.start.getTime()))} height={BOTTOM - TOP} />}
        {[30, 60, 90].map((degrees) => (
          <g key={degrees}>
            <line className="grid-line" x1={LEFT} x2={RIGHT} y1={y(degrees)} y2={y(degrees)} />
            <text className="degree-label" x={LEFT - 6} y={y(degrees) + 4} textAnchor="end">
              {degrees}°
            </text>
          </g>
        ))}
        <line className="horizon" x1={LEFT} x2={RIGHT} y1={BOTTOM} y2={BOTTOM} />
        {hours.map(({ ms, minor }) => (
          <g key={ms}>
            <line className="hour-tick" x1={x(ms)} x2={x(ms)} y1={BOTTOM} y2={BOTTOM + 4} />
            <text className={minor ? 'hour-label minor' : 'hour-label'} x={x(ms)} y={BOTTOM + 18} textAnchor="middle">
              {clockTime(new Date(ms))}
            </text>
          </g>
        ))}
        <line className="min-line" x1={LEFT} x2={RIGHT} y1={y(minAltitude)} y2={y(minAltitude)} />
        <text className="min-label" x={RIGHT - 4} y={Math.max(y(minAltitude) - 4, TOP + 10)} textAnchor="end">
          {minAltitude}°
        </text>
        {curve && <path className="curve" d={curve} />}
        {nowOnChart && <line className="now-line" x1={x(nowMs)} x2={x(nowMs)} y1={TOP} y2={BOTTOM} />}
        {nowAltitude !== null && nowAltitude >= 0 && <circle className="now-dot" cx={x(nowMs)} cy={y(nowAltitude)} r={4} />}
      </g>
    </svg>
  )
}
