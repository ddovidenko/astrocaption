import { describe, expect, it } from 'vitest'
import type { GalleryCopies } from '../api'
import { galleryLine } from './galleryCopies'

describe('galleryLine (#333)', () => {
  it('words every state the owner is told about', () => {
    const cases: [GalleryCopies, string, boolean][] = [
      [{ state: 'preparing', effect: 'hidden' }, 'Not in the gallery yet: its watermarked copies are being made.', false],
      [{ state: 'preparing', effect: 'outdated' }, 'Preparing the gallery copies…', false],
      [{ state: 'preparing', effect: 'no_zoom' }, 'Preparing the gallery copies…', false],
      [{ state: 'preparing', effect: 'no_download' }, 'Preparing the gallery copies…', false],
      [{ state: 'preparing', effect: 'no_plain_zoom' }, 'Preparing the gallery copies…', false],
      [{ state: 'failed', effect: 'hidden' }, 'Not in the gallery: its watermarked copies could not be made.', true],
      [{ state: 'failed', effect: 'outdated' }, 'Visitors still see the previous version: its watermarked copies could not be re-made.', true],
      [{ state: 'failed', effect: 'no_zoom' }, 'No zoom for visitors: its zoom tiles could not be made.', true],
      [{ state: 'failed', effect: 'no_download' }, 'No download for visitors: its watermarked download could not be made.', true],
      [{ state: 'failed', effect: 'no_plain_zoom' }, 'No zoom or download without labels for visitors: its tiles could not be made.', true],
    ]
    for (const [copies, text, failed] of cases) expect(galleryLine(copies)).toEqual({ text, failed })
  })

  it('says nothing when all is well, when nothing is public, or when the answer is not one it knows', () => {
    expect(galleryLine({ state: 'ok', effect: null })).toBeNull()
    expect(galleryLine(null)).toBeNull()
    expect(galleryLine(undefined)).toBeNull()
    expect(galleryLine({ state: 'failed', effect: null })).toBeNull()
    expect(galleryLine({ state: 'failed', effect: 'something_new' } as unknown as GalleryCopies)).toBeNull()
  })
})
