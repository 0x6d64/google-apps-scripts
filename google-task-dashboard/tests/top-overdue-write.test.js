'use strict';
// Top Overdue is replaced in one write, so a page load never sees it empty.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorld, ago } = require('./support/gas-fakes');

const overdue = (id) => ({ id, title: id, status: 'needsAction', due: ago(3) });

for (const remaining of [1, 0]) {
  test('shrinking from 3 overdue tasks to ' + remaining + ' leaves no old rows', () => {
    const w = createWorld({ tasks: [overdue('a'), overdue('b'), overdue('c')] });
    w.run('ingestTaskMetrics()');
    const sheet = w.sheet('Top Overdue');
    let clears = 0;
    const getRange = sheet.getRange;
    sheet.getRange = (...args) => {
      const range = getRange(...args);
      const clearContent = range.clearContent;
      range.clearContent = () => { clears++; clearContent(); };
      return range;
    };
    w.tasks = w.tasks.slice(0, remaining);
    w.run('ingestTaskMetrics()');
    assert.equal(clears, 0);
    assert.equal(w.run('getDashboardData()').topOverdueTasksTopX.length, remaining);
    assert.equal(sheet.getLastRow(), remaining + 1);
  });
}
