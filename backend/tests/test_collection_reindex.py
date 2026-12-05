"""The stored catalogue index (#302): ``collection_entries`` follows every label write."""

from __future__ import annotations

import logging

import pytest

from app.config import Settings
from app.db import SCHEMA_VERSION, Database
from app.models import Annotations, Label, SolveObject, SolveStatus, StyleConfig
from tests.conftest import seed_image

M42 = ("messier", "M 42")
M43 = ("messier", "M 43")


def objects() -> list[SolveObject]:
    return [
        SolveObject(id=1, catalog_names=["NGC 1976", "M 42"], type="", x=100, y=100, radius=50),
        SolveObject(id=2, catalog_names=["NGC 1982", "M 43"], type="", x=900, y=900, radius=20),
    ]


def ann(image_id: str, enabled: tuple[bool, bool], version: int = 1) -> Annotations:
    labels = [Label(object_id=i, enabled=on) for i, on in zip((1, 2), enabled, strict=True)]
    return Annotations(image_id=image_id, style=StyleConfig(), labels=labels, version=version)


def solved(
    settings: Settings, image_id: str = "img-1", enabled: tuple[bool, bool] = (True, False)
) -> Database:
    db = Database(settings.db_path)
    seed_image(settings, db, image_id)
    assert db.store_solve_result(
        image_id, objects(), ann(image_id, enabled), {"solve_status": SolveStatus.SOLVED}
    )
    return db


def test_a_new_database_has_the_table_and_its_index(settings: Settings) -> None:
    db = Database(settings.db_path)
    db.init()
    with db.connect() as conn:
        names = {r["name"] for r in conn.execute("SELECT name FROM sqlite_master")}
        assert conn.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION == 10
    assert {"collection_entries", "collection_entries_by_entry"} <= names


def test_a_database_at_schema_8_is_migrated_and_filled(settings: Settings) -> None:
    db = solved(settings)
    with db.connect() as conn:  # rewind to the version-8 shape
        conn.execute("DROP TABLE collection_entries")
        conn.execute("PRAGMA user_version = 8")
    db.init()
    with db.connect() as conn:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
    assert db.collection_entries("img-1") == {M42}
    assert db.collection_entries("img-1", labelled=False) == {M43}
    db.init()  # idempotent


def test_a_database_at_schema_9_gains_the_in_frame_rows(settings: Settings) -> None:
    db = solved(settings)
    with db.connect() as conn:  # rewind to the version-9 shape: labelled rows only, no column
        conn.execute("DELETE FROM collection_entries WHERE labelled = 0")
        conn.execute("ALTER TABLE collection_entries DROP COLUMN labelled")
        conn.execute("PRAGMA user_version = 9")
    db.init()
    with db.connect() as conn:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
    assert db.collection_entries("img-1") == {M42}
    assert db.collection_entries("img-1", labelled=False) == {M43}
    db.init()  # idempotent


def test_an_object_with_its_label_off_is_stored_as_in_frame(settings: Settings) -> None:
    """#307: M 43 is in the image with its label off, so it is known and not counted."""
    db = solved(settings)
    assert db.collection_entries("img-1") == {M42}
    assert db.collection_entries("img-1", labelled=False) == {M43}
    db.save_annotations(ann("img-1", (True, True), version=2))
    assert db.collection_entries("img-1") == {M42, M43}
    assert db.collection_entries("img-1", labelled=False) == set()


def test_store_solve_result_writes_the_images_entries(settings: Settings) -> None:
    assert solved(settings).collection_entries("img-1") == {M42}


def test_a_re_solve_replaces_the_images_entries(settings: Settings) -> None:
    db = solved(settings)
    only_m43 = [objects()[1]]
    again = Annotations(
        image_id="img-1", style=StyleConfig(), labels=[Label(object_id=2)], version=2
    )
    assert db.store_solve_result("img-1", only_m43, again, {"solve_status": SolveStatus.SOLVED})
    assert db.collection_entries("img-1") == {M43}


def test_save_annotations_rewrites_the_entries(settings: Settings) -> None:
    db = solved(settings)
    db.save_annotations(ann("img-1", (False, True), version=2))
    assert db.collection_entries("img-1") == {M43}


def test_an_autosave_that_applies_rewrites_the_entries(settings: Settings) -> None:
    db = solved(settings)
    assert db.update_annotations_if_version(ann("img-1", (True, True), version=2), 1)
    assert db.collection_entries("img-1") == {M42, M43}


def test_an_autosave_that_loses_the_version_race_changes_nothing(settings: Settings) -> None:
    db = solved(settings)
    assert not db.update_annotations_if_version(ann("img-1", (True, True), version=3), 2)
    assert db.collection_entries("img-1") == {M42}


def test_deleting_an_image_removes_its_entries(settings: Settings) -> None:
    db = solved(settings)
    assert db.delete_image("img-1")
    with db.connect() as conn:
        assert conn.execute("SELECT count(*) FROM collection_entries").fetchone()[0] == 0


def test_reindex_collections_reports_only_images_that_changed(settings: Settings) -> None:
    db = solved(settings, "a")
    solved(settings, "b")
    solved(settings, "c")
    with db.connect() as conn:
        conn.execute("DELETE FROM collection_entries WHERE image_id = 'a'")
        conn.execute("INSERT INTO collection_entries VALUES ('b', 'barnard', 'B 33', 1)")
    assert db.reindex_collections() == 2
    assert [db.collection_entries(i) for i in "abc"] == [{M42}] * 3
    assert db.reindex_collections() == 0


def test_reindex_skips_what_it_cannot_read_and_still_finishes(
    settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    """One odd row must not keep the server from starting (the pass runs at every start)."""
    db = solved(settings, "img-bad-labels")
    solved(settings, "img-bad-names")
    solved(settings, "good")
    with db.connect() as conn:
        conn.execute(
            "UPDATE annotations SET labels_json = 'SECRET-A' WHERE image_id = 'img-bad-labels'"
        )
        conn.execute(
            "UPDATE objects SET catalog_names = '{\"SECRET-B\": 1}'"
            " WHERE image_id = 'img-bad-names' AND id = 1"
        )
        conn.execute("DELETE FROM collection_entries WHERE image_id = 'good'")
    with caplog.at_level(logging.WARNING):
        db.reindex_collections()
    assert db.collection_entries("img-bad-labels") == set()
    assert db.collection_entries("img-bad-names") == set()  # its other object's label is off
    assert db.collection_entries("good") == {M42}
    assert "img-bad-names" in caplog.text and "SECRET" not in caplog.text


def test_reindex_survives_a_labels_cell_that_is_not_utf8(
    settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    """sqlite3 raises while fetching such a cell, before any tolerant loader sees it."""
    db = solved(settings, "img-undecodable")
    solved(settings, "good")
    with db.connect() as conn:
        conn.execute(
            "UPDATE annotations SET labels_json = CAST(x'ff41' AS TEXT)"
            " WHERE image_id = 'img-undecodable'"
        )
        conn.execute("DELETE FROM collection_entries WHERE image_id = 'good'")
    with caplog.at_level(logging.WARNING):
        assert db.reindex_collections() == 2
    assert db.collection_entries("img-undecodable") == set()
    assert db.collection_entries("good") == {M42}
    assert "img-undecodable" in caplog.text and "\\xff" not in caplog.text


def test_reindex_survives_a_number_cell_that_is_undecodable_text(settings: Settings) -> None:
    db = solved(settings)
    with db.connect() as conn:
        conn.execute("UPDATE objects SET x = CAST(x'ff' AS TEXT) WHERE id = 2")
    db.reindex_collections()
    assert db.collection_entries("img-1") == {M42}
