"""Publish toggle (owner) and the public gallery routes (SPEC § 5.5, § 8)."""

from __future__ import annotations

import dataclasses
import hashlib
import io
import json
import logging
import os
import shutil
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from urllib.parse import quote

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import tile_worker
from app.config import Settings, SettingsSource
from app.db import Database
from app.models import SolveStatus
from app.tiles import (
    PLAIN_DOWNLOAD,
    TileSetMeta,
    annotated_is_current,
    cut_tiles,
    plain_is_current,
    read_meta,
    tiles_dir,
)
from tests.conftest import (
    FakeSolver,
    list_ids,
    login,
    make_client,
    upload,
    wait_for_status,
)

PUBLISH_NEEDS_EXPORT = "Export the image before publishing it."
NOT_FOUND = "Image not found."


def solved_image(client: TestClient, sample_jpeg: Path) -> dict[str, Any]:
    body = upload(client, sample_jpeg, title="Orion Field")
    solved = wait_for_status(client, body["id"], {"solved", "failed"})
    assert solved["solve_status"] == "solved", solved["solve_error"]
    return solved


def exported_image(client: TestClient, sample_jpeg: Path) -> dict[str, Any]:
    image = solved_image(client, sample_jpeg)
    resp = client.post(f"/api/images/{image['id']}/export", json={})
    assert resp.status_code == 200, resp.text
    fetched: dict[str, Any] = client.get(f"/api/images/{image['id']}").json()
    return fetched


def set_published(client: TestClient, image_id: str, value: bool) -> Any:
    return client.put(f"/api/images/{image_id}/published", json={"published": value})


def test_publish_requires_an_export(client: TestClient, sample_jpeg: Path) -> None:
    image = solved_image(client, sample_jpeg)
    resp = set_published(client, image["id"], True)
    assert resp.status_code == 409 and resp.json() == {"detail": PUBLISH_NEEDS_EXPORT}
    assert client.get(f"/api/images/{image['id']}").json()["published"] is False
    # Unpublishing an unpublished image is a no-op, not an error.
    resp = set_published(client, image["id"], False)
    assert resp.status_code == 200 and resp.json()["published"] is False


def test_publish_and_unpublish_an_exported_image(client: TestClient, sample_jpeg: Path) -> None:
    image = exported_image(client, sample_jpeg)
    resp = set_published(client, image["id"], True)
    assert resp.status_code == 200, resp.text
    assert resp.json()["published"] is True
    assert client.get(f"/api/images/{image['id']}").json()["published"] is True
    resp = set_published(client, image["id"], False)
    assert resp.status_code == 200 and resp.json()["published"] is False


def test_publish_is_refused_when_the_export_file_is_gone(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image = exported_image(client, sample_jpeg)
    (settings.renders_dir / image["id"] / "annotated.jpg").unlink()
    resp = set_published(client, image["id"], True)
    assert resp.status_code == 409 and resp.json() == {"detail": PUBLISH_NEEDS_EXPORT}


def test_publish_is_refused_while_a_resolve_runs(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image = exported_image(client, sample_jpeg)
    # Flip the row under the API: the fake solver answers instantly, so a real re-solve would
    # be solved again before the request could observe the running state.
    Database(settings.db_path).update_image(image["id"], {"solve_status": SolveStatus.SOLVING})
    resp = set_published(client, image["id"], True)
    assert resp.status_code == 409 and resp.json() == {"detail": PUBLISH_NEEDS_EXPORT}


def test_publish_unknown_image_and_logged_out(client: TestClient, anon_client: TestClient) -> None:
    assert set_published(client, "nope", True).status_code == 404
    resp = anon_client.put("/api/images/nope/published", json={"published": True})
    assert resp.status_code == 401
    assert resp.json() == {"detail": "Sign in to continue."}


def published_image(client: TestClient, sample_jpeg: Path) -> dict[str, Any]:
    image = exported_image(client, sample_jpeg)
    resp = set_published(client, image["id"], True)
    assert resp.status_code == 200, resp.text
    body: dict[str, Any] = resp.json()
    return body


def test_gallery_lists_published_images_newest_first_and_nothing_else(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path
) -> None:
    first = published_image(client, sample_jpeg)
    unpublished = exported_image(client, sample_jpeg)
    second = published_image(client, sample_jpeg)
    resp = anon_client.get("/api/gallery")
    assert resp.status_code == 200, resp.text
    assert resp.json()["next"] is None
    items = resp.json()["items"]
    assert [i["id"] for i in items] == [second["id"], first["id"]]
    assert unpublished["id"] not in {i["id"] for i in items}
    item = items[0]
    assert set(item) == {
        "zoom",
        "id",
        "title",
        "width",
        "height",
        "exported_at",
        "thumb_url",
        "preview_url",
        "annotated_preview_url",
        "export_url",
        "plain_export_url",
        "created_at",
        "overview",
        "path",
        "equipment",
        "site",
        "taken_on",
        "entries",
    }
    assert item["taken_on"] is None  # the test picture carries no EXIF (#535)
    # Its labelled catalogue entries, Messier first and by number (#535).
    assert item["entries"][:2] == ["messier:M 42", "messier:M 43"]
    assert item["plain_export_url"] is None  # only with the unlabelled-zoom setting (#437)
    assert item["overview"] == "none"  # the AI overview is off unless the owner switches it on
    assert item["equipment"] is None and item["site"] is None  # off until the owner says (#510)
    assert item["title"] == "Orion Field"
    assert item["created_at"] == second["created_at"]  # the day the card names without one taken
    base = f"/api/gallery/{second['id']}/files/"
    assert item["thumb_url"] == f"{base}thumb"
    assert item["preview_url"] == f"{base}preview"
    assert item["annotated_preview_url"].startswith(f"{base}annotated-preview?v=")
    assert item["export_url"].startswith(f"{base}export?v=")
    # No cookie was involved: the same list is served to the owner too.
    assert client.get("/api/gallery").json()["items"] == items


def test_gallery_is_paged_and_a_skipped_row_still_moves_the_cursor(
    client: TestClient, anon_client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    oldest = published_image(client, sample_jpeg)
    gone = published_image(client, sample_jpeg)
    newest = published_image(client, sample_jpeg)
    (settings.renders_dir / gone["id"] / "annotated.jpg").unlink()
    first = anon_client.get("/api/gallery", params={"limit": 2}).json()
    # The second row is skipped (export missing) but remains the cursor, so nothing repeats.
    assert [i["id"] for i in first["items"]] == [newest["id"]]
    assert first["next"] == gone["id"]
    second = anon_client.get("/api/gallery", params={"limit": 2, "before": first["next"]}).json()
    assert ([i["id"] for i in second["items"]], second["next"]) == ([oldest["id"]], None)
    assert anon_client.get("/api/gallery", params={"before": "nope"}).status_code == 410  # #227
    # An unpublished image is no row of the gallery, so its id is the same 410 as an unknown one:
    # a visitor cannot tell from the cursor whether a private id exists.
    private = exported_image(client, sample_jpeg)
    assert anon_client.get("/api/gallery", params={"before": private["id"]}).status_code == 410
    assert anon_client.get("/api/gallery", params={"before": ""}).status_code == 422  # malformed


def test_gallery_search_finds_a_title_or_an_object_name_and_ignores_owner_filters(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path
) -> None:
    published = published_image(client, sample_jpeg)  # title "Orion Field", Orion fixture objects
    unpublished = exported_image(client, sample_jpeg)

    def ids(**params: str) -> list[str]:
        return list_ids(anon_client, "/api/gallery", **params)

    assert ids(q="orion field") == [published["id"]]
    assert ids(q="ngc1976") == [published["id"]]  # an object name, space-insensitively
    assert ids(q="m 42") == [published["id"]]
    assert ids(q="pleiades") == []
    # The owner's chips are not public: they are accepted and ignored, never widening the list.
    assert ids(published="false") == [published["id"]]
    assert ids(status="failed") == [published["id"]]
    assert unpublished["id"] not in ids(q="orion")
    assert anon_client.get("/api/gallery", params={"q": "x" * 201}).status_code == 422


def test_gallery_payloads_never_carry_server_paths(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path, settings: Settings
) -> None:
    image = published_image(client, sample_jpeg)
    for url in ("/api/gallery", f"/api/gallery/{image['id']}"):
        text = anon_client.get(url).text
        assert str(settings.data_dir) not in text
        assert "uploads/" not in text and "renders/" not in text


def test_gallery_item_and_files_for_a_published_image(
    anon_client: TestClient, client: TestClient, sample_jpeg: Path
) -> None:
    image = published_image(client, sample_jpeg)
    resp = anon_client.get(f"/api/gallery/{image['id']}")
    assert resp.status_code == 200, resp.text
    item = resp.json()
    for key in ("thumb_url", "preview_url", "annotated_preview_url", "export_url"):
        file_resp = anon_client.get(item[key])
        assert file_resp.status_code == 200, (key, file_resp.text)
        assert file_resp.headers["content-type"] == "image/jpeg"
        assert file_resp.headers["cache-control"] == "public, no-cache"
        assert file_resp.content[:2] == b"\xff\xd8", key  # a JPEG, not an error page
        # HEAD is the same answer without the body (a link checker, a crawler; #137).
        head = anon_client.head(item[key])
        assert head.status_code == 200 and head.content == b"", key
        assert head.headers["content-type"] == "image/jpeg"
    export = anon_client.get(item["export_url"])
    # A download, not an inline image, under the title's slug.
    assert export.headers["content-disposition"].startswith("attachment;")
    assert 'filename="Orion-Field-annotated.jpg"' in export.headers["content-disposition"]
    # The unannotated original is owner-only: no public kind serves it, and an unknown kind is
    # the same 404 as every other miss.
    resp = anon_client.get(f"/api/gallery/{image['id']}/files/original")
    assert resp.status_code == 404 and resp.json() == {"detail": NOT_FOUND}
    assert anon_client.get(f"/api/images/{image['id']}/files/original").status_code == 401


def test_gallery_hides_unpublished_unknown_and_unsolved_images(
    anon_client: TestClient, client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image = exported_image(client, sample_jpeg)  # exported but not published
    for url in (
        f"/api/gallery/{image['id']}",
        f"/api/gallery/{image['id']}/files/thumb",
        f"/api/gallery/{image['id']}/files/export",
        f"/api/gallery/{image['id']}/neighbours",
        "/api/gallery/nope",
        "/api/gallery/nope/files/thumb",
        "/api/gallery/nope/neighbours",
    ):
        resp = anon_client.get(url)
        assert resp.status_code == 404 and resp.json() == {"detail": NOT_FOUND}, url
    assert set_published(client, image["id"], True).status_code == 200
    assert anon_client.get(f"/api/gallery/{image['id']}").status_code == 200
    # A re-solve in flight takes the image out of the gallery; it is not unpublished.
    Database(settings.db_path).update_image(image["id"], {"solve_status": SolveStatus.SOLVING})
    assert anon_client.get("/api/gallery").json() == {"items": [], "next": None}
    assert anon_client.get(f"/api/gallery/{image['id']}").status_code == 404
    assert client.get(f"/api/images/{image['id']}").json()["published"] is True


def test_gallery_skips_a_published_row_whose_export_vanished(
    anon_client: TestClient,
    client: TestClient,
    settings: Settings,
    sample_jpeg: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    kept = published_image(client, sample_jpeg)
    gone = published_image(client, sample_jpeg)
    (settings.renders_dir / gone["id"] / "annotated.jpg").unlink()
    with caplog.at_level(logging.WARNING, logger="app.api.gallery"):
        assert [i["id"] for i in anon_client.get("/api/gallery").json()["items"]] == [kept["id"]]
    # The owner learns from the server log which row was skipped and why; the visitor does not.
    warnings = [r.getMessage() for r in caplog.records if r.name == "app.api.gallery"]
    assert warnings == [
        f"gallery: skipping published image {gone['id']}: its export files are missing"
    ]
    resp = anon_client.get(f"/api/gallery/{gone['id']}")
    assert resp.status_code == 404 and resp.json() == {"detail": NOT_FOUND}


def test_gallery_is_404_everywhere_when_switched_off(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any
) -> None:
    from tests.conftest import login, make_client, make_settings

    settings = make_settings(tmp_path, public_gallery_enabled=False)
    with make_client(settings, lambda: fake_solver) as client:
        login(client)
        image = published_image(client, sample_jpeg)
        assert client.get(f"/api/images/{image['id']}").json()["published"] is True
        for url in (
            "/api/gallery",
            f"/api/gallery/{image['id']}",
            f"/api/gallery/{image['id']}/files/thumb",
            f"/api/gallery/{image['id']}/files/export",
            f"/api/gallery/{image['id']}/files/original",
            f"/api/gallery/{image['id']}/neighbours",
        ):
            resp = client.get(url)
            assert resp.status_code == 404 and resp.json() == {"detail": NOT_FOUND}, url


def test_gallery_filters_by_kind_and_upload_day(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path
) -> None:
    published = published_image(client, sample_jpeg)
    exported_image(client, sample_jpeg)  # unpublished: never listed, whatever the filter
    created = published["created_at"][:10]

    def ids(**params: str) -> list[str]:
        return list_ids(anon_client, "/api/gallery", **params)

    assert ids(kind="nebula") == [published["id"]]
    assert ids(kind="cluster") == []  # the Orion field has nebulae, stars and two galaxies
    assert ids(since=created, until=created) == [published["id"]]
    assert ids(until="2000-01-01") == []
    assert anon_client.get("/api/gallery", params={"kind": "planet"}).status_code == 422
    assert anon_client.get("/api/gallery", params={"since": "soon"}).status_code == 422


def test_gallery_filters_by_catalogue_entry_and_lists_published_images_only(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path
) -> None:
    published = published_image(client, sample_jpeg)
    exported_image(client, sample_jpeg)  # holds M 42 too, but is not published
    assert list_ids(anon_client, "/api/gallery", entry="messier:M 42") == [published["id"]]
    assert list_ids(anon_client, "/api/gallery", entry="messier:M 1") == []


# -- Previous / Next for the viewer (#303) -----------------------------------------------


def neighbours(client: TestClient, image_id: str, **params: str) -> dict[str, Any]:
    resp = client.get(f"/api/gallery/{image_id}/neighbours", params=params)
    assert resp.status_code == 200, resp.text
    body: dict[str, Any] = resp.json()
    return body


def test_neighbours_of_a_published_image(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path
) -> None:
    oldest = published_image(client, sample_jpeg)
    exported_image(client, sample_jpeg)  # unpublished: never a neighbour
    middle = published_image(client, sample_jpeg)
    newest = published_image(client, sample_jpeg)
    # The list's order, newest first: "previous" is the newer image, "next" the older one.
    assert neighbours(anon_client, middle["id"]) == {
        "previous": newest["id"],
        "next": oldest["id"],
        "previous_path": address_of(anon_client, newest["id"]),
        "next_path": address_of(anon_client, oldest["id"]),
        "position": 2,
        "total": 3,
    }
    assert neighbours(anon_client, newest["id"]) == {
        "previous": None,
        "next": middle["id"],
        "previous_path": None,
        "next_path": address_of(anon_client, middle["id"]),
        "position": 1,
        "total": 3,
    }
    assert neighbours(anon_client, oldest["id"])["next"] is None
    assert anon_client.head(f"/api/gallery/{middle['id']}/neighbours").status_code == 200


def test_neighbours_follow_each_public_filter_and_no_owner_one(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path
) -> None:
    older = published_image(client, sample_jpeg)
    newer = published_image(client, sample_jpeg)
    day = newer["created_at"][:10]
    inside = {
        "previous": None,
        "next": older["id"],
        "previous_path": None,
        "next_path": address_of(anon_client, older["id"]),
        "position": 1,
        "total": 2,
    }
    # Seen from an image the filter leaves out there is no list to step through.
    outside = {
        "previous": None,
        "next": None,
        "previous_path": None,
        "next_path": None,
        "position": None,
        "total": 0,
    }
    for within, without in (
        ({"q": "orion"}, {"q": "andromeda"}),
        ({"kind": "nebula"}, {"kind": "cluster"}),
        ({"since": day, "until": day}, {"until": "2000-01-01"}),
        ({"entry": "messier:M 42"}, {"entry": "messier:M 1"}),
    ):
        assert neighbours(anon_client, newer["id"], **within) == inside, within
        assert neighbours(anon_client, newer["id"], **without) == outside, without
    # The owner's filters are not this route's: sent, they change nothing.
    assert neighbours(anon_client, newer["id"], status="failed", published="false") == inside
    url = f"/api/gallery/{newer['id']}/neighbours"
    assert anon_client.get(url, params={"kind": "planet"}).status_code == 422


def test_neighbours_pass_over_a_row_whose_export_vanished(
    client: TestClient,
    anon_client: TestClient,
    settings: Settings,
    sample_jpeg: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    oldest = published_image(client, sample_jpeg)
    gone = published_image(client, sample_jpeg)
    newest = published_image(client, sample_jpeg)
    (settings.renders_dir / gone["id"] / "annotated.jpg").unlink()
    # The list skips that row, so stepping must too: it would land on "not published".
    with caplog.at_level(logging.WARNING, logger="app.api.gallery"):
        assert neighbours(anon_client, newest["id"])["next"] == oldest["id"]
    # As for the list: the owner's log names the row, the visitor is told nothing.
    assert [r.getMessage() for r in caplog.records if r.name == "app.api.gallery"] == [
        f"gallery: passing over published image {gone['id']}: its export files are missing"
    ]
    assert neighbours(anon_client, oldest["id"])["previous"] == newest["id"]


# -- tiles for the viewer (#303) ---------------------------------------------------------


def tiles_meta(settings: Settings, image_id: str) -> TileSetMeta | None:
    return read_meta(tiles_dir(settings, image_id, "annotated"))


def wait_for_tiles(
    client: TestClient, settings: Settings, image_id: str, timeout: float = 15.0
) -> TileSetMeta:
    """The annotated set once it is cut from the export now on disk; the cut runs in the
    background."""
    db: Database = client.app.state.db  # type: ignore[attr-defined]
    deadline = time.monotonic() + timeout
    while True:
        rec = db.get_image(image_id)
        meta = tiles_meta(settings, image_id)
        if rec is not None and meta is not None and annotated_is_current(settings, rec):
            return meta
        if time.monotonic() > deadline:
            raise AssertionError(f"timed out waiting for current tiles; last {meta}")
        time.sleep(0.02)


def test_publishing_cuts_the_annotated_tiles(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image = exported_image(client, sample_jpeg)
    assert tiles_meta(settings, image["id"]) is None  # an unpublished export has none
    set_published(client, image["id"], True)
    meta = wait_for_tiles(client, settings, image["id"])
    assert (meta.width, meta.height) == (image["width"], image["height"])
    assert image["exported_at"] in meta.source


def test_an_export_of_a_published_image_recuts(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image = exported_image(client, sample_jpeg)
    set_published(client, image["id"], True)
    first = wait_for_tiles(client, settings, image["id"])
    # Often within the same second as the first export: the stamp alone would not show it.
    again = client.post(f"/api/images/{image['id']}/export", json={"scale": 0.5})
    assert again.status_code == 200, again.text
    meta = wait_for_tiles(client, settings, image["id"])
    assert meta.source != first.source
    assert meta.width == again.json()["width"] == image["width"] // 2


def test_a_new_export_is_never_as_old_as_the_one_it_replaces(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    # A coarse file-system clock gave two exports in a row the same modification time, which
    # with the same one-second stamp left the old tiles looking current (#418).
    image = exported_image(client, sample_jpeg)
    set_published(client, image["id"], True)
    first = wait_for_tiles(client, settings, image["id"])
    final = settings.renders_dir / image["id"] / "annotated.jpg"
    ahead = final.stat().st_mtime_ns + 5_000_000_000  # the clock "stands still" for the next one
    os.utime(final, ns=(ahead, ahead))
    again = client.post(f"/api/images/{image['id']}/export", json={"scale": 0.5})
    assert again.status_code == 200, again.text
    assert final.stat().st_mtime_ns > ahead
    meta = wait_for_tiles(client, settings, image["id"])
    assert meta.source != first.source and meta.width == image["width"] // 2


def test_an_export_of_an_unpublished_image_cuts_nothing(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image = exported_image(client, sample_jpeg)
    assert client.post(f"/api/images/{image['id']}/export", json={}).status_code == 200
    time.sleep(0.3)  # long enough for a cut of this small image, had one been queued
    assert not tiles_dir(settings, image["id"], "annotated").parent.exists()


def test_unpublishing_keeps_the_tiles_and_deleting_removes_them(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image = exported_image(client, sample_jpeg)
    set_published(client, image["id"], True)
    wait_for_tiles(client, settings, image["id"])
    set_published(client, image["id"], False)
    assert tiles_meta(settings, image["id"]) is not None
    assert client.delete(f"/api/images/{image['id']}").status_code == 204
    assert not tiles_dir(settings, image["id"], "annotated").parent.parent.exists()


def test_start_up_cuts_a_published_image_that_has_no_tiles(
    settings: Settings, fake_solver: FakeSolver, sample_jpeg: Path
) -> None:
    with make_client(settings, lambda: fake_solver) as first:
        login(first)
        image = exported_image(first, sample_jpeg)
        set_published(first, image["id"], True)
        wait_for_tiles(first, settings, image["id"])
    shutil.rmtree(tiles_dir(settings, image["id"], "annotated").parent)
    with make_client(settings, lambda: fake_solver) as second:
        wait_for_tiles(second, settings, image["id"])


def test_an_export_waits_for_a_running_cut_and_then_succeeds(
    client: TestClient, settings: Settings, sample_jpeg: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    image = exported_image(client, sample_jpeg)
    cutting, release = threading.Event(), threading.Event()

    def slow_cut(*args: Any, **kwargs: Any) -> TileSetMeta:
        cutting.set()
        assert release.wait(10)
        return cut_tiles(*args, **kwargs)

    monkeypatch.setattr(tile_worker, "cut_tiles", slow_cut)
    set_published(client, image["id"], True)
    assert cutting.wait(10)

    result: list[Any] = []
    export = threading.Thread(
        target=lambda: result.append(client.post(f"/api/images/{image['id']}/export", json={}))
    )
    export.start()
    export.join(0.4)
    try:
        assert export.is_alive() and result == []  # held back while the cut has the lock
    finally:
        release.set()
        export.join(15)
    assert result[0].status_code == 200, result[0].text
    wait_for_tiles(client, settings, image["id"])


def published_with_tiles(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> tuple[dict[str, Any], TileSetMeta]:
    image = published_image(client, sample_jpeg)
    return image, wait_for_tiles(client, settings, image["id"])


def test_the_item_names_the_annotated_tiles_once_they_are_cut(
    client: TestClient, anon_client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image, meta = published_with_tiles(client, settings, sample_jpeg)
    item = anon_client.get(f"/api/gallery/{image['id']}").json()
    assert item["zoom"] == {
        "annotated": {
            "width": image["width"],
            "height": image["height"],
            "tile_size": 512,
            "levels": meta.levels,
            "url": f"/api/gallery/{image['id']}/tiles/annotated/{{level}}/{{col}}_{{row}}"
            f"?v={quote(image['exported_at'])}",
        },
        "plain": None,
    }
    listed = anon_client.get("/api/gallery").json()["items"]
    assert [entry["zoom"] for entry in listed] == [item["zoom"]]  # the list agrees


def test_the_item_has_no_zoom_before_the_cut_and_after_a_newer_export(
    client: TestClient, settings: Settings, sample_jpeg: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    release = threading.Event()

    def held_cut(*args: Any, **kwargs: Any) -> TileSetMeta:
        assert release.wait(10)
        return cut_tiles(*args, **kwargs)

    monkeypatch.setattr(tile_worker, "cut_tiles", held_cut)
    image = published_image(client, sample_jpeg)
    try:
        before = client.get(f"/api/gallery/{image['id']}").json()
        assert before["zoom"] == {"annotated": None, "plain": None}
    finally:
        release.set()
    wait_for_tiles(client, settings, image["id"])
    assert client.get(f"/api/gallery/{image['id']}").json()["zoom"]["annotated"] is not None

    release.clear()  # the cut of the next export is held back: the set on disk is the old one
    try:
        assert client.post(f"/api/images/{image['id']}/export", json={}).status_code == 200
        stale = client.get(f"/api/gallery/{image['id']}").json()
        assert stale["zoom"]["annotated"] is None
        tile = client.get(f"/api/gallery/{image['id']}/tiles/annotated/0/0_0")
        assert tile.status_code == 404  # tiles of the previous export are not handed out
    finally:
        release.set()
    wait_for_tiles(client, settings, image["id"])


def test_a_tile_is_served_to_a_visitor_with_the_gallery_cache_header(
    client: TestClient, anon_client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image, meta = published_with_tiles(client, settings, sample_jpeg)
    url = f"/api/gallery/{image['id']}/tiles/annotated/0/0_0?v={quote(image['exported_at'])}"
    resp = anon_client.get(url)
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "image/jpeg"
    assert resp.headers["cache-control"] == "public, no-cache"
    with Image.open(io.BytesIO(resp.content)) as tile:
        assert tile.size == (512, 512)
    top = anon_client.get(f"/api/gallery/{image['id']}/tiles/annotated/{meta.levels - 1}/0_0")
    assert top.status_code == 200
    head = anon_client.head(url)
    assert head.status_code == 200 and head.content == b""
    again = anon_client.get(url, headers={"If-None-Match": resp.headers["etag"]})
    assert again.status_code == 304  # a kept tile is revalidated, not downloaded again


def test_a_tile_asked_for_under_an_earlier_cut_is_404(
    client: TestClient, anon_client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    """#334: a viewer left open across a re-export keeps the old address. It must fail there,
    so the page reads the item again, and not be handed tiles of a picture it is not showing."""
    image, _ = published_with_tiles(client, settings, sample_jpeg)
    held = anon_client.get(f"/api/gallery/{image['id']}").json()["zoom"]["annotated"]["url"]
    held_tile = held.format(level=0, col=0, row=0)
    assert anon_client.get(held_tile).status_code == 200

    # The stored time has one-second steps: the second export must not land in the first's.
    time.sleep(1.1)
    assert client.post(f"/api/images/{image['id']}/export", json={}).status_code == 200
    wait_for_tiles(client, settings, image["id"])
    now = anon_client.get(f"/api/gallery/{image['id']}").json()["zoom"]["annotated"]["url"]
    assert now != held

    stale = anon_client.get(held_tile)
    assert stale.status_code == 404
    assert stale.json() == {"detail": "Image not found."}
    assert anon_client.head(held_tile).status_code == 404
    assert anon_client.get(now.format(level=0, col=0, row=0)).status_code == 200
    bare = f"/api/gallery/{image['id']}/tiles/annotated/0/0_0"
    assert anon_client.get(bare).status_code == 200  # no `v`: served, as the file routes do
    assert anon_client.get(f"{bare}?v=").status_code == 404  # an empty one names no cut


def test_tiles_of_an_unpublished_image_are_404(
    client: TestClient, anon_client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image, _ = published_with_tiles(client, settings, sample_jpeg)
    url = f"/api/gallery/{image['id']}/tiles/annotated/0/0_0"
    assert anon_client.get(url).status_code == 200
    set_published(client, image["id"], False)
    for who in (anon_client, client):  # the owner's session opens nothing on a public route
        resp = who.get(url)
        assert resp.status_code == 404 and resp.json() == {"detail": NOT_FOUND}
    assert tiles_meta(settings, image["id"]) is not None  # still on disk for a republish


def test_tiles_are_404_with_the_gallery_switched_off(
    client: TestClient, settings: Settings, sample_jpeg: Path, fake_solver: FakeSolver
) -> None:
    image, _ = published_with_tiles(client, settings, sample_jpeg)
    off = dataclasses.replace(settings, public_gallery_enabled=False)
    with make_client(off, lambda: fake_solver) as closed:
        resp = closed.get(f"/api/gallery/{image['id']}/tiles/annotated/0/0_0")
        assert resp.status_code == 404 and resp.json() == {"detail": NOT_FOUND}


@pytest.mark.parametrize(
    "path",
    [
        "plain/0/0_0",
        "nope/0/0_0",
        "annotated/99/0_0",
        "annotated/-1/0_0",
        "annotated/0/999_0",
        "annotated/0/0_999",
        "annotated/0/a_b",
        "annotated/0/0_0.jpg",
        "annotated/0/meta.json",
        "annotated/0/..%2F..%2Fmeta.json",
        "annotated/0/1234567_0",
        "annotated/x/0_0",
        "annotated/0/0_0_0",
        "annotated/0/%200_0",
        "annotated/0000/0_0",
        "annotated/00/0_0",
        "annotated/0/00_0",
        "annotated/0/0_00",
        "annotated/\u0660/\u0660_\u0660",
        "..%2Fannotated/0/0_0",
    ],
)
def test_a_tile_that_does_not_exist_is_the_plain_404(
    client: TestClient, anon_client: TestClient, settings: Settings, sample_jpeg: Path, path: str
) -> None:
    image, _ = published_with_tiles(client, settings, sample_jpeg)
    resp = anon_client.get(f"/api/gallery/{image['id']}/tiles/{path}")
    assert resp.status_code == 404, resp.text
    # An encoded slash matches no route at all and gets the framework's own 404.
    assert resp.json() == {"detail": "Not Found" if "%2F" in path else NOT_FOUND}
    assert str(settings.data_dir) not in resp.text


@pytest.mark.parametrize("kind", ["thumb", "preview", "annotated-preview", "export"])
def test_a_gallery_file_the_browser_still_has_is_not_sent_again(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path, kind: str
) -> None:
    # "public, no-cache" makes the browser ask every time; the answer must be a 304, not the
    # file again. (The route's comment promised this; nothing made it so before #303.)
    image = published_image(client, sample_jpeg)
    url = f"/api/gallery/{image['id']}/files/{kind}"
    first = anon_client.get(url)
    etag = first.headers["etag"]
    for sent in (etag, f"W/{etag}", f'"something-else", {etag}', "*"):
        again = anon_client.get(url, headers={"If-None-Match": sent})
        assert again.status_code == 304 and again.content == b"", sent
        assert again.headers["etag"] == etag
        assert again.headers["cache-control"] == "public, no-cache"
    changed = anon_client.get(url, headers={"If-None-Match": '"an-older-file"'})
    assert changed.status_code == 200 and changed.content == first.content
    set_published(client, image["id"], False)
    gone = anon_client.get(url, headers={"If-None-Match": etag})
    assert gone.status_code == 404  # a kept copy is refused once the image is unpublished


@pytest.mark.parametrize("kind", ["thumb", "preview", "annotated-preview", "export"])
def test_a_head_or_a_range_for_a_file_the_browser_still_has_is_a_304_too(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path, kind: str
) -> None:
    # #343, left over from #332. If-None-Match is settled before Range (RFC 9110 § 13.2.2): a
    # browser resuming or probing a file it already holds is told so, with no body and no 206.
    image = published_image(client, sample_jpeg)
    url = f"/api/gallery/{image['id']}/files/{kind}"
    first = anon_client.get(url)
    etag = first.headers["etag"]
    head = anon_client.head(url, headers={"If-None-Match": etag})
    assert head.status_code == 304 and head.headers["etag"] == etag
    ranged = anon_client.get(url, headers={"If-None-Match": etag, "Range": "bytes=0-9"})
    assert ranged.status_code == 304 and ranged.content == b""
    assert "content-range" not in ranged.headers
    # Without a copy to match, each is what it would be anyway.
    assert anon_client.head(url, headers={"If-None-Match": '"an-older-file"'}).status_code == 200
    part = anon_client.get(url, headers={"If-None-Match": '"an-older-file"', "Range": "bytes=0-9"})
    assert part.status_code == 206 and part.content == first.content[:10]


def test_a_tile_that_vanished_from_disk_is_the_plain_404(
    client: TestClient, anon_client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image, meta = published_with_tiles(client, settings, sample_jpeg)
    set_dir = tiles_dir(settings, image["id"], "annotated")
    (set_dir / "0" / "0_0.jpg").unlink()
    top = set_dir / str(meta.levels - 1) / "0_0.jpg"
    top.unlink()
    top.mkdir()  # not a file any more
    for tile in ("0/0_0", f"{meta.levels - 1}/0_0"):
        resp = anon_client.get(f"/api/gallery/{image['id']}/tiles/annotated/{tile}")
        assert resp.status_code == 404 and resp.json() == {"detail": NOT_FOUND}, tile


def test_a_file_gone_between_the_check_and_the_read_is_the_plain_404(tmp_path: Path) -> None:
    # The routes look before they call _file; an image deleted in that instant must still be
    # the gallery's 404, not a 500 with a traceback in the log.
    from fastapi import HTTPException
    from starlette.requests import Request

    from app.api.gallery import _file

    request = Request({"type": "http", "method": "GET", "headers": []})
    (tmp_path / "a-directory.jpg").mkdir()
    for path in (tmp_path / "gone.jpg", tmp_path / "a-directory.jpg"):
        with pytest.raises(HTTPException) as caught:
            _file(request, path, "image/jpeg")
        assert (caught.value.status_code, caught.value.detail) == (404, NOT_FOUND)
    (tmp_path / "there.jpg").write_bytes(b"x")
    assert _file(request, tmp_path / "there.jpg", "image/jpeg").status_code == 200


# -- the unlabelled tile set, behind public_plain_zoom (#303) ----------------------------


@contextmanager
def zoom_app(
    settings: Settings, fake_solver: FakeSolver, on: bool = True
) -> Iterator[tuple[TestClient, Settings]]:
    """A signed-in app on the usual data directory with the unlabelled-zoom setting as given."""
    chosen = dataclasses.replace(settings, public_plain_zoom=on)
    with make_client(chosen, lambda: fake_solver) as app_client:
        login(app_client)
        yield app_client, chosen


def wait_idle(client: TestClient, timeout: float = 15.0) -> None:
    """Until the tile worker has nothing queued and nothing in hand."""
    worker = client.app.state.tile_worker  # type: ignore[attr-defined]
    deadline = time.monotonic() + timeout
    quiet = 0
    while quiet < 3:  # the lock is free for a moment between an image's two cuts
        idle = worker._queue.empty() and not worker._queued and not worker.lock.locked()
        quiet = quiet + 1 if idle and worker._queue._unfinished_tasks == 0 else 0
        if time.monotonic() > deadline:
            raise AssertionError("the tile worker did not come to rest")
        time.sleep(0.02)


def plain_meta(settings: Settings, image_id: str) -> TileSetMeta | None:
    return read_meta(tiles_dir(settings, image_id, "plain"))


def test_publishing_cuts_no_unlabelled_set_while_the_setting_is_off(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image = published_image(client, sample_jpeg)
    wait_for_tiles(client, settings, image["id"])
    wait_idle(client)
    assert not tiles_dir(settings, image["id"], "plain").exists()


def test_publishing_cuts_the_unlabelled_set_from_the_untouched_original(
    settings: Settings, fake_solver: FakeSolver, sample_jpeg: Path
) -> None:
    with zoom_app(settings, fake_solver) as (client, on):
        image = exported_image(client, sample_jpeg)
        db: Database = client.app.state.db  # type: ignore[attr-defined]
        rec = db.get_image(image["id"])
        assert rec is not None
        original = on.data_dir / rec.original_path
        before = hashlib.sha256(original.read_bytes()).hexdigest()
        set_published(client, image["id"], True)
        wait_idle(client)
        meta = plain_meta(on, image["id"])
        assert meta is not None and plain_is_current(on, rec)
        assert (meta.width, meta.height) == (image["width"], image["height"])
        assert tiles_meta(on, image["id"]) is not None  # and the annotated set as before
        assert hashlib.sha256(original.read_bytes()).hexdigest() == before


def test_start_up_cuts_a_missing_unlabelled_set_and_removes_one_nobody_may_see(
    settings: Settings, fake_solver: FakeSolver, sample_jpeg: Path
) -> None:
    with make_client(settings, lambda: fake_solver) as first:  # the setting is off
        login(first)
        image = published_image(first, sample_jpeg)
        wait_for_tiles(first, settings, image["id"])
        wait_idle(first)
    assert plain_meta(settings, image["id"]) is None
    with zoom_app(settings, fake_solver) as (second, _):  # switched on between two runs
        wait_idle(second)
        assert plain_meta(settings, image["id"]) is not None
    with zoom_app(settings, fake_solver, on=False) as (third, _):  # and off again
        wait_idle(third)
        assert not tiles_dir(settings, image["id"], "plain").exists()
        assert tiles_meta(settings, image["id"]) is not None


def test_an_export_recuts_the_annotated_set_and_not_the_unlabelled_one(
    settings: Settings, fake_solver: FakeSolver, sample_jpeg: Path
) -> None:
    with zoom_app(settings, fake_solver) as (client, on):
        image = published_image(client, sample_jpeg)
        wait_idle(client)
        meta_file = tiles_dir(on, image["id"], "plain") / "meta.json"
        cut_at = meta_file.stat().st_mtime_ns
        first = tiles_meta(on, image["id"])
        assert client.post(f"/api/images/{image['id']}/export", json={}).status_code == 200
        wait_for_tiles(client, on, image["id"])
        wait_idle(client)
        again = tiles_meta(on, image["id"])
        assert first is not None and again is not None and again.source != first.source
        assert meta_file.stat().st_mtime_ns == cut_at


def test_an_original_that_cannot_be_read_costs_only_the_unlabelled_set(
    settings: Settings,
    fake_solver: FakeSolver,
    sample_jpeg: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    with zoom_app(settings, fake_solver) as (client, on):
        image = exported_image(client, sample_jpeg)
        db: Database = client.app.state.db  # type: ignore[attr-defined]
        rec = db.get_image(image["id"])
        assert rec is not None
        (on.data_dir / rec.original_path).write_bytes(b"not a picture")
        with caplog.at_level(logging.ERROR, logger="app.tile_worker"):
            set_published(client, image["id"], True)
            wait_for_tiles(client, on, image["id"])
            wait_idle(client)
        assert plain_meta(on, image["id"]) is None
        # The line names the image, not where it lives; the traceback under it may.
        failures = [r.getMessage() for r in caplog.records if r.name == "app.tile_worker"]
        assert failures == [f"tiles: cutting the unlabelled set of {image['id']} failed"]
        # The worker goes on: the next image gets both sets.
        other = published_image(client, sample_jpeg)
        wait_idle(client)
        assert plain_meta(on, other["id"]) is not None


def test_an_unlabelled_set_cut_while_the_setting_went_off_does_not_stay(
    settings: Settings,
    fake_solver: FakeSolver,
    sample_jpeg: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with zoom_app(settings, fake_solver) as (client, on):
        image = exported_image(client, sample_jpeg)
        cutting, release = threading.Event(), threading.Event()

        def slow_cut(img: Any, set_dir: Path, *args: Any, **kwargs: Any) -> TileSetMeta:
            if set_dir.name == "plain":
                cutting.set()
                assert release.wait(10)
            return cut_tiles(img, set_dir, *args, **kwargs)

        monkeypatch.setattr(tile_worker, "cut_tiles", slow_cut)
        set_published(client, image["id"], True)
        assert cutting.wait(10)
        worker = client.app.state.tile_worker  # type: ignore[attr-defined]
        worker._source = SettingsSource(dataclasses.replace(on, public_plain_zoom=False))
        release.set()
        wait_idle(client)
        assert not tiles_dir(on, image["id"], "plain").exists()
        assert tiles_meta(on, image["id"]) is not None


def test_the_item_names_the_unlabelled_tiles_and_a_visitor_gets_them(
    settings: Settings, fake_solver: FakeSolver, sample_jpeg: Path
) -> None:
    with zoom_app(settings, fake_solver) as (client, on):
        image = published_image(client, sample_jpeg)
        wait_for_tiles(client, on, image["id"])
        wait_idle(client)
        with make_client(on, lambda: fake_solver) as visitor:  # no session
            zoom = visitor.get(f"/api/gallery/{image['id']}").json()["zoom"]
            plain = zoom["plain"]
            assert zoom["annotated"] is not None
            assert (plain["width"], plain["height"]) == (image["width"], image["height"])
            assert plain["tile_size"] == 512
            base = f"/api/gallery/{image['id']}/tiles/plain/"
            assert plain["url"].startswith(base + "{level}/{col}_{row}?v=")
            resp = visitor.get(base + "0/0_0")
            assert resp.status_code == 200
            assert resp.headers["content-type"] == "image/jpeg"
            assert resp.headers["cache-control"] == "public, no-cache"
            assert visitor.head(base + "0/0_0").status_code == 200
            assert visitor.get(base + "99/0_0").status_code == 404
            # Unpublished, the unlabelled tiles go with everything else.
            set_published(client, image["id"], False)
            gone = visitor.get(base + "0/0_0")
            assert gone.status_code == 404 and gone.json() == {"detail": NOT_FOUND}


def test_a_visitor_can_download_the_photo_without_labels_and_never_the_upload_itself(
    settings: Settings, fake_solver: FakeSolver, sample_jpeg: Path, tmp_path: Path
) -> None:
    # An upload that carries what a camera or an editor writes into a file.
    tagged = tmp_path / "tagged.jpg"
    exif = Image.Exif()
    exif[0x010F] = "A camera maker"  # Make
    exif[0x013B] = "The owner's name"  # Artist
    with Image.open(sample_jpeg) as picture:
        picture.save(tagged, "JPEG", quality=95, exif=exif, comment=b"A private note")
    with zoom_app(settings, fake_solver) as (client, on):
        image = published_image(client, tagged)
        wait_for_tiles(client, on, image["id"])
        wait_idle(client)
        original = owners_files(on, client, image["id"])["original"]
        assert b"The owner's name" in original and b"A private note" in original
        with make_client(on, lambda: fake_solver) as visitor:  # no session
            item = visitor.get(f"/api/gallery/{image['id']}").json()
            url = item["plain_export_url"]
            assert url.startswith(f"/api/gallery/{image['id']}/files/plain-export?v=")
            resp = visitor.get(url)
            assert resp.status_code == 200 and resp.headers["content-type"] == "image/jpeg"
            assert resp.headers["cache-control"] == "public, no-cache"
            assert 'filename="Orion-Field.jpg"' in resp.headers["content-disposition"]
            # The original's pixels at its size, encoded anew: not the file, and nothing of
            # what the file carried beside the picture.
            assert resp.content != original
            assert b"The owner's name" not in resp.content
            assert b"A private note" not in resp.content
            # Nor does a tile of either set carry the note.
            for tile_set in ("plain", "annotated"):
                tile = visitor.get(f"/api/gallery/{image['id']}/tiles/{tile_set}/0/0_0")
                assert tile.status_code == 200 and b"A private note" not in tile.content
            # Nor anything else made from the upload (#441): the previews, the thumbnail and
            # the annotated export, which without a watermark is the visitor's download.
            for name in ("preview_url", "annotated_preview_url", "export_url", "thumb_url"):
                other = visitor.get(item[name])
                assert other.status_code == 200, name
                assert b"A private note" not in other.content, name
                assert b"The owner's name" not in other.content, name
            with Image.open(io.BytesIO(resp.content)) as got:
                assert got.size == (image["width"], image["height"])
                assert not got.getexif()
            assert not differs(resp.content, original)
            assert visitor.head(url).status_code == 200
            # The annotated download is what it was.
            assert item["export_url"].startswith(f"/api/gallery/{image['id']}/files/export?v=")
            # Unpublished, it goes with everything else.
            set_published(client, image["id"], False)
            gone = visitor.get(url)
            assert gone.status_code == 404 and gone.json() == {"detail": NOT_FOUND}
        # The upload is as it was.
        assert owners_files(on, client, image["id"])["original"] == original


def test_with_a_watermark_the_download_without_labels_is_stamped(
    settings: Settings, fake_solver: FakeSolver, sample_jpeg: Path
) -> None:
    with marked_app(settings, fake_solver, public_plain_zoom=True) as (client, on):
        image = published_image(client, sample_jpeg)
        wait_idle(client)
        original = owners_files(on, client, image["id"])["original"]
        with make_client(on, lambda: fake_solver) as visitor:
            item = visitor.get(f"/api/gallery/{image['id']}").json()
            resp = visitor.get(item["plain_export_url"])
            assert resp.status_code == 200
            assert marks_the_corner(resp.content, original)
        assert owners_files(on, client, image["id"])["original"] == original


def test_with_the_setting_off_an_unlabelled_set_on_disk_is_nobodys_to_see(
    client: TestClient, anon_client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    from app.tiles import plain_source

    image, _ = published_with_tiles(client, settings, sample_jpeg)
    wait_idle(client)
    # As after the setting was switched off and before (or without) the removal.
    with Image.open(sample_jpeg) as picture:
        cut_tiles(
            picture.convert("RGB"),
            tiles_dir(settings, image["id"], "plain"),
            plain_source(settings),
            also=lambda tmp: picture.save(tmp / PLAIN_DOWNLOAD, "JPEG"),
        )
    assert plain_meta(settings, image["id"]) is not None
    for who in (anon_client, client):
        item = who.get(f"/api/gallery/{image['id']}").json()
        zoom = item["zoom"]
        assert zoom["plain"] is None and zoom["annotated"] is not None
        resp = who.get(f"/api/gallery/{image['id']}/tiles/plain/0/0_0")
        assert resp.status_code == 404 and resp.json() == {"detail": NOT_FOUND}
        # Nor its download (#437), which lies in that set.
        assert item["plain_export_url"] is None
        resp = who.get(f"/api/gallery/{image['id']}/files/plain-export")
        assert resp.status_code == 404 and resp.json() == {"detail": NOT_FOUND}
    listed = anon_client.get("/api/gallery").json()["items"][0]
    assert listed["zoom"]["plain"] is None


def test_no_other_set_name_is_served(
    client: TestClient, anon_client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image, _ = published_with_tiles(client, settings, sample_jpeg)
    for name in ("original", "plain", "..", "Annotated"):
        resp = anon_client.get(f"/api/gallery/{image['id']}/tiles/{name}/0/0_0")
        assert resp.status_code == 404, name


# -- the watermark on visitor copies (#303) ----------------------------------------------


@contextmanager
def marked_app(
    settings: Settings, fake_solver: FakeSolver, text: str = "sky.example.test", **more: Any
) -> Iterator[tuple[TestClient, Settings]]:
    """A signed-in app on the usual data directory with the watermark on."""
    chosen = dataclasses.replace(settings, watermark_enabled=True, watermark_text=text, **more)
    with make_client(chosen, lambda: fake_solver) as app_client:
        login(app_client)
        yield app_client, chosen


def marks_the_corner(stamped: bytes, clean: bytes, level: int = 60) -> bool:
    """Whether ``stamped`` differs from ``clean``, beyond re-encoding, in the bottom-right
    quarter and nowhere else."""
    from PIL import ImageChops

    with Image.open(io.BytesIO(stamped)) as a, Image.open(io.BytesIO(clean)) as b:
        assert a.size == b.size
        diff = ImageChops.difference(a.convert("L"), b.convert("L"))
        box = diff.point(lambda v: 255 if v > level else 0).getbbox()
        return box is not None and box[0] > a.width / 2 and box[1] > a.height / 2


def differs(a: bytes, b: bytes, level: int = 60) -> bool:
    """Whether two pictures of one size differ somewhere by more than re-encoding explains."""
    from PIL import ImageChops

    with Image.open(io.BytesIO(a)) as first, Image.open(io.BytesIO(b)) as second:
        assert first.size == second.size
        peak = ImageChops.difference(first.convert("L"), second.convert("L")).getextrema()
        return bool(peak[1] > level)  # type: ignore[operator]


def owners_files(settings: Settings, client: TestClient, image_id: str) -> dict[str, bytes]:
    db: Database = client.app.state.db  # type: ignore[attr-defined]
    rec = db.get_image(image_id)
    assert rec is not None
    out = settings.renders_dir / image_id
    return {
        "preview": (settings.data_dir / rec.preview_path).read_bytes(),
        "annotated-preview": (out / "annotated_preview.jpg").read_bytes(),
        "export": (out / "annotated.jpg").read_bytes(),
        "original": (settings.data_dir / rec.original_path).read_bytes(),
    }


def test_with_a_watermark_every_large_picture_a_visitor_gets_is_stamped(
    settings: Settings, fake_solver: FakeSolver, sample_jpeg: Path
) -> None:
    with marked_app(settings, fake_solver) as (client, on):
        image = published_image(client, sample_jpeg)
        wait_idle(client)
        clean = owners_files(on, client, image["id"])
        with make_client(on, lambda: fake_solver) as visitor:  # no session
            item = visitor.get(f"/api/gallery/{image['id']}").json()
            for kind, url in (
                ("preview", item["preview_url"]),
                ("annotated-preview", item["annotated_preview_url"]),
                ("export", item["export_url"]),
            ):
                assert "?v=" in url, kind
                resp = visitor.get(url)
                assert resp.status_code == 200 and resp.headers["content-type"] == "image/jpeg"
                assert marks_the_corner(resp.content, clean[kind]), kind
            # The zoom is cut from the stamped export: its last tile shows the mark too.
            zoom = item["zoom"]["annotated"]
            col, row = (zoom["width"] - 1) // 512, (zoom["height"] - 1) // 512
            tile = visitor.get(f"/api/gallery/{image['id']}/tiles/annotated/0/{col}_{row}")
            assert tile.status_code == 200
            with Image.open(io.BytesIO(clean["export"])) as export:
                corner = io.BytesIO()
                export.crop((col * 512, row * 512, export.width, export.height)).save(
                    corner, "JPEG", quality=95
                )
            assert differs(tile.content, corner.getvalue())
            # The small thumbnail stays as it is.
            thumb = visitor.get(item["thumb_url"])
            assert thumb.status_code == 200
        # And the owner's own files are what they were: on disk and through the owner's routes.
        assert owners_files(on, client, image["id"]) == clean
        assert client.get(f"/api/images/{image['id']}/files/preview").content == clean["preview"]
        owner_export = client.get(f"/api/images/{image['id']}/export")
        assert owner_export.status_code == 200 and owner_export.content == clean["export"]


def test_an_image_with_no_stamped_previews_yet_is_not_in_the_gallery(
    settings: Settings,
    fake_solver: FakeSolver,
    sample_jpeg: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def never(*args: Any, **kwargs: Any) -> None:
        raise OSError(28, "No space left on device")

    with marked_app(settings, fake_solver) as (client, on):
        ready = published_image(client, sample_jpeg)
        wait_idle(client)
        monkeypatch.setattr(tile_worker, "make_previews", never)
        waiting = published_image(client, sample_jpeg)  # published, exported, never stamped
        wait_idle(client)
        with make_client(on, lambda: fake_solver) as visitor:
            assert list_ids(visitor, "/api/gallery") == [ready["id"]]
            base = f"/api/gallery/{waiting['id']}"
            for url in (
                base,
                f"{base}/files/preview",
                f"{base}/files/annotated-preview",
                f"{base}/files/export",
                f"{base}/files/thumb",
                f"{base}/tiles/annotated/0/0_0",
                f"{base}/neighbours",
            ):
                resp = visitor.get(url)
                assert resp.status_code == 404 and resp.json() == {"detail": NOT_FOUND}, url
            around = visitor.get(f"/api/gallery/{ready['id']}/neighbours").json()
            # No way to step to it; the count is of the list's rows, as documented.
            assert around == {
                "previous": None,
                "next": None,
                "previous_path": None,
                "next_path": None,
                "position": 2,
                "total": 2,
            }
        # The owner still has it, unchanged.
        assert client.get(f"/api/images/{waiting['id']}").json()["published"] is True


def test_until_the_stamped_download_exists_there_is_none(
    settings: Settings,
    fake_solver: FakeSolver,
    sample_jpeg: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def never(*args: Any, **kwargs: Any) -> None:
        raise OSError(28, "No space left on device")

    with marked_app(settings, fake_solver) as (client, on):
        monkeypatch.setattr(tile_worker, "write_download", never)
        image = published_image(client, sample_jpeg)
        wait_idle(client)
        with make_client(on, lambda: fake_solver) as visitor:
            item = visitor.get(f"/api/gallery/{image['id']}").json()
            assert item["export_url"] is None
            assert item["zoom"] == {"annotated": None, "plain": None}
            assert visitor.get(item["annotated_preview_url"]).status_code == 200
            gone = visitor.get(f"/api/gallery/{image['id']}/files/export")
            assert gone.status_code == 404 and gone.json() == {"detail": NOT_FOUND}


def test_copies_stamped_with_the_old_text_are_served_until_the_new_ones_are_in(
    settings: Settings,
    fake_solver: FakeSolver,
    sample_jpeg: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with marked_app(settings, fake_solver, "first") as (client, _):
        image = published_image(client, sample_jpeg)
        wait_idle(client)
        old = client.get(f"/api/gallery/{image['id']}").json()
    real_previews, real_download = tile_worker.make_previews, tile_worker.write_download  # type: ignore[attr-defined]

    def never(*args: Any, **kwargs: Any) -> None:
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(tile_worker, "make_previews", never)
    with marked_app(settings, fake_solver, "second") as (client, _):
        wait_idle(client)  # the start-up pass tried, and could not, re-make them
        item = client.get(f"/api/gallery/{image['id']}").json()
        assert item["annotated_preview_url"] == old["annotated_preview_url"]
        assert item["export_url"] == old["export_url"]
        assert client.get(item["annotated_preview_url"]).status_code == 200
        assert client.get(item["export_url"]).status_code == 200
        assert item["zoom"]["annotated"] is None  # tiles are served only when current
        monkeypatch.setattr(tile_worker, "make_previews", real_previews)
        monkeypatch.setattr(tile_worker, "write_download", real_download)
        # Queued from inside the app, as it always is: a publish queues the image's work.
        set_published(client, image["id"], False)
        set_published(client, image["id"], True)
        wait_idle(client)
        fresh = client.get(f"/api/gallery/{image['id']}").json()
        assert fresh["annotated_preview_url"] != old["annotated_preview_url"]
        assert fresh["preview_url"] != old["preview_url"]
        assert fresh["export_url"] != old["export_url"]
        assert fresh["zoom"]["annotated"] is not None


def test_an_image_whose_stamped_preview_was_deleted_is_not_in_the_gallery(
    settings: Settings, fake_solver: FakeSolver, sample_jpeg: Path
) -> None:
    # #343: its meta.json alone no longer makes a stamped set; the picture would have been a 404.
    with marked_app(settings, fake_solver) as (client, on):
        image = published_image(client, sample_jpeg)
        wait_idle(client)
        with make_client(on, lambda: fake_solver) as visitor:
            assert [i["id"] for i in visitor.get("/api/gallery").json()["items"]] == [image["id"]]
            (on.renders_dir / image["id"] / "public" / "previews" / "preview.jpg").unlink()
            assert visitor.get("/api/gallery").json()["items"] == []
            assert visitor.get(f"/api/gallery/{image['id']}").status_code == 404


def test_without_a_watermark_the_gallery_serves_the_owners_files_as_before(
    client: TestClient, anon_client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image = published_image(client, sample_jpeg)
    wait_idle(client)
    clean = owners_files(settings, client, image["id"])
    item = anon_client.get(f"/api/gallery/{image['id']}").json()
    base = f"/api/gallery/{image['id']}/files"
    v = quote(image["exported_at"])
    assert item["preview_url"] == f"{base}/preview"
    assert item["annotated_preview_url"] == f"{base}/annotated-preview?v={v}"
    assert item["export_url"] == f"{base}/export?v={v}"
    for kind in ("preview", "annotated-preview", "export"):
        assert anon_client.get(f"{base}/{kind}").content == clean[kind], kind
    assert not (settings.renders_dir / image["id"] / "public").exists()


def test_the_image_page_of_a_picture_not_yet_stamped_is_the_plain_shell(
    tmp_path: Path, sample_jpeg: Path, fake_solver: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api.gallery import visible_image
    from tests.conftest import make_settings

    def never(*args: Any, **kwargs: Any) -> None:
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(tile_worker, "make_previews", never)
    on = make_settings(tmp_path, watermark_enabled=True, watermark_text="sky")
    with make_client(on, lambda: fake_solver) as client:
        login(client)
        image = published_image(client, sample_jpeg)
        wait_idle(client)
        db: Database = client.app.state.db  # type: ignore[attr-defined]
        # The one rule the head tags and the sitemap ask too.
        assert visible_image(on, db, image["id"]) is None
        off = dataclasses.replace(on, watermark_enabled=False)
        assert visible_image(off, db, image["id"]) is not None


def test_everything_public_follows_the_one_rule_for_an_image_not_yet_stamped(
    settings: Settings,
    fake_solver: FakeSolver,
    sample_jpeg: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The sitemap, the catalogue pages and the gallery's own head tags must not point at a
    picture the gallery does not show."""
    from app import seo

    def never(*args: Any, **kwargs: Any) -> None:
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(tile_worker, "make_previews", never)
    with marked_app(settings, fake_solver) as (client, on):
        waiting = published_image(client, sample_jpeg)
        wait_idle(client)
        db: Database = client.app.state.db  # type: ignore[attr-defined]
        with make_client(on, lambda: fake_solver) as visitor:
            assert waiting["id"] not in visitor.get("/sitemap.xml").text
            messier = visitor.get("/api/gallery/catalogues/messier").json()
            assert waiting["id"] not in json.dumps(messier)
        head = seo.gallery_head_for(on, db, "http://x")
        assert head is not None and "og:image" not in head.tags


def test_the_link_preview_picture_gets_a_new_address_with_the_watermark(
    settings: Settings, fake_solver: FakeSolver, sample_jpeg: Path
) -> None:
    """A link-preview service keeps a picture by its address for weeks. Stamped, it must be
    another address than the clean one had."""
    from app import seo

    with marked_app(settings, fake_solver) as (client, on):
        image = published_image(client, sample_jpeg)
        wait_idle(client)
        db: Database = client.app.state.db  # type: ignore[attr-defined]
        item = client.get(f"/api/gallery/{image['id']}").json()
        ref = item["path"].removeprefix("/gallery/")  # the page's own address (#449)
        for head in (
            seo.image_head_for(on, db, "http://x", ref),
            seo.gallery_head_for(on, db, "http://x"),
        ):
            assert isinstance(head, seo.Head)
            assert f'content="http://x{item["annotated_preview_url"]}"' in head.tags
        clean = seo.image_head_for(settings, db, "http://x", ref)
        assert isinstance(clean, seo.Head) and item["annotated_preview_url"] not in clean.tags
        # The tiles' addresses name the stamp too.
        with make_client(settings, lambda: fake_solver) as plain_app:
            login(plain_app)
            wait_idle(plain_app)
            unmarked = plain_app.get(f"/api/gallery/{image['id']}").json()
        assert unmarked["zoom"]["annotated"]["url"] != item["zoom"]["annotated"]["url"]


def test_a_watermark_that_is_on_but_unusable_shows_nothing_rather_than_clean_pictures(
    client: TestClient, settings: Settings, fake_solver: FakeSolver, sample_jpeg: Path
) -> None:
    image = published_image(client, sample_jpeg)
    wait_idle(client)
    blocked = dataclasses.replace(settings, watermark_enabled=True, watermark_text="")
    with make_client(blocked, lambda: fake_solver) as visitor:
        assert list_ids(visitor, "/api/gallery") == []
        for url in (
            f"/api/gallery/{image['id']}",
            f"/api/gallery/{image['id']}/files/preview",
            f"/api/gallery/{image['id']}/files/export",
            f"/api/gallery/{image['id']}/tiles/annotated/0/0_0",
        ):
            resp = visitor.get(url)
            assert resp.status_code == 404 and resp.json() == {"detail": NOT_FOUND}, url


def test_no_download_link_while_the_stamped_download_file_is_missing(
    settings: Settings, fake_solver: FakeSolver, sample_jpeg: Path
) -> None:
    # #333: the set's meta.json alone would have offered a link that answers 404.
    from app.public_files import download_dir

    with marked_app(settings, fake_solver) as (client, on):
        image = published_image(client, sample_jpeg)
        wait_idle(client)
        with make_client(on, lambda: fake_solver) as visitor:
            assert visitor.get(f"/api/gallery/{image['id']}").json()["export_url"]
            (download_dir(on, image["id"]) / "annotated.jpg").unlink()
            assert visitor.get(f"/api/gallery/{image['id']}").json()["export_url"] is None
            assert visitor.get("/api/gallery").json()["items"][0]["export_url"] is None


# --- readable addresses (#449) ----------------------------------------------------------------


def address_of(client: TestClient, image_id: str) -> str:
    path: str = client.get(f"/api/gallery/{image_id}").json()["path"]
    return path


def test_every_item_names_its_address_and_an_address_finds_its_item(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path
) -> None:
    image = published_image(client, sample_jpeg)
    hidden = exported_image(client, sample_jpeg)  # never published
    x = image["id"]
    assert client.put(f"/api/images/{x}/title", json={"title": "Orion Field"}).status_code == 200
    path = f"/gallery/orion-field-{x[:8]}"
    assert [item["path"] for item in anon_client.get("/api/gallery").json()["items"]] == [path]
    by_id = anon_client.get(f"/api/gallery/{x}").json()
    assert by_id["path"] == path and by_id["id"] == x
    # The last part of an address reads as the id does: whatever its words or its case.
    for ref in (f"orion-field-{x[:8]}", f"Whatever-{x[:8].upper()}", x[:8], x.upper()):
        assert anon_client.get(f"/api/gallery/{ref}").json() == by_id, ref
    assert anon_client.head(f"/api/gallery/orion-field-{x[:8]}").status_code == 200
    # No such image, and one a visitor may not see: the one 404, by address as by id.
    gone = anon_client.get("/api/gallery/nope")
    for ref in (
        "orion-field-00000000",
        "orion-field",
        f"orion-field-{x[:7]}",
        hidden["id"],
        f"x-{hidden['id'][:8]}",
    ):
        resp = anon_client.get(f"/api/gallery/{ref}")
        assert (resp.status_code, resp.json()) == (404, gone.json()), ref
    # What hangs off an image takes the whole id only: the app has it from the item.
    assert anon_client.get(f"/api/gallery/orion-field-{x[:8]}/neighbours").status_code == 404
    assert anon_client.get(f"/api/gallery/orion-field-{x[:8]}/files/thumb").status_code == 404
    # A rename changes the words; the old ones still find it.
    assert client.put(f"/api/images/{x}/title", json={"title": "星雲"}).status_code == 200
    assert address_of(anon_client, x) == f"/gallery/{x[:8]}"
    assert anon_client.get(f"/api/gallery/orion-field-{x[:8]}").json()["id"] == x


def test_neighbours_name_their_addresses(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path
) -> None:
    older = published_image(client, sample_jpeg)
    newer = published_image(client, sample_jpeg)
    around = neighbours(anon_client, newer["id"])
    assert around["previous"] is None and around["previous_path"] is None
    assert around["next"] == older["id"]
    assert around["next_path"] == address_of(anon_client, older["id"])
    around = neighbours(anon_client, older["id"])
    assert around["previous_path"] == address_of(anon_client, newer["id"])
    assert around["next_path"] is None
