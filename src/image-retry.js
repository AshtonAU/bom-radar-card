const DEFAULT_RETRY_DELAY_MS = 1000;

// Outcomes reported for each weather tile. A loaded tile is valid imagery even
// when every pixel is transparent (genuinely dry weather). A failed tile
// exhausted its retry and is drawn as a transparent placeholder, so it must
// never be presented as observed weather. Out-of-bounds tiles fall outside the
// product grid and have no imagery to load.
export const TILE_LOADED = 'loaded';
export const TILE_FAILED = 'failed';
export const TILE_OUT_OF_BOUNDS = 'out-of-bounds';

export function loadImageWithRetry(image, sourceUrl, fallbackUrl, done, options = {}) {
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const schedule = options.schedule ?? setTimeout;
  let hasRetried = false;
  let isDone = false;

  const finish = (outcome) => {
    if (isDone) return;
    isDone = true;
    done(outcome);
  };

  image.onload = () => finish(TILE_LOADED);
  const handleError = () => {
    if (!hasRetried) {
      hasRetried = true;
      schedule(() => {
        if (
          !isDone &&
          image.onerror === handleError &&
          image.getAttribute('src') === sourceUrl
        ) {
          image.src = sourceUrl;
        }
      }, retryDelayMs);
      return;
    }

    image.onerror = null;
    image.onload = null;
    image.src = fallbackUrl;
    finish(TILE_FAILED);
  };
  image.onerror = handleError;
  image.src = sourceUrl;
}
