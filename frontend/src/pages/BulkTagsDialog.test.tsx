// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, type BulkTagsOut, type Equipment, type ObserverSite } from '../api'
import BulkTagsDialog from './BulkTagsDialog'
import { bulkSummary, COUNT_DEBOUNCE_MS } from './bulkTags'

vi.mock('../api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api')>()
  return { ...real, api: { ...real.api, setTagsForAll: vi.fn(), setTagsFor: vi.fn() } }
})

const scopes: Equipment[] = [
  { id: 'seestar-s30', name: 'Seestar S30', description: '' },
  { id: 's50', name: 'S50 Pro', description: '' },
]
const sites = [
  { id: 'home', name: 'Home' },
  { id: 'cherry-springs', name: 'Cherry Springs Park, PA' },
] as ObserverSite[]

const counts = (matched: number, changed = 0, trimmed = 0, applied = false): BulkTagsOut => ({ matched, changed, trimmed, applied, seen: 'mark' })
const set = vi.mocked(api.setTagsForAll)

function open(props: Partial<Parameters<typeof BulkTagsDialog>[0]> = {}) {
  const onClose = vi.fn()
  const onDone = vi.fn()
  const onFailed = vi.fn()
  render(
    <BulkTagsDialog
      equipment={scopes}
      sites={sites}
      defaults={{ equipment_id: 'seestar-s30', site_id: 'cherry-springs' }}
      page={{ q: 'veil' }}
      filtered
      onClose={onClose}
      onDone={onDone}
      onFailed={onFailed}
      {...props}
    />,
  )
  return { onClose, onDone, onFailed }
}

const confirm = () => screen.getByRole('button', { name: /^Set/ })
const lastBody = () => set.mock.calls.at(-1)?.[1]

beforeEach(() => {
  set.mockReset()
  set.mockResolvedValue(counts(30))
})
afterEach(cleanup)

describe('BulkTagsDialog (#510)', () => {
  it('opens on Cancel, asks how many match, and waits for a choice', async () => {
    open()
    expect(screen.getByRole('dialog', { name: 'Set telescope and site' })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))
    await screen.findByText('For the 30 photos that match the search and filters.')
    expect(set).toHaveBeenCalledWith({ q: 'veil' }, { trim_titles: false, dry_run: true })
    expect(screen.getByRole('status').textContent).toBe('Choose a telescope, a site or the tick.')
    expect(confirm().getAttribute('aria-disabled')).toBe('true')
    expect(confirm().textContent).toBe('Set for 30 photos')
    // The example is the owner's own default pair.
    expect(screen.getByText(/"Gamma Cygni Nebula \(Seestar S30 @ Cherry Springs Park, PA\)" becomes/)).toBeTruthy()
  })

  it('says "all" without a search or filter, and counts one photo as one', async () => {
    set.mockResolvedValue(counts(1))
    open({ filtered: false, page: {} })
    await screen.findByText('For your 1 photo.')
    expect(confirm().textContent).toBe('Set for 1 photo')
    cleanup()
    set.mockResolvedValue(counts(30))
    open({ filtered: false, page: {} })
    await screen.findByText('For all 30 photos.')
  })

  it('a picker sends only its own key: an id, null for none, nothing for "Leave as it is"', async () => {
    open()
    await screen.findByText(/For the 30 photos/)
    set.mockResolvedValue(counts(30, 25))
    fireEvent.change(screen.getByLabelText('Telescope'), { target: { value: 's50' } })
    await screen.findByText('25 of 30 photos change telescope or site.')
    expect(lastBody()).toEqual({ equipment_id: 's50', trim_titles: false, dry_run: true })
    expect(confirm().getAttribute('aria-disabled')).toBe('false')
    fireEvent.change(screen.getByLabelText('Site'), { target: { value: '' } })
    await waitFor(() => expect(lastBody()).toEqual({ equipment_id: 's50', site_id: null, trim_titles: false, dry_run: true }))
    fireEvent.change(screen.getByLabelText('Telescope'), { target: { value: '*' } })
    await waitFor(() => expect(lastBody()).toEqual({ site_id: null, trim_titles: false, dry_run: true }))
  })

  it('the tick counts titles, says there is no undo, and nothing to change keeps the button off', async () => {
    open()
    await screen.findByText(/For the 30 photos/)
    expect(screen.queryByText('This cannot be undone.')).toBeNull()
    set.mockResolvedValue(counts(30, 0, 1))
    fireEvent.click(screen.getByLabelText(/Remove the telescope and site from the end of titles/))
    await screen.findByText('No photo changes telescope or site. 1 title is shortened.')
    expect(lastBody()).toEqual({ trim_titles: true, dry_run: true })
    expect(screen.getByText('This cannot be undone.')).toBeTruthy()
    expect(confirm().getAttribute('aria-disabled')).toBe('false')
    set.mockResolvedValue(counts(30, 0, 0))
    fireEvent.change(screen.getByLabelText('Site'), { target: { value: 'home' } })
    await screen.findByText('Nothing would change.')
    expect(confirm().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(confirm())
    expect(set.mock.calls.every(([, body]) => body.dry_run)).toBe(true)
  })

  it('an answer to an older question is dropped', async () => {
    open()
    await screen.findByText(/For the 30 photos/)
    let late!: (v: BulkTagsOut) => void
    set.mockReturnValueOnce(new Promise<BulkTagsOut>((r) => (late = r)))
    fireEvent.change(screen.getByLabelText('Telescope'), { target: { value: 's50' } })
    await waitFor(() => expect(set).toHaveBeenCalledTimes(2))
    set.mockResolvedValue(counts(30, 7))
    fireEvent.change(screen.getByLabelText('Telescope'), { target: { value: 'seestar-s30' } })
    await screen.findByText('7 of 30 photos change telescope or site.')
    await act(async () => late(counts(30, 29)))
    expect(screen.getByRole('status').textContent).toBe('7 of 30 photos change telescope or site.')
  })

  it('applies with what is chosen and hands the answer on', async () => {
    const { onDone } = open()
    await screen.findByText(/For the 30 photos/)
    set.mockResolvedValue(counts(30, 25))
    fireEvent.change(screen.getByLabelText('Telescope'), { target: { value: 's50' } })
    await screen.findByText(/25 of 30/)
    const done = counts(31, 26, 0, true)
    set.mockResolvedValue(done)
    fireEvent.click(confirm())
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(done))
    // Held to the numbers that were on the page.
    expect(lastBody()).toEqual({ equipment_id: 's50', trim_titles: false, dry_run: false, expect: { matched: 30, changed: 25, trimmed: 0, seen: 'mark' } })
  })

  it('a refusal stays in the dialog, in the server’s words', async () => {
    const { onDone, onClose } = open()
    await screen.findByText(/For the 30 photos/)
    set.mockResolvedValue(counts(30, 25))
    fireEvent.change(screen.getByLabelText('Telescope'), { target: { value: 's50' } })
    await screen.findByText(/25 of 30/)
    set.mockRejectedValue(new ApiError(422, 'That telescope is no longer in Config. Reload the page and choose again.'))
    fireEvent.click(confirm())
    expect((await screen.findByRole('alert')).textContent).toContain('no longer in Config')
    expect(onDone).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    // A new choice is a new question: the old refusal goes.
    set.mockResolvedValue(counts(30, 5))
    fireEvent.change(screen.getByLabelText('Telescope'), { target: { value: 'seestar-s30' } })
    expect(screen.queryByRole('alert')).toBeNull()
    await screen.findByText(/5 of 30/)
  })

  it('numbers that moved stop the write, and the photos are counted again', async () => {
    const { onDone, onFailed } = open()
    await screen.findByText(/For the 30 photos/)
    set.mockResolvedValue(counts(30, 25))
    fireEvent.change(screen.getByLabelText('Telescope'), { target: { value: 's50' } })
    await screen.findByText(/25 of 30/)
    set.mockRejectedValueOnce(new ApiError(409, 'The photos have changed since they were counted. Check the numbers again.'))
    set.mockResolvedValue(counts(31, 26))
    fireEvent.click(confirm())
    expect((await screen.findByRole('alert')).textContent).toBe('The photos have changed since they were counted. Check the numbers again.')
    await screen.findByText('26 of 31 photos change telescope or site.')
    expect(confirm().textContent).toBe('Set for 31 photos')
    expect(onDone).not.toHaveBeenCalled()
    expect(onFailed).toHaveBeenCalledTimes(1)
  })

  it('an answer that never came says the outcome is unknown, and a lost session says nothing', async () => {
    const { onFailed } = open()
    await screen.findByText(/For the 30 photos/)
    set.mockResolvedValue(counts(30, 25))
    fireEvent.change(screen.getByLabelText('Telescope'), { target: { value: 's50' } })
    await screen.findByText(/25 of 30/)
    set.mockRejectedValueOnce(new ApiError(504, 'Request failed (HTTP 504)'))
    fireEvent.click(confirm())
    expect((await screen.findByRole('alert')).textContent).toMatch(/HTTP 504.* may or may not have been changed/)
    expect(onFailed).toHaveBeenCalledTimes(1)
    await screen.findByText(/25 of 30/)
    // The session is gone: the write and the count after it are both refused, and the
    // dialog says nothing while the shell goes to the sign-in page.
    set.mockRejectedValue(new ApiError(401, 'Not signed in.', true))
    fireEvent.click(confirm())
    await waitFor(() => expect(onFailed).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(set.mock.calls.at(-1)?.[1].dry_run).toBe(true))
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a count that cannot be read says so and keeps the button off', async () => {
    set.mockRejectedValue(new ApiError(500, 'Internal Server Error'))
    open()
    expect((await screen.findByRole('alert')).textContent).toContain('could not be counted')
    expect(confirm().getAttribute('aria-disabled')).toBe('true')
    // No number from an earlier question stays beside it, and the count can be asked again.
    expect(confirm().textContent).toBe('Set')
    set.mockResolvedValue(counts(30))
    fireEvent.click(screen.getByRole('button', { name: 'Count again' }))
    await screen.findByText('For the 30 photos that match the search and filters.')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('Escape and the backdrop cancel, but not while it is applying', async () => {
    const { onClose } = open()
    await screen.findByText(/For the 30 photos/)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement!)
    expect(onClose).toHaveBeenCalledTimes(2)
    set.mockResolvedValue(counts(30, 25))
    fireEvent.change(screen.getByLabelText('Telescope'), { target: { value: 's50' } })
    await screen.findByText(/25 of 30/)
    set.mockReturnValue(new Promise(() => {}))
    fireEvent.click(confirm())
    await waitFor(() => expect(confirm().textContent).toBe('Setting…'))
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('leaves out a picker whose list is empty, and falls back to the written example', async () => {
    open({ sites: [], defaults: { equipment_id: 'seestar-s30', site_id: null } })
    await screen.findByText(/For the 30 photos/)
    expect(screen.queryByLabelText('Site')).toBeNull()
    expect(screen.getByLabelText('Telescope')).toBeTruthy()
    expect(screen.getByText(/"Gamma Cygni Nebula \(Seestar S30\)" becomes/)).toBeTruthy()
  })

  it('a choice Config has lost since is read as "Leave as it is"', async () => {
    const view = open()
    await screen.findByText(/For the 30 photos/)
    fireEvent.change(screen.getByLabelText('Telescope'), { target: { value: 's50' } })
    await waitFor(() => expect(lastBody()).toMatchObject({ equipment_id: 's50' }))
    cleanup()
    // The same dialog, re-rendered by a page whose config no longer holds that telescope.
    set.mockClear()
    const { rerender } = render(
      <BulkTagsDialog equipment={scopes} sites={sites} page={{}} filtered={false} onClose={view.onClose} onDone={view.onDone} />,
    )
    fireEvent.change(screen.getByLabelText('Telescope'), { target: { value: 's50' } })
    await waitFor(() => expect(lastBody()).toMatchObject({ equipment_id: 's50' }))
    rerender(<BulkTagsDialog equipment={scopes.slice(0, 1)} sites={sites} page={{}} filtered={false} onClose={view.onClose} onDone={view.onDone} />)
    await waitFor(() => expect(lastBody()).toEqual({ trim_titles: false, dry_run: true }))
    expect((screen.getByLabelText('Telescope') as HTMLSelectElement).value).toBe('*')
    expect(await screen.findByText('Choose a telescope, a site or the tick.')).toBeTruthy()
  })

  it('Tab stays inside the dialog', async () => {
    open()
    await screen.findByText(/For the 30 photos/)
    const cancel = screen.getByRole('button', { name: 'Cancel' })
    cancel.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(screen.getByLabelText('Telescope'))
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(cancel)
  })
})

describe('bulkSummary', () => {
  it.each([
    [counts(30, 25, 3, true), '25 photos changed telescope or site; 3 titles shortened.'],
    [counts(30, 1, 0, true), '1 photo changed telescope or site.'],
    [counts(30, 0, 1, true), '1 title shortened.'],
    [counts(30, 0, 0, true), 'Nothing changed.'],
  ])('%o', (result, text) => {
    expect(bulkSummary(result)).toBe(text)
  })
  it('for ticked photos it names them by id, and says they are the ones selected (#513)', async () => {
    const byId = vi.mocked(api.setTagsFor)
    byId.mockReset()
    byId.mockResolvedValueOnce(counts(2)).mockResolvedValueOnce(counts(2, 2)).mockResolvedValueOnce(counts(2, 2, 0, true))
    const view = open({ ids: ['a', 'b'] })
    await screen.findByText('For the 2 photos you selected.')
    expect(byId).toHaveBeenCalledWith({ ids: ['a', 'b'] }, { trim_titles: false, dry_run: true })
    expect(set).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Telescope'), { target: { value: 's50' } })
    await screen.findByText('2 of 2 photos change telescope or site.')
    fireEvent.click(screen.getByRole('button', { name: 'Set for 2 photos' }))
    await waitFor(() => expect(view.onDone).toHaveBeenCalledWith(counts(2, 2, 0, true)))
    expect(byId).toHaveBeenLastCalledWith(
      { ids: ['a', 'b'] },
      { equipment_id: 's50', trim_titles: false, dry_run: false, expect: { matched: 2, changed: 2, trimmed: 0, seen: 'mark' } },
    )
    cleanup()
    byId.mockResolvedValue(counts(1))
    open({ ids: ['a'] })
    await screen.findByText('For the 1 photo you selected.')
  })

  it('the wait before a count is short', () => expect(COUNT_DEBOUNCE_MS).toBeLessThanOrEqual(300))
})
