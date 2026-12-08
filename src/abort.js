// AbortSignal helpers that also work on older browsers (for example wall
// tablets on iPadOS 16), which lack AbortSignal.any and throwIfAborted.

function abortReason(signal) {
  return signal.reason ?? new DOMException('This operation was aborted', 'AbortError');
}

export function throwIfAborted(signal) {
  if (signal?.aborted) throw abortReason(signal);
}

// A signal that aborts as soon as any of the given signals does.
export function anySignal(signals) {
  const active = signals.filter(Boolean);
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(active);
  const controller = new AbortController();
  const aborted = active.find((signal) => signal.aborted);
  if (aborted) {
    controller.abort(abortReason(aborted));
    return controller.signal;
  }
  const listeners = active.map((signal) => {
    const listener = () => {
      listeners.forEach(([source, handler]) => source.removeEventListener('abort', handler));
      controller.abort(abortReason(signal));
    };
    signal.addEventListener('abort', listener, { once: true });
    return [signal, listener];
  });
  return controller.signal;
}
