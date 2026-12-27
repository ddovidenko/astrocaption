"""The stamped copies a visitor gets while the watermark is on (#303)."""

from __future__ import annotations

import asyncio
import dataclasses
import hashlib
from pathlib import Path

from PIL import Image, ImageChops

from app.config import Settings
from app.db import Database
from app.models import ImageRecord
from app.public_files import (
    download_dir,
    download_exists,
    download_is_current,
    make_previews,
    previews_are_current,
    previews_dir,
    previews_exist,
    public_version,
    remove_public_sets,
)
from app.storage import render_dir
from app.tiles import clear_partial_sets, export_source, plain_source, tile_encoding
from app.watermark import active_watermark, watermark_digest
from tests.conftest import make_tile_worker, publish_exported


def marked(settings: Settings, text: str = "sky.example.test", **more: object) -> Settings:
    return dataclasses.replace(settings, watermark_enabled=True, watermark_text=text, **more)  # type: ignore[arg-type]


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def mark_box(stamped: Path, clean: Path, level: int = 60) -> tuple[int, int, int, int] | None:
    """Where ``stamped`` differs from ``clean`` by more than a re-encoding would explain."""
    with Image.open(stamped) as a, Image.open(clean) as b:
        assert a.size == b.size
        diff = ImageChops.difference(a.convert("L"), b.convert("L"))
        return diff.point(lambda v: 255 if v > level else 0).getbbox()


def in_bottom_right(box: tuple[int, int, int, int] | None, size: tuple[int, int]) -> bool:
    return box is not None and box[0] > size[0] / 2 and box[1] > size[1] / 2


def test_sources_are_what_they_were_without_a_watermark_and_name_it_with_one(
    settings: Settings, tmp_path: Path
) -> None:
    db = Database(settings.db_path)
    rec = publish_exported(settings, db)
    modified = (render_dir(settings, rec.id) / "annotated.jpg").stat().st_mtime_ns
    # Byte for byte what the release before the watermark wrote: no re-cut on upgrade.
    assert export_source(settings, rec) == f"{rec.exported_at} {modified} {tile_encoding()}"
    assert plain_source(settings) == f"original {tile_encoding()}"
    on = marked(settings)
    digest = watermark_digest(on)
    assert export_source(on, rec) == f"{export_source(settings, rec)} wm:{digest}"
    assert plain_source(on) == f"{plain_source(settings)} wm:{digest}"
    assert export_source(marked(settings, "other"), rec) != export_source(on, rec)


def test_stamped_previews_drop_a_comment_an_older_preview_still_holds(
    settings: Settings,
) -> None:
    # As after an upgrade (#441): the previews on disk were made by a release that copied
    # the upload's JPEG comment into them, and are only ever made at upload.
    db = Database(settings.db_path)
    rec = publish_exported(settings, db)
    on = marked(settings)
    mark = active_watermark(on)
    assert mark is not None
    for old in (on.data_dir / rec.preview_path, render_dir(on, rec.id) / "annotated_preview.jpg"):
        with Image.open(old) as picture:
            picture.load()
        picture.save(old, "JPEG", comment=b"A private note")
        assert b"A private note" in old.read_bytes()

    make_previews(on, rec, mark)

    for name in ("preview.jpg", "annotated_preview.jpg"):
        assert b"A private note" not in (previews_dir(on, rec.id) / name).read_bytes(), name


def test_stamped_previews_carry_the_mark_and_leave_the_owners_files_alone(
    settings: Settings,
) -> None:
    db = Database(settings.db_path)
    rec = publish_exported(settings, db)
    on = marked(settings)
    mark = active_watermark(on)
    assert mark is not None
    plain = on.data_dir / rec.preview_path
    annotated = render_dir(on, rec.id) / "annotated_preview.jpg"
    before = (sha(plain), sha(annotated))
    assert not previews_exist(on, rec.id) and not previews_are_current(on, rec)

    make_previews(on, rec, mark)

    assert previews_exist(on, rec.id) and previews_are_current(on, rec)
    assert (sha(plain), sha(annotated)) == before
    for name, clean in (("preview.jpg", plain), ("annotated_preview.jpg", annotated)):
        stamped = previews_dir(on, rec.id) / name
        with Image.open(clean) as picture:
            assert in_bottom_right(mark_box(stamped, clean), picture.size), name
    # Another text: the set on disk is still a stamped set, only no longer the current one.
    other = marked(settings, "someone else")
    assert previews_exist(other, rec.id) and not previews_are_current(other, rec)
    version = public_version(previews_dir(on, rec.id))
    assert version is not None and "sky" not in version
    other_mark = active_watermark(other)
    assert other_mark is not None
    make_previews(other, rec, other_mark)
    assert public_version(previews_dir(on, rec.id)) != version


def test_nothing_public_exists_before_it_is_made(settings: Settings) -> None:
    db = Database(settings.db_path)
    rec = publish_exported(settings, db)
    on = marked(settings)
    assert not download_exists(on, rec.id) and not download_is_current(on, rec)
    assert public_version(download_dir(on, rec.id)) is None
    assert remove_public_sets(on) == 0


def test_removing_the_public_sets_takes_them_all_and_leaves_the_rest(settings: Settings) -> None:
    db = Database(settings.db_path)
    on = marked(settings)
    mark = active_watermark(on)
    assert mark is not None
    for image_id in ("a", "b"):
        make_previews(on, publish_exported(on, db, image_id), mark)
    assert remove_public_sets(on) == 2
    for image_id in ("a", "b"):
        assert not (render_dir(on, image_id) / "public").exists()
        assert (render_dir(on, image_id) / "annotated.jpg").is_file()
    assert clear_partial_sets(on) == 0  # and nothing was left half-removed


def stamped_image(settings: Settings) -> tuple[Settings, ImageRecord]:
    """A published image whose stamped previews and download the worker has made."""
    db = Database(settings.db_path)
    rec = publish_exported(settings, db)
    on = marked(settings)

    async def run() -> None:
        worker = make_tile_worker(on, db)
        await worker.start()
        await worker.drain()
        await worker.stop()

    asyncio.run(run())
    assert previews_are_current(on, rec) and download_is_current(on, rec)
    return on, rec


def test_previews_missing_a_picture_are_neither_there_nor_current(settings: Settings) -> None:
    # #343: a meta.json that outlived its pictures named a set the gallery then could not serve.
    on, rec = stamped_image(settings)
    for name in ("annotated_preview.jpg", "preview.jpg"):
        picture = previews_dir(on, rec.id) / name
        kept = picture.read_bytes()
        picture.unlink()
        assert not previews_exist(on, rec.id) and not previews_are_current(on, rec), name
        picture.write_bytes(kept)
        assert previews_exist(on, rec.id) and previews_are_current(on, rec), name


def test_a_download_missing_its_picture_is_neither_there_nor_current(settings: Settings) -> None:
    on, rec = stamped_image(settings)
    (download_dir(on, rec.id) / "annotated.jpg").unlink()
    assert not download_exists(on, rec.id) and not download_is_current(on, rec)
