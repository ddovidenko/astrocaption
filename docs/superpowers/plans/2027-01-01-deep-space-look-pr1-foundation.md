# Deep-space look, PR 1 (foundation) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every page takes the new palette, the header gains the logo and a clear mark on the current section, and filter chips read as tactile pills, with nothing on any page moved.

**Architecture:** CSS only, plus one `<img>` in the header. The palette lives in the `:root` tokens of `frontend/src/styles.css`; every amber tint is a token declared beside `--accent` in `:root`, so the accent is defined in one place. No component logic changes.

**Tech Stack:** React + TypeScript + Vite, plain CSS, Vitest + Testing Library, Playwright (`make e2e`).

**Spec:** `docs/superpowers/specs/2027-01-01-deep-space-look-design.md` (sections "Tokens" and "PR 1: foundation"). Branch: `feat/509-look-foundation`. Commits reference `#509`; the PR says `Refs #509` (it does not close it).

## Global Constraints

- No new dependency.
- Token values, verbatim: `--bg: #0A0E1A`, `--panel: #141A2E`, `--panel-glass: rgba(20, 26, 46, 0.85)`, `--border: #2A3554`, `--text: #F4F7FC`, `--muted: #9AA7BD`, `--accent: #F5B83D`, `--accent-ink: #1A1204`, `--cyan: #6EC8F0`, `--moon: var(--cyan)`. Tint tokens: `--accent-06: rgba(245, 184, 61, 0.06)`, `--accent-12: rgba(245, 184, 61, 0.12)`, `--accent-18: rgba(245, 184, 61, 0.18)`, `--accent-35: rgba(245, 184, 61, 0.35)`. `--danger` and `--ok` unchanged.
- Text keeps 4.5:1 against what is behind it (3:1 at 24 px and larger).
- No animation is added.
- The export and the editor's canvas are untouched: nothing under `frontend/src/editor/` that draws labels, no `render.py`, no fixture. `make e2e` (parity spec) must stay green.
- Existing class names, roles and ARIA stay as they are.
- No restructuring: no change to `display`, grid or flex structure, widths or order; no element added, removed or reordered except the logo. The header and chip rows may grow by a few pixels.
- Amber tints use the tint tokens. No `color-mix()` and no relative colour syntax: the browser floor in `docs/INSTALL.md` (Chrome/Edge 99+, Firefox 116+) does not move.

## Review Focus

- A long site title on a 390 px phone: the logo stays on the title's row, does not shrink, and Log out stays on that row (#317).
- A visitor with the gallery off: the header shows the logo, title and "Log in" only, with no stray bar.
- The editor page: its chrome takes the tokens, its canvas and labels do not change (parity spec).
- Chrome 99 (the floor in `docs/INSTALL.md`): no rule in the diff uses `color-mix()`, relative colour syntax or another feature newer than the floor.
- Text set in `--accent` on `--panel` (badges, links, `.catalogue-pct`): still 4.5:1 with the darker amber.

---

### Task 1: Tokens, defined once

**Files:**
- Modify: `frontend/src/styles.css` (`:root`, lines 1–13, and the twelve lines that carry `rgba(255, 213, 74, …)`)
- Create: `frontend/src/styles.test.ts`

**Interfaces:**
- Produces: the tokens in Global Constraints, which Tasks 2 and 3 and the later PRs use by name.

- [ ] **Step 1: Write the failing test** in `frontend/src/styles.test.ts` (node environment; read the file with `readFileSync(new URL('./styles.css', import.meta.url), 'utf8')`):

```ts
const TOKENS = { '--bg': '#0A0E1A', '--panel': '#141A2E', '--panel-glass': 'rgba(20, 26, 46, 0.85)', '--border': '#2A3554', '--text': '#F4F7FC', '--muted': '#9AA7BD', '--accent': '#F5B83D', '--accent-ink': '#1A1204', '--cyan': '#6EC8F0', '--moon': 'var(--cyan)' }
it.each(Object.entries(TOKENS))('%s is %s', (name, value) => { expect(rootBlock).toContain(`${name}: ${value};`) })
it('names the accent once', () => {
  expect(css).not.toMatch(/255,\s*213,\s*74/)
  expect(css.match(/#ffd54a|#F5B83D/gi)).toHaveLength(1)
  expect(css.replace(rootBlock, '')).not.toMatch(/245,\s*184,\s*61/) // tints live in :root only
  expect(css).not.toMatch(/color-mix\(|rgb\(from /)
})
it('text colours meet 4.5:1 on both grounds', () => { /* contrast(fg, bg) >= 4.5 for --text, --muted, --accent on --bg and on --panel, and --accent-ink on --accent */ })
```

`rootBlock` is the text of the first `:root { … }` rule. `contrast` is the WCAG relative-luminance ratio, written in the test file.

- [ ] **Step 2: Run it and see it fail.** `npm --prefix frontend exec vitest run src/styles.test.ts`. Expected: the token and "once" tests fail.
- [ ] **Step 3: Set the tokens** in `:root`, and replace each `rgba(255, 213, 74, A)` with the nearest tint token (0.06 → `--accent-06`; 0.1, 0.12, 0.13 → `--accent-12`; 0.15, 0.16, 0.18 → `--accent-18`; 0.35 → `--accent-35`). Replace `color: #111` on an amber fill (`.filters-toggle .count`) and `color: var(--bg)` on `.tonight-pill` with `var(--accent-ink)`. `.sky-months .lit` (`#5a4a12`) is left for PR 2.
- [ ] **Step 4: Run the test.** Expected: PASS.
- [ ] **Step 5: Commit.** `git add frontend/src/styles.css frontend/src/styles.test.ts`, message `feat: the deep-space palette as tokens, the accent named once (#509)`.

### Task 2: Header logo and the current-section mark

**Files:**
- Modify: `frontend/src/App.tsx` (the `<header>`, about lines 101–105), `frontend/src/styles.css` (`header …` rules, lines 29–39 and the ≤ 640 px block near 297)
- Test: `frontend/src/App.test.tsx` (existing)

**Interfaces:**
- Consumes: `--accent`, `--text`, `--muted`, `--border` from Task 1.
- Produces: `<img className="logo" src="/icon-192.png" alt="" width="28" height="28" />` as the first child of `<header>`.

- [ ] **Step 1: Write the failing tests** in `App.test.tsx`, using the file's existing render helper:

```tsx
it('shows the logo beside the title, as decoration', async () => {
  // render signed in
  const logo = document.querySelector('header img.logo')
  expect(logo).toHaveAttribute('src', '/icon-192.png')
  expect(logo).toHaveAttribute('alt', '')
})
it('marks the current section for a screen reader', async () => {
  // render signed in at /catalogues
  expect(screen.getByRole('link', { name: 'Catalogues' })).toHaveAttribute('aria-current', 'page')
})
```

- [ ] **Step 2: Run and see the first fail.** `npm --prefix frontend exec vitest run src/App.test.tsx`. (The second pins existing `NavLink` behaviour and passes already.)
- [ ] **Step 3: Add the `<img>`** before `<h1>`, and style: `header` aligns on `center`; `.logo` is `flex: none`, 28 px, `border-radius: 6px`; `header h1` weight 700 in `--text`; `header nav a` keeps its padding but the active link gets `border-bottom: 3px solid var(--accent)`, `font-weight: 600` and `background: linear-gradient(to top, var(--accent-12), transparent 70%)`. In the ≤ 640 px block the logo stays on the title's row.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `git add frontend/src/App.tsx frontend/src/App.test.tsx frontend/src/styles.css`, message `feat: the header carries the logo and a clear mark on the current section (#509)`.

### Task 3: Chips, buttons, fields and focus rings

**Files:**
- Modify: `frontend/src/styles.css` (`.chip` rules near 428–447, the shared button, input, select and `:focus-visible` rules)

**Interfaces:**
- Consumes: tokens from Task 1.

- [ ] **Step 1: Restyle `.chip`:** `min-height: 2rem`, `padding: 0.3rem 0.85rem`, `font-weight: 500`; pressed: `background: var(--accent-18)`, `border-color: var(--accent)`, `color: var(--text)`, `font-weight: 600`. Chips stay separate pills (several can be on at once on Images and Gallery).
- [ ] **Step 2: Primary buttons** take `background: var(--accent); color: var(--accent-ink)`; secondary buttons, inputs and selects take `--panel`, `--border`, `--text`. One focus ring everywhere: `outline: 2px solid var(--accent); outline-offset: 2px`, except where a rule already draws its own ring with the accent.
- [ ] **Step 3: Verify.** `make lint test` passes; `make e2e` passes (parity spec included).
- [ ] **Step 4: Commit.** `git add frontend/src/styles.css`, message `feat: chips, buttons and fields in the new palette (#509)`.

### Task 4: Owner smoke test, then the PR

- [ ] **Step 1:** `sudo systemctl restart astrocaption-dev`, then hand the owner these checks on http://localhost:5173, at desktop width and at a phone width (devtools, 390 px):
  - Every page (Images, Gallery, Catalogues, Config, an image's editor, the public gallery signed out) is navy with amber accents, and nothing is rearranged.
  - The header shows the logo; the current section has an amber bar.
  - Chips on Images: pressing one fills it amber-tinted; Tab shows an amber focus ring.
  - Exporting a photo gives the same picture as before.
- [ ] **Step 2:** After the owner's verdict: push, `gh pr create` with `Refs #509`, `gh pr checks --watch`, independent review of the diff, fix, and stop for the owner's go before merging.
