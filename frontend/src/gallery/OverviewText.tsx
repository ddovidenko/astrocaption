import type { ReactNode } from 'react'
import type { OverviewBlock, OverviewSource, OverviewSpan } from '../api'
import { dayLabel } from '../day'

/** The server keeps only https links to trusted sites (SPEC § 7); the page does not take its
 *  word for it. Anything else is drawn as its text. */
function safe(href: string | null | undefined): string | null {
  return href && href.startsWith('https://') ? href : null
}

function Out({ href, label, children }: { href: string; label?: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" aria-label={label}>
      {children}
    </a>
  )
}

function Span({ span }: { span: OverviewSpan }) {
  const href = safe(span.href)
  if (span.cite != null) {
    return <sup>{href ? <Out href={href} label={`Source ${span.cite}`}>{span.text}</Out> : span.text}</sup>
  }
  let out: ReactNode = span.text
  if (span.em) out = <em>{out}</em>
  if (span.strong) out = <strong>{out}</strong>
  return href ? <Out href={href}>{out}</Out> : <>{out}</>
}

function Spans({ spans }: { spans: OverviewSpan[] }) {
  // Never reordered, so the position is the key.
  return spans.map((span, i) => <Span key={i} span={span} />)
}

/** A published photo's AI overview (#385), drawn from the structure the server parsed. Only
 *  text nodes, the few elements below and vetted links: nothing the model wrote is markup. */
export default function OverviewText({
  blocks,
  sources,
  writtenAt,
}: {
  blocks: OverviewBlock[]
  sources: OverviewSource[]
  writtenAt: string | null
}) {
  return (
    <>
      {blocks.map((block, i) =>
        block.type === 'heading' ? (
          <h3 key={i}>
            <Spans spans={block.spans} />
          </h3>
        ) : block.type === 'list' ? (
          <ul key={i}>
            {block.items.map((item, j) => (
              <li key={j}>
                <Spans spans={item} />
              </li>
            ))}
          </ul>
        ) : (
          <p key={i}>
            <Spans spans={block.spans} />
          </p>
        ),
      )}
      {sources.length > 0 && (
        <>
          <h3 id="overview-sources">Sources</h3>
          <ol className="overview-sources" aria-labelledby="overview-sources">
            {sources.map((source) => {
              const href = safe(source.url)
              return (
                <li key={source.n} value={source.n}>
                  {href ? <Out href={href}>{source.title}</Out> : source.title}
                </li>
              )
            })}
          </ol>
        </>
      )}
      <footer className="overview-foot">
        <p>Written by AI. It may contain mistakes.</p>
        {writtenAt && <p>Written {dayLabel(writtenAt)}</p>}
      </footer>
    </>
  )
}
