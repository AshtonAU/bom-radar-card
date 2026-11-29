import assert from 'node:assert/strict';
import test from 'node:test';

import { formatLayerTimestamp, getTimePreferences } from '../src/time-format.js';

const OBSERVED = { timeMode: 'past', fallbackStepMinutes: 5 };
const FORECAST = { timeMode: 'forecast', fallbackStepMinutes: 180 };
const DAILY = { timeMode: 'forecast', fallbackStepMinutes: 1440 };
// 00:05 on Saturday 28 November 2026 in Sydney (AEDT, UTC+11).
const JUST_AFTER_MIDNIGHT_SYDNEY = '2026-11-27T13:05:00Z';

function serverPreferences(overrides = {}) {
  return getTimePreferences({
    config: { time_zone: 'Australia/Sydney' },
    locale: { time_zone: 'server', time_format: 'language', ...overrides },
  });
}

test('time labels follow the Home Assistant server zone only when the profile asks for it', () => {
  assert.deepEqual(getTimePreferences(null), { timeZone: null, hour12: false });
  assert.deepEqual(
    getTimePreferences({ config: { time_zone: 'Australia/Perth' }, locale: { time_zone: 'local' } }),
    { timeZone: null, hour12: false },
  );
  assert.deepEqual(
    getTimePreferences({ config: { time_zone: 'Australia/Perth' }, locale: { time_zone: 'server' } }),
    { timeZone: 'Australia/Perth', hour12: false },
  );
  // A server that reports no zone cannot be followed.
  assert.deepEqual(
    getTimePreferences({ config: {}, locale: { time_zone: 'server' } }),
    { timeZone: null, hour12: false },
  );
});

test('only an explicit 12-hour profile setting switches labels to am/pm', () => {
  for (const format of ['language', 'system', '24', undefined]) {
    assert.equal(getTimePreferences({ locale: { time_format: format } }).hour12, false, String(format));
  }
  assert.equal(getTimePreferences({ locale: { time_format: '12' } }).hour12, true);
});

test('observed frames show compact 24-hour times and midnight as 00', () => {
  assert.equal(formatLayerTimestamp(OBSERVED, JUST_AFTER_MIDNIGHT_SYDNEY, serverPreferences()), '00:05');
  assert.equal(
    formatLayerTimestamp(OBSERVED, '2026-11-28T04:35:00Z', { timeZone: 'Australia/Perth', hour12: false }),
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
    formatLayerTimestamp(OBSERVED, '2026-11-28T04:35:00Z', { timeZone: 'Not/AZone', hour12: false }),
    expected,
  );
});

test('an unparseable timestamp formats as an empty label', () => {
  assert.equal(formatLayerTimestamp(OBSERVED, 'not a time'), '');
});
