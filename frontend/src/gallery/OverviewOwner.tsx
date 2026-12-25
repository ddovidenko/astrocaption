import { useEffect, useRef, useState } from 'react'
import type { ImageOverview } from '../api'
import ConfirmInline from '../ConfirmInline'
import { ownerNote, regenerateQuestion } from './overviewOwner'

/** The owner's strip under a photo's AI overview in the gallery viewer (#385, SPEC § 5.5):
 *  what became of the newest attempt, and the one thing to do about it. Write the overview
 *  and Retry act at once; Regenerate replaces a text that is there, so it asks first. Nothing
 *  here starts an overview without a press.
 *
 *  The request itself is the page's: it outlives this strip (the panel can be closed while
 *  one is on its way), so the page says whether one is pending and what went wrong. */
export default function OverviewOwner({
  state,
  hasText,
  averageUsd,
  pending,
  problem,
  onAsk,
}: {
  state: ImageOverview
  /** A text is shown above the strip. */
  hasText: boolean
  /** What an overview has cost this month on average, for the question; null when unknown. */
  averageUsd: number | null
  /** A request is on its way: nothing can be pressed. */
  pending: boolean
  /** What went wrong with the last request for this photo, as a sentence. */
  problem: string | null
  onAsk(): void
}) {
  const [confirming, setConfirming] = useState(false)
  const root = useRef<HTMLElement>(null)
  const action = useRef<HTMLButtonElement>(null)
  // The question was put away without an answer: the focus goes back to what asked it.
  const [backToAction, setBackToAction] = useState(0)
  useEffect(() => {
    if (backToAction > 0) action.current?.focus()
  }, [backToAction])

  const cancel = () => {
    setConfirming(false)
    setBackToAction((n) => n + 1)
  }
  /** The pressed button is about to be disabled, then gone: the focus rests on the strip,
   *  where the viewer's keys go on working and Tab goes on from here. */
  const ask = () => {
    root.current?.focus()
    setConfirming(false)
    onAsk()
  }

  // The photo's state moved on (the request was taken, a run ended): an open question was
  // about the state before.
  const stamp = `${state.state}|${state.failure ?? ''}|${state.waiting ?? ''}`
  const [seen, setSeen] = useState(stamp)
  if (seen !== stamp) {
    setSeen(stamp)
    setConfirming(false)
  }

  // Escape answers the open question and nothing else: the viewer's own Escape (close the
  // panel, back to the gallery) must not also run. Caught on the way down, before any
  // listener on the document hears it.
  useEffect(() => {
    if (!confirming) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      cancel()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [confirming])

  const note = ownerNote(state, hasText)
  if (note.text === '' && note.action === null && problem === null) return null

  return (
    <footer className="overview-owner" ref={root} tabIndex={-1}>
      {/* A status: what becomes of a press is said here, and must be announced. */}
      {note.text !== '' && (
        <span className={note.failed ? 'error' : 'meta'} role="status">
          {note.text}
        </span>
      )}
      {confirming ? (
        <ConfirmInline
          question={regenerateQuestion(averageUsd)}
          confirmLabel="Regenerate"
          onConfirm={ask}
          onCancel={cancel}
          disabled={pending}
        />
      ) : (
        note.action !== null && (
          <button
            type="button"
            className="secondary"
            ref={action}
            disabled={pending}
            onClick={() => (note.action === 'Regenerate' ? setConfirming(true) : ask())}
          >
            {note.action}
          </button>
        )
      )}
      {/* Not beside an open question: it was about the press before. */}
      {problem !== null && !confirming && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
    </footer>
  )
}
