#!/usr/bin/env node
/**
 * prompt-journal.js — logs each prompt you send, one JSONL line per turn
 *
 * Module only: require('./prompt-journal')(prompt, sessionId, recall) → void
 */

var fs = require('fs');
var path = require('path');
var runtimeMeta = require('./runtime-meta');

var rinneganDir = path.join(require('os').homedir(), '.claude', 'rinnegan');
var cacheDir = path.join(require('os').homedir(), '.claude', 'cache', 'rinnegan');
var journalDir = path.join(cacheDir, 'journal');
var triggerIndexFile = path.join(cacheDir, 'trigger-index.json');
var _detectProject = require('./shared/detect-project');

function detectProject() {
  return _detectProject() || 'unknown';
}

function detectTopics(prompt) {
  var topics = new Set();
  var lower = prompt.toLowerCase();
  try {
    var triggerIndex = JSON.parse(fs.readFileSync(triggerIndexFile, 'utf8'));
    for (var trigger in triggerIndex) {
      if (trigger.length >= 3 && lower.includes(trigger.toLowerCase())) {
        topics.add(trigger);
      }
    }
  } catch (e) {}
  return Array.from(topics).slice(0, 10);
}

function extractFiles(prompt) {
  var matches = prompt.match(/[\w./-]+\.(js|json|md|sh|html|css|ts|tsx|py|yml|yaml|toml)\b/g);
  return matches ? Array.from(new Set(matches)) : [];
}

function extractMeta(prompt) {
  var words = prompt.split(/\s+/).filter(function(w) { return w.length > 0; });
  return {
    word_count: words.length,
    char_count: prompt.length,
    has_question: /\?/.test(prompt) || /^(what|why|how|when|where|who|which|is it|can we|do we|should|could|would)\b/i.test(prompt),
    has_correction: /\b(no[, ]+i mean|not that|that'?s wrong|i said|actually[, ]+i|instead of|don'?t do|stop doing|that'?s not)\b/i.test(prompt),
    topics: detectTopics(prompt),
    files_mentioned: extractFiles(prompt)
  };
}

// `recall` is reactive.js's run.last: { by: 'haiku'|'gate'|'words'|'none', haiku_ms, shown: [keys] }.
// Logging what was shown is what lets junk be counted per entry across real prompts.
function run(prompt, sessionId, recall) {
  if (!prompt || !prompt.trim()) return;

  try { fs.mkdirSync(journalDir, { recursive: true }); } catch (e) {}

  // Per-session id: caller-supplied (CC's real session_id) wins, then env, then a
  // sentinel. There is no shared-file fallback: one file for every open window would
  // file one window's prompts in another window's journal.
  if (!sessionId) sessionId = process.env.RINNEGAN_SESSION_ID || '';
  // The id becomes part of a file name: keep only letters, digits, '_' and '-'.
  sessionId = String(sessionId).replace(/[^A-Za-z0-9_-]/g, '');
  if (!sessionId) sessionId = 'nosession';

  var date = new Date().toISOString().slice(0, 10);
  var journalFile = path.join(journalDir, date + '_' + sessionId + '.jsonl');

  var turn = 1;
  try {
    var existing = fs.readFileSync(journalFile, 'utf8').trim();
    if (existing) turn = existing.split('\n').length + 1;
  } catch (e) {}

  var entry = {
    ts: new Date().toISOString(),
    turn: turn,
    project: detectProject(),
    runtime: runtimeMeta.current(),
    raw: prompt,
    meta: extractMeta(prompt)
  };
  if (recall) entry.recall = recall;

  fs.appendFileSync(journalFile, JSON.stringify(entry) + '\n');
}

module.exports = run;

if (require.main === module) {
  var input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', function(d) { input += d; });
  process.stdin.on('end', function() {
    var prompt = '', sid = '';
    try { var j = JSON.parse(input); prompt = j.prompt || ''; sid = j.session_id || ''; } catch (e) { prompt = input; }
    run(prompt, sid);
  });
}
