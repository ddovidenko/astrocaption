import { useEffect, useState } from 'react'

/** How long the gallery viewer's controls stay once the visitor stops doing anything. */
export const IDLE_MS = 2600

const ACTIVITY = ['pointermove', 'pointerdown', 'wheel', 'keydown'] as const

/** True once IDLE_MS have passed without a pointer move, a press, a wheel turn or a key
 *  anywhere on the page; false again at the next one. The listeners sit on the document in the
 *  bubble phase, so a React capture handler still sees the state from before the event that
 *  woke it. A pointer move arrives at frame rate, so activity only notes the time; the one
 *  timer checks, when it fires, how long it has really been quiet. */
export function useIdle(): boolean {
  const [idle, setIdle] = useState(false)

  useEffect(() => {
    let last = Date.now()
    let quiet = false
    let timer = 0
    const check = () => {
      const left = IDLE_MS - (Date.now() - last)
      if (left > 0) {
        timer = window.setTimeout(check, left)
        return
      }
      quiet = true
      setIdle(true)
    }
    const wake = () => {
      last = Date.now()
      if (!quiet) return
      quiet = false
      setIdle(false)
      timer = window.setTimeout(check, IDLE_MS)
    }
    timer = window.setTimeout(check, IDLE_MS)
    ACTIVITY.forEach((name) => document.addEventListener(name, wake, { passive: true }))
    return () => {
      window.clearTimeout(timer)
      ACTIVITY.forEach((name) => document.removeEventListener(name, wake))
    }
  }, [])

  return idle
}
