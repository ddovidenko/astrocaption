import { expect, test } from './fixtures'
import { deleteImageIfPresent, ensureExported, ensureSetUpAndSignedIn, ensureSolvedImage, imagesTitled, touchDriver } from './helpers'

// Finger swipes in the gallery viewer (#405, SPEC § 5.5) with the real OpenSeadragon under the
// finger: a swipe on a photo that is whole in its stage steps through the list, the photo
// following; a short one springs back; a zoomed-in photo pans and a pinch still zooms. Raw
// touches go through the DevTools protocol (helpers.ts), so Chromium only. Built bundle
// (`make e2e`). The overview's sheet is swiped in ai-overview.spec.ts, where there is one.
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }

test('a finger swipes through the list on a phone, and still pans and pinches a zoomed photo', async ({ page, browser }) => {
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
    for (const id of [older!.id, newer!.id]) {
      await expect
        .poll(async () => (await (await page.request.get(`/api/gallery/${id}`)).json()).zoom?.annotated?.levels, { timeout: 30_000 })
        .toBeGreaterThan(1)
    }
    const visitor = await browser.newContext(PHONE)
    const pub = await visitor.newPage()
    try {
      const touch = await touchDriver(pub)
      const readout = pub.getByTestId('zoom-readout')
      const stage = pub.locator('.viewer-stage')
      const shift = () => stage.evaluate((e) => new DOMMatrixReadOnly(getComputedStyle(e).transform).m41)
      const heading = (name: string) => pub.getByRole('heading', { name })
      const middle = { x: 60, y: 372, width: 270, height: 100 } // clear of the bar, the arrows and the zoom pill
      const settled = async () => {
        await expect(readout).toHaveText(/^\d+(\.\d)?%$/)
        await expect.poll(shift).toBe(0)
      }

      await pub.goto(`/gallery/${newer!.id}`)
      await expect(pub.getByTestId('zoom-stage').locator('canvas').first()).toBeVisible()
      await settled()
      await expect(pub.getByTestId('viewer-count')).toHaveText('1 of 2')
      const fitted = (await readout.textContent())!
      await pub.waitForTimeout(600) // the tiles of the fitted view have painted
      const before = await pub.screenshot({ clip: middle })

      await test.step('the photo follows the finger, and a short swipe springs back', async () => {
        await touch.start([{ x: 300, y: 420 }])
        await touch.move([{ x: 280, y: 421 }])
        await touch.move([{ x: 240, y: 422 }])
        expect(await shift()).toBe(-60)
        await pub.waitForTimeout(250) // rested: no flick
        await touch.end()
        await settled()
        await expect(pub).toHaveURL(new RegExp(`/gallery/${newer!.id}$`))
        // OpenSeadragon had the same finger and a photo with nowhere to go: nothing has moved.
        await expect(readout).toHaveText(fitted)
        await expect.poll(async () => (await pub.screenshot({ clip: middle })).equals(before)).toBe(true)
      })

      await test.step('towards the newer end of the list there is nothing: the photo resists', async () => {
        await touch.start([{ x: 100, y: 420 }])
        await touch.move([{ x: 120, y: 420 }])
        await touch.move([{ x: 300, y: 420 }])
        expect(await shift()).toBe(60) // 200 px of finger, three tenths of it
        await touch.end()
        await settled()
        await expect(heading(SECOND)).toBeVisible()
      })

      await test.step('a swipe to the left steps to the older photo, to the right back again', async () => {
        await touch.path([{ x: 320, y: 420 }, { x: 300, y: 420 }, { x: 200, y: 420 }, { x: 80, y: 420 }])
        await expect(pub).toHaveURL(new RegExp(`/gallery/${older!.id}$`))
        await expect(heading('Orion')).toBeVisible()
        await expect(pub.getByTestId('viewer-count')).toHaveText('2 of 2')
        await settled()
        await touch.path([{ x: 80, y: 420 }, { x: 100, y: 420 }, { x: 200, y: 420 }, { x: 320, y: 420 }])
        await expect(pub).toHaveURL(new RegExp(`/gallery/${newer!.id}$`))
        await expect(heading(SECOND)).toBeVisible()
        await settled()
      })

      await test.step('a pinch zooms as before, and a zoomed-in photo pans under the finger', async () => {
        await expect(pub.getByRole('link', { name: 'Next image' })).not.toHaveAttribute('aria-disabled', 'true')
        await touch.pinch({ x: 195, y: 420 }, 80, 260)
        await expect(readout).not.toHaveText(fitted)
        const zoomed = (await readout.textContent())!
        await touch.path([{ x: 320, y: 420 }, { x: 300, y: 420 }, { x: 200, y: 420 }, { x: 80, y: 420 }])
        expect(await shift()).toBe(0)
        await pub.waitForTimeout(400)
        await expect(pub).toHaveURL(new RegExp(`/gallery/${newer!.id}$`))
        await expect(readout).toHaveText(zoomed)
      })

      await test.step('pinched all the way out again, off to one side, the photo is back where it was', async () => {
        await touch.pinch({ x: 170, y: 380 }, 300, 30)
        await expect(readout).toHaveText(fitted)
        await expect.poll(async () => (await pub.screenshot({ clip: middle })).equals(before)).toBe(true)
      })

      await test.step('no overview on these photos: a swipe up opens nothing, and moves nothing', async () => {
        await touch.path([{ x: 195, y: 600 }, { x: 195, y: 580 }, { x: 195, y: 400 }])
        await expect(pub.getByRole('complementary', { name: 'AI overview' })).toHaveCount(0)
        await expect.poll(async () => (await pub.screenshot({ clip: middle })).equals(before)).toBe(true)
        await expect(pub).toHaveURL(new RegExp(`/gallery/${newer!.id}$`))
      })
    } finally {
      await visitor.close()
    }
  } finally {
    await page.request.put(`/api/images/${older!.id}/published`, { data: { published: false } })
    await deleteImageIfPresent(page.request, SECOND)
  }
})
