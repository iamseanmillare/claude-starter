#!/usr/bin/env node
// update-check.js — tell a starter user when the setup they installed from has new commits.
//
//   node update-check.js --alerts [--dir <repo>]   print one UPDATE: line when the starter
//                                                   (the `upstream` remote) is ahead, read from
//                                                   local refs only; then start a detached
//                                                   --refresh if the last fetch is stale
//   node update-check.js --refresh [--dir <repo>]   git fetch upstream, then stamp the time
//
// <repo> is ~/.claude unless --dir is given (tests). No `upstream` remote (the owner's own setup,
// or an install without one) prints nothing and fetches nothing. The count is HEAD..upstream/<branch>,
// so a merge clears the line at once, before the next fetch. session-notify.sh and the Console mod
// call --alerts; session start never waits on the network.
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');

const REFRESH_MS = 24 * 3600e3;    // one fetch a day
const LOCK_STALE_MS = 10 * 60e3;   // a crashed fetch stops blocking after this
const FETCH_TIMEOUT_MS = 60e3;

const args = process.argv.slice(2);
const di = args.indexOf('--dir');
const DIR = path.resolve(di >= 0 ? args[di + 1] : path.join(os.homedir(), '.claude'));
const CACHE = path.join(DIR, 'cache', 'update-check');
const STAMP = path.join(CACHE, 'fetched-at');
const LOCK = path.join(CACHE, 'refresh.lock');
const ENV = Object.assign({}, process.env, { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '' });

function git(a, timeout) {
  try {
    return cp.execFileSync('git', ['-C', DIR, ...a], { encoding: 'utf8', env: ENV, timeout: timeout || 10e3, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
  } catch { return null; }
}

// upstream/main, else upstream/<current branch>, else upstream/master: the first that exists.
function upstreamRef() {
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  for (const b of ['main', branch, 'master']) {
    if (b && b !== 'HEAD' && git(['rev-parse', '--verify', '--quiet', 'refs/remotes/upstream/' + b])) return 'upstream/' + b;
  }
  return null;
}

function takeLock() {
  fs.mkdirSync(CACHE, { recursive: true });
  try { if (Date.now() - fs.statSync(LOCK).mtimeMs > LOCK_STALE_MS) fs.rmSync(LOCK, { force: true }); } catch {}
  try { fs.closeSync(fs.openSync(LOCK, 'wx')); return true; } catch { return false; }
}

function alerts() {
  if (!git(['remote', 'get-url', 'upstream'])) return;
  const ref = upstreamRef();
  if (ref) {
    const n = Number(git(['rev-list', '--count', 'HEAD..' + ref]) || 0);
    if (n > 0) {
      const subject = (git(['log', '-1', '--format=%s', ref]) || '').replace(/"/g, "'").slice(0, 80);
      console.log(`UPDATE: ${n} setup ${n === 1 ? 'change' : 'changes'} waiting (newest: "${subject}") - say "update my setup"`);
    }
  }
  let last = 0;
  try { last = Number(fs.readFileSync(STAMP, 'utf8')) || 0; } catch {}
  if (Date.now() - last > REFRESH_MS && takeLock()) {
    const child = cp.spawn(process.execPath, [__filename, '--refresh', '--dir', DIR], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
  }
}

function refresh() {
  // Stamped whether or not the fetch worked: offline, the next try is a day later, not every session.
  try {
    git(['fetch', '--quiet', 'upstream'], FETCH_TIMEOUT_MS);
    fs.mkdirSync(CACHE, { recursive: true });
    fs.writeFileSync(STAMP, String(Date.now()));
  } finally {
    fs.rmSync(LOCK, { force: true });
  }
}

const mode = args[0];
if (mode === '--alerts') alerts();
else if (mode === '--refresh') refresh();
else { console.error('usage: update-check.js --alerts | --refresh [--dir <repo>]'); process.exit(2); }
