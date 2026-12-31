# AstroCaption

Self-hosted web app that plate-solves a **finished, colour-graded** astrophoto (JPG, PNG or
TIFF) with nova.astrometry.net and renders clean, legible annotations onto a full-resolution
copy. Your original file is never modified.

[![Latest release](https://img.shields.io/github/v/release/ddovidenko/astrocaption)](https://github.com/ddovidenko/astrocaption/releases/latest)

One Docker container, SQLite, a single owner login, and an optional public gallery. What each
release changed is on the [Releases](https://github.com/ddovidenko/astrocaption/releases) page;
what is planned is in the [issues](https://github.com/ddovidenko/astrocaption/issues).

![The editor: a solved field with its labels, and the object list beside it](docs/screenshots/editor.png)

## What it does

- **Solve.** Upload the image; a copy at most 3000 px wide goes to nova.astrometry.net under your
  own API key. The catalogue objects nova finds (Messier, NGC, IC, Sharpless, Barnard, Caldwell,
  named stars) come back as positions in your image's own pixels.
- **Annotate.** Every object gets a marker and a label, auto-placed to avoid each other and the
  objects. Then it is yours: turn labels on and off, drag them, pin them, change the font, colours,
  halo and sizes for the image or for one label, re-run the placer, undo. Small corrections work by
  touch too: on a phone, fingers zoom and pan, a tap selects a label, and its controls dock under
  the photo.
- **Export.** The server renders the same layout onto a full-resolution copy with Pillow, matching
  the original JPEG's encoding, so the export looks like the browser preview, pixel for pixel
  within a small tolerance that the test suite enforces.
- **Share.** Publish an export to the gallery, a read-only page for visitors. Each photo opens in
  a viewer that zooms down to the export's own pixels, with a switch for the labels and
  Previous/Next between photos (a swipe, on a phone); an optional watermark, in the size and opacity you choose, goes on what visitors see and download. If you allow it, visitors can also zoom and download the
  photo without its labels: a fresh copy of its pixels, never your upload itself.
  The editor, the configuration and unpublished images stay behind the owner login.
- **Credit.** List your telescopes and give each photo its telescope and observing site. If you
  switch it on, visitors see them: "(Telescope @ Site)" after the title and in the photo's
  address, a line under the title with the telescope's description behind a click, and
  search by either name. A site's coordinates are shown only for a site you tick. All of it is
  off until you say so, and your own titles stay as you typed them.
- **Manage.** On the Images page, tick photos (a click anywhere on a card) or select everything a
  search gives, then set their telescope and site, publish or unpublish them in one step; delete
  works on the photos you ticked yourself. Each step counts first and tells you what it will do.
- **Explain (optional).** With your own Claude API key, each published photo gets a short AI-written
  overview of what its labels show, with sources, for visitors to read beside the picture and,
  in the page's own HTML, for search engines. Off by
  default; it costs money on your Anthropic account and has a monthly budget (docs/INSTALL.md).
- **Collect.** The Catalogues page lists every Messier, Caldwell, Sharpless and Barnard entry:
  your photo where a labelled image has it, a gap where none does, and how far along you are.
- **Plan.** Tell it where you observe from (one place or several, each on its own clock; the
  Catalogues page switches between them), how high an object must be and for how long, and
  your Catalogues page marks what qualifies tonight, with its window, its highest point and
  its path across the sky, and shows every entry's good months. It tells you what the Moon is
  doing tonight and flags the targets it is bright and close enough to affect, and leaves
  the call to you. A Tonight filter beside
  Missing gives the list of what you could photograph now and have not; a button on each card
  opens tonight's altitude chart for it. Worked out in your browser; visitors see none of it,
  and your position goes nowhere unless you choose to show a site's coordinates on its photos.

The editor needs a current browser: Chrome, Edge, Firefox or Safari. When it opens it checks that the
browser measures text the way the export does and says so if not (docs/INSTALL.md).

![A published image in the gallery's zoomable viewer, labels on](docs/screenshots/gallery-image.png)

![A published image with its AI overview open beside it](docs/screenshots/ai-overview.png)

![The Catalogues page: Messier entries in order, photographed ones among the gaps, with tonight's opportunities marked](docs/screenshots/catalogues.png)

![Tonight's altitude chart for one catalogue entry](docs/screenshots/altitude-chart.png)

## Run it

You need Docker with the compose plugin and a free [nova.astrometry.net](https://nova.astrometry.net)
account for its API key.

```sh
git clone https://github.com/ddovidenko/astrocaption.git && cd astrocaption
docker compose up -d           # pulls ghcr.io/ddovidenko/astrocaption:latest
```

Open <http://localhost:8080>, choose the owner password and paste the API key on the setup page.
Everything the app stores lives in `./data`; back up that directory and nothing else.

- Install, configuration, reverse proxies, upgrades: [`docs/INSTALL.md`](docs/INSTALL.md)
- Locked out: [`docs/LOCKOUT.md`](docs/LOCKOUT.md)
- Product and technical spec: [`docs/SPEC.md`](docs/SPEC.md); code map: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Questions: [Discussions](https://github.com/ddovidenko/astrocaption/discussions); bugs and solve
  failures: the [issue forms](https://github.com/ddovidenko/astrocaption/issues/new/choose)

## Develop

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/ddovidenko/astrocaption)

`make install && make dev` on a machine with Python 3.13+ and Node 26, or open the repo in a
Codespace, which does the same. `make test`, `make lint` and `make e2e` are the checks CI runs;
`docs/ARCHITECTURE.md` says where things are.

## Licence

MIT. Bundled fonts carry their own open-font licences in `fonts/LICENSES/` (OFL, and the Ubuntu
Font Licence for Ubuntu); the object-name table in `backend/app/catalog/names.json` and the Messier and
Caldwell lists in `collections.json` beside it (and four supplement rows of `objects.json`) are derived
from [OpenNGC](https://github.com/mattiaverga/OpenNGC) under CC BY-SA 4.0 (see
`backend/app/catalog/OPENNGC-LICENSE.md`). The gallery viewer is
[OpenSeadragon](https://openseadragon.github.io) under the BSD 3-Clause licence
(`frontend/public/licenses/openseadragon.txt`, served by the app). Plate solving is a service of
[astrometry.net](https://astrometry.net); every solve uploads a reduced copy of your image to
your nova account.
