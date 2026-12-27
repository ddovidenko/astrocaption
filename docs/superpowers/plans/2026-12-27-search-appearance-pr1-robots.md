# Search appearance, PR 1: robots.txt lets a crawler read the gallery list — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Google's renderer can fetch the gallery list, so `/` and `/gallery` render as the photo grid instead of "Request failed (HTTP 499)", and catalogue card text reads as separate words.

**Architecture:** One changed line in the served `robots.txt` (`Allow: /api/gallery` without the trailing slash), a browser test that checks every API request a signed-out page makes against the served rules, and white space between neighbouring text pieces on the Catalogues page.

**Tech Stack:** FastAPI (backend), React + TypeScript (frontend), pytest, vitest + Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-27-search-appearance-design.md` (§ "PR 1"). SPEC § 5.5; milestone Later. PR 2 (site description) and PR 3 (readable addresses) get their own plans.

**Branch:** `fix/448-robots-gallery-list`, cut from `main`; the design doc and this plan ship in the PR. PR body: `Part of #448` (not `Closes`).

## Global Constraints

- No new dependency. No schema change. No visible change on any page.
- `robots.txt` opens nothing beyond what a signed-out page asks for: `/api/config`, `/api/images`, `/api/login`, `/api/ai/` stay disallowed.
- Never call nova or Anthropic in tests; the e2e suite's fakes stay as they are.
- Stage by path, never `git add -A`. Conventional commits. Never push to `main`.

## Review Focus

1. **A list request with a query string** (`/api/gallery?limit=24&q=m42`): allowed. (Task 1, Task 2.)
2. **A crawler that reads `Allow` as a plain prefix** now also matches `/api/galleryx`: no such route exists; nothing to guard. Named here so a reviewer does not chase it.
3. **A new public API path added later under a different prefix** (as `/api/gallery` without its slash was): the browser test in Task 2 fails for it. (Task 2.)
4. **Catalogue card with no common name, and one with sky lines (owner, site set):** the added white space draws nothing and moves nothing. (Task 3.)

---

### Task 1: the Allow line

**Files:**
- Modify: `backend/app/api/gallery.py:443-450` (`ROBOTS` and its comment)
- Test: `backend/tests/test_seo.py:694` (`test_robots_names_the_sitemap_and_keeps_crawlers_out_of_the_owner_routes`)

- [ ] **Step 1: Change the pinned text in the existing test** to `Allow: /api/gallery\n` (no slash), and add below it:

```python
def _allowed(robots: str, path: str) -> bool:
    """robots.txt as Google reads it: the longest matching rule wins, Allow on a tie."""
    best = (0, True)
    for line in robots.splitlines():
        kind, _, value = line.partition(": ")
        if kind in ("Allow", "Disallow") and value and path.startswith(value):
            best = max(best, (len(value), kind == "Allow"))
    return best[1]


@pytest.mark.parametrize(
    ("path", "allowed"),
    [
        ("/api/gallery", True),
        ("/api/gallery?limit=24&q=m42", True),
        ("/api/gallery/abc", True),
        ("/api/gallery/abc/files/annotated-preview?v=1", True),
        ("/api/gallery/catalogues/messier", True),
        ("/api/health", True),
        ("/gallery", True),
        ("/api/config", False),
        ("/api/images", False),
        ("/api/login", False),
        ("/api/ai/status", False),
        ("/config", False),
        ("/images/abc", False),
    ],
)
def test_robots_allows_what_a_signed_out_page_asks_for(
    tmp_path: Path, fake_solver: Any, path: str, allowed: bool
) -> None:
    with shell_client(tmp_path, fake_solver) as (client, _):
        assert _allowed(client.get("/robots.txt").text, path) is allowed
```

- [ ] **Step 2: Run** `backend/.venv/bin/pytest backend/tests/test_seo.py -k robots -q`. Expected: the pinned-text test and the two `/api/gallery` rows without a slash fail.
- [ ] **Step 3: In `ROBOTS`, write `Allow: /api/gallery\n`.** Extend the comment: the list is asked for at `/api/gallery?…`, which a rule ending in a slash does not match (#448).
- [ ] **Step 4: Run the same command.** Expected: all pass.
- [ ] **Step 5: Commit** `fix: robots.txt lets a crawler read the gallery list (#448)` with `backend/app/api/gallery.py`, `backend/tests/test_seo.py`, the design doc and this plan.

### Task 2: the browser check

**Files:**
- Modify: `frontend/e2e/seo.spec.ts` (new test at the end; reuse the file's existing way of getting a published image and a signed-out page)

- [ ] **Step 1: Add the test** `every API request a signed-out page makes is allowed by robots.txt`:
  - fetch `/robots.txt` from the app's origin; a local `allowed(rules, pathWithQuery)` with the same rule as Task 1's `_allowed`;
  - in a signed-out context, record `request.url()` for every request whose path starts with `/api/` while visiting, in turn, `/`, `/gallery`, the published image's page, `/catalogues` and `/catalogues/caldwell`, each waited to network idle;
  - assert the recorded list is not empty, includes a path that is exactly `/api/gallery` (query aside), and that `allowed` is true for every entry; on failure the message names the refused paths.
- [ ] **Step 2: Prove it bites.** Temporarily put the slash back in `ROBOTS`, run `make e2e` for this spec, see it fail naming `/api/gallery?…`; restore.
- [ ] **Step 3: Run `make e2e`.** Expected: all pass.
- [ ] **Step 4: Commit** `test: a signed-out page asks robots.txt for nothing it refuses (#448)`.

### Task 3: catalogue text that reads as words

**Files:**
- Modify: `frontend/src/pages/CatalogueCard.tsx:50-70` (the caption), `frontend/src/pages/CataloguesPage.tsx:244` (the Show chips)
- Test: `frontend/src/pages/CatalogueCard.test.tsx`, `frontend/src/pages/CataloguesPage.test.tsx`

- [ ] **Step 1: Write the failing tests.**
  - Card: for an entry with a name, a kind line and a size line, `caption.textContent` has no letter or digit of one piece touching the next: `expect(caption.textContent).toMatch(/Crab Nebula\s+Supernova remnant/)`, and the same between the two detail lines.
  - Page: the Show group's `textContent` matches `/All\s+Photographed\s+Missing/`.
- [ ] **Step 2: Run** `npm --prefix frontend test -- CatalogueCard CataloguesPage`. Expected: the new assertions fail (`NebulaSupernova`, `AllPhotographedMissing`).
- [ ] **Step 3: Add a `{' '}` text node** before each `.detail` span in the caption and between the Show chips. The spans are `display: block` and the chips sit in a flex row, so the space is not drawn. No class, no CSS change.
- [ ] **Step 4: Run the same command, then `make lint test`.** Expected: all pass.
- [ ] **Step 5: Look at it.** On :5173, `/catalogues` signed out and signed in at desktop and phone width: cards and chips are pixel-for-pixel where they were (compare a screenshot before and after).
- [ ] **Step 6: Commit** `fix: catalogue card and chip text reads as separate words (#448)`.

### Task 4: docs and hand-off

- [ ] **Step 1: SPEC § 5.5:** in the `/robots.txt` sentence, `/api/gallery` (the list and everything under it) in place of `/api/gallery/`.
- [ ] **Step 2: `make lint test` and `make e2e`.** Expected: green.
- [ ] **Step 3: Commit** `docs: robots.txt allows the gallery list (#448)`; push; `gh pr create`; `gh pr checks --watch`. Stop for the owner's go before merging.
- [ ] **Step 4 (owner, after the release is on production):** Search Console → URL inspection → `https://astrophoto.dovidenko.com/` → Test live URL → the screenshot shows photos, "Page resources" no longer lists `/api/gallery` → Request indexing.
