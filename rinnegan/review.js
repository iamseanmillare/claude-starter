#!/usr/bin/env node
/**
 * review.js — the memory review's data side: what to check, the approval sheet, and the one write.
 *
 * Agents judge entries; this script never judges. It picks the entries, hands them out in batches,
 * checks every verdict is complete and well-formed, builds the sheet the user approves, and applies
 * only what was approved, after a backup and with every untouched field locked.
 *
 * Usage:
 *   node review.js status                   due | not-due <date> | incomplete <what> | pending <sheet> <rows>
 *   node review.js collect [--full]         pick the entries and write verify batches
 *   node review.js flagged                  write check batches for every archive/correct/delete verdict
 *   node review.js sheet                    validate verdicts + checks, write sheet.md and pending.json
 *   node review.js apply [--skip 3,7] [--also 12] [--dry-run]
 *
 * State lives in cache/rinnegan/review/ until apply finishes; apply's record goes to the backup folder.
 */

var fs = require('fs');
var path = require('path');
var os = require('os');
var crypto = require('crypto');
var execFileSync = require('child_process').execFileSync;
var atomicWrite = require('./shared/atomic-write');

var claudeDir = path.join(os.homedir(), '.claude');
var rinneganDir = path.join(claudeDir, 'rinnegan');
var cacheDir = path.join(claudeDir, 'cache', 'rinnegan');
var reviewDir = path.join(cacheDir, 'review');
var dueFile = path.join(cacheDir, 'memory-review-due.txt');
var lastFile = path.join(cacheDir, 'memory-review-last.txt');

var CONTAINERS = { patterns: 'patterns', ontology: 'concepts', references: 'references', solutions: 'solutions' };
var RETIRED = { archived: true, resolved: true, promoted: true };
var VERDICTS = { KEEP: true, ARCHIVE: true, CORRECT: true, DELETE: true, UNSURE: true };
var ACTIONS = { ARCHIVE: true, CORRECT: true, DELETE: true };
// The one text field per store a correction may rewrite; everything else on the entry is locked.
var CORRECTABLE = { patterns: 'resolution', ontology: 'definition', references: 'description', solutions: 'fix' };
// Counters recall bumps on every match; they move between collect and apply without the entry changing.
var VOLATILE = { _hits: true, _last_hit: true };
var BATCH_MAX = 40;
var CHECK_BATCH_MAX = 40;
var SHOWN_TOP = 25;           // journal-analytics.js --shown imports this cut
var DUP_MIN = 0.85;           // cosine; candidates only, the verifier decides

var today = new Date().toISOString().slice(0, 10);
var args = process.argv.slice(2);
var cmd = args[0];
function flagValue(name) {
  var i = args.indexOf(name);
  return i === -1 ? [] : String(args[i + 1] || '').split(',').filter(Boolean).map(Number);
}

function die(msg) { console.error(msg); process.exit(1); }
function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }
function readText(p) { try { return fs.readFileSync(p, 'utf8').trim(); } catch (e) { return ''; } }
function isDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s); }
function listJson(dir) {
  try { return fs.readdirSync(dir).filter(function(f) { return f.endsWith('.json'); }).sort(); } catch (e) { return []; }
}

function loadStores() {
  var raw = {};
  for (var f in CONTAINERS) raw[f] = readJson(path.join(rinneganDir, f + '.json'));
  return raw;
}
function liveEntries(raw) {
  var out = {};
  for (var f in CONTAINERS) {
    var c = raw[f][CONTAINERS[f]] || {};
    for (var k in c) if (!RETIRED[c[k].status]) out[k] = { store: f, entry: c[k] };
  }
  return out;
}
function entryHash(e) {
  var copy = {};
  Object.keys(e).sort().forEach(function(k) { if (!VOLATILE[k]) copy[k] = e[k]; });
  return crypto.createHash('sha1').update(JSON.stringify(copy)).digest('hex').slice(0, 16);
}
function strip(e) {
  var copy = {};
  for (var k in e) if (!VOLATILE[k] && k !== '_session_meta' && k !== '_project_context') copy[k] = e[k];
  return copy;
}

// -- status ------------------------------------------------------------------
function status() {
  if (fs.existsSync(path.join(reviewDir, 'scope.json'))) {
    if (fs.existsSync(path.join(reviewDir, 'pending.json'))) {
      var p = readJson(path.join(reviewDir, 'pending.json'));
      return 'pending ' + path.join(reviewDir, 'sheet.md') + ' ' + p.rows.filter(function(r) { return r.n; }).length;
    }
    var missing = missingFiles();
    if (missing.length) return 'incomplete ' + missing.join(' ');
    // flagged always creates check-batches/, even empty, so its absence means flagged has not run.
    return 'incomplete ' + (fs.existsSync(path.join(reviewDir, 'check-batches')) ? 'sheet' : 'flagged');
  }
  var due = readText(dueFile);
  if (!isDate(due) || due <= today) return 'due';
  return 'not-due ' + due;
}
function missingFiles() {
  var have = {};
  listJson(path.join(reviewDir, 'verdicts')).forEach(function(f) { have['verdicts/' + f] = true; });
  listJson(path.join(reviewDir, 'checks')).forEach(function(f) { have['checks/' + f] = true; });
  var need = listJson(path.join(reviewDir, 'batches')).map(function(f) { return 'verdicts/' + f; })
    .concat(listJson(path.join(reviewDir, 'check-batches')).map(function(f) { return 'checks/' + f; }));
  return need.filter(function(f) { return !have[f]; });
}

// -- collect -----------------------------------------------------------------
function shownSince(since) {
  var dir = path.join(cacheDir, 'journal'), counts = {};
  listJsonl(dir).forEach(function(f) {
    fs.readFileSync(path.join(dir, f), 'utf8').split('\n').forEach(function(line) {
      if (!line) return;
      try { var e = JSON.parse(line); } catch (err) { return; }
      if (!e.recall || (since && String(e.ts).slice(0, 10) < since)) return;
      (e.recall.shown || []).forEach(function(k) { counts[k] = (counts[k] || 0) + 1; });
    });
  });
  return counts;
}
function listJsonl(dir) {
  try { return fs.readdirSync(dir).filter(function(f) { return f.endsWith('.jsonl'); }); } catch (e) { return []; }
}
function vectorOf(v) {
  if (!v) return null;
  if (Array.isArray(v.vec)) return v.vec;
  return Array.isArray(v.vecs) && Array.isArray(v.vecs[0]) ? v.vecs[0] : null;
}
function duplicateCandidates(live, inScope) {
  var vectors;
  try { vectors = readJson(path.join(cacheDir, 'embeddings.json')).vectors || {}; } catch (e) { return {}; }
  var keys = Object.keys(live).filter(function(k) { return vectorOf(vectors[k]); });
  var out = {};
  inScope.forEach(function(a) {
    var va = vectorOf(vectors[a]);
    if (!va) return;
    keys.forEach(function(b) {
      if (a === b || live[a].store !== live[b].store) return;
      var vb = vectorOf(vectors[b]), s = 0;
      for (var i = 0; i < va.length; i++) s += va[i] * vb[i];
      if (s >= DUP_MIN) (out[a] = out[a] || []).push({ key: b, name: live[b].entry.name || '', score: Math.round(s * 1000) / 1000 });
    });
  });
  return out;
}
// A lesson about how a tool behaves goes stale when the tool moves on, so it is re-checked monthly.
function isToolLesson(e) { return (e.teaches || []).length > 0; }
function groupOf(item) {
  var e = item.entry;
  if (item.store === 'solutions') return (e.tech || e.tools || [])[0] || '~';
  return (e.context || [])[0] || '~';
}

function collect() {
  if (fs.existsSync(path.join(reviewDir, 'scope.json'))) die('A review is already under way: ' + status() + '. Finish it, or delete ' + reviewDir + ' to start over.');
  var last = readText(lastFile);
  var full = args.includes('--full') || !isDate(last);
  var toolCheck = !isDate(last) || last.slice(0, 7) !== today.slice(0, 7);
  var live = liveEntries(loadStores());
  var shown = shownSince(full ? null : last);

  var scope = Object.keys(live).filter(function(k) {
    if (full) return true;
    var e = live[k].entry;
    return (e.added || '') >= last || (e.modified || '') >= last;
  });
  var picked = {};
  scope.forEach(function(k) { picked[k] = true; });
  Object.keys(shown).sort(function(a, b) { return shown[b] - shown[a]; }).slice(0, SHOWN_TOP)
    .forEach(function(k) { if (live[k] && !picked[k]) { picked[k] = true; scope.push(k); } });
  if (toolCheck) Object.keys(live).forEach(function(k) {
    if (!picked[k] && isToolLesson(live[k].entry)) { picked[k] = true; scope.push(k); }
  });
  // An empty week is a finished review, or every /digest would restart it.
  if (!scope.length) { console.log('Nothing to review: no entry added or changed since ' + last + ' and none shown.'); finishReview(); return; }

  var dups = duplicateCandidates(live, scope);
  var items = scope.map(function(k) {
    var it = live[k], e = it.entry;
    var item = { key: k, store: it.store, shown: shown[k] || 0, entry: strip(e) };
    if (toolCheck && isToolLesson(e)) item.tool_check = true;
    if (dups[k]) item.possible_duplicates = dups[k];
    if (e.type === 'session') {
      var src = String(e.source || '').replace(/^~/, os.homedir());
      item.digest_exists = !!src && fs.existsSync(src);
    }
    return item;
  });
  var kinds = { sessions: [], other: [] };
  items.forEach(function(it) { kinds[it.entry.type === 'session' ? 'sessions' : 'other'].push(it); });

  fs.mkdirSync(path.join(reviewDir, 'batches'), { recursive: true });
  var n = 0, hashes = {};
  items.forEach(function(it) { hashes[it.key] = entryHash(live[it.key].entry); });
  // Session summaries batch apart: their check is different, and their decisions make them large.
  [['sessions', BATCH_MAX], ['other', BATCH_MAX]].forEach(function(pair) {
    var list = kinds[pair[0]].sort(function(a, b) {
      return (a.store + groupOf(a)).localeCompare(b.store + groupOf(b)) || a.key.localeCompare(b.key);
    });
    for (var i = 0; i < list.length; i += pair[1]) {
      n++;
      var name = String(n).padStart(2, '0') + '.json';
      atomicWrite(path.join(reviewDir, 'batches', name), { kind: pair[0], entries: list.slice(i, i + pair[1]) });
    }
  });
  atomicWrite(path.join(reviewDir, 'scope.json'), { started: today, full: full, tool_check: toolCheck, since: full ? null : last, hashes: hashes });
  console.log((full ? 'full' : 'since ' + last) + (toolCheck ? ' + monthly tool-lesson re-check' : '') +
    ': ' + scope.length + ' entries in ' + n + ' batches (' + kinds.sessions.length + ' session summaries) -> ' + path.join(reviewDir, 'batches'));
}

// -- verdicts ----------------------------------------------------------------
function loadScope() {
  if (!fs.existsSync(path.join(reviewDir, 'scope.json'))) die('No review under way. Run: node review.js collect');
  return readJson(path.join(reviewDir, 'scope.json'));
}
// Every verdict file is checked against the live data before anything uses it; a malformed
// verdict stops the review rather than being guessed at.
function loadVerdicts(scope, live) {
  var problems = [], byKey = {};
  var missing = missingFiles().filter(function(f) { return f.indexOf('verdicts/') === 0; });
  if (missing.length) die('Missing verdict files: ' + missing.join(' '));
  listJson(path.join(reviewDir, 'verdicts')).forEach(function(f) {
    var list;
    try { list = readJson(path.join(reviewDir, 'verdicts', f)); } catch (e) { problems.push(f + ': not JSON (' + e.message + ')'); return; }
    if (!Array.isArray(list)) { problems.push(f + ': not an array'); return; }
    list.forEach(function(v) {
      var where = f + ' ' + (v && v.key);
      if (!v || !scope.hashes[v.key]) return problems.push(where + ': key not in this review');
      if (byKey[v.key]) return problems.push(where + ': judged twice');
      if (!VERDICTS[v.verdict]) return problems.push(where + ': unknown verdict ' + v.verdict);
      var it = live[v.key];
      if (!it) return problems.push(where + ': entry no longer live');
      if (ACTIONS[v.verdict] && (!v.reason || !v.evidence)) problems.push(where + ': ' + v.verdict + ' needs reason and evidence');
      if (v.verdict === 'CORRECT') {
        var field = CORRECTABLE[it.store], text = it.entry[field];
        if (v.field !== field) problems.push(where + ': CORRECT may only rewrite ' + field);
        else if (typeof text !== 'string' || typeof v.old !== 'string' || !v.old || text.split(v.old).length !== 2) problems.push(where + ': old text must match ' + field + ' exactly once');
        // An empty `new` removes a false clause; the field itself must keep some text.
        else if (typeof v.new !== 'string' || v.new === v.old) problems.push(where + ': new text missing, not text, or unchanged');
        else if (!text.replace(v.old, function() { return v.new; }).trim()) problems.push(where + ': correction would leave ' + field + ' empty; archive instead');
      }
      if (v.verdict === 'DELETE' && (it.store !== 'solutions' || (it.entry.trigger || []).length)) {
        problems.push(where + ': DELETE is only for a solution with no trigger (reached by error_signature alone); archive it instead');
      }
      if (v.duplicate_of !== undefined) {
        var target = live[v.duplicate_of];
        if (v.verdict !== 'ARCHIVE') problems.push(where + ': duplicate_of belongs only on an ARCHIVE');
        else if (!target || v.duplicate_of === v.key || target.store !== it.store) problems.push(where + ': duplicate_of must be another live entry in ' + it.store);
      }
      byKey[v.key] = v;
    });
  });
  Object.keys(scope.hashes).forEach(function(k) { if (!byKey[k]) problems.push(k + ': no verdict'); });
  // The entry a duplicate points at must survive the review, or no copy of the knowledge stays live.
  Object.keys(byKey).forEach(function(k) {
    var t = byKey[k].duplicate_of && byKey[byKey[k].duplicate_of];
    if (t && (t.verdict === 'ARCHIVE' || t.verdict === 'DELETE')) problems.push(k + ': duplicate_of ' + t.key + ', which this review also ' + t.verdict.toLowerCase() + 's');
  });
  if (problems.length) die('Verdicts need fixing before the review can go on:\n  ' + problems.join('\n  '));
  return byKey;
}

function flagged() {
  var scope = loadScope();
  var live = liveEntries(loadStores());
  var verdicts = loadVerdicts(scope, live);
  var rows = Object.keys(verdicts).filter(function(k) { return ACTIONS[verdicts[k].verdict]; }).map(function(k) {
    var v = verdicts[k], it = live[k];
    // The checker sees the proposed action, never the first agent's reasoning, so it judges afresh.
    var row = { key: k, store: it.store, proposed: v.verdict, entry: strip(it.entry) };
    if (v.verdict === 'CORRECT') { row.field = v.field; row.old = v.old; row.new = v.new; }
    if (v.duplicate_of) row.duplicate_of = { key: v.duplicate_of, entry: strip(live[v.duplicate_of].entry) };
    return row;
  });
  var dir = path.join(reviewDir, 'check-batches');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  var n = 0;
  for (var i = 0; i < rows.length; i += CHECK_BATCH_MAX) {
    n++;
    atomicWrite(path.join(dir, String(n).padStart(2, '0') + '.json'), { rows: rows.slice(i, i + CHECK_BATCH_MAX) });
  }
  console.log(rows.length + ' flagged entries in ' + n + ' check batches -> ' + dir);
}

// -- sheet -------------------------------------------------------------------
function sheet() {
  var scope = loadScope();
  var live = liveEntries(loadStores());
  var verdicts = loadVerdicts(scope, live);
  var actionKeys = Object.keys(verdicts).filter(function(k) { return ACTIONS[verdicts[k].verdict]; });
  if (actionKeys.length && !fs.existsSync(path.join(reviewDir, 'check-batches'))) die('Run: node review.js flagged, then the checkers');
  var missing = missingFiles();
  if (missing.length) die('Missing check files: ' + missing.join(' '));
  var checks = {}, problems = [];
  listJson(path.join(reviewDir, 'checks')).forEach(function(f) {
    var list;
    try { list = readJson(path.join(reviewDir, 'checks', f)); } catch (e) { problems.push(f + ': not JSON'); return; }
    (Array.isArray(list) ? list : []).forEach(function(c) {
      var where = f + ' ' + (c && c.key);
      if (!c || typeof c.agree !== 'boolean' || !c.reason) problems.push(where + ': needs agree (true/false) and reason');
      else if (actionKeys.indexOf(c.key) === -1) problems.push(where + ': not a flagged entry');
      else if (checks[c.key]) problems.push(where + ': checked twice');
      else checks[c.key] = c;
    });
  });
  actionKeys.forEach(function(k) { if (!checks[k]) problems.push(k + ': no second-opinion check'); });
  if (problems.length) die('Checks need fixing:\n  ' + problems.join('\n  '));

  var rows = [], n = 0, counts = { KEEP: 0, UNSURE: 0, DISAGREED: 0, ARCHIVE: 0, CORRECT: 0, DELETE: 0 };
  Object.keys(verdicts).sort().forEach(function(k) {
    var v = verdicts[k], row = { key: k, store: live[k].store, name: live[k].entry.name || '', verdict: v.verdict, reason: v.reason || '', evidence: v.evidence || '' };
    if (v.duplicate_of) row.duplicate_of = v.duplicate_of;
    if (v.verdict === 'CORRECT') { row.field = v.field; row.old = v.old; row.new = v.new; }
    if (ACTIONS[v.verdict]) {
      row.check = checks[k];
      row.state = checks[k].agree ? 'proposed' : 'disagreed';
    }
    rows.push(row);
  });
  // Numbered rows only: proposed actions first by kind, then disagreements the user may add with --also.
  ['ARCHIVE', 'CORRECT', 'DELETE'].forEach(function(a) {
    rows.forEach(function(r) { if (r.verdict === a && r.state === 'proposed') { r.n = ++n; counts[a]++; } });
  });
  rows.forEach(function(r) { if (r.state === 'disagreed') { r.n = ++n; counts.DISAGREED++; } });
  rows.forEach(function(r) { if (r.verdict === 'KEEP' || r.verdict === 'UNSURE') counts[r.verdict]++; });

  var md = ['# Memory review — ' + scope.started, '',
    (scope.full ? 'Full review' : 'Entries added or changed since ' + scope.since + ', plus the most shown') +
    (scope.tool_check ? ', with the monthly tool-lesson re-check.' : '.'), '',
    '| Outcome | Entries |', '|---|---|',
    '| Archive (both agents agree) | ' + counts.ARCHIVE + ' |', '| Correct the text (both agree) | ' + counts.CORRECT + ' |',
    '| Delete (both agree) | ' + counts.DELETE + ' |', '| Agents disagreed: stays live unless you add it | ' + counts.DISAGREED + ' |',
    '| Unsure: stays live | ' + counts.UNSURE + ' |', '| Keep | ' + counts.KEEP + ' |', '',
    'Reply "approve all", or "approve all except 3, 7", or "also 12" to add a disagreed row.', ''];
  function section(title, filter, render) {
    var list = rows.filter(filter);
    if (!list.length) return;
    md.push('## ' + title, '');
    list.forEach(function(r) { md.push(render(r), ''); });
  }
  function head(r) { return '**' + (r.n ? r.n + '. ' : '') + r.key + '** (' + r.store + ') — ' + r.name.slice(0, 120); }
  section('Archive', function(r) { return r.state === 'proposed' && r.verdict === 'ARCHIVE'; }, function(r) {
    return head(r) + '\n- Why: ' + r.reason + (r.duplicate_of ? ' (duplicate of `' + r.duplicate_of + '`)' : '') + '\n- Evidence: ' + r.evidence;
  });
  section('Correct', function(r) { return r.state === 'proposed' && r.verdict === 'CORRECT'; }, function(r) {
    return head(r) + '\n- Why: ' + r.reason + '\n- Evidence: ' + r.evidence + '\n- `' + r.field + '` old: ' + r.old + '\n- `' + r.field + '` new: ' + r.new;
  });
  section('Delete', function(r) { return r.state === 'proposed' && r.verdict === 'DELETE'; }, function(r) {
    return head(r) + '\n- Why: ' + r.reason + '\n- Evidence: ' + r.evidence;
  });
  section('Agents disagreed (stays live unless added)', function(r) { return r.state === 'disagreed'; }, function(r) {
    return head(r) + '\n- First agent, ' + r.verdict + ': ' + r.reason + '\n- Checker: ' + r.check.reason;
  });
  section('Unsure (stays live)', function(r) { return r.verdict === 'UNSURE'; }, function(r) {
    return head(r) + '\n- ' + (r.reason || 'no reason given');
  });
  atomicWrite(path.join(reviewDir, 'sheet.md'), md.join('\n'));
  atomicWrite(path.join(reviewDir, 'pending.json'), { started: scope.started, rows: rows });
  console.log('sheet: ' + path.join(reviewDir, 'sheet.md') + ' (' + n + ' numbered rows)');
}

// -- apply -------------------------------------------------------------------
function lintErrors() {
  var out = execFileSync(process.execPath, [path.join(rinneganDir, 'lint.js'), '--json'], { encoding: 'utf8' });
  return JSON.parse(out).counts.errors;
}

function apply() {
  var dry = args.includes('--dry-run');
  if (!fs.existsSync(path.join(reviewDir, 'pending.json'))) die('No approved sheet to apply. Run: node review.js status');
  var scope = loadScope();
  var pending = readJson(path.join(reviewDir, 'pending.json'));
  var skip = flagValue('--skip'), also = flagValue('--also');
  var numbered = {};
  pending.rows.forEach(function(r) { if (r.n) numbered[r.n] = r; });
  skip.concat(also).forEach(function(n) { if (!numbered[n]) die('No row ' + n + ' on the sheet'); });
  also.forEach(function(n) { if (numbered[n].state !== 'disagreed') die('Row ' + n + ' is already proposed; --also adds disagreed rows'); });
  var chosen = pending.rows.filter(function(r) {
    return r.n && skip.indexOf(r.n) === -1 && (r.state === 'proposed' || also.indexOf(r.n) !== -1);
  });

  var lintBefore = dry ? 0 : lintErrors();
  // Pass 1, in memory: every row is checked and the lock is proven before anything touches disk.
  var res;
  try { res = mutate(loadStores(), chosen, scope, pending.started); }
  catch (e) { die(e.message + ' Nothing written.'); }
  res.done.forEach(function(d) { console.log((dry ? 'would ' : '') + d.verdict.toLowerCase() + ' ' + d.n + '. ' + d.key); });
  res.skipped.forEach(function(s) { console.log('skipped ' + s); });
  if (dry) return;

  // Pass 2: re-read each store right before writing it, so a hit count or entry another session
  // wrote since pass 1 is kept, and an entry it changed is skipped by its hash.
  var backup = path.join(claudeDir, 'backups', 'rinnegan-pre-review-' + pending.started);
  for (var i = 2; fs.existsSync(backup); i++) backup = path.join(claudeDir, 'backups', 'rinnegan-pre-review-' + pending.started + '-' + i);
  fs.mkdirSync(backup, { recursive: true });
  var raw = {};
  for (var f in CONTAINERS) {
    var text = fs.readFileSync(path.join(rinneganDir, f + '.json'), 'utf8');
    fs.writeFileSync(path.join(backup, f + '.json'), text);
    raw[f] = JSON.parse(text);
  }
  try { res = mutate(raw, chosen, scope, pending.started); }
  catch (e) { die(e.message + ' Nothing written. Backup: ' + backup); }
  // The record of what changed, each entry verbatim as it was: the undo for a gitignored store.
  atomicWrite(path.join(backup, 'applied.json'), { started: pending.started, applied: today, done: res.done, skipped: res.skipped });
  fs.copyFileSync(path.join(reviewDir, 'sheet.md'), path.join(backup, 'sheet.md'));

  // From the first write on, any failure puts all four files back from the backup, so the
  // review either lands whole or not at all, and the sheet stays pending for another try.
  try {
    Object.keys(res.changed).forEach(function(f) {
      raw[f]._meta = raw[f]._meta || {};
      raw[f]._meta.updated = today;
      atomicWrite(path.join(rinneganDir, f + '.json'), raw[f]);
    });
    execFileSync(process.execPath, [path.join(rinneganDir, 'build-index.js')], { stdio: 'inherit' });
    var graph = readJson(path.join(cacheDir, 'graph-index.json'));
    res.done.forEach(function(d) {
      if (d.verdict === 'ARCHIVE' && !(graph[d.key] && graph[d.key].retired)) throw new Error('index still shows ' + d.key + ' as live');
      if (d.verdict === 'DELETE' && graph[d.key]) throw new Error('index still holds deleted ' + d.key);
    });
    var lintAfter = lintErrors();
    if (lintAfter > lintBefore) throw new Error('lint.js errors rose from ' + lintBefore + ' to ' + lintAfter);
  } catch (e) {
    for (var g in CONTAINERS) atomicWrite(path.join(rinneganDir, g + '.json'), fs.readFileSync(path.join(backup, g + '.json'), 'utf8'));
    try { execFileSync(process.execPath, [path.join(rinneganDir, 'build-index.js')], { stdio: 'ignore' }); } catch (err) {}
    die('Apply failed (' + e.message + '). Memory is back as it was, from ' + backup + '. The sheet is still pending: fix the cause, then apply again.');
  }

  finishReview();
  fs.rmSync(reviewDir, { recursive: true, force: true });
  console.log('applied ' + res.done.length + ', skipped ' + res.skipped.length + '. Backup and record: ' + backup);
}

// Applies the chosen rows to `raw` in memory. Throws, before the caller writes, if any field
// outside the approved change moved.
function mutate(raw, chosen, scope, started) {
  var changed = {}, done = [], skipped = [], retiring = {};
  chosen.forEach(function(r) { if (r.verdict === 'ARCHIVE' || r.verdict === 'DELETE') retiring[r.key] = true; });
  chosen.forEach(function(r) {
    if (!ACTIONS[r.verdict] || (r.verdict === 'CORRECT' && r.field !== CORRECTABLE[r.store])) throw new Error('Row ' + r.n + ' (' + r.key + ') is not a valid change.');
    var c = raw[r.store][CONTAINERS[r.store]], e = c[r.key];
    if (!e || RETIRED[e.status]) return skipped.push(r.key + ': no longer live');
    if (entryHash(e) !== scope.hashes[r.key]) return skipped.push(r.key + ': changed since the review read it');
    if (r.duplicate_of && (retiring[r.duplicate_of] || !c[r.duplicate_of] || RETIRED[c[r.duplicate_of].status])) {
      return skipped.push(r.key + ': its duplicate ' + r.duplicate_of + ' is not staying live');
    }
    var before = JSON.parse(JSON.stringify(e));
    if (r.verdict === 'DELETE') {
      delete c[r.key];
    } else {
      var lockedBefore = locked(e, r);
      if (r.verdict === 'ARCHIVE') {
        e.status = 'archived';
        e.archived_reason = 'memory review ' + started + ': ' + r.reason;
        if (r.duplicate_of) e.duplicate_of = r.duplicate_of;
      } else {
        if (typeof e[r.field] !== 'string' || e[r.field].split(r.old).length !== 2) return skipped.push(r.key + ': old text no longer matches once');
        e[r.field] = e[r.field].replace(r.old, function() { return r.new; });
      }
      e.modified = today;
      if (locked(e, r) !== lockedBefore) throw new Error('Lock broken on ' + r.key + ': a field outside the approved change moved.');
    }
    changed[r.store] = true;
    done.push({ n: r.n, key: r.key, store: r.store, verdict: r.verdict, before: before });
  });
  return { changed: changed, done: done, skipped: skipped };
}

// A finished review: the date collect measures "changed since" from, and the next due date.
function finishReview() {
  fs.writeFileSync(lastFile, today + '\n');
  execFileSync(process.execPath, [path.join(rinneganDir, 'journal-analytics.js'), '--review-done'], { stdio: 'inherit' });
}

// Everything on the entry except what the approved change may touch.
function locked(e, r) {
  var allowed = { modified: true, status: true, archived_reason: true, duplicate_of: true };
  if (r.verdict === 'CORRECT') allowed[r.field] = true;
  var copy = {};
  Object.keys(e).sort().forEach(function(k) { if (!allowed[k]) copy[k] = e[k]; });
  return JSON.stringify(copy);
}

// -- route -------------------------------------------------------------------
// Required by journal-analytics.js for SHOWN_TOP: route only when run directly.
module.exports = { SHOWN_TOP: SHOWN_TOP };
if (require.main !== module) return;
if (cmd === 'status') console.log(status());
else if (cmd === 'collect') collect();
else if (cmd === 'flagged') flagged();
else if (cmd === 'sheet') sheet();
else if (cmd === 'apply') apply();
else die('Usage: node review.js status | collect [--full] | flagged | sheet | apply [--skip 3,7] [--also 12] [--dry-run]');
