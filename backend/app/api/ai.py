"""Owner routes for the AI overview (#385). In this part: the models the saved key can use."""

from __future__ import annotations

import logging

import anthropic
from fastapi import APIRouter, Depends, HTTPException, status

from ..ai.prices import TABLE
from ..ai.writer import FAILURE_SENTENCES
from ..models import AiModelOut
from .deps import AiModelsDep, SettingsDep, require_owner

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/ai", tags=["ai"], dependencies=[Depends(require_owner)])

MODELS_NOT_LOADED = "The list of models could not be loaded from Anthropic."


@router.get("/models")
async def models(settings: SettingsDep, lister: AiModelsDep) -> list[AiModelOut]:
    """The key's current models that can read a picture, newest first, each with its price
    from the shipped table (null when the table does not know the model)."""
    key = settings.anthropic_api_key
    if not key:
        raise HTTPException(status.HTTP_409_CONFLICT, FAILURE_SENTENCES["no_key"])
    try:
        listed = await lister(key)
    except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as exc:
        log.warning("AI models: the key was refused", exc_info=exc)
        raise HTTPException(status.HTTP_409_CONFLICT, FAILURE_SENTENCES["key_refused"]) from exc
    except anthropic.APIError as exc:
        log.warning("AI models: the list could not be loaded", exc_info=exc)
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, MODELS_NOT_LOADED) from exc
    out: list[AiModelOut] = []
    for model in listed:
        caps = model.capabilities
        if model.lifecycle != "active" or caps is None or not caps.image_input.supported:
            continue
        price, known = TABLE.price_of(model.id)
        out.append(
            AiModelOut(
                id=model.id,
                name=model.display_name,
                web_search=caps.server_tools.web_search.supported,
                input_usd_per_mtok=price.rates.input if known else None,
                output_usd_per_mtok=price.rates.output if known else None,
            )
        )
    return out
