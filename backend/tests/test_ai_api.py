"""`GET /api/ai/models` (#385): the models the owner's key can use, with what they cost."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import anthropic
import pytest
from anthropic.types import ModelInfo

from tests.ai_helpers import REQUEST, model_info, status_error
from tests.test_config_api import owner_client


def test_the_models_the_key_can_use_with_prices(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        client.put("/api/config", json={"anthropic_api_key": "sk-KEY"})
        seen: list[str] = []

        async def lister(key: str) -> list[ModelInfo]:
            seen.append(key)
            return [
                model_info("claude-sonnet-5-6", "Claude Sonnet 5.6"),
                model_info("claude-next-9", "Claude Next 9", search=False),
                model_info("claude-text-1", "Text only", image=False),
                model_info("claude-old-1", "Old", lifecycle="deprecated"),
                model_info("claude-bare-1", "No capabilities listed", capabilities=False),
                # Would refuse the effort setting the writer sends with every photo (#392).
                model_info("claude-plain-2", "No effort setting", effort=False),
                model_info("claude-haiku-4-5-20251001", "Claude Haiku 4.5"),
            ]

        client.app.state.ai_models = lister  # type: ignore[attr-defined]
        got = client.get("/api/ai/models")
        assert got.status_code == 200, got.text
        assert seen == ["sk-KEY"] and "sk-KEY" not in got.text
        assert got.json() == [
            {
                "id": "claude-sonnet-5-6",
                "name": "Claude Sonnet 5.6",
                "web_search": True,
                "input_usd_per_mtok": 2.0,
                "output_usd_per_mtok": 10.0,
            },
            {
                "id": "claude-next-9",
                "name": "Claude Next 9",
                "web_search": False,
                "input_usd_per_mtok": None,
                "output_usd_per_mtok": None,
            },
            {
                "id": "claude-haiku-4-5-20251001",
                "name": "Claude Haiku 4.5",
                "web_search": True,
                "input_usd_per_mtok": 1.0,
                "output_usd_per_mtok": 5.0,
            },
        ]


def test_no_key_a_refused_key_and_an_outage(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        calls: list[str] = []

        async def never(key: str) -> list[ModelInfo]:
            calls.append(key)
            return []

        client.app.state.ai_models = never  # type: ignore[attr-defined]
        none = client.get("/api/ai/models")
        assert (none.status_code, none.json()) == (409, {"detail": "No Claude API key is saved."})
        assert calls == []  # nothing is asked of Anthropic without a key

        client.put("/api/config", json={"anthropic_api_key": "sk-KEY"})
        cases: list[tuple[Exception, int, str]] = [
            (
                status_error(anthropic.AuthenticationError, 401, "authentication_error", "SECRET"),
                409,
                "Anthropic refused the Claude API key.",
            ),
            (
                status_error(anthropic.PermissionDeniedError, 403, "permission_error", "SECRET"),
                409,
                "Anthropic refused the Claude API key.",
            ),
            (
                anthropic.APIConnectionError(request=REQUEST),
                502,
                "The list of models could not be loaded from Anthropic.",
            ),
            (
                status_error(anthropic.InternalServerError, 500, "api_error", "SECRET"),
                502,
                "The list of models could not be loaded from Anthropic.",
            ),
        ]
        for error, status, sentence in cases:

            async def lister(key: str, error: Exception = error) -> list[ModelInfo]:
                raise error

            client.app.state.ai_models = lister  # type: ignore[attr-defined]
            with caplog.at_level(logging.DEBUG):
                got = client.get("/api/ai/models")
            assert (got.status_code, got.json()) == (status, {"detail": sentence})
            assert "SECRET" not in got.text and "sk-KEY" not in caplog.text


def test_a_list_that_cannot_be_read_or_holds_nothing_usable_is_a_502_not_an_empty_picker(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # The SDK builds the entries without validating them, so a reply in another shape (a
    # proxy's page, a changed API) arrives as objects with fields missing.
    odd = model_info("claude-odd-1", "Odd")
    assert odd.capabilities is not None
    object.__delattr__(odd.capabilities, "server_tools")
    no_lifecycle = model_info("claude-odd-2", "No lifecycle")
    object.__delattr__(no_lifecycle, "lifecycle")
    sentence = {"detail": "The list of models could not be loaded from Anthropic."}
    with owner_client(tmp_path, monkeypatch) as client:
        client.put("/api/config", json={"anthropic_api_key": "sk-KEY"})
        results: list[list[ModelInfo] | Exception] = [
            [],
            [model_info("claude-old-1", "Old", lifecycle="deprecated")],
            [model_info("claude-bare-1", "Bare", capabilities=False), no_lifecycle],
            AttributeError("'str' object has no attribute 'data'"),
        ]
        for result in results:

            async def lister(
                key: str, result: list[ModelInfo] | Exception = result
            ) -> list[ModelInfo]:
                if isinstance(result, Exception):
                    raise result
                return result

            client.app.state.ai_models = lister  # type: ignore[attr-defined]
            caplog.clear()
            got = client.get("/api/ai/models")
            assert (got.status_code, got.json()) == (502, sentence)
            assert any(r.name == "app.api.ai" for r in caplog.records)  # the reason is logged

        nameless = model_info("claude-odd-3", "x")
        object.__delattr__(nameless, "display_name")
        no_id = model_info("claude-odd-4", "No id")
        object.__setattr__(no_id, "id", None)

        async def mixed(key: str) -> list[ModelInfo]:
            return [odd, model_info("claude-sonnet-5-6", "Claude Sonnet 5.6"), nameless, no_id]

        client.app.state.ai_models = mixed  # type: ignore[attr-defined]
        got = client.get("/api/ai/models")
        assert got.status_code == 200
        assert [(m["id"], m["web_search"]) for m in got.json()] == [
            ("claude-odd-1", False),
            ("claude-sonnet-5-6", True),
            ("claude-odd-3", True),
        ]
        assert got.json()[2]["name"] == "claude-odd-3"  # an entry without a name goes by its id


def test_the_route_is_the_owners(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        client.cookies.clear()
        assert client.get("/api/ai/models").status_code == 401


def test_the_app_starts_with_the_real_lister(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.ai.writer import list_models

    with owner_client(tmp_path, monkeypatch) as client:
        assert client.app.state.ai_models is list_models  # type: ignore[attr-defined]


def _models_with(client: Any, *models: ModelInfo) -> Any:
    async def lister(key: str) -> list[ModelInfo]:
        return list(models)

    client.app.state.ai_models = lister
    return client.get("/api/ai/models")


def test_the_effort_filter_stands_down_only_when_no_model_speaks_of_effort(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        client.put("/api/config", json={"anthropic_api_key": "sk-KEY"})
        # No model says anything about effort (a reply in another shape): the picker is not
        # emptied over it, and the log says the filter stood down (#392).
        with caplog.at_level(logging.WARNING, logger="app.api.ai"):
            got = _models_with(
                client,
                model_info("claude-sonnet-5-6", "Claude Sonnet 5.6", effort=None),
                model_info("claude-haiku-5-5", "Claude Haiku 5.5", effort=None),
            )
        assert got.status_code == 200, got.text
        assert [m["id"] for m in got.json()] == ["claude-sonnet-5-6", "claude-haiku-5-5"]
        assert "says whether it takes an effort setting" in caplog.text
        # One model that speaks of it is enough for the filter to hold: the silent one is
        # not offered either.
        got = _models_with(
            client,
            model_info("claude-sonnet-5-6", "Claude Sonnet 5.6"),
            model_info("claude-quiet-1", "Says nothing", effort=None),
            model_info("claude-plain-2", "No effort setting", effort=False),
        )
        assert [m["id"] for m in got.json()] == ["claude-sonnet-5-6"]
        # Every model says no: none can be offered, which is the list not loading, never a
        # picker full of models that would refuse each photo.
        got = _models_with(client, model_info("claude-plain-2", "No effort setting", effort=False))
        assert got.status_code == 502


def test_a_model_that_supports_effort_without_listing_levels_is_offered(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        client.put("/api/config", json={"anthropic_api_key": "sk-KEY"})
        odd = model_info("claude-sonnet-5-6", "Claude Sonnet 5.6")
        assert odd.capabilities is not None
        object.__delattr__(odd.capabilities.effort, "medium")
        got = _models_with(client, odd)
        assert [m["id"] for m in got.json()] == ["claude-sonnet-5-6"]
