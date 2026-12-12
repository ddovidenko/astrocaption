"""No gallery copies while the public gallery is off (#341, SPEC § 5.5)."""

from __future__ import annotations

import asyncio
import dataclasses
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, SettingsSource
from app.db import Database
from app.storage import render_dir
from tests.conftest import FakeSolver, login, make_client, make_tile_worker, publish_exported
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
