# Catalogue views (#302) — design

Implements issue #302 (milestone "Later (post-v1)"): SPEC.md gains § 5.6 "Catalogues", § 7 a
table, § 8 four routes and two config keys. Behaviour agreed with the owner in conversation on
2026-11-30 (which catalogues, what counts as photographed, the card contents from a mockup, the
stored index). Items marked **(builder's call)** were decided while writing this document and
are listed for the owner at the hand-over.

## Goal

The owner wants to see which entries of a catalogue they have photographed and which are still
missing, so the gaps become the list of next targets and each catalogue becomes a collection to
complete. Visitors see the same collection as a showcase.

Success: a third section beside Images and Gallery where the owner picks Messier, Caldwell,
Sharpless or Barnard and sees every entry of it in catalogue order, a photo where one exists and
a gap where none does, with a completion figure per catalogue; Messier and Caldwell can reach
100 %.

## Non-goals

- LBN, LDN, NGC, IC and PGC as collections. They are too large to complete and the interesting
  LBN objects are in the four chosen lists (owner, 2026-11-30).
- Ticking an entry by hand, or any per-entry note, wish list or planning tool (visibility by
  date, altitude). The card's position, size and brightness are the planning data.
- Counting an object that is merely in the frame: an entry needs an enabled label on it or on
  an object at the same spot (see "Same spot" below).
- A "view as visitor" switch for the owner on this page. `/gallery` remains the owner's check of
  what visitors see of the photos.
- New dependencies.
- Any change to what is drawn: `render.py`, `metrics.ts`, the placer and the render, names and
  placement vectors are untouched, except that the names vectors move if the M 102 change below
  alters a fixture row (regenerate with `make names-vectors`).

## Anti-goals

- A visitor learning anything about an unpublished image: not its existence, not a count that
  includes it, not its thumbnail.
- A completion figure that can never reach 100 % because the app cannot report an entry.
- A stored index that disagrees with the labels it is derived from.

## Decisions

Owner's decisions:

- **Catalogues:** Messier (110), Caldwell (109), Sharpless (313), Barnard (349).
- **Photographed** means: some image has an object carrying the entry's designation, and that
  object's label is switched on (`labels[].enabled`). A renamed label (`text_override`) still
  counts: the object decides, not the printed text.
- **Messier and Caldwell must be able to reach 100 %.** The five entries no solve reports today
  (M 40, M 45, C 14, C 41, C 99) are added to the position catalogue, and M 102 becomes a name
  of NGC 5866 in the names table.
- **Cards** show, for owner and visitor alike: designation and common name; object type and
  constellation; position, size and brightness. Gaps carry the same lines as photographed cards.
- **Visitors:** two settings on the Config page. Show missing entries: default off. Show
  completion: default on.
- **Approach 1 below:** a stored index.
- **One item, several catalogues.** An enabled label also ticks the entries of other catalogues
  that are the same item (owner, 2026-11-30, after the reviewer's finding): with the NGC 7000
  label on, Sh2-117 is ticked as well as C 20, with no second label on the picture.

Builder's calls:

- **M 102 is NGC 5866.** OpenNGC marks M 102 a duplicate of M 101, and the bundled table
  carries it as a group of its own (`['M 102', 'M 101']`) that nothing reaches: a solve reports
  NGC 5457, which enriches to M 101 only, and NGC 5866 has no group. So today M 102 can never be
  ticked. It becomes NGC 5866, the usual modern reading, and 110 entries need 110 objects.
- **C 14 is one position**, midway between NGC 869 and NGC 884, with a radius that covers both.
  A frame with the midpoint inside it gets a C 14 object.
- **Constellation for Sharpless and Barnard** is computed from the position when the data file
  is built (the IAU boundary table, CDS VI/42). **Brightness** is shown only where the source
  has a magnitude; dark nebulae and most emission nebulae have none and the card omits it.
- **"Same item" is decided by position: the same-spot rule** in "The index" below. The numbers
  in it (centre inside the larger circle, at most 5 times the size) were chosen by running
  candidate rules over the Sharpless rows and OpenNGC's nebulae; they are a judgement, and they
  live in one function.
- **Dark nebulae never match by position.** A Barnard entry needs its own label: B 33 sits
  inside IC 434 and is a different object, as `DARK_SOURCES` already says for merging.
- **A visitor's view counts published images only**, by the gallery's own rule (published,
  solved, exported). The owner's view counts every solved image. The two figures differ while
  unpublished photos exist; that is intended.
- **The index follows the current labels, not the last export.** A label switched off after an
  export drops the entry for visitors at once although the exported picture still prints it,
  until the next export. Tying the index to the export would need a snapshot of the labels at
  export time; not worth it for a state the owner resolves by exporting.
- **A card opens an exact filter, not the text search.** The search is a substring match
  (`instr(fold(...))`), so "M 4" also finds M 42 and M 45, and it ignores whether the label is
  on. Both lists gain an `entry` parameter backed by the index (below). This replaces the
  "open the search" behaviour proposed to the owner in conversation.
- **Card picture:** the newest image that has the entry (newest published one for a visitor),
  with a "3 photos" badge when there are several.
- **The logged-out navigation gains links.** Today a visitor's navigation is "Log in" alone and
  the gallery is reached through the site title. While the gallery is on it becomes Gallery,
  Catalogues, Log in.
- **Section name:** "Catalogues" in the navigation and the SPEC; routes `/catalogues` and
  `/catalogues/:key`; code identifiers keep the repo's `catalog` spelling.
- **The section follows the gallery switch:** with `public_gallery_enabled` off the public
  routes answer 404 and the logged-out navigation has no Catalogues link. The owner's page works
  regardless.
- **Hiding completion hides the total and the percentage, not the count.** The public API
  always sends `photographed`; `total` only while completion is shown. A hidden tile reads
  "41 photographed". A catalogue's size is public knowledge and a visitor can count cards. The setting's note on
  the Config page does not promise secrecy.
- **No environment overrides** for the two new settings; `config.json` only.

## Approaches

1. **Stored index (chosen).** A table records which entries each image has switched on, kept in
   step by the three functions that write labels and re-derived at start. The page is one cheap
   query and "published only" is one condition. It follows the precedent of `objects.kind`
   (stored at insert, backfilled by a migration, re-checked at every start). Cost: three write
   paths to keep in step, each with a test.
2. **Compute on every request.** No table; each request reads every image's `labels_json` and
   matches names. Nothing can drift. Rejected: a busy image holds up to 5,000 label rows, the
   public page is crawled, and the cache that would fix it brings back the keep-in-step problem
   without the database's help.
3. **Compute in the browser.** Rejected: the server must decide what a visitor may see, so it
   would do the matching anyway.

## Data (PR 1)

### `backend/app/catalog/collections.json`

A new bundled file, built by `backend/scripts/build_collections_catalog.py` behind a new
`make collections-catalog` target (network), validated at load like `objects.json` (a bad row is
a `ValueError` naming the file).

```
{"version": "YYYY-MM-DD",
 "collections": [
   {"key": "messier", "title": "Messier",
    "entries": [
      {"designation": "M 1", "name": "Crab Nebula", "type": "Supernova remnant",
       "constellation": "Tau", "ra": 83.63, "dec": 22.01, "size_arcmin": 8.0, "magnitude": 8.4},
      ...]},
   ...]}
```

- `key` is one of `messier`, `caldwell`, `sharpless`, `barnard`, in that order.
- `designation` is the entry's identity and the form the app already prints: `M 1`, `C 1`,
  `Sh2-1`, `B 1` (Barnard suffixes such as `B 44a` are entries of their own).
- `name`, `constellation`, `size_arcmin` and `magnitude` are optional; `type`, `ra`, `dec` are
  required. `type` is a display string from a fixed list the script owns (Galaxy, Open cluster,
  Globular cluster, Planetary nebula, Emission nebula, Reflection nebula, Nebula, Dark nebula,
  Supernova remnant, Cluster with nebula, Double star, Star cloud, Asterism, Galaxy pair,
  Galaxy group).
- Sources: Messier and Caldwell from OpenNGC (`NGC.csv`, `addendum.csv`; Caldwell membership
  from the alias groups the names build already derives; a row marked `Dup` or `NonEx` is never
  the source of an entry). Sharpless and Barnard membership and position from `objects.json`, so the
  two files cannot disagree; their sizes from the CDS tables' own diameter column, because
  `objects.json` cannot tell a real 5′ radius from its 5′ default. Constellations from CDS VI/42 (precess J2000 to B1875,
  then the boundary table), fetched by the script.
- The Serpens halves (`Se1`, `Se2` in OpenNGC) are written as `Ser`.
- Attribution: add the new CDS table to `CDS-ATTRIBUTION.md`.

A test pins the counts (110, 109, 313, 349), that every designation is unique, and that every
Sharpless and Barnard designation is a name in `objects.json`.

### Five objects the solve cannot report, and one name

`build_objects_catalog.py` gains a small hand-kept list, merged into `objects.json`. Position
and size from OpenNGC where it has them:

| Entry | Object | Notes |
|---|---|---|
| M 40 | Winnecke 4, a double star | no size in the source: 1′ marks the pair |
| M 45 | Pleiades (Mel 22) | 150′ |
| C 14 | Double Cluster | midpoint of NGC 869 and NGC 884, radius covering both |
| C 41 | Hyades (Mel 25) | 330′ |
| C 99 | Coalsack | dark nebula; hand-kept at the cloud's centre (12h50m, -62°30′), 210′ radius (half its 7° long axis): OpenNGC's position is its western edge and it has no size. Both figures are the Wikipedia infobox's ("Coalsack Nebula", read 2026-12-01: 12h50m, −62°30′, 7° × 5°) |

- The rows need four kinds: M 40 is `star`, M 45, C 14 and C 41 are `cluster`, C 99 is
  `nebula`. The stored kind is recomputed from `(type, catalog_names)` at
  every write and every start (`db._object_rows`, `_reclassify`), `load_objects_catalog` rejects
  a `type` outside `KIND_BY_SOURCE`, and dark behaviour is keyed on `type` (`DARK_SOURCES`). So
  kind and dark behaviour must be expressed through the row's `type`: several new source values
  rather than one, M 40's among `STAR_TYPES` (it then follows the star rules in the editor), and
  C 99's among `DARK_SOURCES`. **(builder's call)** the names of the values; the frontend's
  `SolveObject.type` handling must accept them.
- Whether nova itself ever names M 45 is unknown: the recorded fixtures are Orion and Pelican
  and tests must not call nova. The merge joins by shared name first, so either answer works.
- A row is found only when its centre is inside the frame. For the Hyades and the Coalsack that
  means a wide field aimed at them; nothing here changes that rule.
- `objects.json` gets a new version, so the existing start-up backfill visits every solved image
  once and adds these objects where they fall in frame, with no re-solve.

### M 102

`build_names_catalog.py` drops the `['M 102', 'M 101']` group and adds M 102 to NGC 5866, and
`names.json` is rebuilt, so a future solve that reports NGC 5866 enriches to M 102.

Stored objects keep the names they were given at solve time, and nothing re-enriches them. The
machinery that exists covers it without any change to `objects.json`'s rows: the lookup enriches
every hit from the names table, the PGC row for NGC 5866 (`PGC 53933`) is such a hit, so it now
arrives carrying `M 102`; the backfill merges by shared name first, finds the stored NGC 5866
object and appends `M 102` to it. The supplement's new catalogue version is what makes the
backfill revisit every image. (Found during the build: a test for this passed before any
`objects.json` change. A row of its own for M 102 was rejected: two rows sharing the name
NGC 5866 would become two objects in a frame where nova did not report the galaxy.) No stored M 101
object carries M 102 today, so nothing has to be removed. The content hash covers names (#217),
so an existing export that contains NGC 5866 reads as out of date afterwards; exports of M 101
are untouched.

## The index (PR 2)

### Table (schema 9)

```
collection_entries
  image_id     text  references images(id) on delete cascade
  collection   text  (messier|caldwell|sharpless|barnard)
  designation  text  (as in collections.json)
  primary key (image_id, collection, designation)
index on (collection, designation)
```

A row means: this image has an enabled label on an object that carries this designation.
Nothing about publication is stored; that is a join with `images` at query time.

### Derivation

One pure function, `entries_for(objects, labels) -> set[(collection, designation)]`:

- take the objects whose label is enabled, and add every object at the same spot as one of
  them (below);
- for each of their `catalog_names`, find the collection entry whose designation it is. The
  comparison uses `catalog.normalise` on both sides plus the long forms the naming model already
  accepts (`Messier 1`, `Caldwell 1`, `Barnard 33`, `Sharpless 2-155`, `Sh 2-155`), so it agrees
  with `models._NAME_PATTERNS`; a lookup dict from normalised name to entry is built once from
  `collections.json`.

**Same spot.** Two objects of one image are at the same spot when all of these hold, in
original pixels:

- neither is a star or a galaxy (`kind_of`), and neither has a dark source (`DARK_SOURCES`);
  a nebula and a cluster may match, since the sources class M 16 or IC 1805 either way;
- both have a radius above zero;
- the centre of the smaller lies inside the circle of the larger;
- the larger radius is at most 5 times the smaller.

The relation is symmetric and not chained: an object matched to an enabled one does not pull in
its own neighbours.

What the limit of 5 buys, measured on the bundled Sharpless rows against OpenNGC's nebulae
(2026-11-30): of 28 well-known twins checked by hand, 23 match (North America, Orion, Lagoon,
Trifid, Omega, Eagle, Rosette, Cocoon, Crescent, Bubble, Heart, Soul, California, Jellyfish,
Flame, Running Man and others), with 48 matching pairs in the whole sky. Without a size limit
all 28 match but there are 141 pairs, and Barnard's Loop (Sh2-276, 10° across) alone is ticked
by 26 different objects. The five that the limit misses are regions whose NGC or IC number
names a small core: Sh2-8 (NGC 6334), Sh2-11 (NGC 6357), Sh2-131 (IC 1396), Sh2-171 (NGC 7822),
Sh2-273 (NGC 2264). Those need their own label, like any entry with no twin in frame.

Added 2026-12-05 (#316): two objects that each carry their own designation in one collection
(M 42 and M 43; Sh2-281, which the Orion Nebula's object carries, and Sh2-279) are never at the
same spot. On the Orion fixture that was the whole of the over-count: M 43 and the Running Man
no longer tick M 42. A tighter geometry was measured again and rejected: by centre distance
over the smaller radius, real twins (Crab and Sh2-244 at 1.49, Soul 1.25, Trifid 1.23, Lagoon
1.06, Flame 2.56) and neighbours (M 43 and Sh2-281 at 1.50) are not separable.

An image whose solve failed or is running keeps the rows of its last stored labels; the queries
below filter on `solve_status = 'solved'`.

### Keeping it in step

Three functions in `db.py` write labels (the app calls the first and the third;
`save_annotations` has callers in tests only, and is covered so it cannot become a hole), and
each rewrites the image's rows in the same transaction as the write:

- `store_solve_result` (a solve, a re-solve, the backfill),
- `save_annotations`,
- `update_annotations_if_version` (the editor's autosave; only when the update applied).

The same-spot rule needs every object of the image, not only the labelled ones.
`save_annotations` and `update_annotations_if_version` take labels only, so they read the
image's objects inside the transaction. Deleting an image cascades.

Migration 9 creates the table and fills it for every image. At every start, after the catalogue
backfill, the index is re-derived for all images and the number of images that changed is
logged, as `reclassify_objects` does for kinds: a new `collections.json`, a names correction or
a restored database cannot leave it stale.

### The `entry` list filter

`ListFilter` gains `entry: tuple[collection, designation] | None`, sent as
`entry=messier:M 42`. Its condition is `EXISTS (SELECT 1 FROM collection_entries ...)`. Both
`GET /api/images` and `GET /api/gallery` accept it; an unknown collection or a malformed value
is a 422 with a plain message. The frontend's list pages carry it in the URL like the other
filters, show it as a removable chip ("M 42 ×") in the filter bar, and Clear removes it.

## API and settings (PR 3)

Two routers, split the way images and gallery are, so the public one cannot reach unpublished
rows by construction.

Owner (session required):

- `GET /api/catalogues` → the four collections: `key`, `title`, `total`, `photographed`.
- `GET /api/catalogues/{key}` → that summary plus `entries`: the `collections.json` fields,
  `photos` (count), and `image` (`id`, `title`, `thumb_url` under `/api/images/...`) for the
  newest image that has the entry, or null.

Public (no session; 404 for everything while the gallery is off, same message as the gallery):

- `GET /api/gallery/catalogues` → `key`, `title`, `photographed`, and `total` only when
  completion is shown.
- `GET /api/gallery/catalogues/{key}` → the same, plus `entries`. Counts and `image` come from
  published, solved, exported images only (`published`, `solve_status`, `exported_at` in SQL),
  with URLs under `/api/gallery/...`. `gallery.visible_image` also checks that the export files
  are on disk; that check is applied to the image each card links to, and an entry whose newest
  image fails it falls back to the next one. When
  missing entries are hidden, entries with no photo are not in the response at all. The response
  also carries `show_missing` and `show_completion` so the page knows which controls to draw.

  Changed 2026-12-04 (owner): an image whose export files are gone is neither counted nor
  linked, so a card's "3 photos" always matches the filtered gallery it opens, which skips
  such an image. `total` is sent as null, not left out, while completion is hidden.

An unknown `key` is a 404. Each endpoint is one query over `collection_entries` joined with
`images`, plus the bundled file; no paging (the largest collection is 349 small rows, and the
thumbnails load lazily).

Settings, in `data/config.json`, read and written through the existing `/api/config`:

- `catalogues_show_missing` (bool, default false),
- `catalogues_show_completion` (bool, default true).

A value that is not a JSON boolean is ignored with a warning and the default applies, as
`public_gallery_enabled` does. `ConfigOut` and `ConfigUpdate` (`models.py`) gain both; neither is a secret.

## The page (PR 4)

Layout as in the mockup the owner approved on 2026-11-30:

```
Images  Gallery  Catalogues  Config                       (visitor: Gallery  Catalogues  Log in)

[Messier 37% ▓▓░░ 41 of 110] [Caldwell 12% …] [Sharpless 6% …] [Barnard 2% …]

Messier · 41 of 110                            [All] [Photographed] [Missing]

┌─────────┐ ┌ ─ ─ ─ ─ ┐ ┌─────────┐ ┌ ─ ─ ─ ─ ┐
│ photo   │ │   M 2   │ │ photo   │ │   M 4   │
└─────────┘ └ ─ ─ ─ ─ ┘ └─────────┘ └ ─ ─ ─ ─ ┘
M 1 · Crab Nebula       M 2
Supernova remnant · Tau Globular cluster · Aqr
5h 34m +22° 00′ · 8′ · mag 8.4
```

- **Routes:** `/catalogues` shows Messier; `/catalogues/:key` the chosen one; an unknown key
  redirects to `/catalogues`. Both work signed in and out (`requireAuth={false}`): signed in the
  page calls the owner API, signed out the public one. The All / Photographed / Missing choice
  lives in the URL (`?show=missing`).
- **Picker:** four tiles, each with title, percentage, bar and "41 of 110". With completion
  hidden (visitor) a tile shows the title and "41 photographed" only.
- **Grid:** catalogue order, 3:2 boxes, `minmax(200px, 1fr)`, two columns on a phone. A
  photographed card is the thumbnail, a count badge when `photos > 1`, and links to
  `/?entry=<key>:<designation>` for the owner or `/gallery?entry=...` for a visitor. A gap is a
  dashed empty box with the designation in it and no link.
- **Card text:** line 1 designation and common name; line 2 type and constellation; line 3
  position (RA to the minute, Dec to the arcminute), size (arcminutes, degrees from 90′) and
  `mag` where known. An unsized Sharpless or Barnard entry has no `size_arcmin` and the card
  omits it. Formatting is the frontend's; the API sends numbers.
- **Chips:** shown whenever gaps are in the response (always for the owner). With gaps hidden
  the grid is the photographed entries and the chips are absent.
- **Empty states:** a collection with nothing photographed says "Nothing photographed yet." for
  a visitor with gaps hidden; the owner always has the gaps.
- **Config page:** a "Catalogues" panel with the two checkboxes and a note each, in the
  page's `.field` rhythm.
- **Head and sitemap:** `/catalogues` and `/catalogues/{key}` get a title and description from
  `seo.py` and are listed in `sitemap.xml` while the gallery is on; with it off they serve the
  plain shell with 404, as `/gallery` does. `robots.txt` needs no change (`/api/gallery/` is
  already allowed).

Changed 2026-12-04 (PR 4):

- `/catalogues` shows Messier, so its head names `/catalogues/messier` as the canonical URL and
  the sitemap lists the four `/catalogues/{key}` pages only; listing `/catalogues` too would
  offer a crawler the same page twice.
- The percentage is rounded down (100% only when complete), and switching catalogue keeps the
  All / Photographed / Missing choice.
- The e2e test switches every label of the Orion fixture off through the save route, not
  M 42's alone in the editor: with M 42 off, the same-spot rule keeps it ticked through the
  enabled labels of M 43 and Sh2-279, which sit inside it.

## Errors

- A failed load shows the page's usual plain-language error with a retry; no server path or
  exception text (hard rule).
- `collections.json` missing or malformed fails the start, like `objects.json`: it is bundled at
  build time and a bad file is a build defect.
- A fault while re-deriving the index at start is logged with its traceback and does not stop
  the server; the affected image keeps its previous rows.

## Tests

- **Data:** counts and uniqueness; the five new rows are found by `objects_from_catalog` for a
  WCS aimed at each; NGC 5866 enriches to M 102 and M 102 no longer to M 101; the backfill adds
  `M 102` to a stored NGC 5866 object.
- **Index:** `entries_for` over long and short name forms, a disabled label, a renamed label, an
  object in two collections by name (Sh2-155 with C 9); the same-spot rule: NGC 7000 enabled
  beside a disabled Sh2-117 ticks both C 20 and Sh2-117, a disabled B 33 inside an enabled
  IC 434 is not ticked, an object more than 5 times larger or smaller is not matched, a star at
  a nebula's centre matches nothing, and matching does not chain;
  each of the three write paths leaves the rows equal to `entries_for`; migration 9 on a
  populated schema-8 database; delete cascades; the start-up pass repairs rows edited by hand.
- **API:** the public routes never count or link an unpublished, unsolved or unexported image
  (one test per condition); gaps absent when hidden; no totals when completion is hidden; 404
  with the gallery off; the owner routes need a session; the `entry` filter is exact ("M 4"
  does not return an image that only has M 42).
- **Frontend:** component tests for the picker, the three card states and the visitor
  variations; `listQuery` round-trips `entry`.
- **e2e:** on the Orion fixture, switch M 42's label off and on in the editor and see the
  Messier tile's count follow; signed out, see only published entries and no gaps by default.
- No test calls nova or the network; the build scripts' network paths have a `--from DIR` mode
  like the existing ones.

## Documents

- SPEC.md: new § 5.6; § 7 gains `collection_entries` and the two config keys; § 8 the four
  routes and the `entry` parameter; § 5.2 "Local catalogue" notes the new source and M 102.
- CLAUDE.md: the `make collections-catalog` line.
- INSTALL.md: the two settings, and that the first start after the upgrade revisits every image
  (the backfill); an image that gains an object or a name (NGC 5866, or a frame holding one of
  the new objects) reads as needing a new export.
- README screenshots: add the Catalogues page to `make screenshots`.

## PRs

1. **Data:** `collections.json` and its script and target; the five objects; M 102 in both name sources.
2. **Index:** schema 9, `entries_for`, the three write paths, the start-up pass, the `entry`
   filter on both list APIs and both list pages.
3. **API and settings:** the two routers, the two config keys. (The Config panel moved to
   PR 4, owner 2026-12-04: its switches change nothing visible until the page exists.)
4. **Page:** routes, navigation, picker, grid, head tags, sitemap, e2e, screenshots, SPEC and
   INSTALL.

Each PR leaves `main` releasable: 1 and 2 change nothing a visitor sees except the M 102 alias
and the new objects in the editor's list.

## Left to the builder

- The exact radius and position of C 14 and C 99, with the source cited in the script.
- The names of the new source values.
- The SQL of the per-collection query (one query returning count and newest image per entry).
- Wording of the Config notes, the empty states and the head descriptions.
