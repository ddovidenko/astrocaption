// @vitest-environment jsdom
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useImperativeHandle } from 'react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, type GalleryItem, type ImageOut, type ImageOverview, type GalleryNeighbours, type TileSet } from '../api'
import type { ZoomViewerProps } from '../gallery/ZoomViewer'
import { IDLE_MS } from '../gallery/useIdle'
import { forget as forgetAddresses } from '../gallery/addresses'
import { galleryItem } from './galleryTestItem'
import GalleryImagePage, { NEIGHBOURS_RETRIES, NEIGHBOURS_RETRY_MS, TILES_RETRIES, TILES_RETRY_MS } from './GalleryImagePage'
import GalleryImageRoute from './GalleryImageRoute'

vi.mock('../api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api')>()
  return { ...real, api: { ...real.api, galleryImage: vi.fn(), galleryNeighbours: vi.fn(), ownerOverview: vi.fn(), overviewAverage: vi.fn(), requestOverview: vi.fn() } }
})

/** The real viewer needs a canvas (and is covered by ZoomViewer.test.tsx and the browser
 *  suite); this stand-in shows what the page hands it and lets a test speak for it. */
const seen = vi.hoisted(() => ({
  props: null as ZoomViewerProps | null,
  handle: { zoomIn: vi.fn(), zoomOut: vi.fn(), fit: vi.fn(), actual: vi.fn(), pan: vi.fn() },
}))
vi.mock('../gallery/ZoomViewer', () => ({
  default: function Stand(props: ZoomViewerProps) {
    seen.props = props
    useImperativeHandle(props.ref, () => seen.handle, [])
    return <div data-testid="zoom-stage" data-labels={String(props.labels)} />
  },
}))

/** The panel reads and draws on its own (OverviewPanel.test.tsx); here it only shows whose
 *  overview the page opened and lets a test press its close button or say the text is gone. */
vi.mock('../gallery/OverviewPanel', () => ({
  OVERVIEW_POLL_MS: 5000,
  default: function Stand(props: {
    of: string
    writing?: boolean
    onClose(): void
    onGone(of: string): void
    owner?: { state: { state: string; waiting: string | null }; averageUsd: number | null; pending: boolean; problem: string | null; onAsk(): void }
    fresh?: number
    hold?: boolean
  }) {
    return (
      <aside
        className="overview-panel"
        data-testid="overview-panel"
        data-of={props.of}
        data-writing={String(props.writing ?? false)}
        data-owner={props.owner?.state.state ?? ''}
        data-average={String(props.owner?.averageUsd ?? '')}
        data-fresh={String(props.fresh ?? 0)}
        data-hold={String(props.hold ?? false)}
        data-pending={String(props.owner?.pending ?? false)}
        data-problem={props.owner?.problem ?? ''}
      >
        <header data-testid="overview-header">The sheet's header</header>
        <button onClick={props.onClose}>Close the overview</button>
        <button onClick={() => props.owner?.onAsk()}>ask</button>
        <button onClick={() => props.onGone(props.of)}>gone</button>
        <button onClick={() => props.onGone('another')}>another gone</button>
        <div className="overview-body" data-testid="overview-body">
          <a href="https://example.org">a source</a>
        </div>
      </aside>
    )
  },
}))

/** A picture with no place in any list, which is all the tests before Previous / Next need. */
const ALONE: GalleryNeighbours = { previous: null, next: null, position: null, total: 0 }

beforeEach(() => {
  vi.mocked(api.galleryNeighbours).mockResolvedValue(ALONE)
  // Signed in, nothing covers the photo unless a test says so.
  vi.mocked(api.ownerOverview).mockResolvedValue(null)
  vi.mocked(api.overviewAverage).mockResolvedValue(null)
})

afterEach(() => {
  cleanup()
  forgetAddresses() // the addresses a test's pictures had are not the next test's
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.mocked(api.galleryImage).mockReset()
  vi.mocked(api.galleryNeighbours).mockReset()
  vi.mocked(api.ownerOverview).mockReset()
  vi.mocked(api.overviewAverage).mockReset()
  vi.mocked(api.requestOverview).mockReset()
  Object.values(seen.handle).forEach((fn) => fn.mockReset())
  seen.props = null
})

const tiles: TileSet = { width: 3000, height: 2000, tile_size: 512, levels: 4, url: '/t/{level}/{col}_{row}?v=1' }
const item: GalleryItem = { ...galleryItem, zoom: { annotated: tiles, plain: null } }

/** A way to another picture without leaving the page, as Back/Forward (and, later, Next) are. */
function Other() {
  const navigate = useNavigate()
  return (
    <>
      <button onClick={() => void navigate('/gallery/img-2')}>Other picture</button>
      <button onClick={() => void navigate('/gallery/img-3')}>Third picture</button>
    </>
  )
}

/** Where the router is. */
function Where() {
  const { pathname, search } = useLocation()
  return <span data-testid="where">{pathname + search}</span>
}
const where = () => screen.getByTestId('where').textContent

function renderAt(path: string, owner = false) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Other />
      <Where />
      <Routes>
        <Route path="/gallery" element={<p>The list</p>} />
        <Route path="/gallery/:id" element={<GalleryImagePage siteTitle="Sky" owner={owner} />} />
      </Routes>
    </MemoryRouter>,
  )
}

async function open(got: GalleryItem = item, owner = false) {
  vi.mocked(api.galleryImage).mockResolvedValue(got)
  const view = renderAt('/gallery/img-1', owner)
  await screen.findByTestId('zoom-stage')
  return view
}

const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(document.body, { key: k, ...init })
const labels = () => screen.getByRole('button', { name: /^Labels/ })
const faded = () => document.querySelector('.viewer')!.classList.contains('idle')
const off = (name: string) => screen.getByRole('button', { name }).getAttribute('aria-disabled') === 'true'
const COULD_NOT_LOAD = 'The picture could not be loaded. Check your connection and reload the page.'

describe('GalleryImagePage', () => {
  it('names the image in the document title while it is open, as the server-filled shell does', async () => {
    document.title = 'Sky'
    const { unmount } = await open()
    expect(document.title).toBe('Orion · Sky')
    unmount()
    expect(document.title).toBe('Sky')
  })

  it('names the day the photo was taken in place of the upload day, when its file says (#535)', async () => {
    await open({ ...item, taken_on: '2026-09-18' })
    expect(screen.getByText('taken 18 Sep 2026').getAttribute('datetime')).toBe('2026-09-18')
    expect(screen.queryByText(/^uploaded /)).toBeNull()
  })

  it('shows the title, the upload day, the download with its size and the way back', async () => {
    await open()
    expect(screen.getByRole('heading', { name: 'Orion' })).toBeTruthy()
    expect(screen.getByText('uploaded 21 Sep 2026')).toBeTruthy()
    const download = screen.getByRole('link', { name: 'Download annotated image (3000 × 2000)' })
    expect(download.getAttribute('href')).toBe(item.export_url)
    expect(screen.getByRole('link', { name: 'Back to the gallery' }).getAttribute('href')).toBe('/gallery')
  })

  describe('the download follows the Labels switch (#437)', () => {
    const plain = '/api/gallery/img-1/files/plain-export?v=x'
    const link = () => screen.getByRole('link', { name: /^Download/ })

    it('with Labels off it is the image without labels, and the annotated one again with Labels on', async () => {
      await open({ ...item, plain_export_url: plain })
      expect(link().getAttribute('href')).toBe(item.export_url)
      fireEvent.click(labels())
      expect(link().getAttribute('aria-label')).toBe('Download image without labels (3000 × 2000)')
      expect(link().getAttribute('title')).toBe('Download the image without labels at full resolution')
      expect(link().getAttribute('href')).toBe(plain)
      fireEvent.click(labels())
      expect(link().getAttribute('aria-label')).toBe('Download annotated image (3000 × 2000)')
      expect(link().getAttribute('href')).toBe(item.export_url)
    })

    it('stays the annotated image with Labels off where the owner allows no unlabelled download', async () => {
      for (const got of [{ ...item, plain_export_url: null }, item]) {
        const { unmount } = await open(got)
        fireEvent.click(labels())
        expect(link().getAttribute('aria-label')).toBe('Download annotated image (3000 × 2000)')
        expect(link().getAttribute('href')).toBe(item.export_url)
        unmount()
      }
    })

    it('is offered with Labels off even while the annotated download is still being made', async () => {
      await open({ ...item, export_url: null, plain_export_url: plain })
      expect(screen.queryByRole('link', { name: /^Download/ })).toBeNull()
      fireEvent.click(labels())
      expect(link().getAttribute('href')).toBe(plain)
    })
  })

  it('says when the image is not published', async () => {
    vi.mocked(api.galleryImage).mockRejectedValue(new ApiError(404, 'Image not found.'))
    renderAt('/gallery/nope')
    expect(await screen.findByText('This image is not published.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Back to the gallery' })).toBeTruthy()
  })

  it('hands the viewer the annotated picture alone at first: its preview, and the tiles there are (#342)', async () => {
    await open()
    expect(seen.props).toMatchObject({
      of: item.id,
      plain: null,
      annotated: { preview: item.annotated_preview_url, tiles },
      width: 3000,
      labels: true,
    })
  })

  describe('the unlabelled picture (#342)', () => {
    const unlabelled = { preview: item.preview_url, tiles: null }

    it('is handed over when Labels is turned off, and stays once it is on again', async () => {
      await open()
      key('l')
      expect(seen.props).toMatchObject({ labels: false, plain: unlabelled })
      key('l')
      expect(seen.props).toMatchObject({ labels: true, plain: unlabelled })
    })

    it('gets a head start when the pointer reaches the switch, with the labels still on', async () => {
      await open()
      fireEvent.pointerEnter(labels(), { pointerType: 'mouse' })
      expect(seen.props).toMatchObject({ labels: true, plain: unlabelled })
    })

    it('gets one when the keyboard reaches the switch', async () => {
      await open()
      fireEvent.focus(labels())
      expect(seen.props).toMatchObject({ labels: true, plain: unlabelled })
    })

    it('gets none from a finger, which arrives with the press itself', async () => {
      await open()
      fireEvent.pointerEnter(labels(), { pointerType: 'touch' })
      expect(seen.props!.plain).toBeNull()
    })

    const NOT_LOADED = 'The picture without labels could not be loaded.'

    it('that will not load after Labels was turned off: the labelled picture stays, the switch goes back on and says why', async () => {
      await open()
      key('l')
      await act(async () => {
        seen.props!.onPlainError()
        await Promise.resolve()
      })
      expect(seen.props).toMatchObject({ labels: true, plain: null })
      expect(labels().getAttribute('aria-pressed')).toBe('true')
      expect(screen.getByRole('status').textContent).toBe(NOT_LOADED)
      expect(screen.getByRole('status').classList.contains('shown')).toBe(true)
      expect(screen.getByTestId('zoom-stage')).toBeTruthy()
      expect(screen.queryByText(COULD_NOT_LOAD)).toBeNull()
    })

    it('that will not load on a head start alone: nothing is said, the picture stays as it was', async () => {
      await open()
      fireEvent.pointerEnter(labels(), { pointerType: 'mouse' })
      act(() => seen.props!.onPlainError())
      expect(seen.props).toMatchObject({ labels: true, plain: null })
      expect(screen.getByRole('status').textContent).toBe('')
      expect(screen.queryByText(COULD_NOT_LOAD)).toBeNull()
    })

    it('says the same when the item cannot be read again either (a dropped connection)', async () => {
      await open()
      key('l')
      vi.mocked(api.galleryImage).mockRejectedValue(new Error('offline'))
      await act(async () => {
        seen.props!.onPlainError()
        await Promise.resolve()
      })
      expect(await screen.findByText(NOT_LOADED)).toBeTruthy()
      expect(seen.props).toMatchObject({ labels: true, plain: null })
    })

    it('says the image is not published when that is why it will not load', async () => {
      await open()
      key('l')
      vi.mocked(api.galleryImage).mockRejectedValue(new ApiError(404, 'Image not found.'))
      await act(async () => {
        seen.props!.onPlainError()
        await Promise.resolve()
      })
      expect(await screen.findByText('This image is not published.')).toBeTruthy()
    })

    it('a turn of the switch as a failed head start lands still asks again: the viewer gets a new object', async () => {
      await open()
      fireEvent.pointerEnter(labels(), { pointerType: 'mouse' })
      const first = seen.props!.plain
      act(() => {
        seen.props!.onPlainError()
        key('l')
      })
      expect(seen.props).toMatchObject({ labels: false, plain: unlabelled })
      expect(seen.props!.plain).not.toBe(first)
    })

    it('is asked for again at the next turn of the switch', async () => {
      await open()
      key('l')
      act(() => seen.props!.onPlainError())
      key('l')
      expect(seen.props).toMatchObject({ labels: false, plain: unlabelled })
    })
  })

  it('offers no download while the item has none (a watermarked copy still being made)', async () => {
    await open({ ...item, export_url: null })
    expect(screen.queryByRole('link', { name: /^Download/ })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Orion' })).toBeTruthy()
  })

  it('hands the viewer the unlabelled tiles when the item has them', async () => {
    const plain: TileSet = { ...tiles, url: '/t/plain/{level}/{col}_{row}?v=jpeg-90-444' }
    await open({ ...item, zoom: { annotated: tiles, plain } })
    key('l')
    expect(seen.props!.plain).toEqual({ preview: item.preview_url, tiles: plain })
  })

  it('opens on the previews alone while no tiles have been cut', async () => {
    await open(galleryItem)
    expect(seen.props).toMatchObject({ plain: null, annotated: { tiles: null } })
    expect(labels().getAttribute('aria-pressed')).toBe('true')
  })

  it('the Labels switch and the L key turn the labels off and on', async () => {
    await open()
    fireEvent.click(labels())
    expect(labels().getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByTestId('zoom-stage').dataset.labels).toBe('false')
    expect(screen.getByRole('status').textContent).toBe('Labels off')
    key('l')
    expect(labels().getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('status').textContent).toBe('Labels on')
    key('L')
    expect(screen.getByTestId('zoom-stage').dataset.labels).toBe('false')
  })

  it('+, −, 0 and 1 drive the viewer, and so do the buttons', async () => {
    await open()
    key('+')
    key('=')
    key('-')
    key('0')
    key('1')
    expect(seen.handle.zoomIn).toHaveBeenCalledTimes(2)
    expect(seen.handle.zoomOut).toHaveBeenCalledTimes(1)
    expect(seen.handle.fit).toHaveBeenCalledTimes(1)
    expect(seen.handle.actual).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('group', { name: 'Zoom' })).toBeTruthy()
    // The step buttons wait for the viewer's first report: before it, neither way is known to be open.
    act(() => seen.props!.onZoom({ share: 0.5, atMin: false, atMax: false }))
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    fireEvent.click(screen.getByRole('button', { name: 'Fit' }))
    fireEvent.click(screen.getByRole('button', { name: '100%' }))
    expect(seen.handle.zoomIn).toHaveBeenCalledTimes(3)
    expect(seen.handle.zoomOut).toHaveBeenCalledTimes(2)
    expect(seen.handle.fit).toHaveBeenCalledTimes(2)
    expect(seen.handle.actual).toHaveBeenCalledTimes(2)
  })

  it('shows the zoom the viewer reports and disables the step it cannot take', async () => {
    await open()
    act(() => seen.props!.onZoom({ share: 0.125, atMin: true, atMax: false }))
    expect(screen.getByTestId('zoom-readout').textContent).toBe('13%')
    expect(off('Zoom out')).toBe(true)
    expect(off('Zoom in')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    expect(seen.handle.zoomOut).not.toHaveBeenCalled()
    act(() => seen.props!.onZoom({ share: 1, atMin: false, atMax: true }))
    expect(screen.getByTestId('zoom-readout').textContent).toBe('100%')
    expect(off('Zoom in')).toBe(true)
  })

  it('Escape goes back to the gallery', async () => {
    await open()
    key('Escape')
    expect(await screen.findByText('The list')).toBeTruthy()
  })

  describe('the telescope and the site (#510)', () => {
    const tagged: GalleryItem = {
      ...item,
      equipment: { name: 'Seestar S30', description: 'ZWO, alt-az' },
      site: { name: 'Cherry Springs Park, PA', latitude: 41.6628, longitude: -77.8236 },
    }

    it('leaves the bar as it was for a photo with neither', async () => {
      await open()
      const what = document.querySelector('.viewer-what')!
      expect(what.classList.contains('with-details')).toBe(false)
      expect(what.querySelector('.viewer-sub, .viewer-tags')).toBeNull()
      expect([...what.children].map((el) => el.tagName)).toEqual(['H2', 'TIME'])
    })

    it('puts them on a line under the title', async () => {
      await open(tagged)
      const what = document.querySelector('.viewer-what')!
      expect(what.classList.contains('with-details')).toBe(true)
      const line = what.querySelector('.viewer-sub')!
      expect(line.querySelector('time')).toBeTruthy()
      expect(line.textContent).toContain('Seestar S30')
      expect(line.textContent).toContain('Cherry Springs Park, PA')
    })

    it('Escape closes an open popover first, and only then leaves', async () => {
      await open(tagged)
      const telescope = screen.getByRole('button', { name: 'Seestar S30' })
      fireEvent.click(telescope)
      expect(screen.getByRole('dialog', { name: 'About Seestar S30' })).toBeTruthy()
      key('Escape')
      expect(screen.queryByRole('dialog', { name: 'About Seestar S30' })).toBeNull()
      expect(screen.queryByText('The list')).toBeNull()
      expect(document.activeElement).toBe(telescope)
      key('Escape')
      expect(await screen.findByText('The list')).toBeTruthy()
    })

    it('keeps the controls shown while a popover is open', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      try {
        await open(tagged)
        fireEvent.click(screen.getByRole('button', { name: 'Cherry Springs Park, PA' }))
        await act(async () => {
          await vi.advanceTimersByTimeAsync(60_000)
        })
        expect(faded()).toBe(false)
        expect(screen.getByRole('dialog', { name: 'Where Cherry Springs Park, PA is' })).toBeTruthy()
      } finally {
        vi.useRealTimers()
      }
    })

    it('only Escape closes it from the keyboard: Enter on its name is the button’s own', async () => {
      await open(tagged)
      const telescope = screen.getByRole('button', { name: 'Seestar S30' })
      fireEvent.click(telescope)
      // A browser follows Enter or Space on the button with a click; closing on the key as
      // well would have that click open it again.
      for (const k of ['Enter', ' ', 'Shift', 'Tab']) fireEvent.keyDown(telescope, { key: k })
      expect(screen.getByRole('dialog', { name: 'About Seestar S30' })).toBeTruthy()
      fireEvent.click(telescope)
      expect(screen.queryByRole('dialog', { name: 'About Seestar S30' })).toBeNull()
    })
  })

  it('leaves Ctrl + 0 and keys typed in a field to the browser', async () => {
    await open()
    key('0', { ctrlKey: true })
    key('-', { metaKey: true })
    const field = document.body.appendChild(document.createElement('input'))
    fireEvent.keyDown(field, { key: 'l' })
    fireEvent.keyDown(field, { key: '1' })
    field.remove()
    expect(seen.handle.fit).not.toHaveBeenCalled()
    expect(seen.handle.zoomOut).not.toHaveBeenCalled()
    expect(seen.handle.actual).not.toHaveBeenCalled()
    expect(labels().getAttribute('aria-pressed')).toBe('true')
  })

  it('fades the controls after a quiet spell and brings them back on a pointer move', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true }) // before the page arms its timer
    await open()
    fireEvent.pointerMove(document.body)
    expect(faded()).toBe(false)
    act(() => void vi.advanceTimersByTime(IDLE_MS - 1))
    expect(faded()).toBe(false)
    act(() => void vi.advanceTimersByTime(1))
    expect(faded()).toBe(true)
    fireEvent.pointerMove(document.body)
    expect(faded()).toBe(false)
  })

  it('keeps the controls while one of them has keyboard focus', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true }) // before the page arms its timer
    await open()
    fireEvent.pointerMove(document.body)
    act(() => labels().focus())
    act(() => void vi.advanceTimersByTime(IDLE_MS * 2))
    expect(faded()).toBe(false)
    act(() => labels().blur())
    act(() => void vi.advanceTimersByTime(IDLE_MS))
    expect(faded()).toBe(true)
  })

  it('a press that wakes the controls does not also press the control under the finger', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true }) // before the page arms its timer
    await open()
    fireEvent.pointerMove(document.body)
    act(() => void vi.advanceTimersByTime(IDLE_MS))
    fireEvent.pointerDown(labels())
    fireEvent.click(labels(), { detail: 1 })
    expect(faded()).toBe(false)
    expect(labels().getAttribute('aria-pressed')).toBe('true')
    fireEvent.pointerDown(labels())
    fireEvent.click(labels(), { detail: 1 })
    expect(labels().getAttribute('aria-pressed')).toBe('false')
  })

  it('reads the item again when a tile fails, at most once in a while', async () => {
    await open()
    const recut = { ...item, zoom: { annotated: { ...tiles, url: '/t/{level}/{col}_{row}?v=2' }, plain: null } }
    vi.mocked(api.galleryImage).mockResolvedValue(recut)
    await act(async () => {
      seen.props!.onTileError(false)
      seen.props!.onTileError(false)
      await Promise.resolve()
    })
    expect(api.galleryImage).toHaveBeenCalledTimes(2)
    expect(seen.props!.annotated.tiles?.url).toBe('/t/{level}/{col}_{row}?v=2')
  })

  describe('a tile given up on (#342)', () => {
    const PATCHY = 'Part of the picture could not be loaded. Reload the page to try again.'
    const giveUp = () =>
      act(async () => {
        seen.props!.onTileError(true)
        seen.props!.onTileError(true)
        await Promise.resolve()
      })

    it('under the same addresses is a soft patch that stays: the visitor is told, once for a handful', async () => {
      await open()
      await giveUp()
      expect(screen.getByRole('status').textContent).toBe(PATCHY)
      expect(screen.getByRole('status').classList.contains('shown')).toBe(true)
      expect(api.galleryImage).toHaveBeenCalledTimes(2)
      expect(screen.getByTestId('zoom-stage')).toBeTruthy()
    })

    it('under addresses that have changed is the old tiles going: the viewer follows, and nothing is said', async () => {
      await open()
      const recut = { ...item, zoom: { annotated: { ...tiles, url: '/t/{level}/{col}_{row}?v=2' }, plain: null } }
      vi.mocked(api.galleryImage).mockResolvedValue(recut)
      await giveUp()
      expect(seen.props!.annotated.tiles?.url).toBe('/t/{level}/{col}_{row}?v=2')
      expect(screen.getByRole('status').textContent).toBe('')
    })

    it('is said as well when the item cannot be read again (a dropped connection)', async () => {
      await open()
      vi.mocked(api.galleryImage).mockRejectedValue(new TypeError('Failed to fetch'))
      await giveUp()
      expect(await screen.findByText(PATCHY)).toBeTruthy()
    })

    it('on the next picture is said again, however soon after the last', async () => {
      await open()
      await giveUp()
      vi.mocked(api.galleryImage).mockResolvedValue({ ...item, id: 'img-2', title: 'Pleiades' })
      fireEvent.click(screen.getByRole('button', { name: 'Other picture' }))
      expect(await screen.findByRole('heading', { name: 'Pleiades' })).toBeTruthy()
      const before = vi.mocked(api.galleryImage).mock.calls.length
      await giveUp()
      expect(api.galleryImage).toHaveBeenCalledTimes(before + 1)
      expect(screen.getByRole('status').textContent).toBe(PATCHY)
    })

    it('is looked into even just after a failure that will be tried again', async () => {
      await open()
      await act(async () => {
        seen.props!.onTileError(false)
        seen.props!.onTileError(true)
        await Promise.resolve()
      })
      expect(api.galleryImage).toHaveBeenCalledTimes(3)
      expect(screen.getByRole('status').textContent).toBe(PATCHY)
    })
  })

  it('says so when the image was unpublished under an open viewer', async () => {
    await open()
    vi.mocked(api.galleryImage).mockRejectedValue(new ApiError(404, 'Image not found.'))
    await act(async () => {
      seen.props!.onTileError(false)
      await Promise.resolve()
    })
    expect(await screen.findByText('This image is not published.')).toBeTruthy()
  })

  it('stops listening for its keys on leaving', async () => {
    const { unmount } = await open()
    unmount()
    key('1')
    key('Escape')
    expect(seen.handle.actual).not.toHaveBeenCalled()
  })

  it('offers no zoom control until the viewer has a picture, nor while it opens the next', async () => {
    await open()
    expect(['Zoom out', 'Zoom in', 'Fit', '100%'].map(off)).toEqual([true, true, true, true])
    expect(document.querySelector('img.viewer-fallback')).toBeTruthy()
    act(() => seen.props!.onZoom({ share: 0.5, atMin: false, atMax: false }))
    expect(['Zoom out', 'Zoom in', 'Fit', '100%'].map(off)).toEqual([false, false, false, false])
    expect(document.querySelector('img.viewer-fallback')).toBeNull()
    act(() => seen.props!.onZoom(null))
    expect(screen.getByTestId('zoom-readout').textContent).toBe('–')
    expect(off('Fit')).toBe(true)
  })

  it('keeps a step button focusable when it runs out, so the keyboard does not lose its place', async () => {
    await open()
    act(() => seen.props!.onZoom({ share: 1, atMin: false, atMax: true }))
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Zoom in' }).disabled).toBe(false)
  })

  it('the arrow keys pan a zoomed picture', async () => {
    await open()
    act(() => seen.props!.onZoom({ share: 0.5, atMin: false, atMax: false }))
    key('ArrowLeft')
    key('ArrowDown')
    expect(seen.handle.pan.mock.calls).toEqual([
      [-1, 0],
      [0, 1],
    ])
  })

  it('shows the whole of a long title on hover', async () => {
    await open()
    expect(screen.getByRole('heading', { name: 'Orion' }).getAttribute('title')).toBe('Orion')
  })

  it('a waking press on the picture does not cost the keyboard its next press', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true }) // before the page arms its timer
    await open()
    fireEvent.pointerMove(document.body)
    act(() => void vi.advanceTimersByTime(IDLE_MS))
    fireEvent.pointerDown(screen.getByTestId('zoom-stage'))
    fireEvent.click(labels(), { detail: 0 }) // Enter or Space on the focused switch
    expect(labels().getAttribute('aria-pressed')).toBe('false')
  })

  it('only the press that woke the controls is swallowed, once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true }) // before the page arms its timer
    await open()
    fireEvent.pointerMove(document.body)
    act(() => void vi.advanceTimersByTime(IDLE_MS))
    fireEvent.pointerDown(labels())
    fireEvent.click(labels(), { detail: 1 })
    fireEvent.click(labels(), { detail: 1 })
    expect(labels().getAttribute('aria-pressed')).toBe('false')
  })

  it('says in plain words when the picture will not open', async () => {
    await open()
    vi.mocked(api.galleryImage).mockResolvedValue(item)
    await act(async () => {
      seen.props!.onOpenError()
      await Promise.resolve()
    })
    expect(await screen.findByText(COULD_NOT_LOAD)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Back to the gallery' })).toBeTruthy()
  })

  it('says the image is not published when that is why it will not open', async () => {
    await open()
    vi.mocked(api.galleryImage).mockRejectedValue(new ApiError(404, 'Image not found.'))
    await act(async () => {
      seen.props!.onOpenError()
      await Promise.resolve()
    })
    expect(await screen.findByText('This image is not published.')).toBeTruthy()
  })

  it("does not pin one picture's late answer on the next", async () => {
    await open()
    let fail: (err: unknown) => void = () => {}
    vi.mocked(api.galleryImage).mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
    act(() => seen.props!.onTileError(false))
    vi.mocked(api.galleryImage).mockResolvedValue({ ...item, id: 'img-2', title: 'Pleiades' })
    fireEvent.click(screen.getByRole('button', { name: 'Other picture' }))
    expect(await screen.findByRole('heading', { name: 'Pleiades' })).toBeTruthy()
    await act(async () => {
      fail(new ApiError(404, 'Image not found.'))
      await Promise.resolve()
    })
    expect(screen.queryByText('This image is not published.')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Pleiades' })).toBeTruthy()
  })

  it('looks again for the tiles of a picture that has none yet, and stops once they are there', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true }) // before the page arms its timer
    await open(galleryItem)
    vi.mocked(api.galleryImage).mockResolvedValue(item)
    await act(async () => void (await vi.advanceTimersByTimeAsync(TILES_RETRY_MS)))
    expect(api.galleryImage).toHaveBeenCalledTimes(2)
    expect(seen.props!.annotated.tiles).toEqual(tiles)
    for (let i = 0; i < 3; i++) await act(async () => void (await vi.advanceTimersByTimeAsync(TILES_RETRY_MS)))
    expect(api.galleryImage).toHaveBeenCalledTimes(2)
  })

  it('gives up looking for tiles after a while', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true }) // before the page arms its timer
    await open(galleryItem)
    // One look per step: the next timer is armed by the render that follows each answer.
    for (let i = 0; i < TILES_RETRIES + 5; i++) {
      await act(async () => void (await vi.advanceTimersByTimeAsync(TILES_RETRY_MS)))
    }
    expect(api.galleryImage).toHaveBeenCalledTimes(1 + TILES_RETRIES)
  })

  describe('Previous and Next (#303)', () => {
    /** Three pictures, newest first c, b, a; every item is its own id. */
    function gallery(around: Partial<Record<string, GalleryNeighbours>>) {
      vi.mocked(api.galleryImage).mockImplementation((id) =>
        Promise.resolve({ ...item, id, title: `Picture ${id}`, preview_url: `/p/${id}`, annotated_preview_url: `/a/${id}` }),
      )
      vi.mocked(api.galleryNeighbours).mockImplementation((id) => Promise.resolve(around[id] ?? ALONE))
    }
    const MIDDLE = { b: { previous: 'c', next: 'a', position: 2, total: 3 }, a: { previous: 'b', next: null, position: 3, total: 3 } }
    const step = (name: 'Previous image' | 'Next image') => screen.queryByRole('link', { name })
    const fitted = () => act(() => seen.props!.onZoom({ share: 0.3, atMin: true, atMax: false }))
    const zoomedIn = () => act(() => seen.props!.onZoom({ share: 0.6, atMin: false, atMax: false }))

    it('shows Previous and Next with the filter of the list on their links, and the place in it', async () => {
      gallery(MIDDLE)
      renderAt('/gallery/b?q=orion')
      const next = await screen.findByRole('link', { name: 'Next image' })
      expect(next.getAttribute('href')).toBe('/gallery/a?q=orion')
      expect(step('Previous image')!.getAttribute('href')).toBe('/gallery/c?q=orion')
      expect(screen.getByTestId('viewer-count').textContent).toBe('2 of 3')
      expect(api.galleryNeighbours).toHaveBeenCalledWith('b', { q: 'orion' })
    })

    // #449: through the route that reads addresses. A neighbour is linked by its readable
    // address as soon as the list names it, a step lands there, and the pictures themselves
    // are still asked for by id.
    it("links Previous and Next to the neighbours' addresses, and a step lands on one", async () => {
      const at = (id: string) => `/gallery/picture-${id}-0000000${id}`
      vi.mocked(api.galleryImage).mockImplementation((id) => Promise.resolve({ ...item, id, path: at(id), title: `Picture ${id}` }))
      vi.mocked(api.galleryNeighbours).mockImplementation((id) =>
        Promise.resolve(id === 'b' ? { previous: 'c', next: 'a', previous_path: at('c'), next_path: at('a'), position: 2, total: 3 } : ALONE),
      )
      render(
        <MemoryRouter initialEntries={['/gallery?q=orion', '/gallery/b?q=orion']}>
          <Where />
          <Routes>
            <Route path="/gallery" element={<p>The list</p>} />
            <Route path="/gallery/:ref" element={<GalleryImageRoute siteTitle="Sky" />} />
          </Routes>
        </MemoryRouter>,
      )
      // Opened by id, the address bar moves to the photo's address, filter kept.
      await waitFor(() => expect(where()).toBe(`${at('b')}?q=orion`))
      const next = await screen.findByRole('link', { name: 'Next image' })
      expect(next.getAttribute('href')).toBe(`${at('a')}?q=orion`)
      expect(step('Previous image')!.getAttribute('href')).toBe(`${at('c')}?q=orion`)
      fireEvent.click(next)
      await screen.findByRole('heading', { name: 'Picture a' })
      expect(where()).toBe(`${at('a')}?q=orion`)
      // Only ever asked for by id: the route's one question about "b" was by that id too.
      expect(vi.mocked(api.galleryImage).mock.calls.map(([id]) => id).filter((id) => !['a', 'b', 'c'].includes(id))).toEqual([])
      expect(vi.mocked(api.galleryNeighbours).mock.calls.map(([id]) => id).filter((id) => !['a', 'b'].includes(id))).toEqual([])
    })

    // #449: the route's question about an older address is lost (a dropped connection) and
    // the viewer's own gets through. The picture must not be left half-working under words
    // that are not its id: no arrows, the old address in the bar, nothing said.
    it('finds its feet when only its own request for an older address gets through', async () => {
      const at = (id: string) => `/gallery/picture-${id}-0000000${id}`
      const asked: string[] = []
      vi.mocked(api.galleryImage).mockImplementation((ref) => {
        asked.push(ref)
        if (asked.length === 1) return Promise.reject(new TypeError('Failed to fetch'))
        const id = ref === 'older-words-0000000b' ? 'b' : ref
        return Promise.resolve({ ...item, id, path: at(id), title: `Picture ${id}` })
      })
      vi.mocked(api.galleryNeighbours).mockImplementation((id) =>
        id === 'b'
          ? Promise.resolve({ previous: null, next: 'a', previous_path: null, next_path: at('a'), position: 1, total: 2 })
          : id === 'a'
            ? Promise.resolve(ALONE)
            : Promise.reject(new ApiError(404, 'Image not found.')),
      )
      const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {})
      render(
        <MemoryRouter initialEntries={['/gallery/older-words-0000000b?q=orion']}>
          <Where />
          <Routes>
            <Route path="/gallery/:ref" element={<GalleryImageRoute siteTitle="Sky" />} />
          </Routes>
        </MemoryRouter>,
      )
      await screen.findByRole('heading', { name: 'Picture b' })
      await waitFor(() => expect(where()).toBe(`${at('b')}?q=orion`))
      const next = await screen.findByRole('link', { name: 'Next image' })
      expect(next.getAttribute('href')).toBe(`${at('a')}?q=orion`)
      // The item that got through is the one shown: the picture is never asked for again by
      // its id, so nothing more can be lost on the way.
      expect(asked.filter((ref) => ref !== 'a')).toEqual(['older-words-0000000b', 'older-words-0000000b'])
      // The lost question is on the console, not swallowed.
      expect(quiet).toHaveBeenCalled()
      quiet.mockRestore()
    })

    // #475: the two awkward steps, through the route that reads addresses. The viewer works on
    // ids and the address bar on addresses; a step that is passed on, or overtaken, must end
    // with both on the same picture.
    describe('through the route that reads addresses (#449)', () => {
      const at = (id: string) => `/gallery/picture-${id}-0000000${id}`
      const picture = (id: string) => ({ ...item, id, path: at(id), title: `Picture ${id}` })
      const around = (previous: string | null, next: string | null): GalleryNeighbours => ({
        previous,
        next,
        previous_path: previous && at(previous),
        next_path: next && at(next),
        position: 2,
        total: 4,
      })
      const routed = (start: string) =>
        render(
          <MemoryRouter initialEntries={[start]}>
            <Where />
            <Routes>
              <Route path="/gallery/:ref" element={<GalleryImageRoute siteTitle="Sky" />} />
            </Routes>
          </MemoryRouter>,
        )

      it('a step passes over a neighbour unpublished since, and lands on the address of the picture after', async () => {
        vi.mocked(api.galleryImage).mockImplementation((id) => Promise.resolve(picture(id)))
        vi.mocked(api.galleryNeighbours).mockImplementation((id) => Promise.resolve(id === 'c' ? around('d', 'b') : ALONE))
        routed('/gallery/c?q=orion')
        const next = await screen.findByRole('link', { name: 'Next image' })
        expect(next.getAttribute('href')).toBe(`${at('b')}?q=orion`)
        // "b" is unpublished now, and the list from "c" goes on to "a".
        const gone = () => Promise.reject(new ApiError(404, 'Image not found.'))
        vi.mocked(api.galleryImage).mockImplementation((id) => (id === 'b' ? gone() : Promise.resolve(picture(id))))
        vi.mocked(api.galleryNeighbours).mockImplementation((id) =>
          id === 'b' ? gone() : Promise.resolve(id === 'c' ? around('d', 'a') : id === 'a' ? around('c', null) : ALONE),
        )
        fireEvent.click(next)
        expect(await screen.findByRole('heading', { name: 'Picture a' })).toBeTruthy()
        await waitFor(() => expect(where()).toBe(`${at('a')}?q=orion`))
        expect(screen.queryByText('This image is not published.')).toBeNull()
        expect(step('Previous image')!.getAttribute('href')).toBe(`${at('c')}?q=orion`)
        // The gone picture's address was known, so nobody was asked whose it is.
        expect(vi.mocked(api.galleryImage).mock.calls.map(([id]) => id).filter((id) => !['a', 'b', 'c', 'd'].includes(id))).toEqual([])
      })

      it('a second step pressed before the first has landed waits for it, then goes on from there', async () => {
        let land: (got: GalleryItem) => void = () => {}
        const slow = new Promise<GalleryItem>((resolve) => (land = resolve))
        vi.mocked(api.galleryImage).mockImplementation((id) => (id === 'a' ? slow : Promise.resolve(picture(id))))
        vi.mocked(api.galleryNeighbours).mockImplementation((id) =>
          Promise.resolve(id === 'b' ? around('c', 'a') : id === 'a' ? around('b', 'z') : ALONE),
        )
        routed('/gallery/b')
        await screen.findByRole('link', { name: 'Next image' })
        key('ArrowRight')
        expect(where()).toBe(at('a'))
        // "a" has not arrived: its neighbours are not "b"'s, so a second press goes nowhere.
        key('ArrowRight')
        key('ArrowRight')
        expect(where()).toBe(at('a'))
        await act(async () => land(picture('a')))
        expect(await screen.findByRole('heading', { name: 'Picture a' })).toBeTruthy()
        const next = await screen.findByRole('link', { name: 'Next image' })
        expect(next.getAttribute('href')).toBe(at('z'))
        expect(where()).toBe(at('a'))
        key('ArrowRight')
        expect(await screen.findByRole('heading', { name: 'Picture z' })).toBeTruthy()
        expect(where()).toBe(at('z'))
      })

      it('a popover open on a photo is closed for good by a step away, not just hidden (#510)', async () => {
        const tagged = (id: string): GalleryItem => ({ ...picture(id), equipment: { name: 'Seestar S30', description: 'ZWO, alt-az' } })
        vi.mocked(api.galleryImage).mockImplementation((id) => Promise.resolve(tagged(id)))
        vi.mocked(api.galleryNeighbours).mockImplementation((id) =>
          Promise.resolve(id === 'b' ? around('c', 'a') : id === 'a' ? around('b', 'z') : ALONE),
        )
        routed('/gallery/b')
        await screen.findByRole('link', { name: 'Next image' })
        fireEvent.click(screen.getByRole('button', { name: 'Seestar S30' }))
        expect(screen.getByRole('dialog', { name: 'About Seestar S30' })).toBeTruthy()
        key('ArrowRight')
        expect(await screen.findByRole('heading', { name: 'Picture a' })).toBeTruthy()
        await screen.findByRole('link', { name: 'Previous image' })
        key('ArrowLeft')
        expect(await screen.findByRole('heading', { name: 'Picture b' })).toBeTruthy()
        expect(screen.queryByRole('dialog', { name: 'About Seestar S30' })).toBeNull()
      })

      it('the on-screen arrows close it for good too, when worked from the keyboard (#517)', async () => {
        const tagged = (id: string): GalleryItem => ({ ...picture(id), equipment: { name: 'Seestar S30', description: 'ZWO, alt-az' } })
        vi.mocked(api.galleryImage).mockImplementation((id) => Promise.resolve(tagged(id)))
        vi.mocked(api.galleryNeighbours).mockImplementation((id) =>
          Promise.resolve(id === 'b' ? around('c', 'a') : id === 'a' ? around('b', 'z') : ALONE),
        )
        routed('/gallery/b')
        fireEvent.click(await screen.findByRole('button', { name: 'Seestar S30' }))
        expect(screen.getByRole('dialog', { name: 'About Seestar S30' })).toBeTruthy()
        // Enter on a focused link is a click with no pointer press before it: nothing else
        // has closed the popover by then.
        fireEvent.click(await screen.findByRole('link', { name: 'Next image' }))
        expect(await screen.findByRole('heading', { name: 'Picture a' })).toBeTruthy()
        fireEvent.click(await screen.findByRole('link', { name: 'Previous image' }))
        expect(await screen.findByRole('heading', { name: 'Picture b' })).toBeTruthy()
        expect(screen.queryByRole('dialog', { name: 'About Seestar S30' })).toBeNull()
      })
    })

    it('shows no arrow where the list ends', async () => {
      gallery(MIDDLE)
      renderAt('/gallery/a')
      expect(await screen.findByRole('link', { name: 'Previous image' })).toBeTruthy()
      expect(step('Next image')).toBeNull()
    })

    it('shows neither arrows nor a place for a picture outside the list', async () => {
      gallery({})
      renderAt('/gallery/b?q=andromeda')
      await screen.findByTestId('zoom-stage')
      await act(async () => {})
      expect(step('Previous image')).toBeNull()
      expect(step('Next image')).toBeNull()
      expect(screen.queryByTestId('viewer-count')).toBeNull()
    })

    it('shows no place in a list of one', async () => {
      gallery({ b: { previous: null, next: null, position: 1, total: 1 } })
      renderAt('/gallery/b')
      await screen.findByTestId('zoom-stage')
      await act(async () => {})
      expect(screen.queryByTestId('viewer-count')).toBeNull()
    })

    it('Back and Escape return to the list with its filter', async () => {
      gallery(MIDDLE)
      renderAt('/gallery/b?q=orion')
      await screen.findByTestId('zoom-stage')
      expect(screen.getByRole('link', { name: 'Back to the gallery' }).getAttribute('href')).toBe('/gallery?q=orion')
      key('Escape')
      expect(where()).toBe('/gallery?q=orion')
    })

    it('the left and right keys step while the picture is fitted and pan once it is zoomed', async () => {
      gallery(MIDDLE)
      renderAt('/gallery/b?q=orion')
      await screen.findByRole('link', { name: 'Next image' })
      zoomedIn()
      key('ArrowRight')
      expect(seen.handle.pan).toHaveBeenCalledExactlyOnceWith(1, 0)
      expect(where()).toBe('/gallery/b?q=orion')
      fitted()
      key('ArrowRight')
      expect(where()).toBe('/gallery/a?q=orion')
      expect(seen.handle.pan).toHaveBeenCalledOnce()
    })

    describe('a neighbour unpublished since the arrows were drawn (#342)', () => {
      /** `gone` answers 404 as an unpublished picture does; the list is `now` once asked again. */
      function unpublish(gone: string, now: Partial<Record<string, GalleryNeighbours>>) {
        vi.mocked(api.galleryImage).mockImplementation((id) =>
          id === gone
            ? Promise.reject(new ApiError(404, 'Image not found.'))
            : Promise.resolve({ ...item, id, title: `Picture ${id}`, preview_url: `/p/${id}`, annotated_preview_url: `/a/${id}` }),
        )
        vi.mocked(api.galleryNeighbours).mockImplementation((id) =>
          id === gone ? Promise.reject(new ApiError(404, 'Image not found.')) : Promise.resolve(now[id] ?? ALONE),
        )
      }
      const FOUR = { c: { previous: 'd', next: 'b', position: 2, total: 4 } }

      it('Next passes over it to the picture after', async () => {
        gallery(FOUR)
        renderAt('/gallery/c?q=orion')
        await screen.findByRole('link', { name: 'Next image' })
        unpublish('b', { c: { previous: 'd', next: 'a', position: 2, total: 3 }, a: { previous: 'c', next: null, position: 3, total: 3 } })
        fitted()
        key('ArrowRight')
        expect(await screen.findByRole('heading', { name: 'Picture a' })).toBeTruthy()
        expect(where()).toBe('/gallery/a?q=orion')
        expect(screen.queryByText('This image is not published.')).toBeNull()
        expect(api.galleryNeighbours).toHaveBeenCalledWith('c', { q: 'orion' })
      })

      it('so does the arrow, and Previous the other way', async () => {
        gallery({ b: { previous: 'c', next: 'a', position: 3, total: 4 } })
        renderAt('/gallery/b')
        const previous = await screen.findByRole('link', { name: 'Previous image' })
        unpublish('c', { b: { previous: 'd', next: 'a', position: 2, total: 3 } })
        fireEvent.click(previous)
        expect(await screen.findByRole('heading', { name: 'Picture d' })).toBeTruthy()
        expect(where()).toBe('/gallery/d')
      })

      it('where the list now ends, the visitor stays on the picture, which loses that arrow', async () => {
        gallery(FOUR)
        renderAt('/gallery/c')
        await screen.findByRole('link', { name: 'Next image' })
        unpublish('b', { c: { previous: 'd', next: null, position: 2, total: 2 } })
        fitted()
        key('ArrowRight')
        await vi.waitFor(() => expect(where()).toBe('/gallery/c'))
        await vi.waitFor(() => expect(step('Next image')).toBeNull())
        expect(screen.getByRole('heading', { name: 'Picture c' })).toBeTruthy()
        expect(screen.getByRole('link', { name: 'Previous image' })).toBeTruthy()
        expect(screen.queryByText('This image is not published.')).toBeNull()
      })

      it('a picture the list still names is said to be unpublished, not asked for again', async () => {
        gallery(FOUR)
        renderAt('/gallery/c')
        await screen.findByRole('link', { name: 'Next image' })
        unpublish('b', FOUR)
        fitted()
        key('ArrowRight')
        expect(await screen.findByText('This image is not published.')).toBeTruthy()
        expect(where()).toBe('/gallery/b')
      })

      it('with the list out of reach, the visitor is back on the picture they were on, and not told it is unpublished', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        gallery(FOUR)
        renderAt('/gallery/c')
        await screen.findByRole('link', { name: 'Next image' })
        unpublish('b', FOUR)
        vi.mocked(api.galleryNeighbours).mockImplementationOnce(() => Promise.reject(new ApiError(404, 'Image not found.'))) // b's own
        vi.mocked(api.galleryNeighbours).mockImplementationOnce(() => Promise.reject(new TypeError('Failed to fetch')))
        fitted()
        key('ArrowRight')
        await vi.waitFor(() => expect(warn).toHaveBeenCalled())
        await vi.waitFor(() => expect(where()).toBe('/gallery/c'))
        expect(screen.getByRole('heading', { name: 'Picture c' })).toBeTruthy()
        expect(screen.queryByText('This image is not published.')).toBeNull()
        warn.mockRestore()
      })

      it('keeps the arrows where they are while it looks, so the keyboard keeps its place', async () => {
        gallery(FOUR)
        renderAt('/gallery/c')
        const next = await screen.findByRole('link', { name: 'Next image' })
        unpublish('b', {})
        let answer: (found: GalleryNeighbours) => void = () => {}
        vi.mocked(api.galleryNeighbours).mockImplementation((id) =>
          id === 'b' ? Promise.reject(new ApiError(404, 'Image not found.')) : new Promise((resolve) => (answer = resolve)),
        )
        fireEvent.click(next)
        await vi.waitFor(() => expect(api.galleryNeighbours).toHaveBeenCalledTimes(3))
        await act(async () => {})
        expect(step('Next image')).toBe(next)
        expect(next.getAttribute('aria-disabled')).toBe('true')
        vi.mocked(api.galleryNeighbours).mockImplementation(() => Promise.resolve({ previous: 'c', next: null, position: 3, total: 3 }))
        await act(async () => answer({ previous: 'd', next: 'a', position: 2, total: 3 }))
        expect(await screen.findByRole('heading', { name: 'Picture a' })).toBeTruthy()
      })

      it('only the step just taken is passed over: a gone picture reached another way is said to be unpublished', async () => {
        gallery(FOUR)
        renderAt('/gallery/c')
        await screen.findByRole('link', { name: 'Next image' })
        fitted()
        key('ArrowRight')
        expect(await screen.findByRole('heading', { name: 'Picture b' })).toBeTruthy()
        unpublish('img-2', FOUR)
        fireEvent.click(screen.getByRole('button', { name: 'Other picture' }))
        expect(await screen.findByText('This image is not published.')).toBeTruthy()
        expect(where()).toBe('/gallery/img-2')
      })

      it('says so when the picture come from is gone as well', async () => {
        gallery(FOUR)
        renderAt('/gallery/c')
        await screen.findByRole('link', { name: 'Next image' })
        unpublish('b', {})
        vi.mocked(api.galleryNeighbours).mockRejectedValue(new ApiError(404, 'Image not found.'))
        fitted()
        key('ArrowRight')
        expect(await screen.findByText('This image is not published.')).toBeTruthy()
      })
    })

    it('up and down pan even a fitted picture, and a step at the end of the list does nothing', async () => {
      gallery(MIDDLE)
      renderAt('/gallery/a')
      await screen.findByRole('link', { name: 'Previous image' })
      fitted()
      key('ArrowRight') // a is the oldest
      expect(where()).toBe('/gallery/a')
      key('ArrowDown')
      expect(seen.handle.pan).toHaveBeenCalledExactlyOnceWith(0, 1)
    })

    it('a step replaces the picture in the history, so Back leaves the viewer', async () => {
      gallery(MIDDLE)
      const view = render(
        <MemoryRouter initialEntries={['/gallery?q=orion', '/gallery/b?q=orion']}>
          <Where />
          <Back />
          <Routes>
            <Route path="/gallery" element={<p>The list</p>} />
            <Route path="/gallery/:id" element={<GalleryImagePage siteTitle="Sky" />} />
          </Routes>
        </MemoryRouter>,
      )
      fireEvent.click(await screen.findByRole('link', { name: 'Next image' }))
      expect(where()).toBe('/gallery/a?q=orion')
      fireEvent.click(screen.getByRole('button', { name: 'Browser back' }))
      expect(where()).toBe('/gallery?q=orion')
      view.unmount()
    })

    it('keeps the labels off across a step', async () => {
      gallery(MIDDLE)
      renderAt('/gallery/b')
      fireEvent.click(await screen.findByRole('link', { name: 'Next image' }))
      expect(await screen.findByRole('heading', { name: 'Picture a' })).toBeTruthy()
      expect(seen.props!.labels).toBe(true)
      key('l')
      fireEvent.click(screen.getByRole('link', { name: 'Previous image' }))
      expect(await screen.findByRole('heading', { name: 'Picture b' })).toBeTruthy()
      expect(seen.props!.labels).toBe(false)
      // With the labels off the unlabelled picture is what there is to see, here too.
      expect(seen.props!.plain).toMatchObject({ preview: '/p/b' })
    })

    it('a picture stepped to with the labels on is handed over without its unlabelled version (#342)', async () => {
      gallery(MIDDLE)
      renderAt('/gallery/b')
      await screen.findByRole('heading', { name: 'Picture b' })
      fireEvent.pointerEnter(labels(), { pointerType: 'mouse' })
      expect(seen.props!.plain).toMatchObject({ preview: '/p/b' })
      fireEvent.click(await screen.findByRole('link', { name: 'Next image' }))
      expect(await screen.findByRole('heading', { name: 'Picture a' })).toBeTruthy()
      expect(seen.props!.plain).toBeNull()
    })

    it("does not show one picture's neighbours on the next", async () => {
      gallery(MIDDLE)
      let answer: (got: GalleryNeighbours) => void = () => {}
      vi.mocked(api.galleryNeighbours).mockImplementation((id) =>
        id === 'b' ? new Promise((resolve) => (answer = resolve)) : Promise.resolve(ALONE),
      )
      renderAt('/gallery/b')
      await screen.findByTestId('zoom-stage')
      fireEvent.click(screen.getByRole('button', { name: 'Other picture' })) // to img-2, which is alone
      expect(await screen.findByRole('heading', { name: 'Picture img-2' })).toBeTruthy()
      await act(async () => {
        answer(MIDDLE.b)
        await Promise.resolve()
      })
      expect(step('Previous image')).toBeNull()
      expect(step('Next image')).toBeNull()
    })

    it('looks again for the neighbours after a dropped connection', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      gallery(MIDDLE)
      vi.mocked(api.galleryNeighbours).mockRejectedValueOnce(new TypeError('Failed to fetch'))
      renderAt('/gallery/b')
      expect(await screen.findByRole('heading', { name: 'Picture b' })).toBeTruthy()
      expect(step('Next image')).toBeNull()
      await act(async () => void (await vi.advanceTimersByTimeAsync(NEIGHBOURS_RETRY_MS)))
      expect(step('Next image')).toBeTruthy()
      expect(api.galleryNeighbours).toHaveBeenCalledTimes(2)
    })

    it('gives up on the neighbours after a few looks, leaving the picture without arrows', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      gallery({})
      vi.mocked(api.galleryNeighbours).mockRejectedValue(new ApiError(502, 'Bad gateway'))
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      renderAt('/gallery/b')
      expect(await screen.findByRole('heading', { name: 'Picture b' })).toBeTruthy()
      for (let i = 0; i < NEIGHBOURS_RETRIES + 3; i++) {
        await act(async () => void (await vi.advanceTimersByTimeAsync(NEIGHBOURS_RETRY_MS)))
      }
      expect(api.galleryNeighbours).toHaveBeenCalledTimes(1 + NEIGHBOURS_RETRIES)
      expect(warn).toHaveBeenCalledOnce()
      expect(step('Next image')).toBeNull()
      expect(screen.queryByText(/gateway/)).toBeNull()
      warn.mockRestore()
    })

    it('does not ask again for an answer that will not change', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      gallery({})
      // A filter the server refuses: the same request would be refused again.
      vi.mocked(api.galleryNeighbours).mockRejectedValue(new ApiError(422, 'Unknown catalogue entry.'))
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      renderAt('/gallery/b?entry=messier:M 999')
      expect(await screen.findByRole('heading', { name: 'Picture b' })).toBeTruthy()
      await act(async () => void (await vi.advanceTimersByTimeAsync(NEIGHBOURS_RETRY_MS * 3)))
      expect(api.galleryNeighbours).toHaveBeenCalledOnce()
      expect(warn).toHaveBeenCalledOnce()
      warn.mockRestore()
    })

    it('says nothing about the neighbours of a picture that is not published', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      const gone = new ApiError(404, 'Image not found.')
      vi.mocked(api.galleryImage).mockRejectedValue(gone)
      vi.mocked(api.galleryNeighbours).mockRejectedValue(gone)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      renderAt('/gallery/b')
      expect(await screen.findByText('This image is not published.')).toBeTruthy()
      await act(async () => void (await vi.advanceTimersByTimeAsync(NEIGHBOURS_RETRY_MS * 3)))
      expect(api.galleryNeighbours).toHaveBeenCalledOnce()
      expect(warn).not.toHaveBeenCalled()
      warn.mockRestore()
    })

    it('keeps the controls while a step arrow has keyboard focus', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      gallery(MIDDLE)
      renderAt('/gallery/b')
      const next = await screen.findByRole('link', { name: 'Next image' })
      fireEvent.pointerMove(document.body)
      act(() => next.focus())
      act(() => void vi.advanceTimersByTime(IDLE_MS * 2))
      expect(faded()).toBe(false)
    })

    it("keeps an arrow where it is, unusable, until the next picture's neighbours are known", async () => {
      gallery(MIDDLE)
      let answer: (got: GalleryNeighbours) => void = () => {}
      vi.mocked(api.galleryNeighbours).mockImplementation((id) =>
        id === 'c' ? new Promise((resolve) => (answer = resolve)) : Promise.resolve(MIDDLE.b),
      )
      renderAt('/gallery/b?q=orion')
      const previous = await screen.findByRole('link', { name: 'Previous image' })
      act(() => previous.focus())
      fireEvent.click(previous)
      expect(where()).toBe('/gallery/c?q=orion')
      // The same element, so a keyboard keeps its place and a mouse its target; it leads
      // nowhere until the answer is in, and neither do the keys.
      expect(step('Previous image')).toBe(previous)
      expect(document.activeElement).toBe(previous)
      expect(previous.getAttribute('aria-disabled')).toBe('true')
      fireEvent.click(previous)
      key('ArrowLeft')
      expect(where()).toBe('/gallery/c?q=orion')
      await act(async () => {
        answer({ previous: null, next: 'b', position: 1, total: 3 })
        await Promise.resolve()
      })
      expect(step('Previous image')).toBeNull() // c is the newest
      const next = step('Next image')!
      expect(next.getAttribute('aria-disabled')).toBeNull()
      expect(next.getAttribute('href')).toBe('/gallery/b?q=orion')
    })

    it('an arrow that goes away under the pointer no longer holds the controls', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      gallery(MIDDLE)
      renderAt('/gallery/b')
      const next = await screen.findByRole('link', { name: 'Next image' })
      fireEvent.pointerEnter(next)
      fireEvent.click(next)
      expect(await screen.findByRole('heading', { name: 'Picture a' })).toBeTruthy()
      await vi.waitFor(() => expect(step('Next image')).toBeNull()) // a is the oldest
      fireEvent.pointerMove(document.body)
      act(() => void vi.advanceTimersByTime(IDLE_MS))
      expect(faded()).toBe(true)
    })

    it('reads a filter the list page would not accept as none', async () => {
      gallery(MIDDLE)
      renderAt('/gallery/b?entry=nope&since=20261&status=failed&before=x')
      const next = await screen.findByRole('link', { name: 'Next image' })
      expect(next.getAttribute('href')).toBe('/gallery/a')
      expect(api.galleryNeighbours).toHaveBeenCalledWith('b', {})
    })

    it("fetches the next picture's annotated preview ahead, and not the previous one's", async () => {
      const fetched: string[] = []
      vi.stubGlobal(
        'Image',
        class {
          set src(address: string) {
            fetched.push(address)
          }
        },
      )
      gallery(MIDDLE)
      renderAt('/gallery/b')
      await vi.waitFor(() => expect(fetched).toEqual(['/a/a']))
      // The previous one is read ahead too, for a step back to show it at once (#409); its
      // pictures are not fetched.
      await vi.waitFor(() => expect(api.galleryImage).toHaveBeenCalledWith('c'))
      expect(fetched).toEqual(['/a/a'])
    })

    it("fetches the next picture's unlabelled preview ahead as well while the labels are off (#342)", async () => {
      const fetched: string[] = []
      vi.stubGlobal(
        'Image',
        class {
          set src(address: string) {
            fetched.push(address)
          }
        },
      )
      gallery(MIDDLE)
      renderAt('/gallery/b')
      await vi.waitFor(() => expect(fetched).toEqual(['/a/a']))
      key('l')
      fireEvent.click(screen.getByRole('link', { name: 'Next image' }))
      expect(await screen.findByRole('heading', { name: 'Picture a' })).toBeTruthy()
      fireEvent.click(screen.getByRole('link', { name: 'Previous image' }))
      await vi.waitFor(() => expect(fetched.slice(-2)).toEqual(['/p/a', '/a/a']))
    })
  })
})

/** The browser's own Back button. */
function Back() {
  const navigate = useNavigate()
  return <button onClick={() => void navigate(-1)}>Browser back</button>
}

describe('the AI overview (#385)', () => {
  const withText: GalleryItem = { ...item, overview: 'ready' }
  const pill = () => screen.queryByRole('button', { name: /AI overview/ })
  const panel = () => screen.queryByTestId('overview-panel')

  it('no pill for a photo without an overview, and O does nothing', async () => {
    await open({ ...item, overview: 'none' })
    expect(pill()).toBeNull()
    key('o')
    expect(panel()).toBeNull()
    cleanup()
    const older = { ...item } // a server from before the feature
    delete older.overview
    await open(older)
    expect(pill()).toBeNull()
  })

  it('the pill is there while a first text is being written', async () => {
    await open({ ...item, overview: 'writing' })
    expect(pill()).toBeTruthy()
  })

  it('the pill opens the panel and says it is open; again closes it', async () => {
    await open(withText)
    // One state, the one a control that shows and hides a region has (#392).
    expect(pill()!.hasAttribute('aria-pressed')).toBe(false)
    expect(pill()!.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(pill()!)
    expect(panel()!.dataset.of).toBe('img-1')
    expect(pill()!.getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelector('.viewer')!.classList.contains('with-overview')).toBe(true)
    fireEvent.click(pill()!)
    expect(panel()).toBeNull()
    expect(document.querySelector('.viewer')!.classList.contains('with-overview')).toBe(false)
  })

  it('a step to a photo without one takes the panel and the pill away, and the focus goes to the way back (#392)', async () => {
    vi.mocked(api.galleryImage).mockImplementation((id) => Promise.resolve(id === 'img-1' ? withText : { ...item, id, title: 'Pleiades', overview: 'none' }))
    renderAt('/gallery/img-1')
    await screen.findByTestId('zoom-stage')
    fireEvent.click(pill()!)
    const inside = within(panel()!).getByRole('link', { name: 'a source' })
    inside.focus()
    expect(document.activeElement).toBe(inside)
    fireEvent.click(screen.getByRole('button', { name: 'Other picture' }))
    await screen.findByRole('heading', { name: 'Pleiades' })
    expect(panel()).toBeNull()
    expect(pill()).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Back to the gallery' })))
  })

  it('a focus that had already left the overview for nowhere is not moved when the panel leaves', async () => {
    vi.mocked(api.galleryImage).mockImplementation((id) => Promise.resolve(id === 'img-1' ? withText : { ...item, id, title: 'Pleiades', overview: 'none' }))
    renderAt('/gallery/img-1')
    await screen.findByTestId('zoom-stage')
    fireEvent.click(pill()!)
    const inside = within(panel()!).getByRole('link', { name: 'a source' })
    inside.focus()
    // A press on the photo: the focus goes to the page body, and no element gets it.
    act(() => inside.blur())
    expect(document.activeElement).toBe(document.body)
    fireEvent.click(screen.getByRole('button', { name: 'Other picture' }))
    await screen.findByRole('heading', { name: 'Pleiades' })
    expect(panel()).toBeNull()
    await act(async () => {})
    expect(document.activeElement).toBe(document.body)
  })

  it('the close button closes it and hands the focus back to the pill', async () => {
    await open(withText)
    fireEvent.click(pill()!)
    fireEvent.click(screen.getByRole('button', { name: 'Close the overview' }))
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(pill())
  })

  it('O toggles the panel, but not while typing in a field', async () => {
    await open(withText)
    key('o')
    expect(panel()).toBeTruthy()
    key('O')
    expect(panel()).toBeNull()
    const field = document.createElement('input')
    document.body.append(field)
    fireEvent.keyDown(field, { key: 'o' })
    expect(panel()).toBeNull()
    field.remove()
  })

  it('Esc closes the panel first and goes back to the gallery second', async () => {
    await open(withText)
    key('o')
    key('Escape')
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(pill())
    expect(where()).toBe('/gallery/img-1')
    key('Escape')
    expect(await screen.findByText('The list')).toBeTruthy()
  })

  it('keys pressed in the text scroll it; anywhere else in the panel they are the viewer\'s', async () => {
    await open(withText)
    key('o')
    const text = screen.getByTestId('overview-body')
    fireEvent.keyDown(text, { key: 'ArrowDown' })
    fireEvent.keyDown(text, { key: 'ArrowRight' })
    fireEvent.keyDown(text, { key: '+' })
    expect(seen.handle.pan).not.toHaveBeenCalled()
    expect(seen.handle.zoomIn).not.toHaveBeenCalled()
    expect(where()).toBe('/gallery/img-1')
    // The panel's heading, where the focus lands on opening: the viewer's keys go on working.
    fireEvent.keyDown(panel()!, { key: '+' })
    fireEvent.keyDown(panel()!, { key: 'l' })
    expect(seen.handle.zoomIn).toHaveBeenCalledOnce()
    expect(labels().getAttribute('aria-pressed')).toBe('false')
  })

  it('tells the panel when the text is still being written', async () => {
    await open({ ...item, overview: 'writing' })
    key('o')
    expect(panel()!.dataset.writing).toBe('true')
  })

  it('a touch in the panel is never the press that only wakes the faded controls', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await open(withText)
    key('o')
    fireEvent.pointerMove(document.body)
    act(() => void vi.advanceTimersByTime(IDLE_MS))
    const link = screen.getByRole('link', { name: 'a source' })
    fireEvent.pointerDown(link)
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
    link.addEventListener('click', (e) => e.preventDefault(), { once: true }) // jsdom must not navigate
    let reached = false
    link.addEventListener('click', () => (reached = true), { once: true })
    link.dispatchEvent(click)
    expect(reached).toBe(true)
  })

  it('after a photo without an overview the panel stays closed on the next one that has it', async () => {
    vi.mocked(api.galleryImage).mockImplementation((id) =>
      Promise.resolve({ ...item, id, title: id, overview: id === 'img-2' ? 'none' : 'ready' }),
    )
    renderAt('/gallery/img-1')
    await screen.findByTestId('zoom-stage')
    key('o')
    fireEvent.click(screen.getByRole('button', { name: 'Other picture' }))
    await screen.findByRole('heading', { name: 'img-2' })
    fireEvent.click(screen.getByRole('button', { name: 'Third picture' }))
    await screen.findByRole('heading', { name: 'img-3' })
    expect(pill()).toBeTruthy()
    expect(panel()).toBeNull()
  })

  it('word that another photo\'s overview is gone changes nothing here', async () => {
    await open(withText)
    key('o')
    fireEvent.click(screen.getByRole('button', { name: 'another gone' }))
    expect(panel()).toBeTruthy()
    expect(pill()).toBeTruthy()
  })

  it('a later read of the photo that finds no overview closes the panel for good', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await open(withText)
    key('o')
    vi.mocked(api.galleryImage).mockResolvedValue({ ...withText, overview: 'none' })
    await act(async () => {
      seen.props!.onTileError(true)
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(panel()).toBeNull()
    expect(pill()).toBeNull()
    vi.mocked(api.galleryImage).mockResolvedValue({ ...withText, id: 'img-2', title: 'img-2' })
    fireEvent.click(screen.getByRole('button', { name: 'Other picture' }))
    await screen.findByRole('heading', { name: 'img-2' })
    expect(panel()).toBeNull()
  })

  it('once the page says the picture is not published, Esc leaves at the first press', async () => {
    await open(withText)
    key('o')
    vi.mocked(api.galleryImage).mockRejectedValue(new ApiError(404, 'Not found'))
    fireEvent.click(screen.getByRole('button', { name: 'Other picture' }))
    await screen.findByText(/not published/i)
    key('Escape')
    expect(await screen.findByText('The list')).toBeTruthy()
  })

  it('stepping to a photo with an overview keeps the panel open on that photo', async () => {
    vi.mocked(api.galleryImage).mockImplementation((id) => Promise.resolve({ ...withText, id, title: id }))
    renderAt('/gallery/img-1')
    await screen.findByTestId('zoom-stage')
    key('o')
    fireEvent.click(screen.getByRole('button', { name: 'Other picture' }))
    await screen.findByRole('heading', { name: 'img-2' })
    expect(panel()!.dataset.of).toBe('img-2')
  })

  it('stepping to a photo without one closes the panel, and it stays closed on the way back', async () => {
    vi.mocked(api.galleryImage).mockImplementation((id) =>
      Promise.resolve({ ...item, id, title: id, overview: id === 'img-1' ? 'ready' : 'none' }),
    )
    const view = renderAt('/gallery/img-1')
    await screen.findByTestId('zoom-stage')
    key('o')
    fireEvent.click(screen.getByRole('button', { name: 'Other picture' }))
    await screen.findByRole('heading', { name: 'img-2' })
    expect(panel()).toBeNull()
    expect(pill()).toBeNull()
    view.unmount()
    renderAt('/gallery/img-1')
    await screen.findByTestId('zoom-stage')
    expect(panel()).toBeNull()
  })

  it('when the overview is gone the panel and the pill leave and nothing is said', async () => {
    await open(withText)
    key('o')
    fireEvent.click(screen.getByRole('button', { name: 'gone' }))
    expect(panel()).toBeNull()
    expect(pill()).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('')
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Back to the gallery' }))
  })

  it('reading needs no zoom: the pill stays when the zoom viewer could not load', async () => {
    await open(withText)
    act(() => seen.props!.onOpenError())
    expect(pill()).toBeTruthy()
  })
})

describe("the AI overview for the photo's owner (#385)", () => {
  const ov = (state: ImageOverview['state'], extra: Partial<ImageOverview> = {}): ImageOverview => ({ state, failure: null, waiting: null, ...extra })
  const bare: GalleryItem = { ...item, overview: 'none' }
  const withText: GalleryItem = { ...item, overview: 'ready' }
  const pill = () => screen.queryByRole('button', { name: /AI overview/ })
  const panel = () => screen.queryByTestId('overview-panel')
  const answer = (overview: ImageOverview | null) => ({ id: 'img-1', overview }) as ImageOut
  const pass = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
  const POLL = 5000
  const BUDGET = "Waiting for next month's budget."
  const NO_TEXT = 'Claude returned no text.'

  it('a visitor makes no owner request at all', async () => {
    await open(withText)
    key('o')
    expect(panel()!.dataset.owner).toBe('')
    expect(api.ownerOverview).not.toHaveBeenCalled()
    expect(api.overviewAverage).not.toHaveBeenCalled()
  })

  it('the owner gets the pill on a photo without a text, and the panel is told how it stands', async () => {
    vi.mocked(api.ownerOverview).mockResolvedValue(ov('none'))
    vi.mocked(api.overviewAverage).mockResolvedValue(0.24)
    await open(bare, true)
    await waitFor(() => expect(pill()).toBeTruthy())
    expect(api.ownerOverview).toHaveBeenCalledWith('img-1')
    fireEvent.click(pill()!)
    expect(panel()!.dataset.owner).toBe('none')
    expect(panel()!.dataset.average).toBe('0.24')
  })

  it('no pill while the feature does not cover the photo, or when the owner read fails', async () => {
    await open(bare, true)
    await waitFor(() => expect(api.ownerOverview).toHaveBeenCalled())
    expect(pill()).toBeNull()
    cleanup()
    vi.mocked(api.ownerOverview).mockRejectedValue(new ApiError(401, 'Not signed in.'))
    vi.mocked(api.overviewAverage).mockRejectedValue(new ApiError(401, 'Not signed in.'))
    await open(bare, true)
    await waitFor(() => expect(api.ownerOverview).toHaveBeenCalledTimes(2))
    expect(pill()).toBeNull()
    expect(screen.getByTestId('zoom-stage')).toBeTruthy()
    expect(screen.queryByText(/not published|could not/i)).toBeNull()
  })

  it('a photo with a text reads on when the owner read fails', async () => {
    vi.mocked(api.ownerOverview).mockRejectedValue(new ApiError(500, 'The server could not do that.'))
    await open(withText, true)
    await waitFor(() => expect(api.ownerOverview).toHaveBeenCalled())
    key('o')
    expect(panel()!.dataset.owner).toBe('')
  })

  it('asking sends one request, and the panel then shows what the server answered', async () => {
    vi.mocked(api.ownerOverview).mockResolvedValue(ov('none'))
    vi.mocked(api.requestOverview).mockResolvedValue(answer(ov('queued', { waiting: BUDGET })))
    await open(bare, true)
    await waitFor(() => expect(pill()).toBeTruthy())
    key('o')
    fireEvent.click(screen.getByRole('button', { name: 'ask' }))
    await waitFor(() => expect(panel()!.dataset.owner).toBe('queued'))
    expect(api.requestOverview).toHaveBeenCalledTimes(1)
    expect(api.requestOverview).toHaveBeenCalledWith('img-1')
  })

  it("a refusal is the strip's to show: it is passed on, and the state stands", async () => {
    const refusal = new ApiError(409, "This month's AI overview budget is spent.")
    vi.mocked(api.ownerOverview).mockResolvedValue(ov('none'))
    vi.mocked(api.requestOverview).mockRejectedValue(refusal)
    await open(bare, true)
    await waitFor(() => expect(pill()).toBeTruthy())
    key('o')
    fireEvent.click(screen.getByRole('button', { name: 'ask' }))
    await waitFor(() => expect(panel()!.dataset.problem).toBe("This month's AI overview budget is spent."))
    expect(panel()!.dataset.owner).toBe('none')
    expect(panel()!.dataset.pending).toBe('false')
  })

  it('one request at a time, also across closing and reopening the panel; a refusal is still shown', async () => {
    let refuse: (e: unknown) => void = () => {}
    vi.mocked(api.ownerOverview).mockResolvedValue(ov('none'))
    vi.mocked(api.requestOverview).mockReturnValue(new Promise((_, reject) => (refuse = reject)))
    await open(bare, true)
    await waitFor(() => expect(pill()).toBeTruthy())
    key('o')
    fireEvent.click(screen.getByRole('button', { name: 'ask' }))
    fireEvent.click(screen.getByRole('button', { name: 'ask' }))
    expect(panel()!.dataset.pending).toBe('true')
    key('Escape')
    key('o')
    expect(panel()!.dataset.pending).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'ask' }))
    expect(api.requestOverview).toHaveBeenCalledTimes(1)
    await act(async () => refuse(new ApiError(409, "This month's AI overview budget is spent.")))
    expect(panel()!.dataset.pending).toBe('false')
    expect(panel()!.dataset.problem).toBe("This month's AI overview budget is spent.")
    // The next press is a new request, and what went wrong before is forgotten.
    fireEvent.click(screen.getByRole('button', { name: 'ask' }))
    expect(api.requestOverview).toHaveBeenCalledTimes(2)
    expect(panel()!.dataset.problem).toBe('')
  })

  it("what went wrong with one photo's request is not shown under another", async () => {
    vi.mocked(api.galleryImage).mockImplementation((id) => Promise.resolve({ ...bare, id, title: id }))
    vi.mocked(api.ownerOverview).mockResolvedValue(ov('none'))
    vi.mocked(api.requestOverview).mockRejectedValue(new ApiError(409, "This month's AI overview budget is spent."))
    renderAt('/gallery/img-1', true)
    await screen.findByTestId('zoom-stage')
    await waitFor(() => expect(pill()).toBeTruthy())
    key('o')
    fireEvent.click(screen.getByRole('button', { name: 'ask' }))
    await waitFor(() => expect(panel()!.dataset.problem).not.toBe(''))
    fireEvent.click(screen.getByRole('button', { name: 'Other picture' }))
    await screen.findByRole('heading', { name: 'img-2' })
    await waitFor(() => expect(panel()!.dataset.owner).toBe('none'))
    expect(panel()!.dataset.of).toBe('img-2')
    expect(panel()!.dataset.problem).toBe('')
  })

  it("opening the panel asks again how the overview stands, so the strip is not a stale one", async () => {
    vi.mocked(api.ownerOverview).mockResolvedValueOnce(ov('failed', { failure: NO_TEXT })).mockResolvedValue(ov('queued', { waiting: BUDGET }))
    await open(withText, true)
    await waitFor(() => expect(api.ownerOverview).toHaveBeenCalledTimes(1))
    key('o')
    await waitFor(() => expect(panel()!.dataset.owner).toBe('queued'))
    expect(api.ownerOverview).toHaveBeenCalledTimes(2)
  })

  it('with the panel open it follows a queued overview, and reads the photo again once it lands', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.mocked(api.ownerOverview).mockResolvedValue(ov('queued'))
    await open(bare, true)
    await waitFor(() => expect(pill()).toBeTruthy())
    key('o')
    expect(panel()!.dataset.fresh).toBe('0')
    expect(api.ownerOverview).toHaveBeenCalledTimes(2) // the photo, then the opening
    await pass(POLL)
    expect(api.ownerOverview).toHaveBeenCalledTimes(3)
    expect(panel()!.dataset.fresh).toBe('0') // still queued: nothing new to read
    expect(api.galleryImage).toHaveBeenCalledTimes(1)

    vi.mocked(api.ownerOverview).mockResolvedValue(ov('ready'))
    vi.mocked(api.galleryImage).mockResolvedValue(withText)
    await pass(POLL)
    expect(panel()!.dataset.owner).toBe('ready')
    expect(panel()!.dataset.fresh).toBe('1')
    expect(api.galleryImage).toHaveBeenCalledTimes(2)

    // Landed: nothing more to follow.
    const reads = vi.mocked(api.ownerOverview).mock.calls.length
    await pass(POLL * 3)
    expect(api.ownerOverview).toHaveBeenCalledTimes(reads)
  })

  it('a poll that fails is skipped and tried again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.mocked(api.ownerOverview).mockResolvedValueOnce(ov('writing')).mockResolvedValueOnce(ov('writing')).mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(ov('failed', { failure: NO_TEXT }))
    await open({ ...item, overview: 'writing' }, true)
    await waitFor(() => expect(api.ownerOverview).toHaveBeenCalledTimes(1))
    key('o')
    await pass(POLL)
    expect(panel()!.dataset.owner).toBe('writing')
    await pass(POLL)
    expect(panel()!.dataset.owner).toBe('failed')
  })

  it('looks once at a time, not at all in a hidden tab, and gives up after five unanswered looks (#392)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    try {
      vi.mocked(api.ownerOverview).mockResolvedValue(ov('writing'))
      await open({ ...item, overview: 'writing' }, true)
      await waitFor(() => expect(api.ownerOverview).toHaveBeenCalledTimes(1))
      key('o')
      await pass()
      const opened = vi.mocked(api.ownerOverview).mock.calls.length // the photo and the opening

      // A look that takes longer than the pace is not overtaken by the next one.
      let land!: (got: ImageOverview) => void
      vi.mocked(api.ownerOverview).mockReturnValueOnce(new Promise((resolve) => (land = resolve)))
      await pass(POLL * 3)
      expect(api.ownerOverview).toHaveBeenCalledTimes(opened + 1)
      await act(async () => land(ov('writing')))
      await pass(POLL)
      expect(api.ownerOverview).toHaveBeenCalledTimes(opened + 2)

      // A look that never settles is given up on after three paces, and the next one asks.
      vi.mocked(api.ownerOverview).mockReturnValueOnce(new Promise(() => {}))
      await pass(POLL) // the look that hangs
      expect(api.ownerOverview).toHaveBeenCalledTimes(opened + 3)
      await pass(POLL * 2)
      expect(api.ownerOverview).toHaveBeenCalledTimes(opened + 3)
      await pass(POLL)
      expect(api.ownerOverview).toHaveBeenCalledTimes(opened + 4)
      const hung = 2 // the hung look and the one after it

      // Out of sight, nothing is asked; back in sight, it is again.
      hidden.mockReturnValue(true)
      await pass(POLL * 3)
      expect(api.ownerOverview).toHaveBeenCalledTimes(opened + 2 + hung)
      hidden.mockReturnValue(false)
      await pass(POLL)
      expect(api.ownerOverview).toHaveBeenCalledTimes(opened + 3 + hung)

      // Five looks in a row without an answer, and it stops looking.
      vi.mocked(api.ownerOverview).mockRejectedValue(new TypeError('Failed to fetch'))
      await pass(POLL * 12)
      expect(api.ownerOverview).toHaveBeenCalledTimes(opened + 3 + hung + 5)
      expect(panel()!.dataset.owner).toBe('writing') // what was last known stays
    } finally {
      hidden.mockRestore()
    }
  })

  it('does not follow one that waits on a reason, nor anything while the panel is closed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.mocked(api.ownerOverview).mockResolvedValue(ov('queued', { waiting: BUDGET }))
    await open(bare, true)
    await waitFor(() => expect(pill()).toBeTruthy())
    key('o')
    await pass(POLL * 3)
    expect(api.ownerOverview).toHaveBeenCalledTimes(2) // the photo and the opening, no more
    cleanup()

    vi.mocked(api.ownerOverview).mockReset()
    vi.mocked(api.ownerOverview).mockResolvedValue(ov('queued'))
    await open(bare, true)
    await waitFor(() => expect(pill()).toBeTruthy())
    await pass(POLL * 3)
    expect(api.ownerOverview).toHaveBeenCalledTimes(1)
  })

  it("an answer for the photo stepped away from does not become the next photo's state", async () => {
    let land: (got: ImageOut) => void = () => {}
    vi.mocked(api.galleryImage).mockImplementation((id) => Promise.resolve({ ...bare, id, title: id }))
    vi.mocked(api.ownerOverview).mockImplementation((id) => Promise.resolve(id === 'img-1' ? ov('none') : ov('failed', { failure: NO_TEXT })))
    vi.mocked(api.requestOverview).mockReturnValue(new Promise((resolve) => (land = resolve)))
    renderAt('/gallery/img-1', true)
    await screen.findByTestId('zoom-stage')
    await waitFor(() => expect(pill()).toBeTruthy())
    key('o')
    fireEvent.click(screen.getByRole('button', { name: 'ask' }))
    fireEvent.click(screen.getByRole('button', { name: 'Other picture' }))
    await screen.findByRole('heading', { name: 'img-2' })
    await waitFor(() => expect(panel()!.dataset.owner).toBe('failed'))
    expect(panel()!.dataset.of).toBe('img-2')
    await act(async () => land(answer(ov('queued'))))
    expect(panel()!.dataset.owner).toBe('failed')
  })

  it("a look that answers after the step away does not become the next photo's state either", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let land: (got: ImageOverview) => void = () => {}
    let looks = 0
    vi.mocked(api.galleryImage).mockImplementation((id) => Promise.resolve({ ...bare, id, title: id }))
    vi.mocked(api.ownerOverview).mockImplementation((id) => {
      if (id !== 'img-1') return Promise.resolve(ov('failed', { failure: NO_TEXT }))
      looks += 1
      // The photo, then the opening; the third is the look that is slow to answer.
      return looks < 3 ? Promise.resolve(ov('queued')) : new Promise((resolve) => (land = resolve))
    })
    renderAt('/gallery/img-1', true)
    await screen.findByTestId('zoom-stage')
    await waitFor(() => expect(pill()).toBeTruthy())
    key('o')
    await pass(POLL)
    expect(looks).toBe(3)
    fireEvent.click(screen.getByRole('button', { name: 'Other picture' }))
    await screen.findByRole('heading', { name: 'img-2' })
    await waitFor(() => expect(panel()!.dataset.owner).toBe('failed'))
    const reads = vi.mocked(api.galleryImage).mock.calls.length
    await act(async () => land(ov('ready')))
    expect(panel()!.dataset.owner).toBe('failed')
    expect(panel()!.dataset.fresh).toBe('0')
    expect(api.galleryImage).toHaveBeenCalledTimes(reads)
  })

  it('stepping to a photo without a text keeps the panel open for its owner, held until the photo is known', async () => {
    let land: (got: ImageOverview | null) => void = () => {}
    vi.mocked(api.galleryImage).mockImplementation((id) =>
      Promise.resolve({ ...item, id, title: id, overview: id === 'img-1' ? 'ready' : 'none' }),
    )
    vi.mocked(api.ownerOverview).mockImplementation((id) =>
      id === 'img-1' ? Promise.resolve(ov('ready')) : new Promise((resolve) => (land = resolve)),
    )
    renderAt('/gallery/img-1', true)
    await screen.findByTestId('zoom-stage')
    key('o')
    await waitFor(() => expect(panel()!.dataset.owner).toBe('ready'))
    expect(panel()!.dataset.hold).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: 'Other picture' }))
    await screen.findByRole('heading', { name: 'img-2' })
    expect(panel()!.dataset.of).toBe('img-2')
    expect(panel()!.dataset.hold).toBe('true')
    expect(pill()).toBeTruthy()
    // The heading can be drawn before the page has asked how img-2's overview stands (#464):
    // answered then, `land` is still the stand-in above, nothing arrives and the panel stays
    // held. Wait for the question before answering it.
    await waitFor(() => expect(api.ownerOverview).toHaveBeenCalledWith('img-2'))
    await act(async () => land(ov('none')))
    expect(panel()!.dataset.hold).toBe('false')
    expect(panel()!.dataset.owner).toBe('none')
  })

  it('a photo the feature does not cover has no panel, and the panel is back on the next one that has a text', async () => {
    vi.mocked(api.galleryImage).mockImplementation((id) =>
      Promise.resolve({ ...item, id, title: id, overview: id === 'img-2' ? 'none' : 'ready' }),
    )
    vi.mocked(api.ownerOverview).mockImplementation((id) => Promise.resolve(id === 'img-2' ? null : ov('ready')))
    renderAt('/gallery/img-1', true)
    await screen.findByTestId('zoom-stage')
    key('o')
    fireEvent.click(screen.getByRole('button', { name: 'Other picture' }))
    await screen.findByRole('heading', { name: 'img-2' })
    await waitFor(() => expect(panel()).toBeNull())
    expect(pill()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Third picture' }))
    await screen.findByRole('heading', { name: 'img-3' })
    expect(panel()!.dataset.of).toBe('img-3')
  })

  it('after a refusal the state is asked for again, and the refusal stays', async () => {
    vi.mocked(api.ownerOverview).mockResolvedValueOnce(ov('failed', { failure: NO_TEXT })).mockResolvedValueOnce(ov('failed', { failure: NO_TEXT })).mockResolvedValue(ov('queued'))
    vi.mocked(api.requestOverview).mockRejectedValue(new ApiError(409, 'An overview is already on its way.'))
    await open(withText, true)
    await waitFor(() => expect(api.ownerOverview).toHaveBeenCalledTimes(1))
    key('o')
    await waitFor(() => expect(api.ownerOverview).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('button', { name: 'ask' }))
    await waitFor(() => expect(panel()!.dataset.owner).toBe('queued'))
    expect(panel()!.dataset.problem).toBe('An overview is already on its way.')
  })

  it("a re-read of the photo that finds no public text leaves the owner's panel open", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.mocked(api.ownerOverview).mockResolvedValue(ov('failed', { failure: NO_TEXT }))
    await open(bare, true)
    await waitFor(() => expect(pill()).toBeTruthy())
    key('o')
    await act(async () => {
      seen.props!.onTileError(true)
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(api.galleryImage).toHaveBeenCalledTimes(2)
    expect(panel()).toBeTruthy()
    // Nor does word from the panel that there is no text close it: that is the owner's to write.
    fireEvent.click(screen.getByRole('button', { name: 'gone' }))
    expect(panel()).toBeTruthy()
    expect(pill()).toBeTruthy()
  })

  it('Esc closes the panel first, O toggles it, as for anyone', async () => {
    vi.mocked(api.ownerOverview).mockResolvedValue(ov('none'))
    await open(bare, true)
    await waitFor(() => expect(pill()).toBeTruthy())
    key('o')
    expect(panel()).toBeTruthy()
    key('Escape')
    expect(panel()).toBeNull()
    expect(where()).toBe('/gallery/img-1')
    key('O')
    expect(panel()).toBeTruthy()
  })
})

describe('finger swipes (#405)', () => {
  const SHEET = '(max-width: 899px) and (min-height: 501px), (max-width: 640px)'
  /** A phone held upright (the overview is a sheet) or a wide window (it is at the side), and
   *  no motion unless asked for, so that what a swipe leads to is there at once. */
  function media({ sheet = true, motion = false } = {}) {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === SHEET ? sheet : q.includes('reduced-motion') ? !motion : false, media: q }))
  }
  afterEach(() => vi.unstubAllGlobals())

  function gallery() {
    vi.mocked(api.galleryImage).mockImplementation((id) =>
      Promise.resolve({ ...item, id, title: `Picture ${id}`, preview_url: `/p/${id}`, annotated_preview_url: `/a/${id}` }),
    )
    const around: Partial<Record<string, GalleryNeighbours>> = {
      b: { previous: 'c', next: 'a', position: 2, total: 3 },
      a: { previous: 'b', next: null, position: 3, total: 3 },
    }
    vi.mocked(api.galleryNeighbours).mockImplementation((id) => Promise.resolve(around[id] ?? ALONE))
  }
  async function at(path: string) {
    gallery()
    renderAt(path)
    await screen.findByTestId('zoom-stage')
    await act(async () => {})
    act(() => seen.props!.onZoom({ share: 0.3, atMin: true, atMax: false }))
  }
  const stage = () => document.querySelector<HTMLElement>('.viewer-stage')!
  const photo = () => screen.getByTestId('zoom-stage')
  const fingers = (...at: [number, number][]) => ({ touches: at.map(([clientX, clientY], identifier) => ({ identifier, clientX, clientY })) })
  /** A touch event `ms` after the last one: fired in one breath they would all read as a flick. */
  let clock = 0
  function touch(type: 'touchStart' | 'touchMove' | 'touchEnd', el: Element, init: object, ms = 300) {
    const event = createEvent[type](el, init)
    Object.defineProperty(event, 'timeStamp', { value: (clock += ms) })
    fireEvent(el, event)
  }
  /** One finger down on `el`, moved slowly through the points given, and lifted. */
  function swipe(el: Element, from: [number, number], ...to: [number, number][]) {
    touch('touchStart', el, fingers(from))
    for (const point of to) touch('touchMove', el, fingers(point))
    touch('touchEnd', el, fingers())
  }
  const panel = () => screen.queryByTestId('overview-panel')
  const withText: GalleryItem = { ...item, overview: 'ready' }

  it('a swipe to the left steps to the next picture, to the right to the previous one', async () => {
    media()
    await at('/gallery/b?q=orion')
    swipe(photo(), [600, 300], [560, 300], [200, 300])
    expect(where()).toBe('/gallery/a?q=orion')
    await screen.findByRole('heading', { name: 'Picture a' })
    act(() => seen.props!.onZoom({ share: 0.3, atMin: true, atMax: false }))
    swipe(photo(), [200, 300], [240, 300], [600, 300])
    expect(where()).toBe('/gallery/b?q=orion')
  })

  it('the photo follows the finger and leaves by that side; the step is taken once it has left', async () => {
    media({ motion: true })
    await at('/gallery/b')
    touch('touchStart', photo(), fingers([600, 300]))
    touch('touchMove', photo(), fingers([595, 300]))
    expect(stage().style.transform).toBe('') // within a tap's wobble
    touch('touchMove', photo(), fingers([300, 310]))
    expect(stage().style.transform).toBe('translateX(-300px)')
    touch('touchEnd', photo(), fingers())
    expect(stage().style.transform).toBe('translateX(-100%)')
    // Still itself while it goes.
    expect(where()).toBe('/gallery/b')
    expect(screen.getByRole('heading', { name: 'Picture b' })).toBeTruthy()
    await waitFor(() => expect(where()).toBe('/gallery/a'))
    // Read ahead, the next one is there in the same breath, and comes to rest.
    expect(screen.getByRole('heading', { name: 'Picture a' })).toBeTruthy()
    await waitFor(() => expect(stage().style.transform).toBe(''))
  })

  it('a short swipe springs back and steps nowhere', async () => {
    media()
    await at('/gallery/b')
    swipe(photo(), [600, 300], [560, 300], [500, 300])
    expect(where()).toBe('/gallery/b')
    expect(stage().style.transform).toBe('')
  })

  it('a quick flick steps without going far, unless the finger rested before it lifted', async () => {
    media()
    await at('/gallery/b')
    touch('touchStart', photo(), fingers([600, 300]))
    touch('touchMove', photo(), fingers([580, 300]), 20)
    touch('touchMove', photo(), fingers([540, 300]), 20)
    touch('touchEnd', photo(), fingers(), 400)
    expect(where()).toBe('/gallery/b')
    touch('touchStart', photo(), fingers([600, 300]))
    touch('touchMove', photo(), fingers([580, 300]), 20)
    touch('touchMove', photo(), fingers([540, 300]), 20)
    touch('touchEnd', photo(), fingers(), 10)
    expect(where()).toBe('/gallery/a')
  })

  it('where the list ends the photo resists and stays', async () => {
    media()
    await at('/gallery/a')
    touch('touchStart', photo(), fingers([600, 300]))
    touch('touchMove', photo(), fingers([200, 300]))
    expect(stage().style.transform).toBe('translateX(-120px)')
    touch('touchEnd', photo(), fingers())
    expect(where()).toBe('/gallery/a')
    expect(stage().style.transform).toBe('')
  })

  it('a zoomed-in photo is the finger\'s to pan: no step', async () => {
    media()
    await at('/gallery/b')
    act(() => seen.props!.onZoom({ share: 0.6, atMin: false, atMax: false }))
    swipe(photo(), [600, 300], [560, 300], [200, 300])
    expect(where()).toBe('/gallery/b')
    expect(stage().style.transform).toBe('')
  })

  it('a second finger makes it a pinch: the photo goes back and nothing steps', async () => {
    media()
    await at('/gallery/b')
    touch('touchStart', photo(), fingers([600, 300]))
    touch('touchMove', photo(), fingers([200, 300]))
    touch('touchStart', photo(), fingers([200, 300], [400, 500]))
    expect(stage().style.transform).toBe('')
    touch('touchMove', photo(), fingers([100, 300], [500, 500]))
    touch('touchEnd', photo(), fingers())
    expect(where()).toBe('/gallery/b')
  })

  it('a swipe up on the photo opens the overview where it is a sheet', async () => {
    media()
    await open(withText)
    swipe(photo(), [200, 500], [200, 480], [200, 470]) // not far enough
    expect(panel()).toBeNull()
    swipe(photo(), [200, 500], [200, 480], [205, 400])
    expect(panel()).toBeTruthy()
  })

  it('not where it opens at the side, and not on a photo without one', async () => {
    media({ sheet: false })
    await open(withText)
    swipe(photo(), [200, 500], [200, 480], [200, 300])
    expect(panel()).toBeNull()
    cleanup()
    media()
    await open({ ...item, overview: 'none' })
    swipe(photo(), [200, 500], [200, 480], [200, 300])
    expect(panel()).toBeNull()
  })

  it('a swipe down on the sheet\'s header closes it; a short one leaves it open', async () => {
    media()
    await open(withText)
    key('o')
    const header = screen.getByTestId('overview-header')
    touch('touchStart', header, fingers([200, 400]))
    touch('touchMove', header, fingers([200, 460]))
    expect(panel()!.style.transform).toBe('translateY(60px)')
    touch('touchEnd', header, fingers())
    expect(panel()).toBeTruthy()
    expect(panel()!.style.transform).toBe('')
    swipe(header, [200, 400], [200, 460], [200, 700])
    expect(panel()).toBeNull()
  })

  it('the text closes it only from its top, and only downwards', async () => {
    media()
    await open(withText)
    key('o')
    const text = screen.getByTestId('overview-body')
    swipe(text, [200, 600], [200, 560], [200, 200]) // upwards: reading on
    expect(panel()).toBeTruthy()
    text.scrollTop = 40
    swipe(text, [200, 400], [200, 460], [200, 700]) // scrolled: back towards the top
    expect(panel()).toBeTruthy()
    text.scrollTop = 0
    swipe(text, [200, 400], [200, 460], [200, 700])
    expect(panel()).toBeNull()
  })

  it('a fingertip that rolls a pixel down as it lands on the text still reads on', async () => {
    media()
    await open(withText)
    key('o')
    const text = screen.getByTestId('overview-body')
    touch('touchStart', text, fingers([200, 600]))
    const wobble = createEvent.touchMove(text, { ...fingers([200, 601]), cancelable: true })
    fireEvent(text, wobble)
    expect(wobble.defaultPrevented).toBe(false) // the browser's to scroll yet
    const up = createEvent.touchMove(text, { ...fingers([200, 540]), cancelable: true })
    fireEvent(text, up)
    expect(up.defaultPrevented).toBe(false)
    touch('touchEnd', text, fingers())
    expect(panel()!.style.transform).toBe('')
  })

  it('a photo swiped away stays away while a next one that was not read ahead is slow (#409)', async () => {
    media({ motion: true })
    await at('/gallery/b')
    // Nothing was read ahead this time, and the picture itself takes its time.
    let answer: (got: GalleryItem) => void = () => {}
    vi.mocked(api.galleryImage).mockImplementation(
      (id) => (id === 'b' ? Promise.resolve({ ...item, id, title: 'Picture b' }) : new Promise((resolve) => (answer = resolve))),
    )
    cleanup()
    renderAt('/gallery/b')
    await screen.findByTestId('zoom-stage')
    await act(async () => {})
    act(() => seen.props!.onZoom({ share: 0.3, atMin: true, atMax: false }))
    swipe(photo(), [600, 300], [560, 300], [200, 300])
    await waitFor(() => expect(where()).toBe('/gallery/a'))
    await new Promise((resolve) => setTimeout(resolve, 700))
    // Not back with the old photo, which would look like a step onto the same picture.
    expect(stage().style.transform).toBe('translateX(-100%)')
    await act(async () => answer({ ...item, id: 'a', title: 'Picture a' }))
    expect(screen.getByRole('heading', { name: 'Picture a' })).toBeTruthy()
    await waitFor(() => expect(stage().style.transform).toBe(''))
  })

  it('while a picture is opening the viewer is out of sight and the stand-in shows', async () => {
    media()
    await open()
    expect(stage().classList.contains('opening')).toBe(true)
    expect(document.querySelector('.viewer-fallback')).toBeTruthy()
    act(() => seen.props!.onZoom({ share: 0.3, atMin: true, atMax: false }))
    expect(stage().classList.contains('opening')).toBe(false)
    expect(document.querySelector('.viewer-fallback')).toBeNull()
  })

  it('a swipe begun on the stand-in preview ends although the preview has left the page', async () => {
    media()
    await open()
    const preview = document.querySelector('.viewer-fallback')!
    touch('touchStart', preview, fingers([600, 300]))
    touch('touchMove', preview, fingers([400, 300]))
    expect(stage().style.transform).toBe('translateX(-60px)')
    act(() => seen.props!.onZoom({ share: 0.3, atMin: true, atMax: false }))
    expect(preview.isConnected).toBe(false)
    touch('touchEnd', preview, fingers())
    expect(stage().style.transform).toBe('')
  })

  it('at the side the panel is not swiped away', async () => {
    media({ sheet: false })
    await open(withText)
    key('o')
    const header = screen.getByTestId('overview-header')
    swipe(header, [200, 400], [200, 460], [200, 700])
    expect(panel()).toBeTruthy()
  })
})
