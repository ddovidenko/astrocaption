// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImageOverview } from '../api'
import OverviewOwner from './OverviewOwner'

afterEach(cleanup)

const ov = (state: ImageOverview['state'], extra: Partial<ImageOverview> = {}): ImageOverview => ({
  state,
  failure: null,
  waiting: null,
  ...extra,
})

type Extra = { pending?: boolean; problem?: string | null; averageUsd?: number | null; onAsk?: () => void }

function el(state: ImageOverview, hasText: boolean, extra: Extra = {}) {
  return (
    <OverviewOwner
      state={state}
      hasText={hasText}
      averageUsd={extra.averageUsd === undefined ? 0.24 : extra.averageUsd}
      pending={extra.pending ?? false}
      problem={extra.problem ?? null}
      onAsk={extra.onAsk ?? vi.fn()}
    />
  )
}
const strip = (state: ImageOverview, hasText: boolean, extra: Extra = {}) => render(el(state, hasText, extra))
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const BUDGET_SPENT = "This month's AI overview budget is spent."

describe('OverviewOwner (#385)', () => {
  it('offers to write a first overview, at one press', () => {
    const onAsk = vi.fn()
    strip(ov('none'), false, { onAsk })
    expect(screen.getByText('This photo has no AI overview yet.')).toBeTruthy()
    fireEvent.click(button('Write the overview'))
    expect(onAsk).toHaveBeenCalledTimes(1)
  })

  it('while a request is on its way the button is disabled and a press does nothing', () => {
    const onAsk = vi.fn()
    strip(ov('none'), false, { onAsk, pending: true })
    expect(button('Write the overview').disabled).toBe(true)
    fireEvent.click(button('Write the overview'))
    expect(onAsk).not.toHaveBeenCalled()
  })

  it('says why one failed, as an error, and offers Retry', () => {
    const onAsk = vi.fn()
    strip(ov('failed', { failure: 'Claude returned no text.' }), false, { onAsk })
    expect(screen.getByText('The overview could not be written: Claude returned no text.').className).toBe('error')
    fireEvent.click(button('Retry'))
    expect(onAsk).toHaveBeenCalledTimes(1)
  })

  it('Regenerate asks first, naming the cost; Cancel puts the button back with nothing sent', () => {
    const onAsk = vi.fn()
    strip(ov('ready'), true, { onAsk })
    fireEvent.click(button('Regenerate'))
    expect(onAsk).not.toHaveBeenCalled()
    expect(screen.getByText('Write this overview again? It costs about $0.24 and replaces this text.')).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Regenerate' })).toBeTruthy()
    fireEvent.click(button('Cancel'))
    expect(screen.queryByRole('group', { name: 'Regenerate' })).toBeNull()
    expect(button('Regenerate')).toBeTruthy()
    expect(onAsk).not.toHaveBeenCalled()
  })

  it('confirming Regenerate asks once and the question goes', () => {
    const onAsk = vi.fn()
    strip(ov('ready'), true, { onAsk })
    fireEvent.click(button('Regenerate'))
    fireEvent.click(button('Regenerate')) // the question's own answer
    expect(onAsk).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('group', { name: 'Regenerate' })).toBeNull()
  })

  it('without an average the question says it counts towards the budget', () => {
    strip(ov('ready'), true, { averageUsd: null })
    fireEvent.click(button('Regenerate'))
    expect(screen.getByText("Write this overview again? It replaces this text and counts towards this month's budget.")).toBeTruthy()
  })

  it('Escape answers the question alone: it cancels and goes no further', () => {
    const beyond = vi.fn()
    document.addEventListener('keydown', beyond)
    strip(ov('ready'), true)
    fireEvent.click(button('Regenerate'))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'Regenerate' })).toBeNull()
    expect(beyond).not.toHaveBeenCalled()
    // With no question open the key is the page's again.
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(beyond).toHaveBeenCalledTimes(1)
    document.removeEventListener('keydown', beyond)
  })

  it('shows what the page says went wrong, as an alert, and not beside an open question', () => {
    strip(ov('ready'), true, { problem: BUDGET_SPENT })
    expect(screen.getByRole('alert').textContent).toBe(BUDGET_SPENT)
    fireEvent.click(button('Regenerate'))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says a queued or running one stands, with nothing to press', () => {
    const { rerender } = strip(ov('queued'), false)
    expect(screen.getByText('Waiting to be written.')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    rerender(el(ov('writing'), true))
    expect(screen.getByText('A new overview is being written.')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('after Cancel or Escape the focus is back on the button that asked', () => {
    strip(ov('ready'), true)
    fireEvent.click(button('Regenerate'))
    fireEvent.click(button('Cancel'))
    expect(document.activeElement).toBe(button('Regenerate'))
    fireEvent.click(button('Regenerate'))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(document.activeElement).toBe(button('Regenerate'))
  })

  it('after a press the focus rests on the strip, not on a button that goes or is disabled', () => {
    const { container, rerender } = strip(ov('none'), false)
    button('Write the overview').focus()
    fireEvent.click(button('Write the overview'))
    const footer = container.querySelector('footer')!
    expect(document.activeElement).toBe(footer)
    rerender(el(ov('queued'), false))
    expect(document.activeElement).toBe(container.querySelector('footer'))
    cleanup()

    const again = strip(ov('ready'), true)
    fireEvent.click(button('Regenerate'))
    fireEvent.click(button('Regenerate'))
    expect(document.activeElement).toBe(again.container.querySelector('footer'))
  })

  it('the sentence is a status, so a change of it is announced', () => {
    strip(ov('queued'), true)
    expect(screen.getByRole('status').textContent).toBe('A new overview is waiting to be written.')
  })

  it('draws nothing when there is nothing to say or do', () => {
    const { container } = strip(ov('writing'), false)
    expect(container.innerHTML).toBe('')
  })

  it("forgets an open question when the photo's state moves on", () => {
    const { rerender } = strip(ov('ready'), true)
    fireEvent.click(button('Regenerate'))
    expect(screen.getByRole('group', { name: 'Regenerate' })).toBeTruthy()
    rerender(el(ov('failed', { failure: 'Claude returned no text.' }), true))
    expect(screen.queryByRole('group', { name: 'Regenerate' })).toBeNull()
    expect(button('Retry')).toBeTruthy()
  })
})
