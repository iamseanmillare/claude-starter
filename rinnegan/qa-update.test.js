#!/usr/bin/env node
/**
 * qa-update.test.js — the contract for the QA staleness gate's file->module mapping.
 *
 * Why this exists. `git-hooks/qa-checks.js` blocks a commit whose `qa/<module>.md` went stale, and
 * `/commit-push` Step 5 runs `--detect` before pushing. That makes classify() the gate
 * on every commit in this repo, and it had no test at all.
 *
 * The specific behaviour under test is the `(generated)` marker, added 2026-09-05 after
 * `sync-projects.js` rewrote the tracked `rinnegan/projects.json` on SessionStart twice in
 * two days (count 20->21 with one client block, then 21->22 with another)
 * and both times raised `STALE: rinnegan` against a change carrying no reviewable
 * behaviour. See qa/rinnegan/qa-tooling.md Features.
 *
 * The marker had to satisfy four things at once, and each has a case below:
 *   1. skip the generated file from staleness,
 *   2. WITHOUT making it unmapped (it is a real Key File, just not hand-authored),
 *   3. WITHOUT muting the rest of its module (a real code change still raises STALE),
 *   4. and report the skip out loud, because a skipped check and a passing check must
 *      never look the same from the outside — the /commit-push Step 10 rule.
 *
 * Operates on the pure exports against a temp qa/ dir, so no live spec is read.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const { toRepoRel, loadModules, matchModule, classify, auditCheck, globToRe, oversized, splitTodo, notIgnored } = require('./qa-update.js');

const SANDBOX = path.join(os.tmpdir(), 'qa-update-test-' + process.pid);
const QA = path.join(SANDBOX, 'qa');

function seed(moduleFiles) {
  fs.rmSync(SANDBOX, { recursive: true, force: true });
  fs.mkdirSync(QA, { recursive: true });
  fs.writeFileSync(path.join(QA, 'INDEX.md'), '# INDEX\n');
  for (const [name, body] of Object.entries(moduleFiles)) {
    fs.mkdirSync(path.dirname(path.join(QA, name + '.md')), { recursive: true });
    fs.writeFileSync(path.join(QA, name + '.md'), body);
  }
  return loadModules(QA);
}

// The live rinnegan spec shape: a `**` catch-all, a normal data bullet, and the
// generated file carved out of it. projects.json must lose to nothing but itself.
const RINNEGAN_SPEC = `# rinnegan

## Key Files

- \`rinnegan/**\` — all brain logic + data (catch-all for this module)
- \`rinnegan/lookup.js\` — keyword search
- (generated) \`rinnegan/projects.json\` — synced from ~/projects by sync-projects.js

## Features
`;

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
function has(arr, v, what) {
  if (!arr.includes(v)) throw new Error(what + ': expected ' + JSON.stringify(v) + ' in ' + JSON.stringify(arr));
}
function lacks(arr, v, what) {
  if (arr.includes(v)) throw new Error(what + ': did NOT expect ' + JSON.stringify(v) + ' in ' + JSON.stringify(arr));
}

// --- Baseline. Without this, a classify() that returned an empty stale set for
// everything would satisfy every generated-marker case below.
check('baseline: an ordinary code change still raises STALE', () => {
  const mods = seed({ rinnegan: RINNEGAN_SPEC });
  const r = classify(['rinnegan/lookup.js'], mods);
  has(r.stale, 'rinnegan', 'stale');
  eq(r.unmapped.length, 0, 'unmapped');
});

check('baseline: a code change WITH its qa file touched is not stale', () => {
  const mods = seed({ rinnegan: RINNEGAN_SPEC });
  const r = classify(['rinnegan/lookup.js', 'qa/rinnegan.md'], mods);
  eq(r.stale.length, 0, 'stale');
});

// --- 1. The skip itself.
check('a (generated) file does not raise STALE', () => {
  const mods = seed({ rinnegan: RINNEGAN_SPEC });
  const r = classify(['rinnegan/projects.json'], mods);
  eq(r.stale.length, 0, 'stale');
});

// --- 2. Skipped is not the same as unmapped.
check('a (generated) file is NOT reported unmapped', () => {
  const mods = seed({ rinnegan: RINNEGAN_SPEC });
  const r = classify(['rinnegan/projects.json'], mods);
  lacks(r.unmapped, 'rinnegan/projects.json', 'unmapped');
});

// --- 3. The carve-out is per-pattern, not per-module. This is the case that fails if
// the marker is implemented by dropping the whole module or the catch-all.
check('a real change in the SAME module still raises STALE alongside a generated one', () => {
  const mods = seed({ rinnegan: RINNEGAN_SPEC });
  const r = classify(['rinnegan/projects.json', 'rinnegan/lookup.js'], mods);
  has(r.stale, 'rinnegan', 'stale');
  has(r.skipped, 'rinnegan/projects.json', 'skipped');
});

// --- 4. The skip is visible.
check('the skipped file is reported by name', () => {
  const mods = seed({ rinnegan: RINNEGAN_SPEC });
  const r = classify(['rinnegan/projects.json'], mods);
  eq(JSON.stringify(r.skipped), JSON.stringify(['rinnegan/projects.json']), 'skipped');
});

// --- Specificity. The live spec has `rinnegan/**` matching the same file; the marker is
// only useful if the more specific generated pattern wins.
check('(generated) on a specific path beats an unmarked ** catch-all', () => {
  const mods = seed({ rinnegan: RINNEGAN_SPEC });
  const r = classify(['rinnegan/projects.json'], mods);
  eq(r.stale.length, 0, 'catch-all must not re-capture the generated file');
});

check('an unmarked file under the same catch-all is still mapped and stale', () => {
  const mods = seed({ rinnegan: RINNEGAN_SPEC });
  const r = classify(['rinnegan/merge.js'], mods);
  has(r.stale, 'rinnegan', 'stale');
  eq(r.skipped.length, 0, 'skipped');
});

// --- The marker must not leak across modules.
check('(generated) in one module does not mute the same path in another', () => {
  const mods = seed({
    rinnegan: RINNEGAN_SPEC,
    other: '# other\n\n## Key Files\n\n- `shared/state.json` — hand-written\n\n## Features\n'
  });
  const r = classify(['shared/state.json'], mods);
  has(r.stale, 'other', 'stale');
});

// --- Marker parsing edge cases.
check('the marker is recognised regardless of case', () => {
  const mods = seed({
    m: '# m\n\n## Key Files\n\n- (GENERATED) `m/state.json` — machine written\n\n## Features\n'
  });
  const r = classify(['m/state.json'], mods);
  eq(r.stale.length, 0, 'stale');
  has(r.skipped, 'm/state.json', 'skipped');
});

check('a bullet mentioning the word generated in prose is NOT a marker', () => {
  const mods = seed({
    m: '# m\n\n## Key Files\n\n- `m/build.js` — the generated output builder\n\n## Features\n'
  });
  const r = classify(['m/build.js'], mods);
  has(r.stale, 'm', 'stale');
  eq(r.skipped.length, 0, 'skipped');
});

check('a (generated) bullet can carry several paths', () => {
  const mods = seed({
    m: '# m\n\n## Key Files\n\n- (generated) `m/a.json`, `m/b.json` — machine written\n\n## Features\n'
  });
  const r = classify(['m/a.json', 'm/b.json'], mods);
  eq(r.stale.length, 0, 'stale');
  eq(r.skipped.length, 2, 'skipped count');
});

// --- auditCheck must keep both of its jobs. A generated entry is still a Key File.
check('audit still reports a (generated) glob pointing at nothing as DEAD', () => {
  const mods = seed({ rinnegan: RINNEGAN_SPEC });
  const disk = ['rinnegan/lookup.js'];               // projects.json absent from disk
  const { dead } = auditCheck(disk, mods, SANDBOX);
  const globs = dead.map((d) => d.glob);
  has(globs, 'rinnegan/projects.json', 'dead globs');
});

check('audit does not call a (generated) file an orphan', () => {
  // A .js file, since auditCheck looks for orphans among code files only; the unlisted one proves it can report.
  const mods = seed({ m: '# m\n\n## Key Files\n\n- (generated) `m/gen.js` — machine written\n\n## Features\n' });
  const { orphan } = auditCheck(['m/gen.js', 'elsewhere/x.js'], mods, SANDBOX);
  eq(orphan.join(','), 'elsewhere/x.js', 'orphan');
});

// --- A gitignored file is never an orphan; when git cannot answer, nothing is dropped.
check('notIgnored drops gitignored files and keeps the rest; outside a repo it keeps all', () => {
  seed({});
  fs.writeFileSync(path.join(SANDBOX, '.gitignore'), 'vendor/\n');
  const files = ['vendor/x.js', 'src/y.js'];
  eq(JSON.stringify(notIgnored(files, SANDBOX)), JSON.stringify(files), 'not a repo yet');
  require('child_process').execSync('git init -q', { cwd: SANDBOX });
  eq(JSON.stringify(notIgnored(files, SANDBOX)), JSON.stringify(['src/y.js']), 'in a repo');
  eq(JSON.stringify(notIgnored(['src/y.js'], SANDBOX)), JSON.stringify(['src/y.js']), 'none ignored (exit 1)');
});

// --- Unrelated behaviour that must survive the change.
check('qa/ files are still read as freshness, never as code', () => {
  const mods = seed({ rinnegan: RINNEGAN_SPEC });
  const r = classify(['qa/rinnegan.md'], mods);
  eq(r.stale.length, 0, 'stale');
  eq(r.unmapped.length, 0, 'unmapped');
  has(r.qaTouched, 'rinnegan', 'qaTouched');
});

check('an unmapped file is still reported unmapped', () => {
  const mods = seed({ rinnegan: RINNEGAN_SPEC });
  const r = classify(['totally/elsewhere.js'], mods);
  has(r.unmapped, 'totally/elsewhere.js', 'unmapped');
});

check('globToRe still distinguishes * from **', () => {
  eq(globToRe('a/*.js').test('a/b.js'), true, 'single star matches sibling');
  eq(globToRe('a/*.js').test('a/b/c.js'), false, 'single star must not cross /');
  eq(globToRe('a/**').test('a/b/c.js'), true, 'double star crosses /');
});

// --- A spec that outgrows one file becomes a folder: qa/<module>/INDEX.md routes, and each
// qa/<module>/<piece>.md is a spec of its own, named by its path. Any depth.
const spec = (...globs) => '# x\n\n## Key Files\n\n' + globs.map((g) => '- `' + g + '`\n').join('') + '\n## Features\n';

check('a spec inside a folder is a module named by its path', () => {
  const mods = seed({ 'rinnegan/recall': spec('rinnegan/reactive.js') });
  eq(matchModule('rinnegan/reactive.js', mods), 'rinnegan/recall', 'module');
});

check('a spec two folders down is a module too', () => {
  const mods = seed({ 'rinnegan/search/semantic': spec('rinnegan/semantic.js') });
  eq(matchModule('rinnegan/semantic.js', mods), 'rinnegan/search/semantic', 'module');
});

check('an INDEX.md inside a folder is routing, never a module', () => {
  seed({});
  fs.mkdirSync(path.join(QA, 'rinnegan'), { recursive: true });
  fs.writeFileSync(path.join(QA, 'rinnegan', 'INDEX.md'), spec('rinnegan/reactive.js'));
  const mods = loadModules(QA);
  eq(mods.length, 0, 'modules loaded');
  has(classify(['rinnegan/reactive.js'], mods).unmapped, 'rinnegan/reactive.js', 'unmapped');
});

check('a nested spec goes stale on its code and clears when it is touched', () => {
  const mods = seed({ 'rinnegan/recall': spec('rinnegan/reactive.js') });
  eq(classify(['rinnegan/reactive.js'], mods).stale.join(','), 'rinnegan/recall', 'stale without the spec');
  eq(classify(['rinnegan/reactive.js', 'qa/rinnegan/recall.md'], mods).stale.length, 0, 'stale with the spec');
});

check('a piece naming a file beats its sibling catch-all', () => {
  const mods = seed({ 'rinnegan/data': spec('rinnegan/**'), 'rinnegan/recall': spec('rinnegan/reactive.js') });
  eq(matchModule('rinnegan/reactive.js', mods), 'rinnegan/recall', 'named file');
  eq(matchModule('rinnegan/lint.js', mods), 'rinnegan/data', 'catch-all');
});

check('a folder whose name ends in .md is walked, not read as a file', () => {
  const mods = seed({ 'odd.md/piece': spec('odd/a.js') });
  eq(matchModule('odd/a.js', mods), 'odd.md/piece', 'module');
});

check('flat and nested specs map side by side', () => {
  const mods = seed({ hooks: spec('hooks/**'), 'rinnegan/recall': spec('rinnegan/reactive.js') });
  eq(matchModule('hooks/guard.js', mods), 'hooks', 'flat');
  eq(matchModule('rinnegan/reactive.js', mods), 'rinnegan/recall', 'nested');
});

// --- Size: a spec past the Read tool's cap is cut off mid-read, and the reader thinks it read
// it all. oversized() names every spec whose estimated tokens exceed the cap.
check('oversized() names a spec past the cap and leaves a small one alone', () => {
  const mods = seed({ big: spec('big/a.js') + 'x'.repeat(50000), 'rinnegan/small': spec('small/a.js') });
  const over = oversized(mods, 10000).map((o) => o.module);
  eq(over.join(','), 'big', 'oversized');
});

// The printed command is run as it is, so its id must be one open-items.js accepts (kebab-case).
check('splitTodo() names a nested spec by project and path, with ~ for the home folder', () => {
  const cmd = splitTodo('rinnegan/Big_one', path.join(os.homedir(), '.my-app', 'qa'));
  eq(/--add (\S+) medium /.exec(cmd)[1], 'split-qa-my-app-rinnegan-big-one', 'id');
  eq(/'(.*)'$/.exec(cmd)[1], 'test ! -e ~/.my-app/qa/rinnegan/Big_one.md', 'check');
});
check('splitTodo() gives no command for a path the shell would read as more than a path', () => {
  for (const [m, dir] of [['a$(id)', 'p'], ['a`id`', 'p'], ["it's", 'p'], ['a', 'My Project'], ['a', 'x;id']]) {
    eq(splitTodo(m, path.join(os.homedir(), dir, 'qa')), null, m + ' in ' + dir);
  }
});

// --- (no spec): a file under a catch-all that no spec should own (a file map, an overview).
// It never raises STALE, is never called unmapped, and is reported out loud by name.
const NOSPEC_SPEC = spec('rinnegan/**').replace('## Features', '- (no spec) `rinnegan/INDEX.md` — file map, checked by audit 1m\n\n## Features');

check('a (no spec) file does not raise STALE and is reported by name', () => {
  const mods = seed({ 'rinnegan/data': NOSPEC_SPEC });
  const r = classify(['rinnegan/INDEX.md'], mods);
  eq(r.stale.length, 0, 'stale');
  eq(r.unmapped.length, 0, 'unmapped');
  eq((r.nospec || []).join(','), 'rinnegan/INDEX.md', 'nospec');
});

check('a (no spec) path beats the catch-all; its siblings still raise STALE', () => {
  const mods = seed({ 'rinnegan/data': NOSPEC_SPEC });
  eq(classify(['rinnegan/lint.js'], mods).stale.join(','), 'rinnegan/data', 'sibling');
  eq(classify(['rinnegan/INDEX.md', 'rinnegan/lint.js'], mods).stale.join(','), 'rinnegan/data', 'alongside a real change');
});

check('(no spec) is recognised regardless of case, and prose saying "no spec" is not a marker', () => {
  const upper = spec('rinnegan/**').replace('## Features', '- (No Spec) `rinnegan/INDEX.md` — x\n\n## Features');
  eq(classify(['rinnegan/INDEX.md'], seed({ 'rinnegan/data': upper })).stale.length, 0, 'case');
  const prose = spec('rinnegan/**').replace('## Features', '- `rinnegan/INDEX.md` — has no spec of its own\n\n## Features');
  eq(classify(['rinnegan/INDEX.md'], seed({ 'rinnegan/data': prose })).stale.join(','), 'rinnegan/data', 'prose');
});

check('audit reports a (no spec) glob pointing at nothing as DEAD', () => {
  const mods = seed({ 'rinnegan/data': NOSPEC_SPEC });
  const { dead } = auditCheck(['rinnegan/lint.js'], mods, SANDBOX);
  has(dead.map((d) => d.glob), 'rinnegan/INDEX.md', 'dead');
});

// --- The command itself, in a throwaway repo: which files git reports, and which folder answers.
const cp = require('child_process');
const git = (...a) => cp.execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: SANDBOX, encoding: 'utf8' });
const detect = (dir, ...a) => cp.spawnSync('node', [path.join(__dirname, 'qa-update.js'), '--detect', ...a], { cwd: dir, encoding: 'utf8' }).stdout.split('\n')[0];

check('--detect sees names git would quote, and renames, staged or not', () => {
  for (const name of ['é.js', 'a"b.js', 'a b.js', 'a -> b.js']) {
    seed({ m: spec('src/**') });
    fs.mkdirSync(path.join(SANDBOX, 'src'));
    git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'base');
    fs.writeFileSync(path.join(SANDBOX, 'src', name), 'let a = 1;\n');
    eq(detect(SANDBOX), 'STALE: m', name + ' unstaged');
    git('add', '-A');
    eq(detect(SANDBOX, '--staged'), 'STALE: m', name + ' staged');
    eq(detect(SANDBOX), 'STALE: m', name + ' staged, plain --detect');
  }
  git('commit', '-qm', 'file');
  git('mv', 'src/a -> b.js', 'src/moved.js');
  eq(detect(SANDBOX), 'STALE: m', 'rename');
  eq(detect(SANDBOX, '--staged'), 'STALE: m', 'rename, staged');
});

check('--detect from a nested project uses the nearest qa/, not the repo root', () => {
  seed({ outer: spec('src/**') });
  const inner = path.join(SANDBOX, 'apps', 'one');
  fs.mkdirSync(path.join(inner, 'qa'), { recursive: true }); fs.mkdirSync(path.join(inner, 'src', 'deep'), { recursive: true });
  fs.writeFileSync(path.join(inner, 'qa', 'INDEX.md'), '# INDEX\n');
  fs.writeFileSync(path.join(inner, 'qa', 'inner.md'), spec('src/**'));
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'base');
  fs.writeFileSync(path.join(inner, 'src', 'deep', 'x.js'), 'let a = 1;\n');
  eq(detect(path.join(inner, 'src', 'deep')), 'STALE: inner', 'from a subfolder');
});

check('without a qa/ folder, code decides between NO_QA_FOLDER and QA_NA', () => {
  seed({});
  fs.rmSync(QA, { recursive: true });
  git('init', '-q');
  fs.writeFileSync(path.join(SANDBOX, 'notes.md'), 'x\n');
  eq(detect(SANDBOX), 'QA_NA: no code files', 'docs only');
  fs.writeFileSync(path.join(SANDBOX, 'x.js'), 'let a = 1;\n');
  eq(detect(SANDBOX), 'NO_QA_FOLDER', 'with code');
});

check('toRepoRel turns ~/, absolute and backslash paths into repo paths', () => {
  const home = process.env.USERPROFILE || process.env.HOME;
  const root = path.join(home, 'proj');
  eq(toRepoRel('~/proj/src/x.js', root), 'src/x.js', '~/');
  eq(toRepoRel(root + '/src/x.js', root), 'src/x.js', 'absolute');
  eq(toRepoRel('src\\x.js', root), 'src/x.js', 'backslash');
  eq(toRepoRel('src/x.js', root), 'src/x.js', 'already relative');
});

fs.rmSync(SANDBOX, { recursive: true, force: true });
console.log(failed ? '\nFAILED' : '\nAll qa-update tests passed');
process.exit(failed ? 1 : 0);
