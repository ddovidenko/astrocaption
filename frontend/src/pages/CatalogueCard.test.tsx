// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import type { CatalogueEntry } from '../api'
import CatalogueCard from './CatalogueCard'
import { crab, m2 } from './catalogueTestData'

afterEach(cleanup)

const show = (entry: CatalogueEntry) =>
  render(
    <MemoryRouter>
      <CatalogueCard entry={entry} to="/?entry=messier%3AM+1" />
    </MemoryRouter>,
  )

describe('CatalogueCard', () => {
  it('a photographed entry is its newest picture, linked to the filtered list', () => {
    show({ ...crab, photos: 1 })
    const link = screen.getByRole('link')
    expect(link.getAttribute('href')).toBe('/?entry=messier%3AM+1')
    const img = screen.getByRole('img', { name: 'Crab in Ha' })
    expect(img.getAttribute('src')).toBe('/api/images/img-1/files/thumb')
    expect(img.getAttribute('loading')).toBe('lazy')
    expect(link.textContent).toContain('M 1 · Crab Nebula')
    expect(screen.getByText('Supernova remnant · Tau')).toBeTruthy()
    expect(screen.getByText('5h 35m +22° 01′ · 8′ · mag 8.4')).toBeTruthy()
    expect(screen.queryByText(/photos$/)).toBeNull()
  })

  it('says how many photos there are when there are several', () => {
    show({ ...crab, photos: 3 })
    expect(screen.getByText('3 photos')).toBeTruthy()
  })

  it('a gap is an empty box with the same text and no link', () => {
    const { container } = show(m2)
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.queryByRole('img')).toBeNull()
    expect(container.querySelector('.catalogue-entry.gap .ghost')?.textContent).toBe('M 2')
    expect(container.querySelector('figcaption')?.textContent).toBe('M 2Globular cluster · Aqr21h 33m −0° 49′ · 16′ · mag\u00a06.5')
  })

  it('a gap that is in an image with its label off shows that image and opens its editor', () => {
    const { container } = show({ ...m2, unlabelled: { id: 'img-7', title: 'Aquarius wide', thumb_url: '/api/images/img-7/files/thumb' } })
    expect(screen.getByRole('link').getAttribute('href')).toBe('/images/img-7')
    expect(screen.getByRole('img', { name: 'Aquarius wide' }).getAttribute('src')).toBe('/api/images/img-7/files/thumb')
    expect(screen.getByText('In frame, label off')).toBeTruthy()
    expect(container.querySelector('.catalogue-entry.gap.label-off')).toBeTruthy()
    expect(container.querySelector('.ghost')).toBeNull()
  })

  it('a photographed entry ignores an image that has it with its label off', () => {
    show({ ...crab, unlabelled: { id: 'img-7', title: 'Taurus wide', thumb_url: '/t' } })
    expect(screen.getByRole('link').getAttribute('href')).toBe('/?entry=messier%3AM+1')
    expect(screen.queryByText('In frame, label off')).toBeNull()
  })
})
