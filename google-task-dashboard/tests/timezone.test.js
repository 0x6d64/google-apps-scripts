'use strict';
// Overdue deadline (21:00 on the due date in the script time zone), DST, Date cells, doGet.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createClock, createWorld } = require('./support/gas-fakes');

const OVERDUE = 3; // column of `overdue` in a Metrics row

/** Overdue count when ingesting at `utc` a task due on `due` (calendar date). */
function overdueAt(timezone, due, utc) {
  const w = createWorld({
    timezone,
    clock: createClock(Date.parse(utc)),
    tasks: [{ id: 't', title: 't', status: 'needsAction', due: due + 'T00:00:00.000Z' }]
  });
  assert.equal(w.run('ingestTaskMetrics()').success, true);
  return w.lastRow()[OVERDUE];
}

test('summer time (UTC+3): overdue from 18:00 UTC on the due date', () => {
  assert.equal(overdueAt('Europe/Bucharest', '2026-06-10', '2026-06-10T17:59:00Z'), 0);
  assert.equal(overdueAt('Europe/Bucharest', '2026-06-10', '2026-06-10T18:01:00Z'), 1);
});

test('winter time (UTC+2): overdue from 19:00 UTC on the due date', () => {
  assert.equal(overdueAt('Europe/Bucharest', '2026-01-10', '2026-01-10T18:59:00Z'), 0);
  assert.equal(overdueAt('Europe/Bucharest', '2026-01-10', '2026-01-10T19:01:00Z'), 1);
});

test('the clocks change on 2026-03-29: the day before is winter, that day is summer', () => {
  assert.equal(overdueAt('Europe/Bucharest', '2026-03-28', '2026-03-28T18:59:00Z'), 0);
  assert.equal(overdueAt('Europe/Bucharest', '2026-03-28', '2026-03-28T19:01:00Z'), 1);
  assert.equal(overdueAt('Europe/Bucharest', '2026-03-29', '2026-03-29T17:59:00Z'), 0);
  assert.equal(overdueAt('Europe/Bucharest', '2026-03-29', '2026-03-29T18:01:00Z'), 1);
});

test('a task due on an earlier date is overdue all day', () => {
  assert.equal(overdueAt('Europe/Bucharest', '2026-06-09', '2026-06-10T00:30:00Z'), 1);
});

test('Metrics timestamps that Sheets returns as Date objects are sent as ISO text', () => {
  const header = ['timestamp', 'open', 'completed', 'overdue', 'overdue_severity',
    'subtasks_open', 'subtasks_completed'];
  const w = createWorld({
    metricsRows: [header, ['x', 1, 2, 0, 0, 0, 0], ['y', 1, 3, 0, 0, 0, 0]]
  });
  const rows = w.sheet('Metrics').rows;
  rows[1][0] = w.run('new Date(Date.UTC(2026, 5, 1, 9, 30))');
  rows[2][0] = '2026-06-02T09:30:00.000Z';
  const data = w.run('getDashboardData()');
  assert.deepEqual(Array.from(data.rows, (r) => r[0]),
    ['2026-06-01T09:30:00.000Z', '2026-06-02T09:30:00.000Z']);
});

test('doGet renders the page with a title and viewport tag and sets up the trigger', () => {
  const w = createWorld();
  delete w.props.AUTO_SYNC_ENABLED;
  w.run('doGet()');
  assert.equal(w.html.template, 'Index');
  assert.equal(w.html.title, 'Google Tasks Dashboard');
  assert.equal(w.html.meta.viewport, 'width=device-width, initial-scale=1');
  assert.deepEqual(w.triggers, ['ingestTaskMetrics']);
});

test('include returns the content of the named file', () => {
  assert.equal(createWorld().run("include('Styles')"), '<!-- Styles -->');
});
