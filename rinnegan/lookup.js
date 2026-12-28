const fs = require('fs');
const path = require('path');

const rawArgs = process.argv.slice(2);

// `--brief` is position-independent. It used to be recognised only as argv[0], so
// the trailing form `lookup.js "<query>" --brief` left the flag sitting in the
// positional slot read as a FILE FILTER below. No data file is named "--brief",
// so every per-file search block was gated out and the run printed a silent
// "No matches" for data that exists — an absence claim rather than an error.
const briefIdx = rawArgs.indexOf('--brief');
const brief = briefIdx !== -1;

// `--include-retired` opts back into entries put away by hand (status resolved or
// archived), which are filtered out by default — see splitRetired below. Stripped
// the same position-independent way as --brief, and for the same reason: left in
// the positional slot it is read as a FILE FILTER and gates out every search.
const retiredIdx = rawArgs.indexOf('--include-retired');
const includeRetired = retiredIdx !== -1;

// One filter for both flags. When a flag is absent its index is -1, which no real
// argument position can equal, so the absent case is a no-op.
const args = rawArgs.filter((_, i) => i !== briefIdx && i !== retiredIdx);

const command = args[0];

if (!command) {
  if (brief) { console.log('Usage: node lookup.js --brief <query>'); process.exit(1); }
  console.log('Usage:');
  console.log('  node lookup.js <query> [ontology|patterns|references]  — search');
  console.log('  node lookup.js --brief <query> [filter]                — compact search (trigger + resolution only)');
  console.log('  node lookup.js --batch "q1" "q2" "q3" [--brief]       — multi-query, deduplicated, 1 file read');
  console.log('  --tag <tag>  (any command)                             — filter results by tag/context/type');
  console.log('  --include-retired  (any command)                       — also return resolved/archived entries');
  process.exit(1);
}

// --tag filter: extract and remove from args
let tagFilter = null;
const tagIdx = args.indexOf('--tag');
if (tagIdx !== -1) {
  tagFilter = args[tagIdx + 1] ? args[tagIdx + 1].toLowerCase() : null;
  args.splice(tagIdx, 2);
}

// --tree and --mermaid drew the link graph and went with it. Left to fall through, the flag is
// searched as a query and prints whatever entries mention it, which reads as an answer.
if (args[0] === '--tree' || args[0] === '--mermaid') {
  console.error(args[0] + ' no longer exists (entries carry no links). Search instead: lookup.js "<query>"');
  process.exit(1);
}

const rinneganDir = path.join(require('os').homedir(), '.claude', 'rinnegan');
const cacheDir = path.join(require('os').homedir(), '.claude', 'cache', 'rinnegan');

const files = {
  ontology: path.join(rinneganDir, 'ontology.json'),
  patterns: path.join(rinneganDir, 'patterns.json'),
  references: path.join(rinneganDir, 'references.json'),
  solutions: path.join(rinneganDir, 'solutions.json')
};

function loadAll() {
  const o = JSON.parse(fs.readFileSync(files.ontology, 'utf8'));
  const p = JSON.parse(fs.readFileSync(files.patterns, 'utf8'));
  const r = JSON.parse(fs.readFileSync(files.references, 'utf8'));
  let s = { solutions: {} };
  try { s = JSON.parse(fs.readFileSync(files.solutions, 'utf8')); } catch (e) {}
  return { concepts: o.concepts || {}, patterns: p.patterns || {}, references: r.references || {}, solutions: s.solutions || {} };
}

// ============ SEARCH HELPERS ============
const matchOrder = { exact: 0, partial: 1, source: 2, fuzzy: 3 };

// ============ RETIRED FILTER ============
// Status resolved/archived puts an entry away (set by hand or by the memory review), and build-index.js ensureNode()
// mirrors that onto the graph index as `retired`, which reactive.js evalEntry() honours. The
// search tiers here never did: searchLoaded and the semantic child
// all resolve straight out of the data files, and semantic.js/build-embeddings.js
// carry no status handling at all. So lookup.js served put-away entries as live ones,
// with nothing in the output saying so. Filtering at this one choke point covers
// both tiers.
const RETIRED_STATUS = new Set(['resolved', 'archived']);
const isRetired = (entry) => !!entry && RETIRED_STATUS.has(entry.status);
const entryTags = (entry) => (isRetired(entry) ? ' [RETIRED: ' + entry.status + ']' : '')
  // A saved fix someone saw work (/digest writes `proof`)
  + (entry && typeof entry.proof === 'string' && entry.proof.trim() ? ' [proven]' : '');

function splitRetired(results) {
  if (includeRetired) return { live: results, hidden: 0 };
  const live = results.filter(r => !isRetired(r.entry));
  return { live, hidden: results.length - live.length };
}

// Never let the filter turn into a silent absence claim — the same failure this file
// already guards against for --brief in the filter slot and for an unknown filter name.
function retiredNote(hidden) {
  if (!hidden) return '';
  return hidden + ' retired ' + (hidden === 1 ? 'entry' : 'entries') +
    ' hidden (status resolved/archived) — re-run with --include-retired to see them.';
}

function applyTagFilter(results, tag) {
  if (!tag) return results;
  return results.filter(r => {
    const tags = r.entry.tags || [];
    const context = r.entry.context || [];
    const type = r.entry.type || '';
    return tags.some(t => t.toLowerCase().includes(tag)) ||
           context.some(c => c.toLowerCase().includes(tag)) ||
           type.toLowerCase().includes(tag);
  });
}

function searchLoaded(allData, query, fileFilter) {
  const lower = query.toLowerCase();
  const results = [];

  // --- Ontology search ---
  if (!fileFilter || fileFilter === 'ontology') {
    for (const [key, c] of Object.entries(allData.concepts || {})) {
      let matchType = null;
      if (key === lower || (c.name && c.name.toLowerCase() === lower)) matchType = 'exact';
      if (!matchType) {
        for (const aliases of Object.values(c.aliases || {})) {
          const arr = Array.isArray(aliases) ? aliases : [aliases];
          if (arr.some(a => a.toLowerCase() === lower)) { matchType = 'exact'; break; }
        }
      }
      if (!matchType) {
        if (key.includes(lower) || (c.name && c.name.toLowerCase().includes(lower)) ||
            (c.definition && c.definition.toLowerCase().includes(lower))) matchType = 'partial';
      }
      if (!matchType) {
        for (const aliases of Object.values(c.aliases || {})) {
          const arr = Array.isArray(aliases) ? aliases : [aliases];
          if (arr.some(a => a.toLowerCase().includes(lower))) { matchType = 'partial'; break; }
        }
      }
      if (!matchType && [].concat(c.tags || []).some(t => typeof t === 'string' && t.toLowerCase().includes(lower))) matchType = 'partial';
      if (!matchType && [].concat(c.source || []).some(s => s.toLowerCase().includes(lower))) matchType = 'source';
      if (matchType) results.push({ file: 'ontology', matchType, key, entry: c });
    }
  }

  // --- Patterns search ---
  if (!fileFilter || fileFilter === 'patterns') {
    for (const [key, p] of Object.entries(allData.patterns || {})) {
      let matchType = null;
      if (key === lower || (p.name && p.name.toLowerCase() === lower)) matchType = 'exact';
      const triggers = [].concat(p.trigger || []);
      if (!matchType && triggers.some(t => t.toLowerCase() === lower)) matchType = 'exact';
      if (!matchType) {
        if (key.includes(lower) || (p.name && p.name.toLowerCase().includes(lower)) ||
            (p.anti_pattern && p.anti_pattern.toLowerCase().includes(lower))) matchType = 'partial';
      }
      if (!matchType && triggers.some(t => t.toLowerCase().includes(lower))) matchType = 'partial';
      if (!matchType && [].concat(p.tags || []).some(t => typeof t === 'string' && t.toLowerCase().includes(lower))) matchType = 'partial';
      if (!matchType && [].concat(p.context || []).some(c => typeof c === 'string' && c.toLowerCase().includes(lower))) matchType = 'partial';
      if (!matchType && [].concat(p.steps || []).some(s => typeof s === 'string' && s.toLowerCase().includes(lower))) matchType = 'partial';
      if (!matchType && [].concat(p.source || []).some(s => typeof s === 'string' && s.toLowerCase().includes(lower))) matchType = 'source';
      if (matchType) results.push({ file: 'patterns', matchType, key, entry: p });
    }
  }

  // --- References search ---
  if (!fileFilter || fileFilter === 'references') {
    for (const [key, r] of Object.entries(allData.references || {})) {
      let matchType = null;
      if (key === lower || (r.name && r.name.toLowerCase() === lower)) matchType = 'exact';
      if (!matchType) {
        if (key.includes(lower) || (r.name && r.name.toLowerCase().includes(lower)) ||
            (r.description && r.description.toLowerCase().includes(lower))) matchType = 'partial';
      }
      if (!matchType && [].concat(r.takeaways || []).some(t => typeof t === 'string' && t.toLowerCase().includes(lower))) matchType = 'partial';
      if (!matchType && [].concat(r.tags || []).some(t => typeof t === 'string' && t.toLowerCase().includes(lower))) matchType = 'partial';
      if (matchType) results.push({ file: 'references', matchType, key, entry: r });
    }
  }

  // --- Solutions search ---
  // Kept narrower than patterns on purpose: key/name/trigger/error_signature/
  // root_cause/fix only. Solutions carry broad `context`/`tech` tags ("dotfiles",
  // "bash") that would flood results if matched here — use the tag filter for those.
  if (!fileFilter || fileFilter === 'solutions') {
    for (const [key, s] of Object.entries(allData.solutions || {})) {
      let matchType = null;
      if (key === lower || (s.name && s.name.toLowerCase() === lower)) matchType = 'exact';
      const triggers = [].concat(s.trigger || []);
      if (!matchType && triggers.some(t => typeof t === 'string' && t.toLowerCase() === lower)) matchType = 'exact';
      if (!matchType && [].concat(s.error_signature || []).some(t => typeof t === 'string' && t.toLowerCase() === lower)) matchType = 'exact';
      if (!matchType) {
        if (key.includes(lower) || (s.name && s.name.toLowerCase().includes(lower)) ||
            (s.root_cause && s.root_cause.toLowerCase().includes(lower)) ||
            (s.fix && s.fix.toLowerCase().includes(lower))) matchType = 'partial';
      }
      if (!matchType && triggers.some(t => typeof t === 'string' && t.toLowerCase().includes(lower))) matchType = 'partial';
      if (!matchType && [].concat(s.error_signature || []).some(t => typeof t === 'string' && t.toLowerCase().includes(lower))) matchType = 'partial';
      if (matchType) results.push({ file: 'solutions', matchType, key, entry: s });
    }
  }

  return results;
}

// ============ MEANING-BASED FALLBACK ======================================
// Shell out to semantic.js (--json) synchronously so lookup.js stays sync. Only invoked
// when keyword search finds nothing, so the model load never touches exact/partial
// lookups. Resolves entries across all 4 files (incl. solutions, already loaded in
// allData). If it fails or the child stalls (e.g. cold model download) the search reports
// no matches: the TF-IDF tier that used to sit behind it was reached on no real lookup.
const SEMANTIC_TIMEOUT_MS = 10000;

function resolveSemanticEntry(allData, r) {
  var bucket = { ontology: allData.concepts, patterns: allData.patterns, references: allData.references, solutions: allData.solutions };
  return (bucket[r.file] && bucket[r.file][r.key]) || { name: r.name, description: r.snippet };
}

function semanticFallback(queryStr, allData, fileFilter, limit) {
  try {
    var execFileSync = require('child_process').execFileSync;
    var raw = execFileSync('node',
      [path.join(rinneganDir, 'semantic.js'), queryStr, '--top', String(limit || 8), '--json'],
      { encoding: 'utf8', timeout: SEMANTIC_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] });
    var parsed = JSON.parse(raw);
    if (!parsed.results || !parsed.results.length) return [];

    var results = [];
    for (var r of parsed.results) {
      if (fileFilter && r.file !== fileFilter) continue;
      results.push({ file: r.file, matchType: 'fuzzy', via: 'semantic', key: r.key, entry: resolveSemanticEntry(allData, r), score: r.score });
    }
    return results;
  } catch (e) {
    return [];
  }
}

// Batched variant for --batch mode: ONE child process embeds all missed
// queries together (one model load, one embedBatch call) instead of spawning
// a process per query — keeps --batch's whole point (avoid repeated overhead).
function semanticBatchFallback(queries, allData, fileFilter, limit) {
  if (!queries.length) return {};
  try {
    var execFileSync = require('child_process').execFileSync;
    var raw = execFileSync('node',
      [path.join(rinneganDir, 'semantic.js'), '--batch-json', '--top', String(limit || 8)].concat(queries),
      { encoding: 'utf8', timeout: SEMANTIC_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] });
    var parsed = JSON.parse(raw); // { query: { results: [...] }, ... }
    var out = {};
    for (var q of queries) {
      var entry = parsed[q];
      var hits = (entry && entry.results) || [];
      out[q] = hits
        .filter(r => !fileFilter || r.file === fileFilter)
        .map(r => ({ file: r.file, matchType: 'fuzzy', via: 'semantic', key: r.key, entry: resolveSemanticEntry(allData, r), score: r.score }));
    }
    return out;
  } catch (e) {
    return {};
  }
}

// ============ RESULT LIMIT ============
// A broad word ("rinnegan", "qa") matched over a hundred entries and printed every one in full,
// tens of thousands of tokens into the caller's context. Past the limit, keyword matches keep
// their match-type order and are ranked within it by closeness of meaning to the query (one
// semantic.js call, the raw cosine reactive.js gates on). The first `limit` print in full and the
// rest one line each, so every match is still named. If scoring fails, file order stands.
const FULL_LIMIT = 10;

function rankAndSplit(queryStr, results, limit) {
  if (results.length <= limit || results[0].matchType === 'fuzzy') return { full: results, rest: [], byMeaning: false };
  var scores = {};
  try {
    var raw = require('child_process').execFileSync('node',
      [path.join(rinneganDir, 'semantic.js'), queryStr, '--json', '--no-refresh', '--top', '1', '--score-keys', results.map(r => r.key).join(',')],
      { encoding: 'utf8', timeout: SEMANTIC_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] });
    scores = JSON.parse(raw).scores || {};
  } catch (e) {}
  const score = (r) => (scores[r.key] === undefined ? -1 : scores[r.key]);
  const ranked = results.map((r, i) => ({ r, i })).sort((a, b) =>
    matchOrder[a.r.matchType] - matchOrder[b.r.matchType] ||
    (b.r.queries ? b.r.queries.length - a.r.queries.length : 0) ||
    score(b.r) - score(a.r) || a.i - b.i).map(x => x.r);
  return { full: ranked.slice(0, limit), rest: ranked.slice(limit), byMeaning: Object.keys(scores).length > 0 };
}

function printRest(split) {
  if (!split.rest.length) return;
  console.log('+' + split.rest.length + ' more ' + (split.rest.length === 1 ? 'match' : 'matches') +
    (split.byMeaning ? ', ranked by meaning' : '') + '. Look one up by its key:');
  for (const r of split.rest) console.log('  [' + r.file + ':' + r.matchType + '] ' + r.key + entryTags(r.entry) + ' — ' + (r.entry.name || r.key));
  console.log('');
}

// ============ BATCH SEARCH ============
if (command === '--batch') {
  const batchBrief = brief;
  // slice(1) drops the '--batch' token itself. The old filter-based form kept it,
  // so every batch run searched for the literal string "--batch" as a query and
  // reported one more query than was asked for.
  const queries = args.slice(1);
  if (queries.length === 0) {
    console.log('Usage: node lookup.js --batch "q1" "q2" "q3" [--brief]');
    process.exit(1);
  }

  const allData = loadAll();

  // Run each query, collect hits keyed by file:key to deduplicate
  // Track best matchType and which queries matched per entry
  const seen = new Map(); // "file:key" → { file, matchType, key, entry, queries: [] }

  // Pass 1: keyword search every query; collect misses for ONE batched semantic call
  // (avoids spawning a model-reloading subprocess per miss — see semanticBatchFallback).
  const hitsByQuery = {};
  const missed = [];
  for (const q of queries) {
    const hits = searchLoaded(allData, q);
    if (hits.length > 0) hitsByQuery[q] = hits;
    else missed.push(q);
  }
  if (missed.length) {
    const semByQuery = semanticBatchFallback(missed, allData, null, 5);
    for (const q of missed) hitsByQuery[q] = semByQuery[q] || [];
  }

  for (const q of queries) {
    var hits = hitsByQuery[q] || [];
    for (const hit of hits) {
      const id = hit.file + ':' + hit.key;
      if (seen.has(id)) {
        const existing = seen.get(id);
        existing.queries.push(q);
        // Keep best match type
        if (matchOrder[hit.matchType] < matchOrder[existing.matchType]) {
          existing.matchType = hit.matchType;
        }
      } else {
        seen.set(id, { ...hit, queries: [q] });
      }
    }
  }

  let results = [...seen.values()];
  results = applyTagFilter(results, tagFilter);
  const batchSplit = splitRetired(results);
  results = batchSplit.live;
  results.sort((a, b) => matchOrder[a.matchType] - matchOrder[b.matchType]);

  if (results.length === 0) {
    console.log('No matches for ' + queries.length + ' queries: ' + queries.map(q => '"' + q + '"').join(', ') + (tagFilter ? ' (tag: ' + tagFilter + ')' : ''));
    if (batchSplit.hidden) console.log(retiredNote(batchSplit.hidden));
    process.exit(0);
  }

  console.log('Batch: ' + queries.length + ' queries → ' + results.length + ' unique entries (from ' +
    queries.reduce((n, q) => n + searchLoaded(allData, q).length, 0) + ' raw hits)' + (tagFilter ? ' [tag: ' + tagFilter + ']' : ''));
  if (batchSplit.hidden) console.log(retiredNote(batchSplit.hidden));
  console.log('');

  // One limit per query, so a batch of several narrow queries prints the same as before.
  const limited = rankAndSplit(queries.join(' '), results, FULL_LIMIT * queries.length);

  for (const r of limited.full) {
    const qTag = r.queries.length < queries.length
      ? ' (matched: ' + r.queries.map(q => '"' + q + '"').join(', ') + ')'
      : ' (matched: all queries)';

    if (batchBrief) {
      const e = r.entry;
      console.log('[' + r.file + ':' + r.matchType + '] ' + r.key + entryTags(r.entry) + qTag);
      if (r.file === 'patterns') {
        if (e.trigger) console.log('  Trigger: ' + [].concat(e.trigger).join(', '));
        if (e.resolution) console.log('  Resolution: ' + e.resolution);
        else if (e.steps && e.steps.length) console.log('  Steps: ' + e.steps[0]);
        if (e.snippet) console.log('  Snippet: ' + e.snippet.split('\n')[0] + (e.snippet.includes('\n') ? '...' : ''));
      } else if (r.file === 'ontology') {
        if (e.definition) console.log('  ' + e.definition);
      } else if (r.file === 'references') {
        if (e.description) console.log('  ' + e.description);
      } else if (r.file === 'solutions') {
        if (e.trigger) console.log('  Trigger: ' + [].concat(e.trigger).join(', '));
        if (e.fix) console.log('  Fix: ' + e.fix);
      }
      console.log('');
    } else {
      // Full output — reuse display logic
      const e = r.entry;
      console.log('[' + r.file + ':' + r.matchType + '] ' + r.key + entryTags(r.entry) + qTag);
      if (e.name) console.log('  Name: ' + e.name);
      if (e.definition) console.log('  Definition: ' + e.definition);
      if (e.description) console.log('  Description: ' + e.description);
      if (e.aliases) {
        const aliasStr = Object.entries(e.aliases).map(([p, a]) => p + '=' + (Array.isArray(a) ? a.join('/') : a)).join(' | ');
        console.log('  Aliases: ' + aliasStr);
      }
      if (e.depth) console.log('  Depth: ' + e.depth);
      if (e.priority) console.log('  Priority: ' + e.priority);
      if (e.source) console.log('  Source: ' + (Array.isArray(e.source) ? e.source.join(', ') : e.source));

      if (r.file === 'patterns') {
        if (e.trigger) console.log('  Trigger: ' + [].concat(e.trigger).join(', '));
        if (e.anti_pattern) console.log('  Anti-pattern: ' + e.anti_pattern);
        if (e.resolution) console.log('  Resolution: ' + e.resolution);
        if (e.snippet) {
          console.log('  Snippet:');
          e.snippet.split('\n').forEach(l => console.log('    ' + l));
        }
        if (e.value) console.log('  Value: ' + e.value);
        if (e.anti) console.log('  Anti-preference: yes');
      }
      if (r.file === 'references') {
        if (e.type) console.log('  Type: ' + e.type);
        if (e.url) console.log('  URL: ' + e.url);
        if (e.takeaways) {
          console.log('  Takeaways:');
          e.takeaways.forEach(t => console.log('    - ' + t));
        }
      }
      if (r.file === 'solutions') {
        if (e.trigger) console.log('  Trigger: ' + [].concat(e.trigger).join(', '));
        if (e.error_signature && e.error_signature.length) console.log('  Error: ' + e.error_signature.join(', '));
        if (e.root_cause) console.log('  Root cause: ' + e.root_cause);
        if (e.fix) console.log('  Fix: ' + e.fix);
      }
      console.log('');
    }
  }
  printRest(limited);
  process.exit(0);
}

// ============ SINGLE SEARCH ============
const query = args[0];
const fileFilter = args[1] || null; // optional: one of Object.keys(files)

// An unrecognised filter gates out every per-file search block, so it can only
// ever produce an empty result set. Reporting that as "No matches" is a silent
// wrong answer: it reads as absent data instead of a bad invocation. Fail loudly.
if (fileFilter && !Object.keys(files).includes(fileFilter)) {
  console.error('Unknown filter "' + fileFilter + '". Valid filters: ' + Object.keys(files).join(', ') + '.');
  console.error('If you meant a flag, it must not sit in the filter position — e.g. use: lookup.js --brief "' + query + '"');
  process.exit(1);
}

const allData = loadAll();
let results = searchLoaded(allData, query, fileFilter);
results = applyTagFilter(results, tagFilter);
let hiddenRetired = 0;
{
  const split = splitRetired(results);
  results = split.live;
  hiddenRetired += split.hidden;
}
results.sort((a, b) => matchOrder[a.matchType] - matchOrder[b.matchType]);

// Fuzzy fallback when exact search finds nothing. A keyword pass that matched only
// retired entries lands here too, which is the point: offer live near-matches rather
// than an empty result set the caller would read as "nothing known about this".
if (results.length === 0) {
  results = semanticFallback(query, allData, fileFilter);
  results = applyTagFilter(results, tagFilter);
  const split = splitRetired(results);
  results = split.live;
  hiddenRetired += split.hidden;
}

// --- Output ---
// A lookup is read-only: only recall (reactive.js, solution-recall.js) records _hits, because
// _hits counts an entry being shown to a session, and a hand search is not that.
const limited = rankAndSplit(query, results, FULL_LIMIT);

if (results.length === 0) {
  console.log('No matches for "' + query + '".');
  if (hiddenRetired) console.log(retiredNote(hiddenRetired));
} else if (results[0].matchType === 'fuzzy') {
  const bySemantic = results.some(r => r.via === 'semantic');
  console.log('No exact matches for "' + query + '". ' +
    (bySemantic ? 'Closest by meaning' : 'Fuzzy results') + ' (' + results.length + '):');
  console.log('');
  for (const r of results) {
    const e = r.entry;
    const pct = Math.round((r.score || 0) * 100);
    const tag = r.via === 'semantic' ? 'semantic' : 'fuzzy';
    console.log('[' + r.file + ':' + tag + ' ' + pct + '%] ' + r.key + entryTags(e) + ' — ' + (e.name || r.key));
    if (r.file === 'patterns') {
      if (e.trigger) console.log('  Trigger: ' + [].concat(e.trigger).join(', '));
      if (e.resolution) console.log('  Resolution: ' + e.resolution);
      else if (e.steps && e.steps.length) console.log('  Steps: ' + e.steps[0]);
    } else if (r.file === 'ontology') {
      if (e.definition) console.log('  ' + e.definition);
    } else if (r.file === 'references') {
      if (e.description) console.log('  ' + (e.description || '').substring(0, 150));
    } else if (r.file === 'solutions') {
      const s = e.fix || e.resolution || e.root_cause || e.description;
      if (s) console.log('  ' + s.substring(0, 180));
    }
    console.log('');
  }
} else if (brief) {
  for (const r of limited.full) {
    const e = r.entry;
    const name = e.name || r.key;
    console.log('[' + r.file + '] ' + r.key + entryTags(e) + ' — ' + name);
    if (r.file === 'patterns') {
      if (e.trigger) console.log('  Trigger: ' + [].concat(e.trigger).join(', '));
      if (e.resolution) console.log('  Resolution: ' + e.resolution);
      else if (e.steps && e.steps.length) console.log('  Steps: ' + e.steps[0]);
      else if (e.anti_pattern) console.log('  Anti-pattern: ' + e.anti_pattern);
      if (e.snippet) console.log('  Snippet: ' + e.snippet.split('\n')[0] + (e.snippet.includes('\n') ? '...' : ''));
    } else if (r.file === 'ontology') {
      if (e.definition) console.log('  ' + e.definition);
    } else if (r.file === 'references') {
      if (e.description) console.log('  ' + e.description);
    } else if (r.file === 'solutions') {
      if (e.trigger) console.log('  Trigger: ' + [].concat(e.trigger).join(', '));
      if (e.fix) console.log('  Fix: ' + e.fix);
    }
    console.log('');
  }
} else {
  for (const r of limited.full) {
    console.log('[' + r.file + ':' + r.matchType + '] ' + r.key + entryTags(r.entry));
    const e = r.entry;

    if (e.name) console.log('  Name: ' + e.name);
    if (e.definition) console.log('  Definition: ' + e.definition);
    if (e.description) console.log('  Description: ' + e.description);
    if (e.aliases) {
      const aliasStr = Object.entries(e.aliases).map(([p, a]) => p + '=' + (Array.isArray(a) ? a.join('/') : a)).join(' | ');
      console.log('  Aliases: ' + aliasStr);
    }
    if (e.depth) console.log('  Depth: ' + e.depth);
    if (e.priority) console.log('  Priority: ' + e.priority);
    if (e.source) console.log('  Source: ' + (Array.isArray(e.source) ? e.source.join(', ') : e.source));

    // Trigger / steps for pattern direct hits
    if (r.file === 'patterns') {
      if (e.trigger) console.log('  Trigger: ' + [].concat(e.trigger).join(', '));
      if (e.steps) {
        console.log('  Steps:');
        e.steps.forEach((s, i) => console.log('    ' + (i + 1) + '. ' + s));
      }
      if (e.anti_pattern) console.log('  Anti-pattern: ' + e.anti_pattern);
      if (e.resolution) console.log('  Resolution: ' + e.resolution);
      if (e.snippet) {
        console.log('  Snippet:');
        e.snippet.split('\n').forEach(l => console.log('    ' + l));
      }
      if (e.value) console.log('  Value: ' + e.value);
      if (e.anti) console.log('  Anti-preference: yes');
    }

    // Reference-specific fields
    if (r.file === 'references') {
      if (e.type) console.log('  Type: ' + e.type);
      if (r.file === 'references' && e.source) console.log('  URL: ' + e.source);
      if (e.takeaways) {
        console.log('  Takeaways:');
        e.takeaways.forEach(t => console.log('    - ' + t));
      }
      if (e.conditions) {
        console.log('  Conditions:');
        e.conditions.forEach(c => console.log('    - ' + c));
      }
      if (e.limitations) {
        console.log('  Limitations:');
        e.limitations.forEach(l => console.log('    - ' + l));
      }
    }

    // Solution-specific fields
    if (r.file === 'solutions') {
      if (e.trigger) console.log('  Trigger: ' + [].concat(e.trigger).join(', '));
      if (e.error_signature && e.error_signature.length) console.log('  Error: ' + e.error_signature.join(', '));
      if (e.root_cause) console.log('  Root cause: ' + e.root_cause);
      if (e.fix) console.log('  Fix: ' + e.fix);
      if (e.pattern) console.log('  Pattern: ' + e.pattern);
      if (e.files && e.files.length) console.log('  Files: ' + e.files.join(', '));
    }

    console.log('');
  }
}
printRest(limited);

// Results shown AND something withheld: say so, so the visible set is not read as
// everything that matched.
if (results.length && hiddenRetired) console.log(retiredNote(hiddenRetired));
