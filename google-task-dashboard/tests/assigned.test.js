'use strict';
// Tasks assigned from Docs or Chat: counted, never deleted (that would delete the original).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorld, ago } = require('./support/gas-fakes');

const done = (id, extra) => ({ id, title: id, status: 'completed', completed: ago(100), ...extra });
const assigned = { assignmentInfo: { surfaceType: 'DOCUMENT' } };

test('assigned tasks are counted', () => {
  const w = createWorld({ tasks: [{ id: 'a', status: 'needsAction', ...assigned }] });
  w.run('ingestTaskMetrics()');
  assert.equal(w.lastRow()[1], 1);
});

test('auto-delete keeps old completed assigned tasks and still counts them', () => {
  const w = createWorld({ tasks: [done('mine'), done('theirs', assigned)] });
  w.props.AUTO_DELETE_OLD_ENABLED = 'true';
  w.run('ingestTaskMetrics()');
  assert.deepEqual(w.removed, ['mine']);
  assert.equal(w.lastRow()[2], 2);
});

test('the dry run does not list assigned tasks', () => {
  const w = createWorld({ tasks: [done('theirs', assigned)] });
  w.run('dryRunAutoDelete()');
  assert.match(w.logs.join('\n'), /0 would be deleted/);
});
