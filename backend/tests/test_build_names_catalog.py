from __future__ import annotations

from pathlib import Path

import pytest

from app.catalog import enrich_names
from scripts.build_names_catalog import KIND_BY_TYPE, build, check_overrides


def row(name: str, type_: str, **extra: str) -> dict[str, str]:
    base = {
        "Name": name,
        "Type": type_,
        "M": "",
        "NGC": "",
        "IC": "",
        "Identifiers": "",
        "Common names": "",
    }
    base.update(extra)
    return base


def test_build_maps_openngc_types_to_kinds_and_keeps_aliases() -> None:
    rows = [
        row("NGC1976", "HII", M="042", **{"Common names": "Orion Nebula"}),
        row("NGC0224", "G", M="031"),
        row("NGC1912", "OCl", M="038"),
        row("NGC2239", "Dup", NGC="2244"),  # OpenNGC duplicate: takes its target's kind
        row("NGC2244", "OCl", Identifiers="C 050"),
        row("NGC2017", "*Ass"),  # a star association: no kind entry, so the API says "other"
        row("B033", "DrkN", **{"Common names": "Horsehead Nebula"}),
    ]
    groups, kinds = build(rows)
    assert ["NGC 1976", "M 42", "Orion Nebula"] in groups
    assert kinds == {
        "NGC 1976": "nebula",
        "NGC 224": "galaxy",
        "NGC 1912": "cluster",
        "NGC 2239": "cluster",
        "NGC 2244": "cluster",
        "B 33": "nebula",
    }


def test_kind_table_covers_the_spec_buckets() -> None:
    assert {t for t, k in KIND_BY_TYPE.items() if k == "galaxy"} == {
        "G",
        "GPair",
        "GTrpl",
        "GGroup",
    }
    assert {t for t, k in KIND_BY_TYPE.items() if k == "nebula"} == {
        "Neb",
        "EmN",
        "RfN",
        "HII",
        "PN",
        "SNR",
        "DrkN",
        "Cl+N",
    }
    assert {t for t, k in KIND_BY_TYPE.items() if k == "cluster"} == {"OCl", "GCl"}
    for other in ("*", "**", "*Ass", "Nova", "NonEx", "Dup", "Other"):
        assert other not in KIND_BY_TYPE


def test_build_drops_a_lowercase_leading_article_from_common_names() -> None:
    # OpenNGC writes a few common names with a lowercase "the", which read oddly on a label (#147).
    rows = [
        row("NGC1977", "Neb", **{"Common names": "the Running Man Nebula"}),
        row("NGC6357", "Cl+N", **{"Common names": "the War and Peace Nebula,Lobster Nebula"}),
        row("NGC7000", "HII", **{"Common names": "North America Nebula,Theta Nebula"}),
        row("NGC1999", "RfN", **{"Common names": "the Keyhole,Keyhole"}),  # both forms: one name
    ]
    groups, _ = build(rows)
    assert ["NGC 1977", "Running Man Nebula"] in groups
    assert ["NGC 6357", "War and Peace Nebula", "Lobster Nebula"] in groups
    # "The…" at the start of a word stays.
    assert ["NGC 7000", "North America Nebula", "Theta Nebula"] in groups
    assert ["NGC 1999", "Keyhole"] in groups


def test_build_capitalises_omega_nebula_and_leaves_bayer_letters_alone() -> None:
    # OpenNGC writes M 17's common name as "omega Nebula" (#152). A lowercase first word is
    # otherwise a Bayer letter before its constellation, which is right as it is.
    rows = [
        row("NGC6618", "Cl+N", M="017", **{"Common names": "Swan Nebula,omega Nebula"}),
        row("NGC3372", "HII", **{"Common names": "eta Car Nebula"}),
        row("NGC4755", "OCl", **{"Common names": "kappa Crucis Cluster,Jewel Box"}),
    ]
    groups, _ = build(rows)
    assert ["NGC 6618", "M 17", "Swan Nebula", "Omega Nebula"] in groups
    assert ["NGC 3372", "eta Car Nebula"] in groups
    assert ["NGC 4755", "kappa Crucis Cluster", "Jewel Box"] in groups


def test_m102_is_ngc_5866_and_not_a_second_name_of_m101() -> None:
    # OpenNGC lists M102 as a duplicate of M 101; the app reads it as NGC 5866 (#302).
    rows = [
        row("NGC5457", "G", M="101"),
        row("NGC5866", "G"),
        row("M102", "Dup", M="101"),
    ]
    groups, _ = build(rows)
    assert ["NGC 5866", "M 102"] in groups
    assert ["NGC 5457", "M 101"] in groups
    assert not any("M 102" in g and "M 101" in g for g in groups)


def test_the_shipped_table_enriches_ngc_5866_with_m102() -> None:
    assert "M 102" in enrich_names(["NGC 5866"])
    assert "M 101" not in enrich_names(["M 102"])
    assert "M 102" not in enrich_names(["NGC 5457"])


def test_an_override_whose_openngc_row_is_gone_fails_the_build() -> None:
    """Without this a renamed upstream row would quietly drop M 102 or bring the duplicate back."""
    check_overrides([{"Name": "M102"}, {"Name": "NGC5866"}])
    with pytest.raises(ValueError, match="NGC5866"):
        check_overrides([{"Name": "M102"}])
    with pytest.raises(ValueError, match="M102"):
        check_overrides([{"Name": "NGC5866"}])


def test_a_failed_openngc_download_is_one_plain_line(capsys: pytest.CaptureFixture[str]) -> None:
    from scripts.build_names_catalog import load_rows
    from scripts.build_objects_catalog import FetchError, run

    def down(url: str) -> str:
        raise TimeoutError("timed out")

    with pytest.raises(FetchError) as caught:
        load_rows(None, down)
    message = str(caught.value)
    assert "NGC.csv from OpenNGC" in message and "timed out" in message
    assert "--from DIR" in message

    def main(argv: list[str]) -> int:
        load_rows(None, down)
        return 0

    assert run(main, []) == 1
    err = capsys.readouterr().err
    assert err.startswith("error: could not download NGC.csv") and "Traceback" not in err
    assert err.count("\n") == 1


def test_downloaded_rows_are_parsed_like_local_ones(tmp_path: Path) -> None:
    from scripts.build_names_catalog import FILES, RAW, load_rows

    text = {"NGC.csv": "Name;Type\nNGC0001;G\n", "addendum.csv": "Name;Type\nMel022;OCl\n"}
    for name in FILES:
        (tmp_path / name).write_text(text[name], encoding="utf-8")

    assert load_rows(None, lambda url: text[url.removeprefix(RAW)]) == load_rows(tmp_path)
    assert [r["Name"] for r in load_rows(tmp_path)] == ["NGC0001", "Mel022"]
