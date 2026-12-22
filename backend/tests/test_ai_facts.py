"""What Claude is told about a photo (#385): the labels as drawn, and where the field is."""

from __future__ import annotations

from app.ai.facts import facts_text, label_facts, labels_key
from app.models import Annotations, Calibration, Label, ObjectKind, SolveObject, StyleConfig


def _obj(i: int, names: list[str], x: float, y: float, kind: ObjectKind = "nebula") -> SolveObject:
    return SolveObject(id=i, catalog_names=names, type="ngc", x=x, y=y, radius=10, kind=kind)


OBJECTS = [
    _obj(1, ["NGC 1432", "LBN 771", "Maia Nebula"], 1500, 100),
    _obj(2, ["Merope", "23 Tau"], 2900, 1000, "star"),
    _obj(3, ["IC 349"], 10, 1990),
]


def _ann(*labels: Label) -> Annotations:
    return Annotations(image_id="i", style=StyleConfig(), labels=list(labels), version=1)


def test_enabled_labels_in_label_order_with_position() -> None:
    ann = _ann(Label(object_id=2), Label(object_id=1), Label(object_id=3, enabled=False))
    facts = label_facts(ann, OBJECTS, 3000, 2000)
    assert [(f.name, f.kind, f.where) for f in facts] == [
        ("Merope", "star", "middle right"),
        ("NGC 1432", "nebula", "top centre"),
    ]
    assert facts[1].also == ["LBN 771", "Maia Nebula"]


def test_a_text_override_is_the_name_and_every_catalogue_name_is_also() -> None:
    (fact,) = label_facts(
        _ann(Label(object_id=1, text_override="Maia's veil")), OBJECTS, 3000, 2000
    )
    assert fact.name == "Maia's veil"
    assert fact.also == ["NGC 1432", "LBN 771", "Maia Nebula"]


def test_a_label_whose_object_is_gone_is_skipped_and_none_is_empty() -> None:
    assert label_facts(_ann(Label(object_id=99)), OBJECTS, 3000, 2000) == []
    assert label_facts(None, OBJECTS, 3000, 2000) == []
    assert label_facts(_ann(), OBJECTS, 3000, 2000) == []


def test_corners_the_centre_and_an_object_outside_the_frame() -> None:
    objects = [
        _obj(1, ["A"], 10, 1990),
        _obj(2, ["B"], 1500, 1000),
        _obj(3, ["C"], -50, -50),
        _obj(4, ["D"], 9999, 9999),
        _obj(5, ["E"], 1000, 0),  # exactly on the first third's edge
    ]
    ann = _ann(*(Label(object_id=i) for i in range(1, 6)))
    assert [f.where for f in label_facts(ann, objects, 3000, 2000)] == [
        "bottom left",
        "centre",
        "top left",
        "bottom right",
        "top centre",
    ]


def test_a_frame_with_no_size_does_not_divide_by_zero() -> None:
    (fact,) = label_facts(_ann(Label(object_id=1)), OBJECTS, 0, 0)
    assert fact.where  # some position, no crash


def test_the_key_ignores_order_kind_and_position_and_follows_the_names() -> None:
    a = label_facts(_ann(Label(object_id=1), Label(object_id=2)), OBJECTS, 3000, 2000)
    b = label_facts(_ann(Label(object_id=2), Label(object_id=1)), OBJECTS, 6000, 100)
    assert labels_key(a) == labels_key(b) and len(labels_key(a)) == 64
    assert labels_key(a) != labels_key(a[:1])
    renamed = _ann(Label(object_id=1, text_override="X"), Label(object_id=2))
    assert labels_key(a) != labels_key(label_facts(renamed, OBJECTS, 3000, 2000))
    assert labels_key([]) == labels_key([])


def test_the_text_block() -> None:
    cal = Calibration(
        ra=56.7666, dec=24.1122, radius=1.3737, pixscale=2.87, orientation=90, parity=1
    )
    facts = label_facts(_ann(Label(object_id=1), Label(object_id=2)), OBJECTS, 3000, 2000)
    assert facts_text(facts, cal) == (
        "Field centre: RA 56.767 deg, Dec +24.112 deg."
        " The frame is about 2.7 degrees corner to corner.\n\n"
        "Labelled objects (2):\n"
        "- NGC 1432 (nebula; top centre of the frame; also catalogued as LBN 771, Maia Nebula)\n"
        "- Merope (star; middle right of the frame; also catalogued as 23 Tau)"
    )
    assert facts_text(facts, None).startswith("Labelled objects (2):")


def test_a_southern_field_keeps_its_sign() -> None:
    cal = Calibration(ra=274.8, dec=-14.9064, radius=3.48, pixscale=7, orientation=30, parity=1)
    assert "Dec -14.906 deg" in facts_text([], cal)
