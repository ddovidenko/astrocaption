import { describe, expect, it } from 'vitest'
import type { BulkPublishOut } from '../api'
import { publishQuestion, publishSummary } from './bulkPublish'

const found = (matched: number, changed: number, unsolved = 0, unexported = 0, already = 0): BulkPublishOut => ({
  matched,
  changed,
  skipped: { unsolved, unexported, already },
  applied: false,
  seen: 'mark',
})

describe('publishQuestion', () => {
  it('asks, and says what will be skipped and why', () => {
    expect(publishQuestion(found(6, 4, 1, 1), true)).toEqual({
      can: true,
      text: 'Publish 4 photos? 2 will be skipped: 1 is not solved, 1 has no export yet.',
    })
    expect(publishQuestion(found(3, 1, 2, 0), true).text).toBe('Publish 1 photo? 2 will be skipped: 2 are not solved.')
    expect(publishQuestion(found(3, 3), true).text).toBe('Publish 3 photos?')
  })
  it('mentions the ones already published only when there is nothing else to say', () => {
    expect(publishQuestion(found(5, 3, 0, 0, 2), true).text).toBe('Publish 3 photos? 2 are already published.')
    expect(publishQuestion(found(5, 2, 1, 0, 2), true).text).toBe('Publish 2 photos? 1 will be skipped: 1 is not solved.')
  })
  it('says so when nothing can be published', () => {
    expect(publishQuestion(found(2, 0, 1, 1), true)).toEqual({
      can: false,
      text: 'None of these photos can be published: 1 is not solved, 1 has no export yet.',
    })
    expect(publishQuestion(found(2, 0, 0, 0, 2), true).text).toBe('These photos are already published.')
    expect(publishQuestion(found(1, 0, 0, 0, 1), true).text).toBe('This photo is already published.')
    expect(publishQuestion(found(0, 0), true)).toEqual({ can: false, text: 'There are no photos to publish.' })
  })
  it('asks about unpublishing', () => {
    expect(publishQuestion(found(7, 5, 0, 0, 2), false)).toEqual({ can: true, text: 'Unpublish 5 photos? Visitors will no longer see them.' })
    expect(publishQuestion(found(1, 1), false).text).toBe('Unpublish 1 photo? Visitors will no longer see it.')
    expect(publishQuestion(found(2, 0, 0, 0, 2), false)).toEqual({ can: false, text: 'None of these photos is published.' })
    expect(publishQuestion(found(0, 0), false).text).toBe('There are no photos to unpublish.')
  })
})

describe('publishSummary', () => {
  it('says what was done from the write’s own numbers', () => {
    expect(publishSummary(found(6, 4, 1, 1), true)).toBe('4 photos published. 2 were skipped: 1 is not solved, 1 has no export yet.')
    expect(publishSummary(found(1, 1), true)).toBe('1 photo published.')
    expect(publishSummary(found(5, 5), false)).toBe('5 photos unpublished.')
    expect(publishSummary(found(2, 0, 0, 0, 2), false)).toBe('Nothing changed.')
  })
})
