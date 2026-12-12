# Tell the owner when an image's gallery copies could not be made (#333)

Extends SPEC § 5.5 (Publish; the gallery viewer and visitor copies, #303). Milestone: Later (post-v1).
Folds in three cases from #343; the rest of #343 stays there.

## Intent

A published image's *gallery copies* are made in the background by `TileWorker`
(`backend/app/tile_worker.py`): its zoom tiles and, while a watermark is on, its stamped
previews and stamped download; while unlabelled zoom is on, a second tile set. When one of
them cannot be made (disk full, an unwritable directory, a damaged file) the failure is logged
with its traceback and nothing else happens. Publish and export answer 200, the Images page
says "Published", and visitors get no zoom or, with a watermark on, do not see the image at
all. A transient failure is not retried until the next export of that image or the next restart.

The owner must be able to see, on the Images page and in plain words, what visitors are
getting for each published image when it is not the whole thing, and be able to try again.

## Goals

- Each published image's card says so when its gallery copies are being made or could not be made,
  and what that means for visitors.
- One line at the top of the Images page when any image has a failure, wherever it is in the list.
- A failed copy is retried once on its own, then on request.
- Three quiet cases from #343 stop being quiet (see "Cases from #343").

## Non-goals

- No change to what visitors are served, or when. Never a clean picture in place of a stamped one.
- No state in the editor's Image tab (the card only).
- Nothing for an image that is not published, and nothing while the public gallery is off
  (`public_gallery_enabled` false): nothing is public then. #341 covers the work done meanwhile.
- The site-wide "watermark is on but has no text" condition (`watermark_blocked`) is not a
  per-image state; it keeps its server-log line and gets nothing new here.
- Checking that every tile file of a set is on disk (thousands of files). A tile set is judged
  by its `meta.json`, as today.
- The other items of #343: the viewer's "n of N", two instances on one data directory, coarse
  file times, the watermark save race, the missing tests of PR #332.

## Anti-goals

- Exception text, file paths or tracebacks in any API response or on the page (CLAUDE.md hard rule).
- A "failed" that is stale: shown after the copies were in fact made.
- A retry loop that keeps loading a full-size picture into memory for a file that will never cut.
- Any of this reaching a logged-out visitor.

## Approaches

**What the card shows (the owner chose 2):**
1. Failures only.
2. **Failures and a quiet "preparing" state.** Right after the watermark is switched on every
   image is out of the gallery for a while, and "Published" alone is misleading then too.

**Where a problem is visible (the owner chose 2):**
1. On the card only: found when scrolled past.
2. **On the card, plus one line at the top of the Images page** when any image has a failure,
   with "Show them" (a list filter) and "Retry all".

**Where "failed" is remembered (builder's call, shown to the owner):**
- **In the worker's memory.** A restart already re-queues everything missing, so a failure
  never needs to outlive the process and can never be stale across one.
- A database column: survives a restart for no benefit, needs a schema change, can go stale.

**Retry policy (builder's call, shown to the owner):**
- **One automatic retry about a minute after a failure, then stop and show it; plus a Retry button.**
- Backing off forever: hides a persistent problem and repeats a full-size decode.
- Manual only: a moment's disk pressure would need the owner's attention.

**How the page stays fresh (builder's call, shown to the owner):**
- **The Images page's existing 3-second poll** (today: rows whose solve is running) also
  follows rows that are preparing.

## Design

### The state

For one image, what is *wanted* follows the settings: the annotated tile set always; the
stamped previews and stamped download while `active_watermark(settings)` is not None; the
unlabelled ("plain") tile set while `public_plain_zoom` is on. Each wanted part is *current*
or not, by the existing checks (`annotated_is_current`, `plain_is_current`,
`previews_are_current`, `download_is_current`).

The owner's `ImageOut` gains `gallery: GalleryCopies | None`. It is `None` when the image is
not published, has no export files, the public gallery is off, or the watermark is blocked.
Otherwise:

```
GalleryCopies { state: "ok" | "preparing" | "failed", effect: Effect | null }
Effect = "hidden" | "outdated" | "no_zoom" | "no_download" | "no_plain_zoom"
```

- `ok`: every wanted part is current. `effect` is null.
- `preparing`: something is not current and the worker has the image queued, is working on it,
  or is waiting to retry it.
- `failed`: something is not current, nothing is queued, and the worker remembers a failure for it.

`effect` is what visitors get meanwhile, the first that applies:

| effect | when | visitors |
|---|---|---|
| `hidden` | a watermark is on and no stamped previews exist | the image is not in the gallery |
| `outdated` | a watermark is on and the stamped previews exist but are not current | the previous export or previous mark |
| `no_zoom` | the annotated tile set is not current | the 2048 px preview, no zoom |
| `no_download` | a watermark is on and the stamped download is not current | no download, or the previous one |
| `no_plain_zoom` | unlabelled zoom is on and the plain set is not current | no zoom with labels off |

**Something not current, not queued and with no remembered failure** (a stamped file deleted
by hand, a set that went old with nothing to queue it) is queued at the moment its state is
asked for, and reported as `preparing`. This is the one place a GET has a side effect: it is
idempotent, bounded (a remembered failure is never re-queued this way), and it is what makes
"the owner looked and it fixed itself" true without a periodic sweep.

### The worker

- Remembers, per image id, that its last attempt failed (which part does not need keeping: the
  effect is derived from disk). The memory is cleared when the image's work next succeeds, when
  it is queued again for any reason (publish, export, a config change's `queue_stale`, Retry),
  and when the image is deleted or unpublished.
- After a failure, if this was the image's first attempt since it was last queued from
  outside, schedules **one** re-queue after `RETRY_DELAY_SECONDS = 60` (a module constant;
  tests shorten it). During the wait the image is `preparing`. A second failure is remembered
  and shown. The pending timer is cancelled on `stop()`.
- Knows what it is working on now (popped from the queue but not finished), so that reads as
  `preparing` too.
- Offers a pure-read `state_of(rec) -> GalleryCopies | None` plus the queue-if-idle step above,
  and the ids in each of the two not-ok states, for the count and the filter. Disk reads for a whole list
  run in a thread, as `_stale` does.
- The log lines stay as they are (traceback at each failed attempt), with one more at the
  point of giving up: which image, and that it waits for a retry from the Images page, the
  next export or the next start.

### Cases from #343

- **Stamped file deleted under an intact `meta.json`:** `previews_are_current` and
  `download_is_current` also require their picture files to be on disk (two files and one).
  `previews_exist` (the gallery's rule) requires them too, so the gallery never lists an image
  whose stamped preview would 404.
- **Failed export swap:** if the export route fails after the render replaced `annotated.jpg`
  (the database write), a published image is queued before the error is returned; the set
  then reads as not current and is re-cut. The owner still gets the export's own error.
- **Failed re-make after a re-export:** nothing changes for visitors (they keep the previous
  stamped copies); the card now says so (`outdated`, `failed`).

### API (owner only, under the existing session guard)

- `ImageOut.gallery` as above, on every route that returns an `ImageOut`.
- `POST /api/images/{id}/gallery-retry` → `ImageOut`. Clears the remembered failure and queues
  the image. 409 with a plain sentence when the image is not published.
- `GET /api/images/gallery-problems` → `{ "failed": n, "preparing": n }`: how many published
  images are in each state. `preparing` is there so the page knows to keep asking (below).
- `POST /api/images/gallery-retry` → `{ "queued": n }`: Retry for every failed image.
- `GET /api/images?gallery=not_ready`: the list narrowed to the images whose state is `failed`
  or `preparing` (their ids handed to the existing list filter as an id set; cursor paging as
  for any filter). Both states, not `failed` alone, so that a retried image stays in the
  filtered list while it is retried and is still there if it fails again. (Builder's call,
  from the design review: with `failed` alone, "Retry all" would empty the list and the page
  would look fixed while the retries were still failing.)
- None of these appears on, or changes, the public `/api/gallery` routes.

### The Images page

On a published image's card, after the "Published" badge, only when `gallery.state` is not `ok`:

```
[Published]  Preparing the gallery copies…
[Published]  Not in the gallery yet: its watermarked copies are being made.
[Published]  Not in the gallery: its watermarked copies could not be made.              [Retry]
[Published]  Visitors still see the previous version: its watermarked copies could not be re-made.  [Retry]
[Published]  No zoom for visitors: its zoom tiles could not be made.                    [Retry]
[Published]  No download for visitors: its watermarked download could not be made.      [Retry]
[Published]  No zoom without labels for visitors: its tiles could not be made.          [Retry]
```

- `preparing` is quiet (muted text): the second sentence for `hidden`, the first for every
  other effect.
- `failed` is in the error colour, with **Retry** (a secondary button; while its request runs
  the card is busy as for its other actions). A failed line ends with "The server log has the
  details." as a title/tooltip or trailing muted text, builder's choice.
- At the top of the page, only while the count is above zero:

```
2 published images have a gallery problem.   [Show them]   [Retry all]
```

  "1 published image has a gallery problem." in the singular; the number is the `failed`
  count. **Show them** sets the list's `gallery=not_ready` filter, which appears as a
  removable chip ("Gallery copies not ready") like the other filters and lives in the URL like
  them. **Retry all** calls the bulk retry and refreshes.
- The poll follows rows whose `gallery.state` is `preparing` as it follows running solves.
- The count is read when the page loads and after every action, and then **every poll tick
  while its `preparing` is above zero**, whether or not any such row is on screen. So a retry
  that fails again, or a failure on an image beyond "Show more", brings the notice back
  without a reload. When the `failed` number changes, the list is refreshed. (Builder's call,
  from the design review.) A first failure that happens while the page sits open with nothing
  preparing is seen at the next refresh; that is accepted.

### Tests and docs

- pytest: the state for each effect; preparing while queued, while running and while waiting
  to retry; one automatic retry then `failed`; a success clears the memory; the queue-if-idle
  read; the three #343 cases; the four API routes including 401 logged out, the filter's
  paging, and a retried image staying in the filtered list; no path or exception text in any response (assert on a failure whose message
  contains a path).
- vitest: the card lines and Retry; the notice, its singular, Show them, Retry all; the poll
  following a preparing row; the count being re-read while anything is preparing and the notice
  returning when a retry fails again.
- No new Playwright flow is required (a failed cut is hard to stage honestly there); the
  existing gallery and viewer specs must stay green.
- SPEC.md § 5.5 and § 8; one paragraph in `docs/INSTALL.md` on what a gallery problem on the
  Images page means and where to look (disk space, permissions on `data/renders`, the log).

### Delivery

Two PRs: the backend (state, retry, routes, the #343 cases), then the Images page. The first
changes behaviour only by retrying and by filling a field no page reads yet.

## Left to the builder

Names of internal functions and where the state helper lives; whether `state_of` for a page of
rows is one thread hop or several; styling within the settled patterns; exact route order in
`images.py` so the two fixed paths are not taken for an image id.
