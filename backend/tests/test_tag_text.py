"""The text a telescope and a site add to a title, and the rule that takes a hand-typed copy
of it off the end of one (#510, part 2b)."""

import pytest

from app.tags import suffix, trimmed

S30 = "Seestar S30"
PARK = "Cherry Springs Park, PA"


@pytest.mark.parametrize(
    ("telescope", "site", "expected"),
    [
        (S30, PARK, " (Seestar S30 @ Cherry Springs Park, PA)"),
        (S30, None, " (Seestar S30)"),
        (None, PARK, " (Cherry Springs Park, PA)"),
        (None, None, ""),
    ],
)
def test_suffix(telescope: str | None, site: str | None, expected: str) -> None:
    assert suffix(telescope, site) == expected


@pytest.mark.parametrize(
    ("title", "telescope", "site", "expected"),
    [
        (
            "Gamma Cygni Nebula (Seestar S30 @ Cherry Springs Park, PA)",
            S30,
            PARK,
            "Gamma Cygni Nebula",
        ),
        (
            "Gamma Cygni Nebula (Seestar S30 @ Cherry Springs Park, PA)  ",
            S30,
            PARK,
            "Gamma Cygni Nebula",
        ),
        ("M 31 (Seestar S30)", S30, None, "M 31"),
        ("M 31 (Home)", None, "Home", "M 31"),
        # Only the one form that fits the photo is tried.
        ("M 31 (Seestar S30)", S30, "Home", "M 31 (Seestar S30)"),
        ("M 31 (Seestar S30 @ Home)", S30, None, "M 31 (Seestar S30 @ Home)"),
        # Nothing would be left.
        ("(Seestar S30 @ Home)", S30, "Home", "(Seestar S30 @ Home)"),
        (" (Seestar S30 @ Home)", S30, "Home", " (Seestar S30 @ Home)"),
        # Near misses.
        ("M 31(Seestar S30 @ Home)", S30, "Home", "M 31(Seestar S30 @ Home)"),
        ("M 31 (seestar s30 @ Home)", S30, "Home", "M 31 (seestar s30 @ Home)"),
        ("M 31 (Seestar S30 @ Home) v2", S30, "Home", "M 31 (Seestar S30 @ Home) v2"),
        ("M 31 (Seestar S30 @ Home)", None, None, "M 31 (Seestar S30 @ Home)"),
        # An unchanged title keeps its stored form.
        ("M 31  ", S30, "Home", "M 31  "),
        # Twice at the end: one goes.
        ("M 31 (Home) (Home)", None, "Home", "M 31 (Home)"),
    ],
)
def test_trimmed(title: str, telescope: str | None, site: str | None, expected: str) -> None:
    assert trimmed(title, telescope, site) == expected
