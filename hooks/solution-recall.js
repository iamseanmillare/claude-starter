#!/usr/bin/env node
// Run by post-failure.sh (PostToolUseFailure): prints the solutions.json and shared-fixes.json fixes that match the error;
// spiral-check.js fail-increment sends that stdout to the model in its one additionalContext envelope.

var fs = require('fs');
var path = require('path');

var home = require('os').homedir();
var solutionsFile = path.join(home, '.claude', 'rinnegan', 'solutions.json');
var sharedFile = path.join(home, '.claude', 'rinnegan', 'shared-fixes.json');
var atomicWrite = require(path.join(home, '.claude', 'rinnegan', 'shared', 'atomic-write'));
var detectProject = require(path.join(home, '.claude', 'rinnegan', 'shared', 'detect-project'));
var _detectTech = require(path.join(home, '.claude', 'rinnegan', 'shared', 'detect-tech'));

// -- Haiku check (on; RINNEGAN_HAIKU_CHECK=0 turns it off here and in reactive.js) ------------
// An error_signature regex says the error text matched, not that the fix applies. Haiku reads the
// failed command, its error and every matching fix, and keeps only fixes for this failure's cause.
// Measured blind on 72 past failures (rinnegan/bench/fixes.js): wrong fixes shown
// 44 -> 0, right fix missed 14 -> 5 of 38. Any failure (missing CLI, timeout, unreadable reply)
// falls back to the tech/project top 2 below. --safe-mode loads no hooks, so the child cannot recurse.
var HAIKU_CHECK = process.env.RINNEGAN_HAIKU_CHECK !== '0' && !process.env.RINNEGAN_HAIKU_CHILD;
var HAIKU_TIMEOUT_MS = 15000;
// No APPDATA = not Windows: the native install puts `claude` on PATH, so spawnSync finds it there.
var HAIKU_CMD = process.env.RINNEGAN_HAIKU_CMD || (process.env.APPDATA
  ? path.join(process.env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')
  : 'claude');
var SHOW_MAX = 2;

var d;
try { d = JSON.parse(fs.readFileSync(0, 'utf8')); } catch (e) { process.exit(0); }

// Bash + PowerShell. Solutions match on the ERROR TEXT, not on command
// syntax, so there is no shell-specific false-positive risk here the way there is in
// hook-check.js, and the output is an advisory hint rather than a block.
if (d.tool_name !== 'Bash' && d.tool_name !== 'PowerShell') process.exit(0);
var error = (d.error || '').trim();
if (!error) process.exit(0);
var command = String((d.tool_input && d.tool_input.command) || '');

// The user's own fixes, then the setup's shared ones (rinnegan/shared-fixes.json: shipped by the
// starter, added to only by its author). Shared keys carry a 'shared:' prefix, so they never collide
// with the user's own and are never written back: that file is tracked and stays as shipped.
function readSolutions(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')).solutions || {}; } catch (e) { return {}; } }
var solutions = readSolutions(solutionsFile);
var hasShared = fs.existsSync(sharedFile);
var sharedSols = hasShared ? readSolutions(sharedFile) : {};
Object.keys(sharedSols).forEach(function(k) { solutions['shared:' + k] = sharedSols[k]; });

// Only where the shared file exists (a starter install): a failure naming the setup's own files gets
// one line pointing at /report-problem, which writes a report the user reads before anything is sent.
var SETUP_PATH = /\.claude[\\/](hooks|skills|scripts|rinnegan|mods|git-hooks|agents)[\\/]|\.claude[\\/]settings\.json|\binstall\.js\b/i;
var NUDGE = hasShared && SETUP_PATH.test(command + '\n' + error)
  ? "[setup] This failure is in the setup's own files. Once it is fixed, or if it stays broken, /report-problem can write a report for the setup's author (the user reads it before anything is sent)."
  : '';
function finish(lines) { if (NUDGE) lines.push(NUDGE); if (lines.length) console.log(lines.join('\n')); }

var keys = Object.keys(solutions);
if (keys.length === 0) { finish([]); process.exit(0); }

var projectTag = detectProject();
var techStack = _detectTech().tech || [];

var matches = [];

for (var i = 0; i < keys.length; i++) {
  var sol = solutions[keys[i]];
  // Put away means put away here too: reactive.js and lookup.js already skip these.
  if (sol.status === 'archived' || sol.status === 'resolved') continue;
  var sigs = sol.error_signature || [];
  var matched = false;

  for (var s = 0; s < sigs.length; s++) {
    try {
      if (new RegExp(sigs[s], 'i').test(error)) { matched = true; break; }
    } catch (e) {}
  }
  if (!matched) continue;

  // Score: tech match > project match > generic
  var score = 0;
  var solTech = sol.tech || [];
  for (var t = 0; t < solTech.length; t++) {
    if (techStack.indexOf(solTech[t]) !== -1) { score += 2; break; }
  }
  var solCtx = sol.context || [];
  if (projectTag) {
    for (var c = 0; c < solCtx.length; c++) {
      if (solCtx[c] === projectTag) { score += 1; break; }
    }
  }

  matches.push({ key: keys[i], sol: sol, score: score });
}

if (matches.length === 0) { finish([]); process.exit(0); }

matches.sort(function(a, b) { return b.score - a.score; });

function fixText(sol) { return sol.fix + (sol.root_cause ? ' (cause: ' + sol.root_cause + ')' : ''); }

// Returns the kept matches in ranked order, or null on any failure.
function haikuCheck() {
  var body = ['A command run by a coding assistant failed.', '<command>', command.slice(0, 600), '</command>',
    '<error>', error.slice(0, 1500), '</error>', '',
    'Below are saved fixes whose error pattern matched. Keep a fix only if it addresses the cause of THIS failure.',
    'Drop fixes that merely share an error word or tool.', '', 'Fixes:'].concat(
    matches.map(function(m, i) { return '[F' + (i + 1) + '] ' + fixText(m.sol).slice(0, 600); }),
    ['', 'Return JSON only: {"keep": ["F1", ...]} (an empty list is fine).']).join('\n');
  var cmd = HAIKU_CMD, args = ['-p', '--safe-mode', '--no-session-persistence', '--tools', '', '--model', 'haiku',
    '--system-prompt', 'You filter saved fixes for a coding assistant. You never fix the problem yourself.', '--output-format', 'json'];
  if (/\.js$/.test(cmd)) { args.unshift(cmd); cmd = process.execPath; } // the test stub
  try {
    var r = require('child_process').spawnSync(cmd, args, { input: body, encoding: 'utf8', timeout: HAIKU_TIMEOUT_MS,
      windowsHide: true, env: Object.assign({}, process.env, { RINNEGAN_HAIKU_CHILD: '1' }) });
    if (r.status !== 0 || !r.stdout) return null;
    var o = JSON.parse(r.stdout);
    if (o.is_error || typeof o.result !== 'string') return null;
    var keep = JSON.parse(o.result.slice(o.result.indexOf('{'), o.result.lastIndexOf('}') + 1)).keep;
    if (!Array.isArray(keep)) return null;
    var nums = keep.map(function(n) { return parseInt(String(n).replace(/\D/g, ''), 10) - 1; });
    return matches.filter(function(m, i) { return nums.indexOf(i) !== -1; });
  } catch (e) {
    return null;
  }
}

var shown = (HAIKU_CHECK && haikuCheck()) || matches;
shown = shown.slice(0, SHOW_MAX);
if (shown.length === 0) { finish([]); process.exit(0); } // Haiku judged that no saved fix applies

// Output
var output = [];
for (var m = 0; m < shown.length; m++) {
  var entry = shown[m];
  // `proof` says how the fix was shown to work (/digest writes it). Most fixes were never checked,
  // so the rare checked one is labelled; an unlabelled fix is a lead to verify.
  var label = entry.key.indexOf('shared:') === 0 ? '[' + entry.key + '] ' : '[solution:' + entry.key + '] ';
  var line = label + (typeof entry.sol.proof === 'string' && entry.sol.proof.trim() ? '[proven] ' : '') + entry.sol.fix;
  if (entry.sol.root_cause) line += ' (cause: ' + entry.sol.root_cause + ')';
  output.push(line);
}

finish(output);

// Increment hits on a fresh read, not on the copy read at the start: it predates the Haiku wait, and
// writing it back would erase a fix /digest saved during the wait.
var today = new Date().toISOString().slice(0, 10);
var own = shown.filter(function(m) { return m.key.indexOf('shared:') !== 0; });
if (own.length) try {
  var data = JSON.parse(fs.readFileSync(solutionsFile, 'utf8'));
  for (var h = 0; h < own.length; h++) {
    var k = own[h].key;
    if (data.solutions[k]) {
      data.solutions[k]._hits = (data.solutions[k]._hits || 0) + 1;
      data.solutions[k]._last_hit = today;
    }
  }
  atomicWrite(solutionsFile, data);
} catch (e) {}
