import { useEffect, useState } from 'react'

/** How long the gallery viewer's controls stay once the visitor stops doing anything. */
export const IDLE_MS = 2600

const ACTIVITY = ['pointermove', 'pointerdown', 'wheel', 'keydown'] as const

/** True once `ms` have passed without a pointer move, a press, a wheel turn or a key anywhere
 *  on the page; false again at the next one. The listeners sit on the document in the bubble
 *  phase, so a React capture handler still sees the state from before the event that woke it. */
export function useIdle(ms: number = IDLE_MS): boolean {
  const [idle, setIdle] = useState(false)

  useEffect(() => {
    let timer = window.setTimeout(() => setIdle(true), ms)
    const wake = () => {
      setIdle(false)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setIdle(true), ms)
    }
    ACTIVITY.forEach((name) => document.addEventListener(name, wake, { passive: true }))
    return () => {
      window.clearTimeout(timer)
      ACTIVITY.forEach((name) => document.removeEventListener(name, wake))
    }
  }, [ms])

  return idle
}
