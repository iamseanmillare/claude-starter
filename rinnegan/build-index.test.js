#!/usr/bin/env node
/**
 * build-index.test.js — the output-verification contract for build-index.js
 *
 * Why this exists. `rinnegan-session.sh` runs the script as
 *   node build-index.js >/dev/null 2>&1 && touch build-index.stamp
 * and `statusline.js`'s Systems check reads that stamp as "Systems OK". Exit 0 was therefore the whole
 * health signal, so an empty or malformed index stamped green and looked identical to a
 * good one — the same shape as build-graph-data.js sitting unwired until 2026-08-29 while
 * the tab rendered stale data and never looked broken.
 *
 * The three barriers under test, and what each one alone would miss:
 *   1. pre-write shape check — a bad build never reaches disk, so the last good index
 *      survives. Without it, verification happens after the damage is done.
 *   2. atomic publish — a crash mid-write leaves the draft, not a truncated live index.
 *   3. post-write read-back — proves what a consumer will actually read.
 * Plus the non-obvious one: on failure the fingerprint is DELETED. Declining to write it is
 * not enough, because an earlier good build for the same source data already published a
 * matching fingerprint, so the fast path would accept the index that just failed.
 *
 * Runs the REAL script in a sandbox HOME, so live indexes are never touched.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const RINNEGAN = __dirname;
const SANDBOX = path.join(os.tmpdir(), 'build-index-test-' + process.pid);
const RD = path.join(SANDBOX, '.claude', 'rinnegan');
const CD = path.join(SANDBOX, '.claude', 'cache', 'rinnegan');
const OUTPUTS = ['trigger-index.json', 'graph-index.json'];
const FP = path.join(CD, 'index-fingerprint.txt');

// The script requires ./shared/* relative to itself, so the sandbox needs the real
// module tree. Copying (not symlinking) keeps this working without admin rights.
function seed() {
  fs.rmSync(SANDBOX, { recursive: true, force: true });
  fs.mkdirSync(path.join(RD, 'shared'), { recursive: true });
  fs.mkdirSync(CD, { recursive: true });
  fs.copyFileSync(path.join(RINNEGAN, 'build-index.js'), path.join(RD, 'build-index.js'));
  for (const f of fs.readdirSync(path.join(RINNEGAN, 'shared'))) {
    if (f.endsWith('.js')) fs.copyFileSync(path.join(RINNEGAN, 'shared', f), path.join(RD, 'shared', f));
  }
  fs.writeFileSync(path.join(RD, 'ontology.json'), JSON.stringify({
    concepts: { c1: { name: 'Widget Pipeline', trigger: 'widget, pipeline', related: [] } },
  }));
  fs.writeFileSync(path.join(RD, 'patterns.json'), JSON.stringify({
    patterns: { p1: { name: 'Retry Backoff', trigger: 'retry, backoff', resolution: 'use exponential backoff' } },
  }));
  fs.writeFileSync(path.join(RD, 'references.json'), JSON.stringify({
    references: { r1: { name: 'Deploy Runbook', trigger: 'deploy, runbook' } },
  }));
  fs.writeFileSync(path.join(RD, 'solutions.json'), JSON.stringify({
    solutions: { s1: { name: 'ENOENT on start', trigger: 'enoent, missing module' } },
  }));
}

function run(args) {
  return spawnSync(process.execPath, [path.join(RD, 'build-index.js')].concat(args || []), {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { USERPROFILE: SANDBOX, HOME: SANDBOX }),
  });
}

// Force a specific output to be built wrong, by patching the sandbox copy only.
function sabotage(find, replace) {
  const p = path.join(RD, 'build-index.js');
  const src = fs.readFileSync(p, 'utf8');
  if (src.indexOf(find) < 0) throw new Error('sabotage anchor missing: ' + find);
  fs.writeFileSync(p, src.replace(find, replace));
}

function keys(file) {
  return Object.keys(JSON.parse(fs.readFileSync(path.join(CD, file), 'utf8')));
}

let failed = false;
function check(name, fn) {
  try {
    fn();
    console.log('PASS ' + name);
  } catch (e) {
    failed = true;
    console.log('FAIL ' + name + '\n     ' + e.message);
  }
}
function eq(actual, expected, what) {
  if (actual !== expected) throw new Error(what + ': expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
}

// --- Baseline. Without it, a script that always exited 1 would satisfy every case below.
check('healthy build: exit 0 and both indexes non-empty', () => {
  seed();
  const r = run(['--force']);
  eq(r.status, 0, 'exit code');
  for (const f of OUTPUTS) {
    if (!fs.existsSync(path.join(CD, f))) throw new Error(f + ' was not written');
  }
  if (keys('trigger-index.json').length === 0) throw new Error('trigger index is empty');
  if (!fs.existsSync(FP)) throw new Error('fingerprint not published on a good build');
});

// --- The TF-IDF index went with lookup.js's rare-word tier, which no real lookup ever reached.
check('no tfidf-index.json is written', () => {
  seed();
  eq(run(['--force']).status, 0, 'exit code');
  if (fs.existsSync(path.join(CD, 'tfidf-index.json'))) throw new Error('tfidf-index.json was written');
});

// --- Barrier 1. The property that matters is not "it exits 1", it is "the good index is
// --- still there afterwards" — that is what a post-write-only check cannot give you.
check('empty build: exits 1 AND the previous good index survives', () => {
  seed();
  eq(run(['--force']).status, 0, 'setup build');
  const before = keys('trigger-index.json').length;
  if (before === 0) throw new Error('setup produced an empty index');

  sabotage('const built = {', 'Object.keys(triggerIndex).forEach(function (k) { delete triggerIndex[k]; });\nconst built = {');
  const r = run(['--force']);
  eq(r.status, 1, 'exit code');
  if (r.stderr.indexOf('trigger-index.json') < 0) throw new Error('stderr must name the bad output, got: ' + r.stderr.trim());
  eq(keys('trigger-index.json').length, before, 'index on disk after the failed build');
});

// --- The fingerprint half. This is the case the first cut of the fix got wrong.
check('failed build deletes the fingerprint so the fast path cannot reuse it', () => {
  seed();
  run(['--force']);
  if (!fs.existsSync(FP)) throw new Error('setup did not publish a fingerprint');
  sabotage('const built = {', 'Object.keys(graphIndex).forEach(function (k) { delete graphIndex[k]; });\nconst built = {');
  eq(run(['--force']).status, 1, 'exit code');
  if (fs.existsSync(FP)) throw new Error('fingerprint survived a failed build — the next run would fast-exit on a bad index');
});

// --- The fast path. existsSync cannot tell a whole index from half of one, and a write
// --- interrupted by a crash leaves exactly that: present, non-empty, truncated.
check('truncated index is rebuilt, not accepted by the fast path', () => {
  seed();
  run(['--force']);
  const before = keys('trigger-index.json').length;
  const p = path.join(CD, 'trigger-index.json');

  // Truncate by PROPORTION, never by a fixed byte count. The first cut of this test used
  // slice(0, 200) against a sandbox index of 131 bytes, so it truncated nothing and then
  // passed against the pre-fix script — a green test measuring an uncorrupted file. Assert
  // the sabotage landed before asserting anything about the recovery.
  const whole = fs.readFileSync(p, 'utf8');
  fs.writeFileSync(p, whole.slice(0, Math.floor(whole.length / 2)));
  const half = fs.readFileSync(p, 'utf8');
  if (half.length >= whole.length) throw new Error('setup failed: file was not truncated');
  let stillParses = true;
  try { JSON.parse(half); } catch (e) { stillParses = false; }
  if (stillParses) throw new Error('setup failed: truncated file still parses, so nothing is being tested');

  const r = run([]); // no --force: must decide for itself that the cache is unusable
  eq(r.status, 0, 'exit code');
  eq(keys('trigger-index.json').length, before, 'index should be rebuilt to full size');
});

check('missing index is rebuilt even when the fingerprint still matches', () => {
  seed();
  run(['--force']);
  const before = keys('graph-index.json').length;
  fs.rmSync(path.join(CD, 'graph-index.json'));
  eq(run([]).status, 0, 'exit code');
  eq(keys('graph-index.json').length, before, 'graph index');
});

// --- The floor must be conditional on input, or a legitimately empty brain reads as
// --- corruption and the check becomes noise everyone learns to ignore.
check('genuinely empty source data is not reported as a failure', () => {
  seed();
  for (const f of ['ontology.json', 'patterns.json', 'references.json', 'solutions.json']) {
    const shell = f.replace('.json', '');
    const key = shell === 'ontology' ? 'concepts' : shell;
    fs.writeFileSync(path.join(RD, f), JSON.stringify({ [key]: {} }));
  }
  const r = run(['--force']);
  eq(r.status, 0, 'exit code — an empty index is the correct output for no input');
});

// --- solutions.json is optional, but only when absent. A file that exists and does not
// --- parse used to be read as empty: every solution left the indexes while the
// --- build exited 0 and stamped green.
check('corrupt solutions.json fails the build and the previous index survives', () => {
  seed();
  eq(run(['--force']).status, 0, 'setup build');
  const before = keys('trigger-index.json').length;
  if (keys('trigger-index.json').indexOf('enoent on start') < 0) throw new Error('setup: the solution was not indexed');

  const p = path.join(RD, 'solutions.json');
  const whole = fs.readFileSync(p, 'utf8');
  fs.writeFileSync(p, whole.slice(0, Math.floor(whole.length / 2)));
  let stillParses = true;
  try { JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { stillParses = false; }
  if (stillParses) throw new Error('setup failed: truncated solutions.json still parses, so nothing is being tested');

  const r = run(['--force']);
  eq(r.status, 1, 'exit code');
  if (r.stderr.indexOf('solutions.json') < 0) throw new Error('stderr must name solutions.json, got: ' + r.stderr.trim());
  eq(keys('trigger-index.json').length, before, 'index on disk after the failed build');
  if (fs.existsSync(FP)) throw new Error('fingerprint survived a failed build');
});

// --- The other half: an absent file is a fresh install, not corruption. Without this case
// --- a fix that failed on any read error would pass the one above.
check('missing solutions.json still builds', () => {
  seed();
  fs.rmSync(path.join(RD, 'solutions.json'));
  eq(run(['--force']).status, 0, 'exit code');
});

// --- Atomic publish. A draft left behind is invisible debris that hides a write that
// --- never landed; atomic-write.js exists because one sat in cache/rinnegan for 5 weeks.
check('no .tmp drafts are left behind by a successful build', () => {
  seed();
  run(['--force']);
  const strays = fs.readdirSync(CD).filter((f) => f.indexOf('.tmp.') > -1);
  eq(strays.length, 0, 'stray drafts: ' + strays.join(', '));
});

check('no .tmp drafts are left behind by a failed build', () => {
  seed();
  run(['--force']);
  sabotage('const built = {', 'Object.keys(triggerIndex).forEach(function (k) { delete triggerIndex[k]; });\nconst built = {');
  run(['--force']);
  const strays = fs.readdirSync(CD).filter((f) => f.indexOf('.tmp.') > -1);
  eq(strays.length, 0, 'stray drafts: ' + strays.join(', '));
});

fs.rmSync(SANDBOX, { recursive: true, force: true });
console.log(failed ? '\nFAILED' : '\nAll build-index tests passed');
process.exit(failed ? 1 : 0);
