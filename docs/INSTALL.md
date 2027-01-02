# Installing AstroCaption

> Everything below describes the newest release, the one `latest` pulls. What each release
> changed is on the [Releases](https://github.com/ddovidenko/astrocaption/releases) page.

## Requirements

- Docker with the compose plugin (Docker Desktop on Windows/macOS, or Docker Engine on Linux/NAS).
- A free nova.astrometry.net account and its API key (profile page → *API key*).
  Each solve uploads a copy of the image (at most 3000 px on its long side) to that account. It is
  not publicly listed, but nova has no way to delete uploads, so every copy stays there.
- A browser for the editor: Chrome or Edge 99+, Firefox 116+, or Safari (text widths verified on Safari 26; the
  pixel comparison of preview against export runs in Chromium only).
  When the editor opens it measures a few reference strings in the image's font and compares them
  with the server's widths; a browser that is off by more than half a pixel is refused with
  "This browser does not measure text the way the export does", since its preview would not match
  the export (#72). The gallery, the config page and the exports work in any browser.

## Three commands

```sh
git clone https://github.com/ddovidenko/astrocaption.git && cd astrocaption
export NOVA_API_KEY=your-key-here          # optional here: the setup page and the config page take it too
docker compose up -d                       # pulls ghcr.io/ddovidenko/astrocaption:latest
```

To build the image yourself instead of pulling it: `docker compose up -d --build` (`make up`).
Python dependencies install from the pinned, hash-checked `backend/requirements.txt`, so a build
from a release tag gets the same package versions as the published image of that release.

Open <http://localhost:8080>. Uploaded images, previews, the SQLite database and exports
live in `./data` on the host; back that directory up and nothing else.

## First run

The first visit to <http://localhost:8080> shows the setup page: choose the owner password
(at least 8 characters), optionally paste the nova API key and a site title. An input whose
value is already pinned by an environment variable (`NOVA_API_KEY`, `ASTROCAPTION_SITE_TITLE`)
is shown disabled and marked "set by the environment": the variable wins either way, so there
is nothing to type. That writes
`data/config.json` (password hash, a random session secret, the key, the title) with owner-only
permissions and sends you to the sign-in page. Setup is closed from then on.

Until setup is completed, anyone who can reach the port can claim the site. Finish setup right
after the first start, or set `ASTROCAPTION_PASSWORD` when the port is reachable from anywhere
you don't trust.

Headless installs set `ASTROCAPTION_PASSWORD` instead: on start, if no password has been set
yet, the app performs setup with it. The variable is read once, so you can remove it afterwards.
Passwords outside 8 to 1024 characters are ignored with a log line.

Change the password later on the Config page: it asks for the current one, keeps you signed in,
and signs every other browser out.

Sign-ins are rate-limited (five wrong passwords → 60 seconds). Forgot the password:
`make reset-password` (or `docker compose exec app python -m app.cli reset-password`) asks for
a new one inside the running container and logs every browser out; on a source checkout it is
`make reset-password-dev`. See `docs/LOCKOUT.md` for the other lockout cases.

## Configuration

| Setting | Where | Default |
|---|---|---|
| nova API key | `NOVA_API_KEY` env (alias: `ASTROMETRY_API_KEY`), or `"nova_api_key"` in `data/config.json`, or the config page | unset (solves fail with a hint) |
| Upload limit | `ASTROCAPTION_MAX_UPLOAD_MB` env, or `"max_upload_mb"`, or the config page | 60 (and 300 megapixels) |
| Site title | `ASTROCAPTION_SITE_TITLE` env, or `"site_title"`, or the config page | AstroCaption |
| Site description | `"site_description"` (text, at most 300 characters, kept as one line), or the config page (Site panel); no environment variable. Your own words about the site: shown at the top of the gallery's search panel, and used as the description in search results and link previews for the home page and the gallery | none (search results say how many photos there are) |
| Public gallery | `ASTROCAPTION_PUBLIC_GALLERY` env (`true`/`false`, also `1`/`0`, `yes`/`no`, `on`/`off`, case-insensitive), or `"public_gallery_enabled"`, or the config page | on |
| Watermark | `"watermark_enabled"` (`true`/`false`), `"watermark_text"` (one line, at most 80 characters) , `"watermark_corner"` (`top-left`, `top-right`, `bottom-left`, `bottom-right`), `"watermark_font"` (the file name of a bundled font, such as `Ubuntu-Bold.ttf`; `Inter-Regular.ttf` unless set), `"watermark_size"` (`small`, `medium`, `large`, `xlarge`; `medium` unless set) and `"watermark_opacity"` (a whole number from 30 to 100; 70 unless set) in `data/config.json`, or the config page (Watermark panel); no environment variables. On, every picture a visitor sees at 2048 px or more, zooms into or downloads carries the text; see below | off |
| Unlabelled zoom and download | `ASTROCAPTION_PUBLIC_PLAIN_ZOOM` env (the same words as above), or `"public_plain_zoom"` (`true`/`false`), or the config page. On, visitors can zoom the photo without labels at full resolution and download it, which hands anyone its pixels; see below | off |
| Catalogues: show missing entries to visitors | `"catalogues_show_missing"` (`true`/`false`) in `data/config.json`; no environment variable, or the config page (Catalogues panel). Off, a visitor's Catalogues page lists only the entries that have a published photo | off |
| Catalogues: show completion to visitors | `"catalogues_show_completion"` (`true`/`false`) in `data/config.json`; no environment variable, or the config page (Catalogues panel). Off hides each catalogue's total and percentage, not the count of photographed entries | on |
| Observing sites | The config page (Observing sites panel): a name, a latitude (−90 to 90, south negative), a longitude (−180 to 180, west negative) and, for a place in another time zone, its zone, for each of up to 20 places, one of them the default. The panel can fill a position from the device's location, rounded to about a kilometre (browsers offer that over HTTPS and on `localhost` only). Stored as `"observer_sites"` and `"observer_default_site"` in `data/config.json`; no environment variables. With more than one, the Catalogues page has a "Planning for" list, and reads a site's times on that site's clock. A site saved before there was a list (`"observer_latitude"`, `"observer_longitude"`) carries over as "Home", on this device's clock. A site written into the file by hand that the app cannot read (or one past the twentieth) is left out, with the reason in the server log; the panel says how many there are, and the next save of a change to the sites removes them from the file, so put them right in the file first. Where you observe from. With it saved, your Catalogues page marks the entries that can be photographed tonight, shows each one's good months and gains a Tonight filter; without it the page is unchanged | not set |
| Observing site: minimum altitude and time | `"observer_min_altitude"` (whole degrees, 0 to 89) and `"observer_min_minutes"` (whole minutes, 1 to 720) in `data/config.json`; no environment variables, or the config page (Observing sites panel). How high, and for how long, an object must be to count as worth photographing, at every site | 30, 30 |
| Equipment | The config page (Equipment panel): up to 20 telescopes, each a model name and an optional description (accessories, camera, settings; at most 300 characters), one of them the default. Stored as `"equipment"` and `"equipment_default"` in `data/config.json`; no environment variables. A telescope written into the file by hand that the app cannot read is left out, with the reason in the server log, and the next save of the telescopes removes it from the file. Each photo can carry one (the pickers on the upload panel and on each Images card); a new upload gets the default. To tag many photos at once, tick them on the Images page (a click anywhere on a card ticks it; "Select all N that match" takes every photo the search and filters give) and use "Set telescope and site…" in the bar at the foot of the page; the same bar publishes, unpublishes and deletes the ticked photos (Delete only ever the ones you ticked yourself, never "all that match"). The tag dialog says how many photos and titles would change before you confirm, and it cannot be undone. Removing a telescope that photos use takes it off those photos when you save, after the page has said how many | none |
| Photo details for visitors | `"public_show_equipment"`, `"public_show_sites"` and `"public_title_tags"` (`true`/`false`) in `data/config.json`, or the config page (Photo details panel), and a "Visitors may see the coordinates" tick on each observing site (`"public_coordinates"` on the site). No environment variables. All are off after an upgrade, so nothing about your telescopes or sites is public until you switch one on. On, visitors see the telescope and the site's name on a line under a published photo's title, and can search by them; "Add them to titles and addresses" also puts "(Telescope @ Site)" after the title everywhere a visitor reads it and into the photo's address (old addresses keep working: they redirect). A ticked site publishes its coordinates exactly as you entered them (up to five decimals) on the photos taken there, so leave a home address unticked. Your own Images page and download file names keep the titles as you typed them | all off |
| Show the version to visitors | `"show_version"` (`true`/`false`) in `data/config.json`; no environment variable, or the config page (Site panel). On, the header shows the version as a link to the project on GitHub. Off, signed-out visitors get neither, and `/api/health` answers them with `"version": null`; the owner still sees it when signed in. A monitor that reads the version from `/api/health` needs it on | on |
| AI overview: Claude API key | `ANTHROPIC_API_KEY` env, or `"anthropic_api_key"` in `data/config.json`. A secret: never shown again once saved. With it and `"ai_overview_enabled": true`, publishing a photo has its AI overview written. Also set on the config page, AI overview panel | none |
| AI overview: settings | `"ai_overview_enabled"` (`true`/`false`), `"ai_overview_model"` (a Claude model id), `"ai_overview_web_search"` (`true`/`false`), `"ai_overview_signed_in_only"` (`true`/`false`) and `"ai_overview_monthly_budget_usd"` (0 to 1000) in `data/config.json`, or the config page's AI overview panel; no environment variables. See "The AI overview and Anthropic" below | off, `claude-sonnet-5-6`, on, off, 5 |
| Data directory | `ASTROCAPTION_DATA_DIR` env | `/data` in the container |
| Default label style | `"default_style"` object in `data/config.json`, or the config page | built-in defaults (size-relative for the four size fields) |
| Default-enabled size | `ASTROCAPTION_MIN_LABEL_RADIUS_PERCENT` env, or `"min_label_radius_percent"`, or the config page: an object whose radius is at least this % of the image width starts drawn; 0 draws every object with a known size; applies to new solves and re-solves only | 0.4 (bounds 0–10) |
| Owner password | setup page, or `ASTROCAPTION_PASSWORD` env at first start, or the Config page later | required |
| Reverse proxy | `TRUST_PROXY=1` env: trust `X-Forwarded-*` from the proxy; session cookie `Secure` over https | off |
| Solve timeout | `ASTROCAPTION_SOLVE_TIMEOUT_SECONDS` env | 900 (bounds 1-86400) |
| Solve poll interval | `ASTROCAPTION_SOLVE_POLL_SECONDS` env | 5 (bounds 0.1-3600) |
| Upload chunk | `ASTROCAPTION_UPLOAD_CHUNK_MB` env: files larger than this go up in requests of this size | 16 (bounds 1-64) |

The observing sites are shown to the signed-in owner only: their names, positions and zones are on the config page and in `data/config.json`, and in no page, response or log line a visitor could reach.

Public gallery: when on, signed-out visitors see the published images at `/`, each with a
hover-to-reveal annotated preview and a link to the full-resolution annotated export; nothing
else (the editor, the config page, unpublished images) is reachable without signing in. Turning
it off (`ASTROCAPTION_PUBLIC_GALLERY=false` or the config page) serves 404 on every gallery route
and shows only the site title and a plain sentence at `/` (the header's own "Log in" link is
still there). An unrecognised value for `ASTROCAPTION_PUBLIC_GALLERY` is logged and leaves the
gallery on.

While the gallery is off the server does not make or keep the files it only makes for
visitors (zoom tiles and watermarked copies, about half of each export's size on disk).
Turning it off deletes the ones that exist, in the background; so does the first start of
this version on an instance whose gallery is already off. Your originals, exports and previews
are not touched. Turning it on again re-makes them in the background: the Images page shows
"Preparing the gallery copies…" on each card until its are ready, and with a watermark on an
image is out of the gallery until its watermarked preview exists.

**Watermark.** Off unless you switch it on. On, the gallery's pictures, the zoom tiles and the
download carry one line of text of your choosing (your name, or the site's address: the
config page has a button for that) in the corner, the size and the opacity you pick (four
sizes; 30 to 100 %, so a mark can be faint but never invisible). Your own files are never touched:
the editor, your export and the Images page show no mark, and the mark is put on separate
copies kept under `data/renders/<id>/public/`. It is in Inter, which covers Latin, Greek and
Cyrillic; other scripts would show as empty boxes. A mark in a corner deters casual reuse and
no more: it can be cropped out. What it costs: per published image two stamped previews and
one more full-size JPEG about the size of the export, and every change of the text or the
corner re-makes those and cuts every tile set again, in the background (minutes for a large
gallery). Right after you switch it on, the gallery is empty for the few seconds the stamped
previews take, and zoom and download return image by image; after a later change, visitors
keep seeing the previous mark until each picture is re-made. Switching it off shows your
clean files at once. If you edit `config.json` by hand instead, the gallery follows at once
and the re-making waits for the next start: after switching it on by hand the gallery stays
empty until you restart the app. A hand edit that leaves `"watermark_enabled"` on with no
usable `"watermark_text"` (missing, longer than 80 characters, more than one line), or sets
`"watermark_enabled"` to something other than `true` or `false`, does not switch the mark
off: the gallery shows nothing until the text is repaired or the switch is `false`, and the
log says so at start-up. Your pictures are never shown clean because of a typo.

**Unlabelled zoom and download** is off unless you switch it on. Off, a visitor sees your photo without
labels only at preview size (2048 px); the full resolution exists publicly only with the
annotations on it. On (`ASTROCAPTION_PUBLIC_PLAIN_ZOOM=true` or the config page's "Unlabelled
zoom and download"), the viewer's Labels switch shows the clean photo as sharp as the annotated
one, and with Labels off the Download link gives that photo at full size: a JPEG made anew
from its pixels, with your watermark when one is on and without the EXIF or other data your
upload carries. The original file itself
is still never served. Switching it on cuts a second tile set for every published image in the
background (see the tiles note below for time, memory and disk); switching it off stops serving
them at once and deletes them. An unrecognised value, in the environment or in `config.json`,
is logged and counts as off; an empty `ASTROCAPTION_PUBLIC_PLAIN_ZOOM=` is no setting at all,
as for the other variables, and leaves the choice to `config.json` or the config page. If you
edit `config.json` by hand instead of using the config page, switching off still stops serving
at once, but the files are deleted, and after switching on the sets are cut, at the next start.

Solve timeout and poll interval are not exposed on the config page; they are read once at
process start, so changing one means restarting the app. Unset or blank = the default; a
non-numeric, non-finite or out-of-range value falls back to the default with one log line
naming the variable and the bounds. Under `compose.yml` they have to be added to the service's
`environment:` list (two commented-out lines there show the spelling). The browser test suite
sets them low, in `frontend/e2e/app.env`, so a timed-out solve can be exercised in seconds.

Values set by environment variables win over `data/config.json`; the config page shows
them read-only and names the variable that pinned each one. `max_upload_mb` outside 1-1024 is
clamped when the file is read, with a line in the server log.

`data/config.json` is created by the app (uid 1000 inside the container) with owner-only
permissions (0600); editing it directly on the host may need `sudo`.

Setup adds `password_hash` and `session_secret` to this file; leave those two alone. A minimal
`data/config.json`:

```json
{
  "nova_api_key": "your-key-here",
  "max_upload_mb": 60,
  "site_title": "My sky",
  "site_description": "Deep-sky photographs from my back garden, with every object labelled.",
  "default_style": { "name_preference": "popular", "font_file": "Inter-Regular.ttf" }
}
```

`default_style` accepts any field of the style object (font file, colours, halo, sizes) and
applies to newly solved images. Only the fields you list are overridden; anything you leave
out keeps its built-in default, and for `font_size`, `halo_width`, `marker_width` and
`marker_min_radius` that default is derived from each image's size. Colours are `#RRGGBB`
(`"#ffd54a"`, not `"yellow"`), sizes are whole numbers within the bounds the API accepts
(font size 6-500, halo and marker width 0-100 and 1-100, marker minimum radius 1-400, max
aliases 0-5) and the font is a bundled file name. The bundled families are listed in
`fonts/README.md`; a `font_file` that is not bundled is ignored with a server-log warning and the default
`Inter-Regular.ttf` is used. A value the page cannot represent — a colour by name, a size out
of range, a field that is not part of the style — is dropped when the file is read, with a
warning in the server log naming the field; the rest of your `default_style` still applies.

`name_preference` picks the label's primary line: `popular`
(Messier, Caldwell, Sharpless and Barnard first, then NGC, then IC, then other catalogues,
then common names) or `ngc_ic` (NGC and IC designations first). Stars show their proper name
first, then the Bayer letter, then the Flamsteed number. The alias line drops the primary
name, prefers common names ("Great Orion Nebula" before "NGC 1976"), leaves out
star-catalogue ids when a better name exists, and shows at most `max_aliases` names (default
2; 0 hides the line). Images solved before this version keep their saved layout, but their
alias lines follow the new rule, so exports made after the upgrade can differ from earlier
ones. The names themselves are attached when an image is solved: a catalogue update (for
example "Running Man Nebula", which used to read "the Running Man Nebula") reaches an image
already solved only after you re-solve it. The same holds for a name the table moves from one
object to another: "Flame Nebula" went from IC 434 to NGC 2024, and an image solved before that
keeps it among IC 434's names until its Re-solve, which refreshes the names and keeps the
labels where they are. Nothing takes a name off a stored object otherwise, because the stored
names do not say which came from nova and which from the table (#309). The exception is a new version of the bundled position
catalogue: the first start after such an upgrade revisits every solved image and adds what the
catalogue newly reports. The version that prepares the Catalogues section adds the Pleiades
(M 45), the Hyades (C 41), the Double Cluster (C 14), the Coalsack (C 99) and M 40 to frames
that contain them, and the name M 102 to NGC 5866. Those images read as changed since their last
export, and with the default name preference an NGC 5866 label now leads with "M 102".

The config page edits the same object: blank fields keep the built-in defaults, and saving
stores exactly the fields shown filled in, so clearing one there removes it from the file.

The file is re-read whenever it changes, so every setting in it is live without a restart, and
`/api/health` reports any parse error in the file. The key itself is never logged and never
returned by the API; `GET /api/config` (owner-only) reports only whether one is set.

### The AI overview and Anthropic

An AI overview is a short text about a published photo, written by Anthropic's Claude from
the picture and its labels: what the labelled objects are and how they relate. Visitors read
it in the gallery viewer, in a panel beside the photo (a sheet from the bottom on a phone),
under the line "Written by AI. It may contain mistakes." It is **off by default** and costs
money on your own Anthropic account.

**Switching it on.** Config page, AI overview panel: paste a Claude API key (from the Claude
Console; the account needs credits), save, pick a model from the list your key offers (each
with its price), tick "Write AI overviews" and save. The key is stored in `data/config.json`
and never shown again; with `ANTHROPIC_API_KEY` in the environment the field is locked.

**What is sent to Anthropic, and when.** For each overview: the photo's annotated preview (at
most 2048 px) and the list of its enabled labels (names, kinds, rough positions, the field's
position and size). Nothing else leaves the server: not the original upload, not the title,
not your other settings. An overview is written when

- you publish a photo while the feature is on;
- you export a published photo again and the export changed *which labels* it shows (a new
  font or colour alone writes nothing);
- you ask: **Write the overview**, **Regenerate** or **Retry** in the viewer when signed in,
  **Retry** on the Images page, or **Write overviews for all published photos** in the panel,
  which names the count and the likely cost first.

Switching the feature on writes nothing by itself. Visitors can only read; nothing a visitor
does causes a request to Anthropic.

**What it costs.** In our trial with Claude Sonnet 5.6 an overview cost about $0.03 without
web search and about $0.28 with it. The panel shows the month's spend, the number of
overviews and their average. Costs are counted from Anthropic's own usage figures with a price
table shipped in the app (a release updates it when Anthropic's prices change). The **monthly
budget** (default $5, calendar month, UTC) is checked before each overview: once it is reached
nothing new is started, what waits is written when the next month starts, and 0 writes
nothing. The one overview being written when the budget is reached is finished, so a month
can end up to one overview over. A run that
is cut off (a restart mid-run, a dropped connection) is still charged, as an estimate,
because Anthropic bills for it.

**Web search.** On by default: Claude may make up to 4 searches, restricted to NASA, ESA,
ESO, NOIRLab, Wikipedia, SIMBAD/NED and arXiv, and the overview then ends in a Sources list.
Links to any other site are dropped. It needs web search left allowed in the Claude Console
(it is unless an administrator switched it off). Off, overviews are written from the model's
own knowledge, at about a tenth of the cost.

**Hiding overviews from visitors.** "Hide overviews from visitors" keeps writing them but
shows them only to you when signed in.

**Search engines.** A published photo's page carries its overview as plain text in the HTML
the server sends, and opens its description with it, so a search engine can read it without
running the app. While "Hide overviews from visitors" is on, or the feature is off, the text
is in no page the server sends, to anyone.

**Good to know.**

- An overview is written from the labels as your last export drew them, since a visitor reads
  it beside that picture. A photo exported before this feature existed whose annotations you
  edited afterwards, or one last exported by a version older than 0.1.0, has to be exported
  again first; the panel says how many such photos there are.
- Nothing is written while the public gallery is off.
- When the account itself is the problem (Anthropic refuses the key, there are no credits,
  web search is switched off in the Console, or the key cannot use the chosen model), the
  queue pauses and the Images page and the panel say so. The photos that were waiting stay
  queued and have no button of their own. The queue tries again by itself within the hour,
  and at once when you save a change on the config page (re-entering the key counts), ask
  for any other overview, or restart the app.
- An overview that fails for another reason is tried once more after 5 minutes, then waits
  for your Retry. One that timed out is not tried again by itself.
- `ANTHROPIC_BASE_URL`, if set in the environment, is honoured by the Anthropic library: every
  request, with your key, the picture and the labels, then goes to that address instead of
  Anthropic's. Leave it unset unless you run a proxy you trust.
- Upgrading from a version before this feature migrates the database to schema 12 on start
  (two new tables and one new column; nothing existing is changed). As always, an older
  version cannot open the migrated database.

## Data directory layout

```
data/
  astrocaption.sqlite        images, catalogue objects, annotation layouts
  config.json                optional, see above
  config.json.lock           empty; serialises writers to config.json (safe to leave alone)
  uploads/<id>/original.*    your file, byte-for-byte; never modified
                             (files made from it carry its pixels and colour profile only: see
                             "Comments in older files" below)
  uploads/<id>/preview.jpg   ≤ 2048 px
  uploads/<id>/thumb.jpg     ≤ 400 px
  uploads/<id>/solve.jpg     ≤ 3000 px copy that is sent to nova
  uploads/<id>/nova_annotations.json, wcs.fits
  renders/<id>/annotated.jpg, annotated_preview.jpg
  renders/<id>/public/       stamped copies for visitors while the watermark is on
  renders/<id>/tiles/        zoom tiles of a published image: annotated/ from its export, and
                             plain/ from the original, with the unlabelled download, while
                             Unlabelled zoom and download is on (see below)
```

**Comments in older files.** Up to v0.5.5, a JPEG upload that held a comment (a line of
text some editors and cameras write into the file; not EXIF, which was never copied) had that
comment copied into its previews, thumbnail, export and tiles, and so shown to visitors who
looked inside those files. Later versions copy nothing but the pixels and the colour profile.
Files already made are not rewritten. If an upload of yours has such a comment and you mind:
export the image again, which re-makes its export, annotated preview, tiles and stamped
copies. Its plain preview and thumbnail are only made at upload, so those change only if you
upload the picture again as a new image (its labels would have to be redone). `exiftool -Comment uploads/*/original.*`
in the data directory lists the uploads that have one.

Published images get a set of zoom tiles for the gallery viewer, cut from the export in the
background: when you publish, when you export a published image again, and at start-up for any
published image whose tiles are missing or older than its export. The first start after upgrading to a version with tiles
therefore cuts them for every published image; the log shows one `tiles: cut <id>` line each.
Tiles take about half the export's size on disk (0.2 to 0.4 MB per megapixel). With Unlabelled
zoom and download on there are two sets per published image, so about twice that, and the
second also holds a full-size JPEG of the photo for the download (about the size of the
export). The first start after upgrading
to a version with the unlabelled download cuts the unlabelled sets once more, to add it.
Cutting holds the whole picture in memory, about 5 to 10 bytes per pixel, so a 100-megapixel
image needs about 1 GB for a few seconds, the same order as exporting it. Only one picture is
cut or exported at a time: an export you start while a cut is running waits for that one
image (seconds, even at 200 megapixels on a desktop CPU) and then runs. The tiles can be
deleted at any time; they are cut again at the next start. Restoring `data/` with a tool that
does not keep file times (a plain `cp -r`) also makes the next start cut them all once more.

The gallery's viewer (a published image's own page) draws those tiles with OpenSeadragon, an
open-source library under the BSD 3-Clause licence that ships inside the image; there is
nothing to install or configure. Its licence text is served by your site at
`/licenses/openseadragon.txt`, as that licence asks.

The container runs as uid 1000. If `./data` is owned by another user you will see
`cannot write to /data` on start; fix it with `chown -R 1000:1000 data`.

Run one AstroCaption per data directory. Two running at once on the same `./data` (a second
`docker compose up` from a copy of the stack, or a container beside a checkout started with
`make dev`) is not supported and nothing stops it: each start clears what it takes for
unfinished tile cuts, the other's included, so a published picture can lose its zoom. A
second site needs its own directory.

## Releases, tags and upgrades

Images are published to `ghcr.io/ddovidenko/astrocaption` by the release workflow when a
`vX.Y.Z` tag is pushed:

| Tag | Meaning |
|---|---|
| `X.Y.Z` | that release, never changes |
| `X.Y` | the newest patch of that minor |
| `latest` | the newest stable release (never `main`, never a pre-release) |

Pre-releases (`0.2.0-rc1`) get only their own tag and are marked as such on the GitHub
Releases page, which also carries the release notes and the `compose.yml` of that version.

To upgrade an instance that uses `compose.yml` as shipped (`image: …:latest`):

```sh
docker compose pull && docker compose up -d
```

Back up `./data` first: the database schema is migrated forward on start, and an older image
refuses to start on a database written by a newer one. The version that lets a photo carry a
telescope and a site (#510) moves it to schema 13: two empty columns, nothing existing changed.
The one after it moves it to schema 14: one new, empty table, in which a delete notes that a
photo's files are still to go, so that a restart in the middle of a delete no longer leaves
folders behind in `data/uploads` and `data/renders` (the next start removes them, and only
them: a folder the app has no record of deleting is never touched). The one that shows the day
a photo was taken (#535) moves it to schema 15: one new column, filled at the first start by
reading the header of each original once (the files themselves are never written to, and a PNG is only looked at before its pixels); a photo
whose file carries no date keeps showing its upload day. Pin `image:` to `X.Y` if you would rather
take patches only, or to `X.Y.Z` and upgrade by editing the tag, which is what a server you look
after once a month wants.

The first start after upgrading to a release that ships a newer bundled object catalogue looks up
every solved image once more (a few seconds per hundred images, before the server answers) and adds
the new objects beside the existing labels; those images then show their export as out of date. An image
the lookup cannot handle is logged and left as it was; the server starts regardless.

The first start after upgrading to a release with the kind filter also classifies every stored
object once (the objects table gains a `kind` column; a moment per thousand objects), so the
Images page and the gallery can filter by it; every later start re-checks those kinds against
the bundled names table, so a release that updates the table needs no re-solve.

The first start after upgrading to 0.2.0 builds the index behind the Catalogues section: for
every solved image, which Messier, Caldwell, Sharpless and Barnard entries it holds and whether
their labels are on (a moment per hundred images, before the server answers). Nothing is
re-solved and no label moves. Every later start re-checks the index against the stored labels.

The package is public: pulling needs no GitHub account or `docker login`. If you run a fork,
its first release pushes a *private* package (GHCR starts every new package that way); make it
public, or `docker login ghcr.io` on the server, before `docker compose pull` will work.
Maintainers: the release steps are in `RELEASING.md`.

## On a public server

The container is one process on one port and keeps every file under `./data`, so it fits any
Docker host: a VPS, a home server, a NAS. Install Docker Engine and the compose plugin from
[Docker's own instructions](https://docs.docker.com/engine/install/); the rest is the same
everywhere:

- Put TLS in front. The app speaks plain http; a reverse proxy (next section) terminates https,
  and with `TRUST_PROXY=1` the session cookie is `Secure`. Finish setup right after the first
  start: until then anyone who can reach the port can claim the site (or set
  `ASTROCAPTION_PASSWORD` for the first start).
- Firewall: allow 22, 80 and 443 and nothing else. Use the provider's firewall (Hetzner, DigitalOcean,
  …) or `iptables` rules you control: **Docker's published ports bypass `ufw`**, because Docker
  writes its own `iptables` rules. Publishing the app's port on loopback only (below) is the
  other half of the same precaution.
- `./data` must be writable by uid 1000 (`chown -R 1000:1000 data`), see "Data directory layout".
- Back up `./data`, and nothing else; a nightly `tar -czf astrocaption-data-$(date +%F).tgz data`
  is enough. Upgrade by changing the tag (or `docker compose pull` on `latest`) after a backup.
- Restore with the stack stopped: `docker compose down`, unpack the tarball so `data/` sits next
  to `compose.yml` again (not `data/data/`), `chown -R 1000:1000 data`, then `docker compose up -d`.
  A bind mount pins the directory the container was started with, so a `data/` deleted and
  recreated under a running container is invisible to it: the app behaves like a fresh install
  and writes into the deleted directory until the stack is restarted. Do not complete setup in
  that state; restart instead.
- Uploads are large requests, but never larger than one chunk (16 MB by default, table above): a
  file bigger than that goes up in several requests of that size. Every proxy below sets a body
  limit that leaves room for one chunk; the app's own upload limit (default 60 MB, config page)
  is independent of it.

## Behind a reverse proxy

The app listens on port 8000 inside the container. Two shapes, both exercised:

### A proxy installed on the host

The stock `compose.yml`, with the port published on loopback so only the proxy can reach it:

```yaml
    ports:
      - "127.0.0.1:8080:8000"
    environment:
      - TRUST_PROXY=1
```

Caddy (`/etc/caddy/Caddyfile`; the `{` after `request_body` has to end its line):

```
sky.example.com {
    reverse_proxy localhost:8080
    request_body {
        max_size 100MB
    }
}
```

nginx:

```
server {
    server_name sky.example.com;
    client_max_body_size 100m;
    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_read_timeout 300;
        proxy_set_header Host $host;                     # nginx would send 127.0.0.1:8080 otherwise
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $remote_addr;   # replace, never append: the app reads the first entry
    }
}
```

Caddy sends the host and both forwarded headers by default and replaces any a client supplied;
nginx needs the three `proxy_set_header` lines (upgrading from a release before 0.1.0: add the
forwarded ones, or the cookie stops being `Secure` behind nginx; upgrading from a release before
the sitemap: add the `Host` line, or the links the app writes for crawlers and preview cards
name `127.0.0.1:8080` instead of your site).

### A proxy that is itself a container

One proxy container owns 80/443 for every site on the host and reaches each app over a Docker
network. The app's service then publishes no port at all and joins that network; everything else
in `compose.yml` stays:

```yaml
services:
  app:
    image: ghcr.io/ddovidenko/astrocaption:latest   # or a pinned X.Y.Z: "Releases, tags and upgrades"
    # no ports:
    networks: [proxy]
    volumes:
      - ./data:/data
    environment:
      - TRUST_PROXY=1
      - NOVA_API_KEY=${NOVA_API_KEY:-}
    restart: unless-stopped
networks:
  proxy:
    external: true          # docker network create proxy, once; the proxy container joins it too
```

The proxy addresses the app by service name on that network. For Caddy, with the site's stack
directory named `astrophoto`, the upstream is `astrophoto-app-1:8000` (or set
`container_name`), and the block is the one above with that upstream. Reload the proxy after
adding a site; a `docker compose up -d` of the app needs nothing on the proxy side.

### What `TRUST_PROXY=1` does

The app then trusts the proxy's `X-Forwarded-Proto` and `X-Forwarded-For` headers from every
upstream: the session cookie is marked `Secure` when the request came in over https, and the
address the proxy reports is what the access log shows. Signing in over plain http (the LAN
address, or `http://localhost:8080` straight at the container) keeps working with the flag set;
that cookie is simply not `Secure`.

With the flag on, a client that reaches the container directly can set those headers itself.
That changes only the `Secure` attribute of its own cookie and the address in the log line, so
it is harmless, but it is why the host-proxy shape publishes the port on loopback only and the
container-proxy shape publishes none. With the flag off, only uvicorn's default applies:
forwarded headers are honoured from loopback peers (`FORWARDED_ALLOW_IPS`), which is the case
for the `make dev` Vite proxy.

The links the app writes for crawlers and link previews (the canonical URL, the preview-card
image, `/sitemap.xml`) use the scheme and host of the request as the proxy passes them on:
`X-Forwarded-Proto` for the scheme (so the flag matters here too: without it a proxied site
advertises `http://` links) and the `Host` header, which Caddy forwards by default and nginx
only with the `proxy_set_header Host $host;` line of the snippet above.

### Behind Cloudflare

A proxied ("orange cloud") record works, with three things to know:

- SSL/TLS mode **Full (strict)**, never Flexible: with Flexible the origin sees plain http and the
  cookie is never `Secure`. The origin certificate can be a Cloudflare Origin CA certificate (15
  years, trusted only by Cloudflare) or Let's Encrypt. For Let's Encrypt via the HTTP-01
  challenge, "Always Use HTTPS" redirects the challenge away: grey-cloud the record until the
  first certificate is issued, then proxy it again.
- Cloudflare's own `X-Forwarded-For` lists its edge; the visitor's address is in
  `CF-Connecting-IP`. Have the proxy forward that one instead, so the access log shows the real
  visitor. Caddy: `header_up X-Forwarded-For {http.request.header.CF-Connecting-IP}` inside the
  `reverse_proxy` block; nginx: `proxy_set_header X-Forwarded-For $http_cf_connecting_ip;`.
- The free plan caps request bodies at **100 MB**. Uploads are chunked (16 MB per request by
  default, `ASTROCAPTION_UPLOAD_CHUNK_MB`), so the app's upload limit can sit anywhere up to its
  1 GB maximum; keep the chunk under the cap.

Other setups (a Cloudflare Tunnel, Tailscale, a reverse proxy on another machine) follow the same
two rules: the proxy terminates https and sends the two forwarded headers, and nothing but the
proxy can reach the app's port.

## A published image is missing from the gallery, or has no zoom

The pictures visitors get (the zoom tiles and, with a watermark, the watermarked previews and
download) are made in the background after a publish or an export. If one cannot be made, the
image stays published but visitors get less: no zoom, or, with a watermark on, the image is
left out of the gallery until its watermarked copy exists (never shown without the mark).

The server tries once more after a minute and then stops. The Images page then says so: the
image's card reads, for example, "Not in the gallery: its watermarked copies could not be
made." with a **Retry** button, and a line at the top of the page counts the images affected,
with **Show them** and **Retry all**. While copies are still being made the card says
"Preparing the gallery copies…" and clears by itself.

The page never shows the reason. That is in the log:

```
docker compose logs app | grep "tiles:"
```

`tiles: cutting <id> failed` and `tiles: stamping <id> failed` carry the reason; `tiles: giving
up on <id>` means the retry failed too. The usual causes are a full disk and a `data/renders`
directory the container's user cannot write to. Once that is fixed, press **Retry** on the
card or **Retry all** at the top of the Images page. Exporting the image, unpublishing and
publishing it, or restarting the container (which looks for everything that is missing) try
again too.

## Getting help

- Questions about installing or running it (Docker, a reverse proxy, the nova key, a lockout) go to
  [Discussions Q&A](https://github.com/ddovidenko/astrocaption/discussions/categories/q-a).
- A solve that failed or came back wrong: the **Solve failure** issue form. Have the failure sentence
  from the image card, the card's nova status link, and the image size to hand; most solve failures are
  about the image (too few stars, an extreme field), so try *Re-solve* with scale hints first.
- Anything else that does not work as this file says: the **Bug report** form. It asks for the version
  (`/api/health`) and the last log lines, `docker compose logs --since 10m app`. The server never logs
  the key, the password or your image, but look the lines over before pasting them.

## Running from source (development)

```sh
make install        # backend venv + frontend packages (needs python3 ≥ 3.13 and node ≥ 22.22)
make dev            # API on :8000, Vite on :5173 with /api and /fonts proxied
make test           # pytest + vitest
make lint           # ruff + mypy + eslint + tsc
make e2e            # browser smoke test, plus the Vite dev server through its /api proxy
```

Open **http://localhost:5173**: that is the working tree, live-reloaded. Port 8000 serves the API and, when
`backend/static` exists, the last built bundle (from `npm run build` or a docker build), which can be days behind
the source you are editing.

No local toolchain? The repo carries a devcontainer (`.devcontainer/devcontainer.json`: Python 3.15, Node 26,
`make install` on create). Open it in a GitHub Codespace (*Code → Codespaces → Create*) or in VS Code's
Dev Containers extension, then run `make dev` as above; Codespaces forwards port 5173 and opens it.

| Dev-only setting | Where | Default |
|---|---|---|
| Dev proxy target | `ASTROCAPTION_DEV_PROXY_TARGET` env, read by `frontend/vite.config.ts` | `http://localhost:8000` (the uvicorn `make dev` starts) |

`make e2e` sets `ASTROCAPTION_DEV_PROXY_TARGET` itself, to the app under test; setting it by hand
also moves the Vite dep cache to `node_modules/.vite-e2e`, so a suite run cannot disturb the cache
of a `make dev` server that is already up.

The browser test runs against a fake nova that replays recorded responses, so it never contacts
nova.astrometry.net and never touches `./data`. The first run downloads Chromium (about 170 MB, into
`~/.cache/ms-playwright`); on a fresh host without a desktop, install its libraries once with
`cd frontend && npx playwright install-deps chromium` (needs sudo).

The dev server uses `./data` in the repo (git-ignored).

To have the dev servers come up whenever the machine (or the WSL distro) boots, on a host with
systemd:

```sh
make dev-service          # installs and enables /etc/systemd/system/astrocaption-dev.service (sudo)
journalctl -u astrocaption-dev -f
sudo systemctl stop astrocaption-dev    # before running make dev by hand; start it again afterwards
make dev-service-remove   # undo
```

The unit runs `make dev` from this checkout as your user. Under WSL the distro itself only starts
when something launches it; to bring it up at Windows sign-in, add a Task Scheduler entry that runs
`wsl.exe -d <distro> --exec /bin/true`.
