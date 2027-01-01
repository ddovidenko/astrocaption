import { describe, expect, it } from 'vitest'
import { deleteQuestion, deleteSummary } from './bulkDelete'

const found = (matched: number, published = 0, applied = false) => ({ matched, published, applied, seen: 'mark' })

describe('deleteQuestion', () => {
  it('asks, and says there is no undo', () => {
    expect(deleteQuestion(found(3), 0)).toEqual({
      can: true,
      lines: ['Delete 3 photos? Their files, labels and gallery copies go with them. This cannot be undone.'],
    })
    expect(deleteQuestion(found(1), 0).lines[0]).toBe('Delete 1 photo? Its files, labels and gallery copies go with it. This cannot be undone.')
  })
  it('says how many are published', () => {
    expect(deleteQuestion(found(3, 2), 0).lines[1]).toBe('2 of them are published and will leave the gallery.')
    expect(deleteQuestion(found(3, 1), 0).lines[1]).toBe('1 of them is published and will leave the gallery.')
    expect(deleteQuestion(found(1, 1), 0).lines[1]).toBe('It is published and will leave the gallery.')
    expect(deleteQuestion(found(2, 2), 0).lines[1]).toBe('Both are published and will leave the gallery.')
    expect(deleteQuestion(found(3, 3), 0).lines[1]).toBe('All 3 are published and will leave the gallery.')
  })
  it('says what was left out because it is not on the page', () => {
    expect(deleteQuestion(found(2), 1).lines.at(-1)).toBe('1 selected photo is not shown here and is left alone.')
    expect(deleteQuestion(found(2), 3).lines.at(-1)).toBe('3 selected photos are not shown here and are left alone.')
  })
  it('says so when none of them is there any more', () => {
    expect(deleteQuestion(found(0), 0)).toEqual({ can: false, lines: ['These photos no longer exist.'] })
    // Not the whole selection, when some of it was left out for not being on the page.
    expect(deleteQuestion(found(0), 2).lines).toEqual(['The photos shown here no longer exist.', '2 selected photos are not shown here and are left alone.'])
  })
})

describe('deleteSummary', () => {
  it('says how many went', () => {
    expect(deleteSummary(found(3, 1, true))).toBe('3 photos deleted.')
    expect(deleteSummary(found(1, 0, true))).toBe('1 photo deleted.')
    expect(deleteSummary(found(0, 0, true))).toBe('Nothing was deleted.')
  })
})
