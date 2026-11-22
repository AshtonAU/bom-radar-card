// Frame readiness against the real, pinned Leaflet 1.9.4 GridLayer. A minimal
// DOM stands in for the browser; tile layout, `_update`, keepBuffer retention
// and pruning are Leaflet's own code.
import assert from 'node:assert/strict';
import test from 'node:test';

import { TILE_FAILED, TILE_LOADED } from '../src/image-retry.js';
import {
  FRAME_FAILED,
  FRAME_PENDING,
  FRAME_READY,
  createShiftedTileBounds,
  getFrameStateFromTiles,
  getVisibleTileKeys,
} from '../src/radar-frames.js';

class FakeClassList {
  constructor() {
    this.names = new Set();
  }

  add(...names) {
    names.forEach((name) => this.names.add(name));
  }

  remove(...names) {
    names.forEach((name) => this.names.delete(name));
  }

  contains(name) {
    return this.names.has(name);
  }
}

class FakeElement {
  constructor(tagName, { fragment = false } = {}) {
    this.tagName = tagName.toUpperCase();
    this.fragment = fragment;
    this.style = {};
    this.dataset = {};
    this.attributes = {};
    this.children = [];
    this.parentNode = null;
    this.className = '';
    this.classList = new FakeClassList();
    this.clientWidth = 0;
    this.clientHeight = 0;
  }

  get firstChild() {
    return this.children[0] ?? null;
  }

  appendChild(child) {
    if (child.fragment) {
      for (const node of [...child.children]) this.appendChild(node);
      child.children = [];
      return child;
    }
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  insertBefore(child, reference) {
    child.parentNode?.removeChild(child);
    const index = reference ? this.children.indexOf(reference) : -1;
    child.parentNode = this;
    if (index < 0) this.children.push(child);
    else this.children.splice(index, 0, child);
    return child;
  }

  removeChild(child) {
    this.children = this.children.filter((node) => node !== child);
    child.parentNode = null;
    return child;
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  getAttribute(name) {
    return this.attributes[name] ?? null;
  }

  addEventListener() {}

  removeEventListener() {}
}

const document = {
  documentElement: new FakeElement('html'),
  createElement: (tagName) => new FakeElement(tagName),
  createDocumentFragment: () => new FakeElement('#fragment', { fragment: true }),
  addEventListener() {},
  removeEventListener() {},
};
globalThis.window = globalThis;
globalThis.document = document;
globalThis.devicePixelRatio = 1;
Object.defineProperty(globalThis, 'navigator', {
  value: { userAgent: 'node', platform: 'Linux x86_64' },
  configurable: true,
});

const L = await import('leaflet/dist/leaflet-src.esm.js');

const TILE_SIZE = 256;

function createMap() {
  const container = new FakeElement('div');
  container.clientWidth = 512;
  container.clientHeight = 256;
  return L.map(container, {
    center: [-33.87, 151.21],
    zoom: 7,
    zoomControl: false,
    attributionControl: false,
    trackResize: false,
    dragging: false,
    touchZoom: false,
    scrollWheelZoom: false,
    doubleClickZoom: false,
    boxZoom: false,
    keyboard: false,
  });
}

// A weather layer whose tiles the test completes by hand, recording outcomes
// on the tile element as the card does.
function addWeatherLayer(map, { shift = null, shiftBounds = Boolean(shift) } = {}) {
  const requests = new Map();
  const WeatherLayer = L.TileLayer.extend({
    ...(shiftBounds ? createShiftedTileBounds(L, () => shift) : {}),
    createTile(coords, done) {
      const tile = document.createElement('img');
      requests.set(this._tileCoordsToKey(coords), { tile, done });
      return tile;
    },
  });
  const layer = new WeatherLayer('');
  let tileEvents = 0;
  layer.on('tileloadstart', () => { tileEvents += 1; });
  layer.addTo(map);
  const finish = (key, outcome) => {
    const request = requests.get(key);
    assert.ok(request, `tile ${key} was never requested`);
    request.tile.dataset.bomTile = outcome;
    request.done(outcome === TILE_FAILED ? new Error('unavailable') : null, request.tile);
  };
  return {
    layer,
    requests,
    finish,
    get tileEvents() { return tileEvents; },
    state: () => getFrameStateFromTiles(layer._tiles, getVisibleTileKeys(layer), (tile) => tile.dataset.bomTile),
  };
}

const columnOf = (key) => Number(key.split(':')[0]);

test('a failed tile retained just offscreen by keepBuffer cannot invalidate the visible frame', () => {
  const map = createMap();
  const weather = addWeatherLayer(map);
  const initialKeys = getVisibleTileKeys(weather.layer);
  assert.ok(initialKeys.length >= 2);
  assert.deepEqual([...weather.requests.keys()].sort(), [...initialKeys].sort(),
    'the visible keys are exactly the tiles Leaflet requested for the view');

  const westColumn = Math.min(...initialKeys.map(columnOf));
  const failedKey = initialKeys.find((key) => columnOf(key) === westColumn);
  for (const key of initialKeys) weather.finish(key, key === failedKey ? TILE_FAILED : TILE_LOADED);
  assert.equal(weather.state(), FRAME_FAILED, 'a failed visible tile fails the frame');

  // Pan east until the failed tile's column is just off the west edge.
  const bounds = weather.layer._getTiledPixelBounds(map.getCenter());
  const offset = (westColumn + 1) * TILE_SIZE - Math.floor(bounds.min.x) + 1;
  map.panBy([offset, 0], { animate: false });

  const pannedKeys = getVisibleTileKeys(weather.layer);
  assert.equal(pannedKeys.includes(failedKey), false, 'the failed tile is offscreen');
  assert.equal(weather.layer._tiles[failedKey]?.current, true,
    'Leaflet still marks the offscreen tile current within its keep buffer');
  assert.equal(weather.state(), FRAME_PENDING, 'newly visible tiles are still loading');

  for (const key of pannedKeys) {
    if (weather.requests.get(key).tile.dataset.bomTile === undefined) weather.finish(key, TILE_LOADED);
  }
  assert.equal(weather.layer._tiles[failedKey]?.current, true, 'the failed tile is retained, not pruned');
  assert.equal(weather.state(), FRAME_READY, 'a completely loaded visible view is a usable frame');

  // Panning back reuses the retained tile without any tile event.
  const eventsBefore = weather.tileEvents;
  map.panBy([-offset, 0], { animate: false });
  assert.equal(weather.tileEvents, eventsBefore, 'Leaflet reports nothing when it reuses retained tiles');
  assert.ok(getVisibleTileKeys(weather.layer).includes(failedKey));
  assert.equal(weather.state(), FRAME_FAILED, 'the failure counts again once it is back in view');
  map.remove();
});

test('visible keys follow the tile zoom and are absent before the layer has a view', () => {
  const map = createMap();
  const weather = addWeatherLayer(map);
  assert.ok(getVisibleTileKeys(weather.layer).every((key) => key.endsWith(':7')));
  map.setZoom(8, { animate: false });
  const zoomedKeys = getVisibleTileKeys(weather.layer);
  assert.ok(zoomedKeys.length && zoomedKeys.every((key) => key.endsWith(':8')));
  assert.equal(weather.state(), FRAME_PENDING, 'tiles of the previous zoom do not make the new view ready');
  map.removeLayer(weather.layer);
  assert.equal(getVisibleTileKeys(weather.layer), null);
  assert.equal(getVisibleTileKeys(null), null);
  map.remove();
});

// BOM's z6 grid offset for the radar products (GoogleMapsCompatible_BoM): each
// tile image is drawn this many pixels from its Leaflet grid slot.
const BOM_Z6_SHIFT = { x: -127.686, y: 110.58 };

// Tiles whose drawn image overlaps the view, from Leaflet's own unshifted view
// bounds at the tile zoom.
function tilesDrawnOverView(layer, shift) {
  const view = L.TileLayer.prototype._getTiledPixelBounds.call(layer, layer._map.getCenter());
  const keys = [];
  const first = (edge, offset) => Math.floor((edge - offset) / TILE_SIZE) - 1;
  for (let y = first(view.min.y, shift.y); y * TILE_SIZE + shift.y < view.max.y; y += 1) {
    for (let x = first(view.min.x, shift.x); x * TILE_SIZE + shift.x < view.max.x; x += 1) {
      const left = x * TILE_SIZE + shift.x;
      const top = y * TILE_SIZE + shift.y;
      if (left + TILE_SIZE > view.min.x && top + TILE_SIZE > view.min.y) keys.push(`${x}:${y}:${layer._tileZoom}`);
    }
  }
  return keys.sort();
}

test('tiles drawn offset from the grid are requested and counted exactly where they cover the view', () => {
  const map = createMap();
  map.setZoom(6, { animate: false });
  const weather = addWeatherLayer(map, { shift: BOM_Z6_SHIFT });
  const unshifted = addWeatherLayer(map, { shift: BOM_Z6_SHIFT, shiftBounds: false });
  let unshiftedMismatches = 0;

  // Step the view across a whole tile in both directions so every edge case
  // of the half-tile shift is visited.
  for (let step = 0; step < 16; step += 1) {
    map.panBy([16, 16], { animate: false });
    const drawn = tilesDrawnOverView(weather.layer, BOM_Z6_SHIFT);
    const visible = [...getVisibleTileKeys(weather.layer)].sort();
    assert.deepEqual(visible, drawn, `step ${step}: the counted tiles are the ones drawn over the view`);
    for (const key of drawn) {
      assert.equal(weather.layer._tiles[key]?.current, true, `step ${step}: Leaflet requested ${key}`);
      if (weather.requests.get(key).tile.dataset.bomTile === undefined) weather.finish(key, TILE_LOADED);
    }
    assert.equal(weather.state(), FRAME_READY, `step ${step}: a fully drawn view is a usable frame`);
    if ([...getVisibleTileKeys(unshifted.layer)].sort().join() !== drawn.join()) unshiftedMismatches += 1;
  }
  assert.ok(unshiftedMismatches > 0, 'Leaflet alone tiles the unshifted grid, which misses shifted tiles');
  map.remove();
});

test('a failed tile drawn wholly offscreen by the grid shift cannot invalidate the frame', () => {
  const map = createMap();
  map.setZoom(6, { animate: false });
  // Find a view where Leaflet's unshifted range includes a column whose
  // shifted image lies entirely left of the view.
  const probe = addWeatherLayer(map, { shift: BOM_Z6_SHIFT, shiftBounds: false });
  let offscreenKey = null;
  for (let step = 0; step < 16 && !offscreenKey; step += 1) {
    map.panBy([16, 0], { animate: false });
    const drawn = new Set(tilesDrawnOverView(probe.layer, BOM_Z6_SHIFT));
    offscreenKey = getVisibleTileKeys(probe.layer).find((key) => !drawn.has(key)) ?? null;
  }
  assert.ok(offscreenKey, 'some view puts a requested tile wholly offscreen without the shift');
  for (const key of getVisibleTileKeys(probe.layer)) probe.finish(key, key === offscreenKey ? TILE_FAILED : TILE_LOADED);
  assert.equal(probe.state(), FRAME_FAILED, 'unshifted bounds let the offscreen failure fail the frame');

  const weather = addWeatherLayer(map, { shift: BOM_Z6_SHIFT });
  assert.equal(weather.requests.has(offscreenKey), false, 'the offscreen tile is not needed at all');
  for (const key of getVisibleTileKeys(weather.layer)) weather.finish(key, TILE_LOADED);
  assert.equal(weather.state(), FRAME_READY);
  map.remove();
});
