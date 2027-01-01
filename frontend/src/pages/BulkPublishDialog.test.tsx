// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, type BulkPublishOut } from '../api'
import BulkPublishDialog from './BulkPublishDialog'

vi.mock('../api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api')>()
  return { ...real, api: { ...real.api, setPublishedFor: vi.fn() } }
})

const set = vi.mocked(api.setPublishedFor)
const found = (matched: number, changed: number, unsolved = 0, unexported = 0, already = 0, applied = false): BulkPublishOut => ({
  matched,
  changed,
  skipped: { unsolved, unexported, already },
  applied,
  seen: 'mark',
})

function open(publish = true, target: Parameters<typeof BulkPublishDialog>[0]['target'] = { ids: ['a', 'b', 'c'] }) {
  const on = { onClose: vi.fn(), onDone: vi.fn(), onFailed: vi.fn() }
  render(<BulkPublishDialog target={target} publish={publish} {...on} />)
  return on
}

beforeEach(() => set.mockReset())
afterEach(cleanup)

describe('BulkPublishDialog (#513)', () => {
  it('counts first, with the focus on Cancel, then asks with the numbers', async () => {
    set.mockResolvedValue(found(6, 4, 1, 1))
    open()
    expect(screen.getByRole('dialog', { name: 'Publish photos' })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('status').textContent).toBe('Counting…')
    await screen.findByText('Publish 4 photos? 2 will be skipped: 1 is not solved, 1 has no export yet.')
    expect(set).toHaveBeenCalledExactlyOnceWith({ ids: ['a', 'b', 'c'] }, { published: true, dry_run: true })
    expect(screen.getByRole('button', { name: 'Publish 4 photos' })).toBeTruthy()
  })

  it('writes with the numbers it showed, and hands the answer on', async () => {
    set.mockResolvedValueOnce(found(6, 4, 1, 1)).mockResolvedValueOnce(found(6, 4, 1, 1, 0, true))
    const on = open()
    fireEvent.click(await screen.findByRole('button', { name: 'Publish 4 photos' }))
    await vi.waitFor(() => expect(on.onDone).toHaveBeenCalledWith(found(6, 4, 1, 1, 0, true)))
    expect(set).toHaveBeenLastCalledWith(
      { ids: ['a', 'b', 'c'] },
      { published: true, dry_run: false, expect: { matched: 6, changed: 4, unsolved: 1, unexported: 1, already: 0, seen: 'mark' } },
    )
  })

  it('offers only Close when nothing would change, and never writes', async () => {
    set.mockResolvedValue(found(2, 0, 1, 1))
    const on = open()
    await screen.findByText('None of these photos can be published: 1 is not solved, 1 has no export yet.')
    expect(screen.queryByRole('button', { name: /^Publish/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(on.onClose).toHaveBeenCalledOnce()
    expect(set).toHaveBeenCalledOnce()
  })

  it('unpublishes all that match by the list’s filters', async () => {
    set.mockResolvedValue(found(7, 5, 0, 0, 2))
    open(false, { page: { q: 'veil' } })
    expect(screen.getByRole('dialog', { name: 'Unpublish photos' })).toBeTruthy()
    await screen.findByText('Unpublish 5 photos? Visitors will no longer see them.')
    expect(set).toHaveBeenCalledWith({ page: { q: 'veil' } }, { published: false, dry_run: true })
    expect(screen.getByRole('button', { name: 'Unpublish 5 photos' })).toBeTruthy()
  })

  it('numbers that moved stop the write, say so, and are counted again', async () => {
    set
      .mockResolvedValueOnce(found(3, 3))
      .mockRejectedValueOnce(new ApiError(409, 'The photos have changed since they were counted. Check the numbers again.'))
      .mockResolvedValueOnce(found(2, 2))
    const on = open()
    fireEvent.click(await screen.findByRole('button', { name: 'Publish 3 photos' }))
    expect((await screen.findByRole('alert')).textContent).toBe('The photos have changed since they were counted. Check the numbers again.')
    await screen.findByRole('button', { name: 'Publish 2 photos' })
    expect(on.onDone).not.toHaveBeenCalled()
    expect(on.onFailed).toHaveBeenCalledOnce()
  })

  it('a write that got no answer says the outcome is unknown', async () => {
    set.mockResolvedValueOnce(found(3, 3)).mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(found(3, 0, 0, 0, 3))
    const on = open()
    fireEvent.click(await screen.findByRole('button', { name: 'Publish 3 photos' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/The photos may or may not have been changed; they are being counted again\.$/)
    await screen.findByText('These photos are already published.')
    expect(on.onFailed).toHaveBeenCalledOnce()
  })

  it('a count that cannot be read says so and can be asked again', async () => {
    set.mockRejectedValueOnce(new ApiError(500, 'Something went wrong on the server.')).mockResolvedValueOnce(found(1, 1))
    open()
    expect((await screen.findByRole('alert')).textContent).toContain('The photos could not be counted.')
    expect(screen.queryByRole('button', { name: /^Publish/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Count again' }))
    await screen.findByRole('button', { name: 'Publish 1 photo' })
  })

  it('counts again, with the button off, when the photos it is about change under it', async () => {
    let second: (v: BulkPublishOut) => void = () => {}
    set.mockResolvedValueOnce(found(3, 3)).mockReturnValueOnce(new Promise((resolve) => (second = resolve)))
    const on = { onClose: vi.fn(), onDone: vi.fn(), onFailed: vi.fn() }
    const view = render(<BulkPublishDialog target={{ ids: ['a', 'b', 'c'] }} publish {...on} />)
    await screen.findByRole('button', { name: 'Publish 3 photos' })
    view.rerender(<BulkPublishDialog target={{ ids: ['a', 'b'] }} publish {...on} />)
    expect(screen.getByRole('status').textContent).toBe('Counting…')
    expect(screen.queryByRole('button', { name: /^Publish \d/ })).toBeNull()
    second(found(2, 2))
    await screen.findByRole('button', { name: 'Publish 2 photos' })
  })

  it('Escape and the backdrop cancel, but not while it is writing', async () => {
    let finish: (v: BulkPublishOut) => void = () => {}
    set.mockResolvedValueOnce(found(1, 1)).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    const on = open()
    fireEvent.click(await screen.findByRole('button', { name: 'Publish 1 photo' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.mouseDown(document.querySelector('.leave-backdrop')!)
    expect(on.onClose).not.toHaveBeenCalled()
    finish(found(1, 1, 0, 0, 0, true))
    await vi.waitFor(() => expect(on.onDone).toHaveBeenCalled())
    cleanup()
    set.mockResolvedValue(found(1, 1))
    const again = open()
    await screen.findByRole('button', { name: 'Publish 1 photo' })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(again.onClose).toHaveBeenCalledOnce()
  })
})
