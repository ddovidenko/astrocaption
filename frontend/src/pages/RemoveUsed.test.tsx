// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import EquipmentPanel from './EquipmentPanel'
import RemoveUsed from './RemoveUsed'

afterEach(cleanup)

describe('RemoveUsed (#510)', () => {
  it('removes at once what no photo uses', () => {
    const onRemove = vi.fn()
    render(<RemoveUsed noun="telescope" count={0} busy={false} onRemove={onRemove} />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove telescope' }))
    expect(onRemove).toHaveBeenCalledTimes(1)
  })

  it.each([
    [7, 'telescope', '7 photos use this telescope. Removing it leaves them with none.'],
    [1, 'site', '1 photo uses this site. Removing it leaves that photo with none.'],
  ] as const)('asks first when %i photo(s) use the %s, and says how many', (count, noun, question) => {
    const onRemove = vi.fn()
    render(<RemoveUsed noun={noun} count={count} busy={false} onRemove={onRemove} />)
    fireEvent.click(screen.getByRole('button', { name: `Remove ${noun}` }))
    expect(onRemove).not.toHaveBeenCalled()
    expect(screen.getByText(question)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onRemove).not.toHaveBeenCalled()
    expect(screen.queryByText(question)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: `Remove ${noun}` }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(onRemove).toHaveBeenCalledTimes(1)
  })

  it('Cancel hands the focus back to the button, and a save that starts keeps the question open', () => {
    const onRemove = vi.fn()
    const view = render(<RemoveUsed noun="site" count={3} busy={false} onRemove={onRemove} />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove site' }))
    view.rerender(<RemoveUsed noun="site" count={3} busy onRemove={onRemove} />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(onRemove).not.toHaveBeenCalled()
    expect(screen.getByText(/3 photos use this site/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove site' }))
  })

  it('Escape from elsewhere on the page closes the question without taking the focus', () => {
    render(
      <>
        <input aria-label="Other field" />
        <RemoveUsed noun="site" count={3} busy={false} onRemove={vi.fn()} />
      </>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Remove site' }))
    const other = screen.getByLabelText('Other field')
    other.focus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
    expect(document.activeElement).toBe(other)
  })

  it('does nothing while a save runs, and stays focusable', () => {
    const onRemove = vi.fn()
    render(<RemoveUsed noun="site" count={3} busy onRemove={onRemove} />)
    const button = screen.getByRole('button', { name: 'Remove site' }) as HTMLButtonElement
    expect([button.disabled, button.getAttribute('aria-disabled')]).toEqual([false, 'true'])
    fireEvent.click(button)
    expect(onRemove).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
  })
})

describe('EquipmentPanel use counts and unread telescopes (#510)', () => {
  const s30 = { key: 's30', id: 's30', name: 'Seestar S30', description: '' }
  const fresh = { key: 'k2', id: 's50', name: 'S50', description: '' }

  it('asks before removing a saved telescope photos use, not one never saved', () => {
    const onChange = vi.fn()
    render(
      <form>
        <EquipmentPanel equipment={[s30, fresh]} defaultId="s30" savedIds={['s30']} use={{ s30: 2, s50: 9 }} onChange={onChange} busy={false} />
      </form>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Edit Seestar S30' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove telescope' }))
    expect(screen.getByText('2 photos use this telescope. Removing it leaves them with none.')).toBeTruthy()
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit S50' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove telescope' }))
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('says how many telescopes the file holds unread', () => {
    render(
      <form>
        <EquipmentPanel equipment={[s30]} defaultId="s30" savedIds={['s30']} unread={2} onChange={vi.fn()} busy={false} />
      </form>,
    )
    expect(
      screen.getByText(
        '2 telescopes in config.json were not read and are not shown. Saving a change to the telescopes will remove them from the file. The server log says why.',
      ),
    ).toBeTruthy()
  })
})
