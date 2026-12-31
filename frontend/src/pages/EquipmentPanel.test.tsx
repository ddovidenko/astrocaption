// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EquipmentDraft } from './configForm'
import EquipmentPanel from './EquipmentPanel'

const s30: EquipmentDraft = { key: 's30', id: 's30', name: 'Seestar S30', description: 'ZWO smart scope' }
const s50: EquipmentDraft = { key: 's50', id: 's50', name: 'Seestar S50 Pro', description: '' }

/** The panel in a form, with the list kept as the page keeps it: what it sends comes back. */
function mount(equipment: EquipmentDraft[] = [s30, s50], defaultId = equipment[0]?.id ?? '', busy = false, savedIds: string[] = equipment.map((e) => e.id)) {
  const onChange = vi.fn()
  const now = { equipment, defaultId }
  function Page() {
    const [state, setState] = useState({ equipment, defaultId })
    now.equipment = state.equipment
    now.defaultId = state.defaultId
    return (
      <form>
        <EquipmentPanel
          equipment={state.equipment}
          defaultId={state.defaultId}
          savedIds={savedIds}
          onChange={(next, nextDefault) => {
            onChange(next, nextDefault)
            setState({ equipment: next, defaultId: nextDefault })
          }}
          busy={busy}
        />
      </form>
    )
  }
  render(<Page />)
  return { onChange, now }
}

const lines = () => [...document.querySelectorAll('.site-line')].map((line) => line.textContent!.replace(/\s+/g, ' ').trim())
const edit = (name: string) => fireEvent.click(screen.getByRole('button', { name: `Edit ${name}` }))
const open = () => document.querySelector('.site-fields') as HTMLElement | null
const model = () => within(open()!).getByLabelText(/^Model/) as HTMLInputElement
const description = () => within(open()!).getByLabelText(/^Description/) as HTMLTextAreaElement
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })

afterEach(cleanup)

describe('EquipmentPanel (#510)', () => {
  it('lists the telescopes, the default marked, each with its description', () => {
    mount()
    expect(screen.getByRole('heading', { name: 'Equipment' })).toBeTruthy()
    expect(lines()).toEqual(['Seestar S30 Default ZWO smart scope Edit', 'Seestar S50 Pro Edit'])
    expect(open()).toBeNull()
  })

  it('says so when there are none', () => {
    mount([])
    expect(screen.getByText('No telescope yet.')).toBeTruthy()
  })

  it('adds a telescope, opens its fields with the name selected, and makes the first one the default', () => {
    const { now } = mount([])
    fireEvent.click(button('+ Add a telescope'))
    expect(now.equipment).toMatchObject([{ id: 'new-telescope', name: 'New telescope', description: '' }])
    expect(now.defaultId).toBe('new-telescope')
    expect(document.activeElement).toBe(model())
    // A second one does not take the default.
    type(model(), 'Seestar S30')
    fireEvent.click(button('+ Add a telescope'))
    expect(now.equipment.map((e) => e.id)).toEqual(['seestar-s30', 'new-telescope'])
    expect(now.defaultId).toBe('seestar-s30')
  })

  it('follows the name with the id until the telescope is saved, the default following it', () => {
    const fresh: EquipmentDraft = { key: 'new:1', id: 'new-telescope', name: 'New telescope', description: '' }
    const { now } = mount([fresh], 'new-telescope', false, [])
    edit('New telescope')
    type(model(), 'Seestar S50 Pro')
    expect(now.equipment[0]).toMatchObject({ key: 'new:1', id: 'seestar-s50-pro', name: 'Seestar S50 Pro' })
    expect(now.defaultId).toBe('seestar-s50-pro')
    type(model(), '日本')
    expect(now.equipment[0]!.id).toBe('telescope')
  })

  it('keeps a saved telescope’s id when it is renamed, and never gives a new one a saved id', () => {
    const { now } = mount([s30], 's30', false, ['s30', 's50'])
    edit('Seestar S30')
    type(model(), 'Dwarf 3')
    expect(now.equipment[0]).toMatchObject({ id: 's30', name: 'Dwarf 3' })
    fireEvent.click(button('Done editing Dwarf 3'))
    fireEvent.click(button('+ Add a telescope'))
    type(model(), 'S50') // the id of one removed on this page but still saved
    expect(now.equipment[1]!.id).toBe('s50-2')
  })

  it('edits the description and counts it as the one line it is stored as', () => {
    const { now } = mount()
    edit('Seestar S50 Pro')
    type(description(), 'Dual-band\n  filter')
    expect(now.equipment[1]!.description).toBe('Dual-band\n  filter')
    expect(within(open()!).getByText('284 left')).toBeTruthy()
    type(description(), 'x'.repeat(301))
    expect(within(open()!).getByText('1 over').className).toContain('over')
    expect(description().validity.valid).toBe(false)
  })

  it('will not close a telescope with a blank name, or a name another has in any case', () => {
    mount()
    edit('Seestar S50 Pro')
    type(model(), '   ')
    fireEvent.click(within(open()!).getByRole('button', { name: 'Done' }))
    expect(open()).not.toBeNull()
    type(model(), 'SEESTAR s30')
    expect(model().validationMessage).toBe('Another telescope has this name.')
    edit('Seestar S30') // nor is another opened over it
    expect(model().value).toBe('SEESTAR s30')
    type(model(), 'Seestar S50')
    fireEvent.click(within(open()!).getByRole('button', { name: 'Done' }))
    expect(open()).toBeNull()
    expect(document.activeElement).toBe(button('Edit Seestar S50'))
  })

  it('Make default moves the mark, and is not offered on the default', () => {
    const { now } = mount()
    edit('Seestar S30')
    expect(within(open()!).queryByRole('button', { name: 'Make default' })).toBeNull()
    fireEvent.click(button('Done editing Seestar S30'))
    edit('Seestar S50 Pro')
    fireEvent.click(within(open()!).getByRole('button', { name: 'Make default' }))
    expect(now.defaultId).toBe('s50')
    expect(lines()[1]).toContain('Default')
  })

  it('removing the default passes it to the first one left; removing the last leaves none', () => {
    const { now } = mount()
    edit('Seestar S30')
    fireEvent.click(within(open()!).getByRole('button', { name: 'Remove telescope' }))
    expect(now.equipment.map((e) => e.id)).toEqual(['s50'])
    expect(now.defaultId).toBe('s50')
    expect(open()).toBeNull()
    expect(document.activeElement).toBe(button('+ Add a telescope'))
    edit('Seestar S50 Pro')
    fireEvent.click(within(open()!).getByRole('button', { name: 'Remove telescope' }))
    expect(now.equipment).toEqual([])
    expect(now.defaultId).toBe('')
  })

  it('removing one that is not the default leaves the default alone', () => {
    const { now } = mount()
    edit('Seestar S50 Pro')
    fireEvent.click(within(open()!).getByRole('button', { name: 'Remove telescope' }))
    expect(now.defaultId).toBe('s30')
  })

  it('at twenty telescopes Add says so, is aria-disabled and does nothing', () => {
    const many = Array.from({ length: 20 }, (_, n) => ({ key: `k${n}`, id: `s${n}`, name: `Scope ${n}`, description: '' }))
    const { onChange } = mount(many)
    const add = button('+ Add a telescope')
    expect(add.getAttribute('aria-disabled')).toBe('true')
    expect(add.disabled).toBe(false)
    expect(screen.getByText('At most 20 telescopes.')).toBeTruthy()
    fireEvent.click(add)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('while a save runs nothing is disabled, and add, remove and default do nothing', () => {
    const { onChange } = mount([s30, s50], 's30', true)
    edit('Seestar S50 Pro')
    for (const name of ['Make default', 'Remove telescope']) {
      const control = within(open()!).getByRole('button', { name })
      expect(control.getAttribute('aria-disabled')).toBe('true')
      expect((control as HTMLButtonElement).disabled).toBe(false)
      fireEvent.click(control)
    }
    fireEvent.click(button('+ Add a telescope'))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('warns that a save takes a telescope off the photos whose telescope the list does not hold (#510)', () => {
    const panel = (strays?: number) => render(<EquipmentPanel equipment={[s30]} defaultId="s30" savedIds={['s30']} onChange={vi.fn()} busy={false} strays={strays} />)
    panel(7)
    expect(screen.getByText(/^7 photos carry a telescope that is not in this list\. Saving this list takes it off them;/)).toBeTruthy()
    cleanup()
    panel(0)
    expect(screen.queryByText(/not in this list/)).toBeNull()
    cleanup()
    panel()
    expect(screen.queryByText(/not in this list/)).toBeNull()
  })
})
