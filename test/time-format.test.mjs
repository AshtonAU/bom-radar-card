import assert from 'node:assert/strict';
import test from 'node:test';

import { formatLayerTimestamp, formatNumber, getTimePreferences } from '../src/time-format.js';

const OBSERVED = { timeMode: 'past', fallbackStepMinutes: 5 };
const FORECAST = { timeMode: 'forecast', fallbackStepMinutes: 180 };
const DAILY = { timeMode: 'forecast', fallbackStepMinutes: 1440 };
// 00:05 on Saturday 28 November 2026 in Sydney (AEDT, UTC+11).
const JUST_AFTER_MIDNIGHT_SYDNEY = '2026-11-27T13:05:00Z';

function serverPreferences(overrides = {}) {
  return getTimePreferences({
    config: { time_zone: 'Australia/Sydney' },
    locale: { time_zone: 'server', time_format: '24', ...overrides },
  });
}

test('time labels follow the Home Assistant server zone only when the profile asks for it', () => {
  assert.deepEqual(getTimePreferences(null), { timeZone: null, hour12: false, language: 'en-AU' });
  assert.deepEqual(
    getTimePreferences({ config: { time_zone: 'Australia/Perth' }, locale: { time_zone: 'local' } }),
    { timeZone: null, hour12: false, language: 'en-AU' },
  );
  assert.deepEqual(
    getTimePreferences({ config: { time_zone: 'Australia/Perth' }, locale: { time_zone: 'server' } }),
    { timeZone: 'Australia/Perth', hour12: false, language: 'en-AU' },
  );
  // A server that reports no zone cannot be followed.
  assert.deepEqual(
    getTimePreferences({ config: {}, locale: { time_zone: 'server' } }),
    { timeZone: null, hour12: false, language: 'en-AU' },
  );
});

test('language and system clock preferences use the matching hour cycle', () => {
  for (const language of ['de-DE', 'en-US', 'ar-EG']) {
    for (const format of ['language', 'system']) {
      const expected = new Intl.DateTimeFormat(format === 'language' ? language : undefined, { hour: 'numeric' }).resolvedOptions().hour12;
      assert.equal(getTimePreferences({ locale: { time_format: format, language } }).hour12, expected);
    }
  }
});

test('forecast weekdays and digits use the HA language with explicit clock settings', () => {
  for (const language of ['de-DE', 'ar-EG']) {
    const stamp = new Date(JUST_AFTER_MIDNIGHT_SYDNEY);
    const prefs = serverPreferences({ language, time_format: '24' });
    const expected = new Intl.DateTimeFormat(language, { timeZone: 'Australia/Sydney', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(stamp);
    assert.equal(formatLayerTimestamp(FORECAST, stamp, prefs), expected);
  }
});

test('observed frames show compact 24-hour times and midnight as 00', () => {
  assert.equal(formatLayerTimestamp(OBSERVED, JUST_AFTER_MIDNIGHT_SYDNEY, serverPreferences()), '00:05');
  assert.equal(
    formatLayerTimestamp(OBSERVED, '2026-11-28T04:35:00Z', { timeZone: 'Australia/Perth', hour12: false, language: 'en-AU' }),
    '12:35',
  );
});

test('a 12-hour preference shows am/pm for observed and forecast frames', () => {
  const preferences = serverPreferences({ time_format: '12' });
  assert.match(formatLayerTimestamp(OBSERVED, JUST_AFTER_MIDNIGHT_SYDNEY, preferences), /^12:05\sam$/);
  assert.match(formatLayerTimestamp(FORECAST, JUST_AFTER_MIDNIGHT_SYDNEY, preferences), /^Sat,? 12:05\sam$/);
});

test('forecast frames add the weekday and daily frames show the date', () => {
  assert.match(formatLayerTimestamp(FORECAST, JUST_AFTER_MIDNIGHT_SYDNEY, serverPreferences()), /^Sat,? 00:05$/);
  assert.match(formatLayerTimestamp(DAILY, JUST_AFTER_MIDNIGHT_SYDNEY, serverPreferences()), /^Sat,? 28 Nov$/);
});

test('labels without a server zone match the browser zone the card always used', () => {
  const expected = new Date('2026-11-28T04:35:00Z').toLocaleTimeString('en-AU', {
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
  assert.equal(formatLayerTimestamp(OBSERVED, '2026-11-28T04:35:00Z'), expected);
  assert.equal(formatLayerTimestamp(OBSERVED, '2026-11-28T04:35:00Z', getTimePreferences(null)), expected);
});

test('an unknown zone name falls back to the browser zone instead of failing', () => {
  const expected = formatLayerTimestamp(OBSERVED, '2026-11-28T04:35:00Z');
  assert.equal(
    formatLayerTimestamp(OBSERVED, '2026-11-28T04:35:00Z', { timeZone: 'Not/AZone', hour12: false, language: 'en-AU' }),
    expected,
  );
});

test('an unparseable timestamp formats as an empty label', () => {
  assert.equal(formatLayerTimestamp(OBSERVED, 'not a time'), '');
});

test('number formatting follows the HA profile independently of language', () => {
  assert.equal(formatNumber(1234.5, { language: 'de', number_format: 'none' }), '1234.5');
  assert.equal(formatNumber(1234.5, { language: 'de', number_format: 'comma_decimal' }), '1,234.5');
  assert.equal(formatNumber(1234.5, { language: 'en', number_format: 'decimal_comma' }), '1.234,5');
  assert.equal(formatNumber(1234.5, { number_format: 'system' }), new Intl.NumberFormat().format(1234.5));
});
