import { useEffect, useRef, type RefObject } from 'react'

/** The keyboard's side of a dialog over a dimmed window: Escape cancels (not while `busy`),
 *  and Tab stays inside `box`: off either end it goes round, and from outside it comes back
 *  in. The focus is put on `first` on opening and given back to what had it on closing. */
export function useModalKeys(
  box: RefObject<HTMLElement | null>,
  first: RefObject<HTMLElement | null>,
  onClose: () => void,
  busy: boolean,
): void {
  useEffect(() => {
    const from = document.activeElement
    first.current?.focus({ preventScroll: true })
    return () => {
      if (from instanceof HTMLElement && from.isConnected) from.focus()
    }
  }, [first])

  // The latest answers for the one document-level listener.
  const live = useRef({ onClose, busy })
  useEffect(() => {
    live.current = { onClose, busy }
  }, [onClose, busy])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!live.current.busy) live.current.onClose()
      } else if (e.key === 'Tab') {
        const el = box.current
        if (!el) return
        const stops = Array.from(el.querySelectorAll<HTMLElement>('select:not([disabled]), input:not([disabled]), button'))
        if (stops.length === 0) return
        const at = stops.indexOf(document.activeElement as HTMLElement)
        const edge = e.shiftKey ? 0 : stops.length - 1
        if (at === -1 || at === edge) {
          e.preventDefault()
          stops[e.shiftKey ? stops.length - 1 : 0]?.focus()
        }
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [box])
}
