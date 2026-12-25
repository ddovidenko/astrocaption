"""An image page's text and description with an AI overview (#391): what the server sends for
``/gallery/{id}`` before the app runs, and that it is only ever what a signed-out visitor may
read, whoever asks."""

from __future__ import annotations

import dataclasses
import logging
from pathlib import Path
from typing import Any

import pytest

from app.ai.facts import facts_json
from app.ai.parse import Block, Piece, Source, Span, parse
from app.ai.view import OverviewOut
from app.config import Settings
from app.db import Database
from app.seo import MAX_DESCRIPTION, overview_description, overview_html
from tests.ai_helpers import FACTS, FakeWriter
from tests.conftest import FakeSolver, ai_settings
from tests.test_ai_overview_gallery import app, give_text, seed
from tests.test_seo import head_of, write_shell


@pytest.fixture
def settings(settings: Settings) -> Settings:
    return ai_settings(settings)


@pytest.fixture
def db(settings: Settings) -> Database:
    database = Database(settings.db_path)
    settings.ensure_dirs()
    database.init()
    return database


@pytest.fixture
def writer() -> FakeWriter:
    return FakeWriter(usages=())


TEXT = "## M 45\n\nThe Pleiades are a young cluster."


def _para(*spans: Span) -> Block:
    return Block(type="paragraph", spans=list(spans))


# --- the builders ---------------------------------------------------------------------------


def test_the_description_is_the_first_paragraph_without_its_source_marks() -> None:
    blocks = [
        Block(type="heading", spans=[Span(text="M 45")]),
        _para(
            Span(text="The  Pleiades are\na "),
            Span(text="young", strong=True),
            Span(text=" cluster."),
            Span(text="1", cite=1, href="https://example.org"),
        ),
        _para(Span(text="A second paragraph.")),
    ]
    assert overview_description(blocks) == "The Pleiades are a young cluster."


def test_a_long_first_paragraph_is_cut_at_a_word() -> None:
    words = "The Orion Nebula is a stellar nursery, " * 10
    cut = overview_description([_para(Span(text=words))])
    assert cut is not None and cut.endswith("…") and len(cut) <= MAX_DESCRIPTION + 1
    assert words.startswith(cut[:-1]) and words[len(cut) - 1] in " ,"


def test_no_paragraph_no_description() -> None:
    assert overview_description([]) is None
    assert overview_description([Block(type="heading", spans=[Span(text="M 45")])]) is None
    assert overview_description([_para(Span(text="  ")), _para(Span(text="1", cite=1))]) is None


def test_the_overview_is_drawn_as_the_panel_draws_it_and_nothing_in_it_is_markup() -> None:
    out = OverviewOut(
        state="ready",
        blocks=[
            Block(type="heading", spans=[Span(text="<M 45>")]),
            _para(
                Span(text="A & B ", em=True),
                Span(text="bold", strong=True, href="https://ok.example/a?b=1&c=2"),
                Span(text=" bad", href="javascript:alert(1)"),
                Span(text="1", cite=1, href="https://ok.example/src"),
                Span(text="2", cite=2),
            ),
            Block(type="list", items=[[Span(text="one")], [Span(text='"two"')]]),
        ],
        sources=[
            Source(n=1, url="https://ok.example/src", title="A <source>"),
            Source(n=2, url="http://plain.example", title="not https"),
        ],
        written_at="2026-12-15T11:05:00+00:00",
    )
    assert overview_html(out) == (
        "<section>\n"
        "<h2>AI overview</h2>\n"
        "<h3>&lt;M 45&gt;</h3>\n"
        "<p><em>A &amp; B </em>"
        '<a href="https://ok.example/a?b=1&amp;c=2" rel="noopener noreferrer"><strong>bold</strong></a>'
        " bad"
        '<sup><a href="https://ok.example/src" rel="noopener noreferrer">1</a></sup>'
        "<sup>2</sup></p>\n"
        "<ul><li>one</li><li>&quot;two&quot;</li></ul>\n"
        "<h3>Sources</h3>\n"
        '<ol><li value="1"><a href="https://ok.example/src" rel="noopener noreferrer">A &lt;source&gt;</a></li></ol>\n'
        "<p>Written by AI, 15 Dec 2026. It may contain mistakes.</p>\n"
        "</section>"
    )


def test_the_parsed_structure_of_a_real_piece_is_drawn() -> None:
    cited = Piece(
        text=TEXT, citations=(("https://en.wikipedia.org/wiki/Pleiades", "Pleiades - Wikipedia"),)
    )
    parsed = parse([cited])
    page = overview_html(OverviewOut(state="ready", blocks=parsed.blocks, sources=parsed.sources))
    assert "<h3>M 45</h3>" in page and "The Pleiades are a young cluster." in page
    assert 'href="https://en.wikipedia.org/wiki/Pleiades"' in page
    assert "<p>Written by AI. It may contain mistakes.</p>" in page


# --- the page -------------------------------------------------------------------------------


def with_shell(base: Settings, tmp_path: Path, **change: Any) -> Settings:
    return dataclasses.replace(base, static_dir=write_shell(tmp_path), **change)


def test_the_page_carries_the_overview_and_its_opening_is_the_description(
    settings: Settings, db: Database, fake_solver: FakeSolver, writer: FakeWriter, tmp_path: Path
) -> None:
    shelled = with_shell(settings, tmp_path)
    seed(shelled, db)
    give_text(db)
    with app(shelled, fake_solver, writer) as visitor:
        resp = visitor.get("/gallery/img-1")
        assert resp.status_code == 200
        head = head_of(resp.text)
        assert '<meta name="description" content="The Pleiades are a young cluster." />' in head
        assert (
            '<meta property="og:description" content="The Pleiades are a young cluster." />' in head
        )
        body = resp.text[resp.text.index("</head>") :]
        assert "<h2>AI overview</h2>\n<h3>M 45</h3>\n<p>The Pleiades are a young cluster." in body
        assert 'href="https://en.wikipedia.org/wiki/Pleiades"' in body
        assert "<p>Written by AI, 15 Dec 2026. It may contain mistakes.</p>" in body
        # Never the model's Markdown.
        assert "## M 45" not in resp.text


@pytest.mark.parametrize(
    "change",
    [
        pytest.param({"ai_overview_enabled": False}, id="feature-off"),
        pytest.param({"anthropic_api_key": None}, id="no-key"),
        pytest.param({"ai_overview_signed_in_only": True}, id="signed-in-only"),
    ],
)
@pytest.mark.parametrize("signed_in", [False, True])
def test_an_overview_visitors_may_not_read_is_not_in_the_page_whoever_asks(
    settings: Settings,
    db: Database,
    fake_solver: FakeSolver,
    writer: FakeWriter,
    tmp_path: Path,
    change: dict[str, Any],
    signed_in: bool,
) -> None:
    shelled = with_shell(settings, tmp_path, **change)
    seed(shelled, db)
    give_text(db)
    with app(shelled, fake_solver, writer, signed_in=signed_in) as client:
        resp = client.get("/gallery/img-1")
        assert resp.status_code == 200
        assert "Pleiades" not in resp.text and "AI overview" not in resp.text
        # The page is otherwise whole, with the description it had before the feature.
        assert '<article class="page-text">' in resp.text
        assert "Annotated astrophoto, uploaded" in head_of(resp.text)


def test_a_first_text_still_being_written_is_not_in_the_page(
    settings: Settings, db: Database, fake_solver: FakeSolver, writer: FakeWriter, tmp_path: Path
) -> None:
    shelled = with_shell(settings, tmp_path)
    seed(shelled, db)
    with app(shelled, fake_solver, writer) as visitor:
        with db.connect() as conn:
            conn.execute(
                "INSERT INTO ai_overviews (image_id, state, attempts) VALUES ('img-1', 'writing', 1)"
            )
        assert visitor.get("/api/gallery/img-1/overview").json()["state"] == "writing"
        assert "AI overview" not in visitor.get("/gallery/img-1").text


def test_a_stored_text_that_no_longer_reads_costs_the_overview_not_the_page(
    settings: Settings,
    db: Database,
    fake_solver: FakeSolver,
    writer: FakeWriter,
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    shelled = with_shell(settings, tmp_path)
    seed(shelled, db)
    give_text(db)
    with db.connect() as conn:
        conn.execute("UPDATE ai_overviews SET blocks_json = '{not json'")
    with (
        caplog.at_level(logging.ERROR, logger="app.seo"),
        app(shelled, fake_solver, writer) as visitor,
    ):
        resp = visitor.get("/gallery/img-1")
    assert resp.status_code == 200
    assert '<article class="page-text">' in resp.text and "AI overview" not in resp.text
    assert any("does not read" in r.message for r in caplog.records if r.name == "app.seo")


def test_a_written_day_that_does_not_read_costs_the_day_only() -> None:
    out = OverviewOut(state="ready", blocks=[_para(Span(text="Text."))], written_at="yesterday")
    assert "<p>Written by AI. It may contain mistakes.</p>" in overview_html(out)


def test_the_page_names_the_labels_of_the_published_export_not_later_edits(
    settings: Settings, db: Database, fake_solver: FakeSolver, writer: FakeWriter, tmp_path: Path
) -> None:
    shelled = with_shell(settings, tmp_path)
    seed(shelled, db)  # the export's own list: tests.ai_helpers.FACTS
    exported = [fact.name for fact in FACTS]
    assert exported
    with app(shelled, fake_solver, writer) as visitor:
        before = visitor.get("/gallery/img-1").text
        for name in exported:
            assert f"<li>{name}</li>" in before
        # The owner's document moves on without a new export: the page does not follow.
        db.update_image("img-1", {"exported_labels_json": facts_json(FACTS[:1])})
        after = visitor.get("/gallery/img-1").text
        assert after.count("<li>") == 1 and f"<li>{exported[0]}</li>" in after
