// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { GalleryItem } from '../api'
import { PhotoDetails, type OpenDetail } from './PhotoDetails'

afterEach(cleanup)

type Tags = Pick<GalleryItem, 'equipment' | 'site'>
const scope = { name: 'Seestar S30', description: 'ZWO, alt-az' }
const park = { name: 'Cherry Springs Park, PA', latitude: 41.6628, longitude: -77.8236 }

function Harness({ tags, first = null }: { tags: Tags; first?: OpenDetail }) {
  const [open, setOpen] = useState<OpenDetail>(first)
  return (
    <div>
      <PhotoDetails item={tags} open={open} onOpen={setOpen} />
      <p data-testid="outside">sky</p>
      <output data-testid="open">{open ?? 'none'}</output>
    </div>
  )
}
const state = () => screen.getByTestId('open').textContent

describe('PhotoDetails', () => {
  it('has nothing to show for a photo with neither', () => {
    const { container } = render(<Harness tags={{ equipment: null, site: null }} />)
    expect(container.querySelector('.viewer-tag')).toBeNull()
  })

  it('is plain text where there is nothing behind the name', () => {
    render(
      <Harness
        tags={{
          equipment: { name: 'Dobson', description: null },
          site: { name: 'Backyard', latitude: null, longitude: null },
        }}
      />,
    )
    expect(screen.getByText('Dobson').tagName).toBe('SPAN')
    expect(screen.getByText('Backyard').tagName).toBe('SPAN')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('opens the telescope’s description and the site’s position, one at a time', () => {
    render(<Harness tags={{ equipment: scope, site: park }} />)
    const telescope = screen.getByRole('button', { name: 'Seestar S30' })
    const site = screen.getByRole('button', { name: 'Cherry Springs Park, PA' })
    expect(telescope.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(telescope)
    expect(telescope.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('dialog', { name: 'About Seestar S30' }).textContent).toContain('ZWO, alt-az')
    fireEvent.click(site)
    expect(screen.queryByText('ZWO, alt-az')).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Where Cherry Springs Park, PA is' }).textContent).toContain(
      '41.6628° N, 77.8236° W',
    )
    fireEvent.click(site)
    expect(state()).toBe('none')
  })

  it('closes on a press anywhere else, and not on one inside it', () => {
    render(<Harness tags={{ equipment: scope, site: park }} first="equipment" />)
    fireEvent.pointerDown(screen.getByRole('dialog'))
    expect(state()).toBe('equipment')
    fireEvent.pointerDown(screen.getByTestId('outside'))
    expect(state()).toBe('none')
  })

  it('shows the owner’s words as text, never as markup', () => {
    const description = '<img src=x onerror="alert(1)"> & more'
    render(<Harness tags={{ equipment: { name: 'S30', description } }} first="equipment" />)
    const dialog = screen.getByRole('dialog')
    expect(dialog.querySelector('img')).toBeNull()
    expect(dialog.textContent).toContain(description)
  })

  it('shows nothing open for a detail the photo does not have', () => {
    render(<Harness tags={{ equipment: scope, site: { name: 'Backyard', latitude: null, longitude: null } }} first="site" />)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
