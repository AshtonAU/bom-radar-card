import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { rollup } from 'rollup';

import { BOM_LAYERS } from '../src/bom-layers.js';
import { bundleUiFont } from '../scripts/bundle-ui-font.mjs';
import { RADAR_STATIONS, getRadarStation } from '../src/radar-stations.js';
import { getStationProduct } from '../src/station-products.js';
import { searchRadarStations } from '../src/station-search.js';

const LEAFLET_TEST_MODULE_ID = '\0bom-radar-card-leaflet-test-double';

async function buildLifecycleBundle() {
  const bundle = await rollup({
    input: fileURLToPath(new URL('../src/bom-radar-card.js', import.meta.url)),
    plugins: [bundleUiFont(), {
      name: 'leaflet-lifecycle-test-boundary',
      resolveId(source) {
        return source === 'leaflet/dist/leaflet-src.esm.js' ? LEAFLET_TEST_MODULE_ID : null;
      },
      load(id) {
        if (id !== LEAFLET_TEST_MODULE_ID) return null;
        return `
          const leaflet = globalThis.__leafletTestDouble;
          export const TileLayer = leaflet.TileLayer;
          export const point = (...args) => leaflet.point(...args);
          export const bounds = (...args) => leaflet.bounds(...args);
          export const DomUtil = leaflet.DomUtil;
          export const DomEvent = leaflet.DomEvent;
          export const map = (...args) => leaflet.map(...args);
          export const tileLayer = (...args) => leaflet.tileLayer(...args);
          export const marker = (...args) => leaflet.marker(...args);
          export const divIcon = (...args) => leaflet.divIcon(...args);
          export const layerGroup = (...args) => leaflet.layerGroup(...args);
          export const canvas = (...args) => leaflet.canvas(...args);
          export const circleMarker = (...args) => leaflet.circleMarker(...args);
          export const circle = (...args) => leaflet.circle(...args);
          export const control = (...args) => leaflet.control(...args);
          control.zoom = (...args) => leaflet.control.zoom(...args);
        `;
      },
    }],
  });

  try {
    const { output } = await bundle.generate({ format: 'iife' });
    return output[0].code;
  } finally {
    await bundle.close();
  }
}

// Rollup resolves the card's real ESM dependency graph. Only Leaflet, the
// browser rendering boundary, is replaced so lifecycle behavior still runs
// through the card's public custom-element API without network or a fake copy
// of the card implementation.
const lifecycleBundle = await buildLifecycleBundle();

class FakeClassList {
  constructor(element) {
    this.element = element;
    this.classes = new Set();
  }

  _read() {
    this.classes = new Set(String(this.element.className || '').split(/\s+/).filter(Boolean));
  }

  _write() {
    this.element.className = [...this.classes].join(' ');
  }

  add(...classNames) {
    this._read();
    classNames.forEach((className) => this.classes.add(className));
    this._write();
  }

  remove(...classNames) {
    this._read();
    classNames.forEach((className) => this.classes.delete(className));
    this._write();
  }

  contains(className) {
    this._read();
    return this.classes.has(className);
  }

  toggle(className, force) {
    this._read();
    const shouldAdd = force ?? !this.classes.has(className);
    if (shouldAdd) this.classes.add(className);
    else this.classes.delete(className);
    this._write();
    return shouldAdd;
  }
}

function matchesSelector(element, selector) {
  if (selector.startsWith('#')) return element.id === selector.slice(1);
  if (selector.startsWith('.')) return selector.slice(1).split('.').every(name => element.classList.contains(name));
  return element.localName === selector.toLowerCase();
}

function decodeHtmlAttribute(value) {
  return String(value ?? '')
    .replaceAll('&quot;', '"')
    .replaceAll('&#039;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

function readHtmlAttribute(attributes, name) {
  return decodeHtmlAttribute(attributes.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? '');
}

function buildEditorControls(document, html) {
  const fragment = new FakeDocumentFragment(document);
  const selectPattern = /<select\b([^>]*\bid="[^"]+"[^>]*)>([\s\S]*?)<\/select>/g;
  const inputPattern = /<input\b([^>]*\bid="[^"]+"[^>]*)>/g;

  for (const match of html.matchAll(/<(ha-entit(?:y|ies)-picker)\b([^>]*\bid="[^"]+"[^>]*)>/g)) {
    const picker = document.createElement(match[1]);
    picker.id = readHtmlAttribute(match[2], 'id');
    fragment.appendChild(picker);
  }

  for (const match of html.matchAll(selectPattern)) {
    const [, attributes, options] = match;
    const select = document.createElement('select');
    select.id = readHtmlAttribute(attributes, 'id');
    const selectedOption = options.match(/<option\b([^>]*\bselected\b[^>]*)>/);
    const firstOption = options.match(/<option\b([^>]*)>/);
    select.value = readHtmlAttribute(selectedOption?.[1] ?? firstOption?.[1] ?? '', 'value');
    fragment.appendChild(select);
  }

  for (const match of html.matchAll(inputPattern)) {
    const attributes = match[1];
    const input = document.createElement('input');
    input.id = readHtmlAttribute(attributes, 'id');
    input.type = readHtmlAttribute(attributes, 'type');
    input.value = readHtmlAttribute(attributes, 'value');
    input.checked = /(?:^|\s)checked(?:\s|$)/.test(attributes);
    fragment.appendChild(input);
  }

  return fragment;
}

class FakeElement {
  constructor(localName = 'div', ownerDocument = null) {
    this.localName = localName.toLowerCase();
    this.tagName = localName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.parentNode = null;
    this.style = {
      setProperty(name, value) {
        this[name] = value;
      },
      removeProperty(name) {
        delete this[name];
      },
    };
    this.dataset = {};
    this.attributes = {};
    this.eventListeners = {};
    this.className = '';
    this.classList = new FakeClassList(this);
    this.id = '';
    this.alt = '';
    this.type = '';
    this.title = '';
    this.value = '';
    this.checked = false;
    this.src = '';
    this.textContent = '';
    this.clientWidth = 640;
    this.clientHeight = 400;
    this.isConnected = true;
    this._innerHTML = '';
  }

  get childNodes() {
    return this.children;
  }

  get firstChild() {
    return this.children[0] ?? null;
  }

  contains(element) {
    if (!element) return false;
    return this === element || this.children.some(child => child.contains(element));
  }

  focus(options) {
    this.focusOptions = options;
    this.ownerDocument.activeElement = this;
    let root = this;
    while (root.parentNode) root = root.parentNode;
    root.activeElement = this;
    this.focused = true;
  }

  matches(selector) {
    if (selector === ':focus-visible') return this.focusVisible === true;
    return matchesSelector(this, selector);
  }

  set innerHTML(value) {
    this._innerHTML = String(value ?? '');
    this.children.forEach((child) => { child.parentNode = null; });
    this.children = [];
    if (this.localName === '#shadow-root' && this._innerHTML.includes('<div class="editor">')) {
      this.appendChild(buildEditorControls(this.ownerDocument, this._innerHTML));
    }
  }

  get innerHTML() {
    return this._innerHTML;
  }

  appendChild(child) {
    return this.insertBefore(child, null);
  }

  insertBefore(child, referenceNode) {
    if (child.localName === '#document-fragment') {
      for (const fragmentChild of [...child.children]) {
        this.insertBefore(fragmentChild, referenceNode);
      }
      child.children = [];
      return child;
    }

    child.remove();
    child.parentNode = this;
    if (!child.ownerDocument) child.ownerDocument = this.ownerDocument;
    const referenceIndex = referenceNode ? this.children.indexOf(referenceNode) : -1;
    if (referenceIndex === -1) this.children.push(child);
    else this.children.splice(referenceIndex, 0, child);
    return child;
  }

  remove() {
    if (!this.parentNode) return;
    const index = this.parentNode.children.indexOf(this);
    if (index !== -1) this.parentNode.children.splice(index, 1);
    this.parentNode = null;
  }

  setAttribute(name, value) {
    const stringValue = String(value);
    this.attributes[name] = stringValue;
    if (name === 'id') this.id = stringValue;
    if (name === 'class') this.className = stringValue;
  }

  removeAttribute(name) {
    delete this.attributes[name];
  }

  getAttribute(name) {
    return this.attributes[name] ?? null;
  }

  addEventListener(type, listener) {
    this.eventListeners[type] ||= [];
    this.eventListeners[type].push(listener);
  }

  removeEventListener(type, listener) {
    this.eventListeners[type] = (this.eventListeners[type] || []).filter(value => value !== listener);
  }

  dispatchEvent(event) {
    const resolvedEvent = typeof event === 'string' ? { type: event } : event;
    for (const listener of this.eventListeners[resolvedEvent.type] || []) {
      listener.call(this, resolvedEvent);
    }
    return true;
  }

  setPointerCapture(pointerId) {
    this.capturedPointer = pointerId;
  }

  hasPointerCapture(pointerId) {
    return this.capturedPointer === pointerId;
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click', target: this });
  }

  getBoundingClientRect() {
    return {
      top: 0,
      bottom: this.clientHeight,
      left: 0,
      right: this.clientWidth,
      width: this.clientWidth,
      height: this.clientHeight,
    };
  }

  insertAdjacentHTML(position, html) {
    const element = this.ownerDocument.createElement(String(html).match(/<([a-z]+)/)?.[1] || 'div');
    const classMatch = String(html).match(/class="([^"]+)"/);
    if (classMatch) element.className = classMatch[1];
    element.innerHTML = html;
    const layerMatch = String(html).match(/data-layer="([^"]+)"/);
    if (layerMatch) element.dataset.layer = layerMatch[1];

    if (position === 'beforebegin' && this.parentNode) {
      this.parentNode.insertBefore(element, this);
    } else {
      this.appendChild(element);
    }
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector) {
    const matches = [];
    const visit = (element) => {
      if (matchesSelector(element, selector)) matches.push(element);
      element.children.forEach(visit);
    };
    this.children.forEach(visit);
    return matches;
  }
}

class FakeDocumentFragment extends FakeElement {
  constructor(ownerDocument) {
    super('#document-fragment', ownerDocument);
  }
}

function buildCardFragment(document, html) {
  const fragment = new FakeDocumentFragment(document);
  if (!html.includes('<ha-card')) return fragment;

  const style = document.createElement('style');
  const card = document.createElement('ha-card');
  const content = document.createElement('div');
  // The card's real class list, as rendered.
  content.className = html.match(/<div class="(card-content[^"]*)"/)?.[1] ?? 'card-content';

  const map = document.createElement('div');
  map.id = 'map';
  const heightMatch = html.match(/id="map" style="height: ([0-9]+)px"/);
  if (heightMatch) map.style.height = `${heightMatch[1]}px`;

  const loading = document.createElement('div');
  loading.id = 'loading';
  loading.className = 'loading-overlay';
  loading.innerHTML = '<div class="spinner"></div><div class="loading-text">Loading BOM weather data</div>';

  const announcement = document.createElement('div');
  announcement.id = 'radar-announcement';
  announcement.setAttribute('role', readHtmlAttribute(html.match(/<div([^>]*id="radar-announcement"[^>]*)>/)[1], 'role'));
  content.appendChild(announcement);
  content.appendChild(map);
  content.appendChild(loading);

  if (html.includes('id="play-btn"')) {
    const controls = document.createElement('div');
    controls.className = 'controls';
    const play = document.createElement('button');
    play.id = 'play-btn';
    play.innerHTML = html.match(/id="play-btn"[^>]*>([\s\S]*?)<\/button>/)?.[1] ?? '';
    const timeline = document.createElement('div');
    timeline.id = 'timeline';
    timeline.className = 'timeline';
    const attributes = html.match(/<div([^>]*id="timeline"[^>]*)>/)[1];
    for (const key of ['role', 'tabindex', 'aria-valuemin', 'aria-label']) {
      timeline.setAttribute(key, readHtmlAttribute(attributes, key));
    }
    const label = document.createElement('span');
    label.id = 'time-label';
    label.textContent = '--:--';
    controls.appendChild(play);
    controls.appendChild(timeline);
    controls.appendChild(label);
    content.appendChild(controls);
  }

  card.appendChild(content);
  fragment.appendChild(style);
  fragment.appendChild(card);
  return fragment;
}

class FakeTemplate extends FakeElement {
  constructor(ownerDocument) {
    super('template', ownerDocument);
    this.content = new FakeDocumentFragment(ownerDocument);
  }

  set innerHTML(value) {
    this._innerHTML = String(value ?? '');
    this.content = buildCardFragment(this.ownerDocument, this._innerHTML);
  }

  get innerHTML() {
    return this._innerHTML;
  }
}

class FakeShadowRoot extends FakeElement {
  constructor(ownerDocument) {
    super('#shadow-root', ownerDocument);
  }

  getElementById(id) {
    return this.querySelector(`#${id}`);
  }
}

let currentDocument = null;

class FakeHTMLElement extends FakeElement {
  constructor() {
    super('custom-element', currentDocument);
    this.isConnected = false;
  }

  attachShadow() {
    this.shadowRoot = new FakeShadowRoot(this.ownerDocument);
    return this.shadowRoot;
  }
}

// Weather tile <img> elements. Loads resolve through the harness tile
// responder: true loads, false errors, undefined stays pending, or a promise.
class FakeImageElement extends FakeElement {
  constructor(ownerDocument) {
    super('img', ownerDocument);
    this.onload = null;
    this.onerror = null;
  }

  get src() {
    return this.attributes.src ?? '';
  }

  set src(value) {
    const url = String(value);
    this.attributes.src = url;
    if (!url || url.startsWith('data:') || url.startsWith('blob:')) return;
    const requests = this.ownerDocument.tileRequests;
    const request = { image: this, url, index: requests.length };
    requests.push(request);
    Promise.resolve(this.ownerDocument.tileResponder(url, request)).then((available) => {
      if (available === undefined || this.attributes.src !== url) return;
      // An object response is an image of that size (classic radar images).
      if (available && typeof available === 'object') {
        this.naturalWidth = available.width;
        this.naturalHeight = available.height;
      }
      if (available) this.onload?.();
      else this.onerror?.();
    });
  }

  // Station images arrive as blob: URLs created from the companion's responses.
  decode() {
    if (this.naturalWidth && !this.src.startsWith('blob:')) return Promise.resolve();
    const blob = this.ownerDocument.objectUrls.get(this.attributes.src);
    if (!blob || blob.corrupt) return Promise.reject(new Error('EncodingError'));
    this.naturalWidth = blob.width;
    this.naturalHeight = blob.height;
    return Promise.resolve();
  }
}

class FakeDocument extends FakeElement {
  constructor() {
    super('#document', null);
    this.ownerDocument = this;
    this.head = new FakeElement('head', this);
    this.tileRequests = [];
    this.tileResponder = () => true;
    this.objectUrls = new Map();
    this.revokedObjectUrls = [];
  }

  createElement(localName) {
    if (localName === 'template') return new FakeTemplate(this);
    if (localName === 'img') return new FakeImageElement(this);
    return new FakeElement(localName, this);
  }
}

function createCustomElementsRegistry() {
  const constructors = new Map();
  const hiddenNextGets = new Set();
  const defineAttempts = [];

  return {
    defineAttempts,
    define(name, constructor) {
      defineAttempts.push(name);
      if (constructors.has(name)) throw new Error(`the name "${name}" has already been used`);
      constructors.set(name, constructor);
    },
    get(name) {
      if (hiddenNextGets.delete(name)) return undefined;
      return constructors.get(name);
    },
    hideNextGet(name) {
      hiddenNextGets.add(name);
    },
  };
}

function createScheduler() {
  let nextId = 1;
  const timeouts = new Map();
  const intervals = new Map();
  const animationFrames = new Map();

  return {
    timeouts,
    intervals,
    animationFrames,
    setTimeout(callback, delay = 0) {
      const id = nextId++;
      timeouts.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) {
      timeouts.delete(id);
    },
    setInterval(callback, delay = 0) {
      const id = nextId++;
      intervals.set(id, { callback, delay });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    requestAnimationFrame(callback) {
      const id = nextId++;
      animationFrames.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id) {
      animationFrames.delete(id);
    },
    flushAnimationFrames() {
      const queuedFrames = [...animationFrames.entries()];
      animationFrames.clear();
      queuedFrames.forEach(([, callback]) => callback(0));
    },
    runNextTimeout(delay) {
      const entry = [...timeouts.entries()].find(([, timer]) => timer.delay === delay);
      assert.ok(entry, `expected an active ${delay}ms timeout`);
      const [id, timer] = entry;
      timeouts.delete(id);
      timer.callback();
    },
    activeTimeoutDelays() {
      return [...timeouts.values()].map((timer) => timer.delay);
    },
  };
}

function createLeafletDouble(document, renderControlContainers = false) {
  const state = {
    maps: [],
    tileLayerCalls: [],
    tileLayerThrows: false,
    // Two in-bounds tiles near Sydney for both BOM tile matrix sets at z7.
    visibleTiles: [{ x: 117, y: 76, z: 7 }, { x: 118, y: 76, z: 7 }],
    mapSize: { x: 640, y: 400 },
    circles: [],
    markers: [],
    layerGroups: [],
  };

  class FakeMap {
    constructor(container, options) {
      this.container = container;
      this.options = options;
      this.layers = [];
      this.controls = [];
      this.events = {};
      this.panes = {};
      this.invalidateSizeCalls = 0;
      this.removed = false;
      if (renderControlContainers) {
        this.toolbar = document.createElement('div');
        this.toolbar.className = 'leaflet-top leaflet-right';
        container.appendChild(this.toolbar);
        if (options.attributionControl) {
          const credits = document.createElement('div');
          credits.className = 'leaflet-control-attribution';
          credits.clientWidth = 140;
          credits.clientHeight = 18;
          container.appendChild(credits);
        }
      }
      this.attributionControl = {
        attributions: [],
        setPrefix: () => {},
        addAttribution: (attribution) => this.attributionControl.attributions.push(attribution),
        removeAttribution: (attribution) => {
          this.attributionControl.attributions = this.attributionControl.attributions.filter(item => item !== attribution);
        },
      };
    }

    getZoom() {
      return this.options.zoom;
    }

    getSize() {
      return state.mapSize;
    }

    // The view itself is modelled by `state.visibleTiles`.
    getCenter() {
      return { lat: this.options.center?.[0] ?? 0, lng: this.options.center?.[1] ?? 0 };
    }

    fire(eventName) {
      for (const listener of [...(this.events[eventName] || [])]) listener({ type: eventName, target: this });
      return this;
    }

    off(eventName, listener) {
      this.events[eventName] = (this.events[eventName] || []).filter((candidate) => candidate !== listener);
      return this;
    }

    // Pan to a new tile range as Leaflet does: listeners registered before the
    // tile layers (the card's) run first, then each layer updates its tiles in
    // its own `moveend` handler.
    fakePan(coordsList) {
      state.visibleTiles = coordsList;
      this.fire('movestart');
      this.fire('move');
      this.fire('moveend');
      return this;
    }

    setZoom(zoom) {
      this.options.zoom = zoom;
      for (const listener of this.events.zoomend || []) listener({ target: this });
      return this;
    }

    getPane(name) {
      return this.panes[name] || null;
    }

    createPane(name) {
      const pane = { style: {} };
      this.panes[name] = pane;
      return pane;
    }

    on(eventNames, listener) {
      eventNames.split(/\s+/).forEach((eventName) => {
        this.events[eventName] ||= [];
        this.events[eventName].push(listener);
      });
      return this;
    }

    hasLayer(layer) {
      return this.layers.includes(layer);
    }

    removeLayer(layer) {
      this.layers = this.layers.filter((candidate) => candidate !== layer);
      if (layer?.fakeMoveEnd) this.off('moveend', layer.fakeMoveEnd);
      if (layer) layer._map = null;
      return this;
    }

    remove() {
      this.removed = true;
      this.layers = [];
    }

    invalidateSize() {
      this.invalidateSizeCalls += 1;
      return this;
    }

    panTo() {
      return this;
    }
  }

  // Mirrors the parts of Leaflet 1.9.4 GridLayer that the card relies on for
  // weather tiles: createTile/done, the `_tiles` cache with `current` flags
  // (kept for tiles within keepBuffer of the view), the visible tile range
  // internals, the moveend update and the
  // tileloadstart/tileload/tileerror/tileunload/load events.
  // test/leaflet-visible-tiles.test.mjs checks the same contract against the
  // real Leaflet.
  const TILE_SIZE = 256;
  const KEEP_BUFFER = 2;
  const fakePoint = (x, y) => ({ x, y, subtract: (other) => fakePoint(x - other.x, y - other.y) });
  const fakeBounds = (min, max) => ({ min, max });

  class FakeTileLayer {
    constructor(url = '', options = {}) {
      this.url = url;
      this.options = options;
      this.opacity = options.opacity ?? 1;
      this.listeners = {};
      this._tiles = {};
      this._fakeRange = null;
    }

    // The view lies inside the simulated tile range with half a tile to spare
    // on every side, so the card's shift of under half a tile for BOM's grid
    // offset maps it back onto exactly that range.
    _getTiledPixelBounds() {
      const range = this._fakeRange;
      const inset = TILE_SIZE / 2;
      return fakeBounds(
        fakePoint(range.min.x * TILE_SIZE + inset, range.min.y * TILE_SIZE + inset),
        fakePoint((range.max.x + 1) * TILE_SIZE - inset, (range.max.y + 1) * TILE_SIZE - inset),
      );
    }

    _pxBoundsToTileRange(bounds) {
      return {
        min: { x: Math.floor(bounds.min.x / TILE_SIZE), y: Math.floor(bounds.min.y / TILE_SIZE) },
        max: { x: Math.ceil(bounds.max.x / TILE_SIZE) - 1, y: Math.ceil(bounds.max.y / TILE_SIZE) - 1 },
      };
    }

    _isValidTile() {
      return true;
    }

    _tileCoordsToKey({ x, y, z }) {
      return `${x}:${y}:${z}`;
    }

    on(eventNames, listener) {
      eventNames.split(/\s+/).forEach((eventName) => {
        this.listeners[eventName] ||= [];
        this.listeners[eventName].push(listener);
      });
      return this;
    }

    fire(eventName, data = {}) {
      for (const listener of this.listeners[eventName] || []) listener({ type: eventName, target: this, ...data });
      return this;
    }

    addTo(map) {
      this._map = map;
      map.layers.push(this);
      if (typeof this.createTile === 'function') {
        this.fakeMoveEnd = () => this.fakeSetView(state.visibleTiles, { retainPrevious: true });
        map.on('moveend', this.fakeMoveEnd);
        this.fakeSetView(state.visibleTiles);
      }
      return this;
    }

    // Simulate Leaflet re-rendering the view (pan or zoom) with a new tile range.
    // Leaflet keeps tiles within keepBuffer of the view `current`; others stay
    // briefly (non-current) before pruning, and pruned tiles have their request
    // cancelled by resetting `src`.
    fakeSetView(coordsList, { retainPrevious = false } = {}) {
      const keys = new Set(coordsList.map(({ x, y, z }) => `${x}:${y}:${z}`));
      const xs = coordsList.map(({ x }) => x);
      const ys = coordsList.map(({ y }) => y);
      this._tileZoom = coordsList[0]?.z;
      this._fakeRange = coordsList.length ? {
        min: { x: Math.min(...xs), y: Math.min(...ys) },
        max: { x: Math.max(...xs), y: Math.max(...ys) },
      } : null;
      const range = this._fakeRange;
      const withinKeepBuffer = ({ x, y, z }) => range && z === this._tileZoom &&
        x >= range.min.x - KEEP_BUFFER && x <= range.max.x + KEEP_BUFFER &&
        y >= range.min.y - KEEP_BUFFER && y <= range.max.y + KEEP_BUFFER;
      for (const [key, tile] of Object.entries(this._tiles)) {
        tile.current = keys.has(key) || withinKeepBuffer(tile.coords);
        if (!tile.current && !retainPrevious) {
          tile.el.setAttribute?.('src', 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=');
          delete this._tiles[key];
          this.fire('tileunload', { tile: tile.el, coords: tile.coords });
        }
      }
      for (const coords of coordsList) {
        const key = `${coords.x}:${coords.y}:${coords.z}`;
        if (this._tiles[key]) continue;
        const el = this.createTile({ ...coords }, (error, tile) => this.fakeTileReady(key, error, tile));
        this._tiles[key] = { el, coords, current: true };
        this.fire('tileloadstart', { tile: el, coords });
      }
    }

    fakeTileReady(key, error, tileElement) {
      if (error) this.fire('tileerror', { error, tile: tileElement });
      const tile = this._tiles[key];
      if (!tile) return;
      tile.loaded = Date.now();
      if (!error) this.fire('tileload', { tile: tile.el });
      if (Object.values(this._tiles).every((candidate) => candidate.loaded)) this.fire('load');
    }

    setOpacity(opacity) {
      this.opacity = opacity;
      return this;
    }

    bringToFront() {
      return this;
    }
  }

  function control() {
    return {
      addTo(map) {
        this._container = this.onAdd?.(map) ?? null;
        if (this._container && map.toolbar) map.toolbar.appendChild(this._container);
        map.controls.push(this);
        return this;
      },
    };
  }

  control.zoom = () => ({
    addTo(map) {
      map.controls.push(this);
      return this;
    },
  });

  const leaflet = {
    map(container, options) {
      const map = new FakeMap(container, options);
      state.maps.push(map);
      return map;
    },
    tileLayer(url, options) {
      state.tileLayerCalls.push({ url, options });
      if (state.tileLayerThrows) throw new Error('tile layer failed');
      return new FakeTileLayer(url, options);
    },
    point: fakePoint,
    bounds: fakeBounds,
    TileLayer: {
      prototype: FakeTileLayer.prototype,
      extend(prototype) {
        class ExtendedTileLayer extends FakeTileLayer {}
        Object.assign(ExtendedTileLayer.prototype, prototype);
        return ExtendedTileLayer;
      },
    },
    control,
    marker(latlng, options = {}) {
      const marker = {
        latlng,
        options,
        setLatLng(next) {
          this.latlng = next;
          return this;
        },
        addTo(map) {
          if (typeof map.addLayer === 'function') map.addLayer(marker);
          else map.layers.push(marker);
          marker._map = map;
          return marker;
        },
      };
      state.markers.push(marker);
      return marker;
    },
    divIcon(options) {
      return options;
    },
    layerGroup(layers = []) {
      const members = [...layers];
      const group = {
        layers: members,
        addTo(map) {
          group._map = map;
          map.layers.push(group);
          return group;
        },
        addLayer(layer) {
          members.push(layer);
          return group;
        },
        removeLayer(layer) {
          const index = members.indexOf(layer);
          if (index !== -1) members.splice(index, 1);
          return group;
        },
      };
      group.remove = () => {
        if (group._map) group._map.removeLayer(group);
        group._map = null;
        return group;
      };
      state.layerGroups.push(group);
      return group;
    },
    circle(latlng, options = {}) {
      const circle = {
        latlng,
        options,
        addTo(group) {
          group.addLayer(circle);
          circle._map = group;
          return circle;
        },
      };
      state.circles.push(circle);
      return circle;
    },
    canvas() {
      return { _ctx: {}, _redraw() {} };
    },
    circleMarker() {
      return { setStyle() {}, setRadius() {} };
    },
    DomUtil: {
      create(localName, className, parent) {
        const element = document.createElement(localName);
        element.className = className || '';
        parent?.appendChild(element);
        return element;
      },
    },
    DomEvent: {
      disableClickPropagation() {},
      disableScrollPropagation() {},
      on(element, eventName, listener) {
        element.addEventListener(eventName, listener);
      },
      stop() {},
    },
  };

  return { leaflet, state };
}

function createWindow() {
  const listeners = {};
  return {
    customCards: [],
    innerWidth: 1024,
    innerHeight: 768,
    addEventListener(type, listener) {
      listeners[type] ||= new Set();
      listeners[type].add(listener);
    },
    removeEventListener(type, listener) {
      listeners[type]?.delete(listener);
    },
    listenerCount(type) {
      return listeners[type]?.size ?? 0;
    },
    dispatchEvent(event) {
      for (const listener of listeners[event.type] || []) listener(event);
    },
    matchMedia() {
      return { matches: false };
    },
  };
}

function evaluateLifecycleBundle(sandbox) {
  new vm.Script(lifecycleBundle, { filename: 'bom-radar-card.lifecycle-bundle.js' }).runInContext(sandbox);
}

// BOM's classic radar pages are unreachable unless a test serves them.
const CLASSIC_SITE = 'https://reg.bom.gov.au/';

function createHarness({
  tileLayerThrows = false,
  imageResponder = (url) => !url.startsWith(CLASSIC_SITE),
  tileResponder = () => true,
  renderControlContainers = false,
} = {}) {
  const document = new FakeDocument();
  document.tileResponder = tileResponder;
  currentDocument = document;
  const customElements = createCustomElementsRegistry();
  const scheduler = createScheduler();
  const window = createWindow();
  const { leaflet, state: leafletState } = createLeafletDouble(document, renderControlContainers);
  leafletState.tileLayerThrows = tileLayerThrows;
  const consoleMessages = { info: [], warn: [], error: [] };
  const observerState = { resize: [], intersection: [] };
  const imageProbeState = { requests: [] };

  class FakeImage {
    constructor() {
      this.naturalWidth = 0;
      this.naturalHeight = 0;
      this.onload = null;
      this.onerror = null;
      this._src = '';
    }

    set src(value) {
      this._src = String(value);
      const request = { image: this, url: this._src };
      imageProbeState.requests.push(request);
      const response = imageResponder(request.url, imageProbeState.requests.length - 1);
      Promise.resolve(response).then((available) => {
        if (available === undefined) return;
        if (available) {
          this.naturalWidth = 256;
          this.naturalHeight = 256;
          this.onload?.();
        } else {
          this.onerror?.();
        }
      });
    }

    removeAttribute(name) {
      if (name === 'src') this._src = '';
    }

    get src() {
      return this._src;
    }
  }

  class FakeResizeObserver {
    constructor(callback) {
      this.callback = callback;
      this.disconnected = false;
      this.observations = [];
      observerState.resize.push(this);
    }

    observe(target, options) {
      this.observations.push({ target, options });
    }

    disconnect() {
      this.disconnected = true;
    }
  }

  class FakeIntersectionObserver {
    constructor(callback) {
      this.callback = callback;
      this.disconnected = false;
      this.observations = [];
      observerState.intersection.push(this);
    }

    observe(target) {
      this.observations.push(target);
    }

    disconnect() {
      this.disconnected = true;
    }
  }

  class FakeCustomEvent {
    constructor(type, options = {}) {
      this.type = type;
      Object.assign(this, options);
    }
  }

  const sandbox = vm.createContext({
    AbortController, AbortSignal,
    __leafletTestDouble: leaflet,
    window,
    document,
    getComputedStyle: () => ({ columnGap: '3px' }),
    Image: FakeImage,
    customElements,
    HTMLElement: FakeHTMLElement,
    ResizeObserver: FakeResizeObserver,
    IntersectionObserver: FakeIntersectionObserver,
    CustomEvent: FakeCustomEvent,
    URL: class extends URL {
      static createObjectURL(blob) {
        const url = `blob:fake/${document.objectUrls.size + document.revokedObjectUrls.length + 1}`;
        document.objectUrls.set(url, blob);
        return url;
      }

      static revokeObjectURL(url) {
        document.objectUrls.delete(url);
        document.revokedObjectUrls.push(url);
      }
    },
    console: {
      info: (...args) => consoleMessages.info.push(args),
      warn: (...args) => consoleMessages.warn.push(args),
      error: (...args) => consoleMessages.error.push(args),
    },
    setTimeout: (callback, delay) => scheduler.setTimeout(callback, delay),
    clearTimeout: (id) => scheduler.clearTimeout(id),
    setInterval: (callback, delay) => scheduler.setInterval(callback, delay),
    clearInterval: (id) => scheduler.clearInterval(id),
    requestAnimationFrame: (callback) => scheduler.requestAnimationFrame(callback),
    cancelAnimationFrame: (id) => scheduler.cancelAnimationFrame(id),
  });

  evaluateLifecycleBundle(sandbox);

  return {
    Card: customElements.get('bom-radar-card'),
    Editor: customElements.get('bom-radar-card-editor'),
    consoleMessages,
    customElements,
    document,
    imageProbeState,
    leafletState,
    observerState,
    sandbox,
    scheduler,
    tileRequests: document.tileRequests,
    window,
  };
}

function issueConfig(overrides = {}) {
  return {
    layer: 'reflectivity',
    zoom_level: 7,
    map_height: 400,
    basemap_provider: 'bom',
    basemap_style: 'dark',
    frame_delay: 500,
    restart_delay: 1500,
    frame_count: 9,
    show_marker: false,
    show_zoom: false,
    show_recenter: false,
    show_layer_switcher: false,
    show_legend: false,
    show_attribution: false,
    show_lightning: false,
    ...overrides,
  };
}

function issueHass(states = {}) {
  return {
    config: { latitude: -27.55, longitude: 153.08 },
    states,
  };
}

function setConnected(card, isConnected) {
  card.isConnected = isConnected;
  if (isConnected) card.connectedCallback();
  else card.disconnectedCallback();
}

async function flushUntil(predicate, message = 'condition was not met') {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await Promise.resolve();
    if (predicate()) return;
  }
  assert.ok(predicate(), message);
}

function timeline(card) {
  return card.shadowRoot.getElementById('timeline');
}

function scrubToFrame(card, index) {
  const slider = timeline(card);
  const clientX = (index + 0.5) * slider.clientWidth / slider.children.length;
  slider.dispatchEvent({ type: 'pointerdown', pointerId: 1, isPrimary: true, button: 0, clientX });
}

function pressSliderKey(card, key) {
  timeline(card).dispatchEvent({ type: 'keydown', key, preventDefault() {} });
}

function activeFrameIndex(card) {
  return timeline(card).children.findIndex((frame) => frame.classList.contains('active'));
}

async function initializeCard(harness, config, hass = issueHass()) {
  const card = new harness.Card();
  card.setConfig(config);
  card.hass = hass;
  setConnected(card, true);
  await flushUntil(() => timeline(card)?.children.length === config.frame_count);
  return card;
}

test('initializes after Home Assistant sets config and hass while the card is disconnected', async () => {
  const harness = createHarness();
  const card = new harness.Card();

  card.setConfig(issueConfig());
  card.hass = issueHass();
  assert.equal(harness.leafletState.maps.length, 0);

  setConnected(card, true);
  await flushUntil(() => timeline(card)?.children.length === 9);

  assert.equal(harness.leafletState.maps.length, 1);
  assert.equal(timeline(card).children.length, 9);
  assert.equal(harness.imageProbeState.requests.length, 2);
  for (const { url } of harness.imageProbeState.requests) {
    const probeUrl = new URL(url);
    assert.equal(probeUrl.searchParams.get('TILEMATRIXSET'), 'GoogleMapsCompatible_BoM');
    assert.equal(probeUrl.searchParams.get('TILEMATRIX'), '0');
    assert.equal(probeUrl.searchParams.get('TILEROW'), '0');
    assert.equal(probeUrl.searchParams.get('TILECOL'), '0');
  }
  assert.equal(card.shadowRoot.getElementById('loading').classList.contains('hidden'), true);
  assert.ok(harness.leafletState.maps[0].invalidateSizeCalls >= 1);

  setConnected(card, false);
});

test('waits for both config and hass when the card is connected first', async () => {
  const harness = createHarness();
  const card = new harness.Card();

  setConnected(card, true);
  card.setConfig(issueConfig());
  assert.equal(harness.leafletState.maps.length, 0);

  card.hass = issueHass();
  await flushUntil(() => timeline(card)?.children.length === 9);

  assert.equal(harness.leafletState.maps.length, 1);
  assert.equal(timeline(card).children.length, 9);

  setConnected(card, false);
});

test('disconnects and reconnects through a full Home Assistant view lifecycle', async () => {
  const harness = createHarness();
  const card = new harness.Card();
  card.setConfig(issueConfig());
  card.hass = issueHass();
  setConnected(card, true);
  await flushUntil(() => timeline(card)?.children.length === 9);

  const firstMap = harness.leafletState.maps[0];
  const firstResizeObserver = harness.observerState.resize[0];
  const firstIntersectionObserver = harness.observerState.intersection[0];
  const firstMapInvalidations = firstMap.invalidateSizeCalls;
  assert.equal(harness.window.listenerCount('resize'), 1);
  assert.equal(harness.scheduler.intervals.size, 1);
  assert.ok(harness.scheduler.activeTimeoutDelays().includes(500));
  assert.equal(firstResizeObserver.disconnected, false);
  assert.equal(firstIntersectionObserver.disconnected, false);

  setConnected(card, false);
  assert.equal(firstMap.removed, true);
  assert.equal(harness.window.listenerCount('resize'), 0);
  assert.equal(harness.scheduler.intervals.size, 0);
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(500), false);
  assert.equal(firstResizeObserver.disconnected, true);
  assert.equal(firstIntersectionObserver.disconnected, true);

  harness.scheduler.flushAnimationFrames();
  assert.equal(firstMap.invalidateSizeCalls, firstMapInvalidations);

  setConnected(card, true);
  await flushUntil(() => harness.leafletState.maps.length === 2 && timeline(card)?.children.length === 9);

  const secondMap = harness.leafletState.maps[1];
  const secondResizeObserver = harness.observerState.resize[1];
  const secondIntersectionObserver = harness.observerState.intersection[1];
  assert.notEqual(secondMap, firstMap);
  assert.equal(timeline(card).children.length, 9);
  assert.equal(harness.window.listenerCount('resize'), 1);
  assert.equal(harness.scheduler.intervals.size, 1);
  assert.ok(harness.scheduler.activeTimeoutDelays().includes(500));
  assert.equal(secondResizeObserver.disconnected, false);
  assert.equal(secondIntersectionObserver.disconnected, false);

  const secondMapInvalidations = secondMap.invalidateSizeCalls;

  setConnected(card, false);
  assert.equal(secondMap.removed, true);
  assert.equal(harness.window.listenerCount('resize'), 0);
  assert.equal(harness.scheduler.intervals.size, 0);
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(500), false);
  assert.equal(secondResizeObserver.disconnected, true);
  assert.equal(secondIntersectionObserver.disconnected, true);
  harness.scheduler.flushAnimationFrames();
  assert.equal(secondMap.invalidateSizeCalls, secondMapInvalidations);
});

test('does not finish an initialization after the card disconnects', async () => {
  const harness = createHarness();
  const card = new harness.Card();
  card.setConfig(issueConfig());
  setConnected(card, true);

  card.hass = issueHass();
  const abandonedMap = harness.leafletState.maps[0];
  assert.ok(abandonedMap, 'map creation begins synchronously');

  setConnected(card, false);
  await flushUntil(() => abandonedMap.removed);
  for (let attempt = 0; attempt < 10; attempt += 1) await Promise.resolve();

  assert.equal(harness.leafletState.maps.length, 1);
  assert.equal(abandonedMap.layers.length, 0);
  assert.equal(timeline(card).children.length, 0);
  assert.equal(harness.window.listenerCount('resize'), 0);
  assert.equal(harness.scheduler.intervals.size, 0);
});

test('suppresses stale radar completion across an immediate disconnect and reconnect', async () => {
  const harness = createHarness();
  const card = new harness.Card();
  card.setConfig(issueConfig());
  setConnected(card, true);

  card.hass = issueHass();
  const firstMap = harness.leafletState.maps[0];
  assert.ok(firstMap, 'the first map is created before radar timestamps resolve');

  setConnected(card, false);
  setConnected(card, true);
  const secondMap = harness.leafletState.maps[1];
  assert.ok(secondMap, 'reconnect starts a fresh initialization');

  await flushUntil(() => timeline(card)?.children.length === 9);

  assert.equal(firstMap.removed, true);
  assert.equal(firstMap.layers.length, 0);
  assert.equal(secondMap.removed, false);
  assert.equal(timeline(card).children.length, 9);
  assert.equal(secondMap.layers.length, 10, 'one basemap plus nine current radar frames');

  setConnected(card, false);
});

test('corrects a confirmed forecast rollover with z0 probes while preserving seven frames', async () => {
  const probeResults = [true, false, false, true];
  const harness = createHarness({
    imageResponder: (_url, index) => probeResults[index],
  });
  const card = new harness.Card();
  card.setConfig(issueConfig({ layer: 'forecast_rain_chance_daily', frame_count: 9 }));
  card.hass = issueHass();
  setConnected(card, true);
  await flushUntil(() => timeline(card)?.children.length === 7);

  assert.equal(harness.imageProbeState.requests.length, 4);
  const probeUrls = harness.imageProbeState.requests.map(({ url }) => new URL(url));
  for (const url of probeUrls) {
    assert.equal(url.searchParams.get('TILEMATRIXSET'), 'GoogleMapsCompatible_BoM_ADFD');
    assert.equal(url.searchParams.get('TILEMATRIX'), '0');
    assert.equal(url.searchParams.get('TILEROW'), '0');
    assert.equal(url.searchParams.get('TILECOL'), '0');
  }

  const nominalFirst = probeUrls[0].searchParams.get('time');
  const nominalLast = probeUrls[1].searchParams.get('time');
  const replacement = probeUrls[3].searchParams.get('time');
  assert.equal(probeUrls[2].searchParams.get('time'), nominalLast, 'the failed boundary is retried once');
  assert.equal(Date.parse(nominalFirst) - Date.parse(replacement), 24 * 60 * 60 * 1000);
  assert.equal(card._timestamps.length, 7);
  assert.equal(card._timestamps[0], replacement);
  assert.equal(card._timestamps[1], nominalFirst);
  assert.equal(card._timestamps.at(-1), new Date(Date.parse(nominalLast) - 24 * 60 * 60 * 1000)
    .toISOString().replace('.000Z', 'Z'));

  setConnected(card, false);
});

test('keeps old layers visible and commits only the newest overlapping same-layer refresh', async () => {
  let deferDailyProbes = false;
  const pendingProbeResolutions = [];
  const harness = createHarness({
    imageResponder: (url) => {
      if (!deferDailyProbes || !url.includes(BOM_LAYERS.forecast_rain_chance_daily.id)) return true;
      return new Promise((resolve) => pendingProbeResolutions.push(resolve));
    },
  });
  const card = new harness.Card();
  card.setConfig(issueConfig({ show_layer_label: true, show_layer_switcher: true }));
  card.hass = issueHass();
  setConnected(card, true);
  await flushUntil(() => timeline(card)?.children.length === 9);

  const originalLayers = [...card._radarLayers];
  const originalTimestamps = [...card._timestamps];
  deferDailyProbes = true;
  const firstRefresh = card._setLayer('forecast_rain_chance_daily');
  await flushUntil(() => pendingProbeResolutions.length === 2, 'daily boundary probes did not start');

  assert.equal(card._radarLayers.length, originalLayers.length);
  assert.ok(card._radarLayers.every((layer, index) => layer === originalLayers[index]),
    'the current frames remain mounted while probes run');
  assert.equal(JSON.stringify(card._timestamps), JSON.stringify(originalTimestamps));

  const secondRefresh = card._refreshData();
  await flushUntil(() => pendingProbeResolutions.length === 2, 'overlap should share in-flight probes');
  pendingProbeResolutions.forEach((resolve) => resolve(true));
  await firstRefresh;
  await secondRefresh;

  assert.equal(card._config.layer, 'forecast_rain_chance_daily');
  assert.equal(card._committedRadarLayerKey, 'forecast_rain_chance_daily');
  assert.equal(card._timestamps.length, 7);
  assert.equal(card._radarLayers.length, 7);
  assert.ok(originalLayers.every((layer) => !card._map.layers.includes(layer)));
  assert.equal(card._map.layers.length, 8, 'one basemap plus seven current forecast frames');
  assert.equal(card._layerSwitcher.button.title, 'Weather layer · Chance of rain · daily');
  assert.match(card.shadowRoot.querySelector('.layer-badge').innerHTML, /Chance of rain · daily/);
  assert.match(timeline(card).getAttribute('aria-valuetext'), /(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)/, 'the committed daily product owns timeline formatting');
  assert.equal(harness.scheduler.activeTimeoutDelays().filter((delay) => delay === 500).length, 1);

  setConnected(card, false);
});

test('discards an A-to-B completion after the card switches back to A', async () => {
  let deferDailyProbes = false;
  const pendingProbeResolutions = [];
  const harness = createHarness({
    imageResponder: (url) => {
      if (!deferDailyProbes || !url.includes(BOM_LAYERS.forecast_rain_chance_daily.id)) return true;
      return new Promise((resolve) => pendingProbeResolutions.push(resolve));
    },
  });
  const card = new harness.Card();
  card.setConfig(issueConfig());
  card.hass = issueHass();
  setConnected(card, true);
  await flushUntil(() => timeline(card)?.children.length === 9);
  const reflectivityTimestamps = [...card._timestamps];

  deferDailyProbes = true;
  const switchToDaily = card._setLayer('forecast_rain_chance_daily');
  await flushUntil(() => pendingProbeResolutions.length === 2, 'daily boundary probes did not start');
  const switchBack = card._setLayer('reflectivity');
  await switchBack;

  pendingProbeResolutions.forEach((resolve) => resolve(true));
  await switchToDaily;

  assert.equal(card._config.layer, 'reflectivity');
  assert.equal(JSON.stringify(card._timestamps), JSON.stringify(reflectivityTimestamps));
  assert.equal(card._radarLayers.length, 9);
  assert.equal(card._map.layers.length, 10, 'one basemap plus the current nine reflectivity frames');
  assert.equal(harness.scheduler.activeTimeoutDelays().filter((delay) => delay === 500).length, 1);

  setConnected(card, false);
});

test('offers and manages the opt-in radar coverage layer only for supported radar products', async () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  editor.setConfig({ layer: 'reflectivity' });
  assert.match(editor.shadowRoot.innerHTML, /id="show_radar_coverage"/);
  editor.setConfig({ layer: 'air_temperature', show_radar_coverage: true });
  assert.doesNotMatch(editor.shadowRoot.innerHTML, /id="show_radar_coverage"/);

  const card = new harness.Card();
  card.setConfig(issueConfig({ show_radar_coverage: true, allow_overzoom: true }));
  card.hass = issueHass();
  setConnected(card, true);
  await flushUntil(() => timeline(card)?.children.length === 9 && card._radarCoverageLayer);

  const firstCoverageLayer = card._radarCoverageLayer;
  const coverageCalls = () => harness.leafletState.tileLayerCalls
    .filter(({ url }) => url.includes('/radar_coverage/MapServer/tile/'));
  assert.equal(coverageCalls().length, 1);
  assert.equal(firstCoverageLayer.options.maxNativeZoom, 10);
  assert.equal(firstCoverageLayer.options.maxZoom, 10);
  assert.equal(card._map.panes.bomRadarCoveragePane.style.zIndex, '350');
  assert.equal(card._map.panes.bomRadarCoveragePane.style.pointerEvents, 'none');

  await card._setLayer('air_temperature');
  assert.equal(card._radarCoverageLayer, null);
  assert.equal(card._map.hasLayer(firstCoverageLayer), false);

  await card._setLayer('rain_rate');
  assert.ok(card._radarCoverageLayer);
  assert.notEqual(card._radarCoverageLayer, firstCoverageLayer);
  assert.equal(coverageCalls().length, 2);
  card._syncRadarCoverageLayer();
  assert.equal(coverageCalls().length, 2, 'repeated sync does not duplicate the coverage layer');

  const map = card._map;
  setConnected(card, false);
  assert.equal(card._radarCoverageLayer, null);
  assert.equal(map.layers.length, 0);
});

test('keeps radar and coverage consistent while a supported layer switch is pending', async () => {
  let deferDailyProbes = false;
  const pendingProbeResolutions = [];
  const harness = createHarness({
    imageResponder: (url) => {
      if (!deferDailyProbes || !url.includes(BOM_LAYERS.forecast_rain_chance_daily.id)) return true;
      return new Promise((resolve) => pendingProbeResolutions.push(resolve));
    },
  });
  const card = new harness.Card();
  card.setConfig(issueConfig({ show_radar_coverage: true }));
  card.hass = issueHass();
  setConnected(card, true);
  await flushUntil(() => card._radarCoverageLayer && timeline(card)?.children.length === 9);

  const oldCoverage = card._radarCoverageLayer;
  const oldLayers = [...card._radarLayers];
  deferDailyProbes = true;
  const switchLayer = card._setLayer('forecast_rain_chance_daily');
  await flushUntil(() => pendingProbeResolutions.length === 2);

  assert.equal(card._radarCoverageLayer, oldCoverage);
  assert.ok(card._radarLayers.every((layer, index) => layer === oldLayers[index]));
  pendingProbeResolutions.forEach((resolve) => resolve(true));
  await switchLayer;

  assert.equal(card._radarCoverageLayer, null);
  assert.equal(card._radarLayers.length, 7);
  assert.ok(oldLayers.every((layer) => !card._map.hasLayer(layer)));

  setConnected(card, false);
});

test('leaves the previous radar layers mounted if a refresh replacement throws', async () => {
  const harness = createHarness();
  const card = new harness.Card();
  card.setConfig(issueConfig());
  card.hass = issueHass();
  setConnected(card, true);
  await flushUntil(() => timeline(card)?.children.length === 9);

  const originalLayers = [...card._radarLayers];
  const originalTimestamps = [...card._timestamps];
  const originalMapLayers = [...card._map.layers];
  const originalTileLayerExtend = harness.sandbox.__leafletTestDouble.TileLayer.extend;
  let partiallyAddedLayer = null;
  harness.sandbox.__leafletTestDouble.TileLayer.extend = (prototype) => class extends originalTileLayerExtend(prototype) {
    addTo(map) {
      partiallyAddedLayer = this;
      map.layers.push(this);
      throw new Error('tile layer add failed');
    }
  };
  try {
    await card._refreshData();
  } finally {
    harness.sandbox.__leafletTestDouble.TileLayer.extend = originalTileLayerExtend;
  }

  assert.equal(card._radarLayers.length, originalLayers.length);
  assert.ok(card._radarLayers.every((layer, index) => layer === originalLayers[index]));
  assert.equal(JSON.stringify(card._timestamps), JSON.stringify(originalTimestamps));
  assert.ok(originalLayers.every((layer) => card._map.hasLayer(layer)));
  assert.equal(card._map.layers.length, originalMapLayers.length);
  assert.equal(card._map.hasLayer(partiallyAddedLayer), false,
    'a layer registered by Leaflet before addTo throws is removed');
  assert.equal(harness.consoleMessages.warn.length, 1);
  assert.match(String(harness.consoleMessages.warn[0][0]), /Refresh failed/);

  setConnected(card, false);
});

test('rolls a failed product switch back without mislabelling the previous radar data', async () => {
  const harness = createHarness();
  const card = new harness.Card();
  card.setConfig(issueConfig({
    show_layer_label: true,
    show_layer_switcher: true,
    show_radar_coverage: true,
  }));
  card.hass = issueHass();
  setConnected(card, true);
  await flushUntil(() => card._radarCoverageLayer && timeline(card)?.children.length === 9);

  const originalLayers = [...card._radarLayers];
  const originalTimestamps = [...card._timestamps];
  const originalCoverageLayer = card._radarCoverageLayer;
  const originalMapLayers = [...card._map.layers];
  const originalTimeline = timeline(card).children.map((dot) => ({
    className: dot.className,
    hidden: dot.getAttribute('aria-hidden'),
  }));
  const originalTimeLabel = card.shadowRoot.getElementById('time-label').textContent;
  const originalTileLayerExtend = harness.sandbox.__leafletTestDouble.TileLayer.extend;
  let partiallyAddedLayer = null;
  harness.sandbox.__leafletTestDouble.TileLayer.extend = (prototype) => class extends originalTileLayerExtend(prototype) {
    addTo(map) {
      partiallyAddedLayer = this;
      map.layers.push(this);
      throw new Error('target product add failed');
    }
  };
  try {
    await card._setLayer('forecast_rain_chance_daily');
  } finally {
    harness.sandbox.__leafletTestDouble.TileLayer.extend = originalTileLayerExtend;
  }

  const reflectivityOption = card._layerSwitcher.panel.querySelectorAll('.bom-layer-option')
    .find((option) => option.dataset.layer === 'reflectivity');
  const forecastOption = card._layerSwitcher.panel.querySelectorAll('.bom-layer-option')
    .find((option) => option.dataset.layer === 'forecast_rain_chance_daily');
  assert.equal(card._config.layer, 'reflectivity');
  assert.ok(card._radarLayers.every((layer, index) => layer === originalLayers[index]));
  assert.equal(JSON.stringify(card._timestamps), JSON.stringify(originalTimestamps));
  assert.equal(card._radarCoverageLayer, originalCoverageLayer);
  assert.deepEqual(card._map.layers, originalMapLayers);
  assert.equal(card._map.hasLayer(partiallyAddedLayer), false);
  assert.deepEqual(timeline(card).children.map((dot) => ({
    className: dot.className,
    hidden: dot.getAttribute('aria-hidden'),
  })), originalTimeline);
  assert.equal(card.shadowRoot.getElementById('time-label').textContent, originalTimeLabel);
  assert.equal(card._layerSwitcher.button.title, 'Weather layer · Rain reflectivity');
  assert.equal(reflectivityOption.getAttribute('aria-pressed'), 'true');
  assert.equal(forecastOption.getAttribute('aria-pressed'), 'false');
  assert.match(card.shadowRoot.querySelector('.layer-badge').innerHTML, /Rain reflectivity/);
  assert.equal(harness.consoleMessages.warn.length, 1);
  assert.match(String(harness.consoleMessages.warn[0][0]), /Failed to switch to layer/);

  setConnected(card, false);
});

test('rolls A-to-B-pending then C-failed back to the committed A product', async () => {
  let deferDailyProbes = false;
  const pendingDailyProbeResolutions = [];
  const harness = createHarness({
    imageResponder: (url) => {
      if (!deferDailyProbes || !url.includes(BOM_LAYERS.forecast_rain_chance_daily.id)) return true;
      return new Promise((resolve) => pendingDailyProbeResolutions.push(resolve));
    },
  });
  const card = new harness.Card();
  card.setConfig(issueConfig({
    show_layer_label: true,
    show_layer_switcher: true,
    show_radar_coverage: true,
  }));
  card.hass = issueHass();
  setConnected(card, true);
  await flushUntil(() => card._radarCoverageLayer && timeline(card)?.children.length === 9);

  const committedTimestamps = [...card._timestamps];
  const committedCoverageLayer = card._radarCoverageLayer;
  const committedTimelineLabels = timeline(card).getAttribute('aria-valuetext');
  deferDailyProbes = true;
  const switchToB = card._setLayer('forecast_rain_chance_daily');
  await flushUntil(() => pendingDailyProbeResolutions.length === 2, 'B boundary probes did not start');

  await card._rebuildRadarLayers();
  const rebuiltCommittedLayers = [...card._radarLayers];
  assert.equal(card._committedRadarLayerKey, 'reflectivity');
  assert.ok(rebuiltCommittedLayers.every((layer) => (
    layer.getTileUrl({ z: 0, x: 1, y: 0 }).includes(BOM_LAYERS.reflectivity.id)
  )),
    'a zoom rebuild uses the displayed A product while B is still pending');

  const originalTileLayerExtend = harness.sandbox.__leafletTestDouble.TileLayer.extend;
  let partiallyAddedCLayer = null;
  harness.sandbox.__leafletTestDouble.TileLayer.extend = (prototype) => class extends originalTileLayerExtend(prototype) {
    addTo(map) {
      partiallyAddedCLayer = this;
      map.layers.push(this);
      throw new Error('C product add failed');
    }
  };
  try {
    await card._setLayer('air_temperature');
  } finally {
    harness.sandbox.__leafletTestDouble.TileLayer.extend = originalTileLayerExtend;
  }

  assert.equal(card._config.layer, 'reflectivity');
  assert.equal(card._committedRadarLayerKey, 'reflectivity');
  assert.ok(card._radarLayers.every((layer, index) => layer === rebuiltCommittedLayers[index]));
  assert.equal(JSON.stringify(card._timestamps), JSON.stringify(committedTimestamps));
  assert.equal(card._radarCoverageLayer, committedCoverageLayer);
  assert.equal(card._map.hasLayer(partiallyAddedCLayer), false);
  assert.equal(card._layerSwitcher.button.title, 'Weather layer · Rain reflectivity');
  assert.match(card.shadowRoot.querySelector('.layer-badge').innerHTML, /Rain reflectivity/);
  assert.deepEqual(
    timeline(card).getAttribute('aria-valuetext'),
    committedTimelineLabels,
    'the timeline remains formatted for committed observed radar data',
  );

  pendingDailyProbeResolutions.forEach((resolve) => resolve(true));
  await switchToB;

  assert.equal(card._config.layer, 'reflectivity');
  assert.equal(card._committedRadarLayerKey, 'reflectivity');
  assert.ok(card._radarLayers.every((layer, index) => layer === rebuiltCommittedLayers[index]),
    'the stale B completion cannot replace committed A');
  assert.equal(card._radarCoverageLayer, committedCoverageLayer);
  assert.equal(card._layerSwitcher.button.title, 'Weather layer · Rain reflectivity');

  setConnected(card, false);
  assert.equal(card._committedRadarLayerKey, null);
});

test('cleans up a coverage layer if Leaflet registers it before addTo throws', async () => {
  const harness = createHarness();
  const card = new harness.Card();
  card.setConfig(issueConfig());
  card.hass = issueHass();
  setConnected(card, true);
  await flushUntil(() => timeline(card)?.children.length === 9);

  const originalMapLayers = [...card._map.layers];
  const originalTileLayer = harness.sandbox.__leafletTestDouble.tileLayer;
  harness.sandbox.__leafletTestDouble.tileLayer = (url, options) => {
    if (url.includes('/radar_coverage/MapServer/tile/')) {
      throw new Error('coverage construction failed');
    }
    return originalTileLayer(url, options);
  };
  card._config.show_radar_coverage = true;
  assert.doesNotThrow(() => card._syncRadarCoverageLayer());
  assert.equal(card._radarCoverageLayer, null);
  assert.deepEqual(card._map.layers, originalMapLayers);
  assert.equal(harness.consoleMessages.warn.length, 1);

  let partiallyAddedCoverageLayer = null;
  harness.sandbox.__leafletTestDouble.tileLayer = (url, options) => {
    if (!url.includes('/radar_coverage/MapServer/tile/')) {
      return originalTileLayer(url, options);
    }
    partiallyAddedCoverageLayer = {
      options,
      addTo(map) {
        map.layers.push(this);
        throw new Error('coverage add failed');
      },
    };
    return partiallyAddedCoverageLayer;
  };
  try {
    assert.doesNotThrow(() => card._syncRadarCoverageLayer());
  } finally {
    harness.sandbox.__leafletTestDouble.tileLayer = originalTileLayer;
  }

  assert.equal(card._radarCoverageLayer, null);
  assert.equal(card._map.hasLayer(partiallyAddedCoverageLayer), false);
  assert.deepEqual(card._map.layers, originalMapLayers);
  assert.equal(harness.consoleMessages.warn.length, 2);
  assert.ok(harness.consoleMessages.warn.every(([message]) => /radar coverage layer/.test(String(message))));

  setConnected(card, false);
});

test('cleans up a partial map failure and recovers on a later hass update', async () => {
  const harness = createHarness({ tileLayerThrows: true });
  const card = new harness.Card();
  card.setConfig(issueConfig());
  setConnected(card, true);
  card.hass = issueHass();

  await flushUntil(
    () => card.shadowRoot.getElementById('loading')?.innerHTML.includes('Could not load the weather map'),
    'initialization failure was not rendered',
  );

  const failedMap = harness.leafletState.maps[0];
  assert.equal(failedMap.removed, true);
  assert.equal(failedMap.layers.length, 0);
  assert.equal(harness.window.listenerCount('resize'), 0);
  assert.equal(harness.consoleMessages.error.length, 1);

  harness.leafletState.tileLayerThrows = false;
  card.hass = issueHass();
  await flushUntil(() => harness.leafletState.maps.length === 2 && timeline(card)?.children.length === 9);

  assert.equal(harness.leafletState.maps[1].removed, false);
  assert.equal(timeline(card).children.length, 9);
  assert.equal(card.shadowRoot.getElementById('loading').classList.contains('hidden'), true);

  setConnected(card, false);
});

test('unrelated setConfig preserves a manually paused card', async () => {
  const harness = createHarness();
  const card = new harness.Card();
  card.setConfig(issueConfig());
  card.hass = issueHass();
  setConnected(card, true);
  await flushUntil(() => timeline(card)?.children.length === 9);

  const firstMap = harness.leafletState.maps[0];
  const playButton = card.shadowRoot.getElementById('play-btn');
  playButton.click();
  assert.match(playButton.innerHTML, /M8 5v14l11-7z/);

  card.setConfig(issueConfig({ map_height: 500 }));
  await flushUntil(() => harness.leafletState.maps.length === 2 && timeline(card)?.children.length === 9);

  const restartedPlayButton = card.shadowRoot.getElementById('play-btn');
  assert.equal(firstMap.removed, true);
  assert.match(restartedPlayButton.innerHTML, /M8 5v14l11-7z/);
  assert.equal(restartedPlayButton.getAttribute('aria-label'), 'Play animation');
  assert.equal(card._playing, false);
  assert.equal(activeFrameIndex(card), 8);
  assert.equal(card.shadowRoot.getElementById('map').style.height, '500px');
  assert.ok(!harness.scheduler.activeTimeoutDelays().includes(500));

  setConnected(card, false);
});

test('startup playback defaults to continuous looping, including invalid YAML values', async () => {
  for (const startup_playback of [undefined, 'loop', 'unknown', null, true]) {
    const harness = createHarness();
    const card = await initializeCard(harness, issueConfig({ startup_playback, frame_count: 3 }));
    assert.equal(card._playing, true);
    assert.equal(activeFrameIndex(card), 2);
    assert.equal(card.shadowRoot.getElementById('play-btn').getAttribute('aria-label'), 'Pause animation');
    harness.scheduler.runNextTimeout(500);
    assert.equal(activeFrameIndex(card), 0);
    setConnected(card, false);
  }
});

test('play once shows every frame chronologically then pauses; manual Play resumes normal looping', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ startup_playback: 'once', frame_count: 3 }));
  const button = card.shadowRoot.getElementById('play-btn');
  assert.equal(activeFrameIndex(card), 0);
  assert.equal(card._playing, true);
  harness.scheduler.runNextTimeout(500);
  assert.equal(activeFrameIndex(card), 1);
  harness.scheduler.runNextTimeout(500);
  assert.equal(activeFrameIndex(card), 2);
  assert.equal(card._playing, false);
  assert.equal(button.getAttribute('aria-label'), 'Play animation');
  assert.match(button.innerHTML, /M8 5v14l11-7z/);
  assert.ok(!harness.scheduler.activeTimeoutDelays().some(delay => delay === 500 || delay === 1500));

  button.click();
  harness.scheduler.runNextTimeout(500);
  assert.equal(activeFrameIndex(card), 0);
  harness.scheduler.runNextTimeout(500);
  harness.scheduler.runNextTimeout(500);
  assert.equal(activeFrameIndex(card), 2);
  assert.equal(card._playing, true);
  assert.equal(button.getAttribute('aria-label'), 'Pause animation');
  harness.scheduler.runNextTimeout(1500);
  assert.equal(activeFrameIndex(card), 0);
  setConnected(card, false);
});

test('start paused retains the layer default frame and continues refreshing without animation', async () => {
  for (const [layer, expectedFrame] of [['reflectivity', 2], ['forecast_rain_chance_daily', 0]]) {
    const harness = createHarness();
    const card = await initializeCard(harness, issueConfig({ startup_playback: 'paused', layer, frame_count: 3 }));
    assert.equal(activeFrameIndex(card), expectedFrame);
    assert.equal(card._playing, false);
    assert.equal(card.shadowRoot.getElementById('play-btn').getAttribute('aria-label'), 'Play animation');
    assert.ok(!harness.scheduler.activeTimeoutDelays().includes(500));
    const oldLayers = [...card._radarLayers];
    const refresh = [...harness.scheduler.intervals.values()].find(timer => timer.delay === 300000);
    assert.ok(refresh, 'paused cards must still refresh weather data every five minutes');
    await refresh.callback();
    assert.ok(card._radarLayers.every(layer => !oldLayers.includes(layer)), 'refresh replaces the weather data');
    assert.equal(activeFrameIndex(card), expectedFrame);
    assert.equal(card._playing, false);
    assert.ok(!harness.scheduler.activeTimeoutDelays().includes(500));
    setConnected(card, false);
  }
});

test('a completed play-once sequence stays paused through refresh and same-element reconnect', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ startup_playback: 'once', frame_count: 3 }));
  harness.scheduler.runNextTimeout(500);
  harness.scheduler.runNextTimeout(500);
  await card._refreshData();
  assert.equal(activeFrameIndex(card), 2);
  assert.equal(card._playing, false);
  setConnected(card, false);
  setConnected(card, true);
  await flushUntil(() => timeline(card)?.children.length === 3 && card._radarLayers.length === 3);
  assert.equal(activeFrameIndex(card), 2);
  assert.equal(card._playing, false);
  assert.equal(card.shadowRoot.getElementById('play-btn').getAttribute('aria-label'), 'Play animation');
  assert.ok(!harness.scheduler.activeTimeoutDelays().includes(500));
  setConnected(card, false);
});

test('single-frame play once immediately settles paused without an animation timer', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ startup_playback: 'once', frame_count: 1 }));
  assert.equal(activeFrameIndex(card), 0);
  assert.equal(card._playing, false);
  assert.equal(card.shadowRoot.getElementById('play-btn').getAttribute('aria-label'), 'Play animation');
  assert.ok(!harness.scheduler.activeTimeoutDelays().some(delay => delay === 500 || delay === 1500));
  setConnected(card, false);
});

for (const interrupt of ['pause', 'scrub']) {
  test(`${interrupt} cancels the startup sequence and subsequent Play loops normally`, async () => {
    const harness = createHarness();
    const card = await initializeCard(harness, issueConfig({ startup_playback: 'once', frame_count: 3 }));
    harness.scheduler.runNextTimeout(500);
    const button = card.shadowRoot.getElementById('play-btn');
    if (interrupt === 'pause') button.click();
    else scrubToFrame(card, 1);
    assert.equal(card._playing, false);
    assert.equal(activeFrameIndex(card), 1);
    button.click();
    harness.scheduler.runNextTimeout(500);
    assert.equal(activeFrameIndex(card), 2);
    assert.equal(card._playing, true);
    harness.scheduler.runNextTimeout(1500);
    assert.equal(activeFrameIndex(card), 0);
    setConnected(card, false);
  });
}

for (const transition of ['refresh', 'reconnect', 'basemap', 'setConfig']) {
  test(`play-once progress survives ${transition} without skipping unseen frames`, async () => {
    const harness = createHarness();
    const config = issueConfig({ startup_playback: 'once', frame_count: 4, basemap_style: 'auto', dark_basemap: false });
    const card = await initializeCard(harness, config);
    harness.scheduler.runNextTimeout(500);
    assert.equal(activeFrameIndex(card), 1);
    if (transition === 'refresh') await card._refreshData();
    else {
      const oldMap = card._map;
      if (transition === 'reconnect') {
        setConnected(card, false);
        setConnected(card, true);
      } else if (transition === 'basemap') {
        card.hass = issueHass({ 'sun.sun': { state: 'below_horizon', attributes: {} } });
      } else card.setConfig({ ...config, map_height: 500 });
      await flushUntil(() => card._map && card._map !== oldMap && card._radarLayers.length === 4);
    }
    assert.equal(activeFrameIndex(card), 1);
    assert.equal(card._playing, true);
    harness.scheduler.runNextTimeout(500);
    assert.equal(activeFrameIndex(card), 2);
    harness.scheduler.runNextTimeout(500);
    assert.equal(activeFrameIndex(card), 3);
    assert.equal(card._playing, false);
    setConnected(card, false);
  });
}

test('manual pause survives same-element reconnect and automatic basemap changes', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ basemap_style: 'auto', dark_basemap: false, frame_count: 3 }));
  card.shadowRoot.getElementById('play-btn').click();
  setConnected(card, false);
  setConnected(card, true);
  await flushUntil(() => card._radarLayers.length === 3);
  assert.equal(card._playing, false);
  const oldMap = card._map;
  card.hass = issueHass({ 'sun.sun': { state: 'below_horizon', attributes: {} } });
  await flushUntil(() => card._map && card._map !== oldMap && card._radarLayers.length === 3);
  assert.equal(card._playing, false);
  assert.equal(card.shadowRoot.getElementById('play-btn').getAttribute('aria-label'), 'Play animation');
  assert.ok(!harness.scheduler.activeTimeoutDelays().includes(500));
  setConnected(card, false);
});

test('changing the startup preference applies it immediately to the configured card', async () => {
  const harness = createHarness();
  const config = issueConfig({ frame_count: 3 });
  const card = await initializeCard(harness, config);
  for (const [startup_playback, expectedPlaying, expectedFrame] of [
    ['paused', false, 2], ['once', true, 0], ['loop', true, 2],
  ]) {
    const oldMap = card._map;
    card.setConfig({ ...config, startup_playback });
    await flushUntil(() => card._map && card._map !== oldMap && card._radarLayers.length === 3);
    assert.equal(card._playing, expectedPlaying);
    assert.equal(activeFrameIndex(card), expectedFrame);
  }
  setConnected(card, false);
});

test('manual Play during a delayed paused refresh leaves exactly one working animation timer', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ startup_playback: 'paused', frame_count: 3 }));
  const loadRadar = card._loadRadarData.bind(card);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  card._loadRadarData = async (...args) => {
    await gate;
    return loadRadar(...args);
  };
  const refresh = card._refreshData();
  card.shadowRoot.getElementById('play-btn').click();
  release();
  await refresh;
  assert.equal(card._playing, true);
  assert.equal(harness.scheduler.activeTimeoutDelays().filter(delay => delay === 500).length, 1);
  harness.scheduler.runNextTimeout(500);
  assert.equal(activeFrameIndex(card), 0);
  setConnected(card, false);
});

test('editor round-trips startup playback and keeps an explicit Loop choice', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  editor.hass = issueHass();
  editor.setConfig(issueConfig({ startup_playback: 'invalid' }));
  assert.equal(editor.shadowRoot.getElementById('startup_playback').value, 'loop');
  assert.match(editor.shadowRoot.innerHTML, /When the card opens/);
  let config;
  editor.addEventListener('config-changed', event => { config = event.detail.config; });
  for (const preference of ['once', 'paused', 'loop']) {
    const select = editor.shadowRoot.getElementById('startup_playback');
    select.value = preference;
    select.dispatchEvent({ type: 'change', target: select });
    // Choosing Loop over a saved mode is explicit, so reduced motion no longer overrides it.
    assert.equal(config.startup_playback, preference);
    assert.equal(config.frame_delay, 500);
    assert.equal(config.restart_delay, 1500);
    assert.equal(config.frame_count, 9);
    editor.setConfig(config);
    assert.equal(editor.shadowRoot.getElementById('startup_playback').value, preference);
  }
});

test('editor leaves an unset startup playback omitted so reduced motion can apply', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  editor.hass = issueHass();
  editor.setConfig(issueConfig());
  assert.match(editor.shadowRoot.innerHTML, /Plays continuously unless your device uses reduced motion/);
  let config;
  editor.addEventListener('config-changed', event => { config = event.detail.config; });
  const delay = editor.shadowRoot.getElementById('frame_delay');
  delay.value = '700';
  delay.dispatchEvent({ type: 'change', target: delay });
  assert.equal(config.frame_delay, 700);
  assert.equal(Object.hasOwn(config, 'startup_playback'), false);
  editor.setConfig(config);
  const start = editor.shadowRoot.getElementById('startup_playback');
  assert.equal(start.value, '');
  for (const mode of ['loop', 'once', 'paused', '']) {
    start.value = mode;
    start.dispatchEvent({ type: 'change', target: start });
    assert.equal(config.startup_playback, mode || undefined);
  }
  const playback = () => editor.shadowRoot.getElementById('startup_playback');
  assert.equal(playback().value, '');
  playback().value = 'loop';
  playback().dispatchEvent({ type: 'change' });
  assert.equal(config.startup_playback, 'loop');
  editor.setConfig(config);
  playback().value = '';
  playback().dispatchEvent({ type: 'change' });
  assert.equal(Object.hasOwn(config, 'startup_playback'), false);
});

test('applies restart_delay after displaying the final animation frame', async () => {
  const harness = createHarness();
  const card = new harness.Card();
  card.setConfig(issueConfig({ frame_count: 3, frame_delay: 500, restart_delay: 1700 }));
  card.hass = issueHass();
  setConnected(card, true);
  await flushUntil(() => timeline(card)?.children.length === 3);

  assert.equal(activeFrameIndex(card), 2);
  harness.scheduler.runNextTimeout(500);
  assert.equal(activeFrameIndex(card), 0);
  harness.scheduler.runNextTimeout(500);
  assert.equal(activeFrameIndex(card), 1);
  harness.scheduler.runNextTimeout(500);
  assert.equal(activeFrameIndex(card), 2);

  const animationDelays = harness.scheduler.activeTimeoutDelays().filter((delay) => delay !== 300);
  assert.deepEqual(animationDelays, [1700]);

  setConnected(card, false);
});

test('auto basemap keeps its current style without sun data and restarts on day-night transitions', async () => {
  const harness = createHarness();
  const card = new harness.Card();
  card.setConfig(issueConfig({ basemap_style: 'auto', dark_basemap: false }));
  card.hass = issueHass();
  setConnected(card, true);
  await flushUntil(() => timeline(card)?.children.length === 9);

  const firstMap = harness.leafletState.maps[0];
  assert.match(harness.leafletState.tileLayerCalls[0].url, /basemap_default/);

  card.hass = issueHass({ 'sensor.unrelated': { state: 'on' } });
  await Promise.resolve();
  assert.equal(harness.leafletState.maps.length, 1);
  assert.equal(firstMap.removed, false);

  card.hass = issueHass({ 'sun.sun': { state: 'below_horizon', attributes: {} } });
  await flushUntil(() => harness.leafletState.maps.length === 2 && timeline(card)?.children.length === 9);
  assert.equal(firstMap.removed, true);
  assert.match(harness.leafletState.tileLayerCalls[1].url, /basemap_dark/);

  const nightMap = harness.leafletState.maps[1];
  card.hass = issueHass();
  await Promise.resolve();
  assert.equal(harness.leafletState.maps.length, 2);
  assert.equal(nightMap.removed, false);

  card.hass = issueHass({ 'sun.sun': { state: 'above_horizon', attributes: {} } });
  await flushUntil(() => harness.leafletState.maps.length === 3 && timeline(card)?.children.length === 9);
  assert.equal(nightMap.removed, true);
  assert.match(harness.leafletState.tileLayerCalls[2].url, /basemap_default/);

  setConnected(card, false);
});

test('town and city names are opt-in BOM tiles above the weather layer', async () => {
  const defaultHarness = createHarness();
  const defaultCard = await initializeCard(defaultHarness, issueConfig());
  assert.equal(defaultCard._config.show_place_names, false);
  assert.equal(defaultHarness.leafletState.tileLayerCalls.some(({ url }) => url.includes('/towns_and_cities/')), false);
  setConnected(defaultCard, false);

  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ show_place_names: true }));
  const placeCall = harness.leafletState.tileLayerCalls.find(({ url }) => url.includes('/towns_and_cities/'));
  assert.ok(placeCall);
  assert.equal(
    placeCall.url,
    'https://api.bom.gov.au/apikey/v1/mapping/overlays/towns_and_cities/MapServer/tile/{z}/{y}/{x}?blankTile=false',
  );
  assert.equal(placeCall.options.maxNativeZoom, 10);
  assert.equal(placeCall.options.pane, 'overlayPane');
  assert.equal(card._config.show_place_names, true);
  assert.ok(card._config.bom_reference_layers.includes('towns_and_cities'));
  setConnected(card, false);
});

test('town and city names remain available through the generic BOM reference-layer YAML', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ bom_reference_layers: ['towns_and_cities'] }));
  assert.equal(harness.leafletState.tileLayerCalls.filter(({ url }) => url.includes('/towns_and_cities/')).length, 1);
  assert.equal(card._config.bom_reference_layers.filter((key) => key === 'towns_and_cities').length, 1);
  setConnected(card, false);
});

test('an initialized card adds and removes the town and city overlay when its config changes', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig());
  assert.equal(card._bomReferenceLayers.length, 0);

  card.setConfig(issueConfig({ show_place_names: true }));
  await flushUntil(() => harness.leafletState.maps.length === 2 && card._bomReferenceLayers.length === 1);
  const firstOverlay = card._bomReferenceLayers[0];
  assert.equal(harness.leafletState.maps[0].removed, true);
  assert.ok(card._map.hasLayer(firstOverlay));

  card.setConfig(issueConfig({ show_place_names: false }));
  await flushUntil(() => harness.leafletState.maps.length === 3 && card._bomReferenceLayers.length === 0);
  assert.equal(harness.leafletState.maps[1].removed, true);
  assert.equal(card._map.hasLayer(firstOverlay), false);

  card.setConfig(issueConfig({ show_place_names: true }));
  await flushUntil(() => harness.leafletState.maps.length === 4 && card._bomReferenceLayers.length === 1);
  assert.notEqual(card._bomReferenceLayers[0], firstOverlay);
  assert.equal(harness.leafletState.tileLayerCalls.filter(({ url }) => url.includes('/towns_and_cities/')).length, 2);
  setConnected(card, false);
});

test('town and city labels survive radar refreshes, product switches, and reconnects', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ show_place_names: true }));
  const originalOverlay = card._bomReferenceLayers[0];
  assert.ok(originalOverlay);

  await card._refreshData();
  assert.equal(card._bomReferenceLayers[0], originalOverlay);
  assert.equal(card._map.hasLayer(originalOverlay), true);

  await card._setLayer('rain_rate');
  assert.equal(card._bomReferenceLayers[0], originalOverlay);
  assert.equal(card._map.hasLayer(originalOverlay), true);
  assert.equal(harness.leafletState.tileLayerCalls.filter(({ url }) => url.includes('/towns_and_cities/')).length, 1);

  const originalMap = card._map;
  setConnected(card, false);
  assert.equal(originalMap.removed, true);
  assert.equal(originalMap.hasLayer(originalOverlay), false);
  setConnected(card, true);
  await flushUntil(() => harness.leafletState.maps.length === 2 && timeline(card)?.children.length === 9);

  assert.equal(card._config.show_place_names, true);
  assert.equal(card._config.layer, 'rain_rate');
  assert.equal(card._bomReferenceLayers.length, 1);
  assert.ok(card._map.hasLayer(card._bomReferenceLayers[0]));
  assert.notEqual(card._bomReferenceLayers[0], originalOverlay);
  assert.equal(harness.leafletState.tileLayerCalls.filter(({ url }) => url.includes('/towns_and_cities/')).length, 2);
  setConnected(card, false);
});

test('the boolean and reference-layer alias create one town and city overlay', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({
    show_place_names: true,
    bom_reference_layers: [' towns_and_cities ', 'coastal_areas', 'towns_and_cities', 'unknown'],
  }));

  assert.deepEqual(Array.from(card._config.bom_reference_layers), ['towns_and_cities', 'coastal_areas']);
  assert.equal(card._bomReferenceLayers.length, 2);
  assert.equal(harness.leafletState.tileLayerCalls.filter(({ url }) => url.includes('/towns_and_cities/')).length, 1);
  assert.equal(harness.leafletState.tileLayerCalls.filter(({ url }) => url.includes('/coastal_areas/')).length, 1);
  setConnected(card, false);
});

test('editor saves and restores the town and city names toggle', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  let changedConfig;
  editor.addEventListener('config-changed', event => { changedConfig = event.detail.config; });
  editor.setConfig(issueConfig());
  const toggle = editor.shadowRoot.getElementById('show_place_names');
  assert.equal(toggle.checked, false);
  toggle.checked = true;
  toggle.dispatchEvent({ type: 'change', target: toggle });
  assert.equal(changedConfig.show_place_names, true);
  editor.setConfig(changedConfig);
  assert.equal(editor.shadowRoot.getElementById('show_place_names').checked, true);

  editor.setConfig({ ...issueConfig(), bom_reference_layers: ['towns_and_cities'] });
  const legacyToggle = editor.shadowRoot.getElementById('show_place_names');
  assert.equal(legacyToggle.checked, true);
  legacyToggle.checked = false;
  legacyToggle.dispatchEvent({ type: 'change', target: legacyToggle });
  assert.equal(changedConfig.show_place_names, false);
  assert.equal(changedConfig.bom_reference_layers, undefined);
});

test('editor migrates the town and city alias on unrelated edits while preserving other overlays', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  editor.setConfig(issueConfig({
    show_bom_boundaries: true,
    bom_reference_layers: ['towns_and_cities', 'coastal_areas', 'towns_and_cities', 'railways'],
  }));
  assert.equal(editor.shadowRoot.getElementById('show_place_names').checked, true);
  assert.equal(editor.shadowRoot.getElementById('show_bom_boundaries').checked, true);
  assert.equal(editor.shadowRoot.getElementById('bom_reference_layer__coastal_areas').checked, true);
  assert.equal(editor.shadowRoot.getElementById('bom_reference_layer__railways').checked, true);

  let changedConfig;
  editor.addEventListener('config-changed', event => { changedConfig = event.detail.config; });
  const unrelatedToggle = editor.shadowRoot.getElementById('show_zoom');
  unrelatedToggle.checked = true;
  unrelatedToggle.dispatchEvent({ type: 'change', target: unrelatedToggle });

  assert.equal(changedConfig.show_place_names, true);
  assert.equal(changedConfig.show_bom_boundaries, true);
  assert.equal(changedConfig.show_zoom, true);
  assert.deepEqual(Array.from(changedConfig.bom_reference_layers), ['coastal_areas', 'railways']);
  assert.equal(changedConfig.bom_reference_layers.includes('towns_and_cities'), false);
});

test('adds the trimmed and encoded CARTO key to base and label tiles for light, dark, and auto styles', async () => {
  const expectedKeySuffix = '?key=abc%20%3F%26%2F';
  const scenarios = [
    { style: 'light', sunState: 'below_horizon', expectedPath: 'voyager' },
    { style: 'dark', sunState: 'above_horizon', expectedPath: 'dark' },
    { style: 'auto', sunState: 'above_horizon', expectedPath: 'voyager' },
    { style: 'auto', sunState: 'below_horizon', expectedPath: 'dark' },
  ];

  for (const { style, sunState, expectedPath } of scenarios) {
    const harness = createHarness();
    const card = await initializeCard(
      harness,
      issueConfig({
        basemap_provider: 'carto',
        basemap_style: style,
        basemap_api_key: 'legacy-stadia-key',
        carto_api_key: '  abc ?&/  ',
      }),
      issueHass({ 'sun.sun': { state: sunState, attributes: {} } }),
    );
    const cartoCalls = harness.leafletState.tileLayerCalls.filter(({ url }) => url.includes('cartocdn.com'));

    assert.equal(cartoCalls.length, 2, `${style}/${sunState} should create CARTO base and label layers`);
    assert.ok(cartoCalls.every(({ url }) => url.endsWith(expectedKeySuffix)));
    assert.ok(cartoCalls.every(({ url }) => (url.match(/\?key=/g) || []).length === 1));
    assert.ok(cartoCalls.every(({ url }) => url.includes(expectedPath)));
    assert.equal(cartoCalls.find(({ url }) => url.includes('only_labels')).options.pane, 'overlayPane');

    setConnected(card, false);
  }
});

test('leaves CARTO URLs unchanged when the configured key is blank or not a string', async () => {
  for (const cartoApiKey of ['   ', 42, null]) {
    const harness = createHarness();
    const card = await initializeCard(harness, issueConfig({
      basemap_provider: 'carto',
      basemap_style: 'light',
      carto_api_key: cartoApiKey,
    }));
    const cartoCalls = harness.leafletState.tileLayerCalls.filter(({ url }) => url.includes('cartocdn.com'));

    assert.equal(cartoCalls.length, 2);
    assert.ok(cartoCalls.every(({ url }) => !url.includes('?')));

    setConnected(card, false);
  }
});

test('never sends provider API keys to BOM tiles', async () => {
  const harness = createHarness();
  const legacySecret = 'stadia secret ?&/';
  const cartoSecret = 'carto secret ?&/';
  const card = await initializeCard(harness, issueConfig({
    basemap_provider: 'bom',
    basemap_style: 'default',
    basemap_api_key: legacySecret,
    carto_api_key: cartoSecret,
  }));
  const bomBasemapCall = harness.leafletState.tileLayerCalls.find(({ url }) => url.includes('/mapping/basemaps/'));

  assert.ok(bomBasemapCall);
  assert.equal(
    bomBasemapCall.url,
    'https://api.bom.gov.au/apikey/v1/mapping/basemaps/basemap_default/MapServer/tile/{z}/{y}/{x}?blankTile=false',
  );
  assert.ok(!bomBasemapCall.url.includes(encodeURIComponent(legacySecret)));
  assert.ok(!bomBasemapCall.url.includes(encodeURIComponent(cartoSecret)));

  setConnected(card, false);
});

test('falls back to BOM without sending either key for an invalid provider', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({
    basemap_provider: 'not-a-provider',
    basemap_api_key: 'legacy-secret',
    carto_api_key: 'carto-secret',
  }));
  const basemapCall = harness.leafletState.tileLayerCalls.find(({ url }) => url.includes('/mapping/basemaps/'));

  assert.ok(basemapCall);
  assert.ok(!/[?&](?:key|api_key|token)=/.test(basemapCall.url));
  assert.equal(card._config.basemap_provider, 'bom');

  setConnected(card, false);
});

test('does not treat a legacy basemap_api_key as a CARTO key after upgrade', async () => {
  const harness = createHarness();
  const legacySecret = 'legacy-stadia-secret';
  const card = await initializeCard(harness, issueConfig({
    basemap_provider: 'carto',
    basemap_style: 'light',
    basemap_api_key: legacySecret,
  }));
  const cartoCalls = harness.leafletState.tileLayerCalls.filter(({ url }) => url.includes('cartocdn.com'));

  assert.equal(cartoCalls.length, 2);
  assert.ok(cartoCalls.every(({ url }) => !url.includes('?key=') && !url.includes(legacySecret)));

  setConnected(card, false);
});

test('keeps basemap_api_key backward compatible for Stadia Maps and Esri without sending carto_api_key', async () => {
  const scenarios = [
    { provider: 'stadia', style: 'alidade_light', host: 'stadiamaps.com', parameter: 'api_key' },
    { provider: 'esri', style: 'imagery', host: 'arcgisonline.com', parameter: 'token' },
  ];

  for (const { provider, style, host, parameter } of scenarios) {
    const harness = createHarness();
    const card = await initializeCard(harness, issueConfig({
      basemap_provider: provider,
      basemap_style: style,
      basemap_api_key: '  legacy ?&/  ',
      carto_api_key: 'carto-only-secret',
    }));
    const providerCalls = harness.leafletState.tileLayerCalls.filter(({ url }) => url.includes(host));

    assert.ok(providerCalls.length > 0);
    assert.ok(providerCalls.every(({ url }) => new URL(url).searchParams.get(parameter) === 'legacy ?&/'));
    assert.ok(providerCalls.every(({ url }) => !url.includes('carto-only-secret')));

    setConnected(card, false);
  }
});

for (const [style, label, stamen] of [
  ['stamen_toner', 'Stamen Toner', true],
  ['stamen_toner_lite', 'Stamen Toner Lite', true],
  ['alidade_bright', 'Alidade Bright', false],
]) {
  test(`${label} initializes with Stadia authentication and attribution without changing the weather layer`, async () => {
    for (const apiKey of ['', '  sample ?&/  ']) {
      const harness = createHarness();
      const card = await initializeCard(harness, issueConfig({
        basemap_provider: 'stadia',
        basemap_style: style,
        basemap_api_key: apiKey,
        carto_api_key: 'carto-only-key',
      }));
      const calls = harness.leafletState.tileLayerCalls.filter(({ url }) => url.includes('stadiamaps.com'));
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, `https://tiles.stadiamaps.com/tiles/${style}/{z}/{x}/{y}{r}.png` +
        (apiKey ? '?api_key=sample%20%3F%26%2F' : ''));
      for (const provider of ['Stadia Maps', 'OpenMapTiles', 'OpenStreetMap', 'BOM']) {
        assert.ok(calls[0].options.attribution.includes(provider));
      }
      assert.equal(calls[0].options.attribution.includes('Stamen Design'), stamen);
      assert.equal(card._config.basemap_style, style);
      assert.equal(card._committedRadarLayerKey, 'reflectivity');
      setConnected(card, false);
    }
  });

  test(`editor offers ${label} and preserves its selection and Stadia key across a save`, () => {
    const harness = createHarness();
    const editor = new harness.Editor();
    editor.hass = issueHass();
    editor.setConfig(issueConfig({ basemap_provider: 'stadia', basemap_style: 'alidade_light', basemap_api_key: 'test-key' }));
    let saved;
    editor.addEventListener('config-changed', event => { saved = event.detail.config; });
    const styles = editor.shadowRoot.getElementById('basemap_style');
    assert.match(editor.shadowRoot.innerHTML, new RegExp(`value="${style}"[^>]*>${label}</option>`));
    styles.value = style;
    styles.dispatchEvent({ type: 'change', target: styles });
    assert.equal(saved.basemap_style, style);
    assert.equal(saved.basemap_api_key, 'test-key');
    editor.setConfig(saved);
    assert.equal(editor.shadowRoot.getElementById('basemap_style').value, style);
  });
}

test('uses linked CARTO and OpenStreetMap attribution while preserving the user attribution toggle', async () => {
  for (const showAttribution of [undefined, true, false]) {
    const harness = createHarness();
    const config = issueConfig({
      basemap_provider: 'carto',
      basemap_style: 'light',
      show_attribution: showAttribution,
    });
    const card = await initializeCard(harness, config);
    const map = harness.leafletState.maps[0];
    const cartoBaseCall = harness.leafletState.tileLayerCalls.find(({ url }) => url.includes('voyager_nolabels'));

    assert.equal(map.options.attributionControl, showAttribution !== false);
    assert.match(cartoBaseCall.options.attribution, /<a href="https:\/\/[^" ]*carto\.com[^" ]*">CARTO<\/a>/);
    assert.match(cartoBaseCall.options.attribution, /<a href="https:\/\/www\.openstreetmap\.org\/copyright">OpenStreetMap<\/a>/);

    setConnected(card, false);
  }
});

test('keeps attribution user-toggleable for every basemap provider', async () => {
  const providers = [
    { provider: 'bom', style: 'default' },
    { provider: 'carto', style: 'light' },
    { provider: 'stadia', style: 'alidade_light' },
    { provider: 'esri', style: 'topo' },
  ];

  for (const { provider, style } of providers) {
    for (const showAttribution of [true, false]) {
      const harness = createHarness();
      const card = await initializeCard(harness, issueConfig({
        basemap_provider: provider,
        basemap_style: style,
        show_attribution: showAttribution,
      }));

      assert.equal(harness.leafletState.maps[0].options.attributionControl, showAttribution);
      assert.equal(card._config.show_attribution, showAttribution);

      setConnected(card, false);
    }
  }
});

test('uniform colour strip is opt-in, follows the committed product, and retains its node on refresh', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, { ...issueConfig(), layer: 'air_temperature' });
  assert.equal(card._config.show_weather_legend, false);
  assert.equal(card.shadowRoot.querySelector('.legend-card'), null);
  card.setConfig({ ...issueConfig(), layer: 'air_temperature', show_weather_legend: true });
  await flushUntil(() => card._committedRadarLayerKey === 'air_temperature');
  const legend = card.shadowRoot.querySelector('.legend-card');
  assert.ok(legend);
  assert.equal(legend.dataset.layer, 'air_temperature');
  card._renderTopOverlays();
  assert.equal(card.shadowRoot.querySelector('.legend-card'), legend);
  card._config.layer = 'wind_speed_kmh';
  card._renderTopOverlays();
  assert.equal(card.shadowRoot.querySelector('.legend-card'), legend, 'pending switch still labels committed temperature');
  card._committedRadarLayerKey = 'wind_speed_kmh';
  card._renderTopOverlays();
  assert.equal(card.shadowRoot.querySelector('.legend-card').dataset.layer, 'wind_speed_kmh');
  card._committedRadarLayerKey = 'wind_direction';
  card._renderTopOverlays();
  assert.equal(card.shadowRoot.querySelector('.legend-card'), null);
  card._committedRadarLayerKey = 'reflectivity';
  card._config.show_legend = true;
  card._renderTopOverlays();
  assert.ok(card.shadowRoot.querySelector('.legend-card'), 'existing radar legend remains');
  setConnected(card, false);
});

test('every layer shares one top-strip layout without losing the configured layer badge', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, { ...issueConfig(), show_legend: true, show_weather_legend: true, show_layer_label: true });
  for (const key of Object.keys(BOM_LAYERS)) {
    card._committedRadarLayerKey = key;
    card._renderTopOverlays();
    const legends = card.shadowRoot.querySelectorAll('.legend-card');
    const direction = ['wind_direction', 'swell_1_direction', 'swell_2_direction'].includes(key);
    assert.equal(legends.length, direction ? 0 : 1, key);
    assert.equal(card.shadowRoot.querySelector('.card-content').classList.contains('has-top-legend'), !direction, key);
    assert.ok(card.shadowRoot.querySelector('.layer-badge'), key);
    if (!direction) assert.equal(legends[0].dataset.layer, key);
  }
  card._committedRadarLayerKey = 'air_temperature';
  card._config.show_weather_legend = false;
  card._renderTopOverlays();
  assert.equal(card.shadowRoot.querySelector('.legend-card'), null);
  setConnected(card, false);
});

test('editor round-trips the optional weather key separately from the radar legend', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  let changedConfig;
  editor.addEventListener('config-changed', event => { changedConfig = event.detail.config; });
  editor.setConfig({ ...issueConfig(), show_legend: false });
  const toggle = editor.shadowRoot.getElementById('show_weather_legend');
  assert.equal(toggle.checked, false);
  toggle.checked = true;
  toggle.dispatchEvent({ type: 'change', target: toggle });
  assert.equal(changedConfig.show_weather_legend, true);
  assert.equal(changedConfig.show_legend, false);
  editor.setConfig(changedConfig);
  assert.equal(editor.shadowRoot.getElementById('show_weather_legend').checked, true);
});

test('colour key button opens exact ranges without a strip and toggles closed with focus returned', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ layer: 'air_temperature' }));
  const { button, panel, close, body, title } = card._legendControl;
  assert.equal(card._config.show_legend_button, true);
  assert.equal(card.shadowRoot.querySelector('.legend-card'), null);
  assert.equal(panel.hidden, true);
  assert.equal(button.getAttribute('aria-controls'), panel.id);
  button.click();
  assert.equal(panel.hidden, false);
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(close.focused, true);
  assert.equal(title.textContent, 'Air temperature (°C)');
  assert.match(body.innerHTML, /&lt; 0 °C/);
  assert.equal((body.innerHTML.match(/<li>/g) || []).length, 11);
  close.click();
  assert.equal(panel.hidden, true);
  assert.equal(button.focused, true);
  button.click();
  button.click();
  assert.equal(panel.hidden, true);
  setConnected(card, false);
});

test('top colour strip works immediately, survives refresh, and reconnects without duplicate triggers', async () => {
  for (const config of [
    issueConfig({ show_legend: true }),
    issueConfig({ layer: 'air_temperature', show_weather_legend: true }),
  ]) {
    const harness = createHarness();
    const card = await initializeCard(harness, config);
    try {
      const strip = card.shadowRoot.querySelector('.legend-card');
      const trigger = card.shadowRoot.querySelector('.legend-open');
      assert.ok(trigger, `${config.layer} strip must be interactive on initial load`);
      trigger.click();
      assert.equal(card._legendControl.panel.hidden, false);
      card._legendControl.close.click();

      await card._refreshData();
      assert.equal(card.shadowRoot.querySelector('.legend-card'), strip);
      assert.equal(card.shadowRoot.querySelector('.legend-open'), trigger);
      assert.equal(card.shadowRoot.querySelectorAll('.legend-open').length, 1);

      setConnected(card, false);
      setConnected(card, true);
      await flushUntil(() => card._legendControl && timeline(card)?.children.length === config.frame_count);
      const reconnectedTrigger = card.shadowRoot.querySelector('.legend-open');
      assert.ok(reconnectedTrigger, 'reconnect must wire the new strip');
      assert.notEqual(reconnectedTrigger, trigger);
      assert.equal(card.shadowRoot.querySelectorAll('.legend-open').length, 1);
      reconnectedTrigger.click();
      assert.equal(card._legendControl.panel.hidden, false);
    } finally {
      setConnected(card, false);
    }
  }
});

test('toolbar and strip expose the same legend state and return focus to the opener', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({
    show_legend: true,
    show_weather_legend: true,
  }));
  try {
    await card._setLayer('air_temperature');
    const strip = card.shadowRoot.querySelector('.legend-open');
    assert.ok(strip);
    const key = card._legendControl;
    const assertExpanded = value => {
      assert.equal(key.button.getAttribute('aria-expanded'), String(value));
      assert.equal(strip.getAttribute('aria-expanded'), String(value));
      assert.equal(key.panel.hidden, !value);
    };
    const escape = () => card.shadowRoot.dispatchEvent({ type: 'keydown', key: 'Escape', stopPropagation() {} });

    assertExpanded(false);
    for (const opener of [key.button, strip]) {
      for (const dismiss of [() => key.close.click(), escape]) {
        opener.focus();
        opener.click();
        assertExpanded(true);
        assert.equal(card.shadowRoot.activeElement, key.close);
        dismiss();
        assertExpanded(false);
        assert.ok(harness.document.activeElement === opener, 'focus returns to the opener');
        assert.equal(opener.focusOptions.preventScroll, true);
      }
      opener.click();
      assertExpanded(true);
      opener.click();
      assertExpanded(false);
      assert.ok(harness.document.activeElement === opener, 'toggling closed restores the opener');
    }
  } finally {
    setConnected(card, false);
  }
});

test('closing the key returns to the toolbar when a committed layer removes the opening strip', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ show_legend: true, show_weather_legend: false }));
  try {
    const trigger = card.shadowRoot.querySelector('.legend-open');
    trigger.click();
    // A radar strip can be reopened while a forecast request is still pending.
    card._committedRadarLayerKey = 'air_temperature';
    card._renderTopOverlays();
    assert.equal(card.shadowRoot.querySelector('.legend-open'), null);
    assert.equal(card._legendControl.panel.hidden, false);
    card._legendControl.close.click();
    assert.ok(harness.document.activeElement === card._legendControl.button);
  } finally {
    setConnected(card, false);
  }
});

test('disabling the colour key button retains a static strip through refresh and reconnect', async () => {
  const harness = createHarness();
  const config = issueConfig({ show_legend: true, show_legend_button: false });
  const card = await initializeCard(harness, config);
  try {
    for (const transition of [
      async () => {},
      () => card._refreshData(),
      async () => {
        setConnected(card, false);
        setConnected(card, true);
        await flushUntil(() => timeline(card)?.children.length === config.frame_count);
      },
    ]) {
      await transition();
      assert.ok(card.shadowRoot.querySelector('.legend-card'));
      assert.equal(card.shadowRoot.querySelector('.legend-open'), null);
      assert.equal(card._legendControl, null);
    }
  } finally {
    setConnected(card, false);
  }
});

test('layer menu supports keyboard dismissal and focus return without the colour key', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ show_layer_switcher: true, show_legend_button: false }));
  const { button, panel } = card._layerSwitcher;
  button.click();
  assert.equal(panel.querySelector('.is-active').focused, true);
  let stopped = false;
  button.parentNode.dispatchEvent({ type: 'keydown', key: 'Escape', stopPropagation() { stopped = true; } });
  assert.equal(stopped, true);
  assert.equal(panel.classList.contains('is-open'), false);
  assert.equal(button.focused, true);
  assert.equal(button.getAttribute('aria-controls'), panel.id);
  setConnected(card, false);
});

test('playback button and scrubber expose their current state', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig());
  const button = card.shadowRoot.getElementById('play-btn');
  button.click();
  assert.equal(button.getAttribute('aria-label'), 'Play animation');
  button.click();
  assert.equal(button.getAttribute('aria-label'), 'Pause animation');
  scrubToFrame(card, 0);
  assert.equal(button.getAttribute('aria-label'), 'Play animation');
  assert.equal(timeline(card).getAttribute('role'), 'slider');
  assert.equal(timeline(card).getAttribute('tabindex'), '0');
  assert.equal(timeline(card).getAttribute('aria-valuenow'), '1');
  assert.ok(timeline(card).children.every(dot => dot.localName === 'span' && dot.getAttribute('aria-hidden') === 'true'));
  setConnected(card, false);
});

test('toolbar disappears when empty and returns for colour-bearing layers or other enabled actions', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig());
  const toolbar = harness.document.createElement('div');
  toolbar.className = 'leaflet-top leaflet-right';
  card.shadowRoot.getElementById('map').appendChild(toolbar);
  card._renderTopOverlays();
  assert.equal(toolbar.hidden, false);
  card._committedRadarLayerKey = 'wind_direction';
  card._renderTopOverlays();
  assert.equal(toolbar.hidden, true);
  for (const action of ['show_zoom', 'show_recenter', 'show_layer_switcher']) {
    card._config[action] = true;
    card._syncMapToolbar();
    assert.equal(toolbar.hidden, false, `${action} must remain visible on direction layers`);
    card._config[action] = false;
  }
  card._committedRadarLayerKey = 'reflectivity';
  card._renderTopOverlays();
  assert.equal(toolbar.hidden, false);
  setConnected(card, false);

  const disabled = await initializeCard(harness, issueConfig({ show_legend_button: false }));
  disabled.shadowRoot.getElementById('map').appendChild(toolbar);
  disabled._syncMapToolbar();
  assert.equal(toolbar.hidden, true);
  setConnected(disabled, false);
});

test('layer grid fits the visible card, reserves playback space, and does not scroll the page on focus', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ show_layer_switcher: true, show_playback: true }));
  const content = card.shadowRoot.querySelector('.card-content');
  const { panel, button } = card._layerSwitcher;
  content.getBoundingClientRect = () => ({ left: 100, right: 458, top: -70, bottom: 230 });
  button.click();
  assert.equal(panel.style.maxHeight, '158px');
  assert.equal(panel.style.width, '342px');
  assert.equal(panel.style.top, '78px');
  assert.equal(panel.querySelector('.is-active').focusOptions.preventScroll, true);
  card._config.show_playback = false;
  card._fitLayerSwitcherPanel();
  assert.equal(panel.style.maxHeight, '214px');
  content.getBoundingClientRect = () => ({ left: 100, right: 105, top: 770, bottom: 780 });
  card._fitLayerSwitcherPanel();
  assert.equal(panel.style.maxHeight, '0px');
  assert.equal(panel.style.width, '0px');
  assert.equal(harness.window.listenerCount('scroll'), 1);
  const layerPanel = panel;
  assert.equal(layerPanel.parentNode, content);
  setConnected(card, false);
  assert.equal(harness.window.listenerCount('scroll'), 0);
  assert.equal(layerPanel.parentNode, null);
});

test('tapping a different card colour strip dismisses this card key', async () => {
  const harness = createHarness();
  const first = await initializeCard(harness, issueConfig({ show_legend: true }));
  const second = await initializeCard(harness, issueConfig({ show_legend: true }));
  try {
    first._legendControl.button.click();
    first._panelPointerHandler({ composedPath: () => [first.shadowRoot.querySelector('.legend-open')] });
    assert.equal(first._legendControl.panel.hidden, false);
    first._panelPointerHandler({ composedPath: () => [second.shadowRoot.querySelector('.legend-open')] });
    assert.equal(first._legendControl.panel.hidden, true);
  } finally {
    setConnected(first, false);
    setConnected(second, false);
  }
});

test('short cards adapt the toolbar using the enabled controls and available height', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ show_zoom: true, show_recenter: true, show_layer_switcher: true, show_playback: true }));
  try {
    const toolbar = harness.document.createElement('div');
    toolbar.className = 'leaflet-top leaflet-right';
    card.shadowRoot.getElementById('map').appendChild(toolbar);
    const content = card.shadowRoot.querySelector('.card-content');
    let height = 150;
    content.getBoundingClientRect = () => ({ left: 0, top: 0, right: 320, bottom: height });
    card._syncMapToolbar();
    assert.equal(content.classList.contains('has-short-toolbar'), true);
    height = 300;
    card._syncMapToolbar();
    assert.equal(content.classList.contains('has-short-toolbar'), false);
    height = 150;
    card._config.show_zoom = card._config.show_recenter = card._config.show_layer_switcher = false;
    card._syncMapToolbar();
    assert.equal(content.classList.contains('has-short-toolbar'), false);
  } finally {
    setConnected(card, false);
  }
});

test('short panels temporarily use playback space and restore it on close or resize', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ show_layer_switcher: true, show_playback: true, show_legend: true }));
  try {
    const content = card.shadowRoot.querySelector('.card-content');
    let height = 150;
    content.getBoundingClientRect = () => ({ left: 0, top: 0, right: 320, bottom: height });
    for (const control of [card._layerSwitcher, card._legendControl]) {
      control.button.click();
      assert.equal(content.classList.contains('panel-covers-playback'), true);
      assert.equal(control.panel.style.maxHeight, '128px');
      height = 300;
      card._fitLayerSwitcherPanel();
      assert.equal(content.classList.contains('panel-covers-playback'), false);
      height = 150;
      card._fitLayerSwitcherPanel();
      control.close.click();
      assert.equal(content.classList.contains('panel-covers-playback'), false);
      control.button.click();
      control.button.click();
      assert.equal(content.classList.contains('panel-covers-playback'), false, 'toggle close also restores playback');
    }
  } finally {
    setConnected(card, false);
  }
});

test('short narrow toolbars wrap full-size desktop and touch targets within the card width', async () => {
  for (const coarse of [false, true]) {
    const harness = createHarness({ renderControlContainers: true });
    harness.window.matchMedia = query => ({ matches: coarse && query === '(pointer: coarse)' });
    const card = await initializeCard(harness, issueConfig({ show_zoom: true, show_recenter: true,
      show_layer_switcher: true, show_playback: true, show_attribution: true, show_legend: true }));
    const content = card.shadowRoot.querySelector('.card-content');
    const size = coarse ? 44 : 36;
    for (const width of [160, 180, 320]) {
      content.getBoundingClientRect = () => ({ left: 0, top: 0, right: width, bottom: 220, width, height: 220 });
      card._syncMapToolbar();
      assert.equal(content.classList.contains('has-short-toolbar'), true);
      const columns = Number(content.style['--bom-toolbar-columns']);
      const expectedRows = Math.ceil(5 / Math.floor((width - 22) / size));
      const expectedColumns = Math.ceil(5 / expectedRows);
      assert.equal(columns, expectedColumns);
      if (width === 180) assert.equal(columns, 3, 'five controls balance into three plus two rather than four plus one');
      assert.ok(columns * size + 22 <= width, `${width}px card preserves ${size}px targets without horizontal clipping`);
      assert.equal(content.style['--bom-toolbar-height'], `${Math.ceil(5 / columns) * size + 6}px`, 'badge offset includes every wrapped row');
    }
    card._config.show_zoom = false;
    card._syncMapToolbar();
    assert.equal(content.style['--bom-toolbar-columns'], '3');
    assert.equal(content.style['--bom-toolbar-height'], `${size + 6}px`);
    setConnected(card, false);
  }
});

test('compact labels hide for chrome collisions or card overflow and recover without visibility oscillation', async () => {
  const harness = createHarness({ renderControlContainers: true });
  const card = await initializeCard(harness, issueConfig({ show_layer_label: true, show_attribution: true,
    show_layer_switcher: true }));
  const content = card.shadowRoot.querySelector('.card-content');
  const badge = content.querySelector('.layer-badge');
  const rect = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
  const toolbar = content.querySelector('.leaflet-top.leaflet-right');
  const playback = content.querySelector('.controls');
  const credits = content.querySelector('.leaflet-control-attribution');
  let height = 150;
  let labelRect = rect(8, 68, 240, 90);
  content.getBoundingClientRect = () => rect(0, 0, 320, height);
  badge.getBoundingClientRect = () => labelRect;
  toolbar.getBoundingClientRect = () => rect(80, 8, 312, 58);
  playback.getBoundingClientRect = () => rect(8, height - 58, 312, height - 8);
  credits.getBoundingClientRect = () => rect(90, height - 85, 320, height - 60);
  const resize = harness.observerState.resize[0];
  assert.equal(resize.observations.some(({ target }) => target === credits), true, 'credit wrapping and font changes trigger layout checks');
  for (let attempt = 0; attempt < 3; attempt += 1) {
    resize.callback();
    assert.equal(content.classList.contains('has-crowded-label'), true);
  }
  height = 220;
  resize.callback();
  assert.equal(content.classList.contains('has-crowded-label'), false, 'more vertical space restores the label');
  labelRect = rect(8, 148, 240, 170);
  card._syncLayerBadgeVisibility();
  assert.equal(content.classList.contains('has-crowded-label'), true, 'playback overlap hides the label');
  content.classList.add('panel-covers-playback');
  card._syncLayerBadgeVisibility();
  assert.equal(content.classList.contains('has-crowded-label'), true, 'temporarily covered playback retains its reserved space');
  content.classList.remove('panel-covers-playback');
  labelRect = rect(8, 8, 240, 30);
  card._syncLayerBadgeVisibility();
  assert.equal(content.classList.contains('has-crowded-label'), true, 'toolbar overlap hides the label');
  labelRect = rect(-1, 68, 240, 90);
  card._syncLayerBadgeVisibility();
  assert.equal(content.classList.contains('has-crowded-label'), true, 'outside-card labels stay hidden');
  labelRect = rect(8, 68, 240, 90);
  card._syncLayerBadgeVisibility();
  assert.equal(content.classList.contains('has-crowded-label'), false);
  credits.getBoundingClientRect = () => rect(90, 70, 320, 160);
  resize.callback();
  assert.equal(content.classList.contains('has-crowded-label'), true, 'newly wrapped provider credits are protected');
  setConnected(card, false);
  assert.equal(resize.disconnected, true);
});

test('newly rendered layer labels are checked immediately and hidden titles stay measurable', async () => {
  const harness = createHarness({ renderControlContainers: true });
  const card = await initializeCard(harness, issueConfig({ show_layer_label: true, show_layer_switcher: true }));
  const content = card.shadowRoot.querySelector('.card-content');
  const rect = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
  content.getBoundingClientRect = () => rect(0, 0, 320, 220);
  content.querySelector('.leaflet-top.leaflet-right').getBoundingClientRect = () => rect(90, 8, 312, 58);
  content.querySelector('.controls').getBoundingClientRect = () => rect(8, 162, 312, 212);
  let labelRect = rect(8, 148, 240, 170);
  const createElement = harness.document.createElement.bind(harness.document);
  harness.document.createElement = localName => {
    const element = createElement(localName);
    const defaultRect = element.getBoundingClientRect.bind(element);
    element.getBoundingClientRect = () => element.classList.contains('layer-badge') ? labelRect : defaultRect();
    return element;
  };
  card._renderTopOverlays();
  assert.equal(content.classList.contains('has-crowded-label'), true);
  assert.equal(content.querySelector('.layer-badge').getBoundingClientRect().height, 22);
  labelRect = rect(8, 68, 240, 90);
  card._renderTopOverlays();
  assert.equal(content.classList.contains('has-crowded-label'), false, 'a replacement title is assessed against current geometry');
  card._config.show_layer_label = false;
  card._renderTopOverlays();
  assert.equal(content.classList.contains('has-crowded-label'), false);
  setConnected(card, false);
});

test('touch toolbar reserves room for provider credits above playback', async () => {
  const harness = createHarness();
  harness.window.matchMedia = query => ({ matches: query === '(pointer: coarse)' });
  const card = await initializeCard(harness, issueConfig({ show_zoom: true, show_recenter: true,
    show_layer_switcher: true, show_playback: true, show_attribution: true, show_legend: true }));
  try {
    const toolbar = harness.document.createElement('div');
    toolbar.className = 'leaflet-top leaflet-right';
    card.shadowRoot.getElementById('map').appendChild(toolbar);
    const credit = harness.document.createElement('div');
    credit.className = 'leaflet-control-attribution';
    card.shadowRoot.getElementById('map').appendChild(credit);
    credit.getBoundingClientRect = () => ({ height: 18 });
    const content = card.shadowRoot.querySelector('.card-content');
    content.getBoundingClientRect = () => ({ top: 0, bottom: 300 });
    card._syncMapToolbar();
    assert.equal(content.classList.contains('has-short-toolbar'), true);
    card._config.show_attribution = false;
    card._syncMapToolbar();
    assert.equal(content.classList.contains('has-short-toolbar'), false);
    card._config.show_attribution = true;
    content.getBoundingClientRect = () => ({ top: 0, bottom: 400 });
    card._syncMapToolbar();
    assert.equal(content.classList.contains('has-short-toolbar'), false);
    credit.getBoundingClientRect = () => ({ height: 120 });
    card._syncMapToolbar();
    assert.equal(content.classList.contains('has-short-toolbar'), true, 'wrapped multi-provider credits are measured');
  } finally {
    setConnected(card, false);
  }
});

test('colour key closes on Escape and map interaction; panels are mutually exclusive', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ show_layer_switcher: true }));
  const key = card._legendControl;
  assert.equal(key.button.parentNode, card._layerSwitcher.button.parentNode);
  key.button.click();
  let stopped = false;
  card.shadowRoot.dispatchEvent({ type: 'keydown', key: 'Escape', stopPropagation() { stopped = true; } });
  assert.equal(stopped, true);
  assert.equal(key.panel.hidden, true);
  assert.equal(key.button.getAttribute('aria-expanded'), 'false');
  key.button.click();
  card._layerSwitcher.button.click();
  assert.equal(key.panel.hidden, true);
  assert.equal(card._layerSwitcher.panel.classList.contains('is-open'), true);
  key.button.click();
  assert.equal(card._layerSwitcher.panel.classList.contains('is-open'), false);
  for (const event of ['click', 'movestart', 'zoomstart']) {
    if (key.panel.hidden) key.button.click();
    const handlers = card._map.events[event];
    assert.ok(handlers.length);
    handlers.forEach(handler => handler());
    assert.equal(key.panel.hidden, true);
  }
  setConnected(card, false);
});

test('colour key stays on the displayed product, preserves same-layer content, and hides for directions', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ layer: 'air_temperature' }));
  const key = card._legendControl;
  key.button.click();
  key.body.scrollTop = 50;
  card._renderTopOverlays();
  assert.equal(key.body.scrollTop, 50);
  card._config.layer = 'wind_speed_kt';
  card._renderTopOverlays();
  assert.equal(key.panel.dataset.layer, 'air_temperature');
  card._committedRadarLayerKey = 'wind_speed_kt';
  card._renderTopOverlays();
  assert.equal(key.panel.hidden, false);
  assert.equal(key.panel.dataset.layer, 'wind_speed_kt');
  assert.match(key.body.innerHTML, /55 kt/);
  assert.equal(key.body.scrollTop, 0);
  card._committedRadarLayerKey = 'wind_direction';
  card._renderTopOverlays();
  assert.equal(key.button.hidden, true);
  assert.equal(key.panel.hidden, true);
  card._committedRadarLayerKey = 'fog';
  card._renderTopOverlays();
  assert.equal(key.button.hidden, false);
  assert.equal((key.body.innerHTML.match(/<li>/g) || []).length, 1);
  assert.equal(key.title.textContent, 'Fog');
  setConnected(card, false);
});

test('colour key is optional, cleans up on disconnect, and starts closed on reconnect', async () => {
  const harness = createHarness();
  const disabled = await initializeCard(harness, issueConfig({ show_legend_button: false }));
  assert.equal(disabled._legendControl, null);
  setConnected(disabled, false);
  const card = await initializeCard(harness, issueConfig());
  const key = card._legendControl;
  key.button.click();
  setConnected(card, false);
  assert.equal(card._legendControl, null);
  assert.equal(key.panel.parentNode, null);
  assert.equal(card.shadowRoot.eventListeners.keydown.length, 0);
  setConnected(card, true);
  await flushUntil(() => card._legendControl && card._committedRadarLayerKey === 'reflectivity');
  assert.notEqual(card._legendControl, key);
  assert.equal(card._legendControl.panel.hidden, true);
  assert.equal(card.shadowRoot.eventListeners.keydown.length, 1);
  setConnected(card, false);
});

test('editor saves the colour-key-button preference independently', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  let config;
  editor.addEventListener('config-changed', event => { config = event.detail.config; });
  editor.setConfig(issueConfig());
  const button = editor.shadowRoot.getElementById('show_legend_button');
  assert.equal(button.checked, true);
  button.checked = false;
  button.dispatchEvent({ type: 'change', target: button });
  assert.equal(config.show_legend_button, false);
  editor.setConfig(config);
  assert.equal(editor.shadowRoot.getElementById('show_legend_button').checked, false);
});

function dispatchToolbarActivity(target, type, leaf, properties = {}) {
  const path = [];
  for (let node = leaf; node; node = node.parentNode) path.push(node);
  const event = {
    type, target: leaf, pointerId: 1, pointerType: 'mouse',
    composedPath: () => path,
    preventDefault() { this.defaultPrevented = true; },
    stopImmediatePropagation() { this.propagationStopped = true; },
    ...properties,
  };
  target.dispatchEvent(event);
  return event;
}

test('auto-hide is opt-in and applies one chrome-wide idle state after ten seconds', async () => {
  const harness = createHarness({ renderControlContainers: true });
  const defaultCard = await initializeCard(harness, issueConfig());
  assert.equal(defaultCard._config.auto_hide_controls, false);
  assert.equal(defaultCard._autoHideControls, null);
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(10_000), false);
  setConnected(defaultCard, false);

  const card = await initializeCard(harness, issueConfig({ auto_hide_controls: true }));
  const content = card.shadowRoot.querySelector('.card-content');
  const map = card.shadowRoot.getElementById('map');
  const controls = card.shadowRoot.querySelector('.controls');
  harness.scheduler.runNextTimeout(10_000);
  assert.equal(content.classList.contains('is-idle'), true);
  assert.equal(controls.classList.contains('is-idle'), false);
  assert.equal(card.shadowRoot.getElementById('time-label').textContent.length > 0, true);
  dispatchToolbarActivity(content, 'pointermove', map);
  assert.equal(content.classList.contains('is-idle'), false);
  assert.equal(harness.scheduler.activeTimeoutDelays().filter(delay => delay === 10_000).length, 1);
  setConnected(card, false);
});

test('first hidden-chrome tap consumes the complete pointer and compatibility gesture only', async () => {
  const harness = createHarness({ renderControlContainers: true });
  const card = await initializeCard(harness, issueConfig({ auto_hide_controls: true }));
  const content = card.shadowRoot.querySelector('.card-content');
  const map = card.shadowRoot.getElementById('map');
  harness.scheduler.runNextTimeout(10_000);
  dispatchToolbarActivity(content, 'pointermove', map, { pointerType: 'touch' });
  assert.equal(content.classList.contains('is-idle'), true, 'touch pre-hover must not bypass the first-tap guard');
  const down = dispatchToolbarActivity(content, 'pointerdown', map, { pointerType: 'touch' });
  assert.equal(down.defaultPrevented, true);
  assert.equal(down.propagationStopped, true);
  assert.equal(content.classList.contains('is-idle'), false);
  for (const type of ['touchstart', 'mousedown', 'touchmove']) {
    assert.equal(dispatchToolbarActivity(content, type, map).defaultPrevented, true, type);
  }
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(10_000), false);
  assert.equal(dispatchToolbarActivity(harness.window, 'pointerup', map).defaultPrevented, true);
  for (const type of ['touchend', 'mouseup', 'click', 'dblclick']) {
    assert.equal(dispatchToolbarActivity(content, type, map).defaultPrevented, true, type);
  }
  assert.equal(dispatchToolbarActivity(content, 'pointerdown', map).defaultPrevented, undefined);
  assert.equal(dispatchToolbarActivity(content, 'mousedown', map).defaultPrevented, undefined);
  dispatchToolbarActivity(harness.window, 'pointerup', map);
  assert.equal(dispatchToolbarActivity(content, 'click', map).defaultPrevented, undefined);
  setConnected(card, false);
});

test('hidden playback and attribution wake only, while the visible colour strip opens its key directly', async () => {
  const harness = createHarness({ renderControlContainers: true });
  const card = await initializeCard(harness, issueConfig({ auto_hide_controls: true, show_legend: true }));
  const content = card.shadowRoot.querySelector('.card-content');
  const map = card.shadowRoot.getElementById('map');
  const attribution = harness.document.createElement('a');
  attribution.className = 'leaflet-control-attribution';
  map.appendChild(attribution);
  const playback = card.shadowRoot.getElementById('play-btn');
  const strip = card.shadowRoot.querySelector('.legend-open');
  for (const leaf of [playback, attribution]) {
    harness.scheduler.runNextTimeout(10_000);
    assert.equal(dispatchToolbarActivity(content, 'pointerdown', leaf).defaultPrevented, true);
    dispatchToolbarActivity(harness.window, 'pointerup', leaf);
    assert.equal(dispatchToolbarActivity(content, 'click', leaf).defaultPrevented, true);
    assert.equal(content.classList.contains('is-idle'), false);
    assert.equal(card._playing, true, 'the wake tap does not pause playback');
    assert.equal(dispatchToolbarActivity(content, 'pointerdown', leaf).defaultPrevented, undefined);
    dispatchToolbarActivity(harness.window, 'pointerup', leaf);
    assert.equal(dispatchToolbarActivity(content, 'click', leaf).defaultPrevented, undefined);
  }
  playback.click();
  assert.equal(card._playing, false, 'playback still responds');
  harness.scheduler.runNextTimeout(10_000);
  assert.equal(dispatchToolbarActivity(content, 'pointerdown', strip).defaultPrevented, undefined);
  dispatchToolbarActivity(harness.window, 'pointerup', strip);
  assert.equal(dispatchToolbarActivity(content, 'click', strip).defaultPrevented, undefined);
  strip.click();
  assert.equal(card._legendControl.panel.hidden, false, 'colour strip still opens its key');
  assert.equal(content.classList.contains('is-idle'), false);
  setConnected(card, false);
});

test('auto-hide holds all chrome for open panels, control focus and map movement', async () => {
  const harness = createHarness({ renderControlContainers: true });
  const card = await initializeCard(harness, issueConfig({ auto_hide_controls: true, show_layer_switcher: true }));
  const content = card.shadowRoot.querySelector('.card-content');
  const mapElement = card.shadowRoot.getElementById('map');
  card._legendControl.button.click();
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(10_000), false);
  card._closeLegendPanel();
  card.shadowRoot.activeElement = mapElement;
  dispatchToolbarActivity(content, 'focusout', card._legendControl.button, { relatedTarget: mapElement });
  card._layerSwitcher.button.click();
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(10_000), false);
  card._closeLayerSwitcher();
  card.shadowRoot.activeElement = mapElement;
  dispatchToolbarActivity(content, 'focusout', card._layerSwitcher.button, { relatedTarget: mapElement });
  harness.scheduler.runNextTimeout(10_000);
  assert.equal(content.classList.contains('is-idle'), true);
  card._legendControl.button.focusVisible = true;
  card._legendControl.button.focus();
  dispatchToolbarActivity(content, 'focusin', card._legendControl.button);
  assert.equal(content.classList.contains('is-idle'), false);
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(10_000), false);
  dispatchToolbarActivity(content, 'focusout', card._legendControl.button, { relatedTarget: mapElement });
  card.shadowRoot.activeElement = mapElement;
  harness.scheduler.runNextTimeout(0);
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(10_000), true);
  card._map.events.movestart.forEach(listener => listener());
  card._map.events.zoomstart.forEach(listener => listener());
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(10_000), false);
  card._map.events.moveend.forEach(listener => listener());
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(10_000), false, 'zoom still holds the controls');
  await Promise.all(card._map.events.zoomend.map(listener => listener()));
  harness.scheduler.runNextTimeout(10_000);
  assert.equal(content.classList.contains('is-idle'), true);
  setConnected(card, false);
});

test('auto-hide waits for drag release outside the card and clears cancelled gestures', async () => {
  const harness = createHarness({ renderControlContainers: true });
  const card = await initializeCard(harness, issueConfig({ auto_hide_controls: true }));
  const content = card.shadowRoot.querySelector('.card-content');
  const map = card.shadowRoot.getElementById('map');
  dispatchToolbarActivity(content, 'pointerdown', map);
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(10_000), false);
  dispatchToolbarActivity(harness.window, 'pointerup', harness.document);
  harness.scheduler.runNextTimeout(10_000);
  dispatchToolbarActivity(content, 'pointerdown', map);
  dispatchToolbarActivity(harness.window, 'pointercancel', map);
  assert.equal(dispatchToolbarActivity(content, 'click', map).defaultPrevented, undefined);
  dispatchToolbarActivity(content, 'pointerdown', map);
  harness.window.dispatchEvent({ type: 'blur' });
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(10_000), true);
  setConnected(card, false);
});

test('keyboard focus on playback, frames or map credits reveals and holds all chrome, but map focus does not', async () => {
  const harness = createHarness({ renderControlContainers: true });
  const card = await initializeCard(harness, issueConfig({ auto_hide_controls: true }));
  const content = card.shadowRoot.querySelector('.card-content');
  const map = card.shadowRoot.getElementById('map');
  const credits = harness.document.createElement('div');
  credits.className = 'leaflet-control-attribution';
  const link = harness.document.createElement('a');
  credits.appendChild(link);
  map.appendChild(credits);
  for (const control of [card.shadowRoot.getElementById('play-btn'), timeline(card), link]) {
    harness.scheduler.runNextTimeout(10_000);
    assert.equal(content.classList.contains('is-idle'), true);
    control.focusVisible = true;
    control.focus();
    dispatchToolbarActivity(content, 'focusin', control);
    assert.equal(content.classList.contains('is-idle'), false);
    assert.equal(harness.scheduler.activeTimeoutDelays().includes(10_000), false);
    map.focus();
    dispatchToolbarActivity(content, 'focusout', control, { relatedTarget: map });
    assert.equal(harness.scheduler.activeTimeoutDelays().includes(10_000), true);
  }
  harness.scheduler.runNextTimeout(10_000);
  assert.equal(content.classList.contains('is-idle'), true);
  setConnected(card, false);
});

test('auto-hide still controls playback when every toolbar action is disabled', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ auto_hide_controls: true, show_legend_button: false }));
  const content = card.shadowRoot.querySelector('.card-content');
  assert.ok(card._autoHideControls);
  harness.scheduler.runNextTimeout(10_000);
  assert.equal(content.classList.contains('is-idle'), true);
  const play = card.shadowRoot.getElementById('play-btn');
  assert.equal(dispatchToolbarActivity(content, 'pointerdown', play).defaultPrevented, true);
  dispatchToolbarActivity(harness.window, 'pointerup', play);
  assert.equal(dispatchToolbarActivity(content, 'click', play).defaultPrevented, true);
  assert.equal(card._playing, true);
  setConnected(card, false);
});

test('pointer-focused playback and layer-picker return focus do not pin the chrome open', async () => {
  const harness = createHarness({ renderControlContainers: true });
  const card = await initializeCard(harness, issueConfig({ auto_hide_controls: true, show_layer_switcher: true }));
  const content = card.shadowRoot.querySelector('.card-content');
  const playback = card.shadowRoot.getElementById('play-btn');
  dispatchToolbarActivity(content, 'pointerdown', playback, { pointerType: 'touch' });
  playback.focus();
  dispatchToolbarActivity(content, 'focusin', playback);
  dispatchToolbarActivity(harness.window, 'pointerup', playback, { pointerType: 'touch' });
  playback.click();
  assert.equal(playback.matches(':focus-visible'), false);
  harness.scheduler.runNextTimeout(10_000);
  assert.equal(content.classList.contains('is-idle'), true);
  card._autoHideControls.activity();
  card._layerSwitcher.button.click();
  await card._setLayer('reflectivity');
  assert.equal(card.shadowRoot.activeElement, card._layerSwitcher.button);
  assert.equal(card._layerSwitcher.button.matches(':focus-visible'), false);
  harness.scheduler.runNextTimeout(10_000);
  assert.equal(content.classList.contains('is-idle'), true);
  setConnected(card, false);
});

test('Escape-returned keyboard-visible panel focus keeps the chrome visible', async () => {
  const harness = createHarness({ renderControlContainers: true });
  const card = await initializeCard(harness, issueConfig({ auto_hide_controls: true }));
  const { button } = card._legendControl;
  button.focusVisible = true;
  button.click();
  card.shadowRoot.dispatchEvent({ type: 'keydown', key: 'Escape', stopPropagation() {} });
  assert.equal(card.shadowRoot.activeElement, button);
  assert.equal(button.matches(':focus-visible'), true);
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(10_000), false);
  assert.equal(card.shadowRoot.querySelector('.card-content').classList.contains('is-idle'), false);
  setConnected(card, false);
});

test('auto-hide never starts during unresolved loading or an initialization error', async () => {
  for (const options of [{ imageResponder: () => undefined }, { tileLayerThrows: true }]) {
    const harness = createHarness(options);
    const card = new harness.Card();
    card.setConfig(issueConfig({ auto_hide_controls: true }));
    card.hass = issueHass();
    setConnected(card, true);
    for (let attempt = 0; attempt < 40; attempt += 1) await Promise.resolve();
    assert.equal(card._autoHideControls, null);
    assert.equal(harness.scheduler.activeTimeoutDelays().includes(10_000), false);
    assert.equal(card.shadowRoot.querySelector('.card-content').classList.contains('is-idle'), false);
    const loading = card.shadowRoot.getElementById('loading');
    assert.ok(loading);
    assert.equal(loading.classList.contains('hidden'), false);
    if (options.tileLayerThrows) assert.match(loading.innerHTML, /Could not load/);
    setConnected(card, false);
  }
});

test('auto-hide config changes and reconnects clean up every timer and listener', async () => {
  const harness = createHarness({ renderControlContainers: true });
  const card = await initializeCard(harness, issueConfig({ auto_hide_controls: true }));
  const oldContent = card.shadowRoot.querySelector('.card-content');
  assert.equal(oldContent.eventListeners.pointerdown.length, 1);
  assert.equal(harness.window.listenerCount('pointerup'), 1);
  harness.scheduler.runNextTimeout(10_000);
  dispatchToolbarActivity(oldContent, 'pointerdown', card.shadowRoot.getElementById('map'));
  dispatchToolbarActivity(harness.window, 'pointerup', card.shadowRoot.getElementById('map'));
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(700), true);
  setConnected(card, false);
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(10_000), false);
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(700), false);
  assert.equal(harness.window.listenerCount('pointerup'), 0);
  assert.equal(harness.window.listenerCount('pointercancel'), 0);
  assert.equal(harness.window.listenerCount('blur'), 0);
  for (const listeners of Object.values(oldContent.eventListeners)) assert.equal(listeners.length, 0);
  setConnected(card, true);
  await flushUntil(() => card._autoHideControls && card._committedRadarLayerKey === 'reflectivity');
  assert.equal(harness.window.listenerCount('pointerup'), 1);
  assert.equal(card.shadowRoot.querySelector('.card-content').classList.contains('is-idle'), false);
  card.setConfig(issueConfig({ auto_hide_controls: false }));
  await flushUntil(() => card._committedRadarLayerKey === 'reflectivity');
  assert.equal(card._autoHideControls, null);
  assert.equal(harness.window.listenerCount('pointerup'), 0);
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(10_000), false);
  setConnected(card, false);
});

test('editor persists the opt-in auto-hide preference independently of playback', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  let config;
  editor.addEventListener('config-changed', event => { config = event.detail.config; });
  editor.setConfig(issueConfig());
  const toggle = editor.shadowRoot.getElementById('auto_hide_controls');
  assert.equal(toggle.checked, false);
  toggle.checked = true;
  toggle.dispatchEvent({ type: 'change', target: toggle });
  assert.equal(config.auto_hide_controls, true);
  assert.equal(config.show_playback, true);
  editor.setConfig(config);
  assert.equal(editor.shadowRoot.getElementById('auto_hide_controls').checked, true);
});

test('dashboard theme changes preserve the map, playback and open colour key independently of the basemap', async () => {
  const harness = createHarness();
  const hass = { ...issueHass({ 'sun.sun': { state: 'above_horizon' } }), themes: { darkMode: false } };
  const card = await initializeCard(harness, issueConfig({ basemap_style: 'auto' }), hass);
  const map = card._map;
  const frames = timeline(card);
  const key = card._legendControl;
  key.button.click();
  assert.equal(key.panel.hidden, false);
  assert.equal(card.getAttribute('data-theme'), 'light');
  assert.equal(card.getAttribute('data-ui-theme'), 'auto');

  card.hass = { ...hass, themes: { darkMode: true } };
  assert.equal(card.getAttribute('data-theme'), 'dark');
  assert.equal(card._map, map);
  assert.equal(timeline(card), frames);
  assert.equal(card._legendControl, key);
  assert.equal(key.panel.hidden, false);
  assert.equal(harness.leafletState.maps.length, 1);

  card.hass = hass;
  assert.equal(card.getAttribute('data-theme'), 'light');
  assert.equal(card._map, map);
  assert.equal(key.panel.hidden, false);
  setConnected(card, false);
});

test('card configuration updates the controls theme before initialization and falls back safely for unknown values', () => {
  const harness = createHarness();
  const card = new harness.Card();
  card.setConfig(issueConfig({ ui_theme: 'dark' }));
  assert.equal(card.getAttribute('data-theme'), 'dark');
  assert.equal(card.getAttribute('data-ui-theme'), 'dark');

  card.hass = { ...issueHass(), themes: { darkMode: false } };
  assert.equal(card.getAttribute('data-theme'), 'dark');
  card.setConfig(issueConfig({ ui_theme: 'light' }));
  assert.equal(card.getAttribute('data-theme'), 'light');
  assert.equal(card.getAttribute('data-ui-theme'), 'light');
  card.hass = { ...issueHass(), themes: { darkMode: true } };
  assert.equal(card.getAttribute('data-theme'), 'light');

  for (const ui_theme of ['invalid', undefined, false, {}]) {
    card.setConfig(issueConfig({ ui_theme }));
    assert.equal(card._config.ui_theme, 'auto');
    assert.equal(card.getAttribute('data-ui-theme'), 'auto');
    assert.equal(card.getAttribute('data-theme'), 'dark');
  }
  assert.equal(harness.leafletState.maps.length, 0);
});

test('fixed controls themes survive connection and dashboard changes without replacing map or playback state', async () => {
  for (const ui_theme of ['light', 'dark']) {
    const harness = createHarness();
    const hass = { ...issueHass({ 'sun.sun': { state: 'above_horizon' } }), themes: { darkMode: ui_theme === 'light' } };
    const card = await initializeCard(harness, issueConfig({ ui_theme, basemap_style: 'auto' }), hass);
    const map = card._map;
    const frames = timeline(card);
    const key = card._legendControl;
    const basemapStyle = card._resolvedBasemapStyle;
    card.shadowRoot.getElementById('play-btn').click();
    key.button.click();
    assert.equal(card._playing, false);
    assert.equal(key.panel.hidden, false);
    assert.equal(card.getAttribute('data-theme'), ui_theme);
    assert.equal(card.getAttribute('data-ui-theme'), ui_theme);

    for (const darkMode of [false, true]) {
      card.hass = { ...hass, themes: { darkMode } };
      assert.equal(card.getAttribute('data-theme'), ui_theme);
      assert.equal(card.getAttribute('data-ui-theme'), ui_theme);
      assert.equal(card._map, map);
      assert.equal(timeline(card), frames);
      assert.equal(card._legendControl, key);
      assert.equal(key.panel.hidden, false);
      assert.equal(card._playing, false);
      assert.equal(card._resolvedBasemapStyle, basemapStyle);
      assert.equal(harness.leafletState.maps.length, 1);
    }
    setConnected(card, false);
  }
});

test('changing an initialized card controls theme applies each palette and restores dashboard inheritance', async () => {
  const harness = createHarness();
  const hass = { ...issueHass(), themes: { darkMode: true } };
  const config = issueConfig({ accent_color: '#123456', location_color: '#abcdef' });
  const card = await initializeCard(harness, config, hass);

  for (const ui_theme of ['light', 'dark', undefined]) {
    card.setConfig({ ...config, ui_theme });
    await flushUntil(() => card._committedRadarLayerKey === 'reflectivity');
    assert.equal(card.getAttribute('data-ui-theme'), ui_theme ?? 'auto');
    assert.equal(card.getAttribute('data-theme'), ui_theme ?? 'dark');
    assert.equal(card._config.accent_color, '#123456');
    assert.equal(card._config.location_color, '#abcdef');
    assert.equal(card._config.basemap_style, config.basemap_style);
  }
  card.hass = { ...hass, themes: { darkMode: false } };
  assert.equal(card.getAttribute('data-theme'), 'light');
  setConnected(card, false);
});

test('editor theme changes retain its controls and unsaved field value', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  editor.hass = { ...issueHass(), themes: { darkMode: false } };
  editor.setConfig(issueConfig());
  const height = editor.shadowRoot.getElementById('map_height');
  height.value = '420';
  editor.hass = { ...issueHass(), themes: { darkMode: true } };
  assert.equal(editor.getAttribute('data-theme'), 'dark');
  assert.equal(editor.shadowRoot.getElementById('map_height'), height);
  assert.equal(height.value, '420');
});

test('editor round-trips controls themes independently of its appearance, accents and basemap', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  editor.hass = { ...issueHass(), themes: { darkMode: false } };
  editor.setConfig(issueConfig({ accent_color: '#123456', location_color: '#abcdef', ui_theme: 'invalid' }));
  let config;
  editor.addEventListener('config-changed', event => { config = event.detail.config; });
  assert.equal(editor.shadowRoot.getElementById('ui_theme').value, 'auto');

  for (const preference of ['dark', 'light', 'auto']) {
    const select = editor.shadowRoot.getElementById('ui_theme');
    select.value = preference;
    select.dispatchEvent({ type: 'change', target: select });
    assert.equal(config.ui_theme, preference === 'auto' ? undefined : preference);
    assert.equal(Object.hasOwn(config, 'ui_theme'), preference !== 'auto');
    assert.equal(config.accent_color, '#123456');
    assert.equal(config.location_color, '#abcdef');
    assert.equal(config.basemap_style, 'dark');
    editor.setConfig(config);
    assert.equal(editor.shadowRoot.getElementById('ui_theme').value, preference);
    assert.equal(editor.getAttribute('data-theme'), 'light');
    assert.equal(editor.getAttribute('data-ui-theme'), 'auto');
  }
});

test('editor opacity percentages round-trip as fractional configuration, including defaults and clearing', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  let config;
  editor.addEventListener('config-changed', event => { config = event.detail.config; });
  editor.setConfig(issueConfig({ radar_opacity: 0.65, chrome_opacity: 0.85 }));
  const weather = editor.shadowRoot.getElementById('radar_opacity');
  const controls = editor.shadowRoot.getElementById('chrome_opacity');
  assert.equal(weather.value, '65');
  assert.equal(controls.value, '85');
  weather.value = '45';
  controls.value = '20';
  weather.dispatchEvent({ type: 'change', target: weather });
  assert.equal(config.radar_opacity, 0.45);
  assert.equal(config.chrome_opacity, 0.2);
  editor.setConfig(config);
  assert.equal(editor.shadowRoot.getElementById('radar_opacity').value, '45');
  assert.equal(editor.shadowRoot.getElementById('chrome_opacity').value, '20');
  const updatedWeather = editor.shadowRoot.getElementById('radar_opacity');
  updatedWeather.value = '';
  updatedWeather.dispatchEvent({ type: 'change', target: updatedWeather });
  assert.equal(Object.hasOwn(config, 'radar_opacity'), false);
  editor.setConfig(issueConfig());
  assert.equal(editor.shadowRoot.getElementById('radar_opacity').value, '70');
  assert.equal(editor.shadowRoot.getElementById('chrome_opacity').value, '100');
});

test('new custom accents start with a readable theme neutral and preserve an existing colour', () => {
  const harness = createHarness();
  for (const [darkMode, ui_theme, expected] of [
    [false, undefined, '#26384b'],
    [true, undefined, '#edf1f5'],
    [false, 'dark', '#edf1f5'],
    [true, 'light', '#26384b'],
  ]) {
    const editor = new harness.Editor();
    editor.hass = { ...issueHass(), themes: { darkMode } };
    editor.setConfig(issueConfig({ ui_theme }));
    let config;
    editor.addEventListener('config-changed', event => { config = event.detail.config; });
    const toggle = editor.shadowRoot.getElementById('use_custom_accent_color');
    toggle.checked = true;
    toggle.dispatchEvent({ type: 'change', target: toggle });
    assert.equal(config.accent_color, expected);
    editor.setConfig({ ...config, accent_color: '#2468ac' });
    editor._valueChanged();
    assert.equal(config.accent_color, '#2468ac');
  }
});

test('editor provider changes clear the previous API key without restoring it on the next change', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  const changedConfigs = [];
  editor.addEventListener('config-changed', (event) => changedConfigs.push(event.detail.config));
  editor.setConfig({
    layer: 'reflectivity',
    basemap_provider: 'carto',
    basemap_style: 'light',
    basemap_api_key: 'stale-stadia-secret',
    carto_api_key: 'carto-only-secret',
    show_attribution: true,
  });

  const provider = editor.shadowRoot.getElementById('basemap_provider');
  const apiKey = editor.shadowRoot.getElementById('basemap_api_key');
  const showAttribution = editor.shadowRoot.getElementById('show_attribution');
  assert.equal(provider.value, 'carto');
  assert.equal(apiKey.value, 'carto-only-secret');

  provider.value = 'bom';
  provider.dispatchEvent({ type: 'change', target: provider });
  assert.equal(changedConfigs.length, 1);
  assert.equal(changedConfigs[0].basemap_provider, 'bom');
  assert.equal(Object.hasOwn(changedConfigs[0], 'basemap_api_key'), false);
  assert.equal(Object.hasOwn(changedConfigs[0], 'carto_api_key'), false);
  assert.equal(apiKey.value, '');

  showAttribution.checked = false;
  showAttribution.dispatchEvent({ type: 'change', target: showAttribution });
  assert.equal(changedConfigs.length, 2);
  assert.equal(changedConfigs[1].show_attribution, false);
  assert.equal(Object.hasOwn(changedConfigs[1], 'basemap_api_key'), false);
  assert.equal(Object.hasOwn(changedConfigs[1], 'carto_api_key'), false);
});

test('editor keeps and trims a CARTO key without retaining a legacy provider key', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  let changedConfig;
  editor.addEventListener('config-changed', (event) => { changedConfig = event.detail.config; });
  editor.setConfig({
    layer: 'reflectivity',
    basemap_provider: 'carto',
    basemap_style: 'light',
    basemap_api_key: 'stale-stadia-key',
    carto_api_key: 'old-carto-key',
  });

  const apiKey = editor.shadowRoot.getElementById('basemap_api_key');
  apiKey.value = '  replacement ?&/  ';
  apiKey.dispatchEvent({ type: 'change', target: apiKey });

  assert.equal(changedConfig.basemap_provider, 'carto');
  assert.equal(changedConfig.carto_api_key, 'replacement ?&/');
  assert.equal(Object.hasOwn(changedConfig, 'basemap_api_key'), false);
});

test('editor hides and removes an unscoped legacy key from an existing CARTO config', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  let changedConfig;
  editor.addEventListener('config-changed', (event) => { changedConfig = event.detail.config; });
  editor.setConfig({
    layer: 'reflectivity',
    basemap_provider: 'carto',
    basemap_style: 'light',
    basemap_api_key: 'must-not-be-sent-to-carto',
    show_attribution: true,
  });

  const apiKey = editor.shadowRoot.getElementById('basemap_api_key');
  const showAttribution = editor.shadowRoot.getElementById('show_attribution');
  assert.equal(apiKey.value, '');

  showAttribution.checked = false;
  showAttribution.dispatchEvent({ type: 'change', target: showAttribution });

  assert.equal(Object.hasOwn(changedConfig, 'basemap_api_key'), false);
  assert.equal(Object.hasOwn(changedConfig, 'carto_api_key'), false);
  assert.equal(changedConfig.show_attribution, false);
});

test('editor stores a newly entered key for the provider selected after a Home Assistant rerender', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  const changedConfigs = [];
  editor.addEventListener('config-changed', (event) => changedConfigs.push(event.detail.config));
  editor.setConfig({
    layer: 'reflectivity',
    basemap_provider: 'carto',
    basemap_style: 'light',
    carto_api_key: 'old-carto-key',
  });

  const provider = editor.shadowRoot.getElementById('basemap_provider');
  provider.value = 'stadia';
  provider.dispatchEvent({ type: 'change', target: provider });
  assert.equal(Object.hasOwn(changedConfigs.at(-1), 'carto_api_key'), false);
  assert.equal(Object.hasOwn(changedConfigs.at(-1), 'basemap_api_key'), false);

  editor.setConfig(changedConfigs.at(-1));
  const apiKey = editor.shadowRoot.getElementById('basemap_api_key');
  assert.equal(apiKey.value, '');
  apiKey.value = '  new-stadia-key  ';
  apiKey.dispatchEvent({ type: 'change', target: apiKey });

  assert.equal(changedConfigs.at(-1).basemap_provider, 'stadia');
  assert.equal(changedConfigs.at(-1).basemap_api_key, 'new-stadia-key');
  assert.equal(Object.hasOwn(changedConfigs.at(-1), 'carto_api_key'), false);
});

test('duplicate bundle evaluation preserves existing custom elements and card metadata', () => {
  const harness = createHarness();
  assert.deepEqual(harness.customElements.defineAttempts, ['bom-radar-card', 'bom-radar-card-editor']);
  assert.equal(harness.window.customCards.length, 1);

  // Simulate the registry race where get() misses an existing definition but
  // define() observes it. Browsers report this duplicate-name error.
  harness.customElements.hideNextGet('bom-radar-card');
  harness.customElements.hideNextGet('bom-radar-card-editor');
  assert.doesNotThrow(() => evaluateLifecycleBundle(harness.sandbox));

  assert.deepEqual(harness.customElements.defineAttempts, [
    'bom-radar-card',
    'bom-radar-card-editor',
    'bom-radar-card',
    'bom-radar-card-editor',
  ]);
  assert.equal(harness.window.customCards.length, 1);
  assert.equal(harness.customElements.get('bom-radar-card'), harness.Card);
});

test('map locking is opt-in and updates gesture options when toggled', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig());
  const gestures = ['dragging', 'touchZoom', 'scrollWheelZoom', 'doubleClickZoom', 'boxZoom', 'keyboard', 'tapHold'];
  assert.equal(card._config.lock_map, false);
  for (const gesture of gestures) assert.equal(card._map.options[gesture], undefined);
  const firstMap = card._map;
  card.setConfig(issueConfig({ lock_map: true, center_latitude: -32, center_longitude: 150 }));
  await flushUntil(() => card._map && card._map !== firstMap && timeline(card)?.children.length === 9);
  assert.equal(firstMap.removed, true);
  for (const gesture of gestures) assert.equal(card._map.options[gesture], false);
  assert.deepEqual(Array.from(card._map.options.center), [-32, 150]);
  const lockedMap = card._map;
  card.setConfig(issueConfig({ lock_map: false }));
  await flushUntil(() => card._map && card._map !== lockedMap && timeline(card)?.children.length === 9);
  for (const gesture of gestures) assert.equal(card._map.options[gesture], undefined);
  setConnected(card, false);
});

test('locked recenter preserves custom starting centre and playback and layer controls remain usable', async () => {
  const harness = createHarness({ renderControlContainers: true });
  const card = await initializeCard(harness, issueConfig({ lock_map: true, show_recenter: true,
    show_playback: true, show_layer_switcher: true, center_latitude: -32, center_longitude: 150 }));
  let destination;
  card._map.panTo = center => { destination = Array.from(center); };
  const recenter = card.shadowRoot.querySelector('.bom-recenter-button');
  assert.equal(recenter.getAttribute('aria-label'), 'Return to starting location');
  recenter.click();
  assert.deepEqual(destination, [-32, 150]);
  card.shadowRoot.getElementById('play-btn').click();
  assert.equal(card._playing, false);
  card._layerSwitcher.button.click();
  assert.equal(card._layerSwitcher.panel.classList.contains('is-open'), true);
  setConnected(card, false);
});

test('selected radar centres the map and recenter control while keeping the home marker independent', async () => {
  const harness = createHarness({ renderControlContainers: true });
  const station = getRadarStation('4');
  const card = await initializeCard(harness, issueConfig({
    radar_station: 4, center_latitude: -31, center_longitude: 151,
    show_marker: true, show_recenter: true,
  }));
  assert.deepEqual(Array.from(card._map.options.center), [station.latitude, station.longitude]);
  const homeMarker = harness.leafletState.markers.find(marker => marker.options?.icon?.className === 'marker-dot');
  assert.ok(homeMarker, 'Home Assistant home marker remains present');
  assert.deepEqual(Array.from(homeMarker.latlng), [-27.55, 153.08]);
  const recenter = card.shadowRoot.querySelector('.bom-recenter-button');
  assert.equal(recenter.getAttribute('aria-label'), `Centre on ${station.name}`);
  let destination;
  card._map.panTo = center => { destination = Array.from(center); };
  recenter.click();
  assert.deepEqual(destination, [station.latitude, station.longitude]);
  setConnected(card, false);
});

test('range rings follow zoom and committed layer, replacing old groups and cleaning up', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({
    radar_station: '4', show_range_rings: true, layer: 'reflectivity',
  }));
  assert.equal(card._radarRangeLayer.layers.filter(layer => layer.options.radius).length, 2);
  assert.deepEqual(card._radarRangeLayer.layers.filter(layer => layer.options.radius).map(layer => layer.options.radius), [200000, 100000]);
  const oldGroup = card._radarRangeLayer;
  card._map.setZoom(9);
  assert.equal(card._radarRangeLayer.layers.filter(layer => layer.options.radius).length, 3);
  assert.deepEqual(card._radarRangeLayer.layers.filter(layer => layer.options.radius).map(layer => layer.options.radius), [60000, 40000, 20000]);
  assert.equal(card._map.hasLayer(oldGroup), false);
  assert.ok(card._radarRangeLayer.layers.filter(layer => layer.options.icon).some(layer => layer.options.icon.html === '60 km'));

  const refresh = card._refreshData;
  card._refreshData = async () => { throw new Error('simulated failed layer refresh'); };
  await card._setLayer('air_temperature');
  card._refreshData = refresh;
  assert.equal(card._config.layer, 'reflectivity');
  assert.ok(card._radarRangeLayer, 'rings return after a failed switch to a non-radar layer');

  setConnected(card, false);
  assert.equal(card._radarRangeLayer, null);
});

test('a failed switch made before any imagery displays restores the range rings of the restored product', async () => {
  const control = { mode: 'fail', held: [] };
  const harness = createHarness({
    tileResponder: () => (control.mode === 'fail' ? false : new Promise((resolve) => control.held.push(resolve))),
  });
  const card = new harness.Card();
  card.setConfig(issueConfig({ radar_station: '4', show_range_rings: true }));
  card.hass = issueHass();
  setConnected(card, true);
  await failTilesThroughRetry(harness, 18);
  await flushUntil(() => radarStatus(card)?.dataset.state === 'unavailable');
  card._map.setZoom(8);
  assert.ok(card._radarRangeLayer, 'rings mark the selected radar on reflectivity');

  // A zoom during the switch re-syncs the rings with the pending forecast
  // layer, which carries none. The switch then fails.
  control.mode = 'hold';
  const switchToTemperature = card._setLayer('air_temperature');
  await flushUntil(() => control.held.length > 0, 'temperature tiles were not requested');
  card._map.setZoom(7);
  assert.equal(card._radarRangeLayer, null);
  control.mode = 'fail';
  control.held.splice(0).forEach((resolve) => resolve(false));
  await failTilesThroughRetry(harness, 18);
  await switchToTemperature;
  assert.equal(card._config.layer, 'reflectivity');
  assert.ok(card._radarRangeLayer, 'the rings return with the restored selection');
  setConnected(card, false);
});

const ringRadii = (card) => (card._radarRangeLayer?.layers ?? [])
  .filter((layer) => layer.options.radius).map((layer) => layer.options.radius);
const stationLabel = (card) => (card._radarRangeLayer?.layers ?? [])
  .find((layer) => layer.options.icon?.className === 'bom-radar-station')?.options.icon.html ?? null;

test('range rings default off, require a station, and disappear below zoom six', async () => {
  const harness = createHarness();
  const defaultCard = await initializeCard(harness, issueConfig({ radar_station: '4' }));
  assert.equal(defaultCard._config.show_range_rings, false);
  assert.deepEqual(ringRadii(defaultCard), []);
  assert.match(stationLabel(defaultCard), />Newcastle · National map</, 'the selected radar is marked without rings');
  setConnected(defaultCard, false);

  const noStation = await initializeCard(harness, issueConfig({ show_range_rings: true }));
  assert.equal(noStation._radarRangeLayer, null);
  setConnected(noStation, false);

  const tooLow = await initializeCard(harness, issueConfig({ radar_station: '4', show_range_rings: true, zoom_level: 5 }));
  assert.deepEqual(ringRadii(tooLow), []);
  assert.ok(stationLabel(tooLow), 'the radar marker stays visible below zoom six');
  setConnected(tooLow, false);
});

test('retired and unknown radar ids open at the configured centre or home instead of failing', async () => {
  const harness = createHarness();
  const retired = await initializeCard(harness, issueConfig({
    radar_station: '15', center_latitude: -20.7, center_longitude: 116.9, show_range_rings: true,
  }));
  assert.equal(retired._config.radar_station, null);
  assert.deepEqual(Array.from(retired._map.options.center), [-20.7, 116.9]);
  assert.equal(retired._radarRangeLayer, null);
  assert.match(String(harness.consoleMessages.warn.at(-1)[0]), /retired the Dampier radar \(replaced by Karratha\)/);
  setConnected(retired, false);

  const unknown = await initializeCard(harness, issueConfig({ radar_station: 'unknown' }));
  assert.deepEqual(Array.from(unknown._map.options.center), [-27.55, 153.08], 'falls back to the home location');
  assert.match(String(harness.consoleMessages.warn.at(-1)[0]), /BOM does not list this station/);
  const warnings = harness.consoleMessages.warn.length;
  unknown.setConfig(issueConfig({ radar_station: 'unknown', zoom_level: 8 }));
  assert.equal(harness.consoleMessages.warn.length, warnings, 'repeated editor previews do not repeat the warning');
  setConnected(unknown, false);
});

test('editor explains a retired radar and keeps custom coordinates editable', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  editor.setConfig(issueConfig({ radar_station: 15, center_latitude: -20.7, center_longitude: 116.9 }));
  const html = editor.shadowRoot.innerHTML;
  assert.equal(editor.shadowRoot.getElementById('radar_station').value, 'Dampier (retired)');
  assert.match(html, /id="radar-station-warning" role="status">BOM has retired the Dampier radar \(replaced by Karratha\)\. The map uses your coordinates or home location\./);
  assert.match(html, /aria-describedby="radar-station-warning radar-station-help"/);
  assert.doesNotMatch(html, /id="center_latitude" disabled/);
  assert.doesNotMatch(html, /id="show_range_rings"/, 'rings need a current radar');
  assert.equal(searchRadarStations('dampier', RADAR_STATIONS).length, 0, 'Dampier is no longer offered');

  editor.setConfig(issueConfig({ radar_station: '999' }));
  assert.equal(editor.shadowRoot.getElementById('radar_station').value, 'Unknown station');
  assert.match(editor.shadowRoot.innerHTML, /BOM does not list this station\./);

  editor.setConfig(issueConfig({ radar_station: '4' }));
  assert.doesNotMatch(editor.shadowRoot.innerHTML, /radar-station-warning/);
});

test('a locked map centred on a radar recenters on the station and keeps rings through zoom', async () => {
  const harness = createHarness({ renderControlContainers: true });
  const station = getRadarStation('4');
  const card = await initializeCard(harness, issueConfig({
    radar_station: '4', lock_map: true, show_recenter: true, show_marker: true, show_range_rings: true,
  }));
  assert.equal(card._map.options.dragging, false);
  assert.deepEqual(Array.from(card._map.options.center), [station.latitude, station.longitude]);
  let destination;
  card._map.panTo = (center) => { destination = Array.from(center); };
  card.shadowRoot.querySelector('.bom-recenter-button').click();
  assert.deepEqual(destination, [station.latitude, station.longitude]);
  card._map.setZoom(8);
  assert.deepEqual(ringRadii(card), [100000, 50000]);
  card._map.setZoom(10);
  assert.deepEqual(ringRadii(card), [30000, 20000, 10000]);
  setConnected(card, false);
});

test('an existing dashboard without radar options behaves exactly as before', async () => {
  const harness = createHarness({ renderControlContainers: true });
  const card = await initializeCard(harness, issueConfig({ show_recenter: true, show_marker: true }));
  assert.equal(card._config.radar_station, null);
  assert.equal(card._config.show_range_rings, false);
  assert.equal(card._radarRangeLayer, null);
  assert.deepEqual(Array.from(card._map.options.center), [-27.55, 153.08]);
  assert.equal(harness.leafletState.circles.length, 0);
  assert.equal(card.shadowRoot.querySelector('.bom-recenter-button').getAttribute('aria-label'), 'Return to home location');
  setConnected(card, false);
});

test('editor preserves custom centre when switching away from a selected radar', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  const emitted = [];
  editor.addEventListener('config-changed', event => emitted.push(event.detail.config));
  editor.setConfig(issueConfig({ radar_station: '4', center_latitude: -31.5, center_longitude: 150.5, show_range_rings: true }));
  const radar = editor.shadowRoot.getElementById('radar_station');
  const rings = editor.shadowRoot.getElementById('show_range_rings');
  assert.equal(radar.value, 'Newcastle');
  assert.equal(rings.checked, true);
  editor._chooseRadarStation('');
  const config = emitted.at(-1);
  assert.equal(Object.hasOwn(config, 'radar_station'), false);
  assert.equal(config.center_latitude, -31.5);
  assert.equal(config.center_longitude, 150.5);
  editor.setConfig(config);
  assert.equal(editor.shadowRoot.getElementById('radar_station').value, '');
  assert.equal(editor.shadowRoot.getElementById('radar_view_national').checked, true);
  assert.equal(editor.shadowRoot.getElementById('center_latitude').value, '-31.5');
  assert.equal(editor.shadowRoot.getElementById('center_longitude').value, '150.5');
});

test('editor saves lock_map independently of recenter visibility and round-trips both states', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  let config;
  editor.addEventListener('config-changed', event => { config = event.detail.config; });
  editor.setConfig(issueConfig({ show_recenter: false }));
  assert.equal(editor.shadowRoot.getElementById('lock_map').checked, false);
  for (const checked of [true, false]) {
    const toggle = editor.shadowRoot.getElementById('lock_map');
    toggle.checked = checked;
    toggle.dispatchEvent({ type: 'change', target: toggle });
    assert.equal(config.lock_map, checked);
    assert.equal(config.show_recenter, false);
    editor.setConfig(config);
    assert.equal(editor.shadowRoot.getElementById('lock_map').checked, checked);
  }
});

test('locked map allows the first wake swipe to scroll without activating hidden controls', async () => {
  const harness = createHarness({ renderControlContainers: true });
  const card = await initializeCard(harness, issueConfig({ lock_map: true, auto_hide_controls: true }));
  const content = card.shadowRoot.querySelector('.card-content');
  const map = card.shadowRoot.getElementById('map');
  harness.scheduler.runNextTimeout(10_000);
  for (const type of ['pointerdown', 'touchstart', 'pointermove', 'touchmove']) {
    const event = dispatchToolbarActivity(content, type, map, { pointerType: 'touch' });
    assert.equal(event.defaultPrevented, undefined, type);
    assert.equal(event.propagationStopped, true, type);
  }
  assert.equal(content.classList.contains('is-idle'), false);
  const end = dispatchToolbarActivity(harness.window, 'pointerup', map, { pointerType: 'touch' });
  assert.equal(end.defaultPrevented, undefined);
  assert.equal(dispatchToolbarActivity(content, 'click', map).defaultPrevented, true);
  assert.equal(dispatchToolbarActivity(content, 'pointerdown', map).defaultPrevented, undefined);
  dispatchToolbarActivity(harness.window, 'pointercancel', map);
  assert.equal(dispatchToolbarActivity(content, 'click', map).defaultPrevented, undefined);
  setConnected(card, false);
});

// --- Keeping the last usable radar frame on screen -------------------------

function setClockOffset(harness, offsetMs) {
  harness.RealDate ||= vm.runInContext('Date', harness.sandbox);
  const RealDate = harness.RealDate;
  harness.sandbox.Date = class extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [RealDate.now() + offsetMs]));
    }

    static now() {
      return RealDate.now() + offsetMs;
    }
  };
}

function radarFrameLayers(card) {
  return card._map.layers.filter((layer) => typeof layer.createTile === 'function');
}

function radarStatus(card) {
  return card.shadowRoot.querySelector('.radar-status');
}

function timeLabel(card) {
  return card.shadowRoot.getElementById('time-label').textContent;
}

async function failTilesThroughRetry(harness, count) {
  await flushLong(
    () => harness.scheduler.activeTimeoutDelays().filter((delay) => delay === 1000).length >= count,
    `expected ${count} tile retries to be scheduled`,
  );
  for (let retry = 0; retry < count; retry += 1) harness.scheduler.runNextTimeout(1000);
}

async function drainMicrotasks() {
  for (let attempt = 0; attempt < 20; attempt += 1) await Promise.resolve();
}

function runAnimationStep(harness) {
  const delay = harness.scheduler.activeTimeoutDelays().find((candidate) => candidate === 500 || candidate === 1500);
  assert.ok(delay, 'expected a playback timer');
  harness.scheduler.runNextTimeout(delay);
}

test('a throttled refresh keeps the visible frame and time until the replacement frame is ready', async () => {
  let holdTiles = false;
  const held = [];
  const harness = createHarness({
    tileResponder: () => (holdTiles ? new Promise((resolve) => held.push(resolve)) : true),
  });
  const card = await initializeCard(harness, issueConfig({ show_layer_label: true }));
  const originalLayers = [...card._radarLayers];
  const visibleLayer = originalLayers[card._currentFrame];
  const originalLabel = timeLabel(card);
  assert.equal(visibleLayer.opacity, 0.7);

  setClockOffset(harness, 10 * 60_000);
  holdTiles = true;
  const refresh = card._refreshData();
  await flushUntil(() => held.length === 18, 'replacement tiles were not requested');
  await drainMicrotasks();

  const prepared = radarFrameLayers(card).filter((layer) => !originalLayers.includes(layer));
  assert.equal(prepared.length, 9, 'the replacement set is prepared behind the visible one');
  assert.ok(prepared.every((layer) => layer.opacity === 0), 'replacement frames stay hidden while loading');
  assert.equal(visibleLayer.opacity, 0.7, 'no blank flash: the visible frame stays on screen');
  assert.ok(card._radarLayers.every((layer, index) => layer === originalLayers[index]));
  assert.equal(timeLabel(card), originalLabel, 'the time label does not move ahead of the imagery');
  assert.ok(harness.scheduler.activeTimeoutDelays().includes(500), 'playback continues while preparing');

  held.splice(0).forEach((resolve) => resolve(true));
  await refresh;

  assert.ok(originalLayers.every((layer) => !card._map.hasLayer(layer)), 'the old frames are removed on commit');
  assert.equal(radarFrameLayers(card).length, 9);
  assert.deepEqual(card._radarLayers.map((layer) => layer.opacity > 0), card._radarLayers.map((_, index) => index === card._currentFrame));
  assert.notEqual(timeLabel(card), originalLabel, 'imagery and time label change together');
  assert.equal(radarStatus(card), null);
  setConnected(card, false);
});

test('a genuinely dry frame, whose tiles load fully transparent, counts as current imagery', async () => {
  // BOM serves dry areas as valid transparent PNGs. Loading, not pixel content,
  // decides whether a tile is usable.
  const harness = createHarness({ tileResponder: () => true });
  const card = await initializeCard(harness, issueConfig());
  const frame = card._radarLayers[card._currentFrame];
  assert.ok(Object.values(frame._tiles).every((tile) => tile.el.dataset.bomTile === 'loaded'));
  assert.equal(frame.getBomFrameState(), 'ready');
  assert.equal(radarStatus(card), null);
  assert.equal(card.shadowRoot.querySelector('.card-content').classList.contains('has-stale-radar'), false);
  setConnected(card, false);
});

test('losing the network keeps the previous frames with their actual time and age, then recovers', async () => {
  let offline = false;
  const harness = createHarness({
    imageResponder: () => !offline,
    tileResponder: () => !offline,
  });
  const card = await initializeCard(harness, issueConfig());
  const originalLayers = [...card._radarLayers];
  const originalTimestamps = [...card._timestamps];
  const originalLabel = timeLabel(card);

  setClockOffset(harness, 20 * 60_000);
  offline = true;
  const refresh = card._refreshData();
  await failTilesThroughRetry(harness, 18);
  await refresh;

  assert.ok(card._radarLayers.every((layer, index) => layer === originalLayers[index]));
  assert.ok(originalLayers.every((layer) => card._map.hasLayer(layer)));
  assert.equal(radarFrameLayers(card).length, 9, 'the failed replacement set is discarded');
  assert.equal(JSON.stringify(card._timestamps), JSON.stringify(originalTimestamps));
  assert.equal(timeLabel(card), originalLabel, 'the time label never advances over old imagery');
  assert.equal(card._radarLayers[card._currentFrame].opacity, 0.7);
  assert.equal(radarStatus(card).dataset.state, 'stale');
  assert.match(radarStatus(card).textContent, /^No new picture from BOM · (2\d|3\d) min old$/);
  assert.equal(card.shadowRoot.querySelector('.card-content').classList.contains('has-stale-radar'), true);
  assert.ok(harness.scheduler.activeTimeoutDelays().some((delay) => delay === 500 || delay === 1500),
    'playback of the retained frames continues');
  assert.match(String(harness.consoleMessages.warn.at(-1)[0]), /Refresh failed/);

  offline = false;
  await card._refreshData();
  assert.ok(originalLayers.every((layer) => !card._map.hasLayer(layer)), 'the next successful refresh recovers');
  assert.notEqual(timeLabel(card), originalLabel);
  assert.equal(radarStatus(card), null);
  assert.equal(card.shadowRoot.querySelector('.card-content').classList.contains('has-stale-radar'), false);
  setConnected(card, false);
});

test('a failed forecast refresh only warns after an hour', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ frame_count: 1, layer: 'forecast_rain_chance_daily' }));
  card._markRadarUpdateFailed();
  assert.equal(radarStatus(card), null);
  setClockOffset(harness, 61 * 60_000);
  card._syncRadarStatus();
  assert.match(radarStatus(card).textContent, /^No new forecast from BOM · loaded 1 h ago$/);
  setConnected(card, false);
});

test('a refresh that never completes is abandoned after a bounded wait', async () => {
  let stalled = false;
  const harness = createHarness({ tileResponder: () => (stalled ? undefined : true) });
  const card = await initializeCard(harness, issueConfig());
  const originalLayers = [...card._radarLayers];
  setClockOffset(harness, 25 * 60_000);
  stalled = true;
  const refresh = card._refreshData();
  await flushUntil(() => harness.scheduler.activeTimeoutDelays().includes(20_000));
  harness.scheduler.runNextTimeout(20_000);
  await refresh;

  assert.ok(card._radarLayers.every((layer, index) => layer === originalLayers[index]));
  assert.equal(radarFrameLayers(card).length, 9);
  assert.equal(radarStatus(card).dataset.state, 'stale');
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(20_000), false);
  setConnected(card, false);
});

test('one failed visible tile keeps its frame off screen and out of playback', async () => {
  let failingUrl = null;
  let failFromRequest = Infinity;
  const harness = createHarness({
    tileResponder: (url, request) => {
      // The newest frame is requested first; fail its second tile.
      if (failingUrl === null && request.index === failFromRequest + 1) failingUrl = url;
      return url !== failingUrl;
    },
  });
  const card = await initializeCard(harness, issueConfig());

  setClockOffset(harness, 5 * 60_000);
  failFromRequest = harness.tileRequests.length;
  const refresh = card._refreshData();
  await failTilesThroughRetry(harness, 1);
  await refresh;

  assert.ok(failingUrl);
  const newest = card._timestamps.length - 1;
  assert.ok(failingUrl.includes(`time=${card._timestamps[newest]}`));
  assert.equal(card._radarLayers[newest].getBomFrameState(), 'failed');
  assert.equal(card._currentFrame, newest - 1, 'the nearest complete frame is shown instead');
  assert.equal(card._radarLayers[newest].opacity, 0);
  const dots = timeline(card).children;
  assert.ok(dots[newest].classList.contains('unavailable'));
  assert.equal(radarStatus(card), null, 'one late picture is normal and gets no warning');
  setClockOffset(harness, 25 * 60_000);
  card._syncRadarStatus();
  assert.equal(radarStatus(card).dataset.state, 'stale', 'the newest picture is overdue');
  assert.match(radarStatus(card).textContent, /^No new picture from BOM · \d+ min old$/);
  const labelBefore = timeLabel(card);
  scrubToFrame(card, newest);
  assert.equal(card._currentFrame, newest - 1, 'an unavailable frame cannot be selected');
  assert.equal(timeLabel(card), labelBefore);
  assert.equal(card._playing, false, 'scrubbing to the nearest ready frame pauses playback');
  card.shadowRoot.getElementById('play-btn').click();

  const visited = new Set();
  for (let step = 0; step < 20; step += 1) {
    runAnimationStep(harness);
    visited.add(card._currentFrame);
  }
  assert.equal(visited.has(newest), false, 'playback skips the unavailable frame');
  assert.equal(visited.size, card._timestamps.length - 1);
  setConnected(card, false);
});

test('a layer switch with tile requests in flight is discarded when the user switches again', async () => {
  const heldRainRate = [];
  let holdRainRate = false;
  const harness = createHarness({
    tileResponder: (url) => (holdRainRate && url.includes(BOM_LAYERS.rain_rate.id)
      ? new Promise((resolve) => heldRainRate.push(resolve)) : true),
  });
  const card = await initializeCard(harness, issueConfig({ show_layer_label: true, show_layer_switcher: true }));
  const reflectivityLayers = [...card._radarLayers];

  holdRainRate = true;
  const toRainRate = card._setLayer('rain_rate');
  await flushUntil(() => heldRainRate.length === 18, 'rain-rate tiles were not requested');
  const rainRateLayers = radarFrameLayers(card).filter((layer) => !reflectivityLayers.includes(layer));
  assert.equal(rainRateLayers.length, 9);
  assert.equal(card._committedRadarLayerKey, 'reflectivity');
  assert.match(card.shadowRoot.querySelector('.layer-badge').innerHTML, /Rain reflectivity/);
  assert.equal(card._radarLayers[card._currentFrame].opacity, 0.7);

  await card._setLayer('air_temperature');
  assert.equal(card._committedRadarLayerKey, 'air_temperature');
  assert.ok(rainRateLayers.every((layer) => !card._map.hasLayer(layer)), 'in-flight frames are removed');

  heldRainRate.forEach((resolve) => resolve(true));
  await toRainRate;
  await drainMicrotasks();
  assert.equal(card._config.layer, 'air_temperature');
  assert.equal(card._committedRadarLayerKey, 'air_temperature');
  assert.ok(rainRateLayers.every((layer) => !card._map.hasLayer(layer)), 'late tiles cannot commit');
  assert.equal(radarFrameLayers(card).length, card._timestamps.length);
  assert.match(card.shadowRoot.querySelector('.layer-badge').innerHTML, /Air temperature/);
  setConnected(card, false);
});

// --- A product switch overlapping the five-minute refresh -------------------

function runFiveMinuteRefresh(harness) {
  const timer = [...harness.scheduler.intervals.values()].find((candidate) => candidate.delay === 300000);
  assert.ok(timer, 'expected the five-minute refresh timer');
  return timer.callback();
}

function createProductTileHarness(productKey) {
  const control = { mode: 'ok', held: [] };
  const harness = createHarness({
    tileResponder: (url) => {
      if (!url.includes(BOM_LAYERS[productKey].id) || control.mode === 'ok') return true;
      if (control.mode === 'fail') return false;
      return new Promise((resolve) => control.held.push(resolve));
    },
  });
  return { harness, control };
}

// The selection the next refresh loads, the product on screen, its picker
// state, label and imagery must all name the same product.
function assertShowsProduct(card, layerKey) {
  const { id, name } = BOM_LAYERS[layerKey];
  assert.equal(card._config.layer, layerKey, 'selected product');
  assert.equal(card._committedRadarLayerKey, layerKey, 'displayed product');
  assert.ok(card._radarLayers.every((layer) => layer.getTileUrl({ z: 0, x: 1, y: 0 }).includes(id)), 'displayed imagery');
  assert.equal(card._layerSwitcher.button.title, `Weather layer · ${name}`);
  const pressed = card._layerSwitcher.panel.querySelectorAll('.bom-layer-option')
    .filter((option) => option.getAttribute('aria-pressed') === 'true')
    .map((option) => option.dataset.layer);
  assert.deepEqual(pressed, [layerKey], 'picker selection');
  assert.ok(card.shadowRoot.querySelector('.layer-badge').innerHTML.includes(name), 'layer badge');
  assert.equal(card._radarLayers[card._currentFrame].opacity, 0.7, 'a displayed frame is visible');
}

test('a refresh that takes over a pending switch rolls an unavailable target back to the displayed product', async () => {
  const { harness, control } = createProductTileHarness('rain_rate');
  const card = await initializeCard(harness, issueConfig({ show_layer_label: true, show_layer_switcher: true }));
  const reflectivityLayers = [...card._radarLayers];
  const reflectivityLabel = timeLabel(card);

  control.mode = 'hold';
  const switchToRainRate = card._setLayer('rain_rate');
  await flushUntil(() => control.held.length === 18, 'rain-rate tiles were not requested');

  // The refresh timer fires mid-switch. It loads the selected product,
  // superseding the switch's own load, and rain-rate imagery is unavailable.
  control.mode = 'fail';
  const refresh = runFiveMinuteRefresh(harness);
  await switchToRainRate;
  await failTilesThroughRetry(harness, 18);
  await refresh;
  control.held.splice(0).forEach((resolve) => resolve(true));
  await drainMicrotasks();
  assertShowsProduct(card, 'reflectivity');
  assert.ok(card._radarLayers.every((layer, index) => layer === reflectivityLayers[index]));
  assert.equal(radarFrameLayers(card).length, 9, 'no rain-rate frames remain mounted');
  assert.equal(timeLabel(card), reflectivityLabel);
  assert.equal(radarStatus(card), null, 'the displayed product has not failed a refresh');
  assert.equal(card._playing, true);
  assert.ok(harness.scheduler.activeTimeoutDelays().some((delay) => delay === 500 || delay === 1500),
    'playback of the displayed product continues');
  assert.match(String(harness.consoleMessages.warn.at(-1)[0]), /Failed to switch to layer "rain_rate"/);

  // The next tick refreshes the product on screen, not the failed target.
  setClockOffset(harness, 5 * 60_000);
  const requestsBeforeTick = harness.tileRequests.length;
  await runFiveMinuteRefresh(harness);
  const tickRequests = harness.tileRequests.slice(requestsBeforeTick);
  assert.ok(tickRequests.length > 0);
  assert.ok(tickRequests.every(({ url }) => url.includes(BOM_LAYERS.reflectivity.id)));
  assertShowsProduct(card, 'reflectivity');
  assert.equal(radarStatus(card), null);

  // Choosing the product again is a fresh attempt, not ignored as selected.
  control.mode = 'ok';
  await card._setLayer('rain_rate');
  assertShowsProduct(card, 'rain_rate');
  assert.equal(radarStatus(card), null);
  setConnected(card, false);
});

for (const supersedingLayer of ['air_temperature', 'reflectivity']) {
  test(`choosing ${supersedingLayer} while a refresh-owned switch is pending wins over its late failure`, async () => {
    const { harness, control } = createProductTileHarness('rain_rate');
    const card = await initializeCard(harness, issueConfig({ show_layer_label: true, show_layer_switcher: true }));
    const reflectivityLayers = [...card._radarLayers];

    control.mode = 'hold';
    const switchToRainRate = card._setLayer('rain_rate');
    await flushUntil(() => control.held.length === 18, 'rain-rate tiles were not requested');
    const refresh = runFiveMinuteRefresh(harness);
    await flushUntil(() => control.held.length === 36, 'the refresh did not request rain-rate tiles');

    await card._setLayer(supersedingLayer);
    assertShowsProduct(card, supersedingLayer);
    assert.ok(card._radarLayers.every((layer) => !reflectivityLayers.includes(layer)), 'the chosen product loaded afresh');
    const chosenLayers = [...card._radarLayers];

    // Both superseded rain-rate loads now fail late.
    control.held.splice(0).forEach((resolve) => resolve(false));
    await Promise.all([switchToRainRate, refresh]);
    await drainMicrotasks();

    assertShowsProduct(card, supersedingLayer);
    assert.ok(card._radarLayers.every((layer, index) => layer === chosenLayers[index]));
    assert.equal(radarFrameLayers(card).length, chosenLayers.length, 'no rain-rate frames remain mounted');
    assert.equal(radarStatus(card), null);
    setConnected(card, false);
  });
}

test('a switch to an unavailable product during a pending refresh keeps the refreshed product selected', async () => {
  const { harness, control } = createProductTileHarness('reflectivity');
  const card = await initializeCard(harness, issueConfig({ show_layer_label: true, show_layer_switcher: true }));
  const reflectivityLayers = [...card._radarLayers];

  control.mode = 'hold';
  const refresh = runFiveMinuteRefresh(harness);
  await flushUntil(() => control.held.length === 18, 'reflectivity refresh tiles were not requested');

  harness.document.tileResponder = (url) => !url.includes(BOM_LAYERS.rain_rate.id);
  await (async () => {
    const switchToRainRate = card._setLayer('rain_rate');
    await failTilesThroughRetry(harness, 18);
    await switchToRainRate;
  })();
  control.held.splice(0).forEach((resolve) => resolve(true));
  await refresh;
  await drainMicrotasks();

  assertShowsProduct(card, 'reflectivity');
  assert.ok(card._radarLayers.every((layer, index) => layer === reflectivityLayers[index]));
  assert.equal(radarFrameLayers(card).length, 9);
  assert.equal(radarStatus(card), null);
  assert.match(String(harness.consoleMessages.warn.at(-1)[0]), /Failed to switch to layer "rain_rate"/);
  setConnected(card, false);
});

test('a pan during preparation discards late results from the previous view', async () => {
  let holdTiles = false;
  const held = [];
  const harness = createHarness({
    tileResponder: (url) => (holdTiles ? new Promise((resolve) => held.push({ url, resolve })) : true),
  });
  const card = await initializeCard(harness, issueConfig());
  const originalLayers = [...card._radarLayers];

  setClockOffset(harness, 5 * 60_000);
  holdTiles = true;
  const refresh = card._refreshData();
  await flushUntil(() => held.length === 18);
  const previousView = held.splice(0);

  // Leaflet moves every layer to the new view and keeps the old tiles briefly.
  for (const layer of radarFrameLayers(card)) layer.fakeSetView([{ x: 119, y: 77, z: 7 }], { retainPrevious: true });
  await flushUntil(() => held.length === 18, 'new view tiles were not requested');
  previousView.forEach(({ resolve }) => resolve(false));
  await failTilesThroughRetry(harness, 18);
  await drainMicrotasks();
  assert.ok(card._radarLayers.every((layer, index) => layer === originalLayers[index]),
    'nothing commits while the current view is still loading');

  holdTiles = false;
  held.splice(0).forEach(({ resolve }) => resolve(true));
  await refresh;
  assert.ok(originalLayers.every((layer) => !card._map.hasLayer(layer)));
  assert.equal(card._radarLayers[card._currentFrame].getBomFrameState(), 'ready',
    'failures from tiles outside the current view are ignored');
  assert.equal(radarStatus(card), null);
  setConnected(card, false);
});

test('disconnecting during preparation removes the pending frames and their timers', async () => {
  let holdTiles = false;
  const held = [];
  const harness = createHarness({
    tileResponder: () => (holdTiles ? new Promise((resolve) => held.push(resolve)) : true),
  });
  const card = await initializeCard(harness, issueConfig());
  holdTiles = true;
  const map = card._map;
  const refresh = card._refreshData();
  await flushUntil(() => held.length === 18);
  setConnected(card, false);
  held.forEach((resolve) => resolve(true));
  await refresh;

  assert.equal(map.layers.length, 0);
  assert.equal(card._radarLayers.length, 0);
  assert.equal(card._pendingRadarBatches.size, 0);
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(20_000), false);
  assert.equal(radarStatus(card), null);
});

test('startup without usable imagery shows an unavailable state and the next refresh recovers', async () => {
  let offline = true;
  const harness = createHarness({
    imageResponder: () => !offline,
    tileResponder: () => !offline,
  });
  const card = new harness.Card();
  card.setConfig(issueConfig());
  card.hass = issueHass();
  setConnected(card, true);
  await failTilesThroughRetry(harness, 18);
  await flushUntil(() => card.shadowRoot.getElementById('loading')?.classList.contains('hidden'));

  assert.equal(radarStatus(card).dataset.state, 'unavailable');
  assert.equal(radarStatus(card).textContent, 'Weather map unavailable · retrying');
  assert.equal(timeLabel(card), '--:--');
  const play = card.shadowRoot.getElementById('play-btn');
  assert.equal(play.disabled, true);
  play.click();
  assert.equal(card._playing, true, 'disabled Play preserves startup preference');
  assert.equal(timeline(card).children.length, 0);
  assert.equal(radarFrameLayers(card).length, 0, 'no transparent placeholders are left on the map');
  assert.equal(harness.scheduler.intervals.size, 1, 'the regular refresh remains scheduled');
  assert.match(String(harness.consoleMessages.warn.at(-1)[0]), /unavailable at startup/);

  offline = false;
  await [...harness.scheduler.intervals.values()][0].callback();
  assert.equal(timeline(card).children.length, 9);
  assert.notEqual(timeLabel(card), '--:--');
  assert.equal(radarStatus(card), null);
  assert.equal(play.disabled, false);
  assert.ok(harness.scheduler.activeTimeoutDelays().includes(500), 'playback starts once imagery arrives');
  setConnected(card, false);
});

test('a frame that fails after a pan gives way to the nearest complete frame', async () => {
  let failNewest = null;
  const harness = createHarness({
    tileResponder: (url) => !(failNewest && url.includes(`time=${failNewest}`)),
  });
  const card = await initializeCard(harness, issueConfig());
  card.shadowRoot.getElementById('play-btn').click();
  assert.equal(card._playing, false);
  const newest = card._timestamps.length - 1;
  assert.equal(card._currentFrame, newest);
  failNewest = card._timestamps[newest];

  for (const layer of radarFrameLayers(card)) layer.fakeSetView([{ x: 119, y: 77, z: 7 }]);
  await failTilesThroughRetry(harness, 1);
  await flushUntil(() => card._currentFrame === newest - 1, 'the failed frame was not replaced');
  assert.equal(card._radarLayers[newest].opacity, 0);
  assert.equal(card._radarLayers[newest - 1].opacity, 0.7);
  const layerConfig = BOM_LAYERS.reflectivity;
  assert.ok(timeline(card).children[newest].classList.contains('unavailable'));
  assert.equal(card._playing, false, 'a paused card stays paused');
  assert.equal(layerConfig.timeMode, 'past');
  setConnected(card, false);
});

test('a loading timeline frame cannot be selected by mouse or keyboard until its imagery is ready', async () => {
  // Slow loading: only the newest frame, requested first, arrives at startup.
  const held = [];
  const harness = createHarness({
    tileResponder: (url, request) => (request.index < 2 ? true : new Promise((resolve) => held.push({ url, resolve }))),
  });
  const card = await initializeCard(harness, issueConfig());
  const newest = card._timestamps.length - 1;
  assert.equal(card._currentFrame, newest);
  assert.equal(card._radarLayers[0].getBomFrameState(), 'pending');
  assert.equal(card._playing, true);

  const dots = timeline(card).children;
  const labelBefore = timeLabel(card);
  assert.ok(dots[0].classList.contains('pending'));
  scrubToFrame(card, 0);
  assert.equal(card._currentFrame, newest, 'a pending frame snaps to the nearest usable frame');
  assert.equal(timeLabel(card), labelBefore);
  assert.equal(card._playing, false);
  pressSliderKey(card, 'Home');
  assert.equal(card._currentFrame, newest);
  card._showFrame(0);
  assert.equal(card._currentFrame, newest);

  held.filter(({ url }) => url.includes(`time=${card._timestamps[0]}`)).forEach(({ resolve }) => resolve(true));
  await flushUntil(() => !dots[0].classList.contains('pending'), 'the first segment did not become ready');
  assert.equal(card.shadowRoot.activeElement, timeline(card), 'the slider keeps focus');
  assert.ok(dots[1].classList.contains('pending'));
  pressSliderKey(card, 'Home');
  assert.equal(card._currentFrame, 0);
  assert.equal(card._radarLayers[0].opacity, 0.7);
  assert.equal(card._radarLayers[newest].opacity, 0);
  assert.notEqual(timeLabel(card), labelBefore);
  assert.equal(card._playing, false, 'selecting a ready frame pauses playback');
  held.splice(0).forEach(({ resolve }) => resolve(true));
  setConnected(card, false);
});

test('a failed tile kept just offscreen after a pan does not hold a complete frame unavailable', async () => {
  let failTime = null;
  const harness = createHarness({
    tileResponder: (url) => !(failTime && url.includes(`time=${failTime}`)),
  });
  const card = await initializeCard(harness, issueConfig());
  card.shadowRoot.getElementById('play-btn').click();
  const newest = card._timestamps.length - 1;
  const map = card._map;
  const home = [{ x: 117, y: 76, z: 7 }, { x: 118, y: 76, z: 7 }];
  failTime = card._timestamps[newest];

  // Pan west: the newest frame's newly visible tile fails.
  map.fakePan([{ x: 116, y: 76, z: 7 }, { x: 117, y: 76, z: 7 }]);
  await failTilesThroughRetry(harness, 1);
  await flushUntil(() => card._currentFrame === newest - 1, 'the failed frame was not replaced');
  const dots = timeline(card).children;
  assert.ok(dots[newest].classList.contains('unavailable'));

  // Pan back. Leaflet keeps the failed tile current within its keep buffer and
  // reuses every other tile, so no tile event fires.
  const requestsBefore = harness.tileRequests.length;
  map.fakePan(home);
  const failed = card._radarLayers[newest]._tiles['116:76:7'];
  assert.equal(failed?.current, true, 'the failed tile is retained just offscreen');
  assert.equal(failed.el.dataset.bomTile, 'failed');
  assert.equal(harness.tileRequests.length, requestsBefore, 'no tile is requested again');
  await flushUntil(() => !dots[newest].classList.contains('unavailable'), 'the complete frame stayed unavailable');
  assert.equal(card._radarLayers[newest].getBomFrameState(), 'ready');
  assert.equal(dots[newest].classList.contains('unavailable'), false);
  assert.equal(radarStatus(card), null, 'the newest observation covers the view, so data is current');
  scrubToFrame(card, newest);
  assert.equal(card._currentFrame, newest);
  assert.equal(card._radarLayers[newest].opacity, 0.7);

  // Bringing the failed tile back into view makes the frame unusable again.
  map.fakePan([{ x: 116, y: 76, z: 7 }, { x: 117, y: 76, z: 7 }]);
  await flushUntil(() => card._currentFrame === newest - 1, 'the failed tile in view was ignored');
  assert.equal(card._radarLayers[newest].opacity, 0);
  assert.ok(dots[newest].classList.contains('unavailable'));
  setConnected(card, false);
});

test('refresh preserves a paused card and its timers in both success and failure', async () => {
  let offline = false;
  const harness = createHarness({ tileResponder: () => !offline });
  const card = await initializeCard(harness, issueConfig());
  card.shadowRoot.getElementById('play-btn').click();
  assert.equal(card._playing, false);

  setClockOffset(harness, 5 * 60_000);
  await card._refreshData();
  assert.equal(card._playing, false);
  assert.equal(harness.scheduler.activeTimeoutDelays().some((delay) => delay === 500 || delay === 1500), false);

  offline = true;
  setClockOffset(harness, 10 * 60_000);
  const refresh = card._refreshData();
  await failTilesThroughRetry(harness, 18);
  await refresh;
  assert.equal(card._playing, false);
  assert.match(card.shadowRoot.getElementById('play-btn').getAttribute('aria-label'), /Play animation/);
  assert.equal(harness.scheduler.activeTimeoutDelays().some((delay) => delay === 500 || delay === 1500), false);
  setConnected(card, false);
});

test('a card started while hidden commits its frames and loads tiles once visible', async () => {
  const harness = createHarness();
  harness.leafletState.mapSize = { x: 0, y: 0 };
  harness.leafletState.visibleTiles = [];
  const card = await initializeCard(harness, issueConfig());
  assert.equal(card._radarLayers.length, 9, 'no tiles are needed while hidden');
  assert.equal(radarStatus(card), null);

  harness.leafletState.mapSize = { x: 640, y: 400 };
  for (const layer of radarFrameLayers(card)) layer.fakeSetView([{ x: 117, y: 76, z: 7 }]);
  await drainMicrotasks();
  assert.ok(card._radarLayers.every((layer) => layer.getBomFrameState() === 'ready'));
  setConnected(card, false);
});

test('a visible card whose view has no tiles yet waits rather than committing blank frames', async () => {
  const harness = createHarness();
  harness.leafletState.visibleTiles = [];
  const card = new harness.Card();
  card.setConfig(issueConfig());
  card.hass = issueHass();
  setConnected(card, true);
  await flushUntil(() => harness.scheduler.activeTimeoutDelays().includes(20_000));
  await drainMicrotasks();
  assert.equal(card._radarLayers.length, 0);
  harness.scheduler.runNextTimeout(20_000);
  await flushUntil(() => radarStatus(card)?.dataset.state === 'unavailable');
  setConnected(card, false);
});

// --- Newcastle station imagery (companion integration) ----------------------

function stationFrames(count = 9, newestMinutesAgo = 2, now = Date.now()) {
  const step = 5 * 60_000;
  // BOM issues Newcastle frames on a :04/:09 phase.
  const newest = Math.floor((now - newestMinutesAgo * 60_000 - 4 * 60_000) / step) * step + 4 * 60_000;
  return Array.from({ length: count }, (_, index) => {
    const time = new Date(newest - (count - 1 - index) * step).toISOString().replace('.000Z', 'Z');
    return { id: time.replace(/[-:TZ]/g, '').slice(0, 12), time };
  });
}

// A fake companion integration serving any catalogued product, as one
// Home Assistant server does for every card on it.
function createStationApi() {
  const api = {
    manifestRequests: 0,
    manifestPaths: [],
    imageRequests: [],
    signals: new Map(),
    missing: false,
    offline: false,
    components: ['bom_radar_station'],
    status: 'ok',
    frames: stationFrames(),
    corrupt: new Set(),
    overlaySizes: {},
    manifestOverrides: {},
    errors: {},
    // Optional gates: return a promise to delay (or, never settling, hang)
    // a manifest or image response.
    manifestGate: null,
    imageGate: null,
  };
  api.manifest = (productId) => {
    const product = getStationProduct(productId);
    return {
      schema: 1,
      product: productId,
      name: product.name,
      radar_id: product.radarId,
      radius_km: product.radiusKm,
      size: 512,
      status: api.status,
      frames: api.frames,
      layers: ['background', 'topography', 'range', 'locations'],
      ...api.manifestOverrides[productId],
    };
  };
  api.decorate = (hass) => ({
    ...hass,
    config: { ...hass.config, components: api.components },
    async callApi(method, path) {
      assert.equal(method, 'GET');
      const productId = path.match(/^bom_radar_station\/(IDR\d{3,4})\/manifest$/)?.[1];
      assert.ok(productId, `unexpected API path ${path}`);
      api.manifestRequests += 1;
      api.manifestPaths.push(path);
      const gate = api.manifestGate?.(productId, api.manifestRequests);
      if (gate) await gate;
      if (api.errors[productId]) throw api.errors[productId];
      if (api.missing) throw { error: 'Request failed', status_code: 404, body: '404: Not Found' };
      if (api.offline) throw new TypeError('Failed to fetch');
      return JSON.parse(JSON.stringify(api.manifest(productId)));
    },
    async fetchWithAuth(path, options) {
      api.signals.set(path, options.signal);
      if (path.endsWith('/manifest')) {
        const value = await this.callApi('GET', path.slice(5));
        return { ok: true, json: async () => value };
      }
      api.imageRequests.push(path);
      const gate = api.imageGate?.(path);
      if (gate) await gate;
      if (api.offline || api.missing) return { ok: false, status: api.missing ? 404 : 503 };
      const id = path.match(/frames\/(\d{12})\.png$/)?.[1];
      const layer = path.match(/layers\/(\w+)\.png(?:\?v=\w+)?$/)?.[1];
      const [width, height] = api.overlaySizes[layer] ?? [512, 512];
      return { ok: true, status: 200, blob: async () => ({ width, height, corrupt: Boolean(id && api.corrupt.has(id)) }) };
    },
  });
  return api;
}

async function flushLong(predicate, message = 'condition was not met') {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    await Promise.resolve();
    if (predicate()) return;
  }
  assert.ok(predicate(), message);
}

async function initializeStationCard(harness, api, config) {
  const card = new harness.Card();
  card.setConfig(config);
  card.hass = api.decorate(issueHass());
  setConnected(card, true);
  await flushLong(() => timeline(card)?.children.length === config.frame_count &&
    card.shadowRoot.getElementById('loading')?.classList.contains('hidden'), 'card did not finish starting');
  return card;
}

function stationScene(card) {
  return card.shadowRoot.querySelector('.station-scene');
}

function localTime(iso) {
  return new Date(iso).toLocaleTimeString('en-AU', {
    hour: '2-digit', minute: '2-digit', hour12: false, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
}

const stationConfig = (overrides = {}) => issueConfig({
  station_product: 'IDR043', show_recenter: true, show_layer_label: true, ...overrides,
});

test('fresh station imagery shows BOM\'s square product with its issued times instead of the mosaic', async () => {
  const harness = createHarness();
  const api = createStationApi();
  const card = await initializeStationCard(harness, api, stationConfig());

  assert.equal(card._committedSource, 'station');
  assert.equal(stationScene(card).hidden, false);
  assert.ok(card.shadowRoot.querySelector('.card-content').classList.contains('is-station'));
  const box = stationScene(card).querySelector('.station-box');
  assert.deepEqual(box.children.map((child) => child.className), [
    'station-layer station-background', 'station-layer station-topography', 'station-frames',
    'station-layer station-range', 'station-layer station-locations',
  ], 'BOM layer order: background, topography, radar, range rings, place names');
  const frames = stationScene(card).querySelectorAll('.station-frame');
  assert.equal(frames.length, 9);
  assert.equal(frames.filter((frame) => frame.style.opacity === '1').length, 1, 'exactly one station frame is visible');
  assert.equal(card._currentFrame, 8);
  assert.deepEqual(card._timestamps, api.frames.map((frame) => frame.time));
  assert.equal(timeLabel(card), localTime(api.frames.at(-1).time), 'the label is the issued time of the shown frame');
  assert.match(card.shadowRoot.querySelector('.layer-badge').innerHTML, />Newcastle<\/span> <span>128 km · Classic radar</);
  assert.equal(radarFrameLayers(card).length, 0, 'no mosaic tiles are downloaded while the station is current');
  assert.equal(radarStatus(card), null);
  const newcastle = getRadarStation('4');
  assert.deepEqual(Array.from(card._map.options.center), [newcastle.latitude, newcastle.longitude]);

  runAnimationStep(harness);
  assert.equal(card._currentFrame, 0);
  assert.equal(frames.filter((frame) => frame.style.opacity === '1').length, 1);
  assert.equal(timeLabel(card), localTime(api.frames[0].time));

  const tilesBefore = harness.tileRequests.length;
  await [...harness.scheduler.intervals.values()].find((timer) => timer.delay === 300000).callback();
  assert.equal(harness.tileRequests.length, tilesBefore, 'the five-minute mosaic refresh is skipped');

  setConnected(card, false);
  assert.equal(harness.scheduler.intervals.size, 0, 'the station poll stops with the card');
  assert.equal(harness.document.objectUrls.size, 0, 'every station image URL is released');
  assert.equal(harness.document.revokedObjectUrls.length, 13);
});

test('a stale station feed keeps its last frame while the mosaic loads, labels the fallback and recovers', async () => {
  let holdTiles = false;
  const held = [];
  const harness = createHarness({
    tileResponder: () => (holdTiles ? new Promise((resolve) => held.push(resolve)) : true),
  });
  const api = createStationApi();
  const card = await initializeStationCard(harness, api, stationConfig());
  const stationLabel = timeLabel(card);
  const map = card.shadowRoot.getElementById('map');
  assert.equal(map.inert, true);
  assert.equal(map.getAttribute('aria-hidden'), 'true');
  stationScene(card).focus();

  setClockOffset(harness, 20 * 60_000);
  holdTiles = true;
  const fallback = card._refreshStation();
  await flushLong(() => held.length === 18, 'the mosaic was not prepared');
  await drainMicrotasks();
  assert.equal(card._committedSource, 'station', 'the last station frame stays up while the mosaic loads');
  assert.equal(stationScene(card).hidden, false);
  assert.equal(timeLabel(card), stationLabel);

  holdTiles = false;
  held.splice(0).forEach((resolve) => resolve(true));
  await fallback;
  assert.equal(card._committedSource, 'mosaic');
  assert.equal(stationScene(card).hidden, true);
  assert.equal(map.inert, false);
  assert.equal(map.getAttribute('aria-hidden'), 'false');
  assert.equal(card.shadowRoot.activeElement, map);
  assert.equal(card.shadowRoot.querySelector('.card-content').classList.contains('is-station'), false);
  assert.equal(stationScene(card).querySelectorAll('.station-frame').length, 0, 'station frames are released');
  assert.equal(radarStatus(card).dataset.state, 'fallback');
  assert.equal(radarStatus(card).textContent, 'Classic radar unavailable · showing National map\nWaiting for a new picture · Newcastle · 128 km');
  assert.ok(card.shadowRoot.querySelector('.card-content').classList.contains('has-fallback-radar'), 'the status replaces the map station label');
  assert.doesNotMatch(card.shadowRoot.querySelector('.layer-badge')?.innerHTML ?? '', /station radar/);

  // Frames that fail to decode cannot bring the station back, and older
  // frames outside the 15-minute window are not fresh enough.
  api.frames = stationFrames(9, 1, Date.now() + 20 * 60_000);
  api.frames.slice(-3).forEach((frame) => api.corrupt.add(frame.id));
  await card._refreshStation();
  assert.equal(card._committedSource, 'mosaic');
  assert.equal(radarStatus(card).dataset.state, 'fallback');
  assert.equal(stationScene(card).querySelectorAll('.station-frame').length, 0);

  // Once a fresh frame decodes, station mode returns.
  api.corrupt.clear();
  await card._refreshStation();
  assert.equal(card._committedSource, 'station');
  assert.equal(card.shadowRoot.querySelector('.card-content').classList.contains('has-fallback-radar'), false);
  assert.equal(stationScene(card).hidden, false);
  assert.equal(radarStatus(card), null);
  assert.equal(timeLabel(card), localTime(api.frames.at(-1).time));
  assert.equal(map.inert, true);
  assert.equal(card.shadowRoot.activeElement, card.shadowRoot.getElementById('play-btn'));
  setConnected(card, false);
});

test('when the station is stale and the mosaic cannot load, the station frame stays with its age', async () => {
  let offline = false;
  const harness = createHarness({ imageResponder: () => !offline, tileResponder: () => !offline });
  const api = createStationApi();
  const card = await initializeStationCard(harness, api, stationConfig());
  const stationLabel = timeLabel(card);

  setClockOffset(harness, 20 * 60_000);
  offline = true;
  const refresh = card._refreshStation();
  await failTilesThroughRetry(harness, 18);
  await refresh;
  assert.equal(card._committedSource, 'station');
  assert.equal(stationScene(card).hidden, false);
  assert.equal(timeLabel(card), stationLabel);
  assert.equal(radarStatus(card).dataset.state, 'stale');
  assert.match(radarStatus(card).textContent, /^No new picture from BOM · 2\d min old$/);
  setConnected(card, false);
});

const failedDots = (card) => timeline(card).children.filter((dot) => dot.className.includes('unavailable')).length;

test('an unchanged station manifest retries frames that failed to load', async () => {
  const harness = createHarness();
  const api = createStationApi();
  api.corrupt.add(api.frames[3].id);
  api.corrupt.add(api.frames.at(-1).id);
  const card = await initializeStationCard(harness, api, stationConfig());
  assert.equal(card._committedSource, 'station');
  assert.equal(card._currentFrame, 7, 'the newest frame failed, so the one before it is shown');
  assert.equal(failedDots(card), 2);
  assert.equal(radarStatus(card), null, 'one missing picture is not a warning');

  // The integration's frames are the same, and now decode.
  api.corrupt.clear();
  await card._refreshStation();
  assert.equal(failedDots(card), 0, 'failed frames are requested again');
  assert.equal(card._currentFrame, 8);
  assert.equal(radarStatus(card), null);
  const requests = (id) => api.imageRequests.filter((path) => path.endsWith(`/frames/${id}.png`)).length;
  assert.equal(requests(api.frames[3].id), 2);
  assert.equal(requests(api.frames[2].id), 1, 'frames that loaded are not downloaded again');
  setConnected(card, false);
});

test('a station frame shown in place of a failed newest frame gives way to the mosaic once it is too old', async () => {
  const harness = createHarness();
  const api = createStationApi();
  api.corrupt.add(api.frames.at(-1).id);
  const card = await initializeStationCard(harness, api, stationConfig());
  assert.equal(card._currentFrame, 7);

  // The manifest's newest frame is still within 15 minutes, but the frame on
  // screen, five minutes older, is not.
  setClockOffset(harness, 8 * 60_000);
  await card._refreshStation();
  assert.equal(card._committedSource, 'mosaic');
  assert.equal(radarStatus(card).textContent, 'Classic radar unavailable · showing National map\nWaiting for a new picture · Newcastle · 128 km');
  setConnected(card, false);
});

test('changed station overlays replace the shown ones only once the new set has loaded', async () => {
  const harness = createHarness();
  const api = createStationApi();
  api.manifestOverrides.IDR043 = { layers_version: 'aaaa' };
  const card = await initializeStationCard(harness, api, stationConfig());
  const overlayRequests = (version) => api.imageRequests.filter((path) => path.includes('/layers/') && path.endsWith(`?v=${version}`));
  const shownOverlays = () => stationScene(card).querySelector('.station-box').children
    .filter((child) => child.className.startsWith('station-layer'));
  assert.equal(overlayRequests('aaaa').length, 4);
  const original = shownOverlays();

  // The daily refresh found the same overlays: nothing is downloaded again.
  await card._refreshStation();
  assert.equal(api.imageRequests.filter((path) => path.includes('/layers/')).length, 4);

  // BOM changed an overlay. The old set stays on screen while the new one loads.
  api.manifestOverrides.IDR043 = { layers_version: 'bbbb' };
  const held = [];
  api.imageGate = (path) => (path.endsWith('?v=bbbb') ? new Promise((resolve) => held.push(resolve)) : null);
  const update = card._refreshStation();
  await flushLong(() => held.length === 4, 'the changed overlays were not requested');
  await drainMicrotasks();
  assert.deepEqual(shownOverlays(), original);
  assert.equal(card._committedSource, 'station');
  held.forEach((resolve) => resolve());
  await update;
  const replaced = shownOverlays();
  assert.equal(replaced.length, 4);
  assert.ok(replaced.every((image, index) => image !== original[index] && image.src.startsWith('blob:')));
  assert.deepEqual(replaced.map((image) => image.className), original.map((image) => image.className), 'BOM layer order is kept');
  assert.ok(original.every((image) => harness.document.revokedObjectUrls.includes(image.src)), 'the old images are released');

  // A changed set that fails to load leaves the current overlays and the station on screen.
  api.imageGate = null;
  api.manifestOverrides.IDR043 = { layers_version: 'cccc' };
  api.overlaySizes.range = [400, 400];
  await card._refreshStation();
  assert.deepEqual(shownOverlays(), replaced);
  assert.equal(card._committedSource, 'station');
  assert.equal(radarStatus(card), null);
  delete api.overlaySizes.range;
  await card._refreshStation();
  assert.equal(overlayRequests('cccc').filter((path) => path.includes('/range.png')).length, 2, 'it is tried again');
  assert.ok(shownOverlays().every((image, index) => image !== replaced[index]));
  setConnected(card, false);
  assert.equal(harness.document.objectUrls.size, 0, 'every station image URL is released');
});

test('a station poll that recovers with unchanged frames clears the failed fallback state', async () => {
  let offline = false;
  const harness = createHarness({ tileResponder: () => !offline });
  const api = createStationApi();
  const card = await initializeStationCard(harness, api, stationConfig());

  offline = true;
  api.offline = true;
  const refresh = card._refreshStation();
  await failTilesThroughRetry(harness, 18);
  await refresh;
  assert.equal(card._committedSource, 'station');
  assert.equal(radarStatus(card), null, 'the pictures are still recent');
  setClockOffset(harness, 25 * 60_000);
  card._syncRadarStatus();
  assert.equal(radarStatus(card).dataset.state, 'stale');

  setClockOffset(harness, 0);
  offline = false;
  api.offline = false;
  await card._refreshStation();
  assert.equal(card._committedSource, 'station');
  assert.equal(radarStatus(card), null, 'current station imagery is not labelled as not updated');
  assert.equal(card._stationProblem, null);
  setConnected(card, false);
});

// BOM's classic radar pages as a browser sees them: frames and overlays load
// as 512 px images, and a frame that does not exist fails to load.
function createClassicSite({ reachable = true } = {}) {
  const site = { reachable, missing: new Set(), requests: [] };
  const respond = (url) => {
    if (!url.startsWith(CLASSIC_SITE)) return true;
    site.requests.push(url);
    if (!site.reachable) return false;
    const frame = url.match(/\/radar\/IDR\d+\.T\.(\d{12})\.png$/)?.[1];
    return frame && site.missing.has(frame) ? false : { width: 512, height: 512 };
  };
  site.harness = createHarness({ imageResponder: (url) => Boolean(respond(url)), tileResponder: respond });
  return site;
}

const withoutIntegration = () => Object.assign(createStationApi(), { components: [] });

test('without the integration, classic radar loads straight from BOM with a 45-minute loop', async () => {
  const site = createClassicSite();
  const api = withoutIntegration();
  const config = stationConfig();
  delete config.frame_count;
  const card = new site.harness.Card();
  card.setConfig(config);
  card.hass = api.decorate(issueHass());
  setConnected(card, true);
  await flushLong(() => card._committedSource === 'station' &&
    card.shadowRoot.getElementById('loading')?.classList.contains('hidden'), 'classic radar did not start');

  assert.equal(api.manifestRequests, 0, 'Home Assistant is not asked for station data');
  assert.equal(api.imageRequests.length, 0);
  assert.equal(card._timestamps.length, 9, 'the 45 minutes BOM keeps on its pages');
  assert.equal(timeline(card).children.length, 9);
  assert.deepEqual(frameSpacingHours(card), [5 / 60]);
  assert.match(card.shadowRoot.querySelector('.layer-badge').innerHTML, />Newcastle<\/span> <span>128 km · Classic radar</);
  assert.equal(radarStatus(card), null);

  const scene = stationScene(card);
  const frames = scene.querySelectorAll('.station-frame');
  assert.equal(frames.length, 9);
  assert.deepEqual(
    frames.map((frame) => frame.src).sort(),
    [...card._timestamps].map((time) => `https://reg.bom.gov.au/radar/IDR043.T.${time.replace(/[-:TZ]/g, '').slice(0, 12)}.png`),
    'each frame is BOM\'s own image for its issue time',
  );
  assert.ok(frames.every((frame) => frame.referrerPolicy === 'no-referrer'), 'the dashboard address is not sent to BOM');
  assert.deepEqual(
    scene.querySelectorAll('.station-layer').map((image) => image.src),
    ['background', 'topography', 'range', 'locations']
      .map((layer) => `https://reg.bom.gov.au/products/radar_transparencies/IDR043.${layer}.png`),
  );
  assert.equal(new Set(site.requests).size, 13, 'nine frames and four overlays, each address once');

  // A poll with no new frame due asks BOM for nothing.
  const before = site.requests.length;
  await runStationPoll(site.harness);
  assert.equal(site.requests.length, before);
  assert.equal(card._committedSource, 'station');
  setConnected(card, false);
});

test('classic radar loads on an older browser without AbortSignal.any, with and without the integration', async () => {
  const native = AbortSignal.any;
  AbortSignal.any = undefined;
  try {
    const site = createClassicSite();
    const direct = new site.harness.Card();
    direct.setConfig(stationConfig());
    direct.hass = withoutIntegration().decorate(issueHass());
    setConnected(direct, true);
    await flushLong(() => direct._committedSource === 'station', 'classic radar did not start from BOM');
    assert.equal(radarStatus(direct), null);
    setConnected(direct, false);

    const harness = createHarness();
    const card = new harness.Card();
    card.setConfig(stationConfig());
    card.hass = createStationApi().decorate(issueHass());
    setConnected(card, true);
    await flushLong(() => card._committedSource === 'station', 'classic radar did not start from the integration');
    assert.equal(card._stationScene.source, 'integration');
    setConnected(card, false);
  } finally {
    AbortSignal.any = native;
  }
});

test('without the integration and with BOM\'s classic pages unreachable, the card shows the labelled national mosaic', async () => {
  const site = createClassicSite({ reachable: false });
  const api = withoutIntegration();
  const card = await initializeStationCard(site.harness, api, stationConfig());

  assert.equal(card._committedSource, 'mosaic');
  assert.equal(radarFrameLayers(card).length, 9);
  assert.equal(radarStatus(card).dataset.state, 'fallback');
  assert.equal(radarStatus(card).textContent, 'Classic radar unavailable · showing National map\nWaiting for a new picture · Newcastle · 128 km');
  assert.match(stationLabel(card), />Newcastle · National map</, 'the mosaic is centred on and labelled for Newcastle');
  assert.equal(api.manifestRequests, 0);

  // BOM's pages come back: the next search finds the station and the card returns to it.
  site.reachable = true;
  setClockOffset(site.harness, 2 * 60_000);
  await runStationPoll(site.harness);
  await flushLong(() => card._committedSource === 'station', 'classic radar did not return');
  assert.equal(radarStatus(card), null);
  setConnected(card, false);
});

test('an integration that cannot supply a product gives way to BOM\'s pages, and is said so once', async () => {
  const site = createClassicSite();
  const api = createStationApi();
  api.offline = true;
  const card = new site.harness.Card();
  card.setConfig(stationConfig());
  card.hass = api.decorate(issueHass());
  setConnected(card, true);
  await flushLong(() => card._committedSource === 'station' &&
    card.shadowRoot.getElementById('loading')?.classList.contains('hidden'), 'classic radar did not start');
  assert.equal(api.manifestRequests, 1, 'the integration was asked first');
  assert.equal(stationScene(card).querySelectorAll('.station-frame')[0].src.startsWith(CLASSIC_SITE), true);
  const warned = () => site.harness.consoleMessages.warn.filter(([message]) => /loading it from BOM directly/.test(message)).length;
  assert.equal(warned(), 1);
  await runStationPoll(site.harness);
  assert.equal(warned(), 1, 'later polls do not repeat the warning');

  // Once the integration answers, its frames replace the direct ones.
  api.offline = false;
  await runStationPoll(site.harness);
  await flushLong(() => stationScene(card)?.querySelectorAll('.station-frame')[0]?.src.startsWith('blob:'),
    'the integration did not take over');
  assert.equal(card._committedSource, 'station');
  setConnected(card, false);
});

for (const target of ['direct', 'integration', 'failed integration']) {
  test(`the previous classic radar stays visible while switching to ${target}`, async () => {
    const { harness } = createClassicSite();
    const api = target === 'direct' ? createStationApi() : withoutIntegration();
    const card = await initializeStationCard(harness, api, stationConfig());
    const oldScene = stationScene(card);
    const oldLayers = card._radarLayers;
    const heldFrames = [];
    const heldTiles = [];
    api.components = target === 'direct' ? [] : ['bom_radar_station'];
    card.hass = api.decorate(issueHass());
    const hold = () => new Promise(resolve => heldFrames.push(resolve));
    api.imageGate = (path) => path.includes('/frames/') ? hold() : null;
    if (target === 'failed integration') api.frames.forEach(frame => api.corrupt.add(frame.id));
    harness.document.tileResponder = (url) => {
      if (url.startsWith(CLASSIC_SITE)) {
        return url.includes('/radar/') ? hold() : { width: 512, height: 512 };
      }
      return new Promise(resolve => heldTiles.push(resolve));
    };
    const refresh = card._refreshStation();
    await flushLong(() => heldFrames.length === 9, 'replacement frames did not start');
    assert.equal(stationScene(card), oldScene);
    assert.equal(card._radarLayers, oldLayers);
    assert.equal(oldScene.hidden, false);
    runAnimationStep(harness);
    assert.equal(oldScene.querySelectorAll('.station-frame').filter(f => f.style.opacity === '1').length, 1);
    assert.equal(card.shadowRoot.querySelectorAll('.station-scene').filter(scene => !scene.hidden).length, 1);
    heldFrames.forEach(resolve => resolve({ width: 512, height: 512 }));
    if (target === 'failed integration') {
      await flushLong(() => heldTiles.length === 18, 'fallback mosaic was not requested');
      assert.equal(card._radarLayers, oldLayers);
      assert.equal(oldScene.hidden, false);
      assert.equal(card.shadowRoot.querySelectorAll('.station-scene').length, 1);
      heldTiles.forEach(resolve => resolve(true));
      await refresh;
      assert.equal(card._committedSource, 'mosaic');
      assert.equal(oldScene.hidden, true);
    } else {
      await refresh;
      assert.equal(card._stationScene.source, target);
      assert.notEqual(stationScene(card), oldScene);
      assert.equal(oldScene.parentNode, null);
      assert.equal(card.shadowRoot.querySelectorAll('.station-scene').length, 1);
      assert.equal(stationScene(card).hidden, false);
    }
    setConnected(card, false);
    assert.equal(harness.document.objectUrls.size, 0);
  });
}

test('two cards showing the same station product download each image once', async () => {
  const harness = createHarness();
  const api = createStationApi();
  const first = await initializeStationCard(harness, api, stationConfig());
  const second = await initializeStationCard(harness, api, stationConfig({ map_height: 600 }));
  assert.equal(first._committedSource, 'station');
  assert.equal(second._committedSource, 'station');
  const counts = new Map();
  api.imageRequests.forEach((path) => counts.set(path, (counts.get(path) ?? 0) + 1));
  assert.equal(counts.size, 13, 'nine frames and four overlays');
  assert.ok([...counts.values()].every((count) => count === 1), 'each image is fetched once for both cards');
  assert.equal(timeLabel(first), timeLabel(second));
  setConnected(first, false);
  assert.equal(second._committedSource, 'station', 'one card disconnecting does not affect the other');
  assert.equal(stationScene(second).querySelectorAll('.station-frame').length, 9);
  setConnected(second, false);
});

test('with neither station nor mosaic imagery the card shows an unavailable state', async () => {
  const harness = createHarness({ imageResponder: () => false, tileResponder: () => false });
  const api = createStationApi();
  api.offline = true;
  const card = new harness.Card();
  card.setConfig(stationConfig());
  card.hass = api.decorate(issueHass());
  setConnected(card, true);
  await failTilesThroughRetry(harness, 18);
  await flushLong(() => card.shadowRoot.getElementById('loading')?.classList.contains('hidden'));
  assert.equal(radarStatus(card).dataset.state, 'unavailable');
  assert.equal(timeLabel(card), '--:--');
  setConnected(card, false);
});

function chooseRadioView(editor, view) {
  const national = editor.shadowRoot.getElementById('radar_view_national');
  const station = editor.shadowRoot.getElementById('radar_view_station');
  national.checked = view === 'national';
  station.checked = view === 'station';
  const target = view === 'station' ? station : national;
  target.dispatchEvent({ type: 'change', target });
}

function changeRange(editor, value) {
  const select = editor.shadowRoot.getElementById('station_range');
  select.value = String(value);
  select.dispatchEvent({ type: 'change', target: select });
}

test('editor keeps a saved Newcastle 128 km config and switches between national map and classic radar', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  const emitted = [];
  editor.addEventListener('config-changed', (event) => { emitted.push(event.detail.config); editor.setConfig(event.detail.config); });
  editor.setConfig(issueConfig({ station_product: 'IDR043' }));
  const html = editor.shadowRoot.innerHTML;
  assert.equal(editor.shadowRoot.getElementById('radar_view_station').checked, true);
  assert.equal(editor.shadowRoot.getElementById('radar_station').value, 'Newcastle');
  assert.equal(editor.shadowRoot.getElementById('station_range').value, '128');
  assert.match(html, /<option value="64" >64 km<\/option>\s*<option value="128" selected>128 km<\/option>\s*<option value="256" >256 km<\/option>\s*<option value="512" >512 km<\/option>/);
  assert.match(html, /id="radar-station-help">For more pictures at startup, add the optional integration\. <a href="https:\/\/github\.com\/AshtonAU\/bom-radar-card\/blob\/main\/companion\/README\.md" target="_blank" rel="noreferrer">Set up the BOM Radar Station integration<\/a></);
  assert.doesNotMatch(html, /class="help-text editor-warning"/, 'classic radar without the integration is not a problem to warn about');
  assert.doesNotMatch(html, /id="center_latitude"/, 'centre coordinates belong to the national map');
  assert.doesNotMatch(html, /id="show_range_rings"/, 'station products carry their own range rings');

  // An unrelated edit keeps the saved product untouched.
  const zoom = editor.shadowRoot.getElementById('show_zoom');
  zoom.checked = true;
  zoom.dispatchEvent({ type: 'change', target: zoom });
  assert.equal(emitted.at(-1).station_product, 'IDR043');

  chooseRadioView(editor, 'national');
  assert.equal(Object.hasOwn(emitted.at(-1), 'station_product'), false);
  assert.equal(emitted.at(-1).radar_station, '4', 'the national map stays centred on the station');
  assert.equal(editor.shadowRoot.getElementById('radar_station').value, 'Newcastle');
  assert.match(editor.shadowRoot.innerHTML, /id="show_range_rings"/);
  // The choice stays on offer, with or without the integration.
  assert.equal(editor.shadowRoot.getElementById('radar_view_national').checked, true);
  assert.match(editor.shadowRoot.innerHTML, /id="radar-station-help">Choose a radar, enter coordinates or leave blank for home\.</);
  chooseRadioView(editor, 'station');
  assert.equal(emitted.at(-1).station_product, 'IDR043', 'back to the centred radar at 128 km');
  assert.equal(Object.hasOwn(emitted.at(-1), 'radar_station'), false);
});

test('editor offers classic radar to everyone and says where its images come from', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  const emitted = [];
  editor.addEventListener('config-changed', (event) => { emitted.push(event.detail.config); editor.setConfig(event.detail.config); });
  editor.hass = issueHass();
  editor.setConfig(issueConfig());
  assert.equal(editor.shadowRoot.getElementById('radar_view_national').checked, true);
  assert.equal(editor.shadowRoot.getElementById('radar_view_station').checked, false);
  assert.match(editor.shadowRoot.innerHTML, /<span>National map<\/span>/);
  assert.match(editor.shadowRoot.innerHTML, /<span>Classic radar<\/span>/);

  // Unrelated edits never turn a national card into a classic radar card.
  const zoom = editor.shadowRoot.getElementById('show_zoom');
  zoom.dispatchEvent({ type: 'change', target: zoom });
  assert.equal(Object.hasOwn(emitted.at(-1), 'station_product'), false);

  // Without the integration: one click, the radar nearest home, images from BOM's pages.
  chooseRadioView(editor, 'station');
  assert.equal(emitted.at(-1).station_product, 'IDR663');
  assert.match(editor.shadowRoot.innerHTML, /id="radar-station-help">For more pictures at startup/);
  assert.match(editor.shadowRoot.innerHTML, /<a [^>]+>Set up the BOM Radar Station integration<\/a>/);
  assert.match(editor.shadowRoot.innerHTML, /aria-describedby="radar-station-help"/);
  assert.doesNotMatch(editor.shadowRoot.innerHTML, /class="help-text editor-warning"/);

  // With the integration set up the same card says it uses it.
  editor.hass = stationEditorHass({}, async () => catalogueReply());
  assert.match(editor.shadowRoot.innerHTML, /id="radar-station-help">The BOM Radar Station integration supplies the radar pictures\.</);
  assert.equal(emitted.at(-1).station_product, 'IDR663', 'the saved station is untouched');
});

test('editor picks a station and range: 128 km by default, keeping an explicit range where offered', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  editor.hass = stationEditorHass({}, async () => catalogueReply());
  const emitted = [];
  editor.addEventListener('config-changed', (event) => { emitted.push(event.detail.config); editor.setConfig(event.detail.config); });
  editor.setConfig(issueConfig());
  assert.equal(editor.shadowRoot.getElementById('radar_view_national').checked, true);
  assert.equal(editor.shadowRoot.getElementById('station_range'), null);

  chooseRadioView(editor, 'station');
  assert.equal(emitted.at(-1).station_product, 'IDR663', 'starts at the radar nearest home (Brisbane, Mt Stapylton) at 128 km');

  changeRange(editor, 256);
  assert.equal(emitted.at(-1).station_product, 'IDR662');
  editor._chooseRadarStation('71');
  assert.equal(emitted.at(-1).station_product, 'IDR712', 'Sydney keeps the chosen 256 km');
  changeRange(editor, 64);
  assert.equal(emitted.at(-1).station_product, 'IDR714');
  editor._chooseRadarStation('7');
  assert.equal(emitted.at(-1).station_product, 'IDR073', 'Wyndham has no 64 km product: 128 km instead');
  assert.match(editor.shadowRoot.innerHTML, /<select id="station_range">\s*<option value="128" selected>128 km<\/option>\s*<option value="256" >256 km<\/option>\s*<option value="512" >512 km<\/option>\s*<\/select>/);
  editor._chooseRadarStation('106');
  assert.equal(emitted.at(-1).station_product, 'IDR1063');
});

test('editor explains a saved product BOM does not offer and keeps it until changed', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  const emitted = [];
  editor.addEventListener('config-changed', (event) => emitted.push(event.detail.config));
  editor.setConfig(issueConfig({ station_product: 'IDR074' }));
  assert.equal(editor.shadowRoot.getElementById('radar_view_station').checked, true);
  assert.equal(editor.shadowRoot.getElementById('radar_station').value, 'Wyndham');
  assert.equal(editor.shadowRoot.getElementById('station_range').value, '64');
  assert.match(editor.shadowRoot.innerHTML, /<option value="64" selected>64 km · not offered<\/option>/);
  assert.match(editor.shadowRoot.innerHTML, /id="station-warning" role="status">BOM does not offer 64 km for Wyndham\./);
  const zoom = editor.shadowRoot.getElementById('show_zoom');
  zoom.dispatchEvent({ type: 'change', target: zoom });
  assert.equal(emitted.at(-1).station_product, 'IDR074');

  editor.setConfig(issueConfig({ station_product: 'IDR04I' }));
  assert.equal(editor.shadowRoot.getElementById('radar_station').value, '');
  assert.match(editor.shadowRoot.innerHTML, /This station and range are unavailable/);
});

test('editor shows live availability from the integration without changing saved choices', async () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  const emitted = [];
  editor.addEventListener('config-changed', (event) => emitted.push(event.detail.config));
  let catalogueRequests = 0;
  editor.setConfig(issueConfig({ station_product: 'IDR083' }));
  editor.hass = {
    ...issueHass(),
    config: { ...issueHass().config, components: ['bom_radar_station'] },
    async callApi(method, path) {
      catalogueRequests += 1;
      assert.equal(path, 'bom_radar_station/catalogue');
      return { schema: 1, checked: '2026-11-21T07:20:00Z', error: null,
        publishing: { IDR043: '2026-11-21T07:14:00Z', IDR082: '2026-11-21T07:14:00Z' } };
    },
  };
  await flushUntil(() => /No current picture/.test(editor.shadowRoot.innerHTML));
  const html = editor.shadowRoot.innerHTML;
  assert.match(html, /No current picture for Gympie \(Mount Kanigan\) · 128 km\. The card shows the National map/);
  assert.match(html, /<option value="128" selected>128 km · unavailable<\/option>/);
  assert.match(html, /<option value="256" >256 km<\/option>/);
  assert.doesNotMatch(html, /station-install-help/);
  assert.equal(emitted.length, 0, 'availability never rewrites the saved product');
  editor.setConfig(issueConfig({ station_product: 'IDR083', zoom_level: 8 }));
  assert.equal(catalogueRequests, 1, 'availability is cached between renders');
});

test('two cards on one server show different stations and ranges, each with its own label and images', async () => {
  const harness = createHarness();
  const api = createStationApi();
  const newcastle = await initializeStationCard(harness, api, stationConfig());
  const wyndham = await initializeStationCard(harness, api, stationConfig({ station_product: 'IDR073' }));
  const sydney = await initializeStationCard(harness, api, stationConfig({ station_product: 'idr712' }));
  assert.deepEqual([...new Set(api.manifestPaths)].sort(), [
    'bom_radar_station/IDR043/manifest', 'bom_radar_station/IDR073/manifest', 'bom_radar_station/IDR712/manifest',
  ]);
  for (const [card, label, productId, station] of [
    [newcastle, 'Newcastle 128 km · Classic radar', 'IDR043', '4'],
    [wyndham, 'Wyndham 128 km · Classic radar', 'IDR073', '7'],
    [sydney, 'Sydney (Terrey Hills) 256 km · Classic radar', 'IDR712', '71'],
  ]) {
    assert.equal(card._committedSource, 'station');
    assert.equal(card.shadowRoot.querySelector('.layer-badge').innerHTML.replace(/<[^>]+>/g, ''), label);
    const images = stationScene(card).querySelectorAll('img').map((image) => image.src);
    assert.ok(images.every(Boolean));
    const radar = getRadarStation(station);
    assert.deepEqual(Array.from(card._map.options.center), [radar.latitude, radar.longitude], 'any fallback is centred on its own radar');
    assert.equal(api.imageRequests.filter((path) => path.includes(`/${productId}/`)).length, 13, `${productId} images fetched once`);
  }
  assert.equal(api.imageRequests.length, 39);
  [newcastle, wyndham, sydney].forEach((card) => setConnected(card, false));
});

test('a manifest describing another station or range is never shown', async () => {
  const harness = createHarness();
  const api = createStationApi();
  api.manifestOverrides.IDR043 = { radius_km: 256 };
  const card = await initializeStationCard(harness, api, stationConfig());
  assert.equal(card._committedSource, 'mosaic');
  assert.equal(stationScene(card)?.querySelectorAll('.station-frame').length ?? 0, 0);
  assert.equal(api.imageRequests.length, 0, 'no images were requested for the mismatched product');
  assert.equal(radarStatus(card).textContent, 'Classic radar unavailable · showing National map\nWaiting for a new picture · Newcastle · 128 km');
  setConnected(card, false);
});

test('a saved product BOM does not offer shows the labelled mosaic on that radar without calling the integration', async () => {
  const harness = createHarness();
  const api = createStationApi();
  const card = await initializeStationCard(harness, api, stationConfig({ station_product: 'IDR074' }));
  assert.equal(card._config.station_product, null);
  assert.equal(card._config.station_product_unsupported, 'IDR074');
  assert.equal(api.manifestRequests, 0);
  assert.equal(card._committedSource, 'mosaic');
  assert.equal(radarStatus(card).dataset.state, 'fallback');
  assert.equal(radarStatus(card).textContent, 'Classic radar unavailable · showing National map\nBOM does not offer 64 km for Wyndham.');
  const wyndham = getRadarStation('7');
  assert.deepEqual(Array.from(card._map.options.center), [wyndham.latitude, wyndham.longitude]);
  assert.match(stationLabel(card), />Wyndham · National map</);
  assert.equal(harness.consoleMessages.warn.filter(([message]) => /64 km for Wyndham/.test(message)).length, 1);
  setConnected(card, false);
});

test('while the integration fetches a product for the first time the card says so and asks again sooner', async () => {
  const harness = createHarness();
  const api = createStationApi();
  api.status = 'loading';
  api.frames = [];
  const card = await initializeStationCard(harness, api, stationConfig());
  assert.equal(card._committedSource, 'mosaic');
  assert.equal(radarStatus(card).textContent, 'Classic radar unavailable · showing National map\nLoading Newcastle · 128 km');
  assert.ok(harness.scheduler.activeTimeoutDelays().includes(10_000));
  api.status = 'ok';
  api.frames = stationFrames();
  harness.scheduler.runNextTimeout(10_000);
  await flushLong(() => card._committedSource === 'station', 'the station did not load after the retry');
  assert.equal(radarStatus(card), null);
  setConnected(card, false);
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(10_000), false);
});

test('an older integration that only knows Newcastle asks to be updated instead of claiming it is missing', async () => {
  const harness = createHarness();
  const api = createStationApi();
  api.components = ['bom_radar_station'];
  api.errors.IDR713 = { error: 'Request failed', status_code: 404, body: '404: Not Found' };
  const card = await initializeStationCard(harness, api, stationConfig({ station_product: 'IDR713' }));
  assert.equal(radarStatus(card).textContent, 'Classic radar unavailable · showing National map\nUpdate the BOM Radar Station integration for Sydney (Terrey Hills) · 128 km.');
  setConnected(card, false);

  api.errors.IDR713 = { error: 'Request failed', status_code: 404, body: { code: 'unknown_product' } };
  const unknown = await initializeStationCard(harness, api, stationConfig({ station_product: 'IDR713' }));
  assert.equal(radarStatus(unknown).textContent, 'Classic radar unavailable · showing National map\nThe BOM Radar Station integration does not offer Sydney (Terrey Hills) · 128 km.');
  setConnected(unknown, false);
});

test('a slightly short BOM overlay is drawn unscaled from the top-left corner', async () => {
  const harness = createHarness();
  const api = createStationApi();
  api.overlaySizes.locations = [510, 511];
  const card = await initializeStationCard(harness, api, stationConfig({ station_product: 'IDR481' }));
  assert.equal(card._committedSource, 'station');
  const locations = stationScene(card).querySelector('.station-locations');
  assert.equal(locations.style.width, `${(510 / 512) * 100}%`);
  assert.equal(locations.style.height, `${(511 / 512) * 100}%`);
  assert.equal(stationScene(card).querySelector('.station-range').style.width, '100%');
  setConnected(card, false);

  api.overlaySizes.locations = [256, 256];
  const broken = await initializeStationCard(harness, api, stationConfig({ station_product: 'IDR482' }));
  assert.equal(broken._committedSource, 'mosaic', 'an overlay of the wrong size is rejected');
  setConnected(broken, false);
});

// --- Station review regressions ----------------------------------------------

function startStationCard(harness, api, config) {
  const card = new harness.Card();
  card.setConfig(config);
  card.hass = api.decorate(issueHass());
  setConnected(card, true);
  return card;
}

const isStarted = (card) => card.shadowRoot.getElementById('loading')?.classList.contains('hidden') === true;

async function runStationPoll(harness) {
  await [...harness.scheduler.intervals.values()].find((timer) => timer.delay === 60_000).callback();
}

function tileLayerIds(harness, from = 0) {
  return new Set(harness.tileRequests.slice(from).map((request) => request.url.match(/atm_[a-z0-9_]+/)?.[0]).filter(Boolean));
}

test('a station card falls back to observed national radar, never its saved forecast layer, and keeps that preference', async () => {
  const harness = createHarness();
  const api = withoutIntegration();
  const display = {
    layer: 'air_temperature', enabled_layers: ['air_temperature', 'reflectivity'],
    show_legend: true, show_weather_legend: true, show_layer_label: true, show_layer_switcher: true,
  };
  const card = await initializeStationCard(harness, api, stationConfig(display));

  assert.equal(card._committedSource, 'mosaic');
  assert.equal(card._committedRadarLayerKey, 'reflectivity');
  assert.deepEqual([...tileLayerIds(harness)], [BOM_LAYERS.reflectivity.id], 'no temperature forecast tiles are requested');
  assert.equal(radarStatus(card).textContent, 'Classic radar unavailable · showing National map\nWaiting for a new picture · Newcastle · 128 km');
  assert.match(card.shadowRoot.querySelector('.layer-badge').innerHTML, />Rain reflectivity</);
  assert.equal(card.shadowRoot.querySelector('.legend-card').dataset.layer, 'reflectivity');
  assert.equal(card._currentFrame, 8, 'observations open on the newest frame');
  assert.equal(timeLabel(card), localTime(card._timestamps.at(-1)), 'the time is an observation time');
  assert.equal(card._layerSwitcher, null, 'a station card offers no layer picker');
  assert.equal(card._config.layer, 'air_temperature', 'the saved national layer is untouched');

  // Scheduled refreshes of the fallback stay on observed radar.
  const before = harness.tileRequests.length;
  await [...harness.scheduler.intervals.values()].find((timer) => timer.delay === 300000).callback();
  assert.equal(card._committedRadarLayerKey, 'reflectivity');
  assert.deepEqual([...tileLayerIds(harness, before)], [BOM_LAYERS.reflectivity.id]);

  // Leaving station mode returns to the saved national layer and picker.
  const fromNational = harness.tileRequests.length;
  card.setConfig(issueConfig(display));
  await flushLong(() => card._committedRadarLayerKey === 'air_temperature', 'the national layer was not restored');
  assert.deepEqual([...tileLayerIds(harness, fromNational)], [BOM_LAYERS.air_temperature.id]);
  assert.equal(radarStatus(card), null);
  assert.ok(card._layerSwitcher);
  assert.equal(card.shadowRoot.querySelector('.legend-card').dataset.layer, 'air_temperature');
  setConnected(card, false);

  // A saved rain-rate preference is itself observed radar and is kept.
  const rainRate = await initializeStationCard(harness, api, stationConfig({ layer: 'rain_rate' }));
  assert.equal(rainRate._committedRadarLayerKey, 'rain_rate');
  setConnected(rainRate, false);
});

test('a stale station feed falls back to observed radar even when a forecast layer is saved', async () => {
  const harness = createHarness();
  const api = createStationApi();
  const card = await initializeStationCard(harness, api, stationConfig({ layer: 'air_temperature' }));
  assert.equal(card._committedSource, 'station');
  setClockOffset(harness, 20 * 60_000);
  await card._refreshStation();
  assert.equal(card._committedSource, 'mosaic');
  assert.equal(card._committedRadarLayerKey, 'reflectivity');
  assert.equal(radarStatus(card).textContent, 'Classic radar unavailable · showing National map\nWaiting for a new picture · Newcastle · 128 km');
  setConnected(card, false);
});

test('a failed refresh of a station card\'s fallback never rolls back its saved national layer', async () => {
  const { harness, control } = createProductTileHarness('reflectivity');
  const api = createStationApi();
  api.missing = true;
  const card = await initializeStationCard(harness, api, stationConfig({
    layer: 'air_temperature', enabled_layers: ['air_temperature', 'reflectivity'], show_layer_label: true,
  }));
  assert.equal(card._committedRadarLayerKey, 'reflectivity');
  const fallbackLayers = [...card._radarLayers];

  control.mode = 'fail';
  setClockOffset(harness, 5 * 60_000);
  const refresh = runFiveMinuteRefresh(harness);
  await failTilesThroughRetry(harness, 18);
  await refresh;
  await drainMicrotasks();
  assert.equal(card._config.layer, 'air_temperature', 'the saved national layer is untouched');
  assert.equal(card._committedRadarLayerKey, 'reflectivity');
  assert.ok(card._radarLayers.every((layer, index) => layer === fallbackLayers[index]), 'the fallback frames stay');
  assert.match(String(harness.consoleMessages.warn.at(-1)[0]), /Refresh failed/);
  assert.ok(harness.consoleMessages.warn.every(([message]) => !/Failed to switch/.test(String(message))));
  setClockOffset(harness, 25 * 60_000);
  card._syncRadarStatus();
  assert.equal(radarStatus(card).dataset.state, 'stale', 'an overdue fallback is marked');

  // The next tick still refreshes observed radar, and recovers.
  control.mode = 'ok';
  setClockOffset(harness, 10 * 60_000);
  const before = harness.tileRequests.length;
  await runFiveMinuteRefresh(harness);
  await flushLong(() => card._radarLayers !== fallbackLayers && radarStatus(card)?.dataset.state !== 'stale',
    'the fallback did not recover');
  assert.deepEqual([...tileLayerIds(harness, before)], [BOM_LAYERS.reflectivity.id]);
  assert.equal(card._config.layer, 'air_temperature');
  assert.equal(card._committedRadarLayerKey, 'reflectivity');
  setConnected(card, false);
});

test('a manifest that never answers cannot hold back startup, and its late reply is ignored', async () => {
  const harness = createHarness();
  const api = createStationApi();
  let answerLate;
  api.manifestGate = (productId, request) => (request === 1 ? new Promise((resolve) => { answerLate = resolve; }) : null);
  const card = startStationCard(harness, api, stationConfig());
  await drainMicrotasks();
  assert.equal(isStarted(card), false);
  assert.equal(harness.scheduler.intervals.size, 0);

  harness.scheduler.runNextTimeout(8_000);
  await flushLong(() => isStarted(card), 'startup did not continue without the station');
  assert.equal(card._committedSource, 'mosaic');
  assert.equal(radarStatus(card).textContent, 'Classic radar unavailable · showing National map\nLoading Newcastle · 128 km');
  assert.deepEqual([...harness.scheduler.intervals.values()].map((timer) => timer.delay).sort((a, b) => a - b), [60_000, 300000]);
  assert.ok(card.shadowRoot.getElementById('timeline').children.length, 'playback works on the mosaic meanwhile');

  // Overlapping polls share the pending attempt; its deadline then ends it.
  await Promise.race([runStationPoll(harness), drainMicrotasks()]);
  assert.equal(api.manifestRequests, 1);
  harness.scheduler.runNextTimeout(30_000);
  await flushLong(() => card._stationRefreshInFlight === null, 'the attempt did not end at its deadline');
  assert.equal(radarStatus(card).textContent, 'Classic radar unavailable · showing National map\nWaiting for a new picture · Newcastle · 128 km');

  answerLate();
  await drainMicrotasks();
  assert.equal(api.imageRequests.length, 0, 'the late manifest is not used');
  assert.equal(card._committedSource, 'mosaic');

  await runStationPoll(harness);
  assert.equal(api.manifestRequests, 2);
  assert.equal(card._committedSource, 'station', 'the next poll recovers');
  assert.equal(radarStatus(card), null);
  setConnected(card, false);
});

test('a station that answers after startup moved on replaces the labelled mosaic', async () => {
  const harness = createHarness();
  const api = createStationApi();
  let answer;
  api.manifestGate = () => new Promise((resolve) => { answer = resolve; });
  const card = startStationCard(harness, api, stationConfig());
  await drainMicrotasks();
  harness.scheduler.runNextTimeout(8_000);
  await flushLong(() => isStarted(card));
  assert.equal(card._committedSource, 'mosaic');
  answer();
  await flushLong(() => card._committedSource === 'station', 'the in-time reply was not shown');
  assert.equal(radarStatus(card), null);
  assert.equal(stationScene(card).hidden, false);
  setConnected(card, false);
});

test('hung station overlays are abandoned and requested afresh, so the next poll recovers', async () => {
  const harness = createHarness();
  const api = createStationApi();
  let hang = true;
  api.imageGate = (path) => (hang && path.endsWith('/layers/locations.png') ? new Promise(() => {}) : null);
  const card = startStationCard(harness, api, stationConfig());
  await drainMicrotasks();
  harness.scheduler.runNextTimeout(8_000);
  await flushLong(() => isStarted(card));
  assert.equal(radarStatus(card).textContent, 'Classic radar unavailable · showing National map\nLoading Newcastle · 128 km');

  while (harness.scheduler.activeTimeoutDelays().includes(15_000)) harness.scheduler.runNextTimeout(15_000);
  await flushLong(() => card._stationRefreshInFlight === null, 'the overlay stage did not end at its deadline');
  assert.equal(radarStatus(card).textContent, 'Classic radar unavailable · showing National map\nWaiting for a new picture · Newcastle · 128 km');
  assert.equal(api.imageRequests.filter((path) => path.includes('/frames/')).length, 0);

  hang = false;
  await runStationPoll(harness);
  const locations = api.imageRequests.filter((path) => path.endsWith('/layers/locations.png'));
  assert.equal(locations.length, 2, 'the hung request is not reused from the shared cache');
  assert.equal(api.imageRequests.filter((path) => path.endsWith('/layers/range.png')).length, 1, 'good overlays are');
  assert.equal(card._committedSource, 'station');
  setConnected(card, false);
});

test('a one-shot station sequence plays every frame once even when the newest image arrives first', async () => {
  const harness = createHarness();
  const api = createStationApi();
  const newest = api.frames.at(-1).id;
  const held = [];
  api.imageGate = (path) => (path.includes('/frames/') && !path.includes(newest)
    ? new Promise((resolve) => held.push(resolve)) : null);
  const card = startStationCard(harness, api, stationConfig({ startup_playback: 'once' }));
  await flushLong(() => held.length === 8, 'the older frames were not requested');
  await drainMicrotasks();
  assert.notEqual(card._committedSource, 'station', 'the sequence waits for its older frames');

  // The older frames arrive newest-first; one of them fails to decode.
  api.corrupt.add(api.frames[3].id);
  for (const resolve of held.reverse()) {
    resolve();
    await drainMicrotasks();
  }
  await flushLong(() => isStarted(card), 'card did not finish starting');
  assert.equal(card._committedSource, 'station');
  assert.equal(card._currentFrame, 0, 'the sequence starts at its oldest frame');
  assert.equal(card._playing, true);
  const shown = [card._currentFrame];
  for (let step = 0; step < 12 && card._playing; step += 1) {
    runAnimationStep(harness);
    shown.push(card._currentFrame);
  }
  assert.deepEqual(shown, [0, 1, 2, 4, 5, 6, 7, 8], 'each usable frame once, in order');
  assert.equal(card._playing, false);
  assert.equal(timeLabel(card), localTime(api.frames.at(-1).time));
  setConnected(card, false);
});

test('a one-shot sequence waits for its older frames only within the frame deadline', async () => {
  const harness = createHarness();
  const api = createStationApi();
  const newest = api.frames.at(-1).id;
  api.imageGate = (path) => (path.includes('/frames/') && !path.includes(newest) && !path.includes(api.frames[0].id)
    ? new Promise(() => {}) : null);
  const card = startStationCard(harness, api, stationConfig({ startup_playback: 'once' }));
  await flushLong(() => api.imageRequests.filter((path) => path.includes('/frames/')).length === 9, 'frames not requested');
  await drainMicrotasks();
  assert.notEqual(card._committedSource, 'station');
  assert.deepEqual(harness.scheduler.activeTimeoutDelays().filter((delay) => delay === 20_000), [20_000],
    'only the wait for the older frames remains');
  harness.scheduler.runNextTimeout(20_000);
  await flushLong(() => isStarted(card), 'card did not finish starting');
  assert.equal(card._committedSource, 'station');
  assert.equal(card._currentFrame, 0);
  setConnected(card, false);
});

function stationEditorHass(connection, callApi) {
  return { ...issueHass(), connection, config: { ...issueHass().config, components: ['bom_radar_station'] }, callApi };
}

const catalogueReply = (overrides = {}) => ({
  schema: 1, checked: '2026-11-21T07:20:00Z', error: null,
  publishing: { IDR043: '2026-11-21T07:14:00Z', IDR082: '2026-11-21T07:14:00Z' }, ...overrides,
});
const notPublishing = /No current picture for Gympie \(Mount Kanigan\) · 128 km/;

test('editor keeps a catalogue reply across ordinary Home Assistant updates', async () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  const connection = { id: 'server' };
  const requests = [];
  const callApi = () => new Promise((resolve) => requests.push(resolve));
  editor.setConfig(issueConfig({ station_product: 'IDR083' }));
  editor.hass = stationEditorHass(connection, callApi);
  await flushUntil(() => requests.length === 1);
  // Home Assistant replaces the hass object on every state change.
  editor.hass = stationEditorHass(connection, callApi);
  editor.hass = stationEditorHass(connection, callApi);
  requests[0](catalogueReply());
  await flushUntil(() => notPublishing.test(editor.shadowRoot.innerHTML), 'the reply was discarded');
  assert.equal(requests.length, 1);
});

test('editor asks the current connection again when the reply was for another', async () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  const requests = [];
  const callApi = (connection) => () => new Promise((resolve) => requests.push({ connection, resolve }));
  const first = { id: 'first' };
  const second = { id: 'second' };
  editor.setConfig(issueConfig({ station_product: 'IDR083' }));
  editor.hass = stationEditorHass(first, callApi(first));
  await flushUntil(() => requests.length === 1);
  editor.hass = stationEditorHass(second, callApi(second));
  requests[0].resolve(catalogueReply({ publishing: {} }));
  await flushUntil(() => requests.length === 2, 'the new connection was not asked');
  assert.equal(requests[1].connection, second);
  assert.doesNotMatch(editor.shadowRoot.innerHTML, /km · unavailable/, 'the other connection\'s reply is not shown');
  requests[1].resolve(catalogueReply());
  await flushUntil(() => notPublishing.test(editor.shadowRoot.innerHTML));
});

test('editor treats a failed BOM listing as unknown availability, not every station offline, and retries', async () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  let calls = 0;
  editor.setConfig(issueConfig({ station_product: 'IDR083' }));
  const replies = [
    catalogueReply({ error: 'TimeoutError: timed out', publishing: {} }),
    catalogueReply({ error: 'EOFError: connection closed', publishing: {} }),
    catalogueReply(),
  ];
  editor.hass = stationEditorHass({ id: 'server' }, async () => replies[calls++]);
  await flushUntil(() => harness.scheduler.activeTimeoutDelays().includes(60_000), 'no retry was scheduled');
  const html = editor.shadowRoot.innerHTML;
  assert.equal(calls, 1);
  assert.doesNotMatch(html, /km · unavailable|No current picture/);
  assert.match(html, /<option value="128" selected>128 km<\/option>/);

  // A retry that is still unknown does not rebuild the editor under the user.
  const range = editor.shadowRoot.getElementById('station_range');
  setClockOffset(harness, 61_000);
  harness.scheduler.runNextTimeout(60_000);
  await flushUntil(() => calls === 2 && harness.scheduler.activeTimeoutDelays().includes(60_000));
  assert.equal(editor.shadowRoot.getElementById('station_range'), range);

  setClockOffset(harness, 122_000);
  harness.scheduler.runNextTimeout(60_000);
  await flushUntil(() => notPublishing.test(editor.shadowRoot.innerHTML), 'the retry did not update availability');
  assert.equal(calls, 3);
  assert.match(editor.shadowRoot.innerHTML, /<option value="128" selected>128 km · unavailable<\/option>/);
  assert.equal(harness.scheduler.activeTimeoutDelays().includes(60_000), false, 'known availability needs no retry');
  editor.disconnectedCallback();
});

test('weather layers tile the view shifted by the BOM grid offset of their product and zoom', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig());
  const layer = card._radarLayers[card._currentFrame];
  const plain = Object.getPrototypeOf(Object.getPrototypeOf(layer))._getTiledPixelBounds.call(layer);
  const shifted = layer._getTiledPixelBounds();
  // GoogleMapsCompatible_BoM at z7: tiles sit 0.63 px right of and 34.84 px
  // above their Leaflet grid slots.
  assert.ok(Math.abs((plain.min.x - shifted.min.x) - 0.6276) < 1e-3);
  assert.ok(Math.abs((plain.min.y - shifted.min.y) + 34.8402) < 1e-3);
  assert.equal(plain.max.y - shifted.max.y, plain.min.y - shifted.min.y);
  setConnected(card, false);
});

test('a zoom rebuild keeps the frame playback or a selection reached while it loaded', async () => {
  let hold = false;
  const held = [];
  const harness = createHarness({
    tileResponder: () => (hold ? new Promise((resolve) => held.push(resolve)) : true),
  });
  const card = await initializeCard(harness, issueConfig());
  const zoomPastNative = async (zoom) => {
    hold = true;
    card._map.fire('zoomstart');
    card._map.options.zoom = zoom;
    const rebuild = Promise.all(card._map.events.zoomend.map((listener) => listener()));
    await flushUntil(() => held.length > 0, 'the rebuild requested no tiles');
    return async () => {
      hold = false;
      held.splice(0).forEach((resolve) => resolve(true));
      await rebuild;
    };
  };

  // Playing: the visible frames keep animating while the rebuild loads.
  const startLayers = card._radarLayers;
  let finishRebuild = await zoomPastNative(9);
  runAnimationStep(harness);
  runAnimationStep(harness);
  const reached = card._currentFrame;
  const reachedLabel = timeLabel(card);
  assert.notEqual(reached, card._timestamps.length - 1, 'playback moved on during the rebuild');
  await finishRebuild();
  assert.notEqual(card._radarLayers, startLayers, 'the rebuilt frames were committed');
  assert.equal(card._currentFrame, reached, 'playback does not jump back to where the rebuild started');
  assert.equal(timeLabel(card), reachedLabel);
  assert.deepEqual(card._radarLayers.map((layer) => layer.opacity > 0), card._radarLayers.map((_, index) => index === reached));

  // Paused: a frame chosen while the rebuild loads stays chosen.
  finishRebuild = await zoomPastNative(7);
  scrubToFrame(card, 2);
  assert.equal(card._playing, false);
  await finishRebuild();
  assert.equal(card._currentFrame, 2, 'the selected frame survives the rebuild');
  assert.equal(card._radarLayers[2].opacity, 0.7);
  setConnected(card, false);
});

test('setting an unchanged config again keeps the map, playback and a layer chosen from the picker', async () => {
  const harness = createHarness();
  const pickerConfig = () => issueConfig({ show_layer_switcher: true, show_layer_label: true });
  const card = await initializeCard(harness, pickerConfig());
  const map = card._map;
  await card._setLayer('rain_rate');
  assertShowsProduct(card, 'rain_rate');
  const frames = [...card._radarLayers];
  const requests = harness.tileRequests.length;

  // Templating and layout cards re-send the same config on state changes.
  card.setConfig(pickerConfig());
  card.setConfig({ ...pickerConfig() });
  await drainMicrotasks();

  assert.equal(harness.leafletState.maps.length, 1, 'the map is not rebuilt');
  assert.equal(card._map, map);
  assert.equal(map.removed, false);
  assert.ok(card._radarLayers.length === frames.length && card._radarLayers.every((layer, index) => layer === frames[index]),
    'the committed frames stay on screen');
  assert.equal(harness.tileRequests.length, requests, 'no weather tile is requested again');
  assertShowsProduct(card, 'rain_rate');

  // A real change still restarts the card with the new settings.
  card.setConfig({ ...pickerConfig(), map_height: 500 });
  await flushUntil(() => harness.leafletState.maps.length === 2 && timeline(card)?.children.length === 9);
  assert.equal(map.removed, true);
  assert.equal(card.shadowRoot.getElementById('map').style.height, '500px');
  setConnected(card, false);
});

test('a card that keeps failing to start retries on a growing delay, not on every state update', async () => {
  const harness = createHarness({ tileLayerThrows: true });
  const card = new harness.Card();
  card.setConfig(issueConfig());
  setConnected(card, true);
  const failed = () => harness.consoleMessages.error.length;

  card.hass = issueHass();
  await flushUntil(() => failed() === 1, 'the first start fails');
  // The first failure is retried by the next Home Assistant update.
  card.hass = issueHass();
  await flushUntil(() => failed() === 2, 'the next update retries once');
  assert.equal(harness.leafletState.maps.length, 2);

  // Further state updates no longer rebuild the card.
  for (let update = 0; update < 25; update += 1) card.hass = issueHass();
  await drainMicrotasks();
  assert.equal(harness.leafletState.maps.length, 2, 'state updates do not restart a failing card');
  assert.equal(failed(), 2);
  assert.deepEqual(harness.scheduler.activeTimeoutDelays().filter((delay) => delay >= 5000), [5000]);

  harness.scheduler.runNextTimeout(5000);
  await flushUntil(() => failed() === 3, 'the scheduled retry runs');
  assert.deepEqual(harness.scheduler.activeTimeoutDelays().filter((delay) => delay >= 5000), [10000],
    'each further failure waits longer');

  // Once the cause clears, the scheduled retry starts the card normally.
  harness.leafletState.tileLayerThrows = false;
  harness.scheduler.runNextTimeout(10000);
  await flushUntil(() => timeline(card)?.children.length === 9);
  assert.equal(card.shadowRoot.getElementById('loading').classList.contains('hidden'), true);
  assert.equal(failed(), 3);
  setConnected(card, false);
});

test('a pending start retry is dropped when the card is removed or reconfigured', async () => {
  const harness = createHarness({ tileLayerThrows: true });
  const card = new harness.Card();
  card.setConfig(issueConfig());
  setConnected(card, true);
  card.hass = issueHass();
  await flushUntil(() => harness.consoleMessages.error.length === 1);
  card.hass = issueHass();
  await flushUntil(() => harness.consoleMessages.error.length === 2);
  assert.ok(harness.scheduler.activeTimeoutDelays().includes(5000));

  // A changed config is a fresh start: it is tried at once.
  harness.leafletState.tileLayerThrows = false;
  card.setConfig(issueConfig({ map_height: 320 }));
  await flushUntil(() => timeline(card)?.children.length === 9);
  assert.ok(!harness.scheduler.activeTimeoutDelays().includes(5000), 'the old retry is cancelled');

  setConnected(card, false);
  assert.ok(!harness.scheduler.activeTimeoutDelays().some((delay) => delay >= 5000));
});

function setPageVisibility(harness, state) {
  harness.document.visibilityState = state;
  harness.document.dispatchEvent({ type: 'visibilitychange' });
}

test('a hidden page stops playback and skips refreshes, then catches up when shown again', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig());
  const playbackTimers = () => harness.scheduler.activeTimeoutDelays().filter((delay) => delay === 500 || delay === 1500);
  assert.equal(playbackTimers().length, 1);

  setPageVisibility(harness, 'hidden');
  assert.equal(playbackTimers().length, 0, 'no frame timer runs while hidden');
  assert.equal(card._playing, true, 'the play state itself is kept');

  const requests = harness.tileRequests.length;
  await runFiveMinuteRefresh(harness);
  await drainMicrotasks();
  assert.equal(harness.tileRequests.length, requests, 'a hidden page downloads nothing');
  assert.equal(playbackTimers().length, 0, 'nothing restarts playback while hidden');

  // Shown again within five minutes of the last refresh: playback resumes,
  // and the imagery on screen is still current.
  setPageVisibility(harness, 'visible');
  assert.equal(playbackTimers().length, 1);
  await drainMicrotasks();
  assert.equal(harness.tileRequests.length, requests);

  // Shown again after a refresh was missed: the card updates straight away.
  setPageVisibility(harness, 'hidden');
  setClockOffset(harness, 20 * 60_000);
  const before = [...card._radarLayers];
  setPageVisibility(harness, 'visible');
  await flushUntil(() => card._radarLayers[0] !== before[0], 'the missed refresh runs on return');
  assert.ok(harness.tileRequests.length > requests);
  assert.equal(radarStatus(card), null);
  assert.equal(playbackTimers().length, 1);

  setConnected(card, false);
  assert.equal((harness.document.eventListeners.visibilitychange || []).length, 0, 'the page listener is removed');
});

test('a paused card stays paused when the page is shown again', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ startup_playback: 'paused' }));
  setPageVisibility(harness, 'hidden');
  setPageVisibility(harness, 'visible');
  assert.equal(card._playing, false);
  assert.ok(!harness.scheduler.activeTimeoutDelays().some((delay) => delay === 500 || delay === 1500));
  setConnected(card, false);
});

test('time labels follow the Home Assistant server zone and 12-hour preference', async () => {
  const harness = createHarness();
  const hass = {
    ...issueHass(),
    config: { latitude: -27.55, longitude: 153.08, time_zone: 'Australia/Perth' },
    locale: { time_zone: 'server', time_format: '12' },
  };
  const card = await initializeCard(harness, issueConfig({ startup_playback: 'paused' }), hass);
  const newest = card._timestamps.at(-1);
  const expected = new Intl.DateTimeFormat('en-AU', {
    hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Australia/Perth',
  }).format(new Date(newest));
  assert.equal(timeLabel(card), expected);
  assert.equal(timeline(card).getAttribute('aria-valuetext'), `${expected} · latest`);
  setConnected(card, false);
});

test('playback leaves individual timeline segments out of the accessibility tree', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ frame_count: 5 }));
  const dots = timeline(card).children;
  const writes = dots.map(() => 0);
  dots.forEach((dot, index) => {
    const setAttribute = dot.setAttribute.bind(dot);
    dot.setAttribute = (name, value) => {
      writes[index] += 1;
      setAttribute(name, value);
    };
  });

  // Only the slider exposes the current value.
  runAnimationStep(harness);
  assert.equal(activeFrameIndex(card), 0);
  assert.deepEqual(writes, [0, 0, 0, 0, 0], 'segments stay hidden from assistive technology');
  setConnected(card, false);
});

function frameSpacingHours(card) {
  return [...new Set(card._timestamps.slice(1).map((time, index) =>
    (Date.parse(time) - Date.parse(card._timestamps[index])) / 3_600_000))];
}

test('forecast frame spacing plays more days of a forecast and leaves radar untouched', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({
    layer: 'air_temperature', forecast_step_hours: 12, show_layer_switcher: true, show_layer_label: true,
  }));
  assert.equal(card._timestamps.length, 9);
  assert.deepEqual(frameSpacingHours(card), [12], 'every frame is 12 hours after the last');
  assert.ok(harness.tileRequests.some((request) => request.url.includes(`time=${card._timestamps.at(-1)}`)),
    'the spaced-out frames are the ones requested');

  // Observed radar ignores the forecast setting.
  await card._setLayer('reflectivity');
  assertShowsProduct(card, 'reflectivity');
  assert.deepEqual(frameSpacingHours(card), [5 / 60]);

  // Daily spacing stops where BOM's forecast is always published.
  card.setConfig(issueConfig({ layer: 'forecast_rain_chance_3hr', forecast_step_hours: 24 }));
  await flushUntil(() => harness.leafletState.maps.length === 2 && timeline(card)?.children.length === 6);
  assert.deepEqual(frameSpacingHours(card), [24]);
  setConnected(card, false);
});

test('invalid forecast spacing falls back to every published frame', async () => {
  for (const forecast_step_hours of [undefined, 5, 'weekly', 0]) {
    const harness = createHarness();
    const card = await initializeCard(harness, issueConfig({ layer: 'air_temperature', forecast_step_hours }));
    assert.equal(card._config.forecast_step_hours, 3);
    assert.deepEqual(frameSpacingHours(card), [3]);
    setConnected(card, false);
  }
});

test('editor round-trips forecast frame spacing and omits the default from saved YAML', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  editor.hass = issueHass();
  editor.setConfig(issueConfig({ layer: 'air_temperature', forecast_step_hours: 'invalid' }));
  assert.equal(editor.shadowRoot.getElementById('forecast_step_hours').value, '3');
  assert.match(editor.shadowRoot.innerHTML, /id="forecast-step-help">9 frames play the next 24 hours\.</);
  let config;
  editor.addEventListener('config-changed', event => { config = event.detail.config; });
  for (const hours of [6, 12, 24, 3]) {
    const select = editor.shadowRoot.getElementById('forecast_step_hours');
    select.value = String(hours);
    select.dispatchEvent({ type: 'change', target: select });
    assert.equal(config.forecast_step_hours, hours === 3 ? undefined : hours);
    assert.equal(Object.hasOwn(config, 'forecast_step_hours'), hours !== 3);
    assert.equal(config.frame_count, 9);
    editor.setConfig(config);
    assert.equal(editor.shadowRoot.getElementById('forecast_step_hours').value, String(hours));
  }
  // The help text states what the current layer, frame count and spacing play.
  editor.setConfig(issueConfig({ layer: 'air_temperature', forecast_step_hours: 12 }));
  assert.match(editor.shadowRoot.innerHTML, /9 frames play the next 4 days\./);
  editor.setConfig(issueConfig({ layer: 'air_temperature', forecast_step_hours: 12, frame_count: 4 }));
  assert.match(editor.shadowRoot.innerHTML, /4 frames play the next 36 hours\./);
  editor.setConfig(issueConfig({ layer: 'wave_total_height', forecast_step_hours: 24 }));
  assert.match(editor.shadowRoot.innerHTML, /3 frames play the next 2 days\. BOM forecasts this layer fewer days ahead\./);
  editor.setConfig(issueConfig({ layer: 'air_temperature', forecast_step_hours: 24, frame_count: 1 }));
  assert.match(editor.shadowRoot.innerHTML, /One frame shows the start of this forecast/);
  // Radar layers explain that the setting does not apply to them.
  editor.setConfig(issueConfig({ layer: 'reflectivity' }));
  assert.match(editor.shadowRoot.innerHTML, /Applies to 3-hourly forecast layers/);
});

test('a station card plays 90 minutes by default and up to two hours, while the national map keeps nine frames', async () => {
  // BOM holds 22 station frames here (it keeps between 18 and about 26).
  const startStation = async (overrides) => {
    const harness = createHarness();
    const api = createStationApi();
    api.frames = stationFrames(22);
    const config = stationConfig(overrides);
    delete config.frame_count;
    Object.assign(config, overrides);
    const card = new harness.Card();
    card.setConfig(config);
    card.hass = api.decorate(issueHass());
    setConnected(card, true);
    await flushLong(() => card._committedSource === 'station' &&
      card.shadowRoot.getElementById('loading')?.classList.contains('hidden'), 'station card did not start');
    return { harness, api, card };
  };

  // No frame_count: 18 frames, 85 minutes from first to last.
  let { api, card } = await startStation({});
  assert.equal(card._config.frame_count, 18);
  assert.equal(card._timestamps.length, 18);
  assert.equal(timeline(card).children.length, 18);
  assert.deepEqual(card._timestamps, api.frames.slice(-18).map((frame) => frame.time), 'the newest 18 frames');
  assert.equal((Date.parse(card._timestamps.at(-1)) - Date.parse(card._timestamps[0])) / 60_000, 85);
  setConnected(card, false);

  // Asking for the maximum plays everything BOM has, up to 24.
  ({ api, card } = await startStation({ frame_count: 24 }));
  assert.equal(card._timestamps.length, 22, 'all 22 available frames');
  setConnected(card, false);
  ({ card } = await startStation({ frame_count: 99 }));
  assert.equal(card._config.frame_count, 24, 'clamped to two hours');
  setConnected(card, false);
  ({ card } = await startStation({ frame_count: 6 }));
  assert.equal(card._timestamps.length, 6, 'a shorter loop is honoured');
  setConnected(card, false);

  // When station imagery is unavailable the fallback mosaic has the national nine.
  const harness = createHarness();
  const offline = createStationApi();
  offline.missing = true;
  const fallback = new harness.Card();
  const config = stationConfig();
  delete config.frame_count;
  fallback.setConfig(config);
  fallback.hass = offline.decorate(issueHass());
  setConnected(fallback, true);
  await flushLong(() => fallback._committedSource === 'mosaic' && timeline(fallback)?.children.length === 9,
    'fallback mosaic did not load nine frames');
  assert.equal(fallback._config.frame_count, 18);
  assert.equal(fallback._timestamps.length, 9);
  setConnected(fallback, false);

  // A national card never asks BOM for more than nine frames, whatever is saved.
  const national = await initializeCard(createHarness(), { ...issueConfig(), frame_count: 9 });
  national.setConfig({ ...issueConfig(), frame_count: 24 });
  assert.equal(national._config.frame_count, 9);
  setConnected(national, false);
});

test('editor moves the loop length with the radar view and offers the longer classic loop', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  const emitted = [];
  editor.addEventListener('config-changed', (event) => { emitted.push(event.detail.config); editor.setConfig(event.detail.config); });
  editor.hass = stationEditorHass({}, async () => catalogueReply());
  editor.setConfig(issueConfig());
  const frames = () => editor.shadowRoot.getElementById('frame_count');
  assert.equal(frames().value, '9');
  assert.match(editor.shadowRoot.innerHTML, /id="frame_count" min="1" max="9"/);
  assert.doesNotMatch(editor.shadowRoot.innerHTML, /frame-count-help/);

  // A full national loop is cleared, so classic radar plays its own default.
  chooseRadioView(editor, 'station');
  assert.equal(Object.hasOwn(emitted.at(-1), 'frame_count'), false);
  assert.equal(frames().value, '');
  assert.match(editor.shadowRoot.innerHTML, /id="frame_count" min="1" max="24" aria-describedby="frame-count-help" placeholder="18"/);
  assert.match(editor.shadowRoot.innerHTML, /Leave blank for up to 90 min, or choose up to 24 frames \(2 hours\)\./);

  // The classic loop can be set to its two-hour maximum.
  frames().value = '24';
  frames().dispatchEvent({ type: 'change', target: frames() });
  assert.equal(emitted.at(-1).frame_count, 24);
  assert.equal(frames().value, '24');

  // Back on the national map the loop returns to BOM's nine frames.
  chooseRadioView(editor, 'national');
  assert.equal(Object.hasOwn(emitted.at(-1), 'frame_count'), false);
  assert.equal(frames().value, '9');

  // A deliberately short loop is kept in both directions.
  frames().value = '4';
  frames().dispatchEvent({ type: 'change', target: frames() });
  chooseRadioView(editor, 'station');
  assert.equal(emitted.at(-1).frame_count, 4);
  chooseRadioView(editor, 'national');
  assert.equal(emitted.at(-1).frame_count, 4);

  // Without the integration the editor says how much BOM's pages hold.
  editor.hass = issueHass();
  editor.setConfig({ type: 'custom:bom-radar-card', station_product: 'IDR713' });
  assert.equal(frames().value, '');
  assert.match(editor.shadowRoot.innerHTML, /id="frame_count" min="1" max="24" aria-describedby="frame-count-help" placeholder="18"/);
  assert.match(editor.shadowRoot.innerHTML, /Starts with up to 9 frames\. Leave blank for up to 90 min as the dashboard stays open\./);
  // A saved longer loop is shown as saved, and an unrelated edit keeps it.
  editor.setConfig({ type: 'custom:bom-radar-card', station_product: 'IDR713', frame_count: 18 });
  assert.equal(frames().value, '18');
  const zoom = editor.shadowRoot.getElementById('show_zoom');
  zoom.dispatchEvent({ type: 'change', target: zoom });
  assert.equal(emitted.at(-1).frame_count, 18);
});

test('the classic radar title is optional, like the national map title', async () => {
  const harness = createHarness();
  const api = createStationApi();
  const card = await initializeStationCard(harness, api, stationConfig({ show_layer_label: false }));
  assert.equal(card._committedSource, 'station');
  assert.equal(card.shadowRoot.querySelector('.layer-badge'), null, 'BOM prints the station and range on the picture');
  assert.equal(stationScene(card).getAttribute('aria-label'), 'Classic radar · Newcastle · 128 km');
  assert.equal(card.shadowRoot.querySelector('.card-content').classList.contains('has-station-label-inset'), false);

  card.setConfig(stationConfig());
  await flushLong(() => card._committedSource === 'station' && Boolean(card.shadowRoot.querySelector('.station-badge')));
  assert.match(card.shadowRoot.querySelector('.station-badge').innerHTML, />Newcastle<\/span> <span>128 km · Classic radar</);
  setConnected(card, false);
});

test('a classic radar card with no height fits its square picture to the card width', async () => {
  const harness = createHarness();
  const api = createStationApi();
  const config = stationConfig();
  delete config.map_height;
  const card = await initializeStationCard(harness, api, config);
  const content = card.shadowRoot.querySelector('.card-content');
  assert.ok(content.classList.contains('is-auto-height'));
  assert.equal(card.shadowRoot.getElementById('map').style.height, undefined, 'no fixed height');
  assert.deepEqual({ ...card.getGridOptions() }, { rows: 'auto', columns: 12, min_columns: 6, max_columns: 12 },
    'the dashboard sizes the card to its content');
  setConnected(card, false);

  // `auto` in YAML means the same.
  const auto = await initializeStationCard(createHarness(), createStationApi(), stationConfig({ map_height: 'auto' }));
  assert.ok(auto.shadowRoot.querySelector('.card-content').classList.contains('is-auto-height'));
  setConnected(auto, false);

  // A height someone set is kept.
  const fixed = await initializeStationCard(createHarness(), createStationApi(), stationConfig({ map_height: 420 }));
  assert.ok(!fixed.shadowRoot.querySelector('.card-content').classList.contains('is-auto-height'));
  assert.equal(fixed.shadowRoot.getElementById('map').style.height, '420px');
  assert.equal(fixed.getGridOptions().rows, 7);
  setConnected(fixed, false);

  // The national map keeps its 300 px default.
  const national = await initializeCard(createHarness(), { ...issueConfig(), map_height: undefined });
  assert.ok(!national.shadowRoot.querySelector('.card-content').classList.contains('is-auto-height'));
  assert.equal(national.shadowRoot.getElementById('map').style.height, '300px');
  setConnected(national, false);
});

test('editor fits classic radar to the card by default and keeps a height someone sets', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  const emitted = [];
  editor.addEventListener('config-changed', (event) => { emitted.push(event.detail.config); editor.setConfig(event.detail.config); });
  editor.hass = issueHass();
  editor.setConfig({ ...issueConfig(), map_height: 300 });
  const height = () => editor.shadowRoot.getElementById('map_height');
  assert.equal(height().value, '300');

  // Switching to classic radar clears the national height so the picture fits.
  chooseRadioView(editor, 'station');
  assert.equal(Object.hasOwn(emitted.at(-1), 'map_height'), false);
  assert.equal(height().value, '');
  assert.match(editor.shadowRoot.innerHTML, /placeholder="Fits the radar" aria-describedby="map-height-help"/);
  assert.match(editor.shadowRoot.innerHTML, /id="map-height-help">Leave blank to fit the picture to the card width\. In a panel view it also fits the screen height\.</);

  // A height typed in is kept, and clearing it fits the picture again.
  height().value = '500';
  height().dispatchEvent({ type: 'change', target: height() });
  assert.equal(emitted.at(-1).map_height, 500);
  height().value = '';
  height().dispatchEvent({ type: 'change', target: height() });
  assert.equal(Object.hasOwn(emitted.at(-1), 'map_height'), false);

  // The explicit national height is restored, even when it equals the default.
  chooseRadioView(editor, 'national');
  assert.equal(emitted.at(-1).map_height, 300);
  assert.equal(height().value, '300');
  assert.doesNotMatch(editor.shadowRoot.innerHTML, /map-height-help/);
});

test('switching views restores the national centre and classic station, range and height independently', () => {
  const harness = createHarness();
  for (const radar of [{}, { radar_station: '4' }]) {
    const editor = new harness.Editor();
    let saved;
    editor.addEventListener('config-changed', ({ detail }) => { saved = detail.config; editor.setConfig(saved); });
    editor.setConfig(issueConfig({ ...radar, center_latitude: -27.5, center_longitude: 153, map_height: 550 }));
    chooseRadioView(editor, 'station');
    assert.equal(Object.hasOwn(saved, 'map_height'), false);
    editor._chooseRadarStation('40');
    changeRange(editor, 256);
    const height = editor.shadowRoot.getElementById('map_height');
    height.value = '480';
    height.dispatchEvent({ type: 'change', target: height });
    const product = saved.station_product;
    chooseRadioView(editor, 'national');
    assert.equal(saved.map_height, 550);
    assert.equal(saved.center_latitude, -27.5);
    assert.equal(saved.center_longitude, 153);
    assert.equal(saved.radar_station, radar.radar_station);
    assert.equal(Object.hasOwn(saved, 'station_product'), false);
    editor._chooseRadarStation('71');
    chooseRadioView(editor, 'station');
    assert.equal(saved.map_height, 480);
    assert.equal(saved.station_product, product);
    assert.equal(Object.hasOwn(saved, 'radar_station'), false);
    chooseRadioView(editor, 'national');
    assert.equal(saved.radar_station, '71');
  }
});

test('an implicit national height and home location survive a round trip without new config keys', () => {
  const editor = new (createHarness().Editor)();
  let config;
  editor.addEventListener('config-changed', ({ detail }) => { config = detail.config; editor.setConfig(config); });
  editor.setConfig({ type: 'custom:bom-radar-card', frame_count: 4 });
  const controls = editor.shadowRoot.getElementById('show_playback');
  controls.dispatchEvent({ type: 'change', target: controls });
  const before = Object.keys(config).sort();
  chooseRadioView(editor, 'station');
  chooseRadioView(editor, 'national');
  assert.deepEqual(Object.keys(config).sort(), before);
  for (const key of ['map_height', 'station_product', 'radar_station', 'center_latitude', 'center_longitude']) {
    assert.equal(Object.hasOwn(config, key), false, key);
  }
});

test('the panel height limit applies to automatic Classic height in a panel view', async () => {
  for (const layout of ['panel', 'grid', undefined]) {
    const harness = createHarness();
    const card = new harness.Card();
    card.setConfig(stationConfig({ map_height: 'auto' }));
    card.hass = createStationApi().decorate(issueHass());
    setConnected(card, true);
    await flushLong(() => card._committedSource === 'station');
    card.layout = layout;
    assert.equal(card.dataset.layout, layout);
    assert.equal(card.layout, layout);
    setConnected(card, false);
  }
});

test('automatic Classic height shrinks the picture to a saved dashboard slot and recovers', async () => {
  const harness = createHarness();
  const card = new harness.Card();
  card.setConfig(stationConfig({ map_height: 'auto' }));
  card.hass = createStationApi().decorate(issueHass());
  setConnected(card, true);
  await flushLong(() => card._committedSource === 'station');
  card.layout = 'grid';
  const content = card.shadowRoot.querySelector('.card-content');
  const map = card.shadowRoot.getElementById('map');
  let slotHeight = 504;
  card._getLayoutSlot = () => ({ getBoundingClientRect: () => ({ height: slotHeight }) });
  // A 505 px wide column: the square picture plus 47 px of bar and borders.
  card.getBoundingClientRect = () => ({ width: 505, height: 552 });
  map.getBoundingClientRect = () => ({ height: 505 });

  card._syncSlotFit();
  assert.equal(card.dataset.slotFit, '457px');
  assert.equal(content.style['--bom-slot-size'], '457px');

  // A slot with room to spare, or one sized to the card, leaves the picture at full width.
  for (const height of [552, 700]) {
    slotHeight = height;
    card._syncSlotFit();
    assert.equal(card.dataset.slotFit, undefined, `slot ${height}`);
    assert.equal(content.style['--bom-slot-size'], undefined);
  }

  // A slot too small for a readable picture is left alone, and a panel view uses its own rule.
  slotHeight = 150;
  card._syncSlotFit();
  assert.equal(card.dataset.slotFit, undefined);
  slotHeight = 504;
  card.layout = 'panel';
  assert.equal(card.dataset.slotFit, undefined);

  // A fixed height never shrinks to the slot.
  card.layout = 'grid';
  card._syncSlotFit();
  assert.equal(card.dataset.slotFit, '457px');
  card.setConfig(stationConfig({ map_height: 420 }));
  card._syncSlotFit();
  assert.equal(card.dataset.slotFit, undefined);
  setConnected(card, false);
});

test('the timeline has no drag handle by default: a tap picks a frame and the keyboard steps through', async () => {
  const harness = createHarness();
  const api = createStationApi();
  const card = await initializeStationCard(harness, api, stationConfig());
  const slider = timeline(card);
  assert.equal(card.shadowRoot.querySelector('.card-content').classList.contains('has-scrubber'), false);

  scrubToFrame(card, 2);
  assert.equal(card._currentFrame, 2);
  assert.equal(card._playing, false);
  assert.equal(slider.hasPointerCapture(1), false, 'a swipe is left to scroll the page');
  assert.equal(card._scrubFraction, null);
  slider.dispatchEvent({ type: 'pointermove', isPrimary: true, pointerId: 1, clientX: slider.clientWidth + 30 });
  assert.equal(card._currentFrame, 2, 'moving the pointer does not drag without the handle');

  // Up and Down step like Right and Left, as assistive technology expects of a slider.
  pressSliderKey(card, 'ArrowUp');
  assert.equal(card._currentFrame, 3);
  pressSliderKey(card, 'ArrowDown');
  pressSliderKey(card, 'ArrowDown');
  assert.equal(card._currentFrame, 1);
  setConnected(card, false);
});

test('editor saves the timeline handle only while it is on and restores a saved layout height per view', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  let saved;
  editor.addEventListener('config-changed', ({ detail }) => { saved = detail.config; editor.setConfig(saved); });
  editor.setConfig(issueConfig({ grid_options: { columns: 12, rows: 7 } }));
  const handle = () => editor.shadowRoot.getElementById('show_scrubber');
  assert.equal(handle().checked, false);
  handle().checked = true;
  handle().dispatchEvent({ type: 'change', target: handle() });
  assert.equal(saved.show_scrubber, true);
  handle().checked = false;
  handle().dispatchEvent({ type: 'change', target: handle() });
  assert.equal(Object.hasOwn(saved, 'show_scrubber'), false);

  // The national map's saved height comes back after a look at Classic radar.
  chooseRadioView(editor, 'station');
  assert.deepEqual({ ...saved.grid_options }, { columns: 12 });
  chooseRadioView(editor, 'national');
  assert.deepEqual({ ...saved.grid_options }, { columns: 12, rows: 7 });
  chooseRadioView(editor, 'station');
  assert.deepEqual({ ...saved.grid_options }, { columns: 12 });
});

test('editor clears a saved dashboard height when first switching to Classic radar and explains one that remains', () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  let saved;
  editor.addEventListener('config-changed', ({ detail }) => { saved = detail.config; editor.setConfig(saved); });
  editor.setConfig(issueConfig({ grid_options: { columns: 12, rows: 5 } }));
  assert.doesNotMatch(editor.shadowRoot.innerHTML, /saved-size-help/);
  chooseRadioView(editor, 'station');
  assert.deepEqual({ ...saved.grid_options }, { columns: 12 });
  assert.doesNotMatch(editor.shadowRoot.innerHTML, /saved-size-help/);

  // A height saved on a Classic card is the owner's to change; the editor says how.
  const classic = new harness.Editor();
  classic.setConfig(stationConfig({ map_height: 'auto', grid_options: { rows: 8 } }));
  assert.match(classic.shadowRoot.innerHTML, /id="saved-size-help">This card has a height saved under <strong>Layout<\/strong>/);
  classic.setConfig(stationConfig({ map_height: 420, grid_options: { rows: 8 } }));
  assert.doesNotMatch(classic.shadowRoot.innerHTML, /saved-size-help/);

  // Only the saved rows go: a grid_options with nothing else is removed.
  const rowsOnly = new harness.Editor();
  let rowsConfig;
  rowsOnly.addEventListener('config-changed', ({ detail }) => { rowsConfig = detail.config; });
  rowsOnly.setConfig(issueConfig({ grid_options: { rows: 5 } }));
  chooseRadioView(rowsOnly, 'station');
  assert.equal(Object.hasOwn(rowsConfig, 'grid_options'), false);
});

test('reduced motion starts paused by default and honours manual Play and explicit playback choices', async () => {
  for (const mode of [undefined, 'paused', 'loop', 'once']) {
    const harness = createHarness();
    harness.window.matchMedia = query => ({ matches: query === '(prefers-reduced-motion: reduce)' });
    const card = await initializeCard(harness, issueConfig({ startup_playback: mode }));
    assert.equal(card._playing, mode === 'loop' || mode === 'once');
    assert.equal(card._currentFrame, mode === 'once' ? 0 : card._timestamps.length - 1);
    if (!card._playing) {
      card.shadowRoot.getElementById('play-btn').click();
      assert.equal(card._playing, true);
      runAnimationStep(harness);
      assert.equal(card._currentFrame, 0);
    }
    setConnected(card, false);
  }
});

test('overzoom preserves a failed refresh and its commit time until a successful refresh', async () => {
  let online = true;
  const harness = createHarness({ tileResponder: () => online });
  const card = await initializeCard(harness, issueConfig({ allow_overzoom: true }));
  const lastSuccess = card._radarCommittedAt;
  setClockOffset(harness, 20 * 60_000);
  online = false;
  const refresh = card._refreshData();
  await failTilesThroughRetry(harness, 18);
  await refresh;
  online = true;
  const oldLayers = card._radarLayers;
  card._map.fire('zoomstart');
  card._map.options.zoom = 9;
  await Promise.all(card._map.events.zoomend.map(listener => listener()));
  assert.notEqual(card._radarLayers, oldLayers);
  assert.equal(card._getRadarStatus(), 'stale');
  assert.equal(card._radarCommittedAt, lastSuccess);
  await card._refreshData();
  assert.equal(card._getRadarStatus(), 'ready');
  assert.ok(card._radarCommittedAt > lastSuccess);
  setConnected(card, false);
});

test('a single observation uses the previous published slot and labels its actual time', async () => {
  const probes = [];
  const harness = createHarness({ imageResponder: url => {
    probes.push(new URL(url).searchParams.get('time'));
    return probes.length > 1;
  } });
  const card = await initializeCard(harness, issueConfig({ frame_count: 1 }));
  assert.equal(probes.length, 2);
  assert.equal(Date.parse(probes[0]) - Date.parse(probes[1]), 5 * 60_000);
  assert.deepEqual([...card._timestamps], [probes[1]]);
  assert.equal(timeLabel(card), localTime(probes[1]));
  setConnected(card, false);

  const forecast = createHarness();
  const forecastCard = await initializeCard(forecast, issueConfig({ frame_count: 1, layer: 'forecast_rain_chance_daily' }));
  assert.equal(forecast.imageProbeState.requests.length, 0);
  setConnected(forecastCard, false);
});

test('lightning follows integration changes and releases its timer, layers and attribution', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig({ show_lightning: true, show_attribution: true, show_marker: true }));
  assert.equal(harness.leafletState.markers[0].options.keyboard, false);
  const map = card._map;
  const hass = issueHass();
  hass.config.components = ['blitzortung'];
  card.hass = hass;
  const overlay = card._lightning;
  const timer = overlay._ageTimer;
  const layer = overlay._layer;
  assert.ok(map.hasLayer(layer));
  assert.ok(harness.scheduler.intervals.has(timer));
  card.hass = hass;
  assert.equal(card._lightning, overlay);
  assert.equal(map.attributionControl.attributions.filter(text => text.includes('Blitzortung')).length, 1);
  hass.config.components = [];
  card.hass = hass;
  assert.equal(card._lightning, null);
  assert.ok(!map.hasLayer(layer));
  assert.ok(!harness.scheduler.intervals.has(timer));
  assert.equal(map.attributionControl.attributions.length, 0);
  hass.config.components = ['blitzortung'];
  card.hass = hass;
  assert.ok(card._lightning);
  assert.notEqual(card._lightning, overlay);
  setConnected(card, false);
});

test('the scrubber snaps pointer drags to frames and supports navigation across a 24-frame loop', async () => {
  const harness = createHarness();
  const api = createStationApi();
  api.frames = stationFrames(24);
  const card = await initializeStationCard(harness, api, stationConfig({ frame_count: 24, show_scrubber: true }));
  const slider = timeline(card);
  assert.ok(card.shadowRoot.querySelector('.card-content').classList.contains('has-scrubber'));
  scrubToFrame(card, 0);
  assert.equal(card._playing, false);
  slider.dispatchEvent({ type: 'pointermove', isPrimary: true, pointerId: 1, clientX: slider.clientWidth + 30 });
  assert.equal(card._currentFrame, 23);
  for (const [key, index] of [['Home', 0], ['ArrowRight', 1], ['PageUp', 6], ['PageDown', 1], ['End', 23], ['ArrowLeft', 22]]) {
    pressSliderKey(card, key);
    assert.equal(card._currentFrame, index, key);
    assert.equal(slider.getAttribute('aria-valuenow'), String(index + 1));
  }
  assert.equal(slider.getAttribute('aria-valuetext'), `${timeLabel(card)} · 5 minutes before latest`);
  setConnected(card, false);
});

for (const timedOut of [false, true]) {
  test(`one-shot national startup waits for a late middle frame ${timedOut ? 'until the deadline' : 'and plays it'}`, async () => {
    const held = [];
    const harness = createHarness({
      tileResponder: (_url, { index }) => index === 2 || index === 3 ? new Promise(resolve => held.push(resolve)) : true,
    });
    const card = new harness.Card();
    card.setConfig(issueConfig({ frame_count: 3, startup_playback: 'once' }));
    card.hass = issueHass();
    setConnected(card, true);
    await flushUntil(() => held.length === 2);
    await drainMicrotasks();
    assert.equal(card._animationTimer, null);
    assert.equal(card._committedSource, null, 'the oldest and newest frames alone cannot start the sequence');
    if (timedOut) harness.scheduler.runNextTimeout(20_000);
    else held.forEach(resolve => resolve(true));
    await flushUntil(() => card._animationTimer !== null);
    const played = [card._currentFrame];
    while (played.length < 4 && card._animationTimer) {
      runAnimationStep(harness);
      played.push(card._currentFrame);
    }
    assert.deepEqual(played, timedOut ? [0, 2] : [0, 1, 2]);
    assert.equal(card._playing, false);
    setConnected(card, false);
  });
}

test('offscreen cards suspend playback across refresh and page visibility changes', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig());
  const visibility = visible => harness.observerState.intersection[0].callback([{ isIntersecting: visible }]);
  visibility(false);
  await card._refreshData();
  setPageVisibility(harness, 'hidden');
  setPageVisibility(harness, 'visible');
  assert.equal(card._animationTimer, null);
  visibility(true);
  assert.ok(card._animationTimer);
  card.shadowRoot.getElementById('play-btn').click();
  visibility(false);
  visibility(true);
  assert.equal(card._animationTimer, null);
  setConnected(card, false);
});

test('a hidden page cancels the companion loading retry and checks again on return', async () => {
  const harness = createHarness();
  const api = createStationApi();
  api.status = 'loading';
  api.frames = [];
  const card = await initializeStationCard(harness, api, stationConfig());
  assert.ok(card._stationRetryTimer);
  const requests = api.manifestRequests;
  setPageVisibility(harness, 'hidden');
  card._scheduleStationRetry(10_000);
  assert.equal(card._stationRetryTimer, null);
  assert.equal(api.manifestRequests, requests);
  setPageVisibility(harness, 'visible');
  await flushUntil(() => api.manifestRequests > requests && card._stationRetryTimer !== null);
  setConnected(card, false);
});

test('only visible basemap tile errors contribute to the warning, with recovery on load and pan', async () => {
  const harness = createHarness();
  const card = await initializeCard(harness, issueConfig());
  const base = card._map.layers[0];
  const error = harness.document.createElement('img');
  const loaded = harness.document.createElement('img');
  const view = x => {
    base._tileZoom = 7;
    base._fakeRange = { min: { x, y: 76 }, max: { x, y: 76 } };
    card._map.fire('moveend');
  };
  base._tiles = { '117:76:7': { current: true, el: error }, '118:76:7': { current: true, el: loaded } };
  view(117);
  base.fire('tileerror', { tile: error });
  base.fire('tileload', { tile: loaded });
  await drainMicrotasks();
  assert.equal(radarStatus(card).textContent, 'Background map unavailable');
  assert.equal(radarStatus(card).parentNode.getAttribute('role'), 'status');
  assert.ok(card._animationTimer);
  const badge = radarStatus(card);
  let writes = 0;
  const message = badge.textContent;
  Object.defineProperty(badge, 'textContent', { get: () => message, set: () => writes++ });
  runAnimationStep(harness);
  assert.equal(writes, 0, 'identical live status is not announced again');
  view(118);
  await drainMicrotasks();
  assert.equal(radarStatus(card), null);
  view(117);
  await drainMicrotasks();
  assert.equal(radarStatus(card).textContent, message);
  base.fire('tileload', { tile: error });
  await drainMicrotasks();
  assert.equal(radarStatus(card), null);
  setConnected(card, false);
});

function choosePlaybackRange(card, range) {
  const select = card.shadowRoot.querySelector('.station-range-switch');
  select.value = String(range);
  select.dispatchEvent({ type: 'change' });
  return card._stationRefreshInFlight;
}

test('the Classic playback range switch offers only this radar’s products and keeps the saved default', async () => {
  const harness = createHarness();
  const api = createStationApi();
  const config = stationConfig({ station_product: 'IDR073', startup_playback: 'paused' });
  const card = await initializeStationCard(harness, api, config);
  const select = card.shadowRoot.querySelector('.station-range-switch');
  assert.deepEqual(select.children.map(o => o.textContent), ['128 km', '256 km', '512 km']);
  assert.equal(select.value, '128');
  assert.deepEqual(api.manifestPaths, ['bom_radar_station/IDR073/manifest']);
  card._showFrame(2);
  await choosePlaybackRange(card, 256);
  assert.equal(card._stationScene.productId, 'IDR072');
  assert.equal(card._playing, false);
  assert.equal(card._currentFrame, api.frames.length - 1);
  assert.equal(card._config.station_product, 'IDR073');
  card.setConfig({ ...config });
  assert.equal(card._getStationProduct().id, 'IDR072', 'ordinary dashboard updates preserve the choice');
  setConnected(card, false);
  const reopened = await initializeStationCard(harness, api, config);
  assert.equal(reopened._stationScene.productId, 'IDR073');
  setConnected(reopened, false);
});

for (const stage of ['manifest', 'layers', 'frames']) {
  test(`a superseded range cancels its ${stage} and never changes the visible product`, async () => {
    const harness = createHarness();
    const api = createStationApi();
    const card = await initializeStationCard(harness, api, stationConfig());
    const select = card.shadowRoot.querySelector('.station-range-switch');
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    api.manifestGate = id => id === 'IDR042' && stage === 'manifest' ? gate : null;
    api.imageGate = path => path.includes(`IDR042/${stage}/`) ? gate : null;
    const pending = choosePlaybackRange(card, 256);
    const signals = () => [...api.signals].filter(([path]) => path.includes(`IDR042/${stage}`)).map(([,s]) => s);
    await flushLong(() => signals().length > 0);
    assert.match(select.getAttribute('aria-label'), /Classic radar range · Newcastle · 128 km/);
    assert.match(card._stationScene.root.getAttribute('aria-label'), /128 km/);
    assert.match(card.shadowRoot.querySelector('.layer-badge').innerHTML, /128 km/);
    runAnimationStep(harness);
    const frame = card._currentFrame;
    await choosePlaybackRange(card, 64);
    assert.ok(signals().every(s => s.aborted), 'abandoned requests were aborted');
    release();
    await pending;
    assert.equal(card._stationScene.productId, 'IDR044');
    assert.equal(card.shadowRoot.querySelectorAll('.station-scene').length, 1);
    assert.match(select.getAttribute('aria-label'), /Classic radar range · Newcastle · 64 km/);
    assert.equal(card._playing, true);
    assert.equal(card._currentFrame, frame);
    assert.equal(card._config.station_product, 'IDR043');
    setConnected(card, false);
  });
}

test('a new range keeps the old picture while loading, labels its fallback and switches back', async () => {
  const harness = createHarness();
  const api = createStationApi();
  const card = await initializeStationCard(harness, api, stationConfig());
  const select = card.shadowRoot.querySelector('.station-range-switch');
  api.manifestOverrides.IDR042 = {status: 'loading'};
  await choosePlaybackRange(card, 256);
  assert.equal(card._committedSource, 'station');
  assert.equal(card._stationScene.productId, 'IDR043');
  api.manifestOverrides.IDR042.status = 'unavailable';
  await card._refreshStation();
  assert.equal(card._committedSource, 'mosaic');
  assert.match(radarStatus(card).textContent, /Newcastle · 256 km/);
  assert.match(select.getAttribute('aria-label'), /National map/);
  await choosePlaybackRange(card, 128);
  assert.equal(card._committedSource, 'station');
  assert.match(select.getAttribute('aria-label'), /Classic radar range · Newcastle · 128 km/);
  setConnected(card, false);
});

test('the Classic editor can hide the playback range switch without changing the saved product', async () => {
  const harness = createHarness();
  const editor = new harness.Editor();
  let saved;
  editor.addEventListener('config-changed', ({ detail }) => { saved = detail.config; });
  editor.setConfig(stationConfig());
  const toggle = editor.shadowRoot.getElementById('show_range_switch');
  assert.equal(toggle.checked, true);
  toggle.checked = false;
  toggle.dispatchEvent({type:'change'});
  assert.equal(saved.show_range_switch, false);
  assert.equal(saved.station_product, 'IDR043');
  const card = await initializeStationCard(harness, createStationApi(), saved);
  assert.equal(card.shadowRoot.querySelector('.station-range-switch'), null);
  assert.equal(card._committedSource, 'station');
  editor.setConfig(issueConfig());
  assert.equal(editor.shadowRoot.getElementById('show_range_switch'), null);
  setConnected(card, false);
});

test('returning to the displayed range supersedes a fallback mosaic still loading', async () => {
  const tiles = [];
  const harness = createHarness({ tileResponder: () => new Promise(resolve => tiles.push(resolve)) });
  const api = createStationApi();
  const card = await initializeStationCard(harness, api, stationConfig());
  api.manifestOverrides.IDR042 = { status: 'unavailable' };
  const fallback = choosePlaybackRange(card, 256);
  await flushLong(() => tiles.length > 0);
  await choosePlaybackRange(card, 128);
  tiles.forEach(resolve => resolve(true));
  await fallback;
  assert.equal(card._committedSource, 'station');
  assert.equal(card._stationScene.productId, 'IDR043');
  assert.equal(card._getRadarStatus(), 'ready');
  assert.equal(card._pendingRadarBatches.size, 0);
  setConnected(card, false);
});

test('national markers follow changed hass states in place and activate more-info without moving the map', async () => {
  const harness = createHarness();
  const card = new harness.Card();
  const person = {
    state: 'home', attributes: { latitude: -33, longitude: 151, friendly_name: 'Alex Taylor' },
    last_updated: new Date(Date.now() - 305000).toISOString(),
  };
  const id = 'person.alex';
  const device = 'device_tracker.car';
  card.setConfig(issueConfig({ entities: [id, device], show_marker: true }));
  card.hass = issueHass({ [id]: person });
  setConnected(card, true);
  await flushUntil(() => card._controlsReady);
  const layer = card._entityMarkers.group;
  const marker = layer.layers[0];
  const button = marker.options.icon.html;
  assert.equal(button.localName, 'button');
  assert.equal(button.getAttribute('aria-label'), 'Alex Taylor · Updated 5 min ago');
  assert.equal(button.firstChild.textContent, 'AT');
  let tapped;
  card.addEventListener('hass-more-info', e => { tapped = e; });
  button.click();
  assert.equal(tapped.detail.entityId, id);
  assert.equal(tapped.composed && tapped.bubbles, true);
  const map = card._map;
  for (const method of ['panTo', 'fitBounds', 'setView']) map[method] = () => assert.fail(method);
  const car = { state: 'away', attributes: { latitude: 0, longitude: 0 } };
  card.hass = issueHass({ [id]: person, [device]: car });
  assert.equal(layer.layers.length, 2);
  const unchangedCar = layer.layers[1];
  unchangedCar.setLatLng = () => assert.fail('repositioned unrelated tracker');
  const moved = { ...person, attributes: { ...person.attributes, latitude: -34 } };
  card.hass = issueHass({ [id]: moved, [device]: car });
  assert.equal(layer.layers[0], marker);
  assert.deepEqual(Array.from(marker.latlng), [-34, 151]);
  assert.equal(card._map, map);
  for (const hidden of [{ ...person, state: 'unavailable' }, { ...person, attributes: {} },
    { ...person, attributes: { latitude: '', longitude: 151 } },
    { ...person, attributes: { latitude: 97, longitude: 151 } }, undefined]) {
    card.hass = issueHass({ [id]: hidden, [device]: car });
    assert.deepEqual(layer.layers, [unchangedCar]);
    card.hass = issueHass({ [id]: moved, [device]: car });
    assert.equal(layer.layers.length, 2);
  }
  assert.equal(harness.consoleMessages.warn.filter(args => args[0].includes('entries in entities')).length, 1);
  setConnected(card, false);
  assert.equal(card._entityMarkers, null);
});

test('map entities editor round-trips overrides and removes an empty list', () => {
  const editor = new (createHarness().Editor)();
  const override = { entity: 'person.alex', name: 'Al', color: '#136' };
  editor.setConfig(issueConfig({ entities: [override, 'person.kim'] }));
  let saved;
  editor.addEventListener('config-changed', event => { saved = event.detail.config; });
  const edit = value => {
    const input = editor.shadowRoot.getElementById('marker-entities');
    input.value = value;
    input.dispatchEvent({ type: 'change', target: input });
  };
  edit('device_tracker.car, person.alex');
  assert.deepEqual(JSON.parse(JSON.stringify(saved.entities)), ['device_tracker.car', override]);
  assert.equal(editor.shadowRoot.getElementById('marker-entities').value, 'device_tracker.car, person.alex');
  edit('');
  assert.ok(!('entities' in saved));
});

test('entity markers leave the national fallback when classic imagery returns', async () => {
  const site = createClassicSite({ reachable: false });
  const api = withoutIntegration();
  const id = 'zone.work';
  const card = new site.harness.Card();
  card.setConfig(stationConfig({ entities: [id] }));
  card.hass = api.decorate(issueHass({ [id]: { state: '0', attributes: { latitude: -33, longitude: 151 } } }));
  setConnected(card, true);
  await flushLong(() => card._committedSource === 'mosaic' && isStarted(card));
  const group = card._entityMarkers.group;
  assert.equal(group.layers.length, 1);
  site.reachable = true;
  setClockOffset(site.harness, 2 * 60_000);
  await runStationPoll(site.harness);
  await flushLong(() => card._committedSource === 'station');
  assert.equal(card._entityMarkers, null);
  assert.ok(!card._map.hasLayer(group));
  setConnected(card, false);
});

for (const tag of ['ha-entities-picker', 'ha-entity-picker']) {
  test(`editor uses ${tag} when registered and retains names and colours on save`, () => {
    const h = createHarness();
    h.customElements.define(tag, class {});
    const editor = new h.Editor();
    const hass = issueHass();
    editor.hass = hass;
    const device = { entity: 'device_tracker.car', name: 'Car', color: '#bac' };
    editor.setConfig(issueConfig({ entities: [device] }));
    const multi = tag === 'ha-entities-picker';
    const picker = editor.shadowRoot.getElementById(multi ? 'marker-entities' : 'marker-entity-1');
    assert.equal(picker.hass, hass);
    for (const [entity_id, attributes, expected] of [
      ['person.a', {}, true], ['sensor.gps', { latitude: 0, longitude: 0 }, true], ['sensor.no_location', {}, false],
    ]) assert.equal(picker.entityFilter({ entity_id, attributes }), expected);
    let config;
    editor.addEventListener('config-changed', e => { config = e.detail.config; });
    picker.dispatchEvent({ type: 'value-changed', stopPropagation() {}, detail: { value: multi ? [device.entity, 'person.a'] : 'person.a' } });
    assert.deepEqual(JSON.parse(JSON.stringify(config.entities)), [device, 'person.a']);
  });
}

test('entity pictures stay on the HA origin and a failed or obsolete picture falls back to initials', async () => {
  const h = createHarness();
  h.window.location = new URL('https://ha.example/dashboard/radar');
  const calls = [];
  h.sandbox.AbortController = AbortController;
  h.sandbox.fetch = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, blob: async () => new Blob(['avatar']) };
  };
  const card = new h.Card();
  const update = entity_picture => { card.hass = issueHass({ 'person.a': { state: 'home',
    attributes: { latitude: 1, longitude: 1, friendly_name: 'A Lee', entity_picture },
  } }); };
  card.setConfig(issueConfig({ entities: ['person.a'] }));
  update('//outside.example/picture.jpg');
  setConnected(card, true);
  await flushUntil(() => card._controlsReady);
  assert.equal(calls.length, 0);
  const button = card._entityMarkers.group.layers[0].options.icon.html;
  update('/api/image/a');
  await flushUntil(() => button.children.length === 2);
  assert.equal(calls[0].url, 'https://ha.example/api/image/a');
  assert.equal(calls[0].options.referrerPolicy, 'no-referrer');
  assert.equal(calls[0].options.mode, 'same-origin');
  assert.equal(button.children[1].referrerPolicy, 'no-referrer');
  button.children[1].onerror();
  assert.equal(button.children.length, 1);
  assert.equal(button.firstChild.textContent, 'AL');
  assert.equal(h.document.objectUrls.size, 0);
  update('/api/image/new');
  update('https://outside.example/image');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(button.children.length, 1);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].options.signal.aborted);
  setConnected(card, false);
});

test('a new range keeps the scrubber under a held pointer until the drag ends', async () => {
  const harness = createHarness();
  const api = createStationApi();
  const card = await initializeStationCard(harness, api, stationConfig({ show_scrubber: true }));
  const slider = timeline(card);
  scrubToFrame(card, 2);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  api.imageGate = path => path.includes('IDR042/frames/') && !path.includes(api.frames.at(-1).id) ? gate : null;
  await choosePlaybackRange(card, 256);
  assert.equal(card._currentFrame, 8, 'only the newest replacement has decoded');
  release();
  await flushLong(() => card._getFrameStates().every(state => state === 'ready'));
  await drainMicrotasks();
  assert.equal(card._currentFrame, 2);
  assert.equal(card._playing, false);
  slider.dispatchEvent({ type: 'lostpointercapture', pointerId: 1 });
  await choosePlaybackRange(card, 128);
  assert.equal(card._currentFrame, 8, 'a normal paused range change opens at the latest frame');
  setConnected(card, false);
});

test('startup failure retries wait while the page is hidden and recover when shown', async () => {
  const harness = createHarness({ tileLayerThrows: true });
  const card = new harness.Card();
  card.setConfig(issueConfig());
  setConnected(card, true);
  card.hass = issueHass();
  await flushUntil(() => harness.consoleMessages.error.length === 1);
  card.hass = issueHass();
  await flushUntil(() => harness.consoleMessages.error.length === 2);
  setPageVisibility(harness, 'hidden');
  assert.equal(card._initRetryTimer, null);
  card.hass = issueHass();
  await drainMicrotasks();
  assert.equal(harness.leafletState.maps.length, 2);
  harness.leafletState.tileLayerThrows = false;
  setPageVisibility(harness, 'visible');
  await flushUntil(() => card._controlsReady);
  assert.equal(harness.leafletState.maps.length, 3);
  setConnected(card, false);
});
