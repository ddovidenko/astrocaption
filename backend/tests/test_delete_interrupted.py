"""A delete that a restart cut short is finished at the next start (#524): the row goes in
one transaction that also notes the files are still to go, and the note leaves only once the
folders are seen to be gone. Nothing else on disk is ever touched."""

from __future__ import annotations

import pytest

from app import storage
from app.api import images as images_api
from app.config import Settings
from app.db import SCHEMA_VERSION, Database
from app.storage import image_dir, remove_deleted_files, render_dir
from tests.conftest import login, make_client, publish_exported, seed_image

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


@pytest.mark.parametrize("bad", ["", ".", "..", "../uploads", "a/b", "/etc"])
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
