#!/usr/bin/env node
/**
 * sync-projects.test.js — projects.json is never left half-written
 *
 * projects.json is read on every prompt, and shared/detect-project.js treats an unreadable
 * file as "no projects" without a word. A write cut short in place (a hook timeout kill)
 * leaves it torn, so it must be written through atomic-write. The shim below simulates the
 * kill: any write aimed straight at projects.json lands half its content and throws.
 *
 * Runs sync-projects.js in a sandbox home (node's os.homedir() reads USERPROFILE on
 * Windows). SYNC=<path> runs another copy of the script.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');

const SYNC = process.env.SYNC || path.join(__dirname, 'sync-projects.js');
const SANDBOX = path.join(os.tmpdir(), 'sync-projects-test-' + process.pid);
const PJ = path.join(SANDBOX, '.claude', 'rinnegan', 'projects.json');
const SHIM = path.join(SANDBOX, 'torn-write.js');

function seed() {
  fs.rmSync(SANDBOX, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(PJ), { recursive: true });
  fs.mkdirSync(path.join(SANDBOX, 'projects', 'old-app'), { recursive: true });
  fs.mkdirSync(path.join(SANDBOX, 'projects', 'new-app'), { recursive: true });
  fs.writeFileSync(PJ, JSON.stringify({ _meta: {}, projects: { 'old-app': { patterns: ['/old-app'] } } }, null, 2) + '\n');
  fs.writeFileSync(SHIM, "const fs = require('fs'); const w = fs.writeFileSync;\n" +
    "fs.writeFileSync = (p, d, o) => { if (String(p).endsWith('projects.json')) { w(p, String(d).slice(0, 20), o); throw new Error('killed'); } return w(p, d, o); };\n");
}

function run(extraEnv) {
  const env = Object.assign({}, process.env, { USERPROFILE: SANDBOX, HOME: SANDBOX }, extraEnv || {});
  return spawnSync('node', [SYNC], { env: env, encoding: 'utf8' });
}

let failed = 0;
function check(name, fn) {
  try { fn(); console.log('PASS ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + e.message); }
}

check('a new folder is added and projects.json stays whole', () => {
  seed();
  const r = run({ NODE_OPTIONS: '--require ' + JSON.stringify(SHIM) });
  const data = JSON.parse(fs.readFileSync(PJ, 'utf8'));
  assert.ok(data.projects['new-app'], 'new-app not added (exit ' + r.status + ')');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(PJ)).filter((f) => f.includes('.tmp.')), [], 'draft left behind');
});

check('~/projects/ARCHIVED is never added as a project', () => {
  seed();
  fs.mkdirSync(path.join(SANDBOX, 'projects', 'ARCHIVED'));
  run();
  const { projects } = JSON.parse(fs.readFileSync(PJ, 'utf8'));
  assert.ok(projects['new-app'], 'new-app not added');
  assert.ok(!projects.ARCHIVED, 'ARCHIVED was added');
});

fs.rmSync(SANDBOX, { recursive: true, force: true });
if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all passed');
