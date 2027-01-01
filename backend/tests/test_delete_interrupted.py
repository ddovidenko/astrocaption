"""A delete that a restart cut short is finished at the next start (#524): the row goes in
one transaction that also notes the files are still to go, and the note leaves only once the
folders are seen to be gone. Nothing else on disk is ever touched."""

from __future__ import annotations

import asyncio
import threading
import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import storage, tiles
from app.api import images as images_api
from app.config import Settings
from app.db import SCHEMA_VERSION, Database
from app.storage import image_dir, remove_deleted_files, render_dir
from tests.conftest import (
    login,
    make_client,
    publish_exported,
    seed_image,
    upload,
    wait_for_status,
)

URL = "/api/images/delete"


@pytest.fixture
def db(settings: Settings) -> Database:
    db = Database(settings.db_path)
    settings.ensure_dirs()
    db.init()
    return db


def _nothing(settings: Settings, image_id: str) -> None:
    """The process died before this photo's files were reached."""


def test_a_finished_delete_leaves_no_note(settings: Settings, db: Database) -> None:
    for image_id in ("a", "b", "c"):
        publish_exported(settings, db, image_id)
    with make_client(settings, lambda: None) as client:
        login(client)
        assert client.delete("/api/images/a").status_code == 204
        body = {"ids": ["b", "c"], "expect": {"matched": 2, "published": 2}}
        assert client.post(URL, json=body).status_code == 200
        assert client.delete("/api/images/a").status_code == 404
    assert db.files_to_remove() == []


def test_the_next_start_removes_what_an_interrupted_delete_left(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    for image_id in ("one", "many-1", "many-2", "kept"):
        publish_exported(settings, db, image_id)
    monkeypatch.setattr(images_api, "delete_image_files", _nothing)
    with make_client(settings, lambda: None) as client:
        login(client)
        assert client.delete("/api/images/one").status_code == 204
        body = {"ids": ["many-1", "many-2"], "expect": {"matched": 2, "published": 2}}
        assert client.post(URL, json=body).status_code == 200
    gone = ("one", "many-1", "many-2")
    assert sorted(db.files_to_remove()) == sorted(gone)
    assert all(image_dir(settings, g).is_dir() and render_dir(settings, g).is_dir() for g in gone)
    # A folder with no row that no delete named (a restored database, a hand-made copy).
    stray = image_dir(settings, "never-deleted")
    stray.mkdir()
    (stray / "original.jpg").write_bytes(b"the owner's photo")

    with make_client(settings, lambda: None):  # the next start
        pass
    assert db.files_to_remove() == []
    for g in gone:
        assert not image_dir(settings, g).exists() and not render_dir(settings, g).exists()
    assert image_dir(settings, "kept").is_dir() and render_dir(settings, "kept").is_dir()
    assert (stray / "original.jpg").read_bytes() == b"the owner's photo"


def test_files_that_will_not_go_are_tried_again_at_every_start(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    seed_image(settings, db, "stuck", width=60)
    monkeypatch.setattr(images_api, "delete_image_files", _nothing)
    monkeypatch.setattr(storage, "delete_image_files", _nothing)
    with make_client(settings, lambda: None) as client:
        login(client)
        assert client.delete("/api/images/stuck").status_code == 204
    with make_client(settings, lambda: None):
        pass
    assert db.files_to_remove() == ["stuck"] and image_dir(settings, "stuck").is_dir()
    monkeypatch.undo()
    with make_client(settings, lambda: None):
        pass
    assert db.files_to_remove() == [] and not image_dir(settings, "stuck").exists()


def test_a_refused_delete_notes_nothing(settings: Settings, db: Database) -> None:
    seed_image(settings, db, "a", width=60)
    with make_client(settings, lambda: None) as client:
        login(client)
        late = client.post(URL, json={"ids": ["a"], "expect": {"matched": 2, "published": 0}})
        assert late.status_code == 409
        assert client.post(URL, json={"ids": ["a"], "dry_run": True}).status_code == 200
    assert db.files_to_remove() == [] and image_dir(settings, "a").is_dir()


def test_a_photo_deleted_during_its_cut_is_cleared_after_a_stop_in_between(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The cut that was running when the photo was deleted writes its render folder back.
    The tile worker removes that once the cut is over, but not when the app is stopped
    first: the note must still be there for the next start."""
    publish_exported(settings, db, "x")
    started, go = threading.Event(), threading.Event()
    real = tiles.open_for_tiles

    def held(path: Path) -> Any:
        opened = real(path)
        started.set()
        go.wait(10)
        return opened

    monkeypatch.setattr("app.tile_worker.open_for_tiles", held)
    with make_client(settings, lambda: None) as client:
        login(client)
        assert started.wait(10)
        assert client.delete("/api/images/x").status_code == 204
        assert db.files_to_remove() == ["x"] and not render_dir(settings, "x").exists()
        # The app stops while the cut carries on: the cut is let go only once the worker
        # has been told to stop, so it is never the worker that clears up after it.
        worker: Any = client.app.state.tile_worker  # type: ignore[attr-defined]
        real_stop = worker.stop

        async def stop_then_let_go() -> None:
            try:
                await real_stop()
            finally:
                go.set()

        monkeypatch.setattr(worker, "stop", stop_then_let_go)
    monkeypatch.undo()
    deadline = time.monotonic() + 10
    while not render_dir(settings, "x").exists() and time.monotonic() < deadline:
        time.sleep(0.02)
    assert render_dir(settings, "x").exists()  # what the cut wrote back
    with make_client(settings, lambda: None):  # the next start
        pass
    assert not render_dir(settings, "x").exists() and db.files_to_remove() == []


def test_an_export_that_waited_while_its_photo_was_deleted_renders_nothing(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    """The export read the photo, then waited for the lock; the delete came in between,
    which is only seen by reading the row again once the lock is held."""
    image_id = upload(client, sample_jpeg)["id"]
    assert wait_for_status(client, image_id, {"solved", "failed"})["solve_status"] == "solved"
    assert client.post(f"/api/images/{image_id}/export", json={}).status_code == 200
    db = Database(settings.db_path)

    class DeletedWhileWaiting:
        """The app's lock, with the photo deleted by the time anyone holds it."""

        def __init__(self, lock: asyncio.Lock) -> None:
            self.lock = lock

        def locked(self) -> bool:
            return self.lock.locked()

        async def __aenter__(self) -> None:
            await self.lock.acquire()
            if db.delete_image(image_id):
                storage.delete_image_files(settings, image_id)

        async def __aexit__(self, *exc: object) -> None:
            self.lock.release()

    worker: Any = client.app.state.tile_worker  # type: ignore[attr-defined]
    worker.lock = DeletedWhileWaiting(worker.lock)
    late = client.post(f"/api/images/{image_id}/export", json={})
    assert (late.status_code, late.json()["detail"]) == (404, "Image not found.")
    assert not render_dir(settings, image_id).exists()


def test_a_note_for_a_photo_that_has_a_row_removes_nothing(
    settings: Settings, db: Database
) -> None:
    seed_image(settings, db, "alive", width=60)
    with db.connect() as conn:  # only a hand-edited database holds both
        conn.execute("INSERT INTO deleted_files (image_id) VALUES ('alive')")
    assert db.files_to_remove() == []
    with make_client(settings, lambda: None):
        pass
    assert image_dir(settings, "alive").is_dir()


def test_a_folder_that_cannot_be_looked_at_is_not_gone(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``Path.exists`` answers False for any error, "permission denied" among them: a
    parent folder that lost its search permission would read as every photo's files gone."""
    seed_image(settings, db, "a", width=60)
    assert storage.image_files_gone(settings, "never-there")

    def denied(path: object) -> None:
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr("os.lstat", denied)
    assert not storage.image_files_gone(settings, "a")
    assert not storage.image_files_gone(settings, "never-there")


def test_a_start_whose_clean_up_fails_still_starts(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    seed_image(settings, db, "a", width=60)
    assert db.delete_image("a")

    def broken(self: Database) -> list[str]:
        raise RuntimeError("the database is unhappy")

    monkeypatch.setattr(Database, "files_to_remove", broken)
    with make_client(settings, lambda: None) as client:
        assert client.get("/api/health").status_code == 200
    monkeypatch.undo()
    assert db.files_to_remove() == ["a"]  # still recorded, for the next start


def test_a_note_that_will_not_clear_does_not_fail_the_delete(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    seed_image(settings, db, "a", width=60)

    def broken(self: Database, ids: object) -> None:
        raise RuntimeError("the database is unhappy")

    with make_client(settings, lambda: None) as client:
        login(client)
        monkeypatch.setattr(Database, "files_removed", broken)
        done = client.delete("/api/images/a")
        assert done.status_code == 204 and "unhappy" not in done.text
        monkeypatch.undo()
    assert not image_dir(settings, "a").exists() and db.files_to_remove() == ["a"]
    with make_client(settings, lambda: None):  # nothing on disk: the note goes
        pass
    assert db.files_to_remove() == []


@pytest.mark.parametrize("bad", ["", ".", "..", "../uploads", "a/b", "/etc", "a\x00b"])
def test_an_id_that_is_not_a_folder_name_removes_nothing(settings: Settings, bad: str) -> None:
    settings.ensure_dirs()
    keep = image_dir(settings, "keep")
    keep.mkdir()
    assert remove_deleted_files(settings, [bad]) == []
    assert keep.is_dir() and settings.uploads_dir.is_dir() and settings.renders_dir.is_dir()


def test_a_database_from_before_gains_the_table(settings: Settings, db: Database) -> None:
    with db.connect() as conn:
        conn.execute("DROP TABLE deleted_files")
        conn.execute("PRAGMA user_version = 13")
    db.init()
    with db.connect() as conn:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
    assert db.files_to_remove() == []
