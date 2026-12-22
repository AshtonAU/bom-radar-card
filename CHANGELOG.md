# Changelog

## v1.18.1 - 2026-12-22

### Changed

- "No new picture from BOM" only appears once the newest picture is overdue,
  about 20 minutes old. One late picture no longer shows a warning.
- The README shows what the card looks like.

## v1.18.0 - 2026-12-22

### Added

- Classic radar can switch range from its playback bar. Pick 64, 128, 256 or
  512 km, whichever that radar offers. The picture stays on screen until the
  new range has loaded, and the card opens on your saved range again next
  time. Hide the control with `show_range_switch: false`.
- An optional timeline handle you can drag to move through the frames. Turn on
  **Playback → Show timeline handle** or set `show_scrubber: true`.
- Show people and devices on the national map with `entities`, or under
  **Map → Map entities** in the editor. Markers move as their location updates
  without moving the map, and tapping one opens its details in Home Assistant.

### Changed

- Classic radar's playback bar is attached beneath the picture, full width,
  instead of floating in a strip of its own.
- In a panel view, Classic radar fits the screen height too, so the playback
  bar stays on screen on wall tablets.
- The timeline is one control: tap anywhere on it, or use the arrow, Home and
  End keys. Frames still loading or missing are skipped. It looks the same as
  before.
- The card editor starts with the radar view. Classic radar shows its station,
  range and height first, and the national map settings it falls back to sit
  in their own section. Switching views and back keeps the height and location
  you set. Station search results are easier to read on phones.
- When a device asks for reduced motion, the radar starts paused unless you
  choose how it starts under **Playback → When the card opens**.
- Frame times follow your Home Assistant language and time format, the same as
  the rest of Home Assistant. With the default settings in English that means
  am and pm. Choose 24 hours under **Profile → Time format** to keep 24-hour
  times.
- The "Not updated" warning now reads "No new picture from BOM · 20 min old", so
  it is clear what is missing.
- Install steps now cover the Marketplace in Home Assistant 2026.11 and later.

### Fixed

- Classic radar no longer spills over the cards below it when the dashboard has
  a height saved for the card. The picture shrinks to fit and the playback bar
  stays inside the card. Turn on **Fit height to content** under **Layout** in
  the card editor to fill the card width again.
- Changing how Classic radar loads its pictures no longer leaves a gap with no
  radar on screen.
- Keyboard and screen reader users no longer land on the hidden national map
  behind Classic radar.
- Play is disabled until there is a radar frame to play, and status messages
  fit on phones.
- A missing background map now shows "Background map unavailable" instead of
  radar on a blank background.
- Playing once waits briefly for a late frame instead of skipping it, and the
  animation pauses while the card is scrolled out of view.
- Zooming in with `allow_overzoom` no longer hides the old picture warning.
- With `frame_count: 1`, the card shows the previous radar frame while BOM
  publishes the latest one.
- Lightning appears when the Blitzortung integration is added, without a
  browser refresh.
- BOM Radar Station integration 0.3.1 waits the full retry time after a failed
  BOM connection, stops downloads when it is unloaded, ends a download session
  after two minutes and frees memory sooner.

## v1.17.1 - 2026-12-02

### Changed

- Classic radar cards fit their height to the card's width, so the square
  picture fills the card with no empty space at the sides. Leave **Card height**
  blank (or set `map_height: auto`) for this; a height you set is kept. In the
  Home Assistant sections view the card takes the rows it needs.

## v1.17.0 - 2026-12-02

### Added

- **Classic radar** (**Map → Radar view → Classic radar**): BOM's single-radar
  picture, with its own terrain, range rings and place names, at 64, 128, 256
  or 512 km. It needs no extra setup. The loop starts at 45 minutes and grows
  while the dashboard stays open, to 90 minutes by default or two hours with
  `frame_count: 24`. This replaces the experimental "Station radar" of v1.16.0,
  which needed the BOM Radar Station integration.
- With the optional BOM Radar Station integration, classic radar plays its full
  loop as soon as the card opens. The card uses it automatically.

### Changed

- The classic radar title (**Newcastle 128 km · classic radar**) follows
  **Controls and appearance → Weather layer title** and is off by default. When
  shown, it sits beside or above the picture, never over it.
- The classic radar surround follows the dashboard theme.
- Shorter help text throughout the card settings.

## v1.16.0 - 2026-11-29

### Added

- Add a searchable radar picker (`radar_station`, **Map → Radar view → National
  map**) to start and recenter on any of 68 BOM radars, and optional distance
  rings (`show_range_rings`). Search by station or place name, state, radar
  number or product ID. The selected site is labelled as the national mosaic,
  the home marker stays at home, and neither option adds network requests.
  Retired Dampier is no longer listed; a saved retired or unknown site opens at
  the custom centre or home location with an explanation in the editor.
- Add experimental, optional station radar imagery (`station_product`, **Map →
  Radar view → Station radar**; the editor offers the choice once the
  integration below is set up, so other cards and editors are unchanged).
  Station cards play a longer loop than the national map: 18 frames (about 90
  minutes) by default and up to 24 (about two hours), from the 90 minutes to
  two hours of frames BOM keeps. In detail: any radar's own BOM rain product at 512, 256, 128 or 64 km
  where BOM offers it (253 products across 68 radars), at its native square
  aspect ratio with BOM's range rings and place names and playback by issued
  times. New selections default to 128 km, and a range picker lists only that
  radar's ranges. Existing `station_product: IDR043` cards are unchanged. It is
  delivered by the new optional BOM Radar Station integration (`companion/`),
  set up once per Home Assistant server, which fetches only the products cards
  are showing from BOM's anonymous FTP service and serves them through
  authenticated Home Assistant endpoints. When station imagery is missing or
  stale, the card keeps the last station frame while it prepares the national
  mosaic, labels the fallback with the station and range, and returns only after
  a fresh station frame decodes. A station frame that fails to load is
  requested again, and overlays BOM updates replace the shown ones once the new
  set has loaded. A saved station and range are kept through
  outages, and a manifest for any other station or range is never shown. The
  fallback is always observed national radar (reflectivity, or rain rate when
  saved), whatever layer the national map uses; station cards have no layer
  picker. Startup shows the labelled mosaic if the station is not ready within
  about 8 seconds, every request to the integration has a deadline, and a
  request that misses it is abandoned rather than reused. **Play once** plays
  the complete station sequence. The integration caches only complete, intact
  images, backs off after a refused login or failed session (holding back other
  connections meanwhile) and while BOM publishes no current frame, and resets
  to the normal cadence when fresh imagery returns. The editor no longer
  reports every station as not publishing when BOM's feed could not be listed.

- Add **Playback → Forecast frames** (`forecast_step_hours: 3 | 6 | 12 | 24`) to
  space the frames of 3-hourly forecast layers further apart. BOM publishes
  about a week of these forecasts but nine consecutive frames only reach the
  next day; 12-hour spacing plays the next four days and daily spacing the next
  five. Wave and UV forecasts cover fewer days and show fewer frames at the
  longer spacings. Radar and daily layers are unchanged.
- Frame times follow the Home Assistant profile: **Use server time zone** shows
  the server's zone, and a 12-hour time format shows am/pm. Without those
  settings times stay 24-hour in the browser's zone, as before.

### Fixed

- Stop playback and skip refreshes while the page is hidden, and refresh at once
  when it is shown again after missing a refresh, so a reopened dashboard does
  not sit on old radar until the next five-minute tick.
- Keep the map, loaded frames and a layer chosen from the picker when the same
  configuration is applied again, as some templating and layout cards do on
  every state change. Previously each one rebuilt the card.
- A card that cannot start no longer rebuilds itself on every Home Assistant
  state update. The first failure is retried by the next update, later ones
  after 5, 10, 20 … 60 seconds.
- Reduce the work done on every animation frame, and in Safari and iOS browsers
  draw the controls on their own layer so playback does not repaint them. This
  targets the flickering controls reported on busy Safari dashboards (#30); it
  could not be reproduced locally, so it is unconfirmed until tested there.
- BOM Radar Station integration: keep two hours of frames instead of ten
  frames, ignore the stray years-old frame files BOM's feed holds for some
  radars, and add downloadable diagnostics.
- BOM Radar Station integration: an empty frame listing no longer discards the
  cached frames; a session that fails part-way keeps what it had fetched; a
  product whose fetch is running is never evicted; requests during unload are
  refused cleanly; failing overlays are logged once instead of every ten
  minutes; and an unexpected error during setup shows a message in the form.
- Keep the last complete radar frame on screen through refreshes. Replacement
  frames load behind the visible ones and the imagery, product label and time
  label change together once the new frame has fully loaded for the current
  view. A slow or failed refresh no longer blanks the map or advances the time
  over old imagery.
- Stop showing failed weather tiles as clear weather. A tile that fails its
  retry makes its frame unavailable: playback skips it, the timeline shows it
  dotted, and a displayed frame that fails after a pan gives way to the nearest
  complete one. Genuinely dry (transparent) tiles still count as valid imagery.
  Only tiles in view count, not tiles Leaflet keeps just outside it after a pan.
- Fill the strip, up to half a tile wide, that could stay empty along one edge
  of the map at some zoom levels. BOM's tile grid is offset from the map's, and
  tiles are now chosen, and checked for readiness, by where they are drawn.
- Frames that are still loading appear dimmed on the timeline and cannot be
  selected with the mouse or keyboard; they become selectable once ready.
- Show **Not updated · N min old** when a refresh cannot load new imagery, and
  **BOM imagery unavailable · retrying** when nothing usable has loaded. Both
  recover automatically on the next successful refresh, and playing or paused
  playback is preserved throughout.

## v1.15.0 - 2026-10-16

### Added

- Add an optional **Map → Boundaries and landmarks → Town and city names**
  toggle (`show_place_names: true`). Labels use BOM's official cached map
  tiles and follow BOM's zoom and deconfliction rules.
- Add **Playback → When the card opens**, with continuous playback (the default),
  play once, and start paused modes. YAML: `startup_playback: loop | once | paused`.
  Play once pauses on the final frame; pressing Play then starts normal looping.
  Paused cards continue refreshing their weather data.

### Fixed

- Preserve playback state through card reconnects, automatic day/night map
  changes and unrelated settings edits. Keep one-shot progress through refreshes
  and reconnects, and synchronize the playback button with the actual state.

## v1.14.0 - 2026-09-28

### Added

- Add an optional Lock map position setting so swipes scroll the dashboard instead
  of moving the map. Zoom buttons, playback and layers remain available. Addresses #26.
- Add Stamen Toner Lite and Alidade Bright to the Stadia Maps style choices.
- Add Stamen Toner under Stadia Maps in the map-style settings: a high-contrast
  black-and-white basemap suited to e-ink displays. Thanks to @jonathon-m in #25.

## v1.13.0 - 2026-09-21

### Added

- Add a Controls theme setting (`ui_theme: auto | light | dark`). Keep dashboard
  colours by default, or select a neutral light/dark palette for the card and its
  controls and panels. Custom accent colours still apply; map styles, marker
  colours and settings-editor appearance remain independent. Addresses #24.

## v1.12.0 - 2026-09-12

### Changed

- Replace the narrow layer menu with a responsive grouped grid and fixed close
  header. Keep scrolling inside the picker, constrain it to the visible screen
  and card, and reveal the selected layer without moving the dashboard.
- Inherit Home Assistant typography and use softer, consistent control corners.
  Bundle licensed Inter as a fallback after the dashboard's font variables,
  followed by system fonts; retain the MIT project licence and include the
  font's OFL notice in the build.
- Make card controls, panels and the visual editor inherit dashboard theme
  colours, including custom themes, with light/dark fallbacks for missing theme
  variables. Use Home Assistant's primary colour for the default UI accent and
  preserve existing optional overrides. Appearance follows the dashboard without
  a separate card theme picker; basemap day/night styles and BOM legend colours
  remain independent. Keep open panels solid when control opacity is reduced.
- Group editor settings into collapsible sections, use sentence-case labels
  and layer names, and display opacity as percentages. Layer IDs and fractional
  YAML opacity values remain unchanged.
- Keep playback hover feedback on the icon only, without a background circle.
- Use a neutral, theme-aware loading spinner rather than the UI accent colour.
- Match playback to the compact toolbar, improve layer-name and timestamp
  readability, and enlarge timeline hit areas without adding visual weight.
  Layer menus support Escape and focus return independently of the colour key;
  playback exposes its state and decorative motion honours reduced motion.
- Consolidate map controls into one compact toolbar with consistent spacing,
  keyboard focus indicators and 44px touch targets. Colour keys and layer menus
  overlay the toolbar inside the card, with fixed headers, internal scrolling,
  and room for playback underneath when height permits. Short cards use a
  compact toolbar that wraps on narrow widths, with the layer label below it.
  Hide the optional layer label when it cannot fit clear of controls and credits,
  restoring it when space becomes available.
  Panels temporarily hide playback if needed for readable content, restoring it
  when they close or more space becomes available.
- Generate the existing smooth radar strip from the shared BOM colour tables,
  removing its duplicate hard-coded palette while preserving the exact gradient
  stops and six-pixel height. Screen-reader labels distinguish reflectivity from
  rain rate and describe the strip as qualitative.
- Use one renderer and one 6px top-strip layout for all 31 colour-bearing layers.
  Numerical palettes blend smoothly; categorical palettes retain hard boundaries.
  The expanded key uses the same source data for exact swatches and ranges.

### Added

- Added optional `auto_hide_controls` (off by default). After 10 seconds of
  inactivity, the toolbar, playback, time, weather-layer label and attribution
  fade away, leaving the map and any enabled top colour strip. Pointer movement or a first
  reveal-only tap restores the interface. Open panels and keyboard-focused
  controls stay visible; the colour strip remains interactive. Reduced-motion
  preferences disable the fade. Provider attribution requirements still apply.
- Added a default-on, configurable colour-key button beside the layer selector.
  Its initially closed panel shows exact BOM swatches and units for all 31
  colour-bearing layers, independently of strip visibility. Supports Escape,
  focus return, map-interaction dismissal and disconnect cleanup. Direction-only
  layers hide the button. Tapping the strip opens the same panel, including on
  initial load and after reconnecting the card; both triggers share its open state.
- Added presentation-independent legend definitions for all 34 weather layers:
  31 verified BOM colour tables and three direction-arrow definitions. Rain rate
  and reflectivity retain distinct units and band labels.
- Added a read-only `check:legends` command to detect upstream colour, label or
  direction-renderer changes, plus deterministic data and lifecycle tests.
- Added an optional, default-off `show_weather_legend` strip and a
  local `preview:legends` comparison for Chromium visual QA. The existing radar
  gradient, map height and strip visibility defaults are unchanged.
- Added `/visual` to the local preview server for using the card and settings
  editor together in light and dark appearance. Preview edits stay local and
  do not update a Home Assistant dashboard.

## v1.11.1 - 2026-08-28

### Fixed

- Applied a dedicated `carto_api_key` to both CARTO base and label tile requests using
  CARTO's documented `?key=` parameter, restoring watermark-free authenticated
  raster basemaps. This builds on the original CARTO key support contributed by
  [@bossanova808](https://github.com/bossanova808) in
  [#23](https://github.com/AshtonAU/bom-radar-card/pull/23).
- Kept CARTO credentials separate from the existing Stadia Maps and Esri
  `basemap_api_key`, so a key retained by an older CARTO configuration is never
  sent to CARTO after upgrading.
- Cleared both provider-specific basemap key fields in the visual editor
  whenever the provider changes so a key is not sent to a different service.
- Added the required OpenStreetMap credit to CARTO attribution and made the
  visible attribution control easier to read. The existing `show_attribution`
  option remains available and enabled by default.
- Restored Leaflet's pane stacking order and absolute marker positioning so
  the home marker remains above loaded map and weather tiles through redraws.

### Documentation

- Documented CARTO's free-key requirement and dedicated config field, cached
  watermark recovery, attribution terms, provider-specific key handling, and
  planned retirement of its raster basemap endpoints.

## v1.11.0 - 2026-08-16

v1.11.0 is a backward-compatible reliability release based on a fresh review
of BOM's current mapping services. It adds an optional radar-network coverage
overlay, improves publication-rollover and Home Assistant lifecycle handling,
and makes the card self-contained by bundling Leaflet. Existing configuration,
defaults, weather layers, and frame limits remain unchanged.

### Added

- Added an optional, default-off overlay that shades areas outside BOM's radar
  network coverage for rain rate and reflectivity, available in YAML and the
  visual editor without a runtime metadata request.

### Fixed

- Locked Home Assistant sections-grid rows to the fixed height derived from
  `map_height`, avoiding a resize affordance that could not resize the map.
- Made visual-editor configuration events bubble across the editor shadow root
  so Home Assistant wrappers can receive them reliably.
- Started three-hour forecast timelines at the next current or future cadence
  instead of briefly requesting an expired first frame during BOM rollovers.
- Prevented blank edge frames when BOM advances a publication window by
  validating its first and last timestamps with tiny WMTS tiles and shifting a
  confirmed rollover without reducing the configured frame count.
- Added a guarded browser-resize fallback so Leaflet remeasures after a hidden
  or backgrounded dashboard misses its `ResizeObserver` delivery.
- Prevented a browser error when Home Assistant disconnects or reconnects a
  lightning-enabled card immediately after a resize.
- Retried a failed BOM image tile once before using the transparent fallback,
  recovering from short-lived upstream edge errors without creating a loop.
- Kept the current radar visible during refreshes and failed or overlapping
  layer switches, preventing stale results, blank maps, or a layer label that
  did not match the displayed data.

### Changed

- Bundled Leaflet 1.9.4 into the card so every instance uses the same
  module-local map engine without downloading Leaflet from a third-party CDN or
  overwriting a global owned by Home Assistant or another card.
- Preserved existing configuration, defaults, and layer frame limits. The new
  radar-coverage overlay remains off unless explicitly enabled.

## v1.10.1 - 2026-08-02

### Fixed

- Preserved card-mod's injected host styles when Home Assistant reconnects a
  cached Lovelace view, preventing width constraints from disappearing and the
  radar from rendering wider after switching dashboard tabs.
- Kept Leaflet's cached map size stable while a container is hidden, and
  re-measured its padding-box size when it becomes visible or its responsive
  layout changes. This prevents stale framing during other visibility paths.

### Documentation

- Reworked the README into a shorter, grouped reference with clearer setup,
  configuration, recipes, layer, sizing, and troubleshooting guidance.

### Validation

- Passed the unit, coverage, build, package, dependency-audit, syntax, and
  committed-bundle parity checks.
- Passed the issue 17 browser lifecycle matrix on desktop, mobile, fractional
  device-pixel-ratio, and ResizeObserver-only configurations. The v1.10.0
  positive control reproduced the original failures while v1.10.1 did not.

## v1.10.0 - 2026-07-06

### Added
- Optional live Blitzortung lightning-strike overlay. When the
  [Blitzortung integration](https://github.com/mrk-its/homeassistant-blitzortung)
  is installed, recency-coloured strike dots are drawn on the radar (on by default).
  New options: `show_lightning`, `lightning_fade_minutes`, `lightning_pulse`,
  `lightning_dot_size`.

### Maintenance
- Updated the Rollup build tooling and lockfile to clear dev-dependency audit findings.

### Validation
- Verified the Blitzortung overlay with unit tests, a local Chromium smoke test,
  and the existing browser/all-layer regression harnesses.

## v1.9.0 - 2026-06-25

### Added

- Added BOM-native Snow and Frost significant-weather WMTS layers.

### Validation

- Verified Snow and Frost against the current BOM WMTS capabilities, live PNG tile content, and browser rendering through the bundled card.

## v1.8.0 - 2026-06-05

### Added

- Added a no-key `bom` basemap provider using the public BOM `basemap_default` and `basemap_dark` MapServer tiles verified against the current BOM map stack.
- Added `uv_max_daily`, a BOM-native daily maximum UV Index layer verified against the public WMTS endpoint.
- Added optional `show_bom_boundaries` support using BOM's public `state_borders` MapServer image tiles.
- Added optional `bom_reference_layers` support for verified BOM MapServer reference overlays: state borders, coastal areas, forecast districts, drainage divisions, railways, and lakes.

### Changed

- Changed the default basemap provider to BOM, with day/night auto mode using BOM's default and dark basemaps unless a provider/style is configured.
- Users who want the previous CARTO look can keep it by setting `basemap_provider: carto` and the preferred fixed `basemap_style`.

### Fixed

- Hardened refresh/playback handling so data refreshes stop and resume animation cleanly, ignore stale rebuilds, guard invalid frame indexes, and clear map-layer state during cleanup.
- Sanitized numeric YAML/editor config values before runtime use, including map height, zoom, opacity, frame count, and animation delays.
- Hardened provider/style/layer registry lookups so inherited object keys cannot be treated as valid configuration.
- Fixed Leaflet loader retry handling after a transient CDN/script-load failure.
- Hardened the CI workflow with read-only token permissions and pinned action commit references.

### Documentation

- Documented the BOM-native basemap provider.
- Documented the optional BOM reference overlays.

## v1.7.0 - 2026-05-31

### Added

- Added optional `basemap_style: auto` mode, which uses Home Assistant's `sun.sun` state to switch between the provider's light daytime basemap and dark nighttime basemap.
- Added visual editor support for the auto day/night basemap style.

### Documentation

- Documented the new auto day/night basemap mode and updated release references for `v1.7.0`.

## v1.6.6 - 2026-05-29

### Fixed

- Fixed excess whitespace under the card in Home Assistant masonry and sections views by making the layout size estimate match the rendered `map_height`.
- Stopped playback controls from adding phantom layout height. Playback is overlaid on the map, so it no longer changes the reserved card height.
- Fixed BOM capabilities loading so the request is only used from CORS-safe contexts. Home Assistant browser dashboards now go straight to generated current timestamps instead of attempting a known-blocked capabilities request before falling back.
- Rebuilt the card when Home Assistant calls `setConfig()` after the map is already initialized, keeping editor/runtime config changes aligned with the rendered map.
- Reset playback state during runtime rebuilds so a paused card cannot come back with stale controls or no visible way to resume.
- Updated the embedded card banner version to match the package release.

### Documentation

- Clarified how `map_height`, `getCardSize()`, and sections-grid rows relate to each other.
- Documented that unknown migrated keys are ignored, and that `overlay_transparency` and `show_scale` are not supported options for this card.
- Updated release references and issue-template version hints for `v1.6.6`.

## v1.6.5 - 2026-05-11

### Fixed

- Fixed Home Assistant sidebar / SPA navigation returning to a dashboard with the card stuck in the loading state.
- Delayed card initialization until the element is connected and both config and Home Assistant state are available.
- Added lifecycle tokens so stale async initialization, Leaflet loading, and radar data loading cannot update a card after it has been disconnected and reconnected.
- Cleaned up partially-created Leaflet maps when initialization fails so a later retry can start from a clean state.
- Re-invalidated Leaflet size after attach and resize so maps recover correctly in Home Assistant sections views and hidden-to-visible dashboard layouts.
- Guarded BOM tile fallback completion so tile error fallback cannot call Leaflet's tile completion callback more than once.

### Verification Notes

- Verified with local Node regression checks for detached config/state setup, connected-first setup, SPA detach/reconnect, stale async initialization, stale radar data loading, partial map cleanup, and BOM tile fallback completion.
- Verified with browser lifecycle and live visual harnesses using real Leaflet, CARTO basemap tiles, and BOM WMTS tile requests.
- CI verifies the production bundle builds and committed `dist/bom-radar-card.js` remains current.

### Verified

- `npm run build`
- `node --check src/bom-radar-card.js`
- `git diff --check`
- `npm audit --omit=dev`
- `npm ci --dry-run`
- Browser preview with real map tiles
- Browser lifecycle harness
- Browser live harness covering overlay switching, timestamp labels, zoom, recenter, detach/reattach, hidden-to-visible, and narrow layout behavior
