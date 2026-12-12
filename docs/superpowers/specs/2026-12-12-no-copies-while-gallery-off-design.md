# No gallery copies while the public gallery is off (#341)

SPEC § 5.5; milestone Later (post-v1). A small change: this is the short design.

## Intent

While `public_gallery_enabled` is off every `/api/gallery` route answers 404 for everyone, the
owner included, so nothing reads an image's *gallery copies* (its zoom tiles, its unlabelled
tiles, its stamped previews and download). The tile worker makes them all the same, on every
publish and export. On a private instance that is CPU and about half of each export's size on
disk for files nobody can reach.

## Goals

- While the gallery is off, the worker makes nothing.
- Switching it on makes whatever is missing, in the background.
- Switching it off removes the copies that exist (the owner's choice, below).
- A switch made between two runs (the setting has an environment override,
  `ASTROCAPTION_PUBLIC_GALLERY`) is honoured at start-up the same way.

## Non-goals, anti-goals

- No change to what a visitor is served, or to any route's answer, while the gallery is on.
- Never the owner's files: only `renders/<id>/tiles` and `renders/<id>/public` are removed. The
  original, the export and the previews the Images page and editor use are not gallery copies.
- No new setting and no change to the Config page.
- A removal must not race a switch back on into "files gone and nothing queued".

## Approaches

**What switching off does to existing files (the owner chose 1):**
1. **Remove them**, in the background. Matches the other two switches (watermark off,
   unlabelled zoom off) and gives the disk back. Switching on again re-makes everything; with a
   watermark on, each image is out of the gallery until its stamped preview is re-made
   (previews go first).
2. Keep them: switching on is instant, but a private instance keeps the files for ever.

**Where the gate sits (builder's call):** in the worker, at the one place it decides whether
an image is anyone's to see (`_visible`), plus `_stale` and `enqueue`. Gating the callers
instead (publish, export, the config save, start-up, Retry) would be five places to keep right.

## Design

- **Worker (`tile_worker.py`).** While the gallery is off: `enqueue` queues nothing (it still
  forgets what was remembered of the image); `_stale` is empty; a job already in the queue
  when the switch goes off is dropped when it is reached (`_visible` answers None). Failures
  remembered for any image are forgotten at switch-off.
- **Removal.** `remove_gallery_copies()` removes every image's tile sets (annotated and plain)
  and stamped copies, under the worker's lock so never under a cut, and `…_soon()` runs it in
  the background, as `remove_plain` / `remove_public` do. It re-checks the setting once it has
  the lock (on again: keep everything) and again afterwards (on again mid-removal: queue what
  is now missing).
- **Config save (`api/config.py`).** When `public_gallery_enabled` changes: on → queue what is
  missing (`queue_stale`); off → remove in the background. Never raises, as the two existing
  follow-ups do not: the setting is saved by then.
- **Start-up.** Gallery off: remove what is there (once; nothing to do on later starts) and
  skip the pass that queues missing copies. Gallery on: as today.
- **The owner's view (#333).** Unchanged: `gallery` is already null for every image while the
  gallery is off, the notice count is zero, and both retry routes queue nothing. After a
  switch on, cards read "Preparing the gallery copies…" until theirs are made.
- **Logs.** One line each: copies removed because the gallery is off (with the count); images
  queued because it was switched on.
- **Docs.** SPEC § 5.5 (the `public_gallery_enabled` bullet and the tile bullet); INSTALL: a
  sentence where the switch is described, that copies are not kept while it is off and are
  re-made when it is switched on.

## Tests

pytest: publish and export with the gallery off make nothing; switching on (config save)
makes them; switching off removes tiles and stamped copies and leaves the export and the
owner's previews; a start with the gallery off removes and queues nothing; a job queued
before the switch-off is dropped; on again while the removal waits for the lock keeps the
files; Retry and Retry all with the gallery off queue nothing and answer as today.

No frontend change, so no owner smoke test: commits per step, then the pull request.

## Left to the builder

Names of the new helpers; whether the tile removal reuses `remove_set` per set or per
`tiles/` directory; exact log wording.
