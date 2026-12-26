from __future__ import annotations

import shutil
from pathlib import Path
from typing import Any

import pytest
from PIL import Image, features

from app.config import Settings
from app.tiles import (
    JPEG_MAX_SIDE,
    PLAIN_DOWNLOAD,
    TileSetMeta,
    clear_partial_sets,
    cut_tiles,
    level_sizes,
    open_for_tiles,
    plain_is_current,
    plain_source,
    read_meta,
    remove_plain_sets,
    tile_path,
    tiles_dir,
)


def red(img: Image.Image, xy: tuple[int, int]) -> int:
    px = img.getpixel(xy)
    assert isinstance(px, tuple)
    return int(px[0])


def test_level_sizes_halve_up_to_one_tile() -> None:
    assert level_sizes(2049, 1025) == [(2049, 1025), (1025, 513), (513, 257), (257, 129)]
    assert level_sizes(300, 200) == [(300, 200)]
    assert level_sizes(512, 512) == [(512, 512)]
    assert level_sizes(20000, 300)[-1] == (313, 5)
    assert level_sizes(1, 1) == [(1, 1)]


def test_cut_writes_every_tile_and_meta(tmp_path: Path) -> None:
    dest = tmp_path / "annotated"
    meta = cut_tiles(Image.new("RGB", (1100, 600), "navy"), dest, "2026-12-08T00:00:00Z")
    assert meta == TileSetMeta(1100, 600, 512, 3, "jpeg", "2026-12-08T00:00:00Z")
    assert read_meta(dest) == meta
    names = sorted(p.relative_to(dest).as_posix() for p in dest.rglob("*.jpg"))
    assert names == [
        "0/0_0.jpg",
        "0/0_1.jpg",
        "0/1_0.jpg",
        "0/1_1.jpg",
        "0/2_0.jpg",
        "0/2_1.jpg",
        "1/0_0.jpg",
        "1/1_0.jpg",
        "2/0_0.jpg",
    ]
    with Image.open(dest / "0/2_1.jpg") as edge:
        assert edge.size == (1100 - 1024, 600 - 512)  # edge tiles are smaller, never empty
    with Image.open(dest / "0/0_0.jpg") as full:
        assert full.size == (512, 512)
    with Image.open(dest / "2/0_0.jpg") as top:
        assert top.size == (275, 150)


def test_tiles_show_the_part_of_the_picture_they_cover(tmp_path: Path) -> None:
    img = Image.new("RGB", (1024, 512), "black")
    img.paste((255, 255, 255), (512, 0, 1024, 512))
    cut_tiles(img, tmp_path / "s", "x")
    with (
        Image.open(tmp_path / "s/0/0_0.jpg") as left,
        Image.open(tmp_path / "s/0/1_0.jpg") as right,
    ):
        assert red(left, (256, 256)) < 10 and red(right, (256, 256)) > 245
    with Image.open(tmp_path / "s/1/0_0.jpg") as half:  # the halved level keeps the layout
        assert red(half, (100, 100)) < 10 and red(half, (400, 100)) > 245


def test_a_long_strip_and_a_one_pixel_remainder_make_whole_pyramids(tmp_path: Path) -> None:
    strip = cut_tiles(Image.new("RGB", (5000, 3)), tmp_path / "strip", "x")
    assert strip.levels == 5
    with Image.open(tmp_path / "strip/4/0_0.jpg") as top:
        assert top.size == (313, 1)
    cut_tiles(Image.new("RGB", (513, 513)), tmp_path / "rem", "x")
    with Image.open(tmp_path / "rem/0/1_1.jpg") as corner:
        assert corner.size == (1, 1)


def test_tile_path_refuses_anything_outside_the_pyramid(tmp_path: Path) -> None:
    meta = cut_tiles(Image.new("RGB", (1100, 600)), tmp_path / "s", "x")
    assert tile_path(tmp_path / "s", meta, 0, 2, 1) == tmp_path / "s/0/2_1.jpg"
    assert tile_path(tmp_path / "s", meta, 2, 0, 0) == tmp_path / "s/2/0_0.jpg"
    for level, col, row in [
        (3, 0, 0),
        (-1, 0, 0),
        (0, 3, 0),
        (0, 0, 2),
        (0, -1, 0),
        (0, 0, -1),
        (1, 2, 0),
        (10**9, 0, 0),
    ]:
        assert tile_path(tmp_path / "s", meta, level, col, row) is None


def test_a_new_cut_replaces_the_old_set_whole(tmp_path: Path) -> None:
    cut_tiles(Image.new("RGB", (1100, 600)), tmp_path / "s", "old")
    new = cut_tiles(Image.new("RGB", (600, 400)), tmp_path / "s", "new")
    assert read_meta(tmp_path / "s") == new
    assert not (tmp_path / "s/0/2_1.jpg").exists()  # nothing of the larger old set survives
    assert [p.name for p in tmp_path.iterdir()] == ["s"]


def test_a_failed_cut_leaves_the_old_set_whole(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old = cut_tiles(Image.new("RGB", (600, 600)), tmp_path / "s", "old")
    real_save = Image.Image.save
    saved = 0

    def full_disk(self: Image.Image, *args: object, **kwargs: object) -> None:
        nonlocal saved
        saved += 1
        if saved == 3:
            raise OSError(28, "No space left on device")
        real_save(self, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(Image.Image, "save", full_disk)
    with pytest.raises(OSError):
        cut_tiles(Image.new("RGB", (1100, 600)), tmp_path / "s", "new")
    assert read_meta(tmp_path / "s") == old
    assert [p.name for p in tmp_path.iterdir()] == ["s"]  # no temporary directory left


def test_a_set_without_meta_reads_as_absent_and_partials_are_cleared(settings: Settings) -> None:
    set_dir = tiles_dir(settings, "img-1", "annotated")
    assert set_dir == settings.data_dir / "renders" / "img-1" / "tiles" / "annotated"
    (set_dir / "0").mkdir(parents=True)
    (set_dir / "0" / "0_0.jpg").write_bytes(b"x")
    assert read_meta(set_dir) is None
    (set_dir / "meta.json").write_text("{not json", encoding="utf-8")
    assert read_meta(set_dir) is None
    (set_dir / "meta.json").write_text('{"width": 10}', encoding="utf-8")
    assert read_meta(set_dir) is None

    leftover = set_dir.parent / ".annotated-abc123"
    (leftover / "0").mkdir(parents=True)
    assert clear_partial_sets(settings) == 1
    assert not leftover.exists() and set_dir.exists()
    assert clear_partial_sets(settings) == 0


def test_webp_tiles_when_the_build_has_webp(tmp_path: Path) -> None:
    if not features.check("webp"):
        pytest.skip("Pillow built without WebP")
    meta = cut_tiles(Image.new("RGB", (600, 400)), tmp_path / "s", "x", fmt="webp", quality=85)
    assert meta.format == "webp" and (tmp_path / "s/0/1_0.webp").is_file()
    assert tile_path(tmp_path / "s", meta, 0, 1, 0) == tmp_path / "s/0/1_0.webp"


def test_open_for_tiles_gives_rgb_and_the_colour_profile(tmp_path: Path) -> None:
    from PIL import ImageCms

    from app.tiles import open_for_tiles

    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    Image.new("RGB", (40, 30), "navy").save(tmp_path / "rgb.jpg", icc_profile=profile)
    Image.new("L", (40, 30), 128).save(tmp_path / "grey.jpg")

    img, icc = open_for_tiles(tmp_path / "rgb.jpg")
    assert (img.mode, img.size, icc) == ("RGB", (40, 30), profile)
    img.crop((0, 0, 10, 10)).load()  # still readable after the file was closed

    grey, none = open_for_tiles(tmp_path / "grey.jpg")
    assert (grey.mode, grey.size, none) == ("RGB", (40, 30), None)


# -- from the final review ---------------------------------------------------------------


def test_jpeg_tiles_can_keep_full_colour_resolution(tmp_path: Path) -> None:
    from PIL import JpegImagePlugin

    img = Image.new("RGB", (600, 400), "navy")
    cut_tiles(img, tmp_path / "full", "x")
    cut_tiles(img, tmp_path / "half", "x", subsampling="4:2:0")
    with (
        Image.open(tmp_path / "half/0/0_0.jpg") as half,
        Image.open(tmp_path / "full/0/0_0.jpg") as full,
    ):
        # Full colour resolution is the default (the owner's choice from the measurement,
        # 2026-12-08): thin coloured label text stays sharp at 100 %.
        assert JpegImagePlugin.get_sampling(full) == 0  # 4:4:4
        assert JpegImagePlugin.get_sampling(half) == 2  # 4:2:0


def test_a_damaged_meta_names_its_image_and_never_raises(
    settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    set_dir = tiles_dir(settings, "img-7", "annotated")
    set_dir.mkdir(parents=True)
    good = '"height": 10, "tile_size": 512, "levels": 1, "format": "jpeg", "source": "x"}'
    for width in ("Infinity", "1e999", "null", '"wide"', "[]"):
        (set_dir / "meta.json").write_text('{"width": ' + width + ", " + good, encoding="utf-8")
        caplog.clear()
        assert read_meta(set_dir) is None, width
        assert "img-7" in caplog.text, width
        assert str(settings.data_dir) not in caplog.text, width


def test_clearing_counts_only_what_went_and_says_what_stayed(
    settings: Settings, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    leftover = tiles_dir(settings, "img-1", "annotated").parent / ".annotated-stuck"
    leftover.mkdir(parents=True)

    def cannot_remove(path: Path, **kwargs: Any) -> None:
        inner = str(path / "0" / "0_0.jpg")  # as rmtree reports it: full paths, in the error too
        kwargs["onexc"](None, inner, PermissionError(13, "Permission denied", inner))
        kwargs["onexc"](None, str(path), OSError(39, "Directory not empty", str(path)))

    monkeypatch.setattr(shutil, "rmtree", cannot_remove)
    assert clear_partial_sets(settings) == 0
    assert leftover.exists() and "could not remove" in caplog.text
    lines = [r.getMessage() for r in caplog.records]
    assert lines == [
        "tiles: could not remove img-1/tiles/.annotated-stuck/0/0_0.jpg: Permission denied",
        "tiles: could not remove img-1/tiles/.annotated-stuck: Directory not empty",
    ]
    assert str(settings.data_dir) not in caplog.text  # the image and the reason, no server path


def test_when_the_new_set_cannot_be_moved_in_the_old_one_is_put_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old = cut_tiles(Image.new("RGB", (600, 600)), tmp_path / "s", "old")
    real = Path.rename

    def no_room(self: Path, target: Path) -> Path:
        if self.name.startswith(".s-") and not self.name.endswith("-old"):
            raise OSError(28, "No space left on device")
        return real(self, target)

    monkeypatch.setattr(Path, "rename", no_room)
    with pytest.raises(OSError):
        cut_tiles(Image.new("RGB", (1100, 600)), tmp_path / "s", "new")
    assert read_meta(tmp_path / "s") == old
    assert (tmp_path / "s/0/1_1.jpg").is_file()
    assert [p.name for p in tmp_path.iterdir()] == ["s"]


def test_when_the_old_set_cannot_be_put_back_it_is_not_thrown_away(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cut_tiles(Image.new("RGB", (600, 600)), tmp_path / "s", "old")
    real = Path.rename

    def stuck(self: Path, target: Path) -> Path:
        if self.name.startswith(".s-") and Path(target).name == "s":
            raise OSError(5, "Input/output error")  # neither the new set nor the old one moves in
        return real(self, target)

    monkeypatch.setattr(Path, "rename", stuck)
    with pytest.raises(OSError):
        cut_tiles(Image.new("RGB", (1100, 600)), tmp_path / "s", "new")
    kept = [p for p in tmp_path.iterdir() if p.name.endswith("-old")]
    assert len(kept) == 1 and (kept[0] / "meta.json").is_file()  # for the next start to clear


def _record(image_id: str) -> Any:
    from app.models import ImageRecord

    return ImageRecord(
        id=image_id,
        created_at="2026-09-01T00:00:00Z",
        updated_at="2026-09-01T00:00:00Z",
        title=image_id,
        original_name="x.jpg",
        original_path=f"uploads/{image_id}/original.jpg",
        preview_path=f"uploads/{image_id}/preview.jpg",
        thumb_path=f"uploads/{image_id}/thumb.jpg",
        width=600,
        height=400,
    )


def test_a_plain_set_is_current_until_the_encoding_changes(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    rec = _record("img")
    assert plain_is_current(settings, rec) is False
    picture = Image.new("RGB", (600, 400))
    set_dir = tiles_dir(settings, "img", "plain")
    # As a release before the unlabelled download cut it (#437): tiles alone are not whole.
    cut_tiles(picture, set_dir, plain_source(settings))
    assert plain_is_current(settings, rec) is False
    cut_tiles(
        picture,
        set_dir,
        plain_source(settings),
        also=lambda tmp: picture.save(tmp / PLAIN_DOWNLOAD, "JPEG"),
    )
    assert plain_is_current(settings, rec) is True
    assert not list(set_dir.parent.glob(".*"))  # swapped in whole, nothing left beside it
    monkeypatch.setattr("app.tiles.TILE_QUALITY", 80)
    assert plain_is_current(settings, rec) is False


def test_a_picture_too_long_for_a_jpeg_keeps_its_unlabelled_zoom_without_a_download(
    settings: Settings, tmp_path: Path
) -> None:
    from app.public_files import save_plain_download

    upload = tmp_path / "panorama.png"
    Image.new("RGB", (JPEG_MAX_SIDE + 100, 4)).save(upload)
    picture, icc = open_for_tiles(upload)
    set_dir = tiles_dir(settings, "img", "plain")
    wrote: list[bool] = []
    cut_tiles(
        picture,
        set_dir,
        plain_source(settings),
        also=lambda tmp: wrote.append(save_plain_download(picture, tmp, upload, icc=icc)),
    )
    assert wrote == [False] and not (set_dir / PLAIN_DOWNLOAD).exists()
    assert plain_is_current(settings, _record("img")) is True


def test_the_unlabelled_download_of_an_upload_that_is_no_jpeg_has_full_colour_resolution(
    tmp_path: Path,
) -> None:
    from PIL import JpegImagePlugin

    from app.public_files import save_plain_download

    upload = tmp_path / "photo.png"
    Image.new("RGB", (64, 48), "orange").save(upload)
    picture, icc = open_for_tiles(upload)
    assert save_plain_download(picture, tmp_path, upload, icc=icc) is True
    with Image.open(tmp_path / PLAIN_DOWNLOAD) as saved:
        assert saved.size == (64, 48)
        assert JpegImagePlugin.get_sampling(saved) == 0  # 4:4:4


def test_removing_the_plain_sets_leaves_the_annotated_ones(settings: Settings) -> None:
    img = Image.new("RGB", (600, 400))
    for image_id in ("a", "b"):
        cut_tiles(img, tiles_dir(settings, image_id, "plain"), plain_source(settings))
        cut_tiles(img, tiles_dir(settings, image_id, "annotated"), "export")
    cut_tiles(img, tiles_dir(settings, "c", "annotated"), "export")
    assert remove_plain_sets(settings) == 2
    for image_id in ("a", "b", "c"):
        assert not tiles_dir(settings, image_id, "plain").exists()
        assert read_meta(tiles_dir(settings, image_id, "annotated")) is not None
    assert remove_plain_sets(settings) == 0


def test_a_sixteen_bit_original_is_scaled_like_its_preview_not_clipped_to_white(
    tmp_path: Path,
) -> None:
    """The unlabelled set is cut from whatever the owner uploaded; a plain convert() would turn
    every value above 255 white, and the preview and the export do not do that."""
    path = tmp_path / "mono.png"
    Image.new("I;16", (600, 400), 30000).save(path)
    img, _ = open_for_tiles(path)
    assert img.mode == "RGB" and img.size == (600, 400)
    from app.storage import to_rgb

    with Image.open(path) as src:
        assert img.getpixel((300, 200)) == to_rgb(src).getpixel((300, 200)) != (255, 255, 255)


def test_a_removal_that_cannot_finish_leaves_nothing_that_reads_as_a_set(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Tiles gone and meta.json left would look whole for ever: never re-cut, served with
    holes. The set is moved aside before it is deleted, so it is a set or it is not."""
    plain = tiles_dir(settings, "img", "plain")
    cut_tiles(Image.new("RGB", (600, 400)), plain, plain_source(settings))
    with monkeypatch.context() as stuck:
        stuck.setattr("app.tiles.shutil.rmtree", lambda *a, **k: None)
        assert remove_plain_sets(settings) == 1
    assert read_meta(plain) is None and not plain.exists()
    assert plain_is_current(settings, _record("img")) is False
    assert clear_partial_sets(settings) == 1  # what the stuck delete left, gone at the next start
    assert list(plain.parent.iterdir()) == []
