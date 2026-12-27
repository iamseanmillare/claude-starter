#!/usr/bin/env node
// The --background contract, in a throwaway HOME with no memory entries (so no model is loaded).
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process'), assert = require('assert');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'build-emb-'));
const R = path.join(HOME, '.claude', 'rinnegan'), CACHE = path.join(HOME, '.claude', 'cache', 'rinnegan');
const INDEX = path.join(CACHE, 'embeddings.json'), MARK = path.join(CACHE, 'embeddings-build.pid');
fs.mkdirSync(R, { recursive: true }); fs.mkdirSync(CACHE, { recursive: true });
for (const f of ['build-embeddings.js', 'embed.js', 'shared']) fs.cpSync(path.join(__dirname, f), path.join(R, f), { recursive: true });
const bg = () => cp.spawnSync(process.execPath, [path.join(R, 'build-embeddings.js'), '--background'], { env: { ...process.env, HOME, USERPROFILE: HOME } }).status;
const wait = (ok) => { for (let i = 0; i < 100 && !ok(); i++) cp.spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},100)']); return ok(); };
const mark = (pid, ageMs) => { fs.writeFileSync(MARK, String(pid)); const t = new Date(Date.now() - ageMs); fs.utimesSync(MARK, t, t); };
const DEAD = cp.spawnSync(process.execPath, ['-e', '']).pid;
let failed = 0;
const check = (name, fn) => { try { fn(); console.log('PASS ' + name); } catch (e) { failed++; console.log('FAIL ' + name + ': ' + e.message); } };

check('a background build returns 0, writes the index and removes its marker', () => {
  assert.strictEqual(bg(), 0);
  assert.ok(wait(() => fs.existsSync(INDEX) && !fs.existsSync(MARK)));
});
check('a build still running is left alone', () => {
  fs.rmSync(INDEX); mark(process.pid, 60e3);
  assert.strictEqual(bg(), 0);
  assert.strictEqual(fs.readFileSync(MARK, 'utf8'), String(process.pid));
  assert.ok(!fs.existsSync(INDEX));
});
check('a marker left by a dead build returns 1 once, and the retry succeeds', () => {
  mark(DEAD, 60e3);
  assert.strictEqual(bg(), 1);
  assert.ok(wait(() => fs.existsSync(INDEX) && !fs.existsSync(MARK)));
  assert.strictEqual(bg(), 0);
  assert.ok(wait(() => !fs.existsSync(MARK)));
});
check('an hour-old marker counts as failed even if its pid is alive', () => {
  mark(process.pid, 61 * 60e3);
  assert.strictEqual(bg(), 1);
  assert.ok(wait(() => !fs.existsSync(MARK)));
});
check('a build that fails keeps its marker, so the next start reports it', () => {
  fs.rmSync(INDEX); fs.mkdirSync(path.join(INDEX, 'x'), { recursive: true }); // the final rename cannot land
  assert.strictEqual(bg(), 0);
  const pid = Number(fs.readFileSync(MARK, 'utf8'));
  assert.ok(wait(() => { try { process.kill(pid, 0); return false; } catch (e) { return true; } }));
  mark(pid, 60e3);
  assert.strictEqual(bg(), 1);
});
cp.spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},1500)']);
fs.rmSync(HOME, { recursive: true, force: true });
console.log(failed ? failed + ' failed' : 'all passed');
process.exit(failed ? 1 : 0);
