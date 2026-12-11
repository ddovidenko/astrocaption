from __future__ import annotations

import os
from pathlib import Path
from typing import cast

import pytest
from PIL import Image, ImageChops

from app.watermark import CORNERS, Watermark, stamp
from tests.conftest import FONTS_DIR

GREY = (110, 110, 110)


def changed_box(img: Image.Image, background: tuple[int, int, int]) -> tuple[int, int, int, int]:
    """The bounding box of every pixel that is no longer ``background``."""
    box = ImageChops.difference(img, Image.new("RGB", img.size, background)).getbbox()
    assert box is not None, "the stamp changed nothing"
    return box


def stamped(size: tuple[int, int], corner: str, text: str = "sky.example.test") -> Image.Image:
    img = Image.new("RGB", size, GREY)
    stamp(img, Watermark(text, corner), FONTS_DIR)
    return img


@pytest.mark.parametrize("corner", CORNERS)
def test_the_mark_lands_in_the_chosen_corner_and_nowhere_else(corner: str) -> None:
    width, height = 2000, 1200
    left, top, right, bottom = changed_box(stamped((width, height), corner), GREY)
    # Inside the corner's quadrant, and close to both of its edges.
    reach = 0.12 * height
    if "left" in corner:
        assert left < reach and right < width / 2
    else:
        assert right > width - reach and left > width / 2
    if "top" in corner:
        assert top < reach and bottom < height / 2
    else:
        assert bottom > height - reach and top > height / 2
    assert left > 0 and top > 0 and right < width and bottom < height  # inset, not cut off


@pytest.mark.parametrize("background", [(0, 0, 0), (255, 255, 255)])
def test_the_mark_reads_on_black_and_on_white(background: tuple[int, int, int]) -> None:
    img = Image.new("RGB", (2000, 1200), background)
    stamp(img, Watermark("sky.example.test", "bottom-right"), FONTS_DIR)
    region = img.crop(changed_box(img, background)).convert("L")
    lo, hi = cast("tuple[int, int]", region.getextrema())
    assert max(abs(lo - background[0]), abs(hi - background[0])) >= 60


def test_the_mark_scales_with_the_picture() -> None:
    def mark_height(size: tuple[int, int]) -> int:
        _, top, _, bottom = changed_box(stamped(size, "bottom-right"), GREY)
        return bottom - top

    ratio = mark_height((8000, 5320)) / mark_height((2048, 1362))
    assert 3.5 < ratio < 4.5


def test_long_text_is_shrunk_to_fit_a_narrow_picture() -> None:
    width = 600
    left, _, right, _ = changed_box(stamped((width, 2000), "bottom-right", "W" * 80), GREY)
    # Whole, inside the picture, and not wider than it may be (its soft edge included).
    assert 0 < left and right < width and right - left <= 0.96 * width


@pytest.mark.parametrize("text", ["<b>../../etc/passwd</b>", "M 42 • © Sky", "{0} %s"])
def test_text_is_only_ever_text(text: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)
    changed_box(stamped((1200, 800), "top-left", text), GREY)
    assert os.listdir(tmp_path) == []


def test_stamp_works_in_place_and_keeps_mode_and_size() -> None:
    img = Image.new("RGB", (1200, 800), GREY)
    assert stamp(img, Watermark("x", "top-right"), FONTS_DIR) is None  # type: ignore[func-returns-value]
    assert img.mode == "RGB" and img.size == (1200, 800)
    changed_box(img, GREY)


def test_a_tiny_picture_still_gets_a_whole_mark() -> None:
    left, top, right, bottom = changed_box(stamped((160, 120), "bottom-right", "sky"), GREY)
    assert left >= 0 and top >= 0 and right <= 160 and bottom <= 120


@pytest.mark.parametrize("text", ["\ufe0f", "\u180b\u17b4", "\u034f"])
def test_a_text_with_nothing_to_draw_is_refused_not_passed_over(text: str) -> None:
    """Such a text would otherwise leave the picture clean under a name that says "stamped"."""
    img = Image.new("RGB", (1200, 800), GREY)
    with pytest.raises(ValueError, match="nothing to draw"):
        stamp(img, Watermark(text, "bottom-right"), FONTS_DIR)
    assert ImageChops.difference(img, Image.new("RGB", img.size, GREY)).getbbox() is None


def test_draws_tells_a_drawable_text_from_one_that_is_not() -> None:
    from app.watermark import draws

    assert draws("sky.example.test", FONTS_DIR) is True
    assert draws("\ufe0f", FONTS_DIR) is False
    assert draws("sky", FONTS_DIR / "no-such-dir") is False  # no font: nothing can be drawn


def test_the_mark_is_set_in_the_font_it_names() -> None:
    plain = stamped((1200, 800), "bottom-right")
    serif = Image.new("RGB", (1200, 800), GREY)
    stamp(serif, Watermark("sky.example.test", "bottom-right", "SourceSerif4-Bold.ttf"), FONTS_DIR)
    assert ImageChops.difference(plain, serif).getbbox() is not None
    # No font named is the default font.
    named = Image.new("RGB", (1200, 800), GREY)
    stamp(named, Watermark("sky.example.test", "bottom-right", "Inter-Regular.ttf"), FONTS_DIR)
    assert ImageChops.difference(plain, named).getbbox() is None


def test_draws_asks_the_font_it_is_given() -> None:
    from app.watermark import draws

    assert draws("sky", FONTS_DIR, "Ubuntu-Bold.ttf") is True
    assert draws("sky", FONTS_DIR, "NoSuchFont-Regular.ttf") is False
