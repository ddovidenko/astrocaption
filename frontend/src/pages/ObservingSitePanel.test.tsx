// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ObservingSitePanel, { LOCATE_GIVE_UP_MS, type SiteValues } from './ObservingSitePanel'

const blank: SiteValues = { latitude: '', longitude: '', minAltitude: '30', minMinutes: '30' }

type Ok = (position: { coords: { latitude: number; longitude: number } }) => void
type Fail = (error: { code: number }) => void

/** A browser whose geolocation answers as `answer` says, at once. */
function stubGeolocation(answer: (ok: Ok, fail: Fail) => void) {
  const getCurrentPosition = vi.fn((ok: Ok, fail: Fail) => answer(ok, fail))
  vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition } })
  return getCurrentPosition
}

function mount(values: Partial<SiteValues> = {}, busy = false) {
  const onChange = vi.fn()
  render(<ObservingSitePanel values={{ ...blank, ...values }} onChange={onChange} onLate={vi.fn()} busy={busy} />)
  return {
    onChange,
    latitude: screen.getByLabelText(/^Latitude/) as HTMLInputElement,
    longitude: screen.getByLabelText(/^Longitude/) as HTMLInputElement,
    altitude: screen.getByLabelText(/^Minimum altitude/) as HTMLInputElement,
    minutes: screen.getByLabelText(/^Minimum time above it/) as HTMLInputElement,
    locate: screen.getByRole('button', { name: "Use this device's location" }) as HTMLButtonElement,
    clear: screen.getByRole('button', { name: 'Clear' }) as HTMLButtonElement,
  }
}

/** What the line beside the buttons says; it is announced politely, and is not a status region. */
const message = () => {
  const line = document.querySelector('.site-message')!
  expect(line.getAttribute('aria-live')).toBe('polite')
  expect(line.getAttribute('role')).toBeNull()
  return line.textContent
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ObservingSitePanel (#444)', () => {
  it('says what it is for and that visitors never see it', () => {
    mount()
    expect(screen.getByRole('heading', { name: 'Observing site' })).toBeTruthy()
    expect(screen.getByText(/Visitors never see any of it\./)).toBeTruthy()
  })

  it('shows the values it is given, with the limits the server checks', () => {
    const { latitude, longitude, altitude, minutes } = mount({ latitude: '0', longitude: '-122.33', minAltitude: '70', minMinutes: '60' })
    expect([latitude.value, longitude.value, altitude.value, minutes.value]).toEqual(['0', '-122.33', '70', '60'])
    expect([latitude.min, latitude.max, latitude.step]).toEqual(['-90', '90', 'any'])
    expect([longitude.min, longitude.max, longitude.step]).toEqual(['-180', '180', 'any'])
    expect([altitude.min, altitude.max, altitude.step]).toEqual(['0', '89', '1'])
    expect([minutes.min, minutes.max, minutes.step]).toEqual(['1', '720', '1'])
  })

  it('passes on what is typed', () => {
    const { onChange, latitude, minutes } = mount()
    fireEvent.change(latitude, { target: { value: '47.4' } })
    fireEvent.change(minutes, { target: { value: '45' } })
    expect(onChange.mock.calls).toEqual([
      ['latitude', '47.4'],
      ['minMinutes', '45'],
    ])
  })

  it('fills both coordinates, rounded to two decimals, from the device', () => {
    const asked = stubGeolocation((ok) => ok({ coords: { latitude: 47.37689, longitude: 8.54169 } }))
    const { onChange, locate } = mount()
    fireEvent.click(locate)
    expect(asked).toHaveBeenCalledOnce()
    expect(onChange.mock.calls).toEqual([
      ['latitude', '47.38'],
      ['longitude', '8.54'],
    ])
    expect(message()).toBe('')
  })

  it('fills a coordinate of 0 as "0.00"', () => {
    stubGeolocation((ok) => ok({ coords: { latitude: 0, longitude: -0.001 } }))
    const { onChange, locate } = mount()
    fireEvent.click(locate)
    expect(onChange.mock.calls).toEqual([
      ['latitude', '0.00'],
      ['longitude', '0.00'],
    ])
  })

  it('waits as "Locating…" until the device answers', () => {
    let answer: Ok = () => {}
    stubGeolocation((ok) => void (answer = ok))
    const { locate, onChange } = mount()
    fireEvent.click(locate)
    expect(locate.textContent).toBe('Locating…')
    expect(locate.getAttribute('aria-disabled')).toBe('true')
    answer({ coords: { latitude: 1, longitude: 2 } })
    expect(onChange).toHaveBeenCalledTimes(2)
  })

  it('says so and changes nothing when the browser has no geolocation', () => {
    vi.stubGlobal('navigator', { ...navigator, geolocation: undefined })
    const { onChange, locate } = mount()
    fireEvent.click(locate)
    expect(message()).toBe('This browser does not offer a location here.')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('says so and changes nothing when the owner refuses', () => {
    stubGeolocation((_ok, fail) => fail({ code: 1 }))
    const { onChange, locate } = mount()
    fireEvent.click(locate)
    expect(message()).toBe('Location access was refused. Enter the coordinates by hand.')
    expect(onChange).not.toHaveBeenCalled()
    expect(locate.getAttribute('aria-disabled')).toBe('false')
  })

  it('says so and changes nothing on any other failure', () => {
    stubGeolocation((_ok, fail) => fail({ code: 3 }))
    const { onChange, locate } = mount()
    fireEvent.click(locate)
    expect(message()).toBe('Could not get a location. Enter the coordinates by hand.')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('drops an old message once the device answers', () => {
    let refuse = true
    stubGeolocation((ok, fail) => (refuse ? fail({ code: 1 }) : ok({ coords: { latitude: 1, longitude: 2 } })))
    const { locate } = mount()
    fireEvent.click(locate)
    refuse = false
    fireEvent.click(locate)
    expect(message()).toBe('')
  })

  it.each(['latitude', 'longitude'] as const)('drops an old message once the %s is typed by hand (#459)', (field) => {
    stubGeolocation((_ok, fail) => fail({ code: 1 }))
    const fields = mount()
    fireEvent.click(fields.locate)
    expect(message()).not.toBe('')
    fireEvent.change(fields[field], { target: { value: '12' } })
    expect(message()).toBe('')
    expect(fields.onChange).toHaveBeenCalledWith(field, '12')
  })

  it('drops an old message on Clear, and keeps it while the rule is edited (#459)', () => {
    stubGeolocation((_ok, fail) => fail({ code: 3 }))
    const { locate, clear, altitude } = mount({ latitude: '1', longitude: '2' })
    fireEvent.click(locate)
    fireEvent.change(altitude, { target: { value: '40' } })
    expect(message()).toBe('Could not get a location. Enter the coordinates by hand.')
    fireEvent.click(clear)
    expect(message()).toBe('')
  })

  it('requires the other coordinate once one is typed', () => {
    const half = mount({ latitude: '47', longitude: '' })
    expect([half.latitude.required, half.longitude.required]).toEqual([true, true])
    cleanup()
    const none = mount()
    expect([none.latitude.required, none.longitude.required]).toEqual([false, false])
    cleanup()
    const zero = mount({ latitude: '', longitude: '0' })
    expect([zero.latitude.required, zero.longitude.required]).toEqual([true, true])
  })

  it('Clear blanks both coordinates and is unavailable when both are blank', () => {
    expect(mount().clear.getAttribute('aria-disabled')).toBe('true')
    cleanup()
    const { clear, onChange } = mount({ latitude: '0', longitude: '' })
    expect(clear.getAttribute('aria-disabled')).toBe('false')
    fireEvent.click(clear)
    expect(onChange.mock.calls).toEqual([
      ['latitude', ''],
      ['longitude', ''],
    ])
  })

  it('never disables a control, so the focus stays where it is (#389)', () => {
    const busy = mount({ latitude: '1', longitude: '2' }, true)
    const all = [busy.latitude, busy.longitude, busy.altitude, busy.minutes, busy.locate, busy.clear]
    expect(all.map((control) => control.disabled)).toEqual(Array(6).fill(false))
    expect([busy.locate, busy.clear].map((button) => button.getAttribute('aria-disabled'))).toEqual(['true', 'true'])
  })

  it('the buttons do nothing while a save runs', () => {
    const asked = stubGeolocation((ok) => ok({ coords: { latitude: 1, longitude: 2 } }))
    const { locate, clear, onChange } = mount({ latitude: '1', longitude: '2' }, true)
    fireEvent.click(locate)
    fireEvent.click(clear)
    expect(asked).not.toHaveBeenCalled()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('Clear keeps the focus once there is nothing left to clear', () => {
    const onChange = vi.fn()
    const { rerender } = render(<ObservingSitePanel values={{ ...blank, latitude: '1', longitude: '2' }} onChange={onChange} onLate={vi.fn()} busy={false} />)
    const clear = screen.getByRole('button', { name: 'Clear' }) as HTMLButtonElement
    clear.focus()
    fireEvent.click(clear)
    rerender(<ObservingSitePanel values={blank} onChange={onChange} onLate={vi.fn()} busy={false} />)
    expect(document.activeElement).toBe(clear)
    expect(clear.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(clear)
    expect(onChange).toHaveBeenCalledTimes(2) // the first press's two; the second press did nothing
  })

  it('the location button keeps the focus while it waits, and one press asks once', () => {
    const asked = stubGeolocation(() => {})
    const { locate } = mount()
    locate.focus()
    fireEvent.click(locate)
    fireEvent.click(locate)
    expect(document.activeElement).toBe(locate)
    expect(locate.getAttribute('aria-disabled')).toBe('true')
    expect(asked).toHaveBeenCalledOnce()
  })

  it('gives up on a device that never answers, and can be asked again', () => {
    vi.useFakeTimers()
    try {
      const asked = stubGeolocation(() => {})
      const { locate, onChange } = mount()
      fireEvent.click(locate)
      act(() => void vi.advanceTimersByTime(LOCATE_GIVE_UP_MS))
      expect(message()).toBe('Could not get a location. Enter the coordinates by hand.')
      expect(locate.textContent).toBe("Use this device's location")
      expect(onChange).not.toHaveBeenCalled()
      fireEvent.click(locate)
      expect(asked).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores an answer that comes after it gave up: what was typed since is not overwritten', () => {
    vi.useFakeTimers()
    try {
      let answer: Ok = () => {}
      stubGeolocation((ok) => void (answer = ok))
      const { locate, onChange } = mount()
      fireEvent.click(locate)
      act(() => void vi.advanceTimersByTime(LOCATE_GIVE_UP_MS))
      act(() => answer({ coords: { latitude: 1, longitude: 2 } }))
      expect(onChange).not.toHaveBeenCalled()
      expect(message()).toBe('Could not get a location. Enter the coordinates by hand.')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a late failure of a request it gave up on does not disturb the next one', () => {
    vi.useFakeTimers()
    try {
      const fails: Fail[] = []
      const oks: Ok[] = []
      stubGeolocation((ok, fail) => void (oks.push(ok), fails.push(fail)))
      const { locate, onChange } = mount()
      fireEvent.click(locate)
      act(() => void vi.advanceTimersByTime(LOCATE_GIVE_UP_MS))
      fireEvent.click(locate) // the second request
      expect(message()).toBe('')
      act(() => fails[0]!({ code: 1 })) // the first one's refusal, late
      expect(locate.textContent).toBe('Locating…')
      expect(message()).toBe('')
      // The second still has its own give-up, and its own answer still counts.
      act(() => void vi.advanceTimersByTime(LOCATE_GIVE_UP_MS - 1))
      expect(locate.textContent).toBe('Locating…')
      act(() => oks[1]!({ coords: { latitude: 3, longitude: 4 } }))
      expect(onChange.mock.calls).toEqual([
        ['latitude', '3.00'],
        ['longitude', '4.00'],
      ])
      expect(locate.textContent).toBe("Use this device's location")
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not ask on a page that is not served securely, where a browser refuses without asking', () => {
    const asked = stubGeolocation((_ok, fail) => fail({ code: 1 }))
    vi.stubGlobal('isSecureContext', false)
    const { locate, onChange } = mount()
    fireEvent.click(locate)
    expect(asked).not.toHaveBeenCalled()
    expect(message()).toBe('This browser does not offer a location here.')
    expect(onChange).not.toHaveBeenCalled()
  })
})
