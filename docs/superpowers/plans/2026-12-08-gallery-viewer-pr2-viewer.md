# Gallery viewer, PR 2: the viewer — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/gallery/:id` becomes an immersive, zoomable viewer over the tiles PR 1 serves, with a Labels switch in place of hover.

**Architecture:** Frontend only. OpenSeadragon is wrapped in one lazily loaded component, `ZoomViewer`, that stacks the unlabelled picture under the annotated one and exposes zoom commands through a ref. `GalleryImagePage` owns every control as a React button, the keys, the idle fade and the reload after a failed tile. `App` only tags `<main>` so CSS can put the site header away on this route.

**Tech Stack:** React 19, TypeScript strict, react-router, OpenSeadragon 6.1.1 (BSD-3-Clause, the one new dependency, approved by the owner), vitest + Testing Library (jsdom), Playwright.

**Spec:** `docs/superpowers/specs/2026-12-08-gallery-viewer-design.md`, section "Viewer (frontend)". SPEC § 5.5 (Publish), Later milestone, issue #303.

## Global Constraints

- No backend change. The public API is as PR 1 left it: `GalleryItem.zoom = { annotated: TileSet | null, plain: TileSet | null }`, `TileSet = { width, height, tile_size, levels, url }`, `url` holding literal `{level}`, `{col}`, `{row}`; our level 0 is full size.
- No Previous / Next, no "n of N" (PR 3). `zoom.plain` is always `null` until PR 4 but the viewer already accepts it.
- The only new dependency is `openseadragon@^6.1.1`. Its typings ship in the package (`export =`).
- OpenSeadragon must not be in the bundle the list pages load: it is reached only through `React.lazy`/dynamic import.
- Every control is a real `<button>` or `<a>` with an accessible name, at least 44 px high on touch, reachable by keyboard. Controls fade after 2600 ms idle; never while focus is inside one.
- Zoom never goes past the picture's own pixels (`maxZoomPixelRatio: 1`) nor below "fits the window".
- The page does not scroll on this route and is `100dvh` high; the stage has `touch-action: none`.
- Component tests are `*.test.tsx` beside the component with `// @vitest-environment jsdom` on line 1; assert on the DOM, never on internals.
- The parity spec and the editor are untouched. `make lint test`, `make e2e` and `make build` (< 400 MB) pass before the PR.
- Copy: "This image is not published." and "Back to the gallery" stay word for word.

## Review Focus

1. A keyboard user tabbing through the controls after the idle delay: the controls must be visible whenever one of them has focus.
2. An item whose `zoom.annotated` is `null` (tiles not cut yet): the viewer still opens on the two 2048 px previews, zooms to their pixels and the Labels switch works.
3. A tile that answers 404 after a re-export: one re-read of the item, no request loop when the item comes back unchanged or the read fails.
4. Leaving the page, or going from one `/gallery/:id` to another: the OpenSeadragon viewer is destroyed, and `L`, `Esc`, `0`, `1` no longer act on the gallery list.
5. `Ctrl`/`Cmd` + `+`/`−`/`0` (browser zoom) and keys typed into a form field are left to the browser.

---

### Task 1: The dependency and its licence

**Files:**
- Modify: `frontend/package.json`, `frontend/package-lock.json` (`npm --prefix frontend install openseadragon@^6.1.1`)
- Create: `frontend/public/licenses/openseadragon.txt` (the package's `LICENSE.txt`, byte for byte)
- Test: `frontend/src/gallery/licence.test.ts`

**Interfaces:**
- Produces: the `openseadragon` module; `/licenses/openseadragon.txt` in the built frontend.

- [ ] **Step 1: Write the failing test** — `licence.test.ts` (node environment): reads `public/licenses/openseadragon.txt` and `node_modules/openseadragon/LICENSE.txt` and asserts they are equal and non-empty. Name: `ships OpenSeadragon's licence text unchanged`.
- [ ] **Step 2: Run** `npm --prefix frontend test -- licence` — Expected: FAIL (no such file).
- [ ] **Step 3: Install and copy.** Stop nothing by hand: after the install run `make install FORCE=1` so the dev unit restarts on the new lockfile.
- [ ] **Step 4: Run** the test — Expected: PASS. `npm --prefix frontend audit --omit=dev` — Expected: no new advisories.
- [ ] **Step 5: Commit** `chore: add OpenSeadragon for the gallery viewer (#303)` (package.json, lockfile, licence, test).

### Task 2: Tile-source helpers

**Files:**
- Create: `frontend/src/gallery/tileSource.ts`
- Test: `frontend/src/gallery/tileSource.test.ts`

**Interfaces:**
- Produces:
  - `interface Picture { preview: string; tiles: TileSet | null }`
  - `interface Layer { source: { type: 'image'; url: string } | PyramidSource; annotated: boolean }`
  - `interface PyramidSource { width: number; height: number; tileSize: number; minLevel: 0; maxLevel: number; getTileUrl(level: number, x: number, y: number): string }`
  - `pyramidSource(set: TileSet): PyramidSource`
  - `layers(plain: Picture, annotated: Picture): Layer[]` — bottom to top: plain preview, plain tiles (if any), annotated preview, annotated tiles (if any)
  - `zoomLabel(share: number): string` — share of own pixels as text

- [ ] **Step 1: Write the failing tests**
  - `pyramidSource` of `{width: 3000, height: 2250, tile_size: 512, levels: 4, url: '/t/{level}/{col}_{row}?v=1'}` has `maxLevel 3`, `tileSize 512`; `getTileUrl(3, 5, 4) === '/t/0/5_4?v=1'` and `getTileUrl(0, 0, 0) === '/t/3/0_0?v=1'` (OpenSeadragon's deepest level is our level 0).
  - `layers` with both tile sets `null` gives two image layers, `annotated` flags `[false, true]`; with only annotated tiles gives three, flags `[false, true, true]`, the last a pyramid; with both gives four, flags `[false, false, true, true]`.
  - `zoomLabel(0.0704) === '7.0%'`, `zoomLabel(0.125) === '13%'`, `zoomLabel(1) === '100%'`, `zoomLabel(0.9996) === '100%'`.
- [ ] **Step 2: Run** `npm --prefix frontend test -- tileSource` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the three functions. One decimal below 10 %, whole numbers from there.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat: tile-source helpers for the gallery viewer (#303)`.

### Task 3: `ZoomViewer`

**Files:**
- Create: `frontend/src/gallery/ZoomViewer.tsx` (default export, so `React.lazy` can take it)
- Test: `frontend/src/gallery/ZoomViewer.test.tsx`

**Interfaces:**
- Consumes: `layers`, `Picture` from Task 2.
- Produces:
  - `interface ZoomState { share: number; atMin: boolean; atMax: boolean }` — `share` is screen pixels per pixel of the topmost layer
  - `interface ZoomViewerHandle { zoomIn(): void; zoomOut(): void; fit(): void; actual(): void }`
  - `interface ZoomViewerProps { plain: Picture; annotated: Picture; labels: boolean; onZoom(state: ZoomState): void; onTileError(): void; ref?: Ref<ZoomViewerHandle> }`
  - The stage element carries `data-testid="zoom-stage"`.

Behaviour the signature does not settle:
- One OpenSeadragon viewer per mount, created with `showNavigationControl: false, maxZoomPixelRatio: 1, minZoomImageRatio: 1, visibilityRatio: 1, constrainDuringPan: true, zoomPerScroll: 1.35, gestureSettingsMouse: { clickToZoom: false, dblClickToZoom: true }, gestureSettingsTouch: { dblClickToZoom: true, flickEnabled: true }, crossOriginPolicy: false`. Its own keys are switched off (`canvas-key` → `preventDefaultAction = true`).
- When `plain`/`annotated` change (by value: preview URLs and tile URLs), `viewer.open(...)` with the new layers; on `open`, fit immediately and apply `labels` without a fade.
- `labels` sets the opacity of every `annotated` layer: a 160 ms fade, or at once under `prefers-reduced-motion: reduce`.
- `onZoom` fires on `open`, `animation` and `resize`; `zoomIn`/`zoomOut` step by 1.6 within the constraints; `fit` goes home; `actual` goes to the maximum zoom.
- `tile-load-failed` calls `onTileError`.
- Unmount destroys the viewer and cancels a running fade.

- [ ] **Step 1: Write the failing tests** with `vi.mock('openseadragon')` returning a fake that records `open`, handlers, `destroy` and each world item's `setOpacity`:
  - `opens the plain preview under the annotated preview and tiles` — `open` got three entries in that order.
  - `hides the annotated layers when labels go off and shows them again` — after re-render with `labels={false}` the two annotated items end at opacity 0 and the plain one was never touched; back to 1 with `labels`.
  - `reports a failed tile` — firing the fake's `tile-load-failed` calls `onTileError` once.
  - `destroys the viewer on unmount`.
  - `reopens when the tile address changes` — a new `annotated.tiles.url` causes a second `open`; an unchanged re-render does not.
- [ ] **Step 2: Run** `npm --prefix frontend test -- ZoomViewer` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `ZoomViewer`.
- [ ] **Step 4: Run** — Expected: PASS; `npm --prefix frontend run lint` and `tsc --noEmit` clean.
- [ ] **Step 5: Commit** `feat: ZoomViewer, the OpenSeadragon wrapper (#303)`.

### Task 4: The page, its controls and the immersive shell

**Files:**
- Create: `frontend/src/gallery/useIdle.ts`, `frontend/src/pages/GalleryImagePage.test.tsx`
- Modify: `frontend/src/pages/GalleryImagePage.tsx` (rewrite), `frontend/src/pages/GalleryPage.test.tsx` (its `GalleryImagePage` block moves to the new file), `frontend/src/App.tsx:129` (`viewer-main` on `/gallery/` + id), `frontend/src/styles.css` (replace the `.gallery-view` rules)

**Interfaces:**
- Consumes: `ZoomViewer` (lazy), `ZoomState`, `ZoomViewerHandle`, `zoomLabel`.
- Produces: `useIdle(ms: number): { idle: boolean }` — true after `ms` without `pointermove`, `pointerdown`, `wheel` or `keydown` on the document.

Markup the tests rely on: `<section class="viewer">` with class `idle` while idle; a bar holding the link "Back to the gallery" (visible text "Gallery"), `<h2>` title, `<time>`, a button named "Labels" with `aria-pressed`, a link named `Download annotated image (W × H)`; a group named "Zoom" with buttons "Zoom out", "Zoom in", "Fit" and "100%" and the readout; a `role="status"` note.

- [ ] **Step 1: Write the failing tests** (`vi.mock('../gallery/ZoomViewer')` with a stand-in that renders its props as data attributes, exposes a spy handle and lets the test call `onZoom`/`onTileError`):
  - the three existing tests, moved: document title; download link `Download annotated image (3000 × 2000)` with `export_url`; "This image is not published." with the back link.
  - `passes the previews and tile sets to the viewer` — `zoom.annotated` set and `zoom.plain` null arrive as given.
  - `the Labels switch and the L key turn the labels off and on` — `aria-pressed` flips, the stand-in sees `labels=false`, the note reads "Labels off".
  - `+, −, 0 and 1 drive the viewer, and so do the buttons`.
  - `shows the zoom the viewer reports and disables the step it cannot take` — `onZoom({share: 1, atMin: false, atMax: true})` → readout "100%", "Zoom in" disabled.
  - `Escape goes back to the gallery`.
  - `leaves Ctrl + 0 and keys typed in a field to the browser`.
  - `fades the controls after 2.6 s idle and brings them back on a pointer move` (fake timers) and `keeps the controls while one of them has focus`.
  - `reads the item again when a tile fails, once` — two `onTileError` calls inside 5 s cause one more `api.galleryImage` call; a new tile URL reaches the stand-in.
  - `removes its key handler on leaving` — after unmount, `L` does nothing (no throw, spy not called).
- [ ] **Step 2: Run** `npm --prefix frontend test -- GalleryImagePage` — Expected: FAIL.
- [ ] **Step 3: Implement** `useIdle`, the page, the `viewer-main` class and the CSS. Take the look from the approved mock-up (`frontend/public/mock/viewer.html`, floating + immersive variant): bar on a top gradient, pill switch and download, zoom pill bottom right, the phone block at ≤ 640 px. Header hidden and body pinned with the same `:has(main.viewer-main)` pattern the editor uses (`styles.css:188`, `:229`). `.viewer:focus-within` and a hovered control cancel the fade in CSS; the hook only supplies the timer.
- [ ] **Step 4: Run** `make lint test` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: the gallery image page is a zoomable viewer (#303)`.

### Task 5: Browser test, documents, mock-up removal

**Files:**
- Create: `frontend/e2e/viewer.spec.ts`
- Modify: `frontend/e2e/gallery.spec.ts:78-98` and `frontend/e2e/screenshots.spec.ts:54-62` (the page no longer has a `.gallery-card`), `docs/SPEC.md` § 5.5, `docs/INSTALL.md`, `docs/ARCHITECTURE.md`
- Delete: `frontend/public/mock/` (untracked)

- [ ] **Step 1: Write the failing spec** `viewer.spec.ts`: upload and solve the fixture as `gallery.spec.ts` does, export, publish, poll `GET /api/gallery/:id` until `zoom.annotated` is set; then as a logged-out visitor open `/gallery/:id` and assert: the site header is hidden; `[data-testid=zoom-stage] canvas` is visible; the page has no vertical scroll; a request to `/tiles/annotated/` was made; pressing `1` leads to a request for level `0` and the readout "100%" with "Zoom in" disabled; `0` brings "Zoom out" to disabled; `L` sets the switch's `aria-pressed` to `false`; `Escape` lands on `/gallery`. Unpublish in `finally`.
- [ ] **Step 2: Run** `make e2e` — Expected: `viewer.spec.ts` passes; `gallery.spec.ts` and `screenshots.spec.ts` fail where they look for the old page.
- [ ] **Step 3: Update the two specs** to the new page (download link by its accessible name; the screenshot waits for the canvas and a loaded tile, labels on).
- [ ] **Step 4: Documents.** SPEC § 5.5: the full-size view paragraph becomes the viewer (immersive, controls, keys, Labels switch, zoom to the annotated picture's own pixels, the unlabelled picture at preview size for now). INSTALL: the OpenSeadragon notice and where its licence is served. ARCHITECTURE: `frontend/src/gallery/`. Regenerate the README screenshot with `make screenshots` only if `gallery-image.png` is referenced.
- [ ] **Step 5: Run** `make lint test`, `make e2e`, `make build` and `docker image ls` — Expected: all pass, image < 400 MB; the list pages' chunk does not contain `openseadragon` (`grep -l OpenSeadragon backend/static/assets/*.js` names only the lazy chunk).
- [ ] **Step 6: Delete the mock-up folder, commit** `test: browser coverage and docs for the gallery viewer (#303)`.

Then the review ritual (`/code-review high`, silent-failure pass, `/simplify`), the owner's smoke test on :5173, and the PR (`Refs #303`).
