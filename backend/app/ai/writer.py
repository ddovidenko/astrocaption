"""Ask Claude for the overview of one photo (#385).

This is the only module that talks to Anthropic. ``ClaudeWriter.write`` sends the picture and
the label list, follows a long search turn through its pauses, and returns the answer parsed
into what the page may draw. Every way it can go wrong becomes an ``OverviewFailure`` with a
fixed code and a fixed sentence: neither the key nor anything Anthropic said in an error
leaves this module except in the server log.

Usage is reported as it happens (``on_usage``, once per API response), because a response is
paid for whether or not the overview it belongs to is ever finished. A response that was cut
off (the deadline, a cancellation, a dropped connection) never said what it used in the end:
the API sends the output tokens, the searches and the tokens of the search results only with
its last event. What is reported for it is then a floor, marked ``exact=False``, and whoever
charges a budget from it must put an estimate in its place.
"""

from __future__ import annotations

import asyncio
import base64
import logging
import re
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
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
    way when the run died and so was never reported through ``on_usage``; it is a floor
    unless ``partial_exact`` (the whole response had arrived)."""

    def __init__(
        self, code: FailureCode, partial: Usage | None = None, partial_exact: bool = False
    ) -> None:
        super().__init__(FAILURE_SENTENCES[code])
        self.code: FailureCode = code
        self.partial = partial
        self.partial_exact = partial_exact and partial is not None

    @property
    def account(self) -> bool:
        return self.code in ACCOUNT_FAILURES

    @property
    def sentence(self) -> str:
        return FAILURE_SENTENCES[self.code]


@dataclass(frozen=True)
class WriteRequest:
    #: Kept out of ``repr``: a request must be safe to log.
    api_key: str | None = field(repr=False)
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


#: (model, the usage of one response, whether that response completed the overview, whether
#: the usage is the response's final count and not the floor of one that was cut off).
OnUsage = Callable[[str, Usage, bool, bool], None]


class Progress(Protocol):
    """Called by a sender with what a response had used when the request did not return it."""

    def __call__(self, usage: Usage, exact: bool = False) -> None: ...


#: (api key, request parameters, progress) -> the final message of one request.
Sender = Callable[[str, dict[str, Any], Progress], Awaitable[Message]]


class OverviewWriter(Protocol):
    async def write(self, request: WriteRequest, on_usage: OnUsage) -> Written: ...


def usage_of(message: Message) -> Usage:
    """What a response says it used. A counter it does not carry counts as none: a message
    cut off mid-stream is built by the SDK without validation and may lack any of them."""
    usage = getattr(message, "usage", None)
    tools = getattr(usage, "server_tool_use", None)

    def count(source: object, name: str) -> int:
        value = getattr(source, name, None)
        return value if isinstance(value, int) else 0

    return Usage(
        input_tokens=count(usage, "input_tokens"),
        cache_write_tokens=count(usage, "cache_creation_input_tokens"),
        cache_read_tokens=count(usage, "cache_read_input_tokens"),
        output_tokens=count(usage, "output_tokens"),
        searches=count(tools, "web_search_requests"),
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
    """One streamed request through the SDK. A request that does not return its message (the
    deadline, a cancellation, a dropped connection, an error or garbled event) first reports
    what the stream had used: a floor while the message was arriving, the exact count when it
    had arrived whole and only closing the connection failed."""
    message: Message | None = None
    try:
        async with _client(api_key) as client, client.messages.stream(**params) as stream:
            try:
                message = await stream.get_final_message()
            except BaseException as exc:
                seen: Usage | None = None
                try:
                    seen = usage_of(stream.current_message_snapshot)
                except AssertionError:  # how the SDK says no message had started
                    if isinstance(exc, AssertionError):  # ... and that the body held none
                        raise NotAStream from exc
                if seen is not None:
                    progress(seen, exact=False)
                raise
    except BaseException:
        if message is not None:
            # Whole, unless the stream had closed before saying how it stopped.
            progress(usage_of(message), exact=message.stop_reason is not None)
        raise
    return message


async def list_models(api_key: str) -> list[ModelInfo]:
    """Every model the key can use, newest first, as the Models API lists them."""
    async with _client(api_key) as client:
        return [model async for model in client.models.list(limit=1000)]


def _code_for(exc: anthropic.APIError) -> FailureCode:
    """The fixed code for an SDK error, most specific first. "No credits" and "web search
    disabled" have no class or code of their own in the API, so they are known by a phrase;
    a rewording lands in ``other``, which is safe."""
    said = ""
    if isinstance(exc, anthropic.APIStatusError):
        said = (exc.api_message or exc.message or "").lower()
    # Before the status classes: "web search is not enabled" answered with a 403 is still
    # the Console setting, not a refused key (#392).
    if (
        isinstance(exc, anthropic.BadRequestError | anthropic.PermissionDeniedError)
        and "web search" in said
    ):
        return "search_disabled"
    if isinstance(exc, anthropic.AuthenticationError | anthropic.PermissionDeniedError):
        return "key_refused"
    if isinstance(exc, anthropic.NotFoundError):
        return "model_unavailable"
    if isinstance(exc, anthropic.RateLimitError):
        return "rate_limited"
    if isinstance(exc, anthropic.APIStatusError):
        if exc.status_code == 402 or exc.type == "billing_error" or "credit balance" in said:
            return "no_credits"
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


def _log_search_errors(message: Message) -> None:
    """Say in the log which searches failed inside a response. The answer still stands
    (Claude wrote it from what it had), but the owner asked for sources."""
    codes: list[str] = []
    for block in message.content:
        if block.type == "web_search_tool_result":
            code = getattr(block.content, "error_code", None)
            if code:
                codes.append(str(code))
    if codes:
        log.warning("AI overview: web searches failed (%s)", ", ".join(codes))


def _names(label: str, prose: str) -> bool:
    """Whether the text names a label, however it is spaced ("M45", "Sh 2-240") but not
    inside another word ("summer open" does not name Merope)."""
    letters = "".join(label.split())
    if not letters:
        return True
    spaced = r"\s*".join(re.escape(letter) for letter in letters)
    return re.search(rf"(?<!\w){spaced}(?!\w)", prose, re.IGNORECASE) is not None


def _judge(message: Message, facts: Sequence[LabelFact]) -> Written:
    """The final message as an overview, or the failure it amounts to. The reason goes to the
    log: a failure here was paid for, and its code alone does not say what to change."""
    if message.stop_reason == "refusal":
        log.warning("AI overview failed: refused")
        raise OverviewFailure("refused")
    if message.stop_reason not in ("end_turn", "stop_sequence"):
        # Out of tokens, or a stream that ended before it said how it stopped: the text
        # there is may be half an overview.
        log.warning(
            "AI overview failed: incomplete (stop reason %s after %d output tokens)",
            message.stop_reason,
            usage_of(message).output_tokens,
        )
        raise OverviewFailure("incomplete")
    pieces = _pieces(message)
    overview = parse(pieces)
    prose = overview.plain_text()
    if not prose.strip():
        log.warning("AI overview failed: empty (stop reason %s)", message.stop_reason)
        raise OverviewFailure("empty")
    # A name the owner wrote with paired asterisks reads as emphasis, and the prose then has
    # it without them (#392).
    missing = [
        fact.name
        for fact in facts
        if not (_names(fact.name, prose) or _names(fact.name.replace("*", ""), prose))
    ]
    if (len(facts) - len(missing)) * 2 < len(facts):
        log.warning(
            "AI overview failed: incomplete (%d of %d labels are not named: %s)",
            len(missing),
            len(facts),
            ", ".join(missing),
        )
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
        partial: list[tuple[Usage, bool]] = []

        def progress(usage: Usage, exact: bool = False) -> None:
            partial.append((usage, exact))

        try:
            async with asyncio.timeout(self._deadline) as deadline:
                return await self._run(key, request, on_usage, progress)
        except asyncio.CancelledError:
            # Stopped from outside (the worker shutting down). The cancellation goes on; the
            # response that was under way is still paid for.
            if partial:
                _report(on_usage, request.model, partial[-1][0], False, partial[-1][1])
            raise
        except OverviewFailure:
            raise
        except TimeoutError as exc:
            code: FailureCode
            if deadline.expired():
                code = "timed_out"
                log.warning("AI overview failed: %s after %g s", code, self._deadline)
            else:
                # A timeout from inside one request (a socket's), not the overall deadline.
                code = "unreachable"
                log.warning("AI overview failed: %s (a request timed out)", code, exc_info=exc)
        except NotAStream as exc:
            code = "unreachable"
            log.warning("AI overview failed: %s (the reply was no stream)", code, exc_info=exc)
        except anthropic.APIError as exc:
            code = _code_for(exc)
            log.warning("AI overview failed: %s", code, exc_info=exc)
        except Exception:
            # A reply the SDK could not read, or a mistake of ours: the caller still gets a
            # code and what the response had used, and the traceback is here.
            code = "other"
            log.exception("AI overview failed: %s (an unexpected error)", code)
        raise OverviewFailure(code, *(partial[-1] if partial else (None, False)))

    async def _run(
        self, key: str, request: WriteRequest, on_usage: OnUsage, progress: Progress
    ) -> Written:
        params = self._params(request)
        for _ in range(MAX_RESUMES + 1):
            message = await self._send(key, params, progress)
            if message.stop_reason == "pause_turn":
                # Reported before anything reads the message: nothing below may lose it.
                _report(on_usage, message.model, usage_of(message), False, True)
                _log_search_errors(message)
                # Sent back unchanged, the server takes the turn up where it paused.
                resumed = [*params["messages"], {"role": "assistant", "content": message.content}]
                params = {**params, "messages": resumed}
                continue
            completed = False
            try:
                _log_search_errors(message)
                written = _judge(message, request.facts)
                completed = True
            finally:  # whatever became of the answer, the response was paid for
                used = usage_of(message)
                if completed and not (used.input_tokens or used.output_tokens):
                    log.warning("AI overview: a finished answer reported no usage; not charged")
                # A stream that closed before saying how it stopped never sent its final count.
                _report(on_usage, message.model, used, completed, message.stop_reason is not None)
            return written
        log.warning("AI overview failed: incomplete after %d pauses", MAX_RESUMES + 1)
        raise OverviewFailure("incomplete")


def _report(on_usage: OnUsage, model: str, usage: Usage, completed: bool, exact: bool) -> None:
    """Hand one response's usage to the caller. A callback that fails (it writes to a
    database) must not replace the overview's own outcome or a cancellation, so its error
    is logged here with the numbers it lost."""
    try:
        on_usage(model, usage, completed, exact)
    except Exception:
        log.exception(
            "AI overview: the usage of a response could not be recorded (%s, %s, exact=%s)",
            model,
            usage,
            exact,
        )
