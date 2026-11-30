"""Every place that names the Node or Python version agrees with the Dockerfile.

The image is what ships, so ``docker/Dockerfile`` is the reference. The same versions are
written again in the workflows (``python-version``, ``node-version``), in the devcontainer
(the Python image tag and the node feature's ``version``) and as ``@types/node``'s major in
``frontend/package.json``. Dependabot moves the Docker tags but none of the others, so a partial
bump would pass everything while CI tests a different interpreter from the one that ships
(#296). ``make runtime-eol`` reads the Dockerfile alone; this test is what ties the rest to it.

Offline: it only reads files in the repository.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from scripts.check_runtime_eol import DOCKERFILE, REPO_ROOT, RUNTIMES, pinned

WORKFLOWS = ".github/workflows"
DEVCONTAINER = ".devcontainer/devcontainer.json"
PACKAGE_JSON = "frontend/package.json"

# (file, runtime, the version as written there)
Claim = tuple[str, str, str]

# `python-version: "3.15"` / `node-version: 26` under a setup action's `with:`.
WORKFLOW_RE = re.compile(r"^\s*(python|node)-version:\s*[\"']?([^\"'\s#]+)", re.MULTILINE)
# devcontainer.json carries comments, so it is matched as text and not parsed as JSON.
DEVCONTAINER_PYTHON_RE = re.compile(r"\"image\":\s*\"[^\"]*/python:([^\"]+)\"")
DEVCONTAINER_NODE_RE = re.compile(r"features/node:\d+\":\s*\{[^}]*\"version\":\s*\"([^\"]+)\"")

# Where a version is known to be written today. A pattern that stops matching one of these
# would otherwise turn the check off for that file without a sound.
EXPECTED = {
    (f"{WORKFLOWS}/ci.yml", "python"),
    (f"{WORKFLOWS}/ci.yml", "node"),
    (f"{WORKFLOWS}/audit.yml", "python"),
    (f"{WORKFLOWS}/audit.yml", "node"),
    (f"{WORKFLOWS}/release.yml", "python"),
    (DEVCONTAINER, "python"),
    (DEVCONTAINER, "node"),
    (PACKAGE_JSON, "node"),
}


def claims(root: Path = REPO_ROOT) -> list[Claim]:
    """Every Node or Python version written outside the Dockerfile."""
    found: list[Claim] = []
    for workflow in sorted((root / WORKFLOWS).glob("*.y*ml")):
        name = f"{WORKFLOWS}/{workflow.name}"
        found += [
            (name, runtime, version)
            for runtime, version in WORKFLOW_RE.findall(workflow.read_text())
        ]
    devcontainer = (root / DEVCONTAINER).read_text()
    found += [(DEVCONTAINER, "python", v) for v in DEVCONTAINER_PYTHON_RE.findall(devcontainer)]
    found += [(DEVCONTAINER, "node", v) for v in DEVCONTAINER_NODE_RE.findall(devcontainer)]
    package = json.loads((root / PACKAGE_JSON).read_text())
    types_node = package.get("devDependencies", {}).get("@types/node")
    if types_node is not None:
        found.append((PACKAGE_JSON, "node", types_node.lstrip("^~>=v ")))
    return found


def release_line(runtime: str, version: str) -> str:
    """``3.15.2`` -> ``3.15`` for Python, ``26.6.11`` -> ``26`` for Node: what has to agree."""
    return ".".join(version.split(".")[: RUNTIMES[runtime][1]])


def out_of_step(found: list[Claim], reference: dict[str, str]) -> list[str]:
    """One sentence per claim whose release line is not the Dockerfile's."""
    return [
        f"{name} has {runtime} {version}, {DOCKERFILE} has {runtime} {reference[runtime]}"
        for name, runtime, version in found
        if release_line(runtime, version) != reference[runtime]
    ]


def test_every_version_agrees_with_the_dockerfile() -> None:
    reference, problems = pinned()
    assert problems == []
    behind = out_of_step(claims(), dict(reference))
    assert not behind, "\n".join(behind)


def test_every_known_place_is_still_being_read() -> None:
    read = {(name, runtime) for name, runtime, _ in claims()}
    assert EXPECTED - read == set()


def test_a_place_left_behind_is_named() -> None:
    reference = {"node": "26", "python": "3.15"}
    found = [
        ("ci.yml", "python", "3.15"),
        ("audit.yml", "python", "3.14"),
        ("devcontainer.json", "python", "3.15.2"),
        ("ci.yml", "node", "26"),
        ("package.json", "node", "24.1.0"),
        ("release.yml", "node", "lts/*"),
    ]
    assert out_of_step(found, reference) == [
        f"audit.yml has python 3.14, {DOCKERFILE} has python 3.15",
        f"package.json has node 24.1.0, {DOCKERFILE} has node 26",
        f"release.yml has node lts/*, {DOCKERFILE} has node 26",
    ]


def test_a_major_alone_is_not_a_python_release_line() -> None:
    assert out_of_step([("ci.yml", "python", "3")], {"python": "3.15"}) == [
        f"ci.yml has python 3, {DOCKERFILE} has python 3.15"
    ]
