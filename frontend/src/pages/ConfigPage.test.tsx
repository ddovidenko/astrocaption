// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api, type ConfigOut, type FontOut } from '../api'
import ConfigPage from './ConfigPage'

// The config page's component test (#47): what the Playwright smoke test does not pin. A save
// the server refused keeps the owner's edits on the page with the message; a save that landed
// adopts the response; a field the environment pins is disabled and never leaves the page.
vi.mock('../api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api')>()
  return { ...real, api: { ...real.api, config: vi.fn(), fonts: vi.fn(), updateConfig: vi.fn(), watermarkSample: vi.fn() } }
})

const config: ConfigOut = {
  site_title: 'Sky',
  max_upload_mb: 60,
  public_gallery_enabled: true,
  public_plain_zoom: false,
  watermark_enabled: false,
  watermark_text: '',
  watermark_corner: 'bottom-right',
  watermark_font: 'Inter-Regular.ttf',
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
}

beforeEach(() => {
  vi.mocked(api.config).mockResolvedValue(config)
  vi.mocked(api.fonts).mockResolvedValue([])
})
afterEach(() => {
  cleanup()
  vi.mocked(api.config).mockReset()
  vi.mocked(api.fonts).mockReset()
  vi.mocked(api.updateConfig).mockReset()
})

async function mount() {
  const refreshHealth = vi.fn().mockResolvedValue({})
  render(<ConfigPage refreshHealth={refreshHealth} />)
  const title = (await screen.findByLabelText('Site title')) as HTMLInputElement
  return { title, refreshHealth }
}

describe('ConfigPage', () => {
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
      expect(screen.getByText(/Let visitors zoom the unlabelled photo at full resolution\. Anyone can then copy it\./)).toBeTruthy()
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
})
