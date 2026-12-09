"""Measure tile formats and qualities on real images (#303).

Usage (from backend/):  python -m scripts.measure_tiles --out DIR IMAGE [IMAGE ...]

Cuts each image into a tile pyramid at every setting in ``CONFIGS`` (each in its own process,
so the peak memory reported is that run's own), prints one Markdown table, and writes two
512 px crops per image and setting into DIR as PNGs, the source on the left and the tile on
the right: the tile furthest from the source, the one whose colour is furthest from it (where
chroma subsampling costs most: coloured label text, saturated stars), and the one at the centre. The images are only
read; everything written goes under DIR.
"""

from __future__ import annotations

import json
import math
import resource
import shutil
import subprocess
import sys
import time
from dataclasses import asdict, dataclass
from pathlib import Path

from PIL import Image, ImageChops, ImageStat, features

from app.tiles import TILE_SIZE, cut_tiles, open_for_tiles, read_meta, tile_path

#: (format, quality, JPEG chroma subsampling or None for the encoder's 4:2:0). Lossy WebP is
#: always 4:2:0. The 4:4:4 rows are there for thin coloured label text and leader lines.
CONFIGS: tuple[tuple[str, int, str | None], ...] = (
    ("jpeg", 85, None),
    ("jpeg", 90, None),
    ("jpeg", 90, "4:4:4"),
    ("jpeg", 95, None),
    ("jpeg", 95, "4:4:4"),
    ("webp", 80, None),
    ("webp", 90, None),
)


@dataclass(frozen=True)
class Measurement:
    megapixels: float
    fmt: str
    quality: int
    subsampling: str
    set_bytes: int
    source_bytes: int
    seconds: float
    peak_rss_mb: float
    worst_tile_psnr_db: float
    #: The same over the two colour channels (Cb, Cr) alone: what subsampling costs.
    worst_tile_colour_psnr_db: float


def _db(squares: list[float]) -> float:
    mse = sum(squares) / len(squares)
    return 99.0 if mse == 0 else 10 * math.log10(255 * 255 / mse)


def _psnr(a: Image.Image, b: Image.Image) -> tuple[float, float]:
    """(all of RGB, the colour channels alone) in dB."""
    rgb = ImageStat.Stat(ImageChops.difference(a, b)).rms
    ycc = ImageStat.Stat(ImageChops.difference(a.convert("YCbCr"), b.convert("YCbCr"))).rms
    return _db([v * v for v in rgb]), _db([v * v for v in ycc[1:]])


def _pair(source: Image.Image, tile: Image.Image, dest: Path) -> None:
    pair = Image.new("RGB", (2 * TILE_SIZE, TILE_SIZE))
    pair.paste(source, (0, 0))
    pair.paste(tile, (TILE_SIZE, 0))
    pair.save(dest, "PNG")


def measure(image: Path, out: Path, fmt: str, quality: int, subsampling: str | None) -> Measurement:
    out.mkdir(parents=True, exist_ok=True)
    name = f"{image.stem}-{fmt}-{quality}"
    if subsampling:
        name += "-" + subsampling.replace(":", "")
    set_dir = out / name
    started = time.perf_counter()  # decoding counts: the worker holds its lock across both
    img, icc = open_for_tiles(image)
    meta = cut_tiles(
        img,
        set_dir,
        "measurement",
        icc=icc,
        fmt=fmt,
        quality=quality,
        subsampling=subsampling or "4:2:0",
    )
    seconds = time.perf_counter() - started
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024  # Linux reports KiB
    set_bytes = sum(p.stat().st_size for p in set_dir.rglob("*") if p.is_file())

    def compare(col: int, row: int) -> tuple[tuple[float, float], Image.Image, Image.Image]:
        left, top = col * TILE_SIZE, row * TILE_SIZE
        box = (left, top, min(left + TILE_SIZE, img.width), min(top + TILE_SIZE, img.height))
        source = img.crop(box)
        path = tile_path(set_dir, meta, 0, col, row)
        assert path is not None
        with Image.open(path) as opened:
            tile = opened.convert("RGB")
        return _psnr(source, tile), source, tile

    cols, rows = math.ceil(img.width / TILE_SIZE), math.ceil(img.height / TILE_SIZE)
    scores = {(c, r): compare(c, r)[0] for r in range(rows) for c in range(cols)}
    worst = min(scores, key=lambda at: scores[at][0])
    colour = min(scores, key=lambda at: scores[at][1])
    crops = (("worst", worst), ("colour", colour), ("centre", (cols // 2, rows // 2)))
    for label, (col, row) in crops:
        _, source, tile = compare(col, row)
        _pair(source, tile, out / f"{name}-{label}.png")
    assert read_meta(set_dir) == meta
    shutil.rmtree(set_dir)  # the numbers and the crops are the result; the tiles are not kept
    return Measurement(
        megapixels=img.width * img.height / 1e6,
        fmt=fmt,
        quality=quality,
        subsampling=subsampling or "4:2:0",
        set_bytes=set_bytes,
        source_bytes=image.stat().st_size,
        seconds=seconds,
        peak_rss_mb=peak,
        worst_tile_psnr_db=scores[worst][0],
        worst_tile_colour_psnr_db=scores[colour][1],
    )


def table(rows: list[tuple[str, Measurement]]) -> str:
    lines = [
        (
            "| image | MP | format | quality | colour | tiles MB | of source | decode + cut s "
            "| peak MB | worst tile PSNR dB | worst colour PSNR dB |"
        ),
        "| --- | ---: | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for name, m in rows:
        lines.append(
            f"| {name} | {m.megapixels:.1f} | {m.fmt} | {m.quality} | {m.subsampling} "
            f"| {m.set_bytes / 1e6:.1f} "
            f"| {100 * m.set_bytes / m.source_bytes:.0f} % | {m.seconds:.1f} "
            f"| {m.peak_rss_mb:.0f} | {m.worst_tile_psnr_db:.1f} "
            f"| {m.worst_tile_colour_psnr_db:.1f} |"
        )
    return "\n".join(lines)


def main(argv: list[str]) -> int:
    if "--one" in argv:  # the child: one image, one setting, the result as JSON on stdout
        one = argv[argv.index("--one") + 1 :][:5]
        got = measure(Path(one[0]), Path(one[3]), one[1], int(one[2]), one[4] or None)
        print(json.dumps(asdict(got)))
        return 0
    if "--out" not in argv or len(argv) < 3:
        print(__doc__, file=sys.stderr)
        return 2
    at = argv.index("--out")
    out = Path(argv[at + 1])
    images = [Path(a) for a in argv[:at] + argv[at + 2 :]]
    rows: list[tuple[str, Measurement]] = []
    for image in images:
        for fmt, quality, subsampling in CONFIGS:
            if fmt == "webp" and not features.check("webp"):
                print("note: this Pillow has no WebP; skipping it", file=sys.stderr)
                continue
            done = subprocess.run(
                [sys.executable, "-m", "scripts.measure_tiles", "--one"]
                + [str(image), fmt, str(quality), str(out), subsampling or ""],
                capture_output=True,
                text=True,
                check=False,
            )
            if done.returncode != 0:
                print(
                    f"error: {image.name} {fmt} {quality} failed with status {done.returncode}"
                    f" (negative is a signal: -9 when out of memory):\n{done.stderr}",
                    file=sys.stderr,
                )
                return 1
            rows.append((image.name, Measurement(**json.loads(done.stdout))))
            print(f"measured {image.name} {fmt} {quality}", file=sys.stderr)
    print(table(rows))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
