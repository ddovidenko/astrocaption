// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { RouterProvider, createMemoryRouter, type RouteObject } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { ErrorBoundary } from './ErrorBoundary'
import { appRoutes } from './router'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

// The data router (#348) catches a route's render error itself and would show its own
// "Unexpected Application Error!" screen with the error's text. The app's boundary must still
// be the one that answers, in its own plain words.
it('a render error under the data router reaches the app ErrorBoundary', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const Boom = () => {
    throw new Error('secret internals')
  }
  // The app's own route table with the page swapped for one that throws, so the test fails if
  // the table loses its ErrorBoundary (#351).
  const router = createMemoryRouter(appRoutes.map((route) => ({ ...route, element: <Boom /> }) as RouteObject))
  render(
    <ErrorBoundary>
      <RouterProvider router={router} />
    </ErrorBoundary>,
  )
  expect(screen.getByText(/Something went wrong in the page/)).toBeTruthy()
  expect(screen.queryByText(/secret internals/)).toBeNull()
  expect(screen.queryByText(/Unexpected Application Error/)).toBeNull()
})
