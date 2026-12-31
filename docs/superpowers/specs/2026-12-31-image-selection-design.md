# Select photos and act on the selection (#513)

Status: draft for the owner's approval, 2026-12-31. SPEC § 5.2 (Images page), § 8 (API). No
milestone.

## Intent

The owner manages photos one card at a time. #510 added one bulk tool, "Set telescope and
site…", which acts on everything the search and filters match; at its smoke test the owner
called it "a weird transitional tool" that nobody uses twice, and asked for it to become one
action among several on photos they pick: tags, publish, unpublish, delete.

## Goals

- The owner picks photos on the Images page and acts on all of them at once.
- Picking is easy to hit: the whole card is the target, not a small box.
- Tags, publish and unpublish work on three ticked cards and on "all N that match"; delete
  works on ticked cards only.
- Nothing destructive can run on photos the owner has not seen.

## Non-goals

- Bulk re-export, re-solve, rename, or AI-overview requests. (Re-export renders each photo
  on the server: a different kind of job. A follow-up issue if wanted.)
- Selection on the public gallery, the Catalogues page or the editor.
- Undo.
- Shift-click ranges, drag-select, keyboard "select all" (Ctrl+A). The tick box and the bar's
  links are the keyboard's way in.
- Remembering a selection across a reload or on the server.

## Anti-goals

- A delete that reaches photos the owner did not tick by hand, by the page or by a hand-made
  request.
- A click that used to do something on a card (a button, a picker, a link, the title's
  rename) ticking the card as well.
- An action that half-happens: some photos changed, some not, and no word of which.
- Acting on photos that are no longer what the owner was shown (changed, deleted or
  uploaded since the numbers were read).
- A selection that outlives its list: a change of search or filter always clears it. (A
  ticked photo that stops matching without the owner changing anything, say because it was
  unpublished in another tab, stays ticked until a full refresh of the list no longer
  returns it: it is still a photo the owner ticked by hand.)

## Constraints

- No new dependency. No schema change.
- Public routes untouched; every new route is on the owner's router.
- Publishing a photo queues its gallery tiles and, where the AI overview is on, its
  overview under the existing budget (`set_published`). Bulk publish does exactly what the
  same photos published one by one would do, no more.
- Deleting removes the row, the tiles' memory and the files (`delete_image`); the files are
  removed after the row, off the event loop.
- A busy photo (pending, solving) is written without its `updated_at` stamp by a rename and
  by the tag routes; the tags action keeps that. Publish and unpublish stamp as the single
  `set_published` does today (only unpublish can meet a busy photo: publishing needs a
  solved one).
- API responses carry no paths and no raw exception text; logs carry counts, not titles or
  ids from requests.
- The list shows 24 cards a page and polls busy cards every 3 s; neither changes.

## Approaches

- **A (chosen by the owner, 2026-12-31): one bulk route per action, taking either a list of
  ids or the list's filters.** One request and one transaction per action, the tag dialog's
  numbers-first check carried over, delete limited to ids by its request model.
- **B: the page loops over the existing per-photo routes.** No new server code for publish
  and delete, but N requests, partial failure, and a second code path for "all that match".
- **Ruled out: a selection stored on the server.** State to clean up for something that
  lives while a page is open.

## Design

### What a selection is

Page state, one of two shapes:

- **Ticked:** a set of image ids, each ticked by hand on a loaded card.
- **All that match:** no ids; the list's current query (search, chips, dates, entry,
  gallery filter), as the bulk tag dialog uses today.

The page keeps the hand-ticked set while "all that match" is on. "Select all N that match"
turns the first shape into the second; Clear empties both; unticking a card while all are
selected goes back to the hand-ticked set from before, without that card. So the ticked set
only ever holds ids the owner ticked one by one, which is what Delete is allowed to act on.
Changing the search or any filter clears the selection. "Show more" keeps it; in the
all-that-match state the cards it loads show ticked.

More than 500 hand-ticked cards (the request cap below): the bar's actions are
`aria-disabled` with "That is more than 500 photos. Use “Select all that match” or tick
fewer."

A ticked photo that a full refresh of the list no longer returns (deleted, or no longer
matching) leaves the selection.

### Ticking

- Each card has a tick box at the start of its title: a real checkbox, labelled "Select
  <title>", 24 px, 44 px hit area on touch.
- A click anywhere on the card that is not on a button, a picker, a link, a field, the title
  (which renames) or a label of one of those toggles it. A text selection drag does not.
- The exported picture at the foot of the card no longer links to the export: a click on it
  toggles the card (owner's decision). The export stays one click away on the "Download
  full-resolution export" link above it.
- A ticked card has the accent outline and a slightly lifted background; an unticked card
  shows its border brighter on hover.

### The bar

Shown while anything is selected, fixed to the foot of the window like Config's
unsaved-changes bar (same component style, `role="region"`, `aria-label="Selected photos"`).

```
3 selected   Select all 55 that match   Clear        [Set telescope and site…] [Publish] [Unpublish] [Delete…]
```

- The count is a `role="status"` line: "3 selected", "1 selected", "All 55 that match are
  selected".
- "Select all N that match" is offered only when N is more than the ticked count. N comes
  from a dry run of the tags route (it already answers `matched`).
- In the all-that-match state Delete is `aria-disabled` with the line: "Delete works on
  photos you ticked yourself, not on “all that match”. Clear, then tick the ones to delete."
- On a narrow window the buttons wrap under the count; the page gets bottom padding so the
  last card is not hidden.
- "Set telescope and site…" is offered when Config has a telescope or a site, as today's
  button is. Today's button above the list is removed.

### The actions

Every action is two steps: a dry run that gives numbers, shown in a confirm, and the write,
which sends those numbers back and is refused (409, "The photos have changed since they were
counted. Check the numbers again.") if they no longer hold. This is what the tag dialog does
today; its code is the model.

- **Set telescope and site…** opens the existing dialog. Its first line reads "For the 3
  photos you selected." or today's all-that-match wording. Everything else is unchanged,
  including the title trim.
- **Publish** confirm: "Publish 4 photos? 2 will be skipped: 1 is not solved, 1 has no
  export yet." Skipped photos are those that are not solved, or have no export on disk
  (`export_exists`), or are already published (said as "N are already published" only when
  nothing else would be said). After: "4 photos published. 2 were skipped…".
- **Unpublish** confirm: "Unpublish 5 photos? Visitors will no longer see them." Already
  unpublished ones are not counted.
- **Delete…** confirm: "Delete 3 photos? Their files, labels and gallery copies go with
  them. This cannot be undone.", and when some are published, "2 of them are published and
  will leave the gallery." Button "Delete 3 photos". The dry run's numbers are how many of
  the ids still exist and how many of those are published, so a photo deleted or
  published elsewhere since the confirm opened refuses the write and recounts. A busy photo (solving) is deleted
  like any other, as its card's Delete does today.
- When an action would change nothing ("0 photos"), its confirm says so and has only Close.
- After a successful write the selection is cleared, the list refreshes, and a `role=status`
  line above the list says what happened (the tag dialog's result line, generalised).
- A failed or unanswered write: the confirm stays, says the photos may or may not have
  changed, recounts, and the list refreshes (as the tag dialog does).

### API (owner only)

All three take a **target**: exactly one of `ids: string[]` (1 to 500, unique) or the
list's filter parameters in the query string as today. An id that no longer exists is not
an error: it is left out, `matched` counts the ones that exist, and the numbers-first check
is what tells the owner (a photo that went away between the count and the write refuses
the write, and the confirm recounts).

- `POST /api/images/tags`: gains `ids` in the body. With `ids` the query-string filters are
  ignored and must be absent (422 if both are given).
- `POST /api/images/published` `{published: bool, ids?, dry_run, expect?}` →
  `{matched, changed, skipped: {unsolved, unexported, already}, applied}`. The write updates
  `published` in one transaction, then per changed photo does what `set_published` does
  (tiles queue or forget, AI overview on publish).
- `POST /api/images/delete` `{ids, dry_run, expect?}` → `{matched, published, applied}`. The model has
  no filter form: a request without `ids` is 422. Rows go in one transaction; then the tile
  worker forgets each and the files are removed off the loop. A file removal that fails is
  logged (id only) and does not fail the request: the row is gone, as with the single
  delete.

The cap of 500 ids is a request-size guard, not a feature limit: more than 500 ticked cards
means "all that match" is the tool.

### What is left to the builder

Component and file names; whether the three confirms share one component; the exact hover
and outline values (keep to the stylesheet's variables); where the bar's bottom padding is
applied; test names.

## Tests

- pytest: each route by ids and by filter; the 500 cap; an unknown id; ids together with
  filters refused; `expect` mismatch refused before any write; publish's three skip reasons
  and its queueing (tile worker and AI worker called once per changed photo, not for skipped
  ones); delete refuses a filter target, removes rows in one transaction, forgets tiles,
  removes files, survives a file error; a busy photo keeps its stamp; owner-only (401 signed
  out).
- vitest: clicking the card body toggles; clicking a button, picker, link, title or field
  does not; the picture toggles and is no longer a link; the bar's count and states; "all
  that match" disables Delete with its reason; a filter change clears the selection; Show
  more keeps it; each confirm's wording for the mixed cases; the result line; the failed
  write path.
- Playwright: tick two cards by clicking their bodies, publish from the bar, see the result
  line and both cards published; select all that match and see Delete disabled; tick one and
  delete it.
- `make lint test e2e`.

## Docs

SPEC § 5.2 and § 8 in the PR that changes each. INSTALL: one line where it describes the
Images page's tagging of many photos. README screenshot of the Images page if it shows the
old button (`make screenshots`).

## PRs

1. **Selection, tags and publish:** ticking, the bar, `ids` on the tags route, the
   published route, the old button removed.
2. **Delete:** the delete route and its confirm.

Each is releasable on its own.

## Calls made after the design check (2026-12-31)

- Delete only ever sees the hand-ticked set; leaving "all that match" returns to it.
- An id that no longer exists is skipped and counted out, on all three routes; no 404.
- Delete's numbers are "exist" and "published", so its check can actually fail.
- Bulk publish and unpublish stamp `updated_at` as the single route does.
- A ticked photo is pruned on a full list refresh, not by the 3-second poll, and only when
  the whole list is loaded: while "Show more" is still offered, a ticked card that a new
  upload pushed off the loaded page stays ticked (review of PR #518).
- `ids: null` is refused; "by the filters" is said by leaving `ids` out (review of PR #518).
