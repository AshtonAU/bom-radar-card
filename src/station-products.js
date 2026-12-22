// BOM's standard single-station rain products (512/256/128/64 km), delivered
// by the optional BOM Radar Station companion integration through
// authenticated Home Assistant endpoints. Which ranges each radar offers comes
// from the catalogue shared with the integration (station-catalogue.js).
import { throwIfAborted } from './abort.js';
import { getRadarStation, RADAR_STATIONS } from './radar-stations.js';
import { sharedStationRequest } from './shared-station-request.js';
import { STATION_RANGES_KM } from './station-catalogue.js';

export { STATION_CATALOGUE_SURVEYED } from './station-catalogue.js';

export const STATION_IMAGE_SIZE = 512;
// A few BOM overlays are a pixel or two short of 512; BOM draws them unscaled
// from the top-left corner, and so does the card.
export const STATION_MIN_OVERLAY_SIZE = 500;
export const STATION_IMAGE_LAYERS_BELOW = Object.freeze(['background', 'topography']);
export const STATION_IMAGE_LAYERS_ABOVE = Object.freeze(['range', 'locations']);
// The default range is 128 km; otherwise the nearest one the radar offers.
export const STATION_RANGE_PREFERENCE = Object.freeze([128, 256, 64, 512]);
// A station frame older than this is not current enough to display; the card
// shows the labelled national mosaic until a fresh station frame decodes.
export const STATION_STALE_MS = 15 * 60_000;
export const STATION_POLL_MS = 60_000;
// While the integration prepares a product for the first time, ask again sooner.
export const STATION_LOADING_RETRY_MS = 10_000;
// Application deadlines for requests to the integration. A manifest may
// legitimately take up to 20 s while the integration fetches a product for
// the first time; images are served from its memory. A request that misses
// its deadline is abandoned, and its late reply is never used.
export const STATION_MANIFEST_TIMEOUT_MS = 30_000;
export const STATION_IMAGE_TIMEOUT_MS = 15_000;
export const STATION_CATALOGUE_TIMEOUT_MS = 45_000;
// A card opening on a station shows the labelled national mosaic if station
// imagery is not ready this soon, and switches once it is.
export const STATION_STARTUP_WAIT_MS = 8_000;
// An availability check that failed is asked again after this long.
export const STATION_CATALOGUE_RETRY_MS = 60_000;
const SHARED_IMAGE_CACHE_LIMIT = 128;
const CATALOGUE_STATUS_TTL_MS = 5 * 60_000;
const FRAME_ID = /^\d{12}$/;
const PRODUCT_ID = /^IDR(\d{2,3})([1-4])$/;
const RANGE_BY_DIGIT = Object.freeze({ 1: 512, 2: 256, 3: 128, 4: 64 });
const DIGIT_BY_RANGE = Object.freeze({ 512: '1', 256: '2', 128: '3', 64: '4' });

const products = new Map();

export function normalizeStationProductValue(value) {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

/** Split a standard product ID into radar and range, whether or not BOM offers it. */
export function parseStationProductId(value) {
  const match = PRODUCT_ID.exec(normalizeStationProductValue(value));
  if (!match) return null;
  return { id: match[0], radarId: String(Number(match[1])), radiusKm: RANGE_BY_DIGIT[match[2]] };
}

export function getStationRanges(radarId) {
  const station = getRadarStation(radarId);
  return station ? STATION_RANGES_KM[station.id] ?? [] : [];
}

export function getStationProductId(radarId, radiusKm) {
  const station = getRadarStation(radarId);
  const digit = DIGIT_BY_RANGE[radiusKm];
  if (!station || !digit || !getStationRanges(station.id).includes(radiusKm)) return null;
  return `IDR${station.id.padStart(2, '0')}${digit}`;
}

/** The catalogued product for a config value, or null if BOM does not offer it. */
export function getStationProduct(value) {
  const parsed = parseStationProductId(value);
  if (!parsed || getStationProductId(parsed.radarId, parsed.radiusKm) !== parsed.id) return null;
  if (!products.has(parsed.id)) {
    const station = getRadarStation(parsed.radarId);
    products.set(parsed.id, Object.freeze({
      id: parsed.id,
      name: station.name,
      state: station.state,
      radarId: station.id,
      radiusKm: parsed.radiusKm,
      size: STATION_IMAGE_SIZE,
      label: `${station.name} ${parsed.radiusKm} km`,
    }));
  }
  return products.get(parsed.id);
}

export function getStationsWithProducts() {
  return RADAR_STATIONS.filter((station) => getStationRanges(station.id).length > 0);
}

/**
 * Pick a range for a newly chosen radar: 128 km where offered, otherwise the
 * nearest offered range. When live availability is known, ranges BOM is
 * publishing are preferred.
 */
export function getDefaultStationRange(radarId, publishing = null) {
  const ranges = getStationRanges(radarId);
  const ordered = STATION_RANGE_PREFERENCE.filter((range) => ranges.includes(range));
  if (publishing) {
    const live = ordered.find((range) => publishing.has(getStationProductId(radarId, range)));
    if (live) return live;
  }
  return ordered[0] ?? null;
}

/** Whether the BOM Radar Station integration is set up on this Home Assistant server. */
export function isStationIntegrationLoaded(hass) {
  return hass?.config?.components?.includes('bom_radar_station') === true;
}

export function getStationApiPath(product, resource) {
  return `/api/bom_radar_station/${product.id}/${resource}`;
}

function frameIdToIso(id) {
  return `${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)}T${id.slice(8, 10)}:${id.slice(10, 12)}:00Z`;
}

/**
 * Validate the companion integration's manifest for one product. A manifest
 * that names another radar or range is rejected, so a card never shows a
 * station or range other than the one it was configured with.
 */
export function parseStationManifest(value, product) {
  if (!value || typeof value !== 'object' || value.schema !== 1 || value.product !== product.id ||
    (value.radar_id !== undefined && String(value.radar_id) !== product.radarId) ||
    (value.radius_km !== undefined && Number(value.radius_km) !== product.radiusKm)) {
    throw new Error(`Unexpected station manifest for ${product.id}`);
  }
  const seen = new Set();
  const frames = (Array.isArray(value.frames) ? value.frames : [])
    .filter((frame) => typeof frame?.id === 'string' && FRAME_ID.test(frame.id) &&
      frame.time === frameIdToIso(frame.id) && Number.isFinite(Date.parse(frame.time)))
    .filter((frame) => !seen.has(frame.id) && seen.add(frame.id))
    .map((frame) => ({ id: frame.id, time: frame.time }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const layers = Array.isArray(value.layers) ? value.layers : [];
  return {
    // Identifies the overlays' content; it changes only when BOM's overlays do.
    layersVersion: typeof value.layers_version === 'string' && /^[0-9a-f]{1,64}$/.test(value.layers_version)
      ? value.layers_version : null,
    status: ['ok', 'stale', 'unavailable', 'loading'].includes(value.status) ? value.status : 'unavailable',
    frames,
    hasLayers: [...STATION_IMAGE_LAYERS_BELOW, ...STATION_IMAGE_LAYERS_ABOVE].every((layer) => layers.includes(layer)),
  };
}

export function isStationManifestFresh(manifest, now = Date.now()) {
  const newest = manifest?.frames.at(-1);
  return manifest?.status === 'ok' && manifest.hasLayers && Boolean(newest) &&
    now - Date.parse(newest.time) <= STATION_STALE_MS;
}

/**
 * Classify a failed manifest request. Home Assistant answers 404 without a
 * body code when the integration is not loaded; the integration itself
 * answers with a code.
 */
export function classifyStationError(error, hass) {
  const status = error?.status_code ?? error?.status;
  const code = typeof error?.body === 'object' ? error.body?.code : null;
  if (code === 'unknown_product') return 'unsupported';
  if (code === 'not_configured') return 'missing';
  if (status === 404) {
    // An older integration that only knows Newcastle 128 km answers a plain 404.
    return hass?.config?.components?.includes('bom_radar_station') ? 'outdated' : 'missing';
  }
  return 'unavailable';
}

export class StationTimeoutError extends Error {
  constructor(what, ms) {
    super(`${what} did not respond within ${Math.round(ms / 1000)} s`);
    this.name = 'StationTimeoutError';
  }
}

/**
 * Settle with `work`, or reject with StationTimeoutError once `ms` pass.
 * A late result from `work` is ignored; `onTimeout` can release it.
 */
export function withStationDeadline(work, ms, what, onTimeout = () => {}) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(new StationTimeoutError(what, ms));
    }, ms);
    Promise.resolve(work).then((value) => {
      clearTimeout(timer);
      resolve(value);
    }, (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

// Images are fetched once per page and shared by every card showing the same
// product. Entries are evicted oldest-first; failures, including requests
// that miss their deadline, are never cached, so a hung request cannot be
// handed to later attempts or other cards.
const sharedImages = new Map();

function forgetSharedImage(path, pending) {
  if (sharedImages.get(path)?.promise === pending) sharedImages.delete(path);
}

export function fetchStationImage(hass, path, signal) {
  throwIfAborted(signal);
  let entry = sharedImages.get(path);
  sharedImages.delete(path);
  if (!entry || entry.signal.aborted) {
    entry = sharedStationRequest(controller => withStationDeadline(
      hass.fetchWithAuth(path, { signal: controller.signal }).then(async response => {
        if (!response?.ok) throw new Error(`Station image request failed (${response?.status ?? 'no response'})`);
        return response.blob();
      }), STATION_IMAGE_TIMEOUT_MS, 'Station image request', () => controller.abort(),
    ));
    entry.promise.catch(() => forgetSharedImage(path, entry.promise));
  }
  sharedImages.set(path, entry);
  while (sharedImages.size > SHARED_IMAGE_CACHE_LIMIT) sharedImages.delete(sharedImages.keys().next().value);
  return entry.subscribe(signal);
}

export function clearSharedStationImages() {
  sharedImages.clear();
}

/**
 * Load one station image into an <img> element and resolve with its natural
 * size once it has decoded within the expected bounds: exactly `size` square,
 * or for overlays between `minSize` and `size`. The returned dispose()
 * releases the element's object URL.
 */
export function loadStationImage(hass, path, image, size, minSize = size) {
  let objectUrl = null;
  let disposed = false;
  const controller = new AbortController();
  const fetched = fetchStationImage(hass, path, controller.signal);
  const ready = fetched
    .then((blob) => {
      if (disposed) throw new Error('Station image released');
      objectUrl = URL.createObjectURL(blob);
      image.src = objectUrl;
      return typeof image.decode === 'function' ? image.decode() : new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () => reject(new Error('Station image failed to decode'));
      });
    })
    .then(() => {
      const width = image.naturalWidth;
      const height = image.naturalHeight;
      if (width < minSize || width > size || height < minSize || height > size) {
        throw new Error(`Station image is ${width}x${height}`);
      }
      return { width, height };
    })
    .catch((error) => {
      // Never keep bytes that failed to decode; a later attempt refetches.
      // Only this request is forgotten, never a newer one for the same path.
      if (!disposed) forgetSharedImage(path, fetched);
      throw error;
    });
  return {
    ready,
    dispose() {
      disposed = true;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    },
  };
}

// Live availability from the integration, shared by every editor on the page
// that uses the same Home Assistant connection.
let catalogueStatus = null;

/** Stable identity of the Home Assistant connection behind a hass object. */
export function getHassConnectionKey(hass) {
  return hass?.connection ?? hass?.auth ?? null;
}

/**
 * Ask the integration which catalogue products BOM is publishing now.
 * Resolves to { publishing, checked, error }, or null when the integration
 * could not be asked. `publishing` is a Set of product IDs, or null when the
 * integration could not list BOM's feed: availability is then unknown, which
 * is not the same as nothing publishing. Results are cached for five minutes,
 * unknown availability for one; failed requests are not cached.
 */
export function fetchStationCatalogueStatus(hass, now = Date.now()) {
  if (!hass?.callApi) return Promise.resolve(null);
  const connection = getHassConnectionKey(hass);
  if (catalogueStatus && catalogueStatus.connection === connection && now - catalogueStatus.at < catalogueStatus.ttl) {
    return catalogueStatus.promise;
  }
  const entry = { at: now, ttl: CATALOGUE_STATUS_TTL_MS, connection, promise: null };
  const forget = () => {
    if (catalogueStatus === entry) catalogueStatus = null;
  };
  entry.promise = withStationDeadline(
    Promise.resolve().then(() => hass.callApi('GET', 'bom_radar_station/catalogue')),
    STATION_CATALOGUE_TIMEOUT_MS, 'Station availability request', forget,
  )
    .then((value) => {
      if (!value || value.schema !== 1 || typeof value.publishing !== 'object' || value.publishing === null) {
        throw new Error('Unexpected station catalogue');
      }
      const error = typeof value.error === 'string' && value.error ? value.error : null;
      if (error) entry.ttl = STATION_CATALOGUE_RETRY_MS;
      return {
        publishing: error ? null : new Set(Object.keys(value.publishing).filter((id) => getStationProduct(id))),
        checked: typeof value.checked === 'string' ? value.checked : null,
        error,
      };
    })
    .catch(() => {
      forget();
      return null;
    });
  catalogueStatus = entry;
  return entry.promise;
}

export function clearStationCatalogueStatus() {
  catalogueStatus = null;
}
