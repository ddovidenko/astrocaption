"""The stamped copies a visitor gets while the watermark is on (#303, SPEC § 5.5).

Beside an image's tiles, under ``renders/<id>/public/``, in two sets that are each swapped in
whole (``tiles.swap_in``; ``meta.json`` is written last and names what the set was made from):

- ``previews/``: ``preview.jpg`` and ``annotated_preview.jpg``, the two 2048 px pictures the
  gallery shows, stamped at that size so the mark reads there as well as at full size;
- ``download/``: ``annotated.jpg``, the export with the mark, at the export's size.

Two questions are asked of a set, by different callers. The gallery's routes ask whether it
*exists*: a set made with an older text or from an older export is still a stamped set and is
served until its replacement is in. The worker asks whether it is *current*, and re-makes it
when it is not. The owner's own files are only ever read here.
"""

from __future__ import annotations

import hashlib
import json
import logging
from pathlib import Path

from PIL import Image

from .config import Settings
from .models import ImageRecord
from .storage import NO_COMMENT, PREVIEW_QUALITY, export_exists, render_dir
from .tiles import (
    JPEG_MAX_SIDE,
    META,
    PLAIN_DOWNLOAD,
    export_source,
    remove_set,
    swap_in,
)
from .watermark import Watermark, active_watermark, stamp, watermark_blocked

log = logging.getLogger(__name__)

#: High enough that the re-encoding shows nowhere but under the mark (the tiles' measurement
#: judged 90 near-lossless on the owner's pictures).
DOWNLOAD_QUALITY = 92


def public_dir(settings: Settings, image_id: str) -> Path:
    return render_dir(settings, image_id) / "public"


def previews_dir(settings: Settings, image_id: str) -> Path:
    return public_dir(settings, image_id) / "previews"


def download_dir(settings: Settings, image_id: str) -> Path:
    return public_dir(settings, image_id) / "download"


def _source(set_dir: Path) -> str | None:
    """What the set at ``set_dir`` was made from; None when there is no whole set there."""
    try:
        meta = json.loads((set_dir / META).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as exc:
        log.warning(
            "public files: unreadable %s/%s/%s: %s",
            set_dir.parent.parent.name,
            set_dir.name,
            META,
            type(exc).__name__,
        )
        return None
    source = meta.get("source") if isinstance(meta, dict) else None
    return source if isinstance(source, str) and source else None


#: The pictures each set holds. A set is whole only with them: a ``meta.json`` that outlived
#: its pictures (deleted by hand, a restore that missed them) names nothing a visitor can be
#: given, so it is neither "there" for the gallery nor "current" for the worker (#343).
PREVIEW_FILES = ("preview.jpg", "annotated_preview.jpg")
DOWNLOAD_FILES = ("annotated.jpg",)


def _whole_source(set_dir: Path, files: tuple[str, ...]) -> str | None:
    """What the set at ``set_dir`` was made from; None unless it and its pictures are there."""
    source = _source(set_dir)
    if source is None or not all((set_dir / name).is_file() for name in files):
        return None
    return source


def previews_exist(settings: Settings, image_id: str) -> bool:
    return _whole_source(previews_dir(settings, image_id), PREVIEW_FILES) is not None


def download_exists(settings: Settings, image_id: str) -> bool:
    return _whole_source(download_dir(settings, image_id), DOWNLOAD_FILES) is not None


def _is_current(
    set_dir: Path, files: tuple[str, ...], settings: Settings, rec: ImageRecord
) -> bool:
    source = _whole_source(set_dir, files)
    return source is not None and source == export_source(settings, rec)


def previews_are_current(settings: Settings, rec: ImageRecord) -> bool:
    """Made from the export now on disk with the watermark now set, and all there."""
    return _is_current(previews_dir(settings, rec.id), PREVIEW_FILES, settings, rec)


def download_is_current(settings: Settings, rec: ImageRecord) -> bool:
    return _is_current(download_dir(settings, rec.id), DOWNLOAD_FILES, settings, rec)


def public_version(set_dir: Path) -> str | None:
    """A short name for the set now at ``set_dir``, for the ``?v=`` of its URLs: it changes
    whenever the set is re-made from something else, so a browser never keeps the old picture.
    None when there is no set."""
    source = _source(set_dir)
    return None if source is None else hashlib.sha256(source.encode()).hexdigest()[:12]


def listable(settings: Settings, rec: ImageRecord) -> bool:
    """Whether the public pages have what they show of ``rec``: its export files and, while
    there is a watermark, its stamped previews. Without those the image is not in the gallery
    at all, for the moments until they are made: never a clean picture in their place. The
    one rule for the list, the item, the files, the neighbours, the Catalogues pages, the
    sitemap and the head tags."""
    if watermark_blocked(settings) or not export_exists(settings, rec):
        return False
    return active_watermark(settings) is None or previews_exist(settings, rec.id)


def _write_meta(directory: Path, source: str) -> None:
    (directory / META).write_text(json.dumps({"source": source}) + "\n", encoding="utf-8")


def make_previews(settings: Settings, rec: ImageRecord, mark: Watermark) -> None:
    """Stamp the two 2048 px pictures into ``public/previews``. The source is named before
    anything is read, so an export that lands meanwhile leaves this set reading as old."""
    source = export_source(settings, rec)
    if source is None:
        raise FileNotFoundError("the export went away before its previews were stamped")
    clean = {
        "preview.jpg": settings.data_dir / rec.preview_path,
        "annotated_preview.jpg": render_dir(settings, rec.id) / "annotated_preview.jpg",
    }

    def fill(tmp: Path) -> None:
        for name, path in clean.items():
            with Image.open(path) as opened:
                icc = opened.info.get("icc_profile")
                picture = opened.convert("RGB")
            stamp(picture, mark, settings.fonts_dir)
            picture.save(
                tmp / name,
                "JPEG",
                quality=PREVIEW_QUALITY,
                optimize=True,
                icc_profile=icc,
                **NO_COMMENT,
            )
        _write_meta(tmp, source)

    swap_in(previews_dir(settings, rec.id), fill)


def save_download(
    picture: Image.Image, path: Path, *, icc: bytes | None, subsampling: str | None
) -> None:
    """Encode ``picture`` as a visitor's full-size download at ``path``. Only the pixels and
    the colour profile go in: nothing else the source file carried (EXIF, comments)."""
    save_args: dict[str, object] = {"quality": DOWNLOAD_QUALITY, **NO_COMMENT}
    if icc:
        save_args["icc_profile"] = icc
    if subsampling:
        save_args["subsampling"] = subsampling
    picture.save(path, "JPEG", **save_args)


def save_plain_download(
    picture: Image.Image, set_dir: Path, original: Path, *, icc: bytes | None
) -> bool:
    """Put the visitor's unlabelled download (#437) into the unlabelled set being cut at
    ``set_dir``: ``picture``, the decoded (and, with a watermark, stamped) pixels of
    ``original``, encoded anew. The upload itself is never what a visitor is handed. With a
    JPEG upload's own chroma subsampling, else full colour resolution as the tiles and the
    export have. False, and nothing written, for a picture too long for a JPEG: it keeps its
    zoom and has no download."""
    if max(picture.size) > JPEG_MAX_SIDE:
        return False
    save_download(
        picture,
        set_dir / PLAIN_DOWNLOAD,
        icc=icc,
        subsampling=jpeg_subsampling(original) or "4:4:4",
    )
    return True


def write_download(
    settings: Settings,
    rec: ImageRecord,
    stamped: Image.Image,
    source: str,
    *,
    icc: bytes | None,
    subsampling: str | None,
) -> None:
    """Save the already stamped full-size picture as the visitor's download, with the export's
    colour profile and chroma subsampling."""

    def fill(tmp: Path) -> None:
        save_download(stamped, tmp / "annotated.jpg", icc=icc, subsampling=subsampling)
        _write_meta(tmp, source)

    swap_in(download_dir(settings, rec.id), fill)


def jpeg_subsampling(path: Path) -> str | None:
    """The chroma subsampling of the JPEG at ``path`` as Pillow names it for saving, or None
    (not a JPEG, or a layout Pillow has no name for)."""
    from PIL import JpegImagePlugin

    try:
        with Image.open(path) as opened:
            if opened.format != "JPEG":
                return None
            index = JpegImagePlugin.get_sampling(opened)
    except OSError:
        return None
    return {0: "4:4:4", 1: "4:2:2", 2: "4:2:0"}.get(index)


def remove_public_sets(settings: Settings) -> int:
    """Remove every image's stamped copies (the watermark was switched off); how many images
    that was. Moved aside first, as a tile set is (``tiles.remove_set``)."""
    return sum(
        remove_set(directory)
        for directory in settings.data_dir.glob("renders/*/public")
        if directory.is_dir()
    )
