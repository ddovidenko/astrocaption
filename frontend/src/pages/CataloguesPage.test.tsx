// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, type CatalogueDetail, type CatalogueSummary, type ConfigOut, type HealthOut } from '../api'
import CataloguesPage from './CataloguesPage'
import { SKY_TICK_MS } from './catalogueSky'
import { andromeda, beehive, crab, m14, m2, omegaCen, orion, siteAt, siteConfig, THREE_SITES, ZURICH } from './catalogueTestData'
import { moonEvent, moonNight } from './moonTonight'
import { tonight } from '../sky'
import { healthFixture } from './healthTestData'

vi.mock('../api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api')>()
  return { ...real, api: { ...real.api, catalogues: vi.fn(), catalogue: vi.fn(), config: vi.fn() } }
})

beforeEach(() => {
  vi.mocked(api.config).mockResolvedValue(siteConfig()) // no site, as on a fresh install
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.mocked(api.catalogues).mockReset()
  vi.mocked(api.catalogue).mockReset()
  vi.mocked(api.config).mockReset()
  document.title = ''
})

const health = healthFixture

const tiles: CatalogueSummary[] = [
  { key: 'messier', title: 'Messier', photographed: 1, total: 2 },
  { key: 'caldwell', title: 'Caldwell', photographed: 0, total: 109 },
  { key: 'sharpless', title: 'Sharpless', photographed: 0, total: 313 },
  { key: 'barnard', title: 'Barnard', photographed: 0, total: 349 },
]
const messier: CatalogueDetail = { ...tiles[0]!, entries: [crab, m2] }
const caldwell: CatalogueDetail = { ...tiles[1]!, entries: [{ ...m2, designation: 'C 1', name: null }] }

function Where() {
  const { pathname, search } = useLocation()
  return <output data-testid="where">{pathname + search}</output>
}
const where = () => screen.getByTestId('where').textContent

function Go() {
  const navigate = useNavigate()
  return (
    <>
      <button onClick={() => navigate('/catalogues/messier')}>go messier</button>
      <button onClick={() => navigate('/catalogues/caldwell')}>go caldwell</button>
    </>
  )
}

function show(url: string, h: HealthOut = health()) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/catalogues/:key?" element={<CataloguesPage health={h} />} />
      </Routes>
      <Where />
    </MemoryRouter>,
  )
}

const tile = (name: string) => within('Catalogues').find((a) => a.textContent?.startsWith(name))!
const within = (label: string) => Array.from(screen.getByRole('navigation', { name: label }).querySelectorAll('a'))

describe('CataloguesPage', () => {
  it('shows the owner Messier first: four tiles, every entry, cards linked to the images list', async () => {
    vi.mocked(api.catalogues).mockResolvedValue(tiles)
    vi.mocked(api.catalogue).mockResolvedValue(messier)
    const { container } = show('/catalogues')
    expect(await screen.findByRole('heading', { name: 'Messier · 1 of 2' })).toBeTruthy()
    expect(api.catalogues).toHaveBeenCalledWith(true)
    expect(api.catalogue).toHaveBeenCalledWith('messier', true)
    expect(within('Catalogues')).toHaveLength(4)
    expect(tile('Messier').getAttribute('aria-current')).toBe('page')
    expect(tile('Messier').textContent).toBe('Messier 50% complete 1 of 2')
    expect((tile('Messier').querySelector('.bar > span') as HTMLElement).style.width).toBe('50%')
    expect(tile('Caldwell').getAttribute('aria-current')).toBeNull()
    expect(tile('Caldwell').getAttribute('href')).toBe('/catalogues/caldwell')
    expect(screen.getByRole('link', { name: /Crab Nebula/ }).getAttribute('href')).toBe('/?entry=messier%3AM+1')
    expect(container.querySelectorAll('.catalogue-entry')).toHaveLength(2)
    expect(container.querySelectorAll('.catalogue-entry.gap')).toHaveLength(1)
    await waitFor(() => expect(document.title).toBe('Messier catalogue · Sky'))
  })

  it('the Show chips live in the URL, filter the grid and travel with the tiles', async () => {
    vi.mocked(api.catalogues).mockResolvedValue(tiles)
    vi.mocked(api.catalogue).mockResolvedValue(messier)
    const { container } = show('/catalogues/messier')
    await screen.findByRole('heading', { name: /Messier/ })
    const chips = screen.getByRole('group', { name: 'Show' })
    expect(chips.querySelector('[aria-pressed="true"]')?.textContent).toBe('All')
    fireEvent.click(screen.getByRole('button', { name: 'Missing' }))
    expect(where()).toBe('/catalogues/messier?show=missing')
    expect(container.querySelectorAll('.catalogue-entry')).toHaveLength(1)
    expect(container.querySelectorAll('.catalogue-entry.gap')).toHaveLength(1)
    expect(tile('Caldwell').getAttribute('href')).toBe('/catalogues/caldwell?show=missing')
    fireEvent.click(screen.getByRole('button', { name: 'Photographed' }))
    expect(where()).toBe('/catalogues/messier?show=photographed')
    expect(container.querySelectorAll('.catalogue-entry.gap')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'All' }))
    expect(where()).toBe('/catalogues/messier')
    expect(container.querySelectorAll('.catalogue-entry')).toHaveLength(2)
  })

  it('reads an unknown show value as All, and says so when a choice leaves nothing', async () => {
    vi.mocked(api.catalogues).mockResolvedValue(tiles)
    vi.mocked(api.catalogue).mockResolvedValue({ ...messier, entries: [crab] })
    const { container } = show('/catalogues/messier?show=zzz')
    await screen.findByRole('heading', { name: /Messier/ })
    expect(container.querySelectorAll('.catalogue-entry')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Missing' }))
    expect(screen.getByText('Every entry is photographed.')).toBeTruthy()
  })

  it('a visitor gets the public routes, no gaps, no chips and no totals when both are hidden', async () => {
    vi.mocked(api.catalogues).mockResolvedValue(tiles.map((t) => ({ ...t, total: null })))
    vi.mocked(api.catalogue).mockResolvedValue({
      ...messier,
      total: null,
      entries: [{ ...crab, image: { ...crab.image!, thumb_url: '/api/gallery/img-1/files/thumb' } }],
      show_missing: false,
      show_completion: false,
    })
    show('/catalogues?show=missing', health({ authenticated: false }))
    expect(await screen.findByRole('heading', { name: 'Messier · 1 photographed' })).toBeTruthy()
    expect(api.catalogues).toHaveBeenCalledWith(false)
    expect(api.catalogue).toHaveBeenCalledWith('messier', false)
    expect(screen.queryByRole('group', { name: 'Show' })).toBeNull()
    expect(tile('Messier').textContent).toBe('Messier 1 photographed')
    // Without chips the URL's choice does not apply: the photographed card is there.
    expect(screen.getByRole('link', { name: /Crab Nebula/ }).getAttribute('href')).toBe('/gallery?entry=messier%3AM+1')
  })

  it('a visitor sees the chips and the gaps when the owner shows missing entries', async () => {
    vi.mocked(api.catalogues).mockResolvedValue(tiles)
    vi.mocked(api.catalogue).mockResolvedValue({ ...messier, show_missing: true, show_completion: true })
    const { container } = show('/catalogues', health({ authenticated: false }))
    await screen.findByRole('heading', { name: 'Messier · 1 of 2' })
    expect(screen.getByRole('group', { name: 'Show' })).toBeTruthy()
    expect(container.querySelectorAll('.catalogue-entry.gap')).toHaveLength(1)
  })

  it('tells a visitor when nothing is photographed yet', async () => {
    vi.mocked(api.catalogues).mockResolvedValue(tiles)
    vi.mocked(api.catalogue).mockResolvedValue({ ...messier, photographed: 0, entries: [], show_missing: false, show_completion: true })
    show('/catalogues', health({ authenticated: false }))
    expect(await screen.findByText('Nothing photographed yet.')).toBeTruthy()
  })

  it('never calls the API for a visitor while the gallery is off, and still serves the owner', async () => {
    show('/catalogues', health({ authenticated: false, public_gallery_enabled: false }))
    expect(screen.getByText('Nothing to see here yet.')).toBeTruthy()
    expect(api.catalogues).not.toHaveBeenCalled()
    expect(api.catalogue).not.toHaveBeenCalled()
    cleanup()
    vi.mocked(api.catalogues).mockResolvedValue(tiles)
    vi.mocked(api.catalogue).mockResolvedValue(messier)
    show('/catalogues', health({ public_gallery_enabled: false }))
    expect(await screen.findByRole('heading', { name: /Messier/ })).toBeTruthy()
  })

  it('sends an unknown catalogue back to the first one', async () => {
    vi.mocked(api.catalogues).mockResolvedValue(tiles)
    vi.mocked(api.catalogue).mockResolvedValue(messier)
    show('/catalogues/nope')
    await screen.findByRole('heading', { name: /Messier/ })
    expect(where()).toBe('/catalogues')
    expect(api.catalogue).toHaveBeenCalledTimes(1)
    expect(api.catalogue).toHaveBeenCalledWith('messier', true)
  })

  it('shows a failed load in plain words and loads again on Try again', async () => {
    vi.mocked(api.catalogues).mockResolvedValue(tiles)
    vi.mocked(api.catalogue).mockRejectedValueOnce(new ApiError(500, 'The server could not answer.')).mockResolvedValue(messier)
    show('/catalogues')
    expect(await screen.findByText(/The server could not answer\./)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: /Messier/ })).toBeTruthy()
    expect(screen.queryByText(/The server could not answer\./)).toBeNull()
  })

  it('a failure does not outlive a later good load of the same catalogue', async () => {
    vi.mocked(api.catalogues).mockResolvedValue(tiles)
    let failCaldwell = true
    vi.mocked(api.catalogue).mockImplementation((key) => {
      if (key === 'messier') return Promise.resolve(messier)
      if (failCaldwell) return Promise.reject(new ApiError(500, 'The server could not answer.'))
      return Promise.resolve(caldwell)
    })
    const view = render(
      <MemoryRouter initialEntries={['/catalogues/caldwell']}>
        <Routes>
          <Route path="/catalogues/:key?" element={<CataloguesPage health={health()} />} />
        </Routes>
        <Go />
      </MemoryRouter>,
    )
    await screen.findByText(/The server could not answer\./)
    failCaldwell = false
    fireEvent.click(view.getByRole('button', { name: 'go messier' }))
    await screen.findByRole('heading', { name: /Messier/ })
    fireEvent.click(tile('Caldwell'))
    expect(await screen.findByRole('heading', { name: /Caldwell/ })).toBeTruthy()
    expect(screen.queryByText(/The server could not answer\./)).toBeNull()
  })

  it('leaves a lost session to the shell instead of printing the 401', async () => {
    vi.mocked(api.catalogues).mockRejectedValue(new ApiError(401, 'Sign in to continue.', true))
    vi.mocked(api.catalogue).mockRejectedValue(new ApiError(401, 'Sign in to continue.', true))
    show('/catalogues')
    await waitFor(() => expect(api.catalogue).toHaveBeenCalled())
    await act(async () => {})
    expect(screen.queryByText(/Sign in to continue/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('a late answer for the catalogue just left never paints the grid', async () => {
    vi.mocked(api.catalogues).mockResolvedValue(tiles)
    let answerMessier: (d: CatalogueDetail) => void = () => {}
    vi.mocked(api.catalogue).mockImplementation((key) =>
      key === 'messier' ? new Promise((resolve) => (answerMessier = resolve)) : Promise.resolve(caldwell),
    )
    show('/catalogues/messier')
    await waitFor(() => expect(within('Catalogues')).toHaveLength(4))
    fireEvent.click(tile('Caldwell'))
    expect(await screen.findByRole('heading', { name: /Caldwell/ })).toBeTruthy()
    await act(async () => answerMessier(messier))
    expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('Caldwell')
    expect(screen.queryByText(/Crab Nebula/)).toBeNull()
  })

  it('does not show the previous catalogue while the next one loads', async () => {
    vi.mocked(api.catalogues).mockResolvedValue(tiles)
    vi.mocked(api.catalogue).mockImplementation((key) => (key === 'messier' ? Promise.resolve(messier) : new Promise(() => {})))
    show('/catalogues/messier')
    await screen.findByRole('heading', { name: /Messier/ })
    fireEvent.click(tile('Caldwell'))
    await waitFor(() => expect(screen.queryByText(/Crab Nebula/)).toBeNull())
    expect(screen.getByText('Loading…')).toBeTruthy()
  })

  describe("the sky from the owner's site (#444)", () => {
    // M 42 photographed and M 31 missing both qualify on this night from Zurich; M 14, missing, is
    // a summer object; ω Centauri, missing, never gets to 30° there.
    const sky: CatalogueDetail = { ...tiles[0]!, photographed: 1, total: 4, entries: [orion, andromeda, m14, omegaCen] }
    const NIGHT = new Date('2026-12-27T21:00:00Z')
    const card = (designation: string) =>
      [...document.querySelectorAll('.catalogue-entry')].find((el) => el.querySelector('.designation')?.textContent === designation) ?? null
    const shown = () => [...document.querySelectorAll('.catalogue-entry .designation')].map((el) => el.textContent)
    const chip = () => screen.queryByRole('button', { name: 'Tonight' })

    /** The page at a fixed instant, with a clock the test can move. Promises and waitFor run as ever. */
    async function open(url: string, config = siteConfig(ZURICH), h: HealthOut = health()) {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NIGHT })
      vi.mocked(api.catalogues).mockResolvedValue(tiles)
      vi.mocked(api.catalogue).mockResolvedValue(sky)
      vi.mocked(api.config).mockResolvedValue(config)
      const view = show(url, h)
      await screen.findByRole('heading', { name: /Messier/ })
      return view
    }

    it('signed out: the config is never read and the page is unchanged', async () => {
      vi.mocked(api.catalogues).mockResolvedValue(tiles)
      vi.mocked(api.catalogue).mockResolvedValue({ ...sky, show_missing: true, show_completion: true })
      const { container } = show('/catalogues?tonight=1', health({ authenticated: false }))
      await screen.findByRole('heading', { name: /Messier/ })
      expect(api.config).not.toHaveBeenCalled()
      expect(chip()).toBeNull()
      expect(container.querySelector('.sky-months, .sky-never, .tonight-pill, .up-tonight')).toBeNull()
      expect(shown()).toEqual(['M 42', 'M 31', 'M 14', 'C 80'])
    })

    it('signed in with no site: no chip, no sky lines', async () => {
      const { container } = await open('/catalogues', siteConfig())
      await waitFor(() => expect(api.config).toHaveBeenCalledOnce())
      expect(chip()).toBeNull()
      expect(container.querySelector('.sky-months, .sky-never, .tonight-pill, .up-tonight')).toBeNull()
    })

    it('signed in with a site: qualifying cards have the pill, every card its months', async () => {
      const { container } = await open('/catalogues')
      await waitFor(() => expect(container.querySelectorAll('.sky-months')).toHaveLength(3))
      expect(card('M 42')!.querySelector('.tonight-pill')).toBeTruthy()
      expect(card('M 42')!.querySelector('.sky-window')!.textContent).toMatch(/^now–.+ · peak 37°$/)
      expect(card('M 31')!.querySelector('.tonight-pill')).toBeTruthy()
      expect(card('M 14')!.querySelector('.tonight-pill, .sky-window, .sky-path')).toBeNull()
      expect(card('M 14')!.querySelector('.sky-months')).toBeTruthy()
      expect(card('C 80')!.querySelector('.sky-never')!.textContent).toBe('Never above 30° from here')
      expect(card('C 80')!.querySelector('.sky-months')).toBeNull()
      // This month, December, is the one outlined.
      expect([...card('M 42')!.querySelectorAll('.sky-months span')].findIndex((c) => c.classList.contains('now'))).toBe(11)
    })

    it('the Tonight chip sits after Missing, narrows the grid and is kept in the URL', async () => {
      await open('/catalogues/messier')
      await waitFor(() => expect(chip()).toBeTruthy())
      const group = screen.getByRole('group', { name: 'Show' })
      expect([...group.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['All', 'Photographed', 'Missing', 'Tonight'])
      expect(chip()!.getAttribute('aria-pressed')).toBe('false')
      fireEvent.click(chip()!)
      expect(where()).toBe('/catalogues/messier?tonight=1')
      expect(chip()!.getAttribute('aria-pressed')).toBe('true')
      expect(shown()).toEqual(['M 42', 'M 31'])
      // All stays pressed: Tonight narrows it, it does not replace it.
      expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true')
      fireEvent.click(chip()!)
      expect(where()).toBe('/catalogues/messier')
      expect(shown()).toEqual(['M 42', 'M 31', 'M 14', 'C 80'])
    })

    it('Tonight combines with Missing and with Photographed', async () => {
      await open('/catalogues/messier?show=missing&tonight=1')
      await waitFor(() => expect(shown()).toEqual(['M 31']))
      fireEvent.click(screen.getByRole('button', { name: 'Photographed' }))
      expect(where()).toBe('/catalogues/messier?show=photographed&tonight=1')
      expect(shown()).toEqual(['M 42'])
      fireEvent.click(screen.getByRole('button', { name: 'All' }))
      expect(where()).toBe('/catalogues/messier?tonight=1')
    })

    it('says "Nothing qualifies tonight." when the choice leaves nothing', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NIGHT })
      vi.mocked(api.catalogues).mockResolvedValue(tiles)
      vi.mocked(api.catalogue).mockResolvedValue({ ...sky, entries: [{ ...orion, ra: omegaCen.ra, dec: omegaCen.dec }, m14] })
      vi.mocked(api.config).mockResolvedValue(siteConfig(ZURICH))
      show('/catalogues/messier?show=photographed&tonight=1')
      expect(await screen.findByText('Nothing qualifies tonight.')).toBeTruthy()
      expect(shown()).toEqual([])
    })

    it('a catalogue tile keeps the Tonight choice', async () => {
      await open('/catalogues/messier?show=missing&tonight=1')
      await waitFor(() => expect(tile('Caldwell').getAttribute('href')).toBe('/catalogues/caldwell?show=missing&tonight=1'))
      fireEvent.click(screen.getByRole('button', { name: 'All' }))
      expect(tile('Caldwell').getAttribute('href')).toBe('/catalogues/caldwell?tonight=1')
    })

    it('the tiles keep the Tonight choice while a catalogue is still loading', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NIGHT })
      vi.mocked(api.catalogues).mockResolvedValue(tiles)
      vi.mocked(api.catalogue).mockReturnValue(new Promise(() => {})) // never answers
      vi.mocked(api.config).mockResolvedValue(siteConfig(ZURICH))
      show('/catalogues/messier?show=missing&tonight=1')
      await screen.findByRole('navigation', { name: 'Catalogues' })
      await waitFor(() => expect(api.config).toHaveBeenCalled())
      expect(screen.getByText('Loading…')).toBeTruthy()
      expect(tile('Sharpless').getAttribute('href')).toBe('/catalogues/sharpless?show=missing&tonight=1')
    })

    it('the tiles keep the Tonight choice before the settings have answered', async () => {
      vi.mocked(api.catalogues).mockResolvedValue(tiles)
      vi.mocked(api.catalogue).mockResolvedValue(sky)
      vi.mocked(api.config).mockReturnValue(new Promise(() => {}))
      show('/catalogues/messier?tonight=1')
      await screen.findByRole('heading', { name: /Messier/ })
      expect(tile('Caldwell').getAttribute('href')).toBe('/catalogues/caldwell?tonight=1')
    })

    it('the tiles carry the choices in a browser whose URLSearchParams has no size', async () => {
      const size = Object.getOwnPropertyDescriptor(URLSearchParams.prototype, 'size')!
      Object.defineProperty(URLSearchParams.prototype, 'size', { configurable: true, get: () => undefined })
      try {
        await open('/catalogues/messier?show=missing&tonight=1')
        await waitFor(() => expect(tile('Caldwell').getAttribute('href')).toBe('/catalogues/caldwell?show=missing&tonight=1'))
      } finally {
        Object.defineProperty(URLSearchParams.prototype, 'size', size)
      }
    })

    it('?tonight=1 without a site filters nothing and is left alone', async () => {
      await open('/catalogues/messier?tonight=1', siteConfig())
      await waitFor(() => expect(api.config).toHaveBeenCalled())
      expect(shown()).toEqual(['M 42', 'M 31', 'M 14', 'C 80'])
      expect(where()).toBe('/catalogues/messier?tonight=1')
      expect(tile('Caldwell').getAttribute('href')).toBe('/catalogues/caldwell')
    })

    describe('the Moon (#458)', () => {
      const moonLineText = () => document.querySelector('.moon-line')?.textContent ?? null
      const pillOf = (designation: string) => card(designation)?.querySelector('.moon-pill')?.textContent ?? null
      const withBeehive = { ...sky, entries: [...sky.entries, beehive] }
      const at = (now: Date, detail: CatalogueDetail, config: ConfigOut) => {
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now })
        vi.mocked(api.catalogues).mockResolvedValue(tiles)
        vi.mocked(api.catalogue).mockResolvedValue(detail)
        vi.mocked(api.config).mockResolvedValue(config)
      }

      it('says once what the Moon is doing tonight, and marks the entries it is near', async () => {
        at(NIGHT, withBeehive, siteConfig(ZURICH))
        show('/catalogues/messier')
        await waitFor(() => expect(card('M 44')).toBeTruthy())
        // A region a screen reader is told of when it changes, as on a change of site (#501).
        expect(document.querySelector('.moon-line')!.getAttribute('aria-live')).toBe('polite')
        // From Zurich the Moon, 78 % lit over what is left of the night, is up until after dawn.
        await waitFor(() => expect(moonLineText()).toBe('Moon 78% lit, waning · up until dawn · new in 11 days · full in 25 days'))
        expect(pillOf('M 44')).toMatch(/^Moon \d+° away$/)
        expect(pillOf('M 42')).toBeNull() // 69° away
        expect(pillOf('M 31')).toBeNull()
      })

      it('draws the Moon before the words, and a press on the line adds how long since the last new and full', async () => {
        at(NIGHT, withBeehive, siteConfig(ZURICH))
        show('/catalogues/messier')
        const line = await screen.findByRole('button', { name: /^Moon 78% lit, waning/ })
        // Waning, from the north: lit on the left; 78 % of the disc, not all of it.
        expect(line.querySelector('.moon-glyph-lit')!.getAttribute('transform')).toBe('translate(20 0) scale(-1 1)')
        expect(line.querySelector('.moon-glyph-lit')!.getAttribute('d')).toMatch(/^M10 1 A9 9 0 0 1 10 19 A(4\.[5-9]|5\.[0-4]) 9 0 0 1 10 1 Z$/)
        expect(line.getAttribute('aria-expanded')).toBe('false')
        expect(line.getAttribute('title')).toBe('Full 4 days ago · New 19 days ago') // on hover, for a mouse
        expect(document.querySelector('.moon-since')).toBeNull()
        fireEvent.click(line)
        expect(line.getAttribute('aria-expanded')).toBe('true')
        expect(line.hasAttribute('title')).toBe(false) // on the page now: not said twice
        expect(document.querySelector('.moon-since')!.textContent).toBe('Full 4 days ago · New 19 days ago')
        // Read as text, the two parts are apart.
        expect(moonLineText()).toBe('Moon 78% lit, waning · up until dawn · new in 11 days · full in 25 days Full 4 days ago · New 19 days ago')
        fireEvent.click(line)
        expect(document.querySelector('.moon-since')).toBeNull()
      })

      it('the phase is tonight\'s, as the percentage is: a full Moon that falls in the coming night is today\'s', async () => {
        // Sydney, five in the morning of 22 January 2027: the Moon is full at 23:10 that
        // evening, 18 hours off and inside tonight's dark stretch.
        at(new Date('2027-01-21T18:00:00Z'), sky, siteConfig(siteAt(-33.87, 151.21)))
        show('/catalogues/messier')
        await waitFor(() => expect(moonLineText()).toMatch(/^Moon 100% lit, full · /))
        // Read at now it said "waxing … full in 1 day", of the Moon that is full tonight.
        expect(moonLineText()).not.toContain('waxing')
        expect(moonLineText()).not.toContain('full in 1 day')
      })

      it('from a southern site the drawn Moon is lit on the other side', async () => {
        at(NIGHT, withBeehive, siteConfig(siteAt(-23.24, 16.36)))
        show('/catalogues/messier')
        const line = await screen.findByRole('button', { name: /^Moon \d+% lit, waning/ })
        expect(line.querySelector('.moon-glyph-lit')!.getAttribute('transform')).toBeNull()
      })

      it('changes nothing about Tonight: the same entries, with or without the Moon near them', async () => {
        at(NIGHT, withBeehive, siteConfig(ZURICH))
        show('/catalogues/messier?tonight=1')
        await waitFor(() => expect(shown()).toEqual(['M 42', 'M 31', 'M 44']))
      })

      it('with no site saved there is no Moon on the page', async () => {
        await open('/catalogues/messier', siteConfig())
        await waitFor(() => expect(card('M 42')).toBeTruthy())
        expect(document.querySelector('.moon-line, .moon-pill')).toBeNull()
      })

      it('signed out there is no Moon on the page', async () => {
        vi.mocked(api.catalogues).mockResolvedValue(tiles)
        vi.mocked(api.catalogue).mockResolvedValue({ ...withBeehive, show_missing: true, show_completion: true })
        show('/catalogues/messier', health({ authenticated: false }))
        await screen.findByRole('heading', { name: /Messier/ })
        expect(document.querySelector('.moon-line, .moon-pill')).toBeNull()
      })

      it('where the sky does not get dark, the line is the percentage alone', async () => {
        at(new Date('2026-06-21T22:30:00Z'), sky, siteConfig(siteAt(69.65, 18.96)))
        show('/catalogues/messier')
        await waitFor(() => expect(moonLineText()).toMatch(/^Moon \d+% lit, (waxing|waning|new|full) · (new|full) (today|in \d+ days?) · (new|full) (today|in \d+ days?)$/))
        expect(document.querySelector('.moon-pill')).toBeNull()
      })

      it('for a site on another clock, a rise or set is on that clock, with its letters', async () => {
        const zone = process.env.TZ
        process.env.TZ = 'America/Chicago'
        try {
          // The first evening from the tests' own on which the Moon rises or sets in Namibia's night.
          const namibia = { latitude: -23.24, longitude: 16.36 }
          let when = NIGHT
          let kind: string | undefined
          for (let day = 0; day < 30 && kind !== 'sets' && kind !== 'rises'; day += 1) {
            when = new Date(NIGHT.getTime() + day * 86_400_000)
            kind = moonEvent(moonNight(namibia, tonight(namibia, when), when))?.kind
          }
          expect(['sets', 'rises']).toContain(kind)
          at(when, sky, siteConfig(THREE_SITES))
          show('/catalogues/messier?site=namibia')
          await waitFor(() => expect(moonLineText()).toMatch(/^Moon \d+% lit, \w+ · (sets|rises) [^·]+ CAT · /))
        } finally {
          if (zone === undefined) delete process.env.TZ
          else process.env.TZ = zone
        }
      })
    })

    describe('planning for one of several sites (#451)', () => {
      const zone = process.env.TZ
      beforeEach(() => {
        process.env.TZ = 'America/Chicago' // the reader's clock: Namibia's is 8 hours ahead of it
      })
      afterEach(() => {
        if (zone === undefined) delete process.env.TZ
        else process.env.TZ = zone
      })
      const three = siteConfig(THREE_SITES)
      const picker = () => screen.queryByLabelText('Planning for') as HTMLSelectElement | null
      const line = () => document.querySelector('.planning')
      const AHEAD = "Times are the site's (CAT), 8 hours ahead of yours."
      const windowOf = (designation: string) => card(designation)?.querySelector('.sky-window')?.textContent ?? null

      it('with one site there is no picker, and the page is what it was', async () => {
        await open('/catalogues/messier')
        expect(picker()).toBeNull()
        expect(line()).toBeNull()
      })

      it('one site on a clock that is not the reader\'s still says whose clock, without a picker', async () => {
        await open('/catalogues/messier', siteConfig(siteAt(-23.24, 16.36, 'Africa/Windhoek')))
        expect(picker()).toBeNull()
        expect(line()!.textContent).toBe(AHEAD)
        expect(windowOf('M 42')).toMatch(/ CAT · peak \d+°$/)
      })

      it('one site whose zone this browser does not know says that its times are on this clock', async () => {
        await open('/catalogues/messier', siteConfig(siteAt(-23.24, 16.36, 'Mars/Olympus')))
        expect(picker()).toBeNull()
        expect(line()!.textContent).toBe("This browser does not know the site's time zone; times are on your clock.")
      })

      it('the sentence has a place in the page before it has anything to say, so that it is heard', async () => {
        await open('/catalogues/messier', three)
        const note = line()!.querySelector('.planning-note')!
        expect(note.getAttribute('aria-live')).toBe('polite')
        expect(note.textContent).toBe('')
        fireEvent.change(picker()!, { target: { value: 'namibia' } })
        expect(line()!.querySelector('.planning-note')).toBe(note)
        expect(note.textContent).toBe(AHEAD)
      })

      it.each([
        ['?site=namibia', 'The site in the address is not applied: your settings could not be read.'],
        ['?site=namibia&tonight=1', 'Tonight and the site in the address are not applied: your settings could not be read.'],
      ])('with the settings out of reach, %s is said not to be applied, and can be tried again', async (query, words) => {
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NIGHT })
        vi.mocked(api.catalogues).mockResolvedValue(tiles)
        vi.mocked(api.catalogue).mockResolvedValue(sky)
        vi.mocked(api.config).mockRejectedValueOnce(new ApiError(500, 'no')).mockResolvedValue(three)
        show(`/catalogues/messier${query}`)
        const said = await screen.findByText((_text, el) => el?.tagName === 'P' && (el.textContent ?? '').startsWith(words))
        expect(picker()).toBeNull()
        fireEvent.click(said.querySelector('button')!)
        await waitFor(() => expect(picker()?.value).toBe('namibia'))
        expect(screen.queryByText(/not applied/)).toBeNull()
      })

      it('choosing a site reads the clock: the night worked out for it is not hours old (#451)', async () => {
        await open('/catalogues/messier?tonight=1&site=namibia', three)
        await waitFor(() => expect(picker()?.value).toBe('namibia'))
        // Four hours pass with no tick (a tab that was in the background): at home M 42 has set
        // past the rule by now, and the page must not answer from the hour it was opened at.
        vi.setSystemTime(new Date(NIGHT.getTime() + 4 * 60 * 60_000))
        fireEvent.change(picker()!, { target: { value: 'home' } })
        await waitFor(() => expect(picker()?.value).toBe('home'))
        expect(shown()).not.toContain('M 42')
      })

      it('a retry that brings back a site the address asked for hands the focus to the picker (#485)', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NIGHT })
        vi.mocked(api.catalogues).mockResolvedValue(tiles)
        vi.mocked(api.catalogue).mockResolvedValue(sky)
        vi.mocked(api.config).mockRejectedValueOnce(new ApiError(500, 'no')).mockResolvedValue(three)
        show('/catalogues/messier?site=namibia')
        const again = await screen.findByRole('button', { name: 'Try again' })
        again.focus()
        fireEvent.click(again)
        await waitFor(() => expect(picker()?.value).toBe('namibia'))
        expect(document.activeElement).toBe(picker())
      })

      it('with Tonight asked for as well, the focus goes to the Tonight chip (#485)', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NIGHT })
        vi.mocked(api.catalogues).mockResolvedValue(tiles)
        vi.mocked(api.catalogue).mockResolvedValue(sky)
        vi.mocked(api.config).mockRejectedValueOnce(new ApiError(500, 'no')).mockResolvedValue(three)
        show('/catalogues/messier?site=namibia&tonight=1')
        const again = await screen.findByRole('button', { name: 'Try again' })
        again.focus()
        fireEvent.click(again)
        await waitFor(() => expect(picker()?.value).toBe('namibia'))
        expect(document.activeElement).toBe(chip())
      })

      it('with several, lists them in their order on a line of its own, the default chosen', async () => {
        await open('/catalogues/messier', three)
        expect([...picker()!.options].map((o) => [o.value, o.textContent])).toEqual([
          ['home', 'Home'],
          ['namibia', 'Namibia'],
          ['dark-site', 'Dark site'],
        ])
        expect(picker()!.value).toBe('home')
        expect(line()!.textContent!.startsWith('Planning for')).toBe(true)
        expect(line()!.textContent).not.toContain('Times are')
        expect(where()).toBe('/catalogues/messier')
        // Home has no zone: its times are this device's, bare, and nothing is said of clocks.
        expect(windowOf('M 42')).toMatch(/^\S.*–\S+( [AP]M)? · peak \d+°$/)
      })

      it('choosing a site puts it in the address, says whose clock, and plans for that sky', async () => {
        await open('/catalogues/messier', three)
        // ω Centauri never gets to 30° from Zurich.
        expect(card('C 80')!.querySelector('.sky-months')).toBeNull()
        fireEvent.change(picker()!, { target: { value: 'namibia' } })
        expect(where()).toBe('/catalogues/messier?site=namibia')
        expect(picker()!.value).toBe('namibia')
        expect(line()!.textContent).toContain(AHEAD)
        // From 23° south it does, and has its months; M 42's window is on Namibia's clock.
        expect(card('C 80')!.querySelector('.sky-months')).toBeTruthy()
        expect(windowOf('M 42')).toMatch(/ CAT · peak \d+°$/)
        // The default again is the address without the parameter.
        fireEvent.change(picker()!, { target: { value: 'home' } })
        expect(where()).toBe('/catalogues/messier')
        expect(line()!.textContent).not.toContain('Times are')
        expect(windowOf('M 42')).not.toContain('CAT')
      })

      it('a choice in the address is kept with the other two, and travels with the tiles', async () => {
        await open('/catalogues/messier?show=missing&site=namibia&tonight=1', three)
        expect(picker()!.value).toBe('namibia')
        expect(chip()!.getAttribute('aria-pressed')).toBe('true')
        expect(shown()).not.toContain('M 42') // photographed: Missing still applies
        const href = new URL(tile('Caldwell').getAttribute('href')!, 'http://x')
        expect(href.pathname).toBe('/catalogues/caldwell')
        expect(Object.fromEntries(href.searchParams)).toEqual({ show: 'missing', site: 'namibia', tonight: '1' })
        // A chip keeps the site; the site keeps the chips.
        fireEvent.click(chip()!)
        expect(where()).toBe('/catalogues/messier?show=missing&site=namibia')
      })

      it('an empty site in the address is no site asked for', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NIGHT })
        vi.mocked(api.catalogues).mockResolvedValue(tiles)
        vi.mocked(api.catalogue).mockResolvedValue(sky)
        vi.mocked(api.config).mockRejectedValue(new ApiError(500, 'no'))
        show('/catalogues/messier?site=')
        await screen.findByRole('heading', { name: /Messier/ })
        await waitFor(() => expect(api.config).toHaveBeenCalled())
        expect(screen.queryByText(/not applied/)).toBeNull()
        expect(tile('Caldwell').getAttribute('href')).toBe('/catalogues/caldwell')
      })

      it('an id that names no site is the default, and is left in the address as it came', async () => {
        await open('/catalogues/messier?site=gone', three)
        expect(picker()!.value).toBe('home')
        expect(where()).toBe('/catalogues/messier?site=gone')
        expect(line()!.textContent).not.toContain('Times are')
      })

      it('a site whose clock reads the same as this one today has no letters and no sentence', async () => {
        await open('/catalogues/messier?site=dark-site', three)
        expect(picker()!.value).toBe('dark-site')
        expect(line()!.textContent).not.toContain('Times are')
        expect(windowOf('M 42')).toMatch(/^\S.*–\S+( [AP]M)? · peak \d+°$/)
      })

      it('a site whose zone this browser does not know is read on this clock, and says so', async () => {
        const odd = siteConfig({ ...THREE_SITES, observer_sites: THREE_SITES.observer_sites.map((site) => (site.id === 'namibia' ? { ...site, time_zone: 'Mars/Olympus' } : site)) })
        await open('/catalogues/messier?site=namibia', odd)
        expect(line()!.textContent).toContain("This browser does not know the site's time zone; times are on your clock.")
        expect(windowOf('M 42')).toMatch(/^\S.*–\S+( [AP]M)? · peak \d+°$/)
      })

      it('the month and the year are the site\'s: across the date line it is already January', async () => {
        const auckland = siteConfig({
          observer_sites: [...THREE_SITES.observer_sites, { id: 'nz', name: 'Auckland', latitude: -36.85, longitude: 174.76, time_zone: 'Pacific/Auckland' }],
          observer_default_site: 'home',
        })
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date('2026-12-31T23:30:00Z') })
        vi.mocked(api.catalogues).mockResolvedValue(tiles)
        vi.mocked(api.catalogue).mockResolvedValue(sky)
        vi.mocked(api.config).mockResolvedValue(auckland)
        show('/catalogues/messier?site=nz')
        await screen.findByRole('heading', { name: /Messier/ })
        await waitFor(() => expect(card('M 42')!.querySelector('.sky-months')).toBeTruthy())
        const outlined = (designation: string) => [...card(designation)!.querySelectorAll('.sky-months span')].findIndex((cell) => cell.classList.contains('now'))
        expect(outlined('M 42')).toBe(0)
        // Here, in Chicago, it is still December: the default site, on this clock, says so.
        fireEvent.change(picker()!, { target: { value: 'home' } })
        expect(outlined('M 42')).toBe(11)
      })

      it('a visitor has no picker, whatever the address says, and the settings are never read', async () => {
        vi.mocked(api.catalogues).mockResolvedValue(tiles)
        vi.mocked(api.catalogue).mockResolvedValue({ ...sky, show_missing: true, show_completion: true })
        vi.mocked(api.config).mockResolvedValue(three)
        show('/catalogues/messier?site=namibia', health({ authenticated: false }))
        await screen.findByRole('heading', { name: /Messier/ })
        expect(picker()).toBeNull()
        expect(line()).toBeNull()
        expect(api.config).not.toHaveBeenCalled()
      })
    })

    it('a failed config read leaves the grid as it is, with no error', async () => {
      vi.mocked(api.catalogues).mockResolvedValue(tiles)
      vi.mocked(api.catalogue).mockResolvedValue(sky)
      vi.mocked(api.config).mockRejectedValue(new ApiError(500, 'The settings could not be read.'))
      const { container } = show('/catalogues/messier')
      await screen.findByRole('heading', { name: /Messier/ })
      await waitFor(() => expect(api.config).toHaveBeenCalled())
      expect(shown()).toEqual(['M 42', 'M 31', 'M 14', 'C 80'])
      expect(container.querySelector('.error')).toBeNull()
      expect(screen.queryByText('The settings could not be read.')).toBeNull()
      expect(chip()).toBeNull()
    })

    it('a failed config read under ?tonight=1 says the filter is off, once the grid is there', async () => {
      vi.mocked(api.catalogues).mockResolvedValue(tiles)
      vi.mocked(api.catalogue).mockResolvedValue(sky)
      vi.mocked(api.config).mockRejectedValue(new ApiError(500, 'The settings could not be read.'))
      const { container } = show('/catalogues/messier?show=missing&tonight=1')
      expect(await screen.findByText(/^Tonight is not applied: your settings could not be read\./)).toBeTruthy()
      expect(shown()).toEqual(['M 31', 'M 14', 'C 80']) // Missing still applies; Tonight does not
      expect(container.querySelector('.error')).toBeNull()
      expect(where()).toBe('/catalogues/messier?show=missing&tonight=1')
    })

    it('that line has a Try again of its own, which reads the settings again and nothing else (#453)', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NIGHT })
      vi.mocked(api.catalogues).mockResolvedValue(tiles)
      vi.mocked(api.catalogue).mockResolvedValue(sky)
      let fail: (err: unknown) => void = () => {}
      vi.mocked(api.config)
        .mockRejectedValueOnce(new ApiError(500, 'no'))
        .mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
        .mockResolvedValue(siteConfig(ZURICH))
      show('/catalogues/messier?tonight=1')
      const line = await screen.findByText(/^Tonight is not applied/)
      expect(line.textContent).toBe('Tonight is not applied: your settings could not be read. Try again')
      const again = line.querySelector('button')!
      again.focus()
      fireEvent.click(again)
      await waitFor(() => expect(api.config).toHaveBeenCalledTimes(2))
      // While the settings are read the line stays, and the button with it: it keeps the
      // focus, says what it is doing, and a second press asks nothing more.
      expect(line.isConnected).toBe(true)
      expect(again.isConnected).toBe(true)
      expect(document.activeElement).toBe(again)
      expect(again.textContent).toBe('Trying again…')
      expect(again.getAttribute('aria-disabled')).toBe('true')
      expect(again.disabled).toBe(false) // never disabled: that would drop the focus (#389)
      fireEvent.click(again)
      expect(api.config).toHaveBeenCalledTimes(2)
      // Still out of reach: the same button can be pressed again, the focus still on it.
      await act(async () => fail(new ApiError(500, 'no')))
      expect(again.isConnected).toBe(true)
      expect(document.activeElement).toBe(again)
      expect(again.textContent).toBe('Try again')
      expect(again.getAttribute('aria-disabled')).toBe('false')
      expect([line.getAttribute('aria-live'), line.getAttribute('aria-atomic')]).toEqual(['polite', 'true'])
      fireEvent.click(again)
      await waitFor(() => expect(shown()).toEqual(['M 42', 'M 31'])) // Tonight applies
      expect(screen.queryByText(/^Tonight is not applied/)).toBeNull()
      expect(chip()!.getAttribute('aria-pressed')).toBe('true')
      expect(document.activeElement).toBe(chip())
      expect(api.config).toHaveBeenCalledTimes(3)
      expect(api.catalogue).toHaveBeenCalledTimes(1) // the catalogue was fine and is not asked again
      expect(api.catalogues).toHaveBeenCalledTimes(1)
    })

    it('with no site saved there is no Tonight chip to take the focus: the pressed Show chip does (#485)', async () => {
      vi.mocked(api.catalogues).mockResolvedValue(tiles)
      vi.mocked(api.catalogue).mockResolvedValue(sky)
      vi.mocked(api.config).mockRejectedValueOnce(new ApiError(500, 'no')).mockResolvedValue(siteConfig())
      show('/catalogues/messier?tonight=1')
      const again = await screen.findByRole('button', { name: 'Try again' })
      again.focus()
      fireEvent.click(again)
      await waitFor(() => expect(screen.queryByText(/not applied/)).toBeNull())
      expect(chip()).toBeNull()
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'All' }))
    })

    it('does not move focus if the user leaves the retry button while settings load', async () => {
      vi.mocked(api.catalogues).mockResolvedValue(tiles)
      vi.mocked(api.catalogue).mockResolvedValue(sky)
      let succeed: (value: ConfigOut) => void = () => {}
      vi.mocked(api.config)
        .mockRejectedValueOnce(new ApiError(500, 'no'))
        .mockReturnValueOnce(new Promise((resolve) => (succeed = resolve)))
      show('/catalogues/messier?tonight=1')
      const again = await screen.findByRole('button', { name: 'Try again' })
      again.focus()
      fireEvent.click(again)
      await waitFor(() => expect(api.config).toHaveBeenCalledTimes(2))
      const all = screen.getByRole('button', { name: 'All' })
      all.focus()
      await act(async () => succeed(siteConfig(ZURICH)))
      expect(chip()!.getAttribute('aria-pressed')).toBe('true')
      expect(document.activeElement).toBe(all)
    })

    it('a re-read that fails after a good one stops applying Tonight, and says so: never both', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NIGHT })
      vi.mocked(api.catalogues).mockRejectedValueOnce(new ApiError(500, 'The catalogues could not be read.')).mockResolvedValue(tiles)
      vi.mocked(api.catalogue).mockResolvedValue(sky)
      vi.mocked(api.config).mockResolvedValueOnce(siteConfig(ZURICH)).mockRejectedValue(new ApiError(500, 'no'))
      show('/catalogues/messier?tonight=1')
      await waitFor(() => expect(api.config).toHaveBeenCalledOnce())
      fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
      expect(await screen.findByText(/^Tonight is not applied/)).toBeTruthy()
      expect(shown()).toEqual(['M 42', 'M 31', 'M 14', 'C 80'])
      expect(chip()).toBeNull()
    })

    it('reads the clock when the settings arrive, however long after the page was opened', async () => {
      // Everything fails at 21:00; Try again four hours later, by when M 42 and M 31 have set past 30°.
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NIGHT })
      vi.mocked(api.catalogues).mockRejectedValueOnce(new ApiError(500, 'The catalogues could not be read.')).mockResolvedValue(tiles)
      vi.mocked(api.catalogue).mockResolvedValue(sky)
      vi.mocked(api.config).mockRejectedValueOnce(new ApiError(500, 'no')).mockResolvedValue(siteConfig(ZURICH))
      show('/catalogues/messier')
      const again = await screen.findByRole('button', { name: 'Try again' })
      vi.setSystemTime(new Date('2026-12-28T01:00:00Z'))
      fireEvent.click(again)
      // No frame is drawn from the hour the page was opened at (#453): a pill that was there
      // for one render and gone the next would still have been put into the page.
      let pills = 0
      const watch = new MutationObserver((changes) => {
        for (const change of changes) {
          for (const node of change.addedNodes) {
            if (node instanceof Element && (node.matches('.tonight-pill') || node.querySelector('.tonight-pill'))) pills += 1
          }
        }
      })
      watch.observe(document.body, { childList: true, subtree: true })
      try {
        await waitFor(() => {
          expect(card('M 42')?.querySelector('.sky-months')).toBeTruthy()
          expect(card('M 42')!.querySelector('.tonight-pill')).toBeNull()
          expect(card('M 31')!.querySelector('.tonight-pill')).toBeNull()
        })
        await act(async () => {})
        expect(pills).toBe(0)
      } finally {
        watch.disconnect()
      }
    })

    it('the line about unread settings does not outlive the session', async () => {
      vi.mocked(api.catalogues).mockResolvedValue(tiles)
      vi.mocked(api.catalogue).mockResolvedValue({ ...sky, show_missing: true, show_completion: true })
      vi.mocked(api.config).mockRejectedValue(new ApiError(500, 'no'))
      const page = (h: HealthOut) => (
        <MemoryRouter initialEntries={['/catalogues/messier?tonight=1']}>
          <Routes>
            <Route path="/catalogues/:key?" element={<CataloguesPage health={h} />} />
          </Routes>
        </MemoryRouter>
      )
      const { rerender } = render(page(health()))
      expect(await screen.findByText(/^Tonight is not applied/)).toBeTruthy()
      rerender(page(health({ authenticated: false }))) // signed out; the page stays, as a visitor's
      await waitFor(() => expect(api.catalogue).toHaveBeenCalledWith('messier', false))
      expect(screen.queryByText(/^Tonight is not applied/)).toBeNull()
      // Signed in again on the same page (#453): the old failure is not this session's, and
      // nothing is said until this session's own read has answered.
      vi.mocked(api.config).mockReturnValue(new Promise(() => {}))
      rerender(page(health()))
      await waitFor(() => expect(api.config).toHaveBeenCalledTimes(2))
      expect(screen.queryByText(/^Tonight is not applied/)).toBeNull()
    })

    it('says nothing when the settings cannot be read and Tonight was not asked for', async () => {
      vi.mocked(api.catalogues).mockResolvedValue(tiles)
      vi.mocked(api.catalogue).mockResolvedValue(sky)
      vi.mocked(api.config).mockRejectedValue(new ApiError(500, 'no'))
      show('/catalogues/messier?show=missing')
      await screen.findByRole('heading', { name: /Messier/ })
      await waitFor(() => expect(api.config).toHaveBeenCalled())
      expect(shown()).toEqual(['M 31', 'M 14', 'C 80'])
      expect(screen.queryByText(/Tonight is not applied/)).toBeNull()
    })

    it('says nothing of the kind when the session has ended', async () => {
      vi.mocked(api.catalogues).mockResolvedValue(tiles)
      vi.mocked(api.catalogue).mockResolvedValue(sky)
      vi.mocked(api.config).mockRejectedValue(new ApiError(401, 'Sign in to continue.', true))
      show('/catalogues/messier?tonight=1')
      await screen.findByRole('heading', { name: /Messier/ })
      await waitFor(() => expect(api.config).toHaveBeenCalled())
      expect(screen.queryByText(/Tonight is not applied/)).toBeNull()
    })

    it('cards lose the pill as the night goes on', async () => {
      await open('/catalogues/messier')
      await waitFor(() => expect(card('M 42')!.querySelector('.tonight-pill')).toBeTruthy())
      // M 42 drops below 30° at about 00:46 UTC. Walk the clock there in the page's own ticks.
      const ticks = Math.ceil((new Date('2026-12-28T00:50:00Z').getTime() - NIGHT.getTime()) / SKY_TICK_MS)
      act(() => void vi.advanceTimersByTime(ticks * SKY_TICK_MS))
      expect(card('M 42')!.querySelector('.tonight-pill')).toBeNull()
      expect(card('M 42')!.querySelector('.sky-months')).toBeTruthy()
    })

    it('with Tonight on, a card that no longer qualifies leaves the grid', async () => {
      await open('/catalogues/messier?tonight=1')
      await waitFor(() => expect(shown()).toEqual(['M 42', 'M 31']))
      act(() => void vi.advanceTimersByTime(4 * 60 * 60_000)) // 01:00 UTC: both have set past 30°
      expect(shown()).toEqual([])
      expect(screen.getByText('Nothing qualifies tonight.')).toBeTruthy()
    })

    it('coming back to the tab reads the clock again without waiting for the tick', async () => {
      await open('/catalogues/messier')
      await waitFor(() => expect(card('M 42')!.querySelector('.tonight-pill')).toBeTruthy())
      vi.setSystemTime(new Date('2026-12-28T01:00:00Z')) // the clock moved while the tab was away; no tick ran
      expect(card('M 42')!.querySelector('.tonight-pill')).toBeTruthy()
      act(() => void document.dispatchEvent(new Event('visibilitychange')))
      expect(card('M 42')!.querySelector('.tonight-pill')).toBeNull()
    })

    it('does not read the clock while the tab is hidden', async () => {
      await open('/catalogues/messier')
      await waitFor(() => expect(card('M 42')!.querySelector('.tonight-pill')).toBeTruthy())
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      try {
        act(() => void vi.advanceTimersByTime(5 * 60 * 60_000))
        expect(card('M 42')!.querySelector('.tonight-pill')).toBeTruthy() // as it was left
      } finally {
        visibility.mockRestore()
      }
    })

    describe('the chart button', () => {
      const button = (designation: string) => screen.queryByRole('button', { name: `Altitude chart for ${designation}` })

      it('is beside every card that can get high enough, never inside its link', async () => {
        const { container } = await open('/catalogues/messier')
        await waitFor(() => expect(button('M 42')).toBeTruthy())
        expect(button('M 31')).toBeTruthy()
        expect(button('M 14')).toBeTruthy()
        expect(button('C 80')).toBeNull() // never above 30° from here: nothing to chart
        expect(button('M 42')!.closest('a')).toBeNull()
        expect(button('M 42')!.getAttribute('type')).toBe('button')
        // Each card sits in a cell with its button, and is itself what it was.
        expect(container.querySelectorAll('.catalogue-grid > .catalogue-cell')).toHaveLength(4)
        expect(button('M 42')!.parentElement).toBe(card('M 42')!.parentElement)
        expect(card('M 42')!.getAttribute('href')).toBe('/?entry=messier%3AM+42')
      })

      it('opens the dialog for that entry and gives the focus back on closing', async () => {
        await open('/catalogues/messier')
        await waitFor(() => expect(button('M 31')).toBeTruthy())
        expect(screen.queryByRole('dialog')).toBeNull()
        button('M 31')!.focus()
        fireEvent.click(button('M 31')!)
        expect(screen.getByRole('dialog', { name: 'M 31 · Andromeda Galaxy' })).toBeTruthy()
        expect(screen.getByRole('dialog').textContent).toContain('Best ')
        fireEvent.keyDown(document, { key: 'Escape' })
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(document.activeElement).toBe(button('M 31'))
      })

      it("pressing it does not follow the card's link", async () => {
        await open('/catalogues/messier?show=photographed')
        await waitFor(() => expect(button('M 42')).toBeTruthy())
        fireEvent.click(button('M 42')!)
        expect(where()).toBe('/catalogues/messier?show=photographed')
        expect(screen.getByRole('dialog', { name: 'M 42 · Orion Nebula' })).toBeTruthy()
      })

      it("without a site, and signed out, the grid's children are the cards themselves", async () => {
        const { container } = await open('/catalogues/messier', siteConfig())
        await waitFor(() => expect(api.config).toHaveBeenCalled())
        expect(container.querySelector('.catalogue-cell')).toBeNull()
        expect(container.querySelectorAll('.catalogue-grid > .catalogue-entry')).toHaveLength(4)
        expect(screen.queryByRole('button', { name: /^Altitude chart/ })).toBeNull()
        cleanup()
        vi.mocked(api.catalogue).mockResolvedValue({ ...sky, show_missing: true, show_completion: true })
        const visitor = show('/catalogues/messier', health({ authenticated: false }))
        await screen.findByRole('heading', { name: /Messier/ })
        expect(visitor.container.querySelector('.catalogue-cell')).toBeNull()
        expect(visitor.container.querySelectorAll('.catalogue-grid > .catalogue-entry')).toHaveLength(4)
        expect(screen.queryByRole('button', { name: /^Altitude chart/ })).toBeNull()
      })

      it('the dialog closes when the catalogue changes', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NIGHT })
        vi.mocked(api.catalogues).mockResolvedValue(tiles)
        vi.mocked(api.catalogue).mockImplementation(async (key) => (key === 'messier' ? sky : caldwell))
        vi.mocked(api.config).mockResolvedValue(siteConfig(ZURICH))
        render(
          <MemoryRouter initialEntries={['/catalogues/caldwell']}>
            <Routes>
              <Route path="/catalogues/:key?" element={<CataloguesPage health={health()} />} />
            </Routes>
            <Go />
          </MemoryRouter>,
        )
        await waitFor(() => expect(button('C 1')).toBeTruthy())
        fireEvent.click(button('C 1')!)
        expect(screen.getByRole('dialog')).toBeTruthy()
        fireEvent.click(screen.getByRole('button', { name: 'go messier' }))
        await screen.findByRole('heading', { name: /Messier/ })
        expect(screen.queryByRole('dialog')).toBeNull()
        // And it is closed, not hidden: coming back to the catalogue does not bring it back.
        fireEvent.click(screen.getByRole('button', { name: 'go caldwell' }))
        await screen.findByRole('heading', { name: /Caldwell/ })
        await waitFor(() => expect(button('C 1')).toBeTruthy())
        expect(screen.queryByRole('dialog')).toBeNull()
      })

      it('a dialog hidden by a failed load does not come back with Try again', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NIGHT })
        vi.mocked(api.catalogues).mockResolvedValue(tiles)
        vi.mocked(api.catalogue).mockImplementation(async (key) => (key === 'messier' ? sky : caldwell))
        vi.mocked(api.config).mockResolvedValue(siteConfig(ZURICH))
        render(
          <MemoryRouter initialEntries={['/catalogues/messier']}>
            <Routes>
              <Route path="/catalogues/:key?" element={<CataloguesPage health={health()} />} />
            </Routes>
            <Go />
          </MemoryRouter>,
        )
        await waitFor(() => expect(button('M 42')).toBeTruthy())
        fireEvent.click(button('M 42')!)
        expect(screen.getByRole('dialog')).toBeTruthy()
        // The next catalogue fails to load: the page is its error and Try again. Back on the
        // first one, loaded once more, the dialog that was open there is not.
        vi.mocked(api.catalogue).mockRejectedValueOnce(new ApiError(500, 'The catalogue could not be read.'))
        fireEvent.click(screen.getByRole('button', { name: 'go caldwell' }))
        await screen.findByRole('button', { name: 'Try again' })
        expect(screen.queryByRole('dialog')).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'go messier' }))
        await waitFor(() => expect(button('M 42')).toBeTruthy())
        expect(screen.queryByRole('dialog')).toBeNull()
      })

      it('with Tonight on, an entry that drops out while its dialog is open keeps the dialog until it is closed', async () => {
        await open('/catalogues/messier?tonight=1')
        await waitFor(() => expect(button('M 42')).toBeTruthy())
        fireEvent.click(button('M 42')!)
        act(() => void vi.advanceTimersByTime(4 * 60 * 60_000)) // 01:00 UTC: M 42 has left the grid
        expect(shown()).toEqual([])
        expect(screen.getByRole('dialog', { name: 'M 42 · Orion Nebula' })).toBeTruthy()
        expect(() => fireEvent.click(screen.getByRole('button', { name: 'Close' }))).not.toThrow()
        expect(screen.queryByRole('dialog')).toBeNull()
      })
    })

    it('Try again reads the config again too', async () => {
      vi.mocked(api.catalogues).mockRejectedValueOnce(new ApiError(500, 'The catalogues could not be read.'))
      vi.mocked(api.catalogues).mockResolvedValue(tiles)
      vi.mocked(api.catalogue).mockResolvedValue(sky)
      vi.mocked(api.config).mockRejectedValueOnce(new ApiError(500, 'no')).mockResolvedValue(siteConfig(ZURICH))
      show('/catalogues/messier')
      fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
      await waitFor(() => expect(chip()).toBeTruthy())
      expect(api.config).toHaveBeenCalledTimes(2)
    })
  })
})
