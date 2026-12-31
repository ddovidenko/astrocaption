import { expect, test } from './fixtures'
import { ensureExported, ensureSetUpAndSignedIn, ensureSolvedImage, expectNoHorizontalOverflow, imagesTitled } from './helpers'

// #513: photos are picked on the Images page by a click anywhere on their card, and the bar
// at the window's foot acts on them. Here: tick by the card's body and by its picture,
// unpublish and publish from the bar after its count, and the bar on a phone.
test('tick cards, then publish and unpublish them from the bar', async ({ page }) => {
  await ensureSetUpAndSignedIn(page)
  const card = await ensureSolvedImage(page, 'Orion')
  await ensureExported(card, 'Orion')
  const [found] = await imagesTitled(page.request, 'Orion')
  expect(found).toBeTruthy()
  const image = found!
  const was = image.published

  try {
    await page.goto('/?q=Orion')
    const orion = page.locator('article.card', { hasText: 'Orion' }).first()
    const bar = page.getByRole('region', { name: 'Selected photos' })
    await expect(bar).toHaveCount(0)

    // The card's body ticks it; a second click unticks it; its picture ticks it too.
    await orion.locator('.meta').first().click({ position: { x: 2, y: 2 } })
    await expect(orion.getByRole('checkbox', { name: /^Select / })).toBeChecked()
    await expect(bar.getByRole('status')).toHaveText('1 selected')
    await orion.getByRole('checkbox', { name: /^Select / }).uncheck()
    await expect(bar).toHaveCount(0)
    const before = page.url()
    await orion.getByAltText(/annotated$/).click()
    await expect(orion.getByRole('checkbox', { name: /^Select / })).toBeChecked()
    expect(page.url()).toBe(before) // the picture is no longer a link to the export

    // A control on the card keeps its own job: opening the rename does not untick the card.
    // (Looked for on the page: while the name is a field, the card has no "Orion" text to be found by.)
    await orion.locator('.title-button').click()
    await expect(page.getByLabel('New name')).toBeVisible()
    await page.locator('.rename').getByRole('button', { name: 'Cancel' }).click()
    await expect(bar.getByRole('status')).toHaveText('1 selected')

    // Publish from the bar: the count first, then the write, then the line that says so.
    const target = was ? 'Unpublish' : 'Publish'
    await bar.getByRole('button', { name: target, exact: true }).click()
    const dialog = page.getByRole('dialog', { name: `${target} photos` })
    await expect(dialog.getByRole('status')).toHaveText(new RegExp(`^${target} 1 photo\\?`))
    await dialog.getByRole('button', { name: `${target} 1 photo` }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByText(was ? '1 photo unpublished.' : '1 photo published.')).toBeVisible()
    await expect(bar).toHaveCount(0)
    await expect(orion.getByRole('button', { name: was ? 'Publish' : 'Unpublish', exact: true })).toBeVisible()

    // Asking for what is already so says there is nothing to do, and offers only Close.
    await orion.getByRole('checkbox', { name: /^Select / }).check()
    await bar.getByRole('button', { name: target, exact: true }).click()
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: new RegExp(`^${target} \\d`) })).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Close' }).click()

    // On a phone the bar fits the window and its buttons can be reached.
    await page.setViewportSize({ width: 393, height: 852 })
    await expect(bar.getByRole('button', { name: 'Unpublish', exact: true })).toBeInViewport()
    const box = await bar.boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(393)
    await expectNoHorizontalOverflow(page, 'the Images page with the selection bar')
  } finally {
    const back = await page.request.put(`/api/images/${image.id}/published`, { data: { published: was } })
    if (back.status() !== 200) console.error(`[restore] PUT published answered ${back.status()}`)
  }
})
