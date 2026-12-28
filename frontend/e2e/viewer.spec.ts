import { expect, test } from './fixtures'
import { deleteImageIfPresent, ensureExported, ensureSetUpAndSignedIn, ensureSolvedImage, imagesTitled, photoPage } from './helpers'

// The gallery viewer (SPEC § 5.5, #303) with the real OpenSeadragon on the real tiles: the
// picture fills the window with the site header put away, zooming in fetches the full-size
// level and stops at the picture's own pixels, the Labels switch and the keys work, and Escape
// leads back to the list. Runs against the built bundle (`make e2e`).
test('the gallery viewer zooms a published image down to its own pixels', async ({ page, browser }) => {
  await ensureSetUpAndSignedIn(page)
  const card = await ensureSolvedImage(page, 'Orion')
  await ensureExported(card, 'Orion')
  const [image] = await imagesTitled(page.request, 'Orion')
  expect(image).toBeTruthy()

  try {
    await card.getByRole('button', { name: 'Publish' }).click()
    await expect(card.getByRole('button', { name: 'Unpublish' })).toBeVisible()
    // Tiles are cut in the background after the publish; the item names them once they are whole.
    await expect
      .poll(async () => (await (await page.request.get(`/api/gallery/${image!.id}`)).json()).zoom?.annotated?.levels, {
        timeout: 30_000,
      })
      .toBeGreaterThan(1)

    const visitor = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const pub = await visitor.newPage()
    const tiles: string[] = []
    pub.on('response', (res) => {
      const at = res.url().match(/\/tiles\/annotated\/(\d+)\//)
      if (at && res.status() === 200) tiles.push(at[1]!)
    })
    try {
      await pub.goto(`/gallery/${image!.id}`)
      await expect(pub.getByTestId('zoom-stage').locator('canvas').first()).toBeVisible()
      await expect(pub.locator('#root > header')).toBeHidden()
      await expect(pub.getByRole('heading', { name: 'Orion' })).toBeVisible()
      // No AI overview of it (#385): the bar is as it was.
      await expect(pub.getByRole('button', { name: 'AI overview' })).toHaveCount(0)
      // The window is the page: nothing to scroll, and the stage reaches every edge.
      expect(await pub.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBe(0)
      expect(await pub.getByTestId('zoom-stage').boundingBox()).toEqual({ x: 0, y: 0, width: 1280, height: 800 })
      // No gesture anywhere on the viewer, bar and pill included, may zoom the browser's page.
      expect(await pub.locator('.viewer').evaluate((e) => getComputedStyle(e).touchAction)).toBe('none')

      // Fitted to the window: some coarse level, never the full-size one, and no way further out.
      const readout = pub.getByTestId('zoom-readout')
      await expect(readout).toHaveText(/^\d+(\.\d)?%$/)
      await expect(pub.getByRole('button', { name: 'Zoom out' })).toBeDisabled()
      await expect.poll(() => tiles.length).toBeGreaterThan(0)
      expect(tiles).not.toContain('0')
      const fitted = (await readout.textContent())!

      // 1: the picture's own pixels, which are level 0, and no further in.
      await pub.keyboard.press('1')
      await expect(readout).toHaveText('100%')
      await expect(pub.getByRole('button', { name: 'Zoom in' })).toBeDisabled()
      await expect.poll(() => tiles.includes('0')).toBe(true)

      // The buttons and 0 lead back out.
      await pub.mouse.move(640, 400)
      await pub.getByRole('button', { name: 'Zoom out' }).click()
      await expect(readout).not.toHaveText('100%')
      // The arrow keys move a zoomed picture, so a keyboard can reach all of it.
      const stage = pub.getByTestId('zoom-stage')
      const before = await stage.screenshot()
      await pub.keyboard.press('ArrowRight')
      await expect.poll(async () => (await stage.screenshot()).equals(before)).toBe(false)
      await pub.keyboard.press('0')
      await expect(pub.getByRole('button', { name: 'Zoom out' })).toBeDisabled()
      await expect(readout).toHaveText(fitted) // the zoom is animated: wait for it to arrive

      // A double-click goes round three stops: halfway in, the picture's own pixels, back out.
      await stage.dblclick({ position: { x: 500, y: 300 } })
      await expect(pub.getByRole('button', { name: 'Zoom out' })).toBeEnabled()
      await expect(pub.getByRole('button', { name: 'Zoom in' })).toBeEnabled()
      await stage.dblclick({ position: { x: 500, y: 300 } })
      await expect(readout).toHaveText('100%')
      await stage.dblclick({ position: { x: 500, y: 300 } })
      await expect(readout).toHaveText(fitted)
      await expect(pub.getByRole('button', { name: 'Zoom out' })).toBeDisabled()

      // Labels: the switch and its key, with the zoom left where it was.
      const labels = pub.getByRole('button', { name: 'Labels' })
      await expect(labels).toHaveAttribute('aria-pressed', 'true')
      const labelled = await pub.screenshot({ clip: { x: 340, y: 150, width: 600, height: 500 } })
      await pub.keyboard.press('l')
      await expect(labels).toHaveAttribute('aria-pressed', 'false')
      await expect(pub.getByRole('status')).toHaveText('Labels off')
      // Not only the switch: the labels really leave the picture.
      await expect
        .poll(async () => (await pub.screenshot({ clip: { x: 340, y: 150, width: 600, height: 500 } })).equals(labelled))
        .toBe(false)
      await pub.mouse.move(600, 380)
      await labels.click()
      await expect(labels).toHaveAttribute('aria-pressed', 'true')

      // Left alone, the controls fade (a pointer resting on one keeps them, so it moves off
      // first); the pointer brings them back.
      await expect(pub.locator('.viewer')).not.toHaveClass(/idle/)
      await pub.mouse.move(640, 400)
      await expect(pub.locator('.viewer-bar')).toHaveCSS('opacity', '0', { timeout: 6000 })
      await pub.mouse.move(500, 300)
      await expect(pub.locator('.viewer-bar')).toHaveCSS('opacity', '1')

      const download = pub.getByRole('link', { name: /^Download annotated image \(\d+ × \d+\)$/ })
      expect((await pub.request.get((await download.getAttribute('href'))!)).status()).toBe(200)

      await pub.keyboard.press('Escape')
      await expect(pub).toHaveURL(/\/gallery$/)
      await expect(pub.locator('#root > header')).toBeVisible()
      await expect(pub.locator('.gallery-card', { hasText: 'Orion' })).toBeVisible()

      // A preview that will not load: plain words, not OpenSeadragon's own message and address.
      const broken = await visitor.newPage()
      await broken.route('**/files/annotated-preview*', (route) => route.abort())
      await broken.goto(`/gallery/${image!.id}`)
      await expect(
        broken.getByText('The picture could not be loaded. Check your connection and reload the page.'),
      ).toBeVisible()
      await expect(broken.getByRole('link', { name: 'Back to the gallery' })).toBeVisible()
      await broken.close()

      // #342: a tile that will not load is asked for again, twice; given up on, it leaves the
      // preview showing through, and the visitor is told so. The picture and the zoom stay.
      const patchy = await visitor.newPage()
      const asked = new Map<string, number>()
      await patchy.route(/\/tiles\/annotated\/0\//, (route) => {
        const url = route.request().url()
        asked.set(url, (asked.get(url) ?? 0) + 1)
        return route.abort()
      })
      await patchy.goto(`/gallery/${image!.id}`)
      await expect(patchy.getByTestId('zoom-readout')).toHaveText(/^\d+(\.\d)?%$/)
      await patchy.keyboard.press('1')
      await expect(patchy.getByRole('status')).toHaveText(
        'Part of the picture could not be loaded. Reload the page to try again.',
        { timeout: 30_000 },
      )
      expect(Math.max(...asked.values())).toBe(3)
      await expect(patchy.getByTestId('zoom-readout')).toHaveText('100%')
      await expect(patchy.getByText(/The picture could not be loaded/)).toHaveCount(0)
      await patchy.close()
    } finally {
      await visitor.close()
    }
  } finally {
    // Leave the shared data dir as it was found, whatever failed above (#116).
    await page.request.put(`/api/images/${image!.id}/published`, { data: { published: false } })
  }
})

// #342: tiles that arrive under an open picture (just published, or exported again) used to
// open it again, fitted to the window. The visitor keeps the zoom and the place, the picture
// never gives way to the still fallback, and the new tiles let the zoom go further in. The
// item is answered without its tiles at first, as the server does while they are being cut.
test('tiles arriving under an open picture leave the visitor where they were', async ({ page, browser }) => {
  await ensureSetUpAndSignedIn(page)
  const card = await ensureSolvedImage(page, 'Orion')
  await ensureExported(card, 'Orion')
  const [image] = await imagesTitled(page.request, 'Orion')
  expect(image).toBeTruthy()

  try {
    await card.getByRole('button', { name: 'Publish' }).click()
    await expect(card.getByRole('button', { name: 'Unpublish' })).toBeVisible()
    await expect
      .poll(async () => (await (await page.request.get(`/api/gallery/${image!.id}`)).json()).zoom?.annotated?.levels, {
        timeout: 30_000,
      })
      .toBeGreaterThan(1)

    const visitor = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const pub = await visitor.newPage()
    let cut = false
    let tiles = 0
    pub.on('response', (res) => {
      if (/\/tiles\/annotated\//.test(res.url()) && res.status() === 200) tiles++
    })
    // The item, asked for by the image's id or, on arriving, by the page's address (#449).
    await pub.route(new RegExp(`/api/gallery/(?:[a-z0-9-]+-)?(?:${image!.id}|${image!.id.slice(0, 8)})$`), async (route) => {
      const response = await route.fetch()
      const item = await response.json()
      await route.fulfill({ response, json: cut ? item : { ...item, zoom: { ...item.zoom, plain: null, annotated: null } } })
    })
    try {
      await pub.goto(`/gallery/${image!.id}`)
      const readout = pub.getByTestId('zoom-readout')
      await expect(readout).toHaveText(/^\d+(\.\d)?%$/)
      const fitted = (await readout.textContent())!
      // On the previews alone: as far in as they go, which is short of the picture's own pixels.
      await pub.keyboard.press('1')
      await expect(pub.getByRole('button', { name: 'Zoom in' })).toBeDisabled()
      // The fixture is 3000 px wide and its preview 2048 (the zoom is animated: wait for it).
      const zoomed = '68%'
      expect(fitted).not.toBe(zoomed)
      await expect(readout).toHaveText(zoomed)
      await pub.keyboard.press('ArrowRight')
      expect(tiles).toBe(0)
      // The still picture under the viewer is for a stage with nothing on it. It must not come
      // back while the tiles are brought in: it shows the whole picture, fitted.
      await pub.evaluate(() => {
        const seen = { fallback: false }
        new MutationObserver(() => {
          if (document.querySelector('.viewer-fallback')) seen.fallback = true
        }).observe(document.body, { childList: true, subtree: true })
        Object.assign(window, { __seen: seen })
      })

      cut = true // the page looks again within 5 s
      await expect.poll(() => tiles, { timeout: 20_000 }).toBeGreaterThan(0)
      // The new tiles go further in, and the visitor has not been moved.
      await expect(pub.getByRole('button', { name: 'Zoom in' })).toBeEnabled()
      await expect(readout).toHaveText(zoomed)
      expect(await pub.evaluate(() => (window as unknown as { __seen: { fallback: boolean } }).__seen.fallback)).toBe(false)
      await pub.keyboard.press('1')
      await expect(readout).toHaveText('100%')
    } finally {
      await visitor.close()
    }
  } finally {
    await page.request.put(`/api/images/${image!.id}/published`, { data: { published: false } })
  }
})

// Previous and Next (#303): they walk the list the visitor came from, here a search both
// pictures answer to, and the way back is to that list.
test('Previous and Next walk the list the visitor came from', async ({ page, browser }) => {
  const SECOND = 'Second light'
  await ensureSetUpAndSignedIn(page)
  await deleteImageIfPresent(page.request, SECOND, page)
  await ensureExported(await ensureSolvedImage(page, 'Orion'), 'Orion')
  await ensureExported(await ensureSolvedImage(page, SECOND), SECOND)
  const [older] = await imagesTitled(page.request, 'Orion')
  const [newer] = await imagesTitled(page.request, SECOND)
  const publish = async (id: string, published: boolean) =>
    expect((await page.request.put(`/api/images/${id}/published`, { data: { published } })).status()).toBe(200)

  try {
    await publish(older!.id, true)
    await publish(newer!.id, true)
    // Both with their tiles, so that 100% is further in than fitted on either picture.
    for (const id of [older!.id, newer!.id]) {
      await expect
        .poll(async () => (await (await page.request.get(`/api/gallery/${id}`)).json()).zoom?.annotated?.levels, {
          timeout: 30_000,
        })
        .toBeGreaterThan(1)
    }
    const visitor = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const pub = await visitor.newPage()
    const count = pub.getByTestId('viewer-count')
    const readout = pub.getByTestId('zoom-readout')
    const at = (id: string) => photoPage(id, '\\?q=M\\+42')
    try {
      // Both pictures hold M 42, so the search lists both, the newer one first.
      await pub.goto('/gallery?q=M+42')
      await expect(pub.locator('.gallery-card')).toHaveCount(2)
      await pub.locator('.gallery-card', { hasText: SECOND }).click()
      await expect(pub).toHaveURL(at(newer!.id))
      await expect(count).toHaveText('1 of 2')
      await expect(pub.getByRole('link', { name: 'Previous image' })).toHaveCount(0)

      await pub.mouse.move(640, 400)
      await pub.getByRole('link', { name: 'Next image' }).click()
      await expect(pub).toHaveURL(at(older!.id))
      await expect(pub.getByRole('heading', { name: 'Orion' })).toBeVisible()
      await expect(count).toHaveText('2 of 2')
      await expect(pub.getByRole('link', { name: 'Next image' })).toHaveCount(0)

      // Fitted, the left key steps; zoomed in, the right key pans and the picture stays.
      await expect(readout).toHaveText(/^\d+(\.\d)?%$/)
      await pub.keyboard.press('ArrowLeft')
      await expect(pub).toHaveURL(at(newer!.id))
      await expect(pub.getByRole('heading', { name: SECOND })).toBeVisible()
      // The step opens a new picture: its zoom is unknown, and `1` does nothing, until it is in.
      await expect(readout).toHaveText(/^\d+(\.\d)?%$/)
      await expect(pub.getByRole('button', { name: 'Zoom out' })).toBeDisabled()
      await pub.keyboard.press('1')
      await expect(pub.getByRole('button', { name: 'Zoom out' })).toBeEnabled()
      await pub.keyboard.press('ArrowRight')
      await expect(count).toHaveText('1 of 2')
      await expect(pub).toHaveURL(at(newer!.id))

      // A step replaced the picture in the history: Back leaves the viewer for the list.
      await pub.goBack()
      await expect(pub).toHaveURL(/\/gallery\?q=M\+42$/)
      await expect(pub.locator('.gallery-card')).toHaveCount(2)

      // Escape returns to the same filtered list.
      await pub.locator('.gallery-card', { hasText: 'Orion' }).click()
      await expect(count).toHaveText('2 of 2')
      await pub.keyboard.press('Escape')
      await expect(pub).toHaveURL(/\/gallery\?q=M\+42$/)

      // #342: a neighbour unpublished after the arrows were drawn is passed over. Here the list
      // ends with it, so Next leaves the visitor on the picture, which then has no Next.
      await pub.locator('.gallery-card', { hasText: SECOND }).click()
      await expect(count).toHaveText('1 of 2')
      await expect(readout).toHaveText(/^\d+(\.\d)?%$/)
      await expect(pub.getByRole('link', { name: 'Next image' })).toHaveCount(1)
      await publish(older!.id, false)
      await pub.keyboard.press('ArrowRight')
      await expect(pub.getByRole('link', { name: 'Next image' })).toHaveCount(0)
      await expect(pub).toHaveURL(at(newer!.id))
      await expect(pub.getByRole('heading', { name: SECOND })).toBeVisible()
      await expect(pub.getByText('This image is not published.')).toHaveCount(0)
    } finally {
      await visitor.close()
    }
  } finally {
    await page.request.put(`/api/images/${older!.id}/published`, { data: { published: false } })
    await deleteImageIfPresent(page.request, SECOND)
  }
})

// Unlabelled zoom (#303): off, the photo without labels exists only at preview size; switched
// on, it has tiles of its own, and switched off again they are gone for a visitor at once.
test('the unlabelled photo zooms sharp only while the owner allows it', async ({ page, browser }) => {
  await ensureSetUpAndSignedIn(page)
  const card = await ensureSolvedImage(page, 'Orion')
  await ensureExported(card, 'Orion')
  const [image] = await imagesTitled(page.request, 'Orion')
  const setting = async (on: boolean) =>
    expect((await page.request.put('/api/config', { data: { public_plain_zoom: on } })).status()).toBe(200)
  const zoomOf = async () => (await (await page.request.get(`/api/gallery/${image!.id}`)).json()).zoom
  const plainTile = `/api/gallery/${image!.id}/tiles/plain/0/0_0`

  try {
    expect((await page.request.put(`/api/images/${image!.id}/published`, { data: { published: true } })).status()).toBe(200)
    await expect.poll(async () => (await zoomOf()).annotated?.levels, { timeout: 30_000 }).toBeGreaterThan(1)
    expect((await zoomOf()).plain).toBeNull()
    expect((await page.request.get(plainTile)).status()).toBe(404)

    await setting(true)
    await expect.poll(async () => (await zoomOf()).plain?.levels, { timeout: 30_000 }).toBeGreaterThan(1)

    const visitor = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const pub = await visitor.newPage()
    const plain: string[] = []
    let plainPreviews = 0
    pub.on('response', (res) => {
      const at = res.url().match(/\/tiles\/plain\/(\d+)\//)
      if (at && res.status() === 200) plain.push(at[1]!)
      if (/\/files\/preview(\?|$)/.test(res.url())) plainPreviews++
    })
    try {
      await pub.goto(`/gallery/${image!.id}`)
      await expect(pub.getByTestId('zoom-readout')).toHaveText(/^\d+(\.\d)?%$/)
      // #342: with the labels on, the unlabelled picture lies wholly under the annotated one, and
      // nothing of it is fetched, however far in the visitor goes.
      const annotatedTiles = pub.waitForResponse((res) => /\/tiles\/annotated\/0\//.test(res.url()))
      await pub.keyboard.press('1')
      await expect(pub.getByTestId('zoom-readout')).toHaveText('100%')
      await annotatedTiles
      expect(plainPreviews).toBe(0)
      expect(plain).toEqual([])
      // An unlabelled preview that will not load costs the visitor nothing they had (#342): the
      // labelled picture stays where it is, a failed head start is not mentioned, and Labels
      // turned off goes back on with a line that says why.
      const labelsSwitch = pub.getByRole('button', { name: 'Labels' })
      await pub.route(/\/files\/preview(\?|$)/, (route) => route.abort())
      await pub.mouse.move(640, 400)
      await labelsSwitch.hover()
      await pub.keyboard.press('l')
      await expect(pub.getByRole('status')).toHaveText('The picture without labels could not be loaded.')
      await expect(labelsSwitch).toHaveAttribute('aria-pressed', 'true')
      await expect(pub.getByTestId('zoom-readout')).toHaveText('100%')
      await expect(pub.getByText(/The picture could not be loaded/)).toHaveCount(0)
      expect(plainPreviews).toBe(0)
      await pub.unroute(/\/files\/preview(\?|$)/)
      // The pointer reaching the switch is the head start: fetched now, the labels still on.
      // A move first: the controls of a viewer left alone fade and take no pointer, and a hover
      // on a faded switch waits for ever (a slow runner gets there; see the red main after #364).
      await pub.mouse.move(640, 400)
      await pub.getByRole('button', { name: 'Labels' }).hover()
      await expect.poll(() => plainPreviews).toBe(1)
      await expect(pub.getByRole('button', { name: 'Labels' })).toHaveAttribute('aria-pressed', 'true')
      await expect(pub.getByTestId('zoom-readout')).toHaveText('100%') // and the visitor not moved
      // The download is the annotated image while the labels are on.
      await expect(pub.getByRole('link', { name: /^Download annotated image/ })).toBeVisible()
      await pub.keyboard.press('l')
      // Its own pixels, from its own tiles: level 0 of the unlabelled set.
      await expect.poll(() => plain.includes('0')).toBe(true)
      // #437: with the labels off the download is the photo without them, a JPEG of its own.
      const unlabelled = pub.getByRole('link', { name: /^Download image without labels/ })
      const href = await unlabelled.getAttribute('href')
      expect(href).toContain(`/api/gallery/${image!.id}/files/plain-export`)
      const file = await pub.request.get(href!)
      expect(file.status()).toBe(200)
      expect(file.headers()['content-type']).toBe('image/jpeg')
      expect(file.headers()['content-disposition']).toContain('attachment')
    } finally {
      await visitor.close()
    }

    await setting(false)
    expect((await zoomOf()).plain).toBeNull()
    expect((await page.request.get(plainTile)).status()).toBe(404)
    expect((await page.request.get(`/api/gallery/${image!.id}/files/plain-export`)).status()).toBe(404)
    expect((await page.request.get(`/api/gallery/${image!.id}/tiles/annotated/0/0_0`)).status()).toBe(200)
  } finally {
    await page.request.put('/api/config', { data: { public_plain_zoom: false } })
    await page.request.put(`/api/images/${image!.id}/published`, { data: { published: false } })
  }
})

// The watermark (#303): switched on, what a visitor is shown and what they download carry the
// owner's mark in the chosen corner, and the owner's own files do not; switched off, the
// visitor gets the owner's files again.
test('visitor copies carry the watermark while it is on, and the owner\'s files never do', async ({ page, browser }) => {
  await ensureSetUpAndSignedIn(page)
  const card = await ensureSolvedImage(page, 'Orion')
  await ensureExported(card, 'Orion')
  const [image] = await imagesTitled(page.request, 'Orion')
  const config = async (data: object) => expect((await page.request.put('/api/config', { data })).status()).toBe(200)
  const item = async () => (await (await page.request.get(`/api/gallery/${image!.id}`)).json()) as {
    annotated_preview_url: string
    export_url: string | null
    zoom?: { annotated: { levels: number } | null }
  }
  const owners = `/api/images/${image!.id}/files/annotated-preview`

  /** The largest difference between two same-sized pictures, in the bottom-right corner and
   *  in the top-left one, decoded by the browser. */
  const corners = (a: string, b: string) =>
    page.evaluate(
      async ([first, second]) => {
        const load = async (url: string) => {
          const picture = await createImageBitmap(await (await fetch(url!)).blob())
          const canvas = new OffscreenCanvas(picture.width, picture.height)
          const ctx = canvas.getContext('2d')!
          ctx.drawImage(picture, 0, 0)
          return { ctx, width: picture.width, height: picture.height }
        }
        const [x, y] = [await load(first!), await load(second!)]
        if (x.width !== y.width || x.height !== y.height) throw new Error('the pictures differ in size')
        const [w, h] = [Math.round(x.width / 3), Math.round(x.height / 6)]
        const peak = (left: number, top: number) => {
          const p = x.ctx.getImageData(left, top, w, h).data
          const q = y.ctx.getImageData(left, top, w, h).data
          let most = 0
          for (let i = 0; i < p.length; i += 4) most = Math.max(most, Math.abs(p[i]! - q[i]!))
          return most
        }
        return { bottomRight: peak(x.width - w, x.height - h), topLeft: peak(0, 0) }
      },
      [a, b],
    )

  try {
    await config({ watermark_text: 'e2e.example.test', watermark_corner: 'bottom-right', watermark_enabled: true })
    expect((await page.request.put(`/api/images/${image!.id}/published`, { data: { published: true } })).status()).toBe(200)
    // In the gallery once its stamped previews exist; download and zoom follow.
    await expect.poll(async () => (await page.request.get(`/api/gallery/${image!.id}`)).status(), { timeout: 30_000 }).toBe(200)
    await expect.poll(async () => (await item()).export_url, { timeout: 30_000 }).not.toBeNull()
    await expect.poll(async () => (await item()).zoom?.annotated?.levels, { timeout: 30_000 }).toBeGreaterThan(1)
    const stamped = await item()

    const shown = await corners(stamped.annotated_preview_url, owners)
    expect(shown.bottomRight).toBeGreaterThan(60)
    expect(shown.topLeft).toBeLessThan(40)
    const download = await corners(stamped.export_url!, `/api/images/${image!.id}/export`)
    expect(download.bottomRight).toBeGreaterThan(60)
    expect(download.topLeft).toBeLessThan(40)

    // A visitor's viewer opens on the stamped pictures and offers the stamped download.
    const visitor = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const pub = await visitor.newPage()
    try {
      await pub.goto(`/gallery/${image!.id}`)
      await expect(pub.getByTestId('zoom-readout')).toHaveText(/^\d+(\.\d)?%$/)
      const link = pub.getByRole('link', { name: /^Download annotated image/ })
      expect(await link.getAttribute('href')).toBe(stamped.export_url)
    } finally {
      await visitor.close()
    }

    await config({ watermark_enabled: false })
    const clean = await item()
    expect(clean.annotated_preview_url).not.toBe(stamped.annotated_preview_url)
    const back = await corners(clean.annotated_preview_url, owners)
    expect(back.bottomRight).toBe(0)
  } finally {
    await page.request.put('/api/config', { data: { watermark_enabled: false, watermark_text: '' } })
    await page.request.put(`/api/images/${image!.id}/published`, { data: { published: false } })
  }
})
