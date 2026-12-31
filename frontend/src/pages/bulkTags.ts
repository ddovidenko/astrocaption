import type { BulkTagsOut } from '../api'

/** How long the dialog waits after a change before it asks for the numbers again. */
export const COUNT_DEBOUNCE_MS = 250

/** A picker's "Leave as it is": no key is sent, and each photo keeps its own. Not an id (ids
 *  are a–z, 0–9 and -), and not the empty string, which is "none". */
export const LEAVE = '*'

export const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`)

/** What the page says once the set is done, from the server's own numbers. */
export function bulkSummary(result: BulkTagsOut): string {
  const parts: string[] = []
  if (result.changed > 0) parts.push(`${plural(result.changed, 'photo', 'photos')} changed telescope or site`)
  if (result.trimmed > 0) parts.push(`${plural(result.trimmed, 'title', 'titles')} shortened`)
  return parts.length ? `${parts.join('; ')}.` : 'Nothing changed.'
}
