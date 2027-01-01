import { useEffect, useId, useRef, useState } from 'react'
import { api, ApiError, pageError, type BulkPublishOut, type BulkTargetArg } from '../api'
import { publishQuestion } from './bulkPublish'
import { plural } from './bulkTags'
import { useModalKeys } from './modalKeys'

/** Publish or unpublish the selected photos (#513): the server counts first, the question is
 *  put with those numbers (how many change, how many are left and why), and the write is
 *  held to them: one whose own numbers differ is refused and nothing changes.
 *
 *  A dialog over a dimmed window, as the one for the telescope and site is: Cancel has the
 *  focus on opening, Tab stays inside, Escape and a press outside cancel (not while it is
 *  writing), and on closing the focus goes back to what had it. */
export default function BulkPublishDialog({
  target,
  publish,
  onClose,
  onDone,
  onFailed,
  onCounted,
}: {
  /** The selection: ids, or the list's filters for all that match. */
  target: BulkTargetArg
  /** Publish, or unpublish. */
  publish: boolean
  onClose: () => void
  onDone: (result: BulkPublishOut) => void
  /** A write was refused or went unanswered: the page re-reads its list. */
  onFailed?: () => void
  /** A count came back: how many photos it is about, for the page's own wording (#524). */
  onCounted?: (matched: number) => void
}) {
  const headingId = useId()
  const statusId = useId()
  const boxRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const [found, setFound] = useState<BulkPublishOut | null>(null)
  const [countError, setCountError] = useState<string | null>(null)
  // The round the numbers on the page answer; while it is not the current one, they are
  // being counted. A new round is a failed count asked again, or a failed write.
  const [round, setRound] = useState(0)
  const [answered, setAnswered] = useState<string | null>(null)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useModalKeys(boxRef, closeRef, onClose, applying)
  // The latest `onCounted`: the count is not asked again because the page handed over a
  // new function.
  const told = useRef(onCounted)
  useEffect(() => {
    told.current = onCounted
  }, [onCounted])

  // The question as one string: which photos, which way, which round. The numbers on the
  // page are for the question they answered; under another one they are being counted.
  const asked = JSON.stringify([target, publish, round])
  const seq = useRef(0)
  useEffect(() => {
    const mine = ++seq.current
    const [whom, way] = JSON.parse(asked) as [BulkTargetArg, boolean, number]
    api
      .setPublishedFor(whom, { published: way, dry_run: true })
      .then((answer) => {
        if (mine !== seq.current) return
        setFound(answer)
        setCountError(null)
        setAnswered(asked)
        told.current?.(answer.matched)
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

  const counting = answered !== asked
  const question = found === null ? null : publishQuestion(found, publish)
  const ready = !counting && !applying && question !== null && question.can

  const apply = async () => {
    if (!ready || found === null) return
    setApplying(true)
    setError(null)
    const { matched, changed, skipped, seen } = found
    try {
      onDone(await api.setPublishedFor(target, { published: publish, dry_run: false, expect: { matched, changed, ...skipped, seen } }))
    } catch (err) {
      const said = pageError(err)
      // No answer, or a server error, does not say whether the write went through.
      const unknown = !(err instanceof ApiError) || err.status >= 500 || err.status < 400
      setError(said === null ? null : unknown ? `${said} The photos may or may not have been changed; they are being counted again.` : said)
      setApplying(false)
      setRound((n) => n + 1)
      onFailed?.()
    }
  }

  const cancel = () => {
    if (!applying) onClose()
  }
  const verb = publish ? 'Publish' : 'Unpublish'
  // The button is there only when there is something to do; otherwise the dialog is a notice.
  const asks = counting || (question !== null && question.can)

  return (
    <div
      className="leave-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) cancel()
      }}
    >
      <div ref={boxRef} className="panel bulk-tags-dialog" role="dialog" aria-modal="true" aria-labelledby={headingId}>
        <h2 id={headingId}>{verb} photos</h2>
        <p id={statusId} className="bulk-count" role="status">
          {counting ? 'Counting…' : (question?.text ?? '')}
        </p>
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
            <button type="button" aria-disabled={!ready} aria-describedby={statusId} onClick={() => void apply()}>
              {applying ? (publish ? 'Publishing…' : 'Unpublishing…') : `${verb} ${plural(found.changed, 'photo', 'photos')}`}
            </button>
          )}
          <button ref={closeRef} type="button" className="secondary" aria-disabled={applying} onClick={cancel}>
            {asks || countError ? 'Cancel' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  )
}
