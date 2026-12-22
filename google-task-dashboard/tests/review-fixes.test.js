'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorld, ago } = require('./support/gas-fakes');

test('the page gets the due date without the time part', () => {
  const w = createWorld({
    tasks: [{ id: 'a', status: 'needsAction', due: '2026-06-10T00:00:00.000Z' }]
  });
  w.run('ingestTaskMetrics()');
  const data = w.run('getDashboardData()');
  assert.equal(data.topOverdueTasksTopX[0].dueDate, '2026-06-10');
});

test('a missing Metrics tab stops the run instead of writing into another tab', () => {
  const w = createWorld();
  w.run('ingestTaskMetrics()');
  w.spreadsheet.sheets = w.spreadsheet.sheets.filter((s) => s.name !== 'Metrics');
  const before = JSON.stringify(w.spreadsheet.sheets.map((s) => s.rows));
  const next = createWorld();
  next.spreadsheet.sheets = w.spreadsheet.sheets;
  assert.throws(() => next.run('ingestTaskMetrics()'), /Metrics sheet is missing/);
  assert.equal(JSON.stringify(next.spreadsheet.sheets.map((s) => s.rows)), before);
});

test('a renamed Metrics tab is still found by its header when it is first', () => {
  const w = createWorld({ metricsRows: [['timestamp', 'open'], [ago(1), 1, 0, 0, 0, 0, 0]] });
  w.spreadsheet.sheets[0].setName('Data');
  w.run('ingestTaskMetrics()');
  assert.equal(w.sheet('Data').rows.length, 3);
});

test('a row with an unreadable timestamp is left out, not dated now', () => {
  const w = createWorld({
    metricsRows: [['timestamp'], [ago(1), 1, 0, 0, 0, 0, 0], ['oops', 9, 0, 0, 0, 0, 0]]
  });
  const rows = w.run('getDashboardData()').rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0][1], 1);
});
