// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ObservingSitePanel, { type SiteValues } from './ObservingSitePanel'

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
  render(<ObservingSitePanel values={{ ...blank, ...values }} onChange={onChange} busy={busy} />)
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
    expect(locate.disabled).toBe(true)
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
    expect(locate.disabled).toBe(false)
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

  it('Clear blanks both coordinates and is disabled when both are blank', () => {
    expect(mount().clear.disabled).toBe(true)
    cleanup()
    const { clear, onChange } = mount({ latitude: '0', longitude: '' })
    expect(clear.disabled).toBe(false)
    fireEvent.click(clear)
    expect(onChange.mock.calls).toEqual([
      ['latitude', ''],
      ['longitude', ''],
    ])
  })

  it('disables every control while busy', () => {
    const { latitude, longitude, altitude, minutes, locate, clear } = mount({ latitude: '1', longitude: '2' }, true)
    expect([latitude, longitude, altitude, minutes, locate, clear].map((control) => control.disabled)).toEqual(Array(6).fill(true))
  })
})
