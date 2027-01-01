import { chartKind, type ChartKind } from './chartKind'

/** What a card with no photo draws in the picture's place (#509): a faint star chart, and on
 *  it a drawing of the kind of object the entry is. For the eye only: the card's text names
 *  the type. */

/** Stars as `[x, y, radius]` on the 300 × 200 chart. */
type Star = readonly [number, number, number]

const stars = (list: readonly Star[]) => list.map(([x, y, r]) => <circle key={`${x}-${y}`} cx={x} cy={y} r={r} />)

const GLOBULAR: readonly Star[] = [
  [128, 86, 1.4], [171, 90, 1.4], [165, 121, 1.4], [133, 119, 1.4], [150, 70, 1.2], [118, 104, 1.2],
  [183, 106, 1.2], [152, 133, 1.2], [140, 94, 1.6], [160, 105, 1.6], [146, 112, 1.3], [158, 88, 1.3],
]
const OPEN: readonly Star[] = [
  [112, 128, 2.6], [134, 88, 3.2], [168, 96, 2.6], [194, 66, 3], [126, 54, 2.2], [182, 134, 1.6], [96, 78, 1.6],
]
const FIELD: readonly Star[] = [
  [84, 52, 1.2], [214, 60, 1.4], [226, 128, 1.1], [70, 136, 1.3], [112, 160, 1.1], [196, 158, 1.2],
  [138, 40, 1.1], [240, 92, 1.2], [60, 96, 1.1],
]

function drawing(kind: ChartKind) {
  switch (kind) {
    case 'globular':
      return (
        <g className="chart-stars">
          <circle cx="150" cy="100" r="26" opacity="0.16" />
          <circle cx="150" cy="100" r="15" opacity="0.28" />
          <circle cx="150" cy="100" r="7" opacity="0.55" />
          {stars(GLOBULAR)}
        </g>
      )
    case 'open':
      return (
        <>
          <path className="chart-line" d="M112 128l22-40 34 8 26-30M134 88l-8-34" />
          <g className="chart-stars">{stars(OPEN)}</g>
        </>
      )
    case 'double':
      return (
        <g className="chart-stars">
          <circle cx="140" cy="104" r="5" />
          <circle cx="163" cy="93" r="3.4" />
          <circle cx="140" cy="104" r="12" opacity="0.14" />
          <circle cx="163" cy="93" r="9" opacity="0.14" />
        </g>
      )
    case 'galaxy':
      return (
        <g transform="rotate(-24 150 100)">
          <ellipse className="chart-stars" cx="150" cy="100" rx="58" ry="20" opacity="0.1" />
          <ellipse className="chart-outline" cx="150" cy="100" rx="58" ry="20" />
          <ellipse className="chart-outline" cx="150" cy="100" rx="34" ry="11" opacity="0.6" />
          <ellipse className="chart-stars" cx="150" cy="100" rx="10" ry="6" opacity="0.6" />
        </g>
      )
    case 'nebula':
      return (
        <>
          <path className="chart-outline dashed" d="M104 104c-6-26 18-48 44-42 16-14 46-4 48 18 18 10 14 40-8 44-10 18-40 20-52 6-18 6-34-8-32-26z" />
          <path className="chart-outline" opacity="0.6" d="M128 100c2-14 18-22 30-14 12-4 22 8 18 20-8 12-34 14-48-6z" />
        </>
      )
    case 'dark':
      // A dark cloud is what hides the stars: a field of them, and a patch with none.
      return (
        <>
          <g className="chart-stars" opacity="0.8">
            {stars(FIELD)}
          </g>
          <path className="chart-dark" d="M108 112c-10-22 8-46 34-44 14-12 40-8 46 10 20 6 20 34 2 42-8 16-34 20-48 8-16 6-30-2-34-16z" />
        </>
      )
  }
}

export default function ObjectChart({ type }: { type: string }) {
  const kind = chartKind(type)
  return (
    <svg className="object-chart" viewBox="0 0 300 200" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <g className="chart-grid">
        <circle cx="150" cy="100" r="90" />
        <circle cx="150" cy="100" r="56" />
        <path d="M150 0v200M0 100h300" />
      </g>
      {kind && <g data-kind={kind}>{drawing(kind)}</g>}
    </svg>
  )
}
