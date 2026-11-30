"""Fail when a runtime the image is built on is close to its end of life.

Dependabot is told to ignore major bumps of the Node build image (.github/dependabot.yml: odd
majors never become LTS, even ones only after their LTS date), so nothing proposes the next Node
on its own. This check is the reminder: it reads the Node and Python image tags from
docker/Dockerfile, asks endoflife.date when each goes out of support, and fails once that date is
less than WARN_DAYS away. The weekly audit workflow runs it as a step of its own.

A lookup that fails is a failure too: a check that passes when it could not look is no reminder.

Run from backend/:  python scripts/check_runtime_eol.py   (or `make runtime-eol`; network)
"""

from __future__ import annotations

import argparse
import http.client
import json
import re
import sys
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from datetime import date
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
DOCKERFILE = "docker/Dockerfile"
API = "https://endoflife.date/api/v1/products/{product}/releases/{cycle}"
TIMEOUT = 20
# The workflow runs once a week, so one dropped connection should not cost a week's answer.
ATTEMPTS = 3
PAUSE = 5.0
# Node 26 goes out of support on 2029-04-30 and Node 28 becomes LTS in October 2028: half a
# year of warning starts the reminder just after the next LTS exists to move to.
WARN_DAYS = 180
# What `lookup` returns for a release line the source calls ended without giving a date.
ENDED = date.min

# Docker image name -> (endoflife.date product, how many version components name a release line).
RUNTIMES = {"node": ("nodejs", 1), "python": ("python", 2)}
# The image may carry a registry or path prefix (docker.io/library/node:26-alpine); the version
# must be literal, so a tag built from an ARG counts as not found and fails the check.
FROM_RE = re.compile(
    r"^[ \t]*FROM\s+(?:--platform=\S+\s+)?(?:\S+/)?(node|python):(\d+(?:\.\d+)*)",
    re.MULTILINE | re.IGNORECASE,
)

# (product, release line) -> the day support ends, ENDED, or None when no end is announced.
Lookup = Callable[[str, str], date | None]


class EolLookupError(Exception):
    """endoflife.date could not be asked, or did not answer with a release line."""


def pinned(root: Path = REPO_ROOT) -> tuple[list[tuple[str, str]], list[str]]:
    """Every distinct (runtime, release line) in the Dockerfile's FROM lines, in order
    (``[("node", "26"), ("python", "3.15")]``), plus one problem per runtime that is missing
    or whose release line cannot be told."""
    try:
        text = (root / DOCKERFILE).read_text()
    except (OSError, UnicodeDecodeError) as exc:
        return [], [f"{DOCKERFILE}: cannot be read ({exc})"]
    found: list[tuple[str, str]] = []
    problems: list[str] = []
    seen: set[str] = set()
    for image, version in FROM_RE.findall(text):
        name = image.lower()
        seen.add(name)
        parts = version.split(".")
        wanted = RUNTIMES[name][1]
        if len(parts) < wanted:
            problems.append(f"{name}:{version} in {DOCKERFILE} does not name a release line")
        elif (pair := (name, ".".join(parts[:wanted]))) not in found:
            found.append(pair)
    problems += [
        f"{DOCKERFILE}: no {name} image with a literal version found, "
        "so its end of life is not being watched"
        for name in RUNTIMES
        if name not in seen
    ]
    return found, problems


def _ask(url: str) -> object:
    request = urllib.request.Request(url, headers={"User-Agent": "runtime-eol-check"})
    with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
        return json.loads(response.read())


def lookup(product: str, cycle: str) -> date | None:
    """Ask endoflife.date when ``cycle`` of ``product`` goes out of support."""
    what = f"{product} {cycle}"
    url = API.format(product=product, cycle=cycle)
    for attempt in range(1, ATTEMPTS + 1):
        try:
            data = _ask(url)
            break
        except urllib.error.HTTPError as exc:
            if exc.code < 500 or attempt == ATTEMPTS:
                raise EolLookupError(f"endoflife.date answered {exc.code} for {what}") from exc
        except (OSError, http.client.HTTPException, ValueError) as exc:
            # OSError covers URLError, timeouts and resets; ValueError a body that is not JSON.
            if attempt == ATTEMPTS:
                raise EolLookupError(f"endoflife.date could not be read for {what}") from exc
        time.sleep(PAUSE)
    result = data.get("result") if isinstance(data, dict) else None
    if not isinstance(result, dict) or "eolFrom" not in result:
        raise EolLookupError(f"endoflife.date has no end-of-life field for {what}")
    ends = result["eolFrom"]
    if isinstance(ends, str):
        try:
            return date.fromisoformat(ends)
        except ValueError as exc:
            raise EolLookupError(f"endoflife.date gave a date it cannot be for {what}") from exc
    if ends is None:
        return ENDED if result.get("isEol") is True else None
    raise EolLookupError(f"endoflife.date gave a date it cannot be for {what}")


def check(
    today: date,
    root: Path = REPO_ROOT,
    fetch: Lookup = lookup,
    warn_days: int = WARN_DAYS,
) -> tuple[list[str], list[str]]:
    """(problems, notes): a problem per runtime that is past, or within ``warn_days`` of, its
    end of life or whose date could not be found; a note per runtime that is fine."""
    found, problems = pinned(root)
    notes: list[str] = []
    for name, cycle in found:
        label = f"{name} {cycle}"
        try:
            ends = fetch(RUNTIMES[name][0], cycle)
        except EolLookupError as exc:
            problems.append(f"{label}: {exc}")
            continue
        if ends is None:
            notes.append(f"{label}: no end of life announced")
            continue
        left = (ends - today).days
        if left < 0:
            when = "" if ends == ENDED else f" ({ends})"
            problems.append(f"{label}: past its end of life{when}; move to a supported one")
        elif left < warn_days:
            problems.append(f"{label}: end of life on {ends}, in {left} days; plan the move now")
        else:
            notes.append(f"{label}: supported until {ends} ({left} days)")
    return problems, notes


def main(argv: list[str] | None = None, today: date | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("--root", type=Path, default=REPO_ROOT, help="repo root (tests)")
    parser.add_argument("--warn-days", type=int, default=WARN_DAYS, help="fail this close to it")
    args = parser.parse_args(argv)
    problems, notes = check(today or date.today(), args.root, lookup, args.warn_days)
    for note in notes:
        print(note)
    for problem in problems:
        print(problem, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
