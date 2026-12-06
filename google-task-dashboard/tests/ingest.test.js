'use strict';
// Snapshot ingest into an empty sheet and into a newly created spreadsheet.
const test = require('node:test');
const assert = require('node:assert/strict');
const { FIXED_NOW, createWorld } = require('./support/gas-fakes');

const METRICS_HEADERS = ['timestamp', 'open', 'completed', 'overdue', 'overdue_severity',
  'subtasks_open', 'subtasks_completed'];
const TOP_OVERDUE_HEADERS = ['taskId', 'taskListId', 'taskListName', 'title', 'dueDate',
  'overdueDuration', 'severity', 'parent', 'webViewLink'];

// Clock: 2026-06-15 12:00 UTC. A task due 2026-06-10 is overdue since 21:00 that day.
const LINK = 'https://tasks.google.com/task/late';
const TASKS = [
  { id: 'late', title: '! late', status: 'needsAction', due: '2026-06-10T00:00:00.000Z',
    webViewLink: LINK },
  { id: 'sub', title: 'sub', status: 'needsAction', parent: 'late' },
  { id: 'far', title: 'far', status: 'needsAction', due: '2027-06-01T00:00:00.000Z' },
  { id: 'gone', title: 'gone', status: 'completed', deleted: true },
  { id: 'fin', title: 'fin', status: 'completed', parent: 'late' }
];

function assertSnapshot(w) {
  const rows = w.metricsRows();
  assert.deepEqual(rows[0], METRICS_HEADERS);
  assert.equal(rows.length, 2);
  // open 2+1, completed 1, overdue 2, severity 2 * sqrt(4.625 days), subtasks 1 / 1
  assert.deepEqual(rows[1], [new Date(FIXED_NOW).toISOString(), 3, 1, 2, 4.3, 1, 1]);

  const top = w.sheet('Top Overdue').rows;
  assert.deepEqual(top[0], TOP_OVERDUE_HEADERS);
  assert.deepEqual(top[1],
    ['late', 'L', 'List', '! late', '2026-06-10T00:00:00.000Z', 4.63, 4.3, '', LINK]);
  assert.equal(top.length, 2);
}

test('ingest into an empty Metrics sheet writes headers, then the snapshot', () => {
  const w = createWorld({ tasks: TASKS });
  const result = w.run('ingestTaskMetrics()');
  assert.equal(result.success, true);
  assert.equal(result.result.deletedThisRun, 0);
  assertSnapshot(w);
});

test('ingest without a configured spreadsheet creates and registers one', () => {
  const w = createWorld({ tasks: TASKS, withSpreadsheet: false });
  assert.equal(w.run('ingestTaskMetrics()').success, true);
  assert.equal(w.created, 1);
  assert.equal(w.props.SPREADSHEET_ID, 'created-1');
  assert.equal(w.spreadsheet.sheets[0].name, 'Metrics');
  assertSnapshot(w);

  w.run('ingestTaskMetrics()');
  assert.equal(w.created, 1, 'second ingest reuses the spreadsheet');
  assert.equal(w.metricsRows().length, 3);
});

test('stale top overdue rows are cleared on the next ingest', () => {
  const w = createWorld({ tasks: TASKS });
  w.run('ingestTaskMetrics()');
  w.tasks = w.tasks.filter((t) => t.id !== 'late');
  w.run('ingestTaskMetrics()');
  const top = w.sheet('Top Overdue');
  assert.equal(top.getLastRow(), 1);
  assert.equal(w.run('getTopOverdueTasksForDisplay_()').length, 0);
});

test('a configured spreadsheet that fails to open is not replaced', () => {
  const w = createWorld();
  w.spreadsheet = null; // openById now throws, as in a temporary outage
  assert.equal(w.run('ingestTaskMetrics()').success, false);
  assert.equal(w.created, 0);
  assert.equal(w.props.SPREADSHEET_ID, 'existing');
});

test('top overdue text columns are formatted as text before the values are written', () => {
  const w = createWorld({
    tasks: [{ id: 'f', title: '=HYPERLINK("http://x","y")', status: 'needsAction',
      due: '2026-06-10T00:00:00.000Z' }]
  });
  assert.equal(w.run('ingestTaskMetrics()').success, true);
  const top = w.sheet('Top Overdue');
  const formatted = top.formats.filter((f) => f.format === '@').map((f) => f.col).sort();
  assert.deepEqual(formatted, [1, 2, 3, 4, 5, 8, 9]);
  // Metrics wrote earlier; the formats must come before the Top Overdue values.
  assert.ok(top.formats.every((f) => f.writesBefore === 0 || f.writesBefore === top.writes - 1));
});

test('top overdue display returns plain text even when a cell holds a Date', () => {
  const w = createWorld({
    tasks: [{ id: 't', title: '3/4', status: 'needsAction', due: '2026-06-10T00:00:00.000Z' }]
  });
  w.run('ingestTaskMetrics()');
  w.sheet('Top Overdue').rows[1][4] = w.run('new Date(Date.UTC(2026, 5, 10))');
  const [task] = w.run('getTopOverdueTasksForDisplay_()');
  assert.equal(task.dueDate, '2026-06-10');
  assert.equal(task.title, '3/4');
});

test('a dashboard load opens the spreadsheet once, not once per helper', () => {
  const w = createWorld({ tasks: [{ id: 'a', title: 'a', status: 'needsAction' }] });
  w.run('ingestTaskMetrics()');
  w.opened = 0;
  w.run('getDashboardData()');
  assert.equal(w.opened, 0); // already opened earlier in this run
});

test('a changed SPREADSHEET_ID is opened, not served from the cache', () => {
  const w = createWorld();
  w.run('getOrCreateSheet_()');
  const first = w.opened;
  w.props.SPREADSHEET_ID = 'other';
  assert.throws(() => w.run('getOrCreateSheet_()'), /Could not open/);
  assert.ok(w.opened > first);
});

test('the display list carries the task link, and an older 8-column sheet gains the header', () => {
  const w = createWorld({ tasks: TASKS });
  w.run('ingestTaskMetrics()');
  const top = w.sheet('Top Overdue');
  top.rows[0] = top.rows[0].slice(0, 8); // sheet as created before the link column
  w.run('ingestTaskMetrics()');
  assert.deepEqual(top.rows[0], TOP_OVERDUE_HEADERS);
  const [task] = w.run('getTopOverdueTasksForDisplay_()');
  assert.equal(task.webViewLink, LINK);
});
