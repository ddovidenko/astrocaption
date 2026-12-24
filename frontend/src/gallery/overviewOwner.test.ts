import { describe, expect, it } from 'vitest'
import { ApiError, type ImageOverview } from '../api'
import { askProblem, moving, overviewLine, ownerNote, regenerateQuestion } from './overviewOwner'

function ov(state: ImageOverview['state'], extra: Partial<ImageOverview> = {}): ImageOverview {
  return { state, failure: null, waiting: null, ...extra }
}

const BUDGET = "Waiting for next month's budget."
const NO_TEXT = 'Claude returned no text.'

describe('the Images card line (#385)', () => {
  it('says nothing when there is nothing to say', () => {
    expect(overviewLine(null)).toBeNull()
    expect(overviewLine(undefined)).toBeNull()
    expect(overviewLine(ov('none'))).toBeNull()
    expect(overviewLine(ov('ready'))).toBeNull()
  })

  it('says an overview is being written', () => {
    expect(overviewLine(ov('writing'))).toEqual({ text: 'AI overview: being written…', failed: false })
  })

  it('says one waits its turn', () => {
    expect(overviewLine(ov('queued'))).toEqual({ text: 'AI overview: waiting to be written.', failed: false })
  })

  it('says what a queued one waits on', () => {
    expect(overviewLine(ov('queued', { waiting: BUDGET }))).toEqual({
      text: "AI overview queued. Waiting for next month's budget.",
      failed: false,
    })
  })

  it('says why one could not be written', () => {
    expect(overviewLine(ov('failed', { failure: NO_TEXT }))).toEqual({
      text: 'AI overview could not be written: Claude returned no text.',
      failed: true,
    })
    expect(overviewLine(ov('failed'))).toEqual({ text: 'AI overview could not be written.', failed: true })
  })
})

describe("the viewer strip's sentence and action (#385)", () => {
  it('offers to write one for a photo without a text', () => {
    expect(ownerNote(ov('none'), false)).toEqual({
      text: 'This photo has no AI overview yet.',
      failed: false,
      action: 'Write the overview',
    })
  })

  it('offers Regenerate under a text, with nothing to add', () => {
    const quiet = { text: '', failed: false, action: 'Regenerate' }
    expect(ownerNote(ov('none'), true)).toEqual(quiet)
    expect(ownerNote(ov('ready'), true)).toEqual(quiet)
    expect(ownerNote(ov('ready'), false)).toEqual(quiet)
  })

  it('says a queued one waits, with no action', () => {
    expect(ownerNote(ov('queued'), false)).toEqual({ text: 'Waiting to be written.', failed: false, action: null })
    expect(ownerNote(ov('queued'), true)).toEqual({
      text: 'A new overview is waiting to be written.',
      failed: false,
      action: null,
    })
  })

  it('says what a queued one waits on', () => {
    expect(ownerNote(ov('queued', { waiting: BUDGET }), false)).toEqual({ text: BUDGET, failed: false, action: null })
    expect(ownerNote(ov('queued', { waiting: BUDGET }), true)).toEqual({
      text: `A new overview is queued. ${BUDGET}`,
      failed: false,
      action: null,
    })
  })

  it("leaves a first overview's writing to the panel, and names a new one", () => {
    expect(ownerNote(ov('writing'), false)).toEqual({ text: '', failed: false, action: null })
    expect(ownerNote(ov('writing'), true)).toEqual({
      text: 'A new overview is being written.',
      failed: false,
      action: null,
    })
  })

  it('says why one failed and offers Retry', () => {
    expect(ownerNote(ov('failed', { failure: NO_TEXT }), false)).toEqual({
      text: `The overview could not be written: ${NO_TEXT}`,
      failed: true,
      action: 'Retry',
    })
    expect(ownerNote(ov('failed', { failure: NO_TEXT }), true)).toEqual({
      text: `A new overview could not be written: ${NO_TEXT}`,
      failed: true,
      action: 'Retry',
    })
    expect(ownerNote(ov('failed'), false).text).toBe('The overview could not be written.')
    expect(ownerNote(ov('failed'), true).text).toBe('A new overview could not be written.')
  })
})

describe('which states are worth asking about again soon (#385)', () => {
  it('is true while writing or queued with nothing holding it', () => {
    expect(moving(ov('writing'))).toBe(true)
    expect(moving(ov('queued'))).toBe(true)
  })

  it('is false otherwise', () => {
    expect(moving(ov('queued', { waiting: BUDGET }))).toBe(false)
    expect(moving(ov('none'))).toBe(false)
    expect(moving(ov('ready'))).toBe(false)
    expect(moving(ov('failed'))).toBe(false)
    expect(moving(null)).toBe(false)
    expect(moving(undefined)).toBe(false)
  })
})

describe('the question before regenerating (#385)', () => {
  it("names the month's average cost when there is one", () => {
    expect(regenerateQuestion(0.24)).toBe('Write this overview again? It costs about $0.24 and replaces this text.')
  })

  it('says it counts towards the budget when there is none', () => {
    expect(regenerateQuestion(null)).toBe(
      "Write this overview again? It replaces this text and counts towards this month's budget.",
    )
  })
})

describe('what a request that failed says (#385)', () => {
  it("is the server's sentence for a refusal", () => {
    expect(askProblem(new ApiError(409, "This month's AI overview budget is spent."))).toBe("This month's AI overview budget is spent.")
  })

  it('is plain words for anything else', () => {
    expect(askProblem(new ApiError(500, 'The server could not do that.'))).toBe('Could not ask for the overview: The server could not do that.')
  })

  it('is nothing for a session that ended: the page is on its way to the login', () => {
    expect(askProblem(new ApiError(401, 'Not signed in.', true))).toBeNull()
  })
})
