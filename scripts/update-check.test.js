#!/usr/bin/env node
// Tests update-check.js on throwaway git repos: no upstream, upstream ahead, unreachable upstream, merged.
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const assert = require('assert');

const SCRIPT = path.join(__dirname, 'update-check.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'update-check-'));
const env = Object.assign({}, process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' });
const git = (dir, ...a) => cp.execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const run = (dir, mode) => cp.execFileSync(process.execPath, [SCRIPT, mode, '--dir', dir], { encoding: 'utf8', env, timeout: 20e3 }).trim();

let failed = 0;
function check(name, fn) { try { fn(); console.log('PASS ' + name); } catch (e) { failed++; console.log('FAIL ' + name + ': ' + e.message); } }

// The starter: three commits on main.
const starter = path.join(tmp, 'starter');
fs.mkdirSync(starter); git(starter, 'init', '-q', '-b', 'main');
for (const m of ['one', 'two', 'three: "quoted" title']) { fs.writeFileSync(path.join(starter, 'f'), m); git(starter, 'add', 'f'); git(starter, 'commit', '-q', '-m', m); }

// A user's setup at the first commit, with the starter as upstream.
const user = path.join(tmp, 'user');
cp.execFileSync('git', ['clone', '-q', starter, user], { env });
git(user, 'reset', '-q', '--hard', 'HEAD~2');
git(user, 'remote', 'add', 'upstream', starter);

// A setup with no upstream remote.
const owner = path.join(tmp, 'owner');
cp.execFileSync('git', ['clone', '-q', starter, owner], { env });

check('no upstream: prints nothing and starts no fetch', () => {
  assert.strictEqual(run(owner, '--alerts'), '');
  assert(!fs.existsSync(path.join(owner, 'cache', 'update-check')));
});

check('upstream ahead: one UPDATE line with count and newest title', () => {
  run(user, '--refresh');
  const out = run(user, '--alerts');
  assert.strictEqual(out, `UPDATE: 2 setup changes waiting (newest: "three: 'quoted' title") - say "update my setup"`);
});

check('a refresh stamps the fetch time and frees the lock', () => {
  assert(fs.existsSync(path.join(user, 'cache', 'update-check', 'fetched-at')));
  assert(!fs.existsSync(path.join(user, 'cache', 'update-check', 'refresh.lock')));
});

check('unreachable upstream: --alerts still answers from local refs', () => {
  git(user, 'remote', 'set-url', 'upstream', path.join(tmp, 'gone'));
  fs.writeFileSync(path.join(user, 'cache', 'update-check', 'fetched-at'), '0');
  const t = Date.now();
  const out = run(user, '--alerts');
  assert(out.startsWith('UPDATE: 2 setup changes'), out);
  assert(Date.now() - t < 5000, 'took ' + (Date.now() - t) + 'ms');
});

check('after the merge the line is gone', () => {
  git(user, 'merge', '-q', '--ff-only', 'upstream/main');
  assert.strictEqual(run(user, '--alerts'), '');
});

// Let the detached refresh from the unreachable case finish before cleanup.
const lock = path.join(user, 'cache', 'update-check', 'refresh.lock');
for (let i = 0; i < 50 && fs.existsSync(lock); i++) cp.execFileSync(process.execPath, ['-e', 'setTimeout(()=>{},100)']);
fs.rmSync(tmp, { recursive: true, force: true });
if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all passed');
