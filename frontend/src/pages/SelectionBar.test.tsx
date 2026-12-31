// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NONE, selectAll, toggle, type Selection } from './selection'
import SelectionBar from './SelectionBar'

afterEach(cleanup)

const ticked = (n: number) => Array.from({ length: n }, (_, i) => `img-${i}`).reduce(toggle, NONE)

function bar(selection: Selection, matching: number | null = 55, tagsOffered = true) {
  const on = { onSelectAll: vi.fn(), onClear: vi.fn(), onTags: vi.fn(), onPublish: vi.fn(), onUnpublish: vi.fn(), onDelete: vi.fn() }
  render(<SelectionBar selection={selection} matching={matching} tagsOffered={tagsOffered} {...on} />)
  return on
}
const off = (name: string | RegExp) => screen.getByRole('button', { name }).getAttribute('aria-disabled') === 'true'

describe('SelectionBar', () => {
  it('is not there while nothing is selected', () => {
    bar(NONE)
    expect(screen.queryByRole('region', { name: 'Selected photos' })).toBeNull()
  })

  it('counts the ticked photos and offers the rest', () => {
    const on = bar(ticked(3))
    expect(screen.getByRole('status').textContent).toBe('3 selected')
    fireEvent.click(screen.getByRole('button', { name: 'Select all 55 that match' }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    fireEvent.click(screen.getByRole('button', { name: 'Set telescope and site…' }))
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }))
    fireEvent.click(screen.getByRole('button', { name: 'Unpublish' }))
    const del = screen.getByRole('button', { name: 'Delete…' })
    expect(del.classList.contains('danger')).toBe(true)
    fireEvent.click(del)
    for (const called of Object.values(on)) expect(called).toHaveBeenCalledOnce()
  })

  it('says one, and offers no "all" when everything that matches is ticked or not counted yet', () => {
    bar(ticked(1), 1)
    expect(screen.getByRole('status').textContent).toBe('1 selected')
    expect(screen.queryByRole('button', { name: /Select all/ })).toBeNull()
    cleanup()
    bar(ticked(2), null)
    expect(screen.queryByRole('button', { name: /Select all/ })).toBeNull()
  })

  it('says how many of the ticked photos are not on the page', () => {
    const on = { onSelectAll: vi.fn(), onClear: vi.fn(), onTags: vi.fn(), onPublish: vi.fn(), onUnpublish: vi.fn(), onDelete: vi.fn() }
    render(<SelectionBar selection={ticked(3)} matching={55} tagsOffered notShown={1} {...on} />)
    expect(screen.getByRole('status').textContent).toBe('3 selected, 1 not shown')
    cleanup()
    // Not while all that match are selected: most of those are not on the page by nature.
    render(<SelectionBar selection={selectAll(ticked(3))} matching={55} tagsOffered notShown={1} {...on} />)
    expect(screen.getByRole('status').textContent).toBe('All 55 that match are selected')
  })

  it('says when all that match are selected', () => {
    bar(selectAll(ticked(2)))
    expect(screen.getByRole('status').textContent).toBe('All 55 that match are selected')
    expect(screen.queryByRole('button', { name: /Select all/ })).toBeNull()
    cleanup()
    bar(selectAll(NONE), null)
    expect(screen.getByRole('status').textContent).toBe('All that match are selected')
  })

  it('Delete is off for all that match, says why, and does nothing', () => {
    const on = bar(selectAll(ticked(2)))
    expect(off('Delete…')).toBe(true)
    expect(screen.getByText('Delete works on photos you ticked yourself, not on “all that match”. Clear, then tick the ones to delete.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Delete…' }))
    expect(on.onDelete).not.toHaveBeenCalled()
    // The other actions still work on all that match.
    expect(off('Publish')).toBe(false)
    cleanup()
    bar(ticked(2))
    expect(off('Delete…')).toBe(false)
    expect(screen.queryByText(/Delete works on photos you ticked yourself/)).toBeNull()
  })

  it('leaves the tag action out when Config has no telescope and no site', () => {
    bar(ticked(1), 55, false)
    expect(screen.queryByRole('button', { name: 'Set telescope and site…' })).toBeNull()
  })

  it('switches its actions off past the most one request may name, and says why', () => {
    const on = bar(ticked(501), 900)
    expect(off('Publish') && off('Unpublish') && off('Set telescope and site…') && off('Delete…')).toBe(true)
    expect(screen.getByText('That is more than 500 photos. Use “Select all that match” or tick fewer.')).toBeTruthy()
    const general = screen.getByText('That is more than 500 photos. Use “Select all that match” or tick fewer.')
    const forDelete = screen.getByText('To delete, tick 500 photos or fewer.')
    // The general reason first, then the one that is Delete's alone.
    expect(general.compareDocumentPosition(forDelete) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }))
    expect(on.onPublish).not.toHaveBeenCalled()
    // The way out still works.
    expect(off('Select all 900 that match')).toBe(false)
  })
})
