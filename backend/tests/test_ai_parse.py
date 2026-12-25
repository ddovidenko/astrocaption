"""Claude's Markdown and citations become a small fixed structure, and only trusted links
survive (#385). Nothing the model writes is ever interpreted beyond this subset."""

from __future__ import annotations

import time

import pytest

from app.ai.parse import Block, ParsedOverview, Piece, Span, is_trusted, parse
from app.ai.prompt import MAX_SEARCHES, TRUSTED_SITES, system_prompt

W = "https://en.wikipedia.org/wiki/"


def one(text: str) -> ParsedOverview:
    return parse([Piece(text)])


def every_span(doc: ParsedOverview) -> list[Span]:
    return [s for b in doc.blocks for s in [*b.spans, *(x for item in b.items for x in item)]]


def spans(text: str) -> list[tuple[str, bool, bool, str | None]]:
    return [(s.text, s.strong, s.em, s.href) for s in one(text).blocks[0].spans]


def test_headings_paragraphs_and_lists() -> None:
    doc = one("## The Pleiades\n\nA young\ncluster.\n\n- one\n- two **bold**\n\n#### Deep")
    assert [b.type for b in doc.blocks] == ["heading", "paragraph", "list", "heading"]
    assert doc.blocks[0].spans[0].text == "The Pleiades"
    assert doc.blocks[1].spans[0].text == "A young cluster."
    assert [[s.text for s in item] for item in doc.blocks[2].items] == [["one"], ["two ", "bold"]]
    assert doc.blocks[2].items[1][1].strong
    assert doc.plain_text() == "The Pleiades\nA young cluster.\none\ntwo bold\nDeep"


def test_a_heading_needs_no_blank_line_after_it() -> None:
    doc = one("## M 45\nThe cluster.\n* a\n* b\nAfter.")
    assert [b.type for b in doc.blocks] == ["heading", "paragraph", "list", "paragraph"]


def test_strong_em_and_a_trusted_link() -> None:
    assert spans(f"**M 45** is *young*, see [the article]({W}Pleiades).") == [
        ("M 45", True, False, None),
        (" is ", False, False, None),
        ("young", False, True, None),
        (", see ", False, False, None),
        ("the article", False, False, f"{W}Pleiades"),
        (".", False, False, None),
    ]


def test_a_link_inside_bold_keeps_both() -> None:
    assert spans(f"**[NGC 1435]({W}NGC_1435)**, the nebula") == [
        ("NGC 1435", True, False, f"{W}NGC_1435"),
        (", the nebula", False, False, None),
    ]


@pytest.mark.parametrize("tail", [")", ").", ") and more", ")]"])
def test_a_url_with_parentheses_is_kept_whole(tail: str) -> None:
    doc = one(f"([Maia]({W}Maia_(star){tail}")
    link = next(s for s in doc.blocks[0].spans if s.href)
    assert link.href == f"{W}Maia_(star)" and link.text == "Maia"
    assert doc.plain_text() == "(Maia" + tail[1:]


@pytest.mark.parametrize(
    "url",
    [
        "http://en.wikipedia.org/wiki/X",
        "javascript:alert(1)",
        "https://wikipedia.org.evil.example/x",
        "https://evilwikipedia.org/x",
        "https://example.com/?u=https://nasa.gov",
        "//nasa.gov/x",
        "https://user@evil.example@nasa.gov/x",
        "https://evil.example\\@nasa.gov/x",
        "https://nasa.gov.",
        "data:text/html,<b>x</b>",
        "",
    ],
)
def test_a_link_off_the_list_becomes_its_text(url: str) -> None:
    doc = one(f"see [here]({url}) now")
    assert not is_trusted(url)
    assert all(s.href is None for s in doc.blocks[0].spans)
    assert doc.plain_text() == "see here now"


@pytest.mark.parametrize(
    "url",
    [
        f"{W}M45",
        "https://science.nasa.gov/x",
        "https://www.eso.org/public/",
        "https://simbad.cds.unistra.fr/simbad/sim-id?Ident=M45",
        "https://ned.ipac.caltech.edu/byname?objname=M31",
        "https://arxiv.org/abs/1234.5678",
        "https://NASA.gov/x",
        "https://esahubble.org:443/images/",
    ],
)
def test_trusted_hosts_and_their_subdomains(url: str) -> None:
    assert is_trusted(url)


def test_citations_become_numbered_markers_and_sources() -> None:
    wiki = (f"{W}Pleiades", "Pleiades - Wikipedia")
    doc = parse(
        [
            Piece("M 45 is close", (wiki,)),
            Piece(" and young", (wiki, ("https://science.nasa.gov/m45", "M45"), wiki)),
            Piece(". Sold", (("https://shop.example/m45", "Buy"),)),
            Piece(" here."),
        ]
    )
    assert [(s.text, s.cite, s.href) for s in doc.blocks[0].spans] == [
        ("M 45 is close", None, None),
        ("1", 1, f"{W}Pleiades"),
        (" and young", None, None),
        ("1", 1, f"{W}Pleiades"),
        ("2", 2, "https://science.nasa.gov/m45"),
        (". Sold here.", None, None),
    ]
    assert [(s.n, s.url, s.title) for s in doc.sources] == [
        (1, f"{W}Pleiades", "Pleiades - Wikipedia"),
        (2, "https://science.nasa.gov/m45", "M45"),
    ]
    assert doc.plain_text() == "M 45 is close and young. Sold here."  # markers are not prose


def test_a_citation_marker_survives_inside_bold_and_at_a_block_edge() -> None:
    doc = parse([Piece("## Title\n\n**Bold fact", ((f"{W}X", "X"),)), Piece("** done.")])
    assert [(s.text, s.strong, s.cite) for s in doc.blocks[1].spans] == [
        ("Bold fact", True, None),
        ("1", True, 1),
        (" done.", False, None),
    ]


def cite_at(doc: ParsedOverview) -> list[tuple[str, list[str]]]:
    """Each block's kind and its spans, a citation shown as "[n]"."""
    return [
        (b.type, [f"[{x.cite}]" if x.cite is not None else x.text for x in b.spans])
        for b in doc.blocks
    ]


def test_a_citation_stays_with_the_words_it_cites_not_the_next_paragraph() -> None:
    src = ((f"{W}X", "X"),)
    # The cited text ends in a blank line: the marker ends its paragraph, not the next one.
    doc = parse([Piece("First fact.\n\n", src), Piece("Second fact.")])
    assert cite_at(doc) == [("paragraph", ["First fact.", "[1]"]), ("paragraph", ["Second fact."])]
    # It ends in a heading: the marker is on the prose before the heading, not in it and not
    # on what follows.
    doc = parse([Piece("First fact.\n\n## Next\n", src), Piece("Second fact.")])
    assert cite_at(doc) == [
        ("paragraph", ["First fact.", "[1]"]),
        ("heading", ["Next"]),
        ("paragraph", ["Second fact."]),
    ]
    # Only a heading to cite: it stays where it was.
    doc = parse([Piece("## Title\n", src), Piece("Text.")])
    assert cite_at(doc)[0] == ("heading", ["Title", "[1]"])
    # A list item is prose too.
    doc = parse([Piece("- one\n- two\n\n", src), Piece("After.")])
    assert [[x.cite for x in item] for item in doc.blocks[0].items] == [[None], [None, 1]]


def test_a_line_of_digits_is_text_not_a_citation_line() -> None:
    doc = parse([Piece("The year was\n1990", ((f"{W}X", "X"),)), Piece("\nand on.")])
    assert doc.plain_text() == "The year was 1990 and on."
    assert cite_at(doc) == [("paragraph", ["The year was 1990", "[1]", " and on."])]


def test_a_long_run_of_one_character_pieces_does_not_add_up() -> None:
    started = time.perf_counter()
    doc = one("!" * 400_000)
    assert time.perf_counter() - started < 1.0
    assert doc.plain_text() == "!" * 400_000 and len(doc.blocks[0].spans) == 1


def test_a_citation_that_lands_inside_a_link_or_an_image_moves_after_it() -> None:
    cite = ((f"{W}X", "X"),)
    doc = parse([Piece("See [the Pleiades", cite), Piece(f" cluster]({W}Pleiades) and ![a", cite)])
    doc2 = parse([Piece("![pic", cite), Piece(f"]({W}x.jpg) end")])
    for parsed in (doc, doc2):
        assert all("\ue000" not in s.text and "\ue001" not in s.text for s in every_span(parsed))
    assert [(s.text, s.href, s.cite) for s in doc.blocks[0].spans][:3] == [
        ("See ", None, None),
        ("the Pleiades cluster", f"{W}Pleiades", None),
        ("1", f"{W}X", 1),
    ]
    assert "1" not in doc.plain_text() and "1" not in doc2.plain_text()


@pytest.mark.parametrize("unit", ["[](", "[x](y", "[x](((", "![x](y"])
def test_failed_link_scans_do_not_add_up(unit: str) -> None:
    started = time.monotonic()
    doc = one(unit * 50_000)
    assert time.monotonic() - started < 1.0
    assert all(s.href is None for s in every_span(doc))


def test_the_model_cannot_type_a_citation_marker() -> None:
    doc = one("fake \ue0007\ue001 marker and \ue000 stray")
    assert all(s.cite is None for s in every_span(doc)) and doc.sources == []
    assert doc.plain_text() == "fake 7 marker and  stray"


@pytest.mark.parametrize(
    "text",
    [
        "<script>alert(1)</script>",
        "<a href='https://nasa.gov'>x</a>",
        f"![pic]({W}x.jpg)",
        "| a | b |\n|---|---|\n| 1 | 2 |",
        "```\ncode\n```",
        "**never closed",
        "*",
        "2 * 3 * 4",
        "[label](",
        "[label]",
        "##### too deep",
        "#hashtag",
        "a" * 200_000,
        "[x](" + "(" * 5000,
        "[" * 20_000,
        "*a " * 20_000,
        "**a " * 20_000,
    ],
)
def test_anything_else_is_literal_and_nothing_raises(text: str) -> None:
    started = time.monotonic()
    doc = one(text)
    assert time.monotonic() - started < 2.0  # linear, not quadratic
    assert every_span(doc) and all(
        s.href is None and not s.strong and not s.em for s in every_span(doc)
    )
    assert all(b.type == "paragraph" for b in doc.blocks)


def test_html_and_an_image_keep_their_characters() -> None:
    assert one("<script>alert(1)</script>").plain_text() == "<script>alert(1)</script>"
    # An image is never drawn or linked, trusted address or not.
    assert one(f"![pic]({W}x.jpg)").plain_text() == f"![pic]({W}x.jpg)"


def test_empty_and_blank() -> None:
    assert parse([]) == ParsedOverview(blocks=[], sources=[]) == one("  \n\n ")
    assert parse([]).plain_text() == ""


def test_a_block_round_trips_as_json() -> None:
    doc = one(f"- [a]({W}A) and **b**")
    assert ParsedOverview.model_validate_json(doc.model_dump_json()) == doc
    assert isinstance(doc.blocks[0], Block)


def test_the_prompt_names_the_search_rule_only_when_search_is_on() -> None:
    assert "web search tool" in system_prompt(True) and "web search tool" not in system_prompt(
        False
    )
    assert "cannot look anything up" in system_prompt(False)
    assert "350 to 600" in system_prompt(False) and "trust the list" in system_prompt(True)
    assert len(TRUSTED_SITES) == 10 and TRUSTED_SITES.count("wikipedia.org") == 1
    assert MAX_SEARCHES == 4
