// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, type GalleryItem } from '../api'
import { forget, remember, takePrimed } from '../gallery/addresses'
import GalleryImageRoute from './GalleryImageRoute'
import { galleryItem } from './galleryTestItem'

vi.mock('../api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api')>()
  return { ...real, api: { ...real.api, galleryImage: vi.fn() } }
})

/** The viewer has its own tests; here it only says which image it was given. */
vi.mock('./GalleryImagePage', () => ({
  default: (props: { id: string; owner?: boolean }) => (
    <p data-testid="viewer" data-owner={String(props.owner ?? false)}>
      {props.id}
    </p>
  ),
}))

afterEach(() => {
  cleanup()
  forget()
  vi.mocked(api.galleryImage).mockReset()
})

const ID = '0f502194-3d47-49b9-ac16-7f92712b7a93'
const PATH = '/gallery/orion-field-0f502194'
const orion: GalleryItem = { ...galleryItem, id: ID, path: PATH, title: 'Orion Field' }

function Where() {
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  return (
    <>
      <span data-testid="where">{pathname + search}</span>
      <button onClick={() => void navigate(-1)}>Back</button>
    </>
  )
}
const where = () => screen.getByTestId('where').textContent
const viewer = () => screen.queryByTestId('viewer')

function openAt(...entries: string[]) {
  return render(
    <MemoryRouter initialEntries={entries}>
      <Where />
      <Routes>
        <Route path="/gallery" element={<p>The list</p>} />
        <Route path="/gallery/:ref" element={<GalleryImageRoute siteTitle="Sky" owner />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('GalleryImageRoute (#449)', () => {
  it('asks whose an unknown address is, then opens the viewer on that image with the item it read', async () => {
    vi.mocked(api.galleryImage).mockResolvedValue(orion)
    openAt('/gallery/orion-field-0f502194?q=orion')
    expect(viewer()).toBeNull() // nothing is guessed meanwhile
    await waitFor(() => expect(viewer()?.textContent).toBe(ID))
    expect(api.galleryImage).toHaveBeenCalledTimes(1)
    expect(api.galleryImage).toHaveBeenCalledWith('orion-field-0f502194')
    expect(takePrimed(ID)).toEqual(orion) // kept for the viewer, which then does not read it again
    expect(where()).toBe('/gallery/orion-field-0f502194?q=orion')
    expect(viewer()!.dataset.owner).toBe('true')
  })

  it('opens an address the app was told (a gallery card) without asking', () => {
    remember(ID, PATH)
    openAt(PATH)
    expect(viewer()?.textContent).toBe(ID)
    expect(api.galleryImage).not.toHaveBeenCalled()
  })

  it('opens an id at once and, once the address is known, replaces the id with it, filter kept', async () => {
    openAt('/gallery?q=orion', `/gallery/${ID}?q=orion`)
    expect(viewer()?.textContent).toBe(ID)
    expect(api.galleryImage).not.toHaveBeenCalled()
    act(() => remember(ID, PATH)) // as the viewer does when the item lands
    await waitFor(() => expect(where()).toBe(`${PATH}?q=orion`))
    expect(viewer()?.textContent).toBe(ID)
    // Replaced, not added: Back is the list the visitor came from.
    act(() => screen.getByRole('button', { name: 'Back' }).click())
    await waitFor(() => expect(where()).toBe('/gallery?q=orion'))
  })

  it('moves an address from before a rename to the one the photo has now', async () => {
    vi.mocked(api.galleryImage).mockResolvedValue({ ...orion, path: '/gallery/orion-nebula-0f502194' })
    openAt('/gallery/orion-field-0f502194')
    await waitFor(() => expect(where()).toBe('/gallery/orion-nebula-0f502194'))
    expect(viewer()?.textContent).toBe(ID)
    expect(api.galleryImage).toHaveBeenCalledTimes(1) // the new address is not asked about again
  })

  it('follows a rename while the photo is open', async () => {
    remember(ID, PATH)
    openAt(PATH)
    act(() => remember(ID, '/gallery/orion-nebula-0f502194'))
    await waitFor(() => expect(where()).toBe('/gallery/orion-nebula-0f502194'))
    expect(viewer()?.textContent).toBe(ID)
  })

  it('hands an address nobody has to the viewer as it is, which says so in its own words', async () => {
    vi.mocked(api.galleryImage).mockRejectedValue(new ApiError(404, 'Not found'))
    openAt('/gallery/no-such-photo-00000000')
    await waitFor(() => expect(viewer()?.textContent).toBe('no-such-photo-00000000'))
    expect(where()).toBe('/gallery/no-such-photo-00000000')
  })
})
