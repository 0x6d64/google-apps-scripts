'use strict';
// Work that must not run twice at once: default trigger setup and the first-load fill.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorld } = require('./support/gas-fakes');

test('default trigger setup installs one trigger, however often it runs', () => {
  const w = createWorld();
  delete w.props.AUTO_SYNC_ENABLED;
  w.run('ensureAutoSyncDefault_()');
  w.run('ensureAutoSyncDefault_()');
  assert.deepEqual(w.triggers, ['ingestTaskMetrics']);
  assert.equal(w.props.AUTO_SYNC_ENABLED, 'true');
});

test('a second tab that finishes the setup while we wait does not add a trigger', () => {
  const w = createWorld();
  delete w.props.AUTO_SYNC_ENABLED;
  w.onTryLock = () => {
    w.props.AUTO_SYNC_ENABLED = 'true';
    w.triggers.push('ingestTaskMetrics');
  };
  w.run('ensureAutoSyncDefault_()');
  assert.deepEqual(w.triggers, ['ingestTaskMetrics']);
});

test('if the lock is busy the setup is skipped without an error', () => {
  const w = createWorld();
  delete w.props.AUTO_SYNC_ENABLED;
  w.lockHeldByOther = true;
  w.run('ensureAutoSyncDefault_()');
  assert.deepEqual(w.triggers, []);
});

test('nothing is locked when the setup is already complete', () => {
  const w = createWorld();
  w.triggers.push('ingestTaskMetrics');
  w.onTryLock = () => { throw new Error('should not lock'); };
  w.run('ensureAutoSyncDefault_()');
});

test('first-load fill writes one row even if another run filled the sheet meanwhile', () => {
  const w = createWorld({ tasks: [{ id: 'a', title: 'a', status: 'needsAction' }] });
  w.onTryLock = () => {
    w.onTryLock = null;
    w.sheet('Metrics').appendRow([new Date().toISOString(), 1, 0, 0, 0, 0, 0]);
  };
  w.run('getDashboardData()');
  assert.equal(w.metricsRows().length, 2);
});

test('syncNow on an empty sheet does not take the lock twice', () => {
  const w = createWorld({ tasks: [{ id: 'a', title: 'a', status: 'needsAction' }] });
  const result = w.run('syncNow()');
  assert.equal(result.success, true);
  assert.equal(w.metricsRows().length, 2); // header and one snapshot, no second ingest
});

test('first-load fill reports a busy lock instead of writing', () => {
  const w = createWorld();
  w.lockHeldByOther = true;
  assert.throws(() => w.run('getDashboardData()'), /already running/);
  assert.equal(w.metricsRows().length, 1); // header only, no snapshot
});
