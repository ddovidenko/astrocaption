import { expect, test } from './fixtures'
import {
  deleteImageIfPresent,
  ensureExported,
  ensureSetUpAndSignedIn,
  ensureSolvedImage,
  expectNoHorizontalOverflow,
  imagesTitled,
  uploadImage,
} from './helpers'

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

// Delete from the bar: a throwaway photo is ticked and deleted after the confirm's count, and
// with all that match selected the button is off and says why.
test('delete a ticked photo from the bar, and never all that match', async ({ page }) => {
  await ensureSetUpAndSignedIn(page)
  await ensureSolvedImage(page, 'Orion')
  const title = 'Throwaway for the bar'
  await deleteImageIfPresent(page.request, title)
  try {
    await uploadImage(page, title)
    const bar = page.getByRole('region', { name: 'Selected photos' })

    // All that match (the throwaway and Orion at least): Delete is off, says why, and a
    // click on it opens nothing.
    await page.goto('/')
    const orion = page.locator('article.card', { hasText: 'Orion' }).first()
    await orion.getByRole('checkbox', { name: /^Select / }).check()
    const all = bar.getByRole('button', { name: /^Select all \d+ that match$/ })
    await expect(all).toBeVisible()
    await all.click()
    const del = bar.getByRole('button', { name: 'Delete…' })
    await expect(del).toHaveAttribute('aria-disabled', 'true')
    await expect(bar.getByText(/^Delete works on photos you ticked yourself/)).toBeVisible()
    await del.click({ force: true })
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await bar.getByRole('button', { name: 'Clear' }).click()
    await expect(bar).toHaveCount(0)

    // One ticked photo: the confirm counts, then the photo and its card are gone.
    await page.goto(`/?q=${encodeURIComponent(title)}`)
    const card = page.locator('article.card', { hasText: title }).first()
    await card.getByRole('checkbox', { name: /^Select / }).check()
    await expect(bar.getByRole('status')).toHaveText('1 selected')
    await bar.getByRole('button', { name: 'Delete…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Delete photos' })
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await expect(dialog.getByText(/^Delete 1 photo\? Its files, labels and gallery copies go with it\. This cannot be undone\.$/)).toBeVisible()
    await dialog.getByRole('button', { name: 'Delete 1 photo' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByText('1 photo deleted.')).toBeVisible()
    await expect(page.locator('article.card', { hasText: title })).toHaveCount(0)
    expect(await imagesTitled(page.request, title)).toHaveLength(0)
  } finally {
    await deleteImageIfPresent(page.request, title)
  }
})
