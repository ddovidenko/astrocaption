// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CatalogueEntry } from '../api'
import { skySettings, type SkySettings } from './catalogueSky'
import { m14, m2, orion, siteConfig, ZURICH } from './catalogueTestData'
import SkyDialog, { SKY_DIALOG_TICK_MS } from './SkyDialog'

const NINE = new Date('2026-12-27T21:00:00Z')
const zurich = skySettings(siteConfig(ZURICH))!
const tromso = skySettings(siteConfig({ observer_latitude: 69.65, observer_longitude: 18.96 }))!
const winter = Array.from({ length: 12 }, (_, m) => [10, 11, 0, 1].includes(m))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function open(entry: CatalogueEntry = orion, settings: SkySettings = zurich, now: Date = NINE) {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now })
  const onClose = vi.fn()
  const view = render(<SkyDialog entry={entry} settings={settings} months={winter} onClose={onClose} />)
  return { onClose, ...view, dialog: screen.getByRole('dialog') }
}
const text = () => screen.getByRole('dialog').textContent ?? ''

describe('SkyDialog (#444)', () => {
  it('is a modal dialog named by the entry, with the focus on Close', () => {
    const { dialog } = open()
    expect(screen.getByRole('dialog', { name: 'M 42 · Orion Nebula' })).toBe(dialog)
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }))
  })

  it('takes the focus without scrolling itself: in a window too short for it, it opens at its top', () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    open()
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(focus.mock.contexts.at(-1)).toBe(screen.getByRole('button', { name: 'Close' }))
  })

  it('is named by the designation alone when the entry has no common name', () => {
    open(m2)
    expect(screen.getByRole('dialog', { name: 'M 2' })).toBeTruthy()
  })

  it('shows the chart, the now line, the window and path, and the months in words', () => {
    const { dialog } = open()
    const chart = screen.getByRole('img')
    expect(chart.getAttribute('aria-label')).toMatch(/^Altitude of M 42 tonight\. now–.+ · peak 37°$/)
    expect(chart.querySelector('path.curve')).toBeTruthy()
    expect(chart.querySelector('rect.window-band')).toBeTruthy()
    expect(dialog.querySelector('.sky-now')!.textContent).toMatch(/^Now: alt 3[23]°, az 15[01]° \(SSE\)$/)
    expect(dialog.querySelector('.sky-window')!.textContent).toMatch(/^now–.+ · peak 37°$/)
    expect(dialog.querySelector('.sky-path')!.textContent).toMatch(/^SSE → S → (SSW|SW|WSW)$/)
    expect(text()).toContain('Best November to February')
    expect(text()).not.toContain('Does not qualify')
  })

  it('says why an entry does not qualify, and still draws its night', () => {
    const { dialog } = open(m14) // a summer object: it rises towards dawn, never to 30°
    expect(text()).toContain('Does not qualify tonight: it stays below 30°.')
    expect(dialog.querySelector('.sky-window, .sky-path')).toBeNull()
    expect(screen.getByRole('img').getAttribute('aria-label')).toBe('Altitude of M 14 tonight. Does not qualify tonight: it stays below 30°.')
    expect(screen.getByRole('img').querySelector('rect.window-band')).toBeNull()
  })

  it('says the sky does not get dark, with no chart', () => {
    const { dialog } = open(orion, tromso, new Date('2026-06-21T22:30:00Z'))
    expect(text()).toContain('The sky does not get dark tonight.')
    expect(text()).toContain('Does not qualify tonight: the sky does not get dark.')
    expect(screen.queryByRole('img')).toBeNull()
    expect(dialog.querySelector('.sky-now')).toBeTruthy() // where it is now is still a fact
  })

  it('follows the clock each minute', () => {
    const { dialog } = open()
    const before = dialog.querySelector('.sky-now')!.textContent
    act(() => void vi.advanceTimersByTime(SKY_DIALOG_TICK_MS))
    expect(dialog.querySelector('.sky-window')).toBeTruthy()
    act(() => void vi.advanceTimersByTime(new Date('2026-12-28T00:50:00Z').getTime() - Date.now()))
    expect(text()).toContain('Does not qualify tonight: its time above 30° has passed.')
    expect(dialog.querySelector('.sky-window')).toBeNull()
    expect(dialog.querySelector('.sky-now')!.textContent).not.toBe(before)
    expect(SKY_DIALOG_TICK_MS).toBeLessThanOrEqual(60_000)
  })

  it('after dawn it is the next night that is drawn', () => {
    const { dialog } = open()
    act(() => void vi.advanceTimersByTime(new Date('2026-12-28T09:00:00Z').getTime() - Date.now()))
    // The evening of the 28th: the window is ahead again, with a start time, not "now".
    expect(dialog.querySelector('.sky-window')!.textContent).toMatch(/^(?!now).+–.+ · peak 37°$/)
    expect(dialog.querySelector('.sky-now')!.textContent).toBe('Now: below the horizon')
  })

  it('reads the clock on coming back to the tab, and not while hidden', () => {
    const { dialog } = open()
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    act(() => void vi.advanceTimersByTime(5 * 60 * 60_000))
    expect(dialog.querySelector('.sky-window')).toBeTruthy() // as it was left
    hidden.mockReturnValue('visible')
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    expect(dialog.querySelector('.sky-window')).toBeNull()
  })

  it('Escape, Close and a press on the backdrop each close it; a press inside does not', () => {
    const { onClose, dialog } = open()
    fireEvent.mouseDown(dialog)
    fireEvent.mouseDown(screen.getByRole('img'))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(2)
    fireEvent.mouseDown(dialog.parentElement!)
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('keeps Tab inside', () => {
    open()
    const close = screen.getByRole('button', { name: 'Close' })
    expect(fireEvent.keyDown(document, { key: 'Tab' })).toBe(false) // default prevented
    expect(document.activeElement).toBe(close)
    expect(fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })).toBe(false)
    expect(document.activeElement).toBe(close)
    // And from anywhere else the focus is brought back in.
    ;(document.activeElement as HTMLElement).blur()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(close)
  })

  it('Tab brings Close into view where the dialog scrolls inside; opening does not (#457)', () => {
    // jsdom has no scrollIntoView; a window too short for the dialog is where it matters.
    const into = vi.fn()
    const had = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
    Element.prototype.scrollIntoView = into
    try {
      open()
      expect(into).not.toHaveBeenCalled() // opened at its top, the heading and chart in sight
      fireEvent.keyDown(document, { key: 'Tab' })
      expect(into).toHaveBeenCalledTimes(1)
      expect(into.mock.instances[0]).toBe(screen.getByRole('button', { name: 'Close' }))
      expect(into).toHaveBeenCalledWith({ block: 'nearest' })
    } finally {
      if (had) Object.defineProperty(Element.prototype, 'scrollIntoView', had)
      else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
    }
  })

  it('the dot and the now line agree about the horizon (#457)', () => {
    // M 42 rises over Zurich during the hour the chart has before dark. Minute by minute across
    // that hour, the line says which side of the horizon it is on, and the chart has a dot
    // exactly when it is up: placed between two samples, the dot came a little early or late.
    const seen = new Set<boolean>()
    for (let minute = 0; minute < 60; minute += 1) {
      const at = new Date(Date.parse('2026-12-27T16:30:00Z') + minute * 60_000)
      const { container, unmount } = open(orion, zurich, at)
      const up = !container.querySelector('.sky-now')!.textContent!.includes('below the horizon')
      if (container.querySelector('.now-line')) {
        expect(container.querySelector('circle.now-dot') !== null, at.toISOString()).toBe(up)
        seen.add(up)
      }
      unmount()
    }
    expect([...seen].sort()).toEqual([false, true]) // the hour did hold the rising
  })

  it('gives the focus back to what had it', () => {
    const opener = document.body.appendChild(document.createElement('button'))
    opener.focus()
    const { unmount } = open()
    expect(document.activeElement).not.toBe(opener)
    unmount()
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })

  it('does not throw when what had the focus is gone', () => {
    const opener = document.body.appendChild(document.createElement('button'))
    opener.focus()
    const { unmount } = open()
    opener.remove()
    expect(() => unmount()).not.toThrow()
  })

  it('stops its clock when it closes', () => {
    const { unmount } = open()
    const cleared = vi.spyOn(window, 'clearInterval')
    unmount()
    expect(cleared).toHaveBeenCalled()
  })
})
