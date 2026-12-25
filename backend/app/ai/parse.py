"""From Claude's answer to what the page may draw (#385).

The answer is Markdown, with web search citations attached to its text blocks. Neither is
passed on: this module reads a small subset (headings, paragraphs, lists, bold, italic,
links) into a fixed structure and treats everything else as plain text, so nothing the model
writes, or was made to write by a page it read, reaches a browser as markup. A link is kept
only when it is ``https`` to a trusted site (``prompt.TRUSTED_SITES``); any other link is
reduced to its text.

Every scan is bounded, so a pathological answer costs time in proportion to its length.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal
from urllib.parse import urlsplit

from pydantic import BaseModel

from .prompt import TRUSTED_SITES

# A citation travels through the Markdown as its number between two private-use characters,
# which are stripped from the model's own text first, so the model cannot type one.
_OPEN, _CLOSE = "\ue000", "\ue001"
_MARKER = re.compile(_OPEN + r"(\d{1,9})" + _CLOSE)
_HEADING = re.compile(r"#{1,4}[ \t]+(\S.*)")
_ITEM = re.compile(r"[-*][ \t]+(\S.*)")
#: The longest label, address and emphasised run that are read as such; longer is plain text.
_MAX_LABEL, _MAX_URL, _MAX_EMPHASIS = 300, 2000, 500


class Span(BaseModel):
    text: str
    strong: bool = False
    em: bool = False
    href: str | None = None
    #: A citation marker: ``text`` is the number and ``href`` the source it stands for.
    cite: int | None = None


class Block(BaseModel):
    type: Literal["heading", "paragraph", "list"]
    spans: list[Span] = []
    items: list[list[Span]] = []


class Source(BaseModel):
    n: int
    url: str
    title: str


class ParsedOverview(BaseModel):
    blocks: list[Block]
    sources: list[Source]

    def plain_text(self) -> str:
        """The prose alone, one block or list item per line; citation markers are not prose."""
        lines: list[str] = []
        for block in self.blocks:
            for run in [block.spans] if block.type != "list" else block.items:
                lines.append("".join(span.text for span in run if span.cite is None))
        return "\n".join(lines)


@dataclass(frozen=True)
class Piece:
    """One text block of the API's answer and the pages it cites, as (url, title)."""

    text: str
    citations: tuple[tuple[str, str], ...] = ()


def is_trusted(url: str) -> bool:
    """Whether a link may be kept: ``https``, no user name in it, and a trusted host or a
    subdomain of one."""
    if any(ch.isspace() or ch == "\\" or ord(ch) < 0x20 for ch in url):
        return False
    try:
        parts = urlsplit(url)
        host = (parts.hostname or "").lower()
        _ = parts.port  # a malformed port raises here, not in a browser
    except ValueError:
        return False
    if parts.scheme != "https" or "@" in parts.netloc or not host:
        return False
    return any(host == site or host.endswith("." + site) for site in TRUSTED_SITES)


def _add(spans: list[Span], span: Span) -> None:
    """Append, joining plain text to plain text of the same kind."""
    last = spans[-1] if spans else None
    same = (
        last is not None
        and last.href is None
        and span.href is None
        and last.cite is None
        and span.cite is None
        and (last.strong, last.em) == (span.strong, span.em)
    )
    if same and last is not None:
        last.text += span.text
    elif span.text:
        spans.append(span)


def _link(text: str, at: int, budget: list[int]) -> tuple[str, str, int] | None:
    """The ``[label](url)`` that starts at ``at``: its label, its address and where it ends.
    The address may contain balanced parentheses (``…/wiki/Maia_(star)``).

    ``budget`` is how many more characters failed attempts may read in this answer. Each
    attempt is bounded, but thousands of brackets that never close would add up to seconds on
    the event loop; once the budget is spent a bracket is plain text."""
    close = text.find("]", at + 1, at + 1 + _MAX_LABEL)
    if close < 0 or text[close + 1 : close + 2] != "(" or "\n" in text[at:close]:
        return None
    if budget[0] <= 0:
        return None
    depth, start = 1, close + 2
    i, stop = start, min(len(text), start + _MAX_URL)
    while i < stop:
        ch = text[i]
        if ch.isspace() or ch in (_OPEN, _CLOSE):
            break
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                return text[at + 1 : close], text[start:i], i + 1
        i += 1
    budget[0] -= i - start + 1
    return None


def _without_markers(text: str) -> tuple[str, list[int]]:
    """``text`` with any citation markers taken out, and their numbers in order: a citation
    that landed inside a link's label or an image is shown after it, never inside."""
    numbers = [int(n) for n in _MARKER.findall(text)]
    return _MARKER.sub("", text).replace(_OPEN, "").replace(_CLOSE, ""), numbers


def _closer(text: str, at: int, mark: str) -> int:
    """Where the emphasis opened at ``at`` closes: the next ``mark``, if it is near, follows a
    non-space and the run is not empty. Else -1, and the opening mark is plain text."""
    start = at + len(mark)
    if start >= len(text) or text[start].isspace():
        return -1
    end = text.find(mark, start, start + _MAX_EMPHASIS)
    if end <= start or text[end - 1].isspace():
        return -1
    return end


def _inline(
    text: str,
    urls: dict[int, str],
    budget: list[int],
    *,
    strong: bool = False,
    em: bool = False,
) -> list[Span]:
    spans: list[Span] = []
    # Plain text is collected and joined once: appended to the last span piece by piece, a
    # long run of one-character pieces ("!!!!…") took quadratic time on the event loop.
    held: list[str] = []

    def plain(piece: str) -> None:
        held.append(piece)

    def settle() -> None:
        if held:
            _add(spans, Span(text="".join(held), strong=strong, em=em))
            held.clear()

    def cites(numbers: list[int]) -> None:
        settle()
        for number in numbers:
            if number in urls:
                spans.append(
                    Span(text=str(number), strong=strong, em=em, href=urls[number], cite=number)
                )

    i, n = 0, len(text)
    while i < n:
        ch = text[i]
        if ch == _OPEN:
            end = text.find(_CLOSE, i + 1, i + 12)
            number = text[i + 1 : end] if end > 0 else ""
            if number.isdigit() and int(number) in urls:
                cites([int(number)])
                i = end + 1
                continue
            i += 1  # a stray marker character: dropped
            continue
        if ch == _CLOSE:
            i += 1
            continue
        if ch == "!" and text[i + 1 : i + 2] == "[":
            image = _link(text, i + 1, budget)
            if image is not None:  # an image: never drawn, never a link
                literal, cited = _without_markers(text[i : image[2]])
                plain(literal)
                cites(cited)
                i = image[2]
                continue
        if ch == "[":
            link = _link(text, i, budget)
            if link is not None:
                label, url, end = link
                label, cited = _without_markers(label.replace("*", ""))
                if is_trusted(url):
                    settle()
                    spans.append(Span(text=label, strong=strong, em=em, href=url))
                else:
                    plain(label)
                cites(cited)
                i = end
                continue
        if ch == "*" and not strong and text.startswith("**", i):
            end = _closer(text, i, "**")
            if end > 0:
                settle()
                for span in _inline(text[i + 2 : end], urls, budget, strong=True, em=em):
                    _add(spans, span)
                i = end + 2
                continue
            plain("**")
            i += 2
            continue
        if ch == "*" and not em and not text.startswith("**", i):
            end = _closer(text, i, "*")
            if end > 0 and not text.startswith("**", end):
                settle()
                for span in _inline(text[i + 1 : end], urls, budget, strong=strong, em=True):
                    _add(spans, span)
                i = end + 1
                continue
        # A run of ordinary characters in one step.
        j = i + 1
        while j < n and text[j] not in "[*!" + _OPEN + _CLOSE:
            j += 1
        plain(text[i:j])
        i = j
    settle()
    return spans


def _blocks(text: str, urls: dict[int, str]) -> list[Block]:
    budget = [len(text) + 10_000]  # for failed link attempts; see _link
    blocks: list[Block] = []
    paragraph: list[str] = []
    items: list[str] = []

    def flush() -> None:
        if paragraph:
            blocks.append(Block(type="paragraph", spans=_inline(" ".join(paragraph), urls, budget)))
            paragraph.clear()
        if items:
            blocks.append(Block(type="list", items=[_inline(item, urls, budget) for item in items]))
            items.clear()

    for raw in text.splitlines():
        line = raw.strip()
        if line and not _MARKER.sub("", line) and (paragraph or items):
            # A line of citation markers alone belongs to the text before it.
            (paragraph if paragraph else items)[-1] += line
            continue
        if not line:
            flush()
        elif heading := _HEADING.fullmatch(line):
            flush()
            blocks.append(Block(type="heading", spans=_inline(heading.group(1), urls, budget)))
        elif item := _ITEM.fullmatch(line):
            if paragraph:
                flush()
            items.append(item.group(1))
        else:
            if items:
                flush()
            paragraph.append(line)
    flush()
    return [block for block in blocks if block.spans or block.items]


def _cited(text: str, markers: str) -> str:
    """``text`` with its citation markers where the cited words end. That is the end of the
    text, unless it ends in blank lines or a heading: put there, the markers would open the
    next paragraph or sit in the heading, so they go to the end of the last line of prose
    before those. A text with no prose at all keeps them on its last line that has anything
    (its heading), and never hands them to the text that follows."""
    if not markers:
        return text
    lines = text.split("\n")
    filled = [at for at, line in enumerate(lines) if line.strip()]
    prose = [at for at in filled if not _HEADING.fullmatch(lines[at].strip())]
    at = prose[-1] if prose else filled[-1] if filled else len(lines) - 1
    if at == len(lines) - 1:
        return text + markers  # the common case, trailing spaces and all
    lines[at] = lines[at].rstrip() + markers
    return "\n".join(lines)


def parse(pieces: Sequence[Piece]) -> ParsedOverview:
    """The answer's text blocks, in order, as the structure the page draws. Never raises."""
    numbers: dict[str, int] = {}
    sources: list[Source] = []
    parts: list[str] = []
    for piece in pieces:
        text = piece.text.replace(_OPEN, "").replace(_CLOSE, "")
        cited: list[int] = []
        for url, title in piece.citations:
            if not is_trusted(url):
                continue
            if url not in numbers:
                numbers[url] = len(numbers) + 1
                sources.append(Source(n=numbers[url], url=url, title=title or url))
            if numbers[url] not in cited:
                cited.append(numbers[url])
        parts.append(_cited(text, "".join(f"{_OPEN}{n}{_CLOSE}" for n in cited)))
    urls = {n: url for url, n in numbers.items()}
    return ParsedOverview(blocks=_blocks("".join(parts), urls), sources=sources)
