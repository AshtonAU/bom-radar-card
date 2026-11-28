import assert from 'node:assert/strict';
import test from 'node:test';

import { BOM_LAYERS } from '../src/bom-layers.js';
import { generateFallbackTimestamps, getRoundedUtcDate } from '../src/timestamps.js';

const EARLY_AUDIT_TIME = new Date('2026-08-11T02:35:00Z');
const ROLLOVER_AUDIT_TIME = new Date('2026-08-11T11:45:00Z');

function timestampRange(start, count, stepMinutes) {
  const startMs = Date.parse(start);
  return Array.from({ length: count }, (_, index) =>
    new Date(startMs + index * stepMinutes * 60_000).toISOString().replace('.000Z', 'Z'));
}

test('preserves the public v1.10.1 frame-count contract', () => {
  const publicMaximums = {
    accumulation_24hr: 7,
    forecast_rain_50pct_daily: 7,
    forecast_rain_25pct_daily: 7,
    forecast_rain_10pct_daily: 7,
    forecast_rain_chance_daily: 7,
    temperature_max_daily: 7,
    temperature_min_daily: 7,
    heatwave_severity: 7,
    uv_max_daily: 4,
  };

  for (const [layerKey, config] of Object.entries(BOM_LAYERS)) {
    const expectedCount = publicMaximums[layerKey] ?? 9;
    assert.equal(
      generateFallbackTimestamps(config, 9, EARLY_AUDIT_TIME).length,
      expectedCount,
      `${layerKey} changed the number of frames exposed by v1.10.1`,
    );
  }
});

test('rounds observed timestamps down to the configured cadence', () => {
  assert.equal(
    getRoundedUtcDate(EARLY_AUDIT_TIME, 180).toISOString(),
    '2026-08-11T00:00:00.000Z',
  );
});

test('starts three-hour forecasts at the next current or future cadence', () => {
  const threeHourlyForecasts = Object.entries(BOM_LAYERS).filter(([, config]) =>
    config.timeMode === 'forecast' && config.fallbackStepMinutes === 180);

  assert.ok(threeHourlyForecasts.length > 0);
  for (const [layerKey, config] of threeHourlyForecasts) {
    const earlyFrames = generateFallbackTimestamps(config, 9, EARLY_AUDIT_TIME);
    const rolloverFrames = generateFallbackTimestamps(config, 9, ROLLOVER_AUDIT_TIME);

    assert.equal(earlyFrames[0], '2026-08-11T03:00:00Z', `${layerKey} retained an expired early cadence`);
    assert.equal(rolloverFrames[0], '2026-08-11T12:00:00Z', `${layerKey} retained an expired rollover cadence`);
  }
});

test('an exact forecast cadence boundary is retained instead of skipped', () => {
  const frames = generateFallbackTimestamps(
    BOM_LAYERS.air_temperature,
    1,
    new Date('2026-08-11T12:00:00Z'),
  );
  assert.deepEqual(frames, ['2026-08-11T12:00:00Z']);
});

test('preserves v1.10.1 five-minute observation schedules', () => {
  assert.deepEqual(
    generateFallbackTimestamps(BOM_LAYERS.reflectivity, 9, EARLY_AUDIT_TIME),
    [
      '2026-08-11T01:45:00Z',
      '2026-08-11T01:50:00Z',
      '2026-08-11T01:55:00Z',
      '2026-08-11T02:00:00Z',
      '2026-08-11T02:05:00Z',
      '2026-08-11T02:10:00Z',
      '2026-08-11T02:15:00Z',
      '2026-08-11T02:20:00Z',
      '2026-08-11T02:25:00Z',
    ],
  );
  for (const layerKey of ['rain_rate', 'accumulation_1hr']) {
    assert.deepEqual(
      generateFallbackTimestamps(BOM_LAYERS[layerKey], 9, EARLY_AUDIT_TIME),
      timestampRange('2026-08-11T01:50:00Z', 9, 5),
      `${layerKey} changed its public observation window`,
    );
  }
});

test('preserves v1.10.1 daily forecast anchors and limits', () => {
  assert.deepEqual(generateFallbackTimestamps(BOM_LAYERS.forecast_rain_chance_daily, 9, EARLY_AUDIT_TIME), [
    '2026-08-11T15:00:00Z',
    '2026-08-12T15:00:00Z',
    '2026-08-13T15:00:00Z',
    '2026-08-14T15:00:00Z',
    '2026-08-15T15:00:00Z',
    '2026-08-16T15:00:00Z',
    '2026-08-17T15:00:00Z',
  ]);
  assert.deepEqual(generateFallbackTimestamps(BOM_LAYERS.heatwave_severity, 9, EARLY_AUDIT_TIME), [
    '2026-08-11T00:00:00Z',
    '2026-08-12T00:00:00Z',
    '2026-08-13T00:00:00Z',
    '2026-08-14T00:00:00Z',
    '2026-08-15T00:00:00Z',
    '2026-08-16T00:00:00Z',
    '2026-08-17T00:00:00Z',
  ]);
  assert.deepEqual(generateFallbackTimestamps(BOM_LAYERS.uv_max_daily, 9, EARLY_AUDIT_TIME), [
    '2026-08-12T00:00:00Z',
    '2026-08-13T00:00:00Z',
    '2026-08-14T00:00:00Z',
    '2026-08-15T00:00:00Z',
  ]);
});

test('forecast frames can be spaced apart to cover more days, from the same first frame', async () => {
  const { getForecastFrameStride } = await import('../src/timestamps.js');
  const layer = BOM_LAYERS.air_temperature;
  const everyFrame = generateFallbackTimestamps(layer, 9, EARLY_AUDIT_TIME);
  assert.deepEqual(everyFrame, timestampRange('2026-08-11T03:00:00Z', 9, 180));

  const spans = { 3: [9, 24], 6: [9, 48], 12: [9, 96], 24: [6, 120] };
  for (const [hours, [count, spanHours]] of Object.entries(spans)) {
    const stride = getForecastFrameStride(layer, Number(hours));
    const frames = generateFallbackTimestamps(layer, 9, EARLY_AUDIT_TIME, stride);
    assert.equal(frames[0], everyFrame[0], `${hours} h spacing starts at BOM's next frame`);
    assert.deepEqual(frames, timestampRange('2026-08-11T03:00:00Z', count, Number(hours) * 60), `${hours} h spacing`);
    assert.equal((Date.parse(frames.at(-1)) - Date.parse(frames[0])) / 3_600_000, spanHours);
  }
});

test('shorter forecasts stop where BOM publishes them', async () => {
  const { getForecastFrameStride } = await import('../src/timestamps.js');
  const lengths = (layerKey) => [6, 12, 24].map((hours) => generateFallbackTimestamps(
    BOM_LAYERS[layerKey], 9, EARLY_AUDIT_TIME, getForecastFrameStride(BOM_LAYERS[layerKey], hours),
  ).length);
  assert.deepEqual(lengths('wave_total_height'), [9, 6, 3], 'waves are forecast about three days ahead');
  assert.deepEqual(lengths('uv_index'), [9, 7, 4], 'UV is forecast about four days ahead');
  assert.deepEqual(lengths('forecast_rain_chance_3hr'), [9, 9, 6]);
  // A shorter loop is still honoured.
  assert.equal(generateFallbackTimestamps(BOM_LAYERS.wind_speed_kmh, 4, EARLY_AUDIT_TIME, 8).length, 4);
});

test('observations and daily products always show every frame', async () => {
  const { getForecastFrameStride, normalizeForecastStepHours, supportsForecastStep } = await import('../src/timestamps.js');
  for (const layerKey of ['reflectivity', 'rain_rate', 'accumulation_24hr', 'forecast_rain_chance_daily', 'uv_max_daily']) {
    const layer = BOM_LAYERS[layerKey];
    assert.equal(supportsForecastStep(layer), false, layerKey);
    assert.equal(getForecastFrameStride(layer, 24), 1, layerKey);
    assert.deepEqual(
      generateFallbackTimestamps(layer, 9, EARLY_AUDIT_TIME, 8),
      generateFallbackTimestamps(layer, 9, EARLY_AUDIT_TIME),
      `${layerKey} ignores forecast spacing`,
    );
  }
  assert.equal(supportsForecastStep(BOM_LAYERS.air_temperature), true);
  assert.deepEqual([3, 6, 12, 24].map((hours) => getForecastFrameStride(BOM_LAYERS.air_temperature, hours)), [1, 2, 4, 8]);
  for (const invalid of [undefined, null, '', 0, 5, 48, 'daily', -6]) {
    assert.equal(normalizeForecastStepHours(invalid), 3, String(invalid));
  }
  assert.equal(normalizeForecastStepHours('12'), 12);
});
