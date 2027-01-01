"""Deleting several photos in one step (#513): by a list of ids and nothing else, with the
numbers first and the write held to them."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import storage
from app.api import images as images_api
from app.config import Settings
from app.db import Database
from app.models import SolveStatus
from app.storage import image_dir, render_dir
from tests.conftest import login, make_client, numbers, publish_exported, seed_image

URL = "/api/images/delete"
MOVED = "The photos have changed since they were counted. Check the numbers again."


@pytest.fixture
def db(settings: Settings) -> Database:
    db = Database(settings.db_path)
    settings.ensure_dirs()
    db.init()
    return db


@pytest.fixture
def client(settings: Settings, db: Database) -> Iterator[TestClient]:
    with make_client(settings, lambda: None) as c:
        login(c)
        yield c


def _photos(settings: Settings, db: Database) -> list[str]:
    """Two published with exports, one failed, one being solved."""
    publish_exported(settings, db, "live-1")
    publish_exported(settings, db, "live-2")
    seed_image(settings, db, "failed", width=60)
    db.update_image("failed", {"solve_status": SolveStatus.FAILED.value})
    seed_image(settings, db, "solving", width=60)
    db.update_image("solving", {"solve_status": SolveStatus.SOLVING.value})
    return ["live-1", "live-2", "failed", "solving"]


def _ids(db: Database) -> set[str]:
    with db.connect() as conn:
        return {r["id"] for r in conn.execute("SELECT id FROM images").fetchall()}


def _forgotten(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> list[str]:
    seen: list[str] = []
    state: Any = client.app.state  # type: ignore[attr-defined]
    monkeypatch.setattr(state.tile_worker, "forget", seen.append)
    return seen


def test_counts_first_then_deletes_exactly_those_photos_and_their_files(
    client: TestClient, settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    _photos(settings, db)
    forgotten = _forgotten(client, monkeypatch)
    chosen = ["live-1", "failed", "solving", "no-such-photo"]
    counted = client.post(URL, json={"ids": chosen, "dry_run": True})
    assert (counted.status_code, numbers(counted.json())) == (
        200,
        {"matched": 3, "published": 1, "applied": False},
    )
    assert _ids(db) == {"live-1", "live-2", "failed", "solving"} and forgotten == []
    assert image_dir(settings, "live-1").is_dir()

    done = client.post(URL, json={"ids": chosen, "expect": {"matched": 3, "published": 1}})
    assert (done.status_code, numbers(done.json())) == (
        200,
        {"matched": 3, "published": 1, "applied": True},
    )
    assert _ids(db) == {"live-2"}
    assert sorted(forgotten) == ["failed", "live-1", "solving"]
    for gone in ("live-1", "failed", "solving"):
        assert not image_dir(settings, gone).exists() and not render_dir(settings, gone).exists()
    assert image_dir(settings, "live-2").is_dir() and render_dir(settings, "live-2").is_dir()
    assert "live" not in done.text and str(settings.data_dir) not in done.text


def test_the_same_numbers_over_other_photos_delete_nothing(
    client: TestClient, settings: Settings, db: Database
) -> None:
    """One photo unpublished and another published since the count: the numbers agree and
    the photos behind them do not, which the dry run's mark tells (#524)."""
    ids = _photos(settings, db)
    counted = client.post(URL, json={"ids": ids, "dry_run": True}).json()
    expect = {k: counted[k] for k in ("matched", "published", "seen")}
    db.update_image("live-2", {"published": False})
    db.update_image("failed", {"published": True})
    assert numbers(client.post(URL, json={"ids": ids, "dry_run": True}).json()) == numbers(counted)
    late = client.post(URL, json={"ids": ids, "expect": expect})
    assert (late.status_code, late.json()["detail"]) == (409, MOVED)
    assert len(_ids(db)) == 4 and image_dir(settings, "failed").is_dir()
    # Put back as they were counted, the same mark lets the delete through.
    db.update_image("live-2", {"published": True})
    db.update_image("failed", {"published": False})
    assert client.post(URL, json={"ids": ids, "expect": expect}).status_code == 200
    assert _ids(db) == set()


def test_a_write_whose_numbers_moved_deletes_nothing(
    client: TestClient, settings: Settings, db: Database
) -> None:
    ids = _photos(settings, db)
    expect = {"matched": 4, "published": 2}
    db.update_image("live-2", {"published": False})  # unpublished elsewhere since the count
    late = client.post(URL, json={"ids": ids, "expect": expect})
    assert (late.status_code, late.json()["detail"]) == (409, MOVED)
    assert len(_ids(db)) == 4 and image_dir(settings, "failed").is_dir()
    assert db.delete_image("failed")  # and one deleted elsewhere
    late = client.post(URL, json={"ids": ids, "expect": {"matched": 4, "published": 1}})
    assert late.status_code == 409 and len(_ids(db)) == 3


def test_only_a_list_of_ids_names_what_goes(
    client: TestClient, settings: Settings, db: Database
) -> None:
    ids = _photos(settings, db)
    bodies: tuple[dict[str, Any], ...] = (
        {},
        {"dry_run": True},
        {"ids": None},
        {"ids": []},
        {"ids": [f"id-{n}" for n in range(501)]},
        {"ids": ["failed", "failed"]},
        {"ids": "failed"},
        {"ids": ids, "expect": {"matched": 4}},
        {"ids": ids, "published": True},
        {"ids": ids},  # a delete says what it expects to find: there is no undo
        {"ids": ids, "dry_run": False},
    )
    for body in bodies:
        assert client.post(URL, json=body).status_code == 422, body
    assert len(_ids(db)) == 4
    # The list's filters mean nothing here: with them on the address, still only the ids go.
    done = client.post(
        URL,
        json={"ids": ["failed"], "expect": {"matched": 1, "published": 0}},
        params={"published": "true", "q": "live"},
    )
    assert numbers(done.json()) == {"matched": 1, "published": 0, "applied": True}
    assert _ids(db) == {"live-1", "live-2", "solving"}


def test_one_photos_files_failing_to_go_does_not_stop_the_rest(
    client: TestClient, settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    _photos(settings, db)
    real = storage.delete_image_files

    def flaky(settings: Settings, image_id: str) -> None:
        if image_id == "live-1":
            raise OSError("the disk is unhappy")
        real(settings, image_id)

    monkeypatch.setattr(images_api, "delete_image_files", flaky)
    body = {"ids": ["live-1", "live-2", "failed"], "expect": {"matched": 3, "published": 2}}
    done = client.post(URL, json=body)
    assert (done.status_code, done.json()["matched"]) == (200, 3)
    assert _ids(db) == {"solving"}
    assert not image_dir(settings, "live-2").exists() and not image_dir(settings, "failed").exists()
    assert "unhappy" not in done.text


def test_files_that_stay_on_disk_are_counted_in_the_log(
    client: TestClient,
    settings: Settings,
    db: Database,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Removing a folder does not raise when a file in it will not go: it logs and carries
    on. The route's own line must not then say that nothing was left behind."""
    _photos(settings, db)
    real = storage.delete_image_files

    def leaves_one(settings: Settings, image_id: str) -> None:
        if image_id != "live-1":
            real(settings, image_id)

    monkeypatch.setattr(images_api, "delete_image_files", leaves_one)
    body = {"ids": ["live-1", "failed"], "expect": {"matched": 2, "published": 1}}
    with caplog.at_level("INFO", logger="app.api.images"):
        assert client.post(URL, json=body).status_code == 200
    assert "2 photos deleted; 1 left files behind" in caplog.text
    assert "live-1" not in caplog.text


def test_signed_out_is_refused(settings: Settings, db: Database) -> None:
    _photos(settings, db)
    with make_client(settings, lambda: None) as anon:
        resp = anon.post(URL, json={"ids": ["failed"], "expect": {"matched": 1, "published": 0}})
    assert resp.status_code == 401 and len(_ids(db)) == 4
