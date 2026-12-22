"""Exercise the release checker against the ZIP layout users install."""

import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

CHECKER = Path(__file__).resolve().parents[2] / ".github/scripts/check-companion-zip.py"


class ReleaseZipTests(unittest.TestCase):
    def test_only_the_integration_directory_is_installed(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            component = root / "companion/custom_components/bom_radar_station"
            component.mkdir(parents=True)
            (component / "__init__.py").touch()
            (component / "manifest.json").write_text(json.dumps({"domain": component.name, "version": "1"}))
            release = root / "release"
            release.mkdir()
            path = release / "bom_radar_station.zip"
            with ZipFile(path, "w") as archive:
                archive.mkdir(component.name)
                for source in component.iterdir():
                    archive.write(source, source.relative_to(component.parent))

            def check():
                return subprocess.run([sys.executable, CHECKER], cwd=root, capture_output=True, text=True)

            valid = check()
            self.assertEqual(valid.returncode, 0, valid.stderr)
            with ZipFile(path, "a") as archive:
                archive.mkdir("unrelated")
            self.assertNotEqual(check().returncode, 0)
