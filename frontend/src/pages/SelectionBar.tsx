import { useId } from 'react'
import { MAX_BULK_IDS } from '../api'
import { count, type Selection } from './selection'

/** The bar at the foot of the Images page while photos are selected (#513): how many, the
 *  way to all that match and back to none, and what can be done with them. Fixed to the
 *  window like Config's unsaved-changes bar, so it is in reach wherever the list is scrolled.
 *
 *  `matching` is how many photos the list's search and filters give, null until counted. */
export default function SelectionBar({
  selection,
  matching,
  tagsOffered,
  countFailed = false,
  notShown = 0,
  onRecount,
  onSelectAll,
  onClear,
  onTags,
  onPublish,
  onUnpublish,
  onDelete,
}: {
  selection: Selection
  matching: number | null
  /** Config has a telescope or a site to set. */
  tagsOffered: boolean
  /** The count of what matches could not be read: the bar offers to count again, since
   *  without the number there is no "Select all". */
  countFailed?: boolean
  /** How many of the ticked photos are not among the cards on the page (pushed off the
   *  loaded part of the list, or gone from the search): said, so that an action never
   *  reaches a photo the owner has no sign of. */
  notShown?: number
  onRecount?: () => void
  onSelectAll: () => void
  onClear: () => void
  onTags: () => void
  onPublish: () => void
  onUnpublish: () => void
  onDelete: () => void
}) {
  const whyId = useId()
  const whyNotDeleteId = useId()
  const tooManyToDeleteId = useId()
  const ticked = selection.ticked.size
  if (!selection.all && ticked === 0) return null
  const n = count(selection, matching)
  const said = selection.all
    ? n === null
      ? 'All that match are selected'
      : `All ${n} that match are selected`
    : notShown > 0
      ? `${ticked} selected, ${notShown} not shown`
      : `${ticked} selected`
  // One request names at most this many photos; past it, "all that match" is the tool.
  const tooMany = !selection.all && ticked > MAX_BULK_IDS
  const act = (run: () => void) => () => {
    if (!tooMany) run()
  }
  const action = { type: 'button' as const, className: 'secondary', 'aria-disabled': tooMany, 'aria-describedby': tooMany ? whyId : undefined }
  return (
    <div className="selection-bar" role="region" aria-label="Selected photos">
      <span className="selection-count" role="status">
        {said}
      </span>
      {!selection.all && matching !== null && matching > ticked && (
        <button type="button" className="link" onClick={onSelectAll}>
          Select all {matching} that match
        </button>
      )}
      {matching === null && countFailed && onRecount && (
        <button type="button" className="link" onClick={onRecount}>
          Count all that match
        </button>
      )}
      <button type="button" className="link" onClick={onClear}>
        Clear
      </button>
      <span className="selection-actions">
        {tagsOffered && (
          <button {...action} onClick={act(onTags)}>
            Set telescope and site…
          </button>
        )}
        <button {...action} onClick={act(onPublish)}>
          Publish
        </button>
        <button {...action} onClick={act(onUnpublish)}>
          Unpublish
        </button>
        {/* Only ever the photos ticked by hand: one confirmation must not be able to delete
            everything a search gives. */}
        <button
          type="button"
          className="danger"
          aria-disabled={tooMany || selection.all}
          aria-describedby={selection.all ? whyNotDeleteId : tooMany ? tooManyToDeleteId : undefined}
          onClick={() => {
            if (!tooMany && !selection.all) onDelete()
          }}
        >
          Delete…
        </button>
      </span>
      {tooMany && (
        // The advice above ("Select all that match") is no way to a delete.
        <span className="selection-why" id={tooManyToDeleteId}>
          To delete, tick {MAX_BULK_IDS} photos or fewer.
        </span>
      )}
      {selection.all && (
        <span className="selection-why" id={whyNotDeleteId}>
          Delete works on photos you ticked yourself, not on “all that match”. Clear, then tick the ones to delete.
        </span>
      )}
      {tooMany && (
        <span className="selection-why" id={whyId}>
          That is more than {MAX_BULK_IDS} photos. Use “Select all that match” or tick fewer.
        </span>
      )}
    </div>
  )
}
