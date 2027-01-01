# Deep-space look (#509)

Date: 2027-01-01. Issue: #509 (milestone "Later (post-v1)"; the owner's gate for v1.x).
SPEC sections touched: § 5.6 (Catalogues), § 5.5 (Gallery), the Images page in § 5.2, and the
shared page chrome.

## Intent

The app works, but reads as unfinished: flat panels, cramped links, and whole rows of empty
boxes on the catalogue pages. The owner made a mock-up between releases that shows the feel
they want. #509 applies that feel to what the app does **today**. The mock-up is a direction,
not a specification: it predates several features, and none of them may be lost.

The agreed reference is the canvas mock-up of the Catalogues page reviewed on 2027-01-01
(https://claude.ai/artifact/3DnQTxehT15RYoGJHgG6w6, private to the owner). Its source is
copied beside this document as `2027-01-01-deep-space-look-mockup.dc.html`; where this
document and the mock-up disagree, this document wins.

## Goals

- One palette across the app: deep navy ground, amber for "active / tonight / selected",
  one cyan for the Moon and for inactive or secondary things, near-white titles.
- Proper containers for the catalogue tabs, the planning and Moon line, the filter chips and
  the cards.
- No empty boxes: an entry with no photo shows a star-chart placeholder for its object type.
- Clear hierarchy on a catalogue card: month blocks, a warning badge, and a small arc that
  says when tonight the object is up and whether it crosses the meridian.
- The header carries the existing logo and a clear mark on the current section.

## Non-goals

- Picking a cover photo (#527) and the info button that opens an AI overview (#528). Both were
  split out and are part of the v1.x gate on their own.
- The mock-up's bookmark badge.
- Recording a mount type. The meridian tick is shown for every object that crosses.
- A light theme, or a theme switch.
- Any change to what a page does, which routes exist, or what a visitor may see.

## Anti-goals

- A feature that exists today is missing or harder to reach afterwards.
- The exported picture changes. Annotation colours, fonts and the render contract
  (`make render-vectors`, the parity spec) are not touched; only the editor's chrome takes the
  new tokens.
- Glow or translucency that costs legibility. Text keeps 4.5:1 against what is behind it
  (3:1 at 24 px and larger).
- State shown by colour alone. Selected, tonight and lit-month states also differ in
  lightness, weight or an attribute a screen reader announces, as they do today.

## Constraints

- No new dependency. Plain CSS in `frontend/src/styles.css` and inline SVG in components.
- Phone widths keep working (two catalogue columns at ≤ 640 px, header wraps, 44 px touch
  targets where a control is touched).
- `backdrop-filter` is decoration: each translucent panel has a solid fallback colour that
  meets contrast without it.
- No animation is added. (If one is, it ends under `prefers-reduced-motion`.)
- Public pages get the same look, minus the owner-only parts they never had (planning line,
  Moon, Tonight, months, arc).
- Tests assert on the DOM and the store, never on colours. Existing class names and ARIA that
  tests or e2e specs rely on are kept unless a PR changes them together with the tests.

## Approaches

1. **Foundation first, then page by page (chosen by the owner).** Shared tokens and chrome in
   one PR, then Catalogues, then the photo cards, then the rest. Small PRs, each smoke-tested
   on :5173. Cost: between PRs some pages have new colours on the old layout.
2. **Catalogues complete first.** The finished page soonest, but the palette is defined inside
   one page and pulled out again afterwards; pages disagree for longer.
3. **One PR.** No in-between state; too large to review or smoke-test, against the small-PR rule.

For Images, Gallery and Config the owner reviews the real pages on :5173 instead of further
canvas mock-ups.

## The design

### Tokens (my call on exact values; the owner approved them as seen in the mock-up)

| Token | Today | New | Use |
|---|---|---|---|
| `--bg` | `#0b0f17` | `#0A0E1A` | page ground |
| `--panel` | `#141b27` | `#141A2E` | cards, banners, fields |
| `--panel-glass` | (new) | `rgba(20, 26, 46, 0.85)` | tabs and the planning banner, with `backdrop-filter: blur(8px)` |
| `--border` | `#253044` | `#2A3554` | hairlines |
| `--text` | `#e6ebf3` | `#F4F7FC` | titles and primary text |
| `--muted` | `#8b97ab` | `#9AA7BD` | secondary text |
| `--accent` | `#ffd54a` | `#F5B83D` | active, tonight, selected, focus ring |
| `--accent-ink` | (new) | `#1A1204` | text on an amber fill |
| `--cyan` | (new) | `#6EC8F0` | Moon, inactive gauges and badges |
| `--moon` | `#cfd8e6` | `var(--cyan)` | kept as an alias so the Moon rules need no rename |
| `--danger`, `--ok` | | unchanged | |

The twelve `rgba(255, 213, 74, …)` literals in `styles.css` become tint tokens declared beside
`--accent` in `:root` (`--accent-06`, `--accent-12`, `--accent-18`, `--accent-35`: the accent at
that opacity, written as literal `rgba(245, 184, 61, …)`), so the accent is defined in one
place. Literal tints, not `color-mix()` or relative colour syntax (my call): `docs/INSTALL.md`
promises Chrome/Edge 99+ and Firefox 116+, and `color-mix()` needs Chrome 111, so the browser
floor does not move. Other hard-coded greys move to the tokens where they mean the same thing.

### PR 1: foundation

- The tokens above.
- Header: the logo (`/icon-192.png`, already shipped, drawn at 32 px, brightened and ringed so it reads on the dark header, with empty `alt` beside
  the name), the name in `--text` at weight 700, and the current section marked by a 3 px
  amber bar with a faint amber rise behind the link. `aria-current` as today.
- Buttons, fields, links and focus rings take the tokens. Fields keep the page ground as
  their fill, so they read as wells inside a panel.
- Filter chips (`.chip`): larger hit area, clearer pressed state (amber fill tint, `--text`;
  the weight does not change, so a press never changes a chip's width). They stay separate pills, because on Images and Gallery several can be on at
  once.
- No restructuring: no element is added, removed or reordered except the logo. The header and
  the chip rows grow by a few pixels (logo, 3 px bar, larger chips).

### PR 2: Catalogues

- **Tabs:** glass cards. Name, a "N% complete" badge, a gauge with a soft glow, and the
  "N of M" count on its own line. The selected tab is amber (border, badge, gauge, outer
  glow); every other tab is cyan. The percentage text stays the existing number.
- **Show group:** All / Photographed / Missing become one pill-shaped segmented control,
  because exactly one of the three is on. **Tonight stays a separate toggle** beside it, in the
  same pill style with a moon icon (my call, and a visible difference from the mock-up, which
  drew four segments): today Tonight narrows whichever of the three is chosen
  (`?show=missing&tonight=1`, pinned by tests and SPEC § 5.6), and making it a fourth
  exclusive choice would remove that. Still `aria-pressed` buttons in a labelled group. No
  icons on the three (my call: the words are clear, and icons would be invented).
- **Planning banner:** one glass banner in two zones. Left: "Planning for", a pin, the site
  select, and the time-zone note under it. Right: the Moon glyph (existing `MoonGlyph`, larger,
  with a cyan glow), and the rise/set and next-phase text. (The lit percentage is not
  coloured: the line is one string that tests and the browser suite pin.) The site's zone is
  as wide as what it says and the Moon's takes the rest. All
  existing text, the "more" control and the live regions are kept. The zones stack on a phone.
  Each zone is drawn only when its content exists today (the planning zone needs more than one
  site or a clock note; the Moon zone needs a Moon reading): with one zone the banner is that
  zone at full width, and with neither there is no banner. No text is added (my call).
- **Cards:** a bordered panel with the picture on top and the text below.
  - No photo: a star-chart placeholder (faint rings and cross-hairs) with a drawing for the
    object's type, and the designation over it. Six drawings cover the thirteen types in
    `collections.json`:

    | Drawing | Types |
    |---|---|
    | globular | Globular cluster |
    | open cluster | Open cluster, Star cloud, Asterism |
    | double star | Double star |
    | galaxy | Galaxy |
    | bright nebula | Emission nebula, Reflection nebula, Nebula, Cluster with nebula, Planetary nebula, Supernova remnant |
    | dark nebula | Dark nebula |

    An unknown type gets the rings alone. The drawings are decorative (`aria-hidden`).
  - Photo: the designation is drawn over the picture as well, white with a dark shadow.
    The "N photos" badge stays.
  - "In frame, label off" cards keep their dimmed picture and note.
  - Tonight: amber border and soft glow, the Tonight pill (amber fill), the Moon pill
    (cyan outline).
  - Months: twelve blocks, lit ones filled amber with dark letters, the others muted navy;
    this month keeps its ring. Same `role="img"` label as today.
  - "Never above N° from here": a badge with a warning triangle, amber on a faint amber tint.
    Same words.
  - The altitude-chart button stays top right.
  - **Arc** (owner cards that are up tonight; a PR of its own after the Catalogues one): a
    small strip beside the compass path, in the room that line leaves, so it adds no height
    to the card (the owner's call after seeing a card-wide strip: the card is a quick guide
    and the chart dialog is the drill-down, and a taller card left more empty space on
    cards with nothing tonight). Its width is the night, dusk to dawn. The amber curve is the
    object's window, highest where the object is highest; a cyan dot on the base line is
    now; a white tick across the curve marks the moment the object crosses the meridian, on
    every object that crosses while it is up.
    The drawing has a text equivalent (`role="img"` label and `<title>`). The tick is the true
    crossing time; the label does not say "flip", because the app does not know the mount.
    My calls on the part of the night already gone (today's `SkyWindow` is only what is left of
    tonight):
    - The curve is the object's window over the **whole** night. The part before now is drawn
      dim, the part still to come in amber.
    - The tick is drawn wherever the crossing falls in that whole-night window, dim if it is
      already past. The label says "crossed the meridian at 19:40" or "crosses the meridian at
      22:55"; with no crossing in the window, "does not cross the meridian tonight while it is
      up".
    - The label's times are the card's own words for the window ("now–03:31").
    - Before dusk there is no now dot.
  - **Chart dialog** (same PR as the arc, the owner's ask): the chart says the same things
    the same way. The object's curve is dim and amber inside the window; now is a cyan line
    and dot; the meridian crossing is a dashed line with the word "Meridian" at its foot, and
    the path's line ends "· crosses the meridian at 22:55" ("crossed" once past). The minimum
    is a quiet dashed line with its value, no longer green, and the sky's bands use the
    palette. The chart's spoken name is unchanged: the crossing is read from the line under it.
  - **Chart dialog, second pass** (a PR of its own, from the owner's second mock-up, approved
    2027-01-01): a head (the entry's photo or its star chart as a thumbnail, name, "type ·
    constellation · magnitude", a "Visible tonight" pill), three tiles, the chart, and a foot
    of the short lines (now, compass path, best months) beside Close.
    - Tiles: **Imaging window** (the times, on both clocks for a site on another one, and
      "3h 13m above 30°"; with no window, the reason), **Meridian** ("37° at 4:36 PM" and
      "Crosses the meridian", "Crossed" once past, or the window's peak and "No crossing in tonight’s window"; only beside a window),
      **Moon** (lit, distance, rise or set). The Moon tile reports and does not judge (#458):
      no "Low interference".
    - Chart: a faint fill under the curve inside the window and under the Moon's; dots at the
      window's ends and at the crossing, with their times written beside them where the chart
      is at its own size (left out where its type is enlarged for a small window).
    - A phone held upright has the dialog as a sheet at the foot of the window (a grip at its
      top; a swipe down closes it, as it does the photo's overview), tiles two
      across. One held sideways keeps the two-pane layout of #457 and #498: there the tiles
      and the foot are taken apart into the lines they hold, and the crossing's tile is read
      by a screen reader but not shown.
    - My calls: no second close button in the head (one thing to focus, as today); no
      labels for the sky's bands, the now point or the Moon's rise on the chart (the tiles and
      the foot say them); the transit tile is headed "Meridian", the word the chart uses.
- **Sky maths:** the card is given the night's start and end, the object's window over the
  whole night (not only what is left), and `transit: Date | null`, the upper crossing of the
  meridian inside that whole-night window. `SkyWindow` as the card's text uses it is unchanged. The crossing is not a new
  row of the astropy fixture (my call): it is tested against `horizontal`, which that fixture
  pins, as the instant the object is due south or north and highest, so no fixture is
  regenerated.

### PR 3: photo cards on Images and Gallery

The same card container (bordered panel, picture, text below) and the same type hierarchy:
title in `--text`, details in `--muted`. Status notes on Images (solving, failed, gallery copy)
become small badges in the card's text, with the existing words. Selection (tick box, ticked
outline, the bar) keeps its behaviour and takes amber. No designation overlay: these are
photos with titles, not catalogue entries. The owner reviews the result on :5173 and the
details are settled there.

### PR 4: the rest

Config panels, dialogs, the image page and viewer chrome, login and setup, the AI overview
panel: tokens and containers only. Then `make screenshots` for the README, and SPEC § 5.5,
§ 5.6 and the Images section updated to describe the look where they describe appearance.

## Testing

- Unit: the arc's geometry is a pure function (window, night, transit, now → path, tick,
  dot, label), tested in vitest; the type → drawing table is tested for all thirteen types
  and an unknown one.
- Component tests: the card's labels and badges by role and text, as today.
- `make lint test` on each PR; `make e2e` on each (the parity spec must stay green, which
  shows the export is untouched).
- Each PR is smoke-tested by the owner on :5173 before it is committed, at desktop and phone
  widths.

## Left to the builder

- The exact SVG of the six placeholder drawings and of the arc at its real size.
- Spacing, radii and glow strengths, within the mock-up's feel and the contrast rule.
- Whether a grey in the stylesheet maps to an existing token or stays literal.
