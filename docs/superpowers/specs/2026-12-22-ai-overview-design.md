# AI overview of a published photo (#385)

Extends SPEC § 5.5 (the gallery viewer), § 7 (data model, config) and § 8 (API). Milestone: Later
(post-v1). Follow-up for search engines: #391.

## Intent

A visitor looking at a published photo sees labels, but nothing says what the labelled things
are. An enthusiast, or someone who might become one, should be able to press one control in
the viewer and read a short, accurate account of what is in the frame: every labelled object,
related ones told together, with links to good sources for reading on. The owner wants the
same for their own photos.

Claude writes the text. The owner pays for it through their own Claude API key, so what it
costs must be visible, bounded by a monthly budget, and never spendable by a visitor beyond
what the owner allowed.

## Goals

- An **AI overview** control in the viewer's bar opens a side panel with the overview of that
  photo; on a phone, a sheet from the bottom.
- The overview covers every enabled label, groups what belongs together, links to trusted
  sources (links open in a new tab) and carries a notice that AI wrote it and it may be wrong.
- No chat. One stored text per photo.
- Written once and kept: at publish, in the background. The owner can regenerate it.
- Config: the Claude API key, the model, a web search switch, a "signed-in only" switch, and a
  monthly budget in dollars (default 5). Prices and the month's real spend are shown.
- The overview is stored on the server as text, so #391 can serve it to crawlers.

## Non-goals

- Serving the overview to search engines (#391).
- A conversation, follow-up questions, or per-visitor answers.
- Overviews for unpublished photos, or in the editor.
- An owner-editable prompt or an owner-editable list of trusted sites (the list ships with the
  app; see "Left to the builder").
- Providers other than Anthropic's first-party API.
- Translating the overview. It is written in English.

## Anti-goals

- A visitor, a crawler or a bug spends the owner's money without a bound the owner set.
- The API key, or any text Anthropic's API returned as an error, reaches a page, an API
  response or a log line.
- Model output reaches a visitor's browser as HTML.
- A link in an overview leads somewhere the model made up.

## Constraints

- CLAUDE.md hard rules: secrets only in `data/config.json` and env; public routes read-only;
  no server paths or raw exception text in responses; one container, no
  sidecars; image under 400 MB.
- Tests never call Anthropic, as they never call nova.
- `anthropic` (the official Python SDK) is a new backend dependency, approved by the owner on
  2026-12-22. It goes in `backend/pyproject.toml` and the pins are refreshed with `make lock`.
- The docs require that web search citations be shown with the text when API output is
  displayed to end users.

## What the trial showed (2026-12-22)

Twenty-two real runs on three of the owner's published photos (M 45, the M 16/M 17 field, the
Veil), costing $5.08 in all. Input: the 2048 px annotated preview, the enabled labels with
their catalogue names and rough position in the frame, and the field centre and size.
Effort `medium`, `max_tokens` 16000, streamed.

| Model | Search off | Search on, open web, 8 searches | Search on, trusted sites, 4 searches |
|---|---|---|---|
| Haiku 5.5 | ~$0.002, 10–11 s | $0.04–0.09, 24–28 s; 2 of 3 runs wrote "search unavailable" and no links | not run |
| Sonnet 5.6 | ~$0.03, 13–15 s | $0.26–0.52, 29–33 s | $0.23–0.35 (mean $0.28), 28–127 s |
| Opus 5.6 | $0.05–0.07, 15–20 s | $0.25–1.43, 27–270 s | not run |

- With search, the cost is the search results read as input (75,000–300,000 tokens), not the
  $0.01 per search.
- Without search every link was an English Wikipedia article and every one resolved.
- With open search the links included hobby and commercial sites; with the trusted-site list
  they were Wikipedia, NASA and ESA/Hubble only, but two of three overviews had few links.
- Wikipedia URLs contain parentheses (`…/wiki/Maia_(star)`), which a naive Markdown link
  pattern cuts short.
- All overviews were 460–640 words and used the label list as given.

## Approaches considered

1. **The official `anthropic` SDK, driven by a background worker (chosen).** The SDK does
   streaming, retries and the pause-and-resume of long search turns. A worker modelled on
   `TileWorker` writes one overview at a time.
2. **The same worker over the app's own `httpx`.** No new dependency, but the streaming,
   retry and resume handling would be ours to write and keep current. Rejected.
3. **The browser calls Claude.** Rejected: it would hand the key to visitors.

The owner picked 1.

## Decisions the owner made

- Default model **Claude Sonnet 5.6** (`claude-sonnet-5-6`); the owner can pick another.
- **Web search is a switch**, on by default, restricted to a list of trusted sites and to
  4 searches per overview.
- **When it is written:** at publish. **Visitors only ever read**: no public route starts an
  overview, so the read-only rule for public routes stands and only the owner can cause
  spend. (The owner first chose "a first click as the fallback", then replaced it with the
  two owner controls below once the conflict with that rule was clear.)
- **Switching the feature on writes nothing** for photos already published. For those the
  owner has **Write overviews for all published photos** on the config page, which names how
  many photos lack one and the likely cost before it is confirmed, and **Write the overview**
  in the viewer for one photo.
- **A re-export triggers a new overview only when the set of enabled labels changed.**
- **Budget:** a calendar month (UTC), counting real cost, failed runs and regenerations
  included. A run starts only while the month's spend is under the budget, so the cap can be
  passed by at most one overview. When it is used up nothing is written, the waiting ones are
  written when the next month starts, and the owner's Regenerate is refused with a message.
- **Signed-in only:** on, visitors never see the control; overviews are still written.
- **Failure:** one automatic retry later; after that visitors see no control and the owner
  sees a plain reason and a retry on the Images page.
- **Notice:** "Written by AI. It may contain mistakes." and the date it was written.
- **Layout:** a side panel next to the photo, which stays zoomable; a bottom sheet on a phone.
- **Prices:** a table shipped with the app, kept current by `make ai-prices` and a weekly
  check; real spend from each response's usage.

## Design

### Settings (`data/config.json`, config page panel "AI overview")

| Key | Default | Notes |
|---|---|---|
| `anthropic_api_key` | none | Secret, write-only like `nova_api_key`. Env `ANTHROPIC_API_KEY` sets and locks it. Reported only as `anthropic_api_key_set`. |
| `ai_overview_enabled` | false | Builder's call, not the owner's: an explicit switch, so the owner can pause without deleting the key. The feature is *on* when this is true and a key is set. |
| `ai_overview_model` | `claude-sonnet-5-6` | Any model id; validated as a short plain string. |
| `ai_overview_web_search` | true | |
| `ai_overview_signed_in_only` | false | |
| `ai_overview_monthly_budget_usd` | 5 | 0–1000; 0 means nothing is ever written. |

Booleans are strict JSON booleans, as the Catalogues switches are. None but the key has an
environment variable.

### What Claude is sent

- The image's `annotated_preview.jpg` (≤ 2048 px), base64.
- The labels as they are drawn on that picture, not as the editor holds them now (builder's
  call). Export saves the list it drew (`exported_labels_json`, a new column on `images`),
  and the overview is written from that. A photo exported before this column existed uses its
  current labels when the annotations still hash to `exported_hash`. An export that kept no
  hash at all (before the first release) has to be exported again as well (owner's decision,
  2026-12-23, after trying current labels for these: the catalogue backfill has since added
  labels the picture does not show, on 9 of 27 such photos in the dev data). The config panel
  counts the photos that need a new export. When the hash differs, the
  run fails with "Export this image again to write its overview." A photo with no enabled
  label gets no overview and no control.
- One text block: the field centre (RA/Dec) and angular size from the calibration, and one
  line per enabled label: the name as printed, its kind, its other catalogue names, and which
  third of the frame it is in. The owner's title is **not** sent (it is often a file name).
- A fixed system prompt (the trial's, in `backend/app/ai/`): who reads it, cover and group
  every labelled object, trust the list over the picture, no comment on the photo's quality,
  leave out a number rather than guess, Markdown with `##` headings, 350–600 words, link to
  authoritative sources. With search on: check facts and link only to pages a search
  returned. With search off: link only to pages whose address is certain.
- Request: the chosen model, `output_config.effort` `medium`, `max_tokens` 16000, streamed and
  collected with the SDK's final-message helper. With search on, the tool
  `web_search_20260318` with `max_uses` 4 and `allowed_domains` set to the trusted list. A
  `pause_turn` stop is resumed by sending the assistant content back, at most 5 times.
- An overall deadline of 5 minutes per overview. A run cut off at the deadline, or dropped
  mid-stream, is still charged (builder's call). What the stream had reported so far is only
  a floor: the API sends the output tokens, the searches and the tokens of the search results
  with its last event, so a cut-off response reports little more than its prompt. The writer
  marks such usage as not exact, and the charge recorded is the greater of the floor's price
  and the dearest single overview in `ai_usage` (or $1 when there is none), marked as an
  estimate. A response that had arrived whole before the run was stopped is charged exactly.
  A run that timed out is not retried automatically, since the slow runs are the dear ones.
- `stop_reason` `refusal` or `max_tokens`, an empty text, or a text that names fewer than half
  of the labels is a failure. No fallback model in this version.

Trusted sites (ships in code): `nasa.gov`, `esa.int`, `esahubble.org`, `esawebb.org`,
`eso.org`, `noirlab.edu`, `wikipedia.org`, `cds.unistra.fr`, `ned.ipac.caltech.edu`,
`arxiv.org`.

### From Markdown to what the page draws

The server parses the answer into a small fixed structure and stores both the raw Markdown
and the structure. Nothing else reaches the browser.

- Blocks: `heading`, `paragraph`, `list` (of items). Each holds spans.
- Spans: text with optional `strong`, `em`, and `href`.
- A link is kept only if it is `https`, and its host is on the trusted list (or a subdomain of
  one). Any other link becomes its plain text. The parser handles balanced parentheses in
  URLs.
- Web search citations (`web_search_result_location`: url and title) become numbered
  superscript links after the cited text and a **Sources** list at the end of the panel,
  de-duplicated, under the same link rule.
- Unknown Markdown (tables, images, HTML, code) is kept as plain text, never interpreted.

### Storage (schema 11 for `ai_usage`, 12 for the overviews)

- `ai_overviews`: one row per image. `image_id` (PK, cascades with the image), `state`
  (`queued`, `writing`, `ready`, `failed`), `labels_key`, `markdown`, `blocks_json`,
  `sources_json`, `model`, `web_search`, `written_at`, `attempts`, `failure` (a fixed code,
  never raw text), `queued_at`. A `ready` row keeps its text while a newer one is `queued` or
  `writing` for the same image, so visitors read the old text until the new one lands; the
  builder picks how to hold both (a second set of columns or a second table).
- `ai_usage`: one row per API response. `at`, `image_id` (kept after the image is deleted),
  `model`, token counts (input, cache write, cache read, output), `searches`, `cost_usd`,
  `outcome`. The month's spend is the sum of `cost_usd` for the current UTC month.
- `labels_key`: a hash of the sorted labels as they are sent (printed name plus catalogue
  names), taken from the exported list above. An overview is *stale* when its key differs
  from that of the image's latest export. Changing the model or the search switch does not
  make a text stale.

### The worker (`OverviewWorker`)

- One asyncio task, started and stopped with the app like `TileWorker`; one overview at a
  time. The queue is the `queued` rows, oldest first, so it survives a restart.
- An image is queued when: it is published and has no overview or a stale one; it is exported
  while published and that export changed its enabled labels (owner's decision, 2026-12-23: a
  style-only re-export of a photo with no overview writes nothing); the owner asks (Regenerate, Retry, Write the overview, or the config page's
  write-all). Never by a visitor. Only while the feature is on and the image is published
  with an export.
- Before each run: feature on, the public gallery on, image still published, month's spend
  under the budget. Otherwise the row stays `queued`. The worker looks again when the config
  is saved, when a month starts, and at least hourly. While the public gallery is off nothing
  is written (as with gallery copies, #341): nobody could read it. Rows queued by a publish
  in that time are written once the gallery is switched on.
- A failed run is tried once more after `RETRY_DELAY_SECONDS`, then the row is `failed`.
- Failures that are about the account and not the photo (no key or key refused, no credits,
  web search switched off in the Console, the model not available) do not use up a photo's
  attempts (builder's call). They pause the whole queue: rows stay `queued`, the Images page
  and the config panel show one notice with the sentence, and the worker tries again when the
  config is saved and at its hourly look.
- A replacement that fails or waits never takes away a text visitors can already read
  (builder's call): the older `ready` text is served until a new one lands, even when it is
  stale. "Visitors see no control" applies to a photo that has no text at all.
  Failure codes map to fixed sentences: no key or key refused; no credits; web search switched
  off in the Claude Console; rate limited; the model is not available; refused; timed out;
  could not be reached; other. The traceback goes to the server log without the key.
- Every response's usage is priced and written to `ai_usage` whether or not the run succeeded.
- Unpublishing leaves the row alone (nothing public reads it); deleting the image deletes it.
- Switching the feature off stops new work; stored overviews stay and are simply not served.

### Prices (`backend/app/ai/prices.json`)

- `as_of`, `source`, `web_search_usd_per_1000`, and per model id: input, output, cache write,
  cache read per million tokens, plus an optional higher tier above a prompt-token threshold
  (Haiku 5.5 over 100,000 tokens). Cost is worked out per response from its usage.
- A model the table does not know is priced at the dearest model in the table, and the config
  page says "price unknown".
- `make ai-prices` (script in `backend/scripts/`) rebuilds the file from Anthropic's published
  pricing page; `make ai-prices-check` fails when the page and the file differ or the page
  names a model the file lacks. The check is a step of its own in `audit.yml`, like
  `make runtime-eol`. Both parse a saved copy of the page in tests.
- The Models API (`GET /v1/models`) carries no prices (checked 2026-12-22). It does give each
  model's display name, lifecycle, `capabilities.image_input` and
  `capabilities.server_tools.web_search`, which the model list uses.

### API

Public, under the gallery's own gate (404 while the gallery is off or the image is not
visible):

- `GalleryItem` gains `overview`: `"ready"`, `"writing"`, or `"none"`. To a visitor it is
  always `"none"` while the feature is off or signed-in only.
- `GET /api/gallery/{id}/overview` → `{state, blocks, sources, written_at, model}`; `blocks`
  and `sources` only when there is a text to read. 404 to a visitor when `overview` would be
  `"none"` for them.
- There is no public route that writes.

Owner:

- `GET /config` gains the settings above, `anthropic_api_key_set`, `ai_prices_as_of`, and
  `ai_usage`: `{month_spend_usd, overviews_this_month, average_usd}`. `PUT /config` takes the
  settings; `anthropic_api_key: null` clears the key.
- `GET /api/ai/models` → the models the saved key can use that accept images, newest first:
  `{id, name, web_search, input_usd_per_mtok, output_usd_per_mtok}` (prices null when
  unknown). A plain-language error when there is no key or the key is refused.
- Image payloads gain `overview`: null when the feature is off or the image is not published,
  else `{state, failure}` where `failure` is one of the fixed sentences.
- `POST /api/images/{id}/overview` → queue a new one (Regenerate, Retry, Write the overview).
  409 with a plain sentence when the feature is off, the image is not published, or the
  month's budget is spent.
- `GET /api/ai/missing` → `{count, estimated_usd}`: the published photos with an export and at
  least one label that have no overview and none queued, and the likely cost (the month's
  average per overview, or the trial's figure for the chosen model and search setting when
  there is no average yet). `POST /api/ai/missing` queues them all, oldest first; the budget
  gate still applies to each as its turn comes.

### The viewer

- A pill **AI overview** in the bar between Labels and Download (**AI** at ≤ 640 px), shown
  when the item's `overview` is `"ready"` or `"writing"`. It is a toggle (`aria-pressed`,
  `aria-expanded`); key `O`.
- **Wide screens:** a panel on the right, about a third of the window (min 340 px, max
  480 px). The stage narrows to make room, so the whole photo stays visible and zoomable; the
  zoom's centre is kept. The bar and zoom controls keep their idle fade; the panel does not
  fade.
- **≤ 640 px:** a sheet from the bottom, about 60% of the height, the photo visible above it.
- Panel: a heading, a close button, the scrolling text, then **Sources**, then the footer
  "Written by AI. It may contain mistakes." with the day it was written. Links open in a new
  tab with `rel="noopener noreferrer"`.
- `Esc` closes the panel first; a second `Esc` goes back to the gallery, as now. Focus moves
  into the panel when it opens and back to the pill when it closes. Stepping to the previous
  or next photo keeps the panel open and loads that photo's overview, or closes it if that
  photo has none.
- `"writing"`: the panel says "The overview is being written. This can take a minute or two."
  and asks again every 5 s. If it then fails: "The overview could not be written."
- **Owner, signed in:** a **Regenerate** button in the footer. It asks for confirmation in
  line (`ConfirmInline`), naming the month's average cost when there is one. For a published
  photo with no overview the owner sees the pill too, and the panel offers **Write the
  overview**. A refusal (budget spent, feature off) is shown as its sentence.

### The Images page

A published image's card gets one line while the feature is on, in the manner of the gallery
copies line (#333): quiet "AI overview: being written…" or "AI overview: waiting for next
month's budget."; in the error colour "AI overview could not be written: <sentence>" with
**Retry**. Nothing when it is `ready`.

### The config page

A new panel **AI overview** between Catalogues and Solver, in `CONFIG_PANELS`, saved by the
page's one Save like everything else:

- The on/off switch; the API key field (write-only, as the nova key, with "Remove key").
- **Model:** a select filled from `GET /api/ai/models` once a key is saved, each option with
  its price ("$2 in / $10 out per million tokens", or "price unknown"); before that, the
  saved model id alone.
- **Web search** switch, with "Up to 4 searches on trusted sites, $0.04, plus the cost of what
  Claude reads. In our trial this raised the cost of an overview from about $0.03 to about
  $0.28 with Sonnet 5.6."
- **Signed-in only** switch.
- **Monthly budget** in dollars.
- **Write overviews for all published photos**: shown when some lack one. "7 published
  photos have no overview. Writing them will cost about $2.00." with an inline confirmation.
  Those the budget does not reach this month wait for the next.
- A usage line: "This month: $1.20 of $5.00, 4 overviews, about $0.30 each." and "Prices as
  of 22 Dec 2026."
- A note: turning this on sends each published photo's annotated preview and label list to
  Anthropic.

### Documentation

- SPEC § 5.5, § 7, § 8; `docs/INSTALL.md` (the settings table, what is sent to Anthropic, that
  the key needs credits and web search must be allowed in the Claude Console, what it costs);
  CLAUDE.md (the two new make targets; never call Anthropic in tests).

### Tests

- The writer sits behind a small interface; unit tests use a fake that returns recorded
  responses (saved from the trial, with nothing secret in them) and scripted failures.
- Parser tests: parentheses in URLs, an untrusted link, a citation, HTML in the text.
- Budget tests: the gate, the month boundary, an unknown model's price, a failed run's cost.
- e2e: a fake Anthropic server in the manner of `fake-nova.mjs`, reached through
  `ANTHROPIC_BASE_URL`; publish, read the overview as a visitor, regenerate as the owner.

## Calls made while building part 3 (the builder's, 2026-12-22)

- **A text and a newer job share one row** of `ai_overviews`: the text's columns beside the
  job's. A job that waits or fails leaves the text's columns alone.
- **`job_key`** is the labels key the last started job was written from. A publish or a
  re-export queues a photo only when its current key has neither a text nor a failed attempt,
  so toggling Published does not pay twice for the same failure. The owner's Retry always
  queues.
- **The estimate for a cut-off response** is the dearest single *response* on the books that
  reported in full, or $1. Usage is recorded per response and a cut-off is one response.
  Estimates are left out of that maximum, so one never raises the next.
- **An estimate is never less than an overview's usual cost** (the trial's figure for the
  model and search setting), so one cheap response on the books cannot pass for the dearest.
- **A write the database refuses is kept and retried** (a charge, a run's outcome), and holds
  the queue until it is written: the budget is never blind and no row stays `writing`.
- **A crash and a clean shutdown are both charged**; the crash keeps its attempt (which
  bounds what a crash loop can spend), the shutdown gives it back.
- **A visitor's `writing`** means a first text is really being written. A photo that only
  waits in the queue reads `none` on the public routes, since nobody can say when its turn
  comes (a write-all of many photos, or a spent budget).
- **`GET /api/ai/status`** carries the one account notice. The design named the notice but
  no route for it.
- **The retry waits 5 minutes.** A timed-out run and one that needs a new export fail at once.
- **A photo deleted mid-run is left to finish** and its result dropped: cancelling would
  replace an exact charge with an estimate at the dearest price.
- **`estimated_usd`** of `GET /api/ai/missing` uses the trial's Sonnet 5.6 figure scaled by
  the chosen model's output price while the month has no average yet.
- **Six parts, not five:** the writer and parser (part 2) were split from the worker, storage
  and routes (part 3).

## Calls made while building part 4 (the builder's, 2026-12-23)

- **"Signed-in only" reads "Hide overviews from visitors"** on the page: the app has one
  account.
- **The Claude key's controls carry its name** ("Claude key", "Replace Claude key", "Remove
  Claude key"), so that the page's two keys can be told apart, also by a screen reader.
- **Write all is offered only while the feature is on and saved with a key**, so the cost it
  names is that of the saved settings. It acts at once, apart from Save.
- **A model that cannot search the web gets a note**; the switch is not forced off.
- **A saved model the key's list lacks stays selected**, marked as not in the list, so that a
  save never changes the model unasked.
- **The model list is fetched on arrival and after each save**; it is not cached.
- **Photos that need a new export are counted and named** under Write all (`needs_export` of
  `GET /api/ai/missing`), so that none is left out without a word.
- **The queue's notice heads the panel.** The same notice on the Images page comes with the
  viewer part.

## Calls made while building part 5 (the builder's, 2026-12-23)

- **The viewer part is two PRs.** Part 5 is reading: the pill, the panel and sheet, the text.
  Part 5b is the owner's side: Regenerate and Write the overview in the viewer, the Images
  page line with Retry, and the queue's notice there. Seven parts in all.
- **The pill stays when the zoom viewer could not load**: reading needs no zoom.
- **A 404 on the overview closes the panel and removes the pill without a word** (hidden from
  visitors meanwhile, or unpublished). After "being written", a 404 is a run that failed and
  left no text, and says "The overview could not be written."
- **The page checks links itself**: only an `https://` address is drawn as a link, on top of
  the server's trusted-site rule.
- **Keys pressed in the overview's text are the text's**, except `O` and `Esc`: the arrows
  scroll it. The text is focusable for that. On opening the focus goes to the panel's
  heading, where the viewer's keys go on working, and a step to another photo does not move
  the focus at all (review, 2026-12-23: moving it on each step killed the arrow keys).
- **The side panel needs a window at least 900 px wide**; below that it is the sheet. Between
  641 and about 1000 px the bar could not hold its controls beside a panel (review). With the
  pill in the bar, the bar drops the upload day, key hints and download size below 900 px,
  and beside an open panel; on a phone the place in the list too. A phone on its side
  (wider than 640 px, no taller than 500 px) gets the side panel at 45% of the width with a
  compact bar: the sheet left a strip of photo so thin that Next sat on the zoom control
  (owner's smoke test, 2026-12-24).
- **A fitted photo is refitted, and a zoomed one is held to the new stage's limits**, after
  OpenSeadragon's own resize handling.
- **`onGone` names the photo**, and a later read of the item that finds no overview closes
  the panel for good.
- **A photo that was whole in the stage is fitted again when the stage changes shape** (the
  panel opening or closing, the window resized); a zoomed-in one keeps its place. OpenSeadragon
  alone rescales by the stage's diagonal, which left a small photo above a phone's sheet.
- **While the panel is open on a wide screen the bar drops the upload day**, to leave the
  title room. On a phone the sheet takes 60% of the height and the photo the rest.
- **No Sources section when there are none.** A real run wrote its links inline and returned
  no citations.

## Calls made while building part 5b (the builder's, 2026-12-24)

- **Only Regenerate asks first.** Write the overview and Retry act at once, as the design
  says; each costs about the same as a regeneration, but neither replaces a text.
- **The card's waiting line reads "AI overview queued. " and the server's sentence.** The
  design's example ("AI overview waiting for next month's budget.") was built from one
  sentence; the server has three, and this wording takes any of them.
- **The viewer learns the owner's state from `GET /api/images/{id}`**, once per photo shown,
  and the month's average from `GET /api/config`. Both reads are made so that a session that
  ended does not send the reader to the login page: the viewer then reads as a visitor's.
- **An overview on its way is followed every 5 s while the panel is open; one that waits on
  a reason is not**, in the viewer or on the Images page. It can wait for weeks, and the
  page shows its state as of the last load.
- **The strip sits under the text, outside its scroll**, and draws nothing when there is
  nothing to say or do (a first overview being written: the panel's own line says it). It
  appears once the text's read has landed, so it never says "no overview yet" over a text
  that is on its way.
- **`Esc` with the Regenerate question open answers the question only.** The panel stays.
- **The request belongs to the page, not the strip** (review, 2026-12-24): one at a time,
  also when the panel is closed and reopened while it is on its way, and a refusal that
  arrives meanwhile is still shown. The owner's state is asked for again each time the
  panel opens, so a strip is never older than that; and a text on screen stays when a
  re-read of it fails.
- **A step to a photo without a text keeps the owner's panel open** (owner's smoke test,
  2026-12-24: closing it at each such photo was jarring). It waits until the photo is known
  to be theirs to write for. A visitor's panel still closes there, for good.
- **The panel slides in and the photo glides to its new size** over a quarter second (owner,
  2026-12-24). Before, the stage changed width at once and for one frame the picture was
  drawn squeezed into it.
- **Focus after the Regenerate question** returns to the button, or rests on the strip after
  a press; the strip's sentence is announced as a status; a refusal re-reads the state.
- **The notice on the Images page links to Config**, where the key and the budget are.
- **Two buttons on a card can read "Retry"** (gallery copies, AI overview): each sits in its
  own line, beside what it retries.

## Suggested split

1. Settings, config API, price table with `make ai-prices` / `ai-prices-check`, schema 11,
   usage and budget accounting.
2. The writer, the parser, the worker, the routes; publish and export hooks.
3. The config page panel.
4. The viewer panel and the Images page line.
5. e2e with the fake server, the audit workflow step, the docs.

## Left to the builder

- Exact wording of the prompt beyond what the trial used; the trusted-site list may be tuned.
- How the stage narrows under OpenSeadragon.
- How a `ready` text and a newer queued one are held for the same image.
- Whether the model list is cached, and for how long.
- Names of modules and of the fixed failure codes.

## Calls made while building part 6 (the builder's, 2026-12-24)

- **The fake Anthropic's streams are derived, not recorded:** `make ai-stream-fixtures` builds
  them from the two recorded answers, and a test replays each through the SDK to the same
  overview and charge. Text arrives in deltas with its citations; every other block arrives
  whole, which the SDK accepts and the writer never reads.
- **The fake closes its answer with the labels the request sent.** The app rejects an answer
  that leaves out most of a photo's labels, and the recorded answers are about the Pleiades
  while the browser suite's photo is Orion. The text a browser test reads is therefore a real
  answer plus one synthetic list.
- **The fake refuses what the real API would** (a missing or wrong key, no version header, a
  body without a model, messages or `stream`), and has checks of its own.
- **This SDK sends the key as a bearer token**, so that is the header the fake requires.
- **`ANTHROPIC_BASE_URL` is how the suite reaches the fake.** The SDK reads it in production
  too, so INSTALL says what it does and to leave it unset.
- **Seven parts in the end:** 5 was split into the reading panel and the owner's actions (5b).
