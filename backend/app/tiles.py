"""Tile pyramids for the gallery viewer (#303, SPEC § 7).

data/renders/<id>/tiles/<set>/meta.json              what the set is and what it was cut from
data/renders/<id>/tiles/<set>/<level>/<col>_<row>.<ext>

Level 0 is the picture at full size and each further level is half the one before, down to the
first that fits one tile. A set is written into a temporary sibling directory and renamed into
place, so a reader sees the old set or the new one, never a mix; ``meta.json`` is written last,
and a set without it does not exist as far as anything here is concerned.
"""

from __future__ import annotations

import contextlib
import json
import logging
import shutil
import uuid
from collections.abc import Callable
from dataclasses import asdict, dataclass
from pathlib import Path

from PIL import Image

from .config import Settings
from .models import ImageRecord
from .storage import NO_COMMENT, render_dir, to_rgb
from .watermark import watermark_digest

log = logging.getLogger(__name__)

TILE_SIZE = 512
# JPEG at quality 90 with full colour resolution: the owner's choice from `make tile-measure`
# on real images (2026-12-08). About half the export's size, and the closest of the settings
# tried to the export around coloured label text and saturated stars.
TILE_FORMAT = "jpeg"
TILE_QUALITY = 90
TILE_SUBSAMPLING = "4:4:4"  # JPEG only
MEDIA_TYPES = {"jpeg": "image/jpeg", "webp": "image/webp"}
EXTENSIONS = {"jpeg": "jpg", "webp": "webp"}
_PILLOW_FORMATS = {"jpeg": "JPEG", "webp": "WEBP"}
META = "meta.json"
#: The sets an image can have: its annotated export, and the photo without labels (the
#: original upload), which only exists while ``public_plain_zoom`` is on.
TILE_SETS = ("annotated", "plain")
#: The visitor's download of the photo without labels (#437): a re-encoded copy of the
#: original's pixels, never the upload itself, kept inside the unlabelled set so that it is
#: made, replaced and removed with it.
PLAIN_DOWNLOAD = "download.jpg"
#: The longest side a JPEG file can have, as Pillow writes them. A picture beyond it still
#: has tiles (each is small) but no single-file download.
JPEG_MAX_SIDE = 65500


@dataclass(frozen=True)
class TileSetMeta:
    width: int
    height: int
    tile_size: int
    levels: int
    format: str
    #: What the set was cut from: ``export_source`` for ``annotated``, ``plain_source`` for
    #: ``plain``.
    source: str


def level_sizes(width: int, height: int, tile_size: int = TILE_SIZE) -> list[tuple[int, int]]:
    """The pixel size of every level, full size first."""
    sizes = [(width, height)]
    while max(sizes[-1]) > tile_size:
        w, h = sizes[-1]
        sizes.append(((w + 1) // 2, (h + 1) // 2))
    return sizes


def tiles_dir(settings: Settings, image_id: str, tile_set: str) -> Path:
    return render_dir(settings, image_id) / "tiles" / tile_set


def _log_rm_error(_func: object, path: str, exc: BaseException) -> None:
    if isinstance(exc, FileNotFoundError):
        return
    # The path from the image's id down and the reason in words: an OSError's own text
    # repeats the full path, and the data directory stays out of the log line.
    # Everything derived lives under renders/<image id>/: tiles and the stamped copies.
    parts = Path(path).parts
    at = len(parts) - parts[::-1].index("renders") if "renders" in parts else -1
    where = "/".join(parts[at:]) if 0 <= at < len(parts) else parts[-1]
    reason = (exc.strerror if isinstance(exc, OSError) else None) or type(exc).__name__
    log.warning("tiles: could not remove %s: %s", where, reason)


def _owner(set_dir: Path) -> str:
    """``<image id>/<set>`` for a log line: enough to find the set, no server path."""
    return f"{set_dir.parent.parent.name}/{set_dir.name}"


def read_meta(set_dir: Path) -> TileSetMeta | None:
    """The set's description, or None when there is no whole set there."""
    try:
        raw = json.loads((set_dir / META).read_text(encoding="utf-8"))
        meta = TileSetMeta(
            width=int(raw["width"]),
            height=int(raw["height"]),
            tile_size=int(raw["tile_size"]),
            levels=int(raw["levels"]),
            format=str(raw["format"]),
            source=str(raw["source"]),
        )
    except FileNotFoundError:
        return None
    except (OSError, ValueError, KeyError, TypeError, ArithmeticError) as exc:
        # ArithmeticError: int(float("inf")) from a damaged file overflows.
        log.warning("tiles: unreadable %s for %s: %s", META, _owner(set_dir), type(exc).__name__)
        return None
    if meta.format not in EXTENSIONS or min(meta.width, meta.height, meta.tile_size) < 1:
        log.warning("tiles: %s for %s describes no usable set", META, _owner(set_dir))
        return None
    return meta


def tile_path(set_dir: Path, meta: TileSetMeta, level: int, col: int, row: int) -> Path | None:
    """Where a tile of the set lives, or None when the pyramid has no such tile. The path is
    built from the three integers alone."""
    sizes = level_sizes(meta.width, meta.height, meta.tile_size)
    if not 0 <= level < min(meta.levels, len(sizes)):
        return None
    width, height = sizes[level]
    if not (0 <= col * meta.tile_size < width and 0 <= row * meta.tile_size < height):
        return None
    return set_dir / str(level) / f"{col}_{row}.{EXTENSIONS[meta.format]}"


def open_for_tiles(path: Path) -> tuple[Image.Image, bytes | None]:
    """The picture at ``path`` (an export, or an original upload for the unlabelled set)
    decoded as RGB, with its colour profile. An RGB file is decoded
    once and not copied: at 200 megapixels a second copy is 600 MB. Only the pixels come
    back: what else the file carried (a JPEG comment, which Pillow would write into every
    JPEG saved from this picture or a crop of it) is dropped, so no visitor copy has it."""
    opened = Image.open(path)
    try:
        icc = opened.info.get("icc_profile")
        opened.load()  # decodes, and lets go of the file for a single-frame format
        # As the preview and the export read it: a 16-bit or float original is scaled from its
        # full range, where a plain convert() would turn everything above 255 white.
        picture = opened if opened.mode == "RGB" else to_rgb(opened)
        picture.info.clear()
        return picture, icc
    except BaseException:
        opened.close()
        raise


def cut_tiles(
    img: Image.Image,
    set_dir: Path,
    source: str,
    *,
    icc: bytes | None = None,
    fmt: str | None = None,
    quality: int | None = None,
    subsampling: str | None = None,
    also: Callable[[Path], object] | None = None,
) -> TileSetMeta:
    """Cut the RGB image ``img`` into a pyramid at ``set_dir``, replacing any set there. On a
    failure the temporary directory is removed and the set that was there is put back; if
    even that fails it is left beside it under its temporary name for ``clear_partial_sets``.
    ``subsampling`` applies to JPEG only. ``also`` is given the set's directory before its
    ``meta.json`` is written, for a file that belongs to the set (``PLAIN_DOWNLOAD``)."""
    # The current settings, read now: `tile_encoding()` labels a set by the same three values.
    fmt = fmt or TILE_FORMAT
    quality = TILE_QUALITY if quality is None else quality
    subsampling = subsampling or TILE_SUBSAMPLING
    sizes = level_sizes(img.width, img.height)
    meta = TileSetMeta(img.width, img.height, TILE_SIZE, len(sizes), fmt, source)
    save_args: dict[str, object] = {"quality": quality}
    if icc:
        save_args["icc_profile"] = icc
    if fmt == "jpeg":
        save_args["subsampling"] = subsampling
        save_args.update(NO_COMMENT)

    def fill(tmp: Path) -> None:
        level_img = img
        for level, (width, height) in enumerate(sizes):
            if level:
                # One pass with a box filter; resize() would hold a half-done copy as well.
                level_img = level_img.reduce(2)
                assert level_img.size == (width, height)
            level_dir = tmp / str(level)
            level_dir.mkdir(parents=True)
            for top in range(0, height, TILE_SIZE):
                for left in range(0, width, TILE_SIZE):
                    box = (left, top, min(left + TILE_SIZE, width), min(top + TILE_SIZE, height))
                    name = f"{left // TILE_SIZE}_{top // TILE_SIZE}.{EXTENSIONS[fmt]}"
                    level_img.crop(box).save(level_dir / name, _PILLOW_FORMATS[fmt], **save_args)
        if also is not None:
            also(tmp)
        (tmp / META).write_text(json.dumps(asdict(meta)) + "\n", encoding="utf-8")

    swap_in(set_dir, fill)
    return meta


def swap_in(set_dir: Path, fill: Callable[[Path], None]) -> None:
    """Make the directory ``set_dir`` anew: ``fill`` writes it under a temporary name beside
    it, and only a finished one takes its place, by rename, so a reader sees the old set or
    the new one and never a mix. On a failure the temporary directory is removed and the set
    that was there is put back; if even that fails it stays beside it under its temporary
    name for ``clear_partial_sets``."""
    token = uuid.uuid4().hex
    tmp = set_dir.parent / f".{set_dir.name}-{token}"
    old = set_dir.parent / f".{set_dir.name}-{token}-old"
    try:
        tmp.mkdir(parents=True)
        fill(tmp)
        if set_dir.exists():
            set_dir.rename(old)
        try:
            tmp.rename(set_dir)
        except OSError:
            if old.exists():  # put the previous set back rather than leave none
                old.rename(set_dir)
            raise
    except BaseException:
        shutil.rmtree(tmp, onexc=_log_rm_error)
        raise
    shutil.rmtree(old, onexc=_log_rm_error)  # only once the new set is in place


def tile_encoding() -> str:
    """How tiles are encoded now, e.g. ``jpeg-90-444``. Part of a set's ``source``, so a release
    that changes the encoding re-cuts every set at its first start."""
    detail = f"-{TILE_SUBSAMPLING.replace(':', '')}" if TILE_FORMAT == "jpeg" else ""
    return f"{TILE_FORMAT}-{TILE_QUALITY}{detail}"


def export_source(settings: Settings, rec: ImageRecord) -> str | None:
    """What a current set of ``rec`` was cut from, or None when there is no export: the
    record's stamp, the file's own modification time, and the tile encoding. The stamp has
    one-second resolution, so two exports in quick succession share it; the file is replaced
    by every export and never shares that."""
    if not rec.exported_at:
        return None
    try:
        modified = (render_dir(settings, rec.id) / "annotated.jpg").stat().st_mtime_ns
    except FileNotFoundError:
        return None
    except OSError as exc:
        log.warning("tiles: cannot read the export of %s: %s", rec.id, type(exc).__name__)
        return None
    return f"{rec.exported_at} {modified} {tile_encoding()}{_stamped(settings)}"


def _stamped(settings: Settings) -> str:
    """The tail of a source that names the watermark the set was made with (#303): nothing
    without one, so that every source is what it was before watermarks existed."""
    digest = watermark_digest(settings)
    return f" wm:{digest}" if digest else ""


def annotated_is_current(settings: Settings, rec: ImageRecord) -> bool:
    """True when the annotated set is whole and was cut from the export now on disk."""
    meta = read_meta(tiles_dir(settings, rec.id, "annotated"))
    return meta is not None and meta.source == export_source(settings, rec)


def plain_source(settings: Settings) -> str:
    """What a current unlabelled set was cut from. The original never changes, so only a
    change of the tile encoding, or of the watermark stamped on it, makes such a set old."""
    return f"original {tile_encoding()}{_stamped(settings)}"


def plain_is_current(settings: Settings, rec: ImageRecord) -> bool:
    """True when the unlabelled set is whole, download included, and in today's encoding.
    A set cut before it held a download (#437) is not, and is cut again with one; a picture
    too long for a JPEG has none to hold. Whether anyone may see it is ``public_plain_zoom``,
    which the callers ask; this only reads the disk."""
    set_dir = tiles_dir(settings, rec.id, "plain")
    meta = read_meta(set_dir)
    if meta is None or meta.source != plain_source(settings):
        return False
    return max(meta.width, meta.height) > JPEG_MAX_SIDE or (set_dir / PLAIN_DOWNLOAD).is_file()


def remove_plain_sets(settings: Settings) -> int:
    """Remove every image's unlabelled set (the setting was switched off); how many went. A
    set that will not go is logged and left: nothing serves it while the setting is off."""
    return sum(
        remove_set(set_dir)
        for set_dir in settings.data_dir.glob("renders/*/tiles/plain")
        if set_dir.is_dir()
    )


def remove_all_tile_sets(settings: Settings) -> int:
    """Remove every image's tile sets, labelled and not (the public gallery was switched
    off, #341); how many went. The ``tiles`` directory goes with its last set."""
    removed = 0
    for home in settings.data_dir.glob("renders/*/tiles"):
        try:
            sets = list(home.iterdir())
        except OSError as exc:
            # A plain file where the directory should be, or one that cannot be read: that
            # image's is left, and the images after it still have theirs removed (#355).
            log.warning(
                "tiles: could not look through the tiles of %s: %s",
                home.parent.name,
                exc.strerror or type(exc).__name__,
            )
            continue
        for set_dir in sets:
            # A dot name is a set being cut or deleted: `clear_partial_sets` has those.
            if set_dir.is_dir() and not set_dir.name.startswith("."):
                removed += remove_set(set_dir)
        with contextlib.suppress(OSError):  # not empty: something would not go, and is logged
            home.rmdir()
    return removed


def remove_set(set_dir: Path) -> bool:
    """Remove one tile set; False when it could not even be taken out of use. The set is
    renamed aside first and deleted under that name: a delete that stops halfway would
    otherwise leave ``meta.json`` over missing tiles, a set that reads as whole for ever.
    What a stopped delete leaves is cleared at the next start (``clear_partial_sets``)."""
    doomed = set_dir.parent / f".{set_dir.name}-{uuid.uuid4().hex}-old"
    try:
        set_dir.rename(doomed)
    except FileNotFoundError:
        return False
    except OSError as exc:
        log.warning(
            "tiles: could not remove %s: %s", _owner(set_dir), exc.strerror or type(exc).__name__
        )
        return False
    shutil.rmtree(doomed, onexc=_log_rm_error)
    return True


def clear_partial_sets(settings: Settings) -> int:
    """Remove the temporary directories a cut left behind when the process died under it.
    Only safe while no cut is running: the worker calls it before it starts."""
    removed = 0
    renders = settings.data_dir / "renders"
    # Tile sets, the stamped copies beside them (#303), and a whole public/ moved aside.
    leftovers = [
        *renders.glob("*/tiles/.*"),
        *renders.glob("*/public/.*"),
        *renders.glob("*/.public-*"),
    ]
    for leftover in leftovers:
        if leftover.is_dir():
            shutil.rmtree(leftover, onexc=_log_rm_error)
            removed += not leftover.exists()
    return removed
