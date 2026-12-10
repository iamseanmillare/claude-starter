#!/usr/bin/env node
/**
 * lookup.test.js — what lookup.js finds, hides and refuses
 *
 * lookup.js is the search Claude runs before a fix. When it breaks it rarely crashes: it prints
 * "No matches", which reads as "nothing known". So these cases pin what it finds in each data
 * file, the flags (--brief anywhere, --batch, --tag, --include-retired), the bad invocations that
 * must exit 1 rather than print an empty result, and the result limit: past FULL_LIMIT (10)
 * matches it prints 10 in full and names the rest one line each.
 *
 * Runs in a sandbox home. lookup.js finds semantic.js under the home, so by default there is
 * none, the meaning tiers fail soft, and every result is deterministic; one case stubs it.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');

const LOOKUP = path.join(__dirname, 'lookup.js');
const SANDBOX = path.join(os.tmpdir(), 'lookup-test-' + process.pid);
const RD = path.join(SANDBOX, '.claude', 'rinnegan');

function seed(n) {
  fs.rmSync(SANDBOX, { recursive: true, force: true });
  fs.mkdirSync(RD, { recursive: true });
  const pats = {};
  for (let i = 0; i < n; i++) pats['p' + String(i).padStart(2, '0')] = { name: 'Widget note ' + i, trigger: ['widget case ' + i], resolution: 'fix ' + i };
  const data = { ontology: { _meta: {}, concepts: {} }, patterns: { _meta: {}, patterns: pats }, references: { _meta: {}, references: {} }, solutions: { _meta: {}, solutions: {} } };
  for (const f of Object.keys(data)) fs.writeFileSync(path.join(RD, f + '.json'), JSON.stringify(data[f], null, 2) + '\n');
}
function runRaw(args) {
  const env = Object.assign({}, process.env, { USERPROFILE: SANDBOX, HOME: SANDBOX });
  return spawnSync('node', [LOOKUP].concat(args), { env: env, encoding: 'utf8' });
}
function run(args) {
  const r = runRaw(args);
  assert.strictEqual(r.status, 0, 'exit ' + r.status + ' ' + r.stderr);
  return r.stdout;
}

// One entry of each kind in every data file, each reachable by a different field.
const STORE = { ontology: 'concepts', patterns: 'patterns', references: 'references', solutions: 'solutions' };
function seedStores(stores) {
  fs.rmSync(SANDBOX, { recursive: true, force: true });
  fs.mkdirSync(RD, { recursive: true });
  for (const f of Object.keys(STORE)) {
    fs.writeFileSync(path.join(RD, f + '.json'), JSON.stringify({ _meta: {}, [STORE[f]]: (stores && stores[f]) || {} }, null, 2) + '\n');
  }
}
function seedKinds() {
  seedStores({
    ontology: { c_gizmo: { name: 'Gizmo', definition: 'a small device', aliases: { short: ['gzm'] } } },
    patterns: {
      p_flux: { name: 'Flux capacitor warmup', trigger: ['flux warmup'], resolution: 'wait ten seconds', tags: ['hardware'], context: ['garage'] },
      p_other: { name: 'Unrelated note', trigger: ['nothing alike'], resolution: 'none', tags: ['software'] },
    },
    references: { r_trip: { name: 'Trip log', description: 'notes from the drive', takeaways: ['keep the plutonium dry'] } },
    solutions: { s_spark: { name: 'Spark plug misfire', trigger: ['engine misfire'], error_signature: ['E_SPARK_42'], root_cause: 'worn plug', fix: 'replace the plug' } },
  });
}
function data(file) { return JSON.parse(fs.readFileSync(path.join(RD, file + '.json'), 'utf8'))[STORE[file]]; }
const headers = (out) => (out.match(/^\[\w+(:\w+)?\] \w+/gm) || []);
const full = (out) => (out.match(/^\[patterns:\w+\] p\d+/gm) || []).length;

let failed = 0;
function check(name, fn) {
  try { fn(); console.log('PASS ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + e.message); }
}

check('12 matches: 10 in full, the other 2 named on one line each', () => {
  seed(12);
  const out = run(['widget']);
  assert.strictEqual(full(out), 10, 'full entries');
  assert.ok(out.includes('+2 more matches'), 'no overflow line');
  for (const k of ['p10', 'p11']) assert.ok(new RegExp('^  \\[patterns:partial\\] ' + k + ' — Widget note', 'm').test(out), k + ' not named');
});

check('10 matches: all in full, no overflow list', () => {
  seed(10);
  const out = run(['widget']);
  assert.strictEqual(full(out), 10);
  assert.ok(!out.includes('more match'), 'overflow line printed under the limit');
});

check('--batch allows 10 per query', () => {
  seed(12);
  assert.ok(!run(['--batch', 'widget', 'note']).includes('more match'), 'two queries capped at 10');
});

check('a saved fix with a proof is labelled [proven] in every output form; one without is not', () => {
  seed(0);
  const sols = {
    s_checked: { name: 'Gadget queue stalls', trigger: ['gadget queue stalls'], fix: 'drain it', proof: 'red-green test' },
    s_guess: { name: 'Gadget cache stale', trigger: ['gadget cache stale'], fix: 'clear it', proof: '' },
  };
  fs.writeFileSync(path.join(RD, 'solutions.json'), JSON.stringify({ _meta: {}, solutions: sols }, null, 2) + '\n');
  for (const args of [['gadget'], ['gadget', '--brief'], ['--batch', 'gadget']]) {
    const out = run(args);
    assert.ok(/s_checked \[proven\]/.test(out), args.join(' ') + ': proven fix not labelled\n' + out);
    assert.ok(/s_guess/.test(out) && !/s_guess \[proven\]/.test(out), args.join(' ') + ': unproven fix shown wrong\n' + out);
  }
});

// --- What it finds ---------------------------------------------------------

check('each data file is searched, exact on name/trigger/alias/error and partial on text', () => {
  seedKinds();
  const cases = [
    ['gizmo', '[ontology:exact] c_gizmo'],           // name
    ['gzm', '[ontology:exact] c_gizmo'],             // alias
    ['small device', '[ontology:partial] c_gizmo'],  // definition
    ['flux warmup', '[patterns:exact] p_flux'],      // trigger
    ['capacitor', '[patterns:partial] p_flux'],      // inside the name
    ['plutonium', '[references:partial] r_trip'],    // takeaways
    ['e_spark_42', '[solutions:exact] s_spark'],     // error signature
    ['worn plug', '[solutions:partial] s_spark'],    // root cause
  ];
  for (const [q, want] of cases) {
    const got = headers(run([q]));
    assert.deepStrictEqual(got, [want], JSON.stringify(q) + ' found ' + JSON.stringify(got));
  }
});

check('a query matching nothing says "No matches" and exits 0', () => {
  seedKinds();
  assert.ok(run(['zebra marmalade']).includes('No matches for "zebra marmalade"'));
});

check('a file filter limits the search to that file', () => {
  seedKinds();
  assert.deepStrictEqual(headers(run(['plug', 'solutions'])), ['[solutions:partial] s_spark']);
  assert.ok(run(['plug', 'patterns']).includes('No matches'), 'filter did not exclude solutions');
});

check('a lookup is read-only: showing an entry writes no hit and leaves the data file byte-identical', () => {
  seedKinds();
  const before = fs.readFileSync(path.join(RD, 'patterns.json'), 'utf8');
  assert.ok(/p_flux/.test(run(['flux warmup'])), 'entry not shown');
  assert.strictEqual(fs.readFileSync(path.join(RD, 'patterns.json'), 'utf8'), before, 'patterns.json changed');
});

// --- Flags -----------------------------------------------------------------

check('--brief gives the same short output before or after the query', () => {
  seedKinds();
  const before = run(['--brief', 'flux warmup']), after = run(['flux warmup', '--brief']);
  assert.strictEqual(before, after);
  assert.ok(/^\[patterns\] p_flux — Flux capacitor warmup$/m.test(after), 'brief header\n' + after);
  assert.ok(!after.includes('Name:'), 'brief printed the full form');
});

check('--batch searches only the queries and merges an entry both match', () => {
  seedKinds();
  const out = run(['--batch', 'flux', 'warmup']);
  assert.ok(out.startsWith('Batch: 2 queries → 1 unique entries'), out.split('\n')[0]);
  assert.ok(/p_flux.*\(matched: all queries\)/.test(out), 'merged entry not marked as matching both');
});

check('--tag keeps only entries whose tags, context or type name it', () => {
  seedKinds();
  assert.deepStrictEqual(headers(run(['note', '--tag', 'software'])), ['[patterns:partial] p_other']);
  assert.deepStrictEqual(headers(run(['flux', '--tag', 'garage'])), ['[patterns:partial] p_flux']);
  assert.ok(run(['flux', '--tag', 'software']).includes('No matches'), 'tag did not filter');
});

// --- Bad invocations must fail loudly, never print an empty result -----------

check('an unknown filter or a removed mode exits 1 with a message, not "No matches"', () => {
  seedKinds();
  for (const args of [['flux', 'zzz'], ['--tree'], ['--mermaid']]) {
    const r = runRaw(args);
    assert.strictEqual(r.status, 1, args.join(' ') + ' exit');
    assert.ok(!r.stdout.includes('No matches'), args.join(' ') + ' printed an empty result');
    assert.ok(r.stderr.trim().length > 0, args.join(' ') + ' gave no message');
  }
});

// --- Put-away entries --------------------------------------------------------

check('a retired entry is hidden with a note, and --include-retired shows it labelled', () => {
  seedKinds();
  const p = data('patterns');
  p.p_flux.status = 'archived';
  fs.writeFileSync(path.join(RD, 'patterns.json'), JSON.stringify({ _meta: {}, patterns: p }, null, 2) + '\n');
  const hidden = run(['flux warmup']);
  assert.ok(!/^\[patterns:\w+\] p_flux/m.test(hidden), 'retired entry shown by default');
  assert.ok(hidden.includes('1 retired entry hidden'), 'no note about the hidden entry\n' + hidden);
  assert.strictEqual(data('patterns').p_flux._hits, undefined, 'hidden entry gained a hit');
  const shown = run(['flux warmup', '--include-retired']);
  assert.ok(/^\[patterns:exact\] p_flux \[RETIRED: archived\]/m.test(shown), 'not shown with its label\n' + shown);
  assert.strictEqual(data('patterns').p_flux._hits, undefined, 'a lookup wrote a hit');
});

check('a keyword search that only found retired entries falls through to the meaning search', () => {
  seedKinds();
  const p = data('patterns');
  p.p_flux.status = 'resolved';
  fs.writeFileSync(path.join(RD, 'patterns.json'), JSON.stringify({ _meta: {}, patterns: p }, null, 2) + '\n');
  // Stub semantic.js: offers the live p_other as the closest match.
  fs.writeFileSync(path.join(RD, 'semantic.js'),
    'console.log(JSON.stringify({ results: [{ file: "patterns", key: "p_other", name: "Unrelated note", score: 0.5 }] }));\n');
  const out = run(['flux warmup']);
  assert.ok(out.includes('Closest by meaning'), 'did not fall through\n' + out);
  assert.ok(/^\[patterns:semantic 50%\] p_other/m.test(out), 'meaning match not shown\n' + out);
});

fs.rmSync(SANDBOX, { recursive: true, force: true });
console.log(failed ? failed + ' FAILED' : 'all PASS');
process.exit(failed ? 1 : 0);
