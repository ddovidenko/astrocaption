// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../api'
import WatermarkSample, { SAMPLE_DELAY_MS } from './WatermarkSample'

vi.mock('../api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api')>()
  return { ...real, api: { ...real.api, watermarkSample: vi.fn() } }
})

let made = 0
const revoked: string[] = []

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  made = 0
  revoked.length = 0
  vi.stubGlobal('URL', { ...URL, createObjectURL: () => `blob:sample-${++made}`, revokeObjectURL: (url: string) => void revoked.push(url) })
  vi.mocked(api.watermarkSample).mockResolvedValue(new Blob(['jpeg']))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.mocked(api.watermarkSample).mockReset()
})

const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(SAMPLE_DELAY_MS)))

describe('WatermarkSample', () => {
  it('asks for nothing without a text, and says what to do', () => {
    render(<WatermarkSample text="   " corner="bottom-right" font="Inter-Regular.ttf" />)
    expect(screen.getByText('Enter a text to see the mark.')).toBeTruthy()
    act(() => void vi.advanceTimersByTime(SAMPLE_DELAY_MS * 2))
    expect(api.watermarkSample).not.toHaveBeenCalled()
  })

  it('shows the server\'s sample once the typing has paused', async () => {
    const { rerender } = render(<WatermarkSample text="s" corner="bottom-right" font="Inter-Regular.ttf" />)
    rerender(<WatermarkSample text="sk" corner="bottom-right" font="Inter-Regular.ttf" />)
    rerender(<WatermarkSample text=" sky " corner="bottom-right" font="Inter-Regular.ttf" />)
    expect(api.watermarkSample).not.toHaveBeenCalled()
    await settle()
    expect(api.watermarkSample).toHaveBeenCalledExactlyOnceWith('sky', 'bottom-right', 'Inter-Regular.ttf', 'medium', 70)
    const sample = screen.getByRole('img', { name: 'The watermark on a sample picture' }) as HTMLImageElement
    expect(sample.getAttribute('src')).toBe('blob:sample-1')
  })

  it('asks again for another corner and lets the old picture go', async () => {
    const { rerender, unmount } = render(<WatermarkSample text="sky" corner="bottom-right" font="Inter-Regular.ttf" />)
    await settle()
    rerender(<WatermarkSample text="sky" corner="top-left" font="Inter-Regular.ttf" />)
    await settle()
    expect(api.watermarkSample).toHaveBeenLastCalledWith('sky', 'top-left', 'Inter-Regular.ttf', 'medium', 70)
    expect(screen.getByRole('img').getAttribute('src')).toBe('blob:sample-2')
    expect(revoked).toEqual(['blob:sample-1'])
    unmount()
    expect(revoked).toEqual(['blob:sample-1', 'blob:sample-2'])
  })

  it('asks again for another font', async () => {
    const { rerender } = render(<WatermarkSample text="sky" corner="bottom-right" font="Inter-Regular.ttf" />)
    await settle()
    rerender(<WatermarkSample text="sky" corner="bottom-right" font="Ubuntu-Bold.ttf" />)
    await settle()
    expect(api.watermarkSample).toHaveBeenLastCalledWith('sky', 'bottom-right', 'Ubuntu-Bold.ttf', 'medium', 70)
    expect(screen.getByRole('img').getAttribute('src')).toBe('blob:sample-2')
  })

  it('never shows a picture it has already let go of', async () => {
    const { rerender } = render(<WatermarkSample text="sky" corner="bottom-right" font="Inter-Regular.ttf" />)
    await settle()
    rerender(<WatermarkSample text="" corner="bottom-right" font="Inter-Regular.ttf" />)
    rerender(<WatermarkSample text="s" corner="bottom-right" font="Inter-Regular.ttf" />)
    // Typing again shows the last sample until the next arrives: it must still be alive.
    const shown = screen.getByRole('img').getAttribute('src')!
    expect(revoked).not.toContain(shown)
    await settle()
    expect(screen.getByRole('img').getAttribute('src')).toBe('blob:sample-2')
    expect(revoked).toEqual(['blob:sample-1'])
  })

  it('says so in plain words when the sample cannot be made', async () => {
    vi.mocked(api.watermarkSample).mockRejectedValue(new TypeError('Failed to fetch'))
    const { rerender } = render(<WatermarkSample text="sky" corner="bottom-right" font="Inter-Regular.ttf" />)
    await settle()
    expect(screen.getByText('The sample could not be made. The setting can still be saved.')).toBeTruthy()
    expect(screen.queryByText(/Failed to fetch/)).toBeNull()
    // The server's own sentence, when it has one.
    vi.mocked(api.watermarkSample).mockRejectedValue(new ApiError(422, 'text must be one line of plain text.'))
    rerender(<WatermarkSample text="sky2" corner="bottom-right" font="Inter-Regular.ttf" />)
    await settle()
    expect(screen.getByText('text must be one line of plain text.')).toBeTruthy()
  })
})
