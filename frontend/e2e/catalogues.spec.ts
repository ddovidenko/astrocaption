import type { Browser, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import {
  ensureExported,
  ensureSetUpAndSignedIn,
  ensureSolvedImage,
  expectNoHorizontalOverflow,
  fetchObjects,
  imagesTitled,
  putAnnotations,
  withAnnotationsRestored,
} from './helpers'

// The Catalogues section (SPEC § 5.6, #302) on the Orion fixture, whose M 42 label is on: the
// owner's Messier tile follows the labels, a card opens the list filtered to its entry, and a
// visitor sees published entries only, with the gaps appearing when the owner shows them.
// Built bundle (`make e2e`).

/** The N of the Messier tile's "N of 110". */
async function messierCount(page: Page): Promise<number> {
  const tile = page.getByRole('navigation', { name: 'Catalogues' }).getByRole('link', { name: /^Messier/ })
  await expect(tile).toContainText(/\d+ of 110/)
  return Number(/(\d+) of 110/.exec((await tile.textContent()) ?? '')![1])
}

/** A clean-up write inside `finally`. It never throws there (that would replace the test's own
 *  failure and skip the steps after it), so a write that did not land is said out loud: the
 *  specs share one data dir, and the next one would fail for a reason that is not its own. */
async function putBack(page: Page, url: string, data: object): Promise<void> {
  try {
    const res = await page.request.put(url, { data })
    if (res.status() !== 200) console.error(`[restore] PUT ${url} answered ${res.status()}`)
  } catch (e) {
    console.error(`[restore] PUT ${url} failed: ${e instanceof Error ? e.message : String(e)}`)
  }
}

const entry = (page: Page, designation: string) =>
  page.locator('.catalogue-entry').filter({ has: page.locator('.designation', { hasText: new RegExp(`^${designation}$`) }) })

test('the Messier tile follows the labels, and a card opens the filtered list', async ({ page }) => {
  await ensureSetUpAndSignedIn(page)
  await ensureSolvedImage(page, 'Orion')
  const [image] = await imagesTitled(page.request, 'Orion')
  expect(image).toBeTruthy()
  const m42 = (await fetchObjects(page, image!.id)).find((o) => o.catalog_names.includes('M 42'))
  expect(m42, 'the Orion fixture has M 42').toBeTruthy()

  await page.getByRole('link', { name: 'Catalogues', exact: true }).click()
  await expect(page).toHaveURL(/\/catalogues$/)
  await expect(page.getByRole('heading', { level: 2 })).toContainText('Messier')
  await expect(page).toHaveTitle(/^Messier catalogue · /)
  await expect(page.locator('.catalogue-entry')).toHaveCount(110)
  const before = await messierCount(page)
  expect(before).toBeGreaterThan(0)
  await expect(entry(page, 'M 42').locator('img')).toBeVisible()
  await expect(entry(page, 'M 1')).toHaveClass(/gap/)

  await withAnnotationsRestored(page, image!.id, async (doc) => {
    expect(doc.labels.find((l) => l.object_id === m42!.id)?.enabled).toBe(true)
    // M 42's label alone unticks M 42: the labels of M 43 and Sh2-279, inside the nebula's
    // circle, do not stand in for it (#316).
    const withoutM42 = doc.labels.map((l) => (l.object_id === m42!.id ? { ...l, enabled: false } : l))
    const saved = await putAnnotations(page, image!.id, { style: doc.style, labels: withoutM42, version: doc.version })
    await page.reload()
    expect(await messierCount(page)).toBe(before - 1)
    await expect(entry(page, 'M 42')).toHaveClass(/gap/)
    // The gap says why (#307): the nebula is in this image with its label off, a click away.
    await expect(entry(page, 'M 42')).toHaveClass(/label-off/)
    await expect(entry(page, 'M 42')).toContainText('In frame, label off')
    await expect(entry(page, 'M 42')).toHaveAttribute('href', `/images/${image!.id}`)
    await expect(entry(page, 'M 1')).not.toHaveClass(/label-off/)
    // With every label off nothing is photographed.
    const labels = doc.labels.map((l) => ({ ...l, enabled: false }))
    await putAnnotations(page, image!.id, { style: doc.style, labels, version: saved.version })
    await page.reload()
    expect(await messierCount(page)).toBe(0)
    await page.getByRole('button', { name: 'Photographed' }).click()
    await expect(page).toHaveURL(/\/catalogues\?show=photographed$/)
    await expect(page.getByText('Nothing photographed yet.')).toBeVisible()
  })

  await page.goto('/catalogues')
  expect(await messierCount(page)).toBe(before)
  // The card is a link to the images list, filtered to exactly this entry.
  await entry(page, 'M 42').click()
  await expect(page).toHaveURL(/\/\?entry=messier%3AM\+42$/)
  await expect(page.locator('article.card', { hasText: 'Orion' })).toBeVisible()
  const chip = page.getByRole('button', { name: 'M 42 ×' })
  await expect(chip).toBeVisible()
  await chip.click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.locator('article.card', { hasText: 'Orion' })).toBeVisible()

  // Another catalogue is its own URL; an unknown one falls back to the first.
  await page.goto('/catalogues/barnard')
  await expect(page.getByRole('heading', { level: 2 })).toContainText('Barnard')
  await expect(page.locator('.catalogue-entry')).toHaveCount(349)
  await page.goto('/catalogues/nope')
  await expect(page).toHaveURL(/\/catalogues$/)
})

test('a visitor sees published entries only, and the gaps when the owner shows them', async ({ page, browser }) => {
  await ensureSetUpAndSignedIn(page)
  const card = await ensureSolvedImage(page, 'Orion')
  await ensureExported(card, 'Orion')
  const [image] = await imagesTitled(page.request, 'Orion')
  expect(image).toBeTruthy()
  const visitor = await browser.newContext()
  const pub = await visitor.newPage()
  try {
    // Nothing published: the tiles count nothing and the grid says so.
    await pub.goto('/catalogues')
    await expect(pub.getByText('Nothing photographed yet.')).toBeVisible()
    expect(await messierCount(pub)).toBe(0)

    const published = await page.request.put(`/api/images/${image!.id}/published`, { data: { published: true } })
    expect(published.status()).toBe(200)
    await pub.goto('/')
    const nav = pub.locator('header nav')
    await expect(nav.getByRole('link')).toHaveText(['Gallery', 'Catalogues', 'Log in'])
    await nav.getByRole('link', { name: 'Catalogues' }).click()
    await expect(pub).toHaveURL(/\/catalogues$/)
    const count = await messierCount(pub)
    expect(count).toBeGreaterThan(0)
    await expect(pub.locator('.catalogue-entry')).toHaveCount(count)
    await expect(pub.locator('.catalogue-entry.gap')).toHaveCount(0)
    await expect(pub.getByRole('group', { name: 'Show' })).toHaveCount(0)
    const m42 = entry(pub, 'M 42')
    await expect(m42.locator('img')).toHaveAttribute('src', new RegExp(`^/api/gallery/${image!.id}/files/thumb`))
    await expect.poll(() => m42.locator('img').evaluate((e: HTMLImageElement) => e.naturalWidth)).toBeGreaterThan(0)

    // The shell a crawler reads carries the page's own head.
    const res = await pub.request.get('/catalogues/messier')
    const origin = new URL(res.url()).origin
    const html = await res.text()
    expect(html).toContain('<title>Messier catalogue · ')
    expect(html).toContain(`<link rel="canonical" href="${origin}/catalogues/messier" />`)
    expect(html).toContain(`content="${count} of 110 Messier objects photographed."`)
    expect(await (await pub.request.get('/sitemap.xml')).text()).toContain(`${origin}/catalogues/messier</loc>`)

    await m42.click()
    await expect(pub).toHaveURL(/\/gallery\?entry=messier%3AM\+42$/)
    await expect(pub.locator('.gallery-card', { hasText: 'Orion' })).toBeVisible()
    await expect(pub.getByRole('button', { name: 'M 42 ×' })).toBeVisible()

    // The owner's two switches (Config): gaps appear with the chips, and the total goes.
    const put = (data: object) => page.request.put('/api/config', { data })
    expect((await put({ catalogues_show_missing: true, catalogues_show_completion: false })).status()).toBe(200)
    await pub.goto('/catalogues')
    await expect(pub.locator('.catalogue-entry')).toHaveCount(110)
    await expect(pub.getByRole('group', { name: 'Show' })).toBeVisible()
    await expect(pub.getByRole('heading', { level: 2 })).toHaveText(`Messier · ${count} photographed`)
    await expect(pub.locator('.catalogue-pct')).toHaveCount(0)
    await pub.getByRole('button', { name: 'Missing' }).click()
    await expect(pub.locator('.catalogue-entry')).toHaveCount(110 - count)
  } finally {
    // Back to what the other specs expect, whatever failed above (#116): the two switches at
    // their defaults and Orion unpublished.
    await visitor.close()
    await putBack(page, '/api/config', { catalogues_show_missing: false, catalogues_show_completion: true })
    await putBack(page, `/api/images/${image!.id}/published`, { published: false })
  }
})

// What the sky allows from the owner's site (#444, SPEC § 5.6), on the built bundle with the
// page's clock held at 21:00 UTC on 27 December 2026. From 47.37° N, 8.54° E that evening M 42,
// photographed on the Orion fixture, is above 30° until about 00:46; M 8 is a summer object that
// never gets that high there. A visitor's page has none of it.
test('with a site saved, cards say what qualifies tonight, and the Tonight chip narrows the grid', async ({ page, browser }) => {
  await ensureSetUpAndSignedIn(page)
  await ensureSolvedImage(page, 'Orion')
  const site = { observer_sites: [{ id: 'home', name: 'Home', latitude: 47.37, longitude: 8.54, time_zone: null }], observer_default_site: 'home', observer_min_altitude: 30, observer_min_minutes: 30 }
  expect((await page.request.put('/api/config', { data: site })).status()).toBe(200)
  try {
    await page.clock.setFixedTime(new Date('2026-12-27T21:00:00Z'))
    await page.goto('/catalogues')
    await expect(page.locator('.catalogue-entry')).toHaveCount(110)

    const m42 = entry(page, 'M 42')
    await expect(m42).toHaveClass(/up-tonight/)
    await expect(m42.locator('.tonight-pill')).toHaveText('Tonight')
    await expect(m42.locator('.sky-window')).toHaveText(/^now–.+ · peak 37°$/)
    await expect(m42.locator('.sky-path')).toHaveText(/^\S+( → \S+){1,2}$/)
    await expect(m42.getByRole('img', { name: /^Best / })).toBeVisible()
    // Still the one link it was.
    await expect(m42).toHaveAttribute('href', /^\/\?entry=messier/)

    // The Moon (#458): said once on the page, and on the card of an entry it is near while
    // it is up in that entry's window. That night it is 78 % lit and up until after dawn;
    // the Beehive is some 25° from it, M 42 some 69°.
    await expect(page.locator('.moon-line')).toHaveText('Moon 78% lit, waning · up until dawn · new in 11 days · full in 25 days')
    // The drawn Moon before the words; a press on the line adds how long since the last of each.
    await expect(page.locator('.moon-line .moon-glyph-lit')).toHaveCount(1)
    await page.locator('.moon-more').click()
    await expect(page.locator('.moon-since')).toHaveText('Full 4 days ago · New 19 days ago')
    await page.locator('.moon-more').click()
    await expect(page.locator('.moon-since')).toHaveCount(0)
    await expect(entry(page, 'M 44').locator('.moon-pill')).toHaveText(/^Moon \d+° away$/)
    await expect(m42.locator('.moon-pill')).toHaveCount(0)

    const m8 = entry(page, 'M 8')
    await expect(m8).not.toHaveClass(/up-tonight/)
    await expect(m8.locator('.sky-never')).toHaveText('Never above 30° from here')
    await expect(m8.locator('.sky-months')).toHaveCount(0)

    // The strips of one row of cards sit at one height, whether a card qualifies tonight or
    // not (#455): M 1 does, M 2 does not, M 3 does.
    const stripTop = async (designation: string) => Math.round((await entry(page, designation).locator('.sky-months').boundingBox())!.y)
    expect(await stripTop('M 2')).toBe(await stripTop('M 1'))
    expect(await stripTop('M 3')).toBe(await stripTop('M 1'))

    // The strip is one row of twelve, also on a phone's two columns.
    await page.setViewportSize({ width: 390, height: 844 })
    const cells = await m42.locator('.sky-months span').evaluateAll((spans) => spans.map((s) => Math.round(s.getBoundingClientRect().top)))
    expect(cells).toHaveLength(12)
    expect(new Set(cells).size).toBe(1)
    await page.setViewportSize({ width: 1280, height: 720 })

    // The chart: a button beside the card, never in its link; a dialog with the night's curve.
    await expect(page.getByRole('button', { name: 'Altitude chart for M 8', exact: true })).toHaveCount(0)
    const chartButton = page.getByRole('button', { name: 'Altitude chart for M 42', exact: true })
    await chartButton.click()
    await expect(page).toHaveURL(/\/catalogues$/)
    const dialog = page.getByRole('dialog', { name: 'M 42 · Orion Nebula' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('img', { name: /^Altitude of M 42 tonight\. now–.+ · peak 37°\. Moon 78% lit · \d+° away · up until dawn$/ })).toBeVisible()
    // The Moon's own curve on the chart, and its numbers for this object under the window.
    await expect(dialog.locator('.moon-curve')).toHaveCount(1)
    await expect(dialog.locator('.sky-moon')).toHaveText(/^Moon 78% lit · \d+° away · up until dawn$/)
    await expect(dialog.locator('.sky-now')).toHaveText(/^Now: alt \d+°, az \d+° \(\w+\)$/)
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(chartButton).toBeFocused()
    // By keyboard, and on a phone: it fits, and Close is a full-size target.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.keyboard.press('Enter')
    await expect(dialog).toBeVisible()
    await expectNoHorizontalOverflow(page, 'the altitude chart dialog on a phone')
    const dialogBox = (await dialog.boundingBox())!
    expect(dialogBox.x).toBeGreaterThanOrEqual(0)
    expect(dialogBox.x + dialogBox.width).toBeLessThanOrEqual(390)
    expect((await dialog.getByRole('button', { name: 'Close' }).boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(dialog).toHaveCount(0)
    // A phone on its side: a short, wide window. All of the dialog is in it, from its heading
    // to Close, with nothing scrolled out of sight inside it.
    await page.setViewportSize({ width: 844, height: 390 })
    await chartButton.click()
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('heading', { name: 'M 42 · Orion Nebula' })).toBeInViewport({ ratio: 1 })
    await expect(dialog.getByRole('img')).toBeInViewport({ ratio: 1 })
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeInViewport({ ratio: 1 })
    const inner = await dialog.evaluate((el) => ({ top: el.scrollTop, scroll: el.scrollHeight, client: el.clientHeight }))
    expect(inner.top).toBe(0)
    expect(inner.scroll).toBeLessThanOrEqual(inner.client)
    // The chart is still large enough to read: at least a third of the window's height.
    expect((await dialog.getByRole('img').boundingBox())!.height).toBeGreaterThanOrEqual(130)
    // A smaller phone on its side, and a very small one: the chart is narrower there, and its
    // words must still be legible (as large as they are on a phone held upright) and apart.
    for (const size of [
      { width: 667, height: 375 },
      { width: 740, height: 360 },
      { width: 568, height: 320 },
    ]) {
      await page.setViewportSize(size)
      const at = `${size.width} × ${size.height}`
      await expect(dialog.getByRole('button', { name: 'Close' }), at).toBeInViewport({ ratio: 1 })
      const chart = await dialog.getByRole('img').evaluate((svg) => {
        // The picture's own scale on the screen, exact even where the chart is letterboxed (#457).
        const scale = (svg as SVGSVGElement).getScreenCTM()!.a
        // The hours are written twice, for two sizes of type; the stylesheet shows one set.
        const shown = [...svg.querySelectorAll('.hour-label')].filter((t) => t.getClientRects().length > 0)
        const boxes = shown.map((t) => t.getBoundingClientRect())
        return {
          type: parseFloat(getComputedStyle(shown[0]!).fontSize) * scale,
          labels: shown.length,
          apart: boxes.every((box, i) => i === 0 || box.left >= boxes[i - 1]!.right + 2),
          inside: boxes.every((box) => box.left >= svg.getBoundingClientRect().left && box.right <= svg.getBoundingClientRect().right),
        }
      })
      expect(chart.type, `chart type at ${at}`).toBeGreaterThanOrEqual(8.5)
      expect(chart.labels, `hour labels at ${at}`).toBeGreaterThanOrEqual(2)
      expect(chart.apart, `hour labels apart at ${at}`).toBe(true)
      expect(chart.inside, `hour labels inside the chart at ${at}`).toBe(true)
      const fits = await dialog.evaluate((el) => el.scrollHeight <= el.clientHeight)
      expect(fits, `no inner scroll at ${at}`).toBe(true)
    }
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await page.setViewportSize({ width: 1280, height: 720 })

    await page.getByRole('button', { name: 'Tonight' }).click()
    await expect(page).toHaveURL(/\/catalogues\?tonight=1$/)
    await expect(m8).toHaveCount(0)
    const left = await page.locator('.catalogue-entry').count()
    expect(left).toBeGreaterThan(0)
    expect(left).toBeLessThan(110)
    await expect(page.locator('.catalogue-entry.up-tonight')).toHaveCount(left)
    // Missing and Tonight together: the shooting list, without what is already photographed.
    await page.getByRole('button', { name: 'Missing' }).click()
    // Both choices are in the URL, in the order they were made.
    await expect(page).toHaveURL(/\?tonight=1&show=missing$/)
    await expect(entry(page, 'M 42')).toHaveCount(0)
    await expect(page.locator('.catalogue-entry.up-tonight')).not.toHaveCount(0)

    // A visitor: no chip, no sky lines, and nobody asked for the config.
    const visitor = await browser.newContext()
    try {
      const theirs = await visitor.newPage()
      const asked: string[] = []
      theirs.on('request', (r) => void (r.url().includes('/api/config') && asked.push(r.url())))
      await theirs.clock.setFixedTime(new Date('2026-12-27T21:00:00Z'))
      await theirs.goto('/catalogues?tonight=1')
      await theirs.waitForLoadState('networkidle')
      await expect(theirs.getByRole('button', { name: 'Tonight' })).toHaveCount(0)
      await expect(theirs.locator('.sky-months, .sky-never, .tonight-pill, .up-tonight, .catalogue-cell, .sky-chart-button, .moon-line, .moon-pill')).toHaveCount(0)
      expect(asked).toEqual([])
    } finally {
      await visitor.close()
    }
  } finally {
    await putBack(page, '/api/config', { observer_sites: [] })
  }
})

// #451: several saved sites. The page plans for the one in its address, and reads times on that
// site's clock, with its zone, when it is not the browser's. The browser's own zone is fixed for
// this test, eight hours behind Namibia's, so that it is the same wherever the suite runs.
test.describe('with the browser in Chicago', () => {
  test.use({ timezoneId: 'America/Chicago' })

  test('the owner plans for one of several sites, each on its own clock', async ({ page, browser }) => {
    await plansForSeveralSites(page, browser)
  })
})

async function plansForSeveralSites(page: Page, browser: Browser): Promise<void> {
  await ensureSetUpAndSignedIn(page)
  await ensureSolvedImage(page, 'Orion')
  const sites = {
    observer_sites: [
      { id: 'home', name: 'Home', latitude: 47.37, longitude: 8.54, time_zone: null },
      { id: 'namibia', name: 'Namibia', latitude: -23.24, longitude: 16.36, time_zone: 'Africa/Windhoek' },
    ],
    observer_default_site: 'home',
    observer_min_altitude: 30,
    observer_min_minutes: 30,
  }
  expect((await page.request.put('/api/config', { data: sites })).status()).toBe(200)
  try {
    await page.clock.setFixedTime(new Date('2026-12-27T21:00:00Z'))
    await page.goto('/catalogues')
    await expect(page.locator('.catalogue-entry')).toHaveCount(110)
    const picker = page.getByLabel('Planning for')
    await expect(picker).toHaveValue('home')
    await expect(picker.locator('option')).toHaveText(['Home', 'Namibia'])
    await expect(page.locator('.planning')).not.toContainText('Times are')
    // The sentence's place is in the page, empty, before it has anything to say: a screen
    // reader announces words put into a region it knows, and never one that was not drawn.
    await expect(page.locator('.planning-note')).toHaveText('')
    expect(await page.locator('.planning-note').evaluate((el) => getComputedStyle(el).display)).not.toBe('none')
    // M 8 never gets to 30° from Zurich; from 23° south it has its months.
    await expect(entry(page, 'M 8').locator('.sky-never')).toHaveCount(1)

    await picker.selectOption('namibia')
    await expect(page).toHaveURL(/\/catalogues\?site=namibia$/)
    await expect(page.locator('.planning')).toContainText("Times are the site's (CAT), 8 hours ahead of yours.")
    await expect(entry(page, 'M 8').locator('.sky-months')).toHaveCount(1)
    // A window's times carry the site's zone: its letters, or its offset where the browser has none.
    const m42 = entry(page, 'M 42')
    await expect(m42.locator('.sky-window')).toHaveText(/–\S+( [AP]M)? (CAT|UTC\+2) · peak \d+°$/)
    // The choice travels with the tiles, and with the chips.
    await expect(page.getByRole('navigation', { name: 'Catalogues' }).getByRole('link', { name: /Caldwell/ })).toHaveAttribute('href', /site=namibia/)
    await page.getByRole('button', { name: 'Tonight' }).click()
    await expect(page).toHaveURL(/\?site=namibia&tonight=1$/)
    await page.getByRole('button', { name: 'Tonight' }).click()

    // The chart's dialog gives both clocks, and still fits a phone on its side.
    await page.getByRole('button', { name: 'Altitude chart for M 42' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.locator('.sky-window')).toHaveText(/ at the site · .+ for you · peak \d+°$/)
    // Two clocks, not one printed twice.
    const [theirs, mine] = (await dialog.locator('.sky-window').innerText()).split(' · ')
    expect(theirs!.replace(' at the site', '')).not.toBe(mine!.replace(' for you', ''))
    // Up to 840 px wide the long lines are under the chart (#498): the window on both clocks
    // with its peak, and the Moon's, are all there on the smallest phone, a phone whose
    // browser bar is showing (667 × 331) and the widest window of that layout.
    for (const size of [
      { width: 844, height: 390 },
      { width: 840, height: 360 },
      { width: 667, height: 375 },
      { width: 667, height: 331 },
      { width: 568, height: 320 },
    ]) {
      await page.setViewportSize(size)
      const at = `${size.width} × ${size.height}`
      await expect(dialog.getByRole('button', { name: 'Close' }), at).toBeInViewport({ ratio: 1 })
      await expect(dialog.locator('.sky-peak'), at).toBeInViewport({ ratio: 1 })
      await expect(dialog.locator('.sky-moon'), at).toBeInViewport({ ratio: 1 })
      expect(await dialog.evaluate((el) => el.scrollHeight <= el.clientHeight), `no inner scroll at ${at}`).toBe(true)
      if (size.width <= 840) {
        const under = await dialog.evaluate((el) => {
          const top = (selector: string) => el.querySelector(selector)!.getBoundingClientRect()
          return top('.sky-window').top >= top('.altitude-chart').bottom && top('.sky-moon').top >= top('.sky-window').bottom && top('.sky-now').left > top('.altitude-chart').right
        })
        expect(under, `the long lines under the chart at ${at}`).toBe(true)
      }
    }
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1280, height: 720 })

    // The default again is the address without the parameter.
    await picker.selectOption('home')
    await expect(page).toHaveURL(/\/catalogues$/)

    // A visitor has no picker, whatever the address says.
    const visitor = await browser.newContext()
    try {
      const theirs = await visitor.newPage()
      const asked: string[] = []
      theirs.on('request', (r) => void (r.url().includes('/api/config') && asked.push(r.url())))
      await theirs.goto('/catalogues?site=namibia')
      await theirs.waitForLoadState('networkidle')
      await expect(theirs.getByRole('navigation', { name: 'Catalogues' })).toBeVisible()
      expect(asked).toEqual([])
      await expect(theirs.locator('.planning')).toHaveCount(0)
      await expect(theirs.getByLabel('Planning for')).toHaveCount(0)
    } finally {
      await visitor.close()
    }
  } finally {
    await putBack(page, '/api/config', { observer_sites: [] })
  }
}

test('the Config page saves the two Catalogues switches', async ({ page }) => {
  await ensureSetUpAndSignedIn(page)
  try {
    await page.goto('/config')
    const missing = page.getByLabel('Show missing entries to visitors')
    await expect(missing).not.toBeChecked()
    await expect(page.getByLabel('Show completion to visitors')).toBeChecked()
    await missing.check()
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('Saved.', { exact: true })).toBeVisible()
    await page.reload()
    await expect(page.getByLabel('Show missing entries to visitors')).toBeChecked()
  } finally {
    await putBack(page, '/api/config', { catalogues_show_missing: false })
  }
})
