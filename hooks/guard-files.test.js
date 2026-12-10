#!/usr/bin/env node
const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');

const guard = path.join(__dirname, 'guard-files.js');

function patchFor(file) {
  return `*** Begin Patch\n*** Add File: ${file}\n+secret\n*** End Patch`;
}

const cases = [
  ['safe read', { tool_name: 'Read', tool_input: { file_path: 'README.md' } }, 0, ''],
  ['sensitive write', { tool_name: 'Write', tool_input: { file_path: '~/.ssh/config' } }, 2, 'Cannot write to sensitive file'],
  ['sensitive read warns', { tool_name: 'Read', tool_input: { file_path: '~/.aws/credentials' } }, 0, 'hookSpecificOutput'],
  ['env read warns', { tool_name: 'Read', tool_input: { file_path: '.env' } }, 0, 'hookSpecificOutput'],
  ['env example allowed', { tool_name: 'Read', tool_input: { file_path: '.env.example' } }, 0, ''],
  ['traversal blocks', { tool_name: 'Read', tool_input: { file_path: '../../../secret.txt' } }, 2, 'Path traversal detected'],
  ['system write blocks', { tool_name: 'Write', tool_input: { file_path: '/etc/hosts' } }, 2, 'Cannot write to system path'],
  ['self modification blocks', { tool_name: 'Write', tool_input: { file_path: '~/.claude/hooks/guard.js' } }, 2, 'Cannot modify guard infrastructure'],
  ['apply_patch safe', { tool_name: 'apply_patch', tool_input: { command: patchFor('notes.txt') } }, 0, ''],
  ['apply_patch sensitive blocks', { tool_name: 'apply_patch', tool_input: { command: patchFor('~/.ssh/config') } }, 2, 'Cannot write to sensitive file'],
  ['apply_patch self-mod blocks', { tool_name: 'apply_patch', tool_input: { command: patchFor('~/.claude/hooks/guard-web.js') } }, 2, 'Cannot modify guard infrastructure'],
  ['camelCase file path blocks', { toolName: 'Write', toolInput: { filePath: '~/.ssh/id_rsa' } }, 2, 'Cannot write to sensitive file'],
  ['invalid JSON blocks', '{', 2, 'Invalid hook JSON'],
  ['missing mutating path blocks', { tool_name: 'Write', tool_input: {} }, 2, 'Missing file path'],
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
