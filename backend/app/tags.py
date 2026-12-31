"""What a photo's telescope and observing site add to its title (#510).

The stored title is the owner's own words. The telescope and the site are two ids on the
photo, and their names are put after the title when a page is served. This module holds that
text and the rule that takes a hand-typed copy of it off the end of a stored title.
"""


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
