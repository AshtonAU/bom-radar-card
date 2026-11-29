"""Diagnostics: what the hub is fetching and why a product is not updating."""

from __future__ import annotations

from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant

from .hub import StationHub


async def async_get_config_entry_diagnostics(hass: HomeAssistant, entry: ConfigEntry) -> dict[str, Any]:
    """Describe the hub's state. It holds no credentials or personal data."""
    hub: StationHub = entry.runtime_data
    return hub.diagnostics()
