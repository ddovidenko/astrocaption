import { useEffect, useRef, type RefObject } from 'react'
import { lands, SETTLE_MS, SHEET_SLOP } from '../gallery/swipe'

/** Where a dialog is a sheet at the foot of the window, as styles.css has it. */
export const DIALOG_SHEET = '(max-width: 640px) and (orientation: portrait)'
/** The speed is read over the swipe's last stretch: a finger that stops before lifting has none. */
const SPEED_WINDOW_MS = 100

/** A swipe down closes a dialog that is a sheet (#509), as it does the photo's overview: the
 *  sheet follows one finger that came down while it was scrolled to its top, and on lifting
 *  either leaves (far enough, or fast enough: `lands`) or settles back. Anything else is the
 *  browser's: a sideways move, a move up (the sheet's own scrolling), a second finger (which
 *  also calls off a swipe under way), and
 *  every touch where the dialog is not a sheet. The page behind is not pulled along. */
export function useSheetSwipe(sheet: RefObject<HTMLElement | null>, onClose: () => void) {
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  }, [onClose])

  useEffect(() => {
    const el = sheet.current
    if (!el) return
    let from: { x: number; y: number } | null = null
    let dragging = false
    let trail: { at: number; y: number }[] = []
    let leaving: number | undefined

    const settle = (to: string) => {
      const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      el.style.transition = still ? '' : `transform ${SETTLE_MS}ms ease-out`
      el.style.transform = to
      return still ? 0 : SETTLE_MS
    }
    const drop = () => {
      from = null
      dragging = false
      trail = []
    }
    /** The swipe is off: the sheet goes back to where it was. A second finger does this. */
    const cancel = () => {
      if (dragging) settle('')
      drop()
    }
    const onStart = (e: TouchEvent) => {
      cancel()
      if (leaving !== undefined || e.touches.length !== 1 || el.scrollTop > 0) return
      const finger = e.touches[0]
      if (!finger || !window.matchMedia?.(DIALOG_SHEET).matches) return
      from = { x: finger.clientX, y: finger.clientY }
    }
    const onMove = (e: TouchEvent) => {
      if (!from) return
      const finger = e.touches[0]
      if (!finger || e.touches.length !== 1) return cancel()
      const dx = finger.clientX - from.x
      const dy = finger.clientY - from.y
      if (!dragging) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < SHEET_SLOP) {
          // Not read yet, but a move down at the top has nothing of the sheet's to scroll:
          // kept from the page behind (its pull to refresh) from the first pixel.
          if (dy > 0 && e.cancelable) e.preventDefault()
          return
        }
        if (dy <= 0 || Math.abs(dx) > Math.abs(dy)) return drop()
        dragging = true
        el.style.transition = 'none'
      }
      if (e.cancelable) e.preventDefault()
      trail.push({ at: e.timeStamp, y: dy })
      while (trail.length > 1 && e.timeStamp - trail[0]!.at > SPEED_WINDOW_MS) trail.shift()
      el.style.transform = `translateY(${Math.max(0, dy)}px)`
    }
    const onEnd = (e?: TouchEvent) => {
      const last = trail[trail.length - 1]
      const first = trail[0]
      if (!dragging || !last || !first) return drop()
      // A finger that rested before lifting has no speed, however fast it came.
      const rested = e !== undefined && e.timeStamp - last.at > SPEED_WINDOW_MS
      const speed = rested || last.at === first.at ? 0 : (last.y - first.y) / (last.at - first.at)
      const gone = e?.type !== 'touchcancel' && lands(last.y, el.getBoundingClientRect().height, speed)
      drop()
      if (!gone) {
        settle('')
        return
      }
      leaving = window.setTimeout(() => close.current(), settle('translateY(100%)'))
    }

    el.addEventListener('touchstart', onStart, { passive: true })
    // Not passive: a drag of ours must keep the page behind from being pulled.
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd)
    el.addEventListener('touchcancel', onEnd)
    return () => {
      window.clearTimeout(leaving)
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', onEnd)
    }
  }, [sheet])
}
