"""Tests for the maintainer's catalogue survey script. Run with:

    python3 -m unittest discover -s companion/tests
"""

from __future__ import annotations

import importlib.util
import unittest
from pathlib import Path

from test_station import header_only_png, png

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "station_catalogue.py"
_spec = importlib.util.spec_from_file_location("station_catalogue_survey", SCRIPT)
survey = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(survey)


class SurveySampleTests(unittest.TestCase):
    def test_overlays_use_the_runtime_bounds_and_frames_stay_native(self) -> None:
        # Real IDR481 locations (510x511) and IDR944 range (511x511) overlays
        # must not be reported as failures, because the card and integration
        # accept them.
        for layer in ("background", "topography", "range", "locations"):
            self.assertEqual(survey.check_sample(layer, png(510, 511)), (510, 511), layer)
            self.assertEqual(survey.check_sample(layer, png()), (512, 512), layer)
            for bad in (png(499, 512), png(513, 512)):
                with self.assertRaisesRegex(ValueError, "unexpected image size"):
                    survey.check_sample(layer, bad)
        self.assertEqual(survey.check_sample("frame", png()), (512, 512))
        with self.assertRaisesRegex(ValueError, "unexpected image size 510x511"):
            survey.check_sample("frame", png(510, 511))

    def test_samples_are_fully_decoded(self) -> None:
        for kind in ("frame", "locations"):
            with self.assertRaisesRegex(ValueError, "truncated"):
                survey.check_sample(kind, header_only_png())
            with self.assertRaisesRegex(ValueError, "truncated"):
                survey.check_sample(kind, png()[:-40])


class SurveyCatalogueTests(unittest.TestCase):
    def test_only_products_the_integration_can_serve_enter_the_catalogue(self) -> None:
        def entry(**overrides: object) -> dict:
            base = {"radar_id": "4", "radius_km": 128, "site": "Newcastle", "in_site_list": True,
                    "has_coordinates": True, "layers": ["background", "topography", "range", "locations"]}
            base.update(overrides)
            base["complete_metadata"] = survey.has_complete_metadata(base)
            return base

        report = {"listed": "2026-11-22T00:43:46Z", "products": {
            "IDR043": entry(),
            # A coordinates file the integration refuses (unreadable, or naming another range).
            "IDR042": entry(radius_km=256, map_error="coordinates title '04 Newcastle (128 km)' does not describe IDR042"),
            "IDR044": entry(radius_km=64, layers=["background"]),
            "IDR041": entry(radius_km=512, has_coordinates=False),
        }}
        self.assertEqual(list(survey.catalogue_from(report)["products"]), ["IDR043"])


if __name__ == "__main__":
    unittest.main()
