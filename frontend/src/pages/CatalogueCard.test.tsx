// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import type { CatalogueEntry } from '../api'
import CatalogueCard, { type EntrySky } from './CatalogueCard'
import { siteClock } from './siteClock'
import { clockTime } from './skyFormat'
import { crab, m2 } from './catalogueTestData'

afterEach(cleanup)

const show = (entry: CatalogueEntry, sky?: EntrySky) =>
  render(
    <MemoryRouter>
      <CatalogueCard entry={entry} to="/?entry=messier%3AM+1" sky={sky} />
    </MemoryRouter>,
  )

const labelOff: CatalogueEntry = { ...m2, unlabelled: { id: 'img-7', title: 'Aquarius wide', thumb_url: '/api/images/img-7/files/thumb' } }
const months = (...on: number[]) => Array.from({ length: 12 }, (_, i) => on.includes(i))
/** 27 December 2026, mid-afternoon; a window that evening; lit November to February. */
const up: EntrySky = {
  tonight: { start: new Date('2026-12-27T19:10:00Z'), end: new Date('2026-12-28T03:20:00Z'), peak: 47, path: ['ESE', 'S', 'WSW'] },
  months: months(10, 11, 0, 1),
  minAltitude: 30,
  now: new Date('2026-12-27T15:00:00Z'),
}
const SKY_PARTS = '.tonight-pill, .sky-window, .sky-path, .sky-months, .sky-never'

describe('CatalogueCard', () => {
  it('a photographed entry is its newest picture, linked to the filtered list', () => {
    show({ ...crab, photos: 1 })
    const link = screen.getByRole('link')
    expect(link.getAttribute('href')).toBe('/?entry=messier%3AM+1')
    const img = screen.getByRole('img', { name: 'Crab in Ha' })
    expect(img.getAttribute('src')).toBe('/api/images/img-1/files/thumb')
    expect(img.getAttribute('loading')).toBe('lazy')
    expect(link.textContent).toContain('M 1 · Crab Nebula')
    expect(screen.getByText('Supernova remnant · Tau')).toBeTruthy()
    expect(screen.getByText('5h 35m +22° 01′ · 8′ · mag 8.4')).toBeTruthy()
    expect(screen.queryByText(/photos$/)).toBeNull()
  })

  // #448: Google's snippet for a catalogue page read "Crab NebulaSupernova remnant": the lines
  // are blocks to the eye and neighbours with nothing between them to a text reading.
  it('its lines read as separate words in a text-only reading', () => {
    const { container } = show({ ...crab, photos: 1 }, up)
    const text = container.querySelector('figcaption')!.textContent
    expect(text).toMatch(/Crab Nebula\s+Supernova remnant · Tau\s+5h 35m/)
    expect(text).not.toMatch(/\S(Supernova|5h 35m)/)
    for (const line of container.querySelectorAll('figcaption .detail')) {
      expect(line.previousSibling?.textContent).toMatch(/\s$/)
    }
  })

  it('says how many photos there are when there are several', () => {
    show({ ...crab, photos: 3 })
    expect(screen.getByText('3 photos')).toBeTruthy()
  })

  it('a gap is an empty box with the same text and no link', () => {
    const { container } = show(m2)
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.queryByRole('img')).toBeNull()
    expect(container.querySelector('.catalogue-entry.gap .ghost')?.textContent).toBe('M 2')
    expect(container.querySelector('figcaption')?.textContent).toBe('M 2 Globular cluster · Aqr 21h 33m −0° 49′ · 16′ · mag\u00a06.5')
  })

  it('a gap that is in an image with its label off shows that image and opens its editor', () => {
    const { container } = show({ ...m2, unlabelled: { id: 'img-7', title: 'Aquarius wide', thumb_url: '/api/images/img-7/files/thumb' } })
    expect(screen.getByRole('link').getAttribute('href')).toBe('/images/img-7')
    expect(screen.getByRole('img', { name: 'Aquarius wide' }).getAttribute('src')).toBe('/api/images/img-7/files/thumb')
    expect(screen.getByText('In frame, label off')).toBeTruthy()
    expect(container.querySelector('.catalogue-entry.gap.label-off')).toBeTruthy()
    expect(container.querySelector('.ghost')).toBeNull()
  })

  it('a photographed entry ignores an image that has it with its label off', () => {
    show({ ...crab, unlabelled: { id: 'img-7', title: 'Taurus wide', thumb_url: '/t' } })
    expect(screen.getByRole('link').getAttribute('href')).toBe('/?entry=messier%3AM+1')
    expect(screen.queryByText('In frame, label off')).toBeNull()
  })

  describe('with the sky from the owner\'s site (#444)', () => {
    it.each([
      ['photo', crab],
      ['gap', m2],
      ['label off', labelOff],
    ])('without it a %s card is exactly what it was', (_kind, entry) => {
      const plain = show(entry).container.innerHTML
      cleanup()
      expect(show(entry, undefined).container.innerHTML).toBe(plain)
      expect(document.querySelector(SKY_PARTS)).toBeNull()
      expect(document.querySelector('.up-tonight')).toBeNull()
    })

    it.each([
      ['photo', crab, '/?entry=messier%3AM+1'],
      ['gap', m2, null],
      ['label off', labelOff, '/images/img-7'],
    ])('a %s card that qualifies has the pill, the two lines and the strip', (_kind, entry, href) => {
      const { container } = show(entry, up)
      const root = container.querySelector('.catalogue-entry')!
      expect(root.classList.contains('up-tonight')).toBe(true)
      expect(container.querySelector('.catalogue-frame .tonight-pill')?.textContent).toBe('Tonight')
      expect(container.querySelector('figcaption .sky-window')?.textContent).toMatch(/^\S.*–\S.* · peak 47°$/)
      expect(container.querySelector('figcaption .sky-path')?.textContent).toBe('ESE → S → WSW')
      expect(container.querySelector('figcaption .sky-months')).toBeTruthy()
      expect(container.querySelector('.sky-never')).toBeNull()
      // Still the one link it was, or none.
      expect(screen.queryAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(href === null ? [] : [href])
    })

    it('with the night\'s arc (#509) the card draws it beside the path and says it in words; without, the lines alone', () => {
      const arc = {
        night: { start: new Date('2026-12-27T17:30:00Z'), end: new Date('2026-12-28T05:30:00Z') },
        start: up.tonight!.start,
        end: up.tonight!.end,
        transit: new Date('2026-12-27T23:15:00Z'),
        curve: [up.tonight!.start, new Date('2026-12-27T23:15:00Z'), up.tonight!.end].map((at, i) => ({ at: at.getTime(), altitude: i === 1 ? 47 : 30 })),
      }
      expect(show(m2, up).container.querySelector('.sky-arc')).toBeNull()
      cleanup()
      show(m2, { ...up, arc })
      const drawn = screen.getByRole('img', { name: /^Tonight, dusk to dawn: up .+ · peak 47°, (crosses|crossed) the meridian at \S+/ })
      expect(drawn.classList.contains('sky-arc')).toBe(true)
      expect(drawn.querySelector('title')!.textContent).toBe(drawn.getAttribute('aria-label'))
      expect(drawn.querySelector('.arc-tick')).not.toBeNull()
      // With the lines, not in place of them.
      expect(drawn.closest('.sky-tonight')!.querySelector('.sky-window')).not.toBeNull()
      // Beside the compass path, which comes first: the arc adds no line to the card.
      expect(drawn.previousElementSibling!.className).toBe('detail sky-path')
      cleanup()
      // Not a card that does not qualify, whatever it is handed.
      expect(show(m2, { ...up, tonight: null, arc }).container.querySelector('.sky-arc')).toBeNull()
    })

    it('the months open the sky block, straight after the block of lines every card has, so they sit at one height across a row (#455, #453)', () => {
      /** The caption's two blocks, each as the classes of what it holds. */
      const blocks = (container: HTMLElement) =>
        [...container.querySelectorAll('figcaption > *')].map((block) => [block.className, [...block.children].map((el) => el.className)])
      expect(blocks(show(m2, up).container)).toEqual([
        ['card-text', ['designation', 'detail', 'detail']],
        ['card-sky', ['sky-months', 'sky-tonight']],
      ])
      // Tonight's two lines stay together, in their order, inside what follows the strip (#509).
      expect([...document.querySelectorAll('.sky-tonight > *')].map((el) => el.className)).toEqual(['detail sky-window', 'sky-path-row'])
      expect(document.querySelector('.sky-path-row')!.firstElementChild!.className).toBe('detail sky-path')
      cleanup()
      // The same place on a card that does not qualify, and for the line that stands in for the strip.
      expect(blocks(show(m2, { ...up, tonight: null }).container)).toEqual([
        ['card-text', ['designation', 'detail', 'detail']],
        ['card-sky', ['sky-months']],
      ])
      cleanup()
      expect(blocks(show(m2, { tonight: null, months: null, minAltitude: 30, now: up.now }).container)).toEqual([
        ['card-text', ['designation', 'detail', 'detail']],
        ['card-sky', ['detail sky-never']],
      ])
      cleanup()
      // Without a site there is the text alone.
      expect(blocks(show(m2).container)).toEqual([['card-text', ['designation', 'detail', 'detail']]])
    })

    it('a card that does not qualify tonight keeps the strip and has no pill or lines', () => {
      const { container } = show(crab, { ...up, tonight: null })
      expect(container.querySelector('.up-tonight, .tonight-pill, .sky-window, .sky-path')).toBeNull()
      expect(container.querySelector('.sky-months')).toBeTruthy()
    })

    it('the strip says its months in words, marks lit and this month, and hides its letters from a screen reader', () => {
      const { container } = show(m2, up)
      const strip = screen.getByRole('img', { name: 'Best November to February' })
      expect(strip.classList.contains('sky-months')).toBe(true)
      const cells = [...strip.children]
      expect(cells.map((c) => c.textContent).join('')).toBe('JFMAMJJASOND')
      expect(cells.every((c) => c.getAttribute('aria-hidden') === 'true')).toBe(true)
      expect(cells.map((c, i) => (c.classList.contains('lit') ? i : -1)).filter((i) => i >= 0)).toEqual([0, 1, 10, 11])
      expect(cells.map((c, i) => (c.classList.contains('now') ? i : -1)).filter((i) => i >= 0)).toEqual([11])
      expect(container.querySelectorAll('.sky-months')).toHaveLength(1)
    })

    it('a strip with nothing lit still says so', () => {
      show(m2, { ...up, tonight: null, months: months() })
      expect(screen.getByRole('img', { name: 'No month is good enough from here' }).querySelector('.lit')).toBeNull()
    })

    it('never from here: one line, no strip', () => {
      const { container } = show(m2, { tonight: null, months: null, minAltitude: 30, now: up.now })
      expect(container.querySelector('figcaption .sky-never')?.textContent).toBe('Never above 30° from here')
      expect(container.querySelector('.sky-months')).toBeNull()
      expect(container.querySelector('.up-tonight')).toBeNull()
    })

    it('a window under way reads from now', () => {
      const { container } = show(crab, { ...up, now: new Date('2026-12-27T22:00:00Z') })
      expect(container.querySelector('.sky-window')?.textContent).toMatch(/^now–\S.* · peak 47°$/)
    })
  })
  describe('the Moon pill (#458)', () => {
    const frameText = (container: HTMLElement) => container.querySelector('.catalogue-frame')!.textContent

    it.each([
      ['photographed', crab],
      ['a gap', m2],
      ['a gap with the label off', labelOff],
    ])('%s: a marked entry wears it after Tonight, read as "Moon 34° away"', (_kind, entry) => {
      const { container } = show(entry, { ...up, moon: 34 })
      const pill = container.querySelector('.moon-pill')!
      expect(pill.textContent).toBe('Moon 34° away')
      expect(pill.querySelector('.visually-hidden')!.textContent).toBe(' away')
      expect(frameText(container)!.startsWith('Tonight Moon 34° away')).toBe(true)
      expect(container.querySelector('.pills')!.children).toHaveLength(2)
    })

    it('leaves the card\'s text as it was: no card is taller for the Moon', () => {
      const caption = (sky: EntrySky) => show(m2, sky).container.querySelector('figcaption')!.innerHTML
      const without = caption(up)
      cleanup()
      expect(caption({ ...up, moon: 34 })).toBe(without)
    })

    it('is not there for an entry that is not marked, or one with no window tonight', () => {
      expect(show(m2, up).container.querySelector('.moon-pill')).toBeNull()
      cleanup()
      const { container } = show(m2, { ...up, tonight: null, moon: 34 })
      expect(container.querySelector('.moon-pill')).toBeNull()
      expect(container.querySelector('.tonight-pill')).toBeNull()
    })
  })

  describe('on a site clock that is not the reader\'s (#451)', () => {
    const windhoek = { zone: 'Africa/Windhoek', label: 'CAT', note: "Times are the site's (CAT), 8 hours ahead of yours." }

    it('writes the window on that clock, with its letters', () => {
      const { container } = show(m2, { ...up, clock: windhoek })
      const line = container.querySelector('.sky-window')!.textContent!
      const { start, end } = up.tonight!
      expect(line).toBe(`${clockTime(start, { timeZone: 'Africa/Windhoek' })}–${clockTime(end, { timeZone: 'Africa/Windhoek' })} CAT · peak 47°`)
    })

    it('each time takes the letters in force at that time, on the night the clock changes', () => {
      // Los Angeles goes back at 09:00 UTC on 1 November 2026; the reader is in Phoenix.
      const zone = process.env.TZ
      process.env.TZ = 'America/Phoenix'
      try {
        const now = new Date('2026-11-01T02:00:00Z')
        const tonight = { ...up.tonight!, start: new Date('2026-11-01T05:00:00Z'), end: new Date('2026-11-01T11:00:00Z') }
        const { container } = show(m2, { ...up, now, tonight, clock: siteClock('America/Los_Angeles', now) })
        const la = { timeZone: 'America/Los_Angeles' }
        expect(container.querySelector('.sky-window')!.textContent).toBe(
          `${clockTime(tonight.start, la)} PDT–${clockTime(tonight.end, la)} PST · peak 47°`,
        )
      } finally {
        if (zone === undefined) delete process.env.TZ
        else process.env.TZ = zone
      }
    })

    it('outlines the month it is at the site, not here', () => {
      const cells = (thisMonth?: number) => [...show(m2, { ...up, thisMonth }).container.querySelectorAll('.sky-months span')].map((cell) => cell.classList.contains('now'))
      expect(cells(0).indexOf(true)).toBe(0)
      cleanup()
      expect(cells(6).indexOf(true)).toBe(6)
      cleanup()
      expect(cells().indexOf(true)).toBe(up.now.getMonth()) // not told: this device's month, as before
    })

    it('with a clock that is the reader\'s, is the card it was', () => {
      const plain = show(m2, up).container.innerHTML
      cleanup()
      expect(show(m2, { ...up, clock: { zone: undefined, label: null, note: null } }).container.innerHTML).toBe(plain)
    })
  })
})
