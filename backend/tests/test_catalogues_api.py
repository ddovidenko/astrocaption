"""The Catalogues API (#302, SPEC § 8): the owner's routes and the visitor's."""

from __future__ import annotations

import logging
import shutil
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.storage import render_dir
from tests.conftest import login, make_client, make_settings
from tests.test_gallery import exported_image, published_image, set_published, solved_image

SIZES = [("messier", 110), ("caldwell", 109), ("sharpless", 313), ("barnard", 349)]


def card(body: dict[str, Any], designation: str) -> dict[str, Any]:
    found: dict[str, Any] = next(e for e in body["entries"] if e["designation"] == designation)
    return found


def test_owner_routes_need_a_session(anon_client: TestClient) -> None:
    for url in ("/api/catalogues", "/api/catalogues/messier", "/api/catalogues/ngc"):
        resp = anon_client.get(url)
        assert resp.status_code == 401 and resp.json() == {"detail": "Sign in to continue."}


def test_owner_sees_every_solved_image_and_all_gaps(client: TestClient, sample_jpeg: Path) -> None:
    solved_image(client, sample_jpeg)
    second = solved_image(client, sample_jpeg)  # neither is exported or published
    tiles = client.get("/api/catalogues").json()
    assert [(t["key"], t["total"]) for t in tiles] == SIZES
    assert [t["title"] for t in tiles] == ["Messier", "Caldwell", "Sharpless", "Barnard"]
    body = client.get("/api/catalogues/messier").json()
    assert {k: body[k] for k in tiles[0]} == tiles[0]
    assert body["photographed"] >= 1 and len(body["entries"]) == 110
    assert "show_missing" not in body
    m42 = card(body, "M 42")
    assert m42["photos"] == 2
    assert m42["image"] == {
        "id": second["id"],
        "title": second["title"],
        "thumb_url": f"/api/images/{second['id']}/files/thumb",
    }
    assert client.get(m42["image"]["thumb_url"]).status_code == 200
    assert (m42["name"], m42["constellation"]) == ("Orion Nebula", "Ori")
    assert card(body, "M 1")["photos"] == 0 and card(body, "M 1")["image"] is None


def test_an_empty_site_has_four_catalogues_with_nothing_photographed(
    client: TestClient, anon_client: TestClient
) -> None:
    assert [t["photographed"] for t in client.get("/api/catalogues").json()] == [0] * 4
    body = anon_client.get("/api/gallery/catalogues/barnard").json()
    assert (body["photographed"], body["total"], body["entries"]) == (0, 349, [])


def test_an_unknown_catalogue_is_a_404(client: TestClient, anon_client: TestClient) -> None:
    for c, url in ((client, "/api/catalogues/ngc"), (anon_client, "/api/gallery/catalogues/ngc")):
        resp = c.get(url)
        assert resp.status_code == 404 and resp.json() == {"detail": "Catalogue not found."}


def test_visitor_sees_published_images_only_and_no_gaps_by_default(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path
) -> None:
    published = published_image(client, sample_jpeg)
    exported_image(client, sample_jpeg)  # newer, exported, not published
    solved_image(client, sample_jpeg)  # newest, not exported
    resp = anon_client.get("/api/gallery/catalogues/messier")
    body = resp.json()
    assert (body["show_missing"], body["show_completion"]) == (False, True)
    assert body["total"] == 110 and body["photographed"] >= 1
    assert len(body["entries"]) == body["photographed"]
    assert all(e["photos"] == 1 for e in body["entries"])
    m42 = card(body, "M 42")
    assert m42["image"] == {
        "id": published["id"],
        "title": published["title"],
        "thumb_url": f"/api/gallery/{published['id']}/files/thumb",
    }
    assert anon_client.get(m42["image"]["thumb_url"]).status_code == 200
    assert "/api/images/" not in resp.text and "data/" not in resp.text
    assert card(client.get("/api/catalogues/messier").json(), "M 42")["photos"] == 3
    tiles = anon_client.get("/api/gallery/catalogues").json()
    assert [(t["key"], t["total"]) for t in tiles] == SIZES
    assert tiles[0]["photographed"] == body["photographed"]
    assert anon_client.head("/api/gallery/catalogues").status_code == 200
    assert anon_client.head("/api/gallery/catalogues/messier").status_code == 200


def test_visitor_figures_drop_an_image_whose_export_files_are_gone(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path, settings: Settings
) -> None:
    kept = published_image(client, sample_jpeg)
    gone = published_image(client, sample_jpeg)  # newer
    shutil.rmtree(render_dir(settings, gone["id"]))
    m42 = card(anon_client.get("/api/gallery/catalogues/messier").json(), "M 42")
    assert (m42["photos"], m42["image"]["id"]) == (1, kept["id"])


def test_visitor_tiles_drop_an_image_whose_export_files_are_gone_and_say_so_in_the_log(
    client: TestClient,
    anon_client: TestClient,
    sample_jpeg: Path,
    settings: Settings,
    caplog: pytest.LogCaptureFixture,
) -> None:
    gone = published_image(client, sample_jpeg)
    shutil.rmtree(render_dir(settings, gone["id"]))
    for url in ("/api/gallery/catalogues", "/api/gallery/catalogues/messier"):
        caplog.clear()
        with caplog.at_level(logging.WARNING, logger="app.api.catalogues"):
            body = anon_client.get(url).json()
        tiles = body if isinstance(body, list) else [body]
        assert [t["photographed"] for t in tiles] == [0] * len(tiles), url
        warnings = [r for r in caplog.records if r.name == "app.api.catalogues"]
        assert len(warnings) == 1 and gone["id"] in warnings[0].getMessage(), url
    # the owner still counts it: the image is solved
    assert client.get("/api/catalogues/messier").json()["photographed"] >= 1


def test_unpublishing_empties_the_visitors_catalogue(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path
) -> None:
    image = published_image(client, sample_jpeg)
    assert anon_client.get("/api/gallery/catalogues/messier").json()["photographed"] >= 1
    assert set_published(client, image["id"], False).status_code == 200
    body = anon_client.get("/api/gallery/catalogues/messier").json()
    assert (body["photographed"], body["entries"]) == (0, [])
    assert anon_client.get("/api/gallery/catalogues").json()[0]["photographed"] == 0


def test_the_two_settings_shape_the_visitors_response(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any
) -> None:
    settings = make_settings(
        tmp_path, catalogues_show_missing=True, catalogues_show_completion=False
    )
    with (
        make_client(settings, lambda: fake_solver) as client,
        make_client(settings, lambda: fake_solver) as anon,
    ):
        login(client)
        published_image(client, sample_jpeg)
        body = anon.get("/api/gallery/catalogues/messier").json()
        assert (body["show_missing"], body["show_completion"]) == (True, False)
        assert body["total"] is None and body["photographed"] >= 1
        assert len(body["entries"]) == 110
        assert card(body, "M 1")["image"] is None
        assert all(t["total"] is None for t in anon.get("/api/gallery/catalogues").json())
        # the owner's view never follows the visitor settings
        assert client.get("/api/catalogues/messier").json()["total"] == 110


def test_public_catalogue_routes_are_404_with_the_gallery_off(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any
) -> None:
    settings = make_settings(tmp_path, public_gallery_enabled=False)
    with (
        make_client(settings, lambda: fake_solver) as client,
        make_client(settings, lambda: fake_solver) as anon,
    ):
        login(client)
        published_image(client, sample_jpeg)
        for url in (
            "/api/gallery/catalogues",
            "/api/gallery/catalogues/messier",
            "/api/gallery/catalogues/ngc",
        ):
            for c in (client, anon):
                resp = c.get(url)
                assert resp.status_code == 404, url
                assert resp.json() == {"detail": "Image not found."}, url
                assert c.head(url).status_code == 404, url
        assert client.get("/api/catalogues/messier").json()["photographed"] >= 1


def test_an_entry_in_frame_with_its_label_off_is_told_to_the_owner_alone(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any
) -> None:
    """#307: the owner's missing card names the image; nothing counts it and no visitor sees it."""
    settings = make_settings(tmp_path, catalogues_show_missing=True)
    with (
        make_client(settings, lambda: fake_solver) as client,
        make_client(settings, lambda: fake_solver) as anon,
    ):
        login(client)
        image = published_image(client, sample_jpeg)
        assert card(client.get("/api/catalogues/messier").json(), "M 42")["unlabelled"] is None
        ann = client.get(f"/api/images/{image['id']}/annotations").json()
        for label in ann["labels"]:
            label["enabled"] = False
        assert client.put(f"/api/images/{image['id']}/annotations", json=ann).status_code == 200

        body = client.get("/api/catalogues/messier").json()
        m42 = card(body, "M 42")
        assert body["photographed"] == 0 and m42["photos"] == 0 and m42["image"] is None
        assert m42["unlabelled"] == {
            "id": image["id"],
            "title": image["title"],
            "thumb_url": f"/api/images/{image['id']}/files/thumb",
        }
        assert card(body, "M 1")["unlabelled"] is None
        assert all(t["photographed"] == 0 for t in client.get("/api/catalogues").json())
        listed = client.get("/api/images", params={"entry": "messier:M 42"}).json()
        assert listed["items"] == []

        public = anon.get("/api/gallery/catalogues/messier").json()
        assert public["photographed"] == 0
        assert card(public, "M 42")["image"] is None and card(public, "M 42")["unlabelled"] is None
        assert all(e["unlabelled"] is None for e in public["entries"])
