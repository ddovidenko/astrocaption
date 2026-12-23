"""No gallery copies while the public gallery is off (#341, SPEC § 5.5)."""

from __future__ import annotations

import asyncio
import dataclasses
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import tile_worker
from app.config import Settings, SettingsSource
from app.db import Database
from app.storage import render_dir
from app.tile_worker import TileWorker
from app.tiles import cut_tiles, remove_all_tile_sets, tiles_dir
from tests.conftest import FakeSolver, login, make_client, make_tile_worker, publish_exported
from tests.test_config_api import owner_client, read_config
from tests.test_gallery import published_image, wait_idle


def copies(settings: Settings, image_id: str) -> list[str]:
    """Which of an image's gallery-copy directories are on disk."""
    home = render_dir(settings, image_id)
    return [name for name in ("tiles", "public") if (home / name).exists()]


@contextmanager
def app_with(
    settings: Settings, fake_solver: FakeSolver, **changes: Any
) -> Iterator[tuple[TestClient, Settings]]:
    """A signed-in app on the usual data directory with ``settings`` changed as given."""
    chosen = dataclasses.replace(settings, **changes)
    with make_client(chosen, lambda: fake_solver) as app_client:
        login(app_client)
        yield app_client, chosen


EVERYTHING = {
    "watermark_enabled": True,
    "watermark_text": "sky.example.test",
    "public_plain_zoom": True,
}


@pytest.mark.parametrize("more", [{}, EVERYTHING], ids=["plain", "watermark and unlabelled zoom"])
def test_publish_and_export_make_no_copies_while_the_gallery_is_off(
    settings: Settings, fake_solver: FakeSolver, sample_jpeg: Path, more: dict[str, Any]
) -> None:
    with app_with(settings, fake_solver, public_gallery_enabled=False, **more) as (client, off):
        image = published_image(client, sample_jpeg)
        wait_idle(client)
        assert client.post(f"/api/images/{image['id']}/export", json={}).status_code == 200
        wait_idle(client)
        assert copies(off, image["id"]) == []
        assert (render_dir(off, image["id"]) / "annotated.jpg").is_file()  # the owner's export


def test_retry_routes_queue_nothing_while_the_gallery_is_off(
    settings: Settings, fake_solver: FakeSolver, sample_jpeg: Path
) -> None:
    with app_with(settings, fake_solver, public_gallery_enabled=False) as (client, off):
        image = published_image(client, sample_jpeg)
        one = client.post(f"/api/images/{image['id']}/gallery-retry")
        assert one.status_code == 200 and one.json()["gallery"] is None
        assert client.post("/api/images/gallery-retry").json() == {"queued": 0}
        assert client.get("/api/images/gallery-problems").json() == {"failed": 0, "preparing": 0}
        wait_idle(client)
        assert copies(off, image["id"]) == []


def test_a_job_queued_before_the_gallery_went_off_is_dropped(
    settings: Settings, tmp_path: Path
) -> None:
    db = Database(settings.db_path)
    settings.ensure_dirs()
    db.init()
    rec = publish_exported(settings, db)
    worker = make_tile_worker(settings, db)

    async def run() -> None:
        worker.enqueue(rec.id)  # the gallery is on
        worker._source = SettingsSource(dataclasses.replace(settings, public_gallery_enabled=False))
        await worker.start()
        await worker._queue.join()
        await worker.stop()

    asyncio.run(run())
    assert copies(settings, rec.id) == []
    assert not worker._failed and not worker._retries


def test_with_the_gallery_off_nothing_is_queued_and_nothing_is_stale(settings: Settings) -> None:
    # #355: the two gates on their own. `_visible` would drop such a job when it is reached;
    # these keep it from being queued, and from being looked for, in the first place.
    db = Database(settings.db_path)
    settings.ensure_dirs()
    db.init()
    rec = publish_exported(settings, db)
    on = make_tile_worker(settings, db)
    assert on._stale() == [rec.id]

    async def run() -> None:
        worker = TileWorker(db, off(settings), asyncio.Lock())
        assert worker._stale() == []
        assert worker.enqueue_stale() == 0
        assert await worker.queue_stale() == 0
        worker.enqueue(rec.id)
        assert worker._queue.empty() and not worker._queued

    asyncio.run(run())


def test_the_gallery_switched_off_in_the_middle_of_a_cut_leaves_no_copies(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    # #355: a real cut is under way when the owner switches the gallery off. The cut finishes
    # what it is writing, nothing further is cut, and the removal that waited takes it all.
    db = Database(settings.db_path)
    settings.ensure_dirs()
    db.init()
    on = dataclasses.replace(
        settings, watermark_enabled=True, watermark_text="sky.example.test", public_plain_zoom=True
    )
    rec = publish_exported(on, db)
    worker = make_tile_worker(on, db)
    cuts: list[str] = []
    loops: list[asyncio.AbstractEventLoop] = []

    def cut_and_switch_off(*args: Any, **kwargs: Any) -> Any:
        cuts.append("cut")
        if len(cuts) == 1:
            # What the config route does on such a save, from the loop's own thread.
            worker._source = off(on)
            loops[0].call_soon_threadsafe(worker.remove_gallery_copies_soon)
        return cut_tiles(*args, **kwargs)

    monkeypatch.setattr(tile_worker, "cut_tiles", cut_and_switch_off)

    async def run() -> None:
        loops.append(asyncio.get_running_loop())
        await worker.start()
        worker.enqueue(rec.id)
        await worker.drain()
        await asyncio.gather(*worker._removals)
        await worker.stop()

    asyncio.run(run())
    assert cuts == ["cut"]  # the unlabelled set was never started
    assert copies(on, rec.id) == []
    assert (render_dir(on, rec.id) / "annotated.jpg").is_file()  # the owner's export
    assert worker._queue.empty() and not worker._queued


# -- the switch itself ------------------------------------------------------------------


def seeded(settings: Settings) -> tuple[Database, str]:
    """A published, exported image on ``settings``' data directory; its database and id."""
    db = Database(settings.db_path)
    settings.ensure_dirs()
    db.init()
    return db, publish_exported(settings, db).id


def with_copies(settings: Settings, **more: Any) -> tuple[Database, str, Settings]:
    """The same with every gallery copy made, under a watermark; the settings it was made under."""
    on = dataclasses.replace(
        settings, watermark_enabled=True, watermark_text="sky.example.test", **more
    )
    db, image_id = seeded(on)
    asyncio.run(make_tile_worker(on, db).process(image_id))
    assert copies(on, image_id) == ["tiles", "public"]
    return db, image_id, on


def off(settings: Settings) -> SettingsSource:
    return SettingsSource(dataclasses.replace(settings, public_gallery_enabled=False))


def wait_for(done: Any, what: str, timeout: float = 10.0) -> None:
    deadline = time.monotonic() + timeout
    while not done():
        if time.monotonic() > deadline:
            raise AssertionError(f"never happened: {what}")
        time.sleep(0.02)


def test_switching_the_gallery_off_removes_the_copies_and_on_makes_them_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        settings = client.app.state.settings_source.current()  # type: ignore[attr-defined]
        _, image_id = seeded(settings)

        def put(**body: object) -> None:
            saved = client.put("/api/config", json=body)
            assert saved.status_code == 200, saved.text

        put(watermark_enabled=True, watermark_text="sky.example.test")  # queues what is missing
        wait_idle(client)
        assert copies(settings, image_id) == ["tiles", "public"]
        home = render_dir(settings, image_id)
        kept = sorted(p.name for p in home.iterdir() if p.name not in ("tiles", "public"))

        put(public_gallery_enabled=False)
        wait_for(lambda: copies(settings, image_id) == [], "the copies going")
        # The owner's files, untouched. Waited for, since a set being removed is first moved
        # aside under a dotted name and is then, for a moment, still in the listing.
        wait_for(
            lambda: sorted(p.name for p in home.iterdir()) == kept, "only the owner's files left"
        )
        assert "annotated.jpg" in kept
        assert client.get(f"/api/gallery/{image_id}").status_code == 404

        put(public_gallery_enabled=True)
        wait_idle(client)
        assert copies(settings, image_id) == ["tiles", "public"]
        item = client.get(f"/api/gallery/{image_id}")
        assert item.status_code == 200 and item.json()["zoom"]["annotated"]


def test_other_switches_queue_nothing_while_the_gallery_is_off(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        settings = client.app.state.settings_source.current()  # type: ignore[attr-defined]
        assert client.put("/api/config", json={"public_gallery_enabled": False}).status_code == 200
        _, image_id = seeded(settings)
        for body in (
            {"watermark_enabled": True, "watermark_text": "sky.example.test"},
            {"public_plain_zoom": True},
            {"watermark_enabled": False},
        ):
            assert client.put("/api/config", json=body).status_code == 200
            wait_idle(client)
            assert copies(settings, image_id) == []


def test_a_follow_up_that_fails_does_not_fail_the_save(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        worker = client.app.state.tile_worker  # type: ignore[attr-defined]

        def no_loop() -> None:
            raise RuntimeError("no running event loop")

        async def locked_database() -> int:
            raise RuntimeError("database is locked")

        monkeypatch.setattr(worker, "remove_gallery_copies_soon", no_loop)
        monkeypatch.setattr(worker, "queue_stale", locked_database)
        for value in (False, True):
            saved = client.put("/api/config", json={"public_gallery_enabled": value})
            assert saved.status_code == 200, saved.text
            assert read_config(tmp_path)["public_gallery_enabled"] is value
        assert "tiles: could not start removing the gallery copies" in caplog.text
        assert "tiles: could not queue the gallery copies" in caplog.text


def test_a_start_with_the_gallery_off_removes_the_copies_and_queues_nothing(
    settings: Settings,
) -> None:
    db, image_id, on = with_copies(settings, public_plain_zoom=True)
    worker = TileWorker(db, off(on), asyncio.Lock())

    async def run() -> None:
        await worker.start()
        assert worker._queue.empty() and not worker._queued
        await worker.stop()

    asyncio.run(run())
    assert copies(on, image_id) == []
    assert (render_dir(on, image_id) / "annotated.jpg").is_file()
    asyncio.run(run())  # nothing left to do, and nothing to trip over


def test_the_removal_waits_for_a_cut_and_on_again_meanwhile_keeps_the_copies(
    settings: Settings,
) -> None:
    db, image_id, on = with_copies(settings)
    meta = tiles_dir(on, image_id, "annotated") / "meta.json"
    stamp = meta.stat().st_mtime_ns

    async def run(back_on: bool) -> None:
        worker = TileWorker(db, off(on), asyncio.Lock())
        async with worker.lock:  # a cut, or an export, is under way
            worker.remove_gallery_copies_soon()
            await asyncio.sleep(0.05)
            assert copies(on, image_id) == ["tiles", "public"]
            if back_on:
                worker._source = SettingsSource(on)
        await asyncio.gather(*worker._removals)

    asyncio.run(run(back_on=True))
    assert copies(on, image_id) == ["tiles", "public"] and meta.stat().st_mtime_ns == stamp
    asyncio.run(run(back_on=False))
    assert copies(on, image_id) == []


def test_on_again_during_the_removal_queues_what_went(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    db, image_id, on = with_copies(settings)
    worker = TileWorker(db, off(on), asyncio.Lock())

    def and_on_again(current: Settings) -> int:
        removed = remove_all_tile_sets(current)
        worker._source = SettingsSource(on)  # the owner changed their mind mid-removal
        return removed

    monkeypatch.setattr(tile_worker, "remove_all_tile_sets", and_on_again)
    asyncio.run(worker.remove_gallery_copies())
    assert {image for _, image in worker._queued} == {image_id}


def test_on_again_between_the_two_steps_keeps_the_stamped_copies(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    db, image_id, on = with_copies(settings)
    worker = TileWorker(db, off(on), asyncio.Lock())
    stamped = render_dir(on, image_id) / "public"
    before = sorted((path.name, path.stat().st_mtime_ns) for path in stamped.iterdir())

    def and_on_again(current: Settings) -> int:
        removed = remove_all_tile_sets(current)
        worker._source = SettingsSource(on)
        return removed

    monkeypatch.setattr(tile_worker, "remove_all_tile_sets", and_on_again)
    asyncio.run(worker.remove_gallery_copies())
    # The tile sets went and are queued again; the stamped copies were never touched.
    assert copies(on, image_id) == ["public"]
    assert sorted((path.name, path.stat().st_mtime_ns) for path in stamped.iterdir()) == before


def test_an_odd_tiles_entry_does_not_stop_the_removal_for_the_other_images(
    settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    db, image_id, on = with_copies(settings)
    # A plain file where an image's tiles directory should be, on either side of the real
    # image in whatever order the directory is listed.
    for name in ("00000000-odd", "zzzzzzzz-odd"):
        odd = on.data_dir / "renders" / name
        odd.mkdir(parents=True)
        (odd / "tiles").write_bytes(b"not a directory")
    worker = TileWorker(db, off(on), asyncio.Lock())
    with caplog.at_level("WARNING"):
        asyncio.run(worker.remove_gallery_copies())
    assert copies(on, image_id) == []
    assert "tiles: could not look through the tiles of 00000000-odd" in caplog.text
    assert "tiles: could not look through the tiles of zzzzzzzz-odd" in caplog.text
    assert str(on.data_dir) not in caplog.text  # no server path in a log line either


def test_a_failed_requeue_after_the_removal_is_said_in_its_own_words(
    settings: Settings, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    db, _, on = with_copies(settings)
    worker = TileWorker(db, off(on), asyncio.Lock())

    def and_on_again(current: Settings) -> int:
        removed = remove_all_tile_sets(current)
        worker._source = SettingsSource(on)
        return removed

    async def broken() -> int:
        raise RuntimeError("the database is locked")

    monkeypatch.setattr(tile_worker, "remove_all_tile_sets", and_on_again)
    monkeypatch.setattr(worker, "queue_stale", broken)

    async def run() -> None:
        worker.remove_gallery_copies_soon()
        await asyncio.gather(*worker._removals)

    with caplog.at_level("INFO"):
        asyncio.run(run())
    assert "could not be queued to be made again" in caplog.text
    assert "tiles: could not remove the gallery copies" not in caplog.text
    assert "removed 1 tile set(s)" in caplog.text


def test_switching_off_forgets_every_failure(settings: Settings) -> None:
    db, image_id, on = with_copies(settings)
    worker = TileWorker(db, off(on), asyncio.Lock())
    worker._failed[image_id] = ("digest", False)
    worker._retried.add(image_id)
    asyncio.run(worker.remove_gallery_copies())
    assert not worker._failed and not worker._retried and not worker._retries
