#!/usr/bin/env node
/**
 * semantic.js — meaning-based search over the rinnegan brain.
 *
 * Embeds the query and ranks every entry by cosine similarity (understands
 * meaning, not just keywords), then applies a small exact-token boost so rare
 * literal matches (function names, jargon) still surface. Self-refreshes the
 * vector index when source files have changed.
 *
 * Usage:
 *   node semantic.js "<query>"              — top results, human-readable
 *   node semantic.js "<query>" --top 5      — limit results
 *   node semantic.js "<query>" --json       — structured output (for agents)
 *   node semantic.js "<query>" --threshold 0.3
 *   node semantic.js "<query>" --no-refresh — read existing index only, never
 *                                             rebuild (hot paths like reactive.js)
 *   node semantic.js "<query>" --score-keys a,b,c --json
 *                                           — also report each named entry's raw cosine
 *                                             closeness to the query, under "scores".
 *                                             One model load serves both the ranking and
 *                                             the scores, which is what lets reactive.js
 *                                             gate its candidates without a second process.
 *
 * Run from the command line it is first a client of semantic-server.js, which keeps the model,
 * the index and the data loaded: it sends its arguments over a local socket and prints the
 * answer. With no server it answers in-process exactly as before and starts one in the
 * background for the next call. Both paths print the output of the same answer() function.
 * Only the real home is served (os.userInfo, which reads the user record, not $HOME): a
 * redirected HOME (bench harness, test sandboxes) always runs in-process, so it never reads
 * another home's data nor leaves one server per fake home. RINNEGAN_SEMANTIC_SERVER=0 opts out.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');

const { extractText } = require('./shared/extract-text');
const { STOP_SET } = require('./shared/stop-words');
const { embedText, embedBatch, cosineSim } = require('./embed');
const { buildEmbeddings, isStale, indexPath } = require('./build-embeddings');

const rinneganDir = path.join(os.homedir(), '.claude', 'rinnegan');

const SOURCES = [
  ['ontology.json', 'concepts', 'ontology'],
  ['patterns.json', 'patterns', 'patterns'],
  ['references.json', 'references', 'references'],
  ['solutions.json', 'solutions', 'solutions']
];

// One-shot calls parse each file once either way; a long-lived server re-parses only a file
// whose mtime or size changed, which is how new memories reach it without a restart.
const parsed = {};
function readCached(file, parse) {
  let st;
  try { st = fs.statSync(file); } catch (e) { delete parsed[file]; throw e; }
  const sig = st.mtimeMs + ':' + st.size;
  if (!parsed[file] || parsed[file].sig !== sig) parsed[file] = { sig, value: parse(fs.readFileSync(file, 'utf8')) };
  return parsed[file].value;
}

let dataCache = null;
function loadData() {
  const sig = SOURCES.map(([f]) => { try { const s = fs.statSync(path.join(rinneganDir, f)); return s.mtimeMs + ':' + s.size; } catch (e) { return '-'; } }).join('|');
  if (dataCache && dataCache.sig === sig) return dataCache.value;
  dataCache = { sig, value: readData() };
  return dataCache.value;
}

function readData() {
  const byKey = {}; // key -> { file, entry, text }
  for (const [fileName, dataKey, fileLabel] of SOURCES) {
    let raw;
    try { raw = JSON.parse(fs.readFileSync(path.join(rinneganDir, fileName), 'utf8')); }
    catch (e) { continue; }
    for (const [key, entry] of Object.entries(raw[dataKey] || {})) {
      if (!entry || typeof entry !== 'object') continue;
      byKey[key] = { file: fileLabel, entry, text: extractText(entry).toLowerCase() };
    }
  }
  return byKey;
}

function queryTokens(q) {
  return q.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter(w => w.length >= 3 && !STOP_SET[w]);
}

function snippetFor(entry, file) {
  if (file === 'ontology') return entry.definition || '';
  if (file === 'references') return entry.description || '';
  if (file === 'patterns') {
    return entry.resolution || entry.value || (entry.steps && entry.steps[0]) || entry.anti_pattern || '';
  }
  if (file === 'solutions') return entry.fix || entry.resolution || entry.root_cause || '';
  return '';
}

// An entry holds one vector, or several windows when it was too long for the model's
// 512-token input (build-embeddings.js / embed.js chunkText). Its score is its BEST
// window's score: an entry is about the query if any part of it is. Returns null when
// the record carries no usable vector, so callers skip it rather than score it as 0.
//
// Max-pooling gives a long entry several chances to match where a short one gets one.
// That bias is accepted - the alternative, averaging, dilutes a strong match in one
// window with the unrelated rest of the entry, which is the truncation problem again
// in a different form.
function bestCosine(qvec, rec) {
  if (Array.isArray(rec.vec)) return cosineSim(qvec, rec.vec);
  if (!Array.isArray(rec.vecs) || !rec.vecs.length) return null;
  let best = -Infinity;
  for (const v of rec.vecs) {
    if (!Array.isArray(v)) continue;
    const s = cosineSim(qvec, v);
    if (s > best) best = s;
  }
  return best === -Infinity ? null : best;
}

// Rank every vector in the index against one query embedding. Shared by the
// single-query and --batch-json paths so the scoring logic never drifts.
function rankAgainstIndex(qvec, queryStr, index, data, top, threshold) {
  const qtokens = queryTokens(queryStr);
  const scored = [];
  for (const [key, rec] of Object.entries(index.vectors || {})) {
    const semantic = bestCosine(qvec, rec);
    if (semantic === null) continue;
    // Exact-token boost: fraction of query tokens literally present in the entry
    let overlap = 0;
    if (qtokens.length && data[key]) {
      let hit = 0;
      for (const t of qtokens) if (data[key].text.includes(t)) hit++;
      overlap = hit / qtokens.length;
    }
    const combined = semantic * 0.85 + overlap * 0.15;
    scored.push({ key, file: rec.file, semantic, overlap, combined });
  }
  scored.sort((a, b) => b.combined - a.combined);
  return scored.filter(s => s.combined >= threshold).slice(0, top);
}

// --decision-slots N: up to N session summaries not already ranked, chosen by their best single
// decision vector (build-embeddings.js `dvecs`) with the same formula and floor. A summary's
// whole-text vector dilutes a question about one of its many decisions, so the right summary can
// rank far below the top; scoring every decision in the main ranking instead let summaries take
// most top slots on ordinary prompts. Separate slots leave the main ranking exactly as it was.
function decisionSlots(qvec, queryStr, index, data, taken, n, threshold) {
  const qtokens = queryTokens(queryStr);
  const have = new Set(taken.map(s => s.key));
  const scored = [];
  for (const [key, rec] of Object.entries(index.vectors || {})) {
    if (have.has(key) || !Array.isArray(rec.dvecs) || !rec.dvecs.length) continue;
    const semantic = bestCosine(qvec, { vecs: rec.dvecs });
    if (semantic === null) continue;
    let overlap = 0;
    if (qtokens.length && data[key]) {
      let hit = 0;
      for (const t of qtokens) if (data[key].text.includes(t)) hit++;
      overlap = hit / qtokens.length;
    }
    scored.push({ key, file: rec.file, semantic, overlap, combined: semantic * 0.85 + overlap * 0.15 });
  }
  scored.sort((a, b) => b.combined - a.combined);
  return scored.filter(s => s.combined >= threshold).slice(0, n);
}

function toJsonResults(results, data) {
  return results.map(s => {
    const d = data[s.key];
    return {
      key: s.key,
      file: s.file,
      name: d ? (d.entry.name || s.key) : s.key,
      score: Math.round(s.combined * 1000) / 1000,
      semantic: Math.round(s.semantic * 1000) / 1000,
      snippet: d ? snippetFor(d.entry, s.file) : ''
    };
  });
}

async function loadIndex(noRefresh) {
  // --no-refresh (hot paths like reactive.js): read the existing index only,
  // never trigger an embeddings rebuild mid-prompt. Missing index → empty index;
  // the caller degrades to keyword recall. The session-start hook keeps it fresh.
  if (noRefresh) {
    try { return readCached(indexPath, JSON.parse); }
    catch (e) { return { vectors: {} }; }
  }
  if (isStale()) await buildEmbeddings({ quiet: true });
  try { return readCached(indexPath, JSON.parse); }
  catch (e) { return await buildEmbeddings({ quiet: true }); }
}

// --batch-json: embed every query in ONE embedBatch() call (one model load,
// one process) instead of spawning a process per query — this is what
// lookup.js's --batch mode calls for its keyword-search misses.
async function runBatch(queries, top, threshold, noRefresh, print) {
  const index = await loadIndex(noRefresh);
  const data = loadData();
  const qvecs = await embedBatch(queries);
  const out = {};
  queries.forEach((q, i) => {
    const results = rankAgainstIndex(qvecs[i], q, index, data, top, threshold);
    out[q] = { results: toJsonResults(results, data) };
  });
  print(JSON.stringify(out));
}

// The whole command: argv in, { code, out } back, where out is exactly what the command
// prints. The CLI and semantic-server.js both call this, so the two paths cannot drift.
async function answer(args) {
  const lines = [];
  const print = s => lines.push(s);
  const code = await respond(args, print);
  return { code, out: lines.length ? lines.join('\n') + '\n' : '' };
}

async function respond(args, print) {
  const json = args.includes('--json');
  const noRefresh = args.includes('--no-refresh');
  const topIdx = args.indexOf('--top');
  const top = topIdx !== -1 ? parseInt(args[topIdx + 1], 10) || 8 : 8;
  const thrIdx = args.indexOf('--threshold');
  const threshold = thrIdx !== -1 ? parseFloat(args[thrIdx + 1]) || 0 : 0.2;
  const keysIdx = args.indexOf('--score-keys');
  const scoreKeys = keysIdx !== -1 ? (args[keysIdx + 1] || '').split(',').filter(Boolean) : null;
  const slotsIdx = args.indexOf('--decision-slots');
  const slots = slotsIdx !== -1 ? parseInt(args[slotsIdx + 1], 10) || 0 : 0;

  if (args.includes('--batch-json')) {
    const queries = args.filter((a, i) =>
      !a.startsWith('--') && args[i - 1] !== '--top' && args[i - 1] !== '--threshold'
    );
    if (!queries.length) {
      print('Usage: node semantic.js --batch-json "<q1>" "<q2>" ... [--top N] [--threshold X]');
      return 1;
    }
    await runBatch(queries, top, threshold, noRefresh, print);
    return 0;
  }

  const query = args.filter((a, i) =>
    !a.startsWith('--') && args[i - 1] !== '--top' && args[i - 1] !== '--threshold' && args[i - 1] !== '--score-keys' && args[i - 1] !== '--decision-slots'
  ).join(' ').trim();

  if (!query) {
    print('Usage: node semantic.js "<query>" [--top N] [--threshold X] [--json]');
    return 1;
  }

  const index = await loadIndex(noRefresh);
  const data = loadData();
  const qvec = await embedText(query);
  const results = rankAgainstIndex(qvec, query, index, data, top, threshold);
  if (slots > 0) results.push(...decisionSlots(qvec, query, index, data, results, slots, threshold));

  if (json) {
    const out = { query, results: toJsonResults(results, data) };
    if (scoreKeys) {
      // Raw cosine, not the combined score: the caller gates on closeness of meaning alone,
      // and the exact-token boost would re-introduce the word matching it is trying to check.
      out.scores = {};
      for (const k of scoreKeys) {
        const rec = (index.vectors || {})[k];
        if (!rec) continue;
        const s = bestCosine(qvec, rec);
        if (s !== null) out.scores[k] = Math.round(s * 1000) / 1000;
      }
    }
    print(JSON.stringify(out, null, 2));
    return 0;
  }

  if (results.length === 0) {
    print(`No semantic matches for "${query}" above ${threshold}.`);
    return 0;
  }

  print(`Semantic results for "${query}" (${results.length}):`);
  print('');
  for (const s of results) {
    const d = data[s.key];
    const name = d ? (d.entry.name || s.key) : s.key;
    const pct = Math.round(s.combined * 100);
    print(`[${s.file}:semantic ${pct}%] ${s.key} — ${name}`);
    if (d) {
      const snip = snippetFor(d.entry, s.file);
      if (snip) print('  ' + snip.slice(0, 180) + (snip.length > 180 ? '...' : ''));
      if (s.file === 'patterns' && d.entry.trigger) {
        print('  Trigger: ' + [].concat(d.entry.trigger).join(', '));
      }
    }
    print('');
  }
  return 0;
}

// ── Client of semantic-server.js ──
// A server still loading the model answers well inside this; a hung one is abandoned and the
// call answers in-process, so the server can never make a search slower than no server at all.
const CLIENT_TIMEOUT_MS = 2000;
const sockPath = () => process.env.RINNEGAN_SEMANTIC_SOCK || path.join(os.homedir(), '.claude', 'cache', 'rinnegan', 'semantic.sock');

function useServer() {
  if (process.env.RINNEGAN_SEMANTIC_SERVER === '0' || process.platform === 'win32') return false;
  try { return os.homedir() === os.userInfo().homedir; } catch (e) { return false; }
}

// Resolves { code, out } from the server, or null for any failure: no socket, refused, a
// timeout, or a reply that is not one JSON line.
function askServer(args) {
  return new Promise(resolve => {
    let buf = '', done = false;
    const finish = v => { if (done) return; done = true; clearTimeout(timer); sock.destroy(); resolve(v); };
    const sock = net.createConnection(sockPath());
    const timer = setTimeout(() => finish(null), CLIENT_TIMEOUT_MS);
    sock.on('connect', () => sock.write(JSON.stringify({ args }) + '\n'));
    sock.on('data', d => { buf += d; });
    sock.on('end', () => {
      try { const r = JSON.parse(buf); finish(typeof r.out === 'string' && Number.isInteger(r.code) ? r : null); }
      catch (e) { finish(null); }
    });
    sock.on('error', () => finish(null));
  });
}

function startServer() {
  try {
    require('child_process').spawn(process.execPath, [path.join(__dirname, 'semantic-server.js')],
      { detached: true, stdio: 'ignore', env: process.env }).unref();
  } catch (e) { /* the in-process answer already went out; the next call tries again */ }
}

async function cli() {
  const args = process.argv.slice(2);
  const viaServer = useServer();
  let r = viaServer ? await askServer(args) : null;
  if (!r) {
    r = await answer(args);
    if (viaServer) startServer();
  }
  process.stdout.write(r.out);
  process.exitCode = r.code;
}

module.exports = { answer, sockPath };

// The bench harness runs this file by require()ing it from a fake home, so the command runs on
// load; semantic-server.js sets the flag first to take answer() without running a command.
if (!global.__rinneganSemanticServer) cli().catch(e => { console.error(e); process.exit(1); });
