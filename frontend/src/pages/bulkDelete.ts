import type { BulkDeleteOut } from '../api'
import { plural } from './bulkTags'

/** What the confirm says before photos are deleted (#513), from the dry run's numbers:
 *  the question, then how many of them are published, then how many selected photos were
 *  left out because they are not on the page. `can` is false when none of them exists. */
export function deleteQuestion(found: BulkDeleteOut, leftOut: number): { can: boolean; lines: string[] } {
  const { matched, published } = found
  const left =
    leftOut > 0 ? [`${plural(leftOut, 'selected photo is', 'selected photos are')} not shown here and ${leftOut === 1 ? 'is' : 'are'} left alone.`] : []
  if (matched === 0) return { can: false, lines: leftOut > 0 ? ['The photos shown here no longer exist.', ...left] : ['These photos no longer exist.'] }
  const lines = [
    matched === 1
      ? 'Delete 1 photo? Its files, labels and gallery copies go with it. This cannot be undone.'
      : `Delete ${matched} photos? Their files, labels and gallery copies go with them. This cannot be undone.`,
  ]
  if (published > 0) {
    const which =
      matched === 1 ? 'It is' : published === matched ? (matched === 2 ? 'Both are' : `All ${matched} are`) : `${published} of them ${published === 1 ? 'is' : 'are'}`
    lines.push(`${which} published and will leave the gallery.`)
  }
  return { can: true, lines: [...lines, ...left] }
}

/** What the page says once it is done, from the write's own number. */
export function deleteSummary(result: BulkDeleteOut): string {
  return result.matched === 0 ? 'Nothing was deleted.' : `${plural(result.matched, 'photo', 'photos')} deleted.`
}
