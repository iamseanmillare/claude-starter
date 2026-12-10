#!/usr/bin/env node
/**
 * atomic-write.test.js — covers the rename retry path added after an orphaned
 * .tmp from a failed rename was found in cache/rinnegan.
 *
 * Run: node rinnegan/shared/atomic-write.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const atomicWrite = require('./atomic-write');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-write-test-'));
const realRename = fs.renameSync;
let failed = false;

function check(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (err) {
    failed = true;
    console.error(`FAIL ${name}: ${err.message}`);
  } finally {
    fs.renameSync = realRename;
  }
}

// Fails the first `failCount` renames with `code`, then delegates to the real one.
function stubRename(failCount, code) {
  const state = { attempts: 0 };
  fs.renameSync = function (from, to) {
    state.attempts++;
    if (state.attempts <= failCount) {
      const err = new Error(`stubbed ${code}`);
      err.code = code;
      throw err;
    }
    return realRename(from, to);
  };
  return state;
}

function strays() {
  return fs.readdirSync(dir).filter((f) => f.includes('.tmp.'));
}

check('object is written as pretty JSON with trailing newline', () => {
  const f = path.join(dir, 'obj.json');
  atomicWrite(f, { b: 2, a: 1 });
  assert.strictEqual(fs.readFileSync(f, 'utf8'), JSON.stringify({ b: 2, a: 1 }, null, 2) + '\n');
});

check('string data is written through unchanged', () => {
  const f = path.join(dir, 'raw.txt');
  atomicWrite(f, 'no trailing newline added');
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'no trailing newline added');
});

check('output is byte-identical to the pre-hardening implementation', () => {
  const payload = { _meta: { updated: '2026-09-08' }, patterns: { k: { trigger: ['a b', 'c'] } } };
  const legacy = path.join(dir, 'legacy.json');
  const tmp = legacy + '.legacy';
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n'); // old body, verbatim
  realRename(tmp, legacy);

  const current = path.join(dir, 'current.json');
  atomicWrite(current, payload);
  assert.deepStrictEqual(fs.readFileSync(current), fs.readFileSync(legacy));
});

check('successful write leaves no .tmp behind', () => {
  atomicWrite(path.join(dir, 'clean.json'), { ok: true });
  assert.deepStrictEqual(strays(), []);
});

check('overwrites an existing file', () => {
  const f = path.join(dir, 'over.json');
  atomicWrite(f, { v: 1 });
  atomicWrite(f, { v: 2 });
  assert.strictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).v, 2);
});

check('retries EPERM and eventually lands the write', () => {
  const f = path.join(dir, 'eperm.json');
  const state = stubRename(2, 'EPERM');
  atomicWrite(f, { recovered: true });
  assert.strictEqual(state.attempts, 3, `expected 3 rename attempts, got ${state.attempts}`);
  assert.strictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).recovered, true);
  assert.deepStrictEqual(strays(), []);
});

check('retries EBUSY too', () => {
  const f = path.join(dir, 'ebusy.json');
  const state = stubRename(1, 'EBUSY');
  atomicWrite(f, { recovered: true });
  assert.strictEqual(state.attempts, 2);
  assert.strictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).recovered, true);
});

check('gives up after the backoff budget, throws, and cleans up the draft', () => {
  const f = path.join(dir, 'giveup.json');
  const state = stubRename(Infinity, 'EPERM');
  assert.throws(() => atomicWrite(f, { lost: true }), /EPERM/);
  assert.strictEqual(state.attempts, 7, `expected 7 attempts (1 + 6 retries), got ${state.attempts}`);
  assert.strictEqual(fs.existsSync(f), false, 'destination must not exist after a failed write');
  assert.deepStrictEqual(strays(), [], 'no orphaned .tmp may survive a give-up');
});

check('non-retryable error fails fast without burning the backoff', () => {
  const f = path.join(dir, 'enoent.json');
  const state = stubRename(Infinity, 'ENOENT');
  assert.throws(() => atomicWrite(f, { x: 1 }), /ENOENT/);
  assert.strictEqual(state.attempts, 1, `expected 1 attempt, got ${state.attempts}`);
  assert.deepStrictEqual(strays(), []);
});

check('give-up path costs the full backoff budget and no more', () => {
  const f = path.join(dir, 'timing.json');
  stubRename(Infinity, 'EBUSY');
  const start = process.hrtime.bigint();
  assert.throws(() => atomicWrite(f, { x: 1 }));
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  assert.ok(ms >= 1900, `expected >=1905ms of backoff, got ${Math.round(ms)}ms`);
  assert.ok(ms < 4000, `backoff should stay bounded, got ${Math.round(ms)}ms`);
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(failed ? '\nFAILED' : '\nAll atomic-write tests passed');
process.exit(failed ? 1 : 0);
