import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CATALOGUE_KEYS } from './api'

describe('CATALOGUE_KEYS', () => {
  // The page redirects a key it does not know and the list filter ignores it, so a catalogue
  // added to the bundled data without this list would vanish quietly (#302).
  it('names the bundled collections, in their order', () => {
    const file = new URL('../../backend/app/catalog/collections.json', import.meta.url)
    const data = JSON.parse(readFileSync(file, 'utf8')) as { collections: { key: string }[] }
    expect(data.collections.map((c) => c.key)).toEqual([...CATALOGUE_KEYS])
  })
})
