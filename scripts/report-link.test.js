#!/usr/bin/env node
// Tests report-link.js: every GitHub address form becomes the same issue link, fields match the forms.
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const assert = require('assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'report-link-'));
const file = path.join(tmp, 'r.json');
const link = (report, repo) => {
  fs.writeFileSync(file, JSON.stringify(report));
  return cp.execFileSync(process.execPath, [path.join(__dirname, 'report-link.js'), file, '--repo', repo], { encoding: 'utf8' }).trim();
};
const help = { kind: 'help', title: 'npm step fails', what: 'Ran the install', error: 'npm ERR! code ENOENT', tried: 'Re-ran npm install', setup: 'a1b2c3d, Windows 11' };

let failed = 0;
function check(name, fn) { try { fn(); console.log('PASS ' + name); } catch (e) { failed++; console.log('FAIL ' + name + ': ' + e.message); } }

for (const repo of ['https://someone@github.com/owner/claude-starter.git', 'https://github.com/owner/claude-starter', 'git@github.com:owner/claude-starter.git', 'ssh://git@github.com/owner/claude-starter.git']) {
  check('address form ' + repo, () => assert(link(help, repo).startsWith('https://github.com/owner/claude-starter/issues/new?'), link(help, repo)));
}
check('a Need help link opens need-help.yml with its field ids', () => {
  const q = new URL(link(help, 'git@github.com:o/r.git')).searchParams;
  assert.strictEqual(q.get('template'), 'need-help.yml');
  assert.strictEqual(q.get('title'), '[Need help] npm step fails');
  const ids = [...fs.readFileSync(path.join(__dirname, '..', '.github', 'ISSUE_TEMPLATE', 'need-help.yml'), 'utf8').matchAll(/^\s+id: (\S+)/gm)].map(m => m[1]);
  for (const id of ids) assert(q.get(id), 'field ' + id + ' not filled');
});
check('a Fixed it link opens fixed-it.yml and fills fix, not tried', () => {
  const q = new URL(link({ ...help, kind: 'fixed', fix: 'set PATH', tried: undefined }, 'git@github.com:o/r.git')).searchParams;
  assert.strictEqual(q.get('template'), 'fixed-it.yml');
  assert.strictEqual(q.get('fix'), 'set PATH');
  assert.strictEqual(q.get('tried'), null);
});

fs.rmSync(tmp, { recursive: true, force: true });
if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all passed');
