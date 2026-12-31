"""The Catalogues section's figures (#302): the index's rows and the fold into tiles and cards."""

from __future__ import annotations

import logging

import pytest

from app.catalog.collections import collections
from app.catalogue_views import entries, photos_of, summary
from app.config import Settings
from app.models import CatalogueImage, CatalogueSummary
from tests.test_collection_reindex import solved

EXPORTED = "UPDATE images SET published = 1, exported_at = '2026-12-01T00:00:00Z'"


def test_entry_photos_lists_solved_images_newest_first(settings: Settings) -> None:
    db = solved(settings, "old")
    solved(settings, "new")
    rows = db.entry_photos(public=False, collection="messier")
    assert [(r.collection, r.designation, r.image.id) for r in rows] == [
        ("messier", "M 42", "new"),
        ("messier", "M 42", "old"),
    ]
    assert db.entry_photos(public=False, collection="barnard") == []
    assert len(db.entry_photos(public=False)) == 2


def test_entry_photos_leaves_out_an_image_that_is_no_longer_solved(settings: Settings) -> None:
    db = solved(settings)
    with db.connect() as conn:
        conn.execute("UPDATE images SET solve_status = 'failed'")
    assert db.entry_photos(public=False) == []


def test_owner_entry_photos_include_unpublished_images(settings: Settings) -> None:
    db = solved(settings)
    assert [r.image.id for r in db.entry_photos(public=False)] == ["img-1"]
    assert db.entry_photos(public=True) == []


@pytest.mark.parametrize("hide", ["published = 0", "exported_at = NULL", "solve_status = 'failed'"])
def test_public_entry_photos_need_published_solved_and_exported(
    settings: Settings, hide: str
) -> None:
    db = solved(settings, "shown")
    solved(settings, "hidden")  # newer
    with db.connect() as conn:
        conn.execute(EXPORTED)
        conn.execute(f"UPDATE images SET {hide} WHERE id = 'hidden'")
    assert [r.image.id for r in db.entry_photos(public=True)] == ["shown"]


def test_the_fold_counts_and_orders(settings: Settings) -> None:
    db = solved(settings, "a", enabled=(True, True))
    solved(settings, "b")  # M 42 only, newer
    messier = collections().collections[0]
    photos = photos_of(messier, db.entry_photos(public=False))
    assert summary(messier, photos) == CatalogueSummary(
        key="messier", title="Messier", photographed=2, total=110
    )
    assert summary(messier, photos, with_total=False).total is None
    cards = entries(messier, photos, lambda rec: f"/t/{rec.id}", lambda rec: rec.title)
    assert [c.designation for c in cards] == [e.designation for e in messier.entries]
    m42 = next(c for c in cards if c.designation == "M 42")
    assert m42.photos == 2
    assert m42.image == CatalogueImage(id="b", title="Orion", thumb_url="/t/b")
    assert (m42.name, m42.constellation) == ("Orion Nebula", "Ori")
    assert m42.size_arcmin is not None and m42.magnitude is not None
    m1 = next(c for c in cards if c.designation == "M 1")
    assert (m1.photos, m1.image) == (0, None)
    shot = entries(messier, photos, lambda rec: rec.id, lambda rec: rec.title, with_missing=False)
    assert [c.designation for c in shot] == ["M 42", "M 43"]


def test_rows_of_other_collections_and_unknown_designations_are_ignored(
    settings: Settings,
) -> None:
    db = solved(settings)
    with db.connect() as conn:
        conn.execute("INSERT INTO collection_entries VALUES ('img-1', 'messier', 'M 999', 1)")
        conn.execute("INSERT INTO collection_entries VALUES ('img-1', 'barnard', 'B 33', 1)")
        conn.execute("INSERT INTO collection_entries VALUES ('img-1', 'ngc', 'NGC 1', 1)")
    messier = collections().collections[0]
    photos = photos_of(messier, db.entry_photos(public=False))
    assert set(photos) == {"M 42"}
    assert summary(messier, photos).photographed == 1


def test_entry_photos_skip_an_index_row_that_is_not_utf8(
    settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    """A hand-edited cell must not turn the whole section into a 500 (the lists survive it)."""
    db = solved(settings, "img-odd", enabled=(True, True))
    with db.connect() as conn:
        conn.execute(
            "UPDATE collection_entries SET designation = CAST(x'ff41' AS TEXT)"
            " WHERE designation = 'M 43'"
        )
    with caplog.at_level(logging.WARNING):
        rows = db.entry_photos(public=False)
    assert [(r.designation, r.image.id) for r in rows] == [("M 42", "img-odd")]
    assert "img-odd" in caplog.text and "\\xff" not in caplog.text


def test_unlabelled_rows_are_the_owners_other_half(settings: Settings) -> None:
    """#307: an entry in frame with its label off is not a photo, and never public."""
    db = solved(settings, "old")
    solved(settings, "new")
    with db.connect() as conn:
        conn.execute(EXPORTED)
    off = db.entry_photos(public=False, labelled=False)
    assert [(r.designation, r.image.id) for r in off] == [("M 43", "new"), ("M 43", "old")]
    assert {r.designation for r in db.entry_photos(public=False)} == {"M 42"}
    assert {r.designation for r in db.entry_photos(public=True)} == {"M 42"}
    with pytest.raises(ValueError, match="never public"):
        db.entry_photos(public=True, labelled=False)


def test_a_missing_card_names_the_image_that_has_it_with_its_label_off(settings: Settings) -> None:
    db = solved(settings, "old")
    solved(settings, "new")
    messier = collections().collections[0]
    photos = photos_of(messier, db.entry_photos(public=False))
    off = photos_of(messier, db.entry_photos(public=False, labelled=False))
    cards = {
        c.designation: c
        for c in entries(
            messier, photos, lambda rec: f"/t/{rec.id}", lambda rec: rec.title, unlabelled=off
        )
    }
    assert cards["M 43"].image is None and cards["M 43"].photos == 0
    assert cards["M 43"].unlabelled == CatalogueImage(
        id="new", title=off["M 43"][0].title, thumb_url="/t/new"
    )
    assert cards["M 42"].unlabelled is None and cards["M 1"].unlabelled is None
    # A photographed entry is not also "label off", whatever another image says.
    both = entries(messier, off, lambda rec: f"/t/{rec.id}", lambda rec: rec.title, unlabelled=off)
    assert next(c for c in both if c.designation == "M 43").unlabelled is None
    # Without the rows (a visitor) no card carries it.
    assert all(
        c.unlabelled is None
        for c in entries(messier, photos, lambda rec: rec.id, lambda rec: rec.title)
    )
