import { describe, expect, it } from 'vitest'
import type { CatalogueEntry } from '../api'
import { countLabel, decLabel, detailLines, percent, raLabel, sizeLabel } from './catalogueFormat'

const crab: CatalogueEntry = {
  designation: 'M 1',
  name: 'Crab Nebula',
  type: 'Supernova remnant',
  constellation: 'Tau',
  ra: 83.63,
  dec: 22.01,
  size_arcmin: 8,
  magnitude: 8.4,
  magnitude_band: null,
  photos: 0,
  image: null,
  unlabelled: null,
}

describe('catalogue card formatting', () => {
  it('prints right ascension to the minute, carrying a rounded-up minute', () => {
    expect(raLabel(83.82)).toBe('5h 35m')
    expect(raLabel(0)).toBe('0h 00m')
    expect(raLabel(14.99)).toBe('1h 00m')
    expect(raLabel(359.99)).toBe('0h 00m')
  })

  it('prints declination to the arcminute with a real minus and a prime', () => {
    expect(decLabel(22.0)).toBe('+22° 00′')
    expect(decLabel(-5.39)).toBe('−5° 23′')
    expect(decLabel(-0.2)).toBe('−0° 12′')
    expect(decLabel(40.999)).toBe('+41° 00′')
    expect(decLabel(-0.001)).toBe('+0° 00′')
  })

  it('prints sizes in arcminutes, and in degrees from 90′', () => {
    expect(sizeLabel(8)).toBe('8′')
    expect(sizeLabel(7.5)).toBe('7.5′')
    expect(sizeLabel(7.04)).toBe('7′')
    expect(sizeLabel(89.9)).toBe('89.9′')
    expect(sizeLabel(90)).toBe('1.5°')
    expect(sizeLabel(190)).toBe('3.2°')
  })

  it('rounds the percentage down, so 100 means complete', () => {
    expect(percent(41, 110)).toBe(37)
    expect(percent(109, 110)).toBe(99)
    expect(percent(110, 110)).toBe(100)
    expect(percent(1, 349)).toBe(0)
    expect(percent(0, 0)).toBe(0)
  })

  it('counts against the total, or alone while the total is hidden', () => {
    expect(countLabel(41, 110)).toBe('41 of 110')
    expect(countLabel(41, null)).toBe('41 photographed')
  })

  it('builds the two detail lines and leaves out what an entry lacks', () => {
    expect(detailLines(crab)).toEqual(['Supernova remnant · Tau', '5h 35m +22° 01′ · 8′ · mag\u00a08.4'])
    expect(detailLines({ ...crab, constellation: null })).toEqual(['Supernova remnant', '5h 35m +22° 01′ · 8′ · mag\u00a08.4'])
    expect(detailLines({ ...crab, type: '', constellation: null, size_arcmin: null, magnitude: null })).toEqual(['5h 35m +22° 01′'])
    expect(detailLines({ ...crab, size_arcmin: null, magnitude: 6 })[1]).toBe('5h 35m +22° 01′ · mag\u00a06.0')
    expect(detailLines({ ...crab, magnitude: 7, magnitude_band: 'B' })[1]).toBe('5h 35m +22° 01′ · 8′ · mag\u00a07.0\u00a0(B)')
  })
})
