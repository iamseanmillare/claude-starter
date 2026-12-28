#!/usr/bin/env node
/**
 * reactive.js - Auto-recall: surfaces saved entries whose triggers match the prompt
 *
 * Callable as module: require('./reactive')(prompt, sessionCacheDir, { probe }) → string[]
 * Callable as CLI:    echo '{"prompt":"..."}' | node reactive.js
 */

var fs = require('fs');
var path = require('path');
var STOP = require('./shared/stop-words').STOP_SET;
var atomicWrite = require('./shared/atomic-write');
var lockedAppend = require('./shared/file-lock').lockedAppend;

var computeFingerprint = require('./shared/fingerprint');

var rinneganDir = path.join(require('os').homedir(), '.claude', 'rinnegan');
var cacheDir = path.join(require('os').homedir(), '.claude', 'cache', 'rinnegan');
// ~700 tokens in chars. A cap, not a target: it binds only on blocks holding several session
// summaries with their decisions. At 1400 those lines pushed on-point notes out of the block
// (bench/lifecycle.js LIFE_SET=decisions); at 2800 no recorded block lost a note.
var BUDGET = 700 * 4;
var DECISIONS_SHOWN = 3, DECISION_CHARS = 200; // a session summary's decisions per line, and the cut on each
var MIN_ACTIVATION = 0.35;

// -- Semantic (meaning-based) pass -------------------------------------------
// A prompt makes at most one semantic.js call, shared by the Haiku check, the closeness gate and
// the thin-results fallback, and made when any of them runs (none when embeddings.json is missing).
// With the Haiku check on, the meaning matches always join its candidates; with the check off or
// failed, they are added only when keyword recall comes back thin (fewer than SEMANTIC_MIN_RESULTS
// hits). This catches entries that share no words with the prompt. Read-only: it injects more keys
// into the same filter/render pipeline. Disable with RINNEGAN_SEMANTIC_RECALL=0.
var SEMANTIC_ENABLED = process.env.RINNEGAN_SEMANTIC_RECALL !== '0';
var SEMANTIC_TIMEOUT_MS = 2500;   // hard cap on hot path; cold/missing → degrade to keyword
var SEMANTIC_TOP = 5;             // max meaning-based hits to consider
var DECISION_SLOTS = 2;           // plus this many session summaries found by one decision (semantic.js --decision-slots)
var SEMANTIC_THRESHOLD = 0.3;     // semantic.js combined-score floor (scores run ~0.3-0.4)
var SEMANTIC_ACTIVATION = 0.7;    // treated as a confident direct recall, below an exact trigger (1.0)
var SEMANTIC_MIN_RESULTS = 3;     // only fall back to semantic when keyword recall yields fewer than this

// -- Closeness gate (on; disable with RINNEGAN_CLOSENESS_GATE=0) -------------
// Word matching says a trigger phrase appeared; it never says the entry is ABOUT the prompt.
// Every surviving candidate is scored against the prompt by the same local model semantic.js
// uses, and anything below CLOSENESS_MIN is dropped. Measured blind on 60 real past prompts
// (2026-09-18): useless entries 60% -> 23%, on-point entries 47 -> 78, tokens 10,843 -> 8,832.
// On 48 fresh known-answer questions answer quality was a tie (37 fully right either way) while
// the saved fix reached the block more often (38 -> 42 of 48) and none was gated away. The gate
// reuses the prompt's one semantic.js call when the Haiku check already made it (see the Semantic
// pass above), so it never adds a second process. With semantic-server.js running that call is a socket round trip; without it,
// a model load that can run into SEMANTIC_TIMEOUT_MS (time it with
// `time node rinnegan/semantic.js "<q>" --json --no-refresh`).
var CLOSENESS_GATE = process.env.RINNEGAN_CLOSENESS_GATE !== '0';
var CLOSENESS_MIN = 0.35;         // raw cosine; entries below this were ~90% useless in the benchmark

// -- Haiku check (on; disable with RINNEGAN_HAIKU_CHECK=0) ---------------------
// The closeness gate is a cosine cutoff; it still let a third of what it kept through as useless.
// Here every candidate (keyword matches plus meaning matches, rendered exactly as recall shows
// them) goes to Haiku, which keeps only notes about the same problem. Measured blind against the
// benchmark's graded notes (2026-10-16): on 56 real past prompts useless notes 41 -> 12 with
// on-point 78 -> 79; on 48 known-answer questions useless 77 -> 10, on-point 57 -> 57, and the saved
// fix kept on 42 of 42. Cost: one headless claude call per prompt with candidates (time it from the journal's `recall.haiku_ms`).
// Any failure (missing CLI, timeout, unreadable reply) falls back to the closeness gate below.
// --safe-mode loads no hooks, so the child cannot recurse; RINNEGAN_HAIKU_CHILD is the backstop.
var HAIKU_CHECK = process.env.RINNEGAN_HAIKU_CHECK !== '0' && !process.env.RINNEGAN_HAIKU_CHILD;
var HAIKU_TIMEOUT_MS = 15000;
var HAIKU_MAX_CANDIDATES = 20;    // the benchmark pools held 2-15; this only bounds a runaway prompt
// No APPDATA = not Windows: the native install puts `claude` on PATH, so spawnSync finds it there.
var HAIKU_CMD = process.env.RINNEGAN_HAIKU_CMD || (process.env.APPDATA
  ? path.join(process.env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')
  : 'claude');
var HAIKU_SYSTEM = 'You filter memory notes for a coding assistant. You never answer the message yourself.';

// Returns the kept keys in candidate order, or null on any failure. `cands` is [{ key, line }].
function haikuCheck(prompt, cands) {
  var body = ['The user sent this message to a coding assistant:', '<message>', prompt.slice(0, 1200), '</message>', '',
    'Below are memory notes the assistant could be shown alongside it. Keep a note only if it is about the same problem or task,',
    'or is background that would genuinely change how the assistant handles this message. Drop notes that merely share words or a project.', '',
    'Notes:'].concat(cands.map(function(c, i) { return '[N' + (i + 1) + '] ' + c.line.trim(); }),
    ['', 'Return JSON only: {"keep": ["N1", ...]} (an empty list is fine).']).join('\n');
  var cmd = HAIKU_CMD, args = ['-p', '--safe-mode', '--no-session-persistence', '--tools', '', '--model', 'haiku',
    '--system-prompt', HAIKU_SYSTEM, '--output-format', 'json'];
  if (/\.js$/.test(cmd)) { args.unshift(cmd); cmd = process.execPath; } // the test stub
  try {
    var r = require('child_process').spawnSync(cmd, args, { input: body, encoding: 'utf8', timeout: HAIKU_TIMEOUT_MS,
      cwd: cacheDir, windowsHide: true, env: Object.assign({}, process.env, { RINNEGAN_HAIKU_CHILD: '1' }) });
    if (r.status !== 0 || !r.stdout) return null;
    var o = JSON.parse(r.stdout);
    if (o.is_error || typeof o.result !== 'string') return null;
    var keep = JSON.parse(o.result.slice(o.result.indexOf('{'), o.result.lastIndexOf('}') + 1)).keep;
    if (!Array.isArray(keep)) return null;
    var out = [];
    keep.forEach(function(n) {
      var c = cands[parseInt(String(n).replace(/\D/g, ''), 10) - 1];
      if (c && out.indexOf(c.key) === -1) out.push(c.key);
    });
    return out;
  } catch (e) {
    return null;
  }
}

var PROJECT_BOOST = 1.5;
var PROJECT_PENALTY = 0.6; // shrink cross-project scores so partial recalls fall below CROSS_PROJECT_MIN; only strong direct trigger hits from other projects survive
var CROSS_PROJECT_MIN = 0.5; // cross-project floor: an entry tagged for another project needs at least this
var COMMUNITY_MIN = 2; // a project's community: tools used by at least this many of its own live notes

var detectProject = require('./shared/detect-project').withAliases;

var stem = require('./shared/stemmer');

// The session folder comes only from Claude Code's own session_id on the hook payload. There is
// no shared fallback file: one file for every open window hands a window another window's id.
function sessionDirFor(sid) {
  sid = String(sid || '').replace(/[^A-Za-z0-9_-]/g, ''); // a folder name: '../' cannot escape
  if (!sid) return cacheDir;
  var sdir = path.join(cacheDir, 'sessions', sid);
  try { fs.mkdirSync(sdir, { recursive: true }); } catch (e) {}
  return sdir;
}

// Meaning-based recall: shell out to semantic.js (--json --no-refresh) so this
// stays sync and never triggers an embeddings rebuild mid-prompt. Returns
// { results: [{ key, file, name, snippet, score }], scores: { key: cosine } }.
// `keys` asks for the closeness of those entries to the prompt in the SAME call, so the
// gate and the fallback never cost two model loads. Degrades to empty on any failure (no
// index, cold model, timeout), so keyword recall always stands on its own.
// The embedding model reads only the start of a text, and semantic-server.js refuses an argument over
// MAX_ARG_CHARS; semantic.js reads a leading -- as a flag. Either one lost every meaning match.
var SEMANTIC_PROMPT_CHARS = 8000;

function semanticRecall(prompt, keys) {
  if (!SEMANTIC_ENABLED) return { results: [], scores: null };
  var indexPath = path.join(cacheDir, 'embeddings.json');
  if (!fs.existsSync(indexPath)) return { results: [], scores: null }; // no vectors yet → don't pay the model-load cost
  var args = [path.join(rinneganDir, 'semantic.js'), prompt.replace(/^[-\s]+/, '').slice(0, SEMANTIC_PROMPT_CHARS),
    '--json', '--no-refresh', '--top', String(SEMANTIC_TOP), '--threshold', String(SEMANTIC_THRESHOLD),
    '--decision-slots', String(DECISION_SLOTS)];
  if (keys && keys.length) args.push('--score-keys', keys.join(','));
  try {
    var raw = require('child_process').execFileSync('node', args,
      { encoding: 'utf8', timeout: SEMANTIC_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] });
    var parsed = JSON.parse(raw);
    return { results: (parsed && parsed.results) || [], scores: (parsed && parsed.scores) || null };
  } catch (e) {
    return { results: [], scores: null };
  }
}

// opts.probe: a health check with a fake prompt (rinnegan-session.sh, smoke.js). It runs the
// whole matching path but writes nothing: no surfaced keys, no _hits. Without it the fake
// prompt ran inside the real session, so its matches stayed hidden from that session's real
// prompts and each gained a false hit at every session start.
function run(prompt, sessionCacheDirOverride, opts) {
  run.last = null; // how this prompt's block was picked, for the journal (prompt-dispatch.js)
  run.failed = null; // why recall could not run, for prompt-dispatch.js's per-session stamp
  if (!prompt || prompt.length < 5) return [];
  var probe = !!(opts && opts.probe);

  var sessionCache = probe ? cacheDir : (sessionCacheDirOverride || cacheDir);
  // No per-session dir (session-id unavailable) -> skip dedup rather than pollute a shared
  // cross-session file. surfacedFile stays null in that case; all surfaced ops are guarded.
  var surfacedFile = sessionCache === cacheDir ? null : path.join(sessionCache, 'surfaced-keys.txt');
  var promptLower = prompt.toLowerCase();

  var rawPromptWords = promptLower.split(/\s+/).filter(function(w) { return w.length > 2; });
  var meaningfulWords = rawPromptWords.filter(function(w) { return !STOP[w]; });

  if (meaningfulWords.length === 0) return [];
  if (meaningfulWords.length === 1 && meaningfulWords[0].length < 10) return [];

  var cachedFingerprint = '';
  try { cachedFingerprint = fs.readFileSync(path.join(cacheDir, 'index-fingerprint.txt'), 'utf8').trim(); } catch (e) {}
  if (computeFingerprint() !== cachedFingerprint) {
    try { require('child_process').execSync('node "' + path.join(rinneganDir, 'build-index.js') + '"', { stdio: 'ignore', timeout: 5000 }); } catch (e) {}
  }

  // The fingerprint covers the data files, not the indexes, so a deleted or damaged index with
  // unchanged data passes the check above. Rebuild once on a failed read rather than leaving
  // recall empty until the next SessionStart; if that fails too, stay silent as before.
  var triggerIndex, graphIndex;
  function readIndexes() {
    triggerIndex = JSON.parse(fs.readFileSync(path.join(cacheDir, 'trigger-index.json'), 'utf8'));
    graphIndex = JSON.parse(fs.readFileSync(path.join(cacheDir, 'graph-index.json'), 'utf8'));
  }
  try {
    readIndexes();
  } catch (e) {
    try {
      require('child_process').execSync('node "' + path.join(rinneganDir, 'build-index.js') + '" --force', { stdio: 'ignore', timeout: 5000 });
      readIndexes();
    } catch (e2) {
      run.failed = 'index'; // unreadable even after a rebuild: no recall, not an empty match
      return [];
    }
  }

  var surfaced = new Set();
  try {
    var data = fs.readFileSync(surfacedFile, 'utf8').trim();
    if (data) data.split('\n').forEach(function(k) { surfaced.add(k); });
  } catch (e) {}

  // -- Hop 0: Match triggers against prompt
  var activated = new Map(), origin = new Map(); // key -> score, and key -> how it was found
  var promptWords = new Set(rawPromptWords);
  rawPromptWords.forEach(function(w) { promptWords.add(stem(w)); });

  var triggers = Object.keys(triggerIndex);
  for (var i = 0; i < triggers.length; i++) {
    var trigger = triggers[i];
    var keys = triggerIndex[trigger];

    if (trigger.split(/\s+/).length === 1 && trigger.length < 10) continue;

    if (promptLower.includes(trigger)) {
      for (var j = 0; j < keys.length; j++) {
        activated.set(keys[j], 1.0); // nothing else scores above an exact hit
        origin.set(keys[j], 'exact');
      }
      continue;
    }

    var triggerWords = trigger.split(/\s+/).filter(function(w) { return w.length > 2; });
    if (triggerWords.length < 2) continue;
    var matchCount = 0;
    for (var tw = 0; tw < triggerWords.length; tw++) {
      if (promptWords.has(triggerWords[tw]) || promptWords.has(stem(triggerWords[tw]))) matchCount++;
    }
    if (matchCount >= 2) {
      var partialScore = 0.7 * (matchCount / triggerWords.length);
      for (var j2 = 0; j2 < keys.length; j2++) {
        var existing2 = activated.get(keys[j2]) || 0;
        if (partialScore > existing2) { activated.set(keys[j2], partialScore); origin.set(keys[j2], 'partial'); }
      }
    }
  }

  // No link walk. Entries linked to a trigger hit used to be pulled in at 0.5; graded blind on 48
  // known-answer questions (2026-09-17), 416 of the 426 they contributed were useless and they
  // crowded the saved fix out of 12 answers. Entries no longer carry links at all.

  if (activated.size === 0 && !SEMANTIC_ENABLED) return [];

  // -- Filter and rank. evalEntry applies the project filter + thresholds to one
  // (key, score, node) and returns a render-ready result or null. Shared by the
  // keyword pass and the semantic fallback so their scoring never drifts.
  var proj = detectProject();
  var projectTag = proj.tag;
  var projectAliases = proj.aliases;

  // -- Tool communities: the tools at least COMMUNITY_MIN of this project's live notes use. A note
  // from another project that teaches one of them is scored like an untagged note instead of
  // taking the cross-project penalty, and Haiku judges it with this project's notes in one call.
  // Measured blind (bench/lifecycle.js): cross-project questions fully right 16 -> 29 of 32,
  // useless notes on 80 real prompts within noise. Built lazily: only a cross-project hit pays.
  var community = null;
  function communityOf() {
    if (community) return community;
    var count = {};
    for (var ck in graphIndex) {
      var cn = graphIndex[ck];
      if (cn.retired || !cn.tools) continue;
      var own = (cn.context || []).some(function(c) { return projectAliases.indexOf(String(c).toLowerCase()) !== -1; });
      if (own) cn.tools.forEach(function(t) { count[t] = (count[t] || 0) + 1; });
    }
    community = {};
    for (var t in count) if (count[t] >= COMMUNITY_MIN) community[t] = true;
    return community;
  }

  function evalEntry(key, score) {
    if (score < MIN_ACTIVATION) return null;
    if (surfaced.has(key)) return null;
    var gNode = graphIndex[key];
    if (!gNode) return null; // not indexed: deleted, or the index is empty, so nothing says it is not put away
    if (gNode.retired) return null; // status resolved/archived: put away, and recall respects that
    var finalScore = score;
    var crossProject = false;
    if (projectTag) {
      var ctx = gNode.context || [];
      if (ctx.length > 0) {
        var match = false;
        for (var ci = 0; ci < ctx.length; ci++) {
          var ctxLow = ctx[ci].toLowerCase();
          if (ctxLow === 'general' || ctxLow === 'all') { match = true; break; }
          if (projectAliases.indexOf(ctxLow) !== -1) { match = true; break; }
        }
        var shared = !match && (gNode.teaches || []).some(function(t) { return communityOf()[t]; });
        finalScore *= match ? PROJECT_BOOST : (shared ? 1.0 : PROJECT_PENALTY);
        crossProject = !match && !shared;
      }
    }
    if (finalScore < MIN_ACTIVATION) return null;
    // Drop weak recalls from OTHER projects — almost never relevant to focused work. Keeps
    // same-project and untagged entries; from another project only a score of 0.5 or more
    // survives, which in practice is an exact trigger hit (1.0 x 0.6).
    if (crossProject && finalScore < CROSS_PROJECT_MIN) return null;
    return { key: key, score: finalScore, node: gNode };
  }

  var results = [];
  activated.forEach(function(score, key) {
    var r = evalEntry(key, score);
    if (r) results.push(r);
  });

  function lineFor(entry) {
    var label = origin.get(entry.key) === 'partial' ? ' (partial)' : ''; // by how it was found: the project multiplier moves scores across any band
    if (semanticKeys.has(entry.key)) label = ' (semantic)';
    // A session summary's date, so the newer of two notes that disagree can be told apart
    var date = entry.node.date ? entry.node.date + ' ' : '';
    var line = '  [' + entry.node.file.charAt(0).toUpperCase() + '] ' + date + entry.node.name + (entry.node.proven ? ' [proven]' : '') + label;
    var detail = entry.node.resolution || entry.node.definition || '';
    if (detail) line += ': ' + detail.substring(0, 120) + (detail.length > 120 ? '...' : '');
    if (entry.node.decisions) line += decisionsFor(entry.node.decisions);
    return line;
  }

  // A session summary has no detail, only its headline, so a "what did we decide" question reached
  // the session but not the decision. Show the decisions sharing the most words with the prompt,
  // or the first one when none does.
  var promptStems = null;
  function decisionsFor(ds) {
    if (!promptStems) {
      promptStems = new Set();
      promptLower.split(/[^a-z0-9]+/).forEach(function(w) { if (w.length > 2 && !STOP[w]) promptStems.add(stem(w)); });
    }
    var scored = ds.map(function(d, i) {
      var shared = new Set();
      String(d).toLowerCase().split(/[^a-z0-9]+/).forEach(function(w) {
        if (w.length > 2 && !STOP[w] && promptStems.has(stem(w))) shared.add(stem(w));
      });
      return { d: String(d), i: i, n: shared.size };
    });
    var hits = scored.filter(function(x) { return x.n > 0; }).sort(function(a, b) { return b.n - a.n || a.i - b.i; });
    var picked = hits.length ? hits.slice(0, DECISIONS_SHOWN) : scored.slice(0, 1);
    picked.sort(function(a, b) { return a.i - b.i; });
    return ' Decided: ' + picked.map(function(x) {
      return x.d.length > DECISION_CHARS ? x.d.substring(0, DECISION_CHARS) + '...' : x.d;
    }).join(' | ');
  }

  // -- Haiku check: candidates are the keyword matches plus the meaning matches, the pool the
  // benchmark graded. The one semantic.js call also carries the closeness scores, so a failed
  // check falls through to the gate below without a second model load. A probe (SessionStart
  // health check, smoke.js) never calls it: no usage and no delay at session start.
  var sem = null, gateRejectedBest = null, checked = false, haikuMs = 0;
  var semanticKeys = new Set();
  if (HAIKU_CHECK && !probe) {
    var pool = results.slice();
    sem = semanticRecall(prompt, pool.map(function(r) { return r.key; }));
    var semPicked = [];
    sem.results.forEach(function(hit) {
      if (!hit || !hit.key || pool.some(function(p) { return p.key === hit.key; })) return;
      var sr = evalEntry(hit.key, SEMANTIC_ACTIVATION);
      if (sr) { pool.push(sr); semPicked.push(hit.key); }
    });
    if (pool.length) {
      pool.sort(function(a, b) { return b.score - a.score; });
      pool = pool.slice(0, HAIKU_MAX_CANDIDATES);
      semPicked.forEach(function(k) { semanticKeys.add(k); });
      var t0 = Date.now();
      var keep = haikuCheck(prompt, pool.map(function(r) { return { key: r.key, line: lineFor(r) }; }));
      haikuMs = Date.now() - t0;
      if (keep) { results = pool.filter(function(r) { return keep.indexOf(r.key) !== -1; }); checked = true; }
      else semanticKeys = new Set();
    }
  }
  run.last = { by: checked ? 'haiku' : (CLOSENESS_GATE ? 'gate' : 'words'), haiku_ms: haikuMs || undefined, shown: [] };

  // -- Semantic (meaning-based) fallback, when the Haiku check is off or failed: only when keyword
  // recall came back thin (< SEMANTIC_MIN_RESULTS). Meaning-matched entries pass through the same
  // evalEntry filter, so they obey project + threshold rules. Read-only and self-degrading: any
  // failure (no index, cold model, timeout) leaves keyword recall untouched. It reuses `sem` when
  // the Haiku check or the gate already made the one call, else makes it here (measure:
  // time node rinnegan/semantic.js "<q>" --json --no-refresh).
  // -- Closeness gate: drop candidates the prompt is not actually about. One call, whose
  // ranking half is reused by the fallback below, so switching the gate on never adds a
  // second process. An entry with no vector yet (saved this session, not embedded until the
  // next session start) has no score and is kept: the gate narrows, it never hides new work.
  if (!checked && CLOSENESS_GATE && SEMANTIC_ENABLED && results.length > 0) {
    if (!sem) sem = semanticRecall(prompt, results.map(function(r) { return r.key; }));
    if (sem.scores) {
      var closeness = function(r) { var c = sem.scores[r.key]; return c === undefined ? Infinity : c; };
      var kept = results.filter(function(r) { return closeness(r) >= CLOSENESS_MIN; });
      // Hold the closest rejected entry aside in case nothing else fills the block. It is claimed
      // back below, AFTER the fallback — not here. Rescuing here looks equivalent and is not: the
      // fallback refills most blocks the gate empties, so an early rescue adds a below-threshold
      // entry beside good ones instead of preventing an empty block. Measured 2026-09-18 across
      // 108 benchmark prompts: it fired on 20 where the fallback had already filled the block, and
      // pushed useless entries from 23% back up to 27%.
      if (!kept.length) {
        gateRejectedBest = results.reduce(function(best, r) { return closeness(r) > closeness(best) ? r : best; });
      }
      results = kept;
    }
  }

  if (!checked && SEMANTIC_ENABLED && results.length < SEMANTIC_MIN_RESULTS) {
    var seen = {};
    results.forEach(function(r) { seen[r.key] = true; });
    var semHits = (sem || semanticRecall(prompt)).results;
    for (var sh = 0; sh < semHits.length; sh++) {
      var hit = semHits[sh];
      if (!hit || !hit.key || seen[hit.key]) continue;
      var sr = evalEntry(hit.key, SEMANTIC_ACTIVATION);
      if (sr) { results.push(sr); semanticKeys.add(hit.key); seen[hit.key] = true; }
    }
  }

  // The gate ranks, it never vetoes a whole block: if it rejected every keyword match and the
  // meaning-based fallback found nothing either, show the closest of the rejected entries rather
  // than nothing. On 3 of 60 real prompts (2026-09-18) this was the difference between a block and
  // silence; on the other 105 it changes nothing, because something else already survived.
  if (results.length === 0 && gateRejectedBest) results = [gateRejectedBest];

  // Empty here without a Haiku verdict means no picker had anything to judge (the gate always
  // rescues one entry when it had input), so the journal must not count it as a gate fallback.
  if (results.length === 0) { if (!checked) run.last.by = 'none'; return []; }
  results.sort(function(a, b) { return b.score - a.score; });

  // -- Render within budget
  var output = [];
  var usedChars = 0;
  var newSurfaced = [];

  for (var r = 0; r < results.length; r++) {
    var entry = results[r];
    var line = lineFor(entry);
    if (usedChars + line.length > BUDGET) break;
    output.push(line);
    usedChars += line.length;
    newSurfaced.push(entry.key);
  }

  run.last.shown = newSurfaced;
  if (output.length === 0) return [];

  // -- Track surfaced keys
  if (surfacedFile) { try { lockedAppend(surfacedFile, newSurfaced.join('\n') + '\n'); } catch (e) {} }

  // -- Increment _hits on surfaced entries
  if (newSurfaced.length > 0 && !probe) {
    // Name the container per file rather than guessing it. The previous form took the first
    // non-`_meta` top-level key, which is correct only while every file is exactly
    // {_meta, <container>} — true today, but true by luck. A stray top-level entry (the
    // "stranded orphan" shape rinnegan/CLAUDE.md warns writers about) sorts ahead of the real
    // container in insertion order, so the loop would iterate the orphan, match nothing, leave
    // `touched` false, and drop the write with no error. Recall keeps working because it reads
    // graph-index.json, so the only symptom is `_hits` quietly ceasing to climb, and the
    // memory review reads `_hits` to see what is shown. Caught 2026-09-05 by reactive.test.js,
    // not by anything in production.
    // This is also the house style: build-index.js names its containers the same way.
    var CONTAINERS = {
      'ontology.json': 'concepts',
      'patterns.json': 'patterns',
      'references.json': 'references',
      'solutions.json': 'solutions',
    };
    var dataFiles = Object.keys(CONTAINERS);
    var today = new Date().toISOString().slice(0, 10);
    var surfacedSet = {};
    newSurfaced.forEach(function(k) { surfacedSet[k] = true; });

    // The indexes never read _hits, but the fingerprint is size+mtime of these files, so this
    // write alone would make the next prompt rebuild both indexes for nothing.
    // Re-stamp it afterwards, only if the index matched the data just before this write.
    var fpFile = path.join(cacheDir, 'index-fingerprint.txt');
    var indexWasFresh = false;
    try { indexWasFresh = fs.readFileSync(fpFile, 'utf8').trim() === computeFingerprint(); } catch (e) {}

    for (var df = 0; df < dataFiles.length; df++) {
      var filePath = path.join(rinneganDir, dataFiles[df]);
      try {
        var raw = fs.readFileSync(filePath, 'utf8');
        var fileData = JSON.parse(raw);
        var container = fileData[CONTAINERS[dataFiles[df]]] || {};
        var touched = false;
        for (var ek in container) {
          if (surfacedSet[ek]) {
            container[ek]._hits = (container[ek]._hits || 0) + 1;
            container[ek]._last_hit = today;
            touched = true;
          }
        }
        if (touched) atomicWrite(filePath, fileData);
      } catch (e) {}
    }
    if (indexWasFresh) { try { fs.writeFileSync(fpFile, computeFingerprint()); } catch (e) {} }
  }

  var header = '[rinnegan] Recall (' + output.length + '):';
  return [header].concat(output);
}

module.exports = run;
run.BUDGET = BUDGET; // handoff.js sizes the first-prompt note from it
run.haikuCheck = haikuCheck; // bench/check.js measures the shipped prompt, not a copy

if (require.main === module) {
  var input = '';
  try { input = fs.readFileSync(0, 'utf8'); } catch (e) { process.exit(0); }
  var prompt = '', sid = '';
  try { var parsed = JSON.parse(input); prompt = parsed.prompt || ''; sid = parsed.session_id || ''; } catch (e) { prompt = input; }
  var lines = run(prompt, sessionDirFor(sid), { probe: process.argv.indexOf('--probe') !== -1 });
  if (lines.length > 0) console.log(lines.join('\n'));
}
