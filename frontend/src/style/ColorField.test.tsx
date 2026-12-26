// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ColorField from './ColorField'
import { cancellingCanvas as canvas } from './testCanvas'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/** jsdom measures everything as 0x0, so the open-time measurement has to be fed by hand: the
 *  wrapper (`.color-field`) is the swatch's row, the popover (`.popover`) is what ColorField
 *  measures once it is rendered (here 248 × 232, the overrides-mode size), and everything else —
 *  the bound ColorField falls back to, `document.documentElement` — is the container. */
function mockRects(wrap: { left: number; bottom: number }, bound: { right: number; bottom: number }) {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const r = this.classList.contains('color-field')
      ? { left: wrap.left, right: wrap.left + 120, top: wrap.bottom - 30, bottom: wrap.bottom }
      : this.classList.contains('popover')
        ? { left: 0, right: 248, top: 0, bottom: 232 }
        : { left: 0, right: bound.right, top: 0, bottom: bound.bottom }
    return { ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON: () => r } as DOMRect
  })
}

function mount(over: Partial<Parameters<typeof ColorField>[0]> = {}) {
  const onChange = vi.fn()
  const onCommit = vi.fn()
  const onClear = vi.fn()
  const field = (props: Partial<Parameters<typeof ColorField>[0]>) => (
    <ColorField
      label="Text colour"
      value="#ffffff"
      fallback="#000000"
      allowDefault={false}
      onChange={onChange}
      onCommit={onCommit}
      onClear={onClear}
      {...props}
    />
  )
  const { rerender } = render(field(over))
  const swatch = screen.getByRole('button', { name: /Text colour/ })
  return {
    onChange,
    onCommit,
    onClear,
    swatch,
    open: () => fireEvent.click(swatch),
    dialog: () => screen.queryByRole('dialog'),
    rerender: (props: Partial<Parameters<typeof ColorField>[0]>) => rerender(field(props)),
  }
}

describe('ColorField commits exactly once per close', () => {
  it('Escape', () => {
    const f = mount()
    f.open()
    expect(f.dialog()).not.toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(f.dialog()).toBeNull()
    expect(f.onCommit).toHaveBeenCalledTimes(1)
    expect(f.onCommit).toHaveBeenCalledWith()
  })
  it('click away, even when focus was inside the popover (mousedown then blur)', () => {
    const f = mount()
    f.open()
    const hex = screen.getByRole('dialog').querySelector('input')!
    hex.focus()
    // Both events must share one outer act(): a separate act() per fireEvent flushes and
    // unmounts the popover after the mousedown alone, so the blur would land on an already
    // detached node and the test could never see a double commit even with the openRef guard
    // stripped. One act() defers the re-render so both native handlers run against the still-
    // mounted popover, reproducing the real single-gesture race the guard defends against.
    act(() => {
      fireEvent.mouseDown(document.body)
      fireEvent.blur(hex, { relatedTarget: document.body })
    })
    expect(f.dialog()).toBeNull()
    expect(f.onCommit).toHaveBeenCalledTimes(1)
  })
  // A finger on the editor canvas never becomes a mousedown: every touchstart there is cancelled,
  // so the browser sends no compatibility mouse events (SPEC § 6.5) and the touch itself has to
  // close the picker. Anywhere else a tap is followed by its mousedown as usual, and a touch that
  // turns out to be a scroll must leave the picker alone.
  it('a touch on the editor canvas', () => {
    const f = mount()
    f.open()
    fireEvent.touchStart(canvas())
    expect(f.dialog()).toBeNull()
    expect(f.onCommit).toHaveBeenCalledTimes(1)
  })
  it('a touch on the canvas followed by a mousedown still commits once', () => {
    const f = mount()
    f.open()
    const el = canvas()
    act(() => {
      fireEvent.touchStart(el)
      fireEvent.mouseDown(el)
    })
    expect(f.dialog()).toBeNull()
    expect(f.onCommit).toHaveBeenCalledTimes(1)
  })
  // The label toolbar, and so its picker, is drawn inside the canvas element, over the stage.
  it('a touch inside the picker of a field that sits over the canvas leaves it open', () => {
    const host = document.createElement('div')
    host.className = 'editor-canvas'
    document.body.append(host)
    const onCommit = vi.fn()
    render(<ColorField label="Text colour" value="#ffffff" fallback="#000000" onChange={vi.fn()} onCommit={onCommit} />, {
      container: host,
    })
    fireEvent.click(screen.getByRole('button', { name: /Text colour/ }))
    const finger = { identifier: 1, pageX: 10, pageY: 10, clientX: 10, clientY: 10 }
    const surface = screen.getByRole('dialog').querySelector('.react-colorful__interactive')!
    fireEvent.touchStart(surface, { touches: [finger], changedTouches: [finger] })
    fireEvent.touchEnd(surface, { touches: [], changedTouches: [finger] })
    fireEvent.touchStart(screen.getByRole('dialog').querySelector('input')!)
    expect(screen.queryByRole('dialog')).not.toBeNull()
    expect(onCommit).not.toHaveBeenCalled()
  })
  it('a touch elsewhere (the start of a scroll) leaves it open', () => {
    const f = mount()
    f.open()
    fireEvent.touchStart(document.body)
    expect(f.dialog()).not.toBeNull()
    expect(f.onCommit).not.toHaveBeenCalled()
  })
  it('a touch inside the picker leaves it open', () => {
    const f = mount()
    f.open()
    // react-colorful reads the finger's position, so the event carries one.
    const finger = { identifier: 1, pageX: 10, pageY: 10, clientX: 10, clientY: 10 }
    const surface = screen.getByRole('dialog').querySelector('.react-colorful__interactive')!
    fireEvent.touchStart(surface, { touches: [finger], changedTouches: [finger] })
    fireEvent.touchEnd(surface, { touches: [], changedTouches: [finger] })
    expect(f.dialog()).not.toBeNull()
    expect(f.onCommit).not.toHaveBeenCalled()
  })
  it('the swatch toggled shut', () => {
    const f = mount()
    f.open()
    fireEvent.click(f.swatch)
    expect(f.dialog()).toBeNull()
    expect(f.onCommit).toHaveBeenCalledTimes(1)
  })
  it('a picker drag then click away commits once, after the last onChange', () => {
    const f = mount()
    f.open()
    const surface = screen.getByRole('dialog').querySelector('.react-colorful__interactive')!
    fireEvent.mouseDown(surface, { clientX: 10, clientY: 10 })
    fireEvent.mouseMove(document, { clientX: 20, clientY: 20 })
    fireEvent.mouseUp(document)
    expect(f.onChange).toHaveBeenCalled()
    expect(f.onCommit).not.toHaveBeenCalled()
    fireEvent.mouseDown(document.body)
    expect(f.onCommit).toHaveBeenCalledTimes(1)
    expect(f.onChange.mock.invocationCallOrder.at(-1)!).toBeLessThan(f.onCommit.mock.invocationCallOrder[0]!)
  })
})

describe('ColorField typed hex', () => {
  it('commits its own normalised value at once and keeps the popover open', () => {
    const f = mount()
    f.open()
    const hex = screen.getByRole('dialog').querySelector('input')!
    fireEvent.change(hex, { target: { value: 'ff8800' } })
    expect(f.onChange).toHaveBeenLastCalledWith('#ff8800')
    expect(f.onCommit).toHaveBeenCalledTimes(1)
    expect(f.onCommit).toHaveBeenLastCalledWith('#ff8800')
    expect(f.dialog()).not.toBeNull()
  })

  /** The field as its callers hold it: the value follows `onChange`, the way a draft does, so the
   *  hex input is fed back whatever the field reported. `mount` pins the value and cannot show
   *  what that feedback does to a hex still being typed. */
  function mountHeld(over: Partial<Parameters<typeof ColorField>[0]> = {}) {
    const onCommit = vi.fn()
    const onClear = vi.fn()
    const seen: string[] = []
    function Held() {
      const [value, setValue] = useState('#ffffff')
      return (
        <ColorField
          label="Text colour"
          value={value}
          fallback="#000000"
          allowDefault={false}
          onChange={(hex) => {
            seen.push(hex)
            setValue(hex)
          }}
          onCommit={onCommit}
          onClear={onClear}
          {...over}
        />
      )
    }
    render(<Held />)
    const swatch = screen.getByRole('button', { name: /Text colour/ })
    fireEvent.click(swatch)
    const hex = screen.getByRole('dialog').querySelector('input')!
    return { onCommit, onClear, seen, swatch, hex, type: (text: string) => fireEvent.change(hex, { target: { value: text } }) }
  }

  it('typed one key at a time, commits once: when the sixth digit lands (#274)', () => {
    const f = mountHeld()
    for (const text of ['#f', '#ff', '#ff8']) f.type(text)
    // Three digits are a colour too (#ffff88), but taking it here would be an undo entry for a
    // colour nobody asked for, and would rewrite the field under the cursor.
    expect(f.hex.value).toBe('#ff8')
    expect(f.onCommit).not.toHaveBeenCalled()
    expect(f.seen).toEqual([])
    for (const text of ['#ff88', '#ff880', '#ff8800']) f.type(text)
    expect(f.onCommit.mock.calls).toEqual([['#ff8800']])
    expect(f.seen).toEqual(['#ff8800'])
  })

  it('Enter takes a three-digit hex, expanded, and keeps the picker open', () => {
    const f = mountHeld()
    f.type('#ff8')
    fireEvent.keyDown(f.hex, { key: 'Enter' })
    expect(f.seen).toEqual(['#ffff88'])
    expect(f.onCommit.mock.calls).toEqual([['#ffff88']])
    expect(f.hex.value).toBe('#ffff88')
    expect(screen.queryByRole('dialog')).not.toBeNull()
  })

  // What the field shows while three digits stand in it (#274). A person's typing arrives as
  // `input` events, which is what the field listens to for this.
  const typeIn = (hex: HTMLInputElement, text: string) => fireEvent.input(hex, { target: { value: text } })
  const pendingChip = () => document.querySelector<HTMLElement>('.hex-pending .swatch-chip')

  it('three digits show the colour they would become before anything is stored (#274)', () => {
    const f = mountHeld()
    typeIn(f.hex, '#ff')
    expect(pendingChip()).toBeNull()
    typeIn(f.hex, '#ff8')
    expect(pendingChip()!.style.background).toBe('rgb(255, 255, 136)')
    const said = screen.getByText('Three digits: #FFFF88 on Enter or when the picker closes')
    expect(said.closest('.hex-pending')!.id).toBe(f.hex.getAttribute('aria-describedby'))
    // Shown, not taken.
    expect(f.onCommit).not.toHaveBeenCalled()
    expect(f.seen).toEqual([])
    // A fourth digit: on the way to six, and no longer a colour of its own.
    typeIn(f.hex, '#ff88')
    expect(pendingChip()).toBeNull()
    expect(f.hex.hasAttribute('aria-describedby')).toBe(false)
  })

  it('the three-digit preview goes once the digits are taken, or a pick replaces them', () => {
    const f = mountHeld()
    typeIn(f.hex, '#ff8')
    fireEvent.keyDown(f.hex, { key: 'Enter' })
    expect(f.hex.value).toBe('#ffff88')
    expect(pendingChip()).toBeNull()

    typeIn(f.hex, '#0af')
    expect(pendingChip()).not.toBeNull()
    const surface = screen.getByRole('dialog').querySelector('.react-colorful__interactive')!
    fireEvent.mouseDown(surface, { clientX: 10, clientY: 10 })
    fireEvent.mouseMove(document, { clientX: 20, clientY: 20 })
    fireEvent.mouseUp(document)
    expect(pendingChip()).toBeNull()

    // Closed and opened again: nothing left over from the last visit.
    typeIn(f.hex, '#0af')
    fireEvent.click(f.swatch)
    fireEvent.click(f.swatch)
    expect(pendingChip()).toBeNull()
  })

  // Each route out reads the three digits from the input before the popover goes, and the routes
  // differ in what runs first (a blur passes through the hex input's own handler on the way).
  it.each([
    ['Escape', () => void fireEvent.keyDown(document, { key: 'Escape' })],
    ['a press elsewhere', () => void fireEvent.mouseDown(document.body)],
    ['the swatch toggled shut', (f: ReturnType<typeof mountHeld>) => void fireEvent.click(f.swatch)],
    ['tabbing out of the picker', (f: ReturnType<typeof mountHeld>) => void fireEvent.blur(f.hex, { relatedTarget: document.body })],
    [
      'a press elsewhere with the focus in the field (mousedown then blur)',
      (f: ReturnType<typeof mountHeld>) =>
        act(() => {
          f.hex.focus()
          fireEvent.mouseDown(document.body)
          fireEvent.blur(f.hex, { relatedTarget: document.body })
        }),
    ],
  ])('closing by %s takes a three-digit hex, expanded, as the one commit of that close', (_route, close) => {
    const f = mountHeld()
    f.type('#ff8')
    close(f)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(f.seen).toEqual(['#ffff88'])
    expect(f.onCommit.mock.calls).toEqual([['#ffff88']])
  })

  // The config page's colour fields sit inside its form, where the browser would take Enter in
  // any text field as "Save changes". fireEvent returns false when the default was prevented.
  it.each(['#ff8', '#ff88', '#ff8800'])('Enter in the hex field (%s) is spent there: it never submits a form around it', (text) => {
    const f = mountHeld()
    f.type(text)
    expect(fireEvent.keyDown(f.hex, { key: 'Enter' })).toBe(false)
    // Any other key is left alone: typing must still reach the field.
    expect(fireEvent.keyDown(f.hex, { key: 'a' })).toBe(true)
  })

  it('a hex left unfinished is not a colour: the close commits what the caller already has', () => {
    const f = mountHeld()
    for (const text of ['#ff8', '#ff88']) f.type(text)
    fireEvent.keyDown(f.hex, { key: 'Enter' })
    expect(f.onCommit).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(f.seen).toEqual([])
    expect(f.onCommit.mock.calls).toEqual([[]])
  })

  it('Use default over a typed three-digit hex clears, and the hex is not committed', () => {
    const f = mountHeld({ allowDefault: true })
    f.type('#ff8')
    fireEvent.click(screen.getByRole('button', { name: 'Use default' }))
    expect(f.seen).toEqual([''])
    expect(f.onClear).toHaveBeenCalledTimes(1)
    expect(f.onCommit).not.toHaveBeenCalled()
  })
})

describe('ColorField placement', () => {
  it('opens below and left-aligned when the container has room', () => {
    mockRects({ left: 10, bottom: 100 }, { right: 1000, bottom: 800 })
    const f = mount()
    f.open()
    expect(screen.getByRole('dialog').className).toBe('popover')
  })

  it('opens upwards when the popover would not fit below the container', () => {
    // 232 px of popover under a swatch row ending 40 px above the container's bottom edge: in the
    // editor's canvas, which clips its overflow, that popover would simply not be seen.
    mockRects({ left: 10, bottom: 760 }, { right: 1000, bottom: 800 })
    const f = mount()
    f.open()
    expect(screen.getByRole('dialog').className).toContain('popover-up')
    expect(screen.getByRole('dialog').className).not.toContain('popover-right')
  })

  it('opens upwards and right-aligned when neither edge has room', () => {
    mockRects({ left: 900, bottom: 760 }, { right: 1000, bottom: 800 })
    const f = mount()
    f.open()
    expect(screen.getByRole('dialog').className).toBe('popover popover-right popover-up')
  })

  it('takes the side with more room when the popover fits on neither (#104)', () => {
    // A 300 px tall container: 100 px above the swatch row, 170 px below. Neither holds 232 px.
    mockRects({ left: 10, bottom: 130 }, { right: 1000, bottom: 300 })
    const f = mount()
    f.open()
    expect(screen.getByRole('dialog').className).toBe('popover')
    cleanup()
    // Flipped: 170 px above, 100 px below.
    mockRects({ left: 10, bottom: 200 }, { right: 1000, bottom: 300 })
    const g = mount()
    g.open()
    expect(screen.getByRole('dialog').className).toBe('popover popover-up')
  })

  it('opens upwards when the room below is past the foot of the window (#351)', () => {
    // A tall config-page panel: 600 px of it below the swatch row, but the window ends 100 px
    // under the row, so a picker opened downwards would be out of sight until the page is scrolled.
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(700)
    mockRects({ left: 10, bottom: 600 }, { right: 1000, bottom: 1200 })
    const f = mount()
    f.open()
    expect(screen.getByRole('dialog').className).toBe('popover popover-up')
  })

  it('the Escape that closes the picker goes no further (#104)', () => {
    const f = mount()
    f.open()
    const reached = vi.fn()
    window.addEventListener('keydown', reached)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    window.removeEventListener('keydown', reached)
    expect(f.dialog()).toBeNull()
    expect(reached).not.toHaveBeenCalled()
    // Closed, the next Escape passes through to the editor.
    window.addEventListener('keydown', reached)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    window.removeEventListener('keydown', reached)
    expect(reached).toHaveBeenCalledTimes(1)
  })
})

describe('ColorField rendering', () => {
  it('values mode shows no default chip and no Use default button', () => {
    const f = mount()
    expect(screen.queryByText('default')).toBeNull()
    f.open()
    expect(screen.queryByRole('button', { name: 'Use default' })).toBeNull()
  })
  it('overrides mode shows the default chip for a blank value', () => {
    mount({ allowDefault: true, value: '' })
    expect(screen.getByText('default')).toBeTruthy()
  })
  it('overrides mode: Use default clears a real override', () => {
    // The button is disabled (nothing to clear) when the value is already blank, so this needs a
    // concrete override to click it — see ColorField.tsx `disabled={!value}` on "Use default".
    const f = mount({ allowDefault: true, value: '#112233' })
    f.open()
    expect(screen.queryByText('default')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Use default' }))
    expect(f.onChange).toHaveBeenCalledWith('')
    // onClear names the clear, which a bare onCommit() (a plain close) cannot — and it is the
    // only callback for this click: the close it triggers is silent, so a caller holding a picker
    // draft (LabelToolbar) cannot have it put back over the clear it just asked for.
    expect(f.onClear).toHaveBeenCalledTimes(1)
    expect(f.onCommit).not.toHaveBeenCalled()
  })
  it('mixed says "mixed" instead of "default" and leaves Use default clickable', () => {
    // The caller's selection holds several colours, so the blank value means "they differ" —
    // there is something to clear, unlike a blank that means "no override".
    const f = mount({ allowDefault: true, value: '', mixed: true })
    expect(screen.getByText('mixed')).toBeTruthy()
    expect(screen.queryByText('default')).toBeNull()
    f.open()
    const useDefault = screen.getByRole('button', { name: 'Use default' })
    expect(useDefault).toHaveProperty('disabled', false)
    fireEvent.click(useDefault)
    expect(f.onClear).toHaveBeenCalledTimes(1)
  })
  it('disabled disables the swatch', () => {
    const f = mount({ disabled: true })
    expect(f.swatch).toHaveProperty('disabled', true)
  })
})

describe('ColorField as a sheet', () => {
  it('opens a full-width sheet, not a placed popover', () => {
    mockRects({ left: 10, bottom: 100 }, { right: 300, bottom: 120 }) // would push a popover up and right
    const f = mount({ presentation: 'sheet' })
    f.open()
    const dialog = f.dialog()!
    expect(dialog.className).toBe('color-sheet')
    // The sheet is positioned by whoever hosts the field, so the field itself must not be the
    // containing block: the wrap says so with a class of its own.
    expect(dialog.closest('.color-field')!.classList.contains('color-field-sheet')).toBe(true)
    expect(dialog.querySelector('.react-colorful')).not.toBeNull()
    expect(dialog.querySelector('input')).not.toBeNull()
    expect(f.swatch.getAttribute('aria-expanded')).toBe('true')
  })

  it('tells its owner when it opens and when it closes, once each', () => {
    const onOpenChange = vi.fn()
    const f = mount({ presentation: 'sheet', onOpenChange })
    f.open()
    expect(onOpenChange.mock.calls).toEqual([[true]])
    const el = canvas()
    act(() => {
      fireEvent.touchStart(el)
      fireEvent.mouseDown(el)
    })
    expect(f.dialog()).toBeNull()
    expect(onOpenChange.mock.calls).toEqual([[true], [false]])
    expect(f.onCommit).toHaveBeenCalledTimes(1)
  })

  it('controlled: the owner can close it, and that close commits nothing', () => {
    const onOpenChange = vi.fn()
    const props = { presentation: 'sheet' as const, open: true, onOpenChange }
    const f = mount(props)
    expect(f.dialog()).not.toBeNull()
    f.rerender({ ...props, open: false })
    expect(f.dialog()).toBeNull()
    expect(f.onCommit).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    // Opened again by the swatch afterwards, the picker closes and commits as usual.
    f.rerender({ ...props, open: true })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onOpenChange.mock.calls).toEqual([[false]])
    expect(f.onCommit).toHaveBeenCalledTimes(1)
  })

  it('sheet: Use default clears and closes silently', () => {
    const onOpenChange = vi.fn()
    const f = mount({ presentation: 'sheet', allowDefault: true, value: '#123456', onOpenChange })
    f.open()
    fireEvent.click(screen.getByRole('button', { name: 'Use default' }))
    expect(f.dialog()).toBeNull()
    expect(f.onChange).toHaveBeenLastCalledWith('')
    expect(f.onClear).toHaveBeenCalledTimes(1)
    expect(f.onCommit).not.toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
  })

  it("hands its panel to the owner's ref for as long as it is open (#274)", () => {
    // What the docked bar measures to pan the selection clear of the sheet.
    const panelRef = createRef<HTMLDivElement>()
    const f = mount({ presentation: 'sheet', panelRef })
    expect(panelRef.current).toBeNull()
    f.open()
    expect(panelRef.current).toBe(f.dialog())
    expect(panelRef.current).not.toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(panelRef.current).toBeNull()
  })

  it('the popover presentation is the default and reports open and close too', () => {
    const onOpenChange = vi.fn()
    const f = mount({ onOpenChange })
    f.open()
    expect(f.dialog()!.className).toMatch(/^popover/)
    expect(onOpenChange.mock.calls).toEqual([[true]])
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onOpenChange.mock.calls).toEqual([[true], [false]])
  })
})
