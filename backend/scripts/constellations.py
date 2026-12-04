"""The constellation a J2000 position lies in (#302), after Roman, PASP 99, 695 (1987).

The IAU boundaries run along lines of constant right ascension and declination for the equinox
B1875.0. ``constellation_boundaries.tsv`` is Roman's table as VizieR serves it (CDS VI/42,
see ``app/catalog/CDS-ATTRIBUTION.md``): 357 rows of a right-ascension range and a lower
declination, ordered from the north pole down. A position is precessed to B1875 and belongs to
the first row that holds it. Build-time only: the collections builder uses it for the catalogues
whose sources name no constellation (Sharpless, Barnard).
"""

from __future__ import annotations

import math
from functools import lru_cache
from pathlib import Path

BOUNDARIES_FILE = Path(__file__).with_name("constellation_boundaries.tsv")
BOUNDARY_ROWS = 357

# Julian centuries from J2000.0 to B1875.0 (JD 2405889.25855).
_T = (2405889.25855 - 2451545.0) / 36525
_ARCSEC = math.radians(1 / 3600)
# IAU 1976 precession angles from J2000.0 to the epoch T.
_ZETA = (2306.2181 * _T + 0.30188 * _T**2 + 0.017998 * _T**3) * _ARCSEC
_Z = (2306.2181 * _T + 1.09468 * _T**2 + 0.018203 * _T**3) * _ARCSEC
_THETA = (2004.3109 * _T - 0.42665 * _T**2 - 0.041833 * _T**3) * _ARCSEC


def precess_to_b1875(ra_deg: float, dec_deg: float) -> tuple[float, float]:
    """A J2000 position in the equinox of B1875.0, degrees, right ascension in [0, 360)."""
    ra, dec = math.radians(ra_deg), math.radians(dec_deg)
    a = math.cos(dec) * math.sin(ra + _ZETA)
    b = math.cos(_THETA) * math.cos(dec) * math.cos(ra + _ZETA) - math.sin(_THETA) * math.sin(dec)
    c = math.sin(_THETA) * math.cos(dec) * math.cos(ra + _ZETA) + math.cos(_THETA) * math.sin(dec)
    ra_1875 = math.degrees(math.atan2(a, b) + _Z) % 360.0
    if ra_1875 >= 360.0:  # a tiny negative angle's remainder is 360.0 exactly
        ra_1875 = 0.0
    dec_1875 = math.degrees(math.asin(max(-1.0, min(1.0, c))))
    return ra_1875, dec_1875


@lru_cache(maxsize=1)
def _boundaries() -> tuple[tuple[float, float, float, str], ...]:
    """(lower RA h, upper RA h, lower Dec deg, abbreviation) per row, in the file's order."""
    lines = [
        ln
        for ln in BOUNDARIES_FILE.read_text(encoding="utf-8").splitlines()
        if ln and not ln.startswith("#")
    ]
    header = [h.strip() for h in lines[0].split("\t")]
    rows: list[tuple[float, float, float, str]] = []
    for line in lines[3:]:  # the header, a units line and a dashes line come first
        cells = dict(zip(header, (c.strip() for c in line.split("\t")), strict=True))
        rows.append(
            (float(cells["RA_low"]), float(cells["RA_up"]), float(cells["DE_low"]), cells["const"])
        )
    if len(rows) != BOUNDARY_ROWS:
        raise ValueError(f"{BOUNDARIES_FILE.name}: {len(rows)} rows, expected {BOUNDARY_ROWS}")
    return tuple(rows)


def constellation_of(ra_deg: float, dec_deg: float) -> str:
    """The IAU abbreviation (``"Tau"``; both halves of Serpens are ``"Ser"``) of the
    constellation holding the J2000 position."""
    if not (0.0 <= ra_deg < 360.0) or not (-90.0 <= dec_deg <= 90.0):
        raise ValueError(f"position off the sphere: ra {ra_deg!r}, dec {dec_deg!r}")
    ra, dec = precess_to_b1875(ra_deg, dec_deg)
    ra_h = ra / 15
    for ra_low, ra_up, dec_low, name in _boundaries():
        if dec >= dec_low and ra_low <= ra_h < ra_up:
            return name
    raise ValueError(f"no constellation holds ra {ra_deg!r}, dec {dec_deg!r}")  # pragma: no cover
