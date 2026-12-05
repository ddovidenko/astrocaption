"""Which catalogue entries an image has photographed (#302): the derivation."""

from __future__ import annotations

import itertools

import pytest

from app.collection_index import Entry, entries_for, entry_of, same_spot
from app.models import Label, SolveObject


def obj(
    id: int, names: list[str], type: str = "", x: float = 0.0, y: float = 0.0, radius: float = 10.0
) -> SolveObject:
    return SolveObject(id=id, catalog_names=names, type=type, x=x, y=y, radius=radius)


def on(*ids: int) -> list[Label]:
    return [Label(object_id=i) for i in ids]


@pytest.mark.parametrize(
    ("name", "entry"),
    [
        ("M 42", ("messier", "M 42")),
        ("m42", ("messier", "M 42")),
        ("Messier 42", ("messier", "M 42")),
        ("C 14", ("caldwell", "C 14")),
        ("Caldwell 14", ("caldwell", "C 14")),
        ("Sh2-155", ("sharpless", "Sh2-155")),
        ("Sh 2-155", ("sharpless", "Sh2-155")),
        ("Sharpless 2-155", ("sharpless", "Sh2-155")),
        ("Sharpless 155", ("sharpless", "Sh2-155")),
        ("Sh2 155", ("sharpless", "Sh2-155")),
        ("sh 2 155", ("sharpless", "Sh2-155")),
        ("B 33", ("barnard", "B 33")),
        ("Barnard 33", ("barnard", "B 33")),
        ("B 44a", ("barnard", "B 44a")),
        ("M 111", None),
        ("NGC 1976", None),
        ("Orion Nebula", None),
        ("", None),
    ],
)
def test_entry_of(name: str, entry: Entry | None) -> None:
    assert entry_of(name) == entry


def test_an_enabled_label_counts_every_designation_of_its_object() -> None:
    orion = obj(1, ["NGC 1976", "M 42", "Sh2-281", "Orion Nebula"])
    assert entries_for([orion], on(1)) == {("messier", "M 42"), ("sharpless", "Sh2-281")}


def test_a_disabled_label_a_missing_label_and_a_label_without_an_object_count_nothing() -> None:
    objects = [obj(1, ["M 42"]), obj(2, ["M 43"], x=500)]
    labels = [Label(object_id=1, enabled=False), Label(object_id=99)]
    assert entries_for(objects, labels) == set()


def test_a_nebula_and_a_catalogue_row_at_the_same_spot_count_together() -> None:
    north_america = obj(1, ["NGC 7000", "C 20"], radius=100)
    sharpless = obj(2, ["Sh2-117"], type="sharpless", radius=120)
    assert entries_for([north_america, sharpless], on(1)) == {
        ("caldwell", "C 20"),
        ("sharpless", "Sh2-117"),
    }


def test_same_spot_rule() -> None:
    nebula = obj(1, ["NGC 1976"], radius=100)
    yes = [
        obj(2, ["Sh2-281"], type="sharpless", radius=500),  # ratio exactly 5
        obj(3, ["NGC 869"], radius=100),  # a cluster: the sources class M 16 either way
        obj(4, ["Sh2-1"], type="sharpless", x=99, radius=100),  # centre just inside
    ]
    no = [
        obj(5, ["Sh2-281"], type="sharpless", radius=501),  # ratio above 5
        obj(6, ["Sh2-1"], type="sharpless", x=101, radius=100),  # centre just outside
        obj(7, ["Sh2-1"], type="sharpless", radius=0),
        obj(8, ["Alnitak"], type="bright", radius=100),  # a star
        obj(9, ["NGC 224"], radius=100),  # a galaxy
        obj(10, ["B 33"], type="barnard", radius=100),  # a dark source
    ]
    for other in yes:
        assert same_spot(nebula, other) and same_spot(other, nebula), other.catalog_names
    for other in no:
        assert not same_spot(nebula, other) and not same_spot(other, nebula), other.catalog_names


def test_the_centre_test_uses_the_larger_circle() -> None:
    small, large = obj(1, ["NGC 1976"], radius=50), obj(2, ["Sh2-1"], "sharpless", 150, 0, 200)
    assert same_spot(small, large)  # 150 px apart: outside the small circle, inside the large


def test_same_spot_is_not_chained() -> None:
    a = obj(1, ["NGC 1976", "M 42"], radius=100)
    b = obj(2, ["Sh2-281"], type="sharpless", x=90, radius=100)
    c = obj(3, ["NGC 7000", "C 20"], x=180, radius=100)
    assert same_spot(a, b) and same_spot(b, c) and not same_spot(a, c)
    assert entries_for([a, b, c], on(1)) == {("messier", "M 42"), ("sharpless", "Sh2-281")}


def test_two_entries_of_one_catalogue_are_never_the_same_spot() -> None:
    """#316: M 43 and the Running Man lie inside the Orion Nebula's circle and within the size
    limit, but each has its own number in a catalogue the nebula is in too, so they are
    different objects and their labels do not tick it."""
    orion = obj(1, ["NGC 1976", "M 42", "Sh2-281"], radius=578)
    m43 = obj(2, ["NGC 1982", "M 43"], x=-100, y=-34, radius=128)
    running_man = obj(3, ["Sh2-279"], type="sharpless", x=-326, y=-315, radius=128)
    ngc1977 = obj(4, ["NGC 1977"], x=-293, y=-301, radius=65.5)
    objects = [orion, m43, running_man, ngc1977]
    for other in (m43, running_man):
        assert not same_spot(orion, other) and not same_spot(other, orion)
    assert entries_for(objects, on(2, 3)) == {("messier", "M 43"), ("sharpless", "Sh2-279")}
    assert entries_for(objects, on(1)) == {("messier", "M 42"), ("sharpless", "Sh2-281")}
    # An object with no number in a shared catalogue still matches: NGC 1977 is the Running Man.
    assert entries_for(objects, on(4)) == {("sharpless", "Sh2-279")}


def test_one_entry_written_two_ways_is_still_the_same_spot() -> None:
    short = obj(1, ["M 42"], radius=100)
    long = obj(2, ["Messier 42", "Sh2-281"], radius=100)
    assert same_spot(short, long) and same_spot(long, short)
    assert entries_for([short, long], on(1)) == {("messier", "M 42"), ("sharpless", "Sh2-281")}


def test_barnards_loop_is_not_ticked_by_a_small_nebula_inside_it() -> None:
    loop = obj(1, ["Sh2-276"], type="sharpless", radius=3000)
    orion = obj(2, ["NGC 1976", "M 42"], radius=300)
    assert entries_for([loop, orion], on(2)) == {("messier", "M 42")}


def test_a_dark_nebula_needs_its_own_label() -> None:
    horsehead = obj(1, ["B 33"], type="barnard", radius=100)
    ic434 = obj(2, ["IC 434"], radius=150)
    assert entries_for([horsehead, ic434], on(2)) == set()
    assert entries_for([horsehead, ic434], on(1, 2)) == {("barnard", "B 33")}


def test_same_spot_is_symmetric_for_every_pair() -> None:
    objects = [
        obj(1, ["NGC 1976"], radius=100),
        obj(2, ["Sh2-281"], "sharpless", 40, 30, 300),
        obj(3, ["NGC 869"], x=-60, radius=20),
        obj(4, ["B 33"], "barnard", radius=100),
    ]
    for a, b in itertools.combinations(objects, 2):
        assert same_spot(a, b) == same_spot(b, a)


def test_a_crowded_field_is_indexed_quickly() -> None:
    """The derivation runs inside every autosave's transaction: 5000 labelled objects (the
    label cap) must not take seconds."""
    import time

    stars = [obj(i, [f"HD {i}"], "hd", i % 100 * 30, i // 100 * 30, 5) for i in range(1, 4900)]
    nebulae = [obj(5000 + i, [f"NGC {i}"], "", i * 20, i * 20, 40) for i in range(1, 100)]
    orion = obj(9000, ["NGC 1976", "M 42"], "", 500, 500, 60)
    twin = obj(9001, ["Sh2-281"], "sharpless", 510, 500, 80)
    objects = [*stars, *nebulae, orion, twin]
    started = time.perf_counter()
    found = entries_for(objects, on(*(o.id for o in objects if o.id != 9001)))
    assert time.perf_counter() - started < 0.5
    assert found == {("messier", "M 42"), ("sharpless", "Sh2-281")}
