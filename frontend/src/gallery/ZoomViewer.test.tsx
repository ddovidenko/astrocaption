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
}
interface FakeViewer {
  opened: { tileSource: unknown; opacity: number }[][]
  items: FakeItem[]
  destroyed: boolean
  fire(name: string): void
}
const made = vi.hoisted(() => [] as FakeViewer[])

vi.mock('openseadragon', () => ({
  default: () => {
    const handlers = new Map<string, ((event: object) => void)[]>()
    const viewer = {
      opened: [] as { tileSource: unknown; opacity: number }[][],
      items: [] as FakeItem[],
      destroyed: false,
      fire: (name: string) => (handlers.get(name) ?? []).forEach((fn) => fn({})),
      addHandler: (name: string, fn: (event: object) => void) =>
        void handlers.set(name, [...(handlers.get(name) ?? []), fn]),
      open(sources: { tileSource: unknown; opacity: number }[]) {
        viewer.opened.push(sources)
        viewer.items = sources.map((s) => ({ opacity: s.opacity, touched: false }))
        viewer.fire('open')
      },
      world: {
        getItemCount: () => viewer.items.length,
        getItemAt: (i: number) => {
          const item = viewer.items[i]!
          return {
            getOpacity: () => item.opacity,
            setOpacity: (o: number) => {
              item.opacity = o
              item.touched = true
            },
            viewportToImageZoom: (z: number) => z / 2,
            getContentSize: () => ({ x: 3000, y: 2250 }),
          }
        },
      },
      viewport: {
        goHome: vi.fn(),
        zoomBy: vi.fn(),
        zoomTo: vi.fn(),
        applyConstraints: vi.fn(),
        getZoom: () => 1,
        getMinZoom: () => 1,
        getMaxZoom: () => 2,
      },
      destroy: () => void (viewer.destroyed = true),
    }
    made.push(viewer)
    return viewer
  },
}))

afterEach(() => {
  cleanup()
  made.length = 0
})

const tiles: TileSet = { width: 3000, height: 2250, tile_size: 512, levels: 4, url: '/t/{level}/{col}_{row}?v=1' }
const plain = { preview: '/p', tiles: null }
const annotated = { preview: '/a', tiles }

/** Rendered and opened: the wrapper opens its pictures one frame after it mounts. */
async function show(over: Partial<Parameters<typeof ZoomViewer>[0]> = {}) {
  const props = { plain, annotated, width: 3000, labels: true, onZoom: vi.fn(), onTileError: vi.fn(), ...over }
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

  it('hides the annotated layers when labels go off and shows them again', async () => {
    const { props, rerender } = await show()
    rerender(<ZoomViewer {...props} labels={false} />)
    await vi.waitFor(() => expect(made[0]!.items.map((i) => i.opacity)).toEqual([1, 0, 0]))
    rerender(<ZoomViewer {...props} labels />)
    await vi.waitFor(() => expect(made[0]!.items.map((i) => i.opacity)).toEqual([1, 1, 1]))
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
    const props = { plain, annotated, width: 3000, labels: true, onZoom: vi.fn(), onTileError: vi.fn() }
    const { unmount } = render(<ZoomViewer {...props} />)
    unmount()
    await frame()
    expect(made[0]!.opened).toHaveLength(0)
  })

  it('destroys the viewer on unmount', async () => {
    const { unmount } = await show()
    unmount()
    expect(made[0]!.destroyed).toBe(true)
  })
})
