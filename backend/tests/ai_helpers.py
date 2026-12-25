"""Shared stand-ins for the AI overview tests (#385): SDK messages, errors and a fake sender."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

import anthropic
import httpx2
from anthropic.types import Message, ModelInfo

from app.ai.facts import LabelFact
from app.ai.parse import Piece, parse
from app.ai.prices import Usage
from app.ai.writer import OnUsage, WriteRequest, Written

FIXTURES = Path(__file__).parent / "fixtures" / "ai"
REQUEST = httpx2.Request("POST", "https://api.anthropic.com/v1/messages")

REQ = WriteRequest(
    api_key="k",
    model="claude-sonnet-5-6",
    web_search=True,
    picture=b"\xff\xd8jpeg",
    facts=[
        LabelFact(name="M 45", kind="cluster", also=["Mel 22"], where="centre"),
        LabelFact(name="Merope", kind="star", also=["23 Tau"], where="middle right"),
    ],
    calibration=None,
)


def message(
    text: str = "",
    *,
    stop: str | None = "end_turn",
    citations: Sequence[tuple[str, str]] = (),
    usage: tuple[int, int] = (100, 50),
    searches: int = 0,
    cache: tuple[int, int] = (0, 0),
    model: str = "claude-sonnet-5-6",
) -> Message:
    """One API response, as the SDK hands it over."""
    block: dict[str, Any] = {"type": "text", "text": text}
    if citations:
        block["citations"] = [
            {
                "type": "web_search_result_location",
                "url": url,
                "title": title,
                "encrypted_index": "x",
                "cited_text": "…",
            }
            for url, title in citations
        ]
    return Message.model_validate(
        {
            "id": "msg_test",
            "type": "message",
            "role": "assistant",
            "model": model,
            "content": [block] if text or citations else [],
            "stop_reason": stop,
            "stop_sequence": None,
            "usage": {
                "input_tokens": usage[0],
                "output_tokens": usage[1],
                "cache_creation_input_tokens": cache[0],
                "cache_read_input_tokens": cache[1],
                "server_tool_use": (
                    {"web_search_requests": searches, "web_fetch_requests": 0} if searches else None
                ),
            },
        }
    )


def status_error(
    cls: type[anthropic.APIStatusError], status: int, type_: str, text: str
) -> anthropic.APIStatusError:
    return cls(
        text,
        response=httpx2.Response(status, request=REQUEST),
        body={"type": "error", "error": {"type": type_, "message": text}},
    )


class Recorder:
    """Collects what the writer reports as charged."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, Usage, bool]] = []
        #: For each call, whether the numbers were the response's final ones.
        self.exact: list[bool] = []

    def __call__(self, model: str, usage: Usage, completed: bool, exact: bool) -> None:
        self.calls.append((model, usage, completed))
        self.exact.append(exact)


class FakeSender:
    """A sender that hands out prepared results in order and keeps what it was asked."""

    def __init__(self, *results: Message | BaseException, partial: Usage | None = None) -> None:
        self.results = list(results)
        self.partial = partial
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def __call__(
        self, api_key: str, params: dict[str, Any], progress: Callable[[Usage], None]
    ) -> Message:
        self.calls.append((api_key, params))
        result = self.results.pop(0)
        if isinstance(result, BaseException) and self.partial is not None:
            progress(self.partial)  # what the response had used when it died
        if isinstance(result, BaseException):
            raise result
        return result


def model_info(
    model_id: str,
    name: str,
    *,
    image: bool = True,
    search: bool = True,
    lifecycle: str = "active",
    capabilities: bool = True,
    effort: bool | None = True,
) -> ModelInfo:
    """One entry of the Models API's list, with every capability key it documents."""
    yes, no = {"supported": True}, {"supported": False}
    caps = {
        "async_tools": yes,
        "batch": yes,
        "citations": yes,
        "code_execution": yes,
        "context_management": {
            "supported": True,
            "clear_thinking_20251015": yes,
            "clear_tool_uses_20250919": yes,
            "compact_20260112": yes,
        },
        "effort": {
            "supported": bool(effort),
            "low": yes if effort else no,
            "medium": yes if effort else no,
            "high": yes,
            "xhigh": yes,
            "max": yes,
        },
        "image_input": yes if image else no,
        "pdf_input": yes,
        "server_tools": {
            "supported": search,
            "code_execution": yes,
            "web_search": yes if search else no,
        },
        "structured_outputs": yes,
        "thinking": {
            "supported": True,
            "types": {"adaptive": yes, "between_tools": yes, "disabled": no, "enabled": no},
        },
    }
    info = ModelInfo.model_validate(
        {
            "type": "model",
            "id": model_id,
            "display_name": name,
            "created_at": "2026-01-01T00:00:00Z",
            "lifecycle": lifecycle,
            "line": None,
            "max_input_tokens": 1_000_000,
            "max_tokens": 128_000,
            "deprecated_at": None,
            "retires_at": None,
            "capabilities": caps if capabilities else None,
        }
    )
    if effort is None and info.capabilities is not None:
        # The reply says nothing of effort: the SDK does not validate what the API sent.
        object.__delattr__(info.capabilities, "effort")
    return info


FACTS = [
    LabelFact(name="M 45", kind="cluster", also=["Mel 22"], where="centre"),
    LabelFact(name="Merope", kind="star", also=["23 Tau"], where="middle right"),
]
MARKDOWN = "## M 45\n\nThe Pleiades, with **Merope** on the right."
#: One finished response: its usage, that it completed the overview, and that it is exact.
ONE_RESPONSE = ((Usage(input_tokens=100_000, output_tokens=2_000), True, True),)  # $0.22


def written(markdown: str = MARKDOWN, model: str = "claude-sonnet-5-6") -> Written:
    return Written(markdown=markdown, overview=parse([Piece(text=markdown)]), model=model)


class FakeWriter:
    """The worker's writer: hands out prepared outcomes in order (the last one again once
    they run out) and reports ``usages`` for each call. With a ``gate`` it waits there after
    reporting, so a test can change the world in the middle of a run."""

    def __init__(
        self,
        *results: Written | BaseException,
        usages: Sequence[tuple[Usage, bool, bool]] = ONE_RESPONSE,
        gate: asyncio.Event | None = None,
    ) -> None:
        self.results: list[Written | BaseException] = list(results) or [written()]
        self.usages = usages
        self.gate = gate
        self.requests: list[WriteRequest] = []
        #: Set when a call has reported its usage and is at the gate.
        self.entered = asyncio.Event()

    async def write(self, request: WriteRequest, on_usage: OnUsage) -> Written:
        self.requests.append(request)
        result = self.results.pop(0) if len(self.results) > 1 else self.results[0]
        for usage, completed, exact in self.usages:
            on_usage(
                request.model, usage, completed and not isinstance(result, BaseException), exact
            )
        self.entered.set()
        if self.gate is not None:
            await self.gate.wait()
        if isinstance(result, BaseException):
            raise result
        return result
