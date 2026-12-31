"""What a photo's telescope and observing site add to its title (#510).

The stored title is the owner's own words. The telescope and the site are two ids on the
photo, and their names are put after the title when a page is served. This module holds that
text and the rule that takes a hand-typed copy of it off the end of a stored title.

It is also the one place that decides what a visitor may have of them (part 3): every public
route, page, address and search asks ``public_tags`` or ``named_ids`` and never reads the
config's telescopes or sites itself. Each of the owner's switches is read here and nowhere
else.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .config import Settings

#: The decimals of a coordinate a visitor gets: about a metre, and never more than was typed.
COORDINATE_DECIMALS = 5


@dataclass(frozen=True)
class PublicEquipment:
    name: str
    #: The owner's words about it; None when there are none.
    description: str | None


@dataclass(frozen=True)
class PublicSite:
    name: str
    #: Both None unless the owner ticked this site's coordinates.
    latitude: float | None
    longitude: float | None


@dataclass(frozen=True)
class PublicTags:
    """What a visitor may have of one photo's telescope and site."""

    equipment: PublicEquipment | None
    site: PublicSite | None
    #: The words put after the title and into the address, without the brackets: "Telescope @
    #: Site", one of them, or empty. Only ever built from the two fields above.
    tail: str


NO_TAGS = PublicTags(None, None, "")


def coordinate(value: float) -> float:
    return round(value, COORDINATE_DECIMALS)


def public_tags(settings: Settings, equipment_id: str | None, site_id: str | None) -> PublicTags:
    """A photo's telescope while ``public_show_equipment`` is on, its site while
    ``public_show_sites`` is on, the site's position only when that site is ticked, and the
    title's tail only while ``public_title_tags`` is on, from the parts that are shown. An id
    the config does not hold is no telescope and no site."""
    equipment: PublicEquipment | None = None
    site: PublicSite | None = None
    if settings.public_show_equipment and equipment_id is not None:
        for e in settings.equipment:
            if e.id == equipment_id:
                equipment = PublicEquipment(e.name, e.description.strip() or None)
                break
    if settings.public_show_sites and site_id is not None:
        for s in settings.observer_sites:
            if s.id == site_id:
                shown = s.public_coordinates
                site = PublicSite(
                    s.name,
                    coordinate(s.latitude) if shown else None,
                    coordinate(s.longitude) if shown else None,
                )
                break
    if equipment is None and site is None:
        return NO_TAGS
    names = [part.name for part in (equipment, site) if part is not None]
    return PublicTags(equipment, site, " @ ".join(names) if settings.public_title_tags else "")


def public_title(title: str, tags: PublicTags) -> str:
    """The title a visitor reads: the owner's words, then the tail in brackets."""
    return f"{title} ({tags.tail})" if tags.tail else title


def named_ids(settings: Settings, q: str, *, public: bool) -> tuple[frozenset[str], frozenset[str]]:
    """The telescopes and the sites whose name ``q`` is part of, as the search folds both.
    Names only: descriptions and coordinates are never searched. For a visitor (``public``)
    a kind whose switch is off has no names at all, so a search cannot be used to find out
    what a hidden one is called."""
    from .db import fold  # db imports this module

    needle = fold(q)
    if not needle:
        return frozenset(), frozenset()
    telescopes = not public or settings.public_show_equipment
    sites = not public or settings.public_show_sites
    return (
        frozenset(e.id for e in settings.equipment if telescopes and needle in fold(e.name)),
        frozenset(s.id for s in settings.observer_sites if sites and needle in fold(s.name)),
    )


def suffix(telescope: str | None, site: str | None) -> str:
    """The text after a title: `` (Telescope @ Site)``, with one of them `` (Telescope)`` or
    `` (Site)``, and nothing with neither. The leading space is part of it."""
    parts = [name for name in (telescope, site) if name]
    return f" ({' @ '.join(parts)})" if parts else ""


def trimmed(title: str, telescope: str | None, site: str | None) -> str:
    """``title`` without that text at its end, for the owner who typed it by hand before the
    photo carried a telescope and a site. Exact: trailing spaces aside, the title must end
    with the one form that fits this photo, in the config's own capitals and spacing. A title
    that would be left empty, and any other title, comes back as it was given."""
    tail = suffix(telescope, site)
    if not tail:
        return title
    words = title.rstrip()
    if not words.endswith(tail):
        return title
    rest = words[: -len(tail)].rstrip()
    return rest if rest else title
