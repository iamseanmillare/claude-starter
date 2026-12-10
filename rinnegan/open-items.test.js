#!/usr/bin/env node
/**
 * open-items.test.js — the contract for `open-items.js --add` and `--done`, the writes besides /digest.
 *
 * --add must add exactly one todo item to the folder's own list (a company's list when the project
 * names one), and refuse, writing nothing, on a bad id or priority, a duplicate id, or a list file
 * it cannot parse. --done must delete exactly that item, and refuse while its check fails. Runs a copy of the script in a temp tree, so no live list is read or written.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SANDBOX = path.join(os.tmpdir(), 'open-items-test-' + process.pid);
const RD = path.join(SANDBOX, 'rinnegan');
const LISTS = path.join(RD, 'open-items');
const DEMO = path.join(SANDBOX, 'work', 'oi-demo');
const SUB = path.join(SANDBOX, 'work', 'oi-sub');

function seed() {
  fs.rmSync(SANDBOX, { recursive: true, force: true });
  fs.mkdirSync(path.join(RD, 'shared'), { recursive: true });
  fs.mkdirSync(LISTS, { recursive: true });
  fs.mkdirSync(DEMO, { recursive: true });
  fs.mkdirSync(SUB, { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'open-items.js'), path.join(RD, 'open-items.js'));
  for (const f of ['detect-project.js', 'atomic-write.js']) {
    fs.copyFileSync(path.join(__dirname, 'shared', f), path.join(RD, 'shared', f));
  }
  fs.writeFileSync(path.join(RD, 'projects.json'), JSON.stringify({ projects: {
    'oi-demo': { patterns: ['/oi-demo'] },
    'oi-sub': { patterns: ['/oi-sub'], company: 'oi-acme' },
  } }));
}

function add(cwd, ...args) {
  const r = spawnSync(process.execPath, [path.join(RD, 'open-items.js'), '--add', ...args], { cwd, encoding: 'utf8' });
  return { status: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}
const list = (tag) => JSON.parse(fs.readFileSync(path.join(LISTS, tag + '.json'), 'utf8'));

let failed = false;
function check(name, fn) {
  try { fn(); console.log('PASS ' + name); }
  catch (e) { failed = true; console.log('FAIL ' + name + '\n     ' + e.message); }
}
function eq(actual, expected, what) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(what + ': expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
  }
}

check('adds one todo item to a new list, with its check and today\'s date', () => {
  seed();
  const r = add(DEMO, 'fix-a-thing', 'medium', 'The thing works', 'test -e ~/x');
  eq(r.status, 0, 'exit');
  eq(r.out, 'added oi-demo:fix-a-thing', 'stdout');
  const l = list('oi-demo');
  eq(l.project, 'oi-demo', 'project');
  eq(l.items.length, 1, 'items');
  const it = l.items[0];
  eq([it.id, it.text, it.state, it.priority, it.check], ['fix-a-thing', 'The thing works', 'todo', 'medium', 'test -e ~/x'], 'item');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(it.added)) throw new Error('added is not a date: ' + it.added);
});

check('appends to an existing list and leaves its items as they were', () => {
  seed();
  const before = { project: 'oi-demo', items: [{ id: 'old', text: 'Old goal', state: 'doing', priority: 'high', added: '2000-01-01' }] };
  fs.writeFileSync(path.join(LISTS, 'oi-demo.json'), JSON.stringify(before));
  eq(add(DEMO, 'new-one', 'low', 'New goal').status, 0, 'exit');
  const l = list('oi-demo');
  eq(l.items[0], before.items[0], 'old item untouched');
  eq(l.items[1].id, 'new-one', 'new item last');
  eq('check' in l.items[1], false, 'no check key when none given');
});

check('a project with a company writes the company\'s list', () => {
  seed();
  eq(add(SUB, 'shared-goal', 'high', 'Goal').out, 'added oi-acme:shared-goal', 'stdout');
  eq(fs.existsSync(path.join(LISTS, 'oi-sub.json')), false, 'no per-project file');
  eq(list('oi-acme').items[0].id, 'shared-goal', 'company list');
});

check('refuses a duplicate id, a bad id, a bad priority and an empty goal, writing nothing', () => {
  seed();
  add(DEMO, 'once', 'medium', 'Goal');
  const bytes = fs.readFileSync(path.join(LISTS, 'oi-demo.json'), 'utf8');
  for (const [args, what] of [
    [['once', 'medium', 'Again'], 'duplicate'],
    [['Not Kebab', 'medium', 'Goal'], 'bad id'],
    [['ok-id', 'urgent', 'Goal'], 'bad priority'],
    [['ok-id', 'medium', '   '], 'empty goal'],
  ]) {
    const r = add(DEMO, ...args);
    eq(r.status, 1, what + ' exit');
    if (!/nothing written/.test(r.err)) throw new Error(what + ': stderr does not say nothing was written: ' + r.err);
  }
  eq(fs.readFileSync(path.join(LISTS, 'oi-demo.json'), 'utf8'), bytes, 'list bytes unchanged');
});

check('refuses a list file it cannot parse rather than overwrite it', () => {
  seed();
  fs.writeFileSync(path.join(LISTS, 'oi-demo.json'), '{ broken');
  const r = add(DEMO, 'any', 'medium', 'Goal');
  eq(r.status, 1, 'exit');
  eq(fs.readFileSync(path.join(LISTS, 'oi-demo.json'), 'utf8'), '{ broken', 'file untouched');
});

check('refuses a folder that belongs to no project', () => {
  seed();
  const r = add(SANDBOX, 'any', 'medium', 'Goal');
  eq(r.status, 1, 'exit');
  eq(fs.readdirSync(LISTS), [], 'no list written');
});

function done(cwd, id) {
  const r = spawnSync(process.execPath, [path.join(RD, 'open-items.js'), '--done', id], { cwd, encoding: 'utf8' });
  return { status: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

check('--done deletes the item and leaves the rest; a company project closes in the company list', () => {
  seed();
  add(DEMO, 'keep-me', 'high', 'Keep');
  add(DEMO, 'finish-me', 'low', 'Finish');
  const r = done(DEMO, 'finish-me');
  eq([r.status, r.out], [0, 'done oi-demo:finish-me'], 'result');
  eq(list('oi-demo').items.map((i) => i.id), ['keep-me'], 'remaining');
  add(SUB, 'acme-goal', 'medium', 'Goal');
  eq(done(SUB, 'acme-goal').out, 'done oi-acme:acme-goal', 'company stdout');
  eq(list('oi-acme').items, [], 'company list emptied');
});

check('--done runs the item\'s check: refused while it fails, done once it passes', () => {
  seed();
  const marker = path.join(SANDBOX, 'marker');
  add(DEMO, 'checked', 'medium', 'Goal', 'test -e ' + marker);
  const bytes = fs.readFileSync(path.join(LISTS, 'oi-demo.json'), 'utf8');
  const r = done(DEMO, 'checked');
  eq(r.status, 1, 'failing check exit');
  if (!/check does not pass.*nothing written/.test(r.err)) throw new Error('stderr: ' + r.err);
  eq(fs.readFileSync(path.join(LISTS, 'oi-demo.json'), 'utf8'), bytes, 'list bytes unchanged');
  fs.writeFileSync(marker, '');
  eq(done(DEMO, 'checked').status, 0, 'passing check exit');
  eq(list('oi-demo').items, [], 'deleted');
});

check('--add takes pending, with or without a --waiting note', () => {
  seed();
  eq(add(DEMO, 'blocked', 'pending', 'Logo is on the site', '--waiting', 'Michael sends the files').status, 0, 'exit');
  eq(add(DEMO, 'later', 'pending', 'Report sent', 'test -e ~/r').status, 0, 'no note');
  const [a, b] = list('oi-demo').items;
  eq([a.priority, a.waiting, a.check], ['pending', 'Michael sends the files', undefined], 'with note');
  eq([b.priority, b.waiting, b.check], ['pending', undefined, 'test -e ~/r'], 'without note');
});

check('--done refuses an unknown id, an unparseable list and a folder with no project', () => {
  seed();
  add(DEMO, 'only', 'medium', 'Goal');
  eq(done(DEMO, 'nope').status, 1, 'unknown id');
  eq(list('oi-demo').items.length, 1, 'item kept');
  fs.writeFileSync(path.join(LISTS, 'oi-demo.json'), '{ broken');
  eq(done(DEMO, 'only').status, 1, 'unparseable');
  eq(fs.readFileSync(path.join(LISTS, 'oi-demo.json'), 'utf8'), '{ broken', 'file untouched');
  eq(done(SANDBOX, 'only').status, 1, 'no project');
});

fs.rmSync(SANDBOX, { recursive: true, force: true });
console.log(failed ? '\nFAILED' : '\nAll open-items tests passed');
process.exit(failed ? 1 : 0);
