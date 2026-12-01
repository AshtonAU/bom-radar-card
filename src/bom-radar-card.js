/**
 * BOM Radar Card for Home Assistant
 * Uses native BOM WMTS tiles from api.bom.gov.au
 *
 * Author: Ashton Turner (github.com/AshtonAU)
 * License: MIT
 */

import * as Leaflet from 'leaflet/dist/leaflet-src.esm.js';

import { BOM_LAYER_GROUPS, BOM_LAYERS, BOM_TILE_MATRIX_SETS } from './bom-layers.js';
import {
  collectLightningStrikes,
  colorForAge,
  guardLightningRenderer,
  isBlitzortungLoaded,
  opacityForAge,
  pulseScale,
  removeLightningLayers,
} from './lightning.js';
import { getFixedHeightGridOptions } from './grid-options.js';
import { TILE_FAILED, TILE_OUT_OF_BOUNDS, loadImageWithRetry } from './image-retry.js';
import { createResizeGuardedMap, invalidateMapSizeIfVisible } from './map-resize.js';
import {
  FRAME_FAILED,
  FRAME_PENDING,
  FRAME_READY,
  createFrameCommitWaiter,
  createShiftedTileBounds,
  findNearestReadyFrame,
  findNextPlayableFrame,
  formatDataAge,
  getFrameStateFromTiles,
  getVisibleTileKeys,
  hasPlayableFrameAfter,
} from './radar-frames.js';
import {
  RADAR_COVERAGE_TILE_OPTIONS,
  RADAR_COVERAGE_TILE_URL,
  shouldShowRadarCoverage,
  supportsRadarCoverageLayer,
} from './radar-coverage.js';
import {
  RADAR_STATIONS,
  getNearestRadarStation,
  getRadarStation,
  getRangeRingDistances,
  getRangeRingLabelPosition,
  getRetiredRadarStation,
  hasRadarStationValue,
  supportsRadarRangeRings,
} from './radar-stations.js';
import { replaceShadowContentPreservingCardMod } from './shadow-content.js';
import {
  STATION_IMAGE_LAYERS_ABOVE,
  STATION_IMAGE_LAYERS_BELOW,
  STATION_CATALOGUE_RETRY_MS,
  STATION_IMAGE_TIMEOUT_MS,
  STATION_LOADING_RETRY_MS,
  STATION_MANIFEST_TIMEOUT_MS,
  STATION_MIN_OVERLAY_SIZE,
  STATION_POLL_MS,
  STATION_STALE_MS,
  STATION_STARTUP_WAIT_MS,
  classifyStationError,
  fetchStationCatalogueStatus,
  getDefaultStationRange,
  getHassConnectionKey,
  getStationApiPath,
  getStationProduct,
  getStationProductId,
  getStationRanges,
  getStationsWithProducts,
  isStationIntegrationLoaded,
  isStationManifestFresh,
  loadStationImage,
  normalizeStationProductValue,
  parseStationManifest,
  parseStationProductId,
  withStationDeadline,
} from './station-products.js';
import {
  DIRECT_STATION_MAX_FRAMES,
  getDirectFrameUrl,
  getDirectLayerUrl,
  getDirectStationManifest,
  loadDirectStationImage,
} from './station-direct.js';
import { searchRadarStations } from './station-search.js';
import {
  createImageAvailabilityProbe,
  createTimestampAvailabilityResolver,
} from './timestamp-availability.js';
import { formatLayerTimestamp, getTimePreferences } from './time-format.js';
import {
  DEFAULT_FORECAST_STEP_HOURS,
  generateFallbackTimestamps,
  getForecastFrameStride,
  normalizeForecastStepHours,
  supportsForecastStep,
} from './timestamps.js';
import { getLegendConfig, renderLegendHtml, renderLegendBandsHtml } from './legend.js';
import { loadUiFont } from './ui-font.js';
import { getLayerPickerBounds } from './layer-picker-layout.js';
import { UI_THEME_CSS, getUiTheme, normalizeUiTheme, syncUiTheme, observeUiTheme } from './ui-theme.js';
import { createAutoHideControls } from './auto-hide-controls.js';

const CARD_VERSION = '1.17.0';
const DEFAULT_ACCENT_COLOR = '#00BCD4';
const DEFAULT_UI_ACCENT_COLOR = '#F8FAFC';

console.info(
  `%c BOM-RADAR-CARD %c v${CARD_VERSION} `,
  'color: #00BCD4; font-weight: bold; background: #1a1a2e',
  'color: white; font-weight: bold; background: #16213e',
);

// BOM WMTS Configuration
const BOM_WMTS_BASE = 'https://api.bom.gov.au/apikey/v1/mapping/timeseries/wmts';

const DEFAULT_ENABLED_LAYERS = Object.keys(BOM_LAYERS);

const MIN_MAP_ZOOM = 3;
const MAX_BOM_NATIVE_ZOOM = 8;
const MAX_DISPLAY_ZOOM = 8;
const MAX_OVERZOOM_DISPLAY_ZOOM = 10;
const MAX_MAP_HEIGHT = 4096;
const MAX_TIMEOUT_DELAY_MS = 2147483647;
const RADAR_REFRESH_INTERVAL_MS = 300000;
// BOM's national products hold nine frames. Its station feed holds roughly 85
// to 130 minutes of five-minute frames, so station cards play 90 minutes by
// default and up to two hours.
const MAX_MOSAIC_FRAMES = 9;
const DEFAULT_STATION_FRAMES = 18;
const MAX_STATION_FRAMES = 24;
// A card that keeps failing to initialise retries on this schedule instead of
// on every Home Assistant state update.
const INIT_RETRY_BASE_MS = 5000;
const INIT_RETRY_MAX_MS = 60000;
const BASEMAP_STYLE_AUTO = 'auto';
const STARTUP_PLAYBACK_OPTIONS = [
  ['loop', 'Play continuously'],
  ['once', 'Play once'],
  ['paused', 'Start paused'],
];
const FORECAST_STEP_OPTIONS = [
  [3, 'Every 3 hours'],
  [6, 'Every 6 hours'],
  [12, 'Every 12 hours'],
  [24, 'Once a day'],
];

// What the chosen spacing plays for a layer, for the editor's help text.
function describeForecastSpan(layerConfig, frameCount, forecastStepHours) {
  if (!supportsForecastStep(layerConfig)) {
    return 'Applies to 3-hourly forecast layers such as rain chance, wind and temperature. Radar and daily layers always show every frame.';
  }
  const frames = generateFallbackTimestamps(
    layerConfig, frameCount, new Date(), getForecastFrameStride(layerConfig, forecastStepHours),
  ).length;
  const hours = (frames - 1) * forecastStepHours;
  const span = hours < 48 ? `${hours} hours` : `${Number((hours / 24).toFixed(1))} days`;
  if (frames < 2) return 'One frame shows the start of this forecast.';
  const reach = `${frames} frames play the next ${span} of this forecast.`;
  return frames < frameCount
    ? `${reach} BOM forecasts this layer fewer days ahead, so it has fewer frames at this spacing.`
    : `${reach} Space frames further apart to play more days.`;
}
const normalizeStartupPlayback = (value) => STARTUP_PLAYBACK_OPTIONS.some(([mode]) => mode === value) ? value : 'loop';
const SUN_ENTITY_ID = 'sun.sun';

const HALF_EXTENT = 20037508.342789244;
const WORLD_EXTENT = HALF_EXTENT * 2;
const MAX_BOM_MAPSERVER_NATIVE_ZOOM = 10;
const RADAR_RANGE_PANE = 'bomRadarRangePane';
const RADAR_COVERAGE_PANE = 'bomRadarCoveragePane';
const RADAR_COVERAGE_PANE_Z_INDEX = 350;
const BOM_REFERENCE_OVERLAY_BASE_URL = 'https://api.bom.gov.au/apikey/v1/mapping/overlays';
const BOM_REFERENCE_OVERLAY_STYLES = {
  state_borders: { name: 'State borders' },
  towns_and_cities: { name: 'Town and city names' },
  coastal_areas: { name: 'Coastal areas' },
  forecast_districts: { name: 'Forecast districts' },
  drainage_divisions: { name: 'Drainage divisions' },
  railways: { name: 'Railways' },
  lakes: { name: 'Lakes' },
};

const BASEMAP_PROVIDER_NAMES = {
  carto: 'CARTO',
  bom: 'BOM',
  stadia: 'Stadia Maps',
  esri: 'Esri',
};
const DEFAULT_BASEMAP_PROVIDER = 'bom';

const CARTO_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, &copy; <a href="https://carto.com/attributions">CARTO</a> | &copy; <a href="http://www.bom.gov.au">BOM</a>';
const BOM_ATTRIBUTION = '&copy; <a href="http://www.bom.gov.au">BOM</a>';
const STADIA_ATTRIBUTION = '&copy; <a href="https://www.stadiamaps.com">Stadia Maps</a> &copy; <a href="https://openmaptiles.org/">OpenMapTiles</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> | &copy; <a href="http://www.bom.gov.au">BOM</a>';
const STADIA_STAMEN_ATTRIBUTION = '&copy; <a href="https://www.stadiamaps.com">Stadia Maps</a> &copy; <a href="https://stamen.com/">Stamen Design</a> &copy; <a href="https://openmaptiles.org/">OpenMapTiles</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> | &copy; <a href="http://www.bom.gov.au">BOM</a>';
const STADIA_SATELLITE_ATTRIBUTION = '&copy; <a href="https://www.stadiamaps.com">Stadia Maps</a> &copy; CNES, Distribution Airbus DS, &copy; Airbus DS, &copy; PlanetObserver (Contains Copernicus Data), &copy; <a href="https://openmaptiles.org/">OpenMapTiles</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> | &copy; <a href="http://www.bom.gov.au">BOM</a>';
const ESRI_IMAGERY_ATTRIBUTION = 'Tiles &copy; Esri, Maxar, Earthstar Geographics | Labels &copy; Esri | &copy; <a href="http://www.bom.gov.au">BOM</a>';
const ESRI_TOPO_ATTRIBUTION = 'Tiles &copy; Esri, TomTom, Garmin, FAO, NOAA, USGS, OpenStreetMap contributors | &copy; <a href="http://www.bom.gov.au">BOM</a>';

const BASEMAP_PROVIDER_STYLES = {
  carto: {
    dark: {
      name: 'CARTO Dark Matter',
      baseUrl: 'https://{s}.basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}{r}.png',
      labelsUrl: 'https://{s}.basemaps.cartocdn.com/dark_only_labels/{z}/{x}/{y}{r}.png',
      attribution: CARTO_ATTRIBUTION,
      background: '#0d1117',
    },
    light: {
      name: 'CARTO Voyager',
      baseUrl: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager_nolabels/{z}/{x}/{y}{r}.png',
      labelsUrl: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager_only_labels/{z}/{x}/{y}{r}.png',
      attribution: CARTO_ATTRIBUTION,
      background: '#f2f3f0',
    },
  },
  bom: {
    default: {
      name: 'BOM Default',
      baseUrl: 'https://api.bom.gov.au/apikey/v1/mapping/basemaps/basemap_default/MapServer/tile/{z}/{y}/{x}?blankTile=false',
      labelsUrl: null,
      attribution: BOM_ATTRIBUTION,
      background: '#e8eef2',
      maxNativeZoom: MAX_BOM_MAPSERVER_NATIVE_ZOOM,
    },
    dark: {
      name: 'BOM Dark',
      baseUrl: 'https://api.bom.gov.au/apikey/v1/mapping/basemaps/basemap_dark/MapServer/tile/{z}/{y}/{x}?blankTile=false',
      labelsUrl: null,
      attribution: BOM_ATTRIBUTION,
      background: '#111827',
      maxNativeZoom: MAX_BOM_MAPSERVER_NATIVE_ZOOM,
    },
  },
  stadia: {
    alidade_dark: {
      name: 'Alidade Smooth Dark',
      baseUrl: 'https://tiles.stadiamaps.com/tiles/alidade_smooth_dark/{z}/{x}/{y}{r}.png',
      labelsUrl: null,
      attribution: STADIA_ATTRIBUTION,
      background: '#0d1117',
    },
    alidade_light: {
      name: 'Alidade Smooth',
      baseUrl: 'https://tiles.stadiamaps.com/tiles/alidade_smooth/{z}/{x}/{y}{r}.png',
      labelsUrl: null,
      attribution: STADIA_ATTRIBUTION,
      background: '#f2f3f0',
    },
    alidade_bright: {
      name: 'Alidade Bright',
      baseUrl: 'https://tiles.stadiamaps.com/tiles/alidade_bright/{z}/{x}/{y}{r}.png',
      labelsUrl: null,
      attribution: STADIA_ATTRIBUTION,
      background: '#f2efe9',
    },
    outdoors: {
      name: 'Outdoors',
      baseUrl: 'https://tiles.stadiamaps.com/tiles/outdoors/{z}/{x}/{y}{r}.png',
      labelsUrl: null,
      attribution: STADIA_ATTRIBUTION,
      background: '#f1f4ee',
    },
    osm_bright: {
      name: 'OSM Bright',
      baseUrl: 'https://tiles.stadiamaps.com/tiles/osm_bright/{z}/{x}/{y}{r}.png',
      labelsUrl: null,
      attribution: STADIA_ATTRIBUTION,
      background: '#f6f8fb',
    },
    terrain: {
      name: 'Stamen Terrain',
      baseUrl: 'https://tiles.stadiamaps.com/tiles/stamen_terrain/{z}/{x}/{y}{r}.png',
      labelsUrl: null,
      attribution: STADIA_STAMEN_ATTRIBUTION,
      background: '#f2efe9',
    },
    satellite: {
      name: 'Alidade Satellite',
      baseUrl: 'https://tiles.stadiamaps.com/tiles/alidade_satellite/{z}/{x}/{y}{r}.jpg',
      labelsUrl: null,
      attribution: STADIA_SATELLITE_ATTRIBUTION,
      background: '#0d1117',
    },
    stamen_toner: {
      name: 'Stamen Toner',
      baseUrl: 'https://tiles.stadiamaps.com/tiles/stamen_toner/{z}/{x}/{y}{r}.png',
      labelsUrl: null,
      attribution: STADIA_STAMEN_ATTRIBUTION,
      background: '#ffffff',
    },
    stamen_toner_lite: {
      name: 'Stamen Toner Lite',
      baseUrl: 'https://tiles.stadiamaps.com/tiles/stamen_toner_lite/{z}/{x}/{y}{r}.png',
      labelsUrl: null,
      attribution: STADIA_STAMEN_ATTRIBUTION,
      background: '#ffffff',
    },
  },
  esri: {
    imagery: {
      name: 'World Imagery',
      baseUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      labelsUrl: 'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
      attribution: ESRI_IMAGERY_ATTRIBUTION,
      background: '#0d1117',
    },
    topo: {
      name: 'World Topo',
      baseUrl: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
      labelsUrl: null,
      attribution: ESRI_TOPO_ATTRIBUTION,
      background: '#f2f3f0',
    },
  },
};

// 1x1 transparent PNG for out-of-bounds tiles
const TRANSPARENT_PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function hasOwnKey(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function getTileOffset(tileMatrixSet, z) {
  if (z < 0 || z > MAX_BOM_NATIVE_ZOOM) return null;
  const info = BOM_TILE_MATRIX_SETS[tileMatrixSet]?.[z];
  if (!info) return null;
  const tileSpan = WORLD_EXTENT / Math.pow(2, z);
  const xOffset = Math.round((info.tlx + HALF_EXTENT) / tileSpan);
  const yOffset = Math.round((HALF_EXTENT - info.tly) / tileSpan);
  return {
    xOffset,
    yOffset,
    xShiftPx: (((info.tlx + HALF_EXTENT) / tileSpan) - xOffset) * 256,
    yShiftPx: (((HALF_EXTENT - info.tly) / tileSpan) - yOffset) * 256,
    width: info.w,
    height: info.h,
  };
}

function getBasemapProvider(config) {
  return hasOwnKey(BASEMAP_PROVIDER_STYLES, config?.basemap_provider) ? config.basemap_provider : DEFAULT_BASEMAP_PROVIDER;
}

function getDefaultBasemapStyle(provider, darkBasemap) {
  if (provider === 'bom') {
    return darkBasemap ? 'dark' : 'default';
  }

  if (provider === 'stadia') {
    return darkBasemap ? 'alidade_dark' : 'alidade_light';
  }

  if (provider === 'esri') {
    return darkBasemap ? 'imagery' : 'topo';
  }

  return darkBasemap ? 'dark' : 'light';
}

function providerSupportsAutoBasemap(provider) {
  return Boolean(
    hasOwnKey(BASEMAP_PROVIDER_STYLES[provider] || {}, getDefaultBasemapStyle(provider, false)) &&
    hasOwnKey(BASEMAP_PROVIDER_STYLES[provider] || {}, getDefaultBasemapStyle(provider, true))
  );
}

function getConfiguredBasemapStyle(config, provider) {
  const hasLegacyDarkBasemapSetting = Object.prototype.hasOwnProperty.call(config || {}, 'dark_basemap');
  if (!config?.basemap_style && !config?.basemap_provider && !hasLegacyDarkBasemapSetting && providerSupportsAutoBasemap(provider)) {
    return BASEMAP_STYLE_AUTO;
  }

  if (config?.basemap_style === BASEMAP_STYLE_AUTO && providerSupportsAutoBasemap(provider)) {
    return BASEMAP_STYLE_AUTO;
  }

  const darkBasemap = config?.dark_basemap !== false;
  return hasOwnKey(BASEMAP_PROVIDER_STYLES[provider] || {}, config?.basemap_style)
    ? config.basemap_style
    : getDefaultBasemapStyle(provider, darkBasemap);
}

function getSunDaylightState(hass) {
  const sun = hass?.states?.[SUN_ENTITY_ID];
  if (sun?.state === 'above_horizon') return true;
  if (sun?.state === 'below_horizon') return false;

  const nextRising = Date.parse(sun?.attributes?.next_rising);
  const nextSetting = Date.parse(sun?.attributes?.next_setting);
  if (Number.isFinite(nextRising) && Number.isFinite(nextSetting)) {
    return nextSetting < nextRising;
  }

  return null;
}

function shouldUseDarkAutoBasemap(config, hass) {
  const isDaylight = getSunDaylightState(hass);
  if (isDaylight === true) return false;
  if (isDaylight === false) return true;
  return config?.dark_basemap !== false;
}

function getResolvedBasemapStyle(config, hass) {
  const provider = getBasemapProvider(config);
  const configuredStyle = getConfiguredBasemapStyle(config, provider);
  if (configuredStyle === BASEMAP_STYLE_AUTO) {
    return getDefaultBasemapStyle(provider, shouldUseDarkAutoBasemap(config, hass));
  }
  return configuredStyle;
}

function isDarkBasemapStyle(provider, style) {
  return (
    (provider === 'carto' && style === 'dark') ||
    (provider === 'bom' && style === 'dark') ||
    (provider === 'stadia' && (style === 'alidade_dark' || style === 'satellite')) ||
    (provider === 'esri' && style === 'imagery')
  );
}

function getBasemapStyleOptions(provider) {
  const resolvedProvider = getBasemapProvider({ basemap_provider: provider });
  const options = Object.entries(BASEMAP_PROVIDER_STYLES[resolvedProvider] || {})
    .map(([value, styleConfig]) => ({
      value,
      label: styleConfig.name,
    }));

  return providerSupportsAutoBasemap(resolvedProvider)
    ? [{ value: BASEMAP_STYLE_AUTO, label: 'Auto (day/night)' }, ...options]
    : options;
}

function getBasemapConfig(config, hass) {
  const provider = getBasemapProvider(config);
  const style = getResolvedBasemapStyle(config, hass);
  const styleConfig = hasOwnKey(BASEMAP_PROVIDER_STYLES[provider], style)
    ? BASEMAP_PROVIDER_STYLES[provider][style]
    : BASEMAP_PROVIDER_STYLES[DEFAULT_BASEMAP_PROVIDER][getDefaultBasemapStyle(DEFAULT_BASEMAP_PROVIDER, true)];
  const apiKey = typeof config?.basemap_api_key === 'string' ? config.basemap_api_key.trim() : '';
  const cartoApiKey = typeof config?.carto_api_key === 'string' ? config.carto_api_key.trim() : '';
  const stadiaKeySuffix = apiKey ? `?api_key=${encodeURIComponent(apiKey)}` : '';
  const esriTokenSuffix = apiKey ? `?token=${encodeURIComponent(apiKey)}` : '';
  const cartoKeySuffix = cartoApiKey ? `?key=${encodeURIComponent(cartoApiKey)}` : '';

  if (provider === 'carto') {
    return {
      ...styleConfig,
      provider,
      style,
      baseUrl: `${styleConfig.baseUrl}${cartoKeySuffix}`,
      labelsUrl: styleConfig.labelsUrl ? `${styleConfig.labelsUrl}${cartoKeySuffix}` : null,
    };
  }

  if (provider === 'stadia') {
    return {
      ...styleConfig,
      provider,
      style,
      baseUrl: `${styleConfig.baseUrl}${stadiaKeySuffix}`,
    };
  }

  if (provider === 'esri') {
    return {
      ...styleConfig,
      provider,
      style,
      baseUrl: `${styleConfig.baseUrl}${esriTokenSuffix}`,
      labelsUrl: styleConfig.labelsUrl ? `${styleConfig.labelsUrl}${esriTokenSuffix}` : null,
    };
  }

  return {
    ...styleConfig,
    provider,
    style,
  };
}

function getBomReferenceLayerKeys(config) {
  const configuredLayers = Array.isArray(config?.bom_reference_layers)
    ? config.bom_reference_layers
    : String(config?.bom_reference_layers || '').split(',');
  const layerKeys = [...new Set(configuredLayers
    .map((layerKey) => String(layerKey).trim())
    .filter((layerKey) => hasOwnKey(BOM_REFERENCE_OVERLAY_STYLES, layerKey)))];

  if (config?.show_bom_boundaries === true && !layerKeys.includes('state_borders')) {
    layerKeys.unshift('state_borders');
  }
  if (config?.show_place_names === true && !layerKeys.includes('towns_and_cities')) {
    layerKeys.push('towns_and_cities');
  }

  return layerKeys;
}

function getEnabledLayerKeys(config) {
  const requestedLayers = Array.isArray(config?.enabled_layers)
    ? [...new Set(config.enabled_layers
      .map((key) => String(key).trim())
      .filter((key) => hasOwnKey(BOM_LAYERS, key)))]
    : [];

  if (requestedLayers.length) {
    return requestedLayers;
  }

  return [...DEFAULT_ENABLED_LAYERS];
}

function getBomLayerConfig(layerKey) {
  return hasOwnKey(BOM_LAYERS, layerKey) ? BOM_LAYERS[layerKey] : null;
}

function getConfiguredMaxDisplayZoom(config) {
  return config?.allow_overzoom ? MAX_OVERZOOM_DISPLAY_ZOOM : MAX_DISPLAY_ZOOM;
}

function getGroupedLayerEntries(layerKeys) {
  return BOM_LAYER_GROUPS
    .map((groupName) => ({
      groupName,
      entries: layerKeys
        .filter((key) => getBomLayerConfig(key)?.category === groupName)
        .map((key) => [key, getBomLayerConfig(key)]),
    }))
    .filter((group) => group.entries.length);
}

function isBlankConfigValue(value) {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
}

function parseFiniteNumber(value, fallback) {
  if (isBlankConfigValue(value)) return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function parseOptionalFiniteNumber(value) {
  if (isBlankConfigValue(value)) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function clampNumber(value, fallback, min, max) {
  return Math.min(max, Math.max(min, parseFiniteNumber(value, fallback)));
}

function clampInteger(value, fallback, min, max) {
  if (isBlankConfigValue(value)) return Math.min(max, Math.max(min, fallback));
  const number = Number.parseInt(value, 10);
  return Math.min(max, Math.max(min, Number.isFinite(number) ? number : fallback));
}

function clampPositiveInteger(value, fallback, min, max) {
  if (isBlankConfigValue(value)) return fallback;
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return Math.min(max, Math.max(min, number));
}

function sanitizeAccentColor(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(trimmed) ? trimmed : undefined;
}

// Identifies a normalised config, or null when it cannot be compared.
function getConfigSignature(config) {
  try {
    return JSON.stringify(config);
  } catch {
    return null;
  }
}

function setIfChanged(target, property, value) {
  if (target[property] !== value) target[property] = value;
}

function setAttributeIfChanged(element, name, value) {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// SVG icons
const ICON_PLAY = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';
const ICON_RECENTER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v3"/><path d="M12 19v3"/><path d="M2 12h3"/><path d="M19 12h3"/></svg>';
const ICON_LAYERS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4 4 8l8 4 8-4-8-4Z"/><path d="m4 12 8 4 8-4"/><path d="m4 16 8 4 8-4"/></svg>';
const ICON_COLOUR_KEY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3" y="3" width="5" height="5" rx="1"/><rect x="3" y="10" width="5" height="5" rx="1"/><rect x="3" y="17" width="5" height="4" rx="1"/><path d="M12 5.5h9M12 12.5h9M12 19h9"/></svg>';

// Leaflet CSS (minimal, inlined for Shadow DOM)
const LEAFLET_CSS = `
.leaflet-pane,.leaflet-tile,.leaflet-marker-icon,.leaflet-marker-shadow,.leaflet-tile-container,.leaflet-pane>svg,.leaflet-pane>canvas,.leaflet-zoom-box,.leaflet-image-layer,.leaflet-layer{position:absolute;left:0;top:0}
.leaflet-container{overflow:hidden;-webkit-tap-highlight-color:transparent;font-family:inherit}
.leaflet-tile,.leaflet-marker-icon,.leaflet-marker-shadow{-webkit-user-select:none;-moz-user-select:none;user-select:none;-webkit-user-drag:none}
.leaflet-tile{filter:none;visibility:hidden}
.leaflet-tile-loaded{visibility:inherit}
.leaflet-zoom-anim .leaflet-zoom-animated{will-change:transform;-webkit-transition:-webkit-transform .25s cubic-bezier(0,0,.25,1);-moz-transition:-moz-transform .25s cubic-bezier(0,0,.25,1);transition:transform .25s cubic-bezier(0,0,.25,1)}
.leaflet-zoom-anim .leaflet-tile,.leaflet-pan-anim .leaflet-tile{-webkit-transition:none;-moz-transition:none;transition:none}
.leaflet-interactive{cursor:pointer}
.leaflet-grab{cursor:-webkit-grab;cursor:-moz-grab;cursor:grab}
.leaflet-crosshair,.leaflet-crosshair .leaflet-interactive{cursor:crosshair}
.leaflet-control-zoom-in,.leaflet-control-zoom-out{font-family:inherit;font-size:20px;font-weight:500;text-indent:0}
.leaflet-touch .leaflet-control-zoom-in,.leaflet-touch .leaflet-control-zoom-out{font-size:22px}
.leaflet-map-pane,.leaflet-tile,.leaflet-marker-icon,.leaflet-marker-shadow,.leaflet-tile-container,.leaflet-pane>svg,.leaflet-pane>canvas,.leaflet-zoom-box,.leaflet-image-layer,.leaflet-layer{position:absolute;left:0;top:0;pointer-events:none}
.leaflet-pane{z-index:400}
.leaflet-tile-pane{z-index:200;pointer-events:auto}
.leaflet-overlay-pane{z-index:400}
.leaflet-shadow-pane{z-index:500}
.leaflet-marker-pane{z-index:600}
.leaflet-tooltip-pane{z-index:650}
.leaflet-popup-pane{z-index:700}
.leaflet-map-pane canvas{z-index:100}
.leaflet-map-pane svg{z-index:200}
.leaflet-control{position:relative;z-index:800;pointer-events:visiblePainted;pointer-events:auto}
.leaflet-top,.leaflet-bottom{position:absolute;z-index:1000;pointer-events:none}
.leaflet-top{top:0}.leaflet-right{right:0}.leaflet-bottom{bottom:0}.leaflet-left{left:0}
.leaflet-control{float:left;clear:both}
.leaflet-right .leaflet-control{float:right}
.leaflet-top .leaflet-control{margin-top:8px}
.leaflet-bottom .leaflet-control{margin-bottom:8px}
.leaflet-left .leaflet-control{margin-left:8px}
.leaflet-right .leaflet-control{margin-right:8px}
.leaflet-top.leaflet-right{top:8px;right:8px;display:flex;flex-direction:column;padding:2px;background:var(--bom-chrome-background);border:1px solid var(--bom-border);border-radius:var(--bom-control-radius);box-shadow:var(--bom-shadow)}
.leaflet-top.leaflet-right[hidden]{display:none}
.leaflet-top.leaflet-right > .leaflet-control{margin:0;float:none;clear:none}
.leaflet-control-zoom{border:none}
.leaflet-control-zoom a{background:transparent;color:var(--bom-text);width:var(--bom-control-size);height:var(--bom-control-size);line-height:var(--bom-control-size);text-align:center;text-decoration:none;display:block;border-radius:var(--bom-control-radius);transition:background 0.15s,color 0.15s,opacity 0.15s}
.leaflet-control-zoom a.leaflet-disabled{opacity:0.4;cursor:default}
.leaflet-control-zoom-in{border-top-left-radius:var(--bom-control-radius);border-top-right-radius:var(--bom-control-radius)}
.leaflet-control-zoom-out{border-bottom-left-radius:var(--bom-control-radius);border-bottom-right-radius:var(--bom-control-radius);border-bottom:none}
.leaflet-control-attribution{background:var(--bom-panel-background)!important;color:var(--bom-muted);font-size:10px;padding:2px 6px;border-radius:var(--bom-attribution-radius);line-height:1.4}
.leaflet-control-attribution a{color:var(--bom-text);text-decoration:underline;text-underline-offset:2px}
.leaflet-touch .leaflet-control-zoom a{font-size:18px}
.bom-range-ring{filter:drop-shadow(0 1px 1px #0008)}
.bom-range-label{color:var(--bom-text);background:var(--bom-surface);border-radius:3px;font:11px/20px var(--bom-font-family);text-align:center;white-space:nowrap;pointer-events:none}
.bom-radar-station{pointer-events:none}
.bom-radar-station::before{content:'';position:absolute;left:2px;top:2px;width:8px;height:8px;border:2px solid #fff;border-radius:50%;background:#374151;box-shadow:0 0 2px #000}
.bom-radar-station span{position:absolute;left:6px;top:16px;transform:translateX(-50%);max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:2px 5px;border-radius:3px;color:var(--bom-text);background:var(--bom-surface);font:11px/18px var(--bom-font-family)}
.bom-recenter-control{border:none}
.bom-recenter-button{appearance:none;-webkit-appearance:none;background:transparent;color:var(--bom-text);width:var(--bom-control-size);height:var(--bom-control-size);padding:0;display:flex;align-items:center;justify-content:center;border:none;border-radius:var(--bom-control-radius);cursor:pointer;transition:background 0.15s,color 0.15s,opacity 0.15s}
.bom-recenter-button svg{width:16px;height:16px}
.leaflet-top.leaflet-right > .bom-layer-control{position:static}
.bom-layer-button{appearance:none;-webkit-appearance:none;background:transparent;color:var(--bom-text);width:var(--bom-control-size);height:var(--bom-control-size);padding:0;display:flex;align-items:center;justify-content:center;border:none;border-radius:var(--bom-control-radius);cursor:pointer;transition:background 0.15s,color 0.15s,opacity 0.15s}
.bom-layer-button.is-open{background:var(--bom-selected)}
.bom-layer-button svg{width:16px;height:16px}
.bom-layer-group{margin:0 0 8px;padding:0 2px;font-size:11px;font-weight:600;line-height:1.4;color:var(--bom-muted)}
.bom-layer-section + .bom-layer-section{margin-top:16px}
.bom-layer-grid{display:grid;grid-template-columns:repeat(var(--bom-layer-columns,2),minmax(0,1fr));gap:6px}
.bom-layer-option{appearance:none;-webkit-appearance:none;position:relative;min-width:0;width:100%;min-height:56px;padding:9px 10px;border:1px solid var(--bom-border);border-radius:max(0px,calc(var(--bom-control-radius) - 2px));background:transparent;color:var(--bom-text);cursor:pointer;text-align:left;transition:background 0.15s,color 0.15s}
.bom-layer-option.is-active{background:var(--bom-selected)}
.bom-layer-option.is-active{border-color:var(--bom-ui-accent-color,#F8FAFC)}
.bom-layer-option-name{display:block;font-size:13px;font-weight:500;line-height:1.35;overflow-wrap:anywhere}
.bom-layer-option-unit{display:block;margin-top:4px;padding-right:16px;font-size:11px;color:var(--bom-muted)}
.bom-layer-selected{position:absolute;right:9px;bottom:10px;width:14px;height:14px;color:var(--bom-ui-accent-color);visibility:hidden}
.bom-layer-option.is-active .bom-layer-selected{visibility:visible}
`;

const CARD_CSS = `
${UI_THEME_CSS}
:host {
  display: block;
  font-family: var(--bom-font-family);
  -webkit-font-smoothing: antialiased;
}
button { font-family: inherit; }
ha-card {
  overflow: hidden;
  position: relative;
  isolation: isolate;
  z-index: 0;
  border-radius: var(--bom-card-radius, var(--ha-card-border-radius, var(--ha-border-radius-lg, 12px)));
  background: var(--ha-card-background, var(--card-background-color, var(--bom-surface)));
  box-shadow: var(--ha-card-box-shadow, none);
}
:host([data-ui-theme="light"]) ha-card, :host([data-ui-theme="dark"]) ha-card {
  background: var(--bom-surface);
  color: var(--bom-text);
  border-color: var(--bom-border);
  box-shadow: var(--bom-shadow);
}
.card-content {
  /* Resolve opacity here, beneath the per-card config on ha-card. */
  --bom-chrome-background: color-mix(in srgb, var(--bom-surface) calc(94% * var(--bom-chrome-opacity, 1)), transparent);
  --bom-control-size: 36px;
  --bom-control-radius: 10px;
  --bom-badge-radius: 8px;
  --bom-bar-radius: 10px;
  --bom-attribution-radius: 6px 0 0 0;
  --bom-track-radius: 1.5px;
  padding: 0;
  position: relative;
  isolation: isolate;
}
.card-content.is-square {
  --bom-card-radius: 0px;
  --bom-control-radius: 0px;
  --bom-badge-radius: 0px;
  --bom-bar-radius: 0px;
  --bom-attribution-radius: 0px;
  --bom-track-radius: 0px;
}
.card-content.is-idle :is(.leaflet-top.leaflet-right, .controls, .layer-badge, .leaflet-control-attribution) {
  opacity: 0;
  pointer-events: none;
  transition: opacity 180ms cubic-bezier(0.23, 1, 0.32, 1);
}
.card-content.is-idle :is(.leaflet-top.leaflet-right, .controls, .leaflet-control-attribution) * {
  pointer-events: none;
}
.card-content.has-top-legend .layer-badge {
  top: 16px;
}
.card-content.has-top-legend .leaflet-top.leaflet-right {
  top: 14px;
}
.card-content.has-short-toolbar .leaflet-top.leaflet-right {
  display: grid;
  grid-template-columns: repeat(var(--bom-toolbar-columns, 5), var(--bom-control-size));
}
.card-content.has-short-toolbar .leaflet-top.leaflet-right > .leaflet-control {
  display: contents;
}
.card-content.has-short-toolbar .layer-badge {
  top: calc(var(--bom-toolbar-height) + 12px);
  max-width: calc(100% - 16px);
  padding: 2px 8px;
  line-height: 1.25;
}
.card-content.has-short-toolbar.has-top-legend .layer-badge {
  top: calc(var(--bom-toolbar-height) + 18px);
}
.card-content.panel-covers-playback .controls {
  visibility: hidden;
}
.card-content.has-playback .leaflet-bottom.leaflet-right {
  bottom: calc(var(--bom-control-size) + 16px);
}
#map {
  position: relative;
  width: 100%;
  border-radius: var(--bom-card-radius, var(--ha-card-border-radius, var(--ha-border-radius-lg, 12px)));
  z-index: 0;
  background: #0d1117;
}

/* Controls bar */
.controls {
  position: absolute;
  bottom: 8px;
  left: 8px;
  right: 8px;
  z-index: 4;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 6px;
  background: var(--bom-chrome-background);
  border-radius: var(--bom-bar-radius);
  border: 1px solid var(--bom-border);
  box-shadow: var(--bom-shadow);
}
.play-btn {
  background: none;
  border: none;
  color: var(--bom-muted);
  cursor: pointer;
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--bom-control-size);
  height: var(--bom-control-size);
  border-radius: var(--bom-control-radius);
  transition: color 0.15s, transform 0.1s;
  flex-shrink: 0;
}
.play-btn svg {
  width: 15px;
  height: 15px;
}
.play-btn:hover {
  color: var(--bom-text);
}
.play-btn:active {
  transform: scale(0.92);
}

/* Timeline */
.timeline {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 3px;
  height: var(--bom-control-size);
  padding: 0 2px;
}
.frame-dot {
  appearance: none;
  -webkit-appearance: none;
  flex: 1;
  min-width: 0;
  height: 100%;
  border-radius: var(--bom-track-radius);
  border: 0;
  padding: 0;
  background: transparent;
  cursor: pointer;
  position: relative;
}
.frame-dot::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: calc(50% - 1.5px);
  height: 3px;
  border-radius: var(--bom-track-radius);
  background: var(--bom-track);
  transition: background 0.15s;
}
.frame-dot:not([aria-disabled="true"]):hover::after { background: var(--bom-muted); }
.play-btn:focus-visible, .frame-dot:focus-visible, .bom-layer-option:focus-visible,
.bom-layer-close:focus-visible, .bom-layer-body:focus-visible {
  outline: 2px solid var(--bom-ui-accent-color, #F8FAFC);
  outline-offset: 2px;
}
.frame-dot.active::after {
  background: var(--bom-ui-accent-color, #F8FAFC);
  top: calc(50% - 2.5px);
  height: 5px;
}
.frame-dot.past::after {
  background: color-mix(in srgb, var(--bom-ui-accent-color, #F8FAFC) 25%, transparent);
}
.frame-dot.unavailable {
  cursor: default;
}
.frame-dot.pending {
  cursor: progress;
}
.frame-dot.pending::after {
  opacity: 0.45;
}
.frame-dot.unavailable::after {
  background: repeating-linear-gradient(90deg, var(--bom-track) 0 2px, transparent 2px 4px);
}

/* Refresh status: shown only when imagery is not current or not available */
.radar-status {
  position: absolute;
  left: 8px;
  bottom: 8px;
  z-index: 4;
  display: block;
  max-width: calc(100% - 16px);
  box-sizing: border-box;
  padding: 3px 9px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  background: var(--bom-chrome-background);
  border: 1px solid var(--bom-border);
  border-radius: var(--bom-badge-radius);
  box-shadow: var(--bom-shadow);
  color: var(--bom-text);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}
.radar-status::before {
  content: '';
  display: inline-block;
  margin: 0 6px 1px 0;
  vertical-align: middle;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--warning-color, #e59b0c);
}
.radar-status[data-state="unavailable"]::before {
  background: var(--bom-error);
}
.card-content.has-playback .radar-status {
  bottom: calc(var(--bom-control-size) + 20px);
}
.card-content.has-stale-radar .time-label {
  color: var(--warning-color, #e59b0c);
}

/* Station imagery: BOM's square product at its native aspect ratio,
   letterboxed and kept clear of the playback bar. */
.station-scene {
  position: absolute;
  inset: 0;
  z-index: 3;
  overflow: hidden;
  /* A quiet surround in the dashboard's own tone, so BOM's picture is the
     only strong colour on the card. */
  background: color-mix(in srgb, var(--bom-text) 8%, var(--bom-surface));
  border-radius: var(--bom-card-radius, var(--ha-card-border-radius, var(--ha-border-radius-lg, 12px)));
}
/* The optional title sits beside the picture where there is room, and
   otherwise in a band of its own above it: it never covers the radar. */
.card-content.has-station-label-inset .station-viewport {
  top: var(--bom-station-label-inset, 40px);
}
.station-scene[hidden] {
  display: none;
}
.station-viewport {
  position: absolute;
  inset: 0;
  container-type: size;
}
.card-content.has-playback .station-viewport {
  bottom: calc(var(--bom-control-size) + 16px);
}
.station-box {
  position: absolute;
  inset: 0;
  margin: auto;
  width: min(100cqw, 100cqh);
  height: min(100cqw, 100cqh);
}
.station-box img, .station-frames {
  position: absolute;
  left: 0;
  top: 0;
  width: 100%;
  height: 100%;
}
.card-content.is-station :is(.leaflet-top.leaflet-right, .legend-card) {
  display: none;
}

/* Time label */
.time-label {
  color: var(--bom-text);
  font-size: 11px;
  font-weight: 500;
  min-width: 38px;
  text-align: right;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
  letter-spacing: 0.3px;
}

/* Layer label */
.layer-badge {
  position: absolute;
  top: 8px;
  left: 8px;
  z-index: 4;
  padding: 3px 9px;
  max-width: calc(100% - var(--bom-control-size) - 40px);
  box-sizing: border-box;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  background: var(--bom-chrome-background);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  border-radius: var(--bom-badge-radius);
  border: 1px solid var(--bom-border);
  color: var(--bom-text);
  font-size: 12px;
  font-weight: 500;
  pointer-events: none;
}
.card-content:has(.bom-layer-panel.is-open, .bom-key-panel:not([hidden])) .layer-badge {
  visibility: hidden;
}
.card-content.has-crowded-label .layer-badge {
  visibility: hidden;
}

/* Legend */
.legend-card {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 4;
  pointer-events: none;
}
.legend-scale {
  height: 6px;
  border-radius: 0;
  box-shadow: inset 0 -1px 0 rgba(255, 255, 255, 0.08);
}
.legend-open { position:absolute;top:0;left:0;right:0;height:12px;padding:0;border:0;background:none;cursor:pointer;pointer-events:auto; }
.legend-open:focus-visible { outline:2px solid var(--bom-ui-accent-color,#F8FAFC);outline-offset:-2px; }
.bom-key-cluster { display: flex; flex-direction: column; }
.bom-key-button[hidden], .bom-key-panel[hidden] { display: none; }
.leaflet-control-zoom a:focus-visible, .bom-recenter-button:focus-visible,
.bom-layer-button:focus-visible, .bom-key-close:focus-visible, .bom-key-body:focus-visible {
  outline: 2px solid var(--bom-ui-accent-color, #F8FAFC);
  outline-offset: 2px;
}
.bom-layer-panel, .bom-key-panel {
  position: absolute;
  z-index: 4;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  color: var(--bom-text);
  background: var(--bom-panel-background);
  border: 1px solid var(--bom-border);
  border-radius: var(--bom-control-radius);
  box-shadow: var(--bom-shadow);
  font-size: 12px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}
.bom-layer-panel:not(.is-open) { display:none; }
.bom-layer-header, .bom-key-header { display:flex;align-items:center;gap:8px;padding-left:12px;flex-shrink:0;border-bottom:1px solid var(--bom-divider); }
.bom-layer-title, .bom-key-title { flex:1;min-width:0;margin:0;font-size:14px;font-weight:600;line-height:1.4;letter-spacing:-0.015em;overflow-wrap:anywhere; }
.bom-layer-count { flex-shrink:0;color:var(--bom-muted);font-size:11px; }
.bom-layer-close, .bom-key-close { flex-shrink:0;width:44px;height:44px;background:none;border:0;color:inherit;cursor:pointer;font:inherit;font-size:22px; }
.bom-layer-body, .bom-key-body { min-height:0;overflow:auto;overscroll-behavior:contain;padding:12px;scrollbar-width:thin;scrollbar-gutter:stable;scrollbar-color:var(--bom-scrollbar) transparent; }
.bom-key-bands { list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(var(--bom-layer-columns,2),minmax(0,1fr));gap:8px 12px; }
.bom-key-bands li { display:flex;align-items:center;gap:9px;min-width:0;min-height:28px;overflow-wrap:anywhere; }
.bom-key-swatch { width:22px;height:22px;border-radius:4px;flex-shrink:0;box-shadow:inset 0 0 0 1px rgb(0 0 0 / 0.15),0 0 0 1px var(--bom-border); }
.bom-key-note { margin:14px 0 0;color:var(--bom-muted);font-size:12px;line-height:1.5; }
@media (hover: hover) and (pointer: fine) {
  .leaflet-control-zoom a:not(.leaflet-disabled):hover,
  .bom-recenter-button:hover, .bom-layer-button:hover,
  .bom-layer-option:hover, .bom-layer-close:hover, .bom-key-close:hover { background:var(--bom-hover); }
}
@media (pointer: coarse) {
  .card-content { --bom-control-size: 44px; }
  .bom-key-close { width: 44px; height: 44px; }
  .bom-layer-option { min-height: 44px; }
}

/* Loading state */
.loading-overlay {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 5;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  background: var(--bom-panel-background);
  pointer-events: none;
  transition: opacity 0.3s;
}
.loading-overlay.hidden {
  opacity: 0;
}
.spinner {
  width: 24px;
  height: 24px;
  border: 2px solid color-mix(in srgb, var(--bom-text) 15%, transparent);
  border-top-color: var(--bom-text);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}
@keyframes spin {
  to { transform: rotate(360deg); }
}
.loading-text {
  color: var(--bom-text);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.5;
}
.error-text {
  color: var(--bom-error);
  font-size: 13px;
  line-height: 1.5;
  padding: 16px;
  text-align: center;
}

/* Home marker */
.marker-dot {
  position: absolute;
}
.marker-dot::before {
  content: '';
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 12px;
  height: 12px;
  background: var(--bom-map-accent-color, var(--accent-color, #00BCD4));
  border: 2px solid rgba(255, 255, 255, 0.9);
  border-radius: 50%;
  box-shadow: 0 0 10px color-mix(in srgb, var(--bom-map-accent-color, var(--accent-color, #00BCD4)) 60%, transparent), 0 0 20px color-mix(in srgb, var(--bom-map-accent-color, var(--accent-color, #00BCD4)) 20%, transparent);
}
.marker-dot::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 24px;
  height: 24px;
  background: color-mix(in srgb, var(--bom-map-accent-color, var(--accent-color, #00BCD4)) 15%, transparent);
  border-radius: 50%;
  animation: pulse 2s ease-out infinite;
}
@keyframes pulse {
  0% { transform: translate(-50%, -50%) scale(0.8); opacity: 1; }
  100% { transform: translate(-50%, -50%) scale(2); opacity: 0; }
}
/* WebKit (Safari, and every browser on iOS) repaints the chrome drawn over the
   map whenever a weather layer's opacity changes, which playback does on every
   frame; on a busy dashboard that can show as flickering controls. Giving each
   overlay its own compositing layer keeps it out of that repaint. Scoped to
   WebKit so text rendering in other browsers is unchanged. */
@supports (font: -apple-system-body) {
  .controls, .layer-badge, .legend-card, .radar-status, .bom-layer-panel, .bom-key-panel,
  .leaflet-top, .leaflet-bottom {
    -webkit-transform: translateZ(0);
    transform: translateZ(0);
  }
}
@media (prefers-reduced-motion: reduce) {
  .card-content.is-idle :is(.leaflet-top.leaflet-right, .controls, .layer-badge, .leaflet-control-attribution) { transition: none; }
  .play-btn, .frame-dot::after, .loading-overlay,
  .bom-layer-button, .bom-recenter-button, .leaflet-control-zoom a { transition: none; }
  .play-btn:active { transform: none; }
  .marker-dot::after { animation: none; }
}

`;

function bomTileUrl(layerId, tileMatrixSet, z, col, row, time) {
  return `${BOM_WMTS_BASE}?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0` +
    `&LAYER=${layerId}&STYLE=default&FORMAT=image/png` +
    `&TILEMATRIXSET=${tileMatrixSet}&TILEMATRIX=${z}` +
    `&TILEROW=${row}&TILECOL=${col}&time=${time}`;
}

const timestampAvailabilityResolvers = new Map();

function getTimestampAvailabilityResolver(layerConfig) {
  const cacheKey = `${layerConfig.id}\u0000${layerConfig.tileMatrixSet}`;
  let resolver = timestampAvailabilityResolvers.get(cacheKey);
  if (resolver) return resolver;

  resolver = createTimestampAvailabilityResolver({
    probe: createImageAvailabilityProbe({
      buildUrl: (timestamp) => bomTileUrl(
        layerConfig.id,
        layerConfig.tileMatrixSet,
        0,
        0,
        0,
        timestamp,
      ),
      timeoutMs: 1500,
    }),
  });
  timestampAvailabilityResolvers.set(cacheKey, resolver);
  return resolver;
}

async function getLayerTimestamps(layerConfig, count = 9, isCurrent, frameStride = 1) {
  const timestamps = generateFallbackTimestamps(layerConfig, count, new Date(), frameStride);
  if (!timestamps.length) return timestamps;

  return getTimestampAvailabilityResolver(layerConfig).resolve({
    cacheKey: `${layerConfig.id}\u0000${layerConfig.tileMatrixSet}`,
    timestamps,
    stepMinutes: layerConfig.fallbackStepMinutes || 5,
    isCurrent,
  });
}

function getBomTileUrlForCoords(layerId, tileMatrixSet, coords, time) {
  const offset = getTileOffset(tileMatrixSet, coords.z);
  if (!offset) return '';

  const col = coords.x - offset.xOffset;
  const row = coords.y - offset.yOffset;
  if (col < 0 || col >= offset.width || row < 0 || row >= offset.height) {
    return '';
  }

  return bomTileUrl(layerId, tileMatrixSet, coords.z, col, row, time);
}

// Leaflet layer events after which a frame's readiness may have changed. A pan
// or zoom that only reuses retained tiles fires none of these; the map's
// `moveend` covers that case.
const FRAME_STATE_EVENTS = 'tileloadstart tileload tileerror tileunload tileabort load';

function createBomTileLayer(L, layerId, tileMatrixSet, time, options = {}, onFrameStateChange = null) {
  const BomTileLayer = L.TileLayer.extend({
    ...createShiftedTileBounds(L, (z) => {
      const offset = getTileOffset(tileMatrixSet, z);
      return offset ? { x: offset.xShiftPx, y: offset.yShiftPx } : null;
    }),
    getTileUrl: function(coords) {
      return getBomTileUrlForCoords(layerId, tileMatrixSet, coords, time);
    },
    createTile: function(coords, done) {
      const tile = document.createElement('img');
      tile.alt = '';
      const offset = getTileOffset(tileMatrixSet, coords.z);
      if (offset) {
        tile.style.marginLeft = `${offset.xShiftPx}px`;
        tile.style.marginTop = `${offset.yShiftPx}px`;
      }
      // Record the outcome on the tile before Leaflet is told, so listeners see
      // it. A failed tile is reported to Leaflet as an error and stays hidden.
      const report = (outcome) => {
        tile.dataset.bomTile = outcome;
        done(outcome === TILE_FAILED ? new Error('BOM weather tile unavailable') : null, tile);
      };
      const url = this.getTileUrl(coords);
      if (!url) {
        tile.src = TRANSPARENT_PIXEL;
        setTimeout(() => report(TILE_OUT_OF_BOUNDS), 0);
        return tile;
      }
      loadImageWithRetry(tile, url, TRANSPARENT_PIXEL, report);
      return tile;
    },
    getBomFrameState: function() {
      return getFrameStateFromTiles(this._tiles, getVisibleTileKeys(this), (tile) => tile?.dataset?.bomTile);
    },
  });

  const layer = new BomTileLayer('', options);
  if (onFrameStateChange) layer.on(FRAME_STATE_EVENTS, () => onFrameStateChange(layer));
  return layer;
}

// Station frames are five-minute observations; label and age them as such.
const STATION_DISPLAY_CONFIG = Object.freeze({ timeMode: 'past', fallbackStepMinutes: 5 });
// Observed national radar products a station card may fall back to.
const STATION_FALLBACK_LAYERS = Object.freeze(['reflectivity', 'rain_rate']);

// Whether two availability results would render the same editor.
function sameStationAvailability(a, b) {
  if (!a || !b) return a === b;
  if (a.publishing === null || b.publishing === null) return a.publishing === b.publishing;
  return a.publishing.size === b.publishing.size && [...a.publishing].every((id) => b.publishing.has(id));
}

const COMPANION_INSTALL_URL = 'https://github.com/AshtonAU/bom-radar-card/blob/main/companion/README.md';

function describeStationProductValue(value) {
  const parsed = parseStationProductId(value);
  const station = parsed ? getRadarStation(parsed.radarId) : null;
  return station ? `${station.name} ${parsed.radiusKm} km` : normalizeStationProductValue(value);
}

function describeUnsupportedStationProduct(value) {
  const parsed = parseStationProductId(value);
  const station = parsed ? getRadarStation(parsed.radarId) : null;
  if (station) return `BOM doesn't publish a ${parsed.radiusKm} km station product for ${station.name}.`;
  return `${normalizeStationProductValue(value)} isn't one of BOM's standard station rain products (64, 128, 256 or 512 km).`;
}

const warnedStationProducts = new Set();

function warnUnsupportedStationProduct(value) {
  if (warnedStationProducts.has(value)) return;
  warnedStationProducts.add(value);
  console.warn(`BOM Radar Card: ${describeUnsupportedStationProduct(value)} Showing the national mosaic.`);
}

function getLayerFrameState(layer) {
  return typeof layer?.getBomFrameState === 'function' ? layer.getBomFrameState() : FRAME_READY;
}

const warnedRadarStations = new Set();

function describeUnusableRadarStation(value) {
  const retired = getRetiredRadarStation(value);
  if (retired) {
    const replacement = getRadarStation(retired.replacedBy);
    return `BOM has retired the ${retired.name} radar${replacement ? ` (replaced by ${replacement.name})` : ''}.`;
  }
  return `Radar ID ${String(value).trim()} is not in BOM's current radar list.`;
}

function warnUnusableRadarStation(value) {
  const key = String(value).trim();
  if (warnedRadarStations.has(key)) return;
  warnedRadarStations.add(key);
  console.warn(`BOM Radar Card: ${describeUnusableRadarStation(value)} Opening at the configured centre or home location.`);
}

class RadarImageryUnavailableError extends Error {
  constructor(layerName) {
    super(`No usable ${layerName} imagery loaded for the current view`);
    this.name = 'RadarImageryUnavailableError';
  }
}

const LIGHTNING_PANE = 'bomLightning';
const LIGHTNING_PANE_Z = 450;
const LIGHTNING_FRESH_SEC = 30;
const LIGHTNING_AGE_TICK_MS = 30000;
const LIGHTNING_PULSE_MS = 600;
const LIGHTNING_PULSE_MAX_STRIKES = 300;
const LIGHTNING_HALO_RATIO = 2.2;
const LIGHTNING_ATTRIBUTION = 'Lightning &copy; <a href="https://www.blitzortung.org">Blitzortung.org</a>';

function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Live Blitzortung lightning overlay. Renders strikes as canvas circleMarkers in a
// dedicated pane above the radar; ages/fades them on a timer; pulses fresh ones once.
class LightningOverlay {
  constructor(L, map, options = {}) {
    this._L = L;
    this._map = map;
    this._fadeSec = Math.max(60, (options.fadeMinutes ?? 30) * 60);
    this._pulseEnabled = options.pulse !== false && !prefersReducedMotion();
    this._dotSize = options.dotSize ?? 5;
    this._cap = options.cap ?? 750;
    this._strikes = new Map(); // id -> { ts, marker, halo, pulseStart }
    this._ageTimer = null;
    this._rafId = null;
    this._renderer = null;
    this._layer = null;
  }

  start(hass) {
    const L = this._L;
    if (!this._map.getPane(LIGHTNING_PANE)) {
      const pane = this._map.createPane(LIGHTNING_PANE);
      pane.style.zIndex = String(LIGHTNING_PANE_Z);
      pane.style.pointerEvents = 'none';
    }
    this._renderer = guardLightningRenderer(L.canvas({ pane: LIGHTNING_PANE, padding: 0.5 }));
    this._layer = L.layerGroup([]).addTo(this._map);
    this._ageTimer = setInterval(() => this._refreshAges(), LIGHTNING_AGE_TICK_MS);
    this.updateHass(hass);
  }

  updateHass(hass) {
    if (!this._layer) return;
    const strikes = collectLightningStrikes(hass, this._cap);
    const now = Date.now();
    const current = new Set();
    let changed = false;
    // strikes is newest-first; add oldest-first so the newest paints on top (canvas draw order = insertion order)
    const fadeMs = this._fadeSec * 1000;
    for (let i = strikes.length - 1; i >= 0; i--) {
      const s = strikes[i];
      // Skip strikes already past the fade window. The Blitzortung integration can
      // retain geo_location entities longer than lightning_fade_minutes; without this,
      // every hass tick would re-add then immediately remove markers for those stale
      // entities (churn that scales with the number of expired-but-present strikes).
      if (now - s.ts >= fadeMs) continue;
      current.add(s.id);
      if (!this._strikes.has(s.id)) {
        this._addStrike(s, now);
        changed = true;
      }
    }
    for (const id of this._strikes.keys()) {
      if (!current.has(id)) {
        this._removeStrike(id);
        changed = true;
      }
    }
    if (changed) this._restyleAll(now);
  }

  _addStrike(s, now) {
    const L = this._L;
    const ageSec = Math.max(0, (now - s.ts) / 1000);
    const fresh = ageSec < LIGHTNING_FRESH_SEC;
    const common = { renderer: this._renderer, pane: LIGHTNING_PANE, interactive: false, stroke: false };
    const entry = { ts: s.ts, marker: null, halo: null, pulseStart: null };
    if (fresh) {
      entry.halo = L.circleMarker([s.lat, s.lon], {
        ...common, radius: this._dotSize * LIGHTNING_HALO_RATIO, fillColor: '#ffffff', fillOpacity: 0.22,
      }).addTo(this._layer);
    }
    entry.marker = L.circleMarker([s.lat, s.lon], {
      ...common, radius: this._dotSize, fillColor: '#ffffff', fillOpacity: 1,
    }).addTo(this._layer);
    if (fresh && this._pulseEnabled && this._strikes.size < LIGHTNING_PULSE_MAX_STRIKES) {
      entry.pulseStart = now;
      this._ensurePulseLoop();
    }
    this._strikes.set(s.id, entry);
  }

  _removeStrike(id) {
    const entry = this._strikes.get(id);
    if (!entry) return;
    if (entry.marker) this._layer.removeLayer(entry.marker);
    if (entry.halo) this._layer.removeLayer(entry.halo);
    this._strikes.delete(id);
  }

  _restyleAll(now) {
    for (const [id, entry] of this._strikes) {
      const ageSec = Math.max(0, (now - entry.ts) / 1000);
      if (ageSec >= this._fadeSec) { this._removeStrike(id); continue; }
      const color = colorForAge(ageSec, this._fadeSec);
      const opacity = opacityForAge(ageSec, this._fadeSec);
      if (entry.marker) entry.marker.setStyle({ fillColor: color, fillOpacity: opacity });
      if (entry.halo && ageSec >= LIGHTNING_FRESH_SEC) {
        this._layer.removeLayer(entry.halo);
        entry.halo = null;
      }
    }
  }

  _refreshAges() {
    this._restyleAll(Date.now());
  }

  _ensurePulseLoop() {
    if (this._rafId != null || typeof requestAnimationFrame !== 'function') return;
    const step = () => {
      const now = Date.now();
      let active = false;
      for (const entry of this._strikes.values()) {
        if (entry.pulseStart == null) continue;
        const t = (now - entry.pulseStart) / LIGHTNING_PULSE_MS;
        if (t >= 1) {
          entry.pulseStart = null;
          if (entry.marker) entry.marker.setRadius(this._dotSize);
          if (entry.halo) entry.halo.setRadius(this._dotSize * LIGHTNING_HALO_RATIO);
          continue;
        }
        active = true;
        const scale = pulseScale(t); // 2x -> 1x ease-out
        if (entry.marker) entry.marker.setRadius(this._dotSize * scale);
        if (entry.halo) entry.halo.setRadius(this._dotSize * LIGHTNING_HALO_RATIO * scale);
      }
      this._rafId = active ? requestAnimationFrame(step) : null;
    };
    this._rafId = requestAnimationFrame(step);
  }

  destroy() {
    if (this._ageTimer) { clearInterval(this._ageTimer); this._ageTimer = null; }
    if (this._rafId != null && typeof cancelAnimationFrame === 'function') { cancelAnimationFrame(this._rafId); }
    this._rafId = null;
    removeLightningLayers(this._map, this._renderer, this._layer);
    this._layer = null;
    this._renderer = null;
    this._strikes.clear();
  }
}

class BomRadarCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._config = {};
    this._hass = null;
    this._map = null;
    this._L = null;
    this._radarLayers = [];
    this._committedRadarLayerKey = null;
    this._currentFrame = 0;
    this._playing = true;
    this._playOnce = false;
    this._resumeFrame = null;
    this._animationTimer = null;
    this._timestamps = [];
    this._initialized = false;
    this._updateTimer = null;
    this._lastRefreshAt = null;
    this._pageVisibilityHandler = null;
    this._resizeObserver = null;
    this._visibilityObserver = null;
    this._windowResizeHandler = null;
    this._windowScrollHandler = null;
    this._panelPointerHandler = null;
    this._autoHideControls = null;
    this._layerSwitcher = null;
    this._legendControl = null;
    this._legendKeydownHandler = null;
    this._bomReferenceLayers = [];
    this._radarCoverageLayer = null;
    this._radarRangeLayer = null;
    this._labelLayer = null;
    this._lastRadarDisplayZoom = null;
    this._pendingZoomRebuild = false;
    this._previousDisplayZoom = null;
    this._initToken = 0;
    this._initFailures = 0;
    this._initRetryTimer = null;
    this._configSignature = null;
    this._radarLoadToken = 0;
    this._radarRebuildToken = 0;
    // Frame sets being prepared behind the committed (visible) set.
    this._pendingRadarBatches = new Set();
    this._radarLoadAttempted = false;
    this._radarUpdateFailed = false;
    this._radarCommittedAt = null;
    this._radarFrameSyncQueued = false;
    this._controlsReady = false;
    // Optional station imagery: which source is committed ('mosaic' or
    // 'station') and why station imagery is not shown, if it is not.
    this._committedSource = null;
    this._stationScene = null;
    this._stationTimer = null;
    this._stationRetryTimer = null;
    this._stationFresh = false;
    this._stationProblem = null;
    this._stationProblemLogged = null;
    this._stationDirectFallbackLogged = false;
    this._stationRefreshInFlight = null;
    this._resolvedBasemapStyle = null;
    this._lightning = null;
  }

  connectedCallback() {
    this._stopThemeObserver?.();
    this._stopThemeObserver = observeUiTheme(this, () => this._hass, () => this._config.ui_theme);
    this._initIfReady();
  }

  _hasConfig() {
    return Object.keys(this._config).length > 0;
  }

  _initIfReady() {
    if (!this.isConnected || this._initialized || this._map || !this._hass || !this._hasConfig()) return;
    if (this._initRetryTimer !== null) return;
    this._init();
  }

  _clearInitRetry() {
    if (this._initRetryTimer !== null) clearTimeout(this._initRetryTimer);
    this._initRetryTimer = null;
    this._initFailures = 0;
  }

  // The first failure is retried by the next Home Assistant update, as a
  // transient startup problem usually clears at once. Repeated failures wait
  // progressively longer, so a card that cannot start does not rebuild itself
  // on every state change.
  _scheduleInitRetry() {
    this._initFailures += 1;
    if (this._initFailures < 2) return;
    const delay = Math.min(INIT_RETRY_MAX_MS, INIT_RETRY_BASE_MS * 2 ** (this._initFailures - 2));
    this._initRetryTimer = setTimeout(() => {
      this._initRetryTimer = null;
      this._initIfReady();
    }, delay);
  }

  _isCurrentInit(initToken) {
    return this.isConnected && this._initToken === initToken;
  }

  _getEstimatedCardHeight() {
    return this._config?.map_height || 300;
  }

  _getStationProduct() {
    return getStationProduct(this._config.station_product);
  }

  // Station mode centres any fallback mosaic on the configured product's radar.
  _getSelectedRadarStation() {
    const product = this._getStationProduct();
    if (product) return getRadarStation(product.radarId);
    const requested = parseStationProductId(this._config.station_product_unsupported);
    return getRadarStation(this._config.radar_station) ?? (requested ? getRadarStation(requested.radarId) : null);
  }

  _getMapCenter() {
    const station = this._getSelectedRadarStation();
    return station ? [station.latitude, station.longitude] : [
      this._config.center_latitude ?? this._hass?.config?.latitude ?? -33.87,
      this._config.center_longitude ?? this._hass?.config?.longitude ?? 151.21,
    ];
  }

  _getHomeCoordinates() {
    const lat = this._config.marker_latitude ?? this._hass?.config?.latitude ?? this._config.center_latitude ?? -33.87;
    const lon = this._config.marker_longitude ?? this._hass?.config?.longitude ?? this._config.center_longitude ?? 151.21;
    return [lat, lon];
  }

  set hass(hass) {
    this._hass = hass;
    syncUiTheme(this, hass, undefined, this._config.ui_theme);
    if (this._restartForAutoBasemapChange()) {
      return;
    }
    this._initIfReady();
    if (this._lightning) {
      this._lightning.updateHass(hass);
    }
  }

  setConfig(config) {
    if (!config) throw new Error('Invalid configuration');
    const station = getRadarStation(config.radar_station);
    // A retired or unknown site must not break a saved dashboard: the card
    // opens at the configured centre or home, and the editor explains why.
    if (hasRadarStationValue(config.radar_station) && !station) warnUnusableRadarStation(config.radar_station);
    // A saved product BOM does not offer is kept as configured; the card shows
    // the labelled national mosaic instead of another station or range.
    const stationProductValue = normalizeStationProductValue(config.station_product);
    const stationProduct = getStationProduct(stationProductValue);
    if (stationProductValue && !stationProduct) warnUnsupportedStationProduct(stationProductValue);
    const startupPlayback = normalizeStartupPlayback(config.startup_playback);
    const resetPlayback = !this._hasConfig() || startupPlayback !== this._config.startup_playback;
    const basemapProvider = getBasemapProvider(config);
    const darkBasemap = config.dark_basemap !== false;
    const basemapStyle = getConfiguredBasemapStyle(config, basemapProvider);
    const enabledLayers = getEnabledLayerKeys(config);
    const activeLayer = enabledLayers.includes(config.layer) ? config.layer : enabledLayers[0] || 'reflectivity';
    const allowOverzoom = config.allow_overzoom === true;
    const maxDisplayZoom = getConfiguredMaxDisplayZoom({ allow_overzoom: allowOverzoom });
    const nextConfig = {
      radar_station: station?.id ?? null,
      station_product: stationProduct?.id ?? null,
      station_product_unsupported: stationProductValue && !stationProduct ? stationProductValue : null,
      show_range_rings: config.show_range_rings === true,
      center_latitude: parseOptionalFiniteNumber(config.center_latitude),
      center_longitude: parseOptionalFiniteNumber(config.center_longitude),
      zoom_level: clampNumber(config.zoom_level, 7, MIN_MAP_ZOOM, maxDisplayZoom),
      frame_count: stationProduct
        ? clampInteger(config.frame_count, DEFAULT_STATION_FRAMES, 1, MAX_STATION_FRAMES)
        : clampInteger(config.frame_count, MAX_MOSAIC_FRAMES, 1, MAX_MOSAIC_FRAMES),
      forecast_step_hours: normalizeForecastStepHours(config.forecast_step_hours),
      frame_delay: clampPositiveInteger(config.frame_delay, 500, 100, MAX_TIMEOUT_DELAY_MS),
      restart_delay: clampPositiveInteger(config.restart_delay, 1500, 500, MAX_TIMEOUT_DELAY_MS),
      startup_playback: startupPlayback,
      layer: activeLayer,
      enabled_layers: enabledLayers,
      show_marker: config.show_marker !== false,
      show_zoom: config.show_zoom !== false,
      auto_hide_controls: config.auto_hide_controls === true,
      show_recenter: config.show_recenter !== false,
      lock_map: config.lock_map === true,
      show_layer_switcher: config.show_layer_switcher !== false,
      show_playback: config.show_playback !== false,
      show_legend: config.show_legend !== false,
      show_weather_legend: config.show_weather_legend === true,
      show_legend_button: config.show_legend_button !== false,
      show_bom_boundaries: config.show_bom_boundaries === true,
      bom_reference_layers: getBomReferenceLayerKeys(config),
      show_place_names: config.show_place_names === true,
      show_radar_coverage: config.show_radar_coverage === true,
      square_style: config.square_style === true,
      show_attribution: config.show_attribution !== false,
      show_layer_label: config.show_layer_label === true,
      map_height: clampPositiveInteger(config.map_height, 300, 1, MAX_MAP_HEIGHT),
      dark_basemap: darkBasemap,
      basemap_provider: basemapProvider,
      basemap_style: basemapStyle,
      basemap_api_key: config.basemap_api_key,
      carto_api_key: config.carto_api_key,
      marker_latitude: parseOptionalFiniteNumber(config.marker_latitude),
      marker_longitude: parseOptionalFiniteNumber(config.marker_longitude),
      radar_opacity: clampNumber(config.radar_opacity, 0.7, 0.1, 1),
      chrome_opacity: clampNumber(config.chrome_opacity, 1, 0.2, 1),
      ui_theme: normalizeUiTheme(config.ui_theme),
      accent_color: sanitizeAccentColor(config.accent_color),
      location_color: sanitizeAccentColor(config.location_color),
      allow_overzoom: allowOverzoom,
      max_display_zoom: maxDisplayZoom,
      card_mod: config.card_mod,
      show_lightning: config.show_lightning !== false,
      lightning_fade_minutes: clampNumber(config.lightning_fade_minutes, 30, 1, 120),
      lightning_pulse: config.lightning_pulse !== false,
      lightning_dot_size: clampNumber(config.lightning_dot_size, 5, 2, 12),
    };
    // Templating and layout cards can set the same config again on every state
    // change. Rebuilding the map for it would reload every frame and flash the
    // card, and would discard a layer chosen from the picker.
    const signature = getConfigSignature(nextConfig);
    if (signature !== null && signature === this._configSignature && (this._initialized || this._map)) return;
    this._configSignature = signature;
    this._config = nextConfig;
    // A new config is a fresh start for a card that could not initialise.
    this._clearInitRetry();
    syncUiTheme(this, this._hass, undefined, this._config.ui_theme);
    if (this._initialized || this._map) {
      this._restart({ resetPlayback });
      return;
    }
    if (resetPlayback) this._resetStartupPlayback();
    this._initIfReady();
  }

  _restartForAutoBasemapChange() {
    if (
      !this._initialized ||
      !this._map ||
      this._config.basemap_style !== BASEMAP_STYLE_AUTO ||
      !this._resolvedBasemapStyle
    ) {
      return false;
    }

    if (getSunDaylightState(this._hass) === null) {
      return false;
    }

    const nextResolvedStyle = getResolvedBasemapStyle(this._config, this._hass);
    if (nextResolvedStyle === this._resolvedBasemapStyle) {
      return false;
    }

    this._restart();
    return true;
  }

  _resetStartupPlayback() {
    this._playing = this._config.startup_playback !== 'paused';
    this._playOnce = this._config.startup_playback === 'once';
    this._resumeFrame = null;
  }

  _restart({ resetPlayback = false } = {}) {
    this._initToken += 1;
    this._cleanupMap();
    if (resetPlayback) this._resetStartupPlayback();
    this._currentFrame = 0;
    this._initialized = false;
    this._initIfReady();
  }

  getCardSize() {
    return Math.ceil(this._getEstimatedCardHeight() / 50);
  }

  getGridOptions() {
    return getFixedHeightGridOptions(this._getEstimatedCardHeight());
  }

  static getConfigElement() {
    return document.createElement('bom-radar-card-editor');
  }

  static getStubConfig() {
    return {
      layer: 'reflectivity',
      zoom_level: 7,
      map_height: 300,
    };
  }

  async _init() {
    if (this._initialized || !this.isConnected || !this._hass || !this._hasConfig()) return;
    const initToken = ++this._initToken;
    this._initialized = true;
    loadUiFont();

    replaceShadowContentPreservingCardMod(this.shadowRoot, `
      <style>${LEAFLET_CSS}${CARD_CSS}</style>
      <ha-card style="--bom-card-radius:${this._config.square_style ? '0px' : 'var(--ha-card-border-radius, var(--ha-border-radius-lg, 12px))'}; --bom-chrome-opacity:${this._config.chrome_opacity}; --bom-ui-accent-color:${this._config.accent_color || 'var(--bom-default-accent)'}; --bom-map-accent-color:${this._config.location_color || `var(--accent-color, ${DEFAULT_ACCENT_COLOR})`}">
        <div class="card-content${this._config.square_style ? ' is-square' : ''}${this._config.show_playback ? ' has-playback' : ''}">
          <div id="map" style="height: ${this._config.map_height}px"></div>
          <div class="loading-overlay" id="loading">
            <div class="spinner"></div>
            <div class="loading-text">Loading BOM weather data</div>
          </div>
          ${this._config.show_playback ? `
          <div class="controls">
            <button class="play-btn" id="play-btn" type="button" aria-label="${this._playing ? 'Pause animation' : 'Play animation'}">${this._playing ? ICON_PAUSE : ICON_PLAY}</button>
            <div class="timeline" id="timeline"></div>
            <span class="time-label" id="time-label">--:--</span>
          </div>` : ''}
        </div>
      </ha-card>
    `);

    try {
      this._renderTopOverlays();
      const L = Leaflet;
      this._L = L;
      await this._initMap(L, initToken);
      if (!this._isCurrentInit(initToken)) {
        if (this._initToken === initToken) {
          this._cleanupMap();
          this._initialized = false;
        }
        return;
      }
      this._setupAutoHideControls();
      this._initFailures = 0;
      // Fade out loading overlay
      const loading = this.shadowRoot.getElementById('loading');
      if (loading) {
        loading.classList.add('hidden');
        setTimeout(() => loading.remove(), 300);
      }
    } catch (err) {
      if (!this._isCurrentInit(initToken)) return;
      this._cleanupMap();
      this._initialized = false;
      console.error('BOM Radar Card: Failed to initialize', err);
      const loading = this.shadowRoot.getElementById('loading');
      if (loading) {
        loading.innerHTML = `<div class="error-text">Failed to load BOM weather data</div>`;
      }
      this._scheduleInitRetry();
    }
  }

  async _initMap(L, initToken) {
    const container = this.shadowRoot.getElementById('map');
    if (!container) return;

    const [lat, lon] = this._getMapCenter();
    const basemapConfig = getBasemapConfig(this._config, this._hass);
    this._resolvedBasemapStyle = basemapConfig.style;

    container.style.background = basemapConfig.background;

    this._map = createResizeGuardedMap(L, container, {
      center: [lat, lon],
      zoom: this._config.zoom_level,
      zoomControl: false,
      ...(this._config.lock_map ? {
        dragging: false, touchZoom: false, scrollWheelZoom: false,
        doubleClickZoom: false, boxZoom: false, keyboard: false, tapHold: false,
      } : {}),
      attributionControl: this._config.show_attribution,
      maxBounds: [[-55, 95], [5, 175]],
      minZoom: MIN_MAP_ZOOM,
      maxZoom: this._config.max_display_zoom,
    });
    if (this._config.show_attribution && this._map.attributionControl) {
      this._map.attributionControl.setPrefix(false);
    }
    this._lastRadarDisplayZoom = this._map.getZoom();
    this._map.on('moveend', () => this._handleRadarViewChange());
    this._scheduleMapResize();

    // Add zoom control to top-right
    if (this._config.show_zoom) {
      L.control.zoom({ position: 'topright' }).addTo(this._map);
    }
    if (this._config.show_recenter) {
      this._addRecenterControl(L);
    }
    if (this._showsLayerSwitcher()) {
      this._addLayerSwitcherControl(L);
    }
    if (this._config.show_legend_button) {
      this._addLegendControl(L);
    }
    this._syncMapToolbar();

    // Base tiles (below radar)
    const baseLayerOptions = {
      attribution: basemapConfig.attribution,
      subdomains: 'abcd',
      maxZoom: this._config.max_display_zoom,
    };
    if (basemapConfig.maxNativeZoom) {
      baseLayerOptions.maxNativeZoom = basemapConfig.maxNativeZoom;
    }
    L.tileLayer(basemapConfig.baseUrl, baseLayerOptions).addTo(this._map);

    // Load radar data (middle layer). If no usable imagery arrives, the card
    // still finishes setting up so its unavailable state is visible and the
    // regular refresh can recover without a reload.
    const radarLoadToken = ++this._radarLoadToken;
    // With station imagery configured, a fresh station product is shown
    // directly; the national mosaic loads only when it is needed.
    const stationShown = this._getStationProduct() ? await this._refreshStationForStartup() : false;
    if (!this._isCurrentInit(initToken) || !this._map) return;
    if (!stationShown) {
      try {
        await this._loadRadarData(L, initToken, radarLoadToken);
      } catch (error) {
        if (!(error instanceof RadarImageryUnavailableError)) throw error;
        console.warn('BOM Radar Card: Weather imagery unavailable at startup', error);
      }
    }
    if (!this._isCurrentInit(initToken) || !this._map) return;

    this._addBomReferenceLayers(L);

    // Labels on top of radar
    if (basemapConfig.labelsUrl) {
      this._labelLayer = L.tileLayer(basemapConfig.labelsUrl, {
        subdomains: 'abcd',
        maxZoom: this._config.max_display_zoom,
        pane: 'overlayPane',
      }).addTo(this._map);
    }

    // Home marker
    if (this._config.show_marker) {
      const [mLat, mLon] = this._getHomeCoordinates();
      const icon = L.divIcon({
        className: 'marker-dot',
        iconSize: [24, 24],
        iconAnchor: [12, 12],
      });
      L.marker([mLat, mLon], { icon, interactive: false }).addTo(this._map);
    }

    // Lightning overlay (optional; requires the Blitzortung integration)
    if (this._config.show_lightning && isBlitzortungLoaded(this._hass)) {
      this._lightning = new LightningOverlay(L, this._map, {
        fadeMinutes: this._config.lightning_fade_minutes,
        pulse: this._config.lightning_pulse,
        dotSize: this._config.lightning_dot_size,
      });
      this._lightning.start(this._hass);
      if (this._config.show_attribution && this._map.attributionControl) {
        this._map.attributionControl.addAttribution(LIGHTNING_ATTRIBUTION);
      }
    }

    // Credits can wrap or gain another provider after the base layer is added.
    this._syncMapToolbar();
    this._setupControls();
    if (this._playing) this._startAnimation();

    // Auto-refresh every 5 minutes
    this._lastRefreshAt = Date.now();
    this._updateTimer = setInterval(() => this._scheduledRefresh(), RADAR_REFRESH_INTERVAL_MS);
    if (this._getStationProduct()) {
      this._stationTimer = setInterval(
        () => (this._isPageHidden() ? undefined : this._refreshStation()), STATION_POLL_MS,
      );
    }
    this._pageVisibilityHandler = () => this._handlePageVisibilityChange();
    this.ownerDocument?.addEventListener?.('visibilitychange', this._pageVisibilityHandler);

    // Pause animation during map interaction
    this._map.on('movestart', () => {
      this._autoHideControls?.hold('move');
      if (this._playing) this._stopAnimation();
    });
    this._map.on('zoomstart', () => {
      this._autoHideControls?.hold('zoom');
      this._pendingZoomRebuild = true;
      this._previousDisplayZoom = this._lastRadarDisplayZoom ?? this._map?.getZoom() ?? this._config.zoom_level;
      if (this._playing) this._stopAnimation();
    });
    this._map.on('moveend', () => {
      this._autoHideControls?.release('move');
      if (this._pendingZoomRebuild) return;
      if (this._playing) this._startAnimation();
    });
    this._map.on('zoomend', async () => {
      this._autoHideControls?.release('zoom');
      const nextZoom = this._map?.getZoom();
      const previousZoom = this._previousDisplayZoom ?? nextZoom;
      this._syncRadarRangeRings();
      const shouldRebuild = this._shouldRebuildRadarOnZoom(previousZoom, nextZoom);
      this._lastRadarDisplayZoom = nextZoom;
      this._previousDisplayZoom = null;
      this._pendingZoomRebuild = false;
      if (this._playing) this._startAnimation();
      // The rebuilt frames are prepared behind the visible ones; playback of
      // the current frames continues until they are ready.
      if (shouldRebuild) await this._rebuildRadarLayers();
    });

    // Handle resize
    this._resizeObserver = new ResizeObserver(() => {
      this._scheduleMapResize();
      this._syncMapToolbar();
      this._fitLayerSwitcherPanel();
    });
    // Leaflet measures clientWidth/clientHeight (the padding box), so observe
    // the border box rather than missing padding-only responsive changes.
    this._resizeObserver.observe(container, { box: 'border-box' });
    const credits = this.shadowRoot.querySelector('.leaflet-control-attribution');
    if (credits) this._resizeObserver.observe(credits, { box: 'border-box' });
    if (typeof IntersectionObserver === 'function') {
      this._visibilityObserver = new IntersectionObserver((entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        this._scheduleMapResize();
        this._fitLayerSwitcherPanel();
      });
      this._visibilityObserver.observe(container);
    }
    this._windowResizeHandler = () => {
      this._scheduleMapResize();
      this._syncMapToolbar();
      this._fitLayerSwitcherPanel();
    };
    window.addEventListener('resize', this._windowResizeHandler);
    this._windowScrollHandler = (event) => {
      const path = event.composedPath();
      if (!path.includes(this._layerSwitcher?.panel) && !path.includes(this._legendControl?.panel)) this._fitLayerSwitcherPanel();
    };
    window.addEventListener('scroll', this._windowScrollHandler, true);
    window.visualViewport?.addEventListener('resize', this._windowResizeHandler);
    window.visualViewport?.addEventListener('scroll', this._windowScrollHandler);
    this._panelPointerHandler = event => {
      const path = event.composedPath();
      if (!path.includes(this._layerSwitcher?.panel) && !path.includes(this._layerSwitcher?.button)) this._closeLayerSwitcher();
      if (!path.includes(this._legendControl?.panel) && !path.includes(this._legendControl?.button) &&
        !path.includes(this.shadowRoot.querySelector('.legend-open'))) this._closeLegendPanel();
    };
    window.addEventListener('pointerdown', this._panelPointerHandler);
    this._scheduleMapResize();
  }

  _scheduleMapResize() {
    const map = this._map;
    const container = this.shadowRoot.getElementById('map');
    if (!map || !container) return;

    const resize = () => {
      if (this._map !== map || this.shadowRoot.getElementById('map') !== container) return;
      invalidateMapSizeIfVisible(map, container);
    };
    resize();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(resize);
    } else {
      setTimeout(resize, 0);
    }
  }

  _setupAutoHideControls() {
    this._autoHideControls?.destroy();
    this._autoHideControls = null;
    if (!this._config.auto_hide_controls) return;
    const content = this.shadowRoot.querySelector('.card-content');
    const toolbar = this.shadowRoot.querySelector('.leaflet-top.leaflet-right');
    this._autoHideControls = createAutoHideControls({
      content,
      windowTarget: window,
      allowPageScroll: this._config.lock_map,
      getActiveElement: () => this.shadowRoot.activeElement,
      // Pointer taps leave DOM focus behind too. Only keyboard-visible focus
      // should prevent idle hiding once the pointer interaction has finished.
      isControlFocused: element => element?.matches(':focus-visible') && (toolbar?.contains(element) ||
        content.querySelector('.controls')?.contains(element) ||
        content.querySelector('.leaflet-control-attribution')?.contains(element)),
      isPanelOpen: () => this._layerSwitcher?.panel.classList.contains('is-open') ||
        Boolean(this._legendControl && !this._legendControl.panel.hidden),
    });
  }

  _addBomReferenceLayers(L) {
    if (!this._config.bom_reference_layers.length || !this._map) return;

    this._bomReferenceLayers = this._config.bom_reference_layers
      .map((layerKey) => {
        if (!hasOwnKey(BOM_REFERENCE_OVERLAY_STYLES, layerKey)) return null;
        return L.tileLayer(`${BOM_REFERENCE_OVERLAY_BASE_URL}/${layerKey}/MapServer/tile/{z}/{y}/{x}?blankTile=false`, {
          attribution: BOM_ATTRIBUTION,
          maxZoom: this._config.max_display_zoom,
          maxNativeZoom: MAX_BOM_MAPSERVER_NATIVE_ZOOM,
          pane: 'overlayPane',
        }).addTo(this._map);
      })
      .filter(Boolean);
  }

  _syncRadarCoverageLayer(L = this._L) {
    if (!this._map || !L) return;

    if (this._radarCoverageLayer && !shouldShowRadarCoverage(this._config)) {
      if (this._map.hasLayer(this._radarCoverageLayer)) {
        this._map.removeLayer(this._radarCoverageLayer);
      }
      this._radarCoverageLayer = null;
    }

    if (!this._radarCoverageLayer && shouldShowRadarCoverage(this._config)) {
      const coveragePane = this._map.getPane(RADAR_COVERAGE_PANE) || this._map.createPane(RADAR_COVERAGE_PANE);
      coveragePane.style.zIndex = String(RADAR_COVERAGE_PANE_Z_INDEX);
      coveragePane.style.pointerEvents = 'none';
      let coverageLayer = null;
      try {
        coverageLayer = L.tileLayer(RADAR_COVERAGE_TILE_URL, {
          ...RADAR_COVERAGE_TILE_OPTIONS,
          attribution: BOM_ATTRIBUTION,
          maxZoom: this._config.max_display_zoom,
          pane: RADAR_COVERAGE_PANE,
        });
        coverageLayer.addTo(this._map);
        this._radarCoverageLayer = coverageLayer;
      } catch (error) {
        if (coverageLayer && this._map?.hasLayer(coverageLayer)) {
          this._map.removeLayer(coverageLayer);
        }
        console.warn('BOM Radar Card: Failed to add radar coverage layer', error);
      }
    }
  }

  _syncRadarRangeRings(L = this._L) {
    if (!this._map || !L) return;
    if (this._radarRangeLayer) {
      this._map.removeLayer(this._radarRangeLayer);
      this._radarRangeLayer = null;
    }
    const station = this._getSelectedRadarStation();
    // The selected site is marked on radar products, labelled so the centred
    // imagery is not mistaken for that radar's own station product.
    if (!station || !supportsRadarRangeRings(this._getDisplayedRadarLayerKey())) return;
    const distances = this._config.show_range_rings ? getRangeRingDistances(this._map.getZoom()) : [];

    // A dedicated pane keeps distance guides above reference tiles but below
    // the home/lightning markers. They never intercept map gestures.
    const pane = this._map.getPane(RADAR_RANGE_PANE) || this._map.createPane(RADAR_RANGE_PANE);
    pane.style.zIndex = '450';
    pane.style.pointerEvents = 'none';
    const group = L.layerGroup();
    const center = [station.latitude, station.longitude];
    const color = isDarkBasemapStyle(this._config.basemap_provider, this._resolvedBasemapStyle) ? '#e2e8f0' : '#475569';
    for (const km of distances) {
      L.circle(center, {
        radius: km * 1000, pane: RADAR_RANGE_PANE, className: 'bom-range-ring',
        color, weight: 1, opacity: 0.8, fill: false, interactive: false,
      }).addTo(group);
      L.marker(getRangeRingLabelPosition(station, km), {
        pane: RADAR_RANGE_PANE, interactive: false, keyboard: false, zIndexOffset: 1000,
        icon: L.divIcon({ className: 'bom-range-label', html: `${km} km`, iconSize: [52, 20], iconAnchor: [26, 10] }),
      }).addTo(group);
    }
    L.marker(center, {
      pane: RADAR_RANGE_PANE, interactive: false, keyboard: false, zIndexOffset: 1000,
      icon: L.divIcon({
        className: 'bom-radar-station',
        html: `<span>${escapeHtml(station.name)} · national mosaic</span>`,
        iconSize: [12, 12], iconAnchor: [6, 6],
      }),
    }).addTo(group);
    this._radarRangeLayer = group.addTo(this._map);
  }

  _syncReferenceLayerOrder() {
    this._bomReferenceLayers.forEach((layer) => {
      if (this._map?.hasLayer(layer)) {
        layer.bringToFront();
      }
    });
    if (this._labelLayer && this._map?.hasLayer(this._labelLayer)) {
      this._labelLayer.bringToFront();
    }
  }

  _addRecenterControl(L) {
    const control = L.control({ position: 'topright' });
    control.onAdd = () => {
      const container = L.DomUtil.create('div', 'leaflet-control bom-recenter-control');
      const button = L.DomUtil.create('button', 'bom-recenter-button', container);
      button.type = 'button';
      button.innerHTML = ICON_RECENTER;
      const station = this._getSelectedRadarStation();
      button.title = station ? `Recenter to ${station.name}`
        : this._config.lock_map ? 'Recenter to starting location' : 'Recenter to home location';
      button.setAttribute('aria-label', button.title);

      L.DomEvent.disableClickPropagation(container);
      L.DomEvent.disableScrollPropagation(container);
      L.DomEvent.on(button, 'click', () => {
        const center = station ? this._getMapCenter() : this._config.lock_map
          ? this._map?.options.center : this._getHomeCoordinates();
        if (center) this._map?.panTo(center, { animate: true });
      });

      return container;
    };
    control.addTo(this._map);
  }

  _addLayerSwitcherControl(L) {
    const control = L.control({ position: 'topright' });
    control.onAdd = () => {
      const container = L.DomUtil.create('div', 'leaflet-control bom-layer-control');
      const button = L.DomUtil.create('button', 'bom-layer-button', container);
      const content = this.shadowRoot.querySelector('.card-content');
      const panel = L.DomUtil.create('section', 'bom-layer-panel', content);

      button.type = 'button';
      button.innerHTML = ICON_LAYERS;
      button.title = 'Choose weather layer';
      button.setAttribute('aria-label', 'Choose weather layer');
      button.setAttribute('aria-controls', 'bom-layer-menu');
      button.setAttribute('aria-expanded', 'false');
      panel.id = 'bom-layer-menu';
      panel.setAttribute('role', 'region');
      panel.setAttribute('aria-labelledby', 'bom-layer-title');
      const header = L.DomUtil.create('div', 'bom-layer-header', panel);
      const title = L.DomUtil.create('h2', 'bom-layer-title', header);
      title.id = 'bom-layer-title';
      title.textContent = 'Weather layers';
      const groups = getGroupedLayerEntries(this._config.enabled_layers || DEFAULT_ENABLED_LAYERS);
      const count = L.DomUtil.create('span', 'bom-layer-count', header);
      count.textContent = `${groups.reduce((total, group) => total + group.entries.length, 0)} available`;
      const close = L.DomUtil.create('button', 'bom-layer-close', header);
      close.type = 'button';
      close.textContent = '×';
      close.setAttribute('aria-label', 'Close weather layers');
      close.addEventListener('click', () => this._closeLayerSwitcher(true));
      const body = L.DomUtil.create('div', 'bom-layer-body', panel);
      body.tabIndex = 0;
      body.setAttribute('role', 'region');
      body.setAttribute('aria-label', 'Available weather layers');

      groups.forEach(({ groupName, entries }) => {
        const section = L.DomUtil.create('section', 'bom-layer-section', body);
        const group = L.DomUtil.create('h3', 'bom-layer-group', section);
        group.textContent = groupName;
        const grid = L.DomUtil.create('div', 'bom-layer-grid', section);

        entries.forEach(([key, layer]) => {
          const option = L.DomUtil.create('button', 'bom-layer-option', grid);
          option.type = 'button';
          option.dataset.layer = key;
          option.innerHTML = `
            <span class="bom-layer-option-name">${layer.name}</span>
            <span class="bom-layer-option-unit">${['icon', 'level'].includes(layer.unit) ? 'Categories' : layer.unit === 'deg' ? 'Direction' : layer.unit}</span>
            <svg class="bom-layer-selected" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 8 3 3 7-7"/></svg>
          `;
          L.DomEvent.on(option, 'click', async (ev) => {
            L.DomEvent.stop(ev);
            await this._setLayer(key);
          });
        });
      });

      const togglePanel = (ev) => {
        L.DomEvent.stop(ev);
        if (panel.classList.contains('is-open')) {
          this._closeLayerSwitcher(true);
          return;
        }
        this._closeLegendPanel();
        panel.classList.add('is-open');
        this._autoHideControls?.activity();
        button.classList.add('is-open');
        button.setAttribute('aria-expanded', 'true');
        this._fitLayerSwitcherPanel();
        const selected = panel.querySelector('.is-active');
        if (selected) {
          const optionRect = selected.getBoundingClientRect();
          const bodyRect = body.getBoundingClientRect();
          if (optionRect.top < bodyRect.top || optionRect.bottom > bodyRect.bottom) {
            body.scrollTop += optionRect.top - bodyRect.top - 4;
          }
          selected.focus({ preventScroll: true });
        } else close.focus({ preventScroll: true });
      };

      L.DomEvent.disableClickPropagation(container);
      L.DomEvent.disableScrollPropagation(container);
      L.DomEvent.disableClickPropagation(panel);
      L.DomEvent.disableScrollPropagation(panel);
      L.DomEvent.on(button, 'click', togglePanel);
      const onEscape = (event) => {
        if (event.key === 'Escape' && panel.classList.contains('is-open')) {
          event.stopPropagation();
          this._closeLayerSwitcher(true);
        }
      };
      container.addEventListener('keydown', onEscape);
      panel.addEventListener('keydown', onEscape);

      this._layerSwitcher = { button, panel, body, close };
      this._syncLayerSwitcherState();
      return container;
    };
    control.addTo(this._map);
    this._map.on('click movestart zoomstart', () => this._closeLayerSwitcher());
  }

  _getDisplayedRadarLayerKey() {
    return hasOwnKey(BOM_LAYERS, this._committedRadarLayerKey)
      ? this._committedRadarLayerKey
      : this._getMosaicLayerKey();
  }

  _isStationConfigured() {
    return Boolean(this._config.station_product || this._config.station_product_unsupported);
  }

  // The national product the mosaic shows. A station card falls back to BOM's
  // observed national radar, labelled as such, whatever layer is saved for the
  // national map: rain rate if that is the saved layer, otherwise
  // reflectivity. The saved layer itself is never changed, so it applies again
  // when the card returns to the national map.
  _getMosaicLayerKey() {
    if (!this._isStationConfigured()) return this._config.layer;
    return STATION_FALLBACK_LAYERS.includes(this._config.layer) ? this._config.layer : 'reflectivity';
  }

  // Station cards only ever fall back to observed radar, so they offer no
  // layer picker; the colour key stays available.
  _showsLayerSwitcher() {
    return this._config.show_layer_switcher && !this._isStationConfigured();
  }

  _addLegendControl(L) {
    const createButton = (container) => {
      const button = L.DomUtil.create('button', 'bom-layer-button bom-key-button', container);
      button.type = 'button';
      button.innerHTML = ICON_COLOUR_KEY;
      button.title = 'Show colour key';
      button.setAttribute('aria-label', 'Show colour key');
      button.setAttribute('aria-expanded', 'false');
      button.setAttribute('aria-controls', 'bom-colour-key');
      const content = this.shadowRoot.querySelector('.card-content');
      const panel = L.DomUtil.create('section', 'bom-key-panel', content);
      panel.id = 'bom-colour-key';
      panel.hidden = true;
      panel.setAttribute('role', 'region');
      panel.setAttribute('aria-labelledby', 'bom-colour-key-title');
      const header = L.DomUtil.create('div', 'bom-key-header', panel);
      const title = L.DomUtil.create('h2', 'bom-key-title', header);
      title.id = 'bom-colour-key-title';
      const close = L.DomUtil.create('button', 'bom-key-close', header);
      close.type = 'button';
      close.textContent = '×';
      close.setAttribute('aria-label', 'Close colour key');
      const body = L.DomUtil.create('div', 'bom-key-body', panel);
      body.tabIndex = 0;
      body.setAttribute('role', 'region');
      body.setAttribute('aria-label', 'Colour ranges');
      this._legendControl = { button, panel, title, close, body, layerKey: null };
      L.DomEvent.disableClickPropagation(container);
      L.DomEvent.disableScrollPropagation(container);
      L.DomEvent.disableClickPropagation(panel);
      L.DomEvent.disableScrollPropagation(panel);
      button.addEventListener('click', () => this._toggleLegendPanel(button));
      close.addEventListener('click', () => this._closeLegendPanel(true));
      const onEscape = (event) => {
        if (event.key === 'Escape' && !panel.hidden) {
          event.stopPropagation();
          this._closeLegendPanel(true);
        }
      };
      this._legendKeydownHandler = onEscape;
      this.shadowRoot.addEventListener('keydown', onEscape);
      this._syncLegendControl();
      return button;
    };
    const cluster = this._layerSwitcher?.button.parentNode;
    if (cluster) {
      cluster.classList.add('bom-key-cluster');
      const button = createButton(cluster);
      cluster.insertBefore(button, this._layerSwitcher.button);
    } else {
      const control = L.control({ position: 'topright' });
      control.onAdd = () => {
        const container = L.DomUtil.create('div', 'leaflet-control');
        createButton(container);
        return container;
      };
      control.addTo(this._map);
    }
    this._map.on('click movestart zoomstart', () => this._closeLegendPanel());
  }

  _syncLegendControl() {
    if (!this._legendControl) return;
    const { button, panel, title, body } = this._legendControl;
    const layerKey = this._getDisplayedRadarLayerKey();
    const legend = getLegendConfig(layerKey);
    const hadFocus = button === this.shadowRoot.activeElement || panel.contains(this.shadowRoot.activeElement);
    if (!legend) this._closeLegendPanel();
    button.hidden = !legend;
    if (!legend && hadFocus) (this._layerSwitcher?.button || this.shadowRoot.getElementById('map'))?.focus();
    if (!legend || this._legendControl.layerKey === layerKey) return;
    title.textContent = `${legend.title}${legend.kind === 'categorical' ? '' : ` (${legend.unit})`}`;
    body.innerHTML = renderLegendBandsHtml(layerKey);
    body.scrollTop = 0;
    panel.dataset.layer = layerKey;
    this._legendControl.layerKey = layerKey;
  }

  _syncMapToolbar() {
    const toolbar = this.shadowRoot.querySelector('.leaflet-top.leaflet-right');
    if (!toolbar) {
      this._syncLayerBadgeVisibility();
      return;
    }
    const layerSwitcher = this._showsLayerSwitcher();
    toolbar.hidden = !(this._config.show_zoom || this._config.show_recenter ||
      layerSwitcher || (this._legendControl && !this._legendControl.button.hidden));
    const content = this.shadowRoot.querySelector('.card-content');
    const controls = (this._config.show_zoom ? 2 : 0) + (this._config.show_recenter ? 1 : 0) +
      (layerSwitcher ? 1 : 0) + (this._legendControl && !this._legendControl.button.hidden ? 1 : 0);
    const size = window.matchMedia?.('(pointer: coarse)').matches ? 44 : 36;
    const bounds = content.getBoundingClientRect();
    const { top, bottom } = bounds;
    const width = bounds.width || bounds.right - bounds.left || content.clientWidth;
    // Flatten grouped buttons into a grid on short cards, retaining full touch
    // targets while wrapping instead of extending off a narrow card's left edge.
    const maxColumns = Math.max(1, Math.floor((width - 22) / size));
    const rows = Math.ceil(controls / maxColumns);
    const columns = Math.max(1, Math.ceil(controls / Math.max(1, rows)));
    content.style.setProperty('--bom-toolbar-columns', String(columns));
    content.style.setProperty('--bom-toolbar-height', `${rows * size + 6}px`);
    const topInset = content.classList.contains('has-top-legend') ? 14 : 8;
    const creditHeight = this.shadowRoot.querySelector('.leaflet-control-attribution')?.getBoundingClientRect().height || 18;
    const bottomInset = this._config.show_attribution
      ? (this._config.show_playback ? size + 16 : 0) + creditHeight + 16
      : this._config.show_playback ? size + 16 : 8;
    content.classList.toggle('has-short-toolbar', controls * size + 6 > bottom - top - topInset - bottomInset);
    this._syncLayerBadgeVisibility();
  }

  // Keep the classic radar title off the picture. Where the letterboxed
  // picture would sit under the title, the picture moves down to make room.
  // The decision uses the picture's position without that shift, so it is
  // stable from one measurement to the next.
  _syncStationLabelInset(content) {
    const badge = content.querySelector('.station-badge');
    const viewport = this._committedSource === 'station' ? this._stationScene?.root.querySelector('.station-viewport') : null;
    let inset = 0;
    if (badge && viewport) {
      const card = content.getBoundingClientRect();
      const area = viewport.getBoundingClientRect();
      const label = badge.getBoundingClientRect();
      const width = area.right - area.left;
      const height = area.bottom - card.top;
      if (width > 0 && height > 0 && label.right > label.left) {
        const side = Math.min(width, height);
        const left = area.left + (width - side) / 2;
        const top = card.top + (height - side) / 2;
        const covers = label.right > left && label.left < left + side && label.bottom > top;
        if (covers) inset = Math.ceil(label.bottom - card.top + 8);
      }
    }
    content.classList.toggle('has-station-label-inset', inset > 0);
    if (inset > 0) content.style.setProperty('--bom-station-label-inset', `${inset}px`);
  }

  _syncLayerBadgeVisibility() {
    const content = this.shadowRoot.querySelector('.card-content');
    if (!content) return;
    this._syncStationLabelInset(content);
    const badge = content.querySelector('.layer-badge');
    if (!badge) {
      content.classList.remove('has-crowded-label');
      return;
    }
    // Visibility preserves the label's box while hidden, so repeated observer
    // callbacks make the same decision until the actual available space changes.
    const label = badge.getBoundingClientRect();
    const card = content.getBoundingClientRect();
    let crowded = label.left < card.left || label.right > card.right ||
      label.top < card.top || label.bottom > card.bottom;
    for (const selector of ['.leaflet-top.leaflet-right', '.controls', '.leaflet-control-attribution']) {
      const control = content.querySelector(selector);
      if (!control || control.hidden) continue;
      const bounds = control.getBoundingClientRect();
      if (bounds.right <= bounds.left || bounds.bottom <= bounds.top) continue;
      // Reserve playback space even while a panel temporarily covers it. This
      // keeps the decision stable through panel open/close and idle fading.
      if (label.left < bounds.right + 4 && label.right + 4 > bounds.left &&
        label.top < bounds.bottom + 4 && label.bottom + 4 > bounds.top) crowded = true;
    }
    content.classList.toggle('has-crowded-label', crowded);
  }

  _closeLegendPanel(restoreFocus = false) {
    if (!this._legendControl) return;
    const { button, panel } = this._legendControl;
    const wasOpen = !panel.hidden;
    if (!panel.hidden && (restoreFocus || panel.contains(this.shadowRoot.activeElement))) {
      const trigger = this.shadowRoot.contains(this._legendControl.trigger) ? this._legendControl.trigger : button;
      trigger.focus({ preventScroll: true });
    }
    this._legendControl.trigger = null;
    panel.hidden = true;
    if (wasOpen) this._autoHideControls?.activity();
    this._syncLegendExpandedState();
    this._fitLayerSwitcherPanel();
  }

  _toggleLegendPanel(trigger) {
    if (!this._legendControl) return;
    const { button, panel, close } = this._legendControl;
    if (!panel.hidden) {
      this._closeLegendPanel(true);
      return;
    }
    this._syncLegendControl();
    if (button.hidden) return;
    this._closeLayerSwitcher();
    this._legendControl.trigger = trigger;
    panel.hidden = false;
    this._autoHideControls?.activity();
    this._fitLayerSwitcherPanel();
    this._syncLegendExpandedState();
    close.focus({ preventScroll: true });
  }

  _syncLegendExpandedState() {
    if (!this._legendControl) return;
    const { button, panel } = this._legendControl;
    const isOpen = !panel.hidden;
    button.classList.toggle('is-open', isOpen);
    button.setAttribute('aria-expanded', String(isOpen));
    button.setAttribute('aria-label', isOpen ? 'Hide colour key' : 'Show colour key');
    button.title = isOpen ? 'Hide colour key' : 'Show colour key';
    this.shadowRoot.querySelector('.legend-open')?.setAttribute('aria-expanded', String(isOpen));
  }

  _renderTopOverlays() {
    const content = this.shadowRoot.querySelector('.card-content');
    const map = this.shadowRoot.getElementById('map');
    if (!content || !map) return;

    content.querySelector('.layer-badge')?.remove();
    const previousLegend = content.querySelector('.legend-card');

    if (this._committedSource === 'station') {
      // Station artwork carries its own range rings and BOM credit; the map
      // legend and controls describe the mosaic and are hidden. BOM prints the
      // station, range and time on the picture, so the title is optional here
      // as it is on the national map.
      const product = this._getStationProduct();
      previousLegend?.remove();
      content.classList.remove('has-top-legend');
      this._syncMapToolbar();
      if (this._config.show_layer_label) {
        map.insertAdjacentHTML('beforebegin', `<div class="layer-badge station-badge">${escapeHtml(`${product.label} · classic radar`)}</div>`);
      }
      this._syncLayerBadgeVisibility();
      return;
    }

    const displayedLayerKey = this._getDisplayedRadarLayerKey();
    this._syncLegendControl();
    const layerConfig = getBomLayerConfig(displayedLayerKey) || BOM_LAYERS.reflectivity;
    const legendConfig = getLegendConfig(displayedLayerKey);
    const showLegend = Boolean(legendConfig && (legendConfig.kind === 'radar'
      ? this._config.show_legend : this._config.show_weather_legend));

    content.classList.toggle('has-top-legend', showLegend);
    this._syncMapToolbar();

    if (this._config.show_layer_label) {
      map.insertAdjacentHTML('beforebegin', `<div class="layer-badge">${layerConfig.name}</div>`);
    }
    // All products use the same strip node and CSS; refreshes need no new node.
    if (!showLegend || previousLegend?.dataset.layer !== displayedLayerKey) previousLegend?.remove();
    if (showLegend && !content.querySelector('.legend-card')) {
      map.insertAdjacentHTML('beforebegin', renderLegendHtml(displayedLayerKey));
    }
    // The first strip renders before the map controls exist. Wire its trigger
    // independently of palette changes so initialization and reconnect work too.
    if (showLegend && this._legendControl) {
      const strip = content.querySelector('.legend-card');
      if (!strip.querySelector('.legend-open')) {
        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'legend-open';
        trigger.setAttribute('aria-label', `Show ${legendConfig.title} colour key`);
        trigger.setAttribute('aria-controls', 'bom-colour-key');
        trigger.setAttribute('aria-expanded', String(!this._legendControl.panel.hidden));
        trigger.addEventListener('click', () => this._toggleLegendPanel(trigger));
        strip.setAttribute('role', 'group');
        strip.appendChild(trigger);
        if (this._legendControl.trigger?.classList.contains('legend-open')) this._legendControl.trigger = trigger;
      }
      this._syncLegendExpandedState();
    }
    this._syncLayerBadgeVisibility();
  }

  _closeLayerSwitcher(restoreFocus = false) {
    if (!this._layerSwitcher) return;
    const wasOpen = this._layerSwitcher.panel.classList.contains('is-open');
    if (this._layerSwitcher.panel.classList.contains('is-open') &&
      (restoreFocus || this._layerSwitcher.panel.contains(this.shadowRoot.activeElement))) {
      this._layerSwitcher.button.focus({ preventScroll: true });
    }
    this._layerSwitcher.panel.classList.remove('is-open');
    if (wasOpen) this._autoHideControls?.activity();
    this._layerSwitcher.button.classList.remove('is-open');
    this._layerSwitcher.button.setAttribute('aria-expanded', 'false');
    this._fitLayerSwitcherPanel();
  }

  _fitLayerSwitcherPanel() {
    const panels = [];
    if (this._layerSwitcher?.panel.classList.contains('is-open')) panels.push(this._layerSwitcher.panel);
    if (this._legendControl && !this._legendControl.panel.hidden) panels.push(this._legendControl.panel);
    const content = this.shadowRoot.querySelector('.card-content');
    if (!content) return;
    if (!panels.length) {
      content.classList.remove('panel-covers-playback');
      return;
    }

    const visual = window.visualViewport;
    const left = visual?.offsetLeft ?? 0;
    const top = visual?.offsetTop ?? 0;
    const layout = {
      card: content.getBoundingClientRect(),
      viewport: { left, top, right: left + (visual?.width ?? window.innerWidth), bottom: top + (visual?.height ?? window.innerHeight) },
      topInset: content.classList.contains('has-top-legend') ? 14 : 8,
      bottomInset: this._config.show_playback ? 64 : 8,
    };
    let bounds = getLayerPickerBounds(layout);
    // Keep a readable row beneath the fixed header on short/partly visible cards.
    // Playback returns as soon as the panel closes.
    const coverPlayback = this._config.show_playback && bounds.maxHeight < 140;
    if (coverPlayback) bounds = getLayerPickerBounds({ ...layout, bottomInset: 8 });
    content.classList.toggle('panel-covers-playback', coverPlayback);
    for (const panel of panels) {
      panel.style.left = `${bounds.left}px`;
      panel.style.top = `${bounds.top}px`;
      panel.style.width = `${bounds.width}px`;
      panel.style.maxHeight = `${bounds.maxHeight}px`;
      panel.style.setProperty('--bom-layer-columns', String(bounds.columns));
    }
  }

  _syncLayerSwitcherState() {
    if (!this._layerSwitcher) return;
    const displayedLayerKey = this._getDisplayedRadarLayerKey();
    const layerConfig = getBomLayerConfig(displayedLayerKey) || BOM_LAYERS.reflectivity;
    this._layerSwitcher.button.title = `Weather layer: ${layerConfig.name}`;
    this._layerSwitcher.button.setAttribute('aria-label', `Weather layer: ${layerConfig.name}`);
    this._layerSwitcher.panel.querySelectorAll('.bom-layer-option').forEach((option) => {
      const isActive = option.dataset.layer === displayedLayerKey;
      option.classList.toggle('is-active', isActive);
      option.setAttribute('aria-pressed', String(isActive));
    });
  }

  async _setLayer(layerKey) {
    if (!hasOwnKey(BOM_LAYERS, layerKey) || layerKey === this._config.layer) {
      this._closeLayerSwitcher();
      return;
    }

    const previousLayer = this._config.layer;
    this._config.layer = layerKey;
    this._closeLayerSwitcher();

    if (!this._L || !this._map) {
      this._renderTopOverlays();
      this._syncLayerSwitcherState();
      return;
    }

    try {
      await this._refreshData({ throwOnError: true });
    } catch (err) {
      if (this._config.layer === layerKey) this._rollBackLayerSelection(previousLayer);
      console.warn(`BOM Radar Card: Failed to switch to layer "${layerKey}"`, err);
    }
  }

  // After a failed switch the selection returns to the product on screen, or
  // to `fallbackLayer` when nothing has displayed yet.
  _rollBackLayerSelection(fallbackLayer) {
    this._config.layer = hasOwnKey(BOM_LAYERS, this._committedRadarLayerKey)
      ? this._committedRadarLayerKey
      : fallbackLayer;
    this._renderTopOverlays();
    this._syncLayerSwitcherState();
    this._syncRadarCoverageLayer();
    this._syncRadarRangeRings();
    this._buildTimeline();
    this._updateTimeLabel();
  }

  async _loadRadarData(
    L,
    initToken = this._initToken,
    radarLoadToken = ++this._radarLoadToken,
  ) {
    const layerKey = this._getMosaicLayerKey();
    const layerConfig = getBomLayerConfig(layerKey) || BOM_LAYERS.reflectivity;
    const isCurrent = () => (
      this._isCurrentInit(initToken) &&
      this._radarLoadToken === radarLoadToken &&
      this._map &&
      this._getMosaicLayerKey() === layerKey &&
      !(this._committedSource === 'station' && this._stationFresh)
    );
    // A station card's fallback mosaic has at most the national nine frames.
    const timestamps = await getLayerTimestamps(
      layerConfig, Math.min(this._config.frame_count, MAX_MOSAIC_FRAMES), isCurrent,
      getForecastFrameStride(layerConfig, this._config.forecast_step_hours),
    );

    if (!isCurrent() || !timestamps.length) {
      return false;
    }

    let initialFrame = this._playOnce || layerConfig.initialFrame === 'first' ? 0 : timestamps.length - 1;
    // Rebuilds retain the current frame. A one-shot refresh also retains its
    // progress instead of jumping straight to the newest observation.
    const resume = this._resumeFrame || (this._playOnce ? this._getPlaybackFrame() : null);
    if (resume?.layer === layerKey) {
      const matchedFrame = timestamps.indexOf(resume.timestamp);
      initialFrame = matchedFrame >= 0 ? matchedFrame : Math.min(resume.index, timestamps.length - 1);
    }
    const refreshesCommittedLayer = this._committedRadarLayerKey === layerKey;
    this._radarLoadAttempted = true;
    let result;
    try {
      result = await this._prepareRadarFrames(L, layerConfig, timestamps, initialFrame, layerKey, isCurrent);
    } catch (error) {
      // Construction failures leave the committed frames untouched.
      if (isCurrent() && refreshesCommittedLayer) this._markRadarUpdateFailed();
      throw error;
    }
    if (result.status === 'cancelled') return false;
    if (result.status === 'unavailable') {
      // Keep the committed frames, their timestamps and labels. A failed
      // refresh of the same product marks them as not updated; a failed switch
      // to another product is rolled back by the caller.
      if (refreshesCommittedLayer || !this._radarLayers.length) this._markRadarUpdateFailed();
      throw new RadarImageryUnavailableError(layerConfig.name);
    }
    this._commitRadarFrames(result.batch, result.index);
    this._resumeFrame = null;
    return true;
  }

  // Add a complete frame set behind the committed one. Every frame starts
  // hidden; nothing visible changes until `_commitRadarFrames`.
  async _prepareRadarFrames(L, layerConfig, timestamps, preferredFrame, layerKey, isCurrent, kind = 'load') {
    return this._prepareFrameSet({
      kind,
      source: 'mosaic',
      layerKey,
      timestamps,
      preferredFrame,
      isCurrent,
      // A hidden card (zero-size map) has no view to misrepresent and may need
      // no tiles at all; its frames load normally once it becomes visible.
      readyWhenHidden: true,
      createLayer: (index, onFrameStateChange) => createBomTileLayer(
        L, layerConfig.id, layerConfig.tileMatrixSet, timestamps[index], {
          opacity: 0,
          maxZoom: this._config.max_display_zoom,
          maxNativeZoom: MAX_BOM_NATIVE_ZOOM,
          minZoom: MIN_MAP_ZOOM,
        }, onFrameStateChange,
      ),
      attachLayer: (layer) => layer.addTo(this._map),
      afterCreate: () => this._syncReferenceLayerOrder(),
    });
  }

  async _prepareFrameSet({
    kind, source, layerKey, timestamps, preferredFrame, isCurrent,
    createLayer, attachLayer = () => {}, afterCreate = () => {}, readyWhenHidden = false,
  }) {
    // A newer load, rebuild or station update supersedes an older one of the same kind.
    this._cancelPendingRadarFrames(kind);
    const preferred = Math.max(0, Math.min(preferredFrame, timestamps.length - 1));
    const layers = new Array(timestamps.length);
    const batch = { kind, source, layers, timestamps, layerKey, waiter: null };
    const onFrameStateChange = (layer) => {
      batch.waiter?.evaluate();
      this._handleCommittedFrameStateChange(layer);
    };

    try {
      // Request the frame that will be shown first ahead of the others.
      const order = [preferred, ...timestamps.keys()].filter((index, position, all) => all.indexOf(index) === position);
      for (const index of order) {
        layers[index] = createLayer(index, onFrameStateChange);
        attachLayer(layers[index]);
      }
      afterCreate();
    } catch (error) {
      this._removeRadarLayers(layers);
      throw error;
    }

    batch.waiter = createFrameCommitWaiter({
      preferredIndex: preferred,
      getStates: () => (readyWhenHidden && !this._mapHasVisibleArea()
        ? layers.map(() => FRAME_READY) : layers.map(getLayerFrameState)),
    });
    this._pendingRadarBatches.add(batch);
    batch.waiter.evaluate();
    const outcome = await batch.waiter.promise;
    this._pendingRadarBatches.delete(batch);

    if (outcome.status !== 'ready' || !isCurrent()) {
      this._removeRadarLayers(layers);
      return { status: outcome.status === 'unavailable' && isCurrent() ? 'unavailable' : 'cancelled' };
    }
    return { status: 'ready', batch, index: outcome.index };
  }

  // Swap the prepared frame set in as one step: imagery, product label,
  // timestamps and timeline change together.
  _commitRadarFrames(batch, frameIndex) {
    const previousLayers = this._radarLayers;
    batch.layers.forEach((layer, index) => {
      layer.setOpacity(index === frameIndex ? this._config.radar_opacity : 0);
    });
    this._radarLayers = batch.layers;
    this._timestamps = batch.timestamps;
    this._currentFrame = frameIndex;
    this._committedRadarLayerKey = batch.layerKey;
    this._committedSource = batch.source;
    this._syncStationScene();
    this._removeRadarLayers(previousLayers);
    this._radarUpdateFailed = false;
    this._radarCommittedAt = Date.now();

    // A zoom rebuild re-renders the displayed product; product-dependent
    // overlays only change when a load commits (possibly another product).
    if (batch.kind !== 'rebuild') {
      this._syncRadarCoverageLayer();
      this._syncRadarRangeRings();
      this._renderTopOverlays();
      this._syncLayerSwitcherState();
    }
    // During startup the playback controls build the timeline once ready.
    if (this._controlsReady) this._buildTimeline();
    this._updateTimeLabel();
    this._syncRadarStatus();
    if (this._playing && this._animationTimer) this._startAnimation();
  }

  _removeRadarLayers(layers) {
    layers.forEach((layer) => {
      if (typeof layer?.dispose === 'function') layer.dispose();
      else if (layer && this._map?.hasLayer(layer)) this._map.removeLayer(layer);
    });
  }

  _scheduledRefresh() {
    // Nobody is looking at a hidden page (a background tab, a phone app in the
    // background, a tablet with its screen off). Skip the download; the card
    // catches up as soon as the page is shown again.
    if (this._isPageHidden()) return undefined;
    this._lastRefreshAt = Date.now();
    // Current station imagery is refreshed by its own poll; the mosaic is
    // prepared only when the station falls back.
    if (this._committedSource === 'station') return undefined;
    return this._refreshData();
  }

  _isPageHidden() {
    return this.ownerDocument?.visibilityState === 'hidden';
  }

  // Playback stops while the page is hidden. On return it resumes, and imagery
  // that missed a refresh is updated straight away rather than at the next
  // five-minute tick, so a reopened dashboard never sits on old radar.
  _handlePageVisibilityChange() {
    if (!this._map) return;
    if (this._isPageHidden()) {
      this._stopAnimation();
      return;
    }
    if (this._playing) this._startAnimation();
    if (this._getStationProduct()) this._refreshStation();
    if (this._lastRefreshAt === null || Date.now() - this._lastRefreshAt >= RADAR_REFRESH_INTERVAL_MS) {
      this._scheduledRefresh();
    }
  }

  _disposeStationScene() {
    const scene = this._stationScene;
    if (!scene) return;
    [...scene.loaders, ...(scene.pending?.loaders ?? [])].forEach((loader) => loader.dispose());
    scene.pending = null;
    scene.root.remove();
    this._stationScene = null;
  }

  // Resolves once the scene shows the product's overlays at `version`, the
  // integration's identifier for their content. An older integration sends
  // none, and its overlays load once.
  _ensureStationScene(product, version = null, source = 'integration') {
    const content = this.shadowRoot.querySelector('.card-content');
    if (!content) return Promise.reject(new Error('Card is not rendered'));
    if (this._stationScene && (this._stationScene.productId !== product.id ||
      this._stationScene.source !== source || !content.contains(this._stationScene.root))) {
      this._disposeStationScene();
    }
    if (!this._stationScene) {
      const root = document.createElement('div');
      root.className = 'station-scene';
      root.hidden = true;
      root.setAttribute('role', 'img');
      root.setAttribute('aria-label', `${product.label} BOM classic radar imagery`);
      const viewport = document.createElement('div');
      viewport.className = 'station-viewport';
      const box = document.createElement('div');
      box.className = 'station-box';
      viewport.appendChild(box);
      root.appendChild(viewport);
      const frames = document.createElement('div');
      frames.className = 'station-frames';
      // Empty overlay images hold BOM's layer order until the first set loads.
      const images = this._createStationOverlayImages();
      STATION_IMAGE_LAYERS_BELOW.forEach((name) => box.appendChild(images[name]));
      box.appendChild(frames);
      STATION_IMAGE_LAYERS_ABOVE.forEach((name) => box.appendChild(images[name]));
      content.appendChild(root);
      this._stationScene = {
        productId: product.id, source, root, box, frames, images, loaders: [], shown: false, version: null, pending: null,
      };
    }
    const scene = this._stationScene;
    if (scene.shown && scene.version === version) return Promise.resolve();
    if (scene.pending?.version === version) return scene.pending.ready;

    // Load the set into new images and swap it in only once every overlay
    // has decoded, so a changed or failed set never leaves a gap on screen.
    const query = version ? `?v=${encodeURIComponent(version)}` : '';
    const images = this._createStationOverlayImages();
    const loaders = Object.entries(images).map(([name, image]) => {
      const loader = source === 'direct'
        ? loadDirectStationImage(getDirectLayerUrl(product.id, name), image, product.size, STATION_MIN_OVERLAY_SIZE, STATION_IMAGE_TIMEOUT_MS)
        : loadStationImage(
          this._hass, getStationApiPath(product, `layers/${name}.png${query}`), image, product.size, STATION_MIN_OVERLAY_SIZE,
        );
      // Draw a slightly short overlay unscaled from the top-left, as BOM does.
      loader.ready.then(({ width, height }) => {
        image.style.width = `${(width / product.size) * 100}%`;
        image.style.height = `${(height / product.size) * 100}%`;
      }, () => {});
      return loader;
    });
    const pending = { version, loaders, ready: null };
    scene.pending = pending;
    // Each request has its own deadline; this also bounds decoding. A stage
    // that fails or times out is started afresh by the next attempt.
    pending.ready = withStationDeadline(
      Promise.all(loaders.map((loader) => loader.ready)),
      STATION_IMAGE_TIMEOUT_MS, `${product.id} station overlays`,
    ).then(() => {
      if (scene.pending !== pending) throw new Error('Station overlays were superseded');
      Object.entries(images).forEach(([name, image]) => {
        scene.box.insertBefore(image, scene.images[name]);
        scene.images[name].remove();
      });
      scene.loaders.forEach((loader) => loader.dispose());
      Object.assign(scene, { images, loaders, shown: true, version, pending: null });
    }).catch((error) => {
      loaders.forEach((loader) => loader.dispose());
      if (scene.pending !== pending) throw error;
      scene.pending = null;
      // Overlays already on screen stay until a changed set loads.
      if (!scene.shown) throw error;
      console.warn(`BOM Radar Card: ${product.id} updated station overlays failed to load`, error);
    });
    return pending.ready;
  }

  _createStationOverlayImages() {
    return Object.fromEntries([...STATION_IMAGE_LAYERS_BELOW, ...STATION_IMAGE_LAYERS_ABOVE].map((name) => {
      const image = document.createElement('img');
      image.className = `station-layer station-${name}`;
      image.alt = '';
      return [name, image];
    }));
  }

  _createStationFrameLayer(product, frame, onFrameStateChange) {
    const image = document.createElement('img');
    image.className = 'station-frame';
    image.alt = '';
    image.style.opacity = '0';
    this._stationScene.frames.appendChild(image);
    const loader = this._stationScene.source === 'direct'
      ? loadDirectStationImage(getDirectFrameUrl(product.id, frame.id), image, product.size, product.size, STATION_IMAGE_TIMEOUT_MS)
      : loadStationImage(this._hass, getStationApiPath(product, `frames/${frame.id}.png`), image, product.size);
    let state = FRAME_PENDING;
    const layer = {
      stationFrame: frame,
      getBomFrameState: () => state,
      // Station artwork is shown at full strength, as BOM renders it.
      setOpacity(opacity) {
        image.style.opacity = opacity > 0 ? '1' : '0';
        return layer;
      },
      dispose() {
        loader.dispose();
        image.remove();
      },
    };
    loader.ready.then(() => {
      state = FRAME_READY;
      onFrameStateChange(layer);
    }, () => {
      state = FRAME_FAILED;
      onFrameStateChange(layer);
    });
    return layer;
  }

  _syncStationScene() {
    const showing = this._committedSource === 'station';
    this.shadowRoot.querySelector('.card-content')?.classList.toggle('is-station', showing);
    if (this._stationScene) this._stationScene.root.hidden = !showing;
  }

  _scheduleStationRetry(delay) {
    if (this._stationRetryTimer) return;
    this._stationRetryTimer = setTimeout(() => {
      this._stationRetryTimer = null;
      this._refreshStation();
    }, delay);
  }

  _refreshStation() {
    const product = this._getStationProduct();
    if (!product || !this._map || !this._hass) return Promise.resolve(false);
    // Overlapping polls share one attempt. Every stage of an attempt has a
    // deadline, so a request that never settles cannot hold later polls back.
    if (!this._stationRefreshInFlight) {
      const attempt = this._refreshStationOnce(product).catch((error) => {
        console.warn(`BOM Radar Card: ${product.id} station refresh failed`, error);
        return false;
      }).finally(() => {
        if (this._stationRefreshInFlight === attempt) this._stationRefreshInFlight = null;
      });
      this._stationRefreshInFlight = attempt;
    }
    return this._stationRefreshInFlight;
  }

  // Startup shows station imagery directly when it is ready soon. Otherwise
  // the card continues with the labelled mosaic and its timers, and the
  // station attempt still switches the card over if it succeeds later.
  _refreshStationForStartup() {
    return new Promise((resolve) => {
      let timer = setTimeout(() => {
        timer = null;
        if (!this._stationProblem && this._committedSource !== 'station') this._stationProblem = 'pending';
        resolve(false);
      }, STATION_STARTUP_WAIT_MS);
      const finish = (shown) => {
        if (timer === null) return;
        clearTimeout(timer);
        timer = null;
        resolve(shown);
      };
      this._refreshStation().then(finish, () => finish(false));
    });
  }

  // Classic radar comes through the BOM Radar Station integration when it is
  // set up (BOM's FTP feed, with up to two hours of frames), and otherwise
  // straight from BOM's classic radar pages (45 minutes). If the integration
  // cannot be asked, the direct route still shows the station.
  async _loadStationManifest(product) {
    const direct = () => withStationDeadline(
      getDirectStationManifest(product), STATION_MANIFEST_TIMEOUT_MS, `${product.id} classic radar frames`,
    );
    if (!isStationIntegrationLoaded(this._hass)) return direct();
    try {
      // A reply after the deadline is ignored; the next poll asks again.
      const manifest = parseStationManifest(await withStationDeadline(
        this._hass.callApi('GET', `bom_radar_station/${product.id}/manifest`),
        STATION_MANIFEST_TIMEOUT_MS, `${product.id} station manifest`,
      ), product);
      this._stationDirectFallbackLogged = false;
      return { ...manifest, source: 'integration' };
    } catch (error) {
      const fallback = await direct().catch(() => null);
      if (!fallback || fallback.status !== 'ok') throw error;
      if (!this._stationDirectFallbackLogged) {
        console.warn(`BOM Radar Card: the BOM Radar Station integration could not supply ${product.id}; loading it from BOM directly`, error);
      }
      this._stationDirectFallbackLogged = true;
      return fallback;
    }
  }

  _logStationProblem(product, error) {
    if (this._stationProblemLogged === this._stationProblem) return;
    console.warn({
      missing: `BOM Radar Card: ${product.id} station imagery needs the BOM Radar Station integration; showing the national mosaic.`,
      outdated: `BOM Radar Card: the installed BOM Radar Station integration does not offer ${product.id}; update it. Showing the national mosaic.`,
      unsupported: `BOM Radar Card: the BOM Radar Station integration does not offer ${product.id}; showing the national mosaic.`,
    }[this._stationProblem] ?? `BOM Radar Card: ${product.id} station imagery is unavailable; showing the national mosaic.`, error);
  }

  async _refreshStationOnce(product) {
    const initToken = this._initToken;
    const current = () => this._isCurrentInit(initToken) && Boolean(this._map);
    let manifest = null;
    let problem = null;
    try {
      manifest = await this._loadStationManifest(product);
      problem = isStationManifestFresh(manifest) ? null : manifest.status === 'loading' ? 'loading'
        : manifest.status === 'unavailable' ? 'unavailable' : 'stale';
    } catch (error) {
      if (!current()) return false;
      problem = classifyStationError(error, this._hass);
      this._stationProblem = problem;
      this._logStationProblem(product, error);
    }
    if (!current()) return false;
    // A fresh manifest is not yet station imagery on screen: the fallback
    // label stays until a fresh frame decodes and the station is committed.
    if (problem) this._stationProblem = problem;
    this._stationProblemLogged = problem;
    this._stationFresh = problem === null;
    // The integration fetches a product the first time a card asks for it.
    if (problem === 'loading') this._scheduleStationRetry(STATION_LOADING_RETRY_MS);

    if (this._stationFresh) {
      const frames = manifest.frames.slice(-this._config.frame_count);
      const timestamps = frames.map((frame) => frame.time);
      // The committed frames are still current. A frame that failed to load
      // is requested again instead, and a recovery clears an earlier problem.
      if (this._committedSource === 'station' && timestamps.join() === this._timestamps.join() &&
        !this._getFrameStates().includes(FRAME_FAILED) && this._stationScene?.version === manifest.layersVersion) {
        this._stationProblem = null;
        this._radarUpdateFailed = false;
        this._syncRadarStatus();
        return true;
      }
      const layerKey = `station:${product.id}`;
      let preferred = this._playOnce ? 0 : timestamps.length - 1;
      const resume = this._resumeFrame || (this._playOnce ? this._getPlaybackFrame() : null);
      if (resume?.layer === layerKey) {
        const matched = timestamps.indexOf(resume.timestamp);
        preferred = matched >= 0 ? matched : Math.min(resume.index, timestamps.length - 1);
      }
      const isCurrent = () => current() && this._stationFresh;
      try {
        await this._ensureStationScene(product, manifest.layersVersion, manifest.source);
        if (!current()) return false;
        // Wait on the newest frame: station mode needs a fresh frame decoded.
        const result = await this._prepareFrameSet({
          kind: 'station',
          source: 'station',
          layerKey,
          timestamps,
          preferredFrame: timestamps.length - 1,
          isCurrent,
          createLayer: (index, onFrameStateChange) => this._createStationFrameLayer(product, frames[index], onFrameStateChange),
        });
        if (result.status === 'cancelled') return false;
        // Only a fresh decoded frame may (re)establish station mode.
        if (result.status === 'ready' && Date.now() - Date.parse(timestamps[result.index]) <= STATION_STALE_MS) {
          let display = getLayerFrameState(result.batch.layers[preferred]) === FRAME_READY ? preferred : result.index;
          // A one-shot sequence plays every frame once from the start, so it
          // waits (within the frame deadline) for the older frames as well,
          // even when the newest one decoded first.
          if (this._playOnce) {
            const settled = await this._settleFrameSet(result.batch, preferred, isCurrent);
            if (settled === null) return false;
            display = settled;
          }
          this._stationProblem = null;
          this._commitRadarFrames(result.batch, display);
          this._resumeFrame = null;
          return true;
        }
        if (result.status === 'ready') this._removeRadarLayers(result.batch.layers);
      } catch (error) {
        if (!current()) return false;
        console.warn(`BOM Radar Card: ${product.id} station imagery failed to load`, error);
      }
      this._stationProblem = 'unavailable';
      this._stationFresh = false;
    }

    // Station imagery is not usable. Keep its last frame on screen while the
    // national mosaic is prepared; return to the station only after a fresh
    // station frame decodes.
    if (this._committedSource === 'station') {
      await this._refreshData();
      if (current() && this._committedSource === 'station') this._markRadarUpdateFailed();
    }
    if (current()) this._syncRadarStatus();
    return false;
  }

  // Wait until every frame of a prepared set has loaded or failed (bounded by
  // the frame deadline). Returns the frame to show, or null if superseded.
  async _settleFrameSet(batch, preferredIndex, isCurrent) {
    const states = () => batch.layers.map(getLayerFrameState);
    if (!states().includes(FRAME_PENDING)) return findNearestReadyFrame(states(), preferredIndex);
    batch.waiter = createFrameCommitWaiter({ preferredIndex, getStates: states, waitForAll: true });
    this._pendingRadarBatches.add(batch);
    batch.waiter.evaluate();
    const outcome = await batch.waiter.promise;
    this._pendingRadarBatches.delete(batch);
    if (outcome.status !== 'ready' || !isCurrent()) {
      this._removeRadarLayers(batch.layers);
      return null;
    }
    return outcome.index;
  }

  _cancelPendingRadarFrames(kind = null) {
    for (const batch of [...this._pendingRadarBatches]) {
      if (kind && batch.kind !== kind) continue;
      batch.waiter?.cancel();
      this._pendingRadarBatches.delete(batch);
    }
  }

  _getFrameStates() {
    return this._radarLayers.map(getLayerFrameState);
  }

  _mapHasVisibleArea() {
    const size = this._map?.getSize?.();
    return !size || (size.x > 0 && size.y > 0);
  }

  _handleCommittedFrameStateChange(layer) {
    if (this._radarLayers.includes(layer)) this._queueCommittedFrameSync();
  }

  // The visible tiles change with every pan or zoom, even when Leaflet only
  // reuses tiles it retained and reports no tile events. Each tile layer
  // updates in its own `moveend` handler, so evaluate once they all have.
  _handleRadarViewChange() {
    Promise.resolve().then(() => {
      for (const batch of this._pendingRadarBatches) batch.waiter?.evaluate();
      this._queueCommittedFrameSync();
    });
  }

  _queueCommittedFrameSync() {
    if (this._radarFrameSyncQueued) return;
    // Leaflet reports every tile; coalesce them into one UI update.
    this._radarFrameSyncQueued = true;
    Promise.resolve().then(() => {
      this._radarFrameSyncQueued = false;
      this._syncCommittedFrameStates();
    });
  }

  _syncCommittedFrameStates() {
    if (!this._map || !this._radarLayers.length) return;
    const states = this._getFrameStates();
    // A displayed frame that can no longer cover the view (for example after a
    // pan into tiles that failed) gives way to the nearest usable frame, so
    // the time label always describes imagery that is actually on screen.
    if (states[this._currentFrame] === FRAME_FAILED) {
      const fallback = findNearestReadyFrame(states, this._currentFrame);
      if (fallback >= 0) this._showFrame(fallback);
    }
    this._updateTimeline();
    this._syncRadarStatus();
  }

  _markRadarUpdateFailed() {
    this._radarUpdateFailed = true;
    this._syncRadarStatus();
  }

  _getDisplayedLayerConfig() {
    if (this._committedSource === 'station') return STATION_DISPLAY_CONFIG;
    return getBomLayerConfig(this._getDisplayedRadarLayerKey()) || BOM_LAYERS.reflectivity;
  }

  _isDisplayingObservations() {
    const layerConfig = this._getDisplayedLayerConfig();
    return (layerConfig.timeMode || 'past') === 'past' && (layerConfig.fallbackStepMinutes || 5) < 1440;
  }

  _getRadarStatus() {
    if (!this._radarLayers.length) return this._radarLoadAttempted && this._radarUpdateFailed ? 'unavailable' : 'loading';
    const states = this._getFrameStates();
    if (states.every((state) => state === FRAME_FAILED)) return 'unavailable';
    if (this._radarUpdateFailed) return 'stale';
    if (this._committedSource !== 'station' &&
      ((this._getStationProduct() && this._stationProblem) || this._config.station_product_unsupported)) return 'fallback';
    // A refresh can commit while its newest observation failed (for example
    // when older frames are still cached offline); the data is then not current.
    return this._isDisplayingObservations() && states.at(-1) === FRAME_FAILED ? 'stale' : 'ready';
  }

  _getRadarDataAgeMs() {
    // Observations age from their newest usable frame; forecasts from their last load.
    let reference = this._radarCommittedAt;
    if (this._isDisplayingObservations()) {
      const newestReady = this._getFrameStates().lastIndexOf(FRAME_READY);
      reference = Date.parse(this._timestamps[newestReady >= 0 ? newestReady : this._timestamps.length - 1]);
    }
    return Number.isFinite(reference) ? Date.now() - reference : null;
  }

  _syncRadarStatus() {
    const content = this.shadowRoot.querySelector('.card-content');
    if (!content) return;
    const status = this._getRadarStatus();
    let element = content.querySelector('.radar-status');
    content.classList.toggle('has-stale-radar', status === 'stale');
    if (status === 'ready' || status === 'loading') {
      element?.remove();
      return;
    }
    if (!element) {
      element = document.createElement('div');
      element.className = 'radar-status';
      element.setAttribute('role', 'status');
      content.appendChild(element);
    }
    element.dataset.state = status;
    if (status === 'unavailable') {
      element.textContent = 'BOM imagery unavailable · retrying';
      element.title = 'No usable BOM imagery has loaded for this view. The card retries with each refresh.';
      return;
    }
    if (status === 'fallback') {
      const [text, title] = this._describeStationFallback();
      element.textContent = `${text} · national mosaic`;
      element.title = `${title} Showing BOM's national radar mosaic.`;
      return;
    }
    const age = this._getRadarDataAgeMs();
    element.textContent = age === null ? 'Not updated'
      : this._isDisplayingObservations() ? `Not updated · ${formatDataAge(age)} old` : `Not updated for ${formatDataAge(age)}`;
    element.title = 'The latest refresh did not load. Showing the last complete imagery; the card retries with each refresh.';
  }

  _describeStationFallback() {
    const unsupported = this._config.station_product_unsupported;
    if (unsupported) return [`${describeStationProductValue(unsupported)} not offered`, describeUnsupportedStationProduct(unsupported)];
    const { label } = this._getStationProduct();
    switch (this._stationProblem) {
      case 'missing':
        return ['Station integration not found',
          `${label} station imagery needs the BOM Radar Station integration on this Home Assistant server.`];
      case 'outdated':
        return ['Update station integration',
          `The BOM Radar Station integration on this server does not offer ${label}. Update it to show this station.`];
      case 'unsupported':
        return [`${label} not offered`, `The BOM Radar Station integration does not offer ${label}.`];
      case 'loading':
        return [`Loading ${label}`, `The BOM Radar Station integration is fetching ${label} for the first time.`];
      case 'pending':
        return [`Waiting for ${label}`, `${label} classic radar is taking longer than usual to load. The card switches to it once a fresh frame loads.`];
      default:
        return [`${label} unavailable`, `${label} classic radar is not current. The card returns to it once a fresh frame loads.`];
    }
  }

  _shouldRebuildRadarOnZoom(previousZoom, nextZoom) {
    const previous = Math.round(previousZoom ?? nextZoom ?? this._config.zoom_level);
    const next = Math.round(nextZoom ?? previous);

    return previous !== next && (previous > MAX_BOM_NATIVE_ZOOM || next > MAX_BOM_NATIVE_ZOOM);
  }

  // Re-create the displayed product's frames for a zoom level crossing. The
  // rebuild never supersedes a pending product switch or refresh: it commits
  // only if the visible frames are still the ones it started from.
  async _rebuildRadarLayers() {
    if (!this._L || !this._map || !this._timestamps.length || this._committedSource === 'station') return;
    const initToken = this._initToken;
    const rebuildToken = ++this._radarRebuildToken;
    const sourceLayers = this._radarLayers;
    const layerKey = this._getDisplayedRadarLayerKey();
    const layerConfig = getBomLayerConfig(layerKey) || BOM_LAYERS.reflectivity;
    const isCurrent = () => (
      this._isCurrentInit(initToken) &&
      this._map &&
      this._radarRebuildToken === rebuildToken &&
      this._radarLayers === sourceLayers
    );
    try {
      const result = await this._prepareRadarFrames(
        this._L, layerConfig, this._timestamps, this._currentFrame, layerKey, isCurrent, 'rebuild',
      );
      if (result.status === 'ready') {
        // Playback or a frame selection may have moved on while the rebuilt
        // frames loaded. They share the committed timestamps, so keep the
        // displayed frame, or the nearest one the rebuild can already show.
        const nearest = findNearestReadyFrame(result.batch.layers.map(getLayerFrameState), this._currentFrame);
        this._commitRadarFrames(result.batch, nearest >= 0 ? nearest : result.index);
      }
    } catch (error) {
      console.warn('BOM Radar Card: Failed to rebuild radar frames after zoom', error);
    }
  }

  async _refreshData({ throwOnError = false } = {}) {
    if (!this._L || !this._map) return;
    const refreshToken = this._initToken;
    const radarLoadToken = ++this._radarLoadToken;
    const refreshLayer = this._getMosaicLayerKey();
    const isCurrent = () => (
      this._isCurrentInit(refreshToken) &&
      this._radarLoadToken === radarLoadToken &&
      this._map &&
      this._getMosaicLayerKey() === refreshLayer
    );

    // The committed frames keep playing while the replacement is prepared.
    try {
      await this._loadRadarData(this._L, refreshToken, radarLoadToken);
    } catch (err) {
      if (throwOnError) throw err;
      // A timed refresh during a product switch loads the new selection and
      // supersedes the switch's own load, so it settles the switch: a target
      // that cannot load returns the selection to the product on screen.
      // A station card's refresh loads its observed fallback product, which
      // is the product on screen, so its saved layer is never rolled back.
      const committedLayer = this._committedRadarLayerKey;
      if (isCurrent() && hasOwnKey(BOM_LAYERS, committedLayer) && committedLayer !== refreshLayer) {
        this._rollBackLayerSelection(committedLayer);
        console.warn(`BOM Radar Card: Failed to switch to layer "${refreshLayer}"`, err);
      } else {
        console.warn('BOM Radar Card: Refresh failed', err);
      }
    } finally {
      if (this._playing && isCurrent() && this._timestamps.length) {
        this._startAnimation();
      }
    }
  }

  _setupControls() {
    this._controlsReady = true;
    const playBtn = this.shadowRoot.getElementById('play-btn');
    if (playBtn) {
      playBtn.addEventListener('click', () => {
        this._playOnce = false;
        this._playing = !this._playing;
        this._syncPlaybackButton();
        if (this._playing) {
          this._startAnimation();
        } else {
          this._stopAnimation();
        }
      });
    }
    this._syncPlaybackButton();
    this._buildTimeline();
  }

  _syncPlaybackButton() {
    const playBtn = this.shadowRoot.getElementById('play-btn');
    if (!playBtn) return;
    playBtn.innerHTML = this._playing ? ICON_PAUSE : ICON_PLAY;
    playBtn.setAttribute('aria-label', this._playing ? 'Pause animation' : 'Play animation');
  }

  _getPlaybackFrame() {
    if (!this._timestamps.length) return null;
    return {
      layer: this._committedRadarLayerKey,
      timestamp: this._timestamps[this._currentFrame],
      index: this._currentFrame,
    };
  }

  _buildTimeline() {
    const timeline = this.shadowRoot.getElementById('timeline');
    if (!timeline) return;

    timeline.innerHTML = '';
    for (let i = 0; i < this._timestamps.length; i++) {
      const dot = document.createElement('button');
      dot.type = 'button';
      // Buttons activate on click, Enter and Space alike. A frame that is still
      // loading or failed is not selectable and leaves playback untouched.
      dot.addEventListener('click', () => {
        if (getLayerFrameState(this._radarLayers[i]) !== FRAME_READY) return;
        this._stopAnimation();
        this._showFrame(i);
        this._playing = false;
        this._playOnce = false;
        this._syncPlaybackButton();
      });
      timeline.appendChild(dot);
    }
    this._updateTimeline();
  }

  _showFrame(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this._radarLayers.length || !this._timestamps[index]) {
      return;
    }
    // Only a frame that covers the view can be shown; a loading frame would
    // read as clear weather and its time label would describe missing imagery.
    if (getLayerFrameState(this._radarLayers[index]) !== FRAME_READY) return;

    for (let i = 0; i < this._radarLayers.length; i++) {
      this._radarLayers[i].setOpacity(i === index ? this._config.radar_opacity : 0);
    }
    this._currentFrame = index;
    this._updateTimeline();
    this._updateTimeLabel();
  }

  _updateTimeline() {
    const timeline = this.shadowRoot.getElementById('timeline');
    if (!timeline) return;
    const layerConfig = this._getDisplayedLayerConfig();
    const preferences = getTimePreferences(this._hass);
    const states = this._getFrameStates();
    // Rebuilt timelines may briefly hold a different count of dots; only
    // dots backed by a committed frame are described.
    Array.from(timeline.children).forEach((dot, i) => {
      if (!this._timestamps[i]) return;
      const unavailable = states[i] === FRAME_FAILED;
      const pending = states[i] === FRAME_PENDING;
      const time = formatLayerTimestamp(layerConfig, this._timestamps[i], preferences);
      // This runs on every animation frame. Writing only what changed keeps a
      // playing card from restyling its whole timeline several times a second.
      setIfChanged(dot, 'className', 'frame-dot' +
        (i === this._currentFrame ? ' active' : i < this._currentFrame ? ' past' : '') +
        (unavailable ? ' unavailable' : pending ? ' pending' : ''));
      setAttributeIfChanged(dot, 'aria-pressed', String(i === this._currentFrame));
      // aria-disabled rather than `disabled` keeps a focused dot focused while
      // its frame loads, so keyboard users do not lose their place.
      setAttributeIfChanged(dot, 'aria-disabled', String(unavailable || pending));
      setAttributeIfChanged(dot, 'aria-label',
        unavailable ? `${time} unavailable` : pending ? `${time} loading` : `Show ${time}`);
    });
  }

  _updateTimeLabel() {
    const label = this.shadowRoot.getElementById('time-label');
    if (!label || !this._timestamps[this._currentFrame]) return;

    setIfChanged(label, 'textContent', formatLayerTimestamp(
      this._getDisplayedLayerConfig(), this._timestamps[this._currentFrame], getTimePreferences(this._hass),
    ));
    // Keep a visible data age current while it is shown.
    if (this.shadowRoot.querySelector('.radar-status')) this._syncRadarStatus();
  }

  _startAnimation() {
    if (!this._playing || !this._timestamps.length || !this._radarLayers.length) return;
    if (this._isPageHidden()) {
      this._stopAnimation();
      return;
    }

    this._stopAnimation();
    // Frames that are still loading are skipped; failed frames never play.
    // A one-shot pass ends on the last frame it can still show.
    const finishOnce = () => {
      if (!this._playOnce || hasPlayableFrameAfter(this._getFrameStates(), this._currentFrame)) return false;
      this._playing = false;
      this._playOnce = false;
      this._animationTimer = null;
      this._syncPlaybackButton();
      return true;
    };
    if (finishOnce()) return;
    const advance = () => {
      const states = this._getFrameStates();
      const nextFrame = findNextPlayableFrame(states, this._currentFrame, { wrap: !this._playOnce });
      if (nextFrame < 0) {
        if (finishOnce()) return;
        this._animationTimer = setTimeout(advance, this._config.frame_delay);
        return;
      }
      const delay = nextFrame === states.lastIndexOf(FRAME_READY)
        ? this._config.restart_delay : this._config.frame_delay;

      this._showFrame(nextFrame);
      if (finishOnce()) return;
      this._animationTimer = setTimeout(advance, delay);
    };

    this._animationTimer = setTimeout(advance, this._config.frame_delay);
  }

  _stopAnimation() {
    if (this._animationTimer) {
      clearTimeout(this._animationTimer);
      this._animationTimer = null;
    }
  }

  _cleanupMap() {
    this._resumeFrame = this._getPlaybackFrame() || this._resumeFrame;
    this._autoHideControls?.destroy();
    this._autoHideControls = null;
    this._radarLoadToken += 1;
    this._radarRebuildToken += 1;
    this._cancelPendingRadarFrames();
    this._stopAnimation();
    this._closeLayerSwitcher();
    this._layerSwitcher?.panel.remove();
    this._closeLegendPanel();
    this._legendControl?.panel.remove();
    this._legendControl = null;
    if (this._legendKeydownHandler) {
      this.shadowRoot.removeEventListener('keydown', this._legendKeydownHandler);
      this._legendKeydownHandler = null;
    }
    if (this._updateTimer) {
      clearInterval(this._updateTimer);
      this._updateTimer = null;
    }
    if (this._pageVisibilityHandler) {
      this.ownerDocument?.removeEventListener?.('visibilitychange', this._pageVisibilityHandler);
      this._pageVisibilityHandler = null;
    }
    this._lastRefreshAt = null;
    if (this._stationTimer) {
      clearInterval(this._stationTimer);
      this._stationTimer = null;
    }
    if (this._stationRetryTimer) {
      clearTimeout(this._stationRetryTimer);
      this._stationRetryTimer = null;
    }
    // Release station images (object URLs) along with their elements.
    this._radarLayers.forEach((layer) => layer?.dispose?.());
    this._disposeStationScene();
    this._stationFresh = false;
    this._stationProblem = null;
    this._stationRefreshInFlight = null;
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    if (this._visibilityObserver) {
      this._visibilityObserver.disconnect();
      this._visibilityObserver = null;
    }
    if (this._windowResizeHandler) {
      window.removeEventListener('resize', this._windowResizeHandler);
      window.visualViewport?.removeEventListener('resize', this._windowResizeHandler);
      this._windowResizeHandler = null;
    }
    if (this._windowScrollHandler) {
      window.removeEventListener('scroll', this._windowScrollHandler, true);
      window.visualViewport?.removeEventListener('scroll', this._windowScrollHandler);
      this._windowScrollHandler = null;
    }
    if (this._panelPointerHandler) {
      window.removeEventListener('pointerdown', this._panelPointerHandler);
      this._panelPointerHandler = null;
    }
    if (this._lightning) {
      this._lightning.destroy();
      this._lightning = null;
    }
    if (this._map) {
      this._map.remove();
      this._map = null;
    }
    this._layerSwitcher = null;
    this._bomReferenceLayers = [];
    this._radarCoverageLayer = null;
    this._radarRangeLayer = null;
    this._labelLayer = null;
    this._radarLayers = [];
    this._committedRadarLayerKey = null;
    this._timestamps = [];
    this._currentFrame = 0;
    this._radarLoadAttempted = false;
    this._radarUpdateFailed = false;
    this._radarCommittedAt = null;
    this._controlsReady = false;
    this._committedSource = null;
  }

  disconnectedCallback() {
    this._stopThemeObserver?.();
    this._stopThemeObserver = null;
    this._initToken += 1;
    this._clearInitRetry();
    this._cleanupMap();
    this._initialized = false;
  }
}


// Visual config editor
class BomRadarCardEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._openSections = new Set(['map']);
    loadUiFont();
  }

  connectedCallback() {
    this._stopObservingTheme?.();
    this._stopObservingTheme = observeUiTheme(this, () => this._hass);
  }

  disconnectedCallback() {
    this._stopObservingTheme?.();
    this._stopObservingTheme = null;
    clearTimeout(this._stationStatusRetry);
    this._stationStatusRetry = null;
  }

  set hass(hass) {
    const wasLoaded = this._blitzLoaded;
    const hadStationIntegration = this._stationIntegrationLoaded;
    this._hass = hass;
    syncUiTheme(this, hass);
    this._blitzLoaded = isBlitzortungLoaded(hass);
    this._stationIntegrationLoaded = hass?.config?.components?.includes('bom_radar_station') === true;
    if (this._config && (this._blitzLoaded !== wasLoaded || this._stationIntegrationLoaded !== hadStationIntegration)) {
      if (this._stationPickerOpen) this._renderPending = true;
      else this._render();
    }
  }

  setConfig(config) {
    this._config = { ...config };
    this._render();
  }

  _render() {
    const cfg = this._config;
    syncUiTheme(this, this._hass);
    const focusedId = this.shadowRoot.activeElement?.id;
    const layersScrollTop = this.shadowRoot.querySelector('.layer-list')?.scrollTop || 0;
    this.shadowRoot.querySelectorAll('details[data-section]').forEach(section => {
      const name = section.getAttribute('data-section');
      if (section.open) this._openSections.add(name);
      else this._openSections.delete(name);
    });
    const basemapProvider = getBasemapProvider(cfg);
    const basemapStyle = getConfiguredBasemapStyle(cfg, basemapProvider);
    const basemapApiKey = basemapProvider === 'carto'
      ? cfg.carto_api_key
      : basemapProvider === 'bom' ? '' : cfg.basemap_api_key;
    const enabledLayerKeys = getEnabledLayerKeys(cfg);
    const groupedLayers = getGroupedLayerEntries(enabledLayerKeys);
    const bomReferenceLayerKeys = getBomReferenceLayerKeys(cfg);
    const activeEditorLayer = enabledLayerKeys.includes(cfg.layer) ? cfg.layer : enabledLayerKeys[0] || 'reflectivity';
    const layerOptionLabel = layer => `${layer.name}${layer.unit && !['icon', 'level'].includes(layer.unit) ? ` (${layer.unit === 'deg' ? '°' : layer.unit})` : ''}`;
    const rainfallForecastSelected = activeEditorLayer.startsWith('forecast_rain_');
    const radarCoverageAvailable = supportsRadarCoverageLayer(activeEditorLayer);
    const blitzLoaded = isBlitzortungLoaded(this._hass);
    // A station card plays BOM's longer station history.
    const stationFrames = Boolean(getStationProduct(cfg.station_product));
    const stationIntegration = isStationIntegrationLoaded(this._hass);
    const frameCount = clampInteger(cfg.frame_count, MAX_MOSAIC_FRAMES, 1, MAX_MOSAIC_FRAMES);
    // A classic radar card left blank plays as much as its source has.
    const stationFrameCount = isBlankConfigValue(cfg.frame_count) ? ''
      : clampInteger(cfg.frame_count, DEFAULT_STATION_FRAMES, 1, MAX_STATION_FRAMES);
    const additionalBomReferenceLayers = Object.entries(BOM_REFERENCE_OVERLAY_STYLES)
      .filter(([key]) => !['state_borders', 'towns_and_cities'].includes(key));
    this.shadowRoot.innerHTML = `
      <style>
        ${UI_THEME_CSS}
        :host {
          --editor-text:var(--bom-text);
          --editor-muted:var(--bom-muted);
          --editor-border:var(--bom-border);
          --editor-field:var(--input-fill-color,var(--bom-hover));
          --editor-switch-off:#78838f;
          --editor-switch-on-thumb:#fff;
          --editor-accent:var(--primary-color,#1976d2);
          --editor-link:var(--primary-color,#1565c0);
          display:block; min-width:0; color:var(--editor-text);
          font-family:var(--bom-font-family);
          font-size:14px; line-height:1.5; -webkit-font-smoothing:antialiased;
          container-type:inline-size;
        }
        :host([data-theme="dark"]) {
          --editor-accent:var(--primary-color,#64b5f6);
          --editor-link:var(--primary-color,#90caf9);
          --editor-switch-on-thumb:var(--bom-surface);
        }
        *,*::before,*::after { box-sizing:border-box; }
        .editor { padding:8px 0; }
        .section { min-width:0; padding:18px 4px; border-bottom:1px solid var(--editor-border); }
        .section:first-child { padding-top:0; }
        .section:last-child { border-bottom:0; }
        .section-title { margin:0 0 12px; font-size:16px; font-weight:600; line-height:1.4; letter-spacing:-.02em; }
        details.section { padding:0 4px; }
        summary { display:flex; align-items:center; gap:16px; min-height:64px; padding:14px 0; cursor:pointer; list-style:none; }
        summary::-webkit-details-marker { display:none; }
        summary::after { content:''; width:7px; height:7px; flex:none; margin:0 4px 0 auto; border-right:1.5px solid var(--editor-muted); border-bottom:1.5px solid var(--editor-muted); transform:rotate(45deg); }
        details[open]>summary::after { transform:rotate(225deg); }
        summary .section-title { display:block; margin:0; font-size:15px; }
        .section-description { display:block; margin-top:3px; color:var(--editor-muted); font-size:12px; font-weight:400; line-height:1.4; }
        .section-content { padding:2px 0 20px; }
        .map-details { margin:0 0 16px; }
        .map-details>summary { min-height:44px; padding:8px 0; font-size:13px; font-weight:500; }
        .row { margin-bottom:16px; min-width:0; }
        .row:last-child { margin-bottom:0; }
        .row[hidden] { display:none; }
        .row-inline { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; }
        label,.field-label { display:block; margin:0 0 6px; color:var(--editor-text); font-size:13px; font-weight:500; }
        select,input[type="number"],input[type="password"],input[type="text"] { width:100%; min-width:0; min-height:44px; padding:10px 12px; border:1px solid var(--editor-border); border-radius:8px; background:var(--editor-field); color:var(--editor-text); font:inherit; font-size:14px; }
        select { padding-right:28px; text-overflow:ellipsis; }
        input[type="number"] { font-variant-numeric:tabular-nums; }
        input::placeholder { color:var(--editor-muted); opacity:1; }
        input:disabled { opacity:.6; }
        input[type="color"] { width:100%; height:44px; padding:5px; border:1px solid var(--editor-border); border-radius:8px; background:var(--editor-field); cursor:pointer; }
        select:focus-visible,input:focus-visible,summary:focus-visible,a:focus-visible { outline:2px solid var(--editor-accent); outline-offset:3px; }
        .radar-view { min-width:0; margin:0 0 16px; padding:0; border:0; }
        .radar-view legend { padding:0; }
        .segmented { display:grid; grid-template-columns:1fr 1fr; gap:4px; padding:3px; border:1px solid var(--editor-border); border-radius:10px; background:var(--editor-field); }
        .segment { position:relative; display:flex; align-items:center; justify-content:center; min-height:40px; margin:0; padding:6px 10px; border-radius:7px; color:var(--editor-muted); font-size:14px; font-weight:500; text-align:center; cursor:pointer; }
        .segment input { position:absolute; inset:0; width:100%; height:100%; margin:0; opacity:0; cursor:pointer; }
        .segment:has(input:checked) { background:var(--bom-surface); color:var(--editor-text); box-shadow:0 1px 3px #0003; }
        .segment:has(input:focus-visible) { outline:2px solid var(--editor-accent); outline-offset:2px; }
        .station-row { display:grid; grid-template-columns:minmax(0,1fr); gap:12px; }
        .station-row.has-range { grid-template-columns:minmax(0,1fr) 8.5rem; }
        .station-row .row { margin-bottom:0; }
        .combobox { position:relative; }
        .combobox input { padding-right:32px; text-overflow:ellipsis; }
        .combobox::after { content:''; position:absolute; right:14px; top:50%; width:6px; height:6px; margin-top:-5px; border-right:1.5px solid var(--editor-muted); border-bottom:1.5px solid var(--editor-muted); transform:rotate(45deg); pointer-events:none; }
        .station-options { position:absolute; z-index:5; left:0; right:0; top:calc(100% + 4px); max-height:min(320px,55vh); overflow:auto; overscroll-behavior:contain; padding:4px; border:1px solid var(--editor-border); border-radius:8px; background:var(--bom-surface); box-shadow:0 8px 24px #0003; }
        .station-options[hidden] { display:none; }
        .station-option { display:flex; align-items:center; justify-content:space-between; gap:12px; min-height:40px; padding:8px 10px; border-radius:6px; cursor:pointer; }
        .station-option.is-active { background:var(--bom-hover); }
        .station-option[aria-selected="true"] .option-name { font-weight:600; }
        .option-name { min-width:0; overflow-wrap:anywhere; }
        .option-meta { flex:none; color:var(--editor-muted); font-size:12px; white-space:nowrap; }
        .station-empty { padding:10px; color:var(--editor-muted); font-size:13px; }
        .toggle-row { position:relative; display:flex; align-items:center; justify-content:space-between; min-height:44px; gap:20px; margin:0; padding:8px 0; cursor:pointer; font-weight:400; }
        .toggle-label { min-width:0; color:var(--editor-text); font-size:14px; line-height:1.45; }
        .toggle { position:relative; display:block; width:40px; height:24px; flex:none; }
        .toggle input { position:absolute; z-index:1; inset:-10px -2px; width:44px; height:44px; margin:0; opacity:0; cursor:pointer; }
        .toggle-slider { position:absolute; inset:0; background:var(--editor-switch-off); border-radius:12px; }
        .toggle-slider::before { position:absolute; content:''; height:18px; width:18px; left:3px; top:3px; background:#fff; border-radius:50%; box-shadow:0 1px 2px #0003; }
        .toggle input:focus-visible+.toggle-slider { outline:2px solid var(--editor-accent); outline-offset:3px; }
        .toggle input:checked+.toggle-slider { background:var(--editor-accent); }
        .toggle input:checked+.toggle-slider::before { transform:translateX(16px); background:var(--editor-switch-on-thumb); }
        .help-text { margin:6px 0 12px; color:var(--editor-muted); font-size:12px; line-height:1.55; overflow-wrap:anywhere; }
        .help-text:last-child { margin-bottom:0; }
        .editor-warning { padding:8px 10px; border-left:3px solid var(--warning-color, #e59b0c); border-radius:4px; background:color-mix(in srgb, var(--warning-color, #e59b0c) 10%, transparent); color:var(--editor-text); }
        .help-text a { color:var(--editor-link); text-underline-offset:2px; }
        .layer-list { max-height:360px; overflow:auto; overscroll-behavior:contain; scrollbar-gutter:stable; padding:2px 8px 2px 4px; border:1px solid var(--editor-border); border-radius:8px; }
        .layer-group-title { margin:16px 0 4px; padding:0 0 5px; border-bottom:1px solid var(--editor-border); color:var(--editor-muted); font-size:12px; font-weight:600; line-height:1.5; }
        .layer-group-title:first-child { margin-top:8px; }
        @container (max-width:340px) {
          .row-inline { grid-template-columns:1fr; gap:0; }
          select,input[type="number"],input[type="password"],input[type="text"] { font-size:16px; }
        }
      </style>
      <div class="editor">
        <div class="section">
          <h2 class="section-title">Weather layer</h2>
          <div class="row">
            <label for="layer">Default layer</label>
            <select id="layer" ${rainfallForecastSelected ? 'aria-describedby="forecast-rain-help"' : ''}>
              ${groupedLayers.map(({ groupName, entries }) => {
                const options = entries.map(([key, val]) =>
                  `<option value="${key}" ${activeEditorLayer === key ? 'selected' : ''}>${layerOptionLabel(val)}</option>`
                ).join('');
                return `<optgroup label="${groupName}">${options}</optgroup>`;
              }).join('')}
            </select>
            ${rainfallForecastSelected ? '<div class="help-text" id="forecast-rain-help">Forecast rainfall amounts marked 50%, 25% or 10% show the chance of exceeding that amount. Chance of rain layers show whether rain is likely.</div>' : ''}
          </div>
          <div class="row-inline">
            <div class="row">
              <label for="radar_opacity">Weather opacity (%)</label>
              <input type="number" id="radar_opacity" min="10" max="100" step="5" value="${escapeHtml(Number(((cfg.radar_opacity || 0.7) * 100).toFixed(6)))}">
            </div>
            <div class="row">
              <label for="chrome_opacity">Controls opacity (%)</label>
              <input type="number" id="chrome_opacity" min="20" max="100" step="5" aria-describedby="controls-opacity-help" value="${escapeHtml(Number(((cfg.chrome_opacity ?? 1) * 100).toFixed(6)))}">
            </div>
          </div>
          <div class="help-text" id="controls-opacity-help">Open panels stay solid for readability.</div>
        </div>
        <details class="section" data-section="map" ${this._openSections.has('map') ? 'open' : ''}>
          <summary><span><span class="section-title">Map</span><span class="section-description">Radar view, background, size and starting view</span></span></summary>
          <div class="section-content">
          ${this._renderRadarSource(cfg)}
          <div class="row-inline">
            <div class="row">
              <label for="basemap_provider">Map provider</label>
              <select id="basemap_provider">
                ${Object.entries(BASEMAP_PROVIDER_NAMES).map(([key, label]) =>
                  `<option value="${key}" ${basemapProvider === key ? 'selected' : ''}>${label}</option>`
                ).join('')}
              </select>
            </div>
            <div class="row">
              <label for="basemap_style">Map style</label>
              <select id="basemap_style">
                ${getBasemapStyleOptions(basemapProvider).map((style) =>
                  `<option value="${style.value}" ${basemapStyle === style.value ? 'selected' : ''}>${style.label}</option>`
                ).join('')}
              </select>
            </div>
          </div>
          <div class="row" ${basemapProvider === 'bom' ? 'hidden' : ''}>
            <label for="basemap_api_key">${BASEMAP_PROVIDER_NAMES[basemapProvider]} API key</label>
            <input type="password" id="basemap_api_key" value="${escapeHtml(basemapApiKey || '')}" autocomplete="off" aria-describedby="provider-key-help" ${basemapProvider === 'bom' ? 'disabled' : ''}>
            <div class="help-text" id="provider-key-help">Use a key from your selected provider. Changing providers clears the saved key. <a href="https://github.com/AshtonAU/bom-radar-card#getting-basemap-provider-keys" target="_blank" rel="noreferrer">How to get a key</a>.</div>
          </div>
          <details class="map-details" data-section="references" ${this._openSections.has('references') ? 'open' : ''}>
            <summary id="reference-overlays-title">Boundaries and landmarks</summary>
            <div role="group" aria-labelledby="reference-overlays-title">
              ${this._toggle('show_bom_boundaries', 'State borders', bomReferenceLayerKeys.includes('state_borders'))}
              ${this._toggle('show_place_names', 'Town and city names', bomReferenceLayerKeys.includes('towns_and_cities'))}
              ${additionalBomReferenceLayers.map(([key, layer]) =>
                this._toggle(`bom_reference_layer__${key}`, layer.name, bomReferenceLayerKeys.includes(key))
              ).join('')}
            </div>
            <div class="help-text">Add boundaries and landmarks above the weather layer.</div>
          </details>
          <div class="row-inline">
            <div class="row">
              <label for="zoom_level">Starting zoom (3–${cfg.allow_overzoom === true ? MAX_OVERZOOM_DISPLAY_ZOOM : MAX_DISPLAY_ZOOM})</label>
              <input type="number" id="zoom_level" min="3" max="${cfg.allow_overzoom === true ? MAX_OVERZOOM_DISPLAY_ZOOM : MAX_DISPLAY_ZOOM}" value="${escapeHtml(cfg.zoom_level || 7)}">
            </div>
            <div class="row">
              <label for="map_height">Card height (px)</label>
              <input type="number" id="map_height" min="150" max="800" value="${escapeHtml(cfg.map_height || 300)}">
            </div>
          </div>
          ${this._toggle('allow_overzoom', 'Closer zoom · experimental', cfg.allow_overzoom === true, 'overzoom-help')}
          <div class="help-text" id="overzoom-help">Allow zoom levels up to 10. This enlarges the map without adding weather detail.</div>
          ${this._toggle('lock_map', 'Lock map position', cfg.lock_map === true, 'lock-map-help')}
          <div class="help-text" id="lock-map-help">Keep the map at its starting centre and let swipes scroll the dashboard. Map gestures are disabled; zoom buttons still work.</div>
          </div>
        </details>

        <details class="section" data-section="playback" ${this._openSections.has('playback') ? 'open' : ''}>
          <summary><span><span class="section-title">Playback</span><span class="section-description">Startup, animation speed and frame count</span></span></summary>
          <div class="section-content">
          <div class="row">
            <label for="startup_playback">When the card opens</label>
            <select id="startup_playback" aria-describedby="startup-playback-help">
              ${STARTUP_PLAYBACK_OPTIONS.map(([value, label]) =>
                `<option value="${value}" ${normalizeStartupPlayback(cfg.startup_playback) === value ? 'selected' : ''}>${label}</option>`
              ).join('')}
            </select>
            <div class="help-text" id="startup-playback-help">Play once pauses on the final frame. Start paused shows the latest observation or first forecast frame. Data still refreshes while paused; pressing Play starts continuous playback.</div>
          </div>
          <div class="row">
            <label for="frame_count">Frames per loop</label>
            ${stationFrames ? `<input type="number" id="frame_count" min="1" max="${MAX_STATION_FRAMES}" aria-describedby="frame-count-help" placeholder="${stationIntegration ? DEFAULT_STATION_FRAMES : DIRECT_STATION_MAX_FRAMES}" value="${escapeHtml(stationFrameCount)}">
            <div class="help-text" id="frame-count-help">${stationIntegration
              ? `Classic radar plays up to ${MAX_STATION_FRAMES} frames, about two hours. Left blank it plays ${DEFAULT_STATION_FRAMES}, about 90 minutes, which BOM always has.`
              : `BOM&apos;s classic radar pages hold ${DIRECT_STATION_MAX_FRAMES} frames, 45 minutes. With the BOM Radar Station integration, classic radar plays up to ${MAX_STATION_FRAMES}.`}</div>`
              : `<input type="number" id="frame_count" min="1" max="${MAX_MOSAIC_FRAMES}" value="${escapeHtml(frameCount)}">`}
          </div>
          <div class="row">
            <label for="forecast_step_hours">Forecast frames</label>
            <select id="forecast_step_hours" aria-describedby="forecast-step-help">
              ${FORECAST_STEP_OPTIONS.map(([value, label]) =>
                `<option value="${value}" ${normalizeForecastStepHours(cfg.forecast_step_hours) === value ? 'selected' : ''}>${label}</option>`
              ).join('')}
            </select>
            <div class="help-text" id="forecast-step-help">${describeForecastSpan(
              getBomLayerConfig(activeEditorLayer), frameCount, normalizeForecastStepHours(cfg.forecast_step_hours),
            )}</div>
          </div>
          <div class="row-inline">
            <div class="row">
              <label for="frame_delay">Time per frame (ms)</label>
              <input type="number" id="frame_delay" min="100" max="2000" step="50" value="${escapeHtml(cfg.frame_delay || 500)}">
            </div>
            <div class="row">
              <label for="restart_delay">Pause between loops (ms)</label>
              <input type="number" id="restart_delay" min="500" max="5000" step="100" value="${escapeHtml(cfg.restart_delay || 1500)}">
            </div>
          </div>
          </div>
        </details>

        <details class="section" data-section="display" ${this._openSections.has('display') ? 'open' : ''}>
          <summary><span><span class="section-title">Controls and appearance</span><span class="section-description">Buttons, colour strips and card styling</span></span></summary>
          <div class="section-content">
          <div class="row">
            <label for="ui_theme">Controls theme</label>
            <select id="ui_theme" aria-describedby="ui-theme-help">
              ${[['auto', 'Follow dashboard'], ['light', 'Light'], ['dark', 'Dark']].map(([value, label]) =>
                `<option value="${value}" ${normalizeUiTheme(cfg.ui_theme) === value ? 'selected' : ''}>${label}</option>`
              ).join('')}
            </select>
            <div class="help-text" id="ui-theme-help">Choose Light or Dark to use neutral colours for card controls and panels. Map style is set separately.</div>
          </div>
          ${this._toggle('show_marker', 'Home marker', cfg.show_marker !== false)}
          ${this._toggle('show_zoom', 'Zoom controls', cfg.show_zoom !== false)}
          ${this._toggle('show_recenter', 'Re-centre button', cfg.show_recenter !== false)}
          ${this._toggle('show_layer_switcher', 'Layer picker', cfg.show_layer_switcher !== false)}
          ${this._toggle('auto_hide_controls', 'Auto-hide controls', cfg.auto_hide_controls === true, 'auto-hide-controls-help')}
          <div class="help-text" id="auto-hide-controls-help">After 10 seconds of inactivity, show only the map and top colour strip. The toolbar, playback, timestamps, layer title and map credits fade out. Move the pointer or tap once to bring them back.</div>
          ${this._toggle('show_playback', 'Playback controls', cfg.show_playback !== false)}
          ${this._toggle('show_legend', 'Radar colour strip', cfg.show_legend !== false)}
          ${this._toggle('show_weather_legend', 'Other weather colour strips', cfg.show_weather_legend === true, 'weather-strips-help')}
          ${this._toggle('show_legend_button', 'Colour key button', cfg.show_legend_button !== false)}
          <div class="help-text" id="weather-strips-help">The thin strip shows the active layer&apos;s colours. Tap it or the colour key button for values and units. Direction-only layers have no strip.</div>
          ${radarCoverageAvailable
            ? this._toggle('show_radar_coverage', 'Shade areas outside radar coverage', cfg.show_radar_coverage === true)
            : ''}
          ${this._toggle('square_style', 'Square corners', cfg.square_style === true)}
          ${this._toggle('show_layer_label', 'Weather layer title', cfg.show_layer_label === true)}
          ${this._toggle('show_attribution', 'Map credits', cfg.show_attribution !== false, 'attribution-help')}
          <div class="help-text" id="attribution-help">Keep credits visible to acknowledge the map and weather providers. CARTO requires them.</div>
          ${this._toggle('use_custom_accent_color', 'Custom accent colour', Boolean(cfg.accent_color))}
          ${cfg.accent_color ? `
            <div class="row">
              <label for="accent_color">Controls accent</label>
              <input type="color" id="accent_color" aria-describedby="accent-help" value="${escapeHtml(cfg.accent_color || DEFAULT_UI_ACCENT_COLOR)}">
              <div class="help-text" id="accent-help">Leave custom colour off to use the selected controls theme.</div>
            </div>
          ` : ''}
          </div>
        </details>

        <details class="section" data-section="layers" ${this._openSections.has('layers') ? 'open' : ''}>
          <summary><span><span class="section-title">Available layers</span><span class="section-description">${enabledLayerKeys.length} of ${DEFAULT_ENABLED_LAYERS.length} layers in the picker</span></span></summary>
          <div class="section-content">
          <p class="help-text" id="enabled-layers-help">Choose which weather layers people can switch between. Keep at least one enabled.</p>
          <div class="layer-list" role="group" aria-label="Available weather layers" aria-describedby="enabled-layers-help">
            ${BOM_LAYER_GROUPS.map((groupName) => {
              const entries = Object.entries(BOM_LAYERS).filter(([, layer]) => layer.category === groupName);
              if (!entries.length) return '';
              return `
                <h3 class="layer-group-title">${groupName}</h3>
                ${entries.map(([key, layer]) =>
                  this._toggle(`enabled_layer__${key}`, layerOptionLabel(layer), enabledLayerKeys.includes(key))
                ).join('')}
              `;
            }).join('')}
          </div>
          </div>
        </details>

        <details class="section" data-section="lightning" ${this._openSections.has('lightning') ? 'open' : ''}>
          <summary><span><span class="section-title">Lightning</span><span class="section-description">${blitzLoaded ? 'Strike visibility and fading' : 'Requires the Blitzortung integration'}</span></span></summary>
          <div class="section-content">
          ${this._toggle('show_lightning', 'Lightning strikes', cfg.show_lightning !== false)}
          ${blitzLoaded ? (cfg.show_lightning !== false ? `
            <div class="row">
              <label for="lightning_fade_minutes">Show strikes from the last (minutes)</label>
              <input type="number" id="lightning_fade_minutes" min="1" max="120" value="${escapeHtml(cfg.lightning_fade_minutes ?? 30)}">
            </div>
            ${this._toggle('lightning_pulse', 'Pulse on new strike', cfg.lightning_pulse !== false)}
          ` : '') : `
            <div class="help-text">The <a href="https://github.com/mrk-its/homeassistant-blitzortung" target="_blank" rel="noreferrer">Blitzortung integration</a> is not detected. Add it to Home Assistant to show nearby lightning strikes.</div>
          `}
          </div>
        </details>

        <details class="section" data-section="location" ${this._openSections.has('location') ? 'open' : ''}>
          <summary><span><span class="section-title">Home marker</span><span class="section-description">Location and marker colour</span></span></summary>
          <div class="section-content">
          <div class="row-inline">
            <div class="row">
              <label for="marker_latitude">Marker latitude</label>
              <input type="number" id="marker_latitude" step="0.01" min="-90" max="90" placeholder="Home location" aria-describedby="marker-location-help" value="${escapeHtml(cfg.marker_latitude ?? '')}">
            </div>
            <div class="row">
              <label for="marker_longitude">Marker longitude</label>
              <input type="number" id="marker_longitude" step="0.01" min="-180" max="180" placeholder="Home location" aria-describedby="marker-location-help" value="${escapeHtml(cfg.marker_longitude ?? '')}">
            </div>
          </div>
          <div class="help-text" id="marker-location-help">Leave blank to use your Home Assistant home location.</div>
          ${this._toggle('use_custom_location_color', 'Custom marker colour', Boolean(cfg.location_color))}
          ${cfg.location_color ? `
            <div class="row">
              <label for="location_color">Marker colour</label>
              <input type="color" id="location_color" aria-describedby="marker-colour-help" value="${escapeHtml(cfg.location_color || DEFAULT_ACCENT_COLOR)}">
              <div class="help-text" id="marker-colour-help">Leave custom colour off to use your Home Assistant accent.</div>
            </div>
          ` : ''}
          </div>
        </details>
      </div>
    `;

    this.shadowRoot.querySelectorAll('details[data-section]').forEach(section => {
      section.addEventListener('toggle', () => {
        const name = section.getAttribute('data-section');
        if (section.open) this._openSections.add(name);
        else this._openSections.delete(name);
      });
    });

    // Bind events
    const fields = [
      'layer', 'basemap_provider', 'basemap_style', 'basemap_api_key', 'ui_theme', 'startup_playback',
      'forecast_step_hours',
      'zoom_level', 'map_height', 'center_latitude', 'center_longitude',
      'frame_delay', 'restart_delay', 'radar_opacity', 'chrome_opacity', 'frame_count',
      'marker_latitude', 'marker_longitude', 'accent_color', 'location_color',
      'lightning_fade_minutes',
    ];
    fields.forEach(id => {
      const el = this.shadowRoot.getElementById(id);
      if (el) el.addEventListener('change', () => this._valueChanged());
    });

    const toggles = [
      'auto_hide_controls', 'lock_map',
      'show_marker', 'show_zoom', 'show_recenter', 'show_layer_switcher', 'show_playback',
      'show_legend', 'show_weather_legend', 'show_legend_button', 'show_bom_boundaries', 'show_place_names', 'square_style', 'show_layer_label', 'show_attribution', 'allow_overzoom', 'use_custom_accent_color', 'use_custom_location_color',
      'show_lightning', 'lightning_pulse', 'show_radar_coverage', 'show_range_rings',
    ];
    toggles.forEach(id => {
      const el = this.shadowRoot.getElementById(id);
      if (el) el.addEventListener('change', () => this._valueChanged());
    });

    Object.keys(BOM_LAYERS).forEach((key) => {
      const el = this.shadowRoot.getElementById(`enabled_layer__${key}`);
      if (el) el.addEventListener('change', () => this._valueChanged());
    });

    Object.keys(BOM_REFERENCE_OVERLAY_STYLES).forEach((key) => {
      const el = this.shadowRoot.getElementById(`bom_reference_layer__${key}`);
      if (el) el.addEventListener('change', () => this._valueChanged());
    });
    ['radar_view_national', 'radar_view_station'].forEach((id) => {
      this.shadowRoot.getElementById(id)?.addEventListener('change', () => this._valueChanged('radar_view'));
    });
    this.shadowRoot.getElementById('station_range')?.addEventListener('change', () => this._valueChanged('station_range'));
    this._bindStationPicker();
    const layerList = this.shadowRoot.querySelector('.layer-list');
    if (layerList) layerList.scrollTop = layersScrollTop;
    if (focusedId) {
      this._restoringFocus = true;
      this.shadowRoot.getElementById(focusedId)?.focus({ preventScroll: true });
      this._restoringFocus = false;
    }
  }

  _isStationMode(cfg = this._config) {
    return normalizeStationProductValue(cfg.station_product) !== '';
  }

  _renderRadarSource(cfg) {
    const stationMode = this._isStationMode(cfg);
    const stationValue = normalizeStationProductValue(cfg.station_product);
    const stationProduct = getStationProduct(stationValue);
    const requested = parseStationProductId(stationValue);
    const selectedRadar = getRadarStation(cfg.radar_station);
    const unusableRadar = !stationMode && !selectedRadar && hasRadarStationValue(cfg.radar_station);
    const retiredRadar = unusableRadar ? getRetiredRadarStation(cfg.radar_station) : null;
    const pickerStation = stationMode ? (requested ? getRadarStation(requested.radarId) : null) : selectedRadar;
    const companionLoaded = this._hass?.config?.components?.includes('bom_radar_station') === true;
    const publishing = stationMode && companionLoaded ? this._stationStatus?.publishing ?? null : null;
    if (stationMode && companionLoaded) this._loadStationStatus();

    let pickerText = pickerStation ? `${pickerStation.name} · ${pickerStation.state}` : '';
    if (!pickerStation && stationMode) pickerText = stationValue;
    if (unusableRadar) pickerText = retiredRadar ? `${retiredRadar.name} (retired)` : `Unknown radar (${String(cfg.radar_station).trim()})`;

    const ranges = pickerStation && stationMode ? [...getStationRanges(pickerStation.id)] : [];
    if (stationMode && requested && pickerStation && !ranges.includes(requested.radiusKm)) ranges.push(requested.radiusKm);
    ranges.sort((a, b) => a - b);
    const showRange = stationMode && ranges.length > 1;
    const rangeLabel = (range) => {
      const id = getStationProductId(pickerStation.id, range);
      if (!id) return `${range} km · not offered`;
      return publishing && !publishing.has(id) ? `${range} km · not publishing` : `${range} km`;
    };

    const notices = [];
    if (unusableRadar) {
      notices.push(['radar-station-warning', true, `${escapeHtml(describeUnusableRadarStation(cfg.radar_station))} This card opens at your custom centre or home location until you choose another radar.`]);
    } else if (stationMode && !stationProduct) {
      notices.push(['station-warning', true, `${escapeHtml(describeUnsupportedStationProduct(stationValue))} The card shows the national map until you choose a station and range.`]);
    } else if (stationMode && publishing && !publishing.has(stationProduct.id)) {
      notices.push(['station-warning', true, `BOM isn&apos;t publishing ${escapeHtml(stationProduct.label)} right now. Your choice is kept, and the card shows the national map until it returns.`]);
    }
    const help = stationMode
      ? 'BOM&apos;s classic picture of one radar at a fixed scale, with its own range rings and place names. Experimental: if it stops updating, the card shows the national map and says so.'
      : 'Centre the national radar mosaic on a radar site. This does not isolate that radar&apos;s observations. Your home marker stays in place.';
    // Where the classic images come from, and what the optional integration adds.
    const sourceHelp = !stationMode || !stationProduct ? ''
      : companionLoaded
        ? 'Loaded through the BOM Radar Station integration, with loops up to two hours.'
        : `Loaded from BOM&apos;s classic radar pages, which hold 45 minutes of frames. For loops up to two hours, add the optional <a href="${COMPANION_INSTALL_URL}" target="_blank" rel="noreferrer">BOM Radar Station integration</a>.`;
    const describedBy = [...notices.map(([id]) => id), 'radar-station-help', ...(sourceHelp ? ['station-source-help'] : [])].join(' ');

    return `
          <fieldset class="radar-view">
            <legend class="field-label">Radar view</legend>
            <div class="segmented">
              <label class="segment"><input type="radio" id="radar_view_national" name="radar_view" value="national" ${stationMode ? '' : 'checked'}><span>National map</span></label>
              <label class="segment"><input type="radio" id="radar_view_station" name="radar_view" value="station" ${stationMode ? 'checked' : ''}><span>Classic radar</span></label>
            </div>
          </fieldset>
          <div class="row">
            <div class="station-row${showRange ? ' has-range' : ''}">
              <div class="row">
                <label for="radar_station" id="radar-station-label">${stationMode ? 'Station' : 'Centre on a radar'}</label>
                <div class="combobox">
                  <input type="text" id="radar_station" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="radar-station-options" aria-describedby="${describedBy}" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${stationMode ? 'Search stations or places' : 'Home location · search to choose a radar'}" value="${escapeHtml(pickerText)}">
                  <div class="station-options" id="radar-station-options" role="listbox" aria-labelledby="radar-station-label" hidden></div>
                </div>
              </div>
              ${showRange ? `<div class="row">
                <label for="station_range">Range</label>
                <select id="station_range">
                  ${ranges.map((range) => `<option value="${range}" ${requested?.radiusKm === range ? 'selected' : ''}>${rangeLabel(range)}</option>`).join('')}
                </select>
              </div>` : ''}
            </div>
            ${notices.map(([id, warning, html]) => `<div class="help-text${warning ? ' editor-warning' : ''}" id="${id}" role="status">${html}</div>`).join('')}
            <div class="help-text" id="radar-station-help">${help}</div>
            ${sourceHelp ? `<div class="help-text" id="station-source-help">${sourceHelp}</div>` : ''}
          </div>
          ${!stationMode && selectedRadar ? `${this._toggle('show_range_rings', 'Distance rings around radar', cfg.show_range_rings === true, 'range-rings-help')}
          <div class="help-text" id="range-rings-help">Show distances in kilometres at zoom 6 and above, on rain rate, reflectivity and estimated rain 1 hr. Rings are distance guides, not coverage boundaries.</div>` : ''}
          ${stationMode ? '' : `<div class="row-inline">
            <div class="row">
              <label for="center_latitude">Centre latitude</label>
              <input type="number" id="center_latitude" ${selectedRadar ? 'disabled' : ''} step="0.01" min="-90" max="90" placeholder="Home location" aria-describedby="map-centre-help" value="${escapeHtml(cfg.center_latitude ?? '')}">
            </div>
            <div class="row">
              <label for="center_longitude">Centre longitude</label>
              <input type="number" id="center_longitude" ${selectedRadar ? 'disabled' : ''} step="0.01" min="-180" max="180" placeholder="Home location" aria-describedby="map-centre-help" value="${escapeHtml(cfg.center_longitude ?? '')}">
            </div>
          </div>
          <div class="help-text" id="map-centre-help">${selectedRadar ? 'Saved coordinates are kept while a radar is selected. Choose Home location to use them again.' : 'Leave blank to centre the map on your Home Assistant home location.'}</div>`}`;
  }

  // Home Assistant replaces the hass object on every state change, but its
  // connection (and with it the server and login) stays the same. Replies are
  // matched to that connection, so an ordinary state update while the request
  // is pending does not discard a valid reply.
  _loadStationStatus() {
    const hass = this._hass;
    const connection = getHassConnectionKey(hass);
    if (this._stationStatusRequest?.connection === connection) return;
    const request = { connection };
    this._stationStatusRequest = request;
    fetchStationCatalogueStatus(hass).then((status) => {
      if (this._stationStatusRequest !== request) return;
      this._stationStatusRequest = null;
      if (getHassConnectionKey(this._hass) !== connection) {
        // The editor moved to another connection meanwhile: ask that one.
        if (this._wantsStationStatus()) this._loadStationStatus();
        return;
      }
      // Unknown availability (no reply, or the integration could not list
      // BOM's feed) is asked again shortly; it never reads as "not publishing".
      if (!status || status.error) this._scheduleStationStatusRetry();
      if (!status) return;
      const unchanged = sameStationAvailability(status, this._stationStatus);
      this._stationStatus = status;
      if (unchanged) return;
      // Never rebuild the picker while someone is using it.
      if (this._stationPickerOpen) this._renderPending = true;
      else this._render();
    });
  }

  _wantsStationStatus() {
    return this._isStationMode() && this._hass?.config?.components?.includes('bom_radar_station') === true;
  }

  _scheduleStationStatusRetry() {
    if (this._stationStatusRetry) return;
    this._stationStatusRetry = setTimeout(() => {
      this._stationStatusRetry = null;
      if (this._wantsStationStatus()) this._loadStationStatus();
    }, STATION_CATALOGUE_RETRY_MS);
  }

  _bindStationPicker() {
    const input = this.shadowRoot.getElementById('radar_station');
    const listbox = this.shadowRoot.getElementById('radar-station-options');
    if (!input || !listbox || input.getAttribute?.('role') !== 'combobox') return;
    const stationMode = this._isStationMode();
    const requested = parseStationProductId(this._config.station_product);
    const currentId = stationMode ? requested?.radarId ?? null : getRadarStation(this._config.radar_station)?.id ?? '';
    const shownText = input.value;
    const publishing = this._stationStatus?.publishing ?? null;
    const pool = stationMode ? getStationsWithProducts() : RADAR_STATIONS;
    const home = { id: '', name: 'Home location', state: '' };
    let results = [];
    let active = -1;

    const meta = (station) => {
      if (!station.id) return 'Default';
      if (!stationMode) return station.state;
      const ranges = getStationRanges(station.id);
      if (publishing && !ranges.some((range) => publishing.has(getStationProductId(station.id, range)))) {
        return `${station.state} · not publishing`;
      }
      return `${station.state} · ${ranges[0]}–${ranges.at(-1)} km`;
    };
    const syncActive = () => {
      listbox.querySelectorAll('[role="option"]').forEach((option) => {
        option.classList.toggle('is-active', Number(option.dataset.index) === active);
      });
      if (active < 0) {
        input.removeAttribute('aria-activedescendant');
        return;
      }
      input.setAttribute('aria-activedescendant', `radar-station-option-${active}`);
      this.shadowRoot.getElementById(`radar-station-option-${active}`)?.scrollIntoView?.({ block: 'nearest' });
    };
    const open = (query) => {
      const matches = searchRadarStations(query, pool);
      results = !stationMode && !query.trim() ? [home, ...matches] : matches;
      listbox.innerHTML = results.length
        ? results.map((station, index) => `<div class="station-option" role="option" id="radar-station-option-${index}" data-index="${index}" aria-selected="${station.id === currentId}"><span class="option-name">${escapeHtml(station.name)}</span><span class="option-meta">${escapeHtml(meta(station))}</span></div>`).join('')
        : `<div class="station-empty">No radar matches “${escapeHtml(query.trim())}”</div>`;
      const selected = query.trim() ? -1 : results.findIndex((station) => station.id === currentId);
      active = results.length ? Math.max(0, selected) : -1;
      listbox.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      this._stationPickerOpen = true;
      syncActive();
    };
    const close = (restoreText = true) => {
      listbox.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
      if (restoreText) input.value = shownText;
      this._stationPickerOpen = false;
      if (this._renderPending) {
        this._renderPending = false;
        this._render();
      }
    };
    const choose = (index) => {
      const station = results[index];
      if (!station) return;
      input.value = station.id ? `${station.name} · ${station.state}` : '';
      this._renderPending = false;
      close(false);
      if (station.id !== currentId) this._chooseRadarStation(station.id);
    };

    input.addEventListener('focus', () => {
      // Selecting the shown name lets typing replace it.
      input.select?.();
      if (!this._restoringFocus) open('');
    });
    input.addEventListener('click', () => {
      if (listbox.hidden) open('');
    });
    // Text typed after the shown name (without selecting it first) is a new search.
    input.addEventListener('input', () => open(
      shownText && input.value.startsWith(shownText) ? input.value.slice(shownText.length) : input.value,
    ));
    input.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (listbox.hidden) {
          open('');
          return;
        }
        const step = event.key === 'ArrowDown' ? 1 : -1;
        active = results.length ? Math.min(results.length - 1, Math.max(0, active + step)) : -1;
        syncActive();
      } else if (event.key === 'Enter') {
        if (!listbox.hidden && active >= 0) {
          event.preventDefault();
          choose(active);
        }
      } else if (event.key === 'Escape') {
        if (!listbox.hidden) {
          // Close the list without closing Home Assistant's dialog.
          event.preventDefault();
          event.stopPropagation();
          close();
          input.select?.();
        }
      }
    });
    input.addEventListener('blur', () => close());
    // Keep focus in the input while choosing with a pointer.
    listbox.addEventListener('mousedown', (event) => event.preventDefault());
    listbox.addEventListener('click', (event) => {
      const option = event.target?.closest?.('[role="option"]');
      if (option) choose(Number(option.dataset.index));
    });
  }

  _chooseRadarStation(id) {
    this._pickedStation = id;
    try {
      this._valueChanged('radar_station');
    } finally {
      this._pickedStation = undefined;
    }
  }

  // Radar view, station and range. Only an explicit choice here changes the
  // saved radar_station / station_product, so other edits keep saved values,
  // including a station product BOM is not publishing right now.
  _applyRadarSource(config, source) {
    const get = (id) => this.shadowRoot.getElementById(id);
    // Without the view choice on screen the card stays as it is saved.
    const stationRadio = get('radar_view_station');
    const view = (stationRadio ? stationRadio.checked : this._isStationMode()) ? 'station' : 'national';
    const saved = normalizeStationProductValue(this._config.station_product);
    const wasStation = saved !== '';
    const picked = source === 'radar_station' ? this._pickedStation : undefined;
    if (view === 'national') {
      if (wasStation && source === 'radar_view') {
        delete config.station_product;
        const station = getRadarStation(parseStationProductId(saved)?.radarId);
        if (station) config.radar_station = station.id;
        return 'national';
      }
      if (picked !== undefined) {
        if (picked === '') delete config.radar_station;
        else config.radar_station = picked;
      }
      return null;
    }
    const publishing = this._stationStatus?.publishing ?? null;
    if (!wasStation) {
      // Start from the centred radar, or the one nearest home.
      const centred = getRadarStation(config.radar_station);
      const start = (centred && getStationRanges(centred.id).length ? centred : null) ??
        getNearestRadarStation(this._hass?.config?.latitude, this._hass?.config?.longitude, getStationsWithProducts()) ??
        getRadarStation('4');
      config.station_product = getStationProductId(start.id, getDefaultStationRange(start.id, publishing));
      delete config.radar_station;
      return 'station';
    }
    if (picked) {
      // Keep the chosen range where the new radar offers it.
      const current = parseStationProductId(saved);
      const range = current && getStationRanges(picked).includes(current.radiusKm)
        ? current.radiusKm : getDefaultStationRange(picked, publishing);
      config.station_product = getStationProductId(picked, range);
      delete config.radar_station;
    } else if (source === 'station_range') {
      const id = getStationProductId(parseStationProductId(saved)?.radarId, Number(get('station_range').value));
      if (id) {
        config.station_product = id;
        delete config.radar_station;
      }
    }
    return null;
  }

  _toggle(id, label, checked, describedBy = '') {
    return `
      <label class="toggle-row" for="${id}">
        <span class="toggle-label">${label}</span>
        <span class="toggle">
          <input type="checkbox" role="switch" id="${id}" ${checked ? 'checked' : ''} ${describedBy ? `aria-describedby="${describedBy}"` : ''}>
          <span class="toggle-slider" aria-hidden="true"></span>
        </span>
      </label>
    `;
  }

  _valueChanged(source = null) {
    const config = { ...this._config };

    const get = (id) => this.shadowRoot.getElementById(id);

    const viewChange = this._applyRadarSource(config, source);

    const layer = get('layer');
    if (layer) config.layer = layer.value;

    const selectedLayerKeys = Object.keys(BOM_LAYERS).filter((key) => {
      const el = get(`enabled_layer__${key}`);
      return el?.checked;
    });

    const nextEnabledLayers = selectedLayerKeys.length ? selectedLayerKeys : [config.layer].filter((key) => hasOwnKey(BOM_LAYERS, key));
    if (nextEnabledLayers.length && nextEnabledLayers.length < DEFAULT_ENABLED_LAYERS.length) {
      config.enabled_layers = nextEnabledLayers;
    } else {
      delete config.enabled_layers;
    }

    if (nextEnabledLayers.length && !nextEnabledLayers.includes(config.layer)) {
      config.layer = nextEnabledLayers[0];
    }

    const selectedReferenceLayerKeys = Object.keys(BOM_REFERENCE_OVERLAY_STYLES)
      .filter((key) => !['state_borders', 'towns_and_cities'].includes(key))
      .filter((key) => get(`bom_reference_layer__${key}`)?.checked);
    if (selectedReferenceLayerKeys.length) {
      config.bom_reference_layers = selectedReferenceLayerKeys;
    } else {
      delete config.bom_reference_layers;
    }

    const previousBasemapProvider = getBasemapProvider(config);
    const basemapProvider = get('basemap_provider');
    const nextBasemapProvider = basemapProvider
      ? getBasemapProvider({ basemap_provider: basemapProvider.value })
      : previousBasemapProvider;
    const basemapProviderChanged = nextBasemapProvider !== previousBasemapProvider;
    if (basemapProvider) config.basemap_provider = nextBasemapProvider;

    const basemapStyle = get('basemap_style');
    if (basemapStyle) {
      const nextProvider = getBasemapProvider(config);
      if (basemapStyle.value === BASEMAP_STYLE_AUTO && providerSupportsAutoBasemap(nextProvider)) {
        config.basemap_style = BASEMAP_STYLE_AUTO;
      } else {
        config.basemap_style = hasOwnKey(BASEMAP_PROVIDER_STYLES[nextProvider] || {}, basemapStyle.value)
          ? basemapStyle.value
          : getDefaultBasemapStyle(nextProvider, config.dark_basemap !== false);
        config.dark_basemap = isDarkBasemapStyle(nextProvider, config.basemap_style);
      }
    }

    const basemapApiKey = get('basemap_api_key');
    if (basemapApiKey) {
      if (basemapProviderChanged) {
        basemapApiKey.value = '';
        delete config.basemap_api_key;
        delete config.carto_api_key;
      } else if (nextBasemapProvider === 'carto') {
        delete config.basemap_api_key;
        if (basemapApiKey.value.trim() === '') {
          delete config.carto_api_key;
        } else {
          config.carto_api_key = basemapApiKey.value.trim();
        }
      } else if (nextBasemapProvider === 'stadia' || nextBasemapProvider === 'esri') {
        delete config.carto_api_key;
        if (basemapApiKey.value.trim() === '') {
          delete config.basemap_api_key;
        } else {
          config.basemap_api_key = basemapApiKey.value.trim();
        }
      } else if (basemapApiKey.value.trim() === '') {
        delete config.basemap_api_key;
        delete config.carto_api_key;
      } else {
        delete config.basemap_api_key;
        delete config.carto_api_key;
      }
    }

    const uiTheme = normalizeUiTheme(get('ui_theme')?.value);
    if (uiTheme === 'auto') delete config.ui_theme;
    else config.ui_theme = uiTheme;

    const startupPlayback = normalizeStartupPlayback(get('startup_playback')?.value);
    if (startupPlayback === 'loop') delete config.startup_playback;
    else config.startup_playback = startupPlayback;

    const forecastStep = get('forecast_step_hours');
    if (forecastStep) {
      const hours = normalizeForecastStepHours(forecastStep.value);
      if (hours === DEFAULT_FORECAST_STEP_HOURS) delete config.forecast_step_hours;
      else config.forecast_step_hours = hours;
    }

    const useCustomAccent = get('use_custom_accent_color');
    if (useCustomAccent?.checked) {
      const accentColor = sanitizeAccentColor(get('accent_color')?.value);
      const darkControls = getUiTheme(this._hass, this.getAttribute('data-theme') === 'dark', uiTheme) === 'dark';
      config.accent_color = accentColor || (darkControls ? '#edf1f5' : '#26384b');
    } else {
      delete config.accent_color;
    }

    const useCustomLocationColor = get('use_custom_location_color');
    if (useCustomLocationColor?.checked) {
      const locationColor = sanitizeAccentColor(get('location_color')?.value);
      config.location_color = locationColor || DEFAULT_ACCENT_COLOR;
    } else {
      delete config.location_color;
    }


    const numFields = {
      zoom_level: 'int', map_height: 'int', frame_delay: 'int',
      restart_delay: 'int', frame_count: 'int',
      center_latitude: 'float', center_longitude: 'float',
      marker_latitude: 'float', marker_longitude: 'float',
      radar_opacity: 'percent', chrome_opacity: 'percent',
      lightning_fade_minutes: 'int',
    };

    Object.entries(numFields).forEach(([id, type]) => {
      const el = get(id);
      if (!el) return;
      if (el.value === '') {
        delete config[id];
      } else {
        config[id] = type === 'int' ? parseInt(el.value) : parseFloat(el.value) / (type === 'percent' ? 100 : 1);
      }
    });

    // Switching view resets a loop length the other view cannot use: a full
    // national loop becomes classic radar's own default, and a longer classic
    // loop returns to the national nine. A shorter loop someone chose is kept.
    if ((viewChange === 'station' && !(config.frame_count < MAX_MOSAIC_FRAMES)) ||
      (viewChange === 'national' && config.frame_count > MAX_MOSAIC_FRAMES)) {
      delete config.frame_count;
    }

    const toggleFields = [
      'auto_hide_controls', 'lock_map',
      'show_marker', 'show_zoom', 'show_recenter', 'show_layer_switcher', 'show_playback',
      'show_legend', 'show_weather_legend', 'show_legend_button', 'show_bom_boundaries', 'show_place_names', 'square_style', 'show_layer_label', 'show_attribution', 'allow_overzoom',
      'show_lightning', 'lightning_pulse', 'show_radar_coverage', 'show_range_rings',
    ];
    toggleFields.forEach(id => {
      const el = get(id);
      if (el) config[id] = el.checked;
    });

    const maxDisplayZoom = getConfiguredMaxDisplayZoom(config);
    if (typeof config.zoom_level === 'number') {
      config.zoom_level = Math.min(maxDisplayZoom, Math.max(MIN_MAP_ZOOM, config.zoom_level));
    }

    this._config = config;
    this.dispatchEvent(new CustomEvent('config-changed', {
      bubbles: true,
      composed: true,
      detail: { config },
    }));
  }
}

function defineCustomElement(name, ctor) {
  if (customElements.get(name)) {
    return;
  }

  try {
    customElements.define(name, ctor);
  } catch (err) {
    if (!String(err?.message || '').includes(`the name "${name}" has already been used`)) {
      throw err;
    }
  }
}

defineCustomElement('bom-radar-card', BomRadarCard);
defineCustomElement('bom-radar-card-editor', BomRadarCardEditor);

window.customCards = window.customCards || [];
if (!window.customCards.some((card) => card.type === 'bom-radar-card')) {
  window.customCards.push({
    type: 'bom-radar-card',
    name: 'BOM Radar Card',
    description: 'Australian Bureau of Meteorology weather layers using native BOM WMTS tiles',
    preview: true,
    documentationURL: 'https://github.com/AshtonAU/bom-radar-card',
  });
}
