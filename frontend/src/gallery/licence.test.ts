import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

// BSD-3-Clause asks that the notice travel with the built app: public/ is copied into the
// bundle as it stands, so this file is what a self-hoster's site serves at /licenses/.
it("ships OpenSeadragon's licence text unchanged", () => {
  const shipped = read('../../public/licenses/openseadragon.txt')
  expect(shipped.length).toBeGreaterThan(0)
  expect(shipped).toBe(read('../../node_modules/openseadragon/LICENSE.txt'))
})
