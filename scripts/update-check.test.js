#!/usr/bin/env node
// Tests update-check.js on throwaway git repos: no upstream, upstream ahead, unreachable upstream, merged, and copies made with GitHub's "Use this template".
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

// A copy made with "Use this template": the starter's files at commit two, as one new commit.
function template(name, content) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir); git(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'f'), content); git(dir, 'add', 'f'); git(dir, 'commit', '-q', '-m', 'Initial commit');
  fs.writeFileSync(path.join(dir, 'mine'), 'my own file'); git(dir, 'add', 'mine'); git(dir, 'commit', '-q', '-m', 'mine');
  git(dir, 'remote', 'add', 'upstream', starter);
  return dir;
}

check('template copy: counts only newer starter commits, changes nothing of the user\'s, then merges', () => {
  const dir = template('template', 'two');
  const head = git(dir, 'rev-parse', 'HEAD');
  run(dir, '--refresh');
  assert(run(dir, '--alerts').startsWith('UPDATE: 1 setup change waiting'), run(dir, '--alerts'));
  assert.strictEqual(git(dir, 'rev-parse', 'HEAD'), head);
  assert.strictEqual(git(dir, 'status', '--porcelain', '--untracked-files=no'), '');
  git(dir, 'merge', '-q', '--no-edit', 'upstream/main');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'f'), 'utf8'), 'three: "quoted" title');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'mine'), 'utf8'), 'my own file');
  assert.strictEqual(run(dir, '--alerts'), '');
});

check('template copy: after a push, a fresh clone takes the next update without a link', () => {
  const bare = path.join(tmp, 'bare.git'), again = path.join(tmp, 'again');
  cp.execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare], { env });
  git(path.join(tmp, 'template'), 'push', '-q', bare, 'main');
  cp.execFileSync('git', ['clone', '-q', bare, again], { env });
  git(bare, 'fsck');
  fs.writeFileSync(path.join(starter, 'f'), 'four'); git(starter, 'commit', '-q', '-am', 'four');
  git(again, 'remote', 'add', 'upstream', starter); git(again, 'fetch', '-q', 'upstream');
  assert.strictEqual(git(again, 'replace', '-l'), '');
  git(again, 'merge', '-q', '--no-edit', 'upstream/main');
  assert.strictEqual(fs.readFileSync(path.join(again, 'f'), 'utf8'), 'four');
});

check('first commit matches no starter version: --link says so, exits 1 and links nothing', () => {
  const dir = template('other', 'never shipped');
  run(dir, '--refresh');
  const r = cp.spawnSync(process.execPath, [SCRIPT, '--link', '--dir', dir], { encoding: 'utf8', env });
  assert.strictEqual(r.status, 1);
  assert(r.stdout.startsWith('no starter version has the same files'), r.stdout);
  assert.strictEqual(git(dir, 'replace', '-l'), '');
});

// Let the detached refresh from the unreachable case finish before cleanup.
const lock = path.join(user, 'cache', 'update-check', 'refresh.lock');
for (let i = 0; i < 50 && fs.existsSync(lock); i++) cp.execFileSync(process.execPath, ['-e', 'setTimeout(()=>{},100)']);
fs.rmSync(tmp, { recursive: true, force: true });
if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all passed');
