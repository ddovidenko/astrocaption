"""The SPA shell's server-filled head: title, tags for the public routes, the sitemap and
robots (SPEC § 5.5, § 8; #187)."""

from __future__ import annotations

import json
import logging
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from xml.etree import ElementTree
from xml.sax.saxutils import escape as xml_escape

import pytest
from fastapi.testclient import TestClient

from app.catalog.collections import collections
from app.config import REPO_ROOT, Settings
from app.db import Database
from app.models import Annotations, ImageRecord, Label, SolveObject, SolveStatus, StyleConfig
from app.seo import (
    MAX_NAMES,
    Head,
    catalogue_head,
    gallery_head,
    image_description,
    image_head,
)
from app.spa import BODY_MARKER, HEAD_MARKER, TITLE_PLACEHOLDER, ShellTemplate
from tests.conftest import login, make_client, make_settings
from tests.test_gallery import exported_image, published_image, set_published

BASE = "https://sky.example.test"

SHELL = (
    "<!doctype html>\n<html>\n  <head>\n"
    '    <meta charset="UTF-8" />\n'
    f"    {TITLE_PLACEHOLDER}\n"
    '    <link rel="icon" href="/favicon.ico" />\n'
    f"    {HEAD_MARKER}\n"
    '  </head>\n  <body><div id="root"><!--app-body--></div></body>\n</html>\n'
)


def messages(caplog: pytest.LogCaptureFixture, logger: str) -> list[str]:
    """What one logger said during the test (the app's own start-up lines are not it)."""
    return [r.message for r in caplog.records if r.name == logger]


def write_shell(tmp_path: Path, text: str = SHELL) -> Path:
    static = tmp_path / "static"
    static.mkdir(parents=True, exist_ok=True)
    (static / "index.html").write_text(text, encoding="utf-8")
    return static


# --- the template ---------------------------------------------------------------------------


def test_template_fills_the_title_and_the_marker_at_the_marker_indent(tmp_path: Path) -> None:
    template = ShellTemplate.load(write_shell(tmp_path))
    assert template is not None
    page = template.render(
        "Sky & Stars", '<meta name="description" content="x" />\n<meta name="b" />\n'
    )
    assert TITLE_PLACEHOLDER not in page and HEAD_MARKER not in page
    assert "<title>Sky &amp; Stars</title>" in page
    assert '\n    <meta name="description" content="x" />\n    <meta name="b" />\n  </head>' in page
    # No tags: the marker's line goes, not just the marker.
    assert "\n    <title>Sky</title>\n" in template.render("Sky")
    assert '<link rel="icon" href="/favicon.ico" />\n  </head>' in template.render("Sky")


def test_template_breaks_head_lines_on_newlines_only(tmp_path: Path) -> None:
    # A title with U+2028 (or NEL, \v, \f) would be split by splitlines(); the character must
    # stay inside its quoted attribute, on one line.
    template = ShellTemplate.load(write_shell(tmp_path))
    assert template is not None
    page = template.render(
        "Sky", '<meta name="description" content="a\u2028b" />\n<meta name="b" />\n'
    )
    assert (
        '\n    <meta name="description" content="a\u2028b" />\n    <meta name="b" />\n  </head>'
        in page
    )


def test_the_built_shell_carries_the_placeholder_and_the_marker() -> None:
    # frontend/index.html and spa.py agree on three literals; Vite copies them into the build.
    template = ShellTemplate.load(REPO_ROOT / "frontend")
    assert template is not None
    page = template.render("Sky", '<meta name="x" />\n', "<article>text</article>")
    assert "<title>Sky</title>" in page and '<meta name="x" />' in page
    assert '<div id="root"><article>text</article></div>' in page
    assert TITLE_PLACEHOLDER not in page and HEAD_MARKER not in page and BODY_MARKER not in page
    # A page with no text of its own leaves the root empty for the app.
    assert '<div id="root"></div>' in template.render("Sky")


def test_template_without_the_markers_is_served_verbatim_with_a_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # A hand-edited or misbuilt shell must not fail the start, but the owner has to be told
    # that pages go out without the site title or any tag.
    with caplog.at_level(logging.WARNING, logger="app.spa"):
        template = ShellTemplate.load(write_shell(tmp_path, "<html>spa</html>"))
    assert template is not None
    assert template.render("Sky", "<meta />") == "<html>spa</html>"
    assert messages(caplog, "app.spa") == [
        (
            f"spa shell: index.html lacks {TITLE_PLACEHOLDER} or {HEAD_MARKER}; pages go out "
            "without the site title or head tags"
        )
    ]


def test_template_is_none_without_a_built_shell(tmp_path: Path) -> None:
    assert ShellTemplate.load(tmp_path / "nope") is None


# --- the tag builders -----------------------------------------------------------------------

_REC = ImageRecord(
    id="img1",
    created_at="2026-09-22T10:00:00+00:00",
    updated_at="2026-09-22T10:00:00+00:00",
    title="Orion Field",
    original_name="orion.jpg",
    original_path="uploads/img1/original.jpg",
    preview_path="uploads/img1/preview.jpg",
    thumb_path="uploads/img1/thumb.jpg",
    width=6000,
    height=4000,
    solve_status=SolveStatus.SOLVED,
    published=True,
    exported_at="2026-10-01T12:00:00+00:00",
)


def _rec(**over: object) -> ImageRecord:
    return _REC.model_copy(update=over)


def _obj(id_: int, *names: str) -> SolveObject:
    return SolveObject(id=id_, catalog_names=list(names), type="ngc", x=1.0, y=1.0)


def _ann(*labels: Label) -> Annotations:
    return Annotations(image_id="img1", style=StyleConfig(), labels=list(labels))


def test_image_description_caps_the_names() -> None:
    assert image_description([], "2026-09-22T10:00:00Z") == (
        "Annotated astrophoto, uploaded 22 Sep 2026."
    )
    assert image_description(["M 42", "NGC 1977"], "2026-09-22T10:00:00Z") == (
        "M 42 · NGC 1977. Annotated astrophoto, uploaded 22 Sep 2026."
    )
    names = [f"N {i}" for i in range(MAX_NAMES + 3)]
    text = image_description(names, "2026-09-22T10:00:00Z")
    assert text.startswith(" · ".join(names[:MAX_NAMES]) + " and 3 more. ")


def test_image_head_is_pinned() -> None:
    head = image_head(BASE, "Sky", _rec(), ["M 42", "NGC 1977"])
    assert head == Head(
        title="Orion Field · Sky",
        tags=(
            '<meta name="description" content="M 42 · NGC 1977. Annotated astrophoto, uploaded 22 Sep 2026." />\n'
            '<link rel="canonical" href="https://sky.example.test/gallery/img1" />\n'
            '<meta property="og:type" content="article" />\n'
            '<meta property="og:title" content="Orion Field" />\n'
            '<meta property="og:description" content="M 42 · NGC 1977. Annotated astrophoto, uploaded 22 Sep 2026." />\n'
            '<meta property="og:url" content="https://sky.example.test/gallery/img1" />\n'
            '<meta property="og:site_name" content="Sky" />\n'
            '<meta property="og:image" content="https://sky.example.test/api/gallery/img1/files/annotated-preview?v=2026-10-01T12%3A00%3A00%2B00%3A00" />\n'
            '<meta property="og:image:width" content="2048" />\n'
            '<meta property="og:image:height" content="1365" />\n'
            '<meta name="twitter:card" content="summary_large_image" />\n'
            '<script type="application/ld+json">{"@context":"https://schema.org","@type":"ImageObject",'
            '"name":"Orion Field",'
            '"description":"M 42 \\u00b7 NGC 1977. Annotated astrophoto, uploaded 22 Sep 2026.",'
            '"url":"https://sky.example.test/gallery/img1",'
            '"contentUrl":"https://sky.example.test/api/gallery/img1/files/annotated-preview?v=2026-10-01T12%3A00%3A00%2B00%3A00",'
            '"width":2048,"height":1365,"uploadDate":"2026-09-22T10:00:00+00:00",'
            '"isPartOf":{"@type":"WebSite","name":"Sky","url":"https://sky.example.test/gallery"},'
            '"about":[{"@type":"Thing","name":"M 42"},{"@type":"Thing","name":"NGC 1977"}]}</script>\n'
        ),
        body=(
            '<article class="page-text">\n'
            "<h1>Orion Field</h1>\n"
            '<p><img src="/api/gallery/img1/files/annotated-preview?v=2026-10-01T12%3A00%3A00%2B00%3A00" width="2048" height="1365" alt="Orion Field, annotated" /></p>\n'
            "<p>Annotated astrophoto, uploaded 22 Sep 2026.</p>\n"
            "<h2>Labelled in this photo</h2>\n"
            "<ul><li>M 42</li><li>NGC 1977</li></ul>\n"
            '<p><a href="/gallery">Gallery</a></p>\n'
            "</article>"
        ),
    )


def test_image_body_escapes_the_owner_text_and_lists_no_labels_when_there_are_none() -> None:
    body = image_head(BASE, "Sky", _rec(title='M<42> & "friends"'), ["<b>"]).body
    assert "<h1>M&lt;42&gt; &amp; &quot;friends&quot;</h1>" in body
    assert 'alt="M&lt;42&gt; &amp; &quot;friends&quot;, annotated"' in body
    assert "<li>&lt;b&gt;</li>" in body and "<b>" not in body
    assert "Labelled in this photo" not in image_head(BASE, "Sky", _rec(), []).body


def test_structured_data_cannot_end_its_script_or_open_markup() -> None:
    head = image_head(BASE, 'A "Sky" & <more>', _rec(title="</script><b>M 42</b> & co"), ["<i>"])
    line = next(ln for ln in head.tags.split("\n") if ln.startswith("<script"))
    inner = line.removeprefix('<script type="application/ld+json">').removesuffix("</script>")
    assert "<" not in inner and ">" not in inner and "&" not in inner
    data = json.loads(inner)
    assert data["name"] == "</script><b>M 42</b> & co"
    assert data["isPartOf"]["name"] == 'A "Sky" & <more>'
    assert data["about"] == [{"@type": "Thing", "name": "<i>"}]
    # No labels, no `about`.
    bare = image_head(BASE, "Sky", _rec(), []).tags
    assert '"about"' not in bare


def test_image_head_escapes_the_owner_text() -> None:
    head = image_head(BASE, 'A "Sky" & <more>', _rec(title='M<42> & "friends"'), ["<b>"])
    assert head.title == 'M<42> & "friends" · A "Sky" & <more>'  # the template escapes the title
    assert (
        '<meta property="og:title" content="M&lt;42&gt; &amp; &quot;friends&quot;" />' in head.tags
    )
    assert (
        '<meta property="og:site_name" content="A &quot;Sky&quot; &amp; &lt;more&gt;" />'
        in head.tags
    )
    assert "&lt;b&gt;. Annotated" in head.tags
    assert "<b>" not in head.tags


def test_the_list_pages_escape_titles_in_their_text() -> None:
    rec = _rec(title='<b>"M 42"</b> & co')
    body = gallery_head(BASE, "A <Sky>", 1, rec, None, [rec]).body
    assert "<h1>A &lt;Sky&gt;</h1>" in body
    assert '<a href="/gallery/img1">&lt;b&gt;&quot;M 42&quot;&lt;/b&gt; &amp; co</a>' in body
    assert gallery_head(BASE, "Sky", 0, None).body == ""  # no text asked for
    assert "<ul>" not in gallery_head(BASE, "Sky", 0, None, None, []).body
    messier = collections().collections[0]
    page = catalogue_head(BASE, "Sky", messier, 1, 110, rec, None, {"M 42": [rec]}).body
    assert "in &lt;b&gt;&quot;M 42&quot;&lt;/b&gt; &amp; co</li>" in page and "<b>" not in page
    assert catalogue_head(BASE, "Sky", messier, 1, 110, rec).body == ""


def test_gallery_head_counts_and_shows_the_newest() -> None:
    none = gallery_head(BASE, "Sky", 0, None)
    assert none.title == "Sky"
    assert '<meta name="description" content="Annotated astrophotos" />' in none.tags
    assert "og:image" not in none.tags and "twitter:card" not in none.tags
    assert '<link rel="canonical" href="https://sky.example.test/gallery" />' in none.tags
    assert '<meta property="og:type" content="website" />' in none.tags
    one = gallery_head(BASE, "Sky", 1, _rec())
    assert '<meta name="description" content="1 annotated astrophoto" />' in one.tags
    assert "og:image" in one.tags  # the image tags' shape is pinned by test_image_head_is_pinned
    many = gallery_head(BASE, "Sky", 12, _rec())
    assert '<meta name="description" content="12 annotated astrophotos" />' in many.tags


def test_catalogue_head_is_pinned() -> None:
    messier = collections().collections[0]
    head = catalogue_head(BASE, "Sky", messier, 41, 110, None)
    assert head.title == "Messier catalogue · Sky"
    assert head.tags == (
        '<meta name="description" content="41 of 110 Messier objects photographed." />\n'
        '<link rel="canonical" href="https://sky.example.test/catalogues/messier" />\n'
        '<meta property="og:type" content="website" />\n'
        '<meta property="og:title" content="Messier catalogue" />\n'
        '<meta property="og:description" content="41 of 110 Messier objects photographed." />\n'
        '<meta property="og:url" content="https://sky.example.test/catalogues/messier" />\n'
        '<meta property="og:site_name" content="Sky" />\n'
    )
    hidden = catalogue_head(BASE, "Sky", messier, 41, None, _rec())
    assert '<meta name="description" content="41 Messier objects photographed." />' in hidden.tags
    assert "og:image" in hidden.tags  # the image tags' shape is pinned by test_image_head_is_pinned
    one = catalogue_head(BASE, "Sky", messier, 1, None, None)
    assert '<meta name="description" content="1 Messier object photographed." />' in one.tags
    for total in (110, None):
        none = catalogue_head(BASE, "Sky", messier, 0, total, None)
        assert (
            '<meta name="description" content="The Messier catalogue in photographs." />'
            in none.tags
        )
    escaped = catalogue_head(BASE, 'A "Sky" & <more>', messier, 1, 110, None)
    assert escaped.title == 'Messier catalogue · A "Sky" & <more>'  # the template escapes it
    assert 'content="A &quot;Sky&quot; &amp; &lt;more&gt;"' in escaped.tags


# --- the routes -----------------------------------------------------------------------------


@contextmanager
def shell_client(
    tmp_path: Path, fake_solver: Any, **overrides: Any
) -> Iterator[tuple[TestClient, Settings]]:
    """A logged-in owner on an app with a built shell stub (the public routes ignore the cookie)."""
    settings = make_settings(tmp_path, static_dir=write_shell(tmp_path), **overrides)
    with make_client(settings, lambda: fake_solver) as client:
        login(client)
        yield client, settings


def address(image: dict[str, Any]) -> str:
    """Where a published image titled "Orion Field" lives (#449)."""
    return f"/gallery/orion-field-{image['id'][:8]}"


def head_of(text: str) -> str:
    return text[text.index("<head>") : text.index("</head>")]


def assert_plain_shell(resp: Any, status: int) -> None:
    assert resp.status_code == status, resp.request.url
    assert "<title>Test Site</title>" in resp.text and "og:" not in resp.text, resp.request.url


def test_image_page_carries_its_tags_and_the_gallery_lists_it(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any
) -> None:
    with shell_client(tmp_path, fake_solver) as (client, _):
        image = published_image(client, sample_jpeg)
        resp = client.get(f"/gallery/{image['id']}")
        assert resp.status_code == 200
        head = head_of(resp.text)
        assert "<title>Orion Field · Test Site</title>" in head
        assert f'<link rel="canonical" href="http://testserver{address(image)}" />' in head
        assert '<meta name="description" content="' in head and "M 42" in head
        assert (
            f'content="http://testserver/api/gallery/{image["id"]}/files/annotated-preview?v='
            in head
        )
        assert TITLE_PLACEHOLDER not in head and HEAD_MARKER not in head
        # The page's own text, for a reader without the app (#391); no overview here.
        assert '<div id="root"><article class="page-text">\n<h1>Orion Field</h1>' in resp.text
        assert "<li>M 42</li>" in resp.text and "AI overview" not in resp.text
        assert BODY_MARKER not in resp.text
        # The viewer's links carry the list's filter (#303); the page is one page whatever
        # list led to it.
        filtered = client.get(f"/gallery/{image['id']}", params={"q": "orion", "kind": "nebula"})
        assert head_of(filtered.text) == head

        for path in ("/", "/gallery"):
            resp = client.get(path)
            assert resp.status_code == 200, path
            head = head_of(resp.text)
            assert "<title>Test Site</title>" in head
            assert '<meta name="description" content="1 annotated astrophoto" />' in head
            assert '<link rel="canonical" href="http://testserver/gallery" />' in head
            assert f"/api/gallery/{image['id']}/files/annotated-preview?v=" in head
        # The gallery page links to the picture in its own text (#391); `/`, which is also
        # the sign-in landing, carries none.
        listing = client.get("/gallery").text
        assert '<div id="root"><article class="page-text">\n<h1>Test Site</h1>' in listing
        assert "<p>1 annotated astrophoto.</p>" in listing
        assert f'<li><a href="{address(image)}">Orion Field</a>, uploaded ' in listing
        assert '<a href="/catalogues">Catalogues</a>' in listing
        assert '<div id="root"></div>' in client.get("/").text
        # A picture that is not published is not linked to.
        hidden = exported_image(client, sample_jpeg)
        assert hidden["id"] not in client.get("/gallery").text


def test_catalogue_pages_carry_a_visitors_figures_and_newest_photo(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any
) -> None:
    with shell_client(tmp_path, fake_solver) as (client, _):
        image = published_image(client, sample_jpeg)
        exported_image(client, sample_jpeg)  # unpublished: not counted, never the card image
        n = client.get("/api/gallery/catalogues/messier").json()["photographed"]
        assert n >= 1
        for path in ("/catalogues", "/catalogues/messier", "/catalogues/messier?show=missing"):
            resp = client.get(path)
            assert resp.status_code == 200, path
            head = head_of(resp.text)
            assert "<title>Messier catalogue · Test Site</title>" in head, path
            assert (
                f'<meta name="description" content="{n} of 110 Messier objects photographed." />'
                in head
            ), path
            assert '<link rel="canonical" href="http://testserver/catalogues/messier" />' in head
            assert f"/api/gallery/{image['id']}/files/annotated-preview?v=" in head, path
            assert HEAD_MARKER not in head
        # The page's own text (#391): the photographed entries, each a link to its newest
        # picture, and the way to the other catalogues. Never the unpublished picture.
        page = client.get("/catalogues/messier").text
        assert '<div id="root"><article class="page-text">\n<h1>Messier catalogue</h1>' in page
        assert f"<p>{n} of 110 Messier objects photographed.</p>" in page
        assert (
            f'<li><a href="{address(image)}">M 42</a> (Orion Nebula), in Orion Field</li>' in page
        )
        assert page.count("<li>") == n
        assert (
            '<a href="/catalogues/caldwell">Caldwell</a>' in page
            and '<a href="/gallery">Gallery</a>' in page
        )
        assert page.count('"/gallery/') == page.count(f'"{address(image)}"')
        bare = client.get("/catalogues/caldwell").text
        assert "<h1>Caldwell catalogue</h1>" in bare and "<li>" not in bare
        empty = head_of(client.get("/catalogues/caldwell").text)
        assert "<title>Caldwell catalogue · Test Site</title>" in empty
        assert "The Caldwell catalogue in photographs." in empty and "og:image" not in empty
        set_published(client, image["id"], False)
        unpublished = head_of(client.get("/catalogues/messier").text)
        assert "The Messier catalogue in photographs." in unpublished
        assert "og:image" not in unpublished


def test_a_catalogue_page_hides_the_total_with_completion_and_skips_missing_exports(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any
) -> None:
    with shell_client(tmp_path, fake_solver, catalogues_show_completion=False) as (
        client,
        settings,
    ):
        image = published_image(client, sample_jpeg)
        n = client.get("/api/gallery/catalogues/messier").json()["photographed"]
        head = head_of(client.get("/catalogues/messier").text)
        assert f'content="{n} Messier objects photographed." />' in head and " of 110" not in head
        (settings.renders_dir / image["id"] / "annotated_preview.jpg").unlink()
        gone = head_of(client.get("/catalogues/messier").text)
        assert "The Messier catalogue in photographs." in gone and "og:image" not in gone


def test_catalogue_pages_are_404_shells_for_an_unknown_key_or_with_the_gallery_off(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any
) -> None:
    with shell_client(tmp_path, fake_solver) as (client, _):
        assert_plain_shell(client.get("/catalogues/nope"), 404)
        # Not catalogue pages: the shell, 200, no tags.
        for path in ("/catalogues/", "/catalogues/messier/x"):
            assert_plain_shell(client.get(path), 200)
    with shell_client(tmp_path, fake_solver, public_gallery_enabled=False) as (client, _):
        published_image(client, sample_jpeg)
        for path in ("/catalogues", "/catalogues/messier"):
            assert_plain_shell(client.get(path), 404)


def test_filtered_and_paged_gallery_urls_point_at_the_plain_gallery(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any
) -> None:
    with shell_client(tmp_path, fake_solver) as (client, _):
        image = published_image(client, sample_jpeg)
        for url in (
            "/gallery?q=orion",
            "/gallery?kind=nebula&since=2026-01-01",
            f"/gallery?before={image['id']}",
        ):
            head = head_of(client.get(url).text)
            assert '<link rel="canonical" href="http://testserver/gallery" />' in head, url
            assert "noindex" not in head


def test_misses_are_the_plain_shell_with_404(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any, caplog: pytest.LogCaptureFixture
) -> None:
    with shell_client(tmp_path, fake_solver) as (client, settings):
        unpublished = exported_image(client, sample_jpeg)
        published = published_image(client, sample_jpeg)
        gone = published_image(client, sample_jpeg)
        (settings.renders_dir / gone["id"] / "annotated_preview.jpg").unlink()
        plain = client.get("/config").text  # an owner route: the shell with the site title only
        assert "<title>Test Site</title>" in plain and "og:" not in plain
        for path in (f"/gallery/{unpublished['id']}", "/gallery/nope", f"/gallery/{gone['id']}"):
            resp = client.get(path)
            assert resp.status_code == 404, path
            assert resp.text == plain, path
        # Not image pages: the shell, 200, no tags (the SPA shows its own route).
        # (A photo's address with a slash after it is not one of them: it moves, #449.)
        for path in ("/gallery/", f"/gallery/{published['id']}/x"):
            assert_plain_shell(client.get(path), 200)
        # The gallery's card image skips the row without files and says so, as the list does;
        # the count is the gallery's row count (a hand-emptied render dir is the owner's to fix).
        with caplog.at_level(logging.WARNING, logger="app.seo"):
            gallery = head_of(client.get("/gallery").text)
        assert '<meta name="description" content="2 annotated astrophotos" />' in gallery
        assert f"/api/gallery/{published['id']}/files/annotated-preview?v=" in gallery
        assert messages(caplog, "app.seo") == [
            f"head tags: skipping published image {gone['id']}: its export files are missing"
        ]


def test_gallery_routes_are_404_shells_when_the_gallery_is_off(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any
) -> None:
    with shell_client(tmp_path, fake_solver, public_gallery_enabled=False) as (client, _):
        image = published_image(client, sample_jpeg)
        for path in ("/gallery", f"/gallery/{image['id']}"):
            assert_plain_shell(client.get(path), 404)
        # The root is also the sign-in landing and the owner's own page: an uptime monitor
        # pointed at it must not read "gallery off" as "site down".
        assert_plain_shell(client.get("/"), 200)


def test_absolute_urls_follow_the_proxy_scheme_only_when_trusted(
    tmp_path: Path, fake_solver: Any
) -> None:
    https = {"X-Forwarded-Proto": "https"}
    with shell_client(tmp_path, fake_solver) as (client, _):
        head = head_of(client.get("/gallery", headers=https).text)
        assert '<link rel="canonical" href="http://testserver/gallery" />' in head
    with shell_client(tmp_path / "proxied", fake_solver, trust_proxy=True) as (client, _):
        head = head_of(client.get("/gallery", headers=https).text)
        assert '<link rel="canonical" href="https://testserver/gallery" />' in head


def test_the_page_names_only_what_the_published_export_carries(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any
) -> None:
    with shell_client(tmp_path, fake_solver) as (client, settings):
        image = published_image(client, sample_jpeg)

        def page() -> Any:
            return client.get(f"/gallery/{image['id']}")

        db = Database(settings.db_path)
        # The export's own label list is on record (schema 12): a broken objects row costs
        # the page nothing.
        with db.connect() as conn:  # autocommit connection
            conn.execute(
                "UPDATE objects SET catalog_names = 'not json' WHERE image_id = ?", (image["id"],)
            )
        resp = page()
        assert resp.status_code == 200 and "M 42" in head_of(resp.text)
        assert "<li>M 42</li>" in resp.text


def test_an_export_without_its_label_list_names_labels_only_while_nothing_was_edited_since(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any
) -> None:
    with shell_client(tmp_path, fake_solver) as (client, settings):
        image = published_image(client, sample_jpeg)

        def page() -> str:
            return str(client.get(f"/gallery/{image['id']}").text)

        # An export from before the list was kept: read from the document while it is still
        # the one that was exported.
        with Database(settings.db_path).connect() as conn:
            conn.execute(
                "UPDATE images SET exported_labels_json = NULL WHERE id = ?", (image["id"],)
            )
        assert "<li>M 42</li>" in page()
        # The owner renames a label and does not export again: neither the new text nor any
        # other label of the edited document reaches a visitor.
        ann = client.get(f"/api/images/{image['id']}/annotations").json()
        ann["labels"][0]["enabled"] = True
        ann["labels"][0]["text_override"] = "Not yet published"
        assert client.put(f"/api/images/{image['id']}/annotations", json=ann).status_code == 200
        text = page()
        assert "Not yet published" not in text and "Labelled in this photo" not in text
        assert '<meta name="description" content="Annotated astrophoto, uploaded ' in text
        assert "og:image" in text


def test_the_shell_is_served_when_the_database_cannot_be_read(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any, caplog: pytest.LogCaptureFixture
) -> None:
    # Before #187 the shell never touched the database; the root is the sign-in page too, so a
    # database fault must still serve it (the app then shows the API's own error).
    with shell_client(tmp_path, fake_solver) as (client, settings):
        published_image(client, sample_jpeg)
        with Database(settings.db_path).connect() as conn:  # autocommit connection
            conn.execute("ALTER TABLE images RENAME TO images_gone")
        with caplog.at_level(logging.ERROR, logger="app.spa"):
            resp = client.get("/")
        assert_plain_shell(resp, 200)
        assert messages(caplog, "app.spa") == [
            "spa shell: head tags for '/' unavailable; serving the plain shell"
        ]
        (record,) = [r for r in caplog.records if r.name == "app.spa"]
        assert record.exc_info is not None  # the traceback goes to the log


def test_a_missing_hashed_asset_is_a_404_not_the_shell(tmp_path: Path, fake_solver: Any) -> None:
    # After a redeploy an old bundle asks for a hash that no longer exists; answering with the
    # HTML shell gives a blank page and a 200 in the log.
    with shell_client(tmp_path, fake_solver) as (client, _):
        assert client.get("/assets/index-OLDHASH.js").status_code == 404


def test_head_answers_like_get_without_a_body(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any
) -> None:
    # FastAPI does not add HEAD to a GET route; a link checker or a crawler probing with HEAD
    # got 405 on every public route (#233). Pages, misses, the text routes and static files.
    with shell_client(tmp_path, fake_solver) as (client, settings):
        image = published_image(client, sample_jpeg)
        (settings.static_dir / "favicon.ico").write_bytes(b"\0" * 16)
        for path in (
            "/",
            "/gallery",
            f"/gallery/{image['id']}",
            "/gallery/nope",
            "/catalogues",
            "/catalogues/messier",
            "/catalogues/nope",
            "/login",
            "/sitemap.xml",
            "/robots.txt",
            "/favicon.ico",
            "/assets/index-OLDHASH.js",
            # The public API too: robots.txt invites crawlers in, and a link-preview bot may probe
            # the og:image URL with HEAD before fetching it.
            "/api/health",
            "/api/gallery",
            f"/api/gallery/{image['id']}",
            f"/api/gallery/{image['id']}/files/annotated-preview",
        ):
            get, head = client.get(path), client.head(path)
            assert head.status_code == get.status_code, path
            assert head.headers.get("content-type") == get.headers.get("content-type"), path
            assert head.content == b"", path


def test_index_html_redirects_to_the_filled_root(tmp_path: Path, fake_solver: Any) -> None:
    # The built file served raw carries the placeholder title and no head tags: a crawler that
    # follows /index.html would index a thin duplicate of / (#233).
    with shell_client(tmp_path, fake_solver) as (client, _):
        resp = client.get("/index.html?x=1", follow_redirects=False)
        assert resp.status_code == 301
        assert resp.headers["location"] == "/"
        followed = client.get("/index.html")
        assert followed.status_code == 200 and followed.url == "http://testserver/"
        assert TITLE_PLACEHOLDER not in followed.text
        assert '<link rel="canonical" href="http://testserver/gallery" />' in head_of(followed.text)


def test_the_bare_api_path_is_a_404_not_the_shell(tmp_path: Path, fake_solver: Any) -> None:
    with shell_client(tmp_path, fake_solver) as (client, _):
        for path in ("/api", "/api/", "/api/nope"):
            assert client.get(path).status_code == 404, path


# --- sitemap and robots ---------------------------------------------------------------------


def test_sitemap_lists_the_gallery_and_every_published_image_newest_first(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any, caplog: pytest.LogCaptureFixture
) -> None:
    with shell_client(tmp_path, fake_solver) as (client, settings):
        exported_image(client, sample_jpeg)  # unpublished: absent
        first = published_image(client, sample_jpeg)
        second = published_image(client, sample_jpeg)
        gone = published_image(client, sample_jpeg)
        (settings.renders_dir / gone["id"] / "annotated.jpg").unlink()

        def picture(image: dict[str, Any]) -> str:
            # Each page's picture, for image search (#391): the address the gallery gives it.
            item = client.get(f"/api/gallery/{image['id']}").json()
            return xml_escape("http://testserver" + item["annotated_preview_url"])

        with caplog.at_level(logging.WARNING, logger="app.api.gallery"):
            resp = client.get("/sitemap.xml")
        assert resp.status_code == 200
        ElementTree.fromstring(resp.text)  # well-formed, namespace and all
        assert resp.headers["content-type"].startswith("application/xml")
        assert resp.headers["cache-control"] == "public, no-cache"
        assert resp.text == (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"'
            ' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n'
            "  <url><loc>http://testserver/gallery</loc></url>\n"
            "  <url><loc>http://testserver/catalogues/messier</loc></url>\n"
            "  <url><loc>http://testserver/catalogues/caldwell</loc></url>\n"
            "  <url><loc>http://testserver/catalogues/sharpless</loc></url>\n"
            "  <url><loc>http://testserver/catalogues/barnard</loc></url>\n"
            f"  <url><loc>http://testserver{address(second)}</loc>"
            f"<lastmod>{second['exported_at']}</lastmod>"
            f"<image:image><image:loc>{picture(second)}</image:loc></image:image></url>\n"
            f"  <url><loc>http://testserver{address(first)}</loc>"
            f"<lastmod>{first['exported_at']}</lastmod>"
            f"<image:image><image:loc>{picture(first)}</image:loc></image:image></url>\n"
            "</urlset>\n"
        )
        assert messages(caplog, "app.api.gallery") == [
            f"sitemap: skipping published image {gone['id']}: its export files are missing"
        ]

        set_published(client, second["id"], False)
        assert address(second) not in client.get("/sitemap.xml").text


def test_sitemap_is_empty_when_the_gallery_is_off(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any
) -> None:
    with shell_client(tmp_path, fake_solver, public_gallery_enabled=False) as (client, _):
        published_image(client, sample_jpeg)
        resp = client.get("/sitemap.xml")
        assert resp.status_code == 200
        assert "<loc>" not in resp.text and "<urlset" in resp.text


def test_robots_names_the_sitemap_and_keeps_crawlers_out_of_the_owner_routes(
    tmp_path: Path, fake_solver: Any
) -> None:
    with shell_client(tmp_path, fake_solver, trust_proxy=True) as (client, _):
        resp = client.get("/robots.txt", headers={"X-Forwarded-Proto": "https"})
        assert resp.status_code == 200
        assert resp.headers["content-type"].startswith("text/plain")
        assert resp.text == (  # pinned; the rationale for each line sits beside ROBOTS
            "User-agent: *\nAllow: /api/gallery\nAllow: /api/health\nDisallow: /api/\n"
            "Disallow: /login\nDisallow: /setup\nDisallow: /config\nDisallow: /images/\n"
            "Sitemap: https://testserver/sitemap.xml\n"
        )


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
        # The list is asked for without a slash after "gallery" (#448): a rule ending in one
        # refused it to Google's renderer, and the page it drew said "Request failed".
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


# --- the site description (#448) --------------------------------------------------------------


def test_the_site_description_is_the_gallery_description_and_opens_its_text(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any
) -> None:
    words = 'Photos "of" <the> sky & more</script>'
    escaped = "Photos &quot;of&quot; &lt;the&gt; sky &amp; more&lt;/script&gt;"
    with shell_client(tmp_path, fake_solver, site_description=words) as (client, _):
        image = published_image(client, sample_jpeg)
        for path in ("/", "/gallery"):
            head = head_of(client.get(path).text)
            assert f'<meta name="description" content="{escaped}" />' in head, path
            assert f'<meta property="og:description" content="{escaped}" />' in head, path
            assert "annotated astrophoto" not in head, path
        # The page's own text: the owner's words first, then the count as before.
        text = client.get("/gallery").text
        assert f"<h1>Test Site</h1>\n<p>{escaped}</p>\n<p>1 annotated astrophoto.</p>" in text
        assert words not in text
        # A photo's structured data names the site it is part of in the same words; no
        # character of them can end the script element.
        page = client.get(f"/gallery/{image['id']}").text
        line = page[page.index('<script type="application/ld+json">') :]
        line = line[len('<script type="application/ld+json">') : line.index("</script>")]
        assert "<" not in line
        assert json.loads(line)["isPartOf"] == {
            "@type": "WebSite",
            "name": "Test Site",
            "url": "http://testserver/gallery",
            "description": words,
        }


def test_without_a_site_description_the_gallery_says_what_it_did(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any
) -> None:
    with shell_client(tmp_path, fake_solver) as (client, _):
        image = published_image(client, sample_jpeg)
        text = client.get("/gallery").text
        assert '<meta name="description" content="1 annotated astrophoto" />' in text
        assert "<h1>Test Site</h1>\n<p>1 annotated astrophoto.</p>\n<ul>" in text
        page = client.get(f"/gallery/{image['id']}").text
        assert (
            '"isPartOf":{"@type":"WebSite","name":"Test Site","url":"http://testserver/gallery"}'
            in page
        )


# --- readable addresses (#449) ----------------------------------------------------------------


def rename(client: TestClient, image_id: str, title: str) -> None:
    resp = client.put(f"/api/images/{image_id}/title", json={"title": title})
    assert resp.status_code == 200, resp.text


def test_a_photo_page_lives_at_its_address_and_every_other_form_moves_there(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any
) -> None:
    with shell_client(tmp_path, fake_solver) as (client, _):
        x = published_image(client, sample_jpeg)["id"]
        rename(client, x, "Orion Field")
        path = f"/gallery/orion-field-{x[:8]}"
        resp = client.get(path, follow_redirects=False)
        assert resp.status_code == 200
        head = head_of(resp.text)
        assert f'<link rel="canonical" href="http://testserver{path}" />' in head
        assert f'<meta property="og:url" content="http://testserver{path}" />' in head
        assert f'"url":"http://testserver{path}"' in head  # the JSON-LD line
        # The address from before, other words, another case: one move, to the one address.
        for old in (
            f"/gallery/{x}",
            f"/gallery/other-words-{x[:8]}",
            path.upper().replace("/GALLERY", "/gallery"),
        ):
            for method in (client.get, client.head):
                moved = method(old, follow_redirects=False)
                assert moved.status_code == 301, old
                assert moved.headers["location"] == path, old
                assert moved.headers["cache-control"] == "public, no-cache", old
        # The list's filter travels with it: Previous and Next keep walking the same list.
        moved = client.get(
            f"/gallery/{x}", params={"q": "m 42", "entry": "messier:M 42"}, follow_redirects=False
        )
        assert moved.status_code == 301
        assert moved.headers["location"] == f"{path}?q=m+42&entry=messier%3AM+42"
        # Followed, it is the page.
        assert client.get(f"/gallery/{x}").status_code == 200
        # A slash after it is another address: the current one included, it moves, query kept.
        # More than one slash too (#475): it fell to the plain shell and answered 200.
        for old in (
            f"{path}/",
            f"/gallery/{x}/",
            f"/gallery/other-{x[:8]}/",
            f"{path}//",
            f"/gallery/{x}///",
        ):
            moved = client.get(old, params={"q": "m42"}, follow_redirects=False)
            assert (moved.status_code, moved.headers["location"]) == (301, f"{path}?q=m42"), old
            assert client.head(old, follow_redirects=False).status_code == 301, old

        # A rename moves the address; the one from before the rename moves there too.
        rename(client, x, "Orion Nebula")
        new = f"/gallery/orion-nebula-{x[:8]}"
        moved = client.get(path, follow_redirects=False)
        assert (moved.status_code, moved.headers["location"]) == (301, new)
        assert client.get(new, follow_redirects=False).status_code == 200

        # A title with nothing to make words of: the short id alone.
        rename(client, x, "星雲")
        bare = f"/gallery/{x[:8]}"
        assert client.get(bare, follow_redirects=False).status_code == 200
        assert f'<link rel="canonical" href="http://testserver{bare}" />' in client.get(bare).text
        assert client.get(new, follow_redirects=False).headers["location"] == bare


def test_a_photo_a_visitor_may_not_see_has_no_address_at_all(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any
) -> None:
    with shell_client(tmp_path, fake_solver) as (client, _):
        x = published_image(client, sample_jpeg)["id"]
        rename(client, x, "Orion Field")
        assert (
            client.put(f"/api/images/{x}/published", json={"published": False}).status_code == 200
        )
        # Not confirmed by a redirect either: every form is the plain 404 shell.
        for path in (
            f"/gallery/{x}",
            f"/gallery/orion-field-{x[:8]}",
            f"/gallery/other-{x[:8]}",
            "/gallery/orion-field-00000000",
            "/gallery/orion-field",
            f"/gallery/{x}/",
            f"/gallery/orion-field-{x[:8]}/",
            "/gallery/orion-field-00000000/",
        ):
            resp = client.get(path, follow_redirects=False)
            assert_plain_shell(resp, 404)
            assert "location" not in resp.headers, path


def test_everything_that_names_a_photo_page_names_its_address(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any
) -> None:
    with shell_client(tmp_path, fake_solver) as (client, _):
        x = published_image(client, sample_jpeg)["id"]
        rename(client, x, "Orion Field")
        path = f"/gallery/orion-field-{x[:8]}"
        assert f'<li><a href="{path}">Orion Field</a>, uploaded ' in client.get("/gallery").text
        assert (
            f'<li><a href="{path}">M 42</a> (Orion Nebula), in Orion Field</li>'
            in client.get("/catalogues/messier").text
        )
        assert f"<url><loc>http://testserver{path}</loc>" in client.get("/sitemap.xml").text
        # Nowhere is the page still named by its id (the files under /api/gallery are).
        for page in ("/gallery", "/catalogues/messier", "/sitemap.xml", path):
            text = client.get(page).text.replace(f"/api/gallery/{x}", "")
            assert f"/gallery/{x}" not in text, page
