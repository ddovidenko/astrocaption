// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TileSet } from '../api'
import ZoomViewer from './ZoomViewer'

/** What the wrapper asks of OpenSeadragon, recorded. The real viewer needs a canvas, which
 *  jsdom has not got; the browser suite (e2e/viewer.spec.ts) runs the real one. */
interface FakeItem {
  opacity: number
  touched: boolean
  getOpacity(): number
  setOpacity(o: number): void
  viewportToImageZoom(z: number): number
  getContentSize(): { x: number; y: number }
}
interface Source {
  tileSource: unknown
  opacity: number
  success?: (event: { item: FakeItem }) => void
}
interface FakeViewer {
  opened: Source[][]
  items: FakeItem[]
  destroyed: boolean
  panned: { x: number; y: number }[]
  /** Where the zoom stands, between the fake's whole picture (1) and its own pixels (2). */
  zoom: number
  viewport: { goHome: ReturnType<typeof vi.fn>; zoomTo: ReturnType<typeof vi.fn>; zoomBy: ReturnType<typeof vi.fn> }
  fire(name: string, event?: object): void
  /** What OpenSeadragon does once the sources have loaded; `failing` is one that did not. */
  finish(failing?: number): void
}
/** `hold`: leave an open unfinished, as while the previews download. */
const made = vi.hoisted(() => Object.assign([] as FakeViewer[], { hold: false }))

vi.mock('openseadragon', () => {
  const factory = () => {
    const handlers = new Map<string, ((event: object) => void)[]>()
    const viewer = {
      opened: [] as Source[][],
      items: [] as FakeItem[],
      destroyed: false,
      panned: [] as { x: number; y: number }[],
      zoom: 1,
      fire: (name: string, event: object = {}) => (handlers.get(name) ?? []).forEach((fn) => fn(event)),
      addHandler: (name: string, fn: (event: object) => void) =>
        void handlers.set(name, [...(handlers.get(name) ?? []), fn]),
      open(sources: Source[]) {
        viewer.opened.push(sources)
        viewer.items = []
        if (!made.hold) viewer.finish()
      },
      finish(failing?: number) {
        viewer.opened.at(-1)!.forEach((source, i) => {
          if (i === failing) return viewer.fire('add-item-failed')
          const item: FakeItem = {
            opacity: source.opacity,
            touched: false,
            getOpacity: () => item.opacity,
            setOpacity: (o) => {
              item.opacity = o
              item.touched = true
            },
            viewportToImageZoom: (z) => z / 2,
            getContentSize: () => ({ x: 3000, y: 2250 }),
          }
          viewer.items.push(item)
          source.success?.({ item })
        })
        viewer.fire('open')
      },
      world: { getItemCount: () => viewer.items.length, getItemAt: (i: number) => viewer.items[i]! },
      viewport: {
        goHome: vi.fn(),
        zoomBy: vi.fn(),
        zoomTo: vi.fn(),
        applyConstraints: vi.fn(),
        panBy: (delta: { x: number; y: number }) => void viewer.panned.push(delta),
        getBounds: () => ({ width: 0.4, height: 0.2 }),
        getZoom: () => viewer.zoom,
        pointFromPixel: (at: { x: number; y: number }) => ({ x: at.x / 1000, y: at.y / 1000 }),
        getMinZoom: () => 1,
        getMaxZoom: () => 2,
      },
      destroy: () => void (viewer.destroyed = true),
    }
    made.push(viewer)
    return viewer
  }
  return { default: Object.assign(factory, { Point: class { constructor(public x: number, public y: number) {} } }) }
})

afterEach(() => {
  cleanup()
  made.length = 0
  made.hold = false
})

const tiles: TileSet = { width: 3000, height: 2250, tile_size: 512, levels: 4, url: '/t/{level}/{col}_{row}?v=1' }
const plain = { preview: '/p', tiles: null }
const annotated = { preview: '/a', tiles }

const base = () => ({
  plain,
  annotated,
  width: 3000,
  labels: true,
  onZoom: vi.fn(),
  onTileError: vi.fn(),
  onOpenError: vi.fn(),
})

/** Rendered and opened: the wrapper opens its pictures one frame after it mounts. */
async function show(over: Partial<Parameters<typeof ZoomViewer>[0]> = {}) {
  const props = { ...base(), ...over }
  const view = render(<ZoomViewer {...props} />)
  await vi.waitFor(() => expect(made[0]!.opened).toHaveLength(1))
  return { props, ...view }
}
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))

describe('ZoomViewer', () => {
  it('opens the plain preview under the annotated preview and tiles', async () => {
    await show()
    const [opened] = made[0]!.opened
    expect(opened?.map((s) => s.tileSource)).toMatchObject([
      { type: 'image', url: '/p' },
      { type: 'image', url: '/a' },
      { maxLevel: 3 },
    ])
  })

  it('hides the annotated layers when labels go off and shows them again', { timeout: 30_000 }, async () => {
    const { props, rerender } = await show()
    // The fade runs on animation frames in real time. A busy CI runner starves them, and the
    // default one-second wait once ended a frame short of the end (opacity 0.004).
    const faded = { timeout: 10_000 }
    rerender(<ZoomViewer {...props} labels={false} />)
    await vi.waitFor(() => expect(made[0]!.items.map((i) => i.opacity)).toEqual([1, 0, 0]), faded)
    rerender(<ZoomViewer {...props} labels />)
    await vi.waitFor(() => expect(made[0]!.items.map((i) => i.opacity)).toEqual([1, 1, 1]), faded)
    expect(made[0]!.items[0]!.touched).toBe(false)
  })

  it('opens with the labels already off when they are off', async () => {
    await show({ labels: false })
    expect(made[0]!.opened[0]?.map((s) => s.opacity)).toEqual([1, 0, 0])
  })

  it("reports the zoom as a share of the picture's own pixels", async () => {
    // The fake's top layer is 3000 px wide and drawn at half size; the picture is 6000 px wide.
    const { props } = await show({ width: 6000 })
    expect(props.onZoom).toHaveBeenLastCalledWith({ share: 0.25, atMin: true, atMax: false })
  })

  it('reports a failed tile', async () => {
    const { props } = await show()
    made[0]!.fire('tile-load-failed')
    expect(props.onTileError).toHaveBeenCalledTimes(1)
  })

  it('reopens when the tile address changes, and only then', async () => {
    const { props, rerender } = await show()
    rerender(<ZoomViewer {...props} annotated={{ preview: '/a', tiles: { ...tiles } }} />)
    await frame()
    expect(made[0]!.opened).toHaveLength(1)
    rerender(<ZoomViewer {...props} annotated={{ preview: '/a', tiles: { ...tiles, url: '/t/{level}/{col}_{row}?v=2' } }} />)
    await vi.waitFor(() => expect(made[0]!.opened).toHaveLength(2))
    expect(made).toHaveLength(1)
  })

  it('opens nothing on a viewer that is gone before its first frame', async () => {
    const { unmount } = render(<ZoomViewer {...base()} />)
    unmount()
    await frame()
    expect(made[0]!.opened).toHaveLength(0)
  })

  it('destroys the viewer on unmount', async () => {
    const { unmount } = await show()
    unmount()
    expect(made[0]!.destroyed).toBe(true)
  })

  it('opens with the labels as they stand when the pictures arrive, not when they were asked for', async () => {
    made.hold = true
    const props = base()
    const { rerender } = render(<ZoomViewer {...props} />)
    await vi.waitFor(() => expect(made[0]!.opened).toHaveLength(1))
    rerender(<ZoomViewer {...props} labels={false} />)
    made[0]!.finish()
    expect(made[0]!.items.map((i) => i.opacity)).toEqual([1, 0, 0])
  })

  // The open itself waits a frame (see the component), and a frame can be long. Until the new
  // picture is in, the viewer still holds the previous one: its zoom must not be shown as the
  // new picture's, and a key must not zoom or pan it (the new picture then opens fitted, and
  // the visitor's `1` is lost). On a slow CI runner the browser test pressed `1` in that gap.
  it('from the moment another picture is asked for, its zoom is unknown and the commands wait', async () => {
    const handle = { current: null as import('./ZoomViewer').ZoomViewerHandle | null }
    const { props, rerender } = await show({ ref: handle })
    const { viewport } = made[0]!
    expect(props.onZoom).toHaveBeenLastCalledWith({ share: 0.5, atMin: true, atMax: false })
    viewport.goHome.mockClear() // opening fits the picture
    made.hold = true
    const next = { preview: '/b', tiles: { ...tiles, url: '/u/{level}/{col}_{row}?v=1' } }
    rerender(<ZoomViewer {...props} ref={handle} annotated={next} />)
    // At once: no frame has passed and nothing has been opened yet.
    expect(made[0]!.opened).toHaveLength(1)
    expect(props.onZoom).toHaveBeenLastCalledWith(null)
    const commands = () => {
      handle.current!.actual()
      handle.current!.zoomIn()
      handle.current!.zoomOut()
      handle.current!.fit()
      handle.current!.pan(1, 0)
    }
    commands()
    made[0]!.fire('animation') // the previous picture, still moving
    await vi.waitFor(() => expect(made[0]!.opened).toHaveLength(2))
    commands() // opening: the previews are still on their way
    expect(viewport.zoomTo).not.toHaveBeenCalled()
    expect(viewport.zoomBy).not.toHaveBeenCalled()
    expect(viewport.goHome).not.toHaveBeenCalled()
    expect(made[0]!.panned).toEqual([])
    expect(props.onZoom).toHaveBeenLastCalledWith(null)
    made[0]!.finish()
    expect(props.onZoom).toHaveBeenLastCalledWith({ share: 0.5, atMin: true, atMax: false })
    handle.current!.actual()
    expect(viewport.zoomTo).toHaveBeenCalledTimes(1)
  })

  it('keeps the zoom it reported when the same pictures are handed over again', async () => {
    const onZoom = vi.fn()
    const { props, rerender } = await show({ onZoom })
    onZoom.mockClear()
    rerender(<ZoomViewer {...props} annotated={{ preview: '/a', tiles: { ...tiles } }} />)
    await frame()
    expect(onZoom).not.toHaveBeenCalled()
  })

  it('says the zoom is unknown while a picture is opening', async () => {
    made.hold = true
    const props = base()
    render(<ZoomViewer {...props} />)
    await vi.waitFor(() => expect(made[0]!.opened).toHaveLength(1))
    expect(props.onZoom).toHaveBeenLastCalledWith(null)
    made[0]!.finish()
    expect(props.onZoom).toHaveBeenLastCalledWith({ share: 0.5, atMin: true, atMax: false })
  })

  it('reports a picture that would not open, whether one layer failed or all of them', async () => {
    made.hold = true
    const props = base()
    render(<ZoomViewer {...props} />)
    await vi.waitFor(() => expect(made[0]!.opened).toHaveLength(1))
    made[0]!.finish(0)
    expect(props.onOpenError).toHaveBeenCalledTimes(1)
    made[0]!.fire('open-failed')
    expect(props.onOpenError).toHaveBeenCalledTimes(2)
  })

  it('opens the same addresses again after a failure', async () => {
    const { props, rerender } = await show()
    made[0]!.fire('open-failed')
    rerender(<ZoomViewer {...props} annotated={{ preview: '/a', tiles: { ...tiles } }} />)
    await vi.waitFor(() => expect(made[0]!.opened).toHaveLength(2))
  })

  it('pans by a quarter of what is in view', async () => {
    const handle = { current: null as import('./ZoomViewer').ZoomViewerHandle | null }
    await show({ ref: handle })
    handle.current!.pan(1, 0)
    handle.current!.pan(0, -1)
    expect(made[0]!.panned).toEqual([
      { x: 0.1, y: 0 },
      { x: 0, y: -0.05 },
    ])
  })

  describe('a double-click', () => {
    /** One double-click at (300, 200) with the zoom at `zoom`; the event OpenSeadragon raised. */
    async function doubleClickAt(zoom: number) {
      await show()
      const viewer = made[0]!
      viewer.viewport.goHome.mockClear() // opening fits the picture
      viewer.zoom = zoom
      const event = { position: { x: 300, y: 200 }, preventDefaultAction: false }
      viewer.fire('canvas-double-click', event)
      return { viewer, event }
    }

    it('on the whole picture goes halfway to its own pixels, towards the point', async () => {
      const { viewer, event } = await doubleClickAt(1)
      expect(viewer.viewport.zoomTo).toHaveBeenCalledExactlyOnceWith(expect.closeTo(Math.SQRT2, 6), { x: 0.3, y: 0.2 })
      expect(viewer.viewport.goHome).not.toHaveBeenCalled()
      expect(event.preventDefaultAction).toBe(true)
    })

    it('anywhere in between goes to its own pixels, towards the point', async () => {
      const { viewer, event } = await doubleClickAt(Math.SQRT2)
      expect(viewer.viewport.zoomTo).toHaveBeenCalledExactlyOnceWith(2, { x: 0.3, y: 0.2 })
      expect(event.preventDefaultAction).toBe(true)
    })

    it('at its own pixels goes back to the whole picture', async () => {
      const { viewer, event } = await doubleClickAt(2)
      expect(viewer.viewport.goHome).toHaveBeenCalledOnce()
      expect(viewer.viewport.zoomTo).not.toHaveBeenCalled()
      expect(event.preventDefaultAction).toBe(true)
    })
  })
})
