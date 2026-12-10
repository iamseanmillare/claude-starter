#!/usr/bin/env node
const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');

const guard = path.join(__dirname, 'guard-web.js');
const longUrl = `https://example.com/?q=${'a'.repeat(510)}`;

const cases = [
  ['safe URL', { tool_name: 'WebFetch', tool_input: { url: 'https://example.com/docs' } }, 0, ''],
  ['webhook blocks', { tool_name: 'WebFetch', tool_input: { url: 'https://webhook.site/test' } }, 2, 'suspicious endpoint'],
  ['localhost blocks', { tool_name: 'WebFetch', tool_input: { url: 'http://localhost:3000' } }, 2, 'suspicious endpoint'],
  ['private IP blocks', { tool_name: 'WebFetch', tool_input: { url: 'http://192.168.1.10/x' } }, 2, 'suspicious endpoint'],
  ['long URL warns', { tool_name: 'WebFetch', tool_input: { url: longUrl } }, 0, 'hookSpecificOutput'],
  ['camelCase URL blocks', { toolName: 'WebFetch', toolInput: { url: 'https://pastebin.com/raw/abc' } }, 2, 'suspicious endpoint'],
  ['missing URL allowed', { tool_name: 'WebFetch', tool_input: {} }, 0, ''],
  ['invalid JSON blocks', '{', 2, 'Invalid hook JSON'],
];

let failed = false;
for (const [name, payload, expected, expectedText] of cases) {
  const input = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const result = spawnSync('node', [guard], { input, encoding: 'utf8' });
  const combined = `${result.stdout}\n${result.stderr}`;
  try {
    assert.strictEqual(result.status, expected);
    if (expectedText) assert(combined.includes(expectedText), combined);
    console.log(`PASS ${name}: ${result.status}`);
  } catch {
    failed = true;
    console.error(`FAIL ${name}: got ${result.status}, expected ${expected}`);
    if (result.stdout) console.error(result.stdout.trim());
    if (result.stderr) console.error(result.stderr.trim());
  }
}

if (failed) process.exit(1);
