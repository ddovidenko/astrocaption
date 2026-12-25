import OpenSeadragon from 'openseadragon'
import { useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react'
import { layers, zoomLabel, type Picture } from './tileSource'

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
  /** A quarter of what is in view, in the direction given (each of -1, 0, 1). Nothing while
   *  the picture is whole in the stage. */
  pan(dx: number, dy: number): void
}

export interface ZoomViewerProps {
  /** Which picture this is (its id). The same picture under new addresses (its tiles arrived,
   *  or it was exported again) is brought in where the visitor is looking; another picture
   *  opens fitted to the window. */
  of: string
  /** The picture without labels, or null until it is wanted: it lies wholly under the annotated
   *  one, so a visitor who never turns Labels off need not download it (#342). Handed over
   *  later, it is slid in underneath; the labels then leave only once it is there to be seen. */
  plain: Picture | null
  annotated: Picture
  /** Width of the full-size picture, the yardstick for `ZoomState.share`. */
  width: number
  labels: boolean
  /** Null while a picture is opening: nothing is on the stage to zoom yet. */
  onZoom(state: ZoomState | null): void
  /** A tile would not load. `final`: it has been asked for as often as it will be, and the
   *  preview stays in its place; otherwise it is asked for again shortly. */
  onTileError(final: boolean): void
  /** A preview would not load, so the picture is missing or incomplete. OpenSeadragon cannot
   *  say which layer, and shows layers in order: one that fails can hold the rest back. */
  onOpenError(): void
  /** The picture without labels, asked for under a picture already open, would not load. The
   *  annotated picture is untouched and still whole; handed over again, it is asked for again. */
  onPlainError(): void
  ref?: Ref<ZoomViewerHandle>
}

const STEP = 1.6
const FADE_MS = 160
/** A tile that fails is asked for twice more, a moment apart: a hiccup on the way heals itself,
 *  and a tile that is really gone (the picture was exported again) costs two small requests. */
const TILE_RETRIES = 2
const TILE_RETRY_MS = 2000

const sameAddress = (a: Picture | null, b: Picture | null) =>
  a === null || b === null ? a === b : samePicture(a, b)
const samePicture = (a: Picture, b: Picture) =>
  a.preview === b.preview &&
  a.tiles?.url === b.tiles?.url &&
  a.tiles?.width === b.tiles?.width &&
  a.tiles?.height === b.tiles?.height &&
  a.tiles?.levels === b.tiles?.levels

/** The zoomable picture (SPEC § 5.5): OpenSeadragon with its own buttons and keys switched off,
 *  so that every control is the page's. The unlabelled picture lies under the annotated one and
 *  the Labels switch only changes the upper one's opacity, which is why switching keeps the
 *  zoom and the position. Loaded lazily by the page: the list pages never carry the library. */
export default function ZoomViewer(props: ZoomViewerProps) {
  const { of, plain, annotated, width, labels, onZoom, onTileError, onOpenError, onPlainError, ref } = props
  const host = useRef<HTMLDivElement>(null)
  const viewer = useRef<OpenSeadragon.Viewer | null>(null)
  // The annotated layers as OpenSeadragon made them. Not found by position in its world: a
  // layer that failed to load is simply absent there, and the ones above it move down.
  const annotatedItems = useRef<OpenSeadragon.TiledImage[]>([])
  const opened = useRef<{ of: string; plain: Picture | null; annotated: Picture } | null>(null)
  // Whether the picture without labels is on the stage. Until it is, the annotated layers are
  // all there is to see, and stay whatever the switch says.
  const plainHeld = useRef(false)
  // The sources of the picture without labels, as asked for when it was slid in under an open
  // picture. OpenSeadragon tells the whole viewer of every layer that fails, naming the source
  // it was given; these have an answer of their own (`plainFailed`), and are not the picture
  // failing to open.
  const sliding = useRef(new WeakSet<object>())
  // Counts the times a picture's new addresses were brought in over the old ones: an answer
  // to an earlier time than the latest leaves the stage to the latest.
  const turn = useRef(0)
  const fade = useRef(0)
  // What the page was last told. OpenSeadragon animates on every frame of a pan as well as of
  // a zoom; the page hears only when what it shows would change.
  const told = useRef('')
  // Whether what the viewer holds is the picture the page asks for. Not so from the moment
  // other addresses arrive until they have opened, a frame or more later (and the previews'
  // download on top): meanwhile the viewer still holds the previous picture, whose zoom is
  // not the new one's to show and which no command may move.
  const current = useRef(false)
  /** Whether the picture was whole in the stage when its zoom was last read. */
  const fitted = useRef(false)

  const report = useEffectEvent(() => {
    const v = viewer.current
    const count = v?.world.getItemCount() ?? 0
    if (!v || count === 0 || !current.current) return
    const top = v.world.getItemAt(count - 1)
    const zoom = v.viewport.getZoom()
    const state: ZoomState = {
      share: (top.viewportToImageZoom(v.viewport.getZoom(true)) * top.getContentSize().x) / width,
      atMin: zoom <= v.viewport.getMinZoom() * 1.001,
      atMax: zoom >= v.viewport.getMaxZoom() * 0.999,
    }
    fitted.current = state.atMin
    // A picture that is whole in the stage has nowhere to go, but OpenSeadragon would let a
    // finger or the mouse slide it about in whatever room the stage has left over. There a
    // drag is the page's (a swipe to the next picture, #405), and the picture stays put.
    // Options the viewer reads at each drag; its type only has them as options.
    Object.assign(v, { panHorizontal: !state.atMin, panVertical: !state.atMin })
    const telling = `${zoomLabel(state.share)} ${state.atMin} ${state.atMax}`
    if (telling === told.current) return
    told.current = telling
    onZoom(state)
  })
  const tileFailed = useEffectEvent((final: boolean) => onTileError(final))
  const openFailed = useEffectEvent(() => {
    opened.current = null // the same addresses may be opened again once the page has looked
    onOpenError()
  })
  /** The picture without labels would not slide in. It is forgotten, so that the page may hand
   *  it over again; the annotated layers were never touched. */
  const plainFailed = useEffectEvent(() => {
    if (opened.current) opened.current = { ...opened.current, plain: null }
    onPlainError()
  })
  /** The pictures are on the stage: whatever the switch said when they were asked for, they
   *  show what it says now (it may have been turned while the previews were downloading). */
  const settle = useEffectEvent((withPlain: boolean) => {
    cancelAnimationFrame(fade.current)
    plainHeld.current = withPlain
    annotatedItems.current.forEach((item) => item.setOpacity(labels || !withPlain ? 1 : 0))
    report()
  })

  /** The same picture's new layers are all on the stage, over the old ones: the old ones go.
   *  The viewport is not touched until then, so the visitor keeps the place and the zoom; only
   *  a zoom further in than the new layers go (tiles gave way to previews) is brought back. */
  const replaced = useEffectEvent((v: OpenSeadragon.Viewer, added: { item: OpenSeadragon.TiledImage; annotated: boolean }[]) => {
    const withPlain = added.some((layer) => !layer.annotated)
    const fresh = new Set(added.map((layer) => layer.item))
    const old: OpenSeadragon.TiledImage[] = []
    for (let i = 0; i < v.world.getItemCount(); i++) {
      const item = v.world.getItemAt(i)
      if (!fresh.has(item)) old.push(item)
    }
    old.forEach((item) => v.world.removeItem(item))
    annotatedItems.current = added.filter((layer) => layer.annotated).map((layer) => layer.item)
    v.viewport.applyConstraints()
    settle(withPlain)
  })

  /** Each annotated layer to `target`, over a short fade unless the visitor asked for none. */
  const setAnnotated = useEffectEvent((target: number) => {
    cancelAnimationFrame(fade.current)
    const items = annotatedItems.current
    const first = items[0]
    if (!first) return // still opening: `settle` applies the switch when the pictures arrive
    // Nothing lies under the labels yet: they stay until `plainArrived`.
    if (target === 0 && !plainHeld.current) return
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

  /** The picture without labels has been slid in under the annotated one: the switch, which may
   *  have been waiting for it, now takes effect. */
  const plainArrived = useEffectEvent(() => {
    plainHeld.current = true
    setAnnotated(labels ? 1 : 0)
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
      tileRetryMax: TILE_RETRIES,
      tileRetryDelay: TILE_RETRY_MS,
    })
    viewer.current = v
    v.addHandler('open', () => {
      current.current = true
      v.viewport.goHome(true)
      settle(opened.current?.plain != null)
    })
    v.addHandler('open-failed', () => openFailed())
    v.addHandler('add-item-failed', (event) => {
      const source: unknown = (event as { source?: unknown }).source
      if (!(typeof source === 'object' && source !== null && sliding.current.has(source))) openFailed()
    })
    v.addHandler('animation', () => report())
    // Pinched or wheeled all the way out about a point off to one side, the picture comes to
    // rest whole but off the middle of the stage, where no drag can now move it: once the
    // move has ended it goes to the middle.
    v.addHandler('animation-finish', () => {
      if (!current.current || !fitted.current) return
      const home = v.viewport.getHomeBounds()
      const at = v.viewport.getBounds()
      const off = Math.max(Math.abs(at.x - home.x) / home.width, Math.abs(at.y - home.y) / home.height)
      if (off > 0.001) v.viewport.goHome()
    })
    v.addHandler('resize', () => {
      // A stage of another shape (the AI overview opened beside it, the window resized): a
      // picture that was whole in it is fitted to the new one; a zoomed one keeps its place.
      // After OpenSeadragon's own handling of the resize, which comes right behind this event
      // and rescales the zoom by the change of the stage's diagonal.
      const whole = fitted.current
      if (current.current) {
        queueMicrotask(() => {
          if (viewer.current !== v || !current.current) return
          // Whole again; or at least not smaller than the new stage allows, which that
          // rescale can leave a slightly zoomed picture.
          if (whole) v.viewport.goHome(true)
          else v.viewport.applyConstraints()
          report()
        })
      }
      report()
    })
    // Counted here: OpenSeadragon's own `maxReached` comes one try early (it is set at the last
    // retry's number, and the tile is then asked for once more).
    v.addHandler('tile-load-failed', (event) => {
      const { tiledImage, tries = Infinity } = event as { tiledImage?: OpenSeadragon.TiledImage; tries?: number }
      // A layer taken off the stage (new addresses were followed, or another picture opened)
      // still has its retries running: what they find is no longer the picture's concern.
      if (tiledImage && v.world.getIndexOfItem(tiledImage) === -1) return
      tileFailed(tries > TILE_RETRIES)
    })
    // A double-click or double-tap goes round three stops, towards the point pressed: the whole
    // picture, halfway in (as a ratio, so a large mosaic and a small frame both get a real
    // step), the picture's own pixels, and back out. Decided by where the zoom stands, so the
    // wheel or a pinch in between never leaves the round out of step.
    v.addHandler('canvas-double-click', (event) => {
      event.preventDefaultAction = true // OpenSeadragon's own would zoom by a fixed factor as well
      const { viewport } = v
      const zoom = viewport.getZoom()
      const min = viewport.getMinZoom()
      const max = viewport.getMaxZoom()
      if (zoom >= max * 0.999) return void viewport.goHome()
      viewport.zoomTo(zoom <= min * 1.001 ? Math.sqrt(min * max) : max, viewport.pointFromPixel(event.position, true))
      viewport.applyConstraints()
    })
    // The page owns the keys (the arrows pan through `pan`): OpenSeadragon's own would act as
    // well, and its r and f would rotate and flip the picture.
    v.addHandler('canvas-key', (event) => {
      event.preventDefaultAction = true
    })
    return () => {
      cancelAnimationFrame(fade.current)
      viewer.current = null
      opened.current = null
      current.current = false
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
    opened.current = { of, plain, annotated }
    if (was?.of === of && current.current && was.plain === null && plain !== null && sameAddress(was.annotated, annotated)) {
      // Only the picture without labels is new: it goes underneath, preview then tiles, and
      // the annotated layers stay as they are, tiles and all. Should the annotated addresses
      // change meanwhile, that turn clears these layers with the rest and lays its own.
      const under = layers(plain, annotated).filter((layer) => !layer.annotated)
      const slid: OpenSeadragon.TiledImage[] = []
      const picture = of
      let failed = false
      const asOf = turn.current
      // Still the viewer, and still the picture, these layers were asked for, and no new
      // addresses since: a turn lays the whole picture again, this one included.
      const wanted = () => viewer.current === v && opened.current?.plain === plain && turn.current === asOf
      under.forEach((layer, index) => {
        const asked = {
          tileSource: layer.source,
          index,
          success: (event: object) => {
            const { item } = event as { item: OpenSeadragon.TiledImage }
            // Half of it is not the picture: a layer that arrives after another failed goes.
            if (failed) return void (viewer.current === v && v.world.removeItem(item))
            slid.push(item)
            if (slid.length === under.length && wanted()) plainArrived()
          },
          error: () => {
            if (failed) return
            failed = true
            if (viewer.current !== v) return
            slid.forEach((item) => v.world.removeItem(item))
            if (wanted()) plainFailed()
            // The same picture, under addresses that changed while this was loading: their
            // layers wait in OpenSeadragon's queue behind this one, and a failure does not let
            // them through. As before #342's on-demand fetch, the page looks and says.
            else if (opened.current?.of === picture) openFailed()
          },
        }
        sliding.current.add(layer.source)
        v.addTiledImage(asked)
      })
      return
    }
    const mine = ++turn.current
    if (was?.of === of && current.current) {
      // The picture on the stage, under new addresses. Opening would empty the stage and fit
      // the picture to the window again; its new layers are laid over the old ones instead, in
      // order (OpenSeadragon adds them in the order asked, however they load).
      const stack = layers(plain, annotated)
      const added: { item: OpenSeadragon.TiledImage; annotated: boolean }[] = []
      for (const layer of stack) {
        v.addTiledImage({
          tileSource: layer.source,
          opacity: layer.annotated && !labels && plain ? 0 : 1,
          success: (event: object) => {
            added.push({ item: (event as { item: OpenSeadragon.TiledImage }).item, annotated: layer.annotated })
            // A later turn clears every layer but its own, these included; a viewer that has
            // gone has nothing left to clear.
            if (added.length === stack.length && mine === turn.current && viewer.current === v) replaced(v, added)
          },
        })
      }
      return
    }
    cancelAnimationFrame(fade.current)
    annotatedItems.current = []
    told.current = ''
    onZoom(null)
    v.open(
      layers(plain, annotated).map((layer) => ({
        tileSource: layer.source,
        opacity: layer.annotated && !labels && plain ? 0 : 1,
        success: (event: object) => {
          if (layer.annotated) annotatedItems.current.push((event as { item: OpenSeadragon.TiledImage }).item)
        },
      })),
    )
  })

  const awaitPictures = useEffectEvent(() => {
    const was = opened.current
    if (was && sameAddress(was.plain, plain) && sameAddress(was.annotated, annotated)) return
    // The same picture, held: it stays, zoom and commands with it, while its new layers load.
    if (was?.of === of && current.current) return
    current.current = false
    told.current = ''
    onZoom(null)
  })
  // Before the browser paints the page that asks for them, not at the open a frame later: the
  // page never shows the previous picture's zoom beside the next picture's name, and a key
  // pressed in between does nothing (a `1` there zoomed the picture about to be replaced).
  useLayoutEffect(() => {
    awaitPictures()
  }, [of, plain, annotated])

  useEffect(() => {
    // One frame late, and cancelled if the component goes first: OpenSeadragon cannot call an
    // open back, and one that finishes on a destroyed viewer logs an assertion per layer. That
    // is every mount under React's StrictMode; a visitor who leaves while the previews are
    // still downloading gets the same console lines, and nothing else.
    const frame = requestAnimationFrame(() => openPictures())
    return () => cancelAnimationFrame(frame)
  }, [of, plain, annotated])

  useEffect(() => {
    setAnnotated(labels ? 1 : 0)
  }, [labels])

  useImperativeHandle(ref, () => {
    // Nothing to command until the picture asked for is the one held (see `current`).
    const held = () => (current.current ? viewer.current?.viewport : undefined)
    const zoomBy = (factor: number) => {
      const viewport = held()
      viewport?.zoomBy(factor)
      viewport?.applyConstraints()
    }
    return {
      zoomIn: () => zoomBy(STEP),
      zoomOut: () => zoomBy(1 / STEP),
      fit: () => void held()?.goHome(),
      actual: () => {
        const viewport = held()
        viewport?.zoomTo(viewport.getMaxZoom())
      },
      pan: (dx, dy) => {
        const viewport = held()
        // Whole in the stage, the picture has nowhere to go (and would only be put back).
        if (!viewport || fitted.current) return
        const view = viewport.getBounds()
        viewport.panBy(new OpenSeadragon.Point((dx * view.width) / 4, (dy * view.height) / 4))
        viewport.applyConstraints()
      },
    }
  }, [])

  return <div ref={host} className="zoom-stage" data-testid="zoom-stage" />
}
