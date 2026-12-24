# AI overview, part 5: the viewer's panel (reading) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A visitor (and the owner) can open and read a published photo's AI overview in the gallery viewer: a pill in the bar, a side panel on wide screens, a bottom sheet on phones.

**Architecture:** Frontend only. The backend already serves `GalleryItem.overview` (`ready` / `writing` / `none`) and `GET /api/gallery/{id}/overview` (parts 3). A pure `OverviewText` draws the parsed structure; `OverviewPanel` loads it, polls while it is being written and owns the panel's chrome; `GalleryImagePage` owns the open state, the pill, the keys and the stage's width.

**Tech Stack:** React + TypeScript, Testing Library + vitest (jsdom), plain CSS in `frontend/src/styles.css`. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-22-ai-overview-design.md` (§ "The viewer", § "From Markdown to what the page draws", § API). SPEC.md § 5.5 (gallery viewer) and § 7. Milestone: Later (post-v1), issue #385.

**Split:** the design's "viewer panel and Images page line" is two PRs. This one is reading. The owner's actions (Regenerate and Write the overview in the viewer, the Images page line with Retry, the queue notice there) are part 5b, with its own plan. Browser tests with a real text wait for the fake Anthropic server (last part); this PR's browser check is that the viewer without an overview is unchanged.

## Global Constraints

- Public routes are read-only: this PR adds no request other than `GET /api/gallery/{id}/overview`.
- Nothing from the model is rendered as HTML. Only the structure's `text` as text nodes; no `dangerouslySetInnerHTML`.
- Links open in a new tab with `rel="noopener noreferrer"`; a span's `href` is drawn as a link only when it starts with `https://` (the server already filters; the page does not rely on it).
- Exact copy: pill `AI overview` (`AI` at ≤ 640 px), title `Read the AI overview (O)`; panel heading `AI overview`; close button label `Close the overview`; footer `Written by AI. It may contain mistakes.` then `Written <day>` with `dayLabel`; writing: `The overview is being written. This can take a minute or two.`; failed after writing: `The overview could not be written.`; load failure: `The overview could not be loaded.` with a `Try again` button; `Sources` heading.
- Poll every 5 s while `writing` (`OVERVIEW_POLL_MS = 5000`, exported).
- Component tests are `*.test.tsx` beside the component with `// @vitest-environment jsdom` on line 1; assert on the DOM.
- No server paths or raw error text on the page.
- `make lint test` passes; `make e2e` passes.

## Review Focus

- Stepping to another photo while a read is in flight: the late answer for the old photo must not be drawn under the new one.
- The panel closed or the page left while polling: no timer keeps asking.
- A 404 on the overview (hidden from visitors meanwhile, photo unpublished): the panel closes and the pill goes; no error text.
- `Esc` order: panel first, then back to the gallery; `O` while typing in a field does nothing.
- An overview with no sources (inline links only, as the real run showed) draws no empty `Sources` section; a citation whose source is missing draws its number as plain text.

---

### Task 1: API types and client

**Files:**
- Modify: `frontend/src/api.ts`, `frontend/src/pages/galleryTestItem.ts`
- Test: `frontend/src/api.test.ts`

**Interfaces — Produces:**
```ts
export type PublicOverview = 'ready' | 'writing' | 'none'
export interface OverviewSpan { text: string; strong?: boolean; em?: boolean; href?: string | null; cite?: number | null }
export interface OverviewBlock { type: 'heading' | 'paragraph' | 'list'; spans: OverviewSpan[]; items: OverviewSpan[][] }
export interface OverviewSource { n: number; url: string; title: string }
export interface GalleryOverview { state: 'ready' | 'writing'; blocks?: OverviewBlock[] | null; sources?: OverviewSource[] | null; written_at?: string | null; model?: string | null }
// GalleryItem gains: overview?: PublicOverview   (absent from an older server = 'none')
api.galleryOverview(id: string): Promise<GalleryOverview>   // GET /api/gallery/{id}/overview
```

- [ ] Step 1: failing test in `api.test.ts`: `api.galleryOverview('img-1')` requests `GET /api/gallery/img-1/overview` and returns the body; follow the file's existing pattern for `galleryImage`.
- [ ] Step 2: run `npx vitest run src/api.test.ts`; Expected: FAIL (not a function).
- [ ] Step 3: add the types and the call; `galleryTestItem` gains `overview: 'none'`.
- [ ] Step 4: run again; Expected: PASS. `npx tsc --noEmit -p .` clean.
- [ ] Step 5: commit `feat: the gallery overview in the API client (#385)`.

### Task 2: `OverviewText`, the drawn structure

**Files:**
- Create: `frontend/src/gallery/OverviewText.tsx`, `frontend/src/gallery/OverviewText.test.tsx`

**Interfaces — Consumes:** Task 1 types. **Produces:**
```tsx
export default function OverviewText(props: { blocks: OverviewBlock[]; sources: OverviewSource[]; writtenAt: string | null }): JSX.Element
```
Markup: `heading` → `<h3>`, `paragraph` → `<p>`, `list` → `<ul><li>`; a span → text, wrapped in `<strong>` / `<em>` as flagged; with an `https://` `href` → `<a target="_blank" rel="noopener noreferrer">`; with `cite` → `<sup><a href=… aria-label="Source {n}">{n}</a></sup>` (plain `<sup>{n}</sup>` when the href is missing or not https). `Sources`: `<h3>Sources</h3><ol>` with one link per source, `value={n}`; omitted when `sources` is empty. Footer `<footer class="overview-foot">` with the two fixed sentences; the date sentence omitted when `writtenAt` is null.

- [ ] Step 1: failing tests:
  - `draws headings, paragraphs and lists as text`
  - `bold and italic spans are strong and em`
  - `a link opens in a new tab with noopener noreferrer`
  - `a span whose href is not https is plain text` (`javascript:alert(1)`, `http://example.org`)
  - `text that looks like HTML is shown as text` (`<img src=x onerror=…>` appears via `getByText`, and `container.querySelector('img')` is null)
  - `a citation is a superscript link to its source; without one it is plain`
  - `sources are listed by number; none means no Sources heading`
  - `the footer says it was written by AI and on which day`
- [ ] Step 2: run `npx vitest run src/gallery/OverviewText.test.tsx`; Expected: FAIL (module missing).
- [ ] Step 3: implement.
- [ ] Step 4: run; Expected: PASS.
- [ ] Step 5: commit `feat: draw an AI overview's structure (#385)`.

### Task 3: `OverviewPanel`, loading and the panel's chrome

**Files:**
- Create: `frontend/src/gallery/OverviewPanel.tsx`, `frontend/src/gallery/OverviewPanel.test.tsx`

**Interfaces — Consumes:** `api.galleryOverview`, `OverviewText`. **Produces:**
```tsx
export const OVERVIEW_POLL_MS = 5000
export default function OverviewPanel(props: {
  of: string                // the image id; a change reloads
  onClose(): void           // the close button
  onGone(): void            // a 404: this reader has no overview (any more)
}): JSX.Element
```
`<aside class="overview-panel" aria-label="AI overview">` holding a header (`<h2 tabIndex={-1}>AI overview</h2>`, close button), a scrolling `<div class="overview-body">`, and inside it one of: nothing yet (`aria-busy`), `OverviewText`, the writing sentence, the failed sentence, or the load-failure sentence with `Try again`. On mount and on each change of `of` the heading takes the focus. Reads are keyed by `of`; an answer for another id is dropped. `writing` → ask again after `OVERVIEW_POLL_MS`; the timer is cleared on unmount and on a change of `of`. A 404 (`ApiError` with status 404) calls `onGone` — unless the last answer was `writing`, in which case it shows the failed sentence (the run failed and left no text). Any other error shows the load-failure sentence. The body's status sentences sit in a `role="status"` paragraph.

- [ ] Step 1: failing tests (mock `../api` as `GalleryImagePage.test.tsx` does; fake timers for polling):
  - `shows the text once it is read, and the heading has the focus`
  - `while it is being written it says so and asks again every 5 s, then shows the text`
  - `a run that fails while it was being written says it could not be written`
  - `a 404 at the first read calls onGone and shows no error`
  - `another failure offers Try again, which reads again`
  - `a late answer for the previous photo is not drawn under the next`
  - `closing (unmount) stops the polling` (advance timers; call count does not grow)
  - `the close button calls onClose`
- [ ] Step 2: run `npx vitest run src/gallery/OverviewPanel.test.tsx`; Expected: FAIL.
- [ ] Step 3: implement.
- [ ] Step 4: run; Expected: PASS.
- [ ] Step 5: commit `feat: the AI overview panel loads, waits and reports (#385)`.

### Task 4: the viewer: pill, keys, stage, stepping

**Files:**
- Modify: `frontend/src/pages/GalleryImagePage.tsx`, `frontend/src/pages/GalleryImagePage.test.tsx`

**Interfaces — Consumes:** `OverviewPanel`, `GalleryItem.overview`.

Behaviour:
- State `overviewOpen` (false at first). `has = (item.overview ?? 'none') !== 'none'`.
- Pill between the Labels switch and Download, only when `has`: `<button type="button" class="viewer-overview" aria-pressed aria-expanded aria-controls="viewer-overview" title="Read the AI overview (O)">` with `<span class="word">AI overview</span><span class="short">AI</span><kbd aria-hidden>O</kbd>`. It is shown even when the zoom viewer failed (reading needs no zoom).
- `o` / `O` toggles when `has` (the existing `isField` guard applies). `Escape` closes the panel when open, else goes back to the list as now.
- Open → `<section class="viewer with-overview">`, `OverviewPanel of={item.id}` rendered after the stage with `id="viewer-overview"`. Close (button, `O`, `Esc`, pill) → focus returns to the pill.
- `onGone` → close, and mark this item's overview as none (`setItem` with `overview: 'none'`) so the pill leaves; focus goes to the Back link.
- Stepping (Previous / Next): the open state is kept; when the new item arrives with no overview the panel closes.
- The panel is outside the idle fade and holds it off while the pointer or focus is inside (reuse the `hold` handlers).

- [ ] Step 1: failing tests:
  - `no pill for a photo without an overview`
  - `the pill opens the panel and is pressed; again closes it and takes the focus back`
  - `O toggles the panel; not while typing in a field; not without an overview`
  - `Esc closes the panel first and goes back to the gallery second`
  - `stepping to a photo with an overview keeps the panel open on that photo` (the panel's `of` follows)
  - `stepping to a photo without one closes the panel`
  - `when the overview is gone the pill leaves and nothing is said`
  - `the section is marked with-overview while open` (the stage's narrowing is CSS)
- [ ] Step 2: run `npx vitest run src/pages/GalleryImagePage.test.tsx`; Expected: the new ones FAIL, the existing pass.
- [ ] Step 3: implement.
- [ ] Step 4: run; Expected: PASS. `npm run lint` clean.
- [ ] Step 5: commit `feat: the gallery viewer opens the AI overview (#385)`.

### Task 5: styles, docs, the whole suite

**Files:**
- Modify: `frontend/src/styles.css`, `docs/SPEC.md` (§ 5.5 viewer, § 7), `docs/superpowers/specs/2026-12-22-ai-overview-design.md` (add "Calls made while building part 5"), `frontend/e2e/viewer.spec.ts` (one assertion)

Styles:
- `.viewer { --overview-w: clamp(340px, 33vw, 480px); }`
- `.viewer.with-overview .viewer-stage, .viewer.with-overview .viewer-bar { right: var(--overview-w); }`; the zoom controls, step-right link and note shift the same way.
- `.overview-panel`: absolute, top/right/bottom 0, width `var(--overview-w)`, `var(--glass)`-family opaque background, left border, column flex; `.overview-body` scrolls (`overflow-y: auto`, `overscroll-behavior: contain`, `touch-action: pan-y`), text at the app's body size with a 65ch max line; links in `var(--accent)`; never fades.
- `@media (max-width: 640px)`: the panel is a sheet: left/right 0, bottom 0, top auto, height 60%, rounded top corners; the stage's `right` returns to 0 and its `bottom` becomes 60%; `.viewer-overview .word` hidden and `.short` shown (the reverse above 640 px); the pill's `kbd` hidden as the Labels one is.
- The pill takes the Labels switch's size and focus ring; pressed state uses the accent as the switch's track does.
- OpenSeadragon follows its container's size by itself and keeps the centre; confirm by hand in Step 3.

- [ ] Step 1: in `viewer.spec.ts`'s first test add, once the viewer is up: `await expect(page.getByRole('button', { name: /AI overview/ })).toHaveCount(0)` (no overview in the e2e data: the bar is unchanged).
- [ ] Step 2: write the styles and the docs. SPEC § 5.5 gains the pill, the panel and sheet, the keys, the focus rule and the polling; the design doc's calls list: the split into 5 and 5b; the pill stays when the zoom viewer failed; a 404 closes silently; the page re-checks `https://` on links.
- [ ] Step 3: `sudo systemctl restart astrocaption-dev`; with the feature on in the dev config, open a photo that has an overview at http://localhost:5173, wide and at phone width, and check: the stage narrows and the photo stays whole and zoomable; the sheet leaves the photo visible above; long text scrolls inside the panel without moving the page. Screenshot both for the hand-off.
- [ ] Step 4: `make lint test` → Expected: clean, all pass. `make e2e` → Expected: all pass (1 skipped).
- [ ] Step 5: commit `feat, docs: the AI overview panel's styles; SPEC § 5.5 (#385)`.
