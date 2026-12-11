# Gallery viewer (#303) — design

Implements issue #303 (to be moved to milestone "Later (post-v1)"): SPEC.md § 5.5 changes (the
full-size view, the "never public" rule), § 7 gains the tile files, § 8 gains routes and four
config keys. Behaviour agreed with the owner in conversation on 2026-12-08. Items marked
**(builder's call)** were decided while writing this document and are listed for the owner at
the hand-over.

## Goal

The page behind a gallery thumbnail is limited: a 2048 px picture boxed into the window, a hover
swap and a download link. The owner's photos run to 100–220 megapixels, and a visitor cannot
look into them without downloading a 40 MB file.

The owner wants a traditional gallery experience: click a thumbnail, get the picture large, zoom
and pan into its full resolution with the annotations on it, and step on to the next picture.

Success: on `/gallery/:id` the picture fills the window; wheel, drag and pinch zoom it down to
the export's own pixels on a desktop and on a phone, loading only what is on screen; one control
shows or hides the labels; Previous and Next walk the list the visitor came from; the
full-resolution annotated export still downloads untouched.

## Non-goals

- Any change to the editor, to the export renderer or to the annotation JSON. Preview/export
  parity (CLAUDE.md hard rule) is not touched: the viewer shows pictures the server already
  rendered.
- Zoom on the grid cards or on the Catalogues cards. The cards keep today's hover swap.
- A download of the unlabelled picture. The download stays the annotated export (with the
  watermark below when that is on).
- A watermark on the owner's own export or in the editor, a logo or image watermark, a mark
  repeated across the picture, per-image watermarks.
- Drawing labels live in the visitor's browser (it would send annotation data and fonts to
  visitors and still need annotated tiles while the setting below is off).
- A viewer for the owner's unpublished images. The owner sees the viewer on `/gallery/:id`, as
  visitors do.
- A slideshow, a fullscreen-API button, comments, EXIF, sharing buttons.

## Anti-goals

- An upgrade must never make anyone's unlabelled full-resolution picture public unasked.
- The uploaded JPG is never modified (hard rule). Tiles are new files cut from it.
- The viewer must not make the gallery list heavier to load.
- A visitor must never see a broken or empty viewer because tiles are not there yet.

## Constraints

- One container, one process, SQLite; tiles are plain files under `data/renders/<id>/`.
- Upload limit is 300 megapixels; the owner's largest image is 18252 × 12016. Cutting tiles
  must work within the memory the export already needs for the same image.
- Public routes stay read-only and never expose unpublished images; responses carry no server
  paths.
- Touch: the page must not scroll or zoom while the picture is pinched (the lessons of #57 and
  #272 apply; a real-iPhone check waits for a release).
- New dependency approved by the owner on 2026-12-08: `openseadragon` 6.1.1 (BSD-3-Clause, no
  dependencies, typings included, about 87 KB gzipped). Nothing else is added; the tiles are cut
  with Pillow.

## Approaches

1. **One recompressed full-size picture per view.** Ruled out by the owner's library: a
   104-megapixel picture is about 400 MB decoded, phones refuse or shrink it, and every visitor
   downloads all of it to look at one corner.
2. **Tiles cut on request and cached.** The first visit to each image decodes a 40 MB JPEG on a
   small host and waits for it. Saves disk and nothing else.
3. **Tiles cut once, in advance (chosen by the owner).** A pyramid of small recompressed squares
   per picture, written when the image is published or re-exported; the viewer fetches only the
   squares on screen. Costs disk.

For the viewer inside approach 3 the owner chose OpenSeadragon over a hand-written tile viewer
on Konva, on condition that it is free to include (it is).

## Decided with the owner

- **Viewer.** `/gallery/:id` becomes the viewer. Labels are shown by default.
- **Labels are a switch, not a hover.** A "Labels" on/off button in the viewer, with a key. The
  hover swap stays on the grid cards.
- **Previous / Next follow the list the visitor came from**: the same search, chips, dates or
  Catalogues entry. From a direct link they walk the whole gallery, newest first.
- **The unlabelled full-resolution picture is public only when a site setting says so.** New
  config key, off by default. While it is off the viewer zooms the annotated picture at full
  resolution and the unlabelled view stays the 2048 px preview.
- **Tiles are recompressed** to a level a person cannot tell from the source, to save
  bandwidth. The download stays the lossless-as-today annotated export.
- **Catalogues path unchanged**: card → the filtered gallery list → the image page.
- **Watermark (added by the owner on 2026-12-08).** A site setting, off by default, stamps a
  line of text on everything a visitor can take away. The owner sets the text (their own words
  or the site's address, e.g. `astrophoto.dovidenko.com`) and picks the corner on the config
  page. The owner's own export stays clean: only the visitor copies carry the mark. Accepted by
  the owner: a corner mark deters casual reuse and can be cropped out.

## Design

### Tiles (backend)

- A new module (`backend/app/tiles.py`) cuts a pyramid from an RGB image: level 0 is the full
  size, each further level half the one before, down to the first level that fits one tile.
  Tiles are 512 px squares without overlap **(builder's call)**; edge tiles are smaller.
- Files: `data/renders/<id>/tiles/<set>/<level>/<col>_<row>.<ext>` with `<set>` one of
  `annotated`, `plain`, and a `tiles/<set>/meta.json` naming width, height, tile size, level
  count, format and the source it was cut from (the export time for `annotated`; a constant for
  `plain`). A set is written into a temporary sibling directory and swapped in by rename, so a
  reader sees the old set or the new one, never a mix; `meta.json` present means the set is whole.
- **Annotated set**: cut from `annotated.jpg`, at the export's own size (an export made with
  `scale` below 1 gives a smaller pyramid). **Plain set**: cut from the original upload at its
  own size, colour profile handled as the preview's is (`_open_rgb`). The viewer lays both over
  the same rectangle, so differing pixel sizes still register.
- **Format and quality (builder's call, by measurement).** PR 1 starts with a measurement on
  three of the owner's real images (a 219 MP mosaic, a 104 MP frame, a typical 18 MP one; read
  from `data/`, never written there): JPEG and WebP at two or three quality levels, reporting
  set size on disk, cutting time, peak memory, and the worst-tile error against the source. Pick
  the smallest setting whose tiles show no banding in faint nebulosity or blocking around stars
  at 100 %, and show the owner the table and a few crops before fixing it. The dev checkout's
  `data/` holds images of all three sizes. The rest of PR 1 is built against a provisional
  setting meanwhile; the owner's choice gates the merge, not the work. The format lives in
  `meta.json`, so it can change later without a migration.
- **When sets are cut.** A single background task in the app process (a queue beside the solve
  worker, one image at a time, work in `asyncio.to_thread`) **(builder's call)**:
  - on publish, and on export while published: the annotated set;
  - the plain set too when the setting is on;
  - at start-up: every published image whose set is missing or names an older export
    (this is the backfill after the upgrade, and the repair after a crash mid-cut);
  - when the setting is switched on: the plain set of every published image.
  Unpublishing leaves the files (republishing is then instant); deleting an image removes them
  with the rest of its render directory. Switching the setting off stops serving plain tiles at
  once and removes the plain sets in the background.
- **One large picture in memory at a time (builder's call).** The cutting task and the export
  share one lock, so a 219 MP cut and a 219 MP export are never decoded together (the first
  start after the upgrade would otherwise double today's peak and risk the process being
  killed). An export asked for while a cut runs waits for that one image's cut to finish, then
  goes ahead of the rest of the queue. The measurement reports how long a cut takes, so the
  longest such wait is known before this is merged.
- A failed cut is logged with its traceback and leaves the image without that set; the viewer
  then falls back (below). It is retried at the next start-up or export.

### Setting

- Config key `public_plain_zoom: bool = False`, env `ASTROCAPTION_PUBLIC_PLAIN_ZOOM`, resolved
  and reported like `public_gallery_enabled` **(builder's call on the name)**.
- Config page: one checkbox under the public-gallery one, worded for what it exposes: "Let
  visitors zoom the unlabelled photo at full resolution. Anyone can then copy it." Disabled with
  a note when the env var sets it, as the gallery switch is.

### API

- `GalleryItem` gains `zoom: {annotated: TileSet | null, plain: TileSet | null}`, where
  `TileSet` is `{width, height, tile_size, levels, url}` and `url` is a template the viewer
  fills (`/api/gallery/{id}/tiles/annotated/{level}/{col}_{row}?v=<export time>`). `null` means
  "no tiles: use the preview". `plain` is always `null` while the setting is off.
- `GET|HEAD /api/gallery/{id}/tiles/{set}/{level}/{col}_{row}`: the same visibility rule as
  every gallery file (`_visible`), 404 for an unknown set, a tile outside the pyramid, or
  `plain` while the setting is off. The cache header is the gallery's existing `CACHE`
  (`public, no-cache`) **(builder's call)**: a browser keeps each tile but asks the app whether
  it may still use it, so unpublishing an image or switching the setting off takes effect at
  once. A long lifetime would be faster on a repeat visit and would leave unlabelled tiles in
  caches after the owner withdrew them. The three path parts are integers
  validated by the route, never joined into a path as text.
- `GET /api/gallery/{id}/neighbours` with the list's filter parameters (`q`, `kind`, `since`,
  `until`, `entry`) answers `{previous: id | null, next: id | null}` in the list's order (newest
  first: `next` is the older one). An image not in the filtered set answers both `null`
  **(builder's call)**.
- `robots.txt` already allows `/api/gallery/`. No sitemap change.

### Viewer (frontend)

```
┌──────────────────────────────────────────────────────────────────────┐
│ ← Gallery  Veil Nebula · uploaded 12 Oct 2026   [Labels ●] [↓ Download] │  ← floats over the
│                                                                      │    picture, fades when idle
│ ‹                                                                  › │
│                 (the picture, the whole window, dark                 │
│                       surround, zoom + pan)                          │
│                                                                      │
│                                          [−] 12% [+] | Fit | 100%    │
└──────────────────────────────────────────────────────────────────────┘
```

- `GalleryImagePage` becomes the viewer. **Decided with the owner on a working mock-up
  (2026-12-08): the page is immersive and its controls float.** The site header is not shown on
  `/gallery/:id`; the dark stage is the whole window (`100dvh`) and the page does not scroll.
  "← Gallery" in the viewer's bar is the way out (and `Esc`).
- The bar (back link, title, upload day, Labels switch, Download with the pixel size) lies over
  the top of the picture on a dark gradient; the zoom cluster (−, the zoom as a percentage of
  the picture's own pixels, +, Fit, 100%) is a pill at the bottom right. All of them fade out
  after 2.6 s without a pointer move, press, wheel or key and return on the next one. They stay
  while keyboard focus is inside one of them or the pointer rests on one, and a visitor who
  prefers reduced motion gets no fade animation **(builder's calls)**. A short note ("Labels
  off") confirms the switch.
- The same route, with the same hidden header, shows "This image is not published." and the
  back link when there is nothing to show.
- OpenSeadragon is loaded with `React.lazy`/dynamic import so the list pages do not carry it,
  and wrapped in one component (`ZoomViewer`) that takes the two tile sets or preview URLs and a
  `labels` boolean. Its own navigation buttons are off; ours are React buttons.
- Both pictures are in the viewer at once, the annotated one on top; the Labels switch sets its
  opacity (a short fade), so zoom and position survive the switch. Where a set is `null` the
  2048 px preview stands in for it as a single-image source. With the setting off, a visitor
  zoomed in past the preview's pixels who switches Labels off therefore sees the preview
  enlarged and soft, at the same position **(builder's call: no jump in zoom and no disabled
  switch; to be judged at the smoke test)**.
- Controls: wheel / pinch zoom, drag pan, `+` `−` `0` (fit) `1` (100 %) keys, `L` labels, `Esc`
  back to the list. A double-click or double-tap goes round three stops: whole picture →
  halfway in → 100 % → whole picture (owner's request at the PR 2 smoke test, 2026-12-09).
  `←` `→` `↑` `↓` pan a zoomed picture (owner liked this at the same smoke test). Since PR 3
  `←` `→` step to the previous / next image while the picture is fitted and pan once it is
  zoomed (owner approved 2026-12-10, with: a step replaces the history entry, Back and `Esc`
  return to the filtered list from its top, and "n of N" comes from `neighbours` as
  `position` and `total`). Zoom stops at 100 % of the
  largest picture shown **(builder's call: no upscaling beyond the pixels)**. Every control is a
  real button with a label, reachable by keyboard.
- The Labels choice persists across Previous / Next within the visit (a URL parameter is not
  needed; component state lifted above the per-image part) **(builder's call)**.
- Previous / Next: the list pages link to `/gallery/:id` carrying their current filter query;
  the viewer passes it to `neighbours` and to the Back link, which returns to the same filtered
  list. The page's canonical link ignores the query (as the list's already does). The next
  picture's 2048 px preview is fetched ahead.
- Loading and failure: the preview shows at once under the tiles; a tile that fails leaves the
  coarser level in place. A viewer left open across a re-export has tiles that now answer
  404: on a failed tile the page reads the item again (at most once every few seconds) and, if
  its tile address changed, reopens the picture fitted to the window **(builder's call: the
  zoom position is not kept across that rare reopen)**. "This image is not published." stays as it is.
- Touch: `touch-action: none` on the stage, the page itself does not scroll on this route, the
  controls are at least 44 px. Pinch is not on any manual smoke list (devtools cannot do it);
  it is covered by OpenSeadragon and checked on the owner's iPhone after the release.
- Download: the existing link to the annotated export, with its pixel size.

### Watermark

- **A last step on visitor copies, outside the renderers.** `render.py`, the editor and the
  annotation JSON do not know about it, so the parity contract and its pixel test are
  untouched; the owner's routes keep serving `annotated.jpg` and `annotated_preview.jpg` as
  they are.
- **Config**: `watermark_enabled: bool = False`, `watermark_text: str` (one line, at most 80
  characters, trimmed; enabling with an empty text is refused in plain words) and
  `watermark_corner` (`top-left`, `top-right`, `bottom-left`, `bottom-right`; default
  `bottom-right`). The app has no stored site address (the head tags take it from each
  request), so "the site's address" is not a mode: the config page has a "Use this site's
  address" button that fills the text field from the browser's location
  **(builder's call)**. The config page shows the mark on a sample, in the manner of
  `LabelPreview`, and says that saving re-makes the pictures of every published image.
- **Look (builder's call, fixed for now, but for the font)**: one line in a bundled font named
  by file, which the owner picks from the same list as the label style's (`watermark_font`,
  default `Inter-Regular.ttf`; the owner's request at the smoke test, 2026-12-10), white at partial opacity with a soft dark edge so it reads on bright
  nebulosity and on black sky, its height a fixed fraction of the picture's shorter side, inset
  from the chosen corner by the same measure. Drawn with Pillow as text; the string is never
  interpreted as markup or as a path. Judged with the owner on real images at the smoke test.
- **What carries it** when the setting is on:
  - both tile sets (cut from the picture after the mark is stamped);
  - the two 2048 px pictures the gallery serves (`preview`, `annotated-preview`), stamped at
    that size so the mark is as legible there as at full size, and therefore the link-preview
    image too;
  - the public download: a second full-size file, the export with the mark, re-encoded as JPEG
    at high quality with the export's colour profile **(builder's call on the quality, from the
    same measurement)**. It is no longer bit-for-bit the owner's export; that file stays as it
    is for the owner.
  The 400 px thumbnails stay clean (text would not be readable).
- **Files**: `data/renders/<id>/public/` holds the stamped previews and download beside the
  tiles. With the setting off none of these exist and the gallery routes serve today's files.
- **One staleness rule.** Each set's `meta.json` (and one for `public/`) names what it was cut
  from: the export time and a digest of the watermark settings (empty when off). The cutting
  task re-makes whatever does not match, so "the export changed", "the watermark changed" and
  "the upgrade just happened" are the same case. Saving the watermark settings queues every
  published image; until an image's new files are swapped in, its old ones are served. The
  `?v=` on the public URLs includes the digest so a browser does not reuse an old picture.
- **Never a clean copy by accident.** While the watermark is on and an image's stamped files
  are not ready yet (first publish, or the setting just switched on), the gallery serves that
  image without zoom and without the download, from stamped previews only; an image whose
  stamped previews do not exist yet is left out of the gallery until they do (they are made
  first, in seconds) **(builder's call)**. Switching the watermark off serves the clean files at
  once and removes the stamped ones in the background.
- Cost, for INSTALL: one more full-size JPEG per published image while the watermark is on, and
  a full re-cut of every published image whenever its text or corner changes.

### Documents

- SPEC § 5.5: replace the "full-size view" sentences and "The unannotated original is never
  public" with the viewer, the setting and the watermark; § 7 tile files; § 8 the routes and the config key.
- INSTALL: the setting, the disk tiles take (figures from the measurement), that the first
  start after the upgrade cuts tiles for every published image, and the OpenSeadragon notice.
- OpenSeadragon's licence text ships with the built frontend (kept by the bundler or added to
  the existing licences location) **(builder's call on where)**.

### Tests

- Backend (pytest): pyramid shape and tile sizes for odd dimensions; atomic swap; the plain
  route is 404 with the setting off and for unpublished images; the item's `zoom` is `null`
  until `meta.json` exists and after a newer export; neighbours under each filter; the
  start-up pass cuts what is missing and nothing else.
- Watermark (pytest): the mark lands in the chosen corner and nowhere else; the owner's files
  are byte-identical with the setting on; a changed text or corner marks every set stale; no
  public route serves an unstamped full-size or preview file while the setting is on; text
  length and emptiness are validated. Config page (vitest): the fields, the fill button, the
  refusal.
- Frontend (vitest): the page's controls and keys against a mocked `ZoomViewer`; the link
  carries the filter query; fallback when `zoom` is `null`.
- e2e (Playwright): open a published image, the viewer shows, zooming in requests deeper tiles,
  Labels switches, Next reaches the next image, Back returns to the filtered list. The parity
  spec is untouched and must still pass.

## Suggested split (builder's call)

1. Tiles: the measurement, `tiles.py`, the cutting task, the tile route, `zoom` on the item.
2. Viewer: the dependency, `ZoomViewer`, the new page, Labels switch, keys, fallback. No
   Previous / Next yet: the arrows and the "n of N" count arrive with 3.
3. Previous / Next: `neighbours`, the filter query on the links.
4. The setting and the plain set, with the config page checkbox; SPEC and INSTALL.
5. The watermark: config and config page, the stamp, the `public/` files, the staleness digest;
   SPEC and INSTALL.

Each is its own PR and leaves `main` releasable: after 1 nothing visible changes; after 2 the
viewer zooms the annotated picture and shows the unlabelled one at preview size.

## Left to the builder

Names of functions and CSS classes, the queue's exact shape, tile file extension, fade timing,
icon choice, and whether `neighbours` is one query or two.
