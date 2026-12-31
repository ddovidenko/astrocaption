# How Google sees the site, and readable photo addresses (#448, #449)

SPEC § 5.5 (crawlers and link previews, #187 and #391), § 7 and § 8 (config, public API);
milestone Later (post-v1). A project: three PRs.

## Intent

The owner looked the site up in Google. The home page's result reads "38 annotated
astrophotos. AstroCaption. GalleryCataloguesLog in Filters Kind … Request failed", and the
catalogue results are card text glued together. Photo pages have addresses made of an id.
The owner wants the results to look like a site someone would click on, and wants a photo's
address to say what the photo is.

## What is wrong today

1. **The gallery fails for Google's renderer.** `robots.txt` says `Allow: /api/gallery/` and
   `Disallow: /api/`. The list is asked for at `/api/gallery?limit=…`, which the Allow line
   (with its slash) does not match, so the renderer is refused it and the app prints
   "Request failed (HTTP 499)". Search Console's own report: "Googlebot blocked by
   robots.txt: /api/gallery". Photo pages and catalogue pages ask only under
   `/api/gallery/`, and are not affected.
2. **The site has nothing to say about itself.** The title is the site title, the
   description is a count ("38 annotated astrophotos").
3. **Card text runs together** in Google's reading of the Catalogues pages ("Crab
   NebulaSupernova remnant", "All Photographed Missing"): neighbouring inline elements with
   no white space between them.
4. **Photo addresses** are `/gallery/0f502194-3d47-49b9-ac16-7f92712b7a93`.

## Goals

- Google's rendered copy of `/` and `/gallery` shows the photo grid.
- The owner can write a description of the site; search results and link previews use it,
  and visitors read it on the gallery page.
- A photo's address reads `/gallery/m37-salt-and-pepper-cluster-seestar-s50-pro-cherry-springs-pa-0f502194`.
- Every address that worked before still leads to the photo.

## Non-goals

- Anything about ranking. Words in a URL count for very little; this is about how results
  and shared links read.
- Controlling which snippet Google picks. We give it clean text; the choice is Google's.
- Readable addresses for the owner's pages (`/images/{id}`) or for the API and its files.
- Per-photo descriptions written by the owner (the AI overview's first paragraph already
  fills that place).
- Server-rendering the app.

## Anti-goals

- A link that worked yesterday answering 404.
- Two addresses for one photo both answering 200 (duplicates in the index).
- A renamed photo losing its place in Google: the old address must redirect, not vanish.
- The slug rule existing twice (Python and TypeScript) and drifting apart.
- Opening more of `/api/` to crawlers than a signed-out page needs.

## Approaches

**Photo addresses.** Two were laid out; the owner picked A.

- **A (chosen): slug plus short id**, `/gallery/{slug}-{first 8 of the id}`. The id finds
  the photo; the words are for reading. A rename changes the words and the old address
  redirects. Nothing is stored.
- B: slug only. Cleaner to look at, but it needs stored slugs, a rule for two photos with
  one title, and a kept history of old slugs so renamed links redirect: a schema change and
  a migration for a difference few readers would notice.

**The gallery failing for Google.** Fix the Allow line. Writing the first page of the grid
into the served HTML instead was dropped: the server already writes the page's text (#391),
and the app replaces it when it starts either way.

**The site's own words.** An owner-written description (the owner said yes to it, and to
showing it on the gallery page). Composing one from the labels in the photos was dropped:
it reads like a list, not like a site.

## Design

### PR 1: `robots.txt` (#448)

- `Allow: /api/gallery` (no trailing slash) in place of `Allow: /api/gallery/`. The longest
  match still wins, so everything under it stays allowed and the rest of `/api/` stays
  disallowed.
- A test that holds the rule to what the app does: every API path a signed-out visit to
  `/`, `/gallery`, a photo page and a catalogue page asks for is allowed by the served
  `robots.txt`, and `/api/config`, `/api/images` and `/api/login` are not. The matcher in
  the test follows the standard (longest matching path wins, Allow on a tie).
- Catalogue cards and the filter chips: white space or block boundaries between neighbouring
  pieces of text, so a text-only reading of the rendered page has "Crab Nebula" and
  "Supernova remnant" as separate words. No visible change.
- Releasable on its own. After production has it, the owner runs "Test live URL" on `/` in
  Search Console, checks the screenshot shows photos, and requests indexing.

### PR 2: site description (#448)

- **Setting.** `site_description`: optional text, at most 300 characters, empty
  means none. Every run of white space, line breaks included, becomes one space on save, so
  what is stored is one line (my call: it is one paragraph on the page and one line in a
  meta tag). Stored in `data/config.json` beside `site_title`. In
  `ConfigOut` and `ConfigUpdate`. No environment variable (my call: the title has one for
  first boot; a description does not need it).
- **Config page.** A "Site description" field under the site title: a short multi-line
  box with the count of characters left, and a hint: "Shown on the gallery page, in search
  results and in link previews." It takes part in the unsaved-changes bar like its
  neighbours.
- **Search and previews.** On `/` and `/gallery`, `<meta name="description">` and
  `og:description` are the description when there is one, else the count as today. The
  server's page text for `/gallery` has the description as its first paragraph, then the
  count sentence.
- **Visitors.** `/api/health` carries `site_description` (public, like `site_title`). The
  gallery page shows it as one muted paragraph above the search box, at the page's text
  width, for the owner and for visitors, on `/gallery` and on `/` signed out. Nothing is
  drawn when it is empty. It is plain text: escaped, no links, no markup.
- The JSON-LD `WebSite` on photo pages gains `description` when there is one.

### PR 3: readable photo addresses (#449)

**The address.** `/gallery/{slug}-{short}`, or `/gallery/{short}` when the slug is empty.

- `slug`: the title, decomposed (NFKD) with combining marks dropped, lower-cased, every run
  of characters outside `a-z0-9` made one hyphen, hyphens trimmed from both ends, cut to at
  most 80 characters at a hyphen. "M37 Salt and Pepper Cluster (Seestar S50 Pro @ Cherry Springs,
  PA)" gives `m37-salt-and-pepper-cluster-seestar-s50-pro-cherry-springs-pa`. Letters with no
  ASCII form (γ) are dropped.
- `short`: the first 8 hex digits of the image id. Where another image (published or not)
  shares those 8, the newer of the two uses 12, then 16, and so on (the id's hex digits with its hyphens
  left out, matched the same way), so an address already given out never changes hands. (My call; with random ids this will not happen at this
  size, but the rule has to exist.)
- The rule lives in Python only. The API hands the app each photo's address; the app never
  builds one.

**Reading an address.** One function turns the last part of the path into an image:

- a whole image id (the old form) is that image;
- otherwise the text after the last hyphen (or the whole thing) is a short id: at least 8
  hex characters, matched against the start of image ids; with more than one match, the
  oldest;
- anything else is no image.

The whole-id check comes first: an id's own last group is 12 hex characters and would
otherwise read as a short id.

**The server's page route** `/gallery/{ref}`:

- `ref` is the photo's current address: 200, as today.
- `ref` finds a photo a visitor may see but is not its current address (the bare id, an
  old title's words, any other words): 301 to the current address, query string kept, sent with
  `Cache-Control: public, no-cache` so a browser asks again each time (a rename there and
  back must not leave two cached redirects pointing at each other).
- otherwise the plain shell with 404, as today. An unpublished photo is a 404 whatever the
  address: nothing about it is confirmed, not even by a redirect.

**The API.**

- `GalleryItem` gains `path` (the current address, e.g. `/gallery/m37-…-0f502194`).
  A catalogue card keeps linking to the filtered list (`/gallery?entry=…`), so
  `CatalogueImage` does not change.
- `GET /api/gallery/{ref}` accepts an address's last part as well as an id, read by the same
  function, and answers with the item (whose `id` is the whole id). Every other route under
  `/api/gallery/{id}/…` keeps taking the whole id only: the app has it from the item.
- `GET /api/gallery/{id}/neighbours` answers with each neighbour's `path` beside its id
  (shape left to the builder; the viewer must be able to step without a second request,
  and its read-ahead of neighbours from #409 must keep working).

**The app.**

- Gallery cards and the viewer's Previous/Next link to `path`.
- The viewer's route stays `/gallery/:ref`. It asks the API for the item by `ref`; when the
  item's `path` is not the address in the bar (an old link followed inside the app, or
  under the Vite dev server where the server's redirect is not in play), it replaces the
  address with `path`, keeping the query string, without adding a history entry.
- After the owner renames a photo, links made from fresh data carry the new words; nothing
  else is needed.

**Everything that names a photo's page** uses the current address: the canonical link,
`og:url`, the JSON-LD `url`, `/sitemap.xml`, and the links in the server's page text on
`/gallery`, the Catalogues pages and the photo page.

**Google's switch-over.** The sitemap lists the new addresses and the old ones redirect, so
the index moves over on its own over some weeks. Nothing for the owner to do.

## Constraints

- No schema change, no new dependency.
- Public routes stay read-only and say nothing about unpublished photos.
- The redirect is built from the request's own base (as canonical links are), so it is right
  behind the proxy.
- `make e2e`'s SEO spec and the gallery specs follow the new addresses; the old-address
  redirect gets its own check there and in pytest.

## Left to the builder

- Where the slug and address functions live, and how the short-id lookup is asked of SQLite.
- The exact shape of the neighbours answer.
- The description paragraph's exact spacing and type size, within the page's existing rhythm
  (680 px text width, muted colour), checked on a phone and a rotated phone.
- SPEC, INSTALL (the new setting) and ARCHITECTURE wording.

## Order

1. PR 1, then a release, so Google stops seeing the error soon.
2. PR 2.
3. PR 3. A second release after 2 and 3.
