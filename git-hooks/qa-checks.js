#!/usr/bin/env node
'use strict';
/**
 * qa-checks.js — run by git-hooks/pre-commit on every commit, in every repo (core.hooksPath).
 *
 * 1. QA staleness (blocks): for each project the staged files sit in (the nearest folder above
 *    the file holding qa/INDEX.md), `qa-update.js --detect --staged` run from that folder must not
 *    print STALE. Bypass: QA_SKIP=1 in the environment.
 * 2. Map drift (warns, never blocks, ~/.claude only): audit-collect.js run with the modules in
 *    MODULES below, printed as a list of what to fix. Bypass: INDEX_SKIP=1.
 *
 * Git has already decided what this commit contains (`-a`, `--only` and pathspec commits run with
 * their own GIT_INDEX_FILE), so no command text is parsed. A check that cannot run prints one line
 * saying so and lets the commit through. Exit 1 means a staleness block; anything else exits 0.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const HOOK_REPO = path.resolve(__dirname, '..');
// Each cap keeps a hung check from freezing the commit; hitting one counts as "could not run".
const DETECT_TIMEOUT_MS = 5000;
const COLLECT_TIMEOUT_MS = 5000;
// The audit modules the INDEX / call-graph check runs; stated here once.
const MODULES = ['1g', '1l', '1m', '1n', '1r'];

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const say = (s) => process.stdout.write(s + '\n');
const couldNotRun = (what, e) => {
  const all = String((e && (e.stderr || e.message)) || e).split('\n').map((l) => l.trim()).filter(Boolean);
  const why = all.find((l) => /^\w*Error\b/.test(l)) || all[0] || 'no output';
  say(`pre-commit: ${what} could not run (the commit goes ahead): ${why.slice(0, 200)}`);
};

// Module scope, so a crash after a staleness verdict still blocks the commit.
let blocked = false;

function main() {
  let top, staged;
  try {
    top = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    staged = execFileSync('git', ['diff', '--cached', '--name-only', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  } catch (e) { couldNotRun('the QA checks', e); return; }
  // A relative GIT_INDEX_FILE is read from the hook's own folder; pin it before running checks
  // from a project folder below the repo root.
  if (process.env.GIT_INDEX_FILE && !path.isAbsolute(process.env.GIT_INDEX_FILE)) {
    process.env.GIT_INDEX_FILE = path.resolve(process.env.GIT_INDEX_FILE);
  }
  if (!process.env.QA_SKIP) {
    const roots = new Set();
    for (const f of staged) {
      for (let d = path.dirname(f); ; d = path.dirname(d)) {
        if (fs.existsSync(path.join(top, d, 'qa', 'INDEX.md'))) { roots.add(d); break; }
        if (d === '.' || d === '/' || d === '') break;
      }
    }
    for (const r of roots) {
      let out = '';
      try {
        out = execFileSync('node', [path.join(HOOK_REPO, 'rinnegan', 'qa-update.js'), '--detect', '--staged'],
          { cwd: path.join(top, r), encoding: 'utf8', timeout: DETECT_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (e) {
        // qa-update exits 1 when stale, but so does node when the script is missing or throws:
        // only an exit 1 that printed STALE is a verdict.
        if (e.status === 1 && /^STALE:/m.test(String(e.stdout))) out = e.stdout;
        else { couldNotRun(`the QA staleness check (${r === '.' ? 'repo root' : r})`, e); continue; }
      }
      const stale = (out.split('\n').find((l) => l.startsWith('STALE:')) || '').slice('STALE:'.length).trim();
      if (stale) {
        blocked = true;
        say(`pre-commit: QA out of date in ${r === '.' ? 'this repo' : r}: ${stale}`);
        say('  Code in these modules changed but its qa/<module>.md was not updated in this commit.');
        say('  Run /digest (it refreshes the affected qa files), then commit again; QA_SKIP=1 to commit anyway.');
      }
    }
  }

  if (!process.env.INDEX_SKIP && real(top) === real(HOOK_REPO)) {
    let report;
    try {
      const out = execFileSync('node', [path.join(HOOK_REPO, 'scripts', 'audit', 'audit-collect.js'), '--modules', MODULES.join(',')],
        { encoding: 'utf8', timeout: COLLECT_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] });
      report = JSON.parse(out.split('\n').filter((l) => l.trim().startsWith('{')).pop());
    } catch (e) { couldNotRun('the INDEX / call-graph check', e); return; }
    const lines = [];
    const missing = MODULES.filter((id) => !(report.modules && report.modules[id]));
    if (missing.length) lines.push('  - the collector returned no result for module(s) ' + missing.join(', '));
    const labels = { '1g': '~/.claude/INDEX.md', '1l': 'qa/INDEX.md', '1m': 'rinnegan/INDEX.md' };
    for (const id of ['1g', '1l', '1m']) {
      const mod = report.modules && report.modules[id];
      for (const f of (mod && Array.isArray(mod.mapFindings) ? mod.mapFindings : [])) {
        const how = f.status === 'MISSING_FROM_MAP' ? 'on disk but NOT listed in' : 'listed but MISSING from disk in';
        lines.push('  - ' + f.entry + ' (' + how + ' ' + (f.index || labels[id]) + ')'); // 1l names a nested qa/<folder>/INDEX.md
      }
    }
    const cite = report.modules && report.modules['1r'];
    for (const f of (cite && Array.isArray(cite.citationFindings) ? cite.citationFindings : [])) {
      if (f.status === 'STALE_EXEMPTION') lines.push('  - ' + f.cite + ' (CITATION_EXEMPT entry matches nothing)');
      else if (f.status === 'CHECK_UNAVAILABLE') lines.push('  - citation check did not run (' + f.note + ')');
      else lines.push('  - ' + f.doc + ':' + f.docLine + ' cites ' + f.cite + ' (' + f.status + ')');
    }
    const cg = report.modules && report.modules['1n'];
    for (const f of (cg && Array.isArray(cg.callGraphFindings) ? cg.callGraphFindings : [])) {
      if (f.type === 'new-edge') lines.push('  - ' + f.edge + ' (new invocation, not in call-graph-baseline.json)');
      else lines.push('  - ' + f.file + ' (' + f.type + ': ' + (f.note || '') + ')');
    }
    if (lines.length) {
      say('pre-commit: INDEX / call-graph drift (warning only, the commit goes ahead):\n' + lines.join('\n'));
      say('  Update the INDEX file(s) to match the folder; for a new invocation, confirm it is documented and');
      say('  gated, then accept it with: node ~/.claude/scripts/audit/call-graph.js --baseline. For a citation,');
      say('  point it at the line that holds the thing described. INDEX_SKIP=1 to skip this check.');
    }
  }
}

// Exit 1 means a staleness block and nothing else: any exception lands here as a could-not-run line.
try { main(); } catch (e) {
  if (blocked) say('pre-commit: the checks after the QA block stopped on an error: ' + String((e && e.message) || e).slice(0, 200));
  else couldNotRun('the QA checks', e);
}
process.exit(blocked ? 1 : 0);
