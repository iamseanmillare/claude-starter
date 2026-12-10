#!/usr/bin/env node
/**
 * prompt-dispatch.js — Single-process handler for all UserPromptSubmit work
 *
 * Reads stdin once, runs reactive recall + journal logging.
 * One Node process for both, instead of a spawn per task.
 */

var fs = require('fs');
var path = require('path');

var cacheDir = path.join(require('os').homedir(), '.claude', 'cache', 'rinnegan');

// Read stdin first — CC's hook payload carries the real, per-session session_id.
var input = '';
try { input = fs.readFileSync(0, 'utf8'); } catch (e) { process.exit(0); }

var prompt = '', sid = '';
try { var parsed = JSON.parse(input); prompt = parsed.prompt || ''; sid = parsed.session_id || ''; }
catch (e) { prompt = input; }

if (!prompt || !prompt.trim()) process.exit(0);

// Resolve the session cache dir from the real session_id (payload, then env). There is no
// shared-file fallback: one file for every open window hands a window another window's id.
// With no id, recall runs without dedup and the journal files under 'nosession'.
if (!sid) sid = process.env.RINNEGAN_SESSION_ID || '';
// The id becomes a folder name: keep only the characters rinnegan-prompt.sh keeps, so '../' cannot escape.
sid = String(sid).replace(/[^A-Za-z0-9_-]/g, '');
var sessionCacheDir = cacheDir;
if (sid) {
  var sdir = path.join(cacheDir, 'sessions', sid);
  try { fs.mkdirSync(sdir, { recursive: true }); } catch (e) {}
  sessionCacheDir = sdir;
}

// Load modules
var reactive = require('./reactive');
var promptJournal = require('./prompt-journal');

// Run both — order matters: reactive before journal, because the journal tags topics from
// trigger-index.json, which reactive rebuilds first when the data files changed.
// A background task's result arrives through this hook as a <task-notification> message. It is
// not the user's prompt, and its long text partly matches dozens of triggers, so it gets no recall.
var isTaskNotification = /^\s*<task-notification>/.test(prompt);
// A message of only image placeholders ([Image #3]) has no words of the user's to match on.
var isImageOnly = /^\s*(\[Image #\d+\]\s*)+$/.test(prompt);
var skipRecall = isTaskNotification || isImageOnly;
var recallLines = skipRecall ? [] : reactive(prompt, sessionCacheDir);

// This window's own recall health, read by Console's Health check: touched when recall ran or had
// nothing to do, removed when it could not run (`reactive.failed`). The exit stays 0 either way, and
// the shared sentinels/reactive.stamp stays the status line's machine-wide signal; a crash above
// leaves this stamp as it was, so it ages past the prompt and reads as failed.
if (sid) {
  var stamp = path.join(sessionCacheDir, 'reactive.stamp');
  try {
    if (!skipRecall && reactive.failed) fs.rmSync(stamp, { force: true });
    else fs.writeFileSync(stamp, '');
  } catch (e) {}
}

// Output: the recall block IS this script's stdout, which the hook injects. Printed before the
// journal write, so a logging failure cannot discard recall already computed; the failure still
// exits non-zero, which removes the reactive stamp.
if (recallLines.length > 0) console.log(recallLines.join('\n'));
promptJournal(prompt, sid, skipRecall ? null : reactive.last);
