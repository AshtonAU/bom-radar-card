"""Load the integration's Home Assistant-independent modules for testing.

The integration package's __init__ imports Home Assistant, so the modules are
loaded into a stand-in package that points at the same directory.
"""

from __future__ import annotations

import importlib
import sys
import types
from pathlib import Path

PACKAGE_DIR = Path(__file__).resolve().parents[1] / "custom_components" / "bom_radar_station"
_package = types.ModuleType("bom_radar_station_testpkg")
_package.__path__ = [str(PACKAGE_DIR)]
sys.modules.setdefault("bom_radar_station_testpkg", _package)

station = importlib.import_module("bom_radar_station_testpkg.station")
hub = importlib.import_module("bom_radar_station_testpkg.hub")
