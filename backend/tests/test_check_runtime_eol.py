"""The weekly audit fails when the image's Node or Python is close to its end of life.

No test here touches the network: ``check`` takes the lookup as an argument, and the tests of
``lookup`` itself replace the one function that opens a connection.
"""

from __future__ import annotations

import http.client
import time
import urllib.error
from collections.abc import Callable
from datetime import date
from email.message import Message
from pathlib import Path

import pytest

from scripts import check_runtime_eol
from scripts.check_runtime_eol import DOCKERFILE, ENDED, EolLookupError, check, lookup, main, pinned

DOCKER = """\
# syntax=docker/dockerfile:1
FROM --platform=$BUILDPLATFORM node:26-alpine AS frontend
RUN npm ci
FROM python:3.15-slim AS runtime
"""
EOL = {("nodejs", "26"): date(2029, 4, 30), ("python", "3.15"): date(2031, 10, 31)}
TODAY = date(2026, 11, 25)
MISSING = "no {} image with a literal version found, so its end of life is not being watched"


def write(root: Path, text: str = DOCKER) -> Path:
    (root / "docker").mkdir()
    (root / DOCKERFILE).write_text(text)
    return root


def table(product: str, cycle: str) -> date | None:
    return EOL[(product, cycle)]


# ---- which runtimes the Dockerfile pins ---------------------------------------------


def test_the_repo_dockerfile_names_both_runtimes() -> None:
    found, problems = pinned()
    assert problems == []
    assert {name for name, _ in found} == {"node", "python"}


def test_release_lines_come_from_the_from_lines(tmp_path: Path) -> None:
    assert pinned(write(tmp_path)) == ([("node", "26"), ("python", "3.15")], [])


def test_a_patch_pin_still_names_its_release_line(tmp_path: Path) -> None:
    text = DOCKER.replace("node:26-alpine", "node:26.13.1-alpine").replace("3.15-slim", "3.15.2")
    assert pinned(write(tmp_path, text))[0] == [("node", "26"), ("python", "3.15")]


def test_a_registry_prefix_and_an_indented_from_are_read(tmp_path: Path) -> None:
    text = "  FROM public.ecr.aws/docker/library/node:26-alpine\nFROM docker.io/python:3.15\n"
    assert pinned(write(tmp_path, text)) == ([("node", "26"), ("python", "3.15")], [])


def test_two_stages_on_different_lines_of_one_runtime_are_both_kept(tmp_path: Path) -> None:
    text = "FROM node:20-alpine AS tools\n" + DOCKER + "FROM node:26-alpine AS again\n"
    assert pinned(write(tmp_path, text))[0] == [("node", "20"), ("node", "26"), ("python", "3.15")]


def test_a_runtime_missing_from_the_dockerfile_is_a_problem(tmp_path: Path) -> None:
    problems, notes = check(TODAY, write(tmp_path, "FROM python:3.15-slim\n"), table)
    assert problems == [f"{DOCKERFILE}: {MISSING.format('node')}"]
    assert len(notes) == 1


def test_a_tag_built_from_an_arg_counts_as_missing(tmp_path: Path) -> None:
    text = DOCKER.replace("node:26-alpine", "node:${NODE}-alpine")
    assert pinned(write(tmp_path, text))[1] == [f"{DOCKERFILE}: {MISSING.format('node')}"]


def test_a_tag_without_a_release_line_is_a_problem(tmp_path: Path) -> None:
    found, problems = pinned(write(tmp_path, DOCKER.replace("python:3.15-slim", "python:3-slim")))
    assert found == [("node", "26")]
    assert problems == [f"python:3 in {DOCKERFILE} does not name a release line"]


def test_a_missing_dockerfile_is_a_problem(tmp_path: Path) -> None:
    found, problems = pinned(tmp_path)
    assert found == []
    assert len(problems) == 1
    assert problems[0].startswith(f"{DOCKERFILE}: cannot be read")


# ---- the verdict --------------------------------------------------------------------


def test_supported_runtimes_pass_with_a_note_each(tmp_path: Path) -> None:
    problems, notes = check(TODAY, write(tmp_path), table)
    assert problems == []
    assert notes == [
        "node 26: supported until 2029-04-30 (887 days)",
        "python 3.15: supported until 2031-10-31 (1801 days)",
    ]


def test_inside_the_warning_window_is_a_problem(tmp_path: Path) -> None:
    problems, notes = check(date(2028, 11, 2), write(tmp_path), table)
    assert problems == ["node 26: end of life on 2029-04-30, in 179 days; plan the move now"]
    assert len(notes) == 1


def test_the_day_before_the_window_opens_still_passes(tmp_path: Path) -> None:
    assert check(date(2028, 11, 1), write(tmp_path), table)[0] == []


def test_past_end_of_life_is_a_problem(tmp_path: Path) -> None:
    problems, _ = check(date(2029, 5, 1), write(tmp_path), table)
    assert problems == ["node 26: past its end of life (2029-04-30); move to a supported one"]


def test_ended_without_a_date_is_a_problem(tmp_path: Path) -> None:
    problems, _ = check(TODAY, write(tmp_path), lambda product, cycle: ENDED)
    assert problems[0] == "node 26: past its end of life; move to a supported one"
    assert len(problems) == 2


def test_no_announced_end_of_life_passes(tmp_path: Path) -> None:
    problems, notes = check(TODAY, write(tmp_path), lambda product, cycle: None)
    assert problems == []
    assert notes[0] == "node 26: no end of life announced"


def test_a_failed_lookup_is_a_problem_not_a_pass(tmp_path: Path) -> None:
    def down(product: str, cycle: str) -> date | None:
        raise EolLookupError(f"endoflife.date could not be read for {product} {cycle}")

    problems, notes = check(TODAY, write(tmp_path), down)
    assert notes == []
    assert problems == [
        "node 26: endoflife.date could not be read for nodejs 26",
        "python 3.15: endoflife.date could not be read for python 3.15",
    ]


def test_main_exit_codes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(check_runtime_eol, "lookup", table)
    root = write(tmp_path)
    assert main(["--root", str(root)], today=TODAY) == 0
    assert "node 26: supported until 2029-04-30" in capsys.readouterr().out
    assert main(["--root", str(root), "--warn-days", "5000"], today=TODAY) == 1
    assert "plan the move now" in capsys.readouterr().err


# ---- the lookup, with the connection replaced ---------------------------------------


def answers(monkeypatch: pytest.MonkeyPatch, *replies: object) -> list[str]:
    """Make ``_ask`` give ``replies`` in turn (raising the ones that are exceptions) and
    never sleep; the returned list collects the URLs asked for."""
    asked: list[str] = []
    queue = list(replies)

    def ask(url: str) -> object:
        asked.append(url)
        reply = queue.pop(0)
        if isinstance(reply, BaseException):
            raise reply
        return reply

    monkeypatch.setattr(check_runtime_eol, "_ask", ask)
    monkeypatch.setattr(time, "sleep", lambda seconds: None)
    return asked


def release(**fields: object) -> dict[str, object]:
    return {"schema_version": "1.2.1", "result": {"name": "26", **fields}}


def http_error(code: int) -> urllib.error.HTTPError:
    return urllib.error.HTTPError("https://endoflife.date/x", code, "nope", Message(), None)


def test_lookup_reads_the_end_date(monkeypatch: pytest.MonkeyPatch) -> None:
    asked = answers(monkeypatch, release(isEol=False, eolFrom="2029-04-30"))
    assert lookup("nodejs", "26") == date(2029, 4, 30)
    assert asked == ["https://endoflife.date/api/v1/products/nodejs/releases/26"]


@pytest.mark.parametrize(
    ("fields", "expected"),
    [({"isEol": False, "eolFrom": None}, None), ({"isEol": True, "eolFrom": None}, ENDED)],
)
def test_lookup_without_a_date(
    monkeypatch: pytest.MonkeyPatch, fields: dict[str, object], expected: date | None
) -> None:
    answers(monkeypatch, release(**fields))
    assert lookup("nodejs", "26") == expected


@pytest.mark.parametrize(
    "body",
    [release(isEol=False), release(eolFrom="soon"), release(eolFrom=20290430), {"result": []}, []],
)
def test_lookup_refuses_an_answer_it_cannot_read(
    monkeypatch: pytest.MonkeyPatch, body: object
) -> None:
    answers(monkeypatch, body)
    with pytest.raises(EolLookupError, match="nodejs 26"):
        lookup("nodejs", "26")


@pytest.mark.parametrize(
    "blip",
    [
        ConnectionResetError(),
        TimeoutError(),
        urllib.error.URLError("no route"),
        http.client.IncompleteRead(b""),
        ValueError("not JSON"),
        http_error(503),
    ],
)
def test_lookup_retries_a_blip(monkeypatch: pytest.MonkeyPatch, blip: BaseException) -> None:
    asked = answers(monkeypatch, blip, blip, release(eolFrom="2029-04-30"))
    assert lookup("nodejs", "26") == date(2029, 4, 30)
    assert len(asked) == 3


@pytest.mark.parametrize(
    ("make", "message"),
    [
        (ConnectionResetError, "could not be read for nodejs 26"),
        (lambda: http_error(503), "answered 503 for nodejs 26"),
    ],
)
def test_lookup_gives_up_after_three_attempts(
    monkeypatch: pytest.MonkeyPatch, make: Callable[[], BaseException], message: str
) -> None:
    asked = answers(monkeypatch, make(), make(), make())
    with pytest.raises(EolLookupError, match=message):
        lookup("nodejs", "26")
    assert len(asked) == 3


def test_lookup_does_not_retry_an_unknown_release_line(monkeypatch: pytest.MonkeyPatch) -> None:
    asked = answers(monkeypatch, http_error(404))
    with pytest.raises(EolLookupError, match="answered 404 for python 9.9"):
        lookup("python", "9.9")
    assert len(asked) == 1
