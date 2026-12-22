"""Ask Claude for the overview of one photo (#385).

This is the only module that talks to Anthropic. ``ClaudeWriter.write`` sends the picture and
the label list, follows a long search turn through its pauses, and returns the answer parsed
into what the page may draw. Every way it can go wrong becomes an ``OverviewFailure`` with a
fixed code and a fixed sentence: neither the key nor anything Anthropic said in an error
leaves this module except in the server log.

Usage is reported as it happens (``on_usage``, once per API response), because a response is
paid for whether or not the overview it belongs to is ever finished.
"""

from __future__ import annotations

import asyncio
import base64
import logging
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from typing import Any, Literal, Protocol

import anthropic
from anthropic.types import Message, ModelInfo

from ..models import Calibration
from .facts import LabelFact, facts_text
from .parse import ParsedOverview, Piece, parse
from .prices import Usage
from .prompt import MAX_SEARCHES, TRUSTED_SITES, system_prompt

log = logging.getLogger(__name__)

MAX_TOKENS = 16000
EFFORT = "medium"
WEB_SEARCH_TOOL = "web_search_20260318"
#: A long search turn may stop with ``pause_turn``; it is sent back this many times at most.
MAX_RESUMES = 5
DEADLINE_SECONDS = 300.0

FailureCode = Literal[
    "no_key",
    "key_refused",
    "no_credits",
    "search_disabled",
    "model_unavailable",
    "rate_limited",
    "refused",
    "timed_out",
    "unreachable",
    "empty",
    "incomplete",
    "other",
]
#: Failures of the account, not of the photo: the next one would fail the same way.
ACCOUNT_FAILURES: frozenset[FailureCode] = frozenset(
    {"no_key", "key_refused", "no_credits", "search_disabled", "model_unavailable"}
)
FAILURE_SENTENCES: dict[FailureCode, str] = {
    "no_key": "No Claude API key is saved.",
    "key_refused": "Anthropic refused the Claude API key.",
    "no_credits": "The Claude account has no credits left.",
    "search_disabled": (
        "Web search is switched off for this Claude account. Allow it in the Claude Console,"
        " or switch web search off here."
    ),
    "model_unavailable": "The chosen Claude model is not available to this key.",
    "rate_limited": "Anthropic is limiting requests from this key at the moment.",
    "refused": "Claude declined to write this overview.",
    "timed_out": "Writing the overview took too long.",
    "unreachable": "Anthropic could not be reached.",
    "empty": "Claude returned no text.",
    "incomplete": "Claude's answer was cut short or left out most of the labelled objects.",
    "other": "The overview could not be written.",
}


class OverviewFailure(Exception):
    """The overview was not written. ``partial`` is the usage of a response that was under
    way when the run died and so was never reported through ``on_usage``."""

    def __init__(self, code: FailureCode, partial: Usage | None = None) -> None:
        super().__init__(FAILURE_SENTENCES[code])
        self.code: FailureCode = code
        self.partial = partial

    @property
    def account(self) -> bool:
        return self.code in ACCOUNT_FAILURES

    @property
    def sentence(self) -> str:
        return FAILURE_SENTENCES[self.code]


@dataclass(frozen=True)
class WriteRequest:
    api_key: str | None
    model: str
    web_search: bool
    #: The annotated preview, as JPEG bytes.
    picture: bytes
    facts: Sequence[LabelFact]
    calibration: Calibration | None


@dataclass(frozen=True)
class Written:
    markdown: str
    overview: ParsedOverview
    #: The model as the API named it.
    model: str


#: (model, the usage of one response, whether that response completed the overview).
OnUsage = Callable[[str, Usage, bool], None]
#: Called by a sender with what a response had used when it ended without a final message.
Progress = Callable[[Usage], None]
#: (api key, request parameters, progress) -> the final message of one request.
Sender = Callable[[str, dict[str, Any], Progress], Awaitable[Message]]


class OverviewWriter(Protocol):
    async def write(self, request: WriteRequest, on_usage: OnUsage) -> Written: ...


def usage_of(message: Message) -> Usage:
    usage = message.usage
    tools = usage.server_tool_use
    return Usage(
        input_tokens=usage.input_tokens or 0,
        cache_write_tokens=usage.cache_creation_input_tokens or 0,
        cache_read_tokens=usage.cache_read_input_tokens or 0,
        output_tokens=usage.output_tokens or 0,
        searches=(tools.web_search_requests or 0) if tools else 0,
    )


def _http_client() -> Any:
    """The HTTP client handed to the SDK; None means its own. The tests' seam."""
    return None


def _client(api_key: str) -> anthropic.AsyncAnthropic:
    http_client = _http_client()
    if http_client is None:
        return anthropic.AsyncAnthropic(api_key=api_key)
    return anthropic.AsyncAnthropic(api_key=api_key, http_client=http_client)


class NotAStream(Exception):
    """A 200 reply that held no message: a proxy's error page, a captive portal, an empty
    body. The SDK has no error of its own for it."""


async def sdk_send(api_key: str, params: dict[str, Any], progress: Progress) -> Message:
    """One streamed request through the SDK. A stream that ends early (the deadline, a
    cancellation, a dropped connection, an error event) first reports what it had used."""
    async with _client(api_key) as client, client.messages.stream(**params) as stream:
        try:
            return await stream.get_final_message()
        except AssertionError as exc:  # how the SDK says the body held no message
            raise NotAStream from exc
        except (asyncio.CancelledError, anthropic.APIError):
            try:
                progress(usage_of(stream.current_message_snapshot))
            except (AssertionError, AttributeError):  # no message had started: nothing used
                log.debug("AI overview: the stream ended before a message started")
            raise


async def list_models(api_key: str) -> list[ModelInfo]:
    """Every model the key can use, newest first, as the Models API lists them."""
    async with _client(api_key) as client:
        return [model async for model in client.models.list(limit=1000)]


def _code_for(exc: anthropic.APIError) -> FailureCode:
    """The fixed code for an SDK error, most specific first. "No credits" and "web search
    disabled" have no class or code of their own in the API, so they are known by a phrase;
    a rewording lands in ``other``, which is safe."""
    if isinstance(exc, anthropic.AuthenticationError | anthropic.PermissionDeniedError):
        return "key_refused"
    if isinstance(exc, anthropic.NotFoundError):
        return "model_unavailable"
    if isinstance(exc, anthropic.RateLimitError):
        return "rate_limited"
    if isinstance(exc, anthropic.APIStatusError):
        said = (exc.api_message or exc.message or "").lower()
        if exc.status_code == 402 or exc.type == "billing_error" or "credit balance" in said:
            return "no_credits"
        if isinstance(exc, anthropic.BadRequestError) and "web search" in said:
            return "search_disabled"
        return "other"
    if isinstance(exc, anthropic.APIConnectionError):  # includes the SDK's own timeout
        return "unreachable"
    return "other"


def _pieces(message: Message) -> list[Piece]:
    pieces: list[Piece] = []
    for block in message.content:
        if block.type != "text":
            continue
        cited = tuple(
            (citation.url, citation.title or "")
            for citation in block.citations or []
            if citation.type == "web_search_result_location"
        )
        pieces.append(Piece(block.text, cited))
    return pieces


def _judge(message: Message, facts: Sequence[LabelFact]) -> Written:
    """The final message as an overview, or the failure it amounts to."""
    if message.stop_reason == "refusal":
        raise OverviewFailure("refused")
    if message.stop_reason not in ("end_turn", "stop_sequence"):
        # Out of tokens, or a stream that ended before it said how it stopped: the text
        # there is may be half an overview.
        raise OverviewFailure("incomplete")
    pieces = _pieces(message)
    overview = parse(pieces)
    prose = overview.plain_text().lower()
    if not prose.strip():
        raise OverviewFailure("empty")
    named = sum(1 for fact in facts if fact.name.lower() in prose)
    if named * 2 < len(facts):
        raise OverviewFailure("incomplete")
    markdown = "".join(piece.text for piece in pieces)
    return Written(markdown=markdown, overview=overview, model=message.model)


class ClaudeWriter:
    def __init__(self, send: Sender | None = None, deadline_seconds: float = DEADLINE_SECONDS):
        self._send = send or sdk_send
        self._deadline = deadline_seconds

    def _params(self, request: WriteRequest) -> dict[str, Any]:
        params: dict[str, Any] = {
            "model": request.model,
            "max_tokens": MAX_TOKENS,
            "system": system_prompt(request.web_search),
            "output_config": {"effort": EFFORT},
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "image",
                            "source": {
                                "type": "base64",
                                "media_type": "image/jpeg",
                                "data": base64.standard_b64encode(request.picture).decode(),
                            },
                        },
                        {"type": "text", "text": facts_text(request.facts, request.calibration)},
                    ],
                }
            ],
        }
        if request.web_search:
            params["tools"] = [
                {
                    "type": WEB_SEARCH_TOOL,
                    "name": "web_search",
                    "max_uses": MAX_SEARCHES,
                    "allowed_domains": list(TRUSTED_SITES),
                }
            ]
        return params

    async def write(self, request: WriteRequest, on_usage: OnUsage) -> Written:
        key = (request.api_key or "").strip()
        if not key:
            raise OverviewFailure("no_key")
        partial: list[Usage] = []
        try:
            async with asyncio.timeout(self._deadline):
                return await self._run(key, request, on_usage, partial.append)
        except asyncio.CancelledError:
            # Stopped from outside (the worker shutting down). The cancellation goes on; the
            # response that was under way is still paid for.
            if partial:
                on_usage(request.model, partial[-1], False)
            raise
        except TimeoutError:
            code: FailureCode = "timed_out"
            log.warning("AI overview failed: %s after %g s", code, self._deadline)
        except NotAStream as exc:
            code = "unreachable"
            log.warning("AI overview failed: %s (the reply was no stream)", code, exc_info=exc)
        except anthropic.APIError as exc:
            code = _code_for(exc)
            log.warning("AI overview failed: %s", code, exc_info=exc)
        raise OverviewFailure(code, partial[-1] if partial else None)

    async def _run(
        self, key: str, request: WriteRequest, on_usage: OnUsage, progress: Progress
    ) -> Written:
        params = self._params(request)
        for _ in range(MAX_RESUMES + 1):
            message = await self._send(key, params, progress)
            if message.stop_reason == "pause_turn":
                on_usage(message.model, usage_of(message), False)
                # Sent back unchanged, the server takes the turn up where it paused.
                resumed = [*params["messages"], {"role": "assistant", "content": message.content}]
                params = {**params, "messages": resumed}
                continue
            completed = False
            try:
                written = _judge(message, request.facts)
                completed = True
            except OverviewFailure as failed:
                log.warning("AI overview failed: %s", failed.code)
                raise
            finally:  # whatever became of the answer, the response was paid for
                on_usage(message.model, usage_of(message), completed)
            return written
        log.warning("AI overview failed: incomplete after %d pauses", MAX_RESUMES + 1)
        raise OverviewFailure("incomplete")
