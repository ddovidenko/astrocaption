import type { BulkPublishOut } from '../api'
import { plural } from './bulkTags'

/** Why photos were left as they are, as a list: "1 is not solved, 2 have no export yet". */
function reasons({ unsolved, unexported }: BulkPublishOut['skipped']): string {
  const parts: string[] = []
  if (unsolved > 0) parts.push(`${unsolved} ${unsolved === 1 ? 'is' : 'are'} not solved`)
  if (unexported > 0) parts.push(`${unexported} ${unexported === 1 ? 'has' : 'have'} no export yet`)
  return parts.join(', ')
}

/** What the confirm asks before photos are published or unpublished (#513), from the dry
 *  run's numbers; `can` is false when nothing would change, and the text then says why. */
export function publishQuestion(found: BulkPublishOut, publish: boolean): { can: boolean; text: string } {
  const { matched, changed, skipped } = found
  if (matched === 0) return { can: false, text: `There are no photos to ${publish ? 'publish' : 'unpublish'}.` }
  if (!publish) {
    if (changed === 0) return { can: false, text: 'None of these photos is published.' }
    return { can: true, text: `Unpublish ${plural(changed, 'photo', 'photos')}? Visitors will no longer see ${changed === 1 ? 'it' : 'them'}.` }
  }
  const cannot = skipped.unsolved + skipped.unexported
  if (changed === 0) {
    if (cannot === 0) return { can: false, text: matched === 1 ? 'This photo is already published.' : 'These photos are already published.' }
    return { can: false, text: `None of these photos can be published: ${reasons(skipped)}.` }
  }
  const ask = `Publish ${plural(changed, 'photo', 'photos')}?`
  if (cannot > 0) return { can: true, text: `${ask} ${cannot} will be skipped: ${reasons(skipped)}.` }
  // Already published ones are worth a word only when it explains the smaller number.
  if (skipped.already > 0) return { can: true, text: `${ask} ${skipped.already} ${skipped.already === 1 ? 'is' : 'are'} already published.` }
  return { can: true, text: ask }
}

/** What the page says once it is done, from the write's own numbers. */
export function publishSummary(result: BulkPublishOut, publish: boolean): string {
  if (result.changed === 0) return 'Nothing changed.'
  const done = `${plural(result.changed, 'photo', 'photos')} ${publish ? 'published' : 'unpublished'}.`
  const cannot = result.skipped.unsolved + result.skipped.unexported
  return publish && cannot > 0 ? `${done} ${cannot} ${cannot === 1 ? 'was' : 'were'} skipped: ${reasons(result.skipped)}.` : done
}
