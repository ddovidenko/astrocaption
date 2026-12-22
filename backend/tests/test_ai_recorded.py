"""Two real answers from Claude, replayed through the writer (#385).

Recorded on 2026-12-22 with `make record-ai-fixtures` from the owner's Pleiades photo, once
with web search and once without. They pin the writer and the parser to what the API really
returns: the block types around the text, citations, usage. A failure here is a finding about
the code, never a reason to edit the fixture.
"""

from __future__ import annotations

import asyncio
import dataclasses
import json

import pytest
from anthropic.types import Message

from app.ai.facts import LabelFact
from app.ai.parse import is_trusted
from app.ai.prices import TABLE
from app.ai.writer import ClaudeWriter
from tests.ai_helpers import FIXTURES, REQ, FakeSender, Recorder

#: The photo's sixteen labels as they were sent when the answers were recorded.
PLEIADES_FACTS = [
    LabelFact(
        name="NGC 1432",
        kind="nebula",
        also=["LBN 771", "Maia Nebula", "LBN 770", "LBN 772"],
        where="top centre",
    ),
    LabelFact(name="NGC 1435", kind="nebula", also=["Merope Nebula"], where="centre"),
    LabelFact(name="IC 349", kind="nebula", also=["Barnard's Merope Nebula"], where="centre"),
    LabelFact(name="18 Tau", kind="star", also=[], where="top left"),
    LabelFact(name="Alcyone", kind="star", also=["η Tau", "25 Tau"], where="centre"),
    LabelFact(name="Asterope", kind="star", also=["21 Tau", "Sterope I"], where="top left"),
    LabelFact(name="Atlas", kind="star", also=["27 Tau"], where="bottom centre"),
    LabelFact(name="Celaeno", kind="star", also=["16 Tau"], where="top centre"),
    LabelFact(name="Electra", kind="star", also=["17 Tau"], where="top centre"),
    LabelFact(name="IC 1990", kind="nebula", also=[], where="centre"),
    LabelFact(name="Maia", kind="star", also=["20 Tau"], where="top centre"),
    LabelFact(name="Merope", kind="star", also=["23 Tau"], where="centre"),
    LabelFact(name="Pleione", kind="star", also=["28 Tau"], where="bottom centre"),
    LabelFact(name="Sterope II", kind="star", also=["22 Tau"], where="top left"),
    LabelFact(name="Taygeta", kind="star", also=["q Tau", "19 Tau"], where="top centre"),
    LabelFact(name="M 45", kind="cluster", also=["Mel 22", "Pleiades"], where="centre"),
]
PLEIADES = dataclasses.replace(REQ, facts=PLEIADES_FACTS)


@pytest.mark.parametrize(
    ("name", "search", "cost"),
    [("overview-search.json", True, 0.3453), ("overview-plain.json", False, 0.0280)],
)
def test_a_recorded_answer_goes_through_the_writer(name: str, search: bool, cost: float) -> None:
    messages = [Message.model_validate(m) for m in json.loads((FIXTURES / name).read_text())]
    rec = Recorder()
    request = dataclasses.replace(PLEIADES, web_search=search)
    got = asyncio.run(ClaudeWriter(FakeSender(*messages)).write(request, rec))

    assert len(rec.calls) == len(messages) and rec.calls[-1][2] is True
    assert got.model == "claude-sonnet-5-6"
    prose = got.overview.plain_text()
    assert 300 <= len(prose.split()) <= 800
    # Every label is named, as the prompt asks.
    missing = [fact.name for fact in PLEIADES_FACTS if fact.name.lower() not in prose.lower()]
    assert missing == []
    # Markdown was read, not passed through.
    assert "](" not in prose and "**" not in prose and "##" not in prose
    assert sum(1 for b in got.overview.blocks if b.type == "heading") >= 3

    spans = [s for b in got.overview.blocks for s in [*b.spans, *(x for i in b.items for x in i)]]
    hrefs = [s.href for s in spans if s.href]
    assert hrefs and all(is_trusted(h) for h in hrefs)
    spent = sum(TABLE.cost_usd(model, usage) for model, usage, _ in rec.calls)
    assert spent == pytest.approx(cost, abs=1e-4)  # what the recording run printed
    if search:
        assert sum(usage.searches for _, usage, _ in rec.calls) == 4
        assert got.overview.sources and all(is_trusted(s.url) for s in got.overview.sources)
        cited = {s.cite for s in spans if s.cite}
        assert cited == {s.n for s in got.overview.sources}
    else:
        assert got.overview.sources == []
