#!/usr/bin/env node
/**
 * lint.test.js — the stray top-level key check
 *
 * Every rinnegan data file holds exactly `_meta` plus one container, and every script reads
 * only the container (`patterns.patterns.{key}`, not `patterns.{key}`). An entry written at the
 * top level is valid JSON and completely invisible: no lookup finds it, no recall surfaces it,
 * and the write still reports success. Fourteen patterns sat stranded that way until a manual
 * migration, and nothing refused a new one afterwards; the rule lived only in prose.
 *
 * lint.js now reports a stray key at `error` severity, and under `--fix` (which SessionStart runs)
 * moves an entry-shaped object into its container. It refuses to move when that would lose or
 * corrupt data: a key the container already has, a value that is not an object, or an
 * underscored metadata key. Those stay in place as errors for a human to resolve.
 *
 * Runs lint.js in a sandbox home (node's os.homedir() reads USERPROFILE on Windows), so the live
 * brain is never read or written.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');

const LINT = path.join(__dirname, 'lint.js');
const SANDBOX = path.join(os.tmpdir(), 'lint-test-' + process.pid);
const RD = path.join(SANDBOX, '.claude', 'rinnegan');

const clean = () => ({
  ontology: {
    _meta: { updated: '2026-09-17' },
    concepts: { c1: { name: 'Concept One', context: ['general'] } },
  },
  patterns: {
    _meta: { updated: '2026-09-17' },
    patterns: { p1: { name: 'Pattern One', trigger: ['widget pipeline'], context: ['general'], status: 'active' } },
  },
  references: { _meta: { updated: '2026-09-17' }, references: {} },
  solutions: { _meta: { updated: '2026-09-17' }, solutions: { s1: { name: 'Solution One', trigger: ['widget crash'] } } },
});

function seed(data, opts) {
  fs.rmSync(SANDBOX, { recursive: true, force: true });
  fs.mkdirSync(RD, { recursive: true });
  for (const f of Object.keys(data)) {
    if (opts && opts.skip === f) continue;
    fs.writeFileSync(path.join(RD, f + '.json'), JSON.stringify(data[f], null, 2) + '\n');
  }
}

function read(f) { return fs.readFileSync(path.join(RD, f + '.json'), 'utf8'); }

function lint(fix) {
  const args = [LINT, '--json'].concat(fix ? ['--fix'] : []);
  const env = Object.assign({}, process.env, { USERPROFILE: SANDBOX, HOME: SANDBOX });
  const r = spawnSync('node', args, { env: env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error('lint.js exited ' + r.status + ': ' + (r.stderr || '').split('\n')[0]);
  return JSON.parse(r.stdout);
}

const stray = (report) => report.issues.filter((i) => i.type === 'stray_top_level_key');

let failed = 0;
function check(name, fn) {
  try { fn(); console.log('PASS ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + e.message); }
}

check('clean files: no stray-key issue, nothing rewritten under --fix', () => {
  seed(clean());
  const before = read('patterns');
  const r = lint(true);
  assert.strictEqual(stray(r).length, 0);
  assert.strictEqual(read('patterns'), before);
});

check('stray entry without --fix: reported as error, file untouched', () => {
  const d = clean();
  d.patterns.stranded_entry = { name: 'Stranded', trigger: ['lost entry'], context: ['general'] };
  seed(d);
  const before = read('patterns');
  const r = lint(false);
  const s = stray(r);
  assert.strictEqual(s.length, 1, 'expected one stray issue, got ' + s.length);
  assert.strictEqual(s[0].severity, 'error');
  assert.strictEqual(s[0].file, 'patterns');
  assert.strictEqual(s[0].key, 'stranded_entry');
  assert.strictEqual(read('patterns'), before);
});

check('stray entry costs the health score like any other error', () => {
  seed(clean());
  const base = lint(false).score;
  const d = clean();
  d.patterns.stranded_entry = { name: 'Stranded' };
  seed(d);
  assert.strictEqual(lint(false).score, base - 5);
});

check('stray entry with --fix: moved into the container intact, reported as info', () => {
  const d = clean();
  const entry = { name: 'Stranded', trigger: ['lost entry'], context: ['general'], steps: ['a', 'b'] };
  d.patterns.stranded_entry = entry;
  seed(d);
  const r = lint(true);
  const s = stray(r);
  assert.strictEqual(s.length, 1);
  assert.strictEqual(s[0].severity, 'info');
  const after = JSON.parse(read('patterns'));
  assert.strictEqual('stranded_entry' in after, false, 'top-level key still present');
  assert.deepStrictEqual(after.patterns.stranded_entry, entry);
  assert.deepStrictEqual(Object.keys(after), ['_meta', 'patterns']);
  assert.ok(after.patterns.p1, 'existing entry lost');
});

check('collision with an existing container key: error, nothing moved', () => {
  const d = clean();
  d.patterns.p1 = { name: 'A different p1' };
  seed(d);
  const before = read('patterns');
  const s = stray(lint(true));
  assert.strictEqual(s.length, 1);
  assert.strictEqual(s[0].severity, 'error');
  assert.strictEqual(read('patterns'), before);
});

check('non-object value: error, nothing moved', () => {
  const d = clean();
  d.ontology.count = 5;
  seed(d);
  const before = read('ontology');
  const s = stray(lint(true));
  assert.strictEqual(s.length, 1);
  assert.strictEqual(s[0].severity, 'error');
  assert.strictEqual(read('ontology'), before);
});

check('underscored key is metadata, not an entry: error, nothing moved', () => {
  const d = clean();
  d.references._notes = { name: 'looks like an entry' };
  seed(d);
  const before = read('references');
  const s = stray(lint(true));
  assert.strictEqual(s.length, 1);
  assert.strictEqual(s[0].severity, 'error');
  assert.strictEqual(read('references'), before);
});

check('solutions.json is covered too', () => {
  const d = clean();
  d.solutions.stranded_fix = { name: 'Stranded fix', trigger: ['some crash'] };
  seed(d);
  assert.strictEqual(stray(lint(false))[0].file, 'solutions');
  lint(true);
  const after = JSON.parse(read('solutions'));
  assert.strictEqual('stranded_fix' in after, false);
  assert.ok(after.solutions.stranded_fix && after.solutions.s1);
});

check('a missing solutions.json is not an error', () => {
  seed(clean(), { skip: 'solutions' });
  const r = lint(true);
  assert.strictEqual(stray(r).length, 0);
});

const unknownTags = (report) => report.issues.filter((i) => i.type === 'unknown_context_tag');
const withProjects = (d) => Object.assign(d, { projects: { projects: { dotfiles: { patterns: ['/.claude'] } } } });

check('project tags: name, folder pattern and wildcards are known; anything else warns', () => {
  const d = withProjects(clean());
  d.patterns.patterns.p2 = { name: 'P2', context: ['dotfiles', '.claude', 'ALL'], status: 'active' };
  d.patterns.patterns.p3 = { name: 'P3', context: ['~/.claude', 'general'], status: 'active' };
  seed(d);
  const u = unknownTags(lint(false));
  assert.deepStrictEqual(u.map((i) => i.key), ['p3']);
  assert.strictEqual(u[0].severity, 'warn');
});

check('project tags: retired entries skipped, missing projects.json skips the check', () => {
  const d = withProjects(clean());
  d.patterns.patterns.p2 = { name: 'P2', context: ['client_work'], status: 'archived' };
  seed(d);
  assert.strictEqual(unknownTags(lint(false)).length, 0);
  const d2 = clean();
  d2.patterns.patterns.p1.context = ['client_work'];
  seed(d2);
  assert.strictEqual(unknownTags(lint(false)).length, 0);
});

check('link fields are not checked: a leftover key to a missing entry costs nothing', () => {
  seed(clean());
  const base = lint(false).score;
  const d = clean();
  d.patterns.patterns.p1.related_patterns = ['no_such_entry'];
  seed(d);
  const before = read('patterns');
  const r = lint(true);
  assert.strictEqual(r.score, base);
  assert.strictEqual(r.issues.length, lint(false).issues.length);
  assert.strictEqual(read('patterns'), before, '--fix rewrote patterns.json');
});

check('age, shared triggers and error-cache usage add no issue: lint reports only damage', () => {
  const d = clean();
  d.ontology.concepts.c1.modified = '2020-01-01';
  d.patterns.patterns.p2 = { name: 'Pattern Two', trigger: ['widget pipeline'], context: ['general'], status: 'active' };
  seed(d);
  const ec = path.join(SANDBOX, '.claude', 'cache', 'hooks', 'error-cache');
  fs.mkdirSync(ec, { recursive: true });
  fs.writeFileSync(path.join(ec, 'cache.json'), JSON.stringify({ busy: { match: 'x' }, quiet: { match: 'y' } }));
  const days = ['2026-10-01', '2026-10-02', '2026-10-03'].map((t) => JSON.stringify({ ts: t + 'T00:00:00Z', rule: 'busy' }));
  fs.writeFileSync(path.join(ec, 'trigger-log.jsonl'), days.join('\n') + '\n');
  const r = lint(false);
  assert.deepStrictEqual(r.issues.map((i) => i.type), []);
  assert.strictEqual(r.score, 100);
});

fs.rmSync(SANDBOX, { recursive: true, force: true });
if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all passed');
