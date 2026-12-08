import { formatNumber } from './time-format.js';

import { TILE_FAILED } from './image-retry.js';

// A frame is usable only when every weather tile Leaflet currently needs for
// the visible view has loaded (or lies outside the product grid). One failed
// visible tile makes the frame unusable for that view: its transparent
// placeholder would otherwise read as clear weather.
export const FRAME_PENDING = 'pending';
export const FRAME_READY = 'ready';
export const FRAME_FAILED = 'failed';

export const DEFAULT_FRAME_READY_TIMEOUT_MS = 20_000;

/**
 * GridLayer override for tile images drawn offset from their grid slot, as BOM
 * tiles are: BOM's tile grid sits a fraction of a tile from Leaflet's, so each
 * tile is shifted by `getShift(tileZoom)` pixels ({ x, y }, or null for none).
 * Leaflet chooses tiles from the view's pixel bounds; moving those bounds back
 * by the same shift makes it request, and `getVisibleTileKeys` count, exactly
 * the tiles whose images cover the view. Without it a strip at one edge of the
 * view has no tile and a tile drawn wholly offscreen counts as visible.
 */
export function createShiftedTileBounds(L, getShift) {
  return {
    _getTiledPixelBounds(center) {
      const bounds = L.TileLayer.prototype._getTiledPixelBounds.call(this, center);
      const shift = getShift(this._tileZoom);
      if (!shift) return bounds;
      const offset = L.point(shift.x, shift.y);
      return L.bounds(bounds.min.subtract(offset), bounds.max.subtract(offset));
    },
  };
}

/**
 * Keys of the tiles a Leaflet grid layer needs to cover the visible map, or
 * null when the layer has no tile level for the view.
 *
 * Relies on GridLayer internals of the pinned Leaflet 1.9.4 and mirrors its
 * `_update`: the same pixel bounds, tile range and validity check, centred
 * where a zoom animation is heading. Leaflet's `current` flag is not enough
 * on its own: it also stays set for tiles kept within `keepBuffer` of the view
 * after a pan.
 */
export function getVisibleTileKeys(layer) {
  const map = layer?._map;
  if (!map || layer._tileZoom === undefined) return null;
  const center = map._animatingZoom ? map._animateToCenter : map.getCenter();
  const range = layer._pxBoundsToTileRange(layer._getTiledPixelBounds(center));
  const keys = [];
  for (let y = range.min.y; y <= range.max.y; y += 1) {
    for (let x = range.min.x; x <= range.max.x; x += 1) {
      const coords = { x, y, z: layer._tileZoom };
      if (layer._isValidTile(coords)) keys.push(layer._tileCoordsToKey(coords));
    }
  }
  return keys;
}

/**
 * Summarise Leaflet's tile cache (`GridLayer._tiles`) for the visible tiles.
 * A visible tile that Leaflet has not created yet, or that is not current for
 * the view, is still loading. Tiles outside the visible keys cannot affect the
 * result, however they ended.
 */
export function getFrameStateFromTiles(tiles, visibleKeys, getOutcome) {
  if (!visibleKeys?.length) return FRAME_PENDING;
  let pending = false;
  for (const key of visibleKeys) {
    const tile = tiles?.[key];
    if (!tile?.current) {
      pending = true;
      continue;
    }
    const outcome = getOutcome(tile.el);
    if (outcome === TILE_FAILED) return FRAME_FAILED;
    if (!outcome) pending = true;
  }
  return pending ? FRAME_PENDING : FRAME_READY;
}

/** Nearest usable frame, preferring the earlier neighbour on ties. */
export function findNearestReadyFrame(states, index) {
  if (states[index] === FRAME_READY) return index;
  for (let distance = 1; distance < states.length; distance += 1) {
    if (states[index - distance] === FRAME_READY) return index - distance;
    if (states[index + distance] === FRAME_READY) return index + distance;
  }
  return -1;
}

/**
 * Decide whether a prepared frame set can be committed.
 * Returns the frame to display, -1 when nothing in the set is usable, or null
 * while the decision still depends on frames that are loading. With
 * `waitForAll`, the decision waits until every frame has loaded or failed
 * (or the wait times out), so a sequence can be shown complete.
 */
export function chooseCommitFrame(states, preferredIndex, { timedOut = false, waitForAll = false } = {}) {
  if (!states.length) return -1;
  const settled = states.every((state) => state !== FRAME_PENDING);
  if (waitForAll && !settled && !timedOut) return null;
  if (states[preferredIndex] === FRAME_READY) return preferredIndex;
  if (!settled && !timedOut) return null;
  return findNearestReadyFrame(states, preferredIndex);
}

/** Next usable frame after `current`, or -1 when there is none to move to. */
export function findNextPlayableFrame(states, current, { wrap = true } = {}) {
  const count = states.length;
  for (let step = 1; step < count; step += 1) {
    const index = current + step;
    if (index >= count && !wrap) return -1;
    if (states[index % count] === FRAME_READY) return index % count;
  }
  return -1;
}

export function hasPlayableFrameAfter(states, current) {
  return states.slice(current + 1).some((state) => state !== FRAME_FAILED);
}

/**
 * Wait for a prepared frame set to become usable for the current view.
 * `evaluate()` is called whenever a tile in the set changes; the timeout bounds
 * how long a slow or partial set can hold up a decision.
 */
export function createFrameCommitWaiter({
  preferredIndex,
  getStates,
  waitForAll = false,
  timeoutMs = DEFAULT_FRAME_READY_TIMEOUT_MS,
  schedule = setTimeout,
  cancelSchedule = clearTimeout,
}) {
  let resolvePromise;
  let settled = false;
  let timedOut = false;
  let timer = null;
  const promise = new Promise((resolve) => { resolvePromise = resolve; });

  const finish = (result) => {
    if (settled) return;
    settled = true;
    if (timer !== null) cancelSchedule(timer);
    timer = null;
    resolvePromise(result);
  };
  const evaluate = () => {
    if (settled) return;
    const index = chooseCommitFrame(getStates(), preferredIndex, { timedOut, waitForAll });
    if (index === null) return;
    finish(index >= 0 ? { status: 'ready', index } : { status: 'unavailable' });
  };
  timer = schedule(() => {
    timer = null;
    timedOut = true;
    evaluate();
  }, timeoutMs);

  return {
    promise,
    evaluate,
    cancel: () => finish({ status: 'cancelled' }),
    get settled() { return settled; },
  };
}

export function formatDataAge(ageMs, locale) {
  const minutes = Math.max(0, Math.floor((Number.isFinite(ageMs) ? ageMs : 0) / 60_000));
  if (minutes < 60) return `${formatNumber(minutes, locale)} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${formatNumber(hours, locale)} h`;
  return `${formatNumber(Math.floor(hours / 24), locale)} days`;
}
