"""Filesystem layout under the data directory and image derivative generation.

data/uploads/<id>/original.<ext>       the upload, byte-for-byte, never modified
data/uploads/<id>/preview.jpg          ≤ 2048 px preview
data/uploads/<id>/thumb.jpg            ≤ 400 px thumbnail
data/uploads/<id>/solve.jpg            ≤ 3000 px copy sent to the solver
data/uploads/<id>/nova_annotations.json  raw solver annotation list
data/uploads/<id>/wcs.fits             WCS header returned by the solver
data/renders/<id>/annotated.jpg        latest export
data/renders/<id>/annotated_preview.jpg  ≤ 2048 px copy of the export
data/renders/<id>/tiles/<set>/           zoom tiles of a published image (tiles.py, #303)
"""

from __future__ import annotations

import logging
import os
import re
import shutil
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

from PIL import Image, JpegImagePlugin, UnidentifiedImageError

from .config import Settings
from .models import ImageRecord, SolveStatus

log = logging.getLogger(__name__)

# Uploads may be large astrophotos, but a decompression bomb (a tiny file declaring a huge
# canvas) must not take the single process down. Pillow warns above this and refuses at 2×;
# probe_image refuses at 1× before anything is decoded.
MAX_IMAGE_PIXELS = 300_000_000
Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS

PREVIEW_MAX_PX = 2048
THUMB_MAX_PX = 400
SOLVE_MAX_PX = 3000
PREVIEW_QUALITY = 88
THUMB_QUALITY = 85
SOLVE_QUALITY = 92

HIGH_BIT_MODES = ("I;16", "I;16L", "I;16B", "I;16N", "I", "F")


@dataclass(frozen=True)
class ImageFormat:
    name: str  # shown to the owner
    media_type: str
    pillow: tuple[str, ...]  # Pillow format ids that map to this stored extension
    suffixes: tuple[str, ...]  # upload file-name suffixes accepted for it


# The one table describing what can be uploaded, keyed by the extension we store it under.
# Pillow reports a JPEG carrying an MPF multi-picture segment (many cameras) as "MPO".
FORMATS: dict[str, ImageFormat] = {
    "jpg": ImageFormat("JPEG", "image/jpeg", ("JPEG", "MPO"), (".jpg", ".jpeg")),
    "png": ImageFormat("PNG", "image/png", ("PNG",), (".png",)),
    "tif": ImageFormat("TIFF", "image/tiff", ("TIFF",), (".tif", ".tiff")),
}
_SUFFIX_TO_EXT = {suffix: ext for ext, fmt in FORMATS.items() for suffix in fmt.suffixes}
_PILLOW_TO_EXT = {pillow: ext for ext, fmt in FORMATS.items() for pillow in fmt.pillow}


class UnsupportedImageError(ValueError):
    pass


def image_dir(settings: Settings, image_id: str) -> Path:
    return settings.uploads_dir / image_id


def render_dir(settings: Settings, image_id: str) -> Path:
    return settings.renders_dir / image_id


def slug_of(text: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "-", text).strip("-.") or "image"


def export_exists(settings: Settings, rec: ImageRecord) -> bool:
    """Whether the gallery has both bitmaps for ``rec``: a solved row, an export stamp, and the
    files it points at (the owner may have emptied data/renders by hand)."""
    if rec.solve_status is not SolveStatus.SOLVED or not rec.exported_at:
        return False
    out = render_dir(settings, rec.id)
    return (out / "annotated.jpg").is_file() and (out / "annotated_preview.jpg").is_file()


def normalised_extension(filename: str) -> str | None:
    return _SUFFIX_TO_EXT.get(Path(filename).suffix.lower())


def format_of(path: Path) -> ImageFormat | None:
    """The stored format of an original, from its extension."""
    return FORMATS.get(path.suffix.lstrip(".").lower())


def is_jpeg(img: Image.Image) -> bool:
    """True for JPEG and MPO (a JPEG with a multi-picture segment)."""
    return isinstance(img, JpegImagePlugin.JpegImageFile)


#: EXIF: the pointer to the Exif sub-directory, and ``DateTimeOriginal`` inside it.
_EXIF_IFD = 0x8769
_EXIF_DATE_TIME_ORIGINAL = 0x9003


def read_taken_on(path: Path) -> str:
    """The day the file at `path` says it was taken (#535): the date of its EXIF
    ``DateTimeOriginal`` as ``YYYY-MM-DD``, the camera's own clock with no time zone applied,
    or ``""`` when it carries none or one that is no real day. Reads the header alone, and only
    this one tag: nothing else of the file's EXIF is looked at. An `OSError` (the file is
    gone or cannot be read) is the caller's to handle; anything else the file's EXIF makes
    Pillow raise costs the day, never the upload."""
    try:
        with Image.open(path) as img:
            # A PNG's own getexif() decodes the whole picture to look for an EXIF chunk after
            # its pixels. The base one reads what the header gave (an eXIf chunk or a "Raw
            # profile type exif" text, before the pixels) and never decodes.
            exif = Image.Image.getexif(img) if img.format == "PNG" else img.getexif()
            raw = exif.get_ifd(_EXIF_IFD).get(_EXIF_DATE_TIME_ORIGINAL)
    except UnidentifiedImageError:  # an OSError too, but the file is there: not an image
        return ""
    except (OSError, MemoryError):
        raise
    except Exception:  # EXIF that Pillow cannot parse, in whatever way it says so
        log.warning(
            "image %s: its EXIF could not be read for the day taken",
            path.parent.name,
            exc_info=True,
        )
        return ""
    if not isinstance(raw, str):
        return ""
    try:
        day = datetime.strptime(raw.strip()[:10], "%Y:%m:%d").date()
    except ValueError:
        return ""  # "0000:00:00", spaces: a camera that never had its clock set
    # A clock that was never set, or set wrong: before digital cameras, or after tomorrow
    # (a camera east of UTC can be a day ahead of the server).
    latest = datetime.now(UTC).date() + timedelta(days=1)
    return day.isoformat() if day.year >= 1990 and day <= latest else ""


def fill_taken_on(
    data_dir: Path,
    unread: Iterable[tuple[str, str]],
    store: Callable[[str, str], None],
) -> int:
    """Read the day taken of each ``(image id, original path under data_dir)`` in `unread`
    and hand it to `store` (#535): the start-up pass for photos uploaded before the app read
    it. Returns how many were stored. A file that cannot be opened is left unread, for the
    next start."""
    done = 0
    for image_id, relative in unread:
        try:
            taken_on = read_taken_on(data_dir / relative)
        except OSError:
            log.warning("image %s: its original could not be read for the day taken", image_id)
            continue
        store(image_id, taken_on)
        done += 1
    return done


def probe_image(path: Path) -> tuple[int, int, str]:
    """Validate an upload without decoding it; returns ``(width, height, extension)``.

    The extension comes from the detected format, not the upload's file name.
    """
    try:
        with Image.open(path) as img:
            ext = _PILLOW_TO_EXT.get(img.format or "")
            if ext is None:
                raise UnsupportedImageError(f"unsupported image format: {img.format}")
            width, height = img.size
    except UnidentifiedImageError as exc:
        raise UnsupportedImageError("file is not a readable image") from exc
    except Image.DecompressionBombError as exc:
        raise UnsupportedImageError("image declares too many pixels") from exc
    if width < 16 or height < 16:
        raise UnsupportedImageError("image is too small")
    if width * height > MAX_IMAGE_PIXELS:
        raise UnsupportedImageError(
            f"image has {width * height / 1e6:.0f} megapixels; the limit is"
            f" {MAX_IMAGE_PIXELS / 1e6:.0f}"
        )
    return width, height, ext


#: For every JPEG the app saves (#441): Pillow otherwise writes the comment the picture, or
#: the file it was resized or cropped from, was opened with. An older preview or export on
#: disk may still hold its upload's, so a save says so even where the picture should be clean.
NO_COMMENT: dict[str, bytes] = {"comment": b""}


def to_rgb(img: Image.Image) -> Image.Image:
    """8-bit RGB copy of ``img``.

    16-bit and floating-point greyscale (mono masters, 16-bit TIFF/PNG exports) are rescaled
    from their full range; a plain ``convert("RGB")`` would clip everything above 255 to white.

    Only the pixels: what else the file carried is not copied along (#441). Pillow would
    write a JPEG's comment into every JPEG saved from the copy, and so into the previews, the
    export and the copy sent to the solver. A caller that wants the colour profile reads it
    from ``img`` itself.
    """
    if img.mode not in HIGH_BIT_MODES:
        rgb = img.convert("RGB")
    else:
        if img.mode in ("I", "F"):
            hi = _band_max(img)
            peak = 65535.0 if img.mode == "I" and hi <= 65535 else max(hi, 1.0)
            work = img
        else:  # the I;16 family always spans 0..65535
            peak = 65535.0
            work = img.convert("I")
        rgb = work.point(lambda v: v * (255.0 / peak)).convert("L").convert("RGB")
    rgb.info.clear()  # `rgb` is always a new picture: `img` keeps what it was opened with
    return rgb


def _band_max(img: Image.Image) -> float:
    """Maximum sample value of a single-band image (``getextrema`` is typed for both shapes)."""
    hi = img.getextrema()[1]
    return float(hi) if isinstance(hi, int | float) else 0.0


def fit_within(width: int, height: int, max_px: int) -> tuple[int, int]:
    longest = max(width, height)
    if longest <= max_px:
        return width, height
    f = max_px / longest
    return max(1, round(width * f)), max(1, round(height * f))


def write_preview(img: Image.Image, dest: Path, icc: bytes | None) -> None:
    """Save a ≤ PREVIEW_MAX_PX JPEG copy of an RGB image."""
    preview = img.resize(
        fit_within(img.width, img.height, PREVIEW_MAX_PX), Image.Resampling.LANCZOS
    )
    dest.parent.mkdir(parents=True, exist_ok=True)
    preview.save(
        dest, "JPEG", quality=PREVIEW_QUALITY, optimize=True, icc_profile=icc, **NO_COMMENT
    )


def _open_rgb(path: Path, draft_px: int | None = None) -> tuple[Image.Image, bytes | None]:
    """Decode fully; a truncated or corrupt file surfaces as UnsupportedImageError."""
    try:
        with Image.open(path) as src:
            icc = src.info.get("icc_profile")
            if draft_px is not None and is_jpeg(src):
                # DCT-domain downscale: decodes a 60 MB JPEG several times faster.
                src.draft("RGB", (draft_px * 2, draft_px * 2))
            img = to_rgb(src)
    except UnidentifiedImageError as exc:
        raise UnsupportedImageError("file is not a readable image") from exc
    except OSError as exc:
        if exc.errno is not None:
            raise  # a real OS error (disk, permissions) is the system's, not the file's
        raise UnsupportedImageError("image data is truncated or corrupt") from exc
    return img, icc


def make_derivatives(original: Path, dest_dir: Path) -> tuple[Path, Path]:
    """Write preview.jpg and thumb.jpg next to the original; returns their paths."""
    img, icc = _open_rgb(original, draft_px=PREVIEW_MAX_PX)
    preview_path = dest_dir / "preview.jpg"
    write_preview(img, preview_path, icc)
    with Image.open(preview_path) as preview:
        thumb = preview.resize(
            fit_within(preview.width, preview.height, THUMB_MAX_PX), Image.Resampling.LANCZOS
        )
    thumb_path = dest_dir / "thumb.jpg"
    thumb.save(
        thumb_path, "JPEG", quality=THUMB_QUALITY, optimize=True, icc_profile=icc, **NO_COMMENT
    )
    return preview_path, thumb_path


def make_solve_copy(original: Path, dest: Path) -> float:
    """Write the ≤ SOLVE_MAX_PX JPEG sent to the solver; returns ``original_width / copy_width``."""
    with Image.open(original) as src:
        orig_w, orig_h = src.size
    img, _icc = _open_rgb(original, draft_px=SOLVE_MAX_PX)
    target = fit_within(orig_w, orig_h, SOLVE_MAX_PX)
    if img.size != target:
        img = img.resize(target, Image.Resampling.LANCZOS)
    img.save(dest, "JPEG", quality=SOLVE_QUALITY, optimize=True, **NO_COMMENT)
    return orig_w / img.width


def _log_rm_error(_func: object, path: str, exc: BaseException) -> None:
    if not isinstance(exc, FileNotFoundError):
        log.warning("could not remove %s: %s", path, exc)


def delete_image_files(settings: Settings, image_id: str) -> None:
    shutil.rmtree(image_dir(settings, image_id), onexc=_log_rm_error)
    shutil.rmtree(render_dir(settings, image_id), onexc=_log_rm_error)


def image_files_gone(settings: Settings, image_id: str) -> bool:
    """Whether nothing of the photo is left on disk. Removing a folder logs what will not
    go and carries on without raising, so what is still there afterwards is what tells."""
    return _absent(image_dir(settings, image_id)) and _absent(render_dir(settings, image_id))


def _absent(path: Path) -> bool:
    """Gone only when the disk says there is no such thing. A folder that cannot be looked
    at (its parent lost its search permission, a stale mount) is not gone: ``Path.exists``
    would say it was."""
    try:
        os.lstat(path)
    except FileNotFoundError:
        return True
    except OSError:
        return False
    return False


def remove_deleted_files(settings: Settings, ids: Iterable[str]) -> list[str]:
    """Finish the deletes a restart cut short (#524): remove the folders of the deleted
    photos ``ids`` names, and answer the ones that are now gone. ``ids`` are the database's
    own record of what was deleted; one that is not a plain folder name is left alone all
    the same, since whatever it names is removed with everything in it."""
    gone: list[str] = []
    for image_id in ids:
        if not image_id or image_id in (".", "..") or Path(image_id).name != image_id:
            log.error("delete: a recorded id is not a folder name; nothing was removed for it")
            continue
        try:
            delete_image_files(settings, image_id)
            if image_files_gone(settings, image_id):
                gone.append(image_id)
        except Exception:  # one id's trouble (a name the disk refuses) is not the others'
            log.exception("delete: removing one deleted photo's files failed")
    return gone
