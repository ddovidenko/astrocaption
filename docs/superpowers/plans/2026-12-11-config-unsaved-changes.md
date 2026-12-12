# Config Page Unsaved-Changes Bar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the config page, unsaved changes raise a pinned bar with Save and Discard, and leaving with unsaved changes asks first (#348).

**Architecture:** "Unsaved" is derived, not tracked: the form is unsaved exactly when `buildUpdate(form, config)` is not empty. A new helper names the panels that hold a change. The app is mounted in React Router's data mode (one catch-all route around `<App />`) so `ConfigPage` can use `useBlocker`; the leave dialog is an in-page `role="dialog"`, not a browser dialog.

**Tech Stack:** React 19, react-router 8 (`createBrowserRouter`, `RouterProvider`, `useBlocker`), vitest + Testing Library (jsdom), Playwright.

**Spec:** `docs/superpowers/specs/2026-12-11-config-unsaved-changes-design.md`

## Global Constraints

- Frontend only. No API, schema or dependency change.
- No auto-save for any field.
- Exact copy: bar text `Unsaved changes: Site, Watermark` (panel names joined with `, `, in page order: Site, Watermark, Catalogues, Solver, Default labels); buttons `Save changes` (kept from today, so existing tests and specs keep finding it) and `Discard`; busy text `Saving…`; success `Saved.` or the existing `HEADER_NOT_REFRESHED` sentence; `Key removed.`
- Dialog copy: heading `You have unsaved changes`; buttons `Save and leave`, `Leave without saving`, `Stay`.
- "Saved." / "Key removed." stay for 3000 ms, then the bar leaves (if nothing is unsaved).
- No browser `confirm()`; no OS dialogs. The only browser-drawn prompt is `beforeunload`.
- No server paths or raw exception text on the page: errors go through `pageError`, as today.
- Component tests: `// @vitest-environment jsdom` on line 1, assert on the DOM, never on internals.
- **Commits:** do not commit per task. The owner smoke-tests on `make dev` (:5173) first; one conventional commit (`feat: unsaved changes on the config page are shown and guarded (#348)`) follows their go. Stage by path, never `git add -A`.

## Review Focus

1. **Save and leave with an invalid field** (site title emptied): stays on the page, sends nothing, dialog closes. → Task 4.
2. **"Remove key" while other edits are unsaved:** the edits stay, the bar still names their panels. → Task 3.
3. **A render error under the data router:** the app's own `ErrorBoundary` message shows, not the router's default error screen. → Task 2.
4. **Session ends while unsaved** (navigation to `/login`): never blocked. → Task 4.
5. **Typing a key then clearing it, or typing only spaces:** the bar goes away again. → Task 3.

---

### Task 1: Name the panels that hold a change

**Files:**
- Modify: `frontend/src/pages/configForm.ts`
- Test: `frontend/src/pages/configForm.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const CONFIG_PANELS = ['Site', 'Watermark', 'Catalogues', 'Solver', 'Default labels'] as const
  export type ConfigPanel = (typeof CONFIG_PANELS)[number]
  /** The panels a pending update touches, in page order, each once. */
  export function changedPanels(update: ConfigUpdate): ConfigPanel[]
  ```
  Field map: `site_title`, `max_upload_mb`, `public_gallery_enabled`, `public_plain_zoom` → Site; `watermark_enabled`, `watermark_text`, `watermark_corner`, `watermark_font` → Watermark; `catalogues_show_missing`, `catalogues_show_completion` → Catalogues; `nova_api_key` → Solver; `min_label_radius_percent`, `default_style` → Default labels. Type the map as `Record<keyof ConfigUpdate, ConfigPanel>` so a field added to `ConfigUpdate` later fails `tsc` until it is placed.

- [ ] **Step 1: Write the failing tests** in `configForm.test.ts`:

```ts
it('names the panels a pending update touches, in page order, each once', () => {
  expect(changedPanels({})).toEqual([])
  expect(changedPanels({ watermark_text: 'x', watermark_enabled: true, site_title: 'Sky' })).toEqual(['Site', 'Watermark'])
  expect(changedPanels({ default_style: {}, nova_api_key: 'k', catalogues_show_missing: true })).toEqual([
    'Catalogues',
    'Solver',
    'Default labels',
  ])
})
```

- [ ] **Step 2:** Run `npm --prefix frontend exec vitest run src/pages/configForm.test.ts`. Expected: FAIL, `changedPanels` is not exported.
- [ ] **Step 3:** Implement the constants and `changedPanels` as specified above.
- [ ] **Step 4:** Re-run the command. Expected: PASS.

### Task 2: Mount the app in the router's data mode

**Files:**
- Modify: `frontend/src/main.tsx`
- Create: `frontend/src/router.tsx`
- Test: `frontend/src/router.test.tsx`

**Interfaces:**
- Produces: `export const appRoutes: RouteObject[]` in `router.tsx`: one route, `{ path: '*', element: <App />, ErrorBoundary: RethrowRouteError }`. `RethrowRouteError` reads `useRouteError()` and throws it, so render errors reach the app's `ErrorBoundary` as before. `main.tsx` renders `<ErrorBoundary><RouterProvider router={createBrowserRouter(appRoutes)} /></ErrorBoundary>` in place of `<BrowserRouter><App /></BrowserRouter>`. `App.tsx` and its `<Routes>` are not touched.

- [ ] **Step 1: Write the failing test** `router.test.tsx` (jsdom). It must not import `App`: build a memory router from a route that uses the same `RethrowRouteError` (export it from `router.tsx`) and an element that throws.

```tsx
it('a render error under the data router reaches the app ErrorBoundary', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const Boom = () => { throw new Error('secret internals') }
  const router = createMemoryRouter([{ path: '*', element: <Boom />, ErrorBoundary: RethrowRouteError }])
  render(<ErrorBoundary><RouterProvider router={router} /></ErrorBoundary>)
  expect(screen.getByText(/Something went wrong in the page/)).toBeTruthy()
  expect(screen.queryByText(/secret internals/)).toBeNull()
  expect(screen.queryByText(/Unexpected Application Error/)).toBeNull()
})
```

- [ ] **Step 2:** Run `npm --prefix frontend exec vitest run src/router.test.tsx`. Expected: FAIL, module `./router` not found.
- [ ] **Step 3:** Create `router.tsx` and switch `main.tsx` as specified.
- [ ] **Step 4:** Re-run. Expected: PASS. Then `make lint`. Expected: clean.

### Task 3: The unsaved-changes bar

**Files:**
- Modify: `frontend/src/pages/ConfigPage.tsx` (the `.actions` block at the foot, `save`, `removeKey`, `edit`)
- Modify: `frontend/src/styles.css` (after the `form.config` rules near line 92)
- Test: `frontend/src/pages/ConfigPage.test.tsx`

**Interfaces:**
- Consumes: `changedPanels`, `buildUpdate` (Task 1 / existing).
- Produces, inside `ConfigPage`: `const pending = buildUpdate(formValues, config)`, `const panels = changedPanels(pending)`, `const dirty = panels.length > 0`; `saveNow(): Promise<boolean>` (the body of today's `save` without the event, resolving `true` on success); `discard()` (calls `adopt(config)`, clears `error` and `saved`). Task 4 uses `dirty` and `saveNow`.

Behaviour to build:
- Collect the thirteen form values into one `formValues: ConfigForm` object per render; `save` and `pending` both use it.
- The bar is `<div className="unsaved-bar" role="status" aria-live="polite">`, rendered **inside the form** (its Save is the form's `type="submit"` button) only while `dirty || busy || saved !== null || error !== null`. Contents: the text (`Saving…` while busy; else the error; else `Unsaved changes: ${panels.join(', ')}` when dirty; else the saved notice), then `Discard` (`type="button"`, class `secondary`) and `Save changes`, both rendered only while dirty and disabled while busy. The old `.actions` block is removed.
- The saved notice clears itself after 3000 ms (an effect keyed on `saved`, cleaned up on change and unmount). An edit still clears it at once, as today.
- While `dirty`, a `beforeunload` listener calls `preventDefault()` (and sets `returnValue = ''`); removed when clean and on unmount.
- CSS: `.unsaved-bar` is `position: fixed`, bottom `max(0.75rem, env(safe-area-inset-bottom))`, centred, `width: min(680px, 100% - 2rem)`, panel background, border, radius 8px, a shadow, `display: flex` with the text taking the free space and wrapping, a leading accent dot via `::before` when it holds the buttons. `main:has(.unsaved-bar) { padding-bottom: 5.5rem; }` so neither the form's last field nor the password panel is covered. Enter animation: 150 ms translate/opacity, none under `prefers-reduced-motion: reduce`. Buttons at least 44 px tall under the existing `max-width: 640px` block.

- [ ] **Step 1: Write the failing tests** in `ConfigPage.test.tsx` (new `describe('unsaved changes')`):

```tsx
it('no bar and no Save button while the page matches what is saved', async () => {
  await mount()
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()
})
it('an edit raises the bar and names its panel; editing back lowers it', async () => {
  const { title } = await mount()
  fireEvent.change(title, { target: { value: 'New sky' } })
  expect(screen.getByRole('status').textContent).toContain('Unsaved changes: Site')
  fireEvent.click(screen.getByLabelText('Show missing entries to visitors'))
  expect(screen.getByRole('status').textContent).toContain('Unsaved changes: Site, Catalogues')
  fireEvent.click(screen.getByLabelText('Show missing entries to visitors'))
  fireEvent.change(title, { target: { value: 'Sky' } })
  expect(screen.queryByRole('status')).toBeNull()
})
it('Discard puts every field back and sends nothing', async () => {
  const { title } = await mount()
  fireEvent.change(title, { target: { value: 'New sky' } })
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
  expect(title.value).toBe('Sky')
  expect(screen.queryByRole('status')).toBeNull()
  expect(api.updateConfig).not.toHaveBeenCalled()
})
it('"Saved." leaves with the bar after three seconds', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const { title } = await mount()
  vi.mocked(api.updateConfig).mockResolvedValue({ ...config, site_title: 'New sky' })
  fireEvent.change(title, { target: { value: 'New sky' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
  await screen.findByText('Saved.')
  expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()
  await act(() => vi.advanceTimersByTimeAsync(3000))
  expect(screen.queryByRole('status')).toBeNull()
  vi.useRealTimers()
})
it('a key typed and cleared, or only spaces, is not a change', async () => {
  await mount()
  const key = screen.getByLabelText('Key')
  fireEvent.change(key, { target: { value: 'abc' } })
  expect(screen.getByRole('status').textContent).toContain('Unsaved changes: Solver')
  fireEvent.change(key, { target: { value: '   ' } })
  expect(screen.queryByRole('status')).toBeNull()
})
it('Remove key keeps unsaved edits elsewhere and the bar that names them', async () => {
  vi.mocked(api.config).mockResolvedValue({ ...config, nova_api_key_set: true })
  const { title } = await mount()
  vi.mocked(api.updateConfig).mockResolvedValue({ ...config, nova_api_key_set: false })
  fireEvent.change(title, { target: { value: 'New sky' } })
  fireEvent.click(screen.getByRole('button', { name: 'Remove key' }))
  await screen.findByText('nova.astrometry.net key not set')
  expect(title.value).toBe('New sky')
  expect(screen.getByRole('status').textContent).toContain('Unsaved changes: Site')
})
it('warns on closing the tab only while unsaved', async () => {
  const { title } = await mount()
  const fire = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented }
  expect(fire()).toBe(false)
  fireEvent.change(title, { target: { value: 'New sky' } })
  expect(fire()).toBe(true)
})
```

- [ ] **Step 2:** Run `npm --prefix frontend exec vitest run src/pages/ConfigPage.test.tsx`. Expected: the new tests FAIL (Save button present when clean; no `status` role).
- [ ] **Step 3:** Implement the behaviour above in `ConfigPage.tsx` and `styles.css`.
- [ ] **Step 4:** Re-run. Expected: new tests PASS. Fix any existing test in the file that clicks `Save changes` without first making a change (the button no longer exists then): give it the edit the test is about, or assert that nothing is sent. The refused-save test keeps its assertions (error text shown, button enabled); the error now sits in the bar.
- [ ] **Step 5:** `make lint`. Expected: clean.

### Task 4: Ask before leaving

**Files:**
- Create: `frontend/src/pages/LeaveDialog.tsx`
- Modify: `frontend/src/pages/ConfigPage.tsx`, `frontend/src/styles.css`
- Test: `frontend/src/pages/ConfigPage.test.tsx`

**Interfaces:**
- Consumes: `dirty`, `saveNow(): Promise<boolean>` (Task 3); the data router (Task 2).
- Produces:
  ```tsx
  export default function LeaveDialog(props: { busy: boolean; onSave: () => void; onLeave: () => void; onStay: () => void }): JSX.Element
  ```
  A full-window backdrop holding `<div role="dialog" aria-modal="true" aria-labelledby=…>` with the heading `You have unsaved changes` and the three buttons in the order Stay, Leave without saving, Save and leave (Save and leave is the primary; the other two `secondary`). Stay takes focus on mount; Escape anywhere and a click on the backdrop are Stay; Tab stays inside the dialog; all three disabled while `busy`. Rendered **outside** the `<form>` (a fragment around both) so its buttons can never submit it.

In `ConfigPage`:
- `const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && nextLocation.pathname !== '/login' && nextLocation.pathname !== currentLocation.pathname)`.
- `<LeaveDialog>` is rendered while `blocker.state === 'blocked'`. Stay → `blocker.reset()`. Leave without saving → `blocker.proceed()`. Save and leave → if `formRef.current.reportValidity()` is false, `blocker.reset()` (the browser points at the field); otherwise `await saveNow()`, then `proceed()` on `true`, `reset()` on `false` (the bar shows the error).
- If the form becomes clean while blocked (cannot happen through the dialog, but cheap): `reset()`.

- [ ] **Step 1: Change `mount()`** in `ConfigPage.test.tsx` to render under a memory data router and return it, so every existing test also runs under the blocker:

```tsx
const router = createMemoryRouter(
  [
    { path: '/config', element: <ConfigPage refreshHealth={refreshHealth} /> },
    { path: '/login', element: <p>login page</p> },
    { path: '*', element: <p>elsewhere</p> },
  ],
  { initialEntries: ['/config'] },
)
render(<RouterProvider router={router} />)
```

- [ ] **Step 2: Write the failing tests:**

```tsx
describe('leaving with unsaved changes', () => {
  const leave = async (router: Router, to = '/gallery') => act(() => router.navigate(to))

  it('a clean page is left without a question', async () => {
    const { router } = await mount()
    await leave(router)
    expect(screen.getByText('elsewhere')).toBeTruthy()
  })
  it('asks, and Stay keeps the page and the edit', async () => {
    const { title, router } = await mount()
    fireEvent.change(title, { target: { value: 'New sky' } })
    await leave(router)
    const dialog = screen.getByRole('dialog', { name: 'You have unsaved changes' })
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Stay' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stay' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(title.value).toBe('New sky')
    expect(router.state.location.pathname).toBe('/config')
  })
  it('Escape is Stay', async () => { /* same set-up; fireEvent.keyDown(document, { key: 'Escape' }); dialog gone, still on /config */ })
  it('Leave without saving goes, sending nothing', async () => {
    /* edit, leave, click it → 'elsewhere' shown; api.updateConfig not called */
  })
  it('Save and leave saves, then goes', async () => {
    /* updateConfig resolves; click → await screen.findByText('elsewhere'); updateConfig called once with { site_title: 'New sky' } */
  })
  it('Save and leave stays when the save is refused, with the reason in the bar', async () => {
    /* updateConfig rejects ApiError(500, 'The settings could not be saved: the disk holding ./data is full.');
       click → findByText(that sentence); dialog gone; pathname '/config'; title.value 'New sky' */
  })
  it('Save and leave with an invalid field stays and sends nothing', async () => {
    /* title changed to '' (required); leave; click Save and leave → dialog gone, pathname '/config', updateConfig not called */
  })
  it('never blocks the way to the login page', async () => {
    /* edit; leave(router, '/login') → 'login page' shown, no dialog */
  })
})
```

Each commented body is fully determined by its comment and the two written-out tests above.

- [ ] **Step 3:** Run `npm --prefix frontend exec vitest run src/pages/ConfigPage.test.tsx`. Expected: the new tests FAIL (no dialog; navigation goes through).
- [ ] **Step 4:** Implement `LeaveDialog.tsx`, the blocker wiring, and the dialog's CSS (`.leave-backdrop` fixed, dimmed, above `.unsaved-bar`; the dialog a `.panel`, `max-width: 26rem`; buttons stack full-width under 640 px).
- [ ] **Step 5:** Re-run. Expected: all PASS. `make lint`. Expected: clean.

### Task 5: Browser flow, SPEC, full verification

**Files:**
- Modify: `frontend/e2e/styling.spec.ts` (beside the other config-page tests)
- Modify: `docs/SPEC.md` (§ 8, after the `PUT /config` paragraph ending "…before switching the watermark on.")

- [ ] **Step 1: Write the Playwright test** `leaving the config page with unsaved changes asks first`: `ensureSetUpAndSignedIn`, `goto('/config')`; expect no `Save changes` button; toggle `Show missing entries to visitors`; expect `role=status` to contain `Unsaved changes: Catalogues`; click the header's `Gallery` link → dialog `You have unsaved changes` visible, URL still `/config`; `Stay` → dialog gone, URL still `/config`, switch still checked; `page.goBack()` → the dialog again → `Stay`; click `Gallery` again → `Leave without saving` → URL `/gallery`; back on `/config` the switch is as saved (unchecked) and there is no bar. Nothing is saved, so the shared data dir is untouched.
- [ ] **Step 2: SPEC.md:** add one paragraph: the config page never saves on its own; while the form differs from the saved config a bar pinned to the window's foot names the panels with changes and holds Save and Discard; leaving with unsaved changes (in-app navigation, Back/Forward, close, reload) asks first; navigation to the login page is not blocked; "Remove key" and the password panel act on their own (#348).
- [ ] **Step 3:** `make lint test`. Expected: all green.
- [ ] **Step 4:** `make e2e`. Expected: all green, including the existing config-page specs (`catalogues.spec.ts`, `styling.spec.ts`, `smoke.spec.ts`, `layout.spec.ts`), which now find `Save changes` in the bar after their edit.
- [ ] **Step 5:** Restart the dev unit (`sudo systemctl restart astrocaption-dev`) and hand the owner the smoke list on **:5173**: bar appears on a toggle and names the panel; Discard; Save; header link → dialog, all three buttons; browser Back → dialog; reload → browser warning; phone width (bar does not cover the password panel's button). Commit only after their go.
