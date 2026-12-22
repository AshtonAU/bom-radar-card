"""Diagnostics: what the hub is fetching and why a product is not updating."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from .hub import StationHub


async def async_get_config_entry_diagnostics(hass: HomeAssistant, entry: ConfigEntry) -> dict[str, Any]:
    """Describe the hub's state when the entry is loaded."""
    hub: StationHub | None = getattr(entry, "runtime_data", None)
    if hub is None:
        return {"status": "not_loaded"}
    return hub.diagnostics()
