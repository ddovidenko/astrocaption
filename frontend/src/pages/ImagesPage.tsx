import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import {
  ApiError,
  PAGE_LIMIT,
  api,
  formatBytes,
  hasLayout,
  isBusy,
  isPageGone,
  pageError,
  statusLabel,
  type ConfigOut,
  type ExportOut,
  type GalleryProblems,
  type HealthOut,
  type Equipment,
  type ImageOut,
  type ImageTags,
  type ObserverSite,
  type Page,
  type SolveHints,
  type BulkTargetArg,
  type PageQuery,
} from '../api'
import { dayLabel } from '../day'
import { elapsed, exportOf, exportState, relativeTime } from '../exportStatus'
import ConfirmInline from '../ConfirmInline'
import BulkTagsDialog from './BulkTagsDialog'
import BulkDeleteDialog from './BulkDeleteDialog'
import BulkPublishDialog from './BulkPublishDialog'
import { deleteSummary } from './bulkDelete'
import { publishSummary } from './bulkPublish'
import { bulkSummary } from './bulkTags'
import { isSelected, NONE, pruned, selectAll, target, toggle, type Selection } from './selection'
import SelectionBar from './SelectionBar'
import { galleryLine, SERVER_LOG_HINT } from './galleryCopies'
import { moving, overviewLine } from '../gallery/overviewOwner'
import ListFilters from './ListFilters'
import { EMPTY_QUERY, isFiltered, toPageQuery } from './listQuery'
import ShowMore from './ShowMore'
import { knownTags, TagPickers } from './TagPickers'
import { useListQuery, type ListLocation } from './useListQuery'

const POLL_MS = 3000

/** The gallery count behind the notice, or null from a server that has no such route (one
 *  older than #352, after a downgrade): the page then shows no notice, and still lists. */
async function countProblems(): Promise<GalleryProblems | null> {
  try {
    return await api.galleryProblems()
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null
    throw err
  }
}

export default function ImagesPage({
  health,
  refreshHealth,
}: {
  health: HealthOut
  refreshHealth: () => Promise<HealthOut | null>
}) {
  // The search and chips live in the URL (SPEC § 5.5): linkable, and a reload keeps them.
  const { query, start, change: changeQuery, current, dropStart } = useListQuery()
  const [images, setImages] = useState<ImageOut[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [config, setConfig] = useState<ConfigOut | null>(null)
  const [error, setError] = useState<string | null>(null)
  // How many published images' gallery copies are given up on (the notice) and being made
  // (the poll's cue), wherever in the list they are (#333).
  const [problems, setProblems] = useState<GalleryProblems | null>(null)
  const [retrying, setRetrying] = useState(false)
  // The photos picked for an action (#513), with the search they were picked under: under
  // another one the selection is none. Then the action's dialog, and afterwards what it did.
  const [picked, setPicked] = useState<{ about: string; selection: Selection }>({ about: '', selection: NONE })
  const [matching, setMatching] = useState<{ about: string; n: number | null } | null>(null)
  const [recount, setRecount] = useState(0)
  // The dialog keeps the photos it was opened for: a re-read of the list that lets go of a
  // ticked one must not change what numbers already on the page are about.
  const [bulkOpen, setBulkOpen] = useState<
    | { kind: 'tags' | 'publish' | 'unpublish'; target: BulkTargetArg }
    | { kind: 'delete'; ids: string[]; leftOut: number }
    | null
  >(null)
  // With the search it was about: beside another one it would read as being about that.
  const [bulkDone, setBulkDone] = useState<{ text: string; about: string } | null>(null)
  const bulkDoneRef = useRef<HTMLSpanElement>(null)
  const listRef = useRef<HTMLElement>(null)
  // Why the AI overview queue stands still for every photo (no credits, a refused key), in
  // the server's words; null when it does not (#385).
  const [aiNotice, setAiNotice] = useState<string | null>(null)
  const noticeSeq = useRef(0)
  const [more, setMore] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null })
  // When the list was last fetched: the clock the cards read the age of a solving row from
  // (#80), moved on by every refresh (every 3 s while a solve runs), never during a render.
  const [now, setNow] = useState(0)
  // Refreshes overlap: an action's own refresh, a card's finally block and the 3-second poll
  // all fetch, and a slow answer arriving after a fast one would put the old list back (a
  // deleted card reappearing, a solved row going back to Solving…). Only the newest applies.
  // Show more takes a number too, so it and a refresh in flight cannot both apply.
  const seq = useRef(0)
  // How many cards are on screen, for a refresh to fetch the same number again rather than
  // fold the list back to the first page; and which of them the poll follows: a solve is
  // running on it, or its gallery copies are being made. `held` is the count as last read,
  // for the poll to tell whether to read it again and whether it moved.
  const shown = useRef(0)
  const busyIds = useRef<string[]>([])
  const held = useRef<GalleryProblems | null>(null)
  const preparingShown = useRef(false)
  useEffect(() => {
    shown.current = images.length
    busyIds.current = images.filter(followed).map((img) => img.id)
    preparingShown.current = images.some((img) => img.gallery?.state === 'preparing')
  }, [images])
  useEffect(() => {
    held.current = problems
  }, [problems])

  const applyPage = useCallback((page: Page<ImageOut>) => {
    setImages(page.items)
    setNext(page.next)
  }, [])

  // The queue's notice rides along with every config reading, on its own: the list never
  // waits on it, and a read that fails leaves the last one standing (the list and the cards
  // are still right without it). Only the newest reading is applied.
  const readAiNotice = useCallback((cfg: ConfigOut) => {
    const mine = ++noticeSeq.current
    if (!cfg.ai_overview_enabled) {
      setAiNotice(null)
      return
    }
    api.aiStatus().then(
      (status) => {
        if (mine === noticeSeq.current) setAiNotice(status.notice)
      },
      () => undefined,
    )
  }, [])

  // One refresh covers all three: a nova key added in config.json, or a config.json that
  // just broke, must reach the banners as promptly as the image rows do. It lists the query
  // the URL names now, not the one of the render that handed it out: a card action or an
  // upload can finish long after the owner typed a new search.
  const refresh = useCallback(async () => {
    const mine = ++seq.current
    const where = current()
    try {
      const [page, cfg, count] = await Promise.all([
        listFirst(Math.max(PAGE_LIMIT, shown.current), where),
        api.config(),
        countProblems(),
        refreshHealth(),
      ])
      if (mine !== seq.current) return
      applyPage(page)
      setConfig(cfg)
      readAiNotice(cfg)
      setProblems(count)
      setNow(Date.now())
      setError(null)
    } catch (err) {
      if (mine !== seq.current) return
      // The followed page the list starts from is gone (deleted in another tab): the cursor
      // leaves the URL, and the load effect lists from the top (#227).
      if (isPageGone(err) && where.start) {
        dropStart()
        return
      }
      setError(pageError(err))
    }
  }, [applyPage, refreshHealth, current, dropStart, readAiNotice])

  // The config and the gallery count are fetched once; `refresh` and the poll keep them fresh
  // after that. A search changes neither, so the list below does not wait on them.
  useEffect(() => {
    let cancelled = false
    Promise.all([api.config(), countProblems()])
      .then(([cfg, count]) => {
        if (cancelled) return
        // Only where nothing is held yet: a refresh or a tick that began after this and
        // answered first has the newer reading, and this slow one must not put its own back.
        setConfig((held) => held ?? cfg)
        // The same for the AI notice: only if no newer config reading asked for it already.
        if (noticeSeq.current === 0) readAiNotice(cfg)
        setProblems((held) => held ?? count)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(pageError(err))
      })
    return () => {
      cancelled = true
    }
  }, [readAiNotice])

  // The list the URL names, from the page a followed Show more link names (#227): the first
  // load, and every search or chip change after it (the query is in the URL, so a change
  // re-runs this), under the same "newest answer wins" rule as `refresh`. Not `void refresh()`:
  // react-hooks/set-state-in-effect forbids a setState-wrapping call in an effect body.
  useEffect(() => {
    const mine = ++seq.current
    api
      .listImages(start ? { ...toPageQuery(query), before: start } : toPageQuery(query))
      .then((page) => {
        if (mine !== seq.current) return
        applyPage(page)
        setNow(Date.now())
        setError(null)
      })
      .catch((err: unknown) => {
        if (mine !== seq.current) return
        // The followed page is gone: the cursor leaves the URL, and this effect lists from
        // the top.
        if (isPageGone(err) && start) {
          dropStart()
          return
        }
        // The cards on screen belong to the previous query; leaving them under the error
        // would let Show more append this query's rows to them.
        applyPage({ items: [], next: null })
        setError(pageError(err))
      })
  }, [applyPage, query, start, dropStart])

  // A fresh upload is pending and unpublished, so under a chip or a search it would be out
  // of sight (or the page would say "No images match." right after it landed), and on a
  // followed page it is above the cursor: the filters and the cursor go, and the URL change
  // fetches the whole list; health comes along as a refresh would.
  const uploaded = useCallback(async () => {
    const where = current()
    if (!isFiltered(where.query) && !where.start) {
      await refresh()
      return
    }
    changeQuery(EMPTY_QUERY)
    await refreshHealth()
  }, [current, refresh, changeQuery, refreshHealth])

  const showMore = useCallback(async () => {
    if (next === null) return
    setMore({ busy: true, error: null })
    const mine = ++seq.current
    try {
      const page = await api.listImages({ ...toPageQuery(query), before: next })
      // A refresh that applied meanwhile rebuilt the list from the top; appending to it could
      // skip or repeat a card, so this page is dropped and the link stays for another tap.
      if (mine !== seq.current) {
        setMore({ busy: false, error: null })
        return
      }
      setImages((current) => [...current, ...page.items])
      setNext(page.next)
      setMore({ busy: false, error: null })
    } catch (err) {
      // The cursor image was deleted meanwhile (another tab): the list is stale, start it over
      // from the page the URL names. Any other failure is shown as it is (#227).
      if (isPageGone(err)) {
        // The link stays busy meanwhile: a second tap would send the same gone cursor again.
        await refresh()
        setMore({ busy: false, error: null })
        return
      }
      setMore({ busy: false, error: pageError(err) })
    }
  }, [next, refresh, query])

  // The poll re-fetches only the rows it follows (a solve running, gallery copies being made)
  // and merges each answer in place by id, so a long library (many Show more taps) costs one
  // small request per such row every 3 seconds, not the whole list again (#188). Health and
  // config come along as before. A followed row that is gone (deleted in another tab) answers
  // 404: the list changed under us, so the tick falls back to one full refresh.
  //
  // While any copies are being made, on screen (whatever the count held says: they may have
  // been queued since it was read) or beyond Show more, the tick reads the gallery count too
  // (#333). A changed number of failures means some card's line is out of date, and which one
  // is not ours to guess (it may not be on screen): one full refresh. Under the "not ready"
  // filter the last copies being made is one too: the cards on screen have left the list.
  //
  // A tick takes no number of its own: it must not throw away a card action's refresh that
  // is still on its way (the poll now runs for as long as a re-make does, not just a solve).
  // It applies only if nothing newer began meanwhile.
  const pollBusy = useCallback(async () => {
    const mine = seq.current
    const before = held.current
    try {
      const [rows, cfg, count] = await Promise.all([
        Promise.all(busyIds.current.map((id) => api.image(id))),
        api.config(),
        preparingShown.current || (before?.preparing ?? 0) > 0 ? countProblems() : null,
        refreshHealth(),
      ])
      if (mine !== seq.current) return
      const byId = new Map(rows.map((row) => [row.id, row]))
      setImages((current) => current.map((img) => byId.get(img.id) ?? img))
      setConfig(cfg)
      readAiNotice(cfg)
      setNow(Date.now())
      setError(null)
      if (count) {
        setProblems(count)
        const emptied = count.preparing === 0 && current().query.gallery !== null
        if (count.failed !== before?.failed || emptied) void refresh()
      }
    } catch (err) {
      if (mine !== seq.current) return
      if (err instanceof ApiError && err.status === 404) {
        void refresh()
        return
      }
      setError(pageError(err))
    }
  }, [refresh, refreshHealth, current, readAiNotice])

  const queryKey = JSON.stringify(toPageQuery(query))
  const tagsOffered = config !== null && (config.equipment.length > 0 || config.observer_sites.length > 0)
  // A ticked photo that a re-read of the whole list no longer returns (deleted, or gone from
  // the search) is not selected any more. Only of the whole list: while more of it is still
  // to come (`next`), a ticked card may just have been pushed off the loaded page by a new
  // upload on top, and stays ticked. The bulk routes leave out an id that is gone.
  const listedIds = images.map((img) => img.id).join('\n')
  const whole = next === null
  const selection = useMemo(() => {
    if (picked.about !== queryKey) return NONE
    return whole ? pruned(picked.selection, listedIds === '' ? [] : listedIds.split('\n')) : picked.selection
  }, [picked, queryKey, listedIds, whole])
  // Let go of for good, not hidden: a selection must not come back with the search it was
  // made under, nor a tick with a photo that left the list and returned.
  if (picked.selection !== selection && (picked.selection.all || picked.selection.ticked.size > 0)) {
    setPicked({ about: queryKey, selection })
  }
  const selecting = selection.all || selection.ticked.size > 0
  const select = (next: Selection) => setPicked({ about: queryKey, selection: next })
  // How many photos the search and filters give, for "Select all N that match": asked once
  // something is selected, and again when the list or the search has changed.
  useEffect(() => {
    if (!selecting) return
    let stale = false
    api
      .setTagsForAll(JSON.parse(queryKey) as PageQuery, { trim_titles: false, dry_run: true })
      .then((found) => {
        if (!stale) setMatching({ about: queryKey, n: found.matched })
      })
      .catch(() => {
        // Without the number the bar offers no "all" (the ticked photos still work), and
        // says so by offering to count again.
        if (!stale) setMatching({ about: queryKey, n: null })
      })
    return () => {
      stale = true
    }
  }, [selecting, queryKey, listedIds, recount])
  const counted = matching !== null && matching.about === queryKey ? matching : null
  const matched = counted?.n ?? null
  const openBulk = (kind: 'tags' | 'publish' | 'unpublish') => {
    setBulkDone(null)
    setBulkOpen({ kind, target: target(selection, toPageQuery(query)) })
  }
  // Gone for good with the search it was about: back on that search it would read as new.
  if (bulkDone !== null && bulkDone.about !== queryKey) setBulkDone(null)
  const bulkSaid = bulkDone !== null && bulkDone.about === queryKey ? bulkDone.text : null
  // The dialog gives the focus back to the button that opened it; when the re-read list is
  // empty that button is gone, and the line that says what was done takes the focus.
  useEffect(() => {
    if (bulkSaid !== null && !selecting && document.activeElement === document.body) bulkDoneRef.current?.focus()
  }, [bulkSaid, selecting])
  // A dialog that closes over a bar that is gone (every ticked photo was deleted, here or
  // in another tab) has no button to give the focus back to, and the focus would be left on
  // the page itself (#524). It goes to the line that says what was done, else to the first
  // card's tick box, else to the list. Runs after the dialog's own hand-back.
  const dialogWasOpen = useRef(false)
  const barShown = useRef(selecting)
  useEffect(() => {
    barShown.current = selecting
  }, [selecting])
  const dialogOpen = bulkOpen !== null
  useEffect(() => {
    if (dialogOpen) {
      dialogWasOpen.current = true
      return
    }
    if (!dialogWasOpen.current) return
    dialogWasOpen.current = false
    // Only when the bar is gone. With the bar there, a focus on the page itself is where
    // it was before the dialog: Safari does not focus a button that is pressed, and moving
    // the focus to a card would scroll the list from under the owner's finger.
    if (barShown.current || document.activeElement !== document.body) return
    const home = bulkDoneRef.current ?? listRef.current?.querySelector<HTMLElement>('input[type="checkbox"]') ?? listRef.current
    home?.focus()
  }, [dialogOpen])
  // What a dialog counted for all that match is what the bar says too (#524): the bar
  // counted when the list was read, and the list may have moved since.
  const dialogCounted =
    bulkOpen !== null && bulkOpen.kind !== 'delete' && 'page' in bulkOpen.target
      ? ((about: string) => (n: number) => setMatching({ about, n }))(JSON.stringify(bulkOpen.target.page))
      : undefined
  // Done: what it did is said, the photos are let go of, and the list is read again.
  // Under the search the page is on when the write lands, which the browser's Back may have
  // changed while it ran: what was done is said all the same.
  const latestKey = useRef(queryKey)
  useEffect(() => {
    latestKey.current = queryKey
  }, [queryKey])
  const bulkFinished = (text: string) => {
    setBulkOpen(null)
    setBulkDone({ text, about: latestKey.current })
    setPicked({ about: latestKey.current, selection: NONE })
    void refresh()
  }
  const unpick = (ids: readonly string[]) => {
    const gone = new Set(ids)
    setPicked((p) => ({ ...p, selection: { ticked: new Set([...p.selection.ticked].filter((id) => !gone.has(id))), all: false } }))
  }

  const busy = images.some(followed) || (problems?.preparing ?? 0) > 0

  // Every image given up on is tried again (#333). The refresh comes either way: a refusal
  // usually means the list already moved on. Its own failure is the page's to show, after the
  // refresh, which clears the line when it succeeds.
  const retryAll = useCallback(async () => {
    setRetrying(true)
    let failure: string | null = null
    try {
      await api.galleryRetryAll()
    } catch (err) {
      failure = pageError(err)
    }
    await refresh()
    if (failure !== null) setError(failure)
    setRetrying(false)
  }, [refresh])
  useEffect(() => {
    if (!busy) return
    const timer = window.setInterval(() => void pollBusy(), POLL_MS)
    return () => window.clearInterval(timer)
  }, [busy, pollBusy])

  return (
    <>
      {health.config_error && (
        <div className="notice error">
          <code>data/config.json</code> was ignored: {health.config_error}
        </div>
      )}
      {config && !config.nova_api_key_set && (
        <div className="notice">
          No nova.astrometry.net API key is configured. Set <code>NOVA_API_KEY</code> (or{' '}
          <code>nova_api_key</code> in <code>data/config.json</code>); no restart is needed, and
          solves fail until a key is present.
        </div>
      )}
      <UploadPanel
        equipment={config?.equipment}
        sites={config?.observer_sites}
        defaults={
          config ? { equipment_id: config.equipment_default, site_id: config.observer_default_site } : undefined
        }
        onUploaded={uploaded}
        maxUploadMb={config?.max_upload_mb ?? null}
        chunkMb={config?.upload_chunk_mb ?? null}
      />
      {problems !== null && problems.failed > 0 && (
        <div className="notice error gallery-notice" role="status">
          <span>
            {problems.failed === 1
              ? '1 published image has a gallery problem.'
              : `${problems.failed} published images have a gallery problem.`}
          </span>
          {query.gallery === null && (
            <button type="button" className="secondary" onClick={() => changeQuery({ gallery: 'not_ready' })}>
              Show them
            </button>
          )}
          <button type="button" className="secondary" onClick={() => void retryAll()} disabled={retrying}>
            Retry all
          </button>
        </div>
      )}
      {aiNotice !== null && (
        <div className="notice error gallery-notice" role="status">
          <span>AI overviews are paused. {aiNotice}</span>
          <Link to="/config">Config</Link>
        </div>
      )}
      <ListFilters query={query} onChange={changeQuery} owner label="Search images" />
      {/* What the last action on a selection did (#513). The photos it changed may no longer
          match the search, and it is said all the same. */}
      {bulkSaid !== null && (
        <div className="bulk-tags">
          <span ref={bulkDoneRef} role="status" tabIndex={-1}>
            {bulkSaid}
          </span>
        </div>
      )}
      {bulkOpen?.kind === 'tags' && config && (
        <BulkTagsDialog
          equipment={config.equipment}
          sites={config.observer_sites}
          defaults={{ equipment_id: config.equipment_default, site_id: config.observer_default_site }}
          page={'page' in bulkOpen.target ? bulkOpen.target.page : toPageQuery(query)}
          filtered={isFiltered(query)}
          ids={'ids' in bulkOpen.target ? bulkOpen.target.ids : undefined}
          onClose={() => setBulkOpen(null)}
          onFailed={() => void refresh()}
          onCounted={dialogCounted}
          onDone={(result) => bulkFinished(bulkSummary(result))}
        />
      )}
      {bulkOpen?.kind === 'delete' && (
        <BulkDeleteDialog
          ids={bulkOpen.ids}
          leftOut={bulkOpen.leftOut}
          onClose={() => setBulkOpen(null)}
          onFailed={() => void refresh()}
          onGone={(ids) => {
            // Gone without this page having deleted them (another tab): their cards go too.
            unpick(ids)
            void refresh()
          }}
          onDone={(result) => {
            // Only what was deleted is let go of: a selected photo that was left alone
            // because it is not on the page stays selected.
            setBulkOpen(null)
            setBulkDone({ text: deleteSummary(result), about: latestKey.current })
            unpick(bulkOpen.ids)
            void refresh()
          }}
        />
      )}
      {bulkOpen !== null && (bulkOpen.kind === 'publish' || bulkOpen.kind === 'unpublish') && (
        <BulkPublishDialog
          target={bulkOpen.target}
          publish={bulkOpen.kind === 'publish'}
          onClose={() => setBulkOpen(null)}
          onFailed={() => void refresh()}
          onCounted={dialogCounted}
          onDone={(result) => bulkFinished(publishSummary(result, bulkOpen.kind === 'publish'))}
        />
      )}
      {error && <p className="error">{error}</p>}
      <section ref={listRef} className="images" tabIndex={-1}>
        {images.length === 0 && !error && (
          <p className="meta">{isFiltered(query) ? 'No images match.' : 'No images yet. Upload a finished JPG to start.'}</p>
        )}
        {images.map((img) => (
          <ImageCard
            equipment={config?.equipment}
            sites={config?.observer_sites}
            key={img.id}
            image={img}
            onChange={refresh}
            staleAfterSeconds={config?.solve_timeout_seconds ?? null}
            now={now}
            selected={isSelected(selection, img.id)}
            onSelect={(id) => select(toggle(selection, id))}
            onDeleted={(id) =>
              // Gone for certain: not a card that a re-read might merely have pushed off the
              // page. From the selection as it is when the delete lands, not as it was when
              // Delete was pressed: other ticks may have come and gone meanwhile.
              setPicked((p) =>
                p.selection.ticked.has(id)
                  ? { ...p, selection: p.selection.all ? selectAll(toggle(p.selection, id)) : toggle(p.selection, id) }
                  : p,
              )
            }
          />
        ))}
      </section>
      <ShowMore next={next} busy={more.busy} error={more.error} onMore={() => void showMore()} query={query} />
      {/* Room under the last card for the bar, which is fixed to the window's foot. */}
      {selecting && <div className="selection-room" aria-hidden="true" />}
      <SelectionBar
        selection={selection}
        matching={matched}
        tagsOffered={tagsOffered}
        countFailed={counted !== null && counted.n === null}
        notShown={[...selection.ticked].filter((id) => !images.some((img) => img.id === id)).length}
        onRecount={() => setRecount((n) => n + 1)}
        onSelectAll={() => select(selectAll(selection))}
        onClear={() => select(NONE)}
        onTags={() => openBulk('tags')}
        onPublish={() => openBulk('publish')}
        onUnpublish={() => openBulk('unpublish')}
        onDelete={() => {
          if (selection.all) return
          // The photos ticked by hand that are on the page: one that is not in view is left
          // alone rather than deleted unseen, and the dialog says how many those are.
          const shown = [...selection.ticked].filter((id) => images.some((img) => img.id === id))
          setBulkDone(null)
          setBulkOpen({ kind: 'delete', ids: shown, leftOut: selection.ticked.size - shown.length })
        }}
      />
    </>
  )
}

/** Whether the poll follows a card: a solve is running on it, its gallery copies are being
 *  made (#333), or its AI overview is on its way (#385; one that waits on a reason, such as
 *  next month's budget, is not: it can wait for weeks). */
function followed(image: ImageOut): boolean {
  return (
    isBusy(image.solve_status) ||
    image.gallery?.state === 'preparing' ||
    (image.published && moving(image.overview))
  )
}

/** The first `count` images of `where` as one page, from the followed page it starts at:
 *  pages of at most 100 (the server's cap) joined, so a refresh keeps every card the owner has
 *  shown. */
async function listFirst(count: number, where: ListLocation): Promise<Page<ImageOut>> {
  const items: ImageOut[] = []
  let before: string | null = where.start
  do {
    let page: Page<ImageOut>
    try {
      page = await api.listImages({
        ...toPageQuery(where.query),
        limit: Math.min(100, count - items.length),
        before,
      })
    } catch (err) {
      // Only the first request speaks for the start the URL names. A chained cursor (the row a
      // page ended on) deleted between two requests of the walk is not that: the cards so far
      // stand, and the link keeps the cursor, so the next tap starts the list over.
      if (isPageGone(err) && before !== where.start) return { items, next: before }
      throw err
    }
    items.push(...page.items)
    before = page.next
  } while (before !== null && items.length < count)
  return { items, next: before }
}

/** What the picker accepts and a drop must match (#149); the server checks the bytes. */
const UPLOAD_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.tif', '.tiff']

const NO_TAGS: ImageTags = { equipment_id: null, site_id: null }

export function UploadPanel({
  equipment = [],
  sites = [],
  defaults,
  onUploaded,
  maxUploadMb,
  chunkMb = null,
}: {
  onUploaded: () => Promise<void>
  /** From the config the page has loaded; null until it arrives, and then no pre-check. */
  maxUploadMb: number | null
  /** The config's chunk size (#166); null until it arrives, and then every file goes up in one request. */
  chunkMb?: number | null
  /** Config's telescopes and sites and its two defaults (#510); absent until Config is known. */
  equipment?: readonly Equipment[]
  sites?: readonly ObserverSite[]
  defaults?: ImageTags
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [title, setTitle] = useState('')
  // What the owner picked for the next upload (#510). A picker they have not touched
  // follows Config's default, also when that changes while the page is open.
  const [picked, setPicked] = useState<Partial<ImageTags>>({})
  const tagged = equipment.length > 0 || sites.length > 0
  // What the pickers show is what goes up: an id Config has lost since it was picked reads
  // as none in both.
  const tags = knownTags(equipment, sites, { ...(defaults ?? NO_TAGS), ...picked })
  const [uploading, setUploading] = useState(false)
  const [progress, setProgress] = useState<{ sent: number; total: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const file = fileRef.current?.files?.[0]
    if (file) await start(file)
  }

  // #149: the panel is a drop target. One image, by the same extensions the picker accepts, starts
  // the upload at once through the same path as the button; anything else is refused on the error
  // line. A drop while an upload runs is ignored (the request in flight is the one that counts).
  const [dragging, setDragging] = useState(false)
  function dragOver(e: React.DragEvent) {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = uploading ? 'none' : 'copy'
    if (!uploading) setDragging(true)
  }
  function dragLeave(e: React.DragEvent) {
    // Moving between the panel's own children fires leave/enter pairs; only leaving the panel counts.
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
    setDragging(false)
  }
  async function drop(e: React.DragEvent) {
    e.preventDefault()
    setDragging(false)
    if (uploading) return
    const files = Array.from(e.dataTransfer.files)
    if (files.length === 0) return
    if (files.length > 1) {
      setError('Drop one image at a time.')
      return
    }
    const file = files[0]!
    if (!UPLOAD_EXTENSIONS.some((ext) => file.name.toLowerCase().endsWith(ext))) {
      setError('Drop a JPG, PNG or TIFF.')
      return
    }
    await start(file)
  }

  async function start(file: File) {
    // Refuse here rather than spend minutes sending a body the server will reject at the door.
    if (maxUploadMb !== null && file.size > maxUploadMb * 1024 * 1024) {
      setError(`The file is ${formatBytes(file.size)}; the upload limit is ${maxUploadMb} MB.`)
      return
    }
    setUploading(true)
    setProgress(null)
    setError(null)
    const controller = new AbortController()
    abortRef.current = controller
    try {
      const onProgress = (sent: number, total: number) => setProgress({ sent, total })
      // With no picker to show, nothing is said about tags and the server's rule stands.
      if (tagged) await api.upload(file, title, onProgress, controller.signal, chunkMb, tags)
      else await api.upload(file, title, onProgress, controller.signal, chunkMb)
      setTitle('')
      setPicked({})
      if (fileRef.current) fileRef.current.value = ''
      await onUploaded()
    } catch (err) {
      // Cancelled by the owner (#80): their doing, nothing to report.
      if (!controller.signal.aborted) setError(pageError(err))
    } finally {
      abortRef.current = null
      setUploading(false)
      setProgress(null)
    }
  }

  // Three states, in order: the request is open but no progress event has arrived yet; bytes
  // are going out; and — once they are all out — the server is still writing the file and
  // building the preview and thumbnail, which is the "Processing…" the owner waits through.
  const sent = progress !== null && progress.total > 0 && progress.sent >= progress.total
  const label = !uploading
    ? 'Upload & solve'
    : progress === null
      ? 'Uploading…'
      : sent
        ? 'Processing…'
        : `Uploading… ${Math.floor((progress.sent / progress.total) * 100)}%`

  return (
    <section
      className={dragging ? 'panel drop-target dragging' : 'panel drop-target'}
      onDragEnter={dragOver}
      onDragOver={dragOver}
      onDragLeave={dragLeave}
      onDrop={drop}
    >
      <h2>Upload</h2>
      <form className="upload" onSubmit={submit}>
        <input ref={fileRef} type="file" accept={UPLOAD_EXTENSIONS.join(',')} required />
        <input
          type="text"
          placeholder="Title (optional)"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <TagPickers
          equipment={equipment}
          sites={sites}
          value={tags}
          onChange={(next) => setPicked({ ...picked, ...next })}
          disabled={uploading}
          className="tag-pickers upload-tags"
        />
        <button type="submit" disabled={uploading}>
          {label}
        </button>
      </form>
      {uploading && (
        <div className="upload-status">
          <progress
            className="upload-progress"
            aria-label="Upload progress"
            value={progress?.sent ?? 0}
            max={progress?.total ?? 1}
          />
          {/* Only while bytes are still going out: once they are all sent the server stores the
              file whatever the browser does, so a Cancel then would only lie. */}
          {!sent && (
            <button type="button" className="secondary" onClick={() => abortRef.current?.abort()}>
              Cancel
            </button>
          )}
        </div>
      )}
      {error && <p className="error">{error}</p>}
      <p className="meta drop-hint">{dragging ? 'Drop to upload' : 'or drop an image here'}</p>
    </section>
  )
}

/** What on a card keeps a click for itself (#513): everything that already does something. */
const CARD_CONTROLS = 'a, button, input, select, textarea, label, summary, [role="button"], .rename, .confirm'
/** How far the pointer may travel between press and release and still be a click, not a drag. */
const CLICK_SLOP_PX = 5

export function ImageCard({
  image,
  onChange,
  staleAfterSeconds,
  now,
  equipment = [],
  sites = [],
  selected = false,
  onSelect,
  onDeleted,
}: {
  image: ImageOut
  onChange: () => Promise<void>
  /** The card's own Delete went through (#513): the page lets go of its tick. */
  onDeleted?: (id: string) => void
  /** Whether the card is ticked, and what a tick tells (#513). With `onSelect` the whole card
   *  is the target: its tick box, its picture, and anywhere on it that is not a control. */
  selected?: boolean
  onSelect?: (id: string) => void
  /** Config's telescopes and sites (#510): the card's two pickers, when there are any. */
  equipment?: readonly Equipment[]
  sites?: readonly ObserverSite[]
  /** The worker's solve timeout from the config, null until it is known (then nothing is called stuck). */
  staleAfterSeconds: number | null
  /** The page's clock (when the list was last fetched), so the card never reads one in render. */
  now: number
}) {
  const [working, setWorking] = useState(false)
  // Where the press that a click ends began (#513); null for a click with no press behind
  // it (the keyboard, assistive technology).
  const pressed = useRef<{ x: number; y: number; onControl: boolean } | null>(null)
  // The card's own error describes the row as it was when the action ran, so it carries the
  // version it belongs to: once the row changes underneath the card — its own refresh, or the
  // 3-second poll — the sentence is stale and stops being shown. (Clearing it from an effect
  // on `image.updated_at` would say the same thing at the cost of a cascading render.)
  const [error, setError] = useState<{ updatedAt: string; message: string } | null>(null)
  const shownError = error?.updatedAt === image.updated_at ? error.message : null
  const [focal, setFocal] = useState('')
  const [pixel, setPixel] = useState('')
  // The rarer nova levers (#29) sit behind a toggle so a failed card stays the size it was.
  const [moreHints, setMoreHints] = useState(false)
  const [downsample, setDownsample] = useState('')
  const [ra, setRa] = useState('')
  const [dec, setDec] = useState('')
  const [radius, setRadius] = useState('')
  const [quality, setQuality] = useState<number | null>(null)
  const [scale, setScale] = useState(1)
  const [lastExport, setLastExport] = useState<ExportOut | null>(null)
  const [confirming, setConfirming] = useState(false)
  // Rename (#231): null while the heading shows, else the box's text. Only Save (or Enter)
  // commits and only Cancel (or Escape) reverts; a lost focus does neither.
  const [draft, setDraft] = useState<string | null>(null)
  const stored: ImageTags = { equipment_id: image.equipment_id ?? null, site_id: image.site_id ?? null }
  const [savingTags, setSavingTags] = useState<ImageTags | null>(null)
  const renaming = draft !== null
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (renaming) {
      box.current?.focus()
      box.current?.select()
    }
  }, [renaming])

  /** Runs one card action and then refreshes the list — including after a refusal, because a
   *  409 usually means the row already moved on (a solve started elsewhere, the image was
   *  deleted) and the card must show that, not just the sentence. `onChange` is the page's
   *  `refresh`, which never rejects: it reports its own failures as the page-level error. */
  async function run(action: () => Promise<unknown>) {
    setWorking(true)
    setError(null)
    try {
      await action()
    } catch (err) {
      const message = pageError(err)
      if (message !== null) setError({ updatedAt: image.updated_at, message })
    } finally {
      await onChange()
      setWorking(false)
    }
  }

  const resolve = () => {
    const hints: SolveHints = {}
    const f = Number(focal)
    const p = Number(pixel)
    if (f > 0 && p > 0) Object.assign(hints, { focal_length_mm: f, pixel_size_um: p })
    if (downsample !== '') hints.downsample_factor = Number(downsample)
    // Sent whenever any of the three is filled in: a half position hint is the server's 422
    // to word, not something the card quietly drops.
    if (ra !== '' || dec !== '' || radius !== '') {
      if (ra !== '') hints.center_ra = Number(ra)
      if (dec !== '') hints.center_dec = Number(dec)
      if (radius !== '') hints.radius_deg = Number(radius)
    }
    return run(() => api.resolve(image.id, Object.keys(hints).length ? hints : undefined))
  }
  const checkAgain = () => run(() => api.checkSolve(image.id))
  const exportNow = () =>
    run(async () => {
      setLastExport(await api.exportImage(image.id, quality, scale))
    })
  const setPublished = (published: boolean) => run(() => api.setPublished(image.id, published))
  const retryCopies = () => run(() => api.galleryRetry(image.id))
  const copies = image.published ? galleryLine(image.gallery) : null
  const retryOverview = () => run(() => api.requestOverview(image.id))
  const overview = image.published ? overviewLine(image.overview) : null
  const remove = () => {
    setConfirming(false)
    return run(async () => {
      try {
        await api.deleteImage(image.id)
      } catch (err) {
        // Already gone — deleted in another tab, or a retry after the answer was lost. That is
        // the end state that was asked for, so the refresh below is the whole story.
        if (!(err instanceof ApiError && err.status === 404)) throw err
      }
      onDeleted?.(image.id)
    })
  }

  const busy = isBusy(image.solve_status)
  // A row in `solving` with no word for a whole timeout is stuck (#80): the worker is not on it
  // (a solve in progress always reports within the deadline), so Re-solve is offered again. The
  // server applies the same rule and refuses if the worker does still own the row.
  const stuck =
    image.solve_status === 'solving' &&
    staleAfterSeconds !== null &&
    now - Date.parse(image.updated_at) > staleAfterSeconds * 1000
  const publishToggle = image.published ? (
    <button className="secondary" onClick={() => setPublished(false)} disabled={working}>
      Unpublish
    </button>
  ) : image.solve_status === 'solved' ? (
    <button
      className="secondary"
      onClick={() => setPublished(true)}
      disabled={working || !image.export_url}
      title={image.export_url ? 'Show this image in the public gallery' : 'Export the image first'}
    >
      Publish
    </button>
  ) : null
  const exported =
    image.export_url && image.annotated_preview_url && image.exported_at
      ? { url: image.export_url, preview: image.annotated_preview_url, at: image.exported_at }
      : null
  return (
    <article
      className={['card', onSelect && 'selectable', selected && 'selected', exported && 'pictured'].filter(Boolean).join(' ')}
      onMouseDown={
        onSelect &&
        ((e) => {
          pressed.current = { x: e.clientX, y: e.clientY, onControl: (e.target as Element).closest(CARD_CONTROLS) !== null }
        })
      }
      onClick={
        onSelect &&
        ((e) => {
          const press = pressed.current
          pressed.current = null
          // The card's own controls keep their jobs, also for a press that began on one and
          // was let go beside it (the click then lands on the card, which holds both).
          if (e.defaultPrevented || (e.target as Element).closest(CARD_CONTROLS) || press?.onControl) return
          // A drag that selected text is not a tick. Text selected by anything else is no
          // reason to refuse: a click on a picture does not drop a selection.
          const dragged = press !== null && Math.hypot(e.clientX - press.x, e.clientY - press.y) > CLICK_SLOP_PX
          if (dragged && window.getSelection()?.toString()) return
          onSelect(image.id)
        })
      }
    >
      {exported && (
        // Not a link (#513): the picture is the card's largest part, and a click on it ticks
        // the card. The export is a link among the downloads. It leads the card (#509): beside
        // the text in a wide window, over it in a narrow one.
        <img
          className="card-picture"
          src={exported.preview}
          alt={`${image.title} annotated`}
          loading="lazy"
          // Its place is kept before it arrives: the card does not grow under the reader.
          style={{ aspectRatio: `${image.width} / ${image.height}` }}
        />
      )}
      <div>
        <div className="card-head">
          {onSelect && (
            <input type="checkbox" className="card-tick" aria-label={`Select ${image.title}`} checked={selected} onChange={() => onSelect(image.id)} />
          )}
          {draft === null ? (
            <h3 title={image.title}>
              {/* The name is the control (#231): a button in heading clothes, a faint pencil after it
                  as the hint, so the action row stays for the rarer actions. */}
              <button type="button" className="title-button" title="Rename" onClick={() => setDraft(image.title)} disabled={working}>
                {image.title}
              </button>
              <span className="pencil" aria-hidden="true" />
            </h3>
          ) : (
            <form
              className="rename"
              onSubmit={(e) => {
                e.preventDefault()
                if (draft.trim() === '') return // the rule lives here, not only on the disabled Save
                void run(async () => {
                  await api.rename(image.id, draft.trim())
                  setDraft(null)
                })
              }}
            >
              <input
                ref={box}
                type="text"
                aria-label="New name"
                value={draft}
                maxLength={200}
                disabled={working}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setDraft(null)
                }}
              />
              <button type="submit" disabled={working || draft.trim() === ''}>
                Save
              </button>
              <button type="button" className="secondary" onClick={() => setDraft(null)} disabled={working}>
                Cancel
              </button>
            </form>
          )}
        </div>
        <TagPickers
          equipment={equipment}
          sites={sites}
          value={savingTags ?? stored}
          onChange={(next) => {
            // The choice stays on show while it is saved: the row only has it after the
            // refresh, and a picker that jumped back meanwhile would read as a refusal.
            setSavingTags({ ...stored, ...next })
            void run(() => api.setTags(image.id, next)).then(() => setSavingTags(null))
          }}
          disabled={working}
          className="tag-pickers card-tags"
        />
        <div className="meta">
          <span className={`badge ${image.solve_status}`}>{statusLabel(image.solve_status)}</span>
          {busy && <span>since {relativeTime(image.updated_at, now)}</span>}
          {image.published && <span className="badge published">Published</span>}
          <span>
            {image.width} × {image.height} px
          </span>
          {image.taken_on && (
            <time className="taken-day" dateTime={image.taken_on}>
              taken {dayLabel(image.taken_on)}
            </time>
          )}
          <time className="upload-day" dateTime={image.created_at}>
            uploaded {dayLabel(image.created_at)}
          </time>
          {hasLayout(image) && <span>{image.object_count} objects</span>}
          {image.calibration && (
            <span>
              RA {image.calibration.ra.toFixed(3)}°, Dec {image.calibration.dec.toFixed(3)}°,{' '}
              {image.calibration.pixscale.toFixed(2)}″/px
            </span>
          )}
          {(image.nova_status_url || image.nova_job_log_url) && (
            <span className="nova-links">
              {image.nova_status_url && (
                <a href={image.nova_status_url} target="_blank" rel="noreferrer">
                  nova status
                </a>
              )}
              {image.nova_job_log_url && (
                <a href={image.nova_job_log_url} target="_blank" rel="noreferrer">
                  nova job log
                </a>
              )}
            </span>
          )}
        </div>
        {copies && (
          // Its own line, not one more item of the row above: a sentence wraps, a badge row
          // should not. Being made is quiet; given up on is an error with a way to try again.
          <p className={copies.failed ? 'gallery-copies error' : 'gallery-copies meta'} title={copies.failed ? SERVER_LOG_HINT : undefined}>
            <span>{copies.text}</span>
            {copies.failed && (
              <button type="button" className="secondary" onClick={retryCopies} disabled={working} aria-label="Retry gallery copies">
                Retry
              </button>
            )}
          </p>
        )}
        {overview && (
          // The photo's AI overview (#385), in the manner of the copies line above: on its way
          // is quiet, failed is an error with the reason and a way to try again.
          // A card can carry both Retry buttons, so each has a spoken name that says which.
          <p className={overview.failed ? 'gallery-copies error' : 'gallery-copies meta'}>
            <span>{overview.text}</span>
            {overview.failed && (
              <button type="button" className="secondary" onClick={retryOverview} disabled={working} aria-label="Retry AI overview">
                Retry
              </button>
            )}
          </p>
        )}
        {image.solve_error && <p className="error">{image.solve_error}</p>}
        {shownError && <p className="error">{shownError}</p>}
        {stuck && (
          <p className="meta">
            No word from the solver for {elapsed(image.updated_at, now)}; if it is stuck, start it again.
          </p>
        )}
        <div className="actions">
          {stuck && (
            <button className="secondary" onClick={resolve} disabled={working}>
              Re-solve
            </button>
          )}
          {hasLayout(image) && (
            <>
              <label className="hints">
                JPEG
                <select
                  value={quality ?? ''}
                  onChange={(e) => setQuality(e.target.value === '' ? null : Number(e.target.value))}
                >
                  <option value="">
                    {image.original_format === 'JPEG' ? 'Match original (recommended)' : 'Quality 95 (default)'}
                  </option>
                  {[100, 95, 90, 85, 80].map((q) => (
                    <option key={q} value={q}>
                      Quality {q}
                    </option>
                  ))}
                </select>
              </label>
              <label className="hints">
                Scale
                <select value={scale} onChange={(e) => setScale(Number(e.target.value))}>
                  <option value={1}>100%</option>
                  <option value={0.5}>50%</option>
                </select>
              </label>
              <button onClick={exportNow} disabled={working}>
                {working ? 'Rendering…' : 'Export'}
              </button>
              <Link className="button" to={`/images/${image.id}`}>
                Edit
              </Link>
            </>
          )}
          {!busy && (
            <>
              {image.solve_status === 'failed' && (
                <>
                  {/* Only a timed-out solve has a job worth resuming; the server decides
                      (ImageOut.check_available) so this button and POST /check agree. */}
                  {image.check_available && (
                    <button
                      className="secondary"
                      onClick={checkAgain}
                      disabled={working}
                      title="Resumes the stored nova job; nothing is uploaded again and scale hints are not used (they apply to Re-solve)"
                    >
                      Check again
                    </button>
                  )}
                  <span className="hints">
                    <input
                      type="number"
                      placeholder="Focal mm"
                      value={focal}
                      onChange={(e) => setFocal(e.target.value)}
                    />
                    <input
                      type="number"
                      placeholder="Pixel µm"
                      step="0.01"
                      value={pixel}
                      onChange={(e) => setPixel(e.target.value)}
                    />
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setMoreHints((v) => !v)}
                      aria-expanded={moreHints}
                    >
                      {moreHints ? 'Fewer hints' : 'More hints'}
                    </button>
                  </span>
                  {moreHints && (
                    <span className="hints">
                      <label className="hints">
                        Downsample
                        <select
                          value={downsample}
                          onChange={(e) => setDownsample(e.target.value)}
                          title="Shrinks the image before nova looks for stars; try 2 or 4 on a noisy or saturated field"
                        >
                          <option value="">none</option>
                          <option value="2">2</option>
                          <option value="4">4</option>
                        </select>
                      </label>
                      <input
                        type="number"
                        placeholder="Centre RA °"
                        aria-label="Centre RA °"
                        min={0}
                        max={360}
                        step="any"
                        value={ra}
                        onChange={(e) => setRa(e.target.value)}
                        title="Where the field is, degrees (0–360); narrows the search with Dec and radius"
                      />
                      <input
                        type="number"
                        placeholder="Dec °"
                        aria-label="Dec °"
                        min={-90}
                        max={90}
                        step="any"
                        value={dec}
                        onChange={(e) => setDec(e.target.value)}
                      />
                      <input
                        type="number"
                        placeholder="Radius °"
                        aria-label="Radius °"
                        min={0}
                        max={180}
                        step="any"
                        value={radius}
                        onChange={(e) => setRadius(e.target.value)}
                        title="How far from the centre nova should look, degrees"
                      />
                    </span>
                  )}
                </>
              )}
              <button className="secondary" onClick={resolve} disabled={working}>
                Re-solve
              </button>
            </>
          )}
          {publishToggle}
          {confirming ? (
            <ConfirmInline
              question={`Delete “${image.title}” and its export?`}
              confirmLabel="Delete"
              onConfirm={remove}
              onCancel={() => setConfirming(false)}
              disabled={working}
            />
          ) : (
            <button className="danger" onClick={() => setConfirming(true)} disabled={working}>
              Delete
            </button>
          )}
        </div>
        {/* No thumbnail of the original (#141): the annotated preview is the card's only picture,
            and the original is a download, there from upload on. */}
        <div className="downloads">
          <p className="meta">
            <a href={image.original_url} download={image.original_name}>
              Download original
            </a>
            {exported && (
              <>
                <a href={exported.url}>Download full-resolution export</a>
                <span>exported {relativeTime(exported.at)}</span>
                {exportState(exportOf(image), image.annotations_hash) === 'stale' && (
                  <span className="badge stale" title="The annotations changed after this export; export again to refresh it">
                    Export out of date
                  </span>
                )}
                {lastExport && (
                  <span>
                    {formatBytes(lastExport.bytes)}, {lastExport.encoding}
                  </span>
                )}
              </>
            )}
          </p>
        </div>
      </div>
    </article>
  )
}
