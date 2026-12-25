"""The Claude stream fixtures the browser suite's fake Anthropic serves (#385).

They are built from the two recorded answers by `make ai-stream-fixtures`. These tests pin them:
the checked-in files are what the script writes today, and each one, read by the real SDK,
comes out as the same overview and the same charge as the recorded answer it was built from.
"""

from __future__ import annotations

import asyncio
import dataclasses
import json

import anthropic
import httpx2
import pytest
from anthropic.types import Message

from app.ai import writer
from app.ai.writer import ClaudeWriter
from scripts.make_ai_stream_fixtures import streams
from tests.ai_helpers import FIXTURES, REQ, FakeSender, Recorder


def test_the_checked_in_streams_are_current() -> None:
    built = streams()
    assert sorted(built) == ["stream-overview-plain.sse", "stream-overview-search.sse"]
    for name, body in built.items():
        path = FIXTURES / name
        assert path.exists() and path.read_bytes() == body, (
            f"{name} is stale: run make ai-stream-fixtures"
        )


@pytest.mark.parametrize(("name", "search"), [("overview-plain", False), ("overview-search", True)])
def test_a_stream_replays_to_the_recorded_answer(
    name: str, search: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    request = dataclasses.replace(REQ, web_search=search)
    recorded = [
        Message.model_validate(m) for m in json.loads((FIXTURES / f"{name}.json").read_text())
    ]
    want_rec = Recorder()
    want = asyncio.run(ClaudeWriter(FakeSender(*recorded)).write(request, want_rec))

    body = (FIXTURES / f"stream-{name}.sse").read_bytes()

    def handler(_: httpx2.Request) -> httpx2.Response:
        return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=body)

    monkeypatch.setattr(
        writer,
        "_http_client",
        lambda: anthropic.DefaultAsyncHttpxClient(transport=httpx2.MockTransport(handler)),
    )
    got_rec = Recorder()
    got = asyncio.run(ClaudeWriter().write(request, got_rec))

    assert got.markdown == want.markdown
    assert got.overview == want.overview
    assert got.model == want.model
    assert got_rec.calls == want_rec.calls and got_rec.exact == want_rec.exact
    assert bool(got.overview.sources) is search
