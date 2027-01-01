// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import collections from '../../../backend/app/catalog/collections.json'
import { chartKind } from './chartKind'
import ObjectChart from './ObjectChart'

afterEach(cleanup)

// #509: a card with no photo draws its object's kind. Every type the catalogues hold has a drawing.
it.each([
  ['Globular cluster', 'globular'],
  ['Open cluster', 'open'],
  ['Star cloud', 'open'],
  ['Asterism', 'open'],
  ['Double star', 'double'],
  ['Galaxy', 'galaxy'],
  ['Emission nebula', 'nebula'],
  ['Reflection nebula', 'nebula'],
  ['Nebula', 'nebula'],
  ['Cluster with nebula', 'nebula'],
  ['Planetary nebula', 'nebula'],
  ['Supernova remnant', 'nebula'],
  ['Dark nebula', 'dark'],
])('%s is drawn as %s', (type, kind) => {
  expect(chartKind(type)).toBe(kind)
})

it('has a drawing for every type in the shipped catalogues', () => {
  const types = new Set(collections.collections.flatMap((c) => c.entries.map((e) => e.type)))
  expect(types.size).toBeGreaterThan(5)
  expect([...types].filter((type) => chartKind(type) === null)).toEqual([])
})

it('a type it does not know gets the chart alone', () => {
  expect(chartKind('Quasar')).toBeNull()
  const { container } = render(<ObjectChart type="Quasar" />)
  expect(container.querySelector('svg.object-chart')).not.toBeNull()
  expect(container.querySelector('[data-kind]')).toBeNull()
})

it('is decoration: hidden from a screen reader, and says which drawing it is', () => {
  const { container } = render(<ObjectChart type="Dark nebula" />)
  const svg = container.querySelector('svg.object-chart')!
  expect(svg.getAttribute('aria-hidden')).toBe('true')
  expect(svg.querySelector('[data-kind]')!.getAttribute('data-kind')).toBe('dark')
})
