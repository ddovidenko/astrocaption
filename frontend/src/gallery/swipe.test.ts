import { describe, expect, it } from 'vitest'
import { FLICK, FLICK_MIN, gestureFor, lands } from './swipe'

describe('gestureFor', () => {
  it('sideways on the photo is a step, whatever the layout', () => {
    expect(gestureFor('stage', -30, 5, false, false)).toBe('step')
    expect(gestureFor('stage', 30, -20, true, true)).toBe('step')
  })

  it('up on the photo opens the overview only where it is a sheet and there is one to open', () => {
    expect(gestureFor('stage', 3, -30, true, true)).toBe('open')
    expect(gestureFor('stage', 3, -30, false, true)).toBeNull()
    expect(gestureFor('stage', 3, -30, true, false)).toBeNull()
    expect(gestureFor('stage', 3, 30, true, true)).toBeNull() // down on the photo is nothing
  })

  it('down on the sheet closes it; anything else there is the text scrolling or a wobble', () => {
    expect(gestureFor('grip', 2, 12, true, false)).toBe('close')
    expect(gestureFor('text', 0, 1, true, false)).toBe('close')
    expect(gestureFor('text', 0, -12, true, false)).toBeNull()
    expect(gestureFor('grip', 20, 5, true, false)).toBeNull()
    expect(gestureFor('grip', 2, 12, false, false)).toBeNull() // at the side it is no sheet
  })
})

describe('lands', () => {
  it('past a quarter of the way, however slowly', () => {
    expect(lands(101, 400, 0)).toBe(true)
    expect(lands(99, 400, 0)).toBe(false)
  })

  it('or on a flick that has gone somewhere', () => {
    expect(lands(FLICK_MIN, 400, FLICK + 0.1)).toBe(true)
    expect(lands(FLICK_MIN - 1, 400, FLICK + 0.1)).toBe(false)
    expect(lands(FLICK_MIN, 400, FLICK - 0.1)).toBe(false)
  })

  it('never the other way', () => {
    expect(lands(-200, 400, 2)).toBe(false)
  })
})
