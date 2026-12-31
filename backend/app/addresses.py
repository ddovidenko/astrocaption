"""A photo's readable address (#449, SPEC § 5.5): ``/gallery/{slug}-{short id}``.

The words are for reading and the short id finds the photo, so a rename changes the address
without breaking the old one: any address that still carries the id leads to the photo, and
the page route sends it on to the current one. Nothing is stored. This module is the one
place the rule lives: the API hands each photo's address to the app, which never builds one.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Sequence
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .db import Database

#: The longest slug. A title may be 200 characters; an address that long is not read.
MAX_SLUG = 80
#: The most of it the telescope and site may take (#510).
MAX_TAIL_SLUG = 40
#: The fewest hex digits of an image id an address carries, and the step it grows by.
SHORT = 8
SHORT_STEP = 4

_NOT_SLUG = re.compile(r"[^a-z0-9]+")
_WHOLE_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_HEX = re.compile(r"[0-9a-f]+")


def slugify(title: str, limit: int = MAX_SLUG) -> str:
    """``title`` as the words of an address: accents dropped, lower case, every run of
    anything but ``a-z0-9`` one hyphen, at most ``limit`` characters, cut at a hyphen
    where there is one. Empty for a title with no ASCII letter or digit."""
    plain = "".join(
        ch for ch in unicodedata.normalize("NFKD", title) if not unicodedata.combining(ch)
    )
    slug = _NOT_SLUG.sub("-", plain.lower()).strip("-")
    if len(slug) <= limit:
        return slug
    head = slug[:limit]
    if slug[limit] != "-" and "-" in head:
        head = head[: head.rindex("-")]  # the cut fell inside a word: drop the piece of it
    return head.strip("-")


def slug_of_parts(title: str, tail: str = "") -> str:
    """The words of an address for a title and what follows it there (#510: the telescope
    and the site a visitor may read). The tail is kept, up to ``MAX_TAIL_SLUG``, and it is
    the title's words that give way when the two would pass ``MAX_SLUG``: the tail is the
    same on many photos and short, the title is what a long address has too much of. With
    no tail, or one an address can carry nothing of, this is ``slugify(title)``."""
    end = slugify(tail, MAX_TAIL_SLUG) if tail else ""
    if not end:
        return slugify(title)
    start = slugify(title, MAX_SLUG - len(end) - 1)
    return f"{start}-{end}" if start else end


def _hex(image_id: str) -> str:
    return image_id.replace("-", "").lower()


class Addresses:
    """The addresses of the images there are. ``ids`` is every image's id, published or
    not, oldest first: an image's short id is the first eight hex digits of its id, or as
    many more (in fours) as it takes for no older image to start the same way, so an
    address already given out never comes to mean a newer image while the older one is
    there. (Once it is deleted its address is nobody's, and the newer image's becomes the
    eight; what led to the deleted one then leads here.)"""

    def __init__(self, ids: Sequence[str]) -> None:
        self._order = list(ids)
        self._hex = {image_id: _hex(image_id) for image_id in self._order}
        self._short: dict[str, str] = {}
        # How every older id starts, at each length a short id can have: one look-up per
        # length, so reading the addresses grows with the gallery and not with its square.
        taken: set[str] = set()
        for image_id in self._order:
            digits = self._hex[image_id]
            length = SHORT
            while length < len(digits) and digits[:length] in taken:
                length += SHORT_STEP
            self._short[image_id] = digits[:length]
            taken.update(digits[:n] for n in range(SHORT, len(digits) + 1, SHORT_STEP))

    @classmethod
    def load(cls, db: Database) -> Addresses:
        return cls(db.image_ids())

    def short(self, image_id: str) -> str:
        # An image this list was read before (uploaded since): its own first eight.
        return self._short.get(image_id) or _hex(image_id)[:SHORT]

    def path(self, image_id: str, title: str, tail: str = "") -> str:
        """The image's current address: the title's words, then the tail's. An id that is not of the form the app gives out (a
        hand-made row) has no short form to read back: its address is the id itself."""
        if not _WHOLE_ID.fullmatch(image_id.lower()):
            return f"/gallery/{image_id}"
        slug = slug_of_parts(title, tail)
        return (
            f"/gallery/{slug}-{self.short(image_id)}"
            if slug
            else f"/gallery/{self.short(image_id)}"
        )

    def find(self, ref: str) -> str | None:
        """The id of the image the last part of an address names, or None. A whole image id
        (the address before #449) is that image. Otherwise what follows the last hyphen must
        be at least eight hex digits that some image's id starts with: the image whose own
        short id they are, else the oldest that starts so."""
        if ref in self._hex:
            return ref  # an id as it is stored, whatever its form
        ref = ref.lower()
        if _WHOLE_ID.fullmatch(ref):
            return ref if ref in self._hex else None
        digits = ref.rsplit("-", 1)[-1]
        if len(digits) < SHORT or not _HEX.fullmatch(digits):
            return None
        starting = [image_id for image_id in self._order if self._hex[image_id].startswith(digits)]
        for image_id in starting:
            if self._short[image_id] == digits:
                return image_id
        return starting[0] if starting else None
