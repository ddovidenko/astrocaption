# AI overview, part 4 of 6: the config page panel — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner switches the AI overview on, saves a Claude key, picks a model, sets web search, visibility and the monthly budget, sees what it has cost, and writes the missing overviews, all from the config page.

**Architecture:** Frontend only. The six settings join the page's one form and one Save (`ConfigForm`, `buildUpdate`, `CONFIG_PANELS`). A new component, `AiOverviewPanel`, draws the panel and loads its own read-only side data (model list, the queue's notice, how many photos lack an overview). Writing all the missing ones is an action of its own, like Remove key, and is not part of Save.

**Tech Stack:** React + TypeScript, vitest + Testing Library, Playwright. No backend change; no new dependency.

**Spec:** `docs/superpowers/specs/2026-12-22-ai-overview-design.md`, "The config page", "Settings", "API". SPEC.md § 8 (config, `/ai/*` routes), § 5 (config page). Milestone: Later (post-v1), issue #385.

## Global Constraints

- The Claude key is write-only: the page shows only `anthropic_api_key_set`. A field pinned by the environment (`locked` holds `anthropic_api_key`) is shown as set, with the variable's name, and is never sent.
- The page never saves on its own (#348): every setting goes through Save and the unsaved-changes bar, which names the panel "AI overview". Remove key and Write all are immediate actions that leave unsaved edits elsewhere alone.
- No browser dialogs: confirmation is `ConfirmInline` (SPEC § 5.2).
- Failures are plain sentences from the API (`ApiError` message via the page's `pageError`); never a status code or raw text.
- Copy is fixed English; dates through `dayLabel`; money as `$1.20` (two decimals).
- Budget bounds 0–1000 (`MIN_AI_BUDGET_USD`, `MAX_AI_BUDGET_USD`); a model id is what the server accepts (`[a-z0-9][a-z0-9.-]{0,99}`), and the page only ever sends an id the list or the saved config gave it.
- Component tests: `*.test.tsx` beside the component, `// @vitest-environment jsdom` on line 1, assertions on the DOM.
- Tests never call Anthropic. The browser test runs with no key saved.
- UI polish bar: 680 px column, `.field` rhythm, no cramped rows (memory: feedback-ui-polish).

## Review Focus

- A saved model the key's list no longer offers (retired, or the list failed to load): the select still shows it, selected, and Save does not change it.
- The model list fails (no key, key refused, network): the rest of the panel works and can be saved; the reason is shown once, as a note at the select.
- An edit to another panel is pending while Write all or Remove key runs: those edits survive.
- Write all pressed twice, or while a save is in flight: one request.
- The chosen model cannot search the web (`web_search: false`): the switch says so and is not silently ignored.

---

### Task 1: The settings in the form model

**Files:**
- Modify: `frontend/src/api.ts` (`ConfigUpdate`; new types and client calls)
- Modify: `frontend/src/pages/configForm.ts`
- Test: `frontend/src/pages/configForm.test.ts`, `frontend/src/api.test.ts` (only if it pins the client's method list)

**Interfaces:**
- Produces, in `api.ts`:
  - `ConfigUpdate` gains `anthropic_api_key?: string | null`, `ai_overview_enabled?: boolean`, `ai_overview_model?: string`, `ai_overview_web_search?: boolean`, `ai_overview_signed_in_only?: boolean`, `ai_overview_monthly_budget_usd?: number`.
  - `interface AiModelOut { id: string; name: string; web_search: boolean; input_usd_per_mtok: number | null; output_usd_per_mtok: number | null }`
  - `interface AiMissingOut { count: number; estimated_usd: number }`
  - `api.aiModels(): Promise<AiModelOut[]>` (`GET /api/ai/models`), `api.aiMissing(): Promise<AiMissingOut>` (`GET /api/ai/missing`), `api.writeAiMissing(): Promise<{ queued: number }>` (`POST /api/ai/missing`), `api.aiStatus(): Promise<{ notice: string | null }>` (`GET /api/ai/status`).
- Produces, in `configForm.ts`:
  - `ConfigForm` gains `aiEnabled: boolean`, `aiKey: string`, `aiModel: string`, `aiWebSearch: boolean`, `aiSignedInOnly: boolean`, `aiBudget: string`.
  - `CONFIG_PANELS = ['Site', 'Watermark', 'Catalogues', 'AI overview', 'Solver', 'Default labels']`; the six fields map to `'AI overview'` in `FIELD_PANEL`.
  - `export const MIN_AI_BUDGET_USD = 0`, `MAX_AI_BUDGET_USD = 1000`.

- [ ] **Step 1: failing tests** in `configForm.test.ts` (extend its config fixtures with the form's six new fields):
  - `buildUpdate` sends each of the five non-key settings only when it differs from the saved value; nothing when equal.
  - `aiBudget: ''` sends nothing; `'5'` against a saved `5` sends nothing; `'7.5'` sends `7.5`; `'0'` sends `0`.
  - `aiKey: '  sk-x  '` sends `anthropic_api_key: 'sk-x'`; blank sends nothing; with `locked: ['anthropic_api_key']` a typed key is not sent.
  - `changedPanels({ ai_overview_enabled: true, nova_api_key: 'k' })` is `['AI overview', 'Solver']`.
- [ ] **Step 2:** `npm --prefix frontend test -- configForm` → the new tests fail (type errors count).
- [ ] **Step 3:** implement as the Interfaces block says. None of the five non-key settings has an environment lock, so no `locked()` check for them.
- [ ] **Step 4:** `npm --prefix frontend test -- configForm` → pass; `npm --prefix frontend run lint` → clean (the page's `form` object will not type-check until Task 4: add the six fields there with fixed placeholder state in this task so the tree compiles, and say so in the commit).
- [ ] **Step 5:** commit `feat: the AI overview settings in the config form model (#385)`.

### Task 2: The panel's fields

**Files:**
- Create: `frontend/src/pages/AiOverviewPanel.tsx`
- Create: `frontend/src/pages/aiOverviewFormat.ts` (pure helpers)
- Test: `frontend/src/pages/AiOverviewPanel.test.tsx`, `frontend/src/pages/aiOverviewFormat.test.ts`
- Modify: `frontend/src/styles.css` (only what the panel needs beyond `.field`, `.status-line`, `.row2-action`)

**Interfaces:**
- Produces, in `aiOverviewFormat.ts`:
  - `usd(amount: number): string` → `"$1.20"`.
  - `modelPrice(model: AiModelOut): string` → `"$2 in / $10 out per million tokens"` (whole dollars without decimals, others with two), or `"price unknown"` when either price is null.
  - `usageLine(usage: ConfigOut['ai_usage'], budgetUsd: number): string` → `"This month: $1.20 of $5.00, 4 overviews, about $0.30 each."`; with none written: `"This month: $0.00 of $5.00, no overviews yet."`; `"1 overview"` singular.
  - `missingLine(missing: AiMissingOut): string` → `"7 published photos have no overview. Writing them will cost about $2.00."`; singular for 1.
- Produces, `AiOverviewPanel` (default export), props:
  ```ts
  {
    config: ConfigOut
    values: { enabled: boolean; key: string; model: string; webSearch: boolean; signedInOnly: boolean; budget: string }
    onChange: <K extends keyof Values>(field: K, value: Values[K]) => void
    busy: boolean
    onRemoveKey: () => void
    keyFieldRef: React.Ref<HTMLInputElement>
    removeButtonRef: React.Ref<HTMLButtonElement>
  }
  ```
  It renders `<section className="panel"><h2>AI overview</h2>…`, in this order: the queue notice (Task 3), the on/off checkbox "Write an AI overview for published photos", the key status line and field (as the Solver panel's: "Claude API key set / not set", "Key" / "Replace key", placeholder "Paste a key from the Claude Console", "Remove key" when set, the locked note when pinned), Model (Task 3), the Web search checkbox, the signed-in-only checkbox labelled "Show overviews to the owner only", Monthly budget (number, `min 0`, `max 1000`, `step 0.01`, required), the usage line and "Prices as of 22 Dec 2026.", and the closing note.
- Fixed copy:
  - On/off note: `Turning this on sends each published photo's annotated preview and its label list to Anthropic.` With the switch on and no key set or typed: `It stays off until a key is saved.`
  - Web search note: `Up to 4 searches on trusted sites, $0.04, plus the cost of what Claude reads. In our trial this raised the cost of an overview from about $0.03 to about $0.28 with Sonnet 5.6.`
  - Owner-only note: `Visitors see no AI overview; they are still written, for you.`
  - Budget note: `Nothing new is written once the month's cost reaches this. 0 writes nothing.`

- [ ] **Step 1: failing tests** — `aiOverviewFormat.test.ts` for each helper's cases above; `AiOverviewPanel.test.tsx`:
  - each control shows its value and reports an edit through `onChange` with its field name;
  - key set → "Claude API key set", "Replace key", a Remove key button that calls `onRemoveKey`; not set → no button;
  - `locked: ['anthropic_api_key']`, `locked_by: { anthropic_api_key: 'ANTHROPIC_API_KEY' }` → no key field, "Set by ANTHROPIC_API_KEY";
  - enabled with no key → "It stays off until a key is saved."; gone once a key is typed;
  - the usage line and "Prices as of 22 Dec 2026." from the fixture.
- [ ] **Step 2:** run → fail.
- [ ] **Step 3:** implement. The side data of Task 3 and 4 is not loaded yet: Model shows the saved id as its one option.
- [ ] **Step 4:** run both test files → pass; lint clean.
- [ ] **Step 5:** commit `feat: the AI overview panel's fields (#385)`.

### Task 3: The model list and the queue's notice

**Files:**
- Modify: `frontend/src/pages/AiOverviewPanel.tsx`
- Test: `frontend/src/pages/AiOverviewPanel.test.tsx`

**Interfaces:**
- Consumes: `api.aiModels`, `api.aiStatus`, `modelPrice`.
- Behaviour:
  - When `config.anthropic_api_key_set`, the panel loads `api.aiModels()` on mount and again whenever `config` changes identity (a save or a key removal). Not loaded without a key.
  - Options: each listed model as `"{name} · {modelPrice}"`, value its id, in the order given. If `values.model` is not among them, a first option `"{id} (not in your key's list)"` keeps it selected.
  - While loading, or with no key, or after a failed load: the select holds the current id alone. A failed load shows the API's sentence in a `.field-note` under the select; with no key the note is `The model list appears once a key is saved.`
  - If the selected model is listed with `web_search: false`: under the Web search switch, `This model cannot search the web; overviews will be written without it.` (the switch stays as it is).
  - `api.aiStatus()` is loaded the same way (mount and config change), whatever the key state; a non-null `notice` is shown at the top of the panel as `<p className="error" role="status">`. A failed status load shows nothing.
  - A response that arrives after the component unmounted or after a newer load began is ignored.

- [ ] **Step 1: failing tests:** the option texts for a two-model list (one with null prices); a saved model missing from the list stays selected and is labelled; no key → no `aiModels` call and the note; a rejected `aiModels` (`new ApiError(409, 'Anthropic refused the Claude API key.')`) → that sentence, and the select still holds the saved id; `web_search: false` → the note; a notice is shown; a new `config` object triggers a second load; a stale first response does not overwrite the second.
- [ ] **Step 2:** run → fail. **Step 3:** implement. **Step 4:** run → pass; lint clean.
- [ ] **Step 5:** commit `feat: the AI overview panel lists the key's models and the queue's notice (#385)`.

### Task 4: Write all, and the panel on the page

**Files:**
- Modify: `frontend/src/pages/AiOverviewPanel.tsx`, `frontend/src/pages/ConfigPage.tsx`
- Test: `frontend/src/pages/AiOverviewPanel.test.tsx`, `frontend/src/pages/ConfigPage.test.tsx`

**Interfaces:**
- Consumes: `api.aiMissing`, `api.writeAiMissing`, `missingLine`, `ConfirmInline`.
- Write all, inside the panel:
  - Loaded (mount and config change) only when the saved config has the feature on and a key set. Shown only when `count > 0`: `missingLine`, and a secondary button `Write overviews for all published photos`.
  - The button opens `ConfirmInline` (question: `Write {n} overviews for about {usd}?`, confirm label `Write them`). Confirm → one `api.writeAiMissing()`; while it runs the confirm is disabled. Then `Queued {n}. They are written one at a time; the Images page shows each as it lands.` (as `role="status"`), and the count is loaded again. A refusal shows the API's sentence in place of that line.
  - Under the button, always: `Those the budget does not reach this month wait for the next.`
  - Disabled while `busy` (a save is in flight).
- On the page (`ConfigPage.tsx`):
  - Six pieces of state, set in `adopt` (key to `''`, budget to `String(fresh.ai_overview_monthly_budget_usd)`), part of `form`, edited through the page's `edit` so the bar's "Saved." and error clear as for any field.
  - The panel sits between Catalogues and Solver.
  - `removeKey` takes which key: `removeKey('nova_api_key' | 'anthropic_api_key')`, sends `{ [field]: null }`, clears that key's typed value, and hands the focus on as #360 does, with a second pair of refs for the Claude key. "Key removed." is the notice for both.

- [ ] **Step 1: failing tests** — panel: no `aiMissing` call while the feature is off or keyless; count 0 → no button; count 7 → the line; confirm → one POST even when clicked twice, then the "Queued 7." line and a second `aiMissing` call; a 409 → its sentence; Cancel → no POST. Page: the panel's heading comes after Catalogues and before Solver; ticking the on/off box makes the bar name "AI overview" and Save sends `{ ai_overview_enabled: true }` alone; Discard puts it back; Remove key in the AI panel sends `{ anthropic_api_key: null }` and keeps a pending Site edit on the page; the existing nova Remove key tests still pass unchanged.
- [ ] **Step 2:** run → fail. **Step 3:** implement. 
- [ ] **Step 4:** `npm --prefix frontend test` (whole suite) → pass; `make lint` → clean.
- [ ] **Step 5:** commit `feat: the AI overview panel on the config page, with Write all (#385)`.

### Task 5: Browser test, docs, and the hand-off

**Files:**
- Create: `frontend/e2e/ai-config.spec.ts`
- Modify: `docs/SPEC.md` (§ 5's config page text and § 8's note on what the page calls), `docs/INSTALL.md` (the AI section: where the settings are now set), `docs/superpowers/specs/2026-12-22-ai-overview-design.md` (a short "Calls made while building part 4" list)

- [ ] **Step 1:** `ai-config.spec.ts`, signed in, no key saved: the panel is there between Catalogues and Solver; the model select holds `claude-sonnet-5-6` and the "once a key is saved" note; set the budget to 7.5 → the bar names "AI overview"; Save → "Saved."; reload → 7.5; put it back to 5 through the API in `finally` (as `catalogues.spec.ts` does with `putBack`). No overview is ever queued: the feature stays off.
- [ ] **Step 2:** `make e2e` → all pass (expected: 35 passed, 1 skipped).
- [ ] **Step 3:** docs. `make lint test` → clean and green.
- [ ] **Step 4:** commit `test, docs: the AI overview config panel (#385)`.
- [ ] **Step 5:** stop for the owner's smoke test on :5173 (restart `astrocaption-dev` first). Steps, in plain words, cover: the panel's look at desktop and phone width; a setting saved and discarded; with the owner's own key pasted, the model list with prices; Remove key. Writing real overviews from the dev page spends the owner's money and is their choice to try; say so.

## Calls this plan makes (for the owner to check)

- "Signed-in only" is worded `Show overviews to the owner only`, since the app has one account.
- Write all appears only once the feature is on and saved with a key, so its cost line reflects saved settings.
- A model that cannot search the web gets a note; the switch is not forced off.
- The model list is fetched on each visit and after each save; it is not cached.
- No change to the Images page or the viewer here: the queue's notice on the Images page comes with part 5.
