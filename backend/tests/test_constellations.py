"""The constellation of a J2000 position (#302): Roman's 1987 boundary table (CDS VI/42), used
when the collections file is built to name a constellation for Sharpless and Barnard entries."""

from __future__ import annotations

import pytest

from scripts.constellations import constellation_of, precess_to_b1875


@pytest.mark.parametrize(
    ("ra", "dec", "expected"),
    [
        (83.6331, 22.0145, "Tau"),  # M 1
        (10.6847, 41.2687, "And"),  # M 31
        (83.8221, -5.3911, "Ori"),  # M 42
        (229.6384, 2.0810, "Ser"),  # M 5, Serpens Caput
        (274.7, -13.8, "Ser"),  # M 16, Serpens Cauda: the same abbreviation for both halves
        (192.5, -62.5, "Cru"),  # the Coalsack
        (37.9546, 89.2641, "UMi"),  # Polaris
        (317.0, -88.95, "Oct"),  # by the south pole
        (359.99, 0.0, "Psc"),  # just under 24 h
        (0.0, 0.0, "Psc"),
        (0.0, 90.0, "UMi"),
        (0.0, -90.0, "Oct"),
    ],
)
def test_constellation_of_known_positions(ra: float, dec: float, expected: str) -> None:
    assert constellation_of(ra, dec) == expected


def test_precession_moves_the_pole_star_as_expected() -> None:
    ra, dec = precess_to_b1875(37.9546, 89.2641)
    assert 0 <= ra < 360
    assert 88.6 < dec < 88.8  # Polaris was about 1.3° from the pole in 1875


def test_precession_keeps_the_right_ascension_in_range_near_zero_hours() -> None:
    ra, _ = precess_to_b1875(0.5, 10.0)  # precessing back 125 years crosses 0 h
    assert 358.0 < ra < 360.0


@pytest.mark.parametrize(("ra", "dec"), [(10.0, 91.0), (360.0, 0.0), (-0.1, 0.0), (10.0, -90.5)])
def test_constellation_of_refuses_a_position_off_the_sphere(ra: float, dec: float) -> None:
    with pytest.raises(ValueError):
        constellation_of(ra, dec)
