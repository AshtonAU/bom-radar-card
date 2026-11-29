#!/usr/bin/env python3
"""Survey BOM's standard single-station rain products on its anonymous FTP feed.

BOM designates anonymous FTP (ftp.bom.gov.au/anon/gen) for automated access to
radar imagery; its www site blocks scripted requests. This script lists the
standard 512/256/128/64 km rain products (IDRxx1-4), their coordinate files,
static overlays and current frames, and optionally downloads one sample of each
publishing product and decodes it in full.

    python3 -I scripts/station_catalogue.py --report out.json
    python3 -I scripts/station_catalogue.py --report out.json --samples DIR
    python3 -I scripts/station_catalogue.py --report out.json --write-catalogue
    python3 -I scripts/station_catalogue.py --report out.json --from-report --write-catalogue

--write-catalogue regenerates the catalogue shared by the card
(src/station-catalogue.js) and the companion integration (catalogue.json).
Accumulation (A-D) and Doppler wind (I) products are deliberately excluded.
"""

from __future__ import annotations

import argparse
import ftplib
import json
import re
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COMPANION = ROOT / "companion" / "custom_components" / "bom_radar_station"
sys.path.insert(0, str(COMPANION))

import station  # noqa: E402  (HA-independent module shared with the integration)

STANDARD_PRODUCT = re.compile(r"^IDR(\d{2,3})([1-4])$")
FRAME_NAME = re.compile(r"^(IDR\d{3,4})\.T\.(\d{12})\.png$")
# A product is publishing when its newest frame is at most this old.
PUBLISHING_WINDOW = timedelta(minutes=30)
CATALOGUE_JSON = COMPANION / "catalogue.json"
CATALOGUE_JS = ROOT / "src" / "station-catalogue.js"


def radar_sites() -> tuple[dict[str, dict], set[str]]:
    """Read the card's bundled BOM radar site list (id -> name/state)."""
    text = (ROOT / "src" / "radar-stations.js").read_text(encoding="utf-8")
    block = text.split("export const RADAR_STATIONS = [", 1)[1].split("];", 1)[0]
    sites = {}
    for match in re.finditer(r"\{ id: '(\d+)', name: \"([^\"]+)\", state: '(\w+)'", block):
        sites[match.group(1)] = {"name": match.group(2), "state": match.group(3)}
    retired = text.split("export const RETIRED_RADAR_STATIONS = [", 1)[1].split("];", 1)[0]
    retired_ids = set(re.findall(r"id: '(\d+)'", retired))
    return sites, retired_ids


def check_sample(kind: str, data: bytes) -> tuple[int, int]:
    """Validate a downloaded sample exactly as the integration admits it.

    Frames must be BOM's native 512x512; overlays may be a few pixels short
    (the IDR481 locations and IDR944 range overlays, for example), as the card
    and integration accept. The integration's validator checks every chunk's
    checksum and decodes the image in full with Pillow.
    """
    if kind == "frame":
        return station.validate_png(data)
    return station.validate_png(data, min_size=station.MIN_OVERLAY_SIZE)


def has_complete_metadata(entry: dict) -> bool:
    """A usable coordinates file and all four overlays, as the integration needs."""
    return (entry["has_coordinates"] and "map_error" not in entry
            and len(entry["layers"]) == len(station.STATIC_LAYERS))


def _iso(value: datetime) -> str:
    return value.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def retrieve(ftp: ftplib.FTP, name: str, limit: int) -> bytes:
    return station._retrieve(ftp, name, limit)  # noqa: SLF001 - shared bounded download


def survey(sample_dir: Path | None) -> dict:
    sites, retired_ids = radar_sites()
    started = datetime.now(UTC)
    with ftplib.FTP(station.FTP_HOST, timeout=station.FTP_TIMEOUT_SECONDS) as ftp:
        ftp.login()
        ftp.cwd(station.COORDINATES_DIR)
        maps = {name.rsplit("/", 1)[-1].removesuffix(".map") for name in ftp.nlst("IDR*.map")}
        ftp.cwd(station.TRANSPARENCY_DIR)
        overlay_names = {name.rsplit("/", 1)[-1] for name in ftp.nlst("IDR*.png")}
        ftp.cwd(station.RADAR_DIR)
        frame_names = ftp.nlst("IDR*.T.*")
        listed_at = datetime.now(UTC)

        frames: dict[str, list[str]] = {}
        for name in frame_names:
            match = FRAME_NAME.match(name.rsplit("/", 1)[-1])
            if match and station.parse_frame_name(name.rsplit("/", 1)[-1], match.group(1)):
                frames.setdefault(match.group(1), []).append(match.group(2))

        candidates = set()
        for product_id in maps | set(frames) | {n.split(".", 1)[0] for n in overlay_names}:
            if STANDARD_PRODUCT.match(product_id):
                candidates.add(product_id)

        products = {}
        for product_id in sorted(candidates, key=lambda p: (int(STANDARD_PRODUCT.match(p).group(1)), p)):
            radar_number, digit = STANDARD_PRODUCT.match(product_id).groups()
            radar_id = str(int(radar_number))
            stamps = sorted(frames.get(product_id, []))
            newest = datetime.strptime(stamps[-1], "%Y%m%d%H%M").replace(tzinfo=UTC) if stamps else None
            layers = [layer for layer in station.STATIC_LAYERS if f"{product_id}.{layer}.png" in overlay_names]
            entry = {
                "product": product_id,
                "radar_id": radar_id,
                "radius_km": station.RANGE_DIGITS[digit],
                "site": sites.get(radar_id, {}).get("name"),
                "state": sites.get(radar_id, {}).get("state"),
                "in_site_list": radar_id in sites,
                "retired_site": radar_id in retired_ids,
                "has_coordinates": product_id in maps,
                "layers": layers,
                "frame_count": len(stamps),
                "oldest": stamps[0] if stamps else None,
                "newest": stamps[-1] if stamps else None,
                "newest_age_min": round((listed_at - newest).total_seconds() / 60, 1) if newest else None,
            }
            entry["publishing"] = bool(newest and listed_at - newest <= PUBLISHING_WINDOW)
            if entry["has_coordinates"]:
                ftp.cwd(station.COORDINATES_DIR)
                product = station.StationProduct(product_id, entry["site"] or "", radar_id, entry["radius_km"])
                try:
                    # Parsed as the integration does: the title must name this radar and range.
                    coordinates = station.parse_coordinates(
                        retrieve(ftp, f"{product_id}.map", station.MAX_COORDINATES_BYTES).decode("ascii"), product)
                    entry["map_title"] = coordinates["title"]
                    entry["projection"] = coordinates["projection"]
                    entry["center"] = coordinates["center"]
                except (ValueError, UnicodeDecodeError, ftplib.Error) as err:
                    entry["map_error"] = str(err)
            entry["complete_metadata"] = has_complete_metadata(entry)
            products[product_id] = entry

        if sample_dir is not None:
            sample_dir.mkdir(parents=True, exist_ok=True)
            for product_id, entry in products.items():
                if not entry["publishing"] or not entry["complete_metadata"]:
                    continue
                sample = {"frame": entry["newest"]}
                try:
                    ftp.cwd(station.RADAR_DIR)
                    data = retrieve(ftp, f"{product_id}.T.{entry['newest']}.png", station.MAX_IMAGE_BYTES)
                    sample["frame_size"] = check_sample("frame", data)
                    sample["frame_bytes"] = len(data)
                    (sample_dir / f"{product_id}.T.{entry['newest']}.png").write_bytes(data)
                    ftp.cwd(station.TRANSPARENCY_DIR)
                    for layer in station.STATIC_LAYERS:
                        data = retrieve(ftp, f"{product_id}.{layer}.png", station.MAX_IMAGE_BYTES)
                        sample.setdefault("overlay_sizes", {})[layer] = check_sample(layer, data)
                        (sample_dir / f"{product_id}.{layer}.png").write_bytes(data)
                    sample["decoded"] = True
                except (ValueError, ftplib.Error, OSError, EOFError) as err:
                    sample["decoded"] = False
                    sample["error"] = f"{type(err).__name__}: {err}"
                entry["sample"] = sample

    finished = datetime.now(UTC)
    standard = list(products.values())
    in_list = [p for p in standard if p["in_site_list"]]
    summary = {
        "standard_products_seen": len(standard),
        "in_current_site_list": len(in_list),
        "with_complete_metadata": sum(p["complete_metadata"] for p in in_list),
        "publishing": sum(p["publishing"] and p["complete_metadata"] for p in in_list),
        "defined_not_publishing": sorted(p["product"] for p in in_list if p["complete_metadata"] and not p["publishing"]),
        "incomplete_metadata": sorted(p["product"] for p in in_list if not p["complete_metadata"]),
        "outside_site_list": sorted(p["product"] for p in standard if not p["in_site_list"]),
        "sites_without_standard_products": sorted(
            (f"{sites[site]['name']} ({site})" for site in sites
             if not any(p["radar_id"] == site and p["complete_metadata"] for p in in_list)),
        ),
    }
    if sample_dir is not None:
        samples = [p["sample"] for p in standard if "sample" in p]
        summary["samples_attempted"] = len(samples)
        summary["samples_decoded"] = sum(sample["decoded"] for sample in samples)
    return {
        "source": f"ftp://{station.FTP_HOST}{station.RADAR_DIR} and {station.TRANSPARENCY_DIR}",
        "started": _iso(started),
        "listed": _iso(listed_at),
        "finished": _iso(finished),
        "publishing_window_min": PUBLISHING_WINDOW.total_seconds() / 60,
        "summary": summary,
        "products": products,
    }


def catalogue_from(report: dict) -> dict:
    """Products BOM defines for current sites: coordinates plus all four overlays."""
    products = {
        product_id: {"radar_id": entry["radar_id"], "radius_km": entry["radius_km"], "name": entry["site"]}
        for product_id, entry in report["products"].items()
        if entry["in_site_list"] and entry["complete_metadata"] and "map_error" not in entry
    }
    surveyed = datetime.fromisoformat(report["listed"].replace("Z", "+00:00"))
    return {"schema": 1, "surveyed": _iso(surveyed), "products": products}


def write_catalogue(catalogue: dict) -> None:
    CATALOGUE_JSON.write_text(json.dumps(catalogue, indent=2) + "\n", encoding="utf-8")
    ranges: dict[str, list[int]] = {}
    for entry in catalogue["products"].values():
        ranges.setdefault(entry["radar_id"], []).append(entry["radius_km"])
    lines = [
        "// Generated by scripts/station_catalogue.py --write-catalogue from BOM's",
        "// anonymous FTP feed; do not edit by hand. The companion integration ships",
        "// the same data as catalogue.json (a test keeps them identical).",
        "// Standard single-station rain products (512/256/128/64 km) BOM defines for",
        "// each current radar site: a coordinate file and all four overlays.",
        f"export const STATION_CATALOGUE_SURVEYED = '{catalogue['surveyed']}';",
        "export const STATION_RANGES_KM = Object.freeze({",
    ]
    for radar_id in sorted(ranges, key=int):
        lines.append(f"  '{radar_id}': Object.freeze([{', '.join(str(r) for r in sorted(ranges[radar_id]))}]),")
    lines.append("});")
    CATALOGUE_JS.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n", 1)[0])
    parser.add_argument("--report", type=Path, required=True, help="write the survey report (JSON) here")
    parser.add_argument("--from-report", action="store_true",
                        help="read an existing --report instead of surveying again")
    parser.add_argument("--samples", type=Path, help="download and decode one frame and overlays per product")
    parser.add_argument("--write-catalogue", action="store_true", help="regenerate the shared catalogue")
    args = parser.parse_args()
    if args.from_report:
        report = json.loads(args.report.read_text(encoding="utf-8"))
    else:
        report = survey(args.samples)
        args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report["summary"], indent=2))
    if args.write_catalogue:
        write_catalogue(catalogue_from(report))
        print(f"wrote {CATALOGUE_JSON.relative_to(ROOT)} and {CATALOGUE_JS.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
