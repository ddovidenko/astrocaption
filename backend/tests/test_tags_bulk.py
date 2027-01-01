"""A telescope and a site for every photo the list's search and filters match, in one step
(#510, part 2b): the dry run's numbers, the write, and the title trim."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import tile_worker
from app.config import Settings
from app.db import Database
from app.models import SolveStatus
from tests.conftest import login, make_client, make_settings, numbers, seed_image
from tests.test_api import _backdate
from tests.test_tags import HOME, PARK, S30, S50, UNKNOWN_SITE, UNKNOWN_TELESCOPE

URL = "/api/images/tags"
THEN = "2026-12-01T00:00:00+00:00"


@pytest.fixture
def geared(tmp_path: Path) -> Settings:
    return make_settings(
        tmp_path,
        equipment=(S30, S50),
        equipment_default="seestar-s30",
        observer_sites=(HOME, PARK),
        observer_default_site="home",
    )


@pytest.fixture
def db(geared: Settings) -> Database:
    db = Database(geared.db_path)
    geared.ensure_dirs()
    db.init()
    return db


@pytest.fixture
def client(geared: Settings, db: Database) -> Iterator[TestClient]:
    with make_client(geared, lambda: None) as c:
        login(c)
        yield c


def _seed(geared: Settings, db: Database, count: int, **fields: object) -> list[str]:
    """``count`` photos, oldest first, each given ``fields`` and an old ``updated_at``. Not
    waiting for a solve unless ``fields`` say so: a seeded row is queued, and a queued row is
    written without the stamp."""
    fields = {"solve_status": SolveStatus.FAILED, **fields}
    start = len(db.list_images(100).items)
    ids = [f"img-{start + n:03d}" for n in range(count)]
    for image_id in ids:
        seed_image(geared, db, image_id, width=60)
        db.update_image(image_id, fields)
        with db.connect() as conn:
            conn.execute("UPDATE images SET updated_at = ? WHERE id = ?", (THEN, image_id))
    return ids


def _rows(db: Database) -> dict[str, tuple[Any, ...]]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT id, title, equipment_id, site_id, updated_at FROM images ORDER BY id"
        ).fetchall()
    return {r["id"]: tuple(r)[1:] for r in rows}


def _post(client: TestClient, body: dict[str, Any], **params: str) -> Any:
    resp = client.post(URL, json=body, params=params)
    assert resp.status_code == 200, resp.text
    return numbers(resp.json())


def test_dry_run_counts_and_writes_nothing(
    client: TestClient,
    geared: Settings,
    db: Database,
) -> None:
    _seed(geared, db, 22)
    _seed(geared, db, 5, equipment_id="seestar-s30", site_id="home")
    _seed(geared, db, 3, title="Veil (Seestar S30 @ Home)")
    was = _rows(db)
    body = {"equipment_id": "seestar-s30", "site_id": "home", "trim_titles": True, "dry_run": True}
    assert _post(client, body) == {"matched": 30, "changed": 25, "trimmed": 3, "applied": False}
    assert _rows(db) == was


def test_apply_reaches_every_matching_row_beyond_the_first_page(
    client: TestClient,
    geared: Settings,
    db: Database,
) -> None:
    ids = _seed(geared, db, 30)
    answer = _post(client, {"equipment_id": "s50", "site_id": "cherry-springs"})
    assert answer == {"matched": 30, "changed": 30, "trimmed": 0, "applied": True}
    rows = _rows(db)
    assert {(r[1], r[2]) for r in rows.values()} == {("s50", "cherry-springs")}
    assert all(rows[i][3] > THEN for i in ids)
    # The titles were not asked about.
    assert {r[0] for r in rows.values()} == {"Orion"}


@pytest.mark.parametrize(
    "params",
    [{"q": "veil"}, {"status": "solved"}, {"published": "true"}, {"since": "2026-06-01"}],
)
def test_apply_leaves_rows_outside_the_filter_alone(
    client: TestClient,
    geared: Settings,
    db: Database,
    params: dict[str, str],
) -> None:
    (out,) = _seed(geared, db, 1)
    (inside,) = _seed(geared, db, 1, title="Veil", solve_status=SolveStatus.SOLVED, published=True)
    with db.connect() as conn:
        conn.execute(
            "UPDATE images SET created_at = ? WHERE id = ?", ("2026-01-01T00:00:00+00:00", out)
        )
    was = _rows(db)[out]
    answer = _post(client, {"equipment_id": "s50"}, **params)
    assert (answer["matched"], answer["changed"]) == (1, 1)
    rows = _rows(db)
    assert rows[inside][1] == "s50" and rows[out] == was


def test_a_missing_key_leaves_that_tag_alone_and_null_clears_one(
    client: TestClient,
    geared: Settings,
    db: Database,
) -> None:
    (one,) = _seed(geared, db, 1, equipment_id="s50", site_id="home")
    assert _post(client, {"site_id": "cherry-springs"})["changed"] == 1
    assert _rows(db)[one][1:3] == ("s50", "cherry-springs")
    assert _post(client, {"equipment_id": None})["changed"] == 1
    assert _rows(db)[one][1:3] == (None, "cherry-springs")


def test_trim_uses_each_photos_own_site_when_the_site_is_left(
    client: TestClient,
    geared: Settings,
    db: Database,
) -> None:
    (home,) = _seed(geared, db, 1, site_id="home", title="M 31 (S50 Pro @ Home)")
    (park,) = _seed(
        geared, db, 1, site_id="cherry-springs", title="M 33 (S50 Pro @ Cherry Springs Park, PA)"
    )
    (bare,) = _seed(geared, db, 1, title="M 42 (S50 Pro)")
    (miss,) = _seed(geared, db, 1, site_id="home", title="M 45 (S50 Pro @ Cherry Springs Park, PA)")
    answer = _post(client, {"equipment_id": "s50", "trim_titles": True})
    assert answer == {"matched": 4, "changed": 4, "trimmed": 3, "applied": True}
    rows = _rows(db)
    assert [rows[i][0] for i in (home, park, bare, miss)] == [
        "M 31",
        "M 33",
        "M 42",
        "M 45 (S50 Pro @ Cherry Springs Park, PA)",
    ]


def test_trim_alone_changes_titles_and_no_tag(
    client: TestClient,
    geared: Settings,
    db: Database,
) -> None:
    (tagged,) = _seed(
        geared, db, 1, equipment_id="s50", site_id="home", title="M 31 (S50 Pro @ Home)"
    )
    (plain,) = _seed(geared, db, 1, equipment_id="s50", site_id="home")
    # A stored id the config does not hold counts as none.
    (stray,) = _seed(geared, db, 1, equipment_id="gone", site_id="home", title="M 1 (Home)")
    answer = _post(client, {"trim_titles": True})
    assert answer == {"matched": 3, "changed": 0, "trimmed": 2, "applied": True}
    rows = _rows(db)
    assert rows[tagged][:3] == ("M 31", "s50", "home") and rows[tagged][3] > THEN
    assert rows[plain][3] == THEN  # nothing about it changed: no stamp
    assert rows[stray][:3] == ("M 1", "gone", "home")


def test_refusals_write_nothing(
    client: TestClient,
    anon_client: TestClient,
    geared: Settings,
    db: Database,
) -> None:
    _seed(geared, db, 2)
    was = _rows(db)
    nothing = client.post(URL, json={})
    assert (nothing.status_code, nothing.json()["detail"]) == (
        422,
        "Name the telescope or the site to change.",
    )
    # A dry run that names nothing is the dialog's first question: how many match.
    assert _post(client, {"dry_run": True}) == {
        "matched": 2,
        "changed": 0,
        "trimmed": 0,
        "applied": False,
    }
    for body, sentence in (
        ({"equipment_id": "zz-top"}, UNKNOWN_TELESCOPE),
        ({"site_id": "zz-top", "dry_run": True}, UNKNOWN_SITE),
    ):
        resp = client.post(URL, json=body)
        assert (resp.status_code, resp.json()["detail"]) == (422, sentence)
        assert "zz-top" not in resp.text
    assert client.post(URL, json={"equipment_id": "s50", "title": "x"}).status_code == 422
    assert client.post(URL, json={"equipment_id": "s50"}, params={"limit": "1"}).status_code == 200
    assert anon_client.post(URL, json={"equipment_id": "s50"}).status_code == 401
    rows = _rows(db)
    # The one accepted call above is the only write.
    assert {r[1] for r in rows.values()} == {"s50"} and {r[0] for r in was.values()} == {"Orion"}


def test_unchanged_rows_keep_their_stamp_and_a_row_being_solved_gets_none(
    client: TestClient,
    geared: Settings,
    db: Database,
) -> None:
    (same,) = _seed(geared, db, 1, equipment_id="s50")
    (solving,) = _seed(geared, db, 1, solve_status=SolveStatus.SOLVING)
    (queued,) = _seed(geared, db, 1, solve_status=SolveStatus.PENDING)
    (idle,) = _seed(geared, db, 1)
    _backdate(geared, idle, 5)
    before = _rows(db)
    answer = _post(client, {"equipment_id": "s50"})
    assert (answer["matched"], answer["changed"]) == (4, 3)
    rows = _rows(db)
    assert rows[same] == before[same]
    assert (rows[solving][1], rows[solving][3]) == ("s50", THEN)
    assert (rows[queued][1], rows[queued][3]) == ("s50", THEN)
    assert rows[idle][1] == "s50" and rows[idle][3] > before[idle][3]


def test_the_export_and_the_overview_are_left_alone(
    client: TestClient,
    geared: Settings,
    db: Database,
) -> None:
    (one,) = _seed(
        geared,
        db,
        1,
        exported_at=THEN,
        exported_hash="h",
        exported_labels_json="[]",
        title="Orion (S50 Pro)",
    )
    assert db.queue_overview(one, THEN)
    overview = db.get_overview(one)
    assert _post(client, {"equipment_id": "s50", "trim_titles": True})["trimmed"] == 1
    stored = db.get_image(one)
    assert stored is not None and (stored.title, stored.equipment_id) == ("Orion", "s50")
    assert (stored.exported_at, stored.exported_hash, stored.exported_labels_json) == (
        THEN,
        "h",
        "[]",
    )
    assert db.get_overview(one) == overview


def test_gallery_not_ready_narrows_the_bulk(
    client: TestClient,
    geared: Settings,
    db: Database,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first, second = _seed(geared, db, 2)

    async def not_ready(self: object) -> tuple[list[str], list[str]]:
        return [first], []

    monkeypatch.setattr(tile_worker.TileWorker, "not_ready", not_ready)
    answer = _post(client, {"equipment_id": "s50"}, gallery="not_ready")
    assert (answer["matched"], answer["changed"]) == (1, 1)
    rows = _rows(db)
    assert (rows[first][1], rows[second][1]) == ("s50", None)


def test_a_failed_write_changes_no_row(
    client: TestClient,
    geared: Settings,
    db: Database,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _seed(geared, db, 3)
    was = _rows(db)
    import app.db as dbmod

    real = dbmod._image_update
    calls = 0

    def third_fails(*args: Any, **kwargs: Any) -> Any:
        nonlocal calls
        calls += 1
        if calls == 3:
            raise sqlite3.OperationalError("disk I/O error at /srv/data/app.db")
        return real(*args, **kwargs)

    monkeypatch.setattr(dbmod, "_image_update", third_fails)
    with pytest.raises(sqlite3.OperationalError):  # in service: a bare 500, no text of it
        client.post(URL, json={"equipment_id": "s50"})
    assert calls == 3 and _rows(db) == was


def test_the_same_numbers_over_other_photos_write_nothing(
    client: TestClient, geared: Settings, db: Database
) -> None:
    """One photo deleted and another uploaded since the count: two match as before, and
    they are not the two the owner was shown. The dry run's mark tells (#524)."""
    first, _second = _seed(geared, db, 2)
    counted = client.post(URL, json={"equipment_id": "s50", "dry_run": True}).json()
    expect = {k: counted[k] for k in ("matched", "changed", "trimmed", "seen")}
    assert db.delete_image(first)
    seed_image(geared, db, "newcomer", width=60)
    was = _rows(db)
    late = client.post(URL, json={"equipment_id": "s50", "expect": expect})
    assert (late.status_code, late.json()["detail"]) == (
        409,
        "The photos have changed since they were counted. Check the numbers again.",
    )
    assert _rows(db) == was
    # The same photos with another outcome: one of them has the telescope already.
    fresh = client.post(URL, json={"equipment_id": "s50", "dry_run": True}).json()
    db.update_image("newcomer", {"equipment_id": "s50"})
    db.update_image(_second, {"site_id": None})
    moved = client.post(URL, json={"equipment_id": "s50", "dry_run": True}).json()
    assert moved["seen"] != fresh["seen"]


def test_an_apply_whose_numbers_moved_since_the_count_writes_nothing(
    client: TestClient, geared: Settings, db: Database
) -> None:
    """There is no undo, so the write is held to what the owner was shown: a photo that
    arrived, or left the filter, between the count and the confirmation stops it."""
    _seed(geared, db, 2)
    counted = _post(client, {"equipment_id": "s50", "dry_run": True})
    assert counted == {"matched": 2, "changed": 2, "trimmed": 0, "applied": False}
    expect = {k: counted[k] for k in ("matched", "changed", "trimmed")}
    _seed(geared, db, 1)
    was = _rows(db)
    late = client.post(URL, json={"equipment_id": "s50", "expect": expect})
    assert (late.status_code, late.json()["detail"]) == (
        409,
        "The photos have changed since they were counted. Check the numbers again.",
    )
    assert _rows(db) == was
    fresh = {"matched": 3, "changed": 3, "trimmed": 0}
    assert _post(client, {"equipment_id": "s50", "expect": fresh})["applied"] is True
    assert {r[1] for r in _rows(db).values()} == {"s50"}
    # Not a number, or a key too many, is refused before anything is read.
    assert (
        client.post(URL, json={"equipment_id": "s50", "expect": {"matched": 3}}).status_code == 422
    )


def test_none_leaves_alone_a_tag_the_config_has_lost(
    client: TestClient, geared: Settings, db: Database
) -> None:
    """Such a photo already reads as having none; taking the stored id off would make final
    what restoring the entry in config.json can still undo. A real choice does replace it."""
    (stray,) = _seed(geared, db, 1, equipment_id="gone", site_id="lost")
    (held,) = _seed(geared, db, 1, equipment_id="s50", site_id="home")
    answer = _post(client, {"equipment_id": None, "site_id": None})
    assert (answer["matched"], answer["changed"]) == (2, 1)
    rows = _rows(db)
    assert rows[stray][1:4] == ("gone", "lost", THEN) and rows[held][1:3] == (None, None)
    assert _post(client, {"equipment_id": "s50"})["changed"] == 2
    assert _rows(db)[stray][1:3] == ("s50", "lost")


def test_a_search_by_a_telescopes_name_gives_the_bulk_the_lists_own_rows(
    client: TestClient, geared: Settings, db: Database
) -> None:
    (tagged,) = _seed(geared, db, 1, equipment_id="s50")
    (other,) = _seed(geared, db, 1, equipment_id="seestar-s30")
    listed = [i["id"] for i in client.get("/api/images", params={"q": "s50 pro"}).json()["items"]]
    assert listed == [tagged]
    answer = _post(client, {"site_id": "home"}, q="s50 pro", until="2099-01-01")
    assert (answer["matched"], answer["changed"]) == (1, 1)
    rows = _rows(db)
    assert (rows[tagged][2], rows[other][2]) == ("home", None)


# -- by a list of ids (#513) ----------------------------------------------------------------

BOTH = "Give the photos by id or by the list's filters, not both."


def test_ids_name_the_photos_and_nothing_else_changes(
    client: TestClient, geared: Settings, db: Database
) -> None:
    a, b, c = _seed(geared, db, 3)
    was = _rows(db)
    answer = _post(client, {"equipment_id": "s50", "ids": [a, c]})
    assert answer == {"matched": 2, "changed": 2, "trimmed": 0, "applied": True}
    rows = _rows(db)
    assert (rows[a][1], rows[c][1]) == ("s50", "s50") and rows[b] == was[b]


def test_an_id_that_is_gone_is_left_out_and_not_an_error(
    client: TestClient, geared: Settings, db: Database
) -> None:
    (a,) = _seed(geared, db, 1)
    answer = _post(client, {"equipment_id": "s50", "ids": [a, "no-such-photo"], "dry_run": True})
    assert (answer["matched"], answer["changed"]) == (1, 1)


def test_ids_are_one_to_five_hundred_unique_and_never_beside_a_filter(
    client: TestClient, geared: Settings, db: Database
) -> None:
    (a,) = _seed(geared, db, 1)
    was = _rows(db)
    many = [f"id-{n}" for n in range(501)]
    for ids in ([], many, [a, a], [""], ["x" * 65], [7]):
        resp = client.post(URL, json={"equipment_id": "s50", "ids": ids})
        assert resp.status_code == 422, ids[:2]
    assert client.post(URL, json={"equipment_id": "s50", "ids": many[:500]}).status_code == 200
    for params in (
        {"q": "veil"},
        {"status": "failed"},
        {"published": "true"},
        {"kind": "galaxy"},
        {"since": "2026-01-01"},
        {"until": "2026-01-01"},
        {"entry": "messier:M 42"},
        {"gallery": "not_ready"},
    ):
        both = client.post(URL, json={"equipment_id": "s50", "ids": [a]}, params=params)
        assert (both.status_code, both.json()["detail"]) == (422, BOTH), params
    assert _rows(db) == was


def test_a_photo_deleted_since_the_count_refuses_the_write_by_ids(
    client: TestClient, geared: Settings, db: Database
) -> None:
    a, b = _seed(geared, db, 2)
    counted = _post(client, {"equipment_id": "s50", "ids": [a, b], "dry_run": True})
    expect = {k: counted[k] for k in ("matched", "changed", "trimmed")}
    assert db.delete_image(b)
    was = _rows(db)
    late = client.post(URL, json={"equipment_id": "s50", "ids": [a, b], "expect": expect})
    assert late.status_code == 409 and _rows(db) == was


def test_a_busy_photo_named_by_id_keeps_its_stamp(
    client: TestClient, geared: Settings, db: Database
) -> None:
    (solving,) = _seed(geared, db, 1, solve_status=SolveStatus.SOLVING)
    _post(client, {"equipment_id": "s50", "ids": [solving]})
    assert _rows(db)[solving][1::2] == ("s50", THEN)
