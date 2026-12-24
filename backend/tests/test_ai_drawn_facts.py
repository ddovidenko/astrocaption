"""The labels an overview is written from: those the export drew (#385)."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.ai.facts import LabelFact, drawn_facts, facts_json, keep_old_exports, label_facts
from app.config import Settings
from app.db import Database
from app.models import ImageRecord
from tests.conftest import FakeSolver, make_client, upload, wait_for_status


def exported(client: TestClient, sample_jpeg: Path) -> str:
    image_id: str = upload(client, sample_jpeg)["id"]
    assert wait_for_status(client, image_id, {"solved", "failed"})["solve_status"] == "solved"
    assert client.post(f"/api/images/{image_id}/export", json={}).status_code == 200
    return image_id


def rec_of(settings: Settings, image_id: str) -> tuple[Database, ImageRecord]:
    db = Database(settings.db_path)
    rec = db.get_image(image_id)
    assert rec is not None
    return db, rec


def switch_one_off(client: TestClient, image_id: str) -> str:
    """Disable the first enabled label without exporting; its object's id as text."""
    ann: dict[str, Any] = client.get(f"/api/images/{image_id}/annotations").json()
    label = next(lab for lab in ann["labels"] if lab["enabled"])
    label["enabled"] = False
    resp = client.put(f"/api/images/{image_id}/annotations", json=ann)
    assert resp.status_code == 200, resp.text
    return str(label["object_id"])


def test_an_export_stores_the_labels_it_drew(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image_id = exported(client, sample_jpeg)
    db, rec = rec_of(settings, image_id)
    before = drawn_facts(db, rec)
    assert before and rec.exported_labels_json == facts_json(before)
    assert before == label_facts(
        db.get_annotations(image_id), db.get_objects(image_id), rec.width, rec.height
    )
    switch_one_off(client, image_id)
    db, rec = rec_of(settings, image_id)
    assert drawn_facts(db, rec) == before  # as drawn, not as edited since
    assert client.post(f"/api/images/{image_id}/export", json={}).status_code == 200
    db, rec = rec_of(settings, image_id)
    after = drawn_facts(db, rec)
    assert after is not None and len(after) == len(before) - 1


def test_an_old_export_uses_the_current_labels_while_they_still_match(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image_id = exported(client, sample_jpeg)
    db, rec = rec_of(settings, image_id)
    drawn = drawn_facts(db, rec)
    db.update_image(image_id, {"exported_labels_json": None})  # as before schema 12
    db, rec = rec_of(settings, image_id)
    assert rec.exported_labels_json is None and drawn_facts(db, rec) == drawn


def test_an_old_export_whose_labels_changed_since_is_not_known(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image_id = exported(client, sample_jpeg)
    db, _ = rec_of(settings, image_id)
    db.update_image(image_id, {"exported_labels_json": None})
    switch_one_off(client, image_id)
    db, rec = rec_of(settings, image_id)
    assert drawn_facts(db, rec) is None


def too_old(settings: Settings, image_id: str) -> Database:
    """As an export from before its fingerprint was kept: no label list, no hash."""
    db, _ = rec_of(settings, image_id)
    db.update_image(image_id, {"exported_labels_json": None, "exported_hash": None})
    return db


def test_an_export_too_old_to_compare_is_not_known_until_its_labels_are_kept(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image_id = exported(client, sample_jpeg)
    db = too_old(settings, image_id)
    _, rec = rec_of(settings, image_id)
    assert drawn_facts(db, rec) is None


def test_keeping_old_exports_freezes_their_labels_as_they_are_now(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    """Nothing says such a photo changed since its export, so it is taken as drawn: once.
    What is edited afterwards is not on the published picture and must not move the text."""
    image_id = exported(client, sample_jpeg)
    db = too_old(settings, image_id)
    _, rec = rec_of(settings, image_id)
    now = label_facts(db.get_annotations(image_id), db.get_objects(image_id), rec.width, rec.height)
    assert keep_old_exports(db) == 1
    db, rec = rec_of(settings, image_id)
    assert drawn_facts(db, rec) == now and rec.exported_labels_json == facts_json(now)
    assert rec.exported_hash is None  # the fingerprint is not made up after the fact
    switch_one_off(client, image_id)
    db, rec = rec_of(settings, image_id)
    assert drawn_facts(db, rec) == now  # as kept, not as edited since
    assert keep_old_exports(db) == 0  # once: a second start changes nothing
    db, rec = rec_of(settings, image_id)
    assert drawn_facts(db, rec) == now


def test_keeping_old_exports_leaves_every_other_image_alone(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    current = exported(client, sample_jpeg)  # its list is kept already
    hashed = exported(client, sample_jpeg)  # an old export that can be compared
    never: str = upload(client, sample_jpeg)["id"]
    wait_for_status(client, never, {"solved", "failed"})
    db, before = rec_of(settings, current)
    db.update_image(hashed, {"exported_labels_json": None})
    stamps = {i: rec_of(settings, i)[1].updated_at for i in (current, hashed, never)}
    assert keep_old_exports(db) == 0
    for image_id in (current, hashed, never):
        _, rec = rec_of(settings, image_id)
        assert rec.updated_at == stamps[image_id]
    assert rec_of(settings, current)[1].exported_labels_json == before.exported_labels_json
    assert rec_of(settings, hashed)[1].exported_labels_json is None
    assert rec_of(settings, never)[1].exported_labels_json is None


def test_keeping_an_old_export_does_not_touch_its_modified_stamp(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image_id = exported(client, sample_jpeg)
    db = too_old(settings, image_id)
    db.update_image(image_id, {"updated_at": "2026-01-01T00:00:00+00:00"}, stamp=False)
    assert keep_old_exports(db) == 1
    assert rec_of(settings, image_id)[1].updated_at == "2026-01-01T00:00:00+00:00"


def test_one_old_export_that_does_not_read_is_logged_and_the_rest_are_kept(
    client: TestClient, settings: Settings, sample_jpeg: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """A bad row must not keep the server from starting, nor the other photos from their list."""
    bad = exported(client, sample_jpeg)
    good = exported(client, sample_jpeg)
    db = too_old(settings, bad)
    too_old(settings, good)
    with db.connect() as conn:
        conn.execute("UPDATE objects SET catalog_names = 'not json' WHERE image_id = ?", (bad,))
    with caplog.at_level(logging.WARNING, logger="app.ai.facts"):
        assert keep_old_exports(db) == 1
    assert rec_of(settings, bad)[1].exported_labels_json is None
    assert rec_of(settings, good)[1].exported_labels_json is not None
    assert bad in caplog.text


def test_an_old_export_with_no_annotations_is_left_to_be_exported_again(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    """Not frozen as "an export with no label on it", which would never be looked at again."""
    image_id = exported(client, sample_jpeg)
    db = too_old(settings, image_id)
    with db.connect() as conn:
        conn.execute("DELETE FROM annotations WHERE image_id = ?", (image_id,))
    assert keep_old_exports(db) == 0
    db, rec = rec_of(settings, image_id)
    assert rec.exported_labels_json is None and drawn_facts(db, rec) is None


def test_the_app_keeps_old_exports_when_it_starts(
    client: TestClient, settings: Settings, sample_jpeg: Path, fake_solver: FakeSolver
) -> None:
    image_id = exported(client, sample_jpeg)
    too_old(settings, image_id)
    with make_client(settings, lambda: fake_solver):
        _, rec = rec_of(settings, image_id)
        assert rec.exported_labels_json is not None


def test_an_image_never_exported_is_not_known(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image_id: str = upload(client, sample_jpeg)["id"]
    wait_for_status(client, image_id, {"solved", "failed"})
    db, rec = rec_of(settings, image_id)
    assert drawn_facts(db, rec) is None


@pytest.mark.parametrize("stored", ["not json", '{"name": "M 45"}', '[{"name": 3}]'])
def test_a_stored_list_that_does_not_parse_is_not_known_and_is_logged(
    client: TestClient,
    settings: Settings,
    sample_jpeg: Path,
    caplog: pytest.LogCaptureFixture,
    stored: str,
) -> None:
    image_id = exported(client, sample_jpeg)
    db, _ = rec_of(settings, image_id)
    db.update_image(image_id, {"exported_labels_json": stored})
    db, rec = rec_of(settings, image_id)
    with caplog.at_level(logging.WARNING, logger="app.ai.facts"):
        assert drawn_facts(db, rec) is None
    assert image_id in caplog.text


def test_an_export_with_no_enabled_label_is_an_empty_list(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    image_id = exported(client, sample_jpeg)
    db, _ = rec_of(settings, image_id)
    db.update_image(image_id, {"exported_labels_json": "[]"})
    db, rec = rec_of(settings, image_id)
    assert drawn_facts(db, rec) == []


def test_the_stored_list_reads_back_as_it_was_written() -> None:
    facts = [LabelFact(name="M 45", kind="cluster", also=["Mel 22"], where="centre")]
    assert facts_json(facts) == (
        '[{"name":"M 45","kind":"cluster","also":["Mel 22"],"where":"centre"}]'
    )
