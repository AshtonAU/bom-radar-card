import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createDirectFrameFinder,
  reportDirectFrameFailure,
  getDirectFrameId,
  getDirectFrameUrl,
  getDirectLayerUrl,
  getDirectLayersVersion,
  getDirectStationManifest,
  loadDirectStationImage,
  probeDirectImage,
} from '../src/station-direct.js';

const MINUTE = 60_000;
const at = (iso) => Date.parse(iso);
const ids = (times) => times.map(getDirectFrameId);

// BOM's pages as a set of published frame IDs, with a request log.
function createSite(published = []) {
  const site = { frames: new Set(published), requests: [], now: 0 };
  site.probe = async (url) => {
    site.requests.push(url);
    const match = url.match(/^https:\/\/reg\.bom\.gov\.au\/radar\/(IDR\d+)\.T\.(\d{12})\.png$/);
    assert.ok(match, `unexpected request ${url}`);
    return site.frames.has(`${match[1]}.${match[2]}`);
  };
  site.publish = (product, start, count, stepMinutes = 5) => {
    for (let index = 0; index < count; index += 1) {
      site.frames.add(`${product}.${getDirectFrameId(at(start) + index * stepMinutes * MINUTE)}`);
    }
  };
  site.finder = () => createDirectFrameFinder({ probe: site.probe, now: () => site.now });
  return site;
}

test('builds the image addresses BOM serves for frames and overlays', () => {
  assert.equal(getDirectFrameId(at('2026-12-01T22:34:00Z')), '202612012234');
  assert.equal(getDirectFrameUrl('IDR043', '202612012234'), 'https://reg.bom.gov.au/radar/IDR043.T.202612012234.png');
  assert.equal(getDirectLayerUrl('IDR1063', 'range'),
    'https://reg.bom.gov.au/products/radar_transparencies/IDR1063.range.png');
  assert.equal(getDirectLayersVersion(at('2026-12-01T22:34:00Z')), 'direct-20261201');
  assert.notEqual(getDirectLayersVersion(at('2026-12-02T00:01:00Z')), getDirectLayersVersion(at('2026-12-01T23:59:00Z')));
});

test('finds the newest 45 minutes of frames with few requests and none repeated', async () => {
  const site = createSite();
  // Frames every five minutes on the :04/:09 pattern, newest 23:24.
  site.publish('IDR043', '2026-12-01T22:04:00Z', 17);
  site.now = at('2026-12-01T23:26:30Z');
  const finder = site.finder();

  const frames = await finder.find('IDR043');
  assert.deepEqual(ids(frames), [
    '202612012244', '202612012249', '202612012254', '202612012259', '202612012304',
    '202612012309', '202612012314', '202612012319', '202612012324',
  ], 'the newest nine frames, oldest first');
  // The newest frame is found on the first try, then the eight older frames.
  assert.equal(site.requests.length, 9);
  assert.equal(new Set(site.requests).size, site.requests.length);

  // Asking again before a new frame is due costs nothing.
  site.now += 60_000;
  assert.deepEqual(ids(await finder.find('IDR043')), ids(frames));
  assert.equal(site.requests.length, 9);

  // The next frame is picked up once it is published, with one request.
  site.publish('IDR043', '2026-12-01T23:29:00Z', 1);
  site.now = at('2026-12-01T23:30:10Z');
  const next = await finder.find('IDR043');
  assert.equal(ids(next).at(-1), '202612012329');
  assert.equal(next.length, 10, 'the frame BOM has dropped is still in the loop');
  assert.equal(ids(next)[0], '202612012244');
  assert.equal(site.requests.length, 10);
});

test('the loop grows to two hours while the card keeps watching, then stays there', async () => {
  const site = createSite();
  site.publish('IDR043', '2026-12-01T22:44:00Z', 9); // 22:44 to 23:24
  site.now = at('2026-12-01T23:26:00Z');
  const finder = site.finder();
  assert.equal((await finder.find('IDR043')).length, 9);

  // BOM issues a frame every five minutes and drops the oldest from its pages.
  let frames;
  for (let step = 1; step <= 30; step += 1) {
    const issued = at('2026-12-01T23:24:00Z') + step * 5 * MINUTE;
    site.frames.add(`IDR043.${getDirectFrameId(issued)}`);
    site.frames.delete(`IDR043.${getDirectFrameId(issued - 45 * MINUTE)}`);
    site.now = issued + 2 * MINUTE;
    frames = await finder.find('IDR043');
    assert.equal(frames.length, Math.min(24, 9 + step), `after ${step * 5} more minutes`);
  }
  assert.equal(frames.length, 24);
  assert.equal((frames.at(-1) - frames[0]) / MINUTE, 115, 'two hours of five-minute frames');
  assert.equal(site.requests.length, 9 + 30, 'one request for each frame ever shown');

  // A kept frame whose image is no longer available leaves the loop.
  const report = (time) => reportDirectFrameFailure('IDR043', new Date(time).toISOString(), { finder, now: () => site.now });
  assert.equal(report(frames[10]), true);
  let after = await finder.find('IDR043');
  assert.equal(after.length, 23);
  assert.ok(!after.includes(frames[10]));
  // Two in a row break the loop there: what came before is left out.
  assert.equal(report(frames[9]), true);
  after = await finder.find('IDR043');
  assert.equal(after[0], frames[11]);
  assert.equal(after.length, 13);
  // A recent frame that failed is not forgotten: BOM still has it.
  assert.equal(report(frames.at(-1)), false);
  assert.equal((await finder.find('IDR043')).length, 13);
});

test('frames from before a long break are not joined to the current loop', async () => {
  const site = createSite();
  site.publish('IDR043', '2026-12-01T22:44:00Z', 9); // to 23:24
  site.now = at('2026-12-01T23:26:00Z');
  const finder = site.finder();
  await finder.find('IDR043');
  // The dashboard is hidden for an hour; BOM's pages now hold 23:44 to 00:24.
  site.frames.clear();
  site.publish('IDR043', '2026-12-01T23:44:00Z', 9);
  site.now = at('2026-12-02T00:26:00Z');
  const frames = await finder.find('IDR043');
  assert.deepEqual([ids(frames)[0], ids(frames).at(-1)], ['202612012344', '202612020024']);
  assert.equal(frames.length, 9, 'the hour-old frames are left out rather than played across the gap');
});

test('finds stations on the other minute pattern and on uncommon ones', async () => {
  const site = createSite();
  site.publish('IDR023', '2026-12-01T22:31:00Z', 12); // minute % 5 == 1, newest 23:26
  site.publish('IDR999', '2026-12-01T22:32:00Z', 12); // an uncommon pattern, newest 23:27
  site.now = at('2026-12-01T23:28:00Z');
  const finder = site.finder();
  assert.equal(ids(await finder.find('IDR023')).at(-1), '202612012326');
  const before = site.requests.length;
  assert.equal(ids(await finder.find('IDR999')).at(-1), '202612012327');
  assert.ok(site.requests.length - before <= 15 + 8, 'an uncommon pattern is still found in one bounded search');
});

test('a frame that is late is retried a couple of times, not on every poll', async () => {
  const site = createSite();
  site.publish('IDR043', '2026-12-01T22:44:00Z', 9); // newest 23:24
  site.now = at('2026-12-01T23:26:00Z');
  const finder = site.finder();
  await finder.find('IDR043');
  const count = () => site.requests.filter((url) => url.endsWith('202612012329.png')).length;

  // 23:29 is due but BOM is slow: polled every 20 seconds for five minutes.
  for (site.now = at('2026-12-01T23:30:00Z'); site.now < at('2026-12-01T23:35:00Z'); site.now += 20_000) {
    await finder.find('IDR043');
  }
  assert.equal(count(), 3, 'one check, then retries after one and two minutes');

  // It turns up late: the next slot's check still finds the station moving on.
  site.publish('IDR043', '2026-12-01T23:29:00Z', 2);
  site.now = at('2026-12-01T23:35:00Z');
  const frames = await finder.find('IDR043');
  assert.equal(ids(frames).at(-1), '202612012334');
  assert.ok(!ids(frames).includes('202612012329'), 'the frame that was given up on is left out');
});

test('a station that skips a scan keeps its real frames and moves on', async () => {
  const site = createSite();
  site.publish('IDR043', '2026-12-01T22:44:00Z', 9); // to 23:24
  site.now = at('2026-12-01T23:26:00Z');
  const finder = site.finder();
  await finder.find('IDR043');
  // 23:29 is never issued; 23:34 is.
  site.publish('IDR043', '2026-12-01T23:34:00Z', 1);
  site.now = at('2026-12-01T23:35:30Z');
  const frames = await finder.find('IDR043');
  assert.equal(ids(frames).at(-1), '202612012334');
  assert.ok(!ids(frames).includes('202612012329'));
  assert.equal(frames.length, 10, 'the loop keeps every frame that exists, across the one skipped scan');
});

test('a station that is not publishing is searched for with growing gaps', async () => {
  const site = createSite();
  site.now = at('2026-12-01T23:26:00Z');
  const finder = site.finder();
  assert.deepEqual(await finder.find('IDR043'), []);
  const first = site.requests.length;
  assert.equal(first, 15, 'the first search tries every minute of the last quarter hour once');

  // Polled every minute for an hour.
  const searches = [];
  for (let minute = 1; minute <= 60; minute += 1) {
    site.now += MINUTE;
    const before = site.requests.length;
    assert.deepEqual(await finder.find('IDR043'), []);
    if (site.requests.length > before) searches.push([minute, site.requests.length - before]);
  }
  assert.deepEqual(searches.map(([minute]) => minute), [1, 3, 8, 18, 33, 48], 'waits of 1, 2, 5, 10 then 15 minutes');
  assert.ok(searches.every(([, requests]) => requests <= 15));
  assert.ok(site.requests.length - first <= 60, 'an hour offline costs at most about one request a minute');

  // When the station returns it is found at the next search.
  site.publish('IDR043', '2026-12-02T00:29:00Z', 2);
  site.now = at('2026-12-02T00:41:00Z');
  assert.equal(ids(await finder.find('IDR043')).at(-1), '202612020034');
});

test('cards asking at the same time share one lookup, and products are tracked separately', async () => {
  const site = createSite();
  site.publish('IDR043', '2026-12-01T22:44:00Z', 9);
  site.publish('IDR713', '2026-12-01T22:44:00Z', 9);
  site.now = at('2026-12-01T23:26:00Z');
  const finder = site.finder();
  const [a, b] = await Promise.all([finder.find('IDR043'), finder.find('IDR043')]);
  assert.equal(a, b);
  assert.equal(site.requests.length, 9);
  await finder.find('IDR713');
  assert.equal(site.requests.filter((url) => url.includes('IDR713')).length, 9);
});

test('the manifest lists found frames in the shape the card uses for station imagery', async () => {
  const site = createSite();
  site.publish('IDR043', '2026-12-01T23:14:00Z', 3);
  site.now = at('2026-12-01T23:26:00Z');
  const product = { id: 'IDR043' };
  const manifest = await getDirectStationManifest(product, { finder: site.finder(), now: () => site.now });
  assert.deepEqual(manifest, {
    source: 'direct',
    status: 'ok',
    hasLayers: true,
    layersVersion: 'direct-20261201',
    frames: [
      { id: '202612012314', time: '2026-12-01T23:14:00Z' },
      { id: '202612012319', time: '2026-12-01T23:19:00Z' },
      { id: '202612012324', time: '2026-12-01T23:24:00Z' },
    ],
  });
  const empty = await getDirectStationManifest({ id: 'IDR713' }, { finder: site.finder(), now: () => site.now });
  assert.equal(empty.status, 'unavailable');
  assert.deepEqual(empty.frames, []);
});

function fakeImage(outcome) {
  const image = { naturalWidth: 0, naturalHeight: 0, onload: null, onerror: null };
  Object.defineProperty(image, 'src', {
    set(value) {
      image.url = value;
      queueMicrotask(() => {
        if (outcome === 'hang') return;
        if (outcome === 'error') { image.onerror?.(); return; }
        [image.naturalWidth, image.naturalHeight] = outcome;
        image.onload?.();
      });
    },
  });
  return image;
}

test('probing reports whether an image exists and never sends the dashboard address', async (t) => {
  const found = fakeImage([512, 512]);
  assert.equal(await probeDirectImage('https://reg.bom.gov.au/radar/a.png', { createImage: () => found }), true);
  assert.equal(found.referrerPolicy, 'no-referrer');
  assert.equal(found.url, 'https://reg.bom.gov.au/radar/a.png');
  assert.equal(await probeDirectImage('x', { createImage: () => fakeImage('error') }), false);
  assert.equal(await probeDirectImage('x', { createImage: () => fakeImage([0, 0]) }), false);
  assert.equal(await probeDirectImage('x', { createImage: () => { throw new Error('no images'); } }), false);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hung = probeDirectImage('x', { createImage: () => fakeImage('hang'), timeoutMs: 8000 });
  t.mock.timers.tick(8000);
  assert.equal(await hung, false, 'a request that never answers counts as not found');
});

test('classic images load only at the size BOM publishes', async (t) => {
  const frame = fakeImage([512, 512]);
  assert.deepEqual(await loadDirectStationImage('u', frame, 512).ready, { width: 512, height: 512 });
  assert.equal(frame.referrerPolicy, 'no-referrer');
  assert.deepEqual(await loadDirectStationImage('u', fakeImage([510, 511]), 512, 500).ready, { width: 510, height: 511 },
    'a slightly short overlay is accepted');
  await assert.rejects(loadDirectStationImage('u', fakeImage([510, 511]), 512).ready, /510x511/);
  await assert.rejects(loadDirectStationImage('u', fakeImage([640, 480]), 512, 500).ready, /640x480/);
  await assert.rejects(loadDirectStationImage('u', fakeImage('error'), 512).ready, /failed to load/);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hung = loadDirectStationImage('u', fakeImage('hang'), 512, 512, 15_000);
  t.mock.timers.tick(15_000);
  await assert.rejects(hung.ready, /did not load within 15 s/);
});

test('only the last card leaving a range cancels discovery, and returning starts a fresh search', async () => {
  const requests = [];
  const finder = createDirectFrameFinder({
    now: () => at('2026-12-01T23:26:00Z'),
    probe: async (url, { signal }) => {
      requests.push(url);
      if (requests.length === 1) await new Promise(resolve => signal.addEventListener('abort', resolve));
      return true;
    },
  });
  const first = new AbortController();
  const second = new AbortController();
  const a = finder.find('IDR043', first.signal);
  const b = finder.find('IDR043', second.signal);
  await Promise.resolve();
  first.abort();
  await Promise.resolve();
  assert.equal(requests.length, 1);
  second.abort();
  const retry = finder.find('IDR043');
  await Promise.all([assert.rejects(a, {name:'AbortError'}), assert.rejects(b, {name:'AbortError'})]);
  assert.equal((await retry).length, 9);
  assert.equal(requests.length, 10, 'the cancelled search did not continue probing');
});

test('a Classic image waits for decode and releasing it cancels the handoff', async () => {
  const image = fakeImage([512, 512]);
  let decoded;
  image.decode = () => new Promise(resolve => { decoded = resolve; });
  image.removeAttribute = name => { assert.equal(name, 'src'); image.url = ''; };
  const loader = loadDirectStationImage('pending-frame', image, 512);
  await Promise.resolve();
  assert.equal(typeof decoded, 'function');
  loader.dispose();
  assert.equal(image.url, '');
  decoded();
  await assert.rejects(loader.ready, /released/);
});
