// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, type CatalogueDetail, type CatalogueSummary, type HealthOut } from '../api'
import CataloguesPage from './CataloguesPage'
import { crab, m2 } from './catalogueTestData'

vi.mock('../api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api')>()
  return { ...real, api: { ...real.api, catalogues: vi.fn(), catalogue: vi.fn() } }
})

afterEach(() => {
  cleanup()
  vi.mocked(api.catalogues).mockReset()
  vi.mocked(api.catalogue).mockReset()
  document.title = ''
})

const health = (over: Partial<HealthOut> = {}): HealthOut => ({
  status: 'ok',
  version: '0.5.0',
  site_title: 'Sky',
  setup_required: false,
  authenticated: true,
  config_error: null,
  locked: [],
  public_gallery_enabled: true,
  ...over,
})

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
  return <button onClick={() => navigate('/catalogues/messier')}>go messier</button>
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
    expect(tile('Messier').textContent).toBe('Messier50%1 of 2')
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
    expect(tile('Messier').textContent).toBe('Messier1 photographed')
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
})
