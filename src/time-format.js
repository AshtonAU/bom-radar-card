// Reuse formatters while the timeline is playing.
const LOCALE = 'en-AU';
const DAILY_STEP_MINUTES = 1440;
const formatters = new Map();

const numberFormats = new Map();
const hourCycles = new Map();
const NUMBER_LOCALES = { comma_decimal: 'en-US', decimal_comma: 'de', space_comma: 'fr', quote_decimal: 'de-CH', none: 'en-US' };

export function formatNumber(value, locale = {}) {
  const style = locale.number_format;
  const language = style === 'system' ? undefined : NUMBER_LOCALES[style] ?? locale.language ?? LOCALE;
  const key = `${language}|${style === 'none'}`;
  if (!numberFormats.has(key)) numberFormats.set(key, new Intl.NumberFormat(language, { useGrouping: style !== 'none' }));
  return numberFormats.get(key).format(value);
}

// Layer names and colour bands include quantities in BOM's English labels.
export function formatLabelNumbers(label, locale) {
  return label.replace(/\d+(?:\.\d+)?/g, number => formatNumber(Number(number), locale));
}

function usesTwelveHours(locale) {
  if (locale?.time_format !== 'system' && locale?.time_format !== 'language') return locale?.time_format === '12';
  const language = locale.time_format === 'system' ? undefined : locale.language ?? LOCALE;
  if (!hourCycles.has(language)) {
    hourCycles.set(language, new Intl.DateTimeFormat(language, { hour: 'numeric' }).resolvedOptions().hour12);
  }
  return hourCycles.get(language);
}

export function getTimePreferences(hass) {
  const serverZone = hass?.config?.time_zone;
  return {
    timeZone: hass?.locale?.time_zone === 'server' && typeof serverZone === 'string' && serverZone
      ? serverZone
      : null,
    hour12: usesTwelveHours(hass?.locale),
    language: hass?.locale?.language ?? hass?.language ?? LOCALE,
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

function getFormatter(kind, { timeZone, hour12, language }) {
  const key = `${language}|${kind}|${hour12 ? 12 : 24}|${timeZone ?? ''}`;
  let formatter = formatters.get(key);
  if (formatter) return formatter;

  const options = buildOptions(kind, hour12);
  try {
    formatter = new Intl.DateTimeFormat(language, timeZone ? { ...options, timeZone } : options);
  } catch (error) {
    // A zone name this browser does not know: show the browser's own zone.
    if (!(error instanceof RangeError) || !timeZone) throw error;
    formatter = new Intl.DateTimeFormat(language, options);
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
    language: preferences.language ?? LOCALE,
  }).format(time);
}
