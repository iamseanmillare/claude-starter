#!/usr/bin/env node
/**
 * review.test.js — the memory review's write contract, in a throwaway HOME.
 *
 * Covers: collect picks the scope and batches; incomplete or malformed verdicts stop the review;
 * DELETE is refused on a solution that has a trigger; the sheet numbers only agreed actions, and a
 * checker's disagreement keeps the entry live; apply backs up, archives, corrects only the approved
 * field, deletes verbatim into the record, skips an entry changed since collect, rebuilds the index
 * and sets the next due date. No live data file is read or written.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HOME = path.join(os.tmpdir(), 'review-test-' + process.pid);
const RD = path.join(HOME, '.claude', 'rinnegan');
const CACHE = path.join(HOME, '.claude', 'cache', 'rinnegan');
const REVIEW = path.join(CACHE, 'review');
const today = new Date().toISOString().slice(0, 10);

function seed() {
  fs.rmSync(HOME, { recursive: true, force: true });
  fs.mkdirSync(path.join(RD, 'shared'), { recursive: true });
  fs.mkdirSync(path.join(CACHE, 'journal'), { recursive: true });
  for (const f of ['review.js', 'build-index.js', 'lint.js', 'journal-analytics.js']) {
    fs.copyFileSync(path.join(__dirname, f), path.join(RD, f));
  }
  for (const f of fs.readdirSync(path.join(__dirname, 'shared'))) {
    if (f.endsWith('.js') && !f.endsWith('.test.js')) fs.copyFileSync(path.join(__dirname, 'shared', f), path.join(RD, 'shared', f));
  }
  const meta = { version: '1.0', updated: '2026-01-01' };
  write('projects.json', { projects: { demo: { patterns: ['/demo'] } } });
  write('patterns.json', { _meta: meta, patterns: {
    p_keep: { name: 'Keep me', trigger: ['keep me'], context: ['demo'], resolution: 'Do the thing.', status: 'active', added: '2026-01-01', modified: '2026-01-01', _hits: 0 },
    p_old: { name: 'Old advice', trigger: ['old advice'], context: ['demo'], resolution: 'Run old.sh first.', status: 'active', added: '2026-01-01', modified: '2026-01-01', _hits: 3 },
    p_fix: { name: 'Fixable', trigger: ['fixable'], context: ['demo'], resolution: 'Use flag --a then exit.', priority: 'P2', status: 'active', added: '2026-01-01', modified: '2026-01-01', _hits: 1 },
    p_gone: { name: 'Already archived', trigger: ['gone'], context: ['demo'], status: 'archived', added: '2026-01-01', modified: '2026-01-01', _hits: 0 },
  } });
  write('ontology.json', { _meta: meta, concepts: {} });
  write('references.json', { _meta: meta, references: {} });
  write('solutions.json', { _meta: meta, solutions: {
    s_sig: { name: 'Dead error', error_signature: ['dead error'], fix: 'gone', root_cause: 'x', tech: ['node'], context: ['demo'], added: '2026-01-01', modified: '2026-01-01', _hits: 0 },
    s_trig: { name: 'Triggered', error_signature: ['boom'], trigger: ['it goes boom'], fix: 'y', root_cause: 'x', tech: ['node'], context: ['demo'], added: '2026-01-01', modified: '2026-01-01', _hits: 0 },
  } });
}
function write(f, data) { fs.writeFileSync(path.join(RD, f), JSON.stringify(data, null, 2)); }
function data(f) { return JSON.parse(fs.readFileSync(path.join(RD, f), 'utf8')); }
function run(...args) {
  const r = spawnSync(process.execPath, [path.join(RD, 'review.js'), ...args], { encoding: 'utf8', env: { ...process.env, HOME, USERPROFILE: HOME } });
  return { status: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}
function verdicts(list) {
  fs.mkdirSync(path.join(REVIEW, 'verdicts'), { recursive: true });
  fs.writeFileSync(path.join(REVIEW, 'verdicts', '01.json'), JSON.stringify(list));
}
function checks(list) {
  fs.mkdirSync(path.join(REVIEW, 'checks'), { recursive: true });
  fs.writeFileSync(path.join(REVIEW, 'checks', '01.json'), JSON.stringify(list));
}
const GOOD = [
  { key: 'p_keep', verdict: 'KEEP' },
  { key: 'p_old', verdict: 'ARCHIVE', reason: 'old.sh was deleted', evidence: 'ls old.sh: no such file' },
  { key: 'p_fix', verdict: 'CORRECT', reason: 'flag renamed', evidence: 'tool --help', field: 'resolution', old: '--a', new: '--b' },
  { key: 's_sig', verdict: 'DELETE', reason: 'error cannot happen now', evidence: 'code removed' },
  { key: 's_trig', verdict: 'ARCHIVE', reason: 'boom fixed upstream', evidence: 'changelog' },
];
// Agreed on everything except s_trig, which the checker disputes.
const CHECKS = [
  { key: 'p_old', agree: true, reason: 'confirmed gone' },
  { key: 'p_fix', agree: true, reason: 'confirmed' },
  { key: 's_sig', agree: true, reason: 'confirmed' },
  { key: 's_trig', agree: false, reason: 'boom still reproduces' },
];
function toSheet() {
  seed();
  if (run('collect').status !== 0) throw new Error('collect failed');
  verdicts(GOOD);
  if (run('flagged').status !== 0) throw new Error('flagged failed');
  checks(CHECKS);
  const r = run('sheet');
  if (r.status !== 0) throw new Error('sheet failed: ' + r.err);
}

let failed = false;
function check(name, fn) {
  try { fn(); console.log('PASS ' + name); }
  catch (e) { failed = true; console.log('FAIL ' + name + '\n     ' + e.message); }
}
function eq(actual, expected, what) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(what + ': expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
}

check('status is due with no date on record, and collect takes every live entry when no review ran', () => {
  seed();
  eq(run('status').out, 'due', 'status');
  const r = run('collect');
  eq(r.status, 0, 'exit');
  const scope = JSON.parse(fs.readFileSync(path.join(REVIEW, 'scope.json'), 'utf8'));
  eq(Object.keys(scope.hashes).sort(), ['p_fix', 'p_keep', 'p_old', 's_sig', 's_trig'], 'scope (archived entry left out)');
  eq(scope.full, true, 'full');
  eq(run('status').out, 'incomplete verdicts/01.json', 'status after collect');
});

check('a second collect while a review is under way is refused', () => {
  seed(); run('collect');
  eq(run('collect').status, 1, 'exit');
});

check('collect after a review takes only entries changed since, plus the most shown', () => {
  seed();
  fs.writeFileSync(path.join(CACHE, 'memory-review-last.txt'), today + '\n');
  const p = data('patterns.json'); p.patterns.p_fix.modified = today; write('patterns.json', p);
  fs.writeFileSync(path.join(CACHE, 'journal', today + '_x.jsonl'), JSON.stringify({ ts: today + 'T01:00:00Z', recall: { by: 'haiku', shown: ['s_sig'] } }) + '\n');
  eq(run('collect').status, 0, 'exit');
  const scope = JSON.parse(fs.readFileSync(path.join(REVIEW, 'scope.json'), 'utf8'));
  eq(Object.keys(scope.hashes).sort(), ['p_fix', 's_sig'], 'scope');
});

check('the first review of a month adds every tool lesson, flagged tool_check', () => {
  seed();
  // Last month's first day: after every seeded entry's dates, in a different calendar month from today.
  const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1);
  fs.writeFileSync(path.join(CACHE, 'memory-review-last.txt'), d.toISOString().slice(0, 10) + '\n');
  const s = data('solutions.json'); s.solutions.s_trig.teaches = ['node']; write('solutions.json', s);
  eq(run('collect').status, 0, 'exit');
  const scope = JSON.parse(fs.readFileSync(path.join(REVIEW, 'scope.json'), 'utf8'));
  eq([scope.full, scope.tool_check, Object.keys(scope.hashes)], [false, true, ['s_trig']], 'scope');
  const batch = JSON.parse(fs.readFileSync(path.join(REVIEW, 'batches', '01.json'), 'utf8'));
  eq(batch.entries[0].tool_check, true, 'flag');
});

check('a missing verdict, an unknown key and a bad correction each stop the review, naming the problem', () => {
  seed(); run('collect');
  verdicts([
    { key: 'p_keep', verdict: 'KEEP' },
    { key: 'nope', verdict: 'KEEP' },
    { key: 'p_fix', verdict: 'CORRECT', reason: 'r', evidence: 'e', field: 'resolution', old: 'not in text', new: 'x' },
  ]);
  const r = run('flagged');
  eq(r.status, 1, 'exit');
  for (const want of ['nope: key not in this review', 'p_fix: old text must match', 'p_old: no verdict']) {
    if (!r.err.includes(want)) throw new Error('missing "' + want + '" in: ' + r.err);
  }
});

check('DELETE is refused on a solution that has a trigger', () => {
  seed(); run('collect');
  verdicts(GOOD.map(v => v.key === 's_trig' ? { key: 's_trig', verdict: 'DELETE', reason: 'r', evidence: 'e' } : v));
  const r = run('flagged');
  eq(r.status, 1, 'exit');
  if (!r.err.includes('s_trig: DELETE is only for a solution with no trigger')) throw new Error(r.err);
});

check('the sheet will not build until every flagged entry has a second opinion', () => {
  seed(); run('collect'); verdicts(GOOD); run('flagged');
  checks(CHECKS.slice(0, 2));
  const r = run('sheet');
  eq(r.status, 1, 'exit');
  if (!r.err.includes('s_sig: no second-opinion check')) throw new Error(r.err);
});

check('the checker sees the proposed action but not the first agent\'s reasoning', () => {
  seed(); run('collect'); verdicts(GOOD); run('flagged');
  const batch = fs.readFileSync(path.join(REVIEW, 'check-batches', '01.json'), 'utf8');
  if (batch.includes('old.sh was deleted') || batch.includes('ls old.sh')) throw new Error('reason or evidence leaked to the checker');
  if (!batch.includes('"proposed": "ARCHIVE"')) throw new Error('proposed action missing');
});

check('the sheet numbers agreed actions first and puts a disputed one last, staying live', () => {
  toSheet();
  const p = JSON.parse(fs.readFileSync(path.join(REVIEW, 'pending.json'), 'utf8'));
  const n = {}; p.rows.forEach(r => { n[r.key] = [r.n || null, r.state || null]; });
  eq(n, { p_fix: [2, 'proposed'], p_keep: [null, null], p_old: [1, 'proposed'], s_sig: [3, 'proposed'], s_trig: [4, 'disagreed'] }, 'rows');
  if (!run('status').out.startsWith('pending ')) throw new Error('status not pending');
});

check('apply --dry-run writes nothing', () => {
  toSheet();
  const before = fs.readFileSync(path.join(RD, 'patterns.json'), 'utf8');
  const r = run('apply', '--dry-run');
  eq(r.status, 0, 'exit');
  if (!r.out.includes('would archive 1. p_old')) throw new Error(r.out);
  eq(fs.readFileSync(path.join(RD, 'patterns.json'), 'utf8'), before, 'patterns.json');
  eq(fs.existsSync(path.join(HOME, '.claude', 'backups')), false, 'backup made');
});

check('apply archives, corrects only the approved field, deletes into the record, and leaves the disputed row live', () => {
  toSheet();
  const r = run('apply');
  eq(r.status, 0, 'exit (' + r.err + ')');
  const p = data('patterns.json').patterns, s = data('solutions.json').solutions;
  eq(p.p_old.status, 'archived', 'p_old status');
  if (!p.p_old.archived_reason.includes('old.sh was deleted')) throw new Error('archived_reason: ' + p.p_old.archived_reason);
  eq(p.p_old._hits, 3, 'p_old _hits untouched');
  eq(p.p_fix.resolution, 'Use flag --b then exit.', 'p_fix resolution');
  eq([p.p_fix.status, p.p_fix.priority, p.p_fix.trigger], ['active', 'P2', ['fixable']], 'p_fix other fields');
  eq(s.s_sig, undefined, 's_sig deleted');
  eq(s.s_trig.status, undefined, 's_trig (disputed) untouched');
  const backup = path.join(HOME, '.claude', 'backups', 'rinnegan-pre-review-' + today);
  const rec = JSON.parse(fs.readFileSync(path.join(backup, 'applied.json'), 'utf8'));
  eq(rec.done.find(d => d.key === 's_sig').before.fix, 'gone', 'deleted entry kept verbatim');
  eq(JSON.parse(fs.readFileSync(path.join(backup, 'patterns.json'), 'utf8')).patterns.p_old.status, 'active', 'backup is the pre-review copy');
  const graph = JSON.parse(fs.readFileSync(path.join(CACHE, 'graph-index.json'), 'utf8'));
  eq([!!graph.p_old.retired, !!graph.s_sig], [true, false], 'index rebuilt');
  eq(fs.readFileSync(path.join(CACHE, 'memory-review-last.txt'), 'utf8').trim(), today, 'last review');
  if (!/^not-due \d{4}-\d{2}-\d{2}$/.test(run('status').out)) throw new Error('status after apply: ' + run('status').out);
  eq(fs.existsSync(REVIEW), false, 'review folder cleared');
});

check('--skip leaves a row alone, --also adds a disputed one', () => {
  toSheet();
  eq(run('apply', '--skip', '1', '--also', '4').status, 0, 'exit');
  eq(data('patterns.json').patterns.p_old.status, 'active', 'skipped row');
  eq(data('solutions.json').solutions.s_trig.status, 'archived', 'added row');
});

check('an entry changed after collect is skipped, not overwritten; a _hits bump alone is not a change', () => {
  toSheet();
  const p = data('patterns.json');
  p.patterns.p_fix.resolution = 'Someone rewrote this. Use flag --a.';
  p.patterns.p_old._hits = 99;
  write('patterns.json', p);
  const r = run('apply');
  eq(r.status, 0, 'exit');
  if (!r.out.includes('skipped p_fix: changed since the review read it')) throw new Error(r.out);
  const after = data('patterns.json').patterns;
  eq(after.p_fix.resolution, 'Someone rewrote this. Use flag --a.', 'p_fix kept');
  eq(after.p_old.status, 'archived', 'p_old still archived');
});

check('two entries archived as duplicates of each other are refused', () => {
  seed(); run('collect');
  verdicts(GOOD.map(v => v.key === 'p_keep' ? { key: 'p_keep', verdict: 'ARCHIVE', reason: 'dup', evidence: 'e', duplicate_of: 'p_old' }
    : v.key === 'p_old' ? { ...v, duplicate_of: 'p_keep' } : v));
  const r = run('flagged');
  eq(r.status, 1, 'exit');
  if (!r.err.includes('p_keep: duplicate_of p_old, which this review also archives')) throw new Error(r.err);
});

check('a correction whose new text is not a string is refused', () => {
  seed(); run('collect');
  verdicts(GOOD.map(v => v.key === 'p_fix' ? { ...v, new: { x: 1 } } : v));
  const r = run('flagged');
  eq(r.status, 1, 'exit');
  if (!r.err.includes('p_fix: new text missing, not text, or unchanged')) throw new Error(r.err);
});

check('a correction may remove a clause but not empty the field', () => {
  seed(); run('collect');
  verdicts(GOOD.map(v => v.key === 'p_fix' ? { ...v, old: ' then exit', new: '' } : v));
  eq(run('flagged').status, 0, 'removal accepted');
  seed(); run('collect');
  verdicts(GOOD.map(v => v.key === 'p_fix' ? { ...v, old: 'Use flag --a then exit.', new: '' } : v));
  const r = run('flagged');
  eq(r.status, 1, 'exit');
  if (!r.err.includes('p_fix: correction would leave resolution empty')) throw new Error(r.err);
});

check('a second check of the same entry is refused, so a disagreement cannot be overridden', () => {
  seed(); run('collect'); verdicts(GOOD); run('flagged');
  checks(CHECKS);
  fs.writeFileSync(path.join(REVIEW, 'checks', '02.json'), JSON.stringify([{ key: 's_trig', agree: true, reason: 'fine' }]));
  const r = run('sheet');
  eq(r.status, 1, 'exit');
  if (!r.err.includes('s_trig: checked twice')) throw new Error(r.err);
});

check('status says flagged has not run once every verdict is in', () => {
  seed(); run('collect'); verdicts(GOOD);
  eq(run('status').out, 'incomplete flagged', 'status');
});

check('an empty week finishes the review instead of staying due', () => {
  seed();
  fs.writeFileSync(path.join(CACHE, 'memory-review-last.txt'), today + '\n');
  const r = run('collect');
  eq(r.status, 0, 'exit');
  if (!/^not-due /.test(run('status').out)) throw new Error('status: ' + run('status').out);
  eq(fs.existsSync(REVIEW), false, 'no review folder');
});

check('a failure after the first write restores every file and keeps the sheet pending', () => {
  toSheet();
  const before = fs.readFileSync(path.join(RD, 'patterns.json'), 'utf8');
  fs.writeFileSync(path.join(RD, 'build-index.js'), 'process.exit(3);\n');
  const r = run('apply');
  eq(r.status, 1, 'exit');
  if (!r.err.includes('Memory is back as it was')) throw new Error(r.err);
  eq(fs.readFileSync(path.join(RD, 'patterns.json'), 'utf8'), before, 'patterns.json restored');
  eq(data('solutions.json').solutions.s_sig.fix, 'gone', 'deleted entry restored');
  if (!run('status').out.startsWith('pending ')) throw new Error('status: ' + run('status').out);
  eq(fs.existsSync(path.join(CACHE, 'memory-review-last.txt')), false, 'review not marked done');
});

fs.rmSync(HOME, { recursive: true, force: true });
console.log(failed ? 'review.test.js: FAILED' : 'review.test.js: all passed');
process.exit(failed ? 1 : 0);
