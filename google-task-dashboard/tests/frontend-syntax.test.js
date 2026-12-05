'use strict';
// The inline frontend scripts must at least parse.
const test = require('node:test');
const assert = require('node:assert/strict');
const { scriptBlock } = require('./support/html-source');

for (const file of ['JavaScript.html', 'Landscape.html']) {
  test(file + ' script parses', () => {
    assert.doesNotThrow(() => new Function(scriptBlock(file)));
  });
}
