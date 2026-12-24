"""The labels an overview is written from: those the export drew (#385)."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.ai.facts import LabelFact, drawn_facts, facts_json, label_facts
from app.config import Settings
from app.db import Database
from app.models import ImageRecord
from tests.conftest import upload, wait_for_status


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


def test_an_export_too_old_to_compare_uses_the_current_labels(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    """Before the export's fingerprint was kept nothing says the labels changed since: such a
    photo is written from what it holds now, not sent back to be exported one by one."""
    image_id = exported(client, sample_jpeg)
    db, _ = rec_of(settings, image_id)
    db.update_image(image_id, {"exported_labels_json": None, "exported_hash": None})
    off = switch_one_off(client, image_id)
    db, rec = rec_of(settings, image_id)
    facts = drawn_facts(db, rec)
    assert facts == label_facts(
        db.get_annotations(image_id), db.get_objects(image_id), rec.width, rec.height
    )
    assert facts and off  # and so without the label switched off since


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
