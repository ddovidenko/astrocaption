"""Record real Claude answers into tests/fixtures/ai/ (#385).

Usage (from backend/, or `make record-ai-fixtures DATA=<data dir> IMAGE=<image id> [OUT=dir]`):

    ANTHROPIC_API_KEY=... python -m scripts.record_ai_fixtures <data dir> <image id> [out dir]

It reads one image's annotated preview, labels and calibration from the data directory
(read-only: the database is opened in read-only mode and never migrated), runs the app's own
``ClaudeWriter`` twice (web search on, then off) and writes each run's API messages as JSON:
``overview-search.json`` and ``overview-plain.json``. Each run costs real money on the key's
account; the cost of both is printed.

The key comes from ``ANTHROPIC_API_KEY`` only and is never written anywhere. The picture is
not part of what is recorded, and the search results' encrypted payloads are cut out: the
tests replay the messages through the writer, which never reads them.

This is the only code outside the app that talks to Anthropic; the test suite never does.
"""

from __future__ import annotations

import asyncio
import json
import os
import sqlite3
import sys
from pathlib import Path
from typing import Any

from anthropic.types import Message

from app.ai.facts import LabelFact, label_facts
from app.ai.prices import TABLE, Usage
from app.ai.writer import ClaudeWriter, OverviewFailure, Progress, WriteRequest, sdk_send
from app.config import DEFAULT_AI_OVERVIEW_MODEL
from app.models import Annotations, Calibration, Label, SolveObject, StyleConfig

DEFAULT_OUT = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "ai"
_ENCRYPTED = ("encrypted_content", "encrypted_index", "signature")


def load(data: Path, image_id: str) -> tuple[bytes, list[LabelFact], Calibration | None]:
    """The picture, the labels as drawn and the field, read without touching the data dir."""
    db = sqlite3.connect(f"file:{data / 'astrocaption.sqlite'}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    try:
        image = db.execute(
            "SELECT width, height, calibration_json FROM images WHERE id = ?", (image_id,)
        ).fetchone()
        if image is None:
            raise SystemExit(f"no image {image_id} in {data}")
        objects = [
            SolveObject(
                id=row["id"],
                catalog_names=json.loads(row["catalog_names"]),
                type=row["type"],
                x=row["x"],
                y=row["y"],
                radius=row["radius"],
                kind=row["kind"],
            )
            for row in db.execute("SELECT * FROM objects WHERE image_id = ?", (image_id,))
        ]
        stored = db.execute(
            "SELECT style_json, labels_json, version FROM annotations WHERE image_id = ?",
            (image_id,),
        ).fetchone()
    finally:
        db.close()
    if stored is None:
        raise SystemExit(f"image {image_id} has no annotations")
    ann = Annotations(
        image_id=image_id,
        style=StyleConfig.model_validate_json(stored["style_json"]),
        labels=[Label.model_validate(label) for label in json.loads(stored["labels_json"])],
        version=stored["version"],
    )
    calibration = (
        Calibration.model_validate_json(image["calibration_json"])
        if image["calibration_json"]
        else None
    )
    picture = (data / "renders" / image_id / "annotated_preview.jpg").read_bytes()
    return picture, label_facts(ann, objects, image["width"], image["height"]), calibration


def scrub(value: Any) -> Any:
    """A message's JSON without the payloads only the API can read."""
    if isinstance(value, dict):
        return {k: "…" if k in _ENCRYPTED and v else scrub(v) for k, v in value.items()}
    if isinstance(value, list):
        return [scrub(item) for item in value]
    return value


async def record(request: WriteRequest, out: Path) -> float:
    messages: list[Message] = []

    async def keeping(api_key: str, params: dict[str, Any], progress: Progress) -> Message:
        message = await sdk_send(api_key, params, progress)
        messages.append(message)
        return message

    spent: list[float] = []

    def on_usage(model: str, usage: Usage, completed: bool, exact: bool) -> None:
        spent.append(TABLE.cost_usd(model, usage))

    try:
        written = await ClaudeWriter(keeping).write(request, on_usage)
    except OverviewFailure as failed:
        raise SystemExit(f"not recorded: {failed.sentence}") from failed
    out.write_text(
        json.dumps(
            [scrub(m.model_dump(mode="json")) for m in messages], indent=1, ensure_ascii=False
        )
        + "\n",
        encoding="utf-8",
    )
    words = len(written.overview.plain_text().split())
    print(f"{out.name}: {len(messages)} message(s), {words} words, ${sum(spent):.4f}")
    return sum(spent)


def main(argv: list[str]) -> int:
    if len(argv) not in (2, 3):
        print(__doc__)
        return 2
    key = os.environ.get("ANTHROPIC_API_KEY", "").strip()
    if not key:
        print("set ANTHROPIC_API_KEY to record (it is not read from anywhere else)")
        return 2
    data, image_id = Path(argv[0]), argv[1]
    out = Path(argv[2]) if len(argv) == 3 else DEFAULT_OUT
    out.mkdir(parents=True, exist_ok=True)
    picture, facts, calibration = load(data, image_id)
    print(f"{len(facts)} labels, a {len(picture) // 1024} kB picture; two runs follow")
    total = 0.0
    for name, search in (("overview-search.json", True), ("overview-plain.json", False)):
        request = WriteRequest(
            api_key=key,
            model=DEFAULT_AI_OVERVIEW_MODEL,
            web_search=search,
            picture=picture,
            facts=facts,
            calibration=calibration,
        )
        total += asyncio.run(record(request, out / name))
    print(f"total ${total:.4f}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
