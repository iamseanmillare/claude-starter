#!/usr/bin/env node
/**
 * build-embeddings.js — build/refresh the semantic vector index.
 *
 * Reads the 4 data files (ontology, patterns, references, solutions), extracts
 * text per entry (shared/extract-text.js),
 * embeds new/changed entries, and writes cache/rinnegan/embeddings.json.
 *
 * Incremental: entries whose content hash is unchanged keep their existing
 * vector, so steady-state rebuilds only embed what actually changed.
 *
 * Usage:
 *   node build-embeddings.js          — incremental build
 *   node build-embeddings.js --force  — re-embed everything
 *   node build-embeddings.js --background — start the build detached and return at once (session start)
 *   require('./build-embeddings').buildEmbeddings({ quiet: true })
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const { extractText } = require('./shared/extract-text');
const atomicWrite = require('./shared/atomic-write');
const computeFingerprint = require('./shared/fingerprint');
const { embedBatch, chunkText, MODEL, DIM, CHUNK_TOKENS, CHUNK_OVERLAP } = require('./embed');

// The windowing a stored record was cut with. While the index carries the current value, a
// record whose text hash matches keeps its window count, so its shape is trusted without
// re-tokenizing; a change here re-checks every record once.
const CHUNK_SIG = `${CHUNK_TOKENS}/${CHUNK_OVERLAP}`;

const rinneganDir = path.join(os.homedir(), '.claude', 'rinnegan');
const cacheDir = path.join(os.homedir(), '.claude', 'cache', 'rinnegan');
const indexPath = path.join(cacheDir, 'embeddings.json');

const SOURCES = [
  ['ontology.json', 'concepts', 'ontology'],
  ['patterns.json', 'patterns', 'patterns'],
  ['references.json', 'references', 'references'],
  ['solutions.json', 'solutions', 'solutions']
];

function loadEntries() {
  const entries = {}; // key -> { file, text }
  for (const [fileName, dataKey, fileLabel] of SOURCES) {
    let raw;
    try { raw = JSON.parse(fs.readFileSync(path.join(rinneganDir, fileName), 'utf8')); }
    catch (e) { continue; }
    const bag = raw[dataKey] || {};
    for (const [key, entry] of Object.entries(bag)) {
      if (!entry || typeof entry !== 'object') continue;
      // A session summary's decisions each get a vector of their own (`dvecs`), so a question
      // about one decision can find the summary its whole-text vector dilutes. Only
      // `semantic.js --decision-slots` reads them; the ranking itself never does.
      const decisions = entry.type === 'session' && Array.isArray(entry.takeaways)
        ? entry.takeaways.filter(t => typeof t === 'string' && t.trim()) : [];
      entries[key] = { file: fileLabel, text: extractText(entry), decisions };
    }
  }
  return entries;
}

function hashText(text) {
  return crypto.createHash('sha1').update(MODEL + '|' + text).digest('hex').slice(0, 16);
}

function round(vec) {
  const out = new Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = Math.round(vec[i] * 1e6) / 1e6;
  return out;
}

async function buildEmbeddings(opts = {}) {
  const quiet = !!opts.quiet;
  const force = !!opts.force;
  const log = (...a) => { if (!quiet) console.log(...a); };

  const entries = loadEntries();
  const keys = Object.keys(entries);

  // Load existing index for incremental reuse
  let existing = {};
  let prevIndex = null;
  if (!force) {
    try {
      const prev = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      if (prev._model === MODEL) { existing = prev.vectors || {}; prevIndex = prev; }
    } catch (e) {}
  }
  const trustShapes = !!prevIndex && prevIndex._chunk === CHUNK_SIG;

  const vectors = {};
  const toEmbed = []; // { key, file, hash, windows: [text, ...] }
  let reused = 0, chunked = 0;

  for (const key of keys) {
    const { file, text, decisions } = entries[key];
    const hash = hashText(text);
    const dhash = decisions.length ? hashText(decisions.join('\n')) : undefined;
    // Windows are derived from the same text the hash covers, so a matching hash
    // implies a matching window count. The shape is still checked rather than
    // assumed: a record stored before chunking existed has one `vec` where a long
    // entry now needs several `vecs`, and must be rebuilt even though its text
    // never changed. Under a matching CHUNK_SIG the hash alone settles the window count,
    // so only a record with a well-formed vector skips the tokenizer.
    const prev = existing[key];
    const decOk = prev && prev.dhash === dhash
      && (!dhash || (Array.isArray(prev.dvecs) && prev.dvecs.length === decisions.length));
    const storedOk = prev && (Array.isArray(prev.vec) ? prev.vec.length === DIM
      : Array.isArray(prev.vecs) && prev.vecs.length > 1 && prev.vecs.every(v => Array.isArray(v) && v.length === DIM));
    if (trustShapes && decOk && storedOk && prev.hash === hash) {
      vectors[key] = prev; // unchanged — reuse
      reused++;
      if (Array.isArray(prev.vecs)) chunked++;
      continue;
    }
    const windows = await chunkText(text || key);
    if (windows.length > 1) chunked++;
    const shapeOk = prev && prev.hash === hash && (windows.length === 1
      ? Array.isArray(prev.vec) && prev.vec.length === DIM
      : Array.isArray(prev.vecs) && prev.vecs.length === windows.length
        && prev.vecs.every(v => Array.isArray(v) && v.length === DIM))
      && decOk;
    if (shapeOk) {
      vectors[key] = prev; // unchanged — reuse
      reused++;
    } else {
      toEmbed.push({ key, file, hash, windows, dhash, decisions });
    }
  }

  log(`Entries: ${keys.length} | reuse: ${reused} | (re)embed: ${toEmbed.length}` +
    ` | multi-window: ${chunked}`);

  // Embed changed entries in batches. A long entry contributes several windows to the
  // same batch, so batches are filled by window count rather than by entry count.
  const BATCH = 32;
  let pending = [];   // { key, file, hash, texts: [...], nWin, dhash }
  let windowCount = 0;
  const flush = async () => {
    if (!pending.length) return;
    const flat = [];
    for (const p of pending) flat.push(...p.texts);
    const vecs = await embedBatch(flat);
    let at = 0;
    for (const p of pending) {
      const mine = vecs.slice(at, at + p.texts.length).map(round);
      at += p.texts.length;
      const win = mine.slice(0, p.nWin), dec = mine.slice(p.nWin);
      const rec = win.length === 1
        ? { file: p.file, hash: p.hash, vec: win[0] }
        : { file: p.file, hash: p.hash, vecs: win };
      if (p.dhash) { rec.dhash = p.dhash; rec.dvecs = dec; }
      vectors[p.key] = rec;
    }
    pending = [];
    windowCount = 0;
  };
  // A cold rebuild runs for minutes. Saving after every full batch
  // lets a killed run resume: the next run reuses each saved record by its hash. The partial file
  // carries no _fingerprint, so isStale() stays true until a run completes. Temp file then rename,
  // like the final write.
  // An edited entry still waiting keeps its old vector in the partial file, so searches during the
  // build still find it; its hash no longer matches, so a resumed run re-embeds it.
  const waiting = {};
  for (const t of toEmbed) { const p = existing[t.key]; if (p && (p.hash !== t.hash || p.dhash !== t.dhash)) waiting[t.key] = p; }
  const savePartial = () => {
    fs.mkdirSync(cacheDir, { recursive: true });
    atomicWrite(indexPath, JSON.stringify({ _model: MODEL, _dim: DIM, _chunk: CHUNK_SIG, _partial: true, vectors: { ...waiting, ...vectors } }));
  };
  let done = 0;
  for (const item of toEmbed) {
    const texts = item.windows.concat(item.decisions);
    if (windowCount + texts.length > BATCH) { await flush(); savePartial(); }
    pending.push({ key: item.key, file: item.file, hash: item.hash, texts, nWin: item.windows.length, dhash: item.dhash });
    windowCount += texts.length;
    done++;
    if (!quiet && toEmbed.length > BATCH && done % BATCH === 0) {
      log(`  embedded ${done}/${toEmbed.length}`);
    }
  }
  await flush();

  const fingerprint = computeFingerprint();
  // Nothing re-embedded, nothing removed, same windowing and same source files: the file on
  // disk already holds exactly this, so the rewrite is skipped.
  if (trustShapes && !toEmbed.length && keys.length === Object.keys(existing).length
    && prevIndex._fingerprint === fingerprint) {
    log('Unchanged, not rewritten → ' + indexPath);
    return prevIndex;
  }

  const index = {
    _model: MODEL,
    _dim: DIM,
    _chunk: CHUNK_SIG,
    _fingerprint: fingerprint,
    _built: new Date().toISOString().slice(0, 10),
    vectors
  };

  fs.mkdirSync(cacheDir, { recursive: true });
  atomicWrite(indexPath, JSON.stringify(index)); // compact: indenting puts every number on its own line
  const nVec = Object.values(vectors)
    .reduce((n, r) => n + (Array.isArray(r.vecs) ? r.vecs.length : 1), 0);
  const nDec = Object.values(vectors).reduce((n, r) => n + (Array.isArray(r.dvecs) ? r.dvecs.length : 0), 0);
  log(`Wrote ${Object.keys(vectors).length} entries / ${nVec} vectors + ${nDec} decision vectors → ${indexPath}`);
  return index;
}

// Returns true if the index is missing or stale vs current source files.
function isStale() {
  try {
    const prev = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    return prev._model !== MODEL || prev._fingerprint !== computeFingerprint();
  } catch (e) {
    return true;
  }
}

// --background: session start must not wait for indexing, which can outlast its hook timeout. The
// marker holds the running build's pid and is removed only when that build succeeds, so one left by
// a dead process means the last build failed: exit 1 then (after starting a new one), and the
// missing sentinel stamp shows it on the status line. A build still running is left alone.
const markerPath = path.join(cacheDir, 'embeddings-build.pid');
const MARKER_NEW_MS = 10e3;       // just created: its pid may not be written yet
const MARKER_MAX_MS = 60 * 60e3;  // older than this, the pid may belong to another process by now

function markerState() {
  try {
    const age = Date.now() - fs.statSync(markerPath).mtimeMs;
    if (age < MARKER_NEW_MS) return 'running';
    process.kill(Number(fs.readFileSync(markerPath, 'utf8')) || NaN, 0);
    return age < MARKER_MAX_MS ? 'running' : 'failed';
  } catch (e) { return e.code === 'ENOENT' ? 'none' : 'failed'; }
}

function startBackground() {
  const state = markerState();
  if (state === 'running') return 0;
  fs.mkdirSync(cacheDir, { recursive: true });
  if (state === 'failed') fs.rmSync(markerPath, { force: true });
  try { fs.closeSync(fs.openSync(markerPath, 'wx')); } catch (e) { return 0; } // another start won
  const child = require('child_process').spawn(process.execPath, [__filename, '--marked'], { detached: true, stdio: 'ignore', windowsHide: true });
  if (!child.pid) return 1;
  fs.writeFileSync(markerPath, String(child.pid));
  try { os.setPriority(child.pid, 10); } catch (e) {} // give way to the session that is starting
  child.unref();
  return state === 'failed' ? 1 : 0;
}

module.exports = { buildEmbeddings, isStale, indexPath };

if (require.main === module) {
  const force = process.argv.includes('--force');
  if (process.argv.includes('--background')) process.exitCode = startBackground();
  else buildEmbeddings({ force }).then(() => {
    if (process.argv.includes('--marked')) fs.rmSync(markerPath, { force: true });
  }).catch(e => { console.error(e); process.exit(1); });
}
