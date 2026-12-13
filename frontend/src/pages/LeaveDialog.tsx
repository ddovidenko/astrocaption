import { useEffect, useId, useRef } from 'react'

/** The question a navigation meets when it would drop unsaved changes (#348): in the page, not a
 *  browser dialog, over a dimmed window.
 *
 *  Stay comes first and takes the focus, so an Enter by habit neither leaves nor saves; Escape
 *  and a click outside are Stay too. Tab stays inside the three answers. While a save runs the
 *  answers are disabled and the question cannot be dismissed from under it: the focus waits on
 *  the question itself, and Tab goes nowhere.
 *
 *  When the question closes, the focus goes back to where it was when the question opened (the
 *  header link that was followed, or the field being edited), unless something else has taken
 *  it meanwhile, as the browser does for a field it will not accept (#351).
 */
export default function LeaveDialog({
  detail,
  busy,
  onSave,
  onLeave,
  onStay,
}: {
  /** What is unsaved, as the bar says it. */
  detail: string
  busy: boolean
  onSave: () => void
  onLeave: () => void
  onStay: () => void
}) {
  const headingId = useId()
  const detailId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const stayRef = useRef<HTMLButtonElement>(null)

  // Declared before the effect that moves the focus in, so it sees where the focus was.
  useEffect(() => {
    const from = document.activeElement
    const dialog = dialogRef.current
    return () => {
      const at = document.activeElement
      const lost = !at || at === document.body || !!dialog?.contains(at)
      if (lost && from instanceof HTMLElement && from.isConnected) from.focus()
    }
  }, [])

  // On opening, and again when a save that was refused hands the answers back, Stay has the
  // focus. During the save no answer can hold it, so the question does.
  useEffect(() => {
    const dialog = dialogRef.current
    if (busy) dialog?.focus()
    else if (document.activeElement === dialog || !dialog?.contains(document.activeElement)) stayRef.current?.focus()
  }, [busy])

  // The latest answers and busy flag for the one document-level listener (callers pass fresh
  // arrows each render).
  const live = useRef({ busy, onStay })
  useEffect(() => {
    live.current = { busy, onStay }
  }, [busy, onStay])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!live.current.busy) live.current.onStay()
        return
      }
      if (e.key !== 'Tab') return
      const buttons = [...(dialogRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
      const first = buttons[0]
      const last = buttons.at(-1)
      if (!first || !last) {
        e.preventDefault() // a save is running: nothing to move to, and the page behind is not on offer
        return
      }
      const at = document.activeElement
      const inside = at instanceof HTMLButtonElement && buttons.includes(at)
      if (e.shiftKey ? at === first || !inside : at === last || !inside) {
        e.preventDefault()
        ;(e.shiftKey ? last : first).focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div
      className="leave-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onStay()
      }}
    >
      <div
        ref={dialogRef}
        className="panel leave-dialog"
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-labelledby={headingId}
        aria-describedby={detailId}
      >
        <h2 id={headingId}>You have unsaved changes</h2>
        <p id={detailId}>{detail}</p>
        <div className="actions">
          <button ref={stayRef} type="button" className="secondary" disabled={busy} onClick={onStay}>
            Stay
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={onLeave}>
            Leave without saving
          </button>
          <button type="button" disabled={busy} onClick={onSave}>
            {busy ? 'Saving…' : 'Save and leave'}
          </button>
        </div>
      </div>
    </div>
  )
}
