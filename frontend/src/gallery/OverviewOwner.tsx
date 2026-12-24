import { useEffect, useRef, useState } from 'react'
import { ApiError, describeError, type ImageOverview } from '../api'
import ConfirmInline from '../ConfirmInline'
import { ownerNote, regenerateQuestion } from './overviewOwner'

/** The owner's strip under a photo's AI overview in the gallery viewer (#385, SPEC § 5.5):
 *  what became of the newest attempt, and the one thing to do about it. Write the overview
 *  and Retry act at once; Regenerate replaces a text that is there, so it asks first. Nothing
 *  here starts an overview without a press. */
export default function OverviewOwner({
  state,
  hasText,
  averageUsd,
  onAsk,
}: {
  state: ImageOverview
  /** A text is shown above the strip. */
  hasText: boolean
  /** What an overview has cost this month on average, for the question; null when unknown. */
  averageUsd: number | null
  /** Asks the server; rejects with the error to show. */
  onAsk(): Promise<void>
}) {
  const [pending, setPending] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  // The guard two quick presses share: `pending` is only true from the next render.
  const asking = useRef(false)

  // The photo's state moved on (the request was taken, a run ended): an open question and a
  // refusal were about the state before.
  const stamp = `${state.state}|${state.failure ?? ''}|${state.waiting ?? ''}`
  const [seen, setSeen] = useState(stamp)
  if (seen !== stamp) {
    setSeen(stamp)
    setConfirming(false)
    setProblem(null)
  }

  // Escape answers the open question and nothing else: the viewer's own Escape (close the
  // panel, back to the gallery) must not also run. Caught on the way down, before any
  // listener on the document hears it.
  useEffect(() => {
    if (!confirming) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setConfirming(false)
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [confirming])

  const ask = async () => {
    if (asking.current) return
    asking.current = true
    setPending(true)
    setProblem(null)
    try {
      await onAsk()
      setConfirming(false)
    } catch (e) {
      setConfirming(false)
      // A refusal is the server's own sentence (the budget is spent, export it again).
      setProblem(e instanceof ApiError && e.status === 409 ? e.message : `Could not ask for the overview: ${describeError(e)}`)
    } finally {
      asking.current = false
      setPending(false)
    }
  }

  const note = ownerNote(state, hasText)
  if (note.text === '' && note.action === null && problem === null) return null

  return (
    <footer className="overview-owner">
      {note.text !== '' && <span className={note.failed ? 'error' : 'meta'}>{note.text}</span>}
      {confirming ? (
        <ConfirmInline
          question={regenerateQuestion(averageUsd)}
          confirmLabel="Regenerate"
          onConfirm={() => void ask()}
          onCancel={() => setConfirming(false)}
          disabled={pending}
        />
      ) : (
        note.action !== null && (
          <button
            type="button"
            className="secondary"
            disabled={pending}
            onClick={() => {
              if (note.action === 'Regenerate') {
                setProblem(null)
                setConfirming(true)
              } else {
                void ask()
              }
            }}
          >
            {note.action}
          </button>
        )
      )}
      {problem !== null && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
    </footer>
  )
}
