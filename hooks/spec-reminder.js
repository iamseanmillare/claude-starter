#!/usr/bin/env node
'use strict';
/**
 * spec-reminder.js — PreToolUse (Write|Edit|NotebookEdit) hook.
 *
 * Before an edit to a file a qa spec covers, tells Claude which spec to read first, once per
 * spec per session. The file-to-spec match is qa-update.js's own, so this reminder and the
 * commit-time check (git-hooks/qa-checks.js) always agree on the owner.
 *
 * Never blocks: every path exits 0, and any error stays silent.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

/** Cap on the git call; a hang must not hold up the edit. */
const GIT_TIMEOUT_MS = 2000;

function silent() { process.exit(0); }

function filePathOf(payload) {
  const input = payload.tool_input || payload.toolInput || {};
  return input.file_path || input.filePath || input.notebook_path || '';
}

function resolveFile(p, cwd) {
  let s = String(p);
  if (s === '~' || s.startsWith('~/')) s = path.join(os.homedir(), s.slice(1));
  return path.resolve(cwd || process.cwd(), s);
}

/** Nearest folder above the file holding qa/INDEX.md, the same rule qa-update.js uses. */
function projectRoot(file) {
  let dir = path.dirname(file);
  for (;;) {
    if (fs.existsSync(path.join(dir, 'qa', 'INDEX.md'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** True only when git says the file is ignored (exit 0). Not a repo, no git, or a timeout is
 *  "not ignored", so the reminder errs toward showing. */
function gitIgnored(root, file) {
  const r = spawnSync('git', ['-C', root, 'check-ignore', '-q', '--', file], {
    stdio: 'ignore', timeout: GIT_TIMEOUT_MS,
  });
  return r.status === 0;
}

function tilde(p) {
  const home = os.homedir();
  return p === home || p.startsWith(home + path.sep) ? '~' + p.slice(home.length) : p;
}

/** True the first time this session sees the key; records it so the next call is false. */
function firstTime(sessionId, key) {
  const sid = String(sessionId || '').replace(/[^A-Za-z0-9_-]/g, '');
  if (!sid) return true; // no session to remember against: remind, write nothing
  const dir = path.join(os.homedir(), '.claude', 'cache', 'hooks', 'spec-reminder');
  const file = path.join(dir, sid + '.json');
  let seen = [];
  try { seen = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first edit this session */ }
  if (!Array.isArray(seen)) seen = [];
  if (seen.includes(key)) return false;
  seen.push(key);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = file + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(seen));
  fs.renameSync(tmp, file);
  return true;
}

function main() {
  let payload;
  try { payload = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { silent(); }
  if (!payload || typeof payload !== 'object') silent();

  const raw = filePathOf(payload);
  if (!raw) silent();
  const file = resolveFile(raw, payload.cwd);
  const root = projectRoot(file);
  if (!root) silent();

  const rel = path.relative(root, file).split(path.sep).join('/');
  if (rel === 'qa' || rel.startsWith('qa/')) silent(); // editing a spec is not editing its code

  const { loadModules, bestPattern } = require(path.join(__dirname, '..', 'rinnegan', 'qa-update.js'));
  const best = bestPattern(rel, loadModules(path.join(root, 'qa')));
  if (!best || best.generated || best.nospec) silent();
  // A catch-all glob also maps git-ignored data under it (rinnegan/** covers digests/),
  // which is not code a spec describes. Checked after the match, so unmapped edits skip the spawn.
  if (gitIgnored(root, file)) silent();

  if (!firstTime(payload.session_id, root + '|' + best.module)) silent();

  const spec = tilde(path.join(root, 'qa', best.module + '.md'));
  process.stdout.write(JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    additionalContext: '[spec] ' + rel + ' is covered by ' + spec + '. Read its Decisions, ' +
      'Mechanisms and Known Limitations before this edit if you have not this session.',
  } }) + '\n');
  process.exit(0);
}

try { main(); } catch { silent(); }
