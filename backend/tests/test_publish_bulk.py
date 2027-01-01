"""Publishing and unpublishing several photos in one step (#513): by a list of ids or by the
list's own filters, with the numbers first and the write held to them."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import Database
from app.models import SolveStatus
from tests.conftest import login, make_client, publish_exported, seed_image
from tests.conftest import numbers as _numbers

URL = "/api/images/published"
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


def _exported(settings: Settings, db: Database, image_id: str, *, published: bool) -> str:
    publish_exported(settings, db, image_id)
    db.update_image(image_id, {"published": published})
    return image_id


def _plain(settings: Settings, db: Database, image_id: str, status: SolveStatus) -> str:
    seed_image(settings, db, image_id, width=60)
    db.update_image(image_id, {"solve_status": status.value})
    return image_id


def _mixed(settings: Settings, db: Database) -> tuple[str, str, str, str]:
    """One that can be published, one solved without an export, one not solved, one that is
    published already."""
    return (
        _exported(settings, db, "ready", published=False),
        _plain(settings, db, "no-export", SolveStatus.SOLVED),
        _plain(settings, db, "failed", SolveStatus.FAILED),
        _exported(settings, db, "live", published=True),
    )


def _state(db: Database) -> dict[str, tuple[bool, str]]:
    with db.connect() as conn:
        rows = conn.execute("SELECT id, published, updated_at FROM images").fetchall()
    return {r["id"]: (bool(r["published"]), r["updated_at"]) for r in rows}


def _calls(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> dict[str, list[str]]:
    """What the route asks of the two workers, in place of their real work."""
    seen: dict[str, list[str]] = {"enqueue": [], "forget": [], "overview": []}
    state: Any = client.app.state  # type: ignore[attr-defined]
    monkeypatch.setattr(state.tile_worker, "enqueue", seen["enqueue"].append)
    monkeypatch.setattr(state.tile_worker, "forget", seen["forget"].append)

    def on_published(rec: Any) -> bool:
        seen["overview"].append(rec.id)
        return False

    monkeypatch.setattr(state.ai_worker, "on_published", on_published)
    return seen


def test_publish_by_ids_counts_first_then_publishes_what_it_can(
    client: TestClient, settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    ids = list(_mixed(settings, db))
    with db.connect() as conn:  # stamps are to the second: an old one shows a new one
        conn.execute("UPDATE images SET updated_at = '2026-12-01T00:00:00+00:00'")
    seen = _calls(client, monkeypatch)
    was = _state(db)
    numbers = {
        "matched": 4,
        "changed": 1,
        "skipped": {"unsolved": 1, "unexported": 1, "already": 1},
    }
    counted = client.post(URL, json={"published": True, "ids": ids, "dry_run": True})
    assert (counted.status_code, _numbers(counted.json())) == (200, {**numbers, "applied": False})
    assert _state(db) == was and seen == {"enqueue": [], "forget": [], "overview": []}

    expect = {"matched": 4, "changed": 1, "unsolved": 1, "unexported": 1, "already": 1}
    done = client.post(URL, json={"published": True, "ids": ids, "expect": expect})
    assert (done.status_code, _numbers(done.json())) == (200, {**numbers, "applied": True})
    now = _state(db)
    assert now["ready"][0] is True and now["ready"][1] > was["ready"][1]
    assert {k: now[k] for k in ("no-export", "failed", "live")} == {
        k: was[k] for k in ("no-export", "failed", "live")
    }
    # Only the photo that changed is queued for tiles and offered to the overview writer.
    assert seen == {"enqueue": ["ready"], "forget": [], "overview": ["ready"]}


def test_unpublish_by_the_lists_filter_reaches_every_published_photo(
    client: TestClient, settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mixed(settings, db)
    _exported(settings, db, "live-2", published=True)
    seen = _calls(client, monkeypatch)
    done = client.post(URL, json={"published": False}, params={"published": "true"})
    assert _numbers(done.json()) == {
        "matched": 2,
        "changed": 2,
        "skipped": {"unsolved": 0, "unexported": 0, "already": 0},
        "applied": True,
    }
    assert [k for k, v in _state(db).items() if v[0]] == []
    assert sorted(seen["forget"]) == ["live", "live-2"] and seen["enqueue"] == []
    # With no filter, the ones that were never published are counted as already so.
    again = client.post(URL, json={"published": False, "dry_run": True}).json()
    assert (again["matched"], again["changed"], again["skipped"]["already"]) == (5, 0, 5)


def test_a_write_whose_numbers_moved_changes_nothing(
    client: TestClient, settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    ids = list(_mixed(settings, db))
    seen = _calls(client, monkeypatch)
    expect = {"matched": 4, "changed": 1, "unsolved": 1, "unexported": 1, "already": 1}
    db.update_image("ready", {"published": True})  # published elsewhere since the count
    was = _state(db)
    late = client.post(URL, json={"published": True, "ids": ids, "expect": expect})
    assert (late.status_code, late.json()["detail"]) == (409, MOVED)
    assert _state(db) == was and seen["enqueue"] == []
    # A photo that went away is left out, and that too moves the numbers.
    assert db.delete_image("failed")
    gone = client.post(URL, json={"published": True, "ids": ids, "dry_run": True}).json()
    assert (gone["matched"], gone["skipped"]["unsolved"]) == (3, 0)


def test_the_same_numbers_over_other_photos_change_nothing(
    client: TestClient, settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    """By the list's filter: one photo left it and another entered it since the count, so
    the numbers agree and the photos do not. The dry run's mark tells (#524)."""
    _exported(settings, db, "a", published=False)
    _exported(settings, db, "b", published=False)
    seen = _calls(client, monkeypatch)
    params = {"published": "false"}
    counted = client.post(URL, json={"published": True, "dry_run": True}, params=params).json()
    assert (counted["matched"], counted["changed"]) == (2, 2)
    expect = {
        "matched": 2,
        "changed": 2,
        "unsolved": 0,
        "unexported": 0,
        "already": 0,
        "seen": counted["seen"],
    }
    db.update_image("a", {"published": True})  # left the filter
    _exported(settings, db, "c", published=False)  # entered it
    was = _state(db)
    again = client.post(URL, json={"published": True, "dry_run": True}, params=params).json()
    assert _numbers(again) == _numbers(counted) and again["seen"] != counted["seen"]
    late = client.post(URL, json={"published": True, "expect": expect}, params=params)
    assert (late.status_code, late.json()["detail"]) == (409, MOVED)
    assert _state(db) == was and seen["enqueue"] == []
    # A page loaded before there was a mark sends the numbers alone, and is held to them.
    del expect["seen"]
    old = client.post(URL, json={"published": True, "expect": expect}, params=params)
    assert old.status_code == 200 and sorted(seen["enqueue"]) == ["b", "c"]


def test_refusals(client: TestClient, settings: Settings, db: Database) -> None:
    ids = list(_mixed(settings, db))
    was = _state(db)
    for body in (
        {"ids": ids},  # which way?
        {"published": "yes", "ids": ids},
        {"published": 1, "ids": ids},
        {"published": True, "ids": []},
        {"published": True, "ids": None},  # "no ids" is said by leaving the key out
        {"published": True, "ids": ids, "expect": {"matched": 4}},
        {"published": True, "ids": ids, "extra": 1},
    ):
        assert client.post(URL, json=body).status_code == 422, body
    both = client.post(URL, json={"published": True, "ids": ids}, params={"q": "x"})
    assert both.status_code == 422
    assert _state(db) == was


def test_signed_out_is_refused(settings: Settings, db: Database) -> None:
    _mixed(settings, db)
    with make_client(settings, lambda: None) as anon:
        resp = anon.post(URL, json={"published": True, "ids": ["ready"]})
    assert resp.status_code == 401 and _state(db)["ready"][0] is False


def test_the_gallery_not_ready_filter_means_what_the_list_shows(
    client: TestClient, settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mixed(settings, db)
    _exported(settings, db, "live-2", published=True)
    state: Any = client.app.state  # type: ignore[attr-defined]

    async def not_ready() -> tuple[list[str], list[str]]:
        return ["live"], []

    monkeypatch.setattr(state.tile_worker, "not_ready", not_ready)
    listed = client.get("/api/images", params={"gallery": "not_ready"}).json()["items"]
    counted = client.post(
        URL, json={"published": False, "dry_run": True}, params={"gallery": "not_ready"}
    ).json()
    assert [i["id"] for i in listed] == ["live"] and counted["matched"] == 1


def test_one_photos_follow_up_failing_does_not_strand_the_rest(
    client: TestClient, settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The photos are published by then: an answer of 500 would say otherwise, and the ones
    after the failure would never be queued for their tiles."""
    ids = [_exported(settings, db, name, published=False) for name in ("one", "two", "three")]
    state: Any = client.app.state  # type: ignore[attr-defined]
    queued: list[str] = []

    def enqueue(image_id: str) -> None:
        if image_id == "one":
            raise RuntimeError("the queue is full")
        queued.append(image_id)

    monkeypatch.setattr(state.tile_worker, "enqueue", enqueue)
    monkeypatch.setattr(state.ai_worker, "on_published", lambda rec: False)
    done = client.post(URL, json={"published": True, "ids": ids})
    assert (done.status_code, done.json()["changed"]) == (200, 3)
    assert queued == ["two", "three"]
    assert all(published for published, _ in _state(db).values())
