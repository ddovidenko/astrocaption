import { describe, expect, it } from 'vitest'
import { coordinatesText } from './coordinates'

describe('coordinatesText', () => {
  it('names the hemispheres and drops the sign', () => {
    expect(coordinatesText(41.6628, -77.8236)).toBe('41.6628° N, 77.8236° W')
    expect(coordinatesText(-33.9, 151.2)).toBe('33.9° S, 151.2° E')
  })
  it('keeps at most five decimals and no trailing zeros', () => {
    expect(coordinatesText(41.662849, -77.5)).toBe('41.66285° N, 77.5° W')
    expect(coordinatesText(10, 20)).toBe('10° N, 20° E')
  })
  it('puts zero north and east', () => {
    expect(coordinatesText(0, 0)).toBe('0° N, 0° E')
    expect(coordinatesText(-0.000001, -0.000001)).toBe('0° N, 0° E')
  })
})
