import type { BulkTargetArg, PageQuery } from '../api'

/** The photos the owner has picked on the Images page (#513). Either the cards ticked by
 *  hand, or, with `all`, every photo the list's search and filters give, loaded or not.
 *
 *  `ticked` only ever holds ids ticked one by one: it is kept while `all` is on and is what
 *  the selection goes back to when a card is unticked from "all", so an action that may only
 *  touch hand-ticked photos (Delete) can trust it. */
export interface Selection {
  readonly ticked: ReadonlySet<string>
  readonly all: boolean
}

export const NONE: Selection = { ticked: new Set(), all: false }

export function isSelected(s: Selection, id: string): boolean {
  return s.all || s.ticked.has(id)
}

/** A click on a card. From "all that match" it leaves that state: what remains is what was
 *  ticked by hand before, without this card. */
export function toggle(s: Selection, id: string): Selection {
  const ticked = new Set(s.ticked)
  if (s.all || ticked.has(id)) ticked.delete(id)
  else ticked.add(id)
  return { ticked, all: false }
}

export function selectAll(s: Selection): Selection {
  return { ticked: s.ticked, all: true }
}

/** Without the ticked photos the list no longer holds (deleted, or gone from it); the same
 *  object when there is none to drop. */
export function pruned(s: Selection, present: Iterable<string>): Selection {
  const here = new Set(present)
  const kept = [...s.ticked].filter((id) => here.has(id))
  return kept.length === s.ticked.size ? s : { ticked: new Set(kept), all: s.all }
}

/** How many photos are selected; `matching` is how many the list's filters give, null while
 *  that is not known. */
export function count(s: Selection, matching: number | null): number | null {
  return s.all ? matching : s.ticked.size
}

/** The selection as a bulk request names it: the ids, in the order they were ticked, or the
 *  list's filters (never its cursor or page size). */
export function target(s: Selection, page: PageQuery): BulkTargetArg {
  if (!s.all) return { ids: [...s.ticked] }
  const filters = { ...page }
  delete filters.limit
  delete filters.before
  return { page: filters }
}
