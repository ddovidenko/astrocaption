import { useEffect, useId, useRef, useState } from 'react'
import { api, ApiError, pageError, type BulkDeleteOut } from '../api'
import { deleteQuestion } from './bulkDelete'
import { plural } from './bulkTags'
import { useModalKeys } from './modalKeys'

/** Delete the photos ticked by hand (#513). The server counts first (how many of them still
 *  exist, how many are published), the question is put with those numbers, and the delete is
 *  held to them: one whose own numbers differ is refused and nothing goes. There is no undo.
 *
 *  Only ever a list of ids: "all that match" cannot be deleted, and a ticked photo that is
 *  not on the page is left out (`leftOut` says how many) rather than deleted unseen.
 *
 *  A dialog over a dimmed window, as the other two are: Cancel has the focus on opening, Tab
 *  stays inside, Escape and a press outside cancel (not while it is deleting). */
export default function BulkDeleteDialog({
  ids,
  leftOut,
  onClose,
  onDone,
  onFailed,
  onGone,
}: {
  ids: readonly string[]
  /** How many selected photos are not among these, because they are not on the page. */
  leftOut: number
  onClose: () => void
  onDone: (result: BulkDeleteOut) => void
  /** A delete was refused or went unanswered: the page re-reads its list. */
  onFailed?: () => void
  /** A count found that none of these photos exists any more (deleted elsewhere, or by a
   *  delete whose answer was lost): the page lets go of them. */
  onGone?: (ids: string[]) => void
}) {
  const headingId = useId()
  const statusId = useId()
  const boxRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const [found, setFound] = useState<BulkDeleteOut | null>(null)
  const [countError, setCountError] = useState<string | null>(null)
  const [round, setRound] = useState(0)
  const [answered, setAnswered] = useState<string | null>(null)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useModalKeys(boxRef, closeRef, onClose, applying)
  // The latest `onGone`, for the count's answer: the count is not asked again because the
  // page handed over a new function.
  const gone = useRef(onGone)
  useEffect(() => {
    gone.current = onGone
  }, [onGone])

  // The question as one string: which photos, which round. The numbers on the page are for
  // the question they answered; under another one they are being counted.
  const asked = JSON.stringify([ids, round])
  // Every selected photo is off the page: nothing to ask the server about, or to delete.
  const none = ids.length === 0
  const seq = useRef(0)
  useEffect(() => {
    const mine = ++seq.current
    const [which] = JSON.parse(asked) as [string[], number]
    if (which.length === 0) return
    api
      .deleteFor(which, { dry_run: true })
      .then((answer) => {
        if (mine !== seq.current) return
        setFound(answer)
        setCountError(null)
        setAnswered(asked)
        if (answer.matched === 0) {
          // "May or may not have been deleted" has its answer; nothing else was in doubt.
          setError(null)
          gone.current?.(which)
        }
      })
      .catch((err: unknown) => {
        if (mine !== seq.current) return
        setFound(null)
        // Null: the session is gone and the shell is on its way to the sign-in page.
        const said = pageError(err)
        setCountError(said === null ? null : `The photos could not be counted. ${said}`)
        setAnswered(asked)
      })
  }, [asked])

  const counting = !none && answered !== asked
  const question = none
    ? {
        can: false,
        lines: ['None of the selected photos are shown here, so there is nothing to delete. Show more of the list to find them, or clear the selection.'],
      }
    : found === null
      ? null
      : deleteQuestion(found, leftOut)
  const ready = !counting && !applying && question !== null && question.can

  const apply = async () => {
    if (!ready || found === null) return
    setApplying(true)
    setError(null)
    try {
      onDone(await api.deleteFor([...ids], { dry_run: false, expect: { matched: found.matched, published: found.published, seen: found.seen } }))
    } catch (err) {
      const said = pageError(err)
      // No answer, or a server error, does not say whether the photos went.
      const unknown = !(err instanceof ApiError) || err.status >= 500 || err.status < 400
      setError(said === null ? null : unknown ? `${said} The photos may or may not have been deleted; they are being counted again.` : said)
      setApplying(false)
      setRound((n) => n + 1)
      onFailed?.()
    }
  }

  const cancel = () => {
    if (!applying) onClose()
  }
  // A notice, with only Close, once the count says there is nothing to delete.
  const notice = !counting && question !== null && !question.can

  return (
    <div
      className="leave-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) cancel()
      }}
    >
      <div ref={boxRef} className="panel bulk-tags-dialog" role="dialog" aria-modal="true" aria-labelledby={headingId}>
        <h2 id={headingId}>Delete photos</h2>
        <div id={statusId} className="bulk-count" role="status">
          {counting ? 'Counting…' : question?.lines.map((line) => <p key={line}>{line}</p>)}
        </div>
        {countError && !counting && (
          <p className="error bulk-count-error" role="alert">
            <span>{countError}</span>
            <button type="button" className="secondary" onClick={() => setRound((n) => n + 1)}>
              Count again
            </button>
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          {!counting && found !== null && question?.can && (
            <button type="button" className="danger" aria-disabled={!ready} aria-describedby={statusId} onClick={() => void apply()}>
              {applying ? 'Deleting…' : `Delete ${plural(found.matched, 'photo', 'photos')}`}
            </button>
          )}
          <button ref={closeRef} type="button" className="secondary" aria-disabled={applying} onClick={cancel}>
            {notice ? 'Close' : 'Cancel'}
          </button>
        </div>
      </div>
    </div>
  )
}
