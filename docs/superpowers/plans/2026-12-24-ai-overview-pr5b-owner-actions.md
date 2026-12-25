# AI overview, part 5b: the owner's actions — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Signed in, the owner can start, retry and regenerate a photo's AI overview from the gallery viewer, and sees each published photo's overview state (with Retry) and the queue's notice on the Images page.

**Architecture:** Frontend only. The backend already serves everything: every `ImageOut` carries `overview` (`{state, failure, waiting}`, null while the feature is off or the image is unpublished), `POST /api/images/{id}/overview` queues one (409 with a sentence), `GET /api/ai/status` carries the account notice. The viewer learns the owner's state from `GET /api/images/{id}` beside the public item; the panel gains an owner strip under the text. Wording lives in one pure module shared by the viewer and the Images page.

**Tech Stack:** React + TypeScript, vitest + Testing Library (jsdom). No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-22-ai-overview-design.md` (sections "The viewer", "The Images page", "API"; "Calls made while building part 5"). SPEC.md § 5.5 and § 8.

## Global Constraints

- No backend change, no new dependency, no new route.
- Tests never call Anthropic; all API calls are mocked (`vi.mock('../api')` in the manner of the existing tests).
- A visitor's viewer is unchanged: no owner request is made and no owner control is drawn unless `owner` is true.
- Nothing starts an overview without the owner pressing a button; Regenerate asks first (`ConfirmInline`).
- A refusal (409) is shown as the server's sentence; any other failure as `Could not ask for the overview: <describeError>`. Never raw exception text.
- Component tests are `*.test.tsx` beside the component, `// @vitest-environment jsdom` on line 1.
- Commits: conventional messages, ending with the two attribution lines of this session; stage by path.

## Review Focus

- An owner request (Write, Retry, Regenerate) pressed twice quickly: one POST, the button disabled while it runs.
- The owner steps to another photo while a request or a poll for the first is in flight: the answer must not land on the second photo.
- The owner's state read fails (network, 404 for a photo deleted meanwhile): the viewer still reads like a visitor's, with no pill for a photo without a text and no error page.
- A photo with a text whose newer job failed or waits: the text stays readable, and the strip says what became of the new one.
- A queued photo that waits on next month's budget: neither the viewer nor the Images page polls for it.

## File Structure

- Create `frontend/src/gallery/overviewOwner.ts` (+ `.test.ts`): pure wording. `overviewLine`, `ownerNote`, `regenerateQuestion`, `moving`.
- Create `frontend/src/gallery/OverviewOwner.tsx` (+ `.test.tsx`): the strip in the panel.
- Modify `frontend/src/api.ts` (+ test): `ImageOverview`, `ImageOut.overview`, `api.requestOverview`.
- Modify `frontend/src/gallery/OverviewPanel.tsx` (+ test): owner props, a 404 that is not "gone" for the owner, the strip.
- Modify `frontend/src/pages/GalleryImagePage.tsx` (+ test), `frontend/src/App.tsx`: `owner` prop, owner state, pill rule, ask, poll.
- Modify `frontend/src/pages/ImagesPage.tsx` (+ test): the card line, Retry, the poll's cue, the notice.
- Modify `frontend/src/styles.css`, `docs/SPEC.md`, the design doc.

---

### Task 1: The client call and the wording

**Files:**
- Modify: `frontend/src/api.ts`, `frontend/src/api.test.ts`
- Create: `frontend/src/gallery/overviewOwner.ts`, `frontend/src/gallery/overviewOwner.test.ts`

**Interfaces — Produces:**

```ts
// api.ts
export interface ImageOverview { state: 'none' | 'queued' | 'writing' | 'ready' | 'failed'; failure: string | null; waiting: string | null }
// ImageOut gains: overview?: ImageOverview | null   (absent from an older server)
// api.requestOverview(id: string): Promise<ImageOut>   POST /api/images/{id}/overview

// overviewOwner.ts
/** Being written, or queued with nothing holding it: worth asking again soon. */
export function moving(o: ImageOverview | null | undefined): boolean
/** The Images card's line, or null (none, ready, absent). */
export function overviewLine(o: ImageOverview | null | undefined): { text: string; failed: boolean } | null
/** The viewer strip's sentence and the one action it offers. */
export function ownerNote(o: ImageOverview, hasText: boolean): { text: string; failed: boolean; action: 'Write the overview' | 'Retry' | 'Regenerate' | null }
export function regenerateQuestion(averageUsd: number | null): string
```

- [ ] **Step 1: Failing tests.** In `api.test.ts`: `requestOverview('a1')` POSTs `/api/images/a1/overview` and returns the body. In `overviewOwner.test.ts`, these exact values:

| input | `overviewLine` |
|---|---|
| `null`, `undefined`, state `none`, state `ready` | `null` |
| `writing` | `{text: 'AI overview: being written…', failed: false}` |
| `queued`, waiting null | `{text: 'AI overview: waiting to be written.', failed: false}` |
| `queued`, waiting `'Waiting for next month's budget.'` | `{text: 'AI overview queued. Waiting for next month's budget.', failed: false}` |
| `failed`, failure `'Claude returned no text.'` | `{text: 'AI overview could not be written: Claude returned no text.', failed: true}` |
| `failed`, failure null | `{text: 'AI overview could not be written.', failed: true}` |

| state, hasText | `ownerNote` text | action |
|---|---|---|
| none, false | `This photo has no AI overview yet.` | `Write the overview` |
| none, true | `` (empty) | `Regenerate` |
| ready, either | `` | `Regenerate` |
| queued (no waiting), false | `Waiting to be written.` | null |
| queued (no waiting), true | `A new overview is waiting to be written.` | null |
| queued, waiting W, false / true | `W` / `A new overview is queued. W` | null |
| writing, false | `` (the panel's own "being written" line says it) | null |
| writing, true | `A new overview is being written.` | null |
| failed F, false | `The overview could not be written: F` | `Retry` |
| failed F, true | `A new overview could not be written: F` | `Retry` |
| failed null | the same sentences ending `written.` with no colon | `Retry` |

`failed` is true only for the failed rows. `moving`: true for `writing` and for `queued` with `waiting` null; false otherwise, and for null/undefined. `regenerateQuestion(0.24)` → `Write this overview again? It costs about $0.24 and replaces this text.`; `regenerateQuestion(null)` → `Write this overview again? It replaces this text and counts towards this month's budget.` (use `usd` from `pages/aiOverviewFormat`).

- [ ] **Step 2:** Run `npx vitest run src/api.test.ts src/gallery/overviewOwner.test.ts`. Expected: FAIL (missing module, missing method).
- [ ] **Step 3:** Implement the type, the client call (`json('POST')`, like `writeAiMissing`) and the four functions.
- [ ] **Step 4:** Run the same command. Expected: PASS. `npx tsc --noEmit -p .` clean.
- [ ] **Step 5:** Commit `feat: the owner's overview request and its wording (#385)`.

### Task 2: The Images page line, Retry and the notice

**Files:** Modify `frontend/src/pages/ImagesPage.tsx`, `frontend/src/pages/ImagesPage.test.tsx`, `frontend/src/styles.css` (only if the line needs a class of its own; prefer reusing `.gallery-copies`).

**Interfaces — Consumes:** `overviewLine`, `moving`, `api.requestOverview`, `api.aiStatus`.

- [ ] **Step 1: Failing tests** (in the file's existing style, with `overview` added to its image fixture helper, default `null`):
  - a published card with `overview: {state: 'writing'}` shows `AI overview: being written…` and no Retry in that line;
  - `failed` with a failure shows `AI overview could not be written: <sentence>` in the error colour (class `error`) with a **Retry** button; pressing it calls `api.requestOverview(id)` once and the list is refreshed;
  - a 409 from that call shows its sentence on the card (the card's existing action error);
  - `ready`, `none` and `null` show no AI line;
  - the poll follows a card whose overview is `moving` (advance the fake timers by `POLL_MS`; `api.image(id)` is called) and does not follow one queued with a `waiting` sentence;
  - with `config.ai_overview_enabled` true and `api.aiStatus` answering `{notice: 'Anthropic refused the Claude API key.'}`, the page shows a notice `AI overviews are paused. Anthropic refused the Claude API key.` with a link **Config** to `/config`; with `notice: null`, or the feature off (then `aiStatus` is not called at all), none;
  - `aiStatus` rejecting leaves the page listing, with no notice.
- [ ] **Step 2:** Run `npx vitest run src/pages/ImagesPage.test.tsx`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement. The line sits directly under the gallery copies line, same markup (`<p className={line.failed ? 'gallery-copies error' : 'gallery-copies meta'}>`), shown only for a published image. Retry goes through the card's `run()`. `followed()` also returns true when `moving(image.overview)`. The notice: state `aiNotice`, read in `refresh` and in `pollBusy` after the config answer when `cfg.ai_overview_enabled` (a rejected read is caught there and leaves the last notice standing; a 401 still takes the page's usual path), drawn as `<div className="notice error" role="status">` beside the gallery notice.
- [ ] **Step 4:** Run the file. Expected: PASS. Then `npm run lint`.
- [ ] **Step 5:** Commit `feat: the Images page says how each AI overview stands (#385)`.

### Task 3: The owner's strip in the panel

**Files:** Create `frontend/src/gallery/OverviewOwner.tsx`, `OverviewOwner.test.tsx`. Modify `frontend/src/gallery/OverviewPanel.tsx`, `OverviewPanel.test.tsx`.

**Interfaces — Produces:**

```tsx
// OverviewOwner.tsx
export default function OverviewOwner(props: {
  state: ImageOverview
  hasText: boolean
  averageUsd: number | null
  /** Asks the server; rejects with the ApiError to show. */
  onAsk(): Promise<void>
}): JSX.Element

// OverviewPanel gains optional props:
//   owner?: { state: ImageOverview; averageUsd: number | null; onAsk(): Promise<void> }
//   fresh?: number   — a change makes the panel read the overview again
```

- [ ] **Step 1: Failing tests, `OverviewOwner.test.tsx`:**
  - none/no text: the sentence and a button **Write the overview**; pressing it calls `onAsk` once; while the promise is pending the button is disabled and a second press does nothing;
  - failed: the sentence in class `error`, button **Retry**, same single-call rule;
  - ready: button **Regenerate**; pressing it calls nothing and shows `ConfirmInline` with `regenerateQuestion(averageUsd)` and confirm label **Regenerate**; Cancel restores the button with no call; confirming calls `onAsk` once;
  - `onAsk` rejecting with `new ApiError(409, 'This month's AI overview budget is spent.')` shows exactly that sentence in a `role="alert"`; rejecting with another error shows `Could not ask for the overview: …`; the next press clears it;
  - queued and writing rows: the sentence, no button;
  - a change of `state` prop (the photo's state moved on) clears an open confirmation and a shown refusal.
- [ ] **Step 2: Failing tests, `OverviewPanel.test.tsx`:**
  - without `owner`, everything is as before (existing tests untouched);
  - with `owner` and `api.galleryOverview` rejecting 404: `onGone` is **not** called, the strip shows `This photo has no AI overview yet.` and **Write the overview**, and the body shows no "could not be written" line;
  - with `owner` and a ready text: the text, then the strip with **Regenerate**;
  - a change of `fresh` reads `api.galleryOverview` again;
  - the strip is outside `.overview-body` (it does not scroll away): it is a `<footer className="overview-owner">` child of the panel.
- [ ] **Step 3:** Run `npx vitest run src/gallery`. Expected: the new tests FAIL.
- [ ] **Step 4:** Implement. In the panel, `hasText` is "the public read for this photo is `ready`". The effect's deps become `[of, tries, fresh]`; a read that begins because `fresh` moved keeps the shown text until the new answer lands (no flash of empty). For the owner a 404 sets the read to "no text" in both cases (`writingOf` or not): the strip's failed sentence says what happened.
- [ ] **Step 5:** Run `npx vitest run src/gallery`. Expected: PASS.
- [ ] **Step 6:** Commit `feat: the owner writes, retries and regenerates an overview from the panel (#385)`.

### Task 4: The viewer knows its owner

**Files:** Modify `frontend/src/pages/GalleryImagePage.tsx`, `GalleryImagePage.test.tsx`, `frontend/src/App.tsx` (`<GalleryImagePage siteTitle={…} owner={health.authenticated} />`).

**Interfaces — Consumes:** `api.image`, `api.config`, `api.requestOverview`, `moving`, the panel's `owner` and `fresh` props.

Behaviour to build:

- `owner` false: no call to `api.image` or `api.config`, ever.
- `owner` true: each time an item lands, read `api.image(item.id)`; keep `mine: { of: string; state: ImageOverview } | null` (null when the payload's `overview` is null or absent, or the read failed). Read `api.config()` once for `ai_usage.average_usd` (a failed read leaves the average null).
- The pill and the panel are available when the public `overview` is not `none`, **or** `mine` is for this photo. `landed` no longer closes the panel for a photo that has `mine`.
- `onAsk`: `api.requestOverview(item.id)`; the answer's `overview` becomes `mine` (only if the photo is still the one asked for); a rejection is passed on to the strip.
- While the panel is open and `moving(mine.state)`: read `api.image(id)` every `OVERVIEW_POLL_MS`; a failed poll is skipped and tried again at the next tick. Whenever `mine.state.state` changes, bump `fresh` and re-read the public item (so the pill, a visitor-facing `ready`, and the panel's text follow).
- `overviewGone` is ignored while `mine` is for this photo.

- [ ] **Step 1: Failing tests** (extend the stand-in for `OverviewPanel` to show `owner?.state.state`, the `fresh` number, and a button "ask" that calls `owner.onAsk()`):
  - visitor (`owner` omitted): `api.image` and `api.config` are never called; a photo with `overview: 'none'` has no pill (existing test still holds);
  - owner, photo with public `none` and `api.image` → `overview: {state: 'none'}`: the pill is shown; opening it renders the panel with owner state `none`;
  - owner, `api.image` → `overview: null` (feature off): no pill; `api.image` rejecting: no pill, no error page;
  - "ask" calls `api.requestOverview(id)` once and the panel then shows state `queued` from the answer;
  - with the panel open and state `queued` (no waiting), after `OVERVIEW_POLL_MS` `api.image` is read again; when it answers `ready`, `fresh` has moved and `api.galleryImage` was read again; with `waiting` set no poll happens; with the panel closed no poll happens;
  - stepping to another photo while `api.requestOverview` is pending: its answer does not become the second photo's state;
  - `Esc`, `O` and stepping behave as before for the owner (one smoke assertion each is enough; the existing tests cover the rest).
- [ ] **Step 2:** Run `npx vitest run src/pages/GalleryImagePage.test.tsx`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** Run the file, then `npm test` and `npm run lint`. Expected: all PASS, lint clean.
- [ ] **Step 5:** Commit `feat: the gallery viewer shows its owner the overview's state and actions (#385)`.

### Task 5: Styles, docs, the whole suite

**Files:** Modify `frontend/src/styles.css`, `docs/SPEC.md` (§ 5.5 viewer bullet; the Images page passage beside the gallery copies line; § 8 only if a route's use changed, which it should not), `docs/superpowers/specs/2026-12-22-ai-overview-design.md` ("Calls made while building part 5b").

- [ ] **Step 1:** Style `.overview-owner`: a non-scrolling footer of the panel, `border-top: 1px solid var(--border)`, padding `0.75rem 1.25rem`, a wrapping flex row (sentence, then the button), `font-size: 0.9rem`, sentence in `var(--muted)` or the error colour; the button and `ConfirmInline` answers at least 44 px high under `(pointer: coarse)`. Empty sentence: no gap before the button.
- [ ] **Step 2:** With the dev unit serving this branch, look at the panel as the owner at 1280×800, 844×390 and 390×844 using the scratch measurement script's route interception (the owner's state answered from a fixture, the dev config untouched, no request to Anthropic): the strip is inside the panel, the text still scrolls, nothing overlaps.
- [ ] **Step 3:** Docs. The design doc's calls to record: the queued-with-reason card line reads "AI overview queued. <sentence>" (the design's example wording was built from one sentence only); Write the overview and Retry act at once, only Regenerate asks; the owner's state comes from `GET /api/images/{id}`; a photo that waits on a reason is not polled; the notice on the Images page links to Config.
- [ ] **Step 4:** `make lint test` and `make e2e`. Expected: lint clean; backend unchanged and passing; frontend passing; e2e 35 passed, 1 skipped.
- [ ] **Step 5:** Commit `feat, docs: the owner's overview strip styles; SPEC § 5.5 (#385)`.

## Not in this plan

Browser tests with real overview texts and the fake Anthropic server (part 6). A real-money run: none is needed; the owner's smoke test on `make dev` exercises the real routes, and pressing Write, Retry or Regenerate there spends the owner's money by their own choice.
