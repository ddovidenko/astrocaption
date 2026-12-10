// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useImperativeHandle } from 'react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, type GalleryItem, type TileSet } from '../api'
import type { ZoomViewerProps } from '../gallery/ZoomViewer'
import { IDLE_MS } from '../gallery/useIdle'
import { galleryItem } from './galleryTestItem'
import GalleryImagePage, { TILES_RETRIES, TILES_RETRY_MS } from './GalleryImagePage'

vi.mock('../api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api')>()
  return { ...real, api: { ...real.api, galleryImage: vi.fn() } }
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

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.mocked(api.galleryImage).mockReset()
  Object.values(seen.handle).forEach((fn) => fn.mockReset())
  seen.props = null
})

const tiles: TileSet = { width: 3000, height: 2000, tile_size: 512, levels: 4, url: '/t/{level}/{col}_{row}?v=1' }
const item: GalleryItem = { ...galleryItem, zoom: { annotated: tiles, plain: null } }

/** A way to another picture without leaving the page, as Back/Forward (and, later, Next) are. */
function Other() {
  const navigate = useNavigate()
  return <button onClick={() => void navigate('/gallery/img-2')}>Other picture</button>
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Other />
      <Routes>
        <Route path="/gallery" element={<p>The list</p>} />
        <Route path="/gallery/:id" element={<GalleryImagePage siteTitle="Sky" />} />
      </Routes>
    </MemoryRouter>,
  )
}

async function open(got: GalleryItem = item) {
  vi.mocked(api.galleryImage).mockResolvedValue(got)
  const view = renderAt('/gallery/img-1')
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

  it('shows the title, the upload day, the download with its size and the way back', async () => {
    await open()
    expect(screen.getByRole('heading', { name: 'Orion' })).toBeTruthy()
    expect(screen.getByText('uploaded 21 Sep 2026')).toBeTruthy()
    const download = screen.getByRole('link', { name: 'Download annotated image (3000 × 2000)' })
    expect(download.getAttribute('href')).toBe(item.export_url)
    expect(screen.getByRole('link', { name: 'Back to the gallery' }).getAttribute('href')).toBe('/gallery')
  })

  it('says when the image is not published', async () => {
    vi.mocked(api.galleryImage).mockRejectedValue(new ApiError(404, 'Image not found.'))
    renderAt('/gallery/nope')
    expect(await screen.findByText('This image is not published.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Back to the gallery' })).toBeTruthy()
  })

  it('hands the viewer both pictures: the previews, and the tiles there are', async () => {
    await open()
    expect(seen.props).toMatchObject({
      plain: { preview: item.preview_url, tiles: null },
      annotated: { preview: item.annotated_preview_url, tiles },
      width: 3000,
      labels: true,
    })
  })

  it('opens on the previews alone while no tiles have been cut', async () => {
    await open(galleryItem)
    expect(seen.props).toMatchObject({ plain: { tiles: null }, annotated: { tiles: null } })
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
      seen.props!.onTileError()
      seen.props!.onTileError()
      await Promise.resolve()
    })
    expect(api.galleryImage).toHaveBeenCalledTimes(2)
    expect(seen.props!.annotated.tiles?.url).toBe('/t/{level}/{col}_{row}?v=2')
  })

  it('says so when the image was unpublished under an open viewer', async () => {
    await open()
    vi.mocked(api.galleryImage).mockRejectedValue(new ApiError(404, 'Image not found.'))
    await act(async () => {
      seen.props!.onTileError()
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

  it('the arrow keys pan', async () => {
    await open()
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
    act(() => seen.props!.onTileError())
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
})
