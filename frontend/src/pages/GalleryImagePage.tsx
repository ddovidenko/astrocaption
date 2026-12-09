import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { api, ApiError, describeError, type GalleryItem } from '../api'
import { dayLabel } from '../day'
import { zoomLabel } from '../gallery/tileSource'
import { useIdle } from '../gallery/useIdle'
import { ViewerBoundary } from '../gallery/ViewerBoundary'
import type { ZoomState, ZoomViewerHandle } from '../gallery/ZoomViewer'
import { usePageTitle } from '../usePageTitle'

// Its own chunk: OpenSeadragon is only fetched by a visitor who opens a picture.
const ZoomViewer = lazy(() => import('../gallery/ZoomViewer'))

const NOT_PUBLISHED = 'This image is not published.'
const COULD_NOT_LOAD = 'The picture could not be loaded. Check your connection and reload the page.'
const NOTE_MS = 1600
/** A viewer left open across a re-export asks for tiles that are gone. One look at the item is
 *  enough to learn the new address; a tile that keeps failing must not turn into a request loop. */
const REREAD_MS = 5000
/** A picture with no tiles yet (just published, or being cut again after an export) is shown
 *  from its previews; the page looks again this often, this many times, for the tiles. */
export const TILES_RETRY_MS = 5000
export const TILES_RETRIES = 12

const isField = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))

/** A control that took focus from the keyboard (or a script), not from a click or a tap: the
 *  browser's own distinction, which is also the one a focus ring follows. */
function keyboardFocused(el: Element): boolean {
  if (!el.closest('.viewer-bar, .viewer-zoom')) return false
  try {
    return el.matches(':focus-visible')
  } catch {
    return true // a browser without the selector: keep the controls rather than hide the focus
  }
}

const sameZoom = (a: ZoomState | null, b: ZoomState | null) =>
  a === b ||
  (a !== null && b !== null && a.atMin === b.atMin && a.atMax === b.atMax && zoomLabel(a.share) === zoomLabel(b.share))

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
export default function GalleryImagePage({ siteTitle }: { siteTitle: string }) {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const [item, setItem] = useState<GalleryItem | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Above the per-image part on purpose: the choice outlives a change of picture.
  const [labels, setLabels] = useState(true)
  const [zoom, setZoom] = useState<ZoomState | null>(null)
  const [note, setNote] = useState({ text: '', shown: false })
  const [focused, setFocused] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [viewerFailed, setViewerFailed] = useState(false)
  const [tileLooks, setTileLooks] = useState({ id: '', n: 0 })
  const viewer = useRef<ZoomViewerHandle>(null)
  const noteTimer = useRef(0)
  const lastReread = useRef(0)
  const wakingPress = useRef(false)
  // The picture the address asks for now. The component outlives a change of picture, so an
  // answer about the previous one can arrive after it; such an answer is dropped.
  const route = useRef(id)
  const faded = useIdle() && !focused && !hovered

  usePageTitle(item?.title, siteTitle)

  useEffect(() => {
    route.current = id
    // No reset of item/error at the top: react-hooks/set-state-in-effect forbids calling
    // setState synchronously in the effect body. A param change shows the previous picture
    // until the next one arrives.
    let cancelled = false
    api
      .galleryImage(id)
      .then((got) => {
        if (!cancelled) {
          setItem(got)
          setError(null)
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return
        // One 404 covers unpublished, unknown and "gallery off"; the visitor only needs the first.
        setError(err instanceof ApiError && err.status === 404 ? NOT_PUBLISHED : describeError(err))
      })
    return () => {
      cancelled = true
    }
  }, [id])

  useEffect(() => () => window.clearTimeout(noteTimer.current), [])

  /** Read the shown picture's item again. `found` gets it if the visitor is still on that
   *  picture; a 404 (unpublished meanwhile) is said in its usual words; `lost` is any other
   *  failure, such as a dropped connection. */
  function readAgain(reading: string, found: (got: GalleryItem) => void, lost: () => void = () => {}) {
    api
      .galleryImage(reading)
      .then((got) => {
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
        setItem(got)
        counted()
      },
      counted,
    )
  })
  const looked = item && tileLooks.id === item.id ? tileLooks.n : 0
  const awaitingTiles = item !== null && item.id === id && !error && item.zoom.annotated === null && looked < TILES_RETRIES
  const awaitedId = awaitingTiles ? item.id : null
  useEffect(() => {
    // No tile can fail while there are none, so nothing else would ever notice them arrive.
    if (awaitedId === null) return
    const timer = window.setTimeout(() => lookForTiles(awaitedId, looked), TILES_RETRY_MS)
    return () => window.clearTimeout(timer)
  }, [awaitedId, looked])

  function rereadAfterTileError() {
    const now = Date.now()
    if (!item || now - lastReread.current < REREAD_MS) return
    lastReread.current = now
    // A dropped connection leaves the picture as it is, with the preview where the tile is
    // missing; the next failed tile after REREAD_MS asks again.
    readAgain(item.id, setItem)
  }

  /** A preview did not load, so the stage is empty or incomplete and OpenSeadragon will not try
   *  again. Unpublished meanwhile is the likeliest reason and has its own words. */
  function explainOpenError() {
    if (!item) return
    readAgain(
      item.id,
      () => setError(COULD_NOT_LOAD),
      () => setError(COULD_NOT_LOAD),
    )
  }

  function toggleLabels() {
    const next = !labels
    setLabels(next)
    setNote({ text: next ? 'Labels on' : 'Labels off', shown: true })
    window.clearTimeout(noteTimer.current)
    noteTimer.current = window.setTimeout(() => setNote((n) => ({ ...n, shown: false })), NOTE_MS)
  }

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    // Ctrl/Cmd with +, − or 0 is the browser's own zoom, and a field keeps what is typed in it.
    if (e.ctrlKey || e.metaKey || e.altKey || isField(e.target)) return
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
      // Without these a keyboard could zoom in but never leave the middle of the picture.
      case 'ArrowLeft':
        viewer.current?.pan(-1, 0)
        break
      case 'ArrowRight':
        viewer.current?.pan(1, 0)
        break
      case 'ArrowUp':
        viewer.current?.pan(0, -1)
        break
      case 'ArrowDown':
        viewer.current?.pan(0, 1)
        break
      case 'Escape':
        void navigate('/gallery')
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
    if (e.detail === 0) return
    e.preventDefault()
    e.stopPropagation()
  }

  const pictures = useMemo(
    () =>
      item && {
        plain: { preview: item.preview_url, tiles: item.zoom.plain },
        annotated: { preview: item.annotated_preview_url, tiles: item.zoom.annotated },
      },
    [item],
  )

  if (error) {
    return (
      <section className="viewer-message">
        <p className="error">{error}</p>
        <p>
          <Link to="/gallery">Back to the gallery</Link>
        </p>
      </section>
    )
  }
  if (!item || !pictures) return <p className="meta viewer-message">Loading…</p>

  const hold = { onPointerEnter: () => setHovered(true), onPointerLeave: () => setHovered(false) }
  const noPicture = zoom === null
  return (
    <section
      className={faded ? 'viewer idle' : 'viewer'}
      onPointerDownCapture={() => {
        wakingPress.current = faded
      }}
      onClickCapture={swallowWakingClick}
      onFocus={(e: FocusEvent) => setFocused(keyboardFocused(e.target))}
      onBlur={() => setFocused(false)}
    >
      <div className="viewer-stage">
        {/* Under the viewer until it has drawn: while its code and the previews load, and for
            good if the code never arrives. */}
        {noPicture && <img className="viewer-fallback" src={item.annotated_preview_url} alt="" />}
        <ViewerBoundary onFail={() => setViewerFailed(true)}>
          <Suspense fallback={null}>
            <ZoomViewer
              ref={viewer}
              plain={pictures.plain}
              annotated={pictures.annotated}
              width={item.width}
              labels={labels}
              onZoom={(next) => setZoom((was) => (sameZoom(was, next) ? was : next))}
              onTileError={rereadAfterTileError}
              onOpenError={explainOpenError}
            />
          </Suspense>
        </ViewerBoundary>
      </div>
      <div className="viewer-bar" {...hold}>
        <Link className="viewer-back" to="/gallery" aria-label="Back to the gallery" title="Back to the gallery (Esc)">
          ← <span>Gallery</span>
        </Link>
        <div className="viewer-what">
          <h2 title={item.title}>{item.title}</h2>
          <time dateTime={item.created_at}>uploaded {dayLabel(item.created_at)}</time>
        </div>
        {!viewerFailed && (
          <button
            type="button"
            className="viewer-switch"
            aria-pressed={labels}
            title="Show or hide the labels (L)"
            onClick={toggleLabels}
          >
            <span className="track" aria-hidden="true" />
            Labels
            <kbd aria-hidden="true">L</kbd>
          </button>
        )}
        <a
          className="viewer-download"
          href={item.export_url}
          aria-label={`Download annotated image (${item.width} × ${item.height})`}
          title="Download the annotated image at full resolution"
        >
          ↓ <span className="word">Download</span>{' '}
          <small>
            {item.width} × {item.height}
          </small>
        </a>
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
      <p className={note.shown ? 'viewer-note shown' : 'viewer-note'} role="status">
        {note.text}
      </p>
    </section>
  )
}
