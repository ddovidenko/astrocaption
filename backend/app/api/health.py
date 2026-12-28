from __future__ import annotations

from fastapi import APIRouter, Request

from .. import __version__
from ..models import HealthOut
from .deps import SettingsDep, is_authenticated

router = APIRouter(prefix="/api", tags=["health"])


@router.get("/health")
@router.head("/health", include_in_schema=False)  # uptime monitors probe with HEAD (#233)
async def health(request: Request, settings: SettingsDep) -> HealthOut:
    authenticated = is_authenticated(request, settings)
    return HealthOut(
        # A visitor is told the version only while the owner lets it show (#384): the header's
        # link reads it from here, so hiding it there alone would hide nothing.
        version=__version__ if settings.show_version or authenticated else None,
        site_title=settings.site_title,
        # Drawn above the gallery (#448), so a visitor is told it only while there is one.
        site_description=(
            settings.site_description if settings.public_gallery_enabled or authenticated else ""
        ),
        setup_required=settings.setup_required,
        authenticated=authenticated,
        public_gallery_enabled=settings.public_gallery_enabled,
        config_error=settings.config_error,
        locked=sorted(settings.locked_by),
    )
