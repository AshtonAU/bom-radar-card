export function getRoundedUtcDate(
  baseDate,
  stepMinutes,
  anchorHourUtc = null,
  allowFutureDailyAnchor = false,
  roundSubDailyUp = false,
) {
  const rounded = new Date(baseDate);
  rounded.setUTCSeconds(0, 0);

  if (stepMinutes >= 1440) {
    rounded.setUTCMinutes(0, 0, 0);
    rounded.setUTCHours(anchorHourUtc ?? 0);
    if (!allowFutureDailyAnchor && rounded > baseDate) {
      rounded.setUTCDate(rounded.getUTCDate() - 1);
    }
    return rounded;
  }

  const totalMinutes = rounded.getUTCHours() * 60 + rounded.getUTCMinutes();
  const roundCadence = roundSubDailyUp ? Math.ceil : Math.floor;
  const snappedMinutes = roundCadence(totalMinutes / stepMinutes) * stepMinutes;
  rounded.setUTCHours(Math.floor(snappedMinutes / 60), snappedMinutes % 60, 0, 0);
  return rounded;
}

// Spacing choices for sub-daily forecast layers, in hours between frames.
export const FORECAST_STEP_HOURS = [3, 6, 12, 24];
export const DEFAULT_FORECAST_STEP_HOURS = 3;
// How far past its first frame a sub-daily forecast layer is always published.
// BOM extends each forecast once a day, so this is the shortest horizon seen
// across a day, less a margin. Layers with a shorter forecast set their own
// `forecastHorizonHours`; scripts/check-bom-upstream.mjs checks every spacing.
const DEFAULT_FORECAST_HORIZON_HOURS = 138;

export function normalizeForecastStepHours(value) {
  const hours = Number(value);
  return FORECAST_STEP_HOURS.includes(hours) ? hours : DEFAULT_FORECAST_STEP_HOURS;
}

/** Whether a layer's frames can be spread out to cover more of its forecast. */
export function supportsForecastStep(layerConfig) {
  return layerConfig?.timeMode === 'forecast' && (layerConfig?.fallbackStepMinutes || 5) < 1440;
}

/**
 * How many of BOM's frames one playback step spans: 1 shows every published
 * frame, 2 every second one, and so on. Only sub-daily forecast layers can be
 * spread out; observations and daily products always show every frame.
 */
export function getForecastFrameStride(layerConfig, forecastStepHours) {
  if (!supportsForecastStep(layerConfig)) return 1;
  const stepMinutes = layerConfig.fallbackStepMinutes || 5;
  return Math.max(1, Math.round((normalizeForecastStepHours(forecastStepHours) * 60) / stepMinutes));
}

export function generateFallbackTimestamps(layerConfig, count = 9, baseDate = new Date(), frameStride = 1) {
  const now = new Date(baseDate);
  const stepMinutes = layerConfig?.fallbackStepMinutes || 5;
  const lagMinutes = layerConfig?.fallbackLagMinutes || 0;
  const leadMinutes = layerConfig?.fallbackLeadMinutes || 0;
  const anchorHourUtc = layerConfig?.fallbackAnchorHourUtc ?? null;
  const stride = supportsForecastStep(layerConfig) && Number.isInteger(frameStride) && frameStride > 1
    ? frameStride : 1;
  let frameCount = Math.min(count, layerConfig?.fallbackMaxFrames || count);
  if (stride > 1) {
    // Spread-out frames stop where BOM's forecast is always published.
    const horizonMinutes = (layerConfig.forecastHorizonHours ?? DEFAULT_FORECAST_HORIZON_HOURS) * 60;
    frameCount = Math.min(frameCount, Math.floor(horizonMinutes / (stepMinutes * stride)) + 1);
  }
  const timeMode = layerConfig?.timeMode || 'past';
  const allowFutureDailyAnchor = timeMode === 'forecast' && stepMinutes >= 1440;
  const roundSubDailyUp = timeMode === 'forecast' && stepMinutes < 1440;
  const start = getRoundedUtcDate(
    new Date(now.getTime() + (leadMinutes - lagMinutes) * 60 * 1000),
    stepMinutes,
    anchorHourUtc,
    allowFutureDailyAnchor,
    roundSubDailyUp,
  );

  const timestamps = [];
  for (let i = 0; i < frameCount; i++) {
    const direction = timeMode === 'forecast' ? 1 : -1;
    const stepIndex = timeMode === 'forecast' ? i : frameCount - 1 - i;
    const timestamp = new Date(start.getTime() + direction * stepIndex * stepMinutes * stride * 60 * 1000);
    timestamps.push(timestamp.toISOString().replace(/\.\d{3}Z$/, 'Z'));
  }
  return timestamps;
}
