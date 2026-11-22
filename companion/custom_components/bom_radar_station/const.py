"""Constants for the BOM Radar Station integration."""

from __future__ import annotations

import logging

DOMAIN = "bom_radar_station"
TITLE = "BOM radar station imagery"
# Version 1 entries each served one product, stored under this key.
LEGACY_CONF_PRODUCT = "product"
LOGGER = logging.getLogger(__package__)
