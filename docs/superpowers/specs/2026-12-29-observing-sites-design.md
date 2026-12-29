# Several observing sites, each with its time zone (#451)

SPEC § 5.6 (Catalogues, the sky from the owner's site) and § 8 (Config page). Milestone: Later
(post-v1). Builds on #444 (`2026-12-26-catalogue-opportunities-design.md`); nothing decided
there is reopened.

## Intent

The owner observes from more than one place: home, a darker site, and telescope time rented
in Namibia. Today the app knows one latitude and longitude, and prints every time on the
browser's clock. They want to save each place under a name and switch, on the Catalogues
page, which one they are planning for, without a visit to Config; and for a place in another
time zone, to read times on that place's clock.

## Goals

- Several named sites, each a position and a time zone, edited on the Config page.
- A switcher on the Catalogues page; everything the page works out (tonight's marks and
  windows, the month strips, the Tonight filter, the altitude chart) follows the chosen site.
- Times read on the site's clock, labelled with its zone, wherever the site's zone is not the
  browser's; both clocks in the altitude chart's dialog.
- The owner's existing site carries over with nothing to re-enter.
- With one site saved, in the browser's own zone, the Catalogues page looks exactly as it
  does today.

## Non-goals

- A rule per site. The owner chose one rule (minimum altitude, minimum time) for every site.
- Working the time zone out from the coordinates (it needs a boundary dataset).
- The Moon (#458, designed next, on top of this).
- Sharing sites with visitors, or between installations; import or export of the list.
- A local horizon mask, weather, light pollution (as in #444).

## Anti-goals

- Any of it reaching a visitor: no public response, page or sitemap gains a site, a name, a
  coordinate or a zone.
- A time printed without its zone when it is not on the browser's clock. A window read on
  the wrong clock is worse than none.
- Switching sites writing to the settings file. The switcher is a way of looking, not a save.
- A new dependency.

## Constraints

- `config.json` holds the settings; it is written whole, under the config write lock, by the
  page's one Save. The Config page never saves on its own (#348).
- The browser does all the sky maths (#444). `frontend/src/sky.ts` already takes a site;
  `frontend/src/pages/skyFormat.ts`'s `clockTime` already takes a time zone.
- Nothing on the Config page is ever `disabled` (#389); the unsaved-changes bar names the
  panel; the settled form patterns apply (`.field`, 680 px column).
- Preview/export parity is not touched: none of this is drawn on a picture.

## Approaches

1. **A list of sites in the settings file (chosen; the owner left the how to the builder).**
   `config.json` gains the list and the default; `PUT /api/config` takes the whole list, as
   it takes the whole label style. No schema change. One panel, one Save.
2. **Sites in the database with their own add/edit/remove requests.** A schema change, a
   migration and three endpoints for a handful of rows, and a panel that would save apart
   from the page's Save.
3. **Sites in the browser only.** No server work, but the list would not follow the owner
   from laptop to phone, which is where planning also happens.

## Design

### What a site is

| Field | Meaning | Rule |
|---|---|---|
| `id` | what the address bar and the default refer to | made by the browser from the site's name, following it until the site is first saved (after the review of PR 1: an id fixed at the Add click was always `new-site`); 1–32 of `a-z 0-9 -`; unique in the list; never changes once saved |
| `name` | what the owner calls it | one line of plain text (the watermark's rule), 1–40 characters after trimming; unique in the list, compared without case |
| `latitude` | degrees, north positive | −90…90 |
| `longitude` | degrees, east positive | −180…180 |
| `time_zone` | an IANA zone name ("Africa/Windhoek"), or none | null, or 1–64 characters of letters, digits and `_ + - /`: the shape of a zone name, nothing more |

A site with **no time zone** uses the clock of whatever device is looking. That is what the
one site has meant until now, and it stays the right answer for a site the owner is at (my
call). At most **20** sites (my call).

**The server does not judge whether a zone exists** (my call, after the builder check). The
select offers the browser's list, and browsers still list old spellings (`Asia/Calcutta`)
that the image's zone data does not have; a check against Python's `zoneinfo` would refuse a
zone the owner was offered, or pass on a dev host and fail in the container. The server
checks the shape only, never drops a site for its zone, and the browser, the only thing that
uses the zone, falls back as described under "Whose clock".

**Order** is the order the sites were added in; there is no reordering (my call). It is the
order of the list on the Config page and of the dropdown.

### Settings and API

- `config.json`: `observer_sites` (the list, in the owner's order) and
  `observer_default_site` (an id in the list). `observer_min_altitude` and
  `observer_min_minutes` stay as they are: the one rule.
- **Carry-over, on read:** a file with `observer_latitude` and `observer_longitude` and no
  `observer_sites` is read as one site, id `home`, name `Home`, no time zone, the default.
  The first save that sends sites writes the list and removes the two old keys, in the same
  write. Until then the file is untouched (no write on start-up).
- `GET /api/config` returns `observer_sites` and `observer_default_site`. It no longer
  returns `observer_latitude` / `observer_longitude` (owner-only fields with one consumer,
  the app itself).
- `PUT /api/config` accepts `observer_sites` (the whole list, replacing what is stored) and
  `observer_default_site`. Checked as the list will stand after the save, and again under the
  write lock (#343): every site valid, ids and names unique, at most 20, and the default
  names a site in the list. An empty list clears the default and switches the feature off, as
  clearing the two coordinates did. A list with sites and no valid default is refused. The
  old two fields are no longer accepted.
- Refusals are plain sentences that name the site by its position in the list, never echo a
  value (CLAUDE.md): "Site 2: enter both a latitude and a longitude."
- A hand-edited file with a bad entry: that entry is dropped with a warning in the log, the
  rest are kept; a default that names nothing falls to the first site (my call, the way a bad
  `default_style` key is handled today).
- The existing test that no public route carries the site is extended to the new keys, a
  site's name and its zone.

### Config page: "Observing sites" (mockup A, chosen by the owner)

The panel takes the place of "Observing site", after Catalogues.

```
Observing sites
Where you observe from. The Catalogues page uses the site you pick there … Visitors never see any of it.

Home       [Default]   30.27, −97.74 · this device's clock        [Edit]
Dark site              30.60, −104.02 · America/Chicago           [Edit]
Namibia                −23.24, 16.36 · Africa/Windhoek            [Close]
  ┌ Name [Namibia]
  │ Latitude [−23.24]   Longitude [16.36]
  │ Time zone [Africa/Windhoek (CAT, UTC+2) ▾]
  └ [Use this device's location] [Make default]        [Remove site]
[+ Add a site]

What counts, at every site
Minimum altitude [30]   Minimum time above it [30]
```

- One line per site: name, a Default mark on one, coordinates to two decimals, the zone (or
  "this device's clock"). **Edit** opens that site's fields under its line; one site is open
  at a time; **Done** shuts it (the owner's smoke test: "Close" did not read as the way on
  after typing a site, so it is "Done", on the line and again under the fields). Closing keeps what was typed: nothing is saved or lost
  until the page's Save or Discard.
- **Add a site** appends one, open, named "New site", blank coordinates, no time zone; its
  id is made then. The first site added to an empty list is the default.
- **Time zone:** a select of the browser's own zone list (`Intl.supportedValuesOf('timeZone')`),
  each with its short name and offset today, led by "This device's clock". A stored zone the
  browser does not list is still shown and kept.
- **Use this device's location** fills the open site's coordinates, rounded to two decimals,
  and behaves in every other way as it does today (#444, #446, #459): its messages, the
  20-second give-up, held through a save, abandoned by Discard.
- **Make default** moves the mark; it is not offered on the default itself.
- **Remove site** takes the site off the list (no confirmation: Discard brings it back,
  nothing is saved yet). Removing the default makes the first remaining site the default.
- A line with something wrong (a blank or duplicate name, half a position) is opened and the
  browser's own validation stops the save at the field, as it does for half a site today.
- The rule's two fields move under their own small heading, unchanged.
- The unsaved-changes bar says `Unsaved changes: Observing sites`.

### Catalogues page: the switcher (mockup B, chosen by the owner)

```
Messier · 20 of 110                         All  Photographed  Missing  Tonight
Planning for [Namibia ▾]  Times are the site's (CAT), 8 hours ahead of yours.
```

- A line of its own under the heading, for the owner, when **more than one** site is saved.
  With one site there is no dropdown.
- The choice lives in the address as `?site=<id>`, beside `show` and `tonight`: it is kept
  across the four catalogue tiles, a reload and a bookmark. The default site is the address
  without the parameter. An id that names no site reads as the default and is left in the
  address as it came (as an unknown `show` is).
- The sentence after the dropdown is shown only when the chosen site's clock is not the
  browser's at this moment: "Times are the site's (CAT), 8 hours ahead of yours." (or
  "behind"; hours and minutes where the difference is not whole).
- For a visitor, and for the owner with no site, the page is what it is today.

### Whose clock

"The site's clock" is the site's time zone, or the browser's where the site has none.

- **Cards:** window times on the site's clock. When that is not the browser's clock they
  carry the zone's short name: `21:10–02:35 CAT · peak 72°`. Otherwise exactly today's text.
- **Altitude chart dialog** (the owner chose both clocks): the hour labels along the chart
  are the site's. Under it, when the clocks differ, the window line reads
  `21:10–02:35 at the site · 1:10 PM–6:35 PM for you`; when they do not, today's line.
- **Tonight, this month, this year** are the site's: the dark stretch is already worked out
  from the site's position; the month strip's outlined month and the year the strip is for
  are read on the site's clock, not the browser's.
- The zone's short name is the browser's own (`Intl`, `timeZoneName: 'short'`), asked in the
  reader's locale and then in a few English ones (`zoneShortName` in `timeZones.ts`, PR 1: a
  US-English browser gives "GMT+2" for Namibia and a South African one "CAT"); where none
  gives letters, the offset is shown as "UTC+2". PR 2 uses the same function, so the Config
  list and the Catalogues page agree.
- A zone the browser cannot use: the page falls back to the browser's clock for that site
  and says so in the sentence's place ("This browser does not know the site's time zone;
  times are on your clock.").

### What changes in the code, in outline

- `sky.ts` needs no new astronomy. Anything in it or in `chartHours.ts`, `skyFormat.ts`,
  `catalogueSky.ts`, `SkyDialog.tsx` that reads the browser's local hour, month or year
  (`getHours`, `getMonth`, `getFullYear`, the cached formatter keyed on the browser's
  offset) takes the site's zone instead. `hourLabels` in particular finds whole hours of the
  site's clock.
- `skySettings` takes the chosen site id and returns the site, its zone and the rule.

## SPEC and docs

SPEC § 5.6 and § 8 are rewritten for sites in the plural, the switcher and the clocks; § 7
or § 8's settings table gains the two keys and loses the two old ones. `docs/INSTALL.md`:
one line that an existing site carries over as "Home". README's Plan paragraph gains a
clause on several sites and their clocks. The Catalogues screenshot is unchanged (one site).

## Left to the builder

- Names of types, components and helpers; how the id is made from the name.
- How a site's local hour, month and year are read from `Intl` and cached.
- Layout details of the list line on a phone, within the settled patterns; check the panel
  and the Catalogues line at 390 px and at rotated-phone sizes.
- The order of work inside each PR.

## PRs

1. **Settings.** The list in `config.json`, the carry-over, the API, the Config panel. The
   Catalogues page reads the default site and behaves as today.
2. **Switcher and clocks.** The Catalogues line, `?site=`, the site's clock on cards, in the
   chart and its dialog.

Each is releasable alone.
