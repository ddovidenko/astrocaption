// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TileSet } from '../api'
import ZoomViewer from './ZoomViewer'

/** What the wrapper asks of OpenSeadragon, recorded. The real viewer needs a canvas, which
 *  jsdom has not got; the browser suite (e2e/viewer.spec.ts) runs the real one. */
interface FakeItem {
  /** What it was asked for with. */
  source: Source
  opacity: number
  touched: boolean
  getOpacity(): number
  setOpacity(o: number): void
  viewportToImageZoom(z: number): number
  getContentSize(): { x: number; y: number }
}
interface Source {
  tileSource: unknown
  /** Left out for a layer slid in under the others: it shows in full. */
  opacity?: number
  /** Where in the stack, counted from the bottom; on top when left out. */
  index?: number
  success?: (event: { item: FakeItem }) => void
  error?: (event: object) => void
}
interface FakeViewer {
  opened: Source[][]
  items: FakeItem[]
  /** Layers asked for over an open picture, and those of them not on the stage yet. */
  added: Source[]
  pending: Source[]
  /** The layers asked for over an open picture arrive, in the order asked. */
  arrive(): void
  /** One layer comes onto the stage. */
  place(source: Source): void
  /** The first of them will not load: the whole viewer hears of it, then the one who asked. */
  refuse(): void
  constrained: number
  destroyed: boolean
  panned: { x: number; y: number }[]
  /** Whether a drag may move the picture, each way. */
  panHorizontal?: boolean
  panVertical?: boolean
  /** Where the view stands, as a share of the picture's width; the whole picture is at 0, 0. */
  at: { x: number; y: number }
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
      added: [] as Source[],
      pending: [] as Source[],
      constrained: 0,
      destroyed: false,
      panned: [] as { x: number; y: number }[],
      at: { x: 0, y: 0 },
      zoom: 1,
      fire: (name: string, event: object = {}) => (handlers.get(name) ?? []).forEach((fn) => fn(event)),
      addHandler: (name: string, fn: (event: object) => void) =>
        void handlers.set(name, [...(handlers.get(name) ?? []), fn]),
      open(sources: Source[]) {
        viewer.opened.push(sources)
        viewer.items = []
        if (!made.hold) viewer.finish()
      },
      place(source: Source) {
        const item: FakeItem = {
          source,
          opacity: source.opacity ?? 1,
          touched: false,
          getOpacity: () => item.opacity,
          setOpacity: (o) => {
            item.opacity = o
            item.touched = true
          },
          viewportToImageZoom: (z) => z / 2,
          getContentSize: () => ({ x: 3000, y: 2250 }),
        }
        if (source.index === undefined) viewer.items.push(item)
        else viewer.items.splice(source.index, 0, item)
        source.success?.({ item })
      },
      finish(failing?: number) {
        viewer.opened.at(-1)!.forEach((source, i) => {
          if (i === failing) return viewer.fire('add-item-failed')
          viewer.place(source)
        })
        viewer.fire('open')
      },
      addTiledImage(source: Source) {
        viewer.added.push(source)
        viewer.pending.push(source)
        if (!made.hold) viewer.arrive()
      },
      arrive() {
        viewer.pending.splice(0).forEach((source) => viewer.place(source))
      },
      refuse() {
        const source = viewer.pending.shift()!
        const event = { message: 'Unable to load', source: source.tileSource }
        viewer.fire('add-item-failed', event)
        source.error?.(event)
      },
      world: {
        getItemCount: () => viewer.items.length,
        getItemAt: (i: number) => viewer.items[i]!,
        getIndexOfItem: (item: FakeItem) => viewer.items.indexOf(item),
        removeItem: (item: FakeItem) => void (viewer.items = viewer.items.filter((other) => other !== item)),
      },
      viewport: {
        goHome: vi.fn(),
        zoomBy: vi.fn(),
        zoomTo: vi.fn(),
        applyConstraints: () => void viewer.constrained++,
        panBy: (delta: { x: number; y: number }) => void viewer.panned.push(delta),
        getBounds: () => ({ ...viewer.at, width: 0.4, height: 0.2 }),
        getHomeBounds: () => ({ x: 0, y: 0, width: 1, height: 0.75 }),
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
  of: 'one',
  plain,
  annotated,
  width: 3000,
  labels: true,
  onZoom: vi.fn(),
  onTileError: vi.fn(),
  onOpenError: vi.fn(),
  onPlainError: vi.fn(),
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

  it('reports a failed tile, and whether it will be asked for again', async () => {
    const { props } = await show()
    made[0]!.fire('tile-load-failed', { tries: 1, maxReached: false })
    expect(props.onTileError).toHaveBeenLastCalledWith(false)
    // OpenSeadragon says the limit is reached here, and then asks once more.
    made[0]!.fire('tile-load-failed', { tries: 2, maxReached: true })
    expect(props.onTileError).toHaveBeenLastCalledWith(false)
    made[0]!.fire('tile-load-failed', { tries: 3, maxReached: true })
    expect(props.onTileError).toHaveBeenLastCalledWith(true)
    expect(props.onTileError).toHaveBeenCalledTimes(3)
  })

  it('says nothing of a tile whose layer has left the stage (its retries outlive it)', async () => {
    const { props, rerender } = await show()
    const viewer = made[0]!
    const old = viewer.items[1]!
    viewer.fire('tile-load-failed', { tiledImage: old, tries: 1 })
    expect(props.onTileError).toHaveBeenCalledTimes(1)
    const newer = { preview: '/a', tiles: { ...tiles, url: '/t/{level}/{col}_{row}?v=2' } }
    rerender(<ZoomViewer {...props} annotated={newer} />)
    await vi.waitFor(() => expect(viewer.items).not.toContain(old))
    viewer.fire('tile-load-failed', { tiledImage: old, tries: 3 })
    expect(props.onTileError).toHaveBeenCalledTimes(1)
    viewer.fire('tile-load-failed', { tiledImage: viewer.items[1], tries: 3 })
    expect(props.onTileError).toHaveBeenLastCalledWith(true)
  })

  it('does nothing when the same addresses are handed over again', async () => {
    const { props, rerender } = await show()
    rerender(<ZoomViewer {...props} annotated={{ preview: '/a', tiles: { ...tiles } }} />)
    await frame()
    expect(made[0]!.opened).toHaveLength(1)
    expect(made[0]!.added).toHaveLength(0)
  })

  // #342: the tiles arriving under an open picture, or a re-export, used to open it again,
  // fitted to the window. The visitor keeps the place: nothing is opened and nothing is fitted.
  describe('the same picture under new addresses', () => {
    const newer = { preview: '/a', tiles: { ...tiles, url: '/t/{level}/{col}_{row}?v=2' } }

    it('lays the new layers over the old ones, then takes the old ones away, and never fits or reopens', async () => {
      const handle = { current: null as import('./ZoomViewer').ZoomViewerHandle | null }
      const onZoom = vi.fn()
      const { props, rerender } = await show({ ref: handle, onZoom })
      const viewer = made[0]!
      const old = [...viewer.items]
      viewer.viewport.goHome.mockClear() // opening fits the picture
      onZoom.mockClear()
      made.hold = true
      rerender(<ZoomViewer {...props} ref={handle} annotated={newer} />)
      await vi.waitFor(() => expect(viewer.added).toHaveLength(3))
      expect(viewer.added.map((s) => s.tileSource)).toMatchObject([
        { type: 'image', url: '/p' },
        { type: 'image', url: '/a' },
        { maxLevel: 3 },
      ])
      // Still loading: the old layers are what is on the stage, and the picture still answers.
      expect(viewer.items).toEqual(old)
      handle.current!.zoomIn()
      expect(viewer.viewport.zoomBy).toHaveBeenCalledTimes(1)
      viewer.arrive()
      expect(viewer.items).toHaveLength(3)
      expect(viewer.items.some((item) => old.includes(item))).toBe(false)
      expect(viewer.opened).toHaveLength(1)
      expect(viewer.viewport.goHome).not.toHaveBeenCalled()
      expect(onZoom).not.toHaveBeenCalledWith(null)
      expect(made).toHaveLength(1)
    })

    it('brings a zoom further in than the new layers go back inside them', async () => {
      const { props, rerender } = await show()
      const before = made[0]!.constrained
      rerender(<ZoomViewer {...props} annotated={{ preview: '/a', tiles: null }} />)
      await vi.waitFor(() => expect(made[0]!.items).toHaveLength(2))
      expect(made[0]!.constrained).toBe(before + 1)
    })

    it('the Labels switch turned meanwhile is what the new layers show, and it goes on working', { timeout: 30_000 }, async () => {
      const { props, rerender } = await show()
      made.hold = true
      rerender(<ZoomViewer {...props} annotated={newer} />)
      await vi.waitFor(() => expect(made[0]!.added).toHaveLength(3))
      rerender(<ZoomViewer {...props} annotated={newer} labels={false} />)
      made[0]!.arrive()
      expect(made[0]!.items.map((i) => i.opacity)).toEqual([1, 0, 0])
      rerender(<ZoomViewer {...props} annotated={newer} labels />)
      await vi.waitFor(() => expect(made[0]!.items.map((i) => i.opacity)).toEqual([1, 1, 1]), { timeout: 10_000 })
    })

    it('addresses that change again before the first have loaded: the last ones are what stays', async () => {
      const { props, rerender } = await show()
      const viewer = made[0]!
      made.hold = true
      rerender(<ZoomViewer {...props} annotated={{ preview: '/a', tiles: null }} />)
      await vi.waitFor(() => expect(viewer.added).toHaveLength(2))
      rerender(<ZoomViewer {...props} annotated={newer} />)
      await vi.waitFor(() => expect(viewer.added).toHaveLength(5))
      viewer.arrive()
      // The stage holds the last three asked for, bottom to top, and nothing else.
      expect(viewer.items.map((item) => item.source)).toEqual(viewer.added.slice(2))
      expect(viewer.opened).toHaveLength(1)
    })

    it('a layer that will not load is reported, as when opening', async () => {
      const { props, rerender } = await show()
      made.hold = true
      rerender(<ZoomViewer {...props} annotated={newer} />)
      await vi.waitFor(() => expect(made[0]!.added).toHaveLength(3))
      made[0]!.fire('add-item-failed')
      expect(props.onOpenError).toHaveBeenCalledTimes(1)
    })

    it('another picture opens afresh, fitted, even at addresses that look alike', async () => {
      const { props, rerender } = await show()
      rerender(<ZoomViewer {...props} of="two" annotated={newer} />)
      await vi.waitFor(() => expect(made[0]!.opened).toHaveLength(2))
      expect(made[0]!.added).toHaveLength(0)
    })
  })

  // #342: the unlabelled picture lies wholly under the annotated one, so it is not fetched until
  // it is wanted. Then it is slid in underneath, and the labels leave once it is there.
  describe('without the unlabelled picture', () => {
    const wanted = { preview: '/p', tiles: { ...tiles, url: '/t/plain/{level}/{col}_{row}?v=1' } }

    it('opens the annotated layers alone', async () => {
      await show({ plain: null })
      expect(made[0]!.opened[0]?.map((s) => s.tileSource)).toMatchObject([{ type: 'image', url: '/a' }, { maxLevel: 3 }])
    })

    it('slides it in underneath when it is handed over, leaving the annotated layers alone', async () => {
      const onZoom = vi.fn()
      const { props, rerender } = await show({ plain: null, onZoom })
      const viewer = made[0]!
      const annotatedItems = [...viewer.items]
      viewer.viewport.goHome.mockClear()
      onZoom.mockClear()
      rerender(<ZoomViewer {...props} plain={wanted} />)
      await vi.waitFor(() => expect(viewer.items).toHaveLength(4))
      expect(viewer.items.slice(2)).toEqual(annotatedItems)
      expect(viewer.items.slice(0, 2).map((item) => item.source.tileSource)).toMatchObject([
        { type: 'image', url: '/p' },
        { maxLevel: 3 },
      ])
      expect(viewer.items.map((item) => item.opacity)).toEqual([1, 1, 1, 1])
      expect(viewer.opened).toHaveLength(1)
      expect(viewer.viewport.goHome).not.toHaveBeenCalled()
      expect(onZoom).not.toHaveBeenCalledWith(null)
    })

    it('keeps the labels until the picture under them is there, then fades them', { timeout: 30_000 }, async () => {
      const { props, rerender } = await show({ plain: null })
      const viewer = made[0]!
      made.hold = true
      rerender(<ZoomViewer {...props} plain={wanted} labels={false} />)
      await vi.waitFor(() => expect(viewer.added).toHaveLength(2))
      await frame()
      await frame()
      expect(viewer.items.map((item) => item.opacity)).toEqual([1, 1]) // nothing under them yet
      viewer.arrive()
      await vi.waitFor(() => expect(viewer.items.map((item) => item.opacity)).toEqual([1, 1, 0, 0]), { timeout: 10_000 })
    })

    it('labels turned on again before it arrived stay on', async () => {
      const { props, rerender } = await show({ plain: null })
      const viewer = made[0]!
      made.hold = true
      rerender(<ZoomViewer {...props} plain={wanted} labels={false} />)
      await vi.waitFor(() => expect(viewer.added).toHaveLength(2))
      rerender(<ZoomViewer {...props} plain={wanted} labels />)
      viewer.arrive()
      await frame()
      expect(viewer.items.map((item) => item.opacity)).toEqual([1, 1, 1, 1])
    })

    it('never hides the labels over nothing, whatever the switch says', async () => {
      await show({ plain: null, labels: false })
      expect(made[0]!.opened[0]?.map((s) => s.opacity)).toEqual([1, 1])
      expect(made[0]!.items.map((item) => item.opacity)).toEqual([1, 1])
    })

    describe('that will not load', () => {
      /** Asked for under an open picture, with Labels off, and not yet arrived. */
      async function asked() {
        const shown = await show({ plain: null })
        made.hold = true
        shown.rerender(<ZoomViewer {...shown.props} plain={wanted} labels={false} />)
        await vi.waitFor(() => expect(made[0]!.added).toHaveLength(2))
        return shown
      }

      it('is its own failure, not the picture failing to open, and the labels stay', async () => {
        const { props } = await asked()
        const viewer = made[0]!
        viewer.refuse()
        viewer.arrive()
        expect(props.onPlainError).toHaveBeenCalledTimes(1)
        expect(props.onOpenError).not.toHaveBeenCalled()
        await frame()
        await frame()
        expect(viewer.items.map((item) => item.source)).toEqual(viewer.opened[0]) // the half that came is gone
        expect(viewer.items.map((item) => item.opacity)).toEqual([1, 1])
      })

      it('takes away a layer that had arrived before the other failed, and says so once', async () => {
        const { props } = await asked()
        const viewer = made[0]!
        const [preview, pyramid] = viewer.pending
        viewer.pending = [pyramid!, preview!]
        viewer.pending.splice(0, 1).forEach((source) => viewer.place(source))
        expect(viewer.items).toHaveLength(3)
        viewer.refuse()
        expect(viewer.items.map((item) => item.source)).toEqual(viewer.opened[0])
        expect(props.onPlainError).toHaveBeenCalledTimes(1)
      })

      it('is asked for again when it is handed over again', async () => {
        const { props, rerender } = await asked()
        const viewer = made[0]!
        viewer.refuse()
        viewer.arrive()
        made.hold = false
        rerender(<ZoomViewer {...props} plain={null} labels />)
        rerender(<ZoomViewer {...props} plain={{ ...wanted }} labels={false} />)
        await vi.waitFor(() => expect(viewer.added).toHaveLength(4))
        await vi.waitFor(() => expect(viewer.items.map((item) => item.opacity)).toEqual([1, 1, 0, 0]), { timeout: 10_000 })
        expect(viewer.opened).toHaveLength(1)
        expect(props.onOpenError).not.toHaveBeenCalled()
      })

      it('under addresses that changed meanwhile is the picture failing, as it was before', async () => {
        const { props, rerender } = await asked()
        const viewer = made[0]!
        const newer = { preview: '/a', tiles: { ...tiles, url: '/t/{level}/{col}_{row}?v=2' } }
        rerender(<ZoomViewer {...props} plain={wanted} labels={false} annotated={newer} />)
        await vi.waitFor(() => expect(viewer.added).toHaveLength(6))
        viewer.refuse()
        expect(props.onPlainError).not.toHaveBeenCalled()
        expect(props.onOpenError).toHaveBeenCalledTimes(1)
      })

      it('says nothing once another picture has been asked for', async () => {
        const { props, rerender } = await asked()
        const viewer = made[0]!
        rerender(<ZoomViewer {...props} of="two" plain={null} labels={false} />)
        await vi.waitFor(() => expect(viewer.opened).toHaveLength(2))
        viewer.refuse()
        expect(props.onPlainError).not.toHaveBeenCalled()
        expect(props.onOpenError).not.toHaveBeenCalled()
      })
    })

    it('new annotated addresses arriving while it loads: one stack, the unlabelled picture at the bottom', async () => {
      const { props, rerender } = await show({ plain: null })
      const viewer = made[0]!
      made.hold = true
      rerender(<ZoomViewer {...props} plain={wanted} labels={false} />)
      await vi.waitFor(() => expect(viewer.added).toHaveLength(2))
      const newer = { preview: '/a', tiles: { ...tiles, url: '/t/{level}/{col}_{row}?v=2' } }
      rerender(<ZoomViewer {...props} plain={wanted} labels={false} annotated={newer} />)
      await vi.waitFor(() => expect(viewer.added).toHaveLength(6))
      viewer.arrive()
      expect(viewer.items.map((item) => item.source)).toEqual(viewer.added.slice(2))
      expect(viewer.items.map((item) => item.opacity)).toEqual([1, 1, 0, 0])
    })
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
  // The stage changes shape when the AI overview opens beside or under it (#385), or the
  // window is resized: a picture that was whole in it stays whole, a zoomed one stays put.
  it('a fitted picture is fitted again when the stage changes size; a zoomed one is left alone', async () => {
    await show()
    const viewer = made[0]!
    viewer.viewport.goHome.mockClear() // opening fits the picture
    viewer.fire('resize')
    // Not within the event: OpenSeadragon rescales the zoom right after raising it.
    expect(viewer.viewport.goHome).not.toHaveBeenCalled()
    await Promise.resolve()
    expect(viewer.viewport.goHome).toHaveBeenCalledExactlyOnceWith(true)
    viewer.viewport.goHome.mockClear()
    viewer.zoom = 1.6
    viewer.fire('animation')
    const before = viewer.constrained
    viewer.fire('resize')
    await Promise.resolve()
    expect(viewer.viewport.goHome).not.toHaveBeenCalled()
    // But never left smaller than the new stage allows: OpenSeadragon's rescale can do that.
    expect(viewer.constrained).toBe(before + 1)
  })

  it('a picture that is whole in the stage is not dragged about; a zoomed one is (#405)', async () => {
    await show()
    const viewer = made[0]!
    expect([viewer.panHorizontal, viewer.panVertical]).toEqual([false, false])
    viewer.zoom = 1.6
    viewer.fire('animation')
    expect([viewer.panHorizontal, viewer.panVertical]).toEqual([true, true])
    viewer.zoom = 1
    viewer.fire('animation')
    expect([viewer.panHorizontal, viewer.panVertical]).toEqual([false, false])
  })

  it('zoomed all the way out off to one side, the picture goes to the middle once it has come to rest', async () => {
    await show()
    const viewer = made[0]!
    viewer.viewport.goHome.mockClear()
    viewer.fire('animation-finish') // in the middle already
    expect(viewer.viewport.goHome).not.toHaveBeenCalled()
    viewer.at = { x: 0, y: -0.06 }
    viewer.fire('animation-finish')
    expect(viewer.viewport.goHome).toHaveBeenCalledExactlyOnceWith()
    viewer.viewport.goHome.mockClear()
    viewer.zoom = 1.6 // zoomed in, the view is wherever the visitor put it
    viewer.fire('animation')
    viewer.fire('animation-finish')
    expect(viewer.viewport.goHome).not.toHaveBeenCalled()
  })

  it('from the moment another picture is asked for, its zoom is unknown and the commands wait', async () => {
    const handle = { current: null as import('./ZoomViewer').ZoomViewerHandle | null }
    const { props, rerender } = await show({ ref: handle })
    const { viewport } = made[0]!
    expect(props.onZoom).toHaveBeenLastCalledWith({ share: 0.5, atMin: true, atMax: false })
    viewport.goHome.mockClear() // opening fits the picture
    made.hold = true
    const next = { preview: '/b', tiles: { ...tiles, url: '/u/{level}/{col}_{row}?v=1' } }
    rerender(<ZoomViewer {...props} ref={handle} of="two" annotated={next} />)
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

  it('pans a zoomed-in picture by a quarter of what is in view', async () => {
    const handle = { current: null as import('./ZoomViewer').ZoomViewerHandle | null }
    await show({ ref: handle })
    handle.current!.pan(1, 0) // whole in the stage: nowhere to go
    expect(made[0]!.panned).toEqual([])
    made[0]!.zoom = 1.6
    made[0]!.fire('animation')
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
