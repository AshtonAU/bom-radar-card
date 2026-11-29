import assert from 'node:assert/strict';
import test from 'node:test';

import { TILE_FAILED, TILE_LOADED, TILE_OUT_OF_BOUNDS } from '../src/image-retry.js';
import {
  FRAME_FAILED,
  FRAME_PENDING,
  FRAME_READY,
  chooseCommitFrame,
  createFrameCommitWaiter,
  findNearestReadyFrame,
  findNextPlayableFrame,
  formatDataAge,
  getFrameStateFromTiles,
  hasPlayableFrameAfter,
} from '../src/radar-frames.js';

const tile = (outcome, current = true) => ({ current, el: { outcome } });
const outcomeOf = (el) => el.outcome;

test('a frame is ready only when every visible tile loaded or lies outside the grid', () => {
  assert.equal(getFrameStateFromTiles({
    a: tile(TILE_LOADED),
    b: tile(TILE_OUT_OF_BOUNDS),
  }, ['a', 'b'], outcomeOf), FRAME_READY);
  assert.equal(getFrameStateFromTiles({ a: tile(TILE_LOADED), b: tile(undefined) }, ['a', 'b'], outcomeOf), FRAME_PENDING);
  assert.equal(getFrameStateFromTiles({ a: tile(TILE_LOADED) }, ['a', 'b'], outcomeOf), FRAME_PENDING,
    'a visible tile Leaflet has not created yet is still loading');
  assert.equal(getFrameStateFromTiles({ a: tile(TILE_LOADED, false) }, ['a'], outcomeOf), FRAME_PENDING,
    'a visible tile Leaflet has not reinstated for this view is still loading');
  assert.equal(getFrameStateFromTiles({}, [], outcomeOf), FRAME_PENDING, 'no tiles yet is not a usable frame');
  assert.equal(getFrameStateFromTiles(undefined, null, outcomeOf), FRAME_PENDING);
});

test('one failed visible tile makes the frame unusable, even while others load', () => {
  assert.equal(getFrameStateFromTiles({
    a: tile(TILE_LOADED),
    b: tile(TILE_FAILED),
    c: tile(undefined),
  }, ['a', 'b', 'c'], outcomeOf), FRAME_FAILED);
});

test('tiles outside the visible view cannot fail or delay it, even while Leaflet keeps them current', () => {
  assert.equal(getFrameStateFromTiles({
    keepBufferFailed: tile(TILE_FAILED),
    keepBufferLoading: tile(undefined),
    old: tile(TILE_FAILED, false),
    a: tile(TILE_LOADED),
  }, ['a'], outcomeOf), FRAME_READY);
});

test('commit waits for the preferred frame, then falls back to the nearest usable frame', () => {
  const R = FRAME_READY;
  const P = FRAME_PENDING;
  const F = FRAME_FAILED;
  assert.equal(chooseCommitFrame([R, R, R], 2), 2);
  assert.equal(chooseCommitFrame([R, R, P], 2), null, 'wait for the newest frame');
  assert.equal(chooseCommitFrame([R, P, F], 2), null, 'wait while a closer frame may still load');
  assert.equal(chooseCommitFrame([R, R, F], 2), 1);
  assert.equal(chooseCommitFrame([F, F, F], 2), -1);
  assert.equal(chooseCommitFrame([R, P, P], 2, { timedOut: true }), 0);
  assert.equal(chooseCommitFrame([P, P, P], 2, { timedOut: true }), -1);
  assert.equal(chooseCommitFrame([], 0), -1);
  assert.equal(findNearestReadyFrame([R, F, R], 1), 0, 'earlier neighbour wins a tie');
  assert.equal(findNearestReadyFrame([F, F, R], 0), 2);
});

test('a complete sequence waits until every frame has loaded or failed, within the deadline', () => {
  const [R, P, F] = [FRAME_READY, FRAME_PENDING, FRAME_FAILED];
  const all = { waitForAll: true };
  assert.equal(chooseCommitFrame([P, P, R], 0, all), null, 'the newest frame alone is not the sequence');
  assert.equal(chooseCommitFrame([R, P, R], 0, all), null, 'even when the preferred first frame is ready');
  assert.equal(chooseCommitFrame([R, F, R], 0, all), 0);
  assert.equal(chooseCommitFrame([F, R, R], 0, all), 1);
  assert.equal(chooseCommitFrame([P, P, R], 0, { ...all, timedOut: true }), 2, 'the deadline still bounds the wait');
});

test('playback skips loading and failed frames and knows when a one-shot pass is over', () => {
  const R = FRAME_READY;
  const P = FRAME_PENDING;
  const F = FRAME_FAILED;
  assert.equal(findNextPlayableFrame([R, P, F, R], 0), 3);
  assert.equal(findNextPlayableFrame([R, P, F, R], 3), 0, 'wraps to the first usable frame');
  assert.equal(findNextPlayableFrame([R, P, F, R], 3, { wrap: false }), -1);
  assert.equal(findNextPlayableFrame([F, R, F], 1), -1, 'nothing else to show');
  assert.equal(findNextPlayableFrame([R], 0), -1);
  assert.equal(hasPlayableFrameAfter([R, P, F], 0), true, 'a loading frame may still play');
  assert.equal(hasPlayableFrameAfter([R, F, F], 0), false);
  assert.equal(hasPlayableFrameAfter([R, R], 1), false);
});

test('the commit waiter resolves on readiness, times out to the best usable frame, and cancels', async () => {
  const timers = [];
  const cleared = [];
  const schedule = (callback, delay) => { timers.push({ callback, delay }); return timers.length; };
  const cancelSchedule = (id) => cleared.push(id);

  let states = [FRAME_PENDING, FRAME_PENDING];
  const ready = createFrameCommitWaiter({ preferredIndex: 1, getStates: () => states, schedule, cancelSchedule });
  ready.evaluate();
  assert.equal(ready.settled, false);
  states = [FRAME_PENDING, FRAME_READY];
  ready.evaluate();
  assert.deepEqual(await ready.promise, { status: 'ready', index: 1 });
  assert.deepEqual(cleared, [1], 'the timeout is cleared once decided');
  assert.equal(timers[0].delay, 20_000);

  states = [FRAME_READY, FRAME_PENDING];
  const slow = createFrameCommitWaiter({ preferredIndex: 1, getStates: () => states, schedule, cancelSchedule, timeoutMs: 5 });
  slow.evaluate();
  timers[1].callback();
  assert.deepEqual(await slow.promise, { status: 'ready', index: 0 });

  states = [FRAME_PENDING];
  const empty = createFrameCommitWaiter({ preferredIndex: 0, getStates: () => states, schedule, cancelSchedule });
  timers[2].callback();
  assert.deepEqual(await empty.promise, { status: 'unavailable' });

  const cancelled = createFrameCommitWaiter({ preferredIndex: 0, getStates: () => states, schedule, cancelSchedule });
  cancelled.cancel();
  states = [FRAME_READY];
  cancelled.evaluate();
  assert.deepEqual(await cancelled.promise, { status: 'cancelled' });
});

test('data ages read naturally from minutes to days', () => {
  assert.equal(formatDataAge(-5_000), '0 min');
  assert.equal(formatDataAge(25 * 60_000 + 59_000), '25 min');
  assert.equal(formatDataAge(3 * 3_600_000), '3 h');
  assert.equal(formatDataAge(72 * 3_600_000), '3 days');
  assert.equal(formatDataAge(Number.NaN), '0 min');
});
