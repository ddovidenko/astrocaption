"""The owner's mark on the pictures visitors get (#303, SPEC § 5.5).

A last step on visitor copies, outside both renderers: ``render.py``, the editor and the
annotation JSON know nothing of it, so the preview/export parity contract is untouched. The
text is drawn as text and nothing else: never a path, never markup, never logged.
"""

from __future__ import annotations

import hashlib
import math
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

from .config import (
    DEFAULT_WATERMARK_FONT,
    DEFAULT_WATERMARK_OPACITY,
    DEFAULT_WATERMARK_SIZE,
    WATERMARK_CORNERS,
    WATERMARK_SIZES,
    Settings,
)
from .fonts import load_font, resolve_font_file

CORNERS = WATERMARK_CORNERS

# The look. The owner sets the size and the opacity (#344, `config.WATERMARK_SIZES`); the
# rest is fixed. A change here changes every stamped picture: bump STAMP_VERSION with it, so
# that the sets made with the old look read as old.
STAMP_VERSION = 1
MIN_TEXT_PX = 12
MAX_WIDTH = 0.9  # of the picture's width; a longer line is set smaller
EDGE_BLUR = 0.1  # the dark edge's blur radius, as a share of the font size
EDGE_GAIN = 2.2  # one blurred pass is faint; this makes it carry on bright nebulosity


@dataclass(frozen=True)
class Watermark:
    text: str
    corner: str
    #: A bundled font, by file name; the owner picks it as they pick a label's (#303).
    font: str = DEFAULT_WATERMARK_FONT
    #: One of ``config.WATERMARK_SIZES``, and the opacity in percent (#344).
    size: str = DEFAULT_WATERMARK_SIZE
    opacity: int = DEFAULT_WATERMARK_OPACITY


NOTHING_TO_DRAW = "the watermark has nothing to draw"


def draws(text: str, fonts_dir: Path, font: str = DEFAULT_WATERMARK_FONT) -> bool:
    """Whether ``text`` leaves a mark at all: some characters the settings allow have no ink
    (a variation selector, a joiner on its own), and a font that cannot be read draws none
    either. Asked before a text is saved, so that "watermarked" never means "clean"."""
    trial = Image.new("RGB", (400, 300), (0, 0, 0))
    try:
        stamp(trial, Watermark(text, CORNERS[0], font), fonts_dir)
    except Exception:  # noqa: BLE001 - whatever the reason (no ink, no font), nothing is drawn
        return False
    return trial.getbbox() is not None


def watermark_blocked(settings: Settings) -> bool:
    """The watermark is switched on and there is none to put on: a state the API refuses to
    save and only a hand edit of config.json reaches. The owner asked for marked pictures, so
    the gallery shows none rather than clean ones until the text is back."""
    return settings.watermark_enabled and active_watermark(settings) is None


def active_watermark(settings: Settings) -> Watermark | None:
    """The mark visitor copies carry now, or None: there is one only while the setting is on
    and there is a text to draw (the API refuses to save "on" without one; a hand-edited file
    can still say so, and then there is none). A saved font that is no longer bundled is
    replaced by the default one, with a warning in the log: the mark matters more than its
    typeface."""
    if not settings.watermark_enabled or not settings.watermark_text:
        return None
    font = resolve_font_file(settings.fonts_dir, settings.watermark_font)
    return Watermark(
        settings.watermark_text,
        settings.watermark_corner,
        font,
        settings.watermark_size,
        settings.watermark_opacity,
    )


def watermark_digest(settings: Settings) -> str:
    """What identifies the stamp in the name of everything made with it: empty without a
    watermark, else twelve hex digits over the text, the corner, the font and the look. It goes into
    each stamped set's ``source`` and into the public URLs' ``?v=``; the text cannot be read
    back from it."""
    mark = active_watermark(settings)
    if mark is None:
        return ""
    material = f"{STAMP_VERSION}\0{mark.corner}\0{mark.font}\0{mark.text}"
    # The size and the opacity count only once they are not what every mark used to have:
    # a mark left at the defaults keeps the digest it had before the settings existed, so an
    # upgrade re-makes nobody's pictures (#344).
    if (mark.size, mark.opacity) != (DEFAULT_WATERMARK_SIZE, DEFAULT_WATERMARK_OPACITY):
        material += f"\0{mark.size}\0{mark.opacity}"
    return hashlib.sha256(material.encode()).hexdigest()[:12]


def stamp(img: Image.Image, mark: Watermark, fonts_dir: Path) -> None:
    """Draw ``mark`` onto the RGB picture ``img``, in place: white text at the mark's opacity
    over a soft dark edge that fades with it, so it reads on bright nebulosity and on black
    sky, inset from its corner by its own height. Only the patch under the mark is touched, so a 200-megapixel picture
    is never copied."""
    if img.mode != "RGB":
        raise ValueError("stamp needs an RGB picture")
    if mark.corner not in CORNERS:
        raise ValueError("unknown corner")
    if mark.size not in WATERMARK_SIZES:
        raise ValueError("unknown size")
    opacity = mark.opacity / 100
    if not 0 < opacity <= 1:
        raise ValueError("opacity out of range")
    size = max(MIN_TEXT_PX, round(min(img.size) * WATERMARK_SIZES[mark.size]))
    font = load_font(fonts_dir, mark.font, size)
    width = font.getlength(mark.text)
    limit = img.width * MAX_WIDTH
    if width > limit:
        size = max(4, math.floor(size * limit / width))
        font = load_font(fonts_dir, mark.font, size)
    # Whole pixels from here on: getbbox answers in floats.
    left, top, right, bottom = (
        math.floor(v) if i < 2 else math.ceil(v) for i, v in enumerate(font.getbbox(mark.text))
    )
    text_w, text_h = right - left, bottom - top
    if text_w <= 0 or text_h <= 0:
        # Returning would leave the picture clean under a name that says it is stamped.
        raise ValueError(NOTHING_TO_DRAW)

    # Where the ink goes: inset from both edges by the font size, or centred on an axis the
    # picture is too small for.
    inset_x = min(size, max(0, (img.width - text_w) // 2))
    inset_y = min(size, max(0, (img.height - text_h) // 2))
    x = inset_x if "left" in mark.corner else img.width - inset_x - text_w
    y = inset_y if "top" in mark.corner else img.height - inset_y - text_h

    radius = max(1.0, size * EDGE_BLUR)
    margin = math.ceil(radius * 3)
    box = (
        max(0, x - margin),
        max(0, y - margin),
        min(img.width, x + text_w + margin),
        min(img.height, y + text_h + margin),
    )
    patch_size = (box[2] - box[0], box[3] - box[1])
    # The text's own origin inside the patch: getbbox's offsets are where the ink starts.
    at = (x - box[0] - left, y - box[1] - top)

    ink = Image.new("L", patch_size, 0)
    ImageDraw.Draw(ink).text(at, mark.text, fill=255, font=font)
    if ink.getbbox() is None:  # a box with no ink in it: the same thing
        raise ValueError(NOTHING_TO_DRAW)
    # The edge's strength follows the text's: at the opacity every mark used to have it is
    # exactly what it was, and a fainter mark is not a dark smudge with faint text in it.
    gain = EDGE_GAIN * opacity / (DEFAULT_WATERMARK_OPACITY / 100)
    edge = ink.filter(ImageFilter.GaussianBlur(radius)).point(lambda a: min(255, round(a * gain)))
    region = img.crop(box).convert("RGBA")
    dark = Image.new("RGBA", patch_size, (0, 0, 0, 255))
    dark.putalpha(edge)
    region.alpha_composite(dark)
    white = Image.new("RGBA", patch_size, (255, 255, 255, 255))
    white.putalpha(ink.point(lambda a: round(a * opacity)))
    region.alpha_composite(white)
    img.paste(region.convert("RGB"), box)
