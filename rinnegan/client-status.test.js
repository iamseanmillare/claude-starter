#!/usr/bin/env node
// client-status.js in a throwaway HOME: --check on planted faults and a clean folder, and the
// session-start block's decisions.md size line.
var fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
var run = require('child_process').spawnSync;
var home = fs.mkdtempSync(path.join(os.tmpdir(), 'client-status-'));
var script = path.join(__dirname, 'client-status.js');
function client(name, status, decisions) {
  var dir = path.join(home, 'projects', 'clients', name);
  fs.mkdirSync(path.join(dir, 'context', 'log'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'context', 'log', 'real.md'), 'x');
  if (status !== null) fs.writeFileSync(path.join(dir, 'context', 'status.md'), status);
  if (decisions) fs.writeFileSync(path.join(dir, 'context', 'decisions.md'), decisions);
  return dir;
}
function check(dir) { return run('node', [script, '--check', dir], { encoding: 'utf8', env: Object.assign({}, process.env, { HOME: home }) }); }
try {
  var link = ' — [2026-01-01](log/real.md)';
  var bad = client('bad', ['## P', '**In progress**', '- ' + 'x'.repeat(251), '- ' + 'x'.repeat(250) + link,
    '- a (due 2020-01-01) [2026-01-01](log/gone.md)', '- a (due 2020-01-01)', '**Later**', '- odd', '**Parked**', '- wait',
    '- wait (after: y)', '**Waiting on Bo**', '- z', '**Keep in mind**', '- ' + 'x'.repeat(300), '## Q', '- none'].join('\n'), '## P\n- d [log](log/gone2.md)\n- e' + link);
  assert.deepStrictEqual(check(bad).stdout.trim().split('\n'), [
    'status.md:3 TOO LONG (251 characters, limit 250)',
    'status.md:5 BROKEN LINK (log/gone.md)',
    'status.md:8 UNKNOWN LABEL (Later)',
    'status.md:10 PARKED, NO UNBLOCKER',
    'status.md:17 UNKNOWN LABEL (none)',
    'decisions.md:2 BROKEN LINK (log/gone2.md)',
  ]);
  assert.strictEqual(check(client('good', '## P\n**In progress**\n- a' + link)).stdout, 'clean\n');
  assert.strictEqual(check(client('empty', null)).status, 1);
  var block = function(decisions, status) {
    var dir = client('size', status || '## P\n**In progress**\n- a' + link, decisions);
    return run('node', [script, dir], { encoding: 'utf8', env: Object.assign({}, process.env, { HOME: home, CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS: '1000' }) }).stdout;
  };
  assert.ok(!/too big/.test(block('- small')));
  assert.ok(/\n  decisions\.md is too big to read whole \(~2000 tokens, read cap 1000\)/.test(block('x'.repeat(4400))));
  assert.ok(/too big/.test(block('x'.repeat(4400), '## P\n')), 'a client with no tasks still gets the line');
  assert.strictEqual(block('- small', '## P\n'), '');
  console.log('client-status: all passed');
} finally { fs.rmSync(home, { recursive: true, force: true }); }
