# BOM Radar Station integration

This optional integration fetches earlier frames for [BOM Radar Card](../README.md)'s **Classic radar** view. Each card chooses its own station and range. A Classic card plays up to 18 frames by default (about 90 minutes), or up to 24 with `frame_count: 24` (about two hours).

On the first request, the integration downloads the frames BOM currently publishes for that product. Other cards can then use the same cache. Without the integration, Classic starts with up to nine frames and accumulates history while the dashboard stays open.

## How it works

The integration fetches the radar pictures from BOM's anonymous FTP service on
your Home Assistant server and serves them to your dashboards through Home
Assistant's own authenticated API, so they work wherever your dashboard does.

- **Only what is on screen.** Nothing is downloaded until a card asks for a
  product. A product no card has asked for in 10 minutes stops polling and its
  images are released. At most 8 products are active at once.
- **One fetch for every card.** Cards showing the same product share one copy,
  and simultaneous requests share one download. Products due at the same time
  are updated in one FTP session.
- **Polite polling.** Each active product is checked shortly after its next
  five-minute frame is due (about 12 small FTP sessions an hour, fewer when
  products share a session), with at most two sessions at once. Failed
  sessions, including BOM refusing the login, back off from 1 to 10 minutes,
  and no other session or availability check connects until that backoff has
  passed. A product BOM lists with no current frame is an outage: it is
  checked after 1, 2, 4, 8 and then every 10 minutes, and returns to the
  five-minute cadence as soon as a fresh frame arrives. Dashboards asking for
  the manifest share the scheduled fetches. Each session has a two-minute deadline.
- **Bounded memory.** At most 24 frames (about two hours) and four
  overlays per active product. Nothing is written to `/config/www`, and
  nothing is served without Home Assistant authentication.

## Install

Install the dashboard card through Marketplace on Home Assistant 2026.11 and later, or HACS on earlier versions. [Card installation guide](../README.md#installation)

Install the optional BOM Radar Station integration once per Home Assistant server.
You need to be an administrator. Home Assistant also needs to be able to reach
`ftp.bom.gov.au` (outbound FTP); most home networks allow this.

### 1. Copy the integration into Home Assistant

Each [release](https://github.com/AshtonAU/bom-radar-card/releases/latest)
includes `bom_radar_station.zip`. Its `bom_radar_station` folder goes inside
`custom_components` in your Home Assistant configuration folder (the folder
that holds `configuration.yaml`):

```text
config/
├── configuration.yaml
└── custom_components/
    └── bom_radar_station/
        ├── __init__.py
        ├── manifest.json
        └── ...
```

Pick whichever way of reaching that folder you already use.

**Terminal** (the Terminal & SSH add-on on Home Assistant OS, or a shell on
the machine running Home Assistant). Paste this as one line:

```sh
cd /config && mkdir -p custom_components && wget -O /tmp/bom_radar_station.zip https://github.com/AshtonAU/bom-radar-card/releases/latest/download/bom_radar_station.zip && unzip -o /tmp/bom_radar_station.zip -d custom_components && rm /tmp/bom_radar_station.zip
```

If your configuration folder is not `/config` (for example a Docker volume),
use that path instead.

**File share or editor** (the Samba share or Studio Code Server add-on).
Download and unzip `bom_radar_station.zip` on your computer, then copy the
`bom_radar_station` folder into `custom_components`. Create
`custom_components` first if it does not exist.

### 2. Restart Home Assistant

Go to **Settings → System**, select the power button at the top right and choose **Restart Home Assistant**.

### 3. Add the integration

Go to **Settings → Devices & services → Add integration**, search for
**BOM Radar Station** and choose **Submit**, or use this link:

[![Add the BOM Radar Station integration](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=bom_radar_station)

Setup checks that Home Assistant can reach BOM. BOM may be offline or refusing connections. If the error persists, check that your Home Assistant host permits outbound FTP to `ftp.bom.gov.au` (port 21 plus passive data ports).

### 4. Choose a station on your card

Refresh the dashboard page, then edit the card. Under **Radar view**,
choose **Classic radar**, search for a station and pick a range. Cards already
showing classic radar switch to the integration by themselves. In YAML, set for
example:

```yaml
type: custom:bom-radar-card
station_product: IDR043 # Newcastle 128 km
```

To verify the integration is serving the selected product, open its diagnostics while the card is visible. Look for the product ID and its cached frames.

### Updating and removing

To update, repeat step 1 with the newer release and restart. To remove it,
delete the integration under **Settings → Devices & services**, delete the
`custom_components/bom_radar_station` folder and restart. Classic radar cards
then load up to nine frames from BOM's classic radar pages and build up history while the dashboard stays open.

### Upgrading from 0.1

Version 0.1 offered only Newcastle 128 km and was added once per product.
On upgrade, the existing entry becomes the single household entry
automatically; cards using `station_product: IDR043` keep working unchanged and
no setup is needed. To roll back, restore the 0.1 files and re-add the
integration choosing Newcastle 128 km.

## Coverage

The integration only fetches products in its bundled catalogue
(`catalogue.json`, shared with the card). It lists the standard 512, 256, 128
and 64 km rain products that BOM defines on its FTP feed (a coordinates file
and all four overlays) for 68 radars: 253 products. Doppler wind, rainfall
accumulation and composite products are not included.

A survey on 21 November 2026 at 07:15 UTC found 239 of those 253 publishing.
The other 14 are defined by BOM but had no frames on the feed: Gympie, Mount
Gambier and Karratha (all ranges), and the 64 km products for Halls Creek,
Katherine and Bairnsdale. Cards can still
select them; they show the labelled national mosaic until BOM publishes them.
Regenerate the catalogue with `scripts/station_catalogue.py`.

## Troubleshooting

**Settings → Devices & services → BOM Radar Station → ⋮ → Download
diagnostics** saves what the integration is fetching: each product in use, how
many frames it holds and how old they are, its last error, and whether
connections to BOM are being held back after a failure. Review the station IDs, recent activity, error text and Home Assistant system details before sharing the file in a bug report.

## Endpoints

All require a Home Assistant login or access token. `<product>` is a catalogue
product ID such as `IDR043`.

| Path | Content |
| --- | --- |
| `/api/bom_radar_station/catalogue` | JSON: which catalogue products BOM is publishing now, with each one's newest frame time (cached for 10 minutes after success or 2 minutes after a failed check, subject to connection backoff) |
| `/api/bom_radar_station/<product>/manifest` | JSON: status (`loading`, `ok`, `stale`, `unavailable`), issued UTC frame times, available overlays and a version that changes when their content does, BOM's title, centre and projection. The first request starts fetching the product and waits up to 20 seconds for it |
| `/api/bom_radar_station/<product>/frames/<YYYYMMDDHHMM>.png` | One cached frame, immutable |
| `/api/bom_radar_station/<product>/layers/<background\|topography\|range\|locations>.png` | Cached static overlay |

Unknown products answer 404 with `{"code": "unknown_product"}`. When 8 products
are already in use the manifest answers 503 with `{"code": "busy"}`.

The manifest reports `stale` when the newest frame is more than 15 minutes old,
and `unavailable` when it has no cached frames or intact overlays after a fetch. An empty listing preserves earlier frames, which become stale as they age. When Classic imagery is unavailable or stale, the card falls back to the labelled national mosaic until a fresh frame decodes. Every frame must be 512 × 512; overlays
may be up to 12 pixels short (BOM's `IDR481` locations overlay is 510 × 511),
and are drawn unscaled from the top-left as BOM does. A coordinates file whose
title names another radar or range is rejected.

Images are cached only when they are complete and intact. The download size
and the header dimensions are checked before any decoding; then every PNG
chunk's checksum is verified through the final `IEND` chunk, unknown critical
chunks are refused, the image data must decompress to exactly the size the
header describes, and the image is decoded in full with Pillow. A frame BOM is still
uploading is skipped and fetched again at the next poll without holding back
the product's other frames. A bad overlay never replaces a good cached one; it
is retried after 1, 2, 4, 8 and then every 10 minutes until BOM serves an
intact copy, instead of waiting for the daily overlay refresh. The manifest's
`error` field describes the most recent problem.

The catalogue's `error` is set when the integration could not list BOM's feed.
Availability is then unknown, and the card's editor does not mark any station
as not publishing.

## Terms

BOM's anonymous FTP service is free to access and its use is subject to the
default terms of the [Bureau's copyright notice](http://www.bom.gov.au/other/copyright.shtml).
Station images carry BOM's copyright line. The integration is intended for
personal use on your own Home Assistant server; do not republish the images
from it. Consider BOM's Registered User services if your use does not fit the
default terms.

## Development

The FTP, validation, cache, scheduling and hub logic in `station.py` and
`hub.py` has no Home Assistant imports. Their tests run without Home Assistant.
Image validation uses Pillow, which Home Assistant Core already includes, so
the integration declares no requirements; the tests and the survey script need
it installed (preferably in a virtual environment):

```sh
python3 -m pip install -r companion/requirements-test.txt
python3 -m unittest discover -s companion/tests
```

To survey BOM's feed and regenerate the shared catalogue:

```sh
python3 -I scripts/station_catalogue.py --report survey.json --write-catalogue
python3 -I scripts/station_catalogue.py --report survey.json --samples samples/  # also decode one frame and the overlays of every publishing product
```

Samples are checked with the integration's own validator and bounds: frames
must be 512 × 512, overlays may be slightly short.
