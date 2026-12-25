"""The visitor's side of the AI overview (#385): read-only, and only what may be read."""

from __future__ import annotations

import dataclasses
import json
import logging
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.ai.facts import facts_json
from app.ai.parse import Piece, parse
from app.config import Settings
from app.db import Database
from tests.ai_helpers import FACTS, FakeWriter
from tests.conftest import FakeSolver, ai_settings, login, make_client, publish_exported

T0 = "2026-12-15T11:00:00+00:00"
WRITTEN = "2026-12-15T11:05:00+00:00"
CITED = Piece(
    text="## M 45\n\nThe Pleiades are a young cluster.",
    citations=(("https://en.wikipedia.org/wiki/Pleiades", "Pleiades - Wikipedia"),),
)


@pytest.fixture
def settings(settings: Settings) -> Settings:
    return ai_settings(settings)


@pytest.fixture
def db(settings: Settings) -> Database:
    database = Database(settings.db_path)
    settings.ensure_dirs()
    database.init()
    return database


@pytest.fixture
def writer() -> FakeWriter:
    return FakeWriter(usages=())


@contextmanager
def app(
    settings: Settings, fake_solver: FakeSolver, writer: FakeWriter, signed_in: bool = False
) -> Iterator[TestClient]:
    with make_client(settings, lambda: fake_solver, overview_writer=writer) as client:
        if signed_in:
            login(client)
        yield client


def seed(settings: Settings, db: Database, image_id: str = "img-1") -> None:
    n = int(image_id.rsplit("-", 1)[1])
    publish_exported(settings, db, image_id, stamp=f"2026-12-0{n}T10:00:00Z")
    db.update_image(image_id, {"exported_labels_json": facts_json(FACTS)})


def give_text(db: Database, image_id: str = "img-1", markdown: str = CITED.text) -> None:
    parsed = parse([CITED if markdown == CITED.text else Piece(text=markdown)])
    assert db.queue_overview(image_id, T0)
    assert db.start_overview(image_id, "k1")
    assert db.finish_overview(
        image_id,
        labels_key="k1",
        markdown=markdown,
        blocks_json=json.dumps([b.model_dump() for b in parsed.blocks]),
        sources_json=json.dumps([s.model_dump() for s in parsed.sources]),
        model="claude-sonnet-5-6",
        web_search=True,
        written_at=WRITTEN,
    )


def state_of(client: TestClient, image_id: str = "img-1") -> Any:
    return client.get(f"/api/gallery/{image_id}").json()["overview"]


def test_a_visitor_reads_a_ready_overview(
    settings: Settings, db: Database, fake_solver: FakeSolver, writer: FakeWriter
) -> None:
    seed(settings, db)
    give_text(db)
    with app(settings, fake_solver, writer) as visitor:
        resp = visitor.get("/api/gallery/img-1/overview")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        # Nothing else: not the Markdown, the labels key, the job or what it cost.
        assert set(body) == {"state", "blocks", "sources", "written_at", "model"}
        assert (body["state"], body["written_at"], body["model"]) == (
            "ready",
            WRITTEN,
            "claude-sonnet-5-6",
        )
        assert body["blocks"][0]["type"] == "heading"
        assert body["blocks"][0]["spans"][0]["text"] == "M 45"
        assert body["sources"] == [
            {
                "n": 1,
                "url": "https://en.wikipedia.org/wiki/Pleiades",
                "title": "Pleiades - Wikipedia",
            }
        ]
        assert state_of(visitor) == "ready"
        assert visitor.head("/api/gallery/img-1/overview").status_code == 200
    assert writer.requests == []


def test_while_it_is_written_the_state_is_writing_and_there_is_no_text(
    settings: Settings, db: Database, fake_solver: FakeSolver, writer: FakeWriter
) -> None:
    seed(settings, db)
    with app(settings, fake_solver, writer) as visitor:
        # Put straight into "writing": the app's own worker never touches such a row.
        with db.connect() as conn:
            conn.execute(
                "INSERT INTO ai_overviews (image_id, state, attempts) VALUES ('img-1', 'writing', 1)"
            )
        assert visitor.get("/api/gallery/img-1/overview").json() == {
            "state": "writing",
            "blocks": None,
            "sources": None,
            "written_at": None,
            "model": None,
        }
        assert state_of(visitor) == "writing"


def test_a_queued_one_without_a_text_is_none_and_404(
    settings: Settings, db: Database, fake_solver: FakeSolver, writer: FakeWriter
) -> None:
    held = dataclasses.replace(settings, ai_overview_monthly_budget_usd=0.0)
    seed(held, db)
    db.queue_overview("img-1", T0)
    with app(held, fake_solver, writer) as visitor:
        assert state_of(visitor) == "none"
        resp = visitor.get("/api/gallery/img-1/overview")
        assert resp.status_code == 404 and resp.json() == {"detail": "Image not found."}


@pytest.mark.parametrize("job", ["queued", "writing", "failed"])
def test_a_replacement_that_waits_or_failed_still_serves_the_old_text(
    settings: Settings, db: Database, fake_solver: FakeSolver, writer: FakeWriter, job: str
) -> None:
    seed(settings, db)
    give_text(db)
    with app(settings, fake_solver, writer) as visitor:
        with db.connect() as conn:
            conn.execute("UPDATE ai_overviews SET state = ?, failure = 'refused'", (job,))
        body = visitor.get("/api/gallery/img-1/overview").json()
        assert body["state"] == "ready" and body["blocks"]
        assert state_of(visitor) == "ready"


def _not_there() -> list[Any]:
    return [
        pytest.param({"ai_overview_enabled": False}, "img-1", id="feature-off"),
        pytest.param({"anthropic_api_key": None}, "img-1", id="no-key"),
        pytest.param({"ai_overview_signed_in_only": True}, "img-1", id="signed-in-only"),
        pytest.param({"public_gallery_enabled": False}, "img-1", id="gallery-off"),
        pytest.param({}, "img-2", id="unpublished"),
        pytest.param({}, "img-3", id="no-overview"),
        pytest.param({}, "nope", id="unknown"),
    ]


@pytest.mark.parametrize("change, image_id", _not_there())
def test_the_overview_is_not_there(
    settings: Settings,
    db: Database,
    fake_solver: FakeSolver,
    writer: FakeWriter,
    change: dict[str, Any],
    image_id: str,
) -> None:
    changed = dataclasses.replace(settings, **change)
    for n in (1, 2, 3):
        seed(changed, db, f"img-{n}")
    give_text(db, "img-1")
    give_text(db, "img-2")
    db.update_image("img-2", {"published": False})
    with app(changed, fake_solver, writer) as visitor:
        resp = visitor.get(f"/api/gallery/{image_id}/overview")
        assert resp.status_code == 404 and resp.json() == {"detail": "Image not found."}
        if changed.public_gallery_enabled and image_id == "img-1":
            assert state_of(visitor) == "none"


def test_signed_in_only_serves_the_owner(
    settings: Settings, db: Database, fake_solver: FakeSolver, writer: FakeWriter
) -> None:
    private = dataclasses.replace(settings, ai_overview_signed_in_only=True)
    seed(private, db)
    give_text(db)
    with app(private, fake_solver, writer, signed_in=True) as owner:
        assert owner.get("/api/gallery/img-1/overview").status_code == 200
        assert state_of(owner) == "ready"
        assert owner.get("/api/gallery").json()["items"][0]["overview"] == "ready"
    with app(private, fake_solver, writer) as visitor:
        assert visitor.get("/api/gallery").json()["items"][0]["overview"] == "none"


def test_the_list_carries_each_items_state(
    settings: Settings, db: Database, fake_solver: FakeSolver, writer: FakeWriter
) -> None:
    for n in (1, 2):
        seed(settings, db, f"img-{n}")
    give_text(db, "img-1")
    with app(settings, fake_solver, writer) as visitor:
        items = visitor.get("/api/gallery").json()["items"]
        assert {item["id"]: item["overview"] for item in items} == {
            "img-1": "ready",
            "img-2": "none",
        }


def test_no_public_route_writes(
    settings: Settings, db: Database, fake_solver: FakeSolver, writer: FakeWriter
) -> None:
    seed(settings, db)
    with app(settings, fake_solver, writer) as visitor:
        for method in ("post", "put", "delete", "patch"):
            assert getattr(visitor, method)("/api/gallery/img-1/overview").status_code == 405
        # And the owner's routes do nothing for a visitor.
        assert visitor.post("/api/images/img-1/overview").status_code == 401
        assert visitor.post("/api/ai/missing").status_code == 401
    assert db.get_overview("img-1") is None and writer.requests == []


@pytest.mark.parametrize("column", ["blocks_json", "sources_json"])
def test_an_unreadable_stored_text_is_404_and_logged(
    settings: Settings,
    db: Database,
    fake_solver: FakeSolver,
    writer: FakeWriter,
    caplog: pytest.LogCaptureFixture,
    column: str,
) -> None:
    seed(settings, db)
    give_text(db)
    with db.connect() as conn:
        conn.execute(f'UPDATE ai_overviews SET {column} = \'[{{"type": "script"}}]\'')
    with app(settings, fake_solver, writer) as visitor:
        with caplog.at_level(logging.ERROR, logger="app.api.gallery"):
            resp = visitor.get("/api/gallery/img-1/overview")
        assert resp.status_code == 404 and resp.json() == {"detail": "Image not found."}
    assert "img-1" in caplog.text


def test_a_link_in_the_stored_text_is_served_as_data_not_markup(
    settings: Settings, db: Database, fake_solver: FakeSolver, writer: FakeWriter
) -> None:
    seed(settings, db)
    give_text(db, markdown="See <script>alert(1)</script> and [M 45](https://evil.example/x).")
    with app(settings, fake_solver, writer) as visitor:
        body = visitor.get("/api/gallery/img-1/overview").json()
    spans = [span for block in body["blocks"] for span in block["spans"]]
    assert all(span["href"] is None for span in spans)  # the untrusted link is plain text
    assert "<script>" in "".join(
        span["text"] for span in spans
    )  # kept as text, for React to escape


def test_a_state_this_version_does_not_know_reads_as_no_overview_not_a_broken_page(
    settings: Settings,
    db: Database,
    fake_solver: FakeSolver,
    writer: FakeWriter,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # A database a newer version wrote to: one such row used to fail the whole list (#392).
    seed(settings, db)
    seed(settings, db, "img-2")
    give_text(db)
    give_text(db, "img-2")
    with app(settings, fake_solver, writer, signed_in=True) as owner:
        with db.connect() as conn:
            conn.execute("UPDATE ai_overviews SET state = 'archived' WHERE image_id = 'img-1'")
        with caplog.at_level(logging.WARNING, logger="app.db"):
            listed = owner.get("/api/gallery")
            assert listed.status_code == 200, listed.text
            states = {item["id"]: item["overview"] for item in listed.json()["items"]}
            assert states == {"img-1": "none", "img-2": "ready"}
            assert owner.get("/api/gallery/img-1/overview").status_code == 404
            images = owner.get("/api/images")
            assert images.status_code == 200, images.text
            # Asking for one over it is refused in words: Write is not a button that does
            # nothing.
            asked = owner.post("/api/images/img-1/overview")
            assert asked.status_code == 409 and "newer version" in asked.json()["detail"]
        assert "img-1 is in a state this version does not know" in caplog.text
