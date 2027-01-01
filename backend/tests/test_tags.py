"""A telescope and a site on each photo (#510, part 2a): schema 13, the tags route, the
upload's two fields and the owner's search by their names."""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.config import Equipment, ObserverSite, Settings, load_settings
from app.db import SCHEMA_VERSION, Database, ListFilter, UnknownCursor
from app.models import SolveStatus
from tests.conftest import (
    FakeSolver,
    env_for,
    login,
    make_client,
    make_settings,
    publish_exported,
    seed_image,
    upload,
    wait_for_status,
)
from tests.test_api import _backdate
from tests.test_config_api import (
    NAMIBIA,
    _put_equipment,
    _put_sites,
    _scope,
    _site,
    owner_client,
    read_config,
)
from tests.test_config_api import S50 as S50_DICT

S30 = Equipment("seestar-s30", "Seestar S30", "")
S50 = Equipment("s50", "S50 Pro", "with the mosaic mode")
HOME = ObserverSite("home", "Home", 41.7, -77.8, None)
PARK = ObserverSite("cherry-springs", "Cherry Springs Park, PA", 41.66, -77.82, None)
UNKNOWN_TELESCOPE = "That telescope is no longer in Config. Reload the page and choose again."
UNKNOWN_SITE = "That site is no longer in Config. Reload the page and choose again."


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
def client(geared: Settings, fake_solver: FakeSolver) -> Iterator[TestClient]:
    with make_client(geared, lambda: fake_solver) as c:
        login(c)
        yield c


def _tags(body: dict[str, Any]) -> tuple[object, object]:
    return body["equipment_id"], body["site_id"]


# -- schema 13 ------------------------------------------------------------------------------


def test_migration_13_adds_the_tag_columns_empty(settings: Settings) -> None:
    db = Database(settings.db_path)
    rec = seed_image(settings, db)
    with db.connect() as conn:  # rewind to the version-12 shape
        conn.execute("ALTER TABLE images DROP COLUMN equipment_id")
        conn.execute("ALTER TABLE images DROP COLUMN site_id")
        conn.execute("PRAGMA user_version = 12")
    db.init()
    with db.connect() as conn:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
        row = conn.execute("SELECT equipment_id, site_id FROM images").fetchone()
    assert tuple(row) == (None, None)
    stored = db.get_image(rec.id)
    assert stored is not None and (stored.equipment_id, stored.site_id) == (None, None)


def test_migration_13_is_safe_on_a_rewound_database(settings: Settings) -> None:
    db = Database(settings.db_path)
    seed_image(settings, db)
    with db.connect() as conn:  # an older step's test rewinds and keeps the newer columns
        conn.execute("PRAGMA user_version = 12")
    db.init()
    with db.connect() as conn:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION


def test_the_record_round_trips_its_tags(settings: Settings) -> None:
    db = Database(settings.db_path)
    rec = seed_image(settings, db)
    db.update_image(rec.id, {"equipment_id": "s50", "site_id": "home"})
    stored = db.get_image(rec.id)
    assert stored is not None and (stored.equipment_id, stored.site_id) == ("s50", "home")


def test_a_tag_config_does_not_hold_reads_as_none(
    client: TestClient, geared: Settings, sample_jpeg: Path
) -> None:
    image = upload(client, sample_jpeg)
    Database(geared.db_path).update_image(image["id"], {"equipment_id": "gone", "site_id": "home"})
    assert _tags(client.get(f"/api/images/{image['id']}").json()) == (None, "home")
    assert _tags(client.get("/api/images").json()["items"][0]) == (None, "home")


# -- PUT /api/images/{id}/tags ---------------------------------------------------------------


def test_tags_are_set_cleared_and_a_no_op_leaves_updated_at_alone(
    client: TestClient, geared: Settings, sample_jpeg: Path
) -> None:
    image = wait_for_status(client, upload(client, sample_jpeg)["id"], {"solved"})
    _backdate(geared, image["id"], 5)
    before = client.get(f"/api/images/{image['id']}").json()["updated_at"]
    url = f"/api/images/{image['id']}/tags"
    resp = client.put(url, json={"equipment_id": "s50", "site_id": "cherry-springs"})
    assert resp.status_code == 200, resp.text
    assert _tags(resp.json()) == ("s50", "cherry-springs")
    assert resp.json()["updated_at"] > before
    stamped = resp.json()["updated_at"]
    again = client.put(url, json={"equipment_id": "s50", "site_id": "cherry-springs"})
    assert again.json()["updated_at"] == stamped
    # Only the key that is sent is written: the other is left as the row has it, whatever
    # the page that sent this one happens to hold.
    cleared = client.put(url, json={"equipment_id": None})
    assert _tags(cleared.json()) == (None, "cherry-springs")
    moved = client.put(url, json={"site_id": "home"})
    assert _tags(moved.json()) == (None, "home")


def test_tags_refuse_what_config_does_not_hold_in_plain_words(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path
) -> None:
    image = upload(client, sample_jpeg)
    url = f"/api/images/{image['id']}/tags"
    was = _tags(client.get(f"/api/images/{image['id']}").json())
    for body, sentence in (
        ({"equipment_id": "zz-top", "site_id": None}, UNKNOWN_TELESCOPE),
        ({"equipment_id": None, "site_id": "zz-top"}, UNKNOWN_SITE),
    ):
        resp = client.put(url, json=body)
        assert (resp.status_code, resp.json()["detail"]) == (422, sentence)
        assert "zz-top" not in resp.text
    alone = client.put(url, json={"site_id": "zz-top"})  # one key, checked all the same
    assert (alone.status_code, alone.json()["detail"]) == (422, UNKNOWN_SITE)
    assert client.put(url, json={"site_id": "home", "title": "x"}).status_code == 422
    nothing = client.put(url, json={})
    assert (nothing.status_code, nothing.json()["detail"]) == (
        422,
        "Name the telescope or the site to change.",
    )
    assert client.put(url, json={"equipment_id": "S 50", "site_id": None}).status_code == 422
    assert _tags(client.get(f"/api/images/{image['id']}").json()) == was
    missing = client.put("/api/images/nope/tags", json={"equipment_id": None, "site_id": None})
    assert missing.status_code == 404
    assert anon_client.put(url, json={"equipment_id": None, "site_id": None}).status_code == 401


def test_a_tag_while_a_solve_runs_lands_without_the_stamp(
    client: TestClient, geared: Settings, sample_jpeg: Path
) -> None:
    # The upload's own solve has to be over first, or its end would move the stamp itself;
    # then the row is put back to "solving" by hand, as the rename's test does.
    image = wait_for_status(client, upload(client, sample_jpeg)["id"], {"solved"})
    _backdate(geared, image["id"], 5)
    Database(geared.db_path).update_image(image["id"], {"solve_status": SolveStatus.SOLVING})
    before = client.get(f"/api/images/{image['id']}").json()["updated_at"]
    resp = client.put(f"/api/images/{image['id']}/tags", json={"equipment_id": "s50"})
    assert resp.status_code == 200, resp.text
    assert (resp.json()["equipment_id"], resp.json()["updated_at"]) == ("s50", before)


def test_a_tag_leaves_the_export_and_the_overview_alone(geared: Settings) -> None:
    db = Database(geared.db_path)
    rec = seed_image(geared, db)
    db.update_image(
        rec.id,
        {
            "exported_at": "2026-12-01T00:00:00+00:00",
            "exported_hash": "h",
            "exported_labels_json": "[]",
        },
    )
    assert db.queue_overview(rec.id, "2026-12-01T00:00:00+00:00")
    overview = db.get_overview(rec.id)
    with make_client(geared, lambda: None) as c:
        login(c)
        resp = c.put(f"/api/images/{rec.id}/tags", json={"equipment_id": "s50", "site_id": "home"})
        assert resp.status_code == 200, resp.text
    stored = db.get_image(rec.id)
    assert stored is not None and (stored.equipment_id, stored.site_id) == ("s50", "home")
    assert (stored.exported_at, stored.exported_hash, stored.exported_labels_json) == (
        "2026-12-01T00:00:00+00:00",
        "h",
        "[]",
    )
    assert db.get_overview(rec.id) == overview


# -- upload -----------------------------------------------------------------------------------


def _single(client: TestClient, path: Path, data: dict[str, str]) -> Any:
    with path.open("rb") as fh:
        return client.post("/api/images", files={"file": (path.name, fh, "image/jpeg")}, data=data)


def _chunked(client: TestClient, path: Path, extra: dict[str, object]) -> Any:
    size = path.stat().st_size
    opened = client.post("/api/uploads", json={"name": path.name, "size": size, **extra})
    if opened.status_code != 201:
        return opened
    session = opened.json()
    raw = path.read_bytes()
    step = session["chunk_bytes"]
    for n in range(session["chunks"]):
        put = client.put(
            f"/api/uploads/{session['id']}/{n}", content=raw[n * step : (n + 1) * step]
        )
        assert put.status_code == 204, put.text
    return client.post(f"/api/uploads/{session['id']}/finish")


@pytest.mark.parametrize(
    ("sent", "expected"),
    [
        ({}, ("seestar-s30", "home")),  # nothing said: the Config defaults
        ({"equipment_id": "", "site_id": ""}, (None, None)),  # said: none
        ({"equipment_id": "s50", "site_id": "cherry-springs"}, ("s50", "cherry-springs")),
        ({"site_id": ""}, ("seestar-s30", None)),
    ],
)
def test_upload_takes_its_tags_or_the_defaults(
    client: TestClient, sample_jpeg: Path, sent: dict[str, str], expected: tuple[object, object]
) -> None:
    single = _single(client, sample_jpeg, sent)
    assert single.status_code == 201, single.text
    assert _tags(single.json()) == expected
    chunked = _chunked(client, sample_jpeg, dict(sent))
    assert chunked.status_code == 201, chunked.text
    assert _tags(chunked.json()) == expected


def test_a_chunked_upload_reads_null_as_none(client: TestClient, sample_jpeg: Path) -> None:
    resp = _chunked(client, sample_jpeg, {"equipment_id": None, "site_id": None})
    assert _tags(resp.json()) == (None, None)


def test_upload_refuses_an_unknown_tag_and_keeps_nothing(
    client: TestClient, geared: Settings, sample_jpeg: Path
) -> None:
    single = _single(client, sample_jpeg, {"equipment_id": "zz-top"})
    assert (single.status_code, single.json()["detail"]) == (422, UNKNOWN_TELESCOPE)
    chunked = _chunked(client, sample_jpeg, {"site_id": "zz-top"})
    assert (chunked.status_code, chunked.json()["detail"]) == (422, UNKNOWN_SITE)
    assert not any(geared.uploads_dir.glob("*-*"))  # no image directory was left behind
    assert client.get("/api/images").json()["items"] == []


def test_upload_with_nothing_in_config_is_untagged(
    client_plain: TestClient, sample_jpeg: Path
) -> None:
    assert _tags(upload(client_plain, sample_jpeg)) == (None, None)


@pytest.fixture
def client_plain(settings: Settings, fake_solver: FakeSolver) -> Iterator[TestClient]:
    with make_client(settings, lambda: fake_solver) as c:
        login(c)
        yield c


# -- the owner's search -------------------------------------------------------------------------


def test_the_filter_matches_tagged_photos_only_with_a_query(settings: Settings) -> None:
    db = Database(settings.db_path)
    ids = [seed_image(settings, db, f"img-{n}").id for n in range(3)]
    db.update_image(ids[0], {"equipment_id": "seestar-s30"})
    db.update_image(ids[2], {"equipment_id": "seestar-s30", "title": "Veil"})
    named = ListFilter(q="seestar", equipment_ids=frozenset({"seestar-s30"}))
    assert [r.id for r in db.list_images(filter=named).items] == [ids[2], ids[0]]
    assert db.list_images(filter=ListFilter(q="seestar")).items == []
    first = db.list_images(limit=1, filter=named)
    assert first.next == ids[2]
    assert [r.id for r in db.list_images(limit=1, before=first.next, filter=named).items] == [
        ids[0]
    ]
    with pytest.raises(UnknownCursor):
        db.list_images(before=ids[1], filter=named)  # not a row of this list
    everything = ListFilter(equipment_ids=frozenset({"seestar-s30"}), site_ids=frozenset({"x"}))
    assert len(db.list_images(filter=everything).items) == 3
    by_site = ListFilter(q="park", site_ids=frozenset({"cherry-springs"}))
    db.update_image(ids[1], {"site_id": "cherry-springs"})
    assert [r.id for r in db.list_images(filter=by_site).items] == [ids[1]]


def test_the_owner_search_finds_a_photo_by_its_telescope_or_site(
    client: TestClient, sample_jpeg: Path
) -> None:
    tagged = _single(
        client, sample_jpeg, {"title": "Veil", "equipment_id": "s50", "site_id": "cherry-springs"}
    ).json()
    _single(client, sample_jpeg, {"title": "Other", "equipment_id": "", "site_id": ""})

    def found(q: str) -> list[str]:
        return [i["id"] for i in client.get("/api/images", params={"q": q}).json()["items"]]

    assert found("s50 pro") == [tagged["id"]]
    assert found("CHERRY") == [tagged["id"]]
    assert found("mosaic") == []  # descriptions are never searched
    assert found("zzz") == []
    assert len(found("")) == 2


def test_the_public_search_does_not_match_tags(geared: Settings) -> None:
    db = Database(geared.db_path)
    rec = publish_exported(geared, db)
    db.update_image(rec.id, {"title": "Veil", "equipment_id": "s50", "site_id": "home"})
    with make_client(geared, lambda: None) as anon:
        listed = anon.get("/api/gallery")
        assert [i["id"] for i in listed.json()["items"]] == [rec.id]
        assert anon.get("/api/gallery", params={"q": "s50"}).json()["items"] == []
        assert anon.get("/api/gallery", params={"q": "home"}).json()["items"] == []
        for text in (listed.text, anon.get(f"/api/gallery/{rec.id}").text):
            assert "equipment_id" not in text and "site_id" not in text and "s50" not in text


# -- Config: use counts, clearing on removal, unread telescopes ---------------------------------


def test_tag_counts_and_dropping_unknown_tags(settings: Settings) -> None:
    db = Database(settings.db_path)
    ids = [seed_image(settings, db, f"img-{n}").id for n in range(3)]
    db.update_image(ids[0], {"equipment_id": "s50", "site_id": "home"})
    db.update_image(ids[1], {"equipment_id": "s50"})
    db.update_image(ids[2], {"equipment_id": "s30", "site_id": "home"})
    assert db.tag_counts() == ({"s50": 2, "s30": 1}, {"home": 2})
    with db.connect() as conn:
        conn.execute("UPDATE images SET updated_at = '2020-01-01T00:00:00+00:00'")
    assert db.drop_unknown_tags(None, None) == 0
    assert db.drop_unknown_tags(["s30", "s50"], ["home", "elsewhere"]) == 0
    assert db.drop_unknown_tags(["s30"], None) == 2  # the sites are left alone
    assert db.tag_counts() == ({"s30": 1}, {"home": 2})
    assert db.drop_unknown_tags(None, []) == 2  # no site at all: every one goes
    assert db.tag_counts() == ({"s30": 1}, {})
    for image_id in ids:  # nothing about the photo changed: no stamp
        stored = db.get_image(image_id)
        assert stored is not None and stored.updated_at == "2020-01-01T00:00:00+00:00"


def test_only_a_save_of_the_list_clears_and_it_puts_right_what_was_left_behind(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, sample_jpeg: Path
) -> None:
    """A tag nothing in the config names (an earlier clearing that failed, a tag that landed
    while a removal was being saved) goes with the next save of that list, never with a
    save of anything else."""
    with owner_client(tmp_path, monkeypatch) as client:
        assert _put_equipment(client, [_scope()], "s30").status_code == 200
        assert _put_sites(client, [_site()], "home").status_code == 200
        image_id = _owner_upload(client, sample_jpeg)
        db = Database(tmp_path / "data" / "astrocaption.sqlite")
        db.update_image(image_id, {"equipment_id": "ghost"})

        def stored() -> tuple[object, object]:
            rec = db.get_image(image_id)
            assert rec is not None
            return rec.equipment_id, rec.site_id

        assert client.put("/api/config", json={"observer_min_minutes": 45}).status_code == 200
        assert stored() == ("ghost", "home")
        # A save of the sites leaves the telescopes' column alone.
        assert _put_sites(client, [_site(), NAMIBIA], "home").status_code == 200
        assert stored() == ("ghost", "home")
        # A telescope that is new in this save cannot have photos: the ghost is not it.
        ghost = _scope(id="ghost", name="Ghost")
        assert _put_equipment(client, [_scope(), ghost], "s30").status_code == 200
        assert stored() == (None, "home")


def test_a_list_missing_from_the_file_costs_no_photo_its_tag(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, sample_jpeg: Path
) -> None:
    """A restored backup, a mistyped key, a file removed to get back in (docs/LOCKOUT.md):
    the lists are gone from the file, and a save of anything else must not make that final."""
    with owner_client(tmp_path, monkeypatch) as client:
        assert _put_equipment(client, [_scope()], "s30").status_code == 200
        assert _put_sites(client, [_site()], "home").status_code == 200
        image_id = _owner_upload(client, sample_jpeg)
        db = Database(tmp_path / "data" / "astrocaption.sqlite")
        path = tmp_path / "data" / "config.json"
        kept = read_config(tmp_path)
        lost = {k: v for k, v in kept.items() if k not in ("equipment", "observer_sites")}
        path.write_text(json.dumps(lost))
        client.app.state.settings_source.reload()  # type: ignore[attr-defined]
        assert _tags(client.get(f"/api/images/{image_id}").json()) == (None, None)
        assert client.put("/api/config", json={"observer_min_minutes": 45}).status_code == 200
        rec = db.get_image(image_id)
        assert rec is not None and (rec.equipment_id, rec.site_id) == ("s30", "home")
        # Put back by hand, the photo has both again.
        path.write_text(
            json.dumps(
                read_config(tmp_path) | {k: kept[k] for k in ("equipment", "observer_sites")}
            )
        )
        client.app.state.settings_source.reload()  # type: ignore[attr-defined]
        assert _tags(client.get(f"/api/images/{image_id}").json()) == ("s30", "home")


def test_unread_entries_keep_their_photos_and_a_failed_clearing_does_not_fail_the_save(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    sample_jpeg: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        assert _put_equipment(client, [_scope(), S50_DICT], "s30").status_code == 200
        image_id = _owner_upload(client, sample_jpeg, equipment_id="s50")
        db = Database(tmp_path / "data" / "astrocaption.sqlite")
        # A typo by hand makes s50 unreadable: it is in the file still, and keeps its photo
        # through a save of anything but the telescopes.
        path = tmp_path / "data" / "config.json"
        broken = S50_DICT | {"name": "SECRET\nSCOPE"}
        path.write_text(json.dumps(read_config(tmp_path) | {"equipment": [_scope(), broken]}))
        client.app.state.settings_source.reload()  # type: ignore[attr-defined]
        assert client.put("/api/config", json={"observer_min_minutes": 45}).status_code == 200
        stored = db.get_image(image_id)
        assert stored is not None and stored.equipment_id == "s50"
        path.write_text(json.dumps(read_config(tmp_path) | {"equipment": [_scope(), S50_DICT]}))
        client.app.state.settings_source.reload()  # type: ignore[attr-defined]
        second = _owner_upload(client, sample_jpeg, equipment_id="s50")

        def fail(*_: object) -> int:
            raise OSError("disk I/O error")

        real = Database.drop_unknown_tags
        monkeypatch.setattr(Database, "drop_unknown_tags", fail)
        with caplog.at_level("ERROR"):
            saved = _put_equipment(client, [_scope()], "s30")
        assert saved.status_code == 200, saved.text
        assert "could not take removed telescopes and sites off their photos" in caplog.text
        assert "s50" not in caplog.text and "Seestar" not in caplog.text
        # The save of the list that takes an unread entry out of the file takes it off its
        # photos too: the page had said it would go.
        monkeypatch.setattr(Database, "drop_unknown_tags", real)
        path.write_text(json.dumps(read_config(tmp_path) | {"equipment": [_scope(), broken]}))
        client.app.state.settings_source.reload()  # type: ignore[attr-defined]
        gone = client.put(
            "/api/config", json={"equipment": [_scope(name="S30 again")], "equipment_unread": 1}
        )
        assert gone.status_code == 200, gone.text
        for tagged in (image_id, second):
            rec = db.get_image(tagged)
            assert rec is not None and rec.equipment_id is None


def test_an_upload_session_from_before_the_tags_gets_the_defaults(
    client: TestClient, geared: Settings, sample_jpeg: Path
) -> None:
    size = sample_jpeg.stat().st_size
    session = client.post("/api/uploads", json={"name": sample_jpeg.name, "size": size}).json()
    meta = geared.partial_uploads_dir / session["id"] / "meta.json"
    old = {k: v for k, v in json.loads(meta.read_text()).items() if not k.endswith("_id")}
    meta.write_text(json.dumps(old))  # as a build before #510 wrote it
    assert (
        client.put(f"/api/uploads/{session['id']}/0", content=sample_jpeg.read_bytes()).status_code
        == 204
    )
    done = client.post(f"/api/uploads/{session['id']}/finish")
    assert done.status_code == 201, done.text
    assert _tags(done.json()) == ("seestar-s30", "home")


def _owner_upload(client: Any, path: Path, **tags: str) -> str:
    resp = _single(client, path, tags)
    assert resp.status_code == 201, resp.text
    return str(resp.json()["id"])


def test_config_counts_uses_and_a_removal_clears_its_photos(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, sample_jpeg: Path
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        assert _put_equipment(client, [_scope(), S50_DICT], "s30").status_code == 200
        assert _put_sites(client, [_site(), NAMIBIA], "home").status_code == 200
        first = _owner_upload(client, sample_jpeg)  # the defaults: s30, home
        second = _owner_upload(client, sample_jpeg, equipment_id="s50", site_id="namibia")
        third = _owner_upload(client, sample_jpeg, equipment_id="s30", site_id="")
        body = client.get("/api/config").json()
        assert body["equipment_use"] == {"s30": 2, "s50": 1}
        assert body["site_use"] == {"home": 1, "namibia": 1}

        # A save that keeps an id clears nothing, whatever else it changes about the entry.
        renamed = _put_equipment(client, [_scope(name="S30 renamed"), S50_DICT], "s30")
        assert renamed.json()["equipment_use"] == {"s30": 2, "s50": 1}

        gone = _put_equipment(client, [S50_DICT], "s50")
        assert gone.status_code == 200, gone.text
        assert gone.json()["equipment_use"] == {"s50": 1}

        def tags(image_id: str) -> tuple[object, object]:
            return _tags(client.get(f"/api/images/{image_id}").json())

        assert (tags(first), tags(second), tags(third)) == (
            (None, "home"),
            ("s50", "namibia"),
            (None, None),
        )
        # The same id again later is a new telescope: the old photos do not come back tagged.
        back = _put_equipment(client, [S50_DICT, _scope()], "s50")
        assert back.json()["equipment_use"] == {"s50": 1}
        assert tags(first) == (None, "home")

        assert _put_sites(client, [NAMIBIA], "namibia").json()["site_use"] == {"namibia": 1}
        assert tags(first) == (None, None)
        assert _put_sites(client, [_site(), NAMIBIA], "home").json()["site_use"] == {"namibia": 1}
        assert tags(first) == (None, None)

        client.cookies.clear()  # a visitor now
        assert client.get("/api/config").status_code == 401
        health = client.get("/api/health")
        assert health.status_code == 200
        assert "equipment" not in health.text and "site_use" not in health.text


def test_telescopes_the_file_holds_unread_are_counted_until_a_save_of_them(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        assert client.get("/api/config").json()["equipment_unread"] == 0
        path = tmp_path / "data" / "config.json"
        bad = _scope(id="c8", name="SECRET\nSCOPE")
        path.write_text(json.dumps(read_config(tmp_path) | {"equipment": [_scope(), bad]}))
        client.app.state.settings_source.reload()  # type: ignore[attr-defined]
        got = client.get("/api/config")
        assert (got.json()["equipment"], got.json()["equipment_unread"]) == ([_scope()], 1)
        assert "SECRET" not in got.text
        for seen in ({}, {"equipment_unread": 0}, {"equipment_unread": 2}):
            refused = client.put("/api/config", json={"equipment": [_scope(), S50_DICT]} | seen)
            assert refused.status_code == 409, refused.text
            assert refused.json()["detail"] == (
                "The telescopes in config.json have changed since this page was opened. "
                "Reload this page before saving the telescopes."
            )
        assert read_config(tmp_path)["equipment"] == [_scope(), bad]
        saved = client.put(
            "/api/config", json={"equipment": [_scope(), S50_DICT], "equipment_unread": 1}
        )
        assert saved.status_code == 200, saved.text
        assert saved.json()["equipment_unread"] == 0


@pytest.mark.parametrize(
    ("raw", "unread"),
    [
        ([{"id": "s30", "name": "Seestar S30"}], 0),
        ([{"id": "s30", "name": "Seestar S30"}, "nope", {"id": "X"}], 2),
        ("not a list", 1),
        (None, 0),
    ],
)
def test_the_loader_counts_unread_telescopes(tmp_path: Path, raw: object, unread: int) -> None:
    (tmp_path / "config.json").write_text(json.dumps({"equipment": raw}))
    assert load_settings(env_for(tmp_path)).equipment_unread == unread


def test_config_counts_the_photos_whose_tag_its_list_does_not_hold(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, sample_jpeg: Path
) -> None:
    """Part 2b: before a save of a list takes a tag off photos for good (the list went
    missing from the file and is being typed in again), the page can say how many."""
    with owner_client(tmp_path, monkeypatch) as client:
        assert _put_equipment(client, [_scope(), S50_DICT], "s30").status_code == 200
        assert _put_sites(client, [_site()], "home").status_code == 200
        _owner_upload(client, sample_jpeg)
        _owner_upload(client, sample_jpeg, equipment_id="s50")
        _owner_upload(client, sample_jpeg, equipment_id="", site_id="")
        body = client.get("/api/config").json()
        assert (body["equipment_strays"], body["site_strays"]) == (0, 0)
        path = tmp_path / "data" / "config.json"
        kept = read_config(tmp_path)
        # One telescope lost from the file, and the sites with it.
        path.write_text(
            json.dumps(
                {k: v for k, v in kept.items() if k != "observer_sites"}
                | {"equipment": [_scope()], "equipment_default": "s30"}
            )
        )
        client.app.state.settings_source.reload()  # type: ignore[attr-defined]
        body = client.get("/api/config").json()
        assert (body["equipment_strays"], body["site_strays"]) == (1, 2)
        assert body["equipment_use"] == {"s30": 1} and "s50" not in json.dumps(body["site_use"])
        # Counts only: no id of a lost entry is in the answer.
        assert "s50" not in json.dumps({k: body[k] for k in ("equipment_strays", "site_strays")})
        # A hand-written entry the server cannot read is not in the list either: its photos
        # count, since a save of the list takes it off them as well.
        path.write_text(
            json.dumps(read_config(tmp_path) | {"equipment": [_scope(), {"id": "s50", "name": ""}]})
        )
        client.app.state.settings_source.reload()  # type: ignore[attr-defined]
        body = client.get("/api/config").json()
        assert (body["equipment_unread"], body["equipment_strays"]) == (1, 1)
