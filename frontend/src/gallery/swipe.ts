import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'

/** A finger has moved this far before a swipe on the photo is read as one (a tap wobbles). */
export const SLOP = 10
/** A swipe lands when the finger has gone this share of the way across (or down the sheet)... */
export const SHARE = 0.25
/** ...or left the screen this fast (px per ms), having gone at least FLICK_MIN px. */
export const FLICK = 0.4
export const FLICK_MIN = 24
/** A swipe up on the photo opens the overview once the finger has gone this far. */
export const OPEN_MIN = 48
/** How much of the finger's travel the photo follows where there is no picture to step to. */
export const RESIST = 0.3
/** How long the photo or the sheet takes to finish what the finger began. */
export const SETTLE_MS = 200
/** On the sheet a finger must have gone this far before its swipe is read: less is a fingertip
 *  rolling as it lands, and the text is still the browser's to scroll. */
export const SHEET_SLOP = 4
/** How long a photo swiped away stays away while the next one is on its way. After that it
 *  comes back and waits in view, as it does after a press on an arrow. */
export const PATIENCE_MS = 600
/** The speed is read over the gesture's last stretch: a finger that stops before lifting has none. */
const SPEED_WINDOW_MS = 100
/** Where the overview is a sheet under the photo, as styles.css has it. */
export const SHEET = '(max-width: 899px) and (min-height: 501px), (max-width: 640px)'

export type Side = 'previous' | 'next'
/** Where the finger came down: on a photo that is whole in its stage, on the sheet's header,
 *  or on its text while that is scrolled to the top. */
export type Zone = 'stage' | 'grip' | 'text'
export type Gesture = 'step' | 'open' | 'close'

/** What a finger that came down in `zone` and has moved by (dx, dy) is doing, or null when it
 *  is nothing of ours: the text scrolling, a sideways wobble on the header. Sideways on the
 *  photo is a step; up on it opens the overview, and down on the sheet closes it, where the
 *  overview is a sheet. */
export function gestureFor(zone: Zone, dx: number, dy: number, sheet: boolean, canOpen: boolean): Gesture | null {
  const sideways = Math.abs(dx) > Math.abs(dy)
  if (zone === 'stage') {
    if (sideways) return 'step'
    return sheet && canOpen && dy < 0 ? 'open' : null
  }
  return sheet && !sideways && dy > 0 ? 'close' : null
}

/** Whether a swipe lands. `travel` is how far the finger has gone the gesture's way, `extent`
 *  the length it is measured against, `speed` its speed that way as it lifted. */
export function lands(travel: number, extent: number, speed: number): boolean {
  if (travel <= 0) return false
  return travel > extent * SHARE || (speed > FLICK && travel >= FLICK_MIN)
}

export interface SwipeOptions {
  /** The photo is whole in its stage: a finger on it has nothing to pan. */
  whole: boolean
  /** The picture on the stage, and the one the address asks for. */
  shown: string | null
  route: string
  hasStep(side: Side): boolean
  onStep(side: Side): void
  /** There is an overview to open, and it is closed. */
  canOpen: boolean
  onOpen(): void
  onClose(): void
}

interface Held {
  zone: Zone
  x: number
  y: number
  gesture: Gesture | null
  /** The finger's last positions, for its speed as it lifts. */
  trail: { t: number; x: number; y: number }[]
}

const still = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
const asSheet = () => window.matchMedia?.(SHEET).matches ?? false

/** Finger swipes in the gallery viewer (#405, SPEC § 5.5). On a photo that is whole in its
 *  stage, sideways steps to the next or the previous picture, the photo following the finger;
 *  where the overview is a sheet, up on the photo opens it, and down on its header (or on its
 *  text, scrolled to the top) closes it. One finger only: a second one is a pinch, which is the
 *  picture's. A zoomed-in photo is never swiped: the finger pans it.
 *
 *  Returns the ref for the viewer's root. Touch events, not pointer events: over the text the
 *  browser takes the pointer for its own scrolling, and only a touchmove can be refused. */
export function useSwipes(opts: SwipeOptions): (el: HTMLElement | null) => void {
  const [root, setRoot] = useState<HTMLElement | null>(null)
  const held = useRef<Held | null>(null)
  // A step made by a swipe that has not landed yet: the photo has slid away, and the next one
  // slides in from the other side when it arrives. `left`: the address has moved on since.
  const slide = useRef<{ from: string; side: Side; left: boolean } | null>(null)
  const patience = useRef(0)
  // Takes the listeners off the element the finger came down on.
  const unbind = useRef<(() => void) | null>(null)
  // What each of the two is on its way to finishing: the photo's settling must not take the
  // sheet's closing with it, nor the other way round.
  const timers = useRef(new Map<HTMLElement, number>())
  const halt = (el: HTMLElement) => {
    window.clearTimeout(timers.current.get(el))
    timers.current.delete(el)
  }

  const stage = () => root?.querySelector<HTMLElement>('.viewer-stage') ?? null
  const panel = () => root?.querySelector<HTMLElement>('.overview-panel') ?? null

  /** `el` to `transform`, over SETTLE_MS unless the visitor asked for no motion; then `after`. */
  const settle = (el: HTMLElement, transform: string, after?: () => void) => {
    halt(el)
    const done = () => {
      timers.current.delete(el)
      if (transform === '') el.style.transition = ''
      after?.()
    }
    if (still()) {
      el.style.transition = ''
      el.style.transform = transform
      return done()
    }
    el.style.transition = `transform ${SETTLE_MS}ms ease-out`
    el.style.transform = transform
    timers.current.set(el, window.setTimeout(done, SETTLE_MS))
  }

  /** The gesture is over without landing (a second finger, the browser took it): back to rest. */
  const drop = useEffectEvent(() => {
    const h = held.current
    held.current = null
    if (h?.gesture === 'step') {
      const el = stage()
      if (el) settle(el, '')
    } else if (h?.gesture === 'close') {
      const el = panel()
      if (el) settle(el, '')
    }
  })

  const start = useEffectEvent((e: TouchEvent) => {
    if (e.touches.length !== 1) return drop()
    const target = e.target instanceof Element ? e.target : null
    const touch = e.touches[0]
    if (!target || !touch || slide.current) return
    let zone: Zone | null = null
    if (target.closest('.viewer-stage')) zone = opts.whole ? 'stage' : null
    else if (target.closest('.overview-panel > header')) zone = 'grip'
    else {
      const text = target.closest('.overview-body')
      if (text && text.scrollTop <= 0) zone = 'text'
    }
    held.current = zone && { zone, x: touch.clientX, y: touch.clientY, gesture: null, trail: [{ t: e.timeStamp, x: touch.clientX, y: touch.clientY }] }
  })

  const move = useEffectEvent((e: TouchEvent) => {
    const h = held.current
    const touch = e.touches[0]
    if (!h || !touch) return
    if (e.touches.length !== 1) return drop()
    const dx = touch.clientX - h.x
    const dy = touch.clientY - h.y
    if (h.gesture === null) {
      // On the sheet almost the first move decides: a browser that has begun to scroll the
      // text cannot be stopped afterwards. The photo has no scrolling to race with.
      if (Math.max(Math.abs(dx), Math.abs(dy)) < (h.zone === 'stage' ? SLOP : SHEET_SLOP)) return
      h.gesture = gestureFor(h.zone, dx, dy, asSheet(), opts.canOpen)
      if (h.gesture === null || (h.zone !== 'stage' && !e.cancelable)) return void (held.current = null)
    }
    if (e.cancelable) e.preventDefault()
    h.trail.push({ t: e.timeStamp, x: touch.clientX, y: touch.clientY })
    if (h.trail.length > 8) h.trail.shift()
    if (h.gesture === 'step') {
      const el = stage()
      if (!el) return
      const open = opts.hasStep(dx < 0 ? 'next' : 'previous')
      halt(el)
      el.style.transition = 'none'
      el.style.transform = `translateX(${Math.round(open ? dx : dx * RESIST)}px)`
    } else if (h.gesture === 'close') {
      const el = panel()
      if (!el) return
      halt(el)
      // Its way in is an animation, which would outrank the transform (and start again if it
      // were ever given back).
      el.style.animation = 'none'
      el.style.transition = 'none'
      el.style.transform = `translateY(${Math.max(0, Math.round(dy))}px)`
    }
  })

  const end = useEffectEvent((e: TouchEvent) => {
    const h = held.current
    held.current = null
    if (!h || h.gesture === null) return
    const last = h.trail[h.trail.length - 1]!
    const since = h.trail.find((p) => last.t - p.t <= SPEED_WINDOW_MS) ?? last
    // A finger that rested before it lifted has no speed, however fast it once went.
    const ms = e.timeStamp - last.t > SPEED_WINDOW_MS ? 0 : last.t - since.t
    const speed = (d: number) => (ms > 0 ? d / ms : 0)
    const dx = last.x - h.x
    const dy = last.y - h.y
    if (h.gesture === 'step') {
      const el = stage()
      if (!el) return
      const side: Side = dx < 0 ? 'next' : 'previous'
      const way = dx < 0 ? -1 : 1
      const width = el.clientWidth || window.innerWidth
      if (!opts.hasStep(side) || !lands(dx * way, width, speed(last.x - since.x) * way)) return settle(el, '')
      slide.current = { from: opts.shown ?? '', side, left: false }
      // Without motion the photo goes back to rest and the step is the arrow's.
      settle(el, still() ? '' : `translateX(${way * 100}%)`)
      window.clearTimeout(patience.current)
      patience.current = window.setTimeout(() => {
        // Still on its way (a slow connection): the photo comes back, and the next one will
        // simply take its place, as after an arrow.
        if (!slide.current) return
        slide.current = null
        const back = stage()
        if (back) settle(back, '')
      }, PATIENCE_MS)
      opts.onStep(side)
    } else if (h.gesture === 'close') {
      const el = panel()
      if (!el) return
      if (!lands(dy, el.clientHeight || window.innerHeight, speed(last.y - since.y))) return settle(el, '')
      settle(el, 'translateY(100%)', opts.onClose)
    } else if (-dy >= OPEN_MIN) {
      opts.onOpen()
    }
  })

  useEffect(() => {
    if (!root) return
    const pending = timers.current
    const release = () => {
      unbind.current?.()
      unbind.current = null
    }
    const onMove = (e: TouchEvent) => move(e)
    const onEnd = (e: TouchEvent) => {
      // Fingers may remain (one of two lifted): the gesture was dropped when the second landed.
      if (e.touches.length === 0) release()
      end(e)
    }
    const onCancel = () => {
      release()
      drop()
    }
    const onStart = (e: TouchEvent) => {
      release()
      start(e)
      const target = e.target
      if (!held.current || !(target instanceof Element)) return
      // The rest of a touch goes to the element it began on, and reaches the viewer only by
      // bubbling: not at all once that element has left the page (the preview that stands in
      // until the viewer has drawn). So the rest is listened for there.
      target.addEventListener('touchmove', onMove as EventListener, { passive: false })
      target.addEventListener('touchend', onEnd as EventListener)
      target.addEventListener('touchcancel', onCancel)
      unbind.current = () => {
        target.removeEventListener('touchmove', onMove as EventListener)
        target.removeEventListener('touchend', onEnd as EventListener)
        target.removeEventListener('touchcancel', onCancel)
      }
    }
    root.addEventListener('touchstart', onStart, { passive: true })
    return () => {
      root.removeEventListener('touchstart', onStart)
      release()
      pending.forEach((id) => window.clearTimeout(id))
      pending.clear()
      window.clearTimeout(patience.current)
      held.current = null
      slide.current = null
    }
  }, [root])

  /** The picture swiped to has arrived: it slides in from the side the old one did not leave
   *  by. Or the step came to nothing (the picture was gone and the list ended there), and the
   *  old one comes back. */
  const arrived = useEffectEvent(() => {
    const s = slide.current
    const el = stage()
    if (!s || !el) return
    if (opts.shown !== null && opts.shown !== s.from) {
      slide.current = null
      window.clearTimeout(patience.current)
      if (still()) return settle(el, '')
      halt(el)
      el.style.transition = 'none'
      el.style.transform = `translateX(${s.side === 'next' ? 100 : -100}%)`
      void el.offsetWidth // the browser takes note of where it starts from
      settle(el, '')
    } else if (opts.route !== s.from) {
      s.left = true
    } else if (s.left) {
      slide.current = null
      window.clearTimeout(patience.current)
      settle(el, '')
    }
  })
  useLayoutEffect(() => {
    arrived()
  }, [opts.shown, opts.route])

  return setRoot
}
