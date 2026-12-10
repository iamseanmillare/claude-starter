#!/usr/bin/env node
/**
 * solution-recall.test.js — the fix-suggestion contract for solution-recall.js
 *
 * Runs the real script in a sandbox HOME (os.homedir() reads USERPROFILE on Windows) so live
 * solutions.json is never touched. The Haiku check is a headless claude call this suite must never
 * make, so RINNEGAN_HAIKU_CMD points at a stub that logs what it was handed and keeps the fixes
 * whose line contains a wanted word.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SANDBOX = path.join(os.tmpdir(), 'solution-recall-test-' + process.pid);
const HOOKS = path.join(SANDBOX, '.claude', 'hooks');
const RD = path.join(SANDBOX, '.claude', 'rinnegan');
const STUB = path.join(SANDBOX, 'haiku-stub.js');
const LOG = path.join(SANDBOX, 'haiku-calls.txt');

const FIXES = {
  s_column: { fix: 'read the mirror schema before naming a column', root_cause: 'guessed column name', error_signature: ['column .* does not exist'] },
  s_quote: { fix: 'quote the identifier', root_cause: 'reserved word used as a column', error_signature: ['does not exist'] },
  s_table: { fix: 'run the migration first', root_cause: 'table missing', error_signature: ['does not exist'] },
  s_old: { fix: 'archived advice', error_signature: ['does not exist'], status: 'archived' },
};
const ERROR = 'Exit code 1\nERROR: column "source" does not exist';

function seed() {
  fs.rmSync(SANDBOX, { recursive: true, force: true });
  fs.mkdirSync(HOOKS, { recursive: true });
  fs.mkdirSync(path.join(RD, 'shared'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'solution-recall.js'), path.join(HOOKS, 'solution-recall.js'));
  const shared = path.join(__dirname, '..', 'rinnegan', 'shared');
  for (const f of fs.readdirSync(shared)) if (f.endsWith('.js')) fs.copyFileSync(path.join(shared, f), path.join(RD, 'shared', f));
  fs.writeFileSync(path.join(RD, 'solutions.json'), JSON.stringify({ _meta: {}, solutions: JSON.parse(JSON.stringify(FIXES)) }, null, 2));
}

function stubHaiku(keepWords, mode) {
  fs.writeFileSync(STUB, [
    'const fs = require("fs");',
    'const input = fs.readFileSync(0, "utf8");',
    'fs.appendFileSync(' + JSON.stringify(LOG) + ', input + "\\n---\\n");',
    'const mode = ' + JSON.stringify(mode || 'ok') + ';',
    'if (mode === "fail") process.exit(1);',
    'if (mode === "garbage") { console.log(JSON.stringify({ result: "F1 looks right" })); process.exit(0); }',
    'const keep = [];',
    'for (const m of input.matchAll(/^\\[F(\\d+)\\] (.*)$/gm)) if (' + JSON.stringify(keepWords || []) + '.some((w) => m[2].includes(w))) keep.push("F" + m[1]);',
    'console.log(JSON.stringify({ type: "result", is_error: false, result: JSON.stringify({ keep }) }));',
  ].join('\n'));
}
const calls = () => { try { return fs.readFileSync(LOG, 'utf8').split('\n---\n').filter((s) => s.trim()); } catch (e) { return []; } };

function recall(envExtra) {
  const r = spawnSync(process.execPath, [path.join(HOOKS, 'solution-recall.js')], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'psql -c "select source from sync_run"' }, error: ERROR }),
    encoding: 'utf8', cwd: SANDBOX,
    env: Object.assign({}, process.env, { USERPROFILE: SANDBOX, HOME: SANDBOX, RINNEGAN_HAIKU_CMD: STUB, RINNEGAN_HAIKU_CHECK: '1' }, envExtra || {}),
  });
  return { status: r.status, out: r.stdout || '' };
}
const hits = () => JSON.parse(fs.readFileSync(path.join(RD, 'solutions.json'), 'utf8')).solutions;

let failed = false;
function check(name, fn) {
  try { seed(); fn(); console.log('PASS ' + name); }
  catch (e) { failed = true; console.log('FAIL ' + name + '\n     ' + e.message); }
}
function eq(a, b, what) { if (a !== b) throw new Error(what + ': expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a)); }
const shownKeys = (out) => (out.match(/\[solution:([^\]]+)\]/g) || []).map((s) => s.slice(10, -1)).sort().join(',');

check('Haiku sees the command, the error and every live match, not just the top 2', () => {
  stubHaiku(['mirror schema']);
  recall();
  const c = calls();
  eq(c.length, 1, 'haiku calls');
  for (const want of ['select source from sync_run', 'column "source" does not exist', 'mirror schema', 'quote the identifier', 'run the migration']) {
    if (c[0].indexOf(want) < 0) throw new Error('missing from the Haiku input: ' + want);
  }
  if (c[0].indexOf('archived advice') >= 0) throw new Error('an archived fix reached Haiku');
});

check('only the fixes Haiku keeps are shown, and only they gain a hit', () => {
  stubHaiku(['run the migration']);
  const r = recall();
  eq(shownKeys(r.out), 's_table', 'shown');
  const h = hits();
  eq(h.s_table._hits, 1, 's_table hits');
  eq(h.s_column._hits, undefined, 's_column hits');
});

check('Haiku keeping nothing shows nothing and writes nothing', () => {
  stubHaiku([]);
  const p = path.join(RD, 'solutions.json'), before = fs.readFileSync(p);
  const r = recall();
  eq(r.status, 0, 'exit code');
  eq(r.out.trim(), '', 'output');
  if (Buffer.compare(fs.readFileSync(p), before) !== 0) throw new Error('solutions.json was rewritten');
});

check('Haiku keeping more than two still shows at most two', () => {
  stubHaiku(['mirror schema', 'quote', 'migration']);
  eq(shownKeys(recall().out).split(',').length, 2, 'shown count');
});

for (const mode of ['fail', 'garbage']) {
  check('a Haiku call that ' + (mode === 'fail' ? 'exits non-zero' : 'returns no JSON') + ' falls back to the top 2 by rank', () => {
    stubHaiku([], mode);
    const r = recall();
    eq(r.status, 0, 'exit code');
    eq(shownKeys(r.out).split(',').length, 2, 'shown count');
  });
}

check('RINNEGAN_HAIKU_CHECK=0 never calls Haiku and shows the top 2', () => {
  stubHaiku(['mirror schema']);
  const r = recall({ RINNEGAN_HAIKU_CHECK: '0' });
  eq(calls().length, 0, 'haiku calls');
  eq(shownKeys(r.out).split(',').length, 2, 'shown count');
});

check('an error no signature matches calls nothing and prints nothing', () => {
  stubHaiku(['mirror schema']);
  const r = spawnSync(process.execPath, [path.join(HOOKS, 'solution-recall.js')], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' }, error: 'permission denied' }), encoding: 'utf8', cwd: SANDBOX,
    env: Object.assign({}, process.env, { USERPROFILE: SANDBOX, HOME: SANDBOX, RINNEGAN_HAIKU_CMD: STUB }),
  });
  eq((r.stdout || '').trim(), '', 'output');
  eq(calls().length, 0, 'haiku calls');
});

check('a shown fix with a proof is labelled [proven]; one without is not', () => {
  const p = path.join(RD, 'solutions.json'), data = JSON.parse(fs.readFileSync(p, 'utf8'));
  data.solutions.s_column.proof = 'red-green test';
  fs.writeFileSync(p, JSON.stringify(data, null, 2));
  stubHaiku(['mirror schema', 'migration']);
  const out = recall().out;
  const line = (k) => out.split('\n').find((l) => l.startsWith('[solution:' + k + ']')) || '';
  if (!line('s_column') || !line('s_table')) throw new Error('both fixes should show; got ' + JSON.stringify(out));
  if (!line('s_column').startsWith('[solution:s_column] [proven] read the mirror schema')) throw new Error('a proven fix was not labelled; got ' + line('s_column'));
  if (!line('s_table').startsWith('[solution:s_table] run the migration first')) throw new Error('an unproven fix was labelled; got ' + line('s_table'));
  eq(shownKeys(out), 's_column,s_table', 'shown keys still parse');
});

fs.rmSync(SANDBOX, { recursive: true, force: true });
console.log(failed ? '\nFAILED' : '\nAll solution-recall tests passed');
process.exit(failed ? 1 : 0);
