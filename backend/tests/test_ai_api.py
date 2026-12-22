"""`GET /api/ai/models` (#385): the models the owner's key can use, with what they cost."""

from __future__ import annotations

import logging
from pathlib import Path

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
