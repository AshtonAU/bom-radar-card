"""Check the release ZIP against the integration in the tagged checkout."""

import json
from pathlib import Path
from zipfile import ZipFile

root = Path("companion/custom_components/bom_radar_station")
expected = json.loads((root / "manifest.json").read_bytes())["version"]
with ZipFile("release/bom_radar_station.zip") as archive:
    manifest = json.loads(archive.read("bom_radar_station/manifest.json"))
    if manifest["domain"] != root.name or not expected or manifest["version"] != expected:
        raise SystemExit(f"Expected {root.name} {expected} in the ZIP")
    sources = {
        p.relative_to(root.parent).as_posix(): p
        for p in root.rglob("*")
        if p.is_file() and "__pycache__" not in p.parts
    }
    directories = {
        f"{parent.as_posix()}/"
        for name in sources
        for parent in Path(name).parents
        if parent != Path(".")
    }
    if any(member.is_dir() and member.filename not in directories for member in archive.infolist()):
        raise SystemExit("ZIP contains a directory outside the integration layout")
    files = [member.filename for member in archive.infolist() if not member.is_dir()]
    if sorted(files) != sorted(sources) or "bom_radar_station/__init__.py" not in files:
        raise SystemExit("ZIP file list differs from the integration source")
    for name, source in sources.items():
        if archive.read(name) != source.read_bytes():
            raise SystemExit(f"ZIP differs from release source: {name}")
print(f"Verified {root.name} {expected} ({len(files)} files)")
