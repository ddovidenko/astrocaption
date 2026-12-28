# Search appearance, PR 2: the site description — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner writes a sentence or two about the site on the Config page; search results and link previews for `/` and `/gallery` use it, and visitors read it above the gallery.

**Architecture:** One optional key, `site_description`, in `data/config.json`, loaded into `Settings`, read and written through `/api/config` like the site title, and public through `/api/health`. `seo.gallery_head` uses it for the description tags and the server's page text; `GalleryPage` draws it from the health it already has.

**Tech Stack:** FastAPI + Pydantic (backend), React + TypeScript (frontend), pytest, vitest + Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-27-search-appearance-design.md` (§ "PR 2"). SPEC § 5.5, § 7, § 8; milestone Later.

**Branch:** `feat/448-site-description`, cut from `main`. PR body: `Closes #448`.

## Global Constraints

- No new dependency. No schema change. No environment variable for the key.
- `site_description`: at most 300 characters, stored as one line (every run of white space, line breaks included, becomes one space; ends trimmed), empty means none.
- Plain text everywhere: escaped in the head, in the page text and in JSON-LD; drawn as text by React. No links, no markup.
- With no description every page is byte-for-byte what it is today.
- API messages are plain language; a 422 for the description does not echo the submitted value.
- Config page patterns: `.field` rhythm, `field-note` for help text, the unsaved-changes bar names the panel ("Site"), the page's one Save.
- Exact copy: label "Site description"; hint "Shown on the gallery page, in search results and in link previews."; counter "{n} left".
- Stage by path, never `git add -A`. Conventional commits. Never push to `main`.

## Review Focus

1. **A description with `"`, `<`, `&` or `</script>` in it:** escaped in `<meta>`, `og:description`, the page text and the JSON-LD line; the gallery page draws the characters as typed. (Tasks 2, 4.)
2. **Only white space, or a pasted paragraph with line breaks:** saved as none, or as one line; the form does not read as unsaved after such a save. (Tasks 1, 3.)
3. **A hand-edited `config.json` with a number, or more than 300 characters:** the app starts, there is no description, a warning names the key and not the value. (Task 1.)
4. **A 300-character description with no spaces, on a 390 px phone and a rotated phone:** it wraps inside the page; nothing scrolls sideways. (Task 4.)
5. **The gallery switched off, or the owner signed in on `/`:** the description is drawn only above the gallery's own search box, never on the Images page or the "switched off" notice. (Task 4.)

---

### Task 1: the setting, in config and the API

**Files:**
- Modify: `backend/app/config.py` (`Settings`, the loader near line 616), `backend/app/models.py` (`HealthOut`, `ConfigOut`, `ConfigUpdate` and its `_null_is_not_a_value` list), `backend/app/api/config.py` (`_updates_for`, the `ConfigOut` builder), `backend/app/api/health.py`
- Test: `backend/tests/test_config_api.py`, `backend/tests/test_config.py` (or the file that holds the hand-edited-config tests), the health test

**Interfaces:**
- Produces: `Settings.site_description: str` (`""` when none); `HealthOut.site_description: str = ""`; `ConfigOut.site_description: str`; `ConfigUpdate.site_description: str | None` (absent = unchanged, `""` = clear).

- [ ] **Step 1: Write the failing tests.**
  - `PUT /api/config {"site_description": "  Deep sky\n from  Texas "}` → 200, `GET /api/config` and `GET /api/health` (signed out) both give `"Deep sky from Texas"`, and `config.json` holds that string.
  - `{"site_description": "   \n "}` after that → the key reads `""` in both, and is gone from `config.json`.
  - 301 characters after collapsing → 422 whose body does not contain the submitted text; 300 → 200.
  - `null` → 422 (as the other fields in `_null_is_not_a_value`). A control character (`"\x07"`) → 422.
  - Loader: `config.json` with `"site_description": 5`, and with a 301-character string → `Settings.site_description == ""`, one warning naming `site_description`, the value not in the log.
  - A fresh install: `site_description` is `""` in health and config.
- [ ] **Step 2: Run** `backend/.venv/bin/pytest backend/tests/test_config_api.py backend/tests/test_config.py -q -k description`. Expected: fail (unknown field / missing attribute).
- [ ] **Step 3: Implement.** One module-level `MAX_SITE_DESCRIPTION = 300` and one `one_line(text: str) -> str` (`" ".join(text.split())`) in `models.py`, used by the `ConfigUpdate` before-validator and by the loader. After collapsing, `is_one_line` must hold. `_updates_for` writes the string, or `None` (key removed) when it is empty.
- [ ] **Step 4: Run the same command, then `backend/.venv/bin/pytest backend/tests -q -x`.** Expected: pass.
- [ ] **Step 5: Commit** `feat: a site description in the settings (#448)`.

### Task 2: search results, link previews and the page text

**Files:**
- Modify: `backend/app/seo.py` (`gallery_head`, `gallery_body`, `gallery_head_for`, `image_data`)
- Test: `backend/tests/test_seo.py`

**Interfaces:**
- Consumes: `Settings.site_description`.
- Produces: `gallery_head(..., description: str = "")`, `gallery_body(site_title, description, count_line, listed)`.

- [ ] **Step 1: Write the failing tests** (with `site_description='Photos "of" <the> sky & more'` and two published images):
  - `/` and `/gallery`: `<meta name="description" content="Photos &quot;of&quot; &lt;the&gt; sky &amp; more" />` and the same in `og:description`.
  - `/gallery` page text: `<p>Photos &quot;of&quot; &lt;the&gt; sky &amp; more</p>` directly after the `<h1>`, then `<p>2 annotated astrophotos.</p>`.
  - An image page's JSON-LD: `isPartOf.description` equals the raw string after `json.loads`; the line contains no `<`.
  - With no description: the existing pinned tests pass unchanged, and `isPartOf` has no `description` key.
- [ ] **Step 2: Run** `backend/.venv/bin/pytest backend/tests/test_seo.py -q`. Expected: the new ones fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run it again.** Expected: pass.
- [ ] **Step 5: Commit** `feat: the site description in the gallery's head and page text (#448)`.

### Task 3: the Config page field

**Files:**
- Modify: `frontend/src/api.ts` (`HealthOut`, `ConfigOut`, `ConfigUpdate`), `frontend/src/pages/ConfigPage.tsx` (Site panel), the module that holds `ConfigForm`, `buildUpdate` and `changedPanels`, `frontend/src/styles.css` (only if a multi-line box needs a rule the inputs do not already give it)
- Test: `frontend/src/pages/ConfigPage.test.tsx`, the `buildUpdate` test file

**Interfaces:**
- Consumes: `ConfigOut.site_description`.
- Produces: `ConfigForm.siteDescription: string`.

- [ ] **Step 1: Write the failing tests.**
  - `buildUpdate`: the field differs after collapsing white space → `{site_description: collapsed}`; differs only by white space → nothing sent; cleared → `{site_description: ''}`; the changed panel is "Site".
  - Page: a "Site description" multi-line box (`maxLength` 300) under the Site title row, with the hint; typing shows "{n} left" and the unsaved-changes bar naming Site; Save sends `site_description`; after the save the box holds what the server answered and the form reads as saved.
- [ ] **Step 2: Run** `cd frontend && npx vitest run src/pages/ConfigPage.test.tsx <buildUpdate test>`. Expected: fail.
- [ ] **Step 3: Implement.** A `<textarea rows={3}>` in a full-width `.field` below the `row2`; the counter and hint in one `field-note`.
- [ ] **Step 4: Run the same command.** Expected: pass.
- [ ] **Step 5: Commit** `feat: a Site description field on the Config page (#448)`.

### Task 4: the gallery page

**Files:**
- Modify: `frontend/src/pages/GalleryPage.tsx`, `frontend/src/styles.css`
- Test: `frontend/src/pages/GalleryPage.test.tsx`, `frontend/e2e/seo.spec.ts`

**Interfaces:**
- Consumes: `HealthOut.site_description`.

- [ ] **Step 1: Write the failing tests.**
  - vitest: with a description in `health`, a `p.site-description` with exactly that text (given `<b>x</b>`, the text is literal and there is no `b` element) comes before the search box, with a list, with an empty list and with a filter on; with `''` there is no such element; with the gallery off there is none.
  - Playwright, in `seo.spec.ts`: set the description through `PUT /api/config`; the served `/gallery` carries it in `<meta name="description">`; a signed-out page shows it above the search box; at 390 px wide with a 300-character unbroken word, `document.documentElement.scrollWidth <= clientWidth`; `finally` clears it.
- [ ] **Step 2: Run** the vitest file. Expected: fail.
- [ ] **Step 3: Implement.** `{health.site_description && <p className="site-description">…</p>}` as the first child of the gallery's returned markup, in the enabled branch only. `.site-description { margin: 0; max-width: 680px; color: var(--muted); line-height: 1.6; overflow-wrap: anywhere; }`.
- [ ] **Step 4: Run** `make lint test`, then `make e2e`. Expected: green.
- [ ] **Step 5: Look at it** on :5173 at 1280, 390×844 and 844×390: the paragraph, the gap to the search box, and the Config field with its counter. Screenshots for the owner.
- [ ] **Step 6: Commit** `feat: the site description above the gallery (#448)`.

### Task 5: docs and hand-off

- [ ] **Step 1:** SPEC § 5.5 (the gallery's description tags and page text, the paragraph on the page), § 7 (the key), § 8 (`/api/health`, `/api/config`); INSTALL's settings table (a "Site description" row, config page or `"site_description"`, default none) and its sample `config.json`.
- [ ] **Step 2: `make lint test`.** Expected: green.
- [ ] **Step 3: Commit** `docs: the site description (#448)`. Hand the owner the smoke steps on :5173 and wait for their word before pushing and opening the PR.
