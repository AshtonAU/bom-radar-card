import assert from 'node:assert/strict';
import test from 'node:test';

import { anySignal, throwIfAborted } from '../src/abort.js';

// Older browsers (for example iPadOS 16 wall tablets) lack AbortSignal.any.
function withoutNativeAny(run) {
  const native = AbortSignal.any;
  AbortSignal.any = undefined;
  try {
    return run();
  } finally {
    AbortSignal.any = native;
  }
}

test('anySignal aborts with the first source to abort, with or without AbortSignal.any', () => {
  for (const combine of [anySignal, (signals) => withoutNativeAny(() => anySignal(signals))]) {
    const first = new AbortController();
    const second = new AbortController();
    const combined = combine([first.signal, undefined, second.signal]);
    assert.equal(combined.aborted, false);
    second.abort(new Error('superseded'));
    assert.equal(combined.aborted, true);
    assert.equal(combined.reason.message, 'superseded');
    first.abort(new Error('later'));
    assert.equal(combined.reason.message, 'superseded');
  }
});

test('anySignal without AbortSignal.any starts aborted when a source already is', () => {
  const aborted = new AbortController();
  aborted.abort(new Error('gone'));
  const combined = withoutNativeAny(() => anySignal([new AbortController().signal, aborted.signal]));
  assert.equal(combined.aborted, true);
  assert.equal(combined.reason.message, 'gone');
});

test('throwIfAborted throws the abort reason and ignores missing or live signals', () => {
  throwIfAborted(undefined);
  throwIfAborted(new AbortController().signal);
  const controller = new AbortController();
  controller.abort(new Error('stopped'));
  assert.throws(() => throwIfAborted(controller.signal), /stopped/);
  // A browser without signal.reason still gets an AbortError.
  assert.throws(() => throwIfAborted({ aborted: true }), { name: 'AbortError' });
});
