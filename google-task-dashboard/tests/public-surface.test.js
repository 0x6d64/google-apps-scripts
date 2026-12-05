'use strict';
// Every top-level function without a trailing underscore can be called from the page
// with any arguments, so the public set must stay small and deliberate.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createWorld } = require('./support/gas-fakes');

const PUBLIC = [
  'doGet', 'include', 'getDashboardData', 'syncNow', 'ingestTaskMetrics',
  'setTriggerEnabled', 'setAutoDeleteEnabled', 'pruneDataOlderThan1Year',
  'downsampleLastYearToHourly', 'getScriptProjectId', 'getBuildInfo', 'dryRunAutoDelete'
];

test('only the intended functions are public', () => {
  const found = [];
  for (const file of ['Code.js', 'Version.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'webhook', file), 'utf8');
    for (const m of source.matchAll(/^function (\w+)/gm)) {
      if (!m[1].endsWith('_')) found.push(m[1]);
    }
  }
  assert.deepEqual(found.sort(), PUBLIC.slice().sort());
});

test('switches reject anything but a boolean', () => {
  const w = createWorld();
  for (const bad of ['false', 'true', 1, 0, null, undefined]) {
    assert.throws(() => w.run('setAutoDeleteEnabled(' + JSON.stringify(bad) + ')'), /true or false/);
    assert.throws(() => w.run('setTriggerEnabled(' + JSON.stringify(bad) + ')'), /true or false/);
  }
  assert.equal(w.props.AUTO_DELETE_OLD_ENABLED, undefined);
  assert.equal(w.run('setAutoDeleteEnabled(true)'), true);
  assert.equal(w.run('setAutoDeleteEnabled(false)'), false);
});
