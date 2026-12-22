'use strict';
// Range totals and rates from JavaScript.html.
const test = require('node:test');
const assert = require('node:assert/strict');
const { HOUR_MS, FIXED_NOW, createClock } = require('./support/gas-fakes');
const { scriptBlock, extractFunction, extractConsts } = require('./support/html-source');

const code = scriptBlock('JavaScript.html');
const NAMES = ['getCutoffMs', 'getWindowRows', 'getBaselineRow', 'getRangeRows',
  'calculateCompletionsInWindow'];
const app = new Function('Date', `
  ${extractConsts(code, ['MS_PER_DAY', 'BASELINE_MAX_GAP_MS'])}
  ${NAMES.map((n) => extractFunction(code, n)).join('\n')}
  return { ${NAMES.join(', ')} };`)(createClock(FIXED_NOW).Date);

/** [timestamp, open, completed] `hoursAgo` before the fixed clock. */
const row = (hoursAgo, completed, open = 0) =>
  [new Date(FIXED_NOW - hoursAgo * HOUR_MS).toISOString(), open, completed];
const completedIn = (rows, range) =>
  app.calculateCompletionsInWindow(app.getRangeRows(rows, range));

test('completions just after the range start are counted', () => {
  const rows = [row(25, 10), row(22, 11), row(1, 12)];
  assert.equal(completedIn(rows, 1), 2);
});

test('a row long before the range is not used as the starting point', () => {
  const rows = [row(100, 10), row(22, 50), row(1, 52)];
  assert.equal(completedIn(rows, 1), 2);
});

test('the whole history has no extra starting row', () => {
  const rows = [row(100, 10), row(1, 12)];
  assert.equal(app.getRangeRows(rows, 'all').length, 2);
});

/** Runs the backlog card and velocity code against stand-in elements. */
function render(rows) {
  const elements = {};
  const element = () => {
    const classes = new Set();
    return {
      textContent: '', innerHTML: '', className: '',
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
        contains: (c) => classes.has(c)
      }
    };
  };
  const document = { getElementById: (id) => (elements[id] ||= element()) };
  const functions = [...NAMES, 'getElapsedDays', 'calculateTasksAdded', 'calculateAdditionRate',
    'calculateCompletionRate', 'calculateDaysToCompletion', 'getETAStatusClass',
    'updateBacklogEstimate', 'calculateVelocity'];
  new Function('Date', 'document', 'rows', `
    const activeRangeDays = 7;
    ${extractConsts(code, ['MS_PER_DAY', 'BASELINE_MAX_GAP_MS', 'MIN_RATE_SPAN_MS',
      'VELOCITY_WINDOW_1D', 'VELOCITY_WINDOW_3D', 'VELOCITY_WINDOW_7D',
      'ETA_THRESHOLD_GOOD', 'ETA_THRESHOLD_CAUTION'])}
    ${functions.map((n) => extractFunction(code, n)).join('\n')}
    updateBacklogEstimate(rows);
    calculateVelocity(rows);`)(createClock(FIXED_NOW).Date, document, rows);
  return elements;
}

test('snapshots only minutes apart give no velocity and no ETA', () => {
  const ui = render([row(0.1, 10, 5), row(0, 13, 5)]);
  assert.match(ui.kpiVelocitySubtext.innerHTML, /24h: -<.*3d: -<.*7d: -</);
  assert.equal(ui.backlogEstimateValue.textContent, '-');
  assert.match(ui.backlogEstimateNote.textContent, /Not enough data/);
});

test('a day of snapshots gives velocity and ETA', () => {
  const ui = render([row(24, 10, 12), row(12, 16, 8), row(0, 22, 4)]);
  assert.match(ui.kpiVelocitySubtext.innerHTML, /24h: 12\.0</);
  assert.notEqual(ui.backlogEstimateValue.textContent, '-');
});

// The earlier snapshot is just outside the 1D range: card, velocity and chart must use it.
const AROUND_ONE_DAY = [row(25, 10, 5), row(13, 16, 5), row(0, 22, 5)];

test('the card and the 24h velocity count from the snapshot before the range', () => {
  const elements = {};
  const document = { getElementById: (id) => (elements[id] ||= { textContent: '', innerHTML: '' }) };
  new Function('Date', 'document', 'rows', `
    const activeRangeDays = 1;
    ${extractConsts(code, ['MS_PER_DAY', 'BASELINE_MAX_GAP_MS', 'MIN_RATE_SPAN_MS',
      'VELOCITY_WINDOW_1D', 'VELOCITY_WINDOW_3D', 'VELOCITY_WINDOW_7D',
      'ETA_THRESHOLD_GOOD', 'ETA_THRESHOLD_CAUTION'])}
    ${[...NAMES, 'getElapsedDays', 'getETAStatusClass', 'setElemText', 'updateCompletedKpi',
      'calculateVelocity'].map((n) => extractFunction(code, n)).join('\n')}
    updateCompletedKpi(rows);
    calculateVelocity(rows);`)(createClock(FIXED_NOW).Date, document, AROUND_ONE_DAY);
  assert.equal(elements.kpiCompleted.textContent, 12);
  assert.match(elements.kpiVelocitySubtext.innerHTML, /24h: 11\.5</); // 12 in 25 hours
});

test('the chart completed line ends at the card value', () => {
  let chartRows;
  const google = { visualization: { DataTable: class {
    addColumn() {}

    addRows(rows) { chartRows = rows; }
  } } };
  new Function('Date', 'google', 'rawData', `
    const activeRangeDays = 1;
    ${extractConsts(code, ['MS_PER_DAY', 'BASELINE_MAX_GAP_MS', 'DOWNSAMPLE_TARGET_BUCKETS'])}
    ${[...NAMES, 'downsampleData', 'buildDecomposedDataTable']
      .map((n) => extractFunction(code, n)).join('\n')}
    buildDecomposedDataTable();`)(createClock(FIXED_NOW).Date, google, { rows: AROUND_ONE_DAY });
  assert.equal(chartRows.at(-1)[3], 12);
});
