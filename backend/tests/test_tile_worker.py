from __future__ import annotations

import asyncio
import dataclasses
import logging
import shutil
import threading
from pathlib import Path
from typing import Any

import pytest
from PIL import Image

from app import tile_worker
from app.config import Settings, SettingsSource
from app.db import Database
from app.models import GalleryCopies
from app.storage import delete_image_files, image_dir, render_dir
from app.tile_worker import TileWorker
from app.tiles import annotated_is_current, cut_tiles, export_source, read_meta, tiles_dir
from tests.conftest import make_tile_worker, publish_exported, seed_image

NEWER = "2026-12-09T09:00:00Z"


@pytest.fixture
def db(settings: Settings) -> Database:
    database = Database(settings.db_path)
    settings.ensure_dirs()
    database.init()
    return database


def meta_of(settings: Settings, image_id: str = "img-1") -> Any:
    return read_meta(tiles_dir(settings, image_id, "annotated"))


def test_process_cuts_a_published_image_once(settings: Settings, db: Database) -> None:
    rec = publish_exported(settings, db)
    worker = make_tile_worker(settings, db)

    asyncio.run(worker.process(rec.id))

    meta = meta_of(settings)
    assert (meta.width, meta.height) == (1200, 800)
    assert meta.source == export_source(settings, rec) and rec.exported_at in meta.source
    assert annotated_is_current(settings, rec)
    stamp = (tiles_dir(settings, rec.id, "annotated") / "meta.json").stat().st_mtime_ns
    asyncio.run(worker.process(rec.id))
    assert (tiles_dir(settings, rec.id, "annotated") / "meta.json").stat().st_mtime_ns == stamp


def test_an_unpublished_or_unknown_image_is_skipped(settings: Settings, db: Database) -> None:
    rec = publish_exported(settings, db)
    db.update_image(rec.id, {"published": False})
    seed_image(settings, db, "never-exported", width=600)
    worker = make_tile_worker(settings, db)

    async def all_three() -> None:
        for image_id in (rec.id, "never-exported", "no-such-image"):
            await worker.process(image_id)

    asyncio.run(all_three())
    assert not (render_dir(settings, rec.id) / "tiles").exists()
    assert not render_dir(settings, "never-exported").exists()
    assert not render_dir(settings, "no-such-image").exists()


def test_start_cuts_what_is_missing_or_stale_and_nothing_else(
    settings: Settings, db: Database
) -> None:
    current = publish_exported(settings, db, "current")
    stale = publish_exported(settings, db, "stale")
    publish_exported(settings, db, "missing")
    hidden = publish_exported(settings, db, "hidden")
    db.update_image(hidden.id, {"published": False})
    with Image.open(render_dir(settings, "current") / "annotated.jpg") as img:
        cut_tiles(
            img.convert("RGB"),
            tiles_dir(settings, "current", "annotated"),
            export_source(settings, current) or "",
        )
        cut_tiles(img.convert("RGB"), tiles_dir(settings, "stale", "annotated"), "an older export")
    kept = (tiles_dir(settings, "current", "annotated") / "meta.json").stat().st_mtime_ns
    leftover = tiles_dir(settings, "missing", "annotated").parent / ".annotated-dead"
    leftover.mkdir(parents=True)

    async def run() -> None:
        worker = make_tile_worker(settings, db)
        await worker.start()
        await worker.drain()
        await worker.stop()

    asyncio.run(run())
    assert not leftover.exists()
    assert annotated_is_current(settings, stale)
    assert meta_of(settings, "missing") is not None
    assert (tiles_dir(settings, "current", "annotated") / "meta.json").stat().st_mtime_ns == kept
    assert not (render_dir(settings, "hidden") / "tiles").exists()


def test_enqueue_stale_counts_and_enqueue_ignores_an_id_already_queued(
    settings: Settings, db: Database
) -> None:
    publish_exported(settings, db, "a")
    publish_exported(settings, db, "b")
    cuts: list[str] = []

    async def run() -> None:
        worker = make_tile_worker(settings, db)
        assert worker.enqueue_stale() == 2
        worker.enqueue("a")
        worker.enqueue("a")
        real = worker.process

        async def counting(image_id: str) -> None:
            cuts.append(image_id)
            await real(image_id)

        worker.process = counting  # type: ignore[method-assign]
        await worker.start()  # start() itself enqueues the stale ones again: still no duplicate
        await worker.drain()
        await worker.stop()

    asyncio.run(run())
    assert sorted(cuts) == ["a", "b"]


def test_a_failing_cut_is_logged_and_the_next_image_is_cut(
    settings: Settings,
    db: Database,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    publish_exported(settings, db, "img-1")
    publish_exported(settings, db, "img-2")
    real = cut_tiles

    def full_disk(img: Image.Image, set_dir: Path, source: str, **kwargs: Any) -> Any:
        if "img-1" in set_dir.parts:
            raise OSError(28, "No space left on device")
        return real(img, set_dir, source, **kwargs)

    monkeypatch.setattr(tile_worker, "cut_tiles", full_disk)
    held: list[bool] = []

    async def run() -> None:
        worker = make_tile_worker(settings, db)
        await worker.start()
        await worker.drain()
        held.append(worker.lock.locked())
        await worker.stop()

    with caplog.at_level(logging.ERROR, logger="app.tile_worker"):
        asyncio.run(run())
    assert "cutting img-1 failed" in caplog.text and "No space left" in caplog.text
    assert meta_of(settings, "img-1") is None and meta_of(settings, "img-2") is not None
    assert held == [False]


def test_the_lock_is_held_while_cutting(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    rec = publish_exported(settings, db)
    worker = make_tile_worker(settings, db)
    real = cut_tiles
    seen: list[bool] = []

    def watching(*args: Any, **kwargs: Any) -> Any:
        seen.append(worker.lock.locked())
        return real(*args, **kwargs)

    monkeypatch.setattr(tile_worker, "cut_tiles", watching)
    asyncio.run(worker.process(rec.id))
    assert seen == [True] and not worker.lock.locked()


def test_an_export_waiting_for_the_lock_goes_in_before_the_next_image_in_the_queue(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    # #343, left over from #332: the lock is let go between cuts, and whoever has waited for
    # it (an export, in the app) is served before the queue's next image, not after its last.
    publish_exported(settings, db, "img-1")
    publish_exported(settings, db, "img-2")
    real = cut_tiles
    order: list[str] = []

    async def run() -> None:
        worker = make_tile_worker(settings, db)
        loop = asyncio.get_running_loop()
        cutting = asyncio.Event()

        def noting(img: Image.Image, set_dir: Path, source: str, **kwargs: Any) -> Any:
            order.append("cut")
            loop.call_soon_threadsafe(cutting.set)
            return real(img, set_dir, source, **kwargs)

        monkeypatch.setattr(tile_worker, "cut_tiles", noting)

        async def export() -> None:
            await cutting.wait()  # the first cut holds the lock: this waits behind it
            async with worker.lock:
                order.append("export")

        waiting = asyncio.create_task(export())
        await worker.start()
        await worker.drain()
        await waiting
        await worker.stop()

    asyncio.run(run())
    assert order == ["cut", "export", "cut"]


def test_an_image_deleted_during_its_cut_leaves_no_files(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    rec = publish_exported(settings, db)
    real = cut_tiles

    def deleted_meanwhile(*args: Any, **kwargs: Any) -> Any:
        db.delete_image(rec.id)
        delete_image_files(settings, rec.id)
        return real(*args, **kwargs)  # the cut still writes: it had the picture in memory

    monkeypatch.setattr(tile_worker, "cut_tiles", deleted_meanwhile)
    asyncio.run(make_tile_worker(settings, db).process(rec.id))
    assert not render_dir(settings, rec.id).exists()


def test_a_newer_export_during_the_cut_is_cut_again(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    rec = publish_exported(settings, db)
    real = cut_tiles
    calls = 0

    def exported_meanwhile(*args: Any, **kwargs: Any) -> Any:
        nonlocal calls
        calls += 1
        if calls == 1:
            db.update_image(rec.id, {"exported_at": NEWER})
        return real(*args, **kwargs)

    monkeypatch.setattr(tile_worker, "cut_tiles", exported_meanwhile)

    async def run() -> None:
        worker = make_tile_worker(settings, db)
        await worker.start()
        await worker.drain()
        await worker.stop()

    asyncio.run(run())
    assert calls == 2 and NEWER in meta_of(settings).source


def test_stop_ends_the_worker_and_can_be_called_twice(settings: Settings, db: Database) -> None:
    async def run() -> None:
        worker = make_tile_worker(settings, db)
        await worker.start()
        await worker.stop()
        await worker.stop()

    asyncio.run(run())


def test_a_second_export_within_the_same_second_is_cut_again(
    settings: Settings, db: Database
) -> None:
    # exported_at has one-second resolution: the stamp alone cannot tell two quick exports apart.
    rec = publish_exported(settings, db)
    worker = make_tile_worker(settings, db)
    asyncio.run(worker.process(rec.id))
    assert annotated_is_current(settings, rec)

    replacement = render_dir(settings, rec.id) / "next.jpg"
    Image.new("RGB", (600, 400), "navy").save(replacement)
    replacement.replace(render_dir(settings, rec.id) / "annotated.jpg")

    assert not annotated_is_current(settings, rec)
    asyncio.run(worker.process(rec.id))
    assert meta_of(settings).width == 600 and annotated_is_current(settings, rec)


# -- from the final review ---------------------------------------------------------------


def test_the_log_names_an_image_before_its_cut_starts(
    settings: Settings, db: Database, caplog: pytest.LogCaptureFixture
) -> None:
    # Were the process killed under a cut (out of memory), this is the line that says which.
    rec = publish_exported(settings, db)
    with caplog.at_level(logging.INFO, logger="app.tile_worker"):
        asyncio.run(make_tile_worker(settings, db).process(rec.id))
    lines = [r.getMessage() for r in caplog.records]
    assert lines[0] == f"tiles: cutting {rec.id} (1200 × 800)"
    assert lines[1].startswith(f"tiles: cut {rec.id} in ")


def test_a_cut_that_fails_because_the_image_was_deleted_is_not_an_error(
    settings: Settings,
    db: Database,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    rec = publish_exported(settings, db)

    def deleted_under_the_cut(img: Image.Image, set_dir: Path, source: str, **kwargs: Any) -> Any:
        db.delete_image(rec.id)
        set_dir.parent.mkdir(parents=True, exist_ok=True)  # what a half-done cut leaves
        raise FileNotFoundError(2, "No such file or directory")

    monkeypatch.setattr(tile_worker, "cut_tiles", deleted_under_the_cut)
    with caplog.at_level(logging.INFO, logger="app.tile_worker"):
        asyncio.run(make_tile_worker(settings, db).process(rec.id))
    assert not render_dir(settings, rec.id).exists()
    assert not [r for r in caplog.records if r.levelno >= logging.ERROR]


def test_cleaning_up_after_a_deleted_image_touches_only_the_renders(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    rec = publish_exported(settings, db)
    upload_dir = image_dir(settings, rec.id)

    def row_gone(*args: Any, **kwargs: Any) -> Any:
        db.delete_image(rec.id)  # the row only: the files are the delete route's to remove
        return cut_tiles(*args, **kwargs)

    monkeypatch.setattr(tile_worker, "cut_tiles", row_gone)
    asyncio.run(make_tile_worker(settings, db).process(rec.id))
    assert not render_dir(settings, rec.id).exists()
    assert (upload_dir / "original.jpg").is_file()


def test_a_failing_start_up_pass_is_logged_and_the_worker_still_runs(
    settings: Settings,
    db: Database,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    import sqlite3

    rec = publish_exported(settings, db)
    real = db.published_images
    calls = 0

    def locked(*args: Any, **kwargs: Any) -> Any:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise sqlite3.OperationalError("database is locked")
        return real(*args, **kwargs)

    monkeypatch.setattr(db, "published_images", locked)

    async def run() -> None:
        worker = make_tile_worker(settings, db)
        await worker.start()  # must not raise: tiles are an extra, the app has to come up
        worker.enqueue(rec.id)
        await worker.drain()
        await worker.stop()

    with caplog.at_level(logging.ERROR, logger="app.tile_worker"):
        asyncio.run(run())
    assert "start-up" in caplog.text and "database is locked" in caplog.text
    assert annotated_is_current(settings, rec)


def test_a_set_cut_with_another_encoding_is_cut_again(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A release that changes the tile format or quality re-cuts at the next start; the files
    # themselves do not say how they were encoded.
    from app import tiles

    def quantisation(image_id: str) -> Any:
        with Image.open(tiles_dir(settings, image_id, "annotated") / "0" / "0_0.jpg") as tile:
            return tile.quantization  # type: ignore[attr-defined]

    rec = publish_exported(settings, db)
    worker = make_tile_worker(settings, db)
    asyncio.run(worker.process(rec.id))
    assert annotated_is_current(settings, rec)
    assert meta_of(settings).source.endswith(" jpeg-90-444")
    before = quantisation(rec.id)

    monkeypatch.setattr(tiles, "TILE_QUALITY", 60)
    assert not annotated_is_current(settings, rec)
    assert worker.enqueue_stale() == 1
    asyncio.run(worker.process(rec.id))
    # The label and the bytes agree: the tiles really were written at the new quality.
    assert meta_of(settings).source.endswith(" jpeg-60-444")
    assert quantisation(rec.id) != before
    assert annotated_is_current(settings, rec) and worker.enqueue_stale() == 0


# -- the unlabelled set (#303): review findings ------------------------------------------


def plain_of(settings: Settings, image_id: str = "img-1") -> Any:
    return read_meta(tiles_dir(settings, image_id, "plain"))


def test_a_removal_that_arrives_after_the_setting_is_on_again_removes_nothing(
    settings: Settings, db: Database
) -> None:
    """Off, then on again while the removal still waits for the lock: it must not delete the
    sets of a setting that is on."""
    on = dataclasses.replace(settings, public_plain_zoom=True)
    rec = publish_exported(on, db)
    worker = make_tile_worker(on, db)

    async def cut_then_late_removal() -> None:
        await worker.process(rec.id)
        assert plain_of(on) is not None
        await worker.remove_plain()

    asyncio.run(cut_then_late_removal())
    assert plain_of(on) is not None

    off_worker = make_tile_worker(settings, db)
    asyncio.run(off_worker.remove_plain())
    assert plain_of(settings) is None and meta_of(settings) is not None


def test_a_failed_annotated_cut_is_not_followed_by_the_unlabelled_one(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    on = dataclasses.replace(settings, public_plain_zoom=True)
    rec = publish_exported(on, db)
    asked: list[str] = []

    def full_disk(img: Image.Image, set_dir: Path, source: str, **kwargs: Any) -> Any:
        asked.append(set_dir.name)
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(tile_worker, "cut_tiles", full_disk)
    asyncio.run(make_tile_worker(on, db).process(rec.id))
    assert asked == ["annotated"]  # a second full-size picture straight after would not help


def test_a_start_up_removal_that_fails_does_not_cost_the_annotated_backfill(
    settings: Settings,
    db: Database,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    rec = publish_exported(settings, db)  # the setting is off: start-up removes plain sets

    def broken(_settings: Settings) -> int:
        raise OSError(5, "Input/output error")

    monkeypatch.setattr(tile_worker, "remove_plain_sets", broken)
    worker = make_tile_worker(settings, db)

    async def run() -> None:
        await worker.start()
        await worker.drain()
        await worker.stop()

    with caplog.at_level(logging.ERROR, logger="app.tile_worker"):
        asyncio.run(run())
    assert annotated_is_current(settings, rec)
    assert "tiles: could not remove the unlabelled sets" in caplog.text


# -- the watermark on visitor copies (#303) ----------------------------------------------


def marked(settings: Settings, text: str = "sky.example.test", **more: Any) -> Settings:
    return dataclasses.replace(settings, watermark_enabled=True, watermark_text=text, **more)


def corner_differs(a: Image.Image, b: Image.Image, level: int = 60) -> bool:
    """Whether the two pictures differ, beyond what re-encoding explains, in the bottom-right
    quarter and nowhere else."""
    from PIL import ImageChops

    assert a.size == b.size
    diff = ImageChops.difference(a.convert("L"), b.convert("L")).point(
        lambda v: 255 if v > level else 0
    )
    box = diff.getbbox()
    return box is not None and box[0] > a.width / 2 and box[1] > a.height / 2


def test_with_a_watermark_everything_a_visitor_gets_is_stamped_and_nothing_of_the_owners_changes(
    settings: Settings, db: Database
) -> None:
    import hashlib

    from app.public_files import (
        download_dir,
        download_is_current,
        previews_are_current,
    )
    from app.tiles import plain_is_current

    on = marked(settings, public_plain_zoom=True)
    rec = publish_exported(on, db)
    export = render_dir(on, rec.id) / "annotated.jpg"
    original = on.data_dir / rec.original_path
    owners = [export, original, render_dir(on, rec.id) / "annotated_preview.jpg"]
    before = [hashlib.sha256(p.read_bytes()).hexdigest() for p in owners]

    asyncio.run(make_tile_worker(on, db).process(rec.id))

    assert previews_are_current(on, rec) and download_is_current(on, rec)
    assert annotated_is_current(on, rec) and plain_is_current(on, rec)
    assert [hashlib.sha256(p.read_bytes()).hexdigest() for p in owners] == before
    stamped_export = download_dir(on, rec.id) / "annotated.jpg"
    with Image.open(stamped_export) as download, Image.open(export) as clean:
        assert download.size == clean.size == (1200, 800)
        assert corner_differs(download, clean)
    # The tiles are cut from the stamped pictures: the corner tile of each set shows it.
    for tile_set, source in (("annotated", export), ("plain", original)):
        meta = read_meta(tiles_dir(on, rec.id, tile_set))
        assert meta is not None and meta.source.endswith(" wm:" + meta.source.split("wm:")[1])
        with Image.open(source) as clean:
            picture = clean.convert("RGB")
        col, row = (picture.width - 1) // 512, (picture.height - 1) // 512
        with Image.open(tiles_dir(on, rec.id, tile_set) / "0" / f"{col}_{row}.jpg") as tile:
            clean_tile = picture.crop((col * 512, row * 512, picture.width, picture.height))
            assert tile.size == clean_tile.size
            from PIL import ImageChops

            peak = ImageChops.difference(tile.convert("L"), clean_tile.convert("L")).getextrema()
            assert peak[1] > 60, tile_set  # type: ignore[operator]


def test_without_a_watermark_nothing_public_is_made(settings: Settings, db: Database) -> None:
    rec = publish_exported(settings, db)
    asyncio.run(make_tile_worker(settings, db).process(rec.id))
    assert not (render_dir(settings, rec.id) / "public").exists()
    assert "wm:" not in meta_of(settings).source


def test_every_image_gets_its_stamped_previews_before_any_full_size_work(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    on = marked(settings)
    for image_id in ("a", "b", "c"):
        publish_exported(on, db, image_id)
    order: list[str] = []
    from app.public_files import make_previews as real_previews

    real_cut = cut_tiles

    def previews(settings: Settings, rec: Any, mark: Any) -> None:
        order.append("previews")
        real_previews(settings, rec, mark)

    def cut(*args: Any, **kwargs: Any) -> Any:
        order.append("cut")
        return real_cut(*args, **kwargs)

    monkeypatch.setattr(tile_worker, "make_previews", previews)
    monkeypatch.setattr(tile_worker, "cut_tiles", cut)
    worker = make_tile_worker(on, db)

    async def run() -> None:
        await worker.start()
        await worker.drain()
        await worker.stop()

    asyncio.run(run())
    assert order == ["previews"] * 3 + ["cut"] * 3


def test_a_changed_text_remakes_every_stamped_set(settings: Settings, db: Database) -> None:
    from app.public_files import download_is_current, previews_are_current, previews_exist

    first = marked(settings, "first")
    rec = publish_exported(first, db)
    asyncio.run(make_tile_worker(first, db).process(rec.id))
    second = marked(settings, "second")
    # What is on disk is old, and still a stamped set a visitor may be shown meanwhile.
    assert previews_exist(second, rec.id)
    assert not previews_are_current(second, rec) and not download_is_current(second, rec)
    assert not annotated_is_current(second, rec)
    worker = make_tile_worker(second, db)
    assert worker.enqueue_stale() == 1
    asyncio.run(worker.process(rec.id))
    assert previews_are_current(second, rec) and download_is_current(second, rec)
    assert annotated_is_current(second, rec)


def test_switching_the_watermark_off_removes_the_stamped_copies_and_recuts_clean(
    settings: Settings, db: Database
) -> None:
    on = marked(settings)
    rec = publish_exported(on, db)
    asyncio.run(make_tile_worker(on, db).process(rec.id))
    assert (render_dir(on, rec.id) / "public").is_dir()

    async def off_then_keep() -> None:
        late = make_tile_worker(on, db)  # a removal that finds the watermark on again
        await late.remove_public()

    asyncio.run(off_then_keep())
    assert (render_dir(on, rec.id) / "public").is_dir()

    worker = make_tile_worker(settings, db)

    async def off() -> None:
        await worker.remove_public()
        assert worker.enqueue_stale() == 1  # its tiles were cut from a stamped picture
        await worker.process(rec.id)

    asyncio.run(off())
    assert not (render_dir(settings, rec.id) / "public").exists()
    assert annotated_is_current(settings, rec) and "wm:" not in meta_of(settings).source


def test_start_up_without_a_watermark_removes_stamped_copies(
    settings: Settings, db: Database
) -> None:
    on = marked(settings)
    rec = publish_exported(on, db)
    asyncio.run(make_tile_worker(on, db).process(rec.id))
    worker = make_tile_worker(settings, db)

    async def run() -> None:
        await worker.start()
        await worker.drain()
        await worker.stop()

    asyncio.run(run())
    assert not (render_dir(settings, rec.id) / "public").exists()
    assert annotated_is_current(settings, rec)


def test_a_stamp_that_fails_leaves_nothing_a_visitor_could_be_given(
    settings: Settings,
    db: Database,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    from app import public_files

    on = marked(settings)
    rec = publish_exported(on, db)

    def broken(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("no such glyph")

    monkeypatch.setattr(public_files, "stamp", broken)
    monkeypatch.setattr(tile_worker, "stamp", broken)
    with caplog.at_level(logging.ERROR, logger="app.tile_worker"):
        asyncio.run(make_tile_worker(on, db).process(rec.id))
    assert f"tiles: stamping {rec.id} failed" in caplog.text
    assert not public_files.previews_exist(on, rec.id)
    assert not public_files.download_exists(on, rec.id)
    assert meta_of(on) is None  # and no tiles cut from an unstamped picture


def test_a_removal_overtaken_by_the_watermark_coming_back_leaves_nothing_hidden(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Off, then on again while the stamped copies are being deleted: the look for old sets
    saw them still there. They are queued again when the deletion is done."""
    from app.public_files import previews_are_current

    on = marked(settings)
    rec = publish_exported(on, db)
    asyncio.run(make_tile_worker(on, db).process(rec.id))
    worker = make_tile_worker(settings, db)  # the watermark is off as the removal begins
    from app.config import SettingsSource
    from app.public_files import remove_public_sets as real

    def removed_then_on_again(current: Settings) -> int:
        count = real(current)
        worker._source = SettingsSource(on)
        return count

    monkeypatch.setattr(tile_worker, "remove_public_sets", removed_then_on_again)

    async def run() -> None:
        worker._task = asyncio.create_task(worker._run())
        await worker.remove_public()
        await worker.drain()
        await worker.stop()

    asyncio.run(run())
    assert previews_are_current(on, rec)


def test_a_watermark_that_is_on_but_unusable_keeps_what_was_stamped(
    settings: Settings, db: Database, caplog: pytest.LogCaptureFixture
) -> None:
    on = marked(settings)
    rec = publish_exported(on, db)
    asyncio.run(make_tile_worker(on, db).process(rec.id))
    blocked = dataclasses.replace(settings, watermark_enabled=True, watermark_text="")
    worker = make_tile_worker(blocked, db)

    async def run() -> None:
        await worker.start()
        await worker.drain()
        await worker.stop()

    with caplog.at_level(logging.ERROR, logger="app.tile_worker"):
        asyncio.run(run())
    assert (render_dir(settings, rec.id) / "public").is_dir()  # not thrown away as "no watermark"
    assert "the watermark is switched on but has no usable text" in caplog.text


def test_a_failed_removal_under_public_names_the_image(
    settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    from app.tiles import _log_rm_error

    path = settings.data_dir / "renders" / "img-9" / ".public-abc-old" / "previews" / "preview.jpg"
    with caplog.at_level(logging.WARNING, logger="app.tiles"):
        _log_rm_error(None, str(path), PermissionError(13, "Permission denied"))
    assert "img-9/.public-abc-old/previews/preview.jpg: Permission denied" in caplog.text
    assert str(settings.data_dir) not in caplog.text


# -- telling the owner, and trying again (#333) ---------------------------------------------


class Switchable(SettingsSource):
    """A settings source a test can change under a running worker."""

    def __init__(self, first: Settings) -> None:
        super().__init__(first)
        self.now = first

    def current(self) -> Settings:
        return self.now


def always_failing(monkeypatch: pytest.MonkeyPatch, name: str = "cut_tiles") -> list[int]:
    """Make the worker's ``name`` fail every time; the returned list grows by one per call."""
    calls: list[int] = []

    def fail(*args: Any, **kwargs: Any) -> Any:
        calls.append(1)
        raise OSError(28, "No space left on device", "/srv/data/renders/x")

    monkeypatch.setattr(tile_worker, name, fail)
    return calls


async def settled(worker: TileWorker, pause: float = 0.05) -> None:
    """Past the first attempt, the (shortened) wait and the automatic retry."""
    await worker.drain()
    await asyncio.sleep(pause)
    await worker.drain()


FAILED_NO_ZOOM = GalleryCopies(state="failed", effect="no_zoom")
PREPARING_NO_ZOOM = GalleryCopies(state="preparing", effect="no_zoom")
OK = GalleryCopies(state="ok", effect=None)


def test_a_failed_cut_is_retried_once_and_then_remembered(
    settings: Settings,
    db: Database,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    rec = publish_exported(settings, db)
    calls = always_failing(monkeypatch)
    monkeypatch.setattr(tile_worker, "RETRY_DELAY_SECONDS", 0.01)
    seen: list[GalleryCopies | None] = []

    async def run() -> None:
        worker = make_tile_worker(settings, db)
        await worker.start()
        await settled(worker)
        seen.append(await worker.gallery_one(rec))
        await asyncio.sleep(0.05)  # and no third attempt after that
        await worker.drain()
        await worker.stop()

    with caplog.at_level(logging.ERROR, logger="app.tile_worker"):
        asyncio.run(run())
    assert len(calls) == 2
    assert seen == [FAILED_NO_ZOOM]
    assert caplog.text.count("giving up on img-1") == 1


def test_an_image_waiting_for_its_retry_is_preparing(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    rec = publish_exported(settings, db)
    calls = always_failing(monkeypatch)  # the wait is left at a minute
    seen: list[Any] = []

    async def run() -> None:
        worker = make_tile_worker(settings, db)
        await worker.start()
        await worker.drain()
        seen.append(await worker.gallery_one(rec))
        seen.append(worker.is_preparing(rec.id))
        await worker.stop()
        await asyncio.sleep(0.02)

    asyncio.run(run())
    assert seen == [PREPARING_NO_ZOOM, True]
    assert len(calls) == 1  # stopping called the retry off


def test_a_retry_that_succeeds_leaves_nothing_remembered(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    rec = publish_exported(settings, db)
    real = cut_tiles
    fail_next = [True]
    calls: list[int] = []

    def flaky(*args: Any, **kwargs: Any) -> Any:
        calls.append(1)
        if fail_next[0]:
            fail_next[0] = False
            raise OSError(28, "No space left on device")
        return real(*args, **kwargs)

    monkeypatch.setattr(tile_worker, "cut_tiles", flaky)
    monkeypatch.setattr(tile_worker, "RETRY_DELAY_SECONDS", 0.01)
    seen: list[Any] = []

    async def run() -> None:
        worker = make_tile_worker(settings, db)
        await worker.start()
        await settled(worker)
        seen.append(await worker.gallery_one(rec))
        # A later failure is a first failure again: it gets its own automatic retry.
        shutil.rmtree(tiles_dir(settings, rec.id, "annotated"))
        fail_next[0] = True
        before = len(calls)
        worker.enqueue(rec.id)
        await settled(worker)
        seen.append(len(calls) - before)
        seen.append(await worker.gallery_one(rec))
        await worker.stop()

    asyncio.run(run())
    assert seen == [OK, 2, OK]


def test_previews_and_full_size_failing_in_one_pass_is_one_attempt(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    on = marked(settings)
    rec = publish_exported(on, db)
    calls = always_failing(monkeypatch, "make_previews")
    seen: list[Any] = []

    async def run() -> None:
        worker = make_tile_worker(on, db)
        await worker.start()
        await worker.drain()
        # Both of its stages ran and failed, and it is still only waiting for its one retry.
        seen.append((len(calls), await worker.gallery_one(rec)))
        await worker.stop()

    asyncio.run(run())
    assert seen == [(2, GalleryCopies(state="preparing", effect="hidden"))]

    monkeypatch.setattr(tile_worker, "RETRY_DELAY_SECONDS", 0.01)
    del calls[:]

    async def run_through() -> None:
        worker = make_tile_worker(on, db)
        await worker.start()
        await settled(worker, 0.1)
        seen.append((len(calls) > 2, await worker.gallery_one(rec)))
        await worker.stop()

    asyncio.run(run_through())
    assert seen[1] == (True, GalleryCopies(state="failed", effect="hidden"))


def test_enqueue_from_outside_starts_over(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    rec = publish_exported(settings, db)
    calls = always_failing(monkeypatch)
    monkeypatch.setattr(tile_worker, "RETRY_DELAY_SECONDS", 0.01)
    seen: list[Any] = []

    async def run() -> None:
        worker = make_tile_worker(settings, db)
        await worker.start()
        await settled(worker)
        assert await worker.gallery_one(rec) == FAILED_NO_ZOOM
        worker.enqueue(rec.id)
        seen.append(await worker.gallery_one(rec))
        await settled(worker)
        seen.append(len(calls))  # two before, and two again
        seen.append(await worker.gallery_one(rec))
        await worker.stop()

    asyncio.run(run())
    assert seen == [PREPARING_NO_ZOOM, 4, FAILED_NO_ZOOM]


def test_a_queued_or_running_image_is_preparing(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    rec = publish_exported(settings, db)
    real = cut_tiles
    seen: list[Any] = []

    async def run() -> None:
        loop = asyncio.get_running_loop()
        cutting, go_on = asyncio.Event(), threading.Event()

        def held(*args: Any, **kwargs: Any) -> Any:
            loop.call_soon_threadsafe(cutting.set)
            go_on.wait(5)
            return real(*args, **kwargs)

        monkeypatch.setattr(tile_worker, "cut_tiles", held)
        worker = make_tile_worker(settings, db)
        worker.enqueue(rec.id)  # queued, the worker not yet running
        seen.append(await worker.gallery_one(rec))
        await worker.start()
        await cutting.wait()  # off the queue and in the middle of its cut
        seen.append(await worker.gallery_one(rec))
        go_on.set()
        await worker.drain()
        seen.append(await worker.gallery_one(rec))
        await worker.stop()

    asyncio.run(run())
    assert seen == [PREPARING_NO_ZOOM, PREPARING_NO_ZOOM, OK]


def test_reading_the_state_queues_what_nothing_else_would(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    rec = publish_exported(settings, db)
    seen: list[Any] = []

    async def run() -> None:
        worker = make_tile_worker(settings, db)
        await worker.start()
        await worker.drain()
        shutil.rmtree(tiles_dir(settings, rec.id, "annotated"))  # by hand; nothing queues it
        seen.append(await worker.gallery_one(rec))
        await worker.drain()
        seen.append(await worker.gallery_one(rec))
        # A remembered failure is never re-queued by a look: that is what Retry is for.
        shutil.rmtree(tiles_dir(settings, rec.id, "annotated"))
        calls = always_failing(monkeypatch)
        monkeypatch.setattr(tile_worker, "RETRY_DELAY_SECONDS", 0.01)
        assert await worker.gallery_one(rec) == PREPARING_NO_ZOOM
        await settled(worker)
        before = len(calls)
        seen.append(await worker.gallery_one(rec))
        seen.append(await worker.gallery_one(rec))
        await settled(worker)
        seen.append(len(calls) - before)
        await worker.stop()

    asyncio.run(run())
    assert seen == [PREPARING_NO_ZOOM, OK, FAILED_NO_ZOOM, FAILED_NO_ZOOM, 0]


def test_the_state_follows_todays_settings(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    on = marked(settings)
    rec = publish_exported(on, db)
    always_failing(monkeypatch, "make_previews")
    monkeypatch.setattr(tile_worker, "RETRY_DELAY_SECONDS", 0.01)
    source = Switchable(on)
    seen: list[Any] = []

    async def run() -> None:
        worker = TileWorker(db, source, asyncio.Lock())
        await worker.start()
        await settled(worker, 0.1)
        seen.append(await worker.gallery_one(rec))
        # The watermark goes off: what failed was stamping, and nothing asks for that now.
        source.now = settings
        seen.append(await worker.gallery_one(rec))
        await worker.drain()
        seen.append(await worker.gallery_one(rec))
        # No state at all for what no visitor can see.
        source.now = dataclasses.replace(settings, public_gallery_enabled=False)
        seen.append(await worker.gallery_one(rec))
        await worker.stop()

    asyncio.run(run())
    assert seen == [GalleryCopies(state="failed", effect="hidden"), PREPARING_NO_ZOOM, OK, None]


def test_forget_and_stop_silence_a_waiting_retry(
    settings: Settings,
    db: Database,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    publish_exported(settings, db, "img-1")
    publish_exported(settings, db, "img-2")
    calls = always_failing(monkeypatch)
    monkeypatch.setattr(tile_worker, "RETRY_DELAY_SECONDS", 0.03)

    async def run() -> None:
        worker = make_tile_worker(settings, db)
        await worker.start()
        await worker.drain()
        assert len(calls) == 2  # one attempt each, both waiting
        worker.forget("img-1")  # as unpublishing or deleting does
        db.update_image("img-2", {"published": False})  # behind the worker's back
        await asyncio.sleep(0.1)
        await worker.drain()
        assert not worker.is_preparing("img-1") and not worker.is_preparing("img-2")
        await worker.stop()

    with caplog.at_level(logging.ERROR, logger="app.tile_worker"):
        caplog.clear()
        asyncio.run(run())
    assert len(calls) == 2  # neither retry cut anything
    assert "giving up" not in caplog.text and "crashed" not in caplog.text


def test_not_ready_and_retry_failed(
    settings: Settings, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    publish_exported(settings, db, "img-1")
    publish_exported(settings, db, "img-2")
    real = cut_tiles

    def full_disk(img: Image.Image, set_dir: Path, source: str, **kwargs: Any) -> Any:
        if "img-1" in set_dir.parts:
            raise OSError(28, "No space left on device")
        return real(img, set_dir, source, **kwargs)

    monkeypatch.setattr(tile_worker, "cut_tiles", full_disk)
    monkeypatch.setattr(tile_worker, "RETRY_DELAY_SECONDS", 0.01)
    seen: list[Any] = []

    async def run() -> None:
        worker = make_tile_worker(settings, db)
        await worker.start()
        await settled(worker)
        seen.append(await worker.not_ready())
        monkeypatch.setattr(tile_worker, "RETRY_DELAY_SECONDS", 60)
        seen.append(await worker.retry_failed())
        seen.append(await worker.not_ready())
        await worker.stop()

    asyncio.run(run())
    assert seen == [(["img-1"], []), 1, ([], ["img-1"])]
