"""Pydantic models shared by the API, the solver pipeline and the renderer.

Geometry is always in original-image pixels (see CLAUDE.md).
"""

from __future__ import annotations

import logging
import re
import unicodedata
from collections.abc import Callable, Mapping
from datetime import UTC, datetime
from enum import StrEnum
from typing import Annotated, Any, Literal, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictFloat,
    StrictInt,
    StrictStr,
    StringConstraints,
    ValidationError,
    ValidationInfo,
    field_validator,
    model_validator,
)
from pydantic_core import PydanticCustomError

log = logging.getLogger(__name__)


def utcnow_iso() -> str:
    return datetime.now(UTC).replace(microsecond=0).isoformat()


class SolveStatus(StrEnum):
    PENDING = "pending"
    SOLVING = "solving"
    SOLVED = "solved"
    FAILED = "failed"


SolveFailureKind = Literal["timeout", "failed", "error"]
"""Why a FAILED row failed, so the API can tell a resumable failure from a dead one.

``timeout``: the worker gave up waiting while nova was still working — the stored submission
may well have finished since, so Check again can resume it. ``failed``: nova answered with a
failure, or the solve was refused before nova ever saw it. ``error``: an unexpected error on
this server. Only ``timeout`` is resumable; see ``ImageOut.check_available``.
"""


# ---------------------------------------------------------------------------
# Catalogue objects (immutable after a solve)
# ---------------------------------------------------------------------------

DEFAULT_MAX_ALIASES = 2
MAX_ALIASES = 5


class SolveObject(BaseModel):
    """One catalogued object nova found in the field, in original pixels."""

    id: int
    catalog_names: list[str] = Field(min_length=1)
    type: str
    x: float
    y: float
    radius: float = 0.0
    #: The Objects-tab bucket. None until stored: ``Database`` classifies at insert (schema 8)
    #: and reads it back, so the editor's chips and the list's kind filter share one answer.
    kind: ObjectKind | None = None

    def primary_name_for(self, preference: NamePreference = "popular") -> str:
        return primary_name(self.catalog_names, preference)

    def aliases_for(
        self, preference: NamePreference = "popular", max_aliases: int = DEFAULT_MAX_ALIASES
    ) -> list[str]:
        return alias_names(self.catalog_names, preference, max_aliases)

    @property
    def primary_name(self) -> str:
        return self.primary_name_for()

    @property
    def aliases(self) -> list[str]:
        """The alias line under the default preference and cap (see `alias_names`)."""
        return self.aliases_for()


ObjectKind = Literal["galaxy", "nebula", "cluster", "star", "other"]
"""Objects-tab bucket, stored per object at insert (``objects.kind``, schema 8) from OpenNGC's
type (see ``app.catalog.kind_for``) and nova's object type."""

NamePreference = Literal["popular", "ngc_ic"]
"""Which catalogue designation becomes the label's primary line.

``popular``: Messier, Caldwell, Sharpless and Barnard first, then NGC, then IC, then other
deep-sky catalogues (Collinder, Melotte, LBN, ...), then common names. ``ngc_ic``: NGC and IC
first, then the rest in the same order. For stars the proper name wins, then the Bayer
letter, then the Flamsteed number; star catalogues (HD, HIP, SAO, ...) always come last.
"""

_STAR_CATALOGUES = frozenset(
    {
        "HD",
        "HIP",
        "SAO",
        "TYC",
        "HR",
        "BD",
        "CD",
        "CPD",
        "GSC",
        "GAIA",
        "UCAC",
        "TIC",
        "PPM",
        "GJ",
        "GL",
        "WDS",
        "ADS",
        "HIC",
    }
)
_DSO_CATALOGUES = frozenset(
    {
        "CR",
        "COLLINDER",
        "MEL",
        "MELOTTE",
        "TR",
        "TRUMPLER",
        "STOCK",
        "KING",
        "BERKELEY",
        "BE",
        "RU",
        "RUPRECHT",
        "LDN",
        "LBN",
        "VDB",
        "CED",
        "CEDERBLAD",
        "RCW",
        "GUM",
        "ARP",
        "HCG",
        "HICKSON",
        "MRK",
        "PK",
        "PNG",
        "MINKOWSKI",
        "JONES",
        "KOHOUTEK",
        "UGC",
        "PGC",
        "ESO",
        "MCG",
        "DDO",
        "HOLMBERG",
        "SNR",
        "CTB",
        "DWB",
        "VV",
        "AM",
        "PAL",
        "PALOMAR",
        "TERZAN",
        "PISMIS",
        "WESTERLUND",
        "BASEL",
        "HAFFNER",
        "BOCHUM",
        "CZERNIK",
        "DOLIDZE",
        "ROSLUND",
        "HARVARD",
        "ABELL",
    }
)
_NAME_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("messier", re.compile(r"(?:M|Messier)\s?\d+[a-z]?", re.IGNORECASE)),
    ("caldwell", re.compile(r"(?:C|Caldwell)\s?\d+", re.IGNORECASE)),
    ("sharpless", re.compile(r"(?:Sh\s?2|Sharpless)\s?-?\s?\d+[a-z]?", re.IGNORECASE)),
    ("barnard", re.compile(r"(?:B|Barnard)\s?\d+[a-z]?", re.IGNORECASE)),
    ("ngc", re.compile(r"NGC\s?\d+[a-z]?", re.IGNORECASE)),
    ("ic", re.compile(r"IC\s?\d+[a-z]?", re.IGNORECASE)),
)
_DESIGNATION = re.compile(r"([A-Za-z]+)\s?-?\s?[+-]?\d")
# "ι Ori", "θ1 Ori C", "c Ori": one Greek or Latin letter, optional index, constellation, component
_BAYER = re.compile(r"[A-Za-z\u0370-\u03ff]\d?\s[A-Z][A-Za-z]{2}(?:\s[A-Z])?")
# "44 Ori", "41 Ori A"
_FLAMSTEED = re.compile(r"\d{1,3}\s[A-Z][A-Za-z]{2}(?:\s[A-Z])?")
_RANKING: dict[str, tuple[str, ...]] = {
    "popular": (
        "messier",
        "caldwell",
        "sharpless",
        "barnard",
        "ngc",
        "ic",
        "catalogue",
        "designation",
        "common",
        "bayer",
        "flamsteed",
        "star",
    ),
    "ngc_ic": (
        "ngc",
        "ic",
        "messier",
        "caldwell",
        "sharpless",
        "barnard",
        "catalogue",
        "designation",
        "common",
        "bayer",
        "flamsteed",
        "star",
    ),
}


def name_category(name: str) -> str:
    """Classify a catalogue name.

    messier | caldwell | sharpless | barnard | ngc | ic | catalogue (other deep-sky) |
    bayer | flamsteed | star (HD/HIP/SAO ...) | designation (unknown abbr.) | common
    """
    n = name.strip()
    for category, pattern in _NAME_PATTERNS:
        if pattern.fullmatch(n):
            return category
    if _FLAMSTEED.fullmatch(n):
        return "flamsteed"
    if _BAYER.fullmatch(n):
        return "bayer"
    m = _DESIGNATION.match(n)
    if m:
        prefix = m.group(1).upper()
        if prefix in _STAR_CATALOGUES:
            return "star"
        if prefix in _DSO_CATALOGUES:
            return "catalogue"
        return "designation"
    return "common"


def _ranked(names: list[str], key: Callable[[str], int]) -> list[str]:
    """Names sorted by ``key``, ties in nova's original order (names.ts ``ranked``)."""
    return [n for _, n in sorted(enumerate(names), key=lambda kv: (key(kv[1]), kv[0]))]


def primary_name(names: list[str], preference: NamePreference = "popular") -> str:
    """Pick the label's primary line; ties keep nova's original order."""
    if not names:
        raise ValueError("primary_name needs at least one catalogue name")
    order = _RANKING[preference]
    return _ranked(names, lambda n: order.index(name_category(n)))[0]


def alias_names(
    names: list[str], preference: NamePreference = "popular", max_aliases: int = DEFAULT_MAX_ALIASES
) -> list[str]:
    """The alias line, in order and capped (SPEC § 6.2):

    1. the primary is dropped;
    2. star-catalogue ids and unknown abbreviations are dropped when a better alias exists;
    3. a common name contained in another common name of the same object is dropped
       (case-insensitive, whole string: "Orion Nebula" inside "Great Orion Nebula");
    4. common names first in nova's order, then the rest in the primary-name ranking order;
    5. the first ``max_aliases`` survive.

    ``frontend/src/editor/names.ts`` is a line-by-line port; ``make names-vectors`` pins the two.
    """
    primary = primary_name(names, preference)
    rest = [n for n in names if n != primary]
    category = {n: name_category(n) for n in rest}
    weak = {"star", "designation"}
    if any(category[n] not in weak for n in rest):
        rest = [n for n in rest if category[n] not in weak]
    commons = [n for n in rest if category[n] == "common"]

    def nested(n: str) -> bool:
        return category[n] == "common" and any(o != n and n.lower() in o.lower() for o in commons)

    rest = [n for n in rest if not nested(n)]
    order = _RANKING[preference]
    key = lambda n: 0 if category[n] == "common" else 1 + order.index(category[n])
    return _ranked(rest, key)[:max_aliases]


# ---------------------------------------------------------------------------
# Annotation layout (editable)
# ---------------------------------------------------------------------------

LeaderMode = Literal["auto", "on", "off"]


MIN_FONT_SIZE = 6
MAX_FONT_SIZE = 500
MAX_STROKE_WIDTH = 100
MAX_MARKER_MIN_RADIUS = 400
MAX_TEXT_OVERRIDE = 200
MAX_LABELS = 5000

HEX_COLOR = r"^#[0-9A-Fa-f]{6}$"
HexColor = Annotated[str, StringConstraints(pattern=HEX_COLOR)]


class StyleConfig(BaseModel):
    """Global style for one image. All lengths are original-image pixels; colours are #RRGGBB.
    Unknown fields are refused so a typo cannot be stored (rows are written by this model).
    ``max_aliases`` caps the alias line (0 means none)."""

    model_config = ConfigDict(extra="forbid")

    font_file: str = "Inter-Regular.ttf"
    font_size: int = Field(default=24, ge=MIN_FONT_SIZE, le=MAX_FONT_SIZE)
    text_color: HexColor = "#FFFFFF"
    marker_color: HexColor = "#FFD54A"
    leader_color: HexColor = "#FFD54A"
    halo: bool = True
    halo_color: HexColor = "#000000"
    halo_width: int = Field(default=2, ge=0, le=MAX_STROKE_WIDTH)
    marker_width: int = Field(default=2, ge=1, le=MAX_STROKE_WIDTH)
    marker_min_radius: int = Field(default=6, ge=1, le=MAX_MARKER_MIN_RADIUS)
    show_aliases: bool = True
    max_aliases: int = Field(default=DEFAULT_MAX_ALIASES, ge=0, le=MAX_ALIASES)
    name_preference: NamePreference = "popular"


class Label(BaseModel):
    """Layout of one object's call-out. ``x, y`` is the top-left of the text box.
    Unknown fields are refused so a typo cannot be stored (rows are written by this model)."""

    model_config = ConfigDict(extra="forbid")

    object_id: int
    enabled: bool = True
    x: float = Field(default=0.0, allow_inf_nan=False)
    y: float = Field(default=0.0, allow_inf_nan=False)
    font_size: int | None = Field(default=None, ge=MIN_FONT_SIZE, le=MAX_FONT_SIZE)
    text_override: str | None = Field(default=None, max_length=MAX_TEXT_OVERRIDE)
    color: HexColor | None = None
    show_aliases: bool | None = None
    leader: LeaderMode = "auto"
    collided: bool = False
    # Kept where the owner put it: a drag, or the toolbar's Pin button, pins a label, and the
    # placer treats it as a fixed obstacle until Reset position (the toolbar, for the selected
    # labels) or Reset positions (the layout tab, for all of them) unpins it.
    pinned: bool = False


class Annotations(BaseModel):
    image_id: str
    style: StyleConfig
    labels: list[Label]
    version: int = 1
    updated_at: str = Field(default_factory=utcnow_iso)
    # the stored font_file when `style.font_file` had to be replaced by the default (GET only)
    font_fallback: str | None = None
    #: The rendered document's identity by content (``db.content_hash``: style, labels and the
    #: objects' names), filled on every read; what ``images.exported_hash`` is compared with (#91).
    content_hash: str | None = None


class AnnotationsUpdate(BaseModel):
    """What the editor sends to ``PUT /annotations`` and ``POST /autoarrange``: the document it
    holds. ``image_id`` and ``updated_at`` are declared only so a GET body can be sent straight
    back without stripping them first; they are the server's and are never read. ``version`` is
    the one it loaded, for the conflict check. Every other unknown field is refused so a typo
    cannot be stored."""

    model_config = ConfigDict(extra="forbid")

    image_id: str | None = None  # the server's; accepted so a GET body can be sent back, never read
    updated_at: str | None = (
        None  # the server's; accepted so a GET body can be sent back, never read
    )
    style: StyleConfig
    labels: list[Label] = Field(max_length=MAX_LABELS)
    version: int = Field(ge=1)
    font_fallback: str | None = (
        None  # the server's; accepted so a GET body can be sent back, never read
    )
    content_hash: str | None = (
        None  # the server's; accepted so a GET body can be sent back, never read
    )


class AutoarrangeRequest(AnnotationsUpdate):
    """``POST /autoarrange``: the document, plus whether to discard every pin first (the Layout
    tab's Reset positions). ``PUT /annotations`` keeps taking the plain document, so ``reset``
    cannot be stored by accident."""

    reset: bool = False


# ---------------------------------------------------------------------------
# Images
# ---------------------------------------------------------------------------


class Calibration(BaseModel):
    """Nova's calibration summary for a solved job (degrees, arcsec/px)."""

    ra: float
    dec: float
    radius: float
    pixscale: float
    orientation: float
    parity: float


class SolveHints(BaseModel):
    """Optional hints passed to the solver when re-solving after a failure (#29).

    Focal length and pixel size become nova's scale hint; ``downsample_factor`` is passed
    through; centre and radius (degrees) narrow the search to one patch of sky and are only
    meaningful together, so a partial position hint is refused rather than half-applied."""

    focal_length_mm: float | None = Field(default=None, gt=0)
    pixel_size_um: float | None = Field(default=None, gt=0)
    scale_tolerance_pct: float = Field(default=20.0, gt=0, le=100)
    downsample_factor: int | None = Field(default=None, ge=2, le=8)
    center_ra: float | None = Field(default=None, ge=0, le=360)
    center_dec: float | None = Field(default=None, ge=-90, le=90)
    radius_deg: float | None = Field(default=None, gt=0, le=180)

    @model_validator(mode="after")
    def _position_hint_is_all_or_nothing(self) -> SolveHints:
        given = [self.center_ra, self.center_dec, self.radius_deg]
        if any(v is not None for v in given) and not all(v is not None for v in given):
            raise PydanticCustomError(
                "position_hint_incomplete", "centre RA, Dec and radius must be given together"
            )
        return self

    @property
    def arcsec_per_pixel(self) -> float | None:
        if self.focal_length_mm is None or self.pixel_size_um is None:
            return None
        return 206.265 * self.pixel_size_um / self.focal_length_mm


class ImageRecord(BaseModel):
    """Row of the ``images`` table."""

    id: str
    created_at: str
    updated_at: str
    title: str
    original_name: str
    original_path: str
    preview_path: str
    thumb_path: str
    width: int
    height: int
    solve_status: SolveStatus = SolveStatus.PENDING
    solve_error: str | None = None
    # A SolveFailureKind while the row is FAILED, NULL otherwise; plain ``str`` because a row
    # written by a future build (or hand-edited) must still load.
    solve_failure: str | None = None
    solve_scale: float = 1.0
    nova_submission_id: int | None = None
    nova_job_id: int | None = None
    wcs_text: str | None = None
    calibration: Calibration | None = None
    solve_hints: SolveHints | None = None  # persisted so a restart keeps the owner's hints
    published: bool = False
    exported_at: str | None = None
    #: ``content_hash`` of the annotations document the last export rendered (#91).
    exported_hash: str | None = None
    #: Version of objects.json the stored objects were looked up against; NULL before the local
    #: catalogue existed. The startup backfill brings stale rows up to the shipped version (#17).
    objects_catalog: str | None = None
    #: The label list the last export drew, as ``ai.facts.facts_json`` writes it (#385): the
    #: AI overview is written from what is on the picture, not from what the editor holds now.
    #: NULL for an export made before schema 12.
    exported_labels_json: str | None = None
    #: The telescope and the site the photo was taken with and from (#510): ids of
    #: ``Settings.equipment`` and ``Settings.observer_sites``. NULL is none; an id the config
    #: no longer holds reads as none everywhere.
    equipment_id: str | None = None
    site_id: str | None = None
    #: The day the uploaded file says it was taken (#535), ``YYYY-MM-DD`` from its EXIF
    #: ``DateTimeOriginal``, as the camera's own clock wrote it. ``""`` when the file carries
    #: none; NULL while the file has not been read for it yet (a row from before schema 15,
    #: until the start-up pass gets to it).
    taken_on: str | None = None

    @property
    def taken_day(self) -> str | None:
        """``taken_on`` when the file carried one, else None."""
        return self.taken_on or None

    @property
    def busy(self) -> bool:
        """A solve is queued or running: the worker owns the row. Every route that would
        change it, or render it, is refused until the worker is done (``api.images``)."""
        return self.solve_status in (SolveStatus.PENDING, SolveStatus.SOLVING)

    @property
    def check_available(self) -> bool:
        """Whether POST /check can resume this row, which is the one thing Check again is for.

        Only a deadline failure is resumable: the submission it still holds may well have
        finished on nova since. A nova FAILURE, a re-submit that failed and left an *earlier*
        attempt's ids on the row, and an unexpected server error are all dead ends where
        resuming would either re-report the same failure or silently adopt a stale job's
        result — Re-solve is the answer there. ``image_out`` reports this and ``check_solve``
        enforces it, so the button the page draws and the route's answer can never disagree.
        """
        return (
            self.solve_status == SolveStatus.FAILED
            and self.solve_failure == "timeout"
            and self.nova_submission_id is not None
        )


# ---------------------------------------------------------------------------
# API payloads
# ---------------------------------------------------------------------------

MIN_UPLOAD_MB = 1
MAX_WATERMARK_TEXT = 80  # characters of the owner's mark on visitor copies (#303)
# The observing site's rule (#444): whole degrees above the horizon, whole minutes above it.
MIN_OBSERVER_ALTITUDE, MAX_OBSERVER_ALTITUDE = 0, 89
MIN_OBSERVER_MINUTES, MAX_OBSERVER_MINUTES = 1, 720

# Control characters, line and paragraph separators, and code points that are nobody's
# character. Not ``str.isprintable``: that also refuses the no-break space of a name and the
# joiners Persian and several Indic scripts write with.
_NOT_IN_ONE_LINE = frozenset({"Cc", "Zl", "Zp", "Cs", "Co", "Cn"})


def is_one_line(text: str) -> bool:
    """Whether ``text`` is a single line of ordinary characters."""
    return all(unicodedata.category(ch) not in _NOT_IN_ONE_LINE for ch in text)


# An observing site (#451). The owner's alone: none of it reaches a visitor.
MAX_OBSERVER_SITES = 20
MAX_SITE_NAME = 40
_SITE_ID = re.compile(r"[a-z0-9-]{1,32}")
_TIME_ZONE_SHAPE = re.compile(r"[A-Za-z0-9_+\-/]{1,64}")


def is_site_id(value: object) -> bool:
    """What the address bar and the default refer to a site by: 1 to 32 of ``a-z 0-9 -``."""
    return isinstance(value, str) and _SITE_ID.fullmatch(value) is not None


def site_name(value: object) -> str | None:
    """``value`` as a site's name, trimmed: one line of plain text of 1 to 40 characters.
    None when it is not one."""
    if not isinstance(value, str):
        return None
    name = value.strip()
    return name if 1 <= len(name) <= MAX_SITE_NAME and is_one_line(name) else None


def is_time_zone_shape(value: object) -> bool:
    """Whether ``value`` has the shape of an IANA zone name ("Africa/Windhoek", "Etc/GMT+12").
    The shape and nothing more: the browser is the only thing that uses the zone, browsers
    still offer spellings this machine's zone data may lack, and a check against it would
    refuse a zone the owner was offered (#451)."""
    return isinstance(value, str) and _TIME_ZONE_SHAPE.fullmatch(value) is not None


#: The site's own words about itself (#448): the gallery's description for search results and
#: link previews, and a paragraph above the gallery.
MAX_SITE_DESCRIPTION = 300


def one_line(text: str) -> str:
    """``text`` as one line: every run of white space, line breaks included, is one space,
    and none at either end. What a multi-line box's contents are stored as when they go into
    one paragraph and one meta tag."""
    return " ".join(text.split())


def is_site_description(value: object) -> bool:
    """A string that, as one line, is ordinary text of a length the setting allows."""
    if not isinstance(value, str):
        return False
    line = one_line(value)
    return len(line) <= MAX_SITE_DESCRIPTION and is_one_line(line)


# A telescope the owner photographs with (#510). Its id and name follow a site's rules
# (``is_site_id``, ``site_name``).
MAX_EQUIPMENT = 20
MAX_EQUIPMENT_DESCRIPTION = 300


def equipment_description(value: object) -> str | None:
    """``value`` as a telescope's description: one line of ordinary text of at most 300
    characters, empty allowed, every run of white space one space. None when it is not one."""
    if not isinstance(value, str):
        return None
    line = one_line(value)
    return line if len(line) <= MAX_EQUIPMENT_DESCRIPTION and is_one_line(line) else None


MAX_UPLOAD_MB = 1024  # the bounds config.json is clamped to and PUT /api/config validates


#: Whether a published image's gallery copies (its zoom tiles and, with a watermark, its stamped
#: previews and download) are all made, being made, or could not be made (#333).
GalleryState = Literal["ok", "preparing", "failed"]
#: What visitors lack meanwhile, the gravest first: the image is not in the gallery at all;
#: they see the previous export or the previous mark; no zoom; no download; no zoom with the
#: labels off.
GalleryEffect = Literal["hidden", "outdated", "no_zoom", "no_download", "no_plain_zoom"]


class GalleryCopies(BaseModel):
    state: GalleryState
    #: None exactly when the state is ``ok``. Never the reason: that is in the server log.
    effect: GalleryEffect | None


class GalleryProblems(BaseModel):
    """How many published images are in each state that is not ``ok``."""

    failed: int
    preparing: int


class GalleryRetryOut(BaseModel):
    queued: int


OverviewJobState = Literal["queued", "writing", "ready", "failed"]


class OverviewRow(BaseModel):
    """Row of ``ai_overviews`` (#385): the text visitors read, and the state of the newest
    job for the image. They are held side by side so that a job that waits or fails never
    takes a readable text away."""

    image_id: str
    #: Of the newest job; ``ready`` means nothing is pending.
    state: OverviewJobState
    queued_at: str | None = None
    #: A retry waits until then.
    not_before: str | None = None
    #: Runs started for this job.
    attempts: int = 0
    #: A fixed code while ``state`` is ``failed``; never anything Anthropic said.
    failure: str | None = None
    #: The labels key the last started job was written from.
    job_key: str | None = None
    # The text; all None until one was written.
    labels_key: str | None = None
    markdown: str | None = None
    blocks_json: str | None = None
    sources_json: str | None = None
    model: str | None = None
    web_search: bool | None = None
    written_at: str | None = None

    @property
    def has_text(self) -> bool:
        return self.written_at is not None


class ImageOverview(BaseModel):
    """An image's AI overview as its owner is told (#385): the state of the newest job."""

    state: Literal["none", "queued", "writing", "ready", "failed"]
    #: Why it failed, as one of the fixed sentences; never a code or anything Anthropic said.
    failure: str | None = None
    #: Why a queued one is not being written now (the budget, the gallery, the account).
    waiting: str | None = None


class AiMissingOut(BaseModel):
    """Published photos that have no overview and none on the way, and what writing them
    will probably cost."""

    count: int
    estimated_usd: float
    #: Published photos left out of ``count`` because what their export drew is not known
    #: (an export from before schema 12, edited since): they have to be exported again.
    needs_export: int = 0


class AiQueuedOut(BaseModel):
    queued: int
    #: Published photos not queued because they have to be exported again first (as in
    #: ``AiMissingOut``).
    needs_export: int = 0


class AiStatusOut(BaseModel):
    #: The account problem the whole queue waits on, as its sentence; None while it moves.
    notice: str | None


class ImageOut(BaseModel):
    id: str
    title: str
    original_name: str
    created_at: str
    #: The day the photo was taken, ``YYYY-MM-DD``, when its file says (#535).
    taken_on: str | None = None
    updated_at: str
    width: int
    height: int
    solve_status: SolveStatus
    solve_error: str | None
    #: The failed solve can be resumed by POST /check: it timed out with a stored submission.
    check_available: bool
    nova_submission_id: int | None
    nova_job_id: int | None
    nova_status_url: str | None
    nova_job_log_url: str | None
    calibration: Calibration | None
    published: bool
    object_count: int
    exported_at: str | None
    #: The stored document's content hash (null until a solve stores one) and the hash of the
    #: document the last export rendered; the pages call the export out of date when they differ
    #: (#91). By content, so an undo back to the exported document reads as exported.
    annotations_hash: str | None
    exported_hash: str | None
    original_format: str
    preview_url: str
    thumb_url: str
    original_url: str
    annotated_preview_url: str | None
    export_url: str | None
    #: The state of its gallery copies; None when nothing of it is public (not published, no
    #: export files, the public gallery off, a watermark switched on with no text).
    gallery: GalleryCopies | None = None
    #: Its AI overview (#385); None while the feature is off or the image is not published.
    overview: ImageOverview | None = None
    #: Its telescope and site (#510): ids the config holds, or null.
    equipment_id: str | None = None
    site_id: str | None = None


class ObjectOut(BaseModel):
    id: int
    catalog_names: list[str]
    primary_name: str
    type: str
    #: The stored Objects-tab bucket (schema 8): nova's ``bright``/``hd`` rows are ``star``, rows
    #: OpenNGC classifies take its kind, everything else is ``other``.
    kind: ObjectKind
    x: float
    y: float
    radius: float


class PublishRequest(BaseModel):
    """``PUT /images/{id}/published``: publishing needs a solved image with an export (§ 5.5)."""

    model_config = ConfigDict(extra="forbid")

    published: bool


class RenameRequest(BaseModel):
    """``PUT /images/{id}/title`` (#231): the new title, trimmed, 1–200 characters (the cap the
    site title and the search share)."""

    model_config = ConfigDict(extra="forbid")

    title: str = Field(max_length=200)

    @field_validator("title", mode="before")
    @classmethod
    def _named(cls, value: object) -> object:
        # Trim first, so the cap measures the name that would be stored; a non-string falls
        # through to pydantic's own type error.
        if isinstance(value, str):
            value = value.strip()
            if not value:
                raise PydanticCustomError("blank", "must not be blank")
        return value


class Page[T](BaseModel):
    """One page of a newest-first list (SPEC § 8). ``next`` is the last item's id, to be sent back
    as ``before`` for the page after it; None when there is none."""

    items: list[T]
    next: str | None


class CatalogueImage(BaseModel):
    """The picture on a catalogue card (#302): the newest image that has the entry."""

    id: str
    title: str
    thumb_url: str


class CatalogueSummary(BaseModel):
    """One catalogue's tile: how much of it has been photographed."""

    key: str
    title: str
    photographed: int
    #: The catalogue's size; null only for a visitor while completion is hidden.
    total: int | None


class CatalogueEntryOut(BaseModel):
    """One card: the bundled entry (``collections.json``) and its photos. Numbers as stored;
    formatting is the page's."""

    designation: str
    name: str | None
    type: str
    constellation: str | None
    ra: float
    dec: float
    size_arcmin: float | None
    magnitude: float | None
    #: "B" when `magnitude` is a blue magnitude, not a visual one (#311).
    magnitude_band: Literal["B"] | None = None
    photos: int
    image: CatalogueImage | None
    #: The newest image that has the entry in frame with its label off (#307): the owner's
    #: explanation of a missing tick. Null when the entry is photographed, and for a visitor.
    unlabelled: CatalogueImage | None = None


class CatalogueDetail(CatalogueSummary):
    entries: list[CatalogueEntryOut]


class PublicCatalogueDetail(CatalogueDetail):
    """A visitor's catalogue, with the two settings that shaped it so the page knows which
    controls to draw."""

    show_missing: bool
    show_completion: bool


class TileSet(BaseModel):
    """One tile pyramid of a published image, for the viewer (#303). Level 0 is ``width`` ×
    ``height`` and each further level half the one before; ``url`` is a template whose
    ``{level}``, ``{col}`` and ``{row}`` the viewer fills in."""

    width: int
    height: int
    tile_size: int
    levels: int
    url: str


class GalleryZoom(BaseModel):
    """The tile sets a visitor may zoom. ``None`` means there are no tiles (yet): the viewer
    shows the preview instead."""

    annotated: TileSet | None = None
    plain: TileSet | None = None


class GalleryNeighbours(BaseModel):
    """Where one published image stands in a filtered gallery list (SPEC § 8, public), for the
    viewer's Previous and Next. The list is newest first: ``previous`` is the newer image,
    ``next`` the older one, None at either end. An image the filter leaves out has no place
    in the list: both None, ``position`` None, ``total`` 0. ``position`` and ``total`` count
    the list's rows, so a row whose export files were removed by hand, which the list skips
    and a step passes over, is still counted."""

    previous: str | None = None
    next: str | None = None
    #: Each neighbour's page address (#449), as its own item's ``path``: what the viewer's
    #: Previous and Next link to, known before the neighbour itself has been read.
    previous_path: str | None = None
    next_path: str | None = None
    #: 1 for the newest image of the list.
    position: int | None = None
    total: int = 0


PublicOverview = Literal["ready", "writing", "none"]


class GalleryEquipment(BaseModel):
    """The telescope of a photo, while the owner shows telescopes to visitors (#510)."""

    name: str
    description: str | None = None


class GallerySite(BaseModel):
    """Where a photo was taken, while the owner shows sites to visitors (#510). The position
    only for a site the owner ticked, at most five decimals; else both None."""

    name: str
    latitude: float | None = None
    longitude: float | None = None


class GalleryItem(BaseModel):
    """One published image as a visitor sees it (SPEC § 8, public). Only URLs under
    ``/api/gallery``; never a path, never anything about the solve."""

    id: str
    #: The image's page (#449): ``/gallery/{its title as a slug}-{the start of its id}``.
    #: The app links to this and never builds one; it changes with a rename, and the address
    #: from before still leads here.
    path: str
    #: The owner's title, then "(Telescope @ Site)" when the owner adds them (#510).
    title: str
    #: What the photo's page says under the title (#510); None when not shown or not set.
    equipment: GalleryEquipment | None = None
    site: GallerySite | None = None
    width: int
    height: int
    #: The upload stamp. The card names its day when ``taken_on`` is None.
    created_at: str
    #: The day the photo was taken, ``YYYY-MM-DD``, when its file says (#535). The card names
    #: this day when there is one, and the gallery's From/To filters select on the day the
    #: card names.
    taken_on: str | None = None
    #: The catalogue entries labelled on the photo (#535), each as the list's ``entry`` filter
    #: takes it (``messier:M 42``): Messier first, then Caldwell, Sharpless and Barnard, each
    #: by number.
    entries: list[str] = Field(default_factory=list)
    exported_at: str
    thumb_url: str
    preview_url: str
    annotated_preview_url: str
    #: The download. None while a watermark is on and the stamped copy is not made yet (#303).
    export_url: str | None
    #: The download of the photo without labels (#437), a re-encoded copy with the watermark
    #: when there is one. None unless ``public_plain_zoom`` is on and that copy is made.
    plain_export_url: str | None = None
    zoom: GalleryZoom = Field(default_factory=GalleryZoom)
    #: Its AI overview as this reader may have it (#385): ``ready`` when there is a text to
    #: read at ``/overview``, ``writing`` while the first one is being written, else ``none``.
    overview: PublicOverview = "none"


class ExportRequest(BaseModel):
    """``quality`` ``None`` (the default) reuses the uploaded JPEG's own quantisation tables and
    chroma subsampling, which keeps size and fidelity close to the original; a number forces
    libjpeg quality with 4:4:4 chroma. PNG/TIFF sources fall back to quality 95."""

    quality: int | None = Field(default=None, ge=50, le=100)
    scale: float = Field(default=1.0, gt=0.0, le=1.0)


class ExportOut(BaseModel):
    export_url: str
    annotated_preview_url: str
    width: int
    height: int
    bytes: int
    exported_at: str
    exported_hash: str
    encoding: str


class FontOut(BaseModel):
    file: str
    family: str
    weight: str
    sample: str = "NGC 1976"
    # Pillow's ascent for every size the style model allows, index ``size - MIN_FONT_SIZE``.
    # ``draw.text((x, y))`` puts ``y`` on the ascender line; the canvas draws on the alphabetic
    # baseline and needs ``y + ascent``. Measured on the server: FreeType's fixed-point rounding
    # makes ``ceil(ascender × size / upem)`` off by one at some sizes (design § 1, § 2).
    ascents: list[int]


class HealthOut(BaseModel):
    """Public: safe for the Docker healthcheck and the logged-out page."""

    status: Literal["ok"] = "ok"
    #: None for a visitor while the owner has ``show_version`` off (#384); the owner always gets it.
    version: str | None
    site_title: str
    #: The owner's words about the site (#448), drawn above the gallery; empty when none.
    site_description: str = ""
    setup_required: bool
    authenticated: bool
    public_gallery_enabled: bool = True
    config_error: str | None = None
    locked: list[str] = []  # field names pinned by environment variables, never their values


class StyleDefaults(BaseModel):
    """The built-in style values the page shows for fields with no override.

    Exactly ``StyleConfig``'s fields minus ``layout.SIZE_RELATIVE`` (the four sizes, which are
    derived from each image and so have no single default to show).
    """

    font_file: str
    text_color: str
    marker_color: str
    leader_color: str
    halo: bool
    halo_color: str
    show_aliases: bool
    max_aliases: int
    name_preference: NamePreference


class AiModelOut(BaseModel):
    """One Claude model the owner's key can use for overviews (#385). Prices are US dollars
    per million tokens from the shipped table; null when the table does not know the model."""

    id: str
    name: str
    web_search: bool
    input_usd_per_mtok: float | None
    output_usd_per_mtok: float | None


class AiUsageOut(BaseModel):
    """What the AI overview has cost this calendar month (UTC), from real usage (#385)."""

    month_spend_usd: float
    overviews_this_month: int
    #: The month's spend over the overviews it bought; null when it bought none.
    average_usd: float | None


class ObserverSiteModel(BaseModel):
    """One observing site, as the API takes and returns it (#451). Degrees, north and east
    positive; strict numbers, never a string or a boolean. No time zone means the clock of
    whatever device is looking; one that is given is checked for its shape alone
    (``is_time_zone_shape``)."""

    model_config = ConfigDict(extra="forbid")

    id: str
    name: str
    latitude: Annotated[StrictFloat, Field(ge=-90, le=90, allow_inf_nan=False)]
    longitude: Annotated[StrictFloat, Field(ge=-180, le=180, allow_inf_nan=False)]
    time_zone: str | None = None
    #: Visitors may be shown the coordinates on photos taken here (#510). Off when not sent.
    public_coordinates: StrictBool = False

    @field_validator("id")
    @classmethod
    def _an_id(cls, value: str) -> str:
        if not is_site_id(value):
            raise PydanticCustomError("not_site_id", "must be 1 to 32 of a-z, 0-9 and -")
        return value

    @field_validator("name")
    @classmethod
    def _a_name(cls, value: str) -> str:
        name = site_name(value)
        if name is None:
            raise PydanticCustomError("not_site_name", "must be one line of 1 to 40 characters")
        return name

    @field_validator("time_zone")
    @classmethod
    def _a_zone(cls, value: str | None) -> str | None:
        if value is not None and not is_time_zone_shape(value):
            raise PydanticCustomError(
                "not_time_zone", "must be a time zone name such as Africa/Windhoek"
            )
        return value


class EquipmentModel(BaseModel):
    """One telescope, as the API takes and returns it (#510). The id and the name follow a
    site's rules; the description is stored as one line and may be empty."""

    model_config = ConfigDict(extra="forbid")

    id: str
    name: str
    description: str = ""

    @field_validator("id")
    @classmethod
    def _an_id(cls, value: str) -> str:
        if not is_site_id(value):
            raise PydanticCustomError("not_site_id", "must be 1 to 32 of a-z, 0-9 and -")
        return value

    @field_validator("name")
    @classmethod
    def _a_name(cls, value: str) -> str:
        name = site_name(value)
        if name is None:
            raise PydanticCustomError("not_site_name", "must be one line of 1 to 40 characters")
        return name

    @field_validator("description")
    @classmethod
    def _a_description(cls, value: str) -> str:
        line = equipment_description(value)
        if line is None:
            raise PydanticCustomError(
                "not_equipment_description", "must be plain text of at most 300 characters"
            )
        return line


class ConfigOut(BaseModel):
    """Owner-facing settings. The nova key is write-only: only its presence is reported."""

    site_title: str
    #: The owner's words about the site (#448), one line; empty when there are none.
    site_description: str
    max_upload_mb: int
    public_gallery_enabled: bool
    #: Visitors may zoom the unlabelled photo at full resolution (#303).
    public_plain_zoom: bool
    #: The owner's mark on visitor copies (#303): on/off, one line of text, one of four corners, a bundled font.
    watermark_enabled: bool
    watermark_text: str
    watermark_corner: str
    watermark_font: str
    #: Its size, one of small/medium/large/xlarge, and its opacity in percent, 30 to 100 (#344).
    watermark_size: str
    watermark_opacity: int
    nova_api_key_set: bool
    default_style: dict[str, object]
    #: The default-enabled threshold, % of image width (#211); see ``ConfigUpdate`` for bounds.
    min_label_radius_percent: float
    locked: list[str]  # fields pinned by environment variables
    locked_by: dict[str, str]  # locked field -> the variable that pins it, never its value
    style_defaults: StyleDefaults  # built-ins for fields with no override
    #: The worker's solve deadline, so the Images page can tell a stuck row from a slow one (#80).
    solve_timeout_seconds: float
    #: Files larger than this go up in chunks of this size (#166); the browser picks the path.
    upload_chunk_mb: int
    #: What a visitor's Catalogues pages show (#302): entries with no photo, and each
    #: catalogue's total and percentage.
    catalogues_show_missing: bool
    catalogues_show_completion: bool
    #: Visitors see the app's version, in the header and in ``/api/health`` (#384).
    show_version: bool
    #: The owner's observing sites in their order, the id of the default one (null exactly
    #: when there are none), and the one rule for all of them (#451, #444): whole degrees of
    #: altitude and whole minutes above it. The owner's alone: this response is the only one
    #: that carries them.
    observer_sites: list[ObserverSiteModel]
    observer_default_site: str | None
    #: How many sites in config.json could not be read and are not in the list (#488): a
    #: count and no more, since a save of the sites replaces the list and so removes them.
    observer_sites_unread: int
    observer_min_altitude: int
    observer_min_minutes: int
    #: The owner's telescopes and the default one's id, then what visitors are shown of a
    #: photo's telescope and site (#510).
    equipment: list[EquipmentModel]
    equipment_default: str | None
    #: Telescopes config.json holds that the server could not read (#510), as
    #: ``observer_sites_unread`` counts the sites.
    equipment_unread: int
    #: How many photos carry each telescope and each site (#510), by id; one no photo
    #: carries is left out. The owner's alone, like everything here.
    equipment_use: dict[str, int]
    site_use: dict[str, int]
    equipment_strays: int
    site_strays: int
    public_show_equipment: bool
    public_show_sites: bool
    public_title_tags: bool
    #: The AI overview (#385). The Claude key is write-only, as the nova key is.
    anthropic_api_key_set: bool
    ai_overview_enabled: bool
    ai_overview_model: str
    ai_overview_web_search: bool
    ai_overview_signed_in_only: bool
    ai_overview_monthly_budget_usd: float
    #: The date of the price table the costs are worked out from.
    ai_prices_as_of: str
    ai_usage: AiUsageOut


class WatermarkSample(BaseModel):
    """A mark to show on a sample (#303): what the config page has in its fields, saved or
    not. The same limits as the settings, and here a text is required."""

    model_config = ConfigDict(extra="forbid")

    text: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_WATERMARK_TEXT)
    ]
    corner: Literal["top-left", "top-right", "bottom-left", "bottom-right"]
    #: A bundled font's file name; the route checks it against the list. None: the default.
    font: Annotated[str, StringConstraints(min_length=1, max_length=100)] | None = None
    #: None: the size and the opacity every mark has by default.
    size: Literal["small", "medium", "large", "xlarge"] | None = None
    opacity: Annotated[StrictInt, Field(ge=30, le=100)] | None = None

    @field_validator("text")
    @classmethod
    def _one_printable_line(cls, value: str) -> str:
        if not is_one_line(value):
            raise PydanticCustomError("not_one_line", "must be one line of plain text")
        return value


class UploadSessionRequest(BaseModel):
    """Opens a chunked upload (#166): the file's name, byte size and the optional title.
    The telescope and the site (#510): a key left out means the config's default, null or an
    empty string means none."""

    name: str = Field(min_length=1, max_length=512)
    size: int = Field(gt=0)
    title: str | None = None
    equipment_id: str | None = Field(default=None, max_length=32)
    site_id: str | None = Field(default=None, max_length=32)


class TagsRequest(BaseModel):
    """The telescope, the site, or both, of one photo (#510). A key that is sent is written,
    null for none; one left out is left as it is, so a page that changes one never writes
    what it happens to hold of the other over a change made elsewhere."""

    model_config = ConfigDict(extra="forbid")

    equipment_id: str | None = None
    site_id: str | None = None

    @field_validator("equipment_id", "site_id")
    @classmethod
    def _an_id(cls, value: str | None) -> str | None:
        if value is not None and not is_site_id(value):
            raise PydanticCustomError("not_site_id", "must be 1 to 32 of a-z, 0-9 and -")
        return value


class BulkCounts(BaseModel):
    """A dry run's three numbers, sent back with the write they were the answer to."""

    model_config = ConfigDict(extra="forbid")

    matched: Annotated[StrictInt, Field(ge=0)]
    changed: Annotated[StrictInt, Field(ge=0)]
    trimmed: Annotated[StrictInt, Field(ge=0)]
    #: The dry run's mark of which photos it counted (#524), sent back with its numbers: a
    #: write that finds the same numbers over other photos is refused too. Left out by a
    #: page loaded before there was one, which is held to the numbers alone.
    seen: Annotated[StrictStr, StringConstraints(min_length=1, max_length=64)] | None = None


#: The most photos one request may name by id (#513): a guard on the request's size. More
#: than this is what "all that match" is for.
MAX_BULK_IDS = 500


class BulkTarget(BaseModel):
    """Which photos a bulk request is about (#513): the ones ``ids`` names, or, without
    ``ids``, every photo the list's own search and filters give (the query string). Never
    both. An id that no longer exists is left out, not refused: the numbers say so."""

    ids: (
        Annotated[
            list[Annotated[StrictStr, StringConstraints(min_length=1, max_length=64)]],
            Field(min_length=1, max_length=MAX_BULK_IDS),
        ]
        | None
    ) = None

    @field_validator("ids")
    @classmethod
    def _unique(cls, value: list[str] | None) -> list[str] | None:
        # "By the filters" is said by leaving the key out. A null that was sent is more
        # likely a page that lost its list than a wish to act on everything that matches.
        if value is None:
            raise PydanticCustomError("null_ids", "must be a list of ids, or left out")
        if len(set(value)) != len(value):
            raise PydanticCustomError("repeated_id", "names a photo more than once")
        return value


class BulkTagsRequest(TagsRequest, BulkTarget):
    """``POST /images/tags`` (#510): the same two keys, for the photos ``ids`` names (#513) or
    every photo the list's search and
    filters match. ``trim_titles`` also takes a hand-typed "(Telescope @ Site)" off the end
    of the titles that have exactly it (`tags.trimmed`). ``dry_run`` answers the numbers and
    writes nothing."""

    trim_titles: bool = False
    dry_run: bool = False
    #: What the owner was shown. A write whose own numbers differ, or that finds them over
    #: other photos (``seen``), is refused (409) and changes nothing: there is no undo.
    expect: BulkCounts | None = None


class BulkDeleteCounts(BaseModel):
    """A delete dry run's numbers, sent back with the write they were the answer to."""

    model_config = ConfigDict(extra="forbid")

    matched: Annotated[StrictInt, Field(ge=0)]
    published: Annotated[StrictInt, Field(ge=0)]
    #: The dry run's mark of which photos it counted (#524), sent back with its numbers: a
    #: write that finds the same numbers over other photos is refused too. Left out by a
    #: page loaded before there was one, which is held to the numbers alone.
    seen: Annotated[StrictStr, StringConstraints(min_length=1, max_length=64)] | None = None


class BulkDeleteRequest(BaseModel):
    """``POST /images/delete`` (#513): the photos to delete, by id and by nothing else. There
    is no "every photo the filters give" here, on purpose: what one confirmation can delete
    is what the owner named one by one. ``dry_run`` answers the numbers and deletes nothing;
    a write whose own numbers differ from ``expect`` is refused (409)."""

    model_config = ConfigDict(extra="forbid")

    ids: Annotated[
        list[Annotated[StrictStr, StringConstraints(min_length=1, max_length=64)]],
        Field(min_length=1, max_length=MAX_BULK_IDS),
    ]
    dry_run: bool = False
    expect: BulkDeleteCounts | None = None

    @field_validator("ids")
    @classmethod
    def _unique(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise PydanticCustomError("repeated_id", "names a photo more than once")
        return value

    @model_validator(mode="after")
    def _a_delete_says_what_it_expects(self) -> Self:
        # There is no undo: a delete always carries the numbers it was confirmed with.
        if not self.dry_run and self.expect is None:
            raise PydanticCustomError("expect_missing", "a delete needs the numbers it expects")
        return self


class BulkDeleteOut(BaseModel):
    """How many of the named photos exist (and were deleted, when ``applied``), and how many
    of those were published."""

    matched: int
    published: int
    applied: bool
    #: Which photos these numbers count and what becomes of each, as an opaque mark (#524):
    #: sent back in ``expect`` with the write.
    seen: str


class BulkPublishCounts(BaseModel):
    """A publish dry run's numbers, sent back with the write they were the answer to."""

    model_config = ConfigDict(extra="forbid")

    matched: Annotated[StrictInt, Field(ge=0)]
    changed: Annotated[StrictInt, Field(ge=0)]
    unsolved: Annotated[StrictInt, Field(ge=0)]
    unexported: Annotated[StrictInt, Field(ge=0)]
    already: Annotated[StrictInt, Field(ge=0)]
    #: The dry run's mark of which photos it counted (#524), sent back with its numbers: a
    #: write that finds the same numbers over other photos is refused too. Left out by a
    #: page loaded before there was one, which is held to the numbers alone.
    seen: Annotated[StrictStr, StringConstraints(min_length=1, max_length=64)] | None = None


class BulkPublishRequest(BulkTarget):
    """``POST /images/published`` (#513): publish or unpublish the photos ``ids`` names, or
    every photo the list's filters give. ``dry_run`` answers the numbers and writes nothing;
    a write whose own numbers differ from ``expect`` is refused (409)."""

    model_config = ConfigDict(extra="forbid")

    published: StrictBool
    dry_run: bool = False
    expect: BulkPublishCounts | None = None


class PublishSkipped(BaseModel):
    """The photos a bulk publish leaves as they are, by reason. ``already``: in the wanted
    state before it ran (either direction)."""

    unsolved: int
    unexported: int
    already: int


class BulkPublishOut(BaseModel):
    matched: int
    changed: int
    skipped: PublishSkipped
    applied: bool
    #: Which photos these numbers count and what becomes of each, as an opaque mark (#524):
    #: sent back in ``expect`` with the write.
    seen: str


class BulkTagsOut(BaseModel):
    """How many photos match, how many change telescope or site, and how many titles are
    shortened. ``applied`` is false for a dry run."""

    matched: int
    changed: int
    trimmed: int
    applied: bool
    #: Which photos these numbers count and what becomes of each, as an opaque mark (#524):
    #: sent back in ``expect`` with the write.
    seen: str


class UploadSessionOut(BaseModel):
    id: str
    chunk_bytes: int
    chunks: int


class StyleOverrides(BaseModel):
    """The owner's ``default_style``: only the fields they chose; the rest stay size-relative.

    Bounds mirror ``StyleConfig``. Colours are ``#RRGGBB`` (what ``<input type="color">``
    produces and what Pillow accepts). Unknown fields are refused so a typo cannot be stored.
    """

    model_config = ConfigDict(extra="forbid")

    font_file: str | None = Field(default=None, max_length=100)
    font_size: int | None = Field(default=None, ge=MIN_FONT_SIZE, le=MAX_FONT_SIZE)
    text_color: HexColor | None = None
    marker_color: HexColor | None = None
    leader_color: HexColor | None = None
    halo: bool | None = None
    halo_color: HexColor | None = None
    halo_width: int | None = Field(default=None, ge=0, le=MAX_STROKE_WIDTH)
    marker_width: int | None = Field(default=None, ge=1, le=MAX_STROKE_WIDTH)
    marker_min_radius: int | None = Field(default=None, ge=1, le=MAX_MARKER_MIN_RADIUS)
    show_aliases: bool | None = None
    max_aliases: int | None = Field(default=None, ge=0, le=MAX_ALIASES)
    name_preference: NamePreference | None = None

    def overrides(self) -> dict[str, object]:
        """The chosen fields only, with validated values (real ints, bools, ``#RRGGBB``)."""
        return self.model_dump(exclude_none=True)


class ConfigUpdate(BaseModel):
    """Partial update: absent fields are kept; ``nova_api_key: null`` clears the key.

    ``default_style`` is not merged: it replaces the whole override set, so a field left out
    of it goes back to the built-in (size-relative, for the four size fields) default.
    """

    model_config = ConfigDict(extra="forbid")

    site_title: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
        | None
    ) = None
    #: The site's description (#448). Stored as one line, so the limit counts that line; an
    #: empty one (or only white space) clears it.
    site_description: str | None = None
    max_upload_mb: int | None = Field(default=None, ge=MIN_UPLOAD_MB, le=MAX_UPLOAD_MB)
    public_gallery_enabled: bool | None = None
    nova_api_key: str | None = Field(default=None, max_length=200)
    default_style: StyleOverrides | None = None
    #: Objects whose radius is at least this % of the image width start enabled (#211); 0 draws
    #: every object with a known size. Applies to new solves and re-solves, never to stored
    #: documents.
    min_label_radius_percent: float | None = Field(default=None, ge=0, le=10)
    #: The visitor's Catalogues pages (#302). Strict: only a JSON true or false.
    catalogues_show_missing: StrictBool | None = None
    catalogues_show_completion: StrictBool | None = None
    #: Whether visitors are told the app's version (#384). Strict, as above.
    show_version: StrictBool | None = None
    #: The observing sites (#451): the whole list, replacing what is stored; an empty one
    #: removes them all. The default is the id of one of the sites as they stand after the
    #: save; the route checks that, the count and that ids and names are not repeated.
    observer_sites: list[ObserverSiteModel] | None = None
    observer_default_site: str | None = None
    #: The count of unread sites the page had shown when it sent ``observer_sites`` (#488):
    #: a save of the list is refused while it is not the count that now stands, so no site
    #: the owner was never told of is removed. Left out, it is 0.
    observer_sites_unread: Annotated[StrictInt, Field(ge=0)] | None = None
    #: The telescopes (#510): like the sites, the list replaces what is stored, and the
    #: default is one of them as they will stand (null only with no telescopes).
    equipment: list[EquipmentModel] | None = None
    equipment_default: str | None = None
    #: With ``equipment``: the count of unread telescopes the page had shown (#510).
    equipment_unread: Annotated[StrictInt, Field(ge=0)] | None = None
    public_show_equipment: StrictBool | None = None
    public_show_sites: StrictBool | None = None
    public_title_tags: StrictBool | None = None
    observer_min_altitude: (
        Annotated[StrictInt, Field(ge=MIN_OBSERVER_ALTITUDE, le=MAX_OBSERVER_ALTITUDE)] | None
    ) = None
    observer_min_minutes: (
        Annotated[StrictInt, Field(ge=MIN_OBSERVER_MINUTES, le=MAX_OBSERVER_MINUTES)] | None
    ) = None
    #: The AI overview (#385). The key behaves as ``nova_api_key``: null or blank clears it.
    anthropic_api_key: str | None = Field(default=None, max_length=300)
    ai_overview_enabled: StrictBool | None = None
    ai_overview_model: (
        Annotated[
            str,
            StringConstraints(strip_whitespace=True, pattern=r"^[a-z0-9][a-z0-9.\-]{0,99}$"),
        ]
        | None
    ) = None
    ai_overview_web_search: StrictBool | None = None
    ai_overview_signed_in_only: StrictBool | None = None
    #: US dollars per calendar month; 0 means nothing is written.
    ai_overview_monthly_budget_usd: float | None = Field(
        default=None, ge=0, le=1000, allow_inf_nan=False
    )
    #: Publishes the originals of published images as zoom tiles (#303). Strict, as above.
    public_plain_zoom: StrictBool | None = None
    #: The watermark on visitor copies (#303). The text may be empty (no text); it cannot be
    #: empty while the watermark is on, which the route checks against the saved settings.
    watermark_enabled: StrictBool | None = None
    watermark_text: (
        Annotated[str, StringConstraints(strip_whitespace=True, max_length=MAX_WATERMARK_TEXT)]
        | None
    ) = None
    watermark_corner: Literal["top-left", "top-right", "bottom-left", "bottom-right"] | None = None
    #: A bundled font's file name; the route checks it against the list, as for the style.
    watermark_font: Annotated[str, StringConstraints(min_length=1, max_length=100)] | None = None
    watermark_size: Literal["small", "medium", "large", "xlarge"] | None = None
    watermark_opacity: Annotated[StrictInt, Field(ge=30, le=100)] | None = None

    @field_validator("site_description")
    @classmethod
    def _one_line_description(cls, value: str | None) -> str | None:
        if value is None:
            return None
        line = one_line(value)
        if len(line) > MAX_SITE_DESCRIPTION:
            raise PydanticCustomError(
                "string_too_long",
                "must be at most {max_length} characters long",
                {"max_length": MAX_SITE_DESCRIPTION},
            )
        if not is_one_line(line):
            # Its own wording (#475): the box takes line breaks, so "one line" is not it.
            raise PydanticCustomError("not_plain_text", "has a character that is not text")
        return line

    @field_validator("watermark_text")
    @classmethod
    def _one_printable_line(cls, value: str | None) -> str | None:
        if value is not None and not is_one_line(value):
            raise PydanticCustomError("not_one_line", "must be one line of plain text")
        return value

    @field_validator(
        "site_title",
        "site_description",
        "max_upload_mb",
        "public_gallery_enabled",
        "min_label_radius_percent",
        "catalogues_show_missing",
        "catalogues_show_completion",
        "show_version",
        "observer_min_altitude",
        "observer_min_minutes",
        "public_show_equipment",
        "public_show_sites",
        "public_title_tags",
        "ai_overview_enabled",
        "ai_overview_model",
        "ai_overview_web_search",
        "ai_overview_signed_in_only",
        "ai_overview_monthly_budget_usd",
        "public_plain_zoom",
        "watermark_enabled",
        "watermark_text",
        "watermark_corner",
        "watermark_font",
        "watermark_size",
        "watermark_opacity",
        mode="before",
    )
    @classmethod
    def _null_is_not_a_value(cls, value: object, info: ValidationInfo) -> object:
        # ``None`` here only means "absent"; an explicit null has no meaning for these
        # fields (unlike ``nova_api_key``), so it is rejected instead of silently kept (#47).
        # Worded by VALIDATION_MESSAGES under these types, not by the message given here.
        if value is None:
            raise PydanticCustomError("null_not_allowed", "cannot be null")
        # Blank-string rejection is a string-only rule: for max_upload_mb, a whitespace string
        # should still fail as pydantic's own int_parsing, not this validator's "blank".
        if info.field_name == "site_title" and isinstance(value, str) and not value.strip():
            raise PydanticCustomError("blank", "must not be blank")
        return value


# 422 wording by pydantic error type (#45). Built from the type, never from ``msg``: a custom
# validator's ``ValueError(f"bad {value}")`` would otherwise echo the submitted value.
# ``{...}`` placeholders are filled from ``ctx``, which for these types holds the model's own
# limits (``max_length``, ``le``, the literal choices), never the input.
VALIDATION_MESSAGES: dict[str, str] = {
    "missing": "is required",
    "extra_forbidden": "is not a known field",
    "json_invalid": "the body is not valid JSON",
    "string_type": "must be text",
    "string_too_short": "must be at least {min_length} characters long",
    "string_too_long": "must be at most {max_length} characters long",
    "string_pattern_mismatch": "must match {pattern}",
    "int_type": "must be a whole number",
    "int_parsing": "must be a whole number",
    "int_from_float": "must be a whole number",
    "float_type": "must be a number",
    "float_parsing": "must be a number",
    "bool_type": "must be true or false",
    "bool_parsing": "must be true or false",
    "greater_than": "must be greater than {gt}",
    "greater_than_equal": "must be at least {ge}",
    "less_than": "must be less than {lt}",
    "less_than_equal": "must be at most {le}",
    "literal_error": "must be one of {expected}",
    "enum": "must be one of {expected}",
    "list_type": "must be a list",
    "too_short": "must have at least {min_length} items",
    "too_long": "must have at most {max_length} items",
    "dict_type": "must be an object",
    "model_type": "must be an object",
    "model_attributes_type": "must be an object",
    "null_not_allowed": "cannot be null; leave the field out to keep the current value",
    "date_type": "must be a day as YYYY-MM-DD",
    "date_parsing": "must be a day as YYYY-MM-DD",
    "date_from_datetime_parsing": "must be a day as YYYY-MM-DD",
    "date_from_datetime_inexact": "must be a day as YYYY-MM-DD",
    "blank": "must not be blank",
    "not_one_line": "must be one line of plain text",
    "not_site_id": "must be 1 to 32 of a-z, 0-9 and -",
    "not_site_name": "must be one line of 1 to 40 characters",
    "not_time_zone": "must be a time zone name such as Africa/Windhoek",
    "not_equipment_description": "must be plain text of at most 300 characters",
    "not_plain_text": (
        "has a character that is not text (a control character, or one that is nobody's); remove it"
    ),
    "position_hint_incomplete": "centre RA, Dec and radius must be given together",
}
GENERIC_VALIDATION_MESSAGE = "is not valid"


def validation_message(error: Mapping[str, Any]) -> str:
    """Pydantic's reason for one rejected value, never the value itself (CLAUDE.md, #45)."""
    kind = str(error.get("type", ""))[:60]  # custom types are dev-chosen strings; keep logs short
    ctx = error.get("ctx") or {}
    template = VALIDATION_MESSAGES.get(kind)
    if template is None:
        log.info("no wording for pydantic error type %r; using the generic sentence", kind)
        return GENERIC_VALIDATION_MESSAGE
    try:
        return template.format(**ctx)
    except (KeyError, IndexError, ValueError, TypeError):
        log.warning("VALIDATION_MESSAGES[%r] needs context pydantic did not supply", kind)
        return GENERIC_VALIDATION_MESSAGE


def validate_dropping_bad_fields[T: BaseModel](
    model: type[T], raw: Mapping[str, object]
) -> tuple[T, dict[str, str]]:
    """Validate ``raw`` as ``model``, dropping every field that fails (unknown fields included)
    so the model's defaults fill them in: the one tolerant read behind a stored style, a stored
    label and config.json's ``default_style`` (#69). Returns the instance and the dropped
    fields with pydantic's reason for each, never the value (CLAUDE.md). Raises
    ``ValidationError`` only when the repaired input still fails, i.e. a required field is
    missing or unreadable."""
    try:
        return model.model_validate(raw), {}
    except ValidationError as exc:
        dropped: dict[str, str] = {}
        for error in exc.errors():
            if error["loc"]:
                dropped.setdefault(str(error["loc"][0]), validation_message(error))
    fields = {name: value for name, value in raw.items() if name not in dropped}
    return model.model_validate(fields), dropped


MIN_PASSWORD_LENGTH = 8
MAX_PASSWORD_LENGTH = 1024


# The 422 handler words errors from their pydantic type (``VALIDATION_MESSAGES``), never from a
# validator's message, so a custom validator that needs specific wording raises
# ``PydanticCustomError`` with a type listed there (``ConfigUpdate`` does).
class SetupRequest(BaseModel):
    password: str = Field(max_length=MAX_PASSWORD_LENGTH)
    nova_api_key: str | None = Field(default=None, max_length=200)
    site_title: str | None = Field(default=None, max_length=200)


class LoginRequest(BaseModel):
    password: str = Field(max_length=MAX_PASSWORD_LENGTH)


class PasswordChangeRequest(BaseModel):
    current_password: str = Field(max_length=MAX_PASSWORD_LENGTH)
    new_password: str = Field(max_length=MAX_PASSWORD_LENGTH)
