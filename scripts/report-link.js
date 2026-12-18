#!/usr/bin/env node
// report-link.js — build the pre-filled GitHub issue link for /report-problem. Sends nothing.
//
// Usage: node ~/.claude/scripts/report-link.js <report.json> [--repo <url>]
// report.json: { "kind": "fixed" | "help", "title", "what", "error", "fix" | "tried", "setup" }
// The repo is the `upstream` remote of ~/.claude unless --repo is given. Prints the link.
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');

const args = process.argv.slice(2);
const ri = args.indexOf('--repo');
let repo = ri >= 0 ? args[ri + 1] : '';
const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--repo');
if (!file) { console.error('usage: report-link.js <report.json> [--repo <url>]'); process.exit(2); }
if (!repo) {
  try { repo = cp.execFileSync('git', ['-C', path.join(os.homedir(), '.claude'), 'remote', 'get-url', 'upstream'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
}
if (!repo) { console.error('no upstream remote: pass the starter repo address with --repo'); process.exit(3); }

const r = JSON.parse(fs.readFileSync(file, 'utf8'));
const fixed = r.kind === 'fixed';
// https://user@github.com/o/r.git, git@github.com:o/r.git and ssh://git@github.com/o/r.git all become https://github.com/o/r.
const base = repo.trim().replace(/\.git$/, '').replace(/^(?:ssh:\/\/)?git@github\.com[:/]/, 'https://github.com/').replace(/^https:\/\/[^@/]+@/, 'https://');
const q = new URLSearchParams({
  template: fixed ? 'fixed-it.yml' : 'need-help.yml',
  title: (fixed ? '[Fixed it] ' : '[Need help] ') + String(r.title || '').slice(0, 120),
  what: String(r.what || '').slice(0, 1500),
  error: String(r.error || '').slice(0, 3000),
  [fixed ? 'fix' : 'tried']: String((fixed ? r.fix : r.tried) || '').slice(0, 2500),
  setup: String(r.setup || '').slice(0, 200),
});
console.log(base + '/issues/new?' + q);
