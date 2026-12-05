'use strict';
// Sheet compression: pruneDataOlderThan1Year (daily) and downsampleLastYearToHourly.
const test = require('node:test');
const assert = require('node:assert/strict');
const { DAY_MS, HOUR_MS, MINUTE_MS, FIXED_NOW, createWorld } = require('./support/gas-fakes');

const HEADER = ['timestamp', 'open', 'completed', 'overdue', 'overdue_severity',
  'subtasks_open', 'subtasks_completed'];

/** Metrics row at `msAgo` before the fixed clock; `id` goes into `completed`. */
const row = (msAgo, id) => [new Date(FIXED_NOW - msAgo).toISOString(), 0, id, 0, 0, 0, 0];

function worldWith(dataRows) {
  return createWorld({ metricsRows: [HEADER, ...dataRows] });
}

/** `completed` values of the remaining data rows, in sheet order. */
const remainingIds = (w) => w.metricsRows().slice(1).map((r) => r[2]);

test('fewer than 10 rows: both modes refuse and change nothing', () => {
  for (const fn of ['pruneDataOlderThan1Year()', 'downsampleLastYearToHourly()']) {
    const w = worldWith(Array.from({ length: 9 }, (_, i) => row(400 * DAY_MS + i, i)));
    const result = w.run(fn);
    assert.equal(result.success, false, fn);
    assert.match(result.error, /Insufficient rows \(9 total\)/);
    assert.equal(w.metricsRows().length, 10);
  }
});

test('daily prune keeps one row per old calendar day, recent rows untouched', () => {
  const old = (days, hours, id) => row(days * DAY_MS - hours * HOUR_MS, id);
  // 12:00 minus 6h/3h/0h stays on the same UTC day.
  const w = worldWith([
    old(400, -6, 'a1'), old(400, -3, 'a2'), old(400, 0, 'a3'),
    old(399, -6, 'b1'), old(399, -3, 'b2'), old(399, 0, 'b3'),
    old(370, -6, 'c1'), old(370, -3, 'c2'), old(370, 0, 'c3'),
    ...Array.from({ length: 6 }, (_, i) => row(i * MINUTE_MS, 'r' + i))
  ]);
  const result = w.run('pruneDataOlderThan1Year()');
  assert.equal(result.success, true);
  assert.equal(result.totalBefore, 15);
  assert.equal(result.totalRemoved, 6);
  assert.equal(result.totalAfter, 9);
  // The first row of each day in sheet order is kept.
  assert.deepEqual(remainingIds(w), ['a1', 'b1', 'c1', 'r0', 'r1', 'r2', 'r3', 'r4', 'r5']);
});

test('hourly downsample: latest row per age bucket wins, old and bad rows untouched', () => {
  // `minutes` after 12:00 UTC, `days` before the clock.
  const at = (days, minutes, id) => row(days * DAY_MS - minutes * MINUTE_MS, id);
  const w = worldWith([
    // older than a year: left for the daily prune
    at(400, 0, 'y1'), at(400, 10, 'y2'),
    // 7-365 days, 3-hour bucket 12:00-15:00; out of order in the sheet
    at(100, 170, 'h3'), at(100, 10, 'h1'), at(100, 60, 'h2'),
    // 3-7 days, 60-minute bucket 12:00-13:00
    at(5, 5, 'm1'), at(5, 40, 'm2'),
    // last 3 days, 30-minute buckets 11:00-11:30 and 11:30-12:00
    at(0, -55, 'r1'), at(0, -40, 'r2'), at(0, -20, 'r3'),
    ['not a date', 0, 'bad', 0, 0, 0, 0]
  ]);
  const result = w.run('downsampleLastYearToHourly()');
  assert.equal(result.success, true);
  assert.equal(result.totalRemoved, 4);
  assert.deepEqual(remainingIds(w), ['y1', 'y2', 'h3', 'm2', 'r2', 'r3', 'bad']);
});

test('a run that would remove more than 80% aborts without changes', () => {
  const rows = Array.from({ length: 12 }, (_, i) => row(10 * DAY_MS - i * MINUTE_MS, i));
  const w = worldWith(rows);
  const result = w.run('downsampleLastYearToHourly()');
  assert.equal(result.success, false);
  assert.match(result.error, /Would remove 91\.7% of data/);
  assert.equal(w.metricsRows().length, 13);
});

test('nothing to remove reports no cleanup needed', () => {
  const rows = Array.from({ length: 10 }, (_, i) => row((10 + i) * DAY_MS, i));
  for (const fn of ['pruneDataOlderThan1Year()', 'downsampleLastYearToHourly()']) {
    const w = worldWith(rows);
    const result = w.run(fn);
    assert.equal(result.success, true, fn);
    assert.equal(result.message, 'No cleanup needed.');
    assert.equal(w.metricsRows().length, 11);
  }
});

test('a large prune uses one structural call, not one per row', () => {
  const rows = [];
  for (let day = 0; day < 100; day++) {
    for (let h = 0; h < 8; h++) rows.push(row((400 + day) * DAY_MS - h * HOUR_MS, day + ':' + h));
  }
  for (let i = 0; i < 300; i++) rows.push(row(i * MINUTE_MS, 'recent' + i));
  const w = worldWith(rows);
  const result = w.run('pruneDataOlderThan1Year()');
  assert.equal(result.success, true);
  assert.equal(result.totalRemoved, 700);
  assert.equal(result.totalAfter, 400);
  assert.equal(w.sheet('Metrics').structuralCalls, 1);
  assert.equal(w.metricsRows().length, 401); // header + kept rows, no leftover tail
});
