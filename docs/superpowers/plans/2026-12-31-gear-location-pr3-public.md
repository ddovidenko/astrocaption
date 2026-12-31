# Gear and location, PR 3: what visitors get — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A published photo's telescope and observing site reach visitors, exactly as far as the owner's Config switches allow: in the title, the address, the served HTML, public search, and a details line with popovers on the photo's page.

**Architecture:** `backend/app/tags.py` becomes the one place that decides what is public about a photo's tags (`public_tags`). Every public surface (gallery API, neighbours, catalogue views, sitemap, served HTML, public search) asks it and never reads `settings.equipment` or `settings.observer_sites` itself. Addresses stay unstored: `Addresses.path` takes the title's words and the suffix's words separately. The viewer reads the new optional `equipment` and `site` objects on the gallery item.

**Tech Stack:** FastAPI, Pydantic, stdlib sqlite3; React + TypeScript; pytest, vitest, Playwright. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-30-gear-and-location-design.md` (§ "Search", "What visitors get (PR 3)", "What flipping things does", "Anti-goals", "Tests"). SPEC.md § 5.5, § 7, § 8.

## Global Constraints

- All switches off (the state after the upgrade): every public response, page, address and search result is byte-for-byte what it is on `main` today. A test pins this.
- With a switch off, nothing of that part reaches a visitor: not in a public route, `/api/health`, served HTML, the sitemap, an address, or a redirect's `Location`.
- An unticked site's coordinates never reach a visitor, whatever the other switches say. Coordinates are only ever in the gallery item's `site`; never in served HTML, JSON-LD, meta tags or the sitemap.
- `public_title_tags` adds only a part whose own show switch is on; with both show switches off it adds nothing.
- An id Config does not hold (or holds in a list that could not be read) is untagged for visitors.
- Descriptions and coordinates are never searched. A public search for a hidden name returns exactly what it returns today.
- Owner routes (`/api/images…`), the editor, and download file names keep the owner's own title.
- `images.title` is never written by this PR. Tagging, switches and renames regenerate nothing.
- Coordinates: the stored value cut to at most five decimals, trailing zeros dropped; shown as `41.6628° N, 77.8236° W`.
- Example names in code, tests and docs: "Seestar S30", "Cherry Springs Park, PA" (41.66, -77.82). Never a real home location.
- Neither renderer changes. No commit before the owner's smoke test on :5173; stage by path.

## Review Focus

1. **A switch flipped off after pages were visited:** the old address (with the suffix words) must redirect to the new one, and the new HTML must carry no trace of the name. Test in Task 3/4.
2. **A telescope named with markup or quotes** (`<b>S30</b> "Pro"`): escaped in served HTML, JSON-LD and the popover. Test in Task 4 and Task 6.
3. **A photo tagged with a site whose list failed to load / an id Config lost:** untagged for visitors, no error, no empty brackets `()`. Test in Task 1.
4. **Title of 200 characters plus a long suffix:** address within the 80 limit with the suffix kept; the title's part cut at a hyphen; a suffix with no ASCII letters adds nothing and leaves no trailing hyphen. Test in Task 2.
5. **Popover against the viewer's keys and gestures:** Escape closes the popover and does not leave the viewer; arrow keys and swipes still step and close it; it fits 568×320. Test in Task 6 and the Playwright spec.

---

### Task 1: `tags.py` decides what is public

**Files:** Modify `backend/app/tags.py`, `backend/app/api/images.py` (move `ids_named` logic), `backend/tests/test_tags.py:42` (fixture coordinates → 41.7, -77.8; done on the branch). Create `backend/tests/test_public_tags.py`.

**Interfaces — Produces:**

```python
@dataclass(frozen=True)
class PublicEquipment: name: str; description: str | None
@dataclass(frozen=True)
class PublicSite: name: str; latitude: float | None; longitude: float | None
@dataclass(frozen=True)
class PublicTags:
    equipment: PublicEquipment | None
    site: PublicSite | None
    tail: str            # "Seestar S30 @ Cherry Springs Park, PA", "" when nothing is added
NO_TAGS: PublicTags
def public_tags(settings: Settings, equipment_id: str | None, site_id: str | None) -> PublicTags
def public_title(title: str, tags: PublicTags) -> str     # title + " (tail)" when tail
def coordinate(value: float) -> float                     # round(value, 5)
def named_ids(settings: Settings, q: str, *, public: bool) -> tuple[frozenset[str], frozenset[str]]
```

`named_ids(public=False)` is today's `ids_named` (owner); `public=True` returns telescope ids only while `public_show_equipment` is on and site ids only while `public_show_sites` is on. `api/images.py` calls `named_ids(..., public=False)`; `ids_named` is removed.

- [ ] **Step 1: failing tests** in `test_public_tags.py`: parametrize all 8 combinations of the three switches × site ticked/unticked for a photo tagged with both: assert `equipment`, `site`, lat/lon presence, `tail`. Cases: only telescope tagged; only site; unknown id → `NO_TAGS`; `public_title_tags` on with both show off → `tail == ""`; `public_title("M 31", NO_TAGS) == "M 31"`; `coordinate(41.662849) == 41.66285`; `coordinate(41.5) == 41.5`; `named_ids("seestar", public=True)` empty while `public_show_equipment` is off, and equal to the owner's when on.
- [ ] **Step 2:** run `backend/.venv/bin/pytest backend/tests/test_public_tags.py -q`. Expected: FAIL (names not defined).
- [ ] **Step 3:** implement. `tags.py` imports `Settings` under `TYPE_CHECKING` only (db.py imports this module).
- [ ] **Step 4:** run that file and `backend/tests/test_tags.py backend/tests/test_tags_bulk.py`. Expected: PASS.

### Task 2: Addresses take the suffix

**Files:** Modify `backend/app/addresses.py`, `backend/tests/test_addresses.py`.

**Interfaces — Produces:** `MAX_TAIL_SLUG = 40`; `slug_of_parts(title: str, tail: str = "") -> str`; `Addresses.path(image_id: str, title: str, tail: str = "") -> str`.

Rule: `t = slugify(tail)` cut to `MAX_TAIL_SLUG` at a hyphen; when `t` is empty the result is `slugify(title)` exactly as today. Otherwise the title's slug is cut (at a hyphen, as now) to `MAX_SLUG - len(t) - 1` and the result is `f"{title_slug}-{t}"`, or `t` alone when the title has no slug.

- [ ] **Step 1: failing tests:** `path(id, "Gamma Cygni Nebula", "Seestar S30 @ Cherry Springs Park, PA")` ends `/gamma-cygni-nebula-seestar-s30-cherry-springs-park-pa-<short>`; a 200-character title + that tail: slug ≤ 80, ends with the whole tail slug, title part ends at a word; a 70-character tail is cut to ≤ 40 at a hyphen; tail "☆" → same as no tail; empty title + tail → tail slug; every existing test unchanged; `find()` of an address built with a tail returns the image.
- [ ] **Step 2:** run `pytest backend/tests/test_addresses.py -q`. Expected: new tests FAIL.
- [ ] **Step 3:** implement. **Step 4:** PASS.

### Task 3: Gallery API, neighbours, catalogue views, sitemap, public search

**Files:** Modify `backend/app/models.py`, `backend/app/api/gallery.py`, `backend/app/catalogue_views.py`, `backend/app/api/catalogues.py`. Create `backend/tests/test_gallery_tags.py`.

**Interfaces — Consumes:** Task 1 and 2. **Produces:** `GalleryEquipment{name: str, description: str | None}`, `GallerySite{name: str, latitude: float | None, longitude: float | None}`; `GalleryItem.equipment: GalleryEquipment | None = None`, `GalleryItem.site: GallerySite | None = None`; in `gallery.py`, `tags_of(settings: Settings | None, rec: ImageRecord) -> PublicTags` (`NO_TAGS` without settings) and `address_of(addresses: Addresses, settings: Settings, rec: ImageRecord) -> str`, which `seo.py` uses in Task 4.

- `gallery_item`: `title` is the public title, `path` uses the tail, `equipment`/`site` filled from `tags_of`; with `settings=None` all are as today.
- Neighbours' `previous_path`/`next_path` and the sitemap's `<loc>` go through `address_of`.
- `list_gallery` and neighbours add `equipment_ids`/`site_ids` from `named_ids(settings, q, public=True)` to their `ListFilter`.
- `catalogue_views.entries` takes `title_of: Callable[[ImageRecord], str]`; both catalogue routes pass the public title (the owner sees on the gallery what visitors see).
- Download file names (`slug_of(rec.title)`) unchanged.

- [ ] **Step 1: failing tests** (fixture: telescope `s30` "Seestar S30" with description "ZWO, alt-az", site `cherry-springs` ticked, a published exported photo "Veil" tagged with both):
  - all switches off: `/api/gallery`, `/api/gallery/{id}`, neighbours, `/api/catalogues/{key}`, `/sitemap.xml` JSON/text equal to the same requests made before tagging (captured in the test), and `equipment`/`site` are null;
  - show equipment only: item has `equipment` with the description, `site` null, title "Veil";
  - all on: title "Veil (Seestar S30 @ Cherry Springs Park, PA)", path carries the words, `site.latitude == 41.66`; site unticked → `site.latitude is None`;
  - title tags on + show sites off: title "Veil (Seestar S30)";
  - `/api/gallery/{old path's last part}` still answers with the photo; sitemap `<loc>` equals the item's path;
  - search: `?q=seestar` finds it only while show equipment is on; `?q=cherry` only while show sites is on; `?q=alt-az` (description) never; `?q=41.66` never;
  - `/api/gallery/{id}/files/export` `Content-Disposition` still names `veil-annotated.jpg`;
  - `GET /api/images` (owner) title stays "Veil".
- [ ] **Step 2:** run `pytest backend/tests/test_gallery_tags.py -q`. Expected: FAIL.
- [ ] **Step 3:** implement. **Step 4:** run it plus `test_gallery.py test_catalogues_api.py test_catalogue_views.py`. Expected: PASS.

### Task 4: Served HTML and the leak tests

**Files:** Modify `backend/app/seo.py`. Create `backend/tests/test_tags_leak.py`; extend `backend/tests/test_seo.py`.

- Every `rec.title` in `seo.py` that a visitor reads (image `<h1>`, alt, JSON-LD `name`, `<title>`, og/twitter title, gallery list links, catalogue "in …") becomes the public title; `page_path` and `image_head_for`'s current path go through `address_of`.
- `image_body` gains, after the "uploaded" sentence: `<p>Taken with Seestar S30 at Cherry Springs Park, PA.</p>` ("Taken with X." / "Taken at Y." for one), then the description as its own `<p>` when shown. All escaped. No coordinates anywhere in this module.
- The meta description is unchanged (ruling: it describes what is in the picture).

- [ ] **Step 1: failing tests.** `test_seo.py`: the sentence in each of its three forms; markup in a name is escaped in body and JSON-LD; the old address (no suffix words) answers 301 to the new one once title tags are on, and the suffixed address 301s back once they are off. `test_tags_leak.py`: one helper fetches every public surface for the tagged published photo, signed out — `/api/health`, `/api/gallery`, `/api/gallery/{id}`, its overview and neighbours, `/api/catalogues`, `/api/catalogues/{key}`, `/sitemap.xml`, `/robots.txt`, `/`, `/gallery`, `/gallery/{current path}`, `/gallery/{id}` (headers included, redirects not followed), `/catalogues/{key}` — and returns all bodies and headers as one string. Parametrized assertions:
  - show equipment off → "Seestar" and "alt-az" absent;
  - show sites off → "Cherry Springs" (and its slug `cherry-springs`) absent;
  - site unticked or show sites off → "41.66" and "77.82" absent;
  - all on and ticked → "41.66" present in `/api/gallery/{id}` only, absent from every HTML page, the sitemap and all headers;
  - a telescope and a site no published photo carries are absent from everything with all switches on.
- [ ] **Step 2:** run both files. Expected: FAIL. **Step 3:** implement. **Step 4:** run `pytest backend/tests -q -k "seo or leak or gallery or address"`. Expected: PASS.

### Task 5: Viewer details line and popovers

**Files:** Modify `frontend/src/api.ts`, `frontend/src/pages/GalleryImagePage.tsx`, `frontend/src/styles.css`. Create `frontend/src/pages/PhotoDetails.tsx`, `frontend/src/pages/PhotoDetails.test.tsx`, `frontend/src/pages/coordinates.ts`, `frontend/src/pages/coordinates.test.ts`.

**Interfaces — Produces:** `GalleryItem.equipment?: { name: string; description: string | null } | null`, `GalleryItem.site?: { name: string; latitude: number | null; longitude: number | null } | null`; `coordinatesText(latitude: number, longitude: number): string`; `<PhotoDetails item={item} closeKey={item.id} />`.

- With neither object the bar's markup is exactly today's.
- With either, `.viewer-what` stacks: the title on top, under it one muted line: `uploaded 25 Dec 2026 · Seestar S30 · Cherry Springs Park, PA`. Where the date is hidden today (narrow bars) the line keeps the telescope and site.
- The telescope is a `<button aria-expanded aria-controls>` only when it has a description; the site only when it has coordinates; otherwise plain text. One popover open at a time; it is `role="dialog"` with an `aria-label`, positioned under its button, kept inside the viewport, max-height with its own scroll.
- Closes on Escape (spent: the viewer does not also leave), on a press outside (`usePressAway`), and when the photo changes. The popover and its buttons count as the bar for the viewer's "hold the controls shown" rule and do not start a pan or a swipe.
- `coordinatesText(41.6628, -77.8236) === '41.6628° N, 77.8236° W'`; 0 is `0° N` / `0° E`; at most five decimals, trailing zeros dropped.

- [ ] **Step 1: failing tests** (`PhotoDetails.test.tsx`, jsdom; `coordinates.test.ts`): renders nothing extra without tags; plain text vs button per the rules; click opens the description; Escape closes it and `stopPropagation`/`preventDefault` is observed by a document listener; opening the site closes the telescope; a changed `closeKey` closes; a description of `<img src=x onerror=…>` is rendered as text; the coordinate cases.
- [ ] **Step 2:** `cd frontend && npx vitest run src/pages/PhotoDetails.test.tsx src/pages/coordinates.test.ts`. Expected: FAIL. **Step 3:** implement and wire into `GalleryImagePage.tsx` (Escape order: popover, then reading panel, then leave). **Step 4:** run those plus `src/pages/GalleryImagePage.test.tsx`. Expected: PASS.

### Task 6: Config wording, docs, browser spec, full checks

**Files:** Modify `frontend/src/pages/ConfigPage.tsx` (+ test), `backend/app/config.py` (comment on `observer_sites`), `docs/SPEC.md` (§ 5.5 titles/addresses/photo page, § 7, § 8 gallery item + search, the "owner's alone" rule reworded), `docs/INSTALL.md`, `docs/ARCHITECTURE.md` if it states the rule, the design doc (calls made here). Create `frontend/e2e/photo-details.spec.ts`.

- Remove the Photo details line "Visitors see these in an upcoming version…". The coordinates tick's hint says the position is published exactly as typed for photos tagged with the site.
- INSTALL: the switches, all off after the upgrade, a ticked site publishes its coordinates exactly, addresses change when a switch flips and old ones redirect.
- [ ] **Step 1:** ConfigPage test: the line is gone (RED), then remove it (GREEN).
- [ ] **Step 2:** Playwright spec: via the config API add a telescope with a description and tick the fixture site, tag the published Orion photo, switch all on; signed out, the gallery card and the viewer heading read the public title, the old address redirects to the new one, the telescope popover shows the description and the site popover the coordinates, Escape closes the popover and stays on the photo, the popover fits a 568×320 viewport; restore config in `finally`.
- [ ] **Step 3:** `make lint`, `make test`, `make e2e`. Expected: all pass. Check `docker image ls` is not needed (no build change).
- [ ] **Step 4:** whole-change review + silent-failure pass, fix with tests, then the owner's smoke test on :5173. No commit before it.
