import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { api, ApiError, describeError, type GalleryItem, type GalleryNeighbours, type ImageOverview, type TileSet } from '../api'
import { dayLabel } from '../day'
import { zoomLabel } from '../gallery/tileSource'
import OverviewPanel, { OVERVIEW_POLL_MS } from '../gallery/OverviewPanel'
import { askProblem, moving } from '../gallery/overviewOwner'
import { useSwipes, type Side } from '../gallery/swipe'
import { useIdle } from '../gallery/useIdle'
import { ViewerBoundary } from '../gallery/ViewerBoundary'
import type { ZoomState, ZoomViewerHandle } from '../gallery/ZoomViewer'
import { alias, pathFor, prime, remember, takePrimed } from '../gallery/addresses'
import { usePageTitle } from '../usePageTitle'
import { readListQuery, toPageQuery, viewerSearch } from './listQuery'
import { PhotoDetails, type OpenDetail } from './PhotoDetails'

// Its own chunk: OpenSeadragon is only fetched by a visitor who opens a picture.
const ZoomViewer = lazy(() => import('../gallery/ZoomViewer'))

const NOT_PUBLISHED = 'This image is not published.'
const COULD_NOT_LOAD = 'The picture could not be loaded. Check your connection and reload the page.'
const NOTE_MS = 1600
// Long enough to read a sentence, not a word.
const FAILURE_NOTE_MS = 5000
const PLAIN_NOT_LOADED = 'The picture without labels could not be loaded.'
const PATCHY = 'Part of the picture could not be loaded. Reload the page to try again.'
/** A viewer left open across a re-export asks for tiles that are gone. One look at the item is
 *  enough to learn the new address; a tile that keeps failing must not turn into a request loop. */
const REREAD_MS = 5000
/** A dropped connection or a server error while looking for the neighbouring pictures: looked
 *  for again this often, this many times. Without it one lost request would leave the picture
 *  looking like the only one in its list until a reload. */
export const NEIGHBOURS_RETRY_MS = 2000
export const NEIGHBOURS_RETRIES = 2
/** A picture with no tiles yet (just published, or being cut again after an export) is shown
 *  from its previews; the page looks again this often, this many times, for the tiles. */
export const TILES_RETRY_MS = 5000
export const TILES_RETRIES = 12
/** How many looks in a row at an overview on its way may go unanswered before the page stops
 *  looking. */
export const FOLLOW_FAILURES = 5

const isField = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))

/** A control that took focus from the keyboard (or a script), not from a click or a tap: the
 *  browser's own distinction, which is also the one a focus ring follows. */
function keyboardFocused(el: Element): boolean {
  if (!el.closest('.viewer-bar, .viewer-zoom, .viewer-step')) return false
  try {
    return el.matches(':focus-visible')
  } catch {
    return true // a browser without the selector: keep the controls rather than hide the focus
  }
}

const PAN: Partial<Record<string, [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
}

/** A zoom control that can run out. `aria-disabled`, not `disabled`: a disabled button drops
 *  the keyboard focus it holds (pressing Zoom in until it stops would lose the visitor's place,
 *  and in some browsers without the blur that lets the controls fade again). */
function ZoomButton(props: { off: boolean; onPress(): void; label?: string; title: string; className?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      className={props.className}
      aria-label={props.label}
      aria-disabled={props.off}
      title={props.title}
      onClick={() => {
        if (!props.off) props.onPress()
      }}
    >
      {props.children}
    </button>
  )
}

/** One published image as a zoomable viewer that fills the window (SPEC § 5.5): the site header
 *  is put away on this route (styles.css, `main.viewer-main`), the controls float over the
 *  picture and fade while the visitor only looks. The document title names the image while the
 *  page is open, matching the title the server fills into the shell for a direct load (#187). */
/** A step by Previous or Next that has not landed yet: to which picture, from which, and which
 *  way, so that a picture that turns out to be gone can be passed over. */
interface Step {
  to: string
  from: string
  side: 'previous' | 'next'
}

export default function GalleryImagePage({
  siteTitle,
  owner = false,
  id: given,
}: {
  /** The image to show, where the route has already worked it out from a readable address
   *  (`GalleryImageRoute`, #449). Left out, it is the route's own `:id`. */
  id?: string
  siteTitle: string
  /** The reader is signed in: they also see how each photo's AI overview stands and can ask
   *  for one (#385). A visitor's viewer makes none of the owner's requests. */
  owner?: boolean
}) {
  const { id: routed = '' } = useParams()
  const id = given ?? routed
  const navigate = useNavigate()
  // Kept here and not in the history entry: only the step just taken is passed over. A reload,
  // or Back to a picture unpublished since, says that it is not published.
  const stepping = useRef<Step | null>(null)
  // The neighbours as last read ahead: a step to one of them shows it at once, without
  // waiting for it to be read again (it still is, and what comes back takes its place).
  const ahead = useRef(new Map<string, GalleryItem>())
  const [item, setItem] = useState<GalleryItem | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Above the per-image part on purpose: the choice outlives a change of picture.
  const [labels, setLabels] = useState(true)
  // The AI overview panel (#385). Kept across a step, so reading can go on from photo to
  // photo; a photo that has none closes it.
  const [overviewOpen, setOverviewOpen] = useState(false)
  // The owner's view of a photo's overview, and whose it is: only ever used under that photo.
  // Null while unknown, while the feature does not cover the photo, and for a visitor. The
  // ref is the same value for the callbacks that outlive a render.
  const [mine, setMine] = useState<{ of: string; state: ImageOverview } | null>(null)
  const mineNow = useRef<{ of: string; state: ImageOverview } | null>(null)
  const [averageUsd, setAverageUsd] = useState<number | null>(null)
  // Moved on each change of the owner's state, so that the panel reads the text again.
  const [fresh, setFresh] = useState(0)
  // The picture whose owner's state has been answered for (whatever the answer).
  const [answeredFor, setAnsweredFor] = useState<string | null>(null)
  // The owner's request for an overview, kept here and not in the panel: it outlives a panel
  // closed while it is on its way. One at a time, whatever the photo; what went wrong is
  // shown under the photo it was asked for, until the next press.
  const [ask, setAsk] = useState<{ of: string; pending: boolean; problem: string | null } | null>(null)
  const asking = useRef(false)
  const pill = useRef<HTMLButtonElement>(null)
  // Whether the keyboard's focus was last in the overview's panel or on its pill.
  const focusInOverview = useRef(false)
  const back = useRef<HTMLAnchorElement>(null)
  // The picture whose unlabelled version has been asked for: by turning Labels off, or by the
  // pointer or the keyboard reaching the switch, which is the head start that hides most of the
  // download. It lies wholly under the annotated one, so until then nobody need fetch it (#342).
  const [plainFor, setPlainFor] = useState<string | null>(null)
  // How often it would not load. Each time the viewer forgets it, and must be handed a new
  // object to ask again: wanted again in the same breath (a press as the failure lands), the
  // want alone never changes.
  const [plainTries, setPlainTries] = useState(0)
  const [zoom, setZoom] = useState<ZoomState | null>(null)
  const [note, setNote] = useState({ text: '', shown: false })
  const [focused, setFocused] = useState(false)
  const [hovered, setHovered] = useState(false)
  // The telescope's or the site's popover (#510), held with the photo it was opened on: a step
  // to another photo leaves it closed there.
  const [detailOf, setDetailOf] = useState<{ id: string; open: OpenDetail }>({ id: '', open: null })
  const [viewerFailed, setViewerFailed] = useState(false)
  const [tileLooks, setTileLooks] = useState({ id: '', n: 0 })
  const viewer = useRef<ZoomViewerHandle>(null)
  const noteTimer = useRef(0)
  const lastReread = useRef(0)
  const lastPatchy = useRef(0)
  const wakingPress = useRef(false)
  // An arrow removed while the pointer rests on it (the list ended there) is never left by the
  // pointer, so nothing else would stop it holding the controls.
  const leftWithHover = useCallback((el: HTMLAnchorElement | null) => {
    if (el === null) setHovered(false)
  }, [])
  // The picture the address asks for now. The component outlives a change of picture, so an
  // answer about the previous one can arrive after it; such an answer is dropped.
  const route = useRef(id)
  // The filter of the list the visitor came from, as the list page itself would read it (a
  // value it would not accept is no filter). Previous, Next and the way back all carry it.
  const [params] = useSearchParams()
  const search = useMemo(() => viewerSearch(readListQuery(params)), [params])
  const [around, setAround] = useState<{ of: string; found: GalleryNeighbours } | null>(null)
  // Only this picture's neighbours in this list lead anywhere: the previous picture's would
  // step from it. Until they are known the last answer's arrows stay where they are, unusable,
  // so a step does not take the arrow from under the pointer or the keyboard's focus with it.
  const settled = around?.of === `${id} ${search}`
  const shown = around?.found ?? null
  const neighbours = settled ? shown : null
  const list = `/gallery${search}`
  // A neighbour's address as its item or the neighbours answer told it (#449); by its id
  // until then, which the route accepts and then replaces.
  const pictureAt = (other: string) => `${pathFor(other)}${search}`
  const detail: OpenDetail = item && detailOf.id === item.id ? detailOf.open : null
  const setDetail = (open: OpenDetail) => setDetailOf({ id: item?.id ?? '', open })
  const faded = useIdle() && !focused && !hovered && detail === null

  usePageTitle(item?.title, siteTitle)

  /** The next picture's previews, as the viewer would open them now: the unlabelled one only
   *  while Labels is off. */
  const headStart = useEffectEvent((ahead: GalleryItem) => {
    for (const address of labels ? [ahead.annotated_preview_url] : [ahead.preview_url, ahead.annotated_preview_url]) {
      new Image().src = address
    }
  })

  /** The picture stepped to is gone: unpublished after its neighbour was opened (#342). The
   *  list is asked again from the picture the visitor came from, and the step lands on what is
   *  there now. Where the list has ended meanwhile, the visitor is back on that picture, which
   *  then shows no arrow that way. */
  const stepPast = useEffectEvent((step: Step) => {
    const here = () => route.current === step.to
    const land = (to: string | null) => {
      stepping.current = to === null ? null : { ...step, to }
      void navigate(pictureAt(to ?? step.from), { replace: true })
    }
    api
      .galleryNeighbours(step.from, toPageQuery(readListQuery(new URLSearchParams(search))))
      .then((found) => {
        if (!here()) return
        const other = found[step.side]
        if (other !== step.to) return land(other)
        // Still named: gone for another reason than the list knows, and asking again would
        // only come back here.
        stepping.current = null
        setError(NOT_PUBLISHED)
      })
      .catch((err: unknown) => {
        if (!here()) return
        if (err instanceof ApiError && err.status === 404) {
          // The picture come from is gone as well: the gallery switched off, say.
          stepping.current = null
          setError(NOT_PUBLISHED)
          return
        }
        // The list is out of reach just now. The picture come from is still on the screen:
        // the visitor is back on it, and may press again.
        console.warn('gallery viewer: could not step past an unpublished picture', err)
        land(null)
      })
  })
  const passOver = useEffectEvent((gone: string) => {
    const step = stepping.current
    if (step?.to !== gone) return false
    stepPast(step)
    return true
  })

  /** The picture as the server has it now. For a visitor, one that has no overview closes
   *  the panel, for good: it does not come back by itself on the next picture that has one.
   *  The owner's panel stays as they left it: a picture without a text is theirs to write
   *  one for, and closing it at each such step would have them open it again and again. */
  const landed = useCallback(
    (got: GalleryItem) => {
      setItem(got)
      if (!owner && (got.overview ?? 'none') === 'none') setOverviewOpen(false)
    },
    [owner],
  )

  useEffect(() => {
    route.current = id
    // Another picture: what was looked into, or said, a moment ago was about the last one.
    lastReread.current = 0
    lastPatchy.current = 0
    // No reset of item/error at the top: react-hooks/set-state-in-effect forbids calling
    // setState synchronously in the effect body. A param change shows the previous picture
    // until the next one arrives.
    let cancelled = false
    // The route may have read this very item a moment ago, to learn whose address it was at.
    const kept = takePrimed(id)
    ;(kept ? Promise.resolve(kept) : api.galleryImage(id))
      .then((got) => {
        if (!cancelled) {
          stepping.current = null // landed
          // Asked for by an address's last part, not an id: the route's own question about
          // it was lost and this one got through (#449). Told whose it is, the route hands
          // this viewer the id, and the arrows and the address follow.
          // The item goes with it (kept first: the telling draws the route again), so it is
          // not asked for a third time, and a third loss cannot take down a picture that is up.
          if (got.id !== id) {
            prime(got)
            alias(id, got.id)
          }
          remember(got.id, got.path)
          landed(got)
          setError(null)
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return
        const gone = err instanceof ApiError && err.status === 404
        if (gone && passOver(id)) return
        // One 404 covers unpublished, unknown and "gallery off"; the visitor only needs the first.
        setError(gone ? NOT_PUBLISHED : describeError(err))
      })
    return () => {
      cancelled = true
    }
  }, [id, landed])

  useEffect(() => () => window.clearTimeout(noteTimer.current), [])

  useEffect(() => {
    let cancelled = false
    let timer = 0
    const look = (left: number) => {
      api
        .galleryNeighbours(id, toPageQuery(readListQuery(new URLSearchParams(search))))
        .then((found) => {
          if (cancelled) return
          if (found.previous) remember(found.previous, found.previous_path)
          if (found.next) remember(found.next, found.next_path)
          setAround({ of: `${id} ${search}`, found })
          // Both neighbours are read ahead, so that a step shows the picture at once (#409).
          // The next one is the likeliest a visitor asks for: its previews are fetched into
          // the browser's cache as well. Only a head start, so a failure is nobody's concern.
          const known = ahead.current
          for (const other of [...known.keys()]) {
            if (other !== found.next && other !== found.previous) known.delete(other)
          }
          for (const other of [found.next, found.previous]) {
            if (other === null) continue
            api
              .galleryImage(other)
              .then((got) => {
                if (cancelled) return
                remember(got.id, got.path)
                known.set(other, got)
                if (other === found.next) headStart(got)
              })
              .catch(() => {})
          }
        })
        .catch((err: unknown) => {
          if (cancelled) return
          const refused = err instanceof ApiError && err.status < 500
          if (!refused && left > 0) {
            timer = window.setTimeout(() => look(left - 1), NEIGHBOURS_RETRY_MS)
            return
          }
          // A step onto a picture that is gone is being passed over: the arrows stay where they
          // are, unusable, as during any step, and the keyboard's focus with them.
          if (stepping.current?.to === id) return
          // The picture is whole without its arrows, and the visitor is told nothing. A 404 is
          // the picture itself being gone, which the page says in its own words.
          setAround(null)
          if (!(err instanceof ApiError && err.status === 404)) {
            console.warn('gallery viewer: could not find the neighbouring pictures', err)
          }
        })
    }
    look(NEIGHBOURS_RETRIES)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [id, search])

  /** Read the shown picture's item again. `found` gets it if the visitor is still on that
   *  picture; a 404 (unpublished meanwhile) is said in its usual words; `lost` is any other
   *  failure, such as a dropped connection. */
  function readAgain(reading: string, found: (got: GalleryItem) => void, lost: () => void = () => {}) {
    api
      .galleryImage(reading)
      .then((got) => {
        remember(got.id, got.path) // a rename since moves the address, and the route follows
        if (route.current === reading) found(got)
      })
      .catch((err: unknown) => {
        if (route.current !== reading) return
        if (err instanceof ApiError && err.status === 404) setError(NOT_PUBLISHED)
        else lost()
      })
  }

  const lookForTiles = useEffectEvent((reading: string, n: number) => {
    const counted = () => setTileLooks({ id: reading, n: n + 1 })
    readAgain(
      reading,
      (got) => {
        landed(got)
        counted()
      },
      counted,
    )
  })
  const looked = item && tileLooks.id === item.id ? tileLooks.n : 0
  const awaitedId =
    item && item.id === id && !error && item.zoom.annotated === null && looked < TILES_RETRIES ? item.id : null
  useEffect(() => {
    // No tile can fail while there are none, so nothing else would ever notice them arrive.
    if (awaitedId === null) return
    const timer = window.setTimeout(() => lookForTiles(awaitedId, looked), TILES_RETRY_MS)
    return () => window.clearTimeout(timer)
  }, [awaitedId, looked])

  /** A tile would not load. The likeliest reason is that the picture was exported again and
   *  its tiles are at new addresses, so the item is read again (at most every REREAD_MS) and
   *  the viewer follows it. A tile given up on (`final`) under addresses that have not changed
   *  is a soft patch that stays, the preview showing through, and the visitor is told (#342). */
  function tileFailed(final: boolean) {
    if (!item) return
    const now = Date.now()
    if (final && now - lastPatchy.current >= REREAD_MS) {
      // Tiles fail in handfuls: one look and one note for all of them.
      lastPatchy.current = now
      lastReread.current = now
      const was = item
      const patchy = () => say(PATCHY, FAILURE_NOTE_MS)
      readAgain(
        was.id,
        (got) => {
          landed(got)
          const same = (a: TileSet | null, b: TileSet | null) => a?.url === b?.url
          if (same(got.zoom.annotated, was.zoom.annotated) && same(got.zoom.plain, was.zoom.plain)) patchy()
        },
        patchy,
      )
      return
    }
    if (now - lastReread.current < REREAD_MS) return
    lastReread.current = now
    // A dropped connection leaves the picture as it is, with the preview where the tile is
    // missing; the next failed tile after REREAD_MS asks again.
    readAgain(item.id, setItem)
  }

  /** A preview did not load, so the stage is empty or incomplete and OpenSeadragon will not try
   *  again. Unpublished meanwhile is the likeliest reason and has its own words. */
  function explainOpenError() {
    if (!item) return
    // Still published or unreachable: either way the stage is broken.
    const couldNotLoad = () => setError(COULD_NOT_LOAD)
    readAgain(item.id, couldNotLoad, couldNotLoad)
  }

  /** A few words over the picture, gone again after `ms`. */
  function say(text: string, ms: number = NOTE_MS) {
    setNote({ text, shown: true })
    window.clearTimeout(noteTimer.current)
    noteTimer.current = window.setTimeout(() => setNote((n) => ({ ...n, shown: false })), ms)
  }

  function toggleLabels() {
    const next = !labels
    setLabels(next)
    // Off: wanted now. On again: it is on the stage, and stays there for this picture.
    if (item) setPlainFor(item.id)
    say(next ? 'Labels on' : 'Labels off')
  }

  /** The unlabelled picture, fetched on demand, would not load. The labelled one is on the
   *  stage, whole, and stays (#342). Wanted no longer, so the next reach for the switch asks
   *  again. Only a visitor who turned Labels off is told: the switch goes back to what is
   *  shown, and the item is read again first, since unpublished meanwhile is the likeliest
   *  reason and has its own words. A head start that failed was never asked for by anyone. */
  function plainFailed() {
    if (!item) return
    setPlainFor(null)
    setPlainTries((n) => n + 1)
    if (labels) return
    setLabels(true)
    const tell = () => say(PLAIN_NOT_LOADED, FAILURE_NOTE_MS)
    readAgain(item.id, tell, tell)
  }

  /** What the server says of the owner's overview of `of` now. Dropped if the reader has
   *  stepped to another picture meanwhile. A state that moved on (queued to written, written
   *  to failed…) may have changed the text and what a visitor sees: the panel reads again,
   *  and so does the page, for the pill. */
  function ownerState(of: string, next: ImageOverview | null) {
    if (route.current !== of) return
    const before = mineNow.current
    const was = before?.of === of ? before.state.state : null
    mineNow.current = next ? { of, state: next } : null
    setMine(mineNow.current)
    setAnsweredFor(of)
    if (was !== null && next !== null && next.state !== was) {
      setFresh((n) => n + 1)
      readAgain(of, landed)
    }
  }
  /** `first`: the picture has just been shown, so a read that fails leaves it as a visitor
   *  has it. A later look that fails changes nothing, and the next one asks again. */
  /** Asks how the photo's overview stands. Resolves whether the answer came. */
  const readOwner = useEffectEvent((of: string, first: boolean): Promise<boolean> =>
    api.ownerOverview(of).then(
      (got) => {
        ownerState(of, got)
        return true
      },
      () => {
        if (first) ownerState(of, null)
        return false
      },
    ),
  )

  // Signed in, each picture is also asked about as its owner's. A read that fails (the
  // session ended, the connection dropped) leaves the viewer as a visitor has it.
  const shownId = item !== null && !error ? item.id : null
  useEffect(() => {
    if (!owner || shownId === null) return
    void readOwner(shownId, true)
  }, [owner, shownId])
  useEffect(() => {
    if (!owner) return
    let live = true
    // For the question before Regenerate; without it the question names no price.
    api.overviewAverage().then(
      (usd) => {
        if (live) setAverageUsd(usd)
      },
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [owner])

  const own = owner && item !== null && mine?.of === item.id ? mine.state : null
  // The owner stepped here with the panel open and the picture has no text for a visitor:
  // until it is known whether it is theirs to write for, the panel waits, open and empty.
  const waiting = owner && overviewOpen && item !== null && answeredFor !== item.id && (item.overview ?? 'none') === 'none'
  // Nothing of the picture is shown under an error, the panel included.
  const hasOverview = !error && item !== null && ((item.overview ?? 'none') !== 'none' || own !== null || waiting)
  const reading = overviewOpen && hasOverview

  // With the panel open, an overview on its way is followed until it lands or fails. One
  // that waits on a reason (next month's budget) is not: it can wait for weeks. A look that
  // fails is skipped; the next one asks again.
  const followId = reading && item !== null && moving(own) ? item.id : null
  // One look at a time (a slow answer is not overtaken by the next; one that never comes is
  // given up on after three paces), none while the tab is out of sight, and after
  // FOLLOW_FAILURES looks in a row that got no answer it stops: the state is asked for again
  // when the panel next opens (#392).
  useEffect(() => {
    if (followId === null) return
    let look = 0 // the look under way, or 0
    let since = 0
    let failed = 0
    const unanswered = () => {
      failed += 1
      if (failed >= FOLLOW_FAILURES) window.clearInterval(timer)
    }
    const timer = window.setInterval(() => {
      if (document.hidden) return
      if (look !== 0) {
        // A request that never settles (the laptop slept, the network changed under it)
        // must not stop the looking for good: after three paces it counts as unanswered.
        if (Date.now() - since < OVERVIEW_POLL_MS * 3) return
        unanswered()
        if (failed >= FOLLOW_FAILURES) return
      }
      const mine = (look = Date.now() + Math.random())
      since = Date.now()
      void readOwner(followId, false).then((answered) => {
        if (look !== mine) return // given up on, and counted, already
        look = 0
        if (answered) failed = 0
        else unanswered()
      })
    }, OVERVIEW_POLL_MS)
    return () => window.clearInterval(timer)
  }, [followId])

  // Each time the panel opens the owner's state is asked for again: it may have moved on
  // while the panel was closed, or from elsewhere (the Images page, the budget), and a
  // state that is not on its way is not followed.
  const opened = useEffectEvent(() => {
    if (owner && shownId !== null) void readOwner(shownId, false)
  })
  useEffect(() => {
    if (overviewOpen) opened()
  }, [overviewOpen])

  /** The owner asks for an overview of the shown picture (write, retry, regenerate): one
   *  request, whatever is pressed meanwhile. The answer becomes the picture's state. */
  async function askOverview() {
    if (!item || asking.current) return
    const of = item.id
    asking.current = true
    setAsk({ of, pending: true, problem: null })
    try {
      const got = await api.requestOverview(of)
      setAsk(null)
      ownerState(of, got.overview ?? null)
    } catch (e) {
      setAsk({ of, pending: false, problem: askProblem(e) })
      // A refusal usually means the state moved on meanwhile (queued elsewhere, the budget
      // spent): the strip should say how it stands now, beside why the press was refused.
      api.ownerOverview(of).then(
        (got) => ownerState(of, got),
        () => undefined,
      )
    } finally {
      asking.current = false
    }
  }

  // The panel and its pill can leave on their own (a step to a photo without an overview)
  // with the focus inside them, which would drop it on the page body: it goes to the way
  // back instead, the one control that is always there (#392).
  useEffect(() => {
    if (hasOverview || !focusInOverview.current) return
    focusInOverview.current = false
    const at = document.activeElement
    if (!at || at === document.body) back.current?.focus()
  }, [hasOverview])

  /** Close the panel and hand the focus back to what opened it. */
  function closeOverview() {
    setOverviewOpen(false)
    pill.current?.focus()
  }

  /** This reader has no overview of the picture (any more): hidden from visitors meanwhile,
   *  or the picture unpublished. Nothing to say about it; the pill leaves with the panel. */
  function overviewGone(of: string) {
    if (of !== item?.id) return // word of a picture stepped away from meanwhile
    if (own !== null) return // its owner's to write: the panel stays, with the strip
    setOverviewOpen(false)
    setItem((now) => (now && now.id === of ? { ...now, overview: 'none' } : now))
    back.current?.focus()
  }

  // Left and right belong to whichever the visitor can be after: the next picture while this
  // one is whole in the window (or cannot be zoomed), another part of it once it is not. The
  // same goes for a finger: a swipe steps where a drag would have nothing to pan (#405).
  const whole = zoom === null || zoom.atMin || viewerFailed
  /** To the neighbour on that side, if this picture's are known and there is one. */
  function step(side: Side) {
    const other = neighbours?.[side]
    if (!other) return
    stepping.current = { to: other, from: id, side }
    // An open popover (#510) is closed, not just out of sight until this photo comes back.
    setDetailOf({ id: '', open: null })
    void navigate(pictureAt(other), { replace: true })
  }
  /** The same by a swipe: the photo has slid away, and one that was read ahead is shown at
   *  once, to slide in without a wait (#409). */
  function swipeStep(side: Side) {
    const other = neighbours?.[side]
    const got = other ? ahead.current.get(other) : undefined
    if (got) {
      landed(got)
      setError(null)
    }
    step(side)
  }
  const swipes = useSwipes({
    whole,
    shown: item?.id ?? null,
    route: id,
    hasStep: (side) => Boolean(neighbours?.[side]),
    onStep: swipeStep,
    canOpen: hasOverview && !reading,
    onOpen: () => setOverviewOpen(true),
    onClose: closeOverview,
  })

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    // Ctrl/Cmd with +, − or 0 is the browser's own zoom, and a field keeps what is typed in it.
    if (e.ctrlKey || e.metaKey || e.altKey || isField(e.target)) return
    if (detail !== null && e.key === 'Escape') {
      // Escape closes an open popover and does only that: the focus goes back to the name
      // that opened it. No other key closes it (Enter or Space on that name is followed by
      // the button's own click, which would open it again); a step to another photo does.
      const opener = document.querySelector<HTMLElement>('.viewer-tag button[aria-expanded="true"]')
      setDetail(null)
      opener?.focus()
      e.preventDefault()
      return
    }
    if (reading && e.key === 'Escape') {
      closeOverview()
      e.preventDefault()
      return
    }
    if (hasOverview && (e.key === 'o' || e.key === 'O')) {
      if (reading) closeOverview()
      else setOverviewOpen(true)
      e.preventDefault()
      return
    }
    // In the overview's text every other key is the text's: the arrows scroll it. Elsewhere
    // in the panel (its heading, where the focus lands on opening) they stay the viewer's.
    if (e.target instanceof Element && e.target.closest('.overview-body')) return
    if (whole && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      step(e.key === 'ArrowLeft' ? 'previous' : 'next')
      e.preventDefault()
      return
    }
    // Without the arrows a keyboard could zoom in but never leave the middle of the picture.
    const pan = PAN[e.key]
    if (pan) {
      viewer.current?.pan(...pan)
      e.preventDefault()
      return
    }
    switch (e.key) {
      case 'l':
      case 'L':
        toggleLabels()
        break
      case '+':
      case '=':
        viewer.current?.zoomIn()
        break
      case '-':
      case '_':
        viewer.current?.zoomOut()
        break
      case '0':
        viewer.current?.fit()
        break
      case '1':
        viewer.current?.actual()
        break
      case 'Escape':
        void navigate(list)
        break
      default:
        return
    }
    e.preventDefault()
  })
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKey(e)
    document.addEventListener('keydown', listener)
    return () => document.removeEventListener('keydown', listener)
  }, [])

  /** On a touch screen the press that brings faded controls back lands wherever the finger is,
   *  possibly on a control nobody could see. That press only wakes them: its one click is
   *  dropped. A click with no press behind it (Enter or Space on a focused control, or
   *  assistive technology) is never that click. */
  function swallowWakingClick(e: MouseEvent) {
    if (!wakingPress.current) return
    wakingPress.current = false
    // The panel never fades, so a press in it woke nothing that could not be seen.
    if (e.target instanceof Element && e.target.closest('.overview-panel')) return
    if (e.detail === 0) return
    e.preventDefault()
    e.stopPropagation()
  }

  const download =
    item && !labels && item.plain_export_url
      ? { href: item.plain_export_url, what: 'image without labels' }
      : item?.export_url
        ? { href: item.export_url, what: 'annotated image' }
        : null
  // With Labels off the unlabelled picture is what there is to see, on whichever picture a step
  // leads to.
  const wantPlain = !labels || (item !== null && plainFor === item.id)
  const pictures = useMemo(
    () =>
      item && {
        plain: wantPlain ? { preview: item.preview_url, tiles: item.zoom.plain } : null,
        annotated: { preview: item.annotated_preview_url, tiles: item.zoom.annotated },
      },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new object after each failure, see plainTries
    [item, wantPlain, plainTries],
  )

  if (error) {
    return (
      <section className="viewer-message">
        <p className="error">{error}</p>
        <p>
          <Link to={list}>Back to the gallery</Link>
        </p>
      </section>
    )
  }
  if (!item || !pictures) return <p className="meta viewer-message">Loading…</p>

  const hold = { onPointerEnter: () => setHovered(true), onPointerLeave: () => setHovered(false) }
  /** One arrow. Its link is kept while a step's answer is awaited, leading nowhere meanwhile. */
  const stepLink = (side: 'previous' | 'next', label: string, hint: string, glyph: string) => {
    const other = shown?.[side]
    if (!other) return null
    return (
      <Link
        replace
        ref={leftWithHover}
        className={`viewer-step ${side}`}
        to={pictureAt(other)}
        aria-label={label}
        aria-disabled={settled ? undefined : true}
        title={hint}
        onClick={(e) => {
          if (!settled) e.preventDefault()
          else {
            stepping.current = { to: other, from: id, side }
            // As `step()` does (#517): an open popover is closed, not just out of sight. A
            // press on the arrow closes it by itself; Enter on the focused link does not.
            setDetailOf({ id: '', open: null })
          }
        }}
        {...hold}
      >
        <span aria-hidden="true">{glyph}</span>
      </Link>
    )
  }
  const noPicture = zoom === null
  // "1 of 1" would say nothing.
  const count = shown?.position != null && shown.total > 1 && (
    <span className="viewer-count" data-testid="viewer-count" title="Place in the list you came from">
      {shown.position} of {shown.total}
    </span>
  )
  return (
    <section
      ref={swipes}
      className={['viewer', faded && 'idle', reading && 'with-overview'].filter(Boolean).join(' ')}
      onPointerDownCapture={() => {
        wakingPress.current = faded
      }}
      onClickCapture={swallowWakingClick}
      onFocus={(e: FocusEvent) => {
        focusInOverview.current = e.target.closest('.overview-panel, .viewer-overview') !== null
        setFocused(keyboardFocused(e.target))
      }}
      onBlur={(e: FocusEvent) => {
        // The focus left for nowhere (a press on the photo) with its element still in the
        // page: it is no longer in the overview. An element that leaves the page with the
        // focus fires no such event, which is the case the effect above is for.
        if (e.relatedTarget === null && e.target.isConnected) focusInOverview.current = false
        setFocused(false)
      }}
    >
      {/* `opening`: the viewer still holds the last picture, or nothing; the stand-in below
          is what there is to see (#409). */}
      <div className={noPicture ? 'viewer-stage opening' : 'viewer-stage'}>
        {/* Under the viewer until it has drawn: while its code and the previews load, and for
            good if the code never arrives. */}
        {noPicture && <img className="viewer-fallback" src={item.annotated_preview_url} alt="" />}
        <ViewerBoundary onFail={() => setViewerFailed(true)}>
          <Suspense fallback={null}>
            <ZoomViewer
              ref={viewer}
              of={item.id}
              plain={pictures.plain}
              annotated={pictures.annotated}
              width={item.width}
              labels={labels}
              onZoom={setZoom}
              onTileError={tileFailed}
              onOpenError={explainOpenError}
              onPlainError={plainFailed}
            />
          </Suspense>
        </ViewerBoundary>
      </div>
      <div className="viewer-bar" {...hold}>
        <Link ref={back} className="viewer-back" to={list} aria-label="Back to the gallery" title="Back to the gallery (Esc)">
          ← <span>Gallery</span>
        </Link>
        {/* With a telescope or a site to show (#510) the date moves under the title, onto a
            line with them; without, the bar is what it always was. */}
        {(item.equipment ?? item.site) ? (
          <div className="viewer-what with-details">
            <h2 title={item.title}>{item.title}</h2>
            <div className="viewer-sub">
              <time dateTime={item.created_at}>uploaded {dayLabel(item.created_at)}</time>
              <PhotoDetails item={item} open={detail} onOpen={setDetail} />
              {count}
            </div>
          </div>
        ) : (
          <div className="viewer-what">
            <h2 title={item.title}>{item.title}</h2>
            <time dateTime={item.created_at}>uploaded {dayLabel(item.created_at)}</time>
            {count}
          </div>
        )}
        {!viewerFailed && (
          <button
            type="button"
            className="viewer-switch"
            aria-pressed={labels}
            title="Show or hide the labels (L)"
            onClick={toggleLabels}
            onPointerEnter={(e) => {
              // A finger arrives with the press itself: no head start to be had from it.
              if (e.pointerType !== 'touch') setPlainFor(item.id)
            }}
            onFocus={() => setPlainFor(item.id)}
          >
            <span className="track" aria-hidden="true" />
            Labels
            <kbd aria-hidden="true">L</kbd>
          </button>
        )}
        {hasOverview && (
          <button
            ref={pill}
            type="button"
            className="viewer-overview"
            aria-expanded={reading}
            aria-controls="viewer-overview"
            aria-label="AI overview"
            title="Read the AI overview (O)"
            onClick={() => (reading ? closeOverview() : setOverviewOpen(true))}
          >
            <span className="word">AI overview</span>
            <span className="short">AI</span>
            <kbd aria-hidden="true">O</kbd>
          </button>
        )}
        {/* What is on screen is what is downloaded (#437): with Labels off, the photo without
            labels where the owner allows it, else the annotated image as ever. None while a
            watermarked copy of the download is still being made (#303). */}
        {download && (
          <a
            className="viewer-download"
            href={download.href}
            aria-label={`Download ${download.what} (${item.width} × ${item.height})`}
            title={`Download the ${download.what} at full resolution`}
          >
            ↓ <span className="word">Download</span>{' '}
            <small>
              {item.width} × {item.height}
            </small>
          </a>
        )}
      </div>
      {!viewerFailed && (
        <div className="viewer-zoom" role="group" aria-label="Zoom" {...hold}>
          <ZoomButton
            label="Zoom out"
            title="Zoom out (−)"
            off={zoom?.atMin ?? true}
            onPress={() => viewer.current?.zoomOut()}
          >
            −
          </ZoomButton>
          <span className="readout" data-testid="zoom-readout" title="Share of the picture's own pixels">
            {zoom ? zoomLabel(zoom.share) : '–'}
          </span>
          <ZoomButton label="Zoom in" title="Zoom in (+)" off={zoom?.atMax ?? true} onPress={() => viewer.current?.zoomIn()}>
            +
          </ZoomButton>
          <span className="rule" aria-hidden="true" />
          <ZoomButton className="text" title="Fit the window (0)" off={noPicture} onPress={() => viewer.current?.fit()}>
            Fit
          </ZoomButton>
          <ZoomButton
            className="text"
            title="As sharp as the picture gets: its own pixels (1)"
            off={noPicture}
            onPress={() => viewer.current?.actual()}
          >
            100%
          </ZoomButton>
        </div>
      )}
      {/* A step replaces this picture in the history: the browser's Back leaves the viewer for
          the list, and does not walk back through every picture looked at. */}
      {stepLink('previous', 'Previous image', 'Previous image (←)', '‹')}
      {stepLink('next', 'Next image', 'Next image (→)', '›')}
      <p className={note.shown ? 'viewer-note shown' : 'viewer-note'} role="status">
        {note.text}
      </p>
      {reading && (
        <OverviewPanel
          of={item.id}
          writing={item.overview === 'writing'}
          onClose={closeOverview}
          onGone={overviewGone}
          owner={
            own
              ? {
                  state: own,
                  averageUsd,
                  pending: ask?.pending ?? false,
                  problem: ask?.of === item.id ? ask.problem : null,
                  onAsk: () => void askOverview(),
                }
              : undefined
          }
          fresh={fresh}
          hold={waiting}
        />
      )}
    </section>
  )
}
