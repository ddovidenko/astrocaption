"""A photo's readable address (#449, SPEC § 5.5): the slug, the short id, and reading an
address back to its image."""

from __future__ import annotations

from pathlib import Path

from app.addresses import Addresses, slug_of_parts, slugify
from app.db import Database
from tests.test_seo import _rec

A = "0f502194-3d47-49b9-ac16-7f92712b7a93"
B = "0f502194-aaaa-4bbb-8ccc-111122223333"  # newer than A, same first eight
C = "b1e8cfcf-10b8-47a7-beec-543bf20562ec"


def test_slugify() -> None:
    assert slugify("M37 Salt and Pepper Cluster (Seestar S50 Pro @ Cherry Springs, PA)") == (
        "m37-salt-and-pepper-cluster-seestar-s50-pro-cherry-springs-pa"
    )
    assert slugify("Northern Cross - Sadr, γ Cygni") == "northern-cross-sadr-cygni"
    # Marks are dropped; a letter with no ASCII form (ß) is a break like any other.
    assert slugify("Café Été — Größe") == "cafe-ete-gro-e"
    assert slugify("NGC7635_light_stacked_Siril") == "ngc7635-light-stacked-siril"
    assert slugify("星雲") == "" and slugify("  --  ") == "" and slugify("") == ""


def test_a_long_title_is_cut_at_a_word() -> None:
    long = slugify("word " * 40)
    assert len(long) <= 80 and long.endswith("word") and not long.endswith("-")
    assert long == "-".join(["word"] * 16)
    # One word longer than the limit has no hyphen to cut at: it is cut where the limit falls.
    assert slugify("x" * 200) == "x" * 80


def test_short_ids_and_paths() -> None:
    a = Addresses([A, B, C])
    assert (a.short(A), a.short(B), a.short(C)) == ("0f502194", "0f502194aaaa", "b1e8cfcf")
    assert a.path(C, "M 42 & friends") == "/gallery/m-42-friends-b1e8cfcf"
    assert a.path(C, "星雲") == "/gallery/b1e8cfcf"
    assert a.path(B, "Orion") == "/gallery/orion-0f502194aaaa"


def test_an_image_not_in_the_list_still_has_an_address() -> None:
    # Uploaded between the read of the ids and the use of them: its own first eight.
    assert Addresses([A]).path(C, "Orion") == "/gallery/orion-b1e8cfcf"


def test_find() -> None:
    a = Addresses([A, B, C])
    assert a.find(C) == C  # the old form; its own last group is twelve hex digits
    assert a.find(C.upper()) == C
    # An id that is not of the usual form (a hand-made row) is still its image.
    odd = Addresses(["img-1", C])
    assert odd.find("img-1") == "img-1"
    # It has no short form to read back, so its address is the id itself.
    assert odd.path("img-1", "Pleiades") == "/gallery/img-1"
    assert odd.find(odd.path("img-1", "Pleiades").removeprefix("/gallery/")) == "img-1"
    assert a.find("m-42-friends-b1e8cfcf") == C
    assert a.find("ANY-Words-B1E8CFCF") == C and a.find("b1e8cfcf") == C
    assert a.find("x-0f502194") == A and a.find("x-0f502194aaaa") == B
    assert a.find("x-0f502194a") == B  # only B starts so
    assert a.find("x-0f5021943d47") == A  # more of A than its address carries
    for ref in (
        "",
        "m-42",
        "x-b1e8cf",  # under eight
        "x-zzzzzzzz",
        "x-ffffffff",  # no such image
        "b1e8cfcf-",
        "x-b1e8cfcf/",
        "x-b1e8cfcf ",
        "0f502194-3d47-49b9-ac16-7f92712b7a94",  # a whole id that is no image
        "x-" + "0" * 40,
    ):
        assert a.find(ref) is None, ref
    # With A deleted its eight now lead to B, whose address they have become.
    assert Addresses([B, C]).find("x-0f502194") == B
    assert Addresses([B, C]).short(B) == "0f502194"


def test_load_reads_every_image_oldest_first(tmp_path: Path) -> None:
    db = Database(tmp_path / "t.db")
    db.init()
    assert Addresses.load(db).find("x-0f502194") is None
    assert db.image_ids() == []
    # Uploaded B then A, which sorts first: the order is of arrival, so B keeps the eight.
    for image_id in (B, A, C):
        db.insert_image(_rec(id=image_id))
    assert db.image_ids() == [B, A, C]
    loaded = Addresses.load(db)
    assert (loaded.short(B), loaded.short(A)) == ("0f502194", "0f5021943d47")
    assert loaded.find("x-0f502194") == B


def test_many_images_are_read_quickly() -> None:
    # Once per request: it must not grow with the square of the gallery (it took 0.4 s at 5000).
    import time
    import uuid

    ids = [
        str(uuid.UUID(int=n * 0x9E3779B97F4A7C15F39CC0605CEDC835 % (1 << 128)))
        for n in range(1, 20001)
    ]
    start = time.perf_counter()
    made = Addresses(ids)
    assert time.perf_counter() - start < 1.0
    assert made.find(f"x-{made.short(ids[777])}") == ids[777]


TAIL = "Seestar S30 @ Cherry Springs Park, PA"


def test_the_tail_follows_the_title_in_the_address() -> None:
    a = Addresses([C])
    assert a.path(C, "Gamma Cygni Nebula", TAIL) == (
        "/gallery/gamma-cygni-nebula-seestar-s30-cherry-springs-park-pa-b1e8cfcf"
    )
    assert a.find("gamma-cygni-nebula-seestar-s30-cherry-springs-park-pa-b1e8cfcf") == C
    # No tail, or one with nothing an address can carry: the address of before.
    assert a.path(C, "Orion", "") == a.path(C, "Orion") == a.path(C, "Orion", "☆ ☆")
    assert a.path(C, "星雲", TAIL) == "/gallery/seestar-s30-cherry-springs-park-pa-b1e8cfcf"


def test_a_long_title_gives_way_to_the_tail() -> None:
    slug = slug_of_parts("word " * 40, TAIL)
    assert len(slug) <= 80
    assert slug.endswith("-seestar-s30-cherry-springs-park-pa")
    title_part = slug.removesuffix("-seestar-s30-cherry-springs-park-pa")
    assert set(title_part.split("-")) == {"word"}  # cut at a word, no stray hyphen


def test_a_long_tail_is_cut_at_a_word() -> None:
    slug = slug_of_parts("Orion", "telescope " * 7)
    tail = slug.removeprefix("orion-")
    assert len(tail) <= 40 and set(tail.split("-")) == {"telescope"}
    assert slug_of_parts("Orion", "x" * 70) == "orion-" + "x" * 40
