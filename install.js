#!/usr/bin/env node
// install.js — put this starter into ~/.claude on a machine that already has Claude Desktop.
//
// Usage (from a temporary clone of your own copy of the starter):
//   node install.js --repo <your repo URL> [--upstream <starter repo URL>] [--skip-npm]
//
// What it does, in order, and stops at the first problem:
//   1. checks Node 18+, git and bash are installed
//   2. refuses if ~/.claude is already a git repo (already installed: use UPDATE.md instead)
//   3. moves every existing ~/.claude file the starter would replace into
//      ~/.claude/starter-backup-<time>/ (Claude Desktop's own login and history are never touched)
//   4. turns ~/.claude into a checkout of --repo, with --upstream as a second remote for updates
//   5. writes the empty memory files (they are never in git, so they are always yours alone)
//   6. points git's global hooksPath at ~/.claude/git-hooks, unless you already set one
//   7. installs the search packages with npm (skip with --skip-npm)
//   8. installs the Claude Code command line if it is missing and sends one test call for the
//      memory check (skipped with --skip-npm)
//   9. creates ~/projects/clients/ with its CLAUDE.md
const fs = require('fs'), path = require('path'), cp = require('child_process'), os = require('os');

const HOME = os.homedir();
const DIR = path.join(HOME, '.claude');
const args = process.argv.slice(2);
const opt = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const REPO = opt('--repo'), UPSTREAM = opt('--upstream'), SKIP_NPM = args.includes('--skip-npm');
const HERE = __dirname;

function stop(msg) { console.error('\nSTOPPED: ' + msg + '\nNothing after this step was changed.'); process.exit(1); }
function run(cmd, a, o = {}) { return cp.execFileSync(cmd, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...o }).trim(); }
function has(cmd, a) { try { return run(cmd, a); } catch (e) { return null; } }
function step(n, msg) { console.log(`[${n}/9] ${msg}`); }

if (!REPO) stop('usage: node install.js --repo <your repo URL> [--upstream <starter repo URL>] [--skip-npm]');

step(1, 'Checking Node, git and bash');
const major = Number(process.versions.node.split('.')[0]);
if (major < 18) stop(`Node ${process.versions.node} is too old. Install the current LTS from https://nodejs.org and run this again.`);
if (!has('git', ['--version'])) stop('git was not found. Install Git for Windows from https://git-scm.com and run this again.');
if (!has('bash', ['--version'])) stop('bash was not found. It comes with Git for Windows; reinstall Git and keep "Git Bash" ticked.');

step(2, 'Checking ~/.claude');
fs.mkdirSync(DIR, { recursive: true });
if (fs.existsSync(path.join(DIR, '.git'))) stop('~/.claude is already a git repo, so the starter looks installed. To take updates, follow UPDATE.md.');

step(3, 'Backing up files the starter replaces');
const tracked = run('git', ['-C', HERE, 'ls-files', '-z']).split('\0').filter(Boolean);
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const backup = path.join(DIR, 'starter-backup-' + stamp);
let moved = 0;
for (const f of tracked) {
  const p = path.join(DIR, f);
  if (!fs.existsSync(p) || !fs.statSync(p).isFile()) continue;
  fs.mkdirSync(path.dirname(path.join(backup, f)), { recursive: true });
  fs.renameSync(p, path.join(backup, f));
  moved++;
}
console.log(moved ? `      moved ${moved} file(s) to ${backup}` : '      nothing to back up');

step(4, 'Checking out your repo into ~/.claude');
try {
  run('git', ['-C', DIR, 'init', '-q']);
  run('git', ['-C', DIR, 'remote', 'add', 'origin', REPO]);
  run('git', ['-C', DIR, 'fetch', '-q', 'origin']);
  const head = has('git', ['-C', DIR, 'ls-remote', '--symref', 'origin', 'HEAD']) || '';
  const branch = (head.match(/refs\/heads\/(\S+)\s+HEAD/) || [])[1] || 'main';
  run('git', ['-C', DIR, 'checkout', '-q', '-B', branch, 'origin/' + branch]);
  run('git', ['-C', DIR, 'branch', '-q', '--set-upstream-to', 'origin/' + branch]);
  if (UPSTREAM) run('git', ['-C', DIR, 'remote', 'add', 'upstream', UPSTREAM]);
} catch (e) {
  stop('git could not check out ' + REPO + ': ' + String(e.stderr || e.message).trim() +
    (moved ? `\nYour old files are in ${backup}; move them back if you stop here.` : ''));
}

step(5, 'Writing your empty memory files');
const today = new Date().toISOString().slice(0, 10);
for (const [file, box] of [['ontology', 'concepts'], ['patterns', 'patterns'], ['references', 'references'], ['solutions', 'solutions']]) {
  const p = path.join(DIR, 'rinnegan', file + '.json');
  if (!fs.existsSync(p)) fs.writeFileSync(p, JSON.stringify({ _meta: { version: '1.0', updated: today }, [box]: {} }, null, 2) + '\n');
}
fs.mkdirSync(path.join(DIR, 'rinnegan', 'digests'), { recursive: true });
fs.mkdirSync(path.join(DIR, 'rinnegan', 'open-items'), { recursive: true });
const projects = path.join(DIR, 'rinnegan', 'projects.json');
if (!fs.existsSync(projects)) fs.copyFileSync(path.join(DIR, 'templates', 'rinnegan', 'projects.json'), projects);
// The error-cache rules live in cache/ (never in git), so they start from the shipped set.
const rules = path.join(DIR, 'cache', 'hooks', 'error-cache', 'cache.json');
if (!fs.existsSync(rules)) {
  fs.mkdirSync(path.dirname(rules), { recursive: true });
  fs.copyFileSync(path.join(DIR, 'templates', 'error-cache', 'cache.json'), rules);
}

step(6, 'Pointing git at the commit checks');
const hooksPath = '~/.claude/git-hooks';
const current = has('git', ['config', '--global', 'core.hooksPath']);
if (current && current !== hooksPath) console.log(`      left alone: you already have core.hooksPath = ${current}`);
else run('git', ['config', '--global', 'core.hooksPath', hooksPath]);

step(7, 'Installing the search packages');
if (SKIP_NPM) console.log('      skipped (--skip-npm)');
else {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  for (const d of ['rinnegan', 'scripts/thumb']) {
    try { cp.execFileSync(npm, ['install', '--no-fund', '--no-audit'], { cwd: path.join(DIR, d), stdio: 'inherit', shell: process.platform === 'win32' }); }
    catch (e) { stop(`npm install failed in ~/.claude/${d}. Check your internet connection and run: cd ~/.claude/${d} && npm install`); }
  }
}

// The memory's Haiku check (rinnegan/reactive.js, hooks/solution-recall.js) runs the claude
// command-line tool: on Windows the npm install's claude.exe, elsewhere `claude` on PATH. Claude
// Desktop puts neither there, and without one the check quietly falls back, so install it and test
// one call. A failed test is reported, not fatal.
step(8, 'Setting up Claude for the memory check');
if (SKIP_NPM) console.log('      skipped (--skip-npm)');
else {
  const win = process.platform === 'win32';
  const exe = win ? path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe') : 'claude';
  const found = win ? fs.existsSync(exe) : has('claude', ['--version']) !== null;
  if (!found) {
    console.log('      installing the Claude command-line tool (npm install -g @anthropic-ai/claude-code)');
    try { cp.execFileSync(win ? 'npm.cmd' : 'npm', ['install', '-g', '--no-fund', '--no-audit', '@anthropic-ai/claude-code'], { stdio: 'inherit', shell: win }); }
    catch (e) { console.log('      could not install it, so the memory check falls back. Later run: npm install -g @anthropic-ai/claude-code'); }
  }
  let reply = null;
  try { reply = run(exe, ['-p', '--safe-mode', '--no-session-persistence', '--tools', '', '--model', 'haiku', 'Reply with the single word OK'], { timeout: 90000 }); } catch (e) {}
  if (reply && /ok/i.test(reply)) console.log('      Haiku answered: the memory check works');
  else console.log('      Haiku did not answer. Open Git Bash, run "claude" once and sign in; the memory check works after that.');
}

step(9, 'Creating ~/projects/clients/');
const clients = path.join(HOME, 'projects', 'clients');
fs.mkdirSync(clients, { recursive: true });
const md = path.join(clients, 'CLAUDE.md');
if (!fs.existsSync(md)) fs.copyFileSync(path.join(DIR, 'templates', 'clients', 'CLAUDE.md'), md);

console.log('\nDone. Close this Claude session and open a new one so the hooks load.');
console.log('Start a client with: copy ~/.claude/templates/client/ to ~/projects/clients/<client-name>/');
