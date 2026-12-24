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
export default function OverviewPanel({ of, onClose, onGone }: { of: string; onClose(): void; onGone(): void }) {
  const [read, setRead] = useState<Read | null>(null)
  const [tries, setTries] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const gone = useEffectEvent(onGone)

  useEffect(() => {
    heading.current?.focus()
  }, [of])

  useEffect(() => {
    let live = true
    let timer = 0
    let wasWriting = false
    const ask = async () => {
      try {
        const got = await api.galleryOverview(of)
        if (!live) return
        setRead({ of, got, problem: null })
        wasWriting = got.state === 'writing'
        if (wasWriting) timer = window.setTimeout(() => void ask(), OVERVIEW_POLL_MS)
      } catch (e) {
        if (!live) return
        if (e instanceof ApiError && e.status === 404) {
          // No overview for this reader. After "being written" that is a run that failed and
          // left no text; otherwise there is simply nothing here (any more) to open.
          if (wasWriting) setRead({ of, got: null, problem: 'written' })
          else gone()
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
      <div className="overview-body" aria-busy={shown === null}>
        {text && <OverviewText blocks={text.blocks ?? []} sources={text.sources ?? []} writtenAt={text.written_at ?? null} />}
        {/* In the page from the start, so that what arrives in it is announced. */}
        <p className="overview-status" role="status">
          {status}
        </p>
        {shown?.problem === 'loaded' && (
          <button type="button" className="secondary" onClick={() => setTries((n) => n + 1)}>
            Try again
          </button>
        )}
      </div>
    </aside>
  )
}
