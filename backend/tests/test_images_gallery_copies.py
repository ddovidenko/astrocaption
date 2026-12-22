"""The owner's view of each image's gallery copies, and the retries (#333)."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import tile_worker
from tests.conftest import list_ids
from tests.test_gallery import exported_image, published_image, set_published, wait_idle

OK = {"state": "ok", "effect": None}
FAILED = {"state": "failed", "effect": "no_zoom"}
PREPARING = {"state": "preparing", "effect": "no_zoom"}
SECRETS = ("/srv/", "No space")


def gallery_of(client: TestClient, image_id: str) -> Any:
    return client.get(f"/api/images/{image_id}").json()["gallery"]


def break_cuts(monkeypatch: pytest.MonkeyPatch) -> None:
    def full_disk(*args: Any, **kwargs: Any) -> Any:
        raise OSError(28, "No space left on device", "/srv/data/renders/x")

    monkeypatch.setattr(tile_worker, "cut_tiles", full_disk)
    monkeypatch.setattr(tile_worker, "RETRY_DELAY_SECONDS", 0.01)


def wait_for_gallery(client: TestClient, image_id: str, state: str, timeout: float = 10.0) -> Any:
    deadline = time.monotonic() + timeout
    while True:
        seen = gallery_of(client, image_id)
        if seen is not None and seen["state"] == state:
            return seen
        if time.monotonic() > deadline:
            raise AssertionError(f"still {seen}, not {state}")
        time.sleep(0.02)


def failed_image(
    client: TestClient, sample_jpeg: Path, monkeypatch: pytest.MonkeyPatch
) -> dict[str, Any]:
    """A published image whose tiles could not be cut, past its automatic retry."""
    break_cuts(monkeypatch)
    image = published_image(client, sample_jpeg)
    assert wait_for_gallery(client, image["id"], "failed") == FAILED
    return image


def test_an_unpublished_image_has_no_gallery_state(client: TestClient, sample_jpeg: Path) -> None:
    image = exported_image(client, sample_jpeg)
    assert image["gallery"] is None
    assert client.get("/api/images").json()["items"][0]["gallery"] is None


def test_a_published_image_reports_its_copies(client: TestClient, sample_jpeg: Path) -> None:
    image = published_image(client, sample_jpeg)
    assert image["gallery"] in (PREPARING, OK)  # the publish's own answer
    wait_idle(client)
    assert gallery_of(client, image["id"]) == OK
    assert client.get("/api/images").json()["items"][0]["gallery"] == OK
    renamed = client.put(f"/api/images/{image['id']}/title", json={"title": "Orion again"})
    assert renamed.json()["gallery"] == OK


def test_a_failed_cut_is_reported_without_its_reason(
    client: TestClient, sample_jpeg: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    image = failed_image(client, sample_jpeg, monkeypatch)
    answers = [
        client.get(f"/api/images/{image['id']}"),
        client.get("/api/images"),
        client.get("/api/images", params={"gallery": "not_ready"}),
        client.get("/api/images/gallery-problems"),
        client.post(f"/api/images/{image['id']}/gallery-retry"),
        client.post("/api/images/gallery-retry"),
    ]
    for answer in answers:
        assert answer.status_code == 200, answer.text
        assert not any(secret in answer.text for secret in SECRETS), answer.text


def test_gallery_problems_counts_and_the_filter_lists_them(
    client: TestClient, sample_jpeg: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fine = published_image(client, sample_jpeg)
    wait_idle(client)
    assert gallery_of(client, fine["id"]) == OK
    broken = failed_image(client, sample_jpeg, monkeypatch)
    assert client.get("/api/images/gallery-problems").json() == {"failed": 1, "preparing": 0}
    assert list_ids(client, "/api/images", gallery="not_ready") == [broken["id"]]
    assert set(list_ids(client, "/api/images")) == {fine["id"], broken["id"]}


def test_the_filter_lists_nothing_when_all_is_well(client: TestClient, sample_jpeg: Path) -> None:
    published_image(client, sample_jpeg)
    wait_idle(client)
    body = client.get("/api/images", params={"gallery": "not_ready"}).json()
    assert body == {"items": [], "next": None}
    assert client.get("/api/images", params={"gallery": "everything"}).status_code == 422


def test_retry_one_and_retry_all(
    client: TestClient, sample_jpeg: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    image = failed_image(client, sample_jpeg, monkeypatch)
    monkeypatch.setattr(tile_worker, "RETRY_DELAY_SECONDS", 60)  # so "preparing" holds still
    retried = client.post(f"/api/images/{image['id']}/gallery-retry")
    assert retried.status_code == 200 and retried.json()["gallery"] == PREPARING
    # Still listed while it is tried again, and still there when that fails too.
    assert list_ids(client, "/api/images", gallery="not_ready") == [image["id"]]
    assert client.get("/api/images/gallery-problems").json() == {"failed": 0, "preparing": 1}
    assert client.post("/api/images/gallery-retry").json() == {"queued": 0}  # none given up on

    monkeypatch.undo()  # the disk has room again
    assert client.post(f"/api/images/{image['id']}/gallery-retry").status_code == 200
    assert wait_for_gallery(client, image["id"], "ok") == OK
    assert client.get("/api/images/gallery-problems").json() == {"failed": 0, "preparing": 0}


def test_a_retry_that_fails_again_is_back_under_not_ready_as_failed(
    client: TestClient, sample_jpeg: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # #355: the owner is looking at the "not ready" list, presses Retry, and the disk is
    # still full. The image never leaves that list: being made, then given up on again.
    image = failed_image(client, sample_jpeg, monkeypatch)
    attempts: list[int] = []

    def still_full(*args: Any, **kwargs: Any) -> Any:
        attempts.append(1)
        raise OSError(28, "No space left on device", "/srv/data/renders/x")

    monkeypatch.setattr(tile_worker, "cut_tiles", still_full)
    retried = client.post(f"/api/images/{image['id']}/gallery-retry")
    assert retried.status_code == 200 and retried.json()["gallery"] == PREPARING
    wait_idle(client)
    assert wait_for_gallery(client, image["id"], "failed") == FAILED
    assert len(attempts) == 2  # the retry asked for, and its one automatic retry
    listed = client.get("/api/images", params={"gallery": "not_ready"})
    assert [(item["id"], item["gallery"]) for item in listed.json()["items"]] == [
        (image["id"], FAILED)
    ]
    assert client.get("/api/images/gallery-problems").json() == {"failed": 1, "preparing": 0}
    for secret in SECRETS:
        assert secret not in listed.text


def test_retry_all_queues_every_failed_image(
    client: TestClient, sample_jpeg: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = failed_image(client, sample_jpeg, monkeypatch)
    second = failed_image(client, sample_jpeg, monkeypatch)
    monkeypatch.undo()
    assert client.post("/api/images/gallery-retry").json() == {"queued": 2}
    for image in (first, second):
        assert wait_for_gallery(client, image["id"], "ok") == OK


def test_retry_refuses_an_unpublished_image_and_an_unknown_one(
    client: TestClient, sample_jpeg: Path
) -> None:
    image = exported_image(client, sample_jpeg)
    refused = client.post(f"/api/images/{image['id']}/gallery-retry")
    assert refused.status_code == 409 and refused.json() == {"detail": "Publish the image first."}
    assert client.post("/api/images/nope/gallery-retry").status_code == 404


def test_the_new_routes_are_the_owners(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path
) -> None:
    image = published_image(client, sample_jpeg)
    wait_idle(client)
    for answer in (
        anon_client.get("/api/images/gallery-problems"),
        anon_client.post("/api/images/gallery-retry"),
        anon_client.post(f"/api/images/{image['id']}/gallery-retry"),
        anon_client.get("/api/images", params={"gallery": "not_ready"}),
    ):
        assert answer.status_code == 401, answer.request.url
    listed = anon_client.get("/api/gallery").json()["items"]
    assert [item["id"] for item in listed] == [image["id"]] and "gallery" not in listed[0]
    assert "gallery" not in anon_client.get(f"/api/gallery/{image['id']}").json()


def test_an_export_that_fails_after_rendering_queues_a_recut(
    client: TestClient, sample_jpeg: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # #343: the file is replaced and its stamp never written. The set on disk is then old with
    # nothing to queue it, so the export route queues the image on its way out.
    image = published_image(client, sample_jpeg)
    wait_idle(client)
    db = client.app.state.db  # type: ignore[attr-defined]
    worker = client.app.state.tile_worker  # type: ignore[attr-defined]
    real_update, real_enqueue = db.update_image, worker.enqueue
    queued: list[str] = []

    def no_stamp(image_id: str, fields: dict[str, Any], **kwargs: Any) -> Any:
        if "exported_at" in fields:
            raise RuntimeError("database is locked")
        return real_update(image_id, fields, **kwargs)

    def spy(image_id: str) -> None:
        queued.append(image_id)
        real_enqueue(image_id)

    monkeypatch.setattr(db, "update_image", no_stamp)
    monkeypatch.setattr(worker, "enqueue", spy)
    with pytest.raises(RuntimeError, match="database is locked"):
        client.post(f"/api/images/{image['id']}/export", json={})
    assert queued == [image["id"]]
    monkeypatch.undo()
    assert wait_for_gallery(client, image["id"], "ok") == OK


def test_unpublishing_forgets_the_failure(
    client: TestClient, sample_jpeg: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    image = failed_image(client, sample_jpeg, monkeypatch)
    monkeypatch.setattr(tile_worker, "RETRY_DELAY_SECONDS", 60)
    assert set_published(client, image["id"], False).json()["gallery"] is None
    # Remembered, it would be FAILED at once; forgotten, the publish queues it afresh.
    assert set_published(client, image["id"], True).json()["gallery"] == PREPARING
    assert client.get("/api/images/gallery-problems").json() == {"failed": 0, "preparing": 1}


def two_failed_then_the_newer_mended(
    client: TestClient, sample_jpeg: Path, monkeypatch: pytest.MonkeyPatch
) -> tuple[str, str]:
    """Two images given up on; the newer one's copies are then made. (older, newer)."""
    older = failed_image(client, sample_jpeg, monkeypatch)["id"]
    newer = failed_image(client, sample_jpeg, monkeypatch)["id"]
    assert list_ids(client, "/api/images", gallery="not_ready") == [newer, older]
    monkeypatch.undo()  # the disk has room again
    assert client.post(f"/api/images/{newer}/gallery-retry").status_code == 200
    assert wait_for_gallery(client, newer, "ok") == OK
    return older, newer


def test_show_more_under_not_ready_pages_on_after_its_cursor_image_is_mended(
    client: TestClient, sample_jpeg: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The card a page ended on left the set while the owner read it: the next page is still
    # the images below it, not a 410 that folds the list back to the top.
    older, newer = two_failed_then_the_newer_mended(client, sample_jpeg, monkeypatch)
    page = client.get("/api/images", params={"gallery": "not_ready", "before": newer})
    assert page.status_code == 200, page.text
    assert [item["id"] for item in page.json()["items"]] == [older]


def test_show_more_under_not_ready_is_gone_for_a_deleted_cursor(
    client: TestClient, sample_jpeg: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, newer = two_failed_then_the_newer_mended(client, sample_jpeg, monkeypatch)
    assert client.delete(f"/api/images/{newer}").status_code == 204
    page = client.get("/api/images", params={"gallery": "not_ready", "before": newer})
    assert page.status_code == 410
