"""Owner routes for the AI overview (#385): the models the saved key can use, the photos
that have no overview yet, and the account notice."""

from __future__ import annotations

import logging
from datetime import UTC, datetime

import anthropic
from fastapi import APIRouter, Depends, HTTPException, status

from ..ai.budget import likely_cost_usd
from ..ai.overview_worker import Refused
from ..ai.prices import TABLE
from ..ai.writer import EFFORT, FAILURE_SENTENCES
from ..models import AiMissingOut, AiModelOut, AiQueuedOut, AiStatusOut
from .deps import AiModelsDep, AiWorkerDep, DbDep, SettingsDep, require_owner

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/ai", tags=["ai"], dependencies=[Depends(require_owner)])

MODELS_NOT_LOADED = "The list of models could not be loaded from Anthropic."


def _supports(capabilities: object, *path: str) -> bool:
    """Whether a capability is listed as supported. The SDK does not validate what the API
    sent, so any step of the path may be missing: that counts as not supported."""
    node: object = capabilities
    for name in path:
        node = getattr(node, name, None)
    return getattr(node, "supported", None) is True


def _says_effort(model: object) -> bool:
    return getattr(getattr(model, "capabilities", None), "effort", None) is not None


def _takes_effort(model: object) -> bool:
    """Whether the model takes the writer's effort level: it says so for that level, or says
    it supports effort and lists no levels (an older shape of the reply)."""
    caps = getattr(model, "capabilities", None)
    level = getattr(getattr(caps, "effort", None), EFFORT, None)
    if level is None:
        return _supports(caps, "effort")
    return getattr(level, "supported", None) is True


@router.get("/models")
async def models(settings: SettingsDep, lister: AiModelsDep) -> list[AiModelOut]:
    """The key's current models that can read a picture and take the writer's effort
    setting, newest first, each with its price
    from the shipped table (null when the table does not know the model)."""
    key = settings.anthropic_api_key
    if not key:
        raise HTTPException(status.HTTP_409_CONFLICT, FAILURE_SENTENCES["no_key"])
    try:
        listed = await lister(key)
    except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as exc:
        log.warning("AI models: the key was refused", exc_info=exc)
        raise HTTPException(status.HTTP_409_CONFLICT, FAILURE_SENTENCES["key_refused"]) from exc
    except Exception as exc:
        # The SDK's own errors, and whatever it raises on a 200 reply that is no model list
        # (a proxy's page): either way the list is not there.
        log.warning("AI models: the list could not be loaded", exc_info=exc)
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, MODELS_NOT_LOADED) from exc
    readers = [
        model
        for model in listed
        if getattr(model, "lifecycle", None) == "active"
        and _supports(getattr(model, "capabilities", None), "image_input")
    ]
    # A model that does not take the effort the writer sends would refuse every photo with a
    # 400 that says nothing an owner can act on: it is not offered (#392). Only when no
    # model says anything about effort at all (a reply in a shape this version does not
    # read) is the list left as it is, and the log says so.
    takes_effort = [model for model in readers if _takes_effort(model)]
    if not any(_says_effort(model) for model in readers):
        if readers:
            log.warning(
                "AI models: none of the %d models says whether it takes an effort setting;"
                " offering them all",
                len(readers),
            )
        takes_effort = readers
    out: list[AiModelOut] = []
    for model in takes_effort:
        caps = getattr(model, "capabilities", None)
        model_id = getattr(model, "id", None)
        if not isinstance(model_id, str) or not model_id:
            continue
        name = getattr(model, "display_name", None)
        price, known = TABLE.price_of(model_id)
        out.append(
            AiModelOut(
                id=model_id,
                name=name if isinstance(name, str) and name else model_id,
                web_search=_supports(caps, "server_tools", "web_search"),
                input_usd_per_mtok=price.rates.input if known else None,
                output_usd_per_mtok=price.rates.output if known else None,
            )
        )
    if not out:
        # An empty picker would say nothing. A key always has models, so this is a reply in
        # a shape this version does not read.
        log.warning("AI models: none of the %d models listed can be offered", len(listed))
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, MODELS_NOT_LOADED)
    return out


@router.get("/missing")
async def missing(settings: SettingsDep, db: DbDep, ai_worker: AiWorkerDep) -> AiMissingOut:
    """How many published photos have no overview and none on the way, and what writing
    them will probably cost: the month's average per overview, or the trial's figure for the
    chosen model while nothing has been bought yet."""
    count = len(ai_worker.missing())
    each = likely_cost_usd(settings, db, datetime.now(UTC)) if count else 0.0
    return AiMissingOut(
        count=count, estimated_usd=round(count * each, 2), needs_export=ai_worker.needs_export()
    )


@router.post("/missing")
async def write_missing(ai_worker: AiWorkerDep) -> AiQueuedOut:
    """Queue them all, oldest first. The budget still decides for each as its turn comes:
    those it does not reach this month wait for the next."""
    try:
        queued = ai_worker.queue_missing()
        # Those left out because they must be exported again first, so that "write all"
        # does not pass over them without a word (#392).
        return AiQueuedOut(queued=queued, needs_export=ai_worker.needs_export())
    except Refused as refused:
        raise HTTPException(status.HTTP_409_CONFLICT, refused.sentence) from None


@router.get("/status")
async def ai_status(ai_worker: AiWorkerDep) -> AiStatusOut:
    """The one notice for the whole queue: an account problem (the key, the credits, web
    search, the model) that every photo would fail on alike."""
    return AiStatusOut(notice=ai_worker.notice)
