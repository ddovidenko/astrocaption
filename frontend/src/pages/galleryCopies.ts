import type { GalleryCopies, GalleryEffect } from '../api'

/** What the owner is told when a published image's gallery copies could not be made (#333,
 *  SPEC § 5.5): what visitors lack, then which copies. Never why: that is the server log's. */
const FAILED: Record<GalleryEffect, string> = {
  hidden: 'Not in the gallery: its watermarked copies could not be made.',
  outdated: 'Visitors still see the previous version: its watermarked copies could not be re-made.',
  no_zoom: 'No zoom for visitors: its zoom tiles could not be made.',
  no_download: 'No download for visitors: its watermarked download could not be made.',
  no_plain_zoom: 'No zoom or download without labels for visitors: its tiles could not be made.',
}

/** The failed line's tooltip. */
export const SERVER_LOG_HINT = 'The server log has the details.'

/** The card's line for an image's gallery copies, or null when there is nothing to say: all
 *  is made, nothing of the image is public, or the answer is one this build does not know
 *  (a server older or newer than the page). While they are being made only "not in the
 *  gallery at all" is worth its own sentence; the rest is a moment without zoom. */
export function galleryLine(copies: GalleryCopies | null | undefined): { text: string; failed: boolean } | null {
  if (!copies || copies.effect === null || !(copies.effect in FAILED)) return null
  if (copies.state === 'failed') return { text: FAILED[copies.effect], failed: true }
  if (copies.state !== 'preparing') return null
  return {
    text: copies.effect === 'hidden' ? 'Not in the gallery yet: its watermarked copies are being made.' : 'Preparing the gallery copies…',
    failed: false,
  }
}
