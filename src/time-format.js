/**
 * Frame time labels.
 *
 * Follows the Home Assistant profile where it states a preference: "Use server
 * time zone" shows the server's zone (a wall tablet whose own clock zone is
 * wrong still reads correctly), and an explicit 12-hour choice shows am/pm.
 * Otherwise labels keep the card's compact 24-hour form in the browser's zone.
 *
 * Formatters are cached: a playing card formats every timeline frame several
 * times a second, and constructing an Intl formatter is far more expensive
 * than using one.
 */

const LOCALE = 'en-AU';
const DAILY_STEP_MINUTES = 1440;
const formatters = new Map();

export function getTimePreferences(hass) {
  const serverZone = hass?.config?.time_zone;
  return {
    timeZone: hass?.locale?.time_zone === 'server' && typeof serverZone === 'string' && serverZone
      ? serverZone
      : null,
    hour12: hass?.locale?.time_format === '12',
  };
}

function getTimestampKind(layerConfig) {
  if ((layerConfig?.fallbackStepMinutes || 5) >= DAILY_STEP_MINUTES) return 'date';
  return (layerConfig?.timeMode || 'past') === 'forecast' ? 'weekday-time' : 'time';
}

function buildOptions(kind, hour12) {
  if (kind === 'date') return { weekday: 'short', day: 'numeric', month: 'short' };
  const time = hour12
    ? { hour: 'numeric', minute: '2-digit', hour12: true }
    : { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  return kind === 'weekday-time' ? { weekday: 'short', ...time } : time;
}

function getFormatter(kind, { timeZone, hour12 }) {
  const key = `${kind}|${hour12 ? 12 : 24}|${timeZone ?? ''}`;
  let formatter = formatters.get(key);
  if (formatter) return formatter;

  const options = buildOptions(kind, hour12);
  try {
    formatter = new Intl.DateTimeFormat(LOCALE, timeZone ? { ...options, timeZone } : options);
  } catch (error) {
    // A zone name this browser does not know: show the browser's own zone.
    if (!(error instanceof RangeError) || !timeZone) throw error;
    formatter = new Intl.DateTimeFormat(LOCALE, options);
  }
  formatters.set(key, formatter);
  return formatter;
}

export function formatLayerTimestamp(layerConfig, timestampValue, preferences = {}) {
  const time = new Date(timestampValue);
  if (Number.isNaN(time.getTime())) return '';
  return getFormatter(getTimestampKind(layerConfig), {
    timeZone: preferences.timeZone ?? null,
    hour12: preferences.hour12 === true,
  }).format(time);
}
