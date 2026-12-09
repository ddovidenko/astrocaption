import OpenSeadragon from 'openseadragon'
import { useEffect, useEffectEvent, useImperativeHandle, useRef, type Ref } from 'react'
import { layers, type Layer, type Picture } from './tileSource'

export interface ZoomState {
  /** Screen pixels per pixel of the full-size picture: 1 is its own pixels. */
  share: number
  atMin: boolean
  atMax: boolean
}

export interface ZoomViewerHandle {
  zoomIn(): void
  zoomOut(): void
  fit(): void
  /** As far in as the sharpest layer goes (the picture's own pixels once it is tiled). */
  actual(): void
}

export interface ZoomViewerProps {
  plain: Picture
  annotated: Picture
  /** Width of the full-size picture, the yardstick for `ZoomState.share`. */
  width: number
  labels: boolean
  onZoom(state: ZoomState): void
  onTileError(): void
  ref?: Ref<ZoomViewerHandle>
}

const STEP = 1.6
const FADE_MS = 160

const sameAddress = (a: Picture, b: Picture) =>
  a.preview === b.preview &&
  a.tiles?.url === b.tiles?.url &&
  a.tiles?.width === b.tiles?.width &&
  a.tiles?.height === b.tiles?.height &&
  a.tiles?.levels === b.tiles?.levels

/** The zoomable picture (SPEC § 5.5): OpenSeadragon with its own buttons and keys switched off,
 *  so that every control is the page's. The unlabelled picture lies under the annotated one and
 *  the Labels switch only changes the upper one's opacity, which is why switching keeps the
 *  zoom and the position. Loaded lazily by the page: the list pages never carry the library. */
export default function ZoomViewer({ plain, annotated, width, labels, onZoom, onTileError, ref }: ZoomViewerProps) {
  const host = useRef<HTMLDivElement>(null)
  const viewer = useRef<OpenSeadragon.Viewer | null>(null)
  const stack = useRef<Layer[]>([])
  const opened = useRef<{ plain: Picture; annotated: Picture } | null>(null)
  const fade = useRef(0)

  const report = useEffectEvent(() => {
    const v = viewer.current
    const count = v?.world.getItemCount() ?? 0
    if (!v || count === 0) return
    const top = v.world.getItemAt(count - 1)
    const zoom = v.viewport.getZoom()
    onZoom({
      share: (top.viewportToImageZoom(v.viewport.getZoom(true)) * top.getContentSize().x) / width,
      atMin: zoom <= v.viewport.getMinZoom() * 1.001,
      atMax: zoom >= v.viewport.getMaxZoom() * 0.999,
    })
  })
  const tileFailed = useEffectEvent(() => onTileError())

  /** Each annotated layer to `target`, over a short fade unless the visitor asked for none. */
  const setAnnotated = useEffectEvent((target: number) => {
    const v = viewer.current
    if (!v) return
    cancelAnimationFrame(fade.current)
    const count = v.world.getItemCount()
    const items = stack.current.flatMap((layer, i) => (layer.annotated && i < count ? [v.world.getItemAt(i)] : []))
    const first = items[0]
    if (!first) return
    const from = first.getOpacity()
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    if (still || from === target) {
      items.forEach((item) => item.setOpacity(target))
      return
    }
    const start = performance.now()
    const step = (now: number) => {
      const k = Math.min(1, (now - start) / FADE_MS)
      items.forEach((item) => item.setOpacity(from + (target - from) * k))
      if (k < 1) fade.current = requestAnimationFrame(step)
    }
    fade.current = requestAnimationFrame(step)
  })

  useEffect(() => {
    if (!host.current) return
    const v = OpenSeadragon({
      element: host.current,
      showNavigationControl: false,
      // No further in than the pixels there are, no further out than the whole picture.
      maxZoomPixelRatio: 1,
      minZoomImageRatio: 1,
      visibilityRatio: 1,
      constrainDuringPan: true,
      zoomPerScroll: 1.35,
      gestureSettingsMouse: { clickToZoom: false, dblClickToZoom: true },
      gestureSettingsTouch: { dblClickToZoom: true, flickEnabled: true },
      // Same-origin tiles drawn to a canvas nobody reads back: no CORS request needed.
      crossOriginPolicy: false,
    })
    viewer.current = v
    v.addHandler('open', () => {
      v.viewport.goHome(true)
      report()
    })
    v.addHandler('animation', () => report())
    v.addHandler('resize', () => report())
    v.addHandler('tile-load-failed', () => tileFailed())
    // The page owns the keys: OpenSeadragon's arrows and +/− would otherwise act as well.
    v.addHandler('canvas-key', (event) => {
      event.preventDefaultAction = true
    })
    return () => {
      cancelAnimationFrame(fade.current)
      viewer.current = null
      opened.current = null
      v.destroy()
    }
  }, [])

  const openPictures = useEffectEvent(() => {
    const v = viewer.current
    if (!v) return
    // The page hands over new objects whenever it reads the item again; only a changed address
    // is a reason to throw the loaded tiles away.
    const was = opened.current
    if (was && sameAddress(was.plain, plain) && sameAddress(was.annotated, annotated)) return
    opened.current = { plain, annotated }
    cancelAnimationFrame(fade.current)
    stack.current = layers(plain, annotated)
    v.open(stack.current.map((layer) => ({ tileSource: layer.source, opacity: layer.annotated && !labels ? 0 : 1 })))
  })

  useEffect(() => {
    // One frame late, and cancelled if the component goes first: OpenSeadragon cannot call an
    // open back, and one that finishes on a destroyed viewer logs an assertion per layer
    // (every mount under React's StrictMode, and a visitor who leaves at once).
    const frame = requestAnimationFrame(() => openPictures())
    return () => cancelAnimationFrame(frame)
  }, [plain, annotated])

  useEffect(() => {
    setAnnotated(labels ? 1 : 0)
  }, [labels])

  useImperativeHandle(ref, () => {
    const zoomBy = (factor: number) => {
      viewer.current?.viewport.zoomBy(factor)
      viewer.current?.viewport.applyConstraints()
    }
    return {
      zoomIn: () => zoomBy(STEP),
      zoomOut: () => zoomBy(1 / STEP),
      fit: () => void viewer.current?.viewport.goHome(),
      actual: () => {
        const viewport = viewer.current?.viewport
        viewport?.zoomTo(viewport.getMaxZoom())
      },
    }
  }, [])

  return <div ref={host} className="zoom-stage" data-testid="zoom-stage" />
}
