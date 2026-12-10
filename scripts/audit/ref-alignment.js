#!/usr/bin/env node
// ref-alignment.js — Cross-checks reference files against each other and disk
// INDEX hook-chain vs settings.json cross-check. Run by hand.
// Replaces manual Claude reads of 5-6 files with a single script call

const fs = require('fs');
const path = require('path');
const os = require('os');

const HOME = os.homedir();
const CLAUDE_DIR = path.join(HOME, '.claude');
const issues = [];

function readFile(p) {
  const resolved = p.startsWith('~') ? path.join(HOME, p.slice(1)) : p;
  try { return fs.readFileSync(resolved, 'utf8'); } catch { return null; }
}

function listDir(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}

function add(source, target, desc) {
  issues.push({ source, target, description: desc });
}

// --- Check 1: Hook list (INDEX.md hook chain vs settings.json vs disk) ---
function checkHookList() {
  const arch = readFile('~/.claude/INDEX.md');
  const settings = readFile('~/.claude/settings.json');
  if (!arch) { add('INDEX.md', '-', 'File not found'); return; }
  if (!settings) { add('settings.json', '-', 'File not found'); return; }

  // INDEX.md hook chain: extract "hooks/xxx.sh" patterns (and bare script names)
  const archHooks = new Set();
  const chainMatch = arch.match(/## Hook Chain[\s\S]*?```([\s\S]*?)```/);
  if (chainMatch) {
    for (const m of chainMatch[1].matchAll(/(?:hooks\/)?([\w/-]+\.sh)/g)) {
      const name = m[1];
      archHooks.add(name.startsWith('error-cache/') ? 'hooks/' + name : 'hooks/' + name.split('/').pop());
    }
  }

  // settings.json: extract hook script paths
  const settingsHooks = new Set();
  const extract = (obj) => {
    if (!obj) return;
    if (typeof obj === 'string') {
      for (const m of obj.matchAll(/hooks\/[\w/-]+\.sh/g)) settingsHooks.add(m[0]);
      return;
    }
    if (Array.isArray(obj)) return obj.forEach(extract);
    if (typeof obj === 'object') Object.values(obj).forEach(extract);
  };
  const settingsObj = JSON.parse(settings);
  extract(settingsObj.hooks);
  extract(settingsObj.statusLine);

  // Disk: walk hooks/
  const diskHooks = new Set();
  const walk = (dir, prefix) => {
    for (const item of listDir(dir)) {
      if (item.isDirectory()) walk(path.join(dir, item.name), prefix + item.name + '/');
      else if (item.name.endsWith('.sh')) diskHooks.add(prefix + item.name);
    }
  };
  walk(path.join(CLAUDE_DIR, 'hooks'), 'hooks/');

  // INDEX.md hook chain vs settings
  for (const h of archHooks) {
    if (!settingsHooks.has(h)) add('INDEX.md', 'settings.json', 'Hook "' + h + '" in hook chain but not in settings.json');
  }
  for (const h of settingsHooks) {
    if (!archHooks.has(h)) add('settings.json', 'INDEX.md', 'Hook "' + h + '" in settings.json but not in hook chain');
  }

  // settings vs disk
  for (const h of settingsHooks) {
    if (!diskHooks.has(h)) add('settings.json', 'disk', 'Hook "' + h + '" in settings.json but not on disk');
  }
  for (const h of diskHooks) {
    if (h.includes('error-cache/') && !h.endsWith('error-cache/hook.sh')) continue;
    if (!settingsHooks.has(h)) add('disk', 'settings.json', 'Hook "' + h + '" on disk but not in settings.json');
  }
}

// Check 2 (skill list vs WORKFLOWS.md) was removed with that file. It only flagged skills
// missing from the doc; 1g (audit-collect.js:572-581) does the same diff
// against INDEX.md's skills/ subtree in BOTH directions, so nothing is lost.

// --- Check 3: INDEX hook-chain SEPARATORS vs settings.json grouping ---
// The chain block uses two separators and they do not mean the same thing:
//   →  the scripts sit in the SAME settings.json group's hooks array, so they run in order
//   ‖  they sit in SEPARATE group objects on one event, so the diagram must not assert an
//      order it does not have
//
// Everything was drawn with → until 2026-09-19, when SessionStart was measured as parallel:
// session-notify.sh stamped last-run.txt (its unconditional first act) at 23:59:46.977 and
// runs 7.2s warm, so it could not have finished before ~23:59:54, while rinnegan-session.sh
// touched handoff.stamp at 23:59:50.444 - 3.5s inside that window. Check 1 above diffs the
// SET of script names and discards order entirely, so it could never have caught that, and
// the wrong arrow sat in the file this script reads on every run.
//
// Grouping is read from settings.json rather than asserted here, so there is no second
// source of truth to keep in sync.
//
// A row that grouping cannot adjudicate is named below WITH ITS REASON. Adding an entry is
// the explicit, reviewable way out - the point is that opting a row out takes an edit, not
// an oversight. Same contract as session-chain.test.js's UNGATED_BY_DESIGN.
const SEPARATOR_EXEMPT = {
  'statusLine':
    'Not two registered hooks. settings.statusLine is a single command, and statusline-router.sh '
    + 'CALLS statusline.js - the arrow is an invocation, not a chain, so grouping cannot '
    + 'adjudicate it at all.',
};

// event label in INDEX -> where its groups live in settings.json
function groupsForEvent(settingsObj, eventKey) {
  const ev = (settingsObj.hooks || {})[eventKey];
  if (!Array.isArray(ev)) return null;
  return ev.map((group) => {
    const names = [];
    for (const h of (group && group.hooks) || []) {
      const m = String((h && h.command) || '').match(/hooks\/([\w/-]+\.(?:sh|js))/);
      if (m) names.push(m[1]);
    }
    return names;
  });
}

function checkChainSeparators() {
  const arch = readFile('~/.claude/INDEX.md');
  const settings = readFile('~/.claude/settings.json');
  if (!arch || !settings) return;
  const chainMatch = arch.match(/## Hook Chain[\s\S]*?```([\s\S]*?)```/);
  if (!chainMatch) { add('INDEX.md', '-', 'Hook Chain block not found'); return; }

  const rowLabels = new Set();
  for (const raw of chainMatch[1].split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const arrow = line.indexOf('→');
    if (arrow < 0) continue;
    const label = line.slice(0, arrow).trim();
    rowLabels.add(label);
    if (SEPARATOR_EXEMPT[label]) continue;

    // Scripts on this row, in order, with the text that separates each adjacent pair.
    const rest = line.slice(arrow);
    const tokens = [...rest.matchAll(/[\w/-]+\.(?:sh|js)/g)];
    if (tokens.length < 2) continue;

    const eventKey = label.replace(/\s*\(.*\)\s*$/, '').trim();
    const groups = groupsForEvent(settingsObj_(settings), eventKey);
    if (!groups) { add('INDEX.md', 'settings.json', 'Hook chain row "' + label + '" names no event in settings.json.hooks'); continue; }

    const groupOf = {};
    groups.forEach((names, i) => names.forEach((n) => { groupOf[n] = i; }));

    for (let i = 0; i < tokens.length - 1; i++) {
      const a = tokens[i][0], b = tokens[i + 1][0];
      if (!(a in groupOf) || !(b in groupOf)) continue; // membership is Check 1's job
      const between = rest.slice(tokens[i].index + a.length, tokens[i + 1].index);
      const actual = between.includes('‖') ? '‖' : (between.includes('→') ? '→' : null);
      if (!actual) continue;
      const expected = groupOf[a] === groupOf[b] ? '→' : '‖';
      if (actual !== expected) {
        add('INDEX.md', 'settings.json',
          'Hook chain "' + label + '": "' + a + ' ' + actual + ' ' + b + '" but settings.json puts them in '
          + (expected === '→' ? 'the SAME group (sequential, use →)' : 'SEPARATE groups (not a chain, use ‖)'));
      }
    }
  }

  // Keep the exemption list honest: an entry for a row that no longer exists would silently
  // widen the exemption if that label were ever reused.
  for (const label of Object.keys(SEPARATOR_EXEMPT)) {
    if (!rowLabels.has(label)) {
      add('ref-alignment.js', 'INDEX.md', 'SEPARATOR_EXEMPT names hook chain row "' + label + '" which no longer exists');
    }
  }
}

let _settingsCache = null;
function settingsObj_(raw) {
  if (!_settingsCache) { try { _settingsCache = JSON.parse(raw); } catch { _settingsCache = {}; } }
  return _settingsCache;
}

// --- Run ---
checkHookList();
checkChainSeparators();

console.log(JSON.stringify({ date: new Date().toISOString().slice(0, 10), issues, totalIssues: issues.length }, null, 2));
