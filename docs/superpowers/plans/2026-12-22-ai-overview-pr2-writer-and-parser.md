# AI overview, PR 2: the writer and the parser Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the backend everything needed to turn one photo's labels and picture into a safe, structured overview by calling Claude, plus the owner's model list, without yet storing or serving an overview.

**Architecture:** Four small modules in `backend/app/ai/`: `facts` (what is sent), `prompt` (the fixed prompt and trusted sites), `parse` (Claude's Markdown and citations → a fixed block structure, with the link rule), and `writer` (the one place that talks to the `anthropic` SDK, behind an interface, mapping every failure to a fixed code). Tests drive the writer through a fake sender fed with recorded responses; one test goes through the real SDK over a mock transport. The worker, the storage and the public routes are the next PR.

**Tech Stack:** Python 3.13+, the official `anthropic` SDK (new dependency, approved by the owner 2026-12-22), Pydantic, FastAPI, pytest.

**Spec:** `docs/superpowers/specs/2026-12-22-ai-overview-design.md` (sections "What Claude is sent", "From Markdown to what the page draws", "The worker" for the failure list, "API" → Owner → `GET /api/ai/models`, "Tests"). Issue #385. PR 1 (#393) is merged: `app.ai.prices` (`TABLE`, `Usage`) and the settings exist.

## Global Constraints

- The spec's five-PR split becomes six: its PR 2 ("the writer, the parser, the worker, the routes") is split into this PR and the next (worker, storage, routes, publish and export hooks). Later PRs keep their content.
- Tests never call Anthropic or any network host. The only code that may is `ClaudeWriter`'s default sender, `list_models`, and the recording script.
- The API key, and any text Anthropic returned in an error, never reaches a response or a log line. Failures are fixed codes mapped to fixed sentences; tracebacks go to the server log with `exc_info`, which carries no key.
- Model output never reaches a caller as HTML: `parse` returns only the block structure below.
- A link is kept only when it is `https` and its host is a trusted site or a subdomain of one; otherwise it becomes its plain text.
- Exact values from the spec: effort `medium`; `max_tokens` 16000; streamed; web search tool `web_search_20260318` with `max_uses` 4 and `allowed_domains` = the trusted list; at most 5 `pause_turn` resumes; deadline 300 s per overview; no fallback model; the owner's title is not sent.
- Trusted sites: `nasa.gov`, `esa.int`, `esahubble.org`, `esawebb.org`, `eso.org`, `noirlab.edu`, `wikipedia.org`, `cds.unistra.fr`, `ned.ipac.caltech.edu`, `arxiv.org`.
- Dependency: `anthropic>=2.24` in `backend/pyproject.toml`; `make lock` rewrites both requirement files (`tests/test_lockfiles.py` fails until it has). The image must stay under 400 MB (`make build`, `docker image ls`; it is 329 MB before this PR and the SDK is about 40 MB installed).
- Python: type hints, ruff defaults (line length 100), Pydantic models for anything a route returns.
- Finish with `make lint test`. Branch `feat/385-ai-writer`, conventional commits, PR body `Part of #385`.

## Review Focus

1. **A Wikipedia URL with parentheses** (`https://en.wikipedia.org/wiki/Maia_(star)`), alone and followed by a closing bracket or full stop: the whole URL is the link. Tests in Task 3.
2. **Hostile or odd model output**: raw HTML, a `javascript:` or `http:` link, a link to `wikipedia.org.evil.example`, an image, a table, an unclosed `**`, a 200,000-character line: nothing is interpreted beyond the subset, nothing raises, links off the list become text. Tests in Task 3.
3. **A run that dies half-way**: the deadline passes mid-stream, or the connection drops after usage was reported. The failure carries the usage seen so far so the next PR can charge it; nothing hangs. Tests in Task 4.
4. **Account failures told apart from photo failures**: a refused key, no credits, web search disabled in the Console, an unknown model, as against a refusal or an empty answer. Each maps to its own code and the `account` flag is right, because the next PR pauses the whole queue on it. Tests in Task 4.
5. **A photo with labels Claude cannot be given sensibly**: no enabled labels, a label whose object is gone, an owner's text override, no calibration. `label_facts` returns what is drawn and nothing else; `facts_text` copes without a field centre. Tests in Task 2.

---

### Task 1: The `anthropic` dependency

**Files:**
- Modify: `backend/pyproject.toml` (dependencies), `backend/requirements.txt`, `backend/requirements-dev.txt` (both via `make lock`)

- [ ] **Step 1: Add the floor and lock**

Add `"anthropic>=2.24",` to `[project] dependencies`. Run `make lock`, then `make install`.

- [ ] **Step 2: Verify**

Run: `cd backend && .venv/bin/python -c "import anthropic; print(anthropic.__version__)" && .venv/bin/pytest tests/test_lockfiles.py -q`
Expected: a version ≥ 2.24 and the lockfile tests pass.

- [ ] **Step 3: Check the image size**

Run: `make build && sudo docker image ls astrocaption:local`
Expected: under 400 MB. Write the number in the PR body. If it is over, stop and report: the hard rule is the owner's to trade.

- [ ] **Step 4: Commit**

```bash
git add backend/pyproject.toml backend/requirements.txt backend/requirements-dev.txt
git commit -m "chore: add the anthropic SDK for the AI overview (#385)"
```

### Task 2: What Claude is sent (`facts`)

**Files:**
- Create: `backend/app/ai/facts.py`
- Test: `backend/tests/test_ai_facts.py`

**Interfaces:**
- Consumes: `app.models.Annotations`, `SolveObject`, `Calibration`; `app.render.label_text`.
- Produces:
  - `class LabelFact(BaseModel)`: `name: str` (as printed), `kind: str`, `also: list[str]` (the object's other catalogue names, in order), `where: str` (one of nine: `"top left"`, `"top centre"`, `"top right"`, `"middle left"`, `"centre"`, `"middle right"`, `"bottom left"`, `"bottom centre"`, `"bottom right"`, by thirds of the frame from the object's `x`, `y`).
  - `label_facts(ann: Annotations | None, objects: list[SolveObject], width: int, height: int) -> list[LabelFact]`: enabled labels in label order; a label whose object is gone is skipped; `ann` None → `[]`.
  - `labels_key(facts: Sequence[LabelFact]) -> str`: sha256 hex of the JSON of the sorted `[name, *also]` lists. Order of labels, `kind` and `where` do not change it.
  - `facts_text(facts: Sequence[LabelFact], calibration: Calibration | None) -> str`:
    ```
    Field centre: RA 56.767 deg, Dec +24.112 deg. The frame is about 2.7 degrees corner to corner.

    Labelled objects (2):
    - NGC 1432 (nebula; top centre of the frame; also catalogued as LBN 771, Maia Nebula)
    - Merope (star; middle right of the frame)
    ```
    The first paragraph is left out when `calibration` is None. "corner to corner" is `2 * calibration.radius`, one decimal.

- [ ] **Step 1: Write the failing tests**

```python
def _obj(i, names, x, y, kind="nebula"):
    return SolveObject(id=i, catalog_names=names, type="ngc", x=x, y=y, radius=10, kind=kind)

OBJECTS = [_obj(1, ["NGC 1432", "LBN 771", "Maia Nebula"], 1500, 100), _obj(2, ["Merope", "23 Tau"], 2900, 1000, "star"),
           _obj(3, ["IC 349"], 10, 1990)]

def _ann(*labels): return Annotations(image_id="i", style=StyleConfig(), labels=list(labels), version=1)

def test_enabled_labels_in_label_order_with_position() -> None:
    facts = label_facts(_ann(Label(object_id=2), Label(object_id=1), Label(object_id=3, enabled=False)), OBJECTS, 3000, 2000)
    assert [(f.name, f.kind, f.where) for f in facts] == [("Merope", "star", "middle right"), ("NGC 1432", "nebula", "top centre")]
    assert facts[1].also == ["LBN 771", "Maia Nebula"]

def test_a_text_override_is_the_name_and_every_catalogue_name_is_also() -> None:
    (fact,) = label_facts(_ann(Label(object_id=1, text_override="Maia's veil")), OBJECTS, 3000, 2000)
    assert fact.name == "Maia's veil" and fact.also == ["NGC 1432", "LBN 771", "Maia Nebula"]

def test_a_label_whose_object_is_gone_is_skipped_and_none_is_empty() -> None:
    assert label_facts(_ann(Label(object_id=99)), OBJECTS, 3000, 2000) == []
    assert label_facts(None, OBJECTS, 3000, 2000) == []

def test_corners_and_edges() -> None:
    (fact,) = label_facts(_ann(Label(object_id=3)), OBJECTS, 3000, 2000)
    assert fact.where == "bottom left"

def test_the_key_ignores_order_kind_and_position_and_follows_the_names() -> None:
    a = label_facts(_ann(Label(object_id=1), Label(object_id=2)), OBJECTS, 3000, 2000)
    b = label_facts(_ann(Label(object_id=2), Label(object_id=1)), OBJECTS, 6000, 100)
    assert labels_key(a) == labels_key(b) and len(labels_key(a)) == 64
    assert labels_key(a) != labels_key(a[:1])
    assert labels_key(a) != labels_key(label_facts(_ann(Label(object_id=1, text_override="X"), Label(object_id=2)), OBJECTS, 3000, 2000))

def test_the_text_block() -> None:
    cal = Calibration(ra=56.7666, dec=24.1122, radius=1.3737, pixscale=2.87, orientation=90, parity=1)
    facts = label_facts(_ann(Label(object_id=1), Label(object_id=2)), OBJECTS, 3000, 2000)
    assert facts_text(facts, cal) == (
        "Field centre: RA 56.767 deg, Dec +24.112 deg. The frame is about 2.7 degrees corner to corner.\n\n"
        "Labelled objects (2):\n"
        "- NGC 1432 (nebula; top centre of the frame; also catalogued as LBN 771, Maia Nebula)\n"
        "- Merope (star; middle right of the frame; also catalogued as 23 Tau)")
    assert facts_text(facts, None).startswith("Labelled objects (2):")
```

The printed name comes from `label_text(obj, label, ann.style).primary`, so the expected names above depend on the default name preference; if `StyleConfig()`'s default ranks another of an object's names first, use that name in the assertions and keep the rest.

- [ ] **Step 2: Run and see them fail**

Run: `cd backend && .venv/bin/pytest tests/test_ai_facts.py -q`
Expected: `No module named 'app.ai.facts'`.

- [ ] **Step 3: Implement `facts.py`**

- [ ] **Step 4: Run and see them pass**

Run: `cd backend && .venv/bin/pytest tests/test_ai_facts.py -q`

- [ ] **Step 5: Commit**

```bash
git add backend/app/ai/facts.py backend/tests/test_ai_facts.py
git commit -m "feat: the label list and field facts Claude is sent (#385)"
```

### Task 3: The prompt and the parser

**Files:**
- Create: `backend/app/ai/prompt.py`, `backend/app/ai/parse.py`
- Test: `backend/tests/test_ai_parse.py`

**Interfaces:**
- `app.ai.prompt`: `TRUSTED_SITES: tuple[str, ...]` (the ten above), `MAX_SEARCHES = 4`, `system_prompt(web_search: bool) -> str`. The text is the trial's, verbatim, from the spec's summary: copy `SYSTEM`, `SEARCH_NOTE` and `NO_SEARCH_NOTE` from the trial script quoted in the appendix of this plan.
- `app.ai.parse`:
  - `class Span(BaseModel)`: `text: str`, `strong: bool = False`, `em: bool = False`, `href: str | None = None`, `cite: int | None = None` (a citation marker: `text` is the number as a string, `href` the source).
  - `class Block(BaseModel)`: `type: Literal["heading", "paragraph", "list"]`, `spans: list[Span] = []` (heading, paragraph), `items: list[list[Span]] = []` (list).
  - `class Source(BaseModel)`: `n: int`, `url: str`, `title: str`.
  - `class ParsedOverview(BaseModel)`: `blocks: list[Block]`, `sources: list[Source]`; method `plain_text() -> str` (all span text joined, blocks separated by a newline; used for validation and later for #391).
  - `@dataclass(frozen=True) class Piece`: `text: str`, `citations: tuple[tuple[str, str], ...] = ()` (url, title): one text block of the API response.
  - `is_trusted(url: str) -> bool`
  - `parse(pieces: Sequence[Piece]) -> ParsedOverview`

Rules the tests pin:
- Pieces are concatenated. After each piece's text come its citation markers, one per distinct trusted citation URL, numbered by first appearance across the whole answer; an untrusted citation gets no marker and no source.
- Blocks are separated by blank lines. `#` to `####` at line start is a heading (one level: the page has one heading style). A block whose every line starts with `- ` or `* ` is a list. Anything else is a paragraph, its lines joined with one space.
- Inline: `**strong**`, `*em*`, `[label](url)`. The URL may contain balanced parentheses. A link's label is plain text (any `*` in it is dropped). An unclosed marker is literal text.
- A link whose URL is not trusted becomes its label as plain text.
- Everything else (HTML, images `![x](y)`, tables, code fences, headings deeper than four) is literal text.
- Empty input → no blocks, no sources. Never raises on any string.

- [ ] **Step 1: Write the failing tests**

```python
def one(text: str) -> ParsedOverview: return parse([Piece(text)])
def spans(text: str) -> list[tuple]: return [(s.text, s.strong, s.em, s.href) for s in one(text).blocks[0].spans]
W = "https://en.wikipedia.org/wiki/"

def test_headings_paragraphs_and_lists() -> None:
    doc = one("## The Pleiades\n\nA young\ncluster.\n\n- one\n- two **bold**\n\n#### Deep")
    assert [b.type for b in doc.blocks] == ["heading", "paragraph", "list", "heading"]
    assert doc.blocks[1].spans[0].text == "A young cluster."
    assert [[s.text for s in item] for item in doc.blocks[2].items] == [["one"], ["two ", "bold"]]
    assert doc.blocks[2].items[1][1].strong

def test_strong_em_and_a_trusted_link() -> None:
    assert spans(f"**M 45** is *young*, see [the article]({W}Pleiades).") == [
        ("M 45", True, False, None), (" is ", False, False, None), ("young", False, True, None),
        (", see ", False, False, None), ("the article", False, False, f"{W}Pleiades"), (".", False, False, None)]

@pytest.mark.parametrize("tail", [")", ").", ") and more", ")]"])
def test_a_url_with_parentheses_is_kept_whole(tail: str) -> None:
    doc = one(f"([Maia]({W}Maia_(star){tail}")
    link = next(s for s in doc.blocks[0].spans if s.href)
    assert link.href == f"{W}Maia_(star)" and link.text == "Maia"

@pytest.mark.parametrize("url", ["http://en.wikipedia.org/wiki/X", "javascript:alert(1)", "https://wikipedia.org.evil.example/x",
    "https://evilwikipedia.org/x", "https://example.com/?u=https://nasa.gov", "//nasa.gov/x", "https://user@evil.example@nasa.gov/x", ""])
def test_a_link_off_the_list_becomes_its_text(url: str) -> None:
    doc = one(f"see [here]({url}) now")
    assert all(s.href is None for s in doc.blocks[0].spans)
    assert doc.plain_text() == "see here now"

@pytest.mark.parametrize("url", [f"{W}M45", "https://science.nasa.gov/x", "https://www.eso.org/public/", "https://simbad.cds.unistra.fr/simbad/sim-id?Ident=M45",
    "https://arxiv.org/abs/1234.5678", "https://NASA.gov/x", "https://esahubble.org:443/images/"])
def test_trusted_hosts_and_their_subdomains(url: str) -> None:
    assert is_trusted(url)

def test_citations_become_numbered_markers_and_sources() -> None:
    doc = parse([Piece("M 45 is close", ((f"{W}Pleiades", "Pleiades - Wikipedia"),)), Piece(" and young", ((f"{W}Pleiades", "Pleiades - Wikipedia"), ("https://science.nasa.gov/m45", "M45"))),
                 Piece(". Sold", (("https://shop.example/m45", "Buy"),)), Piece(" here.")])
    texts = [(s.text, s.cite, s.href) for s in doc.blocks[0].spans]
    assert texts == [("M 45 is close", None, None), ("1", 1, f"{W}Pleiades"), (" and young", None, None), ("1", 1, f"{W}Pleiades"),
                     ("2", 2, "https://science.nasa.gov/m45"), (". Sold here.", None, None)]
    assert [(s.n, s.url, s.title) for s in doc.sources] == [(1, f"{W}Pleiades", "Pleiades - Wikipedia"), (2, "https://science.nasa.gov/m45", "M45")]
    assert doc.plain_text() == "M 45 is close and young. Sold here."   # markers are not prose

@pytest.mark.parametrize("text", ["<script>alert(1)</script>", "<a href='https://nasa.gov'>x</a>", f"![pic]({W}x.jpg)", "| a | b |\n|---|---|\n| 1 | 2 |",
    "```\ncode\n```", "**never closed", "*", "[label](", "[label]", "##### too deep", "a" * 200_000, "[x](" + "(" * 5000])
def test_anything_else_is_literal_and_nothing_raises(text: str) -> None:
    doc = one(text)
    every = [s for b in doc.blocks for s in [*b.spans, *(x for i in b.items for x in i)]]
    assert every and all(s.href is None and not s.strong and not s.em for s in every)
    assert all(b.type == "paragraph" for b in doc.blocks)

def test_html_and_an_image_keep_their_characters() -> None:
    assert one("<script>alert(1)</script>").plain_text() == "<script>alert(1)</script>"
    assert one(f"![pic]({W}x.jpg)").plain_text() == f"![pic]({W}x.jpg)"   # an image is never drawn or linked

def test_empty_and_blank() -> None:
    assert parse([]) == ParsedOverview(blocks=[], sources=[]) == one("  \n\n ")

def test_the_prompt_names_the_search_rule_only_when_search_is_on() -> None:
    assert "web search tool" in system_prompt(True) and "web search tool" not in system_prompt(False)
    assert "350 to 600" in system_prompt(False) and len(TRUSTED_SITES) == 10 and MAX_SEARCHES == 4
```

A `[label](url)` directly after a `!` is an image in Markdown: the whole of it stays literal text, trusted URL or not, so nothing the model writes can become a picture or a link in disguise.

- [ ] **Step 2: Run and see them fail**

Run: `cd backend && .venv/bin/pytest tests/test_ai_parse.py -q`
Expected: `No module named 'app.ai.parse'`.

- [ ] **Step 3: Implement `prompt.py` and `parse.py`**

Parse inline text with a hand-written scanner (one pass over the characters, a depth counter for parentheses in URLs), not nested regular expressions: the 200,000-character and 5,000-parenthesis cases must stay linear. Carry citation markers through block and inline parsing as two private-use characters around the number, so they survive the Markdown split and can never be typed by the model's visible text; strip any that appear in the input first. `is_trusted`: `urllib.parse.urlsplit`, scheme exactly `https`, `hostname` lower-cased equal to a trusted site or ending with `"." + site`.

- [ ] **Step 4: Run and see them pass**

Run: `cd backend && .venv/bin/pytest tests/test_ai_parse.py -q`

- [ ] **Step 5: Commit**

```bash
git add backend/app/ai/prompt.py backend/app/ai/parse.py backend/tests/test_ai_parse.py
git commit -m "feat: the overview prompt and the parser that keeps only trusted links (#385)"
```

### Task 4: The writer

**Files:**
- Create: `backend/app/ai/writer.py`
- Test: `backend/tests/test_ai_writer.py`, `backend/tests/fixtures/ai/stream-plain.sse` (hand-written, about 15 lines)

**Interfaces:**
- Consumes: `facts.LabelFact`, `facts_text`; `prompt.system_prompt`, `TRUSTED_SITES`, `MAX_SEARCHES`; `parse.Piece`, `parse`, `ParsedOverview`; `prices.Usage`; `anthropic`.
- Produces:
  - `FailureCode = Literal["no_key", "key_refused", "no_credits", "search_disabled", "model_unavailable", "rate_limited", "refused", "timed_out", "unreachable", "empty", "incomplete", "other"]`
  - `ACCOUNT_FAILURES: frozenset[FailureCode]` = the first five.
  - `FAILURE_SENTENCES: dict[FailureCode, str]`, exactly:
    - `no_key`: "No Claude API key is saved."
    - `key_refused`: "Anthropic refused the Claude API key."
    - `no_credits`: "The Claude account has no credits left."
    - `search_disabled`: "Web search is switched off for this Claude account. Allow it in the Claude Console, or switch web search off here."
    - `model_unavailable`: "The chosen Claude model is not available to this key."
    - `rate_limited`: "Anthropic is limiting requests from this key at the moment."
    - `refused`: "Claude declined to write this overview."
    - `timed_out`: "Writing the overview took too long."
    - `unreachable`: "Anthropic could not be reached."
    - `empty`: "Claude returned no text."
    - `incomplete`: "Claude's answer was cut short or left out most of the labelled objects."
    - `other`: "The overview could not be written."
  - `class OverviewFailure(Exception)`: `code: FailureCode`; property `account -> bool`; property `sentence -> str`; `partial: Usage | None = None` (usage seen in a response that never completed).
  - `@dataclass(frozen=True) class WriteRequest`: `api_key: str | None`, `model: str`, `web_search: bool`, `picture: bytes` (JPEG), `facts: Sequence[LabelFact]`, `calibration: Calibration | None`.
  - `@dataclass(frozen=True) class Written`: `markdown: str`, `overview: ParsedOverview`, `model: str` (as the API reported it).
  - `OnUsage = Callable[[str, Usage, bool], None]` (model, usage of one response, whether that response completed the overview).
  - `class OverviewWriter(Protocol)`: `async def write(self, request: WriteRequest, on_usage: OnUsage) -> Written`
  - `Sender = Callable[[str, dict[str, Any]], Awaitable[anthropic.types.Message]]` (api key, request params).
  - `class Interrupted(Exception)`: `partial: Usage | None`; raised by a sender whose stream ended early.
  - `class ClaudeWriter`: `__init__(self, send: Sender | None = None, deadline_seconds: float = 300.0)`; `write` as the protocol. `send=None` uses `sdk_send`.
  - `async def sdk_send(api_key: str, params: dict[str, Any]) -> Message`: `AsyncAnthropic(api_key=api_key)` as an async context manager, `client.messages.stream(**params)`, `await stream.get_final_message()`. If the stream is cancelled or raises `anthropic.APIConnectionError` after a message has started, raise `Interrupted` carrying `usage_of(stream.current_message_snapshot)` (None when there is no snapshot).
  - `usage_of(message: Message) -> Usage`: `input_tokens`, `cache_creation_input_tokens` → `cache_write_tokens`, `cache_read_input_tokens`, `output_tokens`, `server_tool_use.web_search_requests` → `searches`; a missing or None field is 0.
  - `async def list_models(api_key: str) -> list[anthropic.types.ModelInfo]`: every page of `client.models.list(limit=1000)`.

Behaviour of `ClaudeWriter.write`:
- `api_key` None or blank → `OverviewFailure("no_key")` before anything is sent.
- Params: `model`, `max_tokens=16000`, `system=system_prompt(web_search)`, `output_config={"effort": "medium"}`, `messages=[{"role": "user", "content": [image block (base64, `image/jpeg`), text block (`facts_text`)]}]`, and with search on `tools=[{"type": "web_search_20260318", "name": "web_search", "max_uses": 4, "allowed_domains": [...TRUSTED_SITES]}]`. No `thinking`, no sampling parameters, no `tools` key with search off.
- Loop under one `asyncio.timeout(deadline_seconds)`: send; call `on_usage(message.model, usage_of(message), completed)`; on `stop_reason == "pause_turn"` append `{"role": "assistant", "content": message.content}` and send again, at most 5 resumes, then `OverviewFailure("incomplete")`.
- The final message: `refusal` → `refused`; `max_tokens` → `incomplete`; else build `Piece`s from the `text` blocks in order (citations of type `web_search_result_location` give url and title), `parse`, and check: `plain_text()` blank → `empty`; fewer than half of the facts' names found in `plain_text()` (case-insensitive substring) → `incomplete`. `completed` passed to `on_usage` is True only for a final message that passes all of this, so validate before calling `on_usage` for the last response.
- `markdown` is the pieces' text joined.
- Errors → codes, most specific first: `TimeoutError` (the deadline) → `timed_out`; `Interrupted` → `unreachable` with its `partial` (or `timed_out` when the deadline fired while the sender was unwinding); `AuthenticationError`, `PermissionDeniedError` → `key_refused`; `NotFoundError` → `model_unavailable`; `RateLimitError` → `rate_limited`; `APIStatusError` with `status_code == 402` or `type == "billing_error"`, or whose `api_message` contains "credit balance" → `no_credits`; `BadRequestError` whose `api_message` contains "web search" → `search_disabled`; `APIConnectionError` (which includes `APITimeoutError`) → `unreachable`; any other `APIError` → `other`. The two substring checks exist because the API gives those cases no class or code of their own; anything they miss lands in `other`, which is safe. Every mapped error is logged once with `log.warning(..., exc_info=True)` and the code, never the key.

- [ ] **Step 1: Write the failing tests**

Helpers in the test file: `message(text=..., stop="end_turn", citations=None, usage=..., searches=0)` builds a real `anthropic.types.Message` with `Message.model_validate({...})`; `Recorder` collects `on_usage` calls; `sender(*results)` returns a `Sender` that pops results in order (returning a Message or raising an exception) and records the params it was given; `status_error(cls, status, type_, text)` builds an SDK error with `httpx2.Response(status, request=httpx2.Request("POST", "https://api.anthropic.com/v1/messages"))` and `body={"type": "error", "error": {"type": type_, "message": text}}`. `REQ` is a `WriteRequest` with key `"k"`, model `"claude-sonnet-5-6"`, search on, picture `b"\xff\xd8jpeg"`, two facts (`M 45`, `Merope`), no calibration.

```python
async def test_the_request_is_what_the_spec_says() -> None:
    send = sender(message("M 45 and Merope."))
    await ClaudeWriter(send).write(REQ, Recorder())
    key, params = send.calls[0]
    assert key == "k" and params["model"] == "claude-sonnet-5-6" and params["max_tokens"] == 16000
    assert params["output_config"] == {"effort": "medium"} and "thinking" not in params and "temperature" not in params
    assert params["tools"] == [{"type": "web_search_20260318", "name": "web_search", "max_uses": 4, "allowed_domains": list(TRUSTED_SITES)}]
    image, text = params["messages"][0]["content"]
    assert image["source"] == {"type": "base64", "media_type": "image/jpeg", "data": base64.standard_b64encode(b"\xff\xd8jpeg").decode()}
    assert text["text"].startswith("Labelled objects (2):") and "web search tool" in params["system"]

async def test_search_off_sends_no_tools() -> None:
    send = sender(message("M 45 and Merope."))
    await ClaudeWriter(send).write(dataclasses.replace(REQ, web_search=False), Recorder())
    assert "tools" not in send.calls[0][1] and "web search tool" not in send.calls[0][1]["system"]

async def test_a_good_answer_is_parsed_and_charged_once_as_completed() -> None:
    rec = Recorder()
    got = await ClaudeWriter(sender(message("## M 45\n\nMerope is here.", citations=[("https://en.wikipedia.org/wiki/Pleiades", "Pleiades")],
                                             usage=(1000, 200), searches=2))).write(REQ, rec)
    assert got.markdown == "## M 45\n\nMerope is here." and got.model == "claude-sonnet-5-6"
    assert got.overview.sources[0].url.endswith("/Pleiades")
    assert rec.calls == [("claude-sonnet-5-6", Usage(input_tokens=1000, output_tokens=200, searches=2), True)]

async def test_a_paused_turn_is_resumed_with_the_assistant_content_and_each_response_is_charged() -> None:
    paused = message("", stop="pause_turn", usage=(500, 10), searches=1)
    send = sender(paused, message("M 45 and Merope.", usage=(900, 100)))
    rec = Recorder()
    await ClaudeWriter(send).write(REQ, rec)
    assert send.calls[1][1]["messages"][1] == {"role": "assistant", "content": paused.content}
    assert [c[2] for c in rec.calls] == [False, True] and rec.calls[0][1].searches == 1

async def test_six_pauses_give_up() -> None:
    send = sender(*[message("", stop="pause_turn")] * 6)
    with pytest.raises(OverviewFailure) as failed:
        await ClaudeWriter(send).write(REQ, Recorder())
    assert failed.value.code == "incomplete" and len(send.calls) == 6

@pytest.mark.parametrize("final, code", [(message("", stop="refusal"), "refused"), (message("M 45 and", stop="max_tokens"), "incomplete"),
    (message("   "), "empty"), (message("Only about something else entirely."), "incomplete")])
async def test_a_bad_final_answer_fails_and_is_still_charged_as_not_completed(final, code) -> None:
    rec = Recorder()
    with pytest.raises(OverviewFailure) as failed:
        await ClaudeWriter(sender(final)).write(REQ, rec)
    assert failed.value.code == code and not failed.value.account and [c[2] for c in rec.calls] == [False]

async def test_half_the_labels_is_enough_and_case_does_not_matter() -> None:
    await ClaudeWriter(sender(message("All about merope."))).write(REQ, Recorder())

@pytest.mark.parametrize("error, code, account", [
    (status_error(anthropic.AuthenticationError, 401, "authentication_error", "invalid x-api-key SECRET"), "key_refused", True),
    (status_error(anthropic.PermissionDeniedError, 403, "permission_error", "no"), "key_refused", True),
    (status_error(anthropic.NotFoundError, 404, "not_found_error", "model: claude-x"), "model_unavailable", True),
    (status_error(anthropic.RateLimitError, 429, "rate_limit_error", "slow down"), "rate_limited", False),
    (status_error(anthropic.BadRequestError, 400, "invalid_request_error", "Your credit balance is too low to access the API"), "no_credits", True),
    (status_error(anthropic.APIStatusError, 402, "billing_error", "pay"), "no_credits", True),
    (status_error(anthropic.BadRequestError, 400, "invalid_request_error", "Web search is not enabled for this organization"), "search_disabled", True),
    (status_error(anthropic.BadRequestError, 400, "invalid_request_error", "messages: something else"), "other", False),
    (status_error(anthropic.InternalServerError, 500, "api_error", "boom"), "other", False),
    (anthropic.APIConnectionError(request=httpx2.Request("POST", "https://api.anthropic.com/v1/messages")), "unreachable", False),
    (Interrupted(Usage(input_tokens=700)), "unreachable", False),
])
async def test_errors_map_to_fixed_codes_and_say_nothing_of_theirs(error, code, account, caplog) -> None:
    with caplog.at_level(logging.DEBUG), pytest.raises(OverviewFailure) as failed:
        await ClaudeWriter(sender(error)).write(dataclasses.replace(REQ, api_key="sk-KEY"), Recorder())
    assert (failed.value.code, failed.value.account) == (code, account)
    assert failed.value.sentence == FAILURE_SENTENCES[code] and "SECRET" not in failed.value.sentence
    assert "sk-KEY" not in caplog.text
    if isinstance(error, Interrupted):
        assert failed.value.partial == Usage(input_tokens=700)

async def test_no_key_fails_before_anything_is_sent() -> None:
    send = sender()
    for key in (None, "", "  "):
        with pytest.raises(OverviewFailure) as failed:
            await ClaudeWriter(send).write(dataclasses.replace(REQ, api_key=key), Recorder())
        assert failed.value.code == "no_key" and failed.value.account
    assert send.calls == []

async def test_the_deadline_stops_a_slow_run_and_keeps_what_was_charged() -> None:
    async def slow(key, params):
        if not slow.calls:
            slow.calls.append(1)
            return message("", stop="pause_turn", usage=(400, 5))
        await asyncio.sleep(30)
    slow.calls = []
    rec = Recorder()
    with pytest.raises(OverviewFailure) as failed:
        await ClaudeWriter(slow, deadline_seconds=0.05).write(REQ, rec)
    assert failed.value.code == "timed_out" and len(rec.calls) == 1 and rec.calls[0][2] is False

def test_every_code_has_a_sentence_and_the_account_set_is_the_spec_s() -> None:
    assert set(FAILURE_SENTENCES) == set(get_args(FailureCode))
    assert ACCOUNT_FAILURES == {"no_key", "key_refused", "no_credits", "search_disabled", "model_unavailable"}

def test_usage_of_reads_every_counter_and_copes_with_missing_ones() -> None:
    full = message("x", usage=(10, 20), searches=3, cache=(4, 5))
    assert usage_of(full) == Usage(input_tokens=10, cache_write_tokens=4, cache_read_tokens=5, output_tokens=20, searches=3)
    assert usage_of(message("x", usage=(1, 2))).searches == 0

async def test_the_real_sdk_path_over_a_mock_transport(monkeypatch) -> None:
    # sdk_send is the only code that touches the SDK's stream; run it against a canned SSE body.
    body = (FIXTURES / "stream-plain.sse").read_bytes()
    seen = {}
    def handler(request: httpx2.Request) -> httpx2.Response:
        seen["key"] = request.headers["x-api-key"]; seen["json"] = json.loads(request.content)
        return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=body)
    monkeypatch.setattr(writer, "_http_client", lambda: anthropic.DefaultAsyncHttpxClient(transport=httpx2.MockTransport(handler)))
    got = await ClaudeWriter().write(REQ, Recorder())
    assert got.markdown == "M 45 and Merope." and seen["key"] == "k" and seen["json"]["stream"] is True
```

`stream-plain.sse` is the minimal event sequence for one text answer "M 45 and Merope.": `message_start` (with `usage.input_tokens` 12), `content_block_start` (text), one `content_block_delta` (`text_delta`), `content_block_stop`, `message_delta` (`stop_reason` `end_turn`, `usage.output_tokens` 6), `message_stop`. `writer._http_client()` returns None by default (the SDK's own client) and exists as the test's seam; `sdk_send` passes it as `http_client=` only when it is not None. The async tests use the suite's existing asyncio mode; check `backend/pyproject.toml` for how the other async tests are marked and follow it.

- [ ] **Step 2: Run and see them fail**

Run: `cd backend && .venv/bin/pytest tests/test_ai_writer.py -q`
Expected: `No module named 'app.ai.writer'`.

- [ ] **Step 3: Implement `writer.py`**

- [ ] **Step 4: Run and see them pass**

Run: `cd backend && .venv/bin/pytest tests/test_ai_writer.py tests/test_ai_parse.py tests/test_ai_facts.py -q`

- [ ] **Step 5: Commit**

```bash
git add backend/app/ai/writer.py backend/tests/test_ai_writer.py backend/tests/fixtures/ai/stream-plain.sse
git commit -m "feat: the writer that asks Claude for an overview and names every failure (#385)"
```

### Task 5: Recorded real answers (spends about $0.35 of the owner's Claude credit; do it only with the owner's go)

**Files:**
- Create: `backend/scripts/record_ai_fixtures.py`, `backend/tests/fixtures/ai/overview-search.json`, `backend/tests/fixtures/ai/overview-plain.json`, `backend/tests/test_ai_recorded.py`
- Modify: `Makefile` (target `record-ai-fixtures`), `CLAUDE.md` (Commands block; and in Hard rules, next to the nova line: "Never call Anthropic during tests. Use the recorded answers in `backend/tests/fixtures/ai/`.")

**Interfaces:**
- `make record-ai-fixtures DATA=<data dir> IMAGE=<image id> [OUT=dir]` runs `python -m scripts.record_ai_fixtures`, which reads the image's preview and labels read-only from `DATA`, takes the key from `ANTHROPIC_API_KEY` (never an argument), runs `ClaudeWriter` once with search and once without (model `claude-sonnet-5-6`), and writes each run's API messages as JSON: a list of `message.model_dump(mode="json")`, with every `encrypted_content` and `encrypted_index` value replaced by `"…"` and the image never included. It prints each run's cost from `TABLE`.
- The recording wraps `sdk_send` to keep the messages; it does not add a hook to `ClaudeWriter`.

- [ ] **Step 1: Write the script and the make target** (no test drives the script itself: it is the recording tool, as `record_nova_fixtures.py` is).

- [ ] **Step 2: Record** on the dev data's Pleiades photo (`0f06efcf-5a31-4099-9e74-b5cadd59d034`) with the key from `~/.anthropic-key`:

Run: `ANTHROPIC_API_KEY="$(tr -d '[:space:]' < ~/.anthropic-key)" make record-ai-fixtures DATA=$PWD/data IMAGE=0f06efcf-5a31-4099-9e74-b5cadd59d034`
Expected: two files under `backend/tests/fixtures/ai/`, a printed cost of roughly $0.03 and $0.3. Read both files before committing: no key, no path, no image bytes.

- [ ] **Step 3: Write the replay tests**

```python
@pytest.mark.parametrize("name, search", [("overview-search.json", True), ("overview-plain.json", False)])
async def test_a_recorded_answer_goes_through_the_writer(name: str, search: bool) -> None:
    messages = [Message.model_validate(m) for m in json.loads((FIXTURES / name).read_text())]
    rec = Recorder()
    got = await ClaudeWriter(sender(*messages)).write(dataclasses.replace(PLEIADES, web_search=search), rec)
    assert rec.calls[-1][2] is True and len(rec.calls) == len(messages)
    assert 300 <= len(got.overview.plain_text().split()) <= 800
    hrefs = [s.href for b in got.overview.blocks for s in [*b.spans, *(x for i in b.items for x in i)] if s.href]
    assert hrefs and all(is_trusted(h) for h in hrefs)
    assert all(fact.name.lower() in got.overview.plain_text().lower() for fact in PLEIADES.facts[:3])
    if search:
        assert got.overview.sources and sum(c[1].searches for c in rec.calls) >= 1
```

`PLEIADES` is a `WriteRequest` whose facts are that photo's labels, written out in the test file as literals (so the test does not read `data/`).

- [ ] **Step 4: Run** `cd backend && .venv/bin/pytest tests/test_ai_recorded.py -q`. A failure here is a finding about the parser or the validation against real output: fix the code, not the fixture.

- [ ] **Step 5: Commit**

```bash
git add backend/scripts/record_ai_fixtures.py backend/tests/fixtures/ai/overview-search.json backend/tests/fixtures/ai/overview-plain.json backend/tests/test_ai_recorded.py Makefile CLAUDE.md
git commit -m "test: recorded Claude answers replayed through the writer (#385)"
```

### Task 6: The model list route, and the docs

**Files:**
- Create: `backend/app/api/ai.py`
- Modify: `backend/app/models.py` (`AiModelOut`), `backend/app/main.py` (include the router; `app.state.ai_models = list_models`), `backend/app/api/deps.py` (a dependency returning `app.state.ai_models`), `docs/SPEC.md` (§ 8), `docs/INSTALL.md` (one paragraph: what is sent to Anthropic once the feature is on, that the key needs credits, that web search must be allowed in the Claude Console)
- Test: `backend/tests/test_ai_api.py`

**Interfaces:**
- Consumes: `writer.list_models`, `OverviewFailure`/`FAILURE_SENTENCES`, `prices.TABLE`, `Settings.anthropic_api_key`.
- `class AiModelOut(BaseModel)`: `id: str`, `name: str`, `web_search: bool`, `input_usd_per_mtok: float | None`, `output_usd_per_mtok: float | None`.
- `GET /api/ai/models` (owner only, like `/api/config`) → `list[AiModelOut]`: the key's models with `lifecycle == "active"` and `capabilities.image_input.supported`, in the API's order (newest first). `web_search` from `capabilities.server_tools.web_search.supported`; `capabilities` None → the model is left out. Prices from `TABLE.price_of(id)`; both null when the table does not know the model.
- Failures, as `{"detail": sentence}`: no key → 409 `FAILURE_SENTENCES["no_key"]`; `AuthenticationError`/`PermissionDeniedError` → 409 `FAILURE_SENTENCES["key_refused"]`; anything else from the SDK → 502 "The list of models could not be loaded from Anthropic." Logged with `exc_info`, never the key.
- No caching in this PR (the config page asks once per visit).

- [ ] **Step 1: Write the failing tests** (with `owner_client` from `test_config_api.py`; move it to `conftest.py` if importing across test modules is not already done there)

```python
def info(id_, name, *, image=True, search=True, lifecycle="active"):
    return ModelInfo.model_validate({"type": "model", "id": id_, "display_name": name, "created_at": "2026-01-01T00:00:00Z", "lifecycle": lifecycle,
        "capabilities": {..., "image_input": {"supported": image}, "server_tools": {"supported": search, "web_search": {"supported": search}, "code_execution": {"supported": True}}}})

def test_the_models_the_key_can_use_with_prices(tmp_path, monkeypatch) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        client.put("/api/config", json={"anthropic_api_key": "sk-KEY"})
        seen = []
        async def lister(key): seen.append(key); return [info("claude-sonnet-5-6", "Claude Sonnet 5.6"), info("claude-next-9", "Claude Next 9", search=False),
            info("claude-text-1", "Text only", image=False), info("claude-old-1", "Old", lifecycle="deprecated")]
        client.app.state.ai_models = lister
        got = client.get("/api/ai/models")
        assert got.status_code == 200 and seen == ["sk-KEY"] and "sk-KEY" not in got.text
        assert got.json() == [
            {"id": "claude-sonnet-5-6", "name": "Claude Sonnet 5.6", "web_search": True, "input_usd_per_mtok": 2.0, "output_usd_per_mtok": 10.0},
            {"id": "claude-next-9", "name": "Claude Next 9", "web_search": False, "input_usd_per_mtok": None, "output_usd_per_mtok": None}]

def test_no_key_and_a_refused_key_and_an_outage(tmp_path, monkeypatch, caplog) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        assert client.get("/api/ai/models").status_code == 409
        assert client.get("/api/ai/models").json() == {"detail": "No Claude API key is saved."}
        client.put("/api/config", json={"anthropic_api_key": "sk-KEY"})
        for error, status, sentence in ((status_error(anthropic.AuthenticationError, 401, "authentication_error", "bad SECRET"), 409, "Anthropic refused the Claude API key."),
                                        (anthropic.APIConnectionError(request=REQUEST), 502, "The list of models could not be loaded from Anthropic.")):
            async def lister(key, error=error): raise error
            client.app.state.ai_models = lister
            with caplog.at_level(logging.DEBUG):
                got = client.get("/api/ai/models")
            assert (got.status_code, got.json()) == (status, {"detail": sentence})
            assert "SECRET" not in got.text and "sk-KEY" not in caplog.text

def test_the_route_is_the_owners(tmp_path, monkeypatch) -> None:
    with owner_client(tmp_path, monkeypatch) as client:
        client.cookies.clear()
        assert client.get("/api/ai/models").status_code == 401
```

Fill `capabilities` in `info` with the full object the Models API documents (every key is required by the SDK's type); build it once from `ModelInfo`'s schema.

- [ ] **Step 2: Run and see them fail**

Run: `cd backend && .venv/bin/pytest tests/test_ai_api.py -q`
Expected: 404 on `/api/ai/models`.

- [ ] **Step 3: Implement** the route, the model, the dependency and the wiring.

- [ ] **Step 4: Docs.** SPEC § 8: `GET /api/ai/models` and its three failures. SPEC § 7's AI paragraph: one sentence that the writer exists and nothing calls it yet. INSTALL: the paragraph named above.

- [ ] **Step 5: Run everything**

Run: `make lint test`
Expected: clean and green.

- [ ] **Step 6: Commit**

```bash
git add backend/app/api/ai.py backend/app/api/deps.py backend/app/main.py backend/app/models.py backend/tests/test_ai_api.py docs/SPEC.md docs/INSTALL.md
git commit -m "feat: the owner's list of Claude models with prices (#385)"
```

## After the last task

- `make lint test`; `make e2e` is not needed (no page changed).
- No manual smoke test is possible yet (nothing visible). The PR body says so, and gives: the image size from Task 1, the cost of Task 5's recording, and that the real SDK path was exercised by Task 5's recording run and by the mock-transport test.
- Open the PR as `feat: the AI overview's writer, parser and model list (#385, part 2 of 6)`, body `Part of #385`, and stop for the owner before merging.

## Appendix: the trial's prompt (copy verbatim into `prompt.py`)

`SYSTEM`:

> You write the overview a visitor reads next to an astrophotograph in an online gallery.
>
> The readers are amateur astronomers and curious newcomers who want to understand what they are looking at. You are given the annotated photograph and the list of objects its owner labelled, taken from a plate solution, so the identifications are reliable: trust the list over anything you think you see.
>
> Write an overview of the photograph's content:
> - Open with two or three sentences on what this part of the sky is and why it is interesting.
> - Cover every labelled object. Group objects that belong together (the named stars of one cluster, the parts of one nebula complex) the way an encyclopedia would treat them in a single article, and say what each group is, how far away, how big, and anything a curious person would enjoy knowing. Mention each labelled object by the name on the list at least once.
> - Where it helps, say where in the frame something is, so the reader can find it.
> - Do not comment on the photograph's quality, processing or equipment, and do not address the photographer.
> - Give facts you are confident of. Leave out a number rather than guess it.
>
> Format: Markdown, short headed sections (## headings), plain paragraphs, no tables, 350 to 600 words. Link to authoritative sources (NASA, ESA, ESO, NOIRLab, university and observatory pages, SIMBAD or NED, Wikipedia) with ordinary Markdown links where a reader would want to read more.

`SEARCH_NOTE` (appended after a blank line when search is on):

> You have a web search tool. Use it to check the facts you state (distances, sizes, discovery, physical nature) and to find the pages you link to. Only link to pages that came back from a search; never write a URL from memory.

`NO_SEARCH_NOTE` (appended after a blank line when search is off):

> You cannot look anything up. Only link to a page whose address you are certain of, such as the English Wikipedia article of a well-known object; otherwise name the source without a link.
