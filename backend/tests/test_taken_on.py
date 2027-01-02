"""The day a photo was taken (#535): read from the uploaded file's EXIF, stored once, shown on
the cards, and what the From/To filters select on."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from PIL.PngImagePlugin import PngInfo

from app.config import Settings
from app.db import SCHEMA_VERSION, Database, ListFilter
from app.storage import fill_taken_on, image_dir, read_taken_on

from .conftest import (
    FakeSolver,
    make_client,
    publish_exported,
    seed_image,
    upload,
    write_test_image,
)


def with_exif(path: Path, stamp: object) -> Path:
    """The test picture with `stamp` as its EXIF DateTimeOriginal."""
    exif = Image.Exif()
    exif.get_ifd(0x8769)[0x9003] = stamp
    return write_test_image(path, 300, 200, exif=exif)


def test_the_day_is_the_date_of_the_files_date_time_original(tmp_path: Path) -> None:
    assert read_taken_on(with_exif(tmp_path / "a.jpg", "2026:11:03 22:14:05")) == "2026-11-03"


@pytest.mark.parametrize(
    "stamp",
    [
        "0000:00:00 00:00:00",
        "          ",
        "2026:13:40 00:00:00",
        "1970:01:01 00:00:00",
        "9999:12:31 00:00:00",  # a clock set far ahead
    ],
)
def test_a_stamp_that_is_no_real_day_reads_as_none(tmp_path: Path, stamp: str) -> None:
    assert read_taken_on(with_exif(tmp_path / "a.jpg", stamp)) == ""


def test_a_day_up_to_tomorrow_is_a_day_and_one_after_it_is_not(tmp_path: Path) -> None:
    """A camera east of UTC can be a day ahead of the server; further is a clock set wrong."""
    today = datetime.now(UTC).date()
    for ahead, kept in ((1, True), (2, False)):
        day = today + timedelta(days=ahead)
        read = read_taken_on(with_exif(tmp_path / f"{ahead}.jpg", f"{day:%Y:%m:%d} 01:00:00"))
        assert read == (day.isoformat() if kept else "")
    assert read_taken_on(with_exif(tmp_path / "old.jpg", "1990:01:01 00:00:00")) == "1990-01-01"
    assert read_taken_on(with_exif(tmp_path / "older.jpg", "1989:12:31 00:00:00")) == ""


def test_a_file_without_exif_or_that_is_no_image_reads_as_none(tmp_path: Path) -> None:
    assert read_taken_on(write_test_image(tmp_path / "plain.jpg", 300, 200)) == ""
    assert read_taken_on(write_test_image(tmp_path / "plain.png", 300, 200, "PNG")) == ""
    junk = tmp_path / "junk.jpg"
    junk.write_bytes(b"not a picture")
    assert read_taken_on(junk) == ""


def test_a_png_without_exif_is_never_decoded_to_look_for_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Pillow loads a whole PNG to find an EXIF chunk after its pixels: tens of megapixels,
    once per photo at the first start."""
    plain = write_test_image(tmp_path / "plain.png", 300, 200, "PNG")
    exif = Image.Exif()
    exif.get_ifd(0x8769)[0x9003] = "2026:11:03 22:14:05"
    dated = write_test_image(tmp_path / "dated.png", 300, 200, "PNG", exif=exif.tobytes())
    assert b"eXIf" in dated.read_bytes()

    # The ImageMagick way: the EXIF as hex in a text chunk, also before the pixels.
    info = PngInfo()
    payload = b"Exif\x00\x00" + exif.tobytes()
    info.add_text("Raw profile type exif", f"\nexif\n{len(payload):8d}\n{payload.hex()}\n")
    profiled = write_test_image(tmp_path / "profiled.png", 300, 200, "PNG", pnginfo=info)
    decodes: list[object] = []
    monkeypatch.setattr("PIL.PngImagePlugin.PngImageFile.load", decodes.append)

    assert read_taken_on(plain) == ""
    assert read_taken_on(dated) == "2026-11-03"
    assert read_taken_on(profiled) == "2026-11-03"
    assert decodes == []


def test_exif_that_makes_pillow_raise_costs_the_day_not_the_upload(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(self: object) -> None:
        raise RuntimeError("no such thing")

    monkeypatch.setattr("PIL.Image.Image.getexif", broken)
    assert read_taken_on(with_exif(tmp_path / "a.jpg", "2026:11:03 22:14:05")) == ""


def test_a_missing_file_is_the_callers_to_handle(tmp_path: Path) -> None:
    with pytest.raises(OSError):
        read_taken_on(tmp_path / "gone.jpg")


def test_an_upload_stores_the_day_and_the_owner_reads_it(
    client: TestClient, tmp_path: Path, sample_jpeg: Path
) -> None:
    dated = upload(client, with_exif(tmp_path / "dated.jpg", "2026:11:03 22:14:05"))
    assert dated["taken_on"] == "2026-11-03"
    assert client.get(f"/api/images/{dated['id']}").json()["taken_on"] == "2026-11-03"
    assert upload(client, sample_jpeg)["taken_on"] is None


def test_the_upload_never_changes_the_file(
    client: TestClient, settings: Settings, tmp_path: Path
) -> None:
    source = with_exif(tmp_path / "dated.jpg", "2026:11:03 22:14:05")
    before = source.read_bytes()
    image = upload(client, source)
    assert (image_dir(settings, image["id"]) / "original.jpg").read_bytes() == before


def test_migration_from_v14_adds_the_column_and_leaves_every_photo_unread(
    settings: Settings,
) -> None:
    db = Database(settings.db_path)
    seed_image(settings, db)
    with db.connect() as conn:  # rewind to the version-14 shape
        conn.execute("ALTER TABLE images DROP COLUMN taken_on")
        conn.execute("PRAGMA user_version = 14")
    db.init()
    with db.connect() as conn:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
        assert conn.execute("SELECT taken_on FROM images").fetchone()[0] is None
    assert [image_id for image_id, _ in db.images_without_taken_on()] == ["img-1"]
    db.init()  # idempotent


def test_the_start_up_pass_reads_each_unread_photo_once(settings: Settings) -> None:
    db = Database(settings.db_path)
    dated = seed_image(settings, db, "dated")
    seed_image(settings, db, "plain")
    gone = seed_image(settings, db, "gone")
    with_exif(settings.data_dir / dated.original_path, "2026:11:03 22:14:05")
    (settings.data_dir / gone.original_path).unlink()

    read = fill_taken_on(settings.data_dir, db.images_without_taken_on(), db.set_taken_on)

    assert read == 2
    taken = {i: rec.taken_on for i in ("dated", "plain", "gone") if (rec := db.get_image(i))}
    # A file that could not be opened stays unread, for the next start.
    assert taken == {"dated": "2026-11-03", "plain": "", "gone": None}
    assert [image_id for image_id, _ in db.images_without_taken_on()] == ["gone"]
    rec = db.get_image("plain")
    assert rec is not None and rec.taken_day is None
    assert rec.updated_at == rec.created_at  # nothing the owner made has changed


def test_starting_the_app_reads_the_photos_it_has_not_read_and_leaves_their_files_alone(
    settings: Settings, fake_solver: FakeSolver
) -> None:
    db = Database(settings.db_path)
    rec = seed_image(settings, db)
    original = with_exif(settings.data_dir / rec.original_path, "2026:11:03 22:14:05")
    before = original.read_bytes()
    with make_client(settings, lambda: fake_solver):
        stored = db.get_image("img-1")
        assert stored is not None and stored.taken_on == "2026-11-03"
    assert original.read_bytes() == before


def test_a_visitor_reads_the_day_taken_and_the_entries_of_a_published_photo(
    settings: Settings, fake_solver: FakeSolver
) -> None:
    db = Database(settings.db_path)
    publish_exported(settings, db)
    db.set_taken_on("img-1", "2026-11-03")
    with make_client(settings, lambda: fake_solver) as anon:
        with db.connect() as conn:  # after the start: it re-derives the index from the objects
            conn.executemany(
                "INSERT INTO collection_entries VALUES ('img-1', ?, ?, ?)",
                [("messier", "M 42", 1), ("messier", "M 43", 0)],
            )
        listed = anon.get("/api/gallery").json()["items"]
        one = anon.get("/api/gallery/img-1").json()
    for item in (listed[0], one):
        assert item["taken_on"] == "2026-11-03"
        assert item["entries"] == ["messier:M 42"]  # M 43's label is off: not on the card


def test_a_day_already_stored_is_never_overwritten(settings: Settings) -> None:
    db = Database(settings.db_path)
    seed_image(settings, db)
    db.set_taken_on("img-1", "2026-11-03")
    db.set_taken_on("img-1", "")
    rec = db.get_image("img-1")
    assert rec is not None and rec.taken_on == "2026-11-03"


def test_from_and_to_select_on_the_day_taken_and_on_the_upload_day_without_one(
    settings: Settings,
) -> None:
    db = Database(settings.db_path)
    publish_exported(settings, db, "dated")
    undated = publish_exported(settings, db, "undated")
    db.set_taken_on("dated", "2020-05-17")
    db.set_taken_on("undated", "")
    uploaded = date.fromisoformat(undated.created_at[:10])

    def ids(since: date | None = None, until: date | None = None) -> list[str]:
        chosen = ListFilter(since=since, until=until)
        return [rec.id for rec in db.list_published_images(filter=chosen).items]

    assert ids(since=date(2020, 5, 17), until=date(2020, 5, 17)) == ["dated"]
    assert ids(until=date(2020, 5, 16)) == []
    # The photo taken in 2020 is not found by the day it was uploaded; the other one is.
    assert ids(since=uploaded, until=uploaded) == ["undated"]
    assert ids() == ["undated", "dated"]  # the order is still newest upload first


def test_a_photos_entries_come_in_catalogue_order_and_by_number(settings: Settings) -> None:
    db = Database(settings.db_path)
    seed_image(settings, db, "a")
    seed_image(settings, db, "b")
    rows = [
        ("a", "barnard", "B 33", 1),
        ("a", "messier", "M 110", 1),
        ("a", "messier", "M 31", 1),
        ("a", "caldwell", "C 33", 1),
        ("a", "sharpless", "Sh2-155", 1),
        ("a", "sharpless", "Sh2-9", 1),
        ("a", "messier", "M 32", 0),  # in the frame with its label off: not on the card
        ("a", "herschel", "H 1", 1),  # a catalogue this build does not ship
    ]
    with db.connect() as conn:
        conn.executemany("INSERT INTO collection_entries VALUES (?, ?, ?, ?)", rows)
    assert db.labelled_entries_of(["a", "b"]) == {
        "a": [
            "messier:M 31",
            "messier:M 110",
            "caldwell:C 33",
            "sharpless:Sh2-9",  # by its own number, not the 2 of "Sh2"
            "sharpless:Sh2-155",
            "barnard:B 33",
        ]
    }
    assert db.labelled_entries_of([]) == {}
