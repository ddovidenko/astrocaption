// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CatalogueEntry } from '../api'
import { skySettings, type SkySettings } from './catalogueSky'
import { m14, m2, omegaCen, orion, siteAt, siteConfig, ZURICH } from './catalogueTestData'
import { nightArc, nightCurve, tonight, verdictTonight } from '../sky'
import { hourLabels, WIDE_LABEL } from './chartHours'
import SkyDialog, { SKY_DIALOG_TICK_MS } from './SkyDialog'
import { entryMoon, moonEvent, moonNight } from './moonTonight'
import { clockTime, moonDetailLine } from './skyFormat'

const NINE = new Date('2026-12-27T21:00:00Z')
const zurich = skySettings(siteConfig(ZURICH))!
const tromso = skySettings(siteConfig(siteAt(69.65, 18.96)))!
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
/** The Moon's sentence, which the chart's name ends with (#458). */
const moonSentence = () => document.querySelector('.sky-moon')!.textContent!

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
    expect(chart.getAttribute('aria-label')).toMatch(/^Altitude of M 42 tonight\. now–.+ · peak 37°\. Moon 78% lit · \d+° away · up until dawn$/)
    expect(chart.querySelector('path.curve')).toBeTruthy()
    expect(chart.querySelector('rect.window-band')).toBeTruthy()
    expect(dialog.querySelector('.sky-now')!.textContent).toMatch(/^Now: alt 3[23]°, az 15[01]° \(SSE\)$/)
    expect(dialog.querySelector('.sky-window')!.textContent).toMatch(/^now–.+ · peak 37°$/)
    expect(dialog.querySelector('.sky-path')!.textContent).toMatch(/^SSE → S → (SSW|SW|WSW)$/)
    // The meridian crossing (#509): a tile of its own, how high and when, and a line on the chart.
    expect(dialog.querySelector('.sky-transit')!.textContent).toMatch(/^37° at \d+:\d\d( [AP]M)?$/)
    expect(dialog.querySelector('.sky-tile-transit .sky-tile-sub')!.textContent).toBe('Crosses the meridian')
    // The window's tile says how long is left of it.
    expect(dialog.querySelector('.sky-length')!.textContent).toMatch(/^(\d+h )?\d+m above 30°$/)
    // The head: what the entry is, and that it qualifies.
    expect(dialog.querySelector('.sky-about')!.textContent).toBe('Supernova remnant · Tau · mag\u00a08.4')
    expect(dialog.querySelector('.sky-pill')!.textContent).toBe('Visible tonight')
    expect(dialog.querySelector('.sky-thumb img')!.getAttribute('src')).toBe('/api/images/img-1/files/thumb')
    expect([...dialog.querySelectorAll('.sky-tile-label')].map((el) => el.textContent)).toEqual(['Imaging window', 'Meridian', 'Moon'])
    // The peak and the Moon's name are pieces of their own: the tiles leave them out, the
    // sideways phone shows them, and a text reading has the whole line either way.
    expect(dialog.querySelector('.sky-window .sky-peak')!.textContent).toBe(' · peak 37°')
    expect(dialog.querySelector('.sky-moon .sky-moon-word')!.textContent).toBe('Moon ')
    // The window's ends and the crossing are dots on the chart; a window under way has no
    // time written at its start.
    expect(chart.querySelectorAll('circle.mark-dot')).toHaveLength(3)
    expect([...chart.querySelectorAll('.chart-note')].map((el) => el.textContent)).toEqual([expect.stringMatching(/^\d+:\d\d/), expect.stringMatching(/^37° · \d+:\d\d/)])
    expect(chart.querySelector('line.meridian-line')).toBeTruthy()
    expect(chart.querySelector('text.meridian-label')!.textContent).toBe('Meridian')
    expect(chart.querySelector('path.curve-window')!.getAttribute('d')).toBe(chart.querySelector('path.curve')!.getAttribute('d'))
    expect(text()).toContain('Best November to February')
    expect(text()).not.toContain('Does not qualify')
  })

  it('says why an entry does not qualify, and still draws its night', () => {
    const { dialog } = open(m14) // a summer object: it rises towards dawn, never to 30°
    expect(text()).toContain('Does not qualify tonight: it stays below 30°.')
    expect(dialog.querySelector('.sky-window, .sky-path')).toBeNull()
    // The window's tile gives the reason; there is no crossing to name and no pill (#509).
    expect(dialog.querySelector('.sky-tile .sky-reason')!.textContent).toBe('Does not qualify tonight: it stays below 30°.')
    expect(dialog.querySelector('.sky-tile-transit, .sky-pill, .sky-length')).toBeNull()
    // A gap has its star chart for a picture, and nothing a screen reader takes for an image.
    expect(dialog.querySelector('.sky-thumb svg.object-chart')).toBeTruthy()
    expect(dialog.querySelector('.sky-thumb')!.getAttribute('aria-hidden')).toBe('true')
    expect(screen.getByRole('img').getAttribute('aria-label')).toBe(`Altitude of M 14 tonight. Does not qualify tonight: it stays below 30°. ${moonSentence()}`)
    expect(screen.getByRole('img').querySelector('rect.window-band')).toBeNull()
  })

  it('says the sky does not get dark, with no chart', () => {
    const { dialog } = open(orion, tromso, new Date('2026-06-21T22:30:00Z'))
    expect(text()).toContain('The sky does not get dark tonight.')
    expect(text()).toContain('Does not qualify tonight: the sky does not get dark.')
    expect(screen.queryByRole('img')).toBeNull()
    expect(dialog.querySelector('.sky-now')).toBeTruthy() // where it is now is still a fact
    // One tile, the reason: no crossing and no Moon without a night.
    expect([...dialog.querySelectorAll('.sky-tile-label')].map((el) => el.textContent)).toEqual(['Imaging window'])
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
  describe('the Moon (#458)', () => {
    const moonText = () => document.querySelector('.sky-moon')?.textContent ?? null

    it('has a line under the window: how lit, how far from this object, and what it does tonight', () => {
      open(orion, zurich, NINE)
      // From Zurich that evening: 78 % lit over what is left of the night, about 69° from M 42, up until after dawn.
      expect(moonText()).toMatch(/^Moon 78% lit · (6[7-9]|7[01])° away · up until dawn$/)
      const moon = moonNight(zurich.site, tonight(zurich.site, NINE), NINE)
      const window = verdictTonight(orion.ra, orion.dec, zurich.site, zurich.rule, tonight(zurich.site, NINE)!, NINE).window
      const apart = entryMoon(orion.ra, orion.dec, zurich.site, moon, window, NINE)!.separation
      expect(moonText()).toBe(moonDetailLine(moon, apart, { zone: undefined, label: null, note: null }))
    })

    it('the chart is named with it, after the window, and draws the Moon\'s curve', () => {
      open(orion, zurich, NINE)
      const chart = screen.getByRole('img')
      expect(chart.getAttribute('aria-label')!.endsWith(`. ${moonText()}`)).toBe(true)
      expect(chart.querySelector('.moon-curve')).toBeTruthy()
    })

    it('an object with no window tonight still has the line', () => {
      open(m14, zurich, NINE)
      expect(document.querySelector('.sky-window')).toBeNull()
      expect(moonText()).toMatch(/^Moon 78% lit · \d+° away · up until dawn$/)
    })

    it('where the sky does not get dark there is no Moon line', () => {
      open(orion, tromso, new Date('2026-06-21T22:30:00Z'))
      expect(screen.getByText('The sky does not get dark tonight.')).toBeTruthy()
      expect(moonText()).toBeNull()
    })

    it('for a site on another clock, its time has the site\'s letters, once', () => {
      const zone = process.env.TZ
      process.env.TZ = 'America/Chicago'
      try {
        const namibia = skySettings(siteConfig(siteAt(-23.24, 16.36, 'Africa/Windhoek')))!
        // The first evening on which the Moon rises or sets in what is left of Namibia's night.
        let when = NINE
        let kind: string | undefined
        for (let day = 0; day < 30 && kind !== 'sets' && kind !== 'rises'; day += 1) {
          when = new Date(NINE.getTime() + day * 86_400_000)
          kind = moonEvent(moonNight(namibia.site, tonight(namibia.site, when), when))?.kind
        }
        expect(['sets', 'rises']).toContain(kind)
        open(orion, namibia, when)
        expect(moonText()).toMatch(/^Moon \d+% lit · \d+° away · (up until|rises) [^·]+ CAT$/)
        expect(moonText()).not.toContain('for you')
      } finally {
        if (zone === undefined) delete process.env.TZ
        else process.env.TZ = zone
      }
    })
  })

  describe('for a site on a clock that is not the reader\'s (#451)', () => {
    const zone = process.env.TZ
    afterEach(() => {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    })
    const at = (timeZone: string | null) => skySettings(siteConfig(siteAt(-23.24, 16.36, timeZone)))!
    const windhoek = { timeZone: 'Africa/Windhoek' }
    /** M 42 from Namibia, with the night's window still to come or under way. */
    const facts = (now: Date) => {
      const settings = at('Africa/Windhoek')
      const night = tonight(settings.site, now)!
      return verdictTonight(orion.ra, orion.dec, settings.site, settings.rule, night, now).window!
    }
    const BEFORE = new Date('2026-12-27T15:00:00Z')

    it('gives the window on both clocks, the site\'s first', () => {
      process.env.TZ = 'America/Chicago'
      const w = facts(BEFORE)
      open(orion, at('Africa/Windhoek'), BEFORE)
      const site = `${clockTime(w.start, windhoek)}–${clockTime(w.end, windhoek)}`
      const mine = `${clockTime(w.start)}–${clockTime(w.end)}`
      expect(site).not.toBe(mine)
      expect(document.querySelector('.sky-window')!.textContent).toBe(`${site} at the site · ${mine} for you · peak ${w.peak}°`)
      // The meridian crossing (#509) is on the site's clock, with its letters, and not the reader's.
      const settings = at('Africa/Windhoek')
      const crossing = nightArc(orion.ra, orion.dec, settings.site, settings.rule.minAltitude, tonight(settings.site, BEFORE)!, w).transit!
      expect(clockTime(crossing, windhoek)).not.toBe(clockTime(crossing))
      expect(document.querySelector('.sky-transit')!.textContent).toMatch(new RegExp(`^\\d+° at ${clockTime(crossing, windhoek)} CAT$`))
    })

    it('says "now" on both for a window under way', () => {
      process.env.TZ = 'America/Chicago'
      const during = new Date('2026-12-27T21:00:00Z')
      const w = facts(during)
      expect(w.start.getTime()).toBeLessThanOrEqual(during.getTime())
      open(orion, at('Africa/Windhoek'), during)
      expect(document.querySelector('.sky-window')!.textContent).toBe(
        `now–${clockTime(w.end, windhoek)} at the site · now–${clockTime(w.end)} for you · peak ${w.peak}°`,
      )
    })

    it('names the chart by the site\'s times, and writes its hours on the site\'s clock', () => {
      process.env.TZ = 'America/Chicago'
      const w = facts(BEFORE)
      open(orion, at('Africa/Windhoek'), BEFORE)
      const chart = screen.getByRole('img')
      expect(chart.getAttribute('aria-label')).toBe(
        `Altitude of M 42 tonight. ${clockTime(w.start, windhoek)}–${clockTime(w.end, windhoek)} CAT · peak ${w.peak}°. ${moonSentence()}`,
      )
      const hours = [...chart.querySelectorAll('.hours.wide .hour-label')].map((t) => t.textContent!)
      expect(hours.length).toBeGreaterThanOrEqual(4)
      // Whole hours at the site, in the site's own reading of them (Chicago's would be 8 hours off).
      const settings = at('Africa/Windhoek')
      const night = tonight(settings.site, BEFORE)!
      const curve = nightCurve(orion.ra, orion.dec, settings.site, night)
      const expected = hourLabels(curve[0]!.at.getTime(), curve.at(-1)!.at.getTime(), WIDE_LABEL, 'Africa/Windhoek')
      expect(hours).toEqual(expected.map((ms) => clockTime(new Date(ms), windhoek)))
    })

    it('with no window tonight, still says whose clock the chart\'s hours are', () => {
      process.env.TZ = 'America/Chicago'
      // ω Centauri's neighbour in the test data that never gets high enough from here: M 14 in
      // December, a summer object, has no window from Namibia either.
      open(m14, at('Africa/Windhoek'), BEFORE)
      expect(document.querySelector('.sky-window')).toBeNull()
      expect(document.querySelector('.sky-reason')).toBeTruthy()
      expect(document.querySelector('.sky-clock-note')!.textContent).toBe("The chart's hours are the site's (CAT).")
    })

    describe('on the night the site\'s clock changes', () => {
      // Los Angeles goes back at 09:00 UTC on 1 November 2026; the reader is in Phoenix.
      const la = skySettings(siteConfig(siteAt(34.05, -118.24, 'America/Los_Angeles')))!
      const EVENING = new Date('2026-11-01T02:00:00Z')
      const zoneLA = { timeZone: 'America/Los_Angeles' }

      it('the chart is named with each time\'s own letters', () => {
        process.env.TZ = 'America/Phoenix'
        const night = tonight(la.site, EVENING)!
        const w = verdictTonight(orion.ra, orion.dec, la.site, la.rule, night, EVENING).window!
        expect(w.start.getTime()).toBeLessThan(Date.parse('2026-11-01T09:00:00Z'))
        expect(w.end.getTime()).toBeGreaterThan(Date.parse('2026-11-01T09:00:00Z'))
        open(orion, la, EVENING)
        expect(screen.getByRole('img').getAttribute('aria-label')).toBe(
          `Altitude of M 42 tonight. ${clockTime(w.start, zoneLA)} PDT–${clockTime(w.end, zoneLA)} PST · peak ${w.peak}°. ${moonSentence()}`,
        )
      })

      it('with no window, the note gives both sets of letters', () => {
        process.env.TZ = 'America/Phoenix'
        open(omegaCen, la, EVENING)
        expect(document.querySelector('.sky-window')).toBeNull()
        expect(document.querySelector('.sky-clock-note')!.textContent).toBe("The chart's hours are the site's (PDT, then PST).")
      })
    })

    it('says so when the site\'s zone is one this browser does not know, and not otherwise', () => {
      process.env.TZ = 'America/Chicago'
      open(orion, at('Mars/Olympus'), BEFORE)
      expect(document.querySelector('.sky-clock-note')!.textContent).toBe("This browser does not know the site's time zone; times are on your clock.")
      cleanup()
      open(orion, at('Africa/Windhoek'), BEFORE)
      expect(document.querySelector('.sky-clock-note')).toBeNull() // both clocks are on the line itself
      cleanup()
      open(orion, at(null), BEFORE)
      expect(document.querySelector('.sky-clock-note')).toBeNull()
    })

    it.each([
      ['a site with no zone', null],
      ['a site whose zone reads the same as this clock today', 'America/Mexico_City'],
      ['a site whose zone this browser does not know', 'Mars/Olympus'],
    ])('for %s the dialog is what it was: one clock, no letters', (_what, timeZone) => {
      process.env.TZ = 'America/Chicago'
      const w = facts(BEFORE)
      open(orion, at(timeZone), BEFORE)
      expect(document.querySelector('.sky-window')!.textContent).toBe(`${clockTime(w.start)}–${clockTime(w.end)} · peak ${w.peak}°`)
      expect(screen.getByRole('img').getAttribute('aria-label')).toBe(`Altitude of M 42 tonight. ${clockTime(w.start)}–${clockTime(w.end)} · peak ${w.peak}°. ${moonSentence()}`)
    })
  })

  it('gives the window\'s peak for an object that crossed before dusk, and says a crossing that is behind is', () => {
    // Up at dusk and setting: it crossed the meridian in daylight, and does not again tonight.
    const setting = { ...orion, ra: 315, dec: 45, magnitude: 12.3, magnitude_band: 'B' as const }
    const { dialog } = open(setting, zurich, new Date('2026-12-27T18:00:00Z'))
    expect(dialog.querySelector('.sky-transit')!.textContent).toMatch(/^Peak \d+°$/)
    expect(dialog.querySelector('.sky-tile-transit .sky-tile-sub')!.textContent).toBe('No crossing in tonight’s window')
    expect(dialog.querySelector('.meridian-line')).toBeNull()
    // The head's magnitude is marked as the card's is.
    expect(dialog.querySelector('.sky-about')!.textContent).toMatch(/mag\u00a012\.3\u00a0\(B\)$/)
    cleanup()
    // Later the same night the crossing is behind, and the window is not yet.
    const late = open(orion, zurich, new Date('2026-12-27T23:00:00Z')).dialog
    expect(late.querySelector('.sky-tile-transit .sky-tile-sub')!.textContent).toBe('Crossed the meridian')
  })
})
