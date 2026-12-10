#!/usr/bin/env node
'use strict';
// spec-reminder.js contract. Runs in a throwaway HOME (USERPROFILE too, which os.homedir()
// reads on Windows), so no case writes to the real cache.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HOOK = path.join(__dirname, 'spec-reminder.js');
const REAL_CLAUDE = path.join(__dirname, '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-reminder-'));
const proj = path.join(home, 'proj');
const bare = path.join(home, 'bare');

function write(p, text) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); }
write(path.join(proj, 'qa', 'INDEX.md'), '# QA\n');
write(path.join(proj, 'qa', 'app.md'), [
  '# app', '', '## Key Files', '',
  '- `src/*.js` — app code',
  '- (generated) `gen/state.json` — rewritten by a script',
  '- (no spec) `docs/map.md` — checked elsewhere', '',
].join('\n'));
write(path.join(proj, 'qa', 'brain', 'INDEX.md'), '# brain\n');
write(path.join(proj, 'qa', 'brain', 'recall.md'), '# recall\n\n## Key Files\n\n- `brain/recall.js` — recall\n');
write(path.join(bare, 'src', 'a.js'), '');
write(path.join(proj, '.gitignore'), 'src/ignored.js\n');
spawnSync('git', ['init', '-q', proj]);
// The test process's own home, read before any case redirects HOME for the hook.
const REAL_DIGEST = path.join(os.homedir(), '.claude', 'rinnegan', 'digests', 'spec-reminder-test.json');

function run(payload) {
  const input = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const env = Object.assign({}, process.env, { HOME: home, USERPROFILE: home });
  return spawnSync('node', [HOOK], { input, encoding: 'utf8', env });
}
function edit(file, session, extra) {
  return run(Object.assign({ tool_name: 'Edit', session_id: session, tool_input: { file_path: file } }, extra || {}));
}
function note(r) {
  if (!r.stdout.trim()) return '';
  return JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
}

const cases = [
  ['a covered file gets one note naming its spec', () => {
    const r = edit(path.join(proj, 'src', 'a.js'), 's1');
    assert.strictEqual(r.status, 0);
    assert.match(note(r), /^\[spec\] src\/a\.js is covered by ~\/proj\/qa\/app\.md\./);
  }],
  ['a second file under the same spec in the same session is silent', () => {
    const r = edit(path.join(proj, 'src', 'b.js'), 's1');
    assert.strictEqual(r.status, 0);
    assert.strictEqual(r.stdout, '');
  }],
  ['another session gets its own note', () => {
    assert.match(note(edit(path.join(proj, 'src', 'a.js'), 's2')), /qa\/app\.md/);
  }],
  ['a spec inside a qa folder is named by its path', () => {
    assert.match(note(edit(path.join(proj, 'brain', 'recall.js'), 's1')), /~\/proj\/qa\/brain\/recall\.md/);
  }],
  ['a project with no qa/ is silent', () => {
    assert.strictEqual(edit(path.join(bare, 'src', 'a.js'), 's1').stdout, '');
  }],
  ['editing a spec itself is silent', () => {
    assert.strictEqual(edit(path.join(proj, 'qa', 'app.md'), 's3').stdout, '');
  }],
  ['a file no spec maps is silent', () => {
    assert.strictEqual(edit(path.join(proj, 'other', 'z.txt'), 's3').stdout, '');
  }],
  ['a git-ignored file under a mapped glob is silent', () => {
    assert.strictEqual(edit(path.join(proj, 'src', 'ignored.js'), 's9').stdout, '');
    assert.match(note(edit(path.join(proj, 'src', 'kept.js'), 's9')), /qa\/app\.md/);
  }],
  ['a real digest file is silent although rinnegan/** maps it', () => {
    assert.strictEqual(edit(REAL_DIGEST, 'real2').stdout, '');
  }],
  ['(generated) and (no spec) files are silent', () => {
    assert.strictEqual(edit(path.join(proj, 'gen', 'state.json'), 's4').stdout, '');
    assert.strictEqual(edit(path.join(proj, 'docs', 'map.md'), 's4').stdout, '');
  }],
  ['a ~ path and a cwd-relative path both resolve', () => {
    assert.match(note(edit('~/proj/src/c.js', 's5')), /qa\/app\.md/);
    assert.match(note(edit('src/c.js', 's6', { cwd: proj })), /qa\/app\.md/);
  }],
  ['Write and NotebookEdit payloads are read too', () => {
    assert.match(note(run({ tool_name: 'Write', session_id: 's7', tool_input: { file_path: path.join(proj, 'src', 'n.js') } })), /qa\/app\.md/);
    assert.match(note(run({ tool_name: 'NotebookEdit', session_id: 's8', tool_input: { notebook_path: path.join(proj, 'src', 'n.js') } })), /qa\/app\.md/);
  }],
  ['broken input never blocks', () => {
    for (const p of ['{', '', 'null', JSON.stringify({ tool_name: 'Edit', tool_input: {} })]) {
      const r = run(p);
      assert.strictEqual(r.status, 0);
      assert.strictEqual(r.stdout, '');
    }
  }],
  ['a session id is stripped before it becomes a file name', () => {
    edit(path.join(proj, 'src', 'a.js'), '../../X');
    const dir = path.join(home, '.claude', 'cache', 'hooks', 'spec-reminder');
    assert(fs.existsSync(path.join(dir, 'X.json')));
    assert(!fs.existsSync(path.join(home, '.claude', 'cache', 'X.json')));
    assert(!fs.existsSync(path.join(home, 'X.json')));
  }],
  ['no session id still reminds, every time', () => {
    const f = path.join(proj, 'src', 'a.js');
    assert.match(note(edit(f, undefined)), /qa\/app\.md/);
    assert.match(note(edit(f, undefined)), /qa\/app\.md/);
  }],
  ['the real dotfiles map is used as is', () => {
    const r = edit(path.join(REAL_CLAUDE, 'rinnegan', 'reactive.js'), 'real1');
    assert.match(note(r), /qa\/rinnegan\/recall\.md/);
  }],
];

let failed = 0;
for (const [name, fn] of cases) {
  try { fn(); console.log('PASS ' + name); } catch (e) { failed++; console.error('FAIL ' + name + ': ' + e.message); }
}
fs.rmSync(home, { recursive: true, force: true });
console.log(failed ? failed + ' failed' : 'all ' + cases.length + ' passed');
process.exit(failed ? 1 : 0);
