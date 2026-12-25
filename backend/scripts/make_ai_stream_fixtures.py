"""Build the Claude stream fixtures from the recorded answers (#385).

    make ai-stream-fixtures

The browser suite's fake Anthropic (`frontend/e2e/fake-anthropic.mjs`) answers the app with a
server-sent-event stream, as the real API does. The streams are not recorded: they are derived
here from the two recorded answers (`overview-plain.json`, `overview-search.json`, see
`make record-ai-fixtures`), so re-recording those and running this keeps the two in step.
`tests/test_ai_stream_fixtures.py` fails while a checked-in stream is stale.

A text block arrives as the API sends it, in deltas with its citations after; every other
block (thinking, a search and its results) arrives whole in its `content_block_start`, which
the SDK accepts and the writer never reads.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

FIXTURES = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "ai"
#: Recorded answer -> the stream built from it.
NAMES = {
    "overview-plain.json": "stream-overview-plain.sse",
    "overview-search.json": "stream-overview-search.sse",
}
#: Characters of text per delta: several deltas per paragraph, as on the wire.
CHUNK = 400


def _event(data: dict[str, Any]) -> str:
    body = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    return f"event: {data['type']}\ndata: {body}\n\n"


def stream_of(message: dict[str, Any]) -> bytes:
    """One recorded message as the events of its stream."""
    start: dict[str, Any] = {**message, "content": [], "stop_reason": None, "stop_sequence": None}
    start["usage"] = {**message["usage"], "output_tokens": 1, "server_tool_use": None}
    out = [_event({"type": "message_start", "message": start})]
    for index, block in enumerate(message["content"]):
        if block["type"] != "text":
            out.append(
                _event({"type": "content_block_start", "index": index, "content_block": block})
            )
            out.append(_event({"type": "content_block_stop", "index": index}))
            continue
        citations = block.get("citations") or []
        opening = {**block, "text": "", "citations": [] if citations else block.get("citations")}
        out.append(
            _event({"type": "content_block_start", "index": index, "content_block": opening})
        )
        text = block["text"]
        for at in range(0, len(text), CHUNK):
            delta = {"type": "text_delta", "text": text[at : at + CHUNK]}
            out.append(_event({"type": "content_block_delta", "index": index, "delta": delta}))
        for citation in citations:
            delta = {"type": "citations_delta", "citation": citation}
            out.append(_event({"type": "content_block_delta", "index": index, "delta": delta}))
        out.append(_event({"type": "content_block_stop", "index": index}))
    ending = {"stop_reason": message["stop_reason"], "stop_sequence": message["stop_sequence"]}
    out.append(_event({"type": "message_delta", "delta": ending, "usage": message["usage"]}))
    out.append(_event({"type": "message_stop"}))
    return "".join(out).encode()


def streams() -> dict[str, bytes]:
    """File name -> bytes, for every stream fixture. Reads the recorded answers; writes nothing."""
    built: dict[str, bytes] = {}
    for source, target in NAMES.items():
        messages = json.loads((FIXTURES / source).read_text())
        if len(messages) != 1:
            raise SystemExit(
                f"{source} holds {len(messages)} responses; the fake serves one per request"
            )
        built[target] = stream_of(messages[0])
    return built


def main() -> None:
    for name, body in streams().items():
        (FIXTURES / name).write_bytes(body)
        print(f"wrote {FIXTURES / name} ({len(body)} bytes)")


if __name__ == "__main__":
    main()
