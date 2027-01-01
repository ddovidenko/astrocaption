import { useEffect, useId, useRef, useState } from 'react'
import { COUNT_DEBOUNCE_MS, LEAVE, plural } from './bulkTags'
import { useModalKeys } from './modalKeys'
import { api, ApiError, pageError, type BulkTagsChange, type BulkTagsOut, type Equipment, type ImageTags, type ObserverSite, type PageQuery } from '../api'

function countLine(found: BulkTagsOut, trim: boolean): string {
  if (found.changed === 0 && found.trimmed === 0) return 'Nothing would change.'
  const photos =
    found.changed === 0
      ? 'No photo changes telescope or site.'
      : `${found.changed} of ${plural(found.matched, 'photo', 'photos')} ${found.changed === 1 ? 'changes' : 'change'} telescope or site.`
  if (!trim) return photos
  const titles = found.trimmed === 0 ? 'No title is shortened.' : found.trimmed === 1 ? '1 title is shortened.' : `${found.trimmed} titles are shortened.`
  return `${photos} ${titles}`
}

/** The telescope and the site of every photo the Images page's search and filters give, in
 *  one step (#510): not only the cards the page has loaded. Each picker starts on "Leave as
 *  it is"; the tick also takes a hand-typed "(Telescope @ Site)" off the end of the titles
 *  that have exactly it. The server counts first (a dry run after every change), and the
 *  numbers are on the page before the owner can confirm: there is no undo.
 *
 *  A dialog over a dimmed window, as the sky chart is: Cancel has the focus on opening, Tab
 *  stays inside, Escape and a press outside cancel (not while the set is being written), and
 *  on closing the focus goes back to what had it. */
export default function BulkTagsDialog({
  equipment,
  sites,
  defaults,
  page,
  filtered,
  ids,
  onClose,
  onDone,
  onFailed,
  onCounted,
}: {
  equipment: readonly Equipment[]
  sites: readonly ObserverSite[]
  /** Config's default telescope and site: only for the example under the tick. */
  defaults?: ImageTags
  /** The list's search and filters, as the page sends them to the list. */
  page: PageQuery
  /** Whether `page` narrows anything: the dialog says "all" when it does not. */
  filtered: boolean
  /** The photos ticked by hand (#513): with these the dialog is about them, by id, and the
   *  search and filters play no part. */
  ids?: readonly string[]
  onClose: () => void
  onDone: (result: BulkTagsOut) => void
  /** A write was refused or went unanswered: the page re-reads its list, which may have
   *  changed all the same. */
  onFailed?: () => void
  /** A count came back: how many photos it is about, for the page's own wording (#524). */
  onCounted?: (matched: number) => void
}) {
  const headingId = useId()
  const statusId = useId()
  const scopeId = useId()
  const siteId = useId()
  const boxRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const [scopePick, setScope] = useState(LEAVE)
  const [sitePick, setSite] = useState(LEAVE)
  // A choice Config has lost since (the page re-reads it after a refusal) is no choice: the
  // select would show "Leave as it is" while the old id was still being sent.
  const scope = scopePick === LEAVE || scopePick === '' || equipment.some((e) => e.id === scopePick) ? scopePick : LEAVE
  const site = sitePick === LEAVE || sitePick === '' || sites.some((s) => s.id === sitePick) ? sitePick : LEAVE
  const [trim, setTrim] = useState(false)
  const [found, setFound] = useState<BulkTagsOut | null>(null)
  const [matched, setMatched] = useState<number | null>(null)
  // The question the numbers on the page answer; while it is not the current one, they are
  // being counted.
  const [answered, setAnswered] = useState<string | null>(null)
  const [countError, setCountError] = useState<string | null>(null)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Counted again without a change of choice: after a failed count or a failed write.
  const [round, setRound] = useState(0)

  useModalKeys(boxRef, cancelRef, onClose, applying)
  // The latest `onCounted`: the count is not asked again because the page handed over a
  // new function.
  const told = useRef(onCounted)
  useEffect(() => {
    told.current = onCounted
  }, [onCounted])

  const change: Partial<ImageTags> = {}
  if (scope !== LEAVE) change.equipment_id = scope || null
  if (site !== LEAVE) change.site_id = site || null
  const chosen = scope !== LEAVE || site !== LEAVE || trim
  // The question as one string: the effect below asks again only when it differs.
  const asked = JSON.stringify([ids ?? page, change, trim, round])
  // By id for ticked photos, else by what the list's search and filters give.
  const send = (where: readonly string[] | PageQuery, body: BulkTagsChange) =>
    Array.isArray(where) ? api.setTagsFor({ ids: [...where] }, body) : api.setTagsForAll(where as PageQuery, body)

  const seq = useRef(0)
  const first = useRef(true)
  useEffect(() => {
    const mine = ++seq.current
    const [where, what, tick] = JSON.parse(asked) as [string[] | PageQuery, Partial<ImageTags>, boolean, number]
    const ask = () => {
      send(where, { ...what, trim_titles: tick, dry_run: true })
        .then((answer) => {
          if (mine !== seq.current) return
          setFound(answer)
          setMatched(answer.matched)
          setCountError(null)
          setAnswered(asked)
          told.current?.(answer.matched)
        })
        .catch((err: unknown) => {
          if (mine !== seq.current) return
          setFound(null)
          setMatched(null)
          // Null: the session is gone and the shell is on its way to the sign-in page.
          const said = pageError(err)
          setCountError(said === null ? null : `The photos could not be counted. ${said}`)
          setAnswered(asked)
        })
    }
    // At once on opening; after a change, when the hand has settled.
    if (first.current) {
      first.current = false
      ask()
      return
    }
    const timer = window.setTimeout(ask, COUNT_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [asked])

  const counting = answered !== asked
  const ready = chosen && !counting && !applying && found !== null && (found.changed > 0 || found.trimmed > 0)

  const apply = async () => {
    if (!ready || found === null) return
    setApplying(true)
    setError(null)
    const { matched: all, changed, trimmed, seen } = found
    try {
      // Held to the numbers on the page: there is no undo, so nothing else is written.
      onDone(await send(ids ?? page, { ...change, trim_titles: trim, dry_run: false, expect: { matched: all, changed, trimmed, seen } }))
    } catch (err) {
      // Null: the session is gone and the shell is on its way to the sign-in page.
      const said = pageError(err)
      // No answer, or a server error, does not say whether the write went through.
      // (An answer that is not the API's, such as a proxy's page under a 200, is none either.)
      const unknown = !(err instanceof ApiError) || err.status >= 500 || err.status < 400
      setError(said === null ? null : unknown ? `${said} The photos may or may not have been changed; they are being counted again.` : said)
      setApplying(false)
      // Whatever happened, the numbers are no longer to be trusted, nor the page's cards.
      setRound((n) => n + 1)
      onFailed?.()
    }
  }

  // A new choice is a new question: what was said about the last one goes.
  const choose = (set: () => void) => {
    setError(null)
    set()
  }

  const cancel = () => {
    if (!applying) onClose()
  }

  const status = !chosen ? 'Choose a telescope, a site or the tick.' : counting ? 'Counting…' : found ? countLine(found, trim) : ''
  const whom = ids
    ? `For the ${plural(matched ?? ids.length, 'photo', 'photos')} you selected.`
    : matched === null
      ? filtered
        ? 'For the photos that match the search and filters.'
        : 'For all photos.'
      : filtered
        ? matched === 1
          ? 'For the 1 photo that matches the search and filters.'
          : `For the ${matched} photos that match the search and filters.`
        : matched === 1
          ? 'For your 1 photo.'
          : `For all ${matched} photos.`
  const exampleScope = equipment.find((e) => e.id === defaults?.equipment_id)?.name
  const exampleSite = sites.find((s) => s.id === defaults?.site_id)?.name
  const exampleTail = [exampleScope, exampleSite].filter(Boolean).join(' @ ') || 'Seestar S30 @ Cherry Springs Park, PA'

  return (
    <div
      className="leave-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) cancel()
      }}
    >
      <div ref={boxRef} className="panel bulk-tags-dialog" role="dialog" aria-modal="true" aria-labelledby={headingId}>
        <h2 id={headingId}>Set telescope and site</h2>
        <p className="bulk-whom">{whom}</p>
        <div className="bulk-pickers">
          {equipment.length > 0 && (
            <div>
              {/* Beside the select, not around it: a label that wraps one takes the options' text into its name. */}
              <label htmlFor={scopeId}>Telescope</label>
              <select id={scopeId} value={scope} disabled={applying} onChange={(e) => choose(() => setScope(e.target.value))}>
                <option value={LEAVE}>Leave as it is</option>
                <option value="">No telescope</option>
                {equipment.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {sites.length > 0 && (
            <div>
              <label htmlFor={siteId}>Site</label>
              <select id={siteId} value={site} disabled={applying} onChange={(e) => choose(() => setSite(e.target.value))}>
                <option value={LEAVE}>Leave as it is</option>
                <option value="">No site</option>
                {sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        <label className="bulk-trim">
          <input type="checkbox" checked={trim} disabled={applying} onChange={(e) => choose(() => setTrim(e.target.checked))} />
          <span>Remove the telescope and site from the end of titles that already have them</span>
        </label>
        <p className="bulk-example">
          "Gamma Cygni Nebula ({exampleTail})" becomes "Gamma Cygni Nebula". Only a title that ends with exactly its photo's
          telescope and site, as Config spells them, is shortened.
        </p>
        <p id={statusId} className="bulk-count" role="status">
          {status}
        </p>
        {countError && !counting && (
          <p className="error bulk-count-error" role="alert">
            <span>{countError}</span>
            <button type="button" className="secondary" onClick={() => setRound((n) => n + 1)}>
              Count again
            </button>
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          {trim && <span className="bulk-no-undo">This cannot be undone.</span>}
          <button type="button" aria-disabled={!ready} aria-describedby={statusId} onClick={() => void apply()}>
            {applying ? 'Setting…' : matched === null ? 'Set' : `Set for ${plural(matched, 'photo', 'photos')}`}
          </button>
          <button ref={cancelRef} type="button" className="secondary" aria-disabled={applying} onClick={cancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}
