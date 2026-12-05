'use strict';
// Pulls inline script code out of the webhook/*.html files.
const fs = require('node:fs');
const path = require('node:path');

const WEBHOOK_DIR = path.join(__dirname, '..', '..', 'webhook');

/** Code inside the last <script>...</script> block of a webhook HTML file. */
function scriptBlock(fileName) {
  const src = fs.readFileSync(path.join(WEBHOOK_DIR, fileName), 'utf8');
  const start = src.lastIndexOf('<script>');
  const end = src.lastIndexOf('</script>');
  if (start === -1 || end < start) throw new Error('No <script> block in ' + fileName);
  return src.slice(start + '<script>'.length, end);
}

/** Source of `function name(...) {...}`, found by brace matching. */
function extractFunction(code, name) {
  const start = code.indexOf('function ' + name + '(');
  if (start === -1) throw new Error('Function not found: ' + name);
  let depth = 0;
  for (let i = code.indexOf('{', start); i < code.length; i++) {
    if (code[i] === '{') depth++;
    if (code[i] === '}' && --depth === 0) return code.slice(start, i + 1);
  }
  throw new Error('Unbalanced braces in ' + name);
}

/** Single-line `const NAME = ...;` declarations for the given names. */
function extractConsts(code, names) {
  return names.map((name) => {
    const match = code.match(new RegExp('const ' + name + ' = [^;]+;'));
    if (!match) throw new Error('Constant not found: ' + name);
    return match[0];
  }).join('\n');
}

module.exports = { scriptBlock, extractFunction, extractConsts };
