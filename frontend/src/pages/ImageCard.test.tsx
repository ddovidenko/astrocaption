// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, type ImageOut } from '../api'
import { ImageCard, UploadPanel } from './ImagesPage'

vi.mock('../api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api')>()
  return { ...real, api: { ...real.api, setPublished: vi.fn(), resolve: vi.fn(), upload: vi.fn(), galleryRetry: vi.fn(), setTags: vi.fn() } }
})

afterEach(() => {
  cleanup()
  vi.mocked(api.setPublished).mockReset()
  vi.mocked(api.resolve).mockReset()
  vi.mocked(api.upload).mockReset()
  vi.mocked(api.galleryRetry).mockReset()
  vi.mocked(api.setTags).mockReset()
})

function image(over: Partial<ImageOut> = {}): ImageOut {
  return {
    id: 'img-1',
    title: 'Orion',
    original_name: 'orion.jpg',
    created_at: '2026-09-22T10:00:00Z',
    updated_at: '2026-09-22T10:00:00Z',
    width: 3000,
    height: 2000,
    solve_status: 'solved',
    solve_error: null,
    check_available: false,
    nova_submission_id: null,
    nova_job_id: null,
    nova_status_url: null,
    nova_job_log_url: null,
    calibration: null,
    published: false,
    gallery: null,
    object_count: 12,
    exported_at: null,
    annotations_hash: 'h1',
    exported_hash: null,
    original_format: 'JPEG',
    preview_url: '/api/images/img-1/files/preview',
    thumb_url: '/api/images/img-1/files/thumb',
    original_url: '/api/images/img-1/files/original',
    annotated_preview_url: null,
    export_url: null,
    ...over,
  }
}

const exported = {
  exported_at: '2026-09-22T10:05:00Z',
  exported_hash: 'h1',
  annotated_preview_url: '/api/images/img-1/files/annotated-preview?v=x',
  export_url: '/api/images/img-1/export?v=x',
}

function renderCard(img: ImageOut, onChange = vi.fn(async () => {}), staleAfterSeconds: number | null = 900) {
  render(
    <MemoryRouter>
      <ImageCard image={img} onChange={onChange} staleAfterSeconds={staleAfterSeconds} now={Date.now()} />
    </MemoryRouter>,
  )
  return onChange
}

describe('ImageCard', () => {
  it('names the upload day, the day the From/To filters select on without a day taken', () => {
    renderCard(image())
    const when = screen.getByText('uploaded 22 Sep 2026')
    expect(when.tagName).toBe('TIME')
    expect(when.getAttribute('datetime')).toBe('2026-09-22T10:00:00Z')
    expect(screen.queryByText(/^taken /)).toBeNull()
  })

  it('names the day the photo was taken too, when its file says (#535)', () => {
    renderCard(image({ taken_on: '2026-09-18' }))
    const when = screen.getByText('taken 18 Sep 2026')
    expect(when.tagName).toBe('TIME')
    expect(when.getAttribute('datetime')).toBe('2026-09-18')
    expect(screen.getByText('uploaded 22 Sep 2026')).toBeTruthy()
  })
})

describe('ImageCard while a solve runs (#80)', () => {
  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString()

  it('says how long the row has been queued or solving', () => {
    renderCard(image({ solve_status: 'solving', updated_at: minutesAgo(3) }))
    expect(screen.getByText('Solving…')).toBeTruthy()
    expect(screen.getByText('since 3 minutes ago')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Re-solve' })).toBeNull()
  })

  it('offers Re-solve again once the row has sat in solving for a whole timeout', async () => {
    vi.mocked(api.resolve).mockResolvedValue(image({ solve_status: 'pending' }))
    const onChange = renderCard(image({ solve_status: 'solving', updated_at: minutesAgo(16) }))
    expect(screen.getByText(/no word from the solver for 16 minutes/i)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Re-solve' }))
    await waitFor(() => expect(onChange).toHaveBeenCalled())
    expect(api.resolve).toHaveBeenCalledWith('img-1', undefined)
  })

  it('never calls a queued row stuck, and never without the timeout', () => {
    renderCard(image({ solve_status: 'pending', updated_at: minutesAgo(60) }))
    expect(screen.queryByRole('button', { name: 'Re-solve' })).toBeNull()
    cleanup()
    renderCard(image({ solve_status: 'solving', updated_at: minutesAgo(60) }), undefined, null)
    expect(screen.queryByRole('button', { name: 'Re-solve' })).toBeNull()
  })
})

describe('ImageCard publish button', () => {
  it('is disabled with a reason until the image has an export', () => {
    renderCard(image())
    const button = screen.getByRole('button', { name: 'Publish' })
    expect((button as HTMLButtonElement).disabled).toBe(true)
    expect(button.title).toBe('Export the image first')
    expect(screen.queryByText('Published')).toBeNull()
  })

  it('publishes an exported image and refreshes the list', async () => {
    vi.mocked(api.setPublished).mockResolvedValue(image({ ...exported, published: true }))
    const onChange = renderCard(image(exported))
    const button = screen.getByRole('button', { name: 'Publish' })
    expect((button as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(button)
    await waitFor(() => expect(onChange).toHaveBeenCalled())
    expect(api.setPublished).toHaveBeenCalledWith('img-1', true)
  })

  it('offers Unpublish and a badge on a published image', async () => {
    vi.mocked(api.setPublished).mockResolvedValue(image({ ...exported, published: false }))
    renderCard(image({ ...exported, published: true }))
    expect(screen.getByText('Published')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Unpublish' }))
    await waitFor(() => expect(api.setPublished).toHaveBeenCalledWith('img-1', false))
  })

  it('still offers Unpublish, and no Publish, on a published image that is now failed', () => {
    renderCard(image({ ...exported, published: true, solve_status: 'failed', solve_error: 'nova timed out' }))
    expect(screen.getByRole('button', { name: 'Unpublish' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull()
  })

  it('shows the server refusal on the card', async () => {
    vi.mocked(api.setPublished).mockRejectedValue(new ApiError(409, 'Export the image before publishing it.'))
    renderCard(image(exported))
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }))
    expect(await screen.findByText('Export the image before publishing it.')).toBeTruthy()
  })
})

describe('ImageCard nova links', () => {
  it('links the latest solve without repeating the nova copies note (it lives on the config page, #113)', () => {
    renderCard(image({ nova_status_url: 'https://nova.astrometry.net/status/1' }))
    expect(screen.getByRole('link', { name: 'nova status' })).toBeTruthy()
    expect(screen.queryByText(/uploads a copy/)).toBeNull()
  })
})

// #141: the card has no thumbnail of the original; a download link for it is always there, and on an
// exported image it comes first in the downloads line, before the export.
describe('ImageCard downloads', () => {
  it('offers the original, under its uploaded name, without showing a thumbnail', () => {
    const { container } = render(
      <MemoryRouter>
        <ImageCard image={image({ solve_status: 'pending' })} onChange={vi.fn(async () => {})} staleAfterSeconds={900} now={Date.now()} />
      </MemoryRouter>,
    )
    const link = screen.getByRole('link', { name: 'Download original' })
    expect(link.getAttribute('href')).toBe('/api/images/img-1/files/original')
    expect(link.getAttribute('download')).toBe('orion.jpg')
    expect(container.querySelector('img')).toBeNull()
    expect(screen.queryByRole('link', { name: 'Download full-resolution export' })).toBeNull()
  })

  it('puts the original before the export once the image is exported', () => {
    const { container } = render(
      <MemoryRouter>
        <ImageCard image={image(exported)} onChange={vi.fn(async () => {})} staleAfterSeconds={900} now={Date.now()} />
      </MemoryRouter>,
    )
    const links = screen.getAllByRole('link').map((a) => a.textContent)
    expect(links.indexOf('Download original')).toBeGreaterThanOrEqual(0)
    expect(links.indexOf('Download original')).toBeLessThan(links.indexOf('Download full-resolution export'))
    // Every <img>, decorative ones included (the old thumbnail had alt="", which no role query sees).
    const imgs = container.querySelectorAll('img')
    expect(imgs).toHaveLength(1)
    expect(imgs[0]!.getAttribute('src')).toBe(exported.annotated_preview_url)
    // A long library fetches its 2048 px previews as the cards scroll into view, not on load (#188).
    expect(imgs[0]!.getAttribute('loading')).toBe('lazy')
  })
})

// #29: the rarer nova levers sit behind More hints; only what is filled in is sent.
describe('ImageCard re-solve hints', () => {
  const failed = () => image({ solve_status: 'failed', solve_error: 'nope' })

  it('keeps downsample and the position hint behind a toggle', () => {
    renderCard(failed())
    expect(screen.queryByLabelText('Downsample')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'More hints' }))
    expect(screen.getByLabelText('Downsample')).toBeTruthy()
    expect(screen.getByLabelText('Centre RA °')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Fewer hints' }))
    expect(screen.queryByLabelText('Downsample')).toBeNull()
  })

  it('sends only the hints that were filled in', async () => {
    vi.mocked(api.resolve).mockResolvedValue(image({ solve_status: 'pending' }))
    renderCard(failed())
    fireEvent.click(screen.getByRole('button', { name: 'More hints' }))
    fireEvent.change(screen.getByLabelText('Downsample'), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText('Centre RA °'), { target: { value: '83.8' } })
    fireEvent.change(screen.getByLabelText('Dec °'), { target: { value: '-5.4' } })
    fireEvent.change(screen.getByLabelText('Radius °'), { target: { value: '3' } })
    fireEvent.click(screen.getByRole('button', { name: 'Re-solve' }))
    await waitFor(() => expect(api.resolve).toHaveBeenCalledTimes(1))
    expect(api.resolve).toHaveBeenCalledWith('img-1', {
      downsample_factor: 2,
      center_ra: 83.8,
      center_dec: -5.4,
      radius_deg: 3,
    })
  })

  it('sends a half position hint as given, so the server can refuse it in words', async () => {
    vi.mocked(api.resolve).mockResolvedValue(image({ solve_status: 'pending' }))
    renderCard(failed())
    fireEvent.click(screen.getByRole('button', { name: 'More hints' }))
    fireEvent.change(screen.getByLabelText('Centre RA °'), { target: { value: '83.8' } })
    fireEvent.click(screen.getByRole('button', { name: 'Re-solve' }))
    await waitFor(() => expect(api.resolve).toHaveBeenCalledTimes(1))
    expect(api.resolve).toHaveBeenCalledWith('img-1', { center_ra: 83.8 })
  })

  it('sends nothing when the inputs are blank', async () => {
    vi.mocked(api.resolve).mockResolvedValue(image({ solve_status: 'pending' }))
    renderCard(failed())
    fireEvent.click(screen.getByRole('button', { name: 'Re-solve' }))
    await waitFor(() => expect(api.resolve).toHaveBeenCalledTimes(1))
    expect(api.resolve).toHaveBeenCalledWith('img-1', undefined)
  })
})

// #173: Edit and Export follow the layout, not the status. A failed re-solve keeps the previous
// layout (the editor edits and exports it); a never-solved failure and a solve in flight have none.
describe('ImageCard edit and export availability', () => {
  it('offers Edit and Export on a failed row that still has a layout', () => {
    renderCard(image({ solve_status: 'failed', solve_error: 'nope', annotations_hash: 'h1' }))
    expect(screen.getByRole('link', { name: 'Edit' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Export' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Re-solve' })).toBeTruthy()
    expect(screen.getByText('12 objects')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull() // needs a solved row
  })

  it('hides them on a failed row that was never solved', () => {
    renderCard(image({ solve_status: 'failed', solve_error: 'nope', annotations_hash: null, object_count: 0 }))
    expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull()
  })

  it.each(['pending', 'solving'] as const)('hides them while a solve is %s', (solve_status) => {
    renderCard(image({ solve_status }))
    expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull()
  })
})

describe('ImageCard gallery copies (#333)', () => {
  const published = { ...exported, published: true }

  it('says nothing of the copies of an image that is not published, whatever state it carries (#355)', () => {
    renderCard(image({ ...exported, published: false, gallery: { state: 'failed', effect: 'hidden' } }))
    expect(document.querySelector('.gallery-copies')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Retry gallery copies' })).toBeNull()
  })

  it('says quietly that the copies are being made, with nothing to press', () => {
    renderCard(image({ ...published, gallery: { state: 'preparing', effect: 'no_zoom' } }))
    const line = screen.getByText('Preparing the gallery copies…')
    expect(line.closest('p')?.className).toBe('gallery-copies meta')
    expect(screen.queryByRole('button', { name: 'Retry gallery copies' })).toBeNull()
  })

  it('says what visitors lack when the copies could not be made, and Retry asks again', async () => {
    let done: (img: ImageOut) => void = () => {}
    vi.mocked(api.galleryRetry).mockReturnValue(new Promise((resolve) => (done = resolve)))
    const onChange = renderCard(image({ ...published, gallery: { state: 'failed', effect: 'hidden' } }))
    const line = screen.getByText('Not in the gallery: its watermarked copies could not be made.').closest('p')
    expect(line?.className).toBe('gallery-copies error')
    expect(line?.getAttribute('title')).toBe('The server log has the details.')

    fireEvent.click(screen.getByRole('button', { name: 'Retry gallery copies' }))
    expect(api.galleryRetry).toHaveBeenCalledExactlyOnceWith('img-1')
    expect((screen.getByRole('button', { name: 'Retry gallery copies' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Unpublish' }) as HTMLButtonElement).disabled).toBe(true)
    expect(onChange).not.toHaveBeenCalled()
    done(image(published))
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1))
    await waitFor(() => expect((screen.getByRole('button', { name: 'Retry gallery copies' }) as HTMLButtonElement).disabled).toBe(false))
  })

  it('shows the sentence of a refused retry on the card', async () => {
    vi.mocked(api.galleryRetry).mockRejectedValue(new ApiError(409, 'Publish the image first.'))
    renderCard(image({ ...published, gallery: { state: 'failed', effect: 'no_zoom' } }))
    fireEvent.click(screen.getByRole('button', { name: 'Retry gallery copies' }))
    expect(await screen.findByText('Publish the image first.')).toBeTruthy()
  })

  it('shows no line when all is well, when nothing is public, or for an answer without the field', () => {
    const older: Partial<ImageOut> = image(published) // as a build before #333 answered
    delete older.gallery
    for (const img of [image({ ...published, gallery: { state: 'ok', effect: null } }), image(published), older as ImageOut]) {
      renderCard(img)
      expect(document.querySelector('.gallery-copies')).toBeNull()
      cleanup()
    }
  })
})

describe('UploadPanel cancel (#80)', () => {
  it('shows Cancel while bytes go out, aborts on click and clears the panel without an error', async () => {
    let signal: AbortSignal | undefined
    vi.mocked(api.upload).mockImplementation(
      (_file, _title, onProgress, s) =>
        new Promise((_resolve, reject) => {
          signal = s
          onProgress?.(10, 100)
          s?.addEventListener('abort', () => reject(new Error('The upload was cancelled.')))
        }),
    )
    const onUploaded = vi.fn(async () => {})
    render(<UploadPanel onUploaded={onUploaded} maxUploadMb={null} />)
    const input = document.querySelector('input[type=file]') as HTMLInputElement
    const file = new File(['x'], 'orion.jpg', { type: 'image/jpeg' })
    Object.defineProperty(input, 'files', { value: [file] })
    fireEvent.submit(input.closest('form')!)
    const cancel = await screen.findByRole('button', { name: 'Cancel' })
    expect(screen.getByRole('button', { name: /Uploading… 10%/ })).toBeTruthy()
    fireEvent.click(cancel)
    await waitFor(() => expect(signal?.aborted).toBe(true))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upload & solve' })).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
    expect(document.querySelector('.error')).toBeNull()
    expect(onUploaded).not.toHaveBeenCalled()
  })

  it('withdraws Cancel once every byte is out and the server is processing', async () => {
    vi.mocked(api.upload).mockImplementation(
      (_file, _title, onProgress) =>
        new Promise(() => {
          onProgress?.(100, 100)
        }),
    )
    render(<UploadPanel onUploaded={vi.fn(async () => {})} maxUploadMb={null} />)
    const input = document.querySelector('input[type=file]') as HTMLInputElement
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'orion.jpg')] })
    fireEvent.submit(input.closest('form')!)
    expect(await screen.findByRole('button', { name: 'Processing…' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
  })
})

describe('UploadPanel drag and drop (#149)', () => {
  function panel() {
    const onUploaded = vi.fn(async () => {})
    render(<UploadPanel onUploaded={onUploaded} maxUploadMb={null} />)
    return { onUploaded, section: document.querySelector('section.panel')! }
  }
  const transfer = (files: File[]) => ({ dataTransfer: { files, types: ['Files'], dropEffect: 'none' } })

  it('starts the upload from a dropped image with the title typed so far', async () => {
    vi.mocked(api.upload).mockResolvedValue(image())
    const { onUploaded, section } = panel()
    fireEvent.change(screen.getByPlaceholderText('Title (optional)'), { target: { value: 'Pelican' } })
    const file = new File(['x'], 'Pelican.TIF')
    fireEvent.drop(section, transfer([file]))
    await waitFor(() => expect(onUploaded).toHaveBeenCalled())
    expect(api.upload).toHaveBeenCalledWith(file, 'Pelican', expect.any(Function), expect.any(AbortSignal), null)
    expect(document.querySelector('.error')).toBeNull()
  })

  it('shows the target while a file is over the panel and clears it when it leaves', () => {
    const { section } = panel()
    expect(screen.getByText('or drop an image here')).toBeTruthy()
    fireEvent.dragOver(section, transfer([]))
    expect(section.classList.contains('dragging')).toBe(true)
    expect(screen.getByText('Drop to upload')).toBeTruthy()
    fireEvent.dragLeave(section, { relatedTarget: document.body })
    expect(section.classList.contains('dragging')).toBe(false)
    expect(screen.getByText('or drop an image here')).toBeTruthy()
  })

  it('refuses several files, and a file the picker would not accept', () => {
    const { section } = panel()
    fireEvent.drop(section, transfer([new File(['x'], 'a.jpg'), new File(['x'], 'b.jpg')]))
    expect(screen.getByText('Drop one image at a time.')).toBeTruthy()
    fireEvent.drop(section, transfer([new File(['x'], 'orion.gif')]))
    expect(screen.getByText('Drop a JPG, PNG or TIFF.')).toBeTruthy()
    expect(api.upload).not.toHaveBeenCalled()
  })

  it('ignores a drop while an upload is running', async () => {
    vi.mocked(api.upload).mockImplementation(() => new Promise(() => {}))
    const { section } = panel()
    fireEvent.drop(section, transfer([new File(['x'], 'one.jpg')]))
    await screen.findByRole('button', { name: 'Uploading…' })
    fireEvent.drop(section, transfer([new File(['x'], 'two.jpg')]))
    expect(api.upload).toHaveBeenCalledTimes(1)
  })
})

const SCOPES = [
  { id: 's30', name: 'Seestar S30', description: '' },
  { id: 's50', name: 'Seestar S50 Pro', description: '' },
]
const SITES = [
  { id: 'home', name: 'Home', latitude: 1, longitude: 2, time_zone: null },
  { id: 'park', name: 'Cherry Springs Park, PA', latitude: 1, longitude: 2, time_zone: null },
]

function tagged(over: Partial<ImageOut>, onChange = vi.fn(async () => {})) {
  render(
    <MemoryRouter>
      <ImageCard image={image(over)} onChange={onChange} staleAfterSeconds={null} now={0} equipment={SCOPES} sites={SITES} />
    </MemoryRouter>,
  )
  return onChange
}

describe('ImageCard telescope and site (#510)', () => {
  it('shows the photo\'s telescope and site, and none for a photo without', () => {
    tagged({ equipment_id: 's50', site_id: null })
    expect((screen.getByRole('combobox', { name: 'Telescope' }) as HTMLSelectElement).value).toBe('s50')
    expect((screen.getByRole('combobox', { name: 'Site' }) as HTMLSelectElement).value).toBe('')
  })

  it('has no pickers when Config holds neither list', () => {
    render(
      <MemoryRouter>
        <ImageCard image={image()} onChange={vi.fn(async () => {})} staleAfterSeconds={null} now={0} />
      </MemoryRouter>,
    )
    expect(screen.queryByRole('combobox', { name: 'Telescope' })).toBeNull()
  })

  it('a change saves the one id at once, keeps the choice on show meanwhile, and refreshes the list', async () => {
    vi.mocked(api.setTags).mockResolvedValue(image({ equipment_id: 's50', site_id: 'park' }))
    const onChange = tagged({ equipment_id: 's50', site_id: 'home' })
    fireEvent.change(screen.getByRole('combobox', { name: 'Site' }), { target: { value: 'park' } })
    expect((screen.getByRole('combobox', { name: 'Site' }) as HTMLSelectElement).value).toBe('park')
    await waitFor(() => expect(onChange).toHaveBeenCalled())
    expect(api.setTags).toHaveBeenCalledWith('img-1', { site_id: 'park' })
  })

  it('a refusal is said on the card', async () => {
    const sentence = 'That site is no longer in Config. Reload the page and choose again.'
    vi.mocked(api.setTags).mockRejectedValue(new ApiError(422, sentence))
    tagged({ equipment_id: null, site_id: null })
    fireEvent.change(screen.getByRole('combobox', { name: 'Site' }), { target: { value: 'park' } })
    expect(await screen.findByText(sentence)).toBeTruthy()
  })
})

describe('UploadPanel telescope and site (#510)', () => {
  function submitFile() {
    const input = document.querySelector('input[type=file]') as HTMLInputElement
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'orion.jpg', { type: 'image/jpeg' })], configurable: true })
    fireEvent.submit(input.closest('form')!)
  }
  const defaults = { equipment_id: 's30', site_id: 'home' }

  it('starts at the Config defaults and sends them', async () => {
    vi.mocked(api.upload).mockResolvedValue(image())
    render(<UploadPanel onUploaded={vi.fn(async () => {})} maxUploadMb={null} equipment={SCOPES} sites={SITES} defaults={defaults} />)
    expect((screen.getByRole('combobox', { name: 'Telescope' }) as HTMLSelectElement).value).toBe('s30')
    submitFile()
    await waitFor(() => expect(api.upload).toHaveBeenCalled())
    expect(vi.mocked(api.upload).mock.calls[0]?.[5]).toEqual(defaults)
  })

  it('sends what was chosen, null for none, and goes back to the defaults afterwards', async () => {
    vi.mocked(api.upload).mockResolvedValue(image())
    render(<UploadPanel onUploaded={vi.fn(async () => {})} maxUploadMb={null} equipment={SCOPES} sites={SITES} defaults={defaults} />)
    fireEvent.change(screen.getByRole('combobox', { name: 'Site' }), { target: { value: '' } })
    fireEvent.change(screen.getByRole('combobox', { name: 'Telescope' }), { target: { value: 's50' } })
    submitFile()
    await waitFor(() => expect(api.upload).toHaveBeenCalled())
    expect(vi.mocked(api.upload).mock.calls[0]?.[5]).toEqual({ equipment_id: 's50', site_id: null })
  })

  it('a picker left alone follows a default that changes while the page is open', async () => {
    vi.mocked(api.upload).mockResolvedValue(image())
    const view = render(<UploadPanel onUploaded={vi.fn(async () => {})} maxUploadMb={null} equipment={SCOPES} sites={SITES} defaults={defaults} />)
    fireEvent.change(screen.getByRole('combobox', { name: 'Site' }), { target: { value: 'park' } })
    view.rerender(<UploadPanel onUploaded={vi.fn(async () => {})} maxUploadMb={null} equipment={SCOPES} sites={SITES} defaults={{ equipment_id: 's50', site_id: 'home' }} />)
    submitFile()
    await waitFor(() => expect(api.upload).toHaveBeenCalled())
    expect(vi.mocked(api.upload).mock.calls[0]?.[5]).toEqual({ equipment_id: 's50', site_id: 'park' })
  })

  it('sends none for a pick Config has lost since, as the picker shows', async () => {
    vi.mocked(api.upload).mockResolvedValue(image())
    const view = render(<UploadPanel onUploaded={vi.fn(async () => {})} maxUploadMb={null} equipment={SCOPES} sites={SITES} defaults={defaults} />)
    fireEvent.change(screen.getByRole('combobox', { name: 'Telescope' }), { target: { value: 's50' } })
    view.rerender(<UploadPanel onUploaded={vi.fn(async () => {})} maxUploadMb={null} equipment={SCOPES.slice(0, 1)} sites={SITES} defaults={defaults} />)
    expect((screen.getByRole('combobox', { name: 'Telescope' }) as HTMLSelectElement).value).toBe('')
    submitFile()
    await waitFor(() => expect(api.upload).toHaveBeenCalled())
    expect(vi.mocked(api.upload).mock.calls[0]?.[5]).toEqual({ equipment_id: null, site_id: 'home' })
    await waitFor(() => expect((screen.getByRole('combobox', { name: 'Telescope' }) as HTMLSelectElement).value).toBe('s30'))
    expect((screen.getByRole('combobox', { name: 'Site' }) as HTMLSelectElement).value).toBe('home')
  })

  it('with nothing in Config there are no pickers and nothing is said about tags', async () => {
    vi.mocked(api.upload).mockResolvedValue(image())
    render(<UploadPanel onUploaded={vi.fn(async () => {})} maxUploadMb={null} />)
    expect(screen.queryByRole('combobox')).toBeNull()
    submitFile()
    await waitFor(() => expect(api.upload).toHaveBeenCalled())
    expect(vi.mocked(api.upload).mock.calls[0]?.[5]).toBeUndefined()
  })
})

describe('ticking a card (#513)', () => {
  const scopes = [{ id: 's30', name: 'Seestar S30', description: '' }]
  function selectable(img: ImageOut, selected = false) {
    const onSelect = vi.fn()
    const view = render(
      <MemoryRouter>
        <ImageCard image={img} onChange={vi.fn(async () => {})} staleAfterSeconds={900} now={Date.now()} equipment={scopes} selected={selected} onSelect={onSelect} />
      </MemoryRouter>,
    )
    return { onSelect, card: view.container.querySelector('article')! }
  }

  it('is ticked by a click anywhere on it that is not a control', () => {
    const { onSelect, card } = selectable(image())
    fireEvent.click(screen.getByText('uploaded 22 Sep 2026'))
    fireEvent.click(card)
    expect(onSelect.mock.calls).toEqual([['img-1'], ['img-1']])
    expect(card.classList.contains('selectable')).toBe(true)
  })

  it('has a tick box at the start of its title that ticks it once, not twice', () => {
    const { onSelect, card } = selectable(image())
    const box = screen.getByRole('checkbox', { name: 'Select Orion' }) as HTMLInputElement
    expect(box.checked).toBe(false)
    expect(card.querySelector('.card-head')!.firstElementChild).toBe(box)
    fireEvent.click(box)
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('img-1')
  })

  it('shows that it is ticked', () => {
    const { card } = selectable(image(), true)
    expect((screen.getByRole('checkbox', { name: 'Select Orion' }) as HTMLInputElement).checked).toBe(true)
    expect(card.classList.contains('selected')).toBe(true)
  })

  it('leaves every control on it to its own job', () => {
    const { onSelect } = selectable(image({ ...exported, nova_status_url: 'https://nova.example/status/1' }))
    const controls: Element[] = [
      screen.getByRole('button', { name: 'Orion' }), // the title, which renames
      screen.getByRole('link', { name: 'Edit' }),
      screen.getByRole('button', { name: 'Export' }),
      screen.getByRole('button', { name: /Publish/ }),
      screen.getByRole('button', { name: 'Delete' }),
      screen.getByLabelText('Telescope'),
      screen.getByRole('link', { name: /full-resolution export/ }),
      ...screen.getAllByRole('link').filter((a) => a.getAttribute('href') === 'https://nova.example/status/1'),
    ]
    expect(controls.length).toBeGreaterThanOrEqual(8)
    // A link would navigate jsdom nowhere; what matters is that the card does not take the click.
    for (const el of controls) fireEvent.click(el)
    expect(onSelect).not.toHaveBeenCalled()
    // The rename field, once open, and the text inside a label.
    fireEvent.click(screen.getByLabelText('New name'))
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('is ticked by its exported picture, which is no longer a link', () => {
    const { onSelect } = selectable(image(exported))
    const picture = screen.getByAltText('Orion annotated')
    expect(picture.closest('a')).toBeNull()
    fireEvent.click(picture)
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('img-1')
  })

  it('does not take the click that ends a drag which selected text', () => {
    const { onSelect, card } = selectable(image())
    const spy = vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'Orion' } as Selection)
    fireEvent.mouseDown(card, { clientX: 10, clientY: 10 })
    fireEvent.click(card, { clientX: 80, clientY: 12 })
    expect(onSelect).not.toHaveBeenCalled()
    // Text that is selected somewhere, with no drag in this gesture, is no reason to refuse:
    // a browser does not drop a selection for a click on a picture.
    fireEvent.mouseDown(card, { clientX: 10, clientY: 10 })
    fireEvent.click(card, { clientX: 11, clientY: 10 })
    spy.mockRestore()
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('img-1')
  })

  it('does not take a press that began on a control and was let go on the card', () => {
    const { onSelect, card } = selectable(image())
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Delete' }), { clientX: 10, clientY: 10 })
    fireEvent.click(card, { clientX: 60, clientY: 60 }) // a press slid off its button lands on what holds both
    expect(onSelect).not.toHaveBeenCalled()
    // The next press, on the card itself, is its own gesture.
    fireEvent.mouseDown(card, { clientX: 5, clientY: 5 })
    fireEvent.click(card, { clientX: 5, clientY: 5 })
    expect(onSelect).toHaveBeenCalledOnce()
  })

  it('leaves the delete question and its buttons alone', () => {
    const { onSelect } = selectable(image())
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByText('Delete “Orion” and its export?'))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('without a selection to report to it has no tick box and takes no clicks', () => {
    renderCard(image(exported))
    expect(screen.queryByRole('checkbox', { name: 'Select Orion' })).toBeNull()
    expect(screen.getByAltText('Orion annotated').closest('a')).toBeNull()
  })

  it('leads an exported card with its annotated preview, and has no picture before an export (#509)', () => {
    const view = render(
      <MemoryRouter>
        <ImageCard image={image(exported)} onChange={async () => {}} staleAfterSeconds={null} now={0} />
      </MemoryRouter>,
    )
    const card = view.container.querySelector('article.card')!
    expect(card.classList.contains('pictured')).toBe(true)
    expect(card.firstElementChild).toBe(screen.getByRole('img', { name: 'Orion annotated' }))
    cleanup()
    const plain = render(
      <MemoryRouter>
        <ImageCard image={image()} onChange={async () => {}} staleAfterSeconds={null} now={0} />
      </MemoryRouter>,
    )
    expect(plain.container.querySelector('article.card')!.classList.contains('pictured')).toBe(false)
    expect(plain.container.querySelector('img')).toBeNull()
  })
})
