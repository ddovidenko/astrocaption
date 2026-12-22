from __future__ import annotations

import json
import logging
import os
import re
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.api.auth import (
    PASSWORD_CHANGED_BUT_UNREADABLE,
    PASSWORD_CHANGED_MEANWHILE,
    SAME_PASSWORD_MESSAGE,
    WRONG_CURRENT_MESSAGE,
)
from app.auth import (
    COOKIE_NAME,
    LoginLimiter,
    hash_password,
    set_owner_password,
    validate_new_password,
    verify_password,
)
from app.config import CONFIG_NOT_JSON, Settings, SettingsSource, update_config
from app.main import API_ROUTERS
from tests.conftest import TEST_PASSWORD, env_app_client, login

# Routes that must stay reachable while logged out: health for the Docker healthcheck,
# setup/login/logout because a session cookie is exactly what they exist to obtain, and the
# public gallery (SPEC § 5.5), which gates itself (test_gallery.py) rather than via require_owner.
PUBLIC_API_ROUTES = {
    "/api/health",
    "/api/setup",
    "/api/login",
    "/api/logout",
    "/api/gallery",
    "/api/gallery/{image_id}",
    "/api/gallery/{image_id}/files/{kind}",
    "/api/gallery/{image_id}/tiles/{tile_set}/{level}/{name}",  # the viewer's tiles (#303)
    "/api/gallery/{image_id}/neighbours",  # the viewer's Previous / Next (#303)
    "/api/gallery/{image_id}/overview",  # the AI overview, read-only (#385)
    "/api/gallery/catalogues",
    "/api/gallery/catalogues/{key}",
}


def owner_routes() -> list[tuple[str, str]]:
    """Every (method, path) under ``/api`` except the public allowlist, read from the same
    router tuple ``create_app`` includes (``API_ROUTERS``), so a newly added route is covered
    automatically instead of relying on a hand-maintained list. Each router's own ``routes``
    already carry its prefix, which is what keeps this off FastAPI's internals (#40)."""
    found: list[tuple[str, str]] = []
    for router in API_ROUTERS:
        for route in router.routes:
            path = getattr(route, "path", None)
            methods = getattr(route, "methods", None)
            if not path or not methods or not path.startswith("/api/"):
                continue
            if path in PUBLIC_API_ROUTES:
                continue
            concrete_path = re.sub(r"\{[^/}]+\}", "x", path)
            for method in sorted(methods - {"HEAD"}):
                found.append((method, concrete_path))
    return found


def test_owner_routes_need_a_session(anon_client: TestClient) -> None:
    routes = owner_routes()
    assert routes  # the derivation itself must find something, or this test proves nothing
    assert ("GET", "/api/docs") in routes
    assert ("GET", "/api/openapi.json") in routes
    for method, path in routes:
        resp = anon_client.request(method, path)
        assert resp.status_code == 401, (method, path, resp.text)
        assert resp.json() == {"detail": "Sign in to continue."}


def test_openapi_docs_are_reachable_once_logged_in(client: TestClient) -> None:
    assert client.get("/api/openapi.json").status_code == 200
    assert client.get("/api/docs").status_code == 200


def test_public_routes_stay_public(anon_client: TestClient) -> None:
    body = anon_client.get("/api/health").json()
    assert body["authenticated"] is False and body["setup_required"] is False
    assert anon_client.get("/fonts/Inter-Regular.ttf").status_code == 200


def test_forged_cookie_is_ignored(anon_client: TestClient) -> None:
    anon_client.cookies.set("astrocaption_session", "1.deadbeef")
    assert anon_client.get("/api/images").status_code == 401
    assert anon_client.get("/api/health").json()["authenticated"] is False


def test_non_ascii_cookie_signature_is_ignored_not_a_500(anon_client: TestClient) -> None:
    """hmac.compare_digest() raises TypeError on a non-ASCII str; a junk cookie must not
    turn every route into a 500."""
    # Sent as raw bytes: httpx refuses a non-ASCII cookie, but a browser (or curl) will
    # happily put one on the wire, and Starlette decodes headers as latin-1.
    junk = {b"cookie": "astrocaption_session=1700000000.\u00e9abc".encode("latin-1")}
    resp = anon_client.get("/api/health", headers=junk)
    assert resp.status_code == 200 and resp.json()["authenticated"] is False
    assert anon_client.get("/api/images", headers=junk).status_code == 401


def test_failed_sign_ins_are_logged_without_the_password(
    anon_client: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.WARNING, logger="app.api.auth"):
        for _ in range(5):
            resp = anon_client.post("/api/login", json={"password": "not-the-password"})
            assert resp.status_code == 401
    assert caplog.text.count("failed sign-in attempt") == 5
    assert "sign-in cooldown started after 5 failures" in caplog.text
    assert "not-the-password" not in caplog.text


def test_setup_then_login_then_logout(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    with env_app_client(tmp_path, monkeypatch) as client:
        assert client.get("/api/health").json()["setup_required"] is True
        assert client.post("/api/login", json={"password": "anything"}).status_code == 401
        assert client.post("/api/setup", json={"password": "short"}).status_code == 422
        resp = client.post(
            "/api/setup",
            json={"password": "hunter2hunter2", "nova_api_key": "k", "site_title": "My sky"},
        )
        assert resp.status_code == 204 and "set-cookie" not in resp.headers
        assert client.post("/api/setup", json={"password": "hunter2hunter2"}).status_code == 404
        health = client.get("/api/health").json()
        assert health["setup_required"] is False and health["authenticated"] is False
        assert health["site_title"] == "My sky"
        assert client.get("/api/images").status_code == 401

        wrong = client.post("/api/login", json={"password": "hunter2hunter3"})
        assert wrong.status_code == 401 and wrong.json()["detail"] == "Wrong password."
        ok = client.post("/api/login", json={"password": "hunter2hunter2"})
        assert ok.status_code == 204
        cookie = ok.headers["set-cookie"]
        assert "astrocaption_session=" in cookie and "HttpOnly" in cookie
        assert "SameSite=lax" in cookie and "Secure" not in cookie and "Max-Age=2592000" in cookie
        assert client.get("/api/health").json()["authenticated"] is True
        assert client.get("/api/images").json()["items"] == []
        assert client.get("/api/config").json()["nova_api_key_set"] is True

        out = client.post("/api/logout")
        assert out.status_code == 204 and "Max-Age=0" in out.headers["set-cookie"]
        assert client.get("/api/health").json()["authenticated"] is False
        assert client.get("/api/images").status_code == 401
        # Without a valid session there is nothing to clear: no Set-Cookie at all, so a
        # cross-site POST (which SameSite=Lax strips the cookie from) cannot force a logout.
        anonymous = client.post("/api/logout")
        assert anonymous.status_code == 204 and "set-cookie" not in anonymous.headers

        written = json.loads((tmp_path / "data" / "config.json").read_text())
        assert set(written) == {"password_hash", "session_secret", "nova_api_key", "site_title"}
        assert "hunter2" not in json.dumps(written)


def test_secure_cookie_when_the_trusted_proxy_says_https(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with env_app_client(tmp_path, monkeypatch, TRUST_PROXY="1") as client:
        assert client.post("/api/setup", json={"password": "hunter2hunter2"}).status_code == 204
        ok = client.post(
            "/api/login",
            json={"password": "hunter2hunter2"},
            headers={"X-Forwarded-Proto": "https"},
        )
        assert "Secure" in ok.headers["set-cookie"]


def test_plain_cookie_when_the_trusted_proxy_says_http(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """TRUST_PROXY=1 on a LAN address: the cookie must not be Secure, or the browser drops it
    and the owner looks signed out right after signing in (#44)."""
    with env_app_client(tmp_path, monkeypatch, TRUST_PROXY="1") as client:
        assert client.post("/api/setup", json={"password": "hunter2hunter2"}).status_code == 204
        for headers in ({}, {"X-Forwarded-Proto": "http"}):  # direct hit, and via a proxy
            ok = client.post("/api/login", json={"password": "hunter2hunter2"}, headers=headers)
            assert "Secure" not in ok.headers["set-cookie"], headers
        assert client.get("/api/health").json()["authenticated"] is True


def test_forwarded_proto_is_ignored_without_trust_proxy(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with env_app_client(tmp_path, monkeypatch) as client:
        assert client.post("/api/setup", json={"password": "hunter2hunter2"}).status_code == 204
        ok = client.post(
            "/api/login",
            json={"password": "hunter2hunter2"},
            headers={"X-Forwarded-Proto": "https"},
        )
        assert "Secure" not in ok.headers["set-cookie"]


def test_logout_clears_with_the_same_secure_attribute(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A browser only drops a cookie when the deletion's Secure matches the one it was set with."""
    https = {"X-Forwarded-Proto": "https"}
    with env_app_client(tmp_path, monkeypatch, TRUST_PROXY="1") as client:
        assert client.post("/api/setup", json={"password": "hunter2hunter2"}).status_code == 204
        ok = client.post("/api/login", json={"password": "hunter2hunter2"}, headers=https)
        # The jar will not send a Secure cookie to the client's http:// base URL; hand it over.
        token = ok.headers["set-cookie"].split(";", 1)[0].split("=", 1)[1]
        gone = client.post(
            "/api/logout", headers={**https, "Cookie": f"astrocaption_session={token}"}
        )
        assert gone.status_code == 204
        assert "Secure" in gone.headers["set-cookie"]
        assert (
            "Max-Age=0" in gone.headers["set-cookie"]
            or "expires" in gone.headers["set-cookie"].lower()
        )


def test_headless_setup_from_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    with env_app_client(tmp_path, monkeypatch, ASTROCAPTION_PASSWORD="from-the-env") as client:
        assert client.get("/api/health").json()["setup_required"] is False
        assert client.post("/api/setup", json={"password": "hunter2hunter2"}).status_code == 404
        assert client.post("/api/login", json={"password": "from-the-env"}).status_code == 204
    # A second start with the variable still set changes nothing, and says so.
    with (
        caplog.at_level(logging.INFO, logger="app.main"),
        env_app_client(tmp_path, monkeypatch, ASTROCAPTION_PASSWORD="from-the-env") as client,
    ):
        assert client.post("/api/login", json={"password": "from-the-env"}).status_code == 204
    assert "an owner password is already set" in caplog.text
    assert "docs/INSTALL.md" in caplog.text and "from-the-env" not in caplog.text


def test_concurrent_setup_requests_leave_exactly_one_owner(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two browsers submitting the form at once: one wins, the other is told setup is done."""
    passwords = ["first-password-1", "second-password-2"]
    with env_app_client(tmp_path, monkeypatch) as client:

        def attempt(password: str) -> int:
            code: int = client.post("/api/setup", json={"password": password}).status_code
            return code

        with ThreadPoolExecutor(max_workers=2) as pool:
            codes = list(pool.map(attempt, passwords))
        assert sorted(codes) == [204, 404]
        winner, loser = passwords[codes.index(204)], passwords[codes.index(404)]
        assert client.post("/api/login", json={"password": loser}).status_code == 401
        assert client.post("/api/login", json={"password": winner}).status_code == 204


def test_setup_reports_a_data_directory_it_cannot_write(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    if os.geteuid() == 0:
        pytest.skip("root writes into a read-only directory anyway")
    with env_app_client(tmp_path, monkeypatch) as client:
        data_dir = tmp_path / "data"
        data_dir.chmod(0o500)
        try:
            resp = client.post("/api/setup", json={"password": "hunter2hunter2"})
        finally:
            data_dir.chmod(0o700)
    assert resp.status_code == 500
    assert resp.json() == {
        "detail": "The password could not be saved: the server could not write to ./data. "
        "The server log says why."
    }
    assert str(data_dir) not in resp.text  # the server path stays in the log


def test_headless_setup_leaves_a_corrupt_config_alone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """A config.json that does not parse is the owner's to fix: the variable must neither
    overwrite it nor land in the log."""
    data_dir = tmp_path / "data"
    data_dir.mkdir()
    (data_dir / "config.json").write_text("{oops")
    with (
        caplog.at_level(logging.ERROR, logger="app.main"),
        env_app_client(tmp_path, monkeypatch, ASTROCAPTION_PASSWORD="from-the-env") as client,
    ):
        health = client.get("/api/health").json()
        assert health["config_error"] == CONFIG_NOT_JSON
        # The variable did not become the password.
        assert client.post("/api/login", json={"password": "from-the-env"}).status_code == 401
    assert (data_dir / "config.json").read_text() == "{oops"
    assert "ASTROCAPTION_PASSWORD ignored" in caplog.text and "cannot be read" in caplog.text
    assert "from-the-env" not in caplog.text and str(data_dir) not in caplog.text


def test_headless_setup_ignores_a_short_password(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    with env_app_client(tmp_path, monkeypatch, ASTROCAPTION_PASSWORD="abc") as client:
        assert client.get("/api/health").json()["setup_required"] is True
    assert "ASTROCAPTION_PASSWORD" in caplog.text and "abc" not in caplog.text
    assert "at least 8" in caplog.text


def test_headless_setup_ignores_an_over_long_password(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Over the bound, setup would store a hash the login endpoint's model rejects at 422:
    an install nobody can sign in to. Refuse it with the same sentence the API uses."""
    long_password = "x" * 2000
    with env_app_client(tmp_path, monkeypatch, ASTROCAPTION_PASSWORD=long_password) as client:
        assert client.get("/api/health").json()["setup_required"] is True
    assert "at most 1024" in caplog.text and long_password not in caplog.text
    assert not (tmp_path / "data" / "config.json").exists()


def test_validation_errors_are_plain_language_without_input_echo(anon_client: TestClient) -> None:
    long_password = "x" * 2000
    resp = anon_client.post("/api/login", json={"password": long_password})
    assert resp.status_code == 422
    assert long_password not in resp.text
    body = resp.json()
    assert isinstance(body["detail"], str)
    assert "password" in body["detail"]

    resp2 = anon_client.post("/api/setup", json={})
    assert resp2.status_code == 422
    body2 = resp2.json()
    assert isinstance(body2["detail"], str)
    assert "password" in body2["detail"]


def test_health_lists_the_fields_pinned_by_the_environment(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with env_app_client(
        tmp_path, monkeypatch, NOVA_API_KEY="secret-nova-key", ASTROCAPTION_SITE_TITLE="Env"
    ) as client:
        body = client.get("/api/health").json()
    assert body["locked"] == ["nova_api_key", "site_title"]
    assert "secret-nova-key" not in json.dumps(body)  # names only, never the values


def test_a_body_that_is_not_json_gets_a_plain_422(
    anon_client: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.INFO, logger="app.main"):
        resp = anon_client.post(
            "/api/login", content=b"{bad", headers={"content-type": "application/json"}
        )
    assert resp.status_code == 422
    assert resp.json() == {"detail": "request: the body is not valid JSON"}
    assert "request validation failed: request" in caplog.text


def test_a_list_body_gets_a_labelled_422_without_an_index(anon_client: TestClient) -> None:
    """``loc`` holds ints as well as names; ``loc[-1]`` would put one in the message."""
    resp = anon_client.post("/api/login", json=[{"password": "x"}])
    assert resp.status_code == 422
    detail = resp.json()["detail"]
    assert isinstance(detail, str) and detail.startswith("request: ")


def test_headless_setup_ignores_an_empty_password(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """An unset ``ASTROCAPTION_PASSWORD`` in compose.yml expands to "", not the variable's
    absence; that must behave exactly like the variable being unset, with no log line."""
    with env_app_client(tmp_path, monkeypatch, ASTROCAPTION_PASSWORD="") as client:
        assert client.get("/api/health").json()["setup_required"] is True
    assert "ASTROCAPTION_PASSWORD" not in caplog.text


def test_login_cooldown_after_five_failures(anon_client: TestClient) -> None:
    for _ in range(5):
        assert anon_client.post("/api/login", json={"password": "nope"}).status_code == 401
    # The fifth wrong password already locked the account: a *correct* password right
    # after must still be turned away with 429, not allowed through.
    blocked = anon_client.post("/api/login", json={"password": TEST_PASSWORD})
    assert blocked.status_code == 429
    assert blocked.headers["retry-after"] == "60"
    assert "60 seconds" in blocked.json()["detail"]
    limiter: LoginLimiter = anon_client.app.state.login_limiter  # type: ignore[attr-defined]
    limiter.reset()
    login(anon_client)
    assert anon_client.get("/api/images").status_code == 200


def test_password_reset_invalidates_sessions(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with env_app_client(tmp_path, monkeypatch) as client:
        client.post("/api/setup", json={"password": "hunter2hunter2"})
        login(client, "hunter2hunter2")
        assert client.get("/api/images").status_code == 200
        # The reset CLI arrives in PR 3; drive the hash change through update_config directly.
        update_config(
            tmp_path / "data" / "config.json", {"password_hash": hash_password("new-password-1")}
        )
        assert client.get("/api/images").status_code == 401
        login(client, "new-password-1")
        assert client.get("/api/images").status_code == 200


def test_password_change_keeps_this_session_and_signs_out_the_others(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with env_app_client(tmp_path, monkeypatch) as client:
        client.post("/api/setup", json={"password": "hunter2hunter2"})
        login(client, "hunter2hunter2")
        # A second browser holding its own cookie.
        old_cookie = client.cookies.get(COOKIE_NAME)
        assert old_cookie

        resp = client.post(
            "/api/password",
            json={"current_password": "hunter2hunter2", "new_password": "new-password-1"},
        )
        assert resp.status_code == 204, resp.text
        assert "set-cookie" in resp.headers
        # This client now carries the re-issued cookie and stays signed in.
        assert client.get("/api/images").status_code == 200
        # The old token is re-keyed away (SPEC § 10). A second client on the same app stands
        # in for the second browser: per-request `cookies=` is deprecated on the installed
        # Starlette TestClient.
        other = TestClient(client.app)
        other.cookies.set(COOKIE_NAME, old_cookie)
        assert other.get("/api/images").status_code == 401
        # Old password no longer signs in; the new one does.
        assert client.post("/api/login", json={"password": "hunter2hunter2"}).status_code == 401
        client.cookies.clear()
        login(client, "new-password-1")


def test_password_change_refuses_a_wrong_current_password(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    with env_app_client(tmp_path, monkeypatch) as client:
        client.post("/api/setup", json={"password": "hunter2hunter2"})
        login(client, "hunter2hunter2")
        with caplog.at_level(logging.WARNING, logger="app.api.auth"):
            resp = client.post(
                "/api/password",
                json={"current_password": "nope-nope-nope", "new_password": "new-password-1"},
            )
        assert resp.status_code == 403
        assert resp.json()["detail"] == WRONG_CURRENT_MESSAGE
        assert "failed password change: wrong current password" in caplog.text
        assert "nope-nope-nope" not in caplog.text
        assert "new-password-1" not in caplog.text
        # Still signed in, nothing written.
        assert client.get("/api/images").status_code == 200
        client.cookies.clear()
        login(client, "hunter2hunter2")


def test_password_change_shares_the_sign_in_cooldown(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with env_app_client(tmp_path, monkeypatch) as client:
        client.post("/api/setup", json={"password": "hunter2hunter2"})
        login(client, "hunter2hunter2")
        body = {"current_password": "nope-nope-nope", "new_password": "new-password-1"}
        for _ in range(5):
            assert client.post("/api/password", json=body).status_code == 403
        # The fifth wrong password started the cooldown: even the right one is turned away now.
        body["current_password"] = "hunter2hunter2"
        resp = client.post("/api/password", json=body)
        assert resp.status_code == 429 and resp.headers["retry-after"] == "60"
        # One sentence for both routes: it is the password that was wrong, not the sign-in.
        assert resp.json()["detail"] == "Too many wrong passwords. Try again in 60 seconds."
        # The cooldown is the sign-in one: login is throttled too.
        client.cookies.clear()
        assert client.post("/api/login", json={"password": "hunter2hunter2"}).status_code == 429


def test_password_change_validates_the_new_password(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with env_app_client(tmp_path, monkeypatch) as client:
        client.post("/api/setup", json={"password": "hunter2hunter2"})
        login(client, "hunter2hunter2")
        short = client.post(
            "/api/password", json={"current_password": "hunter2hunter2", "new_password": "short"}
        )
        assert short.status_code == 422
        assert short.json()["detail"] == validate_new_password("short")
        same = client.post(
            "/api/password",
            json={"current_password": "hunter2hunter2", "new_password": "hunter2hunter2"},
        )
        assert same.status_code == 422 and same.json()["detail"] == SAME_PASSWORD_MESSAGE
        # Nothing changed.
        client.cookies.clear()
        login(client, "hunter2hunter2")


def test_password_change_clears_the_cooldown_counter(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Four wrong guesses then the right one: the change succeeds and the counter is reset,
    so the owner does not walk straight into a cooldown on their next sign-in."""
    with env_app_client(tmp_path, monkeypatch) as client:
        client.post("/api/setup", json={"password": "hunter2hunter2"})
        login(client, "hunter2hunter2")
        for _ in range(4):
            wrong = client.post(
                "/api/password",
                json={"current_password": "nope-nope-nope", "new_password": "new-password-1"},
            )
            assert wrong.status_code == 403
        right = client.post(
            "/api/password",
            json={"current_password": "hunter2hunter2", "new_password": "new-password-1"},
        )
        assert right.status_code == 204, right.text
        # The four failures are gone: signing in again is not throttled.
        client.cookies.clear()
        resp = client.post("/api/login", json={"password": "new-password-1"})
        assert resp.status_code == 204, resp.text


def test_a_refused_new_password_costs_no_cooldown_attempt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A 422 is decided from the request body alone, before the limiter is touched: it must
    not be a way to push the owner into a cooldown (nor to spend a scrypt)."""
    with env_app_client(tmp_path, monkeypatch) as client:
        client.post("/api/setup", json={"password": "hunter2hunter2"})
        login(client, "hunter2hunter2")
        wrong = {"current_password": "nope-nope-nope", "new_password": "new-password-1"}
        for _ in range(4):
            assert client.post("/api/password", json=wrong).status_code == 403
        short = client.post(
            "/api/password", json={"current_password": "hunter2hunter2", "new_password": "short"}
        )
        assert short.status_code == 422
        # Had the 422 claimed the fifth slot, this would be the 429 that follows a cooldown.
        assert client.post("/api/password", json=wrong).status_code == 403


def test_password_change_500_when_the_file_cannot_be_read_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """The write landed but the reload sees no usable credentials: the password really did
    change, so say that, and do not hand out a cookie the app could not honour anyway."""
    with env_app_client(tmp_path, monkeypatch) as client:
        client.post("/api/setup", json={"password": "hunter2hunter2"})
        login(client, "hunter2hunter2")
        # The first reload is the one under the lock that decides; only the read-back lies.
        real_reload, reloads = SettingsSource.reload, iter(range(10**6))

        def reload_then_lose_the_pair(self: SettingsSource) -> Settings:
            fresh = real_reload(self)
            if next(reloads) == 0:
                return fresh
            return replace(fresh, password_hash=None, session_secret=None)

        monkeypatch.setattr(SettingsSource, "reload", reload_then_lose_the_pair)
        with caplog.at_level(logging.ERROR, logger="app.api.auth"):
            resp = client.post(
                "/api/password",
                json={"current_password": "hunter2hunter2", "new_password": "new-password-1"},
            )
        assert resp.status_code == 500
        assert resp.json() == {"detail": PASSWORD_CHANGED_BUT_UNREADABLE}
        assert "set-cookie" not in resp.headers
        assert "could not be read back" in caplog.text
        assert "new-password-1" not in caplog.text and str(tmp_path) not in resp.text
    # The new password is on disk: the sentence above is the truth, not a guess.
    stored = json.loads((tmp_path / "data" / "config.json").read_text())["password_hash"]
    assert verify_password("new-password-1", stored)


def test_password_change_refuses_when_the_hash_changed_between_check_and_write(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """A CLI reset lands after the current password was verified but before the write (#49):
    the write re-reads under the lock, sees another hash, and refuses rather than overwrite
    the reset. Nothing is written, so the reset password is the one that signs in."""
    config_path = tmp_path / "data" / "config.json"

    def reset_lands_first(*args: Any, **kwargs: Any) -> Any:
        update_config(
            config_path,
            {"password_hash": hash_password("reset-from-shell"), "session_secret": "x" * 43},
        )
        return set_owner_password(*args, **kwargs)

    with env_app_client(tmp_path, monkeypatch) as client:
        client.post("/api/setup", json={"password": "hunter2hunter2"})
        login(client, "hunter2hunter2")
        monkeypatch.setattr("app.api.auth.set_owner_password", reset_lands_first)
        with caplog.at_level(logging.WARNING, logger="app.api.auth"):
            resp = client.post(
                "/api/password",
                json={"current_password": "hunter2hunter2", "new_password": "new-password-1"},
            )
        assert resp.status_code == 409
        assert resp.json() == {"detail": PASSWORD_CHANGED_MEANWHILE}
        assert "set-cookie" not in resp.headers
        assert "changed between the check and the write" in caplog.text
        assert "new-password-1" not in caplog.text and "reset-from-shell" not in caplog.text
        stored = json.loads(config_path.read_text())["password_hash"]
        assert verify_password("reset-from-shell", stored)
        assert client.post("/api/login", json={"password": "new-password-1"}).status_code == 401
        assert client.post("/api/login", json={"password": "reset-from-shell"}).status_code == 204


def test_password_change_needs_a_session(anon_client: TestClient) -> None:
    resp = anon_client.post(
        "/api/password", json={"current_password": "x" * 8, "new_password": "y" * 8}
    )
    assert resp.status_code == 401
