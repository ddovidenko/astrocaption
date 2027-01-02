# AstroCaption — Product & Technical Spec

Version 0.2 of this document (milestone 1 implemented 2026-09-07; deviations from 0.1 are marked *M1 note*). Repo: github.com/ddovidenko/astrocaption

## 1. What it is

A self-hosted web app, distributed as a single Docker image, that:

1. Plate-solves a **finished, colour-graded JPG** (not linear FITS) using nova.astrometry.net.
2. Returns every catalogued object nova found in the field.
3. Lets the owner build a clean annotation overlay: pick which objects show, drag labels
   call-out style, resize text, choose font and colours.
4. Exports a full-resolution, high-quality JPG with the overlay burned in.
5. When nobody is logged in, shows a public gallery of the latest annotated images with a
   hover-to-reveal overlay.

Why it exists: nova's own annotation overlay is unreadable (fixed tiny font, overlapping labels,
no control). Desktop tools (Siril, ASTAP) either can't solve processed JPGs reliably or throw
away the colour grade. Nothing lets you annotate the image you actually finished.

## 2. Users

- **Owner** — the single admin. Installs the container, sets a password on first run, uploads
  images, edits annotations, exports. There is exactly one owner account.
- **Visitor** — anyone hitting the URL logged out. Read-only gallery.

No multi-user, no roles, no invites in v1.

## 3. Non-goals for v1

- Local/offline plate solving (ASTAP, solve-field). Nova only. Solver is behind an interface so this can be added later.
- Linear FITS input, stretching, or any image processing.
- Email, password reset by email, OAuth.
- Multiple owners or per-image permissions.
- Mobile-first editor. Every page must fit a phone's width without a horizontal scroll (pinned by
  `frontend/e2e/layout.spec.ts` at 390 px). The editor is laid out for a desktop, but it no longer
  assumes a mouse: § 6.5 says what a finger does, enough for small corrections from a phone.

## 4. Tech stack

| Layer | Choice | Why |
|---|---|---|
| Backend | Python 3.13+, FastAPI, uvicorn | Pillow and the nova API client are Python; FastAPI gives typed schemas and OpenAPI for free. |
| Storage | SQLite (stdlib `sqlite3`, explicit SQL, `PRAGMA user_version` migrations) + filesystem | One container, one volume. Nothing to administer. *M1 note:* no ORM; three tables did not justify the dependency. |
| Frontend | React 19 + TypeScript + Vite, react-router | Interactive canvas editor needs real state management. |
| Canvas | react-konva (Konva.js) | Draggable text, hit-testing, zoom/pan, and export-parity math are all easier than raw Canvas 2D. |
| Gallery viewer | OpenSeadragon | Deep zoom over pre-cut tiles (§ 5.5): tile loading, level choice and pinch are its whole job. Loaded lazily, never by the editor. |
| State | Zustand | Small, no boilerplate. |
| Export render | Pillow (server) | Guarantees full-res output regardless of client GPU/memory. |
| Auth | Stateless HMAC session cookie, `hashlib.scrypt` password (§ 10) | Standard library only; a password reset re-keys every session. |
| Container | Multi-stage Dockerfile, `python:3.15-slim` final | Node only in build stage. |
| CI | GitHub Actions → GHCR | Public image `ghcr.io/ddovidenko/astrocaption`. |

## 5. Core flows

### 5.1 First run (install)

1. Owner runs `docker compose up`. Container starts, finds no `data/config.json`.
2. Every route redirects to `/setup`.
3. Setup page (one screen, WordPress-style): choose password (twice), paste nova API key
   (optional here, can be set later), site title. Submit.
4. App writes `config.json` (password hash, random session secret, key, title) and redirects to login.
5. `/setup` returns 404 forever after.
6. Headless installs set `ASTROCAPTION_PASSWORD` instead: at startup, when `config.json` has no
   password hash, the app performs step 4 with that password. The variable is read once and never stored.
7. A `config.json` that exists but cannot be parsed is **not** "not set up": setup stays closed
   (`POST /setup` answers 409, or 500 when the server could not read the file at all: permissions, I/O),
   login is refused, and `/api/health` carries `config_error` so the owner can fix or delete the file.
   `config_error` is a fixed plain sentence ("config.json is not valid JSON; fix it, or remove it and run
   setup again (removing it resets the owner password)"); the parser's reason and the file's path go to the
   server log only.
8. A `config.json` holding only one of `password_hash`/`session_secret` cannot authenticate anybody, so it
   reopens setup; setup writes both halves fresh and merges them into whatever else the file holds.
   Concurrent setup submissions are serialised: the first wins, the rest get the 404 of step 5.

### 5.2 Upload & solve

1. Owner uploads a JPG (also accept PNG/TIFF; convert to RGB internally). Max size configurable, default 60 MB.
   The upload panel is also a drop target: dropping one image on it starts the upload at once with the
   title typed so far; several files, or one the picker would not accept, are refused in plain words (#149).
   A file larger than one chunk (`ASTROCAPTION_UPLOAD_CHUNK_MB`, default 16, reported as `upload_chunk_mb` on
   `GET /config`) goes up as a chunked upload (§ 8, `/uploads`): one session, the chunks in order, each request
   under a proxy's body cap (Cloudflare's free plan: 100 MB), then a finish that stores exactly what a single
   request would have (#166). Nothing is stored until the finish, so Cancel applies to the whole transfer.
   The page shows upload progress (bytes sent) and then "Processing…" while the server writes the derivatives.
   A Cancel button beside the bar aborts the request while bytes are still going out and clears the
   form without an error; it is withdrawn once every byte is sent, because the server then stores
   the file whatever the browser does (#80).
2. Backend stores the original untouched at `data/uploads/<id>/original.<ext>`, generates a
   2048-px preview JPG and a 400-px thumbnail.
3. Backend submits to nova (async job). Status page polls. Typical 30–120 s.
   *M1 note:* what is uploaded is `solve.jpg`, a ≤ 3000 px JPEG copy; nova's pixel coordinates and radii
   are multiplied by `solve_scale = original_width / copy_width` at ingest so everything stored is in
   original pixels. Solves run one at a time through an in-process queue. A row stays `pending` (previous
   nova ids and links intact) until nova accepts the upload, then becomes `solving` with the new ids, so a
   restart resumes exactly the in-flight submission and never re-uploads it; transient nova errors while
   polling are retried until the 15-minute deadline (configurable, `ASTROCAPTION_SOLVE_TIMEOUT_SECONDS`); scale hints are stored on the row; deleting an image
   mid-solve drops the job. Uploads whose `Content-Length` exceeds the limit are refused before the body is read (chunked
   uploads hit the same cap while streaming). Uploads are capped at 300 megapixels regardless of file size, 16-bit greyscale
   PNG/TIFF is rescaled rather than clipped, and JPEGs with a multi-picture (MPO) segment are accepted.
   Every solve uploads a copy to the owner's own nova account (never publicly listed) and only the latest
   one is linked from the card. nova has no way to delete an upload, so every copy stays there; the setup
   page and the config page's Solver section say so where the key is entered (#1, #113).
4. On success: store WCS header (`wcs.fits` text), the nova job ID, and nova's annotation
   list (`/api/jobs/<id>/annotations/`) as `nova_annotations.json`. Every object gets a stable local ID
   (assigned by descending radius, then name). *M1 note:* nova returns one designation per deep-sky
   object (`NGC 1976`) and `"ι Ori / 44 Ori"` plus a proper name for bright stars. The app splits the
   star names and appends aliases from a bundled OpenNGC-derived table (`backend/app/catalog/names.json`:
   Messier, Caldwell, common names and a few more catalogues; M 102 is read as NGC 5866, not as
   OpenNGC's duplicate of M 101, #302). The aliases are attached at solve time and stay as
   stored: a later table that renames an alias or moves it to another object reaches a solved
   image only through Re-solve, since a stored name does not record whether nova or the table
   supplied it (#309, accepted). Entries are never merged: nova places
   NGC 1980 and ι Ori at the same pixel and they are different objects. The label's primary line is
   chosen by the style's *name preference* (§ 6.3).
   Then the **local catalogue** is looked up (#17): `backend/app/catalog/objects.json` (Sharpless, Barnard,
   LDN, LBN, and PGC galaxies with D25 ≥ 1′, built from CDS VizieR tables by `make objects-catalog`, see
   `CDS-ATTRIBUTION.md`; plus a five-row supplement of Messier and Caldwell objects that neither nova nor
   those tables report, so both lists can be completed (#302): M 40, M 45, C 14 as one position between
   the Double Cluster's two halves, C 41 and C 99) is projected through the stored WCS (`app/wcs.py`, TAN + SIP in plain Python; the
   recorded fixtures pin it to nova's own pixels within 0.5 px). Every row whose centre lands in the solve copy
   is a hit. A hit sharing a name with a nova object joins it (names appended; nova's position and radius
   stay), as does a hit of the same kind within half the smaller radius of a nova object's centre; the rest
   are appended after nova's ids, by descending radius then name, capped at 5 000 labels. Two exceptions
   keep distinct objects apart: a group designation (Arp 270 is the pair NGC 3395/3396) is carried as a name
   but never joins objects, and dark nebulae (Barnard, LDN, the supplement's Coalsack) never join by position (B 168 sits inside the
   Cocoon and keeps its own label). The catalogue is an add-on: a header the projection cannot read, or any
   failure of the lookup, is logged and the image keeps nova's objects alone, unstamped. The row records the catalogue
   version it was looked up against (`objects_catalog`); at startup, before requests are served, images whose
   stamp is behind the shipped version are looked up once more, additively: existing labels keep their
   position, state and overrides (the re-solve rematch), only new objects are placed, and their export then
   reads as out of date. A lookup that only adds names to existing objects stores the names and leaves the
   labels as they are; the export reads as out of date all the same, because the content hash covers the
   objects' names (#217). An image whose lookup fails is logged, left as it was and unstamped, and the
   server still starts. Never contacts nova.
5. Owner lands in the editor with all objects present but **only objects above a size
   threshold enabled** (radius ≥ the owner's `min_label_radius_percent` of the image width, default
   0.4 %, bounds 0–10, set on the config page or pinned by `ASTROCAPTION_MIN_LABEL_RADIUS_PERCENT`;
   0 draws every object with a known size; it applies to new solves, to objects new to a re-solved
   document and to the catalogue backfill, never to a stored layout (#211); plus all named bright stars, plus
   non-stellar objects nova returns with radius 0: there the radius means "no size known", not
   "small", so NGC 206 in M 31 is enabled like any other NGC entry. Decided 2026-09-11, #9).
   `hd`-type stars have radius 0 and are therefore hidden by default (see § 14). Catalogue objects always
   carry a radius, so a small galaxy arrives listed but off and a large dark nebula arrives drawn.
   A queued or solving card says how long it has been so ("since 3 minutes ago", from the row's
   `updated_at`, which the worker refreshes on every write). A row still `solving` with no word for a
   whole solve timeout is stuck (the process restarted without re-queueing it, or a last-resort
   guard dropped it): the card says so and offers Re-solve again, and `POST /images/{id}/solve`
   accepts it under the same rule, refusing (409) only while the worker is on the row or has it
   queued. `GET /config` carries the timeout as `solve_timeout_seconds` for this (#80).
6. On failure: show nova's job log link and let the owner retry, optionally with hints: focal
   length / pixel size (passed as nova's `scale_units` etc.) inline, and behind **More hints** a
   downsample factor (2 or 4, nova's `downsample_factor`) and a position hint — centre RA and Dec
   plus a search radius, in degrees (`center_ra`, `center_dec`, `radius`), which the server
   accepts only as all three together (plain 422 otherwise) (#29). **Check again** is offered only
   after a timeout ("Timed out after…"): it resumes polling the submission and job the row still
   holds, without uploading anything again (#10), and ignores the scale hints — a resume never
   builds a new request, so hints apply to Re-solve. It is never offered after nova reported a
   failure (that job is finished and unsolvable) or after a re-submit failed (the row then still
   carries an *earlier* attempt's ids, which resuming would silently adopt) or after an unexpected
   server error; the row records which of the three it was in `solve_failure` and the API reports
   the verdict as `check_available`. The worker's restart-resume path serves Check again too.

Optional resolve later: "Re-solve" button re-runs step 3 without deleting the annotation layout;
objects are re-matched by catalogue name. If the re-solve fails, the previous layout stays: the card keeps
offering Edit and Export beside the recovery controls (#173), while Publish needs a currently solved row (§ 5.5).

Rename lives in the card's heading (#231): the name is the control (a faint pencil after it is the
hint; it is a button for the keyboard and screen readers), a click turns it into a box with the
name in it, Enter or Save commits it (trimmed, 1–200 characters; empty is refused in plain words),
Escape or Cancel puts the heading back, and losing focus does neither. While a solve is queued or running the new name lands
without stamping `updated_at`, which is the solve's clock then; the solve's end stamps the row. Everything that shows the title (cards, the editor
header, the gallery and its served head tags, the search, the export's download name) reads the
row, so a rename re-exports nothing.
Under the title the card has two pickers, **Telescope** and **Site** (#510), each there only
while Config holds entries for it, with "No telescope" / "No site" first. A change saves at
once (`PUT /images/{id}/tags`). Like a rename it touches the row alone: not the export, its
hash, the gallery copies or the AI overview. The title shows and edits the owner's words
only. The upload panel has the same two pickers, set to Config's defaults for each upload.
**Selecting photos (#513).** Photos are picked on the page and acted on together. Each card
has a tick box at the start of its title ("Select <title>"), and the whole card is the
target: a click anywhere on it that is not on one of its controls (a button, a picker, a
link, a field, a label, the title, which renames) ticks or unticks it, as does a click on
its exported picture, which for that reason is no longer a link to the export (the
"Download full-resolution export" link above it is). A click that ends a text selection
ticks nothing. A ticked card wears the accent outline.
While anything is selected a bar is fixed to the foot of the window (`role="region"`,
"Selected photos"), like Config's unsaved-changes bar: the count ("3 selected"), **Select all
N that match** (every photo the search and filters give, loaded or not; N from a dry run,
offered only when it is more than what is ticked), **Clear**, and the actions **Set
telescope and site…** (while Config holds a telescope or a site), **Publish**,
**Unpublish** and **Delete…**. With all that match selected the count reads "All 55 that match are
selected" and every card shows ticked; unticking one goes back to the cards ticked by hand
before, without that one. A change of search or filter clears the selection; "Show more"
keeps it; a ticked photo that a re-read of the whole list no longer returns leaves it (while
more of the list is still to be shown, a card pushed off the loaded page stays ticked, and
the count says so: "3 selected, 1 not shown"). A card deleted with its own button is
unticked at once. A dialog opened for all that match counts again, and the bar takes its
number (#524): the two never name different totals. An answer to a count that carries no
numbers (an empty body under a 200) is a failed count: the dialog says "The photos could not
be counted. The server answered without any numbers." and offers **Count again**. When a
dialog closes and the bar that opened it is gone (every ticked photo was deleted, here or in
another tab), the focus goes to the line that says what was done, else to the first card's
tick box, else to the list. More than
500 ticked cards switch the actions off with "That is more than 500 photos. Use “Select all
that match” or tick fewer."
**Publish** and **Unpublish** each open a confirm that counts first (`POST
/images/published`, § 8): "Publish 4 photos? 2 will be skipped: 1 is not solved, 1 has no
export yet.", "Unpublish 5 photos? Visitors will no longer see them.", or, when nothing
would change, a sentence that says so and only Close. The write is held to those numbers
and to the photos behind them (`seen`, § 8) as the tag dialog's is, and each photo that changes gets what its own Publish button would
do (its tiles, its AI overview). Afterwards the selection is cleared, the list is re-read
and a line above it says what was done ("4 photos published. 2 were skipped: …").
**Delete…** works on photos ticked by hand only. With all that match selected it is
`aria-disabled` and the bar says "Delete works on photos you ticked yourself, not on “all
that match”. Clear, then tick the ones to delete."; a ticked photo that is not on the page
is left out, and the confirm says how many ("1 selected photo is not shown here and is left
alone."). The confirm counts first (`POST /images/delete`, § 8): "Delete 3 photos? Their
files, labels and gallery copies go with them. This cannot be undone.", then, when some are
published, "2 of them are published and will leave the gallery."; its button, in the danger
style, reads "Delete 3 photos", and the focus starts on Cancel. When none of the photos
exists any more it says so and offers only Close. The delete is held to the numbers shown,
as the other actions are; afterwards the line above the list reads "3 photos deleted.",
and only the deleted photos are let go of: one that was left alone stays selected. When
none of the selected photos is on the page the confirm asks the server nothing and says
"None of the selected photos are shown here, so there is nothing to delete. Show more of
the list to find them, or clear the selection."
**Set telescope and site…** opens a dialog for the ticked photos ("For the 3 photos you
selected.") or for **every photo the current search and filters give**,
not only the cards loaded (`POST /images/tags`, § 8): "For the 30 photos that match the search
and filters." or, with neither, "For all 30 photos." It has the two pickers, each starting on
"Leave as it is" with "No telescope" / "No site" next, and one tick, "Remove the telescope and
site from the end of titles that already have them". The server counts after every change
(a dry run) and the dialog says what would happen before the owner can confirm: "25 of 30
photos change telescope or site. 3 titles are shortened.", or "Nothing would change.", in
which case the confirm button ("Set for 30 photos") stays off. A title is shortened only when,
trailing spaces aside, it ends with exactly ` (Telescope @ Site)` for the telescope and site
that photo has after the change (` (Telescope)` or ` (Site)` with one of them), spelled as in
Config; a title that would be left empty is kept. All the photos change or none do, and there
is no undo: the dialog says so when the tick is on. The write is held to the numbers on the
page: if its own numbers come out differently (a photo was uploaded or changed since they
were counted; the numbers are compared, not which photos), nothing is written, the dialog says
`The photos have changed since they were counted. Check the numbers again.` and counts again.
A write that got no answer says that the photos may or may not have been changed, and is
counted again too; a count that failed has a "Count again" button. "No telescope" / "No site"
leaves alone a photo whose stored telescope or site Config has lost (it reads as none
already, and the entry can still be restored). Afterwards the page re-reads the list and
says what was done, also when the changed photos no longer match the search; the line goes
with the next search. Cancel has the focus on opening, Tab stays in
the dialog, and Escape or a press outside cancels, except while the set is being written.
Delete asks for confirmation in the page, not in a browser dialog; so does the editor's
"Reset positions" (§ 6).

### 5.3 Edit (see § 6)

### 5.4 Export

1. Owner clicks Export. Chooses the JPEG encoding and optionally a scale (100 %, 50 %). The default,
   **match original**, reuses the uploaded JPEG's own quantisation tables and chroma subsampling
   (progressive, Huffman-optimised): the export lands at about the input's size with the smallest
   possible generational loss (measured 56 dB PSNR on a Lightroom q100 export, versus 48 dB at q95 and
   a 60 % larger file at q100). A quality of 50–100 can be forced instead (4:4:4 chroma); PNG/TIFF
   sources default to quality 95.
2. Server renders with Pillow from `original` + `annotations.json` + font file. Never from the preview.
   The original's ICC profile is copied to the export. Nothing else the upload carries is:
   every file the app makes from an upload (previews, thumbnail, the copy sent to the solver,
   export, tiles, visitor copies) holds its pixels and its colour profile only, with no EXIF
   and no JPEG comment (#441: Pillow would otherwise write the comment of the opened file
   into each JPEG saved from it). Files made by a release before that fix keep a comment
   they were given until they are made again.
3. Result stored at `data/renders/<id>/annotated.jpg` and served as a download. Re-export overwrites.
   *M1 note:* `POST /export` is synchronous (returns when the file is written; a few seconds for a
   60 MB source) and also writes `annotated_preview.jpg` (≤ 2048 px) for the gallery and the M1 page.
4. The page says when an export is out of date (#91): the export records the content hash of the
   document it rendered (`images.exported_hash`, `ImageOut.exported_hash`; the hash of the stored
   style and labels text and of the objects' names the label text is built from (#217),
   `Annotations.content_hash` on every GET/PUT response), and the export is current only when that
   equals `ImageOut.annotations_hash`. By content, never by version or
   clock: an undo back to the exported document is a new version with the same content and reads
   as exported again, while a save that lands during the render is a different document. An
   export made before the column existed reads as out of date until the next export. The image
   card shows an "Export out of date" badge next to the download link, and the export time reads
   as a relative time ("exported 3 minutes ago"). The download link stays valid; only the badge
   changes.

### 5.5 Publish

- Each image has `published: bool`. Default false. Publish and Unpublish live on the image card.
  An exported image's card is led by its annotated preview (#509): beside the card's text in a
  wide window, over it to 760 px; a card with no export has no picture. The gallery's cards are
  panels with the picture to their edges and the title and day under it.
- Publishing needs an export: `PUT /images/{id}/published {published: true}` is refused (409,
  `Export the image before publishing it.`) unless the image is solved and `annotated.jpg` exists.
  Unpublishing always works. A published image stays published across re-exports and re-solves,
  but the gallery serves only rows that are currently `solved`, so it drops out while a re-solve
  runs and returns when it succeeds; visitors then see the old export until the owner exports again.
- Gallery shows published images only, newest first, 24 at a time: a "Show more" link at the
  foot appends the next 24 without leaving the page. It is a real link (`?before=<id>`), so a
  crawler that runs the app can follow the chain and a visitor who opens one starts from that page.
  The owner's Images page pages the same way; its 3-second poll re-fetches as many cards as are
  shown. A search box above both lists finds an image by its title or by any catalogue name of
  any object in it, case- and space-insensitively ("m27", "M 27" and "NGC 6960" all work); the
  owner's list adds status chips (Solving, Failed, Solved) and visibility chips (Published,
  Unpublished). Both lists add kind chips (Galaxies, Nebulae, Clusters, Stars, Other: an image
  with at least one object of that kind, as the Objects tab buckets them) and an upload-day
  range (From, To: native date inputs, UTC days, both inclusive; like the search box they
  report after a short pause, since typing a year emits a value per digit). The search and chips live in
  the URL (`/gallery?q=veil`), so a result is
  linkable and a reload keeps it, and the Show more link carries them so a followed page stays
  inside the result set; changing a filter starts again from the top. Both pages start from the
  page a followed link names (the owner's too, and its refreshes keep that start); when that
  page is gone (its image deleted or unpublished), the cursor leaves the URL and the list starts
  from the top. An upload drops the cursor as it drops the filters. Both lists also take
  `?entry=<catalogue>:<designation>` (`/gallery?entry=messier:M 42`), the exact filter a
  Catalogues card links to (§ 5.6): it shows as a pressed chip "M 42 ×" in a group labelled
  Catalogue, removed by pressing it or by Clear; there is no way to pick an entry on the list
  itself, and a value naming none of the four catalogues reads as no filter. An active search with no
  result says "Nothing matches." (owner: "No images match.") next to a Clear button. An upload
  clears the owner's search and chips, so the new (pending, unpublished) card is in view. The
  bar is one panel: the search box, then the labelled groups (Kind, and the owner's Status and
  Visibility) and the Date range, two native date inputs joined into one control. On a phone
  (≤ 640 px) the groups collapse behind a Filters button that counts what is set (the search box
  stays), so the first card's buttons stay above the fold; the collapse does not open by itself.
  Hovering with a mouse swaps the preview
  to the annotated preview. A click or a tap opens the viewer (below); a finger cannot hover, so on
  a touch screen the list shows the plain pictures and the labels are the viewer's switch (#386). Every card, on both lists, names a day, and so does the viewer: the day the photo was
  taken when its file says (#535: the date of the uploaded file's EXIF `DateTimeOriginal`, the
  camera's own clock, read once at upload and never anything else from the file's EXIF), as
  "taken 18 Sep 2026", else the upload day (UTC), as "uploaded 21 Sep 2026". The Images card
  names both when it has both. The From/To range selects on the day taken when there is one and
  on the upload day otherwise; the order of both lists stays newest upload first. A gallery
  card also names up to three of the catalogue entries labelled on the photo as chips (Messier
  first, then Caldwell, Sharpless and Barnard, each by number; "+N" for the rest), each a link
  to the gallery filtered to that entry, and shows the signed-in owner a pencil over the
  picture's corner that opens the photo's editor. Every grid card shares one 3:2 box (a portrait image is letterboxed
  on black) and long titles wrap inside their card; only the viewer uses the image's own
  proportions.
- **The viewer** (`/gallery/:id`, #303) shows one published image filling the window: the site
  header is put away on this route, the page does not scroll, and "← Gallery" or `Esc` leads
  back to the list. The picture opens fitted to the window and zooms (wheel, pinch, double-click
  or double-tap, `+` `−`) and pans (drag) down to its own pixels and no further, drawn from the
  zoom tiles (§ 7) over the 2048 px preview, which stands in wherever tiles are missing. A
  picture whose tiles are not cut yet (just published, or exported again) opens on the previews
  alone and zooms as far as they go; the page looks for the tiles again every 5 s, up to twelve
  times, and brings them in under the visitor, who keeps the zoom and the place (#342): the new
  layers are laid over the ones on the stage, which then go. A double-click or double-tap goes round three stops, towards the
  point pressed: from the whole picture halfway in (the geometric mean of fitted and 100%),
  from anywhere in between to 100%, and from 100% back to the whole picture. `0` or Fit returns to the whole picture, `1` or 100% goes as far
  in as the picture gets, its own pixels once tiled; the zoom is always shown as a percentage of
  the full-size picture's pixels. The arrow keys pan a zoomed-in picture by a quarter of what is in view;
  `←` and `→` do so only once the picture is zoomed in (see Previous and Next below). Annotations are a **Labels** switch
  (`L`), on by default, not a hover: both pictures are in the viewer, the annotated one on top,
  and the switch fades it, so the zoom and the position stay. The unannotated picture lies wholly
  under the annotated one, so it is not fetched until it is wanted (#342): when Labels is first
  turned off, or a moment earlier, when a mouse pointer or the keyboard's focus reaches the
  switch. It is slid in underneath, the labels leave once it is there, and it stays for that
  picture. If it will not load, the annotated picture stays as it is, zoom and place kept: a
  visitor who turned Labels off sees the switch go back on with "The picture without labels
  could not be loaded." (or "This image is not published." when that is why), one who only
  reached the switch is told nothing, and the next reach or turn asks for it again. With Labels off, a picture stepped to opens with both. By default the unannotated picture is served
  at preview size only (the original is not public), so with Labels off a deep zoom is soft.
  The owner can change that with `public_plain_zoom` (below): the photo without labels then has
  its own tile set, cut from the original upload, and is as sharp as the annotated one.
  The bar (back link, title, upload day, Labels, a link to download the full-resolution
  annotated export with its pixel size, which with Labels off is the photo without labels
  where `public_plain_zoom` allows it (#437, below) and the annotated export otherwise; at ≤ 640 px the day and the size are left out and the
  title is cut with an ellipsis, whole in its tooltip) and the zoom controls float over the
  picture and fade after 2.6 s without a pointer move, press, wheel turn or key; they stay
  while one of them has keyboard focus or the pointer rests on one, and a press that brings
  them back does not also activate the control under it. Ctrl/Cmd key combinations stay the
  browser's. A zoom control that has run out is `aria-disabled`, so it keeps the focus. A
  viewer left open across a re-export reads the item again when a tile fails (at most every
  5 s) and follows it the same way, zoom and place kept: to the previews while the new tiles are
  cut (a zoom further in than they go comes back to their limit), then to the tiles. A tile that
  fails for any other reason is asked for twice more, 2 s apart; given up on, it leaves the
  preview showing through, and the visitor is told once for a handful: "Part of the picture
  could not be loaded. Reload the page to try again." (#342).
  Failures are said in the page's words: "This image is not published." when it was
  unpublished meanwhile, "The picture could not be loaded. Check your connection and reload the
  page." when a preview the picture opens with will not load, and "The zoom viewer could not be loaded." with a Reload
  button over the still picture when the viewer's own code does not arrive.
  The viewer is OpenSeadragon (BSD-3-Clause), fetched only when a picture is opened; its
  licence text is served at `/licenses/openseadragon.txt`.
- `public_gallery_enabled` (config, default true; env `ASTROCAPTION_PUBLIC_GALLERY`) switches
  the whole public surface off: every `/api/gallery` route answers 404 and the logged-out `/`
  shows only the site title and a sign-in link. While it is on, a visitor's navigation is
  Gallery, Catalogues, Log in; while it is off, Log in alone. While it is off nothing reads
  an image's gallery copies (its zoom tiles, labelled and not, and its stamped previews and
  download), so none are kept (#341): the tile worker queues nothing (not at a publish, an
  export, the owner's Retry or another setting's change) and drops a job that was waiting;
  switching it off removes the copies that exist, in the background and never under a cut
  (`renders/<id>/tiles` and `renders/<id>/public` only: never the original, the export or
  the owner's previews); a start with it off does the same. Switching it on queues whatever
  is missing, stamped previews first, and until an image's are made a watermarked gallery
  leaves that image out, as after a watermark change. Switched on again before the removal
  has begun, the copies are kept; switched on again while it runs, what went is queued.
- **Watermark** (#303; config `watermark_enabled` default false, `watermark_text`,
  `watermark_corner`, `watermark_font`, `watermark_size`, `watermark_opacity`; the config
  page's Watermark panel, with a "Use this site's address" button for the text, a font select
  offering the bundled fonts as the label style's does, a size select, an opacity slider
  and a sample drawn by the server). While it is on and has a text, every
  picture a visitor gets at 2048 px or more carries that one line in the chosen corner: the
  two previews, both tile sets and the download. The 400 px thumbnails do not. The mark is a
  last step on visitor copies (`app/watermark.py`), outside both renderers: white at the owner's
  opacity (#344: 30 to 100 % in steps of 5 on the page, 70 unless set; the floor keeps a mark
  a mark) over a soft dark edge whose strength follows it, in the bundled font the owner picked (`Inter-Regular.ttf`
  unless set; a saved font that is no longer bundled is replaced by it, with a warning in the
  log), its size a named step (#344: Small 1.5 %, Medium 2.2 %,
  Large 3.2 %, Extra large 4.5 % of the picture's shorter side; Medium unless set), inset from the corner by that size, and set smaller if the line would exceed
  90 % of the width. The editor, the export, `annotated.jpg`, the previews the owner sees and
  the original are untouched, and the owner's routes serve them as before.
  The stamped copies live beside the tiles (§ 7) and are made by the tile worker: each
  image's stamped previews first, for every waiting image, then its stamped download and its
  tiles, cut from the stamped pictures. **Never a clean copy by accident:** while the
  watermark is on, an image without stamped previews is not in the gallery at all (list, item,
  files, neighbours, head tags) for the moments until they exist; without its stamped download
  it has no download link; tiles are served only when current. A copy stamped with an earlier
  text, or from an earlier export, is still stamped, and is served until its replacement is
  swapped in. Saving a changed text, corner or font re-makes everything for every published image;
  switching the watermark off serves the owner's files with that save, removes the stamped
  copies in the background and cuts the tiles again without the mark. A stamp that fails is
  logged and leaves the image without that copy, never with a clean one.
  The text is one line (no control characters or line separators; no-break spaces and the
  joiners some scripts need are fine) and must leave ink: a text the font draws nothing for
  is refused at the save and by the sample (422 `The watermark text has nothing that can be
  drawn. Nothing was changed.`), and `stamp` raises for one rather than pass a clean picture
  on. One rule, `public_files.listable`, decides what every public page shows of an image:
  the list, the item, the files, the neighbours, the Catalogues pages, the sitemap and the
  head tags; under a watermark the link-preview picture's address and the tiles' addresses
  name the stamp, so they change with it. **Switched on but unusable** (`watermark_enabled`
  true, or not a JSON boolean, with no usable text: only a hand edit of `config.json` gets
  there) is not "off": the gallery shows nothing, what was stamped is kept, and the log says
  so at every start, until the text is back or the switch is off.
- `public_plain_zoom` (config, default false; env `ASTROCAPTION_PUBLIC_PLAIN_ZOOM`; the config
  page's "Unlabelled zoom and download" checkbox, under "Public gallery" and unavailable while that is off)
  lets visitors zoom the photo without labels at full resolution (#303) and download it (#437). It publishes the
  original's pixels of every published image, as tiles and as one full-size JPEG kept with
  them (`download.jpg` in the unlabelled set: the same decoded pixels, with the watermark when
  there is one, encoded anew at quality 92 with the original's colour profile and a JPEG
  upload's chroma subsampling, 4:4:4 for any other upload; nothing else the upload carried,
  such as EXIF or a JPEG comment, goes in, nor into the tiles). A picture with a side over
  65,500 px, which no JPEG can hold, keeps its unlabelled zoom and has no such download. The
  file itself is still never served and never modified. The download is made, replaced and
  removed with the set, so one switch decides both; an unlabelled set cut by a release before
  #437 holds no download, reads as not current, and is cut again at the next start. An unreadable value, in the file or the environment, means off. Switched
  on, the unlabelled set of every published image is cut in the background (and from then on
  with each publish); switched off, the gallery stops naming and serving those tiles with that
  save and the sets are removed in the background, or at the next start. A removal that
  finds the setting on again keeps the sets. The unlabelled set is read from the original as
  the preview is (a 16-bit or float picture is scaled from its full range), and is not cut
  after an annotated cut that failed. A value changed by a hand edit of `config.json` is
  honoured for serving at once and for cutting and removing at the next start.
- **Gallery copies and what the owner is told (#333).** A published image's *gallery copies*
  are what the tile worker makes of it: its annotated tiles; with a watermark, its stamped
  previews and stamped download; with unlabelled zoom, its plain tiles. The owner's `ImageOut`
  carries `gallery`: null when nothing of the image is public (not published, no export files,
  the public gallery off, a watermark on with no text), else `{state, effect}`:
  - `state`: `ok` (every copy the settings ask for is current), `preparing` (something is not
    current and the image is queued, being worked on, or waiting for its retry), `failed`
    (something is not current and the worker has given up on it).
  - `effect`: what visitors lack meanwhile, the first that applies, null when `ok`: `hidden`
    (a watermark is on and there are no stamped previews, so the image is not in the
    gallery); `outdated` (the stamped previews are an earlier export's or an earlier mark's,
    and are what visitors see); `no_zoom` (the annotated tiles are not current; the viewer
    shows the 2048 px preview); `no_download` (the stamped download is not current);
    `no_plain_zoom` (the unlabelled tiles are not current).
  The response never carries the reason: the traceback is in the server log at each failed
  attempt (`tiles: cutting … failed`, `tiles: stamping … failed`), and `tiles: giving up on …`
  marks the point of giving up. A failed attempt is tried **once** more on its own after 60
  seconds (`tile_worker.RETRY_DELAY_SECONDS`); both of an image's queue stages failing in one
  pass are one attempt. After a second failure the image is `failed` until it is queued
  again: by the owner's retry, a publish, an export, a watermark or unlabelled-zoom change, or
  a restart. Failures are kept in memory only (a restart queues everything missing anyway),
  together with what the settings asked for at the time, so a failure to stamp is not held
  against an image once the watermark is off. An image that lacks something while nothing is
  queued for it and no failure is remembered (a stamped file deleted by hand) is queued when
  its state is read, and reads as `preparing`: this is the one owner GET with a side effect.
  A stamped set counts as present, for the gallery and for the worker, only with its picture
  files (`preview.jpg` and `annotated_preview.jpg`; `annotated.jpg`), not on its `meta.json`
  alone. An export that fails after its render queues a published image, since the file may
  have been replaced with its stamp unwritten. A visitor is offered the download only while
  its stamped file is on disk.

  **On the Images page.** A published image's card carries one line under its badges while
  the state is not `ok`. Being made is quiet (muted): "Not in the gallery yet: its
  watermarked copies are being made." for `hidden`, "Preparing the gallery copies…" for
  every other effect. Given up on is in the error colour with a **Retry** button, one
  sentence per effect: "Not in the gallery: its watermarked copies could not be made.",
  "Visitors still see the previous version: its watermarked copies could not be re-made.",
  "No zoom for visitors: its zoom tiles could not be made.", "No download for visitors: its
  watermarked download could not be made.", "No zoom or download without labels for visitors: its tiles
  could not be made."; its tooltip points at the server log. While any image is `failed`,
  wherever it is in the list, a notice above the filters says "N published images have a
  gallery problem." with **Show them** (sets the list's `gallery=not_ready` filter, shown as
  a removable chip "Gallery copies not ready" and kept in the URL like the others; never
  handed to the public viewer) and **Retry all**. The page's 3-second poll follows cards that
  are `preparing` as it follows running solves, and re-reads the count on every tick while
  its `preparing` is above zero, on screen or not; a changed `failed` number refreshes the
  list. A first failure while the page sits open with nothing preparing is seen at the next
  refresh.
- **AI overviews on the Images page (#385, § 7).** While the feature is on, a published image's
  card says how its overview stands on one line under the gallery copies line, from the
  image's `overview`: "AI overview: being written…", "AI overview: waiting to be written.",
  "AI overview queued. " and the sentence it waits on (next month's budget, the public
  gallery being off), or, as an error with **Retry**, "AI overview could not be written: "
  and the reason. A ready overview, none, and a photo the feature does not cover say
  nothing. Retry sends `POST /images/{id}/overview`; a refusal is the card's error. A card
  can show both Retry buttons, so each has a spoken name that says which ("Retry gallery
  copies", "Retry AI overview") while the visible word stays Retry. The
  3-second poll also follows a card whose overview is being written or queued with nothing
  holding it, and not one that waits on a reason. What stops the whole queue (`GET
  /ai/status`: no credits, a refused key) heads the page as "AI overviews are paused. " and
  the sentence, with a link to **Config**; it is read with each reading of the config, and a
  read that fails leaves the last one standing.
- Routes: signed out, `/` is the gallery; `/gallery` and `/gallery/:id` work signed in and out,
  so the owner sees what visitors see (plus, in the viewer, their own strip under an AI
  overview, § 5.5 below); `/login` is unchanged.
- Crawlers and link previews (#187): the server fills the shell's head for `/`, `/gallery` and
  `/gallery/{id}` before the app runs: `<title>` (`{title} · {site title}` on an image page),
  a description (the enabled labels' names as the export prints them, at most eight, then the
  upload day), a canonical link, Open Graph tags with the annotated preview as the image, and a
  Twitter card. Any gallery URL with a query string (search, chips, dates, `before`) is canonical
  to the plain `/gallery`, with no `noindex`, so the chain stays followable and the index holds
  one gallery. An unpublished or unknown id, a missing export, and the gallery routes while the
  gallery is off serve the plain shell with status 404 (`/` stays 200: it is also the sign-in
  landing and the owner's page). `/sitemap.xml` lists `/gallery` and every published image with
  `lastmod` from its export time (empty with the gallery off); `/robots.txt` names it and keeps
  crawlers out of the owner routes and the owner API while allowing `/api/gallery` (the
  list itself, asked for with no slash after it, and everything under it; #448) and
  `/api/health`, which the preview-card image and a rendering crawler need. Behind nginx the
  proxy must forward `Host` (INSTALL), or every absolute link names the upstream address. The
  app sets the same title on the viewer when a visitor navigates to it in-app.
- A photo's address (#449): its page is `/gallery/{slug}-{short}`, for example
  `/gallery/m37-salt-and-pepper-cluster-seestar-s50-pro-cherry-springs-pa-0f502194`. `slug` is the
  title with accents dropped, in lower case, every run of anything but `a-z0-9` one hyphen,
  at most 80 characters, cut at a hyphen; a title with no ASCII letter or digit has none and
  the address is `/gallery/{short}`. `short` is the first eight hex digits of the image id,
  or as many more (in fours) as it takes for no older image to start the same way, so an
  address already given out never comes to mean a newer image. The words are for reading and
  the short id finds the photo: an address is read by what follows its last hyphen (at least
  eight hex digits, any case; where several images start so, the one whose own short id it
  is, else the oldest), and a whole image id, the address before #449, still reads. Nothing
  is stored, and the rule lives in `backend/app/addresses.py` alone: the API hands each
  photo's address to the app as `path` (§ 8), which links to it and never builds one.
  Exactly one address answers 200. Any other address of a photo a visitor may see (its id,
  an older title's words, other words, another case, any of these or the current one with a
  slash or several after it; #475) is a 301 to the current one, as a path,
  with the query string kept and `Cache-Control: public, no-cache` (a rename there and back
  must not leave a browser two moves pointing at each other). A photo a visitor may not see
  is the plain shell with 404 whatever the address, never a move, which would say it is
  there. The canonical link, `og:url`, the JSON-LD `url`, `/sitemap.xml` and the links in
  the server's page text all name the current address; after a rename the old one moves
  there, so the index follows. In the app the route is `/gallery/:ref`: it finds the image
  from what the app was told (a gallery card, the viewer's neighbours) or, for an address it
  was not told, by asking `GET /api/gallery/{ref}` once and handing the viewer that item;
  and it keeps the address bar on the photo's current address (opened by id or by older
  words inside the app or under the Vite dev server, or renamed while open): replaced, the
  list's filter kept, no history entry. Catalogue cards still link to the filtered list, and
  the owner's pages (`/images/{id}`) are unchanged.
- A photo's telescope and site for visitors (#510). A published photo that carries a
  telescope or an observing site (§ 5.2) shows them as far as the owner's three Photo details
  switches and each site's coordinates tick allow (§ 7), and `backend/app/tags.py`
  (`public_tags`) is the one place that reads those: every public route, page, address and
  search asks it. An id the config does not hold is no telescope and no site.
  - **Title.** With `public_title_tags` on, the title a visitor reads is the owner's title,
    then ` (Telescope @ Site)`, or the one of them that is shown and set: on gallery cards,
    the viewer, catalogue cards, the browser tab, and every title in the served HTML and head
    tags. The owner's Images page, the editor and the download's file name keep the owner's
    own words, and nothing is written into the stored title.
  - **Address.** The same words follow the title's in the address:
    `/gallery/gamma-cygni-nebula-seestar-s30-cherry-springs-park-pa-0f502194`. The
    telescope-and-site part is kept, up to 40 characters, and the title's words are cut (at a
    hyphen) so the whole stays within 80. Flipping a switch, renaming or re-tagging changes
    the address at once, and the address from before moves to it (301) like any older one.
  - **The photo's page.** With either shown, the viewer's bar has a second, muted line under
    the title: `uploaded 25 Dec 2026 · Seestar S30 · Cherry Springs Park, PA`. A telescope
    with a description is a button that opens the description in a small popover; a site the
    owner ticked is a button that opens its position, `41.6628° N, 77.8236° W` (the stored
    value, at most five decimals); otherwise each is plain text. One popover is open at a
    time. It closes on Escape (which then does nothing else: a second Escape leaves the
    viewer), on a press anywhere outside it, and on a step to
    another photo; the controls do not fade while it is open. The popover opens under the name that was pressed. In a window up to 1100 px wide or 500 px
    high (a phone either way up) the bar's buttons leave the title's column too little room,
    so the line hangs under the whole bar, from the title's left edge towards the window's
    right, and the popover takes the window's width under it; the date is dropped where the
    bar already drops it. With neither shown the bar is what it was.
  - **Served HTML.** The photo's page text gains one sentence after the upload line,
    `Taken with Seestar S30 at Cherry Springs Park, PA.` (`Taken with …` or `Taken at …` for
    one), then the telescope's description as a paragraph. The meta description is
    unchanged. A site's position is never in served HTML, structured data, head tags or the
    sitemap: only in the gallery item (§ 8).
  - **Search.** The gallery's search also finds a photo by its telescope's name while
    `public_show_equipment` is on and by its site's name while `public_show_sites` is on;
    with a switch off that kind has no names, so a search gives exactly what it gave before.
    Descriptions and positions are never searched.
  - With all three switches off (the state after an upgrade) a visitor gets nothing of
    either, and a telescope or site that no published photo carries reaches no visitor at
    all. `backend/tests/test_tags_leak.py` fetches every public route and page under each
    switch and pins this.
- An image page's text (#391): for `/gallery/{id}` the server also writes the page's own
  text into the app's root element (the `<!--app-body-->` marker in `frontend/index.html`),
  for a crawler or a reader without JavaScript: the title as `<h1>`, the annotated preview
  as an `<img>` with its size, the upload day, the AI overview a signed-out visitor may
  read (§ 7: its headings, paragraphs, lists, `https://` links, **Sources**, and "Written
  by AI, {day}. It may contain mistakes.") under "AI overview", every enabled label's name
  under "Labelled in this photo", and a link to `/gallery`. The names here and in the
  description are those the published export carries (its stored label list, § 7), not the
  owner's edits since; an export from before that list was kept is read from the document while
  nothing was edited since, and names no labels once something was, until the next export. The app clears the root when it
  starts, so a visitor sees the viewer, and what the text says is what the viewer shows.
  Until then the text is in the page but not drawn (#424: the stylesheet hides `.page-text`,
  on the gallery list and the Catalogues pages too), so a reload never flashes it; a
  `<noscript>` rule in the shell shows it to a reader whose scripts are off.
  Every value is escaped; nothing the model or the owner wrote is markup. With a ready
  overview the description (and `og:description`) is its first paragraph without source
  marks, whole up to 155 characters, else cut at a word with "…"; without one it is the
  label names as before. The overview is always read as a signed-out visitor would get it,
  whoever asks for the page: none while the feature is off, while "Hide overviews from
  visitors" is on, while a first text is being written, or when the stored text does not
  read (logged; the page is served without it). A written day that does not read is left out.
  The head of an image page also carries one JSON-LD line (#391), a schema.org
  `ImageObject`: `name`, `description` (the page's), `url`, `contentUrl` (the annotated
  preview, as `og:image`), `width`, `height`, `uploadDate`, `isPartOf` (a `WebSite` with
  the site title and `/gallery`) and, when the export carries labels, `about` with a
  `Thing` per label name. It is ASCII JSON with `<`, `>` and `&` written as escapes, so
  nothing in a title can end the script element. In `/sitemap.xml` each image's entry names
  that same picture in an `<image:image><image:loc>` (the image sitemap extension).
- The site description (#448): the owner's own words about the site, a setting on the Config
  page (Site panel: a box of a few lines under the title, with the characters left; at most
  300, stored as one line, every run of white space a single space; empty means none). The
  box counts that one line as the server does, an emoji as one character, and does not cut
  what is typed or pasted: one too long reads `2 over` and the browser stops the save at the
  box with `Shorten the description by 2 characters.` (#475). A character that is not text
  is refused with `has a character that is not text (a control character, or one that is
  nobody's); remove it`. With
  one, it is the `description` and `og:description` of `/` and `/gallery` in place of the
  count ("38 annotated astrophotos"), the first paragraph of the gallery's own text below, the
  `description` of the `WebSite` in an image page's JSON-LD, and one quiet paragraph at the
  top of the gallery's search panel, above the box and set off by a hairline, for the owner and for visitors (plain text, never markup; not
  drawn while the gallery is off). Without one, every page is what it was.
- The list pages' text (#391), in the same root element: `/gallery` carries the site title
  as `<h1>`, the site description when there is one, the count of pictures, a link to each of the newest 500 pictures a visitor may open
  (its title, then the upload day; the sitemap lists every one) and a link to
  `/catalogues`. `/` carries none: it is also the sign-in landing and the owner's page.
  `/catalogues` and `/catalogues/{key}` carry the catalogue's name, its description, the
  entries a visitor may see photographed, in catalogue order, each a link to the newest
  picture that has it ("M 42 (Orion Nebula), in {title}"), and links to the other
  catalogues and the gallery. Entries still missing are not listed, whatever the owner
  shows visitors of them. The other public pages' text is below.

- **The AI overview in the viewer** (#385, § 7): a photo whose item says `overview` is `ready`
  or `writing` has a pill **AI overview** in the bar between Labels and Download (**AI** at
  ≤ 640 px), a toggle with key `O` that says whether the panel is open (`aria-expanded`). In a window at least 900 px wide it opens a panel on the right (a third of the window,
  340 to 480 px) and the stage, bar and controls give it that width, so the whole photo stays
  in view and zoomable, and the bar drops its upload day, key hints and download size (below
  1280 px the words of Gallery and Download too) to keep the title; narrower than 900 px it
  is a sheet over the lower 60% with the photo above, and a bar with the pill in it drops
  the same things (at ≤ 640 px the place in the list too). A window wider than 640 px but
  no taller than 500 px (a phone on its side) has no height for a sheet: there the panel is
  at the side too, 45% of the width, with a phone's compact bar. A
  photo that was whole in the stage is fitted to the new one, a zoomed-in one keeps its place.
  The panel slides in over a quarter second and the stage gives it room over the same time,
  the photo refitted on each frame, so it glides to its new size (no motion under
  `prefers-reduced-motion`).
  The panel has a heading, a close button, the scrolling text (headings, paragraphs, lists,
  links in a new tab with `rel="noopener noreferrer"`, only `https://` ones), **Sources** when
  there are any, and "Written by AI. It may contain mistakes." with the day it was written. It
  never fades. `Esc` closes the panel first and leaves the viewer second; focus goes to the
  panel's heading on opening (not on a step, which leaves it on the arrow) and back to the
  pill on closing; the text is focusable, and while the focus is in it the other keys are
  the text's (the arrows scroll it). A step to another photo keeps the panel open, or closes it when that photo
  has none. While a first text is being written the panel says "The overview is being
  written. This can take a minute or two." and asks again every 5 s (not while the tab is
  out of sight; after ten minutes of asking it stops and says "The overview could not be loaded." with
  **Try again**); "The overview could not
  be written." when that run fails; "The overview could not be loaded." with **Try again**
  when the read fails. When the overview is no longer this reader's to see, the panel and the
  pill leave without a word; if the keyboard's focus was in them it goes to "← Gallery". For a visitor the page only reads: nothing there starts an
  overview.
- **The owner's side of the viewer** (#385): signed in, the viewer also asks how the photo's
  overview stands (`GET /images/{id}`, its `overview`; and `GET /config` once, for the month's
  average cost). A read that fails, a session that ended included, leaves the viewer as a
  visitor has it, with no trip to the login page. The pill is then also there for a
  published photo that has no overview, and the panel ends in a strip under the text, outside
  its scroll: "This photo has no AI overview yet." with **Write the overview**; under a text
  **Regenerate**, which asks first ("Write this overview again? It costs about $0.24 and
  replaces this text.", the month's average, or "It replaces this text and counts towards
  this month's budget." without one; `Esc` there cancels the question only); after a failure
  the reason with **Retry** ("The overview could not be written: …", or "A new overview
  could not be written: …" under a text that stays); "Waiting to be written.", the sentence
  it waits on, or "A new overview is being written." with nothing to press. Each press sends
  one `POST /images/{id}/overview`; a refusal is shown as the server's sentence, any other
  failure as "Could not ask for the overview: …". While the panel is open and an overview is
  on its way (being written, or queued with nothing holding it) the page asks again every
  5 s, one look at a time (one that has not answered after three paces is given up on)
  and none while the tab is out of sight, and stops after five looks in a row that got no
  answer; when its state moves on, the text and the item are
  read again. One that waits on a
  reason is not followed; the state is asked for again each time the panel opens. One
  request runs at a time, also across closing and reopening the panel, and a text that is
  shown stays when a re-read of it fails. After a refusal the state is asked for again. A
  step to a photo without a text does not close the owner's panel: it waits, open and
  empty, until the photo is known to be theirs to write for, and only leaves on a photo the
  feature does not cover (coming back on the next one that has something to show). After
  the Regenerate question the focus returns to the button, or rests on the strip after a
  press; the strip's sentence is a `status`.

### 5.6 Catalogues

A third section beside Images and Gallery (#302): which entries of a catalogue have been
photographed and which are still missing.

- **Previous and Next** (#303): the viewer steps through the list the visitor came from. A
  gallery card's link carries the list's public filters (`q`, `kind`, `since`, `until`,
  `entry`; never the cursor), the viewer asks `/api/gallery/{id}/neighbours` (§ 8) with them,
  and its Previous, Next and "← Gallery" links (and `Esc`) carry them on, so the way back is to
  the same filtered list, from its top. A direct link has no filter and steps through the
  whole gallery. The order is the list's, newest first: Next is the older image, and there is
  no wrap-around at either end. Round arrows at mid-height on the left and right edges step,
  shown only where there is a picture to step to, and "n of N" beside the title gives the
  place in the list (not shown for a list of one, nor for a picture the filter leaves out).
  `←` and `→` step while the picture is fitted to the window (or cannot be zoomed) and pan
  once it is zoomed in; `↑` and `↓` pan it then, and do nothing while it is whole. A step replaces the history entry, so the
  browser's Back leaves the viewer for the list. A neighbour unpublished after the arrows
  were drawn is passed over (#342): the step asks the list again from the picture the visitor
  came from and lands on what is there now, or stays on that picture, which then has no arrow
  that way, where the list has ended. The Labels choice is kept across steps, and
  the next picture's annotated preview is fetched ahead, with its unannotated one while Labels
  is off. While a step's neighbours are being read
  the arrows stay in place and lead nowhere. A read that fails for want of a connection or
  with a server error is tried twice more, 2 s apart; after that, or when the server refuses
  the filter, the picture is shown without arrows and the visitor is told nothing.
- **Finger swipes** (#405): on a touch screen of any size, a finger on a picture that is
  whole in its stage steps through the list. The picture follows the finger sideways; let go
  past a quarter of the stage's width, or on a flick (faster than 0.4 px/ms over at least
  24 px), it slides off that way and the step is the arrow's: to the left is Next, to the
  right Previous, and the picture stepped to slides in from the other side. Short of that
  it springs back. The step is taken once the picture has left, so it is still itself
  while it goes. Both neighbours are read ahead (their items; the next one's preview too),
  so the picture stepped to is usually there at once; one that is not leaves the stage
  empty until it arrives, and the old picture never comes back in its place (#409: that
  looked like a step onto the same picture). While any picture is opening, the viewer's
  canvas, which may still hold the last one, is out of sight and the stand-in preview
  shows. Where the list ends, or while a step's neighbours are being read, it
  follows by three tenths of the finger's travel and springs back. The first 10 px are a
  tap's wobble. A second finger ends the swipe (it is a pinch, the picture's), and a
  zoomed-in picture is never swiped: the finger pans it. So that a swipe has nothing to
  fight, a picture that is whole in its stage does not move under a drag, by finger or
  mouse, and one zoomed all the way out about a point off to one side goes to the middle
  once it has come to rest. Where the AI overview is a sheet (the windows above), a swipe
  up of 48 px or more on such a picture opens it, on a photo that has the pill; a swipe
  down on the sheet's header, or on its text while that is scrolled to its top, closes it,
  the sheet following the finger and closing past a quarter of its height or on a flick.
  The sheet reads a swipe once the finger has gone 4 px.
  Elsewhere in the text a finger scrolls, and a panel at the side is not swiped. No slide
  under `prefers-reduced-motion`: the step and the closing happen at once. A mouse drag
  swipes nothing.
- **Catalogues:** Messier (110), Caldwell (109), Sharpless (313), Barnard (349). An entry is
  photographed when an image has it in the catalogue index (§ 7, `collection_entries`: an
  enabled label on the object or on one at the same spot).
- **Routes:** `/catalogues` shows Messier, `/catalogues/:key` the chosen catalogue; an unknown
  key goes back to `/catalogues`. Both work signed in and out. Signed in the page reads the
  owner's API and counts every solved image; signed out it reads the public API and counts
  only what the gallery would show (published, solved, exported, files on disk). The two
  figures differ while unpublished photos exist; that is intended.
- **Picker:** one tile per catalogue with its title, a "37% complete" badge, a gauge and
  "41 of 110". The percentage is rounded down, so 100% means complete. The selected tile is
  marked (the accent, where the others are cyan; #509); choosing another keeps the
  All / Photographed / Missing choice. Those three are drawn as one pill-shaped control, since
  one of them is on; Tonight (below) is a pill of its own beside them.
- **Grid:** every entry in catalogue order, in the gallery's 3:2 box, at least 200 px wide, two
  columns on a phone (≤ 640 px). A photographed card shows the newest image that has the entry
  (its thumbnail, loaded lazily), a "3 photos" badge when there are several, and is a link to
  the list filtered to that entry: `/?entry=messier:M 42` for the owner, `/gallery?entry=…`
  for a visitor (§ 5.5). A gap is the same box with a star chart in the picture's place, a
  drawing of the kind of object on it (six drawings cover the types the catalogues hold; a
  type without one gets the chart alone), and no link. Every card, photo or gap, carries its
  designation over the picture (#509); the drawing and that number are for the eye, and the
  caption says both.
- **In frame, label off** (owner only, #307): a gap whose object is in one of the owner's solved
  images, with neither its label nor one at the same spot switched on, shows the newest such
  image dimmed in the chart's place with the line "In frame, label off", and is a link to
  that image's editor (`/images/{id}`), where the label can be switched on. It is still a gap:
  not counted, and listed under Missing. This is what a small object in a wide field looks
  like, since its label starts off (§ 5.2 step 5). A visitor's gap never shows it.
- **Card text**, the same on photos and gaps: the designation and common name; the object type
  and constellation; the position (RA to the minute, Dec to the arcminute), the size
  (arcminutes, degrees from 90′) and `mag` where the catalogue has one. A part an entry lacks
  is left out. The magnitude is visual; where the data has only a blue one (twelve Caldwell
  nebulae and galaxies) the card prints it as `mag 7.0 (B)`. Messier and Caldwell values are
  OpenNGC's except where it has none or a plainly wrong one: those few dozen magnitudes and
  three sizes are corrected by hand in the builder (`MAGNITUDE_OVERRIDES`, `SIZE_OVERRIDES`,
  #311).
- **Chips:** All, Photographed, Missing, kept in the URL (`?show=photographed`, `?show=missing`;
  anything else is All). They are drawn whenever gaps are in the response: always for the
  owner, for a visitor only while missing entries are shown. A choice that leaves nothing says
  "Nothing photographed yet." or, for Missing, "Every entry is photographed."
- **Tonight and the good months** (owner only, #444): with an observing site saved, the default one of several (#451; § 7,
  `observer_`), every card, photographed or not, also says what the sky allows from it. The
  browser works it out from each entry's position and the four settings (`sky.ts`); the server
  takes no part and a visitor's page never asks for the settings. The terms:
  *dark* is the Sun more than 18° below the horizon; *tonight* is the dark stretch that
  contains now, or else the next to begin (none at a high latitude in summer: nothing
  qualifies); *what is left of tonight* is all of it before it begins and from now to its end
  once it has; an entry's *window* is the longest unbroken stretch in what is left during which
  it is at or above the minimum altitude, and it *qualifies* when that window lasts at least
  the minimum time. Positions are J2000 precessed to the date, with no refraction; the maths is
  pinned against astropy within half a degree and three minutes (`make sky-vectors`,
  `tests/fixtures/sky/vectors.json`).
  Every card's months come straight after the card's own lines, so that across a row they sit
  at one height whichever cards qualify (#455); what a qualifying card adds comes below them.
  A row's cards share their rows (CSS subgrid): the text block is as tall as the tallest
  card's, so a name or a detail that wraps onto another line does not push that card's strip
  below its neighbours' (#453). A browser without subgrid lays the cards out one by one.
  A card that qualifies has its frame outlined in the accent colour, a **Tonight** pill at
  the frame's top left, and two lines after the months: the window in the browser's time
  zone and habit with the highest altitude in it, `19:10–03:20 · peak 47°` (a window already
  under way starts `now–`), and the path, the 16-point compass direction at the window's
  start, peak and end with equal neighbours merged, `ESE → S → WSW`. Beside the path, in the
  room that line leaves (under it where there is less than 3rem), is the night's **arc**
  (#509), a glance that adds no line to the card: a strip whose width is the night, dusk at
  its left and dawn at its right; the stretch at or above the minimum that the card's window
  is the rest of, as a curve that is higher where the entry is higher, dim where it is
  already gone and in the accent where it is to come; now as a dot in the Moon's cyan; and a
  tick across the curve at the moment the entry crosses the meridian, white until it is
  past, on every entry that crosses while it is up. It is one image, named and titled in
  words: `Tonight, dusk to dawn: up now–03:31 · peak 69°, crosses the meridian at 22:55`
  (`crossed` once it has; `does not cross the meridian tonight while it is up`). The
  crossing is the true one and the words never say "flip": the app does not know the mount.
  The months are a
  strip of twelve, January first: a month is lit (filled and bold) when the entry would
  qualify on the night that begins on its 15th this year, the whole dark stretch counted, and
  this month is outlined. A screen reader hears the strip as words: `Best November to
  February`, `Best in June`, `Best March to April and September to October`, `Good all year`,
  `No month is good enough from here`. An entry whose highest possible altitude, 90° −
  |latitude − Dec|, is below the minimum has one line in its place, `Never above 30° from
  here`. The strip never wraps, also on a phone's two columns.
  The page reads the clock as the settings arrive, every five minutes while it is in view,
  on coming back to it and as a site is chosen (which does not start the five minutes again), so cards lose the mark as the night goes on and gain the next night's
  after dawn. With no site saved, or when the settings cannot be read, the page is the one it
  was, with no message; except under `?tonight=1`, where a filter the URL asks for is not
  dropped in silence: `Tonight is not applied: your settings could not be read.` with a
  **Try again** that reads the settings alone again (#453); while it does the line stays and
  the button reads `Trying again…`, `aria-disabled` and still holding the focus. When the read succeeds the line and its button
  leave the page, and a focus that was on the button is handed on (#485): to the **Tonight**
  chip where the address asks for Tonight, else to the `Planning for` list, and where the
  page has neither, to the pressed Show chip; a focus that had moved elsewhere meanwhile is
  left where it is. The line belongs to the session
  it was read in: signed out and in again on the page, it is not shown for the old failure.
- **Which site** (owner only, #451): with more than one site saved, a line of its own under
  the heading, `Planning for` and a list of the sites in their saved order. The choice lives
  in the address as `?site=<id>`, beside `show` and `tonight`, kept across the four tiles, a
  reload and a bookmark, and never saved; the default site is the address without the
  parameter, and an id that names no site reads as the default and is left as it came.
  Everything the page works out follows the chosen site. With one site there is no list; a
  visitor has none of it. If the settings cannot be read, the line that says so for
  `?tonight=1` says it of the site too (`The site in the address is not applied: your
  settings could not be read.`, or `Tonight and the site in the address are not applied: …`),
  with the same **Try again**.
- **Whose clock** (#451): a site's times are read on its own time zone's clock where the
  browser knows the zone, else on the browser's. Two clocks are the same when they read the
  same at the moment the page last read the time and at every hour of the day after it,
  whatever their zones are called (the times printed are tonight's: on the night one clock changes and the other
  does not, they are two clocks). Where the
  site's is not the browser's: a line under the heading, the picker's when there is one and
  its own for a single site, says `Times are the site's (CAT), 8 hours ahead of
  yours.` (`behind`; `1 hour`; `11 hours 30 minutes`; `15 minutes`; and with both sets of
  letters, `(PDT, then PST)`, when the site's change within the day ahead, whether or not the
  gap to the reader's clock changes with them, #501); a card's window carries
  the zone's letters as they are at the time printed, `21:10–02:35 CAT · peak 72°` (after
  each time on the night the clock changes between them, `9:00 PM PDT–3:00 AM PST · …`, and
  the line then ends `The gap between the two clocks changes within a day.`; the clocks are compared
  at every hour of the day ahead) (its offset, `UTC+2`, where the browser
  has no letters for it in the reader's locale or a few English ones); the altitude chart's
  hours are the site's, and the dialog gives the window on both, the site's first:
  `21:10–02:35 at the site · 1:10 PM–6:35 PM for you · peak 72°`. The month the strip outlines and
  the year it is for are the site's. Where they are the same clock, every line is exactly
  what it was, with no zone on it. A zone the browser does not know: the browser's clock,
  no letters, and `This browser does not know the site's time zone; times are on your
  clock.` in the sentence's place, and again in the altitude chart's dialog; with no window
  to give on both clocks the dialog says `The chart's hours are the site's (CAT).` (`(PDT, then PST)` on the night its clock changes; neither
  on a phone held sideways, where the column has no room and the page has said it). A zone the
  browser knows and will not name gets its offset, worked out (`UTC+5:45`): the letters are
  never left empty.
- **The Moon** (owner only, with a site saved, #458): the page says what the Moon is doing
  tonight and marks the entries it may affect; it decides nothing. What qualifies tonight,
  the Tonight chip and `?tonight=1` take no account of it, and there is no setting for it.
  Worked out in the browser as the rest is, for the chosen site, from a low-precision Moon
  as that site sees it (within about a third of a degree).
  - *The page's line*, under the `Planning for` line or where it would be: a small drawn
    Moon, then `Moon 78% lit, waning · sets 1:40 AM · new in 11 days · full in 25 days`.
    The drawn Moon is the size of the text, lit to tonight's fraction on the side it is
    really lit on (the right while waxing from a northern site, the left from a southern
    one), and is for the eye only. After the percentage, `waxing` or `waning`, or `new` or
    `full` within half a day of one. Last, the whole days to the next new and the next full
    Moon, the nearer first (`today` for under half a day, `in 1 day`). The line is a button:
    pressed, it adds how long since the last of each, the more recent first (`Full 4 days
    ago · New 19 days ago`), and pressed again takes that away; a mouse has the same words
    on hover (not while they are on the page). The phase in words and the days are read at
    the same instant as the lit part, so a full Moon that falls in the coming night is
    tonight's; one that falls between the reading and that instant is `today` in the days
    since, never `1 day ago`. The new and full Moons are found within about half an hour. The drawn Moon
    stays with the words it belongs to: on a narrow window they wrap beside it.
    As to the rest: how much of the disc is lit, as a whole per cent, read in the middle of
    what is left of tonight's dark stretch (by day the Moon is a few per cent off what it
    will be), and the first thing the Moon does in what is left: `sets …`, `rises …`, `up
    all night` or `down all night`; once the night is under way those two read `up until
    dawn` and `down until dawn`, since the Moon may have risen or set already (`up for the
    next 24 hours` where it is dark for days and no dawn is coming, #501). The line is
    announced to a screen reader when it changes, as on a change of site. Where the
    sky does not get dark, or with under a minute of the night left, that part is left out
    and the line is the percentage, the phase and the days. It is
    there on a dark-Moon night too. A time is on the site's clock, with its letters where
    that is not the reader's (`sets 01:40 CAT`).
  - *The mark*: an entry that qualifies tonight wears a cyan-outlined `Moon 34°` pill after
    `Tonight` (under it on a narrow card) when the Moon is **more than 25 % lit**, is **less
    than 60° from it**, and is **up at some moment of what is left of its window**. Both
    numbers are taken as the page prints them, whole: a Moon the line calls `25% lit` marks
    nothing, and no pill reads `Moon 60°`. The
    number is the distance in whole degrees, read once: in the middle of the time the Moon
    is up in what is left of the window. Read as text the pills are `Tonight Moon 34° away`.
    The card's own text is unchanged, and no card is taller for it. The two numbers of the
    rule are fixed.
  - *The dialog* (the altitude chart's, below) has the Moon's altitude as a second curve,
    fainter and dashed, where it is above the horizon, and one line for every entry, marked
    or not (none in the night's last minute, when nothing is left to say it of), under the
    window or the reason: `Moon 78% lit · 34° away · up until 1:40 AM`
    (`rises …`, `up all night`, `down all night`, or `until dawn` as above). For an entry whose window the Moon is
    down for, the distance is read in the middle of what is left of the window; with no
    window, in the middle of what is left of the night. The chart's name for a screen reader
    ends with the same line. The dialog reads its own clock, so its numbers can differ from
    the pill's by a degree or a per cent. On a phone held sideways, up to 840 px wide, it is under the chart, after the window's line.
  - "Up" for the Moon is its centre above −0.8°, the almanac's allowance for refraction and
    the Moon's half-width, so a printed rise or set is within a few minutes of a published
    one at mid-latitudes. Where the Moon skims the horizon (high latitudes) it can be many
    minutes off, or a short rise missed: it is a hint.
- **Altitude chart** (owner only, with a site saved, #444): beside every card whose entry can
  reach the minimum altitude is a round button over the picture's top right corner, named
  `Altitude chart for M 42`. It is the card's neighbour in its grid cell (`.catalogue-cell`),
  never inside the card's link: pressing it navigates nowhere, and the card does what it did.
  An entry that says "Never above 30° from here" has none, and without a site the grid's
  children are the cards themselves. The button opens a dialog in the page over a dimmed
  window, as the leave question is (§ 8): Close has the focus on opening, Tab stays on it (and brings it into view where the dialog scrolls inside),
  Escape and a press outside close it, and the focus goes back to the button. The dialog holds
  the designation and common name; a chart drawn by hand as SVG, with no chart library, of
  the whole night from an hour before the dark stretch to an hour after it (whatever is left
  of it): the sky behind shaded day, twilight and night from the Sun's altitude, the entry's
  altitude from the horizon to the zenith drawn where it is above the horizon, the Moon's
  behind it as a fainter dashed curve (#458), the minimum as
  a dashed line with its value written on it, the window that qualifies as a band (the
  entry's curve is dim, and the accent inside that band, as the card's arc is; #509), the
  meridian crossing, when the entry crosses while it is up, as a dashed line with the word
  `Meridian` at its foot, whole hours
  along the bottom on the site's clock (the browser's where they are the same; every hour that is a multiple of the smallest step
  of 1, 2, 3, 4, 6 or 12 h at which the labels stand clear of each other in the type the
  window gives the chart, less any whose label would run off the picture or over the one
  before it, an hour the clock has twice written once; #457), and a line
  at now (in the Moon's cyan) with a dot at the entry's altitude, the one the line below prints, while it is up; then `Now: alt 38°, az 131° (SE)`, or `Now: below the horizon`; then the card's
  window and path lines, or why there is none: `Does not qualify tonight: it stays below
  30°.`, `… above 30° for less than 30 min.` (it gets there, not for long enough), `… the rest
  of the night has less than 30 min above 30°.` (the whole night would have done; in what is left it is up there
  now or again later, but no longer for long enough), `… its time above 30° has passed.` (it
  will not be up there again tonight), `… the sky does not get dark.`; then the good months in the strip's words. With no dark stretch the
  chart's place says `The sky does not get dark tonight.` The dialog is laid out (#509) as a
  head, tiles, the chart and a foot. The head has the entry's newest photo as a thumbnail
  (its star chart for a gap), the name, `Supernova remnant · Tau · mag 8.4`, and a `Visible
  tonight` pill when it qualifies. The tiles are **Imaging window** (the window's times, on
  both clocks for a site on another one, and how long is left of it, `4h 19m above 30°`; or
  the reason there is none), **Meridian** beside a window (`37° at 4:36 PM` on the site's
  clock with its letters and `Crosses the meridian`, `Crossed the meridian` once it has;
  the window's peak, `Peak 52°`, and `No crossing in tonight’s window` where it does not cross in it; the true crossing, never "flip") and
  **Moon** (its line, which reports and does not judge). The chart also fills faintly under
  the entry's curve inside the window and under the Moon's, and marks the window's ends and
  the crossing with dots and, at its own size, their times. The foot has the now line, the
  path and the good months beside Close. A phone held upright (to 640 px wide) has the
  dialog as a sheet at the foot of the window, with a grip at its top: a swipe down on it,
  while it is scrolled to its top, closes it (far enough or fast enough; a shorter one settles
  back); on one held sideways the tiles and the foot
  are the plain lines beside and under the chart that they were, and the crossing's tile is
  read by a screen reader but not shown. The chart is one image to a screen
  reader, named `Altitude of M 42 tonight.` and the window or reason line. The dialog reads
  the clock on opening, each minute while the tab is in view and on coming back to it, and
  after dawn draws the next night. In a short, wide window (a phone on its side: landscape, at
  most 520 px tall) the chart sits beside its lines so that the whole dialog fits without
  scrolling. Up to 840 px wide the column beside the chart is too narrow for the long lines,
  so the window's line (or the reason there is none) and the Moon's go under the chart at its
  width, the short ones (now, the path, the months) stay beside it with Close at the foot of
  their column, and the chart is no taller than leaves those lines their room (#498); measured
  with no scrolling inside from 568 × 320 to 840 × 414 for a site on another clock with
  12-hour times; Close takes the focus without scrolling the dialog, which opens at its top
  wherever it does not fit. It stays open if the Tonight filter drops its entry from
  the grid. It is closed, not hidden, whenever it cannot be shown (another catalogue is chosen,
  a load fails, the settings are lost): it never opens again by itself. The chart's hours are
  whole hours of the site's clock, also where that clock is 30 or 45 minutes off UTC.
- **Tonight chip** (owner only, with a site saved): a fourth chip after Missing. It is a
  switch of its own, kept in the URL as `tonight=1`: it narrows whichever of All /
  Photographed / Missing is chosen to the entries that qualify, so Missing with Tonight is
  the list of what can be photographed now and has not been. The catalogue tiles carry it on
  as they carry `show`. A choice that leaves nothing says "Nothing qualifies tonight." Without
  a site the parameter does nothing and is left in the URL as it came.
- **Visitors:** two switches in the Config page's Catalogues panel. *Show missing entries to
  visitors* (default off): off, a visitor's grid is the photographed entries alone, with no
  chips. *Show completion to visitors* (default on): off hides each total, percentage and bar,
  so a tile reads "41 photographed"; the count itself always shows. With the public gallery
  off, a visitor's page shows the gallery's "Nothing to see here yet." and asks the server
  nothing; the owner's page works regardless.
- **Errors:** a failed load shows the server's plain message with Try again.
- **Crawlers and link previews:** the server fills the head of `/catalogues` and
  `/catalogues/{key}` as it does for the gallery (§ 5.5): the title `Messier catalogue · {site
  title}` (the app sets the same one while the page is open), a description from a visitor's
  figures ("41 of 110 Messier objects photographed.", "41 Messier objects photographed." while
  completion is hidden, "The Messier catalogue in photographs." with none), a canonical link,
  and the newest visible photo as the card image. `/catalogues` shows Messier, so its
  canonical URL is `/catalogues/messier`, and `/sitemap.xml` lists the four
  `/catalogues/{key}` pages after `/gallery`. An unknown key, and both routes while the
  gallery is off, serve the plain shell with status 404.

## 6. Editor — interactions

The editor is a full-viewport canvas with a collapsible side panel. The panel starts open beside
the canvas, and closed on a phone-width window (≤ 640 px), where it would cover most of the image.

### 6.1 Canvas

Milestone 3 PR 4 delivered the canvas itself: preview, markers, leaders, labels, zoom/pan,
hover, and the `F`/`1` keyboard shortcuts below. PR 5 (this milestone) adds click-to-toggle,
select/drag, the autosave and the side panel (§ 6.3).

- Shows the 2048-px preview scaled to fit. All geometry stored in original-image pixel coordinates.
- **Mouse wheel**: zoom, centred on cursor. **Drag on empty canvas / middle mouse / space+drag**: pan.
- Hovering an object's position highlights it (subtle ring + name tooltip), whether or not it is enabled.
- **Click** a hovered object: toggles it enabled. Its label appears at its default position.
- **Click** a label: selects it (shows a selection outline). Clicking empty canvas deselects.
- Each of these has a touch counterpart, with its own rules where a finger differs from a cursor: § 6.5.
- Keyboard: `Esc` clears the selection, `Delete`/`Backspace` disable every selected label (one change), `F` fit to view, `1` 100 %.
- `Ctrl+Z` undo, `Ctrl+Y` / `Ctrl+Shift+Z` redo (`Cmd` on macOS), also as toolbar buttons. The history is per editing session (lost on reload and cleared by a conflict), capped at 100 entries; a drag is one entry, a bulk enable is one entry, an auto-arrange is one entry. Keys are ignored while a form field has the focus.

### 6.2 Labels (call-outs)

Every enabled object has:

- A **marker** at the object's position: circle sized to the catalogue radius (min 4 px), or a small ring for stars.
- A **label** (text block): primary name, optional secondary line with aliases. The stored `x, y` is the
  **top-left of the text box**; line height is `ceil(size × 1.2)`; the alias line is set at `0.7 × size`
  (min 6 px) and aliases are joined with ` · `. The alias line follows one policy on both renderers
  (`models.alias_names`, `names.ts`): the primary is dropped; star-catalogue ids (HD, HIP, SAO…) and
  unknown abbreviations are dropped when a better alias exists; a common name contained in another
  common name of the same object is dropped ("Orion Nebula" inside "Great Orion Nebula"); common names
  come first in nova's order, then the rest in the primary-name ranking order; the first `max_aliases`
  (0–5, default 2) survive. M 42 reads "M 42" over "Great Orion Nebula · NGC 1976".
- A **leader line** from marker edge to label, drawn only when the label is farther than a gap threshold
  (`auto`: gap between marker edge and the closest point of the text box > 12·s). Owner can force it always/never.
  A drawn leader ends at the closest point of the text box unless that segment cuts another enabled object's
  ring (closest approach to the centre under `r + 4·s` and farthest point beyond `r − 4·s`, with
  `r = max(catalogue radius, marker_min_radius)`; a leader entirely inside a big ring, a Trapezium star's
  inside M 42, is fine, as for the placer). Then the first clear endpoint among the edge midpoints
  (top, right, bottom, left) and corners (top-left, top-right, bottom-right, bottom-left) of the box's faces
  that face the marker is used (a far-side endpoint would run the leader across the text), and the closest
  point again when none is clear. Other enabled labels' text boxes (inflated by the same `4·s`) count too,
  below rings (#118): among the closest point and the candidates, in that order, the first that clears every
  ring *and* every other box wins, else the first that clears the rings, else the closest point. So text alone
  never reroutes unless some candidate clears it, and a ring is never crossed to spare text. A ring whose
  outline already runs through the label's own box (the owner dragged it there) does not block that label's
  leader, and neither does a ring that encloses the label's own marker (its centre strictly inside the circle;
  NGC 603 inside M 33, #220): a label outside that ring cannot be reached without crossing it, so the crossing
  is forced rather than fixable by a drag. Routing never decides whether a leader exists: `auto` looks at the closest point's gap alone. Both
  renderers apply the rule; `make render-vectors` pins it (the ring, box-ring and segment-box tests exactly on
  their thresholds too, #117: all three compare squared distances, since `hypot` is not bit-identical between
  Python and V8). When even the closest point cuts a ring, the leader is drawn there and the editor says so
  above the canvas (#119), judged on the committed document so it settles on the drop rather than flickering through a
  drag: "The leader for NGC 1977 crosses another marker; drag the label somewhere with a
  clear line to it." (counted and the first named when there are several); the export matches the preview, so
  it is a notice, not an error.

Interactions:

- **Left-drag** a label: moves it — and every other selected label by the same amount, as one change. Snaps nothing; free placement. A dragged label is **pinned** (§ 6.3 Layout).
- **Mouse wheel while holding left button on a label**: changes that label's font size (± 1 px per notch, clamped 6–500 px in original-pixel units), shown live and committed as one change when the button is released. Wheel does *not* zoom during this.
- **Double-click** a label: edit its text inline (override name), in the label's font at its on-screen size. Enter or leaving the field commits the trimmed text; blank resets to the catalogue name; `Esc` cancels.
- **Click** selects one label; **shift-click** toggles a label in or out of the selection; clicking empty canvas or `Esc` clears it. A shift-press on a selected label takes it out of the selection, so a drag that continues from that press moves that label alone (#106: accepted, shift-press is a selection gesture).
- In a compact editor (a touch-first device or a phone-width window) these controls are a docked bar and a sheet instead: § 6.5.
- The selection shows a floating toolbar above its bounding box, kept inside the canvas. Every control applies to every selected label and is one change (one undo entry): font size (stepper and field, 6–500; a typed value is rounded and clamped into the range, blank = the global size and blank when the selection is mixed; ArrowUp/ArrowDown in the field step like the stepper, from a typed value if there is one, and holding one is a single change committed when the key comes up or the field loses focus; the field has no native spinner, and Ctrl+Z / Ctrl+Y there reach the editor's history unless a number is being typed), text colour (picker; a hex typed into it is one change, made when its sixth digit is in, and three digits are taken as a colour (`#ff8` = `#ffff88`) only on Enter or when the picker closes, so typing `#ff8800` never stores `#ffff88` on the way, and while three digits stand in the field a chip at its end shows the colour they would become; "Use default" clears the override; Escape closes the picker and a second Escape clears the selection), aliases (inherit / on / off), leader (auto / on / off), Pin, Reset position (places the label again with the browser placer around every other enabled label and marker, and unpins it), Clear overrides (size, colour, aliases, leader and text). Selects read "mixed" when the selected labels differ.

### 6.3 Side panel

The four tabs below; **Style** arrived with milestone 4. Edits
are held locally and flushed to `PUT annotations` on a debounce (autosave); the toolbar's status
reads `Saving…` while a save is in flight, `Saved` once it lands, and `Unsaved changes` for an edit
still waiting out the debounce. A failed save reads the server's sentence, or "The last change
could not be saved." when there is none, with a Retry button; a 409 reads the server's sentence with a Reload
button ("This image was changed elsewhere. Reload to continue editing." after someone else's more recent save,
"This image's objects changed; reload the editor." when the document names objects a re-solve replaced, § 8) —
editing itself stays live, only saving stops (design § 5). Closing or reloading the tab prompts for
confirmation while the document is dirty, saving or in error; a conflict does not prompt, because
those edits cannot be saved at all and Reload is the documented way out. Leaving the editor inside
the app instead flushes the pending save first. While a solve is running (`pending` or `solving`)
the toolbar reads "Read-only while solving" and the panel's actions are disabled; a *failed*
re-solve leaves the previous layout editable (§ 5), and the page says so above the canvas.

Tabs:

1. **Objects** — searchable list of every object nova returned. Columns: checkbox (enabled), name, kind, radius. The name is ranked in the browser under the Style tab's name preference, so changing it updates the list at once. Kind chips — Galaxies, Nebulae, Clusters, Stars, Other — filter the list: nova's `bright`/`hd` rows are stars, the rest take OpenNGC's type (`G`/`GPair`/`GTrpl`/`GGroup` → galaxy; `Neb`/`EmN`/`RfN`/`HII`/`PN`/`SNR`/`DrkN`/`Cl+N` → nebula (a cluster with nebulosity such as M 42, the Cocoon or the Running Man is what a photographer looks for under nebulae); `OCl`/`GCl` → cluster; anything else → other). An enabled label is always listed, whatever the chips say: the chips decide which *disabled* rows are offered. An **HD stars** toggle, off by default (#37: a narrow field can return dozens of HD rows, most of them a brighter object's twin), offers nova's `hd` rows inside the stars — switch it on to enable the one HD star worth a label, then off again to drop the rest from the list while that star stays. The chips are remembered per image in the browser (localStorage; a per-viewer convenience, so a blocked or cleared storage just means the defaults); the search box is not. Hovering or keyboard-focusing a row highlights it and its marker on the canvas; clicking the name pans to it; the selected label's row is marked. Bulk actions are "Enable shown" / "Disable shown" (both act on the rows the search and filter currently show).
   Each is one change: the labels being enabled are placed one after another, each around the ones before it, and applied together, so a batch is one undo entry and one save. The min-size slider is not built.
2. **Style** — global defaults: font (dropdown of bundled fonts, live preview; the preview label shrinks to fit its strip, #112), font size, text colour, marker colour, leader colour, halo (stroke) on/off + colour, marker line width, alias line on/off, max aliases (0–5), **name preference** (`popular`: Messier/Caldwell/Sharpless/Barnard, then NGC, then IC, then other catalogues, then common names; `ngc_ic`: NGC/IC designations first; stars: proper name, then Bayer, then Flamsteed). Every edit is one change (one undo entry, autosaved); a font is applied once the browser has loaded it; colours apply when the picker closes, a typed hex as in § 6.2. 'Reset to site defaults' applies the size-relative built-ins with `config.default_style` on top (`GET /images/{id}/default-style`). When the stored font is no longer bundled, the tab and the Image tab say so and the default is used until a font is picked.
3. **Layout** — "Auto-arrange" button: flushes any pending save, then runs the collision-avoidance placer on every enabled label that is not pinned (same algorithm as the initial placement); pinned labels (dragged, or pinned from the toolbar) stay where they are and the others are placed around them. "Reset positions" asks for confirmation, unpins every label, then places all of them. Neither touches the document until the placed labels come back; both then mark it dirty for the autosave to pick up. A 409 shows as the toolbar's Reload state, with one line in the tab saying the layout was not arranged; a label dragged while the request was in flight drops the answer rather than undoing the drag.
4. **Image** — read-only solve facts (nova job link, field centre/size/rotation, pixel scale, image size) and the **Export** button (full resolution, matching the original JPEG's encoding). A line above it reads "Not exported yet", "Exported 3 minutes ago", or "Changes since the last export" — the stored document's content differs from what the export rendered, or a change is still unsaved — with the button emphasised in that last case unless the save is in conflict or failed (#91). Undo and Redo are disabled while a drag or wheel-resize is in progress. *M3 note:* re-solve, publish toggle and delete stay on the image card, not this tab.

The tablist works from the keyboard (arrow keys, Home, End move and select; one tab stop; each panel is focusable). A tab body mounts on its first visit and stays mounted, so an export still rendering on the Image tab or a search typed on the Objects tab survives a switch. While a solve runs, the markers show a `not-allowed` cursor. Editor failure notices each name a next step: a canvas that could not be sized, a preview that failed to load (a 401 says the session has expired), labels that could not be drawn (counted, the first one named, "the export may differ from this preview"), a leader that could not be routed around a ring (§ 6.2, a notice rather than an error) and a save the server rejected because the objects changed (Reload, as for a conflict).

### 6.4 Auto-placement algorithm (initial and on demand)

Deterministic, identical in TS and Python (shared test vectors in `tests/fixtures/placement/`).
The TypeScript port ships in `frontend/src/editor/placement.ts`: toggling a label on (§ 6.1) calls
it in the browser for an immediate placement, ahead of the next autosave; the Layout tab's
"Auto-arrange" and "Reset positions" instead call `POST autoarrange` and place server-side, since
they re-place every enabled label at once (the placer ignores the current position of every label
it places, so neither needs to move anything first). The same vectors that pin `backend/app/placement.py`
pin this port (`placement.test.ts`), so the two cannot drift:

1. Sort enabled objects by radius descending.
2. For each: try anchors right, left, below, above, then four diagonals, at gap `g = 6·s` where `s = max(W,H)/1000`.
3. Accept first anchor whose text box is inside the image and does not overlap any accepted box (padding `4·s`) or cross the marker ring of a larger object. *M1 note:* only the drawn ring line blocks, not the circle's interior; otherwise a nebula such as M 42 (1500 px radius on a full-frame image) would leave no legal slot for the Trapezium stars inside it.
4. If none fit, step all anchors outward by `40·s` and retry, up to 4 rings; then fall back to "right"
   (ring 0) and mark the label as `collided` so the UI can show a warning badge.

Details fixed by the M1 implementation (`backend/app/placement.py`):

- Sort ties break on object id ascending. Marker radius used here is `max(catalogue radius, style.marker_min_radius)`.
- Diagonal anchors put the box corner at `offset / √2` on both axes; "inside the image" is inclusive of the edges.
- Boxes overlap when their gap is smaller than the padding on any side; a box "crosses a ring" when its nearest point is closer than `r + pad` and its farthest corner farther than `r − pad` from the centre.
- The placer accepts *fixed* items (id, text box, marker ring) as obstacles it must avoid but never moves: Auto-arrange's pinned labels, and the labels a re-solve carries over. It returns a placement for them too, after the placed ones, with `collided` judged by its own predicate against every other final box and ring (#107), so a kept label's badge is fresh after everything around it moved; a placed label's `collided` still means its search found no slot. The editor only applies the verdicts of the labels it placed (a drag clears `collided` on its own).
- Box widths are `ceil` of a measured width on both sides, and the canvas measures within 0.5 px of Pillow (§ 9), so for a string whose width sits within that of an integer the two placers see boxes one pixel apart and can pick different anchors for the same label. This is accepted (#65): the browser's placement (toggling a label on, Reset position) becomes the stored `x, y`, which the server renders as stored and never re-places unless Auto-arrange is asked for; the pixel budget in § 9 already covers the one-pixel box edge at draw time. A measure endpoint would put a round trip in front of every toggle for a difference no one can see.
- An object whose own circle spills past the frame (M 31 filling the field: radius larger than the distance to every edge) gets no slot outside its ring, so after the normal search fails it is labelled as a point at its centre using the same anchors and rings. Only objects whose ring is fully inside the frame fall through to the `collided` fallback.
- Text boxes are measured by the caller (Pillow on the server, canvas metrics in the browser); the placer itself has no font dependency. Vectors in `tests/fixtures/placement/` pin the Python output and are regenerated with `make placement-vectors`.

### 6.5 Touch

Since #57. Touch is recognised per event, not per device: a touch event runs the rules below, a
mouse event the rules of § 6.1 and § 6.2, and a touch-screen laptop gets both. Every touch that
starts on the canvas is cancelled, so the browser never follows it with compatibility mouse events.

- Only fingers that landed on the canvas count. A thumb resting on the top bar or the side panel,
  as when a hand holds the device, is no part of a gesture on the image.
- **Two fingers**: zoom and pan together. The image point under the midpoint of the two fingers
  stays under it, and the scale follows the distance between them, within the same limits as the
  wheel.
- **One finger**: pans, from wherever it lands (bare canvas, a marker, a label that is not selected).
  The first 10 screen px are slack, so a tap may wander; the image then follows the finger from
  where the slack ran out, without a jump.
- **Tap a label**: selects it, replacing the selection. **Tap bare canvas**: clears the selection.
  There is no multi-selection by touch.
- **Drag a selected label**: moves it, as one change, and pins it, exactly as a mouse drag does. Only
  a selected label moves under a finger; a drag on any other label pans, so moving around a
  zoomed-in image cannot nudge one. The drag starts after the same 10 px of slack.
- **A second finger landing during a label drag** ends the drag where the label is (one undo entry)
  and the two fingers zoom. After a two-finger gesture, a finger still on the screen does nothing
  until every finger has lifted: it neither pans, drags nor counts as a tap.
- **Tap an object**: two steps, since a finger cannot hover. The first tap shows the hover ring and
  the name; a second tap on the same object toggles it, and a third toggles it back. A tap anywhere
  else puts the name away. A single stray tap never makes a label appear or vanish.
- **Touching the canvas ends an edit in progress**: a size typed in the toolbar is committed and an
  open colour picker closes (committing its pick), before the touch does anything else. A touch
  anywhere else closes the picker only if it is a tap, as before; scrolling the panel leaves it open.
- A gesture the browser takes away (`touchcancel`) ends a pan or a pinch with nothing to commit; a
  label being dragged stays where it had got to, as one change.
- Not on touch: shift-selection, the double-click text editor, wheel-to-resize (the toolbar's − and
  + do it). Keyboard shortcuts are unchanged for anyone with a keyboard attached.
- While a re-solve runs the document is read-only, as for the mouse: labels cannot be selected and
  the second tap does not toggle; zooming, panning and the first (name) tap still work.

**The page stays put.** On the editor screen the page itself never zooms or scrolls under a
finger: the canvas takes every touch (`touch-action: none`), and the rest of the screen, the site
header included, allows scrolling and taps but neither pinch-zoom nor double-tap zoom
(`touch-action: pan-x pan-y`). Under a coarse pointer every field on the screen is at least 16 px,
because iOS Safari zooms the page when a smaller one takes the focus. Other pages zoom as usual.

**Compact.** A *compact* editor is one on a touch-first device (`pointer: coarse`) at any width, or
in a window up to 640 px wide. It affects sizes and layout only, never which gesture rules apply.
It doubles the hit target around an object from 8 to 16 screen px, and it gives the image the
height of the screen: the site header is put away on the editor screen (the back arrow leads to the
images page, which has it), and the toolbar is one row of finger-sized controls (back, Fit, undo,
redo, then the title cut short and the save state, in that order so that a save state changing
length never moves a control). 100 % and the zoom readout are not shown there; a
pinch does that job. A save problem, which is a sentence and a button, takes a second row while it
shows. At 390 px this moves the top of the image area from 330 px down the screen to about 55.

**The docked label bar.** In a compact editor the per-label controls of § 6.2 are not the floating
strip (it is wider than a phone, and floats where a finger is working) but a bar docked under the
image, shown while at least one label is selected. It is the same set of controls: each applies
to every selected label and is one undo entry. The canvas gets shorter when the bar appears, so
no label is ever under it; the view is not refitted, but a label selected in the strip the bar
takes is moved up by just enough to stay in view. With the side panel open at phone width the
canvas pane is a sliver, and the bar is cut off with it, not drawn over the panel.

- The bar, left to right: `−`, the size field, `+` (one joined control), the colour swatch, **Hide**,
  **More**. Controls are 44 px tall with 16 px text, and the bar just fits a 375 px phone on one row.
  Narrower than that, the bar scrolls sideways; its sheets are not cut off with it.
- A window resized across the phone width swaps the floating strip and the docked bar. A size
  typed, a colour picked, or a name typed in the bar's Rename field (#430), in the one going away
  and not yet committed is committed on the way, as leaving the field or closing the picker would.
- **Hide** switches the selected labels off, as `Delete` does (one change); the bar goes with the
  selection, and Undo in the top bar brings the label back. A size or a name still being typed is
  stored first, so the label comes back as it was left.
- The colour swatch opens the picker as a sheet above the bar, full width, with the same picker,
  hex field and **Use default** as the desktop popover. A pick shows on the swatch chip while the
  sheet is open; the label on the image changes when the sheet closes, as one undo entry; a hex
  typed in full commits at once (three digits on Enter or with the sheet, § 6.2); Use default
  clears the override. Only one sheet is open at a time: the swatch
  closes More and More closes the colour sheet, each committing on the way out. The view pans up
  for it as for More. The colour sheet does not scroll (the picker takes every drag on it): on a
  short screen (a phone on its side) the hex field and Use default stand beside the picker, not
  under it, and the picker shrinks, so that a strip of the image stays in reach to tap (48 px,
  less only on the shortest phones).
- **More** opens a sheet above the bar, over the bottom of the image, with the rest as full-width
  rows: **Rename** (only with exactly one label selected), **Aliases**, **Leader**, **Pin in place**,
  **Reset position**, **Clear overrides**. If the selection would be hidden behind the sheet, the
  view pans up by just enough to show it, and does not pan back on closing.
- **Rename** is what a double-click is with a mouse: Enter or leaving the field commits the trimmed
  text, a blank goes back to the catalogue name. (An inline field at the label's on-screen size
  would be under 16 px, and iOS would zoom the page.)
- The sheet closes on a press on the image or anywhere else outside the bar, on More again, on
  Escape (wherever the focus is; it does not also clear the selection), and when the selection
  changes. Reset position and Clear overrides act and close it. Closing keeps a name that was
  still being typed, stored on the label it was typed for, except on Escape and Clear overrides,
  and except when that label is no longer there (an undo took it away, or a re-solve began). It
  does not drag and has no swipe to dismiss.
- **Undo** in the top bar is a press outside the bar like any other, so with a name still being
  typed it stores the name and that is the change it undoes: the tap takes back the typing, Redo
  brings the typed name back, and the change before it is a second tap. This is the desktop rule
  (§ 6.2: an undo while a number is being typed belongs to the typing), and nothing typed is lost.
- A press on the canvas ends an edit in progress before it does anything else, for a mouse on a
  label as for a finger anywhere: a size or a name still being typed (in the bar, the sheet or
  the floating strip of § 6.2) is stored on the selection it was typed for, and only then does the
  selection move.
- The sheet is never taller than the canvas: on a short screen (a phone on its side) it scrolls,
  and the view is then left where it is.

Pinned by `frontend/e2e/touch.spec.ts` (Chromium at 390 × 844 with touch input; two-finger input
through the DevTools protocol). Not automatable: iOS Safari's own focus zoom and page pinch. The
spec pins their causes instead (the visual viewport stays at scale 1 under a pinch anywhere on the
screen; no field is under 16 px).

## 7. Data model

```
images
  id            uuid
  created_at
  title         text (default: filename)
  original_name text  (upload file name)
  original_path, preview_path, thumb_path   (relative to the data dir)
  width, height int
  solve_status  enum(pending|solving|solved|failed)
  solve_error   text?  (plain-language message shown to the owner)
  solve_failure text?  (why a failed row failed: timeout|failed|error; NULL unless failed. Only
                        'timeout' is resumable — see § 5.2 step 6)
  solve_scale   real   (original px per solve-copy px, default 1.0)
  nova_submission_id, nova_job_id  int?
  wcs_text      text?
  calibration   json?  (nova's ra, dec, radius, pixscale, orientation, parity)
  solve_hints   json?  (focal length / pixel size, downsample factor, centre RA/Dec + radius from the last Re-solve; kept so a restart reuses them)
  published     bool
  exported_at   text?
  objects_catalog text? (objects.json version the objects were looked up against; NULL before #17)
  exported_labels json? (the label list the last export drew: name as printed, kind, other names,
                        position; what the AI overview is written from, #385, schema 12; NULL for
                        an older export)
  equipment_id  text?  (the telescope the photo was taken with: an id of the config's
                        `equipment`, #510, schema 13; NULL for none and for every photo from
                        before it)
  site_id       text?  (the site it was taken from: an id of `observer_sites`; as above)
  updated_at

objects (per image, from nova and the local catalogue; rewritten only by a re-solve and the startup backfill)
  id            local int
  image_id
  catalog_names json  ["NGC 1976","M 42","Orion Nebula"]
  type          text  (nova's `type`: ngc|ic|messier|bright|hd|…, or the local catalogue's source:
                       sharpless|lbn|barnard|ldn|pgc, or the supplement's
                       supplement-star|supplement-cluster|supplement-dark, whose name carries the kind)
  x, y          float  (original pixels)
  radius        float
  kind          text  (galaxy|nebula|cluster|star|other: the Objects-tab bucket, stored at insert,
                       backfilled once by schema 8 and re-checked at every start against the
                       bundled names table, so the list filter and the editor agree)

annotations (per image; the editable layout)
  image_id
  style         json  (global StyleConfig; includes max_aliases since M4)
  labels        json  [{object_id, enabled, x, y, font_size?, text_override?, color?, show_aliases?, leader: auto|on|off, collided, pinned}]
  version       int   (bumped on every save; the editor's conflict check)

collection_entries (per image; which catalogue entries it has photographed, #302, schema 9)
  image_id
  collection    text  (messier|caldwell|sharpless|barnard)
  designation   text  (as in collections.json: M 42, C 14, Sh2-155, B 33)
  labelled      int   (1 photographed; 0 in frame with the label off, #307, schema 10)

ai_usage (one row per Claude API response, #385, schema 11; the monthly budget is its sum)
  at            text  (UTC, to the second)
  image_id      text? (no foreign key: the spend stays on the books after the image is deleted)
  model         text
  input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, searches   int
  cost_usd      real  (priced from backend/app/ai/prices.json when the response arrived)
  estimated     int   (1: the response reported no usage and the cost is a stand-in)
  completed     int   (1 on the response that finished an overview)

ai_overviews (one row per image, #385, schema 12; deleted with its image)
  image_id
  state         text  (of the newest job: queued|writing|ready|failed; ready = nothing pending)
  queued_at     text? (the queue is the queued rows, oldest first, so it survives a restart)
  not_before    text? (a retry waits until then)
  attempts      int   (runs started for this job)
  failure       text? (a fixed code while failed; never anything Anthropic said)
  job_key       text? (the labels key the last started job was written from)
  labels_key, markdown, blocks_json, sources_json, model, web_search, written_at
                      (the text visitors read; all NULL until one was written. A job that waits
                       or fails leaves them alone, so it never takes a readable text away)

deleted_files (one row per deleted photo whose files are not yet seen to be gone, #524, schema 14)
  image_id
```

**Deleting a photo's files (#524).** A delete, single or bulk, removes the row and writes the
id to `deleted_files` in one transaction, then removes the photo's two folders
(`uploads/<id>`, `renders/<id>`) and, once neither is on disk, takes the id out again. A
restart in between, or a file that will not go, leaves the id there, and the next start
removes those folders before anything is served and logs how many. The id also stays while
a tile cut or an export holds the render lock at that moment, since one that began before
the delete can write the render folder back; the next start then removes whatever is there.
An export that waited for the lock while its photo was deleted answers 404 and renders nothing.
A failure in that start-up step is logged and does not stop the app from starting. Only ids a delete
recorded are ever removed: a folder that merely has no row (a database restored from an
older backup) is left alone.

A `collection_entries` row with `labelled = 1` means the image has an enabled label on an object that carries the
designation (short or long form: `M 42`, `Messier 42`), or on an object at the same spot. Two
objects are at the same spot when neither is a star, a galaxy or a dark nebula, both have a
size, the smaller's centre lies inside the larger's circle, the larger radius is at most 5
times the smaller, and no catalogue numbers them as two entries (M 42 and M 43, or Sh2-281 and
Sh2-279, are two objects wherever their circles lie, #316); the rule is not chained, and Barnard
entries always need their own label. Every other entry an object of the image carries is
stored with `labelled = 0`: in frame, not photographed. Only `labelled = 1` rows are counted,
answer the lists' `entry` filter or reach a visitor; the others feed the owner's "In frame,
label off" cards (§ 5.6).
The rows are derived (`app/collection_index.py`), rewritten in the same transaction as every
label write (a solve, the backfill, a save, an autosave) and re-derived for every image at
start. Publication and solve status are not stored there; queries join `images`.

Stamped copies (files; #303, § 5.5): while a watermark is on, `data/renders/<id>/public/previews/`
holds `preview.jpg` and `annotated_preview.jpg` with the mark, and `public/download/` holds
`annotated.jpg` with the mark (JPEG quality 92, the export's colour profile and chroma
subsampling). Each directory is written under a temporary name and renamed into place, with a
`meta.json` naming what it was made from; that, and every tile set's `source`, ends in
` wm:<digest>` (twelve hex digits over the text, the corner, the font and the look, and over
the size and the opacity once either is not the default, so a mark left at the defaults
keeps the digest it had before #344 and an upgrade re-makes nothing) while a watermark is
on, and is exactly what it was before watermarks when there is none. None of these exist
while the watermark is off.

Tile pyramids (files, not rows; #303): `data/renders/<id>/tiles/annotated/` holds
`<level>/<col>_<row>.jpg` and a `meta.json` (`width`, `height`, `tile_size`, `levels`, `format`,
`source`). Tiles are JPEG at quality 90 with full colour resolution (4:4:4), chosen from a
measurement on real images (`make tile-measure`); they are 512 px squares without overlap; level 0 is the export at full size, each
further level half the one before (rounded up), and the last is the first that fits one tile.
`source` identifies what the set was cut from: the export's `exported_at`, the file's
modification time (the stamp has one-second resolution) and the tile encoding, so a release
that changes the encoding re-cuts every set at its first start. A background task cuts the set
when an image is published, when a published image is exported again, and at start-up for
every published image whose set is missing or not current; it writes into a temporary
directory and renames it into place, so a set is either whole or absent. It cuts one image at
a time and shares a lock with the export, so two full-size pictures are never in memory
together: an export asked for during a cut waits for that image to finish. Unpublishing keeps
the tiles; deleting the image removes them.

Config (`data/config.json`, never in DB): `password_hash`, `session_secret`, `nova_api_key`,
`site_title`, `site_description` (one line, at most 300 characters; unset by default, § 5.5),
`max_upload_mb`, `default_style`, `public_gallery_enabled`, `public_plain_zoom`
(default false, § 5.5), `watermark_enabled` (default false), `watermark_text` (one line, at most
80 characters), `watermark_corner` (`top-left`, `top-right`, `bottom-left`, `bottom-right`;
default `bottom-right`), `watermark_font` (a bundled font's file name; default
`Inter-Regular.ttf`), `watermark_size` (`small`, `medium`, `large`, `xlarge`; default
`medium`) and `watermark_opacity` (a whole number from 30 to 100; default 70; a value outside
either is ignored with a warning, never clamped): the owner's mark on visitor copies (§ 5.5; no environment override),
`catalogues_show_missing` (default false) and `catalogues_show_completion` (default true): what
a visitor's Catalogues pages show (#302). The last two have no environment override; a value
that is not a JSON boolean is ignored with a warning and the default applies.
`observer_sites` and `observer_default_site` are the owner's observing sites (#451), and
`observer_min_altitude` (whole degrees, 0 to 89; default 30) and `observer_min_minutes`
(whole minutes, 1 to 720; default 30) the one rule an object must meet from any of them
(#444); no environment override. A site is `{id, name, latitude, longitude, time_zone}`: an
id of 1 to 32 of `a-z 0-9 -` that never changes; a name of one line, 1 to 40 characters,
unlike any other's whatever its case; degrees, north and east positive, −90 to 90 and −180
to 180; and an IANA zone name or null, null meaning the clock of whatever device is looking.
The zone is checked for its shape alone (1 to 64 letters, digits and `_ + - /`): the browser
is the only thing that uses it, and browsers offer spellings a server's zone data may lack.
At most 20 sites, in the order they were added. `observer_default_site` is the id of the one
the Catalogues page opens on, and is set exactly when there is a site. A file from before
the list, with `observer_latitude` and `observer_longitude`, is read as one site, id `home`,
name `Home`, no time zone, the default; it is rewritten as a list by the first save of the
sites, never on start-up. In a hand-edited file an entry that is not a site is dropped and
the rest kept, a zone that is not the shape of one is read as none, sites past the twentieth
are dropped, and a default that names none falls to the first; each with a warning that
names the entry by its position and never a value. Every site so left unread is counted
(#488): each entry dropped, each one past the twentieth, one for an `observer_sites` that is
not a list (however much it holds), one for an old pair of coordinates that is not a
position, and one for old coordinates beside an `observer_sites` key, which are never read
there. The count is what the next save of the sites would remove from the file, since that
save replaces the list and clears the old pair; a zone read as none and a default that named
no site lose no site and are not counted. A rule value that is not a whole number
in range is ignored with a warning, never clamped. All of it is the owner's
alone: `GET /api/config` returns them and no other response, page or log line carries the
position. The owner's Catalogues page reads them (§ 5.6).
A site also carries `public_coordinates` (true or false, default false; #510): whether a
visitor may be shown its coordinates on photos taken there. A value that is not a JSON
boolean is read as false with a warning, and the site kept.
`equipment` and `equipment_default` are the owner's telescopes (#510); no environment
override. A telescope is `{id, name, description}`: an id and a name by a site's rules (1 to
32 of `a-z 0-9 -`; one line of 1 to 40 characters, unlike any other's whatever its case),
and the owner's words about it (accessories, camera, settings) stored as one line of at most
300 characters, empty when there are none. At most 20, in the order they were added.
`equipment_default` is the id of the one a new photo gets, set exactly when there is a
telescope. In a hand-edited file an entry that is not a telescope is dropped and the rest
kept, telescopes past the twentieth are dropped, and a default that names none falls to the
first; each with a warning that names the entry by its position and never a value.
Telescopes a hand-edited file holds unread are counted as the sites are (#488): the Equipment
panel says how many, and the save of the telescopes that removes them from the file must
send that count back (§ 8).
A photo refers to its telescope and its site by id (`images.equipment_id`, `site_id`). An id
the config does not hold reads as none everywhere. A save of the telescopes, or of the
sites, takes what it removed off the photos that carried it: that column keeps exactly the
ids the list held before the save and holds still, so a later entry given the same id (ids
are made from names) does not inherit them, and one that is new in the save never does. An
entry kept under its id, renamed or not, keeps its photos. The save of a list that removes
unread entries from the file (above) takes them off their photos too. A save of anything else
clears nothing, so a list that is missing from the file for another reason (a restored
backup, a mistyped key) costs no photo its tag: put back by hand under the same ids, the
photos have them again. Entered again on the config page it is a new list, and that save
clears the old tags. If the clearing fails the save still stands, the server log says so, and the next
save of that list tries again.
`public_show_equipment`, `public_show_sites` and `public_title_tags` (each default false, a
JSON boolean or ignored with a warning; no environment override) are what visitors are shown
of a photo's telescope and site: the telescope, the site's name, and both added to titles
and addresses. Only a part whose own switch is on is ever added to a title or an address:
`public_title_tags` with both of the others off adds nothing, and the server stores that
state as it is given. What each hands a visitor is § 5.5 (a photo's telescope and site for
visitors); with all three off no response or page but `GET /api/config` carries any of it.
`show_version` (default true; the same rules as the last two) decides whether visitors are told
the app's version (#384). The site header shows it as `v0.4.1`, a link to the project on GitHub
that opens in a new tab. Off, a signed-out page has no version and no link, and `GET /health`
answers a signed-out request with `version: null`, since the header reads it from there and a
version hidden on the page alone would still be one request away. The owner, signed in, always
sees it.

**The AI overview's settings (#385).** Design: `docs/superpowers/specs/2026-12-22-ai-overview-design.md`.
The settings, the price table, the usage record, the writer, the worker, the API and the config
page's panel exist; no page shows an overview yet. The writer (`backend/app/ai/`) sends Claude the image's annotated
preview and its enabled labels (name as printed, kind, other catalogue names, which ninth of
the frame; the field centre and size; never the owner's title), at effort `medium`, with web
search restricted to a shipped list of trusted sites and 4 searches when the switch is on. The
answer's Markdown and citations are read into a fixed structure (headings, paragraphs, lists,
bold, italic, links, numbered citation markers and a list of sources); anything else is plain
text, and a link is kept only when it is `https` to a trusted site or a subdomain of one. Each
failure has a fixed code and sentence; those of the account (no key, key refused, no credits,
web search disabled in the Claude Console, model not available) are told apart from those of
one photo. The writer reports what each response used; for a response that was cut off (the
deadline, a shutdown, a dropped connection) Anthropic never sent the final count, so what is
reported is a floor and is marked as one. Tests replay recorded answers (`backend/tests/fixtures/ai/`) and never call
Anthropic. `anthropic_api_key` (a secret like the nova key: env `ANTHROPIC_API_KEY` sets and locks
it, and it is only ever reported as set or not), `ai_overview_enabled` (default false),
`ai_overview_model` (default `claude-sonnet-5-6`; any model id of up to 100 lower-case
letters, digits, dots and hyphens), `ai_overview_web_search` (default true),
`ai_overview_signed_in_only` (default false) and `ai_overview_monthly_budget_usd` (default 5;
0 to 1000). The feature is on only with the switch on and a key set. The three switches take a
JSON boolean only. A value in `config.json` that does not fit is ignored with a warning that
names the key, and the default applies; a budget outside 0 to 1000 is not clamped, so a typo
cannot become a $1000 cap. The budget is per calendar month in UTC and is held against the sum
of `ai_usage.cost_usd`. Costs come from `backend/app/ai/prices.json`, a table of Anthropic's
published prices (the Models API carries none): `make ai-prices` rebuilds it from the pricing
page (refusing to drop a model or a higher price tier the page no longer lists unless run with
`ALLOW_REMOVED=1`, since that is usually a misread page) and `make ai-prices-check`, a weekly step of `audit.yml`, fails when the two differ. A
model the table does not know is priced at its dearest model, and a dated model id takes its
base model's price.

**The AI overview's worker (#385).** `OverviewWorker` (`backend/app/ai/overview_worker.py`) is
one background task, started with the app, that writes one overview at a time and is the only
caller of the writer. No public route queues anything: a visitor can never start a run.

- *What queues an overview.* A publish, or an export of a published image, while the feature
  is on, unless the labels the export drew already have a text or a failed attempt (so
  publishing again never pays twice for the same failure). An export queues a photo that has
  no overview only when it changed which labels the picture shows: a new style alone spends
  nothing, so a photo published before the feature was switched on waits for the owner's
  request (labels an older export did not keep count as unchanged). The owner's request (`POST
  /images/{id}/overview`) and `POST /ai/missing` always queue. Switching the feature on queues
  nothing; unpublishing leaves a row alone; a photo with no enabled label gets no overview.
- *What it is written from.* The labels as the last export drew them (`exported_labels`), not
  as the editor holds them now, so the text matches the picture beside it. An export from
  before schema 12 uses the current labels while the document still matches `exported_hash`;
  when it does not, the job fails with `Export this image again to write its overview.` An
  export too old to compare (before schema 5: no `exported_hash` either) fails the same way:
  the catalogue backfill has added labels to such a photo since, so its current labels are
  not what the picture shows. A new overview
  is wanted only when the set of printed and catalogue names changed, not when a label moved.
- *When a run may start.* Only while the feature is on, the public gallery is on (nobody could
  read it otherwise, as with gallery copies), the image is published, and the month's spend is
  under the budget. Otherwise the row stays queued. The worker looks again when something is
  queued, when the config is saved, when a retry falls due, when a month starts, and hourly.
- *How a run ends.* Written: the text replaces the older one. Failed: tried once more after
  5 minutes, then `failed`; a run that timed out is not tried again by itself. A failure of
  the account (no key, key refused, no credits, web search disabled, model not available)
  uses up no attempt and pauses the whole queue until the config is saved, the owner asks
  again, or the hourly look. A labels change during a run queues another when it lands.
- *What is charged.* Every response's usage goes into `ai_usage` as it is reported, whatever
  became of the run. A response that was cut off (the deadline, a dropped connection, a
  shutdown) reported only a floor: it is charged the greater of that floor's price and the
  dearest response on the books that did report in full ($1 when there is none), and never
  less than an overview's usual cost for the model and search setting, and marked
  `estimated`. A row found `writing` at start belongs to a process that died mid-run: it is
  charged such an estimate and keeps its attempt, so a crash loop cannot spend without bound.
  A clean shutdown gives the attempt back.
- *When the database will not take a write* (a full disk, an I/O error). A charge that could
  not be recorded and a run's outcome that could not be stored are kept in memory and written
  on a later pass (tried every 30 seconds, and once more when the worker stops, since a restart
  would otherwise write and charge that text again); until then no new run starts, and
  `GET /ai/status` says `AI overviews are paused: what they cost could not be recorded.` A
  text already paid for is not lost, and a row does not stay `writing`. A row that cannot be
  read before its run is given up (`failed`), so it does not hold up those behind it, unless
  the error is the database's own (`sqlite3.Error`): then no photo is failed, the queue stays
  as it is and is looked at again 30 seconds later, also when the queue itself could not be
  read. Only after 20 such errors in a row on the same photo (about ten minutes) is the
  trouble taken to be that photo's own rows, and it is given up. These short looks do not
  lift an account pause; the hourly one does. A publish or an export never fails because its
  overview could not be queued.
- *What a reader is told.* A visitor's state is `ready` when there is a text (even while a
  newer job waits or has failed), `writing` only while a first text is really being written,
  else `none`; always `none` while the feature is off, or signed-in only and the reader is
  not signed in. The owner is told the newest job's state, a failure as its fixed sentence,
  and for a queued one why it waits (`Waiting for next month's budget.`, `Waiting for the
  public gallery to be switched on.`, or the account's sentence).

## 8. API (all JSON, `/api/...`)

Public (no cookie; every miss is 404 `Image not found.`, whether the id is unknown, the image is
unpublished or not currently solved, its export files are missing, or the gallery is switched off):
- `GET /gallery?limit=24&before=<id>&q=<text>` → one page of published images newest first,
  `{items: GalleryItem[], next: <id> | null}`. `q` also matches a telescope's or a site's name
  while the owner shows that kind (#510, § 5.5). `GalleryItem` is {id, path, title, equipment, site, width, height,
  created_at, exported_at, thumb_url, preview_url, annotated_preview_url, export_url, plain_export_url, zoom}; the URLs are all under
  `/api/gallery/{id}/files/…` and carry `?v=<exported_at>` where the file changes with an export.
  `zoom` is `{annotated: TileSet | null, plain: TileSet | null}` (#303), a `TileSet` being
  `{width, height, tile_size, levels, url}`: the tile pyramid of the annotated export (§ 7),
  `url` a template with literal `{level}`, `{col}` and `{row}` for the viewer to fill. A set is
  named only while it is whole and cut from the export now on disk; `null` means "no tiles
  (yet): show the preview". `plain` is the same for the photo without labels, cut from the
  original upload, and is named only while the `public_plain_zoom` setting is on (§ 5.5); off,
  it is `null` whether or not such a set is still on disk. `plain_export_url` (#437) is the
  download of the photo without labels and is named exactly when `zoom.plain` is, else `null`.
  Newest first is insertion order, not the created-time stamp, so a host clock stepped backwards
  cannot reorder two uploads (#214). Paging is keyset on that order: `before` names the last
  item seen and the page holds what was inserted before it, so uploads and deletions elsewhere
  never shift it; `next` is the last item's id when a page follows, null on the last page. `limit` is
  1–100, default 24. `q` (up to 200 characters) narrows the page to images whose title or any
  object's catalogue name contains the text after case-folding and removing whitespace, on both
  sides; blank is no filter. The owner's list (`GET /images`) also matches a photo whose
  telescope's or site's name contains the text (#510), names only, never a description or
  coordinates; the public gallery does not. The cursor rule is unchanged, so `before` from a searched page
  continues that search. `kind` (galaxy|nebula|cluster|star|other) keeps images with at least
  one stored object of that kind; `since` and `until` (`YYYY-MM-DD`) bound the day a card names (#535: the
  day taken when the file says, else the upload day in UTC), both inclusive, and an inverted range is simply empty. Any of these malformed is 422.
  `entry` (`collection:designation`, for example `messier:M 42`, #302) keeps solved images
  whose catalogue index (§ 7) holds that entry: an image whose re-solve failed or is still
  running keeps its index rows but is not listed. The designation is matched like a catalogue
  name (`messier:m42`, `messier:Messier 42`, `sharpless:Sharpless 155`), the collection key
  without regard to case, and a value that is not an entry of the named collection is 422
  `Unknown catalogue entry.`
  A `before` that names no row of the list being paged (deleted, outside its filters, or, for a
  visitor, unpublished) is 410 `That page is no longer available; reload the list.` (not 422, so a
  page can tell a gone cursor from a malformed parameter). An unpublished id gets the same answer as
  an unknown one, so the cursor cannot confirm that a private id exists. A published row whose
  export files are missing is skipped but still counted, so a page can be short by one.
- `GET /gallery/{id}` → one `GalleryItem`. `path` is the image's page (#449, § 5.5), such as
  `/gallery/orion-field-0f502194`. This one route also takes the last part of such an address
  in place of the id (current or older words, any case), for an app opened at an address it
  was not told; every route below takes the whole id only. While a watermark is on (§ 5.5): `preview_url` and
  `annotated_preview_url` carry `?v=` naming the stamped copies now on disk, `export_url` is
  `null` until the stamped download exists, and an image whose stamped previews do not exist
  yet is 404 here and absent from the list, the neighbours and the head tags. A `GalleryItem`
  also carries `overview`: `ready`, `writing` or `none` (§ 7, the AI overview's worker).
  `title` and `path` are the ones a visitor reads (#510, § 5.5). `equipment` is `{name,
  description | null}` or null, `site` is `{name, latitude | null, longitude | null}` or
  null: each null unless the owner shows that kind and the photo carries one, and the
  position null unless that site is ticked (then at most five decimals). The neighbours'
  paths, the catalogue cards' titles and the sitemap follow the same title and address.
- `GET /gallery/{id}/overview` → the image's AI overview (#385): `{state: ready|writing, blocks,
  sources, written_at, model}`. `blocks` are `{type: heading|paragraph|list, spans, items}` with
  spans `{text, strong, em, href, cite}`; `sources` are `{n, url, title}`; both are null while
  `writing`. Never the model's Markdown or HTML. 404 whenever `overview` is `none` for this
  reader, and when the stored text does not read. Read-only: there is no public route that
  starts or changes an overview.
- `GET /gallery/{id}/neighbours?q=&kind=&since=&until=&entry=` → `{previous: <id> | null, next:
  <id> | null, previous_path, next_path, position: <n> | null, total: <n>}` (#303; the two paths
  are the neighbours' pages, #449, `null` where there is no neighbour): where the image stands in the list
  those filters give, for the viewer's Previous and Next. The list's order: `previous` is the
  newer image, `next` the older one, `position` 1 the newest. A row the list skips (its export
  files are missing) is passed over, with a line in the server log, though `position` and
  `total` still count it; past five such rows in a row the step ends there. An image the filter leaves out answers both `null`,
  `position` `null` and `total` 0. Only the public filters are read.
- `GET /gallery/{id}/files/{thumb|preview|annotated-preview|export|plain-export}` → the file, `Cache-Control:
  public, no-cache`; `export` is an attachment named `<slug>-annotated.jpg`, `plain-export`
  (#437) one named `<slug>.jpg`: the unlabelled set's `download.jpg`, never the upload, and a
  404 whenever that set's tiles would be; an unknown kind is
  the same 404. A request whose `If-None-Match` names the file's `ETag` is answered `304`, so
  the ask-before-reuse the cache header demands is not a second download.
- `GET /gallery/{id}/tiles/{annotated|plain}/{level}/{col}_{row}` → one tile of that pyramid
  (#303), with the same visibility rule, cache header and `304` as the files. A tile outside
  the pyramid, any other set name, a malformed level or name, and an annotated set that is not
  cut from the current export are the same 404. So is every `plain` tile while
  `public_plain_zoom` is off, from the save that switched it off, and a tile asked for with a
  `v` other than the one the item now names (#334): a viewer left open across a re-export
  fails there, reads the item again and reopens on the new address. No `v` at all is served.
- `GET /gallery/catalogues` → the four catalogues (#302), each `{key, title, photographed,
  total}`; `total` is null while `catalogues_show_completion` is off.
- `GET /gallery/catalogues/{key}` → that summary plus `show_missing`, `show_completion` and
  `entries`: each `{designation, name, type, constellation, ra, dec, size_arcmin, magnitude,
  magnitude_band, photos, image}`, in catalogue order, with numbers as stored (`name`, `constellation`,
  `size_arcmin` and `magnitude` may be null). `photos` counts the images that have the entry and
  `image` is the newest of them, `{id, title, thumb_url}` under `/api/gallery/...`, or null. Only
  images the gallery would show are counted or linked: published, solved, exported, with the
  export files on disk. Entries nobody has photographed are left out while
  `catalogues_show_missing` is off. An unknown key is a 404 `Catalogue not found.`; with the
  gallery off both routes answer the gallery's own 404.

Owner (cookie session):
- `POST /setup` {password, nova_api_key?, site_title?} → 404 once set up; `POST /login` {password} → sets the
  cookie, 401 on a wrong password, 429 with `Retry-After` during the cooldown; `POST /logout` clears it.
  Logged-out calls to any owner route get 401 with a plain message.
- `POST /password` {current_password, new_password} → 204 with a fresh cookie; 403 on a wrong current
  password; 429 with `Retry-After` during the cooldown (shared with `POST /login`); 422 on a rule violation
  (new password out of the 8–1024 range, or the same as the current one); 409 when `config.json` parses
  wrong or no longer holds a usable password (500 when the server could not read it at all); 500 when the
  new password was written but the file could not be read back afterwards (the password did change; the
  browser is not re-signed-in).
- `GET /catalogues` and `GET /catalogues/{key}` (#302) → the same shapes as the public
  `/gallery/catalogues` routes without the two `show_` fields, counting every solved image,
  published or not; every entry is listed, `total` is always sent, and `thumb_url` is under
  `/api/images/...`. An unknown key is a 404 `Catalogue not found.`. On `/catalogues/{key}` an
  entry with no photo carries `unlabelled`: the newest solved image (`{id, title, thumb_url}`)
  that has it in frame with its label off (#307), else null. The public routes always send
  null there.
- `GET/PUT /config` → {site_title, site_description, max_upload_mb, nova_api_key_set, default_style, style_defaults, locked,
  locked_by, public_gallery_enabled, public_plain_zoom, watermark_enabled, watermark_text, watermark_corner,
  watermark_font, watermark_size, watermark_opacity,
  catalogues_show_missing, catalogues_show_completion, show_version,
  observer_sites, observer_default_site, observer_sites_unread, observer_min_altitude, observer_min_minutes,
  equipment, equipment_default, public_show_equipment, public_show_sites, public_title_tags,
  anthropic_api_key_set, ai_overview_enabled, ai_overview_model, ai_overview_web_search,
  ai_overview_signed_in_only, ai_overview_monthly_budget_usd, ai_prices_as_of,
  ai_usage {month_spend_usd, overviews_this_month, average_usd},
  solve_timeout_seconds, upload_chunk_mb}; the last two are read-only
  (env-only knobs). The two `catalogues_` fields, `show_version`, `public_plain_zoom` and `watermark_enabled` take a JSON true or false only.
  A save that would leave the watermark on with no text is refused (422 `Enter the watermark text
  before switching the watermark on.`). `observer_sites_unread` in the answer is how many sites the file holds that were not read (#488), a count and never a value, 0 again after a save of the sites. A `PUT` of `observer_sites` sends back the count its page had shown (left out, 0), and is refused while that is not the count that now stands (409 `The sites in config.json have changed since this page was opened. Reload this page before saving the sites.`), so a page opened before the file was edited by hand removes nothing its owner was not told of; it is not stored, and a save of anything else does not need it. `observer_sites` is the whole list (#451): on `PUT` it replaces what is
  stored, an empty one removes every site and the default with them, and any save of it
  removes the two coordinate keys of before the list. The sites as they will stand after the
  save must have a default among them (422 `Choose a default site from the list.`), sent with
  them or the one stored; `observer_default_site` alone moves it among the stored sites. A
  problem with a site is said by its place in the list, from 1, and never by a value: `Site
  2 latitude: must be at most 90`, `Site 2: another site already has this name.`, `Site 2:
  another site already has this id.`, `At most 20 sites can be saved.` The checks are made
  again under the write lock (#343). A site's `public_coordinates` is a JSON true or false;
  left out of a `PUT` it is false. `equipment` is the whole list too (#510), with the same
  rules: it replaces what is stored, an empty one removes every telescope and the default
  with them, the telescopes as they will stand must have a default among them (422 `Choose a
  default telescope from the list.`), `equipment_default` alone moves it, and a problem is
  said by place: `Telescope 2 name: must be one line of 1 to 40 characters`, `Telescope 2:
  another telescope already has this name.`, `At most 20 telescopes can be saved.` A save
  that names only defaults that already stand writes nothing. `equipment_unread` is the
  telescopes' `observer_sites_unread`, with the same 409 in its own words (`The telescopes in
  config.json have changed since this page was opened. Reload this page before saving the
  telescopes.`). The answer also carries `equipment_use` and `site_use`: how many photos
  carry each telescope and site, by id, one that none carries left out; the page asks before
  removing one that is used. A save that removes a telescope or a site clears it from those
  photos (§ 7). `equipment_strays` and `site_strays` count the photos whose stored telescope
  or site the list does not hold (the list went missing from the file): the panel then warns
  that saving the list takes it off them. Numbers only, never the ids. The three `public_` switches
  of #510 take a JSON true or false only. The two
  `observer_min_` values are whole numbers and never null. `PUT` takes `anthropic_api_key` as it takes
  `nova_api_key` (write-only; null or blank clears it) and the five `ai_overview_` settings
  (§ 7); `ai_prices_as_of` and `ai_usage` are read-only, `average_usd` is null until an overview
  has been written this month, and money is rounded to four places.
- `GET /ai/models` (owner) → [{id, name, web_search, input_usd_per_mtok, output_usd_per_mtok}]:
  the models the saved Claude key can use that are current, accept images and take the
  effort setting the writer sends (`medium`; only if no model says anything about effort is
  the list not narrowed by it, with a warning in the log), newest first,
  asked of Anthropic on each call. The two prices come from the shipped table and are null for a
  model it does not know. 409 `No Claude API key is saved.` or `Anthropic refused the Claude API
  key.`; 502 `The list of models could not be loaded from Anthropic.`, also when the reply
  could not be read or holds no model that can be offered (never an empty list).
- `GET /ai/missing` (owner) → `{count, estimated_usd, needs_export}`: the published photos with
  an export and at least one label that have no overview and none on the way, and what writing
  them will probably cost; `needs_export` counts those left out because what their export drew
  is not known, which have to be exported again first. The cost is the month's average per
  overview, or, with nothing bought yet, the trial's figure for Sonnet 5.6 scaled by the chosen
  model's output price. `POST /ai/missing` → `{queued, needs_export}` (those left out because
  they must be exported again first):
  queues them oldest first; the budget still decides for each as its turn comes. 409 `AI
  overviews are switched off.`
- `GET /ai/status` (owner) → `{notice}`: what the whole queue waits on that the owner has to
  know of (an account problem, or costs that could not be recorded), as its sentence, or null.
  The config page is one 680 px column of panels; in a window at least 1200 px wide the
  panels, the password's included, flow into two balanced columns in the page's own order,
  down the first and then the second, each panel whole and the password's button under its
  panel (#397). The unsaved-changes bar stays pinned to the foot, in the middle of the page.
  The **Observing sites** panel (#451) comes after Catalogues: a line saying what it is for
  and that visitors see none of it unless it is switched on under Photo details (#510), then, only when a hand-edited `config.json` holds sites the
  server did not read, a notice with their number (#488: `2 sites in config.json were not
  read and are not shown. Saving a change to the sites will remove them from the file. The
  server log says why.`), which stays until such a save or a corrected file, then the sites, one line each: the name, `Default` on one,
  the coordinates to two decimals and the zone (or `this device's clock`), and **Edit**, which
  opens that site's fields under its line. One site is open at a time; **Done**, on its line
  and again under its fields, shuts it (saving is the page's Save changes, as for every
  panel). Its fields are Name,
  Latitude and Longitude in decimal degrees, and Time zone, a list of the browser's own zones
  each with its letters and offset today (`Africa/Windhoek (CAT, UTC+2)`; the letters are
  looked for in the reader's locale and then in a few English ones, since a browser gives
  them only where they are in everyday use), led by `This device's clock` and with `UTC` among them; a stored zone the
  browser does not list is still shown and kept. **Make default** moves the mark, and is not
  offered on the default. **Remove site** takes the site off the list with no question:
  nothing is saved yet, and Discard brings it back; removing the default makes the first
  site left the default. **+ Add a site** appends one named `New site`, open, with its name
  selected; until it is first saved its id follows its name as that is typed (`namibia` for
  Namibia), and from then on it is kept whatever the site is renamed to; no site is given the
  id of a saved one. (The page itself knows each line by a key of its own, never sent, so
  the open site and a device location on its way stay with a site while its id changes;
  the default is an id, and is rewritten with it.) The first
  site is the default; at 20 the button does nothing and says `At most 20 sites.` With no
  site the list's place says `No site yet.` A site with something wrong (a blank name, one
  another site has, told apart as the server tells them (without regard to case, ß as ss): `Another site has this name.`, half a position, a number out of range)
  cannot be closed, nor another opened or added over it: its fields are then on the page,
  where the browser stops the save at the one that is wrong. Such a site is unsaved work
  like any other: the bar names the panel, Discard puts it back, and leaving asks. Under the list, **What counts,
  at every site**: Minimum altitude and Minimum time above it.
  **Use this device's location** fills the open site's coordinates from the
  browser, rounded to two decimals (about a kilometre), as an unsaved change; it says
  `This browser does not offer a location here.`, `Location access was refused. Enter the
  coordinates by hand.` or `Could not get a location. Enter the coordinates by hand.` beside
  the buttons when it cannot, and changes nothing; the line goes once a coordinate of that
  site is typed by hand (#459). The first is also what a page not served
  over HTTPS says (a browser refuses there without asking), and the last what a device that
  has not answered in 20 s gets. The answer fills the site it was asked for even if that
  site has been closed since; a site removed meanwhile takes the request with it. One
  location is asked for at a time: meanwhile another site's button reads `Locating Dark
  site…` and does nothing, and what the asking says of a site that is no longer open is said
  under the list by its name (`Dark site: Location access was refused. …`). The
  browser's permission question can stay open across
  another action (#446): a location that arrives while a save runs is held, the button still
  reading `Locating…`, and fills the site once the save has finished, whether it succeeded
  or not, as an unsaved change (put in under the save, it was wiped by what the save brought
  back, with nothing said). That fill is not an edit of the moment: the reason a failed save
  gave stays in the bar, and so does `Saved, but the rest of the site could not be
  refreshed; …`, ahead of `Unsaved changes: Observing sites` (#475). That notice asks for a
  reload, so unlike a plain saved notice it does not leave after three seconds: it stays
  until **Dismiss** is pressed or the owner's next edit makes it stale. A location held through
  **Save and leave** is not waited for: the page is left as soon as the save lands, and the
  location, never on the page, is not saved. **Discard** abandons a request still on its way, and the page
  stays as it was put back, the focus handed back to the field it came from as anywhere else.
  A save sends the list whole, with the default, when anything about the sites changed. No control of the panel is ever
  `disabled`: a button that cannot be used is `aria-disabled` and does nothing (#389).
  The config page never saves on its own (#348). While its form differs from the saved config, a
  bar pinned to the foot of the window names the panels that hold a change (`Unsaved changes:
  Site, Watermark`) and carries **Discard** and **Save changes**; it is out of sight while there is
  nothing to save, and the form is unsaved exactly when a save would send something. Its words
  are a status region that stays in the page, empty, so a screen reader announces them when they
  come (#351); when its buttons leave after use, the focus goes back to the field the owner was
  editing, or to the swatch when the edit was made in a colour picker (#360). While a save
  runs the two buttons, and each Remove key, are `aria-disabled`, not `disabled`, and turn a press away: a browser
  takes the focus off a button as it is disabled, and after a refused save it was left on
  the page body (#389). A colour picker draws over the bar, never under it. Leaving
  with unsaved changes asks first: a header link, Back or Forward opens an in-page question
  (**Stay**, **Leave without saving**, **Save and leave**, which leaves only if the save
  lands), and closing or reloading the tab gets the browser's own warning. When the question
  closes with the owner still on the page, the focus returns to where it was when it opened;
  while a save runs under it, Tab stays on the question. The way to the login
  page is not held (signing out, an ended session). "Remove key" and the password panel act on
  their own and are not part of this; "Remove key" leaves once the key is gone, and a keyboard
  focus it held goes to the Key field (#360).
  Each site's fields end with a tick, **Visitors may see the coordinates** (#510), off unless
  ticked; a ticked site's line ends `· coordinates public`.
  The **Equipment** panel (#510) comes after Observing sites and is made as it is: a line
  saying what it is for, the telescopes one entry each (the model with `Default` on one, under it the
  description cut at two lines, and **Edit** at the right), or `No telescope yet.` A telescope's fields
  are Model and Description, a box counted as the one line it is stored as (`284 left`, `3
  over`), then **Done**, **Make default** and **Remove telescope**, which behave as the
  sites' do. A telescope with a blank name, a name another has, or a description too long
  cannot be closed, and the page does not send the list while one is so. **+ Add a
  telescope** appends one named `New telescope`, open, with its name selected; its id
  follows its name until it is first saved (`telescope` for a name with no letter or digit).
  The **Photo details** panel (#510) follows it: three ticks, **Show the telescope on
  published photos**, **Show the observing site's name on published photos** and **Add them
  to titles and addresses**. The third cannot be switched on while both of the others are
  off (it is `aria-disabled`, dimmed, and says `Switch on the telescope or the site name
  first.`), and switching off the last of the two switches it off with them; it does not come
  back by itself when one is switched on again. One saved on with both of the others off (a
  hand-edited file) shows ticked and can be switched off. A last line
  says where visitors see these (the gallery, each photo's page, search) and that a change
  changes the addresses of the photos it touches, the old ones leading to the new.
  The **AI overview** panel (#385), between Photo details and Solver, holds the six settings of § 7:
  the on/off switch (with what is sent to Anthropic, and "It stays off until a key is saved."
  while there is none), the Claude key (write-only as the nova key is, its controls named
  "Claude key", "Replace Claude key" and "Remove Claude key" so the two keys can be told
  apart; a key pinned by `ANTHROPIC_API_KEY` is shown as set, with no field), the model, web
  search, "Hide overviews from visitors" (`ai_overview_signed_in_only`) and the monthly
  budget. All six go through the page's one Save. The panel reads three things for itself, on
  arrival and after every save or key removal, and a late answer to an earlier read is dropped:
  `GET /ai/models` once a key is saved, for the model select (each option the model's name and
  its price per million tokens, or "price unknown"; a saved model the list lacks stays selected
  and is marked as not in the key's list; without the list, or when it cannot be had, the saved
  id alone with the reason); `GET /ai/status`, whose notice heads the panel; and, while the
  feature is on with a key, `GET /ai/missing`. It says how many published photos need a new
  export before an overview can be written, when any do. When photos lack an overview it names how many
  and the likely cost and offers **Write overviews for all published photos**, which asks
  inline first and then sends one `POST /ai/missing`, at once and apart from Save, as Remove
  key is. It is held while the panel has unsaved changes or a save is running (what is written,
  and the cost named, follow the saved settings), and an open question is withdrawn then. Its
  outcome is said in a live region that is in the page beforehand, which also takes the focus
  the question's buttons held. A model that cannot search the web gets a note under the switch; the switch is left
  alone. Below the budget: the month's cost against it, the number written and their average,
  and the price table's date.
- `POST /config/watermark-sample` {text, corner, font?, size?, opacity?} → `image/jpeg`, `no-store`: the mark as it
  would be stamped, on the newest published image's preview or on a stand-in; nothing is
  written. For the config page's sample. `PUT` is partial: absent fields are kept, `nova_api_key: null` clears the key, and
  `default_style` replaces the owner's whole override set — a save from the page therefore stores exactly the
  fields it shows filled in, and every field left blank goes back to the built-in default (derived from the
  image size for `font_size`, `halo_width`, `marker_width` and `marker_min_radius`). It is validated against
  the style model and the bundled fonts. `default_style` read from `config.json` is normalised through the
  same model, field by field: what `GET` reports is always something `PUT` accepts, and anything the model
  cannot represent is dropped at load with a server-log warning naming the field (never its value). `locked`
  lists the fields pinned by environment variables and `locked_by` maps each of them to the variable that set
  it (`nova_api_key` may be pinned by `NOVA_API_KEY` or `ASTROMETRY_API_KEY`); a `PUT` that touches one is
  rejected with a plain message naming that variable. `style_defaults` carries the built-in font, colours,
  booleans and name preference for fields without an override. Writes go through the atomic config.json
  writer under a lock, the running app re-reads the file immediately, and a `PUT` with nothing to change
  never rewrites it.
- `POST /images` (multipart) → id, starts solve. Two optional fields, `equipment_id` and
  `site_id` (#510): left out, the photo gets the config's default telescope or site (none when
  that list is empty); sent empty, none; sent as an id, that telescope or site, or 422 `That
  telescope is no longer in Config. Reload the page and choose again.` (`That site …`) before
  any byte is kept. The chunked upload's `POST /uploads` takes the same two keys in its JSON,
  where null is none too, and checks them when the session opens; an id the config has lost
  by the finish is stored as none, and a session opened by a version before #510 gets the
  defaults.
- Chunked upload (#166), for a file larger than `upload_chunk_mb`: `POST /uploads` {name, size, title} →
  {id, chunk_bytes, chunks} (415 on an extension the picker would not accept, 413 on a size over the upload
  limit, both before any byte moves); `PUT /uploads/{id}/{n}` raw chunk bytes (a repeat replaces the chunk;
  413 when larger than the session expects, refused on `Content-Length` before the body is read; 422 when
  short); `POST /uploads/{id}/finish` → the same `ImageOut` as `POST /images`, 409 while a chunk is missing;
  `DELETE /uploads/{id}` drops a cancelled session. Sessions live under `data/uploads/.partial/<id>/`, are
  swept after a day and all at startup. An unknown id is 404 `That upload is no longer open; start it again.`
- `GET /images?limit=24&before=<id>&q=<text>&status=<solving|failed|solved>&published=<bool>&kind=<kind>&since=<day>&until=<day>` →
  `{items: ImageOut[], next}`, paged and searched exactly like `GET /gallery`; `status=solving`
  is every row the page polls (`pending` too); the gallery takes `q`, `kind`, `since` and
  `until` like the owner's list, and accepts and ignores `status` and `published`, so an owner
  filter can never widen what a visitor sees; the owner's list also takes `gallery=not_ready`
  (#333): the published images whose gallery copies are `failed` or `preparing` (both, so an
  image stays listed while it is retried), an empty page when there are none; that set is a
  moment's answer, so under it `before` is not refused (410) for an image that has since left
  the set, only for one that is no row of the other filters;
  `GET /images/{id}`, `DELETE /images/{id}`. Every `ImageOut` carries `gallery` (§ 5.5)
- `GET /images/gallery-problems` → `{failed, preparing}`: how many published images are in
  each of those states (#333)
- `POST /images/{id}/gallery-retry` → the image, its failure forgotten and its copies queued;
  409 `Publish the image first.` for an unpublished one. `POST /images/gallery-retry` →
  `{queued}`: the same for every `failed` image
- `PUT /images/{id}/published` {published} → the updated image; 409 when publishing without an export (§ 5.5)
- `POST /images/{id}/overview` → the image, its AI overview queued (#385: Write the overview,
  Retry, Regenerate); one already queued or being written is left as it is. 409 with the reason:
  `AI overviews are switched off.`, `Publish the image before writing its overview.`, `Export
  this image again to write its overview.`, `This image has no labels to write about.` or
  `This month's AI overview budget is spent.` Every `ImageOut` carries `overview`: null while
  the feature is off or the image is not published, else `{state: none|queued|writing|ready|failed,
  failure, waiting}`, both sentences or null.
- `POST /images/published` {published, ids?, dry_run, expect?: {matched, changed, unsolved,
  unexported, already, seen?}} with the list's own filter parameters when `ids` is left out →
  `{matched, changed, skipped: {unsolved, unexported, already}, applied, seen}` (#513). Publishes
  or unpublishes the photos `ids` names (1 to 500, unique; one that no longer exists is left
  out) or every photo the filters give; `ids` beside a filter parameter is 422. A photo
  already in the wanted state is counted `already`; one to publish that is not solved or has
  no export on disk is counted and left. `dry_run` writes nothing; a write whose numbers
  differ from `expect` is 409 and changes nothing. Each changed photo gets what `PUT
  /images/{id}/published` does for it.
- `seen` (#524), in the answer of all three bulk routes (`/images/published`, `/images/tags`,
  `/images/delete`): an opaque mark of which photos were counted and what the write would
  do to each. Sent back inside `expect`, it holds the write to those photos as well as to
  the numbers: when one photo left the match and another entered it in between, the numbers
  agree, the mark does not, and the write is 409. An `expect` without it (a page loaded
  before the upgrade) is held to the numbers alone.
- `POST /images/tags` also takes `ids` in place of the filter parameters, under the same
  rules (#513).
- `POST /images/delete` {ids, dry_run, expect: {matched, published, seen?}} → `{matched,
  published, applied, seen}` (#513): deletes the photos `ids` names (1 to 500, unique, required)
  as `DELETE /images/{id}` does each. By id only: there is no filter form, a body without
  `ids` is 422, and the list's query parameters mean nothing to it. An id that no longer
  exists is left out; `matched` is how many exist and `published` how many of those are
  published. `dry_run` deletes nothing and needs no `expect`; a write must carry it (422
  without), and one whose numbers differ from it is 409 and deletes nothing. The rows go in one transaction; a photo whose files then fail to go
  is logged and does not fail the request, and its files are tried again at the next start
  (`deleted_files`, § 7).
- `POST /images/tags` {equipment_id?, site_id?, trim_titles, dry_run} with the list's own
  query parameters (`q`, `status`, `published`, `gallery`, `kind`, `since`, `until`, `entry`;
  the page size and the cursor are not part of what matches) and optionally `expect`
  {matched, changed, trimmed} → `{matched, changed, trimmed, applied}` (#510): the same two keys as the route below, for every photo that list gives. A
  key left out leaves each photo's own value. `trim_titles` shortens the titles as § 5.2
  says. `dry_run` writes nothing and may name nothing (it then answers how many match);
  otherwise naming neither key nor the trim is 422, and an id the config does not hold is 422
  in the upload's words. A photo is written only when its telescope, site or title changes,
  without the `updated_at` stamp while its solve is queued or running, and nothing but the
  row is touched. One transaction: every matching photo or none. With `expect` (a dry run's
  numbers), a write that finds other numbers is 409 `The photos have changed since they were
  counted. Check the numbers again.` and writes nothing. Null for a key leaves a photo whose
  stored id the config does not hold as it is.
- `PUT /images/{id}/tags` {equipment_id?, site_id?} → the updated image (#510). Each key is an
  id the config holds or null for none; an id it does not hold is 422 in the upload's words.
  Only a key that is sent is written (the pickers send the one that changed, so a page never
  writes what it happens to hold of the other); neither is 422 `Name the telescope or the site
  to change.` A value that already stands does not stamp `updated_at`, nor does a change while a solve is queued
  or running; nothing but the row is touched. Every `ImageOut` carries `equipment_id` and
  `site_id`, null for none and for an id the config no longer holds.
- `PUT /images/{id}/title` {title} → the updated image; trimmed, 1–200 characters, else 422; the same
  name again does not stamp `updated_at`, nor does a rename while a solve is queued or running (#231)
- `POST /images/{id}/solve` (re-solve, optional hints: scale, downsample factor, centre + radius)
- `POST /images/{id}/check` (check again: resume polling the stored nova job without uploading, #10).
  409 unless the row's `check_available` is true (a failed solve that timed out and still holds a
  submission id); `ImageOut.check_available` is what the card draws the button from.
- `GET /images/{id}/objects` — each object carries `kind` (galaxy / nebula / cluster / star / other, stored at insert and re-checked at every start against the bundled names table: stars from nova's type, catalogue objects from their source, the rest from OpenNGC) beside `catalog_names` and `primary_name`.
- `GET/PUT /images/{id}/annotations`. `PUT` is the editor's autosave (debounced 500 ms): body = {style, labels,
  version as loaded}; `labels` must list every one of the image's objects exactly once (disable a label, never drop
  it), else 409 `This image's objects changed; reload the editor.` (#115: a stale document, like a version mismatch;
  which check failed is logged, not told); `style.font_file` must be bundled and colours are `#RRGGBB`, else a plain
  422. Stored as `version + 1` with a
  fresh `updated_at`, and the stored document is the response. If the stored version differs from the submitted one:
  409 `This image was changed elsewhere. Reload to continue editing.` and nothing is written (a compare-and-swap in
  the database, so two editors cannot both win). Both verbs are 404 before the first solve. While a solve is running
  `GET` still serves the previous layout (the editor shows it read-only, § 6) and `PUT` is 409 `The image is still
  being solved; try again when it is done.` A failed re-solve leaves the previous layout editable. A stored style whose font is no longer bundled is served by GET with
  the built-in default (§ 9), so the editor's next autosave stores the resolved name. A stored row that an older
  build wrote is read tolerantly (#69): a style or label field that no longer validates falls back to its default
  (a label whose position is unreadable or absent is disabled and unpinned, never dropped; only an entry naming no object is dropped), a
  style column that is not an object (or not JSON) is all defaults, and a labels column that is not a list is empty; each repair
  is a server-log warning naming the field, never the value. The next autosave stores the repaired document.
  `font_fallback`: the stored `font_file` when the served style's font was replaced by the default, else null
- `GET /images/{id}/default-style` → StyleConfig
- `POST /images/{id}/autoarrange` {…document…, reset: bool = false} → the same document with every enabled, unpinned label re-placed by the placer (§ 6.4; pinned labels are fixed obstacles), same version, not stored; `reset: true` unpins every label first. The editor applies it and autosaves. Validated like `PUT`, including the version and object-id checks (409). `reset` is refused by `PUT`.
- `POST /images/{id}/export` {quality: int|null, scale} → {export_url, annotated_preview_url, width, height, bytes, exported_at, encoding};
  `quality: null` (the default) reuses the source JPEG's quantisation tables (§ 5.4). Gated like `PUT /annotations`:
  404 before the first solve, 409 `The image is still being solved; try again when it is done.` while a solve is
  running, and accepted after a failed re-solve (it renders the previous layout). `GET /images/{id}/export` → file
- `GET /images/{id}/files/{original|preview|thumb|annotated-preview}` → the file itself
- `GET /fonts` → list of bundled fonts {file, family, weight, sample, ascents}; `ascents` is Pillow's ascent at
  every allowed size (index `size − 6`, sizes 6–500), which the editor adds to a label's `y` to draw on the
  canvas baseline where the export draws (§ 9). The files are served at `/fonts/<file>`
- `GET /health` (public, used by the Docker healthcheck) → {status, version, site_title, site_description,
  setup_required, authenticated, config_error, locked, public_gallery_enabled}; `site_description` is the
  owner's words about the site (#448), empty when there are none, and for a signed-out request while
  the gallery is off; `version` is null for a signed-out
  request while `show_version` is off (#384); `config_error` is a fixed plain sentence about an unreadable
  `config.json` (details in the server log) and `locked` lists the field names pinned by environment
  variables, never their values, so the setup page can disable those inputs. Everything owner-facing
  (`nova_api_key_set`) lives in `GET /config`. Image payloads carry `original_format` (JPEG/PNG/TIFF) and the
  nova status/job-log URLs.

Public besides `/api/gallery`: `/api/health`, the font files under `/fonts/`, the SPA shell (with the
head filled in on the public routes, § 5.5), `/sitemap.xml` (`application/xml`, `Cache-Control: public,
no-cache`) and `/robots.txt`. Every public route answers HEAD like GET (status and headers, no body)
for link checkers, crawlers and uptime monitors; `/index.html` is a 301 to `/` so the raw built file is
never indexed, and `/api` with nothing after it is a 404 like any unknown API path.

*M1 note:* `PUT annotations` and `autoarrange` arrive with the editor in milestone 3.

## 9. Fonts

Bundle 12 open-licence families as static TTFs in `fonts/`, checked into the repo with licences:
Inter, Roboto, Open Sans, Source Sans 3, Fira Sans, IBM Plex Sans, JetBrains Mono, Ubuntu, Manrope,
Roboto Condensed, Play, Source Serif 4. Regular + Bold weights; all OFL except Ubuntu (Ubuntu Font
Licence). Every family must cover Greek (Bayer letters), the middle dot and the apostrophe; a test
renders those glyphs in every file. `make fonts` refreshes the bundle from Google Fonts. Frontend loads
them via `@font-face` from `/fonts/`; server loads the same files with `ImageFont.truetype`.
Pillow lays text out with its raqm engine (kerning); the Docker image installs libfribidi for
it, and the parity test asserts the engine is present. The
render contract is pinned by `tests/fixtures/render/vectors.json` (`make render-vectors`): text boxes,
line heights, alias sizes, ascents, leader segments and anchor boxes that `render.py` computes for real
label strings from the nova fixtures, in every bundled font. `backend/tests/test_render_parity.py` and
`frontend/src/editor/metrics.test.ts` replay it exactly. The name ranking and alias policy have their own contract: `make names-vectors` writes `tests/fixtures/names/vectors.json` from `models.py` for every fixture name list and a hand-written edge set, and `backend/tests/test_names_vectors.py` and `frontend/src/editor/names.test.ts` replay it. The browser measures text with
`textRendering: geometricPrecision` where it has the property and as is otherwise, and must return
every vector string's width within 0.5 px of Pillow's; the editor's rendering of the e2e field may differ from the server's annotated preview in at
most 1 % of pixels by more than 48 (of 255) in any channel (`frontend/e2e/parity.spec.ts`).
Box widths are rounded up to whole pixels, so a difference under 0.5 px can still move a box edge, and
with it a leader endpoint, by one pixel; the pixel budget allows for it. Chromium (99+) and Firefox
(116+) implement `textRendering` and both meet the width contract (every vector string, worst 0.26 px);
Safari does not implement it and meets the contract as is (Safari 26 on macOS, worst 0.24 px: CoreText
does not hint advances), so the gate is behavioural: `make render-vectors` also writes
`frontend/src/editor/probe-strings.json`, the widest contract string per font at 12, 24 and 48 px with
Pillow's width, and `loadEditor` measures the document font's three once the font is loaded, refusing the
browser with a message when any is off by more than 0.5 px, while the gallery, config page and exports
stay available (#72). The same check runs again for each font the Style tab switches to, since fonts carry
their own hinting instructions. `make safari-probe` writes a self-contained page that runs the whole contract
in any browser for checking a new engine; the pixel diff itself runs in Chromium only, so Safari is verified on
widths, not pixels.
A stored per-image
style whose `font_file` is no longer bundled renders, places and is served by `GET /annotations`
with the built-in default and a server-log warning naming the file; `GET /annotations` names the stored file in `font_fallback`; the editor shows it and the next save stores the resolved font. `resolve_font_file` and `GET /fonts` use the same predicate (`list_fonts`).

## 10. Auth & lockout

- Single owner. Password hashed with the standard library's `hashlib.scrypt` (n=2^15, r=8, p=1, random
  32-byte salt), stored in `config.json` as `scrypt$n$r$p$salt$digest`; no bcrypt dependency.
- Session cookie `astrocaption_session`: HttpOnly, SameSite=Lax, Secure when the request scheme is https
  (behind a proxy that is `X-Forwarded-Proto`, honoured only with `TRUST_PROXY=1`, which wraps the app in
  uvicorn's `ProxyHeadersMiddleware` trusting every upstream; a forged header changes only the forger's own cookie
  and the client address in the access log, which nothing else reads),
  30 days. The value is a stateless HMAC-SHA256 token (keyed by `session_secret` from `config.json`) over
  the issue time and a fingerprint of the password hash, so a password reset invalidates every session
  without a session table. SameSite=Lax plus JSON request bodies is the CSRF protection; there is no token.
- Rate limit login: 5 failures → 60 s cooldown, in-memory and global (one owner; per-IP is meaningless
  behind a proxy). A failed sign-in and the start of a cooldown are logged (never the password). The
  cooldown is shared with the password change, so a captured session can hold sign-in in cooldown;
  restarting the app (or the CLI reset) clears it. That is the trade for throttling both with one counter.
- `POST /logout` is client-side only: the design is stateless, so it clears the cookie and nothing more.
  It clears it only for a request that carries a valid session (a cross-site POST cannot, under
  SameSite=Lax, so a third-party page cannot force a logout); otherwise it is a 204 with no `Set-Cookie`.
  A token captured before logout stays valid until it expires (30 days) or the password changes, which
  re-keys every token. That is the trade for having no session table.
- Lockout recovery (`docs/LOCKOUT.md`): `docker compose exec app python -m app.cli reset-password`
  prompts for a new password and rewrites the hash in `config.json`. Also documents deleting
  `config.json` to re-run setup while keeping images (images are not tied to the password).
- Setup route is only reachable when `config.json` has no password hash (absent file, or a file with only
  a key/title). The password is changed from the config page (`POST /password`: current password checked
  through the sign-in limiter, new one through the same 8–1024 rule, every other session re-keyed, the
  changing session's cookie re-issued); the CLI is the lockout path.
- A new password is 8 to 1024 characters wherever it is chosen (setup page, `ASTROCAPTION_PASSWORD`,
  CLI, config page); the CLI refuses to write a `config.json` owned by another user and says which command to run
  as whom, so a reset can never leave the app unable to read its own config.
- Every owner-password write (setup page, `ASTROCAPTION_PASSWORD`, CLI, config page) goes through one writer
  that holds the cross-process `config.json` lock from the read to the read-back (#49): the decision (setup still
  required; the hash just verified still the stored one) is taken on what the file holds under the lock, and a
  file that reads back without the pair just written is reported rather than claimed. A password change that
  finds another hash in the file (a reset from the shell meanwhile) is a 409 and writes nothing.

## 11. Docker & distribution

- Image: `ghcr.io/ddovidenko/astrocaption:<tag>` and `:latest`. Multi-arch (amd64, arm64) so it runs on a Pi/NAS.
- `compose.yml` in repo root:
  ```yaml
  services:
    app:
      image: ghcr.io/ddovidenko/astrocaption:latest
      ports: ["8080:8000"]
      volumes: ["./data:/data"]
      environment:
        - TRUST_PROXY=0
      restart: unless-stopped
  ```
- Env vars override config for headless installs: `ASTROCAPTION_PASSWORD` (setup only), `NOVA_API_KEY`,
  `ASTROCAPTION_MAX_UPLOAD_MB`, `ASTROCAPTION_SITE_TITLE`, `ASTROCAPTION_DATA_DIR` (default `/data`).
- `NOVA_API_KEY` also accepts the alias `ASTROMETRY_API_KEY`. `compose.yml` lives in the repo root and carries a
  `build:` block so a clone can `docker compose up --build`; the release workflow (milestone 6) attaches it as-is.
- `TRUST_PROXY=1` makes the app honour the proxy's `X-Forwarded-Proto` / `X-Forwarded-For` from every upstream
  (§ 10); off, only uvicorn's default loopback trust applies (`FORWARDED_ALLOW_IPS`, 127.0.0.1), so the cookie
  is `Secure` only when the request scheme is https as the server sees it.
- Healthcheck on `/api/health`. Non-root user in container.
- `docs/INSTALL.md`: three commands to a running instance; reverse-proxy examples for Caddy and nginx.

## 12. GitHub repo & CI

Public repo. Using GitHub Pro where useful:

- **Branch protection on `main`**: PR required, CI green required, linear history.
  *Current state:* on since 2026-10-05 (v0.1.0): pull request required, the `backend`, `frontend` and `docker`
  checks required and up to date, linear history, admins included, no force pushes or deletions.
- **Actions**:
  - `ci.yml` on PR: lint, backend tests, frontend tests, docker build (no push), and a browser
    smoke test against the built image with a fake nova and a fake Anthropic (`frontend/e2e/fake-anthropic.mjs`,
    reached through `ANTHROPIC_BASE_URL`; § 5.5's AI overview is driven end to end by `ai-overview.spec.ts`).
  - `release.yml` on tag `v*`: refuse the tag unless it equals the version in `backend/pyproject.toml`,
    `backend/app/__init__.py` and `frontend/package.json` (`make check-version TAG=…`); build and smoke
    the amd64 image (size cap, `/api/health` reports the tag's version); then build amd64 + arm64,
    push to GHCR (`X.Y.Z`, `X.Y`, `latest`; a `-rc` tag gets only `X.Y.Z-rcN` and a pre-release)
    and create the GitHub Release with generated notes and `compose.yml` attached.
    Uses `docker/build-push-action` with the GHA layer cache.
  - `dependabot.yml`: weekly pip, npm, actions, docker updates.
- **Codespaces** devcontainer (`.devcontainer/`) so contributors get `make dev` with zero setup. Pro includes monthly hours.
- **Issues** templates: bug, solve-failure (asks for nova job URL), feature.
- **Discussions** enabled for self-hoster Q&A. Wiki off; docs live in `docs/`.
- Releases: semver tags. `main` is always deployable; `latest` image tracks the newest tag, not `main`.
- Licence: MIT for the code; fonts carry their own OFL/Apache notices in `fonts/LICENSES/`.

## 13. Milestones

Build in this order; each is shippable.

1. **Solve & render (CLI parity)** — backend upload, nova solve, objects stored, Pillow export with auto-placement. No editor yet; a plain page shows the export. Docker image builds. *Proves the core.* **Done 2026-09-07.**
2. **Setup & auth** — first-run setup, login, config page, lockout CLI, INSTALL.md, browser smoke test in CI. **Done 2026-09-11.**
3. **Editor v1** — canvas with zoom/pan, object list with checkboxes, hover/click to enable, drag labels, autosave, export button. Parity test between Konva and Pillow. **Done 2026-09-14.**
4. **Styling** — fonts, colours, halo, per-label overrides, wheel-to-resize while dragging, undo/redo. **Done 2026-09-22.**
5. **Gallery** — publish toggle, public gallery with hover overlay, responsive. **Done 2026-09-26.**
6. **Release** — GHCR multi-arch, release workflow, Codespaces, issue templates, README with screenshots. **Done 2026-10-05, v0.1.0.**

Later (not v1): local ASTAP solver option, custom object entries (user-added labels at arbitrary RA/Dec or pixels), constellation lines, SVG/PNG-with-alpha export, multiple owners.

## 14. Open questions

- Nova rate limits: undocumented; we serialise solves (one at a time) and cache job results forever. Confirm behaviour under a burst of 5 uploads. (#56)
- Object list size: wide fields can return 500+ HD stars. Decided 2026-09-11 (#37): `hd` entries are hidden by default and shown by the Objects tab's HD-stars toggle; a bright star that nova lists twice, as `bright` and as `hd` at the same pixel, keeps both rows (flagging the twin is post-v1 polish). The filter is tested against `tests/fixtures/nova-narrow/`: 8 objects, 5 `hd`, 3 labels enabled. (nova adds `hd` entries only to fields of about 1° radius or less: the 2.4° Orion recording has none.)
- Touch editor (§ 6.5): checked on an iPhone (iOS 18.7, v0.1.2 and v0.1.3, 2026-11-14): the one finding, a page taller than the viewport that let Safari's bars cover the top bar and the docked label bar, is fixed in v0.1.3 (#272); pinch zooming felt smooth there, so the hit circles rebuilt on every pinch frame stay as they are (#262, closed: reopen if a field with HD stars shown ever stutters). Checked on a tablet (#263; an 11-inch iPad Air M3, iPadOS 27.2.1, Safari, v0.5.4, 2026-12-26), in both orientations and in Split View: the gestures, the page staying put, a hand resting on the panel or the top bar, the docked label bar at tablet width and its sheets all passed, and pinching stayed smooth with HD stars shown. Split View does not go narrow enough there for the bar to scroll sideways. Not checked on any tablet: the keyboard shortcuts with a hardware keyboard attached, a stylus, and an Android tablet.
