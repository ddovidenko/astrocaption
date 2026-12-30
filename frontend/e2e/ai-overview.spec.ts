import type { APIRequestContext, Page } from '@playwright/test'
import type { ConfigOut, ImageOut } from '../src/api'
import { expect, test } from './fixtures'
import { CLAUDE_KEY, ensureExported, ensureSetUpAndSignedIn, ensureSolvedImage, FAKE_ANTHROPIC_URL, FakeAnthropic, imagesTitled, photoPage, touchDriver } from './helpers'

// The AI overview (#385, SPEC § 5.5) from end to end in a real browser, against the fake
// Anthropic (fake-anthropic.mjs): nothing here reaches the real API or costs anything. The
// owner saves a key and switches the feature on, a publish writes an overview, a signed-out
// visitor reads it, the owner regenerates it, and a refused key pauses the queue with a notice.
// The text is a real recorded answer about the Pleiades, to which the fake adds a closing list of
// this photo's own labels (the app rejects an answer that leaves most of them out). Built bundle
// (`make e2e`).

/** A clean-up write inside `finally`: never throws there, and says so when it did not land. */
async function restore(what: string, send: () => Promise<{ status(): number }>): Promise<void> {
  try {
    const status = (await send()).status()
    if (status !== 200) console.error(`[restore] ${what} answered ${status}`)
  } catch (e) {
    console.error(`[restore] ${what} failed: ${e instanceof Error ? e.message : String(e)}`)
  }
}

const config = async (request: APIRequestContext) => (await (await request.get('/api/config')).json()) as ConfigOut
const image = async (request: APIRequestContext, id: string) => (await (await request.get(`/api/images/${id}`)).json()) as ImageOut

async function save(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible()
}

/** No published photo lacks an overview, by the route's own count: the page's button for them
 *  being absent could also mean the count has not arrived yet. */
async function expectNothingMissing(page: Page): Promise<void> {
  const res = await page.request.get('/api/ai/missing')
  expect(res.status(), 'GET /api/ai/missing').toBe(200)
  expect(((await res.json()) as { count: number }).count).toBe(0)
  await expect(aiPanel(page).getByRole('button', { name: 'Write overviews for all published photos' })).toHaveCount(0)
}

const OWNER_ROUTES = ['/api/images', '/api/config', '/api/ai']

const aiPanel = (page: Page) => page.locator('section.panel', { has: page.getByRole('heading', { name: 'AI overview' }) })

test('a publish writes an overview, a visitor reads it, the owner regenerates it, a refused key pauses it', async ({ page, browser }) => {
  const fake = new FakeAnthropic(page.request)
  await ensureSetUpAndSignedIn(page)
  const card = await ensureSolvedImage(page, 'Orion')
  await ensureExported(card, 'Orion')
  const [orion] = await imagesTitled(page.request, 'Orion')
  expect(orion).toBeTruthy()
  const id = orion!.id
  const published = (on: boolean) => page.request.put(`/api/images/${id}/published`, { data: { published: on } })
  const visitor = await browser.newContext()

  // Before anything is written: an app that already has a Claude key is not the suite's
  // own (the suite leaves none behind), and this story would overwrite and then clear it
  // (#392: `E2E_BASE_URL` pointed at another running app).
  expect((await config(page.request)).anthropic_api_key_set, 'the app under test already has a Claude key: not the suite\'s app').toBe(false)

  try {
    await fake.reset()
    // Unpublished to begin with, so the publish below is the one that writes the overview.
    expect((await published(false)).status()).toBe(200)

    await test.step('the owner saves a key, sees the model list and switches the feature on', async () => {
      await page.goto('/config')
      const panel = aiPanel(page)
      await panel.getByLabel('Claude key', { exact: true }).fill(CLAUDE_KEY)
      await save(page)
      await expect(panel.getByText('Claude API key not set')).toHaveCount(0)
      // The list comes from the key's own models, each with its price from the shipped table.
      const model = panel.getByLabel('Model')
      await expect(model.locator('option', { hasText: 'Claude Sonnet 5.6' })).toHaveCount(1)
      await expect(model.locator('option', { hasText: 'Claude Haiku 5.5' })).toHaveCount(1)
      await expect(model.locator('option', { hasText: 'Claude Sonnet 5.6' })).toContainText('$')
      await panel.getByLabel(/^\s*Write AI overviews/).check()
      await save(page)
      // The key is write-only: nothing the page can read holds it.
      const body = await (await page.request.get('/api/config')).text()
      expect(body).not.toContain(CLAUDE_KEY)
      const cfg = JSON.parse(body) as ConfigOut
      expect([cfg.anthropic_api_key_set, cfg.ai_overview_enabled]).toEqual([true, true])
      // Saving wrote nothing, and nothing published is waiting to be written.
      expect((await fake.state()).messages).toBe(0)
      await expectNothingMissing(page)
    })

    await test.step('publishing the photo writes its overview', async () => {
      await page.goto('/images')
      const orionCard = page.locator('article.card', { hasText: 'Orion' })
      await orionCard.getByRole('button', { name: 'Publish' }).click()
      await expect(orionCard.getByRole('button', { name: 'Unpublish' })).toBeVisible()
      await expect.poll(async () => (await image(page.request, id)).overview?.state, { timeout: 60_000 }).toBe('ready')
      const cfg = await config(page.request)
      const sent = await fake.state()
      expect([sent.mode, sent.messages]).toEqual(['success', 1])
      // What was sent: the chosen model, the picture, and the photo's labels.
      expect(sent.last).toMatchObject({ model: cfg.ai_overview_model, web_search: cfg.ai_overview_web_search, has_image: true })
      expect(sent.last!.labels).toBeGreaterThan(0)
      expect(cfg.ai_overview_web_search, 'web search is on by default, so the answer below has sources').toBe(true)
      // A ready overview says nothing on the card.
      await page.reload()
      await expect(orionCard.getByRole('button', { name: 'Unpublish' })).toBeVisible()
      await expect(orionCard.getByText(/^AI overview[ :]/)).toHaveCount(0)
    })

    const pub = await visitor.newPage()
    const asked: string[] = []
    pub.on('request', (r) => asked.push(new URL(r.url()).pathname))

    await test.step('a signed-out visitor reads it', async () => {
      await pub.goto(`/gallery/${id}`)
      await pub.getByRole('button', { name: 'AI overview' }).click()
      const text = pub.getByRole('complementary', { name: 'AI overview' })
      await expect(text.getByRole('heading', { name: 'The Pleiades and their borrowed glow' })).toBeVisible()
      // The fake's closing list: this photo's labels were sent, and a Markdown list is drawn as one.
      await expect(text.getByRole('heading', { name: 'Labelled in this frame' })).toBeVisible()
      await expect(text.getByRole('listitem').filter({ hasText: /^M 42$/ })).toHaveCount(1)
      await expect(text.getByRole('heading', { name: 'Sources' })).toBeVisible()
      const links = text.locator('.overview-sources a')
      expect(await links.count()).toBeGreaterThan(0)
      for (const href of await links.evaluateAll((all) => all.map((a) => a.getAttribute('href')))) {
        expect(href).toMatch(/^https:\/\//)
      }
      await expect(text.getByText('Written by AI. It may contain mistakes.')).toBeVisible()
      // Raw Markdown never reaches the page.
      const prose = await text.innerText()
      expect(prose).not.toMatch(/\*\*|^#+ |\]\(/m)
      // The page as the server sends it carries the same text, and opens its description with
      // it (#391): a crawler reads the overview without running the app.
      const served = await (await pub.request.get(`/gallery/${id}`)).text()
      expect(served).toContain('<h2>AI overview</h2>')
      expect(served).toContain('The Pleiades and their borrowed glow')
      expect(served).not.toMatch(/<meta name="description" content="[^"]*uploaded \d/)
      // Reading only: no owner control, and no owner route was asked for.
      await expect(text.getByRole('button', { name: /Regenerate|Retry|Write the overview/ })).toHaveCount(0)
      expect(asked.filter((p) => OWNER_ROUTES.some((r) => p.startsWith(r)))).toEqual([])
    })

    await test.step('on a phone a finger swipes the sheet open and closed (#405)', async () => {
      const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
      try {
        const tab = await phone.newPage()
        const touch = await touchDriver(tab)
        const sheet = tab.getByRole('complementary', { name: 'AI overview' })
        const title = sheet.getByRole('heading', { name: 'The Pleiades and their borrowed glow' })
        const lowered = () => sheet.evaluate((e) => new DOMMatrixReadOnly(getComputedStyle(e).transform).m42)
        const swipeUpOnPhoto = () => touch.path([{ x: 195, y: 600 }, { x: 195, y: 580 }, { x: 195, y: 450 }])
        await tab.goto(`/gallery/${id}`)
        await expect(tab.getByTestId('zoom-readout')).toHaveText(/%$/)

        // Up on the photo, which is whole in its stage: the sheet, over the lower 60%.
        await swipeUpOnPhoto()
        await expect(title).toBeVisible()
        await expect.poll(lowered).toBe(0)
        const box = (await sheet.boundingBox())!
        expect(Math.round(box.y)).toBe(Math.round(844 * 0.4))
        const grip = { x: 150, y: box.y + 24 }
        const text = { x: 195, y: box.y + 200 }

        // The header follows the finger; let go after a little, the sheet goes back up.
        await touch.start([grip])
        await touch.move([{ x: grip.x, y: grip.y + 20 }])
        await touch.move([{ x: grip.x, y: grip.y + 50 }])
        expect(await lowered()).toBe(50)
        await tab.waitForTimeout(250) // rested: no flick
        await touch.end()
        await expect.poll(lowered).toBe(0)
        await expect(title).toBeVisible()

        // In the text a finger reads: up scrolls it, and down scrolls it back, the sheet staying.
        const body = sheet.getByRole('group', { name: "The overview's text" })
        await touch.path([text, { x: text.x, y: text.y - 40 }, { x: text.x, y: text.y - 160 }])
        await expect.poll(() => body.evaluate((e) => e.scrollTop)).toBeGreaterThan(0)
        await body.evaluate((e) => e.scrollTo(0, 60))
        await touch.path([text, { x: text.x, y: text.y + 20 }, { x: text.x, y: text.y + 40 }])
        await tab.waitForTimeout(300)
        await expect(title).toBeAttached()
        expect(await lowered()).toBe(0)

        // From its top, down closes the sheet; so does down on the header.
        await body.evaluate((e) => e.scrollTo(0, 0))
        await touch.path([text, { x: text.x, y: text.y + 30 }, { x: text.x, y: text.y + 150 }, { x: text.x, y: text.y + 300 }])
        await expect(sheet).toHaveCount(0)
        await swipeUpOnPhoto()
        await expect(title).toBeVisible()
        // At rest before the finger comes down (#484): while the sheet is still on its way up
        // its header is not yet where `grip` is, the finger lands on the photo, and down on
        // the photo is no gesture at all.
        await expect.poll(lowered).toBe(0)
        await touch.path([grip, { x: grip.x, y: grip.y + 30 }, { x: grip.x, y: grip.y + 300 }])
        await expect(sheet).toHaveCount(0)
        await expect(tab).toHaveURL(photoPage(id))
      } finally {
        await phone.close()
      }
    })

    await test.step('the owner regenerates it, after being asked', async () => {
      await page.goto(`/gallery/${id}`)
      await page.getByRole('button', { name: 'AI overview' }).click()
      const text = page.getByRole('complementary', { name: 'AI overview' })
      await expect(text.getByRole('heading', { name: 'The Pleiades and their borrowed glow' })).toBeVisible()
      await text.getByRole('button', { name: 'Regenerate' }).click()
      await expect(text.getByText(/^Write this overview again\?/)).toBeVisible()
      expect((await fake.state()).messages, 'asking is not yet writing').toBe(1)
      await text.getByRole('button', { name: 'Regenerate' }).click()
      await expect.poll(async () => (await fake.state()).messages, { timeout: 60_000 }).toBe(2)
      await expect.poll(async () => (await image(page.request, id)).overview?.state, { timeout: 60_000 }).toBe('ready')
      // The text is still there once the new one has landed, and the strip offers Regenerate again.
      await expect(text.getByRole('heading', { name: 'The Pleiades and their borrowed glow' })).toBeVisible()
      await expect(text.getByRole('button', { name: 'Regenerate' })).toBeVisible()
    })

    await test.step('the config page counts both', async () => {
      await page.goto('/config')
      const panel = aiPanel(page)
      // Whatever the price table says they cost: two were written, and both are on the books.
      await expect(panel.getByText(/^This month: \$\d+\.\d\d of \$5\.00, 2 overviews, about \$\d+\.\d\d each\.$/)).toBeVisible()
      expect((await config(page.request)).ai_usage.month_spend_usd).toBeGreaterThan(0)
      await expectNothingMissing(page)
    })

    await test.step('hidden from visitors, the visitor has no pill and the owner still has', async () => {
      const panel = aiPanel(page)
      await panel.getByLabel(/^\s*Hide overviews from visitors/).check()
      await save(page)
      await pub.goto(`/gallery/${id}`)
      await expect(pub.getByRole('link', { name: /Download annotated image/ })).toBeVisible() // the viewer has loaded
      await expect(pub.getByRole('button', { name: 'AI overview' })).toHaveCount(0)
      expect((await pub.request.get(`/api/gallery/${id}/overview`)).status()).toBe(404)
      // Nor is it in the page the server sends, to the visitor or to the signed-in owner.
      for (const reader of [pub.request, page.request]) {
        const served = await (await reader.get(`/gallery/${id}`)).text()
        expect(served).toContain('<article class="page-text">')
        expect(served).not.toContain('Pleiades')
      }
      await page.goto(`/gallery/${id}`)
      await expect(page.getByRole('button', { name: 'AI overview' })).toBeVisible()
      await page.goto('/config')
      await aiPanel(page).getByLabel(/^\s*Hide overviews from visitors/).uncheck()
      await save(page)
    })

    await test.step('a refused key pauses the queue with a notice, and the old text stays', async () => {
      await fake.mode('refuse_key')
      await page.goto(`/gallery/${id}`)
      await page.getByRole('button', { name: 'AI overview' }).click()
      const text = page.getByRole('complementary', { name: 'AI overview' })
      await text.getByRole('button', { name: 'Regenerate' }).click()
      await text.getByRole('button', { name: 'Regenerate' }).click()
      await expect
        .poll(async () => ((await (await page.request.get('/api/ai/status')).json()) as { notice: string | null }).notice, { timeout: 60_000 })
        .not.toBeNull()
      expect((await fake.state()).messages, 'a refused request wrote nothing').toBe(2)
      await page.goto('/images')
      const notice = page.getByText(/^AI overviews are paused\./)
      await expect(notice).toBeVisible()
      await expect(notice.locator('..').getByRole('link', { name: 'Config' })).toBeVisible()
      await pub.goto(`/gallery/${id}`)
      await pub.getByRole('button', { name: 'AI overview' }).click()
      await expect(pub.getByRole('heading', { name: 'The Pleiades and their borrowed glow' })).toBeVisible()
      // In all of this the visitor's browser never asked an owner route.
      expect(asked.filter((p) => OWNER_ROUTES.some((r) => p.startsWith(r)))).toEqual([])
    })
  } finally {
    await visitor.close().catch((e: unknown) => console.error(`[restore] closing the visitor failed: ${String(e)}`))
    // Later specs expect the feature off, no key, and Orion unpublished.
    await restore('fake anthropic reset', () => page.request.post(`${FAKE_ANTHROPIC_URL}/_fake/reset`, { data: {} }))
    await restore('PUT /api/config', () =>
      page.request.put('/api/config', { data: { ai_overview_enabled: false, ai_overview_signed_in_only: false, anthropic_api_key: null } }),
    )
    await restore('unpublish Orion', () => published(false))
  }
})
