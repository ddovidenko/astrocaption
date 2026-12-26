import { expect, test } from './fixtures'
import { ensureExported, ensureSetUpAndSignedIn, ensureSolvedImage, imagesTitled } from './helpers'

// What a crawler or a link-preview bot gets without running the app (#187): the real built
// shell carries the title, description, canonical link and preview-card image of a published
// image and, in the body, the page's own text (#391); the app keeps that title once it runs
// and puts the viewer in the text's place. The sitemap, robots and the 404 shell are
// pinned in backend/tests/test_seo.py; they run no frontend code. Built bundle (`make e2e`).
test('the built shell carries head tags for a published image', async ({ page, browser }) => {
  await ensureSetUpAndSignedIn(page)
  const card = await ensureSolvedImage(page, 'Orion')
  await ensureExported(card, 'Orion')
  const [image] = await imagesTitled(page.request, 'Orion')
  expect(image).toBeTruthy()
  const id = image!.id

  try {
    await card.getByRole('button', { name: 'Publish' }).click()
    await expect(card.getByRole('button', { name: 'Unpublish' })).toBeVisible()

    // `page.request` carries the owner's cookie; the public routes do not care.
    const res = await page.request.get(`/gallery/${id}`)
    expect(res.status()).toBe(200)
    const origin = new URL(res.url()).origin
    const html = await res.text()
    expect(html).toContain('<title>Orion · ')
    expect(html).toMatch(/<meta name="description" content="[^"]*M 42[^"]*uploaded \d{1,2} \w{3} \d{4}\." \/>/)
    expect(html).toContain(`<meta property="og:image" content="${origin}/api/gallery/${id}/files/annotated-preview?v=`)
    expect(html).toContain(`<link rel="canonical" href="${origin}/gallery/${id}" />`)
    expect(html).not.toContain('<!--app-head-->')
    // Structured data (#391): one JSON-LD line that reads, naming the page and its picture.
    const ld = html.match(/<script type="application\/ld\+json">(.*)<\/script>/)
    expect(ld).not.toBeNull()
    const data = JSON.parse(ld![1]!) as { '@type': string; name: string; url: string; contentUrl: string; about?: { name: string }[] }
    expect([data['@type'], data.name, data.url]).toEqual(['ImageObject', 'Orion', `${origin}/gallery/${id}`])
    expect(data.contentUrl).toContain(`${origin}/api/gallery/${id}/files/annotated-preview?v=`)
    expect(data.about?.map((thing) => thing.name)).toContain('M 42')
    // The list pages link to it in their own text: the gallery by its title, the Messier
    // page by the entry it holds.
    const listing = await (await page.request.get('/gallery')).text()
    expect(listing).toContain(`<li><a href="/gallery/${id}">Orion</a>, uploaded `)
    const messier = await (await page.request.get('/catalogues/messier')).text()
    expect(messier).toContain(`<li><a href="/gallery/${id}">M 42</a> (Orion Nebula), in Orion</li>`)
    // And the sitemap names the picture beside the page.
    const sitemap = await (await page.request.get('/sitemap.xml')).text()
    expect(sitemap).toContain(`<loc>${origin}/gallery/${id}</loc>`)
    expect(sitemap).toContain(`<image:loc>${origin}/api/gallery/${id}/files/annotated-preview?v=`)
    // The page's own text, in the root the app takes over (#391): for a reader without the app.
    expect(html).toContain('<div id="root"><article class="page-text">')
    expect(html).toContain('<h1>Orion</h1>')
    expect(html).toContain('<li>M 42</li>')
    expect(html).not.toContain('<!--app-body-->')

    // The app still loads on a direct hit and keeps the same title once it runs.
    await page.goto(`/gallery/${id}`)
    await expect(page.getByRole('link', { name: /^Download annotated image/ })).toBeVisible()
    await expect(page).toHaveTitle(/^Orion · /)
    // The app has replaced the server's text with the viewer.
    await expect(page.locator('.page-text')).toHaveCount(0)
    for (const path of ['/gallery', '/catalogues/messier']) {
      await page.goto(path)
      await expect(page.getByRole('navigation').first()).toBeVisible()
      await expect(page.locator('.page-text')).toHaveCount(0)
    }

    // #424: while the app is still on its way the server's text is in the page but not drawn, so
    // a reload never flashes it. Held there by keeping the app's script from arriving.
    await page.route('**/assets/*.js', (route) => route.abort())
    for (const path of [`/gallery/${id}`, '/gallery', '/catalogues/messier']) {
      await page.goto(path)
      await expect(page.locator('#root > .page-text')).toHaveCount(1)
      await expect(page.locator('#root > .page-text')).toBeHidden()
    }
    await page.unroute('**/assets/*.js')

    // A reader with scripts off has no app coming: the text is what they read.
    const plain = await browser.newContext({ javaScriptEnabled: false })
    try {
      const reader = await plain.newPage()
      for (const path of [`/gallery/${id}`, '/gallery', '/catalogues/messier']) {
        await reader.goto(`${origin}${path}`)
        await expect(reader.locator('#root > .page-text')).toBeVisible()
        await expect(reader.getByRole('heading', { level: 1 })).toBeVisible()
      }
    } finally {
      await plain.close()
    }
  } finally {
    // Leave the shared data dir as it was found, whatever failed above (#116).
    await page.request.put(`/api/images/${id}/published`, { data: { published: false } })
  }
})
