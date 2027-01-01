// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, type BulkDeleteOut } from '../api'
import BulkDeleteDialog from './BulkDeleteDialog'

vi.mock('../api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api')>()
  return { ...real, api: { ...real.api, deleteFor: vi.fn() } }
})

const del = vi.mocked(api.deleteFor)
const found = (matched: number, published = 0, applied = false): BulkDeleteOut => ({ matched, published, applied, seen: 'mark' })

function open(ids = ['a', 'b', 'c'], leftOut = 0) {
  const on = { onClose: vi.fn(), onDone: vi.fn(), onFailed: vi.fn(), onGone: vi.fn() }
  render(<BulkDeleteDialog ids={ids} leftOut={leftOut} {...on} />)
  return on
}

beforeEach(() => del.mockReset())
afterEach(cleanup)

describe('BulkDeleteDialog (#513)', () => {
  it('counts first, with the focus on Cancel, then asks with the numbers', async () => {
    del.mockResolvedValue(found(3, 2))
    open()
    expect(screen.getByRole('dialog', { name: 'Delete photos' })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('status').textContent).toBe('Counting…')
    await screen.findByText('Delete 3 photos? Their files, labels and gallery copies go with them. This cannot be undone.')
    expect(screen.getByText('2 of them are published and will leave the gallery.')).toBeTruthy()
    expect(del).toHaveBeenCalledExactlyOnceWith(['a', 'b', 'c'], { dry_run: true })
    const button = screen.getByRole('button', { name: 'Delete 3 photos' })
    expect(button.classList.contains('danger')).toBe(true)
  })

  it('deletes with the numbers it showed, and hands the answer on', async () => {
    del.mockResolvedValueOnce(found(3, 2)).mockResolvedValueOnce(found(3, 2, true))
    const on = open()
    fireEvent.click(await screen.findByRole('button', { name: 'Delete 3 photos' }))
    await vi.waitFor(() => expect(on.onDone).toHaveBeenCalledWith(found(3, 2, true)))
    expect(del).toHaveBeenLastCalledWith(['a', 'b', 'c'], { dry_run: false, expect: { matched: 3, published: 2, seen: 'mark' } })
  })

  it('says what is left alone because it is not on the page', async () => {
    del.mockResolvedValue(found(2))
    open(['a', 'b'], 1)
    await screen.findByText('1 selected photo is not shown here and is left alone.')
  })

  it('with none of the selected photos on the page it asks the server nothing and says so', () => {
    const on = open([], 2)
    expect(screen.getByText('None of the selected photos are shown here, so there is nothing to delete. Show more of the list to find them, or clear the selection.')).toBeTruthy()
    expect(del).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /^Delete/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(on.onClose).toHaveBeenCalledOnce()
  })

  it('offers only Close when none of the photos exists any more, and never deletes', async () => {
    del.mockResolvedValue(found(0))
    const on = open()
    await screen.findByText('These photos no longer exist.')
    expect(screen.queryByRole('button', { name: /^Delete/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(on.onClose).toHaveBeenCalledOnce()
    expect(del).toHaveBeenCalledOnce()
  })

  it('numbers that moved stop the delete, say so, and are counted again', async () => {
    del
      .mockResolvedValueOnce(found(3, 0))
      .mockRejectedValueOnce(new ApiError(409, 'The photos have changed since they were counted. Check the numbers again.'))
      .mockResolvedValueOnce(found(3, 1))
    const on = open()
    fireEvent.click(await screen.findByRole('button', { name: 'Delete 3 photos' }))
    expect((await screen.findByRole('alert')).textContent).toBe('The photos have changed since they were counted. Check the numbers again.')
    await screen.findByText('1 of them is published and will leave the gallery.')
    expect(on.onDone).not.toHaveBeenCalled()
    expect(on.onFailed).toHaveBeenCalledOnce()
  })

  it('a delete that got no answer says the outcome is unknown', async () => {
    del.mockResolvedValueOnce(found(2)).mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(found(0))
    const on = open(['a', 'b'])
    fireEvent.click(await screen.findByRole('button', { name: 'Delete 2 photos' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/The photos may or may not have been deleted; they are being counted again\.$/)
    await screen.findByText('These photos no longer exist.')
    expect(on.onFailed).toHaveBeenCalledOnce()
    // Gone is the answer to "may or may not": that line goes, and the page is told which
    // photos to let go of.
    expect(screen.queryByRole('alert')).toBeNull()
    expect(on.onGone).toHaveBeenCalledExactlyOnceWith(['a', 'b'])
  })

  it('a count that cannot be read says so and can be asked again', async () => {
    del.mockRejectedValueOnce(new ApiError(500, 'Something went wrong on the server.')).mockResolvedValueOnce(found(1))
    open(['a'])
    expect((await screen.findByRole('alert')).textContent).toContain('The photos could not be counted.')
    expect(screen.queryByRole('button', { name: /^Delete \d/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Count again' }))
    await screen.findByRole('button', { name: 'Delete 1 photo' })
  })

  it('Escape and the backdrop cancel, but not while it is deleting', async () => {
    let finish: (v: BulkDeleteOut) => void = () => {}
    del.mockResolvedValueOnce(found(1)).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    const on = open(['a'])
    fireEvent.click(await screen.findByRole('button', { name: 'Delete 1 photo' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.mouseDown(document.querySelector('.leave-backdrop')!)
    expect(on.onClose).not.toHaveBeenCalled()
    finish(found(1, 0, true))
    await vi.waitFor(() => expect(on.onDone).toHaveBeenCalled())
  })
})
