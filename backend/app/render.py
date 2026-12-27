"""Server-side renderer (Pillow): text measurement and the full-resolution export.

The browser canvas (milestone 3) must implement the same layout rules:
  * a label is one or two lines drawn from its top-left corner ``(x, y)``;
  * line height is ``ceil(size * LINE_HEIGHT)``; the alias line uses ``ALIAS_SCALE``;
  * the marker is a circle of radius ``max(catalogue radius, style.marker_min_radius)``;
  * the leader runs from the marker edge to the closest point of the text box; whether an
    ``auto`` leader is drawn depends on that gap alone;
  * a leader that is drawn is routed (#14): if the closest-point segment cuts another enabled
    object's ring, the first clear endpoint among the box's edge midpoints (top, right, bottom,
    left) and corners (top-left, top-right, bottom-right, bottom-left) that face the marker
    is used instead, and the closest point again when none is clear; a ring whose outline runs
    through the box itself never blocks.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, JpegImagePlugin

from .fonts import load_font, resolved_style
from .models import MIN_FONT_SIZE, Annotations, Label, SolveObject, StyleConfig
from .placement import (
    PAD_FACTOR,
    Box,
    Circle,
    box_crosses_ring,
    ring_encloses,
    scale_unit,
    segment_crosses_box,
    segment_crosses_ring,
)
from .storage import NO_COMMENT, is_jpeg, to_rgb, write_preview

ALIAS_SCALE = 0.7
LINE_HEIGHT = 1.2
ALIAS_SEP = " · "
LEADER_GAP_FACTOR = 12.0  # auto leader when the box is farther than 12·s from the marker edge
DEFAULT_QUALITY = 95  # used when the source is not a JPEG and no quality was requested
SUBSAMPLING_NAMES = {0: "4:4:4", 1: "4:2:2", 2: "4:2:0"}
Point = tuple[float, float]


@dataclass(frozen=True)
class RenderResult:
    width: int
    height: int
    encoding: str  # human-readable description of the JPEG settings used


def jpeg_save_options(src: Image.Image, quality: int | None) -> tuple[dict[str, Any], str]:
    """Encoder settings for an export.

    With no explicit quality and a JPEG source, reuse the source's quantisation tables and
    chroma subsampling: the coefficients requantise onto the same grid, so the export is
    about the same size as the upload with the smallest possible generational loss.
    """
    tables = getattr(src, "quantization", None)
    if quality is None and is_jpeg(src) and isinstance(tables, dict) and tables:
        sampling = JpegImagePlugin.get_sampling(src)
        if sampling not in SUBSAMPLING_NAMES:
            sampling = 0
        options: dict[str, Any] = {"qtables": tables, "subsampling": sampling}
        return options, f"matched original JPEG tables, {SUBSAMPLING_NAMES[sampling]}, progressive"
    q = DEFAULT_QUALITY if quality is None else quality
    return {"quality": q, "subsampling": 0}, f"quality {q}, 4:4:4, progressive"


@dataclass(frozen=True)
class LabelText:
    primary: str
    alias: str | None


@dataclass(frozen=True)
class LabelBox:
    width: int
    height: int
    primary_size: int
    alias_size: int
    line1_height: int
    line2_height: int


def effective_font_size(label: Label, style: StyleConfig) -> int:
    return label.font_size if label.font_size is not None else style.font_size


def alias_font_size(size: int) -> int:
    return max(MIN_FONT_SIZE, round(size * ALIAS_SCALE))


def line_height(size: int) -> int:
    return math.ceil(size * LINE_HEIGHT)


def marker_radius(obj: SolveObject, style: StyleConfig) -> float:
    return max(obj.radius, float(style.marker_min_radius))


def marker_ring(obj: SolveObject, style: StyleConfig) -> Circle:
    """The drawn ring: what the placer keeps text boxes off and a leader routes around."""
    return Circle(obj.x, obj.y, marker_radius(obj, style))


def label_text(obj: SolveObject, label: Label, style: StyleConfig) -> LabelText:
    override = (label.text_override or "").strip()
    primary = override or obj.primary_name_for(style.name_preference)
    show = style.show_aliases if label.show_aliases is None else label.show_aliases
    aliases = obj.aliases_for(style.name_preference, style.max_aliases)
    alias = ALIAS_SEP.join(aliases) if show and aliases else None
    return LabelText(primary=primary, alias=alias)


def measure_label(fonts_dir: Path, style: StyleConfig, label: Label, obj: SolveObject) -> LabelBox:
    text = label_text(obj, label, style)
    size = effective_font_size(label, style)
    asize = alias_font_size(size)
    width = load_font(fonts_dir, style.font_file, size).getlength(text.primary)
    h1 = line_height(size)
    h2 = 0
    if text.alias:
        width = max(width, load_font(fonts_dir, style.font_file, asize).getlength(text.alias))
        h2 = line_height(asize)
    return LabelBox(
        width=math.ceil(width),
        height=h1 + h2,
        primary_size=size,
        alias_size=asize,
        line1_height=h1,
        line2_height=h2,
    )


def _leader_to(
    cx: float, cy: float, r: float, px: float, py: float
) -> tuple[Point, Point, float] | None:
    """Segment from the marker edge towards ``(px, py)`` and the gap between them; ``None``
    when the point lies within the marker."""
    dx, dy = px - cx, py - cy
    dist = math.hypot(dx, dy)
    if dist <= r:
        return None
    return (cx + dx / dist * r, cy + dy / dist * r), (px, py), dist - r


def leader_segment(cx: float, cy: float, r: float, box: Box) -> tuple[Point, Point, float] | None:
    """Segment from the marker edge to the closest point of ``box`` and the gap between them."""
    nx = min(max(cx, box.left), box.right)
    ny = min(max(cy, box.top), box.bottom)
    return _leader_to(cx, cy, r, nx, ny)


def _facing_candidates(cx: float, cy: float, box: Box) -> list[Point]:
    """Alternative leader endpoints, in preference order: the edge midpoints (top, right, bottom,
    left), then the corners (top-left, top-right, bottom-right, bottom-left), of the faces that
    face the marker; a segment to the far side would cross the text."""
    mx, my = (box.left + box.right) / 2, (box.top + box.bottom) / 2
    above, right = cy < box.top, cx > box.right
    below, left = cy > box.bottom, cx < box.left
    faces = [
        (above, (mx, box.top)),
        (right, (box.right, my)),
        (below, (mx, box.bottom)),
        (left, (box.left, my)),
        (above or left, (box.left, box.top)),
        (above or right, (box.right, box.top)),
        (below or right, (box.right, box.bottom)),
        (below or left, (box.left, box.bottom)),
    ]
    return [point for visible, point in faces if visible]


@dataclass(frozen=True)
class RoutedLeader:
    start: Point
    end: Point
    #: The segment still cuts another marker's ring: no candidate cleared every ring (#119).
    blocked: bool


def route_leader(
    seg: tuple[Point, Point, float],
    cx: float,
    cy: float,
    r: float,
    box: Box,
    obstacles: Sequence[Circle],
    pad: float,
    boxes: Sequence[Box] = (),
) -> RoutedLeader:
    """The leader to draw (#14, #118). The candidates are ``seg`` (the ``leader_segment`` to the
    nearest point) and then ``_facing_candidates``, in that order; the first one that clears
    every ``obstacles`` ring and every other label's text box (``boxes``, inflated by ``pad``)
    wins, else the first that clears the rings, else ``seg`` itself, which is then ``blocked``.
    A ring whose outline already runs through ``box`` (the owner dragged the label onto it; M 42's
    arc through a label near the Trapezium) is not an obstacle: the leader cannot make that
    worse. Nor is a ring that encloses the marker itself (NGC 603 inside M 33, #220): a label
    outside that ring cannot be reached without crossing it, so no drag could clear the notice."""
    obstacles = [
        c for c in obstacles if not (box_crosses_ring(box, c, pad) or ring_encloses(c, cx, cy))
    ]
    start, end, _gap = seg
    candidates: list[tuple[Point, Point]] = [(start, end)]
    for px, py in _facing_candidates(cx, cy, box):
        cand = _leader_to(cx, cy, r, px, py)
        if cand is not None:  # None cannot happen: the nearest point is outside the marker
            candidates.append((cand[0], cand[1]))
    clear_of_rings = [
        c for c in candidates if not any(segment_crosses_ring(*c, ring, pad) for ring in obstacles)
    ]
    for a, b in clear_of_rings:
        if not any(segment_crosses_box(a, b, other, pad) for other in boxes):
            return RoutedLeader(a, b, False)
    if clear_of_rings:
        a, b = clear_of_rings[0]
        return RoutedLeader(a, b, False)
    return RoutedLeader(start, end, True)


def leader_visible(label: Label, gap: float, s: float) -> bool:
    if label.leader == "on":
        return True
    if label.leader == "off":
        return False
    return gap > LEADER_GAP_FACTOR * s


def draw_annotations(
    img: Image.Image, objects: list[SolveObject], ann: Annotations, fonts_dir: Path
) -> None:
    """Draw markers, leaders and labels onto ``img`` in place (``img`` must be a copy)."""
    draw = ImageDraw.Draw(img)
    style = resolved_style(fonts_dir, ann.style)
    by_id = {o.id: o for o in objects}
    s = scale_unit(img.width, img.height)
    stroke = style.halo_width if style.halo else 0
    pad = PAD_FACTOR * s
    rings = {
        label.object_id: marker_ring(o, style)
        for label in ann.labels
        if label.enabled and (o := by_id.get(label.object_id)) is not None
    }

    # Every box first: a leader routes around the other labels' text as well as their rings.
    boxes: dict[int, tuple[LabelBox, Box]] = {}
    for label in ann.labels:
        obj = by_id.get(label.object_id)
        if label.enabled and obj is not None:
            box = measure_label(fonts_dir, style, label, obj)
            rect = Box(label.x, label.y, label.x + box.width, label.y + box.height)
            boxes[label.object_id] = (box, rect)

    for label in ann.labels:
        obj = by_id.get(label.object_id)
        if not label.enabled or obj is None:
            continue
        r = marker_radius(obj, style)
        draw.ellipse(
            [obj.x - r, obj.y - r, obj.x + r, obj.y + r],
            outline=style.marker_color,
            width=style.marker_width,
        )
        box, rect = boxes[label.object_id]
        seg = leader_segment(obj.x, obj.y, r, rect)
        if seg is not None and leader_visible(label, seg[2], s):
            others = [c for oid, c in rings.items() if oid != label.object_id]
            texts = [b for oid, (_, b) in boxes.items() if oid != label.object_id]
            routed = route_leader(seg, obj.x, obj.y, r, rect, others, pad, texts)
            draw.line([routed.start, routed.end], fill=style.leader_color, width=style.marker_width)
        text = label_text(obj, label, style)
        color = label.color or style.text_color
        draw.text(
            (label.x, label.y),
            text.primary,
            font=load_font(fonts_dir, style.font_file, box.primary_size),
            fill=color,
            stroke_width=stroke,
            stroke_fill=style.halo_color,
        )
        if text.alias:
            draw.text(
                (label.x, label.y + box.line1_height),
                text.alias,
                font=load_font(fonts_dir, style.font_file, box.alias_size),
                fill=color,
                stroke_width=stroke,
                stroke_fill=style.halo_color,
            )


def render_annotated(
    original_path: Path,
    objects: list[SolveObject],
    ann: Annotations,
    fonts_dir: Path,
    out_path: Path,
    *,
    quality: int | None = None,
    scale: float = 1.0,
    preview_path: Path | None = None,
) -> RenderResult:
    """Render ``original`` + annotations to ``out_path`` (JPEG). The original is never modified.

    ``preview_path`` additionally receives a preview made from the in-memory render (no
    second decode of the full-size export). Callers that need the pair to be atomic write
    both to temporary names and swap them in afterwards.
    """
    with Image.open(original_path) as src:
        icc = src.info.get("icc_profile")
        options, encoding = jpeg_save_options(src, quality)
        img = to_rgb(src)
    draw_annotations(img, objects, ann, fonts_dir)
    if preview_path is not None:
        write_preview(img, preview_path, icc)
    if scale != 1.0:  # rebinding drops the full-resolution copy before the encode
        size = (max(1, round(img.width * scale)), max(1, round(img.height * scale)))
        img = img.resize(size, Image.Resampling.LANCZOS)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(
        out_path,
        "JPEG",
        optimize=True,
        progressive=True,
        icc_profile=icc,
        **options,
        **NO_COMMENT,
    )
    return RenderResult(img.width, img.height, encoding)
