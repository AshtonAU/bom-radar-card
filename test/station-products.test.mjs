import assert from 'node:assert/strict';
import test from 'node:test';

import { readFileSync } from 'node:fs';

import { RADAR_STATIONS } from '../src/radar-stations.js';
import { STATION_RANGES_KM } from '../src/station-catalogue.js';
import {
  STATION_CATALOGUE_RETRY_MS,
  STATION_CATALOGUE_TIMEOUT_MS,
  STATION_IMAGE_TIMEOUT_MS,
  STATION_STALE_MS,
  StationTimeoutError,
  classifyStationError,
  clearSharedStationImages,
  clearStationCatalogueStatus,
  fetchStationCatalogueStatus,
  fetchStationImage,
  getDefaultStationRange,
  getStationApiPath,
  getStationProduct,
  getStationProductId,
  getStationRanges,
  getStationsWithProducts,
  isStationManifestFresh,
  loadStationImage,
  parseStationManifest,
  parseStationProductId,
  withStationDeadline,
} from '../src/station-products.js';

const product = getStationProduct('IDR043');
const layers = ['background', 'topography', 'range', 'locations'];

test('Newcastle 128 km keeps its ID, and products are case-insensitive', () => {
  assert.equal(product.name, 'Newcastle');
  assert.equal(product.radarId, '4');
  assert.equal(product.radiusKm, 128);
  assert.equal(product.label, 'Newcastle 128 km');
  assert.equal(getStationProduct(' idr043 '), product);
  assert.equal(getStationApiPath(product, 'frames/202611210534.png'), '/api/bom_radar_station/IDR043/frames/202611210534.png');
});

test('standard products map to their radar and range in both directions', () => {
  assert.deepEqual(parseStationProductId('IDR713'), { id: 'IDR713', radarId: '71', radiusKm: 128 });
  assert.deepEqual(parseStationProductId('idr1064'), { id: 'IDR1064', radarId: '106', radiusKm: 64 });
  assert.deepEqual(parseStationProductId('IDR021'), { id: 'IDR021', radarId: '2', radiusKm: 512 });
  for (const value of ['IDR04I', 'IDR04A', 'IDR00004', 'IDR045', 'IDR4', '', null, 43]) {
    assert.equal(parseStationProductId(value), null, String(value));
  }
  assert.equal(getStationProductId('4', 256), 'IDR042');
  assert.equal(getStationProductId(106, 128), 'IDR1063');
  assert.equal(getStationProductId('71', 64), 'IDR714');
  assert.equal(getStationProductId('7', 64), null, 'Wyndham has no 64 km product');
  assert.equal(getStationProductId('4', 100), null);
  assert.equal(getStationProduct('IDR713').label, 'Sydney (Terrey Hills) 128 km');
  assert.equal(getStationProduct('IDR1063').label, 'Townsville 128 km');
  for (const value of ['IDR074', 'IDR151', 'IDR731', 'IDR04I', 'IDR999']) assert.equal(getStationProduct(value), null, value);
});

test('ranges come from the catalogue: four or three per radar, never assumed', () => {
  assert.deepEqual(getStationRanges('4'), [64, 128, 256, 512]);
  assert.deepEqual(getStationRanges('7'), [128, 256, 512]);
  assert.deepEqual(getStationRanges('15'), [], 'retired Dampier has none');
  assert.equal(getStationsWithProducts().length, RADAR_STATIONS.length);
  const counts = Object.values(STATION_RANGES_KM).map((ranges) => ranges.length);
  assert.ok(counts.every((count) => count === 3 || count === 4));
  assert.equal(counts.reduce((sum, count) => sum + count, 0), 253);
});

test('the default range is 128 km, else the nearest offered or publishing range', () => {
  assert.equal(getDefaultStationRange('4'), 128);
  assert.equal(getDefaultStationRange('7'), 128);
  assert.equal(getDefaultStationRange('4', new Set(['IDR042', 'IDR041'])), 256);
  assert.equal(getDefaultStationRange('4', new Set(['IDR044', 'IDR041'])), 64);
  assert.equal(getDefaultStationRange('8', new Set()), 128, 'nothing publishing: still the 128 km default');
  assert.equal(getDefaultStationRange('15'), null);
});

test('the card and the companion integration ship the same catalogue', () => {
  const companion = JSON.parse(readFileSync(new URL('../companion/custom_components/bom_radar_station/catalogue.json', import.meta.url)));
  const ranges = {};
  for (const [id, entry] of Object.entries(companion.products)) {
    assert.equal(getStationProduct(id)?.radiusKm, entry.radius_km, id);
    assert.equal(getStationProduct(id).radarId, entry.radar_id, id);
    assert.equal(getStationProduct(id).name, entry.name, id);
    (ranges[entry.radar_id] ??= []).push(entry.radius_km);
  }
  const sorted = Object.fromEntries(Object.entries(ranges).map(([id, list]) => [id, list.sort((a, b) => a - b)]));
  assert.deepEqual(sorted, JSON.parse(JSON.stringify(STATION_RANGES_KM)));
});

test('failed manifest requests are classified for the status label', () => {
  const hass = { config: { components: ['bom_radar_station'] } };
  assert.equal(classifyStationError({ status_code: 404, body: { code: 'unknown_product' } }, hass), 'unsupported');
  assert.equal(classifyStationError({ status_code: 404, body: { code: 'not_configured' } }, hass), 'missing');
  assert.equal(classifyStationError({ status_code: 404, body: '404: Not Found' }, { config: { components: [] } }), 'missing');
  assert.equal(classifyStationError({ status_code: 404, body: '404: Not Found' }, hass), 'outdated');
  assert.equal(classifyStationError({ status_code: 503, body: { code: 'busy' } }, hass), 'unavailable');
  assert.equal(classifyStationError(new TypeError('Failed to fetch'), hass), 'unavailable');
});

test('live availability is fetched once, shared and cached, and failures are not cached', async () => {
  clearStationCatalogueStatus();
  let calls = 0;
  let fail = true;
  const hass = {
    async callApi(method, path) {
      calls += 1;
      assert.equal(`${method} ${path}`, 'GET bom_radar_station/catalogue');
      if (fail) throw { status_code: 404, body: '404: Not Found' };
      return { schema: 1, checked: '2026-11-21T07:20:00Z', error: null,
        publishing: { IDR043: '2026-11-21T07:14:00Z', IDR713: '2026-11-21T07:15:00Z', IDR999: 'x' } };
    },
  };
  assert.equal(await fetchStationCatalogueStatus(hass, 0), null);
  fail = false;
  const [first, second] = await Promise.all([fetchStationCatalogueStatus(hass, 1), fetchStationCatalogueStatus(hass, 2)]);
  assert.equal(first, second);
  assert.deepEqual([...first.publishing].sort(), ['IDR043', 'IDR713']);
  assert.equal(calls, 2);
  await fetchStationCatalogueStatus(hass, 4 * 60_000);
  assert.equal(calls, 2, 'cached for five minutes');
  await fetchStationCatalogueStatus(hass, 6 * 60_000);
  assert.equal(calls, 3);
  assert.equal(await fetchStationCatalogueStatus(null), null);
  clearStationCatalogueStatus();
});

test('manifests are validated, de-duplicated and sorted by issued time', () => {
  const manifest = parseStationManifest({
    schema: 1,
    product: 'IDR043',
    status: 'ok',
    layers,
    frames: [
      { id: '202611210534', time: '2026-11-21T05:34:00Z' },
      { id: '202611210524', time: '2026-11-21T05:24:00Z' },
      { id: '202611210534', time: '2026-11-21T05:34:00Z' },
      { id: '202611210529', time: '2026-11-21T05:30:00Z' },
      { id: '../../etc', time: '2026-11-21T05:34:00Z' },
      { id: 202611210519, time: '2026-11-21T05:19:00Z' },
      null,
    ],
  }, product);
  assert.deepEqual(manifest.frames.map((frame) => frame.id), ['202611210524', '202611210534']);
  assert.equal(manifest.status, 'ok');
  assert.equal(manifest.hasLayers, true);

  assert.throws(() => parseStationManifest({ schema: 2, product: 'IDR043', frames: [] }, product));
  assert.throws(() => parseStationManifest({ schema: 1, product: 'IDR042', frames: [] }, product));
  assert.throws(() => parseStationManifest(null, product));
  // A manifest for another radar or range is never accepted for this card.
  assert.throws(() => parseStationManifest({ schema: 1, product: 'IDR043', radar_id: '71', frames: [] }, product));
  assert.throws(() => parseStationManifest({ schema: 1, product: 'IDR043', radius_km: 256, frames: [] }, product));
  assert.equal(parseStationManifest({ schema: 1, product: 'IDR043', radar_id: '4', radius_km: 128, status: 'loading' }, product).status, 'loading');
  assert.equal(parseStationManifest({ schema: 1, product: 'IDR043', status: 'weird' }, product).status, 'unavailable');
  // The overlay version goes into image URLs, so only a plain hex value is used.
  assert.equal(manifest.layersVersion, null, 'an older integration sends no overlay version');
  const versioned = (value) => parseStationManifest({ schema: 1, product: 'IDR043', layers_version: value }, product).layersVersion;
  assert.equal(versioned('0f3a9c'), '0f3a9c');
  for (const bad of ['../x', 'ABC', '', 7, 'a'.repeat(65)]) assert.equal(versioned(bad), null, String(bad));
});

test('station imagery is fresh only when ok, complete and within fifteen minutes', () => {
  const now = Date.parse('2026-11-21T05:40:00Z');
  const manifest = (status, time, withLayers = true) => parseStationManifest({
    schema: 1, product: 'IDR043', status, layers: withLayers ? layers : ['background'],
    frames: [{ id: time.replace(/[-:TZ]/g, '').slice(0, 12), time }],
  }, product);
  assert.equal(isStationManifestFresh(manifest('ok', '2026-11-21T05:34:00Z'), now), true);
  assert.equal(isStationManifestFresh(manifest('ok', '2026-11-21T05:25:00Z'), now), true, 'exactly fifteen minutes');
  assert.equal(isStationManifestFresh(manifest('ok', '2026-11-21T05:24:00Z'), now), false);
  assert.equal(isStationManifestFresh(manifest('stale', '2026-11-21T05:34:00Z'), now), false);
  assert.equal(isStationManifestFresh(manifest('ok', '2026-11-21T05:34:00Z', false), now), false);
  assert.equal(isStationManifestFresh(parseStationManifest({ schema: 1, product: 'IDR043', status: 'ok', layers, frames: [] }, product), now), false);
  assert.equal(STATION_STALE_MS, 15 * 60_000);
});

test('station images are shared between cards and failed requests are retried', async () => {
  clearSharedStationImages();
  const requests = [];
  let failNext = true;
  const hass = {
    async fetchWithAuth(path) {
      requests.push(path);
      if (failNext) {
        failNext = false;
        return { ok: false, status: 503 };
      }
      return { ok: true, status: 200, blob: async () => ({ path }) };
    },
  };
  const path = '/api/bom_radar_station/IDR043/frames/202611210534.png';
  await assert.rejects(fetchStationImage(hass, path), /503/);
  const [first, second] = await Promise.all([fetchStationImage(hass, path), fetchStationImage(hass, path)]);
  assert.equal(first, second);
  assert.equal(requests.length, 2, 'one failed attempt, then one shared successful request');

  for (let index = 0; index < 140; index += 1) await fetchStationImage(hass, `/api/bom_radar_station/IDR043/frames/x${index}.png`);
  await fetchStationImage(hass, path);
  assert.equal(requests.filter((request) => request === path).length, 3, 'the cache is bounded and evicts the oldest');
  clearSharedStationImages();
});

const flush = async () => {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
};

test('a deadline settles with the work, or rejects and releases it when the work hangs', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  assert.equal(await withStationDeadline(Promise.resolve('ok'), 1000, 'quick'), 'ok');
  let released = 0;
  const hung = withStationDeadline(new Promise(() => {}), 1000, 'Slow thing', () => { released += 1; });
  t.mock.timers.tick(999);
  await flush();
  assert.equal(released, 0);
  t.mock.timers.tick(1);
  await assert.rejects(hung, (error) => error instanceof StationTimeoutError && /Slow thing did not respond within 1 s/.test(error.message));
  assert.equal(released, 1);
  let answer;
  const late = withStationDeadline(new Promise((resolve) => { answer = resolve; }), 1000, 'late');
  t.mock.timers.tick(1000);
  await assert.rejects(late, StationTimeoutError);
  answer('too late');
  await flush();
});

test('a station image request that hangs is aborted and never handed to a later request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  clearSharedStationImages();
  const signals = [];
  let hang = true;
  const hass = {
    async fetchWithAuth(path, init) {
      signals.push(init?.signal);
      if (hang) return new Promise(() => {});
      return { ok: true, status: 200, blob: async () => ({ path }) };
    },
  };
  const path = '/api/bom_radar_station/IDR043/layers/locations.png';
  const first = fetchStationImage(hass, path);
  const sharing = fetchStationImage(hass, path);
  assert.equal(first, sharing, 'cards share a request in flight');
  await flush();
  t.mock.timers.tick(STATION_IMAGE_TIMEOUT_MS);
  await assert.rejects(first, StationTimeoutError);
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, true, 'the abandoned request is aborted');

  hang = false;
  const retry = fetchStationImage(hass, path);
  assert.notEqual(retry, first);
  assert.deepEqual(await retry, { path });
  assert.equal(signals.length, 2);
  clearSharedStationImages();
});

test('an image that fails to decode releases only its own request, never a newer one', async () => {
  clearSharedStationImages();
  let fetches = 0;
  const hass = { async fetchWithAuth() { fetches += 1; return { ok: true, status: 200, blob: async () => ({}) }; } };
  const path = '/api/bom_radar_station/IDR043/frames/202611210534.png';
  let failDecode;
  const image = { decode: () => new Promise((resolve, reject) => { failDecode = reject; }), naturalWidth: 512, naturalHeight: 512 };
  const originalUrl = globalThis.URL;
  globalThis.URL = class extends originalUrl {
    static createObjectURL() { return 'blob:test'; }
    static revokeObjectURL() {}
  };
  try {
    const broken = loadStationImage(hass, path, image, 512);
    await flush();
    clearSharedStationImages();
    const newer = fetchStationImage(hass, path);
    failDecode(new Error('EncodingError'));
    await assert.rejects(broken.ready, /EncodingError/);
    assert.equal(fetchStationImage(hass, path), newer, 'the newer request stays shared');
    assert.equal(fetches, 2);
  } finally {
    globalThis.URL = originalUrl;
    clearSharedStationImages();
  }
});

test('availability is unknown, not empty, when the integration could not list BOM, and is asked again sooner', async () => {
  clearStationCatalogueStatus();
  let calls = 0;
  let reply = { schema: 1, checked: '2026-11-21T07:20:00Z', error: 'TimeoutError: timed out', publishing: {} };
  const hass = { async callApi() { calls += 1; return reply; } };
  const unknown = await fetchStationCatalogueStatus(hass, 0);
  assert.equal(unknown.publishing, null, 'a failed listing is not "nothing is publishing"');
  assert.equal(unknown.error, 'TimeoutError: timed out');
  await fetchStationCatalogueStatus(hass, STATION_CATALOGUE_RETRY_MS - 1);
  assert.equal(calls, 1);
  reply = { schema: 1, checked: '2026-11-21T07:22:00Z', error: null, publishing: {} };
  const empty = await fetchStationCatalogueStatus(hass, STATION_CATALOGUE_RETRY_MS);
  assert.equal(calls, 2, 'unknown availability is cached for a minute, not five');
  assert.deepEqual([...empty.publishing], [], 'a successful empty listing really is nothing publishing');
  clearStationCatalogueStatus();
});

test('availability requests have a deadline and are cached per Home Assistant connection', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  clearStationCatalogueStatus();
  const calls = [];
  const connection = { id: 'server' };
  const hass = (conn, hang = false) => ({
    connection: conn,
    callApi() {
      calls.push(conn);
      return hang ? new Promise(() => {}) : Promise.resolve({ schema: 1, error: null, publishing: { IDR043: 'x' } });
    },
  });
  const hung = fetchStationCatalogueStatus(hass(connection, true), 0);
  await flush();
  t.mock.timers.tick(STATION_CATALOGUE_TIMEOUT_MS);
  assert.equal(await hung, null);
  const status = await fetchStationCatalogueStatus(hass(connection), 1);
  assert.equal(calls.length, 2, 'a timed-out request is not cached');
  assert.equal(await fetchStationCatalogueStatus(hass(connection), 2), status, 'a new hass snapshot shares the reply');
  const other = { id: 'other' };
  await fetchStationCatalogueStatus(hass(other), 3);
  assert.deepEqual(calls, [connection, connection, other], 'another connection asks for itself');
  clearStationCatalogueStatus();
});

test('switching range releases only this card’s interest in an integration image', async () => {
  clearSharedStationImages();
  let finish;
  let requestSignal;
  const hass = { fetchWithAuth(_path, { signal }) {
    requestSignal = signal;
    return new Promise(resolve => { finish = resolve; });
  } };
  const path = '/api/bom_radar_station/IDR043/layers/range.png';
  const first = loadStationImage(hass, path, {}, 512);
  const second = loadStationImage(hass, path, {}, 512);
  await flush();
  first.dispose();
  assert.equal(requestSignal.aborted, false);
  second.dispose();
  assert.equal(requestSignal.aborted, true);
  finish({ ok: true, blob: async () => ({}) });
  await Promise.all([assert.rejects(first.ready), assert.rejects(second.ready)]);
  clearSharedStationImages();
});
