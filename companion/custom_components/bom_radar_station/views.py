"""Authenticated HTTP endpoints that serve only cached station data."""

from __future__ import annotations

import re
from http import HTTPStatus

from aiohttp import web

from homeassistant.components.http import HomeAssistantView
from homeassistant.core import HomeAssistant

from .const import DOMAIN
from .hub import HubBusy, StationHub, UnknownProduct
from .station import STANDARD_PRODUCT_ID, STATIC_LAYERS

FRAME_ID = re.compile(r"^\d{12}$")
NO_STORE = {"Cache-Control": "no-store"}


def _hub(hass: HomeAssistant) -> StationHub | None:
    hub = hass.data.get(DOMAIN)
    return hub if isinstance(hub, StationHub) else None


def _error(view: HomeAssistantView, status: HTTPStatus, code: str, message: str) -> web.Response:
    return view.json({"code": code, "message": message}, status_code=status, headers=NO_STORE)


def _not_found() -> web.Response:
    return web.Response(status=HTTPStatus.NOT_FOUND, headers=NO_STORE)


class StationCatalogueView(HomeAssistantView):
    """Which station products BOM is publishing now."""

    url = "/api/bom_radar_station/catalogue"
    name = "api:bom_radar_station:catalogue"

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass

    async def get(self, request: web.Request) -> web.Response:
        hub = _hub(self.hass)
        if hub is None:
            return _error(self, HTTPStatus.NOT_FOUND, "not_configured", "BOM Radar Station is not set up")
        try:
            catalogue = await hub.catalogue()
        except HubBusy as err:
            return _error(self, HTTPStatus.SERVICE_UNAVAILABLE, "busy", str(err))
        return self.json(catalogue, headers=NO_STORE)


class StationManifestView(HomeAssistantView):
    """Describe the cached frames for one product, fetching it on first use."""

    url = "/api/bom_radar_station/{product}/manifest"
    name = "api:bom_radar_station:manifest"

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass

    async def get(self, request: web.Request, product: str) -> web.Response:
        hub = _hub(self.hass)
        if hub is None:
            return _error(self, HTTPStatus.NOT_FOUND, "not_configured", "BOM Radar Station is not set up")
        if not STANDARD_PRODUCT_ID.match(product) or not hub.has_product(product):
            return _error(self, HTTPStatus.NOT_FOUND, "unknown_product",
                          f"{product} is not a standard BOM station rain product")
        try:
            manifest = await hub.manifest(product)
        except UnknownProduct:
            return _error(self, HTTPStatus.NOT_FOUND, "unknown_product",
                          f"{product} is not a standard BOM station rain product")
        except HubBusy as err:
            return _error(self, HTTPStatus.SERVICE_UNAVAILABLE, "busy", str(err))
        return self.json(manifest, headers=NO_STORE)


class StationFrameView(HomeAssistantView):
    """Serve one cached, immutable frame."""

    url = "/api/bom_radar_station/{product}/frames/{frame}.png"
    name = "api:bom_radar_station:frame"

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass

    async def get(self, request: web.Request, product: str, frame: str) -> web.Response:
        hub = _hub(self.hass)
        data = hub.frame(product, frame) if hub and FRAME_ID.match(frame) else None
        if data is None:
            return _not_found()
        return web.Response(
            body=data,
            content_type="image/png",
            headers={"Cache-Control": "private, max-age=86400, immutable"},
        )


class StationLayerView(HomeAssistantView):
    """Serve one cached static overlay (background, topography, range, locations)."""

    url = "/api/bom_radar_station/{product}/layers/{layer}.png"
    name = "api:bom_radar_station:layer"

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass

    async def get(self, request: web.Request, product: str, layer: str) -> web.Response:
        hub = _hub(self.hass)
        data = hub.layer(product, layer) if hub and layer in STATIC_LAYERS else None
        if data is None:
            return _not_found()
        return web.Response(
            body=data,
            content_type="image/png",
            headers={"Cache-Control": "private, max-age=3600"},
        )
