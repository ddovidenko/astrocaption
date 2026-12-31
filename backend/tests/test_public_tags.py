"""What a photo's telescope and site give a visitor, switch by switch (#510, part 3)."""

from dataclasses import replace
from itertools import product
from pathlib import Path

import pytest

from app.config import Equipment, ObserverSite, Settings
from app.tags import NO_TAGS, coordinate, named_ids, public_tags, public_title
from tests.conftest import make_settings

S30 = Equipment("s30", "Seestar S30", "ZWO, alt-az")
BARE = Equipment("bare", "Dobson", "")
PARK = ObserverSite("cherry-springs", "Cherry Springs Park, PA", 41.662849, -77.82, None)


def _settings(tmp_path: Path, *, eq: bool, sites: bool, title: bool, ticked: bool) -> Settings:
    return make_settings(
        tmp_path,
        equipment=(S30, BARE),
        observer_sites=(replace(PARK, public_coordinates=ticked),),
        public_show_equipment=eq,
        public_show_sites=sites,
        public_title_tags=title,
    )


@pytest.mark.parametrize(("eq", "sites", "title", "ticked"), list(product([False, True], repeat=4)))
def test_every_switch_combination(
    tmp_path: Path, eq: bool, sites: bool, title: bool, ticked: bool
) -> None:
    tags = public_tags(
        _settings(tmp_path, eq=eq, sites=sites, title=title, ticked=ticked),
        "s30",
        "cherry-springs",
    )
    assert (tags.equipment is not None) == eq
    assert (tags.site is not None) == sites
    if tags.equipment:
        assert (tags.equipment.name, tags.equipment.description) == ("Seestar S30", "ZWO, alt-az")
    if tags.site:
        assert tags.site.name == "Cherry Springs Park, PA"
        assert (tags.site.latitude, tags.site.longitude) == (
            (41.66285, -77.82) if ticked else (None, None)
        )
    parts = [n for n, on in (("Seestar S30", eq), ("Cherry Springs Park, PA", sites)) if on]
    assert tags.tail == (" @ ".join(parts) if title else "")


def test_one_tag_an_unknown_id_and_no_description(tmp_path: Path) -> None:
    on = _settings(tmp_path, eq=True, sites=True, title=True, ticked=True)
    only_scope = public_tags(on, "s30", None)
    assert only_scope.site is None and only_scope.tail == "Seestar S30"
    only_site = public_tags(on, None, "cherry-springs")
    assert only_site.equipment is None and only_site.tail == "Cherry Springs Park, PA"
    assert public_tags(on, "gone", "nowhere") == NO_TAGS
    assert public_tags(on, None, None) == NO_TAGS
    bare = public_tags(on, "bare", None)
    assert bare.equipment is not None and bare.equipment.description is None


def test_public_title() -> None:
    assert public_title("M 31", NO_TAGS) == "M 31"
    assert public_title("M 31", replace(NO_TAGS, tail="Seestar S30")) == "M 31 (Seestar S30)"


def test_coordinate_keeps_five_decimals() -> None:
    assert coordinate(41.662849) == 41.66285
    assert coordinate(41.5) == 41.5
    assert coordinate(-77.123456789) == -77.12346


def test_public_search_names_follow_the_switches(tmp_path: Path) -> None:
    off = _settings(tmp_path, eq=False, sites=False, title=True, ticked=True)
    assert named_ids(off, "seestar", public=True) == (frozenset(), frozenset())
    assert named_ids(off, "cherry", public=True) == (frozenset(), frozenset())
    assert named_ids(off, "seestar", public=False) == (frozenset({"s30"}), frozenset())
    on = _settings(tmp_path, eq=True, sites=True, title=False, ticked=False)
    assert named_ids(on, "SEE star", public=True) == (frozenset({"s30"}), frozenset())
    assert named_ids(on, "cherry", public=True) == (frozenset(), frozenset({"cherry-springs"}))
    assert named_ids(on, "alt-az", public=True) == (frozenset(), frozenset())
    assert named_ids(on, "", public=True) == (frozenset(), frozenset())
