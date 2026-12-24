import { ApiError, describeError, isSessionLossError, type ImageOverview } from '../api'
import { usd } from '../pages/aiOverviewFormat'

/** What the owner is told about a photo's AI overview (#385), on the Images page's card and in
 *  the viewer's panel. The failure and waiting sentences are the server's own. */

type Maybe = ImageOverview | null | undefined

/** Being written, or queued with nothing holding it: worth asking again soon. A photo that
 *  waits on a reason (next month's budget, the gallery being off) can sit for weeks. */
export function moving(o: Maybe): boolean {
  if (!o) return false
  return o.state === 'writing' || (o.state === 'queued' && o.waiting === null)
}

function because(start: string, reason: string | null): string {
  return reason === null ? `${start}.` : `${start}: ${reason}`
}

/** The Images card's line, or null when there is nothing to say (none, ready, absent). */
export function overviewLine(o: Maybe): { text: string; failed: boolean } | null {
  if (!o) return null
  switch (o.state) {
    case 'writing':
      return { text: 'AI overview: being written…', failed: false }
    case 'queued':
      return {
        text: o.waiting === null ? 'AI overview: waiting to be written.' : `AI overview queued. ${o.waiting}`,
        failed: false,
      }
    case 'failed':
      return { text: because('AI overview could not be written', o.failure), failed: true }
    default:
      return null
  }
}

export type OwnerAction = 'Write the overview' | 'Retry' | 'Regenerate'

/** The viewer strip's sentence and the one action it offers. `hasText` says whether a text is
 *  shown above the strip, so the sentence is about "a new overview" and not "the overview". */
export function ownerNote(
  o: ImageOverview,
  hasText: boolean,
): { text: string; failed: boolean; action: OwnerAction | null } {
  switch (o.state) {
    case 'queued':
      if (o.waiting === null) {
        return {
          text: hasText ? 'A new overview is waiting to be written.' : 'Waiting to be written.',
          failed: false,
          action: null,
        }
      }
      return { text: hasText ? `A new overview is queued. ${o.waiting}` : o.waiting, failed: false, action: null }
    case 'writing':
      // Without a text the panel's own "being written" line already says it.
      return { text: hasText ? 'A new overview is being written.' : '', failed: false, action: null }
    case 'failed':
      return {
        text: because(hasText ? 'A new overview could not be written' : 'The overview could not be written', o.failure),
        failed: true,
        action: 'Retry',
      }
    case 'ready':
      return { text: '', failed: false, action: 'Regenerate' }
    case 'none':
      return hasText
        ? { text: '', failed: false, action: 'Regenerate' }
        : { text: 'This photo has no AI overview yet.', failed: false, action: 'Write the overview' }
  }
}

/** What to say of a request that failed: a refusal (409) is the server's own sentence (the
 *  budget is spent, export it again). Null for a session that ended, which the page answers
 *  by going to the login. */
export function askProblem(err: unknown): string | null {
  if (isSessionLossError(err)) return null
  if (err instanceof ApiError && err.status === 409) return err.message
  return `Could not ask for the overview: ${describeError(err)}`
}

export function regenerateQuestion(averageUsd: number | null): string {
  if (averageUsd === null) {
    return "Write this overview again? It replaces this text and counts towards this month's budget."
  }
  return `Write this overview again? It costs about ${usd(averageUsd)} and replaces this text.`
}
