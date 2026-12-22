'use strict';
// calculateMetricForRange from Landscape.html on synthetic completion histories.
const test = require('node:test');
const assert = require('node:assert/strict');
const { DAY_MS, HOUR_MS, FIXED_NOW, createClock } = require('./support/gas-fakes');
const { scriptBlock, extractFunction, extractConsts } = require('./support/html-source');

const code = scriptBlock('Landscape.html');
/** calculateMetricForRange with Date.now() pinned to `nowMs`. */
const loadMetric = (nowMs) => new Function('Date', `
  ${extractConsts(code, ['MS_PER_DAY', 'LANDSCAPE_BASELINE_WINDOW_DAYS',
    'LANDSCAPE_METRIC_NEUTRAL', 'LANDSCAPE_TREND_CENTER', 'LANDSCAPE_TREND_SCALE',
    'LANDSCAPE_MIN_RECENT_DAYS'])}
  ${extractFunction(code, 'calculateMetricForRange')}
  return calculateMetricForRange;`)(createClock(nowMs).Date);
const metric = loadMetric(FIXED_NOW);

// Completions per day at a given age in days.
const RATES = {
  speeding: (age) => 8 * Math.exp(-age / 8),
  steady: () => 4,
  slowing: (age) => 0.5 * Math.exp(Math.min(age, 30) / 8)
};
const RANGES = [1, 3, 7, 14, 30];
const NEUTRAL = 0.5;

/** Snapshot rows every 3 hours over `days` of history, ending at the fixed clock. */
function history(days, rate) {
  let completed = 100;
  const rows = [];
  for (let h = days * 24; h >= 0; h -= 3) {
    completed += rate(h / 24) / 8;
    rows.push([new Date(FIXED_NOW - h * HOUR_MS).toISOString(), 0, completed]);
  }
  return rows;
}

const metricsFor = (days, rate) => RANGES.map((range) => metric(history(days, rate), range));

test('completions minutes apart do not swing the weather', () => {
  const at = (hours, completed) =>
    [new Date(FIXED_NOW - hours * HOUR_MS).toISOString(), 0, completed];
  const rows = [at(72, 10), at(48, 14), at(0.1, 14), at(0, 18)];
  assert.equal(metric(rows, 1), NEUTRAL);
});

test('too little data is neutral', () => {
  assert.equal(metric([], 7), NEUTRAL);
  assert.equal(metric([[new Date(FIXED_NOW).toISOString(), 0, 5]], 7), NEUTRAL);
});

test('steady pace is neutral for every range', () => {
  metricsFor(75, RATES.steady).forEach((m, i) =>
    assert.ok(Math.abs(m - NEUTRAL) < 0.01, RANGES[i] + 'D: ' + m));
});

test('75 days: speeding above neutral, slowing below, for every range', () => {
  const speeding = metricsFor(75, RATES.speeding);
  const slowing = metricsFor(75, RATES.slowing);
  RANGES.forEach((range, i) => {
    assert.ok(speeding[i] > NEUTRAL + 0.1, range + 'D speeding: ' + speeding[i]);
    assert.ok(slowing[i] < NEUTRAL - 0.1, range + 'D slowing: ' + slowing[i]);
  });
});

test('14D range is compared with a longer baseline, so it is not neutral', () => {
  assert.ok(metric(history(75, RATES.speeding), 14) > NEUTRAL + 0.1);
  assert.ok(metric(history(75, RATES.slowing), 14) < NEUTRAL - 0.1);
});

test('20 days: shorter ranges still separate speeding from slowing', () => {
  const speeding = metricsFor(20, RATES.speeding);
  const slowing = metricsFor(20, RATES.slowing);
  [1, 3, 7, 14].forEach((range) => {
    const i = RANGES.indexOf(range);
    assert.ok(speeding[i] > slowing[i], range + 'D: ' + speeding[i] + ' vs ' + slowing[i]);
  });
});

test('20 days, 30D range: baseline is all history, which equals the range, so neutral', () => {
  assert.ok(Math.abs(metric(history(20, RATES.speeding), 30) - NEUTRAL) < 1e-9);
});

test('the metric is clamped to [0, 1]', () => {
  const burst = history(30, (age) => (age < 1 ? 100 : 0.1));
  assert.equal(metric(burst, 1), 1);
  const stall = history(30, (age) => (age < 3 ? 0 : 5));
  assert.equal(metric(stall, 3), 0);
});

test('uses the injected clock, not the real one', () => {
  // Same data viewed one day later: the 1D window is empty, so the result is neutral.
  const later = loadMetric(FIXED_NOW + DAY_MS + HOUR_MS);
  assert.equal(later(history(75, RATES.speeding), 1), NEUTRAL);
});
