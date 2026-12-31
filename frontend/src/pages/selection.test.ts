import { describe, expect, it } from 'vitest'
import { count, isSelected, NONE, pruned, selectAll, target, toggle } from './selection'

const ticked = (...ids: string[]) => ids.reduce(toggle, NONE)

describe('selection', () => {
  it('starts empty, and a tick adds a photo and a second takes it away', () => {
    expect(count(NONE, 55)).toBe(0)
    const one = toggle(NONE, 'a')
    expect(isSelected(one, 'a')).toBe(true)
    expect(isSelected(one, 'b')).toBe(false)
    expect(count(one, 55)).toBe(1)
    expect(count(toggle(one, 'a'), 55)).toBe(0)
  })

  it('all that match holds every photo, loaded or not, and counts what matches', () => {
    const all = selectAll(ticked('a'))
    expect(all.all).toBe(true)
    expect(isSelected(all, 'never-ticked')).toBe(true)
    expect(count(all, 55)).toBe(55)
    expect(count(all, null)).toBeNull() // not counted yet
  })

  it('unticking a card while all are selected goes back to the hand-ticked ones without it', () => {
    const back = toggle(selectAll(ticked('a', 'b')), 'b')
    expect(back.all).toBe(false)
    expect([...back.ticked]).toEqual(['a'])
    // One that was never ticked by hand: the hand-ticked set is as it was.
    const other = toggle(selectAll(ticked('a', 'b')), 'z')
    expect([...other.ticked].sort()).toEqual(['a', 'b'])
    expect(other.all).toBe(false)
  })

  it('drops ticked photos the list no longer holds, and keeps all-that-match as it is', () => {
    expect([...pruned(ticked('a', 'b', 'c'), ['a', 'c', 'd']).ticked].sort()).toEqual(['a', 'c'])
    const same = ticked('a')
    expect(pruned(same, ['a', 'b'])).toBe(same) // nothing dropped: the same object, no re-render
    expect(pruned(selectAll(ticked('a')), []).all).toBe(true)
  })

  it('names its photos by id, or by the list’s filters when all match', () => {
    expect(target(ticked('b', 'a'), { q: 'veil' })).toEqual({ ids: ['b', 'a'] })
    expect(target(selectAll(ticked('a')), { q: 'veil', limit: 24, before: 'x' })).toEqual({ page: { q: 'veil' } })
  })
})
