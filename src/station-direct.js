/**
 * Classic radar straight from BOM's classic radar pages.
 *
 * BOM serves each station product's frames and overlays as plain images, the
 * same files its FTP feed carries. A browser can display them but cannot read
 * BOM's list of frames, so this module works out which frames exist: frames
 * are issued every five minutes on a fixed minute pattern, and a frame that
 * exists loads while one that does not fails.
 *
 * Requests are kept few. A frame is checked once and remembered, a missing
 * one is retried a couple of times at most, and searching for a station that
 * is not publishing backs off. The checks load the real frame images, which
 * the browser caches, so showing a frame afterwards costs no second request.
 *
 * BOM's pages hold 45 minutes of frames. Frames found earlier are remembered
 * for up to two hours, and the browser still has their images, so the loop
 * grows for as long as the dashboard stays open.
 */

import { throwIfAborted } from './abort.js';
import { sharedStationRequest } from './shared-station-request.js';
import { STATION_IMAGE_LAYERS_ABOVE, STATION_IMAGE_LAYERS_BELOW } from './station-products.js';

export const DIRECT_STATION_BASE_URL = 'https://reg.bom.gov.au';
// BOM's pages keep the newest 45 minutes of frames (its FTP feed keeps more).
export const DIRECT_STATION_MAX_FRAMES = 9;
// Frames already found are kept this long: two hours of five-minute frames.
export const DIRECT_STATION_KEPT_FRAMES = 24;

const MINUTE_MS = 60_000;
const FRAME_STEP_MS = 5 * MINUTE_MS;
const WINDOW_MS = (DIRECT_STATION_MAX_FRAMES - 1) * FRAME_STEP_MS;
const KEPT_MS = (DIRECT_STATION_KEPT_FRAMES - 1) * FRAME_STEP_MS;
// A break longer than this ends the loop: older frames belong to an earlier
// session (or an outage) and playing across the break would mislead.
const MAX_GAP_MS = 2 * FRAME_STEP_MS;
// A frame appears on BOM's pages up to about a minute after its issue time.
const PUBLICATION_LAG_MS = 45_000;
// Minute-of-hour patterns (minute % 5) nearly every station product uses.
const COMMON_PHASES = [4, 1];
// How far back to look for a first frame when nothing is known yet.
const SEARCH_BACK_MINUTES = 14;
// A slot that has no frame yet is tried again after these waits, then left.
const MISSING_RETRY_MS = [MINUTE_MS, 2 * MINUTE_MS];
// A failed search for any frame waits this long before the next one.
const SEARCH_BACKOFF_MS = [MINUTE_MS, 2 * MINUTE_MS, 5 * MINUTE_MS, 10 * MINUTE_MS, 15 * MINUTE_MS];
// Every search tries the likely minutes; one in this many also tries the rest.
const FULL_SEARCH_EVERY = 4;
const PROBE_TIMEOUT_MS = 8000;
const PROBE_CONCURRENCY = 4;

const pad = (value) => String(value).padStart(2, '0');

/** BOM's frame identifier (UTC YYYYMMDDHHMM) for a time in milliseconds. */
export function getDirectFrameId(timeMs) {
  const time = new Date(timeMs);
  return `${time.getUTCFullYear()}${pad(time.getUTCMonth() + 1)}${pad(time.getUTCDate())}` +
    `${pad(time.getUTCHours())}${pad(time.getUTCMinutes())}`;
}

export function getDirectFrameUrl(productId, frameId) {
  return `${DIRECT_STATION_BASE_URL}/radar/${productId}.T.${frameId}.png`;
}

export function getDirectLayerUrl(productId, layer) {
  return `${DIRECT_STATION_BASE_URL}/products/radar_transparencies/${productId}.${layer}.png`;
}

/** Overlays are reloaded once a day, as BOM rarely changes them. */
export function getDirectLayersVersion(now = Date.now()) {
  return `direct-${getDirectFrameId(now).slice(0, 8)}`;
}

function prepareImage(image) {
  // The dashboard's address is nobody else's business.
  image.referrerPolicy = 'no-referrer';
  return image;
}

/** Whether an image exists at `url`, by loading it. */
export function probeDirectImage(url, { createImage = () => new Image(), timeoutMs = PROBE_TIMEOUT_MS, signal } = {}) {
  throwIfAborted(signal);
  return new Promise((resolve) => {
    let image;
    try {
      image = prepareImage(createImage());
    } catch {
      resolve(false);
      return;
    }
    let settled = false;
    const finish = (found) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      signal?.removeEventListener('abort', abort);
      resolve(found);
    };
    const abort = () => {
      finish(false);
      image.removeAttribute('src');
    };
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => finish(false), timeoutMs);
    image.onload = () => finish(image.naturalWidth > 0 && image.naturalHeight > 0);
    image.onerror = () => finish(false);
    image.src = url;
  });
}

/**
 * Load a classic radar image into an <img> element and resolve with its
 * natural size once it has loaded within the expected bounds: exactly `size`
 * square, or for overlays between `minSize` and `size`.
 */
export function loadDirectStationImage(url, image, size, minSize = size, timeoutMs = 15_000) {
  let timer = null;
  let cancel = null;
  const release = () => {
    clearTimeout(timer);
    cancel = null;
    image.onload = null;
    image.onerror = null;
  };
  const ready = new Promise((resolve, reject) => {
    cancel = () => {
      release();
      image.removeAttribute('src');
      reject(new Error('Station image released'));
    };
    timer = setTimeout(() => {
      release();
      reject(new Error(`Classic radar image did not load within ${Math.round(timeoutMs / 1000)} s`));
    }, timeoutMs);
    image.onload = async () => {
      try {
        if (image.decode) await image.decode();
      } catch (error) {
        release();
        reject(error);
        return;
      }
      release();
      const width = image.naturalWidth;
      const height = image.naturalHeight;
      if (width < minSize || width > size || height < minSize || height > size) {
        reject(new Error(`Classic radar image is ${width}x${height}`));
        return;
      }
      resolve({ width, height });
    };
    image.onerror = () => {
      release();
      reject(new Error('Classic radar image failed to load'));
    };
    prepareImage(image).src = url;
  });
  return { ready, dispose: () => cancel?.() };
}

async function runLimited(tasks, limit) {
  const queue = [...tasks];
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) await queue.shift()();
  }));
}

/**
 * Tracks which frames each product has on BOM's pages.
 * `find(productId)` resolves to the issue times (ms, ascending) of the frames
 * known to exist in the newest 45 minutes; an empty list means none is known.
 */
export function createDirectFrameFinder({
  probe = probeDirectImage,
  now = () => Date.now(),
} = {}) {
  const products = new Map();

  function getState(productId) {
    let state = products.get(productId);
    if (!state) {
      // slots: issue time -> { found, tries, at }; phase: the product's minute % 5 once seen
      state = { slots: new Map(), phase: null, searchFailures: 0, searchAfter: 0, running: null };
      products.set(productId, state);
    }
    return state;
  }

  async function check(productId, state, timeMs, signal) {
    throwIfAborted(signal);
    const slot = state.slots.get(timeMs) ?? { found: false, tries: 0, at: 0 };
    if (slot.found) return true;
    const wait = MISSING_RETRY_MS[slot.tries - 1];
    if (slot.tries > 0 && (wait === undefined || now() - slot.at < wait)) return false;
    const found = await probe(getDirectFrameUrl(productId, getDirectFrameId(timeMs)), { signal });
    throwIfAborted(signal);
    slot.tries += 1;
    slot.at = now();
    slot.found = found;
    state.slots.set(timeMs, slot);
    return slot.found;
  }

  const phaseOf = (time) => new Date(time).getUTCMinutes() % 5;

  const newestFound = (state) => Math.max(-Infinity, ...[...state.slots].filter(([, slot]) => slot.found).map(([time]) => time));

  // With no frame known, look back over the last few minutes for one. The
  // minutes this product (or most products) publishes on are tried first; the
  // remaining minutes are tried on the first search and occasionally after.
  async function search(productId, state, signal) {
    if (now() < state.searchAfter) return;
    const latest = Math.floor((now() - PUBLICATION_LAG_MS) / MINUTE_MS) * MINUTE_MS;
    const minutes = Array.from({ length: SEARCH_BACK_MINUTES + 1 }, (_, back) => latest - back * MINUTE_MS);
    const likelyPhases = state.phase === null ? COMMON_PHASES : [state.phase];
    const isLikely = (time) => likelyPhases.includes(phaseOf(time));
    const candidates = minutes.filter(isLikely);
    if (state.searchFailures % FULL_SEARCH_EVERY === 0) candidates.push(...minutes.filter((time) => !isLikely(time)));
    for (const time of candidates) {
      const found = await probe(getDirectFrameUrl(productId, getDirectFrameId(time)), { signal });
      throwIfAborted(signal);
      if (found) {
        state.slots.set(time, { found: true, tries: 1, at: now() });
        state.phase = phaseOf(time);
        state.searchFailures = 0;
        state.searchAfter = 0;
        return;
      }
    }
    state.searchAfter = now() + SEARCH_BACKOFF_MS[Math.min(state.searchFailures, SEARCH_BACKOFF_MS.length - 1)];
    state.searchFailures += 1;
  }

  async function update(productId, state, signal) {
    const cutoff = now() - KEPT_MS - FRAME_STEP_MS - PUBLICATION_LAG_MS;
    for (const time of [...state.slots.keys()]) if (time < cutoff) state.slots.delete(time);

    if (newestFound(state) === -Infinity) await search(productId, state, signal);
    let newest = newestFound(state);
    if (newest === -Infinity) return [];

    // Newer frames, latest first: a station that skipped a scan still moves on.
    const due = [];
    for (let time = newest + FRAME_STEP_MS; time + PUBLICATION_LAG_MS <= now(); time += FRAME_STEP_MS) due.unshift(time);
    for (const time of due.slice(0, 3)) {
      if (await check(productId, state, time, signal)) break;
    }
    newest = newestFound(state);

    // Older frames in the same loop, each checked once.
    const older = [];
    for (let time = newest - FRAME_STEP_MS; time >= newest - WINDOW_MS; time -= FRAME_STEP_MS) {
      if (!state.slots.get(time)?.found) older.push(() => check(productId, state, time, signal));
    }
    await runLimited(older, PROBE_CONCURRENCY);

    // The loop is the unbroken run of found frames ending at the newest.
    const found = [...state.slots]
      .filter(([time, slot]) => slot.found && time >= newest - KEPT_MS)
      .map(([time]) => time)
      .sort((a, b) => b - a);
    const loop = [];
    for (const time of found) {
      if (loop.length && loop.at(-1) - time > MAX_GAP_MS) break;
      loop.push(time);
    }
    return loop.reverse();
  }

  return {
    find(productId, signal) {
      throwIfAborted(signal);
      const state = getState(productId);
      // Cards showing the same product share one lookup.
      if (!state.running || state.running.signal.aborted) {
        const lookup = sharedStationRequest(controller => update(productId, state, controller.signal));
        state.running = lookup;
        const finish = () => { if (state.running === lookup) state.running = null; };
        lookup.promise.then(finish, finish);
      }
      return state.running.subscribe(signal);
    },
    // A remembered frame whose image no longer loads leaves the loop for good.
    forget(productId, timeMs) {
      getState(productId).slots.set(timeMs, { found: false, tries: MISSING_RETRY_MS.length + 1, at: now() });
    },
  };
}

let sharedFinder = null;

/**
 * Describe a product's classic radar frames in the shape the card uses for
 * station imagery. `status` is 'unavailable' when no frame could be found.
 */
export async function getDirectStationManifest(product, { finder, signal, now = () => Date.now() } = {}) {
  sharedFinder ??= createDirectFrameFinder();
  const times = await (finder ?? sharedFinder).find(product.id, signal);
  return {
    source: 'direct',
    status: times.length ? 'ok' : 'unavailable',
    hasLayers: true,
    layersVersion: getDirectLayersVersion(now()),
    frames: times.map((time) => ({
      id: getDirectFrameId(time),
      time: new Date(time).toISOString().replace('.000Z', 'Z'),
    })),
  };
}

/**
 * Report a classic radar frame that failed to load. One that BOM's pages no
 * longer hold was being shown from the browser's copy, which is gone: it is
 * dropped from the loop. A newer frame is left to be requested again.
 */
export function reportDirectFrameFailure(productId, frameTimeIso, { finder, now = () => Date.now() } = {}) {
  const time = Date.parse(frameTimeIso);
  if (!Number.isFinite(time) || now() - time <= WINDOW_MS + FRAME_STEP_MS) return false;
  (finder ?? sharedFinder)?.forget(productId, time);
  return true;
}

export function clearDirectStationFrames() {
  sharedFinder = null;
}

export const DIRECT_STATION_LAYERS = Object.freeze([...STATION_IMAGE_LAYERS_BELOW, ...STATION_IMAGE_LAYERS_ABOVE]);
