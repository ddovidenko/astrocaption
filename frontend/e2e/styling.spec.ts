import { expect, test } from './fixtures'
import type { StyleConfig } from '../src/api'
import { currentImageId, ensureSetUpAndSignedIn, ensureSolvedImage, fetchAnnotations, withAnnotationsRestored } from './helpers'

// Style tab (SPEC § 6.3): a number field commits its debounced value and autosaves it, Ctrl+Z
// (from outside any input, since the canvas key handler ignores focused fields) takes it back,
// and picking another bundled font commits only once the browser has loaded that face.
test('the Style tab changes the font size live, autosaves it, and Ctrl+Z takes it back', async ({ page }) => {
  await ensureSetUpAndSignedIn(page)
  const card = await ensureSolvedImage(page)
  await card.getByRole('link', { name: 'Edit' }).click()
  await expect(page).toHaveURL(/\/images\/[0-9a-f-]+$/)
  // The hook is published once the preview bitmap has loaded (EditorCanvas.tsx).
  await page.waitForFunction(() => window.__astrocaptionEditor?.labelPositions !== undefined)

  const imageId = currentImageId(page)
  const stored = () => fetchAnnotations(page, imageId)
  // Every in-line restore below exercises the UI path; the wrapper is the net under them (#116):
  // an assertion failing between a flip and its revert must not hand the flipped style to the
  // specs after this one.
  await withAnnotationsRestored(page, imageId, async (before) => {
    await page.getByRole('tab', { name: 'Style' }).click()
    const size = page.getByLabel('Font size (px)')
    await expect(size).toHaveValue(String(before.style.font_size))
    // Whichever value the field starts at (a shared data dir may carry a prior test's edit), pick
    // the other of these two so the change is unambiguous either way.
    const target = before.style.font_size === 40 ? 44 : 40
    await size.fill(String(target))
    // fill() dispatches one input event with the whole final value, so exactly one debounced commit
    // is scheduled — no intermediate digit-by-digit commits to wait out.
    await expect.poll(async () => (await stored()).style.font_size, { timeout: 5_000 }).toBe(target)
    await expect(page.locator('.save-status')).toHaveText('Saved')

    // Undo from the canvas: focus must leave the input first, since the key handler ignores it
    // while a field is focused (the debounced commit itself was already proven flushed above).
    await page.locator('.editor-canvas').click({ position: { x: 5, y: 5 } })
    await page.keyboard.press('Control+z')
    await expect.poll(async () => (await stored()).style.font_size, { timeout: 5_000 }).toBe(before.style.font_size)

    // Picking another bundled font swaps it only after the browser has loaded that face. The select
    // has its own id/htmlFor now (#E), so getByLabel resolves it directly — it used to fold the
    // selected option's own text into the label's accessible name (e.g. "Font" + "Fira Sans Bold"),
    // so plain "Font" never matched; that workaround (locate by field-label text, then the <select>
    // inside the same wrapper) is gone.
    const font = page.getByLabel('Font', { exact: true })
    const optionLabels = await font.locator('option').allTextContents()
    const other = optionLabels.find((t) => t.includes('Roboto') && !t.includes('Condensed'))
    expect(other, `no plain Roboto option among: ${optionLabels.join(', ')}`).toBeTruthy()
    await font.selectOption({ label: other! })
    await expect.poll(async () => (await stored()).style.font_file, { timeout: 10_000 }).toMatch(/^Roboto-/)
    await expect(page.locator('.side-panel .error')).toHaveCount(0)

    // Restore the fixture image's original font: this spec shares the 'Orion' image (and its
    // cached export) with the rest of the suite, so leaving it on Roboto could make a later spec
    // compare a stale export against a canvas drawn in the wrong font (smoke.spec.ts sets the
    // precedent of reverting its own password change for the same reason).
    await font.selectOption(before.style.font_file)
    await expect.poll(async () => (await stored()).style.font_file, { timeout: 10_000 }).toBe(before.style.font_file)
    await expect(page.locator('.save-status')).toHaveText('Saved')

    // Colour override: typing a hex into the picker commits it once the popover closes (Escape),
    // carrying the just-typed value rather than a render-behind draft (#B). react-colorful's hex
    // input strips the leading '#' and normalizeHex lower-cases nothing it is given, so the stored
    // value keeps whatever case the input round-trips — compare case-insensitively.
    // Typed one key at a time, as a person does: the first three digits are a colour of their own
    // (#ffff88) and must neither rewrite the field on the way to the sixth nor be stored as a
    // change (#274); the single undo further down is what shows the second.
    await page.getByRole('button', { name: /Text colour/ }).click()
    const hexInput = page.locator('.popover input')
    await hexInput.selectText()
    await hexInput.pressSequentially('ff8')
    await expect(hexInput).toHaveValue('#ff8')
    // Not stored, but shown: a chip of the colour the three digits would become stands inside the
    // field's own box, and goes with the fourth digit (#274).
    const pending = page.locator('.popover .hex-pending .swatch-chip')
    await expect(pending).toHaveCSS('background-color', 'rgb(255, 255, 136)')
    const [fieldBox, chipBox] = [(await hexInput.boundingBox())!, (await pending.boundingBox())!]
    expect(chipBox.x).toBeGreaterThanOrEqual(fieldBox.x)
    expect(chipBox.x + chipBox.width).toBeLessThanOrEqual(fieldBox.x + fieldBox.width)
    expect(chipBox.y).toBeGreaterThanOrEqual(fieldBox.y)
    expect(chipBox.y + chipBox.height).toBeLessThanOrEqual(fieldBox.y + fieldBox.height)
    await hexInput.pressSequentially('8')
    await expect(pending).toHaveCount(0)
    await hexInput.pressSequentially('00')
    await page.keyboard.press('Escape')
    await expect.poll(async () => (await stored()).style.text_color, { timeout: 5_000 }).toMatch(/^#ff8800$/i)
    await expect(page.locator('.save-status')).toHaveText('Saved')

    // The typed colour was one change: one undo is back at the colour before it, not at #ffff88.
    await page.locator('.editor-canvas').click({ position: { x: 5, y: 5 } })
    await page.keyboard.press('Control+z')
    await expect.poll(async () => (await stored()).style.text_color, { timeout: 5_000 }).toBe(before.style.text_color)
    await expect(page.locator('.save-status')).toHaveText('Saved')

    // Reset to site defaults: every field in the stored style matches what the server itself would
    // hand back for a blank override set.
    const defaultStyle = (await (await page.request.get(`/api/images/${imageId}/default-style`)).json()) as StyleConfig
    await page.getByRole('button', { name: 'Reset to site defaults' }).click()
    await expect.poll(async () => (await stored()).style, { timeout: 5_000 }).toEqual(defaultStyle)
    await expect(page.locator('.save-status')).toHaveText('Saved')

    // The reset restores the size-relative defaults on its own; only the font can still differ from
    // the fixture image's original (the site default need not be the same font), and leaving it
    // swapped would affect later specs sharing this image the same way the font-swap above avoids.
    if (defaultStyle.font_file !== before.style.font_file) {
      await font.selectOption(before.style.font_file)
      await expect.poll(async () => (await stored()).style.font_file, { timeout: 10_000 }).toBe(before.style.font_file)
      await expect(page.locator('.save-status')).toHaveText('Saved')
    }
  })
})

// #112: a large font size with every alias shown shrinks the preview label to fit its strip rather
// than running off the right edge. The config page's style form is unsaved until "Save changes",
// so nothing here reaches the shared data dir.
test('the style preview keeps a large label inside its strip', async ({ page }) => {
  await ensureSetUpAndSignedIn(page)
  await page.goto('/config')
  await page.getByLabel('Alias line').selectOption('on')
  await page.getByLabel('Aliases shown (max)').fill('5')
  await page.getByLabel('Font size (px)').fill('200')
  const preview = page.locator('svg.preview')
  await expect(preview).toHaveAttribute('aria-label', /Great Orion Nebula/)
  // Wait for the bundled face: fitting is measured in the family the SVG draws with, and until the
  // face has loaded that is the fallback (document.fonts.ready does not track a FontFace loaded
  // before it was added to the set, as fonts.ts does).
  await expect(preview.locator('text').first()).toHaveAttribute('font-family', /^"/) // a bundled face, quoted
  await expect
    .poll(() =>
      preview.evaluate((svg: SVGSVGElement) => {
        const width = svg.viewBox.baseVal.width
        return [...svg.querySelectorAll('text')].map((t) => {
          const box = t.getBBox()
          return box.x + box.width <= width
        })
      }),
    )
    .toEqual([true, true])
})

// #274: the config page's colour fields sit inside its form, where the browser takes Enter in a
// text field as "Save changes". Enter in the hex field is how three digits are taken as a colour,
// so it must stay in the picker: nothing is sent, and the page's other edits stay unsaved.
test('Enter in a hex field on the config page takes the colour and saves nothing', async ({ page }) => {
  await ensureSetUpAndSignedIn(page)
  await page.goto('/config')
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET') writes.push(`${request.method()} ${new URL(request.url()).pathname}`)
  })
  const swatch = page.getByRole('button', { name: /Text colour/ })
  await swatch.click()
  const hexInput = page.locator('.popover input')
  await hexInput.selectText()
  await hexInput.pressSequentially('ff8')
  await page.keyboard.press('Enter')
  await expect(swatch).toContainText('#FFFF88')
  await expect(page.locator('.popover')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.popover')).toHaveCount(0)
  expect(writes).toEqual([])
})

// #348: the config page never saves on its own. A change raises a bar that names its panel, and
// a navigation that would drop it (a header link, Back) is held until the owner answers. Nothing
// here is saved, so the shared data dir is untouched.
test('leaving the config page with unsaved changes asks first', async ({ page }) => {
  await ensureSetUpAndSignedIn(page)
  await page.goto('/')
  await page.getByRole('link', { name: 'Config' }).click()
  const save = page.getByRole('button', { name: 'Save changes' })
  const missing = page.getByLabel(/Show missing entries to visitors/)
  await expect(missing).not.toBeChecked()
  await expect(save).toHaveCount(0)
  // #351: the status region is in the page, empty, before there is anything to say, so that a
  // screen reader announces the words when they come; the bar around it is out of sight.
  await expect(page.getByRole('status')).toHaveText('')
  await expect(page.locator('.unsaved-bar.shown')).toHaveCount(0)

  await missing.check()
  await expect(page.getByRole('status')).toContainText('Unsaved changes: Catalogues')
  await expect(save).toBeVisible()

  const dialog = page.getByRole('dialog', { name: 'You have unsaved changes' })
  await page.getByRole('link', { name: 'Gallery' }).click()
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Stay' })).toBeFocused()
  await dialog.getByRole('button', { name: 'Stay' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(/\/config$/)
  await expect(missing).toBeChecked()
  await expect(page.getByRole('link', { name: 'Gallery' })).toBeFocused() // back where it came from (#351)

  await page.goBack() // the browser's Back is held as a link is
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(/\/config$/)

  await page.getByRole('link', { name: 'Gallery' }).click()
  await dialog.getByRole('button', { name: 'Leave without saving' }).click()
  await expect(page).toHaveURL(/\/gallery$/)

  await page.getByRole('link', { name: 'Config' }).click()
  await expect(missing).not.toBeChecked()
  await expect(page.getByRole('status')).toHaveText('')
})

// #351: with the unsaved-changes bar up, a colour picker opened low in the window used to have
// its hex row under the bar. Wherever it opens, every control in it must be the thing under the
// pointer. Nothing here is saved.
test('a colour picker opened next to the unsaved-changes bar is not covered by it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 560 })
  await ensureSetUpAndSignedIn(page)
  await page.goto('/config')
  await page.getByLabel(/Show missing entries to visitors/).check()
  const bar = page.locator('.unsaved-bar.shown')
  await expect(bar).toBeVisible()
  const swatches = page.locator('form.config .swatch')
  const count = await swatches.count()
  expect(count).toBeGreaterThan(0)
  for (let i = 0; i < count; i++) {
    const swatch = swatches.nth(i)
    // The swatch just above the bar: the place where a picker opened downwards meets it.
    await swatch.evaluate((el, barTop) => {
      el.scrollIntoView({ block: 'end' })
      window.scrollBy(0, el.getBoundingClientRect().bottom - barTop + 8)
    }, (await bar.boundingBox())!.y)
    await swatch.click()
    const popover = page.locator('.popover')
    await expect(popover).toBeVisible()
    const onTop = await popover.evaluate((el) =>
      [...el.querySelectorAll('input, button')].map((control) => {
        const r = control.getBoundingClientRect()
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        return hit !== null && control.contains(hit)
      }),
    )
    expect(onTop.length).toBeGreaterThan(0)
    expect(onTop, `picker ${i}`).not.toContain(false)
    await page.keyboard.press('Escape')
    await expect(popover).toHaveCount(0)
  }
})

// #360: a colour picked in a picker is an edit whose own controls are gone by the time Discard is
// used, so the focus goes back to the swatch, not to the last field passed on the way to the bar.
// Keyboard only, as the owner this is for would do it. Nothing here is saved.
test('Discard after a colour picked by keyboard hands the focus back to the swatch', async ({ page }) => {
  await ensureSetUpAndSignedIn(page)
  await page.goto('/config')
  const swatch = page.getByRole('button', { name: /Text colour/ })
  const before = await swatch.textContent()
  await swatch.focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.popover')).toBeVisible()
  await page.keyboard.press('Tab') // onto the picker's surface
  await expect(page.locator('.popover [role="slider"]').first()).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(swatch).not.toHaveText(before!)
  const discard = page.getByRole('button', { name: 'Discard' })
  // Tab on from the picker until the bar's first button: every field after the picker is passed.
  for (let i = 0; i < 60 && !(await discard.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab')
  }
  await expect(discard).toBeFocused()
  await expect(page.locator('.popover')).toHaveCount(0)
  await page.keyboard.press('Enter')
  await expect(page.locator('.unsaved-bar.shown')).toHaveCount(0)
  await expect(swatch).toHaveText(before!)
  await expect(swatch).toBeFocused()
})

// #360: Remove key leaves once the key is gone, and Chromium takes the focus off it as soon as it
// is disabled for the request. The suite's key comes from the environment, which locks the field
// and hides the button, so the config is answered here as if the key had been saved on the page;
// the removal itself never reaches the server.
test('Remove key hands the focus to the Key field', async ({ page }) => {
  await ensureSetUpAndSignedIn(page)
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch({ method: 'GET' })
    const config = await response.json()
    const removing = route.request().method() === 'PUT'
    if (removing) await new Promise((done) => setTimeout(done, 300)) // long enough to be seen disabled
    await route.fulfill({
      response,
      json: {
        ...config,
        nova_api_key_set: !removing,
        locked: config.locked.filter((field: string) => field !== 'nova_api_key'),
      },
    })
  })
  await page.goto('/config')
  const remove = page.getByRole('button', { name: 'Remove key' })
  await remove.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Key removed.')).toBeVisible()
  await expect(remove).toHaveCount(0)
  await expect(page.getByLabel('Key', { exact: true })).toBeFocused()
})
