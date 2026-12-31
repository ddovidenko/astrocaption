"""Runtime configuration.

Sources, in order of precedence: environment variables, then ``data/config.json`` (written by
the setup flow and the config page), then built-in defaults. Environment-derived values (the
paths, the nova base URL, the two solve knobs) are fixed for the life of the process;
everything in config.json is live: ``SettingsSource`` re-reads the file whenever its size or
mtime changes. Secrets are read here and nowhere else; nothing in this module is ever logged
or returned by an API endpoint.
"""

from __future__ import annotations

import errno
import fcntl
import json
import logging
import math
import os
import re
import tempfile
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path

from .models import (
    MAX_EQUIPMENT,
    MAX_OBSERVER_ALTITUDE,
    MAX_OBSERVER_MINUTES,
    MAX_OBSERVER_SITES,
    MAX_UPLOAD_MB,
    MAX_WATERMARK_TEXT,
    MIN_OBSERVER_ALTITUDE,
    MIN_OBSERVER_MINUTES,
    MIN_UPLOAD_MB,
    StyleOverrides,
    equipment_description,
    is_one_line,
    is_site_description,
    is_site_id,
    is_time_zone_shape,
    one_line,
    site_name,
    validate_dropping_bad_fields,
)

log = logging.getLogger(__name__)

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
CONFIG_FILE_NAME = "config.json"
DEFAULT_MAX_UPLOAD_MB = 60
DEFAULT_SITE_TITLE = "AstroCaption"
DEFAULT_NOVA_BASE_URL = "https://nova.astrometry.net"
# The solve queue's two timings. They live here (rather than in worker.py, which imports this
# module) so that the env parsing below has one home; ``SolveWorker`` imports them back.
DEFAULT_POLL_SECONDS = 5.0
DEFAULT_SOLVE_TIMEOUT_SECONDS = 15.0 * 60
# Chunked uploads (#166): a file larger than one chunk goes up in requests of this size, so it
# passes a proxy's per-request body cap (Cloudflare's free plan: 100 MB). Env-only, like the
# solve knobs; the browser reads it from GET /config.
DEFAULT_UPLOAD_CHUNK_MB = 16
MIN_UPLOAD_CHUNK_MB = 1
MAX_UPLOAD_CHUNK_MB = 64
# The default-enabled rule (SPEC § 5.2 step 5, #211): an object starts drawn when its radius is at
# least this percentage of the image width. 0 draws every object with a known size; the bounds
# are the API's (``ConfigUpdate``).
DEFAULT_MIN_LABEL_RADIUS_PERCENT = 0.4
MIN_MIN_LABEL_RADIUS_PERCENT = 0.0
MAX_MIN_LABEL_RADIUS_PERCENT = 10.0

# The owner's mark on visitor copies (#303). One line of text; the corner is one of four.
WATERMARK_CORNERS = ("top-left", "top-right", "bottom-left", "bottom-right")
DEFAULT_WATERMARK_CORNER = "bottom-right"
#: By file name, as every font in this project (CLAUDE.md).
DEFAULT_WATERMARK_FONT = "Inter-Regular.ttf"
MAX_FONT_FILE_NAME = 100
#: The mark's size, as named steps (#344): the font size as a share of the picture's shorter
#: side. "medium" is the size every mark had before the setting existed.
WATERMARK_SIZES = {"small": 0.015, "medium": 0.022, "large": 0.032, "xlarge": 0.045}
DEFAULT_WATERMARK_SIZE = "medium"
#: Its opacity in percent. The floor keeps a mark a mark: "watermarked" never means "clean".
MIN_WATERMARK_OPACITY, MAX_WATERMARK_OPACITY = 30, 100
DEFAULT_WATERMARK_OPACITY = 70
#: The rule an object must meet from the observing site (#444): whole degrees above the
#: horizon, for whole minutes. The bounds are the API's too, so they live in models.py.
DEFAULT_OBSERVER_MIN_ALTITUDE = 30
DEFAULT_OBSERVER_MIN_MINUTES = 30

# The AI overview of a published photo (#385). The model id is whatever the owner's key can
# use, so only its shape is checked; the budget is US dollars per calendar month (UTC).
DEFAULT_AI_OVERVIEW_MODEL = "claude-sonnet-5-6"
AI_MODEL_ID = re.compile(r"[a-z0-9][a-z0-9.\-]{0,99}")
DEFAULT_AI_BUDGET_USD = 5.0
MIN_AI_BUDGET_USD = 0.0
MAX_AI_BUDGET_USD = 1000.0

LOCKABLE: dict[str, tuple[str, ...]] = {
    "nova_api_key": ("NOVA_API_KEY", "ASTROMETRY_API_KEY"),
    "anthropic_api_key": ("ANTHROPIC_API_KEY",),
    "max_upload_mb": ("ASTROCAPTION_MAX_UPLOAD_MB",),
    "site_title": ("ASTROCAPTION_SITE_TITLE",),
    "public_gallery_enabled": ("ASTROCAPTION_PUBLIC_GALLERY",),
    "public_plain_zoom": ("ASTROCAPTION_PUBLIC_PLAIN_ZOOM",),
    "min_label_radius_percent": ("ASTROCAPTION_MIN_LABEL_RADIUS_PERCENT",),
}
"""Env vars that pin each lockable config.json field (read-only in the UI when one is set).

The keys are exactly the fields ``load_settings`` may report in ``locked_by``; the values are
tried in order, so the first one set wins and is the name reported in ``locked_by``.
"""

DISK_FULL_ERRNOS = frozenset({errno.ENOSPC, errno.EDQUOT})


def write_failure_message(subject: str, *, disk_full: bool) -> str:
    """What the owner is told when ``subject`` could not be written to ./data (API and CLI)."""
    if disk_full:
        return (
            f"{subject} could not be saved: the disk holding ./data is full. "
            "Free some space and try again."
        )
    return (
        f"{subject} could not be saved: the server could not write to ./data. "
        "The server log says why."
    )


CONFIG_FIX_HINT = "fix it, or remove it and run setup again (removing it resets the owner password)"
"""How every ``config_error`` sentence ends: what the owner can actually do about it."""

CONFIG_UNREADABLE = f"config.json could not be read; {CONFIG_FIX_HINT}"
CONFIG_NOT_JSON = f"config.json is not valid JSON; {CONFIG_FIX_HINT}"
CONFIG_NOT_OBJECT = f"config.json must contain a JSON object; {CONFIG_FIX_HINT}"


class ConfigError(ValueError):
    """config.json exists but cannot be used.

    ``public`` is the fixed sentence users are shown (SPEC § 5.1 step 7: no server paths,
    no exception text); ``detail`` carries the reason, for the server log only. ``fault`` marks
    a file the server could not *read* (permissions, I/O) as opposed to one that is there but
    says something unusable: the API answers the first with a 500 and the second with a 409
    (#47), since only the second is a state the owner put the file in.
    """

    def __init__(self, public: str, detail: str | None = None, *, fault: bool = False) -> None:
        detail = detail or public
        super().__init__(detail)
        self.public = public
        self.detail = detail
        self.fault = fault


#: What the one site of before the list (#444) is read as.
LEGACY_SITE_ID, LEGACY_SITE_NAME = "home", "Home"


@dataclass(frozen=True)
class ObserverSite:
    """A place the owner observes from (#451). Degrees, north and east positive. With no time
    zone its times are read on the clock of whatever device is looking."""

    id: str
    name: str
    latitude: float
    longitude: float
    time_zone: str | None
    #: Visitors may be shown this site's coordinates on photos taken here (#510).
    public_coordinates: bool = False


@dataclass(frozen=True)
class Equipment:
    """A telescope the owner photographs with (#510): its model and the owner's words about
    it (accessories, camera, settings), one line, empty when there are none."""

    id: str
    name: str
    description: str


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    fonts_dir: Path
    static_dir: Path
    nova_api_key: str | None = field(repr=False)
    max_upload_mb: int
    site_title: str
    #: The owner's words about the site (#448): one line, empty when there are none.
    site_description: str = ""
    public_gallery_enabled: bool = True  # SPEC § 5.5: the logged-out gallery can be switched off
    #: Visitors may zoom the unlabelled photo at full resolution (#303). Off unless the owner
    #: says otherwise: it publishes the originals of every published image.
    public_plain_zoom: bool = False
    #: The owner's mark on every picture a visitor gets (#303). There is a watermark only
    #: while it is enabled and the text is not empty (``watermark.active_watermark``).
    watermark_enabled: bool = False
    watermark_text: str = ""
    watermark_corner: str = DEFAULT_WATERMARK_CORNER
    #: As saved: a bundled font's file name. One that is no longer bundled is replaced by the
    #: default where the mark is made (``watermark.active_watermark``), never here.
    watermark_font: str = DEFAULT_WATERMARK_FONT
    watermark_size: str = DEFAULT_WATERMARK_SIZE
    watermark_opacity: int = DEFAULT_WATERMARK_OPACITY
    # What a visitor's Catalogues pages show (#302); config.json only, no environment override.
    catalogues_show_missing: bool = False  # entries nobody has photographed yet
    #: Visitors see the app's version (the header's link to the project, and `/api/health`).
    #: The owner always does (#384).
    show_version: bool = True
    catalogues_show_completion: bool = True  # each catalogue's total and percentage
    #: Where the owner observes from (#451): the saved sites in the owner's order and the id
    #: of the one the Catalogues page opens on (None exactly when there are no sites); then
    #: what counts as high enough for long enough at every one of them (#444). The owner's,
    #: except what the owner hands visitors of a site a published photo carries (#510): its
    #: name while ``public_show_sites`` is on, its position only when that site is ticked.
    #: ``tags.public_tags`` is the one place that hands either out. config.json only.
    observer_sites: tuple[ObserverSite, ...] = ()
    observer_default_site: str | None = None
    #: How many sites config.json holds that could not be read (#488): only a hand edit gets
    #: here, and the next save of the sites takes them out of the file.
    observer_sites_unread: int = 0
    #: The same of the telescopes (#510).
    equipment_unread: int = 0
    observer_min_altitude: int = DEFAULT_OBSERVER_MIN_ALTITUDE
    observer_min_minutes: int = DEFAULT_OBSERVER_MIN_MINUTES
    #: The owner's telescopes in their order, and the id of the one a new photo gets (None
    #: exactly when there are none); then what visitors are shown of a photo's telescope and
    #: site (#510). All off unless the owner says otherwise. config.json only.
    equipment: tuple[Equipment, ...] = ()
    equipment_default: str | None = None
    public_show_equipment: bool = False
    public_show_sites: bool = False
    public_title_tags: bool = False
    #: The AI overview (#385). The key is a secret like the nova key; the feature is on only
    #: with the switch on and a key set (``ai_overview_on``).
    anthropic_api_key: str | None = field(default=None, repr=False)
    ai_overview_enabled: bool = False
    ai_overview_model: str = DEFAULT_AI_OVERVIEW_MODEL
    ai_overview_web_search: bool = True
    #: Visitors never see the control; overviews are still written.
    ai_overview_signed_in_only: bool = False
    ai_overview_monthly_budget_usd: float = DEFAULT_AI_BUDGET_USD
    nova_base_url: str = DEFAULT_NOVA_BASE_URL
    # The two solve knobs are process-level: read once at start from the environment, never
    # lockable and never on the config page (changing them means restarting the app).
    solve_poll_seconds: float = DEFAULT_POLL_SECONDS
    solve_timeout_seconds: float = DEFAULT_SOLVE_TIMEOUT_SECONDS
    upload_chunk_mb: int = DEFAULT_UPLOAD_CHUNK_MB
    default_style: dict[str, object] = field(default_factory=dict)
    #: The default-enabled threshold (#211), a percentage of the image width; the layout code
    #: takes it as a fraction (``min_label_radius_fraction``).
    min_label_radius_percent: float = DEFAULT_MIN_LABEL_RADIUS_PERCENT
    config_error: str | None = None  # why config.json was ignored, if it was
    config_fault: bool = False  # ... and whether that was a read fault (500) or its content (409)
    password_hash: str | None = field(default=None, repr=False)
    session_secret: str | None = field(default=None, repr=False)
    trust_proxy: bool = False
    locked_by: dict[str, str] = field(default_factory=dict)  # locked field -> the variable name

    @property
    def min_label_radius_fraction(self) -> float:
        return self.min_label_radius_percent / 100.0

    @property
    def uploads_dir(self) -> Path:
        return self.data_dir / "uploads"

    @property
    def partial_uploads_dir(self) -> Path:
        """Chunked uploads in progress (#166); never an image directory."""
        return self.uploads_dir / ".partial"

    @property
    def renders_dir(self) -> Path:
        return self.data_dir / "renders"

    @property
    def db_path(self) -> Path:
        return self.data_dir / "astrocaption.sqlite"

    @property
    def config_path(self) -> Path:
        return self.data_dir / CONFIG_FILE_NAME

    @property
    def nova_api_key_set(self) -> bool:
        return bool(self.nova_api_key)

    @property
    def anthropic_api_key_set(self) -> bool:
        return bool(self.anthropic_api_key)

    @property
    def ai_overview_on(self) -> bool:
        """Whether overviews are written and served at all: the switch and a key."""
        return self.ai_overview_enabled and self.anthropic_api_key_set

    @property
    def setup_required(self) -> bool:
        """No usable owner credentials yet (SPEC § 5.1).

        A corrupt config.json is *not* setup-required: setup stays closed until the owner
        fixes the file. A half-written one (a hash without a secret, or the reverse) is:
        it cannot authenticate anybody, and setup writes both halves fresh.
        """
        return self.config_error is None and (
            self.password_hash is None or self.session_secret is None
        )

    @property
    def auth_ready(self) -> bool:
        return bool(self.password_hash and self.session_secret)

    def ensure_dirs(self) -> None:
        self.uploads_dir.mkdir(parents=True, exist_ok=True)
        self.renders_dir.mkdir(parents=True, exist_ok=True)


def _parse_config(path: Path) -> dict[str, object]:
    try:
        loaded = json.loads(path.read_text(encoding="utf-8"))
    except OSError as exc:
        raise ConfigError(CONFIG_UNREADABLE, f"{path}: {exc.strerror or exc}", fault=True) from exc
    except ValueError as exc:
        raise ConfigError(CONFIG_NOT_JSON, f"{path}: {exc}") from exc
    if not isinstance(loaded, dict):
        raise ConfigError(CONFIG_NOT_OBJECT, f"{path}: top level is {type(loaded).__name__}")
    return loaded


def _from_env(e: Mapping[str, str], name: str) -> tuple[str | None, str | None]:
    """The value pinning ``name``, and the variable it came from; ``(None, None)`` when free."""
    for var in LOCKABLE[name]:
        value = e.get(var)
        # A key variable that is set but blank is no key: it must not lock the field and
        # leave the app without one (#392).
        if value and (name not in _KEYS or value.strip()):
            return value, var
    return None, None


#: The two secrets among the lockable fields.
_KEYS = frozenset({"nova_api_key", "anthropic_api_key"})


def _key(raw: object, name: str) -> str | None:
    """An API key from the environment or config.json: a string with something in it. Any
    other JSON value in the file is ignored with a warning, never stringified into a key."""
    if raw is None:
        return None
    if not isinstance(raw, str):
        log.warning("ignoring %s in config.json: not a string", name)
        return None
    return raw.strip() or None


def _upload_mb(raw: object) -> int:
    """config.json's (or the env's) upload limit, clamped to what the API would accept."""
    try:
        value = int(str(raw)) if raw else DEFAULT_MAX_UPLOAD_MB
    except (TypeError, ValueError):
        log.warning("ignoring max_upload_mb: not a whole number; using %d", DEFAULT_MAX_UPLOAD_MB)
        return DEFAULT_MAX_UPLOAD_MB
    clamped = max(MIN_UPLOAD_MB, min(MAX_UPLOAD_MB, value))
    if clamped != value:
        log.warning(
            "max_upload_mb %d is outside %d-%d; using %d",
            value,
            MIN_UPLOAD_MB,
            MAX_UPLOAD_MB,
            clamped,
        )
    return clamped


def _label_radius_percent(raw: object) -> float:
    """config.json's (or the env's) default-enabled threshold, clamped to the API's bounds.
    ``None`` and a blank string mean "not set"; ``0`` is a value."""
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        return DEFAULT_MIN_LABEL_RADIUS_PERCENT
    try:
        value = float(str(raw))
    except (TypeError, ValueError):
        value = math.nan
    if math.isnan(value):
        log.warning(
            "ignoring min_label_radius_percent: not a number; using %s",
            DEFAULT_MIN_LABEL_RADIUS_PERCENT,
        )
        return DEFAULT_MIN_LABEL_RADIUS_PERCENT
    clamped = max(MIN_MIN_LABEL_RADIUS_PERCENT, min(MAX_MIN_LABEL_RADIUS_PERCENT, value))
    if clamped != value:
        log.warning(
            "min_label_radius_percent %s is outside %s-%s; using %s",
            value,
            MIN_MIN_LABEL_RADIUS_PERCENT,
            MAX_MIN_LABEL_RADIUS_PERCENT,
            clamped,
        )
    return clamped


_FLAG_WORDS = {
    "1": True,
    "true": True,
    "yes": True,
    "on": True,
    "0": False,
    "false": False,
    "no": False,
    "off": False,
}


def _flag_from_env(raw: str, var: str, *, default: bool, otherwise: str) -> bool:
    """An on/off setting from an environment variable's flag word (1/true/yes/on,
    0/false/no/off, case-insensitive); anything else is logged and ``default`` applies, which
    ``otherwise`` puts in words for the owner.

    ``var`` names the variable for the log line; the value itself is never logged
    (CLAUDE.md: reasons only)."""
    word = raw.strip().lower()
    if word in _FLAG_WORDS:
        return _FLAG_WORDS[word]
    log.warning("ignoring %s: not true/false; %s", var, otherwise)
    return default


def _ai_budget_usd(raw: object) -> float:
    """config.json's monthly AI budget. Anything but a number from 0 to 1000 is ignored and the
    default applies: a typo is not clamped, since it must not quietly become a $1000 cap."""
    if raw is None:
        return DEFAULT_AI_BUDGET_USD
    # Compared before float(): an integer too large for a float must not stop the app.
    if (
        isinstance(raw, int | float)
        and not isinstance(raw, bool)
        and MIN_AI_BUDGET_USD <= raw <= MAX_AI_BUDGET_USD
    ):
        return float(raw) + 0.0  # -0.0 is in range, and reads as 0
    log.warning(
        "ignoring ai_overview_monthly_budget_usd in config.json: not a number from %g to %g;"
        " using %g",
        MIN_AI_BUDGET_USD,
        MAX_AI_BUDGET_USD,
        DEFAULT_AI_BUDGET_USD,
    )
    return DEFAULT_AI_BUDGET_USD


def _ai_model(raw: object) -> str:
    """config.json's model id for the AI overview, by shape alone."""
    if raw is None:
        return DEFAULT_AI_OVERVIEW_MODEL
    if isinstance(raw, str) and AI_MODEL_ID.fullmatch(raw.strip()):
        return raw.strip()
    log.warning(
        "ignoring ai_overview_model in config.json: not a model id; using %s",
        DEFAULT_AI_OVERVIEW_MODEL,
    )
    return DEFAULT_AI_OVERVIEW_MODEL


def _bool_from_config(
    cfg: Mapping[str, object], key: str, *, default: bool, otherwise: str = "the default applies"
) -> bool:
    """An on/off setting from config.json: unset means ``default``, a JSON boolean is taken as
    is, anything else is logged by key (never by value) and ``default`` applies. ``otherwise``
    ends the log line with what that means for the owner."""
    raw = cfg.get(key)
    if raw is None:
        return default
    if isinstance(raw, bool):
        return raw
    log.warning("ignoring %s in config.json: not true/false; %s", key, otherwise)
    return default


def is_watermark_text(value: object) -> bool:
    """One line of printable text of a length the stamp can set, already trimmed or not."""
    return (
        isinstance(value, str)
        and len(value.strip()) <= MAX_WATERMARK_TEXT
        and is_one_line(value.strip())
    )


def _site_description(cfg: Mapping[str, object]) -> str:
    raw = cfg.get("site_description")
    if raw is None:
        return ""
    if is_site_description(raw):
        assert isinstance(raw, str)
        return one_line(raw)
    # By key, never by value: the text is the owner's.
    log.warning("ignoring site_description in config.json: not text of at most 300 characters")
    return ""


def _watermark_enabled(cfg: Mapping[str, object]) -> bool:
    """Off when unset. A value that is there and is not true/false counts as on: the owner
    wrote something about wanting a mark, and reading that as "none" would publish clean
    pictures. With no usable text beside it, the gallery then shows nothing
    (``watermark.watermark_blocked``) until the file is repaired."""
    raw = cfg.get("watermark_enabled")
    if raw is None or isinstance(raw, bool):
        return bool(raw)
    log.warning("watermark_enabled in config.json is not true/false; taken as on")
    return True


def _watermark_text(cfg: Mapping[str, object]) -> str:
    raw = cfg.get("watermark_text")
    if raw is None:
        return ""
    if is_watermark_text(raw):
        assert isinstance(raw, str)
        return raw.strip()
    # By key, never by value: the text is the owner's.
    log.warning("ignoring watermark_text in config.json: not one line of at most 80 characters")
    return ""


def _watermark_corner(cfg: Mapping[str, object]) -> str:
    raw = cfg.get("watermark_corner")
    if raw is None or raw in WATERMARK_CORNERS:
        return str(raw) if raw else DEFAULT_WATERMARK_CORNER
    log.warning("ignoring watermark_corner in config.json: not one of the four corners")
    return DEFAULT_WATERMARK_CORNER


def _watermark_size(cfg: Mapping[str, object]) -> str:
    raw = cfg.get("watermark_size")
    if raw is None:
        return DEFAULT_WATERMARK_SIZE
    if isinstance(raw, str) and raw in WATERMARK_SIZES:
        return raw
    log.warning("ignoring watermark_size in config.json: not one of the named sizes")
    return DEFAULT_WATERMARK_SIZE


def _coordinate(raw: object, limit: float) -> float | None:
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return None
    # Compared before it is converted: a whole number too large for a float must read as out
    # of range, not stop the app from starting. A NaN fails the comparison too.
    return float(raw) if -limit <= raw <= limit else None


def _legacy_site(cfg: Mapping[str, object]) -> tuple[ObserverSite, ...] | None:
    """The one site of before the list (#444), read as "Home" on this device's clock: both
    coordinates, or no site. One without the other, or one that is not a number in range,
    is no site, and ``None`` says that something was written and not read (#488). The
    values are never logged: they say where the owner lives."""
    if cfg.get("observer_latitude") is None and cfg.get("observer_longitude") is None:
        return ()
    latitude = _coordinate(cfg.get("observer_latitude"), 90)
    longitude = _coordinate(cfg.get("observer_longitude"), 180)
    if latitude is None or longitude is None:
        log.warning(
            "ignoring observer_latitude and observer_longitude in config.json: the site needs "
            "both, a number from -90 to 90 and one from -180 to 180"
        )
        return None
    return (ObserverSite(LEGACY_SITE_ID, LEGACY_SITE_NAME, latitude, longitude, None),)


def _site_entry(raw: object, where: str) -> ObserverSite | str:
    """One entry of ``observer_sites``, or why it is not a site. A time zone that is not the
    shape of one is read as none: a site is never dropped for its zone (#451)."""
    if not isinstance(raw, Mapping):
        return "not an object"
    if not is_site_id(raw.get("id")):
        return "its id is not 1 to 32 of a-z, 0-9 and -"
    name = site_name(raw.get("name"))
    if name is None:
        return "its name is not one line of 1 to 40 characters"
    latitude = _coordinate(raw.get("latitude"), 90)
    longitude = _coordinate(raw.get("longitude"), 180)
    if latitude is None or longitude is None:
        return "it needs a latitude from -90 to 90 and a longitude from -180 to 180"
    zone = raw.get("time_zone")
    if zone is not None and not is_time_zone_shape(zone):
        log.warning("ignoring the time_zone of %s in config.json: not a zone name", where)
        zone = None
    public = raw.get("public_coordinates", False)
    if not isinstance(public, bool):
        # Read as the careful answer, and the site kept: it is never dropped for this.
        log.warning(
            "ignoring the public_coordinates of %s in config.json: not true or false", where
        )
        public = False
    return ObserverSite(str(raw["id"]), name, latitude, longitude, zone, public)


def _observer_sites(
    cfg: Mapping[str, object],
) -> tuple[tuple[ObserverSite, ...], str | None, int]:
    """The observing sites, the default one's id (#451) and how many sites the file holds
    that were not read (#488). An entry that is not a site is dropped and the rest kept, by
    position and reason, never by value: the names and the numbers say where the owner
    goes. A file from before the list is read as its one site; it is rewritten by the first
    save of the sites, not here.

    The count is what the next save of the sites would take out of the file for good: each
    entry dropped, each one past the cap, and one for a list that is not a list or an old
    site that is half a site. A time zone read as none and a default that names no site
    lose no site and are not counted. Old coordinates beside the list are counted as one,
    readable or not: the list is what is read, and a save of it removes them."""
    raw = cfg.get("observer_sites")
    unread = 0
    if raw is not None and (
        cfg.get("observer_latitude") is not None or cfg.get("observer_longitude") is not None
    ):
        log.warning(
            "ignoring observer_latitude and observer_longitude in config.json: "
            "observer_sites is there too"
        )
        unread = 1
    sites: tuple[ObserverSite, ...]
    if raw is None:
        legacy = _legacy_site(cfg)
        if legacy is None:
            unread = 1
        sites = legacy or ()
    elif not isinstance(raw, list):
        log.warning("ignoring observer_sites in config.json: not a list")
        unread += 1
        sites = ()
    else:
        kept: list[ObserverSite] = []
        for index, entry in enumerate(raw):
            where = f"observer_sites[{index}]"
            site = _site_entry(entry, where)
            if not isinstance(site, str):
                if any(site.id == other.id for other in kept):
                    site = "another site has its id"
                elif any(site.name.casefold() == other.name.casefold() for other in kept):
                    site = "another site has its name"
            if isinstance(site, str):
                log.warning("ignoring %s in config.json: %s", where, site)
                unread += 1
            elif len(kept) == MAX_OBSERVER_SITES:
                log.warning(
                    "ignoring observer_sites past the first %d in config.json", MAX_OBSERVER_SITES
                )
                unread += len(raw) - index
                break
            else:
                kept.append(site)
        sites = tuple(kept)
    if not sites:
        return (), None, unread
    default = cfg.get("observer_default_site")
    if not any(site.id == default for site in sites):
        if raw is not None and default is not None:
            log.warning("observer_default_site in config.json names no site; using the first one")
        default = sites[0].id
    return sites, str(default), unread


def _equipment_entry(raw: object) -> Equipment | str:
    """One entry of ``equipment``, or why it is not a telescope."""
    if not isinstance(raw, Mapping):
        return "not an object"
    if not is_site_id(raw.get("id")):
        return "its id is not 1 to 32 of a-z, 0-9 and -"
    name = site_name(raw.get("name"))
    if name is None:
        return "its name is not one line of 1 to 40 characters"
    words = raw.get("description")  # left out or null: it has none
    description = equipment_description("" if words is None else words)
    if description is None:
        return "its description is not one line of at most 300 characters"
    return Equipment(str(raw["id"]), name, description)


def _equipment(cfg: Mapping[str, object]) -> tuple[tuple[Equipment, ...], str | None, int]:
    """The owner's telescopes, the default one's id (#510) and how many the file holds that
    were not read: what the next save of the telescopes would take out of it for good, as
    `_observer_sites` counts the sites. An entry that is not a telescope is dropped and the
    rest kept, said by its position and the reason, never by a value."""
    raw = cfg.get("equipment")
    if raw is None:
        return (), None, 0
    if not isinstance(raw, list):
        log.warning("ignoring equipment in config.json: not a list")
        return (), None, 1
    unread = 0
    kept: list[Equipment] = []
    for index, entry in enumerate(raw):
        item = _equipment_entry(entry)
        if not isinstance(item, str):
            if any(item.id == other.id for other in kept):
                item = "another telescope has its id"
            elif any(item.name.casefold() == other.name.casefold() for other in kept):
                item = "another telescope has its name"
        if isinstance(item, str):
            log.warning("ignoring equipment[%d] in config.json: %s", index, item)
            unread += 1
        elif len(kept) == MAX_EQUIPMENT:
            log.warning("ignoring equipment past the first %d in config.json", MAX_EQUIPMENT)
            unread += len(raw) - index
            break
        else:
            kept.append(item)
    if not kept:
        return (), None, unread
    default = cfg.get("equipment_default")
    if not any(item.id == default for item in kept):
        if default is not None:
            log.warning("equipment_default in config.json names no telescope; using the first one")
        default = kept[0].id
    return tuple(kept), str(default), unread


def _whole_from_config(
    cfg: Mapping[str, object], key: str, *, default: int, low: int, high: int
) -> int:
    """A whole number within the bounds. Anything else is ignored, never clamped."""
    raw = cfg.get(key)
    if raw is None:
        return default
    if isinstance(raw, int) and not isinstance(raw, bool) and low <= raw <= high:
        return raw
    log.warning("ignoring %s in config.json: not a whole number from %d to %d", key, low, high)
    return default


def _watermark_opacity(cfg: Mapping[str, object]) -> int:
    """A whole percentage within the bounds. Anything else is ignored, never clamped: a typo
    must not quietly become a mark nobody can see, or one stronger than was meant."""
    raw = cfg.get("watermark_opacity")
    if raw is None:
        return DEFAULT_WATERMARK_OPACITY
    if (
        isinstance(raw, int)
        and not isinstance(raw, bool)
        and MIN_WATERMARK_OPACITY <= raw <= MAX_WATERMARK_OPACITY
    ):
        return raw
    log.warning(
        "ignoring watermark_opacity in config.json: not a whole number from %d to %d",
        MIN_WATERMARK_OPACITY,
        MAX_WATERMARK_OPACITY,
    )
    return DEFAULT_WATERMARK_OPACITY


def _watermark_font(cfg: Mapping[str, object]) -> str:
    raw = cfg.get("watermark_font")
    if raw is None:
        return DEFAULT_WATERMARK_FONT
    if (
        isinstance(raw, str)
        and 0 < len(raw) <= MAX_FONT_FILE_NAME
        and Path(raw).name == raw
        and raw.lower().endswith(".ttf")
    ):
        return raw
    log.warning("ignoring watermark_font in config.json: not a font file name")
    return DEFAULT_WATERMARK_FONT


def _positive_seconds(raw: object, *, default: float, name: str, lo: float, hi: float) -> float:
    """A number of seconds from the environment, bounded by ``lo``-``hi``.

    Unset or blank falls back to ``default`` silently (not configured); anything that is not a
    finite number in range falls back with one warning line naming the variable and the bounds
    (misconfigured). The value itself is never echoed, like every other line in this module.
    """
    text = str(raw).strip() if raw is not None else ""
    if not text:
        return default
    try:
        value = float(text)
    except ValueError:
        value = math.nan
    if not math.isfinite(value) or not lo <= value <= hi:
        log.warning(
            "%s is not a number of seconds between %g and %g; using %g", name, lo, hi, default
        )
        return default
    return value


def _normalise_style(raw: object) -> dict[str, object]:
    """config.json's ``default_style``, as the same overrides ``PUT /api/config`` would store.

    Best effort: a file the page cannot represent should not cost the owner the fields that
    are fine, so only the bad ones (and fields the model does not know) are dropped, each with
    a log line naming the field and the reason, never the value (CLAUDE.md).
    """
    if not isinstance(raw, Mapping):
        if raw is not None:
            log.warning("ignoring default_style in config.json: not a JSON object")
        return {}
    overrides, dropped = validate_dropping_bad_fields(
        StyleOverrides, {str(k): v for k, v in raw.items()}
    )
    for name, reason in dropped.items():
        log.warning("ignoring default_style.%s in config.json: %s", name, reason)
    return overrides.overrides()


def load_settings(env: Mapping[str, str] | None = None) -> Settings:
    """Build settings from the environment (default ``os.environ``) and ``config.json``."""
    e = os.environ if env is None else env
    data_dir = Path(e.get("ASTROCAPTION_DATA_DIR", str(REPO_ROOT / "data"))).resolve()
    fonts_dir = Path(e.get("ASTROCAPTION_FONTS_DIR", str(REPO_ROOT / "fonts"))).resolve()
    static_dir = Path(e.get("ASTROCAPTION_STATIC_DIR", str(REPO_ROOT / "backend" / "static")))

    cfg: dict[str, object] = {}
    config_error: str | None = None
    config_fault = False
    config_path = data_dir / CONFIG_FILE_NAME
    if config_path.is_file():
        try:
            cfg = _parse_config(config_path)
        except ConfigError as exc:
            config_error = exc.public  # what the API may show; the reason stays in the log
            config_fault = exc.fault
            log.warning("ignoring config.json: %s", exc.detail)

    from_env = {name: _from_env(e, name) for name in LOCKABLE}
    locked_by = {name: var for name, (_, var) in from_env.items() if var is not None}

    key = from_env["nova_api_key"][0] or cfg.get("nova_api_key")
    claude_key = from_env["anthropic_api_key"][0] or cfg.get("anthropic_api_key")
    max_mb = _upload_mb(from_env["max_upload_mb"][0] or cfg.get("max_upload_mb"))
    title = from_env["site_title"][0] or cfg.get("site_title") or DEFAULT_SITE_TITLE
    gallery_env, gallery_var = from_env["public_gallery_enabled"]
    gallery_on = (
        _flag_from_env(
            gallery_env,
            gallery_var or "ASTROCAPTION_PUBLIC_GALLERY",
            default=True,
            otherwise="the public gallery stays on",
        )
        if gallery_env is not None
        else _bool_from_config(
            cfg, "public_gallery_enabled", default=True, otherwise="the public gallery stays on"
        )
    )
    # An unreadable value never exposes anything: off, whichever of the two it came from.
    plain_off = "unlabelled zoom stays off"
    plain_env, plain_var = from_env["public_plain_zoom"]
    plain_zoom = (
        _flag_from_env(
            plain_env,
            plain_var or "ASTROCAPTION_PUBLIC_PLAIN_ZOOM",
            default=False,
            otherwise=plain_off,
        )
        if plain_env is not None
        else _bool_from_config(cfg, "public_plain_zoom", default=False, otherwise=plain_off)
    )
    default_style = _normalise_style(cfg.get("default_style"))
    radius_env = from_env["min_label_radius_percent"][0]
    min_label_radius = _label_radius_percent(
        radius_env if radius_env is not None else cfg.get("min_label_radius_percent")
    )
    poll_seconds = _positive_seconds(
        e.get("ASTROCAPTION_SOLVE_POLL_SECONDS"),
        default=DEFAULT_POLL_SECONDS,
        name="ASTROCAPTION_SOLVE_POLL_SECONDS",
        lo=0.1,
        hi=3600,
    )
    solve_timeout = _positive_seconds(
        e.get("ASTROCAPTION_SOLVE_TIMEOUT_SECONDS"),
        default=DEFAULT_SOLVE_TIMEOUT_SECONDS,
        name="ASTROCAPTION_SOLVE_TIMEOUT_SECONDS",
        lo=1,
        hi=86400,
    )
    chunk_mb = int(
        _positive_seconds(
            e.get("ASTROCAPTION_UPLOAD_CHUNK_MB"),
            default=DEFAULT_UPLOAD_CHUNK_MB,
            name="ASTROCAPTION_UPLOAD_CHUNK_MB",
            lo=MIN_UPLOAD_CHUNK_MB,
            hi=MAX_UPLOAD_CHUNK_MB,
        )
    )
    raw_hash = cfg.get("password_hash")
    raw_secret = cfg.get("session_secret")
    password_hash = raw_hash if isinstance(raw_hash, str) and raw_hash else None
    session_secret = raw_secret if isinstance(raw_secret, str) and raw_secret else None
    if config_error is None and (password_hash is None) != (session_secret is None):
        log.warning(
            "config.json has a password_hash but no session_secret (or vice versa); "
            "setup will run again"
        )

    sites, default_site, sites_unread = _observer_sites(cfg)
    equipment, equipment_default, equipment_unread = _equipment(cfg)
    return Settings(
        data_dir=data_dir,
        fonts_dir=fonts_dir,
        static_dir=static_dir.resolve(),
        nova_api_key=_key(key, "nova_api_key"),
        max_upload_mb=max_mb,
        site_title=str(title),
        site_description=_site_description(cfg),
        public_gallery_enabled=gallery_on,
        public_plain_zoom=plain_zoom,
        watermark_enabled=_watermark_enabled(cfg),
        watermark_text=_watermark_text(cfg),
        watermark_corner=_watermark_corner(cfg),
        watermark_font=_watermark_font(cfg),
        watermark_size=_watermark_size(cfg),
        watermark_opacity=_watermark_opacity(cfg),
        catalogues_show_missing=_bool_from_config(cfg, "catalogues_show_missing", default=False),
        show_version=_bool_from_config(cfg, "show_version", default=True),
        catalogues_show_completion=_bool_from_config(
            cfg, "catalogues_show_completion", default=True
        ),
        observer_sites=sites,
        observer_default_site=default_site,
        observer_sites_unread=sites_unread,
        observer_min_altitude=_whole_from_config(
            cfg,
            "observer_min_altitude",
            default=DEFAULT_OBSERVER_MIN_ALTITUDE,
            low=MIN_OBSERVER_ALTITUDE,
            high=MAX_OBSERVER_ALTITUDE,
        ),
        observer_min_minutes=_whole_from_config(
            cfg,
            "observer_min_minutes",
            default=DEFAULT_OBSERVER_MIN_MINUTES,
            low=MIN_OBSERVER_MINUTES,
            high=MAX_OBSERVER_MINUTES,
        ),
        equipment=equipment,
        equipment_default=equipment_default,
        equipment_unread=equipment_unread,
        public_show_equipment=_bool_from_config(cfg, "public_show_equipment", default=False),
        public_show_sites=_bool_from_config(cfg, "public_show_sites", default=False),
        public_title_tags=_bool_from_config(cfg, "public_title_tags", default=False),
        anthropic_api_key=_key(claude_key, "anthropic_api_key"),
        ai_overview_enabled=_bool_from_config(cfg, "ai_overview_enabled", default=False),
        ai_overview_model=_ai_model(cfg.get("ai_overview_model")),
        ai_overview_web_search=_bool_from_config(cfg, "ai_overview_web_search", default=True),
        ai_overview_signed_in_only=_bool_from_config(
            cfg, "ai_overview_signed_in_only", default=False
        ),
        ai_overview_monthly_budget_usd=_ai_budget_usd(cfg.get("ai_overview_monthly_budget_usd")),
        nova_base_url=e.get("NOVA_BASE_URL", DEFAULT_NOVA_BASE_URL).rstrip("/"),
        solve_poll_seconds=poll_seconds,
        solve_timeout_seconds=solve_timeout,
        upload_chunk_mb=chunk_mb,
        default_style=default_style,
        min_label_radius_percent=min_label_radius,
        config_error=config_error,
        config_fault=config_fault,
        password_hash=password_hash,
        session_secret=session_secret,
        trust_proxy=e.get("TRUST_PROXY", "").strip().lower() in {"1", "true", "yes"},
        locked_by=locked_by,
    )


def _file_stamp(path: Path) -> tuple[int, int, int] | None:
    """What "the file changed" means here: mtime, size *and* inode.

    ``update_config`` publishes every write with ``os.replace``, so the inode is new each
    time. A password reset (a fixed-length hash swapped for another, in the same second on a
    coarse-mtime filesystem) is therefore always noticed, and the app logs the browsers out
    without a restart.
    """
    try:
        st = path.stat()
    except OSError:
        return None
    return st.st_mtime_ns, st.st_size, st.st_ino


class SettingsSource:
    """Hands out the current ``Settings``, re-reading config.json only when the file changed.

    Built from an explicit ``Settings`` (tests, embedding) it never reloads.
    """

    def __init__(self, fixed: Settings | None = None, env: Mapping[str, str] | None = None) -> None:
        self._fixed = fixed
        self._env = env
        self._current = fixed if fixed is not None else load_settings(env)
        self._stamp = None if fixed is not None else _file_stamp(self._current.config_path)

    def current(self) -> Settings:
        if self._fixed is not None:
            return self._fixed
        stamp = _file_stamp(self._current.config_path)
        if stamp != self._stamp:
            self._stamp = stamp
            self._current = load_settings(self._env)
        return self._current

    def reload(self) -> Settings:
        """Re-read config.json now, whatever the stamp says (after the app itself wrote it)."""
        if self._fixed is not None:
            return self._fixed
        # Stamp first, like current(): a write that lands mid-load is then picked up by the
        # next current() instead of being hidden behind a stamp taken after it.
        stamp = _file_stamp(self._current.config_path)
        self._current = load_settings(self._env)
        self._stamp = stamp
        return self._current


def write_and_reload[T](source: SettingsSource, write: Callable[[], T]) -> tuple[T, Settings]:
    """Run ``write``, then re-read config.json, and hand back both results.

    One thread hop for the pair (both halves block on the filesystem), and the caller gets
    what the write itself produced as well as what the file says afterwards - which are not
    always the same thing, because another process may write between the two.
    """
    written = write()
    return written, source.reload()


@contextmanager
def config_write_lock(path: Path) -> Iterator[None]:
    """Hold ``config.json.lock`` exclusively while config.json is read and rewritten.

    The app's own writers share an asyncio lock, but the CLI (``app.cli reset-password``)
    is a second process on the same file: without this, its read-modify-write could
    interleave with the config page's and drop one of the two changes. The lock file is
    only a handle for ``flock`` - it stays empty, and a leftover one is harmless. It lives
    next to config.json, so the data directory is created here if it is missing.

    ``update_config`` takes it around its own merge; a caller whose *decision* must also be
    covered (``auth.set_owner_password``: read, decide, write, read back) holds it itself and
    writes with ``_merge_and_write``. It must not call ``update_config`` while holding it:
    ``flock`` locks conflict between two descriptors in the same process, so that would
    wait on itself forever.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path.with_suffix(".json.lock"), os.O_WRONLY | os.O_CREAT, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)  # releases the lock


def update_config(path: Path, updates: Mapping[str, object | None]) -> None:
    """Merge ``updates`` into config.json atomically. ``None`` removes a key.

    The file is published with ``os.replace``, so the process that writes becomes its owner:
    a root run leaves a file the app's own user cannot read (the CLI refuses that case).

    Written as a private file (0600): it holds the password hash and the session secret.
    A file that cannot be parsed is left untouched and reported, never replaced. Parse,
    write and rename happen under a cross-process lock, so two writers never lose an update.
    """
    with config_write_lock(path):
        _merge_and_write(path, updates)


def _merge_and_write(path: Path, updates: Mapping[str, object | None]) -> None:
    """``update_config`` without the lock: for a caller that already holds ``config_write_lock``."""
    current: dict[str, object] = _parse_config(path) if path.is_file() else {}
    for key, value in updates.items():
        if value is None:
            current.pop(key, None)
        else:
            current[key] = value
    # A unique temp name, not a fixed one: two writers (and a crashed earlier run)
    # must never share the half-written file that is about to be published.
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=".config-", suffix=".tmp")
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(current, fh, indent=2)
            fh.write("\n")
            fh.flush()
            os.fsync(fh.fileno())  # the bytes, before the rename that publishes them
        os.replace(tmp, path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    _fsync_dir(path.parent)  # and the rename itself, or a crash can lose the whole file
    try:
        os.chmod(path, 0o600)
    except OSError:
        log.warning("could not restrict permissions on %s", path.name)


def _fsync_dir(directory: Path) -> None:
    """Best effort: some filesystems (and Windows) refuse to fsync a directory."""
    try:
        fd = os.open(directory, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        pass
    finally:
        os.close(fd)
