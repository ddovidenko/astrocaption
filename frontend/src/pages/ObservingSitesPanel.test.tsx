// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SiteDraft } from './configForm'
import ObservingSitesPanel, { LOCATE_GIVE_UP_MS, type SitesPanelHandle } from './ObservingSitesPanel'

// The browser's own list is some four hundred zones, each named through Intl: a short one here.
vi.mock('./timeZones', () => ({
  deviceTimeZone: () => 'America/Chicago',
  timeZoneOptions: () => [
    { value: 'Africa/Windhoek', label: 'Africa/Windhoek (CAT, UTC+2)' },
    { value: 'America/Chicago', label: 'America/Chicago (CST, UTC−6)' },
    { value: 'Europe/Zurich', label: 'Europe/Zurich (CET, UTC+1)' },
  ],
}))

const home: SiteDraft = { key: 'home', id: 'home', name: 'Home', latitude: '30.27', longitude: '-97.74', timeZone: '', publicCoordinates: false }
const dark: SiteDraft = { key: 'dark-site', id: 'dark-site', name: 'Dark site', latitude: '30.6', longitude: '-104.02', timeZone: 'America/Chicago', publicCoordinates: false }
const namibia: SiteDraft = { key: 'namibia', id: 'namibia', name: 'Namibia', latitude: '-23.24', longitude: '16.36', timeZone: 'Africa/Windhoek', publicCoordinates: false }
const three = [home, dark, namibia]

type Ok = (position: { coords: { latitude: number; longitude: number } }) => void
type Fail = (error: { code: number }) => void

/** A browser whose geolocation answers as `answer` says, at once. */
function stubGeolocation(answer: (ok: Ok, fail: Fail) => void) {
  const getCurrentPosition = vi.fn((ok: Ok, fail: Fail) => answer(ok, fail))
  vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition } })
  return getCurrentPosition
}

/** The panel in a form, with the list kept as the page keeps it: what it sends comes back. */
function mount(sites: SiteDraft[] = three, defaultSite = sites[0]?.id ?? '', busy = false, savedIds: string[] = sites.map((site) => site.id), unread = 0, strays = 0) {
  const onSites = vi.fn()
  const onRule = vi.fn()
  const onLate = vi.fn()
  const handle = createRef<SitesPanelHandle>()
  const now = { sites, defaultSite }
  function Page({ saving }: { saving: boolean }) {
    const [state, setState] = useState({ sites, defaultSite })
    now.sites = state.sites
    now.defaultSite = state.defaultSite
    return (
      <form>
        <ObservingSitesPanel
          ref={handle}
          sites={state.sites}
          defaultSite={state.defaultSite}
          savedIds={savedIds}
          unread={unread}
          strays={strays}
          rule={{ minAltitude: '30', minMinutes: '30' }}
          onSites={(next, nextDefault) => {
            onSites(next, nextDefault)
            setState({ sites: next, defaultSite: nextDefault })
          }}
          onRule={onRule}
          onLate={onLate}
          busy={saving}
        />
      </form>
    )
  }
  const view = render(<Page saving={busy} />)
  return { onSites, onRule, onLate, handle, now, setBusy: (saving: boolean) => view.rerender(<Page saving={saving} />) }
}

const lines = () => [...document.querySelectorAll('.site-line')].map((line) => line.textContent!.replace(/\s+/g, ' ').trim())
const edit = (name: string) => fireEvent.click(screen.getByRole('button', { name: `Edit ${name}` }))
const open = () => document.querySelector('.site-fields') as HTMLElement | null
const field = (label: RegExp) => within(open()!).getByLabelText(label) as HTMLInputElement
const zone = () => within(open()!).getByLabelText(/^Time zone/) as HTMLSelectElement
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const locate = () => within(open()!).getByRole('button', { name: /Use this device's location|Locating…/ }) as HTMLButtonElement
const message = () => {
  const line = document.querySelector('.site-message')!
  expect(line.getAttribute('aria-live')).toBe('polite')
  expect(line.getAttribute('role')).toBeNull()
  return line.textContent
}
const zurich = { coords: { latitude: 47.3769, longitude: 8.5417 } }

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('ObservingSitesPanel (#451)', () => {
  it('says what it is for and that visitors never see it', () => {
    mount()
    expect(screen.getByRole('heading', { name: 'Observing sites' })).toBeTruthy()
    expect(
      screen.getByText('Where you observe from. The Catalogues page uses the site you pick there to show what can be photographed. Visitors see none of it unless you switch it on under Photo details.'),
    ).toBeTruthy()
  })

  it('warns that a save takes a site off the photos whose site the list does not hold (#510)', () => {
    mount(three, 'home', false, undefined, 0, 7)
    expect(document.querySelector('.site-unread')!.textContent).toBe(
      '7 photos carry a site that is not in this list. Saving this list takes it off them; to keep it, restore the entry in data/config.json first (docs/LOCKOUT.md).',
    )
    cleanup()
    mount(three, 'home', false, undefined, 0, 1)
    expect(document.querySelector('.site-unread')!.textContent).toMatch(/^1 photo carries a site .* takes it off that photo;/)
  })

  it('says nothing of unread sites when the file held none', () => {
    mount()
    expect(document.querySelector('.site-unread')).toBeNull()
  })

  it('says how many sites of config.json were not read, and that a save removes them (#488)', () => {
    mount(three, 'home', false, undefined, 1)
    expect(document.querySelector('.site-unread')!.textContent).toBe(
      '1 site in config.json was not read and is not shown. Saving a change to the sites will remove it from the file. The server log says why.',
    )
    cleanup()
    mount([], '', false, undefined, 3)
    expect(document.querySelector('.site-unread')!.textContent).toBe(
      '3 sites in config.json were not read and are not shown. Saving a change to the sites will remove them from the file. The server log says why.',
    )
    expect(screen.getByText('No site yet.')).toBeTruthy()
  })

  it('lists each site on a line: name, the default marked, coordinates to two decimals, its clock', () => {
    mount(three, 'home')
    expect(lines()).toEqual([
      "Home Default 30.27, −97.74 · this device's clock Edit",
      'Dark site 30.60, −104.02 · America/Chicago Edit',
      'Namibia −23.24, 16.36 · Africa/Windhoek Edit',
    ])
    expect(open()).toBeNull()
  })

  it('says there is no site yet, and still shows the rule', () => {
    mount([])
    expect(screen.getByText('No site yet.')).toBeTruthy()
    expect(lines()).toEqual([])
    expect(screen.getByRole('heading', { name: 'What counts, at every site' })).toBeTruthy()
    expect((screen.getByLabelText(/^Minimum altitude/) as HTMLInputElement).value).toBe('30')
    expect((screen.getByLabelText(/^Minimum time above it/) as HTMLInputElement).value).toBe('30')
  })

  it('Edit opens one site under its line, with the limits the server checks; Done shuts it', () => {
    mount()
    edit('Namibia')
    const toggle = button('Done editing Namibia')
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(button('Edit Home').getAttribute('aria-expanded')).toBe('false')
    expect([field(/^Name/).value, field(/^Latitude/).value, field(/^Longitude/).value, zone().value]).toEqual(['Namibia', '-23.24', '16.36', 'Africa/Windhoek'])
    expect([field(/^Name/).required, field(/^Name/).maxLength]).toEqual([true, 40])
    expect([field(/^Latitude/).type, field(/^Latitude/).min, field(/^Latitude/).max, field(/^Latitude/).required]).toEqual(['number', '-90', '90', true])
    expect([field(/^Longitude/).min, field(/^Longitude/).max, field(/^Longitude/).required]).toEqual(['-180', '180', true])
    // The line of the open site is still its line, straight above its fields.
    expect(open()!.previousElementSibling!.textContent).toContain('Namibia')
    fireEvent.click(toggle)
    expect(open()).toBeNull()
  })

  it('an open site says Done twice: on its line, and under its fields where the typing ends', () => {
    mount()
    edit('Namibia')
    expect(button('Done editing Namibia').textContent).toBe('Done')
    const foot = within(open()!).getByRole('button', { name: 'Done' })
    // First of the site's buttons: it is the usual next step.
    expect(open()!.querySelector('.actions button')).toBe(foot)
    foot.focus()
    fireEvent.click(foot)
    expect(open()).toBeNull()
    // It left with the fields: the focus goes to the line's own button, not to the page.
    expect(document.activeElement).toBe(button('Edit Namibia'))
    // And it is refused, as the one on the line is, while a field is wrong: the focus then
    // stays where the browser points.
    edit('Namibia')
    fireEvent.change(field(/^Longitude/), { target: { value: '' } })
    const again = within(open()!).getByRole('button', { name: 'Done' })
    again.focus()
    fireEvent.click(again)
    expect(open()).not.toBeNull()
    expect(document.activeElement).not.toBe(button('Done editing Namibia'))
  })

  it('opening another site closes the first: one is open at a time', () => {
    mount()
    edit('Namibia')
    edit('Home')
    expect(document.querySelectorAll('.site-fields')).toHaveLength(1)
    expect(field(/^Name/).value).toBe('Home')
  })

  it('passes on what is typed, to that site alone', () => {
    const { onSites, now } = mount()
    edit('Dark site')
    fireEvent.change(field(/^Name/), { target: { value: 'Fort Davis' } })
    fireEvent.change(field(/^Latitude/), { target: { value: '30.67' } })
    expect(now.sites).toEqual([home, { ...dark, name: 'Fort Davis', latitude: '30.67' }, namibia])
    expect(onSites).toHaveBeenLastCalledWith(now.sites, 'home')
    // The id is the one it was added under: a rename does not move a bookmark or the default.
    expect(now.sites[1]!.id).toBe('dark-site')
    expect(lines()[1]).toContain('Fort Davis 30.67, −104.02')
  })

  it("offers this device's clock first, then the browser's zones", () => {
    const { now } = mount()
    edit('Home')
    expect([...zone().options].map((o) => [o.value, o.textContent])).toEqual([
      ['', "This device's clock (America/Chicago)"],
      ['Africa/Windhoek', 'Africa/Windhoek (CAT, UTC+2)'],
      ['America/Chicago', 'America/Chicago (CST, UTC−6)'],
      ['Europe/Zurich', 'Europe/Zurich (CET, UTC+1)'],
    ])
    fireEvent.change(zone(), { target: { value: 'Europe/Zurich' } })
    expect(now.sites[0]!.timeZone).toBe('Europe/Zurich')
    fireEvent.change(zone(), { target: { value: '' } })
    expect(now.sites[0]!.timeZone).toBe('')
  })

  it('shows and keeps a stored zone the browser does not list', () => {
    const calcutta = { ...namibia, timeZone: 'Asia/Calcutta' }
    const { now } = mount([home, calcutta])
    edit('Namibia')
    expect(zone().value).toBe('Asia/Calcutta')
    expect([...zone().options].map((o) => o.value)).toEqual(['', 'Asia/Calcutta', 'Africa/Windhoek', 'America/Chicago', 'Europe/Zurich'])
    fireEvent.change(field(/^Name/), { target: { value: 'Kolkata' } })
    expect(now.sites[1]).toEqual({ ...calcutta, name: 'Kolkata' })
    expect(zone().value).toBe('Asia/Calcutta')
  })

  describe('adding and removing', () => {
    it('Add a site appends one, open, with its name selected to be typed over', () => {
      const { now } = mount([home])
      fireEvent.click(button('+ Add a site'))
      expect(now.sites).toMatchObject([home, { id: 'new-site', name: 'New site', latitude: '', longitude: '', timeZone: '' }])
      expect(now.sites[1]!.key).not.toBe('new-site') // its own, never an id
      expect(now.defaultSite).toBe('home')
      const name = field(/^Name/)
      expect(name.value).toBe('New site')
      expect(document.activeElement).toBe(name)
      expect([name.selectionStart, name.selectionEnd]).toEqual([0, 'New site'.length])
    })

    it('the first site added is the default', () => {
      const { now } = mount([])
      fireEvent.click(button('+ Add a site'))
      expect(now.defaultSite).toBe('new-site')
      expect(lines()[0]).toContain('New site Default')
    })

    it('a site not saved yet takes its id from its name as it is typed, and stays open with the focus', () => {
      const { now } = mount([home])
      fireEvent.click(button('+ Add a site'))
      const name = field(/^Name/)
      fireEvent.change(name, { target: { value: 'Namibia' } })
      expect(now.sites[1]).toMatchObject({ id: 'namibia', name: 'Namibia' })
      expect(field(/^Name/)).toBe(name) // the same box, not a new one in its place
      expect(document.activeElement).toBe(name)
      fireEvent.change(name, { target: { value: 'Namibia (Gamsberg)' } })
      expect(now.sites[1]!.id).toBe('namibia-gamsberg')
      // A name that gives the id of another site is numbered, never shared.
      fireEvent.change(name, { target: { value: 'Home!' } })
      expect(now.sites.map((site) => site.id)).toEqual(['home', 'home-2'])
    })

    it('the default and a location on its way follow a new site through its renaming', () => {
      let answer: Ok = () => {}
      stubGeolocation((ok) => void (answer = ok))
      const { now } = mount([])
      fireEvent.click(button('+ Add a site'))
      fireEvent.click(locate())
      fireEvent.change(field(/^Name/), { target: { value: 'Ridge' } })
      expect([now.sites[0]!.id, now.defaultSite]).toEqual(['ridge', 'ridge'])
      expect(locate().textContent).toBe('Locating…')
      act(() => answer(zurich))
      expect(now.sites[0]).toMatchObject({ id: 'ridge', name: 'Ridge', latitude: '47.38', longitude: '8.54', timeZone: '' })
    })

    // The second review's cases: a site's id changes while it is new, so nothing that is on its
    // way to a site may find it by its id.
    it('a location asked for a second new site goes to that site, not to the one added before it', () => {
      stubGeolocation((ok) => ok(zurich))
      const { now } = mount([home])
      fireEvent.click(button('+ Add a site'))
      fireEvent.change(field(/^Name/), { target: { value: 'Namibia' } })
      fireEvent.change(field(/^Latitude/), { target: { value: '-23.24' } })
      fireEvent.change(field(/^Longitude/), { target: { value: '16.36' } })
      fireEvent.click(button('+ Add a site'))
      fireEvent.click(locate())
      expect(now.sites.map((site) => [site.id, site.latitude, site.longitude])).toEqual([
        ['home', '30.27', '-97.74'],
        ['namibia', '-23.24', '16.36'],
        ['new-site', '47.38', '8.54'],
      ])
    })

    it('a location on its way to a new site still reaches it after another site is added and named', () => {
      let answer: Ok = () => {}
      stubGeolocation((ok) => void (answer = ok))
      const { now } = mount([home])
      fireEvent.click(button('+ Add a site'))
      fireEvent.click(locate())
      fireEvent.change(field(/^Name/), { target: { value: 'Namibia' } })
      fireEvent.change(field(/^Latitude/), { target: { value: '1' } })
      fireEvent.change(field(/^Longitude/), { target: { value: '2' } })
      fireEvent.click(button('+ Add a site'))
      fireEvent.change(field(/^Name/), { target: { value: 'Ridge' } })
      act(() => answer(zurich))
      expect(now.sites.map((site) => [site.id, site.latitude, site.longitude])).toEqual([
        ['home', '30.27', '-97.74'],
        ['namibia', '47.38', '8.54'],
        ['ridge', '', ''],
      ])
    })

    it('a site added after one was added, named and removed is located as itself', () => {
      stubGeolocation((ok) => ok(zurich))
      const { now } = mount([home])
      fireEvent.click(button('+ Add a site'))
      fireEvent.change(field(/^Name/), { target: { value: 'A' } })
      fireEvent.click(within(open()!).getByRole('button', { name: 'Remove site' }))
      fireEvent.click(button('+ Add a site'))
      fireEvent.click(locate())
      expect(now.sites[1]).toMatchObject({ id: 'new-site', latitude: '47.38', longitude: '8.54' })
    })

    it.each([
      ['refused', 1, 'Location access was refused. Enter the coordinates by hand.'],
      ['failed', 3, 'Could not get a location. Enter the coordinates by hand.'],
    ])('a new site renamed while its location was asked for is still told it was %s', (_what, code, words) => {
      let refuse: Fail = () => {}
      stubGeolocation((_ok, fail) => void (refuse = fail))
      mount([home])
      fireEvent.click(button('+ Add a site'))
      fireEvent.click(locate())
      fireEvent.change(field(/^Name/), { target: { value: 'Ridge' } })
      act(() => refuse({ code }))
      expect(message()).toBe(words)
      expect(locate().textContent).toBe("Use this device's location")
    })

    it('a location held through a save reaches a new site renamed meanwhile, under its key', async () => {
      let answer: Ok = () => {}
      stubGeolocation((ok) => void (answer = ok))
      const { now, onLate, setBusy } = mount([home])
      fireEvent.click(button('+ Add a site'))
      fireEvent.click(locate())
      setBusy(true)
      act(() => answer(zurich))
      setBusy(false)
      fireEvent.change(field(/^Name/), { target: { value: 'Ridge' } })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(onLate).toHaveBeenCalledExactlyOnceWith(now.sites[1]!.key, '47.38', '8.54')
    })

    it('a saved site keeps its id whatever it is renamed to, and its id is never given to another', () => {
      const { now } = mount([home, { ...namibia, key: 'new-site', id: 'new-site' }])
      edit('Namibia')
      fireEvent.change(field(/^Name/), { target: { value: 'Gamsberg' } })
      expect(now.sites[1]!.id).toBe('new-site')
      // Removed, but saved until the page's Save: a site added now is not handed its id.
      fireEvent.click(within(open()!).getByRole('button', { name: 'Remove site' }))
      fireEvent.click(button('+ Add a site'))
      expect(now.sites.map((site) => site.id)).toEqual(['home', 'new-site-2'])
    })

    it('at twenty sites there is no adding another, and it says why', () => {
      const twenty = Array.from({ length: 20 }, (_, n) => ({ ...home, key: `s${n}`, id: `s${n}`, name: `Site ${n}` }))
      const { onSites } = mount(twenty)
      const add = button('+ Add a site')
      expect([add.disabled, add.getAttribute('aria-disabled')]).toEqual([false, 'true'])
      expect(screen.getByText('At most 20 sites.')).toBeTruthy()
      fireEvent.click(add)
      expect(onSites).not.toHaveBeenCalled()
    })

    it('Remove site takes it off the list and hands the focus to Add a site', () => {
      const { now } = mount()
      edit('Dark site')
      fireEvent.click(within(open()!).getByRole('button', { name: 'Remove site' }))
      expect(now.sites).toEqual([home, namibia])
      expect(now.defaultSite).toBe('home')
      expect(open()).toBeNull()
      expect(document.activeElement).toBe(button('+ Add a site'))
    })

    it('removing the default makes the first site left the default; removing the last leaves none', () => {
      const { now } = mount(three, 'dark-site')
      edit('Dark site')
      fireEvent.click(within(open()!).getByRole('button', { name: 'Remove site' }))
      expect(now.defaultSite).toBe('home')
      edit('Home')
      fireEvent.click(within(open()!).getByRole('button', { name: 'Remove site' }))
      expect(now.defaultSite).toBe('namibia')
      edit('Namibia')
      fireEvent.click(within(open()!).getByRole('button', { name: 'Remove site' }))
      expect([now.sites, now.defaultSite]).toEqual([[], ''])
      expect(screen.getByText('No site yet.')).toBeTruthy()
    })

    it('Make default moves the mark, and is not offered on the default itself', () => {
      const { now } = mount(three, 'home')
      edit('Home')
      expect(within(open()!).queryByRole('button', { name: 'Make default' })).toBeNull()
      edit('Namibia')
      fireEvent.click(within(open()!).getByRole('button', { name: 'Make default' }))
      expect(now.defaultSite).toBe('namibia')
      expect(lines()[2]).toContain('Namibia Default')
      expect(lines()[0]).not.toContain('Default')
      expect(within(open()!).queryByRole('button', { name: 'Make default' })).toBeNull()
    })
  })

  describe('a site with something wrong stays open, where the browser can point at it', () => {
    it('is not closed, and another is not opened or added over it, until it is put right', () => {
      const report = vi.spyOn(HTMLInputElement.prototype, 'reportValidity')
      const { now } = mount()
      edit('Namibia')
      fireEvent.change(field(/^Longitude/), { target: { value: '' } })
      fireEvent.click(button('Done editing Namibia'))
      expect(field(/^Name/).value).toBe('Namibia')
      expect(report).toHaveBeenCalledTimes(1)
      edit('Home')
      expect(field(/^Name/).value).toBe('Namibia')
      fireEvent.click(button('+ Add a site'))
      expect(now.sites).toHaveLength(3)
      fireEvent.change(field(/^Longitude/), { target: { value: '16.36' } })
      edit('Home')
      expect(field(/^Name/).value).toBe('Home')
      report.mockRestore()
    })

    it.each([
      ['a blank name', /^Name/, '  '],
      ['a latitude out of range', /^Latitude/, '91'],
      ['a longitude out of range', /^Longitude/, '-181'],
    ])('%s', (_what, label, value) => {
      mount()
      edit('Namibia')
      fireEvent.change(field(label), { target: { value } })
      expect(field(label).validity.valid).toBe(false)
      fireEvent.click(screen.getByRole('button', { name: /^Done editing/ }))
      expect(open()).not.toBeNull()
    })

    it('a name another site has, whatever its case, is said at the field', () => {
      mount()
      edit('Namibia')
      fireEvent.change(field(/^Name/), { target: { value: ' dark SITE ' } })
      expect(field(/^Name/).validationMessage).toBe('Another site has this name.')
      fireEvent.click(screen.getByRole('button', { name: /^Done editing/ }))
      expect(open()).not.toBeNull()
      fireEvent.change(field(/^Name/), { target: { value: 'Gamsberg' } })
      expect(field(/^Name/).validationMessage).toBe('')
    })

    it('tells names apart as the server does: ß is ss, whatever the case', () => {
      mount([home, { ...dark, name: 'Straße' }, namibia])
      edit('Namibia')
      for (const same of ['STRASSE', 'strasse', 'STRAẞE']) {
        fireEvent.change(field(/^Name/), { target: { value: same } })
        expect(field(/^Name/).validationMessage, same).toBe('Another site has this name.')
      }
    })

    it('and keeps apart the names the server keeps apart: a dotless ı is not an i', () => {
      mount([home, { ...dark, name: 'Kır' }, namibia])
      edit('Namibia')
      fireEvent.change(field(/^Name/), { target: { value: 'Kir' } })
      expect(field(/^Name/).validationMessage).toBe('')
      fireEvent.change(field(/^Name/), { target: { value: 'KIR' } }) // I folds to i, not to ı
      expect(field(/^Name/).validationMessage).toBe('')
      fireEvent.change(field(/^Name/), { target: { value: 'kır' } })
      expect(field(/^Name/).validationMessage).toBe('Another site has this name.')
    })

    it('a new site, with no position yet, can be removed', () => {
      const { now } = mount([home])
      fireEvent.click(button('+ Add a site'))
      fireEvent.click(within(open()!).getByRole('button', { name: 'Remove site' }))
      expect(now.sites).toEqual([home])
    })
  })

  describe("the device's location, for the open site", () => {
    it('fills both coordinates, rounded to two decimals, and leaves the other sites alone', () => {
      stubGeolocation((ok) => ok(zurich))
      const { now } = mount()
      edit('Dark site')
      fireEvent.click(locate())
      expect(now.sites).toEqual([home, { ...dark, latitude: '47.38', longitude: '8.54' }, namibia])
      expect(message()).toBe('')
    })

    it('fills a coordinate of 0 as "0.00"', () => {
      stubGeolocation((ok) => ok({ coords: { latitude: -0.004, longitude: 0.004 } }))
      const { now } = mount()
      edit('Home')
      fireEvent.click(locate())
      expect([now.sites[0]!.latitude, now.sites[0]!.longitude]).toEqual(['0.00', '0.00'])
    })

    it('waits as "Locating…", keeps the focus, and one press asks once', () => {
      const asked = stubGeolocation(() => {})
      mount()
      edit('Home')
      const press = locate()
      press.focus()
      fireEvent.click(press)
      fireEvent.click(press)
      expect(press.textContent).toBe('Locating…')
      expect([press.disabled, press.getAttribute('aria-disabled')]).toEqual([false, 'true'])
      expect(document.activeElement).toBe(press)
      expect(asked).toHaveBeenCalledOnce()
    })

    it.each([
      ['the browser has no geolocation', undefined, 'This browser does not offer a location here.'],
      ['the owner refuses', 1, 'Location access was refused. Enter the coordinates by hand.'],
      ['any other failure', 3, 'Could not get a location. Enter the coordinates by hand.'],
    ])('says so and changes nothing when %s', (_what, code, words) => {
      if (code === undefined) vi.stubGlobal('navigator', { ...navigator, geolocation: undefined })
      else stubGeolocation((_ok, fail) => fail({ code }))
      const { onSites } = mount()
      edit('Home')
      fireEvent.click(locate())
      expect(message()).toBe(words)
      expect(onSites).not.toHaveBeenCalled()
      expect(locate().getAttribute('aria-disabled')).toBe('false')
    })

    it('does not ask on a page that is not served securely, where a browser refuses without asking', () => {
      const asked = stubGeolocation((ok) => ok(zurich))
      vi.stubGlobal('isSecureContext', false)
      mount()
      edit('Home')
      fireEvent.click(locate())
      expect(asked).not.toHaveBeenCalled()
      expect(message()).toBe('This browser does not offer a location here.')
    })

    it('drops an old message once a coordinate of that site is typed, and keeps it while its name or the rule is', () => {
      stubGeolocation((_ok, fail) => fail({ code: 1 }))
      mount()
      edit('Home')
      fireEvent.click(locate())
      fireEvent.change(field(/^Name/), { target: { value: 'House' } })
      fireEvent.change(screen.getByLabelText(/^Minimum altitude/), { target: { value: '40' } })
      expect(message()).not.toBe('')
      fireEvent.change(field(/^Longitude/), { target: { value: '12' } })
      expect(message()).toBe('')
    })

    it('gives up on a device that never answers, ignores its late answer, and can be asked again', () => {
      vi.useFakeTimers()
      let answer: Ok = () => {}
      const asked = stubGeolocation((ok) => void (answer = ok))
      const { onSites } = mount()
      edit('Home')
      fireEvent.click(locate())
      act(() => void vi.advanceTimersByTime(LOCATE_GIVE_UP_MS))
      expect(message()).toBe('Could not get a location. Enter the coordinates by hand.')
      expect(locate().textContent).toBe("Use this device's location")
      act(() => answer(zurich))
      expect(onSites).not.toHaveBeenCalled()
      fireEvent.click(locate())
      expect(asked).toHaveBeenCalledTimes(2)
    })

    it("says whose location is being waited for on another site's button, which then does nothing", () => {
      const asked = stubGeolocation(() => {})
      mount()
      edit('Dark site')
      fireEvent.click(locate())
      edit('Home')
      const other = within(open()!).getByRole('button', { name: 'Locating Dark site…' })
      expect(other.getAttribute('aria-disabled')).toBe('true')
      fireEvent.click(other)
      expect(asked).toHaveBeenCalledOnce()
    })

    it.each([
      ['with another site open', 'Home'],
      ['with no site open', null],
    ])('a failure for a site that was closed meanwhile is still said, by name, %s', (_what, then) => {
      let refuse: Fail = () => {}
      stubGeolocation((_ok, fail) => void (refuse = fail))
      mount()
      edit('Dark site')
      fireEvent.click(locate())
      if (then) edit(then)
      else fireEvent.click(button('Done editing Dark site'))
      act(() => refuse({ code: 1 }))
      const line = document.querySelector('.site-elsewhere')!
      expect(line.getAttribute('aria-live')).toBe('polite')
      expect(line.textContent).toBe('Dark site: Location access was refused. Enter the coordinates by hand.')
      // Opened again, it is that site's own line, and no longer said twice.
      if (then) fireEvent.click(button(`Done editing ${then}`))
      edit('Dark site')
      expect(message()).toBe('Location access was refused. Enter the coordinates by hand.')
      expect(document.querySelector('.site-elsewhere')!.textContent).toBe('')
    })

    it('what was said of a site while it was open is not said again under the list once it is closed', () => {
      stubGeolocation((_ok, fail) => fail({ code: 1 }))
      mount()
      edit('Dark site')
      fireEvent.click(locate())
      expect(message()).toBe('Location access was refused. Enter the coordinates by hand.')
      fireEvent.click(button('Done editing Dark site'))
      expect(document.querySelector('.site-elsewhere')!.textContent).toBe('')
      // Nor carried to another site's opening, nor kept for this one's next.
      edit('Home')
      expect(document.querySelector('.site-elsewhere')!.textContent).toBe('')
      edit('Dark site')
      expect(message()).toBe('')
    })

    it('an answer for a site that was closed meanwhile still fills that site', () => {
      let answer: Ok = () => {}
      stubGeolocation((ok) => void (answer = ok))
      const { now } = mount()
      edit('Dark site')
      fireEvent.click(locate())
      edit('Home')
      act(() => answer(zurich))
      expect(now.sites[1]).toEqual({ ...dark, latitude: '47.38', longitude: '8.54' })
      expect(now.sites[0]).toEqual(home)
    })

    it('an answer for a site that was removed meanwhile fills nothing', () => {
      let answer: Ok = () => {}
      stubGeolocation((ok) => void (answer = ok))
      const { now, onSites, onLate } = mount()
      edit('Dark site')
      fireEvent.click(locate())
      fireEvent.click(within(open()!).getByRole('button', { name: 'Remove site' }))
      onSites.mockClear()
      act(() => answer(zurich))
      expect(onSites).not.toHaveBeenCalled()
      expect(onLate).not.toHaveBeenCalled()
      expect(now.sites).toEqual([home, namibia])
      // The wait ended with the site: another can be located.
      edit('Home')
      expect(locate().getAttribute('aria-disabled')).toBe('false')
    })

    it('an answer during a save is held, and handed over by onLate once the save has finished (#446)', async () => {
      let answer: Ok = () => {}
      stubGeolocation((ok) => void (answer = ok))
      const { onSites, onLate, setBusy } = mount()
      edit('Dark site')
      fireEvent.click(locate())
      setBusy(true)
      act(() => answer(zurich))
      expect(onSites).not.toHaveBeenCalled()
      expect(onLate).not.toHaveBeenCalled()
      expect(locate().textContent).toBe('Locating…')
      setBusy(false)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(onLate).toHaveBeenCalledExactlyOnceWith('dark-site', '47.38', '8.54') // by the site's key
      expect(onSites).not.toHaveBeenCalled() // not an edit of that moment
      expect(locate().textContent).toBe("Use this device's location")
    })

    it('abandon() gives up on one on its way and on one that is held', async () => {
      let answer: Ok = () => {}
      stubGeolocation((ok) => void (answer = ok))
      const { onSites, onLate, handle, setBusy } = mount()
      edit('Dark site')
      fireEvent.click(locate())
      act(() => handle.current!.abandon())
      expect(locate().textContent).toBe("Use this device's location")
      act(() => answer(zurich))
      expect(onSites).not.toHaveBeenCalled()
      // And one already held through a save.
      fireEvent.click(locate())
      setBusy(true)
      act(() => answer(zurich))
      act(() => handle.current!.abandon())
      setBusy(false)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(onLate).not.toHaveBeenCalled()
    })
  })

  describe('while a save runs', () => {
    it('never disables a control, so the focus stays where it is (#389)', () => {
      mount(three, 'home', true)
      // Opened before the save in real use; a save does not shut it.
      const controls = [...document.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>('.panel input, .panel button, .panel select')]
      expect(controls.length).toBeGreaterThan(5)
      expect(controls.every((control) => !control.disabled)).toBe(true)
    })

    it('the buttons do nothing', () => {
      const asked = stubGeolocation((ok) => ok(zurich))
      const { onSites, setBusy } = mount()
      edit('Namibia')
      setBusy(true)
      for (const name of ["Use this device's location", 'Make default', 'Remove site']) {
        const press = within(open()!).getByRole('button', { name })
        expect(press.getAttribute('aria-disabled')).toBe('true')
        fireEvent.click(press)
      }
      fireEvent.click(button('+ Add a site'))
      expect(asked).not.toHaveBeenCalled()
      expect(onSites).not.toHaveBeenCalled()
    })
  })

  it('the rule is the page\'s, passed on as typed', () => {
    const { onRule } = mount()
    fireEvent.change(screen.getByLabelText(/^Minimum altitude/), { target: { value: '40' } })
    fireEvent.change(screen.getByLabelText(/^Minimum time above it/), { target: { value: '60' } })
    expect(onRule.mock.calls).toEqual([
      ['minAltitude', '40'],
      ['minMinutes', '60'],
    ])
  })

  describe('the coordinates tick (#510)', () => {
    const tick = () => within(open()!).getByLabelText(/^\s*Visitors may see the coordinates/) as HTMLInputElement

    it('is off for a site that has not said, and reports the site ticked', () => {
      const { now } = mount()
      edit('Dark site')
      expect(tick().checked).toBe(false)
      fireEvent.click(tick())
      expect(now.sites.map((site) => site.publicCoordinates)).toEqual([false, true, false])
      expect(tick().checked).toBe(true)
    })

    it('marks a ticked site on its line, and no other', () => {
      mount([home, { ...dark, publicCoordinates: true }])
      expect(lines()[0]).not.toContain('coordinates public')
      expect(lines()[1]).toContain('coordinates public')
    })

    it('says visitors see none of it unless it is switched on', () => {
      mount()
      expect(screen.getByText(/Visitors see none of it unless you switch it on under Photo details\./)).toBeTruthy()
    })
  })
})
