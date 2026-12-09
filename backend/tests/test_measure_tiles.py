from __future__ import annotations

import random
from pathlib import Path

import pytest
from PIL import Image

from scripts.measure_tiles import CONFIGS, measure, table


def noisy_gradient(path: Path, width: int = 1100, height: int = 600) -> Path:
    rng = random.Random(7)
    img = Image.linear_gradient("L").resize((width, height)).convert("RGB")
    px = img.load()
    assert px is not None
    for _ in range(4000):  # stars
        x, y = rng.randrange(width), rng.randrange(height)
        px[x, y] = (255, 255, rng.randrange(200, 256))
    img.save(path, "JPEG", quality=95)
    return path


def test_measure_reports_one_setting_and_leaves_the_source_alone(tmp_path: Path) -> None:
    source = noisy_gradient(tmp_path / "field.jpg")
    before = (source.read_bytes(), source.stat().st_mtime_ns)
    out = tmp_path / "out"

    got = measure(source, out, "jpeg", 90)

    assert got.megapixels == pytest.approx(0.66)
    assert (got.fmt, got.quality) == ("jpeg", 90)
    assert got.source_bytes == len(before[0]) and got.set_bytes > 0
    assert got.seconds > 0 and got.peak_rss_mb > 0
    assert got.worst_tile_psnr_db > 30
    assert (source.read_bytes(), source.stat().st_mtime_ns) == before
    assert sorted(p.name for p in tmp_path.iterdir()) == ["field.jpg", "out"]
    crops = sorted(p.name for p in out.glob("*.png"))
    assert crops == ["field-jpeg-90-centre.png", "field-jpeg-90-worst.png"]
    with Image.open(out / crops[0]) as pair:  # the source crop beside the tile
        assert pair.size == (2 * 512, 512)


def test_a_lower_quality_is_smaller_and_further_from_the_source(tmp_path: Path) -> None:
    source = noisy_gradient(tmp_path / "field.jpg")
    high = measure(source, tmp_path / "out", "jpeg", 95)
    low = measure(source, tmp_path / "out", "jpeg", 60)
    assert low.set_bytes < high.set_bytes
    assert low.worst_tile_psnr_db < high.worst_tile_psnr_db


def test_the_table_has_a_row_per_measurement(tmp_path: Path) -> None:
    source = noisy_gradient(tmp_path / "field.jpg")
    got = measure(source, tmp_path / "out", "jpeg", 90)
    lines = table([("field.jpg", got)]).splitlines()
    assert lines[0].startswith("| image | MP | format | quality |")
    assert lines[2].startswith("| field.jpg | 0.7 | jpeg | 90 |")
    assert ("jpeg", 90) in CONFIGS and ("webp", 90) in CONFIGS
