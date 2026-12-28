import { expect, type APIRequestContext, type APIResponse, type Locator, type Page } from '@playwright/test'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Annotations, AnnotationsUpdate, ExportOut, HealthOut, ImageOut, ObjectOut, Page as ApiPage } from '../src/api'
import type { EditorTestHook } from '../src/editor/EditorCanvas'

// Shared steps for the e2e specs. The whole run shares one data dir (`make e2e` mints a scratch
// one) and one worker, so whichever spec runs first performs the real first-run setup and the
// real upload; the others find the state already there. Every helper is therefore an "ensure":
// it asserts the end state, and only does the work when the state is not there yet.

export const PASSWORD = 'e2e-password-1'
export const FIXTURE = resolve(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'field.jpg')
// The fake nova is reached directly, not through the app: in CI it listens on 0.0.0.0 (so the
// container can call it through host.docker.internal) and 127.0.0.1 still reaches it there.
export const FAKE_NOVA_URL = `http://127.0.0.1:${process.env.FAKE_NOVA_PORT ?? '8901'}`

export type FakeNovaMode = 'success' | 'failure' | 'timeout'

declare global {
  interface Window {
    /** Published by `EditorCanvas` once the preview bitmap has loaded. */
    __astrocaptionEditor?: EditorTestHook
  }
}

/** Leaves the browser signed in on `/`. Asks the API what state the install is in rather than
 *  guessing from the URL: the SPA redirects only after its first health fetch, so reading
 *  `page.url()` straight after a goto would race that redirect. */
export async function ensureSetUpAndSignedIn(page: Page): Promise<void> {
  const res = await page.request.get('/api/health')
  expect(res.status()).toBe(200)
  const health = (await res.json()) as HealthOut

  if (health.setup_required) {
    // The redirect itself is the assertion: the blank-page regression (#11) broke exactly this.
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page).toHaveURL(/\/setup$/)
    await page.getByLabel('Password (at least 8 characters)').fill(PASSWORD)
    await page.getByLabel('Password again').fill(PASSWORD)
    await page.getByLabel('Site title (optional)').fill('E2E sky')
    await page.getByRole('button', { name: 'Finish setup' }).click()
    await expect(page).toHaveURL(/\/login$/)
  }

  if (health.setup_required || !health.authenticated) {
    if (!/\/login$/.test(page.url())) {
      await page.goto('/login')
      await expect(page).toHaveURL(/\/login$/)
    }
    await page.getByLabel('Password').fill(PASSWORD)
    await page.getByRole('button', { name: 'Sign in' }).click()
  } else {
    await page.goto('/')
  }
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
}

export interface FakeNovaState {
  job: FakeNovaMode
  /** POST /api/upload count since the fake started. Check again must not add one. */
  uploads: number
}

/** The fake nova's own control surface (`/_fake/…` in fake-nova.mjs), reached directly rather
 *  than through the app. Built on an APIRequestContext, so a fixture or a cleanup hook can drive
 *  it without a page (see fixtures.ts, which resets the mode after every test). */
export class FakeNova {
  constructor(private readonly request: APIRequestContext) {}

  /** Switches how the fake answers job polls, for every solve from now on. */
  async setMode(mode: FakeNovaMode): Promise<void> {
    const res = await this.request.post(`${FAKE_NOVA_URL}/_fake/mode`, { data: { job: mode } })
    expect(res.status(), `fake nova mode ${mode}`).toBe(200)
  }

  /** The mode in force and the upload count. */
  async state(): Promise<FakeNovaState> {
    const res = await this.request.get(`${FAKE_NOVA_URL}/_fake/state`)
    expect(res.status(), 'fake nova state').toBe(200)
    const body = (await res.json()) as FakeNovaState
    // A shape check, not a formality: a renamed field would otherwise read as `undefined` and
    // quietly turn every upload-count assertion into a comparison of two undefineds.
    expect(typeof body.uploads, `fake nova upload count in ${JSON.stringify(body)}`).toBe('number')
    return body
  }
}

export const FAKE_ANTHROPIC_URL = `http://127.0.0.1:${process.env.FAKE_ANTHROPIC_PORT ?? '8902'}`
/** The Claude key the fake Anthropic accepts (`KEY` in fake-anthropic.mjs); any other is refused. */
export const CLAUDE_KEY = 'fixture-claude-key'

export type FakeAnthropicMode = 'success' | 'refuse_key'

export interface FakeAnthropicState {
  mode: FakeAnthropicMode
  /** POST /v1/messages requests answered with a stream since the last reset: overviews written. */
  messages: number
  /** What the last of them asked for; `labels` is how many labelled objects it listed. */
  last: { model: string; web_search: boolean; has_image: boolean; labels: number } | null
}

/** The fake Anthropic's control surface (`/_fake/…` in fake-anthropic.mjs), reached directly. */
export class FakeAnthropic {
  constructor(private readonly request: APIRequestContext) {}

  private async read(res: APIResponse, what: string): Promise<FakeAnthropicState> {
    expect(res.status(), `fake anthropic ${what}`).toBe(200)
    const body = (await res.json()) as FakeAnthropicState
    expect(typeof body.messages, `fake anthropic count in ${JSON.stringify(body)}`).toBe('number')
    return body
  }

  /** 'refuse_key' answers every API request 401, as a revoked key would. */
  async mode(mode: FakeAnthropicMode): Promise<FakeAnthropicState> {
    return this.read(await this.request.post(`${FAKE_ANTHROPIC_URL}/_fake/mode`, { data: { messages: mode } }), `mode ${mode}`)
  }

  async state(): Promise<FakeAnthropicState> {
    return this.read(await this.request.get(`${FAKE_ANTHROPIC_URL}/_fake/state`), 'state')
  }

  /** Answers with this Markdown in place of the recorded answer, until `reset`. */
  async text(text: string): Promise<FakeAnthropicState> {
    return this.read(await this.request.post(`${FAKE_ANTHROPIC_URL}/_fake/text`, { data: { text } }), 'text')
  }

  /** Back to answering with the recording, with the count at zero. */
  async reset(): Promise<FakeAnthropicState> {
    return this.read(await this.request.post(`${FAKE_ANTHROPIC_URL}/_fake/reset`, { data: {} }), 'reset')
  }
}

/** Uploads the fixture under `title` and returns its card, without waiting for a solve status. */
/** A photo's page as the address bar shows it (#449): `/gallery/{its title's words}-{the first
 *  eight of its id}`, with `query` (a regular expression's source) after it. */
export function photoPage(id: string, query = ''): RegExp {
  return new RegExp(`/gallery/(?:[a-z0-9-]+-)?${id.slice(0, 8)}${query}$`)
}

export async function uploadImage(page: Page, title: string): Promise<Locator> {
  await page.locator('input[type=file]').setInputFiles(FIXTURE)
  await page.getByPlaceholder('Title (optional)').fill(title)
  await page.getByRole('button', { name: 'Upload & solve' }).click()
  const card = page.locator('article.card', { hasText: title })
  await expect(card).toBeVisible()
  return card
}

/** Every image the API lists under `title` (the one question three helpers below ask). */
export async function imagesTitled(request: APIRequestContext, title: string): Promise<ImageOut[]> {
  const res = await request.get('/api/images')
  expect(res.status(), 'GET /api/images').toBe(200)
  return ((await res.json()) as ApiPage<ImageOut>).items.filter((i) => i.title === title)
}

/** Removes every image titled `title` through the API, so a re-run on the same data dir starts
 *  clean. With a `page`, the list on screen is reloaded to agree (a stale card would still match
 *  a selector) — only when something was actually deleted, so a cleanup hook on a clean install
 *  costs nothing. */
export async function deleteImageIfPresent(
  request: APIRequestContext,
  title: string,
  page?: Page
): Promise<void> {
  const images = await imagesTitled(request, title)
  for (const img of images) {
    expect((await request.delete(`/api/images/${img.id}`)).status(), `DELETE ${title}`).toBe(204)
  }
  if (images.length > 0 && page) {
    await page.reload()
    await expect(page.locator('article.card', { hasText: title })).toHaveCount(0)
  }
}

/** Returns the card for `title`, uploading and solving the fixture first if it is not there.
 *  Assumes the signed-in image list is already open. Asks the API whether the image exists: a
 *  card count of 0 is also what a list that has not rendered yet looks like, and that would
 *  upload a second copy. */
export async function ensureSolvedImage(page: Page, title = 'Orion'): Promise<Locator> {
  const card =
    (await imagesTitled(page.request, title)).length > 0
      ? page.locator('article.card', { hasText: title })
      : await uploadImage(page, title)
  await expect(card.locator('.badge')).toHaveText('Solved', { timeout: 60_000 })
  await expect(card.getByText(/[1-9]\d* objects/)).toBeVisible()
  return card
}

/** Exports `card` unless it has an annotated preview already, and returns that preview's URL.
 *  `title` must be the same one passed to `ensureSolvedImage` for this card, so the selector
 *  matches this card's own annotated image and not another card's. */
export async function ensureExported(card: Locator, title = 'Orion'): Promise<string> {
  const img = card.locator(`img[alt="${title} annotated"]`)
  if ((await img.count()) === 0) {
    await card.getByRole('button', { name: 'Export' }).click()
  }
  await expect(img).toBeVisible({ timeout: 60_000 })
  // toBeVisible() alone passes on a broken image (the alt text still gives it a box); confirm
  // the browser actually decoded pixels.
  await expect.poll(() => img.evaluate((e: HTMLImageElement) => e.naturalWidth)).toBeGreaterThan(0)
  // The `src` property, not the attribute: already absolute, so a caller can load it anywhere.
  return img.evaluate((e: HTMLImageElement) => e.src)
}

/** The image id from the editor URL the page is on (`/images/<id>`). The assertion is the point:
 *  a spec that read `undefined` here would go on to call `/api/images/undefined/...` and fail
 *  somewhere far less obvious. Call it once the editor has actually opened. */
export function currentImageId(page: Page): string {
  const imageId = /\/images\/([^/?#]+)/.exec(page.url())?.[1]
  expect(imageId, `no image id in ${page.url()}`).toBeTruthy()
  return imageId!
}

/** The annotations the server holds for `imageId`, through the signed-in page's cookies. */
export async function fetchAnnotations(page: Page, imageId: string): Promise<Annotations> {
  const res = await page.request.get(`/api/images/${imageId}/annotations`)
  expect(res.status()).toBe(200)
  return (await res.json()) as Annotations
}

/** The solved objects of `imageId`, through the signed-in page's cookies. */
export async function fetchObjects(page: Page, imageId: string): Promise<ObjectOut[]> {
  const res = await page.request.get(`/api/images/${imageId}/objects`)
  expect(res.status()).toBe(200)
  return (await res.json()) as ObjectOut[]
}

/** Stores `doc` as the image's annotations through the signed-in page's cookies. */
export async function putAnnotations(page: Page, imageId: string, doc: AnnotationsUpdate): Promise<Annotations> {
  const res = await page.request.put(`/api/images/${imageId}/annotations`, { data: doc })
  expect(res.status(), `PUT annotations: ${await res.text()}`).toBe(200)
  return (await res.json()) as Annotations
}

/** Runs `body` with a snapshot of the image's annotations and, whatever happens in it, puts the
 *  style and labels back to that snapshot (#116). The specs share one data dir, so a spec that
 *  fails halfway through flipping the style would otherwise hand the flipped value to every spec
 *  after it, and one failure would read as several. The restore re-reads the current version
 *  first, so it cannot 409, and is skipped when nothing differs. Catch-and-rethrow rather than
 *  `finally`: a throw in `finally` is what `no-unsafe-finally` forbids. A restore that fails on
 *  its own is the failure; one that fails after the body already threw is only logged, so the
 *  report shows the original failure. */
export async function withAnnotationsRestored(
  page: Page,
  imageId: string,
  body: (before: Annotations) => Promise<void>,
): Promise<void> {
  const before = await fetchAnnotations(page, imageId)
  let failed: unknown = null
  try {
    await body(before)
  } catch (e) {
    failed = e
  }
  try {
    const now = await fetchAnnotations(page, imageId)
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
    if (!same(now.style, before.style) || !same(now.labels, before.labels)) {
      await putAnnotations(page, imageId, { style: before.style, labels: before.labels, version: now.version })
    }
  } catch (e) {
    if (!failed) throw e
    console.error(`[restore] annotations of ${imageId} not restored: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (failed) throw failed
}

/** Exports the image (default quality and scale) and returns the annotated preview's absolute URL. */
export async function exportImage(page: Page, imageId: string): Promise<string> {
  const res = await page.request.post(`/api/images/${imageId}/export`, { data: {} })
  expect(res.status(), `POST export: ${await res.text()}`).toBe(200)
  const out = (await res.json()) as ExportOut
  return new URL(out.annotated_preview_url, page.url()).href
}

/** The stage transform, the drawn labels and the image size, read through the editor's test hook. */
export function stageState(page: Page) {
  return page.evaluate(() => {
    const hook = window.__astrocaptionEditor!
    return {
      x: hook.stage.x(),
      y: hook.stage.y(),
      scale: hook.stage.scaleX(),
      labels: hook.labelPositions(),
      imageWidth: hook.imageWidth,
      imageHeight: hook.imageHeight,
    }
  })
}

/** A finger on the page, in CSS pixels. `id` tells fingers apart and defaults to the position in
 *  the list, so a finger that stays down must keep its place (or carry an explicit id). */
export interface TouchPoint {
  x: number
  y: number
  id?: number
}

/** Raw touch input (SPEC § 6.5). Playwright's own `page.touchscreen` can only tap, so drags and
 *  two-finger gestures go through the DevTools protocol, which is why the touch spec is Chromium
 *  only. `start` and `move` name every finger that is down after the call. `end` is the other way
 *  round, because that is how Chromium reads the protocol (checked with a probe: a touchEnd that
 *  lists a finger releases that finger and leaves the others down). */
export interface TouchDriver {
  start(points: TouchPoint[]): Promise<void>
  move(points: TouchPoint[]): Promise<void>
  /** Lifts the fingers listed (matched by id), or every finger when none is. */
  end(lifted?: TouchPoint[]): Promise<void>
  /** The browser takes the gesture away (an incoming call, a system gesture). */
  cancel(): Promise<void>
  /** One finger down at the first point, moved through the others in turn, and lifted. Give it
   *  at least two moves when the photo should pan: the first uses up the 10 px of tap slack. */
  path(points: TouchPoint[]): Promise<void>
  /** Two fingers `fromDist` apart either side of `center`, moved in `steps` until they are
   *  `toDist` apart either side of `center + shift`, and lifted. */
  pinch(
    center: TouchPoint,
    fromDist: number,
    toDist: number,
    opts?: { steps?: number; shift?: { x: number; y: number } },
  ): Promise<void>
}

export async function touchDriver(page: Page): Promise<TouchDriver> {
  const cdp = await page.context().newCDPSession(page)
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', points: TouchPoint[]) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: p.id ?? i })),
    })
  const driver: TouchDriver = {
    start: async (points) => void (await send('touchStart', points)),
    move: async (points) => void (await send('touchMove', points)),
    end: async (lifted = []) => void (await send('touchEnd', lifted)),
    cancel: async () => void (await send('touchCancel', [])),
    path: async ([first, ...rest]) => {
      if (!first) return
      await driver.start([first])
      for (const point of rest) await driver.move([point])
      await driver.end()
    },
    pinch: async (center, fromDist, toDist, { steps = 5, shift = { x: 0, y: 0 } } = {}) => {
      const fingers = (t: number): TouchPoint[] => {
        const half = (fromDist + (toDist - fromDist) * t) / 2
        const cx = center.x + shift.x * t
        const cy = center.y + shift.y * t
        return [
          { x: cx - half, y: cy },
          { x: cx + half, y: cy },
        ]
      }
      await driver.start(fingers(0))
      for (let i = 1; i <= steps; i++) await driver.move(fingers(i / steps))
      await driver.end()
    },
  }
  return driver
}

/** Nothing may make the page wider than the window: no page needs a sideways scroll (#169). */
export async function expectNoHorizontalOverflow(page: Page, where: string): Promise<void> {
  const widths = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }))
  expect(widths.scroll, `${where}: page scroll width vs viewport`).toBeLessThanOrEqual(widths.client)
}
