import { throwIfAborted } from './abort.js';

// Multiple cards may need the same station lookup or image. Cancel the
// underlying work only after its last interested card has left.
export function sharedStationRequest(start) {
  const controller = new AbortController();
  const listeners = new Map();
  let keepAlive = false;
  let settled = false;
  const promise = Promise.resolve().then(() => {
    throwIfAborted(controller.signal);
    return start(controller);
  }).finally(() => {
    settled = true;
    for (const [signal, release] of listeners) signal.removeEventListener('abort', release);
    listeners.clear();
  });
  return {
    promise,
    signal: controller.signal,
    subscribe(signal) {
      if (!signal) keepAlive = true;
      else if (!settled && !listeners.has(signal)) {
        throwIfAborted(signal);
        const release = () => {
          listeners.delete(signal);
          if (!keepAlive && !listeners.size) controller.abort();
        };
        listeners.set(signal, release);
        signal.addEventListener('abort', release, { once: true });
      }
      return promise;
    },
  };
}
