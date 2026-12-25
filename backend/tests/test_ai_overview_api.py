"""The owner's side of the AI overview (#385): what queues one, what the payloads say, and
the routes to ask for one."""

from __future__ import annotations

import asyncio
import dataclasses
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.ai.facts import LabelFact, facts_json
from app.ai.prices import Usage
from app.ai.writer import FAILURE_SENTENCES, OverviewFailure
from app.config import Settings
from app.db import Database
from tests.ai_helpers import FACTS, FakeWriter, written
from tests.conftest import (
    FakeSolver,
    ai_settings,
    env_app_client,
    login,
    make_client,
    publish_exported,
    seed_owner,
    upload,
    wait_for_status,
)

OTHER = [LabelFact(name="M 42", kind="nebula", also=[], where="centre")]


@pytest.fixture
def settings(settings: Settings) -> Settings:
    return ai_settings(settings)


@pytest.fixture
def db(settings: Settings) -> Database:
    database = Database(settings.db_path)
    settings.ensure_dirs()
    database.init()
    return database


def seed(
    settings: Settings,
    db: Database,
    image_id: str = "img-1",
    *,
    published: bool = True,
    facts: list[LabelFact] | None = FACTS,
) -> None:
    n = int(image_id.rsplit("-", 1)[1])
    publish_exported(settings, db, image_id, stamp=f"2026-12-0{n}T10:00:00Z")
    fields: dict[str, object] = {"published": published}
    if facts is not None:
        fields["exported_labels_json"] = facts_json(facts)
    else:
        # An export from before the list was kept, whose document has changed since.
        fields["exported_hash"] = "as-exported"
    db.update_image(image_id, fields)


def owner(settings: Settings, fake_solver: FakeSolver, writer: FakeWriter) -> Iterator[TestClient]:
    with make_client(settings, lambda: fake_solver, overview_writer=writer) as c:
        login(c)
        yield c


@pytest.fixture
def writer() -> FakeWriter:
    return FakeWriter(usages=())


@pytest.fixture
def client(settings: Settings, fake_solver: FakeSolver, writer: FakeWriter) -> Iterator[TestClient]:
    yield from owner(settings, fake_solver, writer)


def overview_of(client: TestClient, image_id: str = "img-1") -> Any:
    resp = client.get(f"/api/images/{image_id}")
    assert resp.status_code == 200, resp.text
    return resp.json()["overview"]


def wait_overview(client: TestClient, states: set[str], image_id: str = "img-1") -> Any:
    for _ in range(300):
        got = overview_of(client, image_id)
        if got is not None and got["state"] in states:
            return got
        time.sleep(0.01)
    raise AssertionError(f"overview of {image_id} never reached {states}: {got}")


def publish(client: TestClient, image_id: str = "img-1", published: bool = True) -> Any:
    resp = client.put(f"/api/images/{image_id}/published", json={"published": published})
    assert resp.status_code == 200, resp.text
    return resp.json()


# -- what queues an overview ---------------------------------------------------------------


def test_publishing_queues_an_overview_and_it_is_written(
    settings: Settings, db: Database, client: TestClient, writer: FakeWriter
) -> None:
    seed(settings, db, published=False)
    assert overview_of(client) is None  # not published: nothing to say
    body = publish(client)
    assert body["overview"]["state"] in ("queued", "writing", "ready")
    assert wait_overview(client, {"ready"}) == {"state": "ready", "failure": None, "waiting": None}
    assert len(writer.requests) == 1 and writer.requests[0].facts == FACTS


def test_with_the_feature_off_publishing_queues_nothing_and_the_payload_has_no_overview(
    settings: Settings, db: Database, fake_solver: FakeSolver, writer: FakeWriter
) -> None:
    off = dataclasses.replace(settings, ai_overview_enabled=False)
    seed(off, db, published=False)
    for c in owner(off, fake_solver, writer):
        assert publish(c)["overview"] is None
        listed = c.get("/api/images").json()["items"]
        assert [item["overview"] for item in listed] == [None]
    assert db.get_overview("img-1") is None and writer.requests == []


def test_a_photo_already_published_is_listed_with_no_overview_and_nothing_is_written(
    settings: Settings, db: Database, client: TestClient, writer: FakeWriter
) -> None:
    seed(settings, db)  # published before the feature was switched on
    listed = client.get("/api/images").json()["items"]
    assert [item["overview"] for item in listed] == [
        {"state": "none", "failure": None, "waiting": None}
    ]
    time.sleep(0.05)
    assert db.get_overview("img-1") is None and writer.requests == []


def test_publishing_a_photo_with_no_labels_queues_nothing(
    settings: Settings, db: Database, client: TestClient
) -> None:
    seed(settings, db, published=False, facts=[])
    assert publish(client)["overview"]["state"] == "none"
    assert db.get_overview("img-1") is None


def test_publishing_an_old_export_whose_labels_changed_says_to_export_again(
    settings: Settings, db: Database, client: TestClient, writer: FakeWriter
) -> None:
    seed(settings, db, published=False, facts=None)
    publish(client)
    assert wait_overview(client, {"failed"})["failure"] == (
        "Export this image again to write its overview."
    )
    publish(client, published=False)
    publish(client)
    time.sleep(0.05)
    assert overview_of(client)["state"] == "failed" and writer.requests == []


def test_publishing_again_does_not_retry_a_failure_of_the_same_labels(
    settings: Settings, db: Database, fake_solver: FakeSolver
) -> None:
    seed(settings, db, published=False)
    writer = FakeWriter(OverviewFailure("timed_out"), usages=())
    for c in owner(settings, fake_solver, writer):
        publish(c)
        wait_overview(c, {"failed"})
        publish(c, published=False)
        assert publish(c)["overview"]["state"] == "failed"
        time.sleep(0.05)
        assert len(writer.requests) == 1
        # Other labels are another matter: an export of a published image queues it.
        db.update_image("img-1", {"exported_labels_json": facts_json(OTHER)})
        publish(c, published=False)
        publish(c)
        for _ in range(200):
            if len(writer.requests) == 2:
                break
            time.sleep(0.01)
        assert len(writer.requests) == 2 and writer.requests[1].facts == OTHER


def test_publishing_again_keeps_a_text_of_the_same_labels(
    settings: Settings, db: Database, client: TestClient, writer: FakeWriter
) -> None:
    seed(settings, db, published=False)
    publish(client)
    wait_overview(client, {"ready"})
    publish(client, published=False)
    assert publish(client)["overview"]["state"] == "ready"
    time.sleep(0.05)
    assert len(writer.requests) == 1


def _export(client: TestClient, image_id: str) -> None:
    assert client.post(f"/api/images/{image_id}/export", json={}).status_code == 200


def test_a_re_export_with_the_same_labels_queues_nothing_and_with_new_ones_queues_one(
    client: TestClient, writer: FakeWriter, sample_jpeg: Path
) -> None:
    image_id: str = upload(client, sample_jpeg)["id"]
    assert wait_for_status(client, image_id, {"solved", "failed"})["solve_status"] == "solved"
    _export(client, image_id)
    publish(client, image_id)
    wait_overview(client, {"ready"}, image_id)
    _export(client, image_id)
    time.sleep(0.05)
    assert len(writer.requests) == 1
    ann = client.get(f"/api/images/{image_id}/annotations").json()
    next(lab for lab in ann["labels"] if lab["enabled"])["enabled"] = False
    assert client.put(f"/api/images/{image_id}/annotations", json=ann).status_code == 200
    time.sleep(0.05)
    assert len(writer.requests) == 1  # an edit alone changes nothing public
    _export(client, image_id)
    for _ in range(300):
        if len(writer.requests) == 2:
            break
        time.sleep(0.01)
    assert len(writer.requests) == 2
    assert len(writer.requests[1].facts) == len(writer.requests[0].facts) - 1
    wait_overview(client, {"ready"}, image_id)


def test_a_re_export_of_a_photo_with_no_overview_writes_one_only_for_new_labels(
    client: TestClient, db: Database, writer: FakeWriter, sample_jpeg: Path
) -> None:
    image_id: str = upload(client, sample_jpeg)["id"]
    assert wait_for_status(client, image_id, {"solved", "failed"})["solve_status"] == "solved"
    _export(client, image_id)
    publish(client, image_id)
    wait_overview(client, {"ready"}, image_id)
    with db.connect() as conn:  # as a photo published before the feature was switched on
        conn.execute("DELETE FROM ai_overviews WHERE image_id = ?", (image_id,))
    ann = client.get(f"/api/images/{image_id}/annotations").json()
    ann["style"]["font_size"] = ann["style"]["font_size"] + 2
    assert client.put(f"/api/images/{image_id}/annotations", json=ann).status_code == 200
    _export(client, image_id)  # a new style, the same labels
    time.sleep(0.05)
    assert db.get_overview(image_id) is None and len(writer.requests) == 1
    ann = client.get(f"/api/images/{image_id}/annotations").json()
    next(lab for lab in ann["labels"] if lab["enabled"])["enabled"] = False
    assert client.put(f"/api/images/{image_id}/annotations", json=ann).status_code == 200
    _export(client, image_id)
    wait_overview(client, {"ready"}, image_id)
    assert len(writer.requests) == 2


def test_a_publish_or_a_request_while_it_is_being_written_is_one_run(
    settings: Settings, db: Database, fake_solver: FakeSolver
) -> None:
    seed(settings, db, published=False)
    gate = asyncio.Event()
    writer = FakeWriter(usages=(), gate=gate)
    for c in owner(settings, fake_solver, writer):
        publish(c)
        wait_overview(c, {"writing"})
        assert c.post("/api/images/img-1/overview").json()["overview"]["state"] == "writing"
        publish(c, published=False)
        publish(c)
        c.portal.call(gate.set)  # type: ignore[union-attr]
        wait_overview(c, {"ready"})
        time.sleep(0.05)
        assert len(writer.requests) == 1


# -- the owner asks ------------------------------------------------------------------------


def test_the_owner_can_have_one_written_for_a_photo_already_published(
    settings: Settings, db: Database, client: TestClient, writer: FakeWriter
) -> None:
    seed(settings, db)
    resp = client.post("/api/images/img-1/overview")
    assert resp.status_code == 200, resp.text
    assert resp.json()["id"] == "img-1"
    assert resp.json()["overview"]["state"] in ("queued", "writing", "ready")
    wait_overview(client, {"ready"})


def test_retry_queues_a_failed_one_again_and_regenerate_a_ready_one(
    settings: Settings, db: Database, fake_solver: FakeSolver
) -> None:
    seed(settings, db)
    writer = FakeWriter(
        OverviewFailure("timed_out"), written("first"), written("second"), usages=()
    )
    for c in owner(settings, fake_solver, writer):
        c.post("/api/images/img-1/overview")
        wait_overview(c, {"failed"})
        assert c.post("/api/images/img-1/overview").status_code == 200  # Retry
        for _ in range(300):
            row = db.get_overview("img-1")
            if row is not None and row.markdown == "first":
                break
            time.sleep(0.01)
        assert c.post("/api/images/img-1/overview").status_code == 200  # Regenerate
        for _ in range(300):
            row = db.get_overview("img-1")
            if row is not None and row.markdown == "second":
                break
            time.sleep(0.01)
        row = db.get_overview("img-1")
        assert row is not None and (row.state, row.markdown) == ("ready", "second")


def _refusals() -> list[Any]:
    return [
        pytest.param(
            {"ai_overview_enabled": False}, {}, "AI overviews are switched off.", id="off"
        ),
        pytest.param(
            {},
            {"published": False},
            "Publish the image before writing its overview.",
            id="unpublished",
        ),
        pytest.param(
            {}, {"facts": None}, "Export this image again to write its overview.", id="old-export"
        ),
        pytest.param({}, {"facts": []}, "This image has no labels to write about.", id="no-labels"),
        pytest.param(
            {"ai_overview_monthly_budget_usd": 0.0},
            {},
            "This month's AI overview budget is spent.",
            id="budget",
        ),
    ]


@pytest.mark.parametrize("change, seeding, sentence", _refusals())
def test_the_owners_request_is_refused_with_a_sentence(
    settings: Settings,
    db: Database,
    fake_solver: FakeSolver,
    writer: FakeWriter,
    change: dict[str, Any],
    seeding: dict[str, Any],
    sentence: str,
) -> None:
    changed = dataclasses.replace(settings, **change)
    seed(changed, db, **seeding)
    for c in owner(changed, fake_solver, writer):
        resp = c.post("/api/images/img-1/overview")
        assert resp.status_code == 409 and resp.json() == {"detail": sentence}
    assert db.get_overview("img-1") is None and writer.requests == []


def test_a_request_for_an_unknown_image_is_404(client: TestClient) -> None:
    assert client.post("/api/images/nope/overview").status_code == 404


# -- what the payload says -----------------------------------------------------------------


def test_a_failed_overview_reads_as_its_sentence_never_its_code(
    settings: Settings, db: Database, fake_solver: FakeSolver
) -> None:
    seed(settings, db)
    writer = FakeWriter(OverviewFailure("refused"), usages=())
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr("app.ai.overview_worker.RETRY_DELAY_SECONDS", 0)
        for c in owner(settings, fake_solver, writer):
            c.post("/api/images/img-1/overview")
            assert wait_overview(c, {"failed"}) == {
                "state": "failed",
                "failure": FAILURE_SENTENCES["refused"],
                "waiting": None,
            }
            assert len(writer.requests) == 2  # the run and its one retry


def test_a_code_this_build_does_not_know_reads_as_the_general_sentence(
    settings: Settings, db: Database, client: TestClient
) -> None:
    seed(settings, db)
    db.queue_overview("img-1", "2026-12-01T00:00:00+00:00")
    db.fail_overview("img-1", "<script>from a newer build</script>")
    assert overview_of(client)["failure"] == FAILURE_SENTENCES["other"]


def test_a_queued_one_says_what_it_is_waiting_for(
    settings: Settings, db: Database, fake_solver: FakeSolver, writer: FakeWriter
) -> None:
    seed(settings, db)
    db.queue_overview("img-1", "2026-12-01T00:00:00+00:00")
    spent = dataclasses.replace(settings, ai_overview_monthly_budget_usd=0.0)
    for c in owner(spent, fake_solver, writer):
        assert overview_of(c) == {
            "state": "queued",
            "failure": None,
            "waiting": "Waiting for next month's budget.",
        }
    closed = dataclasses.replace(settings, public_gallery_enabled=False)
    for c in owner(closed, fake_solver, writer):
        assert overview_of(c)["waiting"] == "Waiting for the public gallery to be switched on."
    assert writer.requests == []


# -- all that are missing ------------------------------------------------------------------


def test_missing_counts_what_has_no_overview_and_names_the_likely_cost(
    settings: Settings, db: Database, client: TestClient, writer: FakeWriter
) -> None:
    seed(settings, db, "img-1")
    seed(settings, db, "img-2")
    seed(settings, db, "img-3", facts=[])  # nothing to write about
    seed(settings, db, "img-4", published=False)
    seed(settings, db, "img-5", facts=None)  # an old export, edited since: export it first
    db.update_image("img-5", {"exported_hash": "as-exported"})
    assert client.get("/api/ai/missing").json() == {
        "count": 2,
        "estimated_usd": pytest.approx(0.56),
        "needs_export": 1,
    }
    assert client.post("/api/ai/missing").json() == {"queued": 2, "needs_export": 1}
    wait_overview(client, {"ready"}, "img-1")
    wait_overview(client, {"ready"}, "img-2")
    assert client.get("/api/ai/missing").json() == {
        "count": 0,
        "estimated_usd": 0.0,
        "needs_export": 1,
    }
    assert client.post("/api/ai/missing").json() == {"queued": 0, "needs_export": 1}
    assert len(writer.requests) == 2


def test_writing_all_is_refused_while_the_feature_is_off(
    settings: Settings, db: Database, fake_solver: FakeSolver, writer: FakeWriter
) -> None:
    off = dataclasses.replace(settings, ai_overview_enabled=False)
    seed(off, db)
    for c in owner(off, fake_solver, writer):
        resp = c.post("/api/ai/missing")
        assert resp.status_code == 409
        assert resp.json() == {"detail": "AI overviews are switched off."}
    assert db.get_overview("img-1") is None


def test_writing_all_past_the_budget_leaves_the_rest_waiting(
    settings: Settings, db: Database, fake_solver: FakeSolver
) -> None:
    tight = dataclasses.replace(settings, ai_overview_monthly_budget_usd=0.01)
    for n in (1, 2, 3):
        seed(tight, db, f"img-{n}")
    writer = FakeWriter(usages=((Usage(input_tokens=100_000), True, True),))
    for c in owner(tight, fake_solver, writer):
        assert c.post("/api/ai/missing").json() == {"queued": 3, "needs_export": 0}
        wait_overview(c, {"ready"}, "img-1")
        time.sleep(0.05)
        states = [overview_of(c, f"img-{n}") for n in (2, 3)]
        assert [s["state"] for s in states] == ["queued", "queued"]
        assert {s["waiting"] for s in states} == {"Waiting for next month's budget."}
    assert len(writer.requests) == 1


# -- the account notice --------------------------------------------------------------------


def test_status_carries_the_account_notice_while_the_queue_is_paused(
    settings: Settings, db: Database, fake_solver: FakeSolver
) -> None:
    seed(settings, db)
    writer = FakeWriter(OverviewFailure("key_refused"), written(), usages=())
    for c in owner(settings, fake_solver, writer):
        assert c.get("/api/ai/status").json() == {"notice": None}
        c.post("/api/ai/missing")
        for _ in range(300):
            if c.get("/api/ai/status").json()["notice"]:
                break
            time.sleep(0.01)
        assert c.get("/api/ai/status").json() == {"notice": FAILURE_SENTENCES["key_refused"]}
        assert overview_of(c) == {
            "state": "queued",
            "failure": None,
            "waiting": FAILURE_SENTENCES["key_refused"],
        }
        # The owner asking again is a reason to try again.
        assert c.post("/api/images/img-1/overview").status_code == 200
        wait_overview(c, {"ready"})
        assert c.get("/api/ai/status").json() == {"notice": None}


def test_saving_the_config_lets_a_paused_queue_try_again_and_switching_on_writes_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data = tmp_path / "data"
    data.mkdir()
    seed_owner(data, anthropic_api_key="k", public_gallery_enabled=True)
    writer = FakeWriter(OverviewFailure("no_credits"), written(), usages=())
    with env_app_client(tmp_path, monkeypatch, overview_writer=writer) as c:
        login(c)
        settings: Settings = c.app.state.settings_source.current()  # type: ignore[attr-defined]
        db = Database(settings.db_path)
        seed(settings, db, "img-1")
        seed(settings, db, "img-2", published=False)
        assert c.put("/api/config", json={"ai_overview_enabled": True}).status_code == 200
        time.sleep(0.05)
        assert db.get_overview("img-1") is None  # switching on writes nothing by itself
        publish(c, "img-2")
        for _ in range(300):
            if c.get("/api/ai/status").json()["notice"]:
                break
            time.sleep(0.01)
        assert c.get("/api/ai/status").json()["notice"] == FAILURE_SENTENCES["no_credits"]
        assert c.put("/api/config", json={"ai_overview_monthly_budget_usd": 6}).status_code == 200
        wait_overview(c, {"ready"}, "img-2")
        assert c.get("/api/ai/status").json() == {"notice": None}


# -- who may -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "method, path",
    [
        ("post", "/api/images/img-1/overview"),
        ("get", "/api/ai/missing"),
        ("post", "/api/ai/missing"),
        ("get", "/api/ai/status"),
    ],
)
def test_the_owner_routes_need_a_session(
    settings: Settings,
    db: Database,
    fake_solver: FakeSolver,
    writer: FakeWriter,
    method: str,
    path: str,
) -> None:
    seed(settings, db)
    with make_client(settings, lambda: fake_solver, overview_writer=writer) as anon:
        assert getattr(anon, method)(path).status_code == 401
    assert db.get_overview("img-1") is None


def test_a_publish_or_an_export_still_succeeds_when_queueing_the_overview_breaks(
    settings: Settings, db: Database, client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    seed(settings, db, published=False)
    worker = client.app.state.ai_worker  # type: ignore[attr-defined]

    def broken(*args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("disk I/O error")

    monkeypatch.setattr(worker.db, "queue_overview", broken)
    resp = client.put("/api/images/img-1/published", json={"published": True})
    assert resp.status_code == 200 and resp.json()["published"] is True
