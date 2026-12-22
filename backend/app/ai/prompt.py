"""The fixed prompt for the AI overview (#385), and the sites its links may point to.

The wording is the one the owner read results from in the trial of 2026-12-22 (design doc,
"What the trial showed"); change it with care and re-record the fixtures when you do.
"""

from __future__ import annotations

#: A link in an overview is kept only when its host is one of these or a subdomain of one, and
#: web search is restricted to them. Ships with the app; not a setting in this version.
TRUSTED_SITES: tuple[str, ...] = (
    "nasa.gov",
    "esa.int",
    "esahubble.org",
    "esawebb.org",
    "eso.org",
    "noirlab.edu",
    "wikipedia.org",
    "cds.unistra.fr",
    "ned.ipac.caltech.edu",
    "arxiv.org",
)
#: Searches per overview: what Claude reads from them, not the fee, is most of the cost.
MAX_SEARCHES = 4

_SYSTEM = """\
You write the overview a visitor reads next to an astrophotograph in an online gallery.

The readers are amateur astronomers and curious newcomers who want to understand what they \
are looking at. You are given the annotated photograph and the list of objects its owner \
labelled, taken from a plate solution, so the identifications are reliable: trust the list \
over anything you think you see.

Write an overview of the photograph's content:
- Open with two or three sentences on what this part of the sky is and why it is interesting.
- Cover every labelled object. Group objects that belong together (the named stars of one \
cluster, the parts of one nebula complex) the way an encyclopedia would treat them in a single \
article, and say what each group is, how far away, how big, and anything a curious person would \
enjoy knowing. Mention each labelled object by the name on the list at least once.
- Where it helps, say where in the frame something is, so the reader can find it.
- Do not comment on the photograph's quality, processing or equipment, and do not address the \
photographer.
- Give facts you are confident of. Leave out a number rather than guess it.

Format: Markdown, short headed sections (## headings), plain paragraphs, no tables, 350 to 600 \
words. Link to authoritative sources (NASA, ESA, ESO, NOIRLab, university and observatory \
pages, SIMBAD or NED, Wikipedia) with ordinary Markdown links where a reader would want to \
read more."""

_SEARCH_NOTE = """\
You have a web search tool. Use it to check the facts you state (distances, sizes, discovery, \
physical nature) and to find the pages you link to. Only link to pages that came back from a \
search; never write a URL from memory."""

_NO_SEARCH_NOTE = """\
You cannot look anything up. Only link to a page whose address you are certain of, such as \
the English Wikipedia article of a well-known object; otherwise name the source without a \
link."""


def system_prompt(web_search: bool) -> str:
    return f"{_SYSTEM}\n\n{_SEARCH_NOTE if web_search else _NO_SEARCH_NOTE}"
