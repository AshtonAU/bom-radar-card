# BOM Radar Station integration

An optional, experimental Home Assistant integration that lets [BOM Radar Card](../README.md)
show a BOM radar's own fixed rain product: the square 512 × 512 image BOM
publishes for each radar at 512, 256, 128 and, for most radars, 64 km range.

Set it up once per Home Assistant server. Each dashboard card then chooses its
own station and range under **Map → Radar view → Station radar**; that choice
appears in the card editor once this integration is set up. The card's default
national mosaic does not need this integration.

## Why a companion integration

BOM distributes station images through its anonymous FTP service. Browsers
cannot use FTP, and BOM's website rejects automated requests for these images
and directs clients to FTP. The integration therefore fetches products on your
Home Assistant server and serves them to your dashboards through Home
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
  the manifest never trigger extra FTP sessions.
- **Bounded memory.** At most 24 frames, two hours (a few KB each), and four
  overlays per active product. Nothing is written to `/config/www`, and
  nothing is served without Home Assistant authentication.

## Install

1. Copy `custom_components/bom_radar_station` into your Home Assistant
   `config/custom_components/` directory.
2. Restart Home Assistant.
3. Go to **Settings → Devices & services → Add integration** and choose
   **BOM Radar Station**. The setup checks that Home Assistant can reach
   `ftp.bom.gov.au` and that BOM is publishing station frames.
4. In the card editor choose **Map → Radar view → Station radar**, search for a
   station and pick a range. In YAML, set for example `station_product: IDR713`
   (Sydney 128 km).

Home Assistant needs outbound FTP access (TCP 21 plus passive data ports) to
`ftp.bom.gov.au`.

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
connections to BOM are being held back after a failure. It contains no
credentials or personal data; attach it to a bug report.

## Endpoints

All require a Home Assistant login or access token. `<product>` is a catalogue
product ID such as `IDR043`.

| Path | Content |
| --- | --- |
| `/api/bom_radar_station/catalogue` | JSON: which catalogue products BOM is publishing now, with each one's newest frame time (checked at most every 10 minutes) |
| `/api/bom_radar_station/<product>/manifest` | JSON: status (`loading`, `ok`, `stale`, `unavailable`), issued UTC frame times, available overlays and a version that changes when their content does, BOM's title, centre and projection. The first request starts fetching the product and waits up to 20 seconds for it |
| `/api/bom_radar_station/<product>/frames/<YYYYMMDDHHMM>.png` | One cached frame, immutable |
| `/api/bom_radar_station/<product>/layers/<background\|topography\|range\|locations>.png` | Cached static overlay |

Unknown products answer 404 with `{"code": "unknown_product"}`. When 8 products
are already in use the manifest answers 503 with `{"code": "busy"}`.

The manifest reports `stale` when the newest frame is more than 15 minutes old,
and `unavailable` when BOM lists no frames for the product or no intact
overlays have been received. The card then shows the national mosaic,
labelled, until a fresh frame decodes. Every frame must be 512 × 512; overlays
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
