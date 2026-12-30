from __future__ import annotations

import hashlib
import json
import logging
import os
import stat
import threading
from collections.abc import Mapping
from pathlib import Path

import pytest

from app.auth import (
    PasswordNotStored,
    PasswordRefused,
    require_setup,
    set_owner_password,
    verify_password,
)
from app.config import (
    CONFIG_FIX_HINT,
    DEFAULT_POLL_SECONDS,
    DEFAULT_SOLVE_TIMEOUT_SECONDS,
    ConfigError,
    Equipment,
    ObserverSite,
    Settings,
    SettingsSource,
    _merge_and_write,
    config_write_lock,
    load_settings,
    update_config,
)
from tests.conftest import env_for


def test_settings_without_config_file_require_setup(tmp_path: Path) -> None:
    s = load_settings(env_for(tmp_path))
    assert s.password_hash is None and s.session_secret is None
    assert s.setup_required is True and s.auth_ready is False
    assert s.trust_proxy is False and s.locked_by == {}


def test_settings_read_auth_fields_and_env_locks(tmp_path: Path) -> None:
    (tmp_path / "config.json").write_text(
        json.dumps({"password_hash": "scrypt$x", "session_secret": "s", "site_title": "File"})
    )
    s = load_settings(
        env_for(tmp_path, TRUST_PROXY="1", ASTROCAPTION_SITE_TITLE="Env", NOVA_API_KEY="k")
    )
    assert (s.password_hash, s.session_secret) == ("scrypt$x", "s")
    assert s.setup_required is False and s.auth_ready is True
    assert s.trust_proxy is True
    assert s.site_title == "Env" and set(s.locked_by) == {"site_title", "nova_api_key"}
    assert "scrypt$x" not in repr(s)  # both secrets are repr=False


def test_corrupt_config_is_not_setup_required(tmp_path: Path) -> None:
    (tmp_path / "config.json").write_text("{not json")
    s = load_settings(env_for(tmp_path))
    assert s.config_error and s.setup_required is False and s.auth_ready is False
    assert "not valid JSON" in s.config_error


def test_config_error_is_a_fixed_sentence_and_the_reason_only_reaches_the_log(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """No raw exception text and no server path in what the API may show (CLAUDE.md)."""
    (tmp_path / "config.json").write_text('{"nova_api_key": "k",')
    with caplog.at_level(logging.WARNING, logger="app.config"):
        s = load_settings(env_for(tmp_path))
    assert s.config_error == f"config.json is not valid JSON; {CONFIG_FIX_HINT}"
    assert "run setup again" in s.config_error
    assert "line 1" not in s.config_error and "char" not in s.config_error
    assert str(tmp_path) not in s.config_error
    assert "Expecting" in caplog.text and str(tmp_path) in caplog.text  # the detail is logged

    (tmp_path / "config.json").write_text("[1, 2]")
    assert (
        load_settings(env_for(tmp_path)).config_error
        == f"config.json must contain a JSON object; {CONFIG_FIX_HINT}"
    )


@pytest.mark.parametrize("present", ["password_hash", "session_secret"])
def test_half_written_config_reopens_setup(
    tmp_path: Path, present: str, caplog: pytest.LogCaptureFixture
) -> None:
    """One half cannot authenticate anybody; setup runs again and writes both."""
    (tmp_path / "config.json").write_text(json.dumps({present: "value", "site_title": "Half"}))
    with caplog.at_level(logging.WARNING, logger="app.config"):
        s = load_settings(env_for(tmp_path))
    assert s.setup_required is True and s.auth_ready is False and s.config_error is None
    assert "session_secret" in caplog.text and "value" not in caplog.text

    set_owner_password(SettingsSource(env=env_for(tmp_path)), "hunter2hunter2")
    after = load_settings(env_for(tmp_path))
    assert after.auth_ready and after.setup_required is False
    assert after.password_hash and verify_password("hunter2hunter2", after.password_hash)
    assert after.site_title == "Half"  # the rest of the file is merged, not dropped


def test_update_config_merges_atomically_with_private_mode(tmp_path: Path) -> None:
    path = tmp_path / "config.json"
    update_config(path, {"site_title": "One", "nova_api_key": "k"})
    update_config(path, {"site_title": "Two", "nova_api_key": None, "extra": [1, 2]})
    assert json.loads(path.read_text()) == {"site_title": "Two", "extra": [1, 2]}
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    # Only the file and the (empty) lock handle survive: no temp file is left behind.
    assert sorted(os.listdir(tmp_path)) == ["config.json", "config.json.lock"]
    assert (tmp_path / "config.json.lock").read_bytes() == b""


def test_update_config_serialises_two_writers(tmp_path: Path) -> None:
    """The CLI is a second process on the same file; neither writer may lose the other's key."""
    path = tmp_path / "config.json"
    errors: list[BaseException] = []

    def hammer(key: str) -> None:
        try:
            for i in range(10):
                update_config(path, {key: i})
                assert set(json.loads(path.read_text())) <= {"a", "b"}
        except BaseException as exc:  # noqa: BLE001 - re-raised on the main thread below
            errors.append(exc)

    threads = [threading.Thread(target=hammer, args=(key,)) for key in ("a", "b")]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == []
    assert json.loads(path.read_text()) == {"a": 9, "b": 9}


def test_update_config_creates_a_missing_data_dir(tmp_path: Path) -> None:
    """First-run setup on a fresh volume: config.json's directory may not exist yet."""
    path = tmp_path / "data" / "nested" / "config.json"
    update_config(path, {"site_title": "One"})
    assert json.loads(path.read_text()) == {"site_title": "One"}


def test_update_config_ignores_a_leftover_lock_file(tmp_path: Path) -> None:
    """A lock file from a killed run is just a handle; it must not block or corrupt a write."""
    path = tmp_path / "config.json"
    lock = tmp_path / "config.json.lock"
    lock.write_text("stale")
    update_config(path, {"site_title": "One"})
    assert json.loads(path.read_text()) == {"site_title": "One"}


def test_update_config_refuses_to_overwrite_a_corrupt_file(tmp_path: Path) -> None:
    path = tmp_path / "config.json"
    path.write_text("{oops")
    with pytest.raises(ConfigError) as caught:
        update_config(path, {"site_title": "x"})
    assert caught.value.public == f"config.json is not valid JSON; {CONFIG_FIX_HINT}"
    assert str(path) in caught.value.detail  # the path is for the log, never for the public
    assert path.read_text() == "{oops"


def test_update_config_flushes_the_bytes_and_the_rename(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A power cut right after setup must not leave an empty or missing config.json."""
    synced: list[str] = []
    real_fsync = os.fsync

    def record(fd: int) -> None:
        synced.append("dir" if stat.S_ISDIR(os.fstat(fd).st_mode) else "file")
        real_fsync(fd)

    monkeypatch.setattr(os, "fsync", record)
    update_config(tmp_path / "config.json", {"site_title": "One"})
    assert synced == ["file", "dir"]


def test_update_config_survives_a_chmod_that_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Some volume mounts (and Windows bind mounts) refuse chmod; the write still counts."""

    def refuse(*args: object, **kwargs: object) -> None:
        raise PermissionError("read-only filesystem")

    monkeypatch.setattr(os, "chmod", refuse)
    path = tmp_path / "config.json"
    with caplog.at_level(logging.WARNING, logger="app.config"):
        update_config(path, {"site_title": "One"})
    assert json.loads(path.read_text()) == {"site_title": "One"}
    assert "could not restrict permissions on config.json" in caplog.text


def test_set_owner_password_writes_hash_secret_and_optional_fields(tmp_path: Path) -> None:
    source = SettingsSource(env=env_for(tmp_path))
    written = set_owner_password(source, "hunter2hunter2", nova_api_key="  key  ", site_title="")
    assert written.before.setup_required is True
    after = load_settings(env_for(tmp_path))
    assert after.auth_ready and after.setup_required is False
    assert after.password_hash and verify_password("hunter2hunter2", after.password_hash)
    assert after.session_secret and len(after.session_secret) >= 32
    assert after.nova_api_key == "key" and after.site_title == "AstroCaption"
    written = json.loads((tmp_path / "config.json").read_text())
    assert "site_title" not in written and "password" not in written


def test_set_owner_password_skips_fields_pinned_by_the_environment(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    source = SettingsSource(env=env_for(tmp_path, NOVA_API_KEY="from-env"))
    assert set(source.current().locked_by) == {"nova_api_key"}
    with caplog.at_level(logging.INFO, logger="app.auth"):
        set_owner_password(source, "hunter2hunter2", nova_api_key="typed-key", site_title="My Sky")
    written = json.loads((tmp_path / "config.json").read_text())
    assert "nova_api_key" not in written
    assert written["site_title"] == "My Sky"
    assert "setup: nova_api_key ignored, pinned by the environment" in caplog.text
    assert "typed-key" not in caplog.text and "site_title ignored" not in caplog.text


def test_set_owner_password_decides_and_writes_under_the_config_lock(tmp_path: Path) -> None:
    """The CLI and the app are two processes on one file (#49): while one holds the lock, the
    other's read, decision and write all wait, so a decision is never taken on a stale read."""
    path = tmp_path / "config.json"
    source = SettingsSource(env=env_for(tmp_path))
    done = threading.Event()

    def write() -> None:
        set_owner_password(source, "hunter2hunter2", precondition=require_setup)
        done.set()

    with config_write_lock(path):
        worker = threading.Thread(target=write)
        worker.start()
        assert not done.wait(0.3)  # still waiting on the lock
        assert not path.exists()  # and has read nothing it could have decided on
    worker.join(5)
    assert done.is_set()
    assert load_settings(env_for(tmp_path)).auth_ready


def test_set_owner_password_refuses_on_what_the_file_holds_now(tmp_path: Path) -> None:
    """Setup completed (by the CLI, say) since the caller last looked: the precondition sees
    the fresh file and nothing is written - not even a new session secret."""
    source = SettingsSource(env=env_for(tmp_path))
    set_owner_password(source, "hunter2hunter2")
    before = (tmp_path / "config.json").read_bytes()
    with pytest.raises(PasswordRefused, match="already set"):
        set_owner_password(source, "another-password", precondition=require_setup)
    assert (tmp_path / "config.json").read_bytes() == before
    (tmp_path / "config.json").write_text("{nope")
    with pytest.raises(ConfigError):
        set_owner_password(source, "another-password")
    assert (tmp_path / "config.json").read_text() == "{nope"


def test_set_owner_password_reports_a_read_back_that_is_not_what_it_wrote(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The write landed but the file reads back without the pair (an I/O fault, or a writer
    that bypassed the lock): the caller is told, rather than left to claim a sign-in works."""
    path = tmp_path / "config.json"

    def write_then_lose_the_secret(p: Path, updates: Mapping[str, object | None]) -> None:
        _merge_and_write(p, updates)  # not update_config: the caller holds the lock
        data = json.loads(p.read_text())
        data.pop("session_secret")
        p.write_text(json.dumps(data))

    monkeypatch.setattr("app.auth._merge_and_write", write_then_lose_the_secret)
    with pytest.raises(PasswordNotStored, match="session secret"):
        set_owner_password(SettingsSource(env=env_for(tmp_path)), "hunter2hunter2")
    assert "password_hash" in json.loads(path.read_text())
    assert not load_settings(env_for(tmp_path)).auth_ready


def test_settings_source_reload_reads_a_same_stamp_write(tmp_path: Path) -> None:
    """``current()`` can be stale; ``reload()`` never is.

    ``update_config`` publishes with ``os.replace``, so its writes always change the inode
    and are always noticed. Only an in-place edit by something else - an editor that writes
    through the file, with the timestamp put back - can hide behind an unchanged stamp.
    """
    from app.config import SettingsSource, update_config

    env = env_for(tmp_path)
    path = tmp_path / "config.json"
    update_config(path, {"site_title": "AAAA"})
    source = SettingsSource(env=env)
    assert source.current().site_title == "AAAA"
    before = path.stat()
    text = path.read_text()
    with path.open("w", encoding="utf-8") as fh:  # same inode, same length
        fh.write(text.replace("AAAA", "BBBB"))
    os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
    assert path.stat().st_size == before.st_size and path.stat().st_ino == before.st_ino
    assert source.current().site_title == "AAAA"  # stamp unchanged: stale by design
    assert source.reload().site_title == "BBBB"
    assert source.current().site_title == "BBBB"


def test_settings_source_notices_a_same_size_same_second_rewrite(tmp_path: Path) -> None:
    """A password reset swaps one fixed-length hash for another; current() must see it."""
    from app.config import SettingsSource, update_config

    env = env_for(tmp_path)
    path = tmp_path / "config.json"
    update_config(path, {"site_title": "AAAA"})
    source = SettingsSource(env=env)
    assert source.current().site_title == "AAAA"
    before = path.stat()
    update_config(path, {"site_title": "BBBB"})
    os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))  # same mtime, same size
    assert path.stat().st_size == before.st_size
    assert source.current().site_title == "BBBB"  # the new inode gives it away


def test_lockable_covers_every_lockable_field(tmp_path: Path) -> None:
    from app.config import LOCKABLE

    s = load_settings(
        env_for(
            tmp_path,
            NOVA_API_KEY="k",
            ANTHROPIC_API_KEY="k",
            ASTROCAPTION_MAX_UPLOAD_MB="7",
            ASTROCAPTION_SITE_TITLE="T",
            ASTROCAPTION_PUBLIC_GALLERY="false",
            ASTROCAPTION_PUBLIC_PLAIN_ZOOM="false",
            ASTROCAPTION_MIN_LABEL_RADIUS_PERCENT="1",
        )
    )
    assert (
        set(LOCKABLE)
        == set(s.locked_by)
        == {
            "nova_api_key",
            "anthropic_api_key",
            "max_upload_mb",
            "site_title",
            "public_gallery_enabled",
            "public_plain_zoom",
            "min_label_radius_percent",
        }
    )
    assert s.locked_by == {
        "nova_api_key": "NOVA_API_KEY",
        "anthropic_api_key": "ANTHROPIC_API_KEY",
        "max_upload_mb": "ASTROCAPTION_MAX_UPLOAD_MB",
        "site_title": "ASTROCAPTION_SITE_TITLE",
        "public_gallery_enabled": "ASTROCAPTION_PUBLIC_GALLERY",
        "public_plain_zoom": "ASTROCAPTION_PUBLIC_PLAIN_ZOOM",
        "min_label_radius_percent": "ASTROCAPTION_MIN_LABEL_RADIUS_PERCENT",
    }


def test_locked_by_names_the_variable_that_is_actually_set(tmp_path: Path) -> None:
    """The legacy alias locks the key just as well, and is the name the API reports."""
    s = load_settings(env_for(tmp_path, ASTROMETRY_API_KEY="legacy"))
    assert set(s.locked_by) == {"nova_api_key"} and s.nova_api_key == "legacy"
    assert s.locked_by == {"nova_api_key": "ASTROMETRY_API_KEY"}
    both = load_settings(env_for(tmp_path, NOVA_API_KEY="new", ASTROMETRY_API_KEY="legacy"))
    assert both.nova_api_key == "new" and both.locked_by["nova_api_key"] == "NOVA_API_KEY"


def test_default_style_is_normalised_field_by_field(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """GET and PUT must agree: what loads is what the page can send straight back."""
    (tmp_path / "config.json").write_text(
        json.dumps(
            {
                "default_style": {
                    "text_color": "white",  # not #RRGGBB
                    "font_size": 600,  # above the model bound
                    "halo": "false",  # a JSON string pydantic can read as a bool
                    "bogus": 1,  # not a style field at all
                    "marker_color": "#ff8800",
                }
            }
        )
    )
    with caplog.at_level(logging.WARNING, logger="app.config"):
        s = load_settings(env_for(tmp_path))
    assert s.default_style == {"halo": False, "marker_color": "#ff8800"}
    dropped = [r for r in caplog.records if "ignoring default_style." in r.getMessage()]
    assert len(dropped) == 3
    text = caplog.text
    assert "text_color" in text and "font_size" in text and "bogus" in text
    assert "white" not in text and "300" not in text  # the reason, never the value


def test_default_style_that_is_not_an_object_is_dropped(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    (tmp_path / "config.json").write_text(json.dumps({"default_style": ["nope"]}))
    with caplog.at_level(logging.WARNING, logger="app.config"):
        assert load_settings(env_for(tmp_path)).default_style == {}
    assert "not a JSON object" in caplog.text


def test_max_upload_mb_is_clamped_to_the_api_bounds(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    (tmp_path / "config.json").write_text(json.dumps({"max_upload_mb": 2000}))
    with caplog.at_level(logging.WARNING, logger="app.config"):
        assert load_settings(env_for(tmp_path)).max_upload_mb == 1024
    assert "2000" in caplog.text and "1024" in caplog.text
    (tmp_path / "config.json").write_text(json.dumps({"max_upload_mb": -5}))
    assert load_settings(env_for(tmp_path)).max_upload_mb == 1
    (tmp_path / "config.json").write_text(json.dumps({"max_upload_mb": 0}))
    assert load_settings(env_for(tmp_path)).max_upload_mb == 60  # 0 reads as "not set"
    (tmp_path / "config.json").write_text(json.dumps({"max_upload_mb": "lots"}))
    assert load_settings(env_for(tmp_path)).max_upload_mb == 60


def test_settings_source_reload_stamps_before_it_loads(tmp_path: Path) -> None:
    """A write that lands while reload() is reading is picked up by the next current()."""
    from app import config as config_module
    from app.config import SettingsSource

    env = env_for(tmp_path)
    path = tmp_path / "config.json"
    update_config(path, {"site_title": "AAAA"})
    source = SettingsSource(env=env)
    real_load = config_module.load_settings
    landed = False

    def load_and_race(e: object = None) -> object:
        nonlocal landed
        loaded = real_load(env)
        if not landed:  # a concurrent PUT lands after the stamp was taken, before the read
            landed = True
            update_config(path, {"site_title": "BBBB"})
        return loaded

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(config_module, "load_settings", load_and_race)
        assert source.reload().site_title == "AAAA"  # the racing write was not in this read
    assert source.current().site_title == "BBBB"  # ... but the stale stamp finds it next time


# The two process-level solve knobs (env only; not lockable, not on the config page).
SOLVE_KNOBS = [
    ("ASTROCAPTION_SOLVE_POLL_SECONDS", "solve_poll_seconds", DEFAULT_POLL_SECONDS),
    ("ASTROCAPTION_SOLVE_TIMEOUT_SECONDS", "solve_timeout_seconds", DEFAULT_SOLVE_TIMEOUT_SECONDS),
]


def test_solve_knobs_come_from_the_environment(tmp_path: Path) -> None:
    s = load_settings(
        env_for(
            tmp_path,
            ASTROCAPTION_SOLVE_TIMEOUT_SECONDS="8",
            ASTROCAPTION_SOLVE_POLL_SECONDS="0.5",
        )
    )
    assert s.solve_timeout_seconds == 8.0 and s.solve_poll_seconds == 0.5


@pytest.mark.parametrize(("var", "attr", "default"), SOLVE_KNOBS)
@pytest.mark.parametrize("bad", ["soon", "0", "-5", "nan", "inf", "0.0001", "1e300"])
def test_bad_solve_knobs_fall_back_with_one_warning(
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
    var: str,
    attr: str,
    default: float,
    bad: str,
) -> None:
    """Not a finite number, or outside the bounds: the default, and exactly one line saying so."""
    with caplog.at_level(logging.WARNING, logger="app.config"):
        s = load_settings(env_for(tmp_path, **{var: bad}))
    assert getattr(s, attr) == default
    named = [r for r in caplog.records if var in r.getMessage()]
    assert len(named) == 1 and "seconds between" in named[0].getMessage()


@pytest.mark.parametrize("raw", ["", "   "])
def test_unset_or_blank_solve_knobs_are_silent(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, raw: str
) -> None:
    """Not configured is not misconfigured: the defaults, and nothing in the log."""
    env = env_for(tmp_path, **{var: raw for var, _, _ in SOLVE_KNOBS})
    with caplog.at_level(logging.WARNING, logger="app.config"):
        blank = load_settings(env)
        unset = load_settings(env_for(tmp_path))
    for s in (blank, unset):
        assert s.solve_poll_seconds == DEFAULT_POLL_SECONDS
        assert s.solve_timeout_seconds == DEFAULT_SOLVE_TIMEOUT_SECONDS
    assert caplog.records == []


def test_public_gallery_flag_defaults_on_and_reads_the_file(tmp_path: Path) -> None:
    assert load_settings(env_for(tmp_path)).public_gallery_enabled is True
    (tmp_path / "config.json").write_text(json.dumps({"public_gallery_enabled": False}))
    assert load_settings(env_for(tmp_path)).public_gallery_enabled is False


def test_public_gallery_flag_from_the_environment_locks_the_field(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    (tmp_path / "config.json").write_text(json.dumps({"public_gallery_enabled": True}))
    s = load_settings(env_for(tmp_path, ASTROCAPTION_PUBLIC_GALLERY="false"))
    assert s.public_gallery_enabled is False
    assert s.locked_by == {"public_gallery_enabled": "ASTROCAPTION_PUBLIC_GALLERY"}
    for raw in ("0", "no", "off", "FALSE"):
        assert (
            load_settings(env_for(tmp_path, ASTROCAPTION_PUBLIC_GALLERY=raw)).public_gallery_enabled
            is False
        )
    for raw in ("1", "yes", "on", "TRUE"):
        assert (
            load_settings(env_for(tmp_path, ASTROCAPTION_PUBLIC_GALLERY=raw)).public_gallery_enabled
            is True
        )
    # Anything else is logged and ignored: the default wins and the field is still locked.
    with caplog.at_level(logging.WARNING):
        s = load_settings(env_for(tmp_path, ASTROCAPTION_PUBLIC_GALLERY="maybe"))
    assert s.public_gallery_enabled is True
    assert "ASTROCAPTION_PUBLIC_GALLERY" in caplog.text and "maybe" not in caplog.text


def test_public_gallery_flag_in_the_file_must_be_a_boolean(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    (tmp_path / "config.json").write_text(json.dumps({"public_gallery_enabled": "no"}))
    with caplog.at_level(logging.WARNING):
        s = load_settings(env_for(tmp_path))
    assert s.public_gallery_enabled is True
    assert "public_gallery_enabled" in caplog.text


def test_min_label_radius_percent_reads_the_file_and_the_env_and_clamps(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """#211: the default-enabled threshold as a percentage of the image width; 0 is a value
    (every object with a size starts drawn), not "unset"."""
    from app.config import DEFAULT_MIN_LABEL_RADIUS_PERCENT

    assert DEFAULT_MIN_LABEL_RADIUS_PERCENT == 0.4
    assert load_settings(env_for(tmp_path)).min_label_radius_percent == 0.4
    (tmp_path / "config.json").write_text(json.dumps({"min_label_radius_percent": 0}))
    assert load_settings(env_for(tmp_path)).min_label_radius_percent == 0.0
    (tmp_path / "config.json").write_text(json.dumps({"min_label_radius_percent": 1.5}))
    assert load_settings(env_for(tmp_path)).min_label_radius_percent == 1.5
    pinned = load_settings(env_for(tmp_path, ASTROCAPTION_MIN_LABEL_RADIUS_PERCENT="2"))
    assert pinned.min_label_radius_percent == 2.0
    assert pinned.locked_by["min_label_radius_percent"] == "ASTROCAPTION_MIN_LABEL_RADIUS_PERCENT"
    (tmp_path / "config.json").write_text(json.dumps({"min_label_radius_percent": 50}))
    with caplog.at_level(logging.WARNING, logger="app.config"):
        assert load_settings(env_for(tmp_path)).min_label_radius_percent == 10.0
    assert "50" in caplog.text and "10" in caplog.text
    (tmp_path / "config.json").write_text(json.dumps({"min_label_radius_percent": -1}))
    assert load_settings(env_for(tmp_path)).min_label_radius_percent == 0.0
    (tmp_path / "config.json").write_text(json.dumps({"min_label_radius_percent": "big"}))
    with caplog.at_level(logging.WARNING, logger="app.config"):
        assert load_settings(env_for(tmp_path)).min_label_radius_percent == 0.4
    assert "min_label_radius_percent" in caplog.text


def test_catalogue_settings_default_and_read_from_config(tmp_path: Path) -> None:
    s = load_settings(env_for(tmp_path))
    assert (s.catalogues_show_missing, s.catalogues_show_completion) == (False, True)
    (tmp_path / "config.json").write_text(
        json.dumps({"catalogues_show_missing": True, "catalogues_show_completion": False})
    )
    s = load_settings(env_for(tmp_path))
    assert (s.catalogues_show_missing, s.catalogues_show_completion) == (True, False)
    assert s.locked_by == {}


@pytest.mark.parametrize("bad", ["no", 0, 1, [], "SECRET"])
def test_a_catalogue_setting_that_is_not_a_boolean_keeps_its_default(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, bad: object
) -> None:
    (tmp_path / "config.json").write_text(
        json.dumps({"catalogues_show_missing": bad, "catalogues_show_completion": bad})
    )
    with caplog.at_level(logging.WARNING):
        s = load_settings(env_for(tmp_path))
    assert (s.catalogues_show_missing, s.catalogues_show_completion) == (False, True)
    assert "catalogues_show_missing" in caplog.text
    assert "catalogues_show_completion" in caplog.text
    assert "SECRET" not in caplog.text


def test_show_version_is_on_unless_the_file_says_false(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    assert load_settings(env_for(tmp_path)).show_version is True
    (tmp_path / "config.json").write_text(json.dumps({"show_version": False}))
    s = load_settings(env_for(tmp_path))
    assert s.show_version is False
    assert s.locked_by == {}  # no environment variable pins it
    (tmp_path / "config.json").write_text(json.dumps({"show_version": "SECRET"}))
    with caplog.at_level(logging.WARNING):
        assert load_settings(env_for(tmp_path)).show_version is True
    assert "show_version" in caplog.text and "SECRET" not in caplog.text


def test_plain_zoom_is_off_unless_the_file_says_true(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    assert load_settings(env_for(tmp_path)).public_plain_zoom is False
    (tmp_path / "config.json").write_text(json.dumps({"public_plain_zoom": True}))
    assert load_settings(env_for(tmp_path)).public_plain_zoom is True
    # Anything but a JSON boolean exposes nothing: the setting publishes the owner's originals.
    (tmp_path / "config.json").write_text(json.dumps({"public_plain_zoom": "yes"}))
    with caplog.at_level(logging.WARNING):
        assert load_settings(env_for(tmp_path)).public_plain_zoom is False
    assert "public_plain_zoom" in caplog.text


def test_plain_zoom_from_the_environment_locks_the_field_and_garbage_means_off(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    (tmp_path / "config.json").write_text(json.dumps({"public_plain_zoom": True}))
    for raw in ("1", "true", "on", "YES"):
        s = load_settings(env_for(tmp_path, ASTROCAPTION_PUBLIC_PLAIN_ZOOM=raw))
        assert s.public_plain_zoom is True, raw
        assert s.locked_by == {"public_plain_zoom": "ASTROCAPTION_PUBLIC_PLAIN_ZOOM"}
    s = load_settings(env_for(tmp_path, ASTROCAPTION_PUBLIC_PLAIN_ZOOM="off"))
    assert s.public_plain_zoom is False and "public_plain_zoom" in s.locked_by
    with caplog.at_level(logging.WARNING):
        s = load_settings(env_for(tmp_path, ASTROCAPTION_PUBLIC_PLAIN_ZOOM="maybe"))
    assert s.public_plain_zoom is False and "public_plain_zoom" in s.locked_by
    assert "ASTROCAPTION_PUBLIC_PLAIN_ZOOM" in caplog.text and "maybe" not in caplog.text
    assert "stays off" in caplog.text


def test_watermark_is_off_with_no_text_and_the_default_corner(tmp_path: Path) -> None:
    s = load_settings(env_for(tmp_path))
    assert (s.watermark_enabled, s.watermark_text, s.watermark_corner) == (
        False,
        "",
        "bottom-right",
    )


def test_watermark_settings_read_the_file(tmp_path: Path) -> None:
    (tmp_path / "config.json").write_text(
        json.dumps(
            {
                "watermark_enabled": True,
                "watermark_text": "  sky.example.test ",
                "watermark_corner": "top-left",
            }
        )
    )
    s = load_settings(env_for(tmp_path))
    assert (s.watermark_enabled, s.watermark_text, s.watermark_corner) == (
        True,
        "sky.example.test",
        "top-left",
    )


def test_unreadable_watermark_settings_mean_no_watermark_and_are_not_echoed(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    secretish = "x" * 200
    for bad in (
        {"watermark_enabled": True, "watermark_text": secretish},
        {"watermark_enabled": True, "watermark_text": "two\nlines"},
        {"watermark_enabled": True, "watermark_text": 7},
    ):
        (tmp_path / "config.json").write_text(json.dumps(bad))
        with caplog.at_level(logging.WARNING):
            s = load_settings(env_for(tmp_path))
        from app.watermark import active_watermark

        assert active_watermark(s) is None, bad
    assert "watermark_text" in caplog.text
    assert secretish not in caplog.text and "two" not in caplog.text
    (tmp_path / "config.json").write_text(
        json.dumps(
            {"watermark_enabled": True, "watermark_text": "ok", "watermark_corner": "middle"}
        )
    )
    with caplog.at_level(logging.WARNING):
        s = load_settings(env_for(tmp_path))
    assert s.watermark_corner == "bottom-right" and "watermark_corner" in caplog.text


def test_the_watermark_digest_follows_the_text_and_the_corner(tmp_path: Path) -> None:
    import dataclasses

    from app.watermark import Watermark, active_watermark, watermark_digest

    off = load_settings(env_for(tmp_path))
    assert active_watermark(off) is None and watermark_digest(off) == ""
    # Enabled without a text is no watermark either (the API refuses to save that).
    assert watermark_digest(dataclasses.replace(off, watermark_enabled=True)) == ""
    on = dataclasses.replace(off, watermark_enabled=True, watermark_text="sky")
    assert active_watermark(on) == Watermark("sky", "bottom-right")
    digest = watermark_digest(on)
    assert len(digest) == 12 and digest == watermark_digest(dataclasses.replace(on))
    assert watermark_digest(dataclasses.replace(on, watermark_text="sky2")) != digest
    assert watermark_digest(dataclasses.replace(on, watermark_corner="top-left")) != digest
    assert "sky" not in digest


def test_one_line_text_allows_what_names_need_and_refuses_line_breaks() -> None:
    from app.models import is_one_line

    for fine in (
        "Dmitry D.",
        "a\u00a0b",
        "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645",
        "© 2026 • Sky",
    ):
        assert is_one_line(fine), fine
    for bad in ("two\nlines", "tab\there", "a\u2028b", "a\u2029b", "bell\x07"):
        assert not is_one_line(bad), repr(bad)


def test_a_watermark_switched_on_but_unusable_is_not_quietly_off(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """The owner asked for a mark. A hand edit that breaks it must not publish clean pictures:
    the gallery shows nothing until it is repaired (``watermark_blocked``)."""
    from app.watermark import active_watermark, watermark_blocked

    for broken in (
        {"watermark_enabled": True, "watermark_text": "x" * 200},
        {"watermark_enabled": True},
        {"watermark_enabled": "true", "watermark_text": ""},
    ):
        (tmp_path / "config.json").write_text(json.dumps(broken))
        with caplog.at_level(logging.WARNING):
            s = load_settings(env_for(tmp_path))
        assert s.watermark_enabled is True, broken
        assert active_watermark(s) is None and watermark_blocked(s) is True, broken
    # An unreadable switch beside a usable text: on, which is the careful reading.
    (tmp_path / "config.json").write_text(
        json.dumps({"watermark_enabled": "true", "watermark_text": "sky"})
    )
    s = load_settings(env_for(tmp_path))
    assert active_watermark(s) is not None and watermark_blocked(s) is False
    assert watermark_blocked(load_settings(env_for(tmp_path / "elsewhere"))) is False


def test_the_watermark_font_is_inter_unless_the_file_names_a_bundled_one(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    import dataclasses

    from app.watermark import active_watermark, watermark_blocked, watermark_digest

    assert load_settings(env_for(tmp_path)).watermark_font == "Inter-Regular.ttf"
    cfg = {"watermark_enabled": True, "watermark_text": "sky", "watermark_font": "Ubuntu-Bold.ttf"}
    (tmp_path / "config.json").write_text(json.dumps(cfg))
    s = load_settings(env_for(tmp_path))
    mark = active_watermark(s)
    assert s.watermark_font == "Ubuntu-Bold.ttf" and mark is not None
    assert mark.font == "Ubuntu-Bold.ttf"
    # A font is part of the look: stamped copies made with another one are old.
    inter = dataclasses.replace(s, watermark_font="Inter-Regular.ttf")
    assert watermark_digest(s) != watermark_digest(inter)
    # A font that is not there (a hand edit, a font dropped from the bundle) or not a file
    # name at all: the mark is still put on, in the default font, and the gallery stays up.
    for bad in ("Gone-Regular.ttf", "../Inter-Regular.ttf", 7):
        (tmp_path / "config.json").write_text(json.dumps({**cfg, "watermark_font": bad}))
        s = load_settings(env_for(tmp_path))
        mark = active_watermark(s)
        assert mark is not None and mark.font == "Inter-Regular.ttf", bad
        assert watermark_blocked(s) is False
        assert watermark_digest(s) == watermark_digest(inter), bad


# AI overview settings (#385)


def test_ai_settings_default(tmp_path: Path) -> None:
    s = load_settings(env_for(tmp_path))
    assert s.anthropic_api_key is None
    assert (s.ai_overview_enabled, s.ai_overview_model) == (False, "claude-sonnet-5-6")
    assert (s.ai_overview_web_search, s.ai_overview_signed_in_only) == (True, False)
    assert s.ai_overview_monthly_budget_usd == 5.0
    assert not s.anthropic_api_key_set and not s.ai_overview_on
    assert "anthropic_api_key" not in s.locked_by


def test_ai_settings_read_from_config(tmp_path: Path) -> None:
    (tmp_path / "config.json").write_text(
        json.dumps(
            {
                "anthropic_api_key": " sk-ant-x ",
                "ai_overview_enabled": True,
                "ai_overview_model": "claude-opus-5-6",
                "ai_overview_web_search": False,
                "ai_overview_signed_in_only": True,
                "ai_overview_monthly_budget_usd": 12.5,
            }
        )
    )
    s = load_settings(env_for(tmp_path))
    assert s.anthropic_api_key == "sk-ant-x" and s.anthropic_api_key_set and s.ai_overview_on
    assert (s.ai_overview_model, s.ai_overview_web_search) == ("claude-opus-5-6", False)
    assert s.ai_overview_signed_in_only is True
    assert s.ai_overview_monthly_budget_usd == 12.5
    assert "sk-ant-x" not in repr(s)


def test_a_whole_number_budget_and_zero_are_values(tmp_path: Path) -> None:
    (tmp_path / "config.json").write_text(json.dumps({"ai_overview_monthly_budget_usd": 0}))
    assert load_settings(env_for(tmp_path)).ai_overview_monthly_budget_usd == 0.0
    (tmp_path / "config.json").write_text(json.dumps({"ai_overview_monthly_budget_usd": 1000}))
    assert load_settings(env_for(tmp_path)).ai_overview_monthly_budget_usd == 1000.0


def test_ai_overview_enabled_without_a_key_is_not_on(tmp_path: Path) -> None:
    (tmp_path / "config.json").write_text(json.dumps({"ai_overview_enabled": True}))
    s = load_settings(env_for(tmp_path))
    assert s.ai_overview_enabled and not s.ai_overview_on


def test_the_env_claude_key_wins_and_locks(tmp_path: Path) -> None:
    (tmp_path / "config.json").write_text(json.dumps({"anthropic_api_key": "from-file"}))
    s = load_settings(env_for(tmp_path, ANTHROPIC_API_KEY="from-env"))
    assert s.anthropic_api_key == "from-env"
    assert s.locked_by["anthropic_api_key"] == "ANTHROPIC_API_KEY"


@pytest.mark.parametrize(
    ("key", "bad"),
    [
        ("ai_overview_monthly_budget_usd", "SECRET"),
        ("ai_overview_monthly_budget_usd", -1),
        ("ai_overview_monthly_budget_usd", 1e9),
        ("ai_overview_monthly_budget_usd", float("nan")),
        ("ai_overview_monthly_budget_usd", True),
        ("ai_overview_monthly_budget_usd", [5]),
        ("ai_overview_monthly_budget_usd", 10**400),
        ("ai_overview_model", "SECRET model"),
        ("ai_overview_model", "x" * 500),
        ("ai_overview_model", 7),
        ("ai_overview_model", ""),
        ("ai_overview_enabled", "SECRET"),
        ("ai_overview_web_search", 1),
        ("ai_overview_signed_in_only", "yes"),
    ],
)
def test_a_bad_ai_setting_keeps_its_default_and_is_logged_by_key(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, key: str, bad: object
) -> None:
    # A budget outside 0-1000 is not clamped: a typo must not quietly become a $1000 cap.
    (tmp_path / "config.json").write_text(json.dumps({key: bad}))
    with caplog.at_level(logging.WARNING):
        s = load_settings(env_for(tmp_path))
    assert getattr(s, key) == Settings.__dataclass_fields__[key].default
    assert key in caplog.text and "SECRET" not in caplog.text


@pytest.mark.parametrize("field", ["nova_api_key", "anthropic_api_key"])
@pytest.mark.parametrize("value", [12345, True, ["k"], {"k": 1}])
def test_a_key_in_config_json_that_is_not_a_string_is_no_key(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, field: str, value: object
) -> None:
    (tmp_path / "config.json").write_text(json.dumps({field: value}))
    with caplog.at_level(logging.WARNING, logger="app.config"):
        s = load_settings(env_for(tmp_path))
    assert getattr(s, field) is None and not getattr(s, f"{field}_set")
    assert f"ignoring {field} in config.json: not a string" in caplog.text
    assert "12345" not in caplog.text  # the value is never logged


@pytest.mark.parametrize(
    ("field", "var"), [("nova_api_key", "NOVA_API_KEY"), ("anthropic_api_key", "ANTHROPIC_API_KEY")]
)
def test_a_blank_key_variable_is_unset_it_neither_locks_the_field_nor_hides_the_files_key(
    tmp_path: Path, field: str, var: str
) -> None:
    (tmp_path / "config.json").write_text(json.dumps({field: " from-the-file "}))
    s = load_settings(env_for(tmp_path, **{var: "   "}))
    assert getattr(s, field) == "from-the-file" and field not in s.locked_by
    pinned = load_settings(env_for(tmp_path, **{var: " from-the-env "}))
    assert getattr(pinned, field) == "from-the-env" and pinned.locked_by[field] == var


def test_a_blank_nova_key_falls_through_to_the_legacy_variable(tmp_path: Path) -> None:
    s = load_settings(env_for(tmp_path, NOVA_API_KEY=" ", ASTROMETRY_API_KEY="legacy"))
    assert s.nova_api_key == "legacy" and s.locked_by == {"nova_api_key": "ASTROMETRY_API_KEY"}


def test_a_budget_of_minus_zero_reads_as_zero(tmp_path: Path) -> None:
    (tmp_path / "config.json").write_text('{"ai_overview_monthly_budget_usd": -0.0}')
    budget = load_settings(env_for(tmp_path)).ai_overview_monthly_budget_usd
    assert budget == 0.0 and str(budget) == "0.0"


def test_the_watermark_size_and_opacity_keep_every_marks_digest_until_they_are_changed(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    from app.watermark import active_watermark, watermark_digest

    cfg = {"watermark_enabled": True, "watermark_text": "sky"}
    (tmp_path / "config.json").write_text(json.dumps(cfg))
    plain = load_settings(env_for(tmp_path))
    assert (plain.watermark_size, plain.watermark_opacity) == ("medium", 70)
    # The digest of a mark from before the settings existed (#344): unchanged, so an upgrade
    # re-makes nobody's pictures and moves no public address.
    before = hashlib.sha256(b"1\0bottom-right\0Inter-Regular.ttf\0sky").hexdigest()[:12]
    assert watermark_digest(plain) == before
    spelled = {**cfg, "watermark_size": "medium", "watermark_opacity": 70}
    (tmp_path / "config.json").write_text(json.dumps(spelled))
    assert watermark_digest(load_settings(env_for(tmp_path))) == before
    seen = {before}
    for change in (
        {"watermark_size": "large"},
        {"watermark_opacity": 50},
        {"watermark_opacity": 100},
    ):
        (tmp_path / "config.json").write_text(json.dumps({**cfg, **change}))
        s = load_settings(env_for(tmp_path))
        mark = active_watermark(s)
        assert mark is not None
        assert (mark.size, mark.opacity) == (s.watermark_size, s.watermark_opacity)
        seen.add(watermark_digest(s))
    assert len(seen) == 4  # each is its own stamp
    # A value the file should not hold is ignored, never clamped, and named by its key only.
    for bad in (
        {"watermark_size": "huge"},
        {"watermark_size": 3},
        {"watermark_opacity": 10},
        {"watermark_opacity": 200},
        {"watermark_opacity": 70.5},
        {"watermark_opacity": True},
        {"watermark_opacity": "70"},
    ):
        (tmp_path / "config.json").write_text(json.dumps({**cfg, **bad}))
        with caplog.at_level(logging.WARNING, logger="app.config"):
            s = load_settings(env_for(tmp_path))
        assert (s.watermark_size, s.watermark_opacity) == ("medium", 70), bad
        assert f"ignoring {next(iter(bad))} in config.json" in caplog.text
        caplog.clear()


# The observing site and its rule (#444): config.json only, no environment override.


def test_the_rule_defaults_and_is_read_from_config(tmp_path: Path) -> None:
    s = load_settings(env_for(tmp_path))
    assert (s.observer_sites, s.observer_default_site) == ((), None)
    assert (s.observer_min_altitude, s.observer_min_minutes) == (30, 30)
    (tmp_path / "config.json").write_text(
        json.dumps({"observer_min_altitude": 70, "observer_min_minutes": 60})
    )
    s = load_settings(env_for(tmp_path))
    assert (s.observer_min_altitude, s.observer_min_minutes) == (70, 60)
    assert s.locked_by == {}


def _site(**over: object) -> dict[str, object]:
    return {"id": "home", "name": "Home", "latitude": 30.27, "longitude": -97.74} | over


def _write_sites(tmp_path: Path, sites: list[object], **more: object) -> None:
    (tmp_path / "config.json").write_text(json.dumps({"observer_sites": sites} | more))


def test_observer_sites_are_read_in_order_with_their_default(tmp_path: Path) -> None:
    _write_sites(
        tmp_path,
        [
            _site(),
            _site(
                id="namibia",
                name="Namibia",
                latitude=-23,
                longitude=16.36,
                time_zone="Africa/Windhoek",
            ),
            _site(id="dark-site", name="Dark site", latitude=0, longitude=0, time_zone=None),
        ],
        observer_default_site="namibia",
    )
    s = load_settings(env_for(tmp_path))
    assert s.observer_sites == (
        ObserverSite("home", "Home", 30.27, -97.74, None),
        ObserverSite("namibia", "Namibia", -23.0, 16.36, "Africa/Windhoek"),
        ObserverSite("dark-site", "Dark site", 0.0, 0.0, None),
    )
    assert isinstance(s.observer_sites[1].latitude, float)
    assert s.observer_default_site == "namibia"


def test_the_old_single_site_is_read_as_home(tmp_path: Path) -> None:
    text = json.dumps({"observer_latitude": 0, "observer_longitude": -122.33})
    (tmp_path / "config.json").write_text(text)
    s = load_settings(env_for(tmp_path))
    assert s.observer_sites == (ObserverSite("home", "Home", 0.0, -122.33, None),)
    assert s.observer_default_site == "home"
    assert (tmp_path / "config.json").read_text() == text  # read, never rewritten on the way


def test_the_list_wins_over_the_old_keys(tmp_path: Path) -> None:
    _write_sites(
        tmp_path,
        [_site(id="namibia", name="Namibia")],
        observer_latitude=47.1,
        observer_longitude=8.5,
    )
    s = load_settings(env_for(tmp_path))
    assert [site.id for site in s.observer_sites] == ["namibia"]
    # An empty list is a list too: the owner removed every site.
    _write_sites(tmp_path, [], observer_latitude=47.1, observer_longitude=8.5)
    assert load_settings(env_for(tmp_path)).observer_sites == ()


@pytest.mark.parametrize(
    "bad",
    [
        "SECRET",  # not an object
        _site(id="b", name="SECRET", latitude=91),
        _site(id="b", name="SECRET", longitude="8.5"),
        _site(id="b", name="SECRET", latitude=True),
        _site(id="b", name="SECRET", longitude=10**400),
        _site(id="b", name="  "),
        _site(id="b", name="S" * 41),
        _site(id="b", name="SECRET\nplace"),
        _site(id="b", name=7),
        _site(id="SECRET!", name="Other"),
        _site(id="b" * 33, name="Other"),
        _site(id="a", name="SECRET"),  # the id of the entry before it
        _site(id="b", name="first"),  # the name of the entry before it, but for case
        {"id": "b", "name": "SECRET", "latitude": 47.1},  # half a position
    ],
)
def test_a_bad_site_entry_is_dropped_and_the_rest_kept(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, bad: object
) -> None:
    _write_sites(
        tmp_path,
        [_site(id="a", name="First"), bad, _site(id="c", name="Third", latitude=47.1234)],
        observer_default_site="c",
    )
    with caplog.at_level(logging.WARNING):
        s = load_settings(env_for(tmp_path))
    assert [site.id for site in s.observer_sites] == ["a", "c"]
    assert s.observer_default_site == "c"
    assert s.observer_sites_unread == 1
    assert "observer_sites[1]" in caplog.text
    for value in ("SECRET", "47.1", "30.27", "First", "Third"):
        assert value not in caplog.text


@pytest.mark.parametrize("zone", ["a b", 7, "Z" * 65, ""])
def test_a_time_zone_that_is_not_one_is_read_as_none_and_the_site_kept(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, zone: object
) -> None:
    _write_sites(tmp_path, [_site(time_zone=zone)])
    with caplog.at_level(logging.WARNING):
        s = load_settings(env_for(tmp_path))
    assert s.observer_sites == (ObserverSite("home", "Home", 30.27, -97.74, None),)
    assert s.observer_sites_unread == 0  # the site is there: nothing of it is lost by a save
    assert "observer_sites[0]" in caplog.text and "time_zone" in caplog.text


def test_a_zone_this_machine_may_not_know_is_kept_as_written(tmp_path: Path) -> None:
    _write_sites(
        tmp_path,
        [_site(time_zone="Asia/Calcutta"), _site(id="b", name="B", time_zone="Etc/GMT+12")],
    )
    s = load_settings(env_for(tmp_path))
    assert [site.time_zone for site in s.observer_sites] == ["Asia/Calcutta", "Etc/GMT+12"]


def test_more_than_twenty_sites_keeps_the_first_twenty(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    _write_sites(tmp_path, [_site(id=f"s{n}", name=f"Site {n}") for n in range(23)])
    with caplog.at_level(logging.WARNING):
        s = load_settings(env_for(tmp_path))
    assert [site.id for site in s.observer_sites] == [f"s{n}" for n in range(20)]
    assert s.observer_sites_unread == 3
    assert "observer_sites" in caplog.text


def test_the_unread_count_is_every_site_a_save_would_remove(tmp_path: Path) -> None:
    """#488: entries dropped before the cap, a repeated id, and every entry past the cap,
    readable or not."""
    good = [_site(id=f"s{n}", name=f"Site {n}") for n in range(22)]
    _write_sites(tmp_path, [good[0], "not a site", good[0], *good[1:21], 7, good[21]])
    s = load_settings(env_for(tmp_path))
    assert len(s.observer_sites) == 20
    assert s.observer_sites_unread == 5  # two bad ones, then s20, the 7 and s21 past the cap
    _write_sites(tmp_path, [_site()])
    assert load_settings(env_for(tmp_path)).observer_sites_unread == 0
    (tmp_path / "config.json").write_text("{}")
    assert load_settings(env_for(tmp_path)).observer_sites_unread == 0


@pytest.mark.parametrize(
    ("sites", "unread"),
    [([], 1), ([{"id": "home", "name": "Home", "latitude": 1, "longitude": 2}], 1), ("oops", 2)],
)
def test_old_coordinates_beside_a_list_are_counted_since_a_save_removes_them(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, sites: object, unread: int
) -> None:
    """#488: the list is what is read, so the old pair is never a site here, readable or
    not; a save of the sites clears both keys."""
    (tmp_path / "config.json").write_text(
        json.dumps({"observer_sites": sites, "observer_latitude": 47.1, "observer_longitude": 8.5})
    )
    with caplog.at_level(logging.WARNING):
        s = load_settings(env_for(tmp_path))
    assert s.observer_sites_unread == unread
    assert all(site.latitude != 47.1 for site in s.observer_sites)
    assert "observer_latitude" in caplog.text and "47.1" not in caplog.text


@pytest.mark.parametrize("default", ["nope", 7, None])
def test_a_default_that_names_no_site_falls_to_the_first(tmp_path: Path, default: object) -> None:
    _write_sites(
        tmp_path, [_site(id="a", name="A"), _site(id="b", name="B")], observer_default_site=default
    )
    assert load_settings(env_for(tmp_path)).observer_default_site == "a"
    assert load_settings(env_for(tmp_path)).observer_sites_unread == 0  # no site is lost
    _write_sites(tmp_path, [], observer_default_site="a")
    assert load_settings(env_for(tmp_path)).observer_default_site is None


def test_a_list_that_is_not_a_list_is_no_sites(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    (tmp_path / "config.json").write_text(json.dumps({"observer_sites": {"id": "SECRET"}}))
    with caplog.at_level(logging.WARNING):
        s = load_settings(env_for(tmp_path))
    assert s.observer_sites == () and "observer_sites" in caplog.text
    assert s.observer_sites_unread == 1
    assert "SECRET" not in caplog.text


@pytest.mark.parametrize(
    "site",
    [
        {"observer_latitude": 47.1},  # one without the other
        {"observer_longitude": 8.5},
        {"observer_latitude": "SECRET", "observer_longitude": 8.5},  # not a number
        {"observer_latitude": True, "observer_longitude": 8.5},
        {"observer_latitude": 90.5, "observer_longitude": 8.5},  # out of range
        {"observer_latitude": 47.1, "observer_longitude": -180.5},
        {"observer_latitude": 10**400, "observer_longitude": 8.5},  # too big to be a float
    ],
)
def test_half_an_old_site_is_no_site(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, site: dict[str, object]
) -> None:
    (tmp_path / "config.json").write_text(json.dumps(site))
    with caplog.at_level(logging.WARNING):
        s = load_settings(env_for(tmp_path))
    assert (s.observer_sites, s.observer_default_site) == ((), None)
    assert s.observer_sites_unread == 1
    assert "observer_l" in caplog.text
    assert "SECRET" not in caplog.text
    assert "47.1" not in caplog.text


@pytest.mark.parametrize("bad", ["30", 30.5, True, -1, 90, 0.0])
def test_a_bad_minimum_altitude_keeps_the_default(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, bad: object
) -> None:
    (tmp_path / "config.json").write_text(json.dumps({"observer_min_altitude": bad}))
    with caplog.at_level(logging.WARNING):
        assert load_settings(env_for(tmp_path)).observer_min_altitude == 30
    assert "observer_min_altitude" in caplog.text


@pytest.mark.parametrize("bad", ["30", 30.5, True, 0, 721])
def test_a_bad_minimum_time_keeps_the_default(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, bad: object
) -> None:
    (tmp_path / "config.json").write_text(json.dumps({"observer_min_minutes": bad}))
    with caplog.at_level(logging.WARNING):
        assert load_settings(env_for(tmp_path)).observer_min_minutes == 30
    assert "observer_min_minutes" in caplog.text


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("observer_min_altitude", 0),
        ("observer_min_altitude", 89),
        ("observer_min_minutes", 1),
        ("observer_min_minutes", 720),
    ],
)
def test_the_rule_bounds_are_values(tmp_path: Path, key: str, value: int) -> None:
    (tmp_path / "config.json").write_text(json.dumps({key: value}))
    assert getattr(load_settings(env_for(tmp_path)), key) == value


def test_an_unreadable_site_description_means_none_and_is_not_echoed(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    secretish = "x" * 301
    for bad in ({"site_description": secretish}, {"site_description": 5}):
        (tmp_path / "config.json").write_text(json.dumps(bad))
        with caplog.at_level(logging.WARNING):
            s = load_settings(env_for(tmp_path))
        assert s.site_description == "", bad
    assert "site_description" in caplog.text and secretish not in caplog.text
    # A hand-written one is read the way a saved one is stored: one line.
    (tmp_path / "config.json").write_text(json.dumps({"site_description": " Deep\n sky "}))
    assert load_settings(env_for(tmp_path)).site_description == "Deep sky"
    (tmp_path / "config.json").write_text(json.dumps({}))
    assert load_settings(env_for(tmp_path)).site_description == ""


# Telescopes, the per-site coordinates tick and what visitors see (#510): config.json only.


def _scope(**over: object) -> dict[str, object]:
    return {"id": "s30", "name": "Seestar S30"} | over


def _write_equipment(tmp_path: Path, equipment: object, **more: object) -> None:
    (tmp_path / "config.json").write_text(json.dumps({"equipment": equipment} | more))


def test_the_photo_detail_keys_default_to_nothing_and_off(tmp_path: Path) -> None:
    _write_sites(tmp_path, [_site()])  # a file from before #510
    s = load_settings(env_for(tmp_path))
    assert (s.equipment, s.equipment_default) == ((), None)
    assert (s.public_show_equipment, s.public_show_sites, s.public_title_tags) == (
        False,
        False,
        False,
    )
    assert s.observer_sites == (ObserverSite("home", "Home", 30.27, -97.74, None, False),)
    assert s.locked_by == {}


def test_equipment_is_read_in_order_with_its_default(tmp_path: Path) -> None:
    _write_equipment(
        tmp_path,
        [
            _scope(name=" Seestar S30 ", description="ZWO  smart\nscope"),
            _scope(id="s50", name="Seestar S50 Pro"),
        ],
        equipment_default="s50",
    )
    s = load_settings(env_for(tmp_path))
    assert s.equipment == (
        Equipment("s30", "Seestar S30", "ZWO smart scope"),
        Equipment("s50", "Seestar S50 Pro", ""),
    )
    assert s.equipment_default == "s50"


def test_a_telescope_whose_description_is_null_has_none(tmp_path: Path) -> None:
    _write_equipment(tmp_path, [_scope(description=None)])
    assert load_settings(env_for(tmp_path)).equipment == (Equipment("s30", "Seestar S30", ""),)


@pytest.mark.parametrize("default", [None, "nope", 5])
def test_an_equipment_default_that_names_none_falls_to_the_first(
    tmp_path: Path, default: object
) -> None:
    _write_equipment(tmp_path, [_scope(), _scope(id="s50", name="S50")], equipment_default=default)
    assert load_settings(env_for(tmp_path)).equipment_default == "s30"


@pytest.mark.parametrize(
    "bad",
    [
        "SECRET",
        {"id": "S 30", "name": "SECRET"},
        {"id": "a", "name": ""},
        {"id": "a", "name": "SECRET", "description": 5},
        {"id": "a", "name": "SECRET", "description": "x" * 301},
        {"id": "a", "name": "SECRET", "description": "a\x00b"},
    ],
)
def test_a_bad_equipment_entry_is_dropped_and_the_rest_kept(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, bad: object
) -> None:
    _write_equipment(tmp_path, [_scope(), bad, _scope(id="c", name="Third")])
    with caplog.at_level(logging.WARNING):
        s = load_settings(env_for(tmp_path))
    assert [e.id for e in s.equipment] == ["s30", "c"]
    assert "equipment[1]" in caplog.text
    for value in ("SECRET", "Seestar", "Third"):
        assert value not in caplog.text


def test_equipment_with_a_repeated_id_or_name_keeps_the_first(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    _write_equipment(
        tmp_path,
        [
            _scope(),
            _scope(name="Other"),
            _scope(id="x", name="seestar s30"),
            _scope(id="y", name="Y"),
        ],
    )
    with caplog.at_level(logging.WARNING):
        s = load_settings(env_for(tmp_path))
    assert [e.id for e in s.equipment] == ["s30", "y"]
    assert "equipment[1]" in caplog.text and "equipment[2]" in caplog.text


def test_more_than_twenty_telescopes_keeps_the_first_twenty(tmp_path: Path) -> None:
    _write_equipment(tmp_path, [_scope(id=f"s{n}", name=f"Scope {n}") for n in range(21)])
    s = load_settings(env_for(tmp_path))
    assert [e.id for e in s.equipment] == [f"s{n}" for n in range(20)]


def test_equipment_that_is_not_a_list_is_no_equipment(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    _write_equipment(tmp_path, "s30", equipment_default="s30")
    with caplog.at_level(logging.WARNING):
        s = load_settings(env_for(tmp_path))
    assert (s.equipment, s.equipment_default) == ((), None)
    assert "equipment" in caplog.text


def test_a_site_says_whether_visitors_may_see_its_coordinates(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    _write_sites(
        tmp_path,
        [
            _site(public_coordinates=True),
            _site(id="b", name="B", public_coordinates="yes"),
            _site(id="c", name="C"),
        ],
    )
    with caplog.at_level(logging.WARNING):
        s = load_settings(env_for(tmp_path))
    assert [site.public_coordinates for site in s.observer_sites] == [True, False, False]
    assert s.observer_sites_unread == 0  # the site is kept: a save loses nothing of it
    assert "observer_sites[1]" in caplog.text and "public_coordinates" in caplog.text
    assert "observer_sites[2]" not in caplog.text


@pytest.mark.parametrize("key", ["public_show_equipment", "public_show_sites", "public_title_tags"])
def test_a_photo_detail_switch_is_on_only_when_the_file_says_true(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, key: str
) -> None:
    (tmp_path / "config.json").write_text(json.dumps({key: True}))
    assert getattr(load_settings(env_for(tmp_path)), key) is True
    (tmp_path / "config.json").write_text(json.dumps({key: "true"}))
    with caplog.at_level(logging.WARNING):
        assert getattr(load_settings(env_for(tmp_path)), key) is False
    assert key in caplog.text
