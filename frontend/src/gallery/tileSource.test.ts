import { describe, expect, it } from 'vitest'
import type { TileSet } from '../api'
import { layers, pyramidSource, zoomLabel } from './tileSource'

const set: TileSet = { width: 3000, height: 2250, tile_size: 512, levels: 4, url: '/t/{level}/{col}_{row}?v=1' }
const plain = { preview: '/p', tiles: null }
const annotated = { preview: '/a', tiles: null }

describe('pyramidSource', () => {
  it("turns the levels round: OpenSeadragon's deepest level is our level 0", () => {
    const source = pyramidSource(set)
    expect(source).toMatchObject({ width: 3000, height: 2250, tileSize: 512, minLevel: 0, maxLevel: 3 })
    expect(source.getTileUrl(3, 5, 4)).toBe('/t/0/5_4?v=1')
    expect(source.getTileUrl(0, 0, 0)).toBe('/t/3/0_0?v=1')
  })
})

describe('layers', () => {
  it('stacks the two previews when nothing is tiled yet', () => {
    const got = layers(plain, annotated)
    expect(got.map((l) => l.annotated)).toEqual([false, true])
    expect(got.map((l) => l.source)).toEqual([
      { type: 'image', url: '/p' },
      { type: 'image', url: '/a' },
    ])
  })

  it('puts the annotated tiles over the annotated preview', () => {
    const got = layers(plain, { ...annotated, tiles: set })
    expect(got.map((l) => l.annotated)).toEqual([false, true, true])
    expect(got[2]?.source).toMatchObject({ maxLevel: 3 })
  })

  it('keeps every unlabelled layer under every annotated one', () => {
    const got = layers({ ...plain, tiles: set }, { ...annotated, tiles: set })
    expect(got.map((l) => l.annotated)).toEqual([false, false, true, true])
    expect(got[1]?.source).toMatchObject({ maxLevel: 3 })
  })
})

describe('layers without the unlabelled picture (#342)', () => {
  it('are the annotated layers alone', () => {
    const got = layers(null, { ...annotated, tiles: set })
    expect(got.map((l) => l.annotated)).toEqual([true, true])
    expect(got[0]?.source).toEqual({ type: 'image', url: '/a' })
  })
})

describe('zoomLabel', () => {
  it('gives one decimal below 10 % and whole numbers from there', () => {
    expect(zoomLabel(0.0704)).toBe('7.0%')
    expect(zoomLabel(0.125)).toBe('13%')
    expect(zoomLabel(1)).toBe('100%')
    expect(zoomLabel(0.9996)).toBe('100%')
  })
})
