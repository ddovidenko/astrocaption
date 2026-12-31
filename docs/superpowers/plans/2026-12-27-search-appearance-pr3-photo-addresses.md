# Search appearance, PR 3: readable photo addresses — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A published photo's page is `/gallery/{slug}-{short id}` (for example `/gallery/m37-salt-and-pepper-cluster-seestar-s50-pro-cherry-springs-pa-0f502194`); every older address still leads to it.

**Architecture:** One Python module owns the rule (slug, short id, reading an address back). The server redirects any non-current address of a visible photo to the current one and names the current one everywhere (canonical, Open Graph, JSON-LD, sitemap, page text). The API hands the app each photo's `path`; the app links to it, never builds one, and keeps working on the full image id internally: a small route component turns the address into the id before the viewer mounts.

**Tech Stack:** FastAPI + SQLite (backend), React + TypeScript + react-router (frontend), pytest, vitest + Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-27-search-appearance-design.md` (§ "PR 3"). SPEC § 5.5, § 8; milestone Later.

**Branch:** `feat/449-photo-addresses`, cut from `main` after PR 2 is merged. PR body: `Closes #449`.

## Global Constraints

- No schema change, no new dependency, nothing stored.
- The slug rule exists in Python only. The frontend never derives a slug or a short id.
- Slug: NFKD, combining marks dropped, lower-cased, every run outside `a-z0-9` one hyphen, hyphens trimmed, at most 80 characters cut at a hyphen. Empty slug → the address is `/gallery/{short}`.
- Short id: the first 8 hex digits of the image id (hyphens left out); where an older image shares them, 12, then 16, … An address already given out never changes hands.
- Reading an address: a whole image id is that image; otherwise the text after the last hyphen (or all of it) must be at least 8 hex digits and is matched, case-insensitively, against the start of image ids' hex; several matches → the one whose own short id it is, else the oldest; anything else is no image.
- A non-current address of a photo a visitor may see → 301 to the current one, query string kept, `Cache-Control: public, no-cache`. An unpublished or unknown photo → the plain shell with 404, whatever the address; never a redirect.
- Exactly one address answers 200 for a photo.
- Every route under `/api/gallery/{id}/…` keeps taking the whole id only; `GET /api/gallery/{ref}` alone also takes an address's last part.
- Catalogue cards keep linking to the filtered list. Owner pages (`/images/{id}`) do not change.
- The viewer's behaviour (steps, swipes, read-ahead of neighbours from #409, history: a step replaces, Back returns to the list) is unchanged.
- Stage by path, never `git add -A`. Conventional commits. Never push to `main`.

## Review Focus

1. **A title with no ASCII letters or digits** ("星雲", "γ"): the address is `/gallery/0f502194`; it loads, and is the canonical one. (Tasks 1, 3.)
2. **An address in the wrong case, with a trailing slash, or with other words** (`/gallery/Anything-0F502194`): redirects to the current address. (Tasks 1, 3.)
3. **An old link with filters** (`/gallery/{id}?q=m42&entry=messier:M 42`): the redirect and the in-app replace both keep the query string, and Previous/Next still walk the filtered list. (Tasks 3, 4.)
4. **A rename while a visitor has the photo open, or follows a link from before it:** the old words redirect (server) or are replaced (in-app) by the new ones; no 404, no extra history entry. (Tasks 3, 4.)
5. **Stepping quickly before a neighbour's read-ahead has landed:** the step works from the id, the address ends on the neighbour's current one, and there is no loop between the step's own replace and the address correction. (Task 4.)
6. **A photo unpublished or deleted while its address is known:** 404 for the old and the new address alike; the viewer's "not published" handling and its pass-over of a vanished neighbour still work. (Tasks 3, 4.)
7. **Two images whose ids share their first 8 hex digits:** the older keeps the 8, the newer has 12, each address reads back to its own image. (Task 1.)

---

### Task 1: the address rule

**Files:**
- Create: `backend/app/addresses.py`
- Modify: `backend/app/db.py` (one read: every image id, oldest first)
- Test: `backend/tests/test_addresses.py`

**Interfaces:**
- Produces:
  - `slugify(title: str) -> str`
  - `Database.image_ids() -> list[str]` (all images, published or not, oldest first)
  - `class Addresses` — `Addresses(ids: Sequence[str])` (oldest first); `Addresses.load(db: Database) -> Addresses`; `.short(image_id: str) -> str`; `.path(image_id: str, title: str) -> str` (`/gallery/{slug}-{short}` or `/gallery/{short}`); `.find(ref: str) -> str | None` (the image id an address's last part names).

- [ ] **Step 1: Write the failing tests.**

```python
def test_slugify() -> None:
    assert slugify("M37 Salt and Pepper Cluster (Seestar S50 Pro @ Cherry Springs, PA)") == (
        "m37-salt-and-pepper-cluster-seestar-s50-pro-cherry-springs-pa"
    )
    assert slugify("Northern Cross - Sadr, γ Cygni") == "northern-cross-sadr-cygni"
    assert slugify("Café Été — Größe") == "cafe-ete-gro-e"  # marks dropped; ß has no ASCII form
    assert slugify("星雲") == "" and slugify("  --  ") == ""
    long = slugify("word " * 40)
    assert len(long) <= 80 and not long.endswith("-") and long.endswith("word")

A = "0f502194-3d47-49b9-ac16-7f92712b7a93"
B = "0f502194-aaaa-4bbb-8ccc-111122223333"  # newer, same first 8
C = "b1e8cfcf-10b8-47a7-beec-543bf20562ec"

def test_short_ids_and_paths() -> None:
    a = Addresses([A, B, C])
    assert (a.short(A), a.short(B), a.short(C)) == ("0f502194", "0f502194aaaa", "b1e8cfcf")
    assert a.path(C, "M 42 & friends") == "/gallery/m-42-friends-b1e8cfcf"
    assert a.path(C, "星雲") == "/gallery/b1e8cfcf"

def test_find() -> None:
    a = Addresses([A, B, C])
    assert a.find(C) == C                                  # the old form; its last group is 12 hex
    assert a.find("m-42-friends-b1e8cfcf") == C
    assert a.find("ANY-Words-B1E8CFCF") == C and a.find("b1e8cfcf") == C
    assert a.find("x-0f502194") == A and a.find("x-0f502194aaaa") == B
    assert a.find("x-0f502194a") == B                      # only B starts so
    for ref in ("", "m-42", "x-b1e8cf", "x-zzzzzzzz", "x-ffffffff", "b1e8cfcf-", "x-b1e8cfcf/"):
        assert a.find(ref) is None, ref
    assert Addresses([B, C]).find("x-0f502194") == B       # A deleted: B's 8 now lead to B
```

- [ ] **Step 2: Run** `backend/.venv/bin/pytest backend/tests/test_addresses.py -q`. Expected: import error.
- [ ] **Step 3: Implement.** `Addresses.__init__` computes every short id once, oldest first: the shortest of 8, 12, …, 32 hex digits that no older id starts with. `find` checks the whole-id form first.
- [ ] **Step 4: Run it again; `ruff`, `mypy`.** Expected: pass.
- [ ] **Step 5: Commit** `feat: the rule for a photo's readable address (#449)`.

### Task 2: the API hands out addresses

**Files:**
- Modify: `backend/app/models.py` (`GalleryItem`, `GalleryNeighbours`), `backend/app/api/gallery.py` (`gallery_item`, `list_gallery`, `get_gallery_item`, `get_gallery_neighbours`), any other caller of `gallery_item` that returns one to a client
- Test: `backend/tests/test_gallery_api.py` (or the file holding the public gallery tests)

**Interfaces:**
- Consumes: `Addresses`.
- Produces: `GalleryItem.path: str`; `GalleryNeighbours.previous_path: str | None`, `next_path: str | None`; `GET /api/gallery/{ref}` reads `ref` with `Addresses.find`.

- [ ] **Step 1: Write the failing tests.** With a published image titled "Orion Field" and id `X`: every item in `GET /api/gallery` and `GET /api/gallery/X` has `path == "/gallery/orion-field-" + X[:8]`; `GET /api/gallery/orion-field-{X[:8]}` and `GET /api/gallery/whatever-{X[:8].upper()}` answer the same item with `id == X`; `GET /api/gallery/orion-field-00000000` and an unpublished image by its address → the one 404; `GET /api/gallery/orion-field-{X[:8]}/overview` → 404 (sub-routes take the whole id); with two published images the neighbours answer carries `next_path`/`previous_path` equal to that neighbour's item `path`, and `None` at the ends; after a rename the list gives the new words.
- [ ] **Step 2: Run them.** Expected: fail.
- [ ] **Step 3: Implement.** One `Addresses.load(db)` per request. `gallery_item` takes the path as a required keyword argument wherever its result goes to a client; a caller that only reads a file address from it (the head tags) passes the path too once Task 3 gives it one.
- [ ] **Step 4: Run the backend suite.** Expected: pass (pinned item bodies gain `path`).
- [ ] **Step 5: Commit** `feat: the gallery API names each photo's address (#449)`.

### Task 3: the server's pages

**Files:**
- Modify: `backend/app/spa.py` (`image_page`), `backend/app/seo.py` (`image_head`, `image_data`, `image_body`, `gallery_body`, `catalogue_body` and their `*_head_for` callers), `backend/app/api/gallery.py` (`sitemap`)
- Test: `backend/tests/test_seo.py`, `backend/tests/test_seo_overview.py`

**Interfaces:**
- Consumes: `Addresses`.

- [ ] **Step 1: Write the failing tests** (image "Orion Field", id `X`, `P = "/gallery/orion-field-" + X[:8]`):
  - `GET P` → 200; canonical, `og:url` and JSON-LD `url` are `http://testserver` + `P`.
  - `GET /gallery/X`, `/gallery/other-words-{X[:8]}`, `/gallery/ORION-FIELD-{X[:8].upper()}` → 301, `Location` = `P`, `Cache-Control: public, no-cache`; with `?q=m42&entry=messier%3AM+42` the `Location` ends with the same query string. HEAD behaves the same.
  - After a rename to "Orion Nebula": the old `P` → 301 to the new address; the new one → 200.
  - Unpublished, unknown, gallery off, export files missing: the plain shell with 404 for the id form and the address form alike, and no `Location`.
  - A title of "星雲": `/gallery/{X[:8]}` → 200 and is canonical; `/gallery/X` → 301 to it.
  - `/gallery` and `/catalogues/messier` page text, the image page's own "back" link target if it names itself, and `/sitemap.xml` `<loc>` all use `P`; nothing served contains `/gallery/X` (the API file addresses `/api/gallery/X/…` aside).
- [ ] **Step 2: Run** `backend/.venv/bin/pytest backend/tests/test_seo.py backend/tests/test_seo_overview.py -q`. Expected: the new ones fail; update the existing pins from `/gallery/{id}` to the address.
- [ ] **Step 3: Implement.** The redirect is a relative `Location` (path and query), so it is right behind the proxy. The lookup sits inside the shell's existing fault handling: a database fault serves the plain shell with 200 as today, not a 500.
- [ ] **Step 4: Run the backend suite.** Expected: pass.
- [ ] **Step 5: Commit** `feat: photo pages live at readable addresses, old ones redirect (#449)`.

### Task 4: the app

**Files:**
- Create: `frontend/src/gallery/addresses.ts`, `frontend/src/pages/GalleryImageRoute.tsx` (+ `.test.tsx`), `frontend/src/gallery/addresses.test.ts`
- Modify: `frontend/src/api.ts` (`GalleryItem.path`, `GalleryNeighbours.previous_path`/`next_path`), `frontend/src/App.tsx` (route `/gallery/:ref` → `GalleryImageRoute`), `frontend/src/pages/GalleryImagePage.tsx` (takes `id` as a prop; `pictureAt`; the address correction), `frontend/src/pages/GalleryPage.tsx` (card link), test fixtures (`galleryTestItem`), `GalleryPage.test.tsx`, `GalleryImagePage.test.tsx`

**Interfaces:**
- Consumes: `GalleryItem.path`, the neighbours' paths, `GET /api/gallery/{ref}`.
- Produces, in `gallery/addresses.ts` (a module-level memory, no slug logic):
  - `remember(id: string, path: string): void`
  - `pathFor(id: string): string` — the remembered path, else `/gallery/${id}` (which the server and the route both accept)
  - `idFor(ref: string): string | null` — `ref` itself when it is a whole image id, the id remembered for `/gallery/${ref}`, else `null`
  - `GalleryImageRoute` — reads `:ref`; with `idFor(ref)` known renders `<GalleryImagePage id={…} />` at once; otherwise asks `api.galleryImage(ref)`, remembers the answer and renders with its id; if that fails renders `<GalleryImagePage id={ref} />`, whose own "not published" handling then speaks.

- [ ] **Step 1: Write the failing tests.**
  - `addresses.test.ts`: `remember` then `pathFor`/`idFor` round-trip; an unknown id gives `/gallery/{id}`; a whole id is its own id; an unknown address gives `null`.
  - `GalleryPage.test.tsx`: a card links to `item.path` plus the list's filter (fixture path `/gallery/orion-img1`, id `img-1`).
  - `GalleryImageRoute.test.tsx`: opened at an address never seen → one `api.galleryImage('orion-field-0f502194')`, then the viewer for that id; opened at an address remembered from a list → no such request before the viewer's own; opened at the whole id → the viewer at once and, when the item lands, the location is the item's `path` with the query string kept and the history length unchanged; an address the API refuses → the viewer's "not published" message.
  - `GalleryImagePage.test.tsx`: Previous/Next links point at the neighbours' paths; a step lands on the neighbour's path; a step taken before the read-ahead answered still lands there; with the photo renamed under an old address the location is replaced by the new `path`; every existing test passes with `id` given as a prop.
- [ ] **Step 2: Run** `cd frontend && npx vitest run src/gallery src/pages/GalleryPage.test.tsx src/pages/GalleryImagePage.test.tsx src/pages/GalleryImageRoute.test.tsx`. Expected: fail.
- [ ] **Step 3: Implement.** `GalleryImagePage` calls `remember` for every item and neighbour path it reads; the address correction is one effect: when the shown item is the routed id and `location.pathname !== item.path`, `navigate(item.path + search, { replace: true })`. It must not run while a step is in flight (the step's own replace is on its way).
- [ ] **Step 4: Run `make lint test`.** Expected: green.
- [ ] **Step 5: Commit** `feat: the app links to readable photo addresses (#449)`.

### Task 5: the browser suite, docs, hand-off

**Files:**
- Modify: `frontend/e2e/seo.spec.ts`, `gallery.spec.ts`, `viewer.spec.ts`, `viewer-swipe.spec.ts`, `screenshots.spec.ts` (wherever a `/gallery/${id}` page address is typed or expected), `docs/SPEC.md` § 5.5 and § 8, `docs/ARCHITECTURE.md`

- [ ] **Step 1: Update and add.** Existing expectations of `/gallery/${id}` as a page address become the address; one new check: `page.goto('/gallery/' + id)` on the built app ends at the address (server redirect), and the same under the Vite dev-proxy project ends there too (in-app replace); Back from the viewer returns to the gallery list.
- [ ] **Step 2: Run `make e2e`.** Expected: green.
- [ ] **Step 3: Docs.** SPEC § 5.5: the address, the rule, the redirect, what names it; § 8: `path`, the neighbours' paths, `GET /gallery/{ref}`. ARCHITECTURE: where the rule lives and that the app never builds an address.
- [ ] **Step 4: `make lint test`; commit** `docs: readable photo addresses (#449)`. Hand the owner the smoke steps on :5173 and wait for their word before pushing.
