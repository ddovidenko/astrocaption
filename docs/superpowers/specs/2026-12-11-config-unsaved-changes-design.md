# Config page: unsaved changes are impossible to miss (#348)

Short design for a small change. Frontend only: no API, schema or dependency change.

## Intent

The config page has grown to five panels and a password panel, with one "Save changes" button
at the foot. An owner who flips a switch near the top gets no sign that it has not taken effect
and can leave believing, for example, that the watermark is on when it is not. Saving stays an
explicit act (a mis-click must not publish anything); what changes is that the unsaved state is
always in view and leaving with it is always a decision.

## Goals

- The moment the form differs from the saved config, the owner sees it, wherever the page is scrolled.
- Save and Discard are in reach at that moment.
- Leaving the page with unsaved changes asks first: header links, Back/Forward, tab close, reload.

## Non-goals and anti-goals

- No auto-save, for any field.
- No per-field or per-panel "changed" markers on the form itself.
- The password panel and "Remove key" keep saving on their own; text typed into the password
  panel is not counted as an unsaved change.
- Anti-goal: a bar or dialog that appears when nothing would actually be saved.

## Approaches

Where the state shows:

- **A. A bar that appears only while there are unsaved changes, pinned to the bottom of the
  window. Chosen by the owner:** its arrival, right after the click that caused it, is the signal.
- B. The same bar, always present (greyed Save when clean). Always findable, but a permanent
  bar is easy to stop seeing, which is the original problem.
- C. A banner under the header (the issue's first idea). On a phone the header already wraps
  to two rows; this takes the most screen and puts Save furthest from the thumb.

What happens on leaving (owner chose "bar plus a confirm" over "bar only"):

- A guard of our own on the header links: small, but Back/Forward slip past it.
- **The router's own blocker (`useBlocker`). Chosen (builder's call, shown to the owner):** it
  needs the app mounted in the router's data mode, which is a few lines in `main.tsx`
  (`createBrowserRouter` with one catch-all route rendering `<App />`; the `<Routes>` inside
  `App` stay as they are). It covers links, Back/Forward and programmatic navigation alike.

## Design

**Unsaved means "Save would send something."** The page already builds its save request from
only the changed fields (`buildUpdate`). The form is unsaved exactly when that request is not
empty, so the bar can never disagree with what Save does (a blank upload limit, which means
"unchanged", does not raise it; editing a field back to its saved value lowers it).

**The bar.** Replaces the `.actions` row at the foot of the form.

```
┌────────────────────────────────────────────────────────────┐
│ ● Unsaved changes: Site, Watermark       [Discard]  [Save] │
└────────────────────────────────────────────────────────────┘
```

- Names the panels that hold a change (Site, Watermark, Catalogues, Solver, Default labels), so
  an unintended edit is noticed. The field-to-panel map lives beside `buildUpdate`.
- **Save** submits the form as today (still the form's submit button, so Enter and the
  browser's required-field checks keep working). **Discard** puts every field back to the saved
  config at once, without a confirm.
- While saving: "Saving…", both buttons disabled. On success the bar reads "Saved." (or the
  existing header-not-refreshed sentence) for about three seconds, then leaves. "Key removed."
  shows the same way. A failed save keeps the bar, with the plain-language error in it.
- Pinned to the bottom of the window, as wide as the page's 680 px column, above the phone's
  home-indicator inset; while it shows, the page gains bottom padding so the bar never covers
  the last control. The text is a polite live region.

**Leaving.**

- In-app navigation while unsaved is blocked and an in-page dialog asks:
  "You have unsaved changes" with **Save and leave**, **Leave without saving**, **Stay**
  (focus starts on Stay; Escape is Stay). Save and leave proceeds only if the save succeeds;
  otherwise the dialog closes and the bar shows the error or the browser points at the invalid field.
- Closing or reloading the tab gets the browser's own warning (`beforeunload`), registered only
  while unsaved.
- Navigation to `/login` is never blocked: it happens after log-out or an expired session, when
  nothing can be saved any more. (So "Log out" with unsaved changes discards them silently;
  accepted for now.)

## Tests and docs

- `configForm.test.ts`: the panels-with-changes helper.
- `ConfigPage.test.tsx` (rendered under a memory data router): bar absent when clean, appears
  and names the panel on an edit, disappears when edited back, Discard restores, Save clears,
  error stays in the bar, blocked navigation shows the dialog and each of its three buttons
  does what it says.
- One Playwright flow: toggle a switch, click a header link, Stay, then Save and leave.
- SPEC.md gains a short paragraph on the config page's save behaviour; nothing for INSTALL.md.

## Left to the builder

Styling within the settled patterns (panel colours, `.field` rhythm), the bar's enter/leave
motion (none under `prefers-reduced-motion`), `<dialog>` versus the existing inline-confirm
pattern, and where the timer for "Saved." lives.
