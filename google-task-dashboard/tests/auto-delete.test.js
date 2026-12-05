'use strict';
// Auto-delete of old completed tasks (ingestTaskMetrics, syncNow, dryRunAutoDelete).
const test = require('node:test');
const assert = require('node:assert/strict');
const { MINUTE_MS, ago, createWorld } = require('./support/gas-fakes');

const done = (id, daysAgo, extra) =>
  Object.assign({ id, title: id, status: 'completed', completed: ago(daysAgo) }, extra);
const open = (id, extra) => Object.assign({ id, title: id, status: 'needsAction' }, extra);

// Column indexes in a Metrics row.
const COMPLETED = 2;
const SUBTASKS_COMPLETED = 6;

test('switch off: nothing is deleted', () => {
  const w = createWorld({ tasks: [done('old', 100), done('new', 1)] });
  assert.equal(w.run('ingestTaskMetrics()').success, true);
  assert.deepEqual(w.removed, []);
  assert.equal(w.lastRow()[COMPLETED], 2);
});

test('switch on: deletes old only and completed stays level (weighted)', () => {
  const w = createWorld({
    tasks: [done('old', 100, { title: '!! old' }), done('new', 55), open('o')]
  });
  w.run('ingestTaskMetrics()');
  w.run('setAutoDeleteEnabled(true)');
  const result = w.run('ingestTaskMetrics()');
  assert.deepEqual(w.removed, ['old']);
  assert.equal(result.result.deletedThisRun, 1);
  assert.equal(w.metricsRows().at(-2)[COMPLETED], 4);
  assert.equal(w.lastRow()[COMPLETED], 4);
  assert.equal(w.counters().deleted_completed_units, 3);
  assert.equal(w.counters().deleted_task_count, 1);
  w.run('ingestTaskMetrics()');
  assert.equal(w.counters().last_run_deleted_count, 0);
  assert.equal(w.lastRow()[COMPLETED], 4);
});

test('switching off again keeps the total in completed', () => {
  const w = createWorld({ tasks: [done('old', 100)] });
  w.run('setAutoDeleteEnabled(true)');
  w.run('ingestTaskMetrics()');
  w.run('setAutoDeleteEnabled(false)');
  w.run('ingestTaskMetrics()');
  assert.equal(w.lastRow()[COMPLETED], 1);
});

test('tasks exactly at the 8-week cutoff are kept', () => {
  const w = createWorld({ tasks: [done('edge', 56), done('older', 56.01)] });
  w.run('setAutoDeleteEnabled(true)');
  w.run('ingestTaskMetrics()');
  assert.deepEqual(w.removed, ['older']);
});

test('at most 50 per run, oldest first (across pages)', () => {
  const w = createWorld({ tasks: Array.from({ length: 130 }, (_, i) => done('t' + i, 60 + i)) });
  w.run('setAutoDeleteEnabled(true)');
  w.run('ingestTaskMetrics()');
  assert.equal(w.removed.length, 50);
  assert.equal(w.removed[0], 't129');
  assert.ok(!w.removed.includes('t0'));
  assert.equal(w.lastRow()[COMPLETED], 130);
});

test('parent with a remaining subtask is kept', () => {
  const w = createWorld({
    tasks: [done('p', 100), open('c', { parent: 'p' }),
      done('q', 100), done('r', 3, { parent: 'q' })]
  });
  w.run('setAutoDeleteEnabled(true)');
  w.run('ingestTaskMetrics()');
  assert.deepEqual(w.removed, []);
});

test('old parent goes after its old subtasks, subtask units counted', () => {
  const w = createWorld({ tasks: [done('p', 200), done('c', 100, { parent: 'p' })] });
  w.run('setAutoDeleteEnabled(true)');
  w.run('ingestTaskMetrics()');
  assert.deepEqual(w.removed, ['c', 'p']);
  assert.equal(w.counters().deleted_subtask_units, 1);
  assert.equal(w.lastRow()[SUBTASKS_COMPLETED], 1);
});

test('failed subtask delete keeps the parent; counts stay right', () => {
  const w = createWorld({
    tasks: [done('p', 200), done('c', 100, { parent: 'p' }), done('x', 90)]
  });
  w.failRemove.add('c');
  w.run('setAutoDeleteEnabled(true)');
  w.run('ingestTaskMetrics()');
  assert.deepEqual(w.removed, ['x']);
  assert.equal(w.lastRow()[COMPLETED], 3);
});

test('partial scan: no delete, no snapshot', () => {
  const w = createWorld({ tasks: [done('old', 100)] });
  w.run('setAutoDeleteEnabled(true)');
  w.failList = true;
  assert.equal(w.run('ingestTaskMetrics()').success, false);
  assert.deepEqual(w.removed, []);
  assert.equal(w.metricsRows().length, 1, 'header row only');
});

test('invalid counter stops the ingest before deleting', () => {
  const w = createWorld({ tasks: [done('old', 100)] });
  w.run('setAutoDeleteEnabled(true)');
  w.run('getOrCreateCountersSheet_()').rows[1][1] = 'abc';
  assert.equal(w.run('ingestTaskMetrics()').success, false);
  assert.deepEqual(w.removed, []);
});

test('slow scan: no deletes once the start limit has passed', () => {
  const w = createWorld({ tasks: [done('old', 100)] });
  w.run('setAutoDeleteEnabled(true)');
  w.onList = () => w.clock.advance(4 * MINUTE_MS);
  assert.equal(w.run('ingestTaskMetrics()').success, true);
  assert.deepEqual(w.removed, []);
  assert.equal(w.lastRow()[COMPLETED], 1);
});

test('slow deletes: stops at the stop limit and completed stays level', () => {
  const w = createWorld({ tasks: ['a', 'b', 'c', 'd', 'e'].map((id, i) => done(id, 100 - i)) });
  w.run('setAutoDeleteEnabled(true)');
  w.onRemove = () => w.clock.advance(2 * MINUTE_MS);
  w.run('ingestTaskMetrics()');
  // Elapsed before each delete: 0, 2, 4, 6 min; the limit is 4.5 min.
  assert.deepEqual(w.removed, ['a', 'b', 'c']);
  assert.equal(w.counters().deleted_task_count, 3);
  assert.equal(w.lastRow()[COMPLETED], 5);
});

test('counter write failure: ingest fails after deleting, totals are logged', () => {
  const w = createWorld({ tasks: [done('old', 100)] });
  w.run('setAutoDeleteEnabled(true)');
  w.run('getOrCreateCountersSheet_()').failWrites = true;
  const result = w.run('ingestTaskMetrics()');
  assert.equal(result.success, false);
  // Known window: the task is gone but neither counters nor snapshot are saved.
  assert.deepEqual(w.removed, ['old']);
  assert.equal(w.metricsRows().length, 1, 'header row only');
  assert.ok(w.logs.some((l) => l.includes('[AUTO_DELETE] Deleted 1 tasks') &&
    l.includes('"deleted_completed_units":1')));
});

test('first-load ingest never deletes', () => {
  const w = createWorld({ tasks: [done('old', 100)] });
  w.run('setAutoDeleteEnabled(true)');
  const data = w.run('getDashboardData()');
  assert.deepEqual(w.removed, []);
  assert.equal(data.rows.length, 1);
  assert.equal(data.autoDeleteActive, true);
  assert.equal(data.deletedTaskCount, 0);
});

test('manual sync deletes and reports the count', () => {
  const w = createWorld({ tasks: [done('old', 100)], metricsRows: [['timestamp']] });
  w.run('setAutoDeleteEnabled(true)');
  const result = w.run('syncNow()');
  assert.equal(result.success, true);
  assert.equal(result.deletedThisRun, 1);
  assert.equal(result.data.deletedTaskCount, 1);
});

test('dry run changes nothing', () => {
  const w = createWorld({ tasks: [done('old', 100)] });
  w.run('dryRunAutoDelete()');
  assert.deepEqual(w.removed, []);
  assert.equal(w.sheet('Counters'), null);
  assert.equal(w.metricsRows().length, 0);
  assert.ok(w.logs.some((l) => l.includes('1 would be deleted')));
});

test('an empty page with a next token does not hide later subtasks', () => {
  const w = createWorld();
  const parent = done('p', 100);
  const child = open('c', { parent: 'p' });
  const pages = {
    '': { items: [parent], nextPageToken: 'a' },
    a: { nextPageToken: 'b' },
    b: { items: [child] }
  };
  w.pageOverride = (params) => pages[params.pageToken || ''];
  w.run('setAutoDeleteEnabled(true)');
  assert.equal(w.run('ingestTaskMetrics()').success, true);
  assert.deepEqual(w.removed, []);
});

test('a repeated page token fails the scan instead of looping forever', () => {
  const w = createWorld();
  w.pageOverride = () => ({ items: [done('old', 100)], nextPageToken: 'same' });
  w.run('setAutoDeleteEnabled(true)');
  assert.equal(w.run('ingestTaskMetrics()').success, false);
  assert.deepEqual(w.removed, []);
});

test('a subtask added during the run keeps its parent', () => {
  const w = createWorld({ tasks: [done('p', 100)] });
  let lists = 0;
  w.onList = () => {
    if (++lists === 2) w.tasks.push(open('late', { parent: 'p' }));
  };
  w.run('setAutoDeleteEnabled(true)');
  w.run('ingestTaskMetrics()');
  assert.deepEqual(w.removed, []);
});

test('a task un-completed during the run is not deleted', () => {
  const w = createWorld({ tasks: [done('x', 100), done('y', 90)] });
  let lists = 0;
  w.onList = () => {
    if (++lists === 2) w.tasks[0] = open('x');
  };
  w.run('setAutoDeleteEnabled(true)');
  w.run('ingestTaskMetrics()');
  assert.deepEqual(w.removed, ['y']);
});

test('a remove that throws after the delete went through is still counted', () => {
  const w = createWorld({ tasks: [done('gone', 100, { title: '!! gone' })] });
  w.failRemoveAfterDelete.add('gone');
  w.run('setAutoDeleteEnabled(true)');
  w.run('ingestTaskMetrics()');
  assert.equal(w.counters().deleted_task_count, 1);
  assert.equal(w.counters().deleted_completed_units, 3);
  assert.equal(w.lastRow()[COMPLETED], 3);
});

test('counters are found by key, so inserted or reordered rows are harmless', () => {
  const w = createWorld({ tasks: [done('a', 100), done('b', 99)] });
  w.run('setAutoDeleteEnabled(true)');
  w.run('ingestTaskMetrics()');
  const rows = w.sheet('Counters').rows;
  rows.splice(1, 0, ['note from me', 'x', '']); // inserted above the counters
  rows.push(rows.splice(2, 1)[0]); // and one counter moved to the bottom
  const before = JSON.stringify(w.counters());
  w.tasks.push(done('c', 98));
  w.run('ingestTaskMetrics()');
  assert.equal(w.counters().deleted_task_count, 3);
  assert.equal(w.counters().deleted_completed_units, 3);
  assert.notEqual(JSON.stringify(w.counters()), before);
  assert.equal(w.sheet('Counters').rows.filter((r) => r[0] === 'deleted_task_count').length, 1);
});

test('a missing or duplicated counter key stops the ingest before deleting', () => {
  for (const damage of [(rows) => rows.splice(2, 1), (rows) => rows.push([...rows[2]])]) {
    const w = createWorld({ tasks: [done('old', 100)] });
    w.run('setAutoDeleteEnabled(true)');
    damage(w.run('getOrCreateCountersSheet_()').rows);
    assert.equal(w.run('ingestTaskMetrics()').success, false);
    assert.deepEqual(w.removed, []);
  }
});
