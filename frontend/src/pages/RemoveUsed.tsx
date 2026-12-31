import { useEffect, useRef, useState } from 'react'
import ConfirmInline from '../ConfirmInline'

/** "Remove telescope" / "Remove site" in Config (#510). One that photos carry asks first and
 *  says how many: the save that follows takes it off those photos for good. One no photo
 *  carries goes at once, as before. Never `disabled`: while a save runs it stays focusable
 *  and does nothing (#389), and a question that is open stays open. */
export default function RemoveUsed({
  noun,
  count,
  busy,
  onRemove,
}: {
  noun: 'telescope' | 'site'
  /** How many photos carry it as saved; 0 for one not saved yet. */
  count: number
  busy: boolean
  onRemove: () => void
}) {
  const [asking, setAsking] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const group = useRef<HTMLSpanElement>(null)
  // Cancel had the focus and is gone with the question: hand it back to the button.
  const backToButton = useRef(false)
  useEffect(() => {
    if (!asking && backToButton.current) {
      backToButton.current = false
      button.current?.focus()
    }
  }, [asking])
  if (asking) {
    const question =
      count === 1
        ? `1 photo uses this ${noun}. Removing it leaves that photo with none.`
        : `${count} photos use this ${noun}. Removing it leaves them with none.`
    return (
      <span ref={group} className="remove-used">
        <ConfirmInline
          question={question}
          confirmLabel="Remove"
          onConfirm={() => {
            if (busy) return
            setAsking(false)
            onRemove()
          }}
          onCancel={() => {
            // Escape cancels from anywhere on the page: the focus is taken back only from
            // this question, or from nowhere (Safari does not focus a button it is clicked on).
            const at = document.activeElement
            backToButton.current = at === null || at === document.body || (group.current?.contains(at) ?? false)
            setAsking(false)
          }}
        />
      </span>
    )
  }
  return (
    <button
      ref={button}
      type="button"
      className="secondary site-remove"
      aria-disabled={busy}
      onClick={() => {
        if (busy) return
        if (count > 0) setAsking(true)
        else onRemove()
      }}
    >
      Remove {noun}
    </button>
  )
}
