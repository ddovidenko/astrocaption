// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import GalleryCard from './GalleryCard'
import { galleryItem as item } from './galleryTestItem'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const overlay = () => screen.getByAltText('Orion, annotated') as HTMLImageElement
const revealed = () => overlay().classList.contains('revealed')

describe('GalleryCard', () => {
  it('reveals the annotated preview while hovered with a mouse', () => {
    render(
      <MemoryRouter>
        <GalleryCard item={item} plain={item.thumb_url} annotated={item.annotated_preview_url} to="/gallery/img-1" />
      </MemoryRouter>,
    )
    expect(revealed()).toBe(false)
    fireEvent.pointerEnter(screen.getByRole('link'), { pointerType: 'mouse' })
    expect(revealed()).toBe(true)
    fireEvent.pointerLeave(screen.getByRole('link'), { pointerType: 'mouse' })
    expect(revealed()).toBe(false)
  })

  it('a tap goes straight to the viewer, with no annotated preview on the way (#386)', () => {
    // A finger's events, in the order a browser sends them: the pointer enters as a touch, then
    // the click. Whether the click navigated is asserted on the rendered route: react-router's
    // Link calls preventDefault() itself, so the event's return value says nothing. The page is
    // told it is on a touch-first device, which is what used to make the first tap a reveal.
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(pointer: coarse)', media: q }))
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route
            path="/"
            element={
              <GalleryCard item={item} plain={item.thumb_url} annotated={item.annotated_preview_url} to="/gallery/img-1" />
            }
          />
          <Route path="/gallery/img-1" element={<div>Landed</div>} />
        </Routes>
      </MemoryRouter>,
    )
    const link = screen.getByRole('link')
    fireEvent.pointerEnter(link, { pointerType: 'touch' })
    expect(revealed()).toBe(false)
    fireEvent.click(link)
    expect(screen.getByText('Landed')).toBeTruthy()
  })

  it('frame="uniform" drops the inline aspect ratio; the default keeps the item\'s own', () => {
    const { container, unmount } = render(
      <MemoryRouter>
        <GalleryCard item={item} plain={item.preview_url} annotated={item.annotated_preview_url} to="/gallery/img-1" frame="uniform" />
      </MemoryRouter>,
    )
    const uniformFrame = container.querySelector('.gallery-frame') as HTMLElement
    expect(uniformFrame.style.aspectRatio).toBe('')
    unmount()

    render(
      <MemoryRouter>
        <GalleryCard item={item} plain={item.preview_url} annotated={item.annotated_preview_url} to="/gallery/img-1" />
      </MemoryRouter>,
    )
    const imageFrame = screen.getByRole('figure').querySelector('.gallery-frame') as HTMLElement
    expect(imageFrame.style.aspectRatio).toBe('3000 / 2000')
  })

  it('names up to three of its objects as links to their photos, and counts the rest (#535)', () => {
    const entries = ['messier:M 42', 'messier:M 43', 'caldwell:C 33', 'barnard:B 33', 'sharpless:Sh2-279']
    render(
      <MemoryRouter>
        <GalleryCard item={{ ...item, entries }} plain={item.thumb_url} annotated={item.annotated_preview_url} to="/gallery/img-1" />
      </MemoryRouter>,
    )
    const list = screen.getByRole('list', { name: 'Objects in this photo' })
    const chips = [...list.querySelectorAll('a')]
    expect(chips.map((a) => a.textContent)).toEqual(['M 42', 'M 43', 'C 33'])
    expect(chips[0]!.getAttribute('href')).toBe('/gallery?entry=messier%3AM+42')
    const more = list.querySelector('.card-chip-more')!
    expect(more.textContent).toBe('+2 more')
    expect(more.getAttribute('title')).toBe('B 33, Sh2-279')
    // The chips are beside the picture's link, never inside it: a link in a link is not one.
    expect(list.closest('a')).toBeNull()
  })

  it('has no chips without objects and no pencil unless it is given the editor (#535)', () => {
    const { container, unmount } = render(
      <MemoryRouter>
        <GalleryCard item={item} plain={item.thumb_url} annotated={item.annotated_preview_url} to="/gallery/img-1" />
      </MemoryRouter>,
    )
    expect(container.querySelector('.card-chips')).toBeNull()
    expect(screen.getAllByRole('link')).toHaveLength(1)
    unmount()
    render(
      <MemoryRouter>
        <GalleryCard item={item} plain={item.thumb_url} annotated={item.annotated_preview_url} to="/gallery/img-1" edit="/images/img-1" />
      </MemoryRouter>,
    )
    expect(screen.getByRole('link', { name: 'Edit Orion' }).getAttribute('href')).toBe('/images/img-1')
  })
})
