// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, type GalleryOverview, type ImageOverview } from '../api'
import OverviewPanel, { OVERVIEW_POLL_MS, OVERVIEW_WAIT_MS } from './OverviewPanel'

vi.mock('../api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api')>()
  return { ...real, api: { ...real.api, galleryOverview: vi.fn() } }
})

const read = vi.mocked(api.galleryOverview)

const READY: GalleryOverview = {
  state: 'ready',
  blocks: [{ type: 'paragraph', spans: [{ text: 'An open cluster in Taurus.' }], items: [] }],
  sources: [],
  written_at: '2026-12-23T16:20:00Z',
  model: 'claude-sonnet-5-6',
}
const WRITING: GalleryOverview = { state: 'writing' }
const WRITING_TEXT = 'The overview is being written. This can take a minute or two.'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  read.mockReset()
})

/** Let pending answers land, and `ms` of timers run. */
async function pass(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

function open(of = 'img-1') {
  const onClose = vi.fn()
  const onGone = vi.fn()
  const view = render(<OverviewPanel of={of} onClose={onClose} onGone={onGone} />)
  return { onClose, onGone, ...view }
}

describe('OverviewPanel (#385)', () => {
  it('shows the text once it is read, and the heading has the focus', async () => {
    read.mockResolvedValue(READY)
    open()
    const heading = screen.getByRole('heading', { level: 2, name: 'AI overview' })
    expect(document.activeElement).toBe(heading)
    expect(screen.queryByText('An open cluster in Taurus.')).toBeNull()
    await pass()
    expect(read).toHaveBeenCalledWith('img-1')
    expect(screen.getByText('An open cluster in Taurus.')).toBeTruthy()
    expect(screen.getByText('Written by AI. It may contain mistakes.')).toBeTruthy()
  })

  it('in a hidden tab it asks nothing, and asks again once back in sight (#392)', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    try {
      read.mockResolvedValue(WRITING)
      open()
      await pass()
      expect(read).toHaveBeenCalledTimes(1)
      hidden.mockReturnValue(true)
      await pass(OVERVIEW_POLL_MS * 4)
      expect(read).toHaveBeenCalledTimes(1)
      hidden.mockReturnValue(false)
      await pass(OVERVIEW_POLL_MS)
      expect(read).toHaveBeenCalledTimes(2)
    } finally {
      hidden.mockRestore()
    }
  })

  it('minutes in a hidden tab are not part of the ten: back in sight, it goes on waiting (#392)', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    try {
      read.mockResolvedValue(WRITING)
      open()
      await pass()
      hidden.mockReturnValue(true)
      await pass(OVERVIEW_WAIT_MS + OVERVIEW_POLL_MS)
      hidden.mockReturnValue(false)
      await pass(OVERVIEW_POLL_MS * 2)
      expect(screen.getByRole('status').textContent).toBe(WRITING_TEXT)
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    } finally {
      hidden.mockRestore()
    }
  })

  it('a text still being written after ten minutes: it stops asking and offers Try again (#392)', async () => {
    read.mockResolvedValue(WRITING)
    open()
    await pass()
    await pass(OVERVIEW_WAIT_MS + OVERVIEW_POLL_MS)
    const asked = read.mock.calls.length
    expect(screen.getByRole('status').textContent).toBe('The overview could not be loaded.')
    await pass(OVERVIEW_POLL_MS * 4)
    expect(read).toHaveBeenCalledTimes(asked)
    read.mockResolvedValue(READY)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await pass()
    expect(screen.getByText('An open cluster in Taurus.')).toBeTruthy()
  })

  it('while it is being written it says so and asks again every 5 s, then shows the text', async () => {
    read.mockResolvedValueOnce(WRITING).mockResolvedValueOnce(WRITING).mockResolvedValue(READY)
    open()
    await pass()
    expect(screen.getByRole('status').textContent).toBe(WRITING_TEXT)
    expect(read).toHaveBeenCalledTimes(1)
    await pass(OVERVIEW_POLL_MS - 1)
    expect(read).toHaveBeenCalledTimes(1)
    await pass(1)
    expect(read).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('status').textContent).toBe(WRITING_TEXT)
    await pass(OVERVIEW_POLL_MS)
    expect(screen.getByText('An open cluster in Taurus.')).toBeTruthy()
    expect(screen.queryByText(WRITING_TEXT)).toBeNull()
    await pass(OVERVIEW_POLL_MS * 3)
    expect(read).toHaveBeenCalledTimes(3) // a text is not asked for again
  })

  it('a run that fails while it was being written says it could not be written', async () => {
    read.mockResolvedValueOnce(WRITING).mockRejectedValue(new ApiError(404, 'Not found'))
    const { onGone } = open()
    await pass()
    await pass(OVERVIEW_POLL_MS)
    expect(screen.getByRole('status').textContent).toBe('The overview could not be written.')
    expect(onGone).not.toHaveBeenCalled()
    await pass(OVERVIEW_POLL_MS * 3)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('a 404 at the first read calls onGone and shows no error', async () => {
    read.mockRejectedValue(new ApiError(404, 'Not found'))
    const { onGone } = open()
    await pass()
    expect(onGone).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/could not/)).toBeNull()
  })

  it('another failure offers Try again, which reads again', async () => {
    read.mockRejectedValueOnce(new ApiError(500, 'Traceback: /srv/app/secret.py')).mockResolvedValue(READY)
    const { onGone } = open()
    await pass()
    expect(screen.getByRole('status').textContent).toBe('The overview could not be loaded.')
    expect(screen.queryByText(/Traceback/)).toBeNull()
    expect(onGone).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await pass()
    expect(screen.getByText('An open cluster in Taurus.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('a late answer for the previous photo is not drawn under the next', async () => {
    let first: (got: GalleryOverview) => void = () => {}
    read.mockImplementation((id: string) =>
      id === 'img-1' ? new Promise((resolve) => (first = resolve)) : Promise.resolve(WRITING),
    )
    const { rerender, onClose, onGone } = open('img-1')
    rerender(<OverviewPanel of="img-2" onClose={onClose} onGone={onGone} />)
    await pass()
    expect(screen.getByRole('status').textContent).toBe(WRITING_TEXT)
    await act(async () => first(READY))
    expect(screen.queryByText('An open cluster in Taurus.')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe(WRITING_TEXT)
  })

  it('the next photo starts empty, not with the previous text', async () => {
    read.mockImplementation((id: string) => (id === 'img-1' ? Promise.resolve(READY) : new Promise(() => {})))
    const { rerender, onClose, onGone } = open('img-1')
    await pass()
    expect(screen.getByText('An open cluster in Taurus.')).toBeTruthy()
    rerender(<OverviewPanel of="img-2" onClose={onClose} onGone={onGone} />)
    expect(screen.queryByText('An open cluster in Taurus.')).toBeNull()
  })

  it('a step to another photo leaves the focus where it is', async () => {
    read.mockResolvedValue(READY)
    const { rerender, onClose, onGone } = open('img-1')
    await pass()
    const arrow = document.createElement('button')
    document.body.append(arrow)
    arrow.focus()
    rerender(<OverviewPanel of="img-2" onClose={onClose} onGone={onGone} />)
    await pass()
    expect(document.activeElement).toBe(arrow)
    arrow.remove()
  })

  it('the text can be reached and scrolled from the keyboard', async () => {
    read.mockResolvedValue(READY)
    open()
    await pass()
    expect((document.querySelector('.overview-body') as HTMLElement).tabIndex).toBe(0)
  })

  it('Try again after a dropped poll still knows it was being written', async () => {
    read
      .mockResolvedValueOnce(WRITING)
      .mockRejectedValueOnce(new ApiError(500, 'oops'))
      .mockRejectedValue(new ApiError(404, 'Not found'))
    const { onGone } = open()
    await pass()
    await pass(OVERVIEW_POLL_MS)
    expect(screen.getByRole('status').textContent).toBe('The overview could not be loaded.')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(screen.getByRole('status').textContent).toBe('') // asked again: the old answer is not left standing
    await pass()
    expect(screen.getByRole('status').textContent).toBe('The overview could not be written.')
    expect(onGone).not.toHaveBeenCalled()
  })

  it('opened on a photo known to be having its text written, a 404 says it could not be written', async () => {
    read.mockRejectedValue(new ApiError(404, 'Not found'))
    const onGone = vi.fn()
    render(<OverviewPanel of="img-1" writing onClose={vi.fn()} onGone={onGone} />)
    await pass()
    expect(screen.getByRole('status').textContent).toBe('The overview could not be written.')
    expect(onGone).not.toHaveBeenCalled()
  })

  it('says whose overview is gone', async () => {
    read.mockRejectedValue(new ApiError(404, 'Not found'))
    const { onGone } = open('img-7')
    await pass()
    expect(onGone).toHaveBeenCalledExactlyOnceWith('img-7')
  })

  it('closing stops the polling', async () => {
    read.mockResolvedValue(WRITING)
    const { unmount } = open()
    await pass()
    expect(read).toHaveBeenCalledTimes(1)
    unmount()
    await pass(OVERVIEW_POLL_MS * 4)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('the close button calls onClose', async () => {
    read.mockResolvedValue(READY)
    const { onClose } = open()
    await pass()
    fireEvent.click(screen.getByRole('button', { name: 'Close the overview' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('OverviewPanel for the owner (#385)', () => {
  const ov = (state: ImageOverview['state'], extra: Partial<ImageOverview> = {}): ImageOverview => ({ state, failure: null, waiting: null, ...extra })

  // The panel's own line; the strip's sentence is a status of its own.
  const said = () => document.querySelector('.overview-status')!.textContent

  function openAs(state: ImageOverview, extra: { fresh?: number; writing?: boolean } = {}) {
    const onGone = vi.fn()
    const onAsk = vi.fn()
    const props = { of: 'img-1', onClose: vi.fn(), onGone }
    const owner = { state, averageUsd: 0.24, pending: false, problem: null, onAsk }
    const view = render(<OverviewPanel {...props} owner={owner} {...extra} />)
    const again = (next: ImageOverview, fresh?: number) => view.rerender(<OverviewPanel {...props} owner={{ ...owner, state: next }} fresh={fresh} />)
    return { onGone, onAsk, again, ...view }
  }

  it('a photo without a text is not "gone": the strip offers to write one', async () => {
    read.mockRejectedValue(new ApiError(404, 'Not found.'))
    const { onGone, onAsk } = openAs(ov('none'))
    await pass()
    expect(onGone).not.toHaveBeenCalled()
    expect(screen.getByText('This photo has no AI overview yet.')).toBeTruthy()
    expect(said()).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'Write the overview' }))
    expect(onAsk).toHaveBeenCalledTimes(1)
    await pass()
  })

  it('shows no strip before the first read lands', async () => {
    read.mockResolvedValue(READY)
    const { container } = openAs(ov('ready'))
    expect(container.querySelector('.overview-owner')).toBeNull()
    await pass()
    expect(container.querySelector('.overview-owner')).not.toBeNull()
  })

  it('under a text the strip offers Regenerate, outside the scrolling body', async () => {
    read.mockResolvedValue(READY)
    const { container } = openAs(ov('ready'))
    await pass()
    expect(screen.getByText('An open cluster in Taurus.')).toBeTruthy()
    const strip = container.querySelector('footer.overview-owner')!
    expect(strip.parentElement).toBe(container.querySelector('.overview-panel'))
    expect(strip.closest('.overview-body')).toBeNull()
    expect(strip.querySelector('button')!.textContent).toBe('Regenerate')
  })

  it('a run that failed and left no text is said by the strip, not twice', async () => {
    read.mockResolvedValueOnce(WRITING).mockRejectedValue(new ApiError(404, 'Not found.'))
    const { onGone, again } = openAs(ov('writing'), { writing: true })
    await pass()
    expect(said()).toBe(WRITING_TEXT)
    await pass(OVERVIEW_POLL_MS)
    again(ov('failed', { failure: 'Claude returned no text.' }), 1)
    await pass()
    expect(onGone).not.toHaveBeenCalled()
    expect(said()).toBe('')
    expect(screen.getByText('The overview could not be written: Claude returned no text.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  })

  it('a change of `fresh` reads again and keeps the shown text until the answer lands', async () => {
    const NEWER: GalleryOverview = { ...READY, blocks: [{ type: 'paragraph', spans: [{ text: 'A newer text.' }], items: [] }] }
    let land: (got: GalleryOverview) => void = () => {}
    read.mockResolvedValueOnce(READY).mockReturnValueOnce(new Promise((resolve) => (land = resolve)))
    const { again } = openAs(ov('writing'), { fresh: 0 })
    await pass()
    expect(read).toHaveBeenCalledTimes(1)
    again(ov('ready'), 1)
    await pass()
    expect(read).toHaveBeenCalledTimes(2)
    expect(screen.getByText('An open cluster in Taurus.')).toBeTruthy()
    await act(async () => land(NEWER))
    expect(screen.getByText('A newer text.')).toBeTruthy()
  })

  it('a re-read that fails leaves a readable text, and its strip, in place', async () => {
    read.mockResolvedValueOnce(READY).mockRejectedValue(new ApiError(500, 'The server could not do that.'))
    const { again, container } = openAs(ov('ready'), { fresh: 0 })
    await pass()
    again(ov('queued'), 1)
    await pass()
    expect(read).toHaveBeenCalledTimes(2)
    expect(screen.getByText('An open cluster in Taurus.')).toBeTruthy()
    expect(said()).toBe('')
    expect(container.querySelector('.overview-owner')!.textContent).toContain('A new overview is waiting to be written.')
  })

  it('held, it reads nothing; released, it reads', async () => {
    read.mockResolvedValue(READY)
    const props = { of: 'img-1', onClose: vi.fn(), onGone: vi.fn() }
    const view = render(<OverviewPanel {...props} hold />)
    await pass()
    expect(read).not.toHaveBeenCalled()
    expect(view.container.querySelector('.overview-body')!.getAttribute('aria-busy')).toBe('true')
    view.rerender(<OverviewPanel {...props} />)
    await pass()
    expect(read).toHaveBeenCalledTimes(1)
    expect(screen.getByText('An open cluster in Taurus.')).toBeTruthy()
  })

  it('shows no strip when the text could not be loaded', async () => {
    read.mockRejectedValue(new ApiError(500, 'The server could not do that.'))
    const { container } = openAs(ov('ready'))
    await pass()
    expect(said()).toBe('The overview could not be loaded.')
    expect(container.querySelector('.overview-owner')).toBeNull()
  })
})
