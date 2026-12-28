"""Reference values for frontend/src/sky.ts (#444): where catalogue objects and the Sun are
from a few sites at a few instants, the dark stretch around each instant, and the longest
stretch an object spends above 30 degrees in it. Made with astropy, which is not a project
dependency: ``make sky-vectors`` runs this in a venv of the tool's own, installed hash-checked
from ``backend/tools/sky-vectors.txt`` (#452). The Earth-rotation table is the one bundled in
the pinned ``astropy-iers-data``, so the same pins give the same file; a re-pin
(``make sky-vectors-lock``) can move its last digits.

The model is the real sky without air: ICRS positions through astropy's full chain (precession,
nutation, aberration) to AltAz at pressure 0. sky.ts is simpler (precession only) and must
agree within half a degree and three minutes; tests in frontend/src/sky.test.ts replay this file.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path

# Not installed in the project's venv (mypy runs there): `make sky-vectors` has a venv of its own.
import astropy  # type: ignore[import-not-found]
import astropy.units as u  # type: ignore[import-not-found]
import numpy as np  # type: ignore[import-not-found]
from astropy.coordinates import (  # type: ignore[import-not-found]
    AltAz,
    EarthLocation,
    SkyCoord,
    get_sun,
)
from astropy.time import Time, TimeDelta  # type: ignore[import-not-found]
from astropy.utils import iers  # type: ignore[import-not-found]

iers.conf.auto_download = False  # the bundled table: nothing is fetched while this runs

OUT = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "sky" / "vectors.json"

SITES = {
    "Zurich": (47.37, 8.54),
    "Seattle": (47.61, -122.33),
    "Sydney": (-33.87, 151.21),
    "Tromso": (69.65, 18.96),
    "Quito": (-0.18, -78.47),
}
# J2000, as backend/app/catalog/collections.json has them.
OBJECTS = {
    "M 42": (83.8187, -5.3897),
    "M 31": (10.6848, 41.2691),
    "M 8": (270.922, -24.3802),
    "M 81": (148.8882, 69.0653),
    "M 13": (250.4235, 36.4613),
    "C 80": (201.6912, -47.4769),
}
INSTANTS = [
    "2026-12-27T21:00:00Z",
    "2026-06-21T22:30:00Z",
    "2027-03-15T03:00:00Z",
    "2026-09-22T12:00:00Z",
]
DARK = -18.0
MIN_ALTITUDE = 30.0
STEP_S = 10
DAY_S = 24 * 3600


def location(site: str) -> EarthLocation:
    lat, lon = SITES[site]
    return EarthLocation(lat=lat * u.deg, lon=lon * u.deg, height=0 * u.m)


def site_json(site: str) -> dict[str, float]:
    lat, lon = SITES[site]
    return {"latitude": lat, "longitude": lon}


def iso(t: Time) -> str:
    stamp: datetime = t.utc.datetime
    return stamp.replace(tzinfo=UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def frame(site: str, times: Time) -> AltAz:
    return AltAz(obstime=times, location=location(site), pressure=0 * u.hPa)


def grid(start: Time, seconds: int) -> Time:
    return start + TimeDelta(np.arange(0, seconds + STEP_S, STEP_S), format="sec")


def sun_altitudes(site: str, times: Time) -> np.ndarray:
    return get_sun(times).transform_to(frame(site, times)).alt.deg


def night(site: str, now: Time) -> tuple[Time, Time] | None:
    """The dark stretch that contains ``now``, or the next to begin within 24 h. Each end is
    capped 24 h from where its search began, as sky.ts does."""
    times = grid(now - TimeDelta(DAY_S, format="sec"), 3 * DAY_S)
    dark = sun_altitudes(site, times) < DARK
    at = DAY_S // STEP_S  # the index of ``now``
    if dark[at]:
        back = at
        while back > 0 and dark[back - 1]:
            back -= 1
        start = back
    else:
        ahead = np.nonzero(dark[at : at + DAY_S // STEP_S + 1])[0]
        if ahead.size == 0:
            return None
        start = at + int(ahead[0])
    end = start
    limit = max(start, at) + DAY_S // STEP_S
    while end + 1 < len(dark) and end < limit and dark[end + 1]:
        end += 1
    return times[start], times[end]


def crossing(site: str, name: str, start: Time, end: Time) -> dict[str, object]:
    ra, dec = OBJECTS[name]
    seconds = round(float((end - start).sec))
    times = grid(start, seconds)
    alt = SkyCoord(ra * u.deg, dec * u.deg, frame="icrs").transform_to(frame(site, times)).alt.deg
    above = alt >= MIN_ALTITUDE
    best: tuple[int, int] | None = None
    i = 0
    while i < len(above):
        if above[i]:
            j = i
            while j + 1 < len(above) and above[j + 1]:
                j += 1
            if best is None or j - i > best[1] - best[0]:
                best = (i, j)
            i = j + 1
        else:
            i += 1
    row: dict[str, object] = {
        "site": site_json(site),
        "site_name": site,
        "name": name,
        "ra": ra,
        "dec": dec,
        "min_altitude": MIN_ALTITUDE,
        "from": iso(start),
        "to": iso(end),
        "start": None,
        "end": None,
        "peak": None,
    }
    if best is not None:
        row["start"] = iso(times[best[0]])
        row["end"] = iso(times[best[1]])
        row["peak"] = round(float(alt[best[0] : best[1] + 1].max()), 3)
    return row


def main() -> None:
    positions = []
    sun = []
    nights = []
    crossings: list[dict[str, object]] = []
    for site in SITES:
        for at in INSTANTS:
            now = Time(at)
            here = frame(site, now)
            sun.append(
                {
                    "site": site_json(site),
                    "site_name": site,
                    "at": at,
                    "altitude": round(float(get_sun(now).transform_to(here).alt.deg), 4),
                }
            )
            for name, (ra, dec) in OBJECTS.items():
                where = SkyCoord(ra * u.deg, dec * u.deg, frame="icrs").transform_to(here)
                positions.append(
                    {
                        "site": site_json(site),
                        "site_name": site,
                        "at": at,
                        "name": name,
                        "ra": ra,
                        "dec": dec,
                        "altitude": round(float(where.alt.deg), 4),
                        "azimuth": round(float(where.az.deg), 4),
                    }
                )
            found = night(site, now)
            nights.append(
                {
                    "site": site_json(site),
                    "site_name": site,
                    "now": at,
                    "start": None if found is None else iso(found[0]),
                    "end": None if found is None else iso(found[1]),
                }
            )
            if found is not None and at in INSTANTS[:2]:
                crossings.extend(crossing(site, name, *found) for name in OBJECTS)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(
        json.dumps(
            {
                "source": f"astropy {astropy.__version__}, AltAz at pressure 0, IERS auto-download off",
                "generated": datetime.now(UTC).strftime("%Y-%m-%d"),
                "positions": positions,
                "sun": sun,
                "nights": nights,
                "crossings": crossings,
            },
            indent=1,
        )
        + "\n"
    )
    print(
        f"wrote {OUT}: {len(positions)} positions, {len(sun)} sun, {len(nights)} nights, "
        f"{len(crossings)} crossings"
    )


if __name__ == "__main__":
    main()
