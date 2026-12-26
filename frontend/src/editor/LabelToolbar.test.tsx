// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCompactEditor } from './compact'
import LabelDock from './LabelDock'
import LabelToolbar from './LabelToolbar'
import { MAX_FONT_SIZE } from './metrics'
import { useEditor } from './store'
import { makeDoc } from './testDoc'
import { toScreen } from './view'

// `Reset position` runs the browser placer, which measures text on a real canvas — vitest has
// none, so the failing path is reached by making the module throw on demand.
const placer = vi.hoisted(() => ({ throws: false }))
vi.mock('./editing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./editing')>()
  return {
    ...actual,
    resetPositions: (...args: Parameters<typeof actual.resetPositions>) => {
      if (placer.throws) throw new Error('this browser could not open a canvas to measure text with')
      return actual.resetPositions(...args)
    },
  }
})

const box = { left: 1552, top: 970, right: 1700, bottom: 1000 }
const state = () => useEditor.getState()
const label = (id: number) => state().labels.get(id)!

beforeEach(() => {
  state().reset()
  state().load(makeDoc())
  state().setViewport(1000, 800)
  state().toggleObject(2, { x: 100, y: 100 })
  state().select(1)
})
afterEach(() => {
  cleanup()
  placer.throws = false
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const size = () => screen.getByLabelText('Font size') as HTMLInputElement

// The editor's two layouts of the per-label controls, switched as the canvas switches them, over
// a media query list whose `matches` the test flips as a resized window does.
function mountBothLayouts(compact: boolean) {
  const listeners = new Set<() => void>()
  const list = {
    matches: compact,
    addEventListener: (_type: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_type: string, fn: () => void) => listeners.delete(fn),
  }
  vi.stubGlobal('matchMedia', () => list)
  function Layouts() {
    return useCompactEditor() ? <LabelDock box={box} /> : <LabelToolbar box={box} />
  }
  render(<Layouts />)
  return (next: boolean) => {
    list.matches = next
    act(() => listeners.forEach((fn) => fn()))
  }
}

describe('LabelToolbar', () => {
  it('renders nothing without a selection', () => {
    state().select(null)
    const { container } = render(<LabelToolbar box={box} />)
    expect(container.querySelector('.label-toolbar')).toBeNull()
  })

  it('font size: blank means the global size; Enter commits; blank clears', () => {
    render(<LabelToolbar box={box} />)
    expect(size().value).toBe('')
    expect(size().placeholder).toBe('24')
    fireEvent.change(size(), { target: { value: '30' } })
    fireEvent.keyDown(size(), { key: 'Enter' })
    expect(label(1).font_size).toBe(30)
    expect(state().undo).toHaveLength(2) // toggleObject + this
    fireEvent.change(size(), { target: { value: '' } })
    fireEvent.blur(size())
    expect(label(1).font_size).toBeNull()
  })

  // #103: the min/max attributes do not stop a typed value, and a dropped edit said nothing.
  // The field now does what − / + do at the bounds: the typed number is rounded and clamped,
  // and the committed value shows in the field at once.
  it('a typed size out of range is clamped, and a fraction is rounded (#103)', () => {
    render(<LabelToolbar box={box} />)
    fireEvent.change(size(), { target: { value: '900' } })
    fireEvent.keyDown(size(), { key: 'Enter' })
    expect(label(1).font_size).toBe(500)
    expect(size().value).toBe('500')
    fireEvent.change(size(), { target: { value: '3' } })
    fireEvent.blur(size())
    expect(label(1).font_size).toBe(6)
    expect(size().value).toBe('6')
    fireEvent.change(size(), { target: { value: '12.5' } })
    fireEvent.blur(size())
    expect(label(1).font_size).toBe(13)
    expect(state().undo).toHaveLength(4) // toggleObject + three commits
  })

  it('a clamped size equal to the stored one records nothing', () => {
    state().updateLabels([1], { font_size: 500 })
    render(<LabelToolbar box={box} />)
    const entries = state().undo.length
    fireEvent.change(size(), { target: { value: '999' } })
    fireEvent.blur(size())
    expect(label(1).font_size).toBe(500)
    expect(state().undo).toHaveLength(entries)
  })

  it('− / + step every selected label from its effective size', () => {
    state().toggleSelect(2)
    render(<LabelToolbar box={box} />)
    fireEvent.click(screen.getByLabelText('Larger'))
    expect(label(1).font_size).toBe(25)
    expect(label(2).font_size).toBe(25)
    expect(state().undo).toHaveLength(2)
    fireEvent.click(screen.getByLabelText('Smaller'))
    fireEvent.click(screen.getByLabelText('Smaller'))
    expect(label(1).font_size).toBe(23)
  })

  // #144: the native spinner only moved the draft, which waits for Enter or blur, so the arrows
  // seemed dead. The spinner is hidden (− / + sit beside the field) and the arrow keys step instead,
  // as preview frames committed on the key's release, the way a wheel resize is.
  it('ArrowUp / ArrowDown step every selected label, one entry per press, instead of the native step', () => {
    state().updateLabels([1], { font_size: 40 })
    state().toggleSelect(2)
    render(<LabelToolbar box={box} />)
    const entries = state().undo.length
    expect(fireEvent.keyDown(size(), { key: 'ArrowUp' })).toBe(false) // default prevented
    fireEvent.keyUp(size(), { key: 'ArrowUp' })
    expect(label(1).font_size).toBe(41) // each from its own size, as − / + do
    expect(label(2).font_size).toBe(25)
    expect(state().undo).toHaveLength(entries + 1)
    fireEvent.keyDown(size(), { key: 'ArrowDown' })
    fireEvent.keyUp(size(), { key: 'ArrowDown' })
    expect(label(1).font_size).toBe(40)
    expect(state().undo).toHaveLength(entries + 2)
  })

  it('holding an arrow key is one change, committed when the key comes up', () => {
    render(<LabelToolbar box={box} />)
    const entries = state().undo.length
    fireEvent.keyDown(size(), { key: 'ArrowUp' })
    for (let i = 0; i < 9; i++) fireEvent.keyDown(size(), { key: 'ArrowUp', repeat: true })
    expect(label(1).font_size).toBe(34) // shown live
    expect(size().value).toBe('34')
    expect(state().undo).toHaveLength(entries) // nothing recorded while the key is down
    fireEvent.keyUp(size(), { key: 'ArrowUp' })
    expect(state().undo).toHaveLength(entries + 1)
    act(() => state().undoLast())
    expect(label(1).font_size).toBeNull()
  })

  it('a key held when the field loses focus is committed by the blur', () => {
    render(<LabelToolbar box={box} />)
    const entries = state().undo.length
    fireEvent.keyDown(size(), { key: 'ArrowUp' })
    fireEvent.keyDown(size(), { key: 'ArrowUp', repeat: true })
    fireEvent.blur(size())
    expect(label(1).font_size).toBe(26)
    expect(state().undo).toHaveLength(entries + 1)
  })

  it('an arrow steps from a typed but uncommitted size', () => {
    render(<LabelToolbar box={box} />)
    fireEvent.change(size(), { target: { value: '30' } })
    fireEvent.keyDown(size(), { key: 'ArrowUp' })
    fireEvent.keyUp(size(), { key: 'ArrowUp' })
    expect(label(1).font_size).toBe(31)
    expect(size().value).toBe('31')
  })

  // After arrow steps the focus is still in the field, where the editor's shortcuts leave keys to
  // the input; the field hands undo/redo to the editor's history unless a number is being typed.
  it('Ctrl+Z / Ctrl+Y in the field undo and redo the editor history when nothing is typed', () => {
    render(<LabelToolbar box={box} />)
    fireEvent.keyDown(size(), { key: 'ArrowUp' })
    fireEvent.keyUp(size(), { key: 'ArrowUp' })
    expect(label(1).font_size).toBe(25)
    expect(fireEvent.keyDown(size(), { key: 'z', ctrlKey: true })).toBe(false)
    expect(label(1).font_size).toBeNull()
    expect(size().value).toBe('')
    expect(fireEvent.keyDown(size(), { key: 'y', ctrlKey: true })).toBe(false)
    expect(label(1).font_size).toBe(25)
    fireEvent.keyDown(size(), { key: 'z', metaKey: true })
    fireEvent.keyDown(size(), { key: 'Z', metaKey: true, shiftKey: true })
    expect(label(1).font_size).toBe(25)
  })

  it('Ctrl+Z while a number is being typed is left to the field', () => {
    render(<LabelToolbar box={box} />)
    const entries = state().undo.length
    fireEvent.change(size(), { target: { value: '30' } })
    expect(fireEvent.keyDown(size(), { key: 'z', ctrlKey: true })).toBe(true) // native undo
    expect(state().undo).toHaveLength(entries)
    expect(label(1).font_size).toBeNull()
  })

  it('Ctrl+Z during a held arrow commits the run first, then undoes it', () => {
    render(<LabelToolbar box={box} />)
    const entries = state().undo.length
    fireEvent.keyDown(size(), { key: 'ArrowUp' })
    fireEvent.keyDown(size(), { key: 'ArrowUp', repeat: true })
    fireEvent.keyDown(size(), { key: 'z', ctrlKey: true })
    expect(label(1).font_size).toBeNull()
    expect(state().redo).toHaveLength(1)
    expect(state().undo).toHaveLength(entries)
  })

  it('an arrow at the bound records nothing', () => {
    state().updateLabels([1], { font_size: MAX_FONT_SIZE })
    render(<LabelToolbar box={box} />)
    const entries = state().undo.length
    fireEvent.keyDown(size(), { key: 'ArrowUp' })
    fireEvent.keyUp(size(), { key: 'ArrowUp' })
    expect(label(1).font_size).toBe(MAX_FONT_SIZE)
    expect(state().undo).toHaveLength(entries)
  })

  it('a blur with nothing typed leaves a mixed selection alone', () => {
    // The field is blank because the sizes differ, not because anyone cleared it: committing that
    // blank would wipe label 1's override on a stray focus.
    state().updateLabels([1], { font_size: 40 })
    state().toggleSelect(2)
    render(<LabelToolbar box={box} />)
    const entries = state().undo.length
    expect(size().value).toBe('')
    fireEvent.focus(size())
    fireEvent.blur(size())
    expect(label(1).font_size).toBe(40)
    expect(label(2).font_size).toBeNull()
    expect(state().undo).toHaveLength(entries)
  })

  it('a mixed selection shows a blank size and "mixed" selects', () => {
    state().updateLabels([1], { font_size: 40, leader: 'on' })
    state().toggleSelect(2)
    render(<LabelToolbar box={box} />)
    expect(size().value).toBe('')
    expect((screen.getByLabelText('Leader') as HTMLSelectElement).value).toBe('mixed')
    fireEvent.change(screen.getByLabelText('Leader'), { target: { value: 'off' } })
    expect(label(1).leader).toBe('off')
    expect(label(2).leader).toBe('off')
  })

  it('aliases and colour commit one entry each', () => {
    render(<LabelToolbar box={box} />)
    fireEvent.change(screen.getByLabelText('Aliases'), { target: { value: 'on' } })
    expect(label(1).show_aliases).toBe(true)
    fireEvent.change(screen.getByLabelText('Aliases'), { target: { value: 'inherit' } })
    expect(label(1).show_aliases).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Text colour/ }))
    fireEvent.change(screen.getByRole('dialog').querySelector('input')!, { target: { value: 'ff8800' } })
    expect(label(1).color).toBe('#ff8800')
    fireEvent.click(screen.getByRole('button', { name: 'Use default' }))
    expect(label(1).color).toBeNull()
  })

  it('a picker drag is a live draft; the close commits it once', () => {
    render(<LabelToolbar box={box} />)
    const swatch = () => screen.getByRole('button', { name: /Text colour/ })
    fireEvent.click(swatch())
    const surface = screen.getByRole('dialog').querySelector('.react-colorful__interactive')!
    fireEvent.mouseDown(surface, { clientX: 10, clientY: 10 })
    fireEvent.mouseMove(document, { clientX: 20, clientY: 20 })
    fireEvent.mouseUp(document)
    // The draft is on screen (the "default" chip is gone) but nothing is committed yet.
    expect(screen.queryByText('default')).toBeNull()
    expect(label(1).color).toBeNull()
    expect(state().undo).toHaveLength(1)
    fireEvent.mouseDown(document.body) // click away: one commit for the whole drag
    expect(label(1).color).toMatch(/^#[0-9a-f]{6}$/)
    expect(state().undo).toHaveLength(2)
    expect(swatch().textContent).toContain(label(1).color!.toUpperCase())
  })

  it('a size typed but not committed is kept when the window narrows to the docked bar (#274)', () => {
    const flip = mountBothLayouts(false)
    fireEvent.change(size(), { target: { value: '31' } })
    expect(label(1).font_size).toBeNull()
    flip(true)
    expect(document.querySelector('.label-dock')).not.toBeNull()
    expect(label(1).font_size).toBe(31)
    expect(size().value).toBe('31')
    expect(state().undo).toHaveLength(2) // toggleObject + the size, once
  })

  it('a colour picked but not committed is kept when the docked bar gives way to the strip (#274)', () => {
    const flip = mountBothLayouts(true)
    fireEvent.click(screen.getByRole('button', { name: /Text colour/ }))
    const surface = screen.getByRole('dialog').querySelector('.react-colorful__interactive')!
    fireEvent.mouseDown(surface, { clientX: 10, clientY: 10 })
    fireEvent.mouseMove(document, { clientX: 20, clientY: 20 })
    fireEvent.mouseUp(document)
    expect(label(1).color).toBeNull()
    flip(false)
    expect(document.querySelector('.label-toolbar')).not.toBeNull()
    expect(label(1).color).toMatch(/^#[0-9a-f]{6}$/)
    expect(state().undo).toHaveLength(2)
  })

  it('a name typed but not committed is kept when the docked bar gives way to the strip (#430)', () => {
    const flip = mountBothLayouts(true)
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.change(screen.getByLabelText('Rename'), { target: { value: 'Great Nebula' } })
    expect(label(1).text_override).toBeNull()
    flip(false)
    expect(document.querySelector('.label-toolbar')).not.toBeNull()
    expect(label(1).text_override).toBe('Great Nebula')
    expect(state().undo).toHaveLength(2) // toggleObject + the name, once
  })

  it('a layout that goes for any other reason commits nothing of its own', () => {
    mountBothLayouts(false)
    fireEvent.change(size(), { target: { value: '31' } })
    // The selection moves on: the strip's draft was for label 1 and is not stored on the way out.
    act(() => state().select(null))
    expect(label(1).font_size).toBeNull()
    cleanup()
    expect(label(1).font_size).toBeNull()
    expect(state().undo).toHaveLength(1)
  })

  it('"Use default" after a drag clears the override instead of committing the draft', () => {
    state().updateLabels([1], { color: '#123456' }) // something to clear
    render(<LabelToolbar box={box} />)
    const entries = state().undo.length
    fireEvent.click(screen.getByRole('button', { name: /Text colour/ }))
    const surface = screen.getByRole('dialog').querySelector('.react-colorful__interactive')!
    fireEvent.mouseDown(surface, { clientX: 10, clientY: 10 })
    fireEvent.mouseMove(document, { clientX: 20, clientY: 20 })
    fireEvent.mouseUp(document)
    // ColorField clears, then closes itself: the close's onCommit still closes over the drag's
    // draft, and must not put it back.
    fireEvent.click(screen.getByRole('button', { name: 'Use default' }))
    expect(label(1).color).toBeNull()
    expect(state().undo).toHaveLength(entries + 1)
  })

  it('a close with no drag commits nothing', () => {
    render(<LabelToolbar box={box} />)
    fireEvent.click(screen.getByRole('button', { name: /Text colour/ }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(label(1).color).toBeNull()
    expect(state().undo).toHaveLength(1)
  })

  it('a typed hex commits once, and closing after it records no second entry', () => {
    render(<LabelToolbar box={box} />)
    const swatch = () => screen.getByRole('button', { name: /Text colour/ })
    fireEvent.click(swatch())
    fireEvent.change(screen.getByRole('dialog').querySelector('input')!, { target: { value: 'ff8800' } })
    expect(label(1).color).toBe('#ff8800')
    expect(swatch().textContent).toContain('#FF8800')
    expect(state().undo).toHaveLength(2)
    fireEvent.keyDown(document, { key: 'Escape' }) // the draft went with the commit
    expect(state().undo).toHaveLength(2)
  })

  it('a hex typed one key at a time is one undo entry, and its three-digit prefix is never stored (#274)', () => {
    render(<LabelToolbar box={box} />)
    fireEvent.click(screen.getByRole('button', { name: /Text colour/ }))
    const hex = screen.getByRole('dialog').querySelector('input')!
    for (const text of ['#f', '#ff', '#ff8']) fireEvent.change(hex, { target: { value: text } })
    expect(label(1).color).toBeNull()
    expect(hex.value).toBe('#ff8')
    for (const text of ['#ff88', '#ff880', '#ff8800']) fireEvent.change(hex, { target: { value: text } })
    expect(label(1).color).toBe('#ff8800')
    expect(state().undo).toHaveLength(2) // toggleObject + the one colour
  })

  it('a three-digit hex is stored, expanded, when the picker closes: one undo entry', () => {
    render(<LabelToolbar box={box} />)
    fireEvent.click(screen.getByRole('button', { name: /Text colour/ }))
    fireEvent.change(screen.getByRole('dialog').querySelector('input')!, { target: { value: '#ff8' } })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(label(1).color).toBe('#ffff88')
    expect(state().undo).toHaveLength(2)
  })

  it('pin toggles the whole selection; reset unpins and moves; clear overrides clears', () => {
    state().moveLabel(1, 5, 5) // pinned now
    state().toggleSelect(2)
    render(<LabelToolbar box={box} />)
    const pin = screen.getByRole('button', { name: 'Pin (mixed)' })
    fireEvent.click(pin)
    expect(label(1).pinned && label(2).pinned).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Pinned' }))
    expect(label(1).pinned || label(2).pinned).toBe(false)

    state().updateLabels([1], { font_size: 40, color: '#123456', text_override: 'X', leader: 'on', show_aliases: false, pinned: true })
    fireEvent.click(screen.getByRole('button', { name: 'Clear overrides' }))
    expect(label(1)).toMatchObject({ font_size: null, color: null, text_override: null, leader: 'auto', show_aliases: null, pinned: true })
  })

  it('an undo of a committed size clears the draft with it', () => {
    render(<LabelToolbar box={box} />)
    fireEvent.change(size(), { target: { value: '30' } })
    fireEvent.keyDown(size(), { key: 'Enter' })
    expect(label(1).font_size).toBe(30)
    act(() => state().undoLast())
    const entries = state().undo.length
    expect(label(1).font_size).toBeNull()
    expect(size().value).toBe('') // not the 30 that was just undone
    fireEvent.blur(size())
    expect(label(1).font_size).toBeNull()
    expect(state().undo).toHaveLength(entries)
  })

  it('− / + drop a draft typed against a blank field', () => {
    state().updateLabels([1], { font_size: 40 })
    state().toggleSelect(2)
    render(<LabelToolbar box={box} />)
    fireEvent.change(size(), { target: { value: '99' } })
    fireEvent.click(screen.getByLabelText('Larger'))
    expect(label(1).font_size).toBe(41)
    expect(label(2).font_size).toBe(25)
    expect(size().value).toBe('') // still mixed: the 99 went with the step
  })

  it('+ at the maximum records nothing', () => {
    state().updateLabels([1], { font_size: 500 })
    render(<LabelToolbar box={box} />)
    const entries = state().undo.length
    fireEvent.click(screen.getByLabelText('Larger'))
    expect(label(1).font_size).toBe(500)
    expect(state().undo).toHaveLength(entries)
  })

  it('sits above the box, and below it when there is no room above', () => {
    const { container } = render(<LabelToolbar box={box} />)
    const el = container.querySelector('.label-toolbar') as HTMLElement
    const at = toScreen(state().view, box.left, box.top)
    // jsdom measures every element as 0x0, so the toolbar's own height drops out of `top`.
    expect(parseFloat(el.style.left)).toBeCloseTo(at.x, 3)
    expect(parseFloat(el.style.top)).toBeCloseTo(at.y - 8, 3)
    cleanup()

    // Against the top edge (world y 0 at screen y 0) there is no room above: it flips below.
    state().setView({ scale: 1, x: 0, y: 0 })
    const top = { left: 100, top: 0, right: 200, bottom: 30 }
    const flipped = render(<LabelToolbar box={top} />).container.querySelector('.label-toolbar') as HTMLElement
    expect(parseFloat(flipped.style.left)).toBeCloseTo(100, 3)
    expect(parseFloat(flipped.style.top)).toBeCloseTo(38, 3) // bottom 30 + the 8 px margin
  })

  it('a Reset position that throws reports it and changes nothing', () => {
    placer.throws = true
    const onError = vi.fn()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<LabelToolbar box={box} onError={onError} />)
    const before = state().labels
    fireEvent.click(screen.getByRole('button', { name: 'Reset position' }))
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith('The labels could not be placed again; nothing was moved.')
    expect(state().labels).toBe(before)
    expect(logged).toHaveBeenCalledTimes(1)
  })

  it('an unparseable number (badInput) is ignored instead of read as a clear', () => {
    state().updateLabels([1], { font_size: 40 })
    render(<LabelToolbar box={box} />)
    expect(size().value).toBe('40')
    // Chromium hands over an empty string with `validity.badInput` set for 'e' or a lone '-'.
    Object.defineProperty(size(), 'validity', { value: { badInput: true }, configurable: true })
    fireEvent.change(size(), { target: { value: '' } })
    expect(size().value).toBe('40')
    fireEvent.blur(size())
    expect(label(1).font_size).toBe(40)
  })

  it('a mixed colour says so, and "Use default" clears the whole selection at once', () => {
    state().updateLabels([1], { color: '#112233' })
    state().updateLabels([2], { color: '#445566' })
    state().toggleSelect(2)
    render(<LabelToolbar box={box} />)
    const swatch = screen.getByRole('button', { name: /Text colour/ })
    expect(swatch.textContent).toContain('mixed')
    expect(swatch.textContent).not.toContain('default')
    fireEvent.click(swatch)
    const entries = state().undo.length
    fireEvent.click(screen.getByRole('button', { name: 'Use default' }))
    expect(label(1).color).toBeNull()
    expect(label(2).color).toBeNull()
    expect(state().undo).toHaveLength(entries + 1)
  })

  it('is disabled while a solve is running', () => {
    state().load({ ...makeDoc(), image: { ...makeDoc().image, solve_status: 'solving' } })
    state().select(1)
    const { container } = render(<LabelToolbar box={box} />)
    expect(container.querySelector('.label-toolbar')).toBeNull()
  })
})
