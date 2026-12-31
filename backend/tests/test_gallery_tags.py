"""A photo's telescope and site in the public gallery API, the catalogue cards, the sitemap
and the public search (#510, part 3): each as far as the owner's switches allow."""

from __future__ import annotations

import re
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

S30 = Equipment("s30", "Seestar S30", "ZWO, alt-az")
SPARE = Equipment("spare", "Unused Refractor", "never on a photo")
PARK = ObserverSite("cherry-springs", "Cherry Springs Park, PA", 41.66, -77.82, None, True)
ELSEWHERE = ObserverSite("elsewhere", "Unused Ridge", 10.5, 20.5, None, True)
TAIL = " (Seestar S30 @ Cherry Springs Park, PA)"
ALL_ON = {"public_show_equipment": True, "public_show_sites": True, "public_title_tags": True}

Visitor = Callable[..., TestClient]
_ZOOM = re.compile(r'"zoom":.*?(?="overview")')


@pytest.fixture
def base(tmp_path: Path) -> Settings:
    return make_settings(tmp_path, equipment=(S30, SPARE), observer_sites=(PARK, ELSEWHERE))


@pytest.fixture
def owner(base: Settings, fake_solver: FakeSolver) -> Iterator[TestClient]:
    with make_client(base, lambda: fake_solver) as c:
        login(c)
        yield c


@pytest.fixture
def visitor(base: Settings, fake_solver: FakeSolver) -> Iterator[Visitor]:
    """A signed-out client of the same data under other switches. ``sites`` replaces the
    site list (to untick one)."""
    with ExitStack() as stack:

        def make(**switches: Any) -> TestClient:
            return stack.enter_context(make_client(replace(base, **switches), lambda: fake_solver))

        yield make


@pytest.fixture
def photo(owner: TestClient, sample_jpeg: Path) -> dict[str, Any]:
    """A published photo, not yet tagged."""
    return published_image(owner, sample_jpeg)


def tag(owner: TestClient, photo: dict[str, Any]) -> None:
    resp = owner.put(
        f"/api/images/{photo['id']}/tags", json={"equipment_id": "s30", "site_id": "cherry-springs"}
    )
    assert resp.status_code == 200, resp.text


def public_answers(c: TestClient, image_id: str) -> dict[str, str]:
    urls = (
        "/api/gallery",
        f"/api/gallery/{image_id}",
        f"/api/gallery/{image_id}/neighbours",
        "/api/gallery/catalogues",
        "/api/gallery/catalogues/messier",
        "/sitemap.xml",
    )
    # The zoom tiles are cut in the background and may land between two reads.
    return {url: _ZOOM.sub("", c.get(url).text) for url in urls}


def test_with_every_switch_off_tagging_changes_nothing_a_visitor_gets(
    owner: TestClient, visitor: Visitor, photo: dict[str, Any]
) -> None:
    c = visitor()
    before = public_answers(c, photo["id"])
    tag(owner, photo)
    assert public_answers(c, photo["id"]) == before
    item = c.get(f"/api/gallery/{photo['id']}").json()
    assert item["equipment"] is None and item["site"] is None


def test_show_equipment_alone_gives_the_telescope_and_leaves_the_title(
    owner: TestClient, visitor: Visitor, photo: dict[str, Any]
) -> None:
    tag(owner, photo)
    item = visitor(public_show_equipment=True).get(f"/api/gallery/{photo['id']}").json()
    assert item["equipment"] == {"name": "Seestar S30", "description": "ZWO, alt-az"}
    assert item["site"] is None and item["title"] == photo["title"]


def test_everything_on(owner: TestClient, visitor: Visitor, photo: dict[str, Any]) -> None:
    was = visitor().get(f"/api/gallery/{photo['id']}").json()
    tag(owner, photo)
    c = visitor(**ALL_ON)
    item = c.get(f"/api/gallery/{photo['id']}").json()
    assert item["title"] == photo["title"] + TAIL
    assert item["site"] == {
        "name": "Cherry Springs Park, PA",
        "latitude": 41.66,
        "longitude": -77.82,
    }
    assert "seestar-s30-cherry-springs-park-pa-" in item["path"]
    assert item["path"] != was["path"]
    # The list, the catalogue card and the sitemap say the same.
    (listed,) = c.get("/api/gallery").json()["items"]
    assert (listed["title"], listed["path"]) == (item["title"], item["path"])
    cards = c.get("/api/gallery/catalogues/messier").json()["entries"]
    assert {e["image"]["title"] for e in cards if e["image"]} == {item["title"]}
    assert f"{item['path']}</loc>" in c.get("/sitemap.xml").text
    # The address from before still finds the photo.
    old = was["path"].removeprefix("/gallery/")
    assert c.get(f"/api/gallery/{old}").json()["id"] == photo["id"]
    # The owner's own list and the download keep the owner's words.
    mine = owner.get(f"/api/images/{photo['id']}").json()
    assert mine["title"] == photo["title"]
    disposition = c.get(item["export_url"]).headers["content-disposition"]
    assert "seestar" not in disposition.lower() and "cherry" not in disposition.lower()


def test_an_unticked_site_has_a_name_and_no_position(
    owner: TestClient, visitor: Visitor, photo: dict[str, Any]
) -> None:
    tag(owner, photo)
    c = visitor(**ALL_ON, observer_sites=(replace(PARK, public_coordinates=False), ELSEWHERE))
    site = c.get(f"/api/gallery/{photo['id']}").json()["site"]
    assert site == {"name": "Cherry Springs Park, PA", "latitude": None, "longitude": None}


def test_the_title_takes_only_a_part_that_is_shown(
    owner: TestClient, visitor: Visitor, photo: dict[str, Any]
) -> None:
    tag(owner, photo)
    c = visitor(public_show_equipment=True, public_title_tags=True)
    item = c.get(f"/api/gallery/{photo['id']}").json()
    assert item["title"] == photo["title"] + " (Seestar S30)" and item["site"] is None
    assert "cherry" not in item["path"]
    hidden = visitor(public_title_tags=True).get(f"/api/gallery/{photo['id']}").json()
    assert hidden["title"] == photo["title"]


def test_neighbours_use_the_public_address(
    owner: TestClient, visitor: Visitor, photo: dict[str, Any], sample_jpeg: Path
) -> None:
    newer = published_image(owner, sample_jpeg)
    tag(owner, photo)
    c = visitor(**ALL_ON)
    around = c.get(f"/api/gallery/{newer['id']}/neighbours").json()
    assert around["next_path"] == c.get(f"/api/gallery/{photo['id']}").json()["path"]


def test_public_search_finds_a_name_only_while_its_switch_is_on(
    owner: TestClient, visitor: Visitor, photo: dict[str, Any]
) -> None:
    tag(owner, photo)

    def found(c: TestClient, q: str) -> list[str]:
        return [i["id"] for i in c.get("/api/gallery", params={"q": q}).json()["items"]]

    off, on = visitor(), visitor(**ALL_ON)
    scope_only = visitor(public_show_equipment=True)
    assert found(off, "seestar") == [] and found(off, "cherry") == []
    assert found(scope_only, "seestar") == [photo["id"]] and found(scope_only, "cherry") == []
    assert found(on, "seestar") == [photo["id"]] and found(on, "cherry springs") == [photo["id"]]
    # Never the description, the position, or an entry no photo carries.
    for q in ("alt-az", "41.66", "refractor", "ridge"):
        assert found(on, q) == []
    # The viewer's Previous and Next follow the same list.
    around = on.get(f"/api/gallery/{photo['id']}/neighbours", params={"q": "seestar"}).json()
    assert around["total"] == 1
    hidden = off.get(f"/api/gallery/{photo['id']}/neighbours", params={"q": "seestar"}).json()
    assert hidden["total"] in (None, 0)
