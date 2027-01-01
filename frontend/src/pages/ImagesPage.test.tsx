// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, type ConfigOut, type ImageOut, type ImageOverview } from '../api'
import ImagesPage from './ImagesPage'
import { SEARCH_DEBOUNCE_MS } from './ListFilters'
import Url from './testUrl'
import { healthFixture } from './healthTestData'

vi.mock('../api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api')>()
  return { ...real, api: { ...real.api, listImages: vi.fn(), config: vi.fn(), image: vi.fn(), setPublished: vi.fn(), rename: vi.fn(), upload: vi.fn(), galleryProblems: vi.fn(), galleryRetry: vi.fn(), galleryRetryAll: vi.fn(), aiStatus: vi.fn(), requestOverview: vi.fn(), setTagsForAll: vi.fn(), setTagsFor: vi.fn(), setPublishedFor: vi.fn(), deleteFor: vi.fn() } }
})

beforeEach(() => {
  vi.useFakeTimers()
  // Nothing is wrong with the gallery copies unless a test says so (#333).
  vi.mocked(api.galleryProblems).mockResolvedValue({ failed: 0, preparing: 0 })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.mocked(api.listImages).mockReset()
  vi.mocked(api.config).mockReset()
  vi.mocked(api.image).mockReset()
  vi.mocked(api.setPublished).mockReset()
  vi.mocked(api.rename).mockReset()
  vi.mocked(api.upload).mockReset()
  vi.mocked(api.galleryProblems).mockReset()
  vi.mocked(api.galleryRetry).mockReset()
  vi.mocked(api.galleryRetryAll).mockReset()
  vi.mocked(api.aiStatus).mockReset()
  vi.mocked(api.requestOverview).mockReset()
  vi.mocked(api.setTagsForAll).mockReset()
  vi.mocked(api.setTagsFor).mockReset()
  vi.mocked(api.setPublishedFor).mockReset()
  vi.mocked(api.deleteFor).mockReset()
})

const health = healthFixture()

const config: ConfigOut = {
  site_title: 'Sky',
  site_description: '',
  max_upload_mb: 50,
  public_gallery_enabled: true,
  public_plain_zoom: false,
  watermark_enabled: false,
  watermark_text: '',
  watermark_corner: 'bottom-right',
  watermark_font: 'Inter-Regular.ttf',
  watermark_size: 'medium',
  watermark_opacity: 70,
  nova_api_key_set: true,
  default_style: {},
  style_defaults: {} as ConfigOut['style_defaults'],
  locked: [],
  locked_by: {},
  solve_timeout_seconds: 900,
  upload_chunk_mb: 8,
  min_label_radius_percent: 0.4,
  catalogues_show_missing: false,
  catalogues_show_completion: true,
  observer_sites: [],
  observer_default_site: null,
  observer_sites_unread: 0,
  equipment: [],
  equipment_default: null,
  public_show_equipment: false,
  public_show_sites: false,
  public_title_tags: false,
  observer_min_altitude: 30,
  observer_min_minutes: 30,
  show_version: true,
  anthropic_api_key_set: false,
  ai_overview_enabled: false,
  ai_overview_model: 'claude-sonnet-5-6',
  ai_overview_web_search: true,
  ai_overview_signed_in_only: false,
  ai_overview_monthly_budget_usd: 5,
  ai_prices_as_of: '2026-12-22',
  ai_usage: { month_spend_usd: 0, overviews_this_month: 0, average_usd: null },
}

function image(id: string, over: Partial<ImageOut> = {}): ImageOut {
  return {
    id,
    title: id,
    original_name: `${id}.jpg`,
    created_at: '2026-09-22T10:00:00Z',
    updated_at: '2026-09-22T10:00:00Z',
    width: 3000,
    height: 2000,
    solve_status: 'solved',
    solve_error: null,
    check_available: false,
    nova_submission_id: null,
    nova_job_id: null,
    nova_status_url: null,
    nova_job_log_url: null,
    calibration: null,
    published: false,
    gallery: null,
    object_count: 12,
    exported_at: null,
    annotations_hash: 'h1',
    exported_hash: null,
    original_format: 'JPEG',
    preview_url: `/api/images/${id}/files/preview`,
    thumb_url: `/api/images/${id}/files/thumb`,
    original_url: `/api/images/${id}/files/original`,
    annotated_preview_url: null,
    export_url: null,
    ...over,
  }
}

const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

function mount() {
  render(
    <MemoryRouter>
      <ImagesPage health={health} refreshHealth={vi.fn(async () => health)} />
    </MemoryRouter>,
  )
}

function mountAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <ImagesPage health={health} refreshHealth={vi.fn(async () => health)} />
      <Url />
    </MemoryRouter>,
  )
}

/** The titles of the cards on screen, in order. */
const titles = () => screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)

describe('ImagesPage poll while a solve runs (#188)', () => {
  it('re-fetches only the busy rows and merges them in place', async () => {
    vi.mocked(api.listImages).mockResolvedValue({
      items: [image('newest'), image('solving', { solve_status: 'solving' }), image('oldest')],
      next: 'oldest',
    })
    vi.mocked(api.config).mockResolvedValue(config)
    vi.mocked(api.image).mockResolvedValue(image('solving', { solve_status: 'solved', updated_at: '2026-09-22T10:01:00Z' }))
    mount()
    await tick(0)
    expect(titles()).toEqual(['newest', 'solving', 'oldest'])
    expect(screen.getByText('Solving…')).toBeTruthy()

    await tick(3000)
    expect(api.image).toHaveBeenCalledTimes(1)
    expect(api.image).toHaveBeenCalledWith('solving')
    expect(api.listImages).toHaveBeenCalledTimes(1) // the list itself was not fetched again
    expect(titles()).toEqual(['newest', 'solving', 'oldest'])
    expect(screen.queryByText('Solving…')).toBeNull()

    // Nothing is busy any more: the poll stops.
    await tick(3000)
    expect(api.image).toHaveBeenCalledTimes(1)
  })

  it('falls back to a full refresh when a busy row is gone', async () => {
    vi.mocked(api.listImages)
      .mockResolvedValueOnce({ items: [image('a', { solve_status: 'pending' }), image('b')], next: null })
      .mockResolvedValue({ items: [image('b')], next: null })
    vi.mocked(api.config).mockResolvedValue(config)
    vi.mocked(api.image).mockRejectedValue(new ApiError(404, 'Image not found.'))
    mount()
    await tick(0)
    expect(titles()).toEqual(['a', 'b'])

    await tick(3000)
    expect(api.image).toHaveBeenCalledWith('a')
    expect(api.listImages).toHaveBeenCalledTimes(2)
    expect(titles()).toEqual(['b'])
  })
})

describe('ImagesPage search and filters (#189)', () => {
  it('fetches the list the URL names and shows the no-match sentence', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [], next: null })
    vi.mocked(api.config).mockResolvedValue(config)
    mountAt('/?q=veil&status=failed&published=true')
    await tick(0)
    expect(api.listImages).toHaveBeenCalledWith({ q: 'veil', status: 'failed', published: true })
    expect(screen.getByText('No images match.')).toBeTruthy()
    expect(screen.queryByText(/No images yet/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Failed' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'Published' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('a chip rewrites the URL at once and a typed search after a pause, both from the top', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('a')], next: null })
    vi.mocked(api.config).mockResolvedValue(config)
    mountAt('/?before=old-cursor')
    await tick(0)
    fireEvent.click(screen.getByRole('button', { name: 'Solved' }))
    await tick(0)
    expect(screen.getByTestId('url').textContent).toBe('?status=solved')
    expect(api.listImages).toHaveBeenLastCalledWith({ status: 'solved' })
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search images' }), { target: { value: 'm 27' } })
    await tick(SEARCH_DEBOUNCE_MS)
    expect(screen.getByTestId('url').textContent).toBe('?q=m+27&status=solved')
    expect(api.listImages).toHaveBeenLastCalledWith({ q: 'm 27', status: 'solved' })
  })

  it('a chip pressed inside the typing pause survives the search landing', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('a')], next: null })
    vi.mocked(api.config).mockResolvedValue(config)
    mountAt('/')
    await tick(0)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search images' }), { target: { value: 'veil' } })
    fireEvent.click(screen.getByRole('button', { name: 'Solved' }))
    await tick(0)
    expect(screen.getByTestId('url').textContent).toBe('?status=solved')
    await tick(SEARCH_DEBOUNCE_MS)
    expect(screen.getByTestId('url').textContent).toBe('?q=veil&status=solved')
    expect(api.listImages).toHaveBeenLastCalledWith({ q: 'veil', status: 'solved' })
  })

  it('a refresh after a card action re-queries with the current filters', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('a', { published: true })], next: null })
    vi.mocked(api.config).mockResolvedValue(config)
    vi.mocked(api.setPublished).mockResolvedValue(image('a', { published: false }))
    mountAt('/?published=true')
    await tick(0)
    fireEvent.click(screen.getByRole('button', { name: 'Unpublish' }))
    await tick(0)
    const calls = vi.mocked(api.listImages).mock.calls
    expect(calls[calls.length - 1]![0]).toEqual({ limit: 24, published: true, before: null })
  })

  it('a search that fails shows the error and no cards from the previous list', async () => {
    vi.mocked(api.listImages)
      .mockResolvedValueOnce({ items: [image('a')], next: 'a' })
      .mockRejectedValueOnce(new ApiError(500, 'The server could not answer.'))
    vi.mocked(api.config).mockResolvedValue(config)
    mountAt('/')
    await tick(0)
    expect(titles()).toEqual(['a'])
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search images' }), { target: { value: 'veil' } })
    await tick(SEARCH_DEBOUNCE_MS)
    expect(screen.getByText('The server could not answer.')).toBeTruthy()
    expect(screen.queryAllByRole('heading', { level: 3 })).toEqual([])
    expect(screen.queryByRole('link', { name: 'Show more' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Clear' })).toBeTruthy()
  })

  it('an upload clears the search and chips so the new card is in view', async () => {
    vi.mocked(api.listImages)
      .mockResolvedValueOnce({ items: [], next: null })
      .mockResolvedValue({ items: [image('fresh', { solve_status: 'pending' })], next: null })
    vi.mocked(api.config).mockResolvedValue(config)
    vi.mocked(api.upload).mockResolvedValue(image('fresh', { solve_status: 'pending' }))
    mountAt('/?q=orion&status=failed')
    await tick(0)
    expect(screen.getByText('No images match.')).toBeTruthy()
    const panel = screen.getByRole('heading', { name: 'Upload' }).closest('section')!
    fireEvent.drop(panel, { dataTransfer: { files: [new File(['jpg'], 'fresh.jpg', { type: 'image/jpeg' })] } })
    await tick(0)
    expect(screen.getByTestId('url').textContent).toBe('')
    expect(api.listImages).toHaveBeenLastCalledWith({})
    expect(titles()).toEqual(['fresh'])
  })

  it('a card action that finishes after the search moved on refreshes the new search', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('a', { published: true })], next: null })
    vi.mocked(api.config).mockResolvedValue(config)
    let finish: (img: ImageOut) => void = () => {}
    vi.mocked(api.setPublished).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    mountAt('/')
    await tick(0)
    fireEvent.click(screen.getByRole('button', { name: 'Unpublish' }))
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search images' }), { target: { value: 'veil' } })
    await tick(SEARCH_DEBOUNCE_MS)
    expect(screen.getByTestId('url').textContent).toBe('?q=veil')
    await act(async () => { finish(image('a', { published: false })) })
    await tick(0)
    // The refresh the action triggers must list what the URL says now, not what it said
    // when the button was pressed: otherwise the whole library sits under "?q=veil" and the
    // next Show more appends veil rows to it.
    const calls = vi.mocked(api.listImages).mock.calls
    expect(calls[calls.length - 1]![0]).toEqual({ limit: 24, q: 'veil', before: null })
  })

  it('an upload that finishes after a search began still clears it', async () => {
    vi.mocked(api.listImages)
      .mockResolvedValueOnce({ items: [], next: null })
      .mockResolvedValueOnce({ items: [], next: null })
      .mockResolvedValue({ items: [image('fresh', { solve_status: 'pending' })], next: null })
    vi.mocked(api.config).mockResolvedValue(config)
    let finish: (img: ImageOut) => void = () => {}
    vi.mocked(api.upload).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    mountAt('/')
    await tick(0)
    const panel = screen.getByRole('heading', { name: 'Upload' }).closest('section')!
    fireEvent.drop(panel, { dataTransfer: { files: [new File(['jpg'], 'fresh.jpg', { type: 'image/jpeg' })] } })
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search images' }), { target: { value: 'm31' } })
    await tick(SEARCH_DEBOUNCE_MS)
    expect(screen.getByTestId('url').textContent).toBe('?q=m31')
    await act(async () => { finish(image('fresh', { solve_status: 'pending' })) })
    await tick(0)
    expect(screen.getByTestId('url').textContent).toBe('')
    expect(titles()).toEqual(['fresh'])
  })

  it('an upload that finishes after the owner cleared the filters still shows the new card', async () => {
    vi.mocked(api.listImages)
      .mockResolvedValueOnce({ items: [], next: null })
      .mockResolvedValueOnce({ items: [], next: null })
      .mockResolvedValue({ items: [image('fresh', { solve_status: 'pending' })], next: null })
    vi.mocked(api.config).mockResolvedValue(config)
    let finish: (img: ImageOut) => void = () => {}
    vi.mocked(api.upload).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    mountAt('/?q=orion')
    await tick(0)
    const panel = screen.getByRole('heading', { name: 'Upload' }).closest('section')!
    fireEvent.drop(panel, { dataTransfer: { files: [new File(['jpg'], 'fresh.jpg', { type: 'image/jpeg' })] } })
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    await tick(0)
    expect(screen.getByTestId('url').textContent).toBe('')
    await act(async () => { finish(image('fresh', { solve_status: 'pending' })) })
    await tick(0)
    // Clearing an already clear URL changes nothing, so the page must refresh instead.
    expect(titles()).toEqual(['fresh'])
  })

  it('kind and dates reach the API from the URL and ride on the Show more link', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('a')], next: 'a' })
    vi.mocked(api.config).mockResolvedValue(config)
    mountAt('/?kind=nebula&since=2026-10-01&until=2026-10-31')
    await tick(0)
    expect(api.listImages).toHaveBeenCalledWith({ kind: 'nebula', since: '2026-10-01', until: '2026-10-31' })
    expect(screen.getByRole('button', { name: 'Nebulae' }).getAttribute('aria-pressed')).toBe('true')
    expect((screen.getByLabelText('From') as HTMLInputElement).value).toBe('2026-10-01')
    expect(screen.getByRole('link', { name: 'Show more' }).getAttribute('href')).toBe('?kind=nebula&since=2026-10-01&until=2026-10-31&before=a')
    fireEvent.click(screen.getByRole('button', { name: 'Galaxies' }))
    await tick(0)
    expect(screen.getByTestId('url').textContent).toBe('?kind=galaxy&since=2026-10-01&until=2026-10-31')
    expect(api.listImages).toHaveBeenLastCalledWith({ kind: 'galaxy', since: '2026-10-01', until: '2026-10-31' })
  })

  it('Show more carries the filters and appends inside the result set', async () => {
    vi.mocked(api.listImages)
      .mockResolvedValueOnce({ items: [image('a')], next: 'a' })
      .mockResolvedValueOnce({ items: [image('b')], next: null })
    vi.mocked(api.config).mockResolvedValue(config)
    mountAt('/?q=orion')
    await tick(0)
    const more = screen.getByRole('link', { name: 'Show more' })
    expect(more.getAttribute('href')).toBe('?q=orion&before=a')
    fireEvent.click(more)
    await tick(0)
    expect(api.listImages).toHaveBeenLastCalledWith({ q: 'orion', before: 'a' })
    expect(titles()).toEqual(['a', 'b'])
  })
})

describe('ImagesPage followed Show more page (#227)', () => {
  const gone = () => new ApiError(410, 'That page is no longer available; reload the list.')

  it('starts from the page the URL names, and a refresh keeps that start', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('b', { published: true })], next: null })
    vi.mocked(api.config).mockResolvedValue(config)
    vi.mocked(api.setPublished).mockResolvedValue(image('b', { published: false }))
    mountAt('/?q=orion&before=a')
    await tick(0)
    expect(api.listImages).toHaveBeenCalledWith({ q: 'orion', before: 'a' })
    expect(titles()).toEqual(['b'])
    fireEvent.click(screen.getByRole('button', { name: 'Unpublish' }))
    await tick(0)
    expect(api.listImages).toHaveBeenLastCalledWith({ limit: 24, q: 'orion', before: 'a' })
  })

  it('falls back to the top and drops the cursor from the URL when that page is gone', async () => {
    vi.mocked(api.listImages)
      .mockRejectedValueOnce(gone())
      .mockResolvedValueOnce({ items: [image('a')], next: null })
    vi.mocked(api.config).mockResolvedValue(config)
    mountAt('/?q=orion&before=deleted')
    await tick(0)
    expect(screen.getByTestId('url').textContent).toBe('?q=orion')
    expect(api.listImages).toHaveBeenLastCalledWith({ q: 'orion' })
    expect(titles()).toEqual(['a'])
    expect(screen.queryByText(/no longer available/)).toBeNull()
  })

  it('an upload while on a followed page drops the cursor so the new card is in view', async () => {
    vi.mocked(api.listImages)
      .mockResolvedValueOnce({ items: [image('b')], next: null })
      .mockResolvedValue({ items: [image('fresh', { solve_status: 'pending' })], next: null })
    vi.mocked(api.config).mockResolvedValue(config)
    vi.mocked(api.upload).mockResolvedValue(image('fresh', { solve_status: 'pending' }))
    mountAt('/?before=a')
    await tick(0)
    const panel = screen.getByRole('heading', { name: 'Upload' }).closest('section')!
    fireEvent.drop(panel, { dataTransfer: { files: [new File(['jpg'], 'fresh.jpg', { type: 'image/jpeg' })] } })
    await tick(0)
    expect(screen.getByTestId('url').textContent).toBe('')
    expect(api.listImages).toHaveBeenLastCalledWith({})
    expect(titles()).toEqual(['fresh'])
  })

  it('a Show more failure other than a gone cursor is shown as it is, with no restart', async () => {
    vi.mocked(api.listImages)
      .mockResolvedValueOnce({ items: [image('a')], next: 'a' })
      .mockRejectedValueOnce(new ApiError(422, 'q: must be at most 200 characters'))
    vi.mocked(api.config).mockResolvedValue(config)
    mountAt('/')
    await tick(0)
    fireEvent.click(screen.getByRole('link', { name: 'Show more' }))
    await tick(0)
    expect(screen.getByText('q: must be at most 200 characters')).toBeTruthy()
    expect(api.listImages).toHaveBeenCalledTimes(2)
    expect(titles()).toEqual(['a'])
  })

  it('a gone cursor on Show more restarts the list from the start the URL names', async () => {
    vi.mocked(api.listImages)
      .mockResolvedValueOnce({ items: [image('b')], next: 'b' })
      .mockRejectedValueOnce(gone())
      .mockResolvedValueOnce({ items: [image('c')], next: null })
    vi.mocked(api.config).mockResolvedValue(config)
    mountAt('/?before=a')
    await tick(0)
    fireEvent.click(screen.getByRole('link', { name: 'Show more' }))
    await tick(0)
    expect(api.listImages).toHaveBeenLastCalledWith({ limit: 24, before: 'a' })
    expect(titles()).toEqual(['c'])
  })

  it('the Show more link stays busy until the restart after a gone cursor has landed', async () => {
    let release!: (page: Awaited<ReturnType<typeof api.listImages>>) => void
    vi.mocked(api.listImages)
      .mockResolvedValueOnce({ items: [image('b')], next: 'b' })
      .mockRejectedValueOnce(gone())
      .mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    vi.mocked(api.config).mockResolvedValue(config)
    mountAt('/?before=a')
    await tick(0)
    fireEvent.click(screen.getByRole('link', { name: 'Show more' }))
    await tick(0)
    // A second tap here would send the same gone cursor again, so the link is held busy.
    expect(screen.getByRole('link', { name: 'Loading…' }).getAttribute('aria-disabled')).toBe('true')
    release({ items: [image('c')], next: null })
    await tick(0)
    expect(screen.queryByRole('link', { name: 'Loading…' })).toBeNull()
    expect(titles()).toEqual(['c'])
  })

  it('a refresh whose walk loses a chained cursor keeps the start and the cards it has', async () => {
    const many = Array.from({ length: 101 }, (_, n) => image(`i${n}`, { published: n === 0 }))
    vi.mocked(api.listImages)
      .mockResolvedValueOnce({ items: many, next: 'i100' })
      // The refresh walks the 101 shown cards in two requests; the row the first one ends on
      // is deleted in between, so the second one answers 410 although the start is fine.
      .mockResolvedValueOnce({ items: many.slice(0, 100), next: 'i99' })
      .mockRejectedValueOnce(gone())
    vi.mocked(api.config).mockResolvedValue(config)
    vi.mocked(api.setPublished).mockResolvedValue(image('i0', { published: false }))
    mountAt('/?before=a')
    await tick(0)
    fireEvent.click(screen.getByRole('button', { name: 'Unpublish' }))
    await tick(0)
    expect(api.listImages).toHaveBeenCalledTimes(3)
    expect(api.listImages).toHaveBeenNthCalledWith(2, { limit: 100, before: 'a' })
    expect(api.listImages).toHaveBeenNthCalledWith(3, { limit: 1, before: 'i99' })
    expect(screen.getByTestId('url').textContent).toBe('?before=a')
    expect(screen.queryByText(/no longer available/)).toBeNull()
    expect(titles()).toHaveLength(100)
  })
})

describe('ImageCard rename (#231)', () => {
  function mountOne(title = 'a') {
    vi.mocked(api.listImages).mockResolvedValueOnce({ items: [image('a', { title })], next: null })
    vi.mocked(api.config).mockResolvedValue(config)
    mount()
  }

  it('the heading is the control: clicking the name opens a box with it; Save sends the trimmed name and the card shows it', async () => {
    mountOne()
    await tick(0)
    // The name sits inside the heading, so the list of titles stays clean of any glyph.
    expect(titles()).toEqual(['a'])
    // The heading keeps the name as its own accessible name: the control inside is the name.
    expect(screen.getByRole('heading', { level: 3, name: 'a' }).contains(screen.getByRole('button', { name: 'a' }))).toBe(true)
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('a', { title: 'Orion Belt' })], next: null })
    vi.mocked(api.rename).mockResolvedValue(image('a', { title: 'Orion Belt' }))
    fireEvent.click(screen.getByRole('button', { name: 'a' }))
    const box = screen.getByRole('textbox', { name: 'New name' }) as HTMLInputElement
    expect(box.value).toBe('a')
    expect(document.activeElement).toBe(box)
    expect(screen.queryByRole('heading', { level: 3 })).toBeNull()
    fireEvent.change(box, { target: { value: '  Orion Belt ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await tick(0)
    expect(api.rename).toHaveBeenCalledWith('a', 'Orion Belt')
    expect(titles()).toEqual(['Orion Belt'])
    expect(screen.queryByRole('textbox', { name: 'New name' })).toBeNull()
  })

  it('Cancel and Escape put the heading back without a request', async () => {
    mountOne()
    await tick(0)
    fireEvent.click(screen.getByRole('button', { name: 'a' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'New name' }), { target: { value: 'typo' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(titles()).toEqual(['a'])
    fireEvent.click(screen.getByRole('button', { name: 'a' }))
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'New name' }), { key: 'Escape' })
    expect(titles()).toEqual(['a'])
    // A submit that bypasses the disabled Save button (Enter, a script) sends nothing for a blank name.
    fireEvent.click(screen.getByRole('button', { name: 'a' }))
    const box = screen.getByRole('textbox', { name: 'New name' })
    fireEvent.change(box, { target: { value: '   ' } })
    fireEvent.submit(box.closest('form')!)
    expect(api.rename).not.toHaveBeenCalled()
  })

  it('a refused rename shows its sentence on the card and keeps the box for a second try', async () => {
    mountOne()
    await tick(0)
    vi.mocked(api.rename).mockRejectedValue(new ApiError(422, 'title: must not be blank'))
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('a')], next: null })
    fireEvent.click(screen.getByRole('button', { name: 'a' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'New name' }), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await tick(0)
    expect(screen.getByText('title: must not be blank')).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'New name' })).toBeTruthy()
  })
})

describe('ImagesPage gallery copies (#333)', () => {
  const published = {
    published: true,
    exported_at: '2026-09-22T10:05:00Z',
    exported_hash: 'h1',
    annotated_preview_url: '/api/images/x/files/annotated-preview?v=x',
    export_url: '/api/images/x/export?v=x',
  }
  const preparing = (id: string) => image(id, { ...published, gallery: { state: 'preparing', effect: 'no_zoom' } })
  const failed = (id: string) => image(id, { ...published, gallery: { state: 'failed', effect: 'no_zoom' } })
  const fine = (id: string) => image(id, { ...published, gallery: { state: 'ok', effect: null } })
  const notice = () => screen.queryByRole('status')?.textContent ?? null
  const PREPARING = 'Preparing the gallery copies…'
  const FAILED = 'No zoom for visitors: its zoom tiles could not be made.'

  beforeEach(() => {
    vi.mocked(api.config).mockResolvedValue(config)
  })

  it('shows the notice in the singular and the plural, and nothing at zero', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [fine('a')], next: null })
    mount()
    await tick(0)
    expect(notice()).toBeNull()
    cleanup()

    vi.mocked(api.galleryProblems).mockResolvedValue({ failed: 1, preparing: 0 })
    mount()
    await tick(0)
    expect(notice()).toContain('1 published image has a gallery problem.')
    cleanup()

    vi.mocked(api.galleryProblems).mockResolvedValue({ failed: 3, preparing: 0 })
    mount()
    await tick(0)
    expect(notice()).toContain('3 published images have a gallery problem.')
  })

  it('Show them puts the filter in the URL, lists with it, and leaves the notice without that button', async () => {
    vi.mocked(api.listImages).mockResolvedValueOnce({ items: [fine('a'), failed('b')], next: null }).mockResolvedValue({ items: [failed('b')], next: null })
    vi.mocked(api.galleryProblems).mockResolvedValue({ failed: 1, preparing: 0 })
    mountAt('/?q=orion')
    await tick(0)
    fireEvent.click(screen.getByRole('button', { name: 'Show them' }))
    await tick(0)
    expect(screen.getByTestId('url').textContent).toBe('?q=orion&gallery=not_ready')
    expect(api.listImages).toHaveBeenLastCalledWith({ q: 'orion', gallery: 'not_ready' })
    expect(titles()).toEqual(['b'])
    expect(screen.queryByRole('button', { name: 'Show them' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Retry all' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Gallery copies not ready ×' })).toBeTruthy()
  })

  it('a slow first count does not put itself back over a newer one (#355)', async () => {
    let first: (count: { failed: number; preparing: number }) => void = () => {}
    vi.mocked(api.listImages).mockResolvedValue({ items: [preparing('a')], next: null })
    vi.mocked(api.image).mockResolvedValue(preparing('a'))
    vi.mocked(api.galleryProblems)
      .mockReturnValueOnce(new Promise((resolve) => (first = resolve)))
      .mockResolvedValue({ failed: 2, preparing: 1 })
    mount()
    await tick(0)
    expect(notice()).toBeNull()
    await tick(3000) // the poll, which reads the count while copies are being made
    expect(notice()).toContain('2 published images have a gallery problem.')
    first({ failed: 0, preparing: 0 })
    await tick(0)
    expect(notice()).toContain('2 published images have a gallery problem.')
  })

  it('lists without the notice on a server that has no count to give (#355)', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [failed('a')], next: null })
    vi.mocked(api.galleryProblems).mockRejectedValue(new ApiError(404, 'Not Found'))
    mount()
    await tick(0)
    expect(screen.getByText(FAILED)).toBeTruthy()
    expect(notice()).toBeNull()
    expect(screen.queryByText('Not Found')).toBeNull()
  })

  it('Retry all asks the server, then refreshes the list and the count', async () => {
    vi.mocked(api.listImages).mockResolvedValueOnce({ items: [failed('a')], next: null }).mockResolvedValue({ items: [preparing('a')], next: null })
    vi.mocked(api.galleryProblems).mockResolvedValueOnce({ failed: 1, preparing: 0 }).mockResolvedValue({ failed: 0, preparing: 1 })
    vi.mocked(api.galleryRetryAll).mockResolvedValue({ queued: 1 })
    mount()
    await tick(0)
    expect(screen.getByText(FAILED)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry all' }))
    await tick(0)
    expect(api.galleryRetryAll).toHaveBeenCalledTimes(1)
    expect(api.listImages).toHaveBeenCalledTimes(2)
    expect(notice()).toBeNull()
    expect(screen.getByText(PREPARING)).toBeTruthy()
  })

  it('a Retry all that is refused says so and still refreshes', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [failed('a')], next: null })
    vi.mocked(api.galleryProblems).mockResolvedValue({ failed: 1, preparing: 0 })
    vi.mocked(api.galleryRetryAll).mockRejectedValue(new ApiError(500, 'The server could not do that.'))
    mount()
    await tick(0)
    fireEvent.click(screen.getByRole('button', { name: 'Retry all' }))
    await tick(0)
    expect(screen.getByText('The server could not do that.')).toBeTruthy()
    expect(api.listImages).toHaveBeenCalledTimes(2)
    expect((screen.getByRole('button', { name: 'Retry all' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('a preparing row is re-fetched every 3 s, its line goes when it is made, and the poll then stops', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [fine('a'), preparing('b')], next: null })
    vi.mocked(api.galleryProblems).mockResolvedValueOnce({ failed: 0, preparing: 1 }).mockResolvedValue({ failed: 0, preparing: 0 })
    vi.mocked(api.image).mockResolvedValue(fine('b'))
    mount()
    await tick(0)
    expect(screen.getByText(PREPARING)).toBeTruthy()

    await tick(3000)
    expect(api.image).toHaveBeenCalledExactlyOnceWith('b')
    expect(screen.queryByText(PREPARING)).toBeNull()
    expect(api.listImages).toHaveBeenCalledTimes(1) // the list itself was not fetched again
    const asked = vi.mocked(api.galleryProblems).mock.calls.length

    await tick(6000)
    expect(api.image).toHaveBeenCalledTimes(1)
    expect(api.galleryProblems).toHaveBeenCalledTimes(asked)
  })

  it('re-reads the count while anything is preparing, on screen or not, and a rise in failed refreshes the list', async () => {
    // The image being made is beyond Show more: no card of it is on screen.
    vi.mocked(api.listImages).mockImplementation(async (page) => (page?.before ? { items: [fine('z')], next: null } : { items: [fine('a')], next: 'a' }))
    const fromTheTop = () => vi.mocked(api.listImages).mock.calls.filter(([page]) => !page?.before).length
    vi.mocked(api.galleryProblems)
      .mockResolvedValueOnce({ failed: 0, preparing: 1 })
      .mockResolvedValueOnce({ failed: 0, preparing: 1 })
      .mockResolvedValue({ failed: 1, preparing: 0 })
    mount()
    await tick(0)
    expect(notice()).toBeNull()

    await tick(3000)
    expect(api.image).not.toHaveBeenCalled()
    expect(fromTheTop()).toBe(1)
    expect(notice()).toBeNull()

    await tick(3000)
    expect(notice()).toContain('1 published image has a gallery problem.')
    expect(fromTheTop()).toBe(2)

    // Nothing is preparing any more: the poll stops.
    const asked = vi.mocked(api.galleryProblems).mock.calls.length
    await tick(6000)
    expect(api.galleryProblems).toHaveBeenCalledTimes(asked)
  })

  it('a retried card that fails again turns failed without a reload', async () => {
    vi.mocked(api.listImages)
      .mockResolvedValueOnce({ items: [failed('a')], next: null })
      .mockResolvedValueOnce({ items: [preparing('a')], next: null })
      .mockResolvedValue({ items: [failed('a')], next: null })
    vi.mocked(api.galleryProblems)
      .mockResolvedValueOnce({ failed: 1, preparing: 0 })
      .mockResolvedValueOnce({ failed: 0, preparing: 1 })
      .mockResolvedValue({ failed: 1, preparing: 0 })
    vi.mocked(api.galleryRetry).mockResolvedValue(preparing('a'))
    vi.mocked(api.image).mockResolvedValue(failed('a'))
    mount()
    await tick(0)
    fireEvent.click(screen.getByRole('button', { name: 'Retry gallery copies' }))
    await tick(0)
    expect(screen.getByText(PREPARING)).toBeTruthy()
    expect(notice()).toBeNull()

    await tick(3000)
    expect(screen.getByText(FAILED)).toBeTruthy()
    expect(notice()).toContain('1 published image has a gallery problem.')
  })

  it('reads the count while a preparing card is on screen, though the count it holds says nothing is', async () => {
    // The copies were queued after the count was read (another tab's export): the card is
    // followed, so its failure must reach the notice too.
    vi.mocked(api.listImages).mockResolvedValueOnce({ items: [preparing('b')], next: null }).mockResolvedValue({ items: [failed('b')], next: null })
    vi.mocked(api.galleryProblems).mockResolvedValueOnce({ failed: 0, preparing: 0 }).mockResolvedValue({ failed: 1, preparing: 0 })
    vi.mocked(api.image).mockResolvedValue(failed('b'))
    mount()
    await tick(0)
    expect(notice()).toBeNull()
    await tick(3000)
    expect(screen.getByText(FAILED)).toBeTruthy()
    expect(notice()).toContain('1 published image has a gallery problem.')
  })

  it('a poll tick does not throw away a card action\'s refresh that is still on its way', async () => {
    // Copies are being made somewhere off screen, so the poll runs; the list after Unpublish
    // answers slowly and a tick lands in between.
    let answer: (page: { items: ImageOut[]; next: null }) => void = () => {}
    vi.mocked(api.listImages)
      .mockResolvedValueOnce({ items: [fine('a'), fine('b')], next: null })
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    vi.mocked(api.galleryProblems).mockResolvedValue({ failed: 0, preparing: 1 })
    vi.mocked(api.setPublished).mockResolvedValue(image('a'))
    mount()
    await tick(0)
    fireEvent.click(screen.getAllByRole('button', { name: 'Unpublish' })[0]!)
    await tick(3000)
    answer({ items: [fine('b')], next: null })
    await tick(0)
    expect(titles()).toEqual(['b'])
  })

  it('under the filter, the list is fetched again when the last copies are made', async () => {
    vi.mocked(api.listImages).mockResolvedValueOnce({ items: [preparing('a')], next: null }).mockResolvedValue({ items: [], next: null })
    vi.mocked(api.galleryProblems).mockResolvedValueOnce({ failed: 0, preparing: 1 }).mockResolvedValue({ failed: 0, preparing: 0 })
    vi.mocked(api.image).mockResolvedValue(fine('a'))
    mountAt('/?gallery=not_ready')
    await tick(0)
    expect(titles()).toEqual(['a'])
    await tick(3000)
    expect(screen.getByText('No images match.')).toBeTruthy()
  })

  it('a poll for a running solve alone leaves the gallery count alone', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('s', { solve_status: 'solving' })], next: null })
    vi.mocked(api.image).mockResolvedValue(image('s', { solve_status: 'solving' }))
    mount()
    await tick(0)
    const asked = vi.mocked(api.galleryProblems).mock.calls.length
    await tick(6000)
    expect(api.image).toHaveBeenCalledTimes(2)
    expect(api.galleryProblems).toHaveBeenCalledTimes(asked)
  })
})

describe('ImagesPage AI overview line and notice (#385)', () => {
  const on: ConfigOut = { ...config, ai_overview_enabled: true, anthropic_api_key_set: true }
  const published = {
    published: true,
    exported_at: '2026-09-22T10:05:00Z',
    exported_hash: 'h1',
    gallery: { state: 'ok', effect: null } as ImageOut['gallery'],
  }
  const ov = (state: ImageOverview['state'], extra: Partial<ImageOverview> = {}): ImageOverview => ({ state, failure: null, waiting: null, ...extra })
  const withOverview = (id: string, overview: ImageOverview | null) => image(id, { ...published, overview })
  const NO_TEXT = 'Claude returned no text.'
  const BUDGET = "Waiting for next month's budget."
  // The card's line, not the page's notice ("AI overviews are paused.").
  const line = () => screen.queryByText(/^AI overview[ :]/)

  beforeEach(() => {
    vi.mocked(api.config).mockResolvedValue(on)
    vi.mocked(api.aiStatus).mockResolvedValue({ notice: null })
  })

  it('says an overview is being written, with nothing to press', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [withOverview('a', ov('writing'))], next: null })
    vi.mocked(api.image).mockResolvedValue(withOverview('a', ov('writing')))
    mount()
    await tick(0)
    const p = screen.getByText('AI overview: being written…').closest('p')!
    expect(p.className).toBe('gallery-copies meta')
    expect(within(p).queryByRole('button')).toBeNull()
  })

  it('names its Retry apart from the gallery copies one for a screen reader', async () => {
    const both = image('a', { ...published, gallery: { state: 'failed', effect: 'no_zoom' }, overview: ov('failed', { failure: NO_TEXT }) })
    vi.mocked(api.listImages).mockResolvedValue({ items: [both], next: null })
    mount()
    await tick(0)
    const copies = screen.getByRole('button', { name: 'Retry gallery copies' })
    const overview = screen.getByRole('button', { name: 'Retry AI overview' })
    expect(copies).not.toBe(overview)
    expect(copies.textContent).toBe('Retry')
    expect(overview.textContent).toBe('Retry')
  })

  it('says why one failed, as an error, and Retry asks for it again and refreshes', async () => {
    vi.mocked(api.listImages)
      .mockResolvedValueOnce({ items: [withOverview('a', ov('failed', { failure: NO_TEXT }))], next: null })
      .mockResolvedValue({ items: [withOverview('a', ov('queued', { waiting: BUDGET }))], next: null })
    vi.mocked(api.requestOverview).mockResolvedValue(withOverview('a', ov('queued', { waiting: BUDGET })))
    mount()
    await tick(0)
    const p = screen.getByText(`AI overview could not be written: ${NO_TEXT}`).closest('p')!
    expect(p.className).toBe('gallery-copies error')
    fireEvent.click(within(p).getByRole('button', { name: 'Retry AI overview' }))
    await tick(0)
    expect(api.requestOverview).toHaveBeenCalledTimes(1)
    expect(api.requestOverview).toHaveBeenCalledWith('a')
    expect(screen.getByText(`AI overview queued. ${BUDGET}`)).toBeTruthy()
  })

  it("shows a refusal's sentence on the card", async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [withOverview('a', ov('failed', { failure: NO_TEXT }))], next: null })
    vi.mocked(api.requestOverview).mockRejectedValue(new ApiError(409, "This month's AI overview budget is spent."))
    mount()
    await tick(0)
    fireEvent.click(within(line()!.closest('p')!).getByRole('button', { name: 'Retry AI overview' }))
    await tick(0)
    expect(screen.getByText("This month's AI overview budget is spent.")).toBeTruthy()
  })

  it('says nothing for a ready overview, none, or a photo the feature does not cover', async () => {
    vi.mocked(api.listImages).mockResolvedValue({
      items: [withOverview('a', ov('ready')), withOverview('b', ov('none')), withOverview('c', null), image('d', published)],
      next: null,
    })
    mount()
    await tick(0)
    expect(titles()).toHaveLength(4)
    expect(line()).toBeNull()
  })

  it('says nothing on an unpublished card, whatever its payload carries', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('a', { overview: ov('writing') })], next: null })
    vi.mocked(api.image).mockResolvedValue(image('a', { overview: ov('writing') }))
    mount()
    await tick(0)
    expect(line()).toBeNull()
  })

  it('follows a card whose overview is on its way, and shows where it got to', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [withOverview('a', ov('queued'))], next: null })
    vi.mocked(api.image).mockResolvedValue(withOverview('a', ov('ready')))
    mount()
    await tick(0)
    expect(screen.getByText('AI overview: waiting to be written.')).toBeTruthy()
    expect(api.image).not.toHaveBeenCalled()
    await tick(3000)
    expect(api.image).toHaveBeenCalledWith('a')
    expect(line()).toBeNull()
  })

  it('does not follow a card that waits on a reason', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [withOverview('a', ov('queued', { waiting: BUDGET }))], next: null })
    mount()
    await tick(0)
    expect(screen.getByText(`AI overview queued. ${BUDGET}`)).toBeTruthy()
    await tick(9000)
    expect(api.image).not.toHaveBeenCalled()
  })

  const aiNotice = () => screen.queryAllByRole('status').find((n) => n.textContent?.startsWith('AI overviews are paused.')) ?? null

  it("heads the page with the queue's notice and a link to Config", async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [], next: null })
    vi.mocked(api.aiStatus).mockResolvedValue({ notice: 'Anthropic refused the Claude API key.' })
    mount()
    await tick(0)
    const notice = aiNotice()!
    expect(notice.textContent).toContain('AI overviews are paused. Anthropic refused the Claude API key.')
    expect(within(notice).getByRole('link', { name: 'Config' }).getAttribute('href')).toBe('/config')
  })

  it('shows no notice when the queue has none', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [], next: null })
    mount()
    await tick(0)
    expect(api.aiStatus).toHaveBeenCalled()
    expect(aiNotice()).toBeNull()
  })

  it('does not ask for the notice while the feature is off', async () => {
    vi.mocked(api.config).mockResolvedValue(config)
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('a', published)], next: null })
    vi.mocked(api.setPublished).mockResolvedValue(image('a'))
    mount()
    await tick(0)
    fireEvent.click(screen.getByRole('button', { name: 'Unpublish' }))
    await tick(0)
    expect(api.aiStatus).not.toHaveBeenCalled()
    expect(aiNotice()).toBeNull()
  })

  it('still lists when the notice cannot be read', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [withOverview('a', ov('ready'))], next: null })
    vi.mocked(api.aiStatus).mockRejectedValue(new ApiError(500, 'The server could not do that.'))
    mount()
    await tick(0)
    expect(titles()).toEqual(['a'])
    expect(aiNotice()).toBeNull()
    expect(screen.queryByText('The server could not do that.')).toBeNull()
  })

  it('a refresh that reads a cleared notice takes it down', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [withOverview('a', ov('failed', { failure: NO_TEXT }))], next: null })
    let standing: string | null = 'Anthropic refused the Claude API key.'
    vi.mocked(api.aiStatus).mockImplementation(async () => ({ notice: standing }))
    vi.mocked(api.requestOverview).mockResolvedValue(withOverview('a', ov('queued')))
    mount()
    await tick(0)
    expect(aiNotice()).not.toBeNull()
    standing = null
    fireEvent.click(within(line()!.closest('p')!).getByRole('button', { name: 'Retry AI overview' }))
    await tick(0)
    // The notice is read after the refresh's config answer, on its own: one more turn.
    await tick(0)
    expect(aiNotice()).toBeNull()
  })
})

describe('ImagesPage AI overview: presses and readings in order (#385)', () => {
  const on: ConfigOut = { ...config, ai_overview_enabled: true, anthropic_api_key_set: true }
  const failed = image('a', {
    published: true,
    exported_at: '2026-09-22T10:05:00Z',
    exported_hash: 'h1',
    gallery: { state: 'ok', effect: null },
    overview: { state: 'failed', failure: 'Claude returned no text.', waiting: null },
  })

  it('Retry pressed twice sends one request', async () => {
    vi.mocked(api.config).mockResolvedValue(on)
    vi.mocked(api.aiStatus).mockResolvedValue({ notice: null })
    vi.mocked(api.listImages).mockResolvedValue({ items: [failed], next: null })
    vi.mocked(api.requestOverview).mockReturnValue(new Promise(() => {}))
    mount()
    await tick(0)
    const retry = () => within(screen.getByText(/^AI overview could not/).closest('p')!).getByRole('button', { name: 'Retry AI overview' }) as HTMLButtonElement
    fireEvent.click(retry())
    expect(retry().disabled).toBe(true)
    fireEvent.click(retry())
    expect(api.requestOverview).toHaveBeenCalledTimes(1)
  })

  it('an older reading of the notice that answers late does not replace a newer one', async () => {
    vi.mocked(api.config).mockResolvedValue(on)
    vi.mocked(api.listImages).mockResolvedValue({ items: [failed], next: null })
    let late: (s: { notice: string | null }) => void = () => {}
    vi.mocked(api.aiStatus)
      .mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
      .mockResolvedValue({ notice: null })
    vi.mocked(api.requestOverview).mockResolvedValue(failed)
    mount()
    await tick(0)
    // A card action refreshes, which reads the notice again: that newer reading says none.
    fireEvent.click(within(screen.getByText(/^AI overview could not/).closest('p')!).getByRole('button', { name: 'Retry AI overview' }))
    await tick(0)
    await tick(0)
    expect(vi.mocked(api.aiStatus).mock.calls.length).toBeGreaterThan(1)
    await act(async () => late({ notice: 'Anthropic refused the Claude API key.' }))
    expect(screen.queryByText(/AI overviews are paused/)).toBeNull()
  })
})

describe('ImagesPage: select photos and act on them (#513)', () => {
  const geared: ConfigOut = {
    ...config,
    equipment: [{ id: 's50', name: 'S50 Pro', description: '' }],
    equipment_default: 's50',
  }
  const counted = (matched: number, changed = 0, trimmed = 0, applied = false) => ({ matched, changed, trimmed, applied, seen: 'mark' })
  const published = (matched: number, changed: number, applied = false) => ({ matched, changed, skipped: { unsolved: 0, unexported: 0, already: 0 }, applied, seen: 'mark' })
  const bar = () => screen.queryByRole('region', { name: 'Selected photos' })
  const said = () => within(bar()!).getByRole('status').textContent
  const tick_ = (id: string) => fireEvent.click(screen.getByRole('checkbox', { name: `Select ${id}` }))
  const ticked = (id: string) => (screen.getByRole('checkbox', { name: `Select ${id}` }) as HTMLInputElement).checked

  async function listed(path = '/', items = [image('a'), image('b'), image('c')], cfg = geared) {
    vi.mocked(api.listImages).mockResolvedValue({ items, next: null })
    vi.mocked(api.config).mockResolvedValue(cfg)
    vi.mocked(api.setTagsForAll).mockResolvedValue(counted(30))
    mountAt(path)
    await tick(0)
  }

  it('has no bar and no button above the list until a photo is ticked', async () => {
    await listed()
    expect(bar()).toBeNull()
    expect(screen.queryByRole('button', { name: 'Set telescope and site…' })).toBeNull()
    expect(api.setTagsForAll).not.toHaveBeenCalled()
  })

  it('ticks a card by a click on it, counts what matches, and offers the rest', async () => {
    await listed('/?q=veil&published=true')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select a' }).closest('article')!)
    await tick(0)
    expect(ticked('a')).toBe(true)
    expect(said()).toBe('1 selected')
    // How many the list's own search and filters give, loaded or not.
    expect(api.setTagsForAll).toHaveBeenCalledWith({ q: 'veil', published: true }, { trim_titles: false, dry_run: true })
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Select all 30 that match' }))
    expect(said()).toBe('All 30 that match are selected')
    expect(ticked('a') && ticked('b') && ticked('c')).toBe(true)
    // Unticking one goes back to what was ticked by hand, without it.
    tick_('b')
    expect(said()).toBe('1 selected')
    expect([ticked('a'), ticked('b'), ticked('c')]).toEqual([true, false, false])
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Clear' }))
    expect(bar()).toBeNull()
  })

  it('a change of search or filter clears the selection', async () => {
    await listed()
    tick_('a')
    await tick(0)
    expect(bar()).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Solved' }))
    await tick(0)
    expect(bar()).toBeNull()
    expect(ticked('a')).toBe(false)
  })

  it('a selection cleared by a new search does not come back with the old one', async () => {
    await listed()
    tick_('a')
    await tick(0)
    fireEvent.click(screen.getByRole('button', { name: 'Solved' }))
    await tick(0)
    fireEvent.click(screen.getByRole('button', { name: 'Solved' }))
    await tick(0)
    expect(bar()).toBeNull()
    expect(ticked('a')).toBe(false)
  })

  it('says when what matches could not be counted, and counts again on request', async () => {
    await listed()
    vi.mocked(api.setTagsForAll).mockRejectedValueOnce(new ApiError(500, 'Something went wrong on the server.'))
    tick_('a')
    await tick(0)
    expect(within(bar()!).queryByRole('button', { name: /^Select all/ })).toBeNull()
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Count all that match' }))
    await tick(0)
    expect(within(bar()!).getByRole('button', { name: 'Select all 30 that match' })).toBeTruthy()
  })

  it('drops a ticked photo the re-read list no longer holds', async () => {
    await listed()
    tick_('a')
    tick_('b')
    await tick(0)
    expect(said()).toBe('2 selected')
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('b'), image('c')], next: null })
    // Any card action re-reads the list: a rename will do.
    vi.mocked(api.rename).mockResolvedValue(image('c'))
    fireEvent.click(screen.getByRole('button', { name: 'c' }))
    fireEvent.change(screen.getByLabelText('New name'), { target: { value: 'cc' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await tick(0)
    await tick(0)
    expect(said()).toBe('1 selected')
    // Back in the list, it is a photo like any other: not ticked again by itself.
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('a'), image('b'), image('c')], next: null })
    fireEvent.click(screen.getByRole('button', { name: 'c' }))
    fireEvent.change(screen.getByLabelText('New name'), { target: { value: 'ccc' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await tick(0)
    await tick(0)
    expect(said()).toBe('1 selected')
    expect(ticked('a')).toBe(false)
  })

  it('keeps a tick on a photo that a re-read pushed off the loaded page: more of the list is still to come', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('a'), image('b'), image('c')], next: 'c' })
    vi.mocked(api.config).mockResolvedValue(geared)
    vi.mocked(api.setTagsForAll).mockResolvedValue(counted(30))
    mountAt('/')
    await tick(0)
    tick_('b')
    tick_('c')
    await tick(0)
    // A new photo on top: the same number of rows is read again, and "c" falls off the end.
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('new'), image('a'), image('b')], next: 'b' })
    vi.mocked(api.rename).mockResolvedValue(image('a'))
    fireEvent.click(screen.getByRole('button', { name: 'a' }))
    fireEvent.change(screen.getByLabelText('New name'), { target: { value: 'aa' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await tick(0)
    await tick(0)
    expect(screen.queryByRole('checkbox', { name: 'Select c' })).toBeNull()
    // Still selected, and the bar says that one of them is not in view.
    expect(said()).toBe('2 selected, 1 not shown')
  })

  it('a ticked card that is deleted from its own button is let go of, whatever is loaded', async () => {
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('a'), image('b'), image('c')], next: 'c' })
    vi.mocked(api.config).mockResolvedValue(geared)
    vi.mocked(api.setTagsForAll).mockResolvedValue(counted(30))
    const gone = vi.spyOn(api, 'deleteImage').mockResolvedValue(undefined)
    mountAt('/')
    await tick(0)
    tick_('a')
    tick_('b')
    await tick(0)
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('b'), image('c'), image('d')], next: 'd' })
    const card = screen.getByRole('checkbox', { name: 'Select a' }).closest('article')!
    fireEvent.click(within(card).getByRole('button', { name: 'Delete' }))
    fireEvent.click(within(within(card).getByRole('group', { name: 'Delete' })).getByRole('button', { name: 'Delete' }))
    await tick(0)
    await tick(0)
    gone.mockRestore()
    expect(said()).toBe('1 selected')
  })

  it('two ticked cards deleted one right after the other are both let go of, and a tick made meanwhile is kept', async () => {
    // A full page with more to come, as the list reads it: fewer rows would be read again to fill the page.
    const filler = (from: number) => Array.from({ length: 24 - 3 }, (_, i) => image(`f${from + i}`))
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('a'), image('b'), image('c'), ...filler(0)], next: 'f20' })
    vi.mocked(api.config).mockResolvedValue(geared)
    vi.mocked(api.setTagsForAll).mockResolvedValue(counted(30))
    const done: (() => void)[] = []
    const gone = vi.spyOn(api, 'deleteImage').mockImplementation(() => new Promise<void>((resolve) => done.push(resolve)))
    mountAt('/')
    await tick(0)
    tick_('a')
    tick_('b')
    await tick(0)
    const confirmDelete = (id: string) => {
      const card = screen.getByRole('checkbox', { name: `Select ${id}` }).closest('article')!
      fireEvent.click(within(card).getByRole('button', { name: 'Delete' }))
      fireEvent.click(within(within(card).getByRole('group', { name: 'Delete' })).getByRole('button', { name: 'Delete' }))
    }
    confirmDelete('a')
    confirmDelete('b')
    tick_('c') // while both deletes are on their way
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('c'), ...filler(0), image('f21'), image('f22')], next: 'f22' })
    await act(async () => done.forEach((resolve) => resolve()))
    await tick(0)
    await tick(0)
    gone.mockRestore()
    expect(said()).toBe('1 selected')
    expect(ticked('c')).toBe(true)
  })

  it('sets the telescope of the ticked photos by id, then says what happened and lets go of them', async () => {
    await listed()
    tick_('a')
    tick_('c')
    await tick(0)
    vi.mocked(api.setTagsFor).mockResolvedValue(counted(2, 2))
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Set telescope and site…' }))
    await tick(0)
    expect(screen.getByText('For the 2 photos you selected.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Telescope', { selector: '.bulk-tags-dialog select' }), { target: { value: 's50' } })
    await tick(300)
    expect(api.setTagsFor).toHaveBeenLastCalledWith({ ids: ['a', 'c'] }, { equipment_id: 's50', trim_titles: false, dry_run: true })
    const lists = vi.mocked(api.listImages).mock.calls.length
    vi.mocked(api.setTagsFor).mockResolvedValue(counted(2, 2, 0, true))
    fireEvent.click(screen.getByRole('button', { name: 'Set for 2 photos' }))
    await tick(0)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(vi.mocked(api.listImages).mock.calls.length).toBeGreaterThan(lists)
    const line = screen.getByText('2 photos changed telescope or site.')
    expect(line.getAttribute('role')).toBe('status')
    // The bar that opened the dialog is gone with the selection: the focus has a home.
    expect(bar()).toBeNull()
    expect(document.activeElement).toBe(line)
    // It was about that search: a new one does not carry it along.
    fireEvent.click(screen.getByRole('button', { name: 'Solved' }))
    await tick(0)
    expect(screen.queryByText(/changed telescope or site/)).toBeNull()
  })

  it('for all that match the tag dialog goes by the list’s search and filters', async () => {
    await listed('/?q=veil')
    tick_('a')
    await tick(0)
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Select all 30 that match' }))
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Set telescope and site…' }))
    await tick(0)
    expect(screen.getByText('For the 30 photos that match the search and filters.')).toBeTruthy()
    expect(api.setTagsFor).not.toHaveBeenCalled()
  })

  it('leaves the tag action out when Config has no telescope and no site', async () => {
    await listed('/', [image('a')], config)
    tick_('a')
    await tick(0)
    expect(within(bar()!).queryByRole('button', { name: 'Set telescope and site…' })).toBeNull()
    expect(within(bar()!).getByRole('button', { name: 'Publish' })).toBeTruthy()
  })

  it('publishes the ticked photos after its count, and says what happened', async () => {
    await listed()
    tick_('b')
    await tick(0)
    vi.mocked(api.setPublishedFor).mockResolvedValue(published(1, 1))
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Publish' }))
    await tick(0)
    expect(api.setPublishedFor).toHaveBeenCalledWith({ ids: ['b'] }, { published: true, dry_run: true })
    vi.mocked(api.setPublishedFor).mockResolvedValue(published(1, 1, true))
    fireEvent.click(screen.getByRole('button', { name: 'Publish 1 photo' }))
    await tick(0)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText('1 photo published.')).toBeTruthy()
    expect(bar()).toBeNull()
  })

  it('unpublishes all that match by the list’s filters', async () => {
    await listed('/?published=true')
    tick_('a')
    await tick(0)
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Select all 30 that match' }))
    vi.mocked(api.setPublishedFor).mockResolvedValue(published(30, 30))
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Unpublish' }))
    await tick(0)
    expect(api.setPublishedFor).toHaveBeenCalledWith({ page: { published: true } }, { published: false, dry_run: true })
    expect(screen.getByText('Unpublish 30 photos? Visitors will no longer see them.')).toBeTruthy()
  })

  it('deletes the ticked photos after its count, says what happened and lets go of them', async () => {
    await listed()
    tick_('a')
    tick_('c')
    await tick(0)
    vi.mocked(api.deleteFor).mockResolvedValue({ matched: 2, published: 0, applied: false, seen: 'mark' })
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Delete…' }))
    await tick(0)
    expect(api.deleteFor).toHaveBeenCalledWith(['a', 'c'], { dry_run: true })
    const lists = vi.mocked(api.listImages).mock.calls.length
    vi.mocked(api.deleteFor).mockResolvedValue({ matched: 2, published: 0, applied: true, seen: 'mark' })
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('b')], next: null })
    fireEvent.click(screen.getByRole('button', { name: 'Delete 2 photos' }))
    await tick(0)
    await tick(0)
    expect(api.deleteFor).toHaveBeenLastCalledWith(['a', 'c'], { dry_run: false, expect: { matched: 2, published: 0, seen: 'mark' } })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(vi.mocked(api.listImages).mock.calls.length).toBeGreaterThan(lists)
    expect(screen.getByText('2 photos deleted.')).toBeTruthy()
    expect(bar()).toBeNull()
    expect(ticked('b')).toBe(false)
  })

  it('never deletes all that match: the button is off and no request is made', async () => {
    await listed()
    tick_('a')
    await tick(0)
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Select all 30 that match' }))
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Delete…' }))
    await tick(0)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.deleteFor).not.toHaveBeenCalled()
  })

  it('leaves a ticked photo that is not on the page out of a delete, and says so', async () => {
    const filler = (from: number) => Array.from({ length: 24 - 3 }, (_, i) => image(`f${from + i}`))
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('a'), image('b'), image('c'), ...filler(0)], next: 'f20' })
    vi.mocked(api.config).mockResolvedValue(geared)
    vi.mocked(api.setTagsForAll).mockResolvedValue(counted(30))
    mountAt('/')
    await tick(0)
    tick_('a')
    tick_('b')
    await tick(0)
    // "a" is pushed off the loaded page by a re-read; it stays ticked, but is not in view.
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('new'), image('b'), image('c'), ...filler(0)], next: 'f20' })
    vi.mocked(api.rename).mockResolvedValue(image('c'))
    fireEvent.click(screen.getByRole('button', { name: 'c' }))
    fireEvent.change(screen.getByLabelText('New name'), { target: { value: 'cc' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await tick(0)
    await tick(0)
    expect(said()).toBe('2 selected, 1 not shown')
    vi.mocked(api.deleteFor).mockResolvedValue({ matched: 1, published: 0, applied: false, seen: 'mark' })
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Delete…' }))
    await tick(0)
    expect(api.deleteFor).toHaveBeenCalledWith(['b'], { dry_run: true })
    expect(screen.getByText('1 selected photo is not shown here and is left alone.')).toBeTruthy()
    // Left alone means left selected, too: only what was deleted is let go of.
    vi.mocked(api.deleteFor).mockResolvedValue({ matched: 1, published: 0, applied: true, seen: 'mark' })
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('new'), image('c'), ...filler(0), image('f21')], next: 'f21' })
    fireEvent.click(screen.getByRole('button', { name: 'Delete 1 photo' }))
    await tick(0)
    await tick(0)
    expect(screen.getByText('1 photo deleted.')).toBeTruthy()
    expect(said()).toBe('1 selected, 1 not shown')
  })

  it('lets go of ticked photos that a delete’s recount finds gone, though more of the list is still to come', async () => {
    const filler = Array.from({ length: 22 }, (_, i) => image(`f${i}`))
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('a'), image('b'), ...filler], next: 'f21' })
    vi.mocked(api.config).mockResolvedValue(geared)
    vi.mocked(api.setTagsForAll).mockResolvedValue(counted(30))
    mountAt('/')
    await tick(0)
    tick_('a')
    tick_('b')
    await tick(0)
    // The delete goes through, but its answer is lost; the recount then finds neither photo.
    vi.mocked(api.deleteFor)
      .mockResolvedValueOnce({ matched: 2, published: 0, applied: false, seen: 'mark' })
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ matched: 0, published: 0, applied: false, seen: 'mark' })
    vi.mocked(api.listImages).mockResolvedValue({ items: [...filler, image('g1'), image('g2')], next: 'g2' })
    // Focused as a keyboard or Chrome press leaves it: the dialog hands the focus back
    // to this button, which by then is gone with the bar.
    within(bar()!).getByRole<HTMLButtonElement>('button', { name: 'Delete…' }).focus()
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Delete…' }))
    await tick(0)
    fireEvent.click(screen.getByRole('button', { name: 'Delete 2 photos' }))
    await tick(0)
    await tick(0)
    expect(screen.getByText('These photos no longer exist.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(bar()).toBeNull()
    // The bar the dialog would hand the focus back to is gone: the first card has it (#524).
    await tick(0)
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Select f0' }))
  })

  it('a dialog closed over an empty list leaves the focus on the list, not on the page', async () => {
    await listed('/', [image('a')])
    tick_('a')
    await tick(0)
    vi.mocked(api.deleteFor).mockResolvedValue({ matched: 0, published: 0, applied: false, seen: 'x' })
    vi.mocked(api.listImages).mockResolvedValue({ items: [], next: null })
    within(bar()!).getByRole<HTMLButtonElement>('button', { name: 'Delete…' }).focus()
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Delete…' }))
    await tick(0)
    await tick(0)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await tick(0)
    expect(bar()).toBeNull()
    expect(document.activeElement?.className).toBe('images')
  })

  it('a dialog cancelled with the bar still there moves no focus to a card', async () => {
    // Safari does not focus a button that is pressed, so the dialog has nothing to hand
    // the focus back to and it stays on the page: as before the dialog, and no scroll.
    await listed()
    tick_('c')
    await tick(0)
    ;(document.activeElement as HTMLElement | null)?.blur()
    vi.mocked(api.setPublishedFor).mockResolvedValue(published(1, 1))
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Unpublish' }))
    await tick(0)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await tick(0)
    expect(bar()).not.toBeNull()
    expect(document.activeElement).toBe(document.body)
  })

  it('the bar takes the number a dialog counted for all that match', async () => {
    await listed('/?published=true')
    tick_('a')
    await tick(0)
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Select all 30 that match' }))
    expect(said()).toBe('All 30 that match are selected')
    // One more was published since the bar counted.
    vi.mocked(api.setPublishedFor).mockResolvedValue(published(31, 31))
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Unpublish' }))
    await tick(0)
    expect(screen.getByText('Unpublish 31 photos? Visitors will no longer see them.')).toBeTruthy()
    expect(said()).toBe('All 31 that match are selected')
    // A dialog about ticked photos counts those, which is not what matches: the bar keeps
    // its own count (30 again, read afresh with the new selection).
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Clear' }))
    tick_('a')
    await tick(0)
    vi.mocked(api.setPublishedFor).mockResolvedValue(published(1, 1))
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Unpublish' }))
    await tick(0)
    expect(within(bar()!).getByRole('button', { name: 'Select all 30 that match' })).toBeTruthy()
  })

  it('says what a bulk write did under the search the page is on when it lands', async () => {
    // The browser's Back while a write is on its way changes the search under the dialog.
    function Back() {
      const navigate = useNavigate()
      return <button data-testid="back" onClick={() => void navigate('/?q=elsewhere')} />
    }
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('a'), image('b')], next: null })
    vi.mocked(api.config).mockResolvedValue(geared)
    vi.mocked(api.setTagsForAll).mockResolvedValue(counted(30))
    render(
      <MemoryRouter initialEntries={['/']}>
        <ImagesPage health={health} refreshHealth={vi.fn(async () => health)} />
        <Back />
      </MemoryRouter>,
    )
    await tick(0)
    tick_('a')
    await tick(0)
    let land: (v: ReturnType<typeof published>) => void = () => {}
    vi.mocked(api.setPublishedFor)
      .mockResolvedValueOnce(published(1, 1))
      .mockReturnValueOnce(new Promise((resolve) => (land = resolve)))
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Publish' }))
    await tick(0)
    fireEvent.click(screen.getByRole('button', { name: 'Publish 1 photo' }))
    fireEvent.click(screen.getByTestId('back'))
    await tick(0)
    await act(async () => land(published(1, 1, true)))
    await tick(0)
    expect(screen.getByText('1 photo published.')).toBeTruthy()
  })

  it('a refused write keeps the selection and re-reads the list', async () => {
    await listed()
    tick_('a')
    await tick(0)
    vi.mocked(api.setPublishedFor)
      .mockResolvedValueOnce(published(1, 1))
      .mockRejectedValueOnce(new ApiError(409, 'The photos have changed since they were counted. Check the numbers again.'))
      .mockResolvedValue(published(1, 0))
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Publish' }))
    await tick(0)
    const lists = vi.mocked(api.listImages).mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Publish 1 photo' }))
    await tick(0)
    expect(screen.getByRole('dialog', { name: 'Publish photos' })).toBeTruthy()
    expect(vi.mocked(api.listImages).mock.calls.length).toBeGreaterThan(lists)
    expect(said()).toBe('1 selected')
  })

  it('an open dialog stays about the photos it was opened for, even when the list lets go of them', async () => {
    await listed()
    tick_('a')
    await tick(0)
    vi.mocked(api.setPublishedFor)
      .mockResolvedValueOnce(published(1, 1))
      .mockRejectedValueOnce(new ApiError(409, 'The photos have changed since they were counted. Check the numbers again.'))
      .mockResolvedValue(published(0, 0))
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Publish' }))
    await tick(0)
    // Deleted elsewhere: the re-read after the refusal no longer has it.
    vi.mocked(api.listImages).mockResolvedValue({ items: [image('b'), image('c')], next: null })
    fireEvent.click(screen.getByRole('button', { name: 'Publish 1 photo' }))
    await tick(0)
    await tick(0)
    expect(bar()).toBeNull()
    // Counted again for the same photo, never for an empty list of them.
    for (const [target] of vi.mocked(api.setPublishedFor).mock.calls) expect(target).toEqual({ ids: ['a'] })
    expect(screen.getByText('There are no photos to publish.')).toBeTruthy()
  })
})
