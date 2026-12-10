#!/usr/bin/env node
/**
 * tag-digest.test.js — a session summary becomes a reference and touches nothing else
 *
 * tag-digest.js used to link each session reference to concepts and patterns it named, and to
 * write back-links on them. Recall follows no links, so it now writes the reference alone: no
 * link fields on it, and ontology.json and patterns.json left byte-identical.
 *
 * Runs tag-digest.js in a sandbox home (node's os.homedir() reads USERPROFILE on Windows),
 * so the live brain is never read or written. TAG=<path> runs another copy of the script.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');

const TAG = process.env.TAG || path.join(__dirname, 'tag-digest.js');
const SANDBOX = path.join(os.tmpdir(), 'tag-digest-test-' + process.pid);
const RD = path.join(SANDBOX, '.claude', 'rinnegan');
const KEY = 'session_s1';
const LINK_FIELDS = ['related', 'related_concepts', 'related_patterns', 'related_refs', 'used_by_patterns', 'used_by_refs'];

const digest = {
  session_id: 's1', date: '2026-01-01', project: 'dotfiles', source: 'skill', duration_turns: 8,
  headline: 'Hardened the Atomic Writes path',
  digest: 'Removed 27 links that went to Claude Code by mistake.',
  decisions: ['Keep the hub concept clean', 'd2', 'd3', 'd4', 'd5', 'Sixth decision, past the old cap of five'],
  topics: ['atomic-write'],
};
const raw = f => fs.readFileSync(path.join(RD, f + '.json'), 'utf8');

function seed() {
  fs.rmSync(SANDBOX, { recursive: true, force: true });
  fs.mkdirSync(RD, { recursive: true });
  const data = {
    ontology: { _meta: {}, concepts: {
      claude_code: { name: 'Claude Code' },
      atomic_writes: { name: 'Atomic Writes' },
    } },
    patterns: { _meta: {}, patterns: {
      p_atomic: { name: 'Write data files through atomic-write', tags: ['atomic-write'] },
    } },
    references: { _meta: {}, references: {} },
  };
  for (const f of Object.keys(data)) fs.writeFileSync(path.join(RD, f + '.json'), JSON.stringify(data[f], null, 2) + '\n');
  fs.writeFileSync(path.join(SANDBOX, 'digest.json'), JSON.stringify(digest));
}

let failed = 0;
function check(name, fn) {
  try { fn(); console.log('PASS ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + e.message); }
}

seed();
const before = { ontology: raw('ontology'), patterns: raw('patterns') };
const env = Object.assign({}, process.env, { USERPROFILE: SANDBOX, HOME: SANDBOX });
const r = spawnSync('node', [TAG, path.join(SANDBOX, 'digest.json')], { env: env, encoding: 'utf8' });
const ref = JSON.parse(raw('references')).references[KEY];

check('the digest is tagged as a session reference with its project', () => {
  assert.strictEqual(r.status, 0, 'exit ' + r.status + ' ' + r.stderr);
  assert.strictEqual(ref.type, 'session');
  assert.deepStrictEqual(ref.context, ['dotfiles']);
});

check('the reference keeps every decision, not the first five', () => {
  assert.deepStrictEqual(ref.takeaways, digest.decisions);
});

check('the reference carries no link fields', () => {
  const got = LINK_FIELDS.filter((x) => x in ref);
  assert.strictEqual(got.length, 0, 'link fields: ' + got.join(', '));
});

check('ontology.json and patterns.json are left byte-identical', () => {
  assert.strictEqual(raw('ontology'), before.ontology, 'ontology.json changed');
  assert.strictEqual(raw('patterns'), before.patterns, 'patterns.json changed');
});

// A session that runs past midnight keeps its first day's file name when /digest is re-run, while
// the digest's `date` moves to the next day. The source must name the file that exists.
check('the source names the digest file it was tagged from, not one rebuilt from its date', () => {
  const dir = path.join(RD, 'digests');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, '2025-12-31_s2.json');
  fs.writeFileSync(file, JSON.stringify(Object.assign({}, digest, { session_id: 's2', date: '2026-01-01' })));
  const t = spawnSync('node', [TAG, file], { env: env, encoding: 'utf8' });
  assert.strictEqual(t.status, 0, 'exit ' + t.status + ' ' + t.stderr);
  const src = JSON.parse(raw('references')).references.session_s2.source;
  assert.strictEqual(src, '~/.claude/rinnegan/digests/2025-12-31_s2.json');
  assert.ok(fs.existsSync(path.join(SANDBOX, src.slice(2))), 'source does not exist: ' + src);
});

fs.rmSync(SANDBOX, { recursive: true, force: true });
console.log(failed ? failed + ' FAILED' : 'all PASS');
process.exit(failed ? 1 : 0);
