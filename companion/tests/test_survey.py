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


if __name__ == "__main__":
    unittest.main()
