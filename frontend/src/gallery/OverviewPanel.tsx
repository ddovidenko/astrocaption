import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { api, ApiError, type GalleryOverview } from '../api'
import OverviewText from './OverviewText'

/** How often the panel asks again while a first text is being written. */
export const OVERVIEW_POLL_MS = 5000

const WRITING = 'The overview is being written. This can take a minute or two.'
const NOT_WRITTEN = 'The overview could not be written.'
const NOT_LOADED = 'The overview could not be loaded.'

/** What is known of one photo's overview. `of` says whose: an answer is only ever shown
 *  under the photo it was read for. */
type Read = { of: string; got: GalleryOverview | null; problem: 'written' | 'loaded' | null }

/** A published photo's AI overview in the gallery viewer (#385, SPEC § 5.5): it reads the
 *  text, waits while a first one is being written, and says so plainly when there is none
 *  to show. It only ever reads: nothing here can start an overview. */
export default function OverviewPanel({
  of,
  writing = false,
  onClose,
  onGone,
}: {
  of: string
  /** The page already knows a first text is being written for this photo. */
  writing?: boolean
  onClose(): void
  /** No overview for this reader (any more), and whose. */
  onGone(of: string): void
}) {
  const [read, setRead] = useState<Read | null>(null)
  const [tries, setTries] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const gone = useEffectEvent(onGone)
  // The photo last known to be having its text written: remembered across a failed poll
  // and Try again, so that a 404 afterwards is still read as a run that failed.
  const writingOf = useRef(writing ? of : null)

  // On opening only: a step to another photo leaves the focus on the arrow that made it.
  useEffect(() => {
    heading.current?.focus()
  }, [])

  useEffect(() => {
    let live = true
    let timer = 0
    const ask = async () => {
      try {
        const got = await api.galleryOverview(of)
        if (!live) return
        setRead({ of, got, problem: null })
        if (got.state === 'writing') {
          writingOf.current = of
          timer = window.setTimeout(() => void ask(), OVERVIEW_POLL_MS)
        } else if (writingOf.current === of) {
          writingOf.current = null
        }
      } catch (e) {
        if (!live) return
        if (e instanceof ApiError && e.status === 404) {
          // No overview for this reader. After "being written" that is a run that failed and
          // left no text; otherwise there is simply nothing here (any more) to open.
          if (writingOf.current === of) setRead({ of, got: null, problem: 'written' })
          else gone(of)
        } else {
          setRead({ of, got: null, problem: 'loaded' })
        }
      }
    }
    void ask()
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [of, tries])

  const shown = read?.of === of ? read : null
  const text = shown?.got?.state === 'ready' ? shown.got : null
  const status = shown?.problem === 'written' ? NOT_WRITTEN : shown?.problem === 'loaded' ? NOT_LOADED : shown?.got?.state === 'writing' ? WRITING : ''

  return (
    <aside id="viewer-overview" className="overview-panel" aria-label="AI overview">
      <header>
        <h2 ref={heading} tabIndex={-1}>
          AI overview
        </h2>
        <button type="button" className="overview-close" aria-label="Close the overview" title="Close (Esc)" onClick={onClose}>
          ×
        </button>
      </header>
      {/* Focusable, so that the keyboard can scroll a text that has no link to stop at. */}
      <div className="overview-body" tabIndex={0} aria-label="The overview's text" role="group" aria-busy={shown === null}>
        {text && <OverviewText blocks={text.blocks ?? []} sources={text.sources ?? []} writtenAt={text.written_at ?? null} />}
        {/* In the page from the start, so that what arrives in it is announced. */}
        <p className="overview-status" role="status">
          {status}
        </p>
        {shown?.problem === 'loaded' && (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setRead(null) // being read again: the last answer no longer stands
              heading.current?.focus() // the button leaves with that answer
              setTries((n) => n + 1)
            }}
          >
            Try again
          </button>
        )}
      </div>
    </aside>
  )
}
