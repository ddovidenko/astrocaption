"""A photo's telescope and site in the served pages, and the proof that nothing of either
reaches a visitor past the owner's switches (#510, part 3; the design's anti-goals)."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import ExitStack
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.config import Equipment, ObserverSite, Settings
from tests.conftest import FakeSolver, login, make_client, make_settings
from tests.test_gallery import published_image
from tests.test_seo import head_of, write_shell

S30 = Equipment("s30", "Seestar S30", "ZWO, alt-az")
SPARE = Equipment("spare", "Unused Refractor", "never on a photo")
PARK = ObserverSite("cherry-springs", "Cherry Springs Park, PA", 41.66, -77.82, None, True)
ELSEWHERE = ObserverSite("elsewhere", "Unused Ridge", 10.5, 20.5, None, True)
ALL_ON = {"public_show_equipment": True, "public_show_sites": True, "public_title_tags": True}
#: Everything a visitor could learn about the telescope, and about the site.
TELESCOPE = ("seestar", "alt-az")
SITE = ("cherry springs", "cherry-springs")
POSITION = ("41.66", "77.82")
UNUSED = ("unused", "refractor", "ridge", "never on a photo", "10.5", "20.5")

PAGES = {"/", "/gallery", "/catalogues", "/catalogues/messier"}

Visitor = Callable[..., TestClient]


@pytest.fixture
def base(tmp_path: Path) -> Settings:
    return make_settings(
        tmp_path,
        static_dir=write_shell(tmp_path),
        equipment=(S30, SPARE),
        observer_sites=(PARK, ELSEWHERE),
    )


@pytest.fixture
def owner(base: Settings, fake_solver: FakeSolver) -> Iterator[TestClient]:
    with make_client(base, lambda: fake_solver) as c:
        login(c)
        yield c


@pytest.fixture
def visitor(base: Settings, fake_solver: FakeSolver) -> Iterator[Visitor]:
    with ExitStack() as stack:

        def make(**switches: Any) -> TestClient:
            return stack.enter_context(make_client(replace(base, **switches), lambda: fake_solver))

        yield make


@pytest.fixture
def photo(owner: TestClient, sample_jpeg: Path) -> dict[str, Any]:
    """A published photo carrying the telescope and the site."""
    image = published_image(owner, sample_jpeg)
    resp = owner.put(
        f"/api/images/{image['id']}/tags", json={"equipment_id": "s30", "site_id": "cherry-springs"}
    )
    assert resp.status_code == 200, resp.text
    return image


def item_of(c: TestClient, photo: dict[str, Any]) -> dict[str, Any]:
    found: dict[str, Any] = c.get(f"/api/gallery/{photo['id']}").json()
    return found


def everything(c: TestClient, photo: dict[str, Any]) -> dict[str, str]:
    """Every public answer about the photo, headers included, lower-cased, by address."""
    x = photo["id"]
    current = item_of(c, photo)["path"]
    urls = [
        "/api/health",
        "/api/gallery",
        "/api/gallery?q=orion",
        f"/api/gallery/{x}",
        f"/api/gallery/{x}/overview",
        f"/api/gallery/{x}/neighbours",
        "/api/gallery/catalogues",
        "/api/gallery/catalogues/messier",
        "/sitemap.xml",
        "/robots.txt",
        "/",
        "/gallery",
        current,
        f"/gallery/{x}",
        f"/gallery/anything-{x[:8]}",
        f"{current}/",
        "/catalogues",
        "/catalogues/messier",
    ]
    out: dict[str, str] = {}
    for url in urls:
        resp = c.get(url, follow_redirects=False)
        headers = "\n".join(f"{k}: {v}" for k, v in resp.headers.items())
        if url in PAGES | {current}:
            # A page that stopped answering, or whose head could not be built (it is then
            # served as the bare shell), would pass every "is nowhere" check for the wrong
            # reason.
            assert resp.status_code == 200, url
            assert 'rel="canonical"' in resp.text, url
        out[url] = (headers + "\n" + resp.text).lower()
    return out


def assert_absent(answers: dict[str, str], words: tuple[str, ...], but: str | None = None) -> None:
    for url, text in answers.items():
        if url == but:
            continue
        for word in words:
            assert word not in text, (word, url)


# -- the served pages ---------------------------------------------------------------------------


def test_the_page_names_the_telescope_and_the_site(visitor: Visitor, photo: dict[str, Any]) -> None:
    c = visitor(**ALL_ON)
    page = c.get(item_of(c, photo)["path"]).text
    title = "Orion Field (Seestar S30 @ Cherry Springs Park, PA)"
    assert f"<h1>{title}</h1>" in page
    assert f'alt="{title}, annotated"' in page
    assert f"<title>{title} · Test Site</title>" in head_of(page)
    assert f'"name":"{title}"' in page
    assert "<p>Taken with Seestar S30 at Cherry Springs Park, PA.</p>\n<p>ZWO, alt-az</p>" in page
    assert f">{title}</a>" in c.get("/gallery").text
    assert f"in {title}</li>" in c.get("/catalogues/messier").text


def test_the_sentence_has_only_what_is_shown(visitor: Visitor, photo: dict[str, Any]) -> None:
    scope = visitor(public_show_equipment=True)
    page = scope.get(item_of(scope, photo)["path"]).text
    assert "<p>Taken with Seestar S30.</p>\n<p>ZWO, alt-az</p>" in page
    assert "<h1>Orion Field</h1>" in page  # shown, and not added to the title
    site = visitor(public_show_sites=True)
    page = site.get(item_of(site, photo)["path"]).text
    assert "<p>Taken at Cherry Springs Park, PA.</p>" in page and "alt-az" not in page
    off = visitor()
    assert "Taken " not in off.get(item_of(off, photo)["path"]).text


def test_names_are_escaped_in_the_page(visitor: Visitor, photo: dict[str, Any]) -> None:
    odd = Equipment("s30", '<b>S30</b> "Pro"', "<script>alert(1)</script>")
    c = visitor(**ALL_ON, equipment=(odd,))
    page = c.get(item_of(c, photo)["path"]).text
    assert "<b>S30</b>" not in page and "<script>alert(1)" not in page
    assert "&lt;b&gt;S30&lt;/b&gt;" in page


def test_addresses_move_both_ways_when_the_switch_flips(
    visitor: Visitor, photo: dict[str, Any]
) -> None:
    off, on = visitor(), visitor(**ALL_ON)
    plain, tagged = item_of(off, photo)["path"], item_of(on, photo)["path"]
    assert plain != tagged and "seestar" in tagged
    there = on.get(plain, follow_redirects=False)
    assert (there.status_code, there.headers["location"]) == (301, tagged)
    assert on.get(tagged, follow_redirects=False).status_code == 200
    back = off.get(tagged, follow_redirects=False)
    assert (back.status_code, back.headers["location"]) == (301, plain)


# -- nothing past a switch ------------------------------------------------------------------


def test_with_every_switch_off_nothing_is_said(visitor: Visitor, photo: dict[str, Any]) -> None:
    answers = everything(visitor(), photo)
    assert_absent(answers, TELESCOPE + SITE + POSITION + UNUSED)


@pytest.mark.parametrize("title_tags", [False, True])
def test_a_hidden_telescope_is_nowhere(
    visitor: Visitor, photo: dict[str, Any], title_tags: bool
) -> None:
    c = visitor(public_show_sites=True, public_title_tags=title_tags)
    assert_absent(everything(c, photo), TELESCOPE)
    assert "cherry springs" in everything(c, photo)[f"/api/gallery/{photo['id']}"]


@pytest.mark.parametrize("title_tags", [False, True])
def test_a_hidden_site_is_nowhere(
    visitor: Visitor, photo: dict[str, Any], title_tags: bool
) -> None:
    c = visitor(public_show_equipment=True, public_title_tags=title_tags)
    assert_absent(everything(c, photo), SITE + POSITION)
    assert "seestar" in everything(c, photo)[f"/api/gallery/{photo['id']}"]


def test_an_unticked_sites_position_is_nowhere(visitor: Visitor, photo: dict[str, Any]) -> None:
    c = visitor(**ALL_ON, observer_sites=(replace(PARK, public_coordinates=False), ELSEWHERE))
    answers = everything(c, photo)
    assert_absent(answers, POSITION)
    assert "cherry springs" in answers["/gallery"]


def test_a_ticked_sites_position_is_in_the_photos_item_and_nowhere_else(
    visitor: Visitor, photo: dict[str, Any]
) -> None:
    answers = everything(visitor(**ALL_ON), photo)
    item = f"/api/gallery/{photo['id']}"
    assert "41.66" in answers[item] and "-77.82" in answers[item]
    listing = {"/api/gallery", "/api/gallery?q=orion"}  # the same item, in the list
    rest = {url: text for url, text in answers.items() if url not in listing}
    assert_absent(rest, POSITION, but=item)


def test_what_no_published_photo_carries_is_nowhere(
    visitor: Visitor, photo: dict[str, Any]
) -> None:
    assert_absent(everything(visitor(**ALL_ON), photo), UNUSED)


def test_an_unpublished_photos_tags_are_nowhere(
    owner: TestClient, visitor: Visitor, photo: dict[str, Any]
) -> None:
    c = visitor(**ALL_ON)
    assert (
        owner.put(f"/api/images/{photo['id']}/published", json={"published": False}).status_code
        == 200
    )
    for url in ("/api/gallery", "/sitemap.xml", "/gallery", "/catalogues/messier", "/api/health"):
        text = c.get(url).text.lower()
        for word in TELESCOPE + SITE + POSITION:
            assert word not in text, (word, url)
    for url in (f"/gallery/{photo['id']}", f"/gallery/orion-field-seestar-s30-{photo['id'][:8]}"):
        resp = c.get(url, follow_redirects=False)
        assert resp.status_code == 404 and "seestar" not in resp.text.lower()
