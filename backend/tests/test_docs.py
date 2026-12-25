"""The README does not go stale by naming a release (#399).

It said "first release, 0.1.0" until 0.5.0. The version it shows now comes from a badge that
reads the latest GitHub release, so the text itself must carry no version number to forget.
"""

from __future__ import annotations

import re
from pathlib import Path

README = Path(__file__).resolve().parents[2] / "README.md"

# 4.0 is the licence (CC BY-SA 4.0), not a release.
VERSION = re.compile(r"\bv?\d+\.\d+\.\d+(?:-rc\d+)?\b")


def test_readme_names_no_release_version() -> None:
    found = VERSION.findall(README.read_text(encoding="utf-8"))
    assert found == [], (
        f"README.md names a version ({', '.join(found)}); the release badge shows it instead"
    )
