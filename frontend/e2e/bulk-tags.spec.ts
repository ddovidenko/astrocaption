import { expect, test } from './fixtures'
import { ensureSetUpAndSignedIn, ensureSolvedImage, imagesTitled } from './helpers'

// #510: the telescope of every photo the search gives is set from the dialog, after its
// count, and the card's own picker then shows it. The telescope is this spec's alone: it is
// taken out of Config again afterwards, which also takes it off the photo.
const SCOPE = { id: 'e2e-scope', name: 'E2E Scope', description: '' }

test('the dialog sets a telescope for every photo the search gives', async ({ page }) => {
  await ensureSetUpAndSignedIn(page)
  const saved = await page.request.put('/api/config', { data: { equipment: [SCOPE], equipment_default: SCOPE.id } })
  expect(saved.status(), await saved.text()).toBe(200)
  try {
    await page.goto('/')
    await ensureSolvedImage(page)
    // The default telescope went onto a photo uploaded just now: start from none.
    for (const image of await imagesTitled(page.request, 'Orion')) {
      const cleared = await page.request.put(`/api/images/${image.id}/tags`, { data: { equipment_id: null } })
      expect(cleared.status(), await cleared.text()).toBe(200)
    }
    await page.goto('/?q=Orion')
    const card = page.locator('article.card', { hasText: 'Orion' }).first()
    await expect(card.getByLabel('Telescope')).toHaveValue('')

    await page.getByRole('button', { name: 'Set telescope and site…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Set telescope and site' })
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await expect(dialog.getByText(/^For the \d+ photos? that match/)).toBeVisible()
    const confirm = dialog.getByRole('button', { name: /^Set for \d+ photo/ })
    await expect(confirm).toHaveAttribute('aria-disabled', 'true')

    await dialog.getByLabel('Telescope', { exact: true }).selectOption(SCOPE.id)
    await expect(dialog.getByRole('status')).toContainText(/change(s)? telescope or site\./)
    await expect(confirm).toHaveAttribute('aria-disabled', 'false')
    // The dialog fits the window: nothing of it is cut off sideways.
    const box = await dialog.boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width)

    await confirm.click()
    await expect(dialog).toBeHidden()
    await expect(page.getByText(/photos? changed telescope or site\./)).toBeVisible()
    await expect(card.getByLabel('Telescope')).toHaveValue(SCOPE.id)
  } finally {
    const restored = await page.request.put('/api/config', { data: { equipment: [], equipment_default: null } })
    if (restored.status() !== 200) console.error(`[restore] PUT /api/config answered ${restored.status()}`)
  }
})
