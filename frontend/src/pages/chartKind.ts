/** Which drawing a card with no photo gets for its entry's type (#509): six drawings cover the
 *  thirteen types the catalogues hold. */

export type ChartKind = 'globular' | 'open' | 'double' | 'galaxy' | 'nebula' | 'dark'

const KINDS: Record<string, ChartKind> = {
  'Globular cluster': 'globular',
  'Open cluster': 'open',
  'Star cloud': 'open',
  Asterism: 'open',
  'Double star': 'double',
  Galaxy: 'galaxy',
  'Emission nebula': 'nebula',
  'Reflection nebula': 'nebula',
  Nebula: 'nebula',
  'Cluster with nebula': 'nebula',
  'Planetary nebula': 'nebula',
  'Supernova remnant': 'nebula',
  'Dark nebula': 'dark',
}

/** The drawing for a catalogue entry's type, or null for one the catalogues do not hold. */
export function chartKind(type: string): ChartKind | null {
  return KINDS[type] ?? null
}
