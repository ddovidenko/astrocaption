import { expect, test } from './fixtures'
import { ensureExported, ensureSetUpAndSignedIn, ensureSolvedImage, imagesTitled } from './helpers'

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
      // The window is the page: nothing to scroll, and the stage reaches every edge.
      expect(await pub.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBe(0)
      expect(await pub.getByTestId('zoom-stage').boundingBox()).toEqual({ x: 0, y: 0, width: 1280, height: 800 })

      // Fitted to the window: some coarse level, never the full-size one, and no way further out.
      const readout = pub.getByTestId('zoom-readout')
      await expect(readout).toHaveText(/^\d+(\.\d)?%$/)
      await expect(pub.getByRole('button', { name: 'Zoom out' })).toBeDisabled()
      await expect.poll(() => tiles.length).toBeGreaterThan(0)
      expect(tiles).not.toContain('0')

      // 1: the picture's own pixels, which are level 0, and no further in.
      await pub.keyboard.press('1')
      await expect(readout).toHaveText('100%')
      await expect(pub.getByRole('button', { name: 'Zoom in' })).toBeDisabled()
      await expect.poll(() => tiles.includes('0')).toBe(true)

      // The buttons and 0 lead back out.
      await pub.mouse.move(640, 400)
      await pub.getByRole('button', { name: 'Zoom out' }).click()
      await expect(readout).not.toHaveText('100%')
      await pub.keyboard.press('0')
      await expect(pub.getByRole('button', { name: 'Zoom out' })).toBeDisabled()

      // Labels: the switch and its key, with the zoom left where it was.
      const labels = pub.getByRole('button', { name: 'Labels' })
      await expect(labels).toHaveAttribute('aria-pressed', 'true')
      await pub.keyboard.press('l')
      await expect(labels).toHaveAttribute('aria-pressed', 'false')
      await expect(pub.getByRole('status')).toHaveText('Labels off')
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
    } finally {
      await visitor.close()
    }
  } finally {
    // Leave the shared data dir as it was found, whatever failed above (#116).
    await page.request.put(`/api/images/${image!.id}/published`, { data: { published: false } })
  }
})
