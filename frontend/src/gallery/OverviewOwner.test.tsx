// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, type ImageOverview } from '../api'
import OverviewOwner from './OverviewOwner'

afterEach(cleanup)

const ov = (state: ImageOverview['state'], extra: Partial<ImageOverview> = {}): ImageOverview => ({
  state,
  failure: null,
  waiting: null,
  ...extra,
})

/** An `onAsk` the test settles by hand. */
function held() {
  let resolve: () => void = () => {}
  let reject: (e: unknown) => void = () => {}
  const onAsk = vi.fn(
    () =>
      new Promise<void>((res, rej) => {
        resolve = res
        reject = rej
      }),
  )
  return { onAsk, resolve: () => act(async () => resolve()), reject: (e: unknown) => act(async () => reject(e)) }
}

function strip(state: ImageOverview, hasText: boolean, onAsk: () => Promise<void> = vi.fn(async () => {}), averageUsd: number | null = 0.24) {
  return render(<OverviewOwner state={state} hasText={hasText} averageUsd={averageUsd} onAsk={onAsk} />)
}

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement

describe('OverviewOwner (#385)', () => {
  it('offers to write a first overview, once, and waits for the answer', async () => {
    const ask = held()
    strip(ov('none'), false, ask.onAsk)
    expect(screen.getByText('This photo has no AI overview yet.')).toBeTruthy()
    fireEvent.click(button('Write the overview'))
    expect(ask.onAsk).toHaveBeenCalledTimes(1)
    expect(button('Write the overview').disabled).toBe(true)
    fireEvent.click(button('Write the overview'))
    expect(ask.onAsk).toHaveBeenCalledTimes(1)
    await ask.resolve()
    expect(button('Write the overview').disabled).toBe(false)
  })

  it('says why one failed, as an error, and Retry asks once', async () => {
    const ask = held()
    strip(ov('failed', { failure: 'Claude returned no text.' }), false, ask.onAsk)
    expect(screen.getByText('The overview could not be written: Claude returned no text.').className).toBe('error')
    fireEvent.click(button('Retry'))
    fireEvent.click(button('Retry'))
    expect(ask.onAsk).toHaveBeenCalledTimes(1)
    expect(button('Retry').disabled).toBe(true)
    await ask.resolve()
  })

  it('Regenerate asks first, naming the cost; Cancel puts the button back with nothing sent', () => {
    const onAsk = vi.fn(async () => {})
    strip(ov('ready'), true, onAsk)
    fireEvent.click(button('Regenerate'))
    expect(onAsk).not.toHaveBeenCalled()
    expect(screen.getByText('Write this overview again? It costs about $0.24 and replaces this text.')).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Regenerate' })).toBeTruthy()
    fireEvent.click(button('Cancel'))
    expect(screen.queryByRole('group', { name: 'Regenerate' })).toBeNull()
    expect(button('Regenerate')).toBeTruthy()
    expect(onAsk).not.toHaveBeenCalled()
  })

  it('confirming Regenerate asks once', async () => {
    const ask = held()
    strip(ov('ready'), true, ask.onAsk)
    fireEvent.click(button('Regenerate'))
    fireEvent.click(button('Regenerate'))
    expect(ask.onAsk).toHaveBeenCalledTimes(1)
    await ask.resolve()
  })

  it('without an average the question says it counts towards the budget', () => {
    strip(ov('ready'), true, vi.fn(async () => {}), null)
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

  it("shows a refusal as the server's sentence, until the next press", async () => {
    const ask = held()
    strip(ov('none'), false, ask.onAsk)
    fireEvent.click(button('Write the overview'))
    await ask.reject(new ApiError(409, "This month's AI overview budget is spent."))
    expect(screen.getByRole('alert').textContent).toBe("This month's AI overview budget is spent.")
    expect(button('Write the overview').disabled).toBe(false)
    fireEvent.click(button('Write the overview'))
    expect(screen.queryByRole('alert')).toBeNull()
    await ask.resolve()
  })

  it('says any other failure in plain words', async () => {
    const ask = held()
    strip(ov('none'), false, ask.onAsk)
    fireEvent.click(button('Write the overview'))
    await ask.reject(new ApiError(500, 'The server could not do that.'))
    expect(screen.getByRole('alert').textContent).toBe('Could not ask for the overview: The server could not do that.')
  })

  it('says a queued or running one stands, with nothing to press', () => {
    const { rerender } = strip(ov('queued'), false)
    expect(screen.getByText('Waiting to be written.')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    rerender(<OverviewOwner state={ov('writing')} hasText averageUsd={null} onAsk={vi.fn(async () => {})} />)
    expect(screen.getByText('A new overview is being written.')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('draws nothing when there is nothing to say or do', () => {
    const { container } = strip(ov('writing'), false)
    expect(container.innerHTML).toBe('')
  })

  it("forgets an open question and a refusal when the photo's state moves on", async () => {
    const ask = held()
    const { rerender } = strip(ov('ready'), true, ask.onAsk)
    fireEvent.click(button('Regenerate'))
    fireEvent.click(button('Regenerate'))
    await ask.reject(new ApiError(409, "This month's AI overview budget is spent."))
    expect(screen.getByRole('alert')).toBeTruthy()
    fireEvent.click(button('Regenerate'))
    expect(screen.getByRole('group', { name: 'Regenerate' })).toBeTruthy()
    rerender(<OverviewOwner state={ov('failed', { failure: 'Claude returned no text.' })} hasText averageUsd={0.24} onAsk={ask.onAsk} />)
    expect(screen.queryByRole('group', { name: 'Regenerate' })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(button('Retry')).toBeTruthy()
  })
})
