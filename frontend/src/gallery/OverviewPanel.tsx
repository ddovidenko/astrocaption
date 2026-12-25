import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { api, ApiError, type GalleryOverview, type ImageOverview } from '../api'
import OverviewOwner from './OverviewOwner'
import OverviewText from './OverviewText'

/** How often the panel asks again while a first text is being written. */
export const OVERVIEW_POLL_MS = 5000
/** How long the panel goes on asking for a text that is being written. Far longer than one
 *  takes: past it, something is stuck, and the reader is offered Try again. */
export const OVERVIEW_WAIT_MS = 10 * 60 * 1000

const WRITING = 'The overview is being written. This can take a minute or two.'
const NOT_WRITTEN = 'The overview could not be written.'
const NOT_LOADED = 'The overview could not be loaded.'

/** What is known of one photo's overview. `of` says whose: an answer is only ever shown
 *  under the photo it was read for. */
type Read = { of: string; got: GalleryOverview | null; problem: 'written' | 'loaded' | null }

/** A published photo's AI overview in the gallery viewer (#385, SPEC § 5.5): it reads the
 *  text, waits while a first one is being written, and says so plainly when there is none
 *  to show. For a visitor it only ever reads. Signed in, the owner also gets a strip under
 *  the text that says how the newest attempt stands and lets them ask for one. */
export default function OverviewPanel({
  of,
  writing = false,
  onClose,
  onGone,
  owner,
  fresh = 0,
  hold = false,
}: {
  of: string
  /** The page already knows a first text is being written for this photo. */
  writing?: boolean
  onClose(): void
  /** No overview for this reader (any more), and whose. Never called for the owner: a photo
   *  without a text is theirs to write one for. */
  onGone(of: string): void
  /** The signed-in owner's view of this photo's overview, and how to ask for one. */
  owner?: { state: ImageOverview; averageUsd: number | null; pending: boolean; problem: string | null; onAsk(): void }
  /** A change makes the panel read the text again (the owner's state moved on). The text
   *  that is shown stays until the new answer lands. */
  fresh?: number
  /** Not yet known whether this photo is its owner's to write for: nothing is read until it
   *  is, so that a photo without a text is not taken for one with nothing to open. */
  hold?: boolean
}) {
  const [read, setRead] = useState<Read | null>(null)
  const [tries, setTries] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const gone = useEffectEvent(onGone)
  // The photo last known to be having its text written: remembered across a failed poll
  // and Try again, so that a 404 afterwards is still read as a run that failed.
  const writingOf = useRef(writing ? of : null)
  const mine = owner !== undefined

  // On opening only: a step to another photo leaves the focus on the arrow that made it.
  useEffect(() => {
    heading.current?.focus()
  }, [])

  useEffect(() => {
    if (hold) return
    let live = true
    let timer = 0
    // Time spent asking, not time on the clock: minutes in a hidden tab are not waited.
    let waited = 0
    const ask = async () => {
      // Out of sight, nothing is asked for: it looks again, at the same pace, once back.
      if (document.hidden) {
        timer = window.setTimeout(() => void ask(), OVERVIEW_POLL_MS)
        return
      }
      try {
        const got = await api.galleryOverview(of)
        if (!live) return
        setRead({ of, got, problem: null })
        if (got.state === 'writing') {
          writingOf.current = of
          waited += OVERVIEW_POLL_MS
          if (waited >= OVERVIEW_WAIT_MS) {
            // Still "being written" after all this time: the panel stops asking and says
            // so, with Try again (#392).
            setRead({ of, got: null, problem: 'loaded' })
            return
          }
          timer = window.setTimeout(() => void ask(), OVERVIEW_POLL_MS)
        } else if (writingOf.current === of) {
          writingOf.current = null
        }
      } catch (e) {
        if (!live) return
        if (e instanceof ApiError && e.status === 404) {
          // No overview for this reader. After "being written" that is a run that failed and
          // left no text; otherwise there is simply nothing here (any more) to open.
          // The owner is told what became of it by the strip, and can ask for one.
          if (mine) setRead({ of, got: null, problem: null })
          else if (writingOf.current === of) setRead({ of, got: null, problem: 'written' })
          else gone(of)
        } else {
          // A text that is being read (the owner's re-read after a change of state) stays:
          // one lost request must not take it, and its strip, off the screen.
          setRead((had) => (had?.of === of && had.got?.state === 'ready' ? had : { of, got: null, problem: 'loaded' }))
        }
      }
    }
    void ask()
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [of, tries, fresh, mine, hold])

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
      {/* Outside the scrolling body: it stays in view under a long text. Not before the read
          lands, nor when it failed: whether there is a text decides what the strip says. */}
      {owner && shown !== null && shown.problem !== 'loaded' && (
        <OverviewOwner
          key={of}
          state={owner.state}
          hasText={text !== null}
          averageUsd={owner.averageUsd}
          pending={owner.pending}
          problem={owner.problem}
          onAsk={owner.onAsk}
        />
      )}
    </aside>
  )
}
