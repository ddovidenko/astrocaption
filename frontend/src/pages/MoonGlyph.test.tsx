// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import MoonGlyph from './MoonGlyph'

afterEach(cleanup)

const draw = (lit: number, waxing: boolean, south = false) => {
  const svg = render(<MoonGlyph lit={lit} waxing={waxing} south={south} />).container.querySelector('svg')!
  const shape = svg.querySelector('.moon-glyph-lit')
  return { svg, d: shape?.getAttribute('d') ?? null, mirrored: shape?.getAttribute('transform') ?? null }
}

describe('MoonGlyph (#458)', () => {
  it('is a picture for the eye only: the words beside it say the same', () => {
    const { svg } = draw(0.78, false)
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    expect(svg.getAttribute('viewBox')).toBe('0 0 20 20')
  })

  it('a waxing Moon is lit on the right from the north, a waning one on the left', () => {
    expect(draw(0.3, true).mirrored).toBeNull()
    expect(draw(0.3, false).mirrored).toBe('translate(20 0) scale(-1 1)')
  })

  it('from the south it is the other way round', () => {
    expect(draw(0.3, true, true).mirrored).toBe('translate(20 0) scale(-1 1)')
    expect(draw(0.3, false, true).mirrored).toBeNull()
  })

  it('half lit is half the disc: the terminator is a straight line', () => {
    expect(draw(0.5, true).d).toBe('M10 1 A9 9 0 0 1 10 19 A0 9 0 0 1 10 1 Z')
  })

  it('a crescent curves back on its own side, a gibbous Moon bulges past the middle', () => {
    // 20 % lit: the terminator is 0.6 of the radius out, on the lit side.
    expect(draw(0.2, true).d).toBe('M10 1 A9 9 0 0 1 10 19 A5.4 9 0 0 0 10 1 Z')
    // 80 % lit: as far out on the other.
    expect(draw(0.8, true).d).toBe('M10 1 A9 9 0 0 1 10 19 A5.4 9 0 0 1 10 1 Z')
  })

  it('new has no lit part, full is the whole disc, and a fraction that is not a number draws the dark disc alone', () => {
    expect(draw(0, true).d).toBeNull()
    expect(draw(Number.NaN, true).d).toBeNull()
    expect(draw(1, false).d).toBe('M10 1 A9 9 0 0 1 10 19 A9 9 0 0 1 10 1 Z')
    expect(draw(0, true).svg.querySelector('.moon-glyph-disc')).toBeTruthy()
  })
})
