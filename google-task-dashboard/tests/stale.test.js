'use strict';
// The "last snapshot is old" banner.
const test = require('node:test');
const assert = require('node:assert/strict');
const { HOUR_MS, FIXED_NOW, createClock } = require('./support/gas-fakes');
const { scriptBlock, extractFunction, extractConsts } = require('./support/html-source');

const code = scriptBlock('JavaScript.html');

/** @return {string|null} banner text, or null when hidden */
function banner(snapshotAgeHours, options = {}) {
  const { autoSync = true, fetchAgeHours = 0, enabledHoursAgo = null } = options;
  const classes = new Set(['hidden']);
  const elements = {
    toggleAutoTrigger: { checked: autoSync },
    staleBanner: {
      textContent: '',
      classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) }
    }
  };
  new Function('Date', 'document', 'lastSnapshotTime', 'lastSheetFetchTime',
    'autoSyncEnabledTime', `
    ${extractConsts(code, ['STALE_SNAPSHOT_MS'])}
    ${extractFunction(code, 'formatTimeAgo')}
    ${extractFunction(code, 'updateStaleWarning')}
    updateStaleWarning();`)(
    createClock(FIXED_NOW).Date, { getElementById: (id) => elements[id] },
    FIXED_NOW - snapshotAgeHours * HOUR_MS, FIXED_NOW - fetchAgeHours * HOUR_MS,
    enabledHoursAgo === null ? null : FIXED_NOW - enabledHoursAgo * HOUR_MS);
  return classes.has('hidden') ? null : elements.staleBanner.textContent;
}

test('warns when the last snapshot is more than 7 hours old', () => {
  assert.equal(banner(6.5), null);
  assert.match(banner(8), /Last snapshot is 8\.0 hr ago|Last snapshot: 8\.0 hr ago/);
});

test('no warning when auto-sync is off', () => {
  assert.equal(banner(48, { autoSync: false }), null);
});

test('an old page with data that was fresh when fetched does not warn', () => {
  assert.equal(banner(10, { fetchAgeHours: 9 }), null);
});

test('no warning right after auto-sync was switched on', () => {
  assert.equal(banner(48, { enabledHoursAgo: 1 }), null);
  assert.notEqual(banner(48, { enabledHoursAgo: 8 }), null);
});
