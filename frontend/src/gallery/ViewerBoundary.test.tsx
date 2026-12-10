// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ViewerBoundary } from './ViewerBoundary'

afterEach(cleanup)

function Broken(): never {
  throw new Error('Failed to fetch dynamically imported module: https://example.test/assets/ZoomViewer-abc.js')
}

it('says in plain words that the viewer did not load, and keeps the address out of the page', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  render(
    <ViewerBoundary onFail={() => {}}>
      <Broken />
    </ViewerBoundary>,
  )
  expect(screen.getByText('The zoom viewer could not be loaded.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy()
  expect(document.body.textContent).not.toContain('example.test')
  expect(log).toHaveBeenCalled()
  log.mockRestore()
})

it('tells the page, which puts the zoom controls away', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const onFail = vi.fn()
  render(
    <ViewerBoundary onFail={onFail}>
      <Broken />
    </ViewerBoundary>,
  )
  expect(onFail).toHaveBeenCalledTimes(1)
  log.mockRestore()
})
