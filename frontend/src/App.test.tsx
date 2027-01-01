// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import App from './App'
import { api } from './api'
import { healthFixture } from './pages/healthTestData'

// The header is what is under test: the pages are stand-ins, so none of them reads the API.
vi.mock('./pages/ImagesPage', () => ({ default: () => <p>images page</p> }))
vi.mock('./pages/GalleryPage', () => ({ default: () => <p>gallery page</p> }))
vi.mock('./pages/CataloguesPage', () => ({ default: () => <p>catalogues page</p> }))
vi.mock('./pages/ConfigPage', () => ({ default: () => <p>config page</p> }))
vi.mock('./pages/LoginPage', () => ({ default: () => <p>login page</p> }))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

async function open(path: string, health = healthFixture()) {
  vi.spyOn(api, 'health').mockResolvedValue(health)
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  )
  await screen.findByRole('navigation')
}

// #509: the logo is decoration beside the site's own title, which stays the page's heading.
it('shows the logo beside the title, as decoration', async () => {
  await open('/catalogues', healthFixture({ site_title: 'Sky' }))
  const logo = document.querySelector('header img.logo')
  expect(logo?.getAttribute('src')).toBe('/icon-192.png')
  expect(logo?.getAttribute('alt')).toBe('')
  expect(logo?.nextElementSibling?.tagName).toBe('H1')
  expect(screen.getByRole('heading', { level: 1, name: 'Sky' })).toBeTruthy()
})

it('marks the current section, and only that one, for a screen reader', async () => {
  await open('/catalogues')
  expect(screen.getByRole('link', { name: 'Catalogues' }).getAttribute('aria-current')).toBe('page')
  expect(screen.getByRole('link', { name: 'Gallery' }).getAttribute('aria-current')).toBeNull()
})

it('a visitor with the gallery off has the logo, the title and Log in, and no section', async () => {
  await open('/login', healthFixture({ authenticated: false, public_gallery_enabled: false }))
  expect(document.querySelector('header img.logo')).not.toBeNull()
  expect(screen.getAllByRole('link').map((a) => a.textContent)).toEqual(['Sky', 'v0.5.0', 'Log in'])
})
