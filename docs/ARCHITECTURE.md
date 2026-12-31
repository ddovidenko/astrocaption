# Architecture (milestone 2)

One container, one process: uvicorn runs the FastAPI app, which serves the API, the bundled
fonts, the built React page, and an in-process solve worker.

```
frontend/src/App.tsx ──fetch──▶ /api/images ...           (backend/app/api/images.py)
                                     │
                    upload ──▶ storage.make_derivatives   preview.jpg, thumb.jpg
                                     │ enqueue
                             worker.SolveWorker (asyncio queue, one solve at a time)
                                     │ storage.make_solve_copy   solve.jpg (≤ 3000 px)
                                     │ solver.nova.NovaSolver    submit / poll / fetch
                                     │ objects.objects_from_nova  scale ×solve_scale, catalog.enrich_names
                                     │ objects.objects_from_catalog + merge_objects  (wcs.Wcs: TAN+SIP, catalog/objects.json)
                                     │ layout.build_default_annotations
                                     │      ├ render.measure_label   (Pillow text metrics)
                                     │      └ placement.place_labels (pure geometry, SPEC § 6.4)
                                     ▼
                                db.Database (sqlite3)  images / objects / annotations
                                     │
                     export ──▶ render.render_annotated  original + annotations → annotated.jpg
```

## Modules

| Module | Responsibility |
|---|---|
| `app/main.py` | App factory: routers, the plain-language 422 handler, headless first-run setup from `ASTROCAPTION_PASSWORD`, SPA mount. |
| `app/config.py` | `Settings` from env + `data/config.json`. The only reader of secrets. |
| `app/db.py` | Schema, `PRAGMA user_version` migrations, typed row mapping. One connection per call, WAL. |
| `app/models.py` | Pydantic models: `SolveObject`, `StyleConfig`, `Label`, `Annotations`, API payloads. |
| `app/storage.py` | Data-dir layout, derivative generation, solve copy. Never touches the original. |
| `app/solver/` | `Solver` protocol (`submit` / `poll_submission` / `poll_job` / `fetch_result`) and the nova client. |
| `app/worker.py` | Serialised solve queue; persists nova ids so a solve resumes after restart. |
| `app/tiles.py` | Tile pyramids for the gallery viewer (#303): level sizes, the cutter (temporary directory, then rename), `meta.json`, and what makes a set current. No queue, no database. |
| `app/watermark.py` | The owner's mark on visitor copies (#303): `stamp` draws one line of text onto a decoded picture in place (only the patch under the mark is touched), `active_watermark` and `watermark_digest` say whether there is one and name it. Outside both renderers; the parity contract does not know it. |
| `app/public_files.py` | The stamped copies under `renders/<id>/public/`: the two 2048 px previews and the full-size download, each a directory swapped in whole with a `meta.json`. "Exists" is what the gallery asks, "current" what the worker asks. |
| `app/tile_worker.py` | Background queue that cuts the tiles of published images, one picture at a time: the annotated set from the export and, while `public_plain_zoom` is on, the `plain` set from the original; it removes the plain sets when the setting goes off. With a watermark its queue has two stages, every waiting image's stamped previews before any full-size work, and the tiles are cut from stamped pictures. Holds an `asyncio.Lock` that `POST /images/{id}/export` also takes, so a cut and an export never hold two full-size pictures at once; the lock wakes waiters in order, so a waiting export runs before the rest of the queue. |
| `app/ai/facts.py`, `prompt.py` | What Claude is told about a photo (#385): the enabled labels as the export drew them (`drawn_facts`, kept in `images.exported_labels_json`), the key that says whether an overview is stale (`labels_key`), and the prompt. |
| `app/ai/writer.py` | The one place that talks to the Anthropic SDK: sends the annotated preview and the label list, streams the answer, resumes a paused search turn, rejects an answer that is empty or leaves out most labels, and maps every failure to a fixed code and sentence. Reports each response's usage as it goes. |
| `app/ai/parse.py` | Claude's Markdown and citations → the fixed structure the page draws (headings, paragraphs, lists, links, sources). Only `https` links to the trusted sites survive. |
| `app/ai/price_table.py`, `prices.py`, `prices.json`, `budget.py` | How a price table is read and priced (nothing loaded at import), the shipped table (`make ai-prices`), cost of a response from its token and search counts, and the calendar-month (UTC) budget over the `ai_usage` table. |
| `app/ai/overview_worker.py` | Background queue, one overview at a time, over the `ai_overviews` table (a text and its newest job share a row): what queues a photo (publish, an export with other labels, the owner's request), what holds the queue (feature or gallery off, budget, an account failure), one retry after 5 minutes, charging of cut-off runs, crash recovery. |
| `app/ai/view.py`, `app/api/ai.py` | What each reader may know: the owner's state per image, the public `ready`/`writing`/`none`; the owner routes (model list, missing count, write-all, status notice). |
| `app/objects.py` | nova annotations → objects in original pixels; splits star names; stable ids. |
| `app/catalog/` | OpenNGC-derived `names.json` (CC BY-SA 4.0) adding Messier/Caldwell/common names to NGC/IC designations, and OpenNGC's object types, folded into the kind (galaxy / nebula / cluster) that `ObjectOut.kind` reports. `objects.json` (CDS tables, `CDS-ATTRIBUTION.md`): Sharpless, Barnard, LDN, LBN, PGC ≥ 1′ with positions and sizes, plus a five-row supplement of Messier and Caldwell objects nothing else reports (#302), looked up through the WCS. `collections.json` (OpenNGC, CC BY-SA 4.0, and the same CDS tables; loaded by `collections.py`): the entry lists of Messier, Caldwell, Sharpless and Barnard for the Catalogues section. |
| `app/wcs.py` | The stored WCS header parsed; TAN+SIP projection both ways, stdlib only. |
| `app/collection_index.py` | Which catalogue entries (Messier, Caldwell, Sharpless, Barnard) an image's enabled labels cover, same-spot rule included; `db.py` stores the result in `collection_entries` on every label write and re-derives it at start (#302). |
| `app/catalog_backfill.py` | Startup: looks the local catalogue up for images stamped with an older catalogue version; additive. |
| `app/placement.py` | Deterministic auto-placer. Shared vectors in `tests/fixtures/placement/`. |
| `app/layout.py` | Default style per image size, enabled rule, placement glue, re-solve rematch. |
| `app/render.py` | Pillow text metrics and the export renderer. Its layout rules are the parity contract for the canvas. |
| `app/fonts.py` | Bundled font lookup by file name. |
| `app/auth.py` | scrypt password hashes, stateless HMAC session tokens, login cooldown, first-run setup writer. Standard library only. |
| `app/api/images.py` | Upload (size-guarded before the body is read), list/get/delete, re-solve, objects, annotations, export, file serving. |
| `app/api/health.py`, `app/api/fonts.py` | Public health for the Docker healthcheck; the bundled font list. |
| `app/api/errors.py` | The plain sentences shared by every route that writes `config.json`. |
| `app/api/deps.py` | Request-scoped dependencies; `require_owner` gates every owner router on the session cookie. |
| `app/api/auth.py` | `/api/setup`, `/api/login`, `/api/logout`. |
| `app/api/config.py` | Owner settings: `GET`, and `PUT` with locked-field and style validation, serialised through the atomic writer. |
| `app/api/docs.py` | Owner-only Swagger UI and OpenAPI document (`/api/docs`, `/api/openapi.json`). |
| `app/catalogue_views.py` | The Catalogues figures (#302): folds the index's rows (`Database.entry_photos`) and the bundled entry lists into tiles and cards; pure, shared by both routers. |
| `app/api/catalogues.py` | Catalogues API: the owner's router (every solved image) and the public one (only what the gallery would show, behind the gallery switch, registered before `gallery.py`'s `/{image_id}`). `public_rows` is the one statement of what a visitor may count; `seo.py` builds the Catalogues pages' head tags from it. |
| `app/api/gallery.py` | Public gallery: published + solved + exported images and their files; every handler gates itself, every miss is one 404. Off when `public_gallery_enabled` is false. |
| `app/tags.py` | A photo's telescope and observing site (#510): the text they add to a title, the rule that trims a hand-typed copy of it, and `public_tags`/`named_ids`, the one place that reads the owner's Photo details switches and each site's coordinates tick. Every public route, page, address and search asks it and none reads `settings.equipment` or `settings.observer_sites` itself; `tests/test_tags_leak.py` fetches every public surface under each switch. |
| `app/addresses.py` | A photo's readable address (#449): `/gallery/{slug}-{short id}`, and reading one back to its image. The only place the rule lives: `seo.py`, `spa.py` (the 301 from any older address), the sitemap and the gallery API all ask it, and the API hands the result to the app as each item's `path`. The frontend keeps only a memory of the addresses it was told (`src/gallery/addresses.ts`) and a route component that turns an address into an image id (`src/pages/GalleryImageRoute.tsx`); it never builds or parses one. Nothing is stored. |
| `app/cli.py` | `python -m app.cli reset-password`: rewrites the password hash (or completes setup) through the same writer as the API. |

Every router except health, the setup/login/logout router, and the gallery router carries
the require_owner dependency; the cookie is validated per request against the secret and
password hash in config.json, so a password reset logs everyone out. The gallery router is
safe ungated because it reads only published, solved, exported images and serves only their
thumb, preview, annotated preview and export, answering one 404 for everything else. `/api/docs`
and `/api/openapi.json` are mounted on their own gated router, so the API schema and Swagger UI
are owner-only too.

## Coordinate contract

Everything stored (objects, labels, style lengths) is in **original image pixels**. The solve
copy sent to nova is smaller; `images.solve_scale` records the factor and `objects_from_nova`
applies it once, at ingest. A label's `(x, y)` is the top-left corner of its text box.

## Parity contract for milestone 3

`render.py` defines the numbers the browser canvas must reproduce: line height
`ceil(size × 1.2)`, alias line at `0.7 × size`, marker radius `max(catalogue radius,
style.marker_min_radius)`, leader from the marker edge to the closest point of the text box,
drawn automatically when that gap exceeds `12·s` (`s = max(W, H) / 1000`).

`backend/scripts/make_render_vectors.py` (`make render-vectors`) writes those numbers, for the real
label strings of both nova fixtures in every bundled font, to `tests/fixtures/render/vectors.json`.
Three tests hold the contract (CLAUDE.md): `backend/tests/test_render_parity.py` rebuilds the file
from `render.py` and fails when it is stale; `frontend/src/editor/metrics.test.ts` replays it against
the TypeScript port `frontend/src/editor/metrics.ts` with Pillow's widths standing in for the canvas;
and `frontend/e2e/parity.spec.ts` measures the same strings on a real
canvas and pixel-diffs the Konva stage against the server's annotated preview within a tolerance
(SPEC § 9). The pixel diff runs under Playwright because Konva needs a browser. `GET /api/fonts`
carries Pillow's ascent per size, because the browser draws on the alphabetic baseline and Pillow on
the ascender line. Marker rings: Pillow's outline grows inward, so the canvas draws the circle at
`r − width/2`.

A second, smaller contract covers the name ranking and alias-line policy: `make names-vectors`
writes `tests/fixtures/names/vectors.json` from `models.py`, replayed by
`backend/tests/test_names_vectors.py` (fails when the file is stale) and
`frontend/src/editor/names.test.ts` (the TypeScript port).

A third contract has an outside reference rather than a port (#444): `frontend/src/sky.ts`
works out, in the browser, where the catalogues' objects are in the owner's sky (positions
precessed from J2000, a low-precision Sun, the dark stretch, the longest window above a minimum
altitude, the good months, a night's curve and the verdict with its reason; and, for #458, a
low-precision Moon as seen from the site: where it is, how much of it is lit, how far it is
from an object, when it is up, and the new and full Moons either side of an instant). There is no server
part. `backend/scripts/make_sky_vectors.py` (`make sky-vectors`) writes
`tests/fixtures/sky/vectors.json` with astropy, installed hash-checked from the tool's own
pins (`backend/tools/sky-vectors.txt`, #452) into a venv of its own and
never a project dependency; `frontend/src/sky.test.ts` replays it within half a degree and three
minutes (the Moon: 0.4°, 0.005 of the lit fraction, three minutes of a rise or set at
the mid-latitude sites). Unlike the two above, no test fails when this file is stale: it is not rebuilt from the
repo's own code, and regenerating it is a deliberate act.

## Catalogues and the sky

`frontend/src/pages/CataloguesPage.tsx` is one page for the owner and the visitor (SPEC § 5.6).
For the owner with an observing site saved it reads the `observer_` settings (the sites, the
default one and the rule, #451) from
`GET /api/config` (the only response that carries them; a visitor's page never asks) and hands
each card what `sky.ts` says: `pages/catalogueSky.ts` turns the config into the site the
address picks (`?site=`, #451) and a rule, `pages/siteClock.ts` says whose clock that site's
times are read on (its own zone's where the browser knows it, with `Intl` alone), and
`catalogueSky.ts` works a whole catalogue's months out once per catalogue and tonight's windows each time the
page reads the clock; `pages/moonTonight.ts` (#458) turns the Moon's maths into tonight's Moon at
the site and each entry's distance and mark, worked out with the windows and never applied to
them; `pages/skyFormat.ts` holds every sentence the cards and the dialog print,
so the two cannot drift; `pages/CatalogueCard.tsx` draws the pill, the lines and the month
strip. The altitude chart is `pages/AltitudeChart.tsx`, an SVG drawn by hand from the night's
samples with no chart library, inside `pages/SkyDialog.tsx`, which keeps its own minute clock
and the modal's focus rules. The chart's button is the card's neighbour in a grid cell the
page adds only when there is a site, never part of the card, which is a link.

## Editor

`frontend/src/editor/` holds the canvas: `store.ts` (zustand document state), `load.ts` (fetches
an image's objects/annotations and builds the editor document), `fonts.ts` (strict bundled-font
loader), `view.ts` (zoom/pan view-transform math), `metrics.ts` (the TypeScript port of the parity
contract above), `placement.ts` (the TypeScript port of the auto-placer, SPEC § 6.4, pinned by the
same vectors as `backend/app/placement.py`), `editing.ts` (whether the document is editable, the
shared measuring context, and `toggleWithPlacement`), `autosave.ts` (debounces document changes
into `PUT annotations`, tracks the toolbar's save state, and exposes `flushSave`/`retrySave` for
actions that must not race a pending save), `LabelTextShape.tsx` (the Konva text node for a label),
`canvasGestures.ts` (the gesture layer, #108: the keyboard shortcuts, wheel zoom about the cursor or
wheel-resize under a held label, drag/middle-mouse/space pan, press and click to select, and the
exits that commit a preview when the button comes up anywhere; its keyboard half is unit-tested,
the pointer half by the Playwright gesture specs) and `EditorCanvas.tsx` (the Konva stage: preview
image, markers, leaders, labels, hover ring and tooltip, click to toggle a label, left-drag to move
one, double-click to rename), mounted by `EditorPage.tsx` at `/images/:id`
alongside `SidePanel.tsx` (the Objects/Layout/Image tabs, SPEC § 6.3). The canvas exposes
`window.__astrocaptionEditor = { stage, imageWidth, labelCount, labelPositions(), renderAt(scale) }`
— published only once the preview bitmap has loaded — so `frontend/e2e/parity.spec.ts` can force a
render at a fixed scale for the pixel diff and read how many labels were drawn (the width test
measures on its own canvas), and `frontend/e2e/smoke.spec.ts` can locate a label on screen to drag it.

`frontend/src/gallery/` holds the public viewer (#303, SPEC § 5.5): `tileSource.ts` turns the API's
tile sets into OpenSeadragon sources (our level 0 is full size, its deepest level is) and stacks
the layers, unlabelled under annotated; `ZoomViewer.tsx` is the only file that imports
OpenSeadragon and is reached through `React.lazy` from `pages/GalleryImagePage.tsx`, which owns
every control, the keys and the idle fade (`useIdle.ts`). `App.tsx` tags `<main>` as
`viewer-main` on that route and `styles.css` puts the site header away around it.

## Browser tests

`frontend/e2e/` runs under Playwright against the built frontend served by uvicorn (`make e2e`) or
the Docker image (CI), with `frontend/e2e/fake-nova.mjs` standing in for nova.astrometry.net: one
worker, one data dir, and the spec files run in alphabetical order as one story —
`gestures.spec.ts` (Space-pan and middle-button pan over a label, clicks after a moved gesture, #87),
`parity.spec.ts` (the pixel diff above), `smoke.spec.ts` (setup, solve, export, edit, config, sign
out) and `solve-failure.spec.ts` last, so the Orion image already exists by then. That spec's three
steps are "nova reports failure", "re-solve times out" and "Check again resumes": a solve nova
reports as failed, a Re-solve that never finishes and times out, and Check again resuming that
stored job back to Solved without a second upload. It needs the fake to misbehave on demand
(`POST /_fake/mode` with `success`, `failure` or `timeout`; `GET /_fake/state` reports the mode and
the upload count) and needs the app's solve deadline to be seconds rather than 15 minutes, so
uvicorn and the CI container both take their environment from `frontend/e2e/app.env`.

`ai-overview.spec.ts` (#385) needs a second stand-in: `frontend/e2e/fake-anthropic.mjs`, which the
app reaches through `ANTHROPIC_BASE_URL` (set in `playwright.config.ts` for the local uvicorn and in
`ci.yml` for the container), so no spec can reach Anthropic. It serves a model list and, for a
messages request, a stream built from a real recorded answer (`make ai-stream-fixtures` derives
`backend/tests/fixtures/ai/stream-overview-*.sse` from the recorded JSON; `test_ai_stream_fixtures.py`
replays them through the SDK and fails while one is stale), closed with a list of the labels the
request sent, because the app rejects an answer that leaves most of a photo's labels out. Unlike the
fake nova it refuses what the real API would (no key, no version header, a body without a model,
messages or `stream`), and `e2e/fake-anthropic.check.mjs` (`npm run test:fakes`, part of `make test`)
checks the fake itself. `POST /_fake/mode` with `refuse_key` plays a revoked key; the spec resets the
fake and puts the feature off, the key away and the photo unpublished when it ends.

Every spec imports `test`/`expect` from `frontend/e2e/fixtures.ts` rather than from Playwright:
two automatic fixtures there fail a test on any uncaught page error and reset the fake nova's mode
after each one, so mode leakage is not part of the file order. `frontend/e2e/dev-proxy.dev.spec.ts`
is the exception to "against the built frontend": the `dev-proxy` project (opt-in, `E2E_DEV_PROXY=1`,
set by `make e2e` and the CI step) starts Vite on :5799 pointed at the same app through
`ASTROCAPTION_DEV_PROXY_TARGET`, and checks `/api` and `/fonts` really reach the backend through the
proxy — the blank page (#11, #52) a lost proxy causes. `*.dev.spec.ts` is what the other project
ignores.
