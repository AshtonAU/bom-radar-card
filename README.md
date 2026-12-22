# BOM Radar Card

<div align="center">

Native Australian Bureau of Meteorology radar and weather layers for Home Assistant.

[![HACS Custom](https://img.shields.io/badge/HACS-Custom-41BDF5.svg)](https://github.com/hacs/integration)
[![Open in HACS](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=AshtonAU&repository=bom-radar-card&category=plugin)
[![GitHub Release](https://img.shields.io/github/v/release/AshtonAU/bom-radar-card)](https://github.com/AshtonAU/bom-radar-card/releases/latest)
[![CI](https://github.com/AshtonAU/bom-radar-card/actions/workflows/ci.yml/badge.svg)](https://github.com/AshtonAU/bom-radar-card/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**Current release: v1.18.1**

</div>

BOM Radar Card is a modern replacement for older Home Assistant radar cards that depended on the discontinued `api.weather.bom.gov.au` stack. It uses BOM's current public WMTS and MapServer services, with an interactive Leaflet map, animation, forecast layers, optional lightning, and a visual editor.

| National map | Classic radar |
| --- | --- |
| ![National map with rain, town names and two people on a phone-sized card](docs/images/national-map.png) | ![Classic radar for Mount Stapylton with the playback bar and range selector](docs/images/classic-radar.png) |

Radar imagery © Bureau of Meteorology.

> [!NOTE]
> **v1.18.0 adds a range switch to Classic radar and can show people and devices on the national map.** Classic radar also fits wall tablet panel views. Your existing settings keep working. See the [changelog](CHANGELOG.md) for details.

## At a glance

- Native BOM weather tiles from `api.bom.gov.au`
- 34 observed and forecast layers covering rain, wind, waves, temperature, humidity, UV, and significant weather
- Pan, zoom, playback, timeline scrubbing, recentering, and five-minute refreshes
- Optional radar-site centring and distance rings, with no additional data requests
- Responsive layer switcher and exact colour keys for all 31 colour-bearing weather layers
- Dashboard-themed controls and settings, with an optional map-only idle view
- BOM-native automatic day/night basemap by default
- Optional BOM reference overlays, CARTO, Stadia Maps, and Esri basemaps
- Optional live lightning from the Home Assistant Blitzortung integration
- Visual editor plus full YAML configuration
- No API key required for BOM data or BOM basemaps; CARTO requires a free browser key for unwatermarked raster tiles

## Contents

- [Installation](#installation)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [Common recipes](#common-recipes)
- [Available BOM layers](#available-bom-layers)
- [Basemap providers](#basemap-providers)
- [Layout and sizing](#layout-and-sizing)
- [How it works](#how-it-works)
- [Troubleshooting](#troubleshooting)
- [Support and contributing](#support-and-contributing)

## Installation

### Home Assistant 2026.11 and later

1. As an administrator, open **Settings → Marketplace → Add from link**.
2. Enter `https://github.com/AshtonAU/bom-radar-card`, select **Dashboard** and choose **Add**. Connect GitHub if prompted.
3. Open **BOM Radar Card**, choose **Install** and follow any restart prompt. Refresh your browser.

Marketplace registers the card automatically when Home Assistant manages dashboard resources. If you manage resources in YAML, add the module to your existing `lovelace.resources` list in `configuration.yaml`, then reload dashboard resources.

```yaml
lovelace:
  resource_mode: yaml
  resources:
    - url: /local/community/bom-radar-card/bom-radar-card.js
      type: module
```

The **Open in HACS** badge opens the built-in Marketplace on these versions. [Home Assistant 2026.11 release notes](https://www.home-assistant.io/blog/2026/11/04/release-202611/#welcome-to-the-marketplace)

### Home Assistant 2026.10 and earlier

Use the **Open in HACS** badge above, or add the repository from the HACS panel:

1. Open **HACS** in Home Assistant.
2. Open the three-dot menu and choose **Custom repositories**.
3. Add `https://github.com/AshtonAU/bom-radar-card` as a **Dashboard** repository.
4. Find **BOM Radar Card** and select **Download**.
5. Refresh the Home Assistant page. Use a hard refresh if the old card version remains cached.

If you manage dashboard resources in YAML, use the module entry shown above with the HACS URL `/hacsfiles/bom-radar-card/bom-radar-card.js`.

### Manual installation

1. Download [bom-radar-card.js](https://github.com/AshtonAU/bom-radar-card/releases/latest/download/bom-radar-card.js) from the latest release.
2. Copy it to `/config/www/bom-radar-card/bom-radar-card.js`.
3. In **Settings → Dashboards**, open the three-dot menu and choose **Resources → Add resource**.
4. Add `/local/bom-radar-card/bom-radar-card.js` as a **JavaScript module**.
5. Refresh the Home Assistant page.

For YAML-managed resources, use the module entry shown above with the manual URL `/local/bom-radar-card/bom-radar-card.js` in place of steps 3 and 4.

> [!IMPORTANT]
> If you are replacing another BOM radar card, remove its Marketplace or HACS entry and dashboard resource first. Home Assistant can load similarly named Lovelace resources at the same time, which may leave the wrong custom element registered. Hard-refresh the browser after changing resources.

## Quick start

Add the card to a dashboard using the visual editor, or paste this YAML:

```yaml
type: custom:bom-radar-card
```

The minimal YAML card uses your Home Assistant location, BOM's automatic day/night basemap, rain rate, up to nine animation frames, and a 300 px map. Cards created through the visual editor start on radar reflectivity.

A practical customized example:

```yaml
type: custom:bom-radar-card
layer: rain_rate
center_latitude: -33.87
center_longitude: 151.21
zoom_level: 7
map_height: 350
basemap_provider: bom
basemap_style: auto
frame_count: 9
frame_delay: 400
radar_opacity: 0.7
show_marker: true
show_layer_switcher: true
show_playback: true
show_legend: true
```

## Configuration

Most options are available in Home Assistant's visual editor. YAML-only options are marked below.

The editor opens with the radar view, station and card height. National map cards also show the starting weather layer. Expand **Map** to adjust weather opacity.
Opacity fields show percentages: `70%` in the editor is still `radar_opacity: 0.7` in YAML.
`chrome_opacity` is also stored as a fraction; existing configuration values do
not need conversion.

### Map and data

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `layer` | string | `rain_rate` | Initial BOM layer for minimal YAML. The visual editor starts new cards on `reflectivity`. See [Available BOM layers](#available-bom-layers). |
| `enabled_layers` | list | all layers | Limit the available layers. If `layer` is omitted or excluded, the first enabled layer becomes active. |
| `center_latitude` | number | HA latitude | Map center latitude. |
| `center_longitude` | number | HA longitude | Map center longitude. |
| `radar_station` | string or number | none | BOM radar ID to use as the starting and recenter location on the national map. Choose a site under **Radar view → National map**. Takes precedence over custom centre coordinates; the home marker stays independent. A retired or unknown ID opens at the custom centre or home location instead, and the editor explains why. |
| `show_range_rings` | boolean | `false` | Distance rings around the selected `radar_station`, visible at zoom 6 and above on rain rate, reflectivity and estimated rain 1 hr. |
| `station_product` | string | none | Show a BOM radar's own fixed rain product instead of the national mosaic, for example `IDR043` (Newcastle 128 km) or `IDR713` (Sydney 128 km). Choose it under **Radar view → Classic radar**. Any of BOM's standard 64, 128, 256 or 512 km products that the radar offers. The optional [BOM Radar Station integration](companion/README.md) can load earlier frames from BOM when the card opens. Falls back to the labelled national mosaic when the imagery is unavailable. |
| `show_range_switch` | boolean | `true` | Show the range in the Classic radar playback bar when the station offers more than one range. The choice applies to this card until it reloads at its saved `station_product`. |
| `zoom_level` | number | `7` | Display zoom from 3–8, or 3–10 with `allow_overzoom`. |
| `map_height` | number or `auto` (Classic) | `300` national, `auto` Classic | Height in pixels, up to 4096 px in YAML. In Classic radar, omit the height or set `auto` to fit the square picture to the card width. Panel views also limit the height to leave room for the title and playback bar. |
| `allow_overzoom` | boolean | `false` | Scale BOM's native z8 radar tiles up to display zoom 10. |
| `basemap_provider` | string | `bom` | `bom`, `carto`, `stadia`, or `esri`. |
| `basemap_style` | string | `auto` for minimal YAML | Choose a style for the selected provider. If you set a provider and omit the style, its fixed style follows `dark_basemap`. Set `auto` explicitly for day/night switching. |
| `carto_api_key` | string | none | CARTO browser key. Required for watermark-free CARTO raster tiles and never sent to another provider. |
| `basemap_api_key` | string | none | Optional Stadia Maps or Esri browser key. Never sent to BOM or CARTO. |
| `bom_reference_layers` | list | none | Add `state_borders`, `towns_and_cities`, `coastal_areas`, `forecast_districts`, `drainage_divisions`, `railways`, or `lakes`. |
| `show_bom_boundaries` | boolean | `false` | Legacy shortcut that adds `state_borders`. |
| `show_place_names` | boolean | `false` | Show official BOM town and city names above the weather layer. Names appear progressively from zoom 4–10. |
| `show_radar_coverage` | boolean | `false` | Shade areas outside BOM's radar-network coverage above `rain_rate` or `reflectivity`. It is ignored for other weather layers. |

### Animation and appearance

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `frame_count` | number | `9` national, `18` Classic | National layers accept 1–9 frames. Some daily products provide fewer. Classic radar cards default to `18` (about 90 minutes) and accept up to `24` (about two hours). |
| `forecast_step_hours` | number | `3` | Hours between frames on 3-hourly forecast layers: `3`, `6`, `12` or `24`. With nine frames that plays the next day, 2 days, 4 days or 5 days of the forecast; the editor shows what your settings play. Set under **Playback → Forecast frames**. Wave and UV forecasts cover fewer days, so their longer spacings show fewer frames. Radar and daily layers always show every frame. |
| `startup_playback` | string | Device setting | Choose `loop`, `once` or `paused` under **Playback → When the card opens**. **Follow device setting** leaves this option unset. The card then starts paused on devices that use reduced motion and loops on other devices. |
| `frame_delay` | number | `500` | Delay between frames in milliseconds; minimum 100 ms. |
| `restart_delay` | number | `1500` | Pause on the final frame in milliseconds; minimum 500 ms. |
| `radar_opacity` | number | `0.7` | Weather overlay opacity from 0.1–1.0. |
| `chrome_opacity` | number | `1.0` | Background opacity of compact controls and badges from 0.2–1.0. Open panels remain solid. |
| `ui_theme` | string | `auto` | Controls theme: `auto` follows the dashboard; `light` or `dark` uses the card's neutral palette instead of dashboard colours. Independent of map style. |
| `auto_hide_controls` | boolean | `false` | After 10 seconds of inactivity, fade the toolbar, playback, time, layer label and credits, leaving the map and any enabled top colour strip. Tap or move the pointer to reveal them. Provider attribution requirements still apply. |
| `accent_color` | string | Controls theme | Optional `#RGB` or `#RRGGBB` override for UI highlights. Omit to use HA's primary colour in `auto`, or the neutral accent in `light`/`dark`. |
| `location_color` | string | HA accent | Optional `#RGB` or `#RRGGBB` color for the location marker. |
| `entities` | list | `[]` | National map markers. Each item is an entity ID or an object with `entity`, an optional `name` and an optional hex `color` (`#RGB` or `#RRGGBB`). |
| `show_marker` | boolean | `true` | Show the home marker. |
| `marker_latitude` | number | HA latitude | Override the marker latitude without changing the map center. Falls back to the configured center, then Sydney, when HA has no location. |
| `marker_longitude` | number | HA longitude | Override the marker longitude without changing the map center. Falls back to the configured center, then Sydney, when HA has no location. |
| `show_zoom` | boolean | `true` | Show Leaflet zoom controls. |
| `lock_map` | boolean | `false` | Lock the starting centre and let swipes scroll the dashboard. Disables dragging, pinch, wheel, double-click, box and keyboard map gestures; zoom buttons, playback and layers still work. Set under **Map → Lock map position**. |
| `show_recenter` | boolean | `true` | Show the button that recenters on the selected radar, otherwise the marker location or the starting centre when `lock_map` is enabled. |
| `show_layer_switcher` | boolean | `true` | Show the in-card layer switcher. |
| `show_playback` | boolean | `true` | Show playback and timeline controls. |
| `show_scrubber` | boolean | `false` | Add a small handle to the timeline that you can drag to move through the frames. Set under **Playback → Show timeline handle**. Tapping the timeline and the keyboard work either way. |
| `show_legend` | boolean | `true` | Show the rain-rate/reflectivity legend when applicable. |
| `show_weather_legend` | boolean | `false` | Show the same thin top colour strip on shaded weather layers. Independent of the radar legend toggle. |
| `show_legend_button` | boolean | `true` | Show a colour-key button for layers with colour bands. Opens exact swatches and ranges, independently of strip visibility. |
| `show_layer_label` | boolean | `false` | Show the active layer name when it fits clear of controls and credits. |
| `show_attribution` | boolean | `true` | User-toggleable map and data attribution. Disabling it does not waive provider attribution requirements. |
| `square_style` | boolean | `false` | Use square corners for the card and controls. |
| `dark_basemap` | boolean | `true` | Legacy light/dark fallback used when a fixed style is not configured. |

### People and device markers

In **Map → Map entities**, choose people, devices, zones or other entities with
latitude and longitude attributes. Tap a marker for its Home Assistant details.
Markers move as Home Assistant updates their locations and disappear when their
location is unavailable. The map keeps its current view. Classic radar uses a
fixed BOM picture. Markers appear on the National map, including when it stands in for Classic radar. Locations stay in Home Assistant. The card uses initials when
an entity picture is missing, fails to load or is hosted elsewhere.

```yaml
type: custom:bom-radar-card
entities:
  - person.alex
  - entity: device_tracker.family_car
    name: Family car
    color: "#306b57"
```

### Lightning

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `show_lightning` | boolean | `true` | Show strikes when the [Blitzortung integration](https://github.com/mrk-its/homeassistant-blitzortung) is installed. |
| `lightning_fade_minutes` | number | `30` | Fade window from 1–120 minutes. |
| `lightning_pulse` | boolean | `true` | Pulse newly seen strikes; disabled when reduced motion is preferred. |
| `lightning_dot_size` | number | `5` | Strike radius from 2–12 px. YAML only. |

Lightning is inert when the Blitzortung integration is not installed. Fresh strikes start white/yellow and fade through amber to dark red before disappearing. The card reads the integration's local Home Assistant entities and makes no direct Blitzortung network request. The separate integration connects Home Assistant server-side to its public MQTT service.

Busy storms can create many short-lived strike entities. To keep their state changes out of Recorder without excluding other `geo_location` integrations, add this [supported entity-glob exclusion](https://www.home-assistant.io/integrations/recorder/#configure-filter) to `configuration.yaml` and restart Home Assistant:

```yaml
recorder:
  exclude:
    entity_globs:
      - geo_location.lightning_strike_*
```

See the integration's [configuration guidance](https://github.com/mrk-its/homeassistant-blitzortung#configuration) for its own setup and limits. Treat lightning as best-effort visual context, not as a safety warning. Lightning data &copy; [Blitzortung.org](https://www.blitzortung.org/).

### Compatibility

Frame times follow your Home Assistant language and clock format. The card uses your device’s time zone unless your profile selects the server time zone.

Unknown YAML keys are ignored so migrated dashboards continue loading. Use `radar_opacity` for the BOM overlay; keys from other radar cards such as `overlay_transparency` and `show_scale` are not supported.

## Common recipes

**Centre on a radar with distance rings**

```yaml
type: custom:bom-radar-card
radar_station: "71" # Sydney (Terrey Hills)
zoom_level: 8
show_range_rings: true
```

Search 68 radar sites by station or place name, state, radar number or product
ID in the visual editor. Selecting a site centres the national radar mosaic
there; it does not isolate observations from that radar.
On the rain rate, reflectivity and estimated rain 1 hr layers the site is
marked and labelled, for example **Newcastle · national mosaic**. Saved custom
coordinates are retained and used again when you choose **Home location**. Your
home marker remains at its separately configured location.

If BOM retires a site you selected, the card opens at your custom centre or
home location and the editor names the retired radar and its replacement.
Dampier (`15`) was retired in October 2026 and replaced by Karratha (`111`).

Rings adapt to zoom: 200 km at zoom 6; 100/200 km at 7; 50/100 km at 8;
20/40/60 km at 9; and 10/20/30 km at 10. They are distance guides, not coverage
boundaries or an indication that the radar is operating. They disappear on other
weather layers and below zoom 6. Zoom levels 9–10 require `allow_overzoom`.

The site list is bundled from BOM's [public radar-site layer](https://api.bom.gov.au/apikey/v1/mapping/overlays/radar_sites/FeatureServer/0)
(retrieved 23 October 2026, reviewed against BOM's radar feed in November
2026), plus five BOM radars that publish station products on BOM's FTP feed but
are not in that layer (Melbourne Broadmeadows, Darwin Airport, Perth Airport,
Hobart Airport and Norfolk Island). These options add no runtime API calls.

**Classic radar (experimental)**

```yaml
type: custom:bom-radar-card
station_product: IDR043 # Newcastle 128 km
map_height: 560
```

Classic radar is the single-radar picture from BOM's classic radar pages. Under
**Radar view**, choose **Classic radar**, search for a station and pick a
range. The card shows that radar's own BOM picture at its native square shape,
with BOM's terrain, range rings and place names, and plays it by the frames'
issued times. Zoom, pan and layer controls are hidden while it shows. Each card
chooses its own station and range.

It needs no extra setup. The loop starts with the newest 45 minutes and grows
while the dashboard stays open: to 90 minutes by default, or two hours with
`frame_count: 24`.

To load earlier frames on opening, add the optional
[BOM Radar Station integration](companion/README.md). The card uses it
automatically once it is set up. The first request downloads the history BOM currently has for that product.

**Appearance → Show title** adds a title such as
**Newcastle 128 km · Classic radar**. It sits beside the picture where there is
room and above it otherwise, never over it.

Product IDs are `IDR`, the two- or three-digit radar number, then the range:
`1` = 512 km, `2` = 256 km, `3` = 128 km, `4` = 64 km (for example `IDR712`
is Sydney 256 km and `IDR1063` is Townsville 128 km). New selections default to
128 km. Every listed radar has 128, 256 and 512 km products, and 49 of the 68
also have 64 km. The editor offers only the ranges BOM defines for that radar
and, with the integration installed, marks any BOM is not publishing right now.

If classic imagery is missing or more than 15 minutes old, the card keeps the
last picture while it loads the National map, then shows **Classic radar unavailable · showing National map**
with the station and range. Classic radar returns when a fresh picture loads. Your saved
station and range are kept through outages.

The fallback is always BOM's observed national radar: reflectivity, or rain
rate if that is the card's saved layer. A forecast or other layer saved for the
national map is kept for when you switch back to it. Classic radar cards have no
layer picker. If the imagery is not ready within about 8 seconds of the
card opening, the card starts with the mosaic labelled **Waiting for Newcastle
128 km · national mosaic** and switches over once a fresh frame loads. With
**Play once**, the card waits for the whole station sequence before playing
it.

**Play once when opening the dashboard**

Choose **Playback → When the card opens → Play once** in the visual editor, or:

```yaml
type: custom:bom-radar-card
startup_playback: once
```

The animation runs from the first frame to the final frame, then pauses.
Choose `paused` to start with a still image or `loop` for continuous playback.
Choose **Follow device setting** to start paused on devices that use reduced motion.
Play starts continuous playback in any mode. Pictures keep updating while paused.

Tap the timeline to pause on a picture. With the timeline focused, use the arrow
keys to step through available pictures. Home and End jump to the first and last
available picture. Page Up and Page Down move several pictures at a time. Turn on
**Playback → Show timeline handle** (`show_scrubber: true`) to add a small handle
you can drag.
Play becomes available as soon as the card has usable imagery. Scrolling the
card out of view suspends playback until it returns. A paused card stays paused.

Playback state survives temporary removal and reconnection of the same card,
map-style changes, and unrelated settings edits. A fresh page load or a newly
created card uses the startup preference again. Changing the startup preference
in the editor applies it immediately. With playback controls hidden, use the
editor to change modes or re-enable the controls to play manually.

<details>
<summary><strong>Automatic day/night basemap</strong></summary>

```yaml
type: custom:bom-radar-card
basemap_provider: bom
basemap_style: auto
```

Automatic mode follows Home Assistant's `sun.sun` state. If that entity is unavailable, `dark_basemap` supplies the fallback.

</details>

<details>
<summary><strong>Radar network coverage</strong></summary>

```yaml
type: custom:bom-radar-card
layer: reflectivity
show_radar_coverage: true
```

The optional overlay uses BOM's published radar-coverage MapServer tiles and
is only shown with rain rate or reflectivity. Dark shading marks areas outside
the radar network's coverage; transparent areas are covered. It is off by
default and does not make runtime metadata requests.

</details>

<details>
<summary><strong>BOM borders and reference overlays</strong></summary>

```yaml
type: custom:bom-radar-card
bom_reference_layers:
  - state_borders
  - forecast_districts
  - coastal_areas
show_place_names: true
```

These public BOM reference layers render above the weather overlay. Town and
city names use BOM's cached map tiles, which progressively add labels as the
map zooms in and apply BOM's own placement and deconfliction rules.

</details>

<details>
<summary><strong>Closer view with optional overzoom</strong></summary>

```yaml
type: custom:bom-radar-card
layer: reflectivity
zoom_level: 10
allow_overzoom: true
```

Overzoom enlarges BOM's native z8 tiles. It provides a closer view but no additional radar detail, so the result may look softer.

</details>

<details>
<summary><strong>Limit the in-card layer switcher</strong></summary>

```yaml
type: custom:bom-radar-card
layer: reflectivity
enabled_layers:
  - reflectivity
  - rain_rate
  - accumulation_1hr
  - wind_speed_kmh
  - air_temperature
```

</details>

<details>
<summary><strong>Center a maximum-width card with card-mod</strong></summary>

Requires the separate [card-mod](https://github.com/thomasloven/lovelace-card-mod) integration.

```yaml
type: custom:bom-radar-card
map_height: 600
card_mod:
  style: |
    :host {
      display: block;
      max-width: 750px;
      margin: 0 auto;
    }
```

</details>

## Available BOM layers

The visual editor and in-card switcher use these layer IDs. Observed layers initially show the latest observation, then playback loops from oldest to newest. Forecast layers start at the earliest available current or future timestamp.

<details>
<summary><strong>Show all 34 layer IDs</strong></summary>

| Layer ID | Category | Description |
| --- | --- | --- |
| `rain_rate` | Rain / observed | Rain rate in mm/h |
| `accumulation_1hr` | Rain / observed | Estimated one-hour rainfall accumulation |
| `accumulation_24hr` | Rain / observed | Accumulated 24-hour rainfall total |
| `reflectivity` | Rain / observed | Raw radar reflectivity in dBZ |
| `forecast_rain_50pct_3hr` | Rain / forecast | 50% chance forecast rain amount, three-hourly |
| `forecast_rain_50pct_daily` | Rain / forecast | 50% chance forecast rain amount, daily |
| `forecast_rain_25pct_3hr` | Rain / forecast | 25% chance forecast rain amount, three-hourly |
| `forecast_rain_25pct_daily` | Rain / forecast | 25% chance forecast rain amount, daily |
| `forecast_rain_10pct_3hr` | Rain / forecast | 10% chance forecast rain amount, three-hourly |
| `forecast_rain_10pct_daily` | Rain / forecast | 10% chance forecast rain amount, daily |
| `forecast_rain_chance_3hr` | Rain / forecast | Chance of at least 0.2 mm, three-hourly |
| `forecast_rain_chance_daily` | Rain / forecast | Chance of at least 0.2 mm, daily |
| `wind_speed_kmh` | Wind | Wind speed in km/h |
| `wind_speed_kt` | Wind | Wind speed in knots |
| `wind_direction` | Wind | Wind direction |
| `wave_total_height` | Waves | Total wave height |
| `swell_1_height` | Waves | Primary swell height |
| `swell_1_direction` | Waves | Primary swell direction |
| `swell_2_height` | Waves | Secondary swell height |
| `swell_2_direction` | Waves | Secondary swell direction |
| `wind_wave_height` | Waves | Wind-wave height |
| `air_temperature` | Temperature | Air temperature |
| `feels_like` | Temperature | Apparent temperature |
| `temperature_max_daily` | Temperature | Daytime maximum temperature |
| `temperature_min_daily` | Temperature | Overnight minimum temperature |
| `heatwave_severity` | Temperature | Heatwave severity |
| `relative_humidity` | Humidity & UV | Relative humidity |
| `dew_point` | Humidity & UV | Dew-point temperature |
| `uv_index` | Humidity & UV | UV index |
| `uv_max_daily` | Humidity & UV | Daily maximum UV index |
| `thunderstorms` | Significant weather | Thunderstorm overlay |
| `snow` | Significant weather | Snow overlay |
| `fog` | Significant weather | Fog overlay |
| `frost` | Significant weather | Frost overlay |

</details>

The built-in qualitative legend applies to `rain_rate` and `reflectivity` and
preserves the existing gradient.
With `show_weather_legend: true`, the other 29 shaded layers use the same 6px top
strip and shared renderer. Numerical layers use smooth gradients; categorical
layers (heatwave severity, thunderstorms, snow, fog and frost) use distinct colour
segments. Wind and swell direction layers use arrows, not a colour scale.
The strip overlays the map without increasing `map_height` or replacing the
optional layer-name badge. With the colour key enabled, tapping the strip opens
the same exact bands as the toolbar's **Colour key** button.

Map controls share one compact toolbar at the top right, with 44px targets on
touch devices. On short cards, the controls form a horizontal row and the optional
layer label moves below them. The colour key and layer picker open over the
toolbar inside the card. Both use a fixed header and scrollable body, with room
for playback underneath when height permits. On very short or partly visible
cards, the open panel temporarily hides playback to keep its contents usable.
Playback returns when the panel closes or more vertical space becomes available.
The layer picker uses a grouped grid: two columns
on typical narrow cards, three on wider cards, and one where space is very tight.
Its header stays visible while the choices scroll, and its bounds follow the
visible part of the card and screen. Selecting a layer closes the picker; reopening
reveals the current selection without scrolling the dashboard. Only one panel
opens at a time. Existing layer visibility settings still apply.
On very compact cards, the optional layer label hides if it would overlap the
toolbar, playback or credits, and returns when there is enough room. The active
layer remains available through the layer picker.
Card controls and open panels inherit the dashboard's theme colours by default
(`ui_theme: auto`), including custom themes. To override dashboard colours, choose
**Control theme → Light or Dark** under **Appearance**, or set:

```yaml
ui_theme: dark
```

`light` and `dark` use the card's built-in neutral backgrounds, text and accents,
even when the dashboard theme or its light/dark mode changes. Existing
`accent_color` overrides still work in every mode. Choose **Follow dashboard**
or remove `ui_theme` to restore the default behaviour. Unknown values fall back
to `auto`.

The settings editor and typography continue to follow Home Assistant. The
basemap's day/night style and marker colour remain independent, and weather
legend colours retain BOM's source values. Light/dark defaults provide fallbacks
when Home Assistant theme variables are unavailable.

Typography uses Home Assistant's `--ha-font-family-body`, then
`--primary-font-family`. The card bundles Inter (Latin variable font, SIL Open
Font License 1.1) as a fallback, followed by system fonts. No Google Fonts request,
additional Home Assistant resource or typography setting is needed. The font's
copyright and licence are included in the bundle; the card remains MIT.

`chrome_opacity` changes the compact toolbar, playback and badge backgrounds;
open layer and colour-key panels stay solid to keep text and swatches readable.

Enable **Hide idle controls** in the visual editor's **Appearance**
section, or set `auto_hide_controls: true`, for a map-only idle view after
10 seconds of inactivity. The toolbar, playback, time, weather-layer label and
map credits fade away; the map and any enabled thin top colour strip remain. The first tap
reveals the hidden interface without activating a hidden control. Pointer
movement also reveals it immediately. The colour strip still opens its key.
Controls stay visible while a panel is open or an interface control has keyboard
focus; reduced-motion preferences disable the fade. Auto-hide is off by default.
Because this option also hides map credits while idle, provider attribution
requirements still apply; leave it off when credits must remain continuously visible.

The **Colour key** button in the toolbar opens the exact colour swatches
and ranges for the displayed layer. It also works if the strip or layer selector
is hidden. Close it with the panel's close button, Escape, or a map
tap/pan/zoom. Direction-only layers have no colour-key button. Disable it with
`show_legend_button: false` or the visual editor; this also disables opening the
key from the strip. The panel is closed initially,
scrolls inside short cards, and does not change `map_height`.

Legend definitions are bundled, so they add no runtime API requests. Labels retain
BOM's wording; exact bands and units remain in the shared data and accessible
description. The strip is qualitative, not a numerical axis or an exact reading
at the home marker.
Changing `radar_opacity` or the basemap can affect the apparent tile colours.
The [legend data contract](docs/legend-data.md) documents all 34 layers and the
read-only upstream checker alongside the shared strip and panel behavior.

## Basemap providers

| Provider | Included styles | API key |
| --- | --- | --- |
| `bom` | Default, Dark, Auto | Not required |
| `carto` | Voyager Light, Dark Matter, Auto | Free key required for watermark-free raster tiles |
| `stadia` | Alidade Smooth, Smooth Dark, Bright, Outdoors, OSM Bright, Terrain, Satellite, Stamen Toner, Toner Lite | Domain auth or API key required |
| `esri` | World Imagery, World Topographic | May be required |

Set `basemap_provider: carto` to retain the card's older CARTO appearance. CARTO now authenticates its legacy raster tiles with a free key and is retiring those raster endpoints in favour of vector basemaps. BOM remains the durable no-key default. Provider access terms can change; if a third-party basemap rejects tile requests, configure that provider's authentication rather than changing BOM radar settings.

For the high-contrast black-and-white Stamen Toner map, choose **Stadia Maps →
Stamen Toner** in the card's map settings, or use:

```yaml
basemap_provider: stadia
basemap_style: stamen_toner
```

Choose **Stamen Toner Lite** (`basemap_style: stamen_toner_lite`) for a softer
monochrome map, or **Alidade Bright** (`basemap_style: alidade_bright`) for a
colour map with distinct parks and waterways.

The same Stadia authentication requirements below apply to these styles. They
change only the basemap; weather-layer colours and the controls theme stay independent.

### Getting basemap provider keys

`carto_api_key` is used only by CARTO. The existing `basemap_api_key` remains exclusive to Stadia Maps and Esri, while BOM receives neither field. Keeping CARTO separate prevents a Stadia Maps or Esri key left in an older dashboard configuration from being sent to CARTO after an upgrade. The visual editor clears both key fields when the provider changes.

> [!WARNING]
> `carto_api_key` and `basemap_api_key` are client-side credentials. They are stored in the dashboard
> configuration and are visible to browsers and in their tile requests. Never
> use an account password, administrator token, or confidential server key.
> Use a browser/client key with the narrowest available basemap permissions,
> origin or referrer restrictions, and usage limits.

<details>
<summary><strong>CARTO authentication</strong></summary>

CARTO's raster basemaps display an `API KEY REQUIRED` watermark without a valid key.

1. Request a free key from [CARTO's basemap key page](https://carto.com/basemaps/apikey/).
2. Add it as `carto_api_key` while using `basemap_provider: carto`.
3. Keep `show_attribution: true` to comply with CARTO's OpenStreetMap and CARTO attribution requirement.
4. Hard-refresh Home Assistant after adding the key because previously watermarked tiles may remain cached.

```yaml
type: custom:bom-radar-card
basemap_provider: carto
basemap_style: auto
carto_api_key: YOUR_CARTO_KEY
show_attribution: true
```

The card still exposes `show_attribution` as an end-user setting. Disabling it while using CARTO violates CARTO's requirement for visible OpenStreetMap and CARTO attribution; only disable attribution when the selected provider's terms permit it. CARTO's free key currently covers up to five million tile requests per calendar month. Its raster service is being retired, so new installations should prefer the default BOM basemap unless the CARTO appearance is specifically required.

- [CARTO API-key instructions](https://carto.com/basemaps/apikey/)
- [CARTO basemap terms](https://carto.com/legal/basemap-terms/)
- [CARTO attribution requirements](https://carto.com/attributions/)

</details>

<details>
<summary><strong>Stadia Maps authentication</strong></summary>

1. Create a Stadia Maps account.
2. Open the client dashboard and select your property.
3. Generate a browser API key or configure domain authentication for the origins where Home Assistant is opened.
4. If users access Home Assistant through more than one hostname, register each required hostname with the Stadia property.
5. Add the key as `basemap_api_key` when using key authentication.

Tile requests are made by each user's browser, not proxied through the Home
Assistant server. Domain authentication must therefore recognize the address
shown in the browser, such as the external Home Assistant hostname and any
separate internal hostname used directly.

```yaml
type: custom:bom-radar-card
basemap_provider: stadia
basemap_style: alidade_dark
basemap_api_key: YOUR_BROWSER_KEY
```

- [Authentication documentation](https://docs.stadiamaps.com/authentication/)
- [Client dashboard](https://client.stadiamaps.com/)
- [Pricing](https://stadiamaps.com/pricing/)

</details>

<details>
<summary><strong>Esri / ArcGIS authentication</strong></summary>

1. Create an ArcGIS Location Platform or ArcGIS Online account.
2. Create client API-key credentials with only the required basemap access and apply available origin or referrer restrictions.
3. Add the generated key as `basemap_api_key`.

- [API key authentication](https://developers.arcgis.com/documentation/security-and-authentication/api-key-authentication/)
- [Create an API key](https://developers.arcgis.com/documentation/security-and-authentication/api-key-authentication/tutorials/create-an-api-key/online/)
- [Basemap Styles service](https://developers.arcgis.com/rest/basemap-styles/)

</details>

## Layout and sizing

National cards use a fixed pixel height (300 by default). A numeric `map_height` also gives Classic radar a fixed height. Sections dashboards reserve a matching number of rows, rounded to the dashboard grid. Change `map_height` to resize a fixed-height card.

Classic radar with `map_height: auto` (or no height set) fits its square picture to the available width and makes room for enabled playback controls and a title band when needed. In a panel view it is centred and limited to the remaining screen height, so the playback bar stays on screen. It requests automatic rows in Sections dashboards and supplies a height estimate for masonry dashboards.

If a Sections dashboard has a height saved for the card (set by dragging it, or under **Layout** in the card editor), the picture shrinks to fit that height and the playback bar stays inside the card. Turn on **Fit height to content** under **Layout** to fill the card width again.

When a Lovelace view is hidden, detached, resized, or reconnected, the card guards Leaflet's cached dimensions and remeasures the visible container. This includes dashboard tabs, panel views, stacks, responsive columns, and card-mod width constraints.

## How it works

The card renders BOM's 256×256 PNG time-series tiles over the selected basemap:

1. Generate suitable timestamps from the selected layer's known observed or forecast update schedule.
2. Check the first and last timestamps with tiny BOM z0 tiles. If one boundary
   is repeatedly rejected and the adjacent replacement works, shift the whole
   window by one cadence while preserving its frame count. Broad or ambiguous
   network failures leave the generated schedule unchanged.
3. Load one tile layer per frame and animate through them locally.
4. Refresh the timestamps and layers every five minutes. Replacement frames
   load hidden behind the visible ones; the imagery, product label and time
   change together only once the replacement frame for the current view has
   fully loaded. While the page is hidden (a background tab, the app in the
   background, a screen that is off) playback stops and nothing is downloaded;
   when it is shown again the card resumes, and refreshes at once if it missed
   a refresh.
5. Treat a frame as usable only when every weather tile in view has loaded.
   A dry tile is a valid transparent image; a tile that fails after one retry
   makes its frame unavailable. Tiles Leaflet keeps just outside the view do
   not count. Playback skips unavailable or still-loading frames, and neither
   can be selected on the timeline: unavailable frames appear dotted and
   loading frames dimmed until they are ready.

Providers with separate label tiles render those labels above the weather overlay. BOM reference overlays are also kept above weather tiles so borders and districts remain readable.

### Technical details

| Item | Value |
| --- | --- |
| Weather service | BOM WMTS at `api.bom.gov.au` |
| Tile format | 256×256 transparent PNG |
| Projection | Australian-extent WMTS matrix sets based on EPSG:3857 |
| Native radar zoom | 0–8 |
| Optional display overzoom | Up to 10 |
| Map library | Leaflet 1.9.4, bundled into the self-contained card module |
| Refresh interval | Five minutes |

## Why BOM directly?

The card requests weather tiles from BOM's own mapping service rather than a third-party weather-data intermediary. That provides:

- BOM's native layer IDs and rendered products
- Observed and forecast products beyond a standard rain-radar view
- BOM's Australian tile extents and matrix offsets
- A direct, inspectable path from the browser to the public BOM tile endpoints

## Troubleshooting

### The card does not appear after installation

- Confirm the resource is loaded as a **JavaScript module**.
- Hard-refresh the browser or clear the Home Assistant frontend cache.
- Remove old BOM radar resources that may register a conflicting custom element.
- Look for `BOM-RADAR-CARD` in the browser console. Compare the installed version printed there with the [latest release](https://github.com/AshtonAU/bom-radar-card/releases/latest).

### The map changes width or framing after switching tabs

Upgrade to v1.11.0 or later and hard-refresh the browser. This release retains the cached-view and card-mod fixes while adding further guarded resize and reconnect handling.

### A CARTO basemap is watermarked, or a Stadia Maps or Esri basemap is blank

The BOM weather layer and third-party basemap are separate services. A CARTO `API KEY REQUIRED` watermark means its free `carto_api_key` is missing or invalid; add a valid key and hard-refresh to discard cached tiles. For Stadia Maps or Esri, add the selected provider's `basemap_api_key` or configure supported domain authentication. If browser developer tools show a `401` or `403` tile response, check that the exact Home Assistant hostname is allowed. BOM remains the no-key alternative.

<a id="the-card-says-not-updated-or-bom-imagery-unavailable"></a>

### The card says “No new picture from BOM” or “Weather map unavailable”

**No new picture from BOM · 20 min old** means the last refresh could not load a newer picture. The card keeps the last complete pictures and shows the age of the newest one. BOM's pictures sometimes arrive late, so this usually clears by itself. The card tries again every five minutes, and only warns once the newest picture is about 20 minutes old (25 for rain reflectivity). Forecast layers warn after an hour and say **No new forecast from BOM** and how long ago the forecast loaded.

**Weather map unavailable · retrying** means no complete weather map has loaded for this view yet. The message clears when the next picture loads.

### The timeline shows fewer frames than requested

National layers accept 1–9 frames. Classic radar accepts 1–24 (default 18), subject to available history. Some daily layers intentionally expose fewer frames because their useful published or generated horizon is shorter. Wave and UV forecasts spaced 12 or 24 hours apart also show fewer frames, because BOM forecasts them only three to four days ahead.

BOM's national radar layers hold 45 minutes of observations (nine five-minute frames), so the national radar loop cannot be made longer. Classic radar plays up to two hours.

### The map is blank outside Australia

BOM's tile matrices cover Australia and nearby waters rather than the full world. Keep the configured center inside the supported map bounds.

## Support and contributing

- [GitHub Discussions](https://github.com/AshtonAU/bom-radar-card/discussions): setup help, ideas, screenshots, and general feedback
- [GitHub Issues](https://github.com/AshtonAU/bom-radar-card/issues): reproducible bugs and concrete feature requests
- [CONTRIBUTING.md](CONTRIBUTING.md): development and contribution guidance
- [SECURITY.md](SECURITY.md): private vulnerability reporting guidance

For local visual QA, run `npm run preview:legends` and open the
[appearance preview](http://127.0.0.1:8124/visual) to use the card and
its settings editor together, with light/dark appearance controls. The root
preview route compares colour strips and exact source bands. Both previews build
in memory; changes there are not saved to Home Assistant or the release bundle.

If the card saves you time and you want to support maintenance, you can use [GitHub Sponsors](https://github.com/sponsors/AshtonAU) or [Buy Me a Coffee](https://buymeacoffee.com/ashtonau).

## Credits and license

- Weather and reference data: [Australian Bureau of Meteorology](http://www.bom.gov.au) (Commonwealth of Australia)
- Basemaps: BOM, [CARTO](https://carto.com/) with [OpenStreetMap](https://www.openstreetmap.org/copyright), [Stadia Maps](https://stadiamaps.com/), or [Esri](https://www.esri.com/), depending on configuration
- Map library: [Leaflet](https://leafletjs.com/) 1.9.4, bundled under the BSD 2-Clause License with its notice preserved in the release asset
- Lightning data: [Blitzortung.org](https://www.blitzortung.org/), when enabled

Released under the [MIT License](LICENSE). BOM data remains subject to the Bureau of Meteorology's [copyright notice](http://www.bom.gov.au/other/copyright.shtml).
