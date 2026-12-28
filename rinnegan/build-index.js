#!/usr/bin/env node
/**
 * build-index.js - Build trigger + graph indexes for recall
 *
 * Writes three cache files:
 *   trigger-index.json     — trigger phrase → [entry keys]
 *   graph-index.json       — entry key → {file, name, type, context, resolution?, definition?, decisions?, date?, retired?}
 *   index-fingerprint.txt  — shared/fingerprint.js reading, written last and only on a verified build
 *
 * Run at session start before reactive.js.
 */

const fs = require('fs');
const path = require('path');

const rinneganDir = path.join(require('os').homedir(), '.claude', 'rinnegan');
const cacheDir = path.join(require('os').homedir(), '.claude', 'cache', 'rinnegan');

const OUTPUTS = ['trigger-index.json', 'graph-index.json'];

// An index left behind by an interrupted write is present, non-empty and truncated, so
// existsSync cannot tell a whole index from half of one and the fast path below would
// pass the half through as fresh. One stat plus a 1-byte read per file is what keeps
// this affordable here: the full parse is charged only to the rebuild that has
// already paid for the work (verifyOutputs, bottom of file).
function looksComplete(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    if (size < 3) return false;
    const buf = Buffer.alloc(1);
    fs.readSync(fd, buf, 0, 1, size - 1);
    return buf.toString('utf8') === '}';
  } catch (e) {
    return false;
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch (e) { /* already gone */ }
  }
}

// Skip the rebuild when the source data is unchanged AND both outputs are on
// disk. The fingerprint compared here is the one written at the bottom of this
// file, and it is the same value reactive.js (`cachedFingerprint`) tests against, so both sides
// agree on what "fresh" means. Mirrors build-embeddings.js (`prevIndex._fingerprint === fingerprint`).
// Outputs are checked explicitly so a cleared cache still rebuilds even when the
// fingerprint matches. Any read error falls through to a full rebuild.
// Override with --force.
if (!process.argv.includes('--force')) {
  try {
    const cached = fs.readFileSync(path.join(cacheDir, 'index-fingerprint.txt'), 'utf8').trim();
    const complete = OUTPUTS.every((f) => looksComplete(path.join(cacheDir, f)));
    if (cached && complete && cached === require('./shared/fingerprint')()) process.exit(0);
  } catch (e) { /* no fingerprint yet, or unreadable -> rebuild */ }
}

let ontology, patterns, references, solutions;
try {
  ontology = JSON.parse(fs.readFileSync(path.join(rinneganDir, 'ontology.json'), 'utf8'));
  patterns = JSON.parse(fs.readFileSync(path.join(rinneganDir, 'patterns.json'), 'utf8'));
  references = JSON.parse(fs.readFileSync(path.join(rinneganDir, 'references.json'), 'utf8'));
} catch (e) {
  process.exit(1);
}
// solutions.json is optional only when it is absent: no file is a fresh install, and an
// empty set is the right index for it. A file that exists and does not parse used to be
// read as empty too, which dropped every solution from the indexes while the build
// exited 0 and stamped green. Fail before anything is written instead, so the last good
// index keeps serving.
try {
  solutions = JSON.parse(fs.readFileSync(path.join(rinneganDir, 'solutions.json'), 'utf8'));
} catch (e) {
  if (e.code !== 'ENOENT') fail('read solutions.json', ['solutions.json: present but unreadable or unparseable - ' + e.message]);
  solutions = { solutions: {} };
}

const concepts = ontology.concepts || {};
const pats = patterns.patterns || {};
const refs = references.references || {};
const sols = solutions.solutions || {};

// -- Build trigger index ------------------------------------------------------
const triggerIndex = {};

function addTrigger(phrase, key) {
  const lower = phrase.toLowerCase().trim();
  if (!lower) return;
  if (!triggerIndex[lower]) triggerIndex[lower] = [];
  if (!triggerIndex[lower].includes(key)) triggerIndex[lower].push(key);
}

// Patterns: explicit triggers
for (const [key, p] of Object.entries(pats)) {
  for (const t of [].concat(p.trigger || [])) {
    addTrigger(t, key);
  }
}

// Concepts: name + aliases (aliases can be strings, arrays, or nested objects)
const { extractStrings } = require('./shared/extract-text');

for (const [key, c] of Object.entries(concepts)) {
  addTrigger(c.name, key);
  for (const a of extractStrings(c.aliases)) {
    addTrigger(a, key);
  }
}

// References: name
for (const [key, r] of Object.entries(refs)) {
  addTrigger(r.name, key);
}

// Solutions: name + tech tags + explicit triggers
for (const [key, s] of Object.entries(sols)) {
  addTrigger(s.name, key);
  for (const t of (s.tech || [])) addTrigger(t, key);
  for (const t of [].concat(s.trigger || [])) addTrigger(t, key);
}

// -- Build graph index --------------------------------------------------------
const graphIndex = {};

function ensureNode(key, file, entry) {
  if (!graphIndex[key]) {
    graphIndex[key] = {
      file: file,
      name: entry.name || key,
      type: entry.type || '',
      context: entry.context || []
    };
    if (entry.resolution) graphIndex[key].resolution = entry.resolution;
    if (entry.definition) graphIndex[key].definition = entry.definition;
    if (!graphIndex[key].resolution && entry.fix) graphIndex[key].resolution = entry.fix;
    // A saved fix someone saw work (/digest writes `proof`); recall labels it [proven]
    if (typeof entry.proof === 'string' && entry.proof.trim()) graphIndex[key].proven = true;
    // Tool communities (reactive.js): what the note uses, and the tools it teaches a lesson about
    if (Array.isArray(entry.tools) && entry.tools.length) graphIndex[key].tools = entry.tools;
    if (Array.isArray(entry.teaches) && entry.teaches.length) graphIndex[key].teaches = entry.teaches;
    // A session summary's decisions: its headline is all recall shows otherwise (reactive.js lineFor)
    if (entry.type === 'session' && Array.isArray(entry.takeaways) && entry.takeaways.length) graphIndex[key].decisions = entry.takeaways;
    // ...and its date, from the digest file name, so recall can show which of two summaries is newer
    const day = entry.type === 'session' && String(entry.source || '').match(/(\d{4}-\d{2}-\d{2})_[^/]*\.json$/);
    if (day) graphIndex[key].date = day[1];
    // A resolved or archived entry stays indexed, so its key is still a known node
    // (lookup.js --include-retired reaches it from the data files), but reactive.js drops anything marked
    // here, so being put away keeps it out of auto-recall. lookup.js filters on the entry's
    // own `status` rather than this flag (it reads the data files directly, not the index),
    // so the two paths agree on what "put away" means without sharing a code path.
    if (entry.status === 'resolved' || entry.status === 'archived') graphIndex[key].retired = true;
  }
}

// Register all nodes
for (const [key, c] of Object.entries(concepts)) {
  ensureNode(key, 'ontology', c);
}
for (const [key, p] of Object.entries(pats)) {
  ensureNode(key, 'patterns', p);
}
for (const [key, r] of Object.entries(refs)) {
  ensureNode(key, 'references', r);
}
for (const [key, s] of Object.entries(sols)) {
  ensureNode(key, 'solutions', s);
}

// Source entry count, for the empty-index floor below.
const N = new Set([].concat(Object.keys(concepts), Object.keys(pats), Object.keys(refs), Object.keys(sols))).size;

// -- Verify, then publish -----------------------------------------------------
// Exiting 0 was this script's only signal to rinnegan-session.sh's build-index step, which
// touches build-index.stamp on it and nothing else; statusline.js's Systems check then reads
// that stamp as "Systems OK". So an empty or malformed index stamped healthy and looked identical to a
// good one. Same shape as build-graph-data.js being unwired until 2026-08-29: it
// rendered, so it never looked broken.
//
// Three ordered barriers, because each catches what the others cannot:
//   1. shape check BEFORE any write — a logic bug never reaches disk, so the previous
//      good index survives instead of being overwritten by the broken one
//   2. atomic publish — the rename is what makes a partial write impossible; a crash
//      mid-write leaves the draft, not a truncated live index
//   3. read-back parse AFTER the rename — proves what a reader will actually get
//
// The empty-index floor is conditional on N (source entries) so a genuinely empty brain
// is not reported as a failure: an empty index is the correct output for no input.
const SHAPE = {
  'trigger-index.json': (d) => d && typeof d === 'object' && (N === 0 || Object.keys(d).length > 0),
  'graph-index.json': (d) => d && typeof d === 'object' && (N === 0 || Object.keys(d).length > 0),
};

function fail(stage, problems) {
  // Drop the fingerprint rather than merely declining to write one. Writing it last is
  // not enough on its own: an earlier good build for the SAME source data has already
  // published a matching fingerprint, so leaving it in place lets the fast path above
  // (and the stale check in reactive.js run()) accept an index that just failed verification. Deleting it
  // makes both read paths miss and rebuild. Caught by test T4, 2026-09-04.
  try { fs.unlinkSync(path.join(cacheDir, 'index-fingerprint.txt')); } catch (e) { /* already absent */ }
  process.stderr.write('build-index: ' + stage + ' failed\n  ' + problems.join('\n  ') + '\n');
  process.exit(1);
}

// Barrier 1 — in memory, before anything is written.
const built = {
  'trigger-index.json': triggerIndex,
  'graph-index.json': graphIndex,
};
const unbuilt = OUTPUTS.filter((f) => !SHAPE[f](built[f]))
  .map((f) => f + ': built empty from ' + N + ' source entries');
if (unbuilt.length > 0) fail('pre-write shape check', unbuilt);

// Barrier 2 — atomic publish. shared/atomic-write.js writes a draft and renames, with
// backoff for the Windows case where a concurrent reader holds the destination open.
fs.mkdirSync(cacheDir, { recursive: true });
const atomicWrite = require('./shared/atomic-write');
try {
  for (const f of OUTPUTS) atomicWrite(path.join(cacheDir, f), JSON.stringify(built[f]));
} catch (e) {
  fail('atomic write', [e.code ? e.code + ': ' + e.message : e.message]);
}

// Barrier 3 — read back what a consumer will read.
const bad = [];
for (const f of OUTPUTS) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(cacheDir, f), 'utf8'));
    if (!SHAPE[f](parsed)) bad.push(f + ': parsed but empty (' + N + ' source entries)');
  } catch (e) {
    bad.push(f + ': ' + e.message);
  }
}
if (bad.length > 0) fail('post-write verification', bad);

// Written last and only on a verified build, so the fingerprint can never advertise a
// bad index as fresh.
fs.writeFileSync(path.join(cacheDir, 'index-fingerprint.txt'), require('./shared/fingerprint')());
