// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SETTLE_MS } from '../gallery/swipe'
import { DIALOG_SHEET, useSheetSwipe } from './sheetSwipe'

function Sheet({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useSheetSwipe(ref, onClose)
  return <div ref={ref} role="dialog" />
}

let matches: Record<string, boolean>
beforeEach(() => {
  vi.useFakeTimers()
  matches = { [DIALOG_SHEET]: true }
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: matches[query] ?? false }))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function open(height = 600) {
  const onClose = vi.fn()
  render(<Sheet onClose={onClose} />)
  const sheet = screen.getByRole('dialog')
  sheet.getBoundingClientRect = () => ({ height }) as DOMRect
  return { onClose, sheet }
}
const at = (x: number, y: number) => ({ touches: [{ clientX: x, clientY: y }] })
/** One finger down at (100, 100), then through each point, then up. Every event is `step` ms after the last. */
function swipe(sheet: HTMLElement, points: [number, number][], step = 50) {
  let t = 1000
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', init: object) => {
    const event = new Event(type.toLowerCase(), { bubbles: true, cancelable: true })
    Object.assign(event, init)
    Object.defineProperty(event, 'timeStamp', { value: (t += step) })
    return fireEvent(sheet, event)
  }
  send('touchStart', at(100, 100))
  const kept = points.map(([x, y]) => send('touchMove', at(x, y)))
  send('touchEnd', { touches: [] })
  return kept
}

describe('useSheetSwipe (#509)', () => {
  it('closes on a swipe down past a quarter of the sheet, once the sheet has left', () => {
    const { onClose, sheet } = open()
    swipe(sheet, [[100, 180], [101, 300]], 200)
    expect(sheet.style.transform).toBe('translateY(100%)')
    expect(onClose).not.toHaveBeenCalled()
    vi.advanceTimersByTime(SETTLE_MS)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('follows the finger, keeps the page behind still, and settles back after a short slow drag', () => {
    const { onClose, sheet } = open()
    const send = (type: string, init: object, time: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.assign(event, init)
      Object.defineProperty(event, 'timeStamp', { value: time })
      return fireEvent(sheet, event)
    }
    send('touchstart', at(100, 100), 0)
    expect(send('touchmove', at(100, 140), 300)).toBe(false) // default prevented
    expect(sheet.style.transform).toBe('translateY(40px)')
    send('touchmove', at(100, 160), 600)
    send('touchend', { touches: [] }, 900)
    expect(sheet.style.transform).toBe('')
    vi.advanceTimersByTime(SETTLE_MS * 2)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('closes on a short fast flick down', () => {
    const { onClose, sheet } = open()
    swipe(sheet, [[100, 120], [100, 160]], 20)
    vi.advanceTimersByTime(SETTLE_MS)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('leaves a move up, a sideways move and a scrolled sheet to the browser', () => {
    const { onClose, sheet } = open()
    expect(swipe(sheet, [[100, 40], [100, 300]])).toEqual([true, true])
    expect(swipe(sheet, [[160, 110], [160, 400]])).toEqual([true, true])
    sheet.scrollTop = 30
    expect(swipe(sheet, [[100, 300], [100, 500]])).toEqual([true, true])
    vi.advanceTimersByTime(SETTLE_MS)
    expect(sheet.style.transform).toBe('')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('does nothing where the dialog is not a sheet, or for two fingers', () => {
    const { onClose, sheet } = open()
    matches[DIALOG_SHEET] = false
    swipe(sheet, [[100, 300], [100, 500]])
    matches[DIALOG_SHEET] = true
    fireEvent.touchStart(sheet, { touches: [{ clientX: 1, clientY: 1 }, { clientX: 50, clientY: 1 }] })
    fireEvent.touchMove(sheet, { touches: [{ clientX: 1, clientY: 400 }, { clientX: 50, clientY: 400 }] })
    fireEvent.touchEnd(sheet, { touches: [] })
    vi.advanceTimersByTime(SETTLE_MS)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('is called off by a second finger, on the sheet or beside it, and the sheet goes back', () => {
    const { onClose, sheet } = open()
    const two = { touches: [{ clientX: 100, clientY: 500 }, { clientX: 50, clientY: 50 }] }
    fireEvent.touchStart(sheet, at(100, 100))
    fireEvent.touchMove(sheet, at(100, 500))
    expect(sheet.style.transform).toBe('translateY(400px)')
    fireEvent.touchStart(sheet, two) // on the sheet
    expect(sheet.style.transform).toBe('')
    fireEvent.touchEnd(sheet, { touches: [] })
    fireEvent.touchStart(sheet, at(100, 100))
    fireEvent.touchMove(sheet, at(100, 500))
    fireEvent.touchMove(sheet, two) // beside it: the sheet hears of it only in the move
    expect(sheet.style.transform).toBe('')
    fireEvent.touchEnd(sheet, { touches: [] })
    vi.advanceTimersByTime(SETTLE_MS)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('has no speed for a finger that rested before lifting', () => {
    const { onClose, sheet } = open()
    const send = (type: string, init: object, time: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.assign(event, init)
      Object.defineProperty(event, 'timeStamp', { value: time })
      return fireEvent(sheet, event)
    }
    send('touchstart', at(100, 100), 0)
    send('touchmove', at(100, 130), 20)
    send('touchmove', at(100, 160), 40) // fast, and past FLICK_MIN, but short of a quarter
    send('touchend', { touches: [] }, 340)
    vi.advanceTimersByTime(SETTLE_MS)
    expect(sheet.style.transform).toBe('')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('does not close a dialog that went away while the sheet was leaving', () => {
    const { onClose, sheet } = open()
    swipe(sheet, [[100, 300], [100, 500]])
    cleanup()
    vi.advanceTimersByTime(SETTLE_MS)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('leaves at once for a reader who asked for less motion', () => {
    const { onClose, sheet } = open()
    matches['(prefers-reduced-motion: reduce)'] = true
    swipe(sheet, [[100, 300], [100, 500]])
    expect(sheet.style.transition).toBe('')
    vi.advanceTimersByTime(0)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('settles back when the browser takes the touch away', () => {
    const { onClose, sheet } = open()
    fireEvent.touchStart(sheet, at(100, 100))
    fireEvent.touchMove(sheet, at(100, 500))
    fireEvent.touchCancel(sheet, { touches: [] })
    vi.advanceTimersByTime(SETTLE_MS)
    expect(sheet.style.transform).toBe('')
    expect(onClose).not.toHaveBeenCalled()
  })
})
