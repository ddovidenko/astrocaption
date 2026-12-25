"""The writer (#385): what Claude is asked, what comes back, and a fixed code for every way
it can go wrong. Nothing here reaches Anthropic: the SDK is fed prepared answers."""

from __future__ import annotations

import asyncio
import base64
import dataclasses
import json
import logging
from typing import Any, get_args

import anthropic
import httpx2
import pytest
from anthropic.types import Message

from app.ai import writer
from app.ai.prices import Usage
from app.ai.prompt import TRUSTED_SITES
from app.ai.writer import (
    ACCOUNT_FAILURES,
    FAILURE_SENTENCES,
    ClaudeWriter,
    FailureCode,
    OverviewFailure,
    Written,
    usage_of,
)
from tests.ai_helpers import FIXTURES, REQ, REQUEST, FakeSender, Recorder, message, status_error


def write(sender: Any, request: Any = REQ, recorder: Recorder | None = None, **kw: Any) -> Written:
    return asyncio.run(ClaudeWriter(sender, **kw).write(request, recorder or Recorder()))


def failure(
    sender: Any, request: Any = REQ, recorder: Recorder | None = None, **kw: Any
) -> OverviewFailure:
    with pytest.raises(OverviewFailure) as failed:
        write(sender, request, recorder, **kw)
    return failed.value


def test_the_request_is_what_the_spec_says() -> None:
    send = FakeSender(message("M 45 and Merope."))
    write(send)
    key, params = send.calls[0]
    assert key == "k" and params["model"] == "claude-sonnet-5-6" and params["max_tokens"] == 16000
    assert params["output_config"] == {"effort": "medium"}
    assert not {"thinking", "temperature", "top_p", "top_k", "tool_choice"} & params.keys()
    assert params["tools"] == [
        {
            "type": "web_search_20260318",
            "name": "web_search",
            "max_uses": 4,
            "allowed_domains": list(TRUSTED_SITES),
        }
    ]
    assert len(params["messages"]) == 1 and params["messages"][0]["role"] == "user"
    image, text = params["messages"][0]["content"]
    assert image == {
        "type": "image",
        "source": {
            "type": "base64",
            "media_type": "image/jpeg",
            "data": base64.standard_b64encode(b"\xff\xd8jpeg").decode(),
        },
    }
    assert text["type"] == "text" and text["text"].startswith("Labelled objects (2):")
    assert "web search tool" in params["system"]


def test_search_off_sends_no_tools() -> None:
    send = FakeSender(message("M 45 and Merope."))
    write(send, dataclasses.replace(REQ, web_search=False))
    assert "tools" not in send.calls[0][1]
    assert "web search tool" not in send.calls[0][1]["system"]


def test_a_good_answer_is_parsed_and_charged_once_as_completed() -> None:
    rec = Recorder()
    answer = message(
        "## M 45\n\nMerope is here.",
        citations=[("https://en.wikipedia.org/wiki/Pleiades", "Pleiades")],
        usage=(1000, 200),
        searches=2,
    )
    got = write(FakeSender(answer), recorder=rec)
    assert got.markdown == "## M 45\n\nMerope is here." and got.model == "claude-sonnet-5-6"
    assert got.overview.sources[0].url.endswith("/Pleiades")
    assert rec.calls == [
        ("claude-sonnet-5-6", Usage(input_tokens=1000, output_tokens=200, searches=2), True)
    ]


def test_several_text_blocks_are_one_answer() -> None:
    answer = Message.model_validate(
        {
            **message("x").model_dump(),
            "content": [
                {"type": "thinking", "thinking": "", "signature": "s"},
                {"type": "text", "text": "M 45 is here"},
                {"type": "text", "text": " and Merope too."},
            ],
        }
    )
    got = write(FakeSender(answer))
    assert got.markdown == "M 45 is here and Merope too."


def test_a_paused_turn_is_resumed_with_the_assistant_content_and_each_response_is_charged() -> None:
    paused = message("", stop="pause_turn", usage=(500, 10), searches=1)
    send = FakeSender(paused, message("M 45 and Merope.", usage=(900, 100)))
    rec = Recorder()
    write(send, recorder=rec)
    assert send.calls[1][1]["messages"][1] == {"role": "assistant", "content": paused.content}
    assert len(send.calls[0][1]["messages"]) == 1  # the first request was not changed in place
    assert [c[2] for c in rec.calls] == [False, True] and rec.calls[0][1].searches == 1


def test_six_pauses_give_up() -> None:
    send = FakeSender(*[message("", stop="pause_turn")] * 6)
    rec = Recorder()
    assert failure(send, recorder=rec).code == "incomplete"
    assert len(send.calls) == 6 and [c[2] for c in rec.calls] == [False] * 6


@pytest.mark.parametrize(
    ("final", "code"),
    [
        (message("", stop="refusal"), "refused"),
        (message("M 45 and", stop="max_tokens"), "incomplete"),
        # A stream that ended before its last events: there is text, but no stop reason.
        (message("M 45 and Merope.", stop=None), "incomplete"),
        (message("M 45 and Merope.", stop="tool_use"), "incomplete"),
        (message("   "), "empty"),
        (message(""), "empty"),
        (message("Only about something else entirely."), "incomplete"),
    ],
)
def test_a_bad_final_answer_fails_and_is_still_charged_as_not_completed(
    final: Message, code: str
) -> None:
    rec = Recorder()
    failed = failure(FakeSender(final), recorder=rec)
    assert failed.code == code and not failed.account
    assert [c[2] for c in rec.calls] == [False]


def test_half_the_labels_is_enough_and_case_does_not_matter() -> None:
    write(FakeSender(message("All about merope.")))


def test_no_labels_means_nothing_to_miss() -> None:
    write(FakeSender(message("A field of stars.")), dataclasses.replace(REQ, facts=[]))


@pytest.mark.parametrize(
    ("error", "code", "account"),
    [
        (
            status_error(anthropic.AuthenticationError, 401, "authentication_error", "bad SECRET"),
            "key_refused",
            True,
        ),
        (
            status_error(anthropic.PermissionDeniedError, 403, "permission_error", "no"),
            "key_refused",
            True,
        ),
        (
            status_error(anthropic.NotFoundError, 404, "not_found_error", "model: claude-x"),
            "model_unavailable",
            True,
        ),
        (
            status_error(anthropic.RateLimitError, 429, "rate_limit_error", "slow down"),
            "rate_limited",
            False,
        ),
        (
            status_error(
                anthropic.BadRequestError,
                400,
                "invalid_request_error",
                "Your credit balance is too low to access the Anthropic API.",
            ),
            "no_credits",
            True,
        ),
        (status_error(anthropic.APIStatusError, 402, "billing_error", "pay"), "no_credits", True),
        (
            status_error(
                anthropic.BadRequestError,
                400,
                "invalid_request_error",
                "Web search is not enabled for this organization.",
            ),
            "search_disabled",
            True,
        ),
        (
            # The same sentence under a 403 is still the Console setting, not the key (#392).
            status_error(
                anthropic.PermissionDeniedError,
                403,
                "permission_error",
                "Web search is not enabled for this organization.",
            ),
            "search_disabled",
            True,
        ),
        (
            status_error(anthropic.BadRequestError, 400, "invalid_request_error", "messages: bad"),
            "other",
            False,
        ),
        (status_error(anthropic.InternalServerError, 500, "api_error", "boom"), "other", False),
        (anthropic.APIConnectionError(request=REQUEST), "unreachable", False),
        (anthropic.APITimeoutError(request=REQUEST), "unreachable", False),
    ],
)
def test_errors_map_to_fixed_codes_and_say_nothing_of_theirs(
    error: BaseException, code: str, account: bool, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.DEBUG):
        failed = failure(FakeSender(error), dataclasses.replace(REQ, api_key="sk-KEY"))
    assert (failed.code, failed.account) == (code, account)
    assert failed.sentence == FAILURE_SENTENCES[failed.code] and "SECRET" not in str(failed)
    assert "sk-KEY" not in caplog.text
    assert code in caplog.text  # the failure is logged once, by its code
    assert failed.partial is None


def test_a_timeout_inside_a_request_is_not_the_overall_deadline(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # A socket's own TimeoutError, long before the deadline: the service was out of reach,
    # which is tried again; "timed_out" is the whole overview taking too long (#392).
    with caplog.at_level(logging.WARNING):
        failed = failure(FakeSender(TimeoutError("read timed out"), partial=Usage(input_tokens=5)))
    assert failed.code == "unreachable" and failed.partial == Usage(input_tokens=5)
    assert "a request timed out" in caplog.text and "timed_out" not in caplog.text


def test_a_label_the_owner_wrote_with_asterisks_is_still_found() -> None:
    # "*M 45*" in the answer reads as emphasis, so the prose has the name without them.
    starred = [fact.model_copy(update={"name": f"*{fact.name}*"}) for fact in REQ.facts]
    text = " and ".join(fact.name for fact in starred)
    write(FakeSender(message(f"All about {text}.")), dataclasses.replace(REQ, facts=starred))


def test_a_dropped_connection_keeps_the_usage_its_stream_had_seen() -> None:
    send = FakeSender(
        anthropic.APIConnectionError(request=REQUEST), partial=Usage(input_tokens=700)
    )
    failed = failure(send)
    assert failed.code == "unreachable" and failed.partial == Usage(input_tokens=700)


def test_an_error_that_is_not_the_sdk_s_is_a_failure_that_keeps_the_usage_seen(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Whatever broke, the worker gets a code and the cost; the traceback is in the log.
    failed = failure(FakeSender(ZeroDivisionError(), partial=Usage(input_tokens=700)))
    assert failed.code == "other" and failed.partial == Usage(input_tokens=700)
    assert not failed.partial_exact
    assert any(record.exc_info for record in caplog.records)


def test_no_key_fails_before_anything_is_sent() -> None:
    send = FakeSender()
    for key in (None, "", "  "):
        failed = failure(send, dataclasses.replace(REQ, api_key=key))
        assert failed.code == "no_key" and failed.account
    assert send.calls == []


def test_the_deadline_stops_a_slow_run_and_keeps_what_was_charged() -> None:
    calls: list[int] = []

    async def slow(key: str, params: dict[str, Any], progress: Any) -> Message:
        calls.append(1)
        if len(calls) == 1:
            return message("", stop="pause_turn", usage=(400, 5))
        await asyncio.sleep(30)
        raise AssertionError("unreachable")

    rec = Recorder()
    failed = failure(slow, recorder=rec, deadline_seconds=0.05)
    assert failed.code == "timed_out" and not failed.account
    assert len(rec.calls) == 1 and rec.calls[0][2] is False


def test_a_run_cut_off_by_the_deadline_keeps_the_usage_its_stream_had_seen() -> None:
    async def cut(key: str, params: dict[str, Any], progress: Any) -> Message:
        try:
            await asyncio.sleep(30)
        except asyncio.CancelledError:
            progress(Usage(input_tokens=900, searches=2))
            raise
        raise AssertionError("unreachable")

    failed = failure(cut, deadline_seconds=0.05)
    assert failed.code == "timed_out" and failed.partial == Usage(input_tokens=900, searches=2)


def test_every_code_has_a_sentence_and_the_account_set_is_the_spec_s() -> None:
    assert set(FAILURE_SENTENCES) == set(get_args(FailureCode))
    assert {"no_key", "key_refused", "no_credits", "search_disabled", "model_unavailable"} == (
        ACCOUNT_FAILURES
    )
    assert all(s.endswith(".") and "\n" not in s for s in FAILURE_SENTENCES.values())


def test_usage_of_reads_every_counter_and_copes_with_missing_ones() -> None:
    full = message("x", usage=(10, 20), searches=3, cache=(4, 5))
    assert usage_of(full) == Usage(
        input_tokens=10, cache_write_tokens=4, cache_read_tokens=5, output_tokens=20, searches=3
    )
    assert usage_of(message("x", usage=(1, 2))) == Usage(input_tokens=1, output_tokens=2)


def test_the_real_sdk_path_over_a_mock_transport(monkeypatch: pytest.MonkeyPatch) -> None:
    # sdk_send is the only code that touches the SDK's stream: run it against a canned body.
    body = (FIXTURES / "stream-plain.sse").read_bytes()
    seen: dict[str, Any] = {}

    def handler(request: httpx2.Request) -> httpx2.Response:
        seen["key"] = request.headers["authorization"]  # how this SDK sends an API key
        seen["json"] = json.loads(request.content)
        return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=body)

    monkeypatch.setattr(
        writer,
        "_http_client",
        lambda: anthropic.DefaultAsyncHttpxClient(transport=httpx2.MockTransport(handler)),
    )
    rec = Recorder()
    got = asyncio.run(ClaudeWriter().write(REQ, rec))
    assert got.markdown == "M 45 and Merope."
    assert seen["key"] == "Bearer k" and seen["json"]["stream"] is True
    assert seen["json"]["model"] == "claude-sonnet-5-6" and seen["json"]["max_tokens"] == 16000
    assert rec.calls == [("claude-sonnet-5-6", Usage(input_tokens=12, output_tokens=6), True)]
    assert rec.exact == [True]


def test_the_real_sdk_path_turns_a_401_into_key_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    def handler(request: httpx2.Request) -> httpx2.Response:
        return httpx2.Response(
            401,
            json={"type": "error", "error": {"type": "authentication_error", "message": "no"}},
        )

    monkeypatch.setattr(
        writer,
        "_http_client",
        lambda: anthropic.DefaultAsyncHttpxClient(transport=httpx2.MockTransport(handler)),
    )
    with pytest.raises(OverviewFailure) as failed:
        asyncio.run(ClaudeWriter().write(REQ, Recorder()))
    assert failed.value.code == "key_refused"


@pytest.mark.parametrize(
    "response",
    [
        httpx2.Response(200, headers={"content-type": "text/html"}, content=b"<html>portal</html>"),
        httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=b""),
    ],
)
def test_a_reply_that_is_not_an_event_stream_is_a_failure_not_a_crash(
    monkeypatch: pytest.MonkeyPatch, response: httpx2.Response
) -> None:
    # A proxy's error page or a captive portal answers 200 with something else entirely.
    monkeypatch.setattr(
        writer,
        "_http_client",
        lambda: anthropic.DefaultAsyncHttpxClient(
            transport=httpx2.MockTransport(lambda request: response)
        ),
    )
    rec = Recorder()
    with pytest.raises(OverviewFailure) as failed:
        asyncio.run(ClaudeWriter().write(REQ, rec))
    assert failed.value.code == "unreachable" and rec.calls == []


def test_a_stream_cut_after_its_text_is_not_a_finished_overview(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    whole = (FIXTURES / "stream-plain.sse").read_text()
    cut = whole[: whole.index("event: content_block_stop")].encode()

    def handler(request: httpx2.Request) -> httpx2.Response:
        return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=cut)

    monkeypatch.setattr(
        writer,
        "_http_client",
        lambda: anthropic.DefaultAsyncHttpxClient(transport=httpx2.MockTransport(handler)),
    )
    rec = Recorder()
    with pytest.raises(OverviewFailure) as failed:
        asyncio.run(ClaudeWriter().write(REQ, rec))
    assert failed.value.code == "incomplete"
    assert [c[2] for c in rec.calls] == [False]  # charged for what it reported, not completed
    # ... and what it reported is a floor: the final counts never arrived.
    assert rec.exact == [False]


def test_an_error_event_mid_stream_keeps_the_usage_seen(monkeypatch: pytest.MonkeyPatch) -> None:
    whole = (FIXTURES / "stream-plain.sse").read_text()
    body = whole[: whole.index("event: content_block_start")] + (
        "event: error\n"
        'data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n'
    )

    def handler(request: httpx2.Request) -> httpx2.Response:
        return httpx2.Response(
            200, headers={"content-type": "text/event-stream"}, content=body.encode()
        )

    monkeypatch.setattr(
        writer,
        "_http_client",
        lambda: anthropic.DefaultAsyncHttpxClient(transport=httpx2.MockTransport(handler)),
    )
    with pytest.raises(OverviewFailure) as failed:
        asyncio.run(ClaudeWriter().write(REQ, Recorder()))
    assert failed.value.partial is not None and failed.value.partial.input_tokens == 12
    assert not failed.value.partial_exact


def test_a_cancelled_run_reports_what_it_had_used_and_stays_cancelled() -> None:
    # The worker stopping mid-run: the cancellation must go through, and the response that
    # was under way is still paid for.
    async def forever(key: str, params: dict[str, Any], progress: Any) -> Message:
        try:
            await asyncio.sleep(30)
        except asyncio.CancelledError:
            progress(Usage(input_tokens=900, searches=2))
            raise
        raise AssertionError("unreachable")

    rec = Recorder()

    async def run() -> None:
        task = asyncio.create_task(ClaudeWriter(forever).write(REQ, rec))
        await asyncio.sleep(0.05)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(run())
    assert rec.calls == [("claude-sonnet-5-6", Usage(input_tokens=900, searches=2), False)]
    assert rec.exact == [False]


def test_usage_is_reported_even_if_judging_the_answer_blows_up(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def boom(*args: Any) -> None:
        raise RuntimeError("parser bug")

    monkeypatch.setattr(writer, "_judge", boom)
    rec = Recorder()
    failed = failure(FakeSender(message("M 45 and Merope.")), recorder=rec)
    assert failed.code == "other" and failed.partial is None  # already reported, once
    assert [c[2] for c in rec.calls] == [False] and rec.exact == [True]


def _sdk_over(monkeypatch: pytest.MonkeyPatch, transport: httpx2.AsyncBaseTransport) -> None:
    monkeypatch.setattr(
        writer, "_http_client", lambda: anthropic.DefaultAsyncHttpxClient(transport=transport)
    )


def _stream(body: str) -> httpx2.MockTransport:
    return httpx2.MockTransport(
        lambda request: httpx2.Response(
            200, headers={"content-type": "text/event-stream"}, content=body.encode()
        )
    )


def _raises(*args: Any) -> None:
    raise RuntimeError("database is locked")


def test_a_usage_callback_that_fails_does_not_hide_the_failure(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # The worker's callback writes to SQLite, which can fail; the overview's own outcome
    # must still come through, and the numbers go to the log so they are not lost.
    with pytest.raises(OverviewFailure) as failed:
        asyncio.run(
            ClaudeWriter(FakeSender(message("no", stop="refusal", usage=(321, 7)))).write(
                REQ, _raises
            )
        )
    assert failed.value.code == "refused"
    assert "321" in caplog.text
    got = asyncio.run(ClaudeWriter(FakeSender(message("M 45 and Merope."))).write(REQ, _raises))
    assert got.markdown == "M 45 and Merope."


def test_a_usage_callback_that_fails_does_not_swallow_a_cancellation() -> None:
    async def forever(key: str, params: dict[str, Any], progress: Any) -> Message:
        try:
            await asyncio.sleep(30)
        except asyncio.CancelledError:
            progress(Usage(input_tokens=900))
            raise
        raise AssertionError("unreachable")

    async def run() -> bool:
        task = asyncio.create_task(ClaudeWriter(forever).write(REQ, _raises))
        await asyncio.sleep(0.05)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        return task.cancelled()

    assert asyncio.run(run())


class _SlowToClose(httpx2.AsyncBaseTransport):
    """Serves the whole answer, then takes a second to close."""

    async def handle_async_request(self, request: httpx2.Request) -> httpx2.Response:
        return httpx2.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=(FIXTURES / "stream-plain.sse").read_bytes(),
        )

    async def aclose(self) -> None:
        await asyncio.sleep(1)


def test_an_answer_received_whole_is_charged_in_full_when_the_deadline_hits_the_close(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _sdk_over(monkeypatch, _SlowToClose())
    with pytest.raises(OverviewFailure) as failed:
        asyncio.run(ClaudeWriter(deadline_seconds=0.3).write(REQ, Recorder()))
    assert failed.value.code == "timed_out"
    assert failed.value.partial == Usage(input_tokens=12, output_tokens=6)
    assert failed.value.partial_exact


@pytest.mark.parametrize(
    "tail",
    [
        "event: content_block_delta\ndata: {not json\n\n",
        (
            "event: content_block_delta\n"
            'data: {"type":"content_block_delta","index":5,'
            '"delta":{"type":"text_delta","text":"x"}}\n\n'
        ),
    ],
)
def test_a_garbled_event_mid_stream_is_a_failure_that_keeps_the_usage_seen(
    monkeypatch: pytest.MonkeyPatch, tail: str
) -> None:
    whole = (FIXTURES / "stream-plain.sse").read_text()
    _sdk_over(monkeypatch, _stream(whole[: whole.index("event: content_block_stop")] + tail))
    rec = Recorder()
    with pytest.raises(OverviewFailure) as failed:
        asyncio.run(ClaudeWriter().write(REQ, rec))
    assert failed.value.code == "other" and rec.calls == []
    assert failed.value.partial is not None and failed.value.partial.input_tokens == 12
    assert not failed.value.partial_exact


def test_a_message_that_starts_without_usage_is_a_failure_not_a_crash(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    body = (
        "event: message_start\n"
        'data: {"type":"message_start","message":{"id":"m","type":"message","role":"assistant",'
        '"model":"claude-sonnet-5-6","content":[],"stop_reason":null,"stop_sequence":null}}\n\n'
        "event: message_stop\n"
        'data: {"type":"message_stop"}\n\n'
    )
    _sdk_over(monkeypatch, _stream(body))
    with pytest.raises(OverviewFailure):
        asyncio.run(ClaudeWriter().write(REQ, Recorder()))


def test_a_paused_response_is_exact_and_a_judged_one_too() -> None:
    rec = Recorder()
    write(FakeSender(message("", stop="pause_turn"), message("M 45 and Merope.")), recorder=rec)
    assert rec.exact == [True, True]


def _two(first: str, second: str) -> Any:
    facts = [
        REQ.facts[0].model_copy(update={"name": first}),
        REQ.facts[1].model_copy(update={"name": second}),
    ]
    return dataclasses.replace(REQ, facts=facts)


def test_a_label_written_with_other_spacing_still_counts() -> None:
    # "M45" for "M 45", a non-breaking space, "Sh 2-240" for "Sh2-240".
    req = _two("M 45", "Sh2-240")
    for text in ("M45 only.", "M\u00a045 only.", "Only Sh 2-240, the remnant."):
        assert write(FakeSender(message(text)), req).markdown == text
    assert failure(FakeSender(message("Neither is here.")), req).code == "incomplete"


def test_a_label_is_not_found_inside_other_words() -> None:
    # Without white space "summer open" holds "merope" and "at last" holds "atlas".
    text = "In summer open clusters stand out at last; from 450 light-years, a galactic 4."
    for req in (_two("Merope", "Atlas"), _two("M 45", "IC 4")):
        assert failure(FakeSender(message(text)), req).code == "incomplete"


def test_a_response_without_content_is_a_failure_that_is_still_charged() -> None:
    bare = message("M 45 and Merope.", usage=(12, 6))
    object.__setattr__(bare, "content", None)  # as the SDK builds a reply that carried none
    rec = Recorder()
    assert failure(FakeSender(bare), recorder=rec).code == "other"
    assert [c[1] for c in rec.calls] == [Usage(input_tokens=12, output_tokens=6)]


class _CutThenSlowToClose(_SlowToClose):
    async def handle_async_request(self, request: httpx2.Request) -> httpx2.Response:
        whole = (FIXTURES / "stream-plain.sse").read_text()
        return httpx2.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=whole[: whole.index("event: message_delta")].encode(),
        )


def test_a_cut_stream_is_a_floor_even_when_the_deadline_hits_the_close(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _sdk_over(monkeypatch, _CutThenSlowToClose())
    with pytest.raises(OverviewFailure) as failed:
        asyncio.run(ClaudeWriter(deadline_seconds=0.3).write(REQ, Recorder()))
    assert failed.value.partial is not None and not failed.value.partial_exact


def test_a_connection_lost_before_the_message_keeps_its_cause_for_the_log(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    class Reset(httpx2.AsyncByteStream):
        async def __aiter__(self) -> Any:
            raise httpx2.ReadError("peer reset")
            yield b""

    def reset(request: httpx2.Request) -> httpx2.Response:
        return httpx2.Response(200, headers={"content-type": "text/event-stream"}, stream=Reset())

    _sdk_over(monkeypatch, httpx2.MockTransport(reset))
    with pytest.raises(OverviewFailure) as failed:
        asyncio.run(ClaudeWriter().write(REQ, Recorder()))
    assert failed.value.code == "unreachable"
    logged = [r.exc_info[1] for r in caplog.records if r.name == "app.ai.writer" and r.exc_info]
    assert logged and "peer reset" in repr(getattr(logged[0], "__cause__", None))


@pytest.mark.parametrize(
    ("answer", "expected"),
    [
        (message("M 45 and Merope and", stop="max_tokens", usage=(100, 16000)), "max_tokens"),
        (message("A nice photo of the sky."), "Merope"),
    ],
)
def test_an_incomplete_answer_says_why_in_the_log(
    caplog: pytest.LogCaptureFixture, answer: Message, expected: str
) -> None:
    assert failure(FakeSender(answer)).code == "incomplete"
    assert expected in caplog.text


def test_a_failed_search_inside_a_good_answer_is_logged(
    caplog: pytest.LogCaptureFixture,
) -> None:
    good = message("M 45 and Merope.")
    failed_search = good.model_validate(
        {
            **good.model_dump(),
            "content": [
                {
                    "type": "web_search_tool_result",
                    "tool_use_id": "srvtoolu_1",
                    "content": {
                        "type": "web_search_tool_result_error",
                        "error_code": "unavailable",
                    },
                },
                {"type": "text", "text": "M 45 and Merope."},
            ],
        }
    )
    assert write(FakeSender(failed_search)).overview.sources == []
    assert "unavailable" in caplog.text


def test_a_finished_answer_that_reports_no_usage_is_logged(
    caplog: pytest.LogCaptureFixture,
) -> None:
    write(FakeSender(message("M 45 and Merope.", usage=(0, 0))))
    assert "no usage" in caplog.text


def test_a_request_never_prints_its_key() -> None:
    from app.ai.writer import WriteRequest

    request = WriteRequest(
        api_key="sk-ant-secret",
        model="m",
        web_search=False,
        picture=b"",
        facts=[],
        calibration=None,
    )
    assert "sk-ant-secret" not in repr(request)
