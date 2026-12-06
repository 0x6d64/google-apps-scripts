'use strict';
// Top Overdue list: how many tasks reach the page, and how the page labels them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createWorld } = require('./support/gas-fakes');

const webhook = (file) => fs.readFileSync(path.join(__dirname, '..', 'webhook', file), 'utf8');

test('the page gets up to 10 top overdue tasks, most severe first', () => {
  const tasks = Array.from({ length: 12 }, (_, i) => ({
    id: 't' + i,
    title: 'task ' + i,
    status: 'needsAction',
    due: new Date(Date.UTC(2026, 5, 1 + i)).toISOString() // earlier due date = more severe
  }));
  const w = createWorld({ tasks });
  assert.equal(w.run('ingestTaskMetrics()').success, true);
  const shown = Array.from(w.run('getTopOverdueTasksForDisplay_()'));
  assert.equal(shown.length, 10);
  assert.equal(shown[0].taskId, 't0');
  assert.ok(shown[0].severity >= shown[9].severity);
});

test('top overdue rows show a "Severity" label, not a square-root symbol', () => {
  const page = webhook('JavaScript.html');
  const start = page.indexOf('function renderTopOverdueTasks');
  const renderer = page.slice(start, page.indexOf('function escapeHtml', start));
  assert.match(renderer, /Severity \$\{severity\.toFixed\(1\)\}/);
  assert.ok(!renderer.includes('√'));
  assert.ok(!webhook('Index.html').includes('Backlog debt (√'));
});

test('the "more" button exists and starts hidden', () => {
  assert.match(webhook('Index.html'), /id="topOverdueMore" class="btn-more hidden"/);
});

test('task links are only rendered for https google.com addresses', () => {
  const { scriptBlock, extractFunction } = require('./support/html-source');
  const vm = require('node:vm');
  const code = extractFunction(scriptBlock('JavaScript.html'), 'safeTaskLink');
  const safeTaskLink = vm.runInNewContext(code + '; safeTaskLink', { URL });
  assert.equal(safeTaskLink('https://tasks.google.com/task/abc'), 'https://tasks.google.com/task/abc');
  for (const bad of ['', undefined, 'javascript:alert(1)', 'http://tasks.google.com/x',
    'https://evilgoogle.com/x', 'https://google.com.evil.com/x']) {
    assert.equal(safeTaskLink(bad), '', String(bad));
  }
});
