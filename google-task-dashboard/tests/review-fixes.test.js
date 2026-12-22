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
