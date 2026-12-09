import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState, type FocusEvent, type MouseEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { api, ApiError, describeError, type GalleryItem } from '../api'
import { dayLabel } from '../day'
import { zoomLabel } from '../gallery/tileSource'
import { useIdle } from '../gallery/useIdle'
import type { ZoomState, ZoomViewerHandle } from '../gallery/ZoomViewer'
import { usePageTitle } from '../usePageTitle'

// Its own chunk: OpenSeadragon is only fetched by a visitor who opens a picture.
const ZoomViewer = lazy(() => import('../gallery/ZoomViewer'))

const NOT_PUBLISHED = 'This image is not published.'
const NOTE_MS = 1600
/** A viewer left open across a re-export asks for tiles that are gone. One look at the item is
 *  enough to learn the new address; a tile that keeps failing must not turn into a request loop. */
const REREAD_MS = 5000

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
  const viewer = useRef<ZoomViewerHandle>(null)
  const noteTimer = useRef(0)
  const lastReread = useRef(0)
  const wakingPress = useRef(false)
  const faded = useIdle() && !focused && !hovered

  usePageTitle(item?.title, siteTitle)

  useEffect(() => {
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

  function rereadAfterTileError() {
    const now = Date.now()
    if (!item || now - lastReread.current < REREAD_MS) return
    lastReread.current = now
    const reading = item.id
    api
      .galleryImage(reading)
      .then((got) => setItem((shown) => (shown?.id === reading ? got : shown)))
      .catch((err: unknown) => {
        // Unpublished under the visitor: say so. Anything else (a dropped connection) leaves the
        // picture as it is, with the preview where the tile is missing; the next failed tile
        // after REREAD_MS asks again.
        if (err instanceof ApiError && err.status === 404) setError(NOT_PUBLISHED)
      })
  }

  /** On a touch screen the press that brings faded controls back lands wherever the finger is,
   *  possibly on a control nobody could see. That press only wakes them. */
  function swallowWakingClick(e: MouseEvent) {
    if (!wakingPress.current) return
    e.preventDefault()
    e.stopPropagation()
  }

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
  if (!item) return <p className="meta viewer-message">Loading…</p>

  const hold = { onPointerEnter: () => setHovered(true), onPointerLeave: () => setHovered(false) }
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
        <Suspense fallback={<img className="viewer-fallback" src={item.annotated_preview_url} alt="" />}>
          <ZoomViewer
            ref={viewer}
            plain={{ preview: item.preview_url, tiles: item.zoom.plain }}
            annotated={{ preview: item.annotated_preview_url, tiles: item.zoom.annotated }}
            width={item.width}
            labels={labels}
            onZoom={setZoom}
            onTileError={rereadAfterTileError}
          />
        </Suspense>
      </div>
      <div className="viewer-bar" {...hold}>
        <Link className="viewer-back" to="/gallery" aria-label="Back to the gallery" title="Back to the gallery (Esc)">
          ← <span>Gallery</span>
        </Link>
        <div className="viewer-what">
          <h2>{item.title}</h2>
          <time dateTime={item.created_at}>uploaded {dayLabel(item.created_at)}</time>
        </div>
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
      <div className="viewer-zoom" role="group" aria-label="Zoom" {...hold}>
        <button
          type="button"
          aria-label="Zoom out"
          title="Zoom out (−)"
          disabled={zoom?.atMin ?? true}
          onClick={() => viewer.current?.zoomOut()}
        >
          −
        </button>
        <span className="readout" data-testid="zoom-readout" title="Share of the picture's own pixels">
          {zoom ? zoomLabel(zoom.share) : '–'}
        </span>
        <button
          type="button"
          aria-label="Zoom in"
          title="Zoom in (+)"
          disabled={zoom?.atMax ?? true}
          onClick={() => viewer.current?.zoomIn()}
        >
          +
        </button>
        <span className="rule" aria-hidden="true" />
        <button type="button" className="text" title="Fit the window (0)" onClick={() => viewer.current?.fit()}>
          Fit
        </button>
        <button
          type="button"
          className="text actual"
          title="The picture's own pixels (1)"
          onClick={() => viewer.current?.actual()}
        >
          100%
        </button>
      </div>
      <p className={note.shown ? 'viewer-note shown' : 'viewer-note'} role="status">
        {note.text}
      </p>
    </section>
  )
}
