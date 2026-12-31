// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TagPickers } from './TagPickers'

afterEach(cleanup)

const SCOPES = [
  { id: 's30', name: 'Seestar S30', description: '' },
  { id: 's50', name: 'Seestar S50 Pro', description: 'Dual-band' },
]
const SITES = [{ id: 'home', name: 'Home', latitude: 1, longitude: 2, time_zone: null }]

describe('TagPickers (#510)', () => {
  it('renders nothing when Config holds no telescope and no site', () => {
    const { container } = render(
      <TagPickers equipment={[]} sites={[]} value={{ equipment_id: null, site_id: null }} onChange={vi.fn()} />,
    )
    expect(container.innerHTML).toBe('')
  })

  it('shows only the picker whose list has entries', () => {
    render(<TagPickers equipment={SCOPES} sites={[]} value={{ equipment_id: null, site_id: null }} onChange={vi.fn()} />)
    expect(screen.getByRole('combobox', { name: 'Telescope' })).toBeTruthy()
    expect(screen.queryByRole('combobox', { name: 'Site' })).toBeNull()
  })

  it('offers "none" first, then the entries by name in Config order, with the value chosen', () => {
    render(<TagPickers equipment={SCOPES} sites={SITES} value={{ equipment_id: 's50', site_id: null }} onChange={vi.fn()} />)
    const scope = screen.getByRole('combobox', { name: 'Telescope' }) as HTMLSelectElement
    expect([...scope.options].map((o) => o.textContent)).toEqual(['No telescope', 'Seestar S30', 'Seestar S50 Pro'])
    expect(scope.value).toBe('s50')
    const site = screen.getByRole('combobox', { name: 'Site' }) as HTMLSelectElement
    expect([...site.options].map((o) => o.textContent)).toEqual(['No site', 'Home'])
    expect(site.value).toBe('')
  })

  it('an id Config does not hold shows as none', () => {
    render(<TagPickers equipment={SCOPES} sites={SITES} value={{ equipment_id: 'gone', site_id: 'home' }} onChange={vi.fn()} />)
    expect((screen.getByRole('combobox', { name: 'Telescope' }) as HTMLSelectElement).value).toBe('')
  })

  it('a change gives only the id that was changed, null for "none"', () => {
    const onChange = vi.fn()
    render(<TagPickers equipment={SCOPES} sites={SITES} value={{ equipment_id: 's50', site_id: 'home' }} onChange={onChange} />)
    fireEvent.change(screen.getByRole('combobox', { name: 'Site' }), { target: { value: '' } })
    expect(onChange).toHaveBeenLastCalledWith({ site_id: null })
    fireEvent.change(screen.getByRole('combobox', { name: 'Telescope' }), { target: { value: 's30' } })
    expect(onChange).toHaveBeenLastCalledWith({ equipment_id: 's30' })
  })

  it('a telescope this page cannot name is not written as none when the site is changed', () => {
    const onChange = vi.fn()
    render(<TagPickers equipment={SCOPES} sites={SITES} value={{ equipment_id: 'added-elsewhere', site_id: null }} onChange={onChange} />)
    fireEvent.change(screen.getByRole('combobox', { name: 'Site' }), { target: { value: 'home' } })
    expect(onChange).toHaveBeenLastCalledWith({ site_id: 'home' })
  })

  it('disabled stops both', () => {
    render(<TagPickers equipment={SCOPES} sites={SITES} value={{ equipment_id: null, site_id: null }} onChange={vi.fn()} disabled />)
    expect((screen.getByRole('combobox', { name: 'Telescope' }) as HTMLSelectElement).disabled).toBe(true)
    expect((screen.getByRole('combobox', { name: 'Site' }) as HTMLSelectElement).disabled).toBe(true)
  })
})
