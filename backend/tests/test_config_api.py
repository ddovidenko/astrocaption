from __future__ import annotations

import errno
import io
import json
import logging
import os
from collections.abc import Iterator, Sequence
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import __version__
from app.ai.budget import record
from app.ai.prices import TABLE, Usage
from app.api.config import OBSERVER_UNREAD_CHANGED
from app.api.errors import CONFIG_SAVED_BUT_UNREADABLE, config_write_error, write_failure_message
from app.config import CONFIG_NOT_JSON, CONFIG_UNREADABLE, ConfigError
from app.spa import BODY_MARKER, HEAD_MARKER, TITLE_PLACEHOLDER
from tests.conftest import env_app_client, login

PASSWORD = "config-page-pw1"


@contextmanager
def owner_client(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, **env: str
) -> Iterator[TestClient]:
    """A live-config app that has been set up and signed in."""
    with env_app_client(tmp_path, monkeypatch, **env) as client:
        resp = client.post("/api/setup", json={"password": PASSWORD, "site_title": "Sky"})
        assert resp.status_code == 204, resp.text
        login(client, PASSWORD)
        yield client


def read_config(tmp_path: Path) -> dict[str, object]:
    data: dict[str, object] = json.loads((tmp_path / "data" / "config.json").read_text())
    return data


def test_put_is_partial_and_keeps_the_secrets(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        before = read_config(tmp_path)
        resp = client.put("/api/config", json={"max_upload_mb": 12})
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["max_upload_mb"] == 12 and body["site_title"] == "Sky"
        assert body["nova_api_key_set"] is False and body["locked"] == []
        # The worker's deadline (the default here: no env override), for the Images page to
        # tell a stuck row from a slow one (#80).
        assert body["solve_timeout_seconds"] == 900
        assert body["upload_chunk_mb"] == 16
        after = read_config(tmp_path)
        assert after["password_hash"] == before["password_hash"]
        assert after["session_secret"] == before["session_secret"]
        assert after["max_upload_mb"] == 12 and after["site_title"] == "Sky"
        # Live without a restart: health reflects a title change immediately.
        assert client.put("/api/config", json={"site_title": "New sky"}).status_code == 200
        assert client.get("/api/health").json()["site_title"] == "New sky"


def test_nova_key_set_keep_and_clear(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        assert (
            client.put("/api/config", json={"nova_api_key": "  abc  "}).json()["nova_api_key_set"]
            is True
        )
        assert read_config(tmp_path)["nova_api_key"] == "abc"
        assert (
            client.put("/api/config", json={"site_title": "Still"}).json()["nova_api_key_set"]
            is True
        )
        assert (
            client.put("/api/config", json={"nova_api_key": None}).json()["nova_api_key_set"]
            is False
        )
        assert "nova_api_key" not in read_config(tmp_path)
        assert "abc" not in client.get("/api/config").text


def test_explicit_null_is_rejected_except_for_the_nova_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Only ``nova_api_key: null`` means something; for the other two it was a silent no-op (#47)."""
    with owner_client(tmp_path, monkeypatch) as client:
        for field in ("site_title", "max_upload_mb"):
            resp = client.put("/api/config", json={field: None})
            assert resp.status_code == 422, resp.text
            assert field in resp.json()["detail"] and "null" in resp.json()["detail"]
        assert client.get("/api/config").json()["site_title"] == "Sky"


def test_locked_fields_are_rejected_with_the_variable_name(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch, ASTROCAPTION_SITE_TITLE="Env title") as client:
        body = client.get("/api/config").json()
        assert body["locked"] == ["site_title"]
        assert body["locked_by"] == {"site_title": "ASTROCAPTION_SITE_TITLE"}
        resp = client.put("/api/config", json={"site_title": "Mine", "max_upload_mb": 9})
        assert resp.status_code == 422
        assert resp.json() == {
            "detail": "site_title is set by ASTROCAPTION_SITE_TITLE; unset it to change it here."
        }
        assert "max_upload_mb" not in read_config(tmp_path)  # nothing was written


def test_locked_message_names_the_legacy_key_variable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The message must name the variable that is actually set, not the preferred spelling."""
    with owner_client(tmp_path, monkeypatch, ASTROMETRY_API_KEY="legacy") as client:
        assert client.get("/api/config").json()["locked_by"] == {
            "nova_api_key": "ASTROMETRY_API_KEY"
        }
        resp = client.put("/api/config", json={"nova_api_key": "mine"})
        assert resp.status_code == 422
        assert resp.json() == {
            "detail": "nova_api_key is set by ASTROMETRY_API_KEY; unset it to change it here."
        }
        assert "mine" not in resp.text and "legacy" not in resp.text


def test_locked_message_names_every_locked_field_that_was_touched(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(
        tmp_path, monkeypatch, ASTROCAPTION_SITE_TITLE="Env title", ASTROMETRY_API_KEY="legacy"
    ) as client:
        resp = client.put("/api/config", json={"site_title": "Mine", "nova_api_key": "k"})
        assert resp.status_code == 422
        assert resp.json() == {
            "detail": (
                "nova_api_key (ASTROMETRY_API_KEY), site_title (ASTROCAPTION_SITE_TITLE) "
                "are set by the environment; unset them to change them here."
            )
        }


def test_default_style_is_validated_and_stored_as_overrides(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        bad_font = client.put("/api/config", json={"default_style": {"font_file": "Comic.ttf"}})
        assert bad_font.status_code == 422
        assert bad_font.json() == {"detail": "default_style.font_file is not a bundled font."}
        bad_colour = client.put("/api/config", json={"default_style": {"text_color": "red"}})
        assert bad_colour.status_code == 422 and "red" not in bad_colour.text
        assert "default_style" not in read_config(tmp_path)

        ok = client.put(
            "/api/config",
            json={
                "default_style": {
                    "font_file": "Roboto-Bold.ttf",
                    "text_color": "#ff8800",
                    "halo": None,
                    "max_aliases": 3,
                }
            },
        )
        assert ok.status_code == 200
        assert ok.json()["default_style"] == {
            "font_file": "Roboto-Bold.ttf",
            "text_color": "#ff8800",
            "max_aliases": 3,
        }
        assert read_config(tmp_path)["default_style"] == {
            "font_file": "Roboto-Bold.ttf",
            "text_color": "#ff8800",
            "max_aliases": 3,
        }
        # Sending a style replaces the override set; an empty one removes the key.
        assert client.put("/api/config", json={"default_style": {}}).json()["default_style"] == {}
        assert "default_style" not in read_config(tmp_path)

        too_many = client.put("/api/config", json={"default_style": {"max_aliases": 9}})
        assert too_many.status_code == 422 and "9" not in too_many.text
        assert client.get("/api/config").json()["style_defaults"]["max_aliases"] == 2


def test_put_rejects_unknown_fields_and_needs_a_session(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        assert client.put("/api/config", json={"password": "x"}).status_code == 422
        client.post("/api/logout")
        assert client.put("/api/config", json={"site_title": "Nope"}).status_code == 401


def test_put_refuses_to_touch_a_corrupt_config(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        path = tmp_path / "data" / "config.json"
        good = path.read_text()
        path.write_text("{oops")
        # The session is gone with the hash, so this is a 401 before it can be a 409:
        assert client.put("/api/config", json={"site_title": "X"}).status_code == 401
        path.write_text(good)
        assert client.put("/api/config", json={"site_title": "Back"}).status_code == 200


def test_put_rejects_blank_title_with_the_model_rule(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One rule, in the model: a blank title is a pydantic 422, and the value is not echoed."""
    with owner_client(tmp_path, monkeypatch) as client:
        resp = client.put("/api/config", json={"site_title": "   "})
        assert resp.status_code == 422
        detail = resp.json()["detail"]
        assert isinstance(detail, str)
        assert detail == "site_title: must not be blank"
        assert client.put("/api/config", json={"site_title": "  Padded  "}).status_code == 200
        assert read_config(tmp_path)["site_title"] == "Padded"  # stripped by the model


@pytest.mark.parametrize(
    ("exc", "detail"),
    [
        (
            PermissionError("Read-only file system"),
            write_failure_message("Settings", disk_full=False),
        ),
        (
            OSError(errno.ENOSPC, "no space left on device"),
            write_failure_message("Settings", disk_full=True),
        ),
    ],
    ids=["not-writable", "disk-full"],
)
def test_put_500_names_the_write_failure_without_the_reason(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, exc: OSError, detail: str
) -> None:
    """A full disk is the one write failure the owner can act on, so it gets its own words;
    everything else is neutral, and the reason stays in the server log either way."""
    with owner_client(tmp_path, monkeypatch) as client:

        def _boom(*args: object, **kwargs: object) -> None:
            raise exc

        monkeypatch.setattr("app.api.config.update_config", _boom)
        resp = client.put("/api/config", json={"site_title": "X"})
        assert resp.status_code == 500
        assert resp.json() == {"detail": detail}
        assert str(tmp_path) not in resp.text and "Read-only" not in resp.text


def test_put_500_when_the_file_cannot_be_read_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """A write that lands but leaves an unusable file is not a success."""
    with owner_client(tmp_path, monkeypatch) as client:
        path = tmp_path / "data" / "config.json"

        def _corrupt(*args: object, **kwargs: object) -> None:
            path.write_text("{oops")

        monkeypatch.setattr("app.api.config.update_config", _corrupt)
        with caplog.at_level(logging.ERROR, logger="app.api.config"):
            resp = client.put("/api/config", json={"site_title": "X"})
        assert resp.status_code == 500
        assert resp.json() == {"detail": CONFIG_SAVED_BUT_UNREADABLE}
        assert "unusable immediately after a write" in caplog.text
        assert str(tmp_path) not in resp.text and "Traceback" not in resp.text


def test_put_with_nothing_to_change_never_rewrites_the_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A no-op save must not touch the file that holds the password hash and the secret."""
    with owner_client(tmp_path, monkeypatch) as client:

        def _boom(*args: object, **kwargs: object) -> None:
            raise AssertionError("config.json must not be written for an empty update")

        monkeypatch.setattr("app.api.config.update_config", _boom)
        resp = client.put("/api/config", json={})
        assert resp.status_code == 200 and resp.json()["site_title"] == "Sky"


def test_concurrent_puts_of_different_fields_both_land(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two saves at once: the lock keeps one read-modify-write from losing the other."""
    with owner_client(tmp_path, monkeypatch) as client:

        def put(body: dict[str, object]) -> int:
            code: int = client.put("/api/config", json=body).status_code
            return code

        with ThreadPoolExecutor(max_workers=2) as pool:
            codes = list(pool.map(put, [{"site_title": "Left"}, {"max_upload_mb": 42}]))
        assert codes == [200, 200]
        after = read_config(tmp_path)
        assert after["site_title"] == "Left" and after["max_upload_mb"] == 42
        assert "password_hash" in after and "session_secret" in after


def test_default_style_from_the_file_survives_a_round_trip(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """What GET reports is what a page-shaped PUT may send straight back (fields it cannot
    represent were dropped at load, with a server-log warning)."""
    data_dir = tmp_path / "data"
    data_dir.mkdir()
    (data_dir / "config.json").write_text(
        json.dumps(
            {
                "default_style": {
                    "text_color": "white",
                    "font_size": 600,
                    "halo": "false",
                    "bogus": 1,
                    "marker_color": "#ff8800",
                }
            }
        )
    )
    with owner_client(tmp_path, monkeypatch) as client:
        loaded = client.get("/api/config").json()["default_style"]
        assert loaded == {"halo": False, "marker_color": "#ff8800"}
        resp = client.put("/api/config", json={"site_title": "Fresh", "default_style": loaded})
        assert resp.status_code == 200, resp.text
        assert resp.json()["default_style"] == loaded
        assert read_config(tmp_path)["default_style"] == loaded


def test_422_labels_cannot_forge_a_log_line_or_flood_the_message(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Field names come from the client, so they are sanitised before they are echoed."""
    with owner_client(tmp_path, monkeypatch) as client:
        with caplog.at_level(logging.INFO, logger="app.main"):
            resp = client.put("/api/config", json={"leaked\nWARNING forged": 1})
        assert resp.status_code == 422
        detail = resp.json()["detail"]
        assert "\n" not in detail and "leaked?WARNING forged" in detail
        logged = [r for r in caplog.records if "request validation failed" in r.getMessage()]
        assert len(logged) == 1 and "\n" not in logged[0].getMessage()

        long_resp = client.put("/api/config", json={"x" * 200: 1})
        assert long_resp.status_code == 422
        label = long_resp.json()["detail"].split(":")[0]
        assert label == "x" * 60

        with caplog.at_level(logging.INFO, logger="app.main"):
            flood = client.put("/api/config", json={f"k{i}": 1 for i in range(40)})
        assert flood.status_code == 422
        problems = flood.json()["detail"].split("; ")
        assert len(problems) == 6 and problems[-1] == "and 35 more problems"
        last = [r for r in caplog.records if "request validation failed" in r.getMessage()][-1]
        assert last.getMessage().count("k") == 5  # five labels logged, not forty


def test_put_409_on_config_error(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    with owner_client(tmp_path, monkeypatch) as client:

        def _boom(*args: object, **kwargs: object) -> None:
            raise ConfigError(CONFIG_NOT_JSON)

        monkeypatch.setattr("app.api.config.update_config", _boom)
        resp = client.put("/api/config", json={"site_title": "X"})
        assert resp.status_code == 409
        assert resp.json() == {"detail": CONFIG_NOT_JSON}
        assert str(tmp_path) not in resp.text
        assert "Traceback" not in resp.text


def test_public_gallery_flag_round_trips_through_config_and_health(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        assert client.get("/api/config").json()["public_gallery_enabled"] is True
        assert client.get("/api/health").json()["public_gallery_enabled"] is True
        resp = client.put("/api/config", json={"public_gallery_enabled": False})
        assert resp.status_code == 200, resp.text
        assert resp.json()["public_gallery_enabled"] is False
        assert read_config(tmp_path)["public_gallery_enabled"] is False
        assert client.get("/api/health").json()["public_gallery_enabled"] is False
        # null is "absent" for every field but the key: rejected, not silently kept (#47).
        resp = client.put("/api/config", json={"public_gallery_enabled": None})
        assert resp.status_code == 422, resp.text


def test_public_gallery_flag_pinned_by_the_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch, ASTROCAPTION_PUBLIC_GALLERY="false") as client:
        body = client.get("/api/config").json()
        assert body["public_gallery_enabled"] is False
        assert body["locked_by"] == {"public_gallery_enabled": "ASTROCAPTION_PUBLIC_GALLERY"}
        resp = client.put("/api/config", json={"public_gallery_enabled": True})
        assert resp.status_code == 422
        assert resp.json() == {
            "detail": "public_gallery_enabled is set by ASTROCAPTION_PUBLIC_GALLERY; "
            "unset it to change it here."
        }


def test_an_unreadable_config_is_a_500_and_a_corrupt_one_a_409(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A config.json the server cannot read is its fault; one that is there but says something
    unusable is a state the owner put it in (#47). Health reports both the same way, in the
    sentence; only the status code of a route that cannot proceed tells them apart."""
    if os.geteuid() == 0:
        pytest.skip("root reads a mode-000 file anyway")
    with owner_client(tmp_path, monkeypatch) as client:
        path = tmp_path / "data" / "config.json"
        path.write_text(path.read_text() + "\n")  # a new stamp, so the next read is a real one
        path.chmod(0)
        try:
            assert client.get("/api/health").json()["config_error"] == CONFIG_UNREADABLE
            resp = client.post("/api/setup", json={"password": "hunter2hunter2"})
            assert resp.status_code == 500 and resp.json() == {"detail": CONFIG_UNREADABLE}
        finally:
            path.chmod(0o600)
        path.write_text("{nope")
        assert client.get("/api/health").json()["config_error"] == CONFIG_NOT_JSON
        resp = client.post("/api/setup", json={"password": "hunter2hunter2"})
        assert resp.status_code == 409 and resp.json() == {"detail": CONFIG_NOT_JSON}
        assert str(tmp_path) not in resp.text
    # The write path draws the same line.
    assert config_write_error(ConfigError("x", fault=True), "Settings").status_code == 500
    assert config_write_error(ConfigError("x"), "Settings").status_code == 409


def test_min_label_radius_percent_round_trips_with_its_bounds(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        assert client.get("/api/config").json()["min_label_radius_percent"] == 0.4
        resp = client.put("/api/config", json={"min_label_radius_percent": 0})
        assert resp.status_code == 200, resp.text
        assert resp.json()["min_label_radius_percent"] == 0
        assert read_config(tmp_path)["min_label_radius_percent"] == 0
        resp = client.put("/api/config", json={"min_label_radius_percent": 10.5})
        assert resp.status_code == 422
        assert "min_label_radius_percent" in resp.json()["detail"]
        assert "at most 10" in resp.json()["detail"]
        assert (
            read_config(tmp_path)["min_label_radius_percent"] == 0
        )  # the refused value never landed


def test_min_label_radius_percent_pinned_by_the_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch, ASTROCAPTION_MIN_LABEL_RADIUS_PERCENT="1") as client:
        body = client.get("/api/config").json()
        assert body["min_label_radius_percent"] == 1.0
        assert body["locked"] == ["min_label_radius_percent"]
        resp = client.put("/api/config", json={"min_label_radius_percent": 2})
        assert resp.status_code == 422
        assert "ASTROCAPTION_MIN_LABEL_RADIUS_PERCENT" in resp.json()["detail"]


def test_catalogue_settings_are_reported_saved_and_reject_null(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        body = client.get("/api/config").json()
        assert body["catalogues_show_missing"] is False
        assert body["catalogues_show_completion"] is True
        saved = client.put(
            "/api/config",
            json={"catalogues_show_missing": True, "catalogues_show_completion": False},
        )
        assert saved.status_code == 200, saved.text
        assert saved.json()["catalogues_show_missing"] is True
        assert client.get("/api/config").json()["catalogues_show_completion"] is False
        assert read_config(tmp_path)["catalogues_show_missing"] is True
        assert read_config(tmp_path)["catalogues_show_completion"] is False
        for bad in (None, "yes", 1):
            for key in ("catalogues_show_missing", "catalogues_show_completion"):
                assert client.put("/api/config", json={key: bad}).status_code == 422, (key, bad)


def test_show_version_off_hides_the_version_from_visitors_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#384: the header's version reads `/api/health`, so that is where it is withheld."""
    with owner_client(tmp_path, monkeypatch) as client:
        assert client.get("/api/config").json()["show_version"] is True
        saved = client.put("/api/config", json={"show_version": False})
        assert saved.status_code == 200, saved.text
        assert saved.json()["show_version"] is False
        assert read_config(tmp_path)["show_version"] is False
        # The owner still sees which version runs.
        assert client.get("/api/health").json()["version"] == __version__
        client.cookies.clear()
        health = client.get("/api/health").json()
        assert health["authenticated"] is False
        assert health["version"] is None
        assert __version__ not in client.get("/api/health").text
        assert client.head("/api/health").status_code == 200  # the uptime probe still passes


def test_show_version_on_tells_visitors_and_is_strict(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        for bad in (None, "no", 0):
            assert client.put("/api/config", json={"show_version": bad}).status_code == 422, bad
        client.cookies.clear()
        assert client.get("/api/health").json()["version"] == __version__


def test_plain_zoom_is_reported_saved_and_strict(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        assert client.get("/api/config").json()["public_plain_zoom"] is False
        saved = client.put("/api/config", json={"public_plain_zoom": True})
        assert saved.status_code == 200, saved.text
        assert saved.json()["public_plain_zoom"] is True
        assert read_config(tmp_path)["public_plain_zoom"] is True
        assert client.get("/api/config").json()["public_plain_zoom"] is True
        for wrong in ("yes", 1, None):
            resp = client.put("/api/config", json={"public_plain_zoom": wrong})
            assert resp.status_code == 422, wrong
        assert read_config(tmp_path)["public_plain_zoom"] is True


def test_plain_zoom_set_by_the_environment_cannot_be_changed_here(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch, ASTROCAPTION_PUBLIC_PLAIN_ZOOM="on") as client:
        body = client.get("/api/config").json()
        assert body["public_plain_zoom"] is True
        assert body["locked_by"] == {"public_plain_zoom": "ASTROCAPTION_PUBLIC_PLAIN_ZOOM"}
        resp = client.put("/api/config", json={"public_plain_zoom": False})
        assert resp.status_code == 422
        assert "ASTROCAPTION_PUBLIC_PLAIN_ZOOM" in resp.json()["detail"]


def test_switching_plain_zoom_cuts_or_removes_the_unlabelled_sets(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        worker = client.app.state.tile_worker  # type: ignore[attr-defined]
        calls: list[str] = []

        async def queued() -> int:
            calls.append("cut")
            return 0

        monkeypatch.setattr(worker, "queue_stale", queued)

        async def removed() -> None:
            calls.append("remove")

        monkeypatch.setattr(worker, "remove_plain", removed)

        def put(**body: object) -> None:
            assert client.put("/api/config", json=body).status_code == 200

        put(site_title="Other")  # nothing to do with it
        put(public_plain_zoom=False)  # already off
        assert calls == []
        put(public_plain_zoom=True)
        assert calls == ["cut"]
        put(public_plain_zoom=True, site_title="Again")  # no change of the switch
        assert calls == ["cut"]
        put(public_plain_zoom=False)
        client.get("/api/health")  # a turn of the loop, for the background removal
        assert calls == ["cut", "remove"]


def test_a_save_that_landed_is_reported_as_saved_even_if_queuing_the_cuts_failed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """An error here would tell the owner the switch did not take, while it did."""
    with owner_client(tmp_path, monkeypatch) as client:
        worker = client.app.state.tile_worker  # type: ignore[attr-defined]

        async def locked_database() -> int:
            raise RuntimeError("database is locked")

        monkeypatch.setattr(worker, "queue_stale", locked_database)
        with caplog.at_level(logging.ERROR, logger="app.api.config"):
            resp = client.put("/api/config", json={"public_plain_zoom": True})
        assert resp.status_code == 200, resp.text
        assert resp.json()["public_plain_zoom"] is True
        assert read_config(tmp_path)["public_plain_zoom"] is True
        assert "tiles: could not queue the unlabelled sets" in caplog.text


NEEDS_TEXT = "Enter the watermark text before switching the watermark on."


def test_watermark_settings_are_reported_and_saved(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        body = client.get("/api/config").json()
        assert (body["watermark_enabled"], body["watermark_text"], body["watermark_corner"]) == (
            False,
            "",
            "bottom-right",
        )
        saved = client.put(
            "/api/config",
            json={
                "watermark_text": "  sky.example.test  ",
                "watermark_enabled": True,
                "watermark_corner": "top-right",
            },
        )
        assert saved.status_code == 200, saved.text
        assert saved.json()["watermark_text"] == "sky.example.test"
        assert saved.json()["watermark_enabled"] is True
        on_disk = read_config(tmp_path)
        assert on_disk["watermark_text"] == "sky.example.test"
        assert on_disk["watermark_corner"] == "top-right"


def test_the_watermark_cannot_be_on_without_a_text(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        resp = client.put("/api/config", json={"watermark_enabled": True})
        assert resp.status_code == 422 and resp.json() == {"detail": NEEDS_TEXT}
        resp = client.put("/api/config", json={"watermark_enabled": True, "watermark_text": "  "})
        assert resp.status_code == 422 and resp.json() == {"detail": NEEDS_TEXT}
        assert "watermark_enabled" not in read_config(tmp_path)  # nothing was written
        ok = client.put("/api/config", json={"watermark_enabled": True, "watermark_text": "sky"})
        assert ok.status_code == 200
        # Taking the text away while it is on is the same refusal; switching off is not.
        resp = client.put("/api/config", json={"watermark_text": ""})
        assert resp.status_code == 422 and resp.json() == {"detail": NEEDS_TEXT}
        assert read_config(tmp_path)["watermark_text"] == "sky"
        both = client.put("/api/config", json={"watermark_text": "", "watermark_enabled": False})
        assert both.status_code == 200 and both.json()["watermark_enabled"] is False


def test_a_save_is_checked_against_the_settings_as_they_stand_under_the_lock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#343: a save that waited for the lock behind another is checked against what that one
    left, not against what it saw on arrival. The stale snapshot stands in for the wait."""
    from app.api.deps import get_settings

    with owner_client(tmp_path, monkeypatch) as client:
        assert client.put("/api/config", json={"watermark_text": "sky"}).status_code == 200
        stale = client.app.state.settings_source.current()  # type: ignore[attr-defined]
        assert client.put("/api/config", json={"watermark_text": ""}).status_code == 200
        client.app.dependency_overrides[get_settings] = lambda: stale  # type: ignore[attr-defined]
        try:
            resp = client.put("/api/config", json={"watermark_enabled": True})
        finally:
            client.app.dependency_overrides.pop(get_settings)  # type: ignore[attr-defined]
        assert resp.status_code == 422 and resp.json() == {"detail": NEEDS_TEXT}
        assert "watermark_enabled" not in read_config(tmp_path)  # nothing was written


def test_watermark_values_are_validated_without_echoing_them(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        for body in (
            {"watermark_text": "y" * 81},
            {"watermark_text": "two\nlines"},
            {"watermark_text": "tab\there"},
            {"watermark_text": 7},
            {"watermark_text": None},
            {"watermark_corner": "middle"},
            {"watermark_enabled": "yes"},
        ):
            resp = client.put("/api/config", json=body)
            assert resp.status_code == 422, body
            assert "yyyy" not in resp.text and "two" not in resp.text and "middle" not in resp.text
        assert client.put("/api/config", json={"watermark_text": "y" * 80}).status_code == 200


def test_a_changed_watermark_remakes_the_copies_and_switching_off_removes_them(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        worker = client.app.state.tile_worker  # type: ignore[attr-defined]
        calls: list[str] = []

        async def queued() -> int:
            calls.append("remake")
            return 0

        monkeypatch.setattr(worker, "queue_stale", queued)
        monkeypatch.setattr(worker, "remove_public_soon", lambda: calls.append("remove"))

        def put(**body: object) -> None:
            resp = client.put("/api/config", json=body)
            assert resp.status_code == 200, resp.text

        put(watermark_text="sky")  # a text alone is no watermark yet
        put(watermark_corner="top-left")
        assert calls == []
        put(watermark_enabled=True)
        assert calls == ["remake"]
        put(site_title="Other")  # nothing to do with it
        put(watermark_text="sky")  # the same text
        assert calls == ["remake"]
        put(watermark_text="other sky")
        put(watermark_corner="bottom-left")
        assert calls == ["remake"] * 3
        put(watermark_enabled=False)
        # Clean files at once; the stamped ones go, and the tiles are cut again without it.
        assert calls == ["remake"] * 3 + ["remove", "remake"]


def test_the_watermark_sample_is_the_owners_and_writes_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        before = sorted(p.relative_to(tmp_path).as_posix() for p in tmp_path.rglob("*"))
        ok = client.post(
            "/api/config/watermark-sample", json={"text": "sky.example", "corner": "top-left"}
        )
        assert ok.status_code == 200 and ok.headers["content-type"] == "image/jpeg"
        assert ok.headers["cache-control"] == "no-store"
        with Image.open(io.BytesIO(ok.content)) as sample:
            assert sample.width >= 600 and sample.height >= 300
        other = client.post(
            "/api/config/watermark-sample", json={"text": "sky.example", "corner": "bottom-right"}
        )
        assert other.content != ok.content
        for bad in (
            {"text": "y" * 81, "corner": "top-left"},
            {"text": "   ", "corner": "top-left"},
            {"text": "a\nb", "corner": "top-left"},
            {"text": "sky", "corner": "middle"},
            {"text": "sky"},
        ):
            assert client.post("/api/config/watermark-sample", json=bad).status_code == 422, bad
        assert sorted(p.relative_to(tmp_path).as_posix() for p in tmp_path.rglob("*")) == before
        client.post("/api/logout")
        refused = client.post(
            "/api/config/watermark-sample", json={"text": "sky", "corner": "top-left"}
        )
        assert refused.status_code == 401


def test_a_text_that_cannot_be_drawn_is_refused_at_the_door(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    refusal = {"detail": "The watermark text has nothing that can be drawn. Nothing was changed."}
    with owner_client(tmp_path, monkeypatch) as client:
        resp = client.put(
            "/api/config", json={"watermark_text": "\ufe0f", "watermark_enabled": True}
        )
        assert resp.status_code == 422 and resp.json() == refusal
        assert "watermark_enabled" not in read_config(tmp_path)
        sample = client.post(
            "/api/config/watermark-sample", json={"text": "\ufe0f", "corner": "top-left"}
        )
        assert sample.status_code == 422 and sample.json() == refusal
        # A name with a no-break space is a name.
        ok = client.put(
            "/api/config", json={"watermark_text": "D.\u00a0Sky", "watermark_enabled": True}
        )
        assert ok.status_code == 200, ok.text


def test_a_hand_broken_watermark_does_not_block_other_settings(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        path = tmp_path / "data" / "config.json"
        cfg = json.loads(path.read_text())
        cfg["watermark_enabled"] = True  # with no text: a state only a hand edit reaches
        path.write_text(json.dumps(cfg))
        assert client.get("/api/config").json()["watermark_enabled"] is True
        assert client.put("/api/config", json={"site_title": "Still mine"}).status_code == 200
        assert client.put("/api/config", json={"watermark_corner": "top-left"}).status_code == 200
        off = client.put("/api/config", json={"watermark_enabled": False})
        assert off.status_code == 200 and off.json()["watermark_enabled"] is False


def test_the_watermark_font_is_reported_saved_and_must_be_bundled(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        assert client.get("/api/config").json()["watermark_font"] == "Inter-Regular.ttf"
        saved = client.put("/api/config", json={"watermark_font": "Ubuntu-Bold.ttf"})
        assert saved.status_code == 200, saved.text
        assert saved.json()["watermark_font"] == "Ubuntu-Bold.ttf"
        assert read_config(tmp_path)["watermark_font"] == "Ubuntu-Bold.ttf"
        for bad in ("Gone-Regular.ttf", "../Inter-Regular.ttf", "", "x" * 101):
            resp = client.put("/api/config", json={"watermark_font": bad})
            assert resp.status_code == 422, bad
        assert read_config(tmp_path)["watermark_font"] == "Ubuntu-Bold.ttf"
        gone = client.put("/api/config", json={"watermark_font": "Gone-Regular.ttf"})
        assert gone.json() == {"detail": "watermark_font is not a bundled font."}


def test_the_watermark_sample_is_set_in_the_font_asked_for(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        mark = {"text": "sky.example", "corner": "top-left"}
        default = client.post("/api/config/watermark-sample", json=mark)
        inter = client.post(
            "/api/config/watermark-sample", json={**mark, "font": "Inter-Regular.ttf"}
        )
        serif = client.post(
            "/api/config/watermark-sample", json={**mark, "font": "SourceSerif4-Bold.ttf"}
        )
        assert default.status_code == inter.status_code == serif.status_code == 200
        assert default.content == inter.content != serif.content
        gone = client.post(
            "/api/config/watermark-sample", json={**mark, "font": "Gone-Regular.ttf"}
        )
        assert gone.status_code == 422
        assert gone.json() == {"detail": "watermark_font is not a bundled font."}


# AI overview settings (#385)


def test_ai_settings_are_reported_saved_and_strict(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        body = client.get("/api/config").json()
        assert body["anthropic_api_key_set"] is False and body["ai_overview_enabled"] is False
        assert body["ai_overview_model"] == "claude-sonnet-5-6"
        assert body["ai_overview_web_search"] is True
        assert body["ai_overview_signed_in_only"] is False
        assert body["ai_overview_monthly_budget_usd"] == 5
        assert body["ai_prices_as_of"] == TABLE.as_of
        assert body["ai_usage"] == {
            "month_spend_usd": 0,
            "overviews_this_month": 0,
            "average_usd": None,
        }
        saved = client.put(
            "/api/config",
            json={
                "ai_overview_enabled": True,
                "ai_overview_model": " claude-opus-5-6 ",
                "ai_overview_web_search": False,
                "ai_overview_signed_in_only": True,
                "ai_overview_monthly_budget_usd": 12.5,
            },
        )
        assert saved.status_code == 200, saved.text
        assert saved.json()["ai_overview_model"] == "claude-opus-5-6"
        assert saved.json()["ai_overview_enabled"] is True
        assert saved.json()["ai_overview_web_search"] is False
        assert saved.json()["ai_overview_signed_in_only"] is True
        on_disk = read_config(tmp_path)
        assert on_disk["ai_overview_monthly_budget_usd"] == 12.5
        assert on_disk["ai_overview_model"] == "claude-opus-5-6"
        assert (
            client.put("/api/config", json={"ai_overview_monthly_budget_usd": 0}).json()[
                "ai_overview_monthly_budget_usd"
            ]
            == 0
        )
        for bad in (
            {"ai_overview_enabled": "yes"},
            {"ai_overview_enabled": None},
            {"ai_overview_web_search": 1},
            {"ai_overview_signed_in_only": None},
            {"ai_overview_model": "has space"},
            {"ai_overview_model": ""},
            {"ai_overview_model": None},
            {"ai_overview_model": "x" * 101},
            {"ai_overview_monthly_budget_usd": -1},
            {"ai_overview_monthly_budget_usd": 1001},
            {"ai_overview_monthly_budget_usd": None},
            {"ai_overview_monthly_budget_usd": "five"},
        ):
            assert client.put("/api/config", json=bad).status_code == 422, bad
        assert read_config(tmp_path)["ai_overview_model"] == "claude-opus-5-6"  # nothing changed


def test_the_claude_key_is_write_only_and_a_blank_clears_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        with caplog.at_level(logging.DEBUG):
            saved = client.put("/api/config", json={"anthropic_api_key": "  sk-ant-SECRET  "})
            fetched = client.get("/api/config")
        assert saved.status_code == 200 and saved.json()["anthropic_api_key_set"] is True
        assert read_config(tmp_path)["anthropic_api_key"] == "sk-ant-SECRET"
        assert "SECRET" not in saved.text and "SECRET" not in fetched.text
        assert "anthropic_api_key" not in saved.json()
        assert "SECRET" not in caplog.text
        blank = client.put("/api/config", json={"anthropic_api_key": "   "})
        assert blank.json()["anthropic_api_key_set"] is False
        assert "anthropic_api_key" not in read_config(tmp_path)
        client.put("/api/config", json={"anthropic_api_key": "k"})
        cleared = client.put("/api/config", json={"anthropic_api_key": None})
        assert cleared.json()["anthropic_api_key_set"] is False
        # Another field's save leaves the key alone.
        client.put("/api/config", json={"anthropic_api_key": "k2"})
        client.put("/api/config", json={"ai_overview_enabled": True})
        assert read_config(tmp_path)["anthropic_api_key"] == "k2"


def test_an_env_claude_key_is_locked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    with owner_client(tmp_path, monkeypatch, ANTHROPIC_API_KEY="env-SECRET") as client:
        body = client.get("/api/config").json()
        assert body["anthropic_api_key_set"] is True and "anthropic_api_key" in body["locked"]
        assert body["locked_by"]["anthropic_api_key"] == "ANTHROPIC_API_KEY"
        with caplog.at_level(logging.DEBUG):
            refused = client.put("/api/config", json={"anthropic_api_key": "other-SECRET"})
        assert refused.status_code == 422
        assert "SECRET" not in refused.text and "SECRET" not in caplog.text
        assert "anthropic_api_key" not in read_config(tmp_path)


def test_the_months_ai_usage_is_reported(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        usage = Usage(input_tokens=137_619, output_tokens=3_464, searches=4)
        record(
            client.app.state.db,  # type: ignore[attr-defined]
            image_id=None,
            model="claude-sonnet-5-6",
            usage=usage,
            completed=True,
            now=datetime.now(UTC),
        )
        assert client.get("/api/config").json()["ai_usage"] == {
            "month_spend_usd": 0.3499,
            "overviews_this_month": 1,
            "average_usd": 0.3499,
        }


def test_the_public_routes_say_nothing_about_ai(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        client.put("/api/config", json={"anthropic_api_key": "k", "ai_overview_enabled": True})
        client.cookies.clear()
        health = client.get("/api/health").text
        assert "ai_" not in health and "anthropic" not in health
        assert client.get("/api/config").status_code == 401


def test_the_watermark_size_and_opacity_are_reported_saved_and_bounded(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        got = client.get("/api/config").json()
        assert (got["watermark_size"], got["watermark_opacity"]) == ("medium", 70)
        saved = client.put("/api/config", json={"watermark_size": "large", "watermark_opacity": 45})
        assert saved.status_code == 200, saved.text
        assert (saved.json()["watermark_size"], saved.json()["watermark_opacity"]) == ("large", 45)
        on_disk = read_config(tmp_path)
        assert (on_disk["watermark_size"], on_disk["watermark_opacity"]) == ("large", 45)
        for bad in (
            {"watermark_size": "huge"},
            {"watermark_size": None},
            {"watermark_opacity": 29},
            {"watermark_opacity": 101},
            {"watermark_opacity": 70.5},
            {"watermark_opacity": "70"},
            {"watermark_opacity": True},
            {"watermark_opacity": None},
        ):
            assert client.put("/api/config", json=bad).status_code == 422, bad
        on_disk = read_config(tmp_path)
        assert (on_disk["watermark_size"], on_disk["watermark_opacity"]) == ("large", 45)


def test_the_watermark_sample_shows_the_size_and_the_opacity_asked_for(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        mark = {"text": "sky.example", "corner": "top-left"}
        default = client.post("/api/config/watermark-sample", json=mark)
        spelled = client.post(
            "/api/config/watermark-sample", json={**mark, "size": "medium", "opacity": 70}
        )
        large = client.post("/api/config/watermark-sample", json={**mark, "size": "large"})
        faint = client.post("/api/config/watermark-sample", json={**mark, "opacity": 30})
        assert {r.status_code for r in (default, spelled, large, faint)} == {200}
        assert default.content == spelled.content
        assert len({default.content, large.content, faint.content}) == 3
        for bad in ({"size": "huge"}, {"opacity": 10}, {"opacity": 70.5}):
            resp = client.post("/api/config/watermark-sample", json={**mark, **bad})
            assert resp.status_code == 422, bad


# The observing site and its rule (#444).


def _site(**over: object) -> dict[str, object]:
    return {
        "id": "home",
        "name": "Home",
        "latitude": 30.27,
        "longitude": -97.74,
        "time_zone": None,
        "public_coordinates": False,
    } | over


NAMIBIA = _site(
    id="namibia", name="Namibia", latitude=-23.24, longitude=16.36, time_zone="Africa/Windhoek"
)
DARK = _site(id="dark-site", name="Dark site", latitude=0.0, longitude=0.0)
NEEDS_DEFAULT = "Choose a default site from the list."


def _put_sites(client: Any, sites: Sequence[object], default: object = ..., **more: object) -> Any:
    body: dict[str, object] = {"observer_sites": sites} | more
    if default is not ...:
        body["observer_default_site"] = default
    return client.put("/api/config", json=body)


def test_observer_sites_are_reported_saved_replaced_and_cleared(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        body = client.get("/api/config").json()
        assert (body["observer_sites"], body["observer_default_site"]) == ([], None)
        assert (body["observer_min_altitude"], body["observer_min_minutes"]) == (30, 30)
        assert "observer_latitude" not in body and "observer_longitude" not in body
        saved = _put_sites(
            client, [_site(name="  Home "), NAMIBIA, DARK], "namibia", observer_min_altitude=70
        )
        assert saved.status_code == 200, saved.text
        assert saved.json()["observer_sites"] == [_site(), NAMIBIA, DARK]  # in order, trimmed
        assert saved.json()["observer_default_site"] == "namibia"
        assert read_config(tmp_path)["observer_sites"] == [_site(), NAMIBIA, DARK]
        assert read_config(tmp_path)["observer_default_site"] == "namibia"
        assert read_config(tmp_path)["observer_min_altitude"] == 70
        # The list is replaced whole; the default still names one of what is left.
        fewer = _put_sites(client, [NAMIBIA, _site()])
        assert fewer.status_code == 200, fewer.text
        assert [site["id"] for site in fewer.json()["observer_sites"]] == ["namibia", "home"]
        assert fewer.json()["observer_default_site"] == "namibia"
        # The default alone, among the stored sites.
        moved = client.put("/api/config", json={"observer_default_site": "home"})
        assert moved.status_code == 200, moved.text
        assert read_config(tmp_path)["observer_default_site"] == "home"
        # The rule alone, with sites or without.
        assert client.put("/api/config", json={"observer_min_minutes": 45}).status_code == 200
        cleared = _put_sites(client, [], None)
        assert cleared.status_code == 200, cleared.text
        assert (cleared.json()["observer_sites"], cleared.json()["observer_default_site"]) == (
            [],
            None,
        )
        assert "observer_sites" not in read_config(tmp_path)
        assert "observer_default_site" not in read_config(tmp_path)
        assert read_config(tmp_path)["observer_min_minutes"] == 45
        assert client.put("/api/config", json={"observer_min_altitude": 20}).status_code == 200


def _as_before_the_list(client: TestClient, tmp_path: Path) -> None:
    """Put the settings file back to how one from before #451 holds a site, and have the app
    read it."""
    path = tmp_path / "data" / "config.json"
    stored = {k: v for k, v in read_config(tmp_path).items() if not k.startswith("observer_")}
    path.write_text(json.dumps(stored | {"observer_latitude": 47.1, "observer_longitude": 8.5}))
    client.app.state.settings_source.reload()  # type: ignore[attr-defined]


def test_sites_the_file_holds_unread_are_counted_until_a_save_of_the_sites(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#488: a hand-edited entry the server cannot read is counted, never shown; the count
    stays through a save of anything else and goes with the save that replaces the list."""
    with owner_client(tmp_path, monkeypatch) as client:
        assert client.get("/api/config").json()["observer_sites_unread"] == 0
        path = tmp_path / "data" / "config.json"
        bad = _site(id="alps", name="SECRET", latitude="47.1")
        path.write_text(json.dumps(read_config(tmp_path) | {"observer_sites": [_site(), bad]}))
        client.app.state.settings_source.reload()  # type: ignore[attr-defined]
        got = client.get("/api/config")
        assert got.json()["observer_sites"] == [_site()]
        assert got.json()["observer_sites_unread"] == 1
        assert "SECRET" not in got.text and "47.1" not in got.text
        other = client.put("/api/config", json={"observer_min_minutes": 45})
        assert other.json()["observer_sites_unread"] == 1
        assert read_config(tmp_path)["observer_sites"] == [_site(), bad]  # still in the file
        # A save of the sites from a page that never showed the count, or showed another,
        # is refused in plain words and the file left alone.
        for seen in ({}, {"observer_sites_unread": 0}, {"observer_sites_unread": 2}):
            refused = _put_sites(client, [_site(), NAMIBIA], "home", **seen)
            assert refused.status_code == 409, refused.text
            assert refused.json()["detail"] == OBSERVER_UNREAD_CHANGED
        assert read_config(tmp_path)["observer_sites"] == [_site(), bad]
        # The default alone removes nothing, so it is not asked for the count.
        assert client.put("/api/config", json={"observer_default_site": "home"}).status_code == 200
        saved = _put_sites(client, [_site(), NAMIBIA], "home", observer_sites_unread=1)
        assert saved.status_code == 200, saved.text
        assert saved.json()["observer_sites_unread"] == 0
        assert read_config(tmp_path)["observer_sites"] == [_site(), NAMIBIA]
        # A count sent when the file holds nothing unread is a page behind the file too.
        assert _put_sites(client, [_site()], "home", observer_sites_unread=1).status_code == 409


@pytest.mark.parametrize(
    "written",
    [
        {"observer_sites": {"id": "home"}},  # not a list
        {"observer_latitude": 47.1},  # half an old site
        {"observer_sites": [], "observer_latitude": 47.1, "observer_longitude": 8.5},
    ],
)
def test_the_unread_count_clears_with_a_save_whatever_was_unread(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, written: dict[str, object]
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        path = tmp_path / "data" / "config.json"
        path.write_text(json.dumps(read_config(tmp_path) | written))
        client.app.state.settings_source.reload()  # type: ignore[attr-defined]
        body = client.get("/api/config").json()
        assert (body["observer_sites"], body["observer_sites_unread"]) == ([], 1)
        saved = _put_sites(client, [_site()], "home", observer_sites_unread=1)
        assert saved.status_code == 200, saved.text
        assert saved.json()["observer_sites_unread"] == 0
        stored = read_config(tmp_path)
        assert stored["observer_sites"] == [_site()]
        assert "observer_latitude" not in stored and "observer_longitude" not in stored


def test_an_old_site_is_reported_as_home_and_the_first_save_rewrites_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        _as_before_the_list(client, tmp_path)
        body = client.get("/api/config").json()
        home = _site(latitude=47.1, longitude=8.5)
        assert (body["observer_sites"], body["observer_default_site"]) == ([home], "home")
        # Another setting saved: the old keys stay as they are.
        assert client.put("/api/config", json={"observer_min_minutes": 45}).status_code == 200
        assert read_config(tmp_path)["observer_latitude"] == 47.1
        assert "observer_sites" not in read_config(tmp_path)
        resp = _put_sites(client, [home, NAMIBIA], "home")
        assert resp.status_code == 200, resp.text
        stored = read_config(tmp_path)
        assert stored["observer_sites"] == [home, NAMIBIA]
        assert stored["observer_default_site"] == "home"
        assert "observer_latitude" not in stored and "observer_longitude" not in stored
        # Removing the one old site is a save of the sites too: the old keys go with it.
        _as_before_the_list(client, tmp_path)
        assert _put_sites(client, []).status_code == 200
        stored = read_config(tmp_path)
        assert "observer_latitude" not in stored and "observer_sites" not in stored
        assert client.get("/api/config").json()["observer_sites"] == []
        # The default alone over an old file: Home is the only site it can name, and the
        # file is left as it was (nothing about the sites changed).
        _as_before_the_list(client, tmp_path)
        assert client.put("/api/config", json={"observer_default_site": "home"}).status_code == 200
        assert client.get("/api/config").json()["observer_default_site"] == "home"


@pytest.mark.parametrize(
    "body",
    [
        {"observer_sites": [NAMIBIA]},  # none sent, none stored
        {"observer_sites": [NAMIBIA], "observer_default_site": None},
        {"observer_sites": [NAMIBIA], "observer_default_site": "home"},
        {"observer_default_site": "namibia"},  # alone, naming nothing stored
    ],
)
def test_the_default_must_name_a_site(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, body: dict[str, object]
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        before = read_config(tmp_path)
        resp = client.put("/api/config", json=body)
        assert resp.status_code == 422, resp.text
        assert resp.json() == {"detail": NEEDS_DEFAULT}
        assert read_config(tmp_path) == before


def test_a_save_of_the_default_that_changes_nothing_writes_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The file that holds the secrets is never rewritten for nothing."""
    path = tmp_path / "data" / "config.json"
    with owner_client(tmp_path, monkeypatch) as client:
        written = path.stat().st_mtime_ns, path.stat().st_ino
        assert client.put("/api/config", json={"observer_default_site": None}).status_code == 200
        assert (path.stat().st_mtime_ns, path.stat().st_ino) == written
        assert _put_sites(client, [_site(), NAMIBIA], "namibia").status_code == 200
        written = path.stat().st_mtime_ns, path.stat().st_ino
        again = client.put("/api/config", json={"observer_default_site": "namibia"})
        assert again.status_code == 200 and again.json()["observer_default_site"] == "namibia"
        assert (path.stat().st_mtime_ns, path.stat().st_ino) == written


SECRET = _site(id="secret-b", name="Xyzzy Ridge", latitude=47.1234, longitude=8.5678)


@pytest.mark.parametrize(
    ("second", "says"),
    [
        (SECRET | {"latitude": 91.2345}, "Site 2 latitude: "),
        (SECRET | {"longitude": -181.5678}, "Site 2 longitude: "),
        (SECRET | {"latitude": "47.1234"}, "Site 2 latitude: "),
        (SECRET | {"longitude": True}, "Site 2 longitude: "),
        ({k: v for k, v in SECRET.items() if k != "longitude"}, "Site 2 longitude: "),
        (SECRET | {"latitude": None}, "Site 2 latitude: "),
        (SECRET | {"name": "   "}, "Site 2 name: "),
        (SECRET | {"name": "Xyzzy " * 7}, "Site 2 name: "),
        (SECRET | {"name": "Xyzzy\nRidge"}, "Site 2 name: "),
        (SECRET | {"id": "Xyzzy Ridge"}, "Site 2 id: "),
        (SECRET | {"id": "x" * 33}, "Site 2 id: "),
        (SECRET | {"time_zone": "Xyzzy Ridge"}, "Site 2 time_zone: "),
        (SECRET | {"time_zone": 7}, "Site 2 time_zone: "),
        (SECRET | {"elevation": 1234.5678}, "Site 2 elevation: "),
        (SECRET | {"name": "hOME"}, "Site 2: another site already has this name."),
        (SECRET | {"id": "home"}, "Site 2: another site already has this id."),
    ],
)
def test_site_values_are_checked_without_echoing_them(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, second: dict[str, object], says: str
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        before = read_config(tmp_path)
        resp = _put_sites(client, [_site(), second], "home")
        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"].startswith(says), resp.text
        for value in ("Xyzzy", "47.1234", "8.5678", "91.2345", "181.5678", "1234.5678"):
            assert value not in resp.text, f"echoes {value}"
        assert "Traceback" not in resp.text
        assert read_config(tmp_path) == before


def test_at_most_twenty_sites(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        many = [_site(id=f"s{n}", name=f"Site {n}") for n in range(21)]
        resp = _put_sites(client, many, "s0")
        assert resp.status_code == 422, resp.text
        assert resp.json() == {"detail": "At most 20 sites can be saved."}
        assert "observer_sites" not in read_config(tmp_path)
        assert _put_sites(client, many[:20], "s0").status_code == 200


def test_a_zone_the_server_does_not_know_is_accepted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        sites = [_site(time_zone="Asia/Calcutta"), NAMIBIA | {"time_zone": "Etc/GMT+12"}]
        resp = _put_sites(client, sites, "home")
        assert resp.status_code == 200, resp.text
        stored: Any = read_config(tmp_path)["observer_sites"]
        assert [site["time_zone"] for site in stored] == ["Asia/Calcutta", "Etc/GMT+12"]


def test_the_sites_are_checked_against_the_settings_as_they_stand_under_the_lock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#343 for the sites (#451): a default that named a site when this save arrived, and no
    longer does once the save ahead of it has removed that site, is refused. The stale
    snapshot stands in for the wait."""
    from app.api.deps import get_settings

    with owner_client(tmp_path, monkeypatch) as client:
        assert _put_sites(client, [_site(), NAMIBIA], "namibia").status_code == 200
        stale = client.app.state.settings_source.current()  # type: ignore[attr-defined]
        assert _put_sites(client, [_site()], "home").status_code == 200
        client.app.dependency_overrides[get_settings] = lambda: stale  # type: ignore[attr-defined]
        try:
            resp = client.put("/api/config", json={"observer_default_site": "namibia"})
        finally:
            client.app.dependency_overrides.pop(get_settings)  # type: ignore[attr-defined]
        assert resp.status_code == 422 and resp.json() == {"detail": NEEDS_DEFAULT}
        assert read_config(tmp_path)["observer_default_site"] == "home"  # nothing was written


def test_the_old_coordinate_fields_are_no_longer_accepted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        before = read_config(tmp_path)
        resp = client.put(
            "/api/config", json={"observer_latitude": 47.1234, "observer_longitude": 8.5678}
        )
        assert resp.status_code == 422, resp.text
        assert "47.1234" not in resp.text
        assert read_config(tmp_path) == before


@pytest.mark.parametrize(
    "body",
    [
        {"observer_min_altitude": 90},
        {"observer_min_altitude": -1},
        {"observer_min_altitude": 30.5},
        {"observer_min_altitude": None},
        {"observer_min_minutes": 0},
        {"observer_min_minutes": 721},
        {"observer_min_minutes": None},
    ],
)
def test_rule_values_out_of_range_or_of_the_wrong_kind_are_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, body: dict[str, object]
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        before = read_config(tmp_path)
        resp = client.put("/api/config", json=body)
        assert resp.status_code == 422, resp.text
        assert "Traceback" not in resp.text
        assert read_config(tmp_path) == before


def test_the_site_reaches_no_visitor(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A built page of the test's own: a checkout with no frontend build (CI) serves no pages.
    static = tmp_path / "static"
    static.mkdir()
    # It carries the shell's markers, so the server writes its head tags and page text into it.
    (static / "index.html").write_text(
        f"<!doctype html>\n<html>\n  <head>\n    {TITLE_PLACEHOLDER}\n    {HEAD_MARKER}\n  </head>\n"
        f'  <body><div id="root">{BODY_MARKER}</div></body>\n</html>\n',
        encoding="utf-8",
    )
    with owner_client(tmp_path, monkeypatch, ASTROCAPTION_STATIC_DIR=str(static)) as client:
        place = SECRET | {"time_zone": "Africa/Windhoek"}
        assert _put_sites(client, [place], "secret-b").status_code == 200
        assert client.get("/api/config").json()["observer_sites"] == [place]
        client.cookies.clear()
        assert client.get("/api/config").status_code == 401
        for path in (
            "/api/health",
            "/api/gallery",
            "/api/gallery/catalogues",
            "/api/gallery/catalogues/messier",
            "/gallery",
            "/catalogues/messier",
            "/sitemap.xml",
        ):
            resp = client.get(path)
            assert resp.status_code == 200, f"{path}: {resp.status_code}"
            if path in ("/gallery", "/catalogues/messier"):
                # The page as the server writes it, not an empty shell: this is what is searched.
                assert 'rel="canonical"' in resp.text and "page-text" in resp.text, path
            for leak in ("observer_", "47.1234", "8.5678", "Xyzzy", "Windhoek", "secret-b"):
                assert leak not in resp.text, f"{path} carries {leak}"


# --- the site description (#448) --------------------------------------------------------------


def test_the_site_description_is_saved_as_one_line_and_is_public(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        # A fresh install has none.
        assert client.get("/api/config").json()["site_description"] == ""
        assert client.get("/api/health").json()["site_description"] == ""
        assert "site_description" not in read_config(tmp_path)

        resp = client.put("/api/config", json={"site_description": "  Deep sky\n from \t Texas "})
        assert resp.status_code == 200, resp.text
        assert resp.json()["site_description"] == "Deep sky from Texas"
        assert read_config(tmp_path)["site_description"] == "Deep sky from Texas"
        # A visitor reads it: it is on the gallery page.
        client.post("/api/logout")
        assert client.get("/api/health").json()["site_description"] == "Deep sky from Texas"
        login(client, PASSWORD)

        # With the gallery off no page shows it, and a visitor is not told it either; the
        # owner's own pages still are.
        assert client.put("/api/config", json={"public_gallery_enabled": False}).status_code == 200
        assert client.get("/api/health").json()["site_description"] == "Deep sky from Texas"
        client.post("/api/logout")
        assert client.get("/api/health").json()["site_description"] == ""
        login(client, PASSWORD)
        assert client.put("/api/config", json={"public_gallery_enabled": True}).status_code == 200

        # Only white space is no description: the key goes.
        resp = client.put("/api/config", json={"site_description": "   \n "})
        assert resp.status_code == 200, resp.text
        assert resp.json()["site_description"] == ""
        assert client.get("/api/health").json()["site_description"] == ""
        assert "site_description" not in read_config(tmp_path)


def test_the_site_description_is_validated_without_echoing_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        for body in (
            {"site_description": "y" * 301},
            {"site_description": "bell\x07here"},
            {"site_description": 7},
            {"site_description": None},
        ):
            resp = client.put("/api/config", json=body)
            assert resp.status_code == 422, body
            assert "yyyy" not in resp.text and "bell" not in resp.text
            # The box takes line breaks, so "one line" is never what is wrong with it (#475).
            assert "one line" not in resp.text, body
        resp = client.put("/api/config", json={"site_description": "private\ue000use"})
        assert resp.status_code == 422
        assert resp.json()["detail"] == (
            "site_description: has a character that is not text (a control character, or one "
            "that is nobody's); remove it"
        )
        assert "site_description" not in read_config(tmp_path)
        # The limit counts what is stored: white space that collapses does not count twice.
        long = "y" * 150 + " \n " + "y" * 149
        resp = client.put("/api/config", json={"site_description": long})
        assert resp.status_code == 200, resp.text
        assert len(resp.json()["site_description"]) == 300


# --- telescopes, the per-site coordinates tick and what visitors see (#510) -------------------


def _scope(**over: object) -> dict[str, object]:
    return {"id": "s30", "name": "Seestar S30", "description": ""} | over


S50 = _scope(id="s50", name="Seestar S50 Pro", description="Dual-band filter")
EQUIPMENT_NEEDS_DEFAULT = "Choose a default telescope from the list."
SWITCHES = ("public_show_equipment", "public_show_sites", "public_title_tags")


def _put_equipment(client: Any, equipment: Sequence[object], default: object = ...) -> Any:
    body: dict[str, object] = {"equipment": equipment}
    if default is not ...:
        body["equipment_default"] = default
    return client.put("/api/config", json=body)


def test_the_photo_detail_settings_start_empty_and_off(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        body = client.get("/api/config").json()
        assert (body["equipment"], body["equipment_default"]) == ([], None)
        assert [body[name] for name in SWITCHES] == [False, False, False]
        assert not set(SWITCHES) & set(body["locked"])


def test_equipment_is_saved_replaced_and_cleared(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        typed = _scope(name="  Seestar S30 ", description="ZWO  smart\n scope")
        saved = _put_equipment(client, [typed, S50], "s50")
        assert saved.status_code == 200, saved.text
        stored = [_scope(description="ZWO smart scope"), S50]  # trimmed, one line
        assert (saved.json()["equipment"], saved.json()["equipment_default"]) == (stored, "s50")
        assert read_config(tmp_path)["equipment"] == stored
        assert read_config(tmp_path)["equipment_default"] == "s50"
        # A telescope sent without a description has none.
        bare = _put_equipment(client, [{"id": "s50", "name": "Seestar S50 Pro"}])
        assert bare.status_code == 200, bare.text
        assert bare.json()["equipment"] == [S50 | {"description": ""}]
        assert bare.json()["equipment_default"] == "s50"  # still names one of what is left
        moved = _put_equipment(client, [_scope(), S50], "s30")
        assert moved.status_code == 200, moved.text
        alone = client.put("/api/config", json={"equipment_default": "s50"})
        assert alone.status_code == 200 and read_config(tmp_path)["equipment_default"] == "s50"
        cleared = _put_equipment(client, [], None)
        assert cleared.status_code == 200, cleared.text
        assert (cleared.json()["equipment"], cleared.json()["equipment_default"]) == ([], None)
        assert "equipment" not in read_config(tmp_path)
        assert "equipment_default" not in read_config(tmp_path)


@pytest.mark.parametrize(
    "body",
    [
        {"equipment": [_scope()]},  # none stored, none named
        {"equipment": [_scope()], "equipment_default": "nope"},
        {"equipment": [_scope()], "equipment_default": None},
        {"equipment": [], "equipment_default": "s30"},
        {"equipment_default": "s30"},  # no telescopes at all
    ],
)
def test_the_default_must_name_a_telescope(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, body: dict[str, object]
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        before = read_config(tmp_path)
        resp = client.put("/api/config", json=body)
        assert resp.status_code == 422, resp.text
        assert resp.json() == {"detail": EQUIPMENT_NEEDS_DEFAULT}
        assert read_config(tmp_path) == before


def test_a_save_of_the_telescope_default_that_changes_nothing_writes_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "data" / "config.json"
    with owner_client(tmp_path, monkeypatch) as client:
        written = path.stat().st_mtime_ns, path.stat().st_ino
        assert client.put("/api/config", json={"equipment_default": None}).status_code == 200
        assert (path.stat().st_mtime_ns, path.stat().st_ino) == written
        assert _put_equipment(client, [_scope(), S50], "s50").status_code == 200
        assert _put_sites(client, [_site()], "home").status_code == 200
        written = path.stat().st_mtime_ns, path.stat().st_ino
        again = client.put(
            "/api/config", json={"equipment_default": "s50", "observer_default_site": "home"}
        )
        assert again.status_code == 200 and again.json()["equipment_default"] == "s50"
        assert (path.stat().st_mtime_ns, path.stat().st_ino) == written
        # One of the two that does change is still written.
        both = client.put(
            "/api/config", json={"equipment_default": "s30", "observer_default_site": "home"}
        )
        assert both.status_code == 200 and read_config(tmp_path)["equipment_default"] == "s30"


HIDDEN = _scope(id="hidden-b", name="Xyzzy 130", description="Plugh reducer")


@pytest.mark.parametrize(
    ("second", "says"),
    [
        (HIDDEN | {"name": "   "}, "Telescope 2 name: "),
        (HIDDEN | {"name": "Xyzzy " * 7}, "Telescope 2 name: "),
        (HIDDEN | {"id": "Xyzzy 130"}, "Telescope 2 id: "),
        (HIDDEN | {"description": "Plugh " * 51}, "Telescope 2 description: "),
        (HIDDEN | {"description": "Plugh\x00"}, "Telescope 2 description: "),
        (HIDDEN | {"description": 7}, "Telescope 2 description: "),
        (HIDDEN | {"aperture": 130}, "Telescope 2 aperture: "),
        (HIDDEN | {"name": "seestar s30"}, "Telescope 2: another telescope already has this name."),
        (HIDDEN | {"id": "s30"}, "Telescope 2: another telescope already has this id."),
    ],
)
def test_equipment_values_are_checked_without_echoing_them(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, second: dict[str, object], says: str
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        before = read_config(tmp_path)
        resp = _put_equipment(client, [_scope(), second], "s30")
        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"].startswith(says), resp.text
        for value in ("Xyzzy", "Plugh"):
            assert value not in resp.text, f"echoes {value}"
        assert read_config(tmp_path) == before


def test_at_most_twenty_telescopes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        many = [_scope(id=f"s{n}", name=f"Scope {n}") for n in range(21)]
        resp = _put_equipment(client, many, "s0")
        assert resp.status_code == 422, resp.text
        assert resp.json() == {"detail": "At most 20 telescopes can be saved."}
        assert "equipment" not in read_config(tmp_path)
        assert _put_equipment(client, many[:20], "s0").status_code == 200


@pytest.mark.parametrize("name", SWITCHES)
def test_a_photo_detail_switch_is_saved_and_must_be_true_or_false(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        on = client.put("/api/config", json={name: True})
        assert on.status_code == 200 and on.json()[name] is True
        assert read_config(tmp_path)[name] is True
        for bad in ("true", 1, None):
            assert client.put("/api/config", json={name: bad}).status_code == 422, bad
        off = client.put("/api/config", json={name: False})
        assert off.status_code == 200 and off.json()[name] is False


def test_a_site_coordinates_tick_is_saved_and_off_when_not_sent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        # A page from before the tick sends sites without it.
        unticked = [
            {k: v for k, v in s.items() if k != "public_coordinates"} for s in (_site(), NAMIBIA)
        ]
        old = _put_sites(client, unticked, "home")
        assert old.status_code == 200, old.text
        assert [s["public_coordinates"] for s in old.json()["observer_sites"]] == [False, False]
        ticked = _put_sites(client, [_site(), NAMIBIA | {"public_coordinates": True}])
        assert ticked.status_code == 200, ticked.text
        assert [s["public_coordinates"] for s in ticked.json()["observer_sites"]] == [False, True]
        stored: Any = read_config(tmp_path)["observer_sites"]
        assert [s["public_coordinates"] for s in stored] == [False, True]
        bad = _put_sites(client, [_site(public_coordinates="yes")])
        assert bad.status_code == 422 and bad.json()["detail"].startswith("Site 1 public_coord")


def test_the_photo_detail_settings_reach_no_visitor(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Until photos carry them (#510, parts 2 and 3) nothing public reads any of it, even
    with every switch on."""
    with owner_client(tmp_path, monkeypatch) as client:
        assert _put_equipment(client, [HIDDEN], "hidden-b").status_code == 200
        place = SECRET | {"public_coordinates": True}
        assert _put_sites(client, [place], "secret-b").status_code == 200
        assert client.put("/api/config", json=dict.fromkeys(SWITCHES, True)).status_code == 200
        client.cookies.clear()
        for path in ("/api/health", "/api/gallery", "/api/gallery/catalogues", "/sitemap.xml"):
            resp = client.get(path)
            assert resp.status_code == 200, f"{path}: {resp.status_code}"
            for leak in ("equipment", "public_show", "public_title", "public_coord", "Xyzzy",
                         "Plugh", "hidden-b", "47.1234", "8.5678"):  # fmt: skip
                assert leak not in resp.text, f"{path} carries {leak}"
