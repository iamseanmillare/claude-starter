#!/usr/bin/env node
/**
 * classify.test.js — --batch-auto tags untagged live entries and writes nothing else
 *
 * classify.js only sets `context` tags now. It must tag an untagged entry whose text names a
 * project folder, leave retired entries and session references alone (recall hides the first,
 * tag-digest.js tags the second), and never write a link field.
 *
 * Runs classify.js in a sandbox home (node's os.homedir() reads USERPROFILE on Windows), so
 * the live brain is never read or written. CLASSIFY=<path> runs another copy of the script.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');

const CLASSIFY = process.env.CLASSIFY || path.join(__dirname, 'classify.js');
const SANDBOX = path.join(os.tmpdir(), 'classify-test-' + process.pid);
const RD = path.join(SANDBOX, '.claude', 'rinnegan');

const TEXT = 'widgetco pipeline ingestion retries backoff queue';
const LINK_FIELDS = ['related', 'related_concepts', 'related_patterns', 'related_refs', 'used_by_patterns', 'used_by_refs'];

const fixture = () => ({
  ontology: { _meta: {}, concepts: {
    c_live: { name: 'Widget Pipeline', definition: TEXT, status: 'active' },
  } },
  patterns: { _meta: {}, patterns: {
    p_untagged: { name: 'Untagged', steps: [TEXT], status: 'active' },
    p_tagged: { name: 'Tagged', steps: [TEXT], context: ['general'], status: 'active' },
    p_archived: { name: 'Archived twin', steps: [TEXT], status: 'archived' },
    p_resolved: { name: 'Resolved twin', steps: [TEXT], status: 'resolved' },
  } },
  references: { _meta: {}, references: {
    s_untagged: { name: 'Session', type: 'session', description: TEXT, status: 'active' },
  } },
  projects: { projects: { widgetco: { patterns: ['/widgetco'] } } },
});

function seed(data) {
  fs.rmSync(SANDBOX, { recursive: true, force: true });
  fs.mkdirSync(RD, { recursive: true });
  for (const f of Object.keys(data)) fs.writeFileSync(path.join(RD, f + '.json'), JSON.stringify(data[f], null, 2) + '\n');
}
const read = (f) => JSON.parse(fs.readFileSync(path.join(RD, f + '.json'), 'utf8'));

function run(args) {
  const env = Object.assign({}, process.env, { USERPROFILE: SANDBOX, HOME: SANDBOX });
  const r = spawnSync('node', [CLASSIFY].concat(args), { env: env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error('classify.js exited ' + r.status + ': ' + (r.stderr || '').split('\n')[0]);
  return r.stdout;
}

let failed = 0;
function check(name, fn) {
  try { fn(); console.log('PASS ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + e.message); }
}

check('--batch-auto tags an untagged live entry from a project folder name', () => {
  seed(fixture());
  run(['--batch-auto']);
  assert.deepStrictEqual(read('patterns').patterns.p_untagged.context, ['widgetco']);
  assert.deepStrictEqual(read('ontology').concepts.c_live.context, ['widgetco']);
  assert.deepStrictEqual(read('patterns').patterns.p_tagged.context, ['general'], 'an already-tagged entry was retagged');
});

check('--batch-auto leaves retired entries and session references untagged', () => {
  seed(fixture());
  run(['--batch-auto']);
  const p = read('patterns').patterns;
  for (const k of ['p_archived', 'p_resolved']) assert.strictEqual(p[k].context, undefined, k + ' was tagged');
  assert.strictEqual(read('references').references.s_untagged.context, undefined, 'the session reference was tagged');
});

check('no command writes a link field', () => {
  seed(fixture());
  run(['--batch-auto']);
  run(['p_tagged', 'patterns']);
  for (const [f, c] of [['ontology', 'concepts'], ['patterns', 'patterns'], ['references', 'references']]) {
    for (const [k, e] of Object.entries(read(f)[c])) {
      const got = LINK_FIELDS.filter((x) => x in e);
      assert.strictEqual(got.length, 0, f + '.' + k + ' gained ' + got.join(', '));
    }
  }
});

check('--batch-auto --dry-run writes nothing', () => {
  seed(fixture());
  const before = fs.readFileSync(path.join(RD, 'patterns.json'), 'utf8');
  assert.ok(run(['--batch-auto', '--dry-run']).includes('p_untagged: +ctx(widgetco)'), 'dry run did not report the tag');
  assert.strictEqual(fs.readFileSync(path.join(RD, 'patterns.json'), 'utf8'), before);
});

fs.rmSync(SANDBOX, { recursive: true, force: true });
if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all passed');
