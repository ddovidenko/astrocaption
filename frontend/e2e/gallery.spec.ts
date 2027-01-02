import { expect, test } from './fixtures'
import { ensureExported, ensureSetUpAndSignedIn, ensureSolvedImage, imagesTitled, photoPage } from './helpers'

// The visitor's side of SPEC § 5.5: an exported image is published from its card, a signed-out
// browser finds it on `/`, hovering swaps to the annotated preview, the full view downloads the
// export, and an unpublished image is a plain 404 page. Runs against the built bundle (`make e2e`).
test('publish, gallery hover, full view download, unpublish', async ({ page, browser }) => {
  await ensureSetUpAndSignedIn(page)
  const card = await ensureSolvedImage(page, 'Orion')
  await ensureExported(card, 'Orion')
  const [image] = await imagesTitled(page.request, 'Orion')
  expect(image).toBeTruthy()

  try {
    await card.getByRole('button', { name: 'Publish' }).click()
    await expect(card.getByText('Published')).toBeVisible()
    await expect(card.getByRole('button', { name: 'Unpublish' })).toBeVisible()

    // A second, cookie-less browser context is the visitor.
    const visitor = await browser.newContext()
    const pub = await visitor.newPage()
    try {
      await pub.goto('/')
      await expect(pub).toHaveURL(/\/$/)
      await expect(pub.getByRole('link', { name: 'Log in' })).toBeVisible()
      const galleryCard = pub.locator('.gallery-card', { hasText: 'Orion' })
      await expect(galleryCard).toBeVisible()
      await expect(galleryCard.locator('figcaption')).toBeInViewport()
      await expect(galleryCard.locator('figcaption')).toContainText('Orion')
      // The fixture carries no EXIF, so the card names the upload day (#535).
      await expect(galleryCard.locator('figcaption time')).toHaveText(/^uploaded \d{1,2} \w{3} \d{4}$/)
      // Its labelled catalogue entries are chips, each a link to that object's photos; a
      // visitor gets no pencil.
      await expect(galleryCard.locator('.card-chips a').first()).toHaveAttribute('href', /^\/gallery\?entry=messier%3AM\+4\d$/)
      await expect(galleryCard.locator('.card-edit')).toHaveCount(0)

      const overlay = galleryCard.locator('img.overlay')
      await expect(overlay).toHaveCSS('opacity', '0')
      await galleryCard.hover()
      await expect(overlay).toHaveCSS('opacity', '1')
      await expect(overlay).toHaveAttribute('src', /\/api\/gallery\/.*\/files\/annotated-preview\?v=/)
      await expect.poll(() => overlay.evaluate((e: HTMLImageElement) => e.naturalWidth)).toBeGreaterThan(0)

      // On a phone there is no hover, and one tap opens the viewer (#386): the list never makes
      // a visitor tap twice to get to the picture.
      const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
      try {
        const touch = await phone.newPage()
        await touch.goto('/')
        await touch.locator('.gallery-card', { hasText: 'Orion' }).tap()
        await expect(touch).toHaveURL(photoPage(image!.id))
      } finally {
        await phone.close()
      }

      // Search (SPEC § 5.5): an object name finds the card space-insensitively, the query lands
      // in the URL, nonsense says so, and the URL alone reproduces the result.
      const search = pub.getByRole('searchbox', { name: 'Search the gallery' })
      await search.fill('ngc1976')
      await expect(pub).toHaveURL(/\?q=ngc1976$/)
      await expect(galleryCard).toBeVisible()
      // The column must not move when the result set stops overflowing and the vertical
      // scrollbar goes away. Headless Chromium hides scrollbars, so pin the mechanism: the root
      // reserves the gutter whether or not the page scrolls.
      await search.fill('zzqq')
      await expect(pub.getByText('Nothing matches.')).toBeVisible()
      expect(await pub.evaluate(() => getComputedStyle(document.documentElement).scrollbarGutter)).toBe('stable')
      await search.fill('')
      await expect(galleryCard).toBeVisible()
      // Kind chips and the upload-day range (SPEC § 5.5): M 42 is a nebula, nothing in the
      // field is a cluster; the fixture was uploaded moments ago, so yesterday..tomorrow holds
      // it and a range that ended two days ago does not.
      await pub.getByRole('button', { name: 'Nebulae' }).click()
      await expect(pub).toHaveURL(/\?kind=nebula$/)
      await expect(galleryCard).toBeVisible()
      await pub.getByRole('button', { name: 'Clusters' }).click()
      await expect(pub.getByText('Nothing matches.')).toBeVisible()
      await pub.getByRole('button', { name: 'Clusters' }).click()
      const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
      await pub.getByLabel('From').fill(day(-1))
      await pub.getByLabel('To', { exact: true }).fill(day(1))
      await expect(pub).toHaveURL(new RegExp(`\\?since=${day(-1)}&until=${day(1)}$`))
      await expect(galleryCard).toBeVisible()
      await pub.getByLabel('To', { exact: true }).fill(day(-2))
      await expect(pub.getByText('Nothing matches.')).toBeVisible()
      await pub.getByRole('button', { name: 'Clear' }).click()
      await expect(pub).toHaveURL(/\/$/)
      await expect(galleryCard).toBeVisible()
      await pub.goto('/gallery?q=orion%20nebula')
      await expect(pub.locator('.gallery-card', { hasText: 'Orion' })).toBeVisible()
      await expect(pub.getByRole('searchbox', { name: 'Search the gallery' })).toHaveValue('orion nebula')
      await pub.goto('/')
      await expect(galleryCard).toBeVisible()

      await galleryCard.click()
      await expect(pub).toHaveURL(photoPage(image!.id))
      const download = pub.getByRole('link', { name: /^Download annotated image/ })
      const href = await download.getAttribute('href')
      expect(href).toBeTruthy()
      const res = await pub.request.get(href!)
      expect(res.status()).toBe(200)
      expect(res.headers()['content-type']).toContain('image/jpeg')
      expect(res.headers()['content-disposition']).toContain('Orion-annotated.jpg')

      // The owner-only files stay closed to the visitor.
      expect((await pub.request.get(`/api/images/${image!.id}/files/original`)).status()).toBe(401)
      expect((await pub.request.get('/api/images')).status()).toBe(401)

      // Unpublish from the owner's tab; the visitor's next load says so.
      await card.getByRole('button', { name: 'Unpublish' }).click()
      await expect(card.getByRole('button', { name: 'Publish' })).toBeVisible()
      await pub.reload()
      await expect(pub.getByText('This image is not published.')).toBeVisible()
      await pub.getByRole('link', { name: 'Back to the gallery' }).click()
      await expect(pub.getByText('Nothing published yet.')).toBeVisible()
    } finally {
      await visitor.close()
    }
  } finally {
    // Leave the shared data dir as it was found, whatever failed above (#116).
    await page.request.put(`/api/images/${image!.id}/published`, { data: { published: false } })
  }
})

// #384: the header's version is a link to the project, and the owner can keep it from visitors,
// on the page and in the health answer it is read from.
test('the header version links to the project, and can be hidden from visitors', async ({ page, browser }) => {
  await ensureSetUpAndSignedIn(page)
  await page.goto('/')
  const version = page.locator('header a.version')
  await expect(version).toHaveText(/^v\d+\.\d+\.\d+/)
  await expect(version).toHaveAttribute('href', 'https://github.com/ddovidenko/astrocaption')
  await expect(version).toHaveAttribute('target', '_blank')

  const visitor = await browser.newContext()
  try {
    const pub = await visitor.newPage()
    await pub.goto('/')
    await expect(pub.locator('header a.version')).toBeVisible()

    expect((await page.request.put('/api/config', { data: { show_version: false } })).status()).toBe(200)
    await pub.reload()
    await expect(pub.getByRole('link', { name: 'Log in' })).toBeVisible()
    await expect(pub.locator('header .version')).toHaveCount(0)
    expect((await (await pub.request.get('/api/health')).json()).version).toBeNull()
    // The owner still sees which version runs.
    await page.reload()
    await expect(version).toBeVisible()
  } finally {
    await visitor.close()
    await page.request.put('/api/config', { data: { show_version: true } })
  }
})
