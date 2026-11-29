"""BOM Radar Station: serve BOM's single-station radar products to BOM Radar Card.

Set up once per Home Assistant server. Each dashboard card chooses its own
station and range; the integration fetches only the products cards are showing.
"""

from __future__ import annotations

import json

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.typing import ConfigType

from .const import DOMAIN, LOGGER, TITLE
from .hub import StationHub
from .station import CATALOGUE_PATH, load_catalogue
from .views import StationCatalogueView, StationFrameView, StationLayerView, StationManifestView

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register the authenticated endpoints once."""
    hass.http.register_view(StationCatalogueView(hass))
    hass.http.register_view(StationManifestView(hass))
    hass.http.register_view(StationFrameView(hass))
    hass.http.register_view(StationLayerView(hass))
    return True


def _load() -> tuple[dict, str | None]:
    products = load_catalogue()
    surveyed = json.loads(CATALOGUE_PATH.read_text(encoding="utf-8")).get("surveyed")
    return products, surveyed


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Start the household hub. Nothing is fetched until a card asks."""
    if isinstance(hass.data.get(DOMAIN), StationHub):
        LOGGER.error("BOM Radar Station is already set up; remove the duplicate entry")
        return False
    products, surveyed = await hass.async_add_executor_job(_load)
    hub = StationHub(products, hass.async_add_executor_job, surveyed=surveyed, logger=LOGGER)
    # Background tasks are cancelled with the entry and when Home Assistant
    # stops, so no fetch outlives either.
    hub.start(lambda coro: entry.async_create_background_task(hass, coro, f"{DOMAIN} task"))
    entry.runtime_data = hub
    hass.data[DOMAIN] = hub
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Stop polling and release cached images; endpoints then answer 404."""
    hub: StationHub = entry.runtime_data
    # Unpublish the hub first so no request can reach it while it stops.
    if hass.data.get(DOMAIN) is hub:
        hass.data.pop(DOMAIN)
    await hub.stop()
    return True


async def async_migrate_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Turn a version 1 single-product entry into the household entry.

    Version 1 offered only Newcastle 128 km (IDR043), one entry per product.
    Cards that use station_product: IDR043 keep working unchanged.
    """
    if entry.version > 2:
        return False
    if entry.version == 1:
        others = [
            other for other in hass.config_entries.async_entries(DOMAIN)
            if other.entry_id != entry.entry_id and other.version >= 2
        ]
        if others:
            LOGGER.error("A household BOM Radar Station entry already exists; remove %s", entry.title)
            return False
        hass.config_entries.async_update_entry(entry, data={}, title=TITLE, unique_id=DOMAIN, version=2)
        LOGGER.info("Migrated BOM Radar Station to one entry for every station and range")
    return True
