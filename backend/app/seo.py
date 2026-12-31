"""Head tags for the public routes (#187, #302), and an image page's text (#391): what a
crawler or a link-preview bot reads before the SPA runs. Pure builders, plus the three lookups
``spa.py``'s routes call.

This is the one public module that reads annotations and objects, and only for a published
image: the description names the enabled labels as the export prints them, which the public
export already shows. The AI overview (#385) is only ever read here as a signed-out visitor
would get it: the page goes to whoever asks, and to caches and crawlers.
"""

from __future__ import annotations

import html
import json
import logging
from dataclasses import dataclass
from datetime import UTC, datetime

from pydantic import ValidationError

from .addresses import Addresses
from .ai.facts import drawn_facts
from .ai.parse import Block, Span
from .ai.view import OverviewOut, public_overview
from .api.catalogues import find_collection, public_rows
from .api.gallery import address_of, gallery_item, tags_of, visible_image
from .catalog.collections import Collection, collections
from .catalogue_views import photos_of, summary
from .config import Settings
from .db import Database
from .models import ImageRecord
from .public_files import listable
from .render import ALIAS_SEP
from .storage import PREVIEW_MAX_PX, export_exists, fit_within
from .tags import public_title

log = logging.getLogger(__name__)

MAX_NAMES = 8
#: About what a search result shows of a description before it cuts it itself.
MAX_DESCRIPTION = 155
#: How many of the newest gallery rows the gallery page tries for its card image: the first
#: with its files on disk wins, so a render dir emptied by hand does not cost the card.
NEWEST_CANDIDATES = 3
#: How many of the newest pictures the gallery page's own text links to. The sitemap lists
#: every one; this is the page for a reader without the app, and each one costs a file check.
MAX_LISTED = 500
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


@dataclass(frozen=True)
class Moved:
    """The page asked for is at another address (#449): an image's id, or words its title
    no longer gives. ``path`` is where it lives now."""

    path: str


def page_path(
    addresses: Addresses | None, rec: ImageRecord, settings: Settings | None = None
) -> str:
    """The image's page: its address, or the id form for a caller that has none to give
    (which the route sends on to the address). ``settings`` say whether the telescope and the
    site are part of it (#510)."""
    if addresses is None:
        return f"/gallery/{rec.id}"
    return addresses.path(rec.id, rec.title, tags_of(settings, rec).tail)


def shown_title(settings: Settings | None, rec: ImageRecord) -> str:
    """The title a visitor reads (#510): every title on a served page is this one."""
    return public_title(rec.title, tags_of(settings, rec))


def taken_lines(settings: Settings | None, rec: ImageRecord) -> list[str]:
    """What the photo's page says of its telescope and site, as paragraphs: one sentence
    naming whichever the owner shows, then the owner's words about the telescope. Never the
    site's position: that is the viewer's to show on a click, and no crawler's to index."""
    tags = tags_of(settings, rec)
    scope = tags.equipment.name if tags.equipment else None
    site = tags.site.name if tags.site else None
    if scope and site:
        sentence = f"Taken with {scope} at {site}."
    elif scope:
        sentence = f"Taken with {scope}."
    elif site:
        sentence = f"Taken at {site}."
    else:
        return []
    lines = [f"<p>{_esc(sentence)}</p>"]
    if tags.equipment and tags.equipment.description:
        lines.append(f"<p>{_esc(tags.equipment.description)}</p>")
    return lines


@dataclass(frozen=True)
class Head:
    title: str  # unescaped; the shell template escapes it
    tags: str  # head lines, each ending in a newline, every value escaped
    body: str = ""  # the page's text as HTML, every value escaped; the app replaces it


def day_label(iso: str) -> str:
    """The upload day as the cards print it (frontend/src/day.ts): UTC, "22 Sep 2026"."""
    d = datetime.fromisoformat(iso)
    if d.tzinfo is not None:
        d = d.astimezone(UTC)
    return f"{d.day} {MONTHS[d.month - 1]} {d.year}"


def image_description(names: list[str], created_at: str) -> str:
    tail = f"Annotated astrophoto, uploaded {day_label(created_at)}."
    if not names:
        return tail
    shown = ALIAS_SEP.join(names[:MAX_NAMES])
    if len(names) > MAX_NAMES:
        shown += f" and {len(names) - MAX_NAMES} more"
    return f"{shown}. {tail}"


def _plain(spans: list[Span]) -> str:
    """A run of the overview as plain words: no source marks."""
    return "".join(span.text for span in spans if span.cite is None)


def overview_description(blocks: list[Block]) -> str | None:
    """The overview's first paragraph as a description: whole if it fits, else cut at a
    word with an ellipsis. None when it has no paragraph to offer."""
    for block in blocks:
        text = " ".join(_plain(block.spans).split()) if block.type == "paragraph" else ""
        if not text:
            continue
        if len(text) <= MAX_DESCRIPTION:
            return text
        cut = text[:MAX_DESCRIPTION].rsplit(" ", 1)[0].rstrip(" ,;:.-")
        return f"{cut}…"
    return None


def _esc(text: str) -> str:
    return html.escape(text, quote=True)


def _span_html(span: Span) -> str:
    # As the page draws it (OverviewText.tsx): text, the three marks, and https links only.
    out = _esc(span.text)
    href = span.href if span.href and span.href.startswith("https://") else None
    if span.cite is None:
        if span.em:
            out = f"<em>{out}</em>"
        if span.strong:
            out = f"<strong>{out}</strong>"
    if href:
        out = f'<a href="{_esc(href)}" rel="noopener noreferrer">{out}</a>'
    return f"<sup>{out}</sup>" if span.cite is not None else out


def _spans_html(spans: list[Span]) -> str:
    return "".join(_span_html(span) for span in spans)


def overview_html(overview: OverviewOut) -> str:
    """A ready overview as the panel shows it, under its own heading."""
    lines = ["<section>", "<h2>AI overview</h2>"]
    for block in overview.blocks or []:
        if block.type == "heading":
            lines.append(f"<h3>{_spans_html(block.spans)}</h3>")
        elif block.type == "list":
            items = "".join(f"<li>{_spans_html(item)}</li>" for item in block.items)
            lines.append(f"<ul>{items}</ul>")
        else:
            lines.append(f"<p>{_spans_html(block.spans)}</p>")
    sources = [s for s in overview.sources or [] if s.url.startswith("https://")]
    if sources:
        lines.append("<h3>Sources</h3>")
        items = "".join(
            f'<li value="{s.n}"><a href="{_esc(s.url)}" rel="noopener noreferrer">'
            f"{_esc(s.title or s.url)}</a></li>"
            for s in sources
        )
        lines.append(f"<ol>{items}</ol>")
    try:
        written = f", {day_label(overview.written_at)}" if overview.written_at else ""
    except ValueError:  # a day that does not read costs the day, not the page
        written = ""
    lines.append(f"<p>Written by AI{written}. It may contain mistakes.</p>")
    lines.append("</section>")
    return "\n".join(lines)


def image_body(
    rec: ImageRecord,
    picture: str,
    names: list[str],
    overview: OverviewOut | None,
    settings: Settings | None = None,
) -> str:
    """An image page without the app (#391): its title, the annotated preview, the overview
    a visitor may read, and every enabled label. Plain HTML the app replaces when it starts,
    so a visitor sees the viewer and a crawler reads what the viewer would show."""
    w, h = fit_within(rec.width, rec.height, PREVIEW_MAX_PX)
    title = shown_title(settings, rec)
    lines = [
        '<article class="page-text">',
        f"<h1>{_esc(title)}</h1>",
        (
            f'<p><img src="{_esc(picture)}" width="{w}" height="{h}" '
            f'alt="{_esc(title)}, annotated" /></p>'
        ),
        f"<p>Annotated astrophoto, uploaded {day_label(rec.created_at)}.</p>",
        *taken_lines(settings, rec),
    ]
    if overview is not None and overview.state == "ready":
        lines.append(overview_html(overview))
    if names:
        lines.append("<h2>Labelled in this photo</h2>")
        lines.append("<ul>" + "".join(f"<li>{_esc(name)}</li>" for name in names) + "</ul>")
    lines.append('<p><a href="/gallery">Gallery</a></p>')
    lines.append("</article>")
    return "\n".join(lines)


def _meta(attr: str, name: str, value: str) -> str:
    return f'<meta {attr}="{name}" content="{html.escape(value, quote=True)}" />\n'


def _image_tags(base: str, rec: ImageRecord, settings: Settings | None = None) -> str:
    # With the settings, the address is the one the gallery gives: under a watermark it names
    # the stamped copy (#303), so a link-preview service that kept the clean picture by its
    # old address is asked for another.
    w, h = fit_within(rec.width, rec.height, PREVIEW_MAX_PX)
    picture = gallery_item(rec, settings=settings, addresses=None).annotated_preview_url
    return (
        _meta("property", "og:image", base + picture)
        + _meta("property", "og:image:width", str(w))
        + _meta("property", "og:image:height", str(h))
        + _meta("name", "twitter:card", "summary_large_image")
    )


def _common(url: str, kind: str, title: str, description: str, site_title: str) -> str:
    return (
        _meta("name", "description", description)
        + f'<link rel="canonical" href="{html.escape(url, quote=True)}" />\n'
        + _meta("property", "og:type", kind)
        + _meta("property", "og:title", title)
        + _meta("property", "og:description", description)
        + _meta("property", "og:url", url)
        + _meta("property", "og:site_name", site_title)
    )


def structured_data(data: dict[str, object]) -> str:
    """One JSON-LD head line (#391). The JSON is ASCII, and the three characters that could
    end the script element or open markup are written as escapes, which JSON reads back."""
    text = json.dumps(data, ensure_ascii=True, separators=(",", ":"))
    text = text.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    return f'<script type="application/ld+json">{text}</script>\n'


def image_data(
    base: str,
    site_title: str,
    rec: ImageRecord,
    picture: str,
    description: str,
    names: list[str],
    site_description: str = "",
    path: str | None = None,
    title: str | None = None,
) -> dict[str, object]:
    """The photo as schema.org's ImageObject: what the page says in words, for a search
    engine that reads structured data. ``about`` names the labelled objects; the site it is
    part of carries the owner's description of it (#448) when there is one."""
    site: dict[str, object] = {"@type": "WebSite", "name": site_title, "url": f"{base}/gallery"}
    if site_description:
        site["description"] = site_description
    w, h = fit_within(rec.width, rec.height, PREVIEW_MAX_PX)
    data: dict[str, object] = {
        "@context": "https://schema.org",
        "@type": "ImageObject",
        "name": title if title is not None else rec.title,
        "description": description,
        "url": base + (path or f"/gallery/{rec.id}"),
        "contentUrl": base + picture,
        "width": w,
        "height": h,
        "uploadDate": rec.created_at,
        "isPartOf": site,
    }
    if names:
        data["about"] = [{"@type": "Thing", "name": name} for name in names]
    return data


def image_head(
    base: str,
    site_title: str,
    rec: ImageRecord,
    names: list[str],
    settings: Settings | None = None,
    overview: OverviewOut | None = None,
    addresses: Addresses | None = None,
) -> Head:
    """``overview`` is the one a signed-out visitor may read, if any: its opening is the
    description, and its text is in the body. ``addresses`` gives the page's own address
    (#449), which the canonical link, ``og:url`` and the structured data name."""
    path = page_path(addresses, rec, settings)
    title = shown_title(settings, rec)
    url = base + path
    ready = overview if overview is not None and overview.state == "ready" else None
    description = (
        ready is not None and overview_description(ready.blocks or [])
    ) or image_description(names, rec.created_at)
    picture = gallery_item(rec, settings=settings, addresses=None).annotated_preview_url
    tags = (
        _common(url, "article", title, description, site_title)
        + _image_tags(base, rec, settings)
        + structured_data(
            image_data(
                base,
                site_title,
                rec,
                picture,
                description,
                names,
                settings.site_description if settings is not None else "",
                path,
                title,
            )
        )
    )
    return Head(
        title=f"{title} · {site_title}",
        tags=tags,
        body=image_body(rec, picture, names, ready, settings),
    )


def gallery_body(
    site_title: str,
    count_line: str,
    listed: list[ImageRecord],
    site_description: str = "",
    addresses: Addresses | None = None,
    settings: Settings | None = None,
) -> str:
    """The gallery page without the app (#391): the owner's words about the site when there
    are some (#448), how many pictures there are, and a link to every picture a visitor may
    open, newest first, by its title. The app replaces it when it starts."""
    lines = ['<article class="page-text">', f"<h1>{_esc(site_title)}</h1>"]
    if site_description:
        lines.append(f"<p>{_esc(site_description)}</p>")
    lines.append(f"<p>{_esc(count_line)}.</p>")
    if listed:
        items = "".join(
            f'<li><a href="{_esc(page_path(addresses, rec, settings))}">'
            f"{_esc(shown_title(settings, rec))}</a>, "
            f"uploaded {day_label(rec.created_at)}</li>"
            for rec in listed
        )
        lines.append(f"<ul>{items}</ul>")
    lines.append('<p><a href="/catalogues">Catalogues</a></p>')
    lines.append("</article>")
    return "\n".join(lines)


def catalogue_body(
    collection: Collection,
    description: str,
    photos: dict[str, list[ImageRecord]],
    others: list[Collection],
    addresses: Addresses | None = None,
    settings: Settings | None = None,
) -> str:
    """A catalogue page without the app (#391): its photographed entries in catalogue order,
    each a link to the newest picture that has it. The entries still missing are not listed:
    whether a visitor sees those is the owner's choice, and they lead nowhere."""
    lines = ['<article class="page-text">', f"<h1>{_esc(collection.title)} catalogue</h1>"]
    lines.append(f"<p>{_esc(description)}</p>")
    items = []
    for entry in collection.entries:
        recs = photos.get(entry.designation)
        if not recs:
            continue
        name = f" ({_esc(entry.name)})" if entry.name else ""
        items.append(
            f'<li><a href="{_esc(page_path(addresses, recs[0], settings))}">'
            f"{_esc(entry.designation)}</a>{name}, "
            f"in {_esc(shown_title(settings, recs[0]))}</li>"
        )
    if items:
        lines.append("<ul>" + "".join(items) + "</ul>")
    links = " · ".join(
        f'<a href="/catalogues/{_esc(other.key)}">{_esc(other.title)}</a>' for other in others
    )
    lines.append(f'<p>{links} · <a href="/gallery">Gallery</a></p>')
    lines.append("</article>")
    return "\n".join(lines)


def gallery_head(
    base: str,
    site_title: str,
    count: int,
    newest: ImageRecord | None,
    settings: Settings | None = None,
    listed: list[ImageRecord] | None = None,
    addresses: Addresses | None = None,
) -> Head:
    """``listed``: the pictures the page's own text links to, or None for a page that
    carries none (``/``, which is also the sign-in landing). The description a search result
    or a link preview shows is the owner's (#448), or the count while they have written none."""
    if count == 0:
        count_line = "Annotated astrophotos"
    elif count == 1:
        count_line = "1 annotated astrophoto"
    else:
        count_line = f"{count} annotated astrophotos"
    site_description = settings.site_description if settings is not None else ""
    tags = _common(
        f"{base}/gallery", "website", site_title, site_description or count_line, site_title
    )
    if newest is not None:
        tags += _image_tags(base, newest, settings)
    body = (
        ""
        if listed is None
        else gallery_body(site_title, count_line, listed, site_description, addresses, settings)
    )
    return Head(title=site_title, tags=tags, body=body)


def catalogue_head(
    base: str,
    site_title: str,
    collection: Collection,
    photographed: int,
    total: int | None,
    newest: ImageRecord | None,
    settings: Settings | None = None,
    photos: dict[str, list[ImageRecord]] | None = None,
    addresses: Addresses | None = None,
) -> Head:
    """A catalogue page's head (#302). ``total`` is None while the owner hides completion from
    visitors; ``newest`` is the card image, the newest photo a visitor may see. ``photos``:
    the entries a visitor may see photographed, for the page's own text (#391)."""
    name = f"{collection.title} catalogue"
    if photographed == 0:
        description = f"The {collection.title} catalogue in photographs."
    elif total is None:
        noun = "object" if photographed == 1 else "objects"
        description = f"{photographed} {collection.title} {noun} photographed."
    else:
        description = f"{photographed} of {total} {collection.title} objects photographed."
    url = f"{base}/catalogues/{collection.key}"
    tags = _common(url, "website", name, description, site_title)
    if newest is not None:
        tags += _image_tags(base, newest, settings)
    body = (
        ""
        if photos is None
        else catalogue_body(
            collection, description, photos, list(collections().collections), addresses, settings
        )
    )
    return Head(title=f"{name} · {site_title}", tags=tags, body=body)


def gallery_head_for(
    settings: Settings, db: Database, base: str, *, text: bool = False
) -> Head | None:
    """The gallery page's head, or None while the gallery is off. With ``text``, the page's
    own text as well: links to the newest pictures a visitor may open."""
    if not settings.public_gallery_enabled:
        return None
    listed = (
        [rec for rec in db.published_images(limit=MAX_LISTED) if listable(settings, rec)]
        if text
        else None
    )
    newest = None
    for rec in db.published_images(limit=NEWEST_CANDIDATES):
        if listable(settings, rec):
            newest = rec
            break
        if not export_exists(settings, rec):
            log.warning(
                "head tags: skipping published image %s: its export files are missing", rec.id
            )
    return gallery_head(
        base,
        settings.site_title,
        db.count_published_images(),
        newest,
        settings,
        listed,
        Addresses.load(db) if listed else None,
    )


def image_head_for(
    settings: Settings, db: Database, base: str, ref: str, *, slash: bool = False
) -> Head | Moved | None:
    """An image page's head; where it lives when ``ref`` (the last part of the address asked
    for) names a visible image by anything but its current address (#449: its id, an older
    title's words); or None when a visitor may not see the image (the gallery is off, or
    it is unknown, unpublished or without its files: one answer for all, and never a move,
    which would say the image is there)."""
    if not settings.public_gallery_enabled:
        return None
    addresses = Addresses.load(db)
    image_id = addresses.find(ref)
    rec = visible_image(settings, db, image_id) if image_id is not None else None
    if rec is None:
        return None
    path = address_of(addresses, settings, rec)
    # With ``slash`` the address asked for ended in one: another address, even after the
    # current words, so it moves like the rest and only one answers 200.
    if slash or path != f"/gallery/{ref}":
        return Moved(path)
    try:
        # The labels the published picture carries (#391). Where that is not on record (an
        # export from before the list was kept, edited since), the page names none: the
        # owner's edits since the last export are not on the picture, nor a visitor's to read.
        drawn = drawn_facts(db, rec)
        names = [fact.name for fact in drawn] if drawn is not None else []
    except (ValueError, TypeError, ValidationError):  # a corrupt objects row (#187)
        log.error(
            "head tags: image %s has an unreadable objects row; its description names no "
            "labels until the row is repaired",
            rec.id,
        )
        names = []
    return image_head(
        base,
        settings.site_title,
        rec,
        names,
        settings,
        _visitors_overview(settings, db, rec.id),
        addresses,
    )


def _visitors_overview(settings: Settings, db: Database, image_id: str) -> OverviewOut | None:
    """The image's overview as a signed-out visitor gets it, whoever asks for the page: none
    while the feature is off or the owner keeps overviews to themselves."""
    if not settings.ai_overview_on:
        return None
    try:
        return public_overview(db.get_overview(image_id), settings, signed_in=False)
    except ValueError:
        log.exception("head tags: the stored AI overview of %s does not read", image_id)
        return None


def catalogue_head_for(
    settings: Settings, db: Database, base: str, key: str | None = None
) -> Head | None:
    """A catalogue page's head with a visitor's figures, or None while the gallery is off or
    for a key that is no catalogue. Without a key it is the first catalogue's, which is what
    ``/catalogues`` shows; its canonical URL is that catalogue's own page."""
    if not settings.public_gallery_enabled:
        return None
    collection = collections().collections[0] if key is None else find_collection(key)
    if collection is None:
        return None
    rows = public_rows(settings, db, collection)  # newest image first
    photos = photos_of(collection, rows)
    figures = summary(collection, photos, with_total=settings.catalogues_show_completion)
    newest = next((row.image for row in rows if row.designation in photos), None)
    return catalogue_head(
        base,
        settings.site_title,
        collection,
        figures.photographed,
        figures.total,
        newest,
        settings,
        photos,
        Addresses.load(db),
    )
