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
