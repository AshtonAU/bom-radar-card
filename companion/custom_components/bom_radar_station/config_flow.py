"""Config flow: set up station imagery once per Home Assistant server."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import voluptuous as vol

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult

from .const import DOMAIN, LOGGER, TITLE
from .ftp_session import async_run_ftp
from .station import PRODUCT_ERRORS, SESSION_ERRORS, fetch_publishing


class BomRadarStationConfigFlow(ConfigFlow, domain=DOMAIN):
    """One entry serves every station and range to every card."""

    VERSION = 2

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        await self.async_set_unique_id(DOMAIN)
        self._abort_if_unique_id_configured()
        errors: dict[str, str] = {}
        if user_input is not None:
            try:
                publishing = await async_run_ftp(self.hass.async_add_executor_job, fetch_publishing, datetime.now(UTC))
            except SESSION_ERRORS + PRODUCT_ERRORS as err:
                LOGGER.warning("BOM FTP check failed: %s", err)
                errors["base"] = "cannot_connect"
            except Exception:  # noqa: BLE001 - shown in the form instead of a raw flow error
                LOGGER.exception("Unexpected error checking BOM's FTP service")
                errors["base"] = "unknown"
            else:
                if not publishing:
                    errors["base"] = "no_frames"
                else:
                    return self.async_create_entry(title=TITLE, data={})
        return self.async_show_form(step_id="user", data_schema=vol.Schema({}), errors=errors)
