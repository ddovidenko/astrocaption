import { expect, test } from './fixtures'
import { ensureExported, ensureSetUpAndSignedIn, ensureSolvedImage, imagesTitled } from './helpers'

// #510, part 3: a published photo's telescope and site as a visitor gets them once the owner
// switches them on: in the title, the address (the one from before moves to it), and on the
// line under the viewer's title with a popover behind each name. The telescope, the site and
// the switches are this spec's alone and are taken out of Config again afterwards.
const SCOPE = { id: 'e2e-details-scope', name: 'Seestar S30', description: 'ZWO, alt-az, with the mosaic mode' }
const SITE = { id: 'e2e-park', name: 'Cherry Springs Park, PA', latitude: 41.6628, longitude: -77.8236, time_zone: null, public_coordinates: true }
const ON = { public_show_equipment: true, public_show_sites: true, public_title_tags: true }
const OFF = { public_show_equipment: false, public_show_sites: false, public_title_tags: false }

test('a visitor reads a photo’s telescope and site where the owner allows it', async ({ page, browser }) => {
  await ensureSetUpAndSignedIn(page)
  const card = await ensureSolvedImage(page, 'Orion')
  await ensureExported(card, 'Orion')
  const [found] = await imagesTitled(page.request, 'Orion')
  expect(found).toBeTruthy()
  const image = found!
  const before = await (await page.request.get(`/api/gallery/${image.id}`)).json().catch(() => null)

  try {
    const saved = await page.request.put('/api/config', {
      data: { equipment: [SCOPE], equipment_default: SCOPE.id, observer_sites: [SITE], observer_default_site: SITE.id, ...ON },
    })
    expect(saved.status(), await saved.text()).toBe(200)
    const tagged = await page.request.put(`/api/images/${image.id}/tags`, { data: { equipment_id: SCOPE.id, site_id: SITE.id } })
    expect(tagged.status(), await tagged.text()).toBe(200)
    const published = await page.request.put(`/api/images/${image.id}/published`, { data: { published: true } })
    expect(published.status(), await published.text()).toBe(200)

    const visitor = await browser.newContext({ viewport: { width: 568, height: 320 } })
    const pub = await visitor.newPage()
    try {
      const item = await (await pub.request.get(`/api/gallery/${image.id}`)).json()
      const title = 'Orion (Seestar S30 @ Cherry Springs Park, PA)'
      expect(item.title).toBe(title)
      expect(item.path).toContain('seestar-s30-cherry-springs-park-pa')

      // The gallery card reads the public title.
      await pub.goto('/gallery')
      await expect(pub.locator('.gallery-card', { hasText: title }).first()).toBeVisible()

      // The address without the telescope and site (the one from before the switch) moves on.
      await pub.goto(`/gallery/orion-${image.id.slice(0, 8)}`)
      await expect(pub).toHaveURL(new RegExp(`${item.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`))
      await expect(pub.getByRole('heading', { level: 2, name: title })).toBeVisible()
      await expect(pub).toHaveTitle(new RegExp('^Orion \\(Seestar S30 @ Cherry Springs Park, PA\\)'))

      const inWindow = async (name: string) => {
        const box = await pub.getByRole('dialog', { name }).boundingBox()
        const { width, height } = pub.viewportSize()!
        expect(box!.x).toBeGreaterThanOrEqual(0)
        expect(box!.y).toBeGreaterThanOrEqual(0)
        expect(box!.x + box!.width).toBeLessThanOrEqual(width)
        expect(box!.y + box!.height).toBeLessThanOrEqual(height)
      }

      // The telescope's popover: the owner's words, inside a phone held sideways.
      const telescope = pub.getByRole('button', { name: 'Seestar S30', exact: true })
      await telescope.click()
      await expect(pub.getByRole('dialog', { name: 'About Seestar S30' })).toHaveText(SCOPE.description)
      await inWindow('About Seestar S30')

      // The site's replaces it, with the position.
      await pub.getByRole('button', { name: 'Cherry Springs Park, PA', exact: true }).click()
      await expect(pub.getByRole('dialog', { name: 'About Seestar S30' })).toBeHidden()
      await expect(pub.getByRole('dialog', { name: 'Where Cherry Springs Park, PA is' })).toHaveText('41.6628° N, 77.8236° W')
      await inWindow('Where Cherry Springs Park, PA is')

      // Escape closes it and stays on the photo; a press on the picture closes it too.
      await pub.keyboard.press('Escape')
      await expect(pub.getByRole('dialog')).toHaveCount(0)
      await expect(pub.getByRole('heading', { level: 2, name: title })).toBeVisible()
      await telescope.click()
      await expect(pub.getByRole('dialog', { name: 'About Seestar S30' })).toBeVisible()
      await pub.mouse.click(284, 220)
      await expect(pub.getByRole('dialog')).toHaveCount(0)
      await expect(pub).toHaveURL(/seestar-s30/)

      // Switched off again, the same photo says nothing of either, and its address moves back.
      const off = await page.request.put('/api/config', { data: OFF })
      expect(off.status(), await off.text()).toBe(200)
      await pub.goto(item.path)
      await expect(pub).not.toHaveURL(/seestar/)
      await expect(pub.getByRole('heading', { level: 2, name: 'Orion', exact: true })).toBeVisible()
      await expect(pub.locator('.viewer-sub')).toHaveCount(0)
      expect(await pub.content()).not.toContain('Cherry Springs')
    } finally {
      await visitor.close()
    }
  } finally {
    if (!before?.id) {
      const back = await page.request.put(`/api/images/${image.id}/published`, { data: { published: false } })
      if (back.status() !== 200) console.error(`[restore] unpublish answered ${back.status()}`)
    }
    const restored = await page.request.put('/api/config', {
      data: { ...OFF, equipment: [], equipment_default: null, observer_sites: [], observer_default_site: null },
    })
    if (restored.status() !== 200) console.error(`[restore] PUT /api/config answered ${restored.status()}`)
  }
})
