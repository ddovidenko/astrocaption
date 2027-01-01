import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  arcsecPerPixel,
  describeError,
  errorMessage,
  formatBytes,
  hasLayout,
  isBusy,
  isSessionLossError,
  pageError,
  parseBody,
  setUnauthorizedHandler,
  statusLabel,
  TransportError,
  type ImageOut,
  UNREACHABLE,
  UPLOAD_TIMEOUT_MS,
  uploadChunked,
  uploadForm,
  api,
} from './api'

/** Enough of XMLHttpRequest for uploadForm: records the request, lets a test drive the events. */
class FakeXHR {
  static last: FakeXHR | null = null
  static all: FakeXHR[] = []
  method = ''
  url = ''
  body: unknown = null
  status = 0
  responseText = ''
  timeout = 0
  upload = { onprogress: null as ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null }
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null
  ontimeout: (() => void) | null = null
  constructor() {
    FakeXHR.last = this
    FakeXHR.all.push(this)
  }
  open(method: string, url: string) {
    this.method = method
    this.url = url
  }
  aborted = false
  send(body: unknown) {
    this.body = body
  }
  abort() {
    this.aborted = true
    this.onabort?.()
  }
  respond(status: number, text: string) {
    this.status = status
    this.responseText = text
    this.onload?.()
  }
}
const XHR = FakeXHR as unknown as typeof XMLHttpRequest

describe('api helpers', () => {
  it('labels every solve status', () => {
    expect(statusLabel('pending')).toBe('Queued')
    expect(statusLabel('solving')).toBe('Solving…')
    expect(statusLabel('solved')).toBe('Solved')
    expect(statusLabel('failed')).toBe('Failed')
  })

  it('treats queued and solving as busy', () => {
    expect(isBusy('pending')).toBe(true)
    expect(isBusy('solving')).toBe(true)
    expect(isBusy('solved')).toBe(false)
    expect(isBusy('failed')).toBe(false)
  })

  it('has a layout once a solve stored one and no solve is running (#173)', () => {
    expect(hasLayout({ solve_status: 'solved', annotations_hash: 'h' })).toBe(true)
    expect(hasLayout({ solve_status: 'failed', annotations_hash: 'h' })).toBe(true) // kept by a failed re-solve
    expect(hasLayout({ solve_status: 'failed', annotations_hash: null })).toBe(false) // never solved
    expect(hasLayout({ solve_status: 'pending', annotations_hash: 'h' })).toBe(false)
    expect(hasLayout({ solve_status: 'solving', annotations_hash: 'h' })).toBe(false)
  })

  it('formats byte counts', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(20480)).toBe('20 KB')
    expect(formatBytes(3.5 * 1024 * 1024)).toBe('3.5 MB')
  })

  it('extracts FastAPI error details', () => {
    expect(errorMessage(409, { detail: 'A solve is already in progress.' })).toBe('A solve is already in progress.')
    expect(errorMessage(500, null)).toBe('Request failed (HTTP 500)')
    // The backend's 422 handler always answers with a plain string; a list is not a shape
    // the API produces any more, so it falls through to the generic message.
    expect(errorMessage(422, { detail: [{ msg: 'bad', loc: ['body'] }] })).toBe('Request failed (HTTP 422)')
  })

  it('computes the plate scale hint', () => {
    expect(arcsecPerPixel(400, 3.76)).toBeCloseTo(1.939, 3)
    expect(arcsecPerPixel(0, 3.76)).toBeNull()
  })

  it('rejects a non-JSON success body instead of returning null', () => {
    expect(parseBody(200, true, '[{"id": "a"}]')).toEqual([{ id: 'a' }])
    expect(parseBody(200, true, '')).toBeNull()
    expect(() => parseBody(200, true, '<!doctype html><html></html>')).toThrow(ApiError)
    expect(() => parseBody(409, false, '{"detail": "busy"}')).toThrow('busy')
    expect(() => parseBody(502, false, '<html>bad gateway</html>')).toThrow('HTTP 502')
  })

  it('hides the page-level message only for a lost session', () => {
    expect(pageError(new ApiError(401, 'Sign in to continue.', true))).toBeNull()
    expect(pageError(new ApiError(401, 'Wrong password.'))).toBe('Wrong password.')
    expect(pageError(new Error('network down'))).toBe('network down')
    expect(pageError('?')).toBe('Something went wrong.')
  })

  it('identifies the ApiError a page should not show because the shell is redirecting', () => {
    // The flag is set once, by settle(); the status alone cannot tell a lost session from
    // the 401 that a wrong password on /api/login earns (that call opts out).
    expect(isSessionLossError(new ApiError(401, 'Sign in to continue.', true))).toBe(true)
    expect(isSessionLossError(new ApiError(401, 'Wrong password.'))).toBe(false)
    expect(isSessionLossError(new ApiError(403, 'Forbidden.'))).toBe(false)
    expect(isSessionLossError(new Error('network down'))).toBe(false)
  })

  it('carries the session-loss decision from parseBody into the thrown error', () => {
    expect(() => parseBody(401, false, '{"detail": "Sign in to continue."}', true)).toThrow(
      'Sign in to continue.',
    )
    try {
      parseBody(401, false, '{"detail": "Sign in to continue."}', true)
    } catch (err) {
      expect(isSessionLossError(err)).toBe(true)
    }
    try {
      parseBody(401, false, '{"detail": "Wrong password."}')
    } catch (err) {
      expect(isSessionLossError(err)).toBe(false)
    }
  })
})

describe('uploadForm', () => {
  it('posts the form, forwards progress and parses the body', async () => {
    const form = new FormData()
    const seen: Array<[number, number]> = []
    const p = uploadForm<{ id: string }>('/api/images', form, (s, t) => seen.push([s, t]), XHR)
    const xhr = FakeXHR.last!
    expect(xhr.method).toBe('POST')
    expect(xhr.url).toBe('/api/images')
    expect(xhr.body).toBe(form)
    xhr.upload.onprogress!({ lengthComputable: true, loaded: 5, total: 10 })
    xhr.upload.onprogress!({ lengthComputable: false, loaded: 0, total: 0 })
    xhr.respond(201, JSON.stringify({ id: 'img' }))
    await expect(p).resolves.toEqual({ id: 'img' })
    expect(seen).toEqual([[5, 10]])
  })

  it('aborts the request when the signal fires and rejects as cancelled (#80)', async () => {
    const controller = new AbortController()
    const p = uploadForm('/api/images', new FormData(), undefined, XHR, controller.signal)
    const xhr = FakeXHR.last!
    controller.abort()
    expect(xhr.aborted).toBe(true)
    await expect(p).rejects.toMatchObject({ message: 'The upload was cancelled.' })
  })

  it('turns an error status into an ApiError with the server sentence', async () => {
    const p = uploadForm('/api/images', new FormData(), undefined, XHR)
    FakeXHR.last!.respond(413, JSON.stringify({ detail: 'The file is larger than 60 MB.' }))
    await expect(p).rejects.toMatchObject({ status: 413, message: 'The file is larger than 60 MB.' })
  })

  it('reports a lost session on 401 like request() does', async () => {
    let called = 0
    setUnauthorizedHandler(() => {
      called++
    })
    try {
      const p = uploadForm('/api/images', new FormData(), undefined, XHR)
      FakeXHR.last!.respond(401, JSON.stringify({ detail: 'Not signed in.' }))
      await expect(p).rejects.toBeInstanceOf(ApiError)
      await expect(p).rejects.toMatchObject({ sessionLost: true })
      expect(called).toBe(1)
    } finally {
      // Whatever this test does, the next one must not inherit a handler that counts into it.
      setUnauthorizedHandler(null)
    }
  })

  it('replaces the generic sentence when a proxy answers 413 with its own HTML page', async () => {
    const p = uploadForm('/api/images', new FormData(), undefined, XHR)
    FakeXHR.last!.respond(413, '<html><body>413 Request Entity Too Large</body></html>')
    await expect(p).rejects.toMatchObject({
      status: 413,
      message: 'The file is larger than the upload limit; the server or a reverse proxy refused it.',
    })
  })

  it('keeps the API sentence when the API itself answered the 413', async () => {
    const p = uploadForm('/api/images', new FormData(), undefined, XHR)
    FakeXHR.last!.respond(413, JSON.stringify({ detail: 'File is larger than the 60 MB upload limit.' }))
    await expect(p).rejects.toMatchObject({ message: 'File is larger than the 60 MB upload limit.' })
  })

  it('explains a gateway timeout in plain language', async () => {
    const p = uploadForm('/api/images', new FormData(), undefined, XHR)
    FakeXHR.last!.respond(504, '<html>gateway timeout</html>')
    await expect(p).rejects.toThrow('The server did not answer the upload in time. Try again.')
  })

  it('gives up after the upload timeout rather than hanging forever', async () => {
    const p = uploadForm('/api/images', new FormData(), undefined, XHR)
    expect(FakeXHR.last!.timeout).toBe(UPLOAD_TIMEOUT_MS)
    FakeXHR.last!.ontimeout!()
    await expect(p).rejects.toThrow('The upload timed out. Check the connection and try again.')
  })

  it('fails in plain language when the connection drops or the body is refused', async () => {
    const p = uploadForm('/api/images', new FormData(), undefined, XHR)
    FakeXHR.last!.onerror!()
    await expect(p).rejects.toThrow(
      'The upload did not finish: the connection dropped, or the server refused the file before it was fully sent (check the size against the upload limit).',
    )
  })

  it('says so plainly when the upload is aborted', async () => {
    const p = uploadForm('/api/images', new FormData(), undefined, XHR)
    FakeXHR.last!.onabort!()
    await expect(p).rejects.toThrow('The upload was cancelled.')
  })
})

describe('uploadChunked (#166)', () => {
  const CHUNK = 1024
  const file = new File([new Uint8Array(2500)], 'wide.png', { type: 'image/png' })
  const image = { id: 'img-9', title: 'Wide' } as unknown as ImageOut
  const calls: Array<{ url: string; method: string; body: unknown }> = []

  /** A fetch that opens the session with 1 KB chunks and answers finish with the image. */
  function stubFetch(finishStatus = 201) {
    calls.length = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : null })
        if (url === '/api/uploads') {
          return new Response(JSON.stringify({ id: 's1', chunk_bytes: CHUNK, chunks: 3 }), { status: 201 })
        }
        if (url.endsWith('/finish')) {
          return new Response(JSON.stringify(finishStatus === 201 ? image : { detail: 'Not a usable image: nope' }), {
            status: finishStatus,
          })
        }
        return new Response(null, { status: 204 })
      }),
    )
  }
  const chunkRequest = async (n: number, attempt = 1) => {
    const url = `/api/uploads/s1/${n}`
    await vi.waitFor(() => expect(FakeXHR.all.filter((x) => x.url === url)).toHaveLength(attempt))
    return FakeXHR.all.filter((x) => x.url === url)[attempt - 1]!
  }
  afterEach(() => {
    vi.unstubAllGlobals()
    FakeXHR.all = []
  })

  it('opens the session with the telescope and site when they are given, null for none (#510)', async () => {
    stubFetch()
    void uploadChunked(file, '', undefined, undefined, XHR, { equipment_id: 's50', site_id: null }).catch(() => {})
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]!.body).toEqual({ name: file.name, size: file.size, title: null, equipment_id: 's50', site_id: null })
  })

  it('says nothing of them when none are given, so the server uses its defaults (#510)', async () => {
    stubFetch()
    void uploadChunked(file, '', undefined, undefined, XHR).catch(() => {})
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]!.body).toEqual({ name: file.name, size: file.size, title: null })
  })

  it('sends the file in order, one bar across the chunks, then finishes', async () => {
    stubFetch()
    const seen: Array<[number, number]> = []
    const p = uploadChunked(file, '  Wide ', (s, t) => seen.push([s, t]), undefined, XHR)
    const first = await chunkRequest(0)
    expect(first.method).toBe('PUT')
    expect((first.body as Blob).size).toBe(CHUNK)
    first.upload.onprogress!({ lengthComputable: true, loaded: 512, total: CHUNK })
    first.respond(204, '')
    const second = await chunkRequest(1)
    second.upload.onprogress!({ lengthComputable: true, loaded: 100, total: CHUNK })
    second.respond(204, '')
    const third = await chunkRequest(2)
    expect((third.body as Blob).size).toBe(2500 - 2 * CHUNK)
    third.respond(204, '')
    await expect(p).resolves.toEqual(image)
    expect(seen).toEqual([
      [512, 2500],
      [CHUNK + 100, 2500],
      [2500, 2500],
    ])
    expect(calls[0]).toEqual({ url: '/api/uploads', method: 'POST', body: { name: 'wide.png', size: 2500, title: 'Wide' } })
    expect(calls[1]).toMatchObject({ url: '/api/uploads/s1/finish', method: 'POST' })
  })

  it('sends a dropped chunk again, up to three times, and gives up on a refusal', async () => {
    stubFetch()
    const p = uploadChunked(file, '', undefined, undefined, XHR)
    ;(await chunkRequest(0)).onerror!()
    ;(await chunkRequest(0, 2)).ontimeout!()
    ;(await chunkRequest(0, 3)).respond(503, '')
    await expect(p).rejects.toMatchObject({ status: 503 })
    expect(FakeXHR.all).toHaveLength(3)

    FakeXHR.all = []
    const q = uploadChunked(file, '', undefined, undefined, XHR)
    ;(await chunkRequest(0)).respond(413, JSON.stringify({ detail: 'The upload sent a larger chunk than it declared; start it again.' }))
    await expect(q).rejects.toMatchObject({ status: 413, message: /larger chunk/ })
    expect(FakeXHR.all).toHaveLength(1)
  })

  it('cancel aborts the chunk in flight and drops the session', async () => {
    stubFetch()
    const controller = new AbortController()
    const p = uploadChunked(file, '', undefined, controller.signal, XHR)
    ;(await chunkRequest(0)).respond(204, '')
    const second = await chunkRequest(1)
    controller.abort()
    expect(second.aborted).toBe(true)
    await expect(p).rejects.toMatchObject({ message: 'The upload was cancelled.' })
    await vi.waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/uploads/s1')).toBe(true))
    expect(calls.some((c) => c.url.endsWith('/finish'))).toBe(false)
  })

  it('a cancel between two chunks stops the next one from going out', async () => {
    stubFetch()
    const controller = new AbortController()
    const p = uploadChunked(file, '', undefined, controller.signal, XHR)
    const first = await chunkRequest(0)
    first.respond(204, '')
    controller.abort()
    await expect(p).rejects.toMatchObject({ message: 'The upload was cancelled.' })
    expect(FakeXHR.all.map((x) => x.url)).toEqual(['/api/uploads/s1/0'])
    await vi.waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true))
    expect(calls.some((c) => c.url.endsWith('/finish'))).toBe(false)
  })

  it('surfaces the finish refusal as the server wrote it', async () => {
    stubFetch(415)
    const p = uploadChunked(file, '', undefined, undefined, XHR)
    for (let n = 0; n < 3; n++) (await chunkRequest(n)).respond(204, '')
    await expect(p).rejects.toMatchObject({ status: 415, message: 'Not a usable image: nope' })
  })

  it('api.upload takes the chunked path only for a file larger than one chunk', async () => {
    stubFetch()
    vi.stubGlobal('XMLHttpRequest', FakeXHR)
    const small = new File([new Uint8Array(10)], 'small.jpg')
    void api.upload(small, '', undefined, undefined, 1)
    await vi.waitFor(() => expect(FakeXHR.last?.url).toBe('/api/images'))
    expect(calls).toHaveLength(0)
    const big = new File([new Uint8Array(1024 * 1024 + 1)], 'big.jpg')
    void api.upload(big, '', undefined, undefined, 1).catch(() => undefined)
    await vi.waitFor(() => expect(calls[0]?.url).toBe('/api/uploads'))
    // Without a known chunk size every file goes up in one request.
    void api.upload(big, '', undefined, undefined, null)
    await vi.waitFor(() => expect(FakeXHR.all.filter((x) => x.url === '/api/images')).toHaveLength(2))
  })
})

describe('catalogue calls (#302)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    setUnauthorizedHandler(null)
  })

  function stub(status = 200, body: unknown = []) {
    const urls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url)
        return new Response(JSON.stringify(body), { status })
      }),
    )
    return urls
  }

  it('the owner reads /api/catalogues and a visitor /api/gallery/catalogues', async () => {
    const urls = stub()
    await api.catalogues(true)
    await api.catalogues(false)
    await api.catalogue('messier', true)
    await api.catalogue('messier', false)
    expect(urls).toEqual([
      '/api/catalogues',
      '/api/gallery/catalogues',
      '/api/catalogues/messier',
      '/api/gallery/catalogues/messier',
    ])
  })

  it('a list request carries the entry filter', async () => {
    const urls = stub(200, { items: [], next: null })
    await api.listImages({ entry: 'messier:M 42' })
    await api.gallery({ entry: 'messier:M 42', before: 'img-1' })
    expect(urls).toEqual(['/api/images?entry=messier%3AM+42', '/api/gallery?entry=messier%3AM+42&before=img-1'])
  })

  it('a 401 on the public catalogue routes does not end the session', async () => {
    stub(401, { detail: 'Not signed in.' })
    const lost = vi.fn()
    setUnauthorizedHandler(lost)
    await expect(api.catalogue('messier', false)).rejects.toBeInstanceOf(ApiError)
    await expect(api.catalogues(false)).rejects.toBeInstanceOf(ApiError)
    expect(lost).not.toHaveBeenCalled()
    await expect(api.catalogues(true)).rejects.toBeInstanceOf(ApiError)
    expect(lost).toHaveBeenCalledTimes(1)
  })
})

describe('the gallery overview (#385)', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('reads /api/gallery/{id}/overview', async () => {
    const urls: string[] = []
    const body = { state: 'writing' }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url)
        return new Response(JSON.stringify(body), { status: 200 })
      }),
    )
    expect(await api.galleryOverview('img-1')).toEqual(body)
    expect(urls).toEqual(['/api/gallery/img-1/overview'])
  })
})

describe('the owner asks for an overview (#385)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('posts to the image and returns its payload', async () => {
    const body = { id: 'a1', overview: { state: 'queued', failure: null, waiting: null } }
    const calls: [string, string | undefined][] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push([url, init?.method])
        return new Response(JSON.stringify(body), { status: 200 })
      }),
    )
    expect(await api.requestOverview('a1')).toEqual(body)
    expect(calls).toEqual([['/api/images/a1/overview', 'POST']])
  })

  it("reads the owner's view of a photo's overview from the image payload", async () => {
    const overview = { state: 'failed', failure: 'Claude returned no text.', waiting: null }
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(url === '/api/images/a1' ? { id: 'a1', overview } : { id: 'a2' }), { status: 200 })))
    expect(await api.ownerOverview('a1')).toEqual(overview)
    expect(await api.ownerOverview('a2')).toBeNull() // a server from before the feature
  })

  it('setTagsForAll posts the filters in the query and only the named tags in the body', async () => {
    const answer = { matched: 30, changed: 25, trimmed: 3, applied: false }
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const got = await api.setTagsForAll(
      { q: 'veil', published: true, limit: 24, before: 'img-9' },
      { site_id: null, trim_titles: true, dry_run: true },
    )
    expect(got).toEqual(answer)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    // The cursor and the page size are the list's, not the set's.
    expect(url).toBe('/api/images/tags?q=veil&published=true')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ site_id: null, trim_titles: true, dry_run: true })
  })

  it('a bulk answer without numbers is an error, not a count (#524)', async () => {
    // An empty or null body under a 200 (a proxy's doing) would leave a confirm with nothing
    // in it; for a write it does not say whether anything was changed.
    for (const body of ['', 'null', '{}', '{"matched":null}']) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 200 })))
      const said = 'The server answered without any numbers.'
      await expect(api.deleteFor(['a'], { dry_run: true })).rejects.toThrow(said)
      await expect(api.setPublishedFor({ ids: ['a'] }, { published: true, dry_run: true })).rejects.toThrow(said)
      await expect(api.setTagsFor({ ids: ['a'] }, { trim_titles: false, dry_run: true })).rejects.toThrow(said)
      const all = api.setTagsForAll({}, { trim_titles: false, dry_run: true })
      await expect(all).rejects.toThrow(said)
      // The app's own sentence, so a page may print it as it is.
      expect(describeError(await all.catch((e: unknown) => e))).toBe(said)
    }
  })

  it('setTagsFor and setPublishedFor name photos by id in the body, or by the filters in the query', async () => {
    const fetchMock = vi.fn(async () => new Response('{"matched":0}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const sent = (n: number) => {
      const [url, init] = fetchMock.mock.calls[n] as unknown as [string, RequestInit]
      return [url, JSON.parse(String(init.body)), init.method]
    }
    await api.setTagsFor({ ids: ['a', 'b'] }, { equipment_id: 's30', trim_titles: false, dry_run: true })
    expect(sent(0)).toEqual(['/api/images/tags', { ids: ['a', 'b'], equipment_id: 's30', trim_titles: false, dry_run: true }, 'POST'])
    await api.setPublishedFor({ ids: ['a'] }, { published: true, dry_run: true })
    expect(sent(1)).toEqual(['/api/images/published', { ids: ['a'], published: true, dry_run: true }, 'POST'])
    const expect5 = { matched: 2, changed: 1, unsolved: 0, unexported: 1, already: 0, seen: 'mark' }
    await api.setPublishedFor({ page: { q: 'veil', limit: 24, before: 'x' } }, { published: false, dry_run: false, expect: expect5 })
    expect(sent(2)).toEqual(['/api/images/published?q=veil', { published: false, dry_run: false, expect: expect5 }, 'POST'])
  })

  it("reads the month's average cost from the config", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ai_usage: { average_usd: 0.24 } }), { status: 200 })))
    expect(await api.overviewAverage()).toBe(0.24)
  })

  it('a session that ended under the public viewer does not send the reader to /login', async () => {
    const lost = vi.fn()
    setUnauthorizedHandler(lost)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ detail: 'Not signed in.' }), { status: 401 })))
    await expect(api.ownerOverview('a1')).rejects.toBeInstanceOf(ApiError)
    await expect(api.overviewAverage()).rejects.toBeInstanceOf(ApiError)
    expect(lost).not.toHaveBeenCalled()
    setUnauthorizedHandler(null)
  })
})

describe('a request that gets no answer (#336)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('fails in plain words, with the browser\'s error in the console and as the cause', async () => {
    const raw = new TypeError('Failed to fetch')
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(raw))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const err: unknown = await api.health().catch((e: unknown) => e)

    expect(err).toBeInstanceOf(TransportError)
    expect(describeError(err)).toBe(UNREACHABLE)
    expect((err as Error).cause).toBe(raw)
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('/api/health'), raw)
  })

  it('covers a connection that drops while the body is read', async () => {
    const res = { status: 200, ok: true, text: () => Promise.reject(new TypeError('network error')) }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(res))
    vi.spyOn(console, 'error').mockImplementation(() => undefined)

    await expect(api.config()).rejects.toThrow(UNREACHABLE)
  })

  it('covers the watermark sample, which reads a picture and not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    vi.spyOn(console, 'error').mockImplementation(() => undefined)

    await expect(api.watermarkSample('© me', 'bottom-right', 'Inter-Regular.ttf', 'medium', 70)).rejects.toThrow(UNREACHABLE)
  })

  it('still answers the watermark sample with the picture, or the API\'s own refusal', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Blob(['jpeg']), { status: 200 })))
    expect((await api.watermarkSample('© me', 'bottom-right', 'Inter-Regular.ttf', 'medium', 70)).size).toBe(4)

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: 'Too long.' }), { status: 422 })))
    await expect(api.watermarkSample('x', 'bottom-right', 'Inter-Regular.ttf', 'medium', 70)).rejects.toThrow('Too long.')
  })

  it('passes the caller\'s own abort through untouched', async () => {
    const controller = new AbortController()
    controller.abort()
    const aborted = new DOMException('The operation was aborted.', 'AbortError')
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(aborted))
    const file = new File([new Uint8Array(10)], 'a.png')

    // uploadChunked turns its own abort into the cancelled sentence; it must still see it as one.
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const run = uploadChunked(file, '', undefined, controller.signal, FakeXHR as unknown as typeof XMLHttpRequest)
    await expect(run).rejects.toThrow('The upload was cancelled.')
    expect(logged).not.toHaveBeenCalled()
  })
})

describe('describeError (#336)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('prints this app\'s own sentences', () => {
    expect(describeError(new ApiError(409, 'This image was changed elsewhere.'))).toBe('This image was changed elsewhere.')
    expect(describeError(new Error('The upload was cancelled.'))).toBe('The upload was cancelled.')
  })

  it('never prints an error the browser made, and logs it', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const raw = new TypeError("Cannot read properties of undefined (reading 'x')")

    expect(describeError(raw)).toBe('Something went wrong.')
    expect(describeError(new DOMException('The operation is insecure.', 'SecurityError'))).toBe('Something went wrong.')
    expect(describeError('boom')).toBe('Something went wrong.')
    expect(logged).toHaveBeenCalledWith('Unexpected error:', raw)
  })
})
