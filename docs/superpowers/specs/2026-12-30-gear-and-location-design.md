# Gear and location on a photo (#510)

SPEC § 5.5 (publish: titles, addresses, page text), § 7 (data model), § 8 (API: config,
uploads, images, gallery); no milestone yet. A project: three PRs.

## Intent

Astrophotographers say what a photo was taken with and, often, where. The owner does this
today by typing it into every title: "Gamma Cygni Nebula (Seestar S30 @ Cherry Springs Park, PA)".
They want to enter their telescopes once, say per photo which telescope and which observing
site it came from, and have the app add that text for visitors: after the title, in the
address, and on the photo's page. The title they edit stays their own words.

## Goals

- Config holds a list of telescopes ("equipment"): a model name and a free description
  (accessories, camera, configuration), one of them the default.
- Every photo can carry one telescope and one observing site (#451's sites). Upload fills in
  the defaults; the owner can change or clear either per photo, and set them for many photos
  at once.
- Visitors see, when the owner allows it: the text "(Telescope @ Site)" after the title
  wherever a visitor reads a title, the same words in the photo's address, and a details
  line on the photo's page with the description and the coordinates one click away.
- The owner decides what is public with switches in Config, and decides site by site whether
  its coordinates may be shown.

## Non-goals

- Reading the telescope, date or place from EXIF or the file name.
- Separate fields for camera, mount, filters, exposure, capture date. The description is
  free text.
- More than one telescope or site on a photo.
- Filter chips on the Images or Gallery page for telescope or site. (Search covers it, see
  Search below.)
- A map, or a link to one, for the coordinates.
- Equipment or site in the AI overview's facts, on the exported JPEG, or in the watermark.
- Rounding or blurring coordinates: a ticked site's are published as stored (see What
  visitors get). The Config row's two-decimal display is not the limit.

## Anti-goals

- Anything about a site or a telescope reaching a visitor while its switch is off: not in a
  public route, `/api/health`, served HTML, the sitemap, an address, or a redirect target.
- The coordinates of a site that is not ticked reaching a visitor by any of those, whatever
  the other switches say.
- A site or telescope no published photo carries reaching a visitor at all (there is no
  public list of either).
- Anything changing for anyone after the upgrade until the owner turns a switch on: all four
  default to off, and every existing photo starts with no telescope and no site.
- The added text appearing in the title the owner edits, or being written into `images.title`.
- A photo silently changing telescope or site: an id that was deleted must not come back to
  life when a new entry later gets the same id (ids are made from names, see Constraints).

## Constraints

- No new dependency.
- Neither renderer changes: nothing here is drawn on the picture, so the render contract,
  `content_hash` and "Export out of date" are untouched. Tagging a photo must not make its
  export stale or queue gallery copies, tiles or an AI overview.
- #444 and #451 wrote "the site's position is the owner's alone". This feature changes that
  rule, on purpose and only through the switches; SPEC and the comment on
  `Settings.observer_sites` are reworded in the PR that first makes it untrue (PR 3).
- Site ids come from `configForm.newSiteId`: the name's letters and digits, numbered until
  unused. Delete "Home", add another "Home", and the id is `home` again. Equipment ids are
  made the same way.
- Addresses are never stored (`addresses.py`); an address that still carries the short id
  leads to the photo and the page route sends it on to the current one. That is what makes
  switching the title text on and off safe for links.
- The slug is at most 80 characters (`MAX_SLUG`).
- Secrets rule unchanged. `GET /api/config` (owner) returns everything here.

## Approaches

**What a photo stores (the owner chose 1):**

1. **Two ids; the text is put together when a page is served.** `images` gains an equipment
   id and a site id that refer to entries in `config.json`. One server module builds the
   public title and the details for every public surface. A rename in Config shows
   everywhere at once; a switch needs no rewrite.
2. The names as text, copied when the photo is tagged. Independent of Config afterwards,
   but a rename or a fixed typo never reaches tagged photos, and the description and the
   coordinates still need a look-up by id.

Dropped: writing the text into the stored title (the edit box would show it; switching off
would rewrite every title).

**One telescope and site for everything, or per photo (the owner chose per photo):** a single
global telescope plus the default site is far less work but mislabels the second telescope
and every trip, and a Config change would rewrite the past.

**What visitors see beyond the title (the owner chose the details line):** a line under the
title on the photo's page, with the description and the coordinates behind a click. The
alternative, title only with a tooltip, has no hover on a phone and never shows the
description.

**Who may see coordinates (the owner chose per site):** a tick on each site, over one switch
for all sites, so a dark-sky park can be exact while home stays a name.

## Design

### Config (PR 1)

`config.json`, config-file only like the sites (no environment override):

| Key | Shape | Default |
|---|---|---|
| `equipment` | list of `{id, name, description}` | none |
| `equipment_default` | an id from the list | the first entry; none when the list is empty |
| `observer_sites[].public_coordinates` | bool | false |
| `public_show_equipment` | bool | false |
| `public_show_sites` | bool | false |
| `public_title_tags` | bool | false |

- Equipment follows the sites in every way it can: same id rule, same cap on entries and on
  name length, same "exactly one default while the list is not empty", same handling of a
  hand-edited file (unreadable entries ignored and logged). Description: one paragraph of
  plain text, at most 300 characters, may be empty. (Builder's call on the exact numbers if
  the sites' do not fit.)
- The upload default for the site is the existing `observer_default_site` (my call: the
  place the Catalogues page opens on is the place the owner usually shoots from; one default
  to keep, not two).
- Config page: an **Equipment** panel modelled on `ObservingSitesPanel` (add, rename, edit
  description, reorder if sites can, remove, mark default); a "Visitors may see the
  coordinates" tick on each site row; and a **Photo details** panel with the three
  switches, worded:
  - Show the telescope on published photos
  - Show the observing site's name on published photos
  - Add them to titles and addresses
  The third cannot be switched on (`aria-disabled`, with a line saying why) while both of
  the first two are off; it can always be switched off, and
  switching off the last of the two switches it off with them (the owner, at the PR 1 smoke
  test). Under
  the site switch, one sentence: names only; coordinates are shown only for the sites ticked
  above.
- All of it rides the existing unsaved-changes bar and two-column layout.
- Removing a telescope or a site that photos carry: the row says so before Save ("7 photos
  were taken with this; they will have no telescope once you save"). `GET /api/config`
  therefore carries how many photos use each id. Nothing can be tagged before PR 2, so the
  counts and this warning land in PR 2 with the columns they read.
- When a save removes an equipment or site id, the same request clears that id from every
  photo (one `UPDATE` each). This is what keeps a re-used id from re-tagging old photos.
  Reading still treats an id Config does not have as "none" (a hand edit can get there).
  Also PR 2: there is no column to clear before schema 13.

PR 1 alone changes nothing a visitor or a photo sees.

### Tagging (PR 2)

- Schema 13: `images.equipment_id TEXT` and `images.site_id TEXT`, both NULL for every
  existing row. Added the way schema 12 added its column.
- Upload: the upload form shows two pickers, **Telescope** and **Site**, each present only
  when its list is not empty, set to the default, with a "None" choice. The session's meta
  carries the two ids; the image is created with them. An id Config does not have is
  refused in plain words. An upload that says nothing of them (a script, an older page)
  gets Config's defaults; only an explicit "none" leaves a photo untagged.
- Images page card: two compact pickers beside the title's rename control, showing the
  current telescope and site (or "No telescope" / "No site"). Changing one saves at once.
  The title itself still shows, and edits, the owner's words only. Both pickers must hold up
  on the touch layouts and at rotated-phone sizes.
- API (owner only): `PUT /api/images/{id}/tags` with `{equipment_id, site_id}` (each a known
  id or null), and a bulk form taking a list of image ids. Like a rename, it does not touch
  the export, its hash, the copies or the overview. The images list and detail responses
  carry the two ids.
- Bulk: above the list, "Set telescope and site for all N that match" applies to **every
  photo the current search and filters match**, not only the cards loaded so far (the list
  is paged at 24 and has no total today). The bulk route therefore takes the list's own
  search and filter parameters, not ids, and has a dry run that answers how many photos
  match, how many would change telescope or site, and how many titles would be trimmed; the
  dialog shows those numbers before the owner confirms. (My call.)
- The dialog has the two pickers (each offering every entry, "None" and "Leave as it is")
  and one tick: **Remove the telescope and site from the end of titles that already have
  them**, with the owner's own case as the example under it. The rule, per photo (my call,
  for the owner's case: every title typed so far ends that way):
  - Work out the photo's telescope and site as they will be after the change ("Leave as it
    is" keeps the photo's own).
  - Build the text as if every switch were on: ` (Telescope @ Site)`, or ` (Telescope)` or
    ` (Site)` when only one is set. With neither, nothing is removed.
  - If the title, with trailing spaces ignored, ends with exactly that text, cut it and the
    space before it. Only that one form is tried. A title that would be left empty is not
    changed.
  - There is no undo; the dry run's count is the safeguard.

### Search (PR 2 for the owner, PR 3 for visitors)

Once the text leaves the stored titles, a search for "Seestar" must still find those photos
(my call: a search matches what the page shows). Search today matches the stored title and
object names in SQL; names live in `config.json`, so the search first resolves the query to
the equipment and site ids whose names contain it, then also matches photos carrying those
ids.

- Owner's Images search: always matches telescope and site names. This also keeps the bulk
  action re-runnable after titles were trimmed.
- Public gallery search: matches a telescope's name only while `public_show_equipment` is
  on, and a site's only while `public_show_sites` is on. Off, a query for a hidden name must
  give exactly the results it gives today, so search cannot be used to probe for them.
- Descriptions and coordinates are never searched.

PR 2 alone changes nothing a visitor sees.

### What visitors get (PR 3)

One server module (suggested `backend/app/tags.py`) is the only place that decides what is
public. For a photo and the settings it answers:

- `equipment`: `{name, description}` when `public_show_equipment` is on and the photo's id
  is in Config; else nothing.
- `site`: `{name, latitude, longitude}` when `public_show_sites` is on and the id is in
  Config; latitude and longitude present only when that site is ticked.
- `suffix`: with `public_title_tags` on, built from `equipment` and `site` as answered
  above, so only from a part whose own show switch is on: `Telescope @ Site`, or the one of
  them there is; empty when there is neither. `public_title_tags` on with both show switches
  off (the server stores that state) adds nothing. PR 3 pins this with a test.
- `public_title`: the owner's title, then ` (suffix)` when there is one.

Where each goes:

| Surface | Change |
|---|---|
| `GET /api/gallery`, `/api/gallery/{id}`, neighbours, catalogue views | `title` is the public title; new optional `equipment` and `site` objects on the item |
| Gallery cards, viewer heading, image alt text, browser tab title | nothing to do: they read `title` |
| Address (`Addresses.path`) | slug of the title, then slug of the suffix; when the two exceed 80, the title's part is cut first (at a hyphen, as now) and the suffix kept whole up to 40 |
| Sitemap, `previous_path`/`next_path`, redirects | follow the address |
| Served HTML (`seo.py`) | `<h1>`, alt, JSON-LD `name`, list links use the public title; the page text gains one sentence, "Taken with Seestar S30 at Cherry Springs Park, PA." (each half only when shown), and the description as a sentence after it |
| Owner routes (`/api/images…`), editor, download file names | unchanged: the owner's own title |

Coordinates appear in the gallery item's `site` and nowhere else: not in the served HTML,
JSON-LD or meta description (my call: a click is what the owner asked for; search engines
get the name).

Photo page, viewer bar:

```
Gamma Cygni Nebula (Seestar S30 @ Cherry Springs Park, PA)
uploaded 25 Dec 2026 · Seestar S30 · Cherry Springs Park, PA
```

- The telescope name is a button when it has a description; it opens a small popover with
  the description. With no description it is plain text.
- The site name is a button when the site is ticked; its popover shows the coordinates as
  decimal degrees with a hemisphere letter, "41.6628° N, 77.8236° W": the stored value, at
  most five decimals, trailing zeros dropped. The API's `site` carries the same value, cut
  to the same five decimals. Otherwise plain text. (My call; the Config row shows two
  decimals and "Use my location" stores two, but a typed value is kept in full.)
- The popover closes on Escape, on a press outside (`style/pressAway.ts` exists for this)
  and on a swipe to another photo; it must not fight the viewer's gestures or its keys, and
  must fit a phone held sideways.
- With "Add them to titles" off and a "show" switch on, the details line is the only place
  the telescope or site appears. With everything off the bar is exactly today's.

The owner, signed in, sees on the gallery what visitors see.

### What flipping things does

- Any switch, rename, re-tag or removal changes titles and addresses at once; old addresses
  redirect. Nothing is regenerated.
- If server-rendered pages or the sitemap are cached anywhere in the app, those caches must
  key on the settings that now feed them (builder to check `spa.py`, `seo.py`, the sitemap).

## Tests

- pytest: the module's four answers across every switch combination; the address rule at
  the 80 limit; migration 13 on a schema-12 database; config round trip and the hand-edited
  file; the clear-on-remove; tagging leaves `exported_hash`, the copies and the overview
  alone.
- A leak test per anti-goal: with each switch off, and for an unticked site, fetch every
  public route and the served HTML of a tagged, published photo and assert the names and the
  coordinates are absent; and a public search for a hidden name returns what it returns for
  an untagged gallery.
- The bulk route: it reaches photos beyond the first page; the dry run's three numbers; each
  case of the title rule.
- vitest: Equipment panel, the site tick, the switches' enabled states, the card pickers,
  the bulk dialog's count and title trimming, the details line and popovers.
- Playwright: one spec: add a telescope, upload with defaults, switch on, see the public
  title, the address redirect from the old one, and the popovers.
- `make lint test`, and `make e2e` for PR 3.

## Docs

SPEC § 5.5, § 7, § 8 in the PR that changes each; `docs/INSTALL.md`: the switches, that all
are off after the upgrade, and that a ticked site publishes its coordinates exactly.
ARCHITECTURE if it lists the public-data rule.

## PRs

1. **Config:** equipment list, per-site tick, three switches. No visible effect.
2. **Tagging**, owner-only, in two PRs (split at planning, approved 2026-12-30):
   - **2a:** schema 13, upload pickers, card pickers, owner search, use counts,
     clear-on-remove and the unread-telescopes notice in Config.
   - **2b:** the bulk action with its dry run and title trimming. Added at planning
     (owner agreed 2026-12-30): each list's Config panel says how many photos carry an entry
     the list does not hold, since a save of that list takes it off them (docs/LOCKOUT.md).
     A dry run may name nothing, so the dialog can say how many photos match before the
     owner has chosen.
3. **Public:** the module, gallery API, addresses, served HTML, details line, SPEC rule
   reworded.

Each is releasable on its own.

Calls made while building PR 3 (2026-12-31):

- The gallery item always carries `equipment` and `site`, null when not shown; apart from
  those two keys, every public answer with all switches off is what it was.
- The viewer's bar grows a second line only for a photo with a telescope or a site to show.
- The popover's open state is the page's: Escape closes it first, any key that moves on
  closes it, and the controls do not fade while it is open.
- Catalogue cards use the public title on the owner's page too.
- The meta description is unchanged; the served page text carries the sentence and the
  telescope's description.
- `named_ids` (search by name) lives in `tags.py` with `public_tags`, so one module reads
  the switches.

## Left to the builder

Names of fields, routes and modules where "suggested"; the pickers' exact form on the card
and in the dock at phone widths; where the use counts are wired; the popover's markup;
whether the bulk route is one endpoint or the single one in a loop on the server.
