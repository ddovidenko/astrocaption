"""What visitors lack of a published image, read from disk (#333)."""

from __future__ import annotations

import asyncio
import dataclasses
import shutil

from app.config import Settings
from app.db import Database
from app.gallery_copies import applies, effect_of
from app.models import ImageRecord
from app.public_files import download_dir, previews_dir
from app.storage import render_dir
from app.tiles import tiles_dir
from tests.conftest import make_tile_worker, publish_exported

NEWER = "2026-12-09T09:00:00Z"


def marked(settings: Settings, **more: object) -> Settings:
    return dataclasses.replace(
        settings,
        watermark_enabled=True,
        watermark_text="sky.example.test",
        **more,  # type: ignore[arg-type]
    )


def cut(settings: Settings, db: Database) -> None:
    """Everything the worker makes under ``settings``, made."""

    async def run() -> None:
        worker = make_tile_worker(settings, db)
        await worker.start()
        await worker.drain()
        await worker.stop()

    asyncio.run(run())


def fresh(db: Database, rec: ImageRecord) -> ImageRecord:
    again = db.get_image(rec.id)
    assert again is not None
    return again


def test_nothing_is_lacking_once_everything_wanted_is_cut(settings: Settings) -> None:
    db = Database(settings.db_path)
    rec = publish_exported(settings, db)
    assert effect_of(settings, rec) == "no_zoom"  # nothing cut yet
    cut(settings, db)
    assert effect_of(settings, rec) is None
    # The unlabelled set is lacking only while its setting is on.
    plain = dataclasses.replace(settings, public_plain_zoom=True)
    assert effect_of(plain, rec) == "no_plain_zoom"
    cut(plain, db)
    assert effect_of(plain, rec) is None
    shutil.rmtree(tiles_dir(plain, rec.id, "plain"))
    assert effect_of(plain, rec) == "no_plain_zoom"
    assert effect_of(settings, rec) is None


def test_each_effect_in_order(settings: Settings) -> None:
    db = Database(settings.db_path)
    rec = publish_exported(settings, db)
    cut(settings, db)  # clean tiles, from before the watermark
    on = marked(settings)
    # Nothing stamped: not in the gallery, whatever else is missing too.
    assert effect_of(on, rec) == "hidden"
    cut(on, db)
    assert effect_of(on, rec) is None

    # One part gone at a time, everything else current.
    shutil.rmtree(tiles_dir(on, rec.id, "annotated"))
    assert effect_of(on, rec) == "no_zoom"
    cut(on, db)
    shutil.rmtree(download_dir(on, rec.id))
    assert effect_of(on, rec) == "no_download"
    cut(on, db)
    assert effect_of(on, rec) is None

    # Exported again and nothing re-made yet: the stamped previews are the previous export's.
    (render_dir(on, rec.id) / "annotated.jpg").touch()
    db.update_image(rec.id, {"exported_at": NEWER})
    assert effect_of(on, fresh(db, rec)) == "outdated"
    # With the previews gone as well, the image is out of the gallery: that comes first.
    shutil.rmtree(previews_dir(on, rec.id))
    assert effect_of(on, fresh(db, rec)) == "hidden"


def test_applies_only_to_what_a_visitor_could_see(settings: Settings) -> None:
    db = Database(settings.db_path)
    rec = publish_exported(settings, db)
    assert applies(settings, rec)
    assert applies(marked(settings), rec)
    assert not applies(dataclasses.replace(settings, public_gallery_enabled=False), rec)
    # Switched on with no text: the gallery shows nothing at all, which is not this image's state.
    assert not applies(
        dataclasses.replace(settings, watermark_enabled=True, watermark_text=""), rec
    )
    db.update_image(rec.id, {"published": False})
    assert not applies(settings, fresh(db, rec))
    db.update_image(rec.id, {"published": True})
    (render_dir(settings, rec.id) / "annotated_preview.jpg").unlink()
    assert not applies(settings, fresh(db, rec))
