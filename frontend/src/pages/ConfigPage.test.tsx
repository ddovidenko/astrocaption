// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { RouterProvider, createMemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api, type ConfigOut, type FontOut } from '../api'
import ConfigPage from './ConfigPage'

// The config page's component test (#47): what the Playwright smoke test does not pin. A save
// the server refused keeps the owner's edits on the page with the message; a save that landed
// adopts the response; a field the environment pins is disabled and never leaves the page.
// The browser's own list is some four hundred zones, each named through Intl: a short one here.
vi.mock('./timeZones', () => ({
  deviceTimeZone: () => 'America/Chicago',
  timeZoneOptions: () => [
    { value: 'Africa/Windhoek', label: 'Africa/Windhoek (CAT, UTC+2)' },
    { value: 'Europe/Zurich', label: 'Europe/Zurich (CET, UTC+1)' },
  ],
}))

vi.mock('../api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api')>()
  return { ...real, api: {
      ...real.api,
      config: vi.fn(),
      fonts: vi.fn(),
      updateConfig: vi.fn(),
      watermarkSample: vi.fn(),
      aiModels: vi.fn(),
      aiMissing: vi.fn(),
      writeAiMissing: vi.fn(),
      aiStatus: vi.fn(),
    },
  }
})

const config: ConfigOut = {
  site_title: 'Sky',
  site_description: '',
  max_upload_mb: 60,
  public_gallery_enabled: true,
  public_plain_zoom: false,
  watermark_enabled: false,
  watermark_text: '',
  watermark_corner: 'bottom-right',
  watermark_font: 'Inter-Regular.ttf',
  watermark_size: 'medium',
  watermark_opacity: 70,
  nova_api_key_set: false,
  default_style: {},
  style_defaults: {
    font_file: 'Inter-Regular.ttf',
    text_color: '#ffffff',
    marker_color: '#ffcc00',
    leader_color: '#ffcc00',
    halo: true,
    halo_color: '#000000',
    show_aliases: true,
    max_aliases: 2,
    name_preference: 'popular',
  },
  locked: ['max_upload_mb'],
  locked_by: { max_upload_mb: 'ASTROCAPTION_MAX_UPLOAD_MB' },
  solve_timeout_seconds: 900,
  upload_chunk_mb: 16,
  min_label_radius_percent: 0.4,
  catalogues_show_missing: false,
  catalogues_show_completion: true,
  observer_sites: [],
  observer_default_site: null,
  observer_sites_unread: 0,
  equipment: [],
  equipment_default: null,
  public_show_equipment: false,
  public_show_sites: false,
  public_title_tags: false,
  observer_min_altitude: 30,
  observer_min_minutes: 30,
  show_version: true,
  anthropic_api_key_set: false,
  ai_overview_enabled: false,
  ai_overview_model: 'claude-sonnet-5-6',
  ai_overview_web_search: true,
  ai_overview_signed_in_only: false,
  ai_overview_monthly_budget_usd: 5,
  ai_prices_as_of: '2026-12-22',
  ai_usage: { month_spend_usd: 0, overviews_this_month: 0, average_usd: null },
}

beforeEach(() => {
  vi.mocked(api.config).mockResolvedValue(config)
  vi.mocked(api.fonts).mockResolvedValue([])
  // The AI overview panel's own reads (#385): nothing to list, nothing to say.
  vi.mocked(api.aiModels).mockResolvedValue([])
  vi.mocked(api.aiMissing).mockResolvedValue({ count: 0, estimated_usd: 0, needs_export: 0 })
  vi.mocked(api.aiStatus).mockResolvedValue({ notice: null })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.mocked(api.config).mockReset()
  vi.mocked(api.fonts).mockReset()
  vi.mocked(api.updateConfig).mockReset()
})

async function mount() {
  const refreshHealth = vi.fn().mockResolvedValue({})
  // Under a data router, as in the app: the page asks before a navigation drops unsaved changes.
  const router = createMemoryRouter(
    [
      { path: '/config', element: <ConfigPage refreshHealth={refreshHealth} /> },
      { path: '/login', element: <p>login page</p> },
      { path: '*', element: <p>elsewhere</p> },
    ],
    { initialEntries: ['/config'] },
  )
  render(<RouterProvider router={router} />)
  const title = (await screen.findByLabelText('Site title')) as HTMLInputElement
  return { title, refreshHealth, router }
}

describe('ConfigPage', () => {
  // #448: the owner's words about the site, for the gallery page, search results and previews.
  it('the site description is a counted box in the Site panel, saved as the server stores it', async () => {
    await mount()
    const box = screen.getByLabelText('Site description') as HTMLTextAreaElement
    expect(box.tagName).toBe('TEXTAREA')
    expect(box.hasAttribute('maxlength')).toBe(false) // counted as the server counts, not cut by the browser (#475)
    expect(box.value).toBe('')
    expect(screen.getByText('Shown on the gallery page, in search results and in link previews.')).toBeTruthy()
    expect(screen.getByText('300 left')).toBeTruthy()
    fireEvent.change(box, { target: { value: 'Deep sky\nfrom Texas ' } })
    expect(screen.getByText('281 left')).toBeTruthy() // of the one line it is stored as
    expect(screen.getByRole('status').textContent).toBe('Unsaved changes: Site')
    vi.mocked(api.updateConfig).mockResolvedValue({ ...config, site_description: 'Deep sky from Texas' })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText('Saved.')
    expect(vi.mocked(api.updateConfig)).toHaveBeenCalledWith({ site_description: 'Deep sky from Texas' })
    expect(box.value).toBe('Deep sky from Texas')
    expect(screen.getByText('281 left')).toBeTruthy()
  })

  it('a save that landed while the rest of the site could not be refreshed says so (#475)', async () => {
    const { title, refreshHealth } = await mount()
    refreshHealth.mockResolvedValue(null)
    vi.mocked(api.updateConfig).mockResolvedValue({ ...config, site_title: 'New sky' })
    fireEvent.change(title, { target: { value: 'New sky' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText('Saved, but the rest of the site could not be refreshed; reload to see the new title or description.')
    expect(title.value).toBe('New sky') // saved all the same
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()
  })

  describe('the site description is counted as the server counts it (#475)', () => {
    const box = () => screen.getByLabelText('Site description') as HTMLTextAreaElement
    const count = () => document.querySelector('.field-count .count')!

    it('an emoji is one character', async () => {
      await mount()
      fireEvent.change(box(), { target: { value: 'Sky 🌌' } })
      expect(count().textContent).toBe('295 left')
    })

    it('a pasted paragraph is counted, and saved, as its one line: line breaks do not cut it short', async () => {
      await mount()
      const pasted = Array.from({ length: 60 }, () => 'word').join('\n\n\n') // 299 characters as one line, far more as pasted
      expect(pasted.length).toBeGreaterThan(300)
      fireEvent.change(box(), { target: { value: pasted } })
      expect(box().value).toBe(pasted)
      expect(count().textContent).toBe('1 left')
      expect(box().validity.valid).toBe(true)
      const line = Array.from({ length: 60 }, () => 'word').join(' ')
      vi.mocked(api.updateConfig).mockResolvedValue({ ...config, site_description: line })
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      await screen.findByText('Saved.')
      expect(vi.mocked(api.updateConfig)).toHaveBeenCalledWith({ site_description: line })
    })

    it('one too long says by how much, and is not saved until it is shortened', async () => {
      await mount()
      fireEvent.change(box(), { target: { value: 'y'.repeat(302) } })
      expect(count().textContent).toBe('2 over')
      expect(count().classList.contains('over')).toBe(true)
      expect(box().validationMessage).toBe('Shorten the description by 2 characters.')
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      expect(api.updateConfig).not.toHaveBeenCalled()
      fireEvent.change(box(), { target: { value: 'y'.repeat(301) } })
      expect(box().validationMessage).toBe('Shorten the description by 1 character.')
      fireEvent.change(box(), { target: { value: 'y'.repeat(300) } })
      expect(count().textContent).toBe('0 left')
      expect(count().classList.contains('over')).toBe(false)
      expect(box().validity.valid).toBe(true)
    })
  })

  it('a refused save keeps the edits on the page and says why', async () => {
    const { title } = await mount()
    vi.mocked(api.updateConfig).mockRejectedValue(new ApiError(500, 'The settings could not be saved: the disk holding ./data is full.'))
    fireEvent.change(title, { target: { value: 'New sky' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText('The settings could not be saved: the disk holding ./data is full.')
    expect(title.value).toBe('New sky') // not reset to what the server holds
    expect(screen.queryByText('Saved.')).toBeNull()
    expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('a save that landed adopts the response and refreshes the header', async () => {
    const { title, refreshHealth } = await mount()
    vi.mocked(api.updateConfig).mockResolvedValue({ ...config, site_title: 'New sky' })
    fireEvent.change(title, { target: { value: '  New sky ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText('Saved.')
    expect(vi.mocked(api.updateConfig)).toHaveBeenCalledWith({ site_title: 'New sky' })
    expect(title.value).toBe('New sky')
    expect(refreshHealth).toHaveBeenCalledTimes(1)
    // An edit makes "Saved." stale.
    fireEvent.change(title, { target: { value: 'Newer sky' } })
    expect(screen.queryByText('Saved.')).toBeNull()
  })

  it('a field pinned by the environment is disabled, named, and never in the body', async () => {
    const { title } = await mount()
    const upload = screen.getByLabelText(/^Upload limit/) as HTMLInputElement
    expect(upload.disabled).toBe(true)
    expect(screen.getByText('Set by ASTROCAPTION_MAX_UPLOAD_MB')).toBeTruthy()
    expect(title.disabled).toBe(false)
    vi.mocked(api.updateConfig).mockResolvedValue({ ...config, site_title: 'New sky' })
    fireEvent.change(title, { target: { value: 'New sky' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText('Saved.')
    const body = vi.mocked(api.updateConfig).mock.calls[0]![0]
    expect(body).toEqual({ site_title: 'New sky' })
    expect('max_upload_mb' in body).toBe(false)
  })

  describe('the Watermark panel (#303)', () => {
    const NOTE =
      'Applies to the gallery\'s pictures, the zoom and the download, not to your own files. Saving a change here re-makes the pictures of every published image in the background, which can take a few minutes. Right after it is switched on the gallery is briefly empty; after a later change visitors see the previous mark until each picture is re-made.'
    const enabled = () => screen.getByLabelText(/^\s*Watermark the pictures visitors see/) as HTMLInputElement
    const text = () => screen.getByLabelText('Watermark text') as HTMLInputElement
    const corner = () => screen.getByLabelText('Corner') as HTMLSelectElement

    beforeEach(() => {
      vi.mocked(api.watermarkSample).mockResolvedValue(new Blob(['jpeg']))
    })
    afterEach(() => vi.mocked(api.watermarkSample).mockReset())

    it('shows what is saved and says what a change costs', async () => {
      vi.mocked(api.config).mockResolvedValue({ ...config, watermark_enabled: true, watermark_text: 'sky.example', watermark_corner: 'top-left' })
      await mount()
      expect(enabled().checked).toBe(true)
      expect(text().value).toBe('sky.example')
      expect(text().maxLength).toBe(80)
      expect(corner().value).toBe('top-left')
      expect([...corner().options].map((o) => o.text)).toEqual(['Top left', 'Top right', 'Bottom left', 'Bottom right'])
      expect(screen.getByText(NOTE)).toBeTruthy()
    })

    const FONTS = [
      { file: 'Inter-Regular.ttf', family: 'Inter', weight: 'Regular' },
      { file: 'Ubuntu-Bold.ttf', family: 'Ubuntu', weight: 'Bold' },
    ] as FontOut[]
    const font = () => screen.getByLabelText('Watermark font') as HTMLSelectElement

    it('offers the bundled fonts, as the label style does, and saves the one picked', async () => {
      vi.mocked(api.fonts).mockResolvedValue(FONTS)
      await mount()
      expect(font().value).toBe('Inter-Regular.ttf')
      expect([...font().options].map((o) => o.text)).toEqual(['Inter Regular', 'Ubuntu Bold'])
      vi.mocked(api.updateConfig).mockResolvedValue({ ...config, watermark_font: 'Ubuntu-Bold.ttf' })
      fireEvent.change(font(), { target: { value: 'Ubuntu-Bold.ttf' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      await screen.findByText('Saved.')
      expect(vi.mocked(api.updateConfig).mock.calls[0]![0]).toEqual({ watermark_font: 'Ubuntu-Bold.ttf' })
      expect(font().value).toBe('Ubuntu-Bold.ttf')
    })

    it('sets the size and the opacity, shows them in the sample, and saves only what changed (#344)', async () => {
      vi.mocked(api.config).mockResolvedValue({ ...config, watermark_text: 'sky' })
      await mount()
      const size = screen.getByLabelText('Watermark size') as HTMLSelectElement
      const opacity = screen.getByLabelText('Opacity') as HTMLInputElement
      expect([size.value, [...size.options].map((o) => o.text)]).toEqual(['medium', ['Small', 'Medium', 'Large', 'Extra large']])
      expect([opacity.type, opacity.min, opacity.max, opacity.step, opacity.value]).toEqual(['range', '30', '100', '5', '70'])
      expect(opacity.getAttribute('aria-valuetext')).toBe('70%')
      fireEvent.change(size, { target: { value: 'large' } })
      fireEvent.change(opacity, { target: { value: '45' } })
      expect(screen.getByText('45%')).toBeTruthy()
      // The sample is the server's, asked for with what is in the fields now.
      await waitFor(() => expect(api.watermarkSample).toHaveBeenLastCalledWith('sky', 'bottom-right', 'Inter-Regular.ttf', 'large', 45))
      vi.mocked(api.updateConfig).mockResolvedValue({ ...config, watermark_text: 'sky', watermark_size: 'large', watermark_opacity: 45 })
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      await screen.findByText('Saved.')
      expect(vi.mocked(api.updateConfig).mock.calls[0]![0]).toEqual({ watermark_size: 'large', watermark_opacity: 45 })
      expect([size.value, opacity.value]).toEqual(['large', '45'])
    })

    it('keeps a saved font that is no longer bundled, and says so', async () => {
      vi.mocked(api.fonts).mockResolvedValue(FONTS)
      vi.mocked(api.config).mockResolvedValue({ ...config, watermark_font: 'Gone-Regular.ttf' })
      await mount()
      expect(font().value).toBe('Gone-Regular.ttf')
      expect(font().options[0]!.text).toBe('Gone-Regular.ttf (not installed)')
    })

    it('keeps the saved font when the font list did not load', async () => {
      vi.mocked(api.fonts).mockRejectedValue(new TypeError('Failed to fetch'))
      await mount()
      expect(font().disabled).toBe(true)
      expect(font().value).toBe('Inter-Regular.ttf')
    })

    it('fills the text with this site\'s address', async () => {
      await mount()
      fireEvent.click(screen.getByRole('button', { name: 'Use this site\'s address' }))
      expect(text().value).toBe(window.location.host)
    })

    it('saves the three settings that changed', async () => {
      await mount()
      vi.mocked(api.updateConfig).mockResolvedValue({ ...config, watermark_enabled: true, watermark_text: 'sky', watermark_corner: 'bottom-left' })
      fireEvent.change(text(), { target: { value: ' sky ' } })
      fireEvent.change(corner(), { target: { value: 'bottom-left' } })
      fireEvent.click(enabled())
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      await screen.findByText('Saved.')
      expect(vi.mocked(api.updateConfig).mock.calls[0]![0]).toEqual({
        watermark_enabled: true,
        watermark_text: 'sky',
        watermark_corner: 'bottom-left',
      })
      expect(text().value).toBe('sky')
    })

    it('shows the refusal when it is switched on without a text, and keeps the tick', async () => {
      await mount()
      vi.mocked(api.updateConfig).mockRejectedValue(new ApiError(422, 'Enter the watermark text before switching the watermark on.'))
      fireEvent.click(enabled())
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      expect(await screen.findByText('Enter the watermark text before switching the watermark on.')).toBeTruthy()
      expect(enabled().checked).toBe(true)
    })
  })

  describe('the unlabelled-zoom switch (#303)', () => {
    const zoom = () => screen.getByLabelText(/^\s*Unlabelled zoom/) as HTMLInputElement

    it('is off as loaded, says what it exposes, and saves alone when ticked', async () => {
      await mount()
      expect(zoom().checked).toBe(false)
      expect(
        screen.getByText(
          /Let visitors zoom the unlabelled photo at full resolution, and download it with Labels switched off\.\s+Anyone can then copy it\./,
        ),
      ).toBeTruthy()
      vi.mocked(api.updateConfig).mockResolvedValue({ ...config, public_plain_zoom: true })
      fireEvent.click(zoom())
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      await screen.findByText('Saved.')
      expect(vi.mocked(api.updateConfig).mock.calls[0]![0]).toEqual({ public_plain_zoom: true })
      expect(zoom().checked).toBe(true)
    })

    it('is disabled and named when the environment sets it', async () => {
      vi.mocked(api.config).mockResolvedValue({
        ...config,
        public_plain_zoom: true,
        locked: ['public_plain_zoom'],
        locked_by: { public_plain_zoom: 'ASTROCAPTION_PUBLIC_PLAIN_ZOOM' },
      })
      await mount()
      expect(zoom().checked).toBe(true)
      expect(zoom().disabled).toBe(true)
      expect(screen.getByText(/Set by ASTROCAPTION_PUBLIC_PLAIN_ZOOM/)).toBeTruthy()
    })

    it('cannot be turned while the public gallery is off, and keeps its value', async () => {
      vi.mocked(api.config).mockResolvedValue({ ...config, public_plain_zoom: true })
      await mount()
      fireEvent.click(screen.getByLabelText(/^\s*Public gallery/))
      expect(zoom().disabled).toBe(true)
      expect(zoom().checked).toBe(true)
      fireEvent.click(screen.getByLabelText(/^\s*Public gallery/))
      expect(zoom().disabled).toBe(false)
    })
  })

  it('the label threshold is shown as a percentage and saved as a number (#211)', async () => {
    await mount()
    const threshold = screen.getByLabelText(/^Label objects at least this large/) as HTMLInputElement
    expect(threshold.value).toBe('0.4')
    expect(threshold.step).toBe('any') // the API takes any value in range; 0.25 must not be refused by the browser
    vi.mocked(api.updateConfig).mockResolvedValue({ ...config, min_label_radius_percent: 1 })
    fireEvent.change(threshold, { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText('Saved.')
    expect(vi.mocked(api.updateConfig).mock.calls[0]![0]).toEqual({ min_label_radius_percent: 1 })
    expect(threshold.value).toBe('1')
  })

  it('the Catalogues panel holds the two visitor switches and saves only the one that changed (#302)', async () => {
    await mount()
    const panel = screen.getByRole('heading', { name: 'Catalogues' }).closest('section')!
    const completion = screen.getByLabelText(/^Show completion to visitors/) as HTMLInputElement
    const missing = screen.getByLabelText(/^Show missing entries to visitors/) as HTMLInputElement
    expect(panel.contains(completion) && panel.contains(missing)).toBe(true)
    expect(completion.checked).toBe(true)
    expect(missing.checked).toBe(false)
    vi.mocked(api.updateConfig).mockResolvedValue({ ...config, catalogues_show_missing: true, catalogues_show_completion: false })
    fireEvent.click(missing)
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText('Saved.')
    expect(vi.mocked(api.updateConfig).mock.calls[0]![0]).toEqual({ catalogues_show_missing: true })
    // The boxes follow what the server answered, not what was clicked.
    expect(missing.checked).toBe(true)
    expect(completion.checked).toBe(false)
  })

  describe('the Observing sites panel (#451)', () => {
    const home = { id: 'home', name: 'Home', latitude: 30.27, longitude: -97.74, time_zone: null, public_coordinates: false }
    const namibia = { id: 'namibia', name: 'Namibia', latitude: -23.24, longitude: 16.36, time_zone: 'Africa/Windhoek', public_coordinates: false }
    const equator = { id: 'equator', name: 'Equator', latitude: 0, longitude: 0, time_zone: null, public_coordinates: false }
    const withSites = { ...config, observer_sites: [home, namibia, equator], observer_default_site: 'namibia' }
    const withHome = { ...config, observer_sites: [home], observer_default_site: 'home' }
    const lines = () => [...document.querySelectorAll('.site-line')].map((line) => line.textContent!.replace(/\s+/g, ' ').trim())
    const opened = () => document.querySelector('.site-fields') as HTMLElement
    const fields = () => ({
      name: within(opened()).getByLabelText(/^Name/) as HTMLInputElement,
      latitude: within(opened()).getByLabelText(/^Latitude/) as HTMLInputElement,
      longitude: within(opened()).getByLabelText(/^Longitude/) as HTMLInputElement,
      zone: within(opened()).getByLabelText(/^Time zone/) as HTMLSelectElement,
    })
    const rule = () => ({
      altitude: screen.getByLabelText(/^Minimum altitude/) as HTMLInputElement,
      minutes: screen.getByLabelText(/^Minimum time above it/) as HTMLInputElement,
    })
    const edit = (name: string) => fireEvent.click(screen.getByRole('button', { name: `Edit ${name}` }))
    const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
    const bar = () => screen.queryByText(/Unsaved changes:/)
    const sent = () => vi.mocked(api.updateConfig).mock.calls.map(([body]) => body)

    it('comes after Catalogues, with no site and the default rule', async () => {
      await mount()
      const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
      expect(headings.indexOf('Observing sites')).toBe(headings.indexOf('Catalogues') + 1)
      expect(screen.getByText('No site yet.')).toBeTruthy()
      expect([rule().altitude.value, rule().minutes.value]).toEqual(['30', '30'])
      expect(bar()).toBeNull()
    })

    it('warns of sites config.json holds unread until a save of the sites has removed them (#488)', async () => {
      vi.mocked(api.config).mockResolvedValue({ ...withHome, observer_sites_unread: 2 })
      await mount()
      const note = () => document.querySelector('.site-unread')
      expect(note()!.textContent).toContain('2 sites in config.json were not read and are not shown.')
      expect(bar()).toBeNull() // a warning, not an unsaved change
      edit('Home')
      fireEvent.change(fields().name, { target: { value: 'Austin' } })
      expect(note()).not.toBeNull()
      const austin = { ...home, name: 'Austin' }
      vi.mocked(api.updateConfig).mockResolvedValue({ ...withHome, observer_sites: [austin], observer_sites_unread: 0 })
      press('Save changes')
      await screen.findByText('Saved.')
      // The save says which count it was shown, for the server to hold it to.
      expect(sent()).toEqual([{ observer_sites: [austin], observer_default_site: 'home', observer_sites_unread: 2 }])
      expect(note()).toBeNull()
      // And a count that arrives with a save's answer is shown as one read on opening is.
      fireEvent.change(fields().name, { target: { value: 'Home' } })
      vi.mocked(api.updateConfig).mockResolvedValue({ ...withHome, observer_sites_unread: 1 })
      press('Save changes')
      await waitFor(() => expect(note()!.textContent).toContain('1 site in config.json was not read'))
    })

    it('shows the saved sites with the default marked, 0 included, and the saved rule', async () => {
      vi.mocked(api.config).mockResolvedValue({ ...withSites, observer_min_altitude: 70, observer_min_minutes: 60 })
      await mount()
      expect(lines()).toEqual([
        "Home 30.27, −97.74 · this device's clock Edit",
        'Namibia Default −23.24, 16.36 · Africa/Windhoek Edit',
        "Equator 0.00, 0.00 · this device's clock Edit",
      ])
      expect([rule().altitude.value, rule().minutes.value]).toEqual(['70', '60'])
      expect(bar()).toBeNull()
    })

    it('saves a site that was added, typed and given a zone, and names the panel in the bar', async () => {
      vi.mocked(api.config).mockResolvedValue(withHome)
      await mount()
      press('+ Add a site')
      // Not sendable yet (it has no position), but it is the owner's unsaved work: the bar
      // says so, and with it come Discard and the question on leaving.
      expect(bar()!.textContent).toBe('Unsaved changes: Observing sites')
      fireEvent.change(fields().name, { target: { value: 'Gamsberg' } })
      fireEvent.change(fields().latitude, { target: { value: '-23.34' } })
      fireEvent.change(fields().longitude, { target: { value: '16.23' } })
      fireEvent.change(fields().zone, { target: { value: 'Africa/Windhoek' } })
      expect(bar()!.textContent).toBe('Unsaved changes: Observing sites')
      // Not saved before, so its id is made from the name it has when it is.
      const gamsberg = { id: 'gamsberg', name: 'Gamsberg', latitude: -23.34, longitude: 16.23, time_zone: 'Africa/Windhoek', public_coordinates: false }
      vi.mocked(api.updateConfig).mockResolvedValue({ ...withHome, observer_sites: [home, gamsberg] })
      press('Save changes')
      await screen.findByText('Saved.')
      expect(sent()).toEqual([{ observer_sites: [home, gamsberg], observer_default_site: 'home' }])
      expect(lines()[1]).toContain('Gamsberg −23.34, 16.23 · Africa/Windhoek')
      expect(fields().name.value).toBe('Gamsberg') // still open, on what the server answered
    })

    it('Make default alone is a change, sent with the list', async () => {
      vi.mocked(api.config).mockResolvedValue(withSites)
      await mount()
      edit('Home')
      press('Make default')
      expect(bar()!.textContent).toBe('Unsaved changes: Observing sites')
      vi.mocked(api.updateConfig).mockResolvedValue({ ...withSites, observer_default_site: 'home' })
      press('Save changes')
      await screen.findByText('Saved.')
      expect(sent()).toEqual([{ observer_sites: [home, namibia, equator], observer_default_site: 'home' }])
      expect(lines()[0]).toContain('Home Default')
    })

    it('Discard brings a removed site back, and its default with it', async () => {
      vi.mocked(api.config).mockResolvedValue(withSites)
      await mount()
      edit('Namibia')
      press('Remove site')
      expect(lines()).toHaveLength(2)
      expect(lines()[0]).toContain('Home Default')
      press('Discard')
      expect(lines()).toHaveLength(3)
      expect(lines()[1]).toContain('Namibia Default')
      expect(bar()).toBeNull()
      expect(api.updateConfig).not.toHaveBeenCalled()
    })

    it('removing the last site sends an empty list and no default', async () => {
      vi.mocked(api.config).mockResolvedValue(withHome)
      await mount()
      edit('Home')
      press('Remove site')
      vi.mocked(api.updateConfig).mockResolvedValue(config)
      press('Save changes')
      await screen.findByText('Saved.')
      expect(sent()).toEqual([{ observer_sites: [], observer_default_site: null }])
      expect(screen.getByText('No site yet.')).toBeTruthy()
    })

    it('typing a site back to what is saved leaves nothing to save', async () => {
      vi.mocked(api.config).mockResolvedValue(withHome)
      await mount()
      edit('Home')
      fireEvent.change(fields().latitude, { target: { value: '31' } })
      expect(bar()).not.toBeNull()
      fireEvent.change(fields().latitude, { target: { value: '30.270' } })
      expect(bar()).toBeNull()
    })

    it('a removal is still unsaved, and still asked about on leaving, after a site is added over it', async () => {
      vi.mocked(api.config).mockResolvedValue(withSites)
      const { router } = await mount()
      edit('Equator')
      press('Remove site')
      press('+ Add a site')
      expect(bar()!.textContent).toBe('Unsaved changes: Observing sites')
      await act(async () => void router.navigate('/elsewhere'))
      expect(screen.getByRole('dialog')).toBeTruthy()
      expect(router.state.location.pathname).toBe('/config')
    })

    it('a saved coordinate cleared by mistake can be discarded', async () => {
      vi.mocked(api.config).mockResolvedValue(withHome)
      await mount()
      edit('Home')
      fireEvent.change(fields().latitude, { target: { value: '' } })
      expect(bar()!.textContent).toBe('Unsaved changes: Observing sites')
      press('Discard')
      expect(fields().latitude.value).toBe('30.27')
      expect(bar()).toBeNull()
    })

    it('does not save a site with half a position: it stays open and the browser stops at the field', async () => {
      vi.mocked(api.config).mockResolvedValue(withHome)
      await mount()
      edit('Home')
      fireEvent.change(fields().longitude, { target: { value: '' } })
      press('Save changes')
      expect(api.updateConfig).not.toHaveBeenCalled()
      expect(fields().longitude.validity.valueMissing).toBe(true)
      press('Done editing Home')
      expect(opened()).not.toBeNull()
    })

    // #446: the browser's permission question can stay open across another action.
    describe('a device location that answers at an awkward moment', () => {
      type Ok = (position: { coords: { latitude: number; longitude: number } }) => void
      let answer: Ok = () => {}
      /** The page with Home saved and open, and its location asked for. */
      const asked = async () => {
        vi.mocked(api.config).mockResolvedValue(withHome)
        const page = await mount()
        edit('Home')
        vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition: (ok: Ok) => void (answer = ok) } })
        press("Use this device's location")
        expect(screen.getByRole('button', { name: 'Locating…' })).toBeTruthy()
        return page
      }
      const zurich = { coords: { latitude: 47.3769, longitude: 8.5417 } }
      const position = () => [fields().latitude.value, fields().longitude.value]
      const located = { ...home, latitude: 47.38, longitude: 8.54 }
      afterEach(() => vi.unstubAllGlobals())

      it('at an ordinary moment it fills the open site and the form reads as unsaved (#459)', async () => {
        await asked()
        expect(bar()).toBeNull()
        act(() => answer(zurich))
        expect(position()).toEqual(['47.38', '8.54'])
        expect(bar()!.textContent).toBe('Unsaved changes: Observing sites')
        vi.mocked(api.updateConfig).mockResolvedValue({ ...withHome, observer_sites: [located] })
        press('Save changes')
        await screen.findByText('Saved.')
        expect(sent()).toEqual([{ observer_sites: [located], observer_default_site: 'home' }])
      })

      it('during a save it is held, and fills the site as an unsaved change once the save has finished', async () => {
        const { title } = await asked()
        let land: (got: ConfigOut) => void = () => {}
        vi.mocked(api.updateConfig).mockReturnValue(new Promise((resolve) => (land = resolve)))
        fireEvent.change(title, { target: { value: 'New sky' } })
        press('Save changes')
        await screen.findByText('Saving…')
        act(() => answer(zurich))
        // Not under the save: what is being saved is what was on the page when it was asked for.
        expect(position()).toEqual(['30.27', '-97.74'])
        expect(screen.getByRole('button', { name: 'Locating…' })).toBeTruthy()
        await act(async () => land({ ...withHome, site_title: 'New sky' }))
        await waitFor(() => expect(position()).toEqual(['47.38', '8.54']))
        expect(bar()!.textContent).toBe('Unsaved changes: Observing sites')
        expect(screen.getByRole('button', { name: "Use this device's location" })).toBeTruthy()
        expect(sent()).toEqual([{ site_title: 'New sky' }])
      })

      it('a new site renamed while its first save runs is still the same line, and its held location reaches it', async () => {
        vi.mocked(api.config).mockResolvedValue(withHome)
        await mount()
        press('+ Add a site')
        fireEvent.change(fields().name, { target: { value: 'Namibia' } })
        fireEvent.change(fields().latitude, { target: { value: '-23.24' } })
        fireEvent.change(fields().longitude, { target: { value: '16.36' } })
        vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition: (ok: Ok) => void (answer = ok) } })
        press("Use this device's location")
        let land: (got: ConfigOut) => void = () => {}
        vi.mocked(api.updateConfig).mockReturnValue(new Promise((resolve) => (land = resolve)))
        press('Save changes')
        await screen.findByText('Saving…')
        const name = fields().name
        name.focus()
        fireEvent.change(name, { target: { value: 'Namibia farm' } }) // its id follows, for the moment
        act(() => answer(zurich))
        const saved = { id: 'namibia', name: 'Namibia', latitude: -23.24, longitude: 16.36, time_zone: null }
        await act(async () => land({ ...withHome, observer_sites: [home, saved] }))
        // What was saved is what is shown, as anywhere on this page; but the site is still
        // open, in the same box, and the location that was held for it fills it.
        await waitFor(() => expect(position()).toEqual(['47.38', '8.54']))
        expect(fields().name).toBe(name)
        expect(name.value).toBe('Namibia')
        expect(lines()).toHaveLength(2)
      })

      it('held through a save that fails, it still fills the site', async () => {
        const { title } = await asked()
        let fail: (err: unknown) => void = () => {}
        vi.mocked(api.updateConfig).mockReturnValue(new Promise((_, reject) => (fail = reject)))
        fireEvent.change(title, { target: { value: 'New sky' } })
        press('Save changes')
        await screen.findByText('Saving…')
        act(() => answer(zurich))
        expect(position()).toEqual(['30.27', '-97.74']) // held, as under a save that succeeds
        await act(async () => fail(new ApiError(500, 'The settings could not be saved.')))
        await waitFor(() => expect(position()).toEqual(['47.38', '8.54']))
        expect(title.value).toBe('New sky') // the edits the save did not keep are still there
        // The fill is not the owner's edit: it must not take away the reason the save failed.
        expect(screen.getByText('The settings could not be saved.')).toBeTruthy()
      })

      it('held through a save whose refresh failed, it does not take that notice away (#475)', { timeout: 10_000 }, async () => {
        const { title, refreshHealth } = await asked()
        refreshHealth.mockResolvedValue(null)
        let land: (got: ConfigOut) => void = () => {}
        vi.mocked(api.updateConfig).mockReturnValue(new Promise((resolve) => (land = resolve)))
        fireEvent.change(title, { target: { value: 'New sky' } })
        press('Save changes')
        await screen.findByText('Saving…')
        act(() => answer(zurich))
        await act(async () => land({ ...withHome, site_title: 'New sky' }))
        await waitFor(() => expect(position()[0]).toBe('47.38'))
        const both = 'Saved, but the rest of the site could not be refreshed; reload to see the new title or description. Unsaved changes: Observing sites'
        expect(screen.getByRole('status').textContent).toBe(both)
        // And not for three seconds only, as "Saved." is.
        await new Promise((resolve) => setTimeout(resolve, 3200))
        expect(screen.getByRole('status').textContent).toBe(both)
        // The owner's own next edit makes it stale, as it does "Saved.".
        fireEvent.change(title, { target: { value: 'Newer sky' } })
        expect(screen.getByRole('status').textContent).toBe('Unsaved changes: Site, Observing sites')
      })

      it('Discard in the moment before a held one fills abandons it too (#475)', async () => {
        const { title } = await asked()
        let fail: (err: unknown) => void = () => {}
        vi.mocked(api.updateConfig).mockReturnValue(new Promise((_, reject) => (fail = reject)))
        fireEvent.change(title, { target: { value: 'New sky' } })
        press('Save changes')
        await screen.findByText('Saving…')
        act(() => answer(zurich))
        // The fill waits a turn after the save's answer: hold the clock there.
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        await act(async () => fail(new ApiError(500, 'The settings could not be saved.')))
        expect(screen.getByRole('status').textContent).toBe('The settings could not be saved.')
        expect(position()).toEqual(['30.27', '-97.74'])
        press('Discard')
        act(() => void vi.runAllTimers())
        expect([title.value, ...position()]).toEqual(['Sky', '30.27', '-97.74'])
        expect(screen.getByRole('button', { name: "Use this device's location" })).toBeTruthy()
        expect(bar()).toBeNull()
      })

      it('held through a key removal that fails, it fills the site and the reason stays (#475)', async () => {
        vi.mocked(api.config).mockResolvedValue({ ...withHome, nova_api_key_set: true })
        await mount()
        edit('Home')
        vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition: (ok: Ok) => void (answer = ok) } })
        press("Use this device's location")
        let fail: (err: unknown) => void = () => {}
        vi.mocked(api.updateConfig).mockReturnValue(new Promise((_, reject) => (fail = reject)))
        press('Remove key')
        await screen.findByText('Saving…')
        act(() => answer(zurich))
        expect(position()).toEqual(['30.27', '-97.74'])
        await act(async () => fail(new ApiError(500, 'The settings could not be saved.')))
        await waitFor(() => expect(position()).toEqual(['47.38', '8.54']))
        expect(screen.getByRole('status').textContent).toBe('The settings could not be saved.')
        expect(screen.getByRole('button', { name: 'Remove key' })).toBeTruthy() // the key is still there
        expect(screen.getByRole('button', { name: 'Save changes' })).toBeTruthy() // and the site is unsaved
      })

      it('Discard hands the focus back to a field of the panel, as it does anywhere else (#351)', async () => {
        vi.mocked(api.config).mockResolvedValue(withHome)
        await mount()
        edit('Home')
        const { latitude } = fields()
        latitude.focus()
        fireEvent.change(latitude, { target: { value: '47.37' } })
        const discard = screen.getByRole('button', { name: 'Discard' })
        discard.focus()
        fireEvent.click(discard)
        await waitFor(() => expect(document.activeElement).toBe(fields().latitude))
        expect(fields().latitude).toBe(latitude) // the same field, not a new one in its place
      })

      it('Discard hands the focus back to the edited field when a site above it was removed too', async () => {
        vi.mocked(api.config).mockResolvedValue(withSites)
        await mount()
        edit('Home')
        press('Remove site')
        edit('Equator')
        const { name } = fields()
        name.focus()
        fireEvent.change(name, { target: { value: 'Quito' } })
        const discard = screen.getByRole('button', { name: 'Discard' })
        discard.focus()
        fireEvent.click(discard)
        // Home is back above it, and Equator is the same line it was: still open, the same box.
        await waitFor(() => expect(document.activeElement).toBe(fields().name))
        expect(fields().name).toBe(name)
        expect(name.value).toBe('Equator')
        expect(lines()).toHaveLength(3)
      })

      it('after Discard it is abandoned: the page stays as it was put back', async () => {
        const { title } = await asked()
        fireEvent.change(title, { target: { value: 'New sky' } })
        press('Discard')
        expect(title.value).toBe('Sky')
        // The wait is over with the request: the button can be pressed again.
        expect(screen.getByRole('button', { name: "Use this device's location" })).toBeTruthy()
        act(() => answer(zurich))
        expect(position()).toEqual(['30.27', '-97.74'])
        expect(bar()).toBeNull()
      })
    })
  })

  it('the Site panel has the version switch, on by default, and saves it switched off (#384)', async () => {
    await mount()
    const box = screen.getByLabelText(/^Show the version to visitors/) as HTMLInputElement
    expect(screen.getByRole('heading', { name: 'Site' }).closest('section')!.contains(box)).toBe(true)
    expect(box.checked).toBe(true)
    vi.mocked(api.updateConfig).mockResolvedValue({ ...config, show_version: false })
    fireEvent.click(box)
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText('Saved.')
    expect(vi.mocked(api.updateConfig).mock.calls[0]![0]).toEqual({ show_version: false })
    expect(box.checked).toBe(false)
  })

  // #348: the page never saves on its own, so what is not saved yet is always in view.
  describe('the Equipment and Photo details panels (#510)', () => {
    const s30 = { id: 's30', name: 'Seestar S30', description: 'ZWO smart scope' }
    const s50 = { id: 's50', name: 'Seestar S50 Pro', description: '' }
    const withScopes = { ...config, equipment: [s30, s50], equipment_default: 's30' }
    const lines = (heading: string) =>
      [...screen.getByRole('heading', { name: heading }).closest('section')!.querySelectorAll('.site-line')].map((line) => line.textContent!.replace(/\s+/g, ' ').trim())
    const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
    const bar = () => screen.queryByText(/Unsaved changes:/)
    const sent = () => vi.mocked(api.updateConfig).mock.calls.map(([body]) => body)
    const showScope = () => screen.getByLabelText(/^\s*Show the telescope on published photos/) as HTMLInputElement
    const showSite = () => screen.getByLabelText(/^\s*Show the observing site’s name on published photos/) as HTMLInputElement
    const inTitles = () => screen.getByLabelText(/^\s*Add them to titles and addresses/) as HTMLInputElement

    it('no longer says the switches wait for a later version, and says what a change does', async () => {
      await mount()
      expect(screen.queryByText(/upcoming version/)).toBeNull()
      expect(screen.getByText(/A change here changes the addresses of the photos it touches; the old addresses lead to the new ones\./)).toBeTruthy()
    })

    it('asks before removing a telescope photos use, with the count Config gave', async () => {
      vi.mocked(api.config).mockResolvedValue({ ...withScopes, equipment_use: { s50: 3 } })
      await mount()
      press('Edit Seestar S50 Pro')
      press('Remove telescope')
      expect(screen.getByText('3 photos use this telescope. Removing it leaves them with none.')).toBeTruthy()
      expect(bar()).toBeNull()
      press('Remove')
      expect(bar()!.textContent).toBe('Unsaved changes: Equipment')
    })

    it('come after Observing sites, in that order, before AI overview', async () => {
      await mount()
      const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
      const at = headings.indexOf('Observing sites')
      expect(headings.slice(at, at + 4)).toEqual(['Observing sites', 'Equipment', 'Photo details', 'AI overview'])
      expect(screen.getByText('No telescope yet.')).toBeTruthy()
      expect([showScope().checked, showSite().checked, inTitles().checked]).toEqual([false, false, false])
      expect(bar()).toBeNull()
    })

    it('saves a new telescope and the two show switches in one update, and names both panels', async () => {
      await mount()
      press('+ Add a telescope')
      const fields = document.querySelector('.site-fields') as HTMLElement
      fireEvent.change(within(fields).getByLabelText(/^Model/), { target: { value: 'Seestar S30' } })
      fireEvent.click(showScope())
      fireEvent.click(showSite())
      expect(bar()!.textContent).toBe('Unsaved changes: Equipment, Photo details')
      const saved = { id: 'seestar-s30', name: 'Seestar S30', description: '' }
      vi.mocked(api.updateConfig).mockResolvedValue({ ...config, equipment: [saved], equipment_default: 'seestar-s30', public_show_equipment: true, public_show_sites: true })
      press('Save changes')
      await screen.findByText('Saved.')
      expect(sent()).toEqual([{ equipment: [saved], equipment_default: 'seestar-s30', public_show_equipment: true, public_show_sites: true }])
      expect(lines('Equipment')).toEqual(['Seestar S30 Default Done'])
      expect(showScope().checked && showSite().checked).toBe(true)
    })

    it('shows the saved telescopes, and Discard brings back one removed with its default', async () => {
      vi.mocked(api.config).mockResolvedValue({ ...withScopes, public_show_equipment: true })
      await mount()
      expect(lines('Equipment')).toEqual(['Seestar S30 Default ZWO smart scope Edit', 'Seestar S50 Pro Edit'])
      press('Edit Seestar S30')
      press('Remove telescope')
      fireEvent.click(showScope())
      expect(lines('Equipment')).toEqual(['Seestar S50 Pro Default Edit'])
      expect(bar()!.textContent).toBe('Unsaved changes: Equipment, Photo details')
      press('Discard')
      expect(lines('Equipment')).toEqual(['Seestar S30 Default ZWO smart scope Edit', 'Seestar S50 Pro Edit'])
      expect(showScope().checked).toBe(true)
      expect(sent()).toEqual([])
    })

    it('a telescope with a blank name is unsaved work that Save does not send', async () => {
      vi.mocked(api.config).mockResolvedValue(withScopes)
      await mount()
      press('Edit Seestar S50 Pro')
      fireEvent.change(within(document.querySelector('.site-fields') as HTMLElement).getByLabelText(/^Model/), { target: { value: '' } })
      expect(bar()!.textContent).toBe('Unsaved changes: Equipment')
      // The browser stops the save at the blank field; nothing is sent.
      press('Save changes')
      expect(sent()).toEqual([])
      expect(bar()!.textContent).toBe('Unsaved changes: Equipment')
    })

    it('"Add them to titles" cannot be turned while both show switches are off, and says why', async () => {
      await mount()
      expect(inTitles().getAttribute('aria-disabled')).toBe('true')
      expect(inTitles().disabled).toBe(false)
      expect(screen.getByText('Switch on the telescope or the site name first.')).toBeTruthy()
      // Why it cannot be turned is the tick's own description, for a screen reader.
      expect(document.getElementById(inTitles().getAttribute('aria-describedby')!)!.textContent).toBe('Switch on the telescope or the site name first.')
      fireEvent.click(inTitles())
      expect(inTitles().checked).toBe(false)
      expect(bar()).toBeNull()
      fireEvent.click(showSite())
      expect(inTitles().getAttribute('aria-disabled')).toBe('false')
      expect(screen.queryByText('Switch on the telescope or the site name first.')).toBeNull()
      fireEvent.click(inTitles())
      expect(inTitles().checked).toBe(true)
      vi.mocked(api.updateConfig).mockResolvedValue({ ...config, public_show_sites: true, public_title_tags: true })
      press('Save changes')
      await screen.findByText('Saved.')
      expect(sent()).toEqual([{ public_show_sites: true, public_title_tags: true }])
    })

    it('switching off the last of the two show switches switches "Add them to titles" off with it', async () => {
      vi.mocked(api.config).mockResolvedValue({ ...config, public_show_equipment: true, public_show_sites: true, public_title_tags: true })
      await mount()
      fireEvent.click(showScope())
      expect(inTitles().checked).toBe(true) // the site's name is still shown
      fireEvent.click(showSite())
      expect(inTitles().checked).toBe(false)
      expect(inTitles().getAttribute('aria-disabled')).toBe('true')
      // It does not come back by itself when one is switched on again.
      fireEvent.click(showSite())
      expect(inTitles().checked).toBe(false)
      fireEvent.click(showSite())
      vi.mocked(api.updateConfig).mockResolvedValue(config)
      press('Save changes')
      await screen.findByText('Saved.')
      expect(sent()).toEqual([{ public_show_equipment: false, public_show_sites: false, public_title_tags: false }])
    })

    it('"Add them to titles" can always be switched off, even while it cannot be switched on', async () => {
      vi.mocked(api.config).mockResolvedValue({ ...config, public_title_tags: true })
      await mount()
      expect(inTitles().checked).toBe(true)
      expect(screen.getByText('Switch on the telescope or the site name first.')).toBeTruthy()
      fireEvent.click(inTitles())
      expect(inTitles().checked).toBe(false)
      expect(bar()!.textContent).toBe('Unsaved changes: Photo details')
      fireEvent.click(inTitles()) // and not back on
      expect(inTitles().checked).toBe(false)
    })

    it('a site’s coordinates tick is saved with the sites', async () => {
      const home = { id: 'home', name: 'Home', latitude: 30.27, longitude: -97.74, time_zone: null, public_coordinates: false }
      vi.mocked(api.config).mockResolvedValue({ ...config, observer_sites: [home], observer_default_site: 'home' })
      await mount()
      press('Edit Home')
      fireEvent.click(screen.getByLabelText(/^\s*Visitors may see the coordinates/))
      expect(bar()!.textContent).toBe('Unsaved changes: Observing sites')
      expect(lines('Observing sites')[0]).toContain('coordinates public')
      vi.mocked(api.updateConfig).mockResolvedValue({ ...config, observer_sites: [{ ...home, public_coordinates: true }], observer_default_site: 'home' })
      press('Save changes')
      await screen.findByText('Saved.')
      expect(sent()).toEqual([{ observer_sites: [{ ...home, public_coordinates: true }], observer_default_site: 'home' }])
    })
  })

  describe('the AI overview panel (#385)', () => {
    const box = () => screen.getByLabelText(/^\s*Write AI overviews/) as HTMLInputElement

    it('sits between Photo details and Solver', async () => {
      await mount()
      const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
      const at = headings.indexOf('AI overview')
      expect([headings[at - 1], headings[at + 1]]).toEqual(['Photo details', 'Solver'])
    })

    it('shows what is saved; a change raises the bar by its name and is saved alone', async () => {
      await mount()
      expect(box().checked).toBe(false)
      expect((screen.getByLabelText(/Monthly budget/) as HTMLInputElement).value).toBe('5')
      vi.mocked(api.updateConfig).mockResolvedValue({ ...config, ai_overview_enabled: true })
      fireEvent.click(box())
      expect(screen.getByText(/Unsaved changes/).textContent).toContain('AI overview')
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      await screen.findByText('Saved.')
      expect(vi.mocked(api.updateConfig)).toHaveBeenCalledWith({ ai_overview_enabled: true })
      expect(box().checked).toBe(true)
    })

    it('Discard puts its settings back', async () => {
      await mount()
      fireEvent.click(box())
      fireEvent.change(screen.getByLabelText(/Monthly budget/), { target: { value: '9' } })
      fireEvent.change(screen.getByLabelText('Claude key'), { target: { value: 'sk-x' } })
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
      expect(box().checked).toBe(false)
      expect((screen.getByLabelText(/Monthly budget/) as HTMLInputElement).value).toBe('5')
      expect((screen.getByLabelText('Claude key') as HTMLInputElement).value).toBe('')
      expect(vi.mocked(api.updateConfig)).not.toHaveBeenCalled()
    })

    it('a typed key is saved trimmed and the field is emptied', async () => {
      await mount()
      vi.mocked(api.updateConfig).mockResolvedValue({ ...config, anthropic_api_key_set: true })
      fireEvent.change(screen.getByLabelText('Claude key'), { target: { value: ' sk-x ' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      await screen.findByText('Saved.')
      expect(vi.mocked(api.updateConfig)).toHaveBeenCalledWith({ anthropic_api_key: 'sk-x' })
      expect((screen.getByLabelText('Replace Claude key') as HTMLInputElement).value).toBe('')
      await waitFor(() => expect(api.aiModels).toHaveBeenCalled()) // the key's models, now that there is one
    })

    it('Remove Claude key removes that key alone and keeps unsaved edits elsewhere', async () => {
      vi.mocked(api.config).mockResolvedValue({ ...config, anthropic_api_key_set: true, nova_api_key_set: true })
      const { title } = await mount()
      vi.mocked(api.updateConfig).mockResolvedValue({ ...config, nova_api_key_set: true })
      fireEvent.change(title, { target: { value: 'New sky' } })
      fireEvent.click(screen.getByRole('button', { name: 'Remove Claude key' }))
      await screen.findByText(/Claude API key not set/)
      expect(vi.mocked(api.updateConfig)).toHaveBeenCalledWith({ anthropic_api_key: null })
      expect(title.value).toBe('New sky')
      expect(screen.getByText(/Unsaved changes: Site/)).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Remove Claude key' })).toBeNull()
      expect(screen.getByRole('button', { name: 'Remove key' })).toBeTruthy() // nova's is untouched
    })

    it('Remove Claude key hands the focus to its field when the button leaves', async () => {
      vi.mocked(api.config).mockResolvedValue({ ...config, anthropic_api_key_set: true })
      await mount()
      vi.mocked(api.updateConfig).mockResolvedValue(config)
      const remove = screen.getByRole('button', { name: 'Remove Claude key' })
      remove.focus()
      fireEvent.click(remove)
      // Generous waits: with every test file's worker starting at once, this file's focus tests
      // have run out of the default second on a busy machine (#389).
      await screen.findByText('Key removed.', {}, { timeout: 5000 })
      await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Claude key')), { timeout: 5000 })
    })
  })

  describe('unsaved changes', () => {
    /** The bar's words, or null while it has none: the status region itself never leaves the page (#351). */
    const bar = () => {
      const region = screen.getByRole('status')
      return region.textContent ? region : null
    }
    const missing = () => screen.getByLabelText(/^\s*Show missing entries to visitors/)

    it('no bar and no Save button while the page matches what is saved', async () => {
      await mount()
      expect(bar()).toBeNull()
      expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()
    })

    it('an edit raises the bar and names its panel; editing back lowers it', async () => {
      const { title } = await mount()
      fireEvent.change(title, { target: { value: 'New sky' } })
      expect(bar()!.textContent).toContain('Unsaved changes: Site')
      fireEvent.click(missing())
      expect(bar()!.textContent).toContain('Unsaved changes: Site, Catalogues')
      fireEvent.click(missing())
      fireEvent.change(title, { target: { value: 'Sky' } })
      expect(bar()).toBeNull()
    })

    it('the status region is in the page before it has anything to say, and is the one that speaks (#351)', async () => {
      const { title } = await mount()
      const region = screen.getByRole('status')
      expect(region.textContent).toBe('')
      fireEvent.change(title, { target: { value: 'New sky' } })
      expect(screen.getByRole('status')).toBe(region)
      expect(region.textContent).toBe('Unsaved changes: Site') // the words alone, not the buttons
    })

    it('a saved title with spaces around it is not an unsaved change (#351)', async () => {
      vi.mocked(api.config).mockResolvedValue({ ...config, site_title: ' Sky ', watermark_text: ' me ' })
      await mount()
      expect(bar()).toBeNull()
    })

    it('the focus goes back to the field that was edited, not the last one passed on the way to the bar (#351)', async () => {
      const { title } = await mount()
      title.focus()
      fireEvent.change(title, { target: { value: 'New sky' } })
      screen.getByLabelText('Key').focus() // Tab passes the fields after the edited one
      const discard = screen.getByRole('button', { name: 'Discard' })
      discard.focus()
      fireEvent.click(discard)
      expect(document.activeElement).toBe(title)
    })

    it('Discard and a save that landed hand the focus back to the field the owner came from (#351)', async () => {
      const { title } = await mount()
      vi.mocked(api.updateConfig).mockResolvedValue({ ...config, site_title: 'Newer sky' })
      const use = (name: string) => {
        const button = screen.getByRole('button', { name })
        button.focus()
        fireEvent.click(button)
      }
      title.focus()
      fireEvent.change(title, { target: { value: 'New sky' } })
      use('Discard')
      // The focus is handed back in an effect, which can run a moment after the bar has gone:
      // in a full run on a busy machine the assertion once got there first (as in #360).
      await waitFor(() => expect(document.activeElement).toBe(title))
      fireEvent.change(title, { target: { value: 'Newer sky' } })
      use('Save changes')
      await screen.findByText('Saved.')
      await waitFor(() => expect(document.activeElement).toBe(title))
    })

    it('a refused save leaves the focus on Save changes', async () => {
      const { title } = await mount()
      vi.mocked(api.updateConfig).mockRejectedValue(new ApiError(500, 'The settings could not be saved.'))
      title.focus()
      fireEvent.change(title, { target: { value: 'New sky' } })
      const save = screen.getByRole('button', { name: 'Save changes' })
      save.focus()
      fireEvent.click(save)
      await screen.findByText('The settings could not be saved.')
      await waitFor(() => expect(document.activeElement).toBe(save))
    })

    it('while a save runs the buttons only look disabled, so the focus has nowhere to fall (#389)', async () => {
      // A browser (and jsdom, at its next frame) takes the focus off a button that becomes
      // disabled and leaves it on the body: after a refused save it was lost for good.
      let refuse!: (reason: Error) => void
      vi.mocked(api.updateConfig).mockReturnValue(new Promise((_, reject) => (refuse = reject)))
      const { title } = await mount()
      fireEvent.change(title, { target: { value: 'New sky' } })
      const save = screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement
      const discard = screen.getByRole('button', { name: 'Discard' }) as HTMLButtonElement
      save.focus()
      fireEvent.click(save)
      await screen.findByText('Saving…')
      expect([save.disabled, save.getAttribute('aria-disabled')]).toEqual([false, 'true'])
      expect([discard.disabled, discard.getAttribute('aria-disabled')]).toEqual([false, 'true'])
      // Long enough for a frame to pass: the focus is still on the button.
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(document.activeElement).toBe(save)
      // Pressed again, or Discard, meanwhile: nothing more is sent, nothing is put back.
      fireEvent.click(save)
      fireEvent.click(discard)
      expect(api.updateConfig).toHaveBeenCalledTimes(1)
      expect(title.value).toBe('New sky')
      await act(async () => refuse(new ApiError(500, 'The settings could not be saved.')))
      expect(document.activeElement).toBe(save)
      expect(save.getAttribute('aria-disabled')).toBe('false')
    })

    it('Discard puts every field back and sends nothing', async () => {
      const { title } = await mount()
      fireEvent.change(title, { target: { value: 'New sky' } })
      fireEvent.click(missing())
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
      expect(title.value).toBe('Sky')
      expect((missing() as HTMLInputElement).checked).toBe(false)
      expect(bar()).toBeNull()
      expect(api.updateConfig).not.toHaveBeenCalled()
    })

    it('"Saved." leaves with the bar after three seconds', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      const { title } = await mount()
      vi.mocked(api.updateConfig).mockResolvedValue({ ...config, site_title: 'New sky' })
      fireEvent.change(title, { target: { value: 'New sky' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      await screen.findByText('Saved.')
      expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()
      await act(() => vi.advanceTimersByTimeAsync(2900))
      expect(bar()).not.toBeNull()
      await act(() => vi.advanceTimersByTimeAsync(200))
      expect(bar()).toBeNull()
    })

    it('"Saved, but the rest of the site could not be refreshed" does not leave by itself: it is dismissed (#475)', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      const { title, refreshHealth } = await mount()
      refreshHealth.mockResolvedValue(null)
      vi.mocked(api.updateConfig).mockResolvedValue({ ...config, site_title: 'New sky' })
      fireEvent.change(title, { target: { value: 'New sky' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      const notice = /^Saved, but the rest of the site could not be refreshed/
      await screen.findByText(notice)
      // It asks for something to be done (a reload), so three seconds is not long enough to read it in.
      await act(() => vi.advanceTimersByTimeAsync(10_000))
      expect(screen.getByText(notice)).toBeTruthy()
      // Reached by the keyboard: when the button leaves with its message, the focus goes back
      // to the field that was edited, as it does for a refused save's Dismiss (#351).
      const dismiss = screen.getByRole('button', { name: 'Dismiss' })
      dismiss.focus()
      fireEvent.click(dismiss)
      expect(screen.queryByText(notice)).toBeNull()
      expect(document.querySelector('.unsaved-bar')!.classList.contains('shown')).toBe(false)
      await waitFor(() => expect(document.activeElement).toBe(title))
    })

    it('the focus is not fetched back later, once the owner has taken it out of the form (#475)', async () => {
      // Save pressed with the keyboard; while it runs the focus goes to a link in the site
      // header, which is outside the form. That it was once in the bar is then no reason to
      // move it when "Saved." comes or goes.
      vi.useFakeTimers({ shouldAdvanceTime: true })
      const header = document.body.appendChild(document.createElement('button'))
      try {
        const { title } = await mount()
        let land: (got: ConfigOut) => void = () => {}
        vi.mocked(api.updateConfig).mockReturnValue(new Promise((resolve) => (land = resolve)))
        fireEvent.change(title, { target: { value: 'New sky' } })
        const save = screen.getByRole('button', { name: 'Save changes' })
        save.focus()
        fireEvent.click(save)
        await screen.findByText('Saving…')
        header.focus()
        await act(async () => land({ ...config, site_title: 'New sky' }))
        await screen.findByText('Saved.')
        expect(document.activeElement).toBe(header)
        header.blur() // a click on the empty page
        expect(document.activeElement).toBe(document.body)
        await act(() => vi.advanceTimersByTimeAsync(3200)) // "Saved." leaves
        expect(screen.queryByText('Saved.')).toBeNull()
        expect(document.activeElement).toBe(document.body)
      } finally {
        header.remove()
      }
    })

    it('a refused save keeps the bar, its buttons and the reason; the next edit clears the reason', async () => {
      const { title } = await mount()
      vi.mocked(api.updateConfig).mockRejectedValue(new ApiError(500, 'The settings could not be saved: the disk holding ./data is full.'))
      fireEvent.change(title, { target: { value: 'New sky' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      await screen.findByText('The settings could not be saved: the disk holding ./data is full.')
      expect(bar()!.textContent).toContain('the disk holding ./data is full')
      expect(screen.getByRole('button', { name: 'Discard' })).toBeTruthy()
      fireEvent.change(title, { target: { value: 'Newer sky' } })
      expect(bar()!.textContent).toContain('Unsaved changes: Site')
      expect(bar()!.textContent).not.toContain('disk')
    })

    it('a key typed and cleared, or only spaces, is not a change', async () => {
      await mount()
      const key = screen.getByLabelText('Key')
      fireEvent.change(key, { target: { value: 'abc' } })
      expect(bar()!.textContent).toContain('Unsaved changes: Solver')
      fireEvent.change(key, { target: { value: '   ' } })
      expect(bar()).toBeNull()
    })

    it('Remove key keeps unsaved edits elsewhere and the bar that names them', async () => {
      vi.mocked(api.config).mockResolvedValue({ ...config, nova_api_key_set: true })
      const { title } = await mount()
      vi.mocked(api.updateConfig).mockResolvedValue({ ...config, nova_api_key_set: false })
      fireEvent.change(title, { target: { value: 'New sky' } })
      fireEvent.click(screen.getByRole('button', { name: 'Remove key' }))
      await screen.findByText(/nova\.astrometry\.net key not set/)
      expect(vi.mocked(api.updateConfig)).toHaveBeenCalledWith({ nova_api_key: null })
      expect(title.value).toBe('New sky')
      expect(bar()!.textContent).toContain('Unsaved changes: Site')
    })

    it('Remove key hands the focus to the Key field when the button leaves (#360)', async () => {
      vi.mocked(api.config).mockResolvedValue({ ...config, nova_api_key_set: true })
      await mount()
      vi.mocked(api.updateConfig).mockResolvedValue({ ...config, nova_api_key_set: false })
      const remove = screen.getByRole('button', { name: 'Remove key' })
      remove.focus()
      fireEvent.click(remove)
      await screen.findByText('Key removed.')
      // The focus is handed on in an effect, which can run a moment after the words are in the
      // page: on a busy CI runner the assertion once got there first.
      await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Key')))
    })

    it('while a key is being removed its button only looks disabled, and keeps the focus (#418)', async () => {
      vi.mocked(api.config).mockResolvedValue({ ...config, nova_api_key_set: true })
      await mount()
      let land!: (got: typeof config) => void
      let refuse!: (reason: Error) => void
      vi.mocked(api.updateConfig).mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)))
      const remove = screen.getByRole('button', { name: 'Remove key' }) as HTMLButtonElement
      remove.focus()
      fireEvent.click(remove)
      await screen.findByText('Saving…')
      expect([remove.disabled, remove.getAttribute('aria-disabled')]).toEqual([false, 'true'])
      await new Promise((resolve) => setTimeout(resolve, 60)) // a frame passes
      expect(document.activeElement).toBe(remove)
      fireEvent.click(remove) // pressed again meanwhile: nothing more is sent
      expect(api.updateConfig).toHaveBeenCalledTimes(1)
      // Refused: the focus is where it was, on the button.
      await act(async () => refuse(new ApiError(500, 'The key could not be removed.')))
      expect(document.activeElement).toBe(remove)
      // Removed, after a wait of several frames: the button leaves and the Key field has it.
      vi.mocked(api.updateConfig).mockReturnValueOnce(new Promise((resolve) => (land = resolve)))
      fireEvent.click(remove)
      await new Promise((resolve) => setTimeout(resolve, 60))
      await act(async () => land({ ...config, nova_api_key_set: false }))
      await screen.findByText('Key removed.')
      await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Key')))
    })

    it('Remove key pressed without taking the focus (a touch, Safari) does not move it (#360)', async () => {
      vi.mocked(api.config).mockResolvedValue({ ...config, nova_api_key_set: true })
      await mount()
      vi.mocked(api.updateConfig).mockResolvedValue({ ...config, nova_api_key_set: false })
      fireEvent.click(screen.getByRole('button', { name: 'Remove key' }))
      await screen.findByText('Key removed.')
      await act(async () => {}) // let the effect that would move it run
      expect(document.activeElement).toBe(document.body)
    })

    it('Remove key leaves the focus where the owner has moved it meanwhile (#360)', async () => {
      vi.mocked(api.config).mockResolvedValue({ ...config, nova_api_key_set: true })
      const { title } = await mount()
      vi.mocked(api.updateConfig).mockResolvedValue({ ...config, nova_api_key_set: false })
      const remove = screen.getByRole('button', { name: 'Remove key' })
      remove.focus()
      fireEvent.click(remove)
      title.focus()
      await screen.findByText('Key removed.')
      await act(async () => {}) // let the effect that would move it run
      expect(document.activeElement).toBe(title)
    })

    describe('an edit made in a colour picker (#360)', () => {
      const swatch = () => screen.getByRole('button', { name: /^Text colour/ })
      const discardFromBar = () => {
        screen.getByLabelText('Key').focus() // Tab passes the fields after the picker, which closes
        const discard = screen.getByRole('button', { name: 'Discard' })
        discard.focus()
        fireEvent.click(discard)
      }

      it('a typed hex: the focus goes back to the swatch, the picker\'s own field being gone', async () => {
        const { title } = await mount()
        title.focus()
        fireEvent.change(title, { target: { value: 'New sky' } }) // an earlier edit, not the last
        fireEvent.click(swatch())
        const hex = within(screen.getByRole('dialog')).getByRole('textbox')
        hex.focus()
        fireEvent.change(hex, { target: { value: '#ff8800' } })
        expect(bar()!.textContent).toContain('Default labels')
        discardFromBar()
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(document.activeElement).toBe(swatch())
      })

      it('a colour picked on the surface, which is no form field: the swatch again', async () => {
        const { title } = await mount()
        title.focus()
        fireEvent.change(title, { target: { value: 'New sky' } })
        fireEvent.click(swatch())
        const surface = within(screen.getByRole('dialog')).getByRole('slider', { name: 'Color' })
        surface.focus()
        fireEvent.keyDown(surface, { key: 'ArrowDown', keyCode: 40 })
        expect(bar()!.textContent).toContain('Default labels')
        discardFromBar()
        expect(document.activeElement).toBe(swatch())
      })
    })

    it('a failed Remove key on a clean page shows the reason, which can be dismissed', async () => {
      vi.mocked(api.config).mockResolvedValue({ ...config, nova_api_key_set: true })
      await mount()
      vi.mocked(api.updateConfig).mockRejectedValue(new ApiError(500, 'The settings could not be saved.'))
      fireEvent.click(screen.getByRole('button', { name: 'Remove key' }))
      await screen.findByText('The settings could not be saved.')
      expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
      expect(bar()).toBeNull()
      expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull()
    })

    it('warns on closing the tab only while unsaved', async () => {
      const { title } = await mount()
      const closing = () => {
        const e = new Event('beforeunload', { cancelable: true })
        window.dispatchEvent(e)
        return e.defaultPrevented
      }
      expect(closing()).toBe(false)
      fireEvent.change(title, { target: { value: 'New sky' } })
      expect(closing()).toBe(true)
      fireEvent.change(title, { target: { value: 'Sky' } })
      expect(closing()).toBe(false)
    })
  })

  // #348: a navigation that would drop unsaved changes is a decision, not an accident.
  describe('leaving with unsaved changes', () => {
    const REFUSED = 'The settings could not be saved: the disk holding ./data is full.'
    type Mounted = Awaited<ReturnType<typeof mount>>
    const leave = (router: Mounted['router'], to = '/gallery') => act(() => router.navigate(to))
    const dialog = () => screen.getByRole('dialog', { name: 'You have unsaved changes' })
    const answer = (name: string) => fireEvent.click(within(dialog()).getByRole('button', { name }))
    /** An edited page, a navigation away, and the question on screen. */
    async function asked(value = 'New sky') {
      const mounted = await mount()
      fireEvent.change(mounted.title, { target: { value } })
      await leave(mounted.router)
      return mounted
    }

    it('a clean page is left without a question', async () => {
      const { router } = await mount()
      await leave(router)
      expect(screen.getByText('elsewhere')).toBeTruthy()
    })

    it('asks, and Stay keeps the page and the edit', async () => {
      const { title, router } = await asked()
      expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Stay' }))
      answer('Stay')
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(title.value).toBe('New sky')
      expect(router.state.location.pathname).toBe('/config')
    })

    it('Escape is Stay', async () => {
      const { router } = await asked()
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(router.state.location.pathname).toBe('/config')
      expect(screen.getByRole('status').textContent).toContain('Unsaved changes: Site')
    })

    it('Stay and Escape hand the focus back to where it was when the question opened (#351)', async () => {
      const { title, router } = await mount()
      title.focus()
      fireEvent.change(title, { target: { value: 'New sky' } })
      await leave(router)
      answer('Stay')
      expect(document.activeElement).toBe(title)
      await leave(router)
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      expect(document.activeElement).toBe(title)
    })

    it('a field the browser will not accept keeps the focus the browser gave it (#351)', async () => {
      const { title, router } = await mount()
      const key = screen.getByLabelText('Key') // any field but the one the focus came from
      title.focus()
      fireEvent.change(title, { target: { value: '' } })
      await leave(router)
      // jsdom's reportValidity does not move the focus as a browser does; stand in for it.
      const report = vi.spyOn(HTMLFormElement.prototype, 'reportValidity').mockImplementation(() => {
        key.focus()
        return false
      })
      try {
        answer('Save and leave')
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(document.activeElement).toBe(key)
      } finally {
        report.mockRestore()
      }
    })

    it('during a save the question holds the focus and Tab goes nowhere; a refusal gives it back to Stay (#351)', async () => {
      let refuse!: (reason: Error) => void
      vi.mocked(api.updateConfig).mockReturnValue(new Promise((_, reject) => (refuse = reject)))
      const { title, router } = await mount()
      fireEvent.change(title, { target: { value: 'New sky' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      await leave(router) // the save is still running: the three answers are disabled
      expect(document.activeElement).toBe(dialog())
      expect(fireEvent.keyDown(dialog(), { key: 'Tab' })).toBe(false) // the key was spent
      expect(fireEvent.keyDown(dialog(), { key: 'Tab', shiftKey: true })).toBe(false)
      await act(async () => refuse(new ApiError(500, REFUSED)))
      expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Stay' }))
    })

    it('Leave without saving goes, sending nothing', async () => {
      await asked()
      answer('Leave without saving')
      expect(await screen.findByText('elsewhere')).toBeTruthy()
      expect(api.updateConfig).not.toHaveBeenCalled()
    })

    it('Save and leave saves, then goes', async () => {
      vi.mocked(api.updateConfig).mockResolvedValue({ ...config, site_title: 'New sky' })
      await asked()
      answer('Save and leave')
      expect(await screen.findByText('elsewhere')).toBeTruthy()
      expect(vi.mocked(api.updateConfig).mock.calls).toEqual([[{ site_title: 'New sky' }]])
    })

    it('Save and leave with a device location held leaves, and the location is not saved (#475)', async () => {
      type Ok = (position: { coords: { latitude: number; longitude: number } }) => void
      let found: Ok = () => {}
      vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition: (ok: Ok) => void (found = ok) } })
      try {
        let land!: (fresh: ConfigOut) => void
        vi.mocked(api.updateConfig).mockReturnValue(new Promise((resolve) => (land = resolve)))
        const saved = { ...config, observer_sites: [{ id: 'home', name: 'Home', latitude: 30.27, longitude: -97.74, time_zone: null }], observer_default_site: 'home' }
        vi.mocked(api.config).mockResolvedValue(saved)
        const { router } = await mount()
        fireEvent.click(screen.getByRole('button', { name: 'Edit Home' }))
        fireEvent.click(screen.getByRole('button', { name: "Use this device's location" }))
        fireEvent.change(screen.getByLabelText('Site title'), { target: { value: 'New sky' } })
        await leave(router)
        answer('Save and leave')
        act(() => found({ coords: { latitude: 47.3769, longitude: 8.5417 } })) // during the save: held
        await act(async () => land({ ...saved, site_title: 'New sky' }))
        expect(await screen.findByText('elsewhere')).toBeTruthy()
        expect(vi.mocked(api.updateConfig).mock.calls).toEqual([[{ site_title: 'New sky' }]])
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('Save and leave stays when the save is refused, with the reason in the bar', async () => {
      vi.mocked(api.updateConfig).mockRejectedValue(new ApiError(500, REFUSED))
      const { title, router } = await asked()
      answer('Save and leave')
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(screen.getByRole('status').textContent).toContain(REFUSED)
      expect(router.state.location.pathname).toBe('/config')
      expect(title.value).toBe('New sky')
    })

    it('Save and leave with an invalid field stays and sends nothing', async () => {
      const { router } = await asked('') // the title is required
      answer('Save and leave')
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(router.state.location.pathname).toBe('/config')
      expect(api.updateConfig).not.toHaveBeenCalled()
    })

    it('a save already running when the owner clicks away is waited for, then the page is left', async () => {
      const { title, router } = await mount()
      let land!: (fresh: ConfigOut) => void
      vi.mocked(api.updateConfig).mockReturnValue(new Promise((resolve) => (land = resolve)))
      fireEvent.change(title, { target: { value: 'New sky' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      await leave(router) // still unsaved as far as the page knows: held
      expect(within(dialog()).getByText('Saving your changes…')).toBeTruthy()
      await act(async () => land({ ...config, site_title: 'New sky' }))
      // Nothing is unsaved any more, so there is nothing left to ask: no stale question, no second save.
      expect(await screen.findByText('elsewhere')).toBeTruthy()
      expect(vi.mocked(api.updateConfig).mock.calls).toEqual([[{ site_title: 'New sky' }]])
    })

    it('a save already running that is refused leaves the question, answerable, with the reason in the bar', async () => {
      const { title, router } = await mount()
      let refuse!: (reason: Error) => void
      vi.mocked(api.updateConfig).mockReturnValue(new Promise((_, reject) => (refuse = reject)))
      fireEvent.change(title, { target: { value: 'New sky' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      await leave(router)
      await act(async () => refuse(new ApiError(500, REFUSED)))
      expect(within(dialog()).getByText('Not saved yet: Site.')).toBeTruthy()
      expect(screen.getByRole('status').textContent).toContain(REFUSED)
      answer('Stay')
      expect(router.state.location.pathname).toBe('/config')
    })

    it('never blocks the way to the login page', async () => {
      const { title, router } = await mount()
      fireEvent.change(title, { target: { value: 'New sky' } })
      await leave(router, '/login') // signed out or the session ended: nothing can be saved any more
      expect(screen.getByText('login page')).toBeTruthy()
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('keeps Tab inside the question', async () => {
      await asked()
      const buttons = within(dialog()).getAllByRole('button')
      expect(buttons.map((b) => b.textContent)).toEqual(['Stay', 'Leave without saving', 'Save and leave'])
      buttons.at(-1)!.focus()
      fireEvent.keyDown(buttons.at(-1)!, { key: 'Tab' })
      expect(document.activeElement).toBe(buttons[0])
      fireEvent.keyDown(buttons[0]!, { key: 'Tab', shiftKey: true })
      expect(document.activeElement).toBe(buttons.at(-1))
    })
  })
})
