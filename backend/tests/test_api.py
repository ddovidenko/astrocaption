from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from starlette.requests import Request

from app import layout
from app.api.images import (
    ALREADY_SOLVED_MESSAGE,
    IN_PROGRESS_MESSAGE,
    NOT_RESUMABLE_MESSAGE,
    NOT_SOLVED_MESSAGE,
    SOLVING_MESSAGE,
)
from app.config import CONFIG_FIX_HINT, Settings
from app.db import Database
from app.fonts import FontNotFoundError, load_font
from app.layout import SIZE_RELATIVE
from app.main import create_app, font_not_found_error
from app.models import MAX_FONT_SIZE, MIN_FONT_SIZE, SolveObject, SolveStatus, StyleConfig
from tests.conftest import (
    ENV_ISOLATED,
    FONTS_DIR,
    NOVA_NARROW_FIXTURES,
    TEST_PASSWORD_HASH,
    FakeSolver,
    list_ids,
    load_fixture,
    login,
    make_client,
    make_settings,
    nova_result,
    seed_image,
    upload,
    wait_for_status,
    write_test_image,
)


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_health_and_fonts(client: TestClient) -> None:
    health = client.get("/api/health").json()
    assert health == {
        "status": "ok",
        "version": health["version"],
        "site_title": "Test Site",
        "site_description": "",
        "setup_required": False,
        "authenticated": True,
        "public_gallery_enabled": True,
        "config_error": None,
        "locked": [],
    }
    config = client.get("/api/config").json()
    style_defaults = StyleConfig().model_dump(exclude=set(SIZE_RELATIVE))
    assert config == {
        "site_title": "Test Site",
        "site_description": "",
        "max_upload_mb": 5,
        "public_gallery_enabled": True,
        "public_plain_zoom": False,
        "watermark_enabled": False,
        "watermark_text": "",
        "watermark_corner": "bottom-right",
        "watermark_font": "Inter-Regular.ttf",
        "watermark_size": "medium",
        "watermark_opacity": 70,
        "nova_api_key_set": False,
        "default_style": {},
        "locked": [],
        "locked_by": {},
        "style_defaults": style_defaults,
        "solve_timeout_seconds": 10,
        "upload_chunk_mb": 16,
        "min_label_radius_percent": 0.4,
        "catalogues_show_missing": False,
        "observer_sites": [],
        "observer_default_site": None,
        "observer_sites_unread": 0,
        "observer_min_altitude": 30,
        "observer_min_minutes": 30,
        "equipment": [],
        "equipment_default": None,
        "equipment_unread": 0,
        "equipment_use": {},
        "equipment_strays": 0,
        "site_strays": 0,
        "site_use": {},
        "public_show_equipment": False,
        "public_show_sites": False,
        "public_title_tags": False,
        "catalogues_show_completion": True,
        "show_version": True,
        "anthropic_api_key_set": False,
        "ai_overview_enabled": False,
        "ai_overview_model": "claude-sonnet-5-6",
        "ai_overview_web_search": True,
        "ai_overview_signed_in_only": False,
        "ai_overview_monthly_budget_usd": 5.0,
        "ai_prices_as_of": "2026-12-22",
        "ai_usage": {"month_spend_usd": 0.0, "overviews_this_month": 0, "average_usd": None},
    }
    fonts = client.get("/api/fonts").json()
    assert len(fonts) == 24
    inter = next(f for f in fonts if f["file"] == "Inter-Regular.ttf")
    assert (inter["family"], inter["weight"], inter["sample"]) == ("Inter", "Regular", "NGC 1976")
    assert len(inter["ascents"]) == MAX_FONT_SIZE - MIN_FONT_SIZE + 1
    at_24 = load_font(FONTS_DIR, "Inter-Regular.ttf", 24).getmetrics()[0]
    assert inter["ascents"][24 - MIN_FONT_SIZE] == at_24
    font = client.get("/fonts/Inter-Regular.ttf")
    assert font.status_code == 200 and font.headers["content-type"] == "font/ttf"


def test_font_list_skips_a_file_it_cannot_read(
    tmp_path: Path, settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    """One junk .ttf in the fonts directory must not cost the config page its whole list."""
    from app.fonts import list_fonts

    fonts_dir = tmp_path / "fonts"
    fonts_dir.mkdir()
    (fonts_dir / "Junk-Regular.ttf").write_bytes(b"not a font at all")
    (fonts_dir / "Inter-Regular.ttf").write_bytes(
        (settings.fonts_dir / "Inter-Regular.ttf").read_bytes()
    )
    with caplog.at_level(logging.WARNING, logger="app.fonts"):
        fonts = list_fonts(fonts_dir)
    assert [f.file for f in fonts] == ["Inter-Regular.ttf"]
    assert "skipping unreadable font Junk-Regular.ttf" in caplog.text


def test_upload_stores_original_untouched_with_derivatives(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    body = upload(client, sample_jpeg, title="Orion")
    assert (body["title"], body["width"], body["height"]) == ("Orion", 3000, 2000)
    assert body["solve_status"] in ("pending", "solving", "solved")
    folder = settings.uploads_dir / body["id"]
    assert sha256(folder / "original.jpg") == sha256(sample_jpeg)
    with Image.open(folder / "preview.jpg") as p:
        assert p.size == (2048, 1365)
    with Image.open(folder / "thumb.jpg") as t:
        assert max(t.size) == 400
    assert client.get(body["preview_url"]).headers["content-type"] == "image/jpeg"
    assert client.get(body["thumb_url"]).status_code == 200
    assert client.get(body["original_url"]).headers["content-type"] == "image/jpeg"
    assert client.get(f"/api/images/{body['id']}/files/annotated-preview").status_code == 404
    listed = client.get("/api/images").json()
    assert [i["id"] for i in listed["items"]] == [body["id"]]
    assert listed["next"] is None


def test_list_images_is_paged(client: TestClient, sample_jpeg: Path) -> None:
    ids = [upload(client, sample_jpeg, title=f"Image {n}")["id"] for n in range(3)]
    first = client.get("/api/images", params={"limit": 2}).json()
    assert [i["id"] for i in first["items"]] == [ids[2], ids[1]]
    assert first["next"] == ids[1]
    second = client.get("/api/images", params={"limit": 2, "before": first["next"]}).json()
    assert [i["id"] for i in second["items"]] == [ids[0]]
    assert second["next"] is None
    # The cursor row was deleted meanwhile: plain language, and 410 rather than the 422 of a
    # malformed parameter, so the page knows to start over rather than show the sentence (#227).
    client.delete(f"/api/images/{ids[1]}")
    resp = client.get("/api/images", params={"limit": 2, "before": ids[1]})
    assert resp.status_code == 410
    assert resp.json() == {"detail": "That page is no longer available; reload the list."}
    assert client.get("/api/images", params={"limit": 0}).status_code == 422
    assert client.get("/api/images", params={"limit": 101}).status_code == 422


def test_list_images_search_and_filters(client: TestClient, sample_jpeg: Path) -> None:
    veil = upload(client, sample_jpeg, title="Veil Nebula wide")["id"]
    m27 = upload(client, sample_jpeg, title="M27 final")["id"]
    other = upload(client, sample_jpeg, title="Untitled stack")["id"]

    def ids(**params: str) -> list[str]:
        return list_ids(client, "/api/images", **params)

    assert ids(q="veil") == [veil]
    assert ids(q="m 27") == [m27]
    assert ids(q="  ") == [other, m27, veil]
    assert ids(q="nothing-here") == []
    # The fake solver solves every upload; wait for the last of them before filtering by status,
    # so that an upload cannot change state between the two requests (#261).
    for image_id in (veil, m27, other):
        wait_for_status(client, image_id, {"solved"})
    assert ids(status="solved") == [other, m27, veil]
    assert ids(status="solving") == []
    assert ids(status="failed") == []
    assert ids(published="true") == []
    assert ids(published="false") == [other, m27, veil]
    # Paging works inside the result set.
    page = client.get("/api/images", params={"q": "l", "limit": 1}).json()
    assert [i["id"] for i in page["items"]] == [other]
    assert page["next"] == other
    rest = client.get("/api/images", params={"q": "l", "limit": 1, "before": page["next"]}).json()
    assert [i["id"] for i in rest["items"]] == [m27]
    # Hand-edited parameters are a plain 422, never a 500.
    assert client.get("/api/images", params={"status": "weird"}).status_code == 422
    assert client.get("/api/images", params={"published": "maybe"}).status_code == 422
    assert client.get("/api/images", params={"q": "x" * 201}).status_code == 422


def test_preview_file_answers_head_for_the_editor_probe(
    anon_client: TestClient, client: TestClient, sample_jpeg: Path
) -> None:
    """A failed <img> carries no status, so the editor asks the same URL again with HEAD to tell
    an expired session from a broken file (notices.ts `probeStatus`). The route has to answer
    HEAD — a 405 would come before the session check and hide the 401."""
    image_id = upload(client, sample_jpeg)["id"]
    assert anon_client.head(f"/api/images/{image_id}/files/preview").status_code == 401
    head = client.head(f"/api/images/{image_id}/files/preview")
    get = client.get(f"/api/images/{image_id}/files/preview")
    assert head.status_code == 200
    assert head.content == b""
    assert head.headers["content-length"] == get.headers["content-length"]


def test_upload_title_defaults_to_filename(client: TestClient, sample_jpeg: Path) -> None:
    assert upload(client, sample_jpeg)["title"] == "orion"


def test_upload_rejections(client: TestClient, settings: Settings, tmp_path: Path) -> None:
    bad = tmp_path / "notes.txt"
    bad.write_text("hello")
    with bad.open("rb") as fh:
        assert (
            client.post("/api/images", files={"file": ("notes.txt", fh, "text/plain")}).status_code
            == 415
        )
    fake = tmp_path / "fake.jpg"
    fake.write_bytes(b"definitely not a jpeg")
    with fake.open("rb") as fh:
        resp = client.post("/api/images", files={"file": ("fake.jpg", fh, "image/jpeg")})
    assert resp.status_code == 415
    assert list(settings.uploads_dir.iterdir()) == []


def _noisy_png(tmp_path: Path) -> Path:
    noisy = tmp_path / "noise.png"
    Image.frombytes("RGB", (1200, 900), os.urandom(1200 * 900 * 3)).save(noisy)
    assert noisy.stat().st_size > 1024 * 1024
    return noisy


def test_upload_too_large_is_refused_before_the_body_is_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = make_settings(tmp_path, max_upload_mb=1)
    noisy = _noisy_png(tmp_path)

    def body_was_read(*args: object) -> int:
        raise AssertionError("the upload body was spooled before the size check")

    monkeypatch.setattr("app.api.images._copy_limited", body_was_read)
    with make_client(settings, lambda: None) as client, noisy.open("rb") as fh:
        login(client)
        resp = client.post("/api/images", files={"file": ("noise.png", fh, "image/png")})
    assert resp.status_code == 413
    assert resp.json() == {"detail": "File is larger than the 1 MB upload limit."}
    assert list(settings.uploads_dir.iterdir()) == []


def test_anonymous_upload_is_refused_before_the_body_is_parsed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Not signed in comes before too large: an anonymous caller must not get their body
    spooled, nor learn the site's upload limit from a 413."""
    settings = make_settings(tmp_path, max_upload_mb=1)
    noisy = _noisy_png(tmp_path)

    def body_was_read(*args: object) -> int:
        raise AssertionError("an anonymous upload body was spooled")

    monkeypatch.setattr("app.api.images._copy_limited", body_was_read)
    with make_client(settings, lambda: None) as client, noisy.open("rb") as fh:
        resp = client.post("/api/images", files={"file": ("noise.png", fh, "image/png")})
    assert resp.status_code == 401
    assert resp.headers["content-type"] == "application/json"
    assert resp.json() == {"detail": "Sign in to continue."}
    assert list(settings.uploads_dir.iterdir()) == []


def test_anonymous_oversized_upload_is_a_401_not_a_413(
    anon_client: TestClient, client: TestClient
) -> None:
    headers = {
        "content-length": str(50 * 1024 * 1024),
        "content-type": "multipart/form-data; boundary=astrocaption",
    }
    resp = anon_client.post("/api/images", content=b"x", headers=headers)
    assert resp.status_code == 401 and resp.json() == {"detail": "Sign in to continue."}
    assert "MB" not in resp.text  # the upload limit is not public
    # The same declared length from the owner still trips the size guard, which is what
    # proves the header reached the middleware in the anonymous case above.
    assert client.post("/api/images", content=b"x", headers=headers).status_code == 413


def test_upload_guard_sees_through_a_root_path(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Under ``uvicorn --root-path /astro`` the ASGI path arrives prefixed; the guard must
    still refuse an anonymous upload before the body is spooled (#40)."""
    settings = make_settings(tmp_path, max_upload_mb=1)

    def body_was_read(*args: object) -> int:
        raise AssertionError("an anonymous upload body was spooled behind a root_path")

    monkeypatch.setattr("app.api.images._copy_limited", body_was_read)
    app = create_app(settings, solver_factory=lambda: None, poll_interval=0.01, solve_timeout=10)
    headers = {
        "content-length": str(50 * 1024 * 1024),
        "content-type": "multipart/form-data; boundary=astrocaption",
    }
    with TestClient(app, root_path="/astro") as client:
        resp = client.post("/astro/api/images", content=b"x", headers=headers)
        assert resp.status_code == 401 and resp.json() == {"detail": "Sign in to continue."}
        login(client, path="/astro/api/login")
        assert client.post("/astro/api/images", content=b"x", headers=headers).status_code == 413


def test_upload_too_large_without_content_length_is_refused_after_the_cap(
    tmp_path: Path,
) -> None:
    """A chunked upload carries no Content-Length; the streaming cap is the backstop."""
    settings = make_settings(tmp_path, max_upload_mb=1)
    noisy = _noisy_png(tmp_path)
    boundary = b"astrocaption-test-boundary"
    head = (
        b"--" + boundary + b"\r\n"
        b'Content-Disposition: form-data; name="file"; filename="noise.png"\r\n'
        b"Content-Type: image/png\r\n\r\n"
    )
    tail = b"\r\n--" + boundary + b"--\r\n"

    def chunks() -> Iterator[bytes]:
        yield head
        with noisy.open("rb") as fh:
            while chunk := fh.read(65536):
                yield chunk
        yield tail

    with make_client(settings, lambda: None) as client:
        login(client)
        resp = client.post(
            "/api/images",
            content=chunks(),
            headers={"content-type": f"multipart/form-data; boundary={boundary.decode()}"},
        )
    assert "content-length" not in resp.request.headers
    assert resp.status_code == 413
    assert list(settings.uploads_dir.iterdir()) == []


def test_content_length_precheck_only_guards_the_upload_route(client: TestClient) -> None:
    resp = client.get("/api/images", headers={"content-length": str(10**12)})
    assert resp.status_code == 200


def test_narrow_field_hides_hd_stars_but_lists_them(tmp_path: Path) -> None:
    settings = make_settings(tmp_path)
    pelican = write_test_image(tmp_path / "pelican.jpg", 2160, 2880)
    solver = FakeSolver(nova_result(NOVA_NARROW_FIXTURES))
    with make_client(settings, lambda: solver) as client:
        login(client)
        image_id = upload(client, pelican)["id"]
        solved = wait_for_status(client, image_id, {"solved", "failed"})
        assert solved["solve_status"] == "solved", solved["solve_error"]
        assert solved["object_count"] > 8  # nova's eight plus the local catalogue's hits (#17)
        assert solved["calibration"]["radius"] == pytest.approx(0.9965, abs=1e-3)

        objects = client.get(f"/api/images/{image_id}/objects").json()
        by_type: dict[str, list[str]] = {}
        for o in objects:
            by_type.setdefault(o["type"], []).append(o["primary_name"])
        assert by_type["ic"] == ["IC 5070"]
        assert sorted(by_type["bright"]) == ["56 Cyg", "57 Cyg"]
        assert len(by_type["hd"]) == 5 and all(n.startswith("HD ") for n in by_type["hd"])

        labels = client.get(f"/api/images/{image_id}/annotations").json()["labels"]
        enabled = {lab["object_id"] for lab in labels if lab["enabled"]}
        nova_types = {"ngc", "ic", "bright", "hd"}
        assert enabled >= {o["id"] for o in objects if o["type"] in nova_types - {"hd"}}
        assert enabled.isdisjoint({o["id"] for o in objects if o["type"] == "hd"})


def test_solve_objects_annotations_and_export(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    body = upload(client, sample_jpeg, title="Orion Belt")
    image_id = body["id"]
    solved = wait_for_status(client, image_id, {"solved", "failed"})
    assert solved["solve_status"] == "solved", solved["solve_error"]
    assert solved["object_count"] > 20  # nova's twenty plus the local catalogue's hits (#17)
    assert solved["nova_status_url"] == "https://nova.example.test/status/12345678"
    assert solved["nova_job_log_url"] == "https://nova.example.test/joblog/7654321"
    assert solved["calibration"]["ra"] == load_fixture("job_info.json")["calibration"]["ra"]

    objects = client.get(f"/api/images/{image_id}/objects").json()
    assert [o["id"] for o in objects[:20]] == list(range(1, 21))  # nova's first, as before
    assert len(objects) > 20
    m42 = objects[0]
    # The catalogue lookup appends its own names (Sh2-281) after these five (#17).
    assert (m42["primary_name"], m42["catalog_names"][:5]) == (
        "M 42",
        ["NGC 1976", "M 42", "LBN 974", "Great Orion Nebula", "Orion Nebula"],
    )
    assert m42["kind"] == "nebula"
    assert {o["kind"] for o in objects if o["type"] == "bright"} == {"star"}
    assert {o["kind"] for o in objects} <= {"galaxy", "nebula", "cluster", "star", "other"}
    assert {o["primary_name"] for o in objects} >= {"Hatysa", "Trapezium", "θ1 Ori C", "M 43"}

    ann = client.get(f"/api/images/{image_id}/annotations").json()
    assert ann["image_id"] == image_id and ann["version"] == 1
    # Of nova's twenty (ids 1..20): 8 bright stars + 9 objects with a known radius above 0.4 %
    # of the width + IC 427 and IC 428, which nova reports with radius 0 ("no size known", #9).
    # The catalogue's hits (ids above 20) follow the same radius rule (#17).
    assert sum(lab["enabled"] for lab in ann["labels"] if lab["object_id"] <= 20) == 19
    assert ann["style"]["font_file"] == "Inter-Regular.ttf"

    original = settings.data_dir / "uploads" / image_id / "original.jpg"
    before = sha256(original)
    resp = client.post(f"/api/images/{image_id}/export", json={"quality": 92, "scale": 1.0})
    assert resp.status_code == 200, resp.text
    exported = resp.json()
    assert (exported["width"], exported["height"]) == (3000, 2000) and exported["bytes"] > 0
    assert exported["encoding"] == "quality 92, 4:4:4, progressive"
    matched = client.post(f"/api/images/{image_id}/export", json={}).json()
    assert matched["encoding"].startswith("matched original JPEG tables")
    assert solved["original_format"] == "JPEG"
    assert sha256(original) == before

    download = client.get(f"/api/images/{image_id}/export")
    assert download.status_code == 200
    assert download.headers["content-type"] == "image/jpeg"
    assert 'filename="Orion-Belt-annotated.jpg"' in download.headers["content-disposition"]
    # The download name follows a rename; the file on disk is keyed by id and stays (#231).
    assert (
        client.put(f"/api/images/{image_id}/title", json={"title": "M42 Core"}).status_code == 200
    )
    renamed = client.get(f"/api/images/{image_id}/export")
    assert 'filename="M42-Core-annotated.jpg"' in renamed.headers["content-disposition"]
    with Image.open(settings.renders_dir / image_id / "annotated.jpg") as img:
        assert img.size == (3000, 2000)
    preview = client.get(exported["annotated_preview_url"])
    assert preview.status_code == 200
    with Image.open(settings.renders_dir / image_id / "annotated_preview.jpg") as img:
        assert img.size == (2048, 1365)

    half = client.post(f"/api/images/{image_id}/export", json={"scale": 0.5}).json()
    assert (half["width"], half["height"]) == (1500, 1000)
    after = client.get(f"/api/images/{image_id}").json()
    assert after["exported_at"] and after["export_url"].startswith(
        f"/api/images/{image_id}/export?v="
    )


def test_export_and_annotations_survive_a_dropped_font(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    """A stored style can outlive the bundle (a family dropped in an upgrade, issue #59)."""
    body = upload(client, sample_jpeg)
    image_id = body["id"]
    solved = wait_for_status(client, image_id, {"solved", "failed"})
    assert solved["solve_status"] == "solved", solved["solve_error"]

    db = Database(settings.db_path)
    ann = db.get_annotations(image_id)
    assert ann is not None
    gone = ann.model_copy(
        update={"style": ann.style.model_copy(update={"font_file": "Lato-Regular.ttf"})}
    )
    db.save_annotations(gone)

    fetched = client.get(f"/api/images/{image_id}/annotations").json()
    assert fetched["style"]["font_file"] == "Inter-Regular.ttf"

    resp = client.post(f"/api/images/{image_id}/export", json={})
    assert resp.status_code == 200, resp.text

    stored = db.get_annotations(image_id)
    assert stored is not None and stored.style.font_file == "Lato-Regular.ttf"

    served = client.get(f"/api/images/{image_id}/annotations").json()
    assert served["style"]["font_file"] == "Inter-Regular.ttf"
    assert served["font_fallback"] == "Lato-Regular.ttf"
    # A GET body goes straight back: the server ignores font_fallback and stores the resolved font.
    saved = client.put(f"/api/images/{image_id}/annotations", json=served)
    assert saved.status_code == 200, saved.text
    assert saved.json()["font_fallback"] is None
    updated = db.get_annotations(image_id)
    assert updated is not None and updated.style.font_file == "Inter-Regular.ttf"
    assert client.get(f"/api/images/{image_id}/annotations").json()["font_fallback"] is None


def test_default_style_for_an_image_is_size_relative_with_the_site_overrides(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, sample_jpeg: Path
) -> None:
    """``PUT /api/config``'s ``default_style`` must reach the very next request with no
    restart. The ``client``/``settings`` fixtures hand the app a fixed ``Settings`` that never
    re-reads config.json (built for speed, not for this), so this test builds its own app the
    way ``env_client`` does, with a ``FakeSolver`` so the image can still be solved."""
    data_dir = tmp_path / "data"
    data_dir.mkdir()
    monkeypatch.setenv("ASTROCAPTION_DATA_DIR", str(data_dir))
    monkeypatch.setenv("ASTROCAPTION_FONTS_DIR", str(FONTS_DIR))
    for name in ENV_ISOLATED:
        monkeypatch.delenv(name, raising=False)
    (data_dir / "config.json").write_text(
        json.dumps({"password_hash": TEST_PASSWORD_HASH, "session_secret": "s"})
    )
    app = create_app(solver_factory=lambda: FakeSolver(), poll_interval=0.01, solve_timeout=10)
    with TestClient(app) as client:
        login(client)
        body = upload(client, sample_jpeg)
        image_id = body["id"]
        solved = wait_for_status(client, image_id, {"solved", "failed"})
        assert solved["solve_status"] == "solved", solved["solve_error"]

        overrides = {"text_color": "#ff8800", "max_aliases": 4}
        assert client.put("/api/config", json={"default_style": overrides}).status_code == 200
        resp = client.get(f"/api/images/{image_id}/default-style")
        assert resp.status_code == 200, resp.text
        rec = client.get(f"/api/images/{image_id}").json()
        expected = layout.default_style(rec["width"], rec["height"], FONTS_DIR, overrides)
        assert resp.json() == expected.model_dump()
        assert client.get("/api/images/nope/default-style").status_code == 404


def test_font_not_found_error_is_a_plain_500(caplog: pytest.LogCaptureFixture) -> None:
    """If the fonts directory is missing even the built-in default, ``load_font`` raises
    ``FontNotFoundError`` out of ``export_image`` (issue #59); the handler must turn that
    into plain language rather than a bare 500, and never name a path -- only the file."""
    request = Request({"type": "http"})
    with caplog.at_level("ERROR"):
        response = asyncio.run(
            font_not_found_error(request, FontNotFoundError("Inter-Regular.ttf"))
        )
    assert response.status_code == 500
    body = json.loads(bytes(response.body))
    assert body == {
        "detail": (
            "The server's font bundle is incomplete: Inter-Regular.ttf is missing from the "
            "fonts directory. Restore the bundled fonts and restart."
        )
    }
    assert "/" not in body["detail"]
    assert any("Inter-Regular.ttf" in r.message and r.levelname == "ERROR" for r in caplog.records)


def test_export_and_resolve_conflict_while_solving(tmp_path: Path, sample_jpeg: Path) -> None:
    settings = make_settings(tmp_path)
    stuck = FakeSolver(submission_polls=10**9)
    with make_client(settings, lambda: stuck) as client:
        login(client)
        body = upload(client, sample_jpeg)
        image_id = body["id"]
        # A first solve in flight is "still being solved", not "not solved" (#68).
        doc = {"style": {}, "labels": [], "version": 1}
        for resp in (
            client.post(f"/api/images/{image_id}/export"),
            client.put(f"/api/images/{image_id}/annotations", json=doc),
            client.post(f"/api/images/{image_id}/autoarrange", json=doc),
        ):
            assert resp.status_code == 409 and resp.json()["detail"] == SOLVING_MESSAGE
        assert client.get(f"/api/images/{image_id}/export").status_code == 404
        assert client.get(f"/api/images/{image_id}/annotations").status_code == 404
        assert client.get(f"/api/images/{image_id}/objects").json() == []
        assert client.post(f"/api/images/{image_id}/solve").status_code == 409


def _backdate(settings: Settings, image_id: str, seconds: float) -> None:
    """Pretend the worker last touched the row ``seconds`` ago."""
    then = datetime.now(UTC).replace(microsecond=0) - timedelta(seconds=seconds)
    with Database(settings.db_path).connect() as conn:
        conn.execute("UPDATE images SET updated_at = ? WHERE id = ?", (then.isoformat(), image_id))


def test_resolve_escapes_an_abandoned_solving_row(tmp_path: Path, sample_jpeg: Path) -> None:
    """A row the worker left in `solving` and has not touched for a whole solve timeout (#80):
    the process restarted without re-queueing it, or the last-resort guard dropped it. Re-solve
    takes it back. A row the worker is still on, or has queued, stays refused however old."""
    settings = make_settings(tmp_path)
    stuck = FakeSolver(submission_polls=10**9)
    with make_client(settings, lambda: stuck) as client:
        login(client)
        current = upload(client, sample_jpeg)["id"]
        wait_for_status(client, current, {"solving"})
        db = Database(settings.db_path)
        orphan = seed_image(settings, db, image_id="orphan")
        db.update_image(orphan.id, {"solve_status": SolveStatus.SOLVING})

        # Fresh: both refused the usual way.
        for image_id in (current, orphan.id):
            resp = client.post(f"/api/images/{image_id}/solve")
            assert resp.status_code == 409 and resp.json()["detail"] == IN_PROGRESS_MESSAGE

        # Older than the worker's timeout (10 s in make_client).
        _backdate(settings, current, 11)
        _backdate(settings, orphan.id, 11)
        resp = client.post(f"/api/images/{current}/solve")
        assert resp.status_code == 409 and resp.json()["detail"] == IN_PROGRESS_MESSAGE
        resp = client.post(f"/api/images/{orphan.id}/solve")
        assert resp.status_code == 200, resp.text
        assert resp.json()["solve_status"] == "pending"
        # Queued behind the stuck one now: refused again, old or not.
        _backdate(settings, orphan.id, 11)
        assert client.post(f"/api/images/{orphan.id}/solve").status_code == 409


def _solver_sequence(*solvers: FakeSolver) -> Callable[[], FakeSolver]:
    """A solver factory that hands out ``solvers`` in order (one per solve) and then the last."""
    queue = list(solvers)

    def factory() -> FakeSolver:
        return queue.pop(0) if len(queue) > 1 else queue[0]

    return factory


def test_never_solved_idle_image_is_404_for_export_like_get_and_put(
    tmp_path: Path, sample_jpeg: Path
) -> None:
    """#68: one gate. A row that was never solved (no key, so the first solve failed) has no
    layout: GET, PUT and export all say so with the same 404."""
    settings = make_settings(tmp_path)
    with make_client(settings, lambda: None) as client:
        login(client)
        image_id = upload(client, sample_jpeg)["id"]
        assert wait_for_status(client, image_id, {"solved", "failed"})["solve_status"] == "failed"
        doc = {"style": {}, "labels": [], "version": 1}
        for resp in (
            client.get(f"/api/images/{image_id}/annotations"),
            client.put(f"/api/images/{image_id}/annotations", json=doc),
            client.post(f"/api/images/{image_id}/autoarrange", json=doc),
            client.post(f"/api/images/{image_id}/export"),
        ):
            assert resp.status_code == 404 and resp.json()["detail"] == NOT_SOLVED_MESSAGE


def test_resolve_in_flight_serves_the_old_layout_read_only(
    tmp_path: Path, sample_jpeg: Path
) -> None:
    """#68: during a re-solve the editor shows the previous layout read-only (SPEC § 6):
    GET serves it, PUT and export are refused with the same 409."""
    settings = make_settings(tmp_path)
    stuck = FakeSolver(submission_polls=10**9)
    with make_client(settings, _solver_sequence(FakeSolver(), stuck)) as client:
        login(client)
        image_id = upload(client, sample_jpeg)["id"]
        assert wait_for_status(client, image_id, {"solved", "failed"})["solve_status"] == "solved"
        before = client.get(f"/api/images/{image_id}/annotations").json()
        assert client.post(f"/api/images/{image_id}/solve").status_code == 200
        assert client.get(f"/api/images/{image_id}/annotations").json() == before
        for resp in (
            client.put(f"/api/images/{image_id}/annotations", json=before),
            client.post(f"/api/images/{image_id}/export"),
        ):
            assert resp.status_code == 409 and resp.json()["detail"] == SOLVING_MESSAGE


def test_failed_resolve_leaves_the_previous_layout_editable_and_exportable(
    tmp_path: Path, sample_jpeg: Path
) -> None:
    """#68: a failed re-solve keeps the previous objects and layout (SPEC § 5), so export must
    accept them exactly as PUT does."""
    settings = make_settings(tmp_path)
    with make_client(settings, _solver_sequence(FakeSolver(), FakeSolver(fail=True))) as client:
        login(client)
        image_id = upload(client, sample_jpeg)["id"]
        assert wait_for_status(client, image_id, {"solved", "failed"})["solve_status"] == "solved"
        assert client.post(f"/api/images/{image_id}/solve").status_code == 200
        assert wait_for_status(client, image_id, {"solved", "failed"})["solve_status"] == "failed"
        doc = client.get(f"/api/images/{image_id}/annotations").json()
        assert client.put(f"/api/images/{image_id}/annotations", json=doc).status_code == 200
        resp = client.post(f"/api/images/{image_id}/export")
        assert resp.status_code == 200, resp.text
        assert client.get(f"/api/images/{image_id}/export").status_code == 200


def test_failed_solve_then_resolve_with_hints(tmp_path: Path, sample_jpeg: Path) -> None:
    settings = make_settings(tmp_path)
    solver = FakeSolver(fail=True)
    with make_client(settings, lambda: solver) as client:
        login(client)
        body = upload(client, sample_jpeg)
        failed = wait_for_status(client, body["id"], {"solved", "failed"})
        assert failed["solve_status"] == "failed"
        assert "could not solve" in failed["solve_error"]
        assert failed["nova_status_url"] and failed["nova_job_log_url"]

        solver.fail = False
        resp = client.post(
            f"/api/images/{body['id']}/solve", json={"focal_length_mm": 400, "pixel_size_um": 3.76}
        )
        assert resp.status_code == 200 and resp.json()["solve_status"] == "pending"
        solved = wait_for_status(client, body["id"], {"solved", "failed"})
        assert solved["solve_status"] == "solved" and solved["solve_error"] is None
        assert solver.requests[-1].scale_arcsec_per_px is not None
        assert abs(solver.requests[-1].scale_arcsec_per_px - 206.265 * 3.76 / 400) < 1e-9


def test_check_again_resumes_a_timed_out_job_without_a_second_upload(
    tmp_path: Path, sample_jpeg: Path
) -> None:
    """The one resumable failure: the deadline passed while nova was still working. A tiny
    ``solve_timeout`` and a job that never finishes reproduce it without waiting 15 minutes."""
    settings = make_settings(tmp_path)
    solver = FakeSolver(job_polls=10_000)
    app = create_app(
        settings, solver_factory=lambda: solver, poll_interval=0.01, solve_timeout=0.05
    )
    with TestClient(app) as client:
        login(client)
        body = upload(client, sample_jpeg)
        failed = wait_for_status(client, body["id"], {"solved", "failed"})
        assert failed["solve_status"] == "failed"
        assert failed["solve_error"] is not None and failed["solve_error"].startswith("Timed out")
        assert failed["nova_submission_id"] == 12345678
        assert failed["nova_job_id"] == 7654321
        assert failed["check_available"] is True
        stored = Database(settings.db_path).get_image(body["id"])
        assert stored is not None and stored.solve_failure == "timeout"

        solver.job_polls = 1  # nova finished it in the meantime
        resp = client.post(f"/api/images/{body['id']}/check")
        assert resp.status_code == 200, resp.text
        assert resp.json()["solve_status"] == "solving"
        assert resp.json()["solve_error"] is None
        assert resp.json()["nova_submission_id"] == 12345678

        solved = wait_for_status(client, body["id"], {"solved", "failed"})
        assert solved["solve_status"] == "solved", solved["solve_error"]
        assert solved["check_available"] is False
        # Nothing was uploaded again and the stored job id spared the submission poll.
        assert len(solver.requests) == 1
        assert solver.submission_poll_count == 1
        assert solved["nova_submission_id"] == 12345678
        assert solved["nova_job_id"] == 7654321
        stored = Database(settings.db_path).get_image(body["id"])
        assert stored is not None and stored.solve_failure is None


def test_check_again_is_not_offered_after_nova_reported_a_failure(
    tmp_path: Path, sample_jpeg: Path
) -> None:
    """nova answered FAILURE: the job is finished and unsolvable, so resuming it would only
    re-report the same thing. Re-solve (with hints) is the way forward."""
    settings = make_settings(tmp_path)
    solver = FakeSolver(fail=True)
    with make_client(settings, lambda: solver) as client:
        login(client)
        body = upload(client, sample_jpeg)
        failed = wait_for_status(client, body["id"], {"solved", "failed"})
        assert failed["solve_status"] == "failed"
        assert failed["nova_submission_id"] == 12345678  # the ids are still on the row
        assert failed["check_available"] is False
        resp = client.post(f"/api/images/{body['id']}/check")
        assert resp.status_code == 409
        assert resp.json()["detail"] == NOT_RESUMABLE_MESSAGE
        assert len(solver.requests) == 1  # and nothing was re-submitted


def test_check_again_is_refused_when_there_is_nothing_to_check(
    tmp_path: Path, sample_jpeg: Path
) -> None:
    settings = make_settings(tmp_path)
    # No solver at all: the row fails before nova ever sees it, so it has no ids.
    with make_client(settings, lambda: None) as client:
        login(client)
        body = upload(client, sample_jpeg)
        failed = wait_for_status(client, body["id"], {"solved", "failed"})
        assert failed["solve_status"] == "failed" and failed["nova_submission_id"] is None
        assert failed["check_available"] is False
        resp = client.post(f"/api/images/{body['id']}/check")
        assert resp.status_code == 409
        assert resp.json()["detail"] == NOT_RESUMABLE_MESSAGE
        assert client.post("/api/images/nope/check").status_code == 404


def test_check_again_is_refused_while_busy_or_solved(client: TestClient, sample_jpeg: Path) -> None:
    body = upload(client, sample_jpeg)
    solved = wait_for_status(client, body["id"], {"solved", "failed"})
    assert solved["solve_status"] == "solved"
    resp = client.post(f"/api/images/{body['id']}/check")
    assert resp.status_code == 409 and resp.json()["detail"] == ALREADY_SOLVED_MESSAGE
    # Queue a re-solve, then the row is busy.
    assert client.post(f"/api/images/{body['id']}/solve").status_code == 200
    resp = client.post(f"/api/images/{body['id']}/check")
    assert resp.status_code == 409 and resp.json()["detail"] == IN_PROGRESS_MESSAGE
    wait_for_status(client, body["id"], {"solved", "failed"})


def test_missing_key_gives_guidance(tmp_path: Path, sample_jpeg: Path) -> None:
    settings = make_settings(tmp_path)
    with make_client(settings, lambda: None) as client:
        login(client)
        body = upload(client, sample_jpeg)
        failed = wait_for_status(client, body["id"], {"solved", "failed"})
        assert failed["solve_status"] == "failed" and "NOVA_API_KEY" in failed["solve_error"]


def test_delete_removes_row_and_files(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    body = upload(client, sample_jpeg)
    wait_for_status(client, body["id"], {"solved", "failed"})
    client.post(f"/api/images/{body['id']}/export")
    assert client.delete(f"/api/images/{body['id']}").status_code == 204
    assert client.get(f"/api/images/{body['id']}").status_code == 404
    assert client.delete(f"/api/images/{body['id']}").status_code == 404
    assert not (settings.uploads_dir / body["id"]).exists()
    assert not (settings.renders_dir / body["id"]).exists()


def test_unknown_image_404(client: TestClient) -> None:
    assert client.get("/api/images/nope").status_code == 404
    assert client.get("/api/images/nope/files/preview").status_code == 404
    assert client.post("/api/images/nope/solve").status_code == 404


def test_spa_is_served_when_built(tmp_path: Path) -> None:
    static = tmp_path / "static"
    (static / "assets").mkdir(parents=True)
    (static / "index.html").write_text("<html>spa</html>")
    (static / "assets" / "app.js").write_text("console.log(1)")
    settings = make_settings(tmp_path, static_dir=static)
    with make_client(settings, lambda: None) as client:
        assert client.get("/").text == "<html>spa</html>"
        assert client.get("/some/client/route").text == "<html>spa</html>"
        assert client.get("/assets/app.js").text == "console.log(1)"
        assert client.get("/api/does-not-exist").status_code == 404


def test_png_upload_is_accepted(client: TestClient, tmp_path: Path) -> None:
    png = write_test_image(tmp_path / "field.png", 800, 600, fmt="PNG")
    body = upload(client, png)
    assert body["original_name"] == "field.png"
    assert body["original_format"] == "PNG"
    assert client.get(body["original_url"]).headers["content-type"] == "image/png"


def test_png_named_jpg_is_stored_by_content(
    client: TestClient, settings: Settings, tmp_path: Path
) -> None:
    disguised = write_test_image(tmp_path / "disguised.jpg", 100, 80, fmt="PNG")
    body = upload(client, disguised)
    assert body["original_format"] == "PNG"
    assert (settings.uploads_dir / body["id"] / "original.png").is_file()
    assert not (settings.uploads_dir / body["id"] / "original.upload").exists()
    assert client.get(body["original_url"]).headers["content-type"] == "image/png"


def test_resolve_persists_hints_on_the_row(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    body = upload(client, sample_jpeg)
    wait_for_status(client, body["id"], {"solved", "failed"})
    resp = client.post(
        f"/api/images/{body['id']}/solve", json={"focal_length_mm": 400, "pixel_size_um": 3.76}
    )
    assert resp.status_code == 200
    row = Database(settings.db_path).get_image(body["id"])
    assert row is not None and row.solve_hints is not None
    assert row.solve_hints.focal_length_mm == 400
    assert wait_for_status(client, body["id"], {"solved", "failed"})["solve_status"] == "solved"


def test_resolve_refuses_a_partial_position_hint(client: TestClient, sample_jpeg: Path) -> None:
    """#29: centre RA, Dec and radius only mean something together; the 422 says so without
    echoing the submitted numbers."""
    body = upload(client, sample_jpeg)
    wait_for_status(client, body["id"], {"solved", "failed"})
    resp = client.post(f"/api/images/{body['id']}/solve", json={"center_ra": 83.8})
    assert resp.status_code == 422
    assert "together" in resp.json()["detail"]
    assert "83.8" not in resp.text
    resp = client.post(f"/api/images/{body['id']}/solve", json={"downsample_factor": 3.5})
    assert resp.status_code == 422
    assert "whole number" in resp.json()["detail"]


def test_resolve_stores_downsample_and_position_hints(
    client: TestClient, settings: Settings, sample_jpeg: Path
) -> None:
    body = upload(client, sample_jpeg)
    wait_for_status(client, body["id"], {"solved", "failed"})
    hints = {"downsample_factor": 2, "center_ra": 83.8, "center_dec": -5.4, "radius_deg": 3}
    resp = client.post(f"/api/images/{body['id']}/solve", json=hints)
    assert resp.status_code == 200, resp.text
    row = Database(settings.db_path).get_image(body["id"])
    assert row is not None and row.solve_hints is not None
    assert row.solve_hints.model_dump(exclude_none=True) == {**hints, "scale_tolerance_pct": 20.0}
    assert wait_for_status(client, body["id"], {"solved", "failed"})["solve_status"] == "solved"


def test_health_reflects_a_key_added_after_start(env_client: tuple[TestClient, Path]) -> None:
    client, data_dir = env_client
    assert client.get("/api/health").json()["setup_required"] is True
    assert client.get("/api/config").status_code == 401
    (data_dir / "config.json").write_text(
        json.dumps({"password_hash": TEST_PASSWORD_HASH, "session_secret": "s"})
    )
    assert client.get("/api/health").json()["setup_required"] is False
    login(client)
    assert client.get("/api/config").json()["nova_api_key_set"] is False
    (data_dir / "config.json").write_text(
        json.dumps(
            {"password_hash": TEST_PASSWORD_HASH, "session_secret": "s", "nova_api_key": "k"}
        )
    )
    assert client.get("/api/config").json()["nova_api_key_set"] is True


def test_truncated_jpeg_is_rejected_cleanly(
    client: TestClient, settings: Settings, tmp_path: Path
) -> None:
    whole = write_test_image(tmp_path / "whole.jpg", 1200, 800)
    truncated = tmp_path / "cut.jpg"
    truncated.write_bytes(whole.read_bytes()[: whole.stat().st_size * 6 // 10])
    with truncated.open("rb") as fh:
        resp = client.post("/api/images", files={"file": ("cut.jpg", fh, "image/jpeg")})
    assert resp.status_code == 415
    assert "truncated or corrupt" in resp.json()["detail"]
    assert list(settings.uploads_dir.iterdir()) == []


def test_upload_files_are_removed_when_the_row_cannot_be_written(
    tmp_path: Path, sample_jpeg: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = make_settings(tmp_path)

    def boom(self: Database, rec: object) -> None:
        raise RuntimeError("database is locked")

    monkeypatch.setattr(Database, "insert_image", boom)
    app = create_app(settings, solver_factory=lambda: None, poll_interval=0.01)
    with TestClient(app, raise_server_exceptions=False) as client, sample_jpeg.open("rb") as fh:
        login(client)
        resp = client.post("/api/images", files={"file": ("orion.jpg", fh, "image/jpeg")})
        assert resp.status_code == 500
        assert list(settings.uploads_dir.iterdir()) == []


def test_health_reports_a_broken_config_file(env_client: tuple[TestClient, Path]) -> None:
    client, data_dir = env_client
    (data_dir / "config.json").write_text('{"nova_api_key": "k",')
    body = client.get("/api/health").json()
    assert body["setup_required"] is False and body["authenticated"] is False
    assert body["config_error"] == f"config.json is not valid JSON; {CONFIG_FIX_HINT}"
    # No raw exception text and no server path reaches the page (CLAUDE.md).
    assert "line 1" not in body["config_error"] and str(data_dir) not in body["config_error"]
    broken = client.post("/api/setup", json={"password": "hunter2hunter2"})
    assert broken.status_code == 409 and broken.json() == {"detail": body["config_error"]}
    (data_dir / "config.json").write_text(
        json.dumps(
            {"password_hash": TEST_PASSWORD_HASH, "session_secret": "s", "nova_api_key": "k"}
        )
    )
    body = client.get("/api/health").json()
    assert body["setup_required"] is False and body["config_error"] is None


def test_the_worker_gets_the_solve_knobs_from_the_settings(tmp_path: Path) -> None:
    """``create_app``'s two ``None`` defaults mean "whatever the environment put in Settings"
    (parsed in config.py; test_config.py covers the parsing itself)."""
    settings = make_settings(tmp_path, solve_timeout_seconds=8.0, solve_poll_seconds=0.5)
    app = create_app(settings, solver_factory=lambda: None)
    assert app.state.worker.timeout == 8.0 and app.state.worker.poll_interval == 0.5


def test_object_kind_follows_the_catalogue_source() -> None:
    """Looked-up objects (#17) report the kind of their source; nova's keep the names-table rule."""
    from app.api.images import _object_out

    def out(names: list[str], type_: str) -> str:
        obj = SolveObject(id=1, catalog_names=names, type=type_, x=0, y=0, radius=1)
        return _object_out(obj, "popular").kind

    assert out(["PGC 5"], "pgc") == "galaxy"
    assert out(["B 33"], "barnard") == "nebula"
    assert out(["ι Ori"], "bright") == "star"
    assert out(["NGC 1976", "M 42"], "ngc") == "nebula"


def test_objects_endpoint_reports_the_stored_kind(
    client: TestClient, sample_jpeg: Path, settings: Settings
) -> None:
    """The editor's chips read the column the kind filter uses, so the two cannot disagree. A
    kind changed in the database (as the startup pass does after a names-table update) is what
    the endpoint reports, not a recomputation."""
    image_id = upload(client, sample_jpeg)["id"]
    assert wait_for_status(client, image_id, {"solved", "failed"})["solve_status"] == "solved"
    objects = client.get(f"/api/images/{image_id}/objects").json()
    assert objects[0]["kind"] == "nebula"  # M 42, from the column
    with Database(settings.db_path).connect() as conn:
        conn.execute(
            "UPDATE objects SET kind = 'cluster' WHERE image_id = ? AND id = 1", (image_id,)
        )
    assert client.get(f"/api/images/{image_id}/objects").json()[0]["kind"] == "cluster"


def test_list_images_filters_by_kind_and_upload_day(client: TestClient, sample_jpeg: Path) -> None:
    image_id = upload(client, sample_jpeg)["id"]
    assert wait_for_status(client, image_id, {"solved", "failed"})["solve_status"] == "solved"
    created = client.get(f"/api/images/{image_id}").json()["created_at"][:10]  # the UTC day

    def ids(**params: str) -> list[str]:
        return list_ids(client, "/api/images", **params)

    assert ids(kind="nebula") == [image_id]  # M 42
    assert ids(kind="star") == [image_id]  # nova's bright rows
    assert ids(kind="galaxy") == [image_id]  # NGC 1924 and a PGC row from the local catalogue
    assert ids(kind="cluster") == []
    assert ids(since=created, until=created) == [image_id]
    assert ids(until="2000-01-01") == []
    assert ids(since="2999-01-01") == []
    assert ids(kind="nebula", q="orion", since=created) == [image_id]
    resp = client.get("/api/images", params={"kind": "stars"})
    assert resp.status_code == 422
    assert resp.json()["detail"].startswith("kind: must be one of")
    # A hand-edited date says what shape the API wants, not the generic "is not valid".
    for bad in (
        {"since": "yesterday"},
        {"until": "2026-13-01"},
        {"since": "16/10/2026"},
        {"until": "0000-01-01"},
    ):
        resp = client.get("/api/images", params=bad)
        assert resp.status_code == 422, bad
        assert "Traceback" not in resp.text and "/home/" not in resp.text
        (param,) = bad
        assert resp.json()["detail"] == f"{param}: must be a day as YYYY-MM-DD", bad


def test_list_images_until_the_last_possible_day_is_not_an_error(client: TestClient) -> None:
    assert client.get("/api/images", params={"until": "9999-12-31"}).status_code == 200
    assert client.get("/api/gallery", params={"until": "9999-12-31"}).status_code == 200


def test_startup_reclassifies_stored_kinds_against_the_current_names_table(
    settings: Settings, sample_jpeg: Path
) -> None:
    """The Objects tab and the kind filter read the stored kind; a names-table update ships with
    a release, so every start re-checks the stored kinds against it (no re-solve needed)."""
    db = Database(settings.db_path)
    rec = seed_image(settings, db, "stale-kind")
    db.replace_objects(
        rec.id,
        [SolveObject(id=1, catalog_names=["NGC 1976", "M 42"], type="ngc", x=1, y=1, radius=1)],
    )
    with db.connect() as conn:
        conn.execute("UPDATE objects SET kind = 'other' WHERE image_id = ?", (rec.id,))
    with make_client(settings, lambda: None) as fresh:
        login(fresh)
        assert fresh.get(f"/api/images/{rec.id}/objects").json()[0]["kind"] == "nebula"


def test_rename_sets_the_title_and_a_no_op_leaves_updated_at_alone(
    client: TestClient, sample_jpeg: Path, settings: Settings
) -> None:
    image = wait_for_status(client, upload(client, sample_jpeg, title="Orion")["id"], {"solved"})
    _backdate(settings, image["id"], 5)  # the stamps have whole-second resolution
    solved_at = client.get(f"/api/images/{image['id']}").json()["updated_at"]
    resp = client.put(f"/api/images/{image['id']}/title", json={"title": "  Orion Belt  "})
    assert resp.status_code == 200, resp.text
    assert resp.json()["title"] == "Orion Belt"
    assert resp.json()["updated_at"] > solved_at
    stamped = client.get(f"/api/images/{image['id']}").json()["updated_at"]
    # The same name again changes nothing, so the row is not stamped (#231).
    again = client.put(f"/api/images/{image['id']}/title", json={"title": "Orion Belt"})
    assert again.status_code == 200
    assert again.json()["updated_at"] == stamped
    # The list and the search see the new name at once.
    assert [
        i["title"] for i in client.get("/api/images", params={"q": "belt"}).json()["items"]
    ] == ["Orion Belt"]


def test_rename_refuses_an_empty_or_overlong_title_and_an_unknown_image(
    client: TestClient, anon_client: TestClient, sample_jpeg: Path, settings: Settings
) -> None:
    image = upload(client, sample_jpeg, title="Orion")
    for bad, sentence in (
        ("", "title: must not be blank"),
        ("   ", "title: must not be blank"),
        ("x" * 201, "title: must be at most 200 characters long"),
    ):
        resp = client.put(f"/api/images/{image['id']}/title", json={"title": bad})
        assert (resp.status_code, resp.json()["detail"]) == (422, sentence), bad
    assert client.get(f"/api/images/{image['id']}").json()["title"] == "Orion"
    # The cap applies to the trimmed name: padding around 200 characters is not "too long".
    padded = client.put(f"/api/images/{image['id']}/title", json={"title": "  " + "y" * 200 + "  "})
    assert padded.status_code == 200, padded.text
    assert padded.json()["title"] == "y" * 200
    assert client.put("/api/images/nope/title", json={"title": "Orion"}).status_code == 404
    # While a solve is queued or running the row's updated_at is the solve's clock (abandonment,
    # the card's "stuck" rule): the name still lands, but without the stamp. The upload's own
    # solve has to be over first: finishing between the two reads below, it would move the stamp
    # itself (seen once in 200 runs under load).
    wait_for_status(client, image["id"], {"solved"})
    Database(settings.db_path).update_image(image["id"], {"solve_status": SolveStatus.SOLVING})
    before = client.get(f"/api/images/{image['id']}").json()["updated_at"]
    resp = client.put(f"/api/images/{image['id']}/title", json={"title": "Belt"})
    assert resp.status_code == 200, resp.text
    assert (resp.json()["title"], resp.json()["updated_at"]) == ("Belt", before)
    assert (
        anon_client.put(f"/api/images/{image['id']}/title", json={"title": "Orion"}).status_code
        == 401
    )


def test_list_images_filters_by_catalogue_entry(client: TestClient, sample_jpeg: Path) -> None:
    """`entry=collection:designation` (#302), matched like a name and combined with the rest."""
    image_id = upload(client, sample_jpeg)["id"]
    assert wait_for_status(client, image_id, {"solved", "failed"})["solve_status"] == "solved"

    def ids(**params: str) -> list[str]:
        return list_ids(client, "/api/images", **params)

    assert ids(entry="messier:M 42") == [image_id]
    assert ids(entry="messier:m42") == [image_id]
    assert ids(entry="messier:Messier 42") == [image_id]
    assert ids(entry="messier:M 1") == []  # a real entry this field does not hold
    assert ids(entry="messier:M 42", kind="nebula", q="orion") == [image_id]
    assert ids(entry="messier:M 42", kind="cluster") == []
    assert ids(entry="Messier : M 42") == [image_id]  # the key is matched as loosely
    with client.app.state.db.connect() as conn:  # type: ignore[attr-defined]
        conn.execute("UPDATE images SET solve_status = 'failed' WHERE id = ?", (image_id,))
    assert ids(entry="messier:M 42") == []  # a failed re-solve keeps its rows but is not listed


@pytest.mark.parametrize(
    "value",
    ["messier", "ngc:NGC 1976", "messier:M 111", "caldwell:M 42", ":", "", "messier:", "m" * 300],
)
def test_a_bad_entry_value_is_a_422_with_a_plain_message(client: TestClient, value: str) -> None:
    for path in ("/api/images", "/api/gallery"):
        resp = client.get(path, params={"entry": value})
        assert resp.status_code == 422, (path, value)
        assert resp.json() == {"detail": "Unknown catalogue entry."}
