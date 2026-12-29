import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { ensureSetUpAndSignedIn } from './helpers'

// The config page's AI overview panel (#385) in a real browser, with no Claude key saved: the
// feature stays off throughout, so nothing here can reach Anthropic. What the component tests
// cannot show: the panel inside the real form, its one Save, and a setting surviving a reload.
// Built bundle (`make e2e`).

/** A clean-up write inside `finally`: never throws there, and says so when it did not land. */
async function putBack(page: Page, data: object): Promise<void> {
  try {
    const res = await page.request.put('/api/config', { data })
    if (res.status() !== 200) console.error(`[restore] PUT /api/config answered ${res.status()}`)
  } catch (e) {
    console.error(`[restore] PUT /api/config failed: ${e instanceof Error ? e.message : String(e)}`)
  }
}

test("the AI overview panel saves a setting through the page's one Save", async ({ page }) => {
  await ensureSetUpAndSignedIn(page)
  try {
    await page.goto('/config')
    await expect(page.getByRole('heading', { name: 'AI overview' })).toBeVisible() // the config has loaded
    const headings = await page.locator('h2').allTextContents()
    const at = headings.indexOf('AI overview')
    expect([headings[at - 1], headings[at + 1]]).toEqual(['Observing sites', 'Solver'])

    const panel = page.locator('section.panel', { has: page.getByRole('heading', { name: 'AI overview' }) })
    await expect(panel.getByLabel(/^\s*Write AI overviews/)).not.toBeChecked()
    await expect(panel.getByText('Claude API key not set')).toBeVisible()
    await expect(panel.getByLabel('Model')).toHaveValue('claude-sonnet-5-6')
    await expect(panel.getByText('The model list appears once a key is saved.')).toBeVisible()
    await expect(panel.getByText(/^This month: \$0\.00 of \$5\.00, no overviews yet\.$/)).toBeVisible()
    // Off and keyless: nothing is offered to be written.
    await expect(panel.getByRole('button', { name: 'Write overviews for all published photos' })).toHaveCount(0)

    const budget = panel.getByLabel(/Monthly budget/)
    await expect(budget).toHaveValue('5')
    await budget.fill('7.5')
    await expect(page.getByText('Unsaved changes: AI overview')).toBeVisible()
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText('Saved.', { exact: true })).toBeVisible()
    await page.reload()
    await expect(page.getByLabel(/Monthly budget/)).toHaveValue('7.5')
    await expect(page.getByText(/^This month: \$0\.00 of \$7\.50, no overviews yet\.$/)).toBeVisible()
  } finally {
    await putBack(page, { ai_overview_monthly_budget_usd: 5 })
  }
})
