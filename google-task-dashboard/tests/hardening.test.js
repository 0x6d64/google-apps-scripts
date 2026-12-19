'use strict';
// Lost Counters tab, failing background runs and paged task lists.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorld, ago } = require('./support/gas-fakes');

const loseCounters = (w) => {
  w.spreadsheet.sheets = w.spreadsheet.sheets.filter((s) => s.name !== 'Counters');
};

test('a lost Counters tab stops the ingest instead of restarting at zero', () => {
  const w = createWorld({ tasks: [{ id: 't', status: 'completed', completed: ago(1) }] });
  w.run('ingestTaskMetrics()');
  const rows = w.metricsRows().length;
  loseCounters(w);
  assert.throws(() => w.run('ingestTaskMetrics()'), /Counters sheet is missing/);
  assert.equal(w.sheet('Counters'), null);
  assert.equal(w.metricsRows().length, rows);
  assert.equal(w.run('getDashboardData()').deletedTaskCount, null);
});

test('an existing Counters tab is remembered, and a new spreadsheet starts fresh', () => {
  const w = createWorld();
  w.run('ingestTaskMetrics()');
  delete w.props.COUNTERS_SPREADSHEET_ID; // installation from before the property
  w.run('getDashboardData()');
  assert.equal(w.props.COUNTERS_SPREADSHEET_ID, 'existing');

  delete w.props.SPREADSHEET_ID; // "start over"
  assert.equal(w.run('ingestTaskMetrics()').success, true);
  assert.equal(w.props.COUNTERS_SPREADSHEET_ID, 'created-1');
});

test('a busy lock does not fail the background run', () => {
  const w = createWorld();
  w.lockHeldByOther = true;
  assert.equal(w.run('ingestTaskMetrics()').busy, true);
});

test('manual sync reports an error without throwing', () => {
  const w = createWorld();
  w.failList = true;
  assert.equal(w.run('syncNow()').success, false);
});

test('every page of task lists is read', () => {
  const w = createWorld({ tasks: [{ id: 't', status: 'needsAction' }] });
  w.listPages = {
    '': { items: [{ id: 'A' }], nextPageToken: 'two' },
    two: { items: [{ id: 'B' }] }
  };
  w.run('ingestTaskMetrics()');
  assert.equal(w.lastRow()[1], 2); // the same fake task in both lists
});

test('a repeated task list page token fails the run', () => {
  const w = createWorld();
  const page = { items: [{ id: 'A' }], nextPageToken: 'same' };
  w.listPages = { '': page, same: page };
  assert.throws(() => w.run('ingestTaskMetrics()'), /task lists/);
});
