#!/usr/bin/env node
/**
 * handoff.js — Generate "where we left off" sticky note for current project
 *
 * Reads rinnegan/digests/ directly, picks the 3 most recent sessions for this
 * project, and renders an index of them (headline + digest file path) that is
 * injected at the first prompt. The model reads the digest files themselves.
 *
 * Usage: node handoff.js
 * Module: require('./handoff').pickSessions(tag) / .renderSessions(tag, sessions)
 *
 * The picker and the renderer live in one file on purpose: a separate pre-built
 * summary means two readers of the same data, and the second one drifts
 * (qa/rinnegan/sessions.md Decisions, "A picker and its renderer belong in one file").
 *
 * The project tag lives INSIDE each digest, so every candidate is opened and parsed
 * to be filtered; a dormant project reads far more files than an active one. The
 * lever if that ever matters is a date bound on the filename (no file reads), which
 * costs a project with no recent session its handoff entirely.
 */

var fs = require('fs');
var path = require('path');

var home = require('os').homedir();
var rinneganDir = path.join(home, '.claude', 'rinnegan');
var cacheDir = path.join(home, '.claude', 'cache', 'rinnegan');
var digestsDir = path.join(rinneganDir, 'digests');

var SESSION_COUNT = 3;

/**
 * Pick the most recent SESSION_COUNT sessions for a project, newest first.
 * Returns whole digest objects (callers decide what to render).
 */
function pickSessions(projectTag) {
  if (!projectTag) return [];

  // Top level only: digests/archive/ holds the retired auto-generated digests, and
  // a non-recursive readdir is what keeps them out of every seat.
  // Newest first: by the filename's date, then by write time. The rest of the name is
  // the session id, which is random, so it cannot order two sessions on the same day.
  var digestFiles = [];
  try {
    digestFiles = fs.readdirSync(digestsDir)
      .filter(function(f) { return f.endsWith('.json'); })
      .map(function(f) { return { f: f, day: f.split('_')[0], t: fs.statSync(path.join(digestsDir, f)).mtimeMs }; })
      .sort(function(a, b) { return a.day === b.day ? b.t - a.t : (a.day < b.day ? 1 : -1); })
      .map(function(x) { return x.f; });
  } catch (e) { return []; }

  if (digestFiles.length === 0) return [];

  // One session can leave two digest files. Both writers name the file
  // <date>_<sid>.json, so a same-day rewrite overwrites, but a /digest and a later
  // replay-skill digest on different days leave both. Group by the filename's session
  // id so a session's files are always read together and never split across the
  // SESSION_COUNT cutoff; otherwise one session takes two of the three seats.
  var groups = [];
  var groupAt = {};
  for (var g = 0; g < digestFiles.length; g++) {
    var fileSid = digestFiles[g].replace(/\.json$/, '').split('_').slice(1).join('_');
    if (groupAt[fileSid] === undefined) { groupAt[fileSid] = groups.length; groups.push([]); }
    groups[groupAt[fileSid]].push(digestFiles[g]);
  }

  // Seats go to sessions whose primary project is this one; a session that only
  // lists it in secondary_projects (often one incidental file edit) fills a seat
  // only when fewer than SESSION_COUNT primary sessions exist. So the scan runs
  // until SESSION_COUNT primaries are found, not SESSION_COUNT matches.
  var matched = [];
  var bySession = {};
  var primaries = 0;
  for (var i = 0; i < groups.length && primaries < SESSION_COUNT; i++) {
    for (var j = 0; j < groups[i].length; j++) {
      var d;
      try { d = JSON.parse(fs.readFileSync(path.join(digestsDir, groups[i][j]), 'utf8')); }
      catch (e) { continue; }
      if (d.project !== projectTag && (d.secondary_projects || []).indexOf(projectTag) === -1) continue;
      d._file = path.join(digestsDir, groups[i][j]);
      var sid = d.session_id || groups[i][j];
      // Files arrive newest first, so the first digest seen for a session is the one kept.
      if (bySession[sid]) continue;
      bySession[sid] = d; matched.push(d);
      if (d.project === projectTag) primaries++;
    }
  }
  var keep = matched.filter(function(m) { return m.project === projectTag; });
  var extra = matched.filter(function(m) { return m.project !== projectTag; });
  keep = keep.concat(extra.slice(0, Math.max(0, SESSION_COUNT - keep.length)));
  // Back to newest first.
  return matched.filter(function(m) { return keep.indexOf(m) !== -1; });
}

// Every string a hook hands Claude Code is capped at 10,000 characters; over it,
// the whole output is swapped for a ~2KB preview (code.claude.com/docs/en/hooks.md).
// This note shares the UserPromptSubmit hook's stdout with the recall block, so it
// carries no digest content at all: one headline and one path per session. The
// model reads the digest files with the Read tool, whose results are not under the
// hook cap, so the full digests - every field - arrive whole. The headline is the
// floor if they are not read. Capped so three sessions can never approach the cap.
var HEADLINE_MAX = 300;

/**
 * Render picked digests as an index: date, headline and file path per session,
 * plus the instruction to read the files. The files themselves are the handoff.
 */
function renderSessions(projectTag, sessions) {
  var projStr = projectTag || 'unknown';
  var lines = [
    '[rinnegan] Recent Sessions (' + projStr + ', last ' + sessions.length + '): the headlines below are only an index.',
    '  Read these digest files before continuing or building on earlier work in this project; they hold the decisions, rejected proposals and detail.'
  ];
  for (var si = 0; si < sessions.length; si++) {
    var s = sessions[si];
    var label = si === 0 ? 'latest, ' + formatDate(s.date || 'unknown') : formatDate(s.date || 'unknown');
    var headline = String(s.headline || '(no headline)');
    if (headline.length > HEADLINE_MAX) headline = headline.slice(0, HEADLINE_MAX - 3) + '...';
    lines.push('  [' + label + '] ' + headline);
    lines.push('    ' + (s._file || 'digests/' + s.date + '_' + s.session_id + '.json'));
  }
  return lines.join('\n') + '\n';
}

// The project's open-items list (open-items.js), one line per item. Bounded per item
// like the headlines, so a long list cannot push the hook output toward its cap.
var ITEM_MAX = 200;
var PRIORITY_ORDER = ['critical', 'high', 'medium', 'low', 'pending'];
// Most urgent first; an item without a known priority reads as medium (as in Console).
function rank(it) { var r = PRIORITY_ORDER.indexOf(it.priority); return r === -1 ? PRIORITY_ORDER.indexOf('medium') : r; }
function byUrgency(items) { return items.slice().sort(function(a, b) { return rank(a) - rank(b); }); }
function renderOpenItems(projectTag, items) {
  if (!items.length) return '';
  var lines = ['[rinnegan] Open items (' + projectTag + ', ' + items.length + '): rinnegan/open-items/' + projectTag + '.json. Verify one (its check, else the code) before calling it open or done. Starting on one: node ~/.claude/rinnegan/open-items.js --working <id> (every Console spins it); done or switching: --working alone clears it.'];
  items = byUrgency(items);
  for (var i = 0; i < items.length; i++) {
    var text = String(items[i].text);
    if (text.length > ITEM_MAX) text = text.slice(0, ITEM_MAX - 3) + '...';
    lines.push('  - [' + PRIORITY_ORDER[rank(items[i])] + ', ' + (items[i].working ? 'working in a session' : items[i].state === 'doing' ? 'doing' : 'todo') + '] ' + items[i].id + ': ' + text + (items[i].waiting ? '  (waiting: ' + items[i].waiting + ')' : '') + (items[i].check ? '  (check: ' + items[i].check + ')' : ''));  }
  return lines.join('\n') + '\n';
}

// The note shares the UserPromptSubmit hook's stdout with the recall block, and Claude Code
// swaps any output over HOOK_CAP for a short preview, which loses the recall block. Recall
// takes up to its own BUDGET (reactive.js) plus its header lines (RECALL_HEADROOM); the rest is
// this note's. Over it, the note leaves out open items from the least urgent end first, then
// the client block, then the oldest sessions (never the newest), and says on one line what it
// left out and where to find it.
var HOOK_CAP = 10000;
var RECALL_HEADROOM = 400;
function noteBudget() { return HOOK_CAP - require('./reactive').BUDGET - RECALL_HEADROOM; }

function fitNote(projectTag, sessions, listTag, items, clientText, budget) {
  if (budget === undefined) budget = noteBudget();
  var shown = byUrgency(items), ss = sessions.slice(), client = clientText || '';
  var build = function() {
    var left = [];
    var lessItems = items.length - shown.length;
    if (lessItems) left.push((shown.length ? lessItems + ' less urgent open item' + (lessItems === 1 ? '' : 's') : 'all ' + lessItems + ' open items') + ' (rinnegan/open-items/' + listTag + '.json)');
    if (clientText && !client) left.push("the client's status block (its context/status.md)");
    if (ss.length < sessions.length) left.push((sessions.length - ss.length) + ' older session' + (sessions.length - ss.length === 1 ? '' : 's'));
    return (ss.length ? renderSessions(projectTag, ss) : '') + renderOpenItems(listTag, shown) + client +
      (left.length ? '[rinnegan] Left out to stay under the hook cap: ' + left.join('; ') + '.\n' : '');
  };
  var text = build();
  while (text.length > budget && shown.length) { shown.pop(); text = build(); }
  if (text.length > budget && client) { client = ''; text = build(); }
  while (text.length > budget && ss.length > 1) { ss.pop(); text = build(); }
  return text;
}

function formatDate(dateStr) {
  try {
    var dd = new Date(dateStr + 'T00:00:00');
    var days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    var today = new Date();
    today.setHours(0, 0, 0, 0);
    var diff = Math.floor((today - dd) / 86400000);
    if (diff === 0) return 'today';
    if (diff === 1) return 'yesterday';
    if (diff < 7) return days[dd.getDay()];
    return dateStr;
  } catch (e) { return dateStr; }
}

module.exports = { pickSessions: pickSessions, renderSessions: renderSessions, renderOpenItems: renderOpenItems, fitNote: fitNote, noteBudget: noteBudget };

if (require.main === module) {
  var _detectProject = require('./shared/detect-project');

  // Session-scoped output directory
  var sessionId = process.env.RINNEGAN_SESSION_ID || '';
  var sessionCache = cacheDir;
  if (sessionId) {
    var _hdir = path.join(cacheDir, 'sessions', sessionId);
    try { fs.mkdirSync(_hdir, { recursive: true }); sessionCache = _hdir; } catch (e) {}
  }
  var handoffInjectFile = path.join(sessionCache, 'session-handoff.txt');

  var projectTag = _detectProject();
  var sessions = pickSessions(projectTag);
  var openItems = require('./open-items');
  var listTag = openItems.listOf(projectTag);
  var items = openItems.load(listTag);
  // A client folder also gets its status.md tasks, deadlines and stale waits.
  var clientStatus = require('./client-status');
  var clientDir = clientStatus.clientDir(process.cwd());
  var clientText = clientDir ? clientStatus.render(clientStatus.load(clientDir, process.cwd()), clientStatus.localToday()) : '';
  if (sessions.length === 0 && !items.length && !clientText) process.exit(0);

  var handoffText = fitNote(projectTag, sessions, listTag, items, clientText);

  try { fs.mkdirSync(sessionCache, { recursive: true }); } catch (e) {}
  fs.writeFileSync(handoffInjectFile, handoffText);
}
