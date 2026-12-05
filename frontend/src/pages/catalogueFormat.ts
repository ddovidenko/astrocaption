import type { CatalogueEntry } from '../api'

/** How a catalogue card prints the numbers the API sends (SPEC § 5.6): position, size and
 *  brightness. Pure, so the owner's and the visitor's cards cannot drift apart. */

/** Right ascension in degrees as hours and minutes, "5h 35m". The total is rounded to the
 *  minute first, so 59.6 minutes carries into the hour. */
export function raLabel(deg: number): string {
  const minutes = Math.round((deg / 15) * 60) % (24 * 60)
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}

/** Declination in degrees to the arcminute, "−5° 23′". The sign is taken after rounding, so a
 *  value that rounds to zero is not printed as minus zero. */
export function decLabel(deg: number): string {
  const minutes = Math.round(Math.abs(deg) * 60)
  const sign = deg < 0 && minutes > 0 ? '−' : '+'
  return `${sign}${Math.floor(minutes / 60)}° ${String(minutes % 60).padStart(2, '0')}′`
}

/** An angular size: arcminutes with at most one decimal, degrees from 90′. */
export function sizeLabel(arcmin: number): string {
  return arcmin >= 90 ? `${(arcmin / 60).toFixed(1)}°` : `${Number(arcmin.toFixed(1))}′`
}

/** Completion as a whole percentage, rounded down: 100 is shown only for a complete catalogue. */
export function percent(photographed: number, total: number): number {
  return total > 0 ? Math.floor((photographed / total) * 100) : 0
}

/** "41 of 110", or "41 photographed" while a visitor's total is hidden. */
export function countLabel(photographed: number, total: number | null): string {
  return total === null ? `${photographed} photographed` : `${photographed} of ${total}`
}

const join = (parts: (string | null)[]) => parts.filter(Boolean).join(' · ')

/** A card's second and third lines: what and where, then position, size and brightness. A part
 *  the entry lacks is left out, and so is a line with nothing in it. A blue magnitude, shown
 *  where the catalogue data has no visual one, is marked "(B)" (#311),
 *  and the whole magnitude is held together by no-break spaces, so it wraps as one piece. */
export function detailLines(entry: CatalogueEntry): string[] {
  return [
    join([entry.type, entry.constellation]),
    join([
      `${raLabel(entry.ra)} ${decLabel(entry.dec)}`,
      entry.size_arcmin === null ? null : sizeLabel(entry.size_arcmin),
      entry.magnitude === null ? null : `mag\u00a0${entry.magnitude.toFixed(1)}${entry.magnitude_band === 'B' ? '\u00a0(B)' : ''}`,
    ]),
  ].filter(Boolean)
}
