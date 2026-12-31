"""The advisories `make audit` passes over (#387) must not outlive their reason.

An entry in the Makefile's ``AUDIT_IGNORE`` is for one advisory against one pinned version
with no fix released. Once that pin moves, the ignore is either unnecessary (the new version
is fixed) or hiding a finding nobody has looked at: either way it has to be looked at again.
"""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

#: Each ignored advisory, the package it is against, and the version the ignore was written
#: for. Raising a pin here without reading the advisory again defeats the point.
WRITTEN_FOR = {"GHSA-rr9w-vmjp-9cg9": ("pillow", "13.0.0")}


def _ignored() -> list[str]:
    line = re.search(r"^AUDIT_IGNORE\s*:=\s*(.*)$", (ROOT / "Makefile").read_text(), re.MULTILINE)
    assert line is not None, "the Makefile no longer defines AUDIT_IGNORE"
    return line.group(1).split()


def _pinned(package: str, lockfile: str) -> str:
    text = (ROOT / "backend" / lockfile).read_text()
    found = re.search(rf"^{re.escape(package)}==(\S+)", text, re.MULTILINE | re.IGNORECASE)
    assert found is not None, f"{package} is not pinned in {lockfile}"
    return found.group(1)


def test_every_ignored_advisory_is_accounted_for() -> None:
    assert sorted(_ignored()) == sorted(WRITTEN_FOR)


def test_an_ignore_goes_when_its_pin_moves() -> None:
    for advisory in _ignored():
        package, version = WRITTEN_FOR[advisory]
        for lockfile in ("requirements.txt", "requirements-dev.txt"):
            assert _pinned(package, lockfile) == version, (
                f"{package} moved off {version} in {lockfile}: take {advisory} out of "
                "AUDIT_IGNORE in the Makefile (and out of this test), then run make audit"
            )


def test_the_app_still_does_not_use_what_the_ignored_advisory_is_about() -> None:
    """GHSA-rr9w-vmjp-9cg9 is in Pillow's ImageMath, which nothing here calls."""
    if "GHSA-rr9w-vmjp-9cg9" not in _ignored():
        return
    users = [
        str(path.relative_to(ROOT))
        for folder in ("app", "scripts")
        for path in (ROOT / "backend" / folder).rglob("*.py")
        if "ImageMath" in path.read_text()
    ]
    assert users == []
