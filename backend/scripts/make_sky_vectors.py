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

The Moon (#458) is here too: where it is from each site across a lunation (topocentric, from
astropy's built-in ephemeris), how much of it is lit (worked out here from astropy's
geocentric Sun and Moon: astropy has no function for it), how far it is from a few objects as
seen from the site, and the stretches of a day it is up at the mid-latitude sites. "Up" is the
Moon's centre at or above -0.8 degrees, the almanac's allowance for refraction and the Moon's
half-width: its rise and set are printed on the page. The new and full Moons either side of
each instant are here as well (where the Moon's ecliptic longitude passes the Sun's, and is
opposite it), for the days the page counts to them: sky.ts must find each within two hours. sky.ts uses the Astronomical Almanac's
low-precision series and must agree within 0.4 degrees, 0.005 of the lit fraction and three
minutes of a rise or set. No high-latitude site has rise and set rows: the Moon's path there
is too shallow for a time tolerance to mean anything.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

# Not installed in the project's venv (mypy runs there): `make sky-vectors` has a venv of its own.
import astropy  # type: ignore[import-not-found]
import astropy.units as u  # type: ignore[import-not-found]
import numpy as np  # type: ignore[import-not-found]
from astropy.coordinates import (  # type: ignore[import-not-found]
    AltAz,
    EarthLocation,
    GeocentricTrueEcliptic,
    SkyCoord,
    get_body,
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
    "M 44": (130.0925, 19.6721),
}
INSTANTS = [
    "2026-12-27T21:00:00Z",
    "2026-06-21T22:30:00Z",
    "2027-03-15T03:00:00Z",
    "2026-09-22T12:00:00Z",
]
# The four above and eight more, 3 days 17 hours apart: a whole lunation, at varied hours.
MOON_INSTANTS = INSTANTS + [
    (datetime(2026, 12, 20, 2, tzinfo=UTC) + i * timedelta(days=3, hours=17)).strftime(
        "%Y-%m-%dT%H:%M:%SZ"
    )
    for i in range(8)
]
# M 44 is the one near the ecliptic: the Moon passes within a degree of it.
MOON_OBJECTS = ("M 42", "M 31", "C 80", "M 44")
# Two rows the lunation above has none like (#501): the Moon within two degrees of the zenith,
# where an azimuth means little, and the Moon half a degree from an object.
MOON_EXTRA = [("Quito", "2027-02-22T06:30:00Z"), ("Zurich", "2027-01-22T20:00:00Z")]
MOON_HORIZON = -0.8
# Where the Moon's rise and set are pinned: not Tromso, where it skims the horizon.
MOON_CROSSING_SITES = ("Zurich", "Seattle", "Sydney", "Quito")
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


def moon_lit(now: Time) -> float:
    """The lit fraction of the Moon's disc, geocentric: from the Sun-Moon elongation and the
    two distances (Meeus, ch. 48)."""
    sun = get_sun(now)
    moon = get_body("moon", now)
    psi = sun.separation(moon).rad
    r_sun = sun.distance.to_value(u.km)
    r_moon = moon.distance.to_value(u.km)
    phase = np.arctan2(r_sun * np.sin(psi), r_moon - r_sun * np.cos(psi))
    return float((1 + np.cos(phase)) / 2)


def moon_row(site: str, at: str) -> dict[str, object]:
    now = Time(at)
    here = frame(site, now)
    moon = get_body("moon", now, location(site)).transform_to(here)
    separations = []
    for name in MOON_OBJECTS:
        ra, dec = OBJECTS[name]
        where = SkyCoord(ra * u.deg, dec * u.deg, frame="icrs").transform_to(here)
        # Both as directions from the site: the angle an observer there would measure.
        apart = SkyCoord(alt=where.alt, az=where.az, frame=here).separation(
            SkyCoord(alt=moon.alt, az=moon.az, frame=here)
        )
        separations.append(
            {"name": name, "ra": ra, "dec": dec, "separation": round(float(apart.deg), 4)}
        )
    return {
        "site": site_json(site),
        "site_name": site,
        "at": at,
        "altitude": round(float(moon.alt.deg), 4),
        "azimuth": round(float(moon.az.deg), 4),
        "lit": round(moon_lit(now), 4),
        "separations": separations,
    }


def moon_crossing(site: str, at: str) -> dict[str, object]:
    """Every stretch of the 24 hours from ``at`` with the Moon at or above its horizon; a
    stretch cut by the span starts or ends at the span's edge."""
    start = Time(at)
    times = grid(start, DAY_S)
    up = (
        get_body("moon", times, location(site)).transform_to(frame(site, times)).alt.deg
        >= MOON_HORIZON
    )
    stretches = []
    i = 0
    while i < len(up):
        if up[i]:
            j = i
            while j + 1 < len(up) and up[j + 1]:
                j += 1
            stretches.append({"start": iso(times[i]), "end": iso(times[j])})
            i = j + 1
        else:
            i += 1
    return {
        "site": site_json(site),
        "site_name": site,
        "from": at,
        "to": iso(times[-1]),
        "up": stretches,
    }


def elongation(times: Time) -> np.ndarray:
    """How far east of the Sun the Moon is along the ecliptic, 0 to 360 degrees, geocentric:
    0 at new, 180 at full, under 180 while it waxes."""
    ecliptic = GeocentricTrueEcliptic(equinox=times)
    moon = get_body("moon", times).transform_to(ecliptic).lon.deg
    sun = get_sun(times).transform_to(ecliptic).lon.deg
    return (moon - sun) % 360.0


def moon_phase_row(at: str) -> dict[str, object]:
    """The new and full Moons either side of ``at``, each to the minute: where the elongation
    passes 0 and 180 on a ten-minute grid of 31 days each way, then by a straight line."""
    now = Time(at)
    step_s = 600
    span_s = 31 * DAY_S
    times = now + TimeDelta(np.arange(-span_s, span_s + step_s, step_s), format="sec")
    east = elongation(times)
    middle = span_s // step_s

    def crossings(target: float) -> list[Time]:
        # Measured from the target, folded to -180..180: a crossing is a change of sign upward.
        off = (east - target + 180.0) % 360.0 - 180.0
        found = []
        for i in range(len(off) - 1):
            if off[i] < 0 <= off[i + 1] and off[i + 1] - off[i] < 90:
                found.append(
                    times[i] + TimeDelta(step_s * (-off[i]) / (off[i + 1] - off[i]), format="sec")
                )
        return found

    def around(target: float) -> tuple[str, str]:
        found = crossings(target)
        before = [t for t in found if t <= now]
        after = [t for t in found if t > now]
        return iso(before[-1]), iso(after[0])

    last_new, next_new = around(0.0)
    last_full, next_full = around(180.0)
    return {
        "at": at,
        "waxing": bool(east[middle] < 180.0),
        "last_new": last_new,
        "next_new": next_new,
        "last_full": last_full,
        "next_full": next_full,
    }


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
    moon = [moon_row(site, at) for site in SITES for at in MOON_INSTANTS]
    moon += [moon_row(site, at) for site, at in MOON_EXTRA]
    moon_crossings = [moon_crossing(site, at) for site in MOON_CROSSING_SITES for at in INSTANTS]
    moon_phases = [moon_phase_row(at) for at in MOON_INSTANTS]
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
                "moon": moon,
                "moon_crossings": moon_crossings,
                "moon_phases": moon_phases,
            },
            indent=1,
        )
        + "\n"
    )
    print(
        f"wrote {OUT}: {len(positions)} positions, {len(sun)} sun, {len(nights)} nights, "
        f"{len(crossings)} crossings, {len(moon)} moon, {len(moon_crossings)} moon crossings, "
        f"{len(moon_phases)} moon phases"
    )


if __name__ == "__main__":
    main()
